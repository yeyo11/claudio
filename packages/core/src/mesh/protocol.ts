import { isRecord } from '@claudio/shared';

/*
 * The JSON-RPC surface of the `claudio-mesh` daemon (docs/mesh-daemon.md, "The JSON-RPC API"), as
 * types, and the guards the client checks every answer and event against before it hands them on
 * as those types. The daemon is the source of truth: these mirror what
 * `crates/claudio-mesh/src/daemon.rs` answers, and a field it adds later is simply not read here
 * until a type names it.
 */

export type MeshIdentityState = 'new' | 'locked' | 'unenrolled' | 'enrolling' | 'enrolled' | 'revoked';

export type MeshEnrolProgress = { state: 'idle' } | { state: 'waiting'; code: string; target: string } | { state: 'failed'; reason: string };

/** `identity.status`: who this device is, as far as the daemon knows */
export interface MeshIdentityStatus {
  state: MeshIdentityState;
  deviceId: string | null;
  deviceName: string | null;
  person: string | null;
  personName: string | null;
  holdsPersonKey: boolean;
  addrs: string[];
  relay: string | null;
  /** The payload the UI renders as a QR code for a new device to read; null before the endpoint binds */
  qr: string | null;
  enrol: MeshEnrolProgress;
  /** Whether the daemon holds the profile key: without it the person's profile can be neither read nor written here */
  holdsProfileKey: boolean;
}

/** The secrets a call that creates key material answers with; only the vault keeps them */
export interface MeshKeys {
  deviceKey: string | null;
  personKey: string | null;
  /** The symmetric key the person's profile values are sealed with, at rest and on the wire */
  profileKey: string | null;
}

export interface MeshDevice {
  device: string;
  name: string;
  enrolledMs: number;
  holdsPersonKey: boolean;
  /** Set once the device was revoked; a revocation is final */
  revoked: { atMs: number; reason: string } | null;
  self: boolean;
  online: boolean;
}

export interface MeshDeviceList {
  person: string | null;
  personName: string | null;
  devices: MeshDevice[];
}

/** A request waiting on the approving device. It carries no code: the person types the one the new device shows */
export interface MeshEnrolRequest {
  device: string;
  name: string;
  address: string | null;
  atMs: number;
  expiresMs: number;
}

/** The API versions a core answers correctly: `API_VERSION_MIN..=API_VERSION` (docs/servers.md) */
export interface MeshApiRange {
  current: number;
  min: number;
}

/** What a core reports of its machine (`capacity.report`); the daemon stamps it and sends it to the person's other devices */
export interface MeshCapacityReading {
  cpus: number;
  /** The one-minute load average */
  load1: number;
  memTotalBytes: number;
  memAvailableBytes: number;
  /** How many runs the core lets run at once, and how many run now */
  runSlots: number;
  runsActive: number;
}

export interface MeshCapacity extends MeshCapacityReading {
  runSlotsFree: number;
  /** When the device took it, on its own clock */
  atMs: number;
}

export interface MeshPresence {
  device: string;
  name: string;
  online: boolean;
  sinceMs: number | null;
  lastSeenMs: number | null;
  rttMs: number | null;
  addrs: string[];
  /** The range the device's core serves forwarded requests with; null while it does not (or the device is off) */
  apiVersion?: MeshApiRange | null;
  /** The device's latest capacity reading, while it is on */
  capacity?: MeshCapacity | null;
}

// ---------- The person's profile (plan §7.6) ----------

/** Who wrote a version: through Claudio, a terminal `claude` the watcher saw, or the CLI's own rewrite of something applied */
export type MeshProfileOrigin = 'claudio' | 'terminal' | 'applied';

/** One signed operation of the profile, as the projection reads it */
export interface MeshProfileVersion {
  /** The operation's hash */
  op: string;
  /** The device that wrote it */
  device: string;
  atMs: number;
  origin: MeshProfileOrigin;
  removed: boolean;
  value: unknown;
  /** The operation the writer saw for the item when it wrote this one */
  base: string | null;
}

export interface MeshProfileItem {
  /** `<kind>:<name>` */
  item: string;
  kind: string;
  /** This device's switch for the item */
  on: boolean;
  /** What applies here: this device's override if any, else the shared value; null when removed */
  value: unknown;
  source: 'shared' | 'override' | null;
  shared: MeshProfileVersion | null;
  overrides: (MeshProfileVersion & { forDevice: string })[];
  /** A concurrent shared write of another device that lost: shown to the person, never applied */
  conflict: MeshProfileVersion | null;
}

