import type { DatabaseSync } from 'node:sqlite';

/**
 * Rolls back what is left to roll back. SQLite ends a transaction itself on some failures (a full
 * disk, an I/O error), and the `ROLLBACK` that follows then throws "no transaction is active" in
 * place of the error that says what happened.
 */
export function rollback(db: DatabaseSync): void {
  try {
    db.exec('ROLLBACK');
  } catch {
    // Already ended by SQLite: the caller throws the error that got it here
  }
}
