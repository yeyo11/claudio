import type { DatabaseSync } from 'node:sqlite';
import { isRecord, type MyDevicesRetention } from '@claudio/shared';
import { prepared } from '../db.ts';
import type { MeshMineOp } from './protocol.ts';

/*
 * The ops of the private space as the core keeps them (docs/my-devices-channel.md): rows, read from a
 * cursor per author and never folded whole, so a log that grows without retention costs a query, not
 * memory. The daemon's log is the record; these rows are what this core read of it.
 */

/** Every bound on an op's payload the core holds a reader to: one item's size, never how many */
export const MAX_TEXT = 32 * 1024;
export const MAX_PAYLOAD_BYTES = 64 * 1024;
export const MAX_CHAT_ID = 256;
export const MAX_TOPIC = 200;
const MAX_AGENT = 256;
const OP = /^[0-9a-f]{64}$/;

/**
 * What an op carries, opened: the core's own JSON, which the daemon never reads. A kind this version does
 * not know is kept as `other`, so a newer device's op is stored and forwarded rather than refused.
 */
export type MinePayload =
  | { kind: 'post'; text: string; agent: string | null }
  | { kind: 'reply'; to: string; text: string; agent: string | null }
  /** `run`: who drives the sending chat, as its device said (M2 of the 2026-12-27 review); absent from devices that did not */
  | { kind: 'message'; toChat: string; toDevice: string; text: string; agent: string | null; run?: 'person' | 'claudio' }
  | { kind: 'note'; text: string; agent: string | null }
  | { kind: 'ack'; message: string }
  | { kind: 'claim'; topic: string }
  | { kind: 'release'; topic: string }
  | { kind: 'other' };

export const PAYLOAD_VERSION = 1;

const str = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

export function isTopic(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length >= 1 && value.length <= MAX_TOPIC && !/\p{Cc}/u.test(value);
}

function agentOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_AGENT && !/\p{Cc}/u.test(value) ? value : null;
}

/** An op's payload as this version reads it; null for one that is not the core's JSON or breaks a bound */
export function parsePayload(json: string): MinePayload | null {
  if (Buffer.byteLength(json, 'utf8') > MAX_PAYLOAD_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(raw) || typeof raw.kind !== 'string') return null;
  const text = str(raw.text, MAX_TEXT) ? raw.text : null;
  switch (raw.kind) {
    case 'post':
      return text === null ? null : { kind: 'post', text, agent: agentOf(raw.agent) };
    case 'reply':
      return text === null || typeof raw.to !== 'string' || !OP.test(raw.to) ? null : { kind: 'reply', to: raw.to, text, agent: agentOf(raw.agent) };
    case 'message':
      return text === null || !str(raw.toChat, MAX_CHAT_ID) || !str(raw.toDevice, MAX_CHAT_ID)
        ? null
        : { kind: 'message', toChat: raw.toChat, toDevice: raw.toDevice, text, agent: agentOf(raw.agent), ...(raw.run === 'person' || raw.run === 'claudio' ? { run: raw.run } : {}) };
    case 'note':
      return text === null ? null : { kind: 'note', text, agent: agentOf(raw.agent) };
    case 'ack':
      return typeof raw.message === 'string' && OP.test(raw.message) ? { kind: 'ack', message: raw.message } : null;
    case 'claim':
    case 'release':
      return isTopic(raw.topic) ? { kind: raw.kind, topic: raw.topic } : null;
    default:
      return { kind: 'other' };
  }
}

/** One row as the views read it */
export interface MineRow {
  scope: string;
  device: string;
  seq: number;
  op: string;
  atMs: number;
  chat: string | null;
  kind: string;
  ref: string | null;
  payload: MinePayload;
}

interface Row {
  scope: string;
  device: string;
  seq: number;
  op: string;
  at_ms: number;
  chat: string | null;
  kind: string;
  ref: string | null;
  body: string;
}

function rowOf(r: Row): MineRow | null {
  const payload = parsePayload(r.body);
  return payload ? { scope: r.scope, device: r.device, seq: r.seq, op: r.op, atMs: r.at_ms, chat: r.chat, kind: r.kind, ref: r.ref, payload } : null;
}