/** This device's switches: one per kind that travels, and each secret on its own (absent is off) */
export interface MeshProfileSwitches {
  plugins: boolean;
  mcpServers: boolean;
  userFiles: boolean;
  settings: boolean;
  claudioSettings: boolean;
  secrets: Record<string, boolean>;
  /** Guard item to the operation the person confirmed on this device */
  confirmed: Record<string, string>;
}

export interface MeshProfile {
  items: MeshProfileItem[];
  switches: MeshProfileSwitches;
}

export interface MeshProfileWrite {
  item: string;
  value?: unknown;
  remove?: boolean;
  /** `device`: an override for this device only; a removal there clears the override */
  scope?: 'shared' | 'device';
  base?: string | null;
  origin?: MeshProfileOrigin;
}

export type MeshProfileRefusal = 'switched-off' | 'too-large' | 'bad-item';

export interface MeshProfileWriteResult {
  written: { item: string; op: string }[];
  /** Equal to the current winner of their scope: nothing was written */
  unchanged: string[];
  refused: { item: string; reason: MeshProfileRefusal | (string & {}) }[];
}

export type MeshProfileSwitchesPatch = Partial<Omit<MeshProfileSwitches, 'confirmed'>>;

/** Every method: its params and its result, as the daemon takes and answers them */
export interface MeshMethods {
  'identity.status': { params: Record<string, never>; result: MeshIdentityStatus };
  'identity.load': { params: { deviceKey: string; personKey?: string; profileKey?: string; deviceName?: string }; result: MeshIdentityStatus };
  'identity.createPerson': { params: { personName: string; deviceName: string }; result: MeshIdentityStatus & { keys: MeshKeys } };
  'identity.recoverFromFile': { params: { file: string; passphrase: string; deviceName: string }; result: MeshIdentityStatus & { keys: MeshKeys } };
  'identity.exportRecoveryFile': { params: { passphrase: string }; result: { file: string } };
  'devices.list': { params: Record<string, never>; result: MeshDeviceList };
  'devices.enrolStart': { params: { qr: string; deviceName: string }; result: { code: string; deviceId: string; target: string; keys?: MeshKeys } };
  /** The person started "add a device": requests are taken until `expiresMs` (5 minutes by default, 10 at most) */
  'devices.enrolOpen': { params: { ttlMs?: number }; result: { expiresMs: number } };
  /** The person left it: no more requests, and those waiting are refused */
  'devices.enrolClose': { params: Record<string, never>; result: Record<string, never> };
  'devices.enrolPending': { params: Record<string, never>; result: { requests: MeshEnrolRequest[] } };
  /** `code` is what the person typed from the new device's screen; three wrong ones refuse the request */
  'devices.enrolApprove': { params: { device: string; code: string; withPersonKey?: boolean; replaces?: string }; result: { device: string; name: string } };
  'devices.enrolDeny': { params: { device: string }; result: Record<string, never> };
  'devices.revoke': { params: { device: string; reason?: string }; result: Record<string, never> };
  'devices.rename': { params: { device: string; name: string }; result: Record<string, never> };
  'presence.list': { params: Record<string, never>; result: { devices: MeshPresence[] } };
  'presence.ping': { params: { device: string }; result: { rttMs: number } };
  'events.subscribe': { params: Record<string, never>; result: Record<string, never> };
  'profile.read': { params: Record<string, never>; result: MeshProfile };
  'profile.write': { params: { writes: MeshProfileWrite[] }; result: MeshProfileWriteResult };
  'profile.switches': { params: Record<string, never>; result: MeshProfileSwitches };
  'profile.setSwitches': { params: MeshProfileSwitchesPatch; result: MeshProfileSwitches };
  /** The person confirmed a guard's value (`op`) on this device; null withdraws it */
  'profile.confirm': { params: { item: string; op: string | null }; result: MeshProfileSwitches };
  /** This device's capacity, for the person's other devices; sent with the next heartbeat */
  'capacity.report': { params: MeshCapacityReading; result: Record<string, never> };
  /**
   * The core serves requests forwarded from the person's other devices: each arrives on this
   * connection as a `forward.incoming {id}` notification, taken with `forward.accept` (forward.ts)
   */
  'forward.serve': { params: { apiVersion: MeshApiRange }; result: Record<string, never> };
}

