import { execFile, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
  ACCOUNT_VARS,
  argsOf,
  AVAILABLE_ARGS,
  clearNeedsAuth,
  compareInstalls,
  CREDENTIALS_FILE,
  directoryIds,
  marketplaceOf,
  matchOf,
  planPlugins,
  readPluginState,
  withMcpOAuth,
  writeAtomic,
  type InstalledPlugin,
  type PluginState,
  type PluginStep,
} from '@claudio/accounts';
import { errorMessage, isRecord, withoutServerEnv, type CliCanary, type CliCanaryCheckId } from '@claudio/shared';
import { isoTime } from '../coordination/hlc.ts';
import { readLocal, SKILLS_DIR, valuesOf, type LocalState, type ProfileSources } from './profile-collect.ts';
import { effectiveOp, holdsPath, isGuard, isLocalSource, isStdio, itemOn, parseItem, restoreWithheld, sameValue, valueHash, type ProfileKind } from './profile-items.ts';
import type { MeshProfile, MeshProfileItem } from './protocol.ts';

/*
 * Applies a received profile to the default account (plan §7.6), through the same ways the existing
 * reconcilers touch it and no other: the CLI's documented `claude plugin` and `claude mcp` commands,
 * and the files the CLI reads, written whole and through links so that shared accounts' links carry
 * them on. The shared accounts then follow the default account as they already do.
 *
 * Every kind of write waits for the CLI canary of the version in use, as `runCanary` does for the
 * accounts. A Claude account login is never written; a sign-in only under the S6 copy rules.
 */

export type ApplyOutcome =
  | 'applied'
  | 'unchanged'
  | 'switched-off'
  | 'not-installed'
  | 'hook-missing'
  | 'needs-confirmation'
  | 'needs-secret'
  | 'canary-failed'
  | 'canary-pending'
  | 'refused'
  | 'failed';

export interface ApplyResult {
  item: string;
  outcome: ApplyOutcome;
  /** The missing path, the canary check, the CLI's words: never a value */
  detail?: string;
}

/** What the CLI holds after a write, when it is not what was written (it normalised it): sent back with origin `applied` */
export interface ApplyEcho {
  item: string;
  value: unknown;
  scope: 'shared' | 'device';
  base: string | null;
}

export interface ApplyReport {
  results: ApplyResult[];
  echoes: ApplyEcho[];
}

/** Runs `claude` with the given arguments against the default account */
export type ProfileExec = (args: string[]) => Promise<{ ok: boolean; output: string }>;

export interface CliExecOptions {
  claude: () => string;
  /** `CLAUDE_CONFIG_DIR` for the default account, when the server runs with one; null runs the CLI's own default */
  configDirEnv: string | null;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  onSpawn?: (child: ChildProcess) => void;
}

const gist = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * The CLI as the plugin reconciler runs it: closed stdin (a command that asks for confirmation ends
 * instead of waiting), a timeout, no credential of any account in the environment, never `-y`.
 */
export function cliExec(opts: CliExecOptions): ProfileExec {
  return (args) => {
    const env = withoutServerEnv(opts.env ?? process.env);
    for (const name of ACCOUNT_VARS) delete env[name];
    if (opts.configDirEnv) env.CLAUDE_CONFIG_DIR = opts.configDirEnv;
    return new Promise((resolve) => {
      const child = execFile(opts.claude(), args, { env, timeout: opts.timeoutMs ?? 90_000, maxBuffer: 32 << 20 }, (error, stdout, stderr) => {
        resolve(error ? { ok: false, output: gist(`${stderr}\n${stdout}`) || gist(error.message) } : { ok: true, output: stdout });
      });
      child.stdin?.end();
      opts.onSpawn?.(child);
    });
  };
}

/** The last value of each item this device knows it holds: what it applied (read back) or saw and sent */
export const REMOVED = 'removed';

export class ProfileLedger {
  private readonly map = new Map<string, string>();
  private loaded = false;

  constructor(private readonly file?: string) {
    if (!file) return;
    try {
      const doc: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (isRecord(doc) && isRecord(doc.items)) for (const [k, v] of Object.entries(doc.items)) if (typeof v === 'string') this.map.set(k, v);
      this.loaded = true;
    } catch {
      // No ledger yet: the profile wins over what is here until something changes
    }
  }

