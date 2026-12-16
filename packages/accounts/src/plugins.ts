import { execFile, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorMessage, isRecord, withoutServerEnv, type AccountPlugins } from '@claudio/shared';
import { ACCOUNT_VARS } from './env.ts';
import { writeAtomic } from './fs.ts';

/**
 * Plugins of shared accounts (docs/plans/account-configuration-and-project-rules.md §6.3, decision D4).
 *
 * `settings.json` is linked into a shared account, so `enabledPlugins` and `extraKnownMarketplaces`
 * already are the default's; what is per account is `plugins/` (the install records, the marketplace
 * clones, the cached versions). Linking it is not proven safe (S2: `installPath` is recorded under the
 * installing account's dir), so each shared account's own `plugins/` is brought to the default's
 * with the CLI's documented `claude plugin` commands, run with that account's `CLAUDE_CONFIG_DIR`.
 * The vendor's installer stays the only writer of every install record: Claudio reads the default's
 * records (read-only) and never writes another dir's.
 *
 * Scope of what is reconciled: the user-scope plugins of the default that its settings do not switch
 * off. A project or local plugin belongs to a folder, and a disabled one would be switched on by an
 * install (the CLI enables what it installs, in the settings the account shares).
 *
 * Direction: an account is only ever brought up to the default. One that runs a plugin newer than the
 * default (the default's CLI has not run for a while, the accounts' kept updating) is not drift: an
 * update cannot go back, and the account is the better of the two.
 */

/** What Claudio itself installed on the account, so that only that is ever uninstalled */
export const PLUGINS_RECORD = '.claudio-plugins.json';

/**
 * The CLI's built-in plugin directory. It is no entry of `known_marketplaces.json`: the CLI fetches its
 * catalog by itself and installs from it with no `marketplace add`, signed in or not (checked on
 * 2.1.334 in a scratch config dir). Each config dir names the directory's entries on its own, first
 * come first named, so the same plugin can be `code-review@anthropic-plugin-directory` on one dir and
 * `code-review-anthropics@anthropic-plugin-directory` on another: its identity is the repository key
 * the CLI records with the install (`directoryRepositoryKey`).
 */
export const DIRECTORY_MARKETPLACE = 'anthropic-plugin-directory';

const WATCHED = new Set(['installed_plugins.json', 'known_marketplaces.json', 'settings.json']);

/** Where a marketplace is fetched from, as the argument of `claude plugin marketplace add` */
export type MarketplaceSource = string;

/** One user-scope install record, as much of it as the comparison needs */
export interface InstalledPlugin {
  version: string;
  /** `lastUpdated` (or `installedAt`) of the record, an ISO time; empty when the record has none */
  updated: string;
  /** `directoryRepositoryKey` of a plugin of the CLI's directory: the same plugin whatever its id on a dir */
  key?: string;
}

export interface PluginState {
  /** User-scope installs by id (`plugin@marketplace`) */
  installed: Map<string, InstalledPlugin>;
  /** `enabledPlugins` of the dir's settings; an absent id is not off */
  enabled: Map<string, boolean>;
  /** Marketplace name to what `marketplace add` takes, for the sources the CLI can re-add */
  marketplaces: Map<string, MarketplaceSource>;
  /** The marketplaces the dir's CLI has cloned */
  known: Set<string>;
}

export type PluginStep =
  | { kind: 'marketplace-add'; marketplace: string; source: MarketplaceSource }
  | { kind: 'marketplace-update'; marketplace: string }
  | { kind: 'install'; id: string }
  /** A plugin of the CLI's directory, by the default's id: the account's own id for it is looked up when the step runs */
  | { kind: 'install-directory'; id: string; key: string }
  | { kind: 'update'; id: string }
  | { kind: 'uninstall'; id: string };

export interface PluginPlan {
  steps: PluginStep[];
  /** Plugins the default has that the plan cannot install (no source known for their marketplace) */
  unreachable: string[];
  /** Plugins the account runs older that an update already left behind: only a person can move them */
  stuck: string[];
}

const readJsonSync = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
};

