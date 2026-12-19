#!/usr/bin/env node
// Stands in for the `claudio-mesh` daemon where the real one cannot run: the e2e specs of the Me
// page (e2e/specs/me-page.spec.mjs) and the core's tests of what the Me page asks. It speaks the
// socket protocol of docs/mesh-daemon.md, newline-delimited JSON-RPC, for one person on one device:
//
//   identity.status, identity.createPerson, identity.readKeys, identity.exportRecoveryFile
//   devices.list, devices.enrolOpen, devices.enrolClose, devices.enrolPending, devices.enrolApprove,
//   devices.enrolDeny, devices.revoke, devices.rename
//   signing.list, signing.confirm
//   presence.list, presence.setKind, capacity.report, forward.serve, events.subscribe
//
// It starts with no person. Opening the enrolment window makes one new device ask to join 400 ms
// later, as a laptop would after reading the QR: "Portátil", showing the code 481207. Once linked it
// says it is a laptop (`kind` in `presence.list`), and keeps what the approval chose it takes
// (`takes`); this device's own kind is kept as `kind` in the state file. Every call
// that signs with the person key (approving an enrolment, revoking or renaming a device, the
// recovery file) waits as the real daemon's do, listed by `signing.list` and announced by
// `signing.pending`, until `signing.confirm` approves or denies it, or 90 s pass. Three wrong codes
// refuse a request. Proofs and wrap keys are taken on trust: what is tested is the core and the
// page, not the daemon's cryptography.
//
// The state is kept in `<data-dir>/fake-mesh-state.json`, so a restarted core finds the same person.
// Methods it does not know answer the protocol's error, as a daemon of another version would.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const socketPath = arg('--socket');
const dataDir = arg('--data-dir') ?? '.';
const stateFile = join(dataDir, 'fake-mesh-state.json');

const NEW_DEVICE_NAME = 'Portátil';
const NEW_DEVICE_CODE = '481207';
const SIGNATURE_TTL_MS = 90_000;
const MAX_WRONG_CODES = 3;

const hex = (text) => createHash('sha256').update(text).digest('hex');
const selfId = hex(`fake-mesh-self:${dataDir}`);

