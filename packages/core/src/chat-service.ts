import type { MeshRunRef } from './coordination/toolset.ts';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ChatNotFoundError } from './chat-errors.ts';
import { AgentMessageRefusal, BRIDGE_WAIT_MAX_S } from './agent-messages.ts';
import { scheduleCancelText, AGENT_MESSAGE_AUTO_PREFIX, AGENT_MESSAGE_PERSON_PREFIX, AGENT_MESSAGE_SUPERVISOR_PREFIX, relayToSubagent, type RelayTarget, AUTO_CANCEL_NOTICE_PREFIX, AUTO_HINT_PREFIX, SUPERVISOR_HINT_PREFIX, NotFoundError, type BridgeNextResponse, type BridgeReport, type SubagentMessageReceipt, CANCEL_NOTICE_PREFIX, CHAT_HINT_PREFIX, EFFORT_LEVELS, entrySearchText, errorMessage, isEffort, recommendedEffort, runsElapsedMs, searchPattern, TRANSCRIPT_PAGE_MAX, TranscriptSearch, type AgentTranscript, type ApiChatPolicy, type BackgroundTaskOutput, type CancelCommandRequest, type CancelCommandResult, type Chat, type ChatBackgroundTaskEntry, type ChatCompactAvailability, type ChatContinuedOn, type ChatControl, type ChatDetail, type ChatEnvironment, type ChatExport, type ChatInterruptRequest, type ChatMcpServers, type ChatMessageReceipt, type ChatMessageRequest, type ChatMessageResponse, type ChatMessageSource, type ChatOrchestration, type ChatOrigin, type ChatProject, type ChatRef, type ChatSettingsUpdate, type ChatStartOptions, type ChatState, type ChatSubagentEntry, type ChatSummary, type ChatToolConfig, type ChatWorkflowEntry, type ChatWorktree, type ClaudioAssistantMarker, type Effort, type EditStep, type Execution, type ForkChatRequest, type ModelOption, type NewChatRequest, type OrchestrationChatRole, type PermissionMode, type ProjectProvidersSettings, type ProviderCapability, type ProviderId, type ProviderMove, type ProviderMoveDecider, type ProviderMoveSubjectKind, type ProvidersSettings, type ProviderStatus, type ResumeChatRequest, type RunEvent, type ToolPolicy, type ToolPreset, type TranscriptEntry, type TranscriptSearchResult, type UsageBreakdown, type UsageBucket, type UsageReport, type UsageSeries } from '@claudio/shared';
import { randomUUID } from 'node:crypto';
import { TYPED_COMPACT } from './context-notes.ts';
import { editStepsFromEntries, editStepsOf } from './edit-steps.ts';
import type { Db } from './db.ts';
import { runRef } from './event-sources.ts';
import { rulesOnDriver } from './tool-policy.ts';
import { pageSize } from './sessions.ts';
import { toChatEnvironment, toChildren, type BranchFacts } from './chat-branches.ts';
import { mergeLiveWorkflows } from './workflows.ts';
import { chatControl, chatState, lastEndedOf, sessionHolder, type SessionHolder } from './chat-model.ts';
import type { ChatTools } from './chat-tools.ts';
import { LEGACY_PROVIDER } from './chat-records.ts';
import { DECISION_EFFORTS } from './decisions/settings.ts';
import type { AdoptedChat, ChatManager, ChatRuntime, ExecutionExtras, ForkFromCopy, NewChat } from './chats.ts';
import type { ChatGuardPlan } from './live-chat.ts';
import { apiChatPolicy, ChatStartRefusal, CONFINED_PERMISSION_MODE, cwdMissing, declaredRules } from './confined-chat.ts';
import type { DeclaredGuardRequest } from './guards/declared.ts';
import type { Workspaces } from './workspaces/index.ts';
import { overlaps } from './workspaces/settings.ts';
import type { CliSession, TranscriptSummary } from './cli-facts.ts';
import type { HealthService } from './health-service.ts';
import type { ChildProcesses } from './child-processes.ts';
import { backgroundLogs, isLiveCliSession, listActiveCliSessions, stopBackgroundSession } from './cli.ts';
import type { Orchestrator } from './orchestrator.ts';
import type { CoreConfig } from './paths.ts';
import { drivesSession, forgetStreamJsonProcesses, recentStreamJsonProcesses, streamJsonProcesses, type CliProcess } from './processes.ts';
import { escapeMentions } from './prompt-data.ts';
import type { SessionStore, ToolMedia } from './sessions.ts';
import { SessionStoreTranscripts, TranscriptUnavailable, type TranscriptStore } from './providers/transcripts.ts';
import { emptyTokenUsage, localDay } from './usage.ts';
import { usageReport, type ChatSpend, type DayRange } from './usage-report.ts';
import { usageBreakdown, usageSeries } from './usage-series.ts';
import { REVIEW_CHAT_ROLE } from './orchestration-timings.ts';

/**
 * How long the CLI's list of its sessions is trusted between reads. Read from the CLI's own records
 * and `/proc` it costs a few small files, and is kept a second; read by starting `claude agents
 * --json` it costs a CLI start, and is kept half a minute. Past `fresh` the list is still served
 * while a new read runs in the background; past `stale` a caller waits for the new one. Our own
 * chats starting and ending drop it at once (`forgetHolders`).
 */
const CLI_TTL = {
  records: { fresh: 1_000, stale: 5_000 },
  spawned: { fresh: 30_000, stale: 60_000 },
} as const;
/** Past this long in a turn, the MCP servers are not asked: the CLI answers a control request only between its own steps */
const MCP_BUSY_MS = 2_000;
/** How long the next pages of a list are cut from the list its first page was */
const PAGE_REUSE_MS = 1_000;
/** Ended chats whose delegated work is still listed; each costs a stat per poll. */
const RECENT_ENDED_CHATS = 30;
/**
 * Chats from a terminal that ended, listed with the live ones: what they delegated is still worth
 * seeing afterwards, the same way an ended chat's is. Bounded, and only recent ones.
 */
const RECENT_ENDED_EXTERNAL = 20;
const RECENT_ENDED_WINDOW_MS = 24 * 3_600_000;

/** The origins a chat list shows unless asked for more: workers and housekeeping have their own homes. */
export const DEFAULT_ORIGINS: readonly ChatOrigin[] = ['claudio', 'external'];

/**
 * A chat that could not start for a reason of the server's (the CLI could not be spawned, a callback
 * failed on the way): a 500, whose message is still the person's to read, since it is what they
 * would report. `expose` tells the API's error handler to send it rather than "internal error".
 */
export class ChatStartError extends Error {
  readonly statusCode = 500;
  readonly expose = true;
}

/**
 * Whatever starting a chat threw, as the API should answer it: a refusal (a 4xx it chose, a
 * `ChatRefusal`, a work item's refusal) as it is; anything else, bare `Error`s included, which the
 * API would otherwise read as the caller's fault, as a 500 that says what went wrong.
 */
export function startFailure(err: unknown): Error {
  if (err instanceof Error && typeof (err as { statusCode?: unknown }).statusCode === 'number') return err;
  const message = errorMessage(err);
  return new ChatStartError(`the chat could not start: ${message}`, { cause: err });
}

/** An action the chat's control refuses: the person is told why, and the way forward. */
export class ChatConflictError extends Error {
  readonly statusCode = 409;
  constructor(
    message: string,
    /** What can be done instead, when there is one */
    readonly action: 'fork' | 'hint' | null,
  ) {
    super(message);
  }
}

/** A request that asks for something its provider's driver does not declare: the caller's to change. */
export class CapabilityRefusal extends Error {
  readonly statusCode = 400;
  constructor(
    readonly provider: ProviderId,
    readonly capability: ProviderCapability,
    what: string,
  ) {
    super(`${what} needs the "${capability}" capability, which ${provider} does not have`);
  }
}

/** An effort that is not one of the levels the CLI takes: the caller's to change. */
export class EffortRefusal extends Error {
  readonly statusCode = 400;
  constructor() {
    super(`effort must be one of ${EFFORT_LEVELS.join(', ')}`);
  }
}

/** A start option the CLI would refuse, answered with a 400 before a process is spawned */
export class StartOptionRefusal extends Error {
  readonly statusCode = 400;
}

/** What a chat does for its graph, from the task id its record carries. */
export function chatRole(orchestrationTaskId: string): OrchestrationChatRole {
  switch (orchestrationTaskId) {
    case '__integration__':
      return 'integration';
    case '__verification__':
      return 'verification';
    case '__synthesis__':
      return 'synthesis';
    case '__workflow__':
      return 'workflow';
    case REVIEW_CHAT_ROLE:
      return 'review';
    default:
      return 'task';
  }
}

/** Where a directory belongs. Supplied by whoever knows the projects, so this file does not. */
export interface Placement {
  project: ChatProject | null;
  worktree: ChatWorktree | null;
}

export interface ChatServiceDeps {
  /** Ends the CLI list probe with the core that owns it */
  processes?: ChildProcesses;
  config: CoreConfig;
  runtime: ChatManager;
  /** Turns the tool preset and MCP servers a request picks into what the CLI is given */
  tools: ChatTools;
  sessions: SessionStore;
  /** What a non-Claude chat streamed, read as its transcript when its provider keeps none Claudio can read */
  entries?: TranscriptStore;
  orchestrator: Orchestrator;
  place: (dir: string, recorded: TranscriptSummary['worktree']) => Placement;
  /**
   * The models a provider's CLI lists for `--model`, read once from the CLI when no list is cached
   * yet; empty when it cannot say. Without it a new chat's model is not checked.
   */
  modelsOf?: (provider: ProviderId) => Promise<ModelOption[]>;
  /** What the chat's last process loaded, from its init event; else its folder's last, labelled `folder` */
  environmentOf: (chatId: string, dir: string) => { env: Parameters<typeof toChatEnvironment>[0]; source: ChatEnvironment['source'] } | null;
  /** The context window the CLI reported for this exact model id; null when it never has */
  windowOf: (model: string) => number | null;
  health: HealthService;
  /**
   * A chat Claudio started for one of its own runs (a flow member's, the assistant's), now or
   * before: a person who continues it gets it back without the run's rules.
   */
  memberChat?: (chatId: string) => boolean;
  /** Whether Compact now is offered on a chat read alone, and why not (`ContextControl.availability`) */
  compact?: (chat: Chat) => ChatCompactAvailability;
  /**
   * A message typed into an idle chat that is a `/compact`: handled as the person's compaction, and
   * answered with how it was taken; null when it is an ordinary message after all
   */
  typedCompact?: (id: string, request: ChatMessageRequest) => Promise<ChatMessageReceipt | null>;
  /**
   * The guard of a person's chat in a folder, when its project opted in and a rule is on
   * (docs/guards.md); null when it runs unguarded, which a run that cannot run commands or write
   * files (`policy`), or a confined one, always does
   */
  guardsForChat?: (cwd: string, opts?: { policy?: ToolPolicy | null; confined?: boolean }) => Promise<ChatGuardPlan | null>;
  /** Told of every page of a transcript read, so a summary that was not streamed is noticed when it is read (E34) */
  transcriptRead?: (id: string, entries: TranscriptEntry[]) => void;
  /** A person continued a chat from an earlier message (`resumeSessionAt`): the lessons' S-rewound */
  rewound?: (chat: ChatSummary, resumeSessionAt: string) => void;
  /** The ephemeral workspaces (D7): a chat in one is a confined API chat, and no `cwd` may name one's folder */
  workspaces?: Pick<Workspaces, 'resolve' | 'touch' | 'overlaps' | 'insideRoot'>;
  /** Arms the `declared-tools` guard of a confined API chat (`guards/declared.ts`); without it such a chat is refused */
  declaredGuard?: (request: DeclaredGuardRequest) => Promise<ChatGuardPlan>;
  /** Where my other devices continued a chat of this one from their copies (docs/plans/chats-across-devices.md, D8) */
  continuedOn?: (chatId: string) => ChatContinuedOn[];
}

/** What a continuation of another device's chat starts with here: the person's choices and this device's folder */
export interface ContinueCopyRequest {
  prompt: string;
  /** The folder it runs in here, which already exists */
  cwd: string;
  /** The origin's title: the chat goes on under it */
  title: string;
  /** What the person picked in the dialog; absent ones are this device's defaults */
  model?: string;
  effort?: Effort;
  permissionMode?: PermissionMode;
  /** The origin's model, used only when this device lists it */
  originModel?: string | null;
  attachments?: string[];
}

/** The run, task or item a chat works for: what makes its limit the rotation's rather than a person's. */
export interface ChatWork {
  subjectKind: ProviderMoveSubjectKind;
  subjectId: string;
}

