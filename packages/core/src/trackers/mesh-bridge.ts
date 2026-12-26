import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { errorMessage, isRecord, type ClaudioEvent, type CodeHostId, type HostReason, type ProjectTrackerSettings, type SharedTrackerSync, type TrackerId, type TrackerMeshCalls, type TrackerSyncOwner, type WorkItem, type WorkItemActor } from '@claudio/shared';
import type { ClaudioEventInput } from '../events.ts';
import { isoTime } from '../coordination/hlc.ts';
import type { MeshDeviceList, MeshProjectAppend, MeshProjectAuthor, MeshProjectHistoryEntry, MeshProjectMember, MeshProjectState, MeshService, MeshServiceEvent } from '../mesh/index.ts';
import { SHARED_PROJECTS_FILE, SharedProjectError, type SharedProjectRead } from '../shared-projects.ts';
import type { WorkItemService } from '../work-items.ts';
import {
  ackField,
  ASK_FIELD,
  externalOf,
  leftUnanswered,
  OWNER_RENEW_MS,
  OWNER_STALE_MS,
  ownerPost,
  ownerStep,
  RateBudget,
  readAsk,
  readExternals,
  sameExternal,
  syncOwners,
  trackerOfTag,
  trackerTag,
  type ExternalValue,
  type OwnerAction,
  type SyncOwner,
  type TrackerAsk,
} from './mesh-sync.ts';
import type { ClosedIssue } from './tracker.ts';
import type { MergedNotice, MergedOutcome, SharedTrackerRoute } from './sync.ts';

/*
 * External trackers synced against shared projects (docs/mesh-trackers.md, plan §9 phase 5). The
 * rules are mesh-sync.ts; this keeps them on one device:
 *
 * - **Ownership.** After every read of a shared project's projection, and on a timer, this device
 *   takes the sync of its configured tracker when nobody holds it (after a short random wait, so two
 *   devices rarely take it at once), says again that it holds it before the record goes stale, and
 *   gives it up when the tracker is no longer configured here or the device leaves the project.
 * - **Out.** An issue linked, unlinked or synced here becomes a field of the shared item. What the
 *   owner imported or synced is tagged as the tracker's; what an agent linked, with its chat.
 * - **In.** The issues other devices shared become links here, with the owner's sync outcome.
 * - **Asks.** The owner does what other devices asked of the tracker (a merge it confirms with the
 *   host, "Sync again"), once, within a budget per member and per item, and logs who asked.
 *
 * A project that is not shared is not looked at: `route` and `importer` answer as today.
 */

/**
 * What the screen suggests when the person switches on a limit on the tracker calls other members may
 * make the owner spend in an hour (`trackers.json`'s `meshCalls`): per member, and per item, where a
 * column that flaps stops. Both on by default with these values (the owner's ruling 1: limits on what
 * other people can cause); switched off, only the tracker's own rate limits stop a flood (docs/mesh-trackers.md).
 */
export const SUGGESTED_MEMBER_CALLS_PER_HOUR = 60;
export const SUGGESTED_ITEM_CALLS_PER_HOUR = 6;
/** Asks one pass does at most; the rest wait for the next */
export const ASKS_PER_PASS = 10;

/** What the bridge reads of the shared projects */
export interface MeshTrackersShared {
  meshProjectOf(projectId: string): string | null;
  localProjectOf(meshProject: string): string | null;
  sharedItemOf(itemId: string): { projectId: string; meshProject: string; meshItem: string } | null;
  localItemOfShared(meshProject: string, meshItem: string): string | null;
  lastRead(meshProject: string): { state: MeshProjectState; members: { members: MeshProjectMember[] } } | null;
  onRead(listener: (read: SharedProjectRead) => void): () => void;
  settled(projectId?: string): Promise<void>;
}

/** What the bridge needs of the mesh */
export interface MeshTrackersMesh {
  onEvent(listener: (event: MeshServiceEvent) => void): () => void;
  projectService(): Pick<MeshService, 'project'>;
  devices?(): Promise<MeshDeviceList>;
  readonly status: { availability: string; identity: { state: string; person: string | null; deviceId: string | null } | null };
}

/** The tracker sync, as far as an owner acts on another device's ask */
export interface MeshTrackersSync {
  merged(notice: MergedNotice): Promise<MergedOutcome>;
  syncAgain(itemId: string, tracker: TrackerId, scope: string | null, key: string): Promise<unknown>;
}

