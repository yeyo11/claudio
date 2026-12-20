import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  isRecord,
  type ClaudioEvent,
  type CreateJournalEntryRequest,
  type JournalApproval,
  type JournalChangeAction,
  type JournalDecision,
  type JournalEntry,
  type JournalEntryKind,
  type JournalEntryStatus,
  type JournalPage,
  type JournalRejectedOption,
  type WorkItemActor,
  type WorkItemRef,
  type WorkItemSource,
} from '@claudio/shared';
import type { Db } from './db.ts';
import type { DecisionEngine } from './decisions/engine.ts';
import { DocumentPathError, pathSegments } from './document-paths.ts';
import type { ClaudioEventInput } from './events.ts';
import { EMPTY_SECTION, type LessonSection } from './lessons/render.ts';
import type { MemorySearchQuery } from './memory-search/index.ts';
import { MAX_QUERY_LENGTH } from './memory-search/query.ts';
import { escapeMentions } from './prompt-data.ts';
import { pasted, PASTED_NOTE } from './prompt-rules.ts';
import { actorOf } from './work-item-rows.ts';
import { PERSON, WorkItemError } from './work-item-validation.ts';

/**
 * A project's journal: Claudio's own record of the decisions taken and the items closed, beside the
 * CLI's memory (docs/plans/project-ecosystem.md, decision 32). Rows in the shared database, newest
 * first when read, and handed to every flow run with `--append-system-prompt` through
 * {@link JournalService.handoff}.
 *
 * Three things write it: an item reaching `done` (once per item, whoever moved it), a memory
 * proposal addressed to the journal once a person approves it, and a person by hand. Every entry
 * records who wrote it and, when it needed one, who approved it.
 *
 * In a shared project the journal is the project's shared memory (docs/mesh-shared-memory.md): its
 * decisions, notes and approved memory travel as ops of the shared log, and a decision or a memory
 * entry binds once the approvals the owner's rule asks for are in. The rows are a copy of the
 * projection, kept by `SharedMemory`; this class only knows which project is shared and its rule.
 */

/**
 * What a flow run is handed at most. The journal travels as one argument of `claude`, which Linux
 * caps at 128 KiB, and it is read by every run on top of the role's own prompt: a few thousand
 * tokens of the newest entries is what a member needs to know what was decided, not the whole story.
 */
export const JOURNAL_HANDOFF_BYTES = 16 * 1024;
/** An entry that could not be handed whole is a document, and belongs in the documents folder */
export const JOURNAL_ENTRY_MAX = 8_000;
export const JOURNAL_PAGE_DEFAULT = 50;
export const JOURNAL_PAGE_MAX = 200;
/** A decision's title, in characters: the daemon's bound */
export const JOURNAL_TITLE_MAX = 200;
/** Options a decision rejected, and the items, chats and files it names, each: the daemon's bound */
export const JOURNAL_LINKS_MAX = 32;
const PATH_MAX = 1024;
const CHAT_ID_MAX = 256;

/** What the journal needs of the shared projects (docs/mesh-shared-memory.md) */
export interface JournalSharing {
  /**
   * Null for a project that is not shared. Otherwise why this person cannot write its memory now (null
   * when they can: a viewer, a removed member and a stopped mesh cannot), how many approvals the
   * owner's rule asks for, and whether this person is an approver.
   */
  memoryPolicy(projectId: string): { refusal: { message: string; statusCode: 403 | 503 } | null; needed: number; approver: boolean } | null;
  /** The shared ids of the entries that have one */
  sharedEntryIds(entryIds: readonly string[]): Map<string, string>;
}

/** A shared entry as the rows hold it, read from the projection: every value checked, since another member wrote it */
export interface SharedEntrySnapshot {
  kind: Extract<JournalEntryKind, 'decision' | 'note' | 'memory'>;
  text: string;
  itemId: string | null;
  documentPath: string | null;
  decision: Omit<JournalDecision, 'supersededBy'> | null;
  author: WorkItemActor;
  createdAt: string;
  status: JournalEntryStatus;
  approvals: JournalApproval[];
  approvalsNeeded: number;
  withdrawal: JournalApproval | null;
}

export interface JournalServiceDeps {
  db: Db;
  /** Told of every change once it is committed */
  emit?: (event: ClaudioEventInput) => void;
  /** An item as an entry's chip shows it; null once it is gone */
  item?: (itemId: string) => WorkItemRef | null;
  /** The chats and orchestration tasks that worked on an item, for its `closed` entry */
  sources?: (itemId: string) => WorkItemSource[];
  /** The decision engine, for `journal.relevance`; without it the handoff is newest first */
  decisions?: Pick<DecisionEngine, 'ask'>;
  /** The Lessons section of a project's runs; it opens the handoff and counts against its cap */
  lessons?: (projectId: string) => LessonSection;
  /** The memory index's search, to put the entries that match a run's item first; without it the handoff is newest first */
  search?: (query: MemorySearchQuery) => { hits: ReadonlyArray<{ ref: string; score: number }> };
  /** Which projects are shared, and their approval rule; without it no project is */
  shared?: JournalSharing;
}

