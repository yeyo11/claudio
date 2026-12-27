// Shared projects for the fake `claudio-mesh` daemon (fake-mesh-daemon.mjs) and for the e2e specs
// that drive it (e2e/specs/mesh-shared.mjs): the store every fake of one test reads and writes, the
// projection it answers `project.state` with, and the writes a spec makes as a phantom teammate.
//
// Several fakes, each the daemon of one Claudio and so of one device of one person, see the same
// shared projects through one directory (FAKE_MESH_SHARED). It holds:
//
//   projects/<id>.json   a shared project: its membership chain, the devices that hold it, its op log
//   tickets/<hex>.json   the invites the owners signed, by the ticket's hex
//   devices/<id>.json    every device that ever ran here (or a phantom's): its person, name, kind, and
//                        a heartbeat (`beatMs`) that says it is online; a phantom says so with `online`
//   signals/<n>.json     the live signals of `project.signal`, read by every other device, never logged
//   phantom-claims.json  claims a phantom holds: the fakes renew them, as the phantom's Claudio would
//
// What is real is everything the cores do with it. What is approximated (docs/mesh-fake-daemon.md):
// no signatures over ops, no git refs (a project's log is the file), last writer wins by append order,
// a removed member's or a viewer's op is excluded by its time against the chain's, and a rank is a
// number written as fixed-width text.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TICKET_PREFIX = 'claudio-invite:1:';
/** A device is online while its heartbeat is younger than this */
export const ONLINE_MS = 3_000;
const OPEN_POLICY = { create: 'members', creators: [], agents: true, arrival: 'nobody', arrivalPeople: [] };
const OPEN_RULE = { approvers: 'members', people: [], required: 1 };
const RANK_START = 1_000_000;
const RANK_STEP = 1_000;

export const hex = (text) => createHash('sha256').update(text).digest('hex');
export const newId = () => randomBytes(32).toString('hex');
/** A phantom's person id, stable by name: Ana is the same person in every spec */
export const phantomPerson = (name) => hex(`fake-mesh-phantom-person:${name}`);
export const phantomDevice = (name) => hex(`fake-mesh-phantom-device:${name}`);

export class Refusal extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}
const refuse = (reason, message) => {
  throw new Refusal(reason, message);
};

// ---------- The store ----------

export function ensureShared(dir) {
  for (const sub of ['projects', 'tickets', 'devices', 'signals', 'bin']) mkdirSync(join(dir, sub), { recursive: true });
  return dir;
}

/**
 * The daemon binary a Claudio of this store runs (CLAUDIO_MESH_BIN): the core hands its daemon
 * nothing of its environment but PATH and HOME, so the store's directory travels in the launcher,
 * which sets FAKE_MESH_SHARED and runs the fake. With `person`, a label, the launcher also sets
 * FAKE_MESH_PERSON: every Claudio given that launcher is a device of one person (fake-mesh-mine.mjs).
 */
export function launcherOf(dir, { person = null } = {}) {
  ensureShared(dir);
  if (person !== null && !/^[a-z0-9-]+$/.test(person)) throw new Error(`a person label is lower-case letters, digits and dashes, got ${JSON.stringify(person)}`);
  const file = join(dir, 'bin', person === null ? 'claudio-mesh' : `claudio-mesh-${person}`);
  if (!existsSync(file)) {
    const daemon = fileURLToPath(new URL('./fake-mesh-daemon.mjs', import.meta.url));
    const label = person === null ? '' : `process.env.FAKE_MESH_PERSON = ${JSON.stringify(person)};\n`;
    writeFileSync(file, `#!/usr/bin/env node\nprocess.env.FAKE_MESH_SHARED = ${JSON.stringify(dir)};\n${label}await import(${JSON.stringify(daemon)});\n`);
    chmodSync(file, 0o755);
  }
  return file;
}

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const writeJson = (file, value) => {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
};

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Runs `fn` holding the directory's lock: two fakes never interleave a read and a write of one file */
export function locked(dir, fn) {
  const lock = join(dir, '.lock');
  const until = Date.now() + 5_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      // A holder that died leaves its lock: past two seconds it is taken over
      try {
        if (Date.now() - statSync(lock).mtimeMs > 2_000) rmdirSync(lock);
      } catch {
        // gone meanwhile
      }
      if (Date.now() > until) throw new Error('the fake mesh store stayed locked');
      sleepSync(5);
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // already gone
    }
  }
}