  /**
   * Whether the ledger was read from a file kept by an earlier run, so a value it does not know was
   * there before this run. A first run (no file yet) lets the profile win over what is here.
   */
  get persisted(): boolean {
    return this.loaded;
  }

  get(item: string): string | undefined {
    return this.map.get(item);
  }

  set(item: string, hash: string): void {
    this.map.set(item, hash);
  }

  entries(): [string, string][] {
    return [...this.map];
  }

  async save(): Promise<void> {
    if (!this.file) return;
    await writeAtomic(this.file, `${JSON.stringify({ items: Object.fromEntries([...this.map].sort(([a], [b]) => a.localeCompare(b))) }, null, 2)}\n`, 0o600);
  }
}

export interface ApplyOptions extends ProfileSources {
  exec: ProfileExec;
  /** The canary's stored result for the CLI version in use; null before it ran */
  canary: () => CliCanary | null;
  /** This device's id, to find its override's operation */
  deviceId?: string | null;
  /** Where bare commands are looked for; default the process's PATH */
  path?: string;
  home?: string;
  ledger?: ProfileLedger;
}

/** The canary checks each kind of write stands on (plan §7.6, "A canary per CLI version") */
export const CANARY_NEEDS: Record<ProfileKind, CliCanaryCheckId[]> = {
  plugin: ['s2'],
  marketplace: ['s2'],
  file: ['s2'],
  settings: ['s2'],
  mcp: ['s1', 's3c'],
  signin: ['s6'],
  claudio: [],
  secret: [],
};

/** Why the canary stops a kind of write here, or null when it may go ahead */
export function canaryGate(kind: ProfileKind, canary: CliCanary | null): { outcome: 'canary-failed' | 'canary-pending'; detail: string } | null {
  const needs = CANARY_NEEDS[kind];
  if (needs.length === 0) return null;
  if (!canary) return { outcome: 'canary-pending', detail: `the CLI canary has not run for this version (${needs.join(', ')})` };
  for (const id of needs) {
    const check = canary.checks.find((c) => c.id === id);
    if (check?.state === 'fail') return { outcome: 'canary-failed', detail: `${id} failed on Claude Code ${canary.version}` };
  }
  for (const id of needs) {
    const check = canary.checks.find((c) => c.id === id);
    if (check?.state !== 'pass') return { outcome: 'canary-pending', detail: `${id} is ${check?.state ?? 'not run'} on Claude Code ${canary.version}` };
  }
  return null;
}

// ---------- Files ----------

const FILE_ROOTS: ReadonlySet<string> = new Set(['CLAUDE.md', 'keybindings.json']);
const DIR_ROOTS: ReadonlySet<string> = new Set(['rules', 'agents', 'commands', 'output-styles']);

const badSegment = (s: string): boolean => s === '' || s === '.' || s === '..' || s.includes('\0') || s.includes('\\');

/** A relative path inside an item: segments only, none that climbs, no absolute path */
export function safeRelative(rel: string): boolean {
  if (rel.startsWith('/') || rel.length > 1024) return false;
  const parts = rel.split('/');
  return parts.length <= 9 && !parts.some(badSegment);
}

/**
 * Where a received `file:` item may be written, or null: only the user files the CLI reads. A received
 * item must never write anywhere else, whatever another device of the person signed.
 */
export function fileTarget(name: string): { kind: 'file' | 'skill'; rel: string } | null {
  if (!safeRelative(name)) return null;
  const parts = name.split('/');
  const root = parts[0] ?? '';
  if (FILE_ROOTS.has(root)) return parts.length === 1 ? { kind: 'file', rel: name } : null;
  if (DIR_ROOTS.has(root)) return parts.length >= 2 ? { kind: 'file', rel: name } : null;
  if (root === SKILLS_DIR) return parts.length === 2 ? { kind: 'skill', rel: name } : null;
  return null;
}

// ---------- Commands and paths ----------

const SERVER_NAME = /^[A-Za-z0-9_][\w.-]{0,63}$/;