export interface ChatFilter {
  /** Only chats of this project; null for the ones under no project */
  project?: string | null;
  /** Origins to include; workers and housekeeping are left out unless asked for */
  origins?: readonly ChatOrigin[];
  /**
   * `false` leaves out the workers of orchestrations while keeping their syntheses, which share the
   * `orchestration` origin: a list that hides workers need not download them
   */
  workers?: boolean;
  state?: ChatState;
  /** Only the chats of the Claudio assistant, the ones whose runtime record carries its marker */
  assistant?: boolean;
  limit?: number;
  /** Only the chats after this one in the list's order: a page's `next` */
  after?: string;
}

/** One page of a chat list: the chats, how many the filter matches in all, and where the next page starts. */
export interface ChatPage {
  chats: ChatSummary[];
  total: number;
  /** Null on the last page */
  next: string | null;
}

/** What a list needs of a chat before assembling it, so that what is filtered out is never assembled. */
interface Candidate {
  id: string;
  runtime: ChatRuntime | null;
  summary: TranscriptSummary | null;
  standing: Standing;
  /** Computed before assembling only when a filter needs it */
  placement: Placement | null;
  updatedAt: string;
}

/**
 * The list's order: the most recently active first, the id breaking ties, so a page boundary is a
 * place in a total order and a cursor (`<updatedAt>~<id>`) names it whatever moved since.
 */
const listOrder = (a: { updatedAt: string; id: string }, b: { updatedAt: string; id: string }): number =>
  a.updatedAt > b.updatedAt ? -1 : a.updatedAt < b.updatedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

const cursorOf = (c: { updatedAt: string; id: string }): string => `${c.updatedAt}~${c.id}`;

function parseCursor(cursor: string): { updatedAt: string; id: string } {
  const at = cursor.lastIndexOf('~');
  if (at < 0 || at === cursor.length - 1) throw Object.assign(new Error('after must be the next cursor of a previous page'), { statusCode: 400 });
  return { updatedAt: cursor.slice(0, at), id: cursor.slice(at + 1) };
}

/** `continuedOn` is absent on a chat no other device continued, as the contract says */
const continued = (rows: ChatContinuedOn[] | undefined): { continuedOn?: ChatContinuedOn[] } => (rows?.length ? { continuedOn: rows } : {});

/** Where a chat works: the worktree its transcript recorded, the folder it started in, or the runtime's. */
const dirOf = (summary: TranscriptSummary | null, runtime: ChatRuntime | null): string =>
  summary?.worktree?.path ?? summary?.projectPath ?? runtime?.workingDir ?? runtime?.cwd ?? '';

/** How many branches of each kind run now, as the inbox lists them. */
export interface RunningCounts {
  backgroundTasks: number;
  subagents: number;
  workflows: number;
}

function countRunning(children: Array<Pick<Chat['children'], 'subagents' | 'backgroundTasks' | 'workflows'>>): RunningCounts {
  const counts: RunningCounts = { backgroundTasks: 0, subagents: 0, workflows: 0 };
  for (const c of children) {
    // A command a subagent launched is listed under the subagent, and counted with the others
    counts.backgroundTasks += [...c.backgroundTasks, ...c.subagents.flatMap((s) => s.tasks)].filter((t) => t.status === 'running').length;
    counts.subagents += c.subagents.filter((s) => s.status === 'running').length;
    counts.workflows += c.workflows.filter((w) => w.status === 'running').length;
  }
  return counts;
}

/** What is known of every chat at one moment, gathered once so that listing many costs one pass. */
interface Facts {
  transcripts: Map<string, TranscriptSummary>;
  cli: Map<string, CliSession>;
  processes: CliProcess[];
  orchestrations: Map<string, ChatOrchestration & { taskRunning: boolean }>;
}

/** Who holds a chat, and the origin and state that follow from it. */
interface Standing {
  own: boolean;
  foreignProcess: boolean;
  orchestration: (ChatOrchestration & { taskRunning: boolean }) | null;
  origin: ChatOrigin;
  state: ChatState;
}

/**
 * Assembles the chats the API serves from what is known of them: the transcript the CLI wrote, the
 * runtime of the ones Claudio drives, the CLI's own list of sessions and the orchestrations that
 * own some. There is one chat per session id whatever it is read from, so a chat is never listed
 * twice however many of those know it.
 */
