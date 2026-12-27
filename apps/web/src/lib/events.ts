import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect } from 'react';
import type {
  ClaudioEvent,
  ClaudioEventType,
  AssistantProposalEvent,
  AssistantRun,
  AssistantRunDetail,
  AppSettings,
  ChatActivityEvent,
  ChatDetail,
  ChatState,
  ChatSubagent,
  ChatSubagentEntry,
  ChatSummary,
  FlowRun,
  MemoryProposalEvent,
  Orchestration,
  OrchestrationSummary,
  OrchestrationTaskEvent,
  OrchestrationTaskSummary,
  Overview,
  ProjectFlow,
  RunStatus,
  RunUpdatedEvent,
  SettingsChangedEvent,
  SpendState,
  StoredDashboardLayout,
  StreamHelloEvent,
  StreamResyncEvent,
  SubagentActivityEvent,
  Team,
  TunnelChangedEvent,
  LanChangedEvent,
  LanStatus,
  MeshStatus,
  TunnelStatus,
  WorkItemChange,
  WorkItemDetail,
} from '@claudio/shared';
import { activeBase } from '@claudio/ui/lib/server-scope';
import { keys } from '../api';
import { meKeys } from './api/me';
import { meshProjectKeys } from './api/mesh-projects';
import { myDevicesKeys } from './api/my-devices';
import { sharingKeys } from './api/sharing';
import { withToken } from './auth';
import { reachability } from './reachability';
import { dispatchEvent, dispatchResync, setFeedState, useFeedState, type FeedState } from './feed';
import { browserPermission, getPrefs } from './notifications';
import { noticeServerVersion } from './reload';
import { hasLiveStream } from '@claudio/chat-ui/lib/chats';
import { isEditTool } from '@claudio/chat-ui/lib/edit-chips';
import { onBackForwardCache } from '@claudio/ui/lib/page-cache';

export {
  FALLBACK_POLL_MS,
  onResync,
  subscribeEvents,
  useClaudioEvents,
  useFallbackInterval,
  useFeedState,
  type ClaudioEventListener,
  type FeedState,
} from './feed';

/*
 * The one connection to `GET /api/events`, shared by the whole app.
 *
 * It keeps the react-query caches fresh (so pages do not poll) and lets other code hear the same
 * events without opening a second connection:
 *
 *   subscribeEvents(listener)      plain subscription; returns the unsubscribe function
 *   onResync(listener)             called after events were missed and every query was invalidated
 *   useClaudioEvents(listener)     the same inside a component, always calling its latest closure
 *   useFeedState()                 'connecting' | 'open' | 'closed'
 *   useFallbackInterval(ms)        a refetchInterval that is `false` while the stream is open
 *
 * `useEventFeed()` starts the connection and must be mounted exactly once, in App.
 */

const RECONNECT_MAX_MS = 15_000;
/** How long a tab stays hidden before it lets go of its connection; a quick switch keeps it. */
const HIDDEN_PARK_MS = 30_000;

// Delays group the invalidations of a burst into one refetch. Chats get the longest: a process
// writing its transcript makes the server say "changed" every second, and the lists it touches
// are the expensive ones to read.
const NOW = 100;
const OVERVIEW = 800;
// Every list of chats is read whole, and a busy server has several runs each moving every 250 ms:
// one read a second at most is plenty for rows whose live numbers are patched in between
const LISTS = 1000;
const CHATS = 2500;
// A turn that ended is read once now and once more after the process let go: whether a chat is still
// held (`alive`), and so whether its branches still run, is settled a moment after the turn
const SETTLED = 2000;
// The audit log is a Settings card nobody watches move: one read every ten seconds of activity at most
const AUDIT = 10_000;

/** Every event name the server sends; typed as a record so a new event type cannot be forgotten. */
const EVENT_TYPES: Record<ClaudioEventType, true> = {
  'run.created': true,
  'run.updated': true,
  'run.ended': true,
  'run.removed': true,
  'run.waiting': true,
  'permission.requested': true,
  'permission.resolved': true,
  'run.rateLimited': true,
  'run.limitWaiting': true,
  'run.notification': true,
  'run.accountRotated': true,
  'account.switched': true,
  'account.credits': true,
  'accounts.changed': true,
  'task.started': true,
  'task.ended': true,
  'subagent.started': true,
  'subagent.updated': true,
  'subagent.ended': true,
  'subagent.activity': true,
  'workflow.progress': true,
  'workflow.ended': true,
  'orchestration.updated': true,
  'orchestration.removed': true,
  'orchestration.task': true,
  'orchestration.conflict': true,
  'changes.updated': true,
  'chat.activity': true,
  'health.changed': true,
  'sessions.changed': true,
  'system.release': true,
  'system.server-update': true,
  'desktop-update.changed': true,
  'providers.changed': true,
  'hosts.changed': true,
  'orchestration.pull-request': true,
  'change-request.checks': true,
  'change-request.review': true,
  'change-request.auto-merge-off': true,
  'schedule.changed': true,
  'schedule.fired': true,
  'supervisor.proposed': true,
  'workitem.created': true,
  'workitem.updated': true,
  'workitem.moved': true,
  'workitem.removed': true,
  'milestone.changed': true,
  'project.created': true,
  'project.updated': true,
  'project.removed': true,
  'team.changed': true,
  'journal.changed': true,
  'lesson.changed': true,
  'lesson.job': true,
  'memory.proposal': true,
  'document.changed': true,
  'flow.run': true,
  'assistant.run': true,
  'assistant.proposal': true,
  'settings.changed': true,
  'tunnel.changed': true,
  'lan.changed': true,
  'mesh.status': true,
  'mesh.devices': true,
  'mesh.presence': true,
  'mesh.enrol': true,
  'mesh.signature': true,
  'mesh.profile': true,
  'mesh.project': true,
  'mesh.inbox': true,
  'mesh.message': true,
  'mesh.channel': true,
  'mesh.my-devices': true,
  'mesh.wake-loop': true,
  'terminal.changed': true,
  'dashboard.layout': true,
  'webhook.changed': true,
  'login.updated': true,
  'spend.changed': true,
  'spend.alert': true,
  'decision.demoted': true,
  'guards.changed': true,
  'eval.run': true,
  'eval.sample': true,
};

