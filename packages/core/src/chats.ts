import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ChatProcess } from './chat-process.ts';
import { ParkedProcess } from './parked/process.ts';
import { ParkedProcesses } from './parked/registry.ts';
import { CliProcessStore } from './parked/store.ts';
import { ChatNotFoundError, ChatRefusal, DeliveryRefusal, isTransientRefusal, MemoryRefusal, QueueYieldRefusal, RunSlotRefusal, SessionHeldRefusal } from './chat-errors.ts';
import { allowsAccount, creditsCapReached, creditsMayPay, creditsSettingOf, DEFAULT_ID, isOut, outUntil, overageHint, planSpent, readingFromEvent, type AccountRef, type AccountStore, type Choice, type ChooseOptions, type Reading } from '@claudio/accounts';
import { NO_PROJECT, noRoomWords, ProjectActivity } from './project-activity.ts';
import { ChatTokenStore } from './security/chat-tokens.ts';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { errorMessage, LIMIT_MOVED_TEXT, LIMIT_RESET_TEXT, readSystemMessage, RESTART_CONTINUE_TEXT, SIGN_IN_CONTINUE_TEXT, type AccountChoiceWhy, type AccountLimit, type AccountSwitchReason, type ChatOrigin, type SpendPurpose, type AccountSwitchRefusalCode, type Attachment, type ChatActivity, type ChatClaudioMcp, type ChatMcpServers, type ChatMessageReceipt, type ChatScheduleEvent, type ChatScheduledFire, type ChatMessageTaken, type ChatSettingsUpdate, type ChatStartOptions, type ChatToolConfig, type ClaudioAssistantMarker, type ClaudioMcpUnavailable, type ContextDetail, type Execution, type LiveMcpServer, type PermissionMode, type ProviderId, type ProviderLimit, type ProvidersSettings, type ResumeChatRequest, type RunEvent, type RunGuardEvent, type RunStatus, type SentToAgent, type TokenUsage, type ToolPolicy, type TranscriptEntry, type UsageHistoryPoint } from '@claudio/shared';
import { activityKey } from './chat-activity.ts';
import { executionOutcome } from './chat-model.ts';
import { foldEvent, goIdle, idleTimeoutMs, NOT_READ, recordEntry } from './chat-fold.ts';
import { ScheduledFires, type PendingFire } from './scheduled-fires.ts';
import { allowedToolsFor, CLAUDIO_MCP_READ_TOOLS, CLAUDIO_MCP_SERVER, type ClaudioMcpToolset } from '@claudio/mcp';
import { coordinationToolsets, shellOf, type MeshAccess, type MeshRunRef } from './coordination/toolset.ts';
import { EnvironmentIndex } from './environments.ts';
import type { AssistantChatOptions, ChatMcpLaunch, ClaudioMcpIdentity } from './claudio-mcp.ts';
import { chatsFromRuns, LEGACY_PROVIDER, type LegacyRun, type StoredChat } from './chat-records.ts';
import type { Db } from './db.ts';
import { RunEventPublisher } from './event-sources.ts';
import type { EventBus } from './events.ts';
import type { RunDefaults } from './app-settings.ts';
import {
  LiveChat,
  now,
  processUp,
  runsInBackground,
  type AdoptedChat,
  type ChatGuardPlan,
  type ChatHost,
  type ChatPulse,
  type ChatRuntime,
  type ContextSignal,
  type CreditsStop,
  type ExecutionExtras,
  type HousekeepingPurpose,
  type NewChat,
  type PendingMessage,
  type PermissionHost,
  type ResolvedTools,
  type RunMeta,
  type RunResult,
  type SentMessage,
} from './live-chat.ts';
import { removeChatExtrasConfigs, writeChatExtrasConfigSync } from './chat-tools.ts';
import { AccountOverlay, overlayEnabled } from './account-overlay.ts';
import { ChatTable } from './chat-table.ts';
import { AgentMessages } from './agent-messages.ts';
import { writeBridgeMod } from './bridge-mod.ts';
import { ThrottledLog } from './throttled-log.ts';
import { localDayOf } from './spend.ts';
import type { CoreConfig } from './paths.ts';
import type { PermissionBroker } from './permissions.ts';
import { runningCommands, type DelegatedAgent, type GuardTraceEntry, type ToolCall, type Trace, type TraceAgent } from './health.ts';
import { cliProcessOf, commandRoots, descendantsOf, processTable, terminateTree, type ProcessEntry } from './processes.ts';
import { ClaudeCodeDriver } from './providers/claude-code/driver.ts';
import type { BranchTracker, DriverEvent, DriverSession, InterruptReceipt, ModelUsage, ProviderDriver, SessionAdoption, SessionLaunch } from './providers/driver.ts';
import { providerLimitOf } from './providers/limits.ts';
import { noTotals, type SessionTotals } from './session-totals.ts';
import { classOfChat, classOfStart, InteractiveHold, QUEUE_YIELD_PREFIX, type StartClass } from './admission-queue.ts';
import type { WakeChatView } from './coordination/wake.ts';
import { WAKE_ROLE_TABLE, type WakeChatState, type WakeRole } from './coordination/wake-policy.ts';
import { admissionLimitsFrom, readSystemLoad } from './system-load.ts';
import { PROVIDER_MANIFESTS, ProviderRegistry } from './providers/registry.ts';
import type { SessionStore } from './sessions.ts';
import type { UploadStore } from './uploads.ts';
import { LESSONS_ARG_MAX_BYTES } from './lessons/render.ts';
import { ChatStartRefusal, CLIENT_TOOLS_PERMISSION_MODE, CONFINED_PERMISSION_MODE, confinedGitEnv, confinementOf, cwdMissing } from './confined-chat.ts';
import { CLIENT_TOOLS_SERVER } from './openai/client-tools.ts';

// Every name `chats.ts` has ever exported stays importable from here
/** What `meshToolsOf` is asked with: the chat as it is at a process's start */
export interface MeshChatView {
  cwd: string;
  purpose: SpendPurpose | null;
  orchestrationId: string | null;
  orchestrationTaskId: string | null;
  /** The provider the process starts on */
  provider: string;
  /** A flow run's row of the table, as its launch recorded it */
  meshRun: MeshRunRef | null;
  /** The person switched Claudio's server on for the chat: an interactive chat's way to the `own_*` tools */
  claudioMcp: boolean;
}

/**
 * What `meshToolsOf` answers: the run's access to the shared project's coordination (`mesh`) and to the
 * private space between the person's own devices (`own`), both read from the one table.
 */
export interface CoordinationAccess {
  mesh: MeshAccess;
  own: MeshAccess;
}

export type { AdoptedChat, ChatConfinement, ChatPulse, ChatRuntime, ExecutionExtras, NewChat, PermissionHost, ResolvedTools, RunMeta, RunningCommand, RunResult } from './live-chat.ts';
export { STRUCTURED_OUTPUT_TOOL } from './providers/claude-code/stream.ts';

const MAX_PERSISTED_CHATS = 200;
/** How long a stopped chat's process tree has to leave on SIGTERM before it gets SIGKILL */
const STOP_GRACE_MS = 5000;
/** An ended chat nobody has touched for this long is retired from memory to its summary (see `ChatTable`) */
export const RETIRE_AFTER_MS = 60 * 60_000;
/** How often the chats that ended are looked at for retiring */
const RETIRE_SWEEP_MS = 5 * 60_000;
/**
 * The accounts a chat's latest executions died on at their limit, newest first, up to the first
 * that did not. Recorded on the executions, so it survives a restart; the chat's set covers the turn
 * still running, which has no record of its end yet.
 */
export function limitedTail(executions: readonly Execution[]): string[] {
  return limitedTailAt(executions).map((f) => f.account);
}

/** A turn that died on an account's limit: when (epoch ms), and until when the account said it was out (null when nothing said) */
/** A chat restored with a turn a restart cut, as `ChatManager.cutTurns` reports it. */
export interface CutTurn {
  chatId: string;
  /** The cut execution: what a claim to continue it is keyed by */
  executionId: string;
  origin: ChatOrigin;
  /** What the cut execution was started for; null on one recorded before it was kept */
  purpose: SpendPurpose | null;
  /** When the transcript last heard from it (ISO) */
  cutAt: string;
  /** How many executions in a row, this one included, a restart cut */
  chain: number;
  /** Its provider can continue the turn, and no process of a previous wrapper holds the session */
  continuable: boolean;
}

export interface LimitFailure {
  at: number;
  until: number | null;
}

/** `limitedTail` with when each execution died (epoch ms): its end, else its start for one never closed, and the reset it recorded. */
export function limitedTailAt(executions: readonly Execution[]): ({ account: string } & LimitFailure)[] {
  const failures: ({ account: string } & LimitFailure)[] = [];
  for (let i = executions.length - 1; i >= 0; i--) {
    const e = executions[i];
    if (!e || e.cause !== 'rate-limit') break;
    const until = e.limitResetsAt ? Date.parse(e.limitResetsAt) : NaN;
    if (e.account) failures.push({ account: e.account, at: Date.parse(e.endedAt ?? e.startedAt), until: Number.isFinite(until) ? until : null });
  }
  return failures;
}

/**
 * Whether the account came back since a turn died on it at `failedAt`: its reading said it was out
 * then, and says it is not now. A failure is no evidence past the reset that ended it. Before
 * 2026-11-07 a failure counted until a turn went through, so once a wait for the reset replayed the
 * turn and that turn died again, the rotation still passed over every account the earlier turns
 * had died on, reset or not, and waited instead of moving (R11 of docs/plans/ci-and-regression-open.md).
 * A failure the reading never showed as out (a bare 429, a reset already past) counts as before.
 *
 * The reset the failure itself recorded decides first: the account's reading is the latest one, and a
 * reading taken after the reset says "not out" about a time it was out, so the failure counted until a
 * turn went through (cause 9 of docs/plans/limit-resume-and-credits.md). An earlier reset than the
 * recorded one is still seen through the reading (R10).
 *
 * A reading taken after the failure that does not call the account exhausted is evidence too: a person
 * can reset an account's quota early from Claude's settings, and the window starts again before the
 * recorded reset (cause 12 of docs/plans/limit-resume-and-credits.md). The comparison above cannot see
 * it, since that reading, folded at the failure's time, says nothing of being out then. One taken at or
 * before the failure (the refusal's own, or one kept from before the turn) says nothing of after it.
 */
function resetSince(accounts: Pick<ChatAccounts, 'find'>, account: string, failure: LimitFailure, at: number): boolean {
  // A reset not after the failure is no evidence (a refusal can quote one already past): the failure counts as if none was said
  if (failure.until !== null && failure.until > failure.at && at >= failure.until) return true;
  const latest = accounts.find(account, at)?.limits;
  if (latest && latest.state !== 'exhausted' && Date.parse(latest.observedAt) > failure.at) return true;
  return isOut(accounts.find(account, failure.at)?.limits, failure.at) && !isOut(latest, at);
}
/**
 * What starting or continuing a chat refuses on purpose (no prompt, the runtime full, the session
 * held elsewhere, a bad upload): the caller's to fix, with its 4xx. Anything else that goes wrong
 * while a chat starts is the server's (`ChatStartError`).
 */
/** Why a chat's account cannot be switched: the codes of `POST /chats/:id/account`, plus the two unknowns (404). */
export class AccountSwitchRefusal extends Error {
  constructor(
    readonly code: AccountSwitchRefusalCode | 'chat-not-found' | 'account-not-found',
    message: string,
  ) {
    super(message);
    this.name = 'AccountSwitchRefusal';
  }
}

export { ChatNotFoundError, ChatRefusal, DeliveryRefusal, isTransientRefusal, MemoryRefusal, QueueYieldRefusal, RunSlotRefusal, SessionHeldRefusal } from './chat-errors.ts';

/**
 * Replays of a turn lost to a limit on no new account, between two turns that went through: a second
 * failure there is a real one, not a quota one. A move to another account is never counted nor held
 * back by it (`chooseNext` passes over every account the turn died on, so a chain of moves ends by itself).
 */
const MAX_LIMIT_REPLAYS = 1;

/**
 * The model a chat asked for (`--model`), which is what the account choice filters on: the chat's
 * `model` follows the one the CLI resolved (`default` becomes `claude-opus-…`), and filtering on that
 * kept a chat started on `default` waiting for an account that offers Opus (regression audit §2.3).
 * Absent or `default` runs on any account.
 */
const askedModel = (chat: LiveChat): string | null => chat.opts.model ?? null;

/** What a project's rule adds to the account choice of a chat (`ChatManager.ruleOf`). */
type RuleOptions = Required<Pick<ChooseOptions, 'policy' | 'project'>> & Pick<ChooseOptions, 'reserved'>;

/**
 * A choice's reason, with `rule` when it moved the work off an account its project's rule does not
 * allow (`choose` says `threshold` there, and names the account `not-allowed` in `why.passedOver`).
 */
export function ruleReason(choice: Choice, current: string | null): AccountSwitchReason | null {
  if (choice.reason === null || current === null || choice.account === current) return choice.reason;
  return choice.why.passedOver?.some((p) => p.account === current && p.because === 'not-allowed') ? 'rule' : choice.reason;
}

/** The windows `usage_history` keeps a line for */
const HISTORY_WINDOWS = ['five_hour', 'seven_day'] as const;
/** How old a `get_usage` answer may be before a plan that reads spent under running work asks again */
const CREDITS_PROBE_MS = 5 * 60_000;

/**
 * Whether the chat's CLI is spending on its account now: the lead's turn is open, or work it started
 * runs in the background after that turn answered. The check of credits looked only at the first, and
 * on 2026-11-16 subagents ran on a spent plan for 25 minutes with the lead's turn closed.
 */
const spending = (chat: LiveChat): boolean => chat.turnOpen || runsInBackground(chat.branches);

/** What the chat manager needs of the accounts: the store, as `@claudio/accounts` builds it */
/** What a guard plan is derived from at a spawn: the chat's folder, the plan it last had, and what kind of chat it is. */
export interface GuardSubject {
  cwd: string;
  /** The plan the last process ran with; its `request` is what a new one is derived from */
  plan: ChatGuardPlan | null;
  /** A person's own chat, guarded by its project's opt-in when nothing else says how */
  person: boolean;
  /** The tool policy of an automated run, when it stated one */
  policy: ToolPolicy | null;
  /** Confined to a tool list (`--restricted`/`--tools`): such a run is never guarded */
  confined: boolean;
}

export type ChatAccounts = Pick<AccountStore, 'ref' | 'pick' | 'observe' | 'markAuthFailed' | 'confirm' | 'settings' | 'policyFor' | 'policies' | 'find' | 'cachedModels' | 'warmModels' | 'canRun'>;
const MAX_ATTACHMENTS = 20;

/** Why a message is lost when the chat is stopped before the agent read it */
/** How long a guarded process may take to arm before the run fails (F9: the marker comes about 0.7 s after launch); read when used so a test can shorten it */
const guardArmMs = (): number => Number(process.env.CLAUDIO_GUARD_ARM_MS ?? 20_000);
/** How long the interrupt of a run with an unguarded call is given to be read before the process is taken down */
const GUARD_INTERRUPT_WAIT_MS = 1500;
const STOPPED = 'the chat was stopped before the agent read it';
/** Why a turn on credits was stopped, as a notice and the rotation say it */
export const CREDITS_STOP_WORDS: Record<CreditsStop, string> = {
  never: "this account's credits setting is never",
  cap: "Claudio's cap on this account's credits is reached",
  'quota-elsewhere': 'another account has plan quota left',
};
/** ...and when its process ended for another reason, with nothing better to say */
const ENDED = 'the process ended before the agent read it';

/**
 * How long a process that exited is given to close its pipes. A child that inherited the CLI's
 * stdout or stderr (a stdio MCP server left behind, a daemonised command) holds them open, and
 * `close` with them; read when used, so a test can shorten it.
 */
const closeAfterExitMs = (): number => Number(process.env.CLAUDIO_CLOSE_AFTER_EXIT_MS ?? 3000);
/**
 * How long a process started to continue a cut turn may show nothing of it before it is taken as
 * idle: its start (MCP servers, hooks) and the model's first streamed token both fit in it. Read
 * when used, so a test can shorten it.
 */
const continueStartMs = (): number => Number(process.env.CLAUDIO_CONTINUE_START_MS ?? 120_000);

/** Who wrote a message besides a person, and the words it carries without Claudio's framing (`SentMessage`). */
export type MessageFrom = Partial<Pick<SentMessage, 'source' | 'words'>>;

/** One message of a turn that died at a limit, as a wait's row keeps it: what the turn goes on from after a restart */
export interface LimitTurnMessage {
  /** The id it was sent under, which its session's transcript has if it got there; absent in a row an older Claudio wrote */
  id?: string;
  /** The agent read it back before the limit */
  read?: boolean;
  text: string;
  /** Upload ids */
  attachments: string[];
  source: SentMessage['source'];
  words?: string;
}

/** Whether the chat has a turn a limit can make go on: messages of ours, or one nobody wrote (`unwrittenTurn`) */
const hasTurn = (chat: LiveChat): boolean => !!chat.lastUserTurn || chat.unwrittenTurn;

/** A message as a wait's row keeps it */
const limitMessageOf = (m: SentMessage): LimitTurnMessage => ({ id: m.id, ...(m.read ? { read: true } : {}), text: m.text, attachments: m.attachments.map((a) => a.id), source: m.source, ...(m.words !== undefined ? { words: m.words } : {}) });

/** Claudio's own continuation after a limit: said afresh each time, never sent again as it was */
const isLimitNudge = (message: Pick<LimitTurnMessage, 'text'>): boolean => readSystemMessage(message.text)?.kind === 'limit-continue';

/** Who wrote a message, to send it again as it was */
const fromOf = (message: Pick<SentMessage, 'source' | 'words'>): MessageFrom => ({ source: message.source, ...(message.words !== undefined ? { words: message.words } : {}) });

/** A message Claudio sends of its own accord (a first prompt, a resume): an id of its own, now. */
const sent = (text: string, attachments: Attachment[] = []): SentMessage => ({ id: randomUUID(), text, attachments, sentAt: now(), source: 'person' });

/** The person's entry for a message, under the message's id: the id the agent's transcript gives it too. */
function userEntry(message: SentMessage, shown: string): TranscriptEntry {
  return {
    uuid: message.id,
    role: 'user',
    timestamp: message.sentAt,
    model: null,
    isSidechain: false,
    parentToolUseId: null,
    blocks: [
      ...message.attachments
        .filter((a) => a.kind !== 'file')
        .map((a) => ({ type: a.kind === 'image' ? ('image' as const) : ('document' as const), mediaType: a.mediaType, name: a.name, uploadId: a.id })),
      { type: 'text', text: shown },
    ],
  };
}

/** A chat as it was last written: its record and each execution, as JSON. */
interface SavedChat {
  record: string;
  executions: Map<string, string>;
}

/**
 * Manages `claude -p` processes using stream-json input/output.
 * Each LiveChat is a live conversation: it accepts multiple turns over stdin and, if the
 * process already exited, it is respawned with `--resume` when a new message arrives.
 */
/**
 * A fork of another of my devices' chat, from its copy (docs/plans/chats-across-devices.md, D6): the
 * source is no chat of this manager's, so what a plain fork reads from the source comes from here.
 */
export interface ForkFromCopy {
  /** The new chat's id, chosen by the caller so the row that tracks it exists before the fork */
  id: string;
  device: { id: string; name: string };
  /** The totals the origin last reported: the copy's first result reports them plus its own turn */
  reported: SessionTotals | null;
  /** Told once whether the CLI made the copy, or the execution ended before it did */
  settled: (created: boolean) => void;
}

export class ChatManager extends EventEmitter {
  /** Working and lately ended chats in memory, the rest retired to their summary and woken from their row (`ChatTable`) */
  private readonly chats = new ChatTable((id) => this.wake(id));
  /** What was last written of each chat, so that a save writes only what changed since */
  private readonly saved = new Map<string, SavedChat>();
  /**
   * Chats that changed since they were last written: every event a chat emits marks it, and so does
   * a save asked for it by name. A save writes these and no others; comparing every chat in memory
   * with what was last written of it, on every turn of every chat, was most of a save's cost.
   */
  private readonly dirty = new Set<string>();
  /** Retires the chats that ended long enough ago; unref'd, so it never keeps a process up */
  private readonly retireTimer: NodeJS.Timeout;
  /** How long an ended chat stays in memory before it is retired to its summary; a test shortens it */
  retireAfterMs = RETIRE_AFTER_MS;
  /** The code half of each provider that can run chats */
  readonly providers: ProviderRegistry;
  /**
   * Which providers the person turned on, and in what order: read as each chat starts, so a change
   * applies to the next one. Core sets it; without it the manifests' own order is the person's.
   */
  providerSettings: (() => Pick<ProvidersSettings, 'order' | 'defaultProvider'>) | null = null;
  /**
   * Where this wrapper's REST API answers, once it listens. Handed to every chat as
   * `CLAUDIO_API_URL`: with a desktop app and a dev server on one machine, an agent that guessed a
   * port drove the other wrapper and its orchestrations never showed up in the one it ran in.
   */
  apiUrl: string | null = null;
  /** The MCP config problems each chat was told about already (`baseUnread`) */
  private readonly mcpConfigNoticed = new WeakMap<LiveChat, Set<string>>();
  /**
   * The per-process credentials handed over as `CLAUDIO_API_TOKEN` beside `CLAUDIO_API_URL`, so a
   * chat can call a guarded API. Core replaces it with the one its guard reads.
   */
  chatTokens = new ChatTokenStore();
  /**
   * Messages written straight to one subagent, which the chat's `claudio-bridge` mod carries
   * (docs/agent-messages.md): Claudio's queue, as rows
   */
  readonly agentMessages: AgentMessages;
  /** Whether runs may load the `claudio-bridge` mod at all; Core turns it off where the bridge routes are not served */
  subagentBridge = true;
  /** The workspaces root (D7), where a confined API chat's git stops looking for a repository; Core sets it */
  workspacesRoot: string | null = null;
  /**
   * What a Claudio assistant chat runs with, from the marker it stores. Core sets it; without it
   * such a chat is refused rather than started unconfined.
   */
  assistantLaunch: ((marker: ClaudioAssistantMarker) => AssistantChatOptions) | null = null;
  /**
   * Claudio's own server for a process of a chat that is not the assistant, or null when it gets
   * none: all of Claudio's tools when the person switched them on for the chat (`claudioMcp`). Core
   * sets it. `mcpConfig` is the file of the servers the chat chose.
   */
  chatMcpLaunch: ((chat: { dir: string; permissionMode: PermissionMode; mcpConfig: string | null; claudioMcp: boolean; coordination: readonly ClaudioMcpToolset[] }) => ChatMcpLaunch | null) | null = null;
  /**
   * What a process gets of the coordination tools (a `mesh*` and an `own*` toolset of Claudio's
   * server), by the one table (coordination/toolset.ts, docs/mesh-coordination.md#workers-and-flow-runs):
   * an orchestration worker or a flow run whose project is shared, or whose repository has a scope in
   * the private space, and whose person did not say no. Asked at every process, from the settings as
   * they are then; nothing a request sends decides it. Core sets it; none gives them to nobody.
   */
  meshToolsOf: ((chat: MeshChatView) => CoordinationAccess) | null = null;
  /**
   * What a graph's chat is for waking (`WAKE_ROLE_TABLE`): its row, and for a worker whether its task
   * still runs and whether the person switched its coordination off. Core sets it; without it, a graph's
   * chat is never woken.
   */
  taskWakeRole: ((orchestrationId: string, taskId: string) => WakeRole) | null = null;
  /**
   * The `claudio` server a live process is handed with `mcp_set_servers`: all of Claudio's tools when
   * `claudio`, beside the coordination toolsets the chat's process gets at a launch; null for neither.
   * Throws when the server cannot be built here (no API address). Core sets it.
   */
  claudioServer: ((chat: { dir: string; permissionMode: PermissionMode; claudio: boolean; coordination: readonly ClaudioMcpToolset[] } & ClaudioMcpIdentity) => Record<string, unknown> | null) | null = null;
  /** Where chats with `permissionPrompts: 'host'` send what they ask; null means nobody answers */
  permissions: PermissionBroker | null = null;
  /** Files attached to messages; every chat may read them */
  uploads: UploadStore | null = null;
  /** Where changes to chats are announced; set by Core */
  bus: EventBus | null = null;
  /**
   * The Claude accounts a process may run on, chosen at every launch; Core sets it. Without it every
   * process runs on the CLI's own login, as before accounts.
   */
  accounts: ChatAccounts | null = null;
  /** Asks the CLI `get_usage` for an account and records the answer (Core's); null where nothing may ask */
  probeUsage: ((account: string) => Promise<void>) | null = null;
  /** The project a directory belongs to, for its rotation policy; Core sets it */
  projectOf: ((dir: string) => string | null) | null = null;
  /**
   * Work in progress per project, from which the rules' reserves are active (project-activity.ts).
   * The chats' own running turns are a source; Core adds the orchestrations and the schedules due soon.
   */
  readonly activity: ProjectActivity;
  /** Pending switches the project's rule asked for rather than a person: recorded with reason `rule` (D9) */
  private readonly ruleMoves = new WeakSet<LiveChat>();
  /** Chats a person moved, once, to an account their rule does not allow: the account, until a turn has run on it */
  private readonly onceOn = new WeakMap<LiveChat, string>();
  /** The rules as `enforceRules` last saw them, so a change of any other account state costs one comparison */
  private rulesSeen: string | null = null;
  /**
   * What a process of an interactive chat or an orchestration worker is appended: the Lessons
   * section and the note on pasted text, or '' when the project gives none; Core sets it
   */
  lessonsFor: ((projectId: string | null, orchestrated: boolean) => string) | null = null;
  /**
   * A process's guard plan, derived again from the settings as they are now (D6). Called at every
   * spawn the caller did not hand a plan to: a respawn after a limit, a queued message, a send to a
   * chat whose process ended. Core sets it; without it a chat keeps the plan it was started with.
   */
  guardPlanner: ((chat: GuardSubject) => ChatGuardPlan | null) | null = null;
  /** The chats whose next spawn uses the plan its caller just handed over, rather than deriving one */
  private readonly guardsGiven = new WeakSet<LiveChat>();
  /** Read as each run starts, so a change in the settings applies to the next one; Core sets the layered store */
  defaults: RunDefaults;
  /** What each chat's last process loaded, from its `init` event, with its folder's last as the fallback */
  readonly environments: EnvironmentIndex;