const projectFile = (dir, id) => join(dir, 'projects', `${id}.json`);
export const readProject = (dir, id) => readJson(projectFile(dir, id), null);
export function writeProject(dir, p) {
  p.version = (p.version ?? 0) + 1;
  writeJson(projectFile(dir, p.id), p);
}
export const projectIds = (dir) => {
  try {
    return readdirSync(join(dir, 'projects'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -5));
  } catch {
    return [];
  }
};
/** The version of a project's file, cheap enough for a poll */
export const projectVersion = (dir, id) => readProject(dir, id)?.version ?? null;

export const readDevice = (dir, id) => readJson(join(dir, 'devices', `${id}.json`), null);
export const writeDevice = (dir, d) => writeJson(join(dir, 'devices', `${d.device}.json`), d);
export function isOnline(d, now = Date.now()) {
  if (!d) return false;
  if (d.phantom) return d.online === true;
  return typeof d.beatMs === 'number' && now - d.beatMs < ONLINE_MS;
}

// ---------- Signals ----------

let signalSeq = 0;
/** A live signal to every other device of the project's members (or of `to`'s person) */
export function postSignal(dir, signal) {
  signalSeq += 1;
  const name = `${String(Date.now()).padStart(15, '0')}-${String(signalSeq).padStart(6, '0')}-${randomBytes(3).toString('hex')}.json`;
  writeJson(join(dir, 'signals', name), { ...signal, atMs: Date.now() });
}
/** The signals written since the last call, oldest first, and the cursor for the next */
export function readSignals(dir, after) {
  let names;
  try {
    names = readdirSync(join(dir, 'signals')).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return { signals: [], cursor: after };
  }
  const out = [];
  let cursor = after;
  for (const name of names) {
    if (after !== null && name <= after) continue;
    const s = readJson(join(dir, 'signals', name), null);
    if (s) out.push(s);
    cursor = name;
    // Signals live for a minute: renewals are what keep a claim, not old files
    if (s && Date.now() - s.atMs > 60_000) {
      try {
        unlinkSync(join(dir, 'signals', name));
      } catch {
        // another fake removed it
      }
    }
  }
  return { signals: out, cursor };
}
export const signalCursorNow = () => `${String(Date.now()).padStart(15, '0')}`;

// ---------- The membership chain ----------

function chainEntry(p, type, extra) {
  const entry = { entry: newId(), type, prev: p.chain.at(-1)?.entry ?? null, atMs: Date.now(), ...extra };
  p.chain.push(entry);
  return entry;
}

/** The members, their roles and devices, as the chain and the joined devices say */
export function membersOf(p, dir) {
  const members = [];
  for (const e of p.chain) {
    if (e.type === 'genesis') members.push({ person: e.person, name: e.ownerName, role: 'owner', addedMs: e.atMs, removedMs: null });
    else if (e.type === 'member.add') {
      const m = members.find((x) => x.person === e.person);
      if (m) Object.assign(m, { role: e.role, name: e.name || m.name, removedMs: null });
      else members.push({ person: e.person, name: e.name, role: e.role, addedMs: e.atMs, removedMs: null });
    } else if (e.type === 'member.remove') {
      const m = members.find((x) => x.person === e.person);
      if (m) Object.assign(m, { role: null, removedMs: e.atMs });
    } else if (e.type === 'member.role') {
      const m = members.find((x) => x.person === e.person);
      if (m && m.role !== null) m.role = e.role;
    }
  }
  return members.map((m) => ({
    ...m,
    devices: Object.entries(p.devices)
      .filter(([, d]) => d.person === m.person)
      .map(([device, d]) => {
        const known = readDevice(dir, device);
        // A device its person revoked, which the real daemon marks once the revocation record reached it
        return { device, name: known?.name ?? d.name, seq: p.ops.filter((o) => o.device === device).length, ...(known?.revoked ? { revoked: true } : {}) };
      }),
  }));
}

