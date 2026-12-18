import type { PlacedTaskStatus, PlaceTaskRequest } from '@claudio/shared';
import type { PlacementDecision } from './policy.ts';

/*
 * What the orchestrator asks of placement (docs/mesh-placement.md). It knows nothing of the mesh:
 * the entry side behind this interface finds the devices, asks them through the gateway and moves
 * the branch through the project's remote.
 */

export interface PlaceQuery {
  /** The graph's directory: its checkout names the project's remote */
  cwd: string;
  /** The task's `device`, when the graph spec pins it */
  pinned: string | null;
  /** Merging the task's dependencies left a conflict in its worktree, which a worker here resolves */
  mergePending: boolean;
}

export interface RemoteStart {
  placementId: string;
  device: string;
  /** The task's worktree here: its head is the base that is pushed */
  worktree: string;
  orchestration: PlaceTaskRequest['orchestration'];
  task: PlaceTaskRequest['task'];
}

export interface TaskPlacer {
  /** This device's placement setting: off, only a pinned task asks anything */
  enabled(): boolean;
  decide(query: PlaceQuery): Promise<PlacementDecision>;
  /** Pushes the base and has the device take the task; answers its status there and the base pushed */
  start(start: RemoteStart): Promise<{ status: PlacedTaskStatus; baseCommit: string }>;
  status(device: string, placementId: string): Promise<PlacedTaskStatus>;
  /** Has the device push the result, fetches it and moves the task's branch here to it */
  deliver(device: string, placementId: string, worktree: string): Promise<{ commit: string }>;
  stop(device: string, placementId: string): Promise<void>;
  /** The reason a failed call means the device is gone for this task (off, revoked, the task unknown there); null when it may answer later */
  lost(error: unknown): string | null;
  /** The name a device goes by, for messages */
  nameOf(device: string): string;
}
