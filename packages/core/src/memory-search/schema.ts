import type { DatabaseSync } from 'node:sqlite';

/**
 * The FTS5 tokenizer of the memory index. Porter stems English (`decided` finds `decision`), which is
 * the language of the agents' writing by the repository's rule; `remove_diacritics 2` folds `decisión`
 * into `decision`, so a person's Spanish words still match unstemmed. Spike S5
 * (docs/plans/people-projects-mesh.md §10) measures it against plain `unicode61`; it is one constant
 * so its verdict is a one-line change, which {@link MEMORY_INDEX_VERSION} turns into a rebuild.
 */
export const MEMORY_TOKENIZER = 'porter unicode61 remove_diacritics 2';

/**
 * The shape of the index: the columns below, the tokenizer and what each source puts in them. A
 * database whose stored version differs is dropped and rebuilt on start, so bump the counter whenever
 * any of those changes.
 */
export const MEMORY_INDEX_VERSION = `1:${MEMORY_TOKENIZER}`;

/** BM25 column weights, in column order: the title counts twice the body, the unindexed columns nothing */
export const MEMORY_COLUMN_WEIGHTS = [2, 1, 0, 0, 0, 0, 0, 0, 0, 0] as const;

const FTS_COLUMNS = 'title, body, ref UNINDEXED, level UNINDEXED, kind UNINDEXED, project_id UNINDEXED, label UNINDEXED, path UNINDEXED, item_id UNINDEXED, updated_at UNINDEXED';

/**
 * Makes sure the index has the current shape. Returns true when it was (re)created empty, which asks
 * for a full rebuild: a first start, or a version that changed since the last one.
 */
export function ensureMemoryIndex(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT value FROM memory_index_meta WHERE key = 'version'").get() as { value: string } | undefined;
  if (row?.value === MEMORY_INDEX_VERSION) return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DROP TABLE IF EXISTS memory_index');
    db.exec(`CREATE VIRTUAL TABLE memory_index USING fts5(${FTS_COLUMNS}, tokenize = '${MEMORY_TOKENIZER}')`);
    db.exec('DELETE FROM memory_index_docs');
    db.prepare("INSERT INTO memory_index_meta (key, value) VALUES ('version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(MEMORY_INDEX_VERSION);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return true;
}
