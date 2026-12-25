// The private space between one person's own devices, for the fake `claudio-mesh` daemon
// (fake-mesh-daemon.mjs; docs/mesh-fake-daemon.md#my-devices). It answers the `mine.*` methods in the
// shapes `packages/core/src/mesh/protocol.ts` validates, over the store every fake of one test shares:
//
//   mine/<scope>/<device>.jsonl   one author's ops in one repository's space, one JSON line each
//   persons/<label>.json          a person several fakes are devices of (FAKE_MESH_PERSON), so two
//                                 Claudios can be two devices of one person
//
// A scope is a hash of the person and the repository's share key, so two persons with a clone of the
// same repository have two spaces, and a fake only ever reads the scopes of its own person: another
// person's core is never told of an op of this space (no `mine.changed`, no `mine.signal`), which is
// what the e2e spec checks on that person's side. What it approximates: no sealing, no signatures and
// no anchor rule (an op is a line of the author's file), no catch-up between devices (they share the
// files, so every op is there at once; `catchingUp` is empty), and retention is kept but not applied.
// A clear is this device's floors, kept in its own state file.
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOnline, locked, postSignal, readDevice, readSignals, signalCursorNow } from './fake-mesh-shared.mjs';

/** The version of the space the fake speaks, as `Status.mine` announces it */
export const MINE_VERSION = 1;
/** Protocol bounds, as the daemon keeps them: they protect against corrupt data, they are no usage limit */
const MAX_PAYLOAD = 64 * 1024;
const MAX_SIGNAL = 16 * 1024;
const READ_DEFAULT = 500;
const READ_MAX = 2_048;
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
  /** A scope of this person's: one that is not, or a malformed one, is refused as the daemon would */
  const owned = (value) => {
    person();
    if (!isScope(value)) refuse('bad-params', 'scope: 64 hexadecimal characters');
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
  const scopeStatus = (scope) => {
    const floors = floorsOf(scope);
    let bytes = 0;
    let count = 0;
    const authors = authorsOf(scope).map((device) => {
      const ops = opsOf(scope, device);
      const floor = floors[device] ?? 1;
      const kept = ops.filter((o) => o.seq >= floor);
      count += kept.length;
      bytes += kept.reduce((n, o) => n + Buffer.byteLength(JSON.stringify(o)), 0);
      return { device, low: kept[0]?.seq ?? floor, high: ops.at(-1)?.seq ?? 0 };
    });
    return { scope, bytes, ops: count, authors, catchingUp: [] };
  };
  const retention = () => st().mineRetention ?? { maxAgeDays: null, maxOpsPerScope: null, maxScopes: null };
  const myOnlineDevices = () => otherDevicesOf(dir, st().person, self).filter((d) => isOnline(d) && d.mine !== null).map((d) => d.device);

  const methods = {
    'mine.scope': (p) => {
      if (!Array.isArray(p.keys) || p.keys.some((k) => typeof k !== 'string' || !k)) refuse('bad-params', 'keys: an array of share keys');
      return { scopes: p.keys.map((key) => ({ key, scope: scopeOf(key) })) };
    },
    'mine.append': (p) => {
      const scope = owned(p.scope);
      const payload = typeof p.payload === 'string' ? p.payload : refuse('bad-params', 'payload: one JSON object, as text');
      if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD) refuse('bad-params', 'a payload holds at most 64 KiB');
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) refuse('bad-params', 'payload: one JSON object');
      const chat = typeof p.chat === 'string' && p.chat ? p.chat : null;
      mkdirSync(scopeDir(scope), { recursive: true });
      const op = locked(dir, () => {
        const last = opsOf(scope, self).at(-1);
        const seq = (last?.seq ?? 0) + 1;
        // An author's clock never goes back, so its ops read in their order
        const atMs = Math.max(Date.now(), last?.at.atMs ?? 0);
        const out = { scope, device: self, seq, op: hex(`${scope}:${self}:${seq}:${payload}:${randomBytes(8).toString('hex')}`), at: { atMs, c: last && last.at.atMs === atMs ? last.at.c + 1 : 0 }, chat, payload };
        appendFileSync(join(scopeDir(scope), `${self}.jsonl`), `${JSON.stringify(out)}\n`);
        return out;
      });
      seen.set(`${scope}/${self}`, opsOf(scope, self).length);
      return op;
    },
    'mine.read': (p) => {
      const scope = owned(p.scope);
      const after = p.after && typeof p.after === 'object' ? p.after : {};
      const limit = p.limit === undefined ? READ_DEFAULT : Number(p.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > READ_MAX) refuse('bad-params', `limit: 1 to ${READ_MAX}`);
      const floors = floorsOf(scope);
      const all = authorsOf(scope)
        .flatMap((device) => opsOf(scope, device).filter((o) => o.seq >= (floors[device] ?? 1) && o.seq > (Number(after[device]) || 0)))
        .sort((a, b) => a.at.atMs - b.at.atMs || a.at.c - b.at.c || (a.device < b.device ? -1 : a.device > b.device ? 1 : a.seq - b.seq));
      return { ops: all.slice(0, limit), more: all.length > limit, floors: Object.fromEntries(authorsOf(scope).map((d) => [d, floors[d] ?? 1])) };
    },
    'mine.signal': (p) => {
      const scope = owned(p.scope);
      const payload = String(p.payload ?? '');
      if (Buffer.byteLength(payload, 'utf8') > MAX_SIGNAL) refuse('bad-params', 'a signal holds at most 16 KiB');
      const s = st();
      postSignal(dir, { project: `${SCOPE_PREFIX}${scope}`, payload, to: s.person, from: { person: s.person, personName: s.personName ?? '', device: self, deviceName: s.deviceName ?? '' } });
      return { devices: myOnlineDevices() };
    },
    'mine.status': (p) => {
      person();
      const list = p.scope === undefined ? scopes() : [owned(p.scope)].filter((s) => authorsOf(s).length);
      return { version: MINE_VERSION, scopes: list.map(scopeStatus), retention: retention() };
    },
    'mine.configure': (p) => {
      person();
      const r = p.retention;
      const ok = (v) => v === null || (Number.isInteger(v) && v > 0);
      if (!r || typeof r !== 'object' || !ok(r.maxAgeDays) || !ok(r.maxOpsPerScope) || !ok(r.maxScopes)) refuse('bad-params', 'retention: positive whole numbers, or null for off');
      st().mineRetention = { maxAgeDays: r.maxAgeDays, maxOpsPerScope: r.maxOpsPerScope, maxScopes: r.maxScopes };
      ctx.save();
      return {};
    },
    'mine.clear': (p) => {
      const scope = owned(p.scope);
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
      setImmediate(() => emit('mine.changed', { scope, devices: [] }));
      return { dropped };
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
      if (devices.length) emit('mine.changed', { scope, devices });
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
