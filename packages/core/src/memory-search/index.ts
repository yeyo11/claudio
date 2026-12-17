import { existsSync, watch, type FSWatcher } from 'node:fs';
import { join, sep } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ClaudioEvent, MemoryEntry, MemoryEntryKind, MemoryLevel, MemorySearchHit, MemorySearchResult } from '@claudio/shared';
import { MAX_QUERY_LENGTH, matchExpression } from './query.ts';
import { ensureMemoryIndex, MEMORY_COLUMN_WEIGHTS } from './schema.ts';
import {
  fileDoc,
  fileRef,
  fileStamp,
  itemDoc,
  itemRef,
  itemStamps,
  journalDoc,
  journalRef,
  journalStamps,
  listFiles,
  memoryKeyOf,
  type FileSource,
  type IndexDoc,
  type MemoryProjectRef,
  type MemorySource,
} from './sources.ts';

export { MEMORY_INDEX_VERSION, MEMORY_TOKENIZER } from './schema.ts';
export { matchExpression } from './query.ts';

export const MEMORY_LEVELS: readonly MemoryLevel[] = ['project', 'user', 'machine'];
export const MEMORY_KINDS: readonly MemoryEntryKind[] = ['journal', 'item', 'instructions', 'rule', 'memory'];
export const MEMORY_SEARCH_LIMIT_DEFAULT = 10;
export const MEMORY_SEARCH_LIMIT_MAX = 50;

/** At most this much is added to a fresh entry's score, halving every {@link RECENCY_HALF_LIFE_DAYS} */
const RECENCY_BOOST = 0.25;
const RECENCY_HALF_LIFE_DAYS = 30;
/** An entry that is, or is about, the item at hand */
const LINK_BOOST = 1.5;
/** BM25 is computed for the best of these, then the boosts reorder them */
const CANDIDATES_MIN = 50;
/** Files nothing watches (the auto-memory of a directory that is no imported project) are checked this often, on a search */
const FILE_RECHECK_MS = 60_000;
const WATCH_DEBOUNCE_MS = 300;

/** A query and its filters, as `search()` takes them. */
export interface MemorySearchQuery {
  q: string;
  /** Only this project's entries, and the user's; machine memory of other directories is left out */
  projectId?: string | null;
  levels?: readonly MemoryLevel[];
  kinds?: readonly MemoryEntryKind[];
  /** Best first, {@link MEMORY_SEARCH_LIMIT_DEFAULT} unless said, {@link MEMORY_SEARCH_LIMIT_MAX} at most */
  limit?: number;
  /** The work item at hand: its own entry and the journal entries about it rank higher */
  itemId?: string | null;
}

/** A search refused for what it asked: the API answers with `statusCode` */
export class MemorySearchError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 404 = 400,
  ) {
    super(message);
  }
}

export interface MemoryIndexDeps {
  db: DatabaseSync;
  /** The imported projects, read on every pass */
  projects: () => readonly MemoryProjectRef[];
  /** The default account's config dir, where the user-level `CLAUDE.md` and `rules/` live */
  userDir: string;
  /** Every account's config dir, the default's included */
  accountDirs: () => readonly string[];
  /** An item's key (`CLA-12`), for its entry's label */
  itemKey?: (itemId: string) => string | null;
  /** Watch the files for changes; off in tests that drive passes by hand */
  watch?: boolean;
  now?: () => number;
}

interface IndexRow {
  ref: string;
  level: string;
  kind: string;
  project_id: string | null;
  title: string;
  body: string;
  label: string | null;
  path: string | null;
  item_id: string | null;
  updated_at: string | null;
}

interface HitRow extends IndexRow {
  rank: number;
  snippet: string;
}

/**
 * The memory search index (docs/plans/people-projects-mesh.md §6.3): a projection, in an FTS5 table of
 * the core's database, of the project's journal, work items, `CLAUDE.md` and rules, the user's
 * `CLAUDE.md` and rules, and the CLI's auto-memory files of every account. Derived data: it is rebuilt
 * whole when its version changes, and otherwise kept fresh entry by entry from the journal's and the
 * board's events and from watches on the files, with a pass on start that catches what changed while
 * the server was down or in the other process sharing the database.
 */
export class MemoryIndex {
  private readonly sql: DatabaseSync;
  private ready = false;
  private filesCheckedAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly watchers = new Map<string, FSWatcher>();
  private closed = false;

