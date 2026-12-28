import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { MeshError } from '../src/mesh/protocol.ts';
import { MESH_VAULT_TOOL, MeshService, type MeshServiceEvent, type MeshServiceStatus } from '../src/mesh/service.ts';
import { MESH_BIN_ENV, MeshSupervisor, type MeshDeath, RELAY_TOKEN_FILE, meshSocketPath, meshThreads } from '../src/mesh/supervisor.ts';
import { SecretVault, VAULT_FILE } from '../src/secret-vault.ts';

/*
 * The mesh's supervisor and service (docs/mesh-daemon.md, "The core side") over a fake daemon: a
 * Node script that speaks the daemon's socket protocol for the identity methods and signatures. What
 * is checked is the core's part: the binary missing, the vault unsealed, the keys kept sealed and
 * handed back after a crash, the capability handed over on stdin and its proofs, a person key kept
 * in the clear sealed at the first start, the daemon stopped with the service, and given up when it
 * keeps dying.
 */

const scratch = mkdtempSync(join(tmpdir(), 'mesh-service-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const FAKE = `#!${process.execPath}
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
if (process.env.FAKE_MODE === 'die') { process.stderr.write('thread panicked\\nat the end'); process.exitCode = 3; return; }
if (process.env.FAKE_MODE === 'panic') { process.stderr.write('claudio-mesh panic at claudio-mesh/src/daemon.rs:12: the state is gone\\n', () => process.kill(process.pid, 'SIGABRT')); return; }
if (process.env.FAKE_MODE === 'survived') { process.stderr.write('claudio-mesh panic at claudio-mesh/src/daemon.rs:12: the state is gone\\n'); process.exitCode = 1; return; }
const socketPath = arg('--socket');
const dataDir = arg('--data-dir');
const stateFile = path.join(dataDir, 'state.json');
const log = (line) => fs.appendFileSync(path.join(dataDir, 'calls.log'), line + '\\n');
// The relay's token, read at start as the real daemon reads it; the test checks what reached it, and how
if (process.argv.includes('--relay-token-file')) {
  const file = arg('--relay-token-file');
  log('relay-token ' + fs.readFileSync(file, 'utf8').trim() + ' mode ' + (fs.statSync(file).mode & 0o777).toString(8));
  log('env ' + JSON.stringify(process.env));
}
log('argv ' + JSON.stringify(process.argv.slice(2)));
const deviceOf = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
let stored = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
let keys = null;
// The capability, from stdin's first line as the real daemon reads it
let secret = null;
let stdinRest = '';
const proofOf = (message) => crypto.createHmac('sha256', secret).update(message).digest('hex');
const checkProof = (message, proof) => { if (!secret || proofOf(message) !== proof) fail('no-capability', 'the proof is not the capability\\'s'); };
let lastSeq = 0;
// The wrap key made since the core last read the keys; the person key sealed under the kept one
let unclaimed = null;
const sealedWith = () => stored && stored.wrapKey;
const seal = () => { unclaimed = crypto.randomBytes(32).toString('hex'); stored.wrapKey = unclaimed; fs.writeFileSync(stateFile, JSON.stringify(stored)); };
const pending = new Map();
const subscribers = new Set();
const emit = (method, params) => { for (const s of subscribers) s.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\\n'); };
const status = () => ({
  state: !stored ? 'new' : !keys ? 'locked' : 'enrolled',
  deviceId: stored ? stored.device : null, deviceName: stored ? stored.deviceName : null,
  person: stored ? stored.person : null, personName: stored ? stored.personName : null,
  holdsPersonKey: !!sealedWith(), addrs: ['127.0.0.1:1'], relay: null, qr: null, enrol: { state: 'idle' },
  holdsProfileKey: !!(keys && keys.profileKey),
});
const fail = (reason, message) => { const e = new Error(message); e.reason = reason; throw e; };
const methods = {
  'identity.status': () => status(),
  'identity.load': (p) => {
    log('identity.load ' + JSON.stringify(p));
    if (!stored || deviceOf(p.deviceKey) !== stored.device) fail('state-mismatch', 'not this device');
    keys = { deviceKey: p.deviceKey, profileKey: p.profileKey || null };
    // A person key in the clear, from a vault of before the sealing: sealed now
    if (p.personKey) { seal(); emit('identity.keys', {}); }
    return status();
  },
  'identity.createPerson': (p) => {
    keys = { deviceKey: crypto.randomBytes(32).toString('hex'), profileKey: crypto.randomBytes(32).toString('hex') };
    stored = { device: deviceOf(keys.deviceKey), deviceName: p.deviceName, person: 'person-' + deviceOf(keys.deviceKey), personName: p.personName };
    seal();
    emit('identity.keys', {});
    emit('devices.changed', {});
    return status();
  },
  'identity.readKeys': (p) => {
    checkProof('claudio-mesh/read-keys\\0' + p.seq, p.proof);
    if (p.seq <= lastSeq) fail('no-capability', 'used already');
    lastSeq = p.seq;
    const out = { deviceKey: keys && keys.deviceKey, personWrapKey: unclaimed, profileKey: keys && keys.profileKey, holdsPersonKey: !!sealedWith() };
    unclaimed = null;
    log('identity.readKeys');
    return out;
  },
  'signing.list': () => ({ requests: [...pending.values()].map((w) => w.request) }),
  'signing.confirm': (p) => {
    checkProof('claudio-mesh/confirm\\0' + p.id + '\\0' + p.decision, p.proof);
    const w = pending.get(p.id);
    if (!w) fail('no-such-signature', 'none waits');
    if (p.decision === 'approve' && p.wrapKey !== sealedWith()) fail('wrong-wrap-key', 'does not open it');
    pending.delete(p.id);
    emit('signing.resolved', { id: p.id, kind: w.request.kind, outcome: p.decision === 'approve' ? 'approved' : 'denied' });
    w.settle(p.decision);
    return {};
  },
  'devices.revoke': (p) => new Promise((resolve, reject) => {
    const id = crypto.randomBytes(16).toString('hex');
    const request = { id, kind: 'revoke', summary: 'Revoke the device', data: { device: p.device }, atMs: Date.now(), expiresMs: Date.now() + 90000 };
    pending.set(id, { request, settle: (decision) => decision === 'approve' ? resolve({}) : reject(Object.assign(new Error('refused'), { reason: 'signature-denied' })) });
    emit('signing.pending', request);
  }),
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
      const answer = (out) => { if (req.id !== undefined) socket.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...out }) + '\\n'); };
      const failed = (e) => answer({ error: { code: -32000, message: e.message, data: { reason: e.reason || 'bad-state' } } });
      if (req.method === 'events.subscribe') { subscribers.add(socket); answer({ result: {} }); continue; }
      // A runtime whose every worker is stuck: the socket takes the probe and nothing answers it
      if (req.method === 'core.liveness' && fs.existsSync(path.join(dataDir, 'mute'))) continue;
      try { Promise.resolve(methods[req.method](req.params)).then((result) => answer({ result }), failed); }
      catch (e) { failed(e); }
    }
  });
});
server.listen(socketPath, () => process.stderr.write('fake claudio-mesh ready\\n'));
const stop = () => { try { fs.unlinkSync(socketPath); } catch {} process.exit(0); };
process.on('SIGTERM', stop);
if (process.argv.includes('--confirm-key-stdin')) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    if (secret) return;
    stdinRest += chunk;
    const nl = stdinRest.indexOf('\\n');
    if (nl >= 0) { secret = Buffer.from(stdinRest.slice(0, nl), 'hex'); log('capability ' + secret.length); }
  });
}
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
  assert.match(kept.personWrapKey ?? '', /^[0-9a-f]{64}$/);
  assert.equal(kept.personKey, undefined, 'the person key itself never reaches the vault');
  assert.match(kept.profileKey ?? '', /^[0-9a-f]{64}$/);
  const onDisk = readFileSync(join(dataDir, VAULT_FILE), 'utf8');
  assert.equal(onDisk.includes(kept.deviceKey ?? '-'), false, 'the device key is sealed on disk');
  assert.equal(onDisk.includes(kept.personWrapKey ?? '-'), false, 'the wrap key is sealed on disk');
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
  assert.ok(calls.includes(`"deviceKey":"${kept.deviceKey}"`) && calls.includes(`"profileKey":"${kept.profileKey}"`), calls);
  assert.equal(calls.includes('personKey'), false, 'the person key is never handed over: it stays sealed in the daemon');
  assert.equal(calls.includes(kept.personWrapKey ?? '-'), false, 'nor its wrap key, but with a confirmation');
  // Each start had its capability on stdin
  assert.equal(calls.split('\n').filter((l) => l === 'capability 32').length, 2, calls);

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

