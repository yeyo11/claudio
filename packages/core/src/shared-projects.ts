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
  type Milestone,
  type PersonIntake,
  type PersonIntakeMode,
  type SharedProject,
  type SharedProjectApproval,
  type SharedProjectApprovalRule,
  type SharedProjectIntake,
  type SharedProjectIntakePolicy,
  type SharedProjectCheckout,
  type SharedProjectGivenRole,
  type SharedProjectInvite,
  type SharedProjectInvites,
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
import { isoTime } from './coordination/hlc.ts';
import type { Db } from './db.ts';
import type { ClaudioEventInput } from './events.ts';
import { git } from './git.ts';
import type { SshExec } from './hosts/remote.ts';
import {
  MeshError,
  type MeshProjectAppend,
  type MeshProjectAppended,
  type MeshProjectApproval,
  type MeshProjectAuthor,
  type MeshProjectItem,
  type MeshProjectMembers,
  type MeshProjectMilestone,
  type MeshProjectPolicy,
  type MeshProjectState,
  type MeshProjectTicket,
  type MeshService,
  type MeshServiceEvent,
} from './mesh/index.ts';
import { listRemotes, preferredRemote, remoteShareKey } from './share-key.ts';
import {
  CRITERIA_MAX,
  CRITERION_MAX,
  DESCRIPTION_MAX,
  MILESTONE_DESCRIPTION_MAX,
  labels as checkLabels,
  milestoneName as checkMilestoneName,
  title as checkTitle,
} from './work-item-validation.ts';
import type { SharedItemSnapshot, SharedItemsPolicy, SharedMilestoneSnapshot, SharedWriters, WorkItemService } from './work-items.ts';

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
/** The daemon's bound on the items one item blocks (`MAX_RELATIONS`) */
const MAX_BLOCKS = 256;
const MAX_AGENT = 256;

/** The policy a shared project has before its owner sets one: every member creates, nobody is assigned on arrival */
export const DEFAULT_INTAKE_POLICY: SharedProjectIntakePolicy = { create: 'members', creators: [], agents: true, arrival: 'nobody', arrivalPeople: [] };

/** The approval rule a shared project has before its owner sets one: any member approves, one approval binds */
export const DEFAULT_APPROVAL_RULE: SharedProjectApprovalRule = { approvers: 'members', people: [], required: 1 };
/** The daemon's bound on the approvals a rule asks for */
const MAX_REQUIRED = 16;

/** An op's field for each change the board can make to an item; `status` and order travel as moves */
const FIELD_OF: Partial<Record<WorkItemChange, string>> = {
  type: 'type',
  title: 'title',
  description: 'description',
  priority: 'priority',
  labels: 'labels',
  assignees: 'assignees',
  epic: 'epic',
  milestone: 'milestone',
  relation: 'blocks',
  criterion: 'criteria',
};

/** The change a read records for each field the log holds: FIELD_OF the other way, with what a move writes */
const CHANGE_OF: Readonly<Partial<Record<string, keyof SharedWriters>>> = {
  type: 'type',
  title: 'title',
  description: 'description',
  priority: 'priority',
  labels: 'labels',
  assignees: 'assignees',
  epic: 'epic',
  milestone: 'milestone',
  criteria: 'criterion',
  status: 'status',
  rank: 'rank',
};

/** Who wrote each of an item's fields in the log, by field name, and the newest write's author */
interface ItemWriters {
  last: MeshProjectAuthor;
  fields: Map<string, MeshProjectAuthor>;
}

/** A refusal of the shared projects' own, before or after the daemon: the API answers its status and `code` */
export class SharedProjectError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 | 429 | 503,
    readonly reason: string,
  ) {
    super(message);
  }
}

interface SharedLink {
  meshProject: string;
  since: string;
  /** An owner's device that joined, until the owner's board has arrived here and its rows were paired once */
  pairing?: Pairing;
}

/**
 * What an owner's device that joined holds back until the owner's board arrives (`pair`): the rows and
 * milestones whose writes waited, by local id. A write of a row or a milestone this device had before
 * it joined, or of an item that names one, cannot be sent before the shared twin it may have is known:
 * sent as a new item, it would be a second one on every member's board once the twin arrives.
 */
