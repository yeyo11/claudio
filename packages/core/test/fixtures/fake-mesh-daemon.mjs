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
//
// Shared projects (docs/mesh-fake-daemon.md): `project.*` over a store several fakes share, the
// directory FAKE_MESH_SHARED (else one of this device's own, so a person alone can still share). Two
// e2e servers given the same directory are two persons in one shared project: what one appends the
// other reads within a poll, with `project.changed`; a signal reaches the other's `project.signal`;
// a member's device coming or going is `project.peer`. A spec plays a third person, a phantom, by
// writing to the store itself (fake-mesh-shared.mjs). Creating a project, an invite and the owner's
// entries wait for the person's signature, as the real daemon's do.
//
// My devices (docs/mesh-fake-daemon.md#my-devices): `mine.*` over the same store
// (fake-mesh-mine.mjs). Fakes started with FAKE_MESH_PERSON=<label> are devices of one person: the
// first to create the person makes it, the others take it, and each lists the others among its
// devices and in its presence, with `mine` announced.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
  appendOps,
  claimPayload,
  createProject,
  ensureShared,
  inviteToProject,
  isOnline,
  joinProject,
  leaveProject,
  logOf,
  membersOf,
  postSignal,
  projectIds,
  projection,
  readDevice,
  readPhantomClaims,
  readProject,
  readSignals,
  readTicket,
  signalCursorNow,
  summaryOf,
  writeDevice,
} from './fake-mesh-shared.mjs';
import { adoptPerson, mineSpace, MINE_VERSION, otherDevicesOf } from './fake-mesh-mine.mjs';

const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const socketPath = arg('--socket');
const dataDir = arg('--data-dir') ?? '.';
const stateFile = join(dataDir, 'fake-mesh-state.json');
const sharedDir = ensureShared(process.env.FAKE_MESH_SHARED || join(dataDir, 'fake-mesh-shared'));
/** The person this device belongs to, shared with the other fakes given the same label */
const personLabel = process.env.FAKE_MESH_PERSON || null;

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

/** A shared project this device holds; a project it does not hold is no project of its */
function held(id) {
  const pr = typeof id === 'string' ? readProject(sharedDir, id) : null;
  if (!pr || !pr.devices[selfId]) refuse('no-such-project', 'no such shared project on this device');
  return pr;
}

/** The other devices of the project's current members that are online now: its live sessions */
function livePeers(pr) {
  const now = Date.now();
  const current = new Set(membersOf(pr, sharedDir).filter((m) => m.role !== null).map((m) => m.person));
  return Object.entries(pr.devices)
    .filter(([device, d]) => device !== selfId && current.has(d.person))
    .flatMap(([device, d]) => {
      const seen = readDevice(sharedDir, device);
      return isOnline(seen, now) ? [{ device, person: d.person, name: seen.name ?? d.name, sinceMs: seen.sinceMs ?? now, dialledUs: false }] : [];
    });
}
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
    devices: [
      ...state.devices.map((d) => ({ device: d.device, name: d.name, enrolledMs: d.enrolledMs, holdsPersonKey: d.holdsPersonKey, revoked: d.revoked, self: d.device === selfId, online: d.device === selfId || (d.online && !d.revoked) })),
      ...sameDevices().map((d) => ({ device: d.device, name: d.name, enrolledMs: d.sinceMs ?? 1, holdsPersonKey: !d.phantom, revoked: null, self: false, online: isOnline(d) })),
    ],
  };
}

/** The person's devices other fakes of the store run (or a phantom's), not already in this one's own list */
function sameDevices() {
  const own = new Set(state.devices.map((d) => d.device));
  return otherDevicesOf(sharedDir, state.person, selfId).filter((d) => !own.has(d.device));
}

