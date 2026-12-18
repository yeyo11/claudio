import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  errorMessage,
  isRecord,
  WORK_ITEM_PRIORITIES,
  WORK_ITEM_STATUSES,
  WORK_ITEM_TYPES,
  type ClaudioEvent,
  type InviteToSharedProjectRequest,
  type JoinSharedProjectResult,
  type SharedProject,
  type SharedProjectCheckout,
  type SharedProjectGivenRole,
  type SharedProjectInvite,
  type SharedProjectMember,
  type SharedProjectTicket,
  type SharedProjectView,
  type WorkItem,
  type WorkItemActor,
  type WorkItemChange,
  type WorkItemSource,
  type WorkItemStatus,
} from '@claudio/shared';
import { writeAtomic } from './config/files.ts';
import type { Db } from './db.ts';
import type { ClaudioEventInput } from './events.ts';
import { git } from './git.ts';
import type { SshExec } from './hosts/remote.ts';
import { MeshError, type MeshProjectAppend, type MeshProjectAuthor, type MeshProjectItem, type MeshProjectMembers, type MeshProjectState, type MeshService, type MeshServiceEvent } from './mesh/index.ts';
import { listRemotes, preferredRemote, remoteShareKey } from './share-key.ts';
import { CRITERIA_MAX, CRITERION_MAX, DESCRIPTION_MAX, labels as checkLabels, title as checkTitle } from './work-item-validation.ts';
import type { SharedItemSnapshot, SharedItemsPolicy, WorkItemService } from './work-items.ts';

/*
 * Shared projects in the core (docs/mesh-shared-projects.md, plan §3, §7.2): a Claudio project
 * shared through the `claudio-mesh` daemon's project methods (docs/mesh-projects.md). The daemon
 * holds the signed operation log and its projection; the board keeps reading `work_items` rows, and
 * this class keeps the two equal:
 *
 * - **out**: a local write to a shared project's item (the person's, an agent's through its chat,
 *   Claudio's own on a chat's behalf) is committed to its rows as today, announced as a
 *   `workitem.*` event, and sent as ops, tagged with the chat when one made it;
 * - **in**: every `project.changed` of the daemon re-reads the projection and writes what differs
 *   into the rows, through the work item service, so history and the usual events follow.
 *
 * Each shared project has one queue: a write is sent before the next read of the projection, so the
 * read never takes back a local write that has not reached the log yet. What the queue writes into the
 * rows is not sent back: the events it causes are ignored, and a value equal to the projection's is
 * never sent.
 *
 * A project that is not shared is not touched: no op, no guard, no row of the two mapping tables.
 */

/** The settings document: which local project is which shared project */
export const SHARED_PROJECTS_FILE = 'shared-projects.json';

/** The daemon's own bound on an append, and room under its 1 MiB request for the JSON around it */
const APPEND_MAX = 1024;
const APPEND_BYTES = 512 * 1024;
const MAX_NAME = 64;
const PERSON = /^[0-9a-f]{64}$/;
const DAY_MS = 24 * 60 * 60_000;
const MAX_TICKET = 64 * 1024;

/** An op's field for each change the board can make to an item; `status` and order travel as moves */
const FIELD_OF: Partial<Record<WorkItemChange, string>> = {
  type: 'type',
  title: 'title',
  description: 'description',
  priority: 'priority',
  labels: 'labels',
  assignees: 'assignees',
  epic: 'epic',
  criterion: 'criteria',
};

/** A refusal of the shared projects' own, before or after the daemon: the API answers its status and `code` */
export class SharedProjectError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 | 503,
    readonly reason: string,
  ) {
    super(message);
  }
}

interface SharedLink {
  meshProject: string;
  since: string;
}

interface SharedFile {
  v: 1;
  projects: Record<string, SharedLink>;
}

/** What the last read of a shared project said, for the guards and for what is not sent twice */
interface Known {
  state: MeshProjectState;
  members: MeshProjectMembers;
}

export interface SharedProjectsPlace {
  id: string;
  name: string;
  path: string;
}

/** What the shared projects need of the mesh: its events and, while it runs, the service */
export interface SharedProjectsMesh {
  onEvent(listener: (event: MeshServiceEvent) => void): () => void;
  projectService(): Pick<MeshService, 'project'>;
  readonly status: { availability: string; identity: { state: string; person: string | null } | null };
}

export interface SharedProjectsOptions {
  dataDir: string;
  db: Db;
  mesh: SharedProjectsMesh;
  items: WorkItemService;
  /** A project of Claudio's by id; null for none */
  project(id: string): SharedProjectsPlace | null;
  projects(): SharedProjectsPlace[];
  /** Every event, to send local writes as ops */
  observe(listener: (event: ClaudioEvent) => void): () => void;
  emit(event: ClaudioEventInput): void;
  sshExec?: SshExec;
  log?(message: string): void;
  /** The tag an item's create carries when something other than a chat made it (a tracker's import); undefined for the usual one */
  tagOf?(event: ClaudioEvent): string | undefined;
  /** Whether an op tagged `tracker:` came from that tracker's sync owner, which alone writes as the tracker */
  trackerAuthor?(meshProject: string, author: MeshProjectAuthor): boolean;
  /** Asked before this device leaves a shared project, while it still writes there; a failure does not stop the leave */
  beforeLeave?(projectId: string, meshProject: string): Promise<void>;
}

/** One read of a shared project's projection and members */
export interface SharedProjectRead {
  projectId: string;
  meshProject: string;
  state: MeshProjectState;
  members: MeshProjectMembers;
}

