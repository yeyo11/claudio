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
}

/** The secrets a call that creates key material answers with; only the vault keeps them */
export interface MeshKeys {
  deviceKey: string | null;
  personKey: string | null;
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

export interface MeshPresence {
  device: string;
  name: string;
  online: boolean;
  sinceMs: number | null;
  lastSeenMs: number | null;
  rttMs: number | null;
  addrs: string[];
}

/** Every method: its params and its result, as the daemon takes and answers them */
export interface MeshMethods {
  'identity.status': { params: Record<string, never>; result: MeshIdentityStatus };
  'identity.load': { params: { deviceKey: string; personKey?: string; deviceName?: string }; result: MeshIdentityStatus };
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

const isKeys = shape<MeshKeys>({ deviceKey: nullable(isString), personKey: nullable(isString) });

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

const isPresence = shape<MeshPresence>({
  device: isString,
  name: isString,
  online: isBoolean,
  sinceMs: nullable(isNumber),
  lastSeenMs: nullable(isNumber),
  rttMs: nullable(isNumber),
  addrs: arrayOf(isString),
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
    case 'events.lagged':
      return shape<MeshEvents['events.lagged']>({ missed: isNumber })(params) ? { event: name, params } : null;
    default:
      return null;
  }
}
