import type {
  HarnessCatalog,
  HarnessConflict,
  HarnessDecision,
  HarnessDeclinedItem,
  HarnessDetail,
  HarnessExecutableItem,
  HarnessOp,
  HarnessOutcome,
  HarnessPlannedScript,
  HarnessPlanStep,
  HarnessResolution,
  HarnessScriptRun,
  ProjectHarnesses,
} from '@claudio/shared';

/**
 * What Claudio asks of the harness engine (`@yeyo11/harnessed`, docs/plans/harnesses.md §10.1),
 * in Claudio's own terms. The service depends on this and nothing else, so the engine is one
 * adapter behind it (`harnessed.ts`) and a test hands in its own.
 *
 * Every operation that writes is told where: Claudio makes the worktree (or the new project's
 * directory) and the engine writes into it as with `--here`, so the branch is Claudio's and so is
 * the commit. Scripts and `create` commands run through the adapter's exec, whose environment is
 * Claudio's `childEnv` narrowed by the engine's credential-free allowlist.
 */

/** A configured library as the engine opens it */
export interface EngineLibrary {
  url: string;
  namespace: string;
  waitDays: number;
}

export interface EngineFileState {
  content: Uint8Array;
  executable: boolean;
}

/** One file an operation writes: absent `before` creates it, absent `after` deletes it */
export interface EngineFileChange {
  path: string;
  before?: EngineFileState;
  after?: EngineFileState;
}

export type EngineRequest =
  | { op: 'apply'; harness: string; version?: string; target?: string; params?: Record<string, string | number | boolean> }
  | { op: 'update'; harness?: string; to?: string; params?: Record<string, string | number | boolean>; adopt?: boolean }
  | { op: 'remove'; harness: string; target?: string; seeds?: boolean };

/** An operation planned by the engine, already in the contract's shapes but for the file bytes */
export interface EnginePlan {
  op: HarnessOp;
  subject: string;
  /** `<op>-<name>`, the middle of the branch name */
  slug: string;
  ok: boolean;
  planHash: string;
  steps: HarnessPlanStep[];
  items: HarnessExecutableItem[];
  /** What the declined ids left out; `with` is never the engine's, the service adds it */
  declined: HarnessDeclinedItem[];
  decisions: HarnessDecision[];
  conflicts: HarnessConflict[];
  outcomes: HarnessOutcome[];
  scripts: HarnessPlannedScript[];
  warnings: string[];
  /** What it would write: the net writes when `ok`, the preview otherwise, the lock included */
  changes: EngineFileChange[];
}

export interface EngineWritten {
  written: boolean;
  reason: 'nothing-to-do' | 'not-ok' | null;
  plan: EnginePlan;
  scripts: HarnessScriptRun[];
  unreviewed: string[];
  /** The commit message the engine writes for this plan */
  message: string;
}

export interface EngineOperationInput {
  /** The directory written into: a Claudio worktree, or a project a starter just made */
  dir: string;
  libraries: readonly EngineLibrary[];
  request: EngineRequest;
  resolutions: readonly HarnessResolution[];
  /** Ids of the executable items the person declined: left out, with what only exists for them */
  declined: readonly string[];
}

export interface EngineWriteInput extends EngineOperationInput {
  /** The plan the person saw: a plan computed again to another hash writes nothing */
  planHash: string;
  /** Accepted items: id to the hash that was shown */
  accepted: ReadonlyMap<string, string>;
}

export interface EngineStarterInput {
  libraries: readonly EngineLibrary[];
  harness: string;
  version?: string;
  /** The project directory: absent or empty */
  dir: string;
  params?: Record<string, string | number | boolean>;
}

export interface EngineStarterRun extends EngineStarterInput {
  accepted: ReadonlyMap<string, string>;
}

export interface EngineStarterResult {
  create: HarnessExecutableItem;
  /** The version applied, the one the starter was resolved to */
  version: string;
  /** The apply plan over the created files, for the person to review; null when it changes nothing */
  plan: EnginePlan | null;
}

export interface HarnessEngine {
  /** Fetches a library and reads its index, to learn its namespace and name before it is configured */
  inspectLibrary(url: string): Promise<{ namespace: string; name: string }>;
  catalog(libraries: readonly EngineLibrary[]): Promise<HarnessCatalog>;
  /** One harness at `version`, or at its newest offered one (the newest waiting one when none is offered yet); null when no library has it */
  detail(libraries: readonly EngineLibrary[], id: string, version?: string): Promise<HarnessDetail | null>;
  /** Reads only: the lock, each application's status, and detection per workspace target */
  overview(dir: string, libraries: readonly EngineLibrary[]): Promise<Omit<ProjectHarnesses, 'projectId' | 'git'>>;
  /** Reads only */
  plan(input: EngineOperationInput): Promise<EnginePlan>;
  /** Plans again, checks the hash and the consent, writes into `dir` and runs the consented scripts there; commits nothing */
  write(input: EngineWriteInput): Promise<EngineWritten>;
  /** The starter's `create` item, filled for `dir`, without running anything */
  starterItem(input: EngineStarterInput): Promise<{ create: HarnessExecutableItem; version: string }>;
  /** Runs the consented `create` into `dir` and plans the apply over what it made; writes no harness file */
  createStarter(input: EngineStarterRun): Promise<EngineStarterResult>;
}

/**
 * A refusal the engine words for a person (its `OperationError`, a consent that does not cover an
 * item, a plan that changed): shown as it is, with the code the route answers by.
 */
export class HarnessEngineRefusal extends Error {
  constructor(
    readonly reason: 'refused' | 'plan-changed' | 'consent-missing',
    message: string,
    /** `consent-missing`: the items whose hash was not accepted */
    readonly items: readonly string[] = [],
  ) {
    super(message);
    this.name = 'HarnessEngineRefusal';
  }
}