/** The values of an item an op carries, by the op's field names */
type Fields = Record<string, unknown>;

export class SharedProjects {
  private links: Record<string, SharedLink>;
  private readonly known = new Map<string, Known>();
  /** One queue per local project: sends and reads one at a time, in the order they were asked */
  private readonly queues = new Map<string, Promise<void>>();
  /** A read already waiting in a queue covers any asked meanwhile */
  private readonly readQueued = new Set<string>();
  /** While the queue writes the projection into the rows: the events that causes are not sent back */
  private applying = 0;
  private offs: Array<() => void> = [];
  /** Who hears every read of a projection: the coordination, for the messages and the members */
  private readonly readers = new Set<(read: SharedProjectRead) => void>();

  constructor(private readonly opts: SharedProjectsOptions) {
    this.links = this.read();
  }

  start(): void {
    if (this.offs.length) return;
    this.offs.push(this.opts.observe((event) => this.observe(event)));
    this.offs.push(
      this.opts.mesh.onEvent((event) => {
        if (event.event === 'status') {
          if (event.params.availability === 'running' && event.params.identity?.state === 'enrolled') this.readAll();
          return;
        }
        if (event.event === 'project.changed') {
          const projectId = this.projectOf(event.params.project);
          if (projectId) this.scheduleRead(projectId);
        }
      }),
    );
    if (this.opts.mesh.status.availability === 'running') this.readAll();
  }

  /** Stops listening, then waits for what the queues were doing */
  async stop(): Promise<void> {
    for (const off of this.offs) off();
    this.offs = [];
    await Promise.allSettled([...this.queues.values()]);
  }

  /** Resolves once every queue is idle: for tests, and for a route that answers what it changed */
  async settled(projectId?: string): Promise<void> {
    for (;;) {
      const one = projectId === undefined ? undefined : this.queues.get(projectId);
      const pending = projectId === undefined ? [...this.queues.values()] : one ? [one] : [];
      if (!pending.length) return;
      await Promise.allSettled(pending);
      // A queue lets go of its tail a tick after it ends; what was queued meanwhile is waited for too
      await new Promise((done) => setImmediate(done));
    }
  }

  // ---------- What the work items ask ----------

  /** The work item service's guard: null for a project that is not shared */
  policy(projectId: string): SharedItemsPolicy | null {
    if (!this.links[projectId]) return null;
    const known = this.known.get(projectId);
    const members = new Set((known?.members.members ?? []).filter((m) => m.role !== null).map((m) => m.person));
    if (this.opts.mesh.status.availability !== 'running') {
      return { refusal: { message: "the mesh is not running, so this shared project's board cannot be written now", statusCode: 503 }, members };
    }
    if (!known) return { refusal: { message: 'this shared project is still being read; try again in a moment', statusCode: 503 }, members };
    if (known.state.role === null) return { refusal: { message: "the owner removed you from this shared project: its board is read only", statusCode: 403 }, members };
    if (known.state.role === 'viewer') return { refusal: { message: "a viewer reads this shared project's board and writes nothing", statusCode: 403 }, members };
    return { refusal: null, members };
  }

  /** The shared project a local project is, if any */
  meshProjectOf(projectId: string): string | null {
    return this.links[projectId]?.meshProject ?? null;
  }

  /** The local project a shared project is mapped onto here, if any */
  localProjectOf(meshProject: string): string | null {
    return this.projectOf(meshProject);
  }

  /** A local item's shared item, when its project is shared and the log knows it */
  sharedItemOf(itemId: string): { projectId: string; meshProject: string; meshItem: string } | null {
    const item = this.opts.items.find(itemId);
    const link = item ? this.links[item.projectId] : undefined;
    if (!item || !link) return null;
    const meshItem = this.meshItemOf(link.meshProject, itemId);
    return meshItem ? { projectId: item.projectId, meshProject: link.meshProject, meshItem } : null;
  }

  /** The local row of a shared item, if it is here */
  localItemOfShared(meshProject: string, meshItem: string): string | null {
    return this.localItemOf(meshProject, meshItem);
  }

  /** What the last read of a shared project said: its projection and its members; null before the first */
  lastRead(meshProject: string): { state: MeshProjectState; members: MeshProjectMembers } | null {
    const projectId = this.projectOf(meshProject);
    return projectId ? (this.known.get(projectId) ?? null) : null;
  }

  /** Whether `person` is a current member of the shared project, by its last read membership chain */
  isMember(meshProject: string, person: string): boolean {
    return this.lastRead(meshProject)?.members.members.some((m) => m.person === person && m.role !== null) ?? false;
  }

  /** Hears every read of a projection, once its rows follow it; the returned function stops it */
  onRead(listener: (read: SharedProjectRead) => void): () => void {
    this.readers.add(listener);
    return () => void this.readers.delete(listener);
  }

  // ---------- Routes ----------

  async list(): Promise<SharedProject[]> {
    const out: SharedProject[] = [];
    for (const projectId of Object.keys(this.links)) out.push(await this.view(projectId));
    return out;
  }

  async sharing(projectId: string): Promise<SharedProjectView> {
    this.place(projectId);
    return { projectId, shared: this.links[projectId] ? await this.view(projectId) : null };
  }