const expandHome = (path: string, home: string): string => (path.startsWith('~/') ? join(home, path.slice(2)) : path);

/** The missing path of a command, or null when it is found here */
export function missingCommand(command: string, pathVar: string, home: string): string | null {
  if (command.includes('/')) {
    const full = expandHome(command, home);
    return existsSync(full) ? null : full;
  }
  for (const dir of pathVar.split(delimiter)) if (dir && existsSync(join(dir, command))) return null;
  return command;
}

/** The script a hook command starts with, when it is a path (absolute or under `~/`) */
function scriptOf(command: string): string | null {
  const first = command.trim().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
  const token = first?.[1] ?? first?.[2] ?? first?.[3] ?? '';
  return token.startsWith('/') || token.startsWith('~/') ? token : null;
}

/** `hooks` without the hooks whose script is not on this device, and the scripts that are not */
export function filterHooks(hooks: unknown, home: string): { value: unknown; missing: string[] } {
  if (!isRecord(hooks)) return { value: hooks, missing: [] };
  const missing: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) {
      out[event] = groups;
      continue;
    }
    const kept: unknown[] = [];
    for (const group of groups) {
      if (!isRecord(group) || !Array.isArray(group.hooks)) {
        kept.push(group);
        continue;
      }
      const list = group.hooks.filter((h) => {
        if (!isRecord(h) || typeof h.command !== 'string') return true;
        const script = scriptOf(h.command);
        if (script === null) return true;
        const full = expandHome(script, home);
        if (existsSync(full)) return true;
        missing.push(full);
        return false;
      });
      if (list.length) kept.push({ ...group, hooks: list });
    }
    if (kept.length) out[event] = kept;
  }
  return { value: out, missing };
}

// ---------- Applying ----------

interface Ctx {
  opts: ApplyOptions;
  local: LocalState;
  localValues: Map<string, unknown>;
  home: string;
  pathVar: string;
  results: Map<string, ApplyResult>;
  /** Items written, and the value written in its travelling (withheld) form */
  written: Map<string, unknown>;
  settings: Record<string, unknown> | null;
  settingsChanged: boolean;
  /** Guard item to the operation the person confirmed on this device */
  confirmed: Record<string, string>;
}

const say = (ctx: Ctx, item: string, outcome: ApplyOutcome, detail?: string): void => {
  ctx.results.set(item, detail === undefined ? { item, outcome } : { item, outcome, detail });
};

/** Whether a received plugin value is no newer than the one here: an update cannot go back */
function pluginNotNewer(incoming: unknown, here: unknown): boolean {
  if (!isRecord(incoming) || !isRecord(here)) return false;
  const a: InstalledPlugin = { version: String(incoming.version ?? ''), updated: String(incoming.updated ?? '') };
  const b: InstalledPlugin = { version: String(here.version ?? ''), updated: String(here.updated ?? '') };
  return incoming.enabled === here.enabled && compareInstalls(a, b) !== 'behind';
}

/**
 * Whether a local value should be sent over the profile's: for a plugin, only when it is newer (a
 * device whose update stayed behind must not send the older version back); for anything else, when
 * it differs.
 */
export function shouldPublish(item: string, local: unknown, profile: unknown): boolean {
  if (sameValue(item, local, profile)) return false;
  if (parseItem(item)?.kind !== 'plugin') return true;
  if (!isRecord(local) || !isRecord(profile)) return true;
  if (local.enabled !== profile.enabled) return true;
  const a: InstalledPlugin = { version: String(profile.version ?? ''), updated: String(profile.updated ?? '') };
  const b: InstalledPlugin = { version: String(local.version ?? ''), updated: String(local.updated ?? '') };
  return compareInstalls(a, b) === 'ahead';
}

