import { errorMessage, isRecord, type MyDevice, type OrchestrationStatus, type OrchestrationTaskStatus, type PlacedTaskDelivery, type PlacedTaskStatus, type PlacementCapacity, type PlacementProbe } from '@claudio/shared';
import type { ForwardClient } from '../mesh/forward.ts';
import { readJsonAnswer } from '../mesh/device-views.ts';
import { MeshError, type MeshPresence } from '../mesh/protocol.ts';
import { dropRefs, fastForward, fetchRef, headOf, isPublicRemote, originUrl, placementRef, placementRefs, pushRef } from './git.ts';
import type { PlaceQuery, RemoteStart, TaskPlacer } from './placer.ts';
import { choosePlacement, resolvePinned, worthAsking, type PlacementCandidate, type PlacementDecision } from './policy.ts';
import type { PlacementSettingsStore } from './settings.ts';

/*
 * The entry device's side of placement (docs/mesh-placement.md): it reads the person's devices and
 * their capacity from the daemon, asks the few worth asking whether they hold the project and take
 * tasks, pushes the base, and has the chosen device run the task as an orchestration of its own,
 * every call through the gateway as the person through this device, never a raw port.
 */

/** One call to another device's API, through the gateway */
export interface DeviceTransport {
  call(device: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
}

/** A placement call another device answered with an error */
export class PlacementRemoteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** How long one device has to answer a placement call; a push or a fetch on its side is inside it */
const CALL_TIMEOUT_MS = 150_000;
/** A probe is a read of a few fields: a device that takes longer is not worth waiting for */
const PROBE_TIMEOUT_MS = 5_000;
/** The largest answer a placement call reads: a task's result is the longest field */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
/** How long whether a remote is public is remembered: it is one anonymous request to the host */
const PUBLIC_TTL_MS = 60 * 60_000;

/** The gateway as placement calls it: JSON in and out, each call bounded */
export function gatewayTransport(client: () => ForwardClient): DeviceTransport {
  return {
    async call(device, method, path, body) {
      const signal = AbortSignal.timeout(path.startsWith('/api/placement/probe') ? PROBE_TIMEOUT_MS : CALL_TIMEOUT_MS);
      const res = await client().request(device, {
        method,
        path,
        headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal,
      });
      const read = await readJsonAnswer(res.body, MAX_ANSWER_BYTES, signal);
      return { status: res.status, body: read.body };
    },
  };
}

/** The daemon's refusals that mean the device is not there for this task any more */
const GONE: Record<string, string> = {
  'device-offline': 'went off mid-task',
  'device-revoked': 'was revoked mid-task',
  'no-such-device': 'is no longer one of your devices',
  'not-enrolled': 'cannot be reached: this device is not enrolled',
};

const TASK_STATUSES: readonly OrchestrationTaskStatus[] = ['pending', 'running', 'completed', 'failed', 'blocked', 'skipped', 'stopped', 'interrupted'];
const GRAPH_STATUSES: readonly OrchestrationStatus[] = ['running', 'waiting', 'completed', 'failed', 'stopped'];
const optionalText = (value: unknown): boolean => value === null || typeof value === 'string';

/** A placed task's status as the device answered it, for the task this device asked about, or null */
export function placedStatusOf(value: unknown, placementId: string): PlacedTaskStatus | null {
  if (!isRecord(value)) return null;
  const ok =
    value.placementId === placementId &&
    typeof value.orchestrationId === 'string' &&
    typeof value.taskId === 'string' &&
    TASK_STATUSES.includes(value.status as OrchestrationTaskStatus) &&
    GRAPH_STATUSES.includes(value.graphStatus as OrchestrationStatus) &&
    typeof value.costUsd === 'number' &&
    Number.isFinite(value.costUsd) &&
    value.costUsd >= 0 &&
    optionalText(value.chatId) &&
    optionalText(value.result) &&
    optionalText(value.error);
  return ok ? (value as unknown as PlacedTaskStatus) : null;
}

function capacityOf(presence: MeshPresence | undefined): PlacementCapacity | null {
  const c = presence?.capacity;
  return c ? { cpus: c.cpus, load1: c.load1, memTotalBytes: c.memTotalBytes, memAvailableBytes: c.memAvailableBytes, runSlots: c.runSlots, runsActive: c.runsActive } : null;
}

/** What placement records in this device's audit: what it chose, pushed and deleted on the remote */
export type PlacementAudit = (row: { method: string; path: string; summary: string }) => void;

export interface PlacementEntryOptions {
  settings: PlacementSettingsStore;
  /** This device and the person's others (`GET /me/devices`), and the daemon's presence with each one's capacity */
  devices(): Promise<{ devices: MyDevice[]; presence: MeshPresence[] }>;
  transport: DeviceTransport;
  /** This device's own reading, taken now */
  selfCapacity(): PlacementCapacity;
  /** Whether anyone can read the repository without signing in; `isPublicRemote` by default */
  publicRemote?(url: string): Promise<boolean>;
  audit?: PlacementAudit;
  log?(message: string): void;
}

export class PlacementEntry implements TaskPlacer {
  /** Names of the devices last listed, for messages about a device that has gone since */
  private readonly names = new Map<string, string>();
  private selfName = 'this device';
  private readonly publicCache = new Map<string, { at: number; open: boolean }>();

