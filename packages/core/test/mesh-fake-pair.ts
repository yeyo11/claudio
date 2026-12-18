import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Fake `claudio-mesh` daemons that forward between each other, for tests that run whole cores
 * (packages/core/test/mesh-host-forward.test.ts, apps/api/test/mesh-devices.test.ts). Each is a
 * Node script the core's supervisor runs as its daemon binary. It speaks the socket protocol the core
 * uses (docs/mesh-daemon.md): `identity.status` (always enrolled), `presence.list`, `devices.list`,
 * `forward.serve`, `forward.open` and `forward.accept`, and relays tunnel frames byte for byte to the
 * other fake, which hands them to its core as the real target daemon does, with the claim
 * `from: {person, device, deviceName}` and only the allowlisted request headers. What is real is
 * every byte on the cores' side; the iroh hop is a Unix socket here.
 *
 * The fakes find each other through a registry directory: `<device>` holds the socket path while
 * the daemon runs, and `<device>.serving` the API range while its core serves. A test may write
 * both for a phantom device to make it look on, serving or out of range.
 */

export interface FakeDevice {
  device: string;
  name: string;
}

export const fakeDeviceId = (name: string): string => createHash('sha256').update(`fake-device:${name}`).digest('hex');

const SCRIPT = String.raw`
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = JSON.parse(CONFIG_JSON);
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const socketPath = arg('--socket');
const registry = config.registry;
const self = config.self;
const subscribers = new Set();
const pending = new Map();
let serving = null;
const REQUEST_HEADERS = new Set(['accept', 'accept-language', 'cache-control', 'content-type', 'if-match', 'if-modified-since', 'if-none-match', 'last-event-id', 'range', 'sec-websocket-protocol']);
const peerFile = (device) => path.join(registry, device);
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const rangeOf = (device) => { const t = read(peerFile(device) + '.serving'); return t ? JSON.parse(t) : null; };
const fail = (reason, message) => { const e = new Error(message); e.reason = reason; throw e; };
const line = (socket, value) => socket.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const status = () => ({ state: 'enrolled', deviceId: self.device, deviceName: self.name, person: config.person, personName: config.personName, holdsPersonKey: true, holdsProfileKey: false, addrs: ['127.0.0.1:1'], relay: null, qr: null, enrol: { state: 'idle' } });
const presence = () => config.peers.map((peer) => {
  const online = read(peerFile(peer.device)) !== null;
  return { device: peer.device, name: peer.name, online, sinceMs: online ? 1 : null, lastSeenMs: online ? Date.now() : null, rttMs: online ? 1 : null, addrs: [], apiVersion: online ? rangeOf(peer.device) : null, capacity: null };
});
const methods = {
  'identity.status': () => status(),
  'presence.list': () => ({ devices: presence() }),
  'devices.list': () => ({ person: config.person, personName: config.personName, devices: [{ device: self.device, name: self.name, enrolledMs: 1, holdsPersonKey: true, revoked: null, self: true, online: true }, ...presence().map((p) => ({ device: p.device, name: p.name, enrolledMs: 1, holdsPersonKey: false, revoked: null, self: false, online: p.online }))] }),
  'capacity.report': () => ({}),
};
/** Relays raw bytes both ways once both ends are set, the bytes that came early first */
const join2 = (a, aEarly, b, bEarly) => {
  if (aEarly.length) b.write(aEarly);
  if (bEarly.length) a.write(bEarly);
  a.pipe(b); b.pipe(a);
  a.on('close', () => b.end()); b.on('close', () => a.end());
  a.on('error', () => b.destroy()); b.on('error', () => a.destroy());
  a.resume(); b.resume();
};
function forwardOpen(socket, req, rest) {
  const p = req.params;
  const peer = config.peers.find((d) => d.device === p.device);
  const refuse = (reason, message) => { line(socket, { id: req.id, error: { code: -32000, message, data: { reason } } }); socket.end(); };
  if (!peer) return refuse('no-such-device', 'not one of your devices');
  const target = read(peerFile(peer.device));
  if (target === null) return refuse('device-offline', peer.name + ' is offline');
  const range = rangeOf(peer.device);
  if (!range) return refuse('not-serving', "the device's core does not serve forwarded requests");
  if (p.apiVersion > range.current || p.apiVersion < range.min) return refuse('version-mismatch', p.apiVersion > range.current ? 'update ' + peer.name : 'update this device');
  if (!/^\/api\//.test(p.path) || /^\/api\/(servers|server-links|forward)(\/|$|\?)/i.test(p.path)) return refuse('bad-path', 'not a path the gateway forwards');
  const out = net.connect(target);
  out.on('error', () => refuse('device-offline', peer.name + ' went away'));
  out.on('connect', () => {
    line(out, { id: 1, method: 'fake.incoming', params: { from: { person: config.person, device: self.device, deviceName: self.name }, kind: p.kind, method: p.method, path: p.path, headers: p.headers } });
  });
  let buffered = Buffer.alloc(0);
  const onData = (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    const nl = buffered.indexOf(10);
    if (nl < 0) return;
    out.off('data', onData);
    out.pause();
    const answer = JSON.parse(buffered.subarray(0, nl).toString('utf8'));
    const early = buffered.subarray(nl + 1);
    if (answer.error) { line(socket, { id: req.id, error: answer.error }); socket.end(); out.destroy(); return; }
    line(socket, { id: req.id, result: { device: peer.device, name: peer.name } });
    join2(socket, rest, out, early);
  };
  out.on('data', onData);
}
function incoming(socket, req, rest) {
  if (!serving) { line(socket, { id: req.id, error: { code: -32000, message: 'no core serves here', data: { reason: 'not-serving' } } }); socket.end(); return; }
  const id = crypto.randomBytes(8).toString('hex');
  const headers = {};
  for (const [k, v] of Object.entries(req.params.headers || {})) if (REQUEST_HEADERS.has(k.toLowerCase())) headers[k.toLowerCase()] = v;
  pending.set(id, { socket, rest, params: { ...req.params, headers } });
  line(socket, { id: req.id, result: {} });
  line(serving, { method: 'forward.incoming', params: { id } });
}
function accept(socket, req, rest) {
  const held = pending.get(req.params.id);
  if (!held) { line(socket, { id: req.id, error: { code: -32000, message: 'no such request', data: { reason: 'bad-params' } } }); socket.end(); return; }
  pending.delete(req.params.id);
  line(socket, { id: req.id, result: { from: held.params.from, kind: held.params.kind, method: held.params.method, path: held.params.path, headers: held.params.headers } });
  join2(socket, rest, held.socket, held.rest);
}
try { fs.unlinkSync(socketPath); } catch {}
const server = net.createServer((socket) => {
  let buffer = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('close', () => {
    subscribers.delete(socket);
    if (serving === socket) { serving = null; try { fs.unlinkSync(peerFile(self.device) + '.serving'); } catch {} }
  });
  const onData = (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let nl;
    while ((nl = buffer.indexOf(10)) >= 0) {
      const req = JSON.parse(buffer.subarray(0, nl).toString('utf8'));
      buffer = buffer.subarray(nl + 1);
      const tunnel = { 'forward.open': forwardOpen, 'fake.incoming': incoming, 'forward.accept': accept }[req.method];
      if (tunnel) {
        socket.off('data', onData);
        socket.pause();
        const rest = buffer;
        buffer = Buffer.alloc(0);
        tunnel(socket, req, rest);
        return;
      }
      let out;
      if (req.method === 'events.subscribe') { subscribers.add(socket); out = { result: {} }; }
      else if (req.method === 'forward.serve') {
        serving = socket;
        fs.writeFileSync(peerFile(self.device) + '.serving', JSON.stringify(req.params.apiVersion));
        out = { result: {} };
      } else {
        try { const m = methods[req.method]; if (!m) fail('rpc', 'unknown method ' + req.method); out = { result: m(req.params) }; }
        catch (e) { out = { error: { code: -32000, message: e.message, data: { reason: e.reason || 'bad-state' } } }; }
      }
      if (req.id !== undefined) line(socket, { id: req.id, ...out });
    }
  };
  socket.on('data', onData);
});
server.listen(socketPath, () => {
  fs.writeFileSync(peerFile(self.device), socketPath);
  process.stderr.write('fake claudio-mesh ready\n');
});
const stop = () => {
  try { fs.unlinkSync(peerFile(self.device)); } catch {}
  try { fs.unlinkSync(peerFile(self.device) + '.serving'); } catch {}
  try { fs.unlinkSync(socketPath); } catch {}
  process.exit(0);
};
process.on('SIGTERM', stop);
if (process.argv.includes('--exit-with-stdin')) { process.stdin.on('end', stop); process.stdin.resume(); }
`;

