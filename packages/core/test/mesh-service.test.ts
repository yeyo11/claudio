import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { MeshError } from '../src/mesh/protocol.ts';
import { MESH_VAULT_TOOL, MeshService, type MeshServiceEvent, type MeshServiceStatus } from '../src/mesh/service.ts';
import { MESH_BIN_ENV, MeshSupervisor, meshSocketPath } from '../src/mesh/supervisor.ts';
import { SecretVault, VAULT_FILE } from '../src/secret-vault.ts';

/*
 * The mesh's supervisor and service (docs/mesh-daemon.md, "The core side") over a fake daemon: a
 * Node script that speaks the daemon's socket protocol for the identity methods. What is checked is
 * the core's part: the binary missing, the vault unsealed, the keys kept sealed and handed back after
 * a crash, the daemon stopped with the service, and given up when it keeps dying.
 */

const scratch = mkdtempSync(join(tmpdir(), 'mesh-service-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const FAKE = `#!${process.execPath}
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
if (process.env.FAKE_MODE === 'die') process.exit(3);
const socketPath = arg('--socket');
const dataDir = arg('--data-dir');
const stateFile = path.join(dataDir, 'state.json');
const log = (line) => fs.appendFileSync(path.join(dataDir, 'calls.log'), line + '\\n');
const deviceOf = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
let stored = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
let keys = null;
const subscribers = new Set();
const emit = (method, params) => { for (const s of subscribers) s.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\\n'); };
const status = () => ({
  state: !stored ? 'new' : !keys ? 'locked' : 'enrolled',
  deviceId: stored ? stored.device : null, deviceName: stored ? stored.deviceName : null,
  person: stored ? stored.person : null, personName: stored ? stored.personName : null,
  holdsPersonKey: !!(keys && keys.personKey), addrs: ['127.0.0.1:1'], relay: null, qr: null, enrol: { state: 'idle' },
  holdsProfileKey: !!(keys && keys.profileKey),
});
const fail = (reason, message) => { const e = new Error(message); e.reason = reason; throw e; };
const methods = {
  'identity.status': () => status(),
  'identity.load': (p) => {
    log('identity.load ' + JSON.stringify(p));
    if (!stored || deviceOf(p.deviceKey) !== stored.device) fail('state-mismatch', 'not this device');
    keys = { deviceKey: p.deviceKey, personKey: p.personKey || null, profileKey: p.profileKey || null };
    return status();
  },
  'identity.createPerson': (p) => {
    keys = { deviceKey: crypto.randomBytes(32).toString('hex'), personKey: crypto.randomBytes(32).toString('hex'), profileKey: crypto.randomBytes(32).toString('hex') };
    stored = { device: deviceOf(keys.deviceKey), deviceName: p.deviceName, person: deviceOf(keys.personKey), personName: p.personName };
    fs.writeFileSync(stateFile, JSON.stringify(stored));
    emit('identity.keys', keys);
    emit('devices.changed', {});
    return { ...status(), keys };
  },
  'devices.list': () => ({ person: stored && stored.person, personName: stored && stored.personName, devices: [] }),
};
try { fs.unlinkSync(socketPath); } catch {}
const server = net.createServer((socket) => {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  socket.on('close', () => subscribers.delete(socket));
  socket.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\\n')) >= 0) {
      const req = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      let out;
      if (req.method === 'events.subscribe') { subscribers.add(socket); out = { result: {} }; }
      else {
        try { out = { result: methods[req.method](req.params) }; }
        catch (e) { out = { error: { code: -32000, message: e.message, data: { reason: e.reason || 'bad-state' } } }; }
      }
      if (req.id !== undefined) socket.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...out }) + '\\n');
    }
  });
});
server.listen(socketPath, () => process.stderr.write('fake claudio-mesh ready\\n'));
const stop = () => { try { fs.unlinkSync(socketPath); } catch {} process.exit(0); };
process.on('SIGTERM', stop);
if (process.argv.includes('--exit-with-stdin')) { process.stdin.on('end', stop); process.stdin.resume(); }
`;

const fakeBin = join(scratch, 'fake-claudio-mesh');
writeFileSync(fakeBin, FAKE);
chmodSync(fakeBin, 0o755);

let dirs = 0;
function setup(options: { sealed?: boolean; dataDir?: string; secretKey?: string } = {}): { dataDir: string; vault: SecretVault; secretKey: string } {
  const dataDir = options.dataDir ?? join(scratch, `data-${++dirs}`);
  const secretKey = options.secretKey ?? randomBytes(32).toString('hex');
  const vault = new SecretVault({ dataDir, secretKey: options.sealed === false ? undefined : secretKey });
  return { dataDir, vault, secretKey };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until<T>(what: string, probe: () => T | null | undefined | false, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('without a binary the mesh is unavailable, and its calls say so', async () => {
  const { dataDir, vault } = setup();
  const missing = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, env: {} });
  const status = missing.start();
  assert.equal(status.availability, 'unavailable');
  assert.equal(status.unavailable?.reason, 'no-binary');
  await assert.rejects(missing.identity(), (error: unknown) => error instanceof MeshError && error.reason === 'unavailable');
  await missing.stop();
  assert.equal(missing.status.availability, 'unavailable');

  const wrongPath = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, env: { [MESH_BIN_ENV]: join(scratch, 'no-such-binary') } });
  assert.equal(wrongPath.start().unavailable?.reason, 'no-binary');
  // A binary installed later is found on the next start
  const later = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, binPath: join(scratch, 'later-bin') });
  assert.equal(later.start().unavailable?.reason, 'no-binary');
  writeFileSync(join(scratch, 'later-bin'), FAKE);
  chmodSync(join(scratch, 'later-bin'), 0o755);
  assert.equal(later.start().availability, 'starting');
  assert.equal((await later.ready()).availability, 'running');
  await later.stop();
});

test('a vault that writes plain values gets no mesh: the keys would sit in clear', () => {
  const { dataDir, vault } = setup({ sealed: false });
  const service = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, binPath: fakeBin });
  const status = service.start();
  assert.equal(status.availability, 'unavailable');
  assert.equal(status.unavailable?.reason, 'vault-unsealed');
  assert.equal(service.pid, null, 'no daemon was started');
});

test('the keys go to the sealed vault, never to callers, and are handed back after a crash', async (t) => {
  const { dataDir, vault, secretKey } = setup();
  const meshDir = join(dataDir, 'mesh');
  const events: MeshServiceEvent[] = [];
  const service = new MeshService({ dataDir: meshDir, vault, binPath: fakeBin, restartDelayMs: () => 20, readyTimeoutMs: 5_000 });
  service.on((event) => events.push(event));
  t.after(() => service.stop());
  assert.equal(service.start().availability, 'starting');
  const ready = await service.ready();
  assert.equal(ready.availability, 'running');
  assert.equal(ready.identity?.state, 'new');

  const created = await service.createPerson('Jose', 'PC-Yeyo');
  assert.equal(created.state, 'enrolled');
  assert.equal('keys' in created, false, 'the keys stay inside the service');
  const kept = vault.get(MESH_VAULT_TOOL);
  assert.match(kept.deviceKey ?? '', /^[0-9a-f]{64}$/);
  assert.match(kept.personKey ?? '', /^[0-9a-f]{64}$/);
  assert.match(kept.profileKey ?? '', /^[0-9a-f]{64}$/);
  const onDisk = readFileSync(join(dataDir, VAULT_FILE), 'utf8');
  assert.equal(onDisk.includes(kept.deviceKey ?? '-'), false, 'the device key is sealed on disk');
  assert.equal(onDisk.includes(kept.personKey ?? '-'), false, 'the person key is sealed on disk');
  assert.equal(onDisk.includes(kept.profileKey ?? '-'), false, 'the profile key is sealed on disk');
  await until('devices.changed', () => events.some((e) => e.event === 'devices.changed'));
  assert.equal(
    events.some((e) => (e.event as string) === 'identity.keys'),
    false,
    'the keys event is not passed on',
  );

  // The daemon dies: it is started again and its keys handed back from the vault
  const firstPid = service.pid;
  assert.ok(firstPid);
  events.length = 0;
  process.kill(firstPid, 'SIGKILL');
  await until('the restart', () => service.pid !== null && service.pid !== firstPid);
  const back = await until('running again', () => service.status.availability === 'running' && service.status.identity?.state === 'enrolled' && service.status);
  assert.equal(back.keysMissing, false);
  assert.ok(events.some((e) => e.event === 'status' && e.params.availability === 'starting'));
  const calls = readFileSync(join(meshDir, 'calls.log'), 'utf8');
  assert.ok(calls.includes(`"deviceKey":"${kept.deviceKey}"`) && calls.includes(`"personKey":"${kept.personKey}"`) && calls.includes(`"profileKey":"${kept.profileKey}"`), calls);

  // The core shuts down: the daemon goes with it
  const pid = service.pid;
  assert.ok(pid);
  await service.stop();
  assert.equal(alive(pid), false);
  assert.equal(service.status.availability, 'stopped');
  assert.equal(existsSync(meshSocketPath(meshDir)), false);

  // Another start of the core: a new service on the same data loads the same keys
  const again = new MeshService({ dataDir: meshDir, vault: new SecretVault({ dataDir, secretKey }), binPath: fakeBin });
  again.start();
  t.after(() => again.stop());
  const loaded = await again.ready();
  assert.equal(loaded.identity?.state, 'enrolled');
  assert.equal(loaded.identity?.personName, 'Jose');
});

test('a daemon state whose keys the vault lost reads as keysMissing', async (t) => {
  const { dataDir, vault } = setup();
  const meshDir = join(dataDir, 'mesh');
  const first = new MeshService({ dataDir: meshDir, vault, binPath: fakeBin });
  first.start();
  await first.ready();
  await first.createPerson('Jose', 'PC-Yeyo');
  await first.stop();

  // The same daemon data with a vault that has no keys (another key, a lost secrets.json)
  const other = setup({ dataDir: join(scratch, `data-${++dirs}`) });
  const service = new MeshService({ dataDir: meshDir, vault: other.vault, binPath: fakeBin });
  t.after(() => service.stop());
  service.start();
  const status: MeshServiceStatus = await service.ready();
  assert.equal(status.availability, 'running');
  assert.equal(status.identity?.state, 'locked');
  assert.equal(status.keysMissing, true);

  // Keys that do not match the state are refused by the daemon, and said so
  await other.vault.set(MESH_VAULT_TOOL, { deviceKey: randomBytes(32).toString('hex') });
  const retry = new MeshService({ dataDir: meshDir, vault: other.vault, binPath: fakeBin });
  t.after(() => retry.stop());
  await service.stop();
  retry.start();
  const refused = await retry.ready();
  assert.equal(refused.keysMissing, true);
  assert.match(refused.loadError ?? '', /not this device/);
});

test('a data directory too long for a socket path gets a private directory, never a name another user can take first', async (t) => {
  const long = join(scratch, 'l'.repeat(120));
  // $XDG_RUNTIME_DIR when it is this user's and private
  const runtime = mkdtempSync(join(scratch, 'run-'));
  assert.ok(meshSocketPath(long, { XDG_RUNTIME_DIR: runtime }).startsWith(join(runtime, 'claudio-mesh-')));
  // Otherwise a directory of its own in the temp directory, under a name nobody can work out before
  const open = mkdtempSync(join(scratch, 'open-'));
  chmodSync(open, 0o755);
  const first = meshSocketPath(long, { XDG_RUNTIME_DIR: open });
  const second = meshSocketPath(long, {});
  assert.equal(dirname(dirname(first)), tmpdir());
  assert.notEqual(dirname(first), dirname(second), 'the name does not follow from the data directory');
  assert.equal(existsSync(dirname(first)), false, 'made only when the daemon starts');

  const saved = process.env.XDG_RUNTIME_DIR;
  delete process.env.XDG_RUNTIME_DIR;
  t.after(() => {
    if (saved !== undefined) process.env.XDG_RUNTIME_DIR = saved;
  });
  const connected: string[] = [];
  const supervisor = new MeshSupervisor({ dataDir: long, binPath: fakeBin, listener: { connected: () => connected.push('up') } });
  t.after(() => supervisor.stop());
  const socketDir = dirname(supervisor.socketPath);
  assert.equal(dirname(socketDir), tmpdir());
  assert.equal(supervisor.start(), null);
  await until('the daemon', () => connected.length > 0);
  const stat = lstatSync(socketDir);
  assert.equal(stat.mode & 0o777, 0o700);
  assert.equal(stat.uid, process.getuid?.());
  await supervisor.stop();
  assert.equal(existsSync(socketDir), false, 'the directory goes with the daemon');
  // Started again, the directory is made again
  connected.length = 0;
  assert.equal(supervisor.start(), null);
  await until('the daemon again', () => connected.length > 0);
  assert.equal(lstatSync(socketDir).mode & 0o777, 0o700);
});

test('a daemon that keeps dying is given up as kept-dying', async () => {
  const { dataDir, vault } = setup();
  const reasons: string[] = [];
  const service = new MeshService({
    dataDir: join(dataDir, 'mesh'),
    vault,
    binPath: fakeBin,
    env: { FAKE_MODE: 'die' },
    maxRestarts: 2,
    restartDelayMs: () => 10,
    log: (m) => reasons.push(m),
  });
  service.start();
  const status = await service.ready(10_000);
  assert.equal(status.availability, 'unavailable');
  assert.equal(status.unavailable?.reason, 'kept-dying');
  assert.equal(reasons.filter((r) => r.includes('restart')).length, 2);
  assert.equal(service.pid, null);
  await service.stop();
});
