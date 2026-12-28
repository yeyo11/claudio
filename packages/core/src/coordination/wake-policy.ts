import type { MeshWakePolicy, OwnDevicesWakePolicy, PermissionMode } from '@claudio/shared';

/*
 * Whether a message from another agent may start a turn in one of the person's chats
 * (docs/mesh-coordination.md, §5.3 and §5.6 of docs/plans/people-projects-mesh.md). A pure function,
 * asked before any CLI call: a refusal costs microseconds and starts nothing.
 */

/**
 * A shared project's policy, which decides what other people's agents may start here. The owner's
 * ruling 1: the limits on what other people can cause are on by default, with the values they always
 * had (20 woken turns a day, 10 minutes between two wakes of one chat, 10 rings of the bell per member
 * in ten minutes, 256 live claims per member), so opening waking to the members finds its budgets
 * filled in; the person may change or switch off each. Waking itself stays off until the person opens
 * it. The quota guard protects the account the person pays for from Claude's own limits.
 */
export const DEFAULT_WAKE_POLICY: MeshWakePolicy = {
  mode: 'off',
  people: [],
  dailyCap: 20,
  minIntervalMs: 10 * 60_000,
  quotaGuard: 0.85,
  allowBypass: false,
  bellRings: 10,
  claimsPerPerson: 256,
};

/**
 * Messages between the person's own chats on their own devices (docs/my-devices-channel.md): through
 * the My devices space they wake by default (through a shared project, only once that project allows it), with no budget until the person switches one on (suggested: 50 a day, 2 minutes): the
 * owner's ruling 1 leaves the person's own agents with no usage limit by default. What stays
 * on is what never counts use: a busy chat, a free run slot, the account quota, and `bypassPermissions`
 * (or a free shell) unless `allowBypass`, which a message from a chat the person drives, through the
 * space, does not need: it starts a turn as the person's own message would.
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

/**
 * What the chat is, for waking: a chat a person opened (`interactive`); a graph worker whose task still
 * runs (`worker`), whose task runs but waits between two of its own turns (`worker-between-turns`: a
 * decision on its result, its next attempt on its way, a limit's wait, its commit's hooks), whose task
 * ended (`worker-finished`), or whose coordination the person switched off
 * (`worker-tools-off`, `meshTools: false` on the task, the graph or the project); a stage of the flow;
 * the review gate's chats; what runs after the workers; the workflow engine's; or any other run Claudio
 * starts by itself (`other`: the planner, a schedule, housekeeping).
 */
export type WakeRole =
  | 'interactive'
  | 'worker'
  | 'worker-between-turns'
  | 'worker-finished'
  | 'worker-tools-off'
  | 'flow-refine'
  | 'flow-work'
  | 'flow-verify'
  | 'review'
  | 'after-workers'
  | 'workflow'
  | 'other';

/**
 * THE table of which chats another agent's message may wake (the owner's ruling 2 on H4 of the security
 * review; docs/mesh-coordination.md quotes it). `wake`: the policy goes on to decide; `inbox`: the message
 * waits in the chat's inbox, for its agent to read with `mesh_inbox` or `own_read`, and never starts a
 * turn. A turn a message started in a finished worker would be taken for the task's work; a stage's turn
 * is the stage's result; and words from other agents have no place in a verdict.
 */
export const WAKE_ROLE_TABLE: Readonly<Record<WakeRole, 'wake' | 'inbox'>> = {
  interactive: 'wake',
  worker: 'wake',
  // A turn started there would be the one the orchestrator waits for next (H1 of the 2026-12-27 review)
  'worker-between-turns': 'inbox',
  'worker-finished': 'inbox',
  'worker-tools-off': 'inbox',
  'flow-refine': 'inbox',
  'flow-work': 'inbox',
  'flow-verify': 'inbox',
  review: 'inbox',
  'after-workers': 'inbox',
  workflow: 'inbox',
  other: 'inbox',
};

