import type { ClaudioEvent, HostReason, IssueRef, ProjectTrackerSettings, TrackerId, TrackerMappedStatus, WorkItem } from '@claudio/shared';
import { reasonOf } from '../hosts/classify.ts';
import type { HostCall, HostRepo } from '../hosts/code-host.ts';
import type { HostResult } from '../hosts/exec.ts';
import { WorkItemError } from '../work-item-validation.ts';
import type { WorkItemService } from '../work-items.ts';
import { trackerAdapter } from './adapters.ts';
import { TrackerError, type TrackerAccess } from './import.ts';
import { trackerHost } from './links.ts';
import { keyInScope, type TrackerAsk } from './mesh-sync.ts';
import type { ClosedIssue, TrackerAdapter } from './tracker.ts';

// Telling the tracker what happened to the work (docs/plans/code-hosts.md, phase 5, "Status
// sync"). It runs from Claudio's own events: the item moved to a column the project mapped, and
// the change request merged. Each event is one write per issue, never retried: the outcome is
// written on the issue's row (`synced`, or `failed` with its reason) and the person's "Sync again"
// is the only second attempt. Nothing here moves an item or merges anything: the merge click is
// the person's, and the pull request service's `merged()` is what moves the item and calls us.

/** What the pull request service tells the sync when the host merged a change request. */
export interface MergedNotice {
  itemId: string;
  /** The host the change request lives on; a closing word only works for that host's own issues */
  host: string;
  /**
   * What the host says the merged change request closed (matrix F10), read after the merge; null when
   * that could not be read. The body is written once, when the request is opened, so what it asked
   * for is not evidence of what the host did: an issue linked later is not in it, an issue unlinked
   * since still is.
   */
  closed: ClosedIssue[] | null;
  /** The change request's number, which a sync owner on another device reads back from the host */
  number?: number | null;
}

/** What the merge's sync found that the change request's own row should show. */
export interface MergedOutcome {
  /** Issues (`owner/repo#12`) the host closed that the item does not link */
  closedUnlinked: string[];
}

/** Whether the host closed an issue by itself when the request merged, as far as it could be told. */
type Closing = 'host' | 'none' | 'unknown';

const sameScope = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

export interface TrackerSyncDeps {
  items: WorkItemService;
  /** The project's directory and tracker; null for an id that names no project */
  project: (projectId: string) => { path: string; tracker: ProjectTrackerSettings | null } | null;
  /** Where every write passes: refuses a tracker that is turned off before the host is touched */
  access: (projectPath: string, tracker: TrackerId) => Promise<TrackerAccess>;
  /**
   * Where a shared project's tracker is written from (docs/mesh-trackers.md); null for a project that
   * is not shared, whose sync is today's. Absent where no project is shared.
   */
  shared?: (projectId: string) => SharedTrackerRoute | null;
}

/** How a shared project's tracker writes are routed from this device */
export interface SharedTrackerRoute {
  /** This device owns the sync of the project's tracker: it writes, as today */
  here: boolean;
  /** Hands what this device does not write to the sync owner, through the project's log */
  ask(itemId: string, ask: Omit<TrackerAsk, 'id' | 'atMs'>): Promise<void>;
  /**
   * As the owner, whether another member's act may spend a tracker call now (their budget and the
   * item's), recording who asked; `person` is null for this device's own person, who is not budgeted.
   */
  admit(itemId: string, person: string | null, what: string): boolean;
}

/** The readiness a project's host answered with when it could not be reached, in the reasons a screen words. */
const READINESS_REASON: Record<string, HostReason> = {
  'signed-out': 'tracker-signed-out',
  'not-installed': 'cli-missing',
  incompatible: 'cli-incompatible',
  'unsupported-host': 'unsupported-host',
  'tracker-disabled': 'tracker-disabled',
  // YouTrack's door says it in these words already
  'tracker-signed-out': 'tracker-signed-out',
  'cli-missing': 'cli-missing',
  'cli-incompatible': 'cli-incompatible',
};

interface Outcome {
  /** The state the tracker reported, when it was read */
  state?: string;
  syncState: 'none' | 'synced' | 'failed';
  reason: HostReason | null;
}

export class TrackerSyncService {
  /** `tracker:key` of the issues with a sync under way: a second one for the same issue is refused, not queued */
  private readonly running = new Set<string>();