export type MeshMethod = keyof MeshMethods;

/** Every event the daemon sends to a subscribed connection */
export interface MeshEvents {
  /** Carries secrets: the service stores it in the vault and never passes it on */
  'identity.keys': MeshKeys;
  'identity.revoked': Record<string, never>;
  'devices.changed': Record<string, never>;
  'enrol.request': { device: string; name: string; address: string | null; expiresMs: number };
  'enrol.resolved': { device: string; name: string; outcome: string };
  'enrol.completed': { person: string; personName: string | null; device: string; holdsPersonKey: boolean };
  'enrol.failed': { reason: string };
  'presence.online': { device: string; name: string };
  'presence.offline': { device: string; name: string; reason: string };
  'presence.refused': { device: string; reason: string };
  /** The subscriber fell behind and missed some: re-read the lists */
  'events.lagged': { missed: number };
  /** Operations from another device changed these items here */
  'profile.changed': { items: string[]; from: string };
}

export type MeshEventName = keyof MeshEvents;

export type MeshEvent = { [K in MeshEventName]: { event: K; params: MeshEvents[K] } }[MeshEventName];

/** The `data.reason` of the daemon's application errors, plus the client's own */
export type MeshErrorReason =
  | 'bad-params'
  | 'bad-state'
  | 'locked'
  | 'state-mismatch'
  | 'not-enrolled'
  | 'no-person-key'
  | 'no-such-request'
  | 'wrong-code'
  | 'no-such-device'
  | 'device-offline'
  | 'wrong-passphrase'
  | 'bad-file'
  | 'enrol-unreachable'
  | 'enrol-failed'
  | 'bind-failed'
  | 'no-profile-key'
  // Forwarding (forward.ts): before the request leaves, or as the answer's error frame
  | 'device-revoked'
  | 'bad-path'
  | 'version-mismatch'
  | 'not-serving'
  | 'too-large'
  | 'busy'
  | 'refused'
  | 'bad-frame'
  | 'forward-failed'
  | 'target-failed'
  | 'not-upgraded'
  | 'aborted'
  // The client's: the connection dropped or never came up, the answer took too long, or its shape
  // is not the protocol's
  | 'disconnected'
  | 'timeout'
  | 'bad-answer'
  // The service's: no daemon runs here (see `MeshUnavailableReason`)
  | 'unavailable'
  // A JSON-RPC error without a reason (a malformed request, an unknown method)
  | 'rpc';

export class MeshError extends Error {
  constructor(
    readonly reason: MeshErrorReason | (string & {}),
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'MeshError';
  }
}

// ---------- Shape guards ----------
//
// Every answer and event is checked against these before the client hands it on as its type, so a
// daemon of another version, or anything else on the socket, cannot slip a value of the wrong
// shape past the types. Fields the protocol does not name are let through and never read.

export type MeshGuard<T> = (value: unknown) => value is T;

const isString: MeshGuard<string> = (value): value is string => typeof value === 'string';
const isNumber: MeshGuard<number> = (value): value is number => typeof value === 'number' && Number.isFinite(value);
const isBoolean: MeshGuard<boolean> = (value): value is boolean => typeof value === 'boolean';
const isObject: MeshGuard<Record<string, never>> = (value): value is Record<string, never> => isRecord(value);

function nullable<T>(guard: MeshGuard<T>): MeshGuard<T | null> {
  return (value): value is T | null => value === null || guard(value);
}

function optional<T>(guard: MeshGuard<T>): MeshGuard<T | undefined> {
  return (value): value is T | undefined => value === undefined || guard(value);
}

function arrayOf<T>(guard: MeshGuard<T>): MeshGuard<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.every(guard);
}

function oneOf<const T extends string>(...values: readonly T[]): MeshGuard<T> {
  return (value): value is T => typeof value === 'string' && values.some((v) => v === value);
}

function either<A, B>(a: MeshGuard<A>, b: MeshGuard<B>): MeshGuard<A | B> {
  return (value): value is A | B => a(value) || b(value);
}