test('a signature waits for the confirmation, proved with the capability handed over on stdin', async (t) => {
  const { dataDir, vault } = setup();
  const events: MeshServiceEvent[] = [];
  const service = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, binPath: fakeBin });
  service.on((event) => events.push(event));
  t.after(() => service.stop());
  service.start();
  await service.ready();
  await service.createPerson('Jose', 'PC-Yeyo');

  const device = 'b'.repeat(64);
  let settled = false;
  const revoked = service.revoke(device, 'lost').then(() => (settled = true));
  const pending = await until('signing.pending', () => events.find((e) => e.event === 'signing.pending'));
  assert.equal(pending.event === 'signing.pending' && pending.params.kind, 'revoke');
  const listed = await service.signatures();
  assert.equal(listed.length, 1);
  const id = listed[0]?.id ?? '';
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(settled, false, 'nothing is signed before the confirmation');
  // The daemon checks the proof against the secret it read on stdin, and the wrap key the vault keeps
  await service.approveSignature(id);
  await revoked;
  assert.ok(events.some((e) => e.event === 'signing.resolved' && e.params.outcome === 'approved'));
  await assert.rejects(service.approveSignature(id), (error: unknown) => error instanceof MeshError && error.reason === 'no-such-signature');

  // Refused: the request that waited fails
  // Watched from the start: the refusal can arrive before the denial's own answer
  const refused = assert.rejects(service.revoke(device), (error: unknown) => error instanceof MeshError && error.reason === 'signature-denied');
  await until('another pending', () => events.filter((e) => e.event === 'signing.pending').length === 2);
  const [second] = await service.signatures();
  assert.ok(second);
  await service.denySignature(second.id);
  await refused;

  // Without the vault's wrap key nothing is sent to open the person key
  const blank = setup();
  const other = new MeshService({ dataDir: join(blank.dataDir, 'mesh'), vault: blank.vault, binPath: fakeBin });
  t.after(() => other.stop());
  other.start();
  await other.ready();
  await assert.rejects(other.approveSignature('0'.repeat(32)), (error: unknown) => error instanceof MeshError && error.reason === 'wrong-wrap-key');
});

