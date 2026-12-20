import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import type { ClaudioEventInput } from '../src/events.ts';
import { Core } from '../src/index.ts';
import { MESH_RELAY_VAULT_TOOL, MESH_SETTINGS_FILE, MeshHost, MeshRequestError, OWN_RELAY_URL, meshArgs, meshEventFor, sendsRelayToken } from '../src/mesh-host.ts';
import { MESH_BIN_ENV, MeshError } from '../src/mesh/index.ts';
import { SecretVault, VAULT_FILE } from '../src/secret-vault.ts';
import { tempConfig } from './helpers.ts';

/*
 * The core's side of the mesh (docs/people.md): `mesh.json`, the `mesh.*` events a daemon's events
 * become, and the refusals while no daemon runs. The real daemon behind the routes is exercised in
 * apps/api/test/me-mesh-daemon.test.ts.
 */

const scratch = mkdtempSync(join(tmpdir(), 'mesh-core-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function host(name: string, opts: { sealed?: boolean; env?: NodeJS.ProcessEnv } = {}): { host: MeshHost; dataDir: string; events: ClaudioEventInput[]; vault: SecretVault } {
  const dataDir = join(scratch, name);
  mkdirSync(dataDir, { recursive: true });
  const vault = new SecretVault({ dataDir, ...(opts.sealed === false ? {} : { secretKey: randomBytes(32).toString('hex') }) });
  const events: ClaudioEventInput[] = [];
  return { host: new MeshHost({ dataDir, vault, emit: (event) => events.push(event), env: opts.env ?? {} }), dataDir, events, vault };
}

/** What every view carries about the relay when no token is kept and no relay is set */
const NO_TOKEN = { relayToken: false, effectiveRelay: 'n0', ownRelay: OWN_RELAY_URL };

test('without a binary the mesh reads unavailable: no-binary, says so once on the stream, and refuses every call without a daemon', async () => {
  const { host: mesh, events } = host('no-binary');
  const status = mesh.start();
  assert.equal(status.availability, 'unavailable');
  assert.equal(status.unavailable?.reason, 'no-binary');
  assert.equal((await mesh.me()).unavailable?.reason, 'no-binary');
  const statuses = events.filter((e) => e.type === 'mesh.status');
  assert.equal(statuses.length, 1, 'reading the status again emits nothing new');
  const calls: Array<() => Promise<unknown>> = [
    () => mesh.createPerson({ personName: 'Jose', deviceName: 'A' }),
    () => mesh.exportRecoveryFile({ passphrase: 'a long enough passphrase' }),
    () => mesh.recover({ file: '{}', passphrase: 'x', deviceName: 'A' }),
    () => mesh.devices(),
    () => mesh.renameDevice('0'.repeat(64), { name: 'B' }),
    () => mesh.revokeDevice('0'.repeat(64), undefined),
    () => mesh.enrolOpen({}),
    () => mesh.enrolClose(),
    () => mesh.enrolPending(),
    () => mesh.enrolApprove({ device: '0'.repeat(64), code: '123456' }),
    () => mesh.enrolDeny({ device: '0'.repeat(64) }),
    () => mesh.enrolStart({ qr: 'claudio-mesh:v1:x', deviceName: 'B' }),
    () => mesh.presence(),
  ];
  for (const call of calls) await assert.rejects(call(), (error: unknown) => error instanceof MeshError && error.reason === 'unavailable');
  await mesh.stop();
});

test('a vault that would keep the keys in clear leaves the mesh unavailable: vault-unsealed, even with a binary', async () => {
  const bin = join(scratch, 'fake-mesh');
  writeFileSync(bin, '#!/bin/sh\nexit 1\n');
  chmodSync(bin, 0o755);
  const { host: mesh } = host('unsealed', { sealed: false, env: { [MESH_BIN_ENV]: bin } });
  assert.equal(mesh.start().unavailable?.reason, 'vault-unsealed');
  await mesh.stop();
});

test('the binary comes from binPath first and CLAUDIO_MESH_BIN after it, and a setting that names nothing executable finds none', async () => {
  const bin = join(scratch, 'env-mesh');
  writeFileSync(bin, '#!/bin/sh\nexit 1\n');
  chmodSync(bin, 0o755);
  const { host: mesh, dataDir } = host('settings', { env: { [MESH_BIN_ENV]: bin } });
  assert.deepEqual(mesh.settingsView(), { settings: { binPath: null, relay: null, bind: [] }, binary: { path: bin, source: 'env' }, ...NO_TOKEN });

  const missing = await mesh.updateSettings({ binPath: join(scratch, 'not-there') });
  assert.equal(missing.binary, null, 'a setting is not overruled by the environment');
  const set = await mesh.updateSettings({ binPath: bin, relay: 'off', bind: ['127.0.0.1:0'] });
  assert.deepEqual(set, { settings: { binPath: bin, relay: 'off', bind: ['127.0.0.1:0'] }, binary: { path: bin, source: 'setting' }, ...NO_TOKEN, effectiveRelay: 'off' });
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, MESH_SETTINGS_FILE), 'utf8')), set.settings, 'kept in mesh.json');
  assert.deepEqual(meshArgs(set.settings), ['--bind', '127.0.0.1:0', '--relay', 'off']);

  // A core started again reads what was written
  const again = new MeshHost({ dataDir, vault: new SecretVault({ dataDir }), emit: () => undefined, env: {} });
  assert.deepEqual(again.settingsView().settings, set.settings);
  await mesh.stop();
});