  /** Creates the shared project in the daemon, with the remote, and sends the project's items as its first ops */
  async share(projectId: string, raw: unknown): Promise<SharedProject> {
    const place = this.place(projectId);
    const request = raw === undefined || raw === null ? {} : obj(raw);
    for (const key of Object.keys(request)) if (key !== 'remote') bad(`unknown field '${key}'`);
    if (this.links[projectId]) throw new SharedProjectError('this project is shared already', 409, 'already-shared');
    const remotes = listRemotes(place.path);
    const wanted = request.remote === undefined ? null : oneLine(request.remote, 'remote', 255);
    if (wanted !== null && !remotes.includes(wanted)) throw new SharedProjectError(`the repository has no remote named '${wanted}'`, 400, 'no-such-remote');
    const name = wanted ?? preferredRemote(remotes);
    if (!name) {
      throw new SharedProjectError(
        remotes.length ? 'the repository has several remotes and none is upstream or origin: name the one to share through' : 'the project has no git remote: members find their checkout of it by its remote',
        409,
        'no-remote',
      );
    }
    const url = git(place.path, ['remote', 'get-url', name], 10_000);
    const service = this.opts.mesh.projectService();
    const summary = await service.project('project.create', { name: place.name.slice(0, MAX_NAME) || 'Project', remote: url });
    await this.link(projectId, summary.project);
    await this.queue(projectId, async () => {
      await this.sendAll(projectId);
    });
    await this.readNow(projectId);
    this.announce(projectId, 'shared');
    return this.view(projectId);
  }

  /** What a ticket holds, and the local checkouts of its repository, without joining */
  async inspect(raw: unknown): Promise<SharedProjectTicket> {
    const ticket = ticketOf(raw);
    const read = await this.opts.mesh.projectService().project('project.ticket', { ticket });
    const checkouts = read.remote ? await this.checkouts(read.remote) : [];
    return {
      meshProject: read.project,
      name: read.name,
      owner: read.owner,
      ownerName: read.ownerName,
      invitee: read.invitee,
      inviteeName: read.inviteeName,
      role: read.role,
      remote: read.remote,
      expiresAt: new Date(read.expiresMs).toISOString(),
      expired: read.expired,
      forMe: read.forMe,
      joinedAs: this.projectOf(read.project),
      checkouts,
    };
  }

  /**
   * Joins from a ticket, mapping the shared project onto the local project that is a checkout of the
   * same repository; refuses when none is, or when several are and none was named. The local
   * project's own items are sent to the shared board too.
   */
  async join(raw: unknown): Promise<JoinSharedProjectResult> {
    const request = obj(raw);
    for (const key of Object.keys(request)) if (key !== 'ticket' && key !== 'projectId') bad(`unknown field '${key}'`);
    const ticket = ticketOf(request);
    const asked = request.projectId === undefined ? null : oneLine(request.projectId, 'projectId', 200);
    const service = this.opts.mesh.projectService();
    const read = await service.project('project.ticket', { ticket });
    if (read.forMe === false) throw new SharedProjectError(`this invite is for ${read.inviteeName || 'another person'}, not for you`, 409, 'not-invitee');
    if (read.expired) throw new SharedProjectError('this invite has expired: ask the owner for a new one', 409, 'ticket-expired');
    const joined = this.projectOf(read.project);
    if (joined) throw new SharedProjectError(`this shared project is joined already, as ${this.opts.project(joined)?.name ?? joined}`, 409, 'already-joined');
    if (!read.remote) throw new SharedProjectError('the invite names no git remote, so no local checkout can be found for it', 409, 'no-remote');
    const checkouts = await this.checkouts(read.remote);
    let target: (SharedProjectCheckout & { url: string }) | undefined;
    if (asked !== null) {
      this.place(asked);
      target = checkouts.find((c) => c.projectId === asked);
      if (!target) throw new SharedProjectError(`that project is not a checkout of ${read.remote}`, 409, 'not-a-checkout');
    } else {
      const free = checkouts.filter((c) => !c.shared);
      if (!checkouts.length) throw new SharedProjectError(`no project in Claudio is a checkout of ${read.remote}: add your clone of it as a project first`, 409, 'no-checkout');
      if (free.length > 1) throw new SharedProjectError(`several projects are checkouts of ${read.remote}: name the one to join with projectId`, 409, 'ambiguous-checkout');
      target = free[0] ?? checkouts[0];
    }
    if (!target) throw new SharedProjectError(`no project in Claudio is a checkout of ${read.remote}`, 409, 'no-checkout');
    if (target.shared) throw new SharedProjectError(`${target.name} is shared already, with another shared project`, 409, 'already-shared');
    const summary = await service.project('project.join', { ticket, remote: target.url });
    const projectId = target.projectId;
    await this.link(projectId, summary.project);
    let sent = 0;
    await this.queue(projectId, async () => {
      sent = await this.sendAll(projectId);
    });
    await this.readNow(projectId);
    this.announce(projectId, 'joined');
    return { shared: await this.view(projectId), itemsShared: sent };
  }

  /**
   * This device leaves the shared project: the daemon forgets its replica, and the local project
   * keeps its items as they are, now its own. The owner does not leave.
   */
  async leave(projectId: string): Promise<SharedProjectView> {
    this.place(projectId);
    const link = this.mustLink(projectId);
    const known = this.known.get(projectId);
    if (known?.state.owner && known.state.owner === this.me()) throw new SharedProjectError('the owner does not leave the shared project: there is one owner', 409, 'owner');
    try {
      await this.opts.beforeLeave?.(projectId, link.meshProject);
    } catch (error) {
      this.opts.log?.(`shared projects: before leaving ${projectId}: ${errorMessage(error)}`);
    }
    await this.queue(projectId, async () => {
      try {
        await this.opts.mesh.projectService().project('project.leave', { project: link.meshProject });
      } catch (error) {
        // Gone from the daemon already (its data was lost): the core lets go of it all the same
        if (!(error instanceof MeshError && error.reason === 'no-such-project')) throw error;
      }
      this.unlink(projectId, link.meshProject);
    });
    await this.save();
    this.announce(projectId, 'left', link.meshProject);
    return { projectId, shared: null };
  }

