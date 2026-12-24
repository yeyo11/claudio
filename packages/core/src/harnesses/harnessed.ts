import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  errorMessage,
  isRecord,
  type HarnessConflict,
  type HarnessDecision,
  type HarnessDeclinedItem,
  type HarnessDetail,
  type HarnessExecutableItem,
  type HarnessMode,
  type HarnessOutcome,
  type HarnessParam,
  type HarnessPart,
  type HarnessPermissions,
  type HarnessResolution,
  type HarnessSummary,
  type HarnessVersion,
  type ProjectHarnesses,
} from '@claudio/shared';
import type * as H from '@yeyo11/harnessed';
import { HarnessEngineRefusal, type EngineFileChange, type EngineLibrary, type EnginePlan, type EngineRequest, type HarnessEngine } from './engine.ts';

/**
 * The adapter from `@yeyo11/harnessed` to Claudio's port (`engine.ts`). The package is imported on
 * first use, not at start: Core starts and serves everything else even if the engine fails to load.
 *
 * Until it is published on npm it is a git dependency pinned to a commit whose `prepare` builds
 * `dist/` on install (allowed in `pnpm-workspace.yaml`); then it becomes `@yeyo11/harnessed` from
 * the registry, pinned to an exact version.
 */
export const ENGINE_PACKAGE = '@yeyo11/harnessed';

export type HarnessedModule = typeof import('@yeyo11/harnessed');

type HPlan = H.OperationPlan;
type HFileState = H.FileState;
type HFileChange = H.FileChange;
type HExecutableItem = H.ExecutableItem;
type HVersionInfo = H.VersionInfo;
type HIndexHarness = H.IndexHarness;
type HManifest = H.HarnessManifest;
type HProvider = H.HarnessProvider;
type HLibraryOptions = H.LibraryOptions;
type HApplicationStatus = H.ApplicationStatus;
type HLockfile = H.Lockfile;
type HResolution = H.Resolution;
type HNormal = H.NormalResolution;
type HExec = H.Exec;

export function importHarnessed(): Promise<HarnessedModule> {
  return import('@yeyo11/harnessed');
}

// ---------- mapping ----------

const text = (bytes: Uint8Array | undefined): string | null => (bytes ? Buffer.from(bytes).toString('utf8') : null);
const json = (value: unknown): string => JSON.stringify(value, null, 2) ?? 'null';
const normal = (answer: HNormal): HarnessDecision['chosen'] => (typeof answer === 'string' ? answer : 'content');

function resolutionMap(list: readonly HarnessResolution[]): Map<string, HResolution> {
  return new Map(list.map((r) => [r.claim, r.answer === 'content' ? { content: r.content ?? '' } : r.answer]));
}

function item(raw: HExecutableItem): HarnessExecutableItem {
  return { id: raw.id, kind: raw.kind, harness: raw.harness, content: raw.content, hash: raw.hash, why: raw.why ?? null, needsConsent: raw.needsConsent };
}

function declinedItem(raw: H.DeclinedItem): HarnessDeclinedItem {
  return { id: raw.id, kind: raw.kind, harness: raw.harness, content: raw.content, hash: raw.hash, why: raw.why ?? null, reason: raw.reason, because: raw.because ?? null };
}

function toPlan(raw: HPlan): EnginePlan {
  const stopOf = (step: HPlan['steps'][number]): string | null =>
    raw.stops.find((s) => s.harness === step.harness && s.part === step.part && s.target === step.target)?.stop.detail ?? null;
  const changes: EngineFileChange[] = (raw.ok ? raw.writes : raw.preview).map((c) => ({ path: c.path, ...(c.before ? { before: c.before } : {}), ...(c.after ? { after: c.after } : {}) }));
  return {
    op: raw.op,
    subject: raw.subject,
    slug: raw.slug,
    ok: raw.ok,
    planHash: raw.planHash,
    steps: raw.steps.map((s) => ({ action: s.action, harness: s.harness, part: s.part, target: s.target, from: s.from ?? null, to: s.to ?? null, stop: stopOf(s), warnings: s.warnings })),
    items: raw.items.map(item),
    declined: raw.declined.map(declinedItem),
    decisions: raw.decisions.map((d) => ({ harness: d.harness, claim: d.claim, mode: d.mode, path: d.path, detail: d.detail, options: d.options.map(normal), chosen: normal(d.chosen), defaulted: d.defaulted })),
    conflicts: raw.conflicts.map((c) => ({
      harness: c.harness,
      claim: c.claim,
      mode: c.mode,
      path: c.path,
      kind: c.kind,
      detail: c.detail,
      options: c.options,
      merged: c.merged ?? null,
      values: c.values ? { base: json(c.values.base), current: json(c.values.current), next: json(c.values.next) } : null,
    })),
    outcomes: raw.outcomes.map((o) => ({ harness: o.harness, claim: o.claim, mode: o.mode, path: o.path, kind: o.kind, detail: o.detail, attention: o.attention })),
    scripts: raw.scripts.map((s) => ({ id: s.id, harness: s.harness, command: s.command, cwd: s.cwd, hash: s.hash })),
    warnings: raw.warnings,
    changes,
  };
}