/** The id a client gives a message: the CLI takes it as the stream-json `uuid` */
/** How often, and how many times, the media of a live chat is looked for before it is not there: about 2 s */
const MEDIA_WAIT_MS = 250;
const MEDIA_READS = 9;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ChatService {
  private cliCache: { at: number; value: CliSession[]; spawned: boolean } | null = null;
  /** The read under way, shared by whoever asks meanwhile; `gen` tells one started before an invalidation */
  private cliPending: { gen: number; promise: Promise<CliSession[]> } | null = null;
  private cliGen = 0;
  /** Set by `close()`: a read that comes later answers nothing and starts no CLI */
  private closed = false;
  /** The send under way per chat: the next one waits for it */
  private readonly sending = new Map<string, Promise<void>>();
  /** What every chat spent, shared by the usage routes while the listing and the runtime stay as they were */
  private spendsMemo: { generation: number; value: ChatSpend[] } | null = null;
  /** The list the last page was cut from, for the pages that continue it */
  private pageMemo: { key: string; at: number; facts: Facts; picked: Candidate[] } | null = null;

  constructor(private readonly deps: ChatServiceDeps) {}

  // ---------- reading ----------

  /**
   * Stops reading the CLI's list of sessions: the core is shutting down, and a read that a late
   * caller asks for (a health check in flight, a holders poll, a chat's exit) would otherwise start
   * a `claude agents --json` that nobody waits for, after the data directory is gone or, in a test,
   * into the next core's bookkeeping.
   */
  close(): void {
    this.closed = true;
    this.cliCache = null;
    this.cliPending = null;
  }

  /** CLI sessions alive on the machine, each marked with whether it is really open for work. */
  async cliSessions(fresh = false): Promise<CliSession[]> {
    if (this.closed) return [];
    const cached = this.cliCache;
    const age = cached ? Date.now() - cached.at : Infinity;
    const ttl = cached?.spawned ? CLI_TTL.spawned : CLI_TTL.records;
    if (!fresh && cached && age <= ttl.fresh) return cached.value;
    if (!fresh && cached && age <= ttl.stale) {
      void this.readCliSessions().catch(() => undefined);
      return cached.value;
    }
    // A decision waits for a read begun after it was asked: one already under way may predate
    // the change it hangs on, a terminal that just let go of the session, say
    return this.readCliSessions(!fresh);
  }

  /**
   * Forgets what was last read of who holds each session, the CLI's list and the process table, so
   * the next caller reads them again: a chat of ours that ended would otherwise read as held by the
   * process it no longer has.
   */
  forgetHolders(): void {
    this.cliGen++;
    this.cliCache = null;
    forgetStreamJsonProcesses();
  }

  private readCliSessions(join = true): Promise<CliSession[]> {
    if (this.closed) return Promise.resolve([]);
    const pending = this.cliPending;
    if (join && pending && pending.gen === this.cliGen) return pending.promise;
    const gen = this.cliGen;
    const at = Date.now();
    const promise: Promise<CliSession[]> = (async () => {
      // The records are read first; a core that closed meanwhile starts no CLI on its way out
      const { sessions: agents, spawned } = await listActiveCliSessions(this.deps.config, { live: () => !this.closed, processes: this.deps.processes });
      const value = await Promise.all(
        agents.map(async (agent) => ({
          ...agent,
          live: isLiveCliSession(agent, await this.deps.sessions.summary(agent.sessionId).catch(() => null)),
        })),
      );
      // A read that finished late never replaces a newer one
      if (gen === this.cliGen && (!this.cliCache || this.cliCache.at <= at)) this.cliCache = { at, value, spawned };
      return value;
    })().finally(() => {
      if (this.cliPending?.promise === promise) this.cliPending = null;
    });
    this.cliPending = { gen, promise };
    return promise;
  }

  /**
   * The orchestration each of its chats works for, keyed by session id, with what the chat does for
   * it. The chat records say it: every chat Claudio starts for a graph carries its `orchestrationId`
   * and `orchestrationTaskId` (a task's id, or a pseudo-id for the integrator, the fixer, the
   * synthesis and the workflow session), so a task's earlier chat that `retry-clean` replaced is
   * still linked. The graph's own session ids are the fallback for chats without a record.
   */
  private chatOrchestrations(): Map<string, ChatOrchestration & { taskRunning: boolean }> {
    const orchestrations = new Map<string, ChatOrchestration & { taskRunning: boolean }>();
    const graphs = new Map(this.deps.orchestrator.list().map((o) => [o.id, o]));
    for (const orch of graphs.values()) {
      for (const task of orch.tasks) {
        if (task.sessionId) orchestrations.set(task.sessionId, { id: orch.id, name: orch.name, role: 'task', taskId: task.id, taskName: task.name, taskRunning: task.status === 'running' });
      }
      if (orch.synthesisRunId) orchestrations.set(orch.synthesisRunId, { id: orch.id, name: orch.name, role: 'synthesis', taskId: null, taskName: null, taskRunning: false });
    }
    for (const chat of this.deps.runtime.list()) {
      const orch = chat.orchestrationId ? graphs.get(chat.orchestrationId) : undefined;
      if (!orch || !chat.orchestrationTaskId) continue;
      const role = chatRole(chat.orchestrationTaskId);
      const task = role === 'task' ? orch.tasks.find((t) => t.id === chat.orchestrationTaskId) : undefined;
      if (role === 'task' && !task) continue;
      orchestrations.set(chat.id, {
        id: orch.id,
        name: orch.name,
        role,
        taskId: task?.id ?? null,
        taskName: task?.name ?? null,
        // Only the task's current chat is the one its status speaks for
        taskRunning: task !== undefined && task.status === 'running' && task.sessionId === chat.id,
      });
    }
    return orchestrations;
  }

  private async facts(fresh = false, all = true): Promise<Facts> {
    const [transcripts, cli] = await Promise.all([all ? this.deps.sessions.listSessions() : Promise.resolve([]), this.cliSessions(fresh)]);
    return {
      transcripts: new Map(transcripts.map((t) => [t.id, t])),
      cli: new Map(cli.map((c) => [c.sessionId, c])),
      // A decision reads the table as it is now; what is only shown can be a second old
      processes: fresh ? streamJsonProcesses() : recentStreamJsonProcesses(),
      orchestrations: this.chatOrchestrations(),
    };
  }

  /** Who holds a chat and what that makes of it: what a list filters on, before the rest is assembled. */
  private standing(id: string, facts: Facts, runtime: ChatRuntime | null): Standing {
    const own = runtime?.pid != null;
    const cli = facts.cli.get(id);
    const foreignCli = cli !== undefined && cli.live && cli.pid !== runtime?.pid;
    const foreignProcess = foreignCli || facts.processes.some((p) => p.pid !== runtime?.pid && drivesSession(p.argv, id));
    const orchestration = facts.orchestrations.get(id) ?? null;
    const origin: ChatOrigin = runtime?.origin ?? (orchestration ? 'orchestration' : 'external');
    // A process of ours wins over the CLI's list, which only knows about the ones that are not ours
    const state = chatState({
      run: own && runtime ? { status: runtime.status, pendingPrompts: runtime.pendingPrompts } : null,
      cli: !own && foreignCli && cli ? { status: cli.status, ...(cli.state ? { state: cli.state } : {}) } : null,
    });
    return { own, foreignProcess, orchestration, origin, state };
  }

  /** One chat, from every source that knows it. Null when none does. */
  private assemble(id: string, facts: Facts, runtime: ChatRuntime | null, summary: TranscriptSummary | null, known?: Standing, placed?: Placement | null): ChatSummary | null {
    if (!summary && !runtime) return null;
    const { own, foreignProcess, orchestration, origin, state } = known ?? this.standing(id, facts, runtime);
    const holder: SessionHolder = sessionHolder({ ownProcess: own, foreignProcess });
    const control: ChatControl = chatControl({ holder, origin, taskRunning: orchestration?.taskRunning === true, deliverable: orchestration !== null && orchestration.role === 'synthesis' });

    const dir = dirOf(summary, runtime);
    const placement = placed ?? this.deps.place(dir, summary?.worktree ?? null);
    const executions: Execution[] = runtime?.executions ?? [];
    const live = executions.find((e) => e.endedAt === null) ?? null;
    const costs = executions.map((e) => e.costUsd).filter((c): c is number => c !== null);
    const usage = summary?.usage;

    return {
      id,
      title: summary?.title ?? runtime?.name ?? id,
      // A chat read from Claude's transcripts is a Claude Code one
      provider: runtime?.provider ?? LEGACY_PROVIDER,
      providerSessionId: null,
      firstPrompt: summary?.firstPrompt ?? runtime?.prompt ?? null,
      messageCount: summary?.messageCount ?? 0,
      startedAt: summary?.startedAt ?? runtime?.createdAt ?? null,
      updatedAt: summary?.updatedAt ?? runtime?.updatedAt ?? null,
      model: runtime?.model ?? summary?.model ?? null,
      cliVersion: summary?.cliVersion ?? null,
      project: placement.project,
      cwd: dir,
      worktree: placement.worktree,
      origin,
      orchestration: orchestration ? { id: orchestration.id, name: orchestration.name, role: orchestration.role, taskId: orchestration.taskId, taskName: orchestration.taskName } : null,
      derivedFrom: runtime?.derivedFrom ?? null,
      ...continued(this.deps.continuedOn?.(id)),
      ...(runtime?.claudioAssistant ? { claudioAssistant: runtime.claudioAssistant } : {}),
      ...(runtime && this.deps.runtime.atLimit(runtime.id) ? { atLimit: true } : {}),
      ...(runtime?.account ? { account: runtime.account } : {}),
      ...(runtime?.pendingAccount ? { pendingAccount: runtime.pendingAccount } : {}),
      ...(runtime?.accountWhy ? { accountWhy: runtime.accountWhy } : {}),
      ...(runtime?.pending?.length ? { pending: runtime.pending } : {}),
      ...(own && runtime?.scheduled?.length ? { scheduled: runtime.scheduled } : {}),
      ...(runtime?.guards ? { guards: runtime.guards } : {}),
      policy: runtime?.policy ?? null,
      state,
      control,
      // Our process, or a terminal's or another program's: the one fact every branch is read against
      alive: own || foreignProcess,
      execution: live,
      // Only a process of ours streams what it is doing; a chat a terminal holds says nothing
      activity: (own && runtime?.activity) || null,
      executions,
      context: usage?.context
        ? {
            used: usage.context.used,
            window: usage.context.model ? this.deps.windowOf(usage.context.model) : null,
            ...(usage.context.compactedSince ? { compactedSince: usage.context.compactedSince } : {}),
          }
        : null,
      // Dollars exist only where the CLI reported them, so a chat nobody launched from here has none
      // and is not priced from its tokens
      cost: { usd: costs.length ? costs.reduce((a, b) => a + b, 0) : null, tokens: usage?.tokens ?? [], total: usage?.total ?? emptyTokenUsage() },
    };
  }

  async list(filter: ChatFilter = {}): Promise<ChatSummary[]> {
    return (await this.page(filter)).chats;
  }

  /**
   * One page of the chats a filter picks, newest activity first. Everything a filter reads is known
   * before a chat is assembled (who holds it, its origin, its project), so only the page's own chats
   * are assembled: a project's page, or a sidebar asking for the few working chats, would otherwise
   * pay for every chat on the machine.
   */
  async page(filter: ChatFilter = {}): Promise<ChatPage> {
    const after = filter.after ? parseCursor(filter.after) : null;
    const { facts, picked } = await this.pageBase(filter);
    const rest = after ? picked.filter((c) => listOrder(c, after) > 0) : picked;
    const limit = filter.limit && filter.limit > 0 ? filter.limit : rest.length;
    const shown = rest.slice(0, limit);
    const chats = shown.flatMap((c) => this.assemble(c.id, facts, c.runtime, c.summary, c.standing, c.placement) ?? []);
    const last = shown.at(-1);
    return { chats, total: picked.length, next: last && rest.length > shown.length ? cursorOf(last) : null };
  }

  /**
   * What a page is cut from. A page that continues another (`after`) asked within
   * {@link PAGE_REUSE_MS} is cut from the same list as the page before it: a client reading every
   * chat asks for the pages one after the other, and each would otherwise read the facts and order
   * every chat again, and could skip a chat that moved between two of them.
   */
  private async pageBase(filter: ChatFilter): Promise<{ facts: Facts; picked: Candidate[] }> {
    const { limit: _limit, after: _after, ...picks } = filter;
    const key = JSON.stringify(picks);
    const memo = this.pageMemo;
    if (filter.after && memo && memo.key === key && Date.now() - memo.at < PAGE_REUSE_MS) return memo;
    const facts = await this.facts();
    const picked = this.candidates(facts, filter);
    this.pageMemo = { key, at: Date.now(), facts, picked };
    return { facts, picked };
  }

  /** How many chats a filter picks and how many of those work or wait, with the newest `recent` of them assembled. */
  async glance(filter: Omit<ChatFilter, 'limit' | 'after'>, recent: number): Promise<{ total: number; working: number; waiting: number; recent: ChatSummary[] }> {
    const facts = await this.facts();
    const picked = this.candidates(facts, filter);
    return {
      total: picked.length,
      working: picked.filter((c) => c.standing.state === 'working').length,
      waiting: picked.filter((c) => c.standing.state === 'waiting').length,
      recent: picked.slice(0, recent).flatMap((c) => this.assemble(c.id, facts, c.runtime, c.summary, c.standing, c.placement) ?? []),
    };
  }

  /** The chats a filter picks, in the list's order, with what assembling them will need. */
  private candidates(facts: Facts, filter: Omit<ChatFilter, 'limit' | 'after'>, placeAll = false): Candidate[] {
    const runtimes = new Map(this.deps.runtime.list().map((r) => [r.id, r]));
    const ids = new Set([...facts.transcripts.keys(), ...runtimes.keys()]);
    const origins = filter.origins ?? DEFAULT_ORIGINS;
    const out: Candidate[] = [];
    for (const id of ids) {
      const runtime = runtimes.get(id) ?? null;
      const summary = facts.transcripts.get(id) ?? null;
      if (!summary && !runtime) continue;
      if (filter.assistant && !runtime?.claudioAssistant) continue;
      const standing = this.standing(id, facts, runtime);
      if (!origins.includes(standing.origin)) continue;
      if (filter.state && standing.state !== filter.state) continue;
      // Every chat of an orchestration but its synthesis is a worker, one whose graph is gone included
      if (filter.workers === false && standing.origin === 'orchestration' && standing.orchestration?.role !== 'synthesis') continue;
      const placement = filter.project !== undefined || placeAll ? this.deps.place(dirOf(summary, runtime), summary?.worktree ?? null) : null;
      if (filter.project !== undefined && (placement?.project?.id ?? null) !== filter.project) continue;
      out.push({ id, runtime, summary, standing, placement, updatedAt: summary?.updatedAt ?? runtime?.updatedAt ?? '' });
    }
    return out.sort(listOrder);
  }

  /**
   * Where each chat of a list is and when it last moved, without assembling one: what counting the
   * chats of every project and worktree needs.
   */
  async placements(filter: Omit<ChatFilter, 'limit' | 'after'> = {}): Promise<Array<{ id: string; updatedAt: string | null; placement: Placement }>> {
    return this.candidates(await this.facts(), filter, true).map((c) => ({
      id: c.id,
      updatedAt: c.updatedAt || null,
      placement: c.placement ?? this.deps.place(dirOf(c.summary, c.runtime), c.summary?.worktree ?? null),
    }));
  }

  /**
   * What every chat spent, per day, per project and per orchestration. Housekeeping and worker chats
   * are in the totals whatever the list hides: they were paid for. A cost is put on the day its
   * execution ended (or today, while it runs), because the CLI reports it as one figure per process.
   */
  async usage(range: DayRange = {}): Promise<UsageReport> {
    return usageReport(await this.spends(), range);
  }

  /** Cost and tokens over time, cut by day or by week. */
  async usageSeries(bucket: UsageBucket, range: DayRange = {}): Promise<UsageSeries> {
    return usageSeries(await this.spends(), bucket, range);
  }

  /** The same range cut by project and by model. */
  async usageBreakdown(range: DayRange = {}): Promise<UsageBreakdown> {
    return usageBreakdown(await this.spends(), range);
  }

  /**
   * Forgets what the usage routes share: a chat's cost, its orchestration or its project changed,
   * none of which the listing's generation sees. Told by the core on those events.
   */
  forgetSpends(): void {
    this.spendsMemo = null;
  }

  /**
   * One reading of what every chat spent per listing generation, shared by `/usage`, `/usage/series`
   * and `/usage/breakdown`, which the Usage page asks for at once. The listing itself is shared by
   * whoever asks while it runs, and costs nothing while nothing changed.
   */
  private async spends(): Promise<ChatSpend[]> {
    const listed = await this.deps.sessions.listSessions();
    const generation = this.deps.sessions.generation;
    const memo = this.spendsMemo;
    if (memo && memo.generation === generation) return memo.value;
    const value = this.readSpends(listed);
    this.spendsMemo = { generation, value };
    return value;
  }

  private readSpends(listed: readonly TranscriptSummary[]): ChatSpend[] {
    const transcripts = new Map(listed.map((t) => [t.id, t]));
    const runtimes = new Map(this.deps.runtime.list().map((r) => [r.id, r]));
    const orchestrations = this.chatOrchestrations();
    const spend: ChatSpend[] = [];
    for (const id of new Set([...transcripts.keys(), ...runtimes.keys()])) {
      const summary = transcripts.get(id) ?? null;
      const runtime = runtimes.get(id) ?? null;
      const dir = dirOf(summary, runtime);
      const orch = orchestrations.get(id);
      const costs: ChatSpend['costs'] = [];
      const modelCosts: NonNullable<ChatSpend['modelCosts']> = [];
      for (const e of runtime?.executions ?? []) {
        const day = localDay(e.endedAt ?? new Date().toISOString());
        if (e.costUsd === null || !day) continue;
        costs.push({ day, usd: e.costUsd });
        const split = Object.entries(e.modelCosts ?? {});
        if (split.length) for (const [model, usd] of split) modelCosts.push({ day, model, usd });
        else modelCosts.push({ day, model: e.model, usd: e.costUsd });
      }
      spend.push({
        chatId: id,
        project: this.deps.place(dir, summary?.worktree ?? null).project,
        orchestration: orch ? { id: orch.id, name: orch.name } : null,
        days: summary?.usage.days ?? [],
        costs,
        modelCosts,
      });
    }
    return spend;
  }

  /** A chat as its own page shows it, branches and environment included. Null when there is none. */
  async get(id: string, opts: { fresh?: boolean } = {}): Promise<Chat | null> {
    const facts = await this.facts(opts.fresh, false);
    const summary = await this.summaryWith(id, facts);
    if (!summary) return null;
    const runtime = this.deps.runtime.get(id);
    const children = toChildren(await this.branchFacts(id, runtime, summary.alive), id, summary.alive ? undefined : endedAtOf(summary));
    const env = this.deps.environmentOf(id, runtime?.cwd ?? summary.cwd);
    const task = this.deps.orchestrator.taskContext(id);
    const health = this.deps.health.read(id, {
      state: summary.state,
      lastEnded: lastEndedOf(summary.executions),
      context: summary.context,
      failedBranches: [...children.subagents, ...children.backgroundTasks, ...children.workflows].filter((b) => b.status === 'failed').length,
      ...(task ? { limits: task.limits, taskElapsedMs: task.elapsedMs, taskSpentUsd: task.spentUsd } : {}),
    });
    const chat: Chat = {
      ...summary,
      children,
      environment: env ? { ...toChatEnvironment(env.env), source: env.source } : null,
      health,
      tools: runtime?.tools ?? null,
    };
    return this.deps.compact ? { ...chat, compact: this.deps.compact(chat) } : chat;
  }

  /** The list's view of one chat, read fresh when a decision hangs on it. */
  async summaryOf(id: string, fresh = false): Promise<ChatSummary | null> {
    return this.summaryWith(id, await this.facts(fresh, false));
  }

  /**
   * The chat as a send needs it. A process of ours makes the chat interactive whatever the CLI's list
   * says (`sessionHolder` → 'claudio'), so the send does not wait for that list, which can mean
   * spawning `claude agents --json`. Anything else takes the full read.
   */
  private async summaryForSend(id: string): Promise<ChatSummary | null> {
    const runtime = this.deps.runtime.get(id);
    if (runtime?.pid == null) return this.summaryOf(id);
    return this.summaryWith(id, { transcripts: new Map(), cli: new Map(), processes: [], orchestrations: this.chatOrchestrations() });
  }

  private async summaryWith(id: string, facts: Facts): Promise<ChatSummary | null> {
    const transcript = await this.deps.sessions.summary(id).catch(() => null);
    if (transcript) facts.transcripts.set(id, transcript);
    return this.assemble(id, facts, this.deps.runtime.get(id), transcript);
  }

  /**
   * Where a chat's transcript is read from, best first, each with the id it knows the chat by. A
   * Claude chat reads Claude's JSONL by its id; any other reads its provider's own store by the
   * native id when the provider has one, then what Claudio recorded of the stream.
   */
  private storesOf(id: string): Array<{ store: TranscriptStore; key: string }> {
    const runtime = this.deps.runtime.get(id);
    const provider = runtime?.provider ?? LEGACY_PROVIDER;
    if (provider === LEGACY_PROVIDER) return [{ store: new SessionStoreTranscripts(this.deps.sessions), key: id }];
    const own = this.deps.runtime.providers.driverFor(provider)?.transcripts;
    const stores: Array<{ store: TranscriptStore; key: string }> = [];
    if (own && runtime?.nativeSessionId) stores.push({ store: own, key: runtime.nativeSessionId });
    if (this.deps.entries) stores.push({ store: this.deps.entries, key: id });
    return stores;
  }

  /**
   * The first of a chat's stores that holds an answer. A store that cannot read right now is
   * passed over for the next; when none answers and one said so, that is what the caller hears,
   * never an empty chat.
   */
  private async fromStores<T>(id: string, read: (store: TranscriptStore, key: string) => Promise<T | null>): Promise<T | null> {
    let unavailable: TranscriptUnavailable | null = null;
    for (const { store, key } of this.storesOf(id)) {
      try {
        const found = await read(store, key);
        if (found) return found;
      } catch (err) {
        if (!(err instanceof TranscriptUnavailable)) throw err;
        unavailable = err;
      }
    }
    if (unavailable) throw unavailable;
    return null;
  }

  /**
   * A page of a chat's transcript with the chat. A chat that has no transcript (a housekeeping one,
   * or one that has not written its first line yet) reads from what its process streamed.
   */
  async detail(id: string, opts: { includeSidechains?: boolean; limit?: number; before?: number } = {}): Promise<ChatDetail> {
    const chat = await this.get(id);
    if (!chat) throw new ChatNotFoundError();
    // Read before the transcript, so what is pushed in between is covered by the stream's replay
    const stream = this.deps.runtime.streamPosition(id);
    const page = await this.fromStores(id, (store, key) => store.page(key, opts));
    if (page) this.deps.transcriptRead?.(id, page.entries);
    const sent = this.deps.runtime.sentToAgents(id);
    const scheduleEvents = this.deps.runtime.scheduleEvents(id);
    const toAgents = { ...(sent.length ? { toAgents: sent } : {}), ...(scheduleEvents.length ? { scheduleEvents } : {}) };
    if (page) return { chat, entries: page.entries, from: page.from, total: page.total, stream, ...toAgents };
    const messages = this.deps.runtime.messages(id) ?? [];
    const visible = opts.includeSidechains ? messages : messages.filter((m) => !m.isSidechain);
    const limit = pageSize(opts.limit);
    const until = opts.before !== undefined && Number.isFinite(opts.before) ? Math.max(0, Math.min(Math.trunc(opts.before), visible.length)) : visible.length;
    const from = Math.max(0, until - limit);
    return { chat, entries: visible.slice(from, until), from, total: visible.length, stream, ...toAgents };
  }

  /**
   * Every entry of a chat's transcript, subagents included, with the chat: what an export is made
   * of. Read a page at a time from the newest back, so a transcript of tens of megabytes is never
   * one read. A chat with no transcript is read from what its process streamed.
   */
  async export(id: string): Promise<ChatExport> {
    const chat = await this.get(id);
    if (!chat) throw new ChatNotFoundError();
    const pages: TranscriptEntry[][] = [];
    let before: number | undefined;
    for (;;) {
      const page = await this.fromStores(id, (store, key) => store.page(key, { includeSidechains: true, limit: TRANSCRIPT_PAGE_MAX, ...(before !== undefined ? { before } : {}) }));
      if (!page) break;
      pages.unshift(page.entries);
      if (page.from === 0 || page.entries.length === 0) return { exportedAt: new Date().toISOString(), chat, entries: pages.flat() };
      before = page.from;
    }
    return { exportedAt: new Date().toISOString(), chat, entries: this.deps.runtime.messages(id) ?? [] };
  }

  /** Every compaction boundary and summary of a chat's transcript, oldest first: what a note is kept from */
  async compactionEntries(id: string): Promise<TranscriptEntry[]> {
    const pages: TranscriptEntry[][] = [];
    let before: number | undefined;
    for (;;) {
      const page = await this.fromStores(id, (store, key) => store.page(key, { limit: TRANSCRIPT_PAGE_MAX, ...(before !== undefined ? { before } : {}) }));
      if (!page) break;
      pages.unshift(page.entries.filter((e) => e.compaction));
      if (page.from === 0 || page.entries.length === 0) break;
      before = page.from;
    }
    return pages.flat();
  }

  /** The whole transcript searched, in the index space `detail` pages in; a chat with none, over what its process streamed. */
  async search(id: string, query: string, opts: { includeSidechains?: boolean } = {}): Promise<TranscriptSearchResult> {
    const found = await this.fromStores(id, (store, key) => store.search(key, query, opts));
    if (found) return found;
    const messages = this.deps.runtime.messages(id);
    if (!messages) throw new ChatNotFoundError();
    const pattern = searchPattern(query);
    if (!pattern) throw new Error('q is required');
    const search = new TranscriptSearch(query, pattern);
    for (const entry of messages) if (opts.includeSidechains || !entry.isSidechain) search.add(entrySearchText(entry));
    return search.result();
  }

  // ---------- acting ----------

  /**
   * The provider a request runs on, refused with a 400 when it has no session driver, and the
   * capability gates: what the request asks for must be declared by that provider. Claude declares
   * them all, so nothing refuses today.
   */
  private gate(
    requested: ProviderId | undefined,
    options: Pick<ChatStartOptions, 'maxBudgetUsd' | 'permissionPrompts' | 'effort' | 'maxTurns' | 'maxThinkingTokens' | 'thinking' | 'resumeSessionAt'>,
    asks: { schema?: boolean; worktree?: boolean; fork?: boolean; interrupt?: boolean; setModel?: boolean } = {},
  ): ProviderId {
    if (options.effort !== undefined && options.effort !== null && !isEffort(options.effort)) throw new EffortRefusal();
    const whole = (n: unknown): boolean => typeof n === 'number' && Number.isInteger(n) && n >= 1;
    if (options.maxTurns !== undefined && !whole(options.maxTurns)) throw new StartOptionRefusal('maxTurns must be a whole number of at least 1');
    if (options.maxThinkingTokens !== undefined && !whole(options.maxThinkingTokens)) throw new StartOptionRefusal('maxThinkingTokens must be a whole number of at least 1');
    if (options.thinking !== undefined && options.thinking !== 'adaptive' && options.thinking !== 'disabled') throw new StartOptionRefusal('thinking must be adaptive or disabled');
    if (options.resumeSessionAt !== undefined && (typeof options.resumeSessionAt !== 'string' || !options.resumeSessionAt)) throw new StartOptionRefusal('resumeSessionAt must be a message id');
    const provider = this.deps.runtime.driverFor(requested).manifest.id;
    const has = new Set(this.deps.runtime.providers.capabilities(provider));
    const need = (capability: ProviderCapability, asked: boolean, what: string): void => {
      if (asked && !has.has(capability)) throw new CapabilityRefusal(provider, capability, what);
    };
    need('structuredOutput', asks.schema === true, 'A JSON schema');
    need('interrupt', asks.interrupt === true, 'An interrupt');
    need('setModel', asks.setModel === true, 'Switching the model');
    need('worktreeFlag', asks.worktree === true, 'A worktree');
    need('effort', options.effort !== undefined && options.effort !== null, 'An effort');
    need('budgetLimit', options.maxBudgetUsd !== undefined, 'A budget');
    need('interactivePermissions', options.permissionPrompts === 'host', 'Host prompts');
    need('fork', asks.fork === true, 'A fork');
    return provider;
  }

  /**
   * Starts a new chat. `onStart` hears of it in the same tick the process is spawned, before any of
   * its output can arrive: for a caller that has to tie the chat to something before it answers.
   */
  async create(
    body: NewChatRequest & Pick<NewChat, 'agent' | 'agentsFile' | 'systemPromptSnapshot' | 'uploads' | 'keepAlive' | 'confine' | 'purpose'> & { policy?: ToolPolicy },
    onStart?: (chat: ChatRuntime) => void,
    /** Only the core's own entry for the Claudio assistant passes it: a body sent to the API never makes a chat one */
    claudioAssistant?: ClaudioAssistantMarker,
    /** Only core's launch paths pass it, with the files already written: `null` is a run that is not guarded, absent leaves it to the project's opt-in */
    guards?: ChatGuardPlan | null,
    /** Only the OpenAI-compatible routes pass it: a body sent to `POST /chats` never makes an `api` chat */
    origin?: 'api',
    /** Only core's callers pass it (the OpenAI surface's stub server): one in a body is dropped, since an entry is a command to run */
    extraMcpServers?: Record<string, Record<string, unknown>>,
    /** Only the OpenAI-compatible routes pass it, for a chat that is not confined: kept to compare a continuation's values */
    apiAsked?: ApiChatPolicy,
    /** Only core's flow launch passes it: a flow run's row of the coordination table (`NewChat.meshRun`) */
    meshRun?: MeshRunRef,
  ): Promise<ChatSummary> {
    // The name before the rename is dropped too, so a stored or replayed old body cannot carry it in
    const {
      claudioAssistant: _sent,
      agentryAssistant: _legacy,
      guards: _plan,
      apiClient: _api,
      extraMcpServers: _servers,
      apiPolicy: _policy,
      apiAsked: _asked,
      apiAttachments: _files,
      meshRun: _meshRun,
      ...rest
    } = body as typeof body & {
      claudioAssistant?: unknown;
      agentryAssistant?: unknown;
      guards?: unknown;
      apiClient?: unknown;
      extraMcpServers?: unknown;
      apiPolicy?: unknown;
      apiAsked?: unknown;
      apiAttachments?: unknown;
      meshRun?: unknown;
    };
    // A workspace is reached by its id only, so only as a confined API chat: no folder may name one
    // Headless refuses a folder that is, holds or is inside the root; the full profile only one that
    // is or is inside it, since a person's own folder (~) may hold a root under ~/.config (D14)
    if (typeof rest.cwd === 'string') {
      const cwd = resolve(rest.cwd);
      const headless = this.deps.config.profile === 'headless';
      if (headless ? this.deps.workspaces?.overlaps(cwd) : this.deps.workspaces?.insideRoot(cwd)) {
        throw new ChatStartRefusal(
          headless ? 'cwd cannot be or hold a workspace folder: name the workspace with workspaceId' : 'cwd cannot be the workspaces root or inside a workspace folder: name the workspace with workspaceId',
          400,
        );
      }
    }
    if (rest.workspaceId !== undefined && typeof rest.workspaceId !== 'string') throw new ChatStartRefusal('workspaceId must be a workspace id', 400);
    // Every chat a request starts in headless and every chat in a workspace is a confined API chat
    // (D14, D8); a /v1 chat in the full profile without a workspace is not, so it keeps its tools
    if (rest.workspaceId !== undefined || (this.deps.config.profile === 'headless' && !claudioAssistant)) return this.createConfined(rest, onStart, origin, extraMcpServers);
    const marked = claudioAssistant ? { ...rest, claudioAssistant } : rest;
    const api = origin === 'api' ? { ...marked, apiClient: true as const } : marked;
    const withServers = extraMcpServers ? { ...api, extraMcpServers } : api;
    const request = origin === 'api' && apiAsked ? { ...withServers, apiAsked } : withServers;
    // Refused before anything is resolved or spawned: no driver is a 400, and so is a gate
    const provider = this.gate(request.provider, request, { schema: request.jsonSchema !== undefined && request.jsonSchema !== null, worktree: request.worktree !== undefined });
    // `--agents` reads the file it is given: only the definitions the flow writes, never a path a
    // request body names, since the API hands its body here as it came
    if (request.agentsFile !== undefined && dirname(resolve(request.agentsFile)) !== resolve(this.deps.config.dataDir, 'flow-agents')) {
      throw new Error('agentsFile is not a file Claudio wrote');
    }
    // For the same reason, each value of a confinement becomes a flag's argument only in its known shape
    if (request.confine !== undefined && !confinementShape(request.confine)) throw new Error('confine is not a set of tool names and setting sources');
    // Only its two lists: the folders a confinement adds are core's, for a confined API chat's own files
    if (request.confine) request.confine = { tools: request.confine.tools, settingSources: request.confine.settingSources };
    // `toolPreset: null` is how a request says it wants no preset, the default included
    const fallback = request.toolPreset === undefined && request.allowedTools === undefined ? this.deps.tools.presets.defaultPreset() : null;
    const picked = fallback ? { ...request, toolPreset: fallback.id } : request;
    const chosen = await this.deps.tools.resolve(picked, resolve(request.cwd ?? this.deps.config.workspaceDir), null);
    // What the request asked for is checked above and by the runtime's refusals; past that, a failure
    // is the server's, and answers as one
    let started: ChatRuntime;
    try {
      // Automated work states its policy beside the rules: a move translates it for the next provider
      const toolConfig: ChatToolConfig | undefined = request.policy
        ? { ...(chosen?.toolConfig ?? { preset: null, allowedTools: request.allowedTools ?? [], disallowedTools: request.disallowedTools ?? [], mcp: null }), policy: request.policy }
        : undefined;
      // A new chat thinks as hard as the guides recommend for its model; a provider without `effort` is passed none
      const effort = request.effort ?? recommendedEffort(request.model, 'chat') ?? undefined;
      const plan =
        guards !== undefined
          ? guards
          : ((await this.deps.guardsForChat?.(resolve(request.cwd ?? this.deps.config.workspaceDir), { policy: request.policy ?? null, confined: !!request.confine || !!claudioAssistant })) ?? null);
      started = this.deps.runtime.start({
        purpose: 'person',
        ...request,
        ...(effort ? { effort } : {}),
        ...chosen,
        ...(toolConfig ? { toolConfig } : {}),
        ...(plan ? { guards: plan } : {}),
        ...(meshRun ? { meshRun } : {}),
        provider,
      });
      onStart?.(started);
    } catch (err) {
      throw startFailure(err);
    }
    return this.require(started.id);
  }

  /**
   * Refuses a model the provider does not list (`400 model-unknown`): the CLI would start, answer
   * a synthetic "model not found" and leave the chat idle and healthy-looking (report §4.13). A
   * model is known by the option's value (the alias, `sonnet`), the id it resolves to, or an id a
   * chat on it reported, with or without the `[1m]` context suffix; `default` is the CLI's own
   * choice. A list the CLI cannot give (no CLI, a first start offline) checks nothing: the turn tells.
   * `POST /chats` asks it before `create`; the OpenAI surface checks the same list in its own shape.
   */
  async checkModel(asked: ProviderId | undefined, model: string): Promise<void> {
    const name = model.trim();
    if (!name || name === 'default' || !this.deps.modelsOf) return;
    let provider: ProviderId;
    try {
      provider = this.deps.runtime.driverFor(asked).manifest.id;
    } catch {
      // No driver for it: the start's own gate refuses it with its reason
      return;
    }
    const listed = await this.deps.modelsOf(provider);
    if (!listed.length) return;
    const bare = name.replace(/\[1m\]$/i, '');
    const found = listed.find((o) => [o.value, o.resolvedModel, ...(o.ids ?? [])].some((known) => known !== undefined && (known === name || known.replace(/\[1m\]$/i, '') === bare)));
    if (found && !found.disabled) return;
    if (found?.disabled) throw new ChatStartRefusal(`the model ${name} cannot run here${found.description ? `: ${found.description}` : ''}`, 400, 'model-unknown');
    const offered = listed.filter((o) => !o.disabled).map((o) => o.value);
    throw new ChatStartRefusal(`the model ${name} is not one this provider lists (${offered.join(', ')})`, 400, 'model-unknown');
  }

  /**
   * {@link checkModel} for a turn that continues chat `id` (`POST /chats/:id/resume` and `/fork`): its
   * provider is the chat's own when it has one, as `resume` and `fork` run it there, and the request's
   * only for a chat Claudio has not run. Asked by the routes, like the start's: Claudio's own
   * continuations (a flow member, the assistant, a compaction) run on models their starter chose.
   */
  async checkModelOf(id: string, asked: ProviderId | undefined, model: string): Promise<void> {
    const live = this.deps.runtime.get(id);
    // A chat nobody knows is a 404 whatever it names, as the resume or fork itself answers it
    if (!live && !(await this.summaryOf(id))) throw new ChatNotFoundError();
    await this.checkModel(live?.provider ?? asked, model);
  }

  /**
   * Starts a confined API chat (docs/plans/headless-image.md, D14): in its workspace or an existing
   * working directory, with the declared tools only, `dontAsk`, no MCP server but what core adds, no
   * credential for Claudio's API, and its `declared-tools` guard armed before the process starts. Its
   * policy is stored with it; the request's other options shape nothing else the chat can reach.
   */
  private async createConfined(
    request: NewChatRequest & Pick<NewChat, 'agent' | 'agentsFile' | 'systemPromptSnapshot' | 'uploads' | 'keepAlive' | 'confine' | 'purpose'> & { policy?: ToolPolicy; name?: string },
    onStart: ((chat: ChatRuntime) => void) | undefined,
    origin: 'api' | undefined,
    extraMcpServers: Record<string, Record<string, unknown>> | undefined,
  ): Promise<ChatSummary> {
    const provider = this.gate(request.provider, request, { schema: request.jsonSchema !== undefined && request.jsonSchema !== null });
    if (provider !== LEGACY_PROVIDER) throw new ChatStartRefusal('a confined API chat runs on Claude Code only', 400);
    if (request.agent !== undefined || request.agentsFile !== undefined || request.confine !== undefined) {
      throw new ChatStartRefusal('a confined API chat runs as no agent and under its own confinement', 400);
    }
    const workspaceId = request.workspaceId ?? null;
    let cwd: string;
    if (workspaceId !== null) {
      if (request.cwd !== undefined && request.cwd !== null) throw new ChatStartRefusal('cwd and workspaceId cannot both be given', 400);
      if (!this.deps.workspaces) throw new ChatStartRefusal(`workspace '${workspaceId}' does not exist`, 404, 'workspace-not-found');
      cwd = this.deps.workspaces.resolve(workspaceId);
    } else {
      cwd = resolve(request.cwd ?? this.deps.config.workspaceDir);
      if (!existsSync(cwd)) throw cwdMissing(cwd, null);
      // In headless the caller's token runs model turns and nothing else: a chat whose folder is, or
      // holds, Claudio's data or the CLI's sign-in would read with its file tools what the token cannot
      if (this.deps.config.profile === 'headless' && holdsSecrets(cwd, [this.deps.config.dataDir, this.deps.config.configDir])) {
        throw new ChatStartRefusal(`cwd cannot be or hold Claudio's data or the Claude configuration directory: ${cwd}`, 400);
      }
    }
    // The declared rules, or a stored preset's when it names one; neither is no tool at all (D14.8)
    let preset: ToolPreset | null = null;
    if (request.allowedTools === undefined && typeof request.toolPreset === 'string') {
      preset = this.deps.tools.presets.get(request.toolPreset) ?? null;
      if (!preset) throw new ChatStartRefusal(`tool preset '${request.toolPreset}' not found`, 404);
    }
    const declared = preset ? preset.allowedTools : declaredRules(request.allowedTools);
    const policy = apiChatPolicy(request, { workspaceId, allowedTools: declared, budgetUsd: this.deps.config.chatBudgetUsd });
    const attachments = this.deps.runtime.attachmentPaths(request.attachments ?? []);
    const guards = await this.declaredGuard({ policy, cwd, attachments });
    let started: ChatRuntime;
    try {
      const effort = request.effort ?? recommendedEffort(request.model, 'chat') ?? undefined;
      started = this.deps.runtime.start({
        prompt: request.prompt,
        ...(request.attachments ? { attachments: request.attachments } : {}),
        ...(request.name ? { name: request.name } : {}),
        ...(request.model ? { model: request.model } : {}),
        ...(effort ? { effort } : {}),
        ...(request.account !== undefined ? { account: request.account } : {}),
        ...(request.fallbackModel ? { fallbackModel: request.fallbackModel } : {}),
        ...(request.thinking ? { thinking: request.thinking } : {}),
        ...(request.maxThinkingTokens ? { maxThinkingTokens: request.maxThinkingTokens } : {}),
        ...(request.thinkingDisplay ? { thinkingDisplay: request.thinkingDisplay } : {}),
        ...(request.appendSystemPrompt ? { appendSystemPrompt: request.appendSystemPrompt } : {}),
        ...(request.systemPromptSnapshot ? { systemPromptSnapshot: request.systemPromptSnapshot } : {}),
        ...(request.keepAlive !== undefined ? { keepAlive: request.keepAlive } : {}),
        ...(policy.schema ? { jsonSchema: request.jsonSchema } : {}),
        ...(request.disallowedTools ? { disallowedTools: request.disallowedTools } : {}),
        purpose: request.purpose ?? 'person',
        provider,
        cwd,
        permissionMode: CONFINED_PERMISSION_MODE,
        allowedTools: policy.allowedTools,
        maxBudgetUsd: policy.maxBudgetUsd,
        ...(policy.maxTurns !== null ? { maxTurns: policy.maxTurns } : {}),
        toolConfig: { preset, allowedTools: policy.allowedTools, disallowedTools: request.disallowedTools ?? [], mcp: null },
        guards,
        apiPolicy: policy,
        api: false,
        uploads: false,
        ...(origin === 'api' ? { apiClient: true as const } : {}),
        // The seam of the `/v1` client-tool stub: the one server such a chat may load
        ...(extraMcpServers ? { extraMcpServers } : {}),
      });
      onStart?.(started);
    } catch (err) {
      throw startFailure(err);
    }
    if (workspaceId !== null) this.deps.workspaces?.touch(workspaceId);
    return this.require(started.id);
  }

  /** Arms a confined API chat's guard; a server without one refuses the chat rather than run it unguarded */
  private declaredGuard(request: DeclaredGuardRequest): Promise<ChatGuardPlan> {
    if (!this.deps.declaredGuard) throw new ChatStartRefusal('a confined API chat needs the guard, which is not available here', 409);
    return this.deps.declaredGuard(request);
  }

  /**
   * Continues a confined API chat on its stored policy, which no request changes: its workspace must
   * still be ready (`410` once it expired), its folder must exist (D9), and its guard is armed again
   * with the files it was given so far and the ones this turn attaches. Core's continuations (the
   * `/v1` cold resume, a compaction) come here; the REST API serves no resume of such a chat.
   */
  private async resumeConfined(id: string, chat: ChatSummary, policy: ApiChatPolicy, request: ResumeChatRequest, extras: ExecutionExtras): Promise<ChatSummary> {
    if (request.permissionMode !== undefined && request.permissionMode !== CONFINED_PERMISSION_MODE) {
      throw new ChatStartRefusal(`permissionMode must be ${CONFINED_PERMISSION_MODE} for a confined API chat`, 400);
    }
    const adoption = await this.adoptionOf(chat);
    if (policy.workspaceId !== null) {
      if (!this.deps.workspaces) throw cwdMissing(adoption.cwd, policy.workspaceId);
      this.deps.workspaces.resolve(policy.workspaceId);
    }
    if (!existsSync(adoption.cwd)) throw cwdMissing(adoption.cwd, policy.workspaceId);
    const attachments = [...this.deps.runtime.confinedFiles(id), ...this.deps.runtime.attachmentPaths(request.attachments ?? [])];
    const guards = await this.declaredGuard({ policy, cwd: adoption.cwd, attachments });
    this.deps.runtime.resume(
      id,
      {
        prompt: request.prompt,
        ...(request.attachments ? { attachments: request.attachments } : {}),
        ...(request.model ? { model: request.model } : {}),
        ...(request.effort ? { effort: request.effort } : {}),
        ...(request.account !== undefined ? { account: request.account } : {}),
        // Instructions, not policy: `/v1` restarts a process with the system prompt its request asks for
        ...(request.appendSystemPrompt !== undefined ? { appendSystemPrompt: request.appendSystemPrompt } : {}),
        provider: LEGACY_PROVIDER,
        guards,
        ...(extras.jsonSchema !== undefined && extras.jsonSchema !== null ? { jsonSchema: extras.jsonSchema } : {}),
        ...(extras.extraMcpServers !== undefined ? { extraMcpServers: extras.extraMcpServers } : {}),
        ...(extras.keepAlive !== undefined ? { keepAlive: extras.keepAlive } : {}),
        purpose: extras.purpose ?? 'person',
        ...(extras.housekeeping ? { housekeeping: extras.housekeeping } : {}),
      },
      adoption,
    );
    if (policy.workspaceId !== null) this.deps.workspaces?.touch(policy.workspaceId);
    return this.require(id);
  }

  /**
   * Sends a live chat a nudge: the text reaches the worker as its next user message, with no more
   * ceremony than that. It is for a chat whose process is up; anything else would start one, which
   * is what a message to a resumable chat is for, and a person should choose that knowing it. It goes
   * through the chat's sends in order, and says who it is from: a person's hint, or one nobody typed
   * (`supervisor`, `claudio`), which the agent is told is automatic and the page draws as a notice.
   */
  async hint(id: string, text: string, opts: { source?: ChatMessageSource; messageId?: string } = {}): Promise<ChatSummary> {
    const words = typeof text === 'string' ? text.trim() : '';
    if (!words) throw new Error('text is required');
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    const source = opts.source ?? 'person';
    // The Supervisor's own prefix lets the page say "Supervisor" rather than "Claudio" (D6)
    const prefix = source === 'person' ? CHAT_HINT_PREFIX : source === 'supervisor' ? SUPERVISOR_HINT_PREFIX : AUTO_HINT_PREFIX;
    await this.inOrder(id, () => {
      // Read when its turn in the order comes: a process that ended meanwhile is not started again for a nudge
      if (this.deps.runtime.get(id)?.pid == null) throw new ChatConflictError('The chat has no live process to nudge. Send it a message to continue it.', null);
      // Only a person's own hint keeps its mentions: one nobody typed is escaped (docs/decisions/escape-at-mentions.md)
      return this.deps.runtime.sendMessage(id, `${prefix}\n\n${source === 'person' ? words : escapeMentions(words)}`, [], opts.messageId, undefined, { source, words });
    });
    return this.require(id);
  }

  /**
   * Cancels a turn the chat's agent scheduled (`ChatScheduledFire`). The CLI keeps it in its process and
   * has no control request for it, so the agent is asked to remove it with its own tool, as the CLI's
   * docs tell a person to do (docs/scheduled-turns.md, "Cancelling"); the fire leaves the list when the
   * tool's result says it is gone. The message goes in order with the chat's others, and waits for a
   * running turn like any of them.
   */
  async cancelScheduled(id: string, jobId: string): Promise<ChatSummary> {
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    const fire = this.deps.runtime.markCancelling(id, jobId);
    if (!fire) throw new ChatConflictError('The chat has no scheduled turn by that id in its live process.', null);
    await this.inOrder(id, () => {
      if (this.deps.runtime.get(id)?.pid == null) throw new ChatConflictError('The chat has no live process: what its agent scheduled ended with it.', null);
      return this.deps.runtime.sendMessage(id, scheduleCancelText(fire), [], undefined, undefined, { source: 'claudio' });
    });
    return this.require(id);
  }

  /**
   * Stops one command a chat is running without ending its turn: the command's process tree is
   * killed, the CLI hands the agent that ran it a failed result for that call, and it goes on. That
   * agent is told who did it, since a bare exit status looks like the command's own crash: a person, or
   * Claudio on its own (`opts.source`), with `reason` as the why. A subagent's command is told to the
   * subagent ({@link tellSubagent}); the lead then sees only the notice row, never words in the second
   * person about a command it did not run.
   */
  async cancelCommand(id: string, toolUseId: string, request: CancelCommandRequest = {}, opts: { source?: ChatMessageSource } = {}): Promise<CancelCommandResult> {
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    let cancelled: { command: string; processes: number; parentToolUseId?: string };
    try {
      cancelled = this.deps.runtime.cancelCommand(id, toolUseId);
    } catch (err) {
      throw new ChatConflictError(errorMessage(err), null);
    }
    const reason = request?.reason?.trim();
    const byPerson = (opts.source ?? 'person') === 'person';
    const prefix = byPerson ? CANCEL_NOTICE_PREFIX : AUTO_CANCEL_NOTICE_PREFIX;
    const parent = cancelled.parentToolUseId;
    this.deps.runtime.notice(id, `${prefix} \`${cancelled.command.slice(0, 120)}\`${reason ? `: ${reason}` : '.'}`, { toolUseId, ...(parent ? { parentToolUseId: parent } : {}) });
    // The command is the agent's own words, and a reason nobody typed is the Supervisor's: neither keeps a mention
    const said = reason && !byPerson ? escapeMentions(reason) : reason;
    const words = `${prefix} \`${escapeMentions(cancelled.command.slice(0, 200))}\` while it was running${said ? `: ${said}${/[.!?]$/.test(said) ? '' : '.'}` : '.'} It did not fail by itself.`;
    // Claudio's words either way: the page shows the notice, not a message of the person's to hurry
    const source: ChatMessageSource = byPerson ? 'claudio' : (opts.source ?? 'claudio');
    try {
      if (parent) await this.tellSubagent(id, parent, words, source, byPerson ? 'person' : 'supervisor');
      else await this.inOrder(id, () => this.deps.runtime.sendMessage(id, words, [], undefined, undefined, { source }));
    } catch {
      // the process went with it: there is nobody left to tell
    }
    return { toolUseId, command: cancelled.command, processes: cancelled.processes };
  }

  /**
   * Words for the subagent a lead's `Agent` call `parent` launched: straight to it when the chat's bridge
   * can carry them ({@link messageAgent}), else through the lead framed as a relay for that subagent
   * ({@link relay}), which the lead passes on with `SendMessage` and the page draws as a system row.
   */
  private async tellSubagent(id: string, parent: string, words: string, source: ChatMessageSource, relayAs: 'person' | 'supervisor'): Promise<void> {
    const sub = this.deps.runtime.subagentOf(id, parent);
    if (sub?.agentId && sub.status !== 'stopped' && this.deps.runtime.bridged(id)) {
      try {
        await this.messageAgent(id, sub.agentId, words, { source });
        return;
      } catch {
        // Refused up front: the lead can still pass it on
      }
    }
    await this.relay(id, { name: sub?.description ?? '', ...(sub?.agentId ? { agentId: sub.agentId } : {}) }, words, { source: relayAs });
  }

  /** Sends one foreground call of the running turn to the background, so the agent reads what waits ("Send to background and deliver"). */
  async backgroundCall(id: string, toolUseId: string): Promise<ChatSummary> {
    await this.deps.runtime.backgroundCall(id, toolUseId);
    return this.require(id);
  }

  /**
   * Writes to one subagent of a live chat, straight, through the chat's `claudio-bridge` mod
   * (docs/agent-messages.md): the lead does not see it. The subagent reads who wrote it from the
   * frame, a person or Claudio, since the CLI calls every such message the coordinator's. Refused up
   * front when the chat has no live process (nothing would carry it), when the subagent is unknown,
   * and when the person stopped it (the CLI does not resume those); a finished one is accepted,
   * because the send resumes it. Goes through the chat's sends in order, like `hint`.
   */
  async messageAgent(id: string, agentId: string, text: string, opts: { source?: ChatMessageSource } = {}): Promise<SubagentMessageReceipt> {
    const words = typeof text === 'string' ? text.trim() : '';
    if (!words) throw new Error('text is required');
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    const source = opts.source ?? 'person';
    return this.inOrder(id, async () => {
      if (!this.deps.runtime.live(id)) throw new ChatConflictError('The chat has no live process to carry a message to its subagent.', null);
      if (!this.deps.runtime.bridged(id)) throw new ChatConflictError("This chat's run cannot carry a message to one of its subagents.", null);
      const target = await this.agentTarget(id, agentId);
      if (!target) throw new NotFoundError('this chat has no subagent with that id');
      if (target.status === 'stopped') throw new AgentMessageRefusal('You stopped this subagent, and a stopped subagent cannot be resumed.', 409, 'agent-stopped');
      // The Supervisor's own prefix lets the subagent's row say "Supervisor" rather than "Claudio"
      const prefix = source === 'person' ? AGENT_MESSAGE_PERSON_PREFIX : source === 'supervisor' ? AGENT_MESSAGE_SUPERVISOR_PREFIX : AGENT_MESSAGE_AUTO_PREFIX;
      return this.deps.runtime.agentMessages.write(id, target.agentId, { words, text: `${prefix}\n\n${source === 'person' ? words : escapeMentions(words)}`, source });
    });
  }

  /**
   * Words for one subagent handed to the chat's lead, which passes them on with `SendMessage`: the way
   * left when the chat's bridge cannot carry them straight ("Send through the lead"). The lead reads
   * them framed by who wrote them (`relayToSubagent`), and the page draws them as a system row, not as
   * the person's hint. Refused like `messageAgent` (no live process, unknown or stopped subagent), but
   * not for a run without the bridge: that is what the lead is for. A subagent whose agent id is not
   * known yet is still named by its description.
   */
  async relayToAgent(id: string, agentId: string, text: string, opts: { source?: Extract<ChatMessageSource, 'person' | 'supervisor'> } = {}): Promise<SubagentMessageReceipt> {
    const words = typeof text === 'string' ? text.trim() : '';
    if (!words) throw new Error('text is required');
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    const live = this.deps.runtime.subagentOf(id, agentId);
    const found = live ? null : (await this.subagents(id)).find((sub) => sub.id === agentId);
    if (!live && !found) throw new NotFoundError('this chat has no subagent with that id');
    if ((live?.status ?? found?.status) === 'stopped') throw new AgentMessageRefusal('You stopped this subagent, and a stopped subagent cannot be resumed.', 409, 'agent-stopped');
    const target: RelayTarget = { name: live?.description ?? found?.description ?? '', ...((live?.agentId ?? found?.id) ? { agentId: live?.agentId ?? found?.id } : {}) };
    const receipt = await this.relay(id, target, words, opts);
    return { id: receipt.id, state: receipt.taken === 'held' ? 'held' : 'written' };
  }

  /**
   * Hands the lead a message to pass on to one of its subagents, through the chat's sends in order like
   * `hint`, recorded as the person's or the Supervisor's with their bare words. The Supervisor's
   * fallback when it cannot write to a stuck subagent straight comes here too (D7).
   */
  async relay(id: string, target: RelayTarget, words: string, opts: { source?: Extract<ChatMessageSource, 'person' | 'supervisor'> } = {}): Promise<ChatMessageReceipt> {
    const said = words.trim();
    if (!said) throw new Error('text is required');
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    const source = opts.source ?? 'person';
    return this.inOrder(id, () => {
      // Read when its turn in the order comes: a process that ended meanwhile is not started again for a relay
      if (this.deps.runtime.get(id)?.pid == null) throw new ChatConflictError('The chat has no live process to pass the message on.', null);
      // The subagent's name is its lead's words; the words are the person's own only when a person sent them
      const framed = relayToSubagent(source, { ...target, name: escapeMentions(target.name) }, source === 'person' ? said : escapeMentions(said));
      return this.deps.runtime.sendMessage(id, framed, [], undefined, undefined, { source, words: said });
    });
  }

  /**
   * The CLI's agent id of one subagent and how it stands, from the live branches first (by agent id
   * or by the tool call that launched it), else from the transcript's own files. A subagent whose
   * agent id is not known yet cannot be addressed: the mod sends by agent id.
   */
  private async agentTarget(id: string, agentId: string): Promise<{ agentId: string; status: string } | null> {
    const live = this.deps.runtime.subagentOf(id, agentId);
    if (live?.agentId) return { agentId: live.agentId, status: live.status };
    if (live) return null;
    const found = (await this.subagents(id)).find((sub) => sub.id === agentId);
    return found ? { agentId: found.id, status: found.status } : null;
  }

  /** Takes back a message to a subagent its bridge has not taken, or dismisses a lost one; 409 `taken` once taken */
  withdrawAgentMessage(id: string, agentId: string, messageId: string): SubagentMessageReceipt {
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    return this.deps.runtime.agentMessages.withdraw(id, agentId, messageId);
  }

  /** The bridge's long poll (`GET /chats/:id/bridge/next`): `wait` seconds at most, bounded */
  bridgeNext(id: string, waitS: number, signal?: AbortSignal): Promise<BridgeNextResponse> {
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    const wait = Number.isFinite(waitS) ? Math.max(0, Math.min(BRIDGE_WAIT_MAX_S, waitS)) : 0;
    return this.deps.runtime.agentMessages.next(id, wait, signal);
  }

  /** What `$.session.send` answered for one message; a report for a message not taken from this chat counts for nothing */
  bridgeReport(id: string, messageId: string, report: BridgeReport): boolean {
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    return this.deps.runtime.agentMessages.report(id, messageId, report);
  }

  /** Withdraws a message the agent has not read yet; 409 once it has. */
  async cancelMessage(id: string, messageId: string): Promise<ChatSummary> {
    await this.deps.runtime.cancelMessage(id, messageId);
    return this.require(id);
  }

  /**
   * Continues a chat in place. Whether that may be done is decided here, now, from a fresh read of
   * what holds the session — the CLI's own list and the process table — and not from what a client
   * last saw: a chat a terminal opened a second ago is closed to this, and one nobody holds any
   * more, even if it was born in a terminal, is adopted.
   */
  async resume(id: string, body: ResumeChatRequest, extras: ExecutionExtras = {}): Promise<ChatSummary> {
    // A plan is core's to hand over, in `extras`; one in a body is dropped
    const { guards: _plan, extraMcpServers: _servers, ...request } = body as ResumeChatRequest & { guards?: unknown; extraMcpServers?: unknown };
    const chat = await this.summaryOf(id, true);
    if (!chat) throw new ChatNotFoundError();
    if (chat.origin === 'internal') throw new ChatConflictError('This chat is housekeeping and keeps no transcript to resume.', null);
    if (chat.control.mode === 'readOnly') throw new ChatConflictError(chat.control.reason, chat.control.action);
    if (chat.control.mode === 'interactive') throw new ChatConflictError('This chat already has a live execution: send it a message instead.', null);
    const policy = this.deps.runtime.get(id)?.policy;
    if (policy) return this.resumeConfined(id, chat, policy, request, extras);
    const provider = this.gate(this.deps.runtime.get(id)?.provider ?? request.provider, request, { schema: extras.jsonSchema !== undefined && extras.jsonSchema !== null });
    const adoption = await this.adoptionOf(chat);
    // A person continuing a chat a member ran gets a chat again: none of the run's rules, and the
    // tools a new chat would get, since the member's allow list is not theirs to inherit
    const handBack = !extras.agent && (this.deps.memberChat?.(id) ?? false);
    const fallback = handBack && request.toolPreset === undefined && request.allowedTools === undefined ? this.deps.tools.presets.defaultPreset() : null;
    const picked = fallback ? { ...request, toolPreset: fallback.id } : request;
    const chosen = await this.deps.tools.resolve(picked, adoption.cwd, handBack ? null : (this.deps.runtime.get(id)?.tools ?? null));
    // A person's own turn is guarded by the project's opt-in; a starter that ran guarded (or not) says so itself
    const live = this.deps.runtime.get(id);
    const guards =
      extras.guards !== undefined
        ? extras.guards
        : live?.claudioAssistant
          ? null
          : ((await this.deps.guardsForChat?.(adoption.cwd, { policy: live?.tools?.policy ?? null, confined: !!extras.confine })) ?? null);
    this.deps.runtime.resume(
      id,
      {
        ...request,
        ...chosen,
        provider,
        guards,
        agent: extras.agent ?? null,
        agentsFile: extras.agentsFile ?? null,
        jsonSchema: extras.jsonSchema ?? null,
        systemPromptSnapshot: extras.systemPromptSnapshot ?? null,
        uploads: extras.uploads ?? null,
        confine: extras.confine ?? null,
        extraMcpServers: extras.extraMcpServers ?? null,
        ...(extras.keepAlive !== undefined ? { keepAlive: extras.keepAlive } : {}),
        // A starter says what its execution is for; a person's own turn is theirs
        purpose: extras.purpose ?? 'person',
        ...(extras.housekeeping ? { housekeeping: extras.housekeeping } : {}),
        ...(handBack ? { handBack } : {}),
      },
      adoption,
    );
    if (request.resumeSessionAt && !extras.agent) this.deps.rewound?.(chat, request.resumeSessionAt);
    return this.require(id);
  }

  /**
   * Continues a chat in a copy, which is a new chat that records where it came from. The copy runs
   * with the source's tools and servers unless the request picks others: it carries on the same
   * work, and a fork that quietly gained tools the source was denied would be a way around them.
   * The rules of a flow or assistant run were never the person's, though: a copy of such a chat is
   * handed back as `resume` hands it back, with the mode and tools a new chat gets.
   */
  async fork(id: string, body: ForkChatRequest): Promise<ChatSummary> {
    const { guards: _plan, ...request } = body as ForkChatRequest & { guards?: unknown };
    const chat = await this.summaryOf(id);
    if (!chat) throw new ChatNotFoundError();
    if (chat.origin === 'internal') throw new ChatConflictError('This chat is housekeeping and keeps no transcript to fork.', null);
    if (this.deps.runtime.get(id)?.policy) throw new ChatConflictError('A confined API chat cannot be forked: start a new chat with the policy it needs.', null);
    const provider = this.gate(this.deps.runtime.get(id)?.provider ?? request.provider, request, { fork: true });
    const adoption = await this.adoptionOf(chat);
    const handBack = this.deps.memberChat?.(id) ?? false;
    const fallback = handBack && request.toolPreset === undefined && request.allowedTools === undefined ? this.deps.tools.presets.defaultPreset() : null;
    const picked = fallback ? { ...request, toolPreset: fallback.id } : request;
    const chosen = handBack
      ? await this.deps.tools.resolve(picked, adoption.cwd, null)
      : await this.deps.tools.resolve(request, adoption.cwd, this.deps.runtime.get(id)?.tools ?? null, { fresh: true });
    // A fork of the assistant is the assistant, which is never guarded
    const guards = this.deps.runtime.get(id)?.claudioAssistant ? null : ((await this.deps.guardsForChat?.(adoption.cwd)) ?? null);
    const forked = this.deps.runtime.fork(id, { ...request, ...chosen, provider, guards, purpose: 'person', ...(handBack ? { handBack } : {}) }, adoption);
    return this.require(forked.id);
  }

  /**
   * Continues here a chat of another of my devices, from its copy staged in the CLI's projects folder
   * (docs/plans/chats-across-devices.md, D6): today's fork, run as a **new** chat here would be. The
   * origin's permission mode, tools, servers, account and guards never travel: a device's loosened
   * guard stays on it. Only the person's choices in the dialog and the origin's model (when this
   * device lists it) shape the run.
   */
  async continueCopy(sourceId: string, body: ContinueCopyRequest, copy: ForkFromCopy): Promise<ChatSummary> {
    const provider = this.gate(undefined, body.effort !== undefined ? { effort: body.effort } : {}, { fork: true });
    if (body.model !== undefined) await this.checkModel(provider, body.model);
    let model = body.model;
    if (model === undefined && body.originModel) {
      // The origin's model is a fact about another machine: kept when this one offers it, else the default
      model = await this.checkModel(provider, body.originModel).then(
        () => body.originModel ?? undefined,
        () => undefined,
      );
    }
    const fallback = this.deps.tools.presets.defaultPreset();
    const chosen = await this.deps.tools.resolve(fallback ? { toolPreset: fallback.id } : {}, body.cwd, null);
    const guards = (await this.deps.guardsForChat?.(body.cwd)) ?? null;
    let forked: ChatRuntime;
    try {
      forked = this.deps.runtime.fork(
        sourceId,
        {
          prompt: body.prompt,
          ...(body.attachments?.length ? { attachments: body.attachments } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(body.effort !== undefined ? { effort: body.effort } : {}),
          ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
          ...chosen,
          provider,
          guards,
          purpose: 'person',
        },
        { cwd: body.cwd, name: body.title, model: model ?? null },
        copy,
      );
    } catch (err) {
      throw startFailure(err);
    }
    return this.require(forked.id);
  }

  /**
   * Where the CLI has to be started to find the session: the directory it began in, which is where
   * its transcript is filed, not the worktree it may have moved into since.
   */
  private async adoptionOf(chat: ChatSummary): Promise<AdoptedChat> {
    const transcript = await this.deps.sessions.summary(chat.id).catch(() => null);
    return { cwd: this.deps.runtime.get(chat.id)?.cwd ?? transcript?.projectPath ?? chat.cwd, name: chat.title.slice(0, 60), model: chat.model };
  }

  /**
   * A message to a chat with a live execution, answered with how it was taken and the id it goes by.
   * Sends to one chat go one at a time: the gate reads the chat's state before writing, and two
   * requests resolving that read in either order used to reach the agent in the other order.
   */
  async send(id: string, request: ChatMessageRequest): Promise<ChatMessageResponse> {
    if (request.id !== undefined && (typeof request.id !== 'string' || !UUID_RE.test(request.id))) throw new Error('id must be a UUID');
    const message = await this.inOrder(id, async () => {
      const chat = await this.summaryForSend(id);
      if (!chat) throw new ChatNotFoundError();
      if (chat.control.mode !== 'interactive') {
        throw new ChatConflictError(chat.control.mode === 'readOnly' ? chat.control.reason : 'This chat has no live execution: resume it to continue.', chat.control.mode === 'readOnly' ? chat.control.action : null);
      }
      const typed = this.deps.typedCompact && TYPED_COMPACT.test((request.text ?? '').trim()) && !request.attachments?.length ? await this.deps.typedCompact(id, request) : null;
      return typed ?? this.deps.runtime.sendMessage(id, request.text ?? '', request.attachments ?? [], request.id);
    });
    return { ...(await this.requireForSend(id)), message };
  }

  /**
   * Runs one write into the chat after the ones already under way, whoever asked for them: a
   * person's message, a hint or a notice reaches the agent in the order it was sent.
   */
  private inOrder<T>(id: string, write: () => T | Promise<T>): Promise<T> {
    const before = this.sending.get(id) ?? Promise.resolve();
    const turn = before.then(write);
    const settled = turn.then(
      () => undefined,
      () => undefined,
    );
    this.sending.set(id, settled);
    void settled.then(() => {
      if (this.sending.get(id) === settled) this.sending.delete(id);
    });
    return turn;
  }

  /**
   * Stops what is working on a chat: the execution Claudio runs, or, for a session the CLI itself
   * holds in the background, the CLI's own `stop`, which keeps the conversation resumable.
   */
  async stop(id: string): Promise<ChatSummary> {
    const runtime = this.deps.runtime.get(id);
    if (runtime && (runtime.pid !== null || this.deps.runtime.strays().some((s) => s.chatId === id))) {
      this.deps.runtime.stop(id);
    } else {
      const cli = (await this.cliSessions(true)).find((c) => c.sessionId === id && c.live);
      if (!cli) throw new Error('nothing is running on this chat');
      await stopBackgroundSession(this.deps.config, id);
      this.forgetHolders();
    }
    return this.require(id);
  }

  /** Ends the running turn; with `messageId`, only while that message still waits in the agent's queue ("Send now"). */
  async interrupt(id: string, request: ChatInterruptRequest = {}): Promise<ChatSummary> {
    const { messageId } = request;
    if (messageId !== undefined && typeof messageId !== 'string') throw new Error('messageId must be a string');
    this.gate(this.deps.runtime.get(id)?.provider, {}, { interrupt: true });
    // A message the agent has already read is refused with 409: its "Send now" would cut the turn answering it
    await this.deps.runtime.interrupt(id, messageId);
    return this.require(id);
  }

  async updateSettings(id: string, update: ChatSettingsUpdate): Promise<ChatSummary> {
    if (update.model !== undefined) this.gate(this.deps.runtime.get(id)?.provider, {}, { setModel: true });
    await this.deps.runtime.updateSettings(id, update);
    return this.require(id);
  }

  /** Moves a chat to another account on a person's request; `pending` while the running turn has to end first. */
  async switchAccount(id: string, accountId: string, actor: string, opts: { once?: boolean } = {}): Promise<{ chat: ChatSummary; pending: boolean }> {
    const { pending } = await this.deps.runtime.switchAccount(id, accountId, actor, opts);
    return { chat: await this.require(id), pending };
  }

  /**
   * The MCP servers of the chat's live process; `live: false` when no process of ours runs it, and
   * while a turn has run for more than {@link MCP_BUSY_MS}: the CLI answers a control request only
   * between its own steps, so asking then held the request for as long as a step took (seconds,
   * once fifteen), and the page asks on most of the chat's events.
   */
  mcpServers(id: string): Promise<ChatMcpServers> {
    return this.deps.runtime.mcpServers(id, { ask: !this.busyFor(id, MCP_BUSY_MS) });
  }

  /** Whether the chat's live process has been in one turn for longer than `ms`, from the status its own events record. */
  private busyFor(id: string, ms: number): boolean {
    const runtime = this.deps.runtime.get(id);
    if (runtime?.status !== 'busy') return false;
    const events = this.deps.runtime.events(id);
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event?.kind === 'status') return event.status === 'busy' && Date.now() - Date.parse(event.ts) > ms;
    }
    // Its status change is older than the events kept: the turn is a long one
    return true;
  }

  /** Switches one MCP server of the live process; the CLI keeps the choice for the chat's folder. */
  async toggleMcpServer(id: string, name: string, enabled: boolean): Promise<ChatMcpServers> {
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    return this.deps.runtime.toggleMcpServer(id, name, enabled);
  }

  /** Switches Claudio's own MCP server in the live process, and keeps the choice on the chat for its next processes. */
  async setClaudioMcp(id: string, enabled: boolean): Promise<ChatMcpServers> {
    if (!this.deps.runtime.get(id)) throw new ChatNotFoundError();
    return this.deps.runtime.setClaudioMcp(id, enabled);
  }

  /** Deletes the chat: its transcript and sidecar files, and Claudio's record of it. */
  async remove(id: string): Promise<void> {
    if (!(await this.summaryOf(id, true))) throw new ChatNotFoundError();
    if (await this.liveIn(id)) throw new ChatConflictError('Something is running on this chat: stop it before deleting.', null);
    // Only Claude's transcript is Claudio's to delete: another vendor's history stays where its
    // CLI keeps it, and Claudio's own rows go with the chat's record
    if ((this.deps.runtime.get(id)?.provider ?? LEGACY_PROVIDER) === LEGACY_PROVIDER) {
      await this.deps.sessions.deleteSession(id).catch((err: unknown) => {
        // A chat that never wrote a transcript has only Claudio's record to delete
        if (!(err instanceof Error && /not found/.test(err.message))) throw err;
      });
    }
    this.deps.runtime.remove(id);
  }

  /** Terminal output of a background session, which only the CLI itself keeps. */
  /** The live chats' processes, as the resource report groups them; see system-load.ts */
  livePids(): Array<{ chatId: string; pid: number }> {
    return this.deps.runtime.livePids();
  }

  logs(id: string): Promise<string> {
    return backgroundLogs(this.deps.config, id);
  }

  private async requireForSend(id: string): Promise<ChatSummary> {
    const chat = await this.summaryForSend(id);
    if (!chat) throw new ChatNotFoundError();
    return chat;
  }

  private async require(id: string): Promise<ChatSummary> {
    const chat = await this.summaryOf(id);
    if (!chat) throw new ChatNotFoundError();
    return chat;
  }

  // ---------- live stream ----------

  subscribe(id: string, listener: (event: RunEvent) => void): () => void {
    return this.deps.runtime.subscribe(id, listener);
  }

  events(id: string, sinceSeq = 0): RunEvent[] {
    return this.deps.runtime.events(id, sinceSeq);
  }

  /** The block being written right now, whole, for a subscriber that joined in the middle of it. */
  partialSnapshot(id: string): RunEvent | null {
    return this.deps.runtime.partialSnapshot(id);
  }

  /** Whether Claudio has a live stream for the chat to follow. */
  streams(id: string): boolean {
    return this.deps.runtime.get(id) !== null;
  }

  // ---------- branches ----------

  /**
   * What a chat delegated. A chat Claudio has a process on reports from its live stream: the
   * freshest, and the only source for one whose transcript is not kept. Everything else comes from
   * the files the CLI writes beside the transcript, which is also what shows a chat started from a
   * terminal, whose stream Claudio never sees, and one that ended, whose in-memory lists a restart
   * empties. `live` says whether something is still around for its work to be running in.
   *
   * A live chat's workflows need both: the stream only has the runs of its current process, under
   * the task id, while the files have the runs of earlier ones and the `wf_…` id an agent's
   * transcript is filed under.
   */
  private async branchFacts(id: string, runtime: ChatRuntime | null, live: boolean): Promise<BranchFacts> {
    if (runtime && runtime.pid !== null) {
      const needsOwners = runtime.backgroundTasks.some((t) => t.fromSubagent && !t.ownerAgentId);
      const [owners, onDisk] = await Promise.all([
        needsOwners ? this.deps.sessions.taskOwners(id) : null,
        this.deps.sessions.workflows(id, false).catch(() => []),
      ]);
      return {
        subagents: runtime.subagents,
        workflows: mergeLiveWorkflows(runtime.workflows, onDisk, runtime.processStartedAt ?? null),
        // Only a subagent's own transcript says which subagent launched a task
        tasks: runtime.backgroundTasks.map((t) => {
          const owner = t.ownerAgentId ?? (t.fromSubagent ? owners?.get(t.id) : undefined);
          return { ...t, sessionId: t.sessionId ?? id, ...(owner ? { ownerAgentId: owner } : {}) };
        }),
      };
    }
    const { sessions } = this.deps;
    const [subagents, tasks, workflows] = await Promise.all([
      sessions.subagents(id, live).catch(() => []),
      sessions.backgroundTasks(id, live).catch(() => []),
      sessions.workflows(id, live).catch(() => []),
    ]);
    return { subagents, tasks, workflows };
  }

  private async liveIn(id: string): Promise<boolean> {
    if (this.deps.runtime.get(id)?.pid != null) return true;
    return (await this.cliSessions()).some((c) => c.sessionId === id && c.live);
  }

  /**
   * Who holds which session right now, as one string that changes when a terminal's process comes
   * or goes. Nothing is written to disk when it goes, so whoever follows the feed compares this.
   */
  async holdersKey(): Promise<string> {
    const cli = (await this.cliSessions()).filter((c) => c.live).map((c) => `${c.sessionId}:${c.pid}`);
    return [...cli, ...recentStreamJsonProcesses().map((p) => String(p.pid))].sort().join(',');
  }

  async subagents(id: string): Promise<ChatSubagentEntry[]> {
    return (await this.entriesOf([id])).subagents;
  }

  async backgroundTasks(id: string): Promise<ChatBackgroundTaskEntry[]> {
    return (await this.entriesOf([id])).tasks;
  }

  async workflows(id: string): Promise<ChatWorkflowEntry[]> {
    return (await this.entriesOf([id])).workflows;
  }

  private async entriesOf(ids: string[]) {
    // Gathered once for every chat: each would otherwise read the CLI's list and the process table
    const facts = await this.facts(false, false);
    const per = await Promise.all(
      ids.map(async (id) => {
        const runtime = this.deps.runtime.get(id);
        const summary = await this.summaryWith(id, facts);
        if (!summary) throw new ChatNotFoundError();
        const ref = refFrom(summary);
        const children = toChildren(await this.branchFacts(id, runtime, summary.alive), id, summary.alive ? undefined : endedAtOf(summary));
        return { ref, children };
      }),
    );
    const byRunning = (a: { status: string; startedAt: string }, b: { status: string; startedAt: string }) =>
      Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt.localeCompare(a.startedAt);
    return {
      subagents: per.flatMap(({ ref, children }) => children.subagents.map((s) => ({ ...s, chat: ref }))).sort(byRunning),
      // A command a subagent launched is listed under the subagent too; the inbox wants every one of them
      tasks: per
        .flatMap(({ ref, children }) => [...children.backgroundTasks, ...children.subagents.flatMap((s) => s.tasks)].map((t) => ({ ...t, chat: ref })))
        .sort(byRunning),
      workflows: per.flatMap(({ ref, children }) => children.workflows.map((w) => ({ ...w, chat: ref }))).sort(byRunning),
    };
  }

  /**
   * The chats whose delegated work is read for the aggregates: every one with a process, the
   * recently ended ones of Claudio, the terminal sessions live now and the recent ended ones of
   * those. Every list and every count reads through here, so no screen can show work another misses.
   */
  private async activityChats(): Promise<string[]> {
    const runtimes = this.deps.runtime.list();
    const ids = new Set<string>();
    for (const r of runtimes) if (r.pid !== null) ids.add(r.id);
    for (const r of runtimes.filter((x) => x.pid === null && x.origin !== 'internal').slice(0, RECENT_ENDED_CHATS)) ids.add(r.id);
    const owned = new Set(runtimes.map((r) => r.id));
    for (const c of await this.cliSessions()) if (c.live && !owned.has(c.sessionId)) ids.add(c.sessionId);
    const since = new Date(Date.now() - RECENT_ENDED_WINDOW_MS).toISOString();
    const recent = (await this.deps.sessions.listSessions()).filter((s) => !ids.has(s.id) && !owned.has(s.id) && (s.updatedAt ?? '') >= since);
    for (const s of recent.slice(0, RECENT_ENDED_EXTERNAL)) ids.add(s.id);
    return [...ids];
  }

  /** Everything every chat delegated, read in one pass for whoever needs more than one kind of it. */
  async allActivity(): Promise<{ tasks: ChatBackgroundTaskEntry[]; subagents: ChatSubagentEntry[]; workflows: ChatWorkflowEntry[] }> {
    return this.entriesOf(await this.activityChats());
  }

  /**
   * How many background commands, subagents and workflows run now, as the inbox counts them. Only a
   * live session has running work: a process of ours reports it on its stream, which the runtime
   * holds, so nothing is read for it; a terminal's session streams nothing to Claudio, so its files
   * are read, as the inbox reads them. An ended chat's branches are all stopped and cost nothing.
   */
  async runningCounts(): Promise<RunningCounts> {
    const runtimes = this.deps.runtime.list();
    const own = runtimes.filter((r) => r.pid !== null);
    const children = own.map((r) =>
      toChildren({ subagents: r.subagents, tasks: r.backgroundTasks.map((t) => ({ ...t, sessionId: t.sessionId ?? r.id })), workflows: r.workflows ?? [] }, r.id),
    );
    const owned = new Set(runtimes.map((r) => r.id));
    const foreign = (await this.cliSessions()).filter((c) => c.live && !owned.has(c.sessionId)).map((c) => c.sessionId);
    const counts = countRunning(children);
    // One at a time, so a session that has not written its transcript yet costs only its own count
    for (const theirs of await Promise.all(foreign.map((id) => this.entriesOf([id]).catch(() => null)))) {
      if (!theirs) continue;
      counts.backgroundTasks += theirs.tasks.filter((t) => t.status === 'running').length;
      counts.subagents += theirs.subagents.filter((s) => s.status === 'running').length;
      counts.workflows += theirs.workflows.filter((w) => w.status === 'running').length;
    }
    return counts;
  }

  /** Background commands of every chat, running ones first: the inbox sees a hung one wherever it is. */
  async allBackgroundTasks(): Promise<ChatBackgroundTaskEntry[]> {
    return (await this.allActivity()).tasks;
  }

  async allSubagents(): Promise<ChatSubagentEntry[]> {
    return (await this.allActivity()).subagents;
  }

  async allWorkflows(): Promise<ChatWorkflowEntry[]> {
    return (await this.allActivity()).workflows;
  }

  // ---------- what a chat's branches wrote ----------

  taskOutput(id: string, taskId: string, opts: { offset?: number } = {}): Promise<BackgroundTaskOutput> {
    return this.deps.sessions.taskOutput(id, taskId, opts);
  }

  /**
   * An image or a document one of the chat's tools gave back, or one of its subagents' (`agentId`,
   * and `workflowId` for a workflow's agent); null when there is none. The stream announces a result
   * before the CLI has written its line, so a chat with a live process is given a moment to write it.
   */
  async toolMedia(id: string, toolUseId: string, index: number, opts: { agentId?: string; workflowId?: string } = {}): Promise<ToolMedia | null> {
    const where = { ...(opts.agentId !== undefined ? { agentId: opts.agentId } : {}), ...(opts.workflowId !== undefined ? { runId: opts.workflowId } : {}) };
    for (let attempt = 1; ; attempt++) {
      const media = await this.deps.sessions.toolMedia(id, toolUseId, index, where);
      if (media || attempt === MEDIA_READS || this.deps.runtime.get(id)?.pid == null) return media;
      await sleep(MEDIA_WAIT_MS);
    }
  }

  /** A subagent's whole conversation; with `workflowId`, a workflow agent's. */
  async agentTranscript(id: string, agentId: string, opts: { workflowId?: string; after?: number } = {}): Promise<AgentTranscript | null> {
    const live = await this.liveIn(id);
    const transcript = await this.deps.sessions.agentTranscript(id, agentId, {
      ...(opts.workflowId !== undefined ? { runId: opts.workflowId } : {}),
      ...(opts.after !== undefined ? { after: opts.after } : {}),
      live,
    });
    if (!transcript) return null;
    // The panel says what the strip says: the status of the same branch, from the same facts
    const runtime = this.deps.runtime.get(id);
    const summary = await this.summaryWith(id, await this.facts(false, false));
    const children = toChildren(await this.branchFacts(id, runtime, live), id, summary && !summary.alive ? endedAtOf(summary) : undefined);
    const workflow = opts.workflowId !== undefined ? children.workflows.find((w) => w.id === opts.workflowId) : undefined;
    const branch = workflow ? workflow.agents.find((a) => a.id === agentId) : children.subagents.find((s) => s.id === agentId);
    if (!branch) return transcript;
    // A workflow agent has no end of its own; the workflow it belongs to ending is when it did
    const endedAt = 'endedAt' in branch ? branch.endedAt : (workflow?.endedAt ?? null);
    const runs = 'runs' in branch ? branch.runs : transcript.runs;
    return {
      ...transcript,
      status: branch.status,
      endedAt: branch.status === 'running' ? null : (endedAt ?? transcript.endedAt),
      // The runs of the same branch the strip reads, so the panel's clock is the strip's
      runs,
      durationMs: branch.status === 'running' || !('runs' in branch) ? transcript.durationMs : runsElapsedMs(runs, 0),
    };
  }
}

const refFrom = (chat: ChatSummary): ChatRef => ({ id: chat.id, title: chat.title, firstPrompt: chat.firstPrompt, project: chat.project, cwd: chat.cwd, worktree: chat.worktree });

/** When a chat nothing holds stopped: its last execution's end, else its last write, else now. */
function endedAtOf(chat: ChatSummary): string {
  const ended = chat.executions.map((e) => e.endedAt).filter((t): t is string => t !== null);
  return ended.sort().at(-1) ?? chat.updatedAt ?? new Date().toISOString();
}

function confinementShape(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { tools, settingSources } = value as Record<string, unknown>;
  return (
    Array.isArray(tools) &&
    tools.every((t) => typeof t === 'string' && /^[A-Za-z]+$/.test(t)) &&
    Array.isArray(settingSources) &&
    settingSources.every((x) => x === 'user' || x === 'project' || x === 'local')
  );
}

/** Whether `cwd` is, sits inside or holds one of `dirs`, judged on the paths as they resolve too */
function holdsSecrets(cwd: string, dirs: readonly string[]): boolean {
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  return dirs.some((dir) => overlaps(cwd, resolve(dir)) || overlaps(real(cwd), real(resolve(dir))));
}
