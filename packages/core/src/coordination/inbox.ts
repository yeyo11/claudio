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
  receive(message: WakeMessage, signer: MeshSigner, at: string): { duplicate: boolean; message: MeshInboxMessage } {
    const known = this.get(message.id);
    if (known) return { duplicate: true, message: known };
    prepared(
      this.sql,
      `INSERT INTO mesh_inbox (id, chat_id, project, recipient, sender_person, sender_person_name, sender_device, sender_device_name, sender_chat, sender_agent, text, sent_hlc, sent_at, received_at, state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued')`,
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

  /** A chat's waiting messages, in the order they arrived */
  queued(chatId: string): MeshInboxMessage[] {
    const rows = prepared(this.sql, "SELECT * FROM mesh_inbox WHERE chat_id = ? AND state = 'queued' ORDER BY rowid").all(chatId) as unknown as InboxRow[];
    return rows.map(messageOf);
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
    prepared(this.sql, 'INSERT OR IGNORE INTO mesh_outbox (id, recipient, message, created_at) VALUES (?, ?, ?, ?)').run(message.id, message.to.person, JSON.stringify(message), at);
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