export interface MeshTrackersOptions {
  shared: MeshTrackersShared;
  mesh: MeshTrackersMesh;
  items: WorkItemService;
  /** Every local project's id: the shared ones are looked at on the timer */
  projects(): string[];
  /** The project's tracker as this device has it: configured and switched on; null for none */
  tracker(projectId: string): ProjectTrackerSettings | null;
  /** Where this device's tracker lives (YouTrack's address, the code host's origin); null when it cannot be told */
  origin?(projectId: string, tracker: TrackerId): Promise<string | null>;
  /** What the host says of a change request of the project: merged, and what it closed; null when it cannot be read */
  mergeOnHost?(projectId: string, number: number): Promise<{ merged: boolean; host: CodeHostId; closed: ClosedIssue[] | null } | null>;
  /** The sync, set once it is built */
  sync(): MeshTrackersSync | null;
  observe(listener: (event: ClaudioEvent) => void): () => void;
  /** Tells this device's screens that who syncs a shared project's tracker changed */
  emit?(event: ClaudioEventInput): void;
  now?(): number;
  /** The longest random wait before taking a sync nobody holds; 3 s by default */
  takeoverJitterMs?: number;
  staleMs?: number;
  renewMs?: number;
  /** How often every shared project is looked at with no read to prompt it; 10 minutes by default */
  tickMs?: number;
  /** The limits on what other members spend (`trackers.json`'s `meshCalls`): on by default, null where the person switched one off */
  callLimits?(): TrackerMeshCalls;
  log?(message: string): void;
}

const SYSTEM: WorkItemActor = { kind: 'system', role: null };

/** The local projects shared on this device, read from the file before the shared projects run */
export function sharedProjectIdsOnDisk(dataDir: string): Set<string> {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dataDir, SHARED_PROJECTS_FILE), 'utf8'));
    return new Set(isRecord(raw) && isRecord(raw.projects) ? Object.keys(raw.projects) : []);
  } catch {
    return new Set();
  }
}

/** The route of a shared project before the bridge runs: nothing is written from here, nothing asked */
export const NOT_READY_ROUTE: SharedTrackerRoute = {
  here: false,
  ask: () => Promise.reject(new SharedProjectError('the tracker sync of shared projects is still starting', 503, 'starting')),
  admit: () => false,
};

interface Owned {
  owners: Map<TrackerId, SyncOwner>;
  everOwned: Map<TrackerId, Set<string>>;
  members: MeshProjectMember[];
  projectOwner: string;
}