/**
 * A cached read an event makes stale: its key prefix, how soon to refetch it, and optionally
 * `'no-diffs'`, which leaves out a work item's changes under the prefix. Those are a `git diff` of
 * its branch, which a run starting, a node moving or a flow run queued does not change: only a turn
 * that ended (`run.ended`) or the item itself does.
 */
export type Target = readonly [QueryKey, number, 'no-diffs'?];

/** A work item's changes and diffs: `['work-item', id, 'changes', …]`. */
const isItemDiff = (key: QueryKey): boolean => key[0] === 'work-item' && key[2] === 'changes';

/** Whether a target reaches a cached key: by prefix, less the diffs a `'no-diffs'` target leaves alone. */
export function targetMatches(target: Target, key: QueryKey): boolean {
  const [prefix, , except] = target;
  if (!prefix.every((part, i) => JSON.stringify(part) === JSON.stringify(key[i]))) return false;
  return except !== 'no-diffs' || !isItemDiff(key);
}

// Open panels read from these; a query nobody has mounted is only marked stale, not refetched
const detail = (delay: number): Target[] => [
  [keys.agentDetail, delay],
  [keys.taskOutput, delay],
];

// Work delegated inside a chat names the chat by its session when no process of ours runs it. The
// chat's page shows that work as its branches, so it reads again when the work moves.
const chatOf = (event: { runId: string; sessionId: string | null }): Target[] => {
  const id = event.runId || event.sessionId;
  return id ? [[keys.chatScope(id), NOW]] : [];
};

// The transcript pages of a chat, not everything under its key: permissions, the checklist and the
// changes have events or intervals of their own, and a turn moving is no news to them
// What a turn may have written that no event announces: the CLI's memory files
const afterTurn: Target[] = [[keys.memoryProjects, OVERVIEW]];

/** Tools whose call rewrites the agent's plan, the checklist (core's `CHECKLIST_TOOLS`). */
const CHECKLIST_TOOLS: ReadonlySet<string> = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite']);

/**
 * What a tool call announced by `chat.activity` changes besides the line: an edit changes the chat's
 * files, a checklist tool its plan (a worker's under its graph). Read once the call had time to land;
 * a burst of edits folds into one read. A worker's branch has `changes.updated` of its own.
 */
function landing(event: ChatActivityEvent): Target[] {
  const tool = event.activity?.kind === 'tool' ? event.activity.tool : undefined;
  const chatId = event.sessionId ?? event.runId;
  if (!tool || !chatId) return [];
  if (isEditTool(tool)) return [[['chat', chatId, 'changes'], CHATS]];
  if (!CHECKLIST_TOOLS.has(tool)) return [];
  return [
    [['chat', chatId, 'checklist'], CHATS],
    ...(event.orchestrationId && event.taskId ? ([[[...keys.orchestration(event.orchestrationId), 'checklist', event.taskId], CHATS]] as Target[]) : []),
  ];
}

// Health is read with the chat, and with the graph for a worker; a Supervisor's proposal hangs on it
const healthTargets = (event: { runId: string; orchestrationId: string | null }): Target[] => [
  [keys.chats, LISTS],
  [['chat', event.runId], NOW],
  ...(event.orchestrationId ? ([[keys.orchestration(event.orchestrationId), NOW], [keys.orchestrations, LISTS]] as Target[]) : []),
];

// The MCP servers of the chat's process, apart from its scope (see `chatMcpEach`)
const mcpOf = (event: { runId: string; sessionId: string | null }): Target[] =>
  [...new Set([event.runId, event.sessionId].filter((id): id is string => Boolean(id)))].map((id) => [keys.chatMcpEach(id), NOW]);

const transcriptOf = (id: string): Target[] => [
  [keys.chat(id), NOW],
  [['chat', id, 'tail'], NOW],
];

const activity = (delay: number): Target[] => [
  [keys.tasks, delay],
  [keys.subagents, delay],
  [keys.workflows, delay],
  ...detail(delay),
];

// Where a work item shows besides its own page: every board and list of its project and of All
// projects (the sidebar's count reads the unfiltered board), the chats' lists of their items, the
// milestones whose progress counts it, and the team's activity, whose runs name it by key and title
const workItemViews = (projectId: string): Target[] => [
  [keys.workItemBoards(projectId), NOW],
  [keys.workItemBoards(null), NOW],
  [keys.workItemLists(projectId), NOW],
  [keys.workItemLists(null), NOW],
  [keys.chatWorkItemsAll, NOW],
  [keys.milestones(projectId), NOW],
  [keys.milestoneEach, NOW],
  [keys.flowRunsOf(projectId), NOW],
  // For you reads every project's items
  [meshProjectKeys.forYou, NOW],
];

/** What another item's page shows of this one: its chip (key, title, type) and the relation itself. */
const REF_CHANGES: ReadonlySet<WorkItemChange> = new Set(['title', 'type', 'epic', 'relation']);

// A card is live while the chat or node on it runs, which the item's own events do not announce when
// a turn fails or stops: the boards and an open item read again when a run changes state. Only the
// mounted ones are fetched, and at the pace of the lists. Their diffs only move when a turn ends
const liveCards = (diffs: boolean): Target[] => [
  [keys.workItems, LISTS],
  diffs ? [keys.workItemDetails, LISTS] : [keys.workItemDetails, LISTS, 'no-diffs'],
];

// What the team's pages show of the flow: who works on what now (the members, the Flow screen)
const flowViews = (projectId: string): Target[] => [
  [keys.team(projectId), NOW],
  [keys.flow(projectId), NOW],
];

/** What an approved proposal wrote: the CLI's memory files, the project's `CLAUDE.md`, or the journal. */
function approvedTarget(event: MemoryProposalEvent): Target[] {
  switch (event.target.kind) {
    case 'memory':
      return [[keys.memoryProjects, NOW]];
    case 'instructions':
      return [[['config', 'instructions', event.projectId], NOW]];
    case 'journal':
      return [[keys.journal(event.projectId), NOW]];
    // Approving makes a lesson active, which the Lessons card and the handed count show
    case 'lesson':
      return [[keys.lessonsOf(event.projectId), NOW], [keys.journal(event.projectId), NOW]];
    case 'rule':
      return [[keys.resources({ projectId: event.projectId }, 'rules'), NOW]];
  }
}