  /** The owner adds a person and gets the ticket to hand them */
  async invite(projectId: string, raw: unknown): Promise<SharedProjectInvite> {
    const link = this.mustLink(projectId);
    const request = obj(raw) as Partial<Record<keyof InviteToSharedProjectRequest, unknown>>;
    for (const key of Object.keys(request)) if (!['person', 'name', 'role', 'ttlMs'].includes(key)) bad(`unknown field '${key}'`);
    const person = personId(request.person, 'person');
    const name = oneLine(request.name, 'name', MAX_NAME);
    const role = request.role === undefined ? 'member' : givenRole(request.role);
    const ttl = request.ttlMs;
    if (ttl !== undefined && (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 60_000 || ttl > 30 * DAY_MS)) {
      bad(`ttlMs must be a whole number of milliseconds from 60000 to ${String(30 * DAY_MS)}`);
    }
    const answer = await this.opts.mesh
      .projectService()
      .project('project.invite', { project: link.meshProject, person, name, role, ...(typeof ttl === 'number' ? { ttlMs: ttl } : {}) });
    await this.readNow(projectId);
    return { ticket: answer.ticket, person, name, role, expiresAt: new Date(answer.expiresMs).toISOString() };
  }

  /** The owner changes a member's role */
  async setRole(projectId: string, rawPerson: string, raw: unknown): Promise<SharedProject> {
    const link = this.mustLink(projectId);
    const request = obj(raw);
    for (const key of Object.keys(request)) if (key !== 'role') bad(`unknown field '${key}'`);
    const person = personId(rawPerson, 'person');
    const role = givenRole(request.role);
    await this.opts.mesh.projectService().project('project.append', { project: link.meshProject, ops: [{ type: 'member.role', person, role }] });
    await this.readNow(projectId);
    return this.view(projectId);
  }

  /** The owner removes a member: from then on their ops no longer count, and what is sealed is not sealed to them */
  async removeMember(projectId: string, rawPerson: string): Promise<SharedProject> {
    const link = this.mustLink(projectId);
    const person = personId(rawPerson, 'person');
    await this.opts.mesh.projectService().project('project.append', { project: link.meshProject, ops: [{ type: 'member.remove', person }] });
    await this.readNow(projectId);
    return this.view(projectId);
  }

  // ---------- Out: local writes as ops ----------

  private observe(event: ClaudioEvent): void {
    if (this.applying > 0) return;
    if (event.type !== 'workitem.created' && event.type !== 'workitem.updated' && event.type !== 'workitem.moved') return;
    const projectId = event.projectId;
    if (!this.links[projectId]) return;
    const itemId = event.itemId;
    if (event.type === 'workitem.created') {
      const chat = chatTag(null, event.source) ?? this.opts.tagOf?.(event);
      this.queue(projectId, () => this.sendCreated(projectId, itemId, chat)).catch((error: unknown) => this.failed(projectId, error));
      return;
    }
    const chat = chatTag(event.actor, event.cause);
    if (event.type === 'workitem.moved') {
      const item = this.opts.items.find(itemId);
      if (!item) return;
      // The items before it in its column, nearest first: the nearest one the log knows is what it goes after
      const column = this.opts.items.list({ projectId, status: [item.status] }).map((i) => i.id);
      const before = column.slice(0, Math.max(0, column.indexOf(itemId))).reverse();
      this.queue(projectId, () => this.sendMove(projectId, itemId, item.status, before, chat)).catch((error: unknown) => this.failed(projectId, error));
      return;
    }
    const fields = event.changes.flatMap((change) => FIELD_OF[change] ?? []);
    const comments = event.changes.includes('comment');
    if (!fields.length && !comments) return;
    // Taken now: a read of the projection queued ahead of the send must not change what is sent
    const item = this.opts.items.find(itemId);
    if (!item) return;
    const values = pick(fieldsOf(item), fields);
    this.queue(projectId, () => this.sendSet(projectId, itemId, values, comments, chat)).catch((error: unknown) => this.failed(projectId, error));
  }

  private async sendCreated(projectId: string, itemId: string, chat: string | undefined): Promise<void> {
    const link = this.links[projectId];
    if (!link || this.meshItemOf(link.meshProject, itemId)) return;
    const item = this.opts.items.find(itemId);
    if (!item) return;
    const fields = this.withEpic(link.meshProject, fieldsOf(item));
    const answer = await this.append(link.meshProject, [{ type: 'item.create', fields }], chat);
    const meshItem = answer[0]?.item;
    if (meshItem) this.mapItem(link.meshProject, meshItem, itemId);
    await this.sendComments(link.meshProject, itemId);
  }

