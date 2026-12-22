import {
  errorMessage,
  isRecord,
  type ClaudioEvent,
  type JournalApproval,
  type JournalDecision,
  type JournalEntry,
  type JournalEntryKind,
  type JournalRejectedOption,
  type WorkItemActor,
} from '@claudio/shared';
import { isoTime } from './coordination/hlc.ts';
import type { Db } from './db.ts';
import { JOURNAL_ENTRY_MAX, JOURNAL_LINKS_MAX, JOURNAL_TITLE_MAX, journalDocumentPath, renderDecision, type JournalService, type JournalSharing, type SharedEntrySnapshot } from './journal.ts';
import { MeshError, type MeshProjectAuthor, type MeshProjectMemoryEntry } from './mesh/index.ts';
import { SharedProjectError, type SharedProjectRead, type SharedProjects } from './shared-projects.ts';

/*
 * Shared project memory (docs/mesh-shared-memory.md, plan §6.2): the journal of a shared project is
 * the project's memory, shared with its members through the `claudio-mesh` daemon's log. Its
 * decisions, notes and approved memory are `entry.create` ops; an approval is an `entry.approve` op;
 * the owner's approval rule is an entry of the membership chain. The daemon works out each entry's
 * status; the journal's rows are a copy of it, kept both ways as the board's are:
 *
 * - **out**: an entry this person's Claudio writes into a shared project's journal (by hand, or a
 *   memory proposal they approved) is sent as an `entry.create`, in the project's queue;
 * - **in**: every read of the projection writes each entry into the rows, created once and then kept
 *   to the projection's status, approvals and links.
 *
 * A `closed` entry is not sent: every device writes its own when the shared item reaches Done.
 */

/** The kinds a shared project's log holds */
const SHARED_KINDS: ReadonlySet<JournalEntryKind> = new Set(['decision', 'note', 'memory']);
const PERSON = /^[0-9a-f]{64}$/;
const CHAT_ID_MAX = 256;

/** A reason of the daemon's that is the link's, not the entry's: the send is tried again at the next read */
const TRANSIENT = new Set(['unavailable', 'disconnected', 'timeout', 'locked']);

export interface SharedMemoryOptions {
  db: Db;
  shared: SharedProjects;
  journal: JournalService;
  /** Every event, to send what is written to a shared project's journal */
  observe(listener: (event: ClaudioEvent) => void): () => void;
  log?(message: string): void;
}

export class SharedMemory implements JournalSharing {
  /** While a read writes the projection into the rows: the events that causes are not sent back */
  private applying = 0;
  private offs: Array<() => void> = [];
  /** Entries the daemon refused for what they hold: not sent again until a restart */
  private readonly refused = new Set<string>();

  constructor(private readonly opts: SharedMemoryOptions) {}

  start(): void {
    if (this.offs.length) return;
    this.offs.push(this.opts.shared.onApplied((read) => this.apply(read)));
    this.offs.push(this.opts.observe((event) => this.observe(event)));
  }

  stop(): void {
    for (const off of this.offs) off();
    this.offs = [];
  }

  // ---------- What the journal asks ----------

  memoryPolicy(projectId: string): ReturnType<JournalSharing['memoryPolicy']> {
    return this.opts.shared.memoryPolicy(projectId);
  }