/** What a run is about: the card or task it is handed the journal for */
export interface JournalTopic {
  title: string;
  criteria: string[];
  description?: string | null;
  /** The item itself: entries about it rank higher in the search */
  itemId?: string | null;
}

/** Most relevant first: what the engine scored an entry decides only where it stands in the handoff */
const RELEVANCE_RANK: Record<string, number> = { essential: 3, relevant: 2, related: 1, irrelevant: 0 };
/** As many entries as the point's question batch holds (`points.ts`); older ones follow, newest first */
const RELEVANCE_ENTRIES = 40;
const RELEVANCE_LINES_MAX = 240;
/** The search's own ceiling (`MEMORY_SEARCH_LIMIT_MAX`): the best matches, then the newest */
const SEARCH_ENTRIES = 50;
const JOURNAL_REF = 'journal:';
/**
 * Below this a hit matched only words every entry holds (`the`, `and`: FTS5 has no stop words), whose
 * BM25 weight is clamped to about zero; it says nothing about the work and is left to the newest-first tail.
 */
const SEARCH_SCORE_MIN = 1e-3;

/** What {@link JournalService.handoff} hands a flow run: the prompt text and what it holds. */
export interface JournalHandoff {
  /** Empty when the journal is */
  text: string;
  entries: number;
  /** Of the whole text, lessons included */
  bytes: number;
  /** Lessons the text opens with, and the bytes of their section */
  lessons: number;
  lessonBytes: number;
}

/** What Claudio itself writes, beside the kinds a person may. */
export interface JournalWrite {
  kind: JournalEntryKind;
  text: string;
  itemId?: string | null;
  author: WorkItemActor;
  approvedBy?: WorkItemActor | null;
  proposalId?: string | null;
  documentPath?: string | null;
  sources?: WorkItemSource[];
  decision?: Omit<JournalDecision, 'supersededBy'> | null;
}

interface EntryRow {
  seq: number;
  id: string;
  project_id: string;
  kind: string;
  text: string;
  item_id: string | null;
  author_kind: string;
  author_role: string | null;
  approved_by_kind: string | null;
  approved_by_role: string | null;
  proposal_id: string | null;
  document_path: string | null;
  sources: string;
  created_at: string;
  status: string;
  decision: string | null;
  supersedes: string | null;
  approvals: string;
  approvals_needed: number;
  author_person: string | null;
  withdrawal: string | null;
}

const KINDS: Record<JournalEntryKind, true> = { closed: true, decision: true, memory: true, note: true };
const STATUSES: Record<JournalEntryStatus, true> = { proposed: true, approved: true, superseded: true, withdrawn: true };
/** What a decision's structure is made of in a request: any of these makes its text written out from them */
const STRUCTURE = ['title', 'context', 'decided', 'rejected'] as const;
const DECISION_ONLY = [...STRUCTURE, 'items', 'chats', 'files', 'supersedes'] as const;

/** The search query for a run's item: its title, description and criteria, kept under the search's length cap */
function topicQuery(topic: JournalTopic): string {
  const text = [topic.title, topic.description ?? '', ...topic.criteria].map((part) => part.trim()).filter(Boolean).join('\n');
  if (text.length <= MAX_QUERY_LENGTH) return text;
  // Cut at a word boundary: half a word would search for a word nobody wrote
  const cut = text.slice(0, MAX_QUERY_LENGTH);
  const space = cut.search(/\s\S*$/);
  return space > 0 ? cut.slice(0, space) : cut;
}

export class JournalService {
  private readonly sql: DatabaseSync;

  constructor(private readonly deps: JournalServiceDeps) {
    this.sql = deps.db.connection;
  }

  // ---------- reading ----------

  /** Newest first. `before` is the `nextBefore` of the page read last. */
  page(projectId: string, query: { limit?: unknown; before?: unknown } = {}): JournalPage {
    const limit = pageLimit(query.limit);
    const before = cursor(query.before);
    const params: SQLInputValue[] = [projectId];
    if (before !== null) params.push(before);
    // One more than asked, to know whether another page follows without counting again
    const rows = this.sql
      .prepare(`SELECT * FROM journal_entries WHERE project_id = ?${before !== null ? ' AND seq < ?' : ''} ORDER BY seq DESC LIMIT ${String(limit + 1)}`)
      .all(...params) as unknown as EntryRow[];
    const shown = rows.slice(0, limit);
    const total = (this.sql.prepare('SELECT COUNT(*) AS n FROM journal_entries WHERE project_id = ?').get(projectId) as { n: number }).n;
    const handoff = this.handoff(projectId);
    const last = shown.at(-1);
    return {
      entries: shown.map((r) => this.entryOf(r)),
      total,
      handed: { entries: handoff.entries, bytes: handoff.bytes, lessons: handoff.lessons, lessonBytes: handoff.lessonBytes },
      nextBefore: rows.length > limit && last ? String(last.seq) : null,
    };
  }