export class MeshTrackerSync {
  /** Who syncs what, per local project, as this device's last pass read it */
  private readonly owned = new Map<string, Owned>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly passQueued = new Set<string>();
  private readonly takeTimers = new Map<string, NodeJS.Timeout>();
  /** The issue fields each item had here at the last look, to tell an unlink from a link not read yet */
  private readonly knownFields = new Map<string, Set<string>>();
  /** Items with a send of their links queued: a pass leaves their links alone until it went */
  private readonly pendingOut = new Map<string, number>();
  /** Changes to each project's log heard so far (the daemon's events and this device's appends) */
  private readonly changes = new Map<string, number>();
  /** The projection this device read last, and at which change: read again only once the log changed */
  private readonly readCache = new Map<string, { state: MeshProjectState; at: number }>();
  /** Answers to asks already checked against the log: `item\nask` → whether an owner wrote it */
  private readonly checkedAcks = new Map<string, boolean>();
  private readonly logged = new Set<string>();
  private readonly memberBudget = new RateBudget(null, 60 * 60_000);
  private readonly itemBudget = new RateBudget(null, 60 * 60_000);
  private revoked = new Set<string>();
  /** While a pass writes other devices' links into the rows: the events that causes are not sent back */
  private applying = 0;
  private offs: Array<() => void> = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly opts: MeshTrackersOptions) {}

  start(): void {
    if (this.offs.length) return;
    this.offs.push(this.opts.shared.onRead((read) => this.schedulePass(read.projectId)));
    this.offs.push(this.opts.observe((event) => this.observe(event)));
    this.offs.push(
      this.opts.mesh.onEvent((event) => {
        if (event.event === 'devices.changed' || event.event === 'identity.revoked') this.refreshDevices();
        if (event.event === 'project.changed') this.touch(event.params.project);
      }),
    );
    this.timer = setInterval(() => this.passAll(), this.opts.tickMs ?? 10 * 60_000);
    this.timer.unref();
    this.refreshDevices();
  }

  async stop(): Promise<void> {
    for (const off of this.offs) off();
    this.offs = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const t of this.takeTimers.values()) clearTimeout(t);
    this.takeTimers.clear();
    await Promise.allSettled([...this.queues.values()]);
  }

  /** Resolves once nothing is queued: for tests */
  async settled(): Promise<void> {
    for (;;) {
      const pending = [...this.queues.values()];
      if (!pending.length && !this.takeTimers.size) return;
      await Promise.allSettled(pending);
      await new Promise((done) => setTimeout(done, this.takeTimers.size ? 20 : 0));
    }
  }

  // ---------- What the tracker services and the shared projects ask ----------

  /** The tracker sync's route for a project: null when it is not shared */
  route(projectId: string): SharedTrackerRoute | null {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject) return null;
    return {
      here: this.holds(projectId),
      ask: (itemId, ask) => this.ask(projectId, itemId, ask),
      admit: (itemId, person, what) => this.admit(itemId, person, what),
    };
  }

  /** Whether this device may import into a shared project: it holds the sync, or takes it now nobody does */
  async importer(projectId: string, tracker: TrackerId): Promise<void> {
    if (!this.opts.shared.meshProjectOf(projectId)) return;
    await this.queue(projectId, () => this.pass(projectId, false));
    let owner = this.owned.get(projectId)?.owners.get(tracker);
    if (!owner || owner.stale) {
      await this.queue(projectId, () => this.take(projectId, tracker, false));
      owner = this.owned.get(projectId)?.owners.get(tracker);
    }
    if (owner && !owner.stale && owner.device === this.device()) return;
    const who = owner ? this.describe(projectId, owner) : 'another device';
    throw new SharedProjectError(`${who} syncs this shared project's tracker: import from there, and the items reach every member`, 409, 'not-sync-owner');
  }

  /** The tag of an item's create when the tracker made it: an import carries its issue from the start */
  tagOf(event: ClaudioEvent): string | undefined {
    if (event.type !== 'workitem.created' || !this.opts.shared.meshProjectOf(event.projectId)) return undefined;
    const issue = this.opts.items.find(event.itemId)?.issues?.[0];
    return issue ? trackerTag(issue.tracker) : undefined;
  }

  /** Whether an op tagged as a tracker's came from the device that syncs that tracker now */
  trackerAuthor(meshProject: string, author: MeshProjectAuthor): boolean {
    const tracker = trackerOfTag(author.chat);
    const projectId = this.opts.shared.localProjectOf(meshProject);
    const owner = tracker && projectId ? this.owned.get(projectId)?.owners.get(tracker) : undefined;
    return owner !== undefined && owner.device === author.device;
  }

  /** Before this device leaves: every sync it holds there is given up, so another takes it at once */
  async beforeLeave(projectId: string, meshProject: string): Promise<void> {
    await this.queue(projectId, async () => {
      const owners = this.owned.get(projectId)?.owners ?? new Map<TrackerId, SyncOwner>();
      for (const owner of owners.values()) {
        if (owner.device === this.device() && !owner.stale) await this.post(meshProject, owner.tracker, 'release', owner.scope, owner.host, false);
      }
      this.owned.delete(projectId);
    });
  }

  // ---------- Routes ----------

  /** `GET /projects/:id/sharing/trackers` */
  async view(projectId: string): Promise<SharedTrackerSync> {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject) throw new SharedProjectError('this project is not shared', 404, 'not-shared');
    await this.queue(projectId, () => this.pass(projectId, false));
    const tracker = this.opts.tracker(projectId)?.id ?? null;
    const owned = this.owned.get(projectId);
    const ids = new Set<TrackerId>([...(owned?.owners.keys() ?? []), ...(tracker ? [tracker] : [])]);
    const owners: TrackerSyncOwner[] = [...ids].sort().map((id) => {
      const owner = owned?.owners.get(id);
      return {
        tracker: id,
        device: owner?.device ?? null,
        deviceName: owner ? this.deviceName(owned, owner) : null,
        person: owner?.person ?? null,
        personName: owner ? this.personName(owned, owner) : null,
        me: owner !== undefined && !owner.stale && owner.device === this.device(),
        since: owner ? isoTime(owner.atMs) : null,
        stale: owner?.stale ?? false,
      };
    });
    return { projectId, meshProject, tracker, owners, rateLimited: this.opts.items.rateLimitedIssues(projectId) };
  }

  /**
   * `POST /projects/:id/sharing/trackers/owner`: this device takes the sync of its tracker. While another
   * device holds it for another scope or instance, only the shared project's owner may (`409 sync-held`).
   */
  async takeOver(projectId: string): Promise<SharedTrackerSync> {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject) throw new SharedProjectError('this project is not shared', 404, 'not-shared');
    const tracker = this.opts.tracker(projectId);
    if (!tracker) throw new SharedProjectError('this device has no tracker configured and switched on for the project, so it cannot sync one', 409, 'no-tracker');
    await this.queue(projectId, async () => {
      await this.pass(projectId, false);
      const owned = this.owned.get(projectId);
      const owner = owned?.owners.get(tracker.id);
      const host = await this.originOf(projectId, tracker.id);
      const authority = owned !== undefined && owned.projectOwner === this.opts.mesh.status.identity?.person;
      if (owner && !owner.stale && owner.device !== this.device() && !authority && (owner.scope !== tracker.scope || owner.host !== host)) {
        throw new SharedProjectError(`${this.describe(projectId, owner)} syncs ${owner.scope} there: only the shared project's owner moves the sync to another scope or instance`, 409, 'sync-held');
      }
      await this.post(meshProject, tracker.id, 'own', tracker.scope, host, true);
      await this.pass(projectId, false);
    });
    return this.view(projectId);
  }

  // ---------- Out: links here as fields of the shared item ----------

  private observe(event: ClaudioEvent): void {
    if (this.applying > 0) return;
    // A link, an unlink and a sync's outcome are updates with no change of their own; an import is a create
    if (event.type !== 'workitem.created' && !(event.type === 'workitem.updated' && event.changes.length === 0)) return;
    const projectId = event.projectId;
    if (!this.opts.shared.meshProjectOf(projectId)) return;
    const item = this.opts.items.find(event.itemId);
    if (!item) return;
    const local = this.localExternals(item.id);
    const known = this.knownFields.get(item.id);
    if (!local.size && !known?.size) return;
    const removed = [...(known ?? [])].filter((f) => !local.has(f));
    this.knownFields.set(item.id, new Set(local.keys()));
    const chat = this.tagOfWrite(projectId, item, event);
    this.pendingOut.set(item.id, (this.pendingOut.get(item.id) ?? 0) + 1);
    this.queue(projectId, async () => {
      try {
        await this.sendExternals(projectId, item.id, local, removed, chat);
      } finally {
        const left = (this.pendingOut.get(item.id) ?? 1) - 1;
        if (left > 0) this.pendingOut.set(item.id, left);
        else this.pendingOut.delete(item.id);
      }
    }).catch((error: unknown) => this.opts.log?.(`tracker sync: the links of ${item.id} were not shared: ${errorMessage(error)}`));
  }

  /**
   * The tag of a write of links: the tracker's for an import, and for a sync's outcome when this device
   * syncs; the chat (or orchestration task) for an agent's link; none for the person's own.
   */
  private tagOfWrite(projectId: string, item: WorkItem, event: ClaudioEvent): string | undefined {
    const tracker = item.issues?.[0]?.tracker;
    if (event.type === 'workitem.created') return tracker ? trackerTag(tracker) : undefined;
    if (event.type !== 'workitem.updated') return undefined;
    if (event.actor.kind === 'system') return tracker && this.holds(projectId) ? trackerTag(tracker) : undefined;
    const cause = event.cause;
    if (cause?.chatId) return cause.chatId.slice(0, 256);
    if (cause?.orchestrationId) return `orchestration:${cause.orchestrationId}${cause.taskId ? `/${cause.taskId}` : ''}`.slice(0, 256);
    return event.actor.kind === 'person' ? undefined : event.actor.kind;
  }

  private async sendExternals(projectId: string, itemId: string, local: Map<string, ExternalValue>, removed: string[], chat: string | undefined): Promise<void> {
    // The item's own create waits in the shared projects' queue: once it went, the item is mapped
    await this.opts.shared.settled(projectId);
    const mapped = this.opts.shared.sharedItemOf(itemId);
    if (!mapped) return;
    const fields = this.opts.shared.lastRead(mapped.meshProject)?.state.items.find((i) => i.id === mapped.meshItem)?.fields ?? {};
    const shared = readExternals(fields);
    const ops: MeshProjectAppend[] = [];
    for (const [field, value] of local) {
      if (!sameExternal(shared.get(field), value)) ops.push({ type: 'item.set', item: mapped.meshItem, field, value });
    }
    for (const field of removed) {
      if (shared.get(field) !== null) ops.push({ type: 'item.set', item: mapped.meshItem, field, value: null });
    }
    if (ops.length) await this.append(mapped.meshProject, ops, chat);
  }

  private async ask(projectId: string, itemId: string, ask: Omit<TrackerAsk, 'id' | 'atMs'>): Promise<void> {
    await this.opts.shared.settled(projectId);
    const mapped = this.opts.shared.sharedItemOf(itemId);
    if (!mapped) return;
    const value: TrackerAsk = { id: randomBytes(16).toString('hex'), ...ask, atMs: this.now() };
    await this.append(mapped.meshProject, [{ type: 'item.set', item: mapped.meshItem, field: ASK_FIELD, value }], undefined);
  }

  /** Another member's act spends the owner's account only within their budget and the item's; each one is logged with who asked */
  private admit(itemId: string, person: string | null, what: string): boolean {
    if (person === null) return true;
    const now = this.now();
    const limits = this.opts.callLimits?.() ?? { memberPerHour: null, itemPerHour: null };
    const admitted = this.itemBudget.take(itemId, now, limits.itemPerHour) && this.memberBudget.take(person, now, limits.memberPerHour);
    this.opts.log?.(`tracker sync audit: ${admitted ? 'writing' : 'refused, over budget,'} ${what} on item ${itemId}, asked by member ${person}`);
    return admitted;
  }

  // ---------- A pass: ownership, other devices' links, asks ----------

  private passAll(): void {
    for (const projectId of this.opts.projects()) {
      if (this.opts.shared.meshProjectOf(projectId)) this.schedulePass(projectId);
    }
  }

  private schedulePass(projectId: string): void {
    if (this.passQueued.has(projectId)) return;
    this.passQueued.add(projectId);
    this.queue(projectId, async () => {
      this.passQueued.delete(projectId);
      await this.pass(projectId, true);
    }).catch((error: unknown) => this.opts.log?.(`tracker sync: a pass over ${projectId} failed: ${errorMessage(error)}`));
  }

  /**
   * Works out who syncs from the projection, writes other devices' links into the rows and, as the
   * owner, does what was asked. `act` is false for a look that only answers who syncs.
   */
  private async pass(projectId: string, act: boolean): Promise<void> {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject || this.opts.mesh.status.availability !== 'running') return;
    await this.opts.shared.settled(projectId);
    const state = await this.stateOf(meshProject);
    await this.reckon(projectId, meshProject, state);
    if (!act) return;
    await this.tend(projectId, meshProject);
    const owned = this.owned.get(projectId);
    this.applyLinks(meshProject, state, (tracker) => owned?.owners.get(tracker)?.host ?? null);
    const tracker = this.opts.tracker(projectId);
    if (tracker && this.holds(projectId)) await this.answerAsks(projectId, meshProject, state, tracker.id);
  }

  /**
   * The projection, read once per change of the log: a read the shared projects made may predate this
   * device's own last append, so the bridge reads for itself, but never twice for the same change.
   */
  private async stateOf(meshProject: string): Promise<MeshProjectState> {
    const at = this.changes.get(meshProject) ?? 0;
    const cached = this.readCache.get(meshProject);
    if (cached?.at === at) return cached.state;
    const state = await this.opts.mesh.projectService().project('project.state', { project: meshProject });
    this.readCache.set(meshProject, { state, at });
    return state;
  }

  private touch(meshProject: string): void {
    this.changes.set(meshProject, (this.changes.get(meshProject) ?? 0) + 1);
  }

  /** Who syncs each tracker, from a projection; a change of owner is told to this device's screens */
  private async reckon(projectId: string, meshProject: string, state: MeshProjectState): Promise<void> {
    const members = this.opts.shared.lastRead(meshProject)?.members.members ?? (await this.opts.mesh.projectService().project('project.members', { project: meshProject })).members;
    const owners = this.ownersOf(state, members);
    const before = this.owned.get(projectId);
    this.owned.set(projectId, { owners, everOwned: owners.everOwned, members, projectOwner: state.owner });
    const said = (o: Map<TrackerId, SyncOwner> | undefined): string => JSON.stringify([...(o?.entries() ?? [])].map(([t, w]) => [t, w.device, w.scope, w.host, w.stale]).sort());
    if (before && said(before.owners) !== said(owners)) {
      this.opts.emit?.({ type: 'mesh.project', title: `Who syncs the trackers of ${state.name} changed`, projectId, meshProject, change: 'trackers' });
    }
  }

  private ownersOf(state: MeshProjectState, members: MeshProjectMember[], extra?: MeshProjectState['channel'][number]): ReturnType<typeof syncOwners> {
    const now = this.now();
    return syncOwners(extra ? [...state.channel, extra] : state.channel, members, now, {
      staleMs: this.opts.staleMs ?? OWNER_STALE_MS,
      revoked: (d) => this.revoked.has(d),
      projectOwner: state.owner,
      unanswered: (owner) => leftUnanswered(state.items, owner, now),
    });
  }

  /** Whether a record of this device's would count now, so a take the rules ignore is not posted again and again */
  private wouldCount(projectId: string, state: MeshProjectState, tracker: TrackerId, scope: string, host: string | null): boolean {
    const me = this.device();
    const person = this.opts.mesh.status.identity?.person;
    const owned = this.owned.get(projectId);
    if (!me || !person || !owned) return false;
    const probe = { op: '', by: { person, device: me, chat: null }, atMs: this.now(), text: ownerPost({ tracker, action: 'own', scope, host, manual: false }) };
    return this.ownersOf(state, owned.members, probe).get(tracker)?.device === me;
  }

  /** Takes, renews or gives up this device's syncs as `ownerStep` says */
  private async tend(projectId: string, meshProject: string): Promise<void> {
    const me = this.device();
    if (!me || !this.writes(projectId)) return;
    const owners = this.owned.get(projectId)?.owners ?? new Map<TrackerId, SyncOwner>();
    const mine = this.opts.tracker(projectId);
    let posted = false;
    for (const owner of owners.values()) {
      if (owner.tracker !== mine?.id && owner.device === me && !owner.stale) {
        await this.post(meshProject, owner.tracker, 'release', owner.scope, owner.host, false);
        posted = true;
      }
    }
    if (mine) {
      const held = owners.get(mine.id);
      const step = ownerStep(held, me, true, this.now(), this.opts.renewMs ?? OWNER_RENEW_MS);
      if (step === 'renew' && held) {
        await this.post(meshProject, mine.id, 'own', held.scope, held.host, false);
        posted = true;
      }
      if (step === 'take') this.scheduleTake(projectId, mine.id);
    }
    if (posted) await this.reckon(projectId, meshProject, await this.stateOf(meshProject));
  }

  private scheduleTake(projectId: string, tracker: TrackerId): void {
    const key = `${projectId}\n${tracker}`;
    if (this.takeTimers.has(key)) return;
    const wait = Math.floor(Math.random() * (this.opts.takeoverJitterMs ?? 3_000));
    const timer = setTimeout(() => {
      this.takeTimers.delete(key);
      this.queue(projectId, () => this.take(projectId, tracker, false)).catch((error: unknown) => this.opts.log?.(`tracker sync: taking the sync of ${projectId} failed: ${errorMessage(error)}`));
    }, wait);
    timer.unref();
    this.takeTimers.set(key, timer);
  }

  /** Takes the sync when, read again now, nobody holds it and this device still could */
  private async take(projectId: string, tracker: TrackerId, manual: boolean): Promise<void> {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    const config = this.opts.tracker(projectId);
    if (!meshProject || config?.id !== tracker || !this.writes(projectId)) return;
    await this.pass(projectId, false);
    const owner = this.owned.get(projectId)?.owners.get(tracker);
    if (owner && !owner.stale) return;
    const host = await this.originOf(projectId, tracker);
    const state = await this.stateOf(meshProject);
    if (!this.wouldCount(projectId, state, tracker, config.scope, host)) {
      this.once(`take\n${projectId}`, `tracker sync: ${owner ? this.describe(projectId, owner) : 'another device'} holds the sync of ${projectId} for ${owner?.scope ?? 'another scope'}; only the shared project's owner can move it to ${config.scope}`);
      return;
    }
    await this.post(meshProject, tracker, 'own', config.scope, host, manual);
    await this.reckon(projectId, meshProject, await this.stateOf(meshProject));
  }

  /** Other devices' links into the rows, and the owner's outcome onto each */
  private applyLinks(meshProject: string, state: MeshProjectState, origin: (tracker: TrackerId) => string | null): void {
    this.applying += 1;
    try {
      for (const shared of state.items) {
        const itemId = this.opts.shared.localItemOfShared(meshProject, shared.id);
        if (!itemId || this.pendingOut.has(itemId) || !this.opts.items.find(itemId)) continue;
        const wanted = readExternals(shared.fields, origin);
        if (wanted.size) this.applyItem(itemId, wanted);
        this.knownFields.set(itemId, new Set(this.localExternals(itemId).keys()));
      }
    } finally {
      this.applying -= 1;
    }
  }

  private applyItem(itemId: string, wanted: Map<string, ExternalValue | null>): void {
    const local = this.localExternals(itemId);
    for (const [field, value] of wanted) {
      const here = local.get(field);
      try {
        if (value === null) {
          if (here) this.opts.items.unlinkIssue(itemId, here.tracker, here.scope, here.key, { actor: SYSTEM });
          continue;
        }
        if (!here) {
          this.opts.items.linkIssue(itemId, { tracker: value.tracker, scope: value.scope, key: value.key, externalId: value.externalId, title: value.title, state: value.state, url: value.url }, { actor: SYSTEM });
        }
        if (!sameExternal(this.localExternals(itemId).get(field), value)) {
          this.opts.items.recordIssueSync(itemId, value.tracker, value.scope, value.key, { state: value.state, syncState: value.syncState, reason: value.syncReason });
        }
      } catch (error) {
        // The same issue linked to two items at once, or an item at its bound: the first one here keeps
        // it, and the reason is logged once, not at every pass
        this.once(`${itemId}\n${field}`, `tracker sync: ${value?.key ?? field} was not linked to ${itemId}: ${errorMessage(error)}`);
      }
    }
  }

  /**
   * As the owner: every ask no owner of this tracker answered yet, at most `ASKS_PER_PASS` a pass,
   * within the asker's budget and the item's, done once and answered. A merge is confirmed with the
   * host first, from this device's own access: what the asker said the host did is not taken.
   */
  private async answerAsks(projectId: string, meshProject: string, state: MeshProjectState, tracker: TrackerId): Promise<void> {
    const sync = this.opts.sync();
    if (!sync) return;
    const acked = ackField(tracker);
    let done = 0;
    for (const shared of state.items) {
      if (done >= ASKS_PER_PASS) break;
      const ask = readAsk(shared.fields[ASK_FIELD]);
      if (!ask) continue;
      const itemId = this.opts.shared.localItemOfShared(meshProject, shared.id);
      const item = itemId ? this.opts.items.find(itemId) : null;
      if (!item) continue;
      // A merge closes what is linked once the item is Done here; its move may still be on its way
      if (ask.merge && item.status !== 'done') continue;
      const answered = shared.fields[acked] === ask.id;
      const cached = this.checkedAcks.get(`${shared.id}\n${ask.id}`);
      if (answered && cached === true) continue;
      if (answered && cached === undefined) {
        done += 1;
        // A member's own write of the answer would cancel the ask for every owner: it counts only from one
        const history = await this.history(meshProject, shared.id);
        const writer = [...history].reverse().find((h) => h.field === acked && h.value === ask.id)?.by;
        const trusted = writer !== undefined && writer.chat === trackerTag(tracker) && (this.owned.get(projectId)?.everOwned.get(tracker)?.has(writer.device) ?? false);
        this.checkedAcks.set(`${shared.id}\n${ask.id}`, trusted);
        if (trusted) continue;
      }
      if (done >= ASKS_PER_PASS) break;
      done += 1;
      const history = await this.history(meshProject, shared.id);
      const asker = [...history].reverse().find((h) => h.field === ASK_FIELD && isRecord(h.value) && h.value.id === ask.id)?.by;
      const person = asker && asker.device !== this.device() ? asker.person : null;
      const what = ask.merge ? `a merge of change request ${String(ask.merge.number ?? '?')}` : `Sync again of ${ask.issue?.key ?? '?'}`;
      if (!this.admit(item.id, person, what)) {
        this.record(item, tracker, 'rate-limited');
      } else {
        try {
          await this.doAsk(projectId, item, ask, tracker, sync);
        } catch (error) {
          this.opts.log?.(`tracker sync: an ask on ${item.key} was not done: ${errorMessage(error)}`);
        }
      }
      await this.append(meshProject, [{ type: 'item.set', item: shared.id, field: acked, value: ask.id }], trackerTag(tracker));
      this.checkedAcks.set(`${shared.id}\n${ask.id}`, true);
    }
  }

  private async doAsk(projectId: string, item: WorkItem, ask: TrackerAsk, tracker: TrackerId, sync: MeshTrackersSync): Promise<void> {
    if (ask.issue) {
      if (ask.issue.tracker === tracker) await sync.syncAgain(item.id, ask.issue.tracker, ask.issue.scope, ask.issue.key);
      return;
    }
    if (!ask.merge) return;
    const read = ask.merge.number !== null && this.opts.mergeOnHost ? await this.opts.mergeOnHost(projectId, ask.merge.number) : null;
    if (read === null) {
      // Whether it merged could not be confirmed: nothing is closed on a member's word; Sync again decides
      this.record(item, tracker, 'closing-unchecked');
      return;
    }
    if (!read.merged) {
      this.opts.log?.(`tracker sync audit: change request ${String(ask.merge.number)} of ${item.key} is not merged on the host; nothing closed`);
      return;
    }
    await sync.merged({ itemId: item.id, host: read.host, closed: read.closed, number: ask.merge.number });
  }

  /** Every issue of the tracker on the item reads `failed` with the reason */
  private record(item: WorkItem, tracker: TrackerId, reason: HostReason): void {
    for (const issue of this.opts.items.issuesOf(item.id)) {
      if (issue.tracker === tracker) this.opts.items.recordIssueSync(item.id, issue.tracker, issue.scope, issue.key, { syncState: 'failed', reason });
    }
  }

  private async history(meshProject: string, meshItem: string): Promise<MeshProjectHistoryEntry[]> {
    const log = await this.opts.mesh.projectService().project('project.log', { project: meshProject, item: meshItem });
    return log.history ?? [];
  }

  // ---------- Inside ----------

  /** This device syncs the project's tracker now */
  private holds(projectId: string): boolean {
    const tracker = this.opts.tracker(projectId);
    const owner = tracker ? this.owned.get(projectId)?.owners.get(tracker.id) : undefined;
    return owner !== undefined && !owner.stale && owner.device === this.device() && owner.scope.toLowerCase() === tracker?.scope.toLowerCase();
  }

  private localExternals(itemId: string): Map<string, ExternalValue> {
    const out = new Map<string, ExternalValue>();
    for (const issue of this.opts.items.issuesOf(itemId)) {
      const shared = externalOf(issue);
      if (shared) out.set(shared.field, shared.value);
    }
    return out;
  }

  /** Logs a line once per key, so what every pass finds again is said once */
  private once(key: string, line: string): void {
    if (this.logged.has(key)) return;
    if (this.logged.size > 4096) this.logged.clear();
    this.logged.add(key);
    this.opts.log?.(line);
  }

  private async originOf(projectId: string, tracker: TrackerId): Promise<string | null> {
    try {
      return (await this.opts.origin?.(projectId, tracker)) ?? null;
    } catch {
      return null;
    }
  }

  private device(): string | null {
    return this.opts.mesh.status.identity?.deviceId ?? null;
  }

  /** This device's person writes in the project by the last read membership chain */
  private writes(projectId: string): boolean {
    const person = this.opts.mesh.status.identity?.person;
    const members = this.owned.get(projectId)?.members ?? [];
    return members.some((m) => m.person === person && (m.role === 'owner' || m.role === 'member'));
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private describe(projectId: string, owner: SyncOwner): string {
    const owned = this.owned.get(projectId);
    const device = this.deviceName(owned, owner);
    const person = this.personName(owned, owner);
    return person && device ? `${person}'s ${device}` : (person ?? device ?? 'another device');
  }

  private deviceName(owned: Owned | undefined, owner: SyncOwner): string | null {
    return owned?.members.flatMap((m) => m.devices).find((d) => d.device === owner.device)?.name ?? null;
  }

  private personName(owned: Owned | undefined, owner: SyncOwner): string | null {
    return owned?.members.find((m) => m.person === owner.person)?.name ?? null;
  }

  private async post(meshProject: string, tracker: TrackerId, action: OwnerAction, scope: string, host: string | null, manual: boolean): Promise<void> {
    await this.append(meshProject, [{ type: 'post', text: ownerPost({ tracker, action, scope, host, manual }) }], undefined);
  }

  private async append(meshProject: string, ops: MeshProjectAppend[], chat: string | undefined): Promise<void> {
    this.touch(meshProject);
    await this.opts.mesh.projectService().project('project.append', { project: meshProject, ops, ...(chat ? { chat } : {}) });
    this.touch(meshProject);
  }

  private refreshDevices(): void {
    if (!this.opts.mesh.devices || this.opts.mesh.status.availability !== 'running') return;
    this.opts.mesh
      .devices()
      .then((list) => {
        this.revoked = new Set(list.devices.filter((d) => d.revoked !== null).map((d) => d.device));
      })
      .catch((error: unknown) => this.opts.log?.(`tracker sync: the device list was not read: ${errorMessage(error)}`));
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
}