const blank = () => ({ person: null, personName: null, deviceName: null, holdsPersonKey: false, devices: [], keysRead: false, joined: 0 });
let state = blank();
try {
  if (existsSync(stateFile)) state = { ...blank(), ...JSON.parse(readFileSync(stateFile, 'utf8')) };
} catch {
  state = blank();
}
const save = () => {
  const tmp = `${stateFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, stateFile);
};

/** Open enrolment window, the requests waiting in it and the signatures waiting for the person */
let windowExpiresMs = null;
const requests = new Map();
const signatures = new Map();
const subscribers = new Set();

const line = (socket, value) => {
  if (!socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
};
const emit = (event, params) => {
  for (const socket of subscribers) line(socket, { method: event, params });
};
class Refusal extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}
const refuse = (reason, message) => {
  throw new Refusal(reason, message);
};

const enrolled = () => state.person !== null;
const qrPayload = () => `claudio-mesh:v1:${Buffer.from(JSON.stringify({ device: selfId, addrs: ['127.0.0.1:7777'] })).toString('base64url')}`;

function identity() {
  const open = windowExpiresMs !== null && windowExpiresMs > Date.now();
  return {
    state: enrolled() ? 'enrolled' : 'new',
    deviceId: selfId,
    deviceName: state.deviceName,
    person: state.person,
    personName: state.personName,
    holdsPersonKey: state.holdsPersonKey,
    holdsProfileKey: false,
    addrs: ['127.0.0.1:7777'],
    relay: null,
    qr: enrolled() && open ? qrPayload() : null,
    enrol: { state: 'idle' },
  };
}

function deviceList() {
  return {
    person: state.person,
    personName: state.personName,
    devices: state.devices.map((d) => ({ device: d.device, name: d.name, enrolledMs: d.enrolledMs, holdsPersonKey: d.holdsPersonKey, revoked: d.revoked, self: d.device === selfId, online: d.device === selfId || (d.online && !d.revoked) })),
  };
}

function presence() {
  return state.devices
    .filter((d) => d.device !== selfId && !d.revoked)
    .map((d) => ({ device: d.device, name: d.name, online: d.online, sinceMs: d.online ? d.sinceMs : null, lastSeenMs: d.lastSeenMs, rttMs: d.online ? 12 : null, addrs: [], apiVersion: null, kind: d.kind ?? null }));
}

function needsPersonKey() {
  if (!enrolled()) refuse('not-enrolled', 'this device is not enrolled');
  if (!state.holdsPersonKey) refuse('no-person-key', 'this device does not hold the person key');
}

function deviceNamed(id) {
  const found = state.devices.find((d) => d.device === id);
  if (!found) refuse('no-such-device', 'not one of your devices');
  return found;
}

/**
 * Queues a signature with the person key and answers the call that asked once the person confirmed
 * it: `apply` runs then and its value is the call's answer.
 */
function waitForSignature(kind, summary, data, apply, onRefused = () => {}) {
  return new Promise((resolve, reject) => {
    const id = randomBytes(16).toString('hex');
    const atMs = Date.now();
    const request = { id, kind, summary, data, atMs, expiresMs: atMs + SIGNATURE_TTL_MS };
    const timer = setTimeout(() => settle('expired'), SIGNATURE_TTL_MS);
    const settle = (outcome) => {
      if (!signatures.has(id)) return;
      clearTimeout(timer);
      signatures.delete(id);
      emit('signing.resolved', { id, kind, outcome });
      if (outcome === 'approved') {
        try {
          resolve(apply());
        } catch (error) {
          reject(error);
        }
        return;
      }
      onRefused();
      reject(new Refusal(outcome === 'denied' ? 'signature-denied' : 'signature-expired', outcome === 'denied' ? 'the person refused the signature' : 'nobody confirmed the signature in time'));
    };
    signatures.set(id, { request, settle });
    emit('signing.pending', request);
  });
}

function askToJoin() {
  if (windowExpiresMs === null) return;
  state.joined += 1;
  save();
  const name = NEW_DEVICE_NAME;
  const device = hex(`fake-mesh-new:${dataDir}:${state.joined}`);
  const request = { device, name, address: '192.168.0.31:7777', atMs: Date.now(), expiresMs: windowExpiresMs, wrong: 0 };
  requests.set(device, request);
  emit('enrol.request', { device, name, address: request.address, expiresMs: request.expiresMs });
}

const publicRequest = (r) => ({ device: r.device, name: r.name, address: r.address, atMs: r.atMs, expiresMs: r.expiresMs });

const methods = {
  'events.subscribe': (_params, socket) => {
    subscribers.add(socket);
    return {};
  },
  'identity.status': () => identity(),
  'identity.createPerson': (p) => {
    if (enrolled()) refuse('bad-state', 'this device already has a person');
    state.person = hex(`fake-mesh-person:${p.personName}:${dataDir}`);
    state.personName = p.personName;
    state.deviceName = p.deviceName;
    state.holdsPersonKey = true;
    state.devices = [{ device: selfId, name: p.deviceName, enrolledMs: Date.now(), holdsPersonKey: true, revoked: null, online: true, sinceMs: Date.now(), lastSeenMs: Date.now() }];
    save();
    emit('devices.changed', {});
    return identity();
  },
  'identity.readKeys': () => {
    // The wrap key is handed over once, right after it was made, as the real daemon does
    const first = !state.keysRead && state.holdsPersonKey;
    state.keysRead = state.keysRead || first;
    save();
    return { deviceKey: hex(`fake-mesh-device-key:${dataDir}`), personWrapKey: first ? hex(`fake-mesh-wrap:${dataDir}`) : null, profileKey: null, holdsPersonKey: state.holdsPersonKey };
  },
  'identity.exportRecoveryFile': (p) => {
    needsPersonKey();
    return waitForSignature('recovery-export', 'Export the person key in a recovery file sealed with a passphrase', {}, () => ({
      file: JSON.stringify({ format: 'claudio-mesh-recovery', version: 1, person: state.person, sealed: hex(`sealed:${p.passphrase}`) }),
    }));
  },
  'devices.list': () => deviceList(),
  'devices.enrolOpen': (p) => {
    needsPersonKey();
    windowExpiresMs = Date.now() + (p.ttlMs ?? 300_000);
    setTimeout(askToJoin, 400);
    return { expiresMs: windowExpiresMs };
  },
  'devices.enrolClose': () => {
    windowExpiresMs = null;
    for (const r of requests.values()) emit('enrol.resolved', { device: r.device, name: r.name, outcome: 'closed' });
    requests.clear();
    return {};
  },
  'devices.enrolPending': () => ({ requests: [...requests.values()].map(publicRequest) }),
  'devices.enrolDeny': (p) => {
    const r = requests.get(p.device);
    if (!r) refuse('no-such-request', 'no request from this device waits');
    requests.delete(p.device);
    emit('enrol.resolved', { device: r.device, name: r.name, outcome: 'denied' });
    return {};
  },
  'devices.enrolApprove': (p) => {
    needsPersonKey();
    const r = requests.get(p.device);
    if (!r) refuse('no-such-request', 'no request from this device waits');
    if (p.code !== NEW_DEVICE_CODE) {
      r.wrong += 1;
      if (r.wrong >= MAX_WRONG_CODES) {
        requests.delete(p.device);
        emit('enrol.resolved', { device: r.device, name: r.name, outcome: 'denied' });
        refuse('wrong-code', 'not the code the new device shows; the request was refused');
      }
      refuse('wrong-code', 'not the code the new device shows');
    }
    const withPersonKey = p.withPersonKey === true;
    const summary = `Enrol the device \u201c${r.name}\u201d as one of yours${withPersonKey ? ', and hand it the person key' : ''}`;
    return waitForSignature(
      'enrol',
      summary,
      { device: r.device, name: r.name, withPersonKey, replaces: p.replaces ?? null, replacesName: null, takes: p.takes ?? null },
      () => {
        requests.delete(r.device);
        const now = Date.now();
        state.devices.push({ device: r.device, name: r.name, enrolledMs: now, holdsPersonKey: withPersonKey, revoked: null, online: true, sinceMs: now, lastSeenMs: now, kind: 'laptop', takes: p.takes ?? null });
        save();
        emit('enrol.resolved', { device: r.device, name: r.name, outcome: 'approved' });
        emit('devices.changed', {});
        emit('presence.online', { device: r.device, name: r.name });
        return { device: r.device, name: r.name };
      },
      () => {
        requests.delete(r.device);
        emit('enrol.resolved', { device: r.device, name: r.name, outcome: 'denied' });
      },
    );
  },
  'devices.revoke': (p) => {
    needsPersonKey();
    const d = deviceNamed(p.device);
    if (d.revoked) refuse('bad-params', `${d.name} is already revoked`);
    return waitForSignature('revoke', `Revoke the device \u201c${d.name}\u201d: none of your devices will admit it again`, { device: d.device, name: d.name, reason: p.reason ?? null }, () => {
      d.revoked = { atMs: Date.now(), reason: p.reason ?? '' };
      d.online = false;
      save();
      emit('devices.changed', {});
      return {};
    });
  },
  'devices.rename': (p) => {
    needsPersonKey();
    const d = deviceNamed(p.device);
    return waitForSignature('rename', `Rename the device \u201c${d.name}\u201d to \u201c${p.name}\u201d`, { device: d.device, from: d.name, to: p.name }, () => {
      d.name = p.name;
      if (d.device === selfId) state.deviceName = p.name;
      save();
      emit('devices.changed', {});
      return {};
    });
  },
  'signing.list': () => ({ requests: [...signatures.values()].map((s) => s.request) }),
  'signing.confirm': (p) => {
    const held = signatures.get(p.id);
    if (!held) refuse('no-such-signature', 'no such signature waits');
    held.settle(p.decision === 'approve' ? 'approved' : 'denied');
    return {};
  },
  'presence.list': () => ({ devices: presence() }),
  'presence.setKind': (p) => {
    if (!['desktop', 'laptop', 'server'].includes(p.kind)) refuse('bad-params', 'kind: desktop, laptop or server');
    state.kind = p.kind;
    save();
    return {};
  },
  'capacity.report': () => ({}),
  'forward.serve': () => ({}),
};

try {
  unlinkSync(socketPath);
} catch {
  // nothing was there
}

const server = createServer((socket) => {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  socket.on('close', () => subscribers.delete(socket));
  socket.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const text = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (!text.trim()) continue;
      const req = JSON.parse(text);
      const answer = (out) => {
        if (req.id !== undefined) line(socket, { id: req.id, ...out });
      };
      const fail = (error) => answer({ error: { code: -32000, message: error.message, data: { reason: error.reason ?? 'bad-state' } } });
      const method = methods[req.method];
      if (!method) {
        answer({ error: { code: -32601, message: `unknown method ${req.method}`, data: { reason: 'rpc' } } });
        continue;
      }
      try {
        const result = method(req.params ?? {}, socket);
        if (result instanceof Promise) result.then((value) => answer({ result: value }), fail);
        else answer({ result });
      } catch (error) {
        fail(error);
      }
    }
  });
});

server.listen(socketPath, () => process.stderr.write('fake claudio-mesh ready\n'));

const stop = () => {
  try {
    unlinkSync(socketPath);
  } catch {
    // already gone
  }
  process.exit(0);
};
process.on('SIGTERM', stop);
// The core hands its capability on stdin and closes it when it goes: the daemon goes with it
process.stdin.on('end', stop);
process.stdin.resume();