  constructor(private readonly deps: TrackerSyncDeps) {}

  /** Everything on the feed goes through here: an item that moved to a mapped column is synced. */
  observe(event: ClaudioEvent): void {
    if (event.type !== 'workitem.moved' || event.status === event.previousStatus) return;
    const { status, itemId } = event;
    if (status !== 'in_progress' && status !== 'in_review') return;
    const item = this.deps.items.find(itemId);
    if (!item) return;
    // In a shared project only the sync owner writes; the move reaches it as an op and is synced there
    const route = this.deps.shared?.(item.projectId) ?? null;
    if (route && !route.here) return;
    // Another member's move spends the owner's account: it is budgeted, so flapping columns stops there
    if (route && !route.admit(item.id, event.actor.person ?? null, `move to ${status}`)) {
      this.refuse(item, 'rate-limited');
      return;
    }
    void this.syncItem(item, status, null).catch(() => {
      // runs inside someone else's event; a failure is on the issue's row
    });
  }

  /**
   * The host merged the item's change request: `done`. Resolves when every issue has been tried
   * once. An issue is closed by Claudio only when the host did not close it; an issue the host
   * closed that the item does not link comes back, for the change request's row to show.
   */
  async merged(notice: MergedNotice): Promise<MergedOutcome> {
    const outcome: MergedOutcome = { closedUnlinked: [] };
    try {
      const item = this.deps.items.find(notice.itemId);
      if (!item) return outcome;
      const tracker = this.deps.project(item.projectId)?.tracker;
      const route = this.deps.shared?.(item.projectId) ?? null;
      if (route && !route.here) {
        // The sync owner closes what the host did not, with today's rule, from what the host said here
        if (item.issues?.length) await route.ask(item.id, { column: 'done', merge: { host: notice.host, number: notice.number ?? null }, issue: null });
      } else {
        if (!tracker) return outcome;
        await this.syncItem(item, 'done', notice);
      }
      if (tracker && notice.closed && trackerHost(tracker.id) === notice.host && trackerAdapter(tracker.id)) {
        const linked = item.issues ?? [];
        outcome.closedUnlinked = notice.closed.filter((c) => !linked.some((i) => i.tracker === tracker.id && sameScope(i.scope, c.scope) && i.key === c.key)).map((c) => `${c.scope}#${c.key}`);
      }
    } catch {
      // the item went away, or nothing was configured: nothing to show
    }
    return outcome;
  }

  /**
   * `POST /work-items/:itemId/issues/:key/sync`: tries once more what the item's column asks of the
   * tracker. The person asked for it, so a closing word that might have worked is not waited for.
   */
  async syncAgain(itemId: string, tracker: TrackerId, scope: string | null, key: string): Promise<WorkItem> {
    const item = this.deps.items.find(itemId);
    if (!item) throw new WorkItemError('work item not found', 404);
    const issue = item.issues?.find((i) => i.tracker === tracker && i.scope === scope && i.key === key);
    if (!issue) throw new WorkItemError('the item is not linked to that issue', 404);
    const column = item.status;
    if (column !== 'in_progress' && column !== 'in_review' && column !== 'done') {
      throw new TrackerError(`nothing to sync while the item is in ${column}`, 409);
    }
    const route = this.deps.shared?.(item.projectId) ?? null;
    if (route && !route.here) {
      if (issue.scope === null) throw new TrackerError(`Claudio does not know which repository ${key} came from, so it does not write to it`, 409, 'issue-scope-unknown');
      // Another device syncs this shared project's tracker: it is asked, and its outcome comes back on the issue
      await route.ask(itemId, { column, merge: null, issue: { tracker, scope: issue.scope, key } });
      return item;
    }
    const r = this.resolve(item.projectId, tracker);
    if (!r) throw new TrackerError('this project does not use that tracker', 409);
    if (!r.tracker.statusMap[column]) throw new TrackerError(`the project does not map ${column} to a status of its tracker`, 409);
    if (!r.adapter) throw new TrackerError('that tracker is not available yet: its CLI has not been recorded', 409, 'not-recorded');
    if (!r.adapter.writes(column)) {
      throw new TrackerError(`${column} is not synced for this tracker`, 409);
    }
    if (this.running.has(lockOf(issue))) throw new TrackerError('a sync of this issue is already running', 409);
    if (issue.scope === null) throw new TrackerError(`Claudio does not know which repository ${key} came from, so it does not write to it`, 409, 'issue-scope-unknown');
    await this.syncIssue(item, issue, column, 'none');
    const after = this.deps.items.find(itemId);
    if (!after) throw new WorkItemError('work item not found', 404);
    return after;
  }

