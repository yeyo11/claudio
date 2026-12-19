import type { ForYouEntry, ForYouPage, ForYouReason, WorkItem } from '@claudio/shared';
import type { Db } from './db.ts';
import { isAssigned } from './intake.ts';
import { actorOf, inList } from './work-item-rows.ts';
import { WorkItemError } from './work-item-validation.ts';
import type { WorkItemService } from './work-items.ts';

/*
 * *For you* (plan §3.1, docs/mesh-shared-projects.md "For you"): across every project, shared or
 * not, what waits for the person: what is assigned to them, what waits for their decision or review,
 * and what mentions them, each with its reasons, newest first, a page at a time. Read from the rows
 * every time: a shared project's rows are its projection, so nothing here needs the mesh.
 */

export const FOR_YOU_PAGE = 50;
export const FOR_YOU_PAGE_MAX = 200;
/** Mentions older than this are not looked at: *For you* is about what waits now */
const MENTION_DAYS = 90;
const NAME_MIN = 2;

export interface ForYouOptions {
  db: Db;
  items: Pick<WorkItemService, 'cards'>;
  /** A project's name; null for one that is not in Claudio any more, whose items are left out */
  projectName(projectId: string): string | null;
  isShared(projectId: string): boolean;
  /** This device's person id, when it has one */
  person(): string | null;
  /** The names a comment mentions the person by, with `@`: their person's name, and its first word */
  names(): string[];
}

/** `GET /for-you` */
export function forYou(opts: ForYouOptions, query: { limit?: unknown; cursor?: unknown } = {}): ForYouPage {
  const limit = limitOf(query.limit);
  const after = cursorOf(query.cursor);
  const entries = allEntries(opts);
  const start = after ? entries.findIndex((e) => before(e, after)) : 0;
  const from = start < 0 ? entries.length : start;
  const page = entries.slice(from, from + limit);
  const last = page[page.length - 1];
  return {
    entries: page,
    total: entries.length,
    nextCursor: last && from + limit < entries.length ? Buffer.from(JSON.stringify([last.at, last.item.id])).toString('base64url') : null,
  };
}

function allEntries(opts: ForYouOptions): ForYouEntry[] {
  const me = opts.person();
  const items = opts.items.cards({}).filter((item) => opts.projectName(item.projectId) !== null);
  const byId = new Map(items.map((i) => [i.id, i]));
  const reasons = new Map<string, ForYouReason[]>();
  const add = (itemId: string, reason: ForYouReason): void => void reasons.set(itemId, [...(reasons.get(itemId) ?? []), reason]);
  const changed = lastChanges(opts.db, items.map((i) => i.id));
  const when = (item: WorkItem, ...changes: string[]): string => changes.map((c) => changed.get(`${item.id}\u0000${c}`)).find((at) => at !== undefined) ?? item.updatedAt;

  for (const item of items) {
    if (item.status === 'done') continue;
    const assigned = isAssigned(item, me);
    if (assigned) add(item.id, { kind: 'assigned', at: when(item, 'assignees', 'assignee', 'created') });
    if (item.waiting) add(item.id, { kind: 'decision', waiting: item.waiting, at: when(item, 'waiting') });
    if (item.status === 'in_review' && !item.activeLink && item.type !== 'epic' && (assigned || !opts.isShared(item.projectId))) {
      add(item.id, { kind: 'review', at: when(item, 'status') });
    }
  }
  for (const mention of mentions(opts, byId)) add(mention.itemId, mention.reason);

  const out: ForYouEntry[] = [];
  for (const [itemId, list] of reasons) {
    const item = byId.get(itemId);
    if (!item) continue;
    const sorted = [...list].sort((a, b) => b.at.localeCompare(a.at));
    out.push({ item, projectName: opts.projectName(item.projectId) ?? '', shared: opts.isShared(item.projectId), reasons: sorted, at: sorted[0]?.at ?? item.updatedAt });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || a.item.id.localeCompare(b.item.id));
}

/** The newest history entry of each item and change, keyed `<item>\0<change>` */
function lastChanges(db: Db, ids: readonly string[]): Map<string, string> {
  if (!ids.length) return new Map();
  const rows = db.connection
    .prepare(
      `SELECT item_id, change, MAX(created_at) AS at FROM work_item_history
       WHERE item_id IN (SELECT value FROM json_each(?)) AND change IN ('assignees', 'assignee', 'created', 'waiting', 'status')
       GROUP BY item_id, change`,
    )
    .all(inList(ids)) as Array<{ item_id: string; change: string; at: string }>;
  return new Map(rows.map((r) => [`${r.item_id}\u0000${r.change}`, r.at]));
}

/**
 * Comments of open items that name the person with `@` (their name, or its first word, as a whole
 * word in any case), written by anyone but the person here: another member, or an agent.
 */
function mentions(opts: ForYouOptions, items: ReadonlyMap<string, WorkItem>): Array<{ itemId: string; reason: ForYouReason }> {
  const names = [...new Set(opts.names().map((n) => n.trim()).filter((n) => n.length >= NAME_MIN))];
  if (!names.length || !items.size) return [];
  const since = new Date(Date.now() - MENTION_DAYS * 24 * 60 * 60_000).toISOString();
  const like = names.map(() => 'c.body LIKE ?').join(' OR ');
  const rows = opts.db.connection
    .prepare(
      `SELECT c.id, c.item_id, c.author_kind, c.author_role, c.author_person, c.body, c.created_at FROM work_item_comments c
       WHERE c.created_at >= ? AND NOT (c.author_kind = 'person' AND c.author_person IS NULL) AND (${like})
       ORDER BY c.created_at`,
    )
    .all(since, ...names.map((n) => `%@${n.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`)) as Array<{
    id: string;
    item_id: string;
    author_kind: string | null;
    author_role: string | null;
    author_person: string | null;
    body: string;
    created_at: string;
  }>;
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_@])@(${names.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`, 'iu');
  const me = opts.person();
  const out: Array<{ itemId: string; reason: ForYouReason }> = [];
  for (const row of rows) {
    const item = items.get(row.item_id);
    if (!item || item.status === 'done' || (me !== null && row.author_person === me && row.author_kind === 'person')) continue;
    if (!pattern.test(row.body)) continue;
    out.push({ itemId: row.item_id, reason: { kind: 'mention', commentId: row.id, by: actorOf(row.author_kind, row.author_role, row.author_person), at: row.created_at } });
  }
  return out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function before(entry: ForYouEntry, cursor: { at: string; id: string }): boolean {
  return entry.at < cursor.at || (entry.at === cursor.at && entry.item.id > cursor.id);
}

function limitOf(value: unknown): number {
  if (value === undefined || value === null || value === '') return FOR_YOU_PAGE;
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > FOR_YOU_PAGE_MAX) throw new WorkItemError(`limit must be a whole number from 1 to ${String(FOR_YOU_PAGE_MAX)}`, 400);
  return n;
}

function cursorOf(value: unknown): { at: string; id: string } | null {
  if (value === undefined || value === null || value === '') return null;
  try {
    if (typeof value !== 'string') throw new Error('not text');
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') return { at: parsed[0], id: parsed[1] };
  } catch {
    // answered below
  }
  throw new WorkItemError('cursor must be the nextCursor of the previous page', 400);
}