function shape<T>(fields: { [K in keyof T]-?: MeshGuard<T[K]> }): MeshGuard<T> {
  return (value): value is T => {
    if (!isRecord(value)) return false;
    for (const key in fields) {
      const guard: MeshGuard<unknown> = fields[key];
      if (!guard(value[key])) return false;
    }
    return true;
  };
}

const isKeys = shape<MeshKeys>({ deviceKey: nullable(isString), personKey: nullable(isString), profileKey: nullable(isString) });

const isEnrolProgress: MeshGuard<MeshEnrolProgress> = either(
  shape<{ state: 'idle' }>({ state: oneOf('idle') }),
  either(shape<{ state: 'waiting'; code: string; target: string }>({ state: oneOf('waiting'), code: isString, target: isString }), shape<{ state: 'failed'; reason: string }>({ state: oneOf('failed'), reason: isString })),
);

const isIdentityStatus = shape<MeshIdentityStatus>({
  state: oneOf('new', 'locked', 'unenrolled', 'enrolling', 'enrolled', 'revoked'),
  deviceId: nullable(isString),
  deviceName: nullable(isString),
  person: nullable(isString),
  personName: nullable(isString),
  holdsPersonKey: isBoolean,
  addrs: arrayOf(isString),
  relay: nullable(isString),
  qr: nullable(isString),
  enrol: isEnrolProgress,
  holdsProfileKey: isBoolean,
});

const isStatusWithKeys: MeshGuard<MeshIdentityStatus & { keys: MeshKeys }> = (value): value is MeshIdentityStatus & { keys: MeshKeys } =>
  isIdentityStatus(value) && isRecord(value) && isKeys(value.keys);

const isDevice = shape<MeshDevice>({
  device: isString,
  name: isString,
  enrolledMs: isNumber,
  holdsPersonKey: isBoolean,
  revoked: nullable(shape<{ atMs: number; reason: string }>({ atMs: isNumber, reason: isString })),
  self: isBoolean,
  online: isBoolean,
});

const isEnrolRequest = shape<MeshEnrolRequest>({ device: isString, name: isString, address: nullable(isString), atMs: isNumber, expiresMs: isNumber });

const isApiRange = shape<MeshApiRange>({ current: isNumber, min: isNumber });

const isCapacity = shape<MeshCapacity>({
  cpus: isNumber,
  load1: isNumber,
  memTotalBytes: isNumber,
  memAvailableBytes: isNumber,
  runSlots: isNumber,
  runsActive: isNumber,
  runSlotsFree: isNumber,
  atMs: isNumber,
});

const isPresence = shape<MeshPresence>({
  device: isString,
  name: isString,
  online: isBoolean,
  sinceMs: nullable(isNumber),
  lastSeenMs: nullable(isNumber),
  rttMs: nullable(isNumber),
  addrs: arrayOf(isString),
  apiVersion: optional(nullable(isApiRange)),
  capacity: optional(nullable(isCapacity)),
});

const isUnknown: MeshGuard<unknown> = (_value): _value is unknown => true;
const isBooleanMap: MeshGuard<Record<string, boolean>> = (value): value is Record<string, boolean> => isRecord(value) && Object.values(value).every(isBoolean);
const isStringMap: MeshGuard<Record<string, string>> = (value): value is Record<string, string> => isRecord(value) && Object.values(value).every(isString);

const versionFields = {
  op: isString,
  device: isString,
  atMs: isNumber,
  origin: oneOf('claudio', 'terminal', 'applied'),
  removed: isBoolean,
  value: isUnknown,
  base: nullable(isString),
};

const isProfileVersion = shape<MeshProfileVersion>(versionFields);
const isProfileOverride = shape<MeshProfileVersion & { forDevice: string }>({ ...versionFields, forDevice: isString });

const isProfileItem = shape<MeshProfileItem>({
  item: isString,
  kind: isString,
  on: isBoolean,
  value: isUnknown,
  source: nullable(oneOf('shared', 'override')),
  shared: nullable(isProfileVersion),
  overrides: arrayOf(isProfileOverride),
  conflict: nullable(isProfileVersion),
});

const isProfileSwitches = shape<MeshProfileSwitches>({
  plugins: isBoolean,
  mcpServers: isBoolean,
  userFiles: isBoolean,
  settings: isBoolean,
  claudioSettings: isBoolean,
  secrets: isBooleanMap,
  confirmed: isStringMap,
});

