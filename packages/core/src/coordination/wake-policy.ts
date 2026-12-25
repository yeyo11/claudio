import type { MeshWakePolicy, OwnDevicesWakePolicy, PermissionMode } from '@claudio/shared';

/*
 * Whether a message from another agent may start a turn in one of the person's chats
 * (docs/mesh-coordination.md, §5.3 and §5.6 of docs/plans/people-projects-mesh.md). A pure function,
 * asked before any CLI call: a refusal costs microseconds and starts nothing.
 */

/**
 * No budget is on by default (the owner's rule: a usage limit exists only as a setting the person
 * switches on). The quota guard stays: it protects the account the person pays for from Claude's own
 * limits, which Claudio does not set.
 */
export const DEFAULT_WAKE_POLICY: MeshWakePolicy = {
  mode: 'off',
  people: [],
  dailyCap: null,
  minIntervalMs: null,
  quotaGuard: 0.85,
  allowBypass: false,
};

/**
 * Messages between the person's own chats on their own devices (docs/my-devices-channel.md): on by
 * default, with no budget until the person switches one on (suggested: 50 a day, 2 minutes). What stays
 * on is what never counts use: a busy chat, `bypassPermissions`, a free run slot, the account quota.
 */
export const DEFAULT_OWN_DEVICES_WAKE_POLICY: OwnDevicesWakePolicy = {
  mode: 'wake',
  dailyCap: null,
  minIntervalMs: null,
  allowBypass: false,
};

/**
 * Where the chat is. `idle`: a live process between turns, which takes a stdin line; `no-process`:
 * none, a wake respawns it with `--resume`; `busy` and `starting`: a turn runs or is about to, and a
 * message written now would be absorbed into it; `leaving`: its process is on its way out; `gone`:
 * the chat no longer exists here.
 */
export type WakeChatState = 'idle' | 'no-process' | 'busy' | 'starting' | 'leaving' | 'gone';

export interface WakeInput {
  policy: MeshWakePolicy;
  sender: {
    person: string;
    /** A member of the chat's shared project, by its membership chain */
    member: boolean;
    /** The signing device was revoked */
    revoked: boolean;
  };
  /** The sender is the recipient person, on another of their devices: a member, and listed, by definition */
  ownDevice: boolean;
  /**
   * The person's policy for their own devices, which decides an `ownDevice` message instead of `policy`;
   * {@link DEFAULT_OWN_DEVICES_WAKE_POLICY} when not given. `wokenToday` then counts own-device wakes only
   */
  ownDevices?: OwnDevicesWakePolicy;
  chat: { state: WakeChatState; permissionMode: PermissionMode };
  /** Messages already waiting for this chat ahead of this one: they go first */
  queuedAhead: number;
  /** Turns woken today for the recipient person */
  wokenToday: number;
  /** Milliseconds since this chat was last woken; null if never */
  sinceLastWakeMs: number | null;
  /**
   * Whether a run slot is free for a respawn, asked without taking one and as a worker's start, so a
   * refused wake neither holds a place for itself nor ends another chat's warm process. Read only
   * when the chat has no process.
   */
  admission: { room: boolean; reason?: string };
  /**
   * The account the turn would run on: `chat.account` for a live process, the one the project's
   * rotation would pick now for a respawn. `utilization` 0..1, null when unknown; `out` when it is
   * at its limit.
   */
  quota: { account: string | null; utilization: number | null; out: boolean };
}

/**
 * `reject`: never delivered; `queue`: kept in the inbox and asked again later; `wake`: delivered now
 * as a turn of its own (`respawn` when the chat has no process). `retryInMs` says when asking again
 * can change the answer by time alone.
 */
export type WakeDecision =
  | { action: 'reject'; reason: WakeRejectReason }
  | { action: 'queue'; reason: WakeQueueReason; retryInMs?: number }
  | { action: 'wake'; respawn: boolean };

export type WakeRejectReason = 'revoked' | 'not-member' | 'not-listed' | 'chat-gone';
export type WakeQueueReason = 'policy-off' | 'bypass' | 'busy' | 'queued-ahead' | 'daily-cap' | 'interval' | 'no-slot' | 'quota';

/**
 * The order is the order of the checks: who sent it, whether the person lets them wake this chat,
 * whether the chat can take a turn now, then the budgets.
 */
export function decideWake(input: WakeInput): WakeDecision {
  const { sender, chat } = input;
  if (sender.revoked) return { action: 'reject', reason: 'revoked' };
  if (!sender.member && !input.ownDevice) return { action: 'reject', reason: 'not-member' };
  if (chat.state === 'gone') return { action: 'reject', reason: 'chat-gone' };
  // The person's own devices go by their own policy, never by what they let other people do
  const own = input.ownDevice ? (input.ownDevices ?? DEFAULT_OWN_DEVICES_WAKE_POLICY) : null;
  const policy: Pick<MeshWakePolicy, 'dailyCap' | 'minIntervalMs' | 'quotaGuard' | 'allowBypass'> = own ? { ...own, quotaGuard: DEFAULT_WAKE_POLICY.quotaGuard } : input.policy;
  // `off` keeps the message for the agent to read (`mesh_inbox`, `own_read`), and never starts a turn for it
  if (own ? own.mode === 'off' : input.policy.mode === 'off') return { action: 'queue', reason: 'policy-off' };
  if (!own && input.policy.mode === 'listed' && !input.policy.people.includes(sender.person)) return { action: 'reject', reason: 'not-listed' };
  // Third-party text never reaches a chat that runs every tool unasked, unless the person said so
  if (chat.permissionMode === 'bypassPermissions' && !policy.allowBypass) return { action: 'queue', reason: 'bypass' };
  // Never written into a running turn, which would absorb it at its next tool result
  if (chat.state === 'busy' || chat.state === 'starting' || chat.state === 'leaving') return { action: 'queue', reason: 'busy' };
  if (input.queuedAhead > 0) return { action: 'queue', reason: 'queued-ahead' };
  // The budgets count only once the person switched them on
  if (policy.dailyCap !== null && input.wokenToday >= policy.dailyCap) return { action: 'queue', reason: 'daily-cap' };
  if (policy.minIntervalMs !== null && input.sinceLastWakeMs !== null && input.sinceLastWakeMs < policy.minIntervalMs) {
    return { action: 'queue', reason: 'interval', retryInMs: policy.minIntervalMs - input.sinceLastWakeMs };
  }
  const respawn = chat.state === 'no-process';
  if (respawn && !input.admission.room) return { action: 'queue', reason: 'no-slot' };
  if (input.quota.out || (input.quota.utilization !== null && input.quota.utilization >= policy.quotaGuard)) return { action: 'queue', reason: 'quota' };
  return { action: 'wake', respawn };
}
