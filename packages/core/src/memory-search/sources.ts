import { createHash } from 'node:crypto';
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync, type Stats } from 'node:fs';
import { basename, join, relative } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { MemoryEntryKind, MemoryLevel } from '@claudio/shared';

/** Where an entry comes from, which decides how a pass finds what changed */
export type MemorySource = 'journal' | 'item' | 'file';

/** One row of the index, before it is written */
export interface IndexDoc {
  ref: string;
  source: MemorySource;
  /** What the entry was built from; an entry whose stamp is unchanged is not read again */
  stamp: string;
  level: MemoryLevel;
  kind: MemoryEntryKind;
  projectId: string | null;
  title: string;
  body: string;
  label: string | null;
  path: string | null;
  itemId: string | null;
  updatedAt: string | null;
}

/** A project as the index needs it: its id, its directory and the key of its CLI memory directory */
export interface MemoryProjectRef {
  id: string;
  path: string;
}

/** A file that may hold memory, found by a pass, before it is read */
export interface FileSource {
  path: string;
  level: MemoryLevel;
  kind: MemoryEntryKind;
  projectId: string | null;
  label: string;
  stats: Stats;
}

/** A larger file is indexed by its head: memory and rules are short, and one runaway file must not stall a pass */
export const MAX_FILE_BYTES = 256 * 1024;
/** How deep a rules directory is walked, and how many files one directory gives at most */
const MAX_DEPTH = 4;
const MAX_FILES_PER_ROOT = 500;
const TITLE_MAX = 160;

export const journalRef = (id: string): string => `journal:${id}`;
export const itemRef = (id: string): string => `item:${id}`;
export const fileRef = (path: string): string => `file:${createHash('sha256').update(path).digest('hex').slice(0, 24)}`;

/** The key Claude Code names a project's directory under `<configDir>/projects/` by (`workspace.ts`) */
export function memoryKeyOf(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-');
}

// ---------- rows ----------

interface JournalRow {
  id: string;
  project_id: string;
  kind: string;
  text: string;
  item_id: string | null;
  created_at: string;
}

export function journalStamps(db: DatabaseSync): Map<string, string> {
  const rows = db.prepare('SELECT id, created_at FROM journal_entries').all() as unknown as { id: string; created_at: string }[];
  return new Map(rows.map((r) => [journalRef(r.id), r.created_at]));
}

export function journalDoc(db: DatabaseSync, id: string): IndexDoc | null {
  const row = db.prepare('SELECT id, project_id, kind, text, item_id, created_at FROM journal_entries WHERE id = ?').get(id) as JournalRow | undefined;
  if (!row) return null;
  return {
    ref: journalRef(row.id),
    source: 'journal',
    stamp: row.created_at,
    level: 'project',
    kind: 'journal',
    projectId: row.project_id,
    // The first line is what an entry is about: it is counted again as the title, which BM25 weighs more
    title: clip(row.text.trim().split('\n')[0] ?? ''),
    body: row.text,
    label: row.kind,
    path: null,
    itemId: row.item_id,
    updatedAt: row.created_at,
  };
}

/**
 * What an item's entry is built from, in one string per item: its own `updated_at` and a summary of
 * its criteria and comments, whose edits do not all touch the item's row.
 */
const ITEM_STAMP = `SELECT w.id AS id, w.project_id || '|' || w.updated_at
    || '|' || (SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at), '') || ':' || IFNULL(SUM(LENGTH(body)), 0) FROM work_item_comments c WHERE c.item_id = w.id)
    || '|' || (SELECT COUNT(*) || ':' || IFNULL(SUM(LENGTH(text)), 0) FROM work_item_criteria k WHERE k.item_id = w.id) AS stamp
  FROM work_items w`;

export function itemStamps(db: DatabaseSync, projectId?: string): Map<string, string> {
  const rows = (projectId === undefined ? db.prepare(ITEM_STAMP).all() : db.prepare(`${ITEM_STAMP} WHERE w.project_id = ?`).all(projectId)) as unknown as { id: string; stamp: string }[];
  return new Map(rows.map((r) => [itemRef(r.id), r.stamp]));
}

export function itemDoc(db: DatabaseSync, id: string, key: (id: string) => string | null): IndexDoc | null {
  const item = db.prepare('SELECT id, project_id, title, description, updated_at FROM work_items WHERE id = ?').get(id) as
    | { id: string; project_id: string; title: string; description: string; updated_at: string }
    | undefined;
  if (!item) return null;
  const stamp = (db.prepare(`${ITEM_STAMP} WHERE w.id = ?`).get(id) as { stamp: string } | undefined)?.stamp ?? item.updated_at;
  const criteria = (db.prepare('SELECT text FROM work_item_criteria WHERE item_id = ? ORDER BY position').all(id) as unknown as { text: string }[]).map((c) => `- ${c.text}`);
  const comments = (db.prepare('SELECT body FROM work_item_comments WHERE item_id = ? ORDER BY created_at').all(id) as unknown as { body: string }[]).map((c) => c.body);
  const body = [item.description.trim(), criteria.length ? `Acceptance criteria:\n${criteria.join('\n')}` : '', ...comments.map((c) => c.trim())].filter(Boolean).join('\n\n');
  return {
    ref: itemRef(item.id),
    source: 'item',
    stamp,
    level: 'project',
    kind: 'item',
    projectId: item.project_id,
    title: clip(item.title),
    body,
    label: key(item.id),
    path: null,
    itemId: item.id,
    updatedAt: item.updated_at,
  };
}