  constructor(private readonly deps: MemoryIndexDeps) {
    this.sql = deps.db;
  }

  /** Builds or catches the index up, then watches the files. Idempotent; `search` calls it when nothing has. */
  start(): void {
    if (this.closed) return;
    this.prepare();
    if (this.deps.watch) this.rewatch();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }

  // ---------- reading ----------

  /**
   * The entries that answer `query`, best first: BM25 over the title (weighted double) and the body,
   * times a small boost for recent entries and a larger one for those linked to `itemId`.
   */
  search(query: MemorySearchQuery): MemorySearchResult {
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    if (!q) throw new MemorySearchError('q is required');
    if (q.length > MAX_QUERY_LENGTH) throw new MemorySearchError(`q is longer than ${String(MAX_QUERY_LENGTH)} characters`);
    const limit = searchLimit(query.limit);
    const levels = oneOf(query.levels, MEMORY_LEVELS, 'levels');
    const kinds = oneOf(query.kinds, MEMORY_KINDS, 'kinds');
    const match = matchExpression(q);
    if (!match) return { query: q, hits: [] };
    this.prepare();
    this.recheckFiles();

    const where = ['memory_index MATCH ?'];
    const params: SQLInputValue[] = [match];
    if (levels) {
      where.push(`level IN (${levels.map(() => '?').join(', ')})`);
      params.push(...levels);
    }
    if (kinds) {
      where.push(`kind IN (${kinds.map(() => '?').join(', ')})`);
      params.push(...kinds);
    }
    if (query.projectId) {
      // The user's memory is theirs in every project; the machine's is kept to the project's own directory
      where.push("(project_id = ? OR level = 'user')");
      params.push(query.projectId);
    }
    const pool = Math.max(CANDIDATES_MIN, limit * 5);
    const rows = this.sql
      .prepare(
        `SELECT ref, level, kind, project_id, title, label, path, item_id, updated_at, '' AS body,
                bm25(memory_index, ${MEMORY_COLUMN_WEIGHTS.join(', ')}) AS rank,
                snippet(memory_index, 1, '', '', '…', 24) AS snippet
           FROM memory_index WHERE ${where.join(' AND ')} ORDER BY rank LIMIT ${String(pool)}`,
      )
      .all(...params) as unknown as HitRow[];
    const now = (this.deps.now ?? Date.now)();
    const hits = rows.map((row) => this.hitOf(row, now, query.itemId ?? null));
    hits.sort((a, b) => b.score - a.score);
    return { query: q, hits: hits.slice(0, limit) };
  }

  /** A whole entry by its ref, or null when it is not (or no longer) indexed */
  get(ref: string): MemoryEntry | null {
    this.prepare();
    const row = this.sql
      .prepare('SELECT ref, level, kind, project_id, title, body, label, path, item_id, updated_at FROM memory_index WHERE rowid = (SELECT doc_rowid FROM memory_index_docs WHERE ref = ?)')
      .get(ref) as IndexRow | undefined;
    if (!row) return null;
    return {
      ref: row.ref,
      level: row.level as MemoryLevel,
      kind: row.kind as MemoryEntryKind,
      projectId: row.project_id,
      title: row.title,
      label: row.label,
      text: row.body,
      path: row.path,
      itemId: row.item_id,
      updatedAt: row.updated_at,
    };
  }

  /** How many entries the index holds, by source */
  size(): Record<MemorySource, number> {
    this.prepare();
    const rows = this.sql.prepare('SELECT source, COUNT(*) AS n FROM memory_index_docs GROUP BY source').all() as unknown as { source: MemorySource; n: number }[];
    const out: Record<MemorySource, number> = { journal: 0, item: 0, file: 0 };
    for (const row of rows) out[row.source] = row.n;
    return out;
  }

  // ---------- keeping it fresh ----------

  /** Hears the feed: a journal entry or an item that changed is reindexed alone, a project change re-reads its files */
  observe(event: ClaudioEvent): void {
    if (this.closed || !this.ready) return;
    try {
      switch (event.type) {
        case 'journal.changed':
          if (event.action === 'removed') this.drop(journalRef(event.entryId));
          else this.put(journalDoc(this.sql, event.entryId), journalRef(event.entryId));
          return;
        case 'workitem.created':
        case 'workitem.updated':
          this.put(itemDoc(this.sql, event.itemId, this.itemKey), itemRef(event.itemId));
          return;
        case 'workitem.removed':
          this.drop(itemRef(event.itemId));
          return;
        case 'project.created':
        case 'project.removed':
        case 'project.updated':
          // A new key prefix relabels every item; a new path moves the files
          this.syncItems(event.projectId, true);
          this.scheduleFiles();
          return;
        default:
          return;
      }
    } catch {
      // The index is derived: a write it missed is caught by the next pass, and must never break the feed
    }
  }