  /** Every issue of the project's tracker on the item reads `failed` with the reason, with no call made */
  private refuse(item: WorkItem, reason: HostReason): void {
    const tracker = this.deps.project(item.projectId)?.tracker;
    for (const issue of item.issues ?? []) {
      if (tracker && issue.tracker === tracker.id) this.deps.items.recordIssueSync(item.id, issue.tracker, issue.scope, issue.key, { syncState: 'failed', reason });
    }
  }

  /** One attempt per issue of the item that belongs to the project's tracker. */
  private async syncItem(item: WorkItem, column: TrackerMappedStatus, merge: MergedNotice | null): Promise<void> {
    if (!item.issues?.length) return;
    const tracker = this.deps.project(item.projectId)?.tracker;
    if (!tracker || !tracker.statusMap[column]) return;
    for (const issue of item.issues) {
      if (issue.tracker !== tracker.id) continue;
      await this.syncIssue(item, issue, column, closingOf(issue, merge));
    }
  }

  private resolve(projectId: string, id: TrackerId): { tracker: ProjectTrackerSettings; adapter: TrackerAdapter | null; path: string } | null {
    const project = this.deps.project(projectId);
    if (!project?.tracker || project.tracker.id !== id) return null;
    return { tracker: project.tracker, adapter: trackerAdapter(id), path: project.path };
  }

  private async syncIssue(item: WorkItem, issue: IssueRef, column: TrackerMappedStatus, closing: Closing): Promise<void> {
    const { tracker: id, key } = issue;
    const r = this.resolve(item.projectId, id);
    // A tracker with no adapter has nothing to write and nothing to say about it
    if (!r?.adapter) return;
    const name = r.tracker.statusMap[column] ?? null;
    if (name === null) return;
    // Nothing is written to an issue whose repository was never recorded: the project's scope now may
    // be another one, and a number alone would close the wrong issue
    if (issue.scope === null) {
      if (r.adapter.writes(column)) this.deps.items.recordIssueSync(item.id, id, null, key, { syncState: 'failed', reason: 'issue-scope-unknown' });
      return;
    }
    // A shared item's links are any member's to write, but the owner's credentials only go to the
    // scope it chose itself, as the adapter reaches it (a YouTrack key names its own project): a link
    // anywhere else is neither read nor written from here
    if (this.deps.shared?.(item.projectId) && (!sameScope(issue.scope, r.tracker.scope) || !keyInScope(id, r.tracker.scope, key))) {
      if (r.adapter.writes(column)) this.deps.items.recordIssueSync(item.id, id, issue.scope, key, { syncState: 'failed', reason: 'forbidden' });
      return;
    }
    const lock = lockOf(issue);
    if (this.running.has(lock)) return;
    this.running.add(lock);
    try {
      const outcome = await this.attempt(r.adapter, issue.scope, r.path, key, column, name, closing);
      if (outcome) this.deps.items.recordIssueSync(item.id, id, issue.scope, key, outcome);
    } finally {
      this.running.delete(lock);
    }
  }