  sharedEntryIds(entryIds: readonly string[]): Map<string, string> {
    if (!entryIds.length) return new Map();
    const rows = this.sql
      .prepare('SELECT entry_id, mesh_entry FROM shared_journal WHERE entry_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(entryIds)) as Array<{ entry_id: string; mesh_entry: string }>;
    return new Map(rows.map((r) => [r.entry_id, r.mesh_entry]));
  }

  // ---------- Routes ----------

  /**
   * An entry just written, once its project's queue has sent it and the projection is read back: what
   * a route answers, with the status the log gives it. An entry of a project that is not shared, as it is.
   */
  async settle(entry: JournalEntry): Promise<JournalEntry> {
    if (!this.opts.shared.isShared(entry.projectId)) return entry;
    try {
      await this.opts.shared.settled(entry.projectId);
      await this.opts.shared.refresh(entry.projectId);
    } catch (error) {
      // Written here and sent at the next read: the answer says what the rows hold now
      this.opts.log?.(`shared memory: ${entry.projectId} was not read back: ${errorMessage(error)}`);
    }
    return this.opts.journal.find(entry.id) ?? entry;
  }

  /**
   * This person approves a proposed decision or memory entry of a shared project: an `entry.approve`
   * op, which every member's daemon counts only from an approver. Answers the entry once the
   * projection is read back.
   */
  async approve(entryId: string): Promise<JournalEntry> {
    const entry = this.opts.journal.find(entryId);
    if (!entry) throw new SharedProjectError('journal entry not found', 404, 'not-found');
    const meshProject = this.opts.shared.meshProjectOf(entry.projectId);
    if (!meshProject) throw new SharedProjectError('an entry of a project that is not shared binds when it is written: there is nothing to approve', 409, 'not-shared');
    if (entry.kind !== 'decision' && entry.kind !== 'memory') throw new SharedProjectError('only a decision or a memory entry is approved', 400, 'bad-request');
    if (entry.status !== 'proposed') throw new SharedProjectError(`the entry is ${entry.status} already`, 409, 'not-proposed');
    const policy = this.memoryPolicy(entry.projectId);
    if (policy?.refusal) throw new SharedProjectError(policy.refusal.message, policy.refusal.statusCode, policy.refusal.statusCode === 503 ? 'unavailable' : 'forbidden');
    if (!policy?.approver) throw new SharedProjectError("this shared project's approval rule does not name you among its approvers", 403, 'not-an-approver');
    // Its own create goes first, if it still waits in the queue
    await this.opts.shared.settled(entry.projectId);
    const meshEntry = this.sharedEntryIds([entryId]).get(entryId);
    if (!meshEntry) throw new SharedProjectError('this entry has not reached the shared log yet: try again once the mesh runs', 409, 'not-sent');
    await this.opts.shared.run(entry.projectId, async () => {
      await this.opts.shared.appendOps(entry.projectId, [{ type: 'entry.approve', entry: meshEntry }]);
    });
    await this.opts.shared.refresh(entry.projectId);
    const after = this.opts.journal.find(entryId);
    if (!after) throw new SharedProjectError('journal entry not found', 404, 'not-found');
    return after;
  }

  /**
   * This person withdraws a proposal of a shared project: an `entry.withdraw` op. Any member with write
   * access may, not only an approver; the daemon refuses a viewer, a chat and an entry that already binds,
   * and the projection counts it only if the approvals before it did not reach the rule's number.
   */
  async withdraw(entryId: string): Promise<JournalEntry> {
    const entry = this.opts.journal.find(entryId);
    if (!entry) throw new SharedProjectError('journal entry not found', 404, 'not-found');
    const meshProject = this.opts.shared.meshProjectOf(entry.projectId);
    if (!meshProject) throw new SharedProjectError('an entry of a project that is not shared binds when it is written: there is nothing to withdraw', 409, 'not-shared');
    if (entry.kind !== 'decision' && entry.kind !== 'memory') throw new SharedProjectError('only a decision or a memory entry is withdrawn', 400, 'bad-request');
    if (entry.status !== 'proposed') throw new SharedProjectError(`the entry is ${entry.status} already`, 409, 'not-proposed');
    const policy = this.memoryPolicy(entry.projectId);
    if (policy?.refusal) throw new SharedProjectError(policy.refusal.message, policy.refusal.statusCode, policy.refusal.statusCode === 503 ? 'unavailable' : 'forbidden');
    await this.opts.shared.settled(entry.projectId);
    const meshEntry = this.sharedEntryIds([entryId]).get(entryId);
    if (!meshEntry) throw new SharedProjectError('this entry has not reached the shared log yet: try again once the mesh runs', 409, 'not-sent');
    await this.opts.shared.run(entry.projectId, async () => {
      await this.opts.shared.appendOps(entry.projectId, [{ type: 'entry.withdraw', entry: meshEntry }]);
    });
    await this.opts.shared.refresh(entry.projectId);
    const after = this.opts.journal.find(entryId);
    if (!after) throw new SharedProjectError('journal entry not found', 404, 'not-found');
    return after;
  }

  // ---------- Out: entries written here as ops ----------

  private observe(event: ClaudioEvent): void {
    if (this.applying > 0 || event.type !== 'journal.changed' || event.action !== 'added') return;
    if (!SHARED_KINDS.has(event.kind) || !this.opts.shared.isShared(event.projectId)) return;
    const { projectId, entryId } = event;
    this.opts.shared.run(projectId, () => this.send(projectId, entryId)).catch((error: unknown) => this.failed(entryId, error));
  }

  /** One entry as an `entry.create`, once: the ids it names are the shared ones, and what the log does not hold is left out */
  private async send(projectId: string, entryId: string): Promise<void> {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject || this.sharedEntryIds([entryId]).has(entryId) || this.refused.has(entryId)) return;
    const entry = this.opts.journal.find(entryId);
    // Another member's entry came from the log, and stays theirs
    if (!entry || entry.projectId !== projectId || !SHARED_KINDS.has(entry.kind) || entry.author.person) return;
    const answer = await this.opts.shared.appendOps(projectId, [{ type: 'entry.create', fields: this.fieldsOf(meshProject, entry) }]);
    const meshEntry = answer[0]?.entry;
    if (meshEntry) this.map(meshProject, meshEntry, entryId);
  }

