import {
  cleanTask,
  EFFORT_LEVELS,
  errorMessage,
  isRecord,
  PERMISSION_MODES,
  type Effort,
  type GuardOverride,
  type Orchestration,
  type OrchestrationSpec,
  type OrchestrationTaskSpec,
  type PermissionMode,
  type PlacedTaskDelivery,
  type PlacedTaskStatus,
  type PlacementCapacity,
  type PlacementProbe,
  type PlaceTaskRequest,
} from '@claudio/shared';
import { parseGuardOverride } from '../guards/settings.ts';
import { isDeviceActor } from '../mesh/forward.ts';
import { normalizeRemote } from '../repos.ts';
import { normalizeLimits } from '../task-limits.ts';
import { branchCommit, dropRefs, fetchRef, isCommit, isPlacementId, placementRef, pushRef } from './git.ts';
import { PlacementError, type PlacementSettingsStore } from './settings.ts';

/*
 * The side of placement that runs a task for another of the person's devices
 * (docs/mesh-placement.md). Only that device, through the gateway (`device:<id>`), may hand a task
 * here, read it, take its result or stop it, and only while this device's own placement setting is
 * on. The task runs as an orchestration of its own with one task, in this device's clone of the
 * project, in a worktree made from the base the entry pushed; this device chooses the directory,
 * never the caller.
 */

const MAX_REMOTE = 2048;
const MAX_NAME = 200;
const MAX_TEXT = 200_000;
const MAX_TOOLS = 200;
/** Placed graphs one device may have running or waiting here at once */
export const MAX_PLACED_IN_FLIGHT = 8;
/** Placed graphs one device may have kept here at all, finished ones included: past it, old ones are removed first */
export const MAX_PLACED_KEPT = 200;
/** Fetches of a base at once, and how many may wait for one: each is a network transfer into a clone */
const FETCHES_AT_ONCE = 2;
const FETCHES_WAITING = 16;

/** What the orchestrator offers placement on this side */
export interface PlacedOrchestrations {
  createPlaced(spec: OrchestrationSpec, placed: NonNullable<Orchestration['placedFrom']>, baseCommit: string): Orchestration;
  list(): Orchestration[];
  stop(id: string): Orchestration;
}

export interface PlacementTargetOptions {
  settings: PlacementSettingsStore;
  orchestrations: PlacedOrchestrations;
  /** This device's projects: a clone of the remote is looked for among them */
  clones(): Array<{ path: string; remote: string | null }>;
  capacity(): PlacementCapacity;
  /** A device's name as this device's own list has it; null when it is not there */
  deviceName?(device: string): Promise<string | null>;
  log?(message: string): void;
}

function bad(message: string): never {
  throw new PlacementError(400, 'placement.bad-request', message);
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') bad(`${field} must be a string`);
  if (value.length > max) bad(`${field} is longer than ${String(max)} characters`);
  return value;
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  return value === undefined || value === null ? undefined : text(value, field, max);
}

function effortOf(value: unknown, field: string): Effort | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !(EFFORT_LEVELS as readonly string[]).includes(value)) bad(`${field} must be one of ${EFFORT_LEVELS.join(', ')}`);
  return value as Effort;
}

/**
 * What of a graph's guard override travels: only what tightens. A rule switched on or the guard
 * switched on is kept; anything that would switch a guard off is dropped, so the target's own
 * settings are the floor and the placed task runs under the stricter of the two.
 */
export function tighteningOnly(override: GuardOverride | null | undefined): GuardOverride | undefined {
  if (!override) return undefined;
  const out: GuardOverride = {};
  if (override.enabled === true) out.enabled = true;
  const rules = Object.entries(override.rules ?? {}).filter(([, on]) => on === true);
  if (rules.length) out.rules = Object.fromEntries(rules) as GuardOverride['rules'];
  return out.enabled === undefined && !out.rules ? undefined : out;
}

/**
 * What becomes of each field of a task when it is placed on another device: `carried` travels in the
 * request and the target's spec holds it; `stays` is the entry device's, with why. Typed over every
 * field, so a new one fails the type check until someone decides; a test holds the carried ones to
 * `parsePlaceTask` and the target's spec.
 */