  /**
   * The proposals this person may approve now, in every project: what *For you* lists. Only a shared
   * project has any, and only the rows still proposed are looked at.
   */
  awaitingApproval(): JournalEntry[] {
    const rows = this.sql.prepare("SELECT * FROM journal_entries WHERE status = 'proposed' AND kind IN ('decision', 'memory') ORDER BY seq").all() as unknown as EntryRow[];
    return rows.map((r) => this.entryOf(r)).filter((e) => e.mayApprove);
  }

  find(entryId: string): JournalEntry | null {
    const row = this.sql.prepare('SELECT * FROM journal_entries WHERE id = ?').get(entryId) as EntryRow | undefined;
    return row ? this.entryOf(row) : null;
  }

  /**
   * What a flow run is handed: the newest entries that fit {@link JOURNAL_HANDOFF_BYTES}, newest
   * first. It stops at the first entry that does not fit rather than skipping it, so what a run
   * reads is always the recent story without a hole in it.
   */
  handoff(projectId: string): JournalHandoff {
    return this.hand(projectId, this.recent(projectId));
  }

  /**
   * The handoff for a run about `topic`: the journal entries the memory search ranks best for the
   * item's title, description and criteria first, then the newest, inside the same byte budget
   * (docs/plans/people-projects-mesh.md §6.4). With `journal.relevance` active the engine then orders
   * the head of that list by how much the topic needs each entry; this code still renders, wraps and
   * cuts them to the byte budget, so nothing the engine says can grow the handoff or drop the
   * wrapper. Anything short of a confident answer keeps the search's order, and a search that finds
   * nothing or fails is {@link handoff}.
   */
  async handoffFor(projectId: string, topic: JournalTopic): Promise<JournalHandoff> {
    const ranked = this.ranked(projectId, topic);
    const rows = ranked ?? this.recent(projectId);
    const order = ranked ? 'the ones that match this work first, then the newest' : 'newest first';
    const engine = this.deps.decisions;
    if (!engine || rows.length < 2) return this.hand(projectId, rows, order);
    try {
      const head = rows.slice(0, RELEVANCE_ENTRIES);
      const outcome = await engine.ask(
        'journal.relevance',
        {
          kind: 'work_item',
          id: null,
          data: {
            title: topic.title,
            criteria: topic.criteria,
            entries: head.map((row) => {
              const entry = this.entryOf(row);
              return { id: row.id, title: `${entry.kind}${entry.item ? ` ${entry.item.key}` : ''}`, lines: entry.text.trim().split('\n').slice(0, 3).join(' ').slice(0, RELEVANCE_LINES_MAX) };
            }),
          },
        },
        { projectId },
      );
      if (!outcome.act || !outcome.answers) return this.hand(projectId, rows, order);
      const answers = outcome.answers;
      const rank = (row: EntryRow): number => {
        const answer = answers[row.id];
        return answer?.kind === 'score' ? (RELEVANCE_RANK[answer.value] ?? 1) : 1;
      };
      // Array.sort is stable: equal scores keep the order they came in, the search's or the newest first
      const ordered = [...head].sort((a, b) => rank(b) - rank(a));
      return this.hand(projectId, [...ordered, ...rows.slice(RELEVANCE_ENTRIES)], 'the ones this work needs most first');
    } catch {
      return this.hand(projectId, rows, order);
    }
  }

  /**
   * The project's journal entries that match `topic` best, then the newest not among them; null when
   * there is no search, nothing to ask it or nothing it found, so the caller keeps the newest first.
   * A search that fails is the same null: the handoff never waits on, or breaks with, the index.
   */
  private ranked(projectId: string, topic: JournalTopic): EntryRow[] | null {
    const search = this.deps.search;
    if (!search) return null;
    const q = topicQuery(topic);
    if (!q) return null;
    let ids: string[];
    try {
      const { hits } = search({ q, projectId, levels: ['project'], kinds: ['journal'], limit: SEARCH_ENTRIES, itemId: topic.itemId ?? null });
      ids = hits.filter((h) => h.score > SEARCH_SCORE_MIN && h.ref.startsWith(JOURNAL_REF)).map((h) => h.ref.slice(JOURNAL_REF.length));
    } catch {
      return null;
    }
    if (!ids.length) return null;
    // The index is derived and may lag a removal: only rows that still exist, and of this project
    const found = this.sql
      .prepare(`SELECT * FROM journal_entries WHERE project_id = ? AND status <> 'withdrawn' AND id IN (${ids.map(() => '?').join(', ')})`)
      .all(projectId, ...ids) as unknown as EntryRow[];
    if (!found.length) return null;
    const byId = new Map(found.map((row) => [row.id, row]));
    const best = ids.flatMap((id) => byId.get(id) ?? []);
    const taken = new Set(best.map((row) => row.id));
    return [...best, ...this.recent(projectId).filter((row) => !taken.has(row.id))];
  }

