import type { DatabaseSync } from 'node:sqlite';
import type { TelemetryKind, TelemetryLedgerEntry, TelemetryOutboxState, UsageCounter } from '@claudio/shared';
import { prepared } from './db.ts';

/*
 * The telemetry outbox and the daily usage counts (docs/plans/telemetry.md). The desktop window's
 * server and its daemon's share a data directory, so every step that must happen once is one
 * guarded statement or one immediate transaction.
 */

/** The ledger keeps a week and 200 rows: enough to see what was sent, never a history of the machine */
export const TELEMETRY_KEEP_DAYS = 7;
export const TELEMETRY_KEEP_ROWS = 200;

export interface TelemetryOutboxRow {
  id: number;
  createdAt: string;
  kind: TelemetryKind;
  /** The rebuilt event, or envelope, as text */
  payload: string;
  state: TelemetryOutboxState;
}

export interface UsageCount {
  day: string;
  name: UsageCounter;
  count: number;
}

interface Row {
  id: number;
  created_at: string;
  kind: string;
  payload: string;
  state: string;
  sent_at: string | null;
}

const PENDING = "state IN ('queued','sending')";

function parsed(payload: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(payload) as unknown;
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class TelemetryStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Queues an event that has already been rebuilt and scrubbed, and prunes the ledger */
  enqueue(kind: TelemetryKind, payload: string, now = new Date()): number {
    const at = now.toISOString();
    const { lastInsertRowid } = prepared(this.db, "INSERT INTO telemetry_outbox (created_at, kind, payload, state) VALUES (?, ?, ?, 'queued')").run(at, kind, payload);
    this.prune(now);
    return Number(lastInsertRowid);
  }

  /** The oldest queued rows, to be claimed one by one */
  queued(limit: number): TelemetryOutboxRow[] {
    const rows = prepared(this.db, "SELECT * FROM telemetry_outbox WHERE state = 'queued' ORDER BY id LIMIT ?").all(limit) as unknown as Row[];
    return rows.map((r) => ({ id: r.id, createdAt: r.created_at, kind: r.kind as TelemetryKind, payload: r.payload, state: r.state as TelemetryOutboxState }));
  }

  /** True for the one process that gets to send the row */
  claim(id: number, now = new Date()): boolean {
    return prepared(this.db, "UPDATE telemetry_outbox SET state = 'sending', claimed_at = ? WHERE id = ? AND state = 'queued'").run(now.toISOString(), id).changes === 1;
  }

  /** Ends a claim. A row dropped while it was being sent stays dropped */
  settle(id: number, state: 'sent' | 'dropped' | 'queued', now = new Date()): void {
    prepared(this.db, "UPDATE telemetry_outbox SET state = ?, claimed_at = NULL, sent_at = ? WHERE id = ? AND state = 'sending'").run(state, state === 'sent' ? now.toISOString() : null, id);
  }

  /** Puts back the claims a process that died left behind */
  releaseClaims(olderThan: Date): number {
    return Number(prepared(this.db, "UPDATE telemetry_outbox SET state = 'queued', claimed_at = NULL WHERE state = 'sending' AND claimed_at < ?").run(olderThan.toISOString()).changes);
  }

  /** Nothing waiting is sent any more: telemetry was turned off, or the installation id renewed */
  dropPending(): void {
    prepared(this.db, `UPDATE telemetry_outbox SET state = 'dropped', claimed_at = NULL WHERE ${PENDING}`).run();
  }

  /** Newest first, each event exactly as stored */
  ledger(): TelemetryLedgerEntry[] {
    const rows = prepared(this.db, 'SELECT * FROM telemetry_outbox ORDER BY id DESC LIMIT ?').all(TELEMETRY_KEEP_ROWS) as unknown as Row[];
    return rows.map((r) => ({ id: r.id, createdAt: r.created_at, kind: r.kind as TelemetryKind, state: r.state as TelemetryOutboxState, sentAt: r.sent_at, event: parsed(r.payload) }));
  }

  prune(now = new Date()): void {
    const oldest = new Date(now.getTime() - TELEMETRY_KEEP_DAYS * 86_400_000).toISOString();
    prepared(this.db, 'DELETE FROM telemetry_outbox WHERE created_at < ?').run(oldest);
    prepared(this.db, 'DELETE FROM telemetry_outbox WHERE id NOT IN (SELECT id FROM telemetry_outbox ORDER BY id DESC LIMIT ?)').run(TELEMETRY_KEEP_ROWS);
  }

  /** Adds one to today's count of `name`, in UTC: the day is the finest time usage ever has */
  countUsage(name: UsageCounter, now = new Date()): void {
    prepared(this.db, 'INSERT INTO usage_counts (day, name, count) VALUES (?, ?, 1) ON CONFLICT (day, name) DO UPDATE SET count = count + 1').run(now.toISOString().slice(0, 10), name);
  }

  /**
   * Removes and answers the counts of the days before `day`, so that of two processes only one
   * sends them
   */
  takeUsage(day: string): UsageCount[] {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = prepared(this.db, 'SELECT day, name, count FROM usage_counts WHERE day < ? ORDER BY day, name').all(day) as unknown as UsageCount[];
      prepared(this.db, 'DELETE FROM usage_counts WHERE day < ?').run(day);
      this.db.exec('COMMIT');
      return rows.map((r) => ({ day: r.day, name: r.name, count: r.count }));
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  clearUsage(): void {
    prepared(this.db, 'DELETE FROM usage_counts').run();
  }
}
