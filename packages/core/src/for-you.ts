import type { ForYouEntry, ForYouPage, ForYouReason, ForYouSnooze, JournalEntry, SharedProjectMessage, WorkItem } from '@claudio/shared';
import type { Db } from './db.ts';
import { isAssigned } from './intake.ts';
import { actorOf, inList } from './work-item-rows.ts';
import { WorkItemError } from './work-item-validation.ts';
import type { WorkItemService } from './work-items.ts';

/*
 * *For you* (plan §3.1, docs/mesh-shared-projects.md "For you"): across every project, shared or
 * not, what waits for the person: what is assigned to them, what waits for their decision or review,
 * and what mentions them, the proposed decisions they may approve, and the messages members (or their
 * agents) wrote to them rather than to a chat and they have not answered, each with its reasons, newest
 * first, a page at a time. Read from the rows every time: a shared project's rows are its projection,
 * so nothing here needs the mesh. A person may snooze an entry until a time (their own rows, by person).
 */

export const FOR_YOU_PAGE = 50;
export const FOR_YOU_PAGE_MAX = 200;
/** Mentions older than this are not looked at: *For you* is about what waits now */
const MENTION_DAYS = 90;
const NAME_MIN = 2;
/** How far ahead an entry may be snoozed */
export const SNOOZE_DAYS_MAX = 90;
const KEY = /^(item|entry|message):[\w-]{1,128}$/;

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
  /** The proposed decisions and memory entries this person may approve now, across every project */
  approvals(): JournalEntry[];
  /** The messages to this person without a chat that wait for an answer, across every shared project */
  messages?(): Array<{ projectId: string; message: SharedProjectMessage }>;
}

/** `GET /for-you` */
export function forYou(opts: ForYouOptions, query: { limit?: unknown; cursor?: unknown } = {}): ForYouPage {
  const limit = limitOf(query.limit);
  const after = cursorOf(query.cursor);
  const all = allEntries(opts);
  const hidden = snoozedKeys(opts);
  const entries = all.filter((e) => !hidden.has(e.key));
  const start = after ? entries.findIndex((e) => before(e, after)) : 0;
  const from = start < 0 ? entries.length : start;
  const page = entries.slice(from, from + limit);
  const last = page[page.length - 1];
  return {
    entries: page,
    total: entries.length,
    nextCursor: last && from + limit < entries.length ? Buffer.from(JSON.stringify([last.at, last.key])).toString('base64url') : null,
    snoozed: all.length - entries.length,
  };
}

/** `POST /for-you/snooze`: `created` tells a new snooze from one that moved a snooze already there */
export function snoozeForYou(opts: Pick<ForYouOptions, 'db' | 'person'>, body: unknown, now = Date.now()): { snooze: ForYouSnooze; created: boolean } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new WorkItemError('the body must be an object with key and until', 400);
  const { key, until } = body as { key?: unknown; until?: unknown };
  if (typeof key !== 'string' || !KEY.test(key)) throw new WorkItemError('key must be item:<id>, entry:<id> or message:<id>, as an entry of For you names it', 400);
  if (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(until) || Number.isNaN(Date.parse(until))) throw new WorkItemError('until must be an ISO time', 400);
  const at = Date.parse(until);
  if (at <= now) throw new WorkItemError('until must be in the future', 400);
  if (at > now + SNOOZE_DAYS_MAX * 24 * 60 * 60_000) throw new WorkItemError(`until must be within ${String(SNOOZE_DAYS_MAX)} days`, 400);
  const person = opts.person() ?? '';
  const sql = opts.db.connection;
  const created = !sql.prepare('SELECT 1 FROM for_you_snoozes WHERE person = ? AND key = ?').get(person, key);
  const iso = new Date(at).toISOString();
  sql
    .prepare('INSERT INTO for_you_snoozes (person, key, until, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (person, key) DO UPDATE SET until = excluded.until')
    .run(person, key, iso, new Date(now).toISOString());
  return { snooze: { key, until: iso }, created };
}