export const PLACED_TASK_FIELDS: Readonly<Record<keyof OrchestrationTaskSpec, 'carried' | 'stays'>> = {
  id: 'carried',
  name: 'carried',
  // With its dependencies' results already written into it
  prompt: 'carried',
  model: 'carried',
  effort: 'carried',
  limits: 'carried',
  meshTools: 'carried',
  // The target runs the one task alone: what it depends on reaches it in the prompt
  dependsOn: 'stays',
  // Only a task with a worktree of its own is placed: one with a folder runs here
  cwd: 'stays',
  // The item is on the entry device's board, which follows the task through its placement
  workItemId: 'stays',
  // The choice of device itself, made here
  device: 'stays',
};

/** `POST /placement/tasks`, checked field by field: what a device sends is held to what this device would take from its own form */
export function parsePlaceTask(raw: unknown): PlaceTaskRequest {
  if (!isRecord(raw)) bad('the body must be a JSON object');
  if (!isPlacementId(raw.placementId)) bad('placementId must be a UUID');
  if (!isCommit(raw.baseCommit)) bad('baseCommit must be a commit id');
  const orchestration = isRecord(raw.orchestration) ? raw.orchestration : bad('orchestration must be an object');
  const task = isRecord(raw.task) ? raw.task : bad('task must be an object');
  const mode = orchestration.permissionMode;
  if (typeof mode !== 'string' || !(PERMISSION_MODES as readonly string[]).includes(mode)) bad(`orchestration.permissionMode must be one of ${PERMISSION_MODES.join(', ')}`);
  const tools = orchestration.allowedTools ?? [];
  if (!Array.isArray(tools) || tools.length > MAX_TOOLS || tools.some((t) => typeof t !== 'string' || t.length > 500)) bad('orchestration.allowedTools must be a list of tool names');
  const attempts = orchestration.maxAttempts;
  if (typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 1 || attempts > 10) bad('orchestration.maxAttempts must be a whole number from 1 to 10');
  if (task.limits !== undefined && task.limits !== null && !isRecord(task.limits)) bad('task.limits must be an object');
  let limits: ReturnType<typeof normalizeLimits>;
  let guards: GuardOverride | undefined;
  try {
    // The same checks as a launch here: finite numbers above zero, nothing else
    limits = normalizeLimits(task.limits as PlaceTaskRequest['task']['limits'], 'task.limits');
    guards = orchestration.guards === undefined || orchestration.guards === null ? undefined : tighteningOnly(parseGuardOverride(orchestration.guards, 'orchestration.guards'));
  } catch (error) {
    bad(errorMessage(error));
  }
  const model = optionalText(task.model, 'task.model', 200);
  const effort = effortOf(task.effort, 'task.effort');
  if (task.meshTools !== undefined && task.meshTools !== null && typeof task.meshTools !== 'boolean') bad('task.meshTools must be true or false');
  const meshTools = typeof task.meshTools === 'boolean' ? task.meshTools : undefined;
  const cleaned = cleanTask({
    id: text(task.id, 'task.id', 40),
    name: text(task.name, 'task.name', MAX_NAME),
    prompt: text(task.prompt, 'task.prompt', MAX_TEXT),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(limits ? { limits } : {}),
  });
  return {
    placementId: raw.placementId,
    remote: text(raw.remote, 'remote', MAX_REMOTE),
    baseCommit: raw.baseCommit,
    fromName: text(raw.fromName ?? '', 'fromName', MAX_NAME),
    orchestration: {
      id: text(orchestration.id, 'orchestration.id', 64),
      name: text(orchestration.name, 'orchestration.name', MAX_NAME),
      objective: optionalText(orchestration.objective, 'orchestration.objective', MAX_TEXT) ?? null,
      model: optionalText(orchestration.model, 'orchestration.model', 200) ?? null,
      effort: effortOf(orchestration.effort, 'orchestration.effort') ?? null,
      permissionMode: mode as PermissionMode,
      allowedTools: tools as string[],
      permissionPrompts: orchestration.permissionPrompts === 'host' ? 'host' : 'none',
      maxAttempts: attempts,
      ...(guards ? { guards } : {}),
    },
    task: {
      id: cleaned.id,
      name: cleaned.name,
      prompt: cleaned.prompt,
      ...(cleaned.model ? { model: cleaned.model } : {}),
      ...(cleaned.effort ? { effort: cleaned.effort } : {}),
      ...(cleaned.limits ? { limits: cleaned.limits } : {}),
      ...(meshTools !== undefined ? { meshTools } : {}),
    },
  };
}

/** The device a forwarded request came through; anyone else is refused */
function deviceOf(actor: string | null | undefined): string {
  if (!isDeviceActor(actor)) throw new PlacementError(403, 'placement.devices-only', 'only another of your devices, through the gateway, hands tasks to this one');
  return actor.slice('device:'.length);
}

