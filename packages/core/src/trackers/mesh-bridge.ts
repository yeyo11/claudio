import { randomBytes } from 'node:crypto';
import { errorMessage, type ClaudioEvent, type ProjectTrackerSettings, type SharedTrackerSync, type TrackerId, type TrackerSyncOwner, type WorkItemActor } from '@claudio/shared';
import type { MeshDeviceList, MeshProjectAppend, MeshProjectMember, MeshProjectState, MeshService, MeshServiceEvent } from '../mesh/index.ts';
import { SharedProjectError, type SharedProjectRead } from '../shared-projects.ts';
import type { WorkItemService } from '../work-items.ts';
import {
  ackField,
  ASK_FIELD,
  externalOf,
  OWNER_RENEW_MS,
  OWNER_STALE_MS,
  ownerPost,
  ownerStep,
  readAsk,
  readExternals,
  sameExternal,
  syncOwners,
  trackerTag,
  type ExternalValue,
  type OwnerAction,
  type SyncOwner,
  type TrackerAsk,
} from './mesh-sync.ts';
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
 *   owner imported or synced is tagged as the tracker's.
 * - **In.** The issues other devices shared become links here, with the owner's sync outcome.
 * - **Asks.** The owner does what other devices asked of the tracker (a merge, "Sync again"), once.
 *
 * A project that is not shared is not looked at: `route` and `importer` answer as today.
 */

/** What the bridge reads of the shared projects */
export interface MeshTrackersShared {
  meshProjectOf(projectId: string): string | null;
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
  /** The sync, set once it is built */
  sync(): MeshTrackersSync | null;
  observe(listener: (event: ClaudioEvent) => void): () => void;
  now?(): number;
  /** The longest random wait before taking a sync nobody holds; 3 s by default */
  takeoverJitterMs?: number;
  staleMs?: number;
  renewMs?: number;
  /** How often every shared project is looked at with no read to prompt it; 10 minutes by default */
  tickMs?: number;
  log?(message: string): void;
}

const SYSTEM: WorkItemActor = { kind: 'system', role: null };

interface Owned {
  owners: Map<TrackerId, SyncOwner>;
  members: MeshProjectMember[];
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

  // ---------- What the tracker services ask ----------

