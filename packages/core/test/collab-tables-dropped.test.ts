import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { COLLAB_REMOVED_SCHEMA_VERSION, migrate } from '../src/db.ts';
import { tempConfig } from './helpers.ts';

// Collaborators was removed with no migration of what it held (docs/decisions/remove-collaborators.md):
// a database an older version wrote loses those tables, rows and all, and keeps everything else.

const TABLES = ['collab_records', 'collab_transcript_lines', 'collab_peers', 'collab_join_requests', 'collab_used_invites', 'collab_join_denials', 'collab_agent_reads'];

const tablesOf = (sql: DatabaseSync): string[] =>
  (sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'collab_%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);

test("an older database's Collaborators tables are dropped with their rows, and the rest is kept", () => {
  const config = tempConfig();
  const sql = new DatabaseSync(join(config.dataDir, 'wrapper.db'));
  migrate(sql, COLLAB_REMOVED_SCHEMA_VERSION - 1);
  assert.deepEqual(tablesOf(sql), [...TABLES].sort());
  sql.prepare("INSERT INTO collab_peers (endpoint_id, last_seen_at, path) VALUES ('e1', '2026-12-01T00:00:00Z', 'direct')").run();
  sql.prepare("INSERT INTO chat_uploads (chat_id, upload_id, attached_at) VALUES ('c1', 'u1', '2026-12-01T00:00:00Z')").run();

  migrate(sql);
  assert.deepEqual(tablesOf(sql), []);
  assert.ok(sql.prepare("SELECT 1 FROM chat_uploads WHERE chat_id = 'c1'").get(), 'a table of the chats keeps its rows');
  sql.close();
});
