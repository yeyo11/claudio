/**
 * The decisions of the device switcher, the aggregated lists and Update all my devices
 * (docs/devices-ui.md), pure so they are tested without a browser (test/devices-ui.test.tsx). The
 * words live in `locales/*\/devices.json`; these say which ones apply.
 */
import type { MyDevice, MyDeviceListStatus, MyDeviceUpdate, MyDeviceUpdateOutcome, MyDevicesUpdate } from '@claudio/shared';
import { deviceScopeId, scopedHref } from '@claudio/ui/lib/server-scope';

/** Where a page of a device lives: this device's own address, or `/d/<id>/…` for another (decision 2.3 A) */
export function deviceHref(device: Pick<MyDevice, 'device' | 'self'>, path: string): string {
  return device.self ? path : scopedHref(deviceScopeId(device.device), path);
}

/**
 * What the switcher can do with a device (decision 2.4 A lists every one):
 * - `self`: this device;
 * - `open`: on, serving, and a version this web can drive;
 * - `off`: off, greyed, with when it was last seen;
 * - `not-serving`: its daemon runs but its core does not answer (restarting, a desktop app closed);
 * - `this-too-old` / `device-too-old`: on, but one of the two must be updated first; never opened.
 */
export type SwitchState = 'self' | 'open' | 'off' | 'not-serving' | 'this-too-old' | 'device-too-old';

export function switchState(device: MyDevice): SwitchState {
  if (device.self) return 'self';
  if (!device.online) return 'off';
  if (device.fit === 'device-too-old' || device.fit === 'this-too-old') return device.fit;
  if (!device.serves || device.fit !== 'ok') return 'not-serving';
  return 'open';
}

/** This device first, the ones that open next, then the rest, by name within each */
export function switcherOrder(devices: readonly MyDevice[]): MyDevice[] {
  const rank = (device: MyDevice): number => ({ self: 0, open: 1, 'device-too-old': 2, 'this-too-old': 2, 'not-serving': 3, off: 4 })[switchState(device)];
  return [...devices].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** The devices whose version cannot talk to this one: what the version notice names (decision 4.1 C) */
export function outOfRange(devices: readonly MyDevice[]): MyDevice[] {
  return devices.filter((device) => !device.self && (device.fit === 'device-too-old' || device.fit === 'this-too-old'));
}

/** The devices a view could not read: every one that is not `ok`, this one never (it is read in-process) */
export function missingDevices(devices: readonly MyDeviceListStatus[]): MyDeviceListStatus[] {
  return devices.filter((device) => device.status !== 'ok');
}

/** Whether there is anything to aggregate: the person has another device besides this one */
export const hasOtherDevices = (devices: readonly MyDevice[] | undefined): boolean => (devices ?? []).some((device) => !device.self);

/** The tone of an update's outcome: `ok` done, `warn` needs the person, `bad` failed; neutral for what goes on by itself */
export function outcomeTone(outcome: MyDeviceUpdateOutcome): 'ok' | 'warn' | 'bad' | 'muted' {
  switch (outcome) {
    case 'up-to-date':
      return 'ok';
    case 'restart-needed':
    case 'version-mismatch':
      return 'warn';
    case 'unsupported':
    case 'refused':
    case 'error':
      return 'bad';
    default:
      return 'muted';
  }
}

/** The outcomes that change something on the device: what "Update N devices" counts */
const ACTS: ReadonlySet<MyDeviceUpdateOutcome> = new Set(['started', 'applying']);

export const acts = (device: MyDeviceUpdate): boolean => ACTS.has(device.outcome);

/** How many devices the update would change; zero means there is nothing to do */
export const actingCount = (plan: MyDevicesUpdate | undefined): number => (plan?.devices ?? []).filter(acts).length;

/**
 * The key of an outcome's sentence under `devices.json`'s `update.outcome.*` (results) or
 * `update.plan.*` (the confirmation): `started` speaks of a download or of the desktop package,
 * `version-mismatch` of which side to update.
 */
export function outcomeKey(device: MyDeviceUpdate): string {
  switch (device.outcome) {
    case 'started':
      return device.via === 'desktop-package' ? 'started-package' : 'started-bundle';
    case 'version-mismatch':
      return device.update === 'this' ? 'mismatch-this' : 'mismatch-device';
    default:
      return device.outcome;
  }
}

/** This device first, then the ones that act, then the rest, by name: the order of the dialog and the result */
export function updateOrder(devices: readonly MyDeviceUpdate[]): MyDeviceUpdate[] {
  const rank = (device: MyDeviceUpdate): number => (device.self ? 0 : acts(device) ? 1 : outcomeTone(device.outcome) === 'bad' || outcomeTone(device.outcome) === 'warn' ? 2 : 3);
  return [...devices].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** The version Update all brings the devices to: the newest target any of them names, else this device's own */
export function updateTarget(result: MyDevicesUpdate): string {
  const targets = result.devices.map((device) => device.target).filter((target): target is string => typeof target === 'string');
  return targets.sort(compareVersions).at(-1) ?? result.version;
}

/** Semver-ish comparison of dotted versions; a pre-release part is compared as text */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[.+-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x).localeCompare(String(y));
  }
  return 0;
}

