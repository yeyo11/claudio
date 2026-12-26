// The private space between one person's own devices, for the fake `claudio-mesh` daemon
// (fake-mesh-daemon.mjs; docs/mesh-fake-daemon.md#my-devices). It answers the `mine.*` methods in the
// shapes of the plan's protocol table (docs/plans/my-devices-channel.md §4.6), the same the real daemon
// answers and `packages/core/src/mesh/protocol.ts` validates; apps/api/test/my-devices-daemon.test.ts
// runs the same calls against both and fails when a field or a type differs. Over the store every fake
// of one test shares:
//
//   mine/<scope>/<device>.jsonl   one author's ops in one repository's space, one JSON line each
//   persons/<label>.json          a person several fakes are devices of (FAKE_MESH_PERSON), so two
//                                 Claudios can be two devices of one person
//
// A scope is a hash of the person and the repository's share key, so two persons with a clone of the
// same repository have two spaces, and a fake only ever reads the scopes of its own person: another
// person's core is never told of an op of this space (no `mine.changed`, no `mine.signal`), which is
// what the e2e spec checks on that person's side. What it approximates: no sealing, no signatures and
// no anchor rule (an op is a line of the author's file), no revocation (`hidden` is empty, `unreadable`
// 0), no catch-up between devices (they share the files, so every op is there at once; `catchingUp` is
// empty, a start holds no writes, `held` is false, and no fork can happen, `forks` is empty), and
// retention is kept, counted by a dry run, but not applied. A clear is this device's floors,
// kept in its own state file.
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOnline, locked, postSignal, readDevice, readSignals, signalCursorNow } from './fake-mesh-shared.mjs';

/** The version of the space the fake speaks, as `Status.mine` announces it */
export const MINE_VERSION = 2;
/** Protocol bounds, as the daemon keeps them: they protect against corrupt data, they are no usage limit */
const MAX_PAYLOAD = 64 * 1024;
const MAX_SIGNAL = 16 * 1024;
const MAX_SHARE_KEY = 2_048;
const READ_DEFAULT = 500;
const READ_MAX = 2_048;
const DAY_MS = 86_400_000;
const RETENTION_OFF = { maxAgeDays: null, maxOpsPerScope: null, maxScopes: null };
const SCOPE_PREFIX = 'mine:';

const hex = (text) => createHash('sha256').update(text).digest('hex');
const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

/** The person a fake started with FAKE_MESH_PERSON=<label> is, once one of its devices created it */
export function personOf(dir, label) {
  return readJson(join(dir, 'persons', `${label}.json`), null);
}

/** Creates the person of `label`, or answers the one an earlier device of it created */
export function adoptPerson(dir, label, personName) {
  mkdirSync(join(dir, 'persons'), { recursive: true });
  return locked(dir, () => {
    const known = personOf(dir, label);
    if (known) return known;
    const made = { person: hex(`fake-mesh-person:${label}:${personName}`), personName };
    writeFileSync(join(dir, 'persons', `${label}.json`), JSON.stringify(made));
    return made;
  });
}