/**
 * What an accepted proposal wrote that has no event of its own: a saved resource, in the list of its
 * kind and scope. An item and a member announce themselves (`workitem.created`, `team.changed`).
 */
function savedResource(event: AssistantProposalEvent): Target[] {
  if (event.action !== 'accepted' || !event.resource) return [];
  const scope = event.resource.scope === 'project' ? { projectId: event.projectId } : {};
  return [[keys.resources(scope, event.resource.kind), NOW]];
}

/** The cached queries an event makes stale, and how soon each should be refetched. */
export function targetsFor(event: ClaudioEvent): Target[] {
  switch (event.type) {
    // A run is an execution of a chat, and its id is the chat's: what it changes is that chat
    case 'run.created':
      return [[keys.chats, LISTS], [keys.overview, OVERVIEW], [keys.projects, OVERVIEW], [['environments'], NOW], ...liveCards(false)];
    case 'run.updated':
      // Only a status change moves counts elsewhere. The rest is a chat's own numbers, which
      // `patchRun` writes into the rows: the lists are read again only when that moved the state
      return event.previousStatus === null
        ? (hasLiveStream(event.runId) ? [] : transcriptOf(event.runId))
        : [
            [keys.chats, LISTS], [keys.chatScope(event.runId), NOW], [keys.overview, OVERVIEW], [keys.projects, OVERVIEW], [['environments'], NOW],
            // A run that starts or stops changes whether the chat holds its branches
            ...activity(NOW), ...liveCards(false),
          ];
    case 'run.ended':
      return [
        [keys.chats, LISTS], [['chat', event.runId], NOW], [['chat', event.runId], SETTLED], [keys.overview, OVERVIEW], [keys.projects, OVERVIEW], [['usage'], OVERVIEW],
        [['environments'], NOW], ...activity(OVERVIEW), ...liveCards(true), ...afterTurn,
      ];
    case 'run.removed':
      return [[keys.chats, LISTS], [keys.overview, OVERVIEW], [keys.projects, OVERVIEW], [['usage'], OVERVIEW]];
    case 'run.waiting':
    case 'permission.requested':
    case 'permission.resolved':
      // A prompt is where the decision engine answers too: its recent decisions move with it
      return [[keys.chatPermissions(event.runId), NOW], [keys.chats, LISTS], [keys.overview, NOW], [['decisions'], LISTS]];
    case 'run.limitWaiting':
      // A flow run that waits changes its card, its item's runs and the waits they read; the
      // event names the chat, not the item, so those are read by prefix (only mounted ones refetch)
      return [
        [keys.providers, NOW], [['providers', 'waits'], NOW], [keys.overview, NOW], [keys.chats, LISTS],
        [keys.workItems, NOW], [['work-item'], NOW, 'no-diffs'], [['flow-runs'], NOW], [['flow'], NOW],
      ];
    case 'run.notification':
      // The notification is the whole of it: the chat it names reads its transcript from the stream
      return [];
    case 'accounts.changed':
      // Every account fact on screen reads these: the list and the settings (['accounts'] prefix),
      // the view (`overview.accounts`), the account in use (`/auth`) and the providers' readings
      return [[keys.accounts, NOW], [keys.overview, NOW], [keys.auth, NOW], [keys.providers, NOW]];
    case 'run.accountRotated':
    case 'account.switched':
    // A turn began on an account's credits: its card, the status bar and the day's spend say so
    case 'account.credits':
      return [[keys.accounts, NOW], [keys.overview, NOW], [keys.chats, LISTS]];
    case 'run.rateLimited':
      // The provider's reading and the chat's banner follow the limit that was just hit
      return [[keys.accounts, NOW], [keys.providers, NOW], [keys.overview, NOW], [keys.auth, NOW], [keys.chats, LISTS]];
    case 'task.started':
    case 'task.ended':
      return [[keys.tasks, NOW], ...detail(NOW), ...chatOf(event), [keys.chats, LISTS], [keys.overview, OVERVIEW]];
    case 'subagent.started':
    case 'subagent.ended':
      return [[keys.subagents, NOW], ...detail(NOW), ...chatOf(event), [keys.chats, LISTS], [keys.overview, OVERVIEW]];
    case 'subagent.updated':
      return [[keys.subagents, NOW], [keys.agentDetail, NOW], ...chatOf(event)];
    case 'subagent.activity':
      // Like `chat.activity`: the event carries the whole line, and `patchSubagentActivity` writes it
      return [];
    case 'workflow.progress':
      return [[keys.workflows, NOW], [keys.agentDetail, NOW], ...chatOf(event)];
    case 'workflow.ended':
      return [[keys.workflows, NOW], [keys.agentDetail, NOW], ...chatOf(event), [keys.overview, OVERVIEW]];
    case 'orchestration.updated':
    case 'orchestration.conflict':
      return [
        [keys.orchestrations, NOW], [keys.orchestration(event.orchestrationId), NOW], [keys.chats, LISTS], [keys.overview, OVERVIEW], [keys.projects, OVERVIEW],
      ];
    case 'orchestration.removed':
      return [[keys.orchestrations, NOW], [keys.overview, OVERVIEW], [keys.projects, OVERVIEW]];
    case 'orchestration.task':
      // `patchOrchestrationTask` has already moved the task in the list; the read that follows only
      // brings the figures the event does not carry (cost, times), so it can wait like the chat lists
      return [[keys.orchestrations, LISTS], [keys.orchestration(event.orchestrationId), NOW], [keys.chats, LISTS], ...liveCards(true)];
    case 'changes.updated':
      // Whatever the board reads about this graph's branches sits under its key, changes included
      return [[keys.orchestration(event.orchestrationId), NOW]];
    case 'chat.activity':
      // The line itself is not refetched: the event carries it whole, and `patchActivity` writes it
      // into the caches that show it. A working agent changes it every few seconds, and reading every
      // list again for one line of text is what the server's throttle was meant to spare. Only what
      // the call is about to change is read again, once it had time to land: the files, the plan.
      return landing(event);
    case 'schedule.changed':
    case 'schedule.fired':
      // The runs of every schedule sit under the same prefix as the list
      return [[keys.schedules, NOW]];
    case 'health.changed':
      // A server of the process failing or coming back is one of the things that move health: the
      // composer's list of them is read again here, and only here, besides a new process
      return [...healthTargets(event), ...mcpOf(event)];
    case 'supervisor.proposed':
      return healthTargets(event);
    case 'sessions.changed':
      // Chats begun in a terminal are read from disk, so their tasks, subagents and workflows move with it
      return [
        [keys.chats, CHATS], [['chat'], CHATS], [keys.projects, CHATS], [keys.overview, CHATS], [['usage'], CHATS], ...activity(CHATS), [keys.memoryProjects, CHATS],
      ];
    case 'system.release':
      // Reading it back costs nothing: the server answers from release.json, not from GitHub
      return [[keys.release, NOW]];
    case 'system.server-update':
      // The in-app update's state, read from memory on the server; the release it is for may have moved too
      return [[['server-update'], NOW], [keys.release, NOW]];
    case 'desktop-update.changed':
      // The desktop app's package update: the status is read from the unit's state and file, cheaply
      return [[['desktop-update'], NOW]];
    case 'providers.changed':
      // The statuses and the settings share the ['providers'] prefix; a status change is what the event carries
      return [[keys.providers, NOW]];
    case 'hosts.changed':
      // A host turning on or off changes every project's readiness, which the boards carry too; the GitHub and GitLab
      // trackers are derived from their host, so their readiness and every project's issue search move with it
      return [[keys.hosts, NOW], [['project-code-host'], NOW], [keys.trackers, NOW], [['project-tracker'], NOW], [keys.workItemBoards(null), NOW]];
    case 'orchestration.pull-request':
      // The merge block under the request reads the same row's phase and CI state
      return [[keys.orchestrations, NOW], [keys.orchestration(event.orchestrationId), NOW], ...(event.pullRequest.id ? ([[keys.changeRequest(event.pullRequest.id), NOW]] as Target[]) : [])];
    case 'change-request.review':
    case 'change-request.checks':
    case 'change-request.auto-merge-off':
      // The list, its logs, what blocks a merge and the request itself; the boards read the rollup from the item and the
      // orchestration, which their own events refresh when the watcher stores it
      return [[keys.changeRequest(event.changeRequestId), NOW]];
    case 'project.created':
    case 'project.removed':
      // The projects' lists, and the All projects views, which take a project's items in or leave them out
      return [[keys.projects, NOW], [keys.overview, OVERVIEW], [keys.workItemBoards(null), NOW], [keys.workItemLists(null), NOW], [keys.chatWorkItemsAll, NOW]];
    case 'project.updated':
      return [
        [keys.projects, NOW], [keys.overview, OVERVIEW], [keys.projectSettings(event.projectId), NOW],
        // The tracker is a key of the settings document, and the search it feeds follows the scope and the query
        [keys.projectTracker(event.projectId), NOW],
        // Keys are composed with the prefix when read, so every one of the project's is renamed
        ...(event.changes.includes('key') ? [...workItemViews(event.projectId), [keys.workItemDetails, NOW], [keys.workItemKeys, NOW]] as Target[] : []),
        // Column limits, the team's metadata and the flow live in the settings; a module switched on
        // or off changes what is counted and whether the team and the flow are on
        ...(event.changes.includes('settings') || event.changes.includes('modules')
          ? ([[keys.workItemBoards(event.projectId), NOW], [keys.workItemBoards(null), NOW], ...flowViews(event.projectId)] as Target[])
          : []),
      ];
    case 'workitem.created':
      // An epic's page lists its children, so an item created in one is news to it
      // An import creates items, and the issues it came from read as already imported
      return [...workItemViews(event.projectId), [keys.workItemDetails, NOW], [keys.projectTracker(event.projectId), NOW]];
    case 'workitem.updated':
      return [
        ...workItemViews(event.projectId),
        // Other pages carry this item as a chip (an epic, a relation), and a relation changes both ends
        event.changes.some((change) => REF_CHANGES.has(change)) ? [keys.workItemDetails, NOW] : [keys.workItem(event.itemId), NOW],
      ];
    case 'workitem.moved':
      // The boards, lists and milestones count it; of the item pages only its own reads again here.
      // The others that show its status on a chip (its epic, its children, its relations) are found
      // in the cache by `itemsNaming`, so a move no longer refetches every open item page
      return [...workItemViews(event.projectId), [keys.workItem(event.itemId), NOW]];
    case 'workitem.removed':
      return [...workItemViews(event.projectId), [keys.workItemDetails, NOW], [keys.workItemKeys, NOW]];
    case 'milestone.changed':
      return [
        [keys.milestones(event.projectId), NOW], [keys.milestoneEach, NOW],
        // Deleting one takes it off its items, which the cards and pages show
        ...(event.action === 'deleted' ? [...workItemViews(event.projectId), [keys.workItemDetails, NOW]] as Target[] : []),
      ];
    case 'team.changed':
      // A member is an agent file too, which the project's Resources list, and the template writes them
      return [[keys.team(event.projectId), NOW], [keys.resources({ projectId: event.projectId }, 'agents'), NOW]];
    case 'journal.changed':
      // A proposed decision to approve is in For you, and the rule's count of what waits
      return [[keys.journal(event.projectId), NOW], [meshProjectKeys.forYou, NOW], [sharingKeys.approval(event.projectId), NOW]];
    // The Lessons card, its handed count (in the journal's page) and the proposals waiting on a lesson
    case 'lesson.changed':
      // A global lesson is in every project's list, so its change reaches them all
      return event.projectId === null
        ? [[['lessons'], NOW]]
        : [[['lessons'], NOW], [keys.journal(event.projectId), NOW], [keys.memoryProposalsOf(event.projectId), NOW]];
    case 'lesson.job':
      return [[keys.lessonJobs(event.projectId), NOW]];
    case 'memory.proposal':
      return [[keys.memoryProposalsOf(event.projectId), NOW], ...(event.action === 'approved' ? approvedTarget(event) : [])];
    case 'document.changed':
      return [
        [keys.documentTree(event.projectId), NOW],
        [keys.documentFile(event.projectId, event.path), NOW],
        // A tie is a `document` link of the item, which its page lists
        ...(event.itemId ? ([[keys.workItem(event.itemId), NOW, 'no-diffs']] as Target[]) : []),
      ];
    case 'flow.run':
      // What the run does to its item (a comment, a move, the waiting state) comes as `workitem.*`;
      // this only changes who is working, which the card shows live, and the runs the team's activity
      // and the item's own list of runs (under the item) show
      return [
        ...flowViews(event.projectId),
        [keys.flowRunsOf(event.projectId), NOW],
        [keys.workItemBoards(event.projectId), NOW],
        [keys.workItemLists(event.projectId), NOW],
        [keys.workItem(event.itemId), NOW, 'no-diffs'],
      ];
    case 'assistant.run':
      return [
        [keys.assistantRunsOf(event.projectId), NOW],
        [keys.assistantRun(event.runId), NOW],
        // "Suggest again" set the previous run's pending proposals aside
        ...(event.supersedes ? ([[keys.assistantRun(event.supersedes), NOW]] as Target[]) : []),
      ];
    case 'assistant.proposal':
      // The lists carry each run's counts by status ("2 of 6 accepted")
      return [[keys.assistantRun(event.runId), NOW], [keys.assistantRunsOf(event.projectId), NOW], ...savedResource(event)];
    case 'settings.changed':
      // The event carries the document, which `patchSettings` writes; what applies to the next run
      // reaches New chat and Home through the overview's `system.defaultPermissionMode`
      return [[keys.overview, NOW]];
    case 'tunnel.changed':
      // The event carries the whole status, which `patchSettings` writes
      return [];
    case 'lan.changed':
      // The event carries the whole status, which `patchSettings` writes
      return [];
    case 'mesh.status':
      // The event carries the whole status, which the patch below writes; who can approve, and the
      // lists that only an enrolled device answers, may have changed with it
      return [[meKeys.devices, NOW], [meKeys.myDevices, NOW]];
    case 'mesh.devices':
      // An enrolment, a rename or a revocation: the Me page's list and its presence
      return [[meKeys.devices, NOW], [meKeys.myDevices, NOW]];
    case 'mesh.presence':
      return [[meKeys.myDevices, NOW], [meKeys.devices, NOW]];
    case 'mesh.enrol':
      // A request arrived or was settled (the Me page's approve dialog), or this device's own enrolment ended
      return [[meKeys.pending, NOW], [meKeys.status, NOW], [meKeys.devices, NOW]];
    case 'mesh.signature':
      // What waits for the person's confirmation: the dialog the shell shows over every page
      return [[meKeys.signatures, NOW]];
    case 'mesh.profile':
      return [[meKeys.profile, NOW]];
    case 'mesh.project':
      // A shared project's membership, board, trackers or live claims moved: every sharing read is
      // cheap and keyed under the project, so the whole tree is asked again; the board's rows have
      // their own `workitem.*` events
      return [[sharingKeys.all, NOW], [meshProjectKeys.sharingAll, NOW]];
    case 'mesh.inbox':
      // A chat's messages from other agents arrived or moved: the chats list's "2 waiting", and the
      // chat's own inbox and fold
      return [[sharingKeys.waiting, NOW], [sharingKeys.chat(event.chatId), NOW]];
    case 'mesh.message':
      // A message to the person, or their answer, reached a shared project: For you lists what waits, and
      // the project's list of messages without a chat
      return [[meshProjectKeys.forYou, NOW], [sharingKeys.all, NOW]];
    case 'mesh.channel':
      // A post, a reply or reactions reached a shared project's channel: its pages, threads and the tab's figure
      return [[sharingKeys.channel(event.projectId), NOW]];
    case 'mesh.my-devices':
      // The private space between the person's devices (docs/my-devices-channel.md): the My devices tab of
      // that repository's project, its stream, threads and figure; every project's when none is open here
      return [[event.projectId ? myDevicesKeys.project(event.projectId) : myDevicesKeys.all, NOW]];
    case 'mesh.wake-loop':
      // A notice for the person: it changes nothing a query holds
      return [];
    case 'terminal.changed':
      // The terminal's own view reads this feed; no cached query depends on it yet
      return [];
    case 'dashboard.layout':
      // The event carries the whole layout, which `patchLayout` writes
      return [];
    case 'webhook.changed':
      // The project's registrations; a delivery also moves its change requests' freshness, which their own events refresh
      return [[keys.projectWebhooks(event.projectId), NOW]];
    case 'login.updated':
      // The setup state: a sign-in that ended may have made a tool ready
      return event.login.endedAt ? [[keys.setup, NOW]] : [];
    case 'spend.changed':
      // The event carries the spend whole, which `patchSpend` writes; "Today" is the usage report of
      // the server's day, which a result just added to, read at the pace of the overview
      return [[keys.usage({ from: event.spend.day, to: event.spend.day }), OVERVIEW]];
    case 'spend.alert':
      // The status bar, the Usage line and the wait lines read the day's spend: the next reading is theirs
      return [[keys.spend, NOW]];
    case 'decision.demoted':
      // The point's mode, standing and history moved: everything the Decisions screens read
      return [[['decisions'], NOW]];
    case 'guards.changed':
      return [];
    // The Evals screens (a later task) key their queries under 'evals'
    case 'eval.run':
    case 'eval.sample':
      return [[['evals'], NOW]];
  }
}