export async function applyProfile(profile: MeshProfile, opts: ApplyOptions): Promise<ApplyReport> {
  const local = readLocal(opts);
  const ctx: Ctx = {
    opts,
    local,
    localValues: valuesOf(local, opts.rotation ?? {}),
    home: opts.home ?? homedir(),
    pathVar: opts.path ?? process.env.PATH ?? '',
    results: new Map(),
    written: new Map(),
    settings: local.settings ? { ...local.settings } : null,
    settingsChanged: false,
    confirmed: profile.switches.confirmed,
  };
  const canary = opts.canary();
  const plugins: MeshProfileItem[] = [];
  for (const item of profile.items) {
    const parsed = parseItem(item.item);
    if (!parsed) {
      say(ctx, item.item, 'refused', 'an item of no kind this version knows');
      continue;
    }
    if (!item.on || !itemOn(profile.switches, item.item)) {
      say(ctx, item.item, 'switched-off');
      continue;
    }
    const here = ctx.localValues.get(item.item);
    const removed = item.value === null || item.value === undefined;
    if (removed ? here === undefined : here !== undefined && sameValue(item.item, item.value, here)) {
      say(ctx, item.item, 'unchanged');
      continue;
    }
    if (parsed.kind === 'plugin' && !removed && pluginNotNewer(item.value, here)) {
      say(ctx, item.item, 'unchanged', 'this device runs it at the same or a newer version');
      continue;
    }
    const gated = canaryGate(parsed.kind, canary);
    if (gated) {
      say(ctx, item.item, gated.outcome, gated.detail);
      continue;
    }
    try {
      switch (parsed.kind) {
        case 'plugin':
        case 'marketplace':
          plugins.push(item);
          break;
        case 'file':
          await applyFile(ctx, item, parsed.name);
          break;
        case 'settings':
          applySetting(ctx, item, parsed.name);
          break;
        case 'mcp':
          await applyServer(ctx, item, parsed.name);
          break;
        case 'signin':
          await applySignIn(ctx, item, parsed.name);
          break;
        case 'claudio':
        case 'secret':
          await applyDocument(ctx, item, parsed.kind, parsed.name);
          break;
      }
    } catch (error) {
      say(ctx, item.item, 'failed', gist(errorMessage(error)));
    }
  }
  if (ctx.settingsChanged && ctx.settings) {
    try {
      await writeAtomic(join(opts.configDir, 'settings.json'), `${JSON.stringify(ctx.settings, null, 2)}\n`);
    } catch (error) {
      for (const [item, r] of ctx.results) if (r.outcome === 'applied' && parseItem(item)?.kind === 'settings') say(ctx, item, 'failed', gist(errorMessage(error)));
    }
  }
  if (plugins.length) await applyPlugins(ctx, plugins);
  return readBack(ctx, profile);
}

/** The read-back after the writes: what the ledger keeps, and the echoes of what the CLI normalised */
async function readBack(ctx: Ctx, profile: MeshProfile): Promise<ApplyReport> {
  const after = valuesOf(readLocal(ctx.opts), ctx.opts.rotation ?? {});
  const echoes: ApplyEcho[] = [];
  const ledger = ctx.opts.ledger;
  for (const item of profile.items) {
    const back = after.get(item.item);
    ledger?.set(item.item, back === undefined ? REMOVED : valueHash(item.item, back));
    const r = ctx.results.get(item.item);
    if (r?.outcome !== 'applied' && r?.outcome !== 'hook-missing') continue;
    if (back === undefined || item.value === null || item.value === undefined) continue;
    // A hook left out here is this device's state, not a change for the others
    if (r.outcome === 'hook-missing') continue;
    if (!shouldPublish(item.item, back, item.value)) continue;
    const scope = holdsPath(item.item, back) && item.shared && !item.shared.removed ? 'device' : 'shared';
    echoes.push({ item: item.item, value: back, scope, base: effectiveOp(item, ctx.opts.deviceId ?? null) });
  }
  await ledger?.save();
  return { results: [...ctx.results.values()], echoes };
}