  private async sendSet(projectId: string, itemId: string, values: Fields, comments: boolean, chat: string | undefined): Promise<void> {
    const link = this.links[projectId];
    if (!link) return;
    const meshItem = this.meshItemOf(link.meshProject, itemId);
    if (!meshItem) {
      await this.sendCreated(projectId, itemId, chat);
      return;
    }
    const current = this.known.get(projectId)?.state.items.find((i) => i.id === meshItem)?.fields ?? {};
    const ops: MeshProjectAppend[] = [];
    for (const [field, value] of Object.entries(this.withEpic(link.meshProject, values))) {
      if (JSON.stringify(current[field] ?? null) === JSON.stringify(value)) continue;
      ops.push({ type: 'item.set', item: meshItem, field, value });
    }
    if (ops.length) await this.append(link.meshProject, ops, chat);
    if (comments) await this.sendComments(link.meshProject, itemId);
  }

  private async sendMove(projectId: string, itemId: string, status: WorkItemStatus, before: string[], chat: string | undefined): Promise<void> {
    const link = this.links[projectId];
    if (!link) return;
    const meshItem = this.meshItemOf(link.meshProject, itemId);
    if (!meshItem) {
      await this.sendCreated(projectId, itemId, chat);
      return;
    }
    const after = before.map((id) => this.meshItemOf(link.meshProject, id)).find((id) => id !== null) ?? null;
    await this.append(link.meshProject, [{ type: 'item.move', item: meshItem, after, status }], chat);
  }

  /** The item's comments the log does not hold yet, each tagged with the chat it came from */
  private async sendComments(meshProject: string, itemId: string): Promise<void> {
    const meshItem = this.meshItemOf(meshProject, itemId);
    if (!meshItem) return;
    const mapped = new Set(
      (this.sql.prepare('SELECT comment_id FROM shared_comments WHERE mesh_project = ?').all(meshProject) as Array<{ comment_id: string }>).map((r) => r.comment_id),
    );
    for (const comment of this.opts.items.comments(itemId)) {
      if (mapped.has(comment.id)) continue;
      const answer = await this.append(meshProject, [{ type: 'item.comment', item: meshItem, text: comment.body }], chatTag(comment.author, comment.source));
      const op = answer[0]?.op;
      if (op) this.sql.prepare('INSERT OR IGNORE INTO shared_comments (mesh_project, op, comment_id) VALUES (?, ?, ?)').run(meshProject, op, comment.id);
    }
  }

  /**
   * Every item of the project the log does not hold yet, in board order, so each lands at the end of
   * its column in the same order; then their epics, then their comments. Answers how many items went.
   */
  private async sendAll(projectId: string): Promise<number> {
    const link = this.mustLink(projectId);
    const items = this.opts.items.list({ projectId }).filter((item) => !this.meshItemOf(link.meshProject, item.id));
    for (const batch of batches(items.map((item) => ({ item, fields: fieldsOf(this.opts.items.find(item.id) ?? item) })))) {
      const answer = await this.append(
        link.meshProject,
        batch.map(({ fields }) => ({ type: 'item.create', fields: omit(fields, 'epic') })),
        undefined,
      );
      batch.forEach(({ item }, i) => {
        const meshItem = answer[i]?.item;
        if (meshItem) this.mapItem(link.meshProject, meshItem, item.id);
      });
    }
    const epics: MeshProjectAppend[] = [];
    for (const item of items) {
      const epic = item.epicId ? this.meshItemOf(link.meshProject, item.epicId) : null;
      const meshItem = this.meshItemOf(link.meshProject, item.id);
      if (epic && meshItem) epics.push({ type: 'item.set', item: meshItem, field: 'epic', value: epic });
    }
    for (let i = 0; i < epics.length; i += APPEND_MAX) await this.append(link.meshProject, epics.slice(i, i + APPEND_MAX), undefined);
    for (const item of items) await this.sendComments(link.meshProject, item.id);
    return items.length;
  }

  private async append(meshProject: string, ops: MeshProjectAppend[], chat: string | undefined): Promise<Array<{ op?: string; item?: string }>> {
    const answer = await this.opts.mesh.projectService().project('project.append', { project: meshProject, ops, ...(chat ? { chat } : {}) });
    return answer.ops;
  }

  /** A send the daemon refused: logged, and the rows read back from the projection, which never took it */
  private failed(projectId: string, error: unknown): void {
    this.opts.log?.(`shared projects: an edit of ${projectId} was not sent: ${errorMessage(error)}`);
    this.scheduleRead(projectId);
  }

  // ---------- In: the projection into the rows ----------

  private readAll(): void {
    for (const projectId of Object.keys(this.links)) this.scheduleRead(projectId);
  }

  private scheduleRead(projectId: string): void {
    if (this.readQueued.has(projectId)) return;
    this.readQueued.add(projectId);
    this.queue(projectId, async () => {
      this.readQueued.delete(projectId);
      await this.reconcile(projectId);
    }).catch((error: unknown) => this.opts.log?.(`shared projects: reading ${projectId} failed: ${errorMessage(error)}`));
  }

  /** A read after whatever the queue holds, waited for */
  private readNow(projectId: string): Promise<void> {
    return this.queue(projectId, () => this.reconcile(projectId));
  }

