import type { DatabaseSync } from 'node:sqlite';
import type { MeshInboxMessage, MeshInboxState, RemoteAgentEnd } from '@claudio/shared';
import { prepared } from '../db.ts';
import { hlcIso, isHlc } from './hlc.ts';
import { COORDINATION_VERSION, type MeshSigner, type WakeMessage } from './transport.ts';

/*
 * The inbox and the outbox of messages between agents, as rows (docs/mesh-coordination.md). Rows,
 * not a JSON document: they accumulate, and the wake policy counts them.
 */

interface InboxRow {
  id: string;
  chat_id: string;
  project: string;
  recipient: string;
  sender_person: string;
  sender_person_name: string;
  sender_device: string;
  sender_device_name: string;
  sender_chat: string;
  sender_agent: string | null;
  text: string;
  sent_hlc: string;
  sent_at: string;
  received_at: string;
  state: string;
  reason: string | null;
  delivered_at: string | null;
  woke: number;
  /** The private space's scope a message came through; null for a shared project's */
  scope: string | null;
  /** Who drives the sending chat (`person`, `claudio`), when the channel said; null otherwise and on rows from before */
  sender_run: string | null;
}

const STATES: readonly MeshInboxState[] = ['queued', 'delivered', 'rejected', 'undelivered'];

function remoteOf(r: InboxRow): RemoteAgentEnd {
  return {
    kind: 'remote',
    person: { id: r.sender_person, name: r.sender_person_name },
    device: { id: r.sender_device, name: r.sender_device_name },
    agent: r.sender_agent,
    chat: r.sender_chat,
    project: r.project,
  };
}

function messageOf(r: InboxRow): MeshInboxMessage {
  return {
    id: r.id,
    chatId: r.chat_id,
    from: remoteOf(r),
    text: r.text,
    state: STATES.find((s) => s === r.state) ?? 'queued',
    reason: r.reason,
    sentAt: r.sent_at,
    receivedAt: r.received_at,
    deliveredAt: r.delivered_at,
    woke: r.woke === 1,
  };
}

export class MeshInbox {
  constructor(private readonly sql: DatabaseSync) {}