/** The name of the marketplace a plugin id belongs to: `plugin@marketplace` */
export const marketplaceOf = (id: string): string => id.slice(id.lastIndexOf('@') + 1);

/** What `marketplace add` takes for a source the CLI wrote, or null for a kind Claudio cannot re-add */
function sourceArg(source: unknown): MarketplaceSource | null {
  if (!isRecord(source)) return null;
  const kind = source.source;
  if (kind === 'github' && typeof source.repo === 'string') return source.repo;
  if ((kind === 'git' || kind === 'url') && typeof source.url === 'string') return source.url;
  if ((kind === 'directory' || kind === 'file') && typeof source.path === 'string') return source.path;
  return null;
}

/**
 * Reads the plugin state of a config dir from the files the CLI writes. A file that is missing or
 * not in the shape this reads is an empty state: the reader never throws and never writes.
 */
export function readPluginState(dir: string): PluginState {
  const state: PluginState = { installed: new Map(), enabled: new Map(), marketplaces: new Map(), known: new Set() };
  const installed = readJsonSync(join(dir, 'plugins', 'installed_plugins.json'));
  if (isRecord(installed) && isRecord(installed.plugins)) {
    for (const [id, entries] of Object.entries(installed.plugins)) {
      if (!Array.isArray(entries)) continue;
      const user = entries.find((e): e is Record<string, unknown> => isRecord(e) && (e.scope === undefined || e.scope === 'user'));
      if (!user) continue;
      const updated = typeof user.lastUpdated === 'string' ? user.lastUpdated : typeof user.installedAt === 'string' ? user.installedAt : '';
      const plugin: InstalledPlugin = { version: typeof user.version === 'string' ? user.version : '', updated };
      if (typeof user.directoryRepositoryKey === 'string' && user.directoryRepositoryKey !== '') plugin.key = user.directoryRepositoryKey;
      state.installed.set(id, plugin);
    }
  }
  const settings = readJsonSync(join(dir, 'settings.json'));
  if (isRecord(settings)) {
    if (isRecord(settings.enabledPlugins)) for (const [id, on] of Object.entries(settings.enabledPlugins)) if (typeof on === 'boolean') state.enabled.set(id, on);
    if (isRecord(settings.extraKnownMarketplaces)) {
      for (const [name, value] of Object.entries(settings.extraKnownMarketplaces)) {
        const arg = isRecord(value) ? sourceArg(value.source) : null;
        if (arg) state.marketplaces.set(name, arg);
      }
    }
  }
  const known = readJsonSync(join(dir, 'plugins', 'known_marketplaces.json'));
  if (isRecord(known)) {
    for (const [name, value] of Object.entries(known)) {
      state.known.add(name);
      const arg = isRecord(value) ? sourceArg(value.source) : null;
      if (arg) state.marketplaces.set(name, arg);
    }
  }
  return state;
}

/** The plugins the default has switched on, which are the ones an account is held to */
const wanted = (def: PluginState): [string, InstalledPlugin][] => [...def.installed].filter(([id]) => def.enabled.get(id) !== false).sort(([a], [b]) => a.localeCompare(b));

/** The account's install of a plugin of the default: the same id, or for the CLI's directory the same repository under the account's own id */
export function matchOf(id: string, plugin: InstalledPlugin, acc: PluginState): [string, InstalledPlugin] | null {
  const same = acc.installed.get(id);
  if (same) return [id, same];
  if (plugin.key === undefined) return null;
  for (const entry of acc.installed) if (entry[1].key === plugin.key) return entry;
  return null;
}

const RELEASE = /^(\d+(?:\.\d+)*)(?:-.+)?$/;

/** A record's time, or null when it has none the comparison can trust */
const timeOf = (p: InstalledPlugin): number | null => {
  const at = Date.parse(p.updated);
  return Number.isNaN(at) ? null : at;
};