/** Every device of the store whose person is `person`, but `self`: the person's other devices, phantoms too */
export function otherDevicesOf(dir, person, self) {
  if (!person) return [];
  let names;
  try {
    names = readdirSync(join(dir, 'devices')).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return names.map((f) => readDevice(dir, f.slice(0, -5))).filter((d) => d && d.person === person && d.device !== self);
}

/**
 * The `mine.*` methods of one fake, and the watch that tells its core what the person's other devices
 * wrote and signalled. `ctx`: `dir` (the store), `self` (this device), `state()` and `save()` (its state
 * file, where its floors and retention are kept), `emit(event, params)`, `refuse(reason, message)`.
 */
export function mineSpace(ctx) {
  const { dir, self, emit, refuse } = ctx;
  const root = join(dir, 'mine');
  mkdirSync(root, { recursive: true });

  const st = () => ctx.state();
  const person = () => {
    const s = st();
    if (!s.person) refuse('not-enrolled', 'this device is not enrolled');
    return s.person;
  };
  const myDevices = () => new Set([self, ...otherDevicesOf(dir, st().person, self).map((d) => d.device)]);
  const scopeOf = (key) => hex(`fake-mesh-mine:${person()}:${key}`);
  const scopeDir = (scope) => join(root, scope);
  const isScope = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  /** The scope a call names, by id or by share key, as the daemon takes it: one, never both */
  const named = (p) => {
    if (p.scope !== undefined && p.shareKey === undefined) return p.scope;
    if (p.scope === undefined && typeof p.shareKey === 'string' && p.shareKey && p.shareKey.length <= MAX_SHARE_KEY) return scopeOf(p.shareKey);
    refuse('bad-params', 'give either a scope or a shareKey');
  };
  /** A scope of this person's: one that is not, or a malformed one, is refused as the daemon would */
  const owned = (p) => {
    person();
    const value = named(p);
    if (!isScope(value)) refuse('bad-params', 'a scope is 64 lower-case hex digits');
    const authors = authorsOf(value);
    const mine = myDevices();
    if (authors.some((a) => !mine.has(a))) refuse('no-such-scope', 'not a scope of your space');
    return value;
  };
  const authorsOf = (scope) => {
    try {
      return readdirSync(scopeDir(scope)).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6));
    } catch {
      return [];
    }
  };
  const opsOf = (scope, author) => {
    try {
      return readFileSync(join(scopeDir(scope), `${author}.jsonl`), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const floorsOf = (scope) => st().mineFloors?.[scope] ?? {};
  /** The scopes this person's devices wrote in */
  const scopes = () => {
    let all;
    try {
      all = readdirSync(root);
    } catch {
      return [];
    }
    const mine = myDevices();
    return all.filter((s) => isScope(s) && authorsOf(s).some((a) => mine.has(a)) && authorsOf(s).every((a) => mine.has(a)));
  };
  /** Each author's ops this device still holds: those at or above its floor here */
  const keptOf = (scope, device) => opsOf(scope, device).filter((o) => o.seq >= (floorsOf(scope)[device] ?? 1));
  const scopeStatus = (scope) => {
    let bytes = 0;
    let count = 0;
    let lastWriteMs = 0;
    const authors = authorsOf(scope).map((device) => {
      const ops = opsOf(scope, device);
      const kept = keptOf(scope, device);
      count += kept.length;
      bytes += kept.reduce((n, o) => n + Buffer.byteLength(JSON.stringify(o)), 0);
      for (const o of ops) lastWriteMs = Math.max(lastWriteMs, o.at.atMs);
      const head = ops.at(-1)?.seq ?? 0;
      // The floor is the lowest seq held, head + 1 when none is, as the daemon keeps it
      return { device, floor: kept[0]?.seq ?? head + 1, head, ops: kept.length };
    });
    return { scope, bytes, ops: count, lastWriteMs, authors, catchingUp: [], forks: [] };
  };
  const retention = () => st().mineRetention ?? RETENTION_OFF;
  /** How many ops a retention would drop now, as the daemon plans it: whole scopes beyond the count, then age, then the oldest beyond the ops per scope */
  const wouldDrop = (r) => {
    if (r.maxAgeDays === null && r.maxOpsPerScope === null && r.maxScopes === null) return 0;
    const live = scopes()
      .map((scope) => ({ scope, ops: authorsOf(scope).flatMap((d) => keptOf(scope, d)) }))
      .filter((s) => s.ops.length)
      .map((s) => ({ ...s, last: Math.max(...s.ops.map((o) => o.at.atMs)) }))
      .sort((a, b) => b.last - a.last || (a.scope < b.scope ? -1 : 1));
    let dropped = 0;
    live.forEach((s, i) => {
      if (r.maxScopes !== null && i >= r.maxScopes) {
        dropped += s.ops.length;
        return;
      }
      let left = s.ops;
      if (r.maxAgeDays !== null) {
        const cutoff = Date.now() - r.maxAgeDays * DAY_MS;
        dropped += left.filter((o) => o.at.atMs < cutoff).length;
        left = left.filter((o) => o.at.atMs >= cutoff);
      }
      if (r.maxOpsPerScope !== null && left.length > r.maxOpsPerScope) dropped += left.length - r.maxOpsPerScope;
    });
    return dropped;
  };
  const myOnlineDevices = () => otherDevicesOf(dir, st().person, self).filter((d) => isOnline(d) && d.mine !== null).map((d) => d.device);

  const methods = {
    'mine.append': (p) => {
      const scope = owned(p);
      const payload = p.payload;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) refuse('bad-params', 'a payload is one JSON object');
      const size = Buffer.byteLength(JSON.stringify(payload), 'utf8');
      if (size > MAX_PAYLOAD) refuse('too-large', `a payload of ${size} bytes, at most ${MAX_PAYLOAD}`);
      if (p.chat !== undefined && p.chat !== null && (typeof p.chat !== 'string' || !p.chat || Buffer.byteLength(p.chat, 'utf8') > 256)) refuse('bad-params', 'a chat id is 1 to 256 bytes');
      const chat = typeof p.chat === 'string' ? p.chat : null;
      mkdirSync(scopeDir(scope), { recursive: true });
      const op = locked(dir, () => {
        const last = opsOf(scope, self).at(-1);
        const seq = (last?.seq ?? 0) + 1;
        // An author's clock never goes back, so its ops read in their order
        const atMs = Math.max(Date.now(), last?.at.atMs ?? 0);
        const out = { scope, device: self, seq, op: hex(`${scope}:${self}:${seq}:${JSON.stringify(payload)}:${randomBytes(8).toString('hex')}`), at: { atMs, c: last && last.at.atMs === atMs ? last.at.c + 1 : 0 }, chat, payload };
        appendFileSync(join(scopeDir(scope), `${self}.jsonl`), `${JSON.stringify(out)}\n`);
        return out;
      });
      seen.set(`${scope}/${self}`, opsOf(scope, self).length);
      // The daemon tells its own core of its own write too
      setImmediate(() => emit('mine.changed', { scope, devices: [self], from: self }));
      return op;
    },
    'mine.read': (p) => {
      const scope = owned(p);
      const after = p.after && typeof p.after === 'object' ? p.after : {};
      if (p.limit !== undefined && !Number.isInteger(p.limit)) refuse('bad-params', 'limit: a whole number');
      // Paging, not a limit: the daemon lowers or raises it into 1 to 2,048
      const limit = Math.min(READ_MAX, Math.max(1, p.limit ?? READ_DEFAULT));
      const all = authorsOf(scope)
        .flatMap((device) => keptOf(scope, device).filter((o) => o.seq > (Number(after[device]) || 0)))
        .sort((a, b) => a.at.atMs - b.at.atMs || a.at.c - b.at.c || (a.device < b.device ? -1 : a.device > b.device ? 1 : a.seq - b.seq));
      const page = all.slice(0, limit);
      const cursor = {};
      const floors = {};
      const gaps = [];
      for (const device of authorsOf(scope)) {
        const from = Number(after[device]) || 0;
        const status = scopeStatus(scope).authors.find((a) => a.device === device);
        const floor = status?.floor ?? 1;
        floors[device] = floor;
        const read = page.filter((o) => o.device === device).map((o) => o.seq);
        const unread = all.slice(limit).some((o) => o.device === device);
        // Everything held was read: the cursor passes what this device does not hold, as the daemon's does
        const to = unread ? Math.max(from, ...read) : Math.max(from, ...read, status?.head ?? 0);
        if (to > 0) cursor[device] = to;
        const lo = Math.max(1, from + 1);
        const hi = Math.min(floor - 1, to);
        if (lo <= hi) gaps.push({ device, from: lo, to: hi });
      }
      return { scope, ops: page, cursor, floors, more: all.length > limit, gaps, hidden: [], unreadable: 0 };
    },
    'mine.signal': (p) => {
      const scope = owned(p);
      if (typeof p.payload !== 'string') refuse('bad-params', 'payload: text');
      const payload = p.payload;
      if (Buffer.byteLength(payload, 'utf8') > MAX_SIGNAL) refuse('too-large', `a signal carries at most ${MAX_SIGNAL} bytes`);
      const s = st();
      postSignal(dir, { project: `${SCOPE_PREFIX}${scope}`, payload, to: s.person, from: { person: s.person, personName: s.personName ?? '', device: self, deviceName: s.deviceName ?? '' } });
      return { scope, devices: myOnlineDevices() };
    },
    'mine.status': (p) => {
      const s = st();
      const peers = otherDevicesOf(dir, s.person, self).map((d) => ({ device: d.device, name: d.name, online: isOnline(d), space: isOnline(d) && d.mine !== null }));
      const base = { enabled: true, held: false, version: MINE_VERSION, holdsKey: Boolean(s.person), retention: retention(), peers, framesReceived: 0 };
      if (p.scope === undefined && p.shareKey === undefined) return { ...base, scopes: s.person ? scopes().map(scopeStatus) : [] };
      const scope = owned(p);
      return { ...base, scope, scopes: authorsOf(scope).length ? [scopeStatus(scope)] : [] };
    },
    'mine.configure': (p) => {
      person();
      const r = p.retention;
      const ok = (v) => v === null || v === undefined || (Number.isInteger(v) && v > 0);
      if (!r || typeof r !== 'object' || !ok(r.maxAgeDays) || !ok(r.maxOpsPerScope) || !ok(r.maxScopes)) refuse('bad-params', 'retention: positive whole numbers, or null for off');
      const next = { maxAgeDays: r.maxAgeDays ?? null, maxOpsPerScope: r.maxOpsPerScope ?? null, maxScopes: r.maxScopes ?? null };
      if (p.dryRun === true) return { wouldDrop: wouldDrop(next), retention: next };
      st().mineRetention = next;
      ctx.save();
      // Kept, not applied: the fake drops nothing
      return { dropped: 0, retention: next };
    },
    'mine.clear': (p) => {
      const scope = owned(p);
      const s = st();
      const before = floorsOf(scope);
      let dropped = 0;
      const next = {};
      for (const device of authorsOf(scope)) {
        const ops = opsOf(scope, device);
        dropped += ops.filter((o) => o.seq >= (before[device] ?? 1)).length;
        // Each author's head stays known: the next op of theirs is read, nothing older is asked again
        next[device] = (ops.at(-1)?.seq ?? 0) + 1;
      }
      s.mineFloors = { ...(s.mineFloors ?? {}), [scope]: next };
      ctx.save();
      setImmediate(() => emit('mine.changed', { scope, devices: [], from: self }));
      return { scope, dropped };
    },
  };

  /** How many ops of each `<scope>/<author>` the core was told of */
  const seen = new Map();
  let signalCursor = signalCursorNow();
  let others = null;

  /** One look at the store: the person's devices, the ops their devices wrote, and their signals */
  function look() {
    const s = st();
    if (!s.person) return;
    // Another device of the person enrolled, came online or went off
    // (the first look after this device enrolled tells of the ones already there: the core read its
    // list while the person was being made)
    const now = new Map(otherDevicesOf(dir, s.person, self).map((d) => [d.device, { name: d.name, online: isOnline(d) }]));
    const before = others ?? new Map();
    if (now.size !== before.size || [...now.keys()].some((d) => !before.has(d))) emit('devices.changed', {});
    for (const [device, d] of now) {
      const was = before.get(device)?.online ?? false;
      if (d.online && !was) emit('presence.online', { device, name: d.name });
      if (!d.online && was) emit('presence.offline', { device, name: d.name });
    }
    others = now;
    // Ops of the person's other devices: the core reads from its cursor
    for (const scope of scopes()) {
      const devices = [];
      for (const author of authorsOf(scope)) {
        const key = `${scope}/${author}`;
        let size;
        try {
          size = statSync(join(scopeDir(scope), `${author}.jsonl`)).size;
        } catch {
          continue;
        }
        if (seen.get(`${key}#bytes`) === size) continue;
        seen.set(`${key}#bytes`, size);
        const count = opsOf(scope, author).length;
        if (count !== seen.get(key)) {
          seen.set(key, count);
          if (author !== self) devices.push(author);
        }
      }
      // Every op is in the shared files at once: the fake says it came from its author
      if (devices.length) emit('mine.changed', { scope, devices, from: devices[0] });
    }
    // Signals of the person's other devices; another person's are never read here
    const read = readSignals(dir, signalCursor);
    signalCursor = read.cursor;
    for (const sig of read.signals) {
      if (typeof sig.project !== 'string' || !sig.project.startsWith(SCOPE_PREFIX)) continue;
      if (sig.to !== s.person || sig.from?.person !== s.person || sig.from.device === self) continue;
      emit('mine.signal', { scope: sig.project.slice(SCOPE_PREFIX.length), device: sig.from.device, deviceName: sig.from.deviceName ?? '', payload: sig.payload });
    }
  }

  return { methods, look };
}

/** Whether the store holds any op of the space whose text includes `text`: for a spec's checks */
export function mineHolds(dir, text) {
  const root = join(dir, 'mine');
  if (!existsSync(root)) return false;
  for (const scope of readdirSync(root)) {
    for (const file of readdirSync(join(root, scope))) {
      if (readFileSync(join(root, scope, file), 'utf8').includes(text)) return true;
    }
  }
  return false;
}