export interface WakeInput {
  policy: MeshWakePolicy;
  sender: {
    person: string;
    /** A member of the chat's shared project, by its membership chain */
    member: boolean;
    /** The signing device was revoked */
    revoked: boolean;
    /**
     * Who drives the sending chat, as the sender's Claudio says: a person (`person`), or a run Claudio
     * started by itself (`claudio`: a graph's worker, a flow run, any other). Absent when the sender
     * did not say (a shared project's message, which travels as the daemon's op; a device on 0.26.1)
     */
    run?: 'person' | 'claudio';
  };
  /** The sender is the recipient person, on another of their devices: a member, and listed, by definition */
  ownDevice: boolean;
  /**
   * It came through the My devices space, which only the person's own devices read. Otherwise it came
   * through a shared project (`mesh_send`)
   */
  mySpace: boolean;
  /**
   * The person's policy for their own devices, which decides an `ownDevice` message instead of `policy`
   * (a shared project's `off` still holds for one that came through it);
   * {@link DEFAULT_OWN_DEVICES_WAKE_POLICY} when not given. `wokenToday` then counts own-device wakes only
   */
  ownDevices?: OwnDevicesWakePolicy;
  chat: {
    state: WakeChatState;
    permissionMode: PermissionMode;
    role: WakeRole;
    /** The chat's shell runs any command unasked (`Bash` whole in its allow list): waking treats it as `bypassPermissions` */
    anyCommand: boolean;
  };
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
export type WakeQueueReason = 'policy-off' | 'role' | 'sender' | 'bypass' | 'busy' | 'queued-ahead' | 'daily-cap' | 'interval' | 'no-slot' | 'quota';

/**
 * The queue verdicts that hold for every message to the chat, whoever sent it: what the chat is, whether
 * it can take a turn now, a free slot. A message waiting for one of these holds back the ones behind it,
 * which keeps them in order. Every other reason is about this one message, as who sent it, its project's
 * policy or the budget of the policy that decides it (own devices or a shared project's): a message behind
 * it may be allowed, and stopping there would leave the chat unwoken for as long as the first one waits,
 * which for `sender` or `policy-off` is for good (wake-sender-head-of-line of the 2026-12-27 review).
 */
export const CHAT_WIDE_QUEUE_REASONS: ReadonlySet<WakeQueueReason> = new Set<WakeQueueReason>(['role', 'busy', 'queued-ahead', 'no-slot']);

/**
 * The order is the order of the checks: who sent it, whether the person lets them wake this chat,
 * whether the chat can take a turn now, then the budgets.
 */
export function decideWake(input: WakeInput): WakeDecision {
  const { sender, chat } = input;
  if (sender.revoked) return { action: 'reject', reason: 'revoked' };
  if (!sender.member && !input.ownDevice) return { action: 'reject', reason: 'not-member' };
  if (chat.state === 'gone') return { action: 'reject', reason: 'chat-gone' };
  // The person's own devices go by their own policy and budgets, never by those for other people
  const own = input.ownDevice ? (input.ownDevices ?? DEFAULT_OWN_DEVICES_WAKE_POLICY) : null;
  const policy: Pick<MeshWakePolicy, 'dailyCap' | 'minIntervalMs' | 'quotaGuard' | 'allowBypass'> = own ? { ...own, quotaGuard: DEFAULT_WAKE_POLICY.quotaGuard } : input.policy;
  // `off` keeps the message for the agent to read (`mesh_inbox`, `own_read`), and never starts a turn for it
  if (own?.mode === 'off') return { action: 'queue', reason: 'policy-off' };
  // A shared project's `off` holds for the person's own chats too (the owner's ruling on M4 of the own-devices
  // review): what an agent sends there it may have taken from other members' text
  if (!input.mySpace && input.policy.mode === 'off') return { action: 'queue', reason: 'policy-off' };
  if (!own && input.policy.mode === 'listed' && !input.policy.people.includes(sender.person)) return { action: 'reject', reason: 'not-listed' };
  // Only the chats the table says: elsewhere a turn would become a task's result, a stage's, or a verdict
  if (WAKE_ROLE_TABLE[chat.role] !== 'wake') return { action: 'queue', reason: 'role' };
  // A run Claudio started never wakes a chat the person drives (the owner's ruling on M2 of the 2026-12-27
  // review): one prompt-injected worker would otherwise reach every interactive chat on every device
  if (sender.run === 'claudio' && chat.role === 'interactive') return { action: 'queue', reason: 'sender' };
  // Another agent's words never start a turn in a chat that runs any command unasked, whether by
  // `bypassPermissions` or by `Bash` whole in its allow list (the owner's ruling 3), unless the person
  // said so with that one switch. The envelope frames the text, but framing is advice to the model.
  // A chat the person drives, writing through the My devices space, which no one else reads or writes,
  // is the person's own agent: its message starts a turn as the person's would (the owner's test of
  // 0.27.0, where every chat of his runs unasked and `own_send` woke none of them)
  const personsOwn = input.mySpace && sender.run === 'person';
  if ((chat.permissionMode === 'bypassPermissions' || chat.anyCommand) && !policy.allowBypass && !personsOwn) return { action: 'queue', reason: 'bypass' };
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