const policyOf = (p) => {
  const e = [...p.chain].reverse().find((x) => x.type === 'project.policy');
  return e ? { ...OPEN_POLICY, ...e.policy } : { ...OPEN_POLICY };
};
const approvalOf = (p) => {
  const e = [...p.chain].reverse().find((x) => x.type === 'project.approval');
  return e ? { ...OPEN_RULE, ...e.approval } : { ...OPEN_RULE };
};

/** A person's role at a moment, by the chain's entries up to then */
function roleAt(p, person, atMs) {
  let role = null;
  let ever = false;
  for (const e of p.chain) {
    if (e.atMs > atMs) break;
    if (e.type === 'genesis' && e.person === person) role = 'owner';
    if (e.type === 'member.add' && e.person === person) role = e.role;
    if (e.type === 'member.role' && e.person === person && role !== null) role = e.role;
    if (e.type === 'member.remove' && e.person === person) role = null;
    if ((e.type === 'genesis' || e.type === 'member.add') && e.person === person) ever = true;
  }
  return { role, ever };
}

// ---------- The projection ----------

const rankText = (n) => n.toFixed(4).padStart(20, '0');

/** What `project.state` answers for `person`: every op applied in log order, each checked against the chain */
export function projection(p, dir, person) {
  const policy = policyOf(p);
  const approval = approvalOf(p);
  const members = membersOf(p, dir);
  const items = [];
  const channel = [];
  const messages = [];
  const milestones = [];
  const intake = {};
  const memory = [];
  const verdicts = new Map();
  const heads = {};
  let excluded = 0;
  const approves = (who) => who === p.owner || approval.approvers === 'members' || (approval.approvers === 'people' && approval.people.includes(who));
  const item = (id) => items.find((i) => i.id === id);
  for (const o of p.ops) {
    heads[o.device] = { seq: o.seq, op: o.op };
    const by = { person: o.person, device: o.device, chat: o.chat };
    const { role, ever } = roleAt(p, o.person, o.atMs);
    let reason = null;
    if (!ever) reason = 'not-a-member';
    else if (role === null) reason = 'after-removal';
    else if (role === 'viewer') reason = 'viewer';
    const done = (o.type === 'item.set' && o.field === 'status' && o.value === 'done') || (o.type === 'item.move' && o.status === 'done') || (o.type === 'item.create' && o.fields?.status === 'done');
    if (!reason && done && o.chat && !o.chat.startsWith('tracker:')) reason = 'done-by-a-chat';
    if (reason) {
      verdicts.set(o.op, { status: 'excluded', reason });
      excluded += 1;
      continue;
    }
    verdicts.set(o.op, { status: 'effective', reason: null });
    switch (o.type) {
      case 'item.create': {
        const owner = o.person === p.owner;
        if ((policy.create === 'owner' && !owner) || (policy.create === 'people' && !owner && !policy.creators.includes(o.person)) || (!policy.agents && o.chat && !o.chat.startsWith('tracker:'))) {
          verdicts.set(o.op, { status: 'excluded', reason: 'policy' });
          excluded += 1;
          break;
        }
        const fields = { ...(o.fields ?? {}) };
        const named = Array.isArray(fields.assignees) && fields.assignees.length > 0;
        if (!named && policy.arrival === 'creator') fields.assignees = [o.person];
        if (!named && policy.arrival === 'people') fields.assignees = policy.arrivalPeople.filter((x) => members.some((m) => m.person === x && m.role !== null));
        const last = items.reduce((max, i) => Math.max(max, Number(i.rank)), RANK_START);
        items.push({ id: o.op, rank: rankText(last + RANK_STEP), fields, createdBy: by, createdMs: o.atMs, updatedMs: o.atMs, conflicts: [], comments: [], claims: [] });
        break;
      }
      case 'item.set': {
        const it = item(o.item);
        if (!it) break;
        it.fields[o.field] = o.value;
        it.updatedMs = o.atMs;
        break;
      }
      case 'item.move': {
        const it = item(o.item);
        if (!it) break;
        if (o.status) it.fields.status = o.status;
        const ordered = [...items].filter((i) => i !== it).sort((a, b) => Number(a.rank) - Number(b.rank));
        if (o.after === null) {
          it.rank = rankText((ordered[0] ? Number(ordered[0].rank) : RANK_START) - RANK_STEP);
        } else if (typeof o.after === 'string') {
          const at = ordered.findIndex((i) => i.id === o.after);
          if (at >= 0) {
            const lo = Number(ordered[at].rank);
            const next = ordered[at + 1];
            it.rank = rankText(next ? (lo + Number(next.rank)) / 2 : lo + RANK_STEP);
          }
        }
        it.updatedMs = o.atMs;
        break;
      }
      case 'item.comment': {
        const it = item(o.item);
        if (it) it.comments.push({ op: o.op, by, atMs: o.atMs, text: o.text });
        break;
      }
      case 'claim': {
        const it = item(o.item);
        if (!it) break;
        it.claims = it.claims.filter((c) => !(c.device === o.device && c.chat === o.chat));
        it.claims.push({ device: o.device, chat: o.chat, branch: o.branch ?? null, atMs: o.atMs, expiresMs: o.atMs + (o.ttlMs ?? 180_000), op: o.op });
        break;
      }
      case 'release': {
        const it = item(o.item);
        if (it) it.claims = it.claims.filter((c) => !(c.device === o.device && c.chat === o.chat));
        break;
      }
      case 'post':
        channel.push({ op: o.op, by, atMs: o.atMs, text: o.text });
        break;
      case 'message':
        messages.push({ op: o.op, by, atMs: o.atMs, text: o.text, to: o.to, toChat: o.toChat ?? null, agent: o.agent ?? null });
        break;
      case 'milestone.create':
        milestones.push({ id: o.op, fields: { ...o.fields }, createdBy: by, createdMs: o.atMs, updatedMs: o.atMs });
        break;
      case 'milestone.set': {
        const m = milestones.find((x) => x.id === o.milestone);
        if (m) {
          m.fields[o.field] = o.value;
          m.updatedMs = o.atMs;
        }
        break;
      }
      case 'intake':
        if (!o.chat) intake[o.person] = { mode: o.mode, agent: o.agent ?? null, device: o.deviceFor ?? o.device, atMs: o.atMs, op: o.op };
        break;
      case 'entry.create': {
        if (o.chat) break;
        const note = o.fields?.kind === 'note';
        const mine = !note && approves(o.person) ? [{ person: o.person, device: o.device, atMs: o.atMs, op: o.op }] : [];
        memory.push({ id: o.op, fields: { ...o.fields }, createdBy: by, createdMs: o.atMs, status: 'proposed', required: note ? 0 : approval.required, approvals: mine, supersededBy: [], withdrawal: null });
        break;
      }
      case 'entry.withdraw': {
        // Any member with write access withdraws a proposal (decision 9.6); an approved entry stays
        const e = memory.find((x) => x.id === o.entry);
        if (e && !o.chat && !e.withdrawal && e.fields.kind !== 'note' && e.approvals.length < e.required) e.withdrawal = { person: o.person, device: o.device, atMs: o.atMs, op: o.op };
        break;
      }
      case 'entry.approve': {
        const e = memory.find((x) => x.id === o.entry);
        if (e && !o.chat && approves(o.person) && !e.approvals.some((a) => a.person === o.person)) e.approvals.push({ person: o.person, device: o.device, atMs: o.atMs, op: o.op });
        break;
      }
      default:
        break;
    }
  }
  for (const e of memory) e.status = e.withdrawal ? 'withdrawn' : e.fields.kind === 'note' || e.approvals.length >= e.required ? 'approved' : 'proposed';
  for (const e of memory) {
    const old = memory.find((x) => x.id === e.fields.supersedes);
    if (e.status !== 'approved' || !old || old.status === 'withdrawn') continue;
    old.supersededBy.push(e.id);
    old.status = 'superseded';
  }
  items.sort((a, b) => (a.rank === b.rank ? a.id.localeCompare(b.id) : a.rank.localeCompare(b.rank)));
  const me = members.find((m) => m.person === person);
  const view = { items, channel, messages, milestones, intake, memory, policy, approval };
  const state = {
    project: p.id,
    name: p.name,
    owner: p.owner,
    role: me?.role ?? null,
    members: p.chain.at(-1).entry,
    heads,
    hash: hex(JSON.stringify(view)).slice(0, 32),
    ...view,
    counts: { ops: p.ops.length, effective: p.ops.length - excluded, excluded, waiting: 0, pending: 0 },
  };
  return { state, verdicts };
}