const notFound = (): PlacementError => new PlacementError(404, 'placement.not-found', 'no task of yours was placed here under that id');

/** At most `limit` at once, and at most `waiting` queued behind them; past that, refused */
class Gate {
  private running = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly limit: number,
    private readonly waiting: number,
  ) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) {
      if (this.queue.length >= this.waiting) throw new PlacementError(503, 'placement.busy', 'this device is fetching too many tasks already: try again shortly');
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.running += 1;
    try {
      return await work();
    } finally {
      this.running -= 1;
      this.queue.shift()?.();
    }
  }
}

export class PlacementTarget {
  /** Tasks being taken, by placement id, with the device taking them: a retried request waits for the first instead of making a second graph */
  private readonly accepting = new Map<string, { device: string; work: Promise<PlacedTaskStatus> }>();
  private readonly fetches = new Gate(FETCHES_AT_ONCE, FETCHES_WAITING);

  constructor(private readonly opts: PlacementTargetOptions) {}

  /** `GET /placement/probe`: whether this device holds a clone of `remote`, and its room; refused while its setting is off */
  probe(actor: string | null | undefined, remote: unknown): PlacementProbe {
    deviceOf(actor);
    this.on();
    const wanted = text(remote ?? '', 'remote', MAX_REMOTE).trim();
    if (!wanted) bad('remote is required: the URL of the project\'s origin');
    return { accepts: true, clone: this.cloneOf(wanted) !== null, capacity: this.opts.capacity() };
  }

  /** `POST /placement/tasks`: fetches the base and starts the task as an orchestration here; answers `created: false` for one already taken */
  async accept(actor: string | null | undefined, raw: unknown): Promise<{ created: boolean; status: PlacedTaskStatus }> {
    const device = deviceOf(actor);
    this.on();
    const request = parsePlaceTask(raw);
    const known = this.find(request.placementId);
    if (known) return { created: false, status: this.statusOf(this.owned(known, device)) };
    const flying = this.accepting.get(request.placementId);
    if (flying) {
      if (flying.device !== device) throw notFound();
      return { created: false, status: await flying.work };
    }
    this.bounded(device);
    const work = this.take(device, request);
    this.accepting.set(request.placementId, { device, work });
    try {
      return { created: true, status: await work };
    } finally {
      this.accepting.delete(request.placementId);
    }
  }

  /** `GET /placement/tasks/:id` */
  status(actor: string | null | undefined, placementId: string): PlacedTaskStatus {
    return this.statusOf(this.owned(this.find(placementId), deviceOf(actor)));
  }

  /** `POST /placement/tasks/:id/deliver`: pushes the finished task's branch to the result ref */
  async deliver(actor: string | null | undefined, placementId: string): Promise<PlacedTaskDelivery> {
    const orch = this.owned(this.find(placementId), deviceOf(actor));
    const task = orch.tasks[0];
    if (task?.status !== 'completed') throw new PlacementError(409, 'placement.not-done', `the task is ${task?.status ?? 'missing'}, not completed`);
    // No branch is a worker that changed nothing: said as such, never as a commit nobody made here
    const commit = task.branch ? await branchCommit(orch.cwd, task.branch) : null;
    if (!commit) throw new PlacementError(409, 'placement.no-result', 'the task left no branch: it changed nothing');
    const ref = placementRef(placementId, 'result');
    try {
      await pushRef(orch.cwd, commit, ref);
    } catch (error) {
      throw new PlacementError(502, 'placement.push-failed', `could not push the result: ${errorMessage(error)}`);
    }
    await dropRefs(orch.cwd, [placementRef(placementId, 'base')], false);
    return { placementId, ref, commit };
  }

  /** `POST /placement/tasks/:id/stop` */
  async stop(actor: string | null | undefined, placementId: string): Promise<PlacedTaskStatus> {
    const orch = this.owned(this.find(placementId), deviceOf(actor));
    const stopped = this.opts.orchestrations.stop(orch.id);
    await dropRefs(orch.cwd, [placementRef(placementId, 'base')], false);
    return this.statusOf(stopped);
  }

  private on(): void {
    if (!this.opts.settings.enabled) throw new PlacementError(409, 'placement.off', 'this device does not take tasks: its placement setting is off');
  }

