import { existsSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { CREDENTIALS_FILE } from '@claudio/accounts';
import { errorMessage } from '@claudio/shared';
import { applyProfile, REMOVED, shouldPublish, type ApplyOptions, type ApplyReport, type ProfileLedger } from './profile-apply.ts';
import { collectProfile } from './profile-collect.ts';
import { effectiveOp, holdsPath, itemOn, valueHash } from './profile-items.ts';
import type { MeshProfile, MeshProfileItem, MeshProfileWrite, MeshProfileWriteResult } from './protocol.ts';

/*
 * The default account's files, watched (plan §7.6, "Rules that keep it sane"): a change made in a
 * terminal `claude` outside Claudio becomes an operation of the person's profile, and a profile
 * received from another device is applied here. The ledger is what keeps the two from feeding each
 * other: it holds, per item, the value this device last knew it held (what it applied and read back,
 * or what it saw and sent), and only a value that moved away from it is a change. The daemon drops a
 * write equal to its scope's winner as a second guard.
 */

/** What the watcher needs of the mesh: `MeshService` has these */
export interface ProfileMesh {
  profile(): Promise<MeshProfile>;
  writeProfile(writes: MeshProfileWrite[]): Promise<MeshProfileWriteResult>;
}

export interface ProfileWatcherOptions extends ApplyOptions {
  mesh: ProfileMesh;
  ledger: ProfileLedger;
  /** How long the files stay quiet before a pass; default 1 s */
  debounceMs?: number;
  /**
   * Other files whose change is a change of the profile, by absolute path: Claudio's own documents,
   * which their stores write in the data directory
   */
  alsoWatch?: readonly string[];
  /** Told after a pass sent something to the daemon */
  published?: (report: PublishReport) => void;
  log?: (line: string) => void;
}

export interface PublishReport {
  writes: MeshProfileWrite[];
  result: MeshProfileWriteResult | null;
}

/** The files and directories of the default account a terminal `claude` may change */
const WATCHED_FILES = new Set(['settings.json', 'CLAUDE.md', 'keybindings.json', CREDENTIALS_FILE]);
const WATCHED_DIRS = ['rules', 'agents', 'commands', 'output-styles', 'skills', 'plugins'];

export class ProfileWatcher {
  private watchers: FSWatcher[] = [];
  private timer: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private readonly said = new Set<string>();

  constructor(private readonly opts: ProfileWatcherOptions) {}

  /** Watches the default account's files and sends what changed while nobody watched */
  start(): void {
    const dir = this.opts.configDir;
    this.watchDir(dir, (name) => WATCHED_FILES.has(name) || WATCHED_DIRS.includes(name));
    for (const sub of WATCHED_DIRS) this.watchDir(join(dir, sub), () => true, true);
    // The state file holds the user MCP servers; it lives in $HOME without CLAUDE_CONFIG_DIR
    const state = this.opts.stateFile;
    if (dirname(state) !== dir) this.watchDir(dirname(state), (name) => name === basename(state));
    const others = new Map<string, Set<string>>();
    for (const file of this.opts.alsoWatch ?? []) {
      const names = others.get(dirname(file)) ?? new Set<string>();
      names.add(basename(file));
      others.set(dirname(file), names);
    }
    for (const [at, names] of others) this.watchDir(at, (name) => names.has(name));
    this.nudge();
  }

  close(): void {
    this.stopped = true;
    for (const w of this.watchers) w.close();
    this.watchers = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A file may have changed: a pass runs once the files have been quiet for the debounce */
  nudge(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.publish().catch((error: unknown) => this.sayOnce(`publish:${errorMessage(error)}`, `profile: sending local changes failed: ${errorMessage(error)}`));
    }, this.opts.debounceMs ?? 1_000);
    this.timer.unref();
  }

  /** One pass now: the items that moved away from the ledger, sent to the daemon */
  publish(): Promise<PublishReport> {
    return this.serial(() => this.publishNow());
  }

  /** Reads the profile and applies it (on `profile.changed`, after enrolment); what the CLI normalised goes back with origin `applied` */
  apply(): Promise<ApplyReport> {
    return this.serial(async () => {
      const profile = await this.opts.mesh.profile();
      const report = await applyProfile(profile, this.opts);
      if (report.echoes.length) {
        await this.opts.mesh.writeProfile(report.echoes.map((e) => ({ item: e.item, value: e.value, scope: e.scope, base: e.base, origin: 'applied' })));
      }
      return report;
    });
  }

  /** Resolves once the pass under way (if any) has ended, for a shutdown that waits on it */
  idle(): Promise<void> {
    return this.queue.then(
      () => undefined,
      () => undefined,
    );
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(run);
    this.queue = next;
    return next;
  }

  private async publishNow(): Promise<PublishReport> {
    const profile = await this.opts.mesh.profile();
    const { values } = collectProfile(this.opts);
    const ledger = this.opts.ledger;
    const byItem = new Map<string, MeshProfileItem>(profile.items.map((i) => [i.item, i]));
    const device = this.opts.deviceId ?? null;
    const writes: MeshProfileWrite[] = [];
    for (const [item, value] of values) {
      if (!itemOn(profile.switches, item)) continue;
      const hash = valueHash(item, value);
      const known = ledger.get(item);
      if (known === hash) continue;
      ledger.set(item, hash);
      const p = byItem.get(item);
      const there = p && p.value !== null && p.value !== undefined ? p.value : undefined;
      if (there !== undefined) {
        if (!shouldPublish(item, value, there)) continue;
        // Never seen by a ledger that would remember it: this is a start-up, and the profile wins
        // over what was here (applying it brings this device in line)
        if (known === undefined && !ledger.persisted) continue;
      }
      const scope = p?.shared && !p.shared.removed && holdsPath(item, value) ? 'device' : 'shared';
      writes.push({ item, value, scope, base: p ? effectiveOp(p, device) : null, origin: 'terminal' });
    }
    for (const [item, hash] of ledger.entries()) {
      if (hash === REMOVED || values.has(item) || !itemOn(profile.switches, item)) continue;
      ledger.set(item, REMOVED);
      const p = byItem.get(item);
      if (!p || p.value === null || p.value === undefined) continue;
      writes.push({ item, remove: true, scope: 'shared', base: effectiveOp(p, device), origin: 'terminal' });
    }
    const result = writes.length ? await this.opts.mesh.writeProfile(writes) : null;
    for (const r of result?.refused ?? []) this.sayOnce(`refused:${r.item}:${r.reason}`, `profile: the daemon refused ${r.item} (${r.reason})`);
    await ledger.save();
    const report = { writes, result };
    if (result?.written.length) this.opts.published?.(report);
    return report;
  }

  private watchDir(dir: string, wanted: (name: string) => boolean, recursive = false): void {
    if (!existsSync(dir)) return;
    try {
      const watcher = watch(dir, { recursive }, (_event, name) => {
        if (recursive || (name && wanted(String(name)))) this.nudge();
      });
      // A directory removed under the watcher is the CLI's business
      watcher.on('error', () => undefined);
      this.watchers.push(watcher);
    } catch (error) {
      this.sayOnce(`watch:${dir}`, `profile: cannot watch ${dir}: ${errorMessage(error)}`);
    }
  }

  private sayOnce(key: string, line: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    this.opts.log?.(line);
  }
}