export interface FakeMesh {
  registry: string;
  devices: FakeDevice[];
  /** The daemon binary for one device: a script that knows the others */
  binFor(device: FakeDevice): string;
  /** Makes a device that runs no daemon look on, and serving `range` when given */
  phantom(device: FakeDevice, range: { current: number; min: number } | null): void;
}

/** Fake daemons for `names`, all of one person, each knowing the others */
export function fakeMesh(dir: string, names: string[]): FakeMesh {
  const registry = join(dir, 'registry');
  mkdirSync(registry, { recursive: true });
  const devices = names.map((name) => ({ device: fakeDeviceId(name), name }));
  const person = fakeDeviceId('person');
  return {
    registry,
    devices,
    binFor(device) {
      const config = { registry, self: device, person, personName: 'Jose', peers: devices.filter((d) => d.device !== device.device) };
      const bin = join(dir, `fake-mesh-${device.name}`);
      writeFileSync(bin, `#!${process.execPath}\nconst CONFIG_JSON = ${JSON.stringify(JSON.stringify(config))};\n${SCRIPT}`);
      chmodSync(bin, 0o755);
      return bin;
    },
    phantom(device, range) {
      writeFileSync(join(registry, device.device), join(dir, 'no-such-socket'));
      if (range) writeFileSync(join(registry, `${device.device}.serving`), JSON.stringify(range));
      else rmSync(join(registry, `${device.device}.serving`), { force: true });
    },
  };
}