function presence() {
  return state.devices
    .filter((d) => d.device !== selfId && !d.revoked)
    .map((d) => ({ device: d.device, name: d.name, online: d.online, sinceMs: d.online ? d.sinceMs : null, lastSeenMs: d.lastSeenMs, rttMs: d.online ? 12 : null, addrs: [], apiVersion: null, capacity: null, via: d.online ? 'direct' : null, kind: d.kind ?? null, mine: null }))
    .concat(
      sameDevices().map((d) => {
        const online = isOnline(d);
        // A device of the store says it takes part in the space unless it was written with `mine: null`
        return { device: d.device, name: d.name, online, sinceMs: online ? (d.sinceMs ?? Date.now()) : null, lastSeenMs: d.beatMs ?? null, rttMs: online ? 12 : null, addrs: [], apiVersion: null, capacity: null, via: online ? 'direct' : null, kind: d.kind ?? null, mine: online && d.mine !== null ? MINE_VERSION : null };
      }),
    );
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
    const adopted = personLabel ? adoptPerson(sharedDir, personLabel, p.personName) : null;
    state.person = adopted?.person ?? hex(`fake-mesh-person:${p.personName}:${dataDir}`);
    state.personName = adopted?.personName ?? p.personName;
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

  // ---------- Shared projects ----------
  'project.list': () => ({
    projects: projectIds(sharedDir)
      .map((id) => readProject(sharedDir, id))
      .filter((pr) => pr?.devices[selfId])
      .map((pr) => summaryOf(pr, sharedDir, state.person)),
  }),
  'project.create': (p) => {
    needsPersonKey();
    const name = String(p.name ?? '').trim() || 'Project';
    return waitForSignature('project-create', `Create the shared project \u201c${name}\u201d, owned by you`, { name, remote: p.remote ?? null }, () => {
      const created = createProject(sharedDir, { name, remote: p.remote ?? null, person: state.person, personName: state.personName, device: selfId, deviceName: state.deviceName });
      return summaryOf(created, sharedDir, state.person);
    });
  },
  'project.invite': (p) => {
    needsPersonKey();
    const pr = held(p.project);
    if (pr.owner !== state.person) refuse('not-owner', 'only the owner invites');
    if (!/^[0-9a-f]{64}$/.test(String(p.person))) refuse('bad-params', 'person: 64 hexadecimal characters');
    // Named with the owner's own person, the ticket is for the owner's other devices: they join as the owner
    const role = p.person === pr.owner ? 'owner' : p.role === 'viewer' ? 'viewer' : 'member';
    const name = String(p.name ?? '');
    return waitForSignature(
      'project-invite',
      `Invite ${name} (person ${String(p.person).slice(0, 12)}) to \u201c${pr.name}\u201d as ${role}`,
      { project: pr.id, projectName: pr.name, person: p.person, name, role },
      () => {
        const out = inviteToProject(sharedDir, pr.id, { person: p.person, name, role, ttlMs: p.ttlMs });
        changedNow(pr.id);
        return out;
      },
    );
  },
  'project.ticket': (p) => {
    const { t, p: pr } = readTicket(sharedDir, p.ticket);
    return {
      project: pr.id,
      name: pr.name,
      owner: pr.owner,
      ownerName: pr.ownerName,
      invitee: t.invitee,
      inviteeName: t.inviteeName,
      role: t.role,
      remote: pr.remote,
      issuedMs: t.issuedMs,
      expiresMs: t.expiresMs,
      expired: t.expiresMs <= Date.now(),
      forMe: enrolled() ? t.invitee === state.person : null,
      joined: Boolean(pr.devices[selfId]),
    };
  },
  'project.join': (p) => {
    if (!enrolled()) refuse('not-enrolled', 'this device is not enrolled');
    const { t, p: pr } = readTicket(sharedDir, p.ticket);
    if (t.invitee !== state.person) refuse('not-invitee', 'this invite is for another person');
    if (t.expiresMs <= Date.now()) refuse('ticket-expired', 'this invite has expired');
    const joined = joinProject(sharedDir, pr.id, { person: state.person, device: selfId, deviceName: state.deviceName, remote: p.remote ?? pr.remote });
    changedNow(pr.id);
    return summaryOf(joined, sharedDir, state.person);
  },
  'project.leave': (p) => {
    const pr = held(p.project);
    if (pr.owner === state.person) refuse('forbidden', 'the owner does not leave the shared project');
    leaveProject(sharedDir, pr.id, selfId);
    versions.delete(pr.id);
    return { project: pr.id };
  },
  'project.append': (p) => {
    if (!enrolled()) refuse('not-enrolled', 'this device is not enrolled');
    const pr = held(p.project);
    const ops = Array.isArray(p.ops) ? p.ops : refuse('bad-params', 'ops: an array');
    const owners = ops.filter((o) => ['member.remove', 'member.role', 'project.policy', 'project.approval'].includes(o?.type));
    const author = { person: state.person, device: selfId, chat: typeof p.chat === 'string' ? p.chat : null };
    const write = () => {
      const { p: after, out } = appendOps(sharedDir, pr.id, ops, author);
      changedNow(pr.id);
      return { ops: out, hash: projection(after, sharedDir, state.person).state.hash };
    };
    if (!owners.length) return write();
    if (pr.owner !== state.person || author.chat) refuse('not-owner', "only the owner's person key writes the membership chain");
    needsPersonKey();
    return waitForSignature('project-owner', `In \u201c${pr.name}\u201d: ${owners.map((o) => o.type).join('; ')}`, { project: pr.id, projectName: pr.name, ops: owners }, write);
  },
  'project.state': (p) => projection(held(p.project), sharedDir, state.person).state,
  'project.members': (p) => {
    const pr = held(p.project);
    return {
      project: pr.id,
      owner: pr.owner,
      head: pr.chain.at(-1).entry,
      members: membersOf(pr, sharedDir),
      entries: pr.chain.map((e) => ({ entry: e.entry, type: e.type, prev: e.prev, atMs: e.atMs, ...(e.person ? { person: e.person } : {}), ...(e.name ? { name: e.name } : {}), ...(e.role ? { role: e.role } : {}) })),
      offChain: 0,
    };
  },
  'project.log': (p) => logOf(held(p.project), sharedDir, state.person, p),
  'project.sync': (p) => {
    const pr = held(p.project);
    return { project: pr.id, refs: 0, batches: 0, unreadable: 0, bad: 0, ops: 0, entries: 0, refused: 0, pushed: false, rerooted: false, sealedTo: Object.keys(pr.devices).length, tip: null, hash: projection(pr, sharedDir, state.person).state.hash };
  },
  'project.syncStatus': (p) => {
    const pr = held(p.project);
    return { project: pr.id, remote: pr.devices[selfId]?.remote ?? pr.remote, live: livePeers(pr), git: { tip: null, sealedTo: Object.keys(pr.devices).length, known: Object.keys(pr.devices).length, last: null } };
  },
  'project.signal': (p) => {
    const pr = held(p.project);
    const role = membersOf(pr, sharedDir).find((m) => m.person === state.person)?.role ?? null;
    if (role === null || role === 'viewer') refuse('forbidden', 'only a member who writes sends signals');
    if (String(p.payload ?? '').length > 16_384) refuse('bad-params', 'a signal holds at most 16 KiB');
    postSignal(sharedDir, { project: pr.id, payload: String(p.payload), to: p.to ?? null, from: { person: state.person, personName: state.personName ?? '', device: selfId, deviceName: state.deviceName ?? '' } });
    return { devices: livePeers(pr).filter((l) => !p.to || l.person === p.to).map((l) => l.device) };
  },
};

