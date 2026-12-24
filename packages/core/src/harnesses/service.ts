import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  errorMessage,
  type HarnessCatalog,
  type HarnessDeclinedItem,
  type HarnessDetail,
  type HarnessExecutableItem,
  type HarnessLibrary,
  type HarnessOperationResult,
  type HarnessPlan,
  type HarnessPlanFile,
  type HarnessResolution,
  type NewFromStarterResult,
  type ProjectHarnesses,
  type RepositoryHarnesses,
} from '@claudio/shared';
import { currentBranch, deleteBranch, headCommit, isGitRepo, topLevel } from '../git.ts';
import { HarnessConsentStore } from './consents.ts';
import { HarnessEngineRefusal, type EngineLibrary, type EngineOperationInput, type EnginePlan, type EngineRequest, type HarnessEngine } from './engine.ts';
import { HarnessError } from './errors.ts';
import { addLane, commitEverything, diffChange, diffStat, freeBranch, harnessGit, removeLane } from './git.ts';
import { HarnessLibraryStore } from './libraries.ts';
import { acceptedMap, executeRequest, harnessId, planRequest, starterRequest } from './requests.ts';

/** How long a plan the person is looking at can still be executed */
export const PLAN_TTL_MS = 60 * 60_000;
/** Plans held at once; past it the oldest is forgotten (its execute then asks for a new plan) */
const MAX_PENDING = 50;

export interface HarnessServiceOptions {
  dataDir: string;
  db: DatabaseSync;
  /** The project's directory; throws the project's own 404 when it is not imported */
  projectPath: (projectId: string) => string;
  /** Loads the engine; called once, on the first request that needs it */
  engine: () => Promise<HarnessEngine>;
  now?: () => Date;
}

interface PendingPlan {
  projectId: string;
  request: EngineRequest;
  resolutions: HarnessResolution[];
  /** The declined ids it was planned with, sorted */
  declined: string[];
  plan: EnginePlan;
  head: string;
  expiresAt: number;
}

interface PendingStarter {
  harness: string;
  version: string;
  params: Record<string, string | number | boolean> | undefined;
  plan: EnginePlan;
  create: HarnessExecutableItem;
  expiresAt: number;
}

const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The path an executable item is about, so a file row can say it holds one (`file:<path>`, `package-script:<file>#test`) */
const itemPath = (id: string): string => (id.slice(id.indexOf(':') + 1).split('#')[0] ?? '');

/**
 * What the declined items took with them beyond what the engine names: items of the plan made
 * without any decline that the plan with them neither holds nor lists as left out. The engine says
 * which script only exists for a declined hook (`only-for`); a declined script also takes the hook
 * entry that runs it, and that the engine leaves unnamed. The entry names the script's path, so that
 * is how it is tied to it; with one declined item there is nothing else it can be for.
 */
export function leftOutWith(full: EnginePlan, plan: EnginePlan): HarnessDeclinedItem[] {
  const held = new Set([...plan.items.map((item) => item.id), ...plan.declined.map((item) => item.id)]);
  const asked = plan.declined.filter((item) => item.reason !== 'only-for');
  return full.items
    .filter((item) => !held.has(item.id))
    .map((item) => {
      const named = asked.find((d) => d.id.startsWith('file:') && item.content.includes(itemPath(d.id)));
      const because = named?.id ?? (asked.length === 1 ? (asked[0]?.id ?? null) : null);
      return { id: item.id, kind: item.kind, harness: item.harness, content: item.content, hash: item.hash, why: item.why, reason: 'with' as const, because };
    });
}

/**
 * Harnesses for Claudio's projects (docs/harnesses.md): the libraries setting, browsing, the
 * Harness tab's reading, and plan → consent → execute. The engine plans and writes; this service
 * decides where (a worktree of its own under `<data>/harness-lanes`), keeps the plan the person saw
 * so `execute` can refuse another, records the consent as rows, and makes the branch and its commit.
 */
export class HarnessService {
  readonly libraries: HarnessLibraryStore;
  readonly consents: HarnessConsentStore;
  private readonly lanes: string;
  private readonly scratch: string;
  private readonly now: () => Date;
  private loadEngine: () => Promise<HarnessEngine>;
  private loaded: Promise<HarnessEngine> | null = null;
  private readonly pending = new Map<string, PendingPlan>();
  private readonly starters = new Map<string, PendingStarter>();
  /** Projects (and new project paths) with an operation writing now: one at a time each */
  private readonly busy = new Set<string>();

