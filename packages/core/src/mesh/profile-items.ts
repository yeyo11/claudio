import { createHash } from 'node:crypto';
import { isRecord } from '@claudio/shared';
import type { MeshProfileItem, MeshProfileSwitches } from './protocol.ts';

/*
 * The items of the person's profile (plan §7.6, docs/mesh-profile.md): what each kind is, which
 * switch governs it on a device, how a value is compared, and the secrets that travel withheld. The
 * daemon reads none of this: it checks an item's kind, name and size, and keeps the values sealed.
 */

export type ProfileKind = 'plugin' | 'marketplace' | 'mcp' | 'file' | 'settings' | 'claudio' | 'signin' | 'secret';

export const PROFILE_KINDS: readonly ProfileKind[] = ['plugin', 'marketplace', 'mcp', 'file', 'settings', 'claudio', 'signin', 'secret'];

/** The switch of each kind; `secret` means the item has a switch of its own, off until the person turns it on */
export const SWITCH_OF: Record<ProfileKind, keyof Omit<MeshProfileSwitches, 'confirmed'>> = {
  plugin: 'plugins',
  marketplace: 'plugins',
  mcp: 'mcpServers',
  file: 'userFiles',
  settings: 'settings',
  claudio: 'claudioSettings',
  signin: 'secrets',
  secret: 'secrets',
};

/** The desired state of the default account: item key to value */
export type ProfileValues = Map<string, unknown>;

export const itemKey = (kind: ProfileKind, name: string): string => `${kind}:${name}`;

/** The kind and name of an item key, or null for a key of no kind this knows */
export function parseItem(item: string): { kind: ProfileKind; name: string } | null {
  const at = item.indexOf(':');
  if (at <= 0) return null;
  const kind = item.slice(0, at);
  const name = item.slice(at + 1);
  const known = PROFILE_KINDS.find((k) => k === kind);
  if (!known || name === '') return null;
  return { kind: known, name };
}

/** Whether this device takes (and sends) the item, by its switches */
export function itemOn(switches: MeshProfileSwitches, item: string): boolean {
  const parsed = parseItem(item);
  if (!parsed) return false;
  const sw = SWITCH_OF[parsed.kind];
  if (sw === 'secrets') return switches.secrets[item] === true;
  return switches[sw];
}

/** JSON with sorted keys: two values that mean the same compare equal whatever order a writer kept */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v === undefined ? null : v)).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The fingerprint of a value as compared for sync; plugin records leave out their install time */
export function valueHash(item: string, value: unknown): string {
  return createHash('sha256').update(stableJson(comparable(item, value))).digest('hex');
}

/** A plugin's install time differs on every device that installed the same version: it is not a change */
function comparable(item: string, value: unknown): unknown {
  if (parseItem(item)?.kind !== 'plugin' || !isRecord(value)) return value;
  const { updated: _updated, ...rest } = value;
  return rest;
}

export const sameValue = (item: string, a: unknown, b: unknown): boolean => valueHash(item, a) === valueHash(item, b);

// ---------- Withheld secrets ----------

/** What travels in place of a secret inside a server definition or `settings.json`'s `env` */
export const WITHHELD = Object.freeze({ $withheld: true });

export const isWithheld = (value: unknown): boolean => isRecord(value) && value.$withheld === true && Object.keys(value).length === 1;

/** An environment variable whose name says it holds a secret */
export const SECRET_NAME = /token|key|secret|password|passwd|auth|credential|cookie/i;

/** A server definition with its `headers` values and secret-looking `env` values withheld */
export function withholdServer(def: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...def };
  if (isRecord(def.headers)) out.headers = Object.fromEntries(Object.keys(def.headers).map((k) => [k, WITHHELD]));
  if (isRecord(def.env)) out.env = withholdEnv(def.env);
  return out;
}

export function withholdEnv(env: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, SECRET_NAME.test(k) ? WITHHELD : v]));
}

/**
 * Puts this device's own values back where a received value withholds them, from `local` (the same
 * object as this device holds it, unwithheld). The fields with no value here are named in `missing`.
 */
export function restoreWithheld(incoming: unknown, local: unknown, path = ''): { value: unknown; missing: string[] } {
  if (isWithheld(incoming)) {
    if (local === undefined || isWithheld(local)) return { value: undefined, missing: [path || '(value)'] };
    return { value: local, missing: [] };
  }
  if (!isRecord(incoming)) return { value: incoming, missing: [] };
  const out: Record<string, unknown> = {};
  const missing: string[] = [];
  const here = isRecord(local) ? local : {};
  for (const [k, v] of Object.entries(incoming)) {
    const r = restoreWithheld(v, here[k], path ? `${path}.${k}` : k);
    missing.push(...r.missing);
    if (r.value !== undefined) out[k] = r.value;
  }
  return { value: out, missing };
}

// ---------- Guards and paths ----------

/**
 * Settings that run a command or loosen a guard (plan §7.6c): they do not apply on another device
 * until the person confirms that value there, because a file watcher cannot tell an agent's edit
 * from the person's.
 */
export const GUARD_SETTINGS: ReadonlySet<string> = new Set([
  'permissions',
  'hooks',
  'disableAllHooks',
  'allowManagedHooksOnly',
  'skipDangerousModePermissionPrompt',
  'defaultMode',
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'otelHeadersHelper',
  'statusLine',
  'fileSuggestion',
  'enableAllProjectMcpServers',
  'enabledMcpjsonServers',
  'disabledMcpjsonServers',
  'allowedMcpServers',
  'deniedMcpServers',
  'sandbox',
  'additionalDirectories',
  'forceLoginMethod',
  'forceLoginOrgUUID',
]);

export function isGuard(item: string): boolean {
  const parsed = parseItem(item);
  return parsed?.kind === 'settings' && GUARD_SETTINGS.has(parsed.name);
}

/** Settings keys that are no items of their own: they belong to the plugin and marketplace items */
export const PLUGIN_SETTINGS: ReadonlySet<string> = new Set(['enabledPlugins', 'extraKnownMarketplaces']);

/** A stdio server: what it runs is a path on one machine */
export function isStdio(def: unknown): def is Record<string, unknown> {
  return isRecord(def) && (def.type === 'stdio' || (def.type === undefined && typeof def.command === 'string'));
}

/** A marketplace source that is a path on one machine (a `directory` or `file` source), not a repository or URL */
export const isLocalSource = (source: string): boolean => source.startsWith('/') || source.startsWith('~/') || source.startsWith('./') || source.startsWith('../');

/**
 * Values that hold a path, kept per device by default (plan §7.6c): a change made here while the
 * profile has a shared value becomes an override for this device instead of the shared value.
 */
export function holdsPath(item: string, value: unknown): boolean {
  const parsed = parseItem(item);
  if (!parsed) return false;
  if (parsed.kind === 'mcp') return isStdio(value);
  if (parsed.kind === 'marketplace') return isRecord(value) && typeof value.source === 'string' && isLocalSource(value.source);
  return parsed.kind === 'settings' && (parsed.name === 'hooks' || parsed.name === 'statusLine');
}

/** The operation whose value applies here: this device's override, else the shared winner */
export function effectiveOp(item: MeshProfileItem, deviceId: string | null): string | null {
  if (item.source === 'override') {
    const mine = item.overrides.find((o) => o.forDevice === deviceId) ?? item.overrides.find((o) => sameValue(item.item, o.value, item.value));
    return mine?.op ?? null;
  }
  return item.shared?.op ?? null;
}