interface Pairing {
  held: string[];
  milestones: string[];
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
  readonly status: { availability: string; identity: { state: string; person: string | null; deviceId?: string | null; holdsPersonKey?: boolean } | null };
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
  /** Projects being shared or joined here, until their first read is in the rows: what was on the board before */
  private readonly linking = new Set<string>();
  /** Who hears every read of a projection: the coordination, for the messages and the members */
  private readonly readers = new Set<(read: SharedProjectRead) => void>();
  /** Who hears a read once its items are in the rows: the shared memory, whose entries name items */
  private readonly applied = new Set<(read: SharedProjectRead) => void>();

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
    const me = this.me();
    const base = { members, me, create: known ? createRefusals(known.state, me) : { person: null, agent: null } };
    if (this.opts.mesh.status.availability !== 'running') {
      return { ...base, refusal: { message: "the mesh is not running, so this shared project's board cannot be written now", statusCode: 503 } };
    }
    if (!known) return { ...base, refusal: { message: 'this shared project is still being read; try again in a moment', statusCode: 503 } };
    if (known.state.role === null) return { ...base, refusal: { message: "the owner removed you from this shared project: its board is read only", statusCode: 403 } };
    if (known.state.role === 'viewer') return { ...base, refusal: { message: "a viewer reads this shared project's board and writes nothing", statusCode: 403 } };
    return { ...base, refusal: null };
  }

  /** The shared ids of the items that have one: what `WorkItem.sharedId` serves */
  sharedIds(itemIds: readonly string[]): Map<string, string> {
    if (!itemIds.length || !Object.keys(this.links).length) return new Map();
    const rows = this.sql
      .prepare('SELECT item_id, mesh_item FROM shared_items WHERE item_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(itemIds)) as Array<{ item_id: string; mesh_item: string }>;
    return new Map(rows.map((r) => [r.item_id, r.mesh_item]));
  }

  /** Every local project shared here, with its shared project */
  linked(): Array<{ projectId: string; meshProject: string }> {
    return Object.entries(this.links).map(([projectId, link]) => ({ projectId, meshProject: link.meshProject }));
  }

  /** The last read of a shared project, reading it first when there is none: `404 not-shared`, `503 unread` */
  projectRead(projectId: string): Promise<{ state: MeshProjectState; members: MeshProjectMembers }> {
    this.mustLink(projectId);
    return this.knownOf(projectId);
  }

  /** Whether a local project is shared here */
  isShared(projectId: string): boolean {
    return Boolean(this.links[projectId]);
  }

  /**
   * Whether the project is being shared or joined on this device now: the items its first read writes
   * were on the board before, so an intake does not take them as arriving
   */
  isLinking(projectId: string): boolean {
    return this.linking.has(projectId);
  }

  /** A person's intake in a shared project, by its last read; `manual` until they set one */
  intakeOf(projectId: string, person: string): PersonIntake {
    const set = this.known.get(projectId)?.state.intake[person];
    const device = set?.device ?? null;
    return { mode: set?.mode ?? 'manual', agent: set?.agent ?? null, device, here: device !== null && device === this.device() };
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

  /**
   * Hears every read once the board is in the rows, inside the project's queue: what it writes is
   * written before the next send or read of the project.
   */
  onApplied(listener: (read: SharedProjectRead) => void): () => void {
    this.applied.add(listener);
    return () => this.applied.delete(listener);
  }

  /** Runs a job in the project's queue, after whatever it holds: a send that must not cross a read */
  run(projectId: string, job: () => Promise<void>): Promise<void> {
    return this.queue(projectId, job);
  }

  /** Reads the projection into the rows after whatever the queue holds, and waits for it */
  refresh(projectId: string): Promise<void> {
    return this.readNow(projectId);
  }

  /** Appends ops to a linked project's log as this person (never tagged with a chat): what the daemon answers for each */
  async appendOps(projectId: string, ops: MeshProjectAppend[]): Promise<MeshProjectAppended[]> {
    const link = this.mustLink(projectId);
    return this.append(link.meshProject, ops, undefined);
  }

  /** This device's person; null before it is enrolled */
  person(): string | null {
    return this.me();
  }

  /**
   * The journal's guard for a shared project's memory: null for a project that is not shared; else
   * why this person cannot write it now (as the board's guard says), how many approvals the owner's
   * rule asks for, and whether this person approves.
   */
  memoryPolicy(projectId: string): { refusal: { message: string; statusCode: 403 | 503 } | null; needed: number; approver: boolean } | null {
    const policy = this.policy(projectId);
    if (!policy) return null;
    const known = this.known.get(projectId);
    const rule = ruleOf(known?.state.approval);
    const me = this.me();
    const approver = me !== null && known !== undefined && known.state.role !== null && known.state.role !== 'viewer' && mayApprove(rule, me, known.state.owner);
    const refusal = policy.refusal;
    return { refusal, needed: rule.required, approver };
  }

  /** The owner's approval rule for the project's memory, and what it lets this person do */
  async approval(projectId: string): Promise<SharedProjectApproval> {
    this.mustLink(projectId);
    const known = await this.knownOf(projectId);
    const rule = ruleOf(known.state.approval);
    const me = this.me();
    const writes = known.state.role === 'owner' || known.state.role === 'member';
    const proposed = (this.sql.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE project_id = ? AND status = 'proposed'").get(projectId) as { n: number }).n;
    return { projectId, rule, mayApprove: writes && me !== null && mayApprove(rule, me, known.state.owner), proposed };
  }

  /** The owner replaces the approval rule: an entry of the membership chain, signed by their person key */
  async setApproval(projectId: string, raw: unknown): Promise<SharedProjectApproval> {
    const link = this.mustLink(projectId);
    const request = obj(raw);
    for (const key of Object.keys(request)) if (!['approvers', 'people', 'required'].includes(key)) bad(`unknown field '${key}'`);
    const approvers = oneOfOr(request.approvers, ['members', 'owner', 'people'] as const, null as never) ?? bad('approvers must be members, owner or people');
    const named = request.people === undefined || request.people === null ? [] : people(request.people, 'people', 256);
    if (approvers === 'people' && !named.length) bad("approvers 'people' names at least one person in people");
    if (approvers !== 'people' && named.length) bad("people go with approvers 'people' only");
    let required = 1;
    if (request.required !== undefined && request.required !== null) {
      if (typeof request.required !== 'number' || !Number.isInteger(request.required) || request.required < 1 || request.required > MAX_REQUIRED) {
        bad(`required must be a whole number from 1 to ${String(MAX_REQUIRED)}`);
      }
      required = request.required;
    }
    // A rule that asks for more approvals than people who may give them binds nothing ever: it is
    // refused before it is signed. Only a new rule is checked; one a removal later left unmeetable
    // stays valid in the log (docs/mesh-shared-projects.md, "The approval rule").
    const known = await this.knownOf(projectId);
    const rule: SharedProjectApprovalRule = { approvers, people: named, required };
    const able = known.members.members.filter((m) => (m.role === 'owner' || m.role === 'member') && mayApprove(rule, m.person, known.state.owner)).length;
    if (required > able) {
      throw new SharedProjectError(
        `the rule asks for ${String(required)} approvals and only ${String(able)} ${able === 1 ? 'person' : 'people'} may approve: no decision would ever bind`,
        400,
        'unmeetable-rule',
      );
    }
    const op: MeshProjectAppend = { type: 'project.approval', approvers, required, ...(named.length ? { people: named } : {}) };
    await this.opts.mesh.projectService().project('project.append', { project: link.meshProject, ops: [op] });
    await this.readNow(projectId);
    return this.approval(projectId);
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
    this.linking.add(projectId);
    try {
      await this.link(projectId, summary.project);
      await this.queue(projectId, async () => {
        await this.sendAll(projectId);
      });
      await this.readNow(projectId);
    } finally {
      this.linking.delete(projectId);
    }
    this.announce(projectId, 'shared');
    return this.view(projectId);
  }

  /**
   * The daemon's reading of a ticket. An answer this core cannot read is a ticket from a newer Claudio
   * (0.26.1 could not read the owner's own ticket, whose role it did not know): `409 update-needed`
   * says to update this device rather than that something failed.
   */
  private async readTicket(ticket: string): Promise<MeshProjectTicket> {
    try {
      return await this.opts.mesh.projectService().project('project.ticket', { ticket });
    } catch (error) {
      if (error instanceof MeshError && error.reason === 'bad-answer') {
        throw new SharedProjectError('this invite was made by a newer version of Claudio than the one on this device: update Claudio here, then open the invite again', 409, 'update-needed');
      }
      throw error;
    }
  }

  /** What a ticket holds, and the local checkouts of its repository, without joining */
  async inspect(raw: unknown): Promise<SharedProjectTicket> {
    const ticket = ticketOf(raw);
    const read = await this.readTicket(ticket);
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
      expiresAt: isoTime(read.expiresMs),
      expired: read.expired,
      forMe: read.forMe,
      joinedAs: this.projectOf(read.project),
      checkouts,
    };
  }

  /**
   * Joins from a ticket, mapping the shared project onto the local project that is a checkout of the
   * same repository; refuses when none is, or when several are and none was named. With a member's
   * ticket the local project's own items are sent to the shared board too. With the owner's own
   * ticket nothing is sent: the owner's board is on its way from the device that shared it, and this
   * device's rows are paired with it once it has arrived (`pair`).
   */
  async join(raw: unknown): Promise<JoinSharedProjectResult> {
    const request = obj(raw);
    for (const key of Object.keys(request)) if (key !== 'ticket' && key !== 'projectId') bad(`unknown field '${key}'`);
    const ticket = ticketOf(request);
    const asked = request.projectId === undefined ? null : oneLine(request.projectId, 'projectId', 200);
    const service = this.opts.mesh.projectService();
    const read = await this.readTicket(ticket);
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
    const own = read.role === 'owner';
    let sent = 0;
    this.linking.add(projectId);
    try {
      // The owner's other device: the owner's board went out from the device that shared it, and this
      // replica holds none of it yet, so sending this board would double every item the two share. Its
      // rows are paired with the shared items once they have arrived instead (`pair`)
      await this.link(projectId, summary.project, own ? { pairing: { held: [], milestones: [] } } : {});
      if (!own) {
        await this.queue(projectId, async () => {
          sent = await this.sendAll(projectId);
        });
      }
      await this.readNow(projectId);
    } finally {
      this.linking.delete(projectId);
    }
    this.announce(projectId, 'joined');
    return { shared: await this.view(projectId), itemsShared: sent };
  }

  /**
   * This device leaves the shared project: the daemon forgets its replica, and the local project
   * keeps its items as they are, now its own. The membership is untouched. An owner's device leaves
   * only when it does not hold the person key and another live device of the owner holds the project,
   * which the daemon checks (`409 owner` otherwise): the project keeps a device that changes it.
   */
  async leave(projectId: string): Promise<SharedProjectView> {
    this.place(projectId);
    const link = this.mustLink(projectId);
    const known = this.known.get(projectId);
    const owner = known?.state.owner !== undefined && known.state.owner === this.me();
    if (owner && this.opts.mesh.status.identity?.holdsPersonKey !== false) {
      throw new SharedProjectError("this device holds the owner's person key: the owner's devices that hold it do not leave the shared project", 409, 'owner');
    }
    try {
      await this.opts.beforeLeave?.(projectId, link.meshProject);
    } catch (error) {
      this.opts.log?.(`shared projects: before leaving ${projectId}: ${errorMessage(error)}`);
    }
    await this.queue(projectId, async () => {
      try {
        await this.opts.mesh.projectService().project('project.leave', { project: link.meshProject });
      } catch (error) {
        // The daemon's word on the owner's devices: this one is the last that holds the project
        if (owner && error instanceof MeshError && error.reason === 'forbidden') throw new SharedProjectError(error.message, 409, 'owner');
        // Gone from the daemon already (its data was lost): the core lets go of it all the same
        if (!(error instanceof MeshError && error.reason === 'no-such-project')) throw error;
      }
      this.unlink(projectId, link.meshProject);
    });
    await this.save();
    this.announce(projectId, 'left', link.meshProject);
    return { projectId, shared: null };
  }

  /**
   * The owner adds a person and gets the ticket to hand them. Named with their own person id, the
   * owner gets a ticket for their other devices instead: it asks no name or role, adds no member, and
   * is no pending invite, since only a device of the owner's person redeems it.
   */
  async invite(projectId: string, raw: unknown): Promise<SharedProjectInvite> {
    const link = this.mustLink(projectId);
    const request = obj(raw) as Partial<Record<keyof InviteToSharedProjectRequest, unknown>>;
    for (const key of Object.keys(request)) if (!['person', 'name', 'role', 'ttlMs'].includes(key)) bad(`unknown field '${key}'`);
    const person = personId(request.person, 'person');
    const own = person === this.me();
    if (own && request.role !== undefined) bad("role is not asked for your own devices: they join as the owner");
    const name = own ? ((await this.knownOf(projectId)).members.members.find((m) => m.role === 'owner')?.name ?? '').slice(0, MAX_NAME) || 'Owner' : oneLine(request.name, 'name', MAX_NAME);
    const role = own ? undefined : request.role === undefined ? 'member' : givenRole(request.role);
    const ttl = request.ttlMs;
    if (ttl !== undefined && (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 60_000 || ttl > 30 * DAY_MS)) {
      bad(`ttlMs must be a whole number of milliseconds from 60000 to ${String(30 * DAY_MS)}`);
    }
    const answer = await this.opts.mesh
      .projectService()
      .project('project.invite', { project: link.meshProject, person, name, ...(role ? { role } : {}), ...(typeof ttl === 'number' ? { ttlMs: ttl } : {}) });
    const expiresAt = isoTime(answer.expiresMs);
    if (!role) return { ticket: answer.ticket, person, name, role: 'owner', expiresAt };
    // The owner's record of it: the ticket itself is the invitee's, and is not kept. Invited again,
    // the person keeps one row with the latest dates; a revoked one starts afresh
    this.sql
      .prepare(
        `INSERT INTO mesh_invites (mesh_project, person, name, role, issued_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT (mesh_project, person) DO UPDATE SET name = excluded.name, role = excluded.role, issued_at = excluded.issued_at,
           expires_at = CASE WHEN mesh_invites.revoked_at IS NULL AND mesh_invites.expires_at > excluded.expires_at THEN mesh_invites.expires_at ELSE excluded.expires_at END,
           revoked_at = NULL`,
      )
      .run(link.meshProject, person, name, role, new Date().toISOString(), expiresAt);
    await this.readNow(projectId);
    return { ticket: answer.ticket, person, name, role, expiresAt };
  }

  /**
   * The owner's invites issued on this device that nobody redeemed yet: the invitee is still a member,
   * no device of theirs has joined (a device that joins writes its certificate to the log at once), and
   * the ticket has not expired. Soonest to expire first.
   */
  async invites(projectId: string): Promise<SharedProjectInvites> {
    const link = this.mustLink(projectId);
    const known = await this.knownOf(projectId);
    if (known.state.role !== 'owner') throw new SharedProjectError("only the project's owner invites, so only the owner has invites to list", 403, 'mesh-not-owner');
    const now = new Date().toISOString();
    const rows = this.sql
      .prepare('SELECT person, name, role, issued_at, expires_at FROM mesh_invites WHERE mesh_project = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY expires_at, person')
      .all(link.meshProject, now) as Array<{ person: string; name: string; role: string; issued_at: string; expires_at: string }>;
    const invites = rows.flatMap((r) => {
      const member = known.members.members.find((m) => m.person === r.person);
      if (!member || member.role === null || member.role === 'owner' || member.devices.length) return [];
      const role: SharedProjectGivenRole = r.role === 'viewer' ? 'viewer' : 'member';
      return [{ person: r.person, name: member.name || r.name, role, issuedAt: r.issued_at, expiresAt: r.expires_at }];
    });
    return { projectId, meshProject: link.meshProject, invites };
  }

  /**
   * The owner takes back an invite nobody redeemed: the daemon cannot void a signed ticket, so the
   * invitee is removed from the membership chain (as `DELETE …/members/:person` does), and a device that
   * joins with the ticket later is a removed member as soon as it reads the owner's chain. `404
   * no-pending-invite` for a person with no invite here; `409 invite-redeemed` once a device of theirs
   * joined (remove the member instead).
   */
  async revokeInvite(projectId: string, rawPerson: string): Promise<SharedProject> {
    const link = this.mustLink(projectId);
    const person = personId(rawPerson, 'person');
    const known = await this.knownOf(projectId);
    if (known.state.role !== 'owner') throw new SharedProjectError("only the project's owner revokes an invite", 403, 'mesh-not-owner');
    const row = this.sql.prepare('SELECT person FROM mesh_invites WHERE mesh_project = ? AND person = ? AND revoked_at IS NULL').get(link.meshProject, person);
    const member = known.members.members.find((m) => m.person === person);
    if (!row || !member || member.role === null) throw new SharedProjectError('this device issued no invite to that person that still stands', 404, 'no-pending-invite');
    if (member.devices.length) throw new SharedProjectError(`${member.name || 'the invitee'} already joined: remove the member instead`, 409, 'invite-redeemed');
    await this.opts.mesh.projectService().project('project.append', { project: link.meshProject, ops: [{ type: 'member.remove', person }] });
    this.sql.prepare('UPDATE mesh_invites SET revoked_at = ? WHERE mesh_project = ? AND person = ?').run(new Date().toISOString(), link.meshProject, person);
    await this.readNow(projectId);
    this.announce(projectId, 'members');
    return this.view(projectId);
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

  // ---------- Intake (plan §3.1) ----------

  /** The owner's intake policy and this person's own intake */
  async intake(projectId: string): Promise<SharedProjectIntake> {
    this.mustLink(projectId);
    const known = await this.knownOf(projectId);
    const me = this.me();
    const refusal = createRefusals(known.state, me).person;
    const writes = known.state.role === 'owner' || known.state.role === 'member';
    return { projectId, policy: policyOf(known.state.policy), mine: me ? this.intakeOf(projectId, me) : { mode: 'manual', agent: null, device: null, here: false }, mayCreate: writes && !refusal };
  }

  /** The owner replaces the project's intake policy: an entry of the membership chain, signed by their person key */
  async setPolicy(projectId: string, raw: unknown): Promise<SharedProjectIntake> {
    const link = this.mustLink(projectId);
    const request = obj(raw);
    for (const key of Object.keys(request)) if (!['create', 'creators', 'agents', 'arrival', 'arrivalPeople'].includes(key)) bad(`unknown field '${key}'`);
    const create = oneOfOr(request.create, ['members', 'owner', 'people'] as const, null as never) ?? bad('create must be members, owner or people');
    const arrival = request.arrival === undefined ? 'nobody' : (oneOfOr(request.arrival, ['nobody', 'creator', 'people'] as const, null as never) ?? bad('arrival must be nobody, creator or people'));
    if (request.agents !== undefined && typeof request.agents !== 'boolean') bad('agents must be true or false');
    const creators = request.creators === undefined ? [] : people(request.creators, 'creators', 256);
    const arrivalPeople = request.arrivalPeople === undefined ? [] : people(request.arrivalPeople, 'arrivalPeople', 32);
    if (create === 'people' && !creators.length) bad("create 'people' names at least one person in creators");
    if (create !== 'people' && creators.length) bad("creators go with create 'people' only");
    if (arrival === 'people' && !arrivalPeople.length) bad("arrival 'people' names at least one person in arrivalPeople");
    if (arrival !== 'people' && arrivalPeople.length) bad("arrivalPeople go with arrival 'people' only");
    const policy: MeshProjectAppend = {
      type: 'project.policy',
      create,
      agents: request.agents !== false,
      arrival,
      ...(creators.length ? { creators } : {}),
      ...(arrivalPeople.length ? { arrivalPeople } : {}),
    };
    await this.opts.mesh.projectService().project('project.append', { project: link.meshProject, ops: [policy] });
    await this.readNow(projectId);
    return this.intake(projectId);
  }

  /** This person sets their own intake, which every member's daemon keeps and only they may write */
  async setMyIntake(projectId: string, raw: unknown): Promise<SharedProjectIntake> {
    const link = this.mustLink(projectId);
    const request = obj(raw);
    for (const key of Object.keys(request)) if (!['mode', 'agent', 'device'].includes(key)) bad(`unknown field '${key}'`);
    const mode: PersonIntakeMode = oneOfOr(request.mode, ['manual', 'flow', 'agent'] as const, null as never) ?? bad('mode must be manual, flow or agent');
    const agent = request.agent === undefined || request.agent === null ? null : oneLine(request.agent, 'agent', MAX_AGENT);
    if (mode === 'agent' && !agent) bad("mode 'agent' names the agent a chat starts as");
    if (mode !== 'agent' && agent) bad("agent goes with mode 'agent' only");
    let device: string | null = null;
    if (request.device !== undefined && request.device !== null) {
      device = personId(request.device, 'device');
      const known = await this.knownOf(projectId);
      const mine = new Set([this.device(), ...(known.members.members.find((m) => m.person === this.me())?.devices.map((d) => d.device) ?? [])]);
      if (!mine.has(device)) bad('device must be one of your devices this shared project knows');
    }
    const op: MeshProjectAppend = { type: 'intake', mode, ...(agent ? { agent } : {}), ...(device ? { device } : {}) };
    await this.opts.mesh.projectService().project('project.append', { project: link.meshProject, ops: [op] });
    await this.readNow(projectId);
    return this.intake(projectId);
  }

  // ---------- Out: local writes as ops ----------

  private observe(event: ClaudioEvent): void {
    if (this.applying > 0) return;
    if (event.type === 'milestone.changed') {
      const projectId = event.projectId;
      if (!this.links[projectId] || event.action === 'deleted') return;
      const milestoneId = event.milestoneId;
      this.queue(projectId, () => this.sendMilestone(projectId, milestoneId)).catch((error: unknown) => this.failed(projectId, error));
      return;
    }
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
    const values = pick(fieldsOf(item, this.me()), fields);
    this.queue(projectId, () => this.sendSet(projectId, itemId, values, comments, chat)).catch((error: unknown) => this.failed(projectId, error));
  }

  private async sendCreated(projectId: string, itemId: string, chat: string | undefined): Promise<void> {
    const link = this.links[projectId];
    if (!link || this.meshItemOf(link.meshProject, itemId)) return;
    if (await this.holds(projectId, itemId)) return;
    const item = this.opts.items.find(itemId);
    if (!item) return;
    if (item.milestoneId) await this.sendMilestone(projectId, item.milestoneId);
    const fields = this.withRefs(link.meshProject, fieldsOf(item, this.me()));
    // An item it blocks that the log does not hold yet is sent with its own create, which names nothing back
    const answer = await this.append(link.meshProject, [{ type: 'item.create', fields }], chat);
    const meshItem = answer[0]?.item;
    if (meshItem) this.mapItem(link.meshProject, meshItem, itemId);
    await this.sendComments(link.meshProject, itemId);
  }

  /** A milestone of a shared project as ops: created once, then the fields the log holds otherwise */
  private async sendMilestone(projectId: string, milestoneId: string): Promise<void> {
    const link = this.links[projectId];
    if (!link) return;
    let milestone: Milestone;
    try {
      milestone = this.opts.items.milestone(milestoneId);
    } catch {
      return;
    }
    if (milestone.projectId !== projectId) return;
    const fields = { name: milestone.name, description: milestone.description, state: milestone.state };
    const mapped = this.meshMilestoneOf(link.meshProject, milestoneId);
    if (!mapped && link.pairing && milestone.createdAt < link.since) {
      if (!link.pairing.milestones.includes(milestoneId)) {
        link.pairing.milestones.push(milestoneId);
        await this.save();
      }
      return;
    }
    if (!mapped) {
      const answer = await this.append(link.meshProject, [{ type: 'milestone.create', fields }], undefined);
      const meshMilestone = answer[0]?.milestone;
      if (meshMilestone) this.mapMilestone(link.meshProject, meshMilestone, milestoneId);
      return;
    }
    const current = this.known.get(projectId)?.state.milestones.find((m) => m.id === mapped)?.fields ?? {};
    const ops: MeshProjectAppend[] = Object.entries(fields)
      .filter(([field, value]) => JSON.stringify(current[field] ?? null) !== JSON.stringify(value))
      .map(([field, value]) => ({ type: 'milestone.set', milestone: mapped, field, value }));
    if (ops.length) await this.append(link.meshProject, ops, undefined);
  }

  private async sendSet(projectId: string, itemId: string, values: Fields, comments: boolean, chat: string | undefined): Promise<void> {
    const link = this.links[projectId];
    if (!link) return;
    if (await this.holds(projectId, itemId, values)) return;
    const meshItem = this.meshItemOf(link.meshProject, itemId);
    if (!meshItem) {
      await this.sendCreated(projectId, itemId, chat);
      return;
    }
    if (typeof values.milestone === 'string') await this.sendMilestone(projectId, values.milestone);
    const current = this.known.get(projectId)?.state.items.find((i) => i.id === meshItem)?.fields ?? {};
    const ops: MeshProjectAppend[] = [];
    for (const [field, value] of Object.entries(this.withRefs(link.meshProject, values))) {
      if (sameValue(current[field], value)) continue;
      ops.push({ type: 'item.set', item: meshItem, field, value });
    }
    if (ops.length) await this.append(link.meshProject, ops, chat);
    if (comments) await this.sendComments(link.meshProject, itemId);
  }

  private async sendMove(projectId: string, itemId: string, status: WorkItemStatus, before: string[], chat: string | undefined): Promise<void> {
    const link = this.links[projectId];
    if (!link) return;
    if (await this.holds(projectId, itemId)) return;
    const meshItem = this.meshItemOf(link.meshProject, itemId);
    if (!meshItem) {
      await this.sendCreated(projectId, itemId, chat);
      return;
    }
    const after = before.map((id) => this.meshItemOf(link.meshProject, id)).find((id) => id !== null) ?? null;
    await this.append(link.meshProject, [{ type: 'item.move', item: meshItem, after, status }], chat);
  }

  /**
   * Whether a write of an item waits for pairing (`Pairing`), and keeps it then: while an owner's
   * device that joined has not paired its rows, a write of a row it had before joining, or of an item
   * that names one (its epic, what it blocks, its milestone, `values` included), is not sent.
   */
  private async holds(projectId: string, itemId: string, values: Fields = {}): Promise<boolean> {
    const link = this.links[projectId];
    if (!link?.pairing) return false;
    const item = this.opts.items.find(itemId);
    if (!item) return false;
    const old = (id: string | null): boolean => {
      if (!id || this.meshItemOf(link.meshProject, id)) return false;
      const row = id === item.id ? item : this.opts.items.find(id);
      return row !== null && row !== undefined && row.createdAt < link.since;
    };
    const oldMilestone = (id: unknown): boolean => {
      if (typeof id !== 'string' || this.meshMilestoneOf(link.meshProject, id)) return false;
      try {
        return this.opts.items.milestone(id).createdAt < link.since;
      } catch {
        return false;
      }
    };
    const waits = old(item.id) || old(item.epicId) || blockedBy(item).some((id) => old(id)) || oldMilestone(item.milestoneId) || oldMilestone(values.milestone);
    if (!waits) return false;
    if (!link.pairing.held.includes(itemId)) {
      link.pairing.held.push(itemId);
      await this.save();
    }
    return true;
  }

  /**
   * Whether the owner's board has arrived on an owner's device that joined: the replica holds ops of
   * another device of the owner's, and none waits for an op it follows. Until then a pairing would
   * see a part of the board, or none.
   */
  private arrived(state: MeshProjectState, members: MeshProjectMembers): boolean {
    const me = this.me();
    const here = this.device();
    const mine = members.members.find((m) => m.person === me)?.devices ?? [];
    return state.counts.waiting === 0 && mine.some((d) => d.device !== here && state.heads[d.device] !== undefined);
  }

  /**
   * Pairs an owner's device's rows with the owner's board, once, on the first read that holds it
   * (docs/mesh-shared-projects.md, "The owner's other devices"). Only shared items the owner's person
   * created before this device joined are candidates, and only rows and milestones this device had
   * before it joined: an item another member writes later never takes a row. A row is paired with the
   * one shared item of the same type, title and description; when several rows or items share those,
   * only the ones whose status, priority, labels and criteria tell them apart are paired, and the rest
   * stay apart rather than swap the chats and orchestrations their rows name.
   *
   * Where a paired row and its shared item differ, the copy changed last wins, as the log's own
   * last-writer-wins does: a newer row sends its values, and an older one takes the shared values, with
   * its own kept in the item's history. The row's comments the shared item lacks are sent; the ones of
   * the same text are the same comment. Then every write held back is sent, and the pairing ends.
   */
  private async pair(projectId: string, link: SharedLink, state: MeshProjectState): Promise<void> {
    const me = this.me();
    const pairing = link.pairing;
    if (!pairing || me === null) return;
    const since = Date.parse(link.since);
    // Milestones first, so the items' values name the paired ones
    const oldMilestones = this.opts.items.milestones(projectId).filter((m) => !this.meshMilestoneOf(link.meshProject, m.id) && m.createdAt < link.since);
    const theirMilestones = state.milestones.filter((m) => m.createdBy.person === me && m.createdMs < since && !this.localMilestoneOf(link.meshProject, m.id));
    const newerMilestones: string[] = [];
    for (const m of theirMilestones) {
      const name = milestoneSnapshot(m).name;
      const rows = oldMilestones.filter((r) => r.name === name);
      const row = rows[0];
      if (!row || rows.length > 1 || theirMilestones.filter((x) => milestoneSnapshot(x).name === name).length > 1) continue;
      this.mapMilestone(link.meshProject, m.id, row.id);
      if (Date.parse(row.updatedAt) > m.updatedMs) newerMilestones.push(row.id);
    }
    const mapped = new Set((this.sql.prepare('SELECT item_id FROM shared_items WHERE mesh_project = ?').all(link.meshProject) as Array<{ item_id: string }>).map((r) => r.item_id));
    const rows = this.opts.items.list({ projectId }).filter((i) => !mapped.has(i.id) && i.createdAt < link.since);
    const theirs = state.items.filter((i) => i.createdBy.person === me && i.createdMs < since && !this.localItemOf(link.meshProject, i.id));
    const key = (type: unknown, title: unknown, description: unknown): string => JSON.stringify([type, title, description ?? '']);
    const rest = (status: unknown, priority: unknown, labels: unknown, criteria: unknown): string => JSON.stringify([status, priority, labels ?? [], criteria ?? []]);
    const rowKey = (r: WorkItem): string => key(r.type, r.title, r.description);
    const rowRest = (r: WorkItem): string => rest(r.status, r.priority, r.labels, r.acceptanceCriteria.map((c) => ({ text: c.text, checked: c.checked })));
    const itemKey = (i: MeshProjectItem): string => key(i.fields.type ?? 'task', i.fields.title, i.fields.description);
    const itemRest = (i: MeshProjectItem): string => {
      const snap = this.snapshot(link.meshProject, i);
      return rest(snap.status, snap.priority, snap.labels, snap.criteria);
    };
    const pairs: Array<{ row: WorkItem; item: MeshProjectItem }> = [];
    for (const item of theirs) {
      const same = rows.filter((r) => rowKey(r) === itemKey(item));
      const twins = theirs.filter((i) => itemKey(i) === itemKey(item));
      let row: WorkItem | undefined;
      if (same.length === 1 && twins.length === 1) row = same[0];
      else if (same.length > 1 || twins.length > 1) {
        // Told apart by the rest of what they hold, or not paired at all
        const exact = same.filter((r) => rowRest(r) === itemRest(item));
        if (exact.length === 1 && twins.filter((i) => itemRest(i) === itemRest(item)).length === 1) row = exact[0];
      }
      if (!row) continue;
      pairs.push({ row, item });
      this.mapItem(link.meshProject, item.id, row.id);
      const local = this.opts.items.comments(row.id);
      for (const comment of item.comments) {
        const at = local.findIndex((c) => c.body === comment.text);
        const taken = local[at];
        if (!taken) continue;
        local.splice(at, 1);
        this.sql.prepare('INSERT OR IGNORE INTO shared_comments (mesh_project, op, comment_id) VALUES (?, ?, ?)').run(link.meshProject, comment.op, taken.id);
      }
    }
    const { pairing: _done, ...unpaired } = link;
    this.links = { ...this.links, [projectId]: unpaired };
    await this.save();
    const paired = new Set(pairs.map((p) => p.row.id));
    // A newer row's values go out; an older one takes the shared values when the board is read next
    for (const { row, item } of pairs) {
      if (Date.parse(row.updatedAt) <= item.updatedMs) continue;
      const fields = pick(fieldsOf(row, me), ['priority', 'labels', 'assignees', 'criteria']);
      const ops: MeshProjectAppend[] = Object.entries(fields)
        .filter(([field, value]) => !sameValue(item.fields[field], value))
        .map(([field, value]) => ({ type: 'item.set', item: item.id, field, value }));
      if (item.fields.status !== row.status) ops.push({ type: 'item.move', item: item.id, after: null, status: row.status });
      if (ops.length) await this.append(link.meshProject, ops, undefined);
    }
    for (const { row } of pairs) await this.sendComments(link.meshProject, row.id);
    for (const milestoneId of new Set([...newerMilestones, ...pairing.milestones])) await this.sendMilestone(projectId, milestoneId);
    for (const itemId of pairing.held) {
      if (paired.has(itemId)) continue;
      const item = this.opts.items.find(itemId);
      if (!item) continue;
      if (!this.meshItemOf(link.meshProject, itemId)) {
        await this.sendCreated(projectId, itemId, undefined);
        continue;
      }
      // Sent before it named a row that was waiting: what it names now
      await this.sendSet(projectId, itemId, pick(fieldsOf(item, me), ['epic', 'blocks', 'milestone']), false, undefined);
    }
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
    for (const milestone of this.opts.items.milestones(projectId)) await this.sendMilestone(projectId, milestone.id);
    const items = this.opts.items.list({ projectId }).filter((item) => !this.meshItemOf(link.meshProject, item.id));
    const me = this.me();
    for (const batch of batches(items.map((item) => ({ item, fields: fieldsOf(this.opts.items.find(item.id) ?? item, me) })))) {
      const answer = await this.append(
        link.meshProject,
        batch.map(({ fields }) => ({ type: 'item.create', fields: this.withRefs(link.meshProject, omit(omit(fields, 'epic'), 'blocks')) })),
        undefined,
      );
      batch.forEach(({ item }, i) => {
        const meshItem = answer[i]?.item;
        if (meshItem) this.mapItem(link.meshProject, meshItem, item.id);
      });
    }
    // Then what names other items: the epic, and the items each one blocks
    const epics: MeshProjectAppend[] = [];
    for (const item of items) {
      const meshItem = this.meshItemOf(link.meshProject, item.id);
      if (!meshItem) continue;
      const epic = item.epicId ? this.meshItemOf(link.meshProject, item.epicId) : null;
      if (epic) epics.push({ type: 'item.set', item: meshItem, field: 'epic', value: epic });
      const blocks = this.withRefs(link.meshProject, { blocks: blockedBy(item) }).blocks;
      if (Array.isArray(blocks) && blocks.length) epics.push({ type: 'item.set', item: meshItem, field: 'blocks', value: blocks });
    }
    for (let i = 0; i < epics.length; i += APPEND_MAX) await this.append(link.meshProject, epics.slice(i, i + APPEND_MAX), undefined);
    for (const item of items) await this.sendComments(link.meshProject, item.id);
    return items.length;
  }

  private async append(meshProject: string, ops: MeshProjectAppend[], chat: string | undefined): Promise<MeshProjectAppended[]> {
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
    if (link.pairing && this.arrived(state, members)) {
      await this.pair(projectId, link, state);
      // What the pairing sent is in the log now: the board is read again, with no pairing left
      await this.reconcile(projectId);
      return;
    }
    for (const reader of this.readers) {
      try {
        reader({ projectId, meshProject: link.meshProject, state, members });
      } catch (error) {
        this.opts.log?.(`shared projects: a reader of ${projectId} failed: ${errorMessage(error)}`);
      }
    }
    const me = this.me();
    this.applyMilestones(projectId, link.meshProject, state.milestones);
    const fromTracker = (author: MeshProjectAuthor): boolean => this.opts.trackerAuthor?.(link.meshProject, author) ?? false;
    const byMesh = new Map(
      (this.sql.prepare('SELECT mesh_item, item_id FROM shared_items WHERE mesh_project = ?').all(link.meshProject) as Array<{ mesh_item: string; item_id: string }>).map((r) => [
        r.mesh_item,
        r.item_id,
      ]),
    );
    // Epics first, so the items they group find them
    const ordered = [...state.items.filter((i) => i.fields.type === 'epic'), ...state.items.filter((i) => i.fields.type !== 'epic')];
    const writers = new Map<string, ItemWriters>();
    for (const item of ordered) {
      const local = byMesh.get(item.id);
      const row = local ? this.opts.items.find(local) : null;
      if (!row || (sameSnapshot(snapshotOfItem(row, me), this.snapshot(link.meshProject, item)) && sameBlocks(row, this.blocksOf(link.meshProject, item)))) continue;
      writers.set(item.id, await this.writersOf(link.meshProject, item));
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
          if (row && !sameSnapshot(snapshotOfItem(row, me), snap)) {
            const written = writers.get(item.id);
            const by: SharedWriters = {};
            for (const [field, author] of written?.fields ?? []) {
              const change = CHANGE_OF[field];
              if (change) by[change] = actorOf(author, me, fromTracker);
            }
            this.opts.items.applyShared(projectId, local, snap, actorOf(written?.last ?? item.createdBy, me, fromTracker), by);
            changed = true;
          }
        }
        for (const comment of item.comments) {
          if (comments.has(comment.op)) continue;
          const added = this.opts.items.addSharedComment(local, { body: comment.text, at: isoTime(comment.atMs), actor: actorOf(comment.by, me, fromTracker) });
          this.sql.prepare('INSERT OR IGNORE INTO shared_comments (mesh_project, op, comment_id) VALUES (?, ?, ?)').run(link.meshProject, comment.op, added.id);
          changed = true;
        }
      }
      // What items block, once every item of the pass has its row
      for (const item of ordered) {
        const local = byMesh.get(item.id);
        const row = local ? this.opts.items.find(local) : null;
        if (!local || !row) continue;
        const blocks = this.blocksOf(link.meshProject, item);
        if (sameBlocks(row, blocks)) continue;
        const written = writers.get(item.id);
        this.opts.items.applySharedRelations(local, blocks, actorOf(written?.fields.get('blocks') ?? written?.last ?? item.createdBy, me, fromTracker));
        changed = true;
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
    for (const listener of this.applied) {
      try {
        listener({ projectId, meshProject: link.meshProject, state, members });
      } catch (error) {
        this.opts.log?.(`shared projects: applying a read of ${projectId} failed: ${errorMessage(error)}`);
      }
    }
    if (before && before.members.head !== members.head) this.announce(projectId, 'members');
    if (changed || (before && before.state.hash !== state.hash)) this.announce(projectId, 'board');
  }

  /**
   * Who wrote each field's value, and the newest write among them; the item's creator when the
   * history names none. Each field is its own author's: a read can bring writes of several members
   * at once (concurrent edits, ops that arrive late), and the newest of them is not who wrote the rest.
   */
  private async writersOf(meshProject: string, item: MeshProjectItem): Promise<ItemWriters> {
    const fields = new Map<string, MeshProjectAuthor>();
    try {
      const log = await this.opts.mesh.projectService().project('project.log', { project: meshProject, item: item.id, limit: 1 });
      const history = log.history ?? [];
      // Oldest first in the log's own order, the one its last-writer-wins follows: a field's last write is its value
      for (const write of history) fields.set(write.field, write.by);
      return { last: history.at(-1)?.by ?? item.createdBy, fields };
    } catch {
      return { last: item.createdBy, fields };
    }
  }

  /** An item of the projection as the rows hold one: every value checked, since another member wrote it */
  private snapshot(meshProject: string, item: MeshProjectItem): SharedItemSnapshot {
    const f = item.fields;
    const epic = typeof f.epic === 'string' ? this.localItemOf(meshProject, f.epic) : null;
    const milestone = typeof f.milestone === 'string' ? this.localMilestoneOf(meshProject, f.milestone) : null;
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
      milestoneId: milestone,
      rank: item.rank,
    };
  }

  /** The local items a shared item blocks, those that are here */
  private blocksOf(meshProject: string, item: MeshProjectItem): string[] {
    const list = Array.isArray(item.fields.blocks) ? item.fields.blocks.slice(0, MAX_BLOCKS) : [];
    return [...new Set(list.flatMap((id) => (typeof id === 'string' ? (this.localItemOf(meshProject, id) ?? []) : [])))];
  }

  /** Every shared milestone into the local milestones, created once and kept equal */
  private applyMilestones(projectId: string, meshProject: string, milestones: readonly MeshProjectMilestone[]): void {
    this.applying += 1;
    try {
      for (const m of milestones) {
        const snap = milestoneSnapshot(m);
        let local = this.localMilestoneOf(meshProject, m.id);
        if (local) {
          let current: Milestone | null = null;
          try {
            current = this.opts.items.milestone(local);
          } catch {
            this.sql.prepare('DELETE FROM shared_milestones WHERE mesh_project = ? AND mesh_milestone = ?').run(meshProject, m.id);
            local = null;
          }
          if (current && (current.name !== snap.name || current.description !== snap.description || current.state !== snap.state)) {
            this.opts.items.applySharedMilestone(projectId, local, snap);
          }
        }
        if (!local) {
          const created = this.opts.items.applySharedMilestone(projectId, null, snap);
          this.mapMilestone(meshProject, m.id, created.id);
        }
      }
    } finally {
      this.applying -= 1;
    }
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
      addedAt: isoTime(m.addedMs),
      removedAt: m.removedMs === null ? null : isoTime(m.removedMs),
      devices: m.devices.map((d) => ({ device: d.device, name: d.name, ...(d.revoked ? { revoked: true } : {}) })),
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

  private device(): string | null {
    return this.opts.mesh.status.identity?.deviceId ?? null;
  }

  /** The last read of a linked project, reading it first when there is none */
  private async knownOf(projectId: string): Promise<Known> {
    let known = this.known.get(projectId);
    if (!known) {
      await this.readNow(projectId);
      known = this.known.get(projectId);
    }
    if (!known) throw new SharedProjectError('the shared project could not be read', 503, 'unread');
    return known;
  }

  private meshMilestoneOf(meshProject: string, milestoneId: string): string | null {
    const row = this.sql.prepare('SELECT mesh_milestone FROM shared_milestones WHERE mesh_project = ? AND milestone_id = ?').get(meshProject, milestoneId) as
      | { mesh_milestone: string }
      | undefined;
    return row?.mesh_milestone ?? null;
  }

  private localMilestoneOf(meshProject: string, meshMilestone: string): string | null {
    const row = this.sql.prepare('SELECT milestone_id FROM shared_milestones WHERE mesh_project = ? AND mesh_milestone = ?').get(meshProject, meshMilestone) as
      | { milestone_id: string }
      | undefined;
    return row?.milestone_id ?? null;
  }

  private mapMilestone(meshProject: string, meshMilestone: string, milestoneId: string): void {
    this.sql.prepare('INSERT OR IGNORE INTO shared_milestones (mesh_project, mesh_milestone, milestone_id) VALUES (?, ?, ?)').run(meshProject, meshMilestone, milestoneId);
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

  /**
   * What names other things as the log names them: `epic` and `blocks` by their shared items, and
   * `milestone` by its shared milestone; what the log does not hold yet is left out
   */
  private withRefs(meshProject: string, fields: Fields): Fields {
    const out = { ...fields };
    if ('epic' in out) out.epic = typeof out.epic === 'string' ? this.meshItemOf(meshProject, out.epic) : null;
    if ('milestone' in out) out.milestone = typeof out.milestone === 'string' ? this.meshMilestoneOf(meshProject, out.milestone) : null;
    if (Array.isArray(out.blocks)) {
      out.blocks = out.blocks.flatMap((id) => (typeof id === 'string' ? (this.meshItemOf(meshProject, id) ?? []) : [])).slice(0, MAX_BLOCKS);
    }
    return out;
  }

  private async link(projectId: string, meshProject: string, extra: Pick<SharedLink, 'pairing'> = {}): Promise<void> {
    this.links = { ...this.links, [projectId]: { meshProject, since: new Date().toISOString(), ...extra } };
    await this.save();
  }

  private unlink(projectId: string, meshProject: string): void {
    const { [projectId]: _gone, ...rest } = this.links;
    this.links = rest;
    this.known.delete(projectId);
    this.sql.prepare('DELETE FROM shared_items WHERE mesh_project = ?').run(meshProject);
    this.sql.prepare('DELETE FROM shared_comments WHERE mesh_project = ?').run(meshProject);
    this.sql.prepare('DELETE FROM shared_milestones WHERE mesh_project = ?').run(meshProject);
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
          const pairing = isRecord(link.pairing) ? { held: strings(link.pairing.held), milestones: strings(link.pairing.milestones) } : undefined;
          out[projectId] = { meshProject: link.meshProject, since: link.since, ...(pairing ? { pairing } : {}) };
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

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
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

/**
 * An item's values by the op's field names. `epic`, `blocks` and `milestone` are local ids until they
 * are sent; `assignees` are the members, by person id (an entry without one is this device's person),
 * and roles stay on the device.
 */
function fieldsOf(item: WorkItem, me: string | null): Fields {
  return {
    type: item.type,
    title: item.title,
    description: item.description,
    status: item.status,
    priority: item.priority,
    labels: item.labels,
    assignees: peopleOf(item, me),
    criteria: item.acceptanceCriteria.map((c) => ({ text: c.text, checked: c.checked })),
    epic: item.epicId,
    milestone: item.milestoneId,
    blocks: blockedBy(item),
  };
}

function peopleOf(item: WorkItem, me: string | null): string[] {
  return [...new Set(item.assignees.flatMap((a) => (a.kind === 'person' ? (a.person ?? me ?? []) : [])))];
}

/** The items an item blocks, by local id */
function blockedBy(item: WorkItem): string[] {
  return item.relations.filter((r) => r.type === 'blocks').map((r) => r.item.id);
}

function sameBlocks(item: WorkItem, blocks: readonly string[]): boolean {
  return JSON.stringify([...blockedBy(item)].sort()) === JSON.stringify([...blocks].sort());
}

function snapshotOfItem(item: WorkItem, me: string | null): SharedItemSnapshot {
  return {
    type: item.type,
    title: item.title,
    description: item.description,
    status: item.status,
    priority: item.priority,
    labels: item.labels,
    assignees: peopleOf(item, me),
    criteria: item.acceptanceCriteria.map((c) => ({ text: c.text, checked: c.checked })),
    epicId: item.epicId,
    milestoneId: item.milestoneId,
    rank: item.rank,
  };
}

/** A shared milestone as the rows hold one: every value checked, since another member wrote it */
function milestoneSnapshot(m: MeshProjectMilestone): SharedMilestoneSnapshot {
  const f = m.fields;
  return {
    name: checked(() => checkMilestoneName(f.name), 'Milestone'),
    description: typeof f.description === 'string' ? f.description.slice(0, MILESTONE_DESCRIPTION_MAX) : '',
    state: f.state === 'closed' ? 'closed' : 'open',
  };
}

function ruleOf(a: MeshProjectApproval | undefined): SharedProjectApprovalRule {
  if (!a) return { ...DEFAULT_APPROVAL_RULE };
  return { approvers: a.approvers, people: [...a.people], required: a.required };
}

/** Whether the rule names this person among the approvers: the same check every member's daemon makes */
function mayApprove(rule: SharedProjectApprovalRule, person: string, owner: string): boolean {
  if (person === owner || rule.approvers === 'members') return true;
  return rule.approvers === 'people' && rule.people.includes(person);
}

function policyOf(p: MeshProjectPolicy | undefined): SharedProjectIntakePolicy {
  if (!p) return { ...DEFAULT_INTAKE_POLICY };
  return { create: p.create, creators: [...p.creators], agents: p.agents, arrival: p.arrival, arrivalPeople: [...p.arrivalPeople] };
}

/**
 * Why the owner's intake policy refuses this person a new item, and an agent of theirs: the same rule
 * every member's daemon applies to the op, checked first so nothing is written that the log refuses.
 */
function createRefusals(state: MeshProjectState, me: string | null): { person: string | null; agent: string | null } {
  const p = policyOf(state.policy);
  const owner = me !== null && me === state.owner;
  let person: string | null = null;
  if (!owner && p.create === 'owner') person = "this shared project's owner is the only one who creates items in it";
  if (!owner && p.create === 'people' && !(me !== null && p.creators.includes(me))) person = "this shared project's owner lets only some members create items, and you are not one of them";
  const agent = person ?? (p.agents ? null : "this shared project's owner lets people create items, not agents");
  return { person, agent };
}

function people(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value)) bad(`${field} must be a list of person ids`);
  if (value.length > max) bad(`${field} holds at most ${String(max)} people`);
  return [...new Set(value.map((v) => personId(v, field)))];
}

function sameSnapshot(a: SharedItemSnapshot, b: SharedItemSnapshot): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A field's value equals the projection's; an empty list or null is the same as a field never written */
function sameValue(current: unknown, next: unknown): boolean {
  const empty = (v: unknown): boolean => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
  if (empty(current) && empty(next)) return true;
  return JSON.stringify(current ?? null) === JSON.stringify(next);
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