test('a setting of the wrong shape is refused with 400 and leaves mesh.json as it was', async () => {
  const { host: mesh, dataDir } = host('bad-settings');
  for (const body of [{ binPath: 'relative/claudio-mesh' }, { relay: 'ftp://relay.example' }, { bind: ['0.0.0.0'] }, { bind: 'all' }, { color: 'red' }, 'text']) {
    await assert.rejects(mesh.updateSettings(body), (error: unknown) => error instanceof MeshRequestError && error.statusCode === 400, JSON.stringify(body));
  }
  assert.equal(existsSync(join(dataDir, MESH_SETTINGS_FILE)), false);
});

const TOKEN = 'relay-token-6f2c9a-never-read-back';

test("the relay's token is kept sealed in the vault, never in mesh.json, never read back, and makes the person's relay the default", async () => {
  const { host: mesh, dataDir, vault } = host('relay-token');
  const set = await mesh.updateSettings({ relayToken: `  ${TOKEN}\n` });
  assert.equal(set.relayToken, true);
  assert.equal(set.effectiveRelay, OWN_RELAY_URL);
  assert.equal(set.settings.relay, null, 'the setting itself is unchanged');
  assert.ok(!JSON.stringify(set).includes(TOKEN), 'the answer never carries the token');
  assert.ok(!JSON.stringify(mesh.settingsView()).includes(TOKEN));
  assert.deepEqual(vault.get(MESH_RELAY_VAULT_TOOL), { token: TOKEN }, 'trimmed, in the vault');
  assert.ok(!readFileSync(join(dataDir, MESH_SETTINGS_FILE), 'utf8').includes(TOKEN), 'never in mesh.json');
  assert.ok(!readFileSync(join(dataDir, VAULT_FILE), 'utf8').includes(TOKEN), 'sealed in secrets.json');
  // The daemon is pointed at the person's relay; the token itself is never a flag
  assert.deepEqual(meshArgs(set.settings, true), ['--relay', OWN_RELAY_URL]);
  assert.deepEqual(meshArgs(set.settings, false), [], 'without a token nothing changes');
  assert.equal(sendsRelayToken(set.settings, true), true);

  // Another relay named by URL gets it too; n0's and relays off never do
  const custom = await mesh.updateSettings({ relay: 'https://relay.example.org' });
  assert.equal(custom.effectiveRelay, 'https://relay.example.org');
  assert.equal(sendsRelayToken(custom.settings, true), true);
  for (const relay of ['n0', 'off']) {
    const view = await mesh.updateSettings({ relay });
    assert.equal(view.effectiveRelay, relay);
    assert.equal(sendsRelayToken(view.settings, true), false, relay);
    assert.deepEqual(meshArgs(view.settings, true), ['--relay', relay]);
  }

  // Other settings leave the token alone; null forgets it
  assert.equal((await mesh.updateSettings({ relay: null })).relayToken, true);
  const forgotten = await mesh.updateSettings({ relayToken: null });
  assert.equal(forgotten.relayToken, false);
  assert.equal(forgotten.effectiveRelay, 'n0');
  assert.deepEqual(vault.get(MESH_RELAY_VAULT_TOOL), {});
  await mesh.stop();
});

