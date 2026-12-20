/**
 * The Me page's decisions from the mesh's answers, pure so they are tested without a browser
 * (test/me-page.test.tsx). The words live in `locales/*\/me.json`; these say which ones apply.
 */
import type { EnrolTakes, MeshDevice, MeshDeviceKind, MeshProfileItemView, MeshProfileOutcome, MeshStatus, MeshUnavailableReason, MyDevice, MyDeviceFit } from '@claudio/shared';

/** Why the mesh does not run here, in the keys of `me.json`'s `off.*`; null while it runs or starts */
export type MeshOff = MeshUnavailableReason | 'stopped';

export function meshOff(status: MeshStatus | undefined): MeshOff | null {
  if (!status) return null;
  if (status.availability === 'unavailable') return status.unavailable?.reason ?? 'kept-dying';
  if (status.availability === 'stopped') return 'stopped';
  return null;
}

/** A daemon started again may come up: a binary installed since, or one that kept dying. The other reasons need a restart of Claudio */
export const canCheckAgain = (off: MeshOff): boolean => off === 'no-binary' || off === 'kept-dying' || off === 'unsafe-socket-dir';

/** Which screen the page is: what the status allows */
export type MePhase = 'loading' | 'off' | 'starting' | 'keys-missing' | 'new' | 'enrolling' | 'revoked' | 'enrolled';

export function mePhase(status: MeshStatus | undefined): MePhase {
  if (!status) return 'loading';
  if (meshOff(status)) return 'off';
  if (status.availability === 'starting' || !status.identity) return 'starting';
  if (status.keysMissing || status.identity.state === 'locked') return 'keys-missing';
  switch (status.identity.state) {
    case 'enrolled':
      return 'enrolled';
    case 'enrolling':
      return 'enrolling';
    case 'revoked':
      return 'revoked';
    default:
      return 'new';
  }
}

/** The devices that are enrolled now, this one first, then by name; the revoked ones apart, newest revocation first */
export function splitDevices(devices: readonly MeshDevice[]): { active: MeshDevice[]; revoked: MeshDevice[] } {
  const active = devices.filter((d) => !d.revoked).sort((a, b) => Number(b.self) - Number(a.self) || a.name.localeCompare(b.name));
  const revoked = devices.filter((d) => d.revoked).sort((a, b) => (b.revoked?.atMs ?? 0) - (a.revoked?.atMs ?? 0));
  return { active, revoked };
}

/** A device's presence: on (with its round trip), off (with when it was last seen), or this one */
export type Presence = { kind: 'self' } | { kind: 'online'; rttMs: number | null } | { kind: 'offline'; lastSeenMs: number | null };

export function presenceOf(device: MeshDevice, mine: readonly MyDevice[] | undefined): Presence {
  if (device.self) return { kind: 'self' };
  const seen = mine?.find((d) => d.device === device.device);
  if (seen?.online ?? device.online) return { kind: 'online', rttMs: seen?.rttMs ?? null };
  return { kind: 'offline', lastSeenMs: seen?.lastSeenMs ?? null };
}

/** The version gap with a device, when there is one to say: which side to update */
export function fitOf(device: MeshDevice, mine: readonly MyDevice[] | undefined): Exclude<MyDeviceFit, 'ok' | 'unknown'> | null {
  const fit = mine?.find((d) => d.device === device.device)?.fit;
  return fit === 'device-too-old' || fit === 'this-too-old' ? fit : null;
}

/** What kind of machine a device said it is, from `/me/devices`; `unknown` (the generic screen) until it says */
export function kindOf(device: MeshDevice, mine: readonly MyDevice[] | undefined): MeshDeviceKind | 'unknown' {
  return mine?.find((d) => d.device === device.device)?.kind ?? 'unknown';
}

/** The names of the devices that hold the person key, for "do it from X" on a device without it */
export function keyHolders(devices: readonly MeshDevice[]): string[] {
  return devices.filter((d) => !d.revoked && d.holdsPersonKey && !d.self).map((d) => d.name);
}

/** The six digits typed so far, without anything else */
export const CODE_DIGITS = 6;
export const cleanDigits = (text: string): string => text.replace(/\D/g, '').slice(0, CODE_DIGITS);

/** Wrong codes before the new device's request is refused (the daemon's own count) */
export const MAX_WRONG_CODES = 3;

/** Seconds left until `expiresMs`, never below zero */
export const secondsUntil = (expiresMs: number, now: number): number => Math.max(0, Math.ceil((expiresMs - now) / 1000));

/** The tone of a profile item's outcome: `ok` when it is applied, `warn` when the person can act, `bad` when it failed, neutral otherwise */
export function outcomeTone(outcome: MeshProfileOutcome | null): 'ok' | 'warn' | 'bad' | 'muted' {
  switch (outcome) {
    case 'applied':
      return 'ok';
    case 'needs-confirmation':
    case 'needs-secret':
    case 'hook-missing':
    case 'canary-pending':
      return 'warn';
    case 'failed':
    case 'canary-failed':
    case 'refused':
      return 'bad';
    default:
      return 'muted';
  }
}

/** The name of a profile item without its kind: `plugin:superpowers` → `superpowers` */
export const itemName = (item: string): string => item.slice(item.indexOf(':') + 1) || item;

/**
 * The profile's items, what needs the person first and failures before them, then applied, then the
 * rest; by name within each. A long list folds the rest away, never what needs the person.
 */
export function sortProfile(items: readonly MeshProfileItemView[]): MeshProfileItemView[] {
  const rank = (item: MeshProfileItemView): number => ({ warn: 0, bad: 1, ok: 2, muted: 3 })[outcomeTone(item.result?.outcome ?? null)];
  return [...items].sort((a, b) => rank(a) - rank(b) || itemName(a.item).localeCompare(itemName(b.item)));
}

/** How many of the profile's items show before the fold: every one that needs the person, and at least this many */
export const PROFILE_SHOWN = 6;

export function profileCut(items: readonly MeshProfileItemView[]): number {
  const urgent = items.filter((item) => ['warn', 'bad'].includes(outcomeTone(item.result?.outcome ?? null))).length;
  return Math.max(PROFILE_SHOWN, urgent);
}

/** The kinds a new device takes by default (docs/mesh-profile.md, "Switches"), and how many items of each this device has */
/**
 * Step 2's two switches as the five the daemon hands the new device (decision 1.8 A): the tools are
 * its plugins and MCP servers, the settings Claude Code's (with its user files) and Claudio's
 */
export function takesOf(choice: { tools: boolean; settings: boolean }): EnrolTakes {
  return { plugins: choice.tools, mcpServers: choice.tools, userFiles: choice.settings, settings: choice.settings, claudioSettings: choice.settings };
}

export function takesByDefault(items: readonly MeshProfileItemView[] | undefined): { tools: number | null; settings: number | null; secrets: number | null } {
  if (!items) return { tools: null, settings: null, secrets: null };
  const count = (kinds: string[]) => items.filter((item) => kinds.includes(item.kind)).length;
  return { tools: count(['plugin', 'marketplace', 'mcp']), settings: count(['settings', 'claudio', 'file']), secrets: count(['signin', 'secret']) };
}