/**
 * Where the account's install stands against the default's (docs/accounts.md, "Plugins of a shared
 * account"). Two release numbers (`0.12.1`, `1.1.1-13c93bde72a6`) are compared part by part. When the
 * numbers are equal, or the versions are commits of a marketplace (`13c93bde72a6`), the install
 * record written later is the newer: its CLI fetched the plugin after the other did. A version the
 * CLI recorded as `unknown` (a `directory` marketplace) or not at all compares with nothing, and
 * neither does a record with no time: `incomparable`, which is no drift Claudio would fix.
 */
export function compareInstalls(def: InstalledPlugin, acc: InstalledPlugin): 'same' | 'behind' | 'ahead' | 'incomparable' {
  if (def.version === acc.version) return 'same';
  const opaque = (v: string) => v === '' || v === 'unknown';
  if (opaque(def.version) || opaque(acc.version)) return 'incomparable';
  const a = RELEASE.exec(def.version)?.[1];
  const b = RELEASE.exec(acc.version)?.[1];
  // A bare number is a release only when both sides have one: `13312` against `1.0.0` is a commit
  if (a !== undefined && b !== undefined && (a.includes('.') || b.includes('.'))) {
    const x = a.split('.').map(Number);
    const y = b.split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (y[i] ?? 0) - (x[i] ?? 0);
      if (d !== 0) return d < 0 ? 'behind' : 'ahead';
    }
  }
  const [td, ta] = [timeOf(def), timeOf(acc)];
  if (td === null || ta === null) return 'incomparable';
  return ta >= td ? 'ahead' : 'behind';
}

/**
 * Where a shared account's plugins stand against the default's, from the two dirs' records alone; no
 * process is started. `missing` and `behind` are what Claudio brings in line by itself; `manual` is
 * what it cannot: here, a plugin whose marketplace the default's records give no source for. A plugin
 * the account runs newer than the default, or at a version that compares with nothing, is not listed:
 * there is nothing to match. The reconciler adds what it learns by running the CLI
 * (`PluginReconciler.diff`).
 */
export function diffPlugins(defaultDir: string, accountDir: string): AccountPlugins {
  const def = readPluginState(defaultDir);
  const acc = readPluginState(accountDir);
  const out: AccountPlugins = { missing: [], behind: [], manual: [] };
  for (const [id, plugin] of wanted(def)) {
    const match = matchOf(id, plugin, acc);
    if (match === null) {
      const market = marketplaceOf(id);
      const reachable = market === DIRECTORY_MARKETPLACE || acc.known.has(market) || def.marketplaces.has(market);
      (reachable ? out.missing : out.manual).push(id);
    } else if (compareInstalls(plugin, match[1]) === 'behind') out.behind.push(id);
  }
  return out;
}

/**
 * What would bring the account up to the default's set, as commands and nothing else. Installs what
 * the account lacks, updates what runs older (after refreshing that plugin's marketplace), and
 * uninstalls only a plugin Claudio installed that the default no longer has: one a person installed
 * on the account on purpose is never removed. A plugin the account runs newer, or at a version that
 * compares with nothing, is left alone. A plugin in `settled` is left alone too and listed as `stuck`:
 * a command already ran for it at these versions and could not bring it in line (an update that stayed
 * behind, a directory plugin the account's directory does not offer).
 */
