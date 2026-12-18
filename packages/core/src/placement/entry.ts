import { errorMessage, isRecord, type MyDevice, type PlacedTaskDelivery, type PlacedTaskStatus, type PlacementCapacity, type PlacementProbe } from '@claudio/shared';
import type { ForwardClient } from '../mesh/forward.ts';
import { readJsonAnswer } from '../mesh/device-views.ts';
import { MeshError, type MeshPresence } from '../mesh/protocol.ts';
import { dropRefs, fastForward, fetchRef, headOf, originUrl, placementRef, pushRef } from './git.ts';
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

const isStatus = (value: unknown): value is PlacedTaskStatus =>
  isRecord(value) && typeof value.placementId === 'string' && typeof value.orchestrationId === 'string' && typeof value.status === 'string' && typeof value.costUsd === 'number';

function capacityOf(presence: MeshPresence | undefined): PlacementCapacity | null {
  const c = presence?.capacity;
  return c ? { cpus: c.cpus, load1: c.load1, memTotalBytes: c.memTotalBytes, memAvailableBytes: c.memAvailableBytes, runSlots: c.runSlots, runsActive: c.runsActive } : null;
}

export interface PlacementEntryOptions {
  settings: PlacementSettingsStore;
  /** This device and the person's others (`GET /me/devices`), and the daemon's presence with each one's capacity */
  devices(): Promise<{ devices: MyDevice[]; presence: MeshPresence[] }>;
  transport: DeviceTransport;
  /** This device's own reading, taken now */
  selfCapacity(): PlacementCapacity;
  log?(message: string): void;
}

export class PlacementEntry implements TaskPlacer {
  /** Names of the devices last listed, for messages about a device that has gone since */
  private readonly names = new Map<string, string>();
  private selfName = 'this device';

  constructor(private readonly opts: PlacementEntryOptions) {}

  enabled(): boolean {
    return this.opts.settings.enabled;
  }

  nameOf(device: string): string {
    return this.names.get(device) ?? device.slice(0, 12);
  }

  async decide(query: PlaceQuery): Promise<PlacementDecision> {
    const pinned = query.pinned?.trim() || null;
    let listing: { devices: MyDevice[]; presence: MeshPresence[] };
    try {
      listing = await this.opts.devices();
    } catch (error) {
      if (!this.enabled()) return pinned ? this.off() : { kind: 'here', reason: 'placement is off' };
      return pinned ? { kind: 'refused', code: 'mesh-unavailable', reason: `your devices cannot be reached: ${errorMessage(error)}` } : { kind: 'here', reason: 'the mesh is not running' };
    }
    const candidates = this.candidates(listing);
    if (!this.enabled()) {
      // A task pinned to this device runs here, placement or not
      const target = pinned ? resolvePinned(candidates, pinned) : null;
      return target && 'self' in target && target.self ? { kind: 'here', reason: 'pinned to this device' } : pinned ? this.off() : { kind: 'here', reason: 'placement is off' };
    }
    const target = pinned ? resolvePinned(candidates, pinned) : null;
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
    await Promise.all(
      ask.map(async (candidate) => {
        try {
          const probe = await this.get<PlacementProbe>(candidate.device, `/api/placement/probe?remote=${encodeURIComponent(remote)}`);
          candidate.accepts = probe.accepts === true;
          candidate.clone = probe.clone === true;
          if (isRecord(probe.capacity)) candidate.capacity = probe.capacity;
        } catch (error) {
          this.opts.log?.(`placement: ${candidate.name} did not answer the probe: ${errorMessage(error)}`);
        }
      }),
    );
    return choosePlacement(candidates, { pinned });
  }

  async start(start: RemoteStart): Promise<{ status: PlacedTaskStatus; baseCommit: string }> {
    const remote = await originUrl(start.worktree);
    if (!remote) throw new Error("the project's checkout has no origin remote");
    const baseCommit = await headOf(start.worktree);
    await pushRef(start.worktree, baseCommit, placementRef(start.placementId, 'base'));
    const status = await this.post(start.device, '/api/placement/tasks', {
      placementId: start.placementId,
      remote,
      baseCommit,
      fromName: this.selfName,
      orchestration: start.orchestration,
      task: start.task,
    });
    if (!isStatus(status)) throw new Error(`${this.nameOf(start.device)} answered the task with something else than its status`);
    return { status, baseCommit };
  }

  async status(device: string, placementId: string): Promise<PlacedTaskStatus> {
    const status = await this.get<unknown>(device, `/api/placement/tasks/${placementId}`);
    if (!isStatus(status)) throw new Error(`${this.nameOf(device)} answered the task's status with something else`);
    return status;
  }

  async deliver(device: string, placementId: string, worktree: string): Promise<{ commit: string }> {
    const delivery = (await this.post(device, `/api/placement/tasks/${placementId}/deliver`)) as Partial<PlacedTaskDelivery> | null;
    const ref = placementRef(placementId, 'result');
    const commit = await fetchRef(worktree, ref);
    if (delivery?.commit !== commit) throw new Error(`the result on the remote (${commit.slice(0, 12)}) is not the one ${this.nameOf(device)} pushed`);
    await fastForward(worktree, commit);
    // The refs did their job; one left behind is removed by the next delivery's clean-up at the latest
    void dropRefs(worktree, [ref, placementRef(placementId, 'base')], true);
    return { commit };
  }

  async stop(device: string, placementId: string): Promise<void> {
    await this.post(device, `/api/placement/tasks/${placementId}/stop`);
  }

  lost(error: unknown): string | null {
    if (error instanceof MeshError && GONE[error.reason]) return GONE[error.reason] ?? null;
    if (error instanceof PlacementRemoteError && error.status === 404) return 'no longer knows the task';
    return null;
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