  /** The newest rows, as many as could ever fit the cap */
  private recent(projectId: string): EntryRow[] {
    // No entry renders under 16 bytes, so no more than this many can ever fit the cap
    const most = Math.ceil(JOURNAL_HANDOFF_BYTES / 16);
    return this.sql.prepare(`SELECT * FROM journal_entries WHERE project_id = ? AND status <> 'withdrawn' ORDER BY seq DESC LIMIT ${String(most)}`).all(projectId) as unknown as EntryRow[];
  }

  /**
   * The entries in the order given, up to {@link JOURNAL_HANDOFF_BYTES}. It stops at the first entry
   * that does not fit rather than skipping it, so what a run reads has no hole in its order.
   */
  private hand(projectId: string, rows: readonly EntryRow[], order = 'newest first'): JournalHandoff {
    const header =
      `# Project journal\n\nClaudio's record of this project: decisions taken and work items closed, ${order}. The whole team shares it. Do not edit it: propose what the team should remember in your result's \`memoryProposals\`.\n`;
    const lines: string[] = [];
    // The block that marks the entries, and its note, count against the cap as well
    let bytes = Buffer.byteLength(header) + Buffer.byteLength(`${pasted('', '00000000')}\n\n${PASTED_NOTE}\n`);
    // Lessons come first and count against the cap; the entries get what is left
    const section = this.deps.lessons?.(projectId) ?? EMPTY_SECTION;
    const lead = section.text ? `${section.text}\n` : '';
    bytes += Buffer.byteLength(lead);
    // A superseded decision is ranked down: after every entry that still holds, in the order given
    const ordered = [...rows.filter((r) => r.status !== 'superseded'), ...rows.filter((r) => r.status === 'superseded')];
    for (const row of ordered) {
      const line = this.render(this.entryOf(row));
      // Measured as the block writes it: an escaped `@` takes six bytes
      const size = Buffer.byteLength(escapeMentions(line)) + 1;
      if (bytes + size > JOURNAL_HANDOFF_BYTES) break;
      bytes += size;
      lines.push(line);
    }
    const handed = { lessons: section.lessons.length, lessonBytes: section.bytes };
    // With lessons and no entries, the section and the note: the note is written once, at the end
    if (!lines.length) {
      if (!section.text) return { text: '', entries: 0, bytes: 0, lessons: 0, lessonBytes: 0 };
      const only = `${section.text}\n${PASTED_NOTE}\n`;
      return { text: only, entries: 0, bytes: Buffer.byteLength(only), ...handed };
    }
    // Entries are people's words and runs' summaries: marked as pasted content, and said so
    const text = `${lead}${header}\n${pasted(lines.join('\n'))}\n\n${PASTED_NOTE}\n`;
    return { text, entries: lines.length, bytes: Buffer.byteLength(text), ...handed };
  }

  // ---------- writing ----------

  /**
   * An entry a person writes by hand: a decision or a note. A decision may carry its structure
   * (`title`, `context`, `decided`, `rejected`, the items, chats and files it names, the decision it
   * supersedes); its text is then written out from it.
   */
  create(projectId: string, input: CreateJournalEntryRequest): JournalEntry {
    const body = (isRecord(input) ? input : {}) as Partial<CreateJournalEntryRequest> & Record<string, unknown>;
    const kind = body.kind ?? 'note';
    if (kind !== 'decision' && kind !== 'note') throw new WorkItemError('kind must be one of decision, note: closed and memory entries are written by Claudio', 400);
    const shared = this.deps.shared?.memoryPolicy(projectId) ?? null;
    if (shared?.refusal) throw new WorkItemError(shared.refusal.message, shared.refusal.statusCode);
    const itemId = body.itemId ?? null;
    if (itemId !== null) {
      if (typeof itemId !== 'string') throw new WorkItemError('itemId must be text', 400);
      const item = this.deps.item?.(itemId);
      if (this.deps.item && !item) throw new WorkItemError('work item not found', 404);
    }
    if (kind === 'note') {
      const given = DECISION_ONLY.filter((field) => body[field] !== undefined && body[field] !== null);
      if (given.length) throw new WorkItemError(`only a decision has ${given.join(', ')}`, 400);
      return this.add(projectId, { kind, text: entryText(body.text), itemId, author: PERSON, documentPath: documentPath(body.documentPath) });
    }
    const decision = this.decisionOf(projectId, body);
    const structured = STRUCTURE.some((field) => body[field] !== undefined && body[field] !== null);
    const text = structured ? entryText(renderDecision(decision)) : entryText(body.text);
    return this.add(projectId, { kind, text, itemId, author: PERSON, documentPath: documentPath(body.documentPath), decision });
  }