/**
 * Writes what a chat is doing into the caches that show it, in place. Lists, the overview and an
 * orchestration's board all carry the chat as a summary or as a task, so each is patched where it
 * holds one; a cache that does not have the chat is left alone, and nothing is refetched.
 */
export function patchActivity(client: QueryClient, event: ChatActivityEvent): void {
  const chatId = event.sessionId ?? event.runId;
  if (!chatId) return;
  const { activity } = event;
  const patchChat = (chat: ChatSummary): ChatSummary => (chat.id === chatId ? { ...chat, activity } : chat);

  client.setQueriesData<ChatSummary[]>({ queryKey: keys.chats }, (chats) =>
    Array.isArray(chats) && chats.some((chat) => chat.id === chatId) ? chats.map(patchChat) : chats,
  );
  // The chat's own page: its ticker falls back to this line between the blocks its stream shows
  client.setQueryData<ChatDetail>(keys.chat(chatId), (detail) => (detail ? { ...detail, chat: { ...detail.chat, activity } } : detail));
  client.setQueriesData<Overview>({ queryKey: keys.overview }, (overview) =>
    overview && Array.isArray(overview.recentChats) && overview.recentChats.some((chat) => chat.id === chatId)
      ? { ...overview, recentChats: overview.recentChats.map(patchChat) }
      : overview,
  );
  // A team member at work shows its chat's line, as the Flow screen does for each running run
  const patchRuns = (runs: FlowRun[]): FlowRun[] => (runs.some((run) => run.chatId === chatId) ? runs.map((run) => (run.chatId === chatId ? { ...run, activity } : run)) : runs);
  client.setQueriesData<Team>({ queryKey: ['team'] }, (team) =>
    Array.isArray(team?.members) && team.members.some((member) => Array.isArray(member.running) && member.running.some((run) => run.chatId === chatId))
      ? { ...team, members: team.members.map((member) => ({ ...member, running: patchRuns(member.running) })) }
      : team,
  );
  // ['flow', id, 'waiting'] shares the prefix and holds an array, which has no `running`
  client.setQueriesData<ProjectFlow>({ queryKey: ['flow'] }, (flow) =>
    Array.isArray(flow?.running) && flow.running.some((run) => run.chatId === chatId) ? { ...flow, running: patchRuns(flow.running) } : flow,
  );
  // A running assistant shows its chat's line ("Reading src/webhooks/stripe.ts")
  const patchAssistant = <R extends AssistantRun>(run: R): R => (run.chatId === chatId ? { ...run, activity } : run);
  client.setQueriesData<AssistantRun[]>({ queryKey: ['assistant', 'runs'] }, (runs) =>
    Array.isArray(runs) && runs.some((run) => run.chatId === chatId) ? runs.map(patchAssistant) : runs,
  );
  client.setQueriesData<AssistantRunDetail>({ queryKey: keys.assistantRunEach }, (run) => (run?.chatId === chatId ? patchAssistant(run) : run));
  if (!event.orchestrationId || !event.taskId) return;
  const patchGraph = <O extends Orchestration | OrchestrationSummary>(orch: O): O =>
    orch.id === event.orchestrationId ? { ...orch, tasks: orch.tasks.map((task) => (task.id === event.taskId ? { ...task, activity } : task)) } : orch;
  // Only the graph itself: its page's other reads (the workflow, its run, the review) sit under the same prefix
  client.setQueryData<Orchestration>(keys.orchestration(event.orchestrationId), (orch) => (isGraph(orch) ? patchGraph(orch) : orch));
  client.setQueriesData<OrchestrationSummary[]>({ queryKey: keys.orchestrations }, (list) =>
    isGraphList(list) && list.some((orch) => orch.id === event.orchestrationId) ? list.map(patchGraph) : list,
  );
}