  /**
   * Reads the projection and the members, then writes into the rows what differs. Who wrote a field is
   * read from the item's history before any row is written, so the rows are written in one
   * synchronous stretch, with nothing of the person's between them.
   */
  private async reconcile(projectId: string): Promise<void> {
    const link = this.links[projectId];
    if (!link) return;
    const service = this.opts.mesh.projectService();
    const [state, members] = await Promise.all([service.project('project.state', { project: link.meshProject }), service.project('project.members', { project: link.meshProject })]);
    if (this.links[projectId] !== link) return;
    const before = this.known.get(projectId);
    this.known.set(projectId, { state, members });
    for (const reader of this.readers) {
      try {
        reader({ projectId, meshProject: link.meshProject, state, members });
      } catch (error) {
        this.opts.log?.(`shared projects: a reader of ${projectId} failed: ${errorMessage(error)}`);
      }
    }
    const me = this.me();
    const fromTracker = (author: MeshProjectAuthor): boolean => this.opts.trackerAuthor?.(link.meshProject, author) ?? false;
    const byMesh = new Map(
      (this.sql.prepare('SELECT mesh_item, item_id FROM shared_items WHERE mesh_project = ?').all(link.meshProject) as Array<{ mesh_item: string; item_id: string }>).map((r) => [
        r.mesh_item,
        r.item_id,
      ]),
    );
    // Epics first, so the items they group find them
    const ordered = [...state.items.filter((i) => i.fields.type === 'epic'), ...state.items.filter((i) => i.fields.type !== 'epic')];
    const writers = new Map<string, MeshProjectAuthor>();
    for (const item of ordered) {
      const local = byMesh.get(item.id);
      const row = local ? this.opts.items.find(local) : null;
      if (!row || sameSnapshot(snapshotOfItem(row), this.snapshot(link.meshProject, item))) continue;
      writers.set(item.id, await this.lastWriter(link.meshProject, item));
    }
    if (this.links[projectId] !== link) return;
    let changed = false;
    this.applying += 1;
    try {
      const comments = new Set(
        (this.sql.prepare('SELECT op FROM shared_comments WHERE mesh_project = ?').all(link.meshProject) as Array<{ op: string }>).map((r) => r.op),
      );
      for (const item of ordered) {
        let local = byMesh.get(item.id) ?? null;
        if (local && !this.opts.items.find(local)) {
          this.sql.prepare('DELETE FROM shared_items WHERE mesh_project = ? AND mesh_item = ?').run(link.meshProject, item.id);
          local = null;
        }
        const snap = this.snapshot(link.meshProject, item);
        if (!local) {
          const created = this.opts.items.applyShared(projectId, null, snap, actorOf(item.createdBy, me, fromTracker));
          this.mapItem(link.meshProject, item.id, created.id);
          byMesh.set(item.id, created.id);
          local = created.id;
          changed = true;
        } else {
          const row = this.opts.items.find(local);
          // An epic made earlier in this pass changes what an item's snapshot says, so it is compared again
          if (row && !sameSnapshot(snapshotOfItem(row), snap)) {
            this.opts.items.applyShared(projectId, local, snap, actorOf(writers.get(item.id) ?? item.createdBy, me, fromTracker));
            changed = true;
          }
        }
        for (const comment of item.comments) {
          if (comments.has(comment.op)) continue;
          const added = this.opts.items.addSharedComment(local, { body: comment.text, at: new Date(comment.atMs).toISOString(), actor: actorOf(comment.by, me, fromTracker) });
          this.sql.prepare('INSERT OR IGNORE INTO shared_comments (mesh_project, op, comment_id) VALUES (?, ?, ?)').run(link.meshProject, comment.op, added.id);
          changed = true;
        }
      }
      // An item whose create no longer counts (its author was removed before writing it) leaves the board
      const present = new Set(state.items.map((i) => i.id));
      for (const [meshItem, local] of byMesh) {
        if (present.has(meshItem)) continue;
        this.opts.items.removeShared(local, { kind: 'system', role: null });
        this.sql.prepare('DELETE FROM shared_items WHERE mesh_project = ? AND mesh_item = ?').run(link.meshProject, meshItem);
        changed = true;
      }
    } finally {
      this.applying -= 1;
    }
    if (before && before.members.head !== members.head) this.announce(projectId, 'members');
    if (changed || (before && before.state.hash !== state.hash)) this.announce(projectId, 'board');
  }

  /** The author of the newest write among the item's fields; its creator when the history names none */
  private async lastWriter(meshProject: string, item: MeshProjectItem): Promise<MeshProjectAuthor> {
    try {
      const log = await this.opts.mesh.projectService().project('project.log', { project: meshProject, item: item.id, limit: 1 });
      const last = [...(log.history ?? [])].sort((a, b) => a.atMs - b.atMs).pop();
      return last?.by ?? item.createdBy;
    } catch {
      return item.createdBy;
    }
  }

  /** An item of the projection as the rows hold one: every value checked, since another member wrote it */
  private snapshot(meshProject: string, item: MeshProjectItem): SharedItemSnapshot {
    const f = item.fields;
    const epic = typeof f.epic === 'string' ? this.localItemOf(meshProject, f.epic) : null;
    return {
      type: oneOfOr(f.type, WORK_ITEM_TYPES, 'task'),
      title: checked(() => checkTitle(f.title), 'Untitled'),
      description: typeof f.description === 'string' ? f.description.slice(0, DESCRIPTION_MAX) : '',
      status: oneOfOr(f.status, WORK_ITEM_STATUSES, 'backlog'),
      priority: oneOfOr(f.priority, WORK_ITEM_PRIORITIES, 'medium'),
      labels: checked(() => (f.labels === undefined ? [] : checkLabels(f.labels)), []),
      assignees: Array.isArray(f.assignees) ? [...new Set(f.assignees.filter((p): p is string => typeof p === 'string' && PERSON.test(p)))].slice(0, 32) : [],
      criteria: Array.isArray(f.criteria)
        ? f.criteria
            .flatMap((c) => (isRecord(c) && typeof c.text === 'string' && c.text.trim() ? [{ text: c.text.trim().slice(0, CRITERION_MAX), checked: c.checked === true }] : []))
            .slice(0, CRITERIA_MAX)
        : [],
      epicId: epic,
      rank: item.rank,
    };
  }

