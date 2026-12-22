import type { DatabaseSync } from 'node:sqlite';
import type { HarnessExecutableItem, HarnessOp } from '@claudio/shared';

/** One row of `harness_consents`: who accepted or refused which item hash, for which plan, when */
export interface HarnessConsentRecord {
  projectId: string;
  planHash: string;
  op: HarnessOp;
  subject: string;
  itemId: string;
  itemHash: string;
  kind: string;
  harness: string;
  accepted: boolean;
  actor: string;
  at: string;
}

interface Row {
  project_id: string;
  plan_hash: string;
  op: string;
  subject: string;
  item_id: string;
  item_hash: string;
  kind: string;
  harness: string;
  accepted: number;
  actor: string;
  at: string;
}

/**
 * The consent record of docs/plans/harnesses.md §8.4. The lock in the repository carries no people
 * and no times, so this is where "who said yes to this hook" lives: rows, because they accumulate
 * and two processes share the data directory.
 */
export class HarnessConsentStore {
  constructor(private readonly sql: DatabaseSync) {}

  /** Every item of one plan, accepted or not, in one transaction */
  record(
    plan: { projectId: string; planHash: string; op: HarnessOp; subject: string },
    items: readonly HarnessExecutableItem[],
    accepted: ReadonlyMap<string, string>,
    actor: string,
    at: string,
  ): void {
    const insert = this.sql.prepare(
      `INSERT INTO harness_consents (project_id, plan_hash, op, subject, item_id, item_hash, kind, harness, accepted, actor, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        insert.run(plan.projectId, plan.planHash, plan.op, plan.subject, item.id, item.hash, item.kind, item.harness, accepted.get(item.id) === item.hash ? 1 : 0, actor, at);
      }
      this.sql.exec('COMMIT');
    } catch (err) {
      try {
        this.sql.exec('ROLLBACK');
      } catch {
        // SQLite ended the transaction itself; the error that got here is the one to report
      }
      throw err;
    }
  }

  /** Newest first */
  list(projectId: string, limit = 200): HarnessConsentRecord[] {
    const rows = this.sql
      .prepare('SELECT * FROM harness_consents WHERE project_id = ? ORDER BY at DESC, id DESC LIMIT ?')
      .all(projectId, limit) as unknown as Row[];
    return rows.map((row) => ({
      projectId: row.project_id,
      planHash: row.plan_hash,
      op: row.op as HarnessOp,
      subject: row.subject,
      itemId: row.item_id,
      itemHash: row.item_hash,
      kind: row.kind,
      harness: row.harness,
      accepted: row.accepted === 1,
      actor: row.actor,
      at: row.at,
    }));
  }
}