/**
 * Whether a cached value is a graph, or a list of them. Other reads share the prefixes
 * (`['orchestrations', 'templates']`, `['orchestration', id, 'review']`), and a patcher that took one of
 * them for a graph would throw on it.
 */
const isGraph = (value: unknown): value is Orchestration | OrchestrationSummary =>
  typeof value === 'object' && value !== null && 'tasks' in value && Array.isArray(value.tasks);
const isGraphList = (value: unknown): value is OrchestrationSummary[] => Array.isArray(value) && value.every(isGraph);

/**
 * Writes what a subagent is doing into the caches that list it, in place: the chat's detail and the
 * subagents lists. A subagent is named by the agent id once the
 * CLI gave one and by the call that launched it until then, so either matches.
 */
export function patchSubagentActivity(client: QueryClient, event: SubagentActivityEvent): void {
  const chatId = event.sessionId ?? event.runId;
  if (!chatId) return;
  const { activity } = event;
  const named = (sub: ChatSubagent) => sub.id === event.toolUseId || (event.agentId !== null && sub.id === event.agentId);
  const patch = <S extends ChatSubagent>(subs: S[]): S[] => (subs.some(named) ? subs.map((sub) => (named(sub) ? { ...sub, activity } : sub)) : subs);
  client.setQueryData<ChatDetail>(keys.chat(chatId), (detail) => {
    if (!detail || !Array.isArray(detail.chat?.children?.subagents) || !detail.chat.children.subagents.some(named)) return detail;
    return { ...detail, chat: { ...detail.chat, children: { ...detail.chat.children, subagents: patch(detail.chat.children.subagents) } } };
  });
  // Every list under the prefix holds entries of every chat: only this chat's are touched
  client.setQueriesData<ChatSubagentEntry[]>({ queryKey: keys.subagents }, (list) => {
    if (!Array.isArray(list) || !list.some((sub) => sub.sessionId === chatId && named(sub))) return list;
    return list.map((sub) => (sub.sessionId === chatId && named(sub) ? { ...sub, activity } : sub));
  });
}