  /** The tracker sync's route for a project: null when it is not shared */
  route(projectId: string): SharedTrackerRoute | null {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject) return null;
    const tracker = this.opts.tracker(projectId);
    const owner = tracker ? this.owned.get(projectId)?.owners.get(tracker.id) : undefined;
    const here = owner !== undefined && !owner.stale && owner.device === this.device();
    return { here, ask: (itemId, ask) => this.ask(projectId, itemId, ask) };
  }

  /** Whether this device may import into a shared project: it holds the sync, or takes it now nobody does */
  async importer(projectId: string, tracker: TrackerId): Promise<void> {
    if (!this.opts.shared.meshProjectOf(projectId)) return;
    await this.queue(projectId, () => this.pass(projectId, false));
    let owner = this.owned.get(projectId)?.owners.get(tracker);
    if (!owner || owner.stale) {
      await this.queue(projectId, () => this.take(projectId, tracker));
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

  /** Before this device leaves: every sync it holds there is given up, so another takes it at once */
  async beforeLeave(projectId: string, meshProject: string): Promise<void> {
    await this.queue(projectId, async () => {
      const owners = this.owned.get(projectId)?.owners ?? new Map<TrackerId, SyncOwner>();
      for (const owner of owners.values()) {
        if (owner.device === this.device() && !owner.stale) await this.post(meshProject, owner.tracker, 'release');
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
      if (!owner || owner.stale) {
        return { tracker: id, device: owner?.device ?? null, deviceName: owner ? this.deviceName(owned, owner) : null, person: owner?.person ?? null, personName: owner ? this.personName(owned, owner) : null, me: false, since: owner ? new Date(owner.atMs).toISOString() : null, stale: owner?.stale ?? false };
      }
      return {
        tracker: id,
        device: owner.device,
        deviceName: this.deviceName(owned, owner),
        person: owner.person,
        personName: this.personName(owned, owner),
        me: owner.device === this.device(),
        since: new Date(owner.atMs).toISOString(),
        stale: false,
      };
    });
    return { projectId, meshProject, tracker, owners };
  }

  /** `POST /projects/:id/sharing/trackers/owner`: this device takes the sync of its tracker, whoever held it */
  async takeOver(projectId: string): Promise<SharedTrackerSync> {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject) throw new SharedProjectError('this project is not shared', 404, 'not-shared');
    const tracker = this.opts.tracker(projectId);
    if (!tracker) throw new SharedProjectError("this device has no tracker configured and switched on for the project, so it cannot sync one", 409, 'no-tracker');
    await this.queue(projectId, async () => {
      await this.post(meshProject, tracker.id, 'own');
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
    const tracker = item.issues?.[0]?.tracker;
    const fromTracker = event.type === 'workitem.created' || event.actor.kind === 'system';
    const chat = fromTracker && tracker ? trackerTag(tracker) : undefined;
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

  private async ask(projectId: string, itemId: string, ask: Omit<TrackerAsk, 'id'>): Promise<void> {
    await this.opts.shared.settled(projectId);
    const mapped = this.opts.shared.sharedItemOf(itemId);
    if (!mapped) return;
    const value: TrackerAsk = { id: randomBytes(16).toString('hex'), ...ask };
    await this.append(mapped.meshProject, [{ type: 'item.set', item: mapped.meshItem, field: ASK_FIELD, value }], undefined);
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
   * Reads the projection afresh (a read the shared projects made before this device's last send would
   * undo it), works out who syncs, writes other devices' links into the rows and, as the owner, does
   * what was asked. `act` is false for a look that only answers who syncs.
   */
  private async pass(projectId: string, act: boolean): Promise<void> {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject || this.opts.mesh.status.availability !== 'running') return;
    await this.opts.shared.settled(projectId);
    const state = await this.opts.mesh.projectService().project('project.state', { project: meshProject });
    const members = this.opts.shared.lastRead(meshProject)?.members.members ?? (await this.opts.mesh.projectService().project('project.members', { project: meshProject })).members;
    const owners = syncOwners(state.channel, members, this.now(), { staleMs: this.opts.staleMs ?? OWNER_STALE_MS, revoked: (d) => this.revoked.has(d) });
    this.owned.set(projectId, { owners, members });
    if (!act) return;
    await this.tend(projectId, meshProject, owners);
    this.applyLinks(meshProject, state);
    const tracker = this.opts.tracker(projectId);
    const owner = tracker ? this.owned.get(projectId)?.owners.get(tracker.id) : undefined;
    if (tracker && owner && !owner.stale && owner.device === this.device()) await this.answerAsks(meshProject, state, tracker.id);
  }

  /** Takes, renews or gives up this device's syncs as `ownerStep` says */
  private async tend(projectId: string, meshProject: string, owners: Map<TrackerId, SyncOwner>): Promise<void> {
    const me = this.device();
    if (!me || !this.writes(projectId)) return;
    const mine = this.opts.tracker(projectId)?.id ?? null;
    for (const owner of owners.values()) {
      if (owner.tracker !== mine && owner.device === me && !owner.stale) await this.post(meshProject, owner.tracker, 'release');
    }
    if (!mine) return;
    const step = ownerStep(owners.get(mine), me, true, this.now(), this.opts.renewMs ?? OWNER_RENEW_MS);
    if (step === 'renew') await this.post(meshProject, mine, 'own');
    if (step === 'take') this.scheduleTake(projectId, mine);
    if (step !== 'none') await this.reread(projectId, meshProject);
  }

  private scheduleTake(projectId: string, tracker: TrackerId): void {
    const key = `${projectId}\n${tracker}`;
    if (this.takeTimers.has(key)) return;
    const wait = Math.floor(Math.random() * (this.opts.takeoverJitterMs ?? 3_000));
    const timer = setTimeout(() => {
      this.takeTimers.delete(key);
      this.queue(projectId, () => this.take(projectId, tracker)).catch((error: unknown) => this.opts.log?.(`tracker sync: taking the sync of ${projectId} failed: ${errorMessage(error)}`));
    }, wait);
    timer.unref();
    this.takeTimers.set(key, timer);
  }

  /** Takes the sync when, read again now, nobody holds it and this device still could */
  private async take(projectId: string, tracker: TrackerId): Promise<void> {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject || this.opts.tracker(projectId)?.id !== tracker || !this.writes(projectId)) return;
    await this.pass(projectId, false);
    const owner = this.owned.get(projectId)?.owners.get(tracker);
    if (owner && !owner.stale) return;
    await this.post(meshProject, tracker, 'own');
    await this.reread(projectId, meshProject);
  }

  private async reread(projectId: string, meshProject: string): Promise<void> {
    const state = await this.opts.mesh.projectService().project('project.state', { project: meshProject });
    const members = this.owned.get(projectId)?.members ?? [];
    this.owned.set(projectId, { owners: syncOwners(state.channel, members, this.now(), { staleMs: this.opts.staleMs ?? OWNER_STALE_MS, revoked: (d) => this.revoked.has(d) }), members });
  }

  /** Other devices' links into the rows, and the owner's outcome onto each */
  private applyLinks(meshProject: string, state: MeshProjectState): void {
    this.applying += 1;
    try {
      for (const shared of state.items) {
        const itemId = this.opts.shared.localItemOfShared(meshProject, shared.id);
        if (!itemId || this.pendingOut.has(itemId) || !this.opts.items.find(itemId)) continue;
        const wanted = readExternals(shared.fields);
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
        // The same issue linked to two items at once: the first one here keeps it
        this.opts.log?.(`tracker sync: ${value?.key ?? field} was not linked to ${itemId}: ${errorMessage(error)}`);
      }
    }
  }

  /** As the owner: every ask no owner of this tracker answered yet, done once and answered */
  private async answerAsks(meshProject: string, state: MeshProjectState, tracker: TrackerId): Promise<void> {
    const sync = this.opts.sync();
    if (!sync) return;
    const acked = ackField(tracker);
    for (const shared of state.items) {
      const ask = readAsk(shared.fields[ASK_FIELD]);
      if (!ask || shared.fields[acked] === ask.id) continue;
      const itemId = this.opts.shared.localItemOfShared(meshProject, shared.id);
      const item = itemId ? this.opts.items.find(itemId) : null;
      if (!item) continue;
      // A merge closes what is linked once the item is Done here; its move may still be on its way
      if (ask.merge && item.status !== 'done') continue;
      try {
        if (ask.merge) await sync.merged({ itemId: item.id, host: ask.merge.host, closed: ask.merge.closed });
        else if (ask.issue && ask.issue.tracker === tracker) await sync.syncAgain(item.id, ask.issue.tracker, ask.issue.scope, ask.issue.key);
      } catch (error) {
        this.opts.log?.(`tracker sync: an ask on ${item.key} was not done: ${errorMessage(error)}`);
      }
      await this.append(meshProject, [{ type: 'item.set', item: shared.id, field: acked, value: ask.id }], trackerTag(tracker));
    }
  }

  // ---------- Inside ----------

  private localExternals(itemId: string): Map<string, ExternalValue> {
    const out = new Map<string, ExternalValue>();
    for (const issue of this.opts.items.issuesOf(itemId)) {
      const shared = externalOf(issue);
      if (shared) out.set(shared.field, shared.value);
    }
    return out;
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

  private async post(meshProject: string, tracker: TrackerId, action: OwnerAction): Promise<void> {
    await this.append(meshProject, [{ type: 'post', text: ownerPost(tracker, action) }], undefined);
  }

  private async append(meshProject: string, ops: MeshProjectAppend[], chat: string | undefined): Promise<void> {
    await this.opts.mesh.projectService().project('project.append', { project: meshProject, ops, ...(chat ? { chat } : {}) });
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