  private readonly publisher = new RunEventPublisher((event) => this.bus?.emit(event));
  /** The token each process was minted, for a server handed to it at run time, in which the CLI expands no reference */
  private readonly procTokens = new WeakMap<ChatProcess, string | null>();
  /** The processes Claudio pushed its own server to: until then a `claudio` they list came from their `--mcp-config` */
  private readonly claudioPushed = new WeakSet<ChatProcess>();
  /** What the CLI said when it last refused Claudio's server in a chat, by chat */
  private readonly claudioRefusals = new Map<string, string>();

  private readonly file: string;

  /** What the code that reads a chat's process needs of this manager */
  private readonly host: ChatHost;

  /**
   * CLI processes found at start still working on a restored chat's session, by chat id: a previous
   * wrapper went away without them (a crash, or `tsx watch` killing it mid-shutdown). Nothing here
   * can write to their stdin, so the chat cannot attach to them; it must not resume beside them.
   */
  private readonly leftovers = new Map<string, number[]>();
  /**
   * The CLI processes started detached, which can outlive this server (`CLAUDIO_PARKED_PROCESSES`,
   * layer 2 of docs/plans/survive-restarts.md). Only a provider that is `parkable` runs parked.
   */
  readonly parked: ParkedProcesses;
  /** The chats whose process this start took over from the server before it, still running (t4) */
  private readonly adoptedChats = new Set<string>();
  /** A shutdown began: a restore still under way stops touching the store */
  private shuttingDown = false;
  /**
   * The person quit and asked for all work to stop (D1 of docs/plans/survive-restarts.md), or quit
   * with nothing live: the shutdown stops parked processes like any other instead of letting them go
   */
  private stopParkedAtShutdown = false;
  /** Settles once every adopted session asked its agent what it still waits on (`reattach`) */
  private reattaching: Promise<void> = Promise.resolve();

  /** What the machine must have free before a chat may start; read once, so a restart is what changes it */
  private readonly admission = admissionLimitsFrom();

  /** Set while a person's start was refused a place; a worker's start gives way to it (admission-queue.ts) */
  private readonly interactive = new InteractiveHold();

  constructor(
    private readonly config: CoreConfig,
    private readonly db: Db,
    drivers: readonly ProviderDriver[] = [new ClaudeCodeDriver(() => config.claudeBin)],
  ) {
    super();
    this.providers = new ProviderRegistry(PROVIDER_MANIFESTS, drivers);
    this.defaults = config;
    this.activity = new ProjectActivity(() => this.projectOf);
    // A turn running, starting or held at its limit is work its project has in progress
    this.activity.add(() => {
      const dirs: string[] = [];
      for (const c of this.chats.values()) if (c.status === 'busy' || c.status === 'starting' || c.rateLimited) dirs.push(c.workingDir ?? c.cwd);
      return dirs;
    });
    // A switch asked for while a turn ran takes effect when its result arrives
    // (the result is announced before the chat is marked idle, so the check waits for the fold to finish)
    // An account the chat's project rule does not allow is left at the end of the turn (D9)
    this.on('chat-result', (chatId: string) =>
      setImmediate(() => {
        this.settleRuleAfterTurn(chatId);
        void this.applyPendingAccount(chatId).catch(() => undefined);
      }),
    );
    // What waited for the agent's background work goes ahead once it is over (D3)
    this.on('chat-background-settled', (chatId: string) => setImmediate(() => void this.applyPendingAccount(chatId).catch(() => undefined)));
    this.file = join(config.dataDir, 'runs.json');
    // Built whether parking is on or not: rows a run with it on left behind are reaped either way
    this.parked = new ParkedProcesses({
      dataDir: config.dataDir,
      store: new CliProcessStore(db.connection),
      handoverSeconds: config.parked?.handoverSeconds ?? 300,
      scopes: config.parked?.scopes ?? false,
      ...(config.parked ? {} : { userManager: () => false }),
    });
    // A turn's end is committed with the chat's row, never before it (`persist`)
    this.parked.deferCommits = true;
    this.retireTimer = setInterval(() => this.retireEnded(), RETIRE_SWEEP_MS);
    this.retireTimer.unref();
    for (const driver of drivers) {
      if (driver instanceof ClaudeCodeDriver) {
        driver.modelSource = { listed: () => this.accounts?.cachedModels(DEFAULT_ID) ?? null };
        driver.accountOverlay ??= new AccountOverlay({ dataDir: config.dataDir, stateFile: config.globalConfigFile, enabled: overlayEnabled(), log: (message) => console.warn(message) });
      }
    }
    this.environments = new EnvironmentIndex(db);
    this.agentMessages = new AgentMessages(db.connection, {
      delivery: (chatId, delivery) => this.chats.peek(chatId)?.push({ kind: 'delivery', delivery }),
      agentStopped: (chatId, agentId) => this.subagentOf(chatId, agentId)?.status === 'stopped',
    });
    const manager = this;
    this.host = {
      db,
      environments: this.environments,
      // Set by Core after construction, so read as it is when asked
      get permissions() {
        return manager.permissions;
      },
      emit: (event, ...args) => this.emit(event, ...args),
      persist: (chat) => this.persist(chat),
      noteActivity: (chat) => this.noteActivity(chat),
      // The stream's reading is the account's it ran on, and no one else's: no provider-wide reading is kept
      observeLimit: (chat, event) => {
        try {
          this.observeAccount(chat, event);
        } catch {
          // Output still draining after the database closed (shutdown): losing a limit reading must not become an uncaught error
        }
      },
      observeSignIn: (chat, authFailed) => this.observeSignIn(chat, authFailed),
      learnModelCosts: (execution, modelUsage) => this.learnModelCosts(execution, modelUsage),
      learnWindows: (modelUsage) => this.learnWindows(modelUsage),
      maybeLimit: (chat) => this.maybeLimit(chat),
      turnOpenedByAgent: (chat) => this.checkCredits(chat, false),
      scheduleEvent: (chat, kind, fire, at) => this.scheduleEvent(chat, kind, fire, at),
      scheduleChanged: (chat) => this.scheduleChanged(chat),
      recordSpend: (chat, execution, usd) => this.recordSpend(chat, execution, usd),
      failProtocol: (chat, message) => this.failProtocol(chat, message),
      guardArmed: (chat) => this.guardArmed(chat),
      guardMissing: (chat) => this.guardMissing(chat),
    };
  }

  /** The driver a request asks for, or the person's default; refused when that provider cannot run chats. */
  driverFor(provider: ProviderId | undefined): ProviderDriver {
    const settings = this.providerSettings?.() ?? { order: this.providers.list().map((m) => m.id), defaultProvider: null };
    const id = provider ?? this.providers.defaultSessionProvider(settings);
    const driver = id ? this.providers.driverFor(id) : null;
    if (!driver) throw new ChatRefusal('this provider cannot run chats yet');
    return driver;
  }

  /** Adds one turn's cost per model to the execution's split, which then sums to its `costUsd`. */
  private learnModelCosts(execution: Execution, turnCosts: Record<string, number>): void {
    for (const [model, usd] of Object.entries(turnCosts)) {
      execution.modelCosts = { ...execution.modelCosts, [model]: (execution.modelCosts?.[model] ?? 0) + usd };
    }
  }

  /**
   * One row of the daily spend ledger per result, so the cap sums what was spent on the day it was
   * spent. The account's kind is looked up now: the ledger keeps it as it was.
   */
  private recordSpend(chat: LiveChat, execution: Execution, usd: number | null): void {
    let kind: string | null = null;
    const account = execution.account ?? chat.account ?? null;
    try {
      kind = this.accounts?.ref(account ?? DEFAULT_ID).kind ?? null;
    } catch {
      // an account removed since: its kind is unknown
    }
    let projectId: string | null = null;
    try {
      projectId = this.projectOf?.(chat.workingDir ?? chat.cwd) ?? null;
    } catch {
      // a row without its project is still a row
    }
    // A result read from a parked process is named by where it was read: replayed after an adoption,
    // the same line is the same row, refused by the ledger (R1)
    const proc = chat.proc;
    const source = proc instanceof ParkedProcess ? `${proc.id}:${String(proc.offset)}` : null;
    try {
      const added = this.db.addSpend({
        source,
        at: new Date().toISOString(),
        chatId: chat.id,
        executionId: execution.id,
        usd: usd ?? 0,
        reported: usd !== null,
        purpose: chat.opts.purpose ?? 'other',
        account: account && account !== DEFAULT_ID ? account : null,
        accountKind: kind,
        projectId,
        orchestrationId: chat.meta.orchestrationId ?? null,
        credits: this.paidFromCredits(chat, account),
      });
      if (!added) return;
    } catch {
      // Output still draining after the database closed (shutdown): a missing row must not become an uncaught error
      return;
    }
    this.emit('spend-recorded');
  }

  /** The context window the CLI reports for each model that answered: the only real source of one. */
  private learnWindows(modelUsage: ModelUsage[]): void {
    for (const { model, contextWindow: window } of modelUsage) {
      if (window === undefined || window <= 0) continue;
      try {
        this.db.saveModelWindow(model, window);
      } catch {
        // a window that could not be written is only a percentage that shows later
      }
    }
  }

  /**
   * Writes the chats that changed: the ones named here, which changed without an event, and every
   * one that emitted an event since it was last written (`dirty`).
   */
  private persist(...touched: LiveChat[]): void {
    // Internal chats are persisted too. The origin means "housekeeping: no transcript, hidden from
    // the chat list", not "disposable": the orchestration planner is internal and costs real
    // money, and dropping it on restart took the only record of that work with it. The other
    // internal chat, the auth check, removes itself as soon as it finishes.
    //
    // A dirty chat is compared with what was last written of it and only what changed is written:
    // this runs on every turn of every chat. The table is trimmed only when a chat is new to it, the
    // only way it can grow.
    for (const chat of touched) this.dirty.add(chat.id);
    // A parked process's turn end is written with the chat that read it, so the offset a successor
    // replays from and the session totals the next turn's cost is measured from never disagree (R1)
    const due = this.parked.dueCommits();
    if (this.dirty.size === 0) {
      this.parked.flushCommits();
      return;
    }
    const ids = [...this.dirty];
    this.dirty.clear();
    const candidates: Array<{ chat: LiveChat; record: StoredChat['record']; recordJson: string; executionJson: Map<string, string>; known: SavedChat | undefined }> = [];
    for (const id of ids) {
      // Removed since, or retired: a retired chat was written before it was
      const chat = this.chats.peek(id);
      if (!chat) continue;
      const record = chat.record();
      const known = this.saved.get(chat.id);
      const recordJson = JSON.stringify(record);
      const executionJson = new Map(chat.executions.map((e) => [e.id, JSON.stringify(e)]));
      const same = known !== undefined && known.record === recordJson && chat.executions.every((e) => known.executions.get(e.id) === executionJson.get(e.id));
      if (!same) candidates.push({ chat, record, recordJson, executionJson, known });
    }
    if (candidates.length === 0) {
      this.parked.flushCommits();
      return;
    }
    try {
      // A chat trimmed from the table since it was written, by a trim of ours or of another process
      // sharing the file, is written whole again: its executions went with it, and writing only
      // the ones that changed would bring it back with part of its history
      const stored = this.db.storedChats(candidates.filter((c) => c.known).map((c) => c.chat.id));
      let added = false;
      const changed: StoredChat[] = candidates.map(({ chat, record, executionJson, known }) => {
        const kept = known && stored.has(chat.id) ? known : undefined;
        added ||= !kept;
        return { record, executions: chat.executions.filter((e) => kept?.executions.get(e.id) !== executionJson.get(e.id)) };
      });
      // What this process holds in memory is a conversation going on: the trim never takes its rows
      const trimmed = this.db.saveChats(changed, added ? MAX_PERSISTED_CHATS : null, new Set([...this.chats.values()].map((c) => c.id)), due.length ? () => this.parked.writeCommits(due) : undefined);
      this.parked.committed(due);
      for (const { chat, recordJson, executionJson } of candidates) this.saved.set(chat.id, { record: recordJson, executions: executionJson });
      // A retired chat whose row went is gone, as a restart would find it
      this.chats.forgetRetired(trimmed);
      for (const id of trimmed) {
        this.saved.delete(id);
        this.publisher.forget(id);
      }
    } catch (err) {
      // Persistence must never take the live chat down with it, but it must not fail unseen: the
      // chats stay dirty, so the next save tries them again
      for (const { chat } of candidates) this.dirty.add(chat.id);
      this.saveFailures.failed(err);
    }
  }

  private readonly saveFailures = new ThrottledLog('chats: saving the chats');

  /**
   * Carries a pre-SQLite `runs.json` into the store once, then renames it out of the way:
   * `.migrated` once carried, `.corrupt` when it could not be read, so what was lost is said and kept.
   */
  private importLegacy(): void {
    if (!existsSync(this.file)) return;
    let carried = true;
    try {
      this.db.saveChats(chatsFromRuns(JSON.parse(readFileSync(this.file, 'utf8')) as LegacyRun[]).chats, MAX_PERSISTED_CHATS);
    } catch (err) {
      carried = false;
      console.warn(`chats: ${this.file} could not be carried into the database and was set aside as .corrupt: ${errorMessage(err)}`);
    }
    try {
      renameSync(this.file, `${this.file}.${carried ? 'migrated' : 'corrupt'}`);
    } catch {
      // another process got there first
    }
  }

  /** What was last written of a chat, as `persist` compares it */
  private static savedOf(chat: LiveChat): SavedChat {
    return { record: JSON.stringify(chat.record()), executions: new Map(chat.executions.map((e) => [e.id, JSON.stringify(e)])) };
  }

  /**
   * A retired chat, back from its row in the store: what a restart restores of it, and nothing it
   * had only in memory (its event buffer, its last result). Null when the row is gone.
   */
  private wake(id: string): LiveChat | null {
    let entry: StoredChat | null;
    try {
      entry = this.db.loadChat(id);
    } catch {
      return null; // the store closed under it: a shutdown
    }
    const driver = entry ? this.providers.driverFor(entry.record.provider ?? '') : null;
    if (!entry || !driver) return null;
    const chat = LiveChat.restore(entry, this.config, driver);
    this.saved.set(id, ChatManager.savedOf(chat));
    this.watch(chat);
    return chat;
  }

  /** Whether nothing holds the chat in memory any more: no process, nobody reading it or waiting on it, nothing left to deliver or replay. */
  private retirable(chat: LiveChat, cutoff: string): boolean {
    return (
      !chat.alive &&
      (chat.status === 'completed' || chat.status === 'failed' || chat.status === 'stopped') &&
      chat.endedAt !== null &&
      chat.endedAt <= cutoff &&
      chat.viewers === 0 &&
      chat.preparing === 0 &&
      chat.pending.size === 0 &&
      !chat.respawnQueued &&
      !chat.carrying &&
      // A limit's wait and replay need the turn it holds in memory
      !chat.rateLimited &&
      !chat.limitRequested &&
      !chat.authFailed &&
      !chat.pendingAccount &&
      !this.leftovers.has(chat.id) &&
      // Only the manager's own listener: a caller waiting for the chat's next result holds it
      chat.emitter.listenerCount('event') <= 1
    );
  }

  /**
   * Retires from memory the chats that ended more than `retireAfterMs` before `nowMs` and that nothing
   * holds, keeping the summary waking them would read back. Runs on a timer; returns the ids retired.
   */
  retireEnded(nowMs: number = Date.now()): string[] {
    const cutoff = new Date(nowMs - this.retireAfterMs).toISOString();
    const retired: string[] = [];
    for (const chat of [...this.chats.values()]) {
      if (!this.retirable(chat, cutoff)) continue;
      // Written first: the row is the chat from here on. One whose write failed stays until it goes through
      this.persist(chat);
      if (this.dirty.has(chat.id)) continue;
      let entry: StoredChat | null = null;
      try {
        entry = this.db.loadChat(chat.id);
      } catch {
        return retired; // the store closed: a shutdown
      }
      // Trimmed by another process sharing the file: kept, and written whole again by the next save
      if (!entry) continue;
      const summary = LiveChat.restore(entry, this.config, chat.driver).summary();
      chat.emitter.removeAllListeners('event');
      this.chats.retire(chat.id, summary);
      this.saved.delete(chat.id);
      // A list that showed it as it was in memory hears what it reads now
      this.publisher.observe(summary);
      retired.push(chat.id);
    }
    return retired;
  }

  /**
   * Loads the chats of previous wrapper processes from their rows. No transcript is replayed into
   * them: a chat's page reads its transcript from the session store, and replaying every stored
   * chat's at each start held the start for as long as the slowest transcript took. A chat that
   * ended long ago is retired at once to its summary, and woken when something needs it; only one a
   * restart cut off, or with a process of a previous wrapper still on it, stays in memory, and the
   * transcript's summary says when the cut one really stopped.
   */
  async restore(sessions: SessionStore): Promise<void> {
    this.sessions = sessions;
    for (const manifest of this.providers.list()) {
      const driver = this.providers.driverFor(manifest.id);
      if (driver instanceof ClaudeCodeDriver) driver.useSessions(sessions);
    }
    this.importLegacy();
    // A chat of a provider that has no driver here cannot be driven, so it is left in the store as it is
    const stored = this.db.loadChats().filter(({ record }) => !this.chats.has(record.id) && this.providers.driverFor(record.provider ?? ''));
    // Before the first await, so whoever starts the wrapper can report them as soon as Core exists.
    // A CLI a previous server left parked is no stray: it is adopted below, or reaped before this
    // resolves, so the turn it was on is continued by layer 3 as any other cut turn
    const reaping = new Set(this.parked.leftBehind());
    // Read before the first await, while the database is open: a server shut down mid-restore asks it nothing
    const held = this.parked.chatsInUse();
    const live = this.liveSessions().filter((p) => !reaping.has(p.pid));
    for (const { record } of stored) {
      const pids = live.filter((p) => p.sessionId === record.id).map((p) => p.pid);
      if (pids.length) this.leftovers.set(record.id, pids);
    }
    const cutoff = new Date(Date.now() - this.retireAfterMs).toISOString();
    const cut: LiveChat[] = [];
    for (const entry of stored) {
      const driver = this.providers.driverFor(entry.record.provider ?? '');
      if (!driver || this.chats.has(entry.record.id)) continue;
      const chat = LiveChat.restore(entry, this.config, driver);
      const pids = this.leftovers.get(chat.id);
      // What is read back is what was written: nothing to save again. One the restore cut off has
      // an execution it ended just now, and is written whole below
      if (!chat.cutOff) this.saved.set(chat.id, ChatManager.savedOf(chat));
      // One at its limit stays: its banner, its Wait and the rotation's replay need it awake (`retirable`)
      if (!chat.cutOff && !pids && !chat.rateLimited && chat.endedAt !== null && chat.endedAt <= cutoff) {
        this.chats.set(chat.id, chat);
        this.chats.retire(chat.id, chat.summary());
        this.saved.delete(chat.id);
        this.publisher.baseline(chat.summary());
        continue;
      }
      this.chats.set(chat.id, chat);
      // The reset the limit recorded: the wait that opens on it knows when to look
      const recorded = chat.rateLimited && !chat.authFailed ? chat.executions[chat.executions.length - 1]?.limitResetsAt : undefined;
      if (recorded) this.refusedUntil.set(chat, { until: recorded, account: chat.account });
      if (chat.cutOff) cut.push(chat);
      if (pids) {
        chat.push({
          kind: 'notice',
          text:
            `A CLI process a previous wrapper started for this session is still running (pid ${pids.join(', ')}). ` +
            'It is not tracked here, so the chat cannot be resumed beside it: wait for it to finish, or stop the chat to end it.',
          data: { pids },
        });
        chat.updatedAt = entry.record.updatedAt; // push() bumped it
      }
      this.watch(chat);
    }
    const adopted = this.adoptLeftBehind(stored);
    for (const chat of cut) {
      if (!chat.cutOff) continue;
      // The transcript is written as the CLI works, so its last line is when the process really
      // stopped; the stored record can be older than that. Its summary is cached, not a replay
      const heard = (await sessions.summary(chat.id).catch(() => null))?.updatedAt;
      const execution = chat.cutOff;
      if (execution?.endedAt && heard && heard > execution.endedAt && heard <= now()) {
        execution.endedAt = heard;
        chat.endedAt = heard;
      }
    }
    // Their output is replayed before anything that reads the chats runs (the orchestrator's and the
    // flow's recovery): a turn that ended while no server was there has its result by then
    const adoptedSessions = adopted.length ? await Promise.all(adopted.map(({ chat, parked }) => this.replayAdopted(chat, parked))) : [];
    // Shut down meanwhile: the database is closed, and what was adopted was let go again
    if (this.shuttingDown) return;
    await this.parked.reap().catch((error: unknown) => console.warn(`restart: parked CLI processes a previous server left were not all reaped: ${errorMessage(error)}`));
    // The executions the restore closed as interrupted are written down, so a second start does
    // not have to conclude it again; an adopted one, open again
    this.persist(...cut);
    // What the servers core's callers added pointed at (a stub in a server that is gone) died with
    // the processes that read them; an adopted process is up, and keeps what it reads
    // (`held`: chats whose parked CLI runs under another live server; adopted ones are `alive` by now)
    removeChatExtrasConfigs(this.config.dataDir, (chatId) => !held.has(chatId) && !this.adoptedChats.has(chatId) && !this.chats.peek(chatId)?.alive);
    // Asked once the replay is over and not waited for: the agent answers within moments, and the
    // prompts it still waits on reach the panel as it does
    this.reattaching = Promise.all(
      adoptedSessions.map(async (session) => {
        await session?.reattach?.().catch(() => undefined);
      }),
    ).then(() => undefined);
  }

  /** Settles once every process this start adopted was asked what it still waits on: for tests and for whoever reports the start. */
  reattached(): Promise<void> {
    return this.reattaching;
  }

  /** Whether this start took the chat's running process over from the server before it, and it still runs. */
  adopted(id: string): boolean {
    return this.adoptedChats.has(id) && this.live(id);
  }

  /**
   * Takes over the parked processes a previous server left running (layer 2 of
   * docs/plans/survive-restarts.md, t4), with parking on: each one whose chat this start restored with
   * the execution it was running still open. One that cannot be adopted (its wrapper is gone, its
   * layout is another, another server took it first) is left to `reap`, and its cut turn to layer 3.
   */
  private adoptLeftBehind(stored: readonly StoredChat[]): Array<{ chat: LiveChat; parked: ParkedProcess }> {
    if (!this.config.parked) return [];
    const entries = new Map(stored.map((entry) => [entry.record.id, entry]));
    const adopted: Array<{ chat: LiveChat; parked: ParkedProcess }> = [];
    for (const row of this.parked.orphans()) {
      const chat = this.chats.peek(row.chatId);
      const entry = entries.get(row.chatId);
      const cut = chat?.cutOff;
      const open = cut ? entry?.executions.find((e) => e.id === cut.id) : undefined;
      // Only the process of the execution the chat was running: anything else is not this chat's to resume in
      if (!chat || !entry || !cut || !open || chat.executions[chat.executions.length - 1] !== cut || !chat.driver.parkable || chat.alive) continue;
      const parked = this.parked.adopt(row);
      if (!(parked instanceof ParkedProcess)) {
        if (parked !== 'held') console.warn(`restart: the parked process of chat ${chat.id} could not be adopted (${parked}); its turn is continued instead`);
        continue;
      }
      this.adoptProcess(chat, entry, open, parked, row.startedAt);
      adopted.push({ chat, parked });
    }
    return adopted;
  }

  /**
   * The chat goes on with the process it had: the execution the restore closed as interrupted is open
   * again, the messages written to the process are its own again, and its output is read from where
   * the server before this one committed. Its turn reads open when one was: the replay closes it if
   * it ended in the gap.
   */
  private adoptProcess(chat: LiveChat, entry: StoredChat, open: Execution, parked: ParkedProcess, startedAt: string): void {
    chat.executions[chat.executions.length - 1] = open;
    chat.cutOff = null;
    chat.endedAt = null;
    chat.error = null;
    const written = new Set((entry.record.pending ?? []).filter((m) => m.state === 'written').map((m) => m.id));
    chat.undelivered = chat.undelivered.filter((m) => !written.has(m.id));
    this.adoptedChats.add(chat.id);
    // Its token was the server before this one's (t5 carries it over); none is minted for it here
    this.wire(chat, parked, null, null, startedAt, { answered: parked.answeredRequests() });
    // Written down, the turn is open on the process: the result the replay or the process brings closes it
    if (open.turnOpen === true || parked.turnIsOpen) {
      chat.turnMessages = [];
      chat.turnOver = false;
      chat.turnOpen = true;
      // This server wrote nothing of it: at a limit it goes on as a turn the agent opened does
      chat.unwrittenTurn = true;
      parked.turn(true);
      chat.setStatus('busy');
    } else {
      chat.turnOver = true;
      goIdle(chat);
    }
  }

  /** Reads an adopted process's output as far as it goes now, and answers its session for `reattach`. */
  private async replayAdopted(chat: LiveChat, parked: ParkedProcess): Promise<DriverSession | null> {
    try {
      await parked.caughtUp();
    } catch {
      // What could not be read now is read as the tail goes on
    }
    this.noteActivity(chat);
    return chat.proc === parked ? chat.session : null;
  }

  /** Processes found at start working on a restored chat's session that are still up. */
  strays(): Array<{ chatId: string; pid: number }> {
    if (this.leftovers.size === 0) return [];
    const live = this.liveSessions();
    return [...this.leftovers].flatMap(([chatId, pids]) =>
      pids.filter((pid) => live.some((p) => p.pid === pid && p.sessionId === chatId)).map((pid) => ({ chatId, pid })),
    );
  }

  /** The processes of every driver that hold a session, read once so matching many chats costs one pass. */
  private liveSessions(): Array<{ pid: number; sessionId: string }> {
    return this.providers.list().flatMap((m) => this.providers.driverFor(m.id)?.liveSessions() ?? []);
  }

  /**
   * What would share the session with a process started for this chat now: any CLI process on it,
   * this wrapper's (another chat on the same session) or not, which includes whatever a previous
   * wrapper left.
   * A session that does not exist yet (a new chat, a fork) has no one on it.
   */
  private sessionHolders(chat: LiveChat): number[] {
    return chat.created ? chat.driver.sessionHolders(chat.id) : [];
  }

  /** Announces what changes in the chat from here on; `created` also announces the chat itself. */
  private watch(chat: LiveChat, created = false): void {
    if (created) this.publisher.created(chat.summary());
    else this.publisher.baseline(chat.summary());
    chat.emitter.on('event', (event: RunEvent) => {
      // A partial is only text on its way: it is neither stored nor shown in a list
      if (event.kind === 'partial') return;
      this.dirty.add(chat.id);
      // stderr changes nothing a list shows
      if (event.kind !== 'stderr') this.publisher.observe(chat.summary());
    });
  }