async function applyFile(ctx: Ctx, item: MeshProfileItem, name: string): Promise<void> {
  const target = fileTarget(name);
  if (!target) return say(ctx, item.item, 'refused', 'not a user file the CLI reads');
  const dir = ctx.opts.configDir;
  const value = item.value;
  if (value === null || value === undefined) {
    rmSync(join(dir, target.rel), { recursive: target.kind === 'skill', force: true });
    return say(ctx, item.item, 'applied');
  }
  if (target.kind === 'file') {
    if (!isRecord(value) || typeof value.text !== 'string') return say(ctx, item.item, 'refused', 'a file item carries { text }');
    await writeAtomic(join(dir, target.rel), value.text);
    return say(ctx, item.item, 'applied');
  }
  if (!isRecord(value) || !isRecord(value.files)) return say(ctx, item.item, 'refused', 'a skill item carries { files }');
  const files = Object.entries(value.files);
  if (files.some(([rel, text]) => !safeRelative(rel) || typeof text !== 'string')) return say(ctx, item.item, 'refused', 'a skill file outside its directory');
  for (const [rel, text] of files) await writeAtomic(join(dir, target.rel, rel), text as string);
  // The skill here becomes the one received: a file it no longer has goes
  const here = ctx.local.files.get(item.item);
  if (isRecord(here) && isRecord(here.files)) {
    for (const rel of Object.keys(here.files)) if (!(rel in value.files) && safeRelative(rel)) rmSync(join(dir, target.rel, rel), { force: true });
  }
  say(ctx, item.item, 'applied');
}

function applySetting(ctx: Ctx, item: MeshProfileItem, key: string): void {
  if (!ctx.settings) return say(ctx, item.item, 'failed', 'settings.json is not a JSON object');
  if (isGuard(item.item)) {
    // Plan §7.6c: a guard applies on another device only once the person confirmed this value here
    const op = effectiveOp(item, ctx.opts.deviceId ?? null);
    if (op === null || ctx.confirmed[item.item] !== op) return say(ctx, item.item, 'needs-confirmation', 'a setting that runs a command or loosens a guard; confirm it on this device');
  }
  if (item.value === null || item.value === undefined) {
    delete ctx.settings[key];
    ctx.settingsChanged = true;
    return say(ctx, item.item, 'applied');
  }
  let value: unknown = item.value;
  if (key === 'env') {
    const restored = restoreWithheld(value, ctx.local.settings?.env);
    if (restored.missing.length) return say(ctx, item.item, 'needs-secret', `no value here for ${restored.missing.join(', ')}`);
    value = restored.value;
  }
  let missing: string[] = [];
  if (key === 'hooks') ({ value, missing } = filterHooks(value, ctx.home));
  ctx.settings[key] = value;
  ctx.settingsChanged = true;
  say(ctx, item.item, missing.length ? 'hook-missing' : 'applied', missing.length ? `not on this device: ${missing.join(', ')}` : undefined);
}

async function applyServer(ctx: Ctx, item: MeshProfileItem, name: string): Promise<void> {
  const servers = ctx.local.mcpServers;
  if (servers === null) return say(ctx, item.item, 'failed', 'the state file is not one this version can read');
  if (!SERVER_NAME.test(name)) return say(ctx, item.item, 'refused', 'not a server name the CLI takes');
  const here = servers[name];
  if (item.value === null || item.value === undefined) {
    const r = await ctx.opts.exec(['mcp', 'remove', '--scope', 'user', name]);
    return r.ok ? say(ctx, item.item, 'applied') : say(ctx, item.item, 'failed', r.output);
  }
  if (!isRecord(item.value)) return say(ctx, item.item, 'refused', 'a server definition is an object');
  const restored = restoreWithheld(item.value, here);
  if (restored.missing.length) return say(ctx, item.item, 'needs-secret', `no value here for ${restored.missing.join(', ')}`);
  const def = restored.value;
  if (isStdio(def) && typeof def.command === 'string') {
    const missing = missingCommand(def.command, ctx.pathVar, ctx.home);
    if (missing) return say(ctx, item.item, 'not-installed', `not on this device: ${missing}`);
  }
  // As the MCP page does: a server that exists is removed first, then added whole
  if (here) {
    const r = await ctx.opts.exec(['mcp', 'remove', '--scope', 'user', name]);
    if (!r.ok) return say(ctx, item.item, 'failed', r.output);
  }
  const r = await ctx.opts.exec(['mcp', 'add-json', '--scope', 'user', name, JSON.stringify(def)]);
  say(ctx, item.item, r.ok ? 'applied' : 'failed', r.ok ? undefined : r.output);
}