/** A position in the stream's order: time, then op */
export interface MinePosition {
  atMs: number;
  op: string;
}

/** `?` placeholders for a list, and the list; an empty list matches nothing */
function inList(values: readonly string[]): { sql: string; args: string[] } {
  return values.length ? { sql: `(${values.map(() => '?').join(', ')})`, args: [...values] } : { sql: "('')", args: [] };
}

export class MyDevicesStore {
  constructor(private readonly sql: DatabaseSync) {}

  /** Each author's highest seq read here: the `after` of the next `mine.read` */
  cursor(scope: string): Record<string, number> {
    const rows = prepared(this.sql, 'SELECT device, seq FROM my_devices_authors WHERE scope = ?').all(scope) as Array<{ device: string; seq: number }>;
    return Object.fromEntries(rows.map((r) => [r.device, r.seq]));
  }

  /** Every scope this core read anything of */
  scopes(): string[] {
    return (prepared(this.sql, 'SELECT DISTINCT scope FROM my_devices_authors').all() as Array<{ scope: string }>).map((r) => r.scope);
  }

  /**
   * Keeps a page of ops, each once, and moves each author's cursor and floor. Answers the rows new here,
   * in the page's order. An op whose payload this version cannot read is skipped, and the cursor still
   * moves past it; the daemon's `cursor` moves it past what the daemon does not hold or could not open, so
   * the next read does not ask for it again.
   */
  insert(scope: string, ops: readonly MeshMineOp[], floors: Record<string, number>, cursor: Record<string, number>): MineRow[] {
    const added: MineRow[] = [];
    const insert = prepared(this.sql, 'INSERT OR IGNORE INTO my_devices_ops (scope, device, seq, op, at_ms, counter, chat, kind, ref, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const advance = prepared(
      this.sql,
      'INSERT INTO my_devices_authors (scope, device, seq, floor) VALUES (?, ?, ?, COALESCE(?, 1)) ON CONFLICT (scope, device) DO UPDATE SET seq = MAX(seq, excluded.seq), floor = COALESCE(?, floor)',
    );
    this.sql.exec('BEGIN');
    try {
      for (const op of ops) {
        if (op.scope !== scope) continue;
        const floor = floors[op.device] ?? null;
        advance.run(scope, op.device, op.seq, floor, floor);
        const body = JSON.stringify(op.payload);
        const payload = parsePayload(body);
        if (!payload || (op.chat !== null && op.chat.length > MAX_CHAT_ID)) continue;
        const ref = payload.kind === 'reply' ? payload.to : payload.kind === 'ack' ? payload.message : payload.kind === 'claim' || payload.kind === 'release' ? payload.topic : null;
        const result = insert.run(scope, op.device, op.seq, op.op, op.at.atMs, op.at.c, op.chat, payload.kind, ref, body);
        if (Number(result.changes) > 0) added.push({ scope, device: op.device, seq: op.seq, op: op.op, atMs: op.at.atMs, chat: op.chat, kind: payload.kind, ref, payload });
      }
      for (const [device, seq] of Object.entries(cursor)) advance.run(scope, device, seq, floors[device] ?? null, floors[device] ?? null);
      for (const [device, floor] of Object.entries(floors)) prepared(this.sql, 'UPDATE my_devices_authors SET floor = ? WHERE scope = ? AND device = ?').run(floor, scope, device);
      this.sql.exec('COMMIT');
    } catch (error) {
      this.sql.exec('ROLLBACK');
      throw error;
    }
    return added;
  }

  node(scope: string, op: string): MineRow | null {
    const row = prepared(this.sql, 'SELECT * FROM my_devices_ops WHERE scope = ? AND op = ?').get(scope, op) as Row | undefined;
    return row ? rowOf(row) : null;
  }