export function summaryOf(p, dir, person) {
  const { state } = projection(p, dir, person);
  return { project: p.id, name: p.name, owner: p.owner, ownerName: p.ownerName, role: state.role, remote: p.remote, ops: p.ops.length, hash: state.hash };
}

// ---------- Writes ----------

/** Creates a shared project with its genesis; the device that made it holds it */
export function createProject(dir, { name, remote, person, personName, device, deviceName }) {
  return locked(dir, () => {
    const p = { id: newId(), name, owner: person, ownerName: personName, remote: remote ?? null, chain: [], devices: {}, ops: [], version: 0 };
    chainEntry(p, 'genesis', { person, ownerName: personName });
    p.devices[device] = { person, name: deviceName, joinedMs: Date.now(), remote: remote ?? null };
    writeProject(dir, p);
    return p;
  });
}

/** The owner adds the person to the chain and signs a ticket for them only */
export function inviteToProject(dir, projectId, { person, name, role, ttlMs }) {
  return locked(dir, () => {
    const p = readProject(dir, projectId);
    if (!p) refuse('no-such-project', 'no such shared project');
    // The owner's ticket for their own other devices adds nobody: they join as the owner (no role asked)
    const own = person === p.owner;
    const given = own ? 'owner' : role === 'viewer' ? 'viewer' : 'member';
    const entry = own ? null : chainEntry(p, 'member.add', { person, name, role: given });
    if (entry) writeProject(dir, p);
    const code = newId();
    const issuedMs = Date.now();
    const expiresMs = issuedMs + Math.min(Number(ttlMs ?? 7 * 86_400_000), 30 * 86_400_000);
    writeJson(join(dir, 'tickets', `${code}.json`), { project: p.id, invitee: person, inviteeName: name, role: given, issuedMs, expiresMs });
    return { ticket: `${TICKET_PREFIX}${code}`, expiresMs, entry: entry?.entry ?? null };
  });
}