// ---------- My devices ----------

const mine = mineSpace({ dir: sharedDir, self: selfId, state: () => state, save, emit, refuse });
Object.assign(methods, mine.methods);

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

// ---------- The shared store, watched ----------

/** The version of each held project's file this device last told its core about */
const versions = new Map();
/** The devices of other members seen online at the last look, and their person and name */
const peersUp = new Map();
let signalCursor = signalCursorNow();
/** When each phantom claim was last renewed here */
const phantomRenewed = new Map();
const sinceMs = Date.now();

function changedNow(projectId) {
  const pr = readProject(sharedDir, projectId);
  if (!pr) return;
  versions.set(projectId, pr.version);
  const hash = projection(pr, sharedDir, state.person).state.hash;
  setImmediate(() => emit('project.changed', { project: projectId, hash, items: [], rebuilt: false }));
}

/** This device's heartbeat in the store, while it is enrolled: what makes it online to the others */
let lastBeat = 0;
function beat() {
  if (!enrolled() || Date.now() - lastBeat < 1_000) return;
  lastBeat = Date.now();
  const before = readDevice(sharedDir, selfId);
  writeDevice(sharedDir, { device: selfId, name: state.deviceName, person: state.person, personName: state.personName, kind: state.kind ?? null, phantom: false, beatMs: Date.now(), sinceMs: before?.sinceMs && isOnline(before) ? before.sinceMs : sinceMs });
}