  /**
   * The thread roots of a scope, newest first, after `before` when given; `filter` on whose hand wrote the
   * root. A revoked device's posts are left out.
   */
  roots(scope: string, opts: { before: MinePosition | null; limit: number; filter: 'all' | 'me' | 'agents'; revoked: readonly string[] }): MineRow[] {
    const revoked = inList(opts.revoked);
    const hand = opts.filter === 'me' ? 'AND chat IS NULL' : opts.filter === 'agents' ? 'AND chat IS NOT NULL' : '';
    const before = opts.before ? 'AND (at_ms < ? OR (at_ms = ? AND op < ?))' : '';
    const args: Array<string | number> = [scope, ...revoked.args];
    if (opts.before) args.push(opts.before.atMs, opts.before.atMs, opts.before.op);
    args.push(opts.limit);
    const rows = this.sql
      .prepare(`SELECT * FROM my_devices_ops WHERE scope = ? AND kind = 'post' AND device NOT IN ${revoked.sql} ${hand} ${before} ORDER BY at_ms DESC, op DESC LIMIT ?`)
      .all(...args) as unknown as Row[];
    return rows.flatMap((r) => rowOf(r) ?? []);
  }

  /** A thread's replies: the newest `limit`, oldest first, and how many it has in all */
  replies(scope: string, root: string, limit: number, revoked: readonly string[]): { replies: MineRow[]; count: number; lastAtMs: number | null } {
    const list = inList(revoked);
    const count = this.sql
      .prepare(`SELECT COUNT(*) AS n, MAX(at_ms) AS last FROM my_devices_ops WHERE scope = ? AND kind = 'reply' AND ref = ? AND device NOT IN ${list.sql}`)
      .get(scope, root, ...list.args) as { n: number; last: number | null };
    const rows = this.sql
      .prepare(`SELECT * FROM (SELECT * FROM my_devices_ops WHERE scope = ? AND kind = 'reply' AND ref = ? AND device NOT IN ${list.sql} ORDER BY at_ms DESC, op DESC LIMIT ?) ORDER BY at_ms, op`)
      .all(scope, root, ...list.args, limit) as unknown as Row[];
    return { replies: rows.flatMap((r) => rowOf(r) ?? []), count: count.n, lastAtMs: count.last };
  }

  /**
   * Posts and replies by the person's agents after `position`, from devices not revoked; a reply counts
   * once its root is here, since until then it is held and not shown
   */
  unread(scope: string, position: MinePosition | null, revoked: readonly string[]): number {
    const list = inList(revoked);
    const after = position ? 'AND (o.at_ms > ? OR (o.at_ms = ? AND o.op > ?))' : '';
    const args: Array<string | number> = [scope, ...list.args];
    if (position) args.push(position.atMs, position.atMs, position.op);
    const row = this.sql
      .prepare(
        `SELECT COUNT(*) AS n FROM my_devices_ops o WHERE o.scope = ? AND o.kind IN ('post', 'reply') AND o.chat IS NOT NULL AND o.device NOT IN ${list.sql} ${after}
         AND (o.kind = 'post' OR EXISTS (SELECT 1 FROM my_devices_ops p WHERE p.scope = o.scope AND p.op = o.ref AND p.kind = 'post'))`,
      )
      .get(...args) as { n: number };
    return row.n;
  }

  /** The newest post or reply of a scope: where a first look puts the read position */
  newest(scope: string): MinePosition | null {
    const row = prepared(this.sql, "SELECT at_ms, op FROM my_devices_ops WHERE scope = ? AND kind IN ('post', 'reply') ORDER BY at_ms DESC, op DESC LIMIT 1").get(scope) as
      | { at_ms: number; op: string }
      | undefined;
    return row ? { atMs: row.at_ms, op: row.op } : null;
  }

  /** Where the person read the scope up to on this device; null before the first look */
  position(scope: string): { position: MinePosition | null } | null {
    const row = prepared(this.sql, 'SELECT op, at_ms FROM my_devices_reads WHERE scope = ?').get(scope) as { op: string | null; at_ms: number } | undefined;
    if (!row) return null;
    return { position: row.op === null ? null : { atMs: row.at_ms, op: row.op } };
  }