/**
 * The words of a gateway or update refusal code, as the key under `devices.json`'s `codes.*`, or
 * null for one this build does not know (the server's message is shown then).
 */
const KNOWN_CODES = [
  'forward.device-offline',
  'forward.device-revoked',
  'forward.not-serving',
  'forward.version-mismatch',
  'forward.not-enrolled',
  'forward.no-such-device',
  'forward.busy',
  'forward.mesh-unavailable',
  'forward.timeout',
  'forward.target-failed',
  'forward.failed',
  'forward.connection-lost',
  'forward.target-refused',
  'forward.needs-auth',
  'forward.device-forbidden',
  'forward.answer-too-large',
  'update.not-docker',
  'update.no-launcher',
  'update.no-keys',
  'update.needs-auth',
  'update.read-only',
  'update.development',
  'update.no-bundle',
  'update.needs-image',
  'update.needs-shell',
  'update.unverified',
  'update.failed-before',
  'update.busy',
  'update.needs-login',
  'update.not-owner',
  'update.unit-missing',
  'update.live-work',
  'mesh-unavailable',
  'mesh-not-enrolled',
] as const;
export type KnownCode = (typeof KNOWN_CODES)[number];

export function knownCode(code: string | null | undefined): KnownCode | null {
  return code && (KNOWN_CODES as readonly string[]).includes(code) ? (code as KnownCode) : null;
}

type Underscored<S extends string> = S extends `${infer A}.${infer B}` ? `${A}_${B}` : S;

/** `forward.device-offline` → `forward_device-offline`: i18next reads a dot as a level */
export const codeKey = (code: KnownCode): Underscored<KnownCode> => code.replace('.', '_') as Underscored<KnownCode>;

/**
 * The gateway's refusals that mean the device is not there to answer, rather than that it said no. A
 * page open on it when it goes off learns it from the next thing it asks.
 */
const GONE: ReadonlySet<unknown> = new Set(['forward.device-offline', 'forward.not-serving', 'forward.failed', 'forward.connection-lost']);
export const deviceGone = (error: unknown): boolean => typeof error === 'object' && error !== null && GONE.has((error as { code?: unknown }).code);

/** The gateway's refusals that mean the device could not be reached (off, silent, its connection lost), as their known code; null for any other */
const UNREACHED: ReadonlySet<KnownCode> = new Set(['forward.device-offline', 'forward.not-serving', 'forward.failed', 'forward.connection-lost', 'forward.timeout', 'forward.busy', 'forward.target-failed', 'forward.mesh-unavailable']);
export function deviceUnreached(code: string | null | undefined): KnownCode | null {
  const known = knownCode(code);
  return known && UNREACHED.has(known) ? known : null;
}