export function readTicket(dir, ticket) {
  const text = String(ticket ?? '').trim();
  if (!text.startsWith(TICKET_PREFIX)) refuse('bad-ticket', 'not an invite to a shared project');
  const code = text.slice(TICKET_PREFIX.length);
  if (!/^[0-9a-f]{64}$/.test(code)) refuse('bad-ticket', 'not an invite to a shared project');
  const t = readJson(join(dir, 'tickets', `${code}.json`), null);
  if (!t) refuse('bad-ticket', 'this invite was not signed by any owner this mesh knows');
  const p = readProject(dir, t.project);
  if (!p) refuse('bad-ticket', 'the shared project of this invite is gone');
  return { t, p };
}

/** A device of the invitee joins: it holds the project from now on */
export function joinProject(dir, projectId, { person, device, deviceName, remote }) {
  return locked(dir, () => {
    const p = readProject(dir, projectId);
    const { role } = roleAt(p, person, Date.now());
    if (role === null) refuse('not-a-member', 'the owner removed you from this shared project');
    p.devices[device] = { person, name: deviceName, joinedMs: Date.now(), remote: remote ?? null };
    writeProject(dir, p);
    return p;
  });
}

export function leaveProject(dir, projectId, device) {
  return locked(dir, () => {
    const p = readProject(dir, projectId);
    if (!p) refuse('no-such-project', 'no such shared project');
    delete p.devices[device];
    writeProject(dir, p);
    return p;
  });
}