test('a malformed relay token is refused with 400 without echoing it, and a vault without a key refuses any', async () => {
  const { host: mesh, vault } = host('relay-token-bad');
  for (const relayToken of ['', '   ', `${TOKEN} ${TOKEN}`, `${TOKEN}\u0000`, 'x'.repeat(4097), 42]) {
    await assert.rejects(
      mesh.updateSettings({ relayToken }),
      (error: unknown) => error instanceof MeshRequestError && error.statusCode === 400 && !error.message.includes(TOKEN),
      JSON.stringify(relayToken).slice(0, 40),
    );
  }
  assert.deepEqual(vault.get(MESH_RELAY_VAULT_TOOL), {});
  const { host: plain } = host('relay-token-plain', { sealed: false });
  await assert.rejects(plain.updateSettings({ relayToken: TOKEN }), (error: unknown) => error instanceof MeshRequestError && /in clear/.test(error.message));
  await mesh.stop();
  await plain.stop();
});

test('a hand-edited mesh.json keeps its good keys and drops the bad ones', () => {
  const dataDir = join(scratch, 'hand-edited');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: 'not/absolute', relay: 'n0', bind: ['127.0.0.1:7000'] }));
  const mesh = new MeshHost({ dataDir, vault: new SecretVault({ dataDir }), emit: () => undefined, env: {} });
  assert.deepEqual(mesh.settingsView().settings, { binPath: null, relay: 'n0', bind: ['127.0.0.1:7000'] });
});

test("the daemon's events become mesh.* events, and what is not a person's to see is left out", () => {
  const device = 'a'.repeat(64);
  assert.deepEqual(meshEventFor({ event: 'devices.changed', params: {} }), { type: 'mesh.devices', title: 'Devices changed' });
  assert.equal(meshEventFor({ event: 'events.lagged', params: { missed: 3 } })?.type, 'mesh.devices', 'a missed event means the lists are read again');
  assert.deepEqual(meshEventFor({ event: 'presence.online', params: { device, name: 'B' } }), { type: 'mesh.presence', title: 'B is online', device, name: 'B', online: true, reason: null });
  assert.deepEqual(meshEventFor({ event: 'presence.offline', params: { device, name: 'B', reason: 'timeout' } }), {
    type: 'mesh.presence',
    title: 'B is offline',
    device,
    name: 'B',
    online: false,
    reason: 'timeout',
  });
  assert.deepEqual(meshEventFor({ event: 'enrol.request', params: { device, name: 'B', address: '127.0.0.1:9', expiresMs: 1 } }), {
    type: 'mesh.enrol',
    title: 'B asks to join your devices',
    enrol: { kind: 'requested', device, name: 'B', address: '127.0.0.1:9', expiresMs: 1 },
  });
  assert.equal(meshEventFor({ event: 'enrol.failed', params: { reason: 'denied' } })?.type, 'mesh.enrol');
  assert.equal(meshEventFor({ event: 'presence.refused', params: { device, reason: 'revoked' } }), null);
  // What waits for the person's confirmation, and how it ended
  const request = { id: 'a'.repeat(32), kind: 'revoke', summary: 'Revoke the device “B”', data: { device }, atMs: 1, expiresMs: 2 };
  assert.deepEqual(meshEventFor({ event: 'signing.pending', params: request }), { type: 'mesh.signature', title: request.summary, signature: { kind: 'pending', request } });
  assert.deepEqual(meshEventFor({ event: 'signing.resolved', params: { id: request.id, kind: 'revoke', outcome: 'expired' } })?.type, 'mesh.signature');
});

test('a signature is confirmed or refused only by its id, and only while the mesh runs', async () => {
  const { host: mesh } = host('signatures');
  await assert.rejects(mesh.approveSignature('not-an-id'), MeshRequestError);
  await assert.rejects(mesh.denySignature('../../x'), MeshRequestError);
  await assert.rejects(mesh.approveSignature('a'.repeat(32)), (error: unknown) => error instanceof MeshError && error.reason === 'unavailable');
  await assert.rejects(mesh.signatures(), (error: unknown) => error instanceof MeshError && error.reason === 'unavailable');
});

test('the core runs the mesh, reads unavailable without a binary, and stops it with the shutdown', async () => {
  const config = { ...tempConfig(), claudeBin: '/nonexistent/claude', secretKey: randomBytes(32).toString('hex') };
  writeFileSync(join(config.dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: join(scratch, 'no-such-mesh') }));
  const core = new Core(config);
  await core.restored;
  assert.equal(core.started.has('mesh'), true);
  assert.equal(core.mesh.status.availability, 'unavailable');
  assert.equal(core.mesh.status.unavailable?.reason, 'no-binary');
  await core.shutdown();
  assert.equal(core.mesh.status.availability, 'unavailable', 'a mesh that never ran stays as it was');
});