const isProfileWriteResult = shape<MeshProfileWriteResult>({
  written: arrayOf(shape<{ item: string; op: string }>({ item: isString, op: isString })),
  unchanged: arrayOf(isString),
  refused: arrayOf(shape<{ item: string; reason: string }>({ item: isString, reason: isString })),
});

/** What each method's answer must look like */
export const MESH_RESULT_GUARDS: { [M in MeshMethod]: MeshGuard<MeshMethods[M]['result']> } = {
  'identity.status': isIdentityStatus,
  'identity.load': isIdentityStatus,
  'identity.createPerson': isStatusWithKeys,
  'identity.recoverFromFile': isStatusWithKeys,
  'identity.exportRecoveryFile': shape<{ file: string }>({ file: isString }),
  'devices.list': shape<MeshDeviceList>({ person: nullable(isString), personName: nullable(isString), devices: arrayOf(isDevice) }),
  'devices.enrolStart': shape<MeshMethods['devices.enrolStart']['result']>({ code: isString, deviceId: isString, target: isString, keys: optional(isKeys) }),
  'devices.enrolOpen': shape<{ expiresMs: number }>({ expiresMs: isNumber }),
  'devices.enrolClose': isObject,
  'devices.enrolPending': shape<{ requests: MeshEnrolRequest[] }>({ requests: arrayOf(isEnrolRequest) }),
  'devices.enrolApprove': shape<{ device: string; name: string }>({ device: isString, name: isString }),
  'devices.enrolDeny': isObject,
  'devices.revoke': isObject,
  'devices.rename': isObject,
  'presence.list': shape<{ devices: MeshPresence[] }>({ devices: arrayOf(isPresence) }),
  'presence.ping': shape<{ rttMs: number }>({ rttMs: isNumber }),
  'events.subscribe': isObject,
  'profile.read': shape<MeshProfile>({ items: arrayOf(isProfileItem), switches: isProfileSwitches }),
  'profile.write': isProfileWriteResult,
  'profile.switches': isProfileSwitches,
  'profile.setSwitches': isProfileSwitches,
  'profile.confirm': isProfileSwitches,
  'capacity.report': isObject,
  'forward.serve': isObject,
};

/**
 * The event a notification carries, when its name is the protocol's and its params have the shape
 * that name promises; null otherwise. Params left out read as `{}`.
 */
export function parseMeshEvent(name: string, raw: unknown): MeshEvent | null {
  const params = raw === undefined || raw === null ? {} : raw;
  switch (name) {
    case 'identity.keys':
      return isKeys(params) ? { event: name, params } : null;
    case 'identity.revoked':
    case 'devices.changed':
      return isObject(params) ? { event: name, params } : null;
    case 'enrol.request':
      return shape<MeshEvents['enrol.request']>({ device: isString, name: isString, address: nullable(isString), expiresMs: isNumber })(params) ? { event: name, params } : null;
    case 'enrol.resolved':
      return shape<MeshEvents['enrol.resolved']>({ device: isString, name: isString, outcome: isString })(params) ? { event: name, params } : null;
    case 'enrol.completed':
      return shape<MeshEvents['enrol.completed']>({ person: isString, personName: nullable(isString), device: isString, holdsPersonKey: isBoolean })(params) ? { event: name, params } : null;
    case 'enrol.failed':
      return shape<MeshEvents['enrol.failed']>({ reason: isString })(params) ? { event: name, params } : null;
    case 'presence.online':
      return shape<MeshEvents['presence.online']>({ device: isString, name: isString })(params) ? { event: name, params } : null;
    case 'presence.offline':
      return shape<MeshEvents['presence.offline']>({ device: isString, name: isString, reason: isString })(params) ? { event: name, params } : null;
    case 'presence.refused':
      return shape<MeshEvents['presence.refused']>({ device: isString, reason: isString })(params) ? { event: name, params } : null;
    case 'profile.changed':
      return shape<MeshEvents['profile.changed']>({ items: arrayOf(isString), from: isString })(params) ? { event: name, params } : null;
    case 'events.lagged':
      return shape<MeshEvents['events.lagged']>({ missed: isNumber })(params) ? { event: name, params } : null;
    default:
      return null;
  }
}