  /**
   * One pass: read, write when the column asks for one and nothing else did it, read again. A read
   * is not a write, so only the single write is never repeated. Null when there was nothing to do.
   */
  private async attempt(
    adapter: TrackerAdapter,
    issueScope: string,
    projectPath: string,
    key: string,
    column: TrackerMappedStatus,
    name: string,
    closing: Closing,
  ): Promise<Outcome | null> {
    const to = { column, name };
    // GitHub and GitLab have one status: only `done` writes, and the others are no work at all
    if (!adapter.writes(column)) return null;
    const same = (status: string | undefined): boolean => status !== undefined && status.trim().toLowerCase() === name.trim().toLowerCase();
    let access: TrackerAccess;
    try {
      access = await this.deps.access(projectPath, adapter.id);
    } catch (err) {
      const code = err instanceof WorkItemError && 'reason' in err && typeof err.reason === 'string' ? err.reason : null;
      return { syncState: 'failed', reason: (code && READINESS_REASON[code]) || 'unreachable' };
    }
    if (access.host !== adapter.host) return { syncState: 'failed', reason: 'unsupported-host' };
    const scope = scopeOf(issueScope, access.hostname);
    const before = await this.read(adapter, access, scope, key);
    if ('reason' in before) return { syncState: 'failed', reason: before.reason };
    // A tracker with statuses of its own (YouTrack) is told the mapped name, and confirmed by it
    if (adapter.namedStatuses) {
      if (same(before.status)) return { state: before.status, syncState: 'synced', reason: null };
      const call = adapter.setStatus(scope, key, to);
      if (call === null) return null;
      const written = await access.run(call);
      if (written.exitCode !== 0) {
        const reason = failureOf(written, call);
        // The issue was just read, so a refused write is the status name: YouTrack answers an unknown
        // State with exit 2 or 4 depending on its message (recorded)
        return { state: before.status ?? before.state, syncState: 'failed', reason: reason === 'auth-failed' || reason === 'timeout' || reason === 'forbidden' ? reason : 'transition-unknown' };
      }
      const after = await this.read(adapter, access, scope, key);
      if ('reason' in after) return { state: before.status ?? before.state, syncState: 'failed', reason: 'write-unconfirmed' };
      if (!same(after.status)) return { state: after.status ?? after.state, syncState: 'failed', reason: 'write-unconfirmed' };
      return { state: after.status, syncState: 'synced', reason: null };
    }
    if (column === 'done') {
      if (before.state === 'closed') return { state: before.state, syncState: 'synced', reason: null };
      // The host said it closed it and the read still shows it open: it may be a moment behind. The
      // state is shown, and a click can close it
      if (closing === 'host') return { state: before.state, syncState: 'none', reason: null };
      // Whether the host closed it could not be read, so whether a write is needed is not known: it
      // is the person's click, not a guess
      if (closing === 'unknown') return { state: before.state, syncState: 'failed', reason: 'closing-unchecked' };
    }
    const call = adapter.setStatus(scope, key, to);
    if (call === null) return null;
    const written = await access.run(call);
    if (written.exitCode !== 0) return { state: before.state, syncState: 'failed', reason: failureOf(written, call) };
    const after = await this.read(adapter, access, scope, key);
    if ('reason' in after) return { state: before.state, syncState: 'failed', reason: 'write-unconfirmed' };
    if (column === 'done' && after.state !== 'closed') return { state: after.state, syncState: 'failed', reason: 'write-unconfirmed' };
    return { state: after.state, syncState: 'synced', reason: null };
  }

  private async read(adapter: TrackerAdapter, access: TrackerAccess, scope: HostRepo, key: string): Promise<{ state: string; status?: string } | { reason: HostReason }> {
    try {
      const call = adapter.get(scope, key);
      const result = await access.run(call);
      if (result.exitCode !== 0) return { reason: failureOf(result, call) };
      const issue = adapter.parseGet(result.stdout);
      return issue.status ? { state: issue.state, status: issue.status } : { state: issue.state };
    } catch (err) {
      const reason = err instanceof Error && err.name === 'IssueIsPullRequest' ? 'issue-is-pull-request' : 'unexpected-output';
      return { reason };
    }
  }
}

/** Why a call failed, in the host's reasons; a CLI that only said "1" is `unreachable`. */
function failureOf(result: HostResult, call: HostCall): HostReason {
  return reasonOf(result, call.cli) ?? 'unreachable';
}

const lockOf = (issue: Pick<IssueRef, 'tracker' | 'scope' | 'key'>): string => `${issue.tracker}:${issue.scope?.toLowerCase() ?? ''}:${issue.key}`;

/** What the host did about an issue when the request merged; a closing word only works for the host's own issues. */
function closingOf(issue: IssueRef, merge: MergedNotice | null): Closing {
  if (!merge || trackerHost(issue.tracker) !== merge.host) return 'none';
  if (merge.closed === null) return 'unknown';
  return merge.closed.some((c) => sameScope(c.scope, issue.scope) && c.key === issue.key) ? 'host' : 'none';
}

function scopeOf(path: string, hostname: string): HostRepo {
  const at = path.lastIndexOf('/');
  return { host: hostname, path, owner: at === -1 ? '' : path.slice(0, at), name: path.slice(at + 1) };
}