  /** Re-reads the files now, as a watch does after its debounce */
  syncFiles(): void {
    this.prepare();
    const files = listFiles(this.roots());
    const current = new Map<string, FileSource>(files.map((f) => [fileRef(f.path), f]));
    this.reconcile('file', new Map([...current].map(([ref, f]) => [ref, fileStamp(f)])), (ref) => {
      const file = current.get(ref);
      return file ? fileDoc(file) : null;
    });
    this.filesCheckedAt = (this.deps.now ?? Date.now)();
    if (this.deps.watch && !this.closed) this.rewatch();
  }

  /** The whole index rebuilt from its sources, whatever its version says */
  rebuild(): void {
    this.sql.exec("DELETE FROM memory_index_meta WHERE key = 'version'");
    this.ready = false;
    this.prepare();
  }

  private readonly itemKey = (id: string): string | null => this.deps.itemKey?.(id) ?? null;

  private prepare(): void {
    if (this.ready) return;
    ensureMemoryIndex(this.sql);
    this.ready = true;
    this.reconcile('journal', journalStamps(this.sql), (ref) => journalDoc(this.sql, ref.slice('journal:'.length)));
    this.syncItems();
    this.syncFiles();
  }

  private syncItems(projectId?: string, force = false): void {
    if (force && projectId) {
      // Forget the stamps of this project's items, so the pass rebuilds each one
      this.sql.prepare("UPDATE memory_index_docs SET stamp = '' WHERE source = 'item' AND doc_rowid IN (SELECT rowid FROM memory_index WHERE project_id = ?)").run(projectId);
    }
    this.reconcile('item', itemStamps(this.sql), (ref) => itemDoc(this.sql, ref.slice('item:'.length), this.itemKey));
  }

  private recheckFiles(): void {
    if ((this.deps.now ?? Date.now)() - this.filesCheckedAt >= FILE_RECHECK_MS) this.syncFiles();
  }

  /**
   * Brings one source's entries to `current`: a ref whose stamp changed is rebuilt with `load`, a ref
   * that is gone is dropped. One transaction, so a reader never sees half a pass.
   */
  private reconcile(source: MemorySource, current: Map<string, string>, load: (ref: string) => IndexDoc | null): void {
    const stored = new Map(
      (this.sql.prepare('SELECT ref, stamp FROM memory_index_docs WHERE source = ?').all(source) as unknown as { ref: string; stamp: string }[]).map((r) => [r.ref, r.stamp]),
    );
    const gone = [...stored.keys()].filter((ref) => !current.has(ref));
    const changed = [...current].filter(([ref, stamp]) => stored.get(ref) !== stamp).map(([ref]) => ref);
    if (!gone.length && !changed.length) return;
    this.transaction(() => {
      for (const ref of gone) this.drop(ref);
      for (const ref of changed) this.put(load(ref), ref);
    });
  }

  /** Writes one entry in place of what `ref` held; a `doc` of null removes it */
  private put(doc: IndexDoc | null, ref: string): void {
    this.drop(ref);
    if (!doc) return;
    const result = this.sql
      .prepare('INSERT INTO memory_index (title, body, ref, level, kind, project_id, label, path, item_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(doc.title, doc.body, doc.ref, doc.level, doc.kind, doc.projectId, doc.label, doc.path, doc.itemId, doc.updatedAt);
    this.sql.prepare('INSERT INTO memory_index_docs (ref, doc_rowid, source, stamp) VALUES (?, ?, ?, ?)').run(doc.ref, Number(result.lastInsertRowid), doc.source, doc.stamp);
  }

  private drop(ref: string): void {
    const row = this.sql.prepare('SELECT doc_rowid FROM memory_index_docs WHERE ref = ?').get(ref) as { doc_rowid: number } | undefined;
    if (!row) return;
    this.sql.prepare('DELETE FROM memory_index WHERE rowid = ?').run(row.doc_rowid);
    this.sql.prepare('DELETE FROM memory_index_docs WHERE ref = ?').run(ref);
  }

  private transaction(fn: () => void): void {
    if (this.sql.isTransaction) {
      fn();
      return;
    }
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.sql.exec('COMMIT');
    } catch (error) {
      this.sql.exec('ROLLBACK');
      throw error;
    }
  }