  constructor(private readonly opts: HarnessServiceOptions) {
    this.libraries = new HarnessLibraryStore(opts.dataDir);
    this.consents = new HarnessConsentStore(opts.db);
    this.lanes = join(opts.dataDir, 'harness-lanes');
    this.scratch = join(opts.dataDir, 'harnessed', 'scratch');
    this.now = opts.now ?? (() => new Date());
    this.loadEngine = opts.engine;
  }

  /** Puts another engine behind the service (a test's, or an embedder's) */
  useEngine(engine: HarnessEngine | (() => Promise<HarnessEngine>)): void {
    this.loadEngine = typeof engine === 'function' ? engine : () => Promise.resolve(engine);
    this.loaded = null;
  }

  private async engine(): Promise<HarnessEngine> {
    this.loaded ??= this.loadEngine();
    try {
      return await this.loaded;
    } catch (err) {
      // A later request tries again: the package may be installed while the server runs
      this.loaded = null;
      throw new HarnessError('engine-unavailable', `The harness engine (@yeyo11/harnessed) could not be loaded: ${errorMessage(err)}`, { cause: err });
    }
  }

  /** The engine's own refusals keep their words and get a code; anything else is a fault */
  private async call<T>(work: (engine: HarnessEngine) => Promise<T>): Promise<T> {
    const engine = await this.engine();
    try {
      return await work(engine);
    } catch (err) {
      if (err instanceof HarnessError) throw err;
      if (err instanceof HarnessEngineRefusal) throw new HarnessError(err.reason, err.message);
      throw err;
    }
  }

  private async engineLibraries(): Promise<EngineLibrary[]> {
    return (await this.libraries.list()).map(({ url, namespace, waitDays }) => ({ url, namespace, waitDays }));
  }

  // ---------- libraries and browsing ----------

  listLibraries(): Promise<HarnessLibrary[]> {
    return this.libraries.list();
  }

  replaceLibraries(raw: unknown): Promise<HarnessLibrary[]> {
    return this.libraries.replace(raw, (url) =>
      this.call((engine) => engine.inspectLibrary(url)).catch((err: unknown) => {
        if (err instanceof HarnessError) throw err;
        throw new HarnessError('library-unreachable', `${url} could not be read as a harness library: ${errorMessage(err)}`);
      }),
    );
  }

  async catalog(filter: { stack?: string; q?: string } = {}): Promise<HarnessCatalog> {
    const catalog = await this.call(async (engine) => engine.catalog(await this.engineLibraries()));
    const stack = filter.stack?.trim().toLowerCase();
    const q = filter.q?.trim().toLowerCase();
    const harnesses = catalog.harnesses.filter(
      (h) => (!stack || h.stacks.some((s) => s.toLowerCase() === stack)) && (!q || [h.id, h.summary, ...h.stacks].some((field) => field.toLowerCase().includes(q))),
    );
    return { ...catalog, harnesses };
  }

  async detail(namespace: string, name: string, version?: string): Promise<HarnessDetail> {
    const id = harnessId(`${namespace}/${name}`, 'library and name');
    const found = await this.call(async (engine) => engine.detail(await this.engineLibraries(), id, version));
    if (!found) throw new HarnessError('not-found', `No configured library has the harness ${id}${version ? ` at ${version}` : ''}`);
    return found;
  }

  // ---------- a project ----------

  private repository(projectId: string): string {
    const path = this.opts.projectPath(projectId);
    if (!isGitRepo(path)) throw new HarnessError('not-git', 'Harnesses apply to a git repository, and this project is not one');
    return topLevel(path);
  }

  private head(repo: string): string {
    try {
      return headCommit(repo);
    } catch {
      throw new HarnessError('no-commit', 'The repository has no commit yet: harness branches start from one');
    }
  }

  async project(projectId: string): Promise<ProjectHarnesses> {
    const path = this.opts.projectPath(projectId);
    if (!isGitRepo(path)) return { projectId, git: false, lock: false, packageManager: null, applications: [], targets: [], errors: [] };
    const repo = topLevel(path);
    const read = await this.call(async (engine) => engine.overview(repo, await this.engineLibraries()));
    return { projectId, git: true, ...read };
  }