  /** One device's placed graphs here: so many running at once, and so many kept at all */
  private bounded(device: string): void {
    const mine = this.opts.orchestrations.list().filter((o) => o.placedFrom?.device === device);
    const flying = [...this.accepting.values()].filter((a) => a.device === device).length;
    if (mine.filter((o) => o.status === 'running' || o.status === 'waiting').length + flying >= MAX_PLACED_IN_FLIGHT) {
      throw new PlacementError(429, 'placement.too-many', `your device already has ${String(MAX_PLACED_IN_FLIGHT)} tasks running here`);
    }
    if (mine.length + flying >= MAX_PLACED_KEPT) {
      throw new PlacementError(429, 'placement.too-many', `this device keeps ${String(MAX_PLACED_KEPT)} placed graphs of yours already: remove old ones here first`);
    }
  }

  private async take(device: string, request: PlaceTaskRequest): Promise<PlacedTaskStatus> {
    const clone = this.cloneOf(request.remote);
    if (!clone) throw new PlacementError(409, 'placement.no-clone', "this device has no clone of the project's repository");
    const baseRef = placementRef(request.placementId, 'base');
    let base: string;
    try {
      base = await this.fetches.run(() => fetchRef(clone, baseRef));
    } catch (error) {
      if (error instanceof PlacementError) throw error;
      throw new PlacementError(502, 'placement.fetch-failed', `could not fetch the base: ${errorMessage(error)}`);
    }
    const { orchestration: o, task } = request;
    try {
      if (base !== request.baseCommit) throw new PlacementError(409, 'placement.base-mismatch', 'the base on the remote is not the commit named');
      const spec: OrchestrationSpec = {
        name: o.name,
        ...(o.objective ? { objective: o.objective } : {}),
        cwd: clone,
        ...(o.model ? { model: o.model } : {}),
        ...(o.effort ? { effort: o.effort } : {}),
        permissionMode: o.permissionMode,
        concurrency: 1,
        synthesize: false,
        worktree: true,
        maxAttempts: o.maxAttempts,
        allowedTools: o.allowedTools,
        permissionPrompts: o.permissionPrompts,
        ...(o.guards ? { guards: o.guards } : {}),
        tasks: [
          {
            id: task.id,
            name: task.name,
            prompt: task.prompt,
            ...(task.model ? { model: task.model } : {}),
            ...(task.effort ? { effort: task.effort } : {}),
            ...(task.limits ? { limits: task.limits } : {}),
            ...(task.meshTools !== undefined ? { meshTools: task.meshTools } : {}),
          },
        ],
      };
      // The name this device's own list gives the caller: what a request says of itself is not shown
      const name = (await this.opts.deviceName?.(device).catch(() => null)) ?? device.slice(0, 12);
      let orch: Orchestration;
      try {
        orch = this.opts.orchestrations.createPlaced(spec, { placementId: request.placementId, device, deviceName: name, orchestrationId: o.id, taskId: task.id }, base);
      } catch (error) {
        throw new PlacementError(400, 'placement.bad-request', errorMessage(error));
      }
      this.opts.log?.(`placement: took task ${task.id} of ${o.name} from ${name}`);
      return this.statusOf(orch);
    } catch (error) {
      // Nothing will start from it here
      await dropRefs(clone, [baseRef], false);
      throw error;
    }
  }

  private cloneOf(remote: string): string | null {
    const wanted = normalizeRemote(remote);
    return this.opts.clones().find((c) => c.remote !== null && normalizeRemote(c.remote) === wanted)?.path ?? null;
  }

  private find(placementId: string): Orchestration | null {
    if (!isPlacementId(placementId)) return null;
    return this.opts.orchestrations.list().find((o) => o.placedFrom?.placementId === placementId) ?? null;
  }

  /** The graph, when it is the asking device's; another device's task reads as unknown, not as forbidden */
  private owned(orch: Orchestration | null, device: string): Orchestration {
    if (!orch || orch.placedFrom?.device !== device) throw notFound();
    return orch;
  }

  private statusOf(orch: Orchestration): PlacedTaskStatus {
    const task = orch.tasks[0];
    return {
      placementId: orch.placedFrom?.placementId ?? '',
      orchestrationId: orch.id,
      taskId: task?.id ?? '',
      chatId: task?.runId ?? null,
      status: task?.status ?? 'pending',
      graphStatus: orch.status,
      result: task?.result ?? null,
      error: task?.error ?? null,
      costUsd: task?.costUsd ?? 0,
      attempts: task?.attempts ?? 0,
      startedAt: task?.startedAt ?? null,
      endedAt: task?.endedAt ?? null,
    };
  }
}