  private fieldsOf(meshProject: string, entry: JournalEntry): Record<string, unknown> {
    const fields: Record<string, unknown> = { kind: entry.kind, text: entry.text };
    const item = (id: string): string | null => {
      const shared = this.opts.shared.sharedItemOf(id);
      return shared && shared.meshProject === meshProject ? shared.meshItem : null;
    };
    if (entry.itemId) {
      const meshItem = item(entry.itemId);
      if (meshItem) fields.item = meshItem;
    }
    if (entry.documentPath) fields.documentPath = entry.documentPath;
    const d = entry.decision;
    if (d) {
      fields.title = d.title;
      if (d.context) fields.context = d.context;
      if (d.decided) fields.decided = d.decided;
      if (d.rejected.length) fields.rejected = d.rejected.map((r) => ({ option: r.option, why: r.why }));
      const items = d.items.flatMap((id) => item(id) ?? []);
      if (items.length) fields.items = items;
      if (d.chats.length) fields.chats = d.chats;
      if (d.files.length) fields.files = d.files;
      const supersedes = d.supersedes ? this.sharedEntryIds([d.supersedes]).get(d.supersedes) : undefined;
      if (supersedes) fields.supersedes = supersedes;
    }
    return fields;
  }

  private failed(entryId: string, error: unknown): void {
    if (error instanceof MeshError && !TRANSIENT.has(error.reason)) this.refused.add(entryId);
    this.opts.log?.(`shared memory: journal entry ${entryId} was not shared: ${errorMessage(error)}`);
  }

  // ---------- In: the projection into the rows ----------

  private apply(read: SharedProjectRead): void {
    const { projectId, meshProject, state } = read;
    const me = this.opts.shared.person();
    const byMesh = new Map(
      (this.sql.prepare('SELECT mesh_entry, entry_id FROM shared_journal WHERE mesh_project = ?').all(meshProject) as Array<{ mesh_entry: string; entry_id: string }>).map((r) => [
        r.mesh_entry,
        r.entry_id,
      ]),
    );
    this.applying += 1;
    try {
      // In the order they were written: a decision finds the one it supersedes already mapped
      for (const e of state.memory) {
        let local = byMesh.get(e.id) ?? null;
        if (local && !this.opts.journal.find(local)) {
          this.sql.prepare('DELETE FROM shared_journal WHERE mesh_project = ? AND mesh_entry = ?').run(meshProject, e.id);
          byMesh.delete(e.id);
          local = null;
        }
        const snap = this.snapshot(meshProject, e, me, byMesh);
        if (!snap) continue;
        if (local) {
          this.opts.journal.applyShared(projectId, local, snap);
        } else {
          const created = this.opts.journal.applyShared(projectId, null, snap);
          this.map(meshProject, e.id, created.id);
          byMesh.set(e.id, created.id);
        }
      }
      // An entry whose create no longer counts (its author was removed before writing it) leaves the journal
      const present = new Set(state.memory.map((e) => e.id));
      for (const [meshEntry, local] of byMesh) {
        if (present.has(meshEntry)) continue;
        this.opts.journal.removeShared(local);
        this.sql.prepare('DELETE FROM shared_journal WHERE mesh_project = ? AND mesh_entry = ?').run(meshProject, meshEntry);
      }
    } finally {
      this.applying -= 1;
    }
    this.sendPending(projectId, meshProject);
  }