function version(info: HVersionInfo): HarnessVersion {
  return {
    version: info.version,
    commit: info.commit,
    tree: info.tree,
    publishedAt: info.publishedAt,
    offeredAt: info.offeredAt,
    state: info.state,
    revocation: info.revocation ? { reason: info.revocation.reason, advisory: info.revocation.advisory ?? null } : null,
    measured: info.entry.evalReport !== undefined,
  };
}

const compareVersions = (a: string, b: string): number => {
  const pa = a.split(/[.-]/).map((n) => Number.parseInt(n, 10));
  const pb = b.split(/[.-]/).map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return a.length - b.length;
};

/**
 * The version a person is shown before any is offered: the newest still waiting. The wait delays
 * applying a new version, not reading about it, and naming it is how the engine lets it be reached.
 * Undefined when one is offered (the engine picks it) or none waits (the engine words why).
 */
function waitingOnly(infos: HVersionInfo[]): string | undefined {
  if (infos.some((v) => v.state === 'offered')) return undefined;
  return infos.filter((v) => v.state === 'waiting').map((v) => v.version).sort((a, b) => compareVersions(b, a))[0];
}

function summary(entry: HIndexHarness, infos: HVersionInfo[], url: string, namespace: string): HarnessSummary {
  const versions = infos.map(version).sort((a, b) => compareVersions(b.version, a.version));
  const latest = versions.find((v) => v.state === 'offered') ?? null;
  return {
    id: entry.id,
    namespace,
    name: entry.id.slice(entry.id.indexOf('/') + 1),
    libraryUrl: url,
    summary: entry.summary,
    stacks: entry.stacks,
    maintainers: entry.maintainers,
    latest: latest?.version ?? null,
    measured: latest?.measured ?? false,
    versions,
  };
}

function permissions(raw: unknown): HarnessPermissions {
  const r = isRecord(raw) ? raw : {};
  const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
  const strings = (value: unknown): string[] => list<unknown>(value).filter((v): v is string => typeof v === 'string');
  const create = isRecord(r.create) ? r.create : null;
  return {
    hooks: list<Record<string, unknown>>(r.hooks).filter(isRecord).map((h) => ({ event: h.event as HarnessPermissions['hooks'][number]['event'], script: String(h.script), why: String(h.why ?? '') })),
    scripts: list<Record<string, unknown>>(r.scripts).filter(isRecord).map((s) => ({ id: String(s.id), command: strings(s.command), when: s.when as 'apply' | 'update' | 'remove', why: typeof s.why === 'string' ? s.why : null })),
    create: create ? { command: strings(create.command), network: create.network === true, why: typeof create.why === 'string' ? create.why : null } : null,
    dependencies: isRecord(r.dependencies) ? Object.fromEntries(Object.entries(r.dependencies).map(([k, v]) => [k, strings(v)])) : {},
    ci: list<Record<string, unknown>>(r.ci).filter(isRecord).map((c) => ({
      file: String(c.file),
      permissions: isRecord(c.permissions) ? Object.fromEntries(Object.entries(c.permissions).map(([k, v]) => [k, String(v)])) : {},
      secrets: strings(c.secrets),
      actions: strings(c.actions),
    })),
    packageScripts: strings(r.packageScripts),
    settings: strings(r.settings),
    allow: strings(r.allow),
    network: strings(r.network),
  };
}

function params(raw: HManifest['params']): HarnessParam[] {
  return Object.entries(raw ?? {}).map(([name, spec]) => ({
    name,
    type: spec.type === 'string' && spec.enum ? 'enum' : spec.type,
    description: spec.description,
    default: spec.default,
    values: spec.type === 'string' ? (spec.enum ?? []) : [],
  }));
}