/** `DELETE /for-you/snooze/:key`: the undo. Nothing to undo is not an error: it is gone either way. */
export function unsnoozeForYou(opts: Pick<ForYouOptions, 'db' | 'person'>, key: string): void {
  opts.db.connection.prepare('DELETE FROM for_you_snoozes WHERE person = ? AND key = ?').run(opts.person() ?? '', key);
}

/** The keys this person has snoozed to a time still ahead; rows past it are dropped here */
function snoozedKeys(opts: ForYouOptions): Set<string> {
  const person = opts.person() ?? '';
  const sql = opts.db.connection;
  const now = new Date().toISOString();
  sql.prepare('DELETE FROM for_you_snoozes WHERE until <= ?').run(now);
  return new Set((sql.prepare('SELECT key FROM for_you_snoozes WHERE person = ? AND until > ?').all(person, now) as Array<{ key: string }>).map((r) => r.key));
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
    out.push({
      key: `item:${item.id}`,
      item,
      entry: null,
      message: null,
      projectId: item.projectId,
      projectName: opts.projectName(item.projectId) ?? '',
      shared: opts.isShared(item.projectId),
      reasons: sorted,
      at: sorted[0]?.at ?? item.updatedAt,
    });
  }
  // A proposed decision waits for this person's approval, in a project of Claudio that is still there
  for (const entry of opts.approvals()) {
    const projectName = opts.projectName(entry.projectId);
    if (projectName === null) continue;
    out.push({
      key: `entry:${entry.id}`,
      item: null,
      entry,
      message: null,
      projectId: entry.projectId,
      projectName,
      shared: opts.isShared(entry.projectId),
      reasons: [{ kind: 'approve', entryId: entry.id, at: entry.createdAt }],
      at: entry.createdAt,
    });
  }
  // A member wrote to this person, not to a chat of theirs, and nothing of theirs answered yet
  for (const { projectId, message } of opts.messages?.() ?? []) {
    const projectName = opts.projectName(projectId);
    if (projectName === null) continue;
    out.push({
      key: `message:${message.id}`,
      item: null,
      entry: null,
      message,
      projectId,
      projectName,
      shared: true,
      reasons: [{ kind: 'message', messageId: message.id, at: message.at }],
      at: message.at,
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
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
  const pattern = mentionPattern(names);
  if (!pattern) return [];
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

/**
 * The names a text mentions the person by, with `@`: their person's name and its first word, each of
 * two characters or more. What *For you* and the channel's bell look for.
 */
export function mentionNames(personName: string | null | undefined): string[] {
  const name = personName?.trim() ?? '';
  if (!name) return [];
  return [...new Set([name, name.split(/\s+/)[0] ?? name])].filter((n) => n.length >= NAME_MIN);
}

/**
 * The mention rule: `@` and one of `names` as a whole word, in any case, not inside another word or
 * an address; null when there is no name to look for
 */
export function mentionPattern(names: readonly string[]): RegExp | null {
  const usable = names.map((n) => n.trim()).filter((n) => n.length >= NAME_MIN);
  if (!usable.length) return null;
  return new RegExp(`(^|[^\\p{L}\\p{N}_@])@(${usable.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`, 'iu');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function before(entry: ForYouEntry, cursor: { at: string; key: string }): boolean {
  return entry.at < cursor.at || (entry.at === cursor.at && entry.key > cursor.key);
}

function limitOf(value: unknown): number {
  if (value === undefined || value === null || value === '') return FOR_YOU_PAGE;
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > FOR_YOU_PAGE_MAX) throw new WorkItemError(`limit must be a whole number from 1 to ${String(FOR_YOU_PAGE_MAX)}`, 400);
  return n;
}

function cursorOf(value: unknown): { at: string; key: string } | null {
  if (value === undefined || value === null || value === '') return null;
  try {
    if (typeof value !== 'string') throw new Error('not text');
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') return { at: parsed[0], key: parsed[1] };
  } catch {
    // answered below
  }
  throw new WorkItemError('cursor must be the nextCursor of the previous page', 400);
}