  /**
   * This person's entries of the project the log does not hold yet: written while the mesh did not
   * run, or before the project was shared. Each is sent after this read, in the queue.
   */
  private sendPending(projectId: string, meshProject: string): void {
    const rows = this.sql
      .prepare(
        `SELECT j.id FROM journal_entries j
          WHERE j.project_id = ? AND j.kind IN ('decision', 'note', 'memory') AND j.author_person IS NULL
            AND NOT EXISTS (SELECT 1 FROM shared_journal s WHERE s.mesh_project = ? AND s.entry_id = j.id)
          ORDER BY j.seq`,
      )
      .all(projectId, meshProject) as Array<{ id: string }>;
    for (const { id } of rows) {
      if (this.refused.has(id)) continue;
      this.opts.shared.run(projectId, () => this.send(projectId, id)).catch((error: unknown) => this.failed(id, error));
    }
  }

  /** An entry of the projection as the rows hold one: every value checked, since another member wrote it */
  private snapshot(meshProject: string, e: MeshProjectMemoryEntry, me: string | null, byMesh: ReadonlyMap<string, string>): SharedEntrySnapshot | null {
    const f = e.fields;
    const kind = f.kind === 'decision' || f.kind === 'note' || f.kind === 'memory' ? f.kind : null;
    if (!kind) return null;
    const item = (id: unknown): string | null => (typeof id === 'string' ? this.opts.shared.localItemOfShared(meshProject, id) : null);
    let decision: Omit<JournalDecision, 'supersededBy'> | null = null;
    const given = text(f.text);
    if (kind === 'decision') {
      const decided = text(f.decided) ?? given ?? '';
      const title = oneLine(f.title) ?? oneLine(decided.split('\n')[0]) ?? 'Untitled decision';
      const rejected = list(f.rejected).flatMap((r): JournalRejectedOption[] => {
        if (!isRecord(r)) return [];
        const option = text(r.option);
        return option ? [{ option, why: text(r.why) }] : [];
      });
      const supersedes = typeof f.supersedes === 'string' ? (byMesh.get(f.supersedes) ?? null) : null;
      decision = {
        title,
        context: text(f.context) ?? '',
        decided,
        rejected,
        items: [...new Set(list(f.items).flatMap((id) => item(id) ?? []))],
        chats: [...new Set(list(f.chats).filter((c): c is string => typeof c === 'string' && c.length > 0 && c.length <= CHAT_ID_MAX && !/\p{Cc}/u.test(c)))],
        files: [...new Set(list(f.files).flatMap((p) => journalDocumentPath(p) ?? []))],
        supersedes,
      };
    }
    const body = given ?? (decision ? clip(renderDecision(decision)) : null) ?? oneLine(f.title);
    if (!body) return null;
    return {
      kind,
      text: body,
      itemId: item(f.item),
      documentPath: journalDocumentPath(f.documentPath),
      decision,
      author: actorOf(e.createdBy, me),
      createdAt: isoTime(e.createdMs),
      status: e.status,
      approvals: e.approvals
        .filter((a) => PERSON.test(a.person))
        .map((a): JournalApproval => ({ by: { kind: 'person', role: null, ...(a.person !== me ? { person: a.person } : {}) }, at: isoTime(a.atMs) })),
      approvalsNeeded: kind === 'note' ? 0 : Math.max(0, Math.min(e.required, 16)),
      withdrawal:
        e.status === 'withdrawn' && e.withdrawal && PERSON.test(e.withdrawal.person)
          ? { by: { kind: 'person', role: null, ...(e.withdrawal.person !== me ? { person: e.withdrawal.person } : {}) }, at: isoTime(e.withdrawal.atMs) }
          : null,
    };
  }

  private map(meshProject: string, meshEntry: string, entryId: string): void {
    this.sql.prepare('INSERT OR IGNORE INTO shared_journal (mesh_project, mesh_entry, entry_id) VALUES (?, ?, ?)').run(meshProject, meshEntry, entryId);
  }

  private get sql(): Db['connection'] {
    return this.opts.db.connection;
  }
}

function text(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return clip(value.trim());
}

function clip(value: string): string {
  return value.length > JOURNAL_ENTRY_MAX ? `${value.slice(0, JOURNAL_ENTRY_MAX - 1)}…` : value;
}

function oneLine(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const line = value.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!line) return null;
  return line.length > JOURNAL_TITLE_MAX ? `${line.slice(0, JOURNAL_TITLE_MAX - 1)}…` : line;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value.slice(0, JOURNAL_LINKS_MAX) : [];
}

/** Who wrote an entry in the rows: the member when it is not this person. A chat's entry never counts in the log */
function actorOf(author: MeshProjectAuthor, me: string | null): WorkItemActor {
  return { kind: 'person', role: null, ...(author.person !== me ? { person: author.person } : {}) };
}