  private roots() {
    return { projects: this.deps.projects(), userDir: this.deps.userDir, accountDirs: this.deps.accountDirs() };
  }

  private hitOf(row: HitRow, now: number, itemId: string | null): MemorySearchHit {
    // FTS5's bm25() is negative, more so for a better match
    let score = -row.rank;
    const at = row.updated_at ? Date.parse(row.updated_at) : NaN;
    if (Number.isFinite(at)) {
      const days = Math.max(0, now - at) / 86_400_000;
      score *= 1 + RECENCY_BOOST * 0.5 ** (days / RECENCY_HALF_LIFE_DAYS);
    }
    if (itemId && row.item_id === itemId) score *= LINK_BOOST;
    return {
      ref: row.ref,
      level: row.level as MemoryLevel,
      kind: row.kind as MemoryEntryKind,
      projectId: row.project_id,
      title: row.title,
      label: row.label,
      snippet: row.snippet,
      score,
      path: row.path,
      itemId: row.item_id,
      updatedAt: row.updated_at,
    };
  }

  // ---------- watches ----------

  private scheduleFiles(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.closed) return;
      try {
        this.syncFiles();
      } catch {
        // A pass that failed (the database busy in the other process) is retried by the next change or search
        this.filesCheckedAt = 0;
      }
    }, WATCH_DEBOUNCE_MS);
    this.timer.unref();
  }

  /**
   * Watches what the files live in, without a recursive watch on the CLI's `projects/` (its
   * transcripts change all the time): each directory is watched alone, and a directory appearing
   * (`.claude`, `rules`, `memory`) is picked up by the pass its parent's watch starts.
   */
  private rewatch(): void {
    const wanted = new Map<string, (name: string) => boolean>();
    const any = (): boolean => true;
    const named = (...names: string[]) => (name: string) => names.includes(name.split(sep)[0] ?? name);
    const { projects, userDir, accountDirs } = this.roots();
    for (const project of projects) {
      wanted.set(project.path, named('CLAUDE.md', 'CLAUDE.local.md', '.claude'));
      wanted.set(join(project.path, '.claude'), named('CLAUDE.md', 'rules'));
      wanted.set(join(project.path, '.claude', 'rules'), any);
    }
    wanted.set(userDir, named('CLAUDE.md', 'rules'));
    wanted.set(join(userDir, 'rules'), any);
    for (const dir of accountDirs) {
      for (const project of projects) {
        const keyDir = join(dir, 'projects', memoryKeyOf(project.path));
        wanted.set(keyDir, named('memory'));
        wanted.set(join(keyDir, 'memory'), any);
      }
    }
    for (const [path, watcher] of this.watchers) {
      if (wanted.has(path) && existsSync(path)) continue;
      watcher.close();
      this.watchers.delete(path);
    }
    for (const [path, accepts] of wanted) {
      if (this.watchers.has(path) || !existsSync(path)) continue;
      try {
        const watcher = watch(path, { persistent: false }, (_kind, name) => {
          if (name === null || accepts(String(name))) this.scheduleFiles();
        });
        watcher.on('error', () => {
          watcher.close();
          this.watchers.delete(path);
        });
        this.watchers.set(path, watcher);
      } catch {
        // Gone between the check and the watch, or out of watches: the recheck on search covers it
      }
    }
  }
}

function searchLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return MEMORY_SEARCH_LIMIT_DEFAULT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new MemorySearchError('limit must be a positive whole number');
  return Math.min(n, MEMORY_SEARCH_LIMIT_MAX);
}

function oneOf<T extends string>(values: readonly string[] | undefined, allowed: readonly T[], name: string): T[] | null {
  if (!values?.length) return null;
  for (const value of values) {
    if (!(allowed as readonly string[]).includes(value)) throw new MemorySearchError(`${name} must be among ${allowed.join(', ')}: ${value}`);
  }
  return values as T[];
}

/** `a,b` or repeated parameters, as a query string gives a list */
export function listParam(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parts = (Array.isArray(value) ? value : [value]).flatMap((v) => String(v).split(','));
  const trimmed = parts.map((p) => p.trim()).filter(Boolean);
  return trimmed.length ? trimmed : undefined;
}