export function planPlugins(def: PluginState, acc: PluginState, managed: ReadonlySet<string>, settled: ReadonlySet<string> = new Set()): PluginPlan {
  const adds: PluginStep[] = [];
  const refreshes: PluginStep[] = [];
  const installs: PluginStep[] = [];
  const updates: PluginStep[] = [];
  const uninstalls: PluginStep[] = [];
  const unreachable: string[] = [];
  const stuck: string[] = [];
  const added = new Set<string>();
  const refreshed = new Set<string>();
  // A marketplace the account has is refreshed before its plugin is installed or updated, or the command sees the old catalog
  const refresh = (market: string) => {
    if (refreshed.has(market)) return;
    refreshed.add(market);
    refreshes.push({ kind: 'marketplace-update', marketplace: market });
  };
  for (const [id, plugin] of wanted(def)) {
    const market = marketplaceOf(id);
    const directory = market === DIRECTORY_MARKETPLACE;
    const match = matchOf(id, plugin, acc);
    if (match !== null && compareInstalls(plugin, match[1]) !== 'behind') continue;
    if (settled.has(id)) {
      stuck.push(id);
      continue;
    }
    if (match !== null) {
      if (directory || acc.known.has(market)) refresh(market);
      updates.push({ kind: 'update', id: match[0] });
      continue;
    }
    if (directory) {
      refresh(market);
      installs.push(plugin.key === undefined ? { kind: 'install', id } : { kind: 'install-directory', id, key: plugin.key });
      continue;
    }
    if (!acc.known.has(market) && !added.has(market)) {
      const source = def.marketplaces.get(market);
      if (source === undefined) {
        unreachable.push(id);
        continue;
      }
      added.add(market);
      adds.push({ kind: 'marketplace-add', marketplace: market, source });
    } else if (acc.known.has(market)) refresh(market);
    installs.push({ kind: 'install', id });
  }
  // A directory plugin Claudio installed under the account's own id is the default's as long as the default has its repository
  const defKeys = new Set([...def.installed.values()].flatMap((p) => (p.key === undefined ? [] : [p.key])));
  for (const id of [...managed].sort()) {
    const mine = acc.installed.get(id);
    if (mine === undefined || def.installed.has(id) || (mine.key !== undefined && defKeys.has(mine.key))) continue;
    uninstalls.push({ kind: 'uninstall', id });
  }
  return { steps: [...adds, ...refreshes, ...installs, ...updates, ...uninstalls], unreachable, stuck };
}

/** The `claude` arguments of a step. `-s user` is explicit because the CLI's own default is only "auto-detect" for update. */
export function argsOf(step: PluginStep): string[] {
  switch (step.kind) {
    case 'marketplace-add':
      return ['plugin', 'marketplace', 'add', step.source];
    case 'marketplace-update':
      return ['plugin', 'marketplace', 'update', step.marketplace];
    case 'install':
    case 'install-directory':
      return ['plugin', 'install', step.id, '--scope', 'user'];
    case 'update':
      return ['plugin', 'update', step.id, '--scope', 'user'];
    case 'uninstall':
      return ['plugin', 'uninstall', step.id, '--scope', 'user'];
  }
}

/** What lists the plugins an account's marketplaces offer, the CLI's directory included, as JSON */
export const AVAILABLE_ARGS = ['plugin', 'list', '--available', '--json'];

/**
 * The repository key of an entry's `source` in `plugin list --available --json`, in the form the CLI
 * records as `directoryRepositoryKey` (`github.com/owner/repo#sub/dir`; `#` alone for a repository's
 * root), or null for a source of another shape.
 */