function look() {
  if (!enrolled()) return;
  const held = projectIds(sharedDir)
    .map((id) => readProject(sharedDir, id))
    .filter((pr) => pr?.devices[selfId]);
  // Another device's writes: the core reads the projection again
  for (const pr of held) {
    if (versions.get(pr.id) === pr.version) continue;
    const first = !versions.has(pr.id);
    versions.set(pr.id, pr.version);
    if (!first) emit('project.changed', { project: pr.id, hash: projection(pr, sharedDir, state.person).state.hash, items: [], rebuilt: false });
  }
  // Sessions with the other members' devices, opened and closed
  const up = new Map();
  for (const pr of held) for (const l of livePeers(pr)) up.set(l.device, { person: l.person, name: l.name });
  for (const [device, who] of up) if (!peersUp.has(device)) emit('project.peer', { device, person: who.person, name: who.name, up: true });
  for (const [device, who] of peersUp) if (!up.has(device)) emit('project.peer', { device, person: who.person, name: who.name, up: false });
  peersUp.clear();
  for (const [device, who] of up) peersUp.set(device, who);
  // Signals of the others, for a project this device holds, to everyone or to this person
  const read = readSignals(sharedDir, signalCursor);
  signalCursor = read.cursor;
  const ids = new Set(held.map((pr) => pr.id));
  for (const sig of read.signals) {
    if (sig.from.device === selfId || !ids.has(sig.project) || (sig.to && sig.to !== state.person)) continue;
    emit('project.signal', { project: sig.project, person: sig.from.person, personName: sig.from.personName, device: sig.from.device, deviceName: sig.from.deviceName, payload: sig.payload });
  }
  // A phantom's claims, renewed as its Claudio would every minute (here every 30 s)
  const now = Date.now();
  const claims = readPhantomClaims(sharedDir);
  const live = new Set();
  for (const c of claims) {
    if (!ids.has(c.target.project)) continue;
    const key = `${c.target.project}:${c.holder.chat}:${c.target.id ?? c.target.name}`;
    live.add(key);
    const last = phantomRenewed.get(key);
    if (last !== undefined && now - last < 30_000) continue;
    phantomRenewed.set(key, now);
    const device = readDevice(sharedDir, c.holder.device);
    emit('project.signal', { project: c.target.project, person: c.holder.person, personName: device?.personName ?? '', device: c.holder.device, deviceName: device?.name ?? '', payload: claimPayload(c, last === undefined ? 'claim' : 'renew') });
  }
  for (const key of [...phantomRenewed.keys()]) if (!live.has(key)) phantomRenewed.delete(key);
}

setInterval(() => {
  try {
    beat();
    look();
    mine.look();
  } catch (error) {
    process.stderr.write(`fake claudio-mesh: the shared store: ${error.message}\n`);
  }
}, 150).unref();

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