/**
 * Appends requests as `author` (person, device, chat): ops to the log, and the owner's chain entries.
 * Checks what the daemon refuses at once; the rest is the projection's verdict.
 */
export function appendOps(dir, projectId, ops, author) {
  return locked(dir, () => {
    const p = readProject(dir, projectId);
    if (!p) refuse('no-such-project', 'no such shared project');
    const { role } = roleAt(p, author.person, Date.now());
    if (role === null) refuse('not-a-member', 'not a member of this shared project');
    const chat = author.chat ?? null;
    for (const op of ops) {
      if (['member.remove', 'member.role', 'project.policy', 'project.approval'].includes(op.type)) {
        if (p.owner !== author.person || chat) refuse('not-owner', "only the owner's person key writes the membership chain");
        continue;
      }
      if ((op.type === 'entry.create' || op.type === 'entry.approve' || op.type === 'entry.withdraw' || op.type === 'intake') && chat) refuse('forbidden', 'an agent does not write that');
      const done = (op.type === 'item.set' && op.field === 'status' && op.value === 'done') || (op.type === 'item.move' && op.status === 'done') || (op.type === 'item.create' && op.fields?.status === 'done');
      if (chat && done && !chat.startsWith('tracker:')) refuse('forbidden', 'only a person sets an item Done');
      if (role === 'viewer') refuse('forbidden', 'a viewer writes nothing');
      if (op.type === 'entry.approve') {
        const approval = approvalOf(p);
        if (!(author.person === p.owner || approval.approvers === 'members' || (approval.approvers === 'people' && approval.people.includes(author.person)))) refuse('forbidden', 'not an approver');
      }
      if (['item.set', 'item.move', 'item.comment', 'claim', 'release'].includes(op.type) && !p.ops.some((o) => o.type === 'item.create' && o.op === op.item)) refuse('no-such-item', 'no such item');
    }
    const out = [];
    let seq = p.ops.filter((o) => o.device === author.device).length;
    for (const op of ops) {
      if (op.type === 'member.remove') {
        out.push({ type: op.type, entry: chainEntry(p, 'member.remove', { person: op.person }).entry });
        continue;
      }
      if (op.type === 'member.role') {
        out.push({ type: op.type, entry: chainEntry(p, 'member.role', { person: op.person, role: op.role }).entry });
        continue;
      }
      if (op.type === 'project.policy' || op.type === 'project.approval') {
        const { type, ...rest } = op;
        const key = type === 'project.policy' ? 'policy' : 'approval';
        out.push({ type, entry: chainEntry(p, type, { [key]: rest }).entry });
        continue;
      }
      seq += 1;
      const id = newId();
      const prev = [...p.ops].reverse().find((o) => o.device === author.device)?.op ?? null;
      const { type, device: deviceFor, ...rest } = op;
      const record = { op: id, type, person: author.person, device: author.device, chat, seq, prev, atMs: Date.now() + seq / 1000, c: 0, members: p.chain.at(-1).entry, ...rest };
      if (type === 'intake') record.deviceFor = deviceFor ?? author.device;
      p.ops.push(record);
      out.push({ type, op: id, ...(type === 'item.create' ? { item: id } : op.item ? { item: op.item } : {}), ...(type === 'milestone.create' ? { milestone: id } : op.milestone ? { milestone: op.milestone } : {}), ...(type === 'entry.create' ? { entry: id } : op.entry ? { entry: op.entry } : {}) });
    }
    writeProject(dir, p);
    return { p, out };
  });
}