  /** Any entry, as Claudio writes it: the checks on the text and the path still hold. */
  add(projectId: string, input: JournalWrite): JournalEntry {
    if (!KINDS[input.kind]) throw new WorkItemError(`unknown journal entry kind: ${String(input.kind)}`, 400);
    const id = randomUUID();
    const decision = input.kind === 'decision' ? (input.decision ?? decisionOfText(input.text)) : null;
    // In a shared project a decision or a memory entry waits for the read of the projection, which says
    // whether its approvals are in; anywhere else, and a note, binds when written
    const shared = this.deps.shared?.memoryPolicy(projectId) ?? null;
    const proposed = shared !== null && (input.kind === 'decision' || input.kind === 'memory');
    this.insert(
      id,
      projectId,
      { ...input, text: entryText(input.text), documentPath: documentPath(input.documentPath), decision },
      false,
      { status: proposed ? 'proposed' : 'approved', approvals: [], approvalsNeeded: proposed ? shared.needed : 0 },
    );
    const entry = this.find(id);
    if (!entry) throw new Error('the journal entry was not persisted');
    this.announce(entry, 'added');
    if (!shared && entry.status === 'approved' && decision?.supersedes) this.supersede(decision.supersedes);
    return entry;
  }

  /**
   * A shared entry the projection holds, into the rows (`SharedMemory`): created when `entryId` is
   * null, else its status, approvals and links brought to the projection's. An entry is never edited
   * in the log, so its kind, text and author stay as first written.
   */
  applyShared(projectId: string, entryId: string | null, snap: SharedEntrySnapshot): JournalEntry {
    const decision = snap.decision ? { ...snap.decision, rejected: snap.decision.rejected.map((r) => ({ ...r })) } : null;
    if (entryId === null) {
      const id = randomUUID();
      this.insert(
        id,
        projectId,
        { kind: snap.kind, text: snap.text, itemId: snap.itemId, author: snap.author, documentPath: snap.documentPath, decision },
        false,
        { status: snap.status, approvals: snap.approvals, approvalsNeeded: snap.approvalsNeeded, createdAt: snap.createdAt, withdrawal: snap.withdrawal },
      );
      const entry = this.find(id);
      if (!entry) throw new Error('the journal entry was not persisted');
      this.announce(entry, 'added');
      return entry;
    }
    const row = this.row(entryId);
    if (!row) throw new WorkItemError('journal entry not found', 404);
    const next = {
      status: snap.status,
      decision: decision ? JSON.stringify(decision) : null,
      supersedes: decision?.supersedes ?? null,
      approvals: JSON.stringify(snap.approvals),
      approvals_needed: snap.approvalsNeeded,
      item_id: snap.itemId,
      withdrawal: snap.withdrawal ? JSON.stringify(snap.withdrawal) : null,
    };
    const same =
      row.status === next.status &&
      row.decision === next.decision &&
      row.supersedes === next.supersedes &&
      row.approvals === next.approvals &&
      row.approvals_needed === next.approvals_needed &&
      row.item_id === next.item_id &&
      row.withdrawal === next.withdrawal;
    if (!same) {
      this.sql
        .prepare('UPDATE journal_entries SET status = ?, decision = ?, supersedes = ?, approvals = ?, approvals_needed = ?, item_id = ?, withdrawal = ? WHERE id = ?')
        .run(next.status, next.decision, next.supersedes, next.approvals, next.approvals_needed, next.item_id, next.withdrawal, entryId);
    }
    const entry = this.find(entryId);
    if (!entry) throw new Error('the journal entry is gone');
    if (!same) this.announce(entry, 'updated');
    return entry;
  }

  /** A shared entry whose create no longer counts (its author was removed before writing it) leaves the journal */
  removeShared(entryId: string): void {
    const entry = this.find(entryId);
    if (!entry) return;
    this.sql.prepare('DELETE FROM journal_entries WHERE id = ?').run(entryId);
    this.announce(entry, 'removed');
  }