  constructor(private readonly opts: PlacementEntryOptions) {}

  enabled(): boolean {
    return this.opts.settings.enabled;
  }

  nameOf(device: string): string {
    return this.names.get(device) ?? device.slice(0, 12);
  }

  async decide(query: PlaceQuery): Promise<PlacementDecision> {
    const decision = await this.choose(query);
    if (decision.kind !== 'here' || query.pinned) this.audit('POST', '/api/placement/decision', `Placement: ${decision.kind === 'device' ? `to ${decision.name}` : decision.kind}: ${decision.reason}`);
    return decision;
  }

  async start(start: RemoteStart): Promise<{ status: PlacedTaskStatus; baseCommit: string }> {
    const remote = await originUrl(start.worktree);
    if (!remote) throw new Error("the project's checkout has no origin remote");
    const baseCommit = await headOf(start.worktree);
    await pushRef(start.worktree, baseCommit, placementRef(start.placementId, 'base'));
    this.audit('POST', `/api/placement/${start.placementId}/base`, `Pushed the base ${baseCommit.slice(0, 12)} of task ${start.task.id} to origin for ${this.nameOf(start.device)}`);
    try {
      const answer = await this.post(start.device, '/api/placement/tasks', {
        placementId: start.placementId,
        remote,
        baseCommit,
        fromName: this.selfName,
        orchestration: start.orchestration,
        task: start.task,
      });
      const status = placedStatusOf(answer, start.placementId);
      if (!status) throw new Error(`${this.nameOf(start.device)} answered the task with something else than its status`);
      return { status, baseCommit };
    } catch (error) {
      // The base is on the remote: it goes now that nothing will fetch it
      await this.release(start.placementId, start.worktree);
      throw error;
    }
  }

  async status(device: string, placementId: string): Promise<PlacedTaskStatus> {
    const answer = await this.get<unknown>(device, `/api/placement/tasks/${placementId}`);
    const status = placedStatusOf(answer, placementId);
    if (!status) throw new Error(`${this.nameOf(device)} answered the task's status with something else`);
    return status;
  }

  async deliver(device: string, placementId: string, worktree: string): Promise<{ commit: string | null }> {
    let delivery: Partial<PlacedTaskDelivery> | null;
    try {
      delivery = (await this.post(device, `/api/placement/tasks/${placementId}/deliver`)) as Partial<PlacedTaskDelivery> | null;
    } catch (error) {
      // The worker changed nothing, so there is no branch to bring back: the task's stays at its base
      if (error instanceof PlacementRemoteError && error.code === 'placement.no-result') {
        await this.release(placementId, worktree);
        return { commit: null };
      }
      throw error;
    }
    const ref = placementRef(placementId, 'result');
    const commit = await fetchRef(worktree, ref);
    if (delivery?.commit !== commit) throw new Error(`the result on the remote (${commit.slice(0, 12)}) is not the one ${this.nameOf(device)} pushed`);
    await fastForward(worktree, commit);
    return { commit };
  }

  async stop(device: string, placementId: string): Promise<void> {
    await this.post(device, `/api/placement/tasks/${placementId}/stop`);
  }

  async release(placementId: string, cwd: string): Promise<boolean> {
    const done = await dropRefs(cwd, placementRefs(placementId), true).catch(() => false);
    if (done) this.audit('DELETE', `/api/placement/${placementId}/refs`, `Deleted the refs of placement ${placementId.slice(0, 8)} from origin`);
    return done;
  }

  goneForGood(error: unknown): boolean {
    if (error instanceof MeshError) return error.reason === 'device-revoked' || error.reason === 'no-such-device';
    return error instanceof PlacementRemoteError && error.status === 404;
  }

  lost(error: unknown): string | null {
    if (error instanceof MeshError && GONE[error.reason]) return GONE[error.reason] ?? null;
    if (error instanceof PlacementRemoteError && error.status === 404) return 'no longer knows the task';
    return null;
  }