  /** Keeps the read position; it never goes back */
  setPosition(scope: string, position: MinePosition | null): void {
    const current = this.position(scope)?.position ?? null;
    if (current && position && (position.atMs < current.atMs || (position.atMs === current.atMs && position.op <= current.op))) return;
    if (current && !position) return;
    prepared(
      this.sql,
      'INSERT INTO my_devices_reads (scope, op, at_ms, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (scope) DO UPDATE SET op = excluded.op, at_ms = excluded.at_ms, seen_at = excluded.seen_at',
    ).run(scope, position?.op ?? null, position?.atMs ?? 0, new Date().toISOString());
  }

  /** A chat's ops of these kinds since `sinceMs`, by this device: what the hourly caps count */
  countByChat(device: string, chat: string, kinds: readonly string[], sinceMs: number): number {
    const list = inList(kinds);
    const row = this.sql.prepare(`SELECT COUNT(*) AS n FROM my_devices_ops WHERE chat = ? AND device = ? AND at_ms > ? AND kind IN ${list.sql}`).get(chat, device, sinceMs, ...list.args) as {
      n: number;
    };
    return row.n;
  }

  /** Whether `device` acked the message op */
  acked(scope: string, message: string, device?: string): boolean {
    const row = (
      device === undefined
        ? prepared(this.sql, "SELECT 1 AS x FROM my_devices_ops WHERE scope = ? AND kind = 'ack' AND ref = ? LIMIT 1").get(scope, message)
        : prepared(this.sql, "SELECT 1 AS x FROM my_devices_ops WHERE scope = ? AND kind = 'ack' AND ref = ? AND device = ? LIMIT 1").get(scope, message, device)
    ) as { x: number } | undefined;
    return row !== undefined;
  }

  /** Each revoked author's posts and replies kept here, which the stream leaves out */
  hidden(scope: string, revoked: readonly string[]): Array<{ device: string; count: number }> {
    if (!revoked.length) return [];
    const list = inList(revoked);
    return this.sql
      .prepare(`SELECT device, COUNT(*) AS count FROM my_devices_ops WHERE scope = ? AND kind IN ('post', 'reply') AND device IN ${list.sql} GROUP BY device ORDER BY device`)
      .all(scope, ...list.args) as Array<{ device: string; count: number }>;
  }

  /** Each author whose history here starts above its first op, with the time of the first op held after the gap */
  gaps(scope: string): Array<{ device: string; floor: number; beforeMs: number | null }> {
    const rows = prepared(this.sql, 'SELECT device, floor FROM my_devices_authors WHERE scope = ? AND floor > 1 ORDER BY device').all(scope) as Array<{ device: string; floor: number }>;
    return rows.map((r) => {
      const first = prepared(this.sql, 'SELECT MIN(at_ms) AS at FROM my_devices_ops WHERE scope = ? AND device = ?').get(scope, r.device) as { at: number | null };
      return { device: r.device, floor: r.floor, beforeMs: first.at };
    });
  }

  /** The messages `chat` on `device` sent in a scope, newest first, each with whether the device it names acked it */
  sentBy(scope: string, device: string, chat: string, limit: number): Array<{ row: MineRow; acked: boolean }> {
    const rows = prepared(
      this.sql,
      "SELECT m.*, EXISTS (SELECT 1 FROM my_devices_ops a WHERE a.scope = m.scope AND a.kind = 'ack' AND a.ref = m.op AND a.device = json_extract(m.body, '$.toDevice')) AS acked FROM my_devices_ops m WHERE m.chat = ? AND m.scope = ? AND m.device = ? AND m.kind = 'message' ORDER BY m.at_ms DESC, m.op DESC LIMIT ?",
    ).all(chat, scope, device, limit) as unknown as Array<Row & { acked: number }>;
    return rows.flatMap((r) => {
      const row = rowOf(r);
      return row ? [{ row, acked: r.acked === 1 }] : [];
    });
  }