  // ---------- Views ----------

  private async view(projectId: string): Promise<SharedProject> {
    const link = this.mustLink(projectId);
    let known = this.known.get(projectId);
    const service = this.opts.mesh.projectService();
    if (!known) {
      await this.readNow(projectId);
      known = this.known.get(projectId);
    }
    if (!known) throw new SharedProjectError('the shared project could not be read', 503, 'unread');
    const summary = (await service.project('project.list', {})).projects.find((p) => p.project === link.meshProject);
    const me = this.me();
    const members: SharedProjectMember[] = known.members.members.map((m) => ({
      person: m.person,
      name: m.name,
      role: m.role,
      addedAt: new Date(m.addedMs).toISOString(),
      removedAt: m.removedMs === null ? null : new Date(m.removedMs).toISOString(),
      devices: m.devices.map((d) => ({ device: d.device, name: d.name })),
      me: m.person === me,
    }));
    return {
      projectId,
      meshProject: link.meshProject,
      name: known.state.name,
      owner: known.state.owner,
      ownerName: known.members.members.find((m) => m.role === 'owner')?.name ?? '',
      role: known.state.role,
      remote: summary?.remote ?? null,
      hash: known.state.hash,
      items: known.state.items.length,
      members,
      since: link.since,
    };
  }

  /** The local projects that are checkouts of a repository, with the URL each reaches it by */
  private async checkouts(remote: string): Promise<Array<SharedProjectCheckout & { url: string }>> {
    const out: Array<SharedProjectCheckout & { url: string }> = [];
    for (const place of this.opts.projects()) {
      for (const name of listRemotes(place.path)) {
        let url: string;
        try {
          url = git(place.path, ['remote', 'get-url', name], 10_000);
        } catch {
          continue;
        }
        if (!(await this.sameRepository(remote, url))) continue;
        out.push({ projectId: place.id, name: place.name, path: place.path, shared: Boolean(this.links[place.id]), url });
        break;
      }
    }
    return out;
  }

  /** Two remotes name one repository: the same local path, or the same host and path (share-key.ts) */
  private async sameRepository(a: string, b: string): Promise<boolean> {
    const pa = localPath(a);
    const pb = localPath(b);
    if (pa !== null || pb !== null) return pa !== null && pa === pb;
    const [ka, kb] = await Promise.all([remoteShareKey(a, this.opts.sshExec), remoteShareKey(b, this.opts.sshExec)]);
    return ka !== null && ka === kb;
  }

  // ---------- Inside ----------

  private get sql(): Db['connection'] {
    return this.opts.db.connection;
  }

  private me(): string | null {
    return this.opts.mesh.status.identity?.person ?? null;
  }

  private place(projectId: string): SharedProjectsPlace {
    const place = this.opts.project(projectId);
    if (!place) throw new SharedProjectError('project not found', 404, 'no-such-project');
    return place;
  }

  private mustLink(projectId: string): SharedLink {
    const link = this.links[projectId];
    if (!link) throw new SharedProjectError('this project is not shared', 404, 'not-shared');
    return link;
  }

  private projectOf(meshProject: string): string | null {
    return Object.entries(this.links).find(([, link]) => link.meshProject === meshProject)?.[0] ?? null;
  }

  private meshItemOf(meshProject: string, itemId: string): string | null {
    const row = this.sql.prepare('SELECT mesh_item FROM shared_items WHERE mesh_project = ? AND item_id = ?').get(meshProject, itemId) as { mesh_item: string } | undefined;
    return row?.mesh_item ?? null;
  }

  private localItemOf(meshProject: string, meshItem: string): string | null {
    const row = this.sql.prepare('SELECT item_id FROM shared_items WHERE mesh_project = ? AND mesh_item = ?').get(meshProject, meshItem) as { item_id: string } | undefined;
    return row?.item_id ?? null;
  }

  private mapItem(meshProject: string, meshItem: string, itemId: string): void {
    this.sql.prepare('INSERT OR IGNORE INTO shared_items (mesh_project, mesh_item, item_id) VALUES (?, ?, ?)').run(meshProject, meshItem, itemId);
  }

  /** `epic` as the log names it: the shared item, or nothing when the epic is not shared */
  private withEpic(meshProject: string, fields: Fields): Fields {
    if (!('epic' in fields)) return fields;
    const local = fields.epic;
    return { ...fields, epic: typeof local === 'string' ? this.meshItemOf(meshProject, local) : null };
  }

  private async link(projectId: string, meshProject: string): Promise<void> {
    this.links = { ...this.links, [projectId]: { meshProject, since: new Date().toISOString() } };
    await this.save();
  }

  private unlink(projectId: string, meshProject: string): void {
    const { [projectId]: _gone, ...rest } = this.links;
    this.links = rest;
    this.known.delete(projectId);
    this.sql.prepare('DELETE FROM shared_items WHERE mesh_project = ?').run(meshProject);
    this.sql.prepare('DELETE FROM shared_comments WHERE mesh_project = ?').run(meshProject);
  }