  /**
   * The same reading for a directory that is not a project yet (the wizard's import). It only asks
   * the engine what the files there say, so a directory that is missing, is a file or is no
   * repository answers `git: false` like a project that is not one: the wizard asks while the person
   * is still typing the path, and none of those is a fault.
   */
  async detectPath(raw: unknown): Promise<RepositoryHarnesses> {
    if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 4096) throw new HarnessError('invalid', 'path must be an absolute directory of at most 4096 characters');
    if (!isAbsolute(raw.trim())) throw new HarnessError('invalid', 'path must be absolute');
    const path = resolve(raw.trim());
    const empty: RepositoryHarnesses = { path, git: false, lock: false, packageManager: null, applications: [], targets: [], errors: [] };
    if (!isDirectory(path) || !isGitRepo(path)) return empty;
    const repo = topLevel(path);
    const read = await this.call(async (engine) => engine.overview(repo, await this.engineLibraries()));
    return { path, git: true, ...read };
  }

  private sweep(): void {
    const now = this.now().getTime();
    for (const [key, entry] of this.pending) if (entry.expiresAt <= now) this.pending.delete(key);
    for (const [key, entry] of this.starters) if (entry.expiresAt <= now) this.starters.delete(key);
    while (this.pending.size > MAX_PENDING) {
      const oldest = this.pending.keys().next().value;
      if (oldest === undefined) break;
      this.pending.delete(oldest);
    }
  }

  /** The contract's plan: the engine's, with each file's unified diff */
  private async present(projectId: string, plan: EnginePlan, base: { branch: string | null; commit: string }, expiresAt: number): Promise<HarnessPlan> {
    const byPath = new Map(plan.outcomes.map((o) => [o.path, o]));
    const executable = new Set(plan.items.map((item) => itemPath(item.id)));
    const files: HarnessPlanFile[] = [];
    for (const change of plan.changes) {
      const outcome = byPath.get(change.path);
      files.push({
        path: change.path,
        mode: outcome?.mode ?? null,
        harness: outcome?.harness ?? null,
        executable: executable.has(change.path) || change.after?.executable === true,
        ...(await diffChange(this.scratch, change)),
      });
    }
    return {
      projectId,
      op: plan.op,
      subject: plan.subject,
      base,
      branch: base.commit === '' ? '' : `harnessed/${plan.slug}-${base.commit.slice(0, 7)}`,
      ok: plan.ok,
      steps: plan.steps,
      files,
      items: plan.items,
      declined: plan.declined,
      decisions: plan.decisions,
      conflicts: plan.conflicts,
      outcomes: plan.outcomes,
      scripts: plan.scripts,
      warnings: plan.warnings,
      planHash: plan.planHash,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  /** Plans in a detached worktree of `HEAD`, so what is planned is what execute will start from, and the person's checkout is never read half-edited */
  async plan(projectId: string, raw: unknown): Promise<HarnessPlan> {
    const { request, resolutions, declined } = planRequest(raw);
    const repo = this.repository(projectId);
    const head = this.head(repo);
    const libraries = await this.engineLibraries();
    const engine = await this.engine();
    const lane = await addLane(repo, this.lanes, head);
    let plan: EnginePlan;
    try {
      const input: EngineOperationInput = { dir: lane, libraries, request, resolutions, declined };
      plan = await this.call(() => engine.plan(input));
      if (declined.length > 0) plan = { ...plan, declined: [...plan.declined, ...(await this.withDeclines(engine, input, plan))].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
    } finally {
      await removeLane(repo, lane);
    }
    this.sweep();
    const expiresAt = this.now().getTime() + PLAN_TTL_MS;
    this.pending.delete(`${projectId}\n${plan.planHash}`);
    this.pending.set(`${projectId}\n${plan.planHash}`, { projectId, request, resolutions, declined, plan, head, expiresAt });
    return this.present(projectId, plan, { branch: currentBranch(repo), commit: head }, expiresAt);
  }

  /** The same operation planned without any decline, read only for what the declines took with them */
  private async withDeclines(engine: HarnessEngine, input: EngineOperationInput, plan: EnginePlan): Promise<HarnessDeclinedItem[]> {
    try {
      return leftOutWith(await engine.plan({ ...input, declined: [] }), plan);
    } catch {
      // The plan with the declines stands on its own; this only adds words to what it leaves out
      return [];
    }
  }

  private refusedItems(items: readonly HarnessExecutableItem[], accepted: ReadonlyMap<string, string>): HarnessExecutableItem[] {
    return items.filter((item) => item.needsConsent && accepted.get(item.id) !== item.hash);
  }

  /**
   * Writes the plan the person saw, and only it: the same hash, the same `HEAD`, the same answers,
   * every executable item accepted at the hash shown. The consent is recorded first, whatever happens
   * next. The engine writes into a worktree on a new branch; the branch keeps the one commit.
   */
  async execute(projectId: string, raw: unknown, actor: string): Promise<HarnessOperationResult> {
    const body = executeRequest(raw);
    this.sweep();
    const key = `${projectId}\n${body.planHash}`;
    const pending = this.pending.get(key);
    if (!pending) throw new HarnessError('plan-unknown', 'This plan is no longer held (it expired, or the server restarted): review it again');
    if (body.resolutions !== undefined && canonical(body.resolutions) !== canonical(pending.resolutions)) {
      throw new HarnessError('plan-changed', 'These answers make another plan: review it again with them');
    }
    if (body.declined !== undefined && canonical(body.declined) !== canonical(pending.declined)) {
      throw new HarnessError('plan-changed', 'These declined items make another plan: review it again with them');
    }
    if (!pending.plan.ok) throw new HarnessError('refused', 'This plan cannot be written: answer its conflicts and review it again');
    if (this.busy.has(projectId)) throw new HarnessError('busy', 'Another harness operation is writing in this project; wait for it to end');
    const repo = this.repository(projectId);
    const head = this.head(repo);
    if (head !== pending.head) {
      this.pending.delete(key);
      throw new HarnessError('plan-changed', 'The repository moved since the plan was made: review it again');
    }
    const accepted = acceptedMap(body.consents);
    const both = pending.declined.filter((id) => accepted.has(id));
    if (both.length > 0) throw new HarnessError('invalid', `These items are both accepted and declined; give one answer each: ${both.join(', ')}`);
    // What the person declined is part of their answer: recorded as not accepted, beside the items that will be written
    const answered = [...pending.plan.items, ...pending.plan.declined.filter((item) => item.reason === 'declined').map((item) => ({ ...item, needsConsent: true }))];
    this.consents.record({ projectId, planHash: pending.plan.planHash, op: pending.plan.op, subject: pending.plan.subject }, answered, accepted, actor, this.now().toISOString());
    const refused = this.refusedItems(pending.plan.items, accepted);
    if (refused.length > 0) {
      throw new HarnessError('consent-missing', `These items run and were not accepted at the hash shown, so nothing was written: ${refused.map((item) => item.id).join(', ')}`);
    }

    const libraries = await this.engineLibraries();
    const engine = await this.engine();
    this.busy.add(projectId);
    const branch = freeBranch(repo, `harnessed/${pending.plan.slug}-${head.slice(0, 7)}`);
    let lane: string | null = null;
    let keep = false;
    try {
      lane = await addLane(repo, this.lanes, head, branch);
      const dir = lane;
      const written = await this.call(() => engine.write({ dir, libraries, request: pending.request, resolutions: pending.resolutions, declined: pending.declined, planHash: pending.plan.planHash, accepted }));
      if (!written.written) {
        if (written.reason === 'nothing-to-do') {
          this.pending.delete(key);
          return { written: false, reason: 'nothing-to-do', branch: null, commit: null, stat: null, kept: [], scripts: written.scripts, unreviewed: [] };
        }
        throw new HarnessError('plan-changed', 'The plan cannot be written any more: review it again');
      }
      const commit = commitEverything(dir, written.message);
      keep = true;
      this.pending.delete(key);
      return {
        written: true,
        reason: null,
        branch,
        commit,
        stat: diffStat(dir, head, commit),
        kept: written.plan.outcomes.filter((o) => o.attention),
        scripts: written.scripts,
        unreviewed: written.unreviewed,
      };
    } finally {
      if (lane) await removeLane(repo, lane);
      if (!keep) {
        try {
          deleteBranch(repo, branch);
        } catch {
          /* never made */
        }
      }
      this.busy.delete(projectId);
    }
  }

  // ---------- a new project from a starter ----------

  /**
   * The `new` flow inside the wizard (docs/plans/harnesses.md §4.5), in stages the person drives:
   * the starter's command is shown and accepted first; it runs, and the apply over what it made is
   * planned and shown like any other; the person accepts that plan, the engine writes it and the
   * first commit is made. Nothing runs that was not accepted at its exact hash.
   */
  async newFromStarter(raw: unknown, actor: string): Promise<NewFromStarterResult> {
    const body = starterRequest(raw);
    const path = resolve(body.path);
    this.sweep();
    if (this.busy.has(path)) throw new HarnessError('busy', 'This project is being created; wait for it to end');
    const libraries = await this.engineLibraries();
    const accepted = acceptedMap(body.consents);
    const pending = this.starters.get(path);

    if (body.planHash !== undefined) {
      if (!pending || pending.plan.planHash !== body.planHash || pending.harness !== body.harness || canonical(pending.params ?? {}) !== canonical(body.params ?? {})) {
        throw new HarnessError('plan-unknown', 'This plan is no longer held (it expired, the server restarted, or the request changed): start again from an empty directory');
      }
      this.consents.record({ projectId: '', planHash: pending.plan.planHash, op: 'apply', subject: pending.plan.subject }, pending.plan.items, accepted, actor, this.now().toISOString());
      const refused = this.refusedItems(pending.plan.items, accepted);
      if (refused.length > 0) throw new HarnessError('consent-missing', `These items run and were not accepted at the hash shown, so nothing was written: ${refused.map((item) => item.id).join(', ')}`);
      this.busy.add(path);
      try {
        const request: EngineRequest = { op: 'apply', harness: pending.harness, version: pending.version, ...(pending.params ? { params: pending.params } : {}) };
        const written = await this.call((engine) => engine.write({ dir: path, libraries, request, resolutions: [], declined: [], planHash: pending.plan.planHash, accepted }));
        if (!written.written && written.reason !== 'nothing-to-do') throw new HarnessError('plan-changed', 'The plan cannot be written any more: start again from an empty directory');
        this.starters.delete(path);
        return { stage: 'done', path, create: pending.create, plan: null, commit: this.firstCommit(path, pending.harness, pending.version) };
      } finally {
        this.busy.delete(path);
      }
    }

    if (existsSync(path) && (!statSync(path).isDirectory() || readdirSync(path).length > 0)) {
      throw new HarnessError('refused', `${path} exists and is not empty: a starter needs an empty directory, or one that does not exist yet`);
    }
    const input = { libraries, harness: body.harness, dir: path, ...(body.version ? { version: body.version } : {}), ...(body.params ? { params: body.params } : {}) };
    const { create } = await this.call((engine) => engine.starterItem(input));
    if (accepted.get(create.id) !== create.hash) return { stage: 'create', path, create, plan: null, commit: null };
    this.consents.record({ projectId: '', planHash: create.hash, op: 'apply', subject: `create ${path} from ${body.harness}` }, [create], accepted, actor, this.now().toISOString());
    this.busy.add(path);
    try {
      const made = await this.call((engine) => engine.createStarter({ ...input, accepted }));
      if (!made.plan) return { stage: 'done', path, create: made.create, plan: null, commit: this.firstCommit(path, body.harness, made.version) };
      const expiresAt = this.now().getTime() + PLAN_TTL_MS;
      this.starters.set(path, { harness: body.harness, version: made.version, params: body.params, plan: made.plan, create: made.create, expiresAt });
      return { stage: 'review', path, create: made.create, plan: await this.present('', made.plan, { branch: null, commit: '' }, expiresAt), commit: null };
    } finally {
      this.busy.delete(path);
    }
  }

  /**
   * `git init` and one commit of everything. A starter that made a repository of its own (`cargo
   * new`) keeps it as it left it, as `harnessed new` does: its commit, if it made one, is the answer.
   */
  private firstCommit(dir: string, harness: string, version: string): string | null {
    if (existsSync(join(dir, '.git'))) {
      try {
        return headCommit(dir);
      } catch {
        return null;
      }
    }
    harnessGit(dir, ['init', '--quiet']);
    const name = dir.split('/').filter(Boolean).pop() ?? 'project';
    return commitEverything(dir, `chore: create ${name} from ${harness} ${version}\n`);
  }
}