const expiresOf = (entry: unknown): number | null => (isRecord(entry) && typeof entry.expiresAt === 'number' && Number.isFinite(entry.expiresAt) ? entry.expiresAt : null);
const hasAccess = (entry: unknown): boolean => isRecord(entry) && typeof entry.accessToken === 'string' && entry.accessToken !== '';

async function applySignIn(ctx: Ctx, item: MeshProfileItem, key: string): Promise<void> {
  // A sign-in removed elsewhere stays here until this device signs out: removing it could sign this device out of a grant it refreshed itself
  if (item.value === null || item.value === undefined) return say(ctx, item.item, 'unchanged', 'a sign-in stays until it is signed out on this device');
  const incoming = item.value;
  if (!isRecord(incoming) || !hasAccess(incoming)) return say(ctx, item.item, 'refused', 'not a sign-in the CLI wrote');
  const here = ctx.local.signIns.get(key);
  // S6: copied only over nothing, the CLI's emptied entry, or an older one, never over a newer one
  const [a, b] = [expiresOf(here), expiresOf(incoming)];
  if (here && hasAccess(here) && !(a !== null && b !== null && a < b)) return say(ctx, item.item, 'unchanged', 'this device holds the same or a newer sign-in');
  const file = join(ctx.opts.configDir, CREDENTIALS_FILE);
  let text: string | null = null;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let entries: Record<string, unknown> = {};
  if (text !== null) {
    const doc: unknown = JSON.parse(text);
    if (!isRecord(doc)) return say(ctx, item.item, 'failed', 'the credentials file is not a JSON object');
    entries = isRecord(doc.mcpOAuth) ? { ...doc.mcpOAuth } : {};
  }
  entries[key] = incoming;
  // Only `mcpOAuth` is replaced: the login beside it is left byte for byte where it is
  await writeAtomic(file, withMcpOAuth(text, entries), 0o600);
  const name = typeof incoming.serverName === 'string' ? incoming.serverName : key.slice(0, key.lastIndexOf('|'));
  clearNeedsAuth(ctx.opts.configDir, [name]);
  say(ctx, item.item, 'applied');
}

async function applyDocument(ctx: Ctx, item: MeshProfileItem, kind: 'claudio' | 'secret', name: string): Promise<void> {
  const store = kind === 'claudio' ? ctx.opts.claudio : ctx.opts.secrets;
  if (!store) return say(ctx, item.item, 'refused', kind === 'claudio' ? 'no Claudio documents on this device' : 'no vault on this device');
  await store.write(name, item.value ?? null);
  say(ctx, item.item, 'applied');
}

