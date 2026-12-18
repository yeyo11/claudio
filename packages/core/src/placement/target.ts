import {
  EFFORT_LEVELS,
  errorMessage,
  isRecord,
  PERMISSION_MODES,
  type Effort,
  type Orchestration,
  type OrchestrationSpec,
  type PermissionMode,
  type PlacedTaskDelivery,
  type PlacedTaskStatus,
  type PlacementCapacity,
  type PlacementProbe,
  type PlaceTaskRequest,
  type TaskLimits,
} from '@claudio/shared';
import { isDeviceActor } from '../mesh/forward.ts';
import { normalizeRemote } from '../repos.ts';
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
  const limits = task.limits;
  if (limits !== undefined && limits !== null && !isRecord(limits)) bad('task.limits must be an object');
  const model = optionalText(task.model, 'task.model', 200);
  const effort = effortOf(task.effort, 'task.effort');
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
    },
    task: {
      id: text(task.id, 'task.id', 40),
      name: text(task.name, 'task.name', MAX_NAME),
      prompt: text(task.prompt, 'task.prompt', MAX_TEXT),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(isRecord(limits) ? { limits: limits as TaskLimits } : {}),
    },
  };
}

/** The device a forwarded request came through; anyone else is refused */
function deviceOf(actor: string | null | undefined): string {
  if (!isDeviceActor(actor)) throw new PlacementError(403, 'placement.devices-only', 'only another of your devices, through the gateway, hands tasks to this one');
  return actor.slice('device:'.length);
}

export class PlacementTarget {
  /** Tasks being taken, by placement id: a retried request waits for the first instead of making a second graph */
  private readonly accepting = new Map<string, Promise<PlacedTaskStatus>>();

  constructor(private readonly opts: PlacementTargetOptions) {}

  /** `GET /placement/probe`: whether this device takes tasks, holds a clone of `remote`, and its room */
  probe(actor: string | null | undefined, remote: unknown): PlacementProbe {
    deviceOf(actor);
    const wanted = text(remote ?? '', 'remote', MAX_REMOTE).trim();
    if (!wanted) bad('remote is required: the URL of the project\'s origin');
    return { accepts: this.opts.settings.enabled, clone: this.cloneOf(wanted) !== null, capacity: this.opts.capacity() };
  }

  /** `POST /placement/tasks`: fetches the base and starts the task as an orchestration here; answers `created: false` for one already taken */
  async accept(actor: string | null | undefined, raw: unknown): Promise<{ created: boolean; status: PlacedTaskStatus }> {
    const device = deviceOf(actor);
    if (!this.opts.settings.enabled) throw new PlacementError(409, 'placement.off', 'this device does not take tasks: its placement setting is off');
    const request = parsePlaceTask(raw);
    const known = this.find(request.placementId);
    if (known) return { created: false, status: this.statusOf(this.owned(known, device)) };
    const flying = this.accepting.get(request.placementId);
    if (flying) return { created: false, status: await flying };
    const work = this.take(device, request);
    this.accepting.set(request.placementId, work);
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
    // A worker that changed nothing leaves no branch: its result is the base it started from
    const commit = (task.branch ? await branchCommit(orch.cwd, task.branch) : null) ?? orch.baseCommit;
    if (!commit) throw new PlacementError(409, 'placement.not-done', 'the task has no commit to deliver');
    const ref = placementRef(placementId, 'result');
    try {
      await pushRef(orch.cwd, commit, ref);
    } catch (error) {
      throw new PlacementError(502, 'placement.push-failed', `could not push the result: ${errorMessage(error)}`);
    }
    void dropRefs(orch.cwd, [placementRef(placementId, 'base')], false);
    return { placementId, ref, commit };
  }

  /** `POST /placement/tasks/:id/stop` */
  stop(actor: string | null | undefined, placementId: string): PlacedTaskStatus {
    const orch = this.owned(this.find(placementId), deviceOf(actor));
    return this.statusOf(this.opts.orchestrations.stop(orch.id));
  }

  private async take(device: string, request: PlaceTaskRequest): Promise<PlacedTaskStatus> {
    const clone = this.cloneOf(request.remote);
    if (!clone) throw new PlacementError(409, 'placement.no-clone', "this device has no clone of the project's repository");
    let base: string;
    try {
      base = await fetchRef(clone, placementRef(request.placementId, 'base'));
    } catch (error) {
      throw new PlacementError(502, 'placement.fetch-failed', `could not fetch the base: ${errorMessage(error)}`);
    }
    if (base !== request.baseCommit) throw new PlacementError(409, 'placement.base-mismatch', 'the base on the remote is not the commit named');
    const { orchestration: o, task } = request;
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
      tasks: [{ id: task.id, name: task.name, prompt: task.prompt, ...(task.model ? { model: task.model } : {}), ...(task.effort ? { effort: task.effort } : {}), ...(task.limits ? { limits: task.limits } : {}) }],
    };
    let orch: Orchestration;
    try {
      orch = this.opts.orchestrations.createPlaced(spec, { placementId: request.placementId, device, deviceName: request.fromName || device.slice(0, 12), orchestrationId: o.id, taskId: task.id }, base);
    } catch (error) {
      if (error instanceof PlacementError) throw error;
      throw new PlacementError(400, 'placement.bad-request', errorMessage(error));
    }
    this.opts.log?.(`placement: took task ${task.id} of ${o.name} from ${request.fromName || device}`);
    return this.statusOf(orch);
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
    if (!orch || orch.placedFrom?.device !== device) throw new PlacementError(404, 'placement.not-found', 'no task of yours was placed here under that id');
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