test('a person key the vault kept in the clear is sealed at the first start, and the vault keeps its wrap key instead', async (t) => {
  const { dataDir, vault } = setup();
  const meshDir = join(dataDir, 'mesh');
  // What a device of before the sealing holds: the daemon's state, and the three keys in the vault
  const deviceKey = randomBytes(32).toString('hex');
  const personKey = randomBytes(32).toString('hex');
  const profileKey = randomBytes(32).toString('hex');
  const device = createHash('sha256').update(deviceKey).digest('hex').slice(0, 16);
  mkdirSync(meshDir, { recursive: true });
  writeFileSync(join(meshDir, 'state.json'), JSON.stringify({ device, deviceName: 'PC-Yeyo', person: 'p', personName: 'Jose' }));
  await vault.set(MESH_VAULT_TOOL, { deviceKey, personKey, profileKey });

  const service = new MeshService({ dataDir: meshDir, vault, binPath: fakeBin });
  t.after(() => service.stop());
  service.start();
  const ready = await service.ready();
  assert.equal(ready.identity?.holdsPersonKey, true);
  await until('the wrap key in the vault', () => vault.get(MESH_VAULT_TOOL).personWrapKey);
  const kept = vault.get(MESH_VAULT_TOOL);
  assert.equal(kept.personKey, undefined, 'the clear person key left the vault');
  assert.equal(kept.deviceKey, deviceKey);
  assert.equal(kept.profileKey, profileKey);
  const calls = readFileSync(join(meshDir, 'calls.log'), 'utf8');
  assert.ok(calls.includes(`"personKey":"${personKey}"`), 'handed over once, to be sealed');

  // The next start hands over no person key: the sealed one stays, opened only by confirmations
  await service.stop();
  const again = new MeshService({ dataDir: meshDir, vault, binPath: fakeBin });
  t.after(() => again.stop());
  again.start();
  assert.equal((await again.ready()).identity?.holdsPersonKey, true);
  const later = readFileSync(join(meshDir, 'calls.log'), 'utf8').slice(calls.length);
  assert.equal(later.includes('personKey'), false, later);
  assert.equal(vault.get(MESH_VAULT_TOOL).personWrapKey, kept.personWrapKey);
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

test("the relay's token is handed over in a private file read at start, removed once the daemon answers, and never in an argument or the environment", async (t) => {
  const token = 'relay-token-0c7e1d-for-the-daemon-only';
  const meshDir = join(scratch, `data-${++dirs}`, 'mesh');
  const connected: string[] = [];
  let current: string | null = token;
  const supervisor = new MeshSupervisor({ dataDir: meshDir, binPath: fakeBin, relayToken: () => current, listener: { connected: () => connected.push('up') } });
  t.after(() => supervisor.stop());
  assert.equal(supervisor.start(), null);
  await until('the daemon', () => connected.length > 0);
  const file = join(meshDir, RELAY_TOKEN_FILE);
  const lines = readFileSync(join(meshDir, 'calls.log'), 'utf8').split('\n');
  assert.ok(lines.includes(`relay-token ${token} mode 600`), lines.join('\n'));
  const argvLine = lines.find((l) => l.startsWith('argv ')) ?? '';
  const argv = JSON.parse(argvLine.slice('argv '.length)) as string[];
  assert.equal(argv[argv.indexOf('--relay-token-file') + 1], file);
  assert.ok(!argvLine.includes(token), 'never an argument');
  const envLine = lines.find((l) => l.startsWith('env ')) ?? '';
  assert.ok(envLine.length > 0 && !envLine.includes(token), 'never in the environment');
  assert.equal(existsSync(file), false, 'removed once the daemon answered');

  // Without a token (none kept, or a relay that must not get it) no file and no flag
  await supervisor.stop();
  current = null;
  connected.length = 0;
  assert.equal(supervisor.start(), null);
  await until('the daemon again', () => connected.length > 0);
  const last = readFileSync(join(meshDir, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('argv ')).at(-1) ?? '';
  assert.ok(last.length > 0 && !last.includes('--relay-token-file'), last);
  assert.equal(existsSync(file), false);
});

test('a daemon that keeps dying is given up as kept-dying', async () => {
  const { dataDir, vault } = setup();
  const reasons: string[] = [];
  const deaths: MeshDeath[] = [];
  const service = new MeshService({
    dataDir: join(dataDir, 'mesh'),
    vault,
    binPath: fakeBin,
    died: (death) => deaths.push(death),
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
  await until('every death to be told', () => deaths.length === 3);
  assert.deepEqual(deaths[0], { code: 3, signal: null, unresponsive: false, output: ['thread panicked', 'at the end'] });
  await service.stop();
});

test('a daemon that panicked is told with where and why, and only when the panic is what ended it', async () => {
  for (const [mode, panic] of [
    ['panic', { file: 'claudio-mesh/src/daemon.rs', line: 12, message: 'the state is gone' }],
    ['survived', undefined],
  ] as const) {
    const { dataDir, vault } = setup();
    const deaths: MeshDeath[] = [];
    const service = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, binPath: fakeBin, died: (death) => deaths.push(death), env: { FAKE_MODE: mode }, maxRestarts: 0 });
    service.start();
    await until('the death to be told', () => deaths.length === 1);
    assert.deepEqual(deaths[0]?.panic, panic, mode);
    await service.stop();
  }
});

test('a daemon that stops answering fails calls at once, then is killed and started again', async (t) => {
  const { dataDir, vault } = setup();
  const logs: string[] = [];
  const events: MeshServiceEvent[] = [];
  const deaths: MeshDeath[] = [];
  const service = new MeshService({
    dataDir: join(dataDir, 'mesh'),
    vault,
    binPath: fakeBin,
    died: (death) => deaths.push(death),
    livenessIntervalMs: 100,
    livenessTimeoutMs: 200,
    livenessFailures: 4,
    restartDelayMs: () => 10,
    log: (m) => logs.push(m),
  });
  service.on((e) => events.push(e));
  service.start();
  assert.equal((await service.ready()).availability, 'running');
  const frozen = service.pid;
  assert.ok(frozen);
  t.after(async () => {
    if (alive(frozen)) process.kill(frozen, 'SIGKILL');
    await service.stop();
  });

  // A stopped process is what a daemon whose runtime froze looks like: its socket takes the bytes, nothing answers
  process.kill(frozen, 'SIGSTOP');
  await until('the first missed probe', () => logs.some((l) => l.includes('no answer to a liveness probe')));
  assert.equal(service.status.availability, 'running', 'one miss restarts nothing');
  const asked = Date.now();
  await assert.rejects(service.identity(), (error: unknown) => error instanceof MeshError && error.reason === 'unavailable');
  assert.ok(Date.now() - asked < 1_000, 'the call failed at once, without waiting for its 30 s');

  await until('the restart', () => service.pid !== null && service.pid !== frozen);
  assert.equal(alive(frozen), false, 'the frozen daemon was killed');
  assert.ok(logs.some((l) => l.includes('stopped answering (4 liveness probes in a row') && l.includes('restart 1')), logs.join('\n'));
  assert.ok(events.some((e) => e.event === 'status' && e.params.availability === 'starting'));
  await until('running again', () => service.status.availability === 'running');
  assert.equal((await service.identity()).state, 'new', 'the new daemon answers calls');
  await service.stop();
  assert.deepEqual(deaths.map((death) => [death.signal, death.unresponsive]), [['SIGKILL', true]], 'the one it was killed for, and not the stop');
});

test('a daemon that misses a probe and answers again keeps running, and the misses count from zero again', async (t) => {
  const { dataDir, vault } = setup();
  const logs: string[] = [];
  const service = new MeshService({
    dataDir: join(dataDir, 'mesh'),
    vault,
    binPath: fakeBin,
    livenessIntervalMs: 50,
    livenessTimeoutMs: 250,
    livenessFailures: 4,
    log: (m) => logs.push(m),
  });
  service.start();
  await service.ready();
  const pid = service.pid;
  assert.ok(pid);
  t.after(async () => {
    if (alive(pid)) process.kill(pid, 'SIGCONT');
    await service.stop();
  });
  const count = (text: string): number => logs.filter((l) => l.includes(text)).length;

  for (const round of [1, 2]) {
    process.kill(pid, 'SIGSTOP');
    // Each pause is a first miss again: the answer between them reset the count
    await until(`miss ${round}`, () => count('(1 of 4 in a row)') === round);
    process.kill(pid, 'SIGCONT');
    await until(`answer ${round}`, () => count('answered again after') === round);
    assert.equal((await service.identity()).state, 'new', 'calls go through again once it answers');
  }
  assert.equal(service.pid, pid);
  assert.equal(count('(2 of 4 in a row)'), 0, logs.join('\n'));
  assert.equal(count('stopped answering'), 0);
  assert.equal(service.status.availability, 'running');
});

test("a probe whose answer arrived while the core's own loop was busy counts as answered", async (t) => {
  const { dataDir } = setup();
  const supervisor = new MeshSupervisor({ dataDir: join(dataDir, 'mesh'), binPath: fakeBin, livenessIntervalMs: 60_000 });
  t.after(() => supervisor.stop());
  assert.equal(supervisor.start(), null);
  await supervisor.client.waitConnected(10_000);
  const probe = supervisor.client.probe(20);
  // The daemon answers in its own process meanwhile; the probe's timer is due before the loop reads it
  const busyUntil = Date.now() + 300;
  while (Date.now() < busyUntil) {
    // the core's loop held up
  }
  assert.equal(await probe, 'answered');
  // The daemon answers the probe's unknown method with an error, which counts as an answer too
  assert.equal(await supervisor.client.probe(5_000), 'answered');
});

/** How many daemons were started on this data directory: the fake logs its arguments once at each start */
const starts = (meshDir: string): number => readFileSync(join(meshDir, 'calls.log'), 'utf8').split('\n').filter((line) => line.startsWith('argv ')).length;

test('a daemon that connects and never answers the probe is killed three times, then given up as kept-dying, and spawns no more', async (t) => {
  const { dataDir, vault } = setup();
  const meshDir = join(dataDir, 'mesh');
  mkdirSync(meshDir, { recursive: true });
  writeFileSync(join(meshDir, 'mute'), '');
  const deaths: MeshDeath[] = [];
  const logs: string[] = [];
  // Production's proportions, the 10 s probe as 20 ms: a 5 s timeout, 3 misses, crashes counted over
  // 60 s (6 probes), kills over 15 min (90 probes), the count cleared after 10 min of answers (60).
  // A kill-and-restart cycle then outlasts the crash window, as the 46 s cycle of CLAUDIO-3 did
  const service = new MeshService({
    dataDir: meshDir,
    vault,
    binPath: fakeBin,
    died: (death) => deaths.push(death),
    log: (m) => logs.push(m),
    livenessIntervalMs: 20,
    livenessTimeoutMs: 10,
    livenessFailures: 3,
    restartWindowMs: 120,
    unresponsiveWindowMs: 1_800,
    answeredResetMs: 1_200,
    restartDelayMs: () => 10,
  });
  t.after(() => service.stop());
  service.start();
  await until('the mesh given up', () => service.status.availability === 'unavailable', 20_000);
  assert.equal(service.status.unavailable?.reason, 'kept-dying');
  assert.match(service.status.unavailable?.message ?? '', /stopped answering.*, and stopped answering again after each of its last 2 restarts$/);
  assert.equal(service.pid, null);
  await until('every death to be told', () => deaths.length === 3);
  assert.deepEqual(
    deaths.map((death) => [death.signal, death.unresponsive]),
    [
      ['SIGKILL', true],
      ['SIGKILL', true],
      ['SIGKILL', true],
    ],
  );
  assert.equal(starts(meshDir), 3);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(starts(meshDir), 3, 'no daemon started after the mesh was given up');
  assert.equal(service.pid, null);
  assert.equal(logs.filter((l) => l.includes('restart ')).length, 2, logs.join('\n'));
  if (process.platform === 'linux') {
    // What its threads were doing, read just before the kill, on the death and in what is reported
    const threads = deaths[0]?.threads;
    assert.ok(threads && threads.total > 0, JSON.stringify(deaths[0]));
    assert.equal(threads.running + threads.futex + threads.disk + threads.other, threads.total);
    assert.match(deaths[0]?.output.at(-1) ?? '', /^threads before the kill: \d+ in all, \d+ running, \d+ waiting on a futex, \d+ in disk wait, \d+ other$/);
  }
});

test('a daemon that answered long enough clears the count of kills, so a later freeze restarts it again', async (t) => {
  const { dataDir, vault } = setup();
  const meshDir = join(dataDir, 'mesh');
  mkdirSync(meshDir, { recursive: true });
  const mute = join(meshDir, 'mute');
  writeFileSync(mute, '');
  const deaths: MeshDeath[] = [];
  const service = new MeshService({
    dataDir: meshDir,
    vault,
    binPath: fakeBin,
    died: (death) => deaths.push(death),
    livenessIntervalMs: 20,
    // A healthy daemon on a loaded machine still answers within it
    livenessTimeoutMs: 200,
    livenessFailures: 3,
    restartWindowMs: 120,
    // Long enough that the first two kills are still in it when the third comes
    unresponsiveWindowMs: 60_000,
    answeredResetMs: 600,
    restartDelayMs: () => 10,
  });
  t.after(() => service.stop());
  service.start();
  await until('two kills', () => deaths.length === 2, 20_000);
  rmSync(mute);
  await until('running again', () => service.status.availability === 'running');
  const healthy = service.pid;
  // Answers for longer than the reset asks
  await new Promise((r) => setTimeout(r, 1_000));
  assert.equal(service.pid, healthy);
  writeFileSync(mute, '');
  await until('the third kill', () => deaths.length === 3, 20_000);
  await until('a restart after it', () => service.pid !== null && service.pid !== healthy, 10_000);
  assert.notEqual(service.status.availability, 'unavailable');
});

test("a daemon's threads are counted by what they wait on, from /proc", () => {
  const proc = join(scratch, 'proc');
  const thread = (tid: number, state: string, wchan: string): void => {
    mkdirSync(join(proc, '42', 'task', String(tid)), { recursive: true });
    // The command name may hold spaces and parentheses: the state is the field after the last `)`
    writeFileSync(join(proc, '42', 'task', String(tid), 'stat'), `${tid} (tokio-runtime (w)) ${state} 1 42 42 0 -1 4194560`);
    writeFileSync(join(proc, '42', 'task', String(tid), 'wchan'), wchan);
  };
  thread(42, 'S', 'do_epoll_wait');
  thread(43, 'S', 'futex_wait_queue');
  thread(44, 'S', 'futex_do_wait');
  thread(45, 'R', '0');
  thread(46, 'D', 'folio_wait_bit_common');
  thread(47, 'T', 'do_signal_stop');
  assert.deepEqual(meshThreads(42, proc), { total: 6, running: 1, futex: 2, disk: 1, other: 2 });
  assert.equal(meshThreads(7, proc), null, 'a process that is gone has nothing to count');
});