  private queue(projectId: string, job: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(projectId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(job);
    const tail = run.catch(() => undefined);
    this.queues.set(projectId, tail);
    void tail.then(() => {
      if (this.queues.get(projectId) === tail) this.queues.delete(projectId);
    });
    return run;
  }

  private announce(projectId: string, change: 'shared' | 'joined' | 'left' | 'members' | 'board', meshProject = this.links[projectId]?.meshProject): void {
    if (!meshProject) return;
    const name = this.opts.project(projectId)?.name ?? projectId;
    const titles = { shared: `Shared ${name}`, joined: `Joined ${name}`, left: `Left ${name}`, members: `Members of ${name} changed`, board: `The shared board of ${name} changed` };
    this.opts.emit({ type: 'mesh.project', title: titles[change], projectId, meshProject, change });
  }

  private read(): Record<string, SharedLink> {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.opts.dataDir, SHARED_PROJECTS_FILE), 'utf8'));
      if (!isRecord(raw) || !isRecord(raw.projects)) return {};
      const out: Record<string, SharedLink> = {};
      for (const [projectId, link] of Object.entries(raw.projects)) {
        if (isRecord(link) && typeof link.meshProject === 'string' && PERSON.test(link.meshProject) && typeof link.since === 'string') {
          out[projectId] = { meshProject: link.meshProject, since: link.since };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private async save(): Promise<void> {
    const file: SharedFile = { v: 1, projects: this.links };
    await writeAtomic(join(this.opts.dataDir, SHARED_PROJECTS_FILE), `${JSON.stringify(file, null, 2)}\n`);
  }
}

// ---------- Helpers ----------

function bad(message: string): never {
  throw new SharedProjectError(message, 400, 'bad-request');
}

function obj(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : bad('the body must be a JSON object');
}

function oneLine(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') bad(`${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) bad(`${field} cannot be empty`);
  if ([...trimmed].length > max) bad(`${field} is longer than ${String(max)} characters`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) bad(`${field} must be one line of text`);
  return trimmed;
}

function personId(value: unknown, field: string): string {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!PERSON.test(id)) bad(`${field} must be a person id: 64 hexadecimal characters`);
  return id;
}

function givenRole(value: unknown): SharedProjectGivenRole {
  if (value !== 'member' && value !== 'viewer') bad('role must be member or viewer');
  return value;
}

function ticketOf(raw: unknown): string {
  const ticket = obj(raw).ticket;
  if (typeof ticket !== 'string' || !ticket.trim()) bad('ticket must be the invite someone handed you');
  if (ticket.length > MAX_TICKET) bad('ticket is too long to be an invite');
  return ticket.trim();
}

function oneOfOr<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function checked<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** A path when the remote is one on this machine (a path or a `file://` URL), resolved; null for a remote with a host */
function localPath(url: string): string | null {
  let path: string | null = null;
  if (url.startsWith('file://')) {
    try {
      path = fileURLToPath(url);
    } catch {
      return null;
    }
  } else if (isAbsolute(url)) path = url;
  if (path === null) return null;
  try {
    return realpathSync(path);
  } catch {
    return resolve(path).replace(/\/+$/, '');
  }
}

/** An item's values by the op's field names; `epic` is the local item id until it is sent */
function fieldsOf(item: WorkItem): Fields {
  return {
    type: item.type,
    title: item.title,
    description: item.description,
    status: item.status,
    priority: item.priority,
    labels: item.labels,
    assignees: item.assignees ?? [],
    criteria: item.acceptanceCriteria.map((c) => ({ text: c.text, checked: c.checked })),
    epic: item.epicId,
  };
}

function snapshotOfItem(item: WorkItem): SharedItemSnapshot {
  return {
    type: item.type,
    title: item.title,
    description: item.description,
    status: item.status,
    priority: item.priority,
    labels: item.labels,
    assignees: item.assignees ?? [],
    criteria: item.acceptanceCriteria.map((c) => ({ text: c.text, checked: c.checked })),
    epicId: item.epicId,
    rank: item.rank,
  };
}

function sameSnapshot(a: SharedItemSnapshot, b: SharedItemSnapshot): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function pick(fields: Fields, names: readonly string[]): Fields {
  return Object.fromEntries(names.filter((n) => n in fields).map((n) => [n, fields[n]]));
}

function omit(fields: Fields, name: string): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([k]) => k !== name));
}

/** Creates in groups the daemon takes in one request */
function batches<T extends { fields: Fields }>(entries: T[]): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = JSON.stringify(entry.fields).length;
    if (current.length && (current.length >= APPEND_MAX || bytes + size > APPEND_BYTES)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length) out.push(current);
  return out;
}

/** The tag an op carries when an agent made the write: the chat, else the orchestration task, else the kind of actor */
function chatTag(actor: WorkItemActor | null, cause: WorkItemSource | null): string | undefined {
  if (cause?.chatId) return cause.chatId.slice(0, 256);
  if (cause?.orchestrationId) return `orchestration:${cause.orchestrationId}${cause.taskId ? `/${cause.taskId}` : ''}`.slice(0, 256);
  if (actor && actor.kind !== 'person') return actor.kind;
  return undefined;
}

/** Who an op's author is in the rows: an agent when a chat made it, and the member when it is not this person */
function actorOf(author: MeshProjectAuthor, me: string | null, fromTracker: (author: MeshProjectAuthor) => boolean): WorkItemActor {
  // What a tracker's sync owner wrote from the tracker is Claudio's own act; anyone else's tag is an agent's
  const kind = author.chat?.startsWith('tracker:') && fromTracker(author) ? 'system' : author.chat ? 'agent' : 'person';
  return { kind, role: null, ...(author.person !== me ? { person: author.person } : {}) };
}
