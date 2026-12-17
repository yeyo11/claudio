/*
 * The JSON-RPC surface of the `claudio-mesh` daemon (docs/mesh-daemon.md, "The JSON-RPC API"), as
 * types. The daemon is the source of truth: these mirror what `crates/claudio-mesh/src/daemon.rs`
 * answers, and a field it adds later is simply not read here until a type names it.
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

export interface MeshEnrolRequest {
  code: string;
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
  'devices.enrolPending': { params: Record<string, never>; result: { requests: MeshEnrolRequest[] } };
  'devices.enrolApprove': { params: { code: string; withPersonKey?: boolean; replaces?: string }; result: { device: string; name: string } };
  'devices.enrolDeny': { params: { code: string }; result: Record<string, never> };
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
  'enrol.request': { code: string; device: string; name: string; address: string | null; expiresMs: number };
  'enrol.resolved': { code: string; device: string; name: string; outcome: string };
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
  | 'no-such-device'
  | 'device-offline'
  | 'wrong-passphrase'
  | 'bad-file'
  | 'enrol-unreachable'
  | 'enrol-failed'
  | 'bind-failed'
  // The client's: the connection dropped or never came up, or the answer took too long
  | 'disconnected'
  | 'timeout'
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