/** `project.log`: the ops (memory entries are not ops of the log), and an item's writes when one is named */
export function logOf(p, dir, person, params) {
  const { verdicts } = projection(p, dir, person);
  let ops = p.ops.filter((o) => !o.type.startsWith('entry.'));
  if (typeof params.device === 'string') ops = ops.filter((o) => o.device === params.device);
  if (typeof params.item === 'string') ops = ops.filter((o) => o.item === params.item || o.op === params.item);
  if (typeof params.afterSeq === 'number') ops = ops.filter((o) => o.seq > params.afterSeq);
  const limit = typeof params.limit === 'number' ? params.limit : 500;
  const more = ops.length > limit;
  const page = ops.slice(0, limit).map((o) => ({ ...o, ...(verdicts.get(o.op) ?? { status: 'effective', reason: null }) }));
  const heads = {};
  for (const o of p.ops) heads[o.device] = { seq: o.seq, op: o.op };
  const history =
    typeof params.item === 'string'
      ? p.ops
          .filter((o) => o.type === 'item.set' && o.item === params.item && verdicts.get(o.op)?.status === 'effective')
          .map((o) => ({ op: o.op, field: o.field, value: o.value, by: { person: o.person, device: o.device, chat: o.chat }, atMs: o.atMs }))
      : null;
  return { project: p.id, ops: page, more, heads, history };
}

// ---------- A phantom teammate, for the specs ----------

/** Writes a phantom's device: a teammate's machine no Claudio runs for, online or not */
export function phantomDeviceWrite(dir, { person, personName, device, deviceName, online = true, kind = 'desktop' }) {
  ensureShared(dir);
  writeDevice(dir, { device, name: deviceName, person, personName, kind, phantom: true, online, beatMs: null });
}

/** The phantom's person revokes one of their devices: every member's daemon marks it among the person's devices */
export function phantomDeviceRevoke(dir, device) {
  const d = readDevice(dir, device);
  if (!d) refuse('no-such-device', 'no such device in the store');
  writeDevice(dir, { ...d, revoked: true, online: false });
}

/** The phantom's device joins a project it was invited to, as its own Claudio would after reading the ticket */
export function phantomJoin(dir, projectId, who) {
  phantomDeviceWrite(dir, who);
  return joinProject(dir, projectId, { person: who.person, device: who.device, deviceName: who.deviceName, remote: null });
}

export const readPhantomClaims = (dir) => readJson(join(dir, 'phantom-claims.json'), []);
export const writePhantomClaims = (dir, claims) => writeJson(join(dir, 'phantom-claims.json'), claims);

/** A claim signal as the phantom's Claudio sends it (daemon-transport.ts `parseSignal`) */
export function claimPayload(claim, op) {
  const wall = Date.now();
  return JSON.stringify({
    v: 1,
    type: 'claim',
    op,
    target: claim.target,
    holder: claim.holder,
    ttlMs: 180_000,
    since: { wall: claim.sinceMs, counter: 0, node: claim.holder.device },
    hlc: { wall, counter: 0, node: claim.holder.device },
  });
}

/** Removes a file the store holds, for a spec's cleanup */
export function forget(dir, sub, name) {
  const file = join(dir, sub, name);
  if (existsSync(file)) unlinkSync(file);
}