  private async choose(query: PlaceQuery): Promise<PlacementDecision> {
    const pinned = query.pinned?.trim() || null;
    const on = query.wanted ?? this.enabled();
    let listing: { devices: MyDevice[]; presence: MeshPresence[] };
    try {
      listing = await this.opts.devices();
    } catch (error) {
      if (!on) return pinned ? this.off() : { kind: 'here', reason: 'placement is off' };
      return pinned ? { kind: 'refused', code: 'mesh-unavailable', reason: `your devices cannot be reached: ${errorMessage(error)}` } : { kind: 'here', reason: 'the mesh is not running' };
    }
    const candidates = this.candidates(listing);
    const target = pinned ? resolvePinned(candidates, pinned) : null;
    if (!on) {
      // A task pinned to this device runs here, placement or not
      return target && 'self' in target && target.self ? { kind: 'here', reason: 'pinned to this device' } : pinned ? this.off() : { kind: 'here', reason: 'placement is off' };
    }
    if (target && !('self' in target)) return { kind: 'refused', ...target };
    if (target?.self) return { kind: 'here', reason: 'pinned to this device' };
    if (query.mergePending) {
      const reason = "merging its dependencies' branches left conflicts, which a worker on this device resolves first";
      return pinned ? { kind: 'refused', code: 'merge-pending', reason } : { kind: 'here', reason };
    }
    const ask = target ? (target.online && target.serves && target.fit === 'ok' ? [target] : []) : worthAsking(candidates);
    if (ask.length === 0) return choosePlacement(candidates, { pinned });
    const remote = await originUrl(query.cwd);
    if (!remote) {
      const reason = "the project's checkout has no origin remote for the branch to travel through";
      return pinned ? { kind: 'refused', code: 'no-remote', reason } : { kind: 'here', reason };
    }
    // The base and the result are pushed to origin, and on a public host anyone could read them,
    // even after the refs are gone: only the person's own pin sends such a project's work there
    if (!pinned && (await this.isPublic(remote))) return { kind: 'here', reason: "the project's origin is public, and placing would publish its unpushed work" };
    await Promise.all(
      ask.map(async (candidate) => {
        candidate.asked = true;
        try {
          const probe = await this.get<PlacementProbe>(candidate.device, `/api/placement/probe?remote=${encodeURIComponent(remote)}`);
          candidate.accepts = probe.accepts === true;
          candidate.clone = probe.clone === true;
          if (isRecord(probe.capacity)) candidate.capacity = probe.capacity;
        } catch (error) {
          if (error instanceof PlacementRemoteError && error.code === 'placement.off') {
            candidate.accepts = false;
            candidate.clone = false;
            return;
          }
          this.opts.log?.(`placement: ${candidate.name} did not answer the probe: ${errorMessage(error)}`);
        }
      }),
    );
    return choosePlacement(candidates, { pinned });
  }

  private async isPublic(remote: string): Promise<boolean> {
    const hit = this.publicCache.get(remote);
    if (hit && Date.now() - hit.at < PUBLIC_TTL_MS) return hit.open;
    const open = await (this.opts.publicRemote ?? isPublicRemote)(remote).catch(() => false);
    this.publicCache.set(remote, { at: Date.now(), open });
    return open;
  }

  private audit(method: string, path: string, summary: string): void {
    try {
      this.opts.audit?.({ method, path, summary });
    } catch (error) {
      this.opts.log?.(`placement: could not audit: ${errorMessage(error)}`);
    }
  }

  private off(): PlacementDecision {
    return { kind: 'refused', code: 'placement-off', reason: 'placement is off on this device: turn it on (`PUT /api/me/placement`) to run a task on another device' };
  }

  private candidates(listing: { devices: MyDevice[]; presence: MeshPresence[] }): PlacementCandidate[] {
    return listing.devices.map((device): PlacementCandidate => {
      this.names.set(device.device, device.name);
      if (device.self) this.selfName = device.name || this.selfName;
      return {
        device: device.device,
        name: device.name,
        self: device.self,
        online: device.online,
        fit: device.fit,
        serves: device.serves,
        capacity: device.self ? this.opts.selfCapacity() : capacityOf(listing.presence.find((p) => p.device === device.device)),
        clone: device.self ? true : null,
        accepts: device.self ? true : null,
      };
    });
  }

  private async get<T>(device: string, path: string): Promise<T> {
    return (await this.answer(device, 'GET', path)) as T;
  }

  private async post(device: string, path: string, body?: unknown): Promise<unknown> {
    return this.answer(device, 'POST', path, body ?? {});
  }

  private async answer(device: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const res = await this.opts.transport.call(device, method, path, body);
    if (res.status >= 400) {
      const answer = isRecord(res.body) ? res.body : {};
      const code = typeof answer.code === 'string' ? answer.code : `http-${String(res.status)}`;
      const message = typeof answer.error === 'string' ? answer.error : `answered ${String(res.status)}`;
      throw new PlacementRemoteError(res.status, code, `${this.nameOf(device)}: ${message}`);
    }
    return res.body;
  }
}