// ---------- files ----------

export interface FileRoots {
  projects: readonly MemoryProjectRef[];
  /** The default account's config dir: the user-level `CLAUDE.md` and `rules/` */
  userDir: string;
  /** Every account's config dir, the default's included: each may hold CLI auto-memory under `projects/` */
  accountDirs: readonly string[];
}

/**
 * Every file the index covers, as it stands now: stat only, nothing read. A file that vanishes or
 * cannot be read while the pass runs is left out, as if it had never been there.
 */
export function listFiles(roots: FileRoots): FileSource[] {
  const found = new Map<string, FileSource>();
  const add = (path: string, level: MemoryLevel, kind: MemoryEntryKind, projectId: string | null, label: string): void => {
    const stats = fileStats(path);
    if (!stats || found.has(path)) return;
    found.set(path, { path, level, kind, projectId, label, stats });
  };
  for (const project of roots.projects) {
    for (const name of ['CLAUDE.md', 'CLAUDE.local.md', join('.claude', 'CLAUDE.md')]) add(join(project.path, name), 'project', 'instructions', project.id, name);
    const rules = join(project.path, '.claude', 'rules');
    for (const path of markdownUnder(rules)) add(path, 'project', 'rule', project.id, relative(rules, path));
  }
  add(join(roots.userDir, 'CLAUDE.md'), 'user', 'instructions', null, 'CLAUDE.md');
  const userRules = join(roots.userDir, 'rules');
  for (const path of markdownUnder(userRules)) add(path, 'user', 'rule', null, relative(userRules, path));

  // An account's `projects/` is usually a link to the default's (`HISTORY_ITEMS`): read each real dir once
  const byKey = new Map(roots.projects.map((p) => [memoryKeyOf(p.path), p.id]));
  const seen = new Set<string>();
  for (const dir of roots.accountDirs) {
    const projectsDir = realOrNull(join(dir, 'projects'));
    if (!projectsDir || seen.has(projectsDir)) continue;
    seen.add(projectsDir);
    for (const key of dirNames(projectsDir)) {
      const memoryDir = join(projectsDir, key, 'memory');
      for (const path of markdownUnder(memoryDir, 0)) add(path, 'machine', 'memory', byKey.get(key) ?? null, basename(path));
    }
  }
  return [...found.values()];
}

/** Everything that decides a file's entry, so a project re-pointed or a file rewritten reads as a change */
export function fileStamp(file: FileSource): string {
  return `${String(file.stats.mtimeMs)}|${String(file.stats.size)}|${file.level}|${file.kind}|${file.projectId ?? ''}|${file.label}`;
}

export function fileDoc(file: FileSource): IndexDoc | null {
  const content = readHead(file.path);
  if (content === null) return null;
  return {
    ref: fileRef(file.path),
    source: 'file',
    stamp: fileStamp(file),
    level: file.level,
    kind: file.kind,
    projectId: file.projectId,
    title: clip(titleOf(content) ?? file.label),
    body: content,
    label: file.label,
    path: file.path,
    itemId: null,
    updatedAt: file.stats.mtime.toISOString(),
  };
}

/**
 * What a file is about: its frontmatter's `description` (the CLI's memory files and rules carry one),
 * else its first heading. Null when it has neither, and the file's name stands in.
 */
export function titleOf(content: string): string | null {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1];
  const description = frontmatter ? /^\s*description:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim().replace(/^["']|["']$/g, '') : undefined;
  if (description) return description;
  const heading = /^#{1,6}\s+(.+)$/m.exec(content)?.[1]?.trim();
  return heading || null;
}

function clip(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > TITLE_MAX ? `${one.slice(0, TITLE_MAX - 1)}…` : one;
}

function fileStats(path: string): Stats | null {
  try {
    const stats = statSync(path);
    return stats.isFile() ? stats : null;
  } catch {
    return null;
  }
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function dirNames(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** The `.md` files under `dir`, `depth` levels of subdirectories deep at most, hidden entries skipped */
function markdownUnder(dir: string, depth = MAX_DEPTH): string[] {
  const out: string[] = [];
  const walk = (at: string, level: number): void => {
    let entries: string[];
    try {
      entries = readdirSync(at).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      if (out.length >= MAX_FILES_PER_ROOT) return;
      if (name.startsWith('.')) continue;
      const path = join(at, name);
      let stats: Stats;
      try {
        stats = statSync(path);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        if (level < depth) walk(path, level + 1);
      } else if (stats.isFile() && name.toLowerCase().endsWith('.md')) {
        out.push(path);
      }
    }
  };
  walk(dir, 0);
  return out;
}

function readHead(path: string): string | null {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  try {
    const buffer = Buffer.alloc(MAX_FILE_BYTES);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, null);
      if (n === 0) break;
      length += n;
    }
    return buffer.subarray(0, length).toString('utf8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}