  /**
   * Announces what the chat is doing, when it changed. Called after every line the CLI writes, so
   * the comparison comes first: a chat streaming a paragraph produces dozens of lines a second and
   * none of them changes the one word the ticker shows.
   */
  private noteActivity(chat: LiveChat): void {
    const key = activityKey(chat.alive ? chat.activity.current() : null);
    if (key !== chat.activityKey) {
      chat.activityKey = key;
      this.publisher.activity(chat.summary());
    }
    this.noteBranchActivity(chat);
  }

  /**
   * The same for each subagent the chat is running, by the call that launched it. A subagent whose
   * ticker is gone (it reported back, or the turn or the process ended) is announced as doing
   * nothing, once.
   */
  private noteBranchActivity(chat: LiveChat): void {
    const moved: Array<{ toolUseId: string; activity: ChatActivity | null }> = [];
    for (const [toolUseId, tracker] of chat.branchActivity) {
      const activity = chat.alive ? tracker.current() : null;
      const key = activityKey(activity);
      if (key === (chat.branchActivityKeys.get(toolUseId) ?? '')) continue;
      chat.branchActivityKeys.set(toolUseId, key);
      moved.push({ toolUseId, activity });
    }
    for (const [toolUseId, key] of chat.branchActivityKeys) {
      if (chat.branchActivity.has(toolUseId)) continue;
      chat.branchActivityKeys.delete(toolUseId);
      if (key) moved.push({ toolUseId, activity: null });
    }
    if (moved.length === 0) return;
    const run = chat.summary();
    for (const { toolUseId, activity } of moved) {
      this.publisher.subagentActivity(run, { toolUseId, agentId: chat.branches.subagents.get(toolUseId)?.agentId ?? null, activity });
    }
  }

