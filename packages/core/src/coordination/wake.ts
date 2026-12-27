import { randomUUID } from 'node:crypto';
import type { MeshInboxMessage, MeshWakePolicy, OwnDevicesWakePolicy, PermissionMode } from '@claudio/shared';
import { ClockSkewError, type HybridClock } from './hlc.ts';
import type { MeshInbox, MeshOutbox } from './inbox.ts';
import { meshEnvelope } from './envelope.ts';
import { COORDINATION_VERSION, MY_SPACE_PROJECT, type MeshSigner, type MeshTransport, type ReceivedMessage, type WakeMessage } from './transport.ts';
import { CHAT_WIDE_QUEUE_REASONS, decideWake, type WakeChatState, type WakeDecision, type WakeRole } from './wake-policy.ts';

/*
 * Messages between agents, both ways (docs/mesh-coordination.md). Sending: the outbox keeps each
 * message until the recipient's core acks it, and sends it again on every new session. Receiving:
 * the inbox keeps it under its id (a resend is recognised), the wake policy decides, and an allowed
 * message is handed to the chat as a turn of its own through `ChatManager.sendMessage`, the person's
 * own path, under the same id. Never into a running turn.
 */

/** What the wake policy reads of a chat, from the chat manager, without changing anything */
export interface WakeChatView {
  state: WakeChatState;
  permissionMode: PermissionMode;
  /** What the chat is, for `WAKE_ROLE_TABLE` (wake-policy.ts) */
  role: WakeRole;
  /** Its shell runs any command unasked */
  anyCommand: boolean;
  /** Asked without taking a slot, as a worker's start; meaningful when `state` is `no-process` */
  admission: { room: boolean; reason?: string };
  /** The account the turn would run on, and how much of it is used */
  quota: { account: string | null; utilization: number | null; out: boolean };
}

export interface WakeHost {
  /** Null when the chat does not exist on this device */
  view(chatId: string): WakeChatView | null;
  /**
   * Hands the envelope to the chat as a message from another agent, under `messageId`, and starts its
   * turn. Throws when the chat cannot take it now (it became busy, or a slot was taken meanwhile).
   */
  deliver(chatId: string, text: string, messageId: string, words: string): void;
  /**
   * Whether a person drives the chat, for a chat on this device; null when it is not here. What a
   * message between two chats of this device is judged by when its channel did not say (M2)
   */
  drivenByPerson?(chatId: string): boolean | null;
}

export interface WakeDeps {
  transport: MeshTransport;
  clock: HybridClock;
  inbox: MeshInbox;
  outbox: MeshOutbox;
  host: WakeHost;
  /** The recipient's wake policy for this chat of a shared project */
  policy: (chatId: string, project: string) => MeshWakePolicy;
  /** The person's policy for messages from their own chats on their other devices (`ownDevices`); its default when absent */
  ownPolicy?: () => OwnDevicesWakePolicy;
  /** Whether `person` is a member of `project`, by its membership chain */
  member: (project: string, person: string) => boolean;
  /** Whether the device was revoked */
  revoked: (device: string) => boolean;
  /** A chat's inbox rows changed: a message arrived, or one was delivered or refused */
  changed?: (chatId: string) => void;
  /** A message reached the inbox for the first time, before the policy is asked */
  received?: (message: WakeMessage, signer: MeshSigner) => void;
  /** Wall clock in ms */
  now?: () => number;
  /** How often waiting messages are asked about again while any wait */
  tickMs?: number;
}

/** What one evaluation did with the last message of a chat's queue it asked about */
export type WakeOutcome = { message: MeshInboxMessage; decision: WakeDecision } | null;

const iso = (ms: number): string => new Date(ms).toISOString();