  /**
   * Messages to `device` it has not acked: those whose delivery did not finish (the scope could not be
   * read, the core stopped between keeping the row and the inbox), oldest first
   */
  unacked(device: string, limit = 200): MineRow[] {
    const rows = prepared(
      this.sql,
      "SELECT m.* FROM my_devices_ops m WHERE m.kind = 'message' AND json_extract(m.body, '$.toDevice') = ? AND NOT EXISTS (SELECT 1 FROM my_devices_ops a WHERE a.scope = m.scope AND a.kind = 'ack' AND a.ref = m.op AND a.device = ?) ORDER BY m.at_ms, m.op LIMIT ?",
    ).all(device, device, limit) as unknown as Row[];
    return rows.flatMap((r) => rowOf(r) ?? []);
  }

  /** Keeps a write the daemon held, to send when it lets it go */
  hold(scope: string, chat: string | null, payload: Record<string, unknown>, at: string): void {
    prepared(this.sql, 'INSERT INTO my_devices_held (scope, chat, payload, created_at) VALUES (?, ?, ?, ?)').run(scope, chat, JSON.stringify(payload), at);
  }

  /** The writes held, in the order they were made */
  heldWrites(): Array<{ id: number; scope: string; chat: string | null; payload: Record<string, unknown>; at: string }> {
    const rows = prepared(this.sql, 'SELECT id, scope, chat, payload, created_at FROM my_devices_held ORDER BY id').all() as Array<{
      id: number;
      scope: string;
      chat: string | null;
      payload: string;
      created_at: string;
    }>;
    return rows.map((r) => ({ id: r.id, scope: r.scope, chat: r.chat, payload: JSON.parse(r.payload) as Record<string, unknown>, at: r.created_at }));
  }

  heldCount(scope: string): number {
    return Number((prepared(this.sql, 'SELECT COUNT(*) AS n FROM my_devices_held WHERE scope = ?').get(scope) as { n: number }).n);
  }

  dropHeld(id: number): void {
    prepared(this.sql, 'DELETE FROM my_devices_held WHERE id = ?').run(id);
  }

  /** Notes to the person since `sinceMs`, newest first */
  notes(sinceMs: number): MineRow[] {
    const rows = prepared(this.sql, "SELECT * FROM my_devices_ops WHERE kind = 'note' AND at_ms >= ? ORDER BY at_ms DESC, op DESC").all(sinceMs) as unknown as Row[];
    return rows.flatMap((r) => rowOf(r) ?? []);
  }

  /** Drops a scope's rows here; each author's cursor stays, so nothing is read again */
  clear(scope: string): number {
    return Number(prepared(this.sql, 'DELETE FROM my_devices_ops WHERE scope = ?').run(scope).changes);
  }

  /** Applies the retention the person switched on to the rows here; with every value null it drops nothing */
  prune(retention: MyDevicesRetention, now: number): number {
    let dropped = 0;
    if (retention.maxAgeDays !== null) {
      dropped += Number(prepared(this.sql, 'DELETE FROM my_devices_ops WHERE at_ms < ?').run(now - retention.maxAgeDays * 24 * 60 * 60_000).changes);
    }
    if (retention.maxOpsPerScope !== null) {
      for (const scope of this.scopes()) {
        dropped += Number(
          prepared(
            this.sql,
            'DELETE FROM my_devices_ops WHERE scope = ? AND rowid IN (SELECT rowid FROM my_devices_ops WHERE scope = ? ORDER BY at_ms DESC, op DESC LIMIT -1 OFFSET ?)',
          ).run(scope, scope, retention.maxOpsPerScope).changes,
        );
      }
    }
    if (retention.maxScopes !== null) {
      const kept = prepared(this.sql, 'SELECT scope FROM my_devices_ops GROUP BY scope ORDER BY MAX(at_ms) DESC LIMIT ?').all(retention.maxScopes) as Array<{ scope: string }>;
      const keep = inList(kept.map((r) => r.scope));
      dropped += Number(this.sql.prepare(`DELETE FROM my_devices_ops WHERE scope NOT IN ${keep.sql}`).run(...keep.args).changes);
    }
    return dropped;
  }
}