  /**
   * What the memory search marks on its journal hits: each entry's status, and whether another member
   * of a shared project wrote it. Entries that are gone are left out.
   */
  marks(entryIds: readonly string[]): Map<string, { status: JournalEntryStatus; teammate: boolean }> {
    if (!entryIds.length) return new Map();
    const rows = this.sql
      .prepare('SELECT id, status, author_person FROM journal_entries WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(entryIds)) as unknown as Array<{ id: string; status: string; author_person: string | null }>;
    return new Map(rows.map((r) => [r.id, { status: statusOf(r.status), teammate: r.author_person !== null }]));
  }

  /** A decision's structure from a request, checked: the decision it supersedes is one of this project's */
  private decisionOf(projectId: string, body: Partial<CreateJournalEntryRequest> & Record<string, unknown>): Omit<JournalDecision, 'supersededBy'> {
    const decided = optionalText(body.decided, 'decided') ?? '';
    const base = decided || (typeof body.text === 'string' ? body.text.trim() : '');
    if (!base) throw new WorkItemError('a decision needs text or decided', 400);
    const title = body.title === undefined || body.title === null ? firstLine(base) : titleOf(body.title);
    const rejected = listOf(body.rejected, 'rejected').map((r, i): JournalRejectedOption => {
      if (!isRecord(r)) throw new WorkItemError(`rejected[${String(i)}] must be { option, why }`, 400);
      const option = optionalText(r.option, `rejected[${String(i)}].option`);
      if (!option) throw new WorkItemError(`rejected[${String(i)}].option is required`, 400);
      return { option, why: optionalText(r.why, `rejected[${String(i)}].why`) ?? null };
    });
    const items = listOf(body.items, 'items').map((id, i) => {
      if (typeof id !== 'string') throw new WorkItemError(`items[${String(i)}] must be the id of a work item`, 400);
      if (this.deps.item && !this.deps.item(id)) throw new WorkItemError(`items[${String(i)}]: work item not found`, 404);
      return id;
    });
    const chats = listOf(body.chats, 'chats').map((id, i) => {
      if (typeof id !== 'string' || !id || id.length > CHAT_ID_MAX || /\p{Cc}/u.test(id)) throw new WorkItemError(`chats[${String(i)}] must be a chat id`, 400);
      return id;
    });
    const files = listOf(body.files, 'files').map((path, i) => {
      const clean = documentPath(path);
      if (!clean || clean.length > PATH_MAX) throw new WorkItemError(`files[${String(i)}] must be a path inside the project`, 400);
      return clean;
    });
    let supersedes: string | null = null;
    if (body.supersedes !== undefined && body.supersedes !== null) {
      if (typeof body.supersedes !== 'string') throw new WorkItemError('supersedes must be the id of a decision', 400);
      const old = this.row(body.supersedes);
      if (!old || old.project_id !== projectId) throw new WorkItemError('supersedes: no decision of this project has that id', 404);
      if (old.kind !== 'decision') throw new WorkItemError('supersedes: a decision supersedes a decision', 400);
      supersedes = old.id;
    }
    return { title, context: optionalText(body.context, 'context') ?? '', decided: base, rejected, items: [...new Set(items)], chats: [...new Set(chats)], files: [...new Set(files)], supersedes };
  }

  /** A decision of a project that is not shared, replaced by an approved one */
  private supersede(entryId: string): void {
    const result = this.sql.prepare("UPDATE journal_entries SET status = 'superseded' WHERE id = ? AND kind = 'decision' AND status <> 'superseded'").run(entryId);
    if (Number(result.changes) === 0) return;
    const entry = this.find(entryId);
    if (entry) this.announce(entry, 'updated');
  }

  private row(entryId: string): EntryRow | null {
    return (this.sql.prepare('SELECT * FROM journal_entries WHERE id = ?').get(entryId) as EntryRow | undefined) ?? null;
  }

  /**
   * The entry of an item that reached `done`, written once per item: closing it again after it was
   * reopened keeps the first. Null when it already had one.
   */
  recordClosed(itemId: string, approvedBy: WorkItemActor): JournalEntry | null {
    const row = this.sql.prepare('SELECT project_id, title FROM work_items WHERE id = ?').get(itemId) as { project_id: string; title: string } | undefined;
    if (!row) return null;
    const id = randomUUID();
    const written = this.insert(
      id,
      row.project_id,
      { kind: 'closed', text: row.title, itemId, author: { kind: 'system', role: null }, approvedBy, sources: this.deps.sources?.(itemId) ?? [] },
      true,
    );
    if (!written) return null;
    const entry = this.find(id);
    if (entry) this.announce(entry, 'added');
    return entry;
  }

  remove(entryId: string): JournalEntry {
    const entry = this.find(entryId);
    if (!entry) throw new WorkItemError('journal entry not found', 404);
    if (entry.sharedId) throw new WorkItemError("a shared project's memory keeps every entry: write a decision that supersedes it instead", 409);
    this.sql.prepare('DELETE FROM journal_entries WHERE id = ?').run(entryId);
    this.announce(entry, 'removed');
    return entry;
  }

  /**
   * Hears the feed for items reaching `done`. Whoever moved it is who approved it: under the flow
   * only a person does (decision 29); an orchestration node that completes can too, and says so.
   */
  observe(event: ClaudioEvent): void {
    if (event.type !== 'workitem.moved' || event.status !== 'done' || event.previousStatus === 'done') return;
    try {
      this.recordClosed(event.itemId, event.actor);
    } catch {
      // The move already happened; a journal that could not be written must not undo it or break the feed
    }
  }

  // ---------- rows ----------

  /** False when `ignoreDuplicate` swallowed a second `closed` entry for the same item. */
  private insert(
    id: string,
    projectId: string,
    input: JournalWrite,
    ignoreDuplicate: boolean,
    state: { status: JournalEntryStatus; approvals: JournalApproval[]; approvalsNeeded: number; createdAt?: string; withdrawal?: JournalApproval | null } = { status: 'approved', approvals: [], approvalsNeeded: 0 },
  ): boolean {
    const decision = input.decision ?? null;
    const result = this.sql
      .prepare(
        `INSERT ${ignoreDuplicate ? 'OR IGNORE ' : ''}INTO journal_entries (id, project_id, kind, text, item_id, author_kind, author_role,
           approved_by_kind, approved_by_role, proposal_id, document_path, sources, created_at,
           status, decision, supersedes, approvals, approvals_needed, author_person, withdrawal)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        input.kind,
        input.text,
        input.itemId ?? null,
        input.author.kind,
        input.author.role ?? null,
        input.approvedBy?.kind ?? null,
        input.approvedBy ? (input.approvedBy.role ?? null) : null,
        input.proposalId ?? null,
        input.documentPath ?? null,
        JSON.stringify(input.sources ?? []),
        state.createdAt ?? new Date().toISOString(),
        state.status,
        decision ? JSON.stringify(decision) : null,
        decision?.supersedes ?? null,
        JSON.stringify(state.approvals),
        state.approvalsNeeded,
        input.author.person ?? null,
        state.withdrawal ? JSON.stringify(state.withdrawal) : null,
      );
    return Number(result.changes) > 0;
  }

  private entryOf(row: EntryRow): JournalEntry {
    const status = statusOf(row.status);
    const approvals = approvalsOf(row.approvals);
    const kind = (KINDS[row.kind as JournalEntryKind] ? row.kind : 'note') as JournalEntryKind;
    const sharedId = this.deps.shared?.sharedEntryIds([row.id]).get(row.id) ?? null;
    const policy = status === 'proposed' ? (this.deps.shared?.memoryPolicy(row.project_id) ?? null) : null;
    return {
      id: row.id,
      projectId: row.project_id,
      kind,
      text: row.text,
      itemId: row.item_id,
      item: row.item_id ? (this.deps.item?.(row.item_id) ?? null) : null,
      author: actorOf(row.author_kind, row.author_role, row.author_person),
      approvedBy: row.approved_by_kind ? actorOf(row.approved_by_kind, row.approved_by_role) : null,
      proposalId: row.proposal_id,
      documentPath: row.document_path,
      sources: sourcesOf(row.sources),
      createdAt: row.created_at,
      status,
      decision: kind === 'decision' ? this.decisionFrom(row) : null,
      approvals,
      approvalsNeeded: row.approvals_needed,
      // This person's approval carries no `person`: it is theirs
      mayApprove: Boolean(policy && !policy.refusal && policy.approver && sharedId && !approvals.some((a) => a.by.kind === 'person' && !a.by.person)),
      // Anyone who writes the project's memory may withdraw a proposal: the rule's approvers are not asked
      mayWithdraw: Boolean(policy && !policy.refusal && sharedId),
      withdrawal: status === 'withdrawn' ? approvalOf(row.withdrawal) : null,
      sharedId,
    };
  }

  /** A decision's stored structure, with the approved decisions that replaced it; a decision written before structure had none */
  private decisionFrom(row: EntryRow): JournalDecision {
    const stored = parseDecision(row.decision) ?? decisionOfText(row.text);
    const by = this.sql
      .prepare("SELECT id FROM journal_entries WHERE supersedes = ? AND kind = 'decision' AND status NOT IN ('proposed', 'withdrawn') ORDER BY seq")
      .all(row.id) as unknown as Array<{ id: string }>;
    return { ...stored, supersededBy: by.map((r) => r.id) };
  }

  /**
   * One entry as a flow run reads it: when, what kind, the item's key, who when it is not this
   * person, whether it binds, then the text.
   */
  private render(entry: JournalEntry): string {
    const day = entry.createdAt.slice(0, 10);
    const key = entry.item ? ` ${entry.item.key}` : '';
    const marks = [
      ...(entry.author.kind === 'agent' ? [entry.author.role ?? 'agent'] : []),
      ...(entry.author.person ? ['by a teammate'] : []),
      ...(entry.status === 'proposed' ? ['proposed, not binding yet'] : []),
      ...(entry.status === 'superseded' ? ['superseded: do not act on it'] : []),
      ...(entry.status === 'withdrawn' ? ['withdrawn: never binding'] : []),
    ];
    const who = marks.length ? ` (${marks.join('; ')})` : '';
    const doc = entry.documentPath ? ` [${entry.documentPath}]` : '';
    const text = entry.text.trim().replace(/\n/g, '\n  ');
    return `- ${day} ${entry.kind}${key}${who}${doc}: ${text}`;
  }

  private announce(entry: JournalEntry, action: JournalChangeAction): void {
    const titles: Record<JournalChangeAction, string> = {
      added: `Journal: ${entry.kind} entry added`,
      updated: `Journal: ${entry.kind} entry ${entry.status}`,
      removed: `Journal: ${entry.kind} entry removed`,
    };
    this.deps.emit?.({
      type: 'journal.changed',
      title: titles[action],
      projectId: entry.projectId,
      entryId: entry.id,
      action,
      kind: entry.kind,
      itemId: entry.itemId,
    });
  }
}

function entryText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new WorkItemError('text is required', 400);
  const text = value.trim();
  if (text.length > JOURNAL_ENTRY_MAX) throw new WorkItemError(`an entry is longer than ${String(JOURNAL_ENTRY_MAX)} characters: write it as a document and refer to it`, 400);
  return text;
}

/**
 * A path relative to the project, with the shape every document path has (`document-paths.ts`): no
 * climbing, no hidden part such as `.git`, no control character. It may name any file, a decision
 * can point at code as well as at a document. Stored in NFC, as a tie is.
 */
function documentPath(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  try {
    return pathSegments(typeof value === 'string' ? value.trim() : value, 'documentPath').join('/').normalize('NFC');
  } catch (err) {
    if (err instanceof DocumentPathError) throw new WorkItemError(err.message, 400);
    throw err;
  }
}

/** A path another member wrote, as {@link documentPath} would store it; null when it is not one */
export function journalDocumentPath(value: unknown): string | null {
  try {
    return documentPath(value);
  } catch {
    return null;
  }
}

function pageLimit(value: unknown): number {
  if (value === undefined || value === '') return JOURNAL_PAGE_DEFAULT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new WorkItemError('limit must be a positive whole number', 400);
  return Math.min(n, JOURNAL_PAGE_MAX);
}

function cursor(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new WorkItemError('before must be the nextBefore of a page', 400);
  return n;
}

function sourcesOf(json: string): WorkItemSource[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as WorkItemSource[]) : [];
  } catch {
    return [];
  }
}

function statusOf(value: string): JournalEntryStatus {
  return STATUSES[value as JournalEntryStatus] ? (value as JournalEntryStatus) : 'approved';
}

/** The one approval-shaped record a column holds (who withdrew an entry, when), or null */
function approvalOf(json: string | null): JournalApproval | null {
  if (!json) return null;
  try {
    const a = JSON.parse(json) as unknown;
    if (!isRecord(a) || !isRecord(a.by) || typeof a.at !== 'string') return null;
    return { by: actorOf(typeof a.by.kind === 'string' ? a.by.kind : null, null, typeof a.by.person === 'string' ? a.by.person : null), at: a.at };
  } catch {
    return null;
  }
}

function approvalsOf(json: string): JournalApproval[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((a): JournalApproval[] =>
      isRecord(a) && isRecord(a.by) && typeof a.at === 'string'
        ? [{ by: actorOf(typeof a.by.kind === 'string' ? a.by.kind : null, null, typeof a.by.person === 'string' ? a.by.person : null), at: a.at }]
        : [],
    );
  } catch {
    return [];
  }
}

function parseDecision(json: string | null): Omit<JournalDecision, 'supersededBy'> | null {
  if (!json) return null;
  try {
    const d = JSON.parse(json) as unknown;
    if (!isRecord(d)) return null;
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    return {
      title: typeof d.title === 'string' ? d.title : '',
      context: typeof d.context === 'string' ? d.context : '',
      decided: typeof d.decided === 'string' ? d.decided : '',
      rejected: Array.isArray(d.rejected)
        ? d.rejected.flatMap((r): JournalRejectedOption[] => (isRecord(r) && typeof r.option === 'string' ? [{ option: r.option, why: typeof r.why === 'string' ? r.why : null }] : []))
        : [],
      items: strings(d.items),
      chats: strings(d.chats),
      files: strings(d.files),
      supersedes: typeof d.supersedes === 'string' ? d.supersedes : null,
    };
  } catch {
    return null;
  }
}

/** The structure of a decision written as plain text: its first line is its title, the text what was decided */
function decisionOfText(text: string): Omit<JournalDecision, 'supersededBy'> {
  return { title: firstLine(text), context: '', decided: text.trim(), rejected: [], items: [], chats: [], files: [], supersedes: null };
}

/** A decision written out, as its entry's text: what the handoff and the memory search read */
export function renderDecision(d: Pick<JournalDecision, 'title' | 'context' | 'decided' | 'rejected'>): string {
  const parts = [d.title.trim()];
  if (d.decided.trim() && d.decided.trim() !== d.title.trim()) parts.push(`Decided: ${d.decided.trim()}`);
  if (d.context.trim()) parts.push(`Context: ${d.context.trim()}`);
  if (d.rejected.length) parts.push(['Rejected:', ...d.rejected.map((r) => `- ${r.option.trim()}${r.why?.trim() ? `: ${r.why.trim()}` : ''}`)].join('\n'));
  return parts.join('\n\n');
}

function firstLine(text: string): string {
  const line = text.trim().split('\n')[0]?.replace(/\s+/g, ' ').trim() ?? '';
  return line.length > JOURNAL_TITLE_MAX ? `${line.slice(0, JOURNAL_TITLE_MAX - 1)}…` : line;
}

function titleOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new WorkItemError('title must be text', 400);
  const title = value.trim();
  if (title.length > JOURNAL_TITLE_MAX || /\p{Cc}/u.test(title)) throw new WorkItemError(`title is one line of at most ${String(JOURNAL_TITLE_MAX)} characters`, 400);
  return title;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new WorkItemError(`${field} must be text`, 400);
  const text = value.trim();
  if (text.length > JOURNAL_ENTRY_MAX) throw new WorkItemError(`${field} is longer than ${String(JOURNAL_ENTRY_MAX)} characters`, 400);
  return text || null;
}

function listOf(value: unknown, field: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new WorkItemError(`${field} must be a list`, 400);
  if (value.length > JOURNAL_LINKS_MAX) throw new WorkItemError(`${field} holds at most ${String(JOURNAL_LINKS_MAX)}`, 400);
  return value;
}