const parse = (bytes: Uint8Array | undefined): unknown => {
  const t = text(bytes);
  if (t === null) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
};

/** What git has for `path` at `HEAD` in `dir`, for comparing what a script left */
function headState(dir: string, path: string): HFileState | undefined {
  try {
    const listed = execFileSync('git', ['-C', dir, 'ls-tree', '-z', 'HEAD', '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (listed === '') return undefined;
    const content = execFileSync('git', ['-C', dir, '-c', 'core.hooksPath=/dev/null', 'cat-file', 'blob', `HEAD:${path}`], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    return { content: new Uint8Array(content), executable: listed.startsWith('100755') };
  } catch {
    return undefined;
  }
}

function diskState(dir: string, path: string): HFileState | undefined {
  const file = join(dir, path);
  if (!existsSync(file)) return undefined;
  const stat = statSync(file);
  if (!stat.isFile()) return undefined;
  return { content: new Uint8Array(readFileSync(file)), executable: (stat.mode & 0o111) !== 0 };
}

const sameState = (a: HFileState | undefined, b: HFileState | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.executable === b.executable && Buffer.from(a.content).equals(Buffer.from(b.content));

export interface HarnessedEngineOptions {
  /** `<data>/harnessed/cache`: fetched libraries and rendered bases, content-addressed and disposable */
  cacheDir: string;
  /** How long one script of a plan may run */
  scriptTimeoutMs?: number;
  warn?: (text: string) => void;
}

/** Claudio's port over the real engine */
export function harnessedEngine(mod: HarnessedModule, options: HarnessedEngineOptions): HarnessEngine {
  const libraryOptions: HLibraryOptions = { cacheDir: options.cacheDir, mode: 'online', ...(options.warn ? { warn: options.warn } : {}) };
  // Reading a waiting version applies nothing, so the engine's "using it because you named it" stays out of the log
  const { warn: _said, ...readingOptions } = libraryOptions;
  const provider = (libraries: readonly EngineLibrary[]): HProvider => mod.librariesProvider(libraries.map((l) => ({ ...l })), libraryOptions);
  const exec: HExec = (request) => mod.spawnExec({ ...request, timeoutMs: Math.min(request.timeoutMs, options.scriptTimeoutMs ?? request.timeoutMs) });

  /** The engine's refusals, worded for a person, as the port's */
  const refusal = (err: unknown): unknown => {
    if (err instanceof HarnessEngineRefusal) return err;
    if (err instanceof mod.ConsentError) return new HarnessEngineRefusal('consent-missing', err.message, err.refused.map((i) => i.id));
    if (err instanceof mod.OperationError) return new HarnessEngineRefusal('refused', err.message);
    return err;
  };
  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      throw refusal(err);
    }
  };

  /**
   * What the consented scripts changed beyond the plan, as `runOperation` checks it in a worktree
   * of its own: a write the engine never makes stops the commit, any other executable content is
   * named for the person to review on the branch. With `--here` the engine skips it, and Claudio
   * always writes with `--here` into a worktree it made, so the check is made here.
   */
  const scriptChanges = (dir: string, plan: HPlan): string[] => {
    if (!existsSync(join(dir, '.git'))) return [];
    const status = execFileSync('git', ['-C', dir, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], { encoding: 'utf8' });
    const planned = new Map(plan.writes.map((change) => [change.path, change.after]));
    const changes: HFileChange[] = [];
    for (const record of status.split('\0')) {
      if (record.length < 4) continue;
      const path = record.slice(3);
      const after = diskState(dir, path);
      const expected = planned.has(path) ? planned.get(path) : headState(dir, path);
      if (sameState(after, expected)) continue;
      changes.push({ path, ...(expected ? { before: expected } : {}), ...(after ? { after } : {}) });
    }
    const forbidden = mod.forbiddenWrites(changes);
    if (forbidden.length > 0) throw new HarnessEngineRefusal('refused', `A script wrote what the engine never writes, so nothing was committed: ${forbidden.join(', ')}`);
    return mod.collectItems({ changes }).map((i) => i.id);
  };

  const libraryOf = async (libraries: readonly EngineLibrary[], id: string): Promise<H.LibraryProvider | null> => {
    const namespace = id.slice(0, id.indexOf('/'));
    const settings = libraries.find((l) => l.namespace === namespace);
    return settings ? mod.openLibrary({ ...settings }, readingOptions) : null;
  };

  return {
    async inspectLibrary(url) {
      const { index } = await guarded(() => mod.inspectLibrary(url, { cacheDir: options.cacheDir }));
      return { namespace: index.library.namespace, name: index.library.name };
    },

    async catalog(libraries) {
      const harnesses: HarnessSummary[] = [];
      const states: { url: string; namespace: string; commit: string | null; error: string | null }[] = [];
      for (const settings of libraries) {
        try {
          const library = mod.openLibrary({ ...settings }, libraryOptions);
          const index = await library.index();
          for (const entry of index.harnesses) harnesses.push(summary(entry, await library.versionInfos(entry.id), settings.url, settings.namespace));
          states.push({ url: settings.url, namespace: settings.namespace, commit: null, error: null });
        } catch (err) {
          states.push({ url: settings.url, namespace: settings.namespace, commit: null, error: errorMessage(err) });
        }
      }
      return { harnesses: harnesses.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), libraries: states };
    },

    async detail(libraries, id, wanted) {
      const library = await libraryOf(libraries, id);
      if (!library) return null;
      const index = await guarded(() => library.index());
      const entry = index.harnesses.find((h) => h.id === id);
      if (!entry) return null;
      const infos = await library.versionInfos(id);
      if (wanted !== undefined && !infos.some((v) => v.version === wanted)) return null;
      const loaded = await guarded(() => library.resolve(id, wanted ?? waitingOnly(infos)));
      const { manifest, source } = loaded;
      const base = summary(entry, infos, library.settings.url, library.settings.namespace);
      const report = parse(source.get('evals/report.json')?.bytes);
      const checks: HarnessDetail['checks'] = [];
      for (const part of ['root', 'package'] as const) {
        for (const [name, command] of Object.entries(manifest.checks?.[part] ?? {})) if (typeof command === 'string') checks.push({ part, name, command });
      }
      return {
        ...base,
        version: manifest.version,
        description: manifest.description ?? '',
        scope: manifest.scope,
        params: params(manifest.params),
        permissions: permissions(parse(source.get('permissions.json')?.bytes)),
        checks,
        starter: manifest.create ? { command: manifest.create.command, network: manifest.create.network } : null,
        readme: text(source.get('README.md')?.bytes),
        evalReport: isRecord(report) ? report : null,
        command: `npx @yeyo11/harnessed apply ${manifest.id}@${manifest.version}`,
      };
    },

    async overview(dir, libraries) {
      const errors: string[] = [];
      const reader = mod.fsReader(dir);
      const workspace = mod.detectWorkspace(reader);
      let lock: HLockfile | null = null;
      const lockFile = join(dir, mod.LOCK_FILE);
      if (existsSync(lockFile)) {
        try {
          lock = mod.parseLock(await readFile(lockFile, 'utf8'));
        } catch (err) {
          errors.push(errorMessage(err));
        }
      }
      const libs = provider(libraries);
      let applications: HApplicationStatus[] = [];
      if (lock) {
        try {
          applications = (await mod.status({ dir, provider: libs, fetch: true })).applications;
        } catch (err) {
          errors.push(errorMessage(err));
          try {
            applications = (await mod.status({ dir })).applications;
          } catch (inner) {
            errors.push(errorMessage(inner));
          }
        }
      }
      // Recommendations read each harness's newest offered manifest, or the newest waiting one when none is offered:
      // its scope and files say which parts apply and what they would meet
      const detectable: HManifest[] = [];
      for (const settings of libraries) {
        try {
          const library = mod.openLibrary({ ...settings }, readingOptions);
          for (const entry of (await library.index()).harnesses) {
            try {
              detectable.push((await library.resolve(entry.id, waitingOnly(await library.versionInfos(entry.id)))).manifest);
            } catch {
              /* every version revoked: nothing to recommend */
            }
          }
        } catch (err) {
          errors.push(`${settings.url}: ${errorMessage(err)}`);
        }
      }
      const detections = mod.detectStacks(reader, workspace, detectable);
      const lockOf = (app: HApplicationStatus) => lock?.applications.find((a) => a.harness === app.harness && a.part === app.part && a.target === app.target);
      const sourceOf = (app: HApplicationStatus) => lockOf(app)?.source;
      const out: Omit<ProjectHarnesses, 'projectId' | 'git'> = {
        lock: lock !== null,
        packageManager: workspace.packageManager ?? null,
        applications: applications.map((app) => {
          const drift = app.executableDrift.length > 0 || app.claims.some((c) => c.state === 'edited' || c.state === 'deleted' || c.state === 'markers-broken');
          const source = sourceOf(app);
          return {
            harness: app.harness,
            version: app.version,
            part: app.part,
            target: app.target,
            libraryUrl: source?.library ?? '',
            commit: source?.commit ?? '',
            state: app.revoked ? 'revoked' : drift ? 'drift' : app.updateAvailable ? 'update-available' : 'up-to-date',
            latest: app.latest ?? null,
            updateAvailable: app.updateAvailable,
            revoked: app.revoked ? { reason: app.revoked.reason, advisory: app.revoked.advisory ?? null } : null,
            claims: app.claims,
            executableDrift: app.executableDrift.map((c) => c.claim),
            declined: (lockOf(app)?.declined ?? []).map((d) => ({ id: d.id, onlyFor: d.onlyFor ?? null })),
            warnings: app.warnings,
          };
        }),
        targets: detections.map((d) => ({
          target: d.target.path,
          name: d.target.name,
          parts: d.target.parts,
          workspaces: d.target.workspaces,
          facts: d.facts,
          recommendations: d.recommendations.map((r) => ({ harness: r.harness, parts: r.parts, evidence: r.evidence, existing: r.existing.map((e) => ({ path: e.path, part: e.part, reason: e.reason, mode: e.mode ?? null })) })),
        })),
        errors,
      };
      return out;
    },

    async plan({ dir, libraries, request, resolutions, declined }) {
      return toPlan(await guarded(() => mod.planOperation(request, { dir, provider: provider(libraries), resolutions: resolutionMap(resolutions), declined: new Set(declined) })));
    },

    async write({ dir, libraries, request, resolutions, declined, planHash, accepted }) {
      // Planned with the declined ids from the start, so the plan `confirm` sees is the one the person saw, hash and all
      const leave = new Set(declined);
      const result = await guarded(() =>
        mod.runOperation(request, {
          cwd: dir,
          here: true,
          provider: provider(libraries),
          resolutions: resolutionMap(resolutions),
          declined: leave,
          exec,
          confirm: async (plan) => {
            if (plan.planHash !== planHash) throw new HarnessEngineRefusal('plan-changed', 'The plan changed since it was shown: review it again');
            return { planHash, accepted, declined: leave };
          },
        }),
      );
      const scripts = result.scripts.map((s) => ({
        id: s.id,
        harness: s.harness,
        command: s.command,
        code: s.result.code,
        timedOut: s.result.timedOut,
        output: `${s.result.stdout}${s.result.stderr}`.split('\n').slice(-40).join('\n'),
      }));
      const unreviewed = result.written && scripts.length > 0 ? scriptChanges(dir, result.plan) : [];
      const reason = result.written ? null : result.reason === 'nothing-to-do' ? 'nothing-to-do' : 'not-ok';
      return { written: result.written, reason, plan: toPlan(result.plan), scripts, unreviewed, message: mod.commitMessage(result.plan, unreviewed) };
    },

    async starterItem({ libraries, harness, version: wanted, dir, params: answers }) {
      let resolved = wanted ?? '';
      const result = await guarded(() =>
        mod.createProject({
          dir,
          harness,
          ...(wanted ? { version: wanted } : {}),
          ...(answers ? { params: answers } : {}),
          provider: provider(libraries),
          exec,
          confirmCreate: async () => false,
        }),
      );
      if (!resolved) resolved = (await provider(libraries).resolve(harness)).manifest.version;
      return { create: item(result.item), version: resolved };
    },

    async createStarter({ libraries, harness, version: wanted, dir, params: answers, accepted }) {
      const libs = provider(libraries);
      const resolved = wanted ?? (await guarded(() => libs.resolve(harness))).manifest.version;
      const result = await guarded(() =>
        mod.createProject({
          dir,
          harness,
          version: resolved,
          ...(answers ? { params: answers } : {}),
          provider: libs,
          exec,
          consent: { accepted },
          // The apply over what `create` made is shown to the person before it is written
          confirm: async () => false,
        }),
      );
      const apply = result.apply;
      return { create: item(result.item), version: resolved, plan: apply && apply.reason !== 'nothing-to-do' ? toPlan(apply.plan) : null };
    },
  };
}

/** The real engine, imported on first use */
export async function loadHarnessedEngine(options: HarnessedEngineOptions): Promise<HarnessEngine> {
  return harnessedEngine(await importHarnessed(), options);
}