  list(): ChatRuntime[] {
    return this.chats.summaries().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** A retired chat answers with the summary it was retired with, which is what waking it would read back */
  get(id: string): ChatRuntime | null {
    const summary = this.chats.summaryOf(id);
    if (!summary) return null;
    // A message to one subagent is listed with the chat's own: the page tells them apart by `to`
    const toAgents = this.agentMessages.list(id, this.chats.peek(id)?.alive === true);
    return toAgents.length ? { ...summary, pending: [...(summary.pending ?? []), ...toAgents] } : summary;
  }

  /** What became of the turns the chat's agent scheduled, oldest first: what the transcript draws a row for at each one's time */
  scheduleEvents(id: string): ChatScheduleEvent[] {
    try {
      return this.db.scheduleEvents(id);
    } catch {
      return [];
    }
  }

  /**
   * A turn the agent scheduled fired or was lost with its process: a row the transcript keeps (the
   * CLI's own lines say neither), and a notice the page draws as it happens.
   */
  private scheduleEvent(chat: LiveChat, kind: ChatScheduleEvent['kind'], fire: PendingFire, at = new Date().toISOString()): void {
    const event: ChatScheduleEvent = { id: randomUUID(), at, kind, source: fire.source, jobId: fire.id, prompt: fire.prompt, recurring: fire.recurring };
    try {
      this.db.addScheduleEvent(chat.id, event);
    } catch {
      // The database closed under a shutdown: the page still hears it now
    }
    const what = fire.source === 'wakeup' ? 'Loop wakeup' : 'Scheduled task';
    const text = kind === 'fired' ? `${what} fired: ${fire.prompt}` : `${what} dropped, its process ended before it fired: ${fire.prompt}`;
    chat.push({ kind: 'notice', text, data: { reason: 'schedule', event, fires: chat.alive ? chat.scheduled.list() : [] } });
  }

  /**
   * The list a chat's page shows over its composer, sent on the chat's own stream when it changes: the
   * run events a list hears say nothing of it, and it changes rarely (a scheduling call, a cancel)
   */
  private scheduleChanged(chat: LiveChat): void {
    const fires = chat.scheduled.list();
    chat.push({ kind: 'notice', text: `Scheduled turns pending: ${fires.length}`, data: { reason: 'scheduled', fires } });
  }

  /**
   * A person asks for a scheduled turn to be cancelled. The CLI keeps it in its process and offers no
   * control request for it, so the agent is asked to do it with its own documented tool (`CronDelete`,
   * or `ScheduleWakeup` with `stop: true`), as the CLI's docs tell a person to: "ask Claude to cancel
   * it" (https://code.claude.com/docs/en/scheduled-tasks#manage-session-scoped-scheduled-tasks). Ending
   * the process would not do: a resume restores the jobs. Answers the fire, marked as being cancelled.
   */
  markCancelling(id: string, jobId: string): ChatScheduledFire | null {
    const chat = this.chats.get(id);
    if (!chat?.alive) return null;
    if (!chat.scheduled.markCancelling(jobId)) return null;
    this.scheduleChanged(chat);
    return chat.scheduled.list().find((fire) => fire.id === jobId) ?? null;
  }

  /** The person's messages to subagents that were delivered, oldest first: what the lead's transcript is drawn with a row for */
  sentToAgents(id: string): SentToAgent[] {
    return this.agentMessages
      .history(id)
      .filter((m) => m.source === 'person' && m.state === 'delivered')
      .map((m) => ({ id: m.id, agentId: m.agentId, text: m.words, at: m.deliveredAt ?? m.sentAt }));
  }

  /**
   * One subagent of a live chat, by the CLI's agent id or by the tool call that launched it: what a
   * message to it needs (its agent id) and whether it can still take one
   */
  subagentOf(chatId: string, id: string): { agentId: string | null; status: 'running' | 'waiting' | 'completed' | 'failed' | 'stopped'; description: string } | null {
    const chat = this.chats.peek(chatId);
    if (!chat) return null;
    for (const sub of chat.branches.subagents.values()) {
      if (sub.agentId === id || sub.toolUseId === id) return { agentId: sub.agentId ?? null, status: sub.status, description: sub.description };
    }
    return null;
  }

  /** Whether the chat has a process of its own up now: a message to a subagent needs its bridge */
  live(id: string): boolean {
    return this.chats.peek(id)?.alive === true;
  }

  /**
   * Whether the chat's process loads the `claudio-bridge` mod: a run without it (the assistant, a
   * confined or policy-bound API chat, `api: false`) would only lose the message after 15 s
   */
  bridged(id: string): boolean {
    const chat = this.chats.peek(id);
    return chat?.alive === true && this.loadsBridge(chat);
  }

  /**
   * The tokens and cost of the chat's last turn alone (see `LiveChat.lastTurn`). Read when that
   * turn's `result` event arrives: the event is pushed after the figures are set.
   */
  lastTurn(id: string): { tokens: TokenUsage | null; costUsd: number | null } | null {
    return this.chats.get(id)?.lastTurn ?? null;
  }

  /**
   * What the process working on a chat is doing right now, read from the events it streamed: when
   * it last did anything, and the shell commands it started and has not had an answer to. Null
   * when Claudio has no process on the chat, which is when there is nothing to watch. Only the
   * live execution counts: a command a previous wrapper left unanswered is not running.
   */
  pulse(id: string): ChatPulse | null {
    const trace = this.trace(id);
    if (!trace) return null;
    return {
      lastEventAt: trace.lastEventAt,
      commands: runningCommands(trace).map((call) => {
        const beat = trace.heartbeats.get(call.id);
        return {
          command: typeof call.input.command === 'string' ? call.input.command : 'a command',
          startedAt: call.at,
          toolUseId: call.id,
          ...(beat ? { heartbeat: beat } : {}),
        };
      }),
    };
  }

  /**
   * Every tool call the live execution has made and what came back, with the CLI's heartbeats for
   * the ones still running: what the signals of a worker that is busy and getting nowhere are read
   * from. Null when Claudio has no process on the chat. A turn that ended closes whatever was still
   * open in it, so a call an interrupt left without an answer is not a command running for ever.
   */
  trace(id: string): Trace | null {
    const chat = this.chats.get(id);
    const live = chat?.execution;
    if (!chat || !live || !chat.alive) return null;
    const calls = new Map<string, ToolCall>();
    const guards: GuardTraceEntry[] = [];
    // Each agent's own last event, the lead's under '': silence is judged per agent
    const activity = new Map<string, string>();
    for (const event of chat.events) {
      if (event.ts < live.startedAt) continue;
      if (event.entry) activity.set(event.entry.parentToolUseId ?? '', event.ts);
      if (event.kind === 'guard' && event.guard) {
        guards.push({ at: event.ts, outcome: event.guard.outcome, rule: event.guard.rule });
        continue;
      }
      if (event.kind === 'result') {
        for (const call of calls.values()) call.endedAt ??= event.ts;
        continue;
      }
      // A subagent's calls stream on its sidechain, each line naming the lead's call that launched it
      const parent = event.entry?.parentToolUseId ?? null;
      for (const block of event.entry?.blocks ?? []) {
        if (block.type === 'tool_use') {
          const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {};
          calls.set(block.id, { id: block.id, name: block.name, input, at: event.ts, endedAt: null, isError: false, result: '', ...(parent ? { parentToolUseId: parent } : {}) });
        } else if (block.type === 'tool_result') {
          const call = calls.get(block.toolUseId);
          if (call) Object.assign(call, { endedAt: event.ts, isError: block.isError, result: block.content.slice(0, 300) });
        }
      }
    }
    // Who each subagent is, by the call that launched it: what a signal about one of its calls names
    const agents = new Map<string, TraceAgent>();
    for (const call of calls.values()) {
      if (!call.parentToolUseId || agents.has(call.parentToolUseId)) continue;
      const sub = chat.branches.subagents.get(call.parentToolUseId);
      agents.set(call.parentToolUseId, sub ? { ...(sub.agentId ? { agentId: sub.agentId } : {}), description: sub.description, subagentType: sub.subagentType } : {});
    }
    // What the lead delegated and still runs: it is waiting on that, not silent
    const subagents: DelegatedAgent[] = [];
    for (const sub of chat.branches.subagents.values()) {
      if (sub.status !== 'running' && sub.status !== 'waiting') continue;
      subagents.push({
        toolUseId: sub.toolUseId,
        status: sub.status,
        startedAt: sub.runs?.[sub.runs.length - 1]?.startedAt ?? sub.startedAt,
        ...(sub.agentId ? { agentId: sub.agentId } : {}),
        description: sub.description,
        subagentType: sub.subagentType,
        ...(sub.cwd ? { cwd: sub.cwd } : {}),
      });
    }
    let background = 0;
    for (const task of chat.branches.tasks.values()) if (task.status === 'running') background++;
    for (const workflow of chat.branches.workflows.values()) if (workflow.status === 'running') background++;
    return {
      executionStartedAt: live.startedAt,
      lastEventAt: chat.activityAt,
      calls: [...calls.values()],
      heartbeats: new Map(chat.heartbeats),
      ...(guards.length ? { guards } : {}),
      ...(agents.size ? { agents } : {}),
      activity,
      delegated: { subagents, background },
    };
  }

  /**
   * Kills the process tree of one command a chat is running, and only that: the turn goes on, the
   * CLI writes a failed result for the call and the worker carries on with it. Which processes are
   * the command's is worked out from the tree under the CLI's pid and from when each started (see
   * {@link commandRoots}); nothing is matched on a command line. Refuses rather than guesses when
   * the command has no process of its own to be found.
   */
  cancelCommand(id: string, toolUseId: string): { command: string; processes: number; parentToolUseId?: string } {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    const trace = this.trace(id);
    if (!trace || !chat.proc?.pid) throw new Error('the chat has no live process, so it runs no command');
    const open = runningCommands(trace);
    const at = open.findIndex((c) => c.id === toolUseId);
    const call = open[at];
    if (!call) throw new Error(`the call ${toolUseId} is not a command that is running: it may have ended already`);
    const table = processTable();
    if (table.length === 0) throw new Error('a command can only be cancelled where /proc lists the processes, which this system does not');
    const cli = cliProcessOf(table, chat.proc.pid, chat.id);
    if (!cli) throw new Error('the CLI process is gone');
    const { roots, unclaimed } = commandRoots(table, cli.pid, open.map((c) => Date.parse(c.at)));    const root = roots[at];
    if (!root) throw new Error('no process of this command was found: it has not started yet, or has ended');
    // Never the CLI itself, whatever the clock says: that is stopping the chat, which has its own action
    if (root.argv.includes('stream-json')) throw new Error('the process found for this command is a CLI, not a command');
    // A background command also leaves a child of the CLI behind, and nothing says which one is whose
    const earliest = Date.parse(open[0]?.at ?? call.at);
    if (unclaimed > 0 && trace.calls.some((c) => c.name === 'Bash' && c.input.run_in_background === true && Date.parse(c.at) >= earliest - 2000)) {
      throw new Error('cannot tell this command\'s process from a background command\'s started beside it: stop the chat or wait');
    }
    chat.cancelled.add(toolUseId);
    const command = typeof call.input.command === 'string' ? call.input.command : 'a command';
    return { command, processes: terminateTree(root, table), ...(call.parentToolUseId ? { parentToolUseId: call.parentToolUseId } : {}) };
  }

  events(id: string, sinceSeq = 0): RunEvent[] {
    return this.chats.get(id)?.events.filter((e) => e.seq > sinceSeq) ?? [];
  }

  /** Where a chat's event buffer stands, for a page that reads the transcript and then opens the stream. */
  streamPosition(id: string): { seq: number; executionSeq: number } | null {
    const chat = this.chats.get(id);
    return chat ? { seq: chat.seq, executionSeq: chat.executionSeq } : null;
  }

  /** The block being written right now, whole, for a subscriber that joined in the middle of it. */
  partialSnapshot(id: string): RunEvent | null {
    return this.chats.get(id)?.partialSnapshot() ?? null;
  }

  /**
   * The messages a chat's process streamed, oldest first: what its transcript would hold, for a
   * chat that keeps none (housekeeping ones run without persistence, and a new one has written
   * nothing yet). Null when Claudio has no such chat.
   */
  messages(id: string): TranscriptEntry[] | null {
    const chat = this.chats.get(id);
    if (!chat) return null;
    return chat.events.flatMap((e): TranscriptEntry[] => (e.kind === 'message' && e.entry ? [e.entry] : []));
  }

  activeCount(): number {
    return [...this.chats.values()].filter((r) => r.alive).length;
  }

  /**
   * The guard files the chats' plans name: the sweep of the guard folder never removes these, since a
   * process reads its rules file on every tool call. A chat without a process counts too: its plan
   * is what it would be launched with until its next spawn derives another.
   */
  liveGuardFiles(): string[] {
    return [...this.chats.values()].flatMap((chat) => {
      const plan = chat.opts.guards;
      return plan ? [plan.settingsPath, join(dirname(plan.settingsPath), `${plan.rulesSha256.slice(0, 16)}.rules.json`)] : [];
    });
  }

  /** The chats whose process is up, with its pid: what the resource report of the machine is grouped by */
  livePids(): Array<{ chatId: string; pid: number }> {
    return [...this.chats.values()].flatMap((chat) => (chat.alive && chat.proc?.pid !== undefined ? [{ chatId: chat.id, pid: chat.proc.pid }] : []));
  }

  subscribe(id: string, listener: (event: RunEvent) => void): () => void {
    const chat = this.chats.get(id);
    if (!chat) return () => {};
    chat.emitter.on('event', listener);
    // The stream route is the only caller, and it stands for a person reading the chat
    chat.viewers++;
    let open = true;
    return () => {
      chat.emitter.off('event', listener);
      if (open) chat.viewers--;
      open = false;
    };
  }

  /**
   * Starts a new chat: a new session, under an id Claudio chooses and imposes on the CLI. Continuing
   * a conversation that exists is `resume` (the same chat) or `fork` (a new one), never this.
   */
  start(opts: NewChat, meta: RunMeta = {}): ChatRuntime {
    if (!opts.prompt?.trim() && !opts.attachments?.length) throw new ChatRefusal('prompt is required');
    const driver = this.driverFor(opts.provider);
    const room = this.admit(opts, driver, classOfStart({ purpose: opts.purpose, internal: opts.internal, queued: meta.queued }), resolve(opts.cwd ?? this.config.workspaceDir));
    const attachments = this.resolveAttachments(opts.attachments);
    const origin = opts.internal ? 'internal' : meta.orchestrationId ? 'orchestration' : opts.apiClient ? 'api' : 'claudio';
    if (opts.apiPolicy) opts.apiAttachments = attachments.map((a) => a.path);
    const chat = new LiveChat(randomUUID(), opts, meta, origin, null, this.chatDefaults(), driver);
    // The starter derived the plan a moment ago, or chose none: the first process runs as it said
    this.guardsGiven.add(chat);
    return this.begin(chat, opts.prompt, attachments, room);
  }

  /**
   * Continues a chat nobody holds, in place: a new execution on the same session, which keeps its id.
   * A chat this wrapper has no record of (it was started from a terminal, say) is adopted: it
   * becomes ours to drive, and stays `external`, because that is where it was born. Whether
   * something holds the session is checked again here, on the process table, whatever the caller
   * saw a moment ago.
   */
  resume(id: string, request: ResumeChatRequest & ResolvedTools & ExecutionExtras, adopt?: AdoptedChat): ChatRuntime {
    if (!request.prompt?.trim() && !request.attachments?.length) throw new ChatRefusal('prompt is required');
    let chat = this.chats.get(id);
    if (chat?.alive) throw new ChatRefusal('the chat already has a live execution; send it a message instead');
    const driver = chat?.driver ?? this.driverFor(request.provider);
    const room = this.admit(request, driver, classOfStart({ purpose: request.purpose, housekeeping: request.housekeeping !== undefined, queued: request.queued }), chat ? (chat.workingDir ?? chat.cwd) : (adopt?.cwd ?? null));
    const attachments = this.resolveAttachments(request.attachments);
    if (!chat) {
      if (!adopt) throw new ChatNotFoundError();
      chat = new LiveChat(id, { prompt: request.prompt, cwd: adopt.cwd, name: adopt.name, ...(adopt.model ? { model: adopt.model } : {}) }, {}, 'external', null, this.chatDefaults(), driver, true);
      chat.workingDir = adopt.cwd;
    }
    this.applyStartOptions(chat, request);
    // The files a resume attaches join the ones a confined chat may read; its guard was armed with them
    if (chat.opts.apiPolicy && attachments.length) chat.opts.apiAttachments = [...new Set([...(chat.opts.apiAttachments ?? []), ...attachments.map((a) => a.path)])];
    // A new execution is a new turn to see through: the replay it may need is its own, not one an
    // earlier execution of the chat already spent (a flow run continues its member's chat this way)
    chat.limitReplays = 0;
    const known = this.chats.has(id);
    if (!known) this.chats.set(id, chat);
    chat.purpose = request.housekeeping ?? null;
    try {
      this.spawnProcess(chat, sent(request.prompt, attachments), room);
    } catch (err) {
      // Refused before any process started (something else holds the session): an adopted chat is not ours yet
      chat.purpose = null;
      if (!known) this.discardUnstarted(id);
      throw err;
    }
    if (!known) this.watch(chat, true);
    return chat.summary();
  }

  /**
   * Continues a chat in a copy: a new chat, with the same history, that records where it came from.
   * The copy's id is chosen here and imposed on the CLI (`--session-id` beside `--fork-session`), so
   * the chat exists under its final id from the first instant and no other row can stand for it.
   */
  fork(sourceId: string, request: ResumeChatRequest & ResolvedTools & Pick<ExecutionExtras, 'handBack' | 'purpose' | 'guards'>, source: AdoptedChat, copy?: ForkFromCopy): ChatRuntime {
    if (!request.prompt?.trim() && !request.attachments?.length) throw new ChatRefusal('prompt is required');
    if (copy && this.chats.has(copy.id)) throw new ChatRefusal('a chat with that id exists already', 409);
    // Another device's chat is nothing of this one's: no mode, account, tools or marker of a local chat may carry over
    const known = copy ? undefined : this.chats.get(sourceId);
    if (known?.opts.apiPolicy) throw new ChatRefusal('a confined API chat cannot be forked: start a new chat with the policy it needs', 409);
    const driver = known?.driver ?? this.driverFor(request.provider);
    const room = this.admit(request, driver, classOfStart({ purpose: request.purpose }), source.cwd);
    const attachments = this.resolveAttachments(request.attachments);
    const chat = new LiveChat(
      copy?.id ?? randomUUID(),
      {
        prompt: request.prompt,
        cwd: source.cwd,
        // A continuation goes on under the origin's title: it is the same conversation, carried here
        name: (copy ? source.name : `${source.name} (fork)`).slice(0, 60),
        ...(source.model ? { model: source.model } : {}),
        // A fork thinks as hard as its source did, unless the request says otherwise
        ...(known?.effort ? { effort: known.effort } : {}),
      },
      {},
      'claudio',
      { chatId: sourceId, at: now(), ...(copy ? { device: copy.device } : {}) },
      this.chatDefaults(),
      driver,
    );
    // An agent that names its own sessions is asked to copy by the name it gave, not the chat's
    chat.forkFrom = driver.sessionIds === 'assigned' ? (known?.nativeId ?? sourceId) : sourceId;
    chat.workingDir = source.cwd;
    // A fork of an assistant chat is an assistant chat: the marker comes from the source, never from the request
    if (known?.opts.claudioAssistant) chat.opts.claudioAssistant = known.opts.claudioAssistant;
    if (known) chat.permissionMode = known.permissionMode;
    // A fork goes on where its source was, as `ChatStartOptions.account` says: on its account, and
    // pinned to it when the source was; the rotation still moves it from there at a limit. A request
    // that names an account wins (applied next)
    if (known) {
      chat.account = known.account;
      if (known.opts.account) chat.opts.account = known.opts.account;
      // The copy's first result reports the source's totals plus its own turn: only the turn is its
      chat.reported = known.reported;
    }
    // The same for a continuation, from the totals the origin last reported
    if (copy?.reported) chat.reported = copy.reported;
    this.applyStartOptions(chat, request);
    const started = this.begin(chat, request.prompt, attachments, room);
    if (copy) this.watchCopy(chat, copy.settled);
    return started;
  }

  /**
   * Tells a continuation once whether the CLI made its copy: its first `init` (where `forkFrom` is
   * cleared) says it did; an execution that ended before one says it did not. Either way the staged
   * source file is no longer needed (spike 1 of docs/plans/chats-across-devices.md).
   */
  private watchCopy(chat: LiveChat, settled: (created: boolean) => void): void {
    let done = false;
    const finish = (created: boolean): void => {
      if (done) return;
      done = true;
      chat.emitter.off('event', onEvent);
      this.off('chat-context', onContext);
      settled(created);
    };
    const onEvent = (): void => {
      if (chat.created) finish(true);
    };
    const onContext = (id: string, signal: ContextSignal): void => {
      if (id === chat.id && signal.kind === 'ended') finish(chat.created);
    };
    chat.emitter.on('event', onEvent);
    this.on('chat-context', onContext);
    // An init read before the listeners were on (never today: the process answers on a later tick)
    if (chat.created) finish(true);
  }

  /**
   * The idle chats whose input a start would end to fit, least recently used first: those held warm
   * for a reader past the idle timeout, and an OpenAI client's chats at any point of their wait. They
   * exit within moments, as after the idle timeout, so they count as free. Empty when there is room
   * already, null when ending every candidate would still not make room: then the start is refused
   * anyway, and nobody's process is ended for it. Nothing is ended here: {@link evict} does that,
   * once nothing else refuses the start.
   */
  private evictionFor(limit: number): LiveChat[] | null {
    const at = Date.now();
    let busy = 0;
    const idle: LiveChat[] = [];
    for (const chat of this.chats.values()) {
      // Its process may have exited already: the slot stays taken until its replacement starts
      if (chat.slotReserved) {
        busy++;
        continue;
      }
      if (!chat.alive || chat.released) continue;
      busy++;
      if (this.evictable(chat, at)) idle.push(chat);
    }
    const excess = busy - limit + 1;
    if (excess <= 0) return [];
    if (idle.length < excess) return null;
    return idle.sort((a, b) => (a.idleSince ?? 0) - (b.idleSince ?? 0)).slice(0, excess);
  }

  /**
   * Ends the input of the chats {@link evictionFor} chose. `released` is set before this returns,
   * and admission runs to the spawn without yielding, so two starts never take the same slot.
   */
  private evict(chats: readonly LiveChat[]): void {
    const at = Date.now();
    for (const chat of chats) {
      if (chat.origin === 'api') console.warn(`run slots: ended the idle process of API chat ${chat.id} (idle ${String(Math.round((at - (chat.idleSince ?? at)) / 1000))} s) for a new run`);
      chat.released = true;
      chat.session?.endInput();
    }
  }

  /**
   * An idle process whose input can be ended for a slot without losing anything. Never one with a
   * message waiting for it or for its replacement, or a turn being prepared for it (`preparing`).
   * Never one with work running in the background, however long it has been idle (D3): its process
   * does not exit when its input ends, so it would count as free while it still runs, and the CLI
   * kills that work once it has waited for it long enough. Past the idle timeout the rule is the one
   * warm chats always had; before it, only an API chat's slot is given away.
   */
  private evictable(chat: LiveChat, at: number): boolean {
    if (chat.status !== 'idle' || chat.idleSince === null || chat.preparing > 0 || chat.pending.size > 0) return false;
    if (runsInBackground(chat.branches)) return false;
    // What its agent scheduled would be lost with the process: kept like background work, up to its limit
    if (chat.scheduled.holds(at)) return false;
    if (at - chat.idleSince >= idleTimeoutMs()) return true;
    return this.evictableApiChat(chat);
  }

  /**
   * An OpenAI client's chat whose idle process may give its slot away before the idle timeout: every
   * new conversation (and each background task of a client like Open WebUI) is a chat of its own,
   * and their idle processes would otherwise refuse everyone, a person included, for ten minutes. Its
   * next turn resumes cold, as after the timeout. Only one that waits for nothing: no permission
   * prompt, no client tool call held, owed or not yet handed to the CLI, no limit to replay.
   */
  private evictableApiChat(chat: LiveChat): boolean {
    if (chat.origin !== 'api' || this.leaving(chat) || chat.rateLimited || chat.pendingAccount || chat.armingQueue.length > 0) return false;
    if (chat.permissionHost?.holding?.()) return false;
    return !(this.permissions?.has(chat.id) ?? false);
  }

  /**
   * Keeps the chat's idle process from giving its slot away while a caller prepares the turn it is
   * about to send (the /v1 route awaits settings between deciding the chat is live and sending to
   * it). Returns the release, which the caller runs once the turn is sent or abandoned.
   */
  holdForTurn(id: string): () => void {
    const chat = this.chats.get(id);
    if (!chat) return () => {};
    chat.preparing++;
    let held = true;
    return () => {
      if (held) chat.preparing--;
      held = false;
    };
  }

  /**
   * The chat's process will read no more messages (its slot given away, its input ended, a
   * replacement already queued): a turn that needs its own launch flags waits for the exit and
   * resumes cold, since a message sent now would be held for a replacement started with the chat's.
   */
  isLeaving(id: string): boolean {
    const chat = this.chats.get(id);
    return !!chat && this.leaving(chat);
  }

  /** The project of a folder, null when it has none or the lookup fails: a rule only ever narrows what a project has. */
  private projectOfDir(dir: string): string | null {
    try {
      return this.projectOf?.(dir) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Refuses what cannot start, before anything is created, and answers which idle processes the
   * start ends to fit: the caller hands them to the spawn ({@link spawnProcess}), so a start refused
   * later still (an unknown attachment, a session held elsewhere) has ended nobody's.
   */
  private admit(opts: ChatStartOptions, driver: ProviderDriver, kind: StartClass = 'other', dir: string | null = null): LiveChat[] {
    if (opts.account !== undefined) {
      if (!this.accounts) throw new ChatRefusal('accounts are not available here');
      try {
        this.accounts.ref(opts.account);
      } catch {
        throw new ChatRefusal(`account ${opts.account} not found`);
      }
      // D10: a pin never overrides a project's rule; refused here, before anything is ended or created
      if (dir !== null && !allowsAccount(this.accounts.policyFor(this.projectOfDir(dir)), opts.account)) {
        throw new ChatStartRefusal(`account ${opts.account} is not allowed on this project by its rule: choose one of the rule's accounts, or edit the rule`, 409, 'account-not-allowed');
      }
    }
    // A person's chat goes before a worker: while one was refused a place, the places that free up are kept for its retry
    if (kind === 'worker' && this.interactive.active()) {
      throw new QueueYieldRefusal(`${QUEUE_YIELD_PREFIX}: a chat a person asked for is waiting for a place`);
    }
    let room: LiveChat[];
    try {
      const limit = this.defaults.maxConcurrentRuns;
      const found = this.evictionFor(limit);
      if (found === null) throw new RunSlotRefusal(limit);
      room = found;
      // Refused by the machine's memory, not by the count: a chat started now could be the one the kernel kills
      const { refusal } = readSystemLoad(this.admission);
      if (refusal) throw new MemoryRefusal(refusal);
    } catch (err) {
      // The person is told exactly what they were told before; the refusal only also reserves the next place
      if (kind === 'interactive' && isTransientRefusal(err)) {
        this.interactive.hold();
      }
      throw err;
    }
    if (kind === 'interactive') this.interactive.release();
    return room;
  }

  /** What a new chat starts from: the configured workspace, and the default mode as it stands now */
  private chatDefaults(): Pick<CoreConfig, 'workspaceDir' | 'defaultPermissionMode'> {
    return { workspaceDir: this.config.workspaceDir, defaultPermissionMode: this.defaults.defaultPermissionMode };
  }

  /** What a request chooses for the execution it starts, on top of what the chat already had. */
  private applyStartOptions(chat: LiveChat, options: ChatStartOptions & ResolvedTools & ExecutionExtras): void {
    const { opts } = chat;
    if (options.handBack) {
      for (const key of ['lessons', 'agent', 'agentsFile', 'jsonSchema', 'systemPromptSnapshot', 'uploads', 'confine', 'keepAlive', 'permissionMode', 'appendSystemPrompt', 'allowedTools', 'disallowedTools', 'maxBudgetUsd', 'permissionPrompts', 'toolConfig', 'mcp'] as const) {
        delete opts[key];
      }
      chat.setSettings({ permissionMode: options.permissionMode ?? this.defaults.defaultPermissionMode });
    }
    if (options.agent !== undefined) {
      if (options.agent === null) delete opts.agent;
      else opts.agent = options.agent;
    }
    if (options.agentsFile !== undefined) {
      if (options.agentsFile === null) delete opts.agentsFile;
      else opts.agentsFile = options.agentsFile;
    }
    if (options.jsonSchema !== undefined) {
      if (options.jsonSchema === null) delete opts.jsonSchema;
      else opts.jsonSchema = options.jsonSchema;
    }
    if (options.systemPromptSnapshot !== undefined) {
      if (options.systemPromptSnapshot === null) delete opts.systemPromptSnapshot;
      else opts.systemPromptSnapshot = options.systemPromptSnapshot;
    }
    if (options.lessons !== undefined) {
      if (options.lessons === null) delete opts.lessons;
      else opts.lessons = options.lessons;
    }
    if (options.uploads !== undefined) {
      if (options.uploads === null) delete opts.uploads;
      else opts.uploads = options.uploads;
    }
    if (options.keepAlive !== undefined) opts.keepAlive = options.keepAlive;
    if (options.purpose !== undefined) opts.purpose = options.purpose;
    if (options.meshRun !== undefined) {
      if (options.meshRun === null) delete opts.meshRun;
      else opts.meshRun = options.meshRun;
    }
    if (options.account !== undefined) opts.account = options.account;
    if (options.confine !== undefined) {
      if (options.confine === null) delete opts.confine;
      else opts.confine = options.confine;
    }
    if (options.guards !== undefined) {
      if (options.guards === null) delete opts.guards;
      else opts.guards = options.guards;
      this.guardsGiven.add(chat);
    }
    if (options.extraMcpServers !== undefined) {
      if (options.extraMcpServers === null) delete opts.extraMcpServers;
      else opts.extraMcpServers = options.extraMcpServers;
    }
    chat.setSettings({ ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}), ...(options.model ? { model: options.model } : {}) });
    // A rewind point belongs to the one process the resume starts, not to the ones after it
    if ('resumeSessionAt' in options || options.handBack) delete opts.resumeSessionAt;
    if (options.resumeSessionAt) opts.resumeSessionAt = options.resumeSessionAt;
    for (const key of ['model', 'effort', 'permissionMode', 'appendSystemPrompt', 'allowedTools', 'disallowedTools', 'maxBudgetUsd', 'maxTurns', 'fallbackModel', 'thinking', 'maxThinkingTokens', 'thinkingDisplay', 'permissionPrompts'] as const) {
      if (options[key] !== undefined) Object.assign(opts, { [key]: options[key] });
    }
    // `null` takes the chat back to the servers the CLI loads on its own
    if (options.mcp === null) delete opts.mcp;
    else if (options.mcp) opts.mcp = options.mcp;
    if (options.toolConfig !== undefined) opts.toolConfig = options.toolConfig;
  }

  private begin(chat: LiveChat, prompt: string, attachments: Attachment[], room: readonly LiveChat[]): ChatRuntime {
    // The working directory is never created here (D9): an empty folder in place of a missing one
    // turned a mistyped path, or a volume that was not mounted, into a run that read nothing
    this.chats.set(chat.id, chat);
    try {
      this.spawnProcess(chat, sent(prompt, attachments), room);
    } catch (err) {
      this.discardUnstarted(chat.id);
      throw err;
    }
    // After the spawn, so the announcement carries the status the process started with
    this.watch(chat, true);
    return chat.summary();
  }

  /**
   * Sends a new turn. A chat has at most one process: a live one gets the message, one on its way
   * out hands it to the single process that replaces it, and only a chat with none resumes the
   * session with --resume.
   */
  send(id: string, text: string, attachmentIds: string[] = [], messageId?: string, from: MessageFrom = {}): ChatRuntime {
    this.sendMessage(id, text, attachmentIds, messageId, undefined, from);
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    return chat.summary();
  }

  /**
   * {@link send}, answering how the message was taken and the id it goes by (docs/chat-delivery.md).
   * An id already taken writes nothing and answers as it did the first time: a send retried after a
   * timeout reaches the agent once. `from` says who wrote it when a person did not (a hint of the
   * Supervisor's, a notice of Claudio's): the page draws it as a notice, never as the person's.
   */
  sendMessage(id: string, text: string, attachmentIds: string[] = [], messageId?: string, purpose?: HousekeepingPurpose, from: MessageFrom = {}): ChatMessageReceipt {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    const known = messageId ? chat.receipts.get(messageId) : undefined;
    if (known) return { ...known, duplicate: true };
    const attachments = this.resolveAttachments(attachmentIds);
    if (!text.trim() && attachments.length === 0) throw new Error('text is required');
    if (chat.opts.apiPolicy) {
      // Images and PDFs reach the model inline; any other file is read by path, which only the files
      // its guard and `--add-dir` were given at the start or a resume can be
      const known = new Set(chat.opts.apiAttachments ?? []);
      const unread = attachments.find((a) => a.kind === 'file' && !known.has(a.path));
      if (unread) throw new ChatStartRefusal(`a confined API chat reads attached files only from its start or a resume: ${unread.name} cannot be read now`, 400);
    }
    // Another agent's message is only ever a turn of its own (docs/mesh-coordination.md): written into a
    // running turn it would be absorbed at the next tool result, and held for a replacement it would
    // start a turn nobody decided on. The wake policy asked first; this holds the line if the chat changed since
    if (from.source === 'agent' && (this.leaving(chat) || (chat.alive && chat.status !== 'idle'))) {
      throw new ChatRefusal('the chat is working: a message from another agent waits for it to be idle', 409);
    }
    const message: SentMessage = { id: messageId ?? randomUUID(), text, attachments, sentAt: now(), source: from.source ?? 'person', ...(from.words !== undefined ? { words: from.words } : {}) };
    // The person has seen the chat since: what was lost before is theirs to have sent again or not
    chat.undelivered = [];
    let taken: ChatMessageTaken;
    if (this.leaving(chat)) {
      // Held for a replacement process, it would reach the CLI as work and its result would be fanned out as such
      if (purpose) throw new ChatRefusal('the chat is ending: try again when it has', 409);
      if (chat.alive && chat.released) {
        // Its process gave its slot to a start and is on its way out: the replacement takes a slot
        // now, or the sender hears there is none. Left to the exit, the slot could be gone by then,
        // and the message lost with the turn failed. The slot is the chat's (`slotReserved`) until
        // the replacement takes it at the exit, without a second admission that could refuse
        this.evict(this.admit({}, chat.driver, classOfChat(chat.origin)));
        chat.slotReserved = true;
      }
      // A message written now would never be read: it waits for the replacement, behind any
      // message already waiting, so the order they were sent in is the order they arrive in
      chat.pending.set(message.id, { ...message, state: 'held', order: chat.writes, results: chat.results });
      chat.push({ kind: 'message', entry: userEntry(message, message.text) });
      taken = 'held';
    } else if (!chat.alive) {
      // A wake is a worker's start: it gives way to a person waiting for a place, and its refusal holds none
      const room = this.admit({}, chat.driver, purpose ? 'other' : from.source === 'agent' ? 'worker' : classOfChat(chat.origin));
      chat.purpose = purpose ?? null;
      try {
        this.spawnProcess(chat, message, room);
      } catch (err) {
        chat.purpose = null;
        throw err;
      }
      taken = 'started';
    } else {
      const idle = chat.status === 'idle';
      // A housekeeping turn is only ever sent to a chat between turns: on a busy one the purpose would mark the wrong result
      if (purpose && !idle) throw new ChatRefusal('the chat is working: try again when it is idle', 409);
      if (purpose) chat.purpose = purpose;
      this.writeUserMessage(chat, message);
      // A driver that starts the turn at once has reported it taken by now; a CLI that reports
      // nothing leaves it written, as far as anyone here can tell
      taken = idle || (chat.reportsDelivery !== false && !chat.pending.has(message.id)) ? 'started' : 'written';
    }
    const receipt = { id: message.id, taken };
    chat.remember(receipt);
    this.persist(chat);
    // A person wrote to the chat: a wait it was in is over at once (docs/accounts.md), unless this is the
    // limit's own replay of a turn. Housekeeping turns (`purpose`) are not a person's words
    if (message.source === 'person' && !purpose && !this.replaying.has(id)) this.emit('person-message', id);
    return receipt;
  }

  /**
   * What the wake policy reads of a chat (docs/mesh-coordination.md), changing nothing: where its
   * process is, its mode, whether a respawn would find a slot, and the account its turn would run on
   * with that account's use. Null when the chat is not here.
   */
  wakeView(id: string): WakeChatView | null {
    const chat = this.chats.get(id);
    if (!chat) return null;
    const state: WakeChatState = this.leaving(chat) ? 'leaving' : !chat.alive ? 'no-process' : chat.status === 'idle' ? 'idle' : chat.status === 'starting' ? 'starting' : 'busy';
    const account = this.wakeAccount(chat);
    const limits = account ? this.accounts?.find(account)?.limits : undefined;
    return {
      state,
      permissionMode: chat.permissionMode,
      role: this.wakeRole(chat),
      anyCommand: shellOf({ permissionMode: chat.permissionMode, allowedTools: chat.opts.allowedTools }) === 'free',
      admission: state === 'no-process' ? this.roomForWorker() : { room: true },
      quota: { account, utilization: limits?.utilization ?? null, out: isOut(limits, Date.now()) },
    };
  }

  /**
   * Whether a person drives the chat (one they opened: `interactive` for waking) rather than a run Claudio
   * started by itself; null for a chat this device does not hold. What a message it sends says (M2)
   */
  drivenByPerson(id: string): boolean | null {
    const chat = this.chats.get(id);
    return chat ? this.wakeRole(chat) === 'interactive' : null;
  }

  /** What the chat is for waking: one a person opened, a graph's by its task, a flow stage, or another run Claudio started */
  private wakeRole(chat: LiveChat): WakeRole {
    const { opts } = chat;
    if (opts.claudioAssistant || opts.confine || opts.internal || chat.origin === 'internal') return 'other';
    if (opts.purpose === 'orchestration') {
      const { orchestrationId, orchestrationTaskId } = chat.meta;
      return orchestrationId && orchestrationTaskId ? (this.taskWakeRole?.(orchestrationId, orchestrationTaskId) ?? 'worker-finished') : 'other';
    }
    if (opts.purpose === 'flow') {
      const role = opts.meshRun?.role;
      return role && role.startsWith('flow-') && role in WAKE_ROLE_TABLE ? (role as WakeRole) : 'other';
    }
    return opts.purpose === 'person' || opts.purpose === undefined ? 'interactive' : 'other';
  }

  /**
   * The account a wake would run on: the live process's, or for a respawn the one {@link chooseAccount}
   * would take now, worked out without its side effects (no pending switch applied, no move consumed,
   * nothing announced).
   */
  private wakeAccount(chat: LiveChat): string | null {
    const store = this.accounts;
    if (!store) return null;
    if (chat.alive) return chat.account ?? DEFAULT_ID;
    if (chat.forcedAccount) return chat.forcedAccount;
    if (chat.pendingAccount) return chat.pendingAccount;
    if (chat.account !== null && this.onceOn.get(chat) === chat.account) return chat.account;
    const rule = this.ruleOf(chat, store);
    const choice = store.pick({ current: chat.account, pinned: chat.opts.account ?? null, ...rule, now: Date.now(), model: askedModel(chat) });
    return choice.account ?? this.stayOrAllowed(chat, store, rule.policy);
  }

  /**
   * Whether a worker's start would be admitted now, asked without taking a slot: no interactive hold
   * is set and no warm process is ended, whatever the answer.
   */
  private roomForWorker(): { room: boolean; reason?: string } {
    if (this.interactive.active()) return { room: false, reason: `${QUEUE_YIELD_PREFIX}: a chat a person asked for is waiting for a place` };
    if (this.evictionFor(this.defaults.maxConcurrentRuns) === null) return { room: false, reason: 'every run slot is taken' };
    const { refusal } = readSystemLoad(this.admission);
    return refusal ? { room: false, reason: refusal } : { room: true };
  }

  /**
   * The guard plan of the process about to start (D6). A plan the caller just handed over stands; any
   * other spawn derives it again from the settings of now, so a rule switched off since the chat
   * started is off for its next process too. The Claudio assistant and housekeeping are never
   * guarded, and a confined API chat keeps the `declared-tools` guard its policy armed.
   */
  private planGuards(chat: LiveChat): void {
    const given = this.guardsGiven.delete(chat);
    if (chat.opts.claudioAssistant || chat.origin === 'internal') {
      delete chat.opts.guards;
      return;
    }
    if (given || chat.opts.apiPolicy || !this.guardPlanner) return;
    const plan = this.guardPlanner({
      cwd: chat.cwd,
      plan: chat.opts.guards ?? null,
      person: chat.opts.purpose === 'person' || chat.opts.purpose === undefined,
      policy: chat.opts.toolConfig?.policy ?? null,
      confined: !!chat.opts.confine,
    });
    if (plan) chat.opts.guards = plan;
    else delete chat.opts.guards;
  }

  /**
   * The process will not read another message: stopped, its stdin closed while it finishes
   * background work, messages already held for its replacement, or exited with its pipes still open.
   */
  private leaving(chat: LiveChat): boolean {
    if (chat.alive) return chat.stopRequested || chat.proc?.stdin.writableEnded === true || chat.respawnQueued;
    return chat.proc !== null && !chat.procClosed;
  }

  /** The process has exited: one process takes every message that waited for it. */
  private drainQueue(chat: LiveChat): void {
    const reserved = chat.slotReserved;
    chat.slotReserved = false;
    const held = chat.held();
    const [next, ...rest] = held;
    if (!next) return;
    for (const message of held) chat.pending.delete(message.id);
    // Something that heard the chat end may have resumed it already: then that process gets them all
    if (chat.alive) {
      for (const message of held) this.writeUserMessage(chat, message, false);
      return;
    }
    try {
      // A slot reserved at send time was admitted then, memory included
      this.spawnProcess(chat, next, reserved ? [] : this.admit({}, chat.driver, classOfChat(chat.origin)), false);
    } catch (err) {
      chat.error = errorMessage(err);
      // The exit ended the chat while messages waited, and nothing will read them: the page is told
      // each one was lost, and anyone waiting for a result has to hear the chat ended
      for (const message of held) chat.lose(message, chat.error);
      chat.endedAt = null;
      this.finalize(chat, 'failed');
      return;
    }
    for (const message of rest) this.writeUserMessage(chat, message, false);
  }

  /** The files a confined API chat was given so far, the ones its next guard allows again */
  confinedFiles(id: string): string[] {
    return [...(this.chats.get(id)?.opts.apiAttachments ?? [])];
  }

  /** The files of these uploads, for a confined API chat's guard to allow; a bad id is refused as at a start */
  attachmentPaths(ids: string[] = []): string[] {
    return this.resolveAttachments(ids).map((a) => a.path);
  }

  /** Looks the uploads up before anything starts, so a bad id fails the request, not the turn. */
  private resolveAttachments(ids: string[] = []): Attachment[] {
    if (ids.length === 0) return [];
    if (!this.uploads) throw new ChatRefusal('attachments are not available');
    if (ids.length > MAX_ATTACHMENTS) throw new ChatRefusal(`at most ${MAX_ATTACHMENTS} files can be attached to one message`);
    const uploads = this.uploads;
    return ids.map((id) => {
      try {
        return uploads.get(String(id));
      } catch (err) {
        throw new ChatRefusal(errorMessage(err), 404);
      }
    });
  }

  stop(id: string): ChatRuntime {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    chat.stopRequested = true;
    // Stopping means none of them is wanted any more, and the page is told so for each
    for (const message of chat.held()) {
      chat.pending.delete(message.id);
      if (!chat.carrying) chat.lose(message, STOPPED);
    }
    const proc = chat.proc;
    if (!chat.alive) {
      // Nothing of this wrapper's: what is left is a process a previous one started on this chat
      for (const pid of this.strays().filter((s) => s.chatId === id).map((s) => s.pid)) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          // gone in between
        }
      }
    }
    if (chat.alive && proc) {
      // The CLI's own children (a build, Vitest, Chromium) are not its to keep: they go with it, descendants first
      const table = processTable();
      const root = table.find((p) => p.pid === proc.pid);
      // The tree's own signal reaches the root last; signalling it again here sent it SIGTERM twice
      if (root) terminateTree(root, table, STOP_GRACE_MS);
      else proc.kill('SIGTERM');
      // The process being stopped, not whatever `chat.proc` is by then: a chat resumed within these
      // seconds has a new process, and this used to kill it
      setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      }, STOP_GRACE_MS).unref();
    }
    return chat.summary();
  }

  /**
   * Ends the current turn and keeps the process: the CLI withdraws any prompt it was holding and
   * waits for the next message, unlike `stop`, which takes the process down.
   */
  async interrupt(id: string, messageId?: string): Promise<ChatRuntime> {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    if (!chat.alive || !chat.session) throw new Error('the chat has no live process to interrupt');
    if (messageId !== undefined) {
      // The read-back that says the agent took it may sit in the stdout pipe already: what has
      // arrived is read before deciding, or "Send now" would cut the turn answering the message
      await new Promise<void>((resolveTick) => setImmediate(resolveTick));
      if (chat.pending.get(messageId)?.state !== 'written') {
        throw new ChatRefusal('the agent has already read this message, or it is not waiting in this chat', 409);
      }
    }
    const session = chat.session;
    if (!chat.alive || !session) throw new Error('the chat has no live process to interrupt');
    // Its input is closed: nothing written now would be read, and the turn is already over
    if (chat.proc?.stdin.writableEnded) return chat.summary();
    // Sent whatever the status says: the agent answers it harmlessly between turns, and a turn on a
    // queued message can be under way before anything of it has been streamed. Only a turn that can
    // end is marked, the lead's: a background agent's lines make the chat busy with no result to come
    const turning = chat.turnOpen || chat.written().length > 0;
    if (turning) chat.interruptRequested = true;
    // The receipt speaks for the messages written before the interrupt; a later one is still on its way
    const asked = chat.writes;
    let receipt: InterruptReceipt;
    try {
      receipt = await session.interrupt();
    } catch (err) {
      chat.interruptRequested = false;
      throw err;
    }
    if (chat.session !== session) return chat.summary();
    this.settleQueue(chat, receipt, asked);
    // The receipt comes before the interrupted turn's result: with no turn under way by then, there
    // is no result to clear the mark, and the next turn's own result is not this interrupt's
    if (!chat.turnOpen) chat.interruptRequested = false;
    return chat.summary();
  }

  /**
   * What an interrupt's receipt says of the messages of ours the agent had not read back: one written
   * before the interrupt that its queue no longer holds was dropped on the way, and nothing will read
   * it. A message absorbed into the turn was read back before the receipt was written.
   */
  private settleQueue(chat: LiveChat, receipt: InterruptReceipt, asked: number): void {
    // Only an agent known to read back what it takes says anything by leaving a message out of its
    // queue: otherwise the message the interrupted turn runs on is out of the queue too, and its
    // turn's result is what settles it
    if (!receipt.stillQueued || chat.reportsDelivery !== true) return;
    const queued = new Set(receipt.stillQueued);
    const dropped = chat.written().filter((m) => m.order <= asked && !queued.has(m.id));
    for (const message of dropped) {
      chat.pending.delete(message.id);
      chat.lose(message, NOT_READ, 'not-read');
    }
    if (dropped.length === 0) return;
    this.persist(chat);
    // They were all that kept a chat busy between turns: it waits for the person now
    if (!chat.turnOpen && chat.written().length === 0 && chat.status === 'busy' && chat.opts.keepAlive !== false) {
      if (chat.settleTimer) clearTimeout(chat.settleTimer);
      chat.settleTimer = null;
      goIdle(chat);
    }
  }

  /**
   * Sends one call the running turn waits on (a foreground agent or command) to the background: the
   * call returns at once, the agent reads what waits at that tool boundary, and the work goes on
   * where it was ("Send to background and deliver", D4). Refused with `not-running` when the call is
   * no foreground call of the lead's turn, or the agent no longer has it.
   */
  async backgroundCall(id: string, toolUseId: string): Promise<ChatRuntime> {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    const session = chat.session;
    if (!chat.alive || !session || !chat.turnOpen || !chat.foreground.has(toolUseId)) {
      throw new DeliveryRefusal(`the call ${toolUseId} is not a foreground call the chat's turn is waiting on`, 'not-running');
    }
    if (!session.backgroundCall) throw new DeliveryRefusal("this chat's agent cannot send a call to the background", 'unsupported');
    if (!(await session.backgroundCall(toolUseId))) {
      throw new DeliveryRefusal(`the agent has no foreground call ${toolUseId} to send to the background: it may have returned already`, 'not-running');
    }
    return chat.summary();
  }

  /**
   * Withdraws a message the agent has not read yet: one held for a replacement process, or still
   * waiting for its guard, is dropped here; one in the agent's queue is taken back from it
   * (`cancel_async_message`), which the agent refuses once it has taken it (409 `taken`). The page
   * hears `undelivered` with `reason: 'cancelled'`.
   */
  async cancelMessage(id: string, messageId: string): Promise<ChatRuntime> {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    const message = chat.pending.get(messageId);
    if (!message) {
      if (chat.receipts.has(messageId)) throw new DeliveryRefusal('the agent has already taken this message', 'taken');
      throw new ChatRefusal('no message with this id waits in this chat', 404);
    }
    // Not written to any agent yet: it is Claudio's own to drop
    if (message.state === 'held' || chat.armingQueue.some((queued) => queued.message.id === messageId)) {
      chat.withdraw(message);
      this.persist(chat);
      return chat.summary();
    }
    const session = chat.session;
    if (!session?.cancelMessage) throw new DeliveryRefusal("this chat's agent cannot take a message back", 'unsupported');
    if (!(await session.cancelMessage(messageId))) throw new DeliveryRefusal('the agent has already taken this message', 'taken');
    const still = chat.pending.get(messageId);
    if (still) chat.withdraw(still);
    this.persist(chat);
    return chat.summary();
  }

  /**
   * Changes the permission mode or the model. A live process switches at once; one that has
   * exited gets them when the next message resumes it.
   */
  /**
   * Where the chat's permission prompts go from now on, its live process included: the CLI's
   * requests are routed when they arrive (`askPermission` reads the option then), so a turn sent by
   * a caller nobody watches can be made to deny them instead of waiting for a person.
   */
  setPermissionPrompts(id: string, prompts: 'host' | 'none'): ChatRuntime {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    if (chat.opts.permissionPrompts !== prompts) {
      chat.opts.permissionPrompts = prompts;
      this.persist(chat);
    }
    return chat.summary();
  }

  /**
   * Hands the chat's permission requests to a program instead of a person (`LiveChat.permissionHost`),
   * or back with null. Read when each request arrives, so it applies to the live process too.
   */
  setPermissionHost(id: string, permissionHost: PermissionHost | null): void {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    chat.permissionHost = permissionHost;
  }

  async updateSettings(id: string, update: ChatSettingsUpdate): Promise<ChatRuntime> {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    if (chat.opts.apiPolicy) throw new ChatRefusal('a confined API chat keeps the settings it was created with', 409);
    const { permissionMode, model } = update;
    if (permissionMode !== undefined) {
      // A process on its way out reads nothing more: its replacement starts with the setting
      if (chat.alive && !this.leaving(chat)) await chat.session?.setOption({ permissionMode });
      chat.setSettings({ permissionMode });
    }
    if (model !== undefined) {
      const next = model.trim();
      if (!next) throw new Error('model must not be empty');
      if (chat.alive && !this.leaving(chat)) await chat.session?.setOption({ model: next });
      chat.opts.model = next;
      chat.setSettings({ model: next });
    }
    this.persist(chat);
    return chat.summary();
  }

  /**
   * What a chat's last execution was started with that is not in its tools or request: a housekeeping
   * resume carries it so a confined chat stays confined. The schema is left out on purpose, a
   * compaction is not held to a structured result.
   */
  executionExtrasOf(id: string): ExecutionExtras {
    const opts = this.chats.get(id)?.opts;
    if (!opts) return {};
    return {
      ...(opts.agent ? { agent: opts.agent } : {}),
      ...(opts.agentsFile ? { agentsFile: opts.agentsFile } : {}),
      ...(opts.systemPromptSnapshot ? { systemPromptSnapshot: opts.systemPromptSnapshot } : {}),
      ...(opts.uploads === false ? { uploads: false as const } : {}),
      ...(opts.lessons ? { lessons: opts.lessons } : {}),
      ...(opts.confine ? { confine: opts.confine } : {}),
      // A compaction spends for what the chat is for, not as a person's turn
      ...(opts.purpose ? { purpose: opts.purpose } : {}),
    };
  }

  /**
   * The live process's own account of what fills its context window, raw. Null when Claudio has no
   * process on the chat or its driver cannot say; a CLI that refuses or does not answer rejects.
   */
  async contextUsage(id: string, detail?: ContextDetail): Promise<Record<string, unknown> | null> {
    const chat = this.chats.get(id);
    const session = chat?.alive ? chat.session : null;
    if (!session?.contextUsage) return null;
    return session.contextUsage(detail);
  }

  /** The MCP servers of the chat's live process, as it reports them now, and Claudio's own server for it. */
  /** `ask: false` answers without a control request, as a chat with no live process does: the caller judged the CLI too busy to answer now. */
  async mcpServers(id: string, opts: { ask?: boolean } = {}): Promise<ChatMcpServers> {
    const chat = this.chats.get(id);
    const session = chat?.alive && opts.ask !== false ? chat.session : null;
    if (!session?.mcpStatus) return { live: false, servers: [], ...(chat ? { claudio: this.claudioState(chat, []) } : {}) };
    const servers = await session.mcpStatus();
    return { live: true, servers, ...(chat ? { claudio: this.claudioState(chat, servers) } : {}) };
  }

  private claudioState(chat: LiveChat, servers: readonly LiveMcpServer[]): ChatClaudioMcp {
    return { on: chat.tools?.claudioMcp === true, unavailable: this.claudioUnavailable(chat, servers), error: this.claudioRefusals.get(chat.id) ?? null };
  }

  /**
   * Why Claudio's own server cannot be switched on in this chat, or null. A `claudio` the process
   * lists from the person's own settings, or one of the servers the chat chose by that name, is
   * theirs: it is reported, never replaced. Ours is the one with the scope `dynamic`.
   */
  private claudioUnavailable(chat: LiveChat, servers: readonly LiveMcpServer[]): ClaudioMcpUnavailable | null {
    if (chat.opts.claudioAssistant) return 'assistant';
    if (chat.provider !== LEGACY_PROVIDER || chat.opts.confine || chat.opts.internal || chat.origin === 'internal') return 'provider';
    if (servers.some((s) => s.name === CLAUDIO_MCP_SERVER && s.scope !== 'dynamic') || chat.opts.mcp?.servers.includes(CLAUDIO_MCP_SERVER)) return 'clash';
    return this.claudioEntryOrNull(chat, { chatId: chat.id, token: null }) ? null : 'no-api';
  }

  private claudioEntry(chat: LiveChat, claudio: boolean, identity: ClaudioMcpIdentity): Record<string, unknown> | null {
    if (!this.claudioServer) throw new Error("Claudio's MCP server is not available here");
    return this.claudioServer({ dir: chat.workingDir ?? chat.cwd, permissionMode: chat.permissionMode, claudio, coordination: this.coordinationOf(chat), ...identity });
  }

  /** The coordination toolsets a process of the chat gets at a launch, which switching Claudio's own tools leaves as they are */
  private coordinationOf(chat: LiveChat): ClaudioMcpToolset[] {
    const access = this.coordinationAccess(chat.id);
    return coordinationToolsets(access.mesh, access.own);
  }

  /** The server with all of Claudio's tools, or null when it cannot be built here */
  private claudioEntryOrNull(chat: LiveChat, identity: ClaudioMcpIdentity): Record<string, unknown> | null {
    try {
      return this.claudioEntry(chat, true, identity);
    } catch {
      return null;
    }
  }

  /**
   * Switches Claudio's own MCP server on or off in a live chat with the CLI's `mcp_set_servers`, and
   * stores the choice on the chat, so every later process starts with it in its `--mcp-config`.
   * Answers with the servers as they are after it; a server the CLI refused is in `claudio.error`.
   */
  async setClaudioMcp(id: string, enabled: boolean): Promise<ChatMcpServers> {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    if (chat.opts.apiPolicy) throw new ChatRefusal('a confined API chat has no way back into Claudio', 409);
    const proc = chat.alive ? chat.proc : null;
    const session = proc ? chat.session : null;
    if (!proc || !session?.mcpSetServers || !session.mcpStatus) throw new ChatRefusal("This chat has no live process: choose Claudio's server when you resume it.");
    const servers = await session.mcpStatus();
    const unavailable = this.claudioUnavailable(chat, servers);
    if (unavailable === 'assistant') throw new ChatRefusal("The Claudio assistant already has Claudio's server.");
    if (unavailable === 'provider') throw new ChatRefusal("Claudio's server is offered to Claude Code chats only.");
    if (unavailable === 'clash') throw new ChatRefusal("There is already a server named claudio: rename it to switch on Claudio's own.", 409);
    const identity = { chatId: chat.id, token: this.procTokens.get(proc) ?? null };
    let entry: Record<string, unknown> | null;
    try {
      entry = this.claudioEntry(chat, enabled, identity);
    } catch (err) {
      if (enabled) throw new ChatRefusal(errorMessage(err), 503);
      entry = null;
    }
    // The CLI leaves a server of `--mcp-config` alone until a set names it: replaced by a pushed one
    // first, the set after it removes it (checked against CLI 2.1.302)
    if (!entry && !this.claudioPushed.has(proc) && servers.some((s) => s.name === CLAUDIO_MCP_SERVER && s.scope === 'dynamic')) {
      const stand = this.claudioEntryOrNull(chat, identity);
      if (stand) await session.mcpSetServers({ [CLAUDIO_MCP_SERVER]: stand });
    }
    const result = await session.mcpSetServers(entry ? { [CLAUDIO_MCP_SERVER]: entry } : {});
    this.claudioPushed.add(proc);
    const refused = result.errors[CLAUDIO_MCP_SERVER];
    if (refused) this.claudioRefusals.set(chat.id, refused);
    else {
      this.claudioRefusals.delete(chat.id);
      this.storeClaudioMcp(chat, enabled);
      await this.allowClaudioReads(chat, session, enabled, entry ? this.coordinationOf(chat) : []);
    }
    return this.mcpServers(id);
  }

  /**
   * The reads of Claudio's server, allowed ahead of time in the live process as `--allowedTools`
   * allows them in its next ones: without them a read is denied in a chat whose prompts go nowhere or
   * under `dontAsk`. The process is given the rules in its flag layer (the CLI's
   * `apply_flag_settings`); switched off, the rules go with the server, but for those of the coordination
   * toolsets (`coordination`), which stay. A CLI that refuses the request
   * keeps the server, whose reads then ask as the chat's mode says, and the chat says so.
   */
  private async allowClaudioReads(chat: LiveChat, session: NonNullable<LiveChat['session']>, enabled: boolean, coordination: readonly ClaudioMcpToolset[]): Promise<void> {
    if (!session.applyFlagSettings) return;
    try {
      const allow = [...new Set([...(enabled ? CLAUDIO_MCP_READ_TOOLS : []), ...allowedToolsFor(coordination)])];
      await session.applyFlagSettings({ permissions: { allow } });
    } catch (err) {
      if (!enabled) return;
      const why = errorMessage(err);
      chat.push({ kind: 'notice', text: `Claudio's reads could not be allowed ahead of time in this process (${why}): they ask as the chat's mode says until its next process.` });
    }
  }

  /** The choice goes on the chat's tool record, which is what a resume, a fork and a respawn start from. */
  private storeClaudioMcp(chat: LiveChat, enabled: boolean): void {
    const { claudioMcp: _was, ...rest } = chat.tools ?? { preset: null, allowedTools: [], disallowedTools: [], mcp: chat.opts.mcp ?? null };
    chat.opts.toolConfig = enabled ? { ...rest, claudioMcp: true } : rest;
    this.persist(chat);
  }

  /**
   * Switches one MCP server of the live process on or off, and answers with the servers as they are
   * after it. The CLI keeps the choice for the chat's folder, so later chats there start with it too.
   */
  async toggleMcpServer(id: string, name: string, enabled: boolean): Promise<ChatMcpServers> {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    if (chat.opts.apiPolicy) throw new ChatRefusal('a confined API chat loads no MCP server', 409);
    const session = chat.alive ? chat.session : null;
    if (!session?.mcpToggle) throw new ChatRefusal('This chat has no live process: choose its servers when you resume it.');
    await session.mcpToggle(name, enabled);
    return this.mcpServers(id);
  }

  /**
   * Forgets a chat whose first process never started: it is not a chat of Claudio's yet. A spawn that
   * threw has ended its execution and written it (`spawnProcess`), and that row goes too, or the
   * failed start would come back as a chat at the next restart.
   */
  private discardUnstarted(id: string): void {
    this.chats.delete(id);
    this.dirty.delete(id);
    if (!this.saved.delete(id)) return;
    try {
      this.db.deleteChat(id);
    } catch {
      // the store closed: there is no restart to come back in
    }
  }

  remove(id: string): boolean {
    const chat = this.chats.get(id);
    if (!chat || chat.alive) return false;
    this.chats.delete(id);
    this.publisher.forget(id);
    this.bus?.emit({ type: 'run.removed', title: `${chat.name} removed`, runId: id });
    this.db.deleteChat(id);
    this.saved.delete(id);
    this.dirty.delete(id);
    removeChatExtrasConfigs(this.config.dataDir, (chatId) => chatId === id);
    return true;
  }

  /**
   * Stops every live chat, then resolves once their processes and everything they started are gone:
   * at once for what leaves on SIGTERM, and after `graceMs` for the rest, which then gets SIGKILL.
   * `stop` arms that escalation on an unref'd timer, which a server that exits right after never
   * reached: a child ignoring SIGTERM outlived the server. The stops themselves happen before this
   * returns, so a caller that does not wait still has every chat told to stop.
   */
  async stopAll(graceMs = STOP_GRACE_MS): Promise<void> {
    this.shuttingDown = true;
    // A parked process outlives the server: it is let go, not stopped, for the next one to adopt
    this.detachParked();
    // Its input stays open until its wrapper holds the FIFO too, or what was just written to it is lost
    const released = Promise.all(this.parkedReleases.splice(0));
    // Read before the stops, while each tree still hangs from its CLI: a child whose parent has
    // exited is adopted by init and could no longer be told from a stranger's
    const table = processTable();
    const trees: ProcessEntry[] = [];
    const closing: Array<Promise<unknown>> = [];
    for (const chat of [...this.chats.values()]) {
      if (!chat.alive || (chat.proc instanceof ParkedProcess && chat.proc.detached)) continue;
      const proc = chat.proc;
      const root = proc ? table.find((p) => p.pid === proc.pid) : undefined;
      if (root) trees.push(...descendantsOf(table, root.pid), root);
      if (proc && proc.exitCode === null && proc.signalCode === null) closing.push(once(proc, 'close').catch(() => undefined));
      // Only the person's "stop all work" ends a turn for good: any other shutdown is a restart, and
      // the turn it cuts is the next start's to continue (D7), as after a crash
      if (!this.stopParkedAtShutdown && chat.turnOpen) chat.cutByShutdown = true;
      this.stop(chat.id);
    }
    // The processes take a moment to exit; their credentials go now, with the wrapper
    this.chatTokens.revokeAll();
    this.agentMessages.dispose();
    await released;
    if (trees.length === 0 && closing.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(closing), new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)))]);
    clearTimeout(timer);
    // Only what is still the same process (pid and start time): a pid reused since is somebody else's
    const now = processTable();
    let killed = false;
    for (const victim of trees) {
      if (!now.some((p) => p.pid === victim.pid && p.started === victim.started)) continue;
      try {
        process.kill(victim.pid, 'SIGKILL');
        killed = true;
      } catch {
        // gone in between
      }
    }
    if (!killed) return;
    // A chat writes how it ended when its process closes. Resolving before a killed one closed let
    // that write land after the caller had closed the database, and the chat's end was lost
    await Promise.race([Promise.all(closing), new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)))]);
    clearTimeout(timer);
  }

  /** The parked processes let go whose input this server still holds open for their wrapper (`ParkedProcess.released`) */
  private readonly parkedReleases: Array<Promise<void>> = [];

  /**
   * A shutdown with parking on (layer 2): every parked process is let go and keeps running, its row
   * released for the next server to adopt, and its chat written as it stands, the execution open. From
   * here this server writes nothing to them, answers none of their prompts and sends them no signal.
   * Synchronous, so it comes before anything of the shutdown that would answer or stop them. Answers
   * the chats let go.
   */
  detachParked(): string[] {
    if (!this.config.parked || this.stopParkedAtShutdown) return [];
    const left = new Set(this.parked.detach());
    for (const parked of left) this.parkedReleases.push(parked.released);
    const chats = [...this.chats.values()].filter((chat) => chat.proc instanceof ParkedProcess && left.has(chat.proc));
    // Its timers would end its input, stop it or fail it, and write that down: the chat is the next server's now
    for (const chat of chats) this.clearProcessTimers(chat);
    this.persist(...chats);
    return chats.map((chat) => chat.id);
  }

  /**
   * The next shutdown stops every chat, parked ones included, and leaves nothing for a next server to
   * adopt. What the desktop's "Stop all work and quit" asks for; a no-op with parking off.
   */
  stopWorkAtShutdown(): void {
    this.stopParkedAtShutdown = true;
  }

  /** Resolves with the first `result` after the call, or when the process exits. */
  /** The result of a chat that is already over, or null while it can still produce one. */
  private static settled(chat: LiveChat): RunResult | null {
    if (chat.lastResult) return chat.lastResult;
    if (!['completed', 'failed', 'stopped'].includes(chat.status)) return null;
    return ChatManager.ended(chat, chat.status);
  }

  /** What a chat whose process ended without a result stands for. */
  private static ended(chat: LiveChat, status: string): RunResult {
    return {
      isError: true,
      result: chat.error ?? `The process ended (${status}) without a result`,
      structuredOutput: undefined,
      costUsd: chat.costUsd,
      ...(chat.stopRequested ? { cause: 'stopped' as const } : chat.rateLimited ? { cause: 'rate-limit' as const } : {}),
    };
  }

  /** Resolves once the chat has no process and has read its output to the end: at once when it has none, or when the one it has closes. */
  async exited(id: string): Promise<void> {
    const chat = this.chats.get(id);
    if (chat?.alive && chat.proc) await once(chat.proc, 'close');
  }

  /**
   * Resolves with the next result the chat produces, ignoring one it already has: what a turn sent
   * to a chat that has answered before needs, where {@link waitForResult} would return the old one.
   * Call it before sending the turn, so nothing is missed in between. `signal` lets a caller that
   * stopped waiting (a race it lost) take its listener off the chat at once rather than leave it
   * until a result comes, which may be never: the promise then rejects with the signal's reason.
   * `skipAgentTurns`: a turn another agent's message opened (`startedBy: 'agent'`), and the end of the
   * process that ran it, are not the result waited for; the wait goes on to the next one. What waits
   * for a task's or a step's own turn asks for it (H1 of the 2026-12-27 review): a wake that got in
   * between two of its turns would otherwise hand it another agent's words as its work.
   */
  nextResult(id: string, signal?: AbortSignal, opts: { skipAgentTurns?: boolean } = {}): Promise<RunResult> {
    const chat = this.chats.get(id);
    if (!chat) return Promise.reject(new ChatNotFoundError());
    if (signal?.aborted) return Promise.reject(signal.reason);
    let before = chat.lastResult;
    // The last result skipped was an agent's turn: the end of its process is that turn's, not the chat's
    let afterAgentTurn = false;
    return new Promise((resolvePromise, rejectPromise) => {
      const skipped = (): boolean => {
        if (!opts.skipAgentTurns || !chat.lastResult || chat.lastResult === before || chat.lastResult.startedBy !== 'agent') return false;
        before = chat.lastResult;
        afterAgentTurn = true;
        return true;
      };
      const onEvent = (event: RunEvent) => {
        if (event.kind === 'result' && chat.lastResult && chat.lastResult !== before) {
          if (skipped()) return;
          afterAgentTurn = false;
          finish(chat.lastResult);
        }
        // A process stopped for a limit replay (`carrying`) is replaced at once: its end is not the
        // chat's, and the replayed turn's result is the next one (the flake of 2026-10: a worker whose
        // limited process was still exiting ended its task with the replay's stop)
        else if (event.kind === 'status' && ['completed', 'failed', 'stopped'].includes(event.status ?? '') && !chat.respawnQueued && !chat.carrying) {
          if (skipped()) return;
          if (afterAgentTurn && chat.lastResult === before) {
            afterAgentTurn = false;
            return;
          }
          finish(
            chat.lastResult && chat.lastResult !== before ? chat.lastResult : ChatManager.ended(chat, event.status ?? 'ended'),
          );
        }
      };
      const onAbort = (): void => {
        chat.emitter.off('event', onEvent);
        rejectPromise(signal?.reason);
      };
      const finish = (result: RunResult) => {
        chat.emitter.off('event', onEvent);
        signal?.removeEventListener('abort', onAbort);
        resolvePromise(result);
      };
      chat.emitter.on('event', onEvent);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  waitForResult(id: string, opts: { skipAgentTurns?: boolean } = {}): Promise<RunResult> {
    const chat = this.chats.get(id);
    if (!chat) return Promise.reject(new ChatNotFoundError());
    // A chat that has already ended emits nothing further, so subscribing alone would wait for an
    // event that never comes. Anything awaiting it — the planner holds an HTTP request open —
    // would hang until the process dies.
    const ended = ChatManager.settled(chat);
    if (ended) return Promise.resolve(ended);
    const before = chat.lastResult;
    return new Promise((resolvePromise) => {
      const onEvent = (event: RunEvent) => {
        // Another agent's turn, and the end of its process, are not the one waited for (see `nextResult`)
        if (opts.skipAgentTurns && chat.lastResult !== before && chat.lastResult?.startedBy === 'agent' && (event.kind === 'result' || event.kind === 'status')) return;
        if (event.kind === 'result' && chat.lastResult) finish(chat.lastResult);
        else if (event.kind === 'status' && ['completed', 'failed', 'stopped'].includes(event.status ?? '')) {
          finish(chat.lastResult ?? ChatManager.ended(chat, event.status ?? 'ended'));
        }
      };
      const finish = (result: RunResult) => {
        chat.emitter.off('event', onEvent);
        resolvePromise(result);
      };
      chat.emitter.on('event', onEvent);
    });
  }

  /**
   * A Claudio assistant chat gets its tools, mode, prompt and confinement set again before every
   * process, over what the request or an earlier execution put in its options: nothing a request can
   * say widens it, and a restart, a resume or a fork cannot lose it.
   */
  private confineAssistant(chat: LiveChat): void {
    const marker = chat.opts.claudioAssistant;
    if (!marker) return;
    if (!this.assistantLaunch) throw new ChatRefusal('the Claudio assistant is not available here');
    if (chat.provider !== LEGACY_PROVIDER) throw new ChatRefusal('the Claudio assistant runs on Claude Code only');
    const { opts } = chat;
    const launch = this.assistantLaunch(marker);
    for (const key of ['agent', 'agentsFile', 'toolPreset', 'worktree', 'jsonSchema', 'maxBudgetUsd', 'systemPromptSnapshot', 'internal', 'api'] as const) delete opts[key];
    Object.assign(opts, launch);
    chat.setSettings({ permissionMode: launch.permissionMode });
  }

  /**
   * Confines a process of a confined API chat (docs/plans/headless-image.md, D14) from its stored
   * policy alone, over whatever a request or an earlier execution put in its options: only the
   * declared tools, no settings file, no MCP server but the ones core adds (the `/v1` client-tool
   * stub), `dontAsk`, no way back into Claudio, and never without its `declared-tools` guard.
   */
  private confineApiChat(chat: LiveChat): void {
    const policy = chat.opts.apiPolicy;
    if (!policy) return;
    const { opts } = chat;
    // A restart loses the guard's files and the schema: whoever continues the chat arms them again
    if (!opts.guards) throw new ChatRefusal('a confined API chat runs only under its declared-tools guard: continue it through its resume', 409);
    if (policy.schema && opts.jsonSchema === undefined) throw new ChatRefusal('this chat answers a JSON schema: continue it with the schema it was created with', 409);
    for (const key of ['agent', 'agentsFile', 'worktree', 'mcp', 'toolPreset', 'claudioAssistant', 'internal'] as const) delete opts[key];
    if (!policy.schema) delete opts.jsonSchema;
    if (opts.toolConfig) opts.toolConfig = { ...opts.toolConfig, mcp: null, claudioMcp: false };
    opts.api = false;
    opts.uploads = false;
    // The `/v1` client-tool stub is the one server such a chat may load; nothing else core adds stays
    const stub = opts.extraMcpServers?.[CLIENT_TOOLS_SERVER];
    if (stub) opts.extraMcpServers = { [CLIENT_TOOLS_SERVER]: stub };
    else delete opts.extraMcpServers;
    // A client's tool calls are held at the CLI's permission request (`ClientToolSession`), which
    // `dontAsk` never makes. With the stub, the CLI's default mode asks the session, which denies
    // every request but a client call: what is not declared is still refused without a person
    opts.permissionPrompts = stub ? 'host' : 'none';
    opts.allowedTools = [...policy.allowedTools];
    opts.maxBudgetUsd = policy.maxBudgetUsd;
    if (policy.maxTurns === null) delete opts.maxTurns;
    else opts.maxTurns = policy.maxTurns;
    opts.confine = confinementOf(policy, opts.apiAttachments ?? []);
    chat.setSettings({ permissionMode: stub ? CLIENT_TOOLS_PERMISSION_MODE : CONFINED_PERMISSION_MODE });
  }

  /**
   * The chat's own `appendSystemPrompt` and, per spawn, the Lessons section after it. The section is
   * read now so a lesson approved since the last process reaches this one, and it is never written
   * to `chat.opts`, which is what a resume or a fork carries on. Housekeeping, confined and assistant
   * chats get none, and neither does a run whose handoff already holds it.
   */
  private appendedPrompt(chat: LiveChat): { appendSystemPrompt?: string } {
    const { opts } = chat;
    const own = opts.appendSystemPrompt ?? '';
    const skip = opts.internal || opts.confine || opts.claudioAssistant || opts.lessons === 'handoff' || chat.origin === 'internal';
    const projectId = skip ? null : (this.projectOf?.(chat.workingDir ?? chat.cwd) ?? null);
    const section = skip ? '' : (this.lessonsFor?.(projectId, chat.origin === 'orchestration') ?? '');
    if (!section) return own ? { appendSystemPrompt: own } : {};
    const joined = own ? `${own}\n\n${section}` : section;
    // One argument of `claude`: past this the person's text is kept whole and the section is dropped
    if (Buffer.byteLength(joined) > LESSONS_ARG_MAX_BYTES) {
      chat.push({ kind: 'notice', text: 'The lessons were left out of this process: the instructions already appended to this chat leave no room for them.' });
      return own ? { appendSystemPrompt: own } : {};
    }
    return { appendSystemPrompt: joined };
  }

  /**
   * Claudio's own server for this process, or null: all of its tools when the person switched it on
   * for the chat, and the coordination of a shared project for a worker or a flow run that gets it
   * (`meshToolsOf`). The assistant has its own launch, and housekeeping and confined chats get none.
   */
  private claudioMcpOf(chat: LiveChat): ChatMcpLaunch | null {
    const { opts } = chat;
    if (!this.chatMcpLaunch || ChatManager.noCoordination(chat)) return null;
    const claudioMcp = opts.toolConfig?.claudioMcp === true;
    try {
      const access = this.meshToolsOf?.(ChatManager.meshView(chat)) ?? { mesh: 'none', own: 'none' };
      return this.chatMcpLaunch({
        dir: chat.workingDir ?? chat.cwd,
        permissionMode: chat.permissionMode,
        mcpConfig: opts.mcp?.config ?? null,
        claudioMcp,
        coordination: coordinationToolsets(access.mesh, access.own),
      });
    } catch (err) {
      // The chat runs without them rather than not at all
      const why = errorMessage(err);
      chat.push({ kind: 'notice', text: `This process starts without Claudio's MCP server: ${why}` });
      return null;
    }
  }

  /** The chats that never get Claudio's server, so no coordination: the assistant, housekeeping, confined and internal chats */
  private static noCoordination(chat: LiveChat): boolean {
    const { opts } = chat;
    return !!(opts.claudioAssistant || opts.confine || opts.apiPolicy || opts.internal || chat.origin === 'internal' || chat.provider !== LEGACY_PROVIDER);
  }

  private static meshView(chat: LiveChat): MeshChatView {
    const { opts } = chat;
    return {
      cwd: chat.cwd,
      purpose: opts.purpose ?? null,
      orchestrationId: chat.meta.orchestrationId ?? null,
      orchestrationTaskId: chat.meta.orchestrationTaskId ?? null,
      provider: chat.provider ?? LEGACY_PROVIDER,
      meshRun: opts.meshRun ?? null,
      claudioMcp: opts.toolConfig?.claudioMcp === true,
    };
  }

  /**
   * What the chat may do in the coordination, read now from the same table its process's tools come
   * from (`meshToolsOf`): what the routes a chat's own token reaches hold it to (M1 of the 2026-12-27
   * review), so a person's no, or the table's `none`, holds against a direct call too. `none` for a chat
   * this device does not hold.
   */
  coordinationAccess(id: string): CoordinationAccess {
    const chat = this.chats.get(id);
    if (!chat || ChatManager.noCoordination(chat) || !this.meshToolsOf) return { mesh: 'none', own: 'none' };
    try {
      return this.meshToolsOf(ChatManager.meshView(chat));
    } catch {
      return { mesh: 'none', own: 'none' };
    }
  }

  /**
   * The `--mcp-config` of a process: the servers the chat chose (or Claudio's server joined to them),
   * plus the servers core's callers add (`extraMcpServers`) in one file, since the CLI is given one.
   * Added servers keep the chat's choice as it was: a chat that chose none still loads the servers
   * the CLI finds on its own, so the file only adds to them.
   */
  private mcpLaunch(chat: LiveChat, claudio: ChatMcpLaunch | null): Pick<SessionLaunch, 'mcpConfig' | 'mcpConfigAdds' | 'strictMcpConfig'> {
    if (chat.opts.apiPolicy) {
      // Only what core adds, and nothing the CLI would find on its own: a repository's `.mcp.json` included
      const added = chat.opts.extraMcpServers;
      return added && Object.keys(added).length ? { mcpConfig: writeChatExtrasConfigSync(this.config.dataDir, chat.id, added) } : { strictMcpConfig: true };
    }
    const base = claudio ? claudio.mcpConfig : (chat.opts.mcp?.config ?? null);
    const adds = claudio ? claudio.adds : base === null;
    const extra = chat.opts.extraMcpServers;
    if (!extra || Object.keys(extra).length === 0) return base ? { mcpConfig: base, ...(adds ? { mcpConfigAdds: true } : {}) } : {};
    const servers = base ? this.baseServers(chat, base, claudio !== null) : {};
    return { mcpConfig: writeChatExtrasConfigSync(this.config.dataDir, chat.id, { ...servers, ...extra }), ...(adds ? { mcpConfigAdds: true } : {}) };
  }

  /**
   * The servers of the chat's config file, to join the added ones to. A file that is gone or not a
   * config (edited by hand, a disk cleaned up) is no reason to refuse the spawn: the process starts
   * with the added servers only, and the chat says why. `claudios` is Claudio's own file (its server
   * joined to the chat's choice, `chatMcpLaunch`), which nobody picked and nobody can pick again.
   */
  private baseServers(chat: LiveChat, base: string, claudios: boolean): Record<string, Record<string, unknown>> {
    let text: string;
    try {
      text = readFileSync(base, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return this.baseUnread(chat, base, claudios, code === 'ENOENT' ? 'the file is gone' : `it cannot be read: ${code ?? (errorMessage(err))}`);
    }
    let listed: unknown;
    try {
      listed = (JSON.parse(text) as { mcpServers?: unknown } | null)?.mcpServers;
    } catch {
      return this.baseUnread(chat, base, claudios, 'it is not valid JSON');
    }
    if (listed && typeof listed === 'object' && !Array.isArray(listed)) return { ...(listed as Record<string, Record<string, unknown>>) };
    return this.baseUnread(chat, base, claudios, 'it lists no `mcpServers`');
  }

  /**
   * Says once per chat and problem that its servers are missing: an API chat respawns its process
   * on many turns, and the same notice on each would bury the conversation.
   */
  private baseUnread(chat: LiveChat, base: string, claudios: boolean, why: string): Record<string, Record<string, unknown>> {
    const key = `${base}\n${why}`;
    const told = this.mcpConfigNoticed.get(chat) ?? new Set<string>();
    this.mcpConfigNoticed.set(chat, told);
    if (told.has(key)) return {};
    told.add(key);
    const chose = chat.opts.mcp?.config != null;
    const text = claudios
      ? `Claudio's MCP config for this chat could not be read (${why}): this process starts without Claudio's server${chose ? ' and the servers the chat chose' : ''}. The next process writes it again.`
      : `The chat's MCP server config could not be read (${why}): this process starts without the servers it chose. Pick them again to restore them.`;
    chat.push({ kind: 'notice', text, data: { mcpConfig: base } });
    return {};
  }

  /** What a process of the chat is started from: the driver turns it into a command line. */
  private launchSpec(chat: LiveChat, account: AccountRef | null): SessionLaunch {
    const { opts } = chat;
    const claudio = this.claudioMcpOf(chat);
    return {
      ...(account ? { account } : {}),
      id: chat.id,
      nativeId: chat.nativeId,
      created: chat.created,
      forkFrom: chat.forkFrom,
      name: chat.name,
      cwd: chat.cwd,
      permissionMode: chat.permissionMode,
      ...(opts.model ? { model: opts.model } : {}),
      ...(chat.effort ? { effort: chat.effort } : {}),
      ...this.appendedPrompt(chat),
      ...(opts.allowedTools || claudio ? { allowedTools: [...(opts.allowedTools ?? []), ...(claudio?.allowedTools ?? [])] } : {}),
      ...(opts.disallowedTools ? { disallowedTools: opts.disallowedTools } : {}),
      ...this.mcpLaunch(chat, claudio),
      // From the policy its `/v1` request declared, on every process of the chat, a resume's too
      ...(!opts.confine && opts.apiAsked?.builtinTools ? { builtinTools: [...opts.apiAsked.builtinTools] } : {}),
      ...(opts.confine ? { confine: opts.confine } : {}),
      // Attached files live outside every project: a session that may read them is told where they are
      ...(this.uploads && opts.uploads !== false ? { uploadsDir: this.uploads.dir } : {}),
      ...(opts.worktree ? { worktree: opts.worktree } : {}),
      ...(typeof opts.maxBudgetUsd === 'number' ? { maxBudgetUsd: opts.maxBudgetUsd } : {}),
      ...(opts.maxTurns ? { maxTurns: opts.maxTurns } : {}),
      ...(opts.fallbackModel ? { fallbackModel: opts.fallbackModel } : {}),
      ...(opts.thinking ? { thinking: opts.thinking } : {}),
      ...(opts.maxThinkingTokens ? { maxThinkingTokens: opts.maxThinkingTokens } : {}),
      ...(opts.thinkingDisplay ? { thinkingDisplay: opts.thinkingDisplay } : {}),
      ...(opts.resumeSessionAt ? { resumeSessionAt: opts.resumeSessionAt } : {}),
      // Prompts go to a host only when something is listening: a chat waiting on an answer that never
      // comes is worse than one told plainly that it was denied
      permissionPrompts: opts.permissionPrompts === 'host' && this.permissions ? 'host' : 'none',
      ...(opts.jsonSchema !== undefined ? { jsonSchema: opts.jsonSchema } : {}),
      ...(opts.systemPromptSnapshot ? { systemPromptSnapshot: opts.systemPromptSnapshot } : {}),
      ...(opts.internal ? { internal: true } : {}),
      ...(opts.agent ? { agent: opts.agent } : {}),
      ...(opts.agentsFile ? { agentsFile: opts.agentsFile } : {}),
      ...(opts.guards ? { guard: { settingsPath: opts.guards.settingsPath } } : {}),
      ...(this.loadsBridge(chat) ? { pluginDirs: [writeBridgeMod(this.config.dataDir)] } : {}),
      ...(opts.keepAlive === false ? { oneTurn: true } : {}),
      ...(opts.purpose === 'schedule' ? { hostScheduledRun: true } : {}),
      policy: opts.toolConfig?.policy ?? null,
    };
  }

  /**
   * Whether a process gets the `claudio-bridge` mod: every run handed a chat token, since the mod
   * polls with it (D1 of docs/plans/agent-messages.md). Never the assistant or a confined API chat,
   * which run `--restricted` and hold no token, nor a run with `api: false`.
   */
  private loadsBridge(chat: LiveChat): boolean {
    const { opts } = chat;
    return this.subagentBridge && this.apiUrl !== null && opts.api !== false && !opts.claudioAssistant && !opts.confine && !opts.apiPolicy;
  }

  /**
   * The account the chat's next process runs on, chosen at every launch: the one the rotation moved
   * the chat to, else what `choose` makes of the accounts and their readings (a pinned chat keeps
   * its account while it can run). When nobody can take the work the chat stays where it is and the
   * limit path waits. Announced when it differs from the last process's.
   */
  private chooseAccount(chat: LiveChat): AccountRef | null {
    const store = this.accounts;
    if (!store) return null;
    // A switch still waiting for the turn to end applies now: no process is left to wait for
    if (chat.pendingAccount) this.applyPendingNow(chat, chat.pendingAccount);
    const moved = chat.forcedAccount;
    const movedFor = chat.forcedReason;
    chat.forcedAccount = null;
    chat.forcedReason = 'limit';
    const at = Date.now();
    let to: string;
    let reason: AccountSwitchReason | null = null;
    // A person's choice explains itself; a move the rotation made carries the choice it asked for
    let why: AccountChoiceWhy | null = null;
    if (moved) {
      to = moved;
      reason = movedFor;
      if (movedFor !== 'person' && chat.nextChoice?.account === moved) why = chat.nextChoice.why;
    } else {
      const rule = this.ruleOf(chat, store);
      if (chat.account !== null && this.onceOn.get(chat) === chat.account) {
        // A person's one turn outside the rule runs where they put it, even on a respawn within it
        to = chat.account;
      } else {
        const choice = store.pick({ current: chat.account, pinned: chat.opts.account ?? null, ...rule, now: at, model: askedModel(chat) });
        to = choice.account ?? this.stayOrAllowed(chat, store, rule.policy);
        reason = ruleReason(choice, chat.account);
        if (choice.account) why = choice.why;
      }
    }
    chat.nextChoice = null;
    chat.accountWhy = why;
    let ref: AccountRef;
    try {
      ref = store.ref(to);
    } catch {
      // The account was removed since the chat last ran: the CLI's own login is always there
      ref = store.ref(DEFAULT_ID);
    }
    const from = chat.account;
    if (from && from !== ref.id) {
      this.bus?.emit({ type: 'account.switched', title: `New work moves from ${from} to ${ref.id}`, from, to: ref.id, reason: reason ?? 'threshold' });
    }
    return ref;
  }

  /**
   * What the chat's account reports, kept on that account and no other: a stream reading is stored
   * as it is, and every change of a window lands in `usage_history`. A turn that died on the limit
   * writes nothing into the account's reading, since the CLI said neither how much was used nor until
   * when; the chat only remembers the account, so that its next move does not go back to it. A
   * rejected event with no reset leaves the account out for `cooldownSeconds` on its reading.
   */
  private observeAccount(chat: LiveChat, event: DriverEvent): void {
    if (event.kind === 'rate-limit' && event.info.status === 'rejected' && event.info.resetsAt) this.refusedUntil.set(chat, { until: new Date(event.info.resetsAt * 1000).toISOString(), account: chat.account });
    const store = this.accounts;
    const id = chat.account;
    if (!store || !id) return;
    // One stamp for the failure and the reading it brings: the reading says the account was out then
    const at = Date.now();
    if (event.kind !== 'rate-limit' || event.info.status === 'rejected') {
      // The reset this very event gave, when it gave one: what the failure is compared with later
      const given = event.kind === 'rate-limit' && event.info.resetsAt ? event.info.resetsAt * 1000 : null;
      chat.limitedAccounts.set(id, { at, until: given });
    }
    if (event.kind !== 'rate-limit') return;
    const { info } = event;
    const reading = readingFromEvent(
      {
        status: info.status,
        rateLimitType: info.rateLimitType,
        resetsAt: info.resetsAt,
        utilization: info.utilization,
        unifiedWindows: info.windows,
        ...(info.isUsingOverage !== undefined ? { isUsingOverage: info.isUsingOverage } : {}),
        ...(info.overageStatus !== undefined ? { overageStatus: info.overageStatus } : {}),
        ...(info.overageDisabledReason !== undefined ? { overageDisabledReason: info.overageDisabledReason } : {}),
        ...(info.overageEnabled !== undefined ? { overageEnabled: info.overageEnabled } : {}),
        ...(info.errorCode !== undefined ? { errorCode: info.errorCode } : {}),
      },
      at,
      { cooldownMs: store.settings().cooldownSeconds * 1000 },
    );
    // The stream's overage fields say the turn may be on credits now: a hint, which only stops or marks
    // a turn, never makes the account's state (docs/decisions/credits-in-the-stream.md). Looked at now,
    // not once the reading is stored: a short turn's result can come before that
    if (overageHint(info)) this.checkCredits(chat, true);
    if (!reading) return;
    void this.noteAccountReading(id, reading).catch(() => undefined);
  }

  /** Stores a reading and appends the windows that moved to `usage_history`; also what Core's idle-cache pass calls. */
  async noteAccountReading(id: string, reading: Reading): Promise<void> {
    const store = this.accounts;
    if (!store) return;
    if (!(await store.observe(id, reading))) return;
    // A reading can turn the account to `overage` under a turn that runs there
    this.recheckCredits(id);
    // Removed since the reading was taken, or the credential-less default: nothing to draw a line for
    const limit = store.find(id)?.limits;
    if (!limit) return;
    this.maybeProbeCredits(id, limit);
    const points: UsageHistoryPoint[] = [];
    for (const window of HISTORY_WINDOWS) {
      const w = limit.windows[window];
      if (!w) continue;
      const pct = Math.round(w.utilization * 1000) / 10;
      if (this.db.latestUsagePoint(id, window)?.pct === pct) continue;
      points.push({ account: id, window, at: limit.observedAt, pct });
    }
    this.db.appendUsagePoints(points);
  }

  /**
   * A turn died on the account's sign-in: the account is marked, so that no choice lands on it until
   * it signs in again. A turn that went through on a marked account clears the mark. The mark is
   * stored before the turn's end is announced, which is when the rotation chooses. A turn that
   * went through on an account never confirmed (an OAuth token from the environment has no free
   * check) confirms it: the CLI refuses an invalid token before generating anything.
   *
   * A turn that went through also ends the replay count: the next limit is a new one, with a replay
   * of its own. Before 2026-10-29 the count was reset only on a resume, so after one wait-replay a
   * chat never rotated again (regression audit §2.2).
   *
   * The account may be gone (a person removed it, the store's lookup is nullable): the turn's result
   * is folded all the same. On 2026-10-25 a throw here went up the stream handler and took the
   * server down.
   */
  private observeSignIn(chat: LiveChat, authFailed: boolean): void {
    if (!authFailed) {
      chat.limitReplays = 0;
      this.refusedUntil.delete(chat);
    }
    const store = this.accounts;
    const id = chat.account;
    if (!store || !id) return;
    const account = authFailed ? null : store.find(id);
    if (!authFailed && !account) return;
    const done = authFailed ? store.markAuthFailed(id) : account?.authFailedAt || account?.checkedAt === null ? store.confirm(id) : null;
    void done?.catch(() => undefined);
  }

  /** Whether the chat's last turn died on the account's sign-in rather than its limit. */
  signInFailed(id: string): boolean {
    return this.chats.get(id)?.authFailed === true;
  }

  /**
   * What `choose` makes of the accounts for a chat that just hit its limit: the account to move it
   * to, or when none is left the earliest reset. Null for a chat that runs on none. Every account
   * the turn already died on is passed over, so a chain of moves ends by itself.
   */
  /**
   * What the project's rule adds to a choice for the chat: its policy, its project (the key the
   * reserves compare with) and the reserves of the other projects' work in progress.
   */
  private ruleOf(chat: LiveChat, store: ChatAccounts): RuleOptions {
    return this.ruleFor(this.projectOfDir(chat.workingDir ?? chat.cwd), store);
  }

  private ruleFor(projectId: string | null, store: ChatAccounts): RuleOptions {
    const reserved = this.activity.reserves(store.policies());
    return { policy: store.policyFor(projectId), project: projectId ?? NO_PROJECT, ...(reserved.length ? { reserved } : {}) };
  }

  /**
   * Where a chat runs when no account has room: where it is, as before rules, unless its rule does
   * not allow that account, which no lack of room makes allowed (§7.2: never silently cross a rule).
   * The turn then meets the allowed account's limit, and the limit path waits or asks.
   */
  private stayOrAllowed(chat: LiveChat, store: ChatAccounts, policy: RuleOptions['policy']): string {
    const current = chat.account ?? DEFAULT_ID;
    if (allowsAccount(policy ?? null, current)) return current;
    return this.allowedFallback(store, policy) ?? current;
  }

  /** The rule's preferred account, else the first of its order that can sign in, else the first of its order. */
  private allowedFallback(store: ChatAccounts, policy: RuleOptions['policy']): string | null {
    const order = policy?.order;
    if (!order?.length) return null;
    const ranked = [...(policy?.preferred && order.includes(policy.preferred) ? [policy.preferred] : []), ...order];
    return ranked.find((id) => {
      const a = store.find(id);
      return !!a && a.enabled && a.signedIn;
    }) ?? order[0] ?? null;
  }

  /**
   * D9: a chat whose account its project's rule does not allow (the rule was set or changed under
   * it) is given a pending switch to an account the rule allows, which the end of its turn applies,
   * recorded with reason `rule`. Never interrupts a turn, and leaves a turn held at its limit to the rotation.
   */
  private settleRule(chat: LiveChat): void {
    const store = this.accounts;
    if (!store || !chat.account || chat.rateLimited) return;
    const rule = this.ruleOf(chat, store);
    if (allowsAccount(rule.policy ?? null, chat.account)) return;
    if (chat.pendingAccount && allowsAccount(rule.policy ?? null, chat.pendingAccount)) return;
    const choice = store.pick({ current: chat.account, pinned: chat.opts.account ?? null, ...rule, model: askedModel(chat) });
    const to = choice.account && choice.account !== chat.account ? choice.account : this.allowedFallback(store, rule.policy);
    if (!to || to === chat.account) return;
    chat.pendingAccount = to;
    this.ruleMoves.add(chat);
    this.persist(chat);
  }

  /** At the end of a turn: a turn run once outside the rule is over, and the rule is applied again. */
  private settleRuleAfterTurn(id: string): void {
    const chat = this.chats.get(id);
    if (!chat) return;
    const once = this.onceOn.get(chat);
    if (once !== undefined) {
      // The turn that ended ran before the move: the one turn on the other account is still to come
      if (once !== chat.account) return;
      this.onceOn.delete(chat);
    }
    this.settleRule(chat);
  }

  /**
   * Applies the project rules to the chats with a live process, after the rules changed (D9): an
   * idle chat moves now, between turns; a working one when its turn ends. Called on every change of
   * the accounts' state, so it compares the rules with the last ones it saw before doing anything.
   */
  enforceRules(): void {
    const store = this.accounts;
    if (!store) return;
    const seen = JSON.stringify(store.policies().map((p) => [p.projects, p.looseChats === true, p.order ?? null]));
    if (seen === this.rulesSeen) return;
    this.rulesSeen = seen;
    for (const chat of [...this.chats.values()]) {
      if (!chat.alive || this.onceOn.has(chat)) continue;
      this.settleRule(chat);
      if (this.ruleMoves.has(chat) && chat.status !== 'busy' && chat.status !== 'starting') void this.applyPendingAccount(chat.id).catch(() => undefined);
    }
  }

  /**
   * Why automated work in `dir` should not start now: no account its project's rule allows has room
   * (§7.2), with the earliest reset among them. Null when one has room, when no rule narrows the
   * accounts, or when the rule kept the work off no account (then the lack of room is not the rule's).
   */
  noRoomUnderRule(dir: string, model: string | null = null): string | null {
    const store = this.accounts;
    if (!store) return null;
    const rule = this.ruleFor(this.projectOfDir(dir), store);
    if (!rule.policy?.order) return null;
    const choice = store.pick({ current: null, ...rule, ...(model ? { model } : {}) });
    return choice.account ? null : noRoomWords(choice);
  }

  chooseNext(id: string): Choice | null {
    const chat = this.chats.get(id);
    const store = this.accounts;
    if (!chat || !store || !chat.account) return null;
    const choice = store.pick({ current: chat.account, pinned: chat.opts.account ?? null, ...this.ruleOf(chat, store), model: askedModel(chat), failedOn: this.stillFailed(chat, store, Date.now()) });
    chat.nextChoice = choice.account ? { account: choice.account, why: choice.why } : null;
    return choice;
  }

  /**
   * The accounts the chat's turn died on at their limit that still count against them: the chat's
   * own (the turn running now) and its failed executions before it, which survive a restart, less
   * every one whose reset has passed since its latest failure (`resetSince`).
   */
  private stillFailed(chat: LiveChat, store: ChatAccounts, at: number): string[] {
    const latest = new Map<string, LimitFailure>();
    for (const f of [...limitedTailAt(chat.executions), ...[...chat.limitedAccounts].map(([account, failure]) => ({ account, ...failure }))]) {
      const known = latest.get(f.account);
      if (!known || f.at > known.at || (f.at === known.at && known.until === null)) latest.set(f.account, { at: f.at, until: f.until });
    }
    return [...latest].filter(([account, failure]) => !resetSince(store, account, failure, at)).map(([account]) => account);
  }

  /**
   * What `choose` makes of the accounts for a chat that waits at its limit. As `chooseNext`, except
   * that an account the turn died on is a candidate again once a reading taken after `since` (epoch
   * ms, when the wait began) says it is not out: a failure says the account was out then, and a
   * newer reading knows better (R10: the CLI's own login restarted its window early while twelve
   * tasks waited for another account's reset). With `since` null every failure is passed over, which
   * is a person asking to run now: only the readings decide. Null for a chat that runs on none.
   */
  roomFor(id: string, since: number | null): Choice | null {
    const chat = this.chats.get(id);
    const store = this.accounts;
    if (!chat || !store || !chat.account) return null;
    const newer = (account: string): boolean => {
      const limit = store.find(account)?.limits;
      return !!limit && limit.state !== 'exhausted' && Date.parse(limit.observedAt) > (since ?? 0);
    };
    const failedOn = since === null ? [] : this.stillFailed(chat, store, Date.now()).filter((a) => !newer(a));
    // Overriding the failures, staying on the account the turn died on last is no reason of its own:
    // the order (or the most room) decides
    return store.pick({ current: since === null ? null : chat.account, pinned: chat.opts.account ?? null, ...this.ruleOf(chat, store), model: askedModel(chat), failedOn });
  }

  /** The live chats whose process runs on an account: what removing that account waits for. */
  liveChatsOn(account: string): string[] {
    return [...this.chats.values()].filter((c) => c.alive && (c.account ?? DEFAULT_ID) === account).map((c) => c.id);
  }

  /** Reads the model lists the account choice needs and does not have yet (no turn, no tokens). */
  async warmModels(): Promise<void> {
    await this.accounts?.warmModels();
  }

  /** The id of the account the chat's last process ran on; null when it ran on none. */
  accountOf(id: string): string | null {
    return this.chats.get(id)?.account ?? null;
  }

  /** Whether a person's chat moves to another account at its limit (`rotateOnLimit`); false without accounts. */
  rotatesOnLimit(): boolean {
    return !!this.accounts && this.accounts.settings().rotateOnLimit;
  }

  /**
   * The only place a CLI process starts, and it becomes the chat's at once: every process is tracked
   * by the chat it works for, and a chat never has two.
   */
  /** `room`: the idle processes admission chose to end for this one, ended once nothing before the spawn refuses it. */
  /**
   * Starts the chat's process. `first` is the message it starts on; null only with `cut`, for a
   * process that continues the turn a restart cut by itself (`continueCut`).
   */
  private spawnProcess(chat: LiveChat, first: SentMessage | null, room: readonly LiveChat[], announce = true, cut?: { maxAgeMs: number }): void {
    if (chat.alive) throw new ChatRefusal('the chat already has a live process');
    const holders = this.sessionHolders(chat);
    if (holders.length) {
      throw new SessionHeldRefusal(chat.id, holders);
    }
    // D9: a start, a resume or a respawn whose folder is gone is refused; nothing creates it again
    if (!existsSync(chat.cwd)) throw cwdMissing(chat.cwd, chat.opts.apiPolicy?.workspaceId ?? null);
    this.confineAssistant(chat);
    this.confineApiChat(chat);
    this.planGuards(chat);
    const account = this.chooseAccount(chat);
    // The CLI's own login keeps the environment it always had (the vault's credential, the container's)
    const plan = chat.driver.launch({ ...this.launchSpec(chat, account && account.id !== DEFAULT_ID ? account : null), ...(cut ? { continueCut: { maxAgeMs: cut.maxAgeMs, prompt: RESTART_CONTINUE_TEXT } } : {}) });
    if (account) chat.account = account.id;
    // The CLI's totals are the session's, not the process's: one that resumes the session goes on
    // from its last report and a fork from its parent's (set by `fork`). Only a session that starts
    // new starts from zero (spike S1 of docs/plans/decision-engine-v2.md)
    if (!chat.created && !chat.forkFrom) chat.reported = noTotals();
    chat.stopRequested = false;
    chat.endedAt = null;
    chat.error = null;
    chat.rateLimited = false;
    chat.authFailed = false;
    chat.creditsStop = null;
    chat.paidTurn = false;
    chat.limitRequested = false;
    chat.stopReason = null;
    // Whatever the last process left open went with it
    chat.heartbeats.clear();
    chat.openCommands.clear();
    chat.cancelled.clear();
    // Whether this process reports what it takes, and what its protocol promises, are its own to show
    chat.reportsDelivery = null;
    chat.capabilities = [];
    chat.carrying = false;
    // Its turns, its calls and its counts start again; a message the last one dropped cannot be read back by this one
    chat.turnOpen = false;
    chat.foreground.clear();
    chat.writes = 0;
    chat.results = 0;
    chat.notRead.clear();
    if (chat.settleTimer) clearTimeout(chat.settleTimer);
    chat.settleTimer = null;
    chat.beginExecution();
    // Each process arms on its own: the guard's hooks are read at its start, and a resume registers them again
    if (chat.armingTimer) clearTimeout(chat.armingTimer);
    chat.armingTimer = null;
    chat.armingQueue = [];
    chat.guardState = chat.opts.guards ? 'arming' : null;
    // Whatever the last process was doing went with it
    chat.activity.clear();
    chat.branchActivity.clear();
    chat.setStatus('starting');

    const env: NodeJS.ProcessEnv = { ...plan.env, CLAUDIO_CHAT_ID: chat.id };
    for (const name of plan.unsetEnv) delete env[name];
    // One inherited from the wrapper that started this one points at the wrong wrapper, and its
    // token is another wrapper's credential: neither is ever passed through
    delete env.CLAUDIO_API_TOKEN;
    let token: string | null = null;
    if (this.apiUrl && chat.opts.api !== false) {
      env.CLAUDIO_API_URL = this.apiUrl;
      // Minted whatever the mode: a guard switched on mid-turn still finds the turn holding a credential
      token = this.chatTokens.mint(chat.id);
      env.CLAUDIO_API_TOKEN = token;
    } else delete env.CLAUDIO_API_URL;
    // A confined API chat's git reads no configuration but the run's own (D14.7)
    if (chat.opts.apiPolicy) Object.assign(env, confinedGitEnv(chat.cwd, this.workspacesRoot));
    let proc: ChatProcess;
    // The pipes of a child, when it is one: a parked process is read from its files instead
    let child: ChildProcessWithoutNullStreams | null = null;
    try {
      // A guarded run's temp files live in its own dir, the only place `rm -rf` outside the worktree is allowed
      const tmpDir = chat.opts.guards?.tmpDir;
      if (tmpDir) {
        mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
        env.TMPDIR = tmpDir;
      }
      if (this.config.parked && chat.driver.parkable) proc = this.parked.start({ chatId: chat.id, bin: plan.bin, args: plan.args, cwd: chat.cwd, env });
      else proc = child = spawn(plan.bin, plan.args, { cwd: chat.cwd, env, stdio: 'pipe' });
    } catch (error) {
      if (token) this.chatTokens.revoke(token);
      // The execution has begun and the chat says it is starting: a spawn that throws at once (ENOMEM,
      // E2BIG, a temp dir that cannot be made) ends both as a process that failed would, or the chat
      // stays `starting` with an execution that never ends
      chat.error = errorMessage(error);
      chat.procClosed = true;
      this.finalize(chat, 'failed');
      throw error;
    }
    // Only now that a process exists: a spawn that failed has ended nobody's. Nothing yields between
    // admission and here, so no other start could count the slots meanwhile
    this.evict(room);
    this.wire(chat, proc, child, token, now());

    // Recorded at once: a wrapper that dies from here on leaves an execution to read back as interrupted, not a gap
    this.persist(chat);
    if (first) this.writeUserMessage(chat, first, announce);
    else this.awaitContinuation(chat, proc);
  }

  /**
   * Makes `proc` the chat's process: its token, its session with the driver, where its output goes and
   * what its end does. A child on pipes is read from them, a parked process from its files; an
   * adopted one (`adoption`) replays its output from the offset a server before this one committed.
   */
  private wire(chat: LiveChat, proc: ChatProcess, child: ChildProcessWithoutNullStreams | null, token: string | null, startedAt: string, adoption?: SessionAdoption): DriverSession {
    // Keyed by this process's own token, so an earlier process ending late never revokes the current one
    const revokeToken = () => {
      if (token) this.chatTokens.revoke(token);
    };
    if (token) this.chatTokens.attach(token, proc.pid);
    this.procTokens.set(proc, token);
    chat.proc = proc;
    chat.released = false;
    chat.slotReserved = false;
    chat.procClosed = false;
    chat.procStartedAt = startedAt;
    // The CLI keeps what its agent scheduled in this process alone
    chat.scheduled = new ScheduledFires();
    // The chat's status follows the process it tracks and no other: an earlier process ending late
    // used to mark the chat failed while its current one was still working
    const current = () => chat.proc === proc;

    const session = chat.driver.attach(
      { write: (text) => proc.stdin.write(text), end: () => proc.stdin.end(), up: () => processUp(proc) },
      (event) => foldEvent(this.host, chat, event),
      chat.branches,
      chat.opts.guards ? { rulesSha256: chat.opts.guards.rulesSha256 } : undefined,
      adoption,
    );
    chat.session = session;
    if (chat.opts.guards) {
      chat.armingTimer = setTimeout(() => {
        if (current() && chat.guardState === 'arming') this.guardUnarmed(chat, `the guard did not start within ${Math.round(guardArmMs() / 1000)} s`);
      }, guardArmMs());
      chat.armingTimer.unref();
    }
    const onOut = (line: string) => {
      if (!current()) return;
      // A line the fold cannot take is this chat's failure, never the server's: a throw out of this
      // handler is an uncaught exception, which took the whole server down on 2026-10-25
      try {
        session.readLine(line);
      } catch (err) {
        this.failProtocol(chat, `Claudio could not read a line of the agent's output: ${errorMessage(err)}`);
      }
      this.noteActivity(chat);
    };
    const onErr = (line: string) => {
      if (!line.trim() || !current()) return;
      session.readError(line);
    };
    if (proc instanceof ParkedProcess) {
      const parked = proc;
      // Its watchdog ends an open turn only, and a turn's end is where what was read is committed
      chat.onTurn = (open) => {
        if (current()) parked.turn(open);
      };
      parked.listen(onOut, onErr);
    } else {
      chat.onTurn = null;
      if (child) {
        createInterface({ input: child.stdout }).on('line', onOut);
        createInterface({ input: child.stderr }).on('line', onErr);
      }
    }
    proc.stdin.on('error', () => {});
    proc.on('error', (err) => {
      revokeToken();
      if (!current()) return;
      chat.error = err.message;
      chat.procClosed = true;
      this.finalize(chat, 'failed');
    });
    // The token goes as soon as the process is gone; what the chat becomes waits for `close`, which
    // comes after stdout and stderr have been read to the end, so the last lines of stderr, the reason
    // an execution failed, are in the chat's events before they are read back. A child that inherited
    // the pipes would hold `close` off for as long as it lives, and the chat on its way out with it:
    // the pipes are let go a moment after the exit, which is what closes them
    let closed = false;
    let lingering: NodeJS.Timeout | null = null;
    proc.on('exit', () => {
      revokeToken();
      // A parked process closes once its files are read to the end, which nothing it started can hold off
      const pipes = child;
      if (!pipes) return;
      lingering = setTimeout(() => {
        if (closed) return;
        pipes.stdout.destroy();
        pipes.stderr.destroy();
        pipes.stdin.destroy();
      }, closeAfterExitMs());
      lingering.unref();
    });
    proc.on('close', (code) => {
      closed = true;
      if (lingering) clearTimeout(lingering);
      revokeToken();
      // Whatever the chat becomes, a CLI on this account is gone: what waited for it to stop writing the dir may go
      this.emit('process-closed', chat.account ?? DEFAULT_ID);
      if (!current()) return;
      chat.procClosed = true;
      // The chat's own process is gone: its claims are released now rather than left to expire
      this.emit('chat-process-exited', chat.id);
      // Nothing it scheduled can fire any more: each one says so where it would have fired
      for (const fire of chat.scheduled.drain()) this.scheduleEvent(chat, 'dropped', fire);
      if (chat.guardState === 'arming' && !chat.stopRequested) this.guardUnarmed(chat, 'the process ended before the guard started');
      else if (chat.stopRequested) this.finalize(chat, 'stopped');
      else if (code === 0) this.finalize(chat, 'completed');
      else {
        chat.error ??= chat.events.filter((e) => e.kind === 'stderr').slice(-3).map((e) => e.text).join('\n') || `exit code ${code}`;
        this.finalize(chat, 'failed');
      }
      this.drainQueue(chat);
    });
    return session;
  }

  /**
   * The process was started to continue a cut turn and is written nothing: the agent opens the turn
   * itself. It may decline instead (the cut is older than it was allowed, the session was not
   * mid-turn after all, an older CLI without the feature) and start idle, which nothing it sends
   * says: a process that shows no sign of the turn for `continueStartMs` is taken as idle.
   */
  private awaitContinuation(chat: LiveChat, proc: ChatProcess): void {
    chat.turnMessages = [];
    chat.turnOver = false;
    chat.turnOpen = true;
    chat.unwrittenTurn = true;
    if (chat.idleTimer) clearTimeout(chat.idleTimer);
    chat.idleSince = null;
    chat.setStatus('busy');
    // A restart that cuts the continuation too leaves a turn to continue
    this.persist(chat);
    if (chat.continueTimer) clearTimeout(chat.continueTimer);
    chat.continueTimer = setTimeout(() => {
      chat.continueTimer = null;
      if (chat.proc !== proc || !chat.alive || !chat.turnOpen) return;
      chat.turnOpen = false;
      chat.turnOver = true;
      if (chat.opts.keepAlive === false) chat.session?.endInput();
      else goIdle(chat);
      this.persist(chat);
    }, continueStartMs());
    chat.continueTimer.unref();
  }

  /**
   * The chats this start restored with a turn a restart cut, as their last execution, and that nothing
   * has continued since: what `restart-resume.ts` decides about. The cut's time is when the transcript
   * last heard from it.
   */
  cutTurns(): CutTurn[] {
    const cut: CutTurn[] = [];
    for (const chat of this.chats.values()) {
      const execution = chat.cutOff;
      // A process outlives its turns: one that sat idle when the server went away cut nothing
      if (!execution || execution.turnOpen !== true || chat.alive || chat.executions[chat.executions.length - 1] !== execution || !execution.endedAt) continue;
      let chain = 0;
      for (let i = chat.executions.length - 1; i >= 0 && chat.executions[i]?.outcome === 'interrupted'; i--) chain++;
      cut.push({
        chatId: chat.id,
        executionId: execution.id,
        origin: chat.origin,
        purpose: execution.purpose ?? null,
        cutAt: execution.endedAt,
        chain,
        continuable: chat.driver.continuesCutTurns === true && !this.leftovers.has(chat.id),
      });
    }
    return cut;
  }

  /**
   * Continues the turn a restart cut, in place: a process on the same session that the agent runs
   * the turn on by itself, with nothing written to it, as long as the cut is younger than `maxAgeMs`
   * by the agent's own clock (docs/plans/survive-restarts.md, layer 3). Admitted like any start,
   * without holding places for it as a person's start would: a refusal leaves the chat as it was.
   */
  continueCut(id: string, maxAgeMs: number): ChatRuntime {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    if (chat.alive) throw new ChatRefusal('the chat already has a live execution', 409);
    if (chat.cutOff?.turnOpen !== true || chat.executions[chat.executions.length - 1] !== chat.cutOff) throw new ChatRefusal('the chat has no turn a restart cut', 409);
    if (chat.driver.continuesCutTurns !== true) throw new ChatRefusal('its provider cannot continue a cut turn', 409);
    if (this.leftovers.has(id)) throw new ChatRefusal('a process a previous wrapper started is still on the session', 409);
    const room = this.admit(chat.opts, chat.driver, 'other');
    this.spawnProcess(chat, null, room, true, { maxAgeMs });
    chat.cutOff = null;
    return chat.summary();
  }

  /**
   * Writes a message to the live process, under its id, and keeps it as pending until the agent
   * reports taking it. `announce`: stream it now; a held message was streamed when it arrived.
   */
  private writeUserMessage(chat: LiveChat, message: SentMessage, announce = true): void {
    const { text, attachments } = message;
    chat.lastUserTurn = { text, attachments: attachments.map((a) => a.id) };
    // Written into a turn the agent opened itself, it only waits behind that turn, which still has to go on
    if (!chat.turnOpen) chat.unwrittenTurn = false;
    // The keep-alive limit of what the agent scheduled counts from the person's last word
    if (message.source === 'person') chat.scheduled.touch();
    if (chat.turnOver) {
      chat.turnMessages = [];
      chat.turnOver = false;
    }
    chat.turnMessages.push(message);
    if (chat.idleTimer) clearTimeout(chat.idleTimer);
    chat.idleSince = null;
    // Before the write: a driver that starts the turn at once reports it taken from inside `send`
    if (chat.reportsDelivery !== false) chat.pending.set(message.id, { ...message, state: 'written', order: ++chat.writes, results: chat.results });
    // The agent must not read a word before its guard is live: the message goes out when `armed` arrives
    if (chat.guardState === 'arming') {
      chat.armingQueue.push({ message, announce });
      return;
    }
    this.deliver(chat, message, announce);
  }

  private deliver(chat: LiveChat, message: SentMessage, announce: boolean): void {
    const { text, attachments } = message;
    const uploads = this.uploads;
    // A schedule's own prompt, the first its chat is sent, is the scheduled run; a person's later words are not
    const scheduledRun = chat.opts.purpose === 'schedule' && !chat.created && message.source === 'person' && chat.turnMessages.length <= 1;
    const shown = chat.session?.send({ id: message.id, text, attachments, ...(uploads ? { read: (id: string) => uploads.read(id).bytes } : {}), ...(scheduledRun ? { scheduledRun } : {}) }) ?? text;
    // Kept as rows: which uploads a chat has must be known for a chat not loaded since the start (a shared chat's copy)
    if (attachments.length) this.db.addChatUploads(chat.id, attachments.map((a) => a.id), new Date().toISOString());
    const entry = userEntry(message, shown);
    // A provider whose transcript Claudio keeps itself has no other record of what the person said
    recordEntry(this.host, chat, entry);
    if (announce) chat.push({ kind: 'message', entry });
    // It starts the lead's turn, or joins the one under way
    const pending = chat.pending.get(message.id);
    const opens = !chat.turnOpen;
    if (pending) pending.opens = opens;
    chat.turnOpen = true;
    chat.setStatus('busy');
    // A live process keeps the account it was launched on: a turn it opens there after the plan was
    // spent would run on credits without a new choice
    if (opens) {
      chat.paidTurn = false;
      this.checkCredits(chat, false);
      // Written down at once: a restart from here on cut a turn, which the next start continues
      this.persist(chat);
    }
  }

  /** The guard is live: the messages that waited for it go out, in order */
  private guardArmed(chat: LiveChat): void {
    if (chat.guardState !== 'arming') return;
    chat.guardState = 'armed';
    if (chat.armingTimer) clearTimeout(chat.armingTimer);
    chat.armingTimer = null;
    const queue = chat.armingQueue;
    chat.armingQueue = [];
    for (const { message, announce } of queue) this.deliver(chat, message, announce);
  }

  /** The process never armed: nothing was written to it, so the run ends before it spends anything */
  private guardUnarmed(chat: LiveChat, why: string): void {
    // Said once: the exit that follows the kill finds the chat no longer arming
    chat.guardState = null;
    const guard: RunGuardEvent = { outcome: 'unarmed', toolUseId: null, toolName: '', rule: 'integrity', matcher: 'integrity.unarmed', reason: why, excerpt: '' };
    chat.push({ kind: 'guard', guard });
    this.emit('chat-guard', chat.id, guard);
    this.failProtocol(chat, `guard-unarmed: ${why}`);
  }

  /**
   * A tool call ran with no guard marker (D6). The turn is interrupted. A run that nobody watches
   * ends failed, `guard-missing`. A person's chat is stopped without an error and shows the tag: its
   * next message starts a process that must arm again, and nothing is sent on its own.
   */
  private guardMissing(chat: LiveChat): void {
    chat.guardState = 'missing';
    const why = 'a tool call ran without a guard marker, so the guards are not running';
    // The interrupt is asked for first and given a moment to be read: a process taken down in the same
    // breath may never see it. A CLI that does not answer is taken down all the same.
    const settled = chat.session ? chat.session.interrupt().catch(() => {}) : Promise.resolve();
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, GUARD_INTERRUPT_WAIT_MS);
    });
    void Promise.race([settled, patience]).then(() => {
      clearTimeout(timer);
      if (chat.endedAt || this.isDetached(chat)) return;
      if (chat.opts.guards?.interactive) {
        chat.push({ kind: 'notice', text: `Guards not running: ${why}. The chat was stopped; send your next message again to continue.` });
        this.stop(chat.id);
      } else this.failProtocol(chat, `guard-missing: ${why}`);
    });
  }

  /** A fault in what the agent said about itself: the execution fails with the reason, and nothing carries on beside it. */
  private failProtocol(chat: LiveChat, message: string): void {
    // A detached process can no longer be killed from here, so failing the chat would only orphan the
    // CLI and keep the next server from adopting it
    if (this.isDetached(chat)) return;
    chat.error = message;
    this.finalize(chat, 'failed');
    chat.proc?.kill('SIGTERM');
  }

  /** The run's scratch dir goes with it; only one under `<data>/tmp`, whatever a plan says */
  private removeGuardTmp(chat: LiveChat): void {
    const dir = chat.opts.guards?.tmpDir;
    if (!dir || !resolve(dir).startsWith(join(resolve(this.config.dataDir), 'tmp') + sep)) return;
    rmSync(dir, { recursive: true, force: true });
  }

  private finalize(chat: LiveChat, status: RunStatus): void {
    if (chat.endedAt) return;
    if (chat.cutByShutdown) {
      this.leaveCut(chat);
      return;
    }
    if (chat.idleTimer) clearTimeout(chat.idleTimer);
    if (chat.continueTimer) clearTimeout(chat.continueTimer);
    chat.continueTimer = null;
    if (chat.armingTimer) clearTimeout(chat.armingTimer);
    chat.armingTimer = null;
    if (chat.settleTimer) clearTimeout(chat.settleTimer);
    chat.settleTimer = null;
    chat.turnOpen = false;
    chat.foreground.clear();
    this.removeGuardTmp(chat);
    chat.idleSince = null;
    chat.endedAt = now();
    // A prompt still waiting belongs to a process that is gone: nobody can act on the answer.
    this.permissions?.denyAllFor(chat.id);
    chat.permissionHost?.ended();
    chat.session?.dispose('the chat ended before the CLI answered');
    chat.branches.endAll(chat.endedAt);
    const execution = chat.execution;
    if (execution) {
      Object.assign(execution, { endedAt: chat.endedAt, outcome: executionOutcome(status), error: chat.error, ...(chat.rateLimited ? { cause: chat.authFailed ? ('auth' as const) : ('rate-limit' as const) } : {}) });
      if (chat.rateLimited && !chat.authFailed) this.stampLimit(chat, execution);
    }
    // What the agent still had in its queue died with it; what waits for the next process does not
    for (const message of chat.written()) {
      chat.pending.delete(message.id);
      if (!chat.carrying) chat.lose(message, chat.stopRequested ? STOPPED : (chat.error ?? ENDED));
    }
    // So did the bridge that carried messages to its subagents
    this.agentMessages.endChat(chat.id, chat.stopRequested ? STOPPED : (chat.error ?? ENDED));
    chat.activity.clear();
    chat.branchActivity.clear();
    chat.setStatus(status);
    this.noteActivity(chat);
    this.persist(chat);
    this.maybeLimit(chat);
    // A rule's move set at the turn's result met a chat still busy until its process closed (D9)
    if (chat.pendingAccount && this.ruleMoves.has(chat)) setImmediate(() => void this.applyPendingAccount(chat.id).catch(() => undefined));
    chat.purpose = null;
    this.emit('chat-context', chat.id, { kind: 'ended', stopped: chat.stopRequested, error: chat.error } satisfies ContextSignal);
  }

  /**
   * A turn a shutdown cut: the process is gone, but the execution stays open with its turn marked open
   * and the messages it was carrying are not lost, exactly as a crash leaves them, so the next start's
   * restore closes it as interrupted by a restart and layer 3 continues it or offers Resume.
   */
  private leaveCut(chat: LiveChat): void {
    this.clearProcessTimers(chat);
    this.removeGuardTmp(chat);
    chat.idleSince = null;
    chat.endedAt = now();
    chat.permissionHost?.ended();
    chat.session?.dispose('the server is restarting');
    chat.activity.clear();
    chat.branchActivity.clear();
    chat.setStatus('stopped');
    // Written with the execution still open: `endedAt` null and `turnOpen` true are what restore reads
    this.persist(chat);
  }

  /** The chat's CLI was let go at shutdown: it is the next server's, and nothing here may end it */
  private isDetached(chat: LiveChat): boolean {
    return chat.proc instanceof ParkedProcess && chat.proc.detached;
  }

  /** Disarms everything that would act on the chat's process later on */
  private clearProcessTimers(chat: LiveChat): void {
    for (const timer of [chat.idleTimer, chat.continueTimer, chat.armingTimer, chat.settleTimer]) if (timer) clearTimeout(timer);
    chat.idleTimer = null;
    chat.continueTimer = null;
    chat.armingTimer = null;
    chat.settleTimer = null;
  }

  /** Accounts announced (`account.credits`) as running a turn on their credits, with the local day */
  private readonly creditsAnnounced = new Map<string, string>();

  /**
   * Looks again at every turn running on `account` (or on any account): a reading, the credits
   * setting or Claudio's cap may have changed whether its credits may pay for it. What Core calls on
   * every change of the accounts.
   */
  recheckCredits(account?: string): void {
    for (const chat of this.chats.values()) {
      if (account === undefined || chat.account === account) this.checkCredits(chat, false);
    }
  }

  /**
   * A running turn whose account's plan is spent and whose credits pay for it (the account reads
   * `overage`, or the stream hints so: `hinted`) goes on only where the account's credits setting
   * lets it (D3-D5 of docs/plans/limit-resume-and-credits.md). Otherwise it is stopped at once and
   * handled as a limit: the rotation moves it or it waits for the plan's reset (D4). What ran between
   * the plan's last token and the signal is the cost of the check. A turn let through is marked paid
   * and says so once.
   */
  private checkCredits(chat: LiveChat, hinted: boolean): void {
    const store = this.accounts;
    const id = chat.account;
    if (!store || !id || !chat.alive || chat.endedAt || !spending(chat) || chat.creditsStop) return;
    const limit = store.find(id)?.limits ?? null;
    if (!hinted && !creditsMayPay(limit)) return;
    const why = this.creditsRefusal(chat, store, id);
    if (why) this.stopForCredits(chat, id, why);
    else this.payFromCredits(chat, id);
  }

  /** When each account was last asked `get_usage` because its plan read spent under work (epoch ms) */
  private readonly creditsProbedAt = new Map<string, number>();

  /**
   * Asks `get_usage` (no turn, no token) whether the account's credits are on, once its plan reads
   * spent while work runs there and its last answer is older than {@link CREDITS_PROBE_MS}: the
   * `overage` state and the stop under `never` stand on that answer, which otherwise only a person's
   * Refresh or a wait asks for. At most once per account in that span; the answer comes back through
   * {@link noteAccountReading}, which looks at the running work again.
   */
  private maybeProbeCredits(id: string, limit: AccountLimit): void {
    const probe = this.probeUsage;
    if (!probe) return;
    const now = Date.now();
    if (!planSpent(limit, now)) return;
    // An account whose credits `get_usage` says were never set up has nothing to pay with: no need to ask
    const credits = limit.cli?.credits;
    if (limit.cli?.available && !(credits?.enabled || credits?.everEnabled)) return;
    const askedAt = limit.cli?.observedAt ? Date.parse(limit.cli.observedAt) : NaN;
    if (Number.isFinite(askedAt) && now - askedAt < CREDITS_PROBE_MS) return;
    const last = this.creditsProbedAt.get(id);
    if (last !== undefined && now - last < CREDITS_PROBE_MS) return;
    // A chat the CLI refused is not running on credits: only work that goes on past the spent plan asks
    if (![...this.chats.values()].some((chat) => chat.account === id && chat.alive && spending(chat) && !chat.rateLimited)) return;
    this.creditsProbedAt.set(id, now);
    void probe(id).catch(() => undefined);
  }

  /** Why the account's credits may not pay for the chat's turn; null when they may. */
  private creditsRefusal(chat: LiveChat, store: ChatAccounts, id: string): CreditsStop | null {
    const setting = creditsSettingOf(store.settings(), id);
    if (setting.use === 'never') return 'never';
    if (creditsCapReached(store.find(id)?.limits, setting)) return 'cap';
    if (setting.use === 'last-resort') {
      // Only while no account has plan quota: one that has it takes the turn
      const choice = store.pick({ current: id, pinned: chat.opts.account ?? null, ...this.ruleOf(chat, store), model: askedModel(chat), failedOn: [id] });
      if (choice.account && choice.account !== id && !choice.credits) return 'quota-elsewhere';
    }
    return null;
  }

  private stopForCredits(chat: LiveChat, id: string, why: CreditsStop): void {
    chat.creditsStop = why;
    // It ran on credits up to here, whatever the setting said
    chat.paidTurn = true;
    const at = Date.now();
    if (!chat.turnOpen) {
      // Only background work runs, after the turn that started it answered: there is no turn to move
      // or replay, so the work is stopped and the next message chooses the account again
      chat.limitedAccounts.set(id, { at, until: outUntil(this.accounts?.find(id)?.limits, at) });
      chat.push({ kind: 'notice', text: `Account ${id} has no plan quota left and its credits may not pay for the work running in the background (${CREDITS_STOP_WORDS[why]}): it was stopped.`, data: { reason: 'credits', account: id, stopped: why } });
      try {
        this.db.appendRotationEvent({ ts: new Date(at).toISOString(), event: 'stopped', from: id, to: null, reason: 'credits', detail: chat.name, data: { chatId: chat.id, credits: why } });
      } catch {
        // A closed database (shutting down): the stop goes ahead all the same
      }
      this.persist(chat);
      this.stop(chat.id);
      return;
    }
    // The account the turn left is no candidate for its move, as one it died on at a limit
    chat.limitedAccounts.set(id, { at, until: outUntil(this.accounts?.find(id)?.limits, at) });
    chat.rateLimited = true;
    chat.push({ kind: 'notice', text: `Account ${id} has no plan quota left and its credits may not pay for this turn (${CREDITS_STOP_WORDS[why]}): the turn was stopped.`, data: { reason: 'credits', account: id, stopped: why } });
    this.persist(chat);
    // Its end announces `limit-hit`, as a turn that died at the limit does
    if (chat.alive) this.stop(chat.id);
    else this.maybeLimit(chat);
  }

  private payFromCredits(chat: LiveChat, id: string): void {
    if (chat.paidTurn) return;
    chat.paidTurn = true;
    const store = this.accounts;
    const credits = store?.find(id)?.limits?.cli?.credits ?? null;
    const amounts = credits ? { usedMinor: credits.usedMinor, limitMinor: credits.limitMinor, currency: credits.currency, exponent: credits.exponent } : {};
    chat.push({ kind: 'notice', text: `Account ${id} has no plan quota left; this turn is paid from its credits.`, data: { reason: 'credits', account: id, ...amounts } });
    const day = localDayOf(Date.now());
    if (this.creditsAnnounced.get(id) === day) return;
    this.creditsAnnounced.set(id, day);
    // Once a day per account across the processes of the data dir, as the spend alerts are
    let first = true;
    try {
      first = this.db.addSpendAlert(day, `credits:${id}`);
    } catch {
      // A closed database (shutting down): this process says it
    }
    if (!first) return;
    const account = store?.find(id);
    this.bus?.emit({ type: 'account.credits', title: `Account ${account?.alias ?? id} runs work on its credits`, account: id, label: account?.alias ?? id, day, ...amounts });
  }

  /** Whether the turn whose result is recorded ran on credits: marked by the check, or its account read `overage` */
  private paidFromCredits(chat: LiveChat, account: string | null): boolean {
    if (chat.paidTurn || chat.creditsStop) return true;
    return !!account && creditsMayPay(this.accounts?.find(account)?.limits);
  }

  /** Why the chat's last turn was stopped on credits (D4); null when it was not. */
  creditsStopOf(id: string): CreditsStop | null {
    return this.chats.get(id)?.creditsStop ?? null;
  }

  /**
   * Announces that the chat's provider is at its limit, once per attempt. The turn can die against the limit while the
   * process stays alive (keepAlive) or by taking it down, so both paths end up here.
   */
  private maybeLimit(chat: LiveChat): void {
    if (!chat.rateLimited || chat.limitRequested || !hasTurn(chat)) return;
    // A compaction lost to the limit fails as such and is never replayed, on this account or another
    if (chat.purpose) {
      chat.limitRequested = true;
      return;
    }
    // Announced whatever the replay count says: the rotation may move the turn to another account,
    // which the count never holds back; only a replay on no new account is bounded by it
    chat.limitRequested = true;
    this.emit('limit-hit', chat.summary(), this.limitResetOf(chat.id));
  }

  /** Chats whose own replay is sending a turn now: what it sends is the limit's, never a person taking the chat over */
  private readonly replaying = new Set<string>();

  /**
   * The reset each chat's last refused turn gave (ISO), until a turn goes through: that turn's own
   * evidence, and only for the account that gave it (a chat moved to another account is not out until
   * the first one's reset).
   */
  private readonly refusedUntil = new WeakMap<LiveChat, { until: string; account: string | null }>();

  /**
   * When the account the chat's turn died on comes back, as far as the chat knows: its reading's
   * reset while it reads out, else the reset the refusal itself gave, which may have passed already
   * (the wait then goes on at once). Null when neither said. Never another account's reset.
   */
  limitResetOf(id: string): string | null {
    const chat = this.chats.get(id);
    return chat ? this.resetOfChat(chat) : null;
  }

  private resetOfChat(chat: LiveChat): string | null {
    const limit = this.limitOf(chat.id);
    if (limit?.state === 'exhausted' && limit.resetsAt) return limit.resetsAt;
    const refused = this.refusedUntil.get(chat);
    return refused && refused.account === chat.account ? refused.until : null;
  }

  /** What the execution that died on the limit records of it: the reset the chat knew, which a restart reads back */
  private stampLimit(chat: LiveChat, execution: Execution): void {
    const until = this.resetOfChat(chat);
    if (until) execution.limitResetsAt = until;
  }

  /** A wrapper-generated line in the transcript (account rotations, retries). */
  notice(id: string, text: string, data?: Record<string, unknown>): void {
    this.chats.get(id)?.push({ kind: 'notice', text, ...(data ? { data } : {}) });
  }

  /**
   * The chat's turns are held to a structured result, which only a run Claudio started on its own
   * asks for (a flow run, the assistant): whoever started it heard its result already.
   */
  heldToSchema(id: string): boolean {
    const chat = this.chats.get(id);
    // An OpenAI client's `response_format` is a schema too, but its turn is a request still waiting
    // for its answer: at a limit it is handled as a person's chat, not as a run nobody waits for
    return !!chat && chat.opts.jsonSchema !== undefined && !chat.opts.apiClient;
  }

  /** The JSON schema the chat's process was started with (`--json-schema`), if any: fixed until it ends. */
  jsonSchemaOf(id: string): unknown {
    return this.chats.get(id)?.opts.jsonSchema;
  }

  /**
   * The model the chat's process was started with (`--model`), as it was asked for: the chat's
   * `model` setting follows what the transcript reports (`claude-sonnet-5-5` for `sonnet`).
   */
  modelOf(id: string): string | undefined {
    return this.chats.get(id)?.opts.model;
  }

  /**
   * The chat's own `appendSystemPrompt` (without the Lessons section a spawn adds), which its live
   * process was started with: like the schema, fixed until the process ends.
   */
  systemPromptOf(id: string): string | undefined {
    return this.chats.get(id)?.opts.appendSystemPrompt;
  }

  /**
   * Ends an idle chat's live process between turns, the way its idle timeout does, and resolves once
   * it is gone: for a caller whose next turn needs launch flags the process cannot change (a new
   * `--json-schema`), and resumes the chat with them. A chat that is working is refused.
   */
  async endBetweenTurns(id: string): Promise<void> {
    const chat = this.chats.get(id);
    if (!chat) throw new ChatNotFoundError();
    if (!chat.alive) return;
    if (chat.status !== 'idle' || chat.written().length > 0) throw new ChatRefusal('the chat is working on a turn; its process cannot be ended between turns now', 409);
    // Its CLI would kill that work once it had waited for it with its input closed (D3)
    if (runsInBackground(chat.branches)) throw new ChatRefusal('the chat runs work in the background, which ending its process now would stop; try again when it is done', 409);
    // Resolves on the process's `close`, after the handler registered at spawn has finalised the chat
    await this.endProcessBetweenTurns(chat);
  }

  /**
   * The chat's turn died against its provider's limit and `limit-hit` will be announced for it: what
   * a run held to a schema waits on rather than fail. True from the limit until the announcement.
   */
  limitComing(id: string): boolean {
    const chat = this.chats.get(id);
    return !!chat && chat.rateLimited && !chat.limitRequested && hasTurn(chat);
  }

  /**
   * A limit the chat's process met where its stream does not say so: a workflow's subagent, refused by
   * the API, ends in a transcript of its own (R15). It is recorded as the stream's rejected reading or
   * failed sign-in would be, on the account it ran on, and the chat is at its limit: a live
   * process is stopped, and its end announces `limit-hit` as a turn of its own that died would. False
   * when the chat already is at a limit. A replay spent without a turn going through since does not
   * stop it: the rotation passes over the accounts the turn died on, and waits when none is left.
   */
  limitReached(id: string, refusal: { resetsAt: string | null; rateLimitType: string | null; auth: boolean }): boolean {
    const chat = this.chats.get(id);
    if (!chat || chat.rateLimited || chat.limitRequested || !hasTurn(chat)) return false;
    chat.rateLimited = true;
    if (refusal.auth) {
      chat.authFailed = true;
      this.observeSignIn(chat, true);
    } else {
      // The stream's reset is in epoch seconds
      const resetsAt = refusal.resetsAt ? Math.floor(Date.parse(refusal.resetsAt) / 1000) : NaN;
      const event: DriverEvent = {
        kind: 'rate-limit',
        info: { status: 'rejected', windows: {}, observedAt: now(), ...(refusal.rateLimitType ? { rateLimitType: refusal.rateLimitType } : {}), ...(Number.isFinite(resetsAt) ? { resetsAt } : {}) },
      };
      try {
        this.observeAccount(chat, event);
      } catch {
        // A closed database (shutting down): the chat is at its limit all the same
      }
    }
    this.persist(chat);
    if (chat.alive) this.stop(id);
    else this.maybeLimit(chat);
    return true;
  }

  /** The chat's work went on past a limit it was replayed for: the next limit is a new one, with a replay of its own. */
  limitProgress(id: string): void {
    const chat = this.chats.get(id);
    if (chat) chat.limitReplays = 0;
  }

  /** The chat's last turn died on its provider's limit and nothing has started on it since. */
  atLimit(id: string): boolean {
    // Never wakes a retired chat: one at its limit is never retired, and every listed chat asks
    return this.chats.peek(id)?.rateLimited === true;
  }

  /**
   * The reading of the account the chat ran on, as its provider's limit; null for a chat Claudio does
   * not drive, one that runs on no account, or one whose account has none. Never another account's:
   * the provider-wide reading this used to be was whichever account ran last.
   */
  limitOf(id: string): ProviderLimit | null {
    const chat = this.chats.get(id);
    if (!chat?.account || !this.accounts) return null;
    return providerLimitOf(chat.provider, this.accounts.find(chat.account)?.limits ?? null);
  }

  /**
   * Switches the account of a chat on a person's request. An idle chat moves at once (a live process
   * is ended between turns, the next message resumes the session under the new account); a working
   * one keeps its turn and moves when the turn ends. Naming the current account cancels a pending
   * switch. The choice is not a pin: the rotation still moves the chat at a limit.
   *
   * `once` is the person's "use another account once" (§7.2, D8): an account the project's rule does
   * not allow takes the chat for one turn, recorded on the switch's event, and the rule moves the
   * chat back when that turn ends. On an account the rule allows it is an ordinary switch.
   */
  async switchAccount(id: string, accountId: string, actor: string, opts: { once?: boolean } = {}): Promise<{ chat: ChatRuntime; pending: boolean }> {
    const chat = this.chats.get(id);
    const store = this.accounts;
    if (!chat) throw new AccountSwitchRefusal('chat-not-found', 'chat not found');
    if (!store) throw new AccountSwitchRefusal('account-not-found', 'no accounts are configured');
    const account = store.find(accountId);
    if (!account) throw new AccountSwitchRefusal('account-not-found', `account ${accountId} not found`);
    if (accountId === (chat.account ?? DEFAULT_ID)) {
      if (!chat.pendingAccount) throw new AccountSwitchRefusal('same-account', 'the chat already runs on this account');
      chat.pendingAccount = null;
      this.ruleMoves.delete(chat);
      this.onceOn.delete(chat);
      this.persist(chat);
      return { chat: chat.summary(), pending: false };
    }
    if (accountId === chat.pendingAccount) return { chat: chat.summary(), pending: true };
    if (!account.enabled) throw new AccountSwitchRefusal('disabled', `account ${accountId} is disabled`);
    // D10: the rule of the chat's project is not the person's to override from the composer, but for
    // one turn when they say so (D8)
    const projectId = this.projectOfDir(chat.workingDir ?? chat.cwd);
    const once = !allowsAccount(store.policyFor(projectId), accountId);
    if (once && opts.once !== true) {
      throw new AccountSwitchRefusal('not-allowed', `account ${accountId} is not allowed on this project by its rule`);
    }
    // Checked before signedIn, which an unusable sign-in also clears: the person is told it needs a new sign-in
    if (account.signInState === 'expired' || account.signInState === 'incomplete') {
      throw new AccountSwitchRefusal('sign-in-expired', `account ${accountId} needs a new sign-in (${account.signInState})`);
    }
    if (!account.signedIn) throw new AccountSwitchRefusal('signed-out', `account ${accountId} is signed out`);
    const at = Date.now();
    const out = isOut(account.limits, at);
    const failure = chat.limitedAccounts.get(accountId);
    if (out || (failure !== undefined && !resetSince(store, accountId, failure, at))) {
      throw new AccountSwitchRefusal('exhausted', `account ${accountId} is out of usage${out && account.limits?.resetsAt ? ` until ${account.limits.resetsAt}` : ''}`);
    }
    // The lists the check looks at may not have been read yet (no turn, no tokens)
    await store.warmModels();
    const model = askedModel(chat);
    if (model && model !== 'default' && !store.canRun(accountId, model)) {
      throw new AccountSwitchRefusal('model-unavailable', `account ${accountId} does not offer ${model}`);
    }
    this.ruleMoves.delete(chat);
    if (once) this.onceOn.set(chat, accountId);
    else this.onceOn.delete(chat);
    if (chat.status === 'busy' || chat.status === 'starting') {
      chat.pendingAccount = accountId;
      this.persist(chat);
      return { chat: chat.summary(), pending: true };
    }
    // The move ends the process, and its CLI would kill the work it runs in the background once its
    // input closed (D3): the switch waits for that work, and the chat says why it has not moved
    if (chat.alive && runsInBackground(chat.branches)) {
      chat.pendingAccount = accountId;
      this.persist(chat);
      this.notice(chat.id, `The switch to account ${accountId} waits for the work running in the background: ending the process now would stop it.`, { account: accountId, reason: 'background' });
      return { chat: chat.summary(), pending: true };
    }
    await this.endProcessBetweenTurns(chat);
    this.moveTo(chat, accountId, actor, 'person', this.onceData(chat, accountId, projectId));
    return { chat: chat.summary(), pending: false };
  }

  /** Applies the switch that waited for the turn, once the turn has ended and the chat is idle. */
  private async applyPendingAccount(id: string): Promise<void> {
    const chat = this.chats.get(id);
    const to = chat?.pendingAccount;
    // A limited turn is the rotation's: it replays on an account of its own, and the choice waits for the next result.
    // Messages the agent is about to start on, and work it runs in the background, keep the process (D3)
    if (!chat || !to || chat.rateLimited || chat.status === 'busy' || chat.status === 'starting') return;
    if (chat.written().length > 0 || (chat.alive && runsInBackground(chat.branches))) return;
    await this.endProcessBetweenTurns(chat);
    // Another message may have started a turn while the process was closing
    if (chat.pendingAccount === to && !chat.alive) this.applyPendingNow(chat, to);
  }

  /** Applies a pending switch as the person's, or as the rule's when the rule asked for it. */
  private applyPendingNow(chat: LiveChat, to: string): void {
    const ruled = this.ruleMoves.has(chat);
    this.ruleMoves.delete(chat);
    if (ruled) this.moveTo(chat, to, 'rule', 'rule', { project: this.projectOfDir(chat.workingDir ?? chat.cwd) });
    else this.moveTo(chat, to, 'person', 'person', this.onceData(chat, to, this.projectOfDir(chat.workingDir ?? chat.cwd)));
  }

  /** What a switch's event records of a turn run once outside the rule: that it was once, and whose rule it crossed. */
  private onceData(chat: LiveChat, to: string, projectId: string | null): Record<string, unknown> {
    return this.onceOn.get(chat) === to ? { once: true, project: projectId } : {};
  }

  /**
   * Ends an idle chat's process the way its idle timeout does: the input closes and the CLI exits by
   * itself. Its callers wait while the chat runs work in the background (D3).
   */
  private async endProcessBetweenTurns(chat: LiveChat): Promise<void> {
    const proc = chat.proc;
    if (!chat.alive || !proc) return;
    const closed = once(proc, 'close');
    chat.session?.endInput();
    const gave = await Promise.race([closed.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 5000).unref())]);
    if (!gave) {
      proc.kill('SIGTERM');
      await closed;
    }
  }

  /**
   * Sets the account the chat's next execution runs on and records the move (decision 6 of
   * chat-account-switch). A chat at its limit is no longer at it: the limit was the account's, and
   * the next turn runs on another one. Before 2026-11-07 the flags stayed until the next spawn, so
   * `atLimit` kept saying so and the web compared accounts to hide the banner (R11). The execution
   * keeps why it ended, which the rotation reads back after a restart (`limitedTail`).
   */
  private moveTo(chat: LiveChat, to: string, actor: string, reason: 'person' | 'rule' = 'person', data: Record<string, unknown> = {}): void {
    const from = chat.account;
    this.keepLimitCause(chat);
    chat.rateLimited = false;
    chat.authFailed = false;
    chat.limitRequested = false;
    chat.pendingAccount = null;
    chat.account = to;
    chat.forcedAccount = to;
    chat.forcedReason = 'person';
    // A chat started on an account keeps its pin semantics, on the new account
    if (chat.opts.account) chat.opts.account = to;
    this.persist(chat);
    try {
      this.db.appendRotationEvent({ ts: new Date().toISOString(), event: 'switch', from, to, reason, detail: chat.name, data: { chatId: chat.id, actor, ...data } });
    } catch {
      // A closed database (shutting down) is not the switch's to report
    }
    this.bus?.emit({ type: 'account.switched', title: `${chat.name} moves from ${from ?? DEFAULT_ID} to ${to}`, from, to, reason });
    const said =
      reason === 'rule'
        ? `Moved to account ${to}: the rule of this chat's project does not allow account ${from ?? DEFAULT_ID}.`
        : data.once === true
          ? `Switched to account ${to} for one turn, outside the rule of this chat's project; the chat goes back to an account the rule allows when the turn ends.`
          : `Switched to account ${to}.`;
    this.notice(chat.id, said, { account: to, from, reason });
  }

  /**
   * A replay clears the limit flags before it stops the process that is still on its way out, and
   * `finalize` reads those flags to record why the execution ended. Stamp the cause on the execution
   * first, or the account that hit its limit is lost from `limitedTail` after a restart.
   */
  private keepLimitCause(chat: LiveChat): void {
    if (chat.rateLimited && chat.execution && !chat.execution.endedAt) {
      chat.execution.cause = chat.authFailed ? 'auth' : 'rate-limit';
      if (!chat.authFailed) this.stampLimit(chat, chat.execution);
    }
  }

  /** The sessions' transcripts, once the chats were restored: the evidence of what the agent was given */
  private sessions: SessionStore | null = null;

  /**
   * Goes on with the turn that died against the limit, in the same chat and session: now, at the
   * reset, or on the account the rotation chose. What the session already holds is never sent again:
   * the agent would read it as a new request and answer it twice (owner's decision of 2026-12-19,
   * docs/decisions/limit-refusals-that-pass.md). It gets one sentence of Claudio's that says what
   * happened, and then only the messages that never reached it, once each and in order. A turn held
   * to a schema keeps its exact prompt (`replayExact`).
   */
  async replayLastTurn(id: string, account?: string, stored?: readonly LimitTurnMessage[]): Promise<boolean> {
    const chat = this.chats.get(id);
    if (!chat) return false;
    if (this.heldToSchema(id) && !chat.unwrittenTurn && (chat.lastUserTurn || stored?.length)) return this.replayExact(chat, account, stored);
    // Taken before anything changes: a resume the runtime refuses (run slots, memory) leaves the chat at its limit, as it was
    const before = this.limitStateOf(chat);
    const diedOn = chat.executions[chat.executions.length - 1]?.account ?? chat.account;
    const nudge = chat.authFailed ? SIGN_IN_CONTINUE_TEXT : account && account !== diedOn ? LIMIT_MOVED_TEXT : LIMIT_RESET_TEXT;
    // A restart forgot the turn; the wait's row kept it
    const ours = chat.lastUserTurn || chat.unwrittenTurn ? this.turnOf(chat) : null;
    if (account) chat.forcedAccount = account;
    this.keepLimitCause(chat);
    chat.rateLimited = false;
    chat.authFailed = false;
    chat.limitRequested = false;
    const waiting = new Set(chat.pending.keys());
    // A live process may hold state from before the reset: a respawn starts clean
    if (chat.alive) {
      const proc = chat.proc;
      chat.carrying = true;
      this.stop(id);
      if (proc) await once(proc, 'close');
    }
    // Looked at once the process is gone: until then it could still take a message it had queued
    const turn: readonly LimitTurnMessage[] = ours ? ours.map(limitMessageOf) : (stored ?? []);
    const held = await this.heldBySession(chat, turn);
    const missing = turn.filter((m, i) => !held[i] && !isLimitNudge(m));
    // Nothing to send means a turn with no message of ours, or one a restart forgot: the session goes on
    const goesOn = chat.unwrittenTurn || missing.length < turn.length || turn.length === 0;
    turn.forEach((message, i) => {
      if (!message.id) return;
      chat.pending.delete(message.id);
      // Taken with no read-back heard: its card has nothing left to wait for
      if (held[i] && !message.read && waiting.has(message.id)) chat.push({ kind: 'delivery', delivery: { id: message.id, state: 'delivered', source: message.source, at: now() } });
    });
    this.replaying.add(id);
    let sent = false;
    try {
      if (goesOn) {
        this.sendMessage(id, nudge, [], undefined, undefined, { source: 'claudio' });
        sent = true;
      }
      for (const message of missing) {
        // It never reached the agent, so it keeps the id the page knows it by, and the page hears it goes on
        if (message.id) this.carry(chat, { id: message.id, source: message.source });
        this.sendMessage(id, message.text, message.attachments, message.id, undefined, fromOf(message));
        sent = true;
      }
    } catch (error) {
      // Refused before anything went: the chat is at its limit as it was, and the next try has the same turn
      if (!sent) {
        this.restoreLimitState(chat, before, new Map());
        if (ours) chat.turnMessages = ours;
      }
      throw error;
    } finally {
      this.replaying.delete(id);
    }
    return true;
  }

  /** The messages of the turn under way or just over, with what the agent had not taken yet, in the order they were sent */
  private turnOf(chat: LiveChat): SentMessage[] {
    const byId = new Map<string, SentMessage>([...chat.pending.values()].map((m) => [m.id, m]));
    for (const message of chat.turnMessages) byId.set(message.id, message);
    return [...byId.values()].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
  }

  /**
   * Which messages of a turn the agent's session already holds: those it read back, and those its
   * transcript has (a CLI that reads nothing back, a read-back a restart missed). A transcript that
   * cannot be read adds nothing to what was read back.
   */
  private async heldBySession(chat: LiveChat, turn: readonly LimitTurnMessage[]): Promise<boolean[]> {
    if (!this.sessions || turn.every((m) => m.read)) return turn.map((m) => m.read === true);
    const written = await this.sessions.holdsMessages(chat.nativeId ?? chat.id, turn).catch(() => [] as boolean[]);
    return turn.map((m, i) => m.read === true || written[i] === true);
  }

  /**
   * The turn that died, sent again as it was: what a turn held to a JSON schema needs, whose starter
   * reads the answer to that exact prompt. Bounded by the replay count on an account it died on.
   */
  private async replayExact(chat: LiveChat, account?: string, stored?: readonly LimitTurnMessage[]): Promise<boolean> {
    const id = chat.id;
    const before = this.limitStateOf(chat);
    const ours = chat.lastUserTurn ? this.turnOf(chat) : null;
    // A move to another account is not the second failure the counter guards against: every account
    // the turn died on is no candidate for its next move (`chooseNext`), so a chain of moves ends by itself
    if (account) chat.forcedAccount = account;
    else if (chat.limitReplays >= MAX_LIMIT_REPLAYS) return false;
    else chat.limitReplays++;
    this.keepLimitCause(chat);
    chat.rateLimited = false;
    chat.authFailed = false;
    chat.limitRequested = false;
    const waiting = new Set(chat.pending.keys());
    if (chat.alive) {
      const proc = chat.proc;
      chat.carrying = true;
      this.stop(id);
      if (proc) await once(proc, 'close');
    }
    const held = new Map(chat.pending);
    chat.pending.clear();
    this.replaying.add(id);
    try {
      for (const message of ours ? ours.map(limitMessageOf) : (stored ?? [])) {
        // One that never reached the agent keeps the id the page knows it by, and the page hears it
        // goes on (`carried`); one the transcript already has goes again under an id of its own
        const keep = message.id !== undefined && waiting.has(message.id) ? message.id : undefined;
        if (keep) this.carry(chat, { id: keep, source: message.source });
        this.sendMessage(id, message.text, message.attachments, keep, undefined, fromOf(message));
      }
    } catch (error) {
      this.restoreLimitState(chat, before, held);
      throw error;
    } finally {
      this.replaying.delete(id);
    }
    return true;
  }

  /**
   * The turn a limit would continue now, each message with its id, its text and whether the agent
   * read it: what a wait keeps in its row, so that after a restart has emptied the chat's memory of
   * it, one that never reached the session can still be told from one that did, and sent. Null when
   * the chat has no message of ours to keep. A turn the agent opened itself goes first, as the
   * sentence that continues it.
   */
  limitTurnOf(id: string): LimitTurnMessage[] | null {
    const chat = this.chats.get(id);
    if (!chat || (!chat.lastUserTurn && !chat.unwrittenTurn)) return null;
    const turn = chat.unwrittenTurn ? this.turnOf(chat).filter((m) => !m.read) : this.turnOf(chat);
    if (turn.length === 0) return null;
    return [...(chat.unwrittenTurn ? [{ text: LIMIT_RESET_TEXT, attachments: [], source: 'claudio' as const, read: true }] : []), ...turn.map(limitMessageOf)];
  }

  /**
   * What a resume has to put back when the runtime refuses it, before it knows it was admitted: the
   * limit flags, the replay count and the account the move chose. The chat stays at its limit, and
   * the retry replays the turn it was, not the nudge.
   */
  private limitStateOf(chat: LiveChat) {
    return { rateLimited: chat.rateLimited, authFailed: chat.authFailed, limitRequested: chat.limitRequested, limitReplays: chat.limitReplays, forcedAccount: chat.forcedAccount };
  }

  private restoreLimitState(chat: LiveChat, before: ReturnType<ChatManager['limitStateOf']>, held: ReadonlyMap<string, PendingMessage>): void {
    Object.assign(chat, before);
    // A message the agent had not taken is still waiting for it
    for (const [messageId, message] of held) if (!chat.pending.has(messageId)) chat.pending.set(messageId, message);
  }

  /** A message that waited for a process this chat replaces goes on in the new one, under its own id: the page is told so. */
  private carry(chat: LiveChat, message: Pick<SentMessage, 'id' | 'source'>): void {
    chat.receipts.delete(message.id);
    chat.push({ kind: 'delivery', delivery: { id: message.id, state: 'carried', chatId: chat.id, source: message.source } });
  }

  /**
   * Goes on after a limit with a turn of the caller's instead of the one that died, counted as a
   * replay is: a workflow resumes its run from the cache, where replaying its lead's turn would launch
   * it again from nothing. What was still queued for the old process goes with it, after the
   * caller's turn and under the ids the page knows the messages by.
   */
  async replayWith(id: string, text: string, account?: string): Promise<boolean> {
    const chat = this.chats.get(id);
    if (!chat) return false;
    const before = this.limitStateOf(chat);
    if (account) chat.forcedAccount = account;
    else if (chat.limitReplays >= MAX_LIMIT_REPLAYS) return false;
    else chat.limitReplays++;
    this.keepLimitCause(chat);
    chat.rateLimited = false;
    chat.authFailed = false;
    chat.limitRequested = false;
    const waiting = [...chat.pending.values()];
    const held = new Map(chat.pending);
    if (chat.alive) {
      const proc = chat.proc;
      // Its messages go on in the next process: stopping this one loses none of them
      chat.carrying = true;
      this.stop(id);
      if (proc) await once(proc, 'close');
    }
    chat.pending.clear();
    this.replaying.add(id);
    try {
      this.sendMessage(id, text);
      for (const message of waiting) {
        this.carry(chat, message);
        this.sendMessage(id, message.text, message.attachments.map((a) => a.id), message.id, undefined, fromOf(message));
      }
    } catch (error) {
      this.restoreLimitState(chat, before, held);
      throw error;
    } finally {
      this.replaying.delete(id);
    }
    return true;
  }
}