/** Local midnight of the day `ms` falls in: the daily cap counts from it */
function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export class WakeService {
  private readonly unsubscribe: Array<() => void> = [];
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private ticker: NodeJS.Timeout | null = null;

  constructor(private readonly deps: WakeDeps) {
    this.unsubscribe.push(deps.transport.onMessage((received) => this.receive(received)));
    // A peer is back: what it never acked goes out again
    this.unsubscribe.push(deps.transport.onSession((peer) => void this.flush(peer.person)));
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private get self(): MeshSigner {
    return this.deps.transport.self;
  }

  /**
   * Sends a message to another person's chat, or to one on another of this person's devices. Kept in
   * the outbox first, so a failed send is sent again on the next session. `acked` when the
   * recipient's core has it in its inbox; delivery to the agent is the recipient's to decide.
   */
  async send(input: { project: string; to: { person: string; chat: string }; from: { chat: string; agent: string | null }; text: string; id?: string }): Promise<{ id: string; acked: boolean }> {
    const message: WakeMessage = {
      v: COORDINATION_VERSION,
      type: 'wake',
      id: input.id ?? randomUUID(),
      project: input.project,
      to: input.to,
      from: input.from,
      text: input.text,
      hlc: this.deps.clock.now(),
    };
    this.deps.outbox.put(message, iso(this.now()));
    const sent = await this.attempt(message);
    const id = sent ?? message.id;
    this.deps.outbox.answered(message.id, id);
    return { id, acked: sent !== null };
  }

  /** Sends again every message not acked yet, to one recipient or to all */
  async flush(recipient?: string): Promise<void> {
    for (const { message } of this.deps.outbox.pending(recipient)) await this.attempt(message);
  }

  /** The id the message travels under once acked (the transport's own when it names one), or null */
  private async attempt(message: WakeMessage): Promise<string | null> {
    this.deps.outbox.sent(message.id, iso(this.now()));
    let named: string | void;
    try {
      named = await this.deps.transport.send({ person: message.to.person }, message);
    } catch {
      return null;
    }
    this.deps.outbox.acked(message.id, iso(this.now()));
    return named ?? message.id;
  }

  /**
   * A message arrived. It is in the inbox when this returns, which is when the transport acks it; a
   * throw here leaves it unacked, and the sender sends it again.
   */
  receive({ message, signer }: ReceivedMessage): void {
    if (message.type !== 'wake' || message.v !== COORDINATION_VERSION) return;
    if (message.to.person !== this.self.person) return;
    try {
      this.deps.clock.receive(message.hlc);
    } catch (err) {
      // Acked and dropped: a clock that far ahead would be refused on every resend too
      if (err instanceof ClockSkewError) return;
      throw err;
    }
    const { duplicate } = this.deps.inbox.receive(message, signer, iso(this.now()));
    if (duplicate) return;
    this.deps.received?.(message, signer);
    this.evaluate(message.to.chat);
    this.deps.changed?.(message.to.chat);
  }

  /** The chat finished a turn: what waits for it is asked about again */
  idle(chatId: string): void {
    this.evaluate(chatId);
  }

  /** Asks the policy again for every chat with a message waiting */
  tick(): void {
    for (const chatId of this.deps.inbox.chatsWithQueued()) this.evaluate(chatId);
  }

  /**
   * Decides the head of the chat's queue, and the ones behind it while the head is refused for good or
   * waits for a reason of its own (`CHAT_WIDE_QUEUE_REASONS`). At most one message is delivered: it
   * starts a turn, and the next waits for the chat to be idle again.
   */
  evaluate(chatId: string): WakeOutcome {
    const queued = this.deps.inbox.queued(chatId);
    let outcome: WakeOutcome = null;
    let moved = false;
    for (const message of queued) {
      const decision = this.decide(message);
      outcome = { message, decision };
      if (decision.action === 'reject') {
        this.deps.inbox.rejected(message.id, decision.reason);
        moved = true;
        continue;
      }
      if (decision.action === 'queue') {
        this.deps.inbox.waiting(message.id, decision.reason);
        this.retryLater(chatId, decision.retryInMs);
        // A verdict about this message alone leaves the next one to be asked
        if (CHAT_WIDE_QUEUE_REASONS.has(decision.reason)) break;
        continue;
      }
      outcome = { message, decision: this.deliver(chatId, message, decision) };
      moved = moved || outcome.decision.action !== 'queue';
      break;
    }
    this.arm();
    if (moved) this.deps.changed?.(chatId);
    return outcome;
  }

  private decide(message: MeshInboxMessage): WakeDecision {
    const view = this.deps.host.view(message.chatId);
    const now = this.now();
    const last = this.deps.inbox.lastWake(message.chatId);
    const sender = message.from;
    const ownDevice = sender.person.id === this.self.person;
    const ownPolicy = ownDevice ? this.deps.ownPolicy?.() : undefined;
    const run = this.deps.inbox.senderRun(message.id) ?? this.localRun(sender.device.id, sender.chat);
    return decideWake({
      policy: this.deps.policy(message.chatId, sender.project),
      sender: { person: sender.person.id, member: this.deps.member(sender.project, sender.person.id), revoked: this.deps.revoked(sender.device.id), ...(run ? { run } : {}) },
      ownDevice,
      mySpace: ownDevice && sender.project.startsWith(MY_SPACE_PROJECT),
      ...(ownPolicy ? { ownDevices: ownPolicy } : {}),
      chat: view ? { state: view.state, permissionMode: view.permissionMode, role: view.role, anyCommand: view.anyCommand } : { state: 'gone', permissionMode: 'manual', role: 'other', anyCommand: false },
      // Asked in order, and only past messages held for reasons of their own, which never wake it
      queuedAhead: 0,
      // The person's own devices have a budget of their own, which counts only their wakes
      wokenToday: ownDevice ? this.deps.inbox.wokenFromOwnSince(this.self.person, iso(dayStart(now))) : this.deps.inbox.wokenSince(this.self.person, iso(dayStart(now))),
      sinceLastWakeMs: last === null ? null : Math.max(0, now - Date.parse(last)),
      admission: view?.admission ?? { room: false },
      quota: view?.quota ?? { account: null, utilization: null, out: false },
    });
  }

  /** Who drives a sending chat of this very device, which this device can read for itself */
  private localRun(device: string, chat: string): 'person' | 'claudio' | undefined {
    if (device !== this.self.device || !chat) return undefined;
    const byPerson = this.deps.host.drivenByPerson?.(chat) ?? null;
    return byPerson === null ? undefined : byPerson ? 'person' : 'claudio';
  }

  private deliver(chatId: string, message: MeshInboxMessage, decision: WakeDecision): WakeDecision {
    try {
      this.deps.host.deliver(chatId, meshEnvelope(message.from, message.text, message.sentAt), message.id, message.text);
    } catch {
      // The chat turned busy or lost its slot between the decision and the send: it waits, as it would have
      this.deps.inbox.waiting(message.id, 'busy');
      return { action: 'queue', reason: 'busy' };
    }
    this.deps.inbox.delivered(message.id, iso(this.now()), true);
    return decision;
  }

  private retryLater(chatId: string, inMs: number | undefined): void {
    if (inMs === undefined || this.retries.has(chatId)) return;
    const timer = setTimeout(() => {
      this.retries.delete(chatId);
      this.evaluate(chatId);
    }, inMs);
    timer.unref();
    this.retries.set(chatId, timer);
  }

  /** While anything waits, the policy is asked again now and then: a slot, the quota or the day may change */
  private arm(): void {
    const waiting = this.deps.inbox.chatsWithQueued().length > 0;
    if (waiting && !this.ticker) {
      this.ticker = setInterval(() => this.tick(), this.deps.tickMs ?? 60_000);
      this.ticker.unref();
    } else if (!waiting && this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  close(): void {
    for (const off of this.unsubscribe.splice(0)) off();
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }
}
