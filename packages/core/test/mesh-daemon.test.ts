import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MESH_VAULT_TOOL, MeshService, type MeshServiceEvent } from '../src/mesh/service.ts';
import { MESH_BIN_ENV } from '../src/mesh/supervisor.ts';
import { SecretVault } from '../src/secret-vault.ts';

/*
 * The core's mesh service over the real `claudio-mesh` daemon (crates/claudio-mesh), built here with
 * `cargo build` when cargo is on the PATH (or taken from CLAUDIO_MESH_BIN), skipped otherwise, and in CI unless a binary is given or already built. Two
 * daemons on loopback with relays off: a person created on A, a recovery file exported once the person
 * confirmed it, B enrolled by the code typed on A and then the person's confirmation there, both
 * online, B restarted from its vault's keys, and C recovered from the file.
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const BUILD_TIMEOUT_MS = 12 * 60_000;

function daemonBinary(): { bin: string } | { skip: string } {
  // CI hands the binary to these tests alone: CLAUDIO_MESH_BIN would reach every other Core too
  const given = process.env.CLAUDIO_MESH_TEST_BIN ?? process.env[MESH_BIN_ENV];
  if (given) return { bin: given };
  // A cold build of the crate (iroh and its tree) outlasts the runner's per-file test timeout, so CI never
  // builds it here: its `mesh-build` job builds the dist binary and the unit-core jobs hand it over in
  // CLAUDIO_MESH_TEST_BIN (docs/mesh-daemon.md, "Packaging and CI"). Sluice sets CI too: a binary a local
  // build left behind only needs an incremental build
  if (process.env.CI && !existsSync(join(CRATE, 'target', 'debug', 'claudio-mesh'))) return { skip: `CI builds no claudio-mesh binary; set ${MESH_BIN_ENV} to run this` };
  const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return { skip: 'cargo is not on the PATH' };
  return { bin: join(CRATE, 'target', 'debug', 'claudio-mesh') };
}

const found = daemonBinary();
const scratch = mkdtempSync(join(tmpdir(), 'mesh-daemon-'));
const services: MeshService[] = [];
// The daemons stop first: one still writing to its directory makes the removal fail, and a hook that
// throws leaves the next ones out, with the daemons keeping this file alive until the runner's timeout
after(async () => {
  await Promise.all(services.map((s) => s.stop()));
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

function device(name: string, bin: string, secretKey = randomBytes(32).toString('hex')): { service: MeshService; vault: SecretVault; dataDir: string; secretKey: string; events: MeshServiceEvent[] } {
  const dataDir = join(scratch, name);
  const vault = new SecretVault({ dataDir, secretKey });
  const service = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, binPath: bin, args: ['--bind', '127.0.0.1:0', '--relay', 'off'], deviceName: name });
  const events: MeshServiceEvent[] = [];
  service.on((event) => events.push(event));
  services.push(service);
  return { service, vault, dataDir, secretKey, events };
}

test('create a person, export the recovery file, enrol a second daemon, restart it from the vault, recover a third', { timeout: BUILD_TIMEOUT_MS + 120_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }

  const a = device('A', found.bin);
  a.service.start();
  assert.equal((await a.service.ready()).identity?.state, 'new');
  const created = await a.service.createPerson('Jose', 'A');
  assert.equal(created.state, 'enrolled');
  assert.equal(created.holdsPersonKey, true);
  const aKeys = a.vault.get(MESH_VAULT_TOOL);
  assert.ok(aKeys.deviceKey && aKeys.personWrapKey, 'A keeps its device key and the wrap key of its person key');
  assert.equal(aKeys.personKey, undefined, 'the person key stays sealed in the daemon');

  // What the person key signs waits for the person: the recovery file once they confirmed it here
  const passphrase = 'correct horse battery staple';
  const exported = a.service.exportRecoveryFile(passphrase);
  const exportPending = await until('the export to wait', () => a.events.find((e) => e.event === 'signing.pending' && e.params.kind === 'recovery-export'));
  assert.equal(exportPending.event, 'signing.pending');
  if (exportPending.event === 'signing.pending') await a.service.approveSignature(exportPending.params.id);
  const file = await exported;
  assert.doesNotThrow(() => JSON.parse(file), 'the recovery file is a JSON document');
  assert.equal(file.includes(aKeys.personWrapKey), false, 'the wrap key is not in the file');

  const qr = await until('A to show its QR payload', async () => (await a.service.identity()).qr);
  assert.match(qr, /^claudio-mesh:v1:/);

  const b = device('B', found.bin);
  b.service.start();
  assert.equal((await b.service.ready()).identity?.state, 'new');
  // The person starts "add a device" on A: only then does A take requests
  const window = await a.service.enrolOpen();
  assert.ok(window.expiresMs > Date.now());
  const started = await b.service.enrolStart(qr, 'B');
  assert.equal(started.code.length, 6);
  assert.equal('keys' in started, false);
  assert.ok(b.vault.get(MESH_VAULT_TOOL).deviceKey, 'the key B made for itself is in its vault before the approval');

  const request = await until('the request on A', () => a.events.find((e) => e.event === 'enrol.request' && e.params.device === started.deviceId));
  assert.equal('code' in request.params, false, 'A never shows the code');
  // The person types on A the code B shows; a wrong one is refused
  const wrong = started.code === '000000' ? '000001' : '000000';
  await assert.rejects(a.service.enrolApprove(started.deviceId, wrong), (error: unknown) => (error as { reason?: string }).reason === 'wrong-code');
  // The code matches: B's certificate now waits for the person's confirmation on A, and nothing is signed before it
  let answered = false;
  const approving = a.service.enrolApprove(started.deviceId, started.code).finally(() => (answered = true));
  const pending = await until('the enrolment to wait', () => a.events.find((e) => e.event === 'signing.pending' && e.params.kind === 'enrol'));
  assert.ok(pending.event === 'signing.pending' && pending.params.data.name === 'B');
  const listed = await a.service.signatures();
  assert.equal(listed.length, 1);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(answered, false);
  assert.equal((await b.service.identity()).state, 'enrolling');
  assert.deepEqual((await a.service.devices()).devices.map((d) => d.name), ['A']);
  await a.service.approveSignature(listed[0]?.id ?? '');
  const approved = await approving;
  assert.equal(approved.name, 'B');
  await until('B enrolled', () => b.events.some((e) => e.event === 'enrol.completed'));
  await until('B online on A', async () => (await a.service.presence()).some((p) => p.device === started.deviceId && p.online));
  await until('A online on B', async () => (await b.service.presence()).some((p) => p.online));
  const bStatus = await until('B enrolled in its status', () => b.service.status.identity?.state === 'enrolled' && b.service.status.identity);
  assert.equal(bStatus.personName, 'Jose');
  assert.equal(bStatus.holdsPersonKey, false);
  assert.equal(b.vault.get(MESH_VAULT_TOOL).personKey, undefined, 'B was not handed the person key');
  assert.deepEqual((await b.service.devices()).devices.map((d) => d.name).sort(), ['A', 'B']);

  // B's core restarts: a new service on the same data hands the daemon its keys from the vault
  await b.service.stop();
  await until('B offline on A', async () => (await a.service.presence()).some((p) => p.device === started.deviceId && !p.online));
  const b2 = device('B', found.bin, b.secretKey);
  b2.service.start();
  const reloaded = await b2.service.ready();
  assert.equal(reloaded.identity?.state, 'enrolled');
  assert.equal(reloaded.keysMissing, false);
  await until('B back online on A', async () => (await a.service.presence()).some((p) => p.device === started.deviceId && p.online));

  // C, a new device, comes back as the person from the recovery file
  const c = device('C', found.bin);
  c.service.start();
  await c.service.ready();
  await assert.rejects(c.service.recoverFromFile(file, 'not the passphrase at all', 'C'), (error: unknown) => (error as { reason?: string }).reason === 'wrong-passphrase');
  const recovered = await c.service.recoverFromFile(file, passphrase, 'C');
  assert.equal(recovered.state, 'enrolled');
  assert.equal(recovered.holdsPersonKey, true);
  const cKeys = c.vault.get(MESH_VAULT_TOOL);
  assert.ok(cKeys.personWrapKey && cKeys.personWrapKey !== aKeys.personWrapKey, 'C sealed the person key under a wrap key of its own');
  assert.equal(cKeys.personKey, undefined);
  await until('C online on A', async () => (await a.service.presence()).some((p) => p.device === recovered.deviceId && p.online));
});