async function applyPlugins(ctx: Ctx, items: MeshProfileItem[]): Promise<void> {
  const acc = ctx.local.plugins;
  const def: PluginState = { installed: new Map(), enabled: new Map(), marketplaces: new Map(), known: new Set() };
  const managed = new Set<string>();
  const byId = new Map<string, string>();
  const unreachableMarkets = new Map<string, string>();
  for (const item of items) {
    const parsed = parseItem(item.item);
    if (!parsed) continue;
    const value = item.value;
    if (parsed.kind === 'marketplace') {
      if (!isRecord(value) || typeof value.source !== 'string') {
        if (value === null || value === undefined) say(ctx, item.item, 'unchanged', 'a marketplace stays: removing it would uninstall what this device runs from it');
        else say(ctx, item.item, 'refused', 'a marketplace carries { source }');
        continue;
      }
      let source = value.source;
      if (isLocalSource(source)) {
        // A relative path was relative to where it was added on another device: it means nothing here
        const absolute = source.startsWith('/') || source.startsWith('~/');
        source = absolute ? expandHome(source, ctx.home) : source;
        if (!absolute || !existsSync(source)) {
          unreachableMarkets.set(parsed.name, source);
          say(ctx, item.item, 'not-installed', `not on this device: ${source}`);
          continue;
        }
      }
      def.marketplaces.set(parsed.name, source);
      byId.set(`market:${parsed.name}`, item.item);
      continue;
    }
    byId.set(parsed.name, item.item);
    if (value === null || value === undefined) {
      if (acc.installed.has(parsed.name)) managed.add(parsed.name);
      continue;
    }
    if (!isRecord(value) || typeof value.version !== 'string' || typeof value.enabled !== 'boolean') {
      say(ctx, item.item, 'refused', 'a plugin carries { version, enabled }');
      continue;
    }
    const plugin: InstalledPlugin = { version: value.version, updated: typeof value.updated === 'string' ? value.updated : isoTime(item.shared?.atMs ?? 0) };
    if (typeof value.key === 'string' && value.key !== '') plugin.key = value.key;
    def.installed.set(parsed.name, plugin);
    def.enabled.set(parsed.name, value.enabled);
    const local = matchOf(parsed.name, plugin, acc);
    if (local && local[0] !== parsed.name) byId.set(local[0], item.item);
  }
  // Marketplaces the profile does not carry are reached through the sources this device knows
  for (const [name, source] of acc.marketplaces) if (!def.marketplaces.has(name) && !unreachableMarkets.has(name)) def.marketplaces.set(name, source);
  const plan = planPlugins(def, acc, managed);
  for (const id of plan.unreachable) {
    const item = byId.get(id);
    const market = marketplaceOf(id);
    if (item) say(ctx, item, 'not-installed', unreachableMarkets.has(market) ? `its marketplace is not on this device: ${unreachableMarkets.get(market)}` : `no source for the marketplace ${market}`);
  }
  const failedMarkets = new Set<string>();
  let directory: Map<string, string> | null = null;
  for (const step of plan.steps) {
    const market = step.kind === 'marketplace-add' || step.kind === 'marketplace-update' ? step.marketplace : marketplaceOf(step.id);
    const item = step.kind === 'marketplace-add' || step.kind === 'marketplace-update' ? byId.get(`market:${step.marketplace}`) : byId.get(step.id);
    if (failedMarkets.has(market) && step.kind !== 'marketplace-add' && step.kind !== 'marketplace-update') {
      if (item) say(ctx, item, 'failed', `its marketplace ${market} could not be added`);
      continue;
    }
    let run: PluginStep = step;
    if (step.kind === 'install-directory') {
      if (directory === null) {
        const listed = await ctx.opts.exec(AVAILABLE_ARGS);
        directory = listed.ok ? directoryIds(listed.output) : new Map();
      }
      const own = directory.get(step.key);
      if (own === undefined) {
        if (item) say(ctx, item, 'not-installed', `the CLI's plugin directory here offers nothing from ${step.key}`);
        continue;
      }
      run = { kind: 'install', id: own };
    }
    const r = await ctx.opts.exec(argsOf(run));
    if (!r.ok) {
      if (step.kind === 'marketplace-add') failedMarkets.add(market);
      if (item) say(ctx, item, 'failed', r.output);
      continue;
    }
    if (item && step.kind !== 'marketplace-update') say(ctx, item, 'applied');
  }
  // `enabledPlugins` per key: the CLI switches on what it installs; a plugin off elsewhere is off here too
  const after = readPluginState(ctx.opts.configDir);
  const settingsFile = join(ctx.opts.configDir, 'settings.json');
  let settings: Record<string, unknown> | null = null;
  try {
    const doc: unknown = JSON.parse(readFileSync(settingsFile, 'utf8'));
    settings = isRecord(doc) ? doc : null;
  } catch (error) {
    settings = (error as NodeJS.ErrnoException).code === 'ENOENT' ? {} : null;
  }
  let changed = false;
  for (const [id, plugin] of def.installed) {
    const item = byId.get(id);
    const local = matchOf(id, plugin, after);
    if (!item || !local || !settings) continue;
    const want = def.enabled.get(id) ?? true;
    const enabled = isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {};
    // An id absent from `enabledPlugins` is on, as `readPluginState` reads it
    if ((enabled[local[0]] !== false) === want) continue;
    settings.enabledPlugins = { ...enabled, [local[0]]: want };
    changed = true;
    say(ctx, item, 'applied');
  }
  if (changed && settings) await writeAtomic(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
  for (const item of items) if (!ctx.results.has(item.item)) say(ctx, item.item, 'unchanged');
}