  /**
   * Keeps a message that arrived. `duplicate` when its id is already here: delivery is at least once,
   * and a resend after a lost ack must not reach the agent twice.
   */
  receive(message: WakeMessage, signer: MeshSigner, at: string, scope: string | null = null): { duplicate: boolean; message: MeshInboxMessage } {
    const known = this.get(message.id);
    if (known) return { duplicate: true, message: known };
    prepared(
      this.sql,
      `INSERT INTO mesh_inbox (id, chat_id, project, recipient, sender_person, sender_person_name, sender_device, sender_device_name, sender_chat, sender_agent, text, sent_hlc, sent_at, received_at, state, scope, sender_run)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
    ).run(
      message.id,
      message.to.chat,
      message.project,
      message.to.person,
      signer.person,
      signer.personName,
      signer.device,
      signer.deviceName,
      message.from.chat,
      message.from.agent,
      message.text,
      JSON.stringify(message.hlc),
      hlcIso(message.hlc),
      at,
      scope,
      message.from.run ?? null,
    );
    const stored = this.get(message.id);
    if (!stored) throw new Error(`the inbox lost message ${message.id}`);
    return { duplicate: false, message: stored };
  }

  get(id: string): MeshInboxMessage | null {
    const row = prepared(this.sql, 'SELECT * FROM mesh_inbox WHERE id = ?').get(id) as InboxRow | undefined;
    return row ? messageOf(row) : null;
  }

  /**
   * Who sent the message a chat was given under this id, from Claudio's own record. The card reads it
   * here, never from the text: a person could type a header, and the envelope's is Claudio's words for the model.
   */
  sender(id: string): RemoteAgentEnd | null {
    const row = prepared(this.sql, 'SELECT * FROM mesh_inbox WHERE id = ?').get(id) as InboxRow | undefined;
    return row ? remoteOf(row) : null;
  }

  /** Who drives the chat that sent the message, as its channel said; undefined when it did not */
  senderRun(id: string): 'person' | 'claudio' | undefined {
    const row = prepared(this.sql, 'SELECT sender_run FROM mesh_inbox WHERE id = ?').get(id) as { sender_run: string | null } | undefined;
    return row?.sender_run === 'person' || row?.sender_run === 'claudio' ? row.sender_run : undefined;
  }

  /** A chat's waiting messages, in the order they arrived */
  queued(chatId: string): MeshInboxMessage[] {
    const rows = prepared(this.sql, "SELECT * FROM mesh_inbox WHERE chat_id = ? AND state = 'queued' ORDER BY rowid").all(chatId) as unknown as InboxRow[];
    return rows.map(messageOf);
  }

  /**
   * The person's chats with messages waiting, and who sent them: what the chats list and the composer's
   * fold read (`GET /mesh/inbox/waiting`). The senders are distinct, in the order their first message
   * arrived; the chats are in the order their first waiting message did.
   */
  waitingByChat(): Array<{ chatId: string; count: number; from: Array<{ person: string; name: string }> }> {
    const rows = prepared(this.sql, "SELECT chat_id, sender_person, sender_person_name FROM mesh_inbox WHERE state = 'queued' ORDER BY rowid").all() as Array<{
      chat_id: string;
      sender_person: string;
      sender_person_name: string;
    }>;
    const chats = new Map<string, { chatId: string; count: number; from: Array<{ person: string; name: string }> }>();
    for (const r of rows) {
      const chat = chats.get(r.chat_id) ?? { chatId: r.chat_id, count: 0, from: [] };
      chat.count += 1;
      if (!chat.from.some((f) => f.person === r.sender_person)) chat.from.push({ person: r.sender_person, name: r.sender_person_name });
      chats.set(r.chat_id, chat);
    }
    return [...chats.values()];
  }

  /** The chats with a message waiting */
  chatsWithQueued(): string[] {
    const rows = prepared(this.sql, "SELECT DISTINCT chat_id FROM mesh_inbox WHERE state = 'queued'").all() as Array<{ chat_id: string }>;
    return rows.map((r) => r.chat_id);
  }

  /** Every message of a chat, newest last: what `mesh_inbox` lists */
  list(chatId: string, limit = 50): MeshInboxMessage[] {
    const rows = prepared(this.sql, 'SELECT * FROM (SELECT rowid AS r, * FROM mesh_inbox WHERE chat_id = ? ORDER BY rowid DESC LIMIT ?) ORDER BY r').all(chatId, limit) as unknown as InboxRow[];
    return rows.map(messageOf);
  }

  /** Why a message still waits, as the policy said last */
  waiting(id: string, reason: string): void {
    prepared(this.sql, "UPDATE mesh_inbox SET reason = ? WHERE id = ? AND state = 'queued'").run(reason, id);
  }

  delivered(id: string, at: string, woke: boolean): void {
    prepared(this.sql, "UPDATE mesh_inbox SET state = 'delivered', reason = NULL, delivered_at = ?, woke = ? WHERE id = ? AND state = 'queued'").run(at, woke ? 1 : 0, id);
  }

  rejected(id: string, reason: string): void {
    prepared(this.sql, "UPDATE mesh_inbox SET state = 'rejected', reason = ? WHERE id = ? AND state = 'queued'").run(reason, id);
  }

  undelivered(id: string, reason: string): void {
    prepared(this.sql, "UPDATE mesh_inbox SET state = 'undelivered', reason = ? WHERE id = ? AND state = 'queued'").run(reason, id);
  }

  /** Turns woken for a recipient person since `since` (ISO): the daily cap counts from local midnight */
  wokenSince(recipient: string, since: string): number {
    const row = prepared(this.sql, 'SELECT COUNT(*) AS n FROM mesh_inbox WHERE recipient = ? AND woke = 1 AND delivered_at >= ?').get(recipient, since) as { n: number } | undefined;
    return row?.n ?? 0;
  }

  /** Turns woken since `since` by the person's own chats on their other devices: what `ownDevices.dailyCap` counts */
  wokenFromOwnSince(recipient: string, since: string): number {
    const row = prepared(this.sql, 'SELECT COUNT(*) AS n FROM mesh_inbox WHERE recipient = ? AND sender_person = ? AND woke = 1 AND delivered_at >= ?').get(recipient, recipient, since) as
      | { n: number }
      | undefined;
    return row?.n ?? 0;
  }

  /** A chat's messages from the private space of one repository (docs/my-devices-channel.md), newest last */
  ofScope(chatId: string, scope: string, limit = 50): MeshInboxMessage[] {
    const rows = prepared(this.sql, 'SELECT * FROM (SELECT rowid AS r, * FROM mesh_inbox WHERE chat_id = ? AND scope = ? ORDER BY rowid DESC LIMIT ?) ORDER BY r').all(chatId, scope, limit) as unknown as InboxRow[];
    return rows.map(messageOf);
  }

  /** When a chat was last woken, ISO, or null */
  lastWake(chatId: string): string | null {
    const row = prepared(this.sql, 'SELECT MAX(delivered_at) AS at FROM mesh_inbox WHERE chat_id = ? AND woke = 1').get(chatId) as { at: string | null } | undefined;
    return row?.at ?? null;
  }
}

interface OutboxRow {
  id: string;
  recipient: string;
  message: string;
  attempts: number;
}

/** A message a chat sent, as its outbox row keeps it: what the chat card's delivery word is read from */
export interface OutboxEntry {
  /** The id `mesh_send` answered: the daemon's own when the log held it at once, else the row's */
  id: string;
  message: WakeMessage;
  createdAt: string;
  ackedAt: string | null;
}

/** A stored message read back, or null when the row is not one this version wrote */
function wakeOf(json: string): WakeMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Partial<WakeMessage>;
  if (v.v !== COORDINATION_VERSION || v.type !== 'wake' || typeof v.id !== 'string' || typeof v.text !== 'string' || !isHlc(v.hlc)) return null;
  return v as WakeMessage;
}

export class MeshOutbox {
  constructor(private readonly sql: DatabaseSync) {}

  /** Keeps a message until the recipient acks it; the same id twice is kept once */
  put(message: WakeMessage, at: string): void {
    prepared(this.sql, 'INSERT OR IGNORE INTO mesh_outbox (id, recipient, message, created_at, chat_id) VALUES (?, ?, ?, ?, ?)').run(
      message.id,
      message.to.person,
      JSON.stringify(message),
      at,
      message.from.chat,
    );
  }

  /** The id `mesh_send` answered for the row, kept once: a later resend does not change what the transcript holds */
  answered(id: string, answeredId: string): void {
    prepared(this.sql, 'UPDATE mesh_outbox SET answered_id = ? WHERE id = ? AND answered_id IS NULL').run(answeredId, id);
  }

  /** What a chat sent, newest first */
  ofChat(chatId: string, limit = 50): OutboxEntry[] {
    const rows = prepared(this.sql, 'SELECT id, answered_id, message, created_at, acked_at FROM mesh_outbox WHERE chat_id = ? ORDER BY rowid DESC LIMIT ?').all(chatId, limit) as Array<{
      id: string;
      answered_id: string | null;
      message: string;
      created_at: string;
      acked_at: string | null;
    }>;
    return rows.flatMap((r) => {
      const message = wakeOf(r.message);
      return message ? [{ id: r.answered_id ?? r.id, message, createdAt: r.created_at, ackedAt: r.acked_at }] : [];
    });
  }

  sent(id: string, at: string): void {
    prepared(this.sql, 'UPDATE mesh_outbox SET attempts = attempts + 1, last_sent_at = ? WHERE id = ?').run(at, id);
  }

  acked(id: string, at: string): void {
    prepared(this.sql, 'UPDATE mesh_outbox SET acked_at = ? WHERE id = ? AND acked_at IS NULL').run(at, id);
  }

  /** What still waits for an ack, oldest first; for one recipient when given */
  pending(recipient?: string): Array<{ message: WakeMessage; attempts: number }> {
    const rows = (
      recipient === undefined
        ? prepared(this.sql, 'SELECT id, recipient, message, attempts FROM mesh_outbox WHERE acked_at IS NULL ORDER BY rowid').all()
        : prepared(this.sql, 'SELECT id, recipient, message, attempts FROM mesh_outbox WHERE acked_at IS NULL AND recipient = ? ORDER BY rowid').all(recipient)
    ) as unknown as OutboxRow[];
    return rows.flatMap((r) => {
      const message = wakeOf(r.message);
      return message ? [{ message, attempts: r.attempts }] : [];
    });
  }

  /** Drops acked rows older than `before` (ISO) */
  prune(before: string): void {
    prepared(this.sql, 'DELETE FROM mesh_outbox WHERE acked_at IS NOT NULL AND acked_at < ?').run(before);
  }
}