/**
 * Moves a task to the status an `orchestration.task` event announces, in the list of graphs, so
 * its cards and segmented bars change with the event instead of after a read of every graph. A
 * task that ended has nothing left to say it is doing.
 */
export function patchOrchestrationTask(client: QueryClient, event: OrchestrationTaskEvent): void {
  const ended = event.status !== 'running';
  const patchTask = (task: OrchestrationTaskSummary): OrchestrationTaskSummary =>
    task.id === event.taskId ? { ...task, status: event.status, runId: event.runId, error: event.error, ...(ended ? { activity: null, health: null } : {}) } : task;
  client.setQueriesData<OrchestrationSummary[]>({ queryKey: keys.orchestrations }, (list) =>
    isGraphList(list) && list.some((orch) => orch.id === event.orchestrationId)
      ? list.map((orch) => (orch.id === event.orchestrationId ? { ...orch, tasks: orch.tasks.map(patchTask) } : orch))
      : list,
  );
}

/**
 * Writes the layered settings and the tunnel's and the LAN listener's status into their caches, from the event that
 * carries each one whole. A tunnel moving through its states in a few seconds would otherwise cost
 * a request per step, and a refetch could land between two steps and show one already gone.
 */
export function patchSettings(client: QueryClient, event: SettingsChangedEvent | TunnelChangedEvent | LanChangedEvent): void {
  if (event.type === 'settings.changed') client.setQueryData<AppSettings>(keys.appSettings, event.settings);
  else if (event.type === 'tunnel.changed') client.setQueryData<TunnelStatus>(keys.tunnel, event.tunnel);
  else client.setQueryData<LanStatus>(keys.lan, event.lan);
}

