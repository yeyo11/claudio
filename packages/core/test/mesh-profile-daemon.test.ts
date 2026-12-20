import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ProfileLedger, ProfileWatcher } from '../src/mesh/profile.ts';
import { MESH_VAULT_TOOL, MeshService, type MeshServiceEvent } from '../src/mesh/service.ts';
import { MESH_BIN_ENV } from '../src/mesh/supervisor.ts';
import { SecretVault } from '../src/secret-vault.ts';
import { account, canary, readJson, writeJson, type Account } from './mesh-profile-harness.ts';
import { confirmEverySignature } from './mesh-confirm.ts';

/*
 * The person's profile end to end (docs/mesh-profile.md): two real `claudio-mesh` daemons on loopback
 * with relays off, each under a MeshService with its vault, and each with a default account in a temp
 * dir and the fake `claude` of the harness. A change made on A's account in a terminal becomes an
 * operation, reaches B sealed, is applied to B's account, and is never read back on B as a change of
 * its own; B's change travels back the same way. Built with `cargo build` when cargo is on the PATH (or
 * taken from CLAUDIO_MESH_BIN), skipped otherwise and in CI, like mesh-daemon.test.ts.
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const BUILD_TIMEOUT_MS = 12 * 60_000;

function daemonBinary(): { bin: string } | { skip: string } {
  // CI hands the binary to these tests alone: CLAUDIO_MESH_BIN would reach every other Core too
  const given = process.env.CLAUDIO_MESH_TEST_BIN ?? process.env[MESH_BIN_ENV];
  if (given) return { bin: given };
  if (process.env.CI) return { skip: `CI builds no claudio-mesh binary; set ${MESH_BIN_ENV} to run this` };
  const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return { skip: 'cargo is not on the PATH' };
  return { bin: join(CRATE, 'target', 'debug', 'claudio-mesh') };
}

const found = daemonBinary();
const scratch = mkdtempSync(join(tmpdir(), 'mesh-profile-daemon-'));
const accounts: Account[] = [];
const services: MeshService[] = [];
after(async () => {
  await Promise.all(services.map((s) => s.stop()));
  rmSync(scratch, { recursive: true, force: true });
  for (const a of accounts) rmSync(a.root, { recursive: true, force: true });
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

function device(name: string, bin: string) {
  const dataDir = join(scratch, name);
  const vault = new SecretVault({ dataDir, secretKey: randomBytes(32).toString('hex') });
  const service = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, binPath: bin, args: ['--bind', '127.0.0.1:0', '--relay', 'off'], deviceName: name });
  const events: MeshServiceEvent[] = [];
  service.on((event) => events.push(event));
  confirmEverySignature((listener) => service.on(listener), (id) => service.approveSignature(id));
  services.push(service);
  const acc = account(`daemon-${name}`);
  accounts.push(acc);
  return { service, vault, events, acc };
}

function watcherOf(d: ReturnType<typeof device>, deviceId: string): ProfileWatcher {
  return new ProfileWatcher({
    configDir: d.acc.configDir,
    stateFile: d.acc.stateFile,
    exec: d.acc.exec,
    canary: () => canary(),
    home: d.acc.home,
    path: d.acc.bin,
    deviceId,
    mesh: d.service,
    ledger: new ProfileLedger(),
  });
}

const changed = (events: MeshServiceEvent[], item: string): boolean => events.some((e) => e.event === 'profile.changed' && e.params.items.includes(item));

test('a terminal change on one device reaches the other through the daemons, is applied there, and never comes back', { timeout: BUILD_TIMEOUT_MS + 120_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }

  // A person on A, and B enrolled by the code without the person key
  const a = device('A', found.bin);
  a.service.start();
  await a.service.ready();
  const created = await a.service.createPerson('Jose', 'A');
  assert.equal(created.holdsProfileKey, true);
  assert.ok(a.vault.get(MESH_VAULT_TOOL).profileKey, 'A keeps the profile key in its vault');
  const qr = await until('A to show its QR payload', async () => (await a.service.identity()).qr);
  const b = device('B', found.bin);
  b.service.start();
  await b.service.ready();
  await a.service.enrolOpen();
  const started = await b.service.enrolStart(qr, 'B');
  await until('the request on A', () => a.events.some((e) => e.event === 'enrol.request'));
  await a.service.enrolApprove(started.deviceId, started.code);
  await until('A online on B', async () => (await b.service.presence()).some((p) => p.online));
  // B was not handed the person key, so A hands it the profile key over their session
  await until('the profile key in B’s vault', () => b.vault.get(MESH_VAULT_TOOL).profileKey);
  assert.equal(b.vault.get(MESH_VAULT_TOOL).personKey, undefined);
  const aId = (await a.service.identity()).deviceId ?? '';
  const onA = watcherOf(a, aId);
  const onB = watcherOf(b, started.deviceId);

  // The person edits A's account in a terminal `claude`
  writeFileSync(join(a.acc.configDir, 'CLAUDE.md'), '# Jose\nAnswer in Spanish.\n');
  writeJson(join(a.acc.configDir, 'settings.json'), { model: 'opus', env: { EDITOR: 'vim', GITHUB_TOKEN: 'ghp_never_travels' } });
  writeJson(a.acc.stateFile, { mcpServers: { docs: { type: 'http', url: 'https://mcp.example/docs' } }, oauthAccount: { emailAddress: 'never@example.com' } });
  const sent = await onA.publish();
  assert.deepEqual(sent.writes.map((w) => w.item).sort(), ['file:CLAUDE.md', 'mcp:docs', 'settings:env', 'settings:model']);
  await until('the profile on B', () => changed(b.events, 'file:CLAUDE.md') && changed(b.events, 'mcp:docs'));

  const applied = await onB.apply();
  const outcome = (item: string) => applied.results.find((r) => r.item === item)?.outcome;
  assert.equal(outcome('file:CLAUDE.md'), 'applied');
  assert.equal(outcome('settings:model'), 'applied');
  assert.equal(outcome('mcp:docs'), 'applied');
  assert.equal(readFileSync(join(b.acc.configDir, 'CLAUDE.md'), 'utf8'), '# Jose\nAnswer in Spanish.\n');
  const settings = readJson(join(b.acc.configDir, 'settings.json'));
  assert.equal(settings.model, 'opus');
  assert.equal(JSON.stringify(settings).includes('ghp_never_travels'), false, 'a secret-looking env value is withheld');
  assert.ok(b.acc.calls.some((c) => c[0] === 'mcp' && c[1] === 'add-json' && c.includes('docs')), 'the server was added with the CLI');
  const state = readJson(b.acc.stateFile);
  assert.equal(state.oauthAccount, undefined, 'no account login travels');

  // No ping-pong: what B applied is not a change of B's
  assert.equal((await onB.publish()).writes.length, 0);

  // B's own change travels back, with B recorded as its writer
  const before = a.events.length;
  writeFileSync(join(b.acc.configDir, 'CLAUDE.md'), '# Jose\nAnswer in English.\n');
  assert.equal((await onB.publish()).writes.length, 1);
  await until('the change on A', () => a.events.slice(before).some((e) => e.event === 'profile.changed' && e.params.items.includes('file:CLAUDE.md')));
  const profile = await a.service.profile();
  const claude = profile.items.find((i) => i.item === 'file:CLAUDE.md');
  assert.equal(claude?.shared?.device, started.deviceId);
  assert.equal(claude?.shared?.origin, 'terminal');
  assert.equal(claude?.conflict, null);
  await onA.apply();
  assert.equal(readFileSync(join(a.acc.configDir, 'CLAUDE.md'), 'utf8'), '# Jose\nAnswer in English.\n');
  assert.equal((await onA.publish()).writes.length, 0);
});