export function repositoryKeyOf(source: unknown): string | null {
  if (!isRecord(source)) return null;
  let base: string | null = null;
  if (typeof source.url === 'string') {
    base = source.url
      .replace(/^[a-z+]+:\/\//i, '')
      .replace(/^[^@/]+@/, '')
      .replace(/\.git$/, '')
      .replace(/\/+$/, '');
  } else if (typeof source.repo === 'string') base = `github.com/${source.repo}`;
  if (base === null) return null;
  const path = typeof source.path === 'string' ? source.path.replace(/^\/+|\/+$/g, '') : '';
  return `${base}#${path}`;
}

/** The account's own id for each repository of the CLI's directory, read from `plugin list --available --json` */
export function directoryIds(output: string): Map<string, string> {
  const ids = new Map<string, string>();
  let doc: unknown;
  try {
    doc = JSON.parse(output) as unknown;
  } catch {
    return ids;
  }
  if (!isRecord(doc) || !Array.isArray(doc.available)) return ids;
  for (const entry of doc.available) {
    if (!isRecord(entry) || typeof entry.pluginId !== 'string' || marketplaceOf(entry.pluginId) !== DIRECTORY_MARKETPLACE) continue;
    const key = repositoryKeyOf(entry.source);
    if (key !== null && !ids.has(key)) ids.set(key, entry.pluginId);
  }
  return ids;
}

export interface PluginTarget {
  id: string;
  dir: string;
}

export interface PluginReconcilerOptions {
  /** The default account's config dir: the source of the set */
  defaultDir: string;
  /** The CLI binary, read at each run: it can move under a running server */
  claude: () => string;
  /** The shared accounts, not the default, none of them mid-switch */
  targets: () => PluginTarget[];
  /** Whether no live chat runs on the account; a running CLI is never given plugins moving under it */
  idle: (account: string) => boolean;
  /** The server's log; a failure is said once */
  log: (line: string) => void;
  /** The owner's children, so a shutdown ends a command still running */
  onSpawn?: (child: ChildProcess) => void;
  /** An account's plugins changed: what is served reads them again */
  changed?: () => void;
  /** Whether the owner is shutting down; nothing starts after it */
  closed?: () => boolean;
  /** The environment the commands start from; default the process's */
  env?: NodeJS.ProcessEnv;
  /** How long one command may take; default 90 s */
  timeoutMs?: number;
  /** How long the default's files stay quiet before a pass; default 3 s */
  debounceMs?: number;
  /** How long a deferred account waits before it is looked at again; default 2 minutes */
  retryMs?: number;
}

const DEFAULT_TIMEOUT_MS = 90_000;
const DEBOUNCE_MS = 3_000;
const RETRY_MS = 120_000;

const gist = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * Keeps every shared account's plugins up to the default's, one account at a time, in the background:
 * a spawn never waits for it. A pass runs at start-up, when the default's plugin records or settings
 * change (watched, with a debounce) and when `nudge` says the set of accounts changed. An account with
 * a live chat is left for later and looked at again on a slow timer that exists only while one waits.
 * A failed command is logged once and tried again at the next pass; a pass that finds nothing to do
 * starts no process.
 */
export class PluginReconciler {
  private watchers: FSWatcher[] = [];
  private timer: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private readonly said = new Set<string>();
  /** `account/plugin` mapped to the pair of versions an update already tried, so a plugin that stays behind is not asked for again at every pass */
  private readonly tried = new Map<string, string>();
  /** Account dir to the default's plugins that the last pass found only a person can bring in line */
  private readonly manual = new Map<string, string[]>();
  private readonly active = new Set<ChildProcess>();

  constructor(private readonly opts: PluginReconcilerOptions) {}

  /** Watches the default's records and runs the first pass after the debounce */
  start(): void {
    this.watchDir(this.opts.defaultDir);
    this.watchDir(join(this.opts.defaultDir, 'plugins'));
    this.nudge();
  }

  /** Something that may have changed the set: a pass runs once the debounce has passed */
  nudge(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, this.opts.debounceMs ?? DEBOUNCE_MS);
    this.timer.unref();
  }

  close(): void {
    this.stopped = true;
    for (const w of this.watchers) w.close();
    this.watchers = [];
    if (this.timer) clearTimeout(this.timer);
    if (this.retry) clearTimeout(this.retry);
    this.timer = this.retry = null;
    for (const child of this.active) child.kill('SIGTERM');
  }

  /**
   * What is served for an account: the records' diff, with what the passes learned by running the CLI
   * moved to `manual` (a directory plugin this account's directory does not offer, an update that
   * stayed behind). No process is started.
   */
  diff(dir: string): AccountPlugins {
    const out = diffPlugins(this.opts.defaultDir, dir);
    const learned = new Set(this.manual.get(dir) ?? []);
    if (learned.size === 0) return out;
    const moved = [...out.missing, ...out.behind].filter((id) => learned.has(id));
    return {
      missing: out.missing.filter((id) => !learned.has(id)),
      behind: out.behind.filter((id) => !learned.has(id)),
      manual: [...out.manual, ...moved].sort(),
    };
  }

  /** Runs a pass now and resolves when it ends; a pass already running runs once more after it */
  run(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.pass();
        } while (this.again && !this.stopped);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private watchDir(dir: string): void {
    if (!existsSync(dir)) return;
    try {
      const watcher = watch(dir, (_event, name) => {
        if (name && WATCHED.has(String(name))) this.nudge();
      });
      // A directory removed under the watcher is the CLI's business, not an error to crash on
      watcher.on('error', () => undefined);
      this.watchers.push(watcher);
    } catch (error) {
      this.sayOnce(`watch:${dir}`, `plugins: cannot watch ${dir}: ${errorMessage(error)}`);
    }
  }

  private async pass(): Promise<void> {
    let deferred = false;
    for (const target of this.opts.targets()) {
      if (this.stopped || this.opts.closed?.()) return;
      try {
        if ((await this.account(target)) === 'deferred') deferred = true;
      } catch (error) {
        this.sayOnce(`${target.id}/pass/${gist(errorMessage(error))}`, `plugins: ${target.id} could not be reconciled: ${errorMessage(error)}`);
      }
    }
    if (deferred && !this.retry && !this.stopped) {
      this.retry = setTimeout(() => {
        this.retry = null;
        void this.run();
      }, this.opts.retryMs ?? RETRY_MS);
      this.retry.unref();
    }
  }

  /** Keeps what a person has to do for the account, and says whether it changed */
  private setManual(dir: string, ids: string[]): boolean {
    const next = [...new Set(ids)].sort();
    const before = this.manual.get(dir) ?? [];
    if (next.length === 0) this.manual.delete(dir);
    else this.manual.set(dir, next);
    return next.join('\n') !== before.join('\n');
  }

  private async account(target: PluginTarget): Promise<'noop' | 'done' | 'deferred'> {
    const def = readPluginState(this.opts.defaultDir);
    const acc = readPluginState(target.dir);
    const record = await this.readRecord(target.dir);
    // A plugin the person removed since is no longer Claudio's to remove
    const managed = new Set([...record].filter((id) => acc.installed.has(id)));
    const versionsOf = (id: string, state: PluginState): string => {
      const plugin = def.installed.get(id);
      const match = plugin ? matchOf(id, plugin, state) : null;
      return `${plugin?.version}/${match?.[1].version}`;
    };
    const settled = new Set([...def.installed.keys()].filter((id) => this.tried.get(`${target.id}/${id}`) === versionsOf(id, acc)));
    const plan = planPlugins(def, acc, managed, settled);
    for (const id of plan.unreachable) this.sayOnce(`${target.id}/unreachable/${id}`, `plugins: ${target.id} lacks ${id}, and the default's record gives no source for its marketplace the CLI could add again`);
    const steps = plan.steps;
    if (this.setManual(target.dir, plan.stuck)) this.opts.changed?.();
    if (steps.length === 0) {
      if (managed.size !== record.size) await this.writeRecord(target.dir, managed);
      return 'noop';
    }
    if (!this.opts.idle(target.id)) {
      this.sayOnce(`${target.id}/deferred`, `plugins: ${target.id} has a live chat; its plugins (${steps.length} step${steps.length === 1 ? '' : 's'}) wait until it is idle`);
      return 'deferred';
    }
    this.said.delete(`${target.id}/deferred`);
    const failedMarkets = new Set<string>();
    const updated: string[] = [];
    const notOffered: string[] = [];
    let directory: Map<string, string> | null = null;
    for (const step of steps) {
      if (this.stopped || this.opts.closed?.()) break;
      const market = step.kind === 'marketplace-add' || step.kind === 'marketplace-update' ? step.marketplace : marketplaceOf(step.id);
      // Without its marketplace, a plugin's install can only fail the same way
      if (failedMarkets.has(market) && (step.kind === 'install' || step.kind === 'install-directory' || step.kind === 'update')) continue;
      let run: PluginStep = step;
      if (step.kind === 'install-directory') {
        // The account names the directory's entries on its own: its id for the default's plugin is the one its listing gives the same repository
        if (directory === null) {
          const listed = await this.execArgs(target, AVAILABLE_ARGS);
          if (!listed.ok) {
            this.sayOnce(`${target.id}/list/${gist(listed.output)}`, `plugins: ${target.id}: \`claude ${AVAILABLE_ARGS.join(' ')}\` failed (${listed.output}); it is tried again at the next pass`);
            failedMarkets.add(DIRECTORY_MARKETPLACE);
            continue;
          }
          directory = directoryIds(listed.output);
        }
        const own = directory.get(step.key);
        if (own === undefined) {
          notOffered.push(step.id);
          this.sayOnce(`${target.id}/not-offered/${step.id}`, `plugins: ${target.id} lacks ${step.id}, and the CLI's plugin directory on this account offers nothing from ${step.key}`);
          continue;
        }
        run = { kind: 'install', id: own };
      }
      const result = await this.exec(target, run);
      if (!result.ok) {
        if (step.kind === 'marketplace-add') failedMarkets.add(market);
        this.sayOnce(`${target.id}/${run.kind}/${'id' in run ? run.id : run.marketplace}/${gist(result.output)}`, `plugins: ${target.id}: \`claude ${argsOf(run).join(' ')}\` failed (${result.output}); it is tried again at the next pass`);
        continue;
      }
      if (run.kind === 'install') managed.add(run.id);
      else if (run.kind === 'uninstall') managed.delete(run.id);
      else if (run.kind === 'update') updated.push(run.id);
    }
    // Keyed by what the account runs now: an update that left the plugin behind the default's (the
    // marketplace has nothing newer), or a directory plugin the account's directory does not offer, is
    // not asked for again until a version moves; a person has to act on it
    const after = readPluginState(target.dir);
    const left = [...notOffered];
    for (const id of updated) {
      const of = [...def.installed].find(([defId, plugin]) => matchOf(defId, plugin, after)?.[0] === id);
      if (!of) continue;
      this.tried.set(`${target.id}/${of[0]}`, versionsOf(of[0], after));
      const match = matchOf(of[0], of[1], after);
      if (match && compareInstalls(of[1], match[1]) === 'behind') left.push(of[0]);
    }
    for (const id of notOffered) this.tried.set(`${target.id}/${id}`, versionsOf(id, after));
    this.setManual(target.dir, [...plan.stuck, ...left]);
    await this.writeRecord(target.dir, managed);
    this.opts.changed?.();
    return 'done';
  }

  private exec(target: PluginTarget, step: PluginStep): Promise<{ ok: boolean; output: string }> {
    return this.execArgs(target, argsOf(step)).then((r) => (r.ok ? { ok: true, output: '' } : r));
  }

  private execArgs(target: PluginTarget, args: string[]): Promise<{ ok: boolean; output: string }> {
    const env = withoutServerEnv(this.opts.env ?? process.env);
    // Plugins are configuration: no credential of any account is needed or passed
    for (const name of ACCOUNT_VARS) delete env[name];
    env.CLAUDE_CONFIG_DIR = target.dir;
    return new Promise((resolve) => {
      const child = execFile(this.opts.claude(), args, { env, timeout: this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, maxBuffer: 32 << 20 }, (error, stdout, stderr) => {
        this.active.delete(child);
        resolve(error ? { ok: false, output: gist(`${stderr}\n${stdout}`) || gist(error.message) } : { ok: true, output: stdout });
      });
      // Closed input: a command that asks for confirmation ends instead of waiting for its timeout
      child.stdin?.end();
      this.active.add(child);
      this.opts.onSpawn?.(child);
    });
  }

  private async readRecord(dir: string): Promise<Set<string>> {
    try {
      const doc: unknown = JSON.parse(await readFile(join(dir, PLUGINS_RECORD), 'utf8'));
      return new Set(isRecord(doc) && Array.isArray(doc.installed) ? doc.installed.filter((x): x is string => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  }

  private async writeRecord(dir: string, managed: ReadonlySet<string>): Promise<void> {
    const file = join(dir, PLUGINS_RECORD);
    if (managed.size === 0 && !existsSync(file)) return;
    await writeAtomic(file, `${JSON.stringify({ installed: [...managed].sort() }, null, 2)}\n`);
  }

  private sayOnce(key: string, line: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    this.opts.log(line);
  }
}