/** A chat's state while a run of ours drives it: `stateFromRun` in core, which the lists are built with. */
export function runState(status: RunStatus, pendingPrompts: number): ChatState {
  if (status === 'completed' || status === 'failed' || status === 'stopped') return 'idle';
  if (pendingPrompts > 0) return 'waiting';
  return status === 'idle' ? 'idle' : 'working';
}

/**
 * Writes what a `run.updated` without a status change says into the rows that show the chat: its
 * state (a permission prompt makes it wait) and what it has spent, which is the run's total. Returns
 * whether a row changed state, which is when a list filtered by state or counting states is wrong
 * and has to be read again.
 */
export function patchRun(client: QueryClient, event: RunUpdatedEvent): boolean {
  const ids = new Set([event.runId, event.sessionId].filter((id): id is string => Boolean(id)));
  const state = runState(event.status, event.pendingPrompts);
  let moved = false;
  const patchChat = (chat: ChatSummary): ChatSummary => {
    if (!ids.has(chat.id)) return chat;
    if (chat.state !== state) moved = true;
    // A run that has answered nothing has no figure, as the server says it
    const usd = chat.cost.usd === null && event.costUsd === 0 ? null : event.costUsd;
    const spent = usd !== chat.cost.usd;
    if (!spent && chat.state === state) return chat;
    // A new figure comes with a result, which the CLI has just written to the transcript
    const updatedAt = spent && (chat.updatedAt === null || event.at > chat.updatedAt) ? event.at : chat.updatedAt;
    return { ...chat, state, updatedAt, cost: { ...chat.cost, usd } };
  };
  client.setQueriesData<ChatSummary[]>({ queryKey: keys.chats }, (chats) =>
    Array.isArray(chats) && chats.some((chat) => ids.has(chat.id)) ? chats.map(patchChat) : chats,
  );
  client.setQueriesData<Overview>({ queryKey: keys.overview }, (overview) =>
    overview && Array.isArray(overview.recentChats) && overview.recentChats.some((chat) => ids.has(chat.id))
      ? { ...overview, recentChats: overview.recentChats.map(patchChat) }
      : overview,
  );
  return moved;
}

/**
 * Folds a burst of events into one refetch per query. A request never postpones one already
 * waiting, but it can bring it forward: a slow refresh of the overview must not delay the fast
 * one an ended run asks for.
 */
class Invalidations {
  private readonly pending = new Map<string, { timer: ReturnType<typeof setTimeout>; due: number }>();

  constructor(private readonly client: QueryClient) {}

  schedule(targets: readonly Target[]): void {
    for (const target of targets) {
      const [key, delay] = target;
      const id = JSON.stringify(target);
      const due = Date.now() + delay;
      const waiting = this.pending.get(id);
      if (waiting && waiting.due <= due) continue;
      if (waiting) clearTimeout(waiting.timer);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        void this.client.invalidateQueries(target[2] ? { queryKey: key, predicate: (query) => targetMatches(target, query.queryKey) } : { queryKey: key });
      }, delay);
      this.pending.set(id, { timer, due });
    }
  }

  cancel(): void {
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }
}

/**
 * What every event makes stale, at a slow pace: the audit log records the requests that make the
 * events, and has no event of its own. A burst folds into one read, and an idle server costs none.
 */
const ALWAYS: readonly Target[] = [[keys.auditAll, AUDIT]];

/**
 * The cached item pages, other than the item's own, that show it as a chip with its status: its
 * epic (`children`), its children (`epic`) and both ends of a relation. A move event carries only
 * the item, so the pages that name it are read from what the cache holds.
 */
export function itemsNaming(client: QueryClient, itemId: string): Target[] {
  const found: Target[] = [];
  for (const query of client.getQueryCache().findAll({ queryKey: keys.workItemDetails })) {
    const key = query.queryKey;
    const id = key[1];
    // An item's own page is `['work-item', id]`; its changes and diffs are keys below it
    if (key.length !== 2 || typeof id !== 'string' || id === itemId) continue;
    const detail = query.state.data as Partial<WorkItemDetail> | undefined;
    if (!detail) continue;
    const names =
      detail.epic?.id === itemId ||
      (detail.children ?? []).some((child) => child.id === itemId) ||
      (detail.relations ?? []).some((relation) => relation.item.id === itemId);
    if (names) found.push([keys.workItem(id), NOW]);
  }
  return found;
}

/** One cache write an event makes in place; returns what it found stale besides `targetsFor`. */
type Patcher = (client: QueryClient, event: ClaudioEvent) => readonly Target[];

const PATCHERS: readonly Patcher[] = [
  (client, event) => (event.type === 'chat.activity' ? (patchActivity(client, event), []) : []),
  (client, event) => (event.type === 'subagent.activity' ? (patchSubagentActivity(client, event), []) : []),
  (client, event) => (event.type === 'orchestration.task' ? (patchOrchestrationTask(client, event), []) : []),
  (client, event) => (event.type === 'workitem.moved' ? itemsNaming(client, event.itemId) : []),
  (client, event) => (event.type === 'settings.changed' || event.type === 'tunnel.changed' || event.type === 'lan.changed' ? (patchSettings(client, event), []) : []),
  (client, event) => {
    if (event.type === 'mesh.status') client.setQueryData<MeshStatus>(meKeys.status, event.mesh);
    return [];
  },
  (client, event) => {
    if (event.type === 'dashboard.layout') client.setQueryData<StoredDashboardLayout>(keys.dashboardLayout(event.project), { project: event.project, layout: event.layout });
    return [];
  },
  (client, event) => {
    if (event.type === 'spend.changed') client.setQueryData<SpendState>(keys.spend, event.spend);
    return [];
  },
  // A row that changed state makes the lists filtered or counted by state wrong
  (client, event) => (event.type === 'run.updated' && event.previousStatus === null && patchRun(client, event) ? [[keys.chats, LISTS], [keys.overview, OVERVIEW]] : []),
];

/**
 * What one event does to the app: the reads it makes stale are scheduled and its listeners hear it
 * first, then each in-place patch runs on its own. A patch is an optimisation over the refetch
 * already scheduled, so one that throws on a cache shaped otherwise costs that optimisation and
 * nothing else: the lists, the detail and every listener still get the event.
 */
export function applyEvent(client: QueryClient, schedule: (targets: readonly Target[]) => void, event: ClaudioEvent): void {
  schedule([...targetsFor(event), ...ALWAYS]);
  dispatchEvent(event);
  for (const patch of PATCHERS) {
    try {
      schedule(patch(client, event));
    } catch (error) {
      console.error(`[claudio] patching the caches for ${event.type} failed:`, error);
    }
  }
}

// ---------- the connection ----------

/**
 * Opens the connection and wires it to the caches; returns what closes it.
 *
 * It is the feed of the server this page is scoped to, and only that one (plan D11): the page of a
 * remote opens the remote's `/events` through the gateway and never the hub's, and the hub's page
 * never the remote's, so no tab holds two feeds.
 */
function startEventFeed(client: QueryClient): () => void {
  const invalidations = new Invalidations(client);
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let stopped = false;
  let lastId = 0;
  let bootId: string | null = null;

  // Everything on screen may have changed while events were being missed; what is not a cached
  // read (the notifications) is brought in line by whoever holds it
  const resync = () => {
    invalidations.cancel();
    void client.invalidateQueries();
    dispatchResync();
  };

  const onEvent = (raw: MessageEvent) => {
    let event: ClaudioEvent;
    try {
      event = JSON.parse(String(raw.data)) as ClaudioEvent;
    } catch {
      return;
    }
    if (event.id <= lastId) return;
    lastId = event.id;
    applyEvent(client, (targets) => invalidations.schedule(targets), event);
  };

  const connect = () => {
    setFeedState('connecting');
    const es = new EventSource(withToken(`${activeBase()}/events${lastId ? `?since=${lastId}` : ''}`));
    source = es;
    es.onopen = () => {
      attempts = 0;
      setFeedState('open');
      reachability.answered();
    };
    es.addEventListener('stream.hello', (raw) => {
      let hello: StreamHelloEvent;
      try {
        hello = JSON.parse(String((raw as MessageEvent).data)) as StreamHelloEvent;
      } catch {
        return;
      }
      // Ids restart with the server, so a new boot id means the cursor is meaningless
      if (bootId !== null && bootId !== hello.bootId) {
        lastId = hello.lastEventId;
        resync();
      }
      bootId = hello.bootId;
      // Every connection, not only the first: reconnecting after a server restart is how a page
      // left open across a deploy finds out
      noticeServerVersion(hello.version);
    });
    es.addEventListener('stream.resync', (raw) => {
      // Unreadable, it still says events were missed: everything is read again from where it is
      try {
        lastId = (JSON.parse(String((raw as MessageEvent).data)) as StreamResyncEvent).lastEventId;
      } catch {
        // keep the cursor
      }
      resync();
    });
    for (const type of Object.keys(EVENT_TYPES)) es.addEventListener(type, (raw) => onEvent(raw as MessageEvent));
    es.onerror = () => {
      // An EventSource error carries no cause, so a dropped stream is only a suspicion: a probe of
      // the server decides whether it is the network (and the unreachable screen) or the stream
      void reachability.suspect();
      // While the browser is retrying by itself it says CONNECTING; CLOSED means it gave up (the
      // server answered with an error), and only a new EventSource can recover
      if (es.readyState !== EventSource.CLOSED) return setFeedState('connecting');
      setFeedState('closed');
      es.close();
      if (stopped) return;
      retry = setTimeout(connect, Math.min(1000 * 2 ** attempts++, RECONNECT_MAX_MS));
    };
  };
  const disconnect = () => {
    if (retry) clearTimeout(retry);
    retry = undefined;
    source?.close();
    source = null;
  };
  connect();

  // The server came back after the screen for an unreachable one: the browser's own retry of a
  // stream may be minutes away, so a new connection is opened now, from the last id it saw
  const stopRecovery = reachability.onRecovered(() => {
    // The stream opening is itself what ended the screen when it did: leave that connection alone
    if (stopped || source?.readyState === EventSource.OPEN) return;
    disconnect();
    attempts = 0;
    connect();
  });

  // Let go while the page sits in the back/forward cache, and pick up from the last id when it comes back
  const leaveCache = onBackForwardCache(
    window,
    () => {
      disconnect();
      setFeedState('closed');
    },
    () => {
      // The tab being shown again may have reconnected it already
      if (!stopped && source === null) connect();
    },
  );

  // The same six connections are shared by every tab of the origin, and each tab holds one for this
  // stream: a few tabs left in the background starve the one in front. A tab hidden for a while lets
  // go and resumes from its last id when it is shown again, unless it has to raise the system
  // notifications, which exist for exactly the moments nobody is looking at it.
  let park: ReturnType<typeof setTimeout> | undefined;
  const parkable = () => !(getPrefs().browser && browserPermission() === 'granted');
  const onVisibility = () => {
    clearTimeout(park);
    park = undefined;
    if (document.visibilityState === 'hidden') {
      park = setTimeout(() => {
        park = undefined;
        if (stopped || document.visibilityState !== 'hidden' || !parkable()) return;
        disconnect();
        // Not `closed`: nothing is down, the stream is only paused until the tab is shown again (the
        // fallback intervals this starts do not run in a hidden tab anyway)
        setFeedState('connecting');
      }, HIDDEN_PARK_MS);
    } else if (!stopped && source === null && retry === undefined) {
      connect();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  return () => {
    stopped = true;
    clearTimeout(park);
    stopRecovery();
    leaveCache();
    document.removeEventListener('visibilitychange', onVisibility);
    disconnect();
    invalidations.cancel();
    setFeedState('connecting');
  };
}

/** Starts the app-wide event connection. Call it once, from App. */
export function useEventFeed(): FeedState {
  const client = useQueryClient();
  useEffect(() => startEventFeed(client), [client]);
  return useFeedState();
}
