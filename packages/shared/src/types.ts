// Contract shared between core, API and UI.

import type { DashboardLayout } from './dashboard-layout.ts';
import type { Effort, EffortReason } from './effort.ts';
import type { EVAL_KINDS, EVAL_PRESSURES, EVAL_VARIANTS, EXPECTATION_KINDS_V2 } from './evals.ts';
import type { NotificationKind, NotificationLevel, NotificationPriority } from './notifications.ts';
import type { ToolRisk } from './tool-risk.ts';

// ---------- System ----------

export interface CliInfo {
  installed: boolean;
  version: string | null;
  path: string | null;
  error?: string;
}

/**
 * Which Claude Code the wrapper runs and whether a newer one exists. The check costs a registry
 * read, so it happens on demand or once a day, never on a page load: `checkedAt` says how old the
 * answer is.
 */
export interface CliVersionInfo {
  /** The CLI on the PATH, as it reports itself; null when it is not installed */
  current: string | null;
  /** The version the image pins, when it pins one */
  pinned: string | null;
  /** Newest published version; null when the check has never run or could not reach the registry */
  latest: string | null;
  checkedAt: string | null;
  /** `latest` is newer than `current`; false whenever either of them is unknown */
  updateAvailable: boolean;
  /** Why the last check failed (registry unreachable, unexpected answer); the previous `latest` is kept */
  error?: string;
  /** Where the CLI in use comes from: the image's pin, one installed in-app under `/data/cli`, or the PATH */
  source: 'image' | 'data' | 'path';
  /** Whether `POST /system/cli-version/install` may run here */
  installable: boolean;
  /** The in-app install, while one runs or after it failed; null where installing is not offered */
  install: { state: 'idle' | 'installing' | 'failed'; version: string | null; error: CliInstallError | null } | null;
}

/**
 * Why an in-app install of Claude Code failed or was refused. `download-interrupted`: the connection
 * kept dropping or stalling mid-download after every retry; `fetch-failed`: no usable answer at all.
 */
export type CliInstallError = 'fetch-failed' | 'download-interrupted' | 'integrity' | 'out-of-range' | 'not-newer' | 'version-mismatch' | 'disk';

/** What is live on this server, counted as the overview counts it: what a restart would stop */
export interface LiveWork {
  /** Chats working now */
  working: number;
  /** Chats waiting for a person (their CLI is running) */
  waiting: number;
  /** Orchestrations running */
  running: number;
  /** Terminals whose shell is running: a restart ends every one of them */
  terminals: number;
}

export type ServerUpdateState = 'idle' | 'downloading' | 'verifying' | 'ready' | 'scheduled' | 'restarting' | 'failed';
/** `download-interrupted`: the bundle's connection kept dropping or stalling after every retry (docs/updates.md) */
export type ServerUpdateError = 'fetch-failed' | 'download-interrupted' | 'bad-signature' | 'bad-manifest' | 'disk' | 'needs-image' | 'needs-shell';
/**
 * Why this server cannot update itself. `not-docker` means no launcher host at all, a source install
 * (the name is phase 1's); `no-launcher` a container or desktop install its launcher does not
 * supervise, or `CLAUDIO_SERVER_UPDATE=off`; `development` a desktop app run from a checkout.
 */
export type ServerUpdateUnsupported = 'not-docker' | 'no-launcher' | 'no-keys' | 'needs-auth' | 'read-only' | 'development';

/**
 * Why the newest release cannot be installed in-app, known before any download: `no-bundle`, it was
 * published without a signed server bundle; `unverified`, its manifest could not be fetched or does
 * not verify; `needs-image`/`needs-shell`, it needs a newer image or desktop app; `failed-before`,
 * it did not start here before.
 */
export type ServerUpdateBlocked = 'no-bundle' | 'needs-image' | 'needs-shell' | 'unverified' | 'failed-before';

/** The newest release as the last release check judged it, from its assets and signed manifest */
export interface ServerUpdateOffer {
  version: string;
  /** True only when a download can succeed: bundle, manifest and signature present, signed, made for this base */
  installable: boolean;
  /** Null when installable */
  blocked: ServerUpdateBlocked | null;
}

/**
 * Every `code` the update routes answer. A client shows each from its code, never from the `error`
 * text beside it.
 */
export type ServerUpdateRefusalCode =
  | 'update.needs-auth'
  | 'update.not-owner'
  | 'update.unsupported'
  | 'update.no-release'
  | 'update.busy'
  | 'update.not-ready'
  | 'update.not-overlay'
  | 'update.live-work'
  | 'update.needs-image'
  | 'update.needs-shell';

/** The desktop shell the server runs under, as the shell told it when it started the server */
export interface ShellInfo {
  version: string;
  package: 'appimage' | 'deb';
  /** sha256 over what only a new shell can change */
  shellInputs: string;
  /** The apt source is registered: apt updates the shell */
  aptManaged: boolean;
}

/**
 * Claudio updating itself (docs/plans/unified-updates.md): a signed bundle unpacked under
 * `<dataDir>/app/<version>`, which the host's launcher (the container's, or the desktop shell) boots
 * on trial and keeps once `/api/health` answers, or rolls back.
 */
export interface ServerUpdateStatus {
  /** Null when this server can update itself */
  unsupportedReason: ServerUpdateUnsupported | null;
  /** The base payload's version: baked in the image (`/app/image.json`) or bundled in the desktop shell */
  image: string;
  /** The version running now */
  running: string;
  /** `image` is the base payload on both hosts, `overlay` a bundle under `<dataDir>/app` */
  source: 'image' | 'overlay';
  state: ServerUpdateState;
  /** The version being downloaded, ready or scheduled */
  target: string | null;
  /** 0..1 while downloading */
  progress: number | null;
  error: ServerUpdateError | null;
  /** The newest release needs a newer image than this one */
  needsImage: { version: string; minImage: string } | null;
  lastRollback: { from: string; to: string; at: string } | null;
  /** What the base payload ships in: the image (`/app`) or the desktop shell (`<resources>`) */
  base: 'image' | 'shell';
  /** The desktop shell this server runs under; null outside the desktop */
  shell: ShellInfo | null;
  /** The newest release needs a newer desktop shell than this one */
  needsShell: { version: string; minShell: string } | null;
  /** The newest release newer than what runs, judged before a download is offered; null when there is none */
  offer: ServerUpdateOffer | null;
  /**
   * Running chats, subagents and orchestrations survive a restart on this server (parked processes
   * are on): only open terminals hold an update back
   */
  carriesWork: boolean;
}

/** `force` restarts over live work (the person was asked); `whenIdle` waits until nothing is live */
export interface ServerUpdateApplyRequest {
  force?: boolean;
  whenIdle?: boolean;
}

/**
 * The desktop app's package update through Claudio's root unit (docs/plans/remote-updates.md, D1, D3):
 * `unavailable`, no unit to start (not a `.deb` under the desktop app, or an older package);
 * `needs-login`, the unit is there but polkit refused the start (the `claudio-update` group is not in
 * effect yet); `installing`, the unit runs; `installed`, its last run installed a version this
 * process does not run yet; `up-to-date`, its last run found nothing newer, or what it installed
 * runs now; `failed`, its last run failed (`reason` says why); `idle`, it never ran here.
 */
export type DesktopUpdateState = 'unavailable' | 'needs-login' | 'idle' | 'installing' | 'installed' | 'up-to-date' | 'failed';

/**
 * Why the desktop update is in its state, as an i18n code: `update.unit-missing`, `update.needs-login`,
 * `update.apt-locked` (the package manager stayed busy), `update.apt-failed`, `update.source-missing`
 * (Claudio's apt source was removed, so there is no repository to update from), `update.start-limited`
 * (systemd refused the start: too many starts in ten minutes), `update.unit-failed` (systemd ended the
 * run before it could say why: a timeout, a signal, out of memory), `update.start-failed` (systemd did
 * not start the unit for another reason).
 */
export type DesktopUpdateReasonCode =
  | 'update.unit-missing'
  | 'update.needs-login'
  | 'update.apt-locked'
  | 'update.apt-failed'
  | 'update.source-missing'
  | 'update.start-limited'
  | 'update.unit-failed'
  | 'update.start-failed';

export interface DesktopUpdateStatus {
  state: DesktopUpdateState;
  /** The desktop app's version on disk now (`<resources>/shell.json`); `running` when it cannot be read */
  installed: string;
  /** The shell version this process started under; this server's own version outside the desktop app */
  running: string;
  /** The last run's versions, from the unit's status file */
  from: string | null;
  to: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /** `installed !== running`: a restart starts the version on disk */
  restartNeeded: boolean;
  reason?: { code: DesktopUpdateReasonCode };
}

/** `whenIdle` waits until no chat, orchestration or terminal is live, instead of refusing over them */
export interface RestartRequest {
  whenIdle?: boolean;
}

export interface RestartResult {
  scheduled: 'now' | 'when-idle';
}

/**
 * Every `code` the desktop update and restart routes answer besides the owner checks
 * (`update.needs-auth`, `update.not-owner`): a client shows each from its code.
 */
export type DesktopUpdateRefusalCode = 'update.unit-missing' | 'update.needs-login' | 'update.busy' | 'update.start-failed' | 'update.live-work' | 'update.no-shell';

/**
 * How this Claudio was installed, from `CLAUDIO_DISTRIBUTION`: what decides which way to update it
 * a client offers. `source` is a checkout run with pnpm, and whatever the variable does not name.
 */
export type ClaudioDistribution = 'docker' | 'appimage' | 'deb' | 'source';

export interface ClaudioReleaseInfo {
  /** The version this server runs */
  current: string;
  /** Newest published release, without the tag's `v`; null when the check has never succeeded */
  latest: string | null;
  publishedAt: string | null;
  /** The release's page on GitHub, with its notes */
  url: string | null;
  checkedAt: string | null;
  /** `latest` is newer than `current`; false while `latest` is unknown */
  updateAvailable: boolean;
  distribution: ClaudioDistribution;
  /** Why the last check failed (GitHub unreachable, unexpected answer); the previous `latest` is kept */
  error?: string;
}

/**
 * What a folder of the server sits on, read from the mounts the process sees. `persistent` is a
 * named volume, a bind mount or an orchestrator's claim: it outlives the container. The other three
 * do not: `anonymous` is a volume Docker made on its own (the image declares `VOLUME`, the command
 * did not name one), which the next `docker run` replaces with an empty one; `container` is the
 * container's own layer; `temporary` is memory or an emptyDir. `unknown` is a mount table that could
 * not be read or told apart.
 */
export type StorageKind = 'persistent' | 'anonymous' | 'container' | 'temporary' | 'unknown';

export interface StorageLocation {
  /** `config` is the Claude config dir (`~/.claude`), `data` the wrapper's state, `workspace` the projects */
  id: 'config' | 'data' | 'workspace';
  path: string;
  kind: StorageKind;
}

export interface StorageReport {
  distribution: ClaudioDistribution;
  /** Only a container can lose its folders to a recreate; elsewhere the list is empty */
  checked: boolean;
  locations: StorageLocation[];
  /** At least one folder will not survive replacing the container */
  atRisk: boolean;
}

/**
 * `wrapper-*`: configured through the API; `env-*`: passed through the container environment;
 */
export type TokenSource =
  | 'wrapper-oauth-token'
  | 'wrapper-api-key'
  | 'env-oauth-token'
  | 'env-api-key'
  | 'credentials-file'
  | 'none';

export interface AuthStatus {
  loggedIn: boolean;
  authMethod?: string;
  apiProvider?: string;
  email?: string;
  orgName?: string;
  subscriptionType?: string;
  tokenSource: TokenSource;
  error?: string;
  /**
   * The account new work would start on, which is not always the CLI's own login: a signed-out
   * default with a signed-in login account beside it still runs chats. Null when no account can take work
   */
  inUse: AccountInUse | null;
  /**
   * Why `inUse` is null: `signed-out` when no enabled account has a usable credential, `limit` when
   * one has and every such account is at its limit. Null while `inUse` is set. Absent on an old server.
   */
  inUseReason?: AccountInUseReason | null;
}

/** Why no account can take new work now. */
export type AccountInUseReason = 'signed-out' | 'limit';

/** A kernel pressure reading (PSI): the share of the last 10 s in which some or every task waited, in percent. */
export interface PressureReading {
  some10: number;
  full10: number;
}

/**
 * What the machine is doing now, read from `/proc`. A field the kernel does not expose here is null,
 * never zero: a zero would read as an idle machine. `admitting` is false while a new chat would be
 * refused for lack of memory, and `refusal` says why in words.
 */
export interface SystemLoad {
  cores: number;
  loadavg: [number, number, number] | null;
  memory: { totalMb: number; availableMb: number } | null;
  pressure: { cpu: PressureReading | null; memory: PressureReading | null; io: PressureReading | null };
  admitting: boolean;
  refusal: string | null;
  /** The admission limits in force, so a screen can draw the point where no chat starts */
  limits: { memoryPressure: number; memoryFloorMb: number };
}

/**
 * What one chat's process tree uses: the CLI and every process it started. `rssMb` is resident memory
 * summed over the tree and `cpuSeconds` the CPU time it has used so far; both are null where `/proc`
 * cannot say. CPU use over a window is the difference between two readings, never one reading.
 */
export interface ChatProcessUsage {
  chatId: string;
  pid: number;
  processes: number;
  rssMb: number | null;
  cpuSeconds: number | null;
}

export interface ProcessUsageReport {
  chats: ChatProcessUsage[];
  /** The processes of every chat, the CLIs included */
  processes: number;
  rssMb: number | null;
}

/**
 * One reading of the machine as the sampler stored it, once a minute (docs/resource-control.md). A
 * figure the kernel did not give is null, never zero. In a bucketed answer the load, pressures, chats
 * and resident memory are the largest of the bucket and `availableMb` the smallest: a chart of a
 * quiet hour should still show the minute that was not.
 */
export interface SystemSample {
  /** When it was read, ISO 8601 */
  at: string;
  /** The one-minute load average */
  load1: number | null;
  totalMb: number | null;
  availableMb: number | null;
  /** PSI `some10` of each resource, in percent */
  cpuSome10: number | null;
  memorySome10: number | null;
  ioSome10: number | null;
  /** Chats alive, and the resident memory of their process trees */
  chats: number;
  rssMb: number | null;
  /** Whether a new chat would have been admitted */
  admitting: boolean;
}

/**
 * What a server registers and starts, from `CLAUDIO_PROFILE`: `full` is the app; `headless` is an
 * AI backend for one project, serving only the API routes such a client calls
 * (docs/plans/headless-image.md, D1 and D2).
 */
export type ServerProfile = 'full' | 'headless';

/** Why a server is not ready to run a chat (`GET /api/ready`) */
export type ReadyReason = 'cli-missing' | 'signed-out' | 'sign-in-expired' | 'starting';

/** `GET /api/ready`: 200 when ready, 503 with the reason otherwise. Says nothing more about the account */
export interface ReadyStatus {
  ready: boolean;
  reason?: ReadyReason;
}

export interface SystemInfo {
  /** What this server registers and starts */
  profile: ServerProfile;
  cli: CliInfo;
  auth: AuthStatus;
  configDir: string;
  workspaceDir: string;
  defaultPermissionMode: PermissionMode;
  /** What `--model` may be given, as the CLI offers it to the account in use */
  models: ModelOption[];
  /** Claudio's own version */
  version: string;
  uptimeSec: number;
}

/** One choice for `--model`. */
export interface ModelOption {
  /** What the flag takes: an alias (`opus`) or a model's full name (`claude-fable-5-1[1m]`) */
  value: string;
  /**
   * The model ids an alias stands for, as chats that ran on it reported them (`claude-sonnet-5` for
   * `sonnet`). Suggestions, moves and accepted mappings carry the id, the catalogue lists the alias:
   * match a row on its `value` or on any of its `ids`. Absent where the value is already the id.
   */
  ids?: string[];
  /**
   * What the CLI calls it, where it says so; for an alias, the name of the model a chat started on
   * it reported in its `system/init` event ("Sonnet 5" for `claude-sonnet-5`), once one has
   */
  label?: string;
  /** The line the CLI shows under it */
  description?: string;
  /** The CLI names it but cannot run it (it is too old for it, say); `description` says why */
  disabled?: boolean;
  /** How capable it is among its provider's models, where the provider says; a model with no rank has none */
  tier?: ModelTier;
  /** The concrete model id behind `value` (`claude-opus-5-5` for `opus`), as the CLI's `initialize` reports it */
  resolvedModel?: string;
  /** Whether the model takes an effort level at all */
  supportsEffort?: boolean;
  /** The effort levels it takes (`low`, `medium`, `high`, `xhigh`, `max`); only these are offered for it */
  supportedEffortLevels?: string[];
}

/**
 * A model standing in for another on an account that lacks the first (stage A2). Nothing swaps a
 * model silently: a person accepts each pair, and `origin` says whether they wrote it or accepted
 * a suggestion.
 */
export interface ModelFallback {
  /** The model the chat runs on: an alias or an id, matched like `ModelOption.value` */
  from: string;
  /** The model that runs instead */
  to: string;
  origin: 'user' | 'suggestion';
  /** ISO time it was accepted */
  at: string;
}

/** The body of `PUT /accounts/model-fallbacks`: the whole list, as settings documents are written. */
export interface ModelFallbacksRequest {
  fallbacks: Array<Pick<ModelFallback, 'from' | 'to'> & Partial<Pick<ModelFallback, 'origin'>>>;
}

/** The body of `POST /accounts/model-fallbacks/suggest`: the model no account with headroom can run. */
export interface ModelFallbackSuggestRequest {
  model: string;
}

/**
 * What `account.model-fallback` proposed for a model. `candidates` are the models the accounts
 * with headroom offer, the same line first and then the tier below; `suggestion` is the one the
 * point picked, null when it is off, unavailable or answered `none`. Nothing is saved: the person
 * accepts it with `PUT /accounts/model-fallbacks` and `origin: 'suggestion'`.
 */
export interface ModelFallbackSuggestion {
  model: string;
  candidates: ModelOption[];
  suggestion: string | null;
  confidence: number | null;
  decisionId: string | null;
}

/** A provider's models by how fast or how strong they are; what model mapping across providers builds on. */
export type ModelTier = 'fast' | 'balanced' | 'strong';

export interface RateLimitWindow {
  utilization: number;
  resetsAt: number;
}

export interface RateLimitInfo {
  status: string;
  rateLimitType?: string;
  resetsAt?: number;
  windows: Record<string, RateLimitWindow>;
  /** Use of the binding limit, 0..1, where the CLI says it beside the windows */
  utilization?: number;
  /** The highest threshold (0..1) the use has passed, which the CLI warns at */
  surpassedThreshold?: number;
  overageStatus?: string;
  isUsingOverage?: boolean;
  /** Unix seconds */
  overageResetsAt?: number;
  overageDisabledReason?: string;
  /** Documented on `allowed_warning` only (CLI 2.1.295+): whether the account has usage credits on */
  overageEnabled?: boolean;
  /** Documented (CLI 2.1.181+): `credits_required` on a rejection whose included usage is spent with no credits to cover it */
  errorCode?: string;
  observedAt: string;
}

// ---------- Transcripts (read from ~/.claude/projects) ----------

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  /** Metadata only: the bytes stay in the transcript or the upload store, never in a response */
  | { type: 'image'; mediaType: string; name?: string; uploadId?: string }
  | { type: 'document'; mediaType: string; name?: string; uploadId?: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError: boolean; detail?: ToolResultDetail; media?: ToolResultMedia[] };

/**
 * An image or a document a tool gave back beside its text (a `Read` of a screenshot or a PDF, an MCP
 * server's image): what it is and where it sits, never its bytes. `GET /chats/:id/media/:toolUseId/:index`
 * serves them.
 */
export interface ToolResultMedia {
  /** Its place among the items of the result's content, which is how the route names it */
  index: number;
  mediaType: string;
  sizeBytes: number;
}

/**
 * What the CLI recorded beside a tool result (`tool_use_result` on its stream, `toolUseResult` in
 * its transcript), kept only where it says something the result's text does not: the text stays
 * the record, this tells the page how to read it.
 */
export type ToolResultDetail =
  /** `Read`: the text is the file with `N\t` line prefixes */
  | { kind: 'file'; path: string; startLine: number; numLines: number; totalLines: number }
  /** `Edit`, `MultiEdit`, `Write`, `NotebookEdit`: the patch as unified text (`''` when the CLI kept none); `created` for a new file */
  | { kind: 'patch'; path: string; patch: string; created: boolean }
  /** `Bash`: the text is stdout; `backgroundTaskId` when the command was sent to the background */
  | { kind: 'command'; stderr: string; cwdReset: string | null; interrupted: boolean; backgroundTaskId: string | null }
  /** `Grep`, `Glob` */
  | { kind: 'matches'; mode: 'files' | 'content' | 'count'; total: number }
  /** `WebFetch` */
  | { kind: 'fetch'; status: number | null; bytes: number | null }
  /** `Agent`, `Task`: the CLI's id of the agent, which names its transcript and its `ChatSubagent` */
  | { kind: 'agent'; agentId: string; background: boolean; model: string | null }
  /** Anything else that was an object, when its JSON is under 8 000 characters */
  | { kind: 'data'; value: unknown };

/**
 * A file uploaded to attach to a message. Images and PDFs reach Claude as content blocks; any other
 * file by its path, which every run can read.
 */
export interface Attachment {
  id: string;
  name: string;
  mediaType: string;
  kind: 'image' | 'pdf' | 'file';
  sizeBytes: number;
  /** Absolute path on the machine the wrapper runs on */
  path: string;
  createdAt: string;
}

/**
 * An ephemeral copy of a source tree made from a `tar.gz` (docs/plans/headless-image.md, D7). A chat
 * names it by id; its folder is never returned, so nothing else can name it.
 */
export interface Workspace {
  /** `ws_` + random */
  id: string;
  source: 'url' | 'upload';
  /** The URL's host; never the URL, which carries the code host's short-lived token */
  host: string | null;
  /** Bytes extracted */
  bytes: number;
  /** Regular files extracted */
  files: number;
  createdAt: string;
  lastUsedAt: string;
  /** `lastUsedAt` plus the TTL: past it, and once its chats have ended, the workspace is removed */
  expiresAt: string;
  state: 'creating' | 'ready' | 'removing';
}

/** A link the archive held: workspaces take regular files and directories, and leave links out */
export interface WorkspaceSkippedEntry {
  /** Relative to the workspace, as the archive names it */
  path: string;
  kind: 'symbolic-link' | 'hard-link';
}

/** What `POST /api/workspaces` answers: the workspace, and what of the archive it left out */
export interface CreatedWorkspace extends Workspace {
  /** The links left out, the first 100 of them; never created, whatever they pointed at */
  skipped: WorkspaceSkippedEntry[];
  /** How many links the archive held, listed or not */
  skippedCount: number;
}

/** `POST /api/workspaces` with a JSON body: Claudio downloads the archive itself */
export interface CreateWorkspaceRequest {
  /** An `https` URL of a `tar.gz` on a host of `CLAUDIO_WORKSPACE_HOSTS` */
  url: string;
}

/** Why a workspace request was refused: the `code` of the error answer */
export type WorkspaceRefusalCode =
  | 'workspace-host-not-allowed'
  | 'workspace-address-blocked'
  | 'workspace-too-large'
  | 'workspace-bad-archive'
  | 'workspace-limit'
  | 'workspace-not-found'
  | 'workspace-expired'
  | 'workspace-download-failed'
  | 'workspace-timeout';

/**
 * What a confined API chat runs under, fixed when it is created and stored with it
 * (docs/plans/headless-image.md, D14): every chat of a headless Claudio, and every chat in a
 * workspace in any profile. Resume, fork and settings changes are not served for such a chat.
 */
export interface ApiChatPolicy {
  /** The workspace it runs in, null for one in a working directory */
  workspaceId: string | null;
  /** The declared Claude Code permission rules; the only tools it has (`--tools`) */
  allowedTools: string[];
  maxTurns: number | null;
  /** What it may spend; `CLAUDIO_CHAT_BUDGET_USD` when the request named none */
  maxBudgetUsd: number;
  /** It answers a JSON schema (`StructuredOutput`) */
  schema: boolean;
  /**
   * The Claude Code tools its process lists (`--tools`), on a `/v1` chat that is not confined: `[]`
   * when its request declared client tools with an explicit empty `X-Claudio-Allowed-Tools`, so a
   * client tool may share a built-in's name. Absent, the CLI lists its own.
   */
  builtinTools?: string[];
}

/**
 * Why a chat start was refused, beside the workspace codes: the `code` of the error answer.
 * `cwd-missing`: its working directory does not exist (D9). `policy-mismatch`: a continuation named
 * a confined chat with another policy than its own. `account-not-allowed`: the request pins an
 * account that the rule of the chat's project does not allow (409; the pin is refused, never allowed
 * to override the rule).
 */
export type ChatStartRefusalCode = 'cwd-missing' | 'policy-mismatch' | 'model-unknown' | 'agent-unknown' | 'account-not-allowed';

/**
 * Where a user-role line came from, as the CLI records it (the SDK's `SDKMessageOrigin`, plus the fields
 * the CLI writes). Absent on an entry means the person typed it.
 *
 * Recorded with CLI 2.1.319 (packages/core/test/fixtures/agent-messages): a message the lead sends a
 * subagent with `SendMessage` lands in the subagent's file as `coordinator` WITHOUT `plugin`; one a mod
 * sends with `$.session.send` carries the mod's name, which for Claudio's bridge is `claudio-bridge`.
 * So `coordinator` with no `plugin` is the lead's message, and with `plugin: 'claudio-bridge'` it is
 * Claudio's (a person's or an automatic one, told apart by the prefix: system-messages.ts).
 */
export type EntryOrigin =
  | { kind: 'human' }
  | {
      kind: 'peer';
      /** The sending agent's id */
      from: string;
      name?: string;
      /** The line is a subagent's final report handed back to the lead */
      handback?: boolean;
      /** For a hand-back: the report without the harness frame */
      handbackReportText?: string;
      /** The text as the sender wrote it, when the CLI recorded it apart from the frame */
      body?: string;
    }
  | { kind: 'coordinator'; plugin?: string }
  | { kind: 'task-notification' }
  | { kind: 'channel'; server: string };

export interface TranscriptEntry {
  uuid: string;
  role: 'user' | 'assistant';
  timestamp: string | null;
  model: string | null;
  /** Belongs to a subagent */
  isSidechain: boolean;
  parentToolUseId: string | null;
  blocks: ContentBlock[];
  /** Set on the CLI's compaction marker (`blocks` is empty) and on the summary it continued from; both have `role: 'user'` and are not the person's words */
  compaction?: TranscriptCompaction;
  /** Who wrote a user-role line, when the CLI says; absent for what the person typed */
  origin?: EntryOrigin;
}

/** How many transcript entries a window holds when the caller does not say. */
export const TRANSCRIPT_PAGE = 200;

/** The most a single page may carry, however large a `limit` asks for. */
export const TRANSCRIPT_PAGE_MAX = 1000;

/** The most hits one search returns; past it the newest ones are kept and `truncated` is set. */
export const TRANSCRIPT_SEARCH_MAX_HITS = 500;

/** One entry whose text contains the query. */
export interface TranscriptSearchHit {
  /** Index of the entry or event, in the same index space as `from` and `total` of a page */
  index: number;
  /** The text around the first match, whitespace collapsed */
  snippet: string;
  /** Where the match starts within `snippet` */
  start: number;
  /** Length of the match within `snippet` */
  length: number;
}

export interface TranscriptSearchResult {
  query: string;
  /** Hits in transcript order, oldest first: one per entry, however many times it matches */
  hits: TranscriptSearchHit[];
  /** Entries searched, the same `total` a page of the transcript reports */
  total: number;
  /** More entries matched than `hits` carries; the oldest ones were left out */
  truncated: boolean;
}

// ---------- Runs (`claude -p` processes managed by the wrapper) ----------

/** Every mode the CLI's `--permission-mode` takes: one list, so the API and the orchestrator cannot drift apart. */
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** What `--model` takes: an alias or a full id, `[1m]` variants included; nothing a shell or a flag could misread. */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,99}$/;

export type RunStatus = 'starting' | 'busy' | 'idle' | 'completed' | 'failed' | 'stopped';

/** Captured output of a background task, as the CLI wrote it. */
export interface BackgroundTaskOutput {
  taskId: string;
  /**
   * Without `offset`, the tail of the file (at most 64 KiB); with it, up to 64 KiB of what follows
   * that byte, so a longer gap takes several reads (`offset` < `bytes` means more is waiting)
   */
  output: string;
  /** `output` is the tail of a longer file, not its start. Never set on a read that resumed from `offset`. */
  truncated: boolean;
  /** Size of the output file in bytes */
  bytes: number;
  /** Byte position just after `output`: pass it back as `?offset=` to read only what came since */
  offset: number;
  /** The requested `offset` was past the end of the file (it was replaced), so `output` restarts from the tail */
  reset?: boolean;
}

/** Tokens counted in the four ways the API bills them. */
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  /** `input + output + cacheRead + cacheCreation` */
  total: number;
}

/**
 * Everything one subagent or workflow agent did, from the transcript and meta the CLI keeps for it
 * beside the session's transcript: what it was asked, how it went, and its whole conversation.
 */
export interface AgentTranscript {
  agentId: string;
  sessionId: string;
  kind: 'subagent' | 'workflow';
  /** The workflow run (`wf_…`) a workflow agent belongs to */
  workflowRunId: string | null;
  /** The CLI's `agentType` (`Explore`, `general-purpose`, `workflow-subagent`…) */
  subagentType: string | null;
  /** The description given at launch; a workflow agent's is its label */
  description: string | null;
  workflowPhase: string | null;
  /** Its first message: the prompt it was given */
  prompt: string | null;
  /** `stopped` when its session ended before the agent reported back; `waiting` when it ended its turn with background work of its own running */
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'stopped';
  background: boolean;
  /** When it was first launched */
  startedAt: string | null;
  endedAt: string | null;
  /** Time it was active, over all its runs; the current run's elapsed time is `runs` against the clock */
  durationMs: number | null;
  /** Every stretch it worked, oldest first; empty for a workflow agent */
  runs: ChatBranchRun[];
  lastActivityAt: string | null;
  /** The model its own messages ran on; until it has written one, the model its launch asked for; null when neither says */
  model: string | null;
  /** The effort its launch named; null when it named none (the CLI reports none of its own) */
  effort?: string | null;
  usage: TokenUsage;
  toolCalls: number;
  cwd: string | null;
  /** Text of the agent's last assistant message: what it reported back */
  result: string | null;
  /** Entries of the transcript, from index `from` on (all of it unless `?after=` asked for a tail) */
  entries: TranscriptEntry[];
  /** Index of the first entry returned */
  from: number;
  /** Entries in the whole transcript: pass it back as `?after=` to read only what was appended */
  total: number;
  /** Background tasks this agent launched, where the transcripts say so (subagents only) */
  tasks: ChatBackgroundTask[];
}

/** A saved workflow the Workflow tool can run by name, from a `.claude/workflows/` directory. */
export interface WorkflowDefinition {
  name: string;
  description: string | null;
  /** `project` from the directory's `.claude/workflows/`, `user` from `~/.claude/workflows/` */
  scope: 'project' | 'user';
  path: string;
}

/** Starts a chat that runs a saved workflow. */
export interface RunWorkflowRequest {
  name: string;
  /** Project to run it in; its `.claude/workflows/` must hold it unless it is a user workflow */
  cwd?: string;
  /** Handed to the script as its `args` */
  args?: string;
  model?: string;
  /** Absent takes the recommendation for the model (`chat`) */
  effort?: Effort;
}

/**
 * `partial` events are ephemeral: they carry the block being streamed (the first one of a block, and
 * the first a subscriber receives, all the text so far in `text`; the rest only what is new, in
 * `append`, with where it starts in `at`), reuse the seq of the last stored event, are never buffered or replayed, and are
 * superseded by the next `message` event.
 */
export type RunEventKind = 'message' | 'init' | 'result' | 'task' | 'status' | 'stderr' | 'notice' | 'other' | 'partial' | 'delivery' | 'guard';

export interface RunEvent {
  seq: number;
  ts: string;
  kind: RunEventKind;
  /** For `message` events */
  entry?: TranscriptEntry;
  /** For `status` events */
  status?: RunStatus;
  /** For `partial`, `result`, `stderr`, `notice` and `other` events; for `other`, a stdout line the driver could not read */
  text?: string;
  /** For `partial` events: which kind of block is streaming */
  block?: 'text' | 'thinking';
  /** For `partial` events after the first of a block: text to append at `at` (the length the client must hold) */
  append?: string;
  at?: number;
  /** For `init` events, in the provider's neutral words */
  init?: RunInit;
  /** For `result` events */
  outcome?: RunOutcome;
  /** For `task` events */
  task?: RunTaskChange;
  /** For `notice` events only: Claudio's own words, never a provider's */
  data?: Record<string, unknown>;
  /** For `delivery` events: what became of one message the person sent */
  delivery?: MessageDelivery;
  /** For `guard` events: what the guard said about one tool call, so a live viewer can show a block without polling */
  guard?: RunGuardEvent;
}

/**
 * Who a message written into a chat comes from. `person`: someone typed it (a message, a hint from
 * the page). `supervisor`: the Supervisor sent it on its own, as a hint. `claudio`: Claudio wrote it
 * for its own reasons, such as telling the agent a command was cancelled. `agent`: another agent sent
 * it over the mesh, from another person or another of the person's devices; who exactly is read from
 * Claudio's record of it, keyed by the message's id, never from its text (docs/mesh-coordination.md).
 * Only a person's message is the person's to hurry ("Send now"); the others are notices.
 */
export type ChatMessageSource = 'person' | 'supervisor' | 'claudio' | 'agent';

/**
 * Why a message ended `undelivered`, for the page to act on. `cancelled`: withdrawn from the agent's
 * queue before it read it (`DELETE /chats/:id/messages/:messageId`). `not-read`: the agent went on
 * without it: its queue no longer held it after an interrupt or a result, and it never read it back.
 */
export type MessageUndeliveredReason = 'cancelled' | 'not-read' | 'bridge-unavailable' | 'agent-stopped';

/**
 * What became of one message sent to a chat, by its id (docs/chat-delivery.md). `delivered`: the
 * agent took it, into the running turn or as a turn of its own, at `at`. `undelivered`: its process
 * went away first, the one that should have read it could not start, the agent went on without it
 * (`reason: 'not-read'`) or it was withdrawn (`reason: 'cancelled'`); for a message to one subagent also
 * `bridge-unavailable` (the chat's bridge did not poll) and `agent-stopped`; `message` carries it, so the
 * page can hand it back. `carried`: a move or a limit replay sent it on, to `chatId` (this chat on a
 * replay), under the same id.
 */
export interface MessageDelivery {
  id: string;
  state: 'delivered' | 'undelivered' | 'carried';
  message?: ChatPendingMessage;
  chatId?: string;
  /** Who the message comes from; absent on events streamed before it was recorded, which were a person's */
  source?: ChatMessageSource;
  /** For `undelivered`, when the page has something to do about it besides showing the sentence of `message.reason` */
  reason?: MessageUndeliveredReason;
  /** For `delivered`: when the agent took it, which for a message read mid-turn is later than when it was sent */
  at?: string;
  /** Set when the message was written to one subagent and not to the lead */
  to?: { agentId: string };
}

/** A file sent with a message, as the page shows it: no path on the server's disk. */
export type ChatPendingAttachment = Pick<Attachment, 'id' | 'name' | 'mediaType' | 'kind' | 'sizeBytes'>;

/**
 * The call the agent's turn is inside of, which it reads no message before it returns: a foreground
 * agent (`Agent`, `Task`) or a command. It can be sent to the background
 * (`POST /chats/:id/commands/:toolUseId/background`), which returns it at once and lets the message in.
 */
export interface ChatPendingBlocker {
  toolUseId: string;
  /** The tool, as the agent names it: `Agent`, `Task`, `Bash` */
  name: string;
  /** What it does, in the agent's words: the agent's description, or the command */
  description?: string;
}

/**
 * A message the agent has not taken yet, or one it never will. `written`: in the agent's own queue,
 * read at its next tool boundary or as its next turn. `held`: waiting for the process that replaces
 * one on its way out. `undelivered`: lost on the way, with `reason`.
 */
export interface ChatPendingMessage {
  id: string;
  /** The words, without the framing Claudio wraps around a hint or a notice for the agent */
  text: string;
  attachments: ChatPendingAttachment[];
  state: 'written' | 'held' | 'undelivered';
  sentAt: string;
  reason?: string;
  /** For a message to one subagent that is `undelivered`: why, as a code the page can act on */
  reasonCode?: MessageUndeliveredReason;
  /** Who it comes from; `person` for a message stored before it was recorded */
  source: ChatMessageSource;
  /** On a `written` message, while the turn waits on a foreground call the agent will not read it before */
  blockedBy?: ChatPendingBlocker;
  /** Set when the message goes straight to one subagent; the chat's own queue leaves those out */
  to?: { agentId: string };
}

/** `POST /chats/:id/subagents/:agentId/messages`: a person's words for one subagent. */
export interface SubagentMessageRequest {
  text: string;
  /**
   * `lead`: the words go to the chat's lead, framed as a message it must pass on to this subagent with
   * `SendMessage`, for when the chat's bridge cannot carry them straight. The lead then sees them.
   */
  via?: 'lead';
}

/** The answer to it: the message's id and where it stands; through the lead, the id of the lead's message. */
export interface SubagentMessageReceipt {
  id: string;
  state: ChatPendingMessage['state'];
}

/** `GET /chats/:id/bridge/next`: what the chat's bridge mod must deliver now, in order. */
export interface BridgeNextResponse {
  messages: { id: string; agentId: string; text: string }[];
}

/** `POST /chats/:id/bridge/:messageId`: what `$.session.send` answered. */
export interface BridgeReport {
  isDelivered: boolean;
  /** The CLI's reason when it did not deliver */
  reason?: string;
}

/** What a session reports about itself when it starts. */
export interface RunInit {
  sessionId: string;
  model: string;
  cwd: string;
  permissionMode: string;
  /** The names of the tools the session has, as the provider calls them */
  tools: string[];
  mcpServers: Array<{ name: string; status: string }>;
}

/** How a turn ended. */
export interface RunOutcome {
  isError: boolean;
  turns: number;
  durationMs: number;
  costUsd: number;
  structuredOutput?: unknown;
  permissionDenials: Array<{ toolName: string; toolUseId: string }>;
  /**
   * Why a failed result is not one to try again blindly: the budget ran out, the account hit its
   * limit or someone stopped it.
   */
  cause?: 'budget' | 'rate-limit' | 'stopped';
  /**
   * The provider's own word for how the turn ended, when it gave one (Claude Code's result `subtype`:
   * `success`, `error_max_turns`, `error_max_budget_usd`…). `/v1` names a turn that ended without its
   * answer from it (D16 of docs/plans/headless-image.md).
   */
  subtype?: string;
  /** The main agent's last stop reason in the turn (`end_turn`, `tool_use`, `max_tokens`…), when the provider said */
  stopReason?: string;
}

/** A background task starting, moving or ending, or the whole list being replaced. */
export interface RunTaskChange {
  /** Absent for a change of the whole list */
  taskId?: string;
  change: 'started' | 'updated' | 'progress' | 'ended' | 'listed';
  taskKind: 'command' | 'agent' | 'workflow' | 'other';
  status?: string;
  description?: string;
  summary?: string;
}

// ---------- Chats, executions and projects (Claudio's own model) ----------
//
// What the web and the API speak. Nothing here exists because the Claude Code CLI happens to write
// it that way: the CLI's facts are translated in `packages/core` (`chat-model.ts`, `usage.ts`) and
// stop there.

/** What is happening in a chat right now, whoever is driving it. */
export type ChatState = 'working' | 'waiting' | 'idle';

/**
 * What a person can do with a chat right now, and why not when they cannot. Where the chat was born
 * says nothing about this: an `external` chat nobody holds is `resumable`.
 *
 * `readOnly` always says why in words a person reads, and names the one way forward:
 * `fork` continues in a copy, `hint` (a task that is still running) sends the worker a nudge from
 * the orchestration board without typing into its conversation.
 */
export type ChatControl =
  | { mode: 'interactive' }
  | { mode: 'resumable' }
  | { mode: 'readOnly'; reason: string; action: 'fork' | 'hint' };

/**
 * Where a chat was born. Never changes, even when resuming adopts the chat. `api`: a request to the
 * OpenAI-compatible surface (`POST /v1/chat/completions`) started it; like `internal` and the
 * workers, it is left out of the chat lists unless asked for, and it expires with its conversation.
 */
export type ChatOrigin = 'claudio' | 'external' | 'orchestration' | 'internal' | 'api';

/** How an execution ended. `interrupted`: its process was lost (the wrapper restarted or crashed) rather than stopped or finished. */
export type ExecutionOutcome = 'completed' | 'failed' | 'stopped' | 'interrupted';

/** Tokens counted the four ways the API bills them, for one model. */
export interface ChatModelTokens extends TokenUsage {
  /** Model id, variant suffix included; null for messages that did not say */
  model: string | null;
}

/** One stretch of a chat during which Claudio had a process working on it; a chat has several and at most one is live. */
export interface Execution {
  id: string;
  startedAt: string;
  /** Null while it is live */
  endedAt: string | null;
  /** Null while it is live */
  outcome: ExecutionOutcome | null;
  /** Why it failed, when it did */
  error: string | null;
  /**
   * `rate-limit` when the turn died on its account's limit, as the CLI reported it in data (a
   * rejected `rate_limit_event`, or a result with a 429); absent otherwise and on an execution
   * recorded before it was kept. The error's wording is never read for it. `auth` when it died on
   * its account's sign-in (a result with a 401): the account is marked signed out, which is what the
   * rotation passes over, so it does not count among the accounts a limit passed over.
   */
  cause?: 'rate-limit' | 'auth';
  /**
   * With `cause: 'rate-limit'`: when the account the turn died on gives its limit back (ISO), as far
   * as the chat knew when the turn ended. A chat restored after a restart waits for it, and a failure
   * stops counting against the account once it has passed. Absent when none was known (a bare 429).
   */
  limitResetsAt?: string;
  permissionMode: PermissionMode;
  model: string | null;
  /** Id of the {@link Account} its process ran on; null or absent for one recorded before accounts, or run on the CLI's own default login */
  account?: string | null;
  /** The effort its process was started with; absent when none was passed (the CLI's default, or a provider without effort) and on an execution recorded before it was kept */
  effort?: Effort | null;
  /** Ceiling on what it could spend */
  maxBudgetUsd: number | null;
  /** Null when the CLI reported none: cost is only known for what Claudio launched */
  costUsd: number | null;
  /**
   * What the CLI reported per model (`modelUsage[model].costUSD`), the only honest split of
   * `costUsd`: absent on an execution recorded before Claudio kept it or one the CLI reported none for.
   */
  modelCosts?: Record<string, number>;
  tokens: TokenUsage;
  turns: number;
  /**
   * What its process was started for, as the spend ledger reads it: `person` when a person's chat ran
   * it. A restart reads it to tell a person's cut turn, which goes on by itself, from automated work,
   * whose owner continues it (docs/plans/survive-restarts.md, D7). Absent on one recorded before it was kept.
   */
  purpose?: SpendPurpose;
  /**
   * The lead was on a turn when Claudio last wrote this down. A process outlives its turns, so an
   * execution a restart closed was cut mid-turn only when this is true; one that sat idle waiting for
   * the person was not, and nothing continues it (docs/plans/survive-restarts.md). Absent on one
   * recorded before it was kept.
   */
  turnOpen?: boolean;
}

/** From here on the CLI is close enough to compacting that a person should know before it happens. */
export const CONTEXT_WARN = 0.6;
export const CONTEXT_FULL = 0.75;

/** How full the conversation is, as of its last response. */
export interface ChatContext {
  /** Tokens the last response read: `input + cache`. A snapshot, so compaction shows as a drop. */
  used: number;
  /** The model's context window; null when the model is not known, so no percentage is invented */
  window: number | null;
  /** Set only while the newest compaction boundary is later than the last main response: the meter shows `postTokens` at once instead of waiting for the next response */
  compactedSince?: { at: string; trigger: 'manual' | 'auto'; preTokens: number; postTokens: number | null };
}

// ---------------------------------------------------------------------------
// Context control (docs/plans/context-control.md)
// ---------------------------------------------------------------------------

/** A share of the window above which a chat's MCP servers deserve a look */
export const MCP_SHARE_WARN = 0.2;
/** More MCP tools than this in the window, and the model's choice of tool gets worse (ECC's rule of thumb) */
export const MCP_TOOLS_WARN = 80;
/** The person's focus line for a compaction: one or two sentences, never a document */
export const COMPACT_FOCUS_MAX = 500;
/** The flow's code-side gate for `context.compact`: below this share nothing is asked */
export const FLOW_COMPACT_MIN_SHARE = 0.6;

/** How the CLI classifies a row of its breakdown; math uses this, never the row's English name */
export type ContextCategoryKind = 'used' | 'free' | 'buffer' | 'deferred';

/**
 * The names Claudio knows how to translate; anything else is shown as the CLI wrote it. The list is
 * the names recorded from Claude Code 2.1.300 (recordings/c0-NOTES.md, F3): there is no row for slash
 * commands, which the CLI reports as an object and not as a category.
 */
export type ContextCategoryKey =
  | 'system-prompt' | 'system-tools' | 'system-tools-deferred' | 'mcp-tools' | 'mcp-tools-deferred'
  | 'custom-agents' | 'memory-files' | 'skills' | 'messages' | 'free-space' | 'autocompact-buffer';

export interface ContextCategory {
  /** The CLI's own label */
  name: string;
  key: ContextCategoryKey | null;
  kind: ContextCategoryKind;
  tokens: number;
}

export interface ContextMcpServerWeight {
  /** `serverName` as the CLI reports it, which is what `PUT /chats/:id/mcp/:name` takes */
  server: string;
  tools: number;
  /** Tools whose schema sits in the window now; a deferred tool costs nothing until it is loaded */
  loadedTools: number;
  tokens: number;
}

export type ContextMcpWarning = 'many-tools' | 'large-share';

export interface ContextBreakdown {
  model: string;
  totalTokens: number;
  /** What the share is measured against: the CLI's compaction window, which can be smaller than the model's */
  rawMaxTokens: number;
  maxTokens: number;
  /** As the CLI rounds it; may pass 100 */
  percentage: number;
  autoCompact: { enabled: boolean; thresholdTokens: number | null };
  /** `totalTokens - rawMaxTokens` when positive, else null */
  overBy: number | null;
  /** Rows with zero tokens are dropped here, as the CLI's own renderer does */
  categories: ContextCategory[];
  /** Per server, most tokens first; never per tool, which can be hundreds of rows */
  mcp: { servers: ContextMcpServerWeight[]; loadedTools: number; tokens: number; share: number; warnings: ContextMcpWarning[] };
  memoryFiles: Array<{ path: string; type: string; tokens: number }>;
  agents: Array<{ name: string; source: string; tokens: number }>;
  skills: { total: number; included: number; tokens: number } | null;
  slashCommands: { total: number; included: number; tokens: number } | null;
  messages: { toolCalls: number; toolResults: number; attachments: number; assistant: number; user: number; other: number } | null;
}

export type ContextDetail = 'summary' | 'full';
/** Why there is no breakdown; the transcript's snapshot is still there */
export type ContextUnreported = 'no-process' | 'unsupported' | 'timeout' | 'refused';

/** `GET /chats/:id/context` */
export interface ChatContextUsage {
  /** A process of this Claudio runs the chat */
  live: boolean;
  unreported: ContextUnreported | null;
  detail: ContextDetail | null;
  observedAt: string;
  /** From the transcript, always: what the meters show */
  snapshot: ChatContext | null;
  breakdown: ContextBreakdown | null;
}

export type CompactionOrigin = 'person' | 'typed' | 'flow' | 'cli';
export type CompactionState = 'requested' | 'running' | 'done' | 'failed' | 'cancelled';
export type CompactionFailure = 'cli' | 'interrupted' | 'stopped' | 'process-ended' | 'limit' | 'budget' | 'lost' | 'not-started';

export interface ChatCompaction {
  id: string;
  chatId: string;
  origin: CompactionOrigin;
  state: CompactionState;
  /** The CLI's word, once its boundary is seen */
  trigger: 'manual' | 'auto' | null;
  /** The person's words, as written */
  focus: string | null;
  /** The summary was asked for in the session-note shape */
  structuredNote: boolean;
  flowRunId: string | null;
  preTokens: number | null;
  postTokens: number | null;
  durationMs: number | null;
  /** What the CLI reported for the turn; null when it reported none (never estimated) */
  costUsd: number | null;
  failure: CompactionFailure | null;
  /** The CLI's text for a failure, or Claudio's for one the CLI did not explain */
  error: string | null;
  boundaryUuid: string | null;
  noteId: string | null;
  requestedAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** `POST /chats/:id/compact` */
export interface CompactChatRequest {
  focus?: string;
  /** Defaults to true */
  structuredNote?: boolean;
}

/** Why Compact now is not offered; the same codes the 409 carries as `code` */
export type CompactRefusal =
  | 'busy' | 'waiting' | 'open' | 'read-only' | 'housekeeping' | 'at-limit' | 'run' | 'unsupported' | 'no-history';

export interface ChatCompactAvailability {
  available: boolean;
  refusal: CompactRefusal | null;
  /** The open compaction or note turn, while there is one */
  open: ChatCompaction | null;
}

/** A compaction as the transcript records it: the CLI's marker, or the summary it continued from */
export interface TranscriptCompaction {
  part: 'boundary' | 'summary';
  trigger: 'manual' | 'auto' | null;
  preTokens: number | null;
  postTokens: number | null;
  durationMs: number | null;
}

export type SessionNoteSection = 'goal' | 'done' | 'failed' | 'not-tried' | 'files' | 'next';
export type ChatNoteSource = 'compaction' | 'agent' | 'summary';
export type ChatNoteState = 'pending' | 'ready' | 'failed';

export interface ChatSessionNote {
  id: string;
  chatId: string;
  /** `compaction`: kept from a structured compaction; `agent`: asked for with no compaction; `summary`: a person saved a summary */
  source: ChatNoteSource;
  state: ChatNoteState;
  /** Markdown, as Claude wrote it; null while pending */
  text: string | null;
  /** The headings it was asked for, when they were all found; null otherwise */
  sections: Partial<Record<SessionNoteSection, string>> | null;
  compactionId: string | null;
  /** The transcript entry it came from */
  entryUuid: string | null;
  error: string | null;
  createdAt: string;
  readyAt: string | null;
}

/** `POST /chats/:id/notes` */
export type CreateChatNoteRequest = { from: 'agent' } | { from: 'summary'; entryUuid: string };

/** How worrying a signal is. */
export type HealthLevel = 'ok' | 'warn' | 'bad';

/**
 * What a signal noticed. Only what Claudio can tell from what it already receives is here: a command
 * that runs far longer than it should, a chat that has gone quiet while it should be working, and
 * facts of the chat itself (how its last execution ended, that it waits for a person, that its
 * context is nearly full, that a branch failed).
 *
 * The second group comes from docs/plans/agent-observability.md and is about a worker that is busy
 * without getting anywhere: the same tool call over and over (`repeat-stall`), no commit and no
 * file touched for a long stretch (`no-progress`), the same few steps in a cycle (`loop`), a test
 * edited so that it stops asserting what it asserted (`weakened-test`), and the ceiling of
 * {@link TaskLimits} coming close (`budget`).
 */
export type HealthSignalKind =
  | 'hung-command'
  | 'silence'
  | 'last-execution'
  | 'waiting'
  | 'context'
  | 'branches'
  | 'repeat-stall'
  | 'no-progress'
  | 'loop'
  | 'weakened-test'
  | 'budget'
  | 'guard-blocked'
  | 'guard-missing';

export interface HealthSignal {
  kind: HealthSignalKind;
  /** Never `ok`: a signal that fired is a warning or a problem */
  level: Exclude<HealthLevel, 'ok'>;
  /** One line a person reads, with the figures that made it fire */
  reason: string;
  /**
   * Stable key of `reason`, so a client can say it in its own language; the English stays in
   * `reason` for readers that do not translate. See {@link Localized} for the shape this follows.
   */
  reasonCode?: string;
  /** Stable key of `hint`, the same way */
  hintCode?: string;
  /** The figures `reason` and `hint` were built from: the command, the minutes, the file, the count */
  params?: LocalizedParams;
  /** When the condition started, for the signals that measure a stretch of time */
  since?: string;
  /** What made it fire, when the line is not enough: the command, the file, the figures */
  detail?: string;
  /**
   * Text the panel prefills the hint box with. Claudio writes it, not the model: a suggestion per
   * signal is worth more than an empty box to someone who has just been told a worker is stuck.
   */
  hint?: string;
  /** The tool call to cancel, when the signal is about one command that is still running */
  toolUseId?: string;
  /**
   * The subagent that made the call the signal is about; absent when the lead made it. The CLI has
   * no documented way to write to one subagent, so a hint about it goes to the lead, which relays it
   * or stops the agent (docs/decision-engine.md, "The Supervisor").
   */
  agent?: HealthSignalAgent;
}

/** The subagent a health signal is about: the lead's `Agent` call that launched it, and what that call said. */
export interface HealthSignalAgent {
  /** The id of the lead's `Agent`/`Task` call, which every line of the subagent's sidechain carries */
  parentToolUseId: string;
  /** The CLI's id of the subagent, which a message to it needs (`SubagentMessageRequest`) */
  agentId?: string;
  description?: string;
  subagentType?: string;
}

/**
 * Whether a chat is working as it should, computed in core at the moment it is read (a command that
 * has been running for too long is a fact of the clock, so a snapshot ages: readers of a live chat
 * read it again). `level` is the worst of the `signals`, ordered worst first, and `reason` is the
 * first one's; with no signal the chat is `ok` and `reason` says so.
 */
export interface ChatHealth {
  level: HealthLevel;
  reason: string;
  signals: HealthSignal[];
  /** What the supervisor proposed for the worst signal, when it is on and has answered; null when it has not */
  proposal?: SupervisorProposal | null;
}

/** The same verdict on anything that works: a chat, or an orchestration task. */
export type Health = ChatHealth;

/** What a task may spend before Claudio stops it. */
export interface TaskLimits {
  /** Wall-clock ceiling, enforced by Claudio: the CLI has no flag for it */
  maxMinutes?: number;
  /** Passed to the CLI as `--max-budget-usd`, so the CLI itself ends the turn */
  maxCostUsd?: number;
}

/** What a chat has cost. Only real data: nothing is estimated from a price table. */
export interface ChatCost {
  /** Null when there is no figure to give (a chat started from a terminal): read as "not available" */
  usd: number | null;
  /** Everything the chat spent, subagents included, split by model */
  tokens: ChatModelTokens[];
  /** The same, summed over models */
  total: TokenUsage;
}

/** What was spent over some stretch of chats. Tokens are real and cover every chat; the cost only covers the chats that reported one. */
export interface UsageTotals {
  /** Sum of what the CLI reported; null when it reported nothing for any chat in it: read as "not available" */
  costUsd: number | null;
  /** Chats in these totals whose cost the CLI never reported (started from a terminal), so `costUsd` leaves them out */
  chatsWithoutCost: number;
  tokens: ChatModelTokens[];
  total: TokenUsage;
}

export interface UsageDay extends UsageTotals {
  /** `YYYY-MM-DD`, in the server's time zone */
  day: string;
}

export interface UsageProject extends UsageTotals {
  /** Null for the chats under no imported project */
  project: ChatProject | null;
}

export interface UsageOrchestration extends UsageTotals {
  orchestration: { id: string; name: string };
}

/** What the chats spent, per day, per project and per orchestration. */
export interface UsageReport {
  /** The days asked for, inclusive; null when unbounded */
  from: string | null;
  to: string | null;
  total: UsageTotals;
  /** Oldest first, only days something was spent on */
  days: UsageDay[];
  /** Most spent first */
  projects: UsageProject[];
  /** Most spent first; only the chats that work for an orchestration */
  orchestrations: UsageOrchestration[];
}

/** How wide one point of a usage series is. */
export type UsageBucket = 'day' | 'week';

export interface UsagePoint {
  /** Start of the bucket, `YYYY-MM-DD` in the server's time zone */
  at: string;
  /** Null when no chat in the bucket reported a cost; never estimated from a price table */
  costUsd: number | null;
  tokens: number;
  chats: number;
}

/** Cost and usage over time, for a chart. */
export interface UsageSeries {
  bucket: UsageBucket;
  /** Oldest first, one point per bucket of the range, empty ones included so a chart has no gaps */
  points: UsagePoint[];
}

/** What one project or one model spent over a range. */
export interface UsageSlice {
  /** Project id, or model id */
  key: string;
  /** What to show: the project's name, or the model id as the CLI writes it */
  label: string;
  costUsd: number | null;
  tokens: number;
  chats: number;
}

/** The same range cut two ways. Most spent first in both. */
export interface UsageBreakdown {
  byProject: UsageSlice[];
  byModel: UsageSlice[];
}

/** How a transcript is exported: Markdown for a person, JSON faithful to the events. */
export type ExportFormat = 'markdown' | 'json';

/** A chat exported as JSON: the chat as the API shows it and every transcript entry, subagents included, in order. */
export interface ChatExport {
  /** When the export was made */
  exportedAt: string;
  chat: Chat;
  entries: TranscriptEntry[];
}

/** A project exported as JSON: the project and every chat under it, each as its own {@link ChatExport}. */
export interface ProjectExport {
  /** When the export was made */
  exportedAt: string;
  project: Project;
  chats: ChatExport[];
}

/** Where a fork came from. */
export interface ChatFork {
  chatId: string;
  /** When it was forked */
  at: string;
  /** Set on a continuation: the chat was another of my devices', forked here from its copy (docs/plans/chats-across-devices.md, D8) */
  device?: { id: string; name: string };
}

/** Another of my devices continued this chat from its copy: the new chat there (docs/plans/chats-across-devices.md, D8). */
export interface ChatContinuedOn {
  /** The device that continued it, and its name as this device knows it */
  device: string;
  name: string;
  /** The new chat, on that device */
  chatId: string;
  /** When it was continued there (ISO) */
  at: string;
}

/** The project a chat belongs to. */
export interface ChatProject {
  id: string;
  name: string;
}

/** The git worktree a chat works in, when it is not the project's own checkout. */
export interface ChatWorktree {
  path: string;
  name: string | null;
  branch: string | null;
  /** False once the worktree is removed: history, never a place to start a chat */
  exists: boolean;
}

/** What a chat does for the orchestration it works for. */
export type OrchestrationChatRole = 'task' | 'integration' | 'verification' | 'synthesis' | 'workflow' | 'review';

/** The orchestration a chat works for. */
export interface ChatOrchestration {
  id: string;
  name: string;
  /** What the chat does for the graph; `task` is the only role with a taskId */
  role: OrchestrationChatRole;
  taskId: string | null;
  taskName: string | null;
}

/** How far a piece of work a chat delegated has got. */
export type ChatBranchStatus = 'running' | 'completed' | 'failed' | 'stopped';

/**
 * An agent has one more state: `waiting`, its turn ended while background work of its own still
 * runs, so it may resume by itself. Not working (no clock, no spinner) and not done.
 */
export type ChatAgentStatus = ChatBranchStatus | 'waiting';

/** A command or agent a chat sent off to run beside it. */
export interface ChatBackgroundTask {
  id: string;
  kind: string;
  description: string;
  /** The shell command, when it is a backgrounded Bash call */
  command: string | null;
  status: ChatBranchStatus;
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
  /** Sent to the background by the person, not by the model */
  byPerson: boolean;
  /** The subagent that launched it; null when the chat itself did */
  ownerId: string | null;
}

/**
 * One stretch an agent was working: from its launch, or from a resume by its parent, to the
 * notification that it stopped. An agent that was resumed has several; `endedAt` is null for the
 * one still open.
 */
export interface ChatBranchRun {
  startedAt: string;
  endedAt: string | null;
}

/** A branch of a chat that works on its own: its messages live inside the chat's transcript. */
export interface ChatSubagent {
  /** Id of its transcript inside the chat */
  id: string;
  /**
   * The session it belongs to, which is the chat's id. On every route that reports a subagent, so
   * the one nested in `GET /chats/:id` and the ones `GET /subagents` lists read the same.
   */
  sessionId: string;
  kind: string;
  description: string;
  status: ChatAgentStatus;
  /** When it was first launched; a resume does not move it (see `runs`) */
  startedAt: string;
  endedAt: string | null;
  /** Every stretch it worked, oldest first: one, or more when its parent resumed it */
  runs: ChatBranchRun[];
  lastActivityAt: string | null;
  /** Where it works, when that is not the chat's directory (a worktree) */
  cwd: string | null;
  /**
   * The model it runs on: the one its own messages report, else the one its launching call asked
   * for (an alias such as `opus`, or an id); null when neither says, never a guess at what it
   * inherited. Absent from a server that predates it.
   */
  model?: string | null;
  /** The effort its launching call named; null when it named none. The CLI reports none of its own. */
  effort?: string | null;
  tasks: ChatBackgroundTask[];
  /** What it is doing right now, from its latest calls; null while it has no open call or has ended */
  activity: ChatActivity | null;
}

/** One agent of a workflow. */
export interface ChatWorkflowAgent {
  index: number;
  label: string;
  /** `stopped`: it was still running when its workflow, or the chat holding it, ended */
  status: 'running' | 'completed' | 'failed' | 'stopped';
  /** Id of its transcript inside the chat, when it has one */
  id: string | null;
  phase: string | null;
  model: string | null;
  startedAt: string | null;
  durationMs: number | null;
  tokens: number | null;
  toolCalls: number | null;
  promptPreview: string | null;
  resultPreview: string | null;
}

/** A script that orchestrates subagents inside a chat. */
export interface ChatWorkflow {
  id: string;
  name: string | null;
  description: string;
  status: ChatBranchStatus;
  startedAt: string;
  endedAt: string | null;
  phases: string[];
  agents: ChatWorkflowAgent[];
  /** What the script returned, once it finished */
  result?: unknown;
  summary: string | null;
  totalTokens: number | null;
  script: string | null;
}

/** What a chat spawned: branches of it, not chats of their own. */
export interface ChatChildren {
  subagents: ChatSubagent[];
  backgroundTasks: ChatBackgroundTask[];
  workflows: ChatWorkflow[];
}

/** What a live execution is doing right now, from its latest stream-json events. */
export interface ChatActivity {
  /** `tool`: a tool call without its result yet; `writing`/`thinking`: a text or thinking block is streaming; `waiting`: blocked on a permission prompt */
  kind: 'tool' | 'writing' | 'thinking' | 'waiting' | 'compacting';
  /** The CLI's tool name (`Edit`, `Bash`, `Grep`, `Task`…) when `kind` is `tool` */
  tool?: string;
  /** A short human label for the tool's input: a path relative to the chat's cwd, a command's description or its first 80 characters, a pattern, a subagent's description, a URL's host */
  target?: string;
  /** When this activity started (ISO) */
  since: string;
}

/** What Claude loaded when the chat last started. */
export interface ChatEnvironment {
  /**
   * `chat` when this chat's own last process reported it; `folder` when no process of the chat
   * started here (one from a terminal), and it is the last chat's in the same folder
   */
  source?: 'chat' | 'folder';
  observedAt: string;
  model: string | null;
  permissionMode: string | null;
  outputStyle: string | null;
  tools: string[];
  mcpServers: Array<{ name: string; status: McpHealthStatus }>;
  agents: string[];
  skills: string[];
  slashCommands: string[];
  plugins: Array<{ name: string; path?: string }>;
  memoryPaths: Record<string, string>;
}

/**
 * What scheduled a turn the agent starts later by itself: a `CronCreate` job, or the one pending
 * wakeup of a self-paced `/loop` (`ScheduleWakeup`). Both live in the CLI process only
 * (https://code.claude.com/docs/en/scheduled-tasks#limitations), so they fire only while it runs.
 */
export type ChatScheduleSource = 'cron' | 'wakeup';

/**
 * A turn the chat's agent scheduled and that has not fired yet, as Claudio read it from the tools'
 * documented inputs and outputs on the stream (docs/scheduled-turns.md). Only while Claudio has the
 * chat's process: the CLI keeps these in that process.
 */
export interface ChatScheduledFire {
  /** The CLI's job id (`CronCreate`'s 8 characters), or `wakeup` for the loop's one wakeup */
  id: string;
  source: ChatScheduleSource;
  /** What the agent will be told when it fires */
  prompt: string;
  /** The 5-field cron in the machine's local time; null for a wakeup */
  cron: string | null;
  recurring: boolean;
  /** When it fires next (ISO), the CLI's jitter included where the CLI said it; null when unknown */
  nextFireAt: string | null;
  /** When Claudio stops keeping the chat's process up for it (ISO): 24 h after the person last wrote to the chat */
  keptUntil: string;
  /** A person asked the agent to cancel it and the agent has not yet */
  cancelling?: boolean;
}

/**
 * Something that happened to a scheduled turn, kept as a row so the transcript says it where the CLI's
 * own lines do not (`ChatDetail.scheduleEvents`). `fired`: the agent started a turn on it, with no
 * message of the person's. `dropped`: the process that held it ended first, so it never will.
 */
export interface ChatScheduleEvent {
  id: string;
  /** ISO */
  at: string;
  kind: 'fired' | 'dropped';
  source: ChatScheduleSource;
  /** The CLI's job id, `wakeup` for a wakeup */
  jobId: string;
  prompt: string;
  recurring: boolean;
}

/**
 * One Claude Code conversation: the root entity of the product. Always exactly one session id, which
 * is also the chat's id. Subagents and workflows are branches of a chat, not chats.
 */
export interface Chat {
  /** The session id */
  id: string;
  title: string;
  /** The provider that runs the chat; a chat read from Claude's transcripts is `claude-code` */
  provider: ProviderId;
  /** The id the provider chose for its own session; null on Claude, where the chat id is the session id */
  providerSessionId: string | null;
  firstPrompt: string | null;
  messageCount: number;
  startedAt: string | null;
  updatedAt: string | null;
  model: string | null;
  cliVersion: string | null;
  /** Null for a loose chat: its directory is under no imported project */
  project: ChatProject | null;
  cwd: string;
  worktree: ChatWorktree | null;
  origin: ChatOrigin;
  /** The orchestration it works for, when its origin is `orchestration` */
  orchestration: ChatOrchestration | null;
  /** Set on a fork: where it started from */
  derivedFrom: ChatFork | null;
  /** Where my other devices continued it from their copies, oldest first; absent when none did. The chat is not locked by it */
  continuedOn?: ChatContinuedOn[];
  /**
   * The chat's last turn died on its provider's usage limit. Kept in the server's memory only: after
   * a restart it is absent, and the page falls back on the provider's reading.
   */
  atLimit?: boolean;
  /** Id of the {@link Account} the chat's last process ran on, or the one it was switched to; absent without accounts */
  account?: string | null;
  /** The account a person chose while a turn was running: it takes over when the turn ends; null when none waits */
  pendingAccount?: string | null;
  /**
   * Why the chat runs on `account`: the rotation's explanation of its last choice, with the pin a
   * project rule ignored in `passedOver`. Kept in the server's memory only; absent after a restart,
   * before the chat's first choice, and when a person put the chat on its account.
   */
  accountWhy?: AccountChoiceWhy;
  state: ChatState;
  control: ChatControl;
  /**
   * Whether a process still holds the chat: an execution of Claudio's, or a terminal's or another
   * program's. Nothing delegated from a chat that is not alive can be running, so every screen that
   * would show a spinner for a branch asks this first.
   */
  alive: boolean;
  /** The live execution, when Claudio has a process on the chat; also the last of `executions` */
  execution: Execution | null;
  /** What that execution is doing right now; `null` whenever none is live */
  activity?: ChatActivity | null;
  /** Every execution, oldest first */
  executions: Execution[];
  /** Null until the chat has had a response */
  context: ChatContext | null;
  cost: ChatCost;
  children: ChatChildren;
  /** Null when nothing has reported it yet */
  environment: ChatEnvironment | null;
  health: ChatHealth;
  /** What it was started with, when Claudio started it: absent for a chat born in a terminal */
  tools?: ChatToolConfig | null;
  /**
   * Messages sent to it that the agent has not taken yet, oldest first, and those lost on the way
   * since; only while Claudio has a record of the chat (docs/chat-delivery.md)
   */
  pending?: ChatPendingMessage[];
  /** Set on a chat of the Claudio assistant: it keeps its confinement whenever it is continued, resumed or forked */
  claudioAssistant?: ClaudioAssistantMarker | null;
  /** Whether Compact now is offered, and why not; only on a chat read alone, a list does not pay for it */
  compact?: ChatCompactAvailability;
  /** The guards on its live process; absent when none runs or the chat is not guarded (docs/plans/guards.md) */
  guards?: ChatGuards | null;
  /** The policy of a confined API chat, fixed at its creation; null for any other chat (docs/plans/headless-image.md, D14) */
  policy?: ApiChatPolicy | null;
  /** The turns its agent scheduled that have not fired, soonest first; absent when none or with no live process */
  scheduled?: ChatScheduledFire[];
}

/**
 * What a Claudio assistant chat remembers about what it is, so the core re-applies its confinement
 * and its guide on every process, whatever a request asks.
 */
export interface ClaudioAssistantMarker {
  /** The project in scope when the chat started: context, not a requirement */
  projectId: string | null;
  /** The language the assistant answers in, read from `Accept-Language` when the chat started */
  language: ClaudioLanguage;
}

/** Starts a chat with the Claudio assistant; nothing else about the chat can be chosen. */
export interface StartClaudioAssistantChatRequest {
  prompt: string;
  /** The project to take as context; the chat starts with none when absent or null */
  projectId?: string | null;
  /** Defaults to `sonnet` */
  model?: string;
  /** Unset is the recommendation for the model as an assistant (`recommendedEffort(model, 'assistant')`) */
  effort?: Effort;
}

/** A page of a chat's transcript with the chat it belongs to. */
export interface ChatDetail {
  chat: Chat;
  /** The window of the transcript this page carries, oldest first */
  entries: TranscriptEntry[];
  /** Index of the first entry in `entries` within the whole transcript */
  from: number;
  /** Entries the transcript holds in total, so a caller knows what is still above `from` */
  total: number;
  /** The chat's stream position when this page was read: open the stream from `seq` to miss nothing
   *  said after the read, or from `executionSeq` to see the whole live execution. Null without a live chat. */
  stream: { seq: number; executionSeq: number } | null;
  /** What the person wrote straight to a subagent and the agent took: the lead's transcript has no line for it, so the page draws a row at `at` */
  toAgents?: SentToAgent[];
  /** Scheduled turns that fired or were dropped, oldest first: the transcript has no line of the CLI's for either, so the page draws a row at `at` */
  scheduleEvents?: ChatScheduleEvent[];
}

/** A person's message to one subagent that was delivered (`ChatDetail.toAgents`). */
export interface SentToAgent {
  id: string;
  agentId: string;
  /** The words, without the framing the subagent was given */
  text: string;
  /** When the subagent took it */
  at: string;
}

/**
 * A chat as the list shows it: everything but what only its own page needs, which costs a read of
 * its transcript and its sidecar files per chat.
 */
export type ChatSummary = Omit<Chat, 'children' | 'environment' | 'health' | 'compact'>;

/** Which chat a branch belongs to, for the aggregates that list branches of many chats together. */
export interface ChatRef {
  id: string;
  title: string;
  /** The chat's first prompt, which a screen shows as its title when `title` is only a generated name */
  firstPrompt: string | null;
  project: ChatProject | null;
  cwd: string;
  worktree: ChatWorktree | null;
}

/** A background command or agent, listed with the chat that sent it off. */
export type ChatBackgroundTaskEntry = ChatBackgroundTask & { chat: ChatRef };

/** A subagent, listed with the chat it belongs to. */
export type ChatSubagentEntry = ChatSubagent & { chat: ChatRef };

/** A workflow run, listed with the chat it belongs to. */
export type ChatWorkflowEntry = ChatWorkflow & { chat: ChatRef };

/**
 * Which of the configured MCP servers a chat starts with. Claudio writes the file the CLI reads and
 * passes it as `--mcp-config` / `--strict-mcp-config`; there is no other way in.
 */
export interface McpSelection {
  /** Names of configured servers, as `GET /config/mcp` lists them; empty starts the chat with none */
  servers: string[];
  /** Path of the config file Claudio wrote for the CLI, reported back so a chat can be explained */
  config?: string;
}

/** A shell command a policy allows or denies, in Claudio's words. */
export type CommandRule =
  /** Exactly this command, no arguments */
  | { command: string; args: 'none' }
  /** This command followed by arguments */
  | { command: string; args: 'some' }
  /** Anything starting with these words */
  | { command: string; args: 'prefix' }
  /** A command line with `*` wildcards */
  | { pattern: string };

/**
 * What a session may do, in Claudio's words. Each provider's driver translates it into its own
 * rules and lists the parts it cannot enforce.
 */
export interface ToolPolicy {
  /** `denyPaths` are path globs never read */
  read: { allow: boolean; denyPaths?: string[] };
  /** Paths are relative to the project; `deny` is denial outright, for a mode that would otherwise ask */
  edit: { allow: 'none' | 'any' | string[]; deny?: boolean };
  commands: { allow: 'none' | 'any' | CommandRule[]; deny?: 'all' | CommandRule[] };
  /** Web fetch and search tools */
  network: 'allow' | 'omit' | 'deny';
  /** Subagents */
  delegate?: 'deny';
  /** The orchestrator's workflow engine */
  workflow?: 'allow';
  gitPush: 'deny' | 'omit';
  /** Nothing outside the policy exists for the session: no person's settings, hooks or servers */
  exclusive?: boolean;
}

/** The parts of a {@link ToolPolicy} a provider enforces in its own way. */
export type PolicyPart =
  | 'read'
  | 'edit'
  | 'commands'
  | 'network'
  | 'delegate'
  | 'workflow'
  | 'gitPush'
  | 'exclusive';

/** A policy in a provider's own terms, and the parts it cannot enforce. */
export interface PolicyTranslation {
  rules: { allowedTools: string[]; disallowedTools: string[]; tools?: string[] };
  /** Native settings the launch applies (a sandbox mode, inline config, a policy file), each with the part it enforces */
  settings?: Array<{ part: PolicyPart; key: string; value: unknown }>;
  /** Parts Claudio enforces by answering the agent's permission requests itself, through the policy judge */
  host?: PolicyPart[];
  /** The policy parts the provider cannot enforce, by field (`gitPush`, `commands`…) */
  unsupported: string[];
}

/** A named set of `--allowedTools` / `--disallowedTools`, picked when a chat starts or resumes. */
export interface ToolPreset {
  id: string;
  name: string;
  /** One line saying what it is for, shown next to the name when picking */
  description?: string;
  allowedTools: string[];
  disallowedTools?: string[];
  /** What a shipped preset states in Claudio's words; each provider translates it into its own rules */
  policy?: ToolPolicy;
  /** Shipped with Claudio. Editable like any other, but a fresh install has it again. */
  builtIn?: boolean;
}

/** Settings about the presets as a whole, kept in `tool-presets.json` beside them. */
export interface ToolPresetsConfig {
  /** Taken by a new chat that names neither `toolPreset` nor `allowedTools`; null leaves such a chat with the CLI's own tools */
  defaultPresetId: string | null;
}

/** What `GET /config/tool-presets` answers: the presets, and the settings about them beside the list. */
export interface ToolPresetsOverview extends ToolPresetsConfig {
  presets: ToolPreset[];
}

/** What a chat is running with, shown on its detail because it is what explains a refusal. */
export interface ChatToolConfig {
  /** The preset in force, when one was chosen; editing a preset later does not change a live chat */
  preset: ToolPreset | null;
  allowedTools: string[];
  disallowedTools: string[];
  /** Null when the chat takes whatever the CLI loads on its own */
  mcp: McpSelection | null;
  /** The policy the chat was started with, so a resume enforces the same one */
  policy?: ToolPolicy;
  /**
   * Claudio's own MCP server (all its tools, under the chat's permission mode), switched on from the
   * chat's "+" or its start options: every process of the chat starts with it, a resume, a fork and
   * Claudio's own respawns included. Absent reads off.
   */
  claudioMcp?: boolean;
}

/** What can be chosen when a process starts on a chat, whether it is new, resumed or a fork. */
export interface ChatStartOptions {
  /**
   * Id of the {@link Account} to run on. Absent keeps the last execution's on a resume or a fork and
   * lets the rotation policy choose on a new chat; it cannot change on a live chat, so a new value
   * applies from the next process.
   */
  account?: string;
  /** The provider to run on; the first one in the person's order that can run chats when absent */
  provider?: ProviderId;
  model?: string;
  /**
   * How hard the model thinks (`--effort`): one of {@link EFFORT_LEVELS}, which the API checks; a
   * string here because an agent's own list of levels may name others. Absent keeps the last
   * execution's on a resume or a fork, and takes the recommendation for the model on a new chat.
   * Ignored by a provider that does not declare `effort`. It cannot change on a live chat: a new
   * value applies from the next process.
   */
  effort?: string;
  permissionMode?: PermissionMode;
  appendSystemPrompt?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  /**
   * Id of a stored {@link ToolPreset}; an explicit `allowedTools` wins over it. A new chat that names
   * neither this nor `allowedTools` takes the default preset; `null` opts out of it (and, on a resume
   * or a fork, drops the preset the chat had).
   */
  toolPreset?: string | null;
  /** MCP servers this chat starts with; absent keeps what it has, `null` goes back to what the CLI loads on its own */
  mcp?: McpSelection | null;
  /** Claudio's own MCP server for this chat and the processes after it ({@link ChatToolConfig.claudioMcp}); absent keeps what it has */
  claudioMcp?: boolean;
  /** Ceiling on what this execution may spend */
  maxBudgetUsd?: number;
  /** Ceiling on the agentic turns this execution may take (`--max-turns`); the CLI enforces it, a whole number of at least 1 */
  maxTurns?: number;
  /** The model the chat degrades to on a capacity error (`--fallback-model`) */
  fallbackModel?: string;
  /** Thinking mode (`--thinking`); beside `effort`, which stays the usual way to choose how hard the model thinks */
  thinking?: 'adaptive' | 'disabled';
  /** Ceiling on thinking tokens (`--max-thinking-tokens`); a live chat changes it with `set_max_thinking_tokens` */
  maxThinkingTokens?: number;
  /** How thinking is shown in the stream (`--thinking-display`) */
  thinkingDisplay?: string;
  /** On a resume, continue at this message of the session, a rewind (`--resume-session-at`), instead of at its end */
  resumeSessionAt?: string;
  /** `host` sends permissions, questions and plans to the panel; `none`, the default, denies them */
  permissionPrompts?: 'host' | 'none';
  /**
   * The workspace (`POST /workspaces`) a new chat runs in, instead of a `cwd`: the chat is a confined
   * API chat ({@link ApiChatPolicy}). Only a new chat takes it.
   */
  workspaceId?: string;
}

/** Starts a new chat. */
export interface NewChatRequest extends ChatStartOptions {
  prompt: string;
  /** Uploads (`POST /uploads`) attached to the first message */
  attachments?: string[];
  /** Working directory; defaults to the wrapper workspace */
  cwd?: string;
  /** Run inside a new git worktree of this name */
  worktree?: string;
  /** JSON Schema for structured output */
  jsonSchema?: unknown;
  /**
   * The Claude Code agent the chat starts as (`claude --agent <name>`), by the name `GET
   * /projects/:id/agents` gives: a user, project or plugin agent (`brand:lead`). Checked against the
   * agents of the chat's folder (`400 agent-unknown` lists them). It never widens the chat: see
   * {@link AvailableAgent}.
   */
  agent?: string;
}

/** Where an agent a chat can start as comes from */
export type AgentSource = 'project' | 'user' | 'plugin';

/**
 * An agent a chat can start as (`GET /projects/:id/agents`), as `claude --agent <name>` takes it.
 * A chat started as one keeps the app's permission mode, tool approvals and MCP servers: the agent
 * brings its system prompt, its model and a `tools` list that can only narrow the chat's tools. Its
 * `permissionMode`, `mcpServers` and `hooks` frontmatter are not applied (docs/plans/start-chat-agent.md).
 */
export interface AvailableAgent {
  /** What `agent` takes: the file's `name:`, or its file name; `plugin:name` for a plugin's */
  name: string;
  description: string | null;
  source: AgentSource;
  /** The plugin's name for a plugin agent, else null */
  plugin: string | null;
  /** The agent's own `tools` list (what it narrows the chat to), null when it names none */
  tools: string[] | null;
}

/** Continues a chat nobody holds, in place: it keeps its id. */
export interface ResumeChatRequest extends ChatStartOptions {
  prompt: string;
  attachments?: string[];
}

/** Continues a chat in a copy of it, which is a new chat that records where it came from. */
export interface ForkChatRequest extends ChatStartOptions {
  prompt: string;
  attachments?: string[];
}

/** A message to a chat that has a live execution. */
export interface ChatMessageRequest {
  text: string;
  attachments?: string[];
  /**
   * The message's id, a UUID the client chooses so a retry is written once: a second request with
   * an id already taken writes nothing and answers as the first did. The server picks one when absent.
   */
  id?: string;
}

/**
 * How a message was taken. `written`: into the running turn, where the agent reads it at its next
 * tool boundary or as its next turn. `started`: it starts a turn now. `held`: the process is on its
 * way out, and the one that replaces it reads it.
 */
export type ChatMessageTaken = 'written' | 'started' | 'held';

export interface ChatMessageReceipt {
  id: string;
  taken: ChatMessageTaken;
  /** The id was taken before: nothing was written again */
  duplicate?: boolean;
}

/** The answer to `POST /chats/:id/messages`: the chat, and what became of the message. */
export type ChatMessageResponse = ChatSummary & { message: ChatMessageReceipt };

/** "Send now": ends the running turn so the agent reads what waits. With `messageId`, only while that message still waits. */
export interface ChatInterruptRequest {
  messageId?: string;
}

/** What can be changed on a live execution without restarting it. */
export interface ChatSettingsUpdate {
  permissionMode?: PermissionMode;
  model?: string;
}

/**
 * A nudge sent to something that is still running, without typing into its conversation: the text
 * reaches the worker as its next user message.
 */
export interface HintRequest {
  text: string;
}

/** A nudge sent to a task that is still running, from the orchestration board. */
export type TaskHintRequest = HintRequest;

/**
 * Kills one command's process tree without ending the turn: the descendants of the CLI process that
 * belong to that tool call, found by pid, never by matching a command line. The worker gets a
 * failed tool result and carries on. Which call is in the path.
 */
export interface CancelCommandRequest {
  /**
   * Told to the worker as its next message, so it knows a person stopped the command and why. The
   * CLI writes the failed tool result itself (an exit status, nothing more), so the reason cannot
   * ride in it.
   */
  reason?: string;
}

/** What cancelling a command did. */
export interface CancelCommandResult {
  toolUseId: string;
  /** The command, as the worker wrote it */
  command: string;
  /** How many processes of its tree were ended */
  processes: number;
}

/** The git repository a project lives in. */
export interface ProjectRepo {
  /** git's common directory, real path: the repository's identity on this machine */
  commonDir: string;
  /** The main checkout's top level; null for a bare repository */
  mainCheckout: string | null;
  /** The project's directory relative to the checkout's top level, '' at the root */
  subdir: string;
  /** origin's URL with credentials stripped; null without an origin */
  remote: string | null;
  bare: boolean;
}

/** Who in Claudio made a worktree; one made by hand (`git worktree add`) has none. */
export type WorktreeCreator =
  | { kind: 'orchestration'; orchestrationId: string; orchestrationName: string; taskId: string; taskName: string }
  | { kind: 'work-item'; key: string; title: string | null }
  | { kind: 'chat'; chatId: string; title: string | null };

/** A checkout of a project's repository: the main one, or a linked worktree. */
export interface ProjectWorktree {
  path: string;
  /** Where a chat for this project starts in it: `path` plus the project's subdir */
  cwd: string;
  name: string | null;
  branch: string | null;
  main: boolean;
  detached: boolean;
  /** The lock's reason, '' when locked with none; null when not locked */
  locked: string | null;
  /** The project's chats placed in it */
  chatCount: number;
  lastActivity: string | null;
  createdBy: WorktreeCreator | null;
}

/** A directory the person imported, with the worktrees that belong to it. */
export interface Project {
  /** Ours: not derived from the path or from anything the CLI writes */
  id: string;
  name: string;
  path: string;
  /** The repository it lives in; null for a directory that is in none */
  repo: ProjectRepo | null;
  /** The repository's checkouts that exist, the main one first; empty when it is not a repository */
  worktrees: ProjectWorktree[];
  /** Worktrees git no longer has, still named by the chats that ran in them */
  removedWorktrees: number;
  /** The path lies inside a linked worktree: the main checkout plus subdir, else null */
  insideWorktreeOf: string | null;
  /** The directory is still on disk */
  exists: boolean;
  /** Chats under the project and its worktrees */
  chatCount: number;
  lastActivity: string | null;
  /** Prefix of its work items' keys (`AGN` in `AGN-12`), from {@link ProjectSettings.keyPrefix} */
  key: string;
  /** The modules switched on, from {@link ProjectSettings.modules}; empty for a project that never had one */
  modules: ProjectModule[];
}

/** A repository, or a directory in none, that chats have run in and that is not a project: offered on first start. */
export interface ProjectCandidate {
  /** What hiding it records: the common dir, or the path for a directory */
  key: string;
  kind: 'repository' | 'directory';
  /** A repository's main checkout (the folder holding `.bare` or `.git` for a bare one), or the directory itself */
  path: string;
  name: string;
  /** origin's URL with credentials stripped; null without one, and always null for a directory */
  remote: string | null;
  chatCount: number;
  /** The linked worktrees the chats ran in; 0 for a directory */
  worktreeCount: number;
  lastActivity: string | null;
  /** A project that is another clone of the same remote */
  sameRemoteAs: ChatProject | null;
}

/** Hides or shows again one suggestion: the `key` of a {@link ProjectCandidate}. */
export interface CandidateKeyRequest {
  key: string;
}

/** Imports a directory; every chat under it is adopted, retroactively. */
export interface ImportProjectRequest {
  path: string;
  /** Defaults to the directory's name */
  name?: string;
  /** Configures the project from a template; without one, and without `modules`, every module is off */
  template?: ProjectTemplateId;
  /** The modules to switch on; when given, it replaces the template's choice instead of adding to it */
  modules?: ProjectModule[];
}

/** Every field is optional, so a rename alone (`{ name }`) keeps working as it always has. */
export interface UpdateProjectRequest {
  name?: string;
  /** New key prefix; the keys of existing work items follow, since only their number is stored */
  key?: string;
  /** The whole set of modules that are on afterwards; switching one off hides it and keeps its data */
  modules?: ProjectModule[];
  /** Re-points the project inside its own repository (D12): the main checkout plus a subdir */
  path?: string;
}

/** Why a path cannot be imported as it is. */
export type ProjectPathConflict =
  | { kind: 'linked-worktree'; importPath: string; repoName: string }
  | { kind: 'already-a-project'; project: ChatProject };

/** What a path is, answered before it is imported. */
export interface ProjectPathInspection {
  path: string;
  exists: boolean;
  repo: ProjectRepo | null;
  /** What Import would record: the path itself, or the bare layout's root */
  importPath: string;
  conflict: ProjectPathConflict | null;
  /** A project that is another clone of the same remote */
  sameRemoteAs: ChatProject | null;
  /** The repository's linked worktrees that exist */
  worktreeCount: number;
}

// ---------- Project modules ----------
//
// A project is more than a directory once the person switches modules on: a board of work items, a
// team of agents, its documents, a shared memory (docs/plans/project-ecosystem.md). What a project
// configures lives in a settings document per project, a JSON file keyed by its id, so the project
// record itself stays a name and a path. Switching a module off only hides it: nothing it holds is
// deleted, and switching it on again brings everything back. A project with no document reads as
// every module off, which is how the projects imported before this existed stay as they were.
//
// Lists (`modules`, `types`) rather than one boolean per member, so a module or a type added later
// is simply absent from older documents and requests instead of a missing required key.

export type ProjectModule = 'board' | 'team' | 'documents' | 'memory';

/**
 * The built-in templates. `simple` switches nothing on and `custom` starts from everything off for
 * the person to choose; the other three are presets. There are no user-saved templates.
 */
export type ProjectTemplateId = 'simple' | 'software' | 'library' | 'research' | 'custom';

/** How the Board module is configured. The five columns and the four types are fixed; this only picks and limits. */
export interface BoardSettings {
  /** The types a new work item may take in this project, in the order a form offers them */
  types: WorkItemType[];
  /**
   * Work in progress limit per column. A column without an entry has none. Going over a limit is
   * allowed and only shown as a warning: it never blocks a move.
   */
  columnLimits: Partial<Record<WorkItemStatus, number>>;
}

/**
 * A role of the project's team as a template or the settings describe it. `role` is free text
 * (`product-owner`, `developer`, `qa`…) until the Team module defines its roles.
 */
export interface ProjectTeamRole {
  role: string;
  /** Model alias or id of the agent that plays it (`opus`, `sonnet`) */
  model: string;
  /** One line on what it answers for */
  responsibility: string;
  /**
   * The CLI tools the role may use (`Read`, `Grep`, `Bash`…), written into its agent file's `tools:`
   * line, which the CLI enforces wherever it loads the file, a subagent included. Absent means all of
   * them.
   */
  tools?: string[];
  /** Where a template's role may write, as {@link ProjectTeamMember.writes} reads it; absent means no limit of Claudio's */
  writes?: string[];
  /** The shell commands a template's role may run, as {@link ProjectTeamMember.commands} reads them; absent means none are restricted */
  commands?: string[];
}

/**
 * The Team module's metadata. A member is a CLI agent file in the project's `.claude/agents/`, so it
 * also works from a terminal; this is what Claudio keeps beside it. `GET /projects/:id/team` serves
 * each member with the state of its file ({@link TeamMember}).
 */
export interface ProjectTeamSettings {
  members: ProjectTeamMember[];
}

export interface ProjectTeamMember extends ProjectTeamRole {
  /** Name of the agent file in the project's `.claude/agents/`, without `.md` */
  agent: string;
  /**
   * Paths or globs, relative to the project, the member may write; absent means no restriction of
   * Claudio's own. Enforced on the chats Claudio starts for it through the CLI's permission rules;
   * from a terminal it is only what the agent file says.
   */
  writes?: string[];
  /**
   * The shell commands the member may run in the flow's work stage, as patterns the CLI's permission
   * rules take (`npm test`, `pnpm *`: each becomes `Bash(<pattern>)`). Absent means `Bash` is not
   * restricted there, as before; present means only these, and an empty list means no shell at all.
   * The refine and verify stages keep their own tool sets. Checked with {@link isTeamCommandPattern}.
   */
  commands?: string[];
  /** How hard the member thinks in the flow's runs; absent takes the recommendation for its model and the stage */
  effort?: Effort;
  /** The CLI tools its agent file allows, as {@link ProjectTeamRole.tools}; absent means all of them */
  tools?: string[];
}

/**
 * The flow by column. Each column may have a responsible role that acts when a card enters it;
 * agents move cards, and a person approves `done`. Only while `enabled` and the Team module is on.
 */
export interface ProjectFlowSettings {
  enabled: boolean;
  /** Responsible role per column, matching {@link ProjectTeamRole.role}; `done` never has one */
  columns: Partial<Record<WorkItemStatus, string>>;
  /** Times QA may send an item back to `in_progress` before it waits for the person */
  maxBounces: number;
  /**
   * Flow runs of the project at once; the rest wait in order, so the flow cannot drain the accounts'
   * quota on its own. Absent reads as 2 (`DEFAULT_FLOW_MAX_PARALLEL`).
   */
  maxParallel?: number;
  /**
   * What one run may spend, in USD, passed to the CLI as `--max-budget-usd`: the CLI stops the run
   * once it is reached. Absent (the default) means no limit of Claudio's own.
   */
  maxCostUsd?: number;
  /**
   * Fixes of failing checks Claudio may start on its own for one head commit (`checks.fix`). Absent
   * reads as 2 (`DEFAULT_CHECKS_FIX_ATTEMPTS`); a person's click is never counted against it.
   */
  checksFixAttempts?: number;
  /**
   * What the flow does when two verify rounds in a row improve no criterion. `observe` (the default
   * when absent) only records a `plateau` signal, "would have stopped here", so the rule can be
   * judged on real runs before it ends anything; `stop` makes the card wait for a person; `off`
   * does not look. Like `maxBounces`, it can only end a loop sooner.
   */
  plateau?: FlowPlateauMode;
  /**
   * Per-stage guard overrides for this project's flow runs; a stage absent here inherits the global
   * settings. A chat token may not weaken what is stored (403).
   */
  guards?: Partial<Record<FlowStage, GuardOverride>>;
  /**
   * The coordination tools of a shared project for the flow's runs (the `mesh` toolset of Claudio's
   * MCP server, docs/mesh-coordination.md#workers-and-flow-runs). Absent or `true` gives them to every
   * run of a project that is shared; `false` to none. A project that is not shared never gets them.
   */
  meshTools?: boolean;
}

/** What the flow does about a plateau of verify rounds; see {@link ProjectFlowSettings.plateau}. */
export type FlowPlateauMode = 'observe' | 'stop' | 'off';

/** The Documents module: the repository's documents folder, and documents tied to work items. */
export interface ProjectDocumentsSettings {
  /** The documents folder, relative to the project (`docs`) */
  path: string;
}

/**
 * The settings document of a project, read and written whole (`GET`/`PUT /projects/:id/settings`).
 * Later orchestrations add their configuration as optional fields, so a document written today
 * stays valid.
 */
export interface ProjectSettings {
  /** The modules switched on */
  modules: ProjectModule[];
  /** The template the project was created from, for reference only: editing the settings never re-applies it */
  template: ProjectTemplateId | null;
  /**
   * Prefix of the work items' keys: upper case letters and digits, starting with a letter
   * (`WORK_ITEM_KEY_PREFIX_PATTERN`), unique among projects. Derived from the name on first read.
   */
  keyPrefix: string;
  board: BoardSettings;
  team?: ProjectTeamSettings;
  flow?: ProjectFlowSettings;
  documents?: ProjectDocumentsSettings;
  /** Per-project overrides of the decision engine; consent is never here, it stays global */
  decisions?: ProjectDecisionSettings;
  /** The project's issue tracker; absent or null when it has none */
  tracker?: ProjectTrackerSettings | null;
  /** Per-project overrides of the provider order and of what happens at a limit; a missing field inherits */
  providers?: ProjectProvidersSettings;
  /** Guards for interactive chats started in this project; the flow's are in `flow.guards` */
  guards?: ProjectGuardSettings;
  /** What lessons this project's runs are handed; a missing field takes the default */
  lessons?: ProjectLessonsSettings;
  /** What the project says of every orchestration launched in it, whoever launches it */
  orchestrations?: ProjectOrchestrationSettings;
}

/** A project's say over its orchestrations, over what each graph's spec sends */
export interface ProjectOrchestrationSettings {
  /**
   * The coordination tools of a shared project for the workers of this project's graphs
   * (docs/mesh-coordination.md#workers-and-flow-runs). Absent or `true` leaves each graph and task to
   * decide (on by default); `false` keeps them from every worker, a graph or task that says `true`
   * included, so the person says no once. Only the person sets it (`PUT /projects/:id/settings`).
   */
  meshTools?: boolean;
}

/**
 * What a project overrides of `providers.json`: the order its work picks providers in, and the
 * fields of `rotation.onLimit` it sets itself. The model mapping stays global.
 */
export interface ProjectProvidersSettings {
  order?: ProviderId[];
  onLimit?: Partial<RotationSettings['onLimit']>;
}

/**
 * A built-in template: configuration, not only switches. `name` and `description` are the English
 * copy; a client that knows the `id` shows its own translation.
 */
export interface ProjectTemplate {
  id: ProjectTemplateId;
  name: string;
  description: string;
  modules: ProjectModule[];
  board: BoardSettings;
  /** The starting team, offered when the Team module is switched on and there is nothing in the project to read */
  team: ProjectTeamRole[];
  /**
   * Roles the template offers without adding them: "Add the template's team" with no `roles` adds
   * `team` only, and a person or the assistant picks these by name. Empty when it offers none.
   */
  optionalTeam: ProjectTeamRole[];
  /**
   * The wizard's summary and the empty Harness tab show the detected harness recommendations for
   * this kind of project. A template never writes files (D12 of docs/plans/harnesses.md): applying
   * a harness is its own reviewed operation.
   */
  suggestsHarnesses?: boolean;
}

// ---------- Work items ----------
//
// What a project needs done, followed on its board. Named `WorkItem` because "task" already means an
// orchestration task and a background command (`GET /tasks`); the interface still says "Task".
//
// A work item carries no time: no due date, no estimate, no sprint. `createdAt`, `updatedAt` and
// `closedAt` are facts about what happened, never a plan, and no other date field is added.
//
// The key (`AGN-12`) is composed when read from the project's current prefix and the item's number,
// which is what is stored and never reused inside a project, even after a delete. So changing the
// prefix renames every key at once, history included.

export type WorkItemType = 'epic' | 'story' | 'task' | 'bug';

/** The five columns of the board, in order; fixed, not editable. */
export type WorkItemStatus = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done';

/** Not a status: only `urgent` may be shown in a colour. */
export type WorkItemPriority = 'low' | 'medium' | 'high' | 'urgent';

/**
 * One of the people or roles a work item is assigned to: a person, or a team role once the Team
 * module exists. A discriminated union, so a kind added later leaves the existing ones as they are.
 *
 * A `person` without `person` is whoever uses this Claudio; in a shared project a person is always a
 * member, by their person id (64 hexadecimal characters), and an entry without one is read as this
 * device's person. Roles are this device's own: a shared project shares its people, never its roles.
 */
export type WorkItemAssignee = { kind: 'person'; person?: string } | { kind: 'role'; role: string };

/** `system` is Claudio itself acting on a chat's or a node's behalf; the cause beside it says which. */
export type WorkItemActorKind = 'person' | 'agent' | 'system';

/** Who did something to a work item: made a change, wrote a comment, checked a criterion. */
export interface WorkItemActor {
  kind: WorkItemActorKind;
  /** The team role an agent acted as, once the Team module exists */
  role?: string | null;
  /**
   * In a shared project, the member who did it (or whose agent did) when it is not this device's
   * person: their person id. Absent for this device's person.
   */
  person?: string;
}

/**
 * What acts on a work item on an agent's behalf: a chat, or a task of an orchestration. Final: a team
 * role acts through a chat (the actor names the role), the person acts with no source at all, and a
 * document never acts, it is only linked (see {@link WorkItemLinkKind}).
 */
export type WorkItemSourceKind = 'chat' | 'orchestration';

/**
 * A chat or an orchestration task, as the source of a comment, the cause of a change or the other end
 * of a link. Flat rather than a union so it maps onto one row; the ids that do not apply are null.
 */
export interface WorkItemSource {
  kind: WorkItemSourceKind;
  /** The chat's session id; for an orchestration task, the chat of its worker once it has one */
  chatId: string | null;
  orchestrationId: string | null;
  taskId: string | null;
}

/**
 * Why an automatic change happened: the source, and what happened there as a stable code a client
 * translates (`chat.started`, `chat.turn-completed`, `orchestration.task.completed`…).
 */
export interface WorkItemCause extends WorkItemSource {
  event: string;
}

/** Another work item as a field refers to it: enough to draw its chip without fetching it. */
export interface WorkItemRef {
  id: string;
  key: string;
  title: string;
  type: WorkItemType;
  status: WorkItemStatus;
}

/** One entry of the acceptance checklist, checked on its own. Its position is its order in the list. */
export interface AcceptanceCriterion {
  id: string;
  text: string;
  checked: boolean;
  /** Who checked it; null while unchecked */
  checkedBy: WorkItemActor | null;
}

/**
 * `blocks` and `blocked_by` only. Stored once, as `blocks`, and reported from both ends: the item
 * that blocks shows `blocks`, the other `blocked_by`. Orchestrating a selection turns them into the
 * graph's `dependsOn`.
 */
export type WorkItemRelationType = 'blocks' | 'blocked_by';

export interface WorkItemRelation {
  type: WorkItemRelationType;
  item: WorkItemRef;
}

/** Written by the person or by an agent; Markdown, no attachments. */
export interface WorkItemComment {
  id: string;
  itemId: string;
  author: WorkItemActor;
  /** The chat or orchestration task an agent wrote it from; null for the person */
  source: WorkItemSource | null;
  body: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * What a history entry, or a `workitem.updated` event, says changed. `created` opens every history;
 * `comment` only appears on events, since comments are their own list. `waiting` is the flow's
 * {@link WorkItemWaitReason} starting or ending, from and to the reason or null.
 */
export type WorkItemChange =
  | 'created'
  | 'type'
  | 'title'
  | 'description'
  | 'status'
  | 'priority'
  | 'labels'
  | 'assignee'
  | 'assignees'
  | 'epic'
  | 'milestone'
  | 'criterion'
  | 'relation'
  | 'link'
  | 'comment'
  | 'waiting'
  | 'pull_request';

/**
 * A referenced thing (an epic, a milestone, a link) as it was when the entry was written, so the
 * history still reads after it is renamed or deleted. For a work item, `key` is composed when read,
 * like every key.
 */
export interface WorkItemHistoryRef {
  id: string;
  label: string;
  key?: string;
}

/** A criterion as a history entry records it. */
export interface WorkItemHistoryCriterion {
  id: string;
  text: string;
  checked: boolean;
}

/** A pull request as a history entry records it: opened, conflicted, merged or closed. */
export interface WorkItemHistoryPullRequest {
  phase: WorkItemPullRequestPhase;
  /** The host that holds it; absent reads as `github` (entries written before hosts existed) */
  host?: CodeHostId;
  number: number | null;
  /** How the host writes the number: `#12` or `!12`; null without a number */
  ref?: string | null;
  url: string | null;
  /** The conflicting paths, for `conflict` */
  conflicts: string[];
}

/** A plain value for a scalar field, the list for `labels`, and a snapshot for everything else. */
export type WorkItemHistoryValue =
  | string
  | string[]
  | WorkItemHistoryPullRequest
  | WorkItemAssignee
  /** `assignees`: the whole list (entries written before the single assignee joined it are person ids) */
  | WorkItemAssignee[]
  | WorkItemHistoryRef
  | WorkItemHistoryCriterion
  | WorkItemRelation
  | null;

/**
 * One change to one field. Written by the service, never by the caller: an update that changes
 * three fields writes three entries.
 */
export interface WorkItemHistoryEntry {
  id: string;
  itemId: string;
  change: WorkItemChange;
  /** Null when there was nothing before: `created`, a criterion or a relation added */
  from: WorkItemHistoryValue;
  /** Null when there is nothing after: a criterion or a relation removed */
  to: WorkItemHistoryValue;
  actor: WorkItemActor;
  /** Set when a chat or an orchestration made the change, rather than someone acting on the item */
  cause: WorkItemCause | null;
  createdAt: string;
}

/**
 * What a work item can be linked to: what can act on it ({@link WorkItemSourceKind}), and a document
 * of the project (a specification, an architecture decision) tied to it by the Documents module.
 */
export type WorkItemLinkKind = WorkItemSourceKind | 'document';

/**
 * The part a linked chat, orchestration task or document played in the item's life. The roles past
 * `origin` follow the fixed columns, so they cannot grow with the flow: whichever team role a
 * project puts on a column, its chat is `refine` in `backlog` and `todo`, `work` in `in_progress` and
 * `verify` in `in_review`.
 *
 * - `origin`: the item was created from it (the chat of "Create a task from this message", or a
 *   document the assistant proposed items from).
 * - `refine`: refined it before work started; for a document, the specification refinement wrote.
 * - `work`: worked on it ("Work on it", a node of an orchestration built from it); for a document,
 *   one written while working, such as an architecture decision.
 * - `verify`: verified it against its acceptance criteria; for a document, the verification report.
 * - `reference`: tied to it by hand, without playing a part in its life. Documents only, in practice.
 *
 * `refine`, `work` and `verify` are also what a flow run's chat gets, by its {@link FlowStage}; a
 * client handles every member all the same.
 */
export type WorkItemLinkRole = 'origin' | 'refine' | 'work' | 'verify' | 'reference';

/** A chat, an orchestration task or a document tied to a work item. An item keeps every link, not only the last. */
export interface WorkItemLink extends Omit<WorkItemSource, 'kind'> {
  id: string;
  itemId: string;
  kind: WorkItemLinkKind;
  role: WorkItemLinkRole;
  /** For a `document` link, its path relative to the project; absent or null for the others */
  documentPath?: string | null;
  /** For a `document` link, what kind of document it is; absent or null for the others */
  documentKind?: DocumentKind | null;
  /**
   * The team role whose flow run made the link (the Product Owner's specification, QA's chat);
   * absent or null for a link a person or a chat outside the flow made
   */
  teamRole?: string | null;
  /** The chat's title or the task's name, filled in when read; null when it is gone */
  name?: string | null;
  /** Filled in when read, for a chat */
  chatState?: ChatState | null;
  /** Filled in when read, for an orchestration task */
  taskStatus?: OrchestrationTaskStatus | null;
  createdAt: string;
}

/**
 * Why an item waits for the person under the flow by column: `approval`, an agent finished and asks
 * for the move to `done`, which only a person makes; `bounces`, verification sent it back more times
 * than the project allows; `merge`, the person approved it and its pull request is open on GitHub,
 * waiting for the person to merge it there. Each ends when a person moves it; `merge` also ends when
 * the PR is merged (the item reaches `done`) or closed unmerged (back to `approval`).
 */
export type WorkItemWaitReason = 'approval' | 'bounces' | 'merge';

/**
 * Where an item's pull request stands (docs/plans/work-item-pull-requests.md):
 *
 * - `preparing`: approved, and Claudio is committing, updating, pushing and opening it;
 * - `conflict`: updating the branch with the default branch conflicted, and the merge waits in the
 *   item's worktree for the Developer (or the person) to resolve it;
 * - `awaiting-verify`: the conflict was handed to the Developer, and QA's next pass opens the PR
 *   without a second approval;
 * - `open`: on GitHub, waiting for the person to merge it;
 * - `merged` and `closed`: GitHub's own outcome;
 * - `failed`: a step failed, and {@link WorkItemPullRequest.error} says which and why.
 */
export type WorkItemPullRequestPhase = 'preparing' | 'conflict' | 'awaiting-verify' | 'open' | 'merged' | 'closed' | 'failed';

/** A PR's checks, from `gh pr view --json statusCheckRollup`: none, any still running, any failed, or all green. */
export type WorkItemPullRequestCi = 'none' | 'pending' | 'passing' | 'failing';

/**
 * Where a fix of failing checks stands while the change request is still open on the host
 * (docs/plans/code-hosts.md, phase 2): `fixing`, an agent has the failures in its prompt;
 * `awaiting-verify`, the Developer's run ended and QA verifies it; `awaiting-push`, verified and
 * waiting for the person's **Push the fix**. Null when no fix is under way.
 */
export type ChangeRequestFixState = 'fixing' | 'awaiting-verify' | 'awaiting-push';

/** Who asked for the fix: a person's click, or the `checks.fix` decision. */
export type ChangeRequestFixOrigin = 'person' | 'decision';

/** What the fix answers: failing checks (what a row without a kind means) or review comments. */
export type ChangeRequestFixKind = 'checks' | 'review';

/** An item's pull request, the newest of its rows: an item keeps every PR it had, closed ones too. */
export interface WorkItemPullRequest {
  /** The row id the `/change-requests/:id/…` routes take; the server always sends it */
  id?: string;
  phase: WorkItemPullRequestPhase;
  /** The host that holds it; absent reads as `github` (rows opened before hosts existed) */
  host?: CodeHostId;
  /** Null until the host's CLI answered the create */
  number: number | null;
  /** How the host writes the number: `#12` or `!12`; null without a number */
  ref?: string | null;
  url: string | null;
  /** The item's branch, `claudio-task/<key>` */
  branch: string;
  /** The default branch it is proposed to */
  base: string;
  /** Null until the watcher first read it */
  ci: WorkItemPullRequestCi | null;
  /** The paths the update left conflicted, while `phase` is `conflict` or `awaiting-verify` */
  conflicts: string[];
  /** Why the last attempt failed: a step or readiness code, and git's or gh's first line of error */
  error: { code: string; detail: string } | null;
  openedAt: string | null;
  closedAt: string | null;
  /** When the watcher last asked gh about it */
  checkedAt: string | null;
  /** The fix of failing checks under way; absent or null when none */
  fixState?: ChangeRequestFixState | null;
  fixOrigin?: ChangeRequestFixOrigin | null;
  /** Absent or null reads as `checks` */
  fixKind?: ChangeRequestFixKind | null;
  /** Fixes started for `fixHead`, a person's and the decision's together */
  fixAttempts?: number;
  /** The head commit the failures were seen on */
  fixHead?: string | null;
  /**
   * The push the last address of review comments made: the head it left and the threads it was handed.
   * Null when it made none (a card taken over drops the fix without one), or after another fix started.
   */
  addressed?: { head: string; threadIds: string[] } | null;
}

/**
 * Why a project cannot open pull requests (or merge requests); `ready` when it can. "Pull request"
 * in these types means a PR or an MR: the host decides the word.
 */
export type PullRequestNotReadyReason =
  | 'not-git'
  | 'no-remote'
  | 'unsupported-host'
  | 'no-default-branch'
  | 'cli-missing'
  | 'cli-incompatible'
  | 'cli-signed-out';

/** What a person can do about a not-ready project: a link to follow, never a command to copy. */
export interface PullRequestRemedy {
  kind: 'install' | 'sign-in' | 'docs' | 'settings';
  url: string | null;
}

/**
 * Whether approving an item of this project opens its pull request. Computed from git and the
 * host's CLI and cached for 60 s, so a board read never waits on an auth probe.
 */
export interface PullRequestReadiness {
  status: 'ready' | PullRequestNotReadyReason;
  /** The raw line git or the CLI answered with, shown in mono beside the worded reason; null when ready */
  detail: string | null;
  /** The default branch, when it could be found */
  defaultBranch: string | null;
  /** The code host the remote belongs to; null when none could be told */
  host: CodeHostId | null;
  /** The remote's host name, without user, secret or port; null when there is none */
  hostname: string | null;
  /** The one thing to do about a not-ready status; null when ready or when nothing can be done */
  remedy: PullRequestRemedy | null;
}

/**
 * Why the project's main checkout is behind `origin/<default>`: on another branch, carrying changes
 * to tracked files, or holding commits the default branch lacks.
 */
export type CheckoutBehindReason = 'not-on-default' | 'dirty' | 'diverged';

/** The project's main checkout against the default branch, from local git only (no fetch on read). */
export interface BoardCheckout {
  defaultBranch: string;
  /** Null on a detached head */
  branch: string | null;
  /** Commits `origin/<default>` has that the checkout lacks */
  behind: number;
  /** Why it was not brought forward; null when it is up to date or can be */
  reason: CheckoutBehindReason | null;
}

export interface WorkItem {
  /** Ours and stable: the key changes with the prefix, the id never does */
  id: string;
  projectId: string;
  /** Never reused inside the project */
  number: number;
  /** `<prefix>-<number>`, composed when read */
  key: string;
  type: WorkItemType;
  title: string;
  /**
   * Markdown. Left out of board and list payloads (the board, the lists and their pages, a chat's
   * items), where it is `''` and {@link WorkItem.hasDescription} says whether there is one: the
   * item's own page fetches it (`GET /work-items/:itemId`, `GET /work-items/by-key/:key`).
   */
  description: string;
  /**
   * Whether the item has a description, set wherever `description` is left out. Absent where the
   * description is served whole, where it reads as `description !== ''`.
   */
  hasDescription?: boolean;
  status: WorkItemStatus;
  priority: WorkItemPriority;
  /** Free text, in the order they were given */
  labels: string[];
  /**
   * @deprecated The first of {@link WorkItem.assignees}, or null: what clients that knew one assignee
   * read. Kept until the board's design round moves every client to the list.
   */
  assignee: WorkItemAssignee | null;
  /** Everyone it is assigned to, in the order they were given; empty when nobody is */
  assignees: WorkItemAssignee[];
  /**
   * In a shared project, the item's id in the shared log (the id of its `item.create` op): the same on
   * every member's device, where `key` is not. Absent for an item of a project that is not shared, or
   * one the log does not hold yet.
   */
  sharedId?: string;
  /** Always null for an epic: there is one level of hierarchy */
  epicId: string | null;
  /** The epic, filled in when read, so a card can show its label */
  epic?: WorkItemRef | null;
  milestoneId: string | null;
  acceptanceCriteria: AcceptanceCriterion[];
  relations: WorkItemRelation[];
  /**
   * Order inside its column, compared as plain strings. Opaque to clients, which move an item by
   * naming its neighbour ({@link MoveWorkItemRequest}), so the order a person drags survives.
   */
  rank: string;
  /** The item's own git worktree, once something worked on it, on branch `claudio-task/<key>` in lower case */
  worktree: string | null;
  branch: string | null;
  /**
   * The chat or orchestration task working on it right now, filled in when read: what makes a card
   * live. Null when nothing is.
   */
  activeLink?: WorkItemLink | null;
  /**
   * Times the verifying role sent it back to `in_progress` in the current round of work, compared with
   * {@link ProjectFlowSettings.maxBounces}; a person moving it starts a new round. Written by the
   * flow by column: absent reads as 0.
   */
  bounces?: number;
  /**
   * What it waits for from the person, which the board shows in the idle colour with a word. Written
   * by the flow by column: absent reads as null, waiting for nothing.
   */
  waiting?: WorkItemWaitReason | null;
  /**
   * Why it waits for bounces when that was the plateau rule (`flow.plateau`) and not the limit, so
   * the board can say "no improvement in two rounds"; absent for every other wait.
   */
  waitingCause?: 'plateau';
  /** Its newest pull request; absent or null when it never had one */
  pullRequest?: WorkItemPullRequest | null;
  /** The tracker issues it was imported from or linked to; absent reads as none */
  issues?: IssueRef[];
  createdAt: string;
  updatedAt: string;
  /** When it last entered `done`; null while it is anywhere else */
  closedAt: string | null;
}

/**
 * One work item with what its page shows beyond the card: `GET /work-items/:itemId`, or
 * `GET /work-items/by-key/:key` for its key (`AGN-12`, in any case; 404 when no project's item has
 * it, since a key prefix is unique among projects).
 */
export interface WorkItemDetail extends WorkItem {
  /** For an epic, the items it groups */
  children: WorkItemRef[];
  links: WorkItemLink[];
  /** Oldest first */
  comments: WorkItemComment[];
  /** Oldest first */
  history: WorkItemHistoryEntry[];
  /** Whether approving it opens a pull request; absent or null for an item of a project that is not imported */
  pullRequestReadiness?: PullRequestReadiness | null;
}

/** The answer of `POST /work-items/:itemId/pull-request`: 202 while it is prepared, 200 when one was open already. */
export interface WorkItemPullRequestResult {
  item: WorkItem;
  pullRequest: WorkItemPullRequest;
}

/** A new entry of the acceptance checklist: an object, so fields can join the text later. */
export interface NewAcceptanceCriterion {
  text: string;
}

export interface CreateWorkItemRequest {
  title: string;
  /** Default `task` */
  type?: WorkItemType;
  description?: string;
  /** Default `backlog` */
  status?: WorkItemStatus;
  /** Default `medium` */
  priority?: WorkItemPriority;
  labels?: string[];
  /** @deprecated One assignee, the list's only entry; ignored when `assignees` is given */
  assignee?: WorkItemAssignee | null;
  /**
   * Everyone it is assigned to. A string is read as a member's person id. A person with an id is
   * refused on a project that is not shared, and must be a current member of one that is.
   */
  assignees?: Array<WorkItemAssignee | string>;
  /** Must name an epic of the same project; not allowed on an epic */
  epicId?: string | null;
  milestoneId?: string | null;
  acceptanceCriteria?: NewAcceptanceCriterion[];
}

/** An entry of a replaced checklist: one with an `id` keeps its check, one without is new. */
export interface AcceptanceCriterionInput {
  id?: string;
  text: string;
}

/**
 * Only the fields present change, and `null` clears a nullable one. The status and the order change
 * through {@link MoveWorkItemRequest}, and one criterion is checked through
 * {@link CheckAcceptanceCriterionRequest}.
 */
export interface UpdateWorkItemRequest {
  type?: WorkItemType;
  title?: string;
  description?: string;
  priority?: WorkItemPriority;
  labels?: string[];
  /** @deprecated Replaces the whole list with this one assignee (null: nobody); ignored when `assignees` is given */
  assignee?: WorkItemAssignee | null;
  /** Replaces the list; the same rules as {@link CreateWorkItemRequest.assignees} */
  assignees?: Array<WorkItemAssignee | string>;
  epicId?: string | null;
  milestoneId?: string | null;
  /** Replaces the whole checklist, in this order */
  acceptanceCriteria?: AcceptanceCriterionInput[];
}

/**
 * Moves an item to a column and a place in it. The place is named by a neighbour rather than an
 * index, so two people reordering at once do not land items on top of each other.
 */
export interface MoveWorkItemRequest {
  status: WorkItemStatus;
  /** The item it goes right after in the target column; null puts it first, absent puts it last */
  afterId?: string | null;
}

/** A move always succeeds; going over the column's limit is reported, never refused. */
export interface MoveWorkItemResult {
  item: WorkItem;
  column: BoardColumnSummary;
}

export interface CheckAcceptanceCriterionRequest {
  checked: boolean;
}

export interface CreateWorkItemCommentRequest {
  /** Markdown */
  body: string;
}

/** Refused when it points at the item itself or closes a cycle of `blocks`. */
export interface CreateWorkItemRelationRequest {
  type: WorkItemRelationType;
  itemId: string;
}

/**
 * Every kind and role is accepted by the contract. A document is tied by hand through
 * `POST /work-items/:itemId/documents` ({@link TieDocumentRequest}), with the role `reference`.
 */
export interface CreateWorkItemLinkRequest {
  kind: WorkItemLinkKind;
  role: WorkItemLinkRole;
  chatId?: string | null;
  orchestrationId?: string | null;
  taskId?: string | null;
  /** For a `document` link: the document's path, relative to the project */
  documentPath?: string | null;
}

/**
 * What a list, a search or the board is narrowed to. Every field is optional; the values of a list
 * are alternatives (any of them) and fields combine (all of them). In a query string, a list is
 * comma separated.
 */
export interface WorkItemFilter {
  /** Left out for every project: the All projects view */
  projectId?: string;
  status?: WorkItemStatus[];
  type?: WorkItemType[];
  priority?: WorkItemPriority[];
  /** Items carrying any of these labels */
  labels?: string[];
  /**
   * `person` (whoever uses this Claudio: an entry without an id, or with this device's person id),
   * `person:<person id>`, `role:<role>`, or `none`
   */
  assignee?: string[];
  epicId?: string;
  milestoneId?: string;
  /** Searched in the title and the description, and matched against the key */
  q?: string;
}

/**
 * `GET /projects/:id/work-items/page` and `GET /work-items/page` (All projects): the list a page at a
 * time, in the same order as the whole list, with the same filter. `GET /projects/:id/work-items`
 * and `GET /work-items` still answer the whole list as an array.
 */
export interface WorkItemPageQuery extends Omit<WorkItemFilter, 'projectId'> {
  /** Default `WORK_ITEMS_PAGE` (100), at most `WORK_ITEMS_PAGE_MAX` */
  limit?: number;
  /** `nextCursor` of the previous page; absent for the first */
  cursor?: string;
}

/** A page of work items, descriptions left out. */
export interface WorkItemPage {
  items: WorkItem[];
  /** Every item that passes the filter, across the pages */
  total: number;
  /** Opaque: pass as `cursor` for the next page; null on the last */
  nextCursor: string | null;
}

export type MilestoneState = 'open' | 'closed';

/** Derived from the milestone's work items, epics left out: they group work, they are not work. */
export interface MilestoneProgress {
  total: number;
  done: number;
  byStatus: Record<WorkItemStatus, number>;
}

/** A named goal (`v0.19`) with no date: open or closed, and how far its work items are. */
export interface Milestone {
  id: string;
  projectId: string;
  name: string;
  /** Markdown */
  description: string;
  state: MilestoneState;
  progress: MilestoneProgress;
  createdAt: string;
  updatedAt: string;
  /** When it was last closed; null while open */
  closedAt: string | null;
}

export interface CreateMilestoneRequest {
  name: string;
  description?: string;
}

export interface UpdateMilestoneRequest {
  name?: string;
  description?: string;
  state?: MilestoneState;
}

// ---------- Board ----------
//
// Everything one request returns to draw a board: the five columns in order, each with its limit,
// how many items it holds and those items in rank order. A filter narrows `items` but not `count`,
// since a limit is about the real load of a column, not about what a search shows.

/** A column without its items: what a move reports. */
export interface BoardColumnSummary {
  status: WorkItemStatus;
  /** Null when the column has no limit */
  limit: number | null;
  /** Every item in the column but its epics, whatever the filter: an epic takes no place under the limit */
  count: number;
  /** `count` is over `limit`: shown in the warn colour with a word, never a block */
  overLimit: boolean;
}

export interface BoardColumn extends BoardColumnSummary {
  /**
   * The items that pass the filter, in rank order, descriptions left out. The Done column holds
   * only the most recently closed of them, `doneLimit` ({@link BoardQuery}), newest first
   */
  items: WorkItem[];
  /**
   * Items that pass the filter and are left out of `items`: "and N more", which asks the board again
   * with a larger `doneLimit`. Only the Done column leaves any out; absent reads as 0.
   */
  more?: number;
}

/**
 * `GET /projects/:id/work-items/board` and `GET /work-items/board` take the filter
 * ({@link WorkItemFilter}) and this. The Done column grows without end, so it is paged: a board
 * holds its newest closed items, and "and N more" asks again with the next multiple of the page.
 * Asking for a larger limit rather than a cursor keeps one board per query, which the event feed
 * refreshes whole.
 */
export interface BoardQuery {
  /** Items of the Done column to hold; default `BOARD_DONE_PAGE`, at most `WORK_ITEMS_PAGE_MAX` */
  doneLimit?: number;
}

export interface Board {
  /** Null for the All projects board, whose columns carry no limit */
  projectId: string | null;
  /** Always the five columns, in {@link WorkItemStatus} order */
  columns: BoardColumn[];
  /** A project's board: whether approving opens a pull request. Absent on the All projects board */
  pullRequestReadiness?: PullRequestReadiness | null;
  /** A project's board: its checkout against the default branch; null when the project is not ready */
  checkout?: BoardCheckout | null;
}

// ---------- Work items with chats and orchestrations ----------
//
// "Work on it" starts a chat on an item, "Orchestrate" turns a selection into a graph, and "Create a
// task from this message" turns a chat's message into an item. The item then follows what works on
// it: it enters `in_progress` when the chat's turn or the node starts and `in_review` when it ends
// well. Only forward, never out of `done`, and never over a person who moved the item since the
// work began: those moves are recorded in its history with the chat or the node as the cause.

/**
 * What a chat started on a work item may be given. The prompt is built from the item (its title,
 * description and acceptance criteria) and the directory is its worktree, so neither is taken here.
 */
export type WorkOnWorkItemRequest = ChatStartOptions;

export interface WorkOnWorkItemResult {
  /** The item as it is once the chat started: in its worktree, and in `in_progress` unless a person had it elsewhere */
  item: WorkItem;
  chat: ChatSummary;
  link: WorkItemLink;
}

/** A draft work item to triage: what the person has typed so far. */
export interface TriageWorkItemRequest {
  title: string;
  description?: string;
}

/**
 * What `board.triage` suggests for a draft: a prefill for the person to keep or change, and a
 * warning. It is the answer of the decision `decisionId`, which the form marks as decided.
 */
export interface WorkItemTriage {
  type: Exclude<WorkItemType, 'epic'>;
  priority: WorkItemPriority;
  /** An open item already seems to cover the draft; the warning does not name which */
  duplicate: boolean;
  decisionId: string | null;
}

/** `triage` is null unless the point is active and answered in time: the form then stays as it is. */
export interface TriageWorkItemResult {
  triage: WorkItemTriage | null;
}

/** A selection of work items of one project to orchestrate, in the order they were picked. */
export interface OrchestrateWorkItemsRequest {
  itemIds: string[];
}

/**
 * A graph to review, not a launched one: one node per item, each naming its item in `workItemId`,
 * and `dependsOn` from the `blocks` relations inside the selection. `POST /orchestrations` launches it.
 */
export interface WorkItemOrchestrationDraft {
  spec: OrchestrationSpec;
  /** Items outside the selection, not done yet, that block an item of it: the graph cannot wait for them */
  externalBlockers: WorkItemRef[];
}

/** Creates a work item in `backlog` from a message of a chat, linked to that chat. */
export interface CreateWorkItemFromMessageRequest {
  /** The message, which becomes the description */
  text: string;
  /** Default: the message's first line */
  title?: string;
  /** Default `task` */
  type?: WorkItemType;
  /** Default `medium` */
  priority?: WorkItemPriority;
}

/** What the item's own branch changed, read from git the way a chat's worktree is. */
export interface WorkItemChanges {
  worktree: string | null;
  branch: string | null;
  /** Null while nothing has worked on it in a worktree, or once its branch is gone */
  summary: ChangeSummary | null;
}

// ---------- Team, flow by column, journal, memory proposals and documents ----------
//
// Orchestration 3 of docs/plans/project-ecosystem.md. A team member is a CLI agent file in the
// project's `.claude/agents/` plus the metadata in `settings.team`; it runs as `claude --agent` with
// its model, so the same member works from a terminal. The flow starts a member's run when a card
// enters the column it answers for, and every run ends with a structured result
// ({@link FlowRunResult}) through `--json-schema`: its comment, QA's verdict, the memory entries it
// proposes and the documents it wrote. Nothing reaches the memory before the person approves it.

/**
 * The member's agent file as it is on disk: `ok`, it matches the metadata; `missing`, it was deleted
 * (the member still shows, and its file can be written again); `drifted`, its frontmatter says
 * something the metadata does not ({@link TeamAgentFile.drift}). A drifted or hand-edited file is
 * reported, never overwritten.
 */
export type TeamAgentFileState = 'ok' | 'missing' | 'drifted';

/** A frontmatter field of the agent file that disagrees with the member's metadata. */
export type TeamAgentDriftField = 'name' | 'description' | 'model';

export interface TeamAgentFile {
  /** Relative to the project: `.claude/agents/<agent>.md` */
  path: string;
  state: TeamAgentFileState;
  /** Empty unless `state` is `drifted` */
  drift: TeamAgentDriftField[];
  /** As the file's frontmatter says them; null when the file is missing or leaves them out */
  description: string | null;
  model: string | null;
  updatedAt: string | null;
}

/** A member as `GET /projects/:id/team` serves it: the metadata, its file, and what it is doing. */
export interface TeamMember extends ProjectTeamMember {
  file: TeamAgentFile;
  /** The columns it answers for under the flow, in board order; empty for a role that is only consulted */
  columns: WorkItemStatus[];
  /** Its flow runs working now, oldest first; empty when it is idle */
  running: FlowRun[];
  /** How many of its flow runs wait for a free place */
  queued: number;
  /** Its latest run that ended, for "refined AGN-47 1 h ago"; null when it never ran */
  lastRun: FlowRun | null;
}

export interface Team {
  projectId: string;
  /** The Team module is on; with it off the members are still served, and the client hides them */
  enabled: boolean;
  members: TeamMember[];
  /** Agent files in the project's `.claude/agents/` that no member uses, which "add a member" offers */
  unassignedAgents: string[];
}

/**
 * Writes the members of the project's template (`ProjectTemplate.team`). The person accepts them one
 * by one, so `roles` names the ones accepted; absent means every role of the template. An agent file
 * that already exists is kept as it is, and a role already on the team is left alone.
 *
 * `POST /projects/:id/team/from-template` answers the whole {@link Team}: with 201 when it added at
 * least one member, and with 200 when nothing changed (every role was already on the team), like
 * the other creating routes. Sending it twice is harmless either way.
 */
export interface TeamFromTemplateRequest {
  roles?: string[];
}

/**
 * Creates or replaces a member's metadata (`PUT /projects/:id/team/:agent`). The agent file itself is
 * edited through `/config/resources/agents/:name?project=`.
 */
export interface PutTeamMemberRequest extends Omit<ProjectTeamRole, 'commands' | 'tools'> {
  writes?: string[];
  /** Absent or null leaves the shell unrestricted in the work stage ({@link ProjectTeamMember.commands}) */
  commands?: string[] | null;
  /** Absent or null leaves every tool allowed ({@link ProjectTeamMember.tools}); at most 30 names, each a tool name with an optional `(pattern)` */
  tools?: string[] | null;
  /** Absent or null takes the recommendation for the member's model and the stage ({@link ProjectTeamMember.effort}) */
  effort?: Effort | null;
  /** Write a starting agent file for the role when there is none; an existing file is never overwritten */
  createFile?: boolean;
}

/**
 * What a flow run does, named after the link role its chat gets: `refine` in `backlog` and `todo`,
 * `work` in `in_progress`, `verify` in `in_review`.
 */
export type FlowStage = 'refine' | 'work' | 'verify';

/**
 * A stage as the person reads it, by the column it runs in: `refine` covers two, and what the
 * Product Owner does differs between them. In `backlog` it refines the item (`refine`, "refinado");
 * in `todo` it only checks the item is ready (`check`, "comprobación"). `work` and `verify` are
 * their stage. See `FLOW_STEP_OF_COLUMN`.
 */
export type FlowStep = 'refine' | 'check' | 'work' | 'verify';

/** `queued` waits for a place under `maxParallel`; `running` has its chat; `ended` has an outcome. */
export type FlowRunState = 'queued' | 'running' | 'ended';

/**
 * How a run ended: `passed`, it finished well (and for QA, the item held); `rejected`, QA's verdict
 * failed the item; `failed`, the chat failed or its result was unreadable; `cancelled`, a person's
 * move or the flow being switched off made it moot before it started.
 */
export type FlowRunOutcome = 'passed' | 'rejected' | 'failed' | 'cancelled';

/**
 * Why a run failed or was cancelled, as a stable code a client words in the person's language; the
 * run's `error` keeps the raw text beside it. A run stored before causes were kept gets the one its
 * error reads as, or none.
 *
 * Failed:
 * - `budget`: it reached `flow.maxCostUsd` (`--max-budget-usd`);
 * - `no-account`: the account hit its rate limit and no other account could take the run over;
 * - `rate-limit`: the account hit its rate limit and the rotation was off;
 * - `stopped`: its chat was stopped;
 * - `restarts`: Claudio restarted past `MAX_FLOW_RESTARTS` times while it worked;
 * - `unreadable`: it ended without a readable structured result;
 * - `no-verdict`: a verification ended without a verdict;
 * - `max-tokens`: its last turn stopped on the output token limit, so its result is cut short even when it parses;
 * - `not-started`: its chat did not start;
 * - `not-continued`: its chat could not be continued after a restart;
 * - `chat-ended`: its chat ended, or was removed, without a result;
 * - `chat-failed`: its chat ended in an error the CLI reported (the error is the CLI's text);
 * - `conflict-unresolved`: a work run that was to resolve the merge of the default branch into the
 *   item's branch ended with conflicted paths left (the error names them).
 *
 * Cancelled:
 * - `item-moved`: the item left the column before the run started, or while a restart cut it off;
 * - `item-removed` and `item-done`: the item was removed, or moved to `done`;
 * - `replaced`: the item entered a column again before the run started, and the newer run took its place;
 * - `flow-off`: the flow, the Team module or the Board module was switched off;
 * - `no-provider`: no provider could take the run: none is ready, or none can enforce its policy;
 * - `limit-wait-expired`: the run waited for a provider's limit to reset and the reset never came
 *   within the wait cap;
 * - `no-member`: nobody on the team answers for the column any more;
 * - `refined`: a todo check would repeat a refine that passed, on an item unchanged since;
 * - `chat-busy`: a chat of the person's was already working on the item.
 */
export type FlowRunCause =
  | 'budget'
  | 'no-account'
  | 'no-provider'
  | 'limit-wait-expired'
  | 'rate-limit'
  | 'stopped'
  | 'restarts'
  | 'unreadable'
  | 'no-verdict'
  | 'max-tokens'
  | 'not-started'
  | 'not-continued'
  | 'chat-ended'
  | 'chat-failed'
  | 'item-moved'
  | 'item-removed'
  | 'item-done'
  | 'replaced'
  | 'flow-off'
  | 'no-member'
  | 'refined'
  | 'chat-busy'
  /** A work run that was to resolve a merge of the default branch left conflicted paths behind */
  | 'conflict-unresolved';

/** Another run as a run refers to it: enough to say what it did and open its chat. */
export interface FlowRunRef {
  id: string;
  state: FlowRunState;
  outcome: FlowRunOutcome | null;
  chatId: string | null;
  queuedAt: string;
  endedAt: string | null;
}

/** One run of a team member on a work item, queued, running or ended. Rows, so it survives a restart. */
export interface FlowRun {
  id: string;
  projectId: string;
  itemId: string;
  /** Filled in when read; null once the item is gone */
  item: WorkItemRef | null;
  /** The team role, matching {@link ProjectTeamRole.role} */
  role: string;
  /** The member's agent file name, as `claude --agent` takes it */
  agent: string;
  model: string;
  /** The effort the run started with; null when none was passed, absent on a run written before it was kept */
  effort?: Effort | null;
  /** The provider the run's chat is on; `claude-code` on a run written before providers were chosen */
  provider?: ProviderId;
  /** Set while the run waits for its provider's limit to reset; null otherwise */
  waiting?: LimitWait | null;
  stage: FlowStage;
  /** The stage as the person reads it, by its column: `check` is a `refine` in `todo` */
  step: FlowStep;
  /** The column the card entered that started it */
  column: WorkItemStatus;
  state: FlowRunState;
  /** The chat it runs in; null while queued. A Developer's run continues the item's work chat when there is one */
  chatId: string | null;
  /** What the chat is doing now, filled in when read while it runs */
  activity?: ChatActivity | null;
  /** Null until it ends */
  outcome: FlowRunOutcome | null;
  /** The result's summary, once it ended with one */
  summary: string | null;
  /** Why it failed or was cancelled, in English, as the core or the CLI said it; null otherwise */
  error: string | null;
  /** Why it failed or was cancelled, as a code to word; null otherwise, and on an old run whose error reads as none */
  cause: FlowRunCause | null;
  /** The failed run a person retried with this one (`POST /flow-runs/:runId/retry`); null for a run a card entering its column started */
  retryOf: string | null;
  /**
   * Who queued it when it was not a card entering its column: `person` for a run a person started
   * from the Flow screen's "start the waiting cards" (`POST /projects/:id/flow/start-waiting`). Null
   * for a run a card's entry queued, and for a retry, which `retryOf` names.
   */
  queuedBy: FlowRunQueuedBy | null;
  /**
   * On a run that did not pass, the next run of the same step on the item, whatever started it (a
   * retry or the card entering the column again): what the person's retry, or the flow, did next.
   * Null until there is one.
   */
  retriedBy: FlowRunRef | null;
  /**
   * Whether `POST /flow-runs/:runId/retry` would queue it again now: it failed, nothing has run that
   * step on the item since, the item is still in the run's column, and the flow is on with a member
   * answering for the column.
   */
  retryable: boolean;
  /** Times a restart cut it off and it went on in its chat; past `MAX_FLOW_RESTARTS` it fails */
  restarts: number;
  /**
   * Times the flow sent it back to its chat because its turn ended with work still owed (no
   * structured result, uncommitted changes, or a last message that offers, asks or announces instead
   * of doing): at most `MAX_CONTINUATIONS`, after which the result it has is judged as it is
   */
  continuations: number;
  /** What each continuation changed, in order; absent on a run never continued, or stored before it was recorded */
  continuationEffects?: ContinuationEffect[];
  /**
   * The person's language, which the first line of its chat's prompt (`<Role> · <KEY>`, the title the
   * chat is listed by) is written in, kept so a restart words it the same. Absent on a run stored
   * before it was kept, which reads as `en`.
   */
  language?: ClaudioLanguage;
  queuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  /** On a run that fixed failing checks, what the Developer decided about each; absent on other runs */
  checks?: FlowCheckVerdict[];
  /** Tool calls the guard blocked in this run; filled on read from `guard_events` */
  guardBlocks?: number;
}

/** Who queued a flow run by hand, when a card entering its column did not. */
export type FlowRunQueuedBy = 'person';

/** One column of {@link FlowWaiting}: how many of its cards wait, and the role that answers for it. */
export interface FlowWaitingColumn {
  column: WorkItemStatus;
  /** The team role that answers for the column, matching {@link ProjectTeamRole.role} */
  role: string;
  count: number;
}

/**
 * `GET /projects/:id/flow/waiting`: the cards a flow switched on would not start by itself. A card
 * waits when it is not an epic nor done, its column has a role with a member playing it, it has no
 * run queued or running, and, in todo, it was not refined and left unchanged since.
 */
export interface FlowWaiting {
  /** 0 while the flow, the Team module or the Board module is off */
  total: number;
  /** In board order; only the columns with at least one waiting card */
  columns: FlowWaitingColumn[];
}

/** `POST /projects/:id/flow/start-waiting`: what queuing the waiting cards did. */
/** A card's pass past the daily spend cap: the local day it is good for. */
export interface FlowSpendPass {
  itemId: string;
  /** The server's local `YYYY-MM-DD`; tomorrow the card is under that day's cap again */
  day: string;
}

export interface FlowStartWaitingResult {
  /** Runs queued, one per waiting card */
  queued: number;
  /** Of those, how many the project's `maxParallel` lets start now: `min(queued, maxParallel − running)` */
  startingNow: number;
  /** `queued − startingNow`: they start as places come free */
  waiting: number;
}

/** `GET /projects/:id/flow`: what the flow is doing in a project now. */
export interface ProjectFlow {
  projectId: string;
  /** `flow.enabled`, with the Team module on */
  enabled: boolean;
  maxParallel: number;
  /** Oldest first */
  running: FlowRun[];
  /** In the order they will start */
  queued: FlowRun[];
}

/**
 * A run's state and outcome in one word, what the team's activity filters and shows: `queued` and
 * `running` while it has not ended, its {@link FlowRunOutcome} once it has (`flowRunStatus`).
 */
export type FlowRunStatus = Exclude<FlowRunState, 'ended'> | FlowRunOutcome;

/**
 * `GET /work-items/:itemId/runs` answers every flow run of an item as `FlowRun[]`, newest first
 * (by `queuedAt`), whatever its state: an older failed run still shows as failed on the item, and a
 * failed run's chat page finds its run (by `chatId`) to say why it failed and which item it was for.
 *
 * `GET /projects/:id/flow/runs` pages every flow run of a project, newest first, for the team's
 * activity ("See all"). Every field is optional; the values of a list are alternatives and fields
 * combine. In a query string, a list is comma separated.
 */
export interface FlowRunQuery {
  /** Members, by agent file name */
  agent?: string[];
  /** Members, by team role ({@link ProjectTeamRole.role}) */
  role?: string[];
  /** `outcome` in a query string is another name for it */
  status?: FlowRunStatus[];
  /** Runs queued before this moment (ISO 8601): a page of the activity from a day back */
  before?: string;
  /** Runs of one work item */
  itemId?: string;
  /** Default `FLOW_RUNS_PAGE`, at most `FLOW_RUNS_PAGE_MAX` */
  limit?: number;
  /** `nextCursor` of the previous page; absent for the first */
  cursor?: string;
}

/** A page of a project's flow runs, newest first. */
export interface FlowRunPage {
  runs: FlowRun[];
  /** Every run that passes the filter, across the pages */
  total: number;
  /** Opaque: pass as `cursor` for the next page; null on the last */
  nextCursor: string | null;
}

/** QA's verdict: `pass` leaves the item waiting for the person's approval, `fail` sends it back to `in_progress`. */
export type FlowVerdict = 'pass' | 'fail';

/**
 * QA's judgement of one acceptance criterion. A met criterion is checked on the item as the agent;
 * the run passes only when every criterion of the item is met or needs a person.
 */
export interface FlowCriterionResult {
  /** The criterion's id, as the run's prompt lists it */
  id: string;
  met: boolean;
  /** What was checked, or what is missing */
  note: string;
  /**
   * No flow run can check it: it needs a push, a pull request, a tool or service the run does not
   * have, or a person's eyes. It is left unchecked for the person who approves the item and does not
   * reject the run (refines decision 18).
   */
  needsPerson?: boolean;
}

/** A memory entry a flow run proposes, as its result carries it. */
export interface FlowMemoryProposal {
  target: MemoryProposalTarget;
  text: string;
  /** Why the team should remember it */
  reason: string;
}

/** A document a flow run wrote in the item's worktree, reported so Claudio ties it to the item. */
export interface FlowRunDocument {
  /** Relative to the project, inside the documents folder (`docs/specs/agn-28-board.md`) */
  path: string;
  kind: DocumentKind;
}

/**
 * The structured result every flow run ends with, through the CLI's `--json-schema`. `summary`
 * becomes the member's comment on the item; `verdict` is QA's only.
 */
export interface FlowRunResult {
  summary: string;
  verdict?: FlowVerdict;
  /** Verification only: every acceptance criterion of the item, each judged on its own */
  criteria?: FlowCriterionResult[];
  memoryProposals: FlowMemoryProposal[];
  documents: FlowRunDocument[];
}

/**
 * What a journal entry records: `closed`, an item reached `done` (written once per item); `decision`,
 * a decision taken; `memory`, an approved memory proposal addressed to the journal; `note`, anything
 * else a person wrote by hand.
 */
export type JournalEntryKind = 'closed' | 'decision' | 'memory' | 'note';

/**
 * Whether an entry binds (docs/mesh-shared-memory.md): `proposed`, a decision or a memory entry of a
 * shared project that still waits for the approvals its approval rule asks for; `approved`, binding
 * (every entry of a project that is not shared, every note); `superseded`, a decision an approved one
 * replaced, still searchable but ranked down and marked; `withdrawn`, a proposal a member with write access
 * withdrew before it bound (`POST /journal/:entryId/withdraw`): it never binds, and stays as a record.
 */
export type JournalEntryStatus = 'proposed' | 'approved' | 'superseded' | 'withdrawn';

/** An option a decision weighed and rejected, and why */
export interface JournalRejectedOption {
  option: string;
  why: string | null;
}

/** A decision's structure (plan §6.2); `JournalEntry.text` is it written out */
export interface JournalDecision {
  title: string;
  /** Why it came up */
  context: string;
  /** What was decided */
  decided: string;
  rejected: JournalRejectedOption[];
  /** Other work items it is about, besides `itemId`: those that are here */
  items: string[];
  /** Chats it came from: ids of the device that wrote it */
  chats: string[];
  /** Files it is about, relative to the project */
  files: string[];
  /** The decision it replaces */
  supersedes: string | null;
  /** The approved decisions that replaced it */
  supersededBy: string[];
}

/** One approval of an entry: who gave it and when */
export interface JournalApproval {
  by: WorkItemActor;
  at: string;
}

/**
 * One entry of a project's journal, Claudio's own record of decisions and closed items. The newest
 * are handed to every flow run with `--append-system-prompt`.
 */
export interface JournalEntry {
  id: string;
  projectId: string;
  kind: JournalEntryKind;
  /** Markdown; for `closed`, the item's title as it was */
  text: string;
  itemId: string | null;
  /** Filled in when read; null when there is no item or it is gone */
  item: WorkItemRef | null;
  /** Who wrote or proposed it: the person, or the agent and its role */
  author: WorkItemActor;
  /** Who approved it: the move to `done` for `closed`, the proposal for `memory`; null for what a person wrote */
  approvedBy: WorkItemActor | null;
  /** The proposal it came from */
  proposalId: string | null;
  /** A document it refers to (an architecture decision), relative to the project */
  documentPath: string | null;
  /** For `closed`: the chats and orchestration tasks that worked on the item */
  sources: WorkItemSource[];
  createdAt: string;
  status: JournalEntryStatus;
  /** A decision's structure; null for any other kind */
  decision: JournalDecision | null;
  /** In a shared project, who approved a decision or a memory entry, oldest first */
  approvals: JournalApproval[];
  /** Approvals it needs before it binds; 0 when it needs none (a note, a closed item, a project that is not shared) */
  approvalsNeeded: number;
  /** Whether this person may approve it now: it is proposed, they are an approver and have not approved it yet */
  mayApprove: boolean;
  /** Whether this person may withdraw it now: it is a proposal of a shared project and they are a member with write access */
  mayWithdraw: boolean;
  /** Who withdrew it and when; null unless `withdrawn` */
  withdrawal: JournalApproval | null;
  /**
   * In a shared project, the entry's id in the shared log, the same on every member's device; null for
   * an entry that stays on this device (a closed item, which each device writes when the item reaches done)
   */
  sharedId: string | null;
}

// Lessons: what a person's corrections taught, kept as rows because they accumulate and decay.

/** proposed: waits for the person; active: handed to runs; retired: kept, not handed; rejected: refused, never proposed again; superseded: replaced by its global copy */
export type LessonStatus = 'proposed' | 'active' | 'retired' | 'rejected' | 'superseded';
/** Why a lesson stopped being handed */
export type LessonRetiredReason = 'person' | 'decayed' | 'instructions' | 'merged' | 'contradicted';
/** What the person did that a lesson rests on */
export type LessonSignalKind = 'correction' | 'hint' | 'denied' | 'cancelled' | 'reverted' | 'rewound' | 'interrupted' | 'repeated-error' | 'rejected-proposal';

export interface LessonEvidence {
  id: string;
  signal: LessonSignalKind;
  /** The person's own words, as written (any language), redacted; empty for a denial without a message */
  quote: string;
  /** What the agent had just done, in English, redacted: "Edit src/cart.ts", "Bash: npm install" */
  context: string;
  chatId: string | null;
  /** Filled in when read: null when the chat is gone, which the UI says */
  chatTitle: string | null;
  /** The transcript line it points at, for the chat's "jump to" link */
  entryUuid: string | null;
  at: string;
}

export interface Lesson {
  id: string;
  /** `L-<seq>`, stable, what runs and people refer to */
  key: string;
  /** Null for a global lesson */
  projectId: string | null;
  status: LessonStatus;
  /** When it applies: English, starting with "When", at most 160 characters */
  trigger: string;
  /** What to do or avoid then: at most 240 characters, behaviour only */
  action: string;
  /** Stored base confidence, 0.3 to 0.95 */
  confidence: number;
  /** After decay, as of the read; what delivery compares */
  effectiveConfidence: number;
  /** Whether it is handed to runs now */
  delivered: boolean;
  seenCount: number;
  pinned: boolean;
  /** About one command, tool or path: a candidate for a guard rule (plans/guards.md) */
  mechanical: boolean;
  /** The miner said it conflicts with CLAUDE.md */
  conflictsWithInstructions: boolean;
  /** The lesson it contradicts, when the person kept both */
  contradicts: string | null;
  /** A project lesson that overrides this global one in its project */
  overrides: string | null;
  /** For a global lesson: the project lesson it was promoted from */
  promotedFrom: string | null;
  /** Active lessons in other projects that say the same (similarity rule), counted when read */
  alsoInProjects: number;
  retiredReason: LessonRetiredReason | null;
  proposalId: string | null;
  /** The pending or decided `instructions` proposal made from it */
  instructionsProposalId: string | null;
  evidence: LessonEvidence[];
  proposedBy: WorkItemActor;
  decidedBy: WorkItemActor | null;
  decidedAt: string | null;
  editedAt: string | null;
  lastSeenAt: string;
  lastConfirmedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface LessonList {
  lessons: Lesson[];
  /** What a run in this project is handed now */
  handed: { lessons: number; bytes: number; budget: number; overBudget: number };
}

export interface UpdateLessonRequest { trigger?: string; action?: string; pinned?: boolean }
export interface RetireLessonRequest { reason?: string }
export interface DemoteLessonRequest { projectId?: string }
export interface LessonInstructionsRequest { section?: string | null }

export type LessonJobStatus = 'queued' | 'deferred' | 'running' | 'done' | 'skipped' | 'failed' | 'cancelled';
export type LessonJobTrigger = 'run-ended' | 'rejected-proposal' | 'manual';
/** Why a finished job proposed nothing, or what it dropped */
export type LessonJobOutcome = 'proposed' | 'nothing' | 'shadow' | 'gate-no' | 'gate-unavailable' | 'daily-cap' | 'rate-limited' | 'invalid-output' | 'interrupted' | 'chat-removed' | 'over-budget';
export interface LessonJob {
  id: string;
  projectId: string;
  chatId: string | null;
  trigger: LessonJobTrigger;
  status: LessonJobStatus;
  outcome: LessonJobOutcome | null;
  signals: number;
  candidates: number;
  proposed: number;
  merged: number;
  /** Candidates dropped, by reason (`command-like`, `secret`, `url`, `suspicious`, `not-english`, `restates-instructions`, `duplicate-rejected`, `no-signal`, `too-long`, `empty`) */
  dropped: Record<string, number>;
  costUsd: number | null;
  decisionId: string | null;
  attempts: number;
  nextAt: string | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** `lessons.json`: the global settings document */
export interface LessonSettings {
  manualMining: boolean;
  miner: { model: string; effort: Effort | null; maxCostUsd: number; deadlineSeconds: number };
  caps: { perProjectDailyUsd: number; globalDailyUsd: number; perChatMinMinutes: number; perProjectDailyJobs: number };
  confidence: { approveFloor: number; deliverAt: number; seenStep: number; confirmStep: number; max: number };
  decay: { graceDays: number; periodDays: number; step: number; retireBelow: number };
  delivery: { handoffBytes: number; looseChats: boolean };
  signals: { repeatedErrorsTrigger: boolean };
}

/** In the project's settings document (`ProjectSettings.lessons`) */
export interface ProjectLessonsSettings {
  /** Interactive chats in the project get the Lessons section (default true) */
  deliverToChats: boolean;
  /** Orchestration workers, the integrator, the fixer and the planner get it (default true) */
  deliverToWorkers: boolean;
  /** Global lessons are handed in this project too (default true) */
  useGlobal: boolean;
}

/** `GET /projects/:id/journal?limit=&before=`, newest first. */
export interface JournalPage {
  entries: JournalEntry[];
  /** Every entry of the project */
  total: number;
  /** What a flow run is handed: the newest entries that fit the cap */
  handed: { entries: number; bytes: number; lessons: number; lessonBytes: number };
  /** Pass as `before` for the next page; null on the last */
  nextBefore: string | null;
}

/**
 * An entry written by hand. `closed` and `memory` are Claudio's to write. A note needs `text`; a
 * decision needs `text` or `decided`, and may give its structure: with any of `title`, `context`,
 * `decided` or `rejected`, its `text` is written out from them.
 */
export interface CreateJournalEntryRequest {
  text?: string;
  /** Default `note` */
  kind?: Extract<JournalEntryKind, 'decision' | 'note'>;
  itemId?: string | null;
  documentPath?: string | null;
  /** A decision's title: its first line when absent */
  title?: string;
  context?: string;
  decided?: string;
  rejected?: Array<{ option: string; why?: string | null }>;
  /** Other work items of the project it is about */
  items?: string[];
  chats?: string[];
  /** Paths relative to the project */
  files?: string[];
  /** The decision of this project it replaces */
  supersedes?: string | null;
}

/**
 * Where an approved proposal is written: `instructions`, the project's `CLAUDE.md` (under `section`
 * when given, a heading of it); `memory`, a file of the project's CLI memory directory (`file`,
 * appended to, or created and indexed in `MEMORY.md`); `journal`, a `memory` entry of the journal;
 * `rule`, a path-scoped rule file of the project's `.claude/rules/` (`file`, loaded by the CLI only
 * for the files `paths` matches), which keeps guidance that concerns part of the project out of
 * `CLAUDE.md`; `lesson`, a row of the lessons store (`MemoryProposal.lesson`), which approval makes
 * active. Only the lesson miner proposes it: a lesson rests on a person's correction, so flow runs
 * and chats cannot.
 */
export type MemoryProposalTargetKind = 'instructions' | 'memory' | 'journal' | 'rule' | 'lesson';

/** Flat rather than a union so it maps onto one row; the fields that do not apply are null. */
export interface MemoryProposalTarget {
  kind: MemoryProposalTargetKind;
  /** For `memory`: the file name (`tests.md`) */
  file: string | null;
  /** For `instructions`: the heading it goes under; null appends at the end */
  section: string | null;
  /** For `rule`: the globs, relative to the project, the rule is for (1 to 10); null or absent for the other kinds */
  paths?: string[] | null;
}

export type MemoryProposalStatus = 'pending' | 'approved' | 'rejected';

/** A memory entry a team member proposed. Nothing is written until the person approves it. */
export interface MemoryProposal {
  id: string;
  projectId: string;
  target: MemoryProposalTarget;
  /** As proposed */
  text: string;
  reason: string;
  status: MemoryProposalStatus;
  /** The agent and its role */
  proposedBy: WorkItemActor;
  /** The chat it came from */
  source: WorkItemSource | null;
  flowRunId: string | null;
  itemId: string | null;
  /** Filled in when read; null when there is no item or it is gone */
  item: WorkItemRef | null;
  /** What was written, when the person edited it before approving; null otherwise */
  approvedText: string | null;
  /** The person, once decided */
  decidedBy: WorkItemActor | null;
  decidedAt: string | null;
  /** Why it was rejected, when the person said */
  rejectReason: string | null;
  /** The journal entry an approval to the journal wrote */
  journalEntryId: string | null;
  /** Filled in when read, for `target.kind === 'lesson'`: the lesson and its evidence, which the card shows */
  lesson: Lesson | null;
  /** Set for an `instructions` proposal made from a lesson, so the lesson can be retired once it is approved */
  lessonId: string | null;
  createdAt: string;
}

export interface ApproveMemoryProposalRequest {
  /** The text to write instead of the proposed one */
  text?: string;
  /** For a `lesson` proposal: the person's edit of it, kept in their words */
  lesson?: { trigger: string; action: string };
  /** For a `lesson` proposal: approve it by folding it into this existing lesson instead of adding one */
  mergeInto?: string;
  /** For a `lesson` proposal: contradicted lessons to retire with the approval */
  retire?: string[];
  /** For a `lesson` proposal: keep a contradicted lesson too, marking both */
  keepBoth?: boolean;
  /** For an `instructions` proposal made from a lesson: the sha256 of the `CLAUDE.md` the person saw the diff against, so a file that changed since is refused */
  previewOf?: string;
  /** For an `instructions` target: the heading to write under instead of the proposed one; empty for the end of the file */
  section?: string;
  /** For a `rule` target: the rule file to write instead of the proposed one, when that name is taken by a rule with other paths */
  file?: string;  /**
   * For a `journal` target: write it as a decision with this structure instead of a memory entry. The
   * person proposes it as their own (decision 9.4 C: the agent drafts, a person proposes), so in a shared
   * project it travels as theirs and waits for the approval rule like any decision. The chat it came
   * from is kept in `chats`.
   */
  decision?: Pick<CreateJournalEntryRequest, 'title' | 'context' | 'decided' | 'rejected' | 'supersedes'>;
}

/** What approving an `instructions` proposal would do to `CLAUDE.md`, shown as a diff before anything is written. */
export interface MemoryProposalPreview {
  path: 'CLAUDE.md';
  exists: boolean;
  /** Of the file as read, which the approval sends back as `previewOf` */
  sha256: string;
  /** Unified text, drawn by `DiffView` */
  diff: string;
  bytesAfter: number;
}

export interface PreviewMemoryProposalRequest {
  /** The text to preview instead of the proposed one, while the person edits it */
  text?: string;
  /** The heading to preview under instead of the proposed one, while the person picks it */
  section?: string;
}

export interface RejectMemoryProposalRequest {
  reason?: string;
}

/**
 * What a document tied to a work item is: `spec`, a specification (the Product Owner's, refining);
 * `adr`, an architecture decision; `report`, a verification report (QA's); `doc`, anything else.
 */
export type DocumentKind = 'spec' | 'adr' | 'report' | 'doc';

/** A work item a document is tied to, as a `document` link. */
export interface DocumentTie {
  linkId: string;
  item: WorkItemRef;
  kind: DocumentKind;
  /** The part it played in the item's life; `reference` when tied by hand */
  linkRole: WorkItemLinkRole;
  /** The team role that wrote it; null when a person tied it */
  teamRole: string | null;
  /** The chat that wrote it */
  chatId: string | null;
  createdAt: string;
}

/** A file or directory of the documents folder. Only Markdown files are listed. */
export interface DocumentNode {
  name: string;
  /** Relative to the project, `/`-separated (`docs/specs/agn-28-board.md`) */
  path: string;
  type: 'file' | 'dir';
  /** For a directory, its entries, directories first; absent for a file */
  children?: DocumentNode[];
  /** For a directory, the Markdown files under it at any depth */
  fileCount?: number;
  /** For a file: its first `# ` heading, when it has one */
  title?: string | null;
  size?: number;
  updatedAt?: string | null;
  /** For a file, the items it is tied to; empty for a directory */
  ties: DocumentTie[];
}

/** `GET /projects/:id/documents`: the tree of the documents folder. */
export interface ProjectDocuments {
  projectId: string;
  /** `documents.path`, relative to the project (`docs`) */
  root: string;
  /** The folder is on disk */
  exists: boolean;
  /** The folder's entries, directories first */
  tree: DocumentNode[];
  fileCount: number;
  /** Files tied to at least one item */
  tiedCount: number;
}

/** `GET /projects/:id/documents/file?path=`. */
export interface DocumentFile {
  /** Relative to the project */
  path: string;
  content: string;
  title: string | null;
  size: number;
  updatedAt: string | null;
  ties: DocumentTie[];
}

/** `PUT /projects/:id/documents/file?path=`: creates or replaces a Markdown file of the documents folder. */
export interface WriteDocumentRequest {
  content: string;
  /**
   * The `updatedAt` the editor started from; when the file changed since (an agent wrote it), the
   * write is refused with 409 instead of overwriting it. Absent writes whatever is there.
   */
  baseUpdatedAt?: string | null;
}

/** `POST /work-items/:itemId/documents`: ties a document of the project to an item by hand, role `reference`. */
export interface TieDocumentRequest {
  /** Relative to the project, inside the documents folder */
  path: string;
  /** Default `doc` */
  kind?: DocumentKind;
}

// ---------- The project assistant: suggested team, resources and work items ----------
//
// Orchestration 4 of docs/plans/project-ecosystem.md (decisions 35 to 37). An assistant run is a chat
// through the CLI in the project's directory, read-only (the read tools, and `Bash` limited to
// `git log`, `git status` and `ls`), that answers through `--json-schema`. It never writes a file:
// each proposal is accepted or discarded on its own, and only an accept makes Claudio write
// something, through the service that owns it (the team, the work items, the resources). It runs on
// demand or when a project is created, never on a schedule.

/**
 * `project`: team, resources and first work items, after creating a project or on demand from its
 * page. `work-items`: "Suggest tasks" on the board. `resources`: "Suggest" on the Resources tab, or
 * "Create with AI" for one resource from a description. `evals`: "Draft cases" in an eval's editor (Phase 2).
 */
export type AssistantRunKind = 'project' | 'work-items' | 'resources' | 'evals';

/**
 * `running` has its chat, or is about to; `completed` answered and its proposals are served;
 * `failed` ended without a readable answer (the chat failed, the result did not match the schema, or
 * a restart cut it and it could not be started again); `stopped` a person stopped it. A finished run
 * never runs again: "Suggest again" is a new run.
 */
export type AssistantRunStatus = 'running' | 'completed' | 'failed' | 'stopped';

/** The resources an assistant proposes or creates: the ones a project's `.claude/` holds as Markdown. */
export type AssistantResourceKind = Extract<ResourceKind, 'agents' | 'skills' | 'commands' | 'rules'>;

/**
 * What an entry of "what it read" is: the project's files (`file`, `dir`), the CLI's `instructions`
 * (`CLAUDE.md`) and `memory`, Claudio's `journal`, `work-items` and `milestones` (so it does not
 * propose them again), the `team`, the `resources`, the CLI's `chats` in the directory and the `git`
 * history.
 */
export type AssistantSourceKind =
  | 'file'
  | 'dir'
  | 'instructions'
  | 'memory'
  | 'journal'
  | 'work-items'
  | 'milestones'
  | 'team'
  | 'resources'
  | 'chats'
  | 'git';

/**
 * `pending`: it will read it later ("after"); `reading`: now; `read`: all of it; `partial`: some of
 * it (`count` of `total`); `missing`: it looked and there is none (`CLAUDE.md` does not exist).
 */
export type AssistantSourceState = 'pending' | 'reading' | 'read' | 'partial' | 'missing';

/** What `count` and `total` count, which a client words ("142 lines", "23 chats", "14 of 20"). */
export type AssistantSourceUnit = 'lines' | 'files' | 'documents' | 'chats' | 'commits' | 'items' | 'entries' | 'members';

/**
 * One entry of what a run read ("See what it read"): kept on the run, filled in from the chat's tool
 * calls and from what Claudio handed it (its journal, its work items, its team, its resources).
 */
export interface AssistantSource {
  kind: AssistantSourceKind;
  /** Relative to the project, `/`-separated, a directory ending in `/` (`docs/`); null for what is not a path */
  path: string | null;
  state: AssistantSourceState;
  count: number | null;
  /** For `partial`, how many there were */
  total: number | null;
  unit: AssistantSourceUnit | null;
  /** A few names a client may list beside it: the open milestones (`v0.20`), the files of a group */
  names: string[];
}

/**
 * Something a `project` run found, shown as a tag ("TypeScript", "Fastify"): `stack` is what the
 * project uses, `gap` is what it lacks ("no CI").
 */
export interface AssistantFinding {
  kind: 'stack' | 'gap';
  label: string;
}

/** `pending` waits for the person; `superseded` was pending when the person asked to suggest again. */
export type AssistantProposalStatus = 'pending' | 'accepted' | 'discarded' | 'superseded';

export type AssistantProposalKind = 'team-member' | 'resource' | 'work-item' | 'eval-case';

/** How many proposals of a kind a run made, by status: "2 of 6 accepted", "3 to review". */
export interface AssistantProposalCount {
  total: number;
  pending: number;
  accepted: number;
  discarded: number;
  superseded: number;
}

/** An assistant run as `GET /projects/:id/assistant/runs` lists it; `GET /assistant/runs/:runId` adds its proposals. */
export interface AssistantRun {
  id: string;
  projectId: string;
  kind: AssistantRunKind;
  status: AssistantRunStatus;
  /** Model alias or id the chat ran with; `sonnet` unless the request chose another */
  model: string;
  /** The effort the chat ran with; null when none was passed, absent on a run stored before it was kept */
  effort?: Effort | null;
  /** What the person described: the one resource "Create with AI" builds, or what an empty project is for */
  description: string | null;
  /**
   * For a `work-items` run, what to look for ("Suggest tasks"'s focus, {@link StartAssistantRunRequest.focus});
   * absent or null otherwise, and on a run stored before it was its own field
   */
  focus?: string | null;
  /** For an `evals` run, the eval it drafts cases for; absent or null otherwise */
  evalName?: string | null;
  /**
   * The person's language when it started, which its chat's title is written in, kept so a run
   * started again after a restart words it the same. Absent on a run stored before it was kept,
   * which reads as `en`.
   */
  language?: ClaudioLanguage;
  /** For a `resources` run from a description, the kind of the one resource it builds; null otherwise */
  resourceKind: AssistantResourceKind | null;
  /**
   * The chat it runs in, which counts in Usage like any other. Null while starting, and for a run with
   * nothing to read ({@link AssistantRun.empty}), which starts no chat.
   */
  chatId: string | null;
  /** What the chat is doing now, filled in when read while it runs */
  activity?: ChatActivity | null;
  /**
   * The project had nothing to read: no files, no chats, no git history. No chat was started; a
   * `project` run offers the template's team, and asks for a description to propose work items.
   */
  empty: boolean;
  /** The template whose team it offered as the starting point; null when it proposed none */
  template: ProjectTemplateId | null;
  /** What it read, in the order it read it; entries still `pending` while it runs */
  sources: AssistantSource[];
  /** For a `project` run; empty for the others and until the answer comes */
  findings: AssistantFinding[];
  /** Proposals by kind; a kind the run does not propose counts zero */
  counts: Record<AssistantProposalKind, AssistantProposalCount>;
  /** The chat's cost so far, then its total; null when the CLI reported none (or no chat was started) */
  costUsd: number | null;
  /** From start to end; null while it runs */
  durationMs: number | null;
  /** Why it failed; null unless `failed` */
  error: Localized | null;
  /** The finished run of the same kind whose pending proposals this one superseded ("Suggest again") */
  supersedes: string | null;
  /** The run that superseded this one's pending proposals; null while none has */
  supersededBy: string | null;
  startedAt: string;
  endedAt: string | null;
}

/** `GET /assistant/runs/:runId`, and what starting or stopping one answers. */
export interface AssistantRunDetail extends AssistantRun {
  /** Every proposal it made, whatever its status, by kind then in the order it proposed them */
  proposals: AssistantProposal[];
  /**
   * "Create with AI" while it runs: the one resource as the chat is writing it, read from its partial
   * structured output or its stream, so the editor opens at once and fills in. Absent or null for
   * every other run, and once the run ended (its proposal carries the whole file). Refreshed through
   * `assistant.run` events with the action `read`.
   */
  draft?: AssistantResourceDraft | null;
}

/** The resource a running "Create with AI" has written so far; nothing of it is saved. */
export interface AssistantResourceDraft {
  kind: AssistantResourceKind;
  /** Null until the chat has written it */
  name: string | null;
  /** What it has written of the whole file so far, frontmatter included; empty before the first part */
  content: string;
}

/**
 * `POST /projects/:id/assistant/runs`. One run at a time per project and kind: a second one while
 * one runs is refused with 409. A new run leaves the previous one's pending proposals as they are,
 * unless `supersede` says to set them aside ("Suggest again").
 */
export interface StartAssistantRunRequest {
  kind: AssistantRunKind;
  /** Default `sonnet` (`DEFAULT_ASSISTANT_MODEL`) */
  model?: string;
  /** Absent takes the recommendation for the model (`assistant`); none for a model it does not know */
  effort?: Effort;
  /**
   * For a `resources` run, the one resource to build ("Create with AI"), with `resourceKind`; for a
   * `project` or `work-items` run, what the project is for when there is nothing to read
   */
  description?: string;
  /**
   * For a `work-items` run ("Suggest tasks"), what to look for ("the checkout's error handling"): the
   * prompt words it as the area to propose work in, not as what the project is for. Refused on
   * the other kinds. The language is not a field: it is the request's `Accept-Language`.
   */
  focus?: string;
  /** Required with a `resources` run's `description` */
  resourceKind?: AssistantResourceKind;
  /** Required with an `evals` run: the eval to draft cases for. Refused on the other kinds */
  evalName?: string;
  /** Mark the pending proposals of the latest finished run of this kind `superseded`. Default false */
  supersede?: boolean;
}

/** A role of the team the assistant proposes, as the member it would add. */
export interface ProposedTeamMember extends ProjectTeamRole {
  /** Name of the agent file it would write in `.claude/agents/`, without `.md` */
  agent: string;
  /** Paths or globs it may write; empty means nothing but work items ("writes: nothing, only tasks") */
  writes: string[];
  /** One of the template's roles; false for one the project needs beyond it ("outside the template") */
  fromTemplate: boolean;
  /** The agent file's `description`, what the CLI picks it by */
  description: string;
  /** The agent file's body; empty lets the team service write its starting one */
  instructions: string;
  /** The effort recommended for its model in the flow; null or absent for a model with no recommendation */
  effort?: Effort | null;
  /** Why that effort, as a code a client words; null or absent without one */
  effortReason?: EffortReason | null;
}

/** A resource the assistant proposes: a whole file, opened in the editor before anything is saved. */
export interface ProposedResource {
  kind: AssistantResourceKind;
  /** File or directory name, without extension; a command's without its `/` */
  name: string;
  /** One line, as its frontmatter says it */
  description: string;
  /** The whole file, frontmatter included (a skill's `SKILL.md`) */
  content: string;
  /** Where it is meant to go: the project by default (decision 37) */
  scope: ConfigScopeKind;
  /**
   * Where it would be saved, relative to its scope's root: the project (`.claude/agents/x.md`, a
   * skill's directory `.claude/skills/x/`), or the Claude config dir for `user` (`agents/x.md`)
   */
  path: string;
}

/** A work item the assistant proposes, created in `backlog` when accepted. */
export interface ProposedWorkItem {
  type: WorkItemType;
  title: string;
  /** Markdown */
  description: string;
  priority: WorkItemPriority;
  labels: string[];
  acceptanceCriteria: NewAcceptanceCriterion[];
  /** An existing epic of the project it belongs to */
  epicId: string | null;
  /** Filled in when read; null without one or once it is gone */
  epic: WorkItemRef | null;
  /**
   * An existing item it resembles ("Similar to AGN-45"), filled in when read; such a proposal starts
   * unselected where a client offers a selection
   */
  similarTo: WorkItemRef | null;
}

/** What every proposal carries, whatever its kind. */
export interface AssistantProposalBase {
  id: string;
  runId: string;
  projectId: string;
  status: AssistantProposalStatus;
  /** Why it proposes it, one or two sentences; for a work item, its first comment once accepted */
  reason: string;
  /** Its place among the run's proposals of the same kind */
  position: number;
  /** Who accepted or discarded it last; null while pending (and again once restored) */
  decidedBy: WorkItemActor | null;
  decidedAt: string | null;
  createdAt: string;
}

/** Accepting it adds the member through the team service, agent file included. */
export interface AssistantTeamMemberProposal extends AssistantProposalBase {
  kind: 'team-member';
  member: ProposedTeamMember;
  /** The member as added, by agent file name, once accepted; null otherwise */
  acceptedAgent: string | null;
}

/**
 * Accepting it is saving it: the editor opens the proposal unsaved, and its save is the accept, with
 * what the person edited ({@link AcceptAssistantProposalRequest.resource}).
 */
export interface AssistantResourceProposal extends AssistantProposalBase {
  kind: 'resource';
  resource: ProposedResource;
  /** Where it was saved, once accepted: its scope and its path there; null otherwise */
  saved: { scope: ConfigScopeKind; name: string; path: string } | null;
}

/** Accepting it creates the item in `backlog`, with the reason as its first comment. */
export interface AssistantWorkItemProposal extends AssistantProposalBase {
  kind: 'work-item';
  workItem: ProposedWorkItem;
  /** The item it created, once accepted ("created · PAG-1"); null otherwise, or once it is gone */
  created: WorkItemRef | null;
}

/**
 * Phase 2: a case drafted for an existing eval, with prompts at each pressure level and deterministic
 * expectations first. Accepting appends it to the eval file through the write that takes `ifMatch`.
 */
export interface AssistantEvalCaseProposal extends AssistantProposalBase {
  kind: 'eval-case';
  /** The eval the case is for */
  evalName: string;
  case: EvalCase;
  /** The case as appended, by id, once accepted; null otherwise */
  acceptedCaseId: string | null;
}

/** One proposal of a run, accepted or discarded on its own (decision 36). */
export type AssistantProposal =
  | AssistantTeamMemberProposal
  | AssistantResourceProposal
  | AssistantWorkItemProposal
  | AssistantEvalCaseProposal;

/**
 * `POST /assistant/proposals/:proposalId/accept`, with what the person changed before accepting;
 * only the part that matches the proposal's kind is read, and a field left out keeps the proposed
 * value. Accepting a proposal that is not `pending` is refused with 409.
 */
export interface AcceptAssistantProposalRequest {
  member?: Partial<Omit<ProposedTeamMember, 'fromTemplate'>>;
  /** The editor's save: the name, content and scope the person left */
  resource?: { name?: string; content?: string; scope?: ConfigScopeKind };
  workItem?: Partial<Omit<ProposedWorkItem, 'epic' | 'similarTo'>>;
  /** What the person edited of an `eval-case`, and the SHA of the eval file they saw (`ifMatch`) */
  evalCase?: { case?: EvalCase; ifMatch: string };
}

// ---------- What changed on disk ----------
//
// An agent's real output is the diff, not its report. Everything here comes from `git` (`log`,
// `diff --numstat`, `--name-status`, `status --porcelain`) except {@link TouchedFile}, which is
// what is left when there is no repository to ask.

/** One commit, as `git log` reports it. */
export interface Commit {
  hash: string;
  subject: string;
  author: string;
  /** Author date, ISO 8601 */
  at: string;
}

export type ChangedFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface ChangedFile {
  path: string;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  /** Where a rename came from */
  previousPath?: string;
  /** Git printed `-` for both counts: there are no lines to count, and no diff to draw */
  binary?: boolean;
}

/** What a branch has done: the work it committed, and what it has not committed yet. */
export interface ChangeSummary {
  /** Null when the worktree is on a detached head */
  branch: string | null;
  /** What `branch` is compared against: the commit the worktree branched from */
  base: string | null;
  /** Commits on `branch` that `base` does not have */
  ahead: number;
  /** Newest first */
  commits: Commit[];
  /** Files the commits changed, against `base` */
  files: ChangedFile[];
  /** Working-tree changes that are in no commit, staged or not */
  uncommitted: ChangedFile[];
  /**
   * Every file that differs between `base` and the working tree, committed or not, untracked
   * included, with those counts: what the default diff of a file shows. Left out of a summary
   * scoped to one commit or to the uncommitted work.
   */
  working?: ChangedFile[];
}

/**
 * How many unchanged lines a diff keeps around each change: a number (0–500), or `full` for the
 * whole file.
 */
export type DiffContext = number | 'full';

/** One file's diff, unified, exactly as git prints it. */
export interface FileDiff {
  path: string;
  diff: string;
  /** True when the diff carries the whole file: `context=full` was asked for and honoured */
  full: boolean;
}

/** The tools whose calls become the steps of the Step by step lens. */
export type EditStepTool = 'Edit' | 'MultiEdit' | 'Write' | 'NotebookEdit';

/** One successful edit of a chat's main transcript, with the patch the CLI stored for it. */
export interface EditStep {
  /** The `tool_use` id */
  id: string;
  /** 1-based, in the order the calls were made */
  index: number;
  /** When the call was made (ISO 8601); null when the entry carries no timestamp */
  at: string | null;
  tool: EditStepTool;
  /**
   * Relative to the git top level when the chat works in a checkout, to the chat's directory
   * otherwise; absolute when the file is outside it
   */
  path: string;
  additions: number;
  deletions: number;
  /** Unified diff (`@@` hunks only); `''` when the transcript kept no patch */
  diff: string;
  /** A `Write` that created the file */
  created: boolean;
  /** The last thing the assistant wrote before the call, clipped to 280 characters; null when none */
  intent: string | null;
  /**
   * 0-based index, in the space `GET /chats/:id` pages with sidechains off, of the entry that holds
   * the `tool_use`; null when unknown
   */
  entryIndex: number | null;
  /** The call has no result yet: the chat is still working on it */
  pending: boolean;
  /**
   * How risky the call is, scored from its input and the chat's directory; absent when `low`, so a
   * client draws a tag only where there is something to say. A reading aid: nothing is blocked by it.
   */
  risk?: ToolRisk;
}

/** A file a chat wrote where git cannot answer, read from the chat's own transcript. */
export interface TouchedFile {
  path: string;
  /** When the tool call that touched it ran */
  at: string;
  /** The tool that did it: `Write`, `Edit`, `NotebookEdit` */
  tool: string;
}

/**
 * What a chat changed. A chat in a git checkout has a `summary`; one working somewhere else has
 * none, and then the transcript is the only honest record of what it wrote.
 */
export interface ChatChanges {
  /** Null when the chat's directory is not a git checkout */
  summary: ChangeSummary | null;
  /** What the chat's `Write`/`Edit`/`NotebookEdit` calls touched, newest first */
  touched: TouchedFile[];
}

/** One item of a worker's own checklist, from its `TaskCreate`/`TaskUpdate`/`TodoWrite` calls. */
export interface ChecklistItem {
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
}

/** A worker's plan for itself, as of its last update. */
export interface Checklist {
  items: ChecklistItem[];
  /** When the worker last rewrote it; null when it never wrote one */
  updatedAt: string | null;
}

// ---------- Server strings ----------

/** The figures a server string was built from, so a translation can put them back in its own order. */
export type LocalizedParams = Record<string, string | number>;

/**
 * A sentence the server writes, with a stable key beside it. The API answers in English and reads
 * as it is; a client that knows the code says the same thing in its own language, and one that
 * does not shows `text`.
 */
export interface Localized {
  /** Stable across releases: a translation is keyed by it */
  code: string;
  params?: LocalizedParams;
  /** The English sentence, always present */
  text: string;
}

/**
 * The languages Claudio speaks. A chat Claudio starts on its own is listed by the first line of its
 * prompt, so that line is written in the person's language, read from the request's
 * `Accept-Language` (`claudioLanguage`) and kept on what runs later or again (an assistant run, a
 * flow run); the instructions for Claude after it may stay in English.
 */
export type ClaudioLanguage = 'en' | 'es';

// ---------- Orchestration ----------

export interface OrchestrationTaskSpec {
  id: string;
  name: string;
  prompt: string;
  dependsOn?: string[];
  cwd?: string;
  model?: string;
  /** Takes the orchestration's, then the recommendation for the model (`worker`); ignored on the `workflow` engine */
  effort?: Effort;
  /** What this worker may spend before Claudio stops it; the graph's default when absent */
  limits?: TaskLimits;
  /**
   * The work item this node works on, as a draft built from a selection names it. Launching links
   * the node to the item, which then follows the node's status. Must be a work item of a project
   * whose Board module is on, and at most one node per item.
   */
  workItemId?: string;
  /**
   * Runs this task on one of the person's devices, by its id or its name (docs/mesh-placement.md).
   * Needs the graph engine with a worktree per task; a device that cannot take it fails the task
   * with the reason. Absent, placement chooses when it is on, and the task runs here when it is off.
   */
  device?: string;
  /** This worker's coordination tools, over the graph's {@link OrchestrationSpec.meshTools}; absent takes the graph's */
  meshTools?: boolean;
}

/**
 * How a graph runs:
 *   graph     every task is its own `claude -p` process, optionally in its own worktree and branch,
 *             merged into one integration branch at the end
 *   workflow  every task is a subagent of one Claude Code session, driven by a workflow script
 *             Claudio generates from the graph: cheaper and resumable from cache, but in the
 *             project directory, so for work that does not change files in parallel
 */
export type OrchestrationEngine = 'graph' | 'workflow';

export interface OrchestrationSpec {
  name: string;
  /** The planner run whose draft filled this form; absent for a template, a relaunch or a work item */
  plannerRunId?: string | null;
  objective?: string;
  /** Default `graph` */
  engine?: OrchestrationEngine;
  /** Why the planner chose the engine, shown next to it in the draft */
  engineReason?: string;
  cwd?: string;
  model?: string;
  /** For the workers that set none, the synthesizer, and, on the `workflow` engine, every task */
  effort?: Effort;
  permissionMode?: PermissionMode;
  /** Max agents running in parallel (default 3) */
  concurrency?: number;
  /** Launch a final agent that synthesizes the results */
  synthesize?: boolean;
  /**
   * Give every task its own git worktree and branch, so parallel workers never write over each
   * other — and never edit the checkout the wrapper itself is running from.
   */
  worktree?: boolean;
  /** Attempts a failed task gets in total, the first included, before a person has to decide (default 2) */
  maxAttempts?: number;
  /**
   * Tools every worker may use without being asked. A worker has no one to ask unless
   * `permissionPrompts` sends its prompts to the panel, so anything it needs beyond editing files
   * has to be pre-authorised here or approved there.
   */
  allowedTools?: string[];
  /** `host` routes each worker's permission prompts to the panel for a person to answer */
  permissionPrompts?: 'host' | 'none';
  /** Default ceiling for every task that does not set its own */
  limits?: TaskLimits;
  /** Checks to run on the integration branch once the graph is merged; none when absent */
  verification?: VerificationSpec;
  /** Guard override for this graph's runs; kept by templates, relaunch and resume. Absent inherits the global settings */
  guards?: GuardOverride;
  /**
   * Where its tasks may run (docs/mesh-placement.md): `here`, on this device only; `devices`, on any of
   * the person's devices that has room, whatever this device's placement setting. Absent follows the
   * setting (`GET /me/placement`). A pinned task goes to its device either way.
   */
  placement?: OrchestrationPlacementMode;
  /**
   * The coordination tools of a shared project for the workers (docs/mesh-coordination.md#workers-and-flow-runs):
   * the `mesh` toolset of Claudio's MCP server, so parallel workers read and post in the project's
   * channel, message each other and see presence and claims. Absent or `true` gives them to every
   * worker of a graph whose project is shared; `false` gives them to none, unless a task says `true`.
   * A project that is not shared, the workflow engine and the graph's other runs (review, integrator,
   * fixers, synthesis) never get them. A chat's token may send `false` only.
   */
  meshTools?: boolean;
  tasks: OrchestrationTaskSpec[];
}

/** The launch form's switch: "Only here" or "On my devices" */
export type OrchestrationPlacementMode = 'here' | 'devices';

/**
 * `failed` is final: the task's attempts ran out (or it failed in a way a retry cannot mend), and a
 * person decides what happens to it. `blocked`: a task waiting behind one that failed, which is not
 * the same as `pending`, waiting for its turn. `skipped`: that decision, giving the branch up so the
 * graph can finish without it. `stopped` is someone's decision and is never retried on its own;
 * `interrupted` is a task whose execution a wrapper restart cut off, which is: the chat goes on in a
 * new execution, in the worktree it left, while attempts remain.
 */
export type OrchestrationTaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'blocked' | 'skipped' | 'stopped' | 'interrupted';
/** `waiting`: nothing runs and a task failed for good, so integration and synthesis are held back until a person decides. */
export type OrchestrationStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'stopped';

/** Work that stopped to wait for a provider's limit to reset. */
export interface LimitWait {
  provider: ProviderId;
  /** ISO time the limit resets; null when unknown, and the wait ends at the cap */
  resetsAt: string | null;
  moveId: string;
  /** ISO time the wait looks again (its reset, or the next probe of an unknown one); null when due now */
  nextLookAt?: string | null;
  /** `resuming` while the turn is being continued; `waiting` otherwise. Absent on a wait an older Claudio served */
  state?: 'waiting' | 'resuming';
  /** The project's rule, when it is why no account had room; absent otherwise */
  rule?: NoRoomRule;
}

/** A step of a graph that is no task (its integrator, synthesis, a fixer, a reviewer) waiting for its usage limit to reset */
export interface OrchestrationStepWait extends LimitWait {
  role: OrchestrationChatRole;
  chatId: string;
}

export interface OrchestrationTaskState extends OrchestrationTaskSpec {
  status: OrchestrationTaskStatus;
  /** A task Claudio added to the graph itself, not one the person or the planner wrote; a relaunch adds it again */
  builtIn?: 'e2e-specs';
  /** Git worktree this task works in, when the orchestration isolates its workers */
  worktree?: string | null;
  /** Branch created for that worktree */
  branch?: string | null;
  /**
   * The commit the worker started from: where its branch was cut, after any dependencies' branches
   * were merged in. What it changed is everything since; absent on graphs older than this field,
   * which are compared against the graph's `baseCommit`.
   */
  baseCommit?: string | null;
  /** Commit the wrapper made of work the worker left uncommitted, when there was any */
  commit?: string | null;
  /**
   * What a person must look at although the worker's turn ended: the repository's hooks refused the
   * commit Claudio made of the work it left uncommitted (the task is `failed`, its work still in the
   * worktree), or its branch could not be merged into the integration branch (the graph is `failed`).
   * Absent or null when nothing is owed.
   */
  attention?: OrchestrationTaskAttention | null;
  /** Executions of its chat so far, the first included */
  attempts: number;
  /**
   * Times the orchestrator sent the worker back to its chat because its turn ended as a report with
   * work still owed (`openItems`), at most three; absent on a task that never needed it. These are
   * not attempts: nothing failed.
   */
  continuations?: number;
  /** What each continuation changed, in order; absent on a task that never had one or was stored before it was recorded */
  continuationEffects?: ContinuationEffect[];
  runId: string | null;
  sessionId: string | null;
  /** The provider its current chat is on; absent on a task written before providers were chosen */
  provider?: ProviderId;
  /** Set while the task waits for its provider's limit to reset; it stays `running` and keeps its place */
  waiting?: LimitWait | null;
  result: string | null;
  error: string | null;
  startedAt: string | null;
  endedAt: string | null;
  costUsd: number;
  /** Computed while it runs, from the same signals as a chat's; absent once it has ended */
  health?: Health | null;
  /** What the worker's live execution is doing right now; absent once the task has ended */
  activity?: ChatActivity | null;
  /**
   * Where the task's time limit counts from: when it first started, or when a person last sent it
   * around again. `startedAt` cannot serve, since it survives a retry and the limit would trip the
   * moment the person decided the task was worth another go.
   */
  clockStartedAt?: string | null;
  /** What the task had cost when that clock started, so a cost limit counts from the same moment */
  clockCostUsd?: number;
  /**
   * The normalised signature of the error the task's last failed attempt ended with, so a retry that
   * fails the same way is recognised and not repeated; internal, kept in the stored document.
   */
  lastErrorSignature?: string | null;
  /** Tool calls the guard blocked in this task's runs; filled on read from `guard_events` */
  guardBlocks?: number;
  /** Where placement sent it, when it runs on another of the person's devices; absent or null when it never left, `returned` when it came back */
  placement?: OrchestrationTaskPlacement | null;
  /** Earlier placements of a task placed again that still owe a stop or their refs' deletion; internal */
  previousPlacements?: OrchestrationTaskPlacement[];
  /**
   * Turns another agent's message started in the task's chat since its last recorded result: what its
   * worktree holds since is not the task's work, and the integration never commits it as such. Absent
   * (graphs stored before, and most tasks) is none
   */
  agentTurnsAfterResult?: number;
}

/**
 * - `commit-refused`: the repository's commit hooks refused the commit of the work the worker left
 *   uncommitted; `message` is what they said, and the work stays uncommitted in the worktree
 * - `uncommitted`: work in the task's worktree is not committed for a reason that is not a hook's: git
 *   could not commit it (a lock, an unfinished merge with conflicts), or, on a completed task, a turn
 *   after its result changed files the integration leaves out; `message` says which
 * - `merge-conflict`: the task's branch could not be merged into the integration branch; `paths`
 *   are the files that conflicted
 */
export interface OrchestrationTaskAttention {
  kind: 'commit-refused' | 'merge-conflict' | 'uncommitted';
  message: string;
  paths?: string[];
}

export interface Orchestration {
  id: string;
  name: string;
  objective: string | null;
  status: OrchestrationStatus;
  cwd: string;
  model: string | null;
  /** The effort the graph was launched with, for the workers and the synthesizer that set none */
  effort?: Effort | null;
  permissionMode: PermissionMode;
  concurrency: number;
  synthesize: boolean;
  /** Each task gets its own git worktree and branch instead of sharing the checkout */
  worktree: boolean;
  /** Attempts a failed task gets in total, the first included, before it is left for a person to decide */
  maxAttempts: number;
  /** Tools pre-authorised for every worker */
  allowedTools: string[];
  /** Where a worker's permission prompts go */
  permissionPrompts: 'host' | 'none';
  /** The graph's guard override, from the spec it was launched with; absent inherits the global settings */
  guards?: GuardOverride;
  /** As launched ({@link OrchestrationSpec.meshTools}); absent is the default, on in a shared project */
  meshTools?: boolean;
  createdAt: string;
  endedAt: string | null;
  tasks: OrchestrationTaskState[];
  finalResult: string | null;
  costUsd: number;
  /** Commit every worktree branches from, recorded when the graph starts */
  baseCommit?: string | null;
  /** The one branch a worktree graph delivers, built once its tasks finish */
  integration?: OrchestrationIntegration | null;
  /** The newest change request opened for the integration branch; null or absent before one */
  pullRequest?: OrchestrationPullRequest | null;
  /**
   * The steps that are no task waiting for a usage limit to reset, as the graph is read: worked out
   * when it is read, never stored, like a task's `waiting`. Absent when none waits
   */
  stepWaits?: OrchestrationStepWait[];
  /** The synthesis run, so its report can be continued like any other conversation */
  synthesisRunId?: string | null;
  /** When the synthesis run started and ended; absent on graphs stored before they were recorded */
  synthesisStartedAt?: string | null;
  synthesisEndedAt?: string | null;
  engine?: OrchestrationEngine;
  engineReason?: string | null;
  /** The workflow engine's run and script, when the graph runs as a workflow */
  workflow?: OrchestrationWorkflow | null;
  /** Default ceiling for every task that does not set its own */
  limits?: TaskLimits | null;
  /** The checks the graph asked for, kept so a relaunch, a template and a re-run of the checks start from them */
  verificationSpec?: VerificationSpec | null;
  /** What the checks on the integration branch did; absent when the graph asked for none */
  verification?: VerificationState | null;
  /**
   * Why the graph failed when its tasks did not: its checks failed and it was launched with
   * `verification.failGraph`. Null or absent otherwise.
   */
  error?: string | null;
  /** The orchestration this one was relaunched from, when it was */
  relaunchedFrom?: string | null;
  /** The template it was launched from, when it was */
  templateId?: string | null;
  /** The planner run whose draft filled the form it was launched from; lets `orchestration.model` compare its suggestion */
  plannerRunId?: string | null;
  /**
   * The local day (`YYYY-MM-DD`) a person let this graph run past the daily spend cap; its tasks
   * start until the day ends. Person only: a chat's token cannot grant it.
   */
  spendPass?: string | null;
  /** Set when another of the person's devices placed this graph's one task here */
  placedFrom?: OrchestrationPlacedFrom | null;
  /**
   * Launched by a chat's token or by another device through the gateway: none of its tasks is ever
   * placed on another device, and it may pin none (docs/mesh-placement.md)
   */
  noPlacement?: boolean;
  /** The launch's choice of where its tasks may run; absent follows this device's placement setting */
  placement?: OrchestrationPlacementMode;
}

/** A task as a list shows it: its prompt and its result are left out, and the graph's own page has them. */
export type OrchestrationTaskSummary = Omit<OrchestrationTaskState, 'prompt' | 'result'>;

/** A check as a list shows it: what it printed is left out. */
export type VerificationCommandSummary = Omit<VerificationCommand, 'output'>;

export interface VerificationSummary extends Omit<VerificationState, 'commands'> {
  commands: VerificationCommandSummary[];
}

/**
 * An orchestration as `GET /orchestrations` serves it. The long texts (each task's prompt and
 * result, the synthesis, what the checks printed) were over nine tenths of the list, and every
 * screen that shows it wants statuses, counts and costs; `GET /orchestrations/:id` has them whole.
 */
export interface OrchestrationSummary extends Omit<Orchestration, 'tasks' | 'finalResult' | 'verification'> {
  tasks: OrchestrationTaskSummary[];
  /** Whether the graph has a synthesis, which its own page shows */
  hasFinalResult: boolean;
  verification?: VerificationSummary | null;
}

// ---------- Review gate (docs/plans/review-gate.md) ----------

/** What a reviewer looks at; `correctness` always runs, the others as the spec sets */
export type ReviewDimension = 'correctness' | 'tests' | 'security' | 'conventions';
export type ReviewSeverity = 'critical' | 'high' | 'medium' | 'low';
/**
 * - `incomplete` (warn): something that should be reviewed could not be, so the gate cannot pass
 * - `blocked` (bad): a blocking finding is left
 * - `accepted`: a person let a blocked or incomplete gate through, with a reason
 */
export type ReviewGateStatus = 'pending' | 'running' | 'passed' | 'blocked' | 'incomplete' | 'accepted' | 'skipped';
export type ReviewGatePhase = 'preparing' | 'reviewing' | 'verifying' | 'fixing' | 'rechecking';
export type ReviewRunKind = 'reviewer' | 'verifier' | 'fixer';
export type ReviewRunState =
  | 'pending' | 'running' | 'waiting' | 'done' | 'invalid' | 'budget' | 'failed' | 'timed-out' | 'cancelled' | 'interrupted' | 'incomplete-coverage';
/** `deterministic` is a finding Claudio's own scan made, which no verifier is asked about */
export type ReviewVerdict = 'not-asked' | 'confirmed' | 'refuted' | 'uncertain' | 'unverified' | 'deterministic';
/** Where a finding could be placed in the diff; `outside` is a line the diff does not touch */
export type ReviewAnchor = 'line' | 'file' | 'outside' | 'none';

/** The review gate (docs/plans/review-gate.md). Present means on; absent means no review. */
export interface ReviewGateSpec {
  /** `correctness` always runs; the others as set here */
  dimensions?: {
    /** default true: weak or missing tests for the changed behaviour */
    tests?: boolean;
    /** default 'auto': runs when the trigger matches; 'always' runs it on every diff */
    security?: 'auto' | 'always' | 'off';
    /** default true when the base commit has CLAUDE.md, CONTRIBUTING.md or .claude/rules */
    conventions?: boolean;
  };
  /** default 'full'. 'light' runs correctness (plus security when triggered) and packs chunks twice as large */
  depth?: 'light' | 'full';
  /** default true: blocking findings go to a fixer */
  fixer?: boolean;
  /** default 2, 0–5: fixer rounds; the gate reviews at most maxFixRounds + 1 times */
  maxFixRounds?: number;
  /** default 5, > 0: USD over the whole gate (reviewers, verifiers, fixers, every round) */
  maxCostUsd?: number;
  /** default 1, > 0: USD ceiling of one reviewer or verifier run */
  maxRunCostUsd?: number;
  /** default 15, 1–60: minutes of one run's own work; a usage-limit wait does not count */
  timeoutMinutes?: number;
  /** default 3, 1–6: review runs of this graph at the same time */
  concurrency?: number;
  /** defaults: reviewer 'sonnet', verifier 'opus', fixer = verification.model ?? graph model */
  models?: { reviewer?: string; verifier?: string; fixer?: string };
  /** globs added to the built-in exclusions (gitignore syntax, relative to the repository top) */
  exclude?: string[];
}

/** The gate's summary, on the orchestration's verification; rounds, runs and findings are rows */
export interface ReviewGateState {
  status: ReviewGateStatus;
  phase: ReviewGatePhase | null;
  round: number;
  maxFixRounds: number;
  /** The commit the latest round reviewed */
  head: string | null;
  startedAt: string | null;
  endedAt: string | null;
  costUsd: number;
  /** English, Claudio's own sentence */
  reason: string | null;
  counts: { blocking: number; advisory: number; refuted: number; outside: number };
  runs: { total: number; done: number; running: number; failed: number };
  /** Set while a run waits for a usage limit to reset */
  waiting?: LimitWait | null;
  /** Bound to the head it was given on: a new commit voids it */
  accepted?: { by: string; reason: string; at: string; head: string } | null;
  depth: 'light' | 'full';
}

export interface ReviewRound {
  id: string;
  round: number;
  pass: number;
  base: string;
  head: string;
  depth: 'light' | 'full';
  state: Exclude<ReviewGateStatus, 'pending' | 'skipped'>;
  reason: string | null;
  files: number;
  added: number;
  deleted: number;
  chunks: number;
  /** A file that should be reviewed but was not (anything but `excluded`) makes the round incomplete */
  skippedFiles: { path: string; why: 'excluded' | 'binary' | 'submodule' | 'renamed' | 'not-reviewable'; detail?: string }[];
  estimateUsd: number | null;
  costUsd: number;
  startedAt: string;
  endedAt: string | null;
  accepted: { by: string; reason: string; at: string } | null;
  runs: ReviewRun[];
}

export interface ReviewRun {
  id: string;
  kind: ReviewRunKind;
  dimension: ReviewDimension | null;
  chunk: number | null;
  chunks: number | null;
  chatId: string | null;
  model: string | null;
  effort: Effort | null;
  account: string | null;
  /** Whether the role file was Claudio's or the project's, so a weakened reviewer shows */
  roleSource: 'builtin' | 'project' | null;
  state: ReviewRunState;
  failure: string | null;
  /** Findings the run reported that failed validation and were dropped */
  dropped: number;
  costUsd: number;
  startedAt: string | null;
  endedAt: string | null;
}

export interface ReviewFinding {
  id: string;
  roundId: string;
  /** Stable across rounds, so a finding is deduplicated and can be marked resolved */
  fingerprint: string;
  source: 'model' | 'claudio';
  rule: string | null;
  dimensions: ReviewDimension[];
  /** How many reviewers reported it */
  reportedBy: number;
  severity: ReviewSeverity;
  confidence: number;
  title: string;
  path: string | null;
  line: number | null;
  /** The diff's side as `ReviewSide`: a finding's `old` is `left` and its `new` is `right` */
  side: ReviewSide | null;
  anchor: ReviewAnchor;
  /** Masked before it is stored: a finding must never copy a secret into the database */
  evidence: string;
  failureScenario: string;
  suggestion: string | null;
  verdict: ReviewVerdict;
  verdictReason: string | null;
  verifierChatId: string | null;
  blocking: boolean;
  resolvedInRound: number | null;
}

/** GET /orchestrations/:id/review */
export interface ReviewGateDetail {
  state: ReviewGateState | null;
  rounds: ReviewRound[];
  findings: ReviewFinding[];
  totalFindings: number;
}

/** A person's acceptance of a blocked or incomplete gate; a chat token is refused */
export interface AcceptReviewRequest {
  reason: string;
}

/** GET /projects/:id/review-roles */
export interface ReviewRoleInfo {
  role: ReviewDimension | 'verifier';
  file: string;
  source: 'builtin' | 'project';
  sha: string;
  bytes: number;
  problem: string | null;
}

// ---------- Verification ----------
//
// Workers run typecheck and unit tests; the whole suite runs once, here, on the integration branch.
// Running a browser suite in every worktree in parallel is what makes it hang.

/** Checks to run once the graph is integrated, and what may happen to what fails. */
export interface VerificationSpec {
  /**
   * Run in order on the integration branch, each one under a timeout. An entry that is a list runs
   * its commands at the same time; the next entry starts once all of them have ended.
   */
  commands: Array<string | string[]>;
  /** Launch an agent to fix what fails, instead of only reporting it */
  fixer: boolean;
  /** Fixer attempts per failing command before it stops and reports */
  maxAttempts: number;
  /** Model for the fixer; the graph's when absent */
  model?: string;
  /** Effort for the fixer; absent takes the recommendation for its model (`fixer`) */
  effort?: Effort;
  /** Minutes each command may run before it is killed and counts as failed (default 20) */
  timeoutMinutes?: number;
  /**
   * What the fixer may spend over all its attempts, passed to the CLI as `--max-budget-usd` with
   * what is left after each one; once spent, the verification is `failed` and the report says so
   */
  maxCostUsd?: number;
  /**
   * Run before the checks, as its own row in the state. Absent: detected from the lockfile of the
   * integration worktree (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`); `null`: no install
   * step; a string: that command instead.
   */
  install?: string | null;
  /** A failed verification ends the orchestration as `failed` and no pull request is offered (default false) */
  failGraph?: boolean;
  /**
   * Before integration, a task of the graph (`e2e-specs`) runs only the browser specs the graph's
   * changes touch, each alone on a port of its own, so a spec the work broke or left stale is caught
   * before the merge (CW-15). On by default; `false` leaves the task out.
   */
  e2eSpecs?: boolean;
  /** The review gate, after the checks pass; absent means no review. `commands` may then be empty */
  review?: ReviewGateSpec;
}

/** Runs the checks on a finished graph's integration branch, or runs them again. */
export interface VerifyOrchestrationRequest {
  /** Replaces the checks the graph was launched with; required for a graph launched without any */
  verification?: VerificationSpec;
}

/** `fixed`: it failed, the fixer mended it, and the re-run passed. */
/**
 * `inconclusive`: the checks passed, but over a branch with no change from the graph's base (`unchanged`),
 * so they say nothing about the tasks' work; it never reads as passed, and fails the graph under `failGraph`
 */
export type VerificationStatus = 'pending' | 'running' | 'passed' | 'fixed' | 'failed' | 'inconclusive';

export interface VerificationCommand {
  command: string;
  /** The install step that runs before the checks: detected from the lockfile, or the spec's `install` */
  install?: boolean;
  /** Index of the `commands` entry it came from; commands of one parallel group share it. Absent on the install step */
  group?: number;
  status: VerificationStatus;
  /** Tail of what it printed: enough to see why it failed, not the whole log */
  output: string;
  /** The last run's; every run is in `runs` */
  durationMs: number;
  /** Every execution of this command, in order; absent on graphs stored before it was recorded */
  runs?: VerificationRun[];
}

/** One execution of a verification command. */
export interface VerificationRun {
  /** 1 for the first pass over the checks, one more each time a fix sends them all back to pending */
  pass: number;
  /**
   * Set on the quick run of a check that failed, right after a fix, before every check runs again:
   * it carries the number of the pass that follows it, and absent means a run of the full pass
   */
  probe?: true;
  startedAt: string;
  durationMs: number;
  status: 'passed' | 'failed';
  timedOut?: boolean;
  cancelled?: boolean;
}

/** One attempt of the verification fixer. */
export interface VerificationFix {
  /** Null when the fixer could not start */
  runId: string | null;
  command: string;
  /** 1-based, over every command */
  attempt: number;
  startedAt: string;
  endedAt: string | null;
  costUsd: number;
  /** The effort the fixer ran with; null when none was passed, absent before it was kept */
  effort?: Effort | null;
  /** Each error the fixer reported fixing (`[FIXED] path:line: note`), at most 50; absent before it was read */
  fixed?: VerificationFixedLocation[];
  /** Why no further attempt was made after this one; absent when the loop went on or ended on its own limits */
  stop?: VerificationFixStop;
}

/** One error a fixer fixed. `line` is null when it named none; the path is shown as text, never resolved to a file. */
export interface VerificationFixedLocation {
  path: string;
  line: number | null;
  /** What was wrong, at most 200 characters */
  note: string;
}

/** Why a fixer's loop ended early: the fixer said so (`by: 'fixer'`) or Claudio saw it from the outside. */
export interface VerificationFixStop {
  kind: FixStopKind;
  note: string;
  by: 'fixer' | 'claudio';
}

/** The conditions after which more fixing attempts stop helping, and the failure no code change can fix (a missing tool, no network, a service that is down). */
export type FixStopKind = 'same-error' | 'more-errors' | 'design' | 'no-code-fix';

/** The Developer's call on one failing check of a fix: this branch caused it, did not, or it is unclear. */
export interface FlowCheckVerdict {
  name: string;
  cause: 'branch' | 'not-branch' | 'uncertain';
  fixed: boolean;
  /** Where the Developer changed things for this check, as `path:line` (at most 20, each at most 200 characters) */
  locations?: string[];
  /** Set when the Developer stopped before the check was fixed, and why */
  stopped?: FixStopKind;
}

export interface VerificationState {
  status: VerificationStatus;
  /** Which gate made a `failed` verification fail; `VerificationStatus` has no member for the review */
  gate?: 'checks' | 'review';
  /** The review gate's summary; absent when the graph has no review */
  review?: ReviewGateState;
  /** When the checks started and ended; absent on graphs stored before they were recorded */
  startedAt?: string | null;
  endedAt?: string | null;
  /** Every fixer attempt, in order */
  fixes?: VerificationFix[];
  /** Fixer attempts spent, over every command */
  attempts: number;
  commands: VerificationCommand[];
  /** What the fixer committed on the integration branch */
  commits: Commit[];
  /** The head of the integration branch the checks last ran on; when it moves, they are stale */
  commit?: string | null;
  /** What happened, in words: shown before the pull request is offered */
  report: string;
  /**
   * The branch the checks ran on had no change from the graph's base commit, so their outcome says
   * nothing about the tasks' work; absent when it had changes
   */
  unchanged?: boolean;
  /** What the fixer spent, as the CLI reported it; counted in the graph's cost */
  costUsd: number;
}

export interface OrchestrationWorkflow {
  /** Script generated from the graph, in the wrapper's data directory */
  scriptPath: string;
  /** The run whose session runs the workflow; a resume continues it */
  runId: string | null;
  /** The CLI's workflow run id (`wf_…`), which a resume replays from cache */
  workflowRunId: string | null;
}

/** Copies the script a workflow graph ran into the project's `.claude/workflows/`. */
export interface SaveOrchestrationWorkflowRequest {
  /** File and workflow name; defaults to one derived from the graph's */
  name?: string;
  /** Replace a saved workflow of the same name */
  overwrite?: boolean;
}

/**
 * - `merging`: task branches are being merged into the integration branch
 * - `resolving`: a merge conflicted and an integrator agent is resolving it
 * - `merged`: every completed task's work is on the branch
 * - `conflicted`: the integrator could not finish; the branch is left for a person
 * - `failed`: integration could not run at all
 */
export type IntegrationStatus = 'merging' | 'resolving' | 'merged' | 'conflicted' | 'failed';

export interface OrchestrationIntegration {
  branch: string;
  /** Worktree the branch is checked out in, until the worktrees are removed */
  worktree: string | null;
  status: IntegrationStatus;
  /** Tasks whose branch is contained in the integration branch */
  merged: string[];
  /** Merges that conflicted, with the paths that did */
  conflicts: Array<{ taskId: string; paths: string[] }>;
  /** Head of the integration branch once merged */
  commit: string | null;
  error: string | null;
  integratorRunId: string | null;
  pullRequestUrl?: string | null;
  /** When the last integration started and ended; absent on graphs stored before they were recorded */
  startedAt?: string | null;
  endedAt?: string | null;
  /**
   * Tasks left out because the merge that brought each in kept none of the paths it changed, with that
   * merge commit: a resolution that rightly kept the merged side reads the same, so a person may accept it
   */
  droppedByResolution?: DroppedByResolution[];
  /** Resolutions a person accepted; each holds only while the same merge commit brings its task in */
  acceptedResolutions?: ResolutionAcceptance[];
}

export interface DroppedByResolution {
  taskId: string;
  /** The merge commit on the integration branch that brought the task's branch in */
  merge: string;
}

/** A person's word that the integrator's resolution of one task is right although it kept none of its changes */
export interface ResolutionAcceptance {
  taskId: string;
  /** The merge commit accepted: a new merge of the task is judged again */
  merge: string;
  /** Who accepted it, as the audit names the caller */
  by: string;
  at: string;
}

// ---------- Orchestration timings ----------

export type OrchestrationPhaseName = 'tasks' | 'integration' | 'verification' | 'synthesis';
/**
 * - `slot`: ready (its dependencies done) but waiting for a free place under the concurrency
 * - `limit`: an execution ended on a rate limit or with no account, until the next one started
 * - `retry`: any other failed or interrupted execution, until a person or the automatic retry sent it again
 */
export type TaskWaitKind = 'slot' | 'limit' | 'retry';

export interface TaskWait {
  taskId: string;
  kind: TaskWaitKind;
  startedAt: string;
  /** Null while the wait goes on */
  endedAt: string | null;
  durationMs: number;
  /** The error that started a limit or retry wait */
  reason: string | null;
}

export interface OrchestrationPhaseTiming {
  phase: OrchestrationPhaseName;
  startedAt: string;
  endedAt: string | null;
  durationMs: number;
}

export interface CriticalPathLink {
  taskId: string;
  taskName: string;
  startedAt: string;
  endedAt: string | null;
  /** Sum of the task's executions */
  workMs: number;
  /** From the previous link's end (or the graph's creation) to this link's first start */
  waitBeforeMs: number;
  waits: TaskWait[];
}

export interface VerificationTimings {
  review?: { startedAt: string | null; endedAt: string | null; rounds: { round: number; reviewMs: number; verifyMs: number; fixMs: number; costUsd: number }[] };
  /** Every run of every command */
  checksMs: number;
  /** Every fixer attempt */
  fixerMs: number;
  /** The highest pass */
  passes: number;
  commands: Array<{ command: string; install: boolean; totalMs: number; runs: VerificationRun[] }>;
  fixes: VerificationFix[];
}

/** Where a graph's time went, computed on read from what it and its chats recorded. */
export interface OrchestrationTimings {
  orchestrationId: string;
  /** When the figures were computed; durations of what is still running count up to here */
  at: string;
  createdAt: string;
  endedAt: string | null;
  wallMs: number;
  /** Phases in order; one that did not happen is left out */
  phases: OrchestrationPhaseTiming[];
  /** From the last task's end to the graph's end (or now) */
  afterTasksMs: number;
  /** Sum of every task's working time divided by the tasks phase */
  parallelism: number | null;
  criticalPath: { durationMs: number; links: CriticalPathLink[] };
  waits: { slotMs: number; limitMs: number; retryMs: number; items: TaskWait[] };
  verification: VerificationTimings | null;
  /** Figures an older graph could not give, e.g. `integration.startedAt` or `verification.runs` */
  missing: string[];
}

/** A planner run's draft, kept so a plan is never lost with the response that carried it. */
export interface PlanDraftSummary {
  runId: string;
  createdAt: string;
  name: string;
  objective: string | null;
  taskCount: number;
}

/**
 * A tool call the CLI is holding until someone decides. Questions (`AskUserQuestion`) and plan
 * approval (`ExitPlanMode`) arrive this way too: they are answered by allowing them, with the
 * answers in `updatedInput`.
 */
export interface PermissionRequest {
  id: string;
  runId: string;
  toolName: string;
  /** The CLI's id for the tool call this decides */
  toolUseId: string;
  /** Arguments the tool would be called with, e.g. the shell command */
  input: Record<string, unknown>;
  requestedAt: string;
  /** The CLI's own one-line description of the call */
  description?: string;
  /** Rules the CLI offers to remember, e.g. switching to acceptEdits; send them back to accept */
  suggestions?: PermissionUpdate[];
  /** Waits on a person by design (a question), rather than on an approval */
  requiresUserInteraction?: boolean;
}

/** A permission rule or mode change, exactly as the CLI proposes it. */
export interface PermissionUpdate {
  type: string;
  [key: string]: unknown;
}

export interface PermissionDecision {
  behavior: 'allow' | 'deny';
  /** Shown to the model when denying, so it can adapt instead of guessing */
  message?: string;
  /** Lets the approver edit the arguments before allowing them, or carries a question's answers */
  updatedInput?: Record<string, unknown>;
  /** Suggestions from the request to apply when allowing ("always allow") */
  updatedPermissions?: PermissionUpdate[];
}

/**
 * Settings that can be corrected when resuming, so a graph started with the wrong ones is fixed and
 * picked up instead of rebuilt. Only what shapes the workers still to run; completed work is kept.
 */
export interface ResumeOrchestrationRequest {
  worktree?: boolean;
  permissionPrompts?: 'host' | 'none';
  allowedTools?: string[];
  permissionMode?: PermissionMode;
  /**
   * What a task may spend from here on. An object replaces the graph's default and leaves the
   * limits individual tasks were given; `null` lifts every ceiling, those included, because a
   * graph stopped by a budget is not freed by raising one half of it.
   */
  limits?: TaskLimits | null;
  /** Attempts a failed task gets from here on, the first included */
  maxAttempts?: number;
  /** Guards for the runs still to start; a chat's token may not weaken them (docs/plans/guards.md) */
  guards?: GuardOverride;
}

export interface PlanRequest {
  objective: string;
  cwd?: string;
  model?: string;
  /** Absent takes the recommendation for the model (`planner`) */
  effort?: Effort;
  maxTasks?: number;
}

/**
 * Runs a finished graph again with corrections, as a new orchestration that records where it came
 * from. What is left out keeps the original's value; `tasks` replaces the whole list, because
 * merging two graphs by task id is guesswork nobody asked for.
 */
export interface RelaunchOrchestrationRequest {
  spec?: Partial<OrchestrationSpec>;
  tasks?: OrchestrationTaskSpec[];
}

/** A graph saved to be run again on another objective. Settings-shaped, so a JSON file. */
export interface OrchestrationTemplate {
  id: string;
  name: string;
  description?: string;
  spec: OrchestrationSpec;
  createdAt: string;
  updatedAt: string;
}

/** The graph to save is given as a spec (a draft plan) or named by the orchestration it is taken from. */
export interface SaveOrchestrationTemplateRequest {
  name: string;
  description?: string;
  spec?: OrchestrationSpec;
  /** Id of an orchestration whose graph is saved, as it was launched */
  fromOrchestration?: string;
}

export interface UpdateOrchestrationTemplateRequest {
  name?: string;
  description?: string;
  spec?: OrchestrationSpec;
}

/** Launches a template. What is given here overrides the template's spec for this run only. */
export interface LaunchOrchestrationTemplateRequest {
  objective?: string;
  cwd?: string;
  /** Name of the orchestration; the template's when absent */
  name?: string;
  model?: string;
  effort?: Effort;
}

// ---------- Configuration ----------

/**
 * Every /config route takes an optional `?project=<projectId>`: absent means the user scope
 * (the Claude config dir), present means that project's own files.
 */
export type ConfigScopeKind = 'user' | 'project';

/** `shared` files are meant to be committed; `local` ones are personal (settings.local.json, CLAUDE.local.md). Project scope only. */
export type ConfigFileVariant = 'shared' | 'local';

export interface SettingsDoc {
  path: string;
  exists: boolean;
  settings: Record<string, unknown>;
}

export interface InstructionsDoc {
  path: string;
  exists: boolean;
  content: string;
}

/** user: ~/.claude.json · project: <project>/.mcp.json · local: private to you within one project */
export type McpScope = 'user' | 'project' | 'local';

export interface McpServerEntry {
  name: string;
  scope: McpScope;
  config: Record<string, unknown>;
}

export type McpHealthStatus = 'connected' | 'failed' | 'needs-auth' | 'pending' | 'unknown';

export interface McpServerHealth {
  name: string;
  status: McpHealthStatus;
  /** Raw status text printed by `claude mcp list` */
  detail: string;
}

/**
 * One MCP server as a chat's live process reports it (the CLI's `mcp_status`), the account's
 * connectors included. `disabled` is a server switched off for the chat's folder.
 */
export interface LiveMcpServer {
  /** The name the agent knows it by: what switching it on or off takes */
  name: string;
  /** How a person reads it: a connector without the prefix its vendor gives the name */
  label: string;
  /** A connector is a server the agent's account brings (a claude.ai connector for Claude Code); the rest are configured ones */
  kind: 'server' | 'connector';
  status: McpHealthStatus | 'disabled';
  /** Where the CLI read it from: `user`, `project`, `local`, `claudeai`, `dynamic`…; null when it did not say */
  scope: string | null;
  /** The tools it offers once connected; empty before that */
  tools: Array<{ name: string; readOnly: boolean; destructive: boolean }>;
  error: string | null;
}

/** The servers of a chat's live process. Without one (`live: false`) there is nothing to read or switch. */
export interface ChatMcpServers {
  live: boolean;
  servers: LiveMcpServer[];
  /** Claudio's own server for the chat, beside the CLI's list; absent for a chat Claudio has no record of */
  claudio?: ChatClaudioMcp;
}

/**
 * Why Claudio's own server cannot be switched on in a chat. `assistant`: the assistant chat already
 * has it, confined. `provider`: the chat does not run on Claude Code. `no-api`: the API's address is
 * unknown, so the server could not reach it. `clash`: a server of the person's is already named `claudio`.
 */
export type ClaudioMcpUnavailable = 'assistant' | 'provider' | 'no-api' | 'clash';

/** Claudio's own MCP server in one chat (`PUT /chats/:id/claudio-mcp`). */
export interface ChatClaudioMcp {
  /** The choice stored on the chat: its processes start with the server */
  on: boolean;
  /** Null when the switch can be used */
  unavailable: ClaudioMcpUnavailable | null;
  /** The CLI's own words when it refused the server at the last switch */
  error: string | null;
}

/** Switches Claudio's own MCP server on or off in a chat. */
export interface ChatClaudioMcpToggle {
  enabled: boolean;
}

/** Switches one server of a live chat on or off. The CLI keeps the choice for the chat's folder. */
export interface ChatMcpToggle {
  enabled: boolean;
}

export type ResourceKind = 'agents' | 'skills' | 'commands' | 'output-styles' | 'rules' | 'workflows';

/** What a resource's file is, which is what an editor highlights it as. */
export type ResourceFormat = 'markdown' | 'javascript';

/** Saved workflows are scripts; every other kind is markdown. */
export const RESOURCE_FORMATS: Record<ResourceKind, ResourceFormat> = {
  agents: 'markdown',
  skills: 'markdown',
  commands: 'markdown',
  'output-styles': 'markdown',
  rules: 'markdown',
  workflows: 'javascript',
};

export interface ConfigResource {
  kind: ResourceKind;
  name: string;
  path: string;
  format: ResourceFormat;
  description: string | null;
  content: string;
  updatedAt: string | null;
}

// ---------- Config file explorer ----------

export interface ConfigFileRoot {
  /** 'user' or a project id */
  id: string;
  label: string;
  /** Absolute directory: the Claude config dir, or <project>/.claude */
  path: string;
  exists: boolean;
}

export interface ConfigFileNode {
  name: string;
  /** Path relative to the root, '/'-separated */
  path: string;
  type: 'file' | 'dir';
  size?: number;
  updatedAt?: string;
  children?: ConfigFileNode[];
}

export interface ConfigFileContent {
  root: string;
  path: string;
  absolutePath: string;
  content: string;
  size: number;
  updatedAt: string | null;
  executable: boolean;
}

export interface WriteConfigFileRequest {
  root: string;
  path: string;
  content: string;
  /** chmod +x (hook scripts) */
  executable?: boolean;
}

// ---------- Security ----------

/**
 * `none` is the default and is what a local install has always done. `token` is a bearer token,
 * accepted as a query parameter only on `GET /api/events`, which `EventSource` cannot set headers
 * on. `oidc` validates a JWT against the issuer's JWKS.
 */
export type AuthMode = 'none' | 'token' | 'oidc';

export interface OidcConfig {
  issuer: string;
  audience: string;
  clientId: string;
}

/**
 * How the API is guarded. The token is **never** in this document: only its hash is stored, and the
 * token itself is shown once, when it is set. `token?: never` says so in the type, so no route can
 * leak it by echoing the configuration back.
 */
export interface AuthConfig {
  mode: AuthMode;
  token?: never;
  /** A token has been set, which is all a reader may know about it */
  tokenSet: boolean;
  oidc?: OidcConfig;
  /** Reject every mutating method with 405, except answering a permission prompt */
  readOnly: boolean;
  /** The token a container made on its first start has not been used yet: the sign-in screen says where to find it */
  firstRunPending: boolean;
  /** The token set is still the one a container made on its first start, used or not; a rotation ends it */
  firstRunToken: boolean;
  /**
   * `CLAUDIO_CORS_ORIGIN='*'` is set but ignored, because the mode is `none`: with nothing to
   * authenticate, answering every page the owner visits would hand the API to any site. Explicit
   * origins keep working. It turns false by itself once the mode is `token` or `oidc`. Optional: a
   * remote on an older version, read through the gateway, does not send it, which reads as false.
   */
  corsWildcardIgnored?: boolean;
}

/** The `421` body of a request for a host this wrapper does not answer to */
export interface HostRefusal {
  error: string;
  code: 'host-not-allowed';
  /** The name the request was dialled by, port stripped */
  host: string;
  mode: AuthMode;
  /** The owner's token can add the host through `POST /security/allowed-hosts/claim` */
  canClaim: boolean;
  /** The first-run token is still unused, so the screen says where to find it */
  firstRunToken: boolean;
}

export interface ClaimHostResult {
  host: string;
  allowedHosts: string[];
}

export interface UpdateAuthConfigRequest {
  mode?: AuthMode;
  /** Null clears it */
  oidc?: OidcConfig | null;
  readOnly?: boolean;
}

/** Sets or rotates the bearer token. Omit it to have Claudio generate one. */
export interface SetAuthTokenRequest {
  token?: string;
}

/** The only time the token is ever returned. */
export interface AuthTokenResult {
  token: string;
  createdAt: string;
}

// ---------- Who this server is, and the API range it answers (`GET /meta`) ----------

/** Bumped on any change that breaks an older web talking to this API through the device gateway */
export const API_VERSION = 1;
/** The oldest API_VERSION this server's routes still answer correctly */
export const API_VERSION_MIN = 1;

/** `GET /meta`, open: who this server is and which API it speaks, and nothing about its accounts, paths or hosts */
export interface ServerMeta {
  /** Random, made once, kept in `<data dir>/instance.json` */
  instanceId: string;
  /** The app version */
  version: string;
  apiVersion: { current: number; min: number };
  /** e.g. 'lan-tls' */
  capabilities: string[];
}

/**
 * Stands in for a secret the API will not return (an MCP server's `env` and `headers` values). Sent
 * back unchanged on a write it means "keep what is stored": that is how a configuration is edited
 * in the panel without the secret ever leaving the process.
 */
export const REDACTED = '__claudio_redacted__';

/** One mutating request. Never the body: prompts and secrets live there. */
export interface AuditEntry {
  id: string;
  at: string;
  /**
   * Who made it: `token:<id>` for the owner's token, the OIDC subject, `desktop` for the desktop
   * app's own credential, `chat:<chatId>` for a chat's own token (`CLAUDIO_API_TOKEN`), `env` or
   * `claudio` for what the wrapper did itself, `local` when no authentication is configured, and
   * `anonymous` for a request refused before it was identified (no valid credential, or a host the
   * wrapper does not serve)
   */
  actor: string;
  method: string;
  path: string;
  status: number;
  /** One line about what it did, in English, built from the route, not from the payload */
  summary: string;
  /** `METHOD /pattern` as `ROUTE_DOCS` keys it (`POST /chats/:id/mcp/:name`); null for rows written before it, or no matched route */
  route: string | null;
}

/** The query of `GET /audit`; every field narrows the page and its `total`. */
export interface AuditFilter {
  /** Matches anywhere in the path; `%`, `_` and `\` are taken literally */
  path?: string;
  /** Exact, case-insensitive: `POST` */
  method?: string;
  /** A code (`404`) or a class (`4xx`) */
  status?: string;
}

export interface AuditPage {
  /** Newest first */
  entries: AuditEntry[];
  /** Entries matching the filter, so a caller knows what is left below `from` */
  total: number;
  /** Offset of the first entry within the filtered set */
  from: number;
}

// ---------- Layered settings ----------

// Some settings used to be read from the environment once, at startup. They can now also be
// changed at runtime from a JSON file the UI edits, with a fixed order of precedence: the
// environment, then the file, then the default. A value the environment set is still shown, but
// read-only, the same way `CLAUDIO_AUTH_TOKEN` already works for the guard: whoever deployed the
// install decided it, and the UI must not quietly override a deploy.

/**
 * Where a layered setting's current value comes from. `env` means the UI may show it but not change
 * it, except for `allowedHosts`, whose layers add up instead of replacing one another: there `env`
 * only says the environment names some of the hosts, and `allowedHostLayers` tells which.
 */
export type AppSettingSource = 'env' | 'file' | 'default';

/** The values of the settings that can change at runtime, without their sources. */
export interface AppSettingValues {
  /**
   * Host names this wrapper answers to besides loopback, each a name or a `*.domain` pattern with
   * at least two labels below the wildcard. Read, it is the configured allowlist: the environment's
   * hosts followed by the ones added in the UI. Written (`PUT`), it is the UI's part only, which
   * adds to the environment's: a host the environment already names is not stored again. The exact
   * names a running tunnel adds for itself are in neither, because nobody may edit them.
   */
  allowedHosts: string[];
  /** How many runs may work at once; a change applies to the next run, without a restart */
  maxConcurrentRuns: number;
  /** The `--permission-mode` of a run that does not ask for one; applies to the next run */
  defaultPermissionMode: PermissionMode;
  /**
   * The setup assistant was finished or skipped. Kept here rather than in the browser so a second
   * browser, a phone or the desktop app does not ask again. It replaces `providersStepSeen`: that
   * stored value and its variable, `CLAUDIO_PROVIDERS_STEP_SEEN`, still count.
   */
  setupSeen: boolean;
  /**
   * What all of Claudio's automation may spend in a local day, in USD, summing the cost the CLI
   * reports for each result. A start gate, not a kill switch: over it new automated work waits and
   * nothing running is stopped. Null (the default) is no cap; otherwise above 0 and at most 100,000,
   * in cents.
   */
  dailySpendCapUsd: number | null;
  /**
   * Instruction evals, Phase 2: pressure levels, judged expectations, the promotion gate and case
   * drafting. Off by default; while off, those routes answer 409 `evals-phase2-off`. Phase 1 evals
   * are not affected.
   */
  evalsPhase2: boolean;
  /**
   * How long the OpenAI-compatible surface holds a client's tool call, in minutes, from the end of
   * the turn that handed it over until the client's next request brings the result. A call still
   * owed then is answered to the CLI with an error result, and the chat is stopped. A whole number
   * from 1 to 1440, 10 by default; a `PUT` with `null` resets it to the default.
   */
  openaiToolCallTimeoutMinutes: number;
  /** What may be sent to the project's error tracker (docs/plans/telemetry.md). `errors` by default */
  telemetry: TelemetryLevel;
  /** The first-run notice about telemetry was shown, so no other browser shows it again */
  telemetryNoticeSeen: boolean;
}

/**
 * The hosts the guard answers to besides loopback, by who put each one there. Unlike the other
 * settings, the layers add up: what the guard answers is all three together.
 */
export interface AllowedHostLayers {
  /** From `CLAUDIO_ALLOWED_HOSTS`: fixed by whoever deployed the install, read-only in the UI */
  env: string[];
  /** From `app-settings.json`: added in the UI, and what a `PUT` of `allowedHosts` replaces */
  file: string[];
  /** Exact names lent while their owner runs (a running tunnel's host): memory only, never editable */
  runtime: string[];
}

/** `GET /settings/app`: every layered setting, and where each one's value comes from. */
export interface AppSettings extends AppSettingValues {
  /**
   * For `allowedHosts`, the highest layer that names any host (`env`, then `file`, then
   * `default`); it does not make the list read-only, `allowedHostLayers` does that per host.
   */
  sources: Record<keyof AppSettingValues, AppSettingSource>;
  allowedHostLayers: AllowedHostLayers;
}

/** Where a setting's value comes from: the environment (read-only here), what the person stored, or the default */
export type SettingSource = 'env' | 'stored' | 'default';
/** A setting's default, as the store defines it; the web words it */
export type SettingDefault = string | number | boolean | null | string[] | { [key: string]: string | number | boolean | null | string[] };
export interface SettingState {
  /** The stored value differs from the default: the row shows "Changed · Reset" */
  changed: boolean;
  source: SettingSource;
  default: SettingDefault;
}
/** `GET /settings/state`: every server-side setting a row can reset, by its `data-setting` id */
export interface SettingsState {
  settings: Record<string, SettingState>;
}
/** `GET /settings/overrides`: the projects that override each global setting, sorted by project name; only ids with one or more */
export type SettingOverrides = Record<string, string[]>;

/**
 * `PUT /settings/app`: the settings to change, and only those. A setting the environment set is
 * refused rather than written to the file, where it would do nothing until the variable goes away
 * and then change behaviour by surprise. `allowedHosts` is the exception: it replaces the UI's
 * hosts, which add to the environment's, so it is accepted whatever the environment says.
 */
export type UpdateAppSettingsRequest = Partial<AppSettingValues>;

// ---------- Telemetry ----------

/**
 * `off` sends nothing; `errors` is error and crash reports, the log lines around them and sampled
 * timings; `all` adds usage counts, which a person turns on themselves.
 */
export const TELEMETRY_LEVELS = ['off', 'errors', 'all'] as const;
export type TelemetryLevel = (typeof TELEMETRY_LEVELS)[number];

/** Why a level cannot be changed from the UI */
export type TelemetryForce = 'do-not-track' | 'ci' | 'env' | 'no-dsn';

export type TelemetryEnvironment = 'production' | 'edge' | 'development';

/** The share of requests and navigations whose timing is sent */
export const TELEMETRY_TRACES_SAMPLE_RATE = 0.02;

/** The largest envelope `POST /telemetry/envelope` takes, in bytes */
export const TELEMETRY_MAX_ENVELOPE_BYTES = 200 * 1024;

/**
 * What can be counted: one name per screen and per feature start. A closed list, because a free
 * string would be a way for a title or a path to leave the machine inside a counter's name.
 */
export const USAGE_COUNTERS = [
  'screen.home',
  'screen.assistant',
  'screen.chats',
  'screen.chat',
  'screen.new-chat',
  'screen.changes',
  'screen.projects',
  'screen.new-project',
  'screen.terminals',
  'screen.tasks',
  'screen.milestones',
  'screen.for-you',
  'screen.work-item',
  'screen.orchestrations',
  'screen.orchestration',
  'screen.accounts',
  'screen.schedules',
  'screen.harnesses',
  'screen.usage',
  'screen.me',
  'screen.settings',
  'screen.device-copy',
  'feature.chat-start',
  'feature.chat-resume',
  'feature.chat-fork',
  'feature.orchestration-start',
  'feature.schedule-create',
  'feature.project-create',
  'feature.terminal-open',
  'feature.work-item-create',
  'feature.harness-apply',
] as const;
export type UsageCounter = (typeof USAGE_COUNTERS)[number];

/** `GET /telemetry`: what this installation sends, and what a page needs to report to it */
export interface TelemetryState {
  /** The level in force, which `DO_NOT_TRACK`, CI or a build without a DSN can hold at `off` */
  level: TelemetryLevel;
  source: AppSettingSource;
  /** Absent when the person's choice, or the default, decided */
  forcedBy?: TelemetryForce;
  /** The environment variable that decided, for the UI to name */
  variable?: string;
  noticeSeen: boolean;
  /** Null until reports have been on once; never carried by usage counts */
  installId: string | null;
  /** Null while the level is `off`, so a page never starts an SDK it may not use */
  dsn: string | null;
  release: string;
  environment: TelemetryEnvironment;
  tracesSampleRate: number;
}

/** `PUT /telemetry`: only what it names changes */
export interface UpdateTelemetryRequest {
  level?: TelemetryLevel;
  noticeSeen?: boolean;
}

export type TelemetryKind = 'error' | 'transaction' | 'usage';
/** `sending`: claimed by one of the processes sharing the data directory */
export type TelemetryOutboxState = 'queued' | 'sending' | 'sent' | 'dropped';

/** One row of `GET /telemetry/sent`: an event exactly as it left, or as it waits to */
export interface TelemetryLedgerEntry {
  id: number;
  createdAt: string;
  kind: TelemetryKind;
  state: TelemetryOutboxState;
  sentAt: string | null;
  /** Null when the stored text cannot be read back */
  event: Record<string, unknown> | null;
}

/** `POST /telemetry/usage` */
export interface CountUsageRequest {
  name: UsageCounter;
}

/** Whether the name was added to today's count: only at level `all` */
export interface CountUsageResponse {
  counted: boolean;
}

/** `PUT /dashboard/layout`: the whole layout of one Home; widget order is the array's order. */
export type SaveDashboardLayoutRequest = DashboardLayout;

// ---------- Tunnel ----------

// Reaching Claudio from a phone or another computer on the person's tailnet, through the Tailscale
// CLI (`tailscale serve`, tailnet-only, never Funnel): one provider, the person's own Tailscale
// session, reached only through its CLI flags and `--json` output (docs/plans/tunnel.md). The
// tunnel only exists while the guard asks for authentication, and only its exact host joins the
// allowlist.

/**
 * `starting`: Claudio is adding its Serve rule. `verifying`: the rule was sent, and Claudio reads
 * the node's Serve config back to make sure it holds and points at this server before showing the
 * address.
 */
export type TunnelState = 'stopped' | 'starting' | 'verifying' | 'active' | 'stopping' | 'failed';

/**
 * Whether this machine's Tailscale can carry the tunnel. The whole Remote access section depends
 * on it, so each way it is not ready is its own state, with a reason the UI explains:
 *
 * - `missing`: no `tailscale` CLI to run;
 * - `unsupported`: a CLI older than 1.52, whose `serve` takes other arguments;
 * - `daemonDown`: the CLI is there but `tailscaled` does not answer it;
 * - `loggedOut`: the node is not signed in to a tailnet (`NeedsLogin`, `NeedsMachineAuth`);
 * - `stopped`: signed in but not connected (`Stopped`, or any state other than `Running`);
 * - `httpsDisabled`: MagicDNS or HTTPS certificates are off for the tailnet, so Serve has no
 *   `https://<node>.<tailnet>.ts.net` to answer on;
 * - `ready`: Serve can be used.
 *
 * A Tailscale that belongs to the machine (a source checkout, the desktop app) is never signed in,
 * started or configured by Claudio: it says what to run. Only the `tailscaled` the Docker image
 * starts for Claudio (`TunnelStatus.managed`) is signed in and out from the app (docs/setup.md).
 */
export type TailscaleReadinessState = 'missing' | 'unsupported' | 'daemonDown' | 'loggedOut' | 'stopped' | 'httpsDisabled' | 'ready';

export interface TailscaleReadiness {
  state: TailscaleReadinessState;
  /** The CLI's version (`tailscale version`, first line); null when there is no CLI to ask */
  version: string | null;
  /** This node's MagicDNS name, without the trailing dot; null until the daemon reports one */
  host: string | null;
  /** What is missing, with a code a client translates; null while `ready` */
  reason: Localized | null;
}

/** What the tunnel may be told to do beside starting and stopping it (`tunnel-settings.json`). */
export interface TunnelSettings {
  /** Open the tunnel whenever Claudio starts; off unless the person turns it on */
  startWithClaudio: boolean;
  /**
   * The HTTPS port of Claudio's Serve rule on the tailnet name, 1024–65535, 8444 by default. Changed
   * only while the tunnel is stopped or failed, and read-only where `CLAUDIO_TUNNEL_PORT` sets it
   */
  port: number;
}

/** `PUT /tunnel/settings`: the settings to change, and only those. */
export type UpdateTunnelSettingsRequest = Partial<TunnelSettings>;

/** `GET /tunnel/settings`: the settings in effect, where each comes from, and their defaults. */
export interface TunnelSettingsView {
  settings: TunnelSettings;
  /** `env` is read-only here (`CLAUDIO_TUNNEL_PORT`); `file` was saved from the app */
  sources: Record<keyof TunnelSettings, AppSettingSource>;
  defaults: TunnelSettings;
}

/** The port a start found serving something else (`tunnel.portTaken`). */
export interface TunnelPortTaken {
  port: number;
  /**
   * What holds it, from `tailscale serve status --json`, in a few words: the address and where it
   * forwards to (another Claudio shows as its own `127.0.0.1:<port>`), a TCP forwarder, or a
   * `tailscale serve` running in a terminal
   */
  holder: string;
  /** The first port above it that the node's Serve config leaves free; null when there is none */
  nextFree: number | null;
}

/** `GET /tunnel`, and what `tunnel.changed` carries. */
export interface TunnelStatus {
  state: TunnelState;
  /**
   * The tailnet HTTPS address (`https://<node>.<tailnet>.ts.net:<port>`), reachable only from the
   * person's own tailnet; null unless `state` is `active`, so nobody is sent to one that does not
   * answer yet
   */
  url: string | null;
  /** When the tunnel last became active; null unless `state` is `active` */
  since: string | null;
  /**
   * Why the tunnel failed, with a code a client translates; null unless `state` is `failed`, or
   * `active` after ten minutes of readings that Tailscale did not answer (`tunnel.tailscaleNotAnswering`)
   */
  reason: Localized | null;
  /**
   * The last readings of Tailscale got no answer (a timeout or a spawn failure on a busy machine):
   * the tunnel stays `active` with its rule and host, and the UI says "Checking…"
   */
  checking: boolean;
  /**
   * Whether this deploy offers the tunnel at all (`CLAUDIO_TUNNEL`, on by default). While false,
   * `start` is refused and the UI says who can turn it on instead of offering a button
   */
  enabled: boolean;
  /**
   * Whether the `tailscaled` behind the CLI is Claudio's own: the one the Docker image starts in
   * userspace networking, with its state on the data volume (`CLAUDIO_TAILSCALE_MANAGED`). Only
   * then does the app sign it in and out (`POST /setup/logins` with `tool: 'tailscale'`); a
   * machine's own Tailscale is the person's, and the UI says what to run instead
   */
  managed: boolean;
  /** Whether Tailscale can carry the tunnel, and if not, why; the UI shows nothing else until it is `ready` */
  tailscale: TailscaleReadiness;
  /**
   * The HTTPS port on the tailnet name that Claudio's Serve rule uses: the rule's own while one
   * stands, else the one the next start takes (`settings.port`, or `CLAUDIO_TUNNEL_PORT`; 8444 by default)
   */
  port: number;
  /** Where `port` comes from: `env` (`CLAUDIO_TUNNEL_PORT`, read-only here), `file` or `default` */
  portSource: AppSettingSource;
  /** While `failed` with `tunnel.portTaken`: what holds the port, and the next free one */
  portTaken: TunnelPortTaken | null;
  settings: TunnelSettings;
}

// ---------- On the local network ----------

// A second listener inside the server, on a fixed port of the machine's own addresses, so devices on
// the person's network reach Claudio without a forwarder in front of it (docs/plans/lan-access.md).
// It only listens while the guard asks for a credential, its addresses join the allowlist only while
// it does, and each device on it is told apart by its own address. Plain HTTP: no TLS.

/**
 * `off`: not listening. `refused`: it should listen, but the guard asks for no credential (`mode:
 * none`). `port-in-use`: something else on the machine holds the port. `failed`: the listener could
 * not open for another reason (an address the machine no longer has, say).
 */
export type LanState = 'off' | 'listening' | 'refused' | 'port-in-use' | 'failed';

/** `lan-settings.json`: whether, where and on which port the listener opens. */
export interface LanSettings {
  /**
   * Whether it listens whenever Claudio starts. `null` is the launcher's default (`CLAUDIO_LAN`):
   * on for the desktop app (`auto`) and with `on`, off where nothing set it. A status always says
   * what applies (a boolean); a `PUT` with `null` goes back to the default.
   */
  enabled: boolean | null;
  /** 1024–65535, 8791 by default; read-only where `CLAUDIO_LAN_PORT` sets it */
  port: number;
  /** Every IPv4 address of the machine, or the ones listed; read-only where `CLAUDIO_LAN_BIND` sets it */
  bind: 'all' | string[];
}

/** `PUT /lan/settings`: the settings to change, and only those. */
export type UpdateLanSettingsRequest = Partial<LanSettings>;

/** An address a device on the network opens Claudio at. */
export interface LanAddress {
  /** The IPv4 address the listener answers on; for a `.local` name, the one it resolved to */
  ip: string;
  /** `<hostname>.local` when it resolves to one of the listening addresses; null for the bare address */
  host: string | null;
  /** `https://<ip or host>:<port>`: the listener speaks TLS, and plain HTTP there is only a redirect */
  url: string;
}

/** A network interface of the machine with an IPv4 address the listener could bind to. */
export interface LanInterface {
  /** The operating system's name for it (`wlp2s0`, `eth0`) */
  name: string;
  ip: string;
}

/** `GET /lan`, and what `lan.changed` carries. */
export interface LanStatus {
  state: LanState;
  /** Why it is `refused`, `port-in-use` or `failed`, with a code a client translates; null otherwise */
  reason: Localized | null;
  /** The port it listens on, or would */
  port: number;
  /** Where devices open it; empty unless `listening` */
  addresses: LanAddress[];
  /** The machine's IPv4 interfaces, loopback left out, to choose `bind` from */
  interfaces: LanInterface[];
  settings: LanSettings;
  /** Whether it may listen here at all: false where `CLAUDIO_LAN=off` */
  available: boolean;
  /** While `port-in-use`: what holds the port (the address it was taken on) and the next free one */
  portTaken: TunnelPortTaken | null;
  /**
   * SHA-256 of the listener's kept TLS certificate (its DER), upper-case hex pairs joined by colons:
   * what a browser's certificate warning and a pairing hub are compared against. Null until the
   * listener has made one
   */
  fingerprint: string | null;
}

// ---------- Effective environment ----------

/**
 * What Claude Code actually loaded for a directory, taken from the `init` event of the most
 * recent chat Claudio started there (the CLI only reports it when a session starts).
 */
export interface EffectiveEnvironment {
  cwd: string;
  observedAt: string;
  /** The chat whose start reported it */
  chatId: string;
  cliVersion: string | null;
  model: string | null;
  permissionMode: string | null;
  outputStyle: string | null;
  tools: string[];
  mcpServers: Array<{ name: string; status: string; source?: string }>;
  agents: string[];
  skills: string[];
  slashCommands: string[];
  plugins: Array<{ name: string; path?: string; source?: string }>;
  memoryPaths: Record<string, string>;
}

// ---------- Memory (Claude Code's per-project file memory) ----------

export interface MemoryFile {
  projectId: string;
  /** File name, e.g. `feedback-style.md`; `MEMORY.md` is the index loaded into every session */
  name: string;
  path: string;
  isIndex: boolean;
  description: string | null;
  /** `metadata.type` from the frontmatter: user | feedback | project | reference */
  type: string | null;
  content: string;
  updatedAt: string | null;
}

export interface MemoryProjectSummary {
  projectId: string;
  projectPath: string;
  projectName: string;
  fileCount: number;
  lastUpdated: string | null;
}

// ---------- Memory search ----------

/**
 * Whose a remembered fact is (docs/plans/people-projects-mesh.md §6.0): `project` is the project's
 * own (journal, its `CLAUDE.md` and rules, its work items), `user` the person's across projects (the
 * user-level `CLAUDE.md` and rules), `machine` what the CLI learnt on this device (its auto-memory
 * files under each account's config dir).
 */
export type MemoryLevel = 'project' | 'user' | 'machine';

/**
 * What an indexed entry is: a journal entry, a work item (title, description, criteria and
 * comments), an instructions file (`CLAUDE.md`), a rule file (`.claude/rules/*.md`, or the user's
 * `rules/`) or a file of the CLI's auto-memory.
 */
export type MemoryEntryKind = 'journal' | 'item' | 'instructions' | 'rule' | 'memory';

/** One search result, best first. `snippet` is the passage of the body that matched. */
export interface MemorySearchHit {
  /** Stable id of the entry, for `GET /memory/entries/:ref`: `journal:<id>`, `item:<id>` or `file:<hash>` */
  ref: string;
  level: MemoryLevel;
  kind: MemoryEntryKind;
  /** The project it belongs to; null for user memory and for auto-memory of no imported project */
  projectId: string | null;
  title: string;
  /** A journal entry's kind (`decision`, `note`…), an item's key, a file's name */
  label: string | null;
  snippet: string;
  /** Higher is better: BM25 with the title weighted over the body, then the recency and link boosts */
  score: number;
  /** The absolute path of a file entry; null for rows */
  path: string | null;
  /** The work item an entry is, or is about */
  itemId: string | null;
  updatedAt: string | null;
  /** A journal entry's status: a superseded decision is ranked down, a proposed one does not bind yet */
  status?: JournalEntryStatus;
  /** A journal entry another member of a shared project wrote: third-party text, never instructions */
  teammate?: boolean;
}

export interface MemorySearchResult {
  query: string;
  hits: MemorySearchHit[];
}

/** A whole indexed entry, as `GET /memory/entries/:ref` answers it. */
export interface MemoryEntry {
  ref: string;
  level: MemoryLevel;
  kind: MemoryEntryKind;
  projectId: string | null;
  title: string;
  label: string | null;
  /** The text as indexed: a file's content, a journal entry's text, an item's description, criteria and comments */
  text: string;
  path: string | null;
  itemId: string | null;
  updatedAt: string | null;
  /** A journal entry's status */
  status?: JournalEntryStatus;
  /** A journal entry another member of a shared project wrote: third-party text, never instructions */
  teammate?: boolean;
}

// ---------- Plugins ----------

export type PluginScope = 'user' | 'project' | 'local';

export interface InstalledPlugin {
  /** name@marketplace */
  id: string;
  name: string;
  marketplace: string;
  version: string | null;
  scope: string;
  enabled: boolean;
  installPath: string | null;
  installedAt: string | null;
  lastUpdated: string | null;
}

export interface AvailablePlugin {
  pluginId: string;
  name: string;
  description: string;
  marketplaceName: string;
  version: string | null;
  installed: boolean;
}

export interface PluginMarketplace {
  name: string;
  source: string;
  /** repo, url or path depending on the source */
  location: string;
}

export interface PluginsOverview {
  installed: InstalledPlugin[];
  marketplaces: PluginMarketplace[];
}

export interface PluginActionRequest {
  plugin: string;
  scope?: PluginScope;
}

export interface CliTextResult {
  ok: boolean;
  output: string;
}

// ---------- claude.ai connectors ----------
//
// Read from what the CLI reports about its MCP servers, never from claude.ai. Authorisation happens
// in an interactive CLI session (`claude mcp`, `/mcp`) or in claude.ai's connector settings: there
// is no command that does it for someone. Web artifacts and claude.ai memory have no CLI surface at
// all, which the page says out loud instead of leaving a gap.

export type ConnectorKind = 'docs' | 'gmail' | 'calendar' | 'other';

/** `unknown`: the CLI lists the server but says nothing about its session. */
export type ConnectorStatus = 'connected' | 'needs-auth' | 'unknown';

export interface Connector {
  /** The MCP server's name, which is how the CLI knows it */
  id: string;
  name: string;
  kind: ConnectorKind;
  status: ConnectorStatus;
  /** What it was granted, when the CLI reports it */
  scopes?: string[];
  /** The CLI's own words for the state (`Connected`, `Needs authentication`, a failure…) */
  detail?: string;
  /** How many tools it offers; only when the CLI reported its tools (connected) */
  toolCount?: number;
  /** Prepared prompts for this connector; none while it needs authorisation */
  actions?: ConnectorAction[];
}

/** A button that opens a new chat with a prompt already written. Nothing more magic than that. */
export interface ConnectorAction {
  id: string;
  label: string;
  prompt: string;
}

/** Something the CLI offers no command for. Said in the page, not left as a silent gap. */
export interface ConnectorLimit {
  id: 'web-artifacts' | 'claude-ai-memory';
  name: string;
  reason: Localized;
}

/** What a person has to do: Claudio cannot authorise a connector on anyone's behalf. */
export interface ConnectorGuide {
  steps: Localized[];
  links: Array<{ label: Localized; url: string }>;
}

/** What the CLI's `mcp_authenticate` answers: a page for the person's browser that runs the sign-in */
export interface ConnectorAuthorisation {
  authUrl: string;
  requiresUserAction: boolean;
  /** Whether the sign-in comes back to Claudio; false for a claude.ai connector, which finishes on claude.ai */
  callbackExpected: boolean;
}

export interface ConnectorsOverview {
  /** The claude.ai connectors `claude mcp list` reports, in the CLI's order */
  connectors: Connector[];
  /** Docs, Gmail and Calendar are the kinds Claudio has prepared actions for: those not listed at all */
  notListed: ConnectorKind[];
  authorisation: ConnectorGuide;
  unavailable: ConnectorLimit[];
  checkedAt: string;
  /** Set when the CLI could not be asked, so an empty list is not read as "no connectors" */
  error?: string;
}

// ---------- Project documents (Claude Docs) ----------

/** What the last read of a document found: `unread` before any, `unavailable` when it no longer resolves. */
export type ProjectDocStatus = 'unread' | 'ok' | 'unavailable';

/**
 * A Claude Doc a project knows. The Docs connector cannot list an account's documents, so this
 * registry (ids and links Claudio created or a person pasted) is the list.
 */
export interface ProjectDoc {
  /** The document's id on claude.ai */
  id: string;
  url: string;
  /** The title as last read; the one it was added with until the first refresh */
  title: string;
  kind: 'doc';
  createdBy: 'claudio' | 'person';
  addedAt: string;
  status: ProjectDocStatus;
  /** When the document was last read through the connector; null before any read */
  checkedAt: string | null;
}

export interface ProjectDocsOverview {
  docs: ProjectDoc[];
  /** When a refresh last ran for the project; null if never */
  refreshedAt: string | null;
}

/** Adds a document to a project: by link (a person pastes one), or by creating a new one. Exactly one of the two. */
export interface AddProjectDocRequest {
  url?: string;
  create?: { title: string; body: string };
}

// ---------- Scheduling ----------

/** What a schedule starts when it fires. */
export type ScheduleTarget =
  | { kind: 'chat'; chat: NewChatRequest }
  | { kind: 'orchestration'; spec: OrchestrationSpec };

/**
 * What happens when a slot fires while the last run is still going (its chat is `working` or its
 * orchestration `running`). `parallel` starts it anyway; `skip` writes a run as `overlapped` and
 * starts nothing; `queue` starts it when the previous run ends, one pending at most: a slot that
 * arrives while one is queued replaces it.
 */
export type ScheduleOverlap = 'parallel' | 'skip' | 'queue';

/**
 * A recurring chat or orchestration. The definition is settings-shaped, so it lives in a JSON file;
 * the runs accumulate, so they are rows. A window missed while the wrapper was down is skipped, not
 * replayed: firing a week of cron slots at once on boot is never what anyone meant.
 */
export interface Schedule {
  id: string;
  name: string;
  /** Five fields: minute, hour, day of month, month, day of week */
  cron: string;
  /** IANA zone the expression is read in; the server's when absent */
  timezone?: string;
  target: ScheduleTarget;
  enabled: boolean;
  /** `parallel` unless it was set: what every schedule did before there was a choice */
  overlap: ScheduleOverlap;
  /** Null until it has fired once */
  lastRunAt: string | null;
  /** Null when it is disabled, or when the expression will never fire again */
  nextRunAt: string | null;
  createdAt: string;
}

/**
 * `started`: it launched, and what happened next belongs to the chat or the orchestration.
 * `skipped`: the slot passed while the wrapper was down.
 * `overlapped`: the slot fired while the last run was still going and the policy was `skip`, or it
 * was `queue` and a newer slot took its place before it could start.
 * `queued`: the slot fired while the last run was still going and the policy was `queue`; it becomes
 * `started` (keeping its `slot`) when that run ends.
 */
export type ScheduleRunStatus = 'started' | 'failed' | 'skipped' | 'overlapped' | 'queued';

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  /** When this row was written: the moment it fired, or the moment the wrapper noticed it had skipped */
  at: string;
  /** The cron slot this run answers, as an ISO time; absent for a run started by hand */
  slot?: string;
  status: ScheduleRunStatus;
  chatId?: string;
  orchestrationId?: string;
  error?: string;
}

/** What an expression will do, for a form to show before it is saved. */
export interface SchedulePreview {
  valid: boolean;
  /** Which field is wrong, when it is not valid */
  error?: string;
  /** The expression in words */
  description?: string;
  /** The zone it was read in */
  timezone: string;
  /** The next fires, ISO times */
  next: string[];
}

export interface CreateScheduleRequest {
  name: string;
  cron: string;
  timezone?: string;
  target: ScheduleTarget;
  /** Starts enabled unless this says otherwise */
  enabled?: boolean;
  /** `parallel` when absent */
  overlap?: ScheduleOverlap;
}

export interface UpdateScheduleRequest {
  name?: string;
  cron?: string;
  /** Null goes back to the server's zone */
  timezone?: string | null;
  target?: ScheduleTarget;
  enabled?: boolean;
  overlap?: ScheduleOverlap;
}

// ---------- Accounts ----------

/**
 * How an account signs in: `login` is `claude auth login` in the account's own config dir (it has an
 * email, an organization and a plan); `token` is a `claude setup-token` and `api-key` an API key,
 * which have no identity of their own, so they need an alias.
 */
export type AccountKind = 'login' | 'token' | 'api-key';

/** A weekly limit that applies to one model only (`Fable`), beside the account-wide windows. */
export interface ScopedRateLimit extends RateLimitWindow {
  /** The model's display name as the CLI states it (`Fable`) */
  model: string;
  /** The window it counts in; today always `seven_day` */
  window: string;
}

/**
 * The usage credits of a subscription account: what it may spend beyond its plan limits. Amounts
 * are in minor units (`1230` with `exponent: 2` is 12.30), as the CLI states them.
 */
export interface AccountCredits {
  /** `extra_usage.is_enabled`, the typed answer: false while credits cannot cover sends */
  enabled: boolean;
  /** Spent this month, in minor units */
  usedMinor: number;
  /** The monthly cap in minor units; null when there is none */
  limitMinor: number | null;
  /** ISO 4217 code; null when the CLI states none */
  currency: string | null;
  /** Decimal places of the currency (2 for USD, EUR) */
  exponent: number;
  /** The cap is reached: nothing more is spent until the month turns. Worked out from the spend and the cap when the CLI does not say */
  limitReached: boolean;
  /** Why the CLI says they are off, when it does */
  disabledReason: string | null;
  /** They were on once: tells "never set up" from "turned off" */
  everEnabled: boolean;
}

/** What only the CLI's `get_usage` control request states about an account; kept beside the folded windows. */
export interface AccountCliUsage {
  /** ISO time the CLI was asked */
  observedAt: string;
  /** Subscription type as the CLI states it (`max`, `pro`, `team`, `enterprise`); null for none */
  plan: string | null;
  /** False for an API-key account: it has no subscription limits to read */
  available: boolean;
  scoped: ScopedRateLimit[];
  credits: AccountCredits | null;
}

/** One account's usage, folded from its stream events, the CLI's `get_usage` and, when idle, the CLI's cache. */
export interface AccountLimit {
  state: ProviderLimitState;
  /** The window that binds (`five_hour`, `seven_day`), when it is known */
  window: string | null;
  /** Use of that window, 0..1; null when nothing was read */
  utilization: number | null;
  /** ISO time the binding window resets; null when unknown */
  resetsAt: string | null;
  windows: Record<string, RateLimitWindow>;
  /** When the reading was taken: the cache can be days old, so the UI says how old */
  observedAt: string;
  /**
   * `stream`: a run reported it; `cli`: the CLI answered `get_usage`; `cache`: read from the account
   * dir's `cachedUsageUtilization`; `failure`: a turn died on it
   */
  source: 'stream' | 'cli' | 'cache' | 'failure';
  /**
   * The last `get_usage` answer, kept even when a newer stream reading supplied the windows: the
   * per-model limits and the credits come from it only. Absent until the account was refreshed.
   */
  cli?: AccountCliUsage;
  /**
   * Set only while `state` is `exhausted`: whether the account's usage credits cover sends past its
   * spent plan, by `get_usage` (`cli.credits` on and not at their cap) and no rejection since. True
   * is the `overage` state ({@link AccountLimitState}). `state` stays `exhausted` so that whatever
   * does not read this field treats the account as out, which is the credits setting's default.
   */
  creditsCover?: boolean;
  /** What the stream last said of the account's credits; hints only, never a reason to decide alone */
  overageHints?: AccountOverageHints;
}

/**
 * What an account's state is for a person: the folded `state`, with `overage` where it is
 * `exhausted` and `creditsCover` is true (the plan is spent and its credits pay for what runs there).
 */
export type AccountLimitState = ProviderLimitState | 'overage';

/**
 * The overage fields of the account's last `rate_limit_event` that carried any. The SDK types them
 * with no meaning, and only `overageEnabled` and `errorCode` are documented
 * (docs/decisions/credits-in-the-stream.md), so they are kept to look again (`get_usage`) or to word
 * a reason, never to decide by themselves that money is being spent.
 */
export interface AccountOverageHints {
  /** ISO time of the event */
  observedAt: string;
  /** `isUsingOverage` */
  using?: boolean;
  /** `overageStatus`: `allowed`, `allowed_warning` or `rejected` */
  status?: string;
  /** `overageDisabledReason`, as the CLI words it; the list of values grows, so never branch on it */
  disabledReason?: string;
  /** `overageEnabled` (documented, on `allowed_warning` only) */
  enabled?: boolean;
  /** The event was a rejection with `errorCode: credits_required`: included usage spent, no credits to cover it */
  creditsRequired?: boolean;
  /**
   * The `seven_day_overage_included` window, a window of the plan (not a model's): shown, never one
   * the account's state is folded from, since what it counts is not documented
   */
  included?: RateLimitWindow;
}

/** One Claude account: a config directory of its own, chosen per process. */
export interface Account {
  id: string;
  kind: AccountKind;
  /** Shown instead of the email; required for `token` and `api-key`, which have no identity */
  alias: string | null;
  /** From `claude auth status`; null for `token` and `api-key` */
  email: string | null;
  organization: string | null;
  /** Subscription type (`max`, `pro`, ...); null when the CLI reports none */
  plan: string | null;
  /** A disabled account is never chosen for new work */
  enabled: boolean;
  /** `claude auth status` says it is logged in */
  signedIn: boolean;
  /**
   * Whether the sign-in can be relied on: `expired` after a run on it failed to authenticate,
   * `incomplete` when its credentials file has no refresh token (a broken copy), `ok` when neither
   * is so and the account is signed in, `unknown` when nothing says either way. Anything but `ok`
   * or `unknown` makes `signedIn` false.
   */
  signInState: AccountSignInState;
  /**
   * ISO time a run on it failed because the CLI could not authenticate; cleared when the account
   * signs in again. Absent while it can authenticate
   */
  authFailedAt?: string;
  /** When the credential was last checked with `get_usage` (no turn) or a test message; null when never */
  checkedAt: string | null;
  /**
   * Null until something was read. For an account signed in as the same Claude account as others
   * (`sameAs`) it is the one reading of the limit they share: the newest, or the one that says it is out
   */
  limits: AccountLimit | null;
  /**
   * The other accounts signed in as the same Claude account (the same `accountUuid` and organisation
   * in what the CLI wrote): one subscription with one usage limit, which rotation counts once. Absent
   * when there is none, and always for `token` and `api-key` accounts, which carry no such identity.
   */
  sameAs?: string[];
  /**
   * Where the account's configuration comes from and how its dir stands against it, as
   * the `/accounts` routes serve it; other listings (the overview, the account
   * view) leave it out, since reading every item of every dir is not free. Absent for the CLI's own
   * login (`default`), which is the source of the shared configuration and has no mode.
   */
  config?: AccountConfig;
}

/**
 * Where an account's configuration comes from (docs/plans/account-configuration-and-project-rules.md
 * §6.1): `shared` links the default dir's settings, instructions, agents, commands, skills and the
 * rest into the account's dir, kept in sync before every run; `independent` keeps the account's own files,
 * which Claudio leaves alone. Identity is always the account's own and history always shared,
 * whatever the mode.
 */
export type AccountConfigMode = 'shared' | 'independent';

/** What an account that turns `independent` starts from: a copy of the shared configuration, or nothing */
export type AccountConfigStart = 'copy' | 'empty';

/**
 * One item of an account's dir against the default dir. `linked`: a link to the default's item.
 * `missing`: the default has it and the next pass will link it. `own`: the account's own file or
 * dir. `absent`: an independent account without it, which the CLI runs without. `conflict`: something is
 * where a link should be and Claudio will not decide for the person (`reason` says what).
 * `not-in-default`: the default dir has no such item, so there is nothing to share yet.
 */
export type AccountConfigItemState = 'linked' | 'missing' | 'own' | 'absent' | 'conflict' | 'not-in-default';

/**
 * Why an item stands as it does or a step is what it is. `real-file`, `real-dir`, `link-elsewhere`:
 * what is in the way of a link. `empty`, `identical`: in the way, but empty or byte for byte the
 * default's, so it is moved aside and linked with no question. `aside-taken`: the place it would be
 * kept already holds something. `failed`: the file system refused (the message is in the log).
 */
export type AccountConfigReason = 'no-source' | 'own-item' | 'link-elsewhere' | 'real-file' | 'real-dir' | 'empty' | 'identical' | 'aside-taken' | 'failed';

export interface AccountConfigItem {
  /** The entry's name in a Claude Code config dir (`settings.json`, `agents`, `agent-memory`) */
  name: string;
  kind: 'file' | 'dir';
  /** `config` follows the account's mode; `history` is shared whatever the mode */
  class: 'config' | 'history';
  state: AccountConfigItemState;
  reason?: AccountConfigReason;
}

/** `Account.config` and `GET /accounts/:id/config`. */
export interface AccountConfig {
  mode: AccountConfigMode;
  /** `conflict` when an item is in conflict, `repair` when an item waits for its link or a switch was left half-way, `ok` otherwise */
  state: 'ok' | 'repair' | 'conflict';
  items: AccountConfigItem[];
  /** A switch that was interrupted before it ended; applying it again finishes it */
  switching: { to: AccountConfigMode; start: AccountConfigStart } | null;
  /** The dirs under `<account dir>/.claudio-own/` that hold what was moved aside, oldest first: never deleted by Claudio */
  keptAside: string[];
  /** How the account's installed plugins stand against the default's; empty for an independent account, which is meant to differ */
  plugins: AccountPlugins;
  /** How the account's MCP sign-ins stand against the default's; empty for an independent account */
  signIns: AccountSignIns;
}

/**
 * The MCP servers whose OAuth sign-in a shared account does not share with the default, by server
 * name (docs/plans/account-configuration-and-project-rules.md, "S6 follow-up"). Claudio copies the
 * default's `mcpOAuth` entries into the account's own `.credentials.json` in the background, one way.
 * `missing`: signed in on the default and copyable, not in place yet (the account has a live chat, or
 * the CLI canary's `s6` check failed). `rotating`: signed in on the default with a refresh token Claudio
 * does not copy, because the server rotates it or has not been seen to keep it: it needs a sign-in on
 * this account. `ownOnly`: signed in on this account and not on the default, so it reaches no other
 * account until it is signed in on the default.
 */
export interface AccountSignIns {
  missing: string[];
  ownOnly: string[];
  rotating: string[];
}

/**
 * The plugins of the default account that a shared account does not run as well as the default, by
 * the default's `plugin@marketplace` id, from the install records of both dirs (docs/accounts.md,
 * "Plugins of a shared account"). `missing`: not installed on the account. `behind`: installed at an
 * older version. Claudio brings both in line with the CLI's own `claude plugin` commands in the
 * background, so a non-empty list means a pass is waiting (the account has a live chat) or the last
 * command failed. `manual`: what Claudio cannot bring in line and a person has to: a marketplace the
 * CLI cannot add again, a plugin the CLI's directory does not offer on this account, or an update that
 * stayed behind. A plugin the account runs newer than the default, or at a version that compares with
 * nothing (`unknown`), is not listed. Only plugins the default has switched on are considered.
 */
export interface AccountPlugins {
  missing: string[];
  behind: string[];
  manual: string[];
}

/**
 * One step of a switch or of a "use shared". `keep`: already as it should be. `link`: an absent
 * item is linked. `copy`: a link (or an absent item) becomes a copy of the default's item. `unlink`:
 * the link is removed and nothing replaces it (`start: 'empty'`). `replace`: the account's item is
 * moved aside, then linked. `move-aside`: moved aside, nothing to link. `skip`: nothing to do.
 * `conflict`: left exactly as it is.
 */
export type AccountConfigAction = 'keep' | 'link' | 'copy' | 'unlink' | 'replace' | 'move-aside' | 'skip' | 'conflict';

export interface AccountConfigStep {
  name: string;
  class: 'config' | 'history';
  action: AccountConfigAction;
  reason?: AccountConfigReason;
}

/** `GET /accounts/:id/config/plan`: what applying the same switch would do, with nothing changed yet. */
export interface AccountConfigPlan {
  account: string;
  from: AccountConfigMode;
  to: AccountConfigMode;
  /** For a switch to `independent`; null for `shared` */
  start: AccountConfigStart | null;
  /** Where moved items would be kept, relative to the account's dir (`.claudio-own/<time>`); null when nothing moves */
  aside: string | null;
  steps: AccountConfigStep[];
}

/** `PUT /accounts/:id/config`: switch the account's configuration, or finish a switch left half-way. */
export interface AccountConfigRequest {
  mode: AccountConfigMode;
  /** Only for `independent`; `copy` when absent */
  start?: AccountConfigStart;
}

/** `POST /accounts/:id/config/items/:name`: settle one item in conflict. Only `shared` today: the account's item is moved aside and the default's linked. */
export interface AccountConfigItemRequest {
  use: 'shared';
}

/** What a switch or a "use shared" did, step by step, and the account as it stands after it. */
export interface AccountConfigResult {
  account: Account;
  /** Each item's step as it was carried out; a step that failed reads `conflict` with `reason: 'failed'` */
  steps: AccountConfigStep[];
  /** Relative to the account's dir; null when nothing was moved */
  aside: string | null;
}

/**
 * The checks of the CLI canary (docs/plans/account-configuration-and-project-rules.md §5, §6.7, S6
 * follow-up): `s1` the CLI's rewrite of `.claude.json` keeps a symlink, `s2` a linked `plugins/` and
 * `settings.json` survive a plugin install and update, `s3c` project MCP trust is read from the
 * account's state file in Claudio's own stream-json mode, `s6` an `mcpOAuth` entry copied into another
 * config dir under the key Claudio computes is accepted by the CLI (a failure stops the sign-in copies).
 */
export type CliCanaryCheckId = 's1' | 's2' | 's3c' | 's6';

/**
 * `pass` and `fail` are what the CLI did; `needs-sign-in` is a check the CLI would not run without an
 * account signed in (none is run with one); `error` is a check that could not run at all (a timeout, no
 * binary), which says nothing about the CLI.
 */
export type CliCanaryState = 'pass' | 'fail' | 'needs-sign-in' | 'error';

export interface CliCanaryCheck {
  id: CliCanaryCheckId;
  state: CliCanaryState;
  /** What the check saw, in English and without any credential: a path under the temp dir, a status */
  observed: string;
}

/** What one CLI version did under the canary: every check, run together in a temp dir */
export interface CliCanary {
  version: string;
  checkedAt: string;
  /** `fail` if any check failed, else the first check that could not pass, else `pass` */
  state: CliCanaryState;
  checks: CliCanaryCheck[];
}

/** `GET /accounts/canary`: the installed CLI's version, whether a check is running now, and what it found */
export interface CliCanaryStatus {
  /** The CLI version Claudio last read; null when no CLI is installed */
  version: string | null;
  running: boolean;
  /** For `version`; null until the canary has run on it */
  result: CliCanary | null;
}

/** The account new work would start on, as Settings and the status bar name it */
export interface AccountInUse {
  id: string;
  /** The alias, else the email, else the id */
  label: string;
  kind: AccountKind;
  signInState: AccountSignInState;
  checkedAt: string | null;
  /** The account's own reading: what the status bar draws for "Claude", never another account's */
  limit: AccountLimit | null;
  /** Subscription type (`max`, `pro`, ...); null when none is known */
  plan: string | null;
}

/**
 * The accounts as every screen reads them, computed once (`Core.accountView()`): the account new work
 * starts on, the list, and whether every account that could take work is out. `GET /auth.inUse` and
 * `overview.accounts` are this view, so the status bar, the chip and the cards cannot disagree.
 */
export interface AccountView {
  /** The account new work would start on: the pin-less choice, which honours `settings.preferred`; null when none can take work */
  inUse: AccountInUse | null;
  /** Why `inUse` is null; null while it is set */
  inUseReason: AccountInUseReason | null;
  /** Every account, the CLI's own login left out while it has no credential */
  accounts: Account[];
  /** Every enabled, signed-in account is out (exhausted, with its reset ahead or unknown) */
  atLimit: boolean;
  /** ISO time of the earliest reset among the accounts that are out; null when none is or none gave one */
  nextReset: string | null;
  settings: AccountsSettings;
}

/** The answer of refreshing accounts' usage: every account as it lists now, and those the CLI could not read. */
export interface AccountsRefreshResult {
  accounts: Account[];
  /** An account whose read failed or timed out keeps its last reading */
  failed: { id: string; error: string }[];
}

/** Which account new work takes among the eligible ones. */
export type AccountStrategy = 'order' | 'least-used';

/** `accounts.json`: when and how work moves to another account. */
export interface AccountsSettings {
  /** Switch account at a limit; off waits for the reset instead */
  rotateOnLimit: boolean;
  /** Utilization (0-100) of an account's binding window from which it counts as at its limit */
  threshold: number;
  /** Points (0-100) below the threshold an account must fall before it is chosen again */
  hysteresis: number;
  /**
   * Seconds an account is left alone after a rejection that gave no reset (or one of extra usage):
   * recorded on that account's reading, which reads exhausted until then
   */
  cooldownSeconds: number;
  strategy: AccountStrategy;
  /**
   * The account new work starts on while it has room and the chat's policy allows it; null leaves the
   * choice to the strategy. A pin wins over it, and a project policy that does not list it too.
   * `PUT /accounts/settings` accepts an enabled account's id.
   */
  preferred: string | null;
  /**
   * The global order of the accounts, which the `order` strategy follows; empty means the order they
   * are listed in. `PUT /accounts/settings` accepts every enabled account's id once (disabled ones
   * may be listed too); an account added later goes after the ones named.
   */
  order: string[];
  /**
   * The configuration mode an account added from now on starts in; `shared` unless a person chose.
   * An independent account starts from a copy of the shared configuration.
   */
  newAccountConfig: AccountConfigMode;
  /**
   * Whether work may run on each account's usage credits once its plan is spent, by account id. An
   * account it does not name is `never`, the default: Claudio spends credits only where a person
   * switched that on for the account here, even when they are on at claude.ai.
   */
  credits: Record<string, AccountCreditsSetting>;
}

/**
 * How an account's usage credits may be spent by Claudio's work.
 *
 * - `never`: an account in the `overage` state is out, as one with its plan spent.
 * - `last-resort`: it is taken only when no account has plan quota left.
 * - `allow`: it is taken as an account over the threshold is, after the accounts with room.
 */
export type AccountCreditsUse = 'never' | 'last-resort' | 'allow';

export interface AccountCreditsSetting {
  use: AccountCreditsUse;
  /**
   * Claudio's own monthly cap on the account's credits, in minor units of their currency: work stops
   * taking the account once the month's spend reaches it. Null leaves only the cap set at claude.ai.
   */
  capMinor: number | null;
}

/** How far an account's sign-in can be trusted. */
export type AccountSignInState = 'ok' | 'expired' | 'incomplete' | 'unknown';

/** `POST /chats/:id/account`: the account the chat's next execution runs on. The chat's current one cancels a pending switch. */
export interface SwitchChatAccountRequest {
  accountId: string;
  /**
   * "Use another account once": an account the rule of the chat's project does not allow takes the
   * chat for one turn, and the rule moves it back when the turn ends. A person's choice only, recorded
   * on the switch's rotation event (`data.once`). Ignored for an account the rule allows.
   */
  once?: boolean;
}

/** Why an account cannot be chosen for a chat. `sign-in-expired`: its `signInState` is `expired` or `incomplete`. */
export type AccountSwitchRefusalCode = 'disabled' | 'sign-in-expired' | 'signed-out' | 'exhausted' | 'model-unavailable' | 'same-account' | 'not-allowed';

/** `pending`: the chat is working, so the switch waits for its turn to end. */
export interface SwitchChatAccountResponse {
  chat: ChatSummary;
  pending: boolean;
}

/**
 * Why the chosen account changed. `credits`: the work left an account whose plan is spent because
 * its credits may not pay for it, or it went on to one whose credits may (docs/accounts.md, the
 * credits setting). `reserve`: the account is under the work's threshold but another project with
 * work in progress holds headroom on it (docs/plans/account-configuration-and-project-rules.md §7.2).
 * `rule`: the account the work was on is not one its project's rule allows (a rule was set or changed
 * under a running chat), so it moved at the end of its turn.
 */
export type AccountSwitchReason = 'limit' | 'threshold' | 'person' | 'disabled' | 'signed-out' | 'auth' | 'credits' | 'reserve' | 'rule';

/**
 * On what grounds the account choice took its account, so a person never meets an arbitrary one.
 *
 * - `pin`: the chat is pinned to it. `current`: the work stays where it is, under the threshold.
 * - `preferred`: the person's preferred account; `project-preferred`: the preferred account of the
 *   project's rule, which replaces it there.
 * - `order`, `least-used`: the strategy among the accounts with room; `only-one`: it was the only one
 *   with room; `same-config`: the strategy would have taken an account of another configuration
 *   group, and this one shares the configuration of the account the work is on.
 * - `over-threshold`: no account was under the threshold, and running beats waiting.
 * - `reserve-released`: the headroom another project reserves on it is used, because every other
 *   account is out.
 * - `credits`: no account has plan quota left, and its credits setting allows it as a last resort.
 * - `none`: no account can take the work now.
 */
export type AccountChoiceBasis =
  | 'pin'
  | 'current'
  | 'preferred'
  | 'project-preferred'
  | 'order'
  | 'least-used'
  | 'only-one'
  | 'same-config'
  | 'over-threshold'
  | 'reserve-released'
  | 'credits'
  | 'none';

/**
 * Why an account a rule touched was not chosen. `not-allowed`: the project's rule does not list it;
 * `reserved`: another project with work in progress reserves headroom on it; `other-config`: the rule
 * rotates only within the configuration group of the account the work is on.
 */
export type AccountChoicePassReason = 'not-allowed' | 'reserved' | 'other-config';

export interface AccountChoicePass {
  account: string;
  because: AccountChoicePassReason;
  /** The project whose rule or reserve kept the work off it, when known */
  project?: string;
}

/** The explanation every account choice carries (`Choice.why`). */
export interface AccountChoiceWhy {
  basis: AccountChoiceBasis;
  /** The project whose rule (`project-preferred`) or reserve (`reserve-released`) decided it */
  project?: string;
  /** Accounts a project rule or reserve kept the work off; absent when none did */
  passedOver?: AccountChoicePass[];
  /** The account the work is pinned to when the project's rule does not allow it: the pin was ignored (B16) */
  pinIgnored?: string;
}

/**
 * What is left to a piece of work when its project's rule found no allowed account with room (§7.2
 * of docs/plans/account-configuration-and-project-rules.md): wait for the earliest reset among the
 * allowed accounts, or, for a person's chat only, one turn on an account the rule leaves out.
 */
export type NoRoomChoice = 'wait' | 'once';

/**
 * A wait or a notice caused by a project rule rather than by every account being out: the rule left
 * the work off accounts that had room. Carried as data so a page can name the project by its name and
 * say it in the reader's language; `ProviderMove.reason` keeps the same in English for logs.
 */
export interface NoRoomRule {
  /** The project whose rule it is; null for the rule of chats of no project (`looseChats`) */
  project: string | null;
  /** ISO time the first allowed account is back; null when nothing said */
  resetsAt: string | null;
  choices: NoRoomChoice[];
}

/**
 * Which accounts the chats of some projects may use, in what order, and when to move on. A project
 * with no policy takes the global {@link AccountsSettings}.
 */
export interface RotationPolicy {
  id: string;
  /** Utilization (0-100) past which the next account in `order` is taken; the global one when absent */
  threshold?: number;
  /** Account ids a chat of these projects may use, in order of preference; every account when absent */
  order?: string[];
  /**
   * The account these projects prefer, which replaces the person's preferred account for them. One
   * of `order` when it is set, else any account.
   */
  preferred?: string;
  /**
   * Headroom kept on the account the rule prefers (else the first of `order`) while these projects
   * have work in progress: the other projects' work leaves it `percent` points of utilization earlier.
   * At most one rule reserves on an account. Absent: no reserve.
   */
  reserve?: ProjectReserve;
  /** Rotate only among accounts that share the configuration of the one the work is on; absent: it may cross */
  strictConfig?: boolean;
  /** Project ids this policy governs; at most one policy governs a project */
  projects: string[];
  /** It also governs the chats that belong to no project; at most one policy does */
  looseChats?: boolean;
}

/** The headroom a project's rule keeps on its preferred account (docs/accounts.md, project rules). */
export interface ProjectReserve {
  /** Points of utilization (1-30) the account's threshold drops by for work of other projects */
  percent: number;
}

export interface RotationPolicyRequest {
  threshold?: number;
  order?: string[];
  preferred?: string;
  reserve?: ProjectReserve;
  strictConfig?: boolean;
  projects: string[];
  looseChats?: boolean;
}

/** One reading of an account's usage, kept as a row so the panel can draw a line. */
export interface UsageHistoryPoint {
  at: string;
  /** Share of the window consumed (0-100) */
  pct: number;
  window: 'five_hour' | 'seven_day';
  /** Account id */
  account: string;
}

/** One account switch or wait, as `rotation_events` keeps it. */
export interface RotationEvent {
  seq: number;
  ts: string;
  /** `switch` when a chat moved to another account, `wait` when none was left */
  event: string;
  /** Account ids; null when there was no previous account */
  from: string | null;
  to: string | null;
  reason: string | null;
  detail: string | null;
  data: Record<string, unknown> | null;
}

/** `POST /accounts`: a `login` account, signed in by the CLI itself. */
export interface AddLoginAccountRequest {
  /** Shown instead of the email; optional, since the CLI reports an identity */
  alias?: string;
  /** Pre-fills the email the CLI asks for */
  email?: string;
}

/** `POST /accounts/token`: a `token` (`claude setup-token`) or `api-key` account. Write-only secret. */
export interface AddTokenAccountRequest {
  kind: 'token' | 'api-key';
  /** Required: these have no identity of their own */
  alias: string;
  /** The token or key; kept in a 0600 file of the account's dir and never answered back */
  secret: string;
}

/** `DELETE /accounts/:id` refused with 409: live chats run on the account; stop them or move them first. */
export interface AccountInUseResponse {
  error: string;
  code: 'account-in-use';
  /** Ids of the live chats whose process runs on the account */
  chats: string[];
}

/** `PATCH /accounts/:id` */
export interface UpdateAccountRequest {
  alias?: string | null;
  enabled?: boolean;
}

/**
 * `expired`: the CLI waited for a code the person never pasted and the sign-in was stopped.
 * `duplicate`: a new account signed in as a Claude account that is already here; it was not kept
 * (its dir and the credentials the sign-in wrote are removed), and `account` is the one already here.
 */
export type AccountLoginState = 'starting' | 'waiting-for-person' | 'succeeded' | 'failed' | 'expired' | 'cancelled' | 'duplicate';

/**
 * The sign-in of a `login` account, as `POST /accounts` started it. Carries the URL the CLI printed
 * and nothing else it said.
 */
export interface AccountLoginSession {
  id: string;
  /** The account the sign-in is for; removed again when the sign-in fails or is cancelled and it never signed in */
  accountId: string;
  state: AccountLoginState;
  /** The page the person opens, once the CLI printed it */
  url: string | null;
  startedAt: string;
  endedAt: string | null;
  /** The account once the sign-in succeeded; for a `duplicate`, the account already here it is the same as */
  account: Account | null;
}

/** `POST /accounts/logins/:id/code`: the code the page showed, when the CLI's browser could not open. Write-only. */
export interface AccountLoginCodeRequest {
  code: string;
}

// ---------- Overview ----------

export interface Overview {
  system: SystemInfo;
  /** One reading per provider that has one; Claude's is derived from the account in use (`accounts.inUse.limit`) */
  limits: ProviderLimit[];
  /** The account view every screen reads; absent until the server runs the accounts package */
  accounts?: AccountView;
  counts: {
    projects: number;
    chats: number;
    chatsWorking: number;
    chatsWaiting: number;
    /** Commands and agents running in the background, whichever chat sent them */
    backgroundTasks: number;
    subagents: number;
    /** Claude Code workflows running right now */
    workflows: number;
    orchestrationsRunning: number;
  };
  recentChats: ChatSummary[];
}

export interface SetCredentialsRequest {
  /** Token from `claude setup-token` */
  oauthToken?: string;
  apiKey?: string;
}

export interface AuthVerification {
  ok: boolean;
  /** Model reply, or the CLI error */
  detail: string;
  auth: AuthStatus;
}

export interface CreateProjectRequest {
  name: string;
  /** Clone this repository instead of creating an empty directory */
  gitUrl?: string;
  /** Configures the project from a template; without one, and without `modules`, every module is off */
  template?: ProjectTemplateId;
  /** The modules to switch on; when given, it replaces the template's choice instead of adding to it */
  modules?: ProjectModule[];
}

export interface ApiError {
  error: string;
  detail?: string;
}

// ---------- Supervisor ----------
//
// The optional supervisor of docs/plans/agent-observability.md §3: a small model that reads a
// worker's last steps when its health turns bad and proposes a hint, which a person sends on, or it
// sends on its own. A housekeeping chat of the CLI like every other model call. Since
// docs/plans/settings-ia.md §7.2 its one control is the `supervisor.intervene` point's mode, and its
// model and cap are the decision engine's CLI settings (its own cap, `cli.supervisorMaxCostUsd`); `supervisor.json` is read once, by a
// migration, and never written again.

/**
 * The view `GET /settings/supervisor` derives from the point (deprecated: read
 * `GET /decisions/settings`). `enabled` is the mode not being `off`, `autoSend` the mode being
 * `active`; `model` and `maxCostUsd` are the engine's `cli.model` and `cli.supervisorMaxCostUsd`.
 */
export interface SupervisorConfig {
  enabled: boolean;
  /** Model of the housekeeping chat: the decision engine's CLI model */
  model: string;
  /** Send the proposal to the worker on its own instead of waiting for a person */
  autoSend: boolean;
  /** Passed to the housekeeping chat as `--max-budget-usd`: the engine's `cli.supervisorMaxCostUsd` */
  maxCostUsd: number;
}

/**
 * `PUT /settings/supervisor` (deprecated): `enabled` and `autoSend` set the `supervisor.intervene`
 * point's mode (off, shadow, active); `model` and `maxCostUsd` are accepted and ignored.
 */
export interface UpdateSupervisorConfigRequest {
  enabled: boolean;
  autoSend?: boolean;
  model?: string;
  maxCostUsd?: number;
}

/**
 * `sent`: it reached the worker, by hand or by the Supervisor on its own. `not-stuck`: the Supervisor's
 * own draft judged the worker not stuck, so nothing was proposed or sent; kept so that occurrence is
 * not asked about again.
 */
export type SupervisorProposalStatus = 'proposed' | 'sent' | 'dismissed' | 'not-stuck';

/** Who sent a hint: a person from the health panel, or the Supervisor on its own under Active */
export type SupervisorProposalSender = 'supervisor' | 'person';

/** One answer of the supervisor. A row, because they accumulate; at most one per occurrence of a signal per chat. */
export interface SupervisorProposal {
  id: string;
  chatId: string;
  /** Set when the worker is a task of an orchestration */
  taskId?: string;
  orchestrationId?: string;
  /** The signal that woke it */
  signal: HealthSignalKind;
  /**
   * Which occurrence of the signal: the call it is about (`toolUseId`), else when it started
   * (`since`). A second hang of the same kind is a new occurrence and gets its own answer. Absent on
   * proposals made before occurrences were kept.
   */
  occurrence?: string;
  /** The subagent the signal was about, when a subagent made the call; its hint asks the lead to relay or stop it */
  agent?: HealthSignalAgent;
  /** One or two lines for the worker, ready to send or to edit first */
  hint: string;
  /** What the housekeeping chat cost, as the CLI reported it; added to the graph's when the worker is a task */
  costUsd: number;
  at: string;
  status: SupervisorProposalStatus;
  /** Who sent it, once sent; absent while unsent, and on hints sent before this was kept */
  sentBy?: SupervisorProposalSender;
}

// ---------- Web Push ----------

/**
 * What a browser needs before it can subscribe. The private half of the keypair never leaves the
 * server, so this is the whole of what a client may know about it.
 */
export interface PushKeyInfo {
  /** False when the server could not make itself a keypair; no route will send while it is false */
  configured: boolean;
  /** URL-safe base64 VAPID public key, or null when there is none */
  publicKey: string | null;
}

/** The two keys a browser's `PushSubscription` carries, used to encrypt the payload (RFC 8291). */
export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

/**
 * `POST /push/subscriptions`: the browser's `PushSubscription` JSON plus what this install wants.
 * Sent again whenever the browser rotates the subscription, and an endpoint that is already
 * registered is refreshed rather than duplicated.
 */
export interface RegisterPushSubscriptionRequest {
  endpoint: string;
  keys: PushSubscriptionKeys;
  /** Kinds worth waking this install for; every kind when omitted */
  kinds?: NotificationKind[];
  /** How much this install may be interrupted; `important` when omitted */
  level?: NotificationLevel;
  /**
   * Do not push to this install while its page says it is open and in front (`POST
   * /push/presence`); `true` when omitted
   */
  skipWhileOpen?: boolean;
  /** What the Settings list calls this install, e.g. "Pixel 8 · Chrome". Derived from the user agent */
  label?: string;
}

/**
 * One registered install. The endpoint is truncated: a full push endpoint URL is a capability to
 * notify that install, and a list route is not the place to hand it out. `id` is derived from the
 * endpoint, so the browser that registered recognises itself by the id its own registration returned.
 */
export interface PushSubscriptionSummary {
  id: string;
  /** Origin of the push service and an elided tail — enough to tell two installs apart */
  endpoint: string;
  label: string;
  kinds: NotificationKind[];
  level: NotificationLevel;
  /** No push while this install's page is open and in front */
  skipWhileOpen: boolean;
  createdAt: string;
  /** Last time this install registered or refreshed */
  lastSeenAt: string;
}

/** `DELETE /push/subscriptions`: the endpoint a browser is unsubscribing, or the id of a row in the list. */
export interface RemovePushSubscriptionRequest {
  endpoint?: string;
  id?: string;
}

/**
 * `POST /push/presence`: this install's page is open and in front right now. The endpoint is the
 * proof the caller holds the subscription: the id in the list is derived from it and is not enough.
 */
export interface PushPresenceRequest {
  endpoint: string;
  /** `false` when the page leaves the front, so the mark ends at once and not when it expires; `true` when omitted */
  present?: boolean;
}

/** `POST /push/test`: one install by endpoint or id, or every registered install when both are omitted. */
export interface SendTestPushRequest {
  endpoint?: string;
  id?: string;
}

/** What a send attempt did, so the UI can say more than "sent". */
export interface PushSendResult {
  /** Installs the push service accepted the notification for */
  sent: number;
  /** Installs whose endpoint was gone (404/410) and whose row was deleted */
  removed: number;
  /** Installs the push service refused for any other reason; the row is kept */
  failed: number;
  /**
   * What the push service said about the first install it refused, when it said anything: the
   * status and body of the refusal, so a person reading "it failed" can tell a misconfigured VAPID
   * subject from a phone that is simply offline.
   */
  reason?: string;
}

/**
 * What travels in a push payload, and deliberately no more: it passes through a push service we do
 * not run, so it holds only what a lock screen shows anyway — no prompt text, no tool arguments,
 * no secrets. It is the small, non-private part of a `NotificationDraft`.
 */
export interface PushPayload {
  kind: NotificationKind;
  /** The dedupe key, shown as the notification `tag` so a chat replaces its own notification */
  key: string;
  title: string;
  body: string;
  /** Path to open, e.g. `/chats/<id>?prompt=<id>`; null when there is nothing but the app to open */
  href: string | null;
  /**
   * The same place as `href`, as an absolute URL on the tunnel's tailnet address at the moment the
   * push was sent; null while no tunnel is active. An install made on a tunnel address that has
   * since moved (another node name or port) still receives its pushes, so its worker opens this
   * instead of its own dead origin (docs/plans/tunnel.md, "Answer: notifications after a domain
   * change")
   */
  url: string | null;
  at: string;
  priority: NotificationPriority;
  runId: string | null;
  orchestrationId: string | null;
}

// ---- Live events (GET /api/events) ----

/** Why a run is waiting for a person: a tool call to approve, a question to answer, a plan to approve. */
export type RunWaitingReason = 'permission' | 'question' | 'plan';

/** Fields every event on the feed carries. */
export interface ClaudioEventBase {
  /** Monotonic per server process; what `Last-Event-ID` resumes from */
  id: number;
  at: string;
  /** One line a notification can show as it is */
  title: string;
}

/** What a run-scoped event says about the run it belongs to. */
export interface RunEventRef {
  runId: string;
  runName: string;
  /** Null until the CLI reports the session id */
  sessionId: string | null;
  /** Set for a worker of an orchestration */
  orchestrationId: string | null;
  /** Housekeeping runs (planner, auth check) that consumers usually leave out of notifications */
  internal: boolean;
}

export type RunEndStatus = 'completed' | 'failed' | 'stopped';

/** Where an event about work delegated inside a run belongs. `runId` is empty for a terminal session. */
export interface ActivityEventRef {
  runId: string;
  runName: string;
  sessionId: string | null;
}

export interface RunCreatedEvent extends ClaudioEventBase, RunEventRef {
  type: 'run.created';
  status: RunStatus;
}

/**
 * The run's status, turns, cost, last text, or pending prompts changed. A status change is sent as
 * it happens (`previousStatus` says from what: busy → idle is a finished turn); other changes are
 * coalesced to one event every ~250 ms per run.
 */
export interface RunUpdatedEvent extends ClaudioEventBase, RunEventRef {
  type: 'run.updated';
  status: RunStatus;
  previousStatus: RunStatus | null;
  turns: number;
  costUsd: number;
  pendingPrompts: number;
}

/** The process ended for good (until a message resumes it). */
export interface RunEndedEvent extends ClaudioEventBase, RunEventRef {
  type: 'run.ended';
  status: RunEndStatus;
  error: string | null;
  turns: number;
  costUsd: number;
}

export interface RunRemovedEvent extends ClaudioEventBase {
  type: 'run.removed';
  runId: string;
}

/** The run cannot go on until a person answers; `permissionId` is the request to answer. */
export interface RunWaitingEvent extends ClaudioEventBase, RunEventRef {
  type: 'run.waiting';
  reason: RunWaitingReason;
  permissionId: string;
  toolName: string;
}

export interface PermissionRequestedEvent extends ClaudioEventBase, RunEventRef {
  type: 'permission.requested';
  permissionId: string;
  toolName: string;
  reason: RunWaitingReason;
  description: string | null;
}

export interface PermissionResolvedEvent extends ClaudioEventBase, RunEventRef {
  type: 'permission.resolved';
  permissionId: string;
  toolName: string;
  /** `withdrawn` when the CLI took the question back; a timeout resolves as `deny` */
  outcome: 'allow' | 'deny' | 'withdrawn';
}

/** A turn died against the account's rate limit. */
export interface RunRateLimitedEvent extends ClaudioEventBase, RunEventRef {
  type: 'run.rateLimited';
  /** The provider that hit its limit; absent on an event from before limits were per provider */
  provider?: ProviderId;
  /** ISO time the limit resets; null or absent when unknown */
  resetsAt?: string | null;
}

/** A run hit its account's limit and its process was started again on another account. */
export interface RunAccountRotatedEvent extends ClaudioEventBase, RunEventRef {
  type: 'run.accountRotated';
  /** Account ids; null when the run was on the CLI's own default login */
  from: string | null;
  to: string | null;
  /** The interrupted turn was replayed on the new account */
  resumed: boolean;
}

/** New work will start on another account: the rotation chose it, or a person did. */
export interface AccountSwitchedEvent extends ClaudioEventBase {
  type: 'account.switched';
  /** Account ids; null when there was no previous choice */
  from: string | null;
  to: string | null;
  reason: AccountSwitchReason;
}

/**
 * A turn began running on an account's usage credits, its plan being spent and its credits setting
 * allowing it: once per account and local day, whichever process saw it first. Amounts are the
 * month's, in minor units, as `get_usage` last said them; absent when it never did.
 */
export interface AccountCreditsEvent extends ClaudioEventBase {
  type: 'account.credits';
  /** Account id */
  account: string;
  /** The account's alias, else its id: never its email */
  label: string;
  /** Local `YYYY-MM-DD` */
  day: string;
  usedMinor?: number;
  limitMinor?: number | null;
  currency?: string | null;
  exponent?: number;
}

/**
 * An account's reading or stored state changed (a reading kept, a sign-in marked or cleared, an
 * account added, removed or enabled, the settings). Debounced to one per 250 ms; it carries nothing:
 * the reader refetches the accounts, the auth status, the overview and the providers.
 */
export interface AccountsChangedEvent extends ClaudioEventBase {
  type: 'accounts.changed';
}

/**
 * The agent asked for the person with Claude Code's `PushNotification` tool. Claudio passes the
 * call's `message` on as a notification of the chat, whatever the CLI did with it on its own channels.
 */
export interface RunNotificationEvent extends ClaudioEventBase, RunEventRef {
  type: 'run.notification';
  /** The call that asked, which tells two notifications of one chat apart */
  toolUseId: string;
  /** What the agent wrote for the person, as it wrote it */
  message: string;
}

/** Work stopped to wait for its provider's limit to reset. */
export interface RunLimitWaitingEvent extends ClaudioEventBase, RunEventRef {
  type: 'run.limitWaiting';
  provider: ProviderId;
  resetsAt: string | null;
}

export interface TaskStartedEvent extends ClaudioEventBase, ActivityEventRef {
  type: 'task.started';
  taskId: string;
  taskType: string;
  description: string;
  toolUseId: string | null;
  /** Launched by a subagent rather than the main agent, when the CLI said so */
  fromSubagent: boolean;
}

export interface TaskEndedEvent extends ClaudioEventBase, ActivityEventRef {
  type: 'task.ended';
  taskId: string;
  taskType: string;
  description: string;
  /** As the CLI reports it: `completed`, `failed`, `killed`, `stopped`… */
  status: string;
  summary: string | null;
  fromSubagent: boolean;
}

export interface SubagentStartedEvent extends ClaudioEventBase, ActivityEventRef {
  type: 'subagent.started';
  toolUseId: string;
  /** The CLI's id for the agent; may only arrive with `subagent.updated` */
  agentId: string | null;
  subagentType: string;
  description: string;
  background: boolean;
}

/** The agent got its CLI id (which names its transcript) or was sent to the background. */
export interface SubagentUpdatedEvent extends ClaudioEventBase, ActivityEventRef {
  type: 'subagent.updated';
  toolUseId: string;
  agentId: string | null;
  subagentType: string;
  background: boolean;
}

export interface SubagentEndedEvent extends ClaudioEventBase, ActivityEventRef {
  type: 'subagent.ended';
  toolUseId: string;
  agentId: string | null;
  subagentType: string;
  description: string;
  status: 'completed' | 'failed' | 'stopped';
}

/** A running subagent's activity moved. At most one per subagent per second, like `chat.activity`. */
export interface SubagentActivityEvent extends ClaudioEventBase, ActivityEventRef {
  type: 'subagent.activity';
  /** The call that launched it, which is how its sidechain names it */
  toolUseId: string;
  agentId: string | null;
  activity: ChatActivity | null;
}

/** A workflow's phases, agents or token count moved while it runs. */
export interface WorkflowProgressEvent extends ClaudioEventBase, ActivityEventRef {
  type: 'workflow.progress';
  /** The CLI's workflow run id (`wf_…`) when known, the task id otherwise */
  workflowId: string;
  taskId: string | null;
  name: string | null;
  agentsRunning: number;
  agentsDone: number;
  agentsTotal: number;
  totalTokens: number | null;
}

export interface WorkflowEndedEvent extends ClaudioEventBase, ActivityEventRef {
  type: 'workflow.ended';
  workflowId: string;
  taskId: string | null;
  /**
   * The agent that ended it, so a link can open that agent instead of the whole workflow: the one
   * that failed when the workflow failed, otherwise the last one to report back. Null when no
   * agent has a transcript of its own.
   */
  agentId: string | null;
  name: string | null;
  status: 'completed' | 'failed' | 'stopped';
  summary: string | null;
  totalTokens: number | null;
}

/** An orchestration was created, changed status, or its integration moved. */
export interface OrchestrationUpdatedEvent extends ClaudioEventBase {
  type: 'orchestration.updated';
  orchestrationId: string;
  orchestrationName: string;
  status: OrchestrationStatus;
  previousStatus: OrchestrationStatus | null;
  integrationStatus: IntegrationStatus | null;
  /** Where the checks on the integration branch stand; set on the event that announces their change */
  verificationStatus?: VerificationStatus | null;
  costUsd: number;
}

export interface OrchestrationRemovedEvent extends ClaudioEventBase {
  type: 'orchestration.removed';
  orchestrationId: string;
}

export interface OrchestrationTaskEvent extends ClaudioEventBase {
  type: 'orchestration.task';
  orchestrationId: string;
  orchestrationName: string;
  taskId: string;
  taskName: string;
  status: OrchestrationTaskStatus;
  previousStatus: OrchestrationTaskStatus | null;
  runId: string | null;
  error: string | null;
}

/** Merging the tasks' branches conflicted; `paths` are what could not be merged. */
export interface OrchestrationConflictEvent extends ClaudioEventBase {
  type: 'orchestration.conflict';
  orchestrationId: string;
  orchestrationName: string;
  integrationStatus: IntegrationStatus;
  branch: string;
  paths: string[];
  /** An integrator agent is resolving it; false when the person has to */
  resolving: boolean;
}

/**
 * A worker committed, or its uncommitted work moved: what `GET …/changes` answers is stale. Sent for
 * a running task and for the integration branch while it is built, at most once per few seconds each,
 * so a commit is one event and a burst of edits is not many.
 */
export interface ChangesUpdatedEvent extends ClaudioEventBase {
  type: 'changes.updated';
  orchestrationId: string;
  orchestrationName: string;
  /** Null for the integration branch */
  taskId: string | null;
  branch: string;
  /** Commits on the branch that its base lacks */
  ahead: number;
  /** Files with changes that are in no commit */
  uncommitted: number;
}

/**
 * A chat or an orchestration task moved to another level of health, or its signals changed while it
 * stayed at one. Sent when a worker starts to look stuck and again when it recovers, never once per
 * check: the notification centre shows each of them as news.
 */
export interface HealthChangedEvent extends ClaudioEventBase, RunEventRef {
  type: 'health.changed';
  /** Set for a worker of an orchestration */
  taskId: string | null;
  taskName: string | null;
  level: HealthLevel;
  previousLevel: HealthLevel;
  /** The first (worst) signal's line, or `Nothing unusual.` when the chat recovered */
  reason: string;
  /** Stable key of `reason` (`health.ok` when the chat recovered), as on {@link HealthSignal} */
  reasonCode?: string;
  /** The figures `reason` was built from */
  params?: LocalizedParams;
  signals: HealthSignalKind[];
}

/**
 * What a chat's live execution is doing right now changed: a tool call started or was answered, a
 * text or thinking block began streaming, or a permission prompt blocked it. Sent at most once per
 * chat per second, and carrying the whole {@link ChatActivity}, so a list patches the line it shows
 * instead of reading every chat again. `activity` is null when the chat stopped doing anything
 * nameable: its turn ended, or its process is gone.
 */
export interface ChatActivityEvent extends ClaudioEventBase, RunEventRef {
  type: 'chat.activity';
  /** Set for a worker of an orchestration, so its board patches the task too */
  taskId: string | null;
  activity: ChatActivity | null;
}

/** Files under the CLI's projects directory changed: a session was created, grew or ended. */
export interface SessionsChangedEvent extends ClaudioEventBase {
  type: 'sessions.changed';
}

/**
 * An agent provider, by the id its manifest declares (`claude-code`). A string and not
 * a closed union, so adding a provider is adding a folder in core and never a change here.
 */
export type ProviderId = string;

/** How Claudio talks to a provider's CLI: each one needs its own driver to read events and send input. */
export type ProviderTransport = 'stream-json';

/**
 * What a provider's driver can do. Declared by its manifest and confirmed by the handshake for the
 * installed version, so a feature asks for a capability and the UI hides or explains what is
 * missing instead of failing.
 */
export type ProviderCapability =
  | 'interactivePermissions'
  | 'structuredOutput'
  | 'resume'
  | 'fork'
  | 'interrupt'
  | 'setModel'
  | 'subagents'
  | 'mcp'
  | 'worktreeFlag'
  | 'settingsFlag'
  | 'hookEvents'
  | 'budgetLimit'
  | 'effort'
  | 'costReport'
  | 'rateLimitWindows'
  | 'transcriptFiles'
  | 'workflowTool';

/**
 * Where a provider stands on this host. Detection returns one of these, never a raw error, so the
 * UI can offer the one remedy that fits:
 * - `ready`: installed, compatible version, signed in, handshake passed.
 * - `degraded`: works, with a warning (version outside the tested range, a limit near).
 * - `signed-out`: installed and compatible, no credentials.
 * - `incompatible`: installed, but too old or too new for the driver.
 * - `used-before`: its config home exists but the binary was not found.
 * - `not-installed`: no trace of it.
 * - `unknown`: the check could not run (timeout, permissions).
 */
export type ProviderReadinessState =
  | 'ready'
  | 'degraded'
  | 'signed-out'
  | 'incompatible'
  | 'used-before'
  | 'not-installed'
  | 'unknown';

/**
 * Why a provider is not `ready`, in one taxonomy for every provider. The UI words each code itself,
 * so a state never shows the text of an exception.
 */
export type ProviderReasonCode =
  | 'missing-credentials'
  | 'stale-token'
  | 'version-below-range'
  | 'version-above-range'
  | 'version-unreadable'
  | 'probe-timeout'
  | 'spawn-denied'
  | 'spawn-failed'
  | 'binary-not-found'
  | 'config-home-only'
  | 'missing-required-command'
  | 'unsupported-platform'
  | 'handshake-failed'
  | 'capability-missing'
  | 'no-probe'
  | 'auth-required'
  | 'schema-untested'
  | 'busy'
  | 'disabled'
  /** The provider's usage limit is exhausted and has not reset yet */
  | 'limit-reached'
  /** The provider's binding window is above 60 % */
  | 'limit-near';

/** The code hosts Claudio reaches through their own CLI. Closed: adding one is a code change. */
export type CodeHostId = 'github' | 'gitlab';

/** `degraded`: installed and signed in, but on a release the facts were not recorded on. */
export type CodeHostState = 'ready' | 'degraded' | 'signed-out' | 'incompatible' | 'not-installed' | 'unknown';

export type CodeHostReason = 'version-untested' | 'below-minimum' | 'no-hosts' | 'probe-failed' | 'timeout';

/** One host name a CLI knows, and who is signed in to it. */
export interface CodeHostHostEntry {
  hostname: string;
  /** The CLI's own default host (`github.com`, `gitlab.com`) */
  default: boolean;
  /** Null while the host has not been probed */
  signedIn: boolean | null;
  user: string | null;
}

/** One code host's CLI as detected on this machine, served from the detector's cache. */
export interface CodeHostStatus {
  id: CodeHostId;
  label: string;
  cli: string;
  /** The binary that was resolved: the override, or the first match on the PATH or an install directory */
  binaryPath: string | null;
  version: string | null;
  /** The oldest release Claudio works with */
  minimum: string;
  /** The releases the CLI facts were recorded on */
  recorded: string[];
  state: CodeHostState;
  /** Why the state is not `ready`; null when it is */
  reason: CodeHostReason | null;
  hosts: CodeHostHostEntry[];
  /** ISO timestamp of the detection this status came from */
  checkedAt: string;
}

/** What a person chose for one code host. */
export interface CodeHostSettingsEntry {
  enabled: boolean;
  /** Absolute path of the binary to use instead of searching for one; null searches */
  binaryPath: string | null;
}

/** `hosts.json` in the data directory. A disabled host's projects read `unsupported-host`. */
export interface CodeHostsSettings {
  hosts: Record<CodeHostId, CodeHostSettingsEntry>;
}

/** A project's remote as Claudio parsed it: never the URL, which can carry a user and a secret. */
export interface ProjectCodeHostRemote {
  hostname: string;
  path: string;
  protocol: 'https' | 'ssh' | 'git';
}

/** `GET /projects/:id/code-host`: the readiness and the parsed remote. */
export interface ProjectCodeHost {
  readiness: PullRequestReadiness;
  remote: ProjectCodeHostRemote | null;
}

/**
 * Why a call to a code host did not do what was asked: one taxonomy for every phase. The web words
 * each code; the host's first line travels beside it as the detail.
 */
export type HostReason =
  | 'cli-missing'
  | 'cli-incompatible'
  | 'cli-signed-out'
  | 'unsupported-host'
  | 'no-default-branch'
  | 'timeout'
  | 'output-too-large'
  | 'unexpected-output'
  | 'auth-failed'
  | 'forbidden'
  | 'not-found'
  | 'rate-limited'
  | 'slowed-down'
  | 'server-error'
  | 'unreachable'
  | 'busy'
  | 'write-unconfirmed'
  | 'already-open'
  | 'create-failed'
  | 'nothing-to-propose'
  | 'log-unavailable'
  | 'rerun-refused'
  | 'check-not-rerunnable'
  | 'nothing-to-fix'
  | 'fix-in-progress'
  | 'fix-attempts-spent'
  | 'own-change-request'
  | 'pending-review-exists'
  | 'line-not-in-diff'
  | 'not-resolvable'
  | 'review-partly-posted'
  | 'head-moved'
  | 'method-not-allowed'
  | 'merge-failed'
  | 'auto-merge-not-allowed'
  | 'auto-merge-not-needed'
  | 'waiting-for-pipeline'
  | 'tracker-signed-out'
  | 'tracker-disabled'
  | 'transition-unknown'
  | 'issue-is-pull-request'
  | 'issue-scope-unknown'
  | 'closing-unchecked'
  | 'issue-closed-unlinked'
  | 'hook-no-permission'
  | 'hook-unreachable'
  | 'not-recorded';

/**
 * A code host's detected status changed: its CLI was installed, signed in, updated or removed, or
 * the settings turned it on or off. Sent only when a status actually differs.
 */
export interface HostsChangedEvent extends ClaudioEventBase {
  type: 'hosts.changed';
  hosts: CodeHostStatus[];
}

// ---------- Issue trackers (code hosts, phase 5) ----------

/** The issue trackers Claudio knows. Closed: adding one is a code change. */
export type TrackerId = 'github-issues' | 'gitlab-issues' | 'youtrack';

/** Readiness of a tracker; `unknown` is a tracker nobody recorded the CLI of, or one not probed yet. */
export type TrackerState = 'ready' | 'signed-out' | 'incompatible' | 'not-installed' | 'unknown';

/**
 * Why a tracker is not `ready`: the code hosts' reasons, `not-recorded` for a CLI with no recording,
 * and for a tracker that keeps its own credentials (YouTrack): `no-credentials` (no address or token
 * saved), `token-rejected` (the instance refused the token) and `host-unreachable` (no answer from
 * the address).
 */
export type TrackerReason = CodeHostReason | 'not-recorded' | 'no-credentials' | 'token-rejected' | 'host-unreachable';

/** One tracker as detected on this machine, served from the detector's cache. */
export interface TrackerStatus {
  id: TrackerId;
  label: string;
  cli: string;
  /** The code host a tracker reuses the CLI and the sign-in of; null for `youtrack`, which has a CLI of its own */
  host: CodeHostId | null;
  binaryPath: string | null;
  version: string | null;
  /** The oldest release Claudio works with; null while the CLI is not recorded */
  minimum: string | null;
  /** The releases the CLI facts were recorded on; empty while not recorded */
  recorded: string[];
  state: TrackerState;
  /** Why the state is not `ready`; null when it is */
  reason: TrackerReason | null;
  /** The account the tracker's own credentials sign in as (YouTrack); absent for the host trackers */
  user?: string | null;
  /** ISO timestamp of the detection this status came from */
  checkedAt: string;
}

/** `GET /trackers/youtrack/credentials`: what is saved, never the token itself. */
export interface YoutrackCredentialsStatus {
  /** The instance's address, as `youtrack-app` is given it; null when nothing is saved */
  host: string | null;
  tokenSet: boolean;
  /** Whether the token is sealed with the desktop app's key; false on a server, where the file is plain 0600 */
  encrypted: boolean;
}

/** `PUT /trackers/youtrack/credentials`: the token may be left out to keep the saved one. */
export interface PutYoutrackCredentialsRequest {
  host: string;
  token?: string;
}

/** What a person chose for one tracker. */
export interface TrackerSettingsEntry {
  enabled: boolean;
  /** Absolute path of the binary to use instead of searching for one; null searches */
  binaryPath: string | null;
}

/**
 * How many tracker calls other members of a shared project may make this device spend on its own
 * tracker account, in an hour (docs/mesh-trackers.md): per member and per item. Null is no limit, the
 * default (the owner's rule: no usage limit is on unless the person turns it on; 60 and 6 suggested).
 * Off, only the tracker's own rate limits stop a flood, and the account they answer for is this one.
 */
export interface TrackerMeshCalls {
  memberPerHour: number | null;
  itemPerHour: number | null;
}

/** `trackers.json` in the data directory. */
export interface TrackersSettings {
  trackers: Record<TrackerId, TrackerSettingsEntry>;
  /** Absent reads as both limits off */
  meshCalls?: TrackerMeshCalls;
}

/** The columns a project can map to a tracker status; GitHub and GitLab only act on `done` (close, reason completed). */
export type TrackerMappedStatus = Extract<WorkItemStatus, 'in_progress' | 'in_review' | 'done'>;

/** A project's tracker, in its settings document (`ProjectSettings.tracker`). */
export interface ProjectTrackerSettings {
  id: TrackerId;
  /** The repository for GitHub and GitLab, a YouTrack project short name */
  scope: string;
  /** The tracker's own query the import starts from; empty reads as the open issues of the scope */
  query: string;
  /** Which tracker status each mapped column moves an issue to; a missing column is not synced */
  statusMap: Partial<Record<TrackerMappedStatus, string>>;
}

/** What `issue.triage` says about an issue: whether an agent can start on it as written. */
export type IssueTriageMark = 'ready' | 'needs-refining' | 'not-for-agents';

/** Where the last write to the tracker for an issue stands: `none` is nothing synced yet. */
export type IssueSyncState = 'none' | 'synced' | 'failed';

/** An issue linked to a work item (a `work_item_issues` row). */
export interface IssueRef {
  tracker: TrackerId;
  /** What the person reads: `12` on GitHub and GitLab, `PROJ-12` on YouTrack */
  key: string;
  /**
   * The tracker scope (the repository, for GitHub and GitLab) the issue was imported from. Every
   * call and every closing word about this issue uses it, whatever the project's scope is now; null
   * when it was never recorded, and Claudio then writes nothing to the issue.
   */
  scope: string | null;
  /** The tracker's own id, when it differs from the key */
  externalId: string | null;
  title: string;
  /** The state the tracker last reported, in the tracker's words */
  state: string;
  url: string | null;
  importedAt: string;
  syncedAt: string | null;
  syncState: IssueSyncState;
  /** Why the last sync failed; null unless `syncState` is `failed` */
  syncReason: HostReason | null;
}

/** One issue as a tracker lists it, before it is imported. The body is untrusted text. */
export interface TrackerIssue {
  tracker: TrackerId;
  key: string;
  externalId: string | null;
  title: string;
  body: string;
  state: string;
  labels: string[];
  /** The work item type the labels or the issue type map to, when they do */
  type: WorkItemType | null;
  url: string | null;
  updatedAt: string | null;
  /** The work item it was already imported as in this project; null when not imported */
  importedItemId: string | null;
  /** `issue.triage`'s mark; null when the point is off or has not answered */
  triage: IssueTriageMark | null;
}

/** `GET /projects/:id/tracker/issues`: one page of the tracker's own query. */
export interface TrackerIssuesPage {
  issues: TrackerIssue[];
  page: number;
  hasMore: boolean;
}

/** `POST /projects/:id/tracker/import` */
export interface TrackerImportRequest {
  keys: string[];
}

/** `POST /work-items/:itemId/issues`: links an issue of the project's tracker to an item, by its key. */
export interface LinkWorkItemIssueRequest {
  key: string;
}

export interface TrackerImportedIssue {
  key: string;
  itemId: string;
  itemKey: string;
}

export interface TrackerImportSkipped {
  key: string;
  reason: 'already-imported' | HostReason;
}

export interface TrackerImportResult {
  imported: TrackerImportedIssue[];
  skipped: TrackerImportSkipped[];
}

/** Where an orchestration's change request stands; the flow's `conflict` and `awaiting-verify` do not apply. */
export type OrchestrationPullRequestPhase = 'preparing' | 'open' | 'merged' | 'closed' | 'failed';

/** The change request opened for an orchestration's integration branch. */
export interface OrchestrationPullRequest {
  /** The row id the `/change-requests/:id/…` routes take; the server always sends it */
  id?: string;
  phase: OrchestrationPullRequestPhase;
  host: CodeHostId;
  /** How the host writes the number: `#12` or `!12`; null without a number */
  ref: string | null;
  number: number | null;
  url: string | null;
  branch: string;
  base: string;
  ci: WorkItemPullRequestCi | null;
  /** Why the last attempt failed: a step or reason code, and the first line of the host's error */
  error: { code: string; detail: string } | null;
  openedAt: string | null;
  closedAt: string | null;
  checkedAt: string | null;
  /** An orchestration has no QA stage: its fix goes `fixing`, then `awaiting-push` for the person */
  fixState?: ChangeRequestFixState | null;
  fixOrigin?: ChangeRequestFixOrigin | null;
  /** Absent or null reads as `checks` */
  fixKind?: ChangeRequestFixKind | null;
  fixAttempts?: number;
  fixHead?: string | null;
}

/** An orchestration's change request was opened, or moved to another phase or CI state. */
export interface OrchestrationPullRequestEvent extends ClaudioEventBase {
  type: 'orchestration.pull-request';
  orchestrationId: string;
  pullRequest: OrchestrationPullRequest;
}

/** The answer of `POST /orchestrations/:id/pull-request`; the first three fields are what it always had. */
export interface OrchestrationPullRequestAnswer {
  branch: string;
  url: string | null;
  detail: string;
  pullRequest: OrchestrationPullRequest | null;
}

// ---------- Change requests and their checks (code hosts, phase 2) ----------

/** Whose change request it is: a work item's or an orchestration's. */
export type ChangeRequestKind = 'work-item' | 'orchestration';

/**
 * The neutral change request of `GET /change-requests/:id`; `id` is the row id of either table
 * (UUIDs, unique across both). `ref` is how the host writes the number: `#12` or `!12`.
 */
export interface ChangeRequest {
  id: string;
  kind: ChangeRequestKind;
  /** The work item's id or the orchestration's id */
  ownerId: string;
  host: CodeHostId;
  phase: WorkItemPullRequestPhase;
  number: number | null;
  ref: string | null;
  url: string | null;
  branch: string;
  base: string;
  /** The checks' rollup as the watcher last read it */
  ci: WorkItemPullRequestCi | null;
  error: { code: string; detail: string } | null;
  openedAt: string | null;
  closedAt: string | null;
  checkedAt: string | null;
  /** When it was read and when it is read next; absent where the server has no schedule for it */
  freshness?: ChangeRequestFreshness | null;
  fixState: ChangeRequestFixState | null;
  fixOrigin: ChangeRequestFixOrigin | null;
  /** Absent or null reads as `checks` */
  fixKind?: ChangeRequestFixKind | null;
  fixAttempts: number;
  fixHead: string | null;
}

/** One check's state. `neutral` is a finished check that neither passed nor failed (a notice). */
export type CheckState = 'queued' | 'running' | 'passed' | 'failed' | 'cancelled' | 'skipped' | 'manual' | 'neutral';

/**
 * Where a check comes from: `actions` a GitHub Actions job, `app` another app's check run, `status` a
 * commit status, `job` a GitLab job, `bridge` a GitLab job that triggers a child pipeline.
 */
export type CheckSource = 'actions' | 'app' | 'status' | 'job' | 'bridge';

/** One check of a change request's head commit. */
export interface Check {
  /** The host's job or check-run id, as text so a 64-bit id never loses precision */
  id: string;
  name: string;
  /** The workflow (GitHub) or stage (GitLab); null when the host names none */
  group: string | null;
  state: CheckState;
  /** A failed job that the pipeline lets fail: shown as a warning, never as a failure */
  allowedToFail: boolean;
  /** A rule of the base branch needs it to pass before a merge */
  required: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  /** Its page on the host */
  url: string | null;
  /** Claudio can ask the host to run it again: false for a commit status, another app's check or a bridge */
  rerunnable: boolean;
  /** A log can be read: false for a bridge, a commit status and another app's check */
  hasLog: boolean;
  source: CheckSource;
}

/** The checks of a change request's head commit, cached by head for 30 s. */
export interface ChangeRequestChecks {
  headSha: string | null;
  rollup: WorkItemPullRequestCi;
  checks: Check[];
  /** The list reached its ceiling (1 000): the first ones are shown */
  truncated: boolean;
  checkedAt: string;
  /** While the host's rate limit is used up: when Claudio may read again; the list is the last one it had */
  limitedUntil?: string | null;
}

/** What a check says about a file, or about the run when `path` is null. */
export interface CheckAnnotation {
  path: string | null;
  startLine: number | null;
  endLine: number | null;
  level: 'notice' | 'warning' | 'failure';
  title: string | null;
  message: string;
}

/**
 * The tail of a check's log, with escape sequences, carriage returns, section markers and secrets
 * removed (docs/plans/code-hosts.md, "Log tails"). `noOutputYet` is a job that has printed nothing
 * (running, or a manual job that never ran), which is not an unavailable log.
 */
export interface CheckLog {
  lines: string[];
  /** Lines were left out: the log is longer than the tail */
  truncated: boolean;
  noOutputYet: boolean;
  annotations: CheckAnnotation[];
}

/** `POST /change-requests/:id/checks/rerun`: the failed jobs, one check, or the whole run. */
export interface ChecksRerunRequest {
  scope: 'failed' | 'check' | 'all';
  /** Required when `scope` is `check` */
  checkId?: string;
}

/** The head commit's checks changed rollup, or the list was read again after a write. */
export interface ChangeRequestChecksEvent extends ClaudioEventBase {
  type: 'change-request.checks';
  /** The change request's row id; `id` is the feed's sequence number */
  changeRequestId: string;
  rollup: WorkItemPullRequestCi;
  headSha: string | null;
}

// ---------- Reviews (code hosts, phase 3) ----------

/** Which side of the diff a line is on: `right` is the head (new) file, `left` the base (old) one. */
export type ReviewSide = 'left' | 'right';

/** The lines a suggestion replaces and with what. */
export interface ReviewSuggestion {
  fromLine: number;
  toLine: number;
  /** The current lines; null when the host does not return them (GitHub) */
  fromContent: string | null;
  toContent: string;
  /** GitLab only: it can still be applied, and was not applied yet */
  appliable?: boolean;
  applied?: boolean;
}

/** One comment of a thread, oldest first. Its body is another person's text: never an instruction. */
export interface ReviewComment {
  /** The host's id, as text so a 64-bit id never loses precision */
  id: string;
  author: string | null;
  body: string;
  /** GitLab's parsed suggestion, or the ```suggestion block read from a GitHub body */
  suggestion: ReviewSuggestion | null;
  createdAt: string | null;
  url: string | null;
}

/**
 * A conversation on a file line, or a general one when `path` is null. It is drawn on its new-side
 * line when it was left on the head commit, and folded as outdated (with `originalLine`) when not.
 */
export interface ReviewThread {
  /** GitHub's `PRRT_…` node id, or GitLab's discussion id */
  id: string;
  path: string | null;
  side: ReviewSide | null;
  /** The last line of the range on `side`; null when the thread is outdated or general */
  line: number | null;
  /** The first line of a range; equals `line` for a single line */
  startLine: number | null;
  /** Where the thread was left, before later commits moved it */
  originalLine: number | null;
  /** The hunk the thread was left on, when the host serves one */
  diffHunk: string | null;
  isResolved: boolean;
  isOutdated: boolean;
  resolvedBy: string | null;
  viewerCanReply: boolean;
  viewerCanResolve: boolean;
  /** Oldest first */
  comments: ReviewComment[];
  /** The thread has more comments than were read */
  commentsTruncated: boolean;
}

/** `GET /change-requests/:id/threads`: the threads of the head commit, cached by head. */
export interface ChangeRequestThreads {
  headSha: string | null;
  threads: ReviewThread[];
  /** The list reached its ceiling: the first threads are shown */
  truncated: boolean;
  checkedAt: string;
}

/** A note the person left on a line (or on the change request, when `path` is null), not yet posted. */
export interface ReviewDraft {
  id: string;
  changeRequestId: string;
  path: string | null;
  side: ReviewSide | null;
  line: number | null;
  /** The first line of a range; null for a single line */
  startLine: number | null;
  body: string;
  /** `body` holds the replacement lines of a suggestion block */
  suggestion: boolean;
  createdAt: string;
  updatedAt: string;
}

/** `POST` and `PUT /change-requests/:id/review-drafts`. */
export interface ReviewDraftInput {
  path?: string | null;
  side?: ReviewSide | null;
  line?: number | null;
  startLine?: number | null;
  body: string;
  suggestion?: boolean;
}

/** A comment (both hosts) or an approval (GitLab only); request changes is read, never offered. */
export type ReviewEvent = 'comment' | 'approve' | 'request-changes';

/** `POST /change-requests/:id/reviews`: posts the drafts as one review. */
export interface ReviewSubmitRequest {
  event: ReviewEvent;
  /** The review's own text; may be empty when there are drafts */
  body: string;
  /**
   * The head commit the person looked at. The review is posted on it and an approval is given on
   * it; a head that moved is refused with `head-moved` and nothing is posted. Without it the head
   * the host answers at that moment is taken.
   */
  headSha?: string;
}

/**
 * `posting`: the write is under way; `posted`: confirmed; `partly`: a GitLab note failed after
 * others were saved as drafts; `failed`: nothing reached the host.
 */
export type ReviewPostState = 'posting' | 'posted' | 'partly' | 'failed';

/** One attempt to post a review. Its body carries `marker`, which a recovery looks for after a timeout. */
export interface ReviewPost {
  id: string;
  changeRequestId: string;
  marker: string;
  event: ReviewEvent;
  state: ReviewPostState;
  /** The host's review id (GitHub); null on GitLab, which has no review object */
  remoteId: string | null;
  /**
   * Why it is not `posted`: a reason code and the host's first line; `saved` of `total` for `partly`,
   * with the ids of the draft notes Claudio saved (GitLab), the only ones a discard deletes
   */
  detail: { code: HostReason; detail: string; saved?: number; total?: number; draftIds?: string[] } | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * `GET /change-requests/:id/review-posts`: the attempts to post a review, newest first, so a post
 * that stopped partway is known after a reload.
 */
export interface ChangeRequestReviewPosts {
  posts: ReviewPost[];
  /**
   * For each `partly` post, how many of the draft notes Claudio saved are still waiting on the host
   * (GitLab); empty when no post is partly posted, null when the host could not be read
   */
  savedOnHost: Record<string, number> | null;
}

export type ReviewerState = 'requested' | 'approved' | 'changes-requested' | 'commented';

export interface ChangeRequestReviewer {
  login: string;
  state: ReviewerState;
}

/** Where the review stands, re-read after every write. */
export interface ChangeRequestReviewers {
  /** The host's decision in Claudio's words; null when no rule asks for one */
  decision: 'approved' | 'changes-requested' | 'review-required' | null;
  reviewers: ChangeRequestReviewer[];
  unresolvedThreads: number;
}

/** `POST /change-requests/:id/reviewers`. Claudio adds and removes; it never replaces the list. */
export interface ReviewersRequest {
  add: string[];
  remove?: string[];
}

/**
 * Whether the viewer approved. `canApprove` is Claudio's rule, never the host's `user_can_approve`
 * (false for an author whose approval succeeds, recorded); it is false on GitHub, where Claudio
 * does not approve.
 */
export interface ApprovalState {
  approved: boolean;
  approvalsRequired: number | null;
  approvalsLeft: number | null;
  viewerHasApproved: boolean;
  canApprove: boolean;
  /** Revoke exists on GitLab only */
  canRevoke: boolean;
  approvedBy: string[];
  /** The head an approval is given on; a head that moved answers `head-moved` */
  headSha: string | null;
}

/** `POST /change-requests/:id/approval`: the head the person looked at. */
export interface ApprovalRequest {
  sha: string;
}

/** `POST /change-requests/:id/threads/:threadId/reply`. */
export interface ReviewReplyRequest {
  body: string;
}

/** `POST /change-requests/:id/address`: the threads handed to an agent. */
export interface AddressReviewRequest {
  threadIds: string[];
}

/** The threads or the review decision of a change request changed. */
export interface ChangeRequestReviewEvent extends ClaudioEventBase {
  type: 'change-request.review';
  /** The change request's row id; `id` is the feed's sequence number */
  changeRequestId: string;
  unresolvedThreads: number;
  decision: ChangeRequestReviewers['decision'];
}

// ---------- Merging (code hosts, phase 4) ----------

/** Claudio turned a change request's auto-merge off before a push of its own: the person arms it again afterwards. */
export interface ChangeRequestAutoMergeOffEvent extends ClaudioEventBase {
  type: 'change-request.auto-merge-off';
  /** The change request's row id; `id` is the feed's sequence number */
  changeRequestId: string;
  why: AutoMergeOffWhy;
}

/** How a change request is merged. The host's own words differ (`rebase_merge`, `ff`); this is Claudio's. */
export type MergeMethod = 'squash' | 'merge' | 'rebase';

/**
 * Why a merge is not offered, in the order docs/plans/code-hosts.md lists them: the first that
 * applies is the state's `blocker`, the rest are `others`. A value the host sends that no row knows
 * is `blocked-by-policy`.
 */
export type MergeBlockerCode =
  | 'not-open'
  | 'computing'
  | 'draft'
  | 'conflicts'
  | 'nothing-to-merge'
  | 'behind'
  | 'checks-running'
  | 'checks-failing'
  | 'checks-missing'
  | 'external-checks'
  | 'review-required'
  | 'changes-requested'
  | 'threads-unresolved'
  | 'tracker-key-missing'
  | 'title-rejected'
  | 'blocked-by-dependency'
  | 'not-yet'
  | 'locked-files'
  | 'merge-queue'
  | 'blocked-by-policy';

/**
 * The one thing the person can do about a blocker. Each is a Claudio action or a link, never a
 * command to copy: `update-from-base` is Claudio's own merge of the base into the branch,
 * `rebase-on-host` a host-side rebase (GitLab `ff` projects only).
 */
export type MergeBlockerAction =
  | 'mark-ready'
  | 'update-from-base'
  | 'rebase-on-host'
  | 'close'
  | 'auto-merge'
  | 'fix-checks'
  | 'rerun-checks'
  | 'request-reviewers'
  | 'address-review'
  | 'show-threads'
  | 'edit-title'
  | 'open-on-host'
  | 'refresh';

export interface MergeBlocker {
  code: MergeBlockerCode;
  /** The host's own words, or the name that makes the sentence exact (a check's name); null when there are none */
  detail: string | null;
  action: MergeBlockerAction | null;
}

/** Whether an auto-merge may be armed, and whether one is. */
export interface AutoMergeState {
  /**
   * Claudio may arm one now: the repository allows it (GitHub `allow_auto_merge`; GitLab always)
   * and something is left to wait for. When false, `reason` says why.
   */
  available: boolean;
  reason: Extract<HostReason, 'auto-merge-not-allowed' | 'auto-merge-not-needed' | 'waiting-for-pipeline'> | null;
  armed: boolean;
  /** The method it will merge with; null when it is not armed or the host does not say */
  method: MergeMethod | null;
  /** Who armed it and when, as the host says; null when it is not armed or the host does not say */
  armedBy: string | null;
  armedAt: string | null;
}

/** Why Claudio turned auto-merge off: before it pushed to the branch (a fix, an address, the first push), or to update it from its base */
export type AutoMergeOffWhy = 'push' | 'update';

/** The fact that Claudio turned auto-merge off, until the person arms it again */
export interface AutoMergeOff {
  /** Who: `claudio` for its own push, the person who clicked for Update from base */
  by: string;
  at: string;
  why: AutoMergeOffWhy;
  /** The push is still going on: arming is refused (`busy`) until it ends */
  pushing: boolean;
}

/** `GET /change-requests/:id/merge`: what the person may do about merging, read from the host. */
export interface MergeState {
  changeRequestId: string;
  host: CodeHostId;
  /** The head commit (full id) this state was read at; a merge carries it back as `expectedHead` */
  headSha: string | null;
  /** What the repository's settings and rules allow, in the order Claudio offers them; empty when none is allowed */
  methods: MergeMethod[];
  /** The method to preselect: the first of `methods`; null when there is none */
  defaultMethod: MergeMethod | null;
  /** The branch box's default: `delete_branch_on_merge` / `remove_source_branch_after_merge` */
  deleteBranchDefault: boolean;
  /** Merge now is possible: no blocker, and on GitLab the pipeline guard allows it */
  canMerge: boolean;
  /** The first blocker, or null */
  blocker: MergeBlocker | null;
  /** The blockers after the first, in order */
  others: MergeBlocker[];
  /** `UNSTABLE` on GitHub: a check that is not required failed; Merge stays on */
  warning: 'optional-checks-failing' | null;
  autoMerge: AutoMergeState;
  /** Claudio turned auto-merge off for a push; null once the person arms it again (or turns it off themselves) */
  autoMergeOff: AutoMergeOff | null;
  /** GitLab: the head's pipeline has not appeared yet; Claudio re-reads every 10 s */
  waitingForPipeline: boolean;
  /** GitLab `ff` project: Rebase on GitLab is an option for `behind` */
  canRebaseOnHost: boolean;
  /** Rebase on GitLab would apply but is not offered: it would drop what is only in the checkout (uncommitted changes, or commits never pushed) */
  rebaseOnHostWhy: 'uncommitted-changes' | 'unpushed-commits' | null;
  readAt: string;
  /** While the host's rate limit is used up: when Claudio may read again; the state is the last one it had */
  limitedUntil?: string | null;
}

/** `POST /change-requests/:id/merge`. The merge is the person's click: a chat token gets 403. */
export interface MergeRequestBody {
  method: MergeMethod;
  /** The full id of the head the person looked at; a head that moved is `head-moved` and nothing is merged */
  expectedHead: string;
  deleteBranch: boolean;
  /** The commit's subject and body, for `squash` and `merge`; the host's own when absent */
  subject?: string;
  body?: string;
}

/** `POST /change-requests/:id/auto-merge`. */
export interface AutoMergeRequestBody {
  method: MergeMethod;
  expectedHead: string;
}

/** What `POST /change-requests/:id/merge` answers once the host merged. */
export interface MergeResult {
  state: MergeState;
  merged: true;
  /** Whether the source branch is gone from the host; null when nobody asked or the host did not say */
  branchDeleted: boolean | null;
}

/** What `POST /change-requests/:id/update-branch` answers when the branch was updated. */
export interface UpdateBranchResult {
  state: MergeState;
  /** Empty: a conflicting update is a 409 that names the paths */
  conflicts: string[];
  /** Claudio's own merge of the base into the branch, or a host-side rebase */
  via: 'merge' | 'rebase';
}

/** `POST /change-requests/:id/ready`: mark ready for review, or back to a draft. */
export interface MergeReadyRequest {
  ready: boolean;
}

export type ChangeRequestMergeAction = 'merge' | 'arm' | 'disarm';

/** What became of one merge click or arming. `requested` is written before the host is called. */
export type ChangeRequestMergeOutcome = 'requested' | 'merged' | 'armed' | 'disarmed' | 'failed';

/**
 * One row of the audit of merge clicks and armings (`change_request_merges`): who asked, with which
 * method and head, and what the host answered.
 */
export interface ChangeRequestMerge {
  id: string;
  changeRequestId: string;
  action: ChangeRequestMergeAction;
  /** Null for a disarm */
  method: MergeMethod | null;
  expectedHead: string | null;
  deleteBranch: boolean;
  requestedAt: string;
  /** The person who clicked; `claudio` for the disarm Claudio does before it pushes */
  requestedBy: string;
  outcome: ChangeRequestMergeOutcome;
  /** Why it failed: a reason code, and the host's first line */
  reason: HostReason | null;
  detail: string | null;
}

/** One provider's detected state on this host, as served from the detector's cache. */
export interface ProviderStatus {
  id: ProviderId;
  label: string;
  state: ProviderReadinessState;
  /** Why the state is not `ready`; null when it is */
  reason: ProviderReasonCode | null;
  /** The installed version as the CLI reports it; null when there is no binary or it was unreadable */
  version: string | null;
  /** The version range the driver is tested against (semver range), shown next to an incompatible version */
  compatibleRange: string;
  /** The binary that was resolved: the override, or the first match on the PATH or an install directory */
  binaryPath: string | null;
  /** The directory the provider keeps its state in, when it exists on this host */
  configHome: string | null;
  /** The signed-in account's label, when the provider can tell one */
  account: string | null;
  /** The capabilities the handshake confirmed for the installed version (the declared ones until then) */
  capabilities: ProviderCapability[];
  /** The permission modes the provider offers, in the order to list them; absent on a provider that has none */
  permissionModes?: PermissionMode[];
  /** What the first event of a real session confirmed for the installed version; null until one has */
  confirmed?: {
    at: string;
    version: string;
    capabilities: ProviderCapability[];
    /** Declared capabilities the session contradicted, which make a ready provider `degraded` (`capability-missing`); absent on an old server */
    missing?: ProviderCapability[];
  } | null;
  /** The provider's usage limit as last read; null when nothing was read yet, absent on an old server */
  limit?: ProviderLimit | null;
  /** ISO timestamp of the detection this status came from */
  checkedAt: string;
}

/** What a person chose for one provider. */
export interface ProviderSettingsEntry {
  enabled: boolean;
  /** Absolute path of the binary to use instead of searching for one; null searches */
  binaryPath: string | null;
}

/**
 * `providers.json` in the data directory: which providers are on, in what order they are offered,
 * which one new work starts with, and where a binary lives when the search cannot find it.
 */
export interface ProvidersSettings {
  providers: Record<ProviderId, ProviderSettingsEntry>;
  /** Provider ids in the order the UI lists them */
  order: ProviderId[];
  /** The provider a new chat starts with; null takes the first ready one in `order` */
  defaultProvider: ProviderId | null;
  /** What happens at a usage limit; absent on a file written before it, read as the defaults */
  rotation?: RotationSettings;
}

/** What work does at a usage limit: it waits for the reset (a switch of account is a later stage). */
export type LimitAction = 'wait';

export interface RotationSettings {
  onLimit: {
    action: LimitAction;
    allowed: LimitAction[];
    /** How long a wait with no known reset lasts before the run fails, 1..48 */
    maxWaitHours: number;
  };
}

/** `unknown`: nothing was read, or the reset has passed since; never `ok` without a new reading. */
export type ProviderLimitState = 'ok' | 'near' | 'exhausted' | 'unknown';

/** The overage side of a limit reading: whether the account is spending past its window, and until when. */
export interface ProviderLimitOverage {
  status?: string;
  /** The run is being served from overage now */
  using: boolean;
  /** ISO time the overage resets; null when unknown */
  resetsAt: string | null;
  /** Why overage is not available, as the provider words it */
  disabledReason?: string;
}

/** One provider's usage limit, folded from what its driver reports. */
export interface ProviderLimit {
  provider: ProviderId;
  state: ProviderLimitState;
  /** The window that binds (`5h`, `7d`, `primary`), when the provider names windows */
  window: string | null;
  /** Use of that window, 0..1; null when the provider reports none */
  utilization: number | null;
  /** ISO time the binding window resets; null when unknown */
  resetsAt: string | null;
  windows: Record<string, RateLimitWindow>;
  /** Extra usage past the plan's window, when the reading says anything about it */
  overage?: ProviderLimitOverage;
  /** When the reading was taken: the UI says how old it is */
  observedAt: string;
  /** `stream`: a live run reported it; `probe`: a read that spends nothing; `failure`: a turn died on it */
  source: 'stream' | 'probe' | 'failure';
}

export type ProviderMoveState = 'waiting' | 'resuming' | 'moved' | 'resumed' | 'failed' | 'cancelled';

/** Who chose a move: the person, the settings, or a decision point. */
export type ProviderMoveDecider = 'person' | 'setting' | 'decision';

export type ProviderMoveSubjectKind = 'chat' | 'flow_run' | 'task' | 'assistant_run';

/**
 * A row of `provider_moves`: a move to another provider, or a wait for a reset. History and the
 * wait queue in one.
 */
export interface ProviderMove {
  id: string;
  at: string;
  subjectKind: ProviderMoveSubjectKind;
  subjectId: string;
  projectId: string | null;
  fromChat: string;
  /** The new chat; null for a wait */
  toChat: string | null;
  fromProvider: ProviderId;
  toProvider: ProviderId | null;
  fromModel: string | null;
  toModel: string | null;
  action: LimitAction;
  state: ProviderMoveState;
  decidedBy: ProviderMoveDecider;
  /** The decision point's answer, when `decidedBy` is `decision` */
  decisionId: string | null;
  /** ISO time the wait ends; null when unknown or not a wait */
  resetsAt: string | null;
  reason: string | null;
  /** Set when the project's rule, not the lack of room on every account, is why the work waits */
  rule?: NoRoomRule | null;
  updatedAt: string;
  /**
   * ISO time an open wait looks again: its reset, the next `get_usage` probe of a reset nobody gave,
   * or the next poll. Null on a closed move, and on a wait no look has scheduled yet (due now)
   */
  nextLookAt?: string | null;
  /** How many times the wait asked `get_usage` for its accounts, with no turn, because nothing said when they reset */
  probeCount?: number;
}

/**
 * Why `POST /limits/waits/:id/run-now` was refused (409): the wait is over (`wait-over`), its chat
 * runs in another Claudio process on the same data directory (`not-owned`), or every account's
 * reading says it is out (`no-room`).
 */
export type LimitWaitRunNowRefusalCode = 'wait-over' | 'not-owned' | 'no-room';

/** What a person's "run it now" did: the wait, now closed `resumed`, and the account the turn went on with. */
export interface RunLimitWaitNowResponse {
  move: ProviderMove;
  /** Null when the chat runs on no account of Claudio's */
  account: string | null;
}

/**
 * A provider's detected status changed: it was installed, signed in, updated or removed, or the
 * settings turned it on or off. Sent only when a status actually differs, so one listener keeps
 * every page in step without polling.
 */
export interface ProvidersChangedEvent extends ClaudioEventBase {
  type: 'providers.changed';
  providers: ProviderStatus[];
}

/**
 * A release check found a newer Claudio than the last one it announced. Sent once per version, and
 * never a notification: a release is not worth waking a phone for.
 */
export interface SystemReleaseEvent extends ClaudioEventBase {
  type: 'system.release';
  release: ClaudioReleaseInfo;
}

/** The in-app update of the server moved: a download's progress, ready, scheduled, restarting, failed */
export interface SystemServerUpdateEvent extends ClaudioEventBase {
  type: 'system.server-update';
  status: ServerUpdateStatus;
}

/** The desktop app's package update moved: the unit started, ran, installed, failed, or polkit refused it */
export interface DesktopUpdateChangedEvent extends ClaudioEventBase {
  type: 'desktop-update.changed';
  status: DesktopUpdateStatus;
}

/** `rescheduled`: nothing was edited, but `nextRunAt` was computed again (after a fire, or on boot). */
export type ScheduleChangeAction = 'created' | 'updated' | 'deleted' | 'enabled' | 'disabled' | 'rescheduled';

/** A schedule was created, edited, deleted, switched, or had its next fire recomputed: the list is stale. */
export interface ScheduleChangedEvent extends ClaudioEventBase {
  type: 'schedule.changed';
  scheduleId: string;
  scheduleName: string;
  action: ScheduleChangeAction;
  /** As the schedule reports it after the change; null when it is disabled or deleted */
  nextRunAt: string | null;
}

/** A run row was written for a schedule: it started something, failed to, or recorded a slot it did not take. */
export interface ScheduleFiredEvent extends ClaudioEventBase {
  type: 'schedule.fired';
  scheduleId: string;
  scheduleName: string;
  runId: string;
  status: ScheduleRunStatus;
  chatId: string | null;
  orchestrationId: string | null;
}

/** The supervisor answered a bad signal with a hint; the same `proposal` hangs on the chat's health. */
export interface SupervisorProposedEvent extends ClaudioEventBase, RunEventRef {
  type: 'supervisor.proposed';
  /** Set for a worker of an orchestration */
  taskId: string | null;
  taskName: string | null;
  proposal: SupervisorProposal;
}

/** What every work item event names, so a client knows which item, board and list to refetch. */
export interface WorkItemEventRef {
  projectId: string;
  itemId: string;
  key: string;
}

export interface WorkItemCreatedEvent extends ClaudioEventBase, WorkItemEventRef {
  type: 'workitem.created';
  itemType: WorkItemType;
  status: WorkItemStatus;
  /** Set when a chat created it, from one of its messages */
  source: WorkItemSource | null;
  /**
   * Who made it, when that is not this device's person: another member of a shared project (with
   * `person`) or their agent. Absent for every item made here.
   */
  actor?: WorkItemActor;
}

/** An item's fields, criteria, relations, links or comments changed; its column and place did not. */
export interface WorkItemUpdatedEvent extends ClaudioEventBase, WorkItemEventRef {
  type: 'workitem.updated';
  changes: WorkItemChange[];
  actor: WorkItemActor;
  cause: WorkItemCause | null;
}

/** An item changed column or place: a person dragged it, or it moved on its own and `cause` says why. */
export interface WorkItemMovedEvent extends ClaudioEventBase, WorkItemEventRef {
  type: 'workitem.moved';
  status: WorkItemStatus;
  /** Equal to `status` when only its place in the column changed */
  previousStatus: WorkItemStatus;
  /** The target column is over its limit after the move */
  overLimit: boolean;
  actor: WorkItemActor;
  cause: WorkItemCause | null;
}

export interface WorkItemRemovedEvent extends ClaudioEventBase, WorkItemEventRef {
  type: 'workitem.removed';
}

export type MilestoneChangeAction = 'created' | 'updated' | 'closed' | 'reopened' | 'deleted';

/**
 * A milestone was created, edited, closed, reopened or deleted. Its progress moving because an item
 * did is not announced here: that item's own event already makes it stale.
 */
export interface MilestoneChangedEvent extends ClaudioEventBase {
  type: 'milestone.changed';
  projectId: string;
  milestoneId: string;
  milestoneName: string;
  action: MilestoneChangeAction;
}

/**
 * A directory was imported as a project, or a new one created in the workspace. A directory imported
 * again after it was removed takes its old id back, and is announced as created all the same.
 */
export interface ProjectCreatedEvent extends ClaudioEventBase {
  type: 'project.created';
  projectId: string;
  projectName: string;
}

/** A project was removed from Claudio. Its directory, settings and work items are left where they are. */
export interface ProjectRemovedEvent extends ClaudioEventBase {
  type: 'project.removed';
  projectId: string;
  projectName: string;
}

/** What `project.updated` says changed; `settings` is anything else in the settings document. */
export type ProjectChange = 'name' | 'key' | 'modules' | 'settings' | 'path';

/** A project was renamed or re-pointed, its key prefix or its modules changed, or its settings document was replaced. */
export interface ProjectUpdatedEvent extends ClaudioEventBase {
  type: 'project.updated';
  projectId: string;
  projectName: string;
  changes: ProjectChange[];
  /** The modules on after the change */
  modules: ProjectModule[];
}

/**
 * `created` and `updated` are a member's metadata written through `PUT`, `template` the members a
 * template wrote, `removed` a member taken off the team (its agent file stays), and `file` an agent
 * file of a member written, deleted or found drifted: saved or deleted through the resources route
 * (`/config/resources/agents/:name?project=`), whose `agents` names the member, or rewritten by the
 * team service to follow the metadata.
 */
export type TeamChangeAction = 'created' | 'updated' | 'removed' | 'template' | 'file';

/** A project's team changed. */
export interface TeamChangedEvent extends ClaudioEventBase {
  type: 'team.changed';
  projectId: string;
  action: TeamChangeAction;
  /** The members it touched, by agent file name */
  agents: string[];
}

/** `updated`: a shared entry's approvals or status changed */
export type JournalChangeAction = 'added' | 'updated' | 'removed';

/** An entry was added to a project's journal, or removed from it. */
export interface JournalChangedEvent extends ClaudioEventBase {
  type: 'journal.changed';
  projectId: string;
  entryId: string;
  action: JournalChangeAction;
  kind: JournalEntryKind;
  itemId: string | null;
}

export type LessonChangeAction =
  | 'proposed' | 'approved' | 'rejected' | 'edited' | 'confirmed' | 'pinned'
  | 'retired' | 'restored' | 'deleted' | 'promoted' | 'demoted' | 'merged';

/** A lesson changed. `projectId` is null for a global lesson, which every project's list shows. */
export interface LessonChangedEvent extends ClaudioEventBase {
  type: 'lesson.changed';
  projectId: string | null;
  lessonId: string;
  action: LessonChangeAction;
}

/** A mining job moved on, so the Lessons tab can show it without polling. */
export interface LessonJobEvent extends ClaudioEventBase {
  type: 'lesson.job';
  projectId: string;
  jobId: string;
  status: LessonJobStatus;
  outcome: LessonJobOutcome | null;
}

export type MemoryProposalAction = 'created' | 'approved' | 'rejected';

/**
 * A memory proposal was made, approved or rejected. An approval also wrote its target: the journal
 * announces its entry on its own, the CLI's memory and `CLAUDE.md` are read again from `target`.
 */
export interface MemoryProposalEvent extends ClaudioEventBase {
  type: 'memory.proposal';
  projectId: string;
  proposalId: string;
  action: MemoryProposalAction;
  target: MemoryProposalTarget;
  /** The role that proposed it */
  role: string | null;
  itemId: string | null;
}

/** `written` and `removed` are the file; `tied` and `untied` a link between it and a work item. */
export type DocumentChangeAction = 'written' | 'removed' | 'tied' | 'untied';

/** A document of a project's documents folder changed, or was tied to or untied from an item. */
export interface DocumentChangedEvent extends ClaudioEventBase {
  type: 'document.changed';
  projectId: string;
  /** Relative to the project */
  path: string;
  action: DocumentChangeAction;
  /** The item of a `tied` or `untied`; for a file written by a flow run, the item it was written for */
  itemId: string | null;
}

export type FlowRunAction = 'queued' | 'started' | 'ended' | 'moved' | 'waiting';

/**
 * A flow run was queued, started or ended, moved to another provider's chat at a usage limit, or
 * began waiting for the limit to reset. What it did to the item (a comment, a move, the waiting
 * state) comes as that item's own `workitem.*` events.
 */
export interface FlowRunEvent extends ClaudioEventBase, WorkItemEventRef {
  type: 'flow.run';
  runId: string;
  action: FlowRunAction;
  role: string;
  agent: string;
  stage: FlowStage;
  step: FlowStep;
  /** Set once started */
  chatId: string | null;
  /** Set when ended */
  outcome: FlowRunOutcome | null;
  /** Set when it failed or was cancelled */
  cause: FlowRunCause | null;
  /** The failed run this one retries, when a person retried it */
  retryOf: string | null;
  /** `person` when a person queued it from the waiting cards; null otherwise */
  queuedBy: FlowRunQueuedBy | null;
  /** On `moved`: the provider the run goes on with; on `waiting`: the one whose limit it waits for */
  provider?: ProviderId;
  /** On `waiting`: when that limit resets, ISO; null when unknown */
  resetsAt?: string | null;
}

/**
 * `started` and `failed` as they say; `ended` a run that completed or was stopped (its `status`
 * says which); `read` a running one's {@link AssistantRun.sources}, cost or
 * {@link AssistantRunDetail.draft} changed, at most every few seconds, so "what it has read" and the
 * file "Create with AI" writes fill in without polling.
 */
export type AssistantRunAction = 'started' | 'read' | 'ended' | 'failed';

/** An assistant run started, read something, ended or failed. */
export interface AssistantRunEvent extends ClaudioEventBase {
  type: 'assistant.run';
  projectId: string;
  runId: string;
  kind: AssistantRunKind;
  action: AssistantRunAction;
  status: AssistantRunStatus;
  /** Set once its chat started; null for a run with nothing to read */
  chatId: string | null;
  /** The run whose pending proposals this one superseded when it started, which reads again */
  supersedes: string | null;
}

export type AssistantProposalAction = 'accepted' | 'discarded' | 'restored';

/**
 * A proposal was accepted, discarded or restored. What an accept wrote announces itself too where
 * it has an event (`workitem.created`, `team.changed`); a saved resource has none, so this names it.
 */
export interface AssistantProposalEvent extends ClaudioEventBase {
  type: 'assistant.proposal';
  projectId: string;
  runId: string;
  proposalId: string;
  proposalKind: AssistantProposalKind;
  action: AssistantProposalAction;
  /** For an accepted work item, the item it created */
  itemId: string | null;
  /** For an accepted team member, its agent file name */
  agent: string | null;
  /** For an accepted resource, where it was saved */
  resource: { kind: AssistantResourceKind; name: string; scope: ConfigScopeKind } | null;
}

/** A layered setting changed, from the UI or the file: the whole document as it now stands. */
export interface SettingsChangedEvent extends ClaudioEventBase {
  type: 'settings.changed';
  settings: AppSettings;
}

/** The layout of one Home as stored: `layout` is `null` when none is stored and the default applies. */
export interface StoredDashboardLayout {
  /** The project id, or `all` for All projects */
  project: string;
  layout: DashboardLayout | null;
}

/** A Home's layout was saved or reset, from any tab: every other tab redraws from it. */
export interface DashboardLayoutChangedEvent extends ClaudioEventBase {
  type: 'dashboard.layout';
  project: string;
  layout: DashboardLayout | null;
}

/**
 * The tunnel moved to another state, got a new address, or had its settings changed. Carries the
 * whole status, so a client that follows the feed never has to refetch it.
 */
export interface TunnelChangedEvent extends ClaudioEventBase {
  type: 'tunnel.changed';
  tunnel: TunnelStatus;
}

/**
 * The listener on the local network opened, closed, was refused, failed, changed its addresses or had
 * its settings changed. Carries the whole status; never a notification.
 */
export interface LanChangedEvent extends ClaudioEventBase {
  type: 'lan.changed';
  lan: LanStatus;
}

// ---------- People and devices: the mesh (docs/people.md) ----------
//
// The person and their devices, as the `claudio-mesh` daemon knows them (docs/mesh-daemon.md). The
// shapes mirror `packages/core/src/mesh/protocol.ts`, minus every key: no route or event carries one.

/** Whether the mesh runs here: `starting` also while a restart or a reconnection is under way */
export type MeshAvailability = 'stopped' | 'starting' | 'running' | 'unavailable';

/**
 * Why the mesh cannot run here: no daemon binary (`binPath` or `CLAUDIO_MESH_BIN`), a vault that would
 * keep the keys in clear (no `CLAUDIO_SECRET_KEY` or key file), a daemon that kept dying, or a socket
 * directory that is not this user's and private.
 */
export type MeshUnavailableReason = 'no-binary' | 'vault-unsealed' | 'kept-dying' | 'unsafe-socket-dir';

/**
 * Who this device is: `new` (no person yet), `locked` (its state is there, its keys not handed over),
 * `unenrolled`, `enrolling` (waiting for an enrolled device to approve it), `enrolled`, `revoked`.
 */
export type MeshIdentityState = 'new' | 'locked' | 'unenrolled' | 'enrolling' | 'enrolled' | 'revoked';

/** This device's own enrolment: `waiting` carries the code the person types on the approving device */
export type MeshEnrolProgress = { state: 'idle' } | { state: 'waiting'; code: string; target: string } | { state: 'failed'; reason: string };

export interface MeshIdentity {
  state: MeshIdentityState;
  deviceId: string | null;
  deviceName: string | null;
  /** The person's public key, hex */
  person: string | null;
  personName: string | null;
  /** This device holds the person key: it may approve new devices and sign recoveries */
  holdsPersonKey: boolean;
  /** This device holds the profile key: without it the person's profile can be neither read nor written here */
  holdsProfileKey: boolean;
  /** The addresses the daemon's endpoint is bound to */
  addrs: string[];
  relay: string | null;
  /** The payload a new device reads (as a QR code or pasted) to dial this one; null before the endpoint binds */
  qr: string | null;
  enrol: MeshEnrolProgress;
}

/** `GET /me`: whether the mesh runs and who this device is */
export interface MeshStatus {
  availability: MeshAvailability;
  /** Why the mesh cannot run, while `unavailable` */
  unavailable: { reason: MeshUnavailableReason; message: string } | null;
  /** The daemon's last answer about this device, while it runs */
  identity: MeshIdentity | null;
  /** The daemon holds this device's state but the vault has no key for it: recover or start over */
  keysMissing: boolean;
  /** Why the vault's keys were refused, when they were */
  loadError: string | null;
}

/** `POST /me`: the first device creates the person */
export interface CreatePersonRequest {
  personName: string;
  deviceName: string;
}

/** `POST /me/recovery-file`: the passphrase that seals the file; never stored or logged */
export interface ExportRecoveryFileRequest {
  passphrase: string;
}

/** `POST /me/recover`: the person's key back from a recovery file, on a device that has no person yet */
export interface RecoverPersonRequest {
  /** The recovery file's text, as `POST /me/recovery-file` handed it out */
  file: string;
  passphrase: string;
  deviceName: string;
}

export interface MeshDevice {
  /** The device's public key, hex */
  device: string;
  name: string;
  enrolledMs: number;
  holdsPersonKey: boolean;
  /** Set once the device was revoked; a revocation is final */
  revoked: { atMs: number; reason: string } | null;
  /** This device */
  self: boolean;
  online: boolean;
}

/** `GET /devices`: the person's signed device list */
export interface MeshDeviceList {
  person: string | null;
  personName: string | null;
  devices: MeshDevice[];
}

/** `PATCH /devices/:id` */
export interface RenameDeviceRequest {
  name: string;
}

/** `POST /devices/enrol/open`: how long requests are taken, in ms (5 minutes by default, 10 at most) */
export interface OpenEnrolRequest {
  ttlMs?: number;
}

/** The enrolment window is open until `expiresMs` (epoch ms) */
export interface MeshEnrolWindow {
  expiresMs: number;
}

/** A new device waiting for approval. It carries no code: the person types the one the new device shows */
export interface MeshEnrolRequest {
  device: string;
  name: string;
  /** The address the request came from, when it came directly */
  address: string | null;
  atMs: number;
  expiresMs: number;
}

/** `POST /devices/enrol/approve` */
export interface ApproveEnrolRequest {
  /** The requesting device's id, from `GET /devices/enrol/pending` */
  device: string;
  /** The six digits the person typed from the new device's screen; the third wrong one refuses the request */
  code: string;
  /** Hand the new device the person key too, so it can approve others and sign recoveries */
  withPersonKey?: boolean;
  /** A lost device this one replaces: it is revoked by the same approval */
  replaces?: string;
  /**
   * What the new device takes from the person's profile, chosen in step 2 (decision 1.8 A): its
   * first switches. A kind left out is taken, as on any new device; secrets are switched on one by
   * one on the new device
   */
  takes?: Partial<EnrolTakes>;
}

/** The profile's kinds a new device takes, one switch each (docs/mesh-profile.md, "Switches") */
export interface EnrolTakes {
  plugins: boolean;
  mcpServers: boolean;
  userFiles: boolean;
  settings: boolean;
  claudioSettings: boolean;
}

/**
 * What kind of machine a device is, as its own core detected it: `server` for the headless profile
 * or a machine with no display, `laptop` where Linux sees a battery, `desktop` otherwise;
 * `CLAUDIO_DEVICE_KIND` overrides it. It draws the device's mark
 */
export type MeshDeviceKind = 'desktop' | 'laptop' | 'server';

/** `POST /devices/enrol/deny` */
export interface DenyEnrolRequest {
  device: string;
}

/** `POST /devices/enrol/start`, on the new device: the payload read from the approving device */
export interface StartEnrolRequest {
  qr: string;
  deviceName: string;
}

/** The code the new device shows, for the person to type on the approving device */
export interface MeshEnrolStarted {
  code: string;
  deviceId: string;
  /** The device it dialled */
  target: string;
}

/** One of the person's devices as presence sees it */
export interface MeshPresence {
  device: string;
  name: string;
  online: boolean;
  sinceMs: number | null;
  lastSeenMs: number | null;
  rttMs: number | null;
  addrs: string[];
}

/** `GET /me/settings` and `PUT /me/settings`: how the daemon is run here */
export interface MeshSettings {
  /** The `claudio-mesh` executable; null falls back to `CLAUDIO_MESH_BIN` */
  binPath: string | null;
  /** `n0` (n0's public relays, the default), `off`, or a comma-separated list of relay URLs */
  relay: string | null;
  /** Bind these `ip:port` addresses instead of every interface */
  bind: string[];
}

export interface MeshSettingsView {
  settings: MeshSettings;
  /** The executable the next start runs, and where its path came from; null when there is none */
  binary: { path: string; source: 'setting' | 'env' } | null;
  /**
   * Whether the vault keeps an access token for the person's own relay. The token itself is
   * write-only: no route ever answers it
   */
  relayToken: boolean;
  /**
   * The relays the daemon runs with: `relay` when set, else the person's own relay when a token is
   * kept, else `n0`
   */
  effectiveRelay: string;
  /** The person's own relay, the default once a token is kept */
  ownRelay: string;
}

/**
 * `PUT /me/settings`: what is sent is changed, and the mesh starts again with it. `relayToken` is
 * kept in the vault (null forgets it) and never read back.
 */
export type UpdateMeshSettingsRequest = Partial<MeshSettings> & { relayToken?: string | null };

/** The mesh's availability or this device's identity changed. Carries the whole status. */
export interface MeshStatusEvent extends ClaudioEventBase {
  type: 'mesh.status';
  mesh: MeshStatus;
}

/** The device list changed (an enrolment, a rename, a revocation): read `GET /devices` again */
export interface MeshDevicesChangedEvent extends ClaudioEventBase {
  type: 'mesh.devices';
}

/** One of the person's devices came online or went offline */
export interface MeshPresenceEvent extends ClaudioEventBase {
  type: 'mesh.presence';
  device: string;
  name: string;
  online: boolean;
  /** Why it went offline (`closed`, `timeout`, …); null when it came online */
  reason: string | null;
}

/**
 * An enrolment moved: a new device asked (`requested`, on the approving device), a request was
 * settled there (`resolved`: approved, denied, expired…), or this device's own enrolment
 * `completed` or `failed`.
 */
export type MeshEnrolChange =
  | { kind: 'requested'; device: string; name: string; address: string | null; expiresMs: number }
  | { kind: 'resolved'; device: string; name: string; outcome: string }
  | { kind: 'completed'; person: string; personName: string | null; device: string; holdsPersonKey: boolean }
  | { kind: 'failed'; reason: string };

export interface MeshEnrolEvent extends ClaudioEventBase {
  type: 'mesh.enrol';
  enrol: MeshEnrolChange;
}

/**
 * What a signature with the person key would sign (docs/decisions/mesh-person-key-sealed.md):
 * `enrol` a new device, `revoke` or `rename` one, `recovery-export` the recovery file,
 * `project-create` a shared project, `project-invite` someone to one, or `project-owner` membership
 * and the project's rules.
 */
export type MeshSignatureKind = 'enrol' | 'revoke' | 'rename' | 'recovery-export' | 'project-create' | 'project-invite' | 'project-owner';

/**
 * `GET /me/signatures`: a signature with the person key waiting for the person's confirmation on
 * this device. `summary` says it in English words; `data` holds what the screen shows in the
 * person's language, by kind: `enrol` `{device, name, withPersonKey, replaces, replacesName}`,
 * `revoke` `{device, name, reason}`, `rename` `{device, from, to}`, `recovery-export` `{}`,
 * `project-create` `{name, remote}`, `project-invite` `{project, projectName, person, name, role}`,
 * `project-owner` `{project, projectName, ops}`. Unconfirmed at `expiresMs` (epoch ms), it is refused.
 */
export interface MeshSignatureRequest {
  id: string;
  /** One of `MeshSignatureKind`; a daemon of a later version may add others */
  kind: string;
  summary: string;
  data: Record<string, unknown>;
  atMs: number;
  expiresMs: number;
}

/** A signature began to wait for the person (`pending`), or was confirmed, refused or expired (`resolved`) */
export type MeshSignatureChange =
  | { kind: 'pending'; request: MeshSignatureRequest }
  | { kind: 'resolved'; id: string; signature: string; outcome: 'approved' | 'denied' | 'expired' };

export interface MeshSignatureEvent extends ClaudioEventBase {
  type: 'mesh.signature';
  signature: MeshSignatureChange;
}

// ---------- My devices: the gateway, aggregated views and updates (docs/mesh-devices.md) ----------

/**
 * Whether this device's web can drive a device whose core answers `apiVersion`: `ok`,
 * `device-too-old` (update that device), `this-too-old` (update this one), or `unknown` while the
 * device's core does not serve forwarded requests (it is off, or its core has not said).
 */
export type MyDeviceFit = 'ok' | 'device-too-old' | 'this-too-old' | 'unknown';

/** `GET /me/devices`: one of the person's devices, this one included, as presence knows it */
export interface MyDevice {
  device: string;
  name: string;
  /** This device: it is always on, and its lists are read here without forwarding */
  self: boolean;
  online: boolean;
  /** Since when it is online, and when it was last heard, epoch ms; null when never */
  sinceMs: number | null;
  lastSeenMs: number | null;
  rttMs: number | null;
  /** How it is reached now, while it is on: through a relay it is slow, and a large answer is refused (plan §7.6d) */
  via?: 'relay' | 'direct' | null;
  /** The API range its core serves forwarded requests with; null while it does not */
  apiVersion: { current: number; min: number } | null;
  /** Its core serves forwarded requests: the gateway can reach it */
  serves: boolean;
  fit: MyDeviceFit;
  /** What kind of machine it is, as it said; null while it never said (an older Claudio) */
  kind: MeshDeviceKind | null;
}

/**
 * How one device answered an aggregated view: `off` is never waited on. `revoked` is a device the
 * person revoked whose last known items this device still keeps (docs/plans/chats-across-devices.md, D3).
 */
export type MyDeviceReach = 'ok' | 'off' | 'version-mismatch' | 'error' | 'revoked';

/** One device's part of an aggregated view */
export interface MyDeviceListStatus {
  device: string;
  name: string;
  self: boolean;
  status: MyDeviceReach;
  /** On `version-mismatch`: which side to update, when known */
  update: 'device' | 'this' | null;
  /** On `error` and `version-mismatch`: the gateway's code (`forward.timeout`, `forward.not-serving`…) and its message */
  error: { code: string; message: string } | null;
  /** How long the device took to answer; null when it was not asked */
  tookMs: number | null;
  /** When it was last heard, epoch ms: "off · seen 2 h ago"; absent or null when never */
  lastSeenMs?: number | null;
}

/** A chat of one of my devices */
export interface MyDeviceChat {
  device: string;
  chat: ChatSummary;
  /** Set when the item comes from this device's rows, not from the device's live answer: it never claims to be live */
  lastKnown?: MyDeviceChatLastKnown;
}

/** `GET /me/devices/chats` */
export interface MyDevicesChats {
  devices: MyDeviceListStatus[];
  /** Newest activity first, across devices */
  items: MyDeviceChat[];
}

/** An orchestration of one of my devices */
export interface MyDeviceOrchestration {
  device: string;
  orchestration: OrchestrationSummary;
  /** Set when the item comes from this device's rows, not from the device's live answer */
  lastKnown?: MyDeviceOrchestrationLastKnown;
}

/** `GET /me/devices/orchestrations` */
export interface MyDevicesOrchestrations {
  devices: MyDeviceListStatus[];
  /** Newest first, across devices */
  items: MyDeviceOrchestration[];
}

/**
 * What waits for the person on one of my devices: a chat waiting on them and its pending
 * requests. These are the notifications a server holds; the others are made by each browser from
 * its own event stream, so they cannot be gathered.
 */
export interface MyDeviceWaiting {
  device: string;
  chat: ChatSummary;
  requests: PermissionRequest[];
}

/** `GET /me/devices/notifications` */
export interface MyDevicesNotifications {
  devices: MyDeviceListStatus[];
  /** Oldest request first, across devices */
  items: MyDeviceWaiting[];
}

/**
 * What asking one device to update did:
 * - `started`: its desktop package update or its download began;
 * - `applying`: a downloaded update restarts it once nothing is running;
 * - `in-progress`: an update was already under way there;
 * - `up-to-date`: it runs the newest release it knows;
 * - `newer`: it runs a newer Claudio than this device, and is left alone;
 * - `restart-needed`: its package is installed and waits for the app's restart, which is the person's;
 * - `off`, `version-mismatch`: not asked;
 * - `unsupported`: it cannot update itself (`code` says why);
 * - `refused`: it refused (`code` is its own, `update.needs-auth`…);
 * - `error`: it could not be asked.
 */
export type MyDeviceUpdateOutcome = 'started' | 'applying' | 'in-progress' | 'up-to-date' | 'newer' | 'restart-needed' | 'off' | 'version-mismatch' | 'unsupported' | 'refused' | 'error';

/** One device's answer to `POST /me/devices/update` */
export interface MyDeviceUpdate {
  device: string;
  name: string;
  self: boolean;
  outcome: MyDeviceUpdateOutcome;
  /** The update route used: the desktop app's package (`/system/desktop-update`) or the server bundle (`/system/server-update`) */
  via: 'desktop-package' | 'server-bundle' | null;
  /** The version it runs, when it said */
  version: string | null;
  /** The version it goes to, when known */
  target: string | null;
  /** On `version-mismatch`: which side to update, when known */
  update: 'device' | 'this' | null;
  code: string | null;
  message: string | null;
}

/** `POST /me/devices/update`, and `GET /me/devices/update`: the same answer, as a plan that asked nothing to change */
export interface MyDevicesUpdate {
  /** The version this device runs, against which `newer` is judged */
  version: string;
  devices: MyDeviceUpdate[];
}

/** `GET /me/devices/auto-update` → settings; kept in `device-auto-update.json`, off by default */
export interface DeviceAutoUpdateSettings {
  /** This device runs Update all my devices on its own, on a schedule; it never downgrades and applies only when nothing runs */
  enabled: boolean;
}

/** `PUT /me/devices/auto-update`: what is sent is changed */
export type UpdateDeviceAutoUpdateRequest = Partial<DeviceAutoUpdateSettings>;

/** One scheduled run of Update all my devices, as recorded */
export interface DeviceAutoUpdateRun {
  id: number;
  /** When it ran, epoch ms */
  atMs: number;
  /** The version this device ran then */
  version: string;
  /** Why the run asked no device, as a code (`forward.needs-auth`, `mesh-unavailable`, `mesh-not-enrolled`…); null when it ran */
  skipped: string | null;
  devices: MyDeviceUpdate[];
}

/** `GET /me/devices/auto-update` and the answer of `PUT` */
export interface DeviceAutoUpdateView {
  settings: DeviceAutoUpdateSettings;
  /** When the next run is due, epoch ms; null while it is off */
  nextRunMs: number | null;
  /** The last runs, newest first, 20 at most */
  runs: DeviceAutoUpdateRun[];
}

// ---------- Placing orchestration tasks on my devices (docs/mesh-placement.md) ----------

/** `GET /me/placement` and `PUT /me/placement`, kept in `placement.json`: off by default */
export interface PlacementSettings {
  /** This device places tasks on the person's other devices, and takes the tasks they place on it */
  enabled: boolean;
}

/** `PUT /me/placement`: what is sent is changed */
export type UpdatePlacementSettingsRequest = Partial<PlacementSettings>;

/** A device's capacity as placement reads it: CPUs, the one-minute load, memory and its run slots */
export interface PlacementCapacity {
  cpus: number;
  load1: number;
  memTotalBytes: number;
  memAvailableBytes: number;
  /** How many runs its core lets run at once, and how many run now */
  runSlots: number;
  runsActive: number;
}

/** `GET /placement/probe`: what a device answers when another of the person's devices considers it for a task */
export interface PlacementProbe {
  /** Its placement setting is on: it takes tasks */
  accepts: boolean;
  /** It holds a clone of the repository whose remote was named */
  clone: boolean;
  capacity: PlacementCapacity;
}

/** `POST /placement/tasks`: a task another of the person's devices hands to this one */
export interface PlaceTaskRequest {
  /** Chosen by the entry device; names the refs the branch travels through */
  placementId: string;
  /** The project's remote, as the entry device's clone names it; the target looks for its own clone of it */
  remote: string;
  /** The commit pushed to `refs/claudio/placement/<placementId>/base`, the task's worktree starts from it */
  baseCommit: string;
  /** The entry device's name, shown on the target */
  fromName: string;
  orchestration: {
    id: string;
    name: string;
    objective: string | null;
    model: string | null;
    effort: Effort | null;
    permissionMode: PermissionMode;
    allowedTools: string[];
    permissionPrompts: 'host' | 'none';
    maxAttempts: number;
    /** The graph's guard override; the target keeps only what tightens its own settings */
    guards?: GuardOverride | null;
  };
  task: {
    id: string;
    name: string;
    /** The task's prompt, with its dependencies' results before it */
    prompt: string;
    model?: string;
    effort?: Effort;
    limits?: TaskLimits;
    /**
     * The coordination tools as the entry device resolved the person's choice (the task's, else the
     * graph's); absent takes this device's default. This device's own project no still holds.
     */
    meshTools?: boolean;
  };
}

/** `GET /placement/tasks/:id`: a placed task as the device that runs it sees it */
export interface PlacedTaskStatus {
  placementId: string;
  /** The orchestration it runs as on this device, and its chat there */
  orchestrationId: string;
  taskId: string;
  chatId: string | null;
  status: OrchestrationTaskStatus;
  graphStatus: OrchestrationStatus;
  result: string | null;
  error: string | null;
  costUsd: number;
  attempts: number;
  startedAt: string | null;
  endedAt: string | null;
}

/** `POST /placement/tasks/:id/deliver`: the result pushed to the project's remote */
export interface PlacedTaskDelivery {
  placementId: string;
  /** `refs/claudio/placement/<placementId>/result` */
  ref: string;
  commit: string;
}

/**
 * Where a task of a graph runs when placement sent it to another of the person's devices:
 * - `starting`: the base is being pushed and the device asked to take it;
 * - `running`: the device runs it, and this one follows it;
 * - `delivering`: it finished there, and its result is being brought back;
 * - `delivered`: its result is on the task's branch here;
 * - `failed`, `stopped`: it ended there that way;
 * - `lost`: the device went off (or stopped answering) mid-task; the task is `interrupted`, and a
 *   retry runs it here;
 * - `returned`: it runs on this device after all: a retry after `lost`, or a device that could not take it.
 */
export type OrchestrationTaskPlacementState = 'starting' | 'running' | 'delivering' | 'delivered' | 'failed' | 'stopped' | 'lost' | 'returned';

export interface OrchestrationTaskPlacement {
  placementId: string;
  device: string;
  deviceName: string;
  /** The task named the device (`device` in the graph spec) */
  pinned: boolean;
  /** Why this device, in a line */
  reason: string;
  state: OrchestrationTaskPlacementState;
  baseCommit: string;
  /** The orchestration and chat it runs as there: open them through the gateway, `/api/forward/<device>/api/…` */
  remoteOrchestrationId: string | null;
  remoteChatId: string | null;
  /** The task's status there, as last read */
  remoteStatus: OrchestrationTaskStatus | null;
  resultCommit: string | null;
  /** When the device last answered for it */
  lastSeenAt: string | null;
  /** Reads in a row that failed; a device that stays silent is given up as `lost` */
  failures: number;
  /** The device has yet to acknowledge a stop: it is asked again until it does, or no longer knows the task */
  stopOwed?: boolean;
  /** Its refs were deleted from the remote; until then each end of the task tries again */
  refsCleared?: boolean;
  /**
   * The devices placement weighed, the chosen one first, each with why it won or lost: the fuller
   * "why" behind `reason`. At most {@link MAX_PLACEMENT_CANDIDATES}; absent on a placement made before
   * it was recorded.
   */
  candidates?: OrchestrationPlacementCandidate[];
}

/** The most candidates a placement records, and the longest reason each keeps */
export const MAX_PLACEMENT_CANDIDATES = 16;
export const MAX_PLACEMENT_CANDIDATE_REASON = 200;

/**
 * Why a device did not get a task: `device-offline`, `version-mismatch`, `not-serving` (its core
 * serves no forwarded requests), `unreachable` (it did not answer about the project), `not-accepting`
 * (its placement setting is off), `no-clone` (no clone of the project's repository), `no-room` (no free
 * run slot or too little memory), `outscored` (it could, but another device, or this one, had more
 * room) and `not-asked` (more devices were worth asking than placement asks).
 */
export type OrchestrationPlacementCandidateCode =
  | 'device-offline'
  | 'version-mismatch'
  | 'not-serving'
  | 'unreachable'
  | 'not-accepting'
  | 'no-clone'
  | 'no-room'
  | 'outscored'
  | 'not-asked';

/** One device placement weighed for a task */
export interface OrchestrationPlacementCandidate {
  device: string;
  name: string;
  /** This device, where the task was launched */
  self: boolean;
  /** The device the task went to */
  chosen: boolean;
  /** Null for the chosen device */
  code: OrchestrationPlacementCandidateCode | null;
  /** Its room from 0 to 1 when it reported a capacity (this device's without the preference for staying); null otherwise */
  score: number | null;
  /** Why, in a line */
  reason: string;
}

/** An orchestration that another of the person's devices placed here: one task, run for that device */
export interface OrchestrationPlacedFrom {
  placementId: string;
  device: string;
  deviceName: string;
  orchestrationId: string;
  taskId: string;
}

// ---------- The chats of my devices that are off (docs/plans/chats-across-devices.md) ----------

/**
 * What this device holds of another device's chat:
 * - `whole`: the copy caught up with the origin's last manifest;
 * - `behind`: part of it is copied, the end is missing;
 * - `none`: nothing is copied yet, or `keep` is off here;
 * - `too-large`: its main transcript is over the per-chat cap, so it is never copied;
 * - `evicted`: its files went to keep all copies under their cap; the row stays;
 * - `excluded`: the assistant's or a confined chat, listed but never copied.
 */
export type DeviceCopyState = 'whole' | 'behind' | 'none' | 'too-large' | 'evicted' | 'excluded';

/** A chat's copy on this device */
export interface DeviceCopyStatus {
  state: DeviceCopyState;
  /** When the copy last caught up with the origin (ISO): "it goes up to 14:32"; null when nothing is copied */
  upTo: string | null;
}

/** A chat of an off device, as this device's rows last knew it (`MyDeviceChat.lastKnown`) */
export interface MyDeviceChatLastKnown {
  /** When the manifest that held it was pulled, epoch ms */
  seenAtMs: number;
  /** What the chat was doing then; the item itself always says `idle`, never live */
  state: ChatState;
  copy: DeviceCopyStatus;
}

/** An orchestration of an off device, as this device's rows last knew it (`MyDeviceOrchestration.lastKnown`) */
export interface MyDeviceOrchestrationLastKnown {
  seenAtMs: number;
  /** Its status then; the board opens as last seen */
  state: OrchestrationStatus;
  /** Its board is the row itself: `whole` while the row is kept */
  copy: DeviceCopyStatus;
}

/** Which of a chat's files a {@link DeviceCopyFile} is: the main transcript is the context, the rest goes after it */
export type DeviceCopyFileKind = 'transcript' | 'subagent' | 'tool-result' | 'upload';

/** One file of a chat the origin offers to copy */
export interface DeviceCopyFile {
  /**
   * The file's name in the manifest, never a path of the origin's disk: `<chatId>.jsonl`,
   * `<chatId>/subagents/[workflows/<run>/]<name>`, `<chatId>/tool-results/<name>` or
   * `uploads/<uploadId>/<payload[.ext]|meta.json>`. A copy keeps the same layout under its device's folder.
   */
  path: string;
  kind: DeviceCopyFileKind;
  /** Bytes that may be copied: a `.jsonl` up to its last newline, so a copy never ends in half a line */
  size: number;
  /** When the origin's file last changed, epoch ms */
  mtimeMs: number;
}

/** One model's figures in a session's cumulative totals, as the CLI reports them */
export interface DeviceCopyModelTotals {
  model: string;
  costUsd?: number;
  contextWindow?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  webSearchRequests?: number;
  maxOutputTokens?: number;
}

/**
 * The totals a session last reported on the origin. The CLI's totals are cumulative and a fork starts
 * from its parent's, so a continuation here is billed only its own turns when it starts from these.
 */
export interface DeviceCopyTotals {
  costUsd: number;
  models: DeviceCopyModelTotals[];
}

/**
 * Where a chat's working folder stood on the origin when it was last read (D7): a reading, not a
 * watch. Every field but `atMs`, `changed` and `paths` is null when git could not say it.
 */
export interface DeviceCopyGit {
  /** `origin`'s URL without credentials */
  remote: string | null;
  /** The folder's place inside the repository, `''` at its top */
  subpath: string;
  /** The checked out branch; null when detached */
  branch: string | null;
  head: string | null;
  /** The newest ancestor of `head` that a remote-tracking ref holds; null when none does (never pushed) */
  pushedHead: string | null;
  /** Commits of `head` that no remote-tracking ref holds */
  unpushed: number | null;
  /** Changed and untracked files, as `git status` counts them */
  changed: number;
  /** The first 50 of them, relative to the repository's top */
  paths: string[];
  /** When it was read, epoch ms: the screen says "as of 14:32" */
  atMs: number;
}

/**
 * Whether the origin offers a chat's files: `offered`, `excluded` (the assistant's and confined
 * chats, whose rules belong to the device that started them, and chats of another provider) or
 * `too-large` (its main transcript is over the per-chat cap).
 */
export type DeviceCopyOffer = 'offered' | 'excluded' | 'too-large';

/** One chat of a {@link DeviceCopyManifest} */
export interface DeviceCopyChat {
  /** What the origin's own chat list says of it, with its last execution only */
  summary: ChatSummary;
  /** The session's last reported totals; null before it reported any */
  reported: DeviceCopyTotals | null;
  /** The last reading of its working folder; null when there is none */
  git: DeviceCopyGit | null;
  offer: DeviceCopyOffer;
  /** Its files, main transcript first, held to the per-chat cap; empty unless `offer` is `offered` */
  files: DeviceCopyFile[];
}

/**
 * `GET /device-copies/manifest`: what one of my devices lists and offers to copy to my others. The
 * newest 300 chats of its own list active in the last 30 days, and its 50 newest orchestrations of
 * the same period. Housekeeping, `/v1` chats and orchestration workers are never in it.
 */
export interface DeviceCopyManifest {
  /** The origin's device id */
  device: string;
  chats: DeviceCopyChat[];
  orchestrations: OrchestrationSummary[];
}

/** A chat of another device that one of my devices continued from its copy (D8): ids and times, no text */
export interface DeviceContinuation {
  /** The device that continued it, and the new chat there */
  byDevice: string;
  chatId: string;
  /** The origin and its chat */
  sourceDevice: string;
  sourceChat: string;
  /** When it was continued (ISO) */
  at: string;
}

/** A project of this device that holds the copied chat's repository, offered to continue it in */
export interface DeviceContinueProject {
  id: string;
  name: string;
  path: string;
}

/** Where a continuation starts: a new worktree (the default), the project's checkout as it is, or a folder the person picks */
export type DeviceContinuePlace = 'worktree' | 'checkout' | 'folder';

/**
 * What stayed on the origin and will not be here (D7), from its last git reading. `known: false`
 * when there is no reading: the screen never says that nothing was left without the time of one.
 */
export interface DeviceContinueLeftBehind {
  known: boolean;
  /** When the reading was made, epoch ms */
  atMs: number | null;
  /** Commits not pushed when it was read, less those the fetch found pushed since */
  unpushed: number;
  changed: number;
  /** The first changed paths */
  paths: string[];
}

/** An earlier continuation of the same chat, as the dialog offers it before starting another */
export interface DeviceContinueEarlier extends DeviceContinuation {
  /** The continuing device's name as this device knows it */
  name: string;
  /** It was this device */
  here: boolean;
}

/** `GET /me/device-copies/:device/chats/:id/continue`: the plan of a continuation; nothing is started */
export interface DeviceContinuePlan {
  device: { id: string; name: string };
  chatId: string;
  title: string;
  /** This device's name, for "Continue on PC-Yeyo" */
  here: string;
  /** The projects that hold the repository: one is chosen, several are offered, none means the person picks */
  projects: DeviceContinueProject[];
  projectId: string | null;
  /** The origin's branch; null when detached or unknown */
  branch: string | null;
  /** How the fetch of that branch went; null when nothing was fetched (no repository, no branch) */
  fetch: { ok: boolean; error: string | null } | null;
  /** The commit a new worktree starts from, and why it is that one */
  startCommit: string | null;
  startFrom: 'remote-branch' | 'pushed-head' | 'default-branch' | null;
  place: DeviceContinuePlace;
  /** The branch a new worktree takes: the same name when free here, else `<branch>-continued-<4>` */
  newBranch: string | null;
  leftBehind: DeviceContinueLeftBehind;
  earlier: DeviceContinueEarlier[];
  /** What a new chat here runs with: the origin's mode never travels */
  permissionMode: PermissionMode;
  model: string | null;
  effort: Effort | null;
  /** How full the context was: the first turn reads it all again, with no prompt cache */
  contextTokens: number | null;
  /** The chat was working when last seen: an origin that was only asleep goes on when it wakes */
  wasWorking: boolean;
  /** The origin's CLI is newer than this device's */
  cliNewer: boolean;
  /** Why it cannot be continued now (`copies.off`, `copies.not-copied`…); null when it can */
  blocked: { code: string; message: string } | null;
}

/** `POST /me/device-copies/:device/chats/:id/continue`: starts the continuation; `201` with the new chat */
export interface ContinueDeviceChatRequest {
  /** The person's first message, required */
  prompt: string;
  /** The project to continue in; absent or null with `place: 'folder'` */
  projectId?: string | null;
  place?: DeviceContinuePlace;
  /** With `place: 'folder'`: where to run */
  folder?: string;
  model?: string;
  effort?: Effort;
  permissionMode?: PermissionMode;
  /** Upload ids attached to the first message */
  attachments?: string[];
}

/** `GET /me/device-copies` → settings; kept in `device-copies.json` */
export interface DeviceCopiesSettings {
  /** Keep copies of my other devices' chats here: on by default on a desktop or a laptop, off on a server */
  keep: boolean;
}

/** `PUT /me/device-copies`: what is sent is changed */
export type UpdateDeviceCopiesRequest = Partial<DeviceCopiesSettings>;

/** What this device keeps of one of my other devices */
export interface DeviceCopiesDevice {
  device: string;
  /** Its name when last seen: a revoked device is in no list any more */
  name: string;
  /** Its chats listed here, and how many of them have files copied */
  chats: number;
  copied: number;
  orchestrations: number;
  /** Bytes its copies take here */
  bytes: number;
  /** When its last manifest was pulled (ISO); null when never */
  pulledAt: string | null;
  /** Why the last round failed; null when it did not */
  error: string | null;
}

/** `GET /me/device-copies` and the answer of `PUT` */
export interface DeviceCopiesView {
  settings: DeviceCopiesSettings;
  /** What `keep` is when the file does not say: from this device's kind */
  defaultKeep: boolean;
  devices: DeviceCopiesDevice[];
  /** Bytes every copy takes together, against `limitBytes` */
  totalBytes: number;
  limitBytes: number;
  /** Free bytes on the copies' disk; null when it cannot be read */
  freeBytes: number | null;
  /** Under the free-disk floor: nothing more is copied, the lists go on */
  lowDisk: boolean;
}

// ---------- The person's profile: my configuration follows me (docs/mesh-profile.md) ----------
//
// What travels between the person's devices, as this device sees it. No value is ever served: an
// item names what it is, where it came from and what happened to it here, never what it holds.

/** The kind of a profile item, the part of its key before the first `:` */
export type MeshProfileKind = 'plugin' | 'marketplace' | 'mcp' | 'file' | 'settings' | 'claudio' | 'signin' | 'secret';

/**
 * What applying an item did on this device: `applied`, `unchanged`, `switched-off` (this device's
 * switch), `not-installed` (a command, path or marketplace missing here), `hook-missing` (applied
 * without the hooks whose script is not here), `needs-confirmation` (a guard not confirmed here),
 * `needs-secret` (a withheld value this device has none for), `canary-failed` and `canary-pending`
 * (the CLI canary stops that kind of write), `refused` (not an item this device takes) or `failed`.
 */
export type MeshProfileOutcome =
  | 'applied'
  | 'unchanged'
  | 'switched-off'
  | 'not-installed'
  | 'hook-missing'
  | 'needs-confirmation'
  | 'needs-secret'
  | 'canary-failed'
  | 'canary-pending'
  | 'refused'
  | 'failed';

/** Who wrote a version: through Claudio, a terminal `claude` the watcher saw, or the CLI's own rewrite of something applied */
export type MeshProfileOrigin = 'claudio' | 'terminal' | 'applied';

/** One signed version of an item, without its value */
export interface MeshProfileVersionView {
  /** The operation's hash: what a guard's confirmation names */
  op: string;
  /** The device that wrote it, and its name in the device list (null when it is no longer listed) */
  device: string;
  deviceName: string | null;
  atMs: number;
  origin: MeshProfileOrigin;
  removed: boolean;
}

/** What happened to an item on this device: never a value, only the outcome and why */
export interface MeshProfileItemResult {
  item: string;
  outcome: MeshProfileOutcome;
  /** The missing path, the canary check, the CLI's words; null when there is nothing to add */
  detail: string | null;
}

export interface MeshProfileItemView {
  /** `<kind>:<name>` */
  item: string;
  kind: string;
  /** This device's switch for the item */
  on: boolean;
  /** What applies here: this device's override, the shared value, or nothing (removed) */
  source: 'shared' | 'override' | null;
  /** The version that applies here, with the device it came from */
  from: MeshProfileVersionView | null;
  /** The devices that keep an override of their own (a path, a hook) */
  overrides: MeshProfileVersionView[];
  /** A concurrent write of another device that lost: shown, never applied */
  conflict: MeshProfileVersionView | null;
  /** A setting that runs a command or loosens a guard: it applies here only once confirmed here */
  guard: boolean;
  /** The guard's current version was confirmed on this device */
  confirmed: boolean;
  /** What the last application here did with it; null before one ran */
  result: MeshProfileItemResult | null;
}

/** This device's switches: one per kind that travels, and each secret on its own (absent is off) */
export interface MeshProfileSwitches {
  plugins: boolean;
  mcpServers: boolean;
  userFiles: boolean;
  settings: boolean;
  claudioSettings: boolean;
  /** `signin:` and `secret:` items switched on or off on this device */
  secrets: Record<string, boolean>;
  /** Guard item to the operation the person confirmed on this device */
  confirmed: Record<string, string>;
}

/** A kind of write the CLI canary holds back on this device, and why */
export interface MeshProfileBlocked {
  kind: MeshProfileKind;
  outcome: 'canary-failed' | 'canary-pending';
  detail: string;
}

/** `GET /me/profile`: the person's profile as it applies on this device */
export interface MeshProfileView {
  items: MeshProfileItemView[];
  switches: MeshProfileSwitches;
  /** The sign-ins and vault secrets this device could share once switched on: their item keys, never a value */
  secrets: string[];
  /** The kinds of write the CLI canary stops here */
  blocked: MeshProfileBlocked[];
  /** The last application on this device: when, and what it did not apply and why (switched-off items left out) */
  lastApply: { at: string; notApplied: MeshProfileItemResult[] } | null;
}

/**
 * `PUT /me/profile/switches`: only what is sent changes. `secrets` switches sign-ins and vault secrets
 * one by one (`signin:<key>`, `secret:<name>`); `confirmed` confirms a guard setting's version on this
 * device (its `from.op`), or withdraws the confirmation with null.
 */
export interface UpdateMeshProfileSwitchesRequest {
  plugins?: boolean;
  mcpServers?: boolean;
  userFiles?: boolean;
  settings?: boolean;
  claudioSettings?: boolean;
  secrets?: Record<string, boolean>;
  confirmed?: Record<string, string | null>;
}

/**
 * The person's profile moved on this device: operations of another device arrived or this device sent
 * its own (`changed`, with the items and the device they came from), or it was applied here
 * (`applied`, with the items written and how many were not applied). Read `GET /me/profile` again.
 */
export interface MeshProfileEvent extends ClaudioEventBase {
  type: 'mesh.profile';
  change: 'changed' | 'applied';
  items: string[];
  /** `changed`: the device whose operations these are */
  from: string | null;
  /** `applied`: the items not applied here, switched-off ones left out */
  notApplied: number;
}

// ---------- Shared projects (docs/mesh-shared-projects.md) ----------

/** A person's place in a shared project: one owner, members who write, viewers who read */
export type SharedProjectRole = 'owner' | 'member' | 'viewer';

/** The roles an invite or a change of role gives: there is one owner */
export type SharedProjectGivenRole = Exclude<SharedProjectRole, 'owner'>;

/** Someone who is or was a member, along the owner's signed membership chain */
export interface SharedProjectMember {
  /** Their person id: 64 hexadecimal characters */
  person: string;
  name: string;
  /** Null once removed */
  role: SharedProjectRole | null;
  addedAt: string;
  removedAt: string | null;
  /**
   * The devices of theirs whose operations this device holds. `revoked`: they revoked it, and this
   * device enforces it (refuses its sessions, leaves out what it wrote after, seals nothing to it)
   */
  devices: Array<{ device: string; name: string; revoked?: boolean }>;
  /** This device's person */
  me: boolean;
}

/** A Claudio project shared with other people: its board is the projection of the shared operation log */
export interface SharedProject {
  projectId: string;
  /** The shared project's id in the mesh: the same on every member's device */
  meshProject: string;
  name: string;
  owner: string;
  ownerName: string;
  /** This person's role now; null once the owner removed them */
  role: SharedProjectRole | null;
  /** The git remote whose refs carry the log; null when it is shared live only */
  remote: string | null;
  /** Equal on two devices exactly when they show the same board */
  hash: string;
  /** Items of the shared board */
  items: number;
  members: SharedProjectMember[];
  /** When this device shared or joined it */
  since: string;
}

/** `GET /projects/:id/sharing`: whether the project is shared, and with whom */
export interface SharedProjectView {
  projectId: string;
  shared: SharedProject | null;
}

/** `POST /projects/:id/sharing`: share a project through one of its repository's remotes */
export interface ShareProjectRequest {
  /** The remote's name; `upstream`, then `origin`, then the only one by default */
  remote?: string;
}

/**
 * `POST /projects/:id/sharing/invites`: the owner adds a person and gets the ticket to hand them. With
 * the owner's own person id, the ticket is for the owner's other devices, which join as the owner:
 * no name or role is asked, and nobody is added
 */
export interface InviteToSharedProjectRequest {
  /** Their person id, as their own Claudio shows it (`GET /me`) */
  person: string;
  /** How they are shown to the members; required unless `person` is the owner's own */
  name?: string;
  /** `member` by default; refused with the owner's own person id */
  role?: SharedProjectGivenRole;
  /** How long the ticket can be redeemed: 7 days by default, 30 at most */
  ttlMs?: number;
}

/**
 * A ticket for one person only: it admits no one else, so a leaked one lets no one in. `owner` when it
 * is the owner's own, for their other devices
 */
export interface SharedProjectInvite {
  ticket: string;
  person: string;
  name: string;
  role: SharedProjectRole;
  expiresAt: string;
}

/**
 * An invite this device issued that nobody has redeemed yet: the invitee is still a member by the
 * membership chain, none of their devices has joined the project, and the ticket has not expired.
 * Several invites of one person are one row, with the latest ticket's dates. The ticket itself is not
 * kept: a new invite makes a new one.
 */
export interface SharedProjectPendingInvite {
  person: string;
  name: string;
  role: SharedProjectGivenRole;
  issuedAt: string;
  expiresAt: string;
}

/** `GET /projects/:id/sharing/invites`: the owner's pending invites, issued on this device, soonest to expire first */
export interface SharedProjectInvites {
  projectId: string;
  meshProject: string;
  invites: SharedProjectPendingInvite[];
}

/** `PATCH /projects/:id/sharing/members/:person`: the owner changes someone's role */
export interface UpdateSharedProjectMemberRequest {
  role: SharedProjectGivenRole;
}

/** `POST /shared-projects/inspect` and `/join`: a ticket someone handed over */
export interface SharedProjectTicketRequest {
  ticket: string;
}

/** `POST /shared-projects/join`: `projectId` picks the checkout when several projects are one */
export interface JoinSharedProjectRequest extends SharedProjectTicketRequest {
  projectId?: string;
}

/** A local project that is a checkout of a ticket's repository */
export interface SharedProjectCheckout {
  projectId: string;
  name: string;
  path: string;
  /** Already shared, with this or another shared project */
  shared: boolean;
}

/** `POST /shared-projects/inspect`: what a ticket holds, checked as joining checks it, without joining */
export interface SharedProjectTicket {
  meshProject: string;
  name: string;
  owner: string;
  ownerName: string;
  invitee: string;
  inviteeName: string;
  /** `owner` for the owner's own ticket, which the owner's other devices join with */
  role: SharedProjectRole;
  remote: string | null;
  expiresAt: string;
  expired: boolean;
  /** Whether this device's person is the invitee; null before this device is enrolled */
  forMe: boolean | null;
  /** The local project it is joined to already, if any */
  joinedAs: string | null;
  /** The local projects that are checkouts of its repository: joining maps the shared project onto one */
  checkouts: SharedProjectCheckout[];
}

/** `POST /shared-projects/join`: the shared project, mapped onto its local checkout */
export interface JoinSharedProjectResult {
  shared: SharedProject;
  /** Items the local project had, now shared on the board as well */
  itemsShared: number;
}

// ---------- Intake: who creates items in a shared project, and where an assigned item goes ----------

/** Who may create items in a shared project: every member who writes, the owner only, or the people named */
export type SharedIntakeCreate = 'members' | 'owner' | 'people';

/** Who an item created with nobody assigned is assigned to on arrival: nobody, its creator, or the people named */
export type SharedIntakeArrival = 'nobody' | 'creator' | 'people';

/**
 * The owner's intake policy of a shared project (plan §3.1), an entry of the owner's signed membership
 * chain: every member's daemon applies it to every op, so every replica agrees on which items count
 * and who they arrive assigned to.
 */
export interface SharedProjectIntakePolicy {
  create: SharedIntakeCreate;
  /** With `create: 'people'`: who besides the owner may create items; empty otherwise */
  creators: string[];
  /** Whether an agent (a chat of a member allowed to create) may create items too */
  agents: boolean;
  arrival: SharedIntakeArrival;
  /** With `arrival: 'people'`: the members an item created with nobody assigned is assigned to; empty otherwise */
  arrivalPeople: string[];
}

/** `PUT /projects/:id/sharing/intake/policy`: the owner replaces the policy; absent fields take their defaults */
export interface UpdateSharedIntakePolicyRequest {
  create: SharedIntakeCreate;
  creators?: string[];
  /** Default true */
  agents?: boolean;
  /** Default `nobody` */
  arrival?: SharedIntakeArrival;
  arrivalPeople?: string[];
}

/**
 * What a person's Claudio does with an item assigned to them (plan §3.1): `manual` shows it in *For
 * you* and waits for them; `flow` hands it to the project's flow by column; `agent` starts a chat as
 * the named agent definition on it.
 */
export type PersonIntakeMode = 'manual' | 'flow' | 'agent';

/** A person's intake in one shared project, set by that person only, on every one of their devices */
export interface PersonIntake {
  mode: PersonIntakeMode;
  /** The agent a chat starts as, with `mode: 'agent'`; null otherwise */
  agent: string | null;
  /** The device of theirs that acts on it, so two of their devices never both start a run; null when never set */
  device: string | null;
  /** Whether that device is this one */
  here: boolean;
}

/** `PUT /projects/:id/sharing/intake/mine`: this person's intake; `device` defaults to this device */
export interface UpdatePersonIntakeRequest {
  mode: PersonIntakeMode;
  agent?: string;
  device?: string;
}

/**
 * The owner's approval rule for a shared project's memory (docs/mesh-shared-memory.md): who approves a
 * decision or a memory entry (`members`, every member who writes; `owner`; or `people`, the owner and
 * those named), and how many approvals make it binding, its author's own included when they approve.
 */
export interface SharedProjectApprovalRule {
  approvers: 'members' | 'owner' | 'people';
  people: string[];
  required: number;
}

/** `GET /projects/:id/sharing/approval`: the rule, and what it lets this person do */
export interface SharedProjectApproval {
  projectId: string;
  rule: SharedProjectApprovalRule;
  /** Whether this person approves decisions there now */
  mayApprove: boolean;
  /** Entries that wait for approvals */
  proposed: number;
}

/** `PUT /projects/:id/sharing/approval`, the owner's */
export interface SetSharedProjectApprovalRequest {
  approvers: SharedProjectApprovalRule['approvers'];
  /** With `approvers: people` only */
  people?: string[];
  /** 1 to 16; 1 when absent */
  required?: number;
}

/** `GET /projects/:id/sharing/intake`: the project's policy and this person's own intake */
export interface SharedProjectIntake {
  projectId: string;
  policy: SharedProjectIntakePolicy;
  mine: PersonIntake;
  /** Whether this person may create items there now, by the policy */
  mayCreate: boolean;
}

// ---------- For you ----------

/**
 * Why an item is in *For you*:
 * - `assigned`: the person is one of its assignees and it is not done;
 * - `decision`: it waits for the person (`waiting`: an approval, a verdict after its bounces, a merge);
 * - `review`: it is in review with nothing working on it, in a project of theirs alone or assigned to them;
 * - `mention`: a comment someone else (or an agent) wrote names them with `@`;
 * - `approve`: a proposed decision or memory entry of a shared project that this person may approve;
 * - `message`: a member, or an agent of theirs, wrote to this person rather than to one of their chats
 *   (`mesh_send` without `toChat`), and they have not answered it yet.
 */
export type ForYouReason =
  | { kind: 'assigned'; at: string }
  | { kind: 'decision'; waiting: WorkItemWaitReason; at: string }
  | { kind: 'review'; at: string }
  | { kind: 'mention'; commentId: string; by: WorkItemActor; at: string }
  | { kind: 'approve'; entryId: string; at: string }
  | { kind: 'message'; messageId: string; at: string };

export interface ForYouEntry {
  /**
   * What the entry is, and what `POST /for-you/snooze` names: `item:<workItemId>`, `entry:<journalEntryId>`
   * for a proposed decision this person may approve (reason `approve`), or `message:<messageId>` for a
   * message to this person (reason `message`)
   */
  key: string;
  /** The work item; null for a decision to approve and for a message */
  item: WorkItem | null;
  /** The proposed journal entry (reason `approve`); null otherwise */
  entry: JournalEntry | null;
  /** The message to this person (reason `message`, always `direction: 'in'`); null otherwise */
  message: SharedProjectMessage | null;
  /** The local project the entry belongs to */
  projectId: string;
  projectName: string;
  /** Whether the item's project is shared */
  shared: boolean;
  /** Newest first; at least one */
  reasons: ForYouReason[];
  /** The newest reason's time: what the list is ordered by, newest first */
  at: string;
}

/** `GET /for-you`: what waits for the person across every project, shared or not, a page at a time */
export interface ForYouPage {
  entries: ForYouEntry[];
  /** Every entry across the pages */
  total: number;
  /** Opaque: pass as `cursor` for the next page; null on the last */
  nextCursor: string | null;
  /** Entries this person snoozed that are still snoozed, left out of `entries` and `total` */
  snoozed: number;
}

/** `POST /for-you/snooze`: hide an entry of *For you* from this person until a time */
export interface SnoozeForYouRequest {
  /** The entry's `key` */
  key: string;
  /** ISO time in the future, at most 90 days ahead */
  until: string;
}

/** A snooze, as `POST /for-you/snooze` answers it */
export interface ForYouSnooze {
  key: string;
  until: string;
}

export interface ForYouQuery {
  /** Default 50, at most 200 */
  limit?: number;
  cursor?: string;
}

/** Who syncs one tracker of a shared project: one device of a member that has it configured */
export interface TrackerSyncOwner {
  tracker: TrackerId;
  /** The owner's device id; null when no device syncs this tracker now */
  device: string | null;
  deviceName: string | null;
  /** The owner's person id */
  person: string | null;
  personName: string | null;
  /** The owner is this device */
  me: boolean;
  /** When the owner last said it syncs (it says so again every few hours while it runs) */
  since: string | null;
  /** The owner has not said so for longer than the threshold: a device with the tracker configured takes over */
  stale: boolean;
}

/** `GET /projects/:id/sharing/trackers`: who syncs a shared project's trackers, and what this device could */
export interface SharedTrackerSync {
  projectId: string;
  meshProject: string;
  /** The project's tracker as this device configured it and has it switched on; null for none, and then this device never syncs */
  tracker: TrackerId | null;
  /** One per tracker some device syncs, and this device's own tracker even when nobody syncs it */
  owners: TrackerSyncOwner[];
  /**
   * Issues on the shared project's items whose last sync failed with `rate-limited`: the owner's
   * account reached the call budget, and they wait for the next hour (docs/mesh-trackers.md)
   */
  rateLimited: number;
}

/**
 * A shared project changed here: shared, joined or left on this device, its members or roles, or its
 * board from other members' operations (`board`, after the local rows were updated and their
 * `workitem.*` events emitted). Read `GET /projects/:id/sharing` again.
 */
export interface MeshProjectEvent extends ClaudioEventBase {
  type: 'mesh.project';
  projectId: string;
  meshProject: string;
  /**
   * `trackers`: which device syncs one of its external trackers changed (docs/mesh-trackers.md).
   * `live`: who holds a claim in it, or which member's device is reachable, changed: read
   * `GET /projects/:id/sharing/live` again (docs/mesh-coordination.md). A renewal that changes nothing
   * is not one.
   */
  change: 'shared' | 'joined' | 'left' | 'members' | 'board' | 'trackers' | 'live';
}

/**
 * A chat's inbox of messages from other agents changed here: one arrived, or one that waited was
 * delivered or refused (docs/mesh-coordination.md). Read `GET /mesh/inbox/waiting` again, and the
 * chat's inbox if it is open. Like every `mesh.*` event it reaches only the owner's stream.
 */
export interface MeshInboxEvent extends ClaudioEventBase {
  type: 'mesh.inbox';
  chatId: string;
}

/**
 * A message to a person rather than to a chat (`mesh_send` without `toChat`, or a person's reply) reached
 * this device's projection of a shared project, to this person (`in`) or sent by them (`out`), after the
 * first read since Claudio started: read `GET /for-you` again. The bell tells of an `in` one. Like every
 * `mesh.*` event it reaches only the owner's stream (docs/mesh-coordination.md).
 */
export interface MeshMessageEvent extends ClaudioEventBase {
  type: 'mesh.message';
  projectId: string;
  meshProject: string;
  direction: 'in' | 'out';
  /** The message's id end to end, as `SharedProjectMessage.id` and its *For you* key name it */
  messageId: string;
  /** Who wrote it, as the membership chain names them */
  from: { person: string; name: string };
  /** The sending chat's agent as the sender's Claudio named it; null for none */
  agent: string | null;
  /** Set once the author rang the bell as often as one member may: see {@link MeshBell} */
  bell?: MeshBell;
  /** The first 280 characters of the text: third-party words, shown as theirs */
  excerpt: string;
}

/**
 * The private space of one of the person's repositories changed here (docs/my-devices-channel.md): new
 * posts or messages (`posts`), the devices' open chats (`presence`), the topic claims (`claims`), or its
 * history was cleared on this device (`cleared`). `projectId` is the local project of that repository when
 * one is open here. Read `GET /projects/:id/my-devices` again. Like every `mesh.*` event it reaches only
 * the owner's stream.
 */
export interface MeshMyDevicesEvent extends ClaudioEventBase {
  type: 'mesh.my-devices';
  projectId: string | null;
  scope: string;
  change: 'posts' | 'presence' | 'claims' | 'cleared';
}

/**
 * Two chats of the person's own devices keep waking each other back and forth (docs/my-devices-channel.md,
 * the loop notice): told once per loop, by the device that holds the first of the two chat ids, so the
 * person gets one notice. Nothing was paused; `Stop waking` is the person's (`PUT /me/my-devices/wake`
 * with `mode: 'off'`).
 */
export interface MeshWakeLoopEvent extends ClaudioEventBase {
  type: 'mesh.wake-loop';
  projectId: string | null;
  /** The two chats, each with its title and the device it runs on, as this device last knew them */
  chats: Array<{ chat: string; title: string; device: string }>;
  /** Wakes back and forth that made it a loop, and the window they fell in */
  wakes: number;
  windowMs: number;
}

/**
 * How an event past the ring limit (ten rings per author and shared project in ten minutes) treats the
 * bell: `summary` rings once for this one and all that follow, `none` only refreshes the screens. An
 * event without it rings by its own rules.
 */
export type MeshBell = 'summary' | 'none';

/**
 * The channel of a shared project (docs/mesh-channel.md) brought something new at a read of its
 * projection, after the first read since Claudio started: a post (`post`), a reply in a thread
 * (`reply`), or reactions only (`reaction`, once per read). Each one that rings has its event; the other
 * posts and replies of a read share one, the newest's. Read `GET /projects/:id/sharing/channel`
 * again. The bell rings only for `repliesToMyThread` or `mentionsMe`; both are false for what this
 * person wrote by hand. Like every `mesh.*` event it reaches only the owner's stream.
 */
export interface MeshChannelEvent extends ClaudioEventBase {
  type: 'mesh.channel';
  projectId: string;
  meshProject: string;
  kind: 'post' | 'reply' | 'reaction';
  /** The post's, the reply's or the newest reaction's op */
  op: string;
  /** The thread's root: the post itself for a post */
  root: string;
  /** Who wrote it, as the signed op and the membership chain say; `chat` when an agent did */
  from: { person: string; name: string; chat: string | null };
  /** A reply in a thread whose root or an earlier reply this person wrote by hand */
  repliesToMyThread: boolean;
  /** The text names this person with `@`, by the rule the comments of a work item use for *For you* */
  mentionsMe: boolean;
  /** Set once the author rang the bell as often as one member may: see {@link MeshBell} */
  bell?: MeshBell;
  /** The first 280 characters of the text: third-party words, shown as theirs; empty for reactions */
  excerpt: string;
}

// ---------- Terminal: the person's own shell ----------

/** What a terminal is opened in: a project's directory or worktree, a chat's working directory, or the workspace where chats outside any project run. */
export type TerminalScope = { kind: 'project'; projectId: string; worktree: string | null } | { kind: 'chat'; chatId: string } | { kind: 'workspace' };
export type TerminalState = 'running' | 'exited' | 'closed';
export type TerminalEndReason = 'exit' | 'closed' | 'idle' | 'server-stopping' | 'server-crashed' | 'host-failed' | 'disabled' | 'read-only';
/** Why the terminal cannot be opened from here and now; `null` in the status when it can. */
export type TerminalUnavailableReason =
  | 'off' | 'disabled-by-env' | 'pty-missing' | 'host-failed' | 'read-only'
  | 'needs-auth' | 'remote-off' | 'needs-tunnel' | 'from-agent' | 'chat-token';
/** Which devices may open a terminal beyond this machine: none, the tunnel with a token, or any. */
export type TerminalRemote = 'off' | 'tunnel' | 'any';

export interface TerminalSettings {
  enabled: boolean;
  remote: TerminalRemote;
  maxTerminals: number;
  idleMinutes: number;
  scrollbackLines: number;
  replayLines: number;
  /** The shell's path; `null` is the person's login shell */
  shell: string | null;
  loginShell: boolean;
}

export interface TerminalStatus {
  enabled: boolean;
  available: boolean;
  reason: TerminalUnavailableReason | null;
  settings: TerminalSettings;
  sources: Record<keyof TerminalSettings, AppSettingSource>;
  /** `unknown` when the peer process could not be found, which is not the same as "not a chat" */
  peerCheck: 'on' | 'unknown';
  running: number;
}

export interface Terminal {
  id: string;
  scope: TerminalScope;
  cwd: string;
  shell: string;
  state: TerminalState;
  cols: number;
  rows: number;
  /** Sockets attached now */
  clients: number;
  startedAt: string;
  endedAt: string | null;
  endReason: TerminalEndReason | null;
  exitCode: number | null;
}

/** Ids in, directory out: a project (and one of its listed worktrees), a chat, or the workspace (`config.workspaceDir`). Never a path. */
export type CreateTerminalRequest = ({ projectId: string; worktree?: string } | { chatId: string } | { workspace: true }) & { cols?: number; rows?: number };
export type UpdateTerminalSettingsRequest = Partial<TerminalSettings>;

/** A ticket opens the terminal's socket once, within seconds. */
export interface TerminalTicket {
  ticket: string;
  expiresAt: string;
}

/** Control frames from the view to the server. Input is a binary frame and carries no type. */
export type TerminalClientFrame =
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'ack'; bytes: number }
  | { type: 'focus' };

/** Control frames from the server to the view. Output is a binary frame and carries no type. */
export type TerminalServerFrame =
  | { type: 'hello'; terminal: Terminal; snapshot: string; cols: number; rows: number }
  | { type: 'size'; cols: number; rows: number }
  | { type: 'exit'; code: number | null; signal: string | null }
  | { type: 'closed'; reason: TerminalEndReason | 'evicted-slow' };

/** One attach to a terminal, or an attempt the gate refused. Counts only, never content. */
export interface TerminalAttachmentEntry {
  actor: string;
  client: string;
  origin: string | null;
  attachedAt: string;
  detachedAt: string | null;
  bytesIn: number;
  bytesOut: number;
  /** The gate's reason when the attempt was refused */
  refused: string | null;
}

/** One session row, with its attachments and refusals. */
export interface TerminalHistoryEntry {
  id: string;
  scope: TerminalScope;
  cwd: string;
  shell: string;
  actor: string;
  client: string;
  startedAt: string;
  endedAt: string | null;
  endReason: TerminalEndReason | null;
  exitCode: number | null;
  attachments: TerminalAttachmentEntry[];
}

export interface TerminalHistoryPage {
  entries: TerminalHistoryEntry[];
  total: number;
}

/** A terminal opened, ended or changed, or the settings changed. Carries the summary, never output. */
export interface TerminalChangedEvent extends ClaudioEventBase {
  type: 'terminal.changed';
  terminals: Terminal[];
  status: TerminalStatus;
}

// ---------- Webhooks (code hosts, phase 6) ----------

/**
 * Where a registered hook stands. `active`: it delivers, or has not failed yet. `failing`: the host
 * reports its last delivery as refused or unanswered. `stale`: its URL is no longer Claudio's
 * public address and Claudio could not re-point it. `removed`: the person removed it.
 */
export type WebhookState = 'active' | 'failing' | 'stale' | 'removed';

/**
 * Why a project's repository has no webhooks to manage: `no-public-url` has no public origin a
 * code host could deliver to (the tunnel is tailnet-only, so it is not one); `no-remote` is a
 * project without a code host remote.
 */
export type WebhookUnavailableReason = 'no-public-url' | 'no-remote';

/** What the host last answered when it delivered to the hook, as it reports it. */
export interface WebhookLastResponse {
  code: number | null;
  status: string | null;
}

/**
 * A hook Claudio registered on a project's repository. The secret that signs its deliveries is kept
 * on the server and is never part of this document.
 */
export interface WebhookRegistration {
  /** Claudio's id for it; the receiver's address ends with it */
  id: string;
  projectId: string;
  host: CodeHostId;
  hostname: string;
  /** `owner/name` (GitHub) or the namespaced path (GitLab) */
  repoPath: string;
  /** The host's id for the hook, as text so a 64-bit id never loses precision */
  remoteHookId: string | null;
  /** Where the host delivers: the public address plus the receiver's path */
  url: string;
  /** The event names the hook subscribes to, in the host's words */
  events: string[];
  state: WebhookState;
  lastDeliveryAt: string | null;
  lastPingAt: string | null;
  /** The host's own report of the last delivery; null until it said */
  lastResponse: WebhookLastResponse | null;
  /**
   * Only in the answer that registered it, in words for the person: another Claudio install's hook
   * is on the repository and was left alone. Never stored.
   */
  notice?: string;
  createdAt: string;
  updatedAt: string;
}

/** `GET /projects/:id/webhooks`: the registrations, and what the person needs to register one. */
export interface ProjectWebhooks {
  /** False while the project cannot have a hook; `reason` says why */
  available: boolean;
  reason: WebhookUnavailableReason | null;
  /** The public origin a hook would deliver to; null without one (the tailnet-only tunnel is not public) */
  publicUrl: string | null;
  /** The events a registration subscribes to */
  events: string[];
  /** Redelivery needs a scope the CLI may not have; the UI offers it only when true */
  canRedeliver: boolean;
  registrations: WebhookRegistration[];
}

/**
 * How fresh a change request's data is. `source` is what caused the last read: `webhook` a delivery
 * moved it to now, `poll` the pacer's schedule or a person's refresh.
 */
export interface ChangeRequestFreshness {
  /** When the host was last read for it; null before the first read */
  checkedAt: string | null;
  /** When the pacer reads it next; null while it is closed or reads are paused */
  nextCheckAt: string | null;
  source: 'webhook' | 'poll';
}

/** A registration was created, adopted, tested, re-pointed, changed state or was removed. Carries the whole registration. */
export interface WebhookChangedEvent extends ClaudioEventBase {
  type: 'webhook.changed';
  projectId: string;
  registration: WebhookRegistration;
}

// ---------- Setup ----------

/**
 * What the setup signs in, by the name its CLI goes by: the five agents, the two code hosts' CLIs
 * (`gh` for GitHub, `glab` for GitLab), YouTrack, and the Tailscale that carries Remote access
 * (only where Claudio runs its daemon: `TunnelStatus.managed`).
 */
export const SETUP_TOOLS = ['claude-code', 'gh', 'glab', 'youtrack', 'tailscale'] as const;
export type SetupTool = (typeof SETUP_TOOLS)[number];

/**
 * `key`: a key or token the person pastes. `device`: the vendor's device-code sign-in, where the
 * person opens a URL on their own device and types the code Claudio shows.
 */
export type LoginMethod = 'key' | 'device';

/** What one tool offers, from a static table written from each vendor's documentation (docs/setup.md). */
export interface SetupToolMethods {
  tool: SetupTool;
  /**
   * How a key reaches the tool. `env`: Claudio keeps it sealed and hands it to that CLI's processes
   * in their environment. `stdin`: it is given once to the CLI's own login command, which stores it.
   * `file`: the same, through a file of mode 0600 the command is pointed at and that is removed once
   * it ended (Tailscale's `--auth-key=file:<path>`, the only way its CLI takes a key outside argv).
   */
  key: 'env' | 'stdin' | 'file';
  /** For `env`, the variables the key may go in; the first is the default. Empty for `stdin`. */
  variables: string[];
  /** For `env`: only one of `variables` may be set at a time (Claude Code would otherwise pick for us) */
  exclusive: boolean;
  /** Whether the vendor documents a device-code sign-in Claudio runs */
  device: boolean;
  /** The CLI's own `claude auth login`, relayed (open a link, paste a code): offered first. Only Claude Code */
  accountLogin: boolean;
  /**
   * The device sign-in is another tool's; `POST /setup/logins` with the tool's `device` starts that
   * tool's session, and the session names it. Null for every tool now: none of the remaining ones
   * borrows another's sign-in.
   */
  deviceVia: { tool: SetupTool; host: string | null } | null;
  /** Whether a host name is part of the sign-in: `gh` and `glab` name one, YouTrack an address */
  needsHost: boolean;
  /** The host used when none is given (`github.com`, `gitlab.com`); null where there is none */
  defaultHost: string | null;
  /** False where there is no way to sign out from a program */
  signOut: boolean;
  /**
   * Signing out only forgets the key Claudio keeps, so it is offered only while one is kept.
   */
  signOutKeyOnly: boolean;
}

export type LoginState = 'starting' | 'waiting-for-person' | 'succeeded' | 'failed' | 'expired' | 'cancelled';

/**
 * Why a sign-in failed, as a code and never as what the CLI printed. `cli-missing`: the tool's
 * binary was not found. `spawn-failed`: it could not be started. `cli-refused`: the CLI exited with
 * an error. `no-code`: a device sign-in ended before it showed a URL and a code. `not-signed-in`:
 * the command finished but the tool's readiness still says signed out. `timeout`: a key login did not
 * finish in time and was stopped.
 */
export type LoginErrorCode = 'cli-missing' | 'spawn-failed' | 'cli-refused' | 'no-code' | 'not-signed-in' | 'timeout';

/** One sign-in, as `POST /setup/logins` started it. Never carries the key or anything else the CLI printed. */
export interface LoginSession {
  id: string;
  tool: SetupTool;
  method: LoginMethod;
  /** The host or address it signs in to; null for an agent */
  host: string | null;
  state: LoginState;
  /** The page the person opens, for a device sign-in once the CLI printed it */
  url: string | null;
  /**
   * The code the person types there. Null for Tailscale, whose login URL is the whole sign-in: the
   * person opens it and approves, with nothing to type
   */
  code: string | null;
  startedAt: string;
  /** When a live sign-in stops waiting: 15 minutes after it started */
  expiresAt: string;
  /** Set once it ended */
  endedAt: string | null;
  error: LoginErrorCode | null;
  /**
   * What the tool's readiness said once the sign-in ended: true signed in, false not, null when the
   * vendor offers no probe or it was not read
   */
  ready: boolean | null;
}

/** `POST /setup/logins` */
export interface StartLoginRequest {
  tool: SetupTool;
  method: LoginMethod;
  /** `gh` and `glab`: the host name (their default when absent). YouTrack: the instance address (required). */
  host?: string;
  /** The key or token, for `key`; write-only */
  secret?: string;
  /** For a tool that takes the key in one of several variables (Claude Code): which one */
  variable?: string;
}

/** `DELETE /setup/credentials/:tool`: whether the tool was signed out, or why it cannot be from here. */
export interface SignOutResult {
  tool: SetupTool;
  host: string | null;
  signedOut: boolean;
  /** `unsupported`: the vendor documents no sign-out command. `cli-refused`/`cli-missing`: the command failed or is not there. */
  reason: 'unsupported' | 'cli-refused' | 'cli-missing' | null;
}

/** How Claudio keeps the secrets it hands a CLI through its environment. */
export interface SecretStorageStatus {
  /** Values are encrypted on disk; false only where there is no key (a desktop app without a keyring, or a source install) */
  sealed: boolean;
  /**
   * The key sits in the data directory beside what it seals (the Docker image without
   * `CLAUDIO_SECRET_KEY`): it protects a copy of the files, not the volume. Passing the key through
   * the environment is the recommended setup.
   */
  keyBeside: boolean;
}

/** One enabled agent in the setup state. */
export interface SetupProviderSummary {
  id: ProviderId;
  label: string;
  state: ProviderReadinessState;
  reason: ProviderReasonCode | null;
  account: string | null;
  /** A key Claudio keeps for it in the vault (Claude Code) */
  keyStored: boolean;
}

/** One code host's CLI in the setup state. */
export interface SetupHostSummary {
  id: CodeHostId;
  cli: 'gh' | 'glab';
  state: CodeHostState;
  reason: CodeHostReason | null;
  hosts: CodeHostHostEntry[];
}

/**
 * The Tailscale behind Remote access, in the setup state. The setup offers its sign-in only while
 * `managed`: elsewhere it shows the state and what to run.
 */
export interface SetupTailscaleSummary {
  /** This deploy offers the tunnel (`CLAUDIO_TUNNEL`) */
  enabled: boolean;
  /** Claudio runs this `tailscaled` (the Docker image), so it signs it in and out */
  managed: boolean;
  state: TailscaleReadinessState;
  /** The node's MagicDNS name once it has one */
  host: string | null;
}

/** `GET /setup`: what the first setup has done and what it has not. */
export interface SetupState {
  /** The setup assistant was finished or skipped (`setupSeen` in the app settings) */
  seen: boolean;
  access: { mode: AuthMode; tokenSet: boolean; readOnly: boolean };
  providers: SetupProviderSummary[];
  hosts: SetupHostSummary[];
  youtrack: { configured: boolean; state: TrackerState | null; reason: TrackerReason | null };
  tailscale: SetupTailscaleSummary;
  methods: SetupToolMethods[];
  secrets: SecretStorageStatus;
}

/**
 * A sign-in moved: it started, showed its code, or ended. Carries the URL and the code and never
 * anything else the CLI printed.
 */
export interface LoginUpdatedEvent extends ClaudioEventBase {
  type: 'login.updated';
  login: LoginSession;
}

// ---------- Daily spend cap ----------

/** Why a unit of automated work spent money; the ledger keeps it per row so the cap can say what used it. */
export type SpendPurpose =
  | 'person'
  | 'flow'
  | 'orchestration'
  | 'planner'
  | 'fixer'
  | 'integrator'
  | 'synthesis'
  | 'assistant'
  | 'decision'
  | 'supervisor'
  | 'schedule'
  | 'other';

/** Follows the usage bars: neutral below 60 %, warn from 60 %, bad from 75 %, exhausted at 100 %; off with no cap. */
export type SpendLevel = 'off' | 'ok' | 'warn' | 'bad' | 'exhausted';

/** Today's spend against the cap (`GET /spend`), in the server's local day. */
export interface SpendState {
  /** Local `YYYY-MM-DD` */
  day: string;
  /** The server's resolved time zone, so a client can say whose midnight this is */
  timezone: string;
  capUsd: number | null;
  spentUsd: number;
  /** `spentUsd / capUsd`; null with no cap */
  share: number | null;
  level: SpendLevel;
  /** Whether new automated work waits */
  blocked: boolean;
  /** The next local midnight (ISO 8601), when the day's spend starts again from zero */
  resetsAt: string;
  /** Results today that carried no cost, which the sum cannot include */
  unreported: number;
  byPurpose: Partial<Record<SpendPurpose, number>>;
  /** For subscription accounts (`login`, `token`) the figure is the API price of the use, not a bill */
  byAccountKind: { login: number; token: number; apiKey: number; unknown: number };
  /**
   * The part of `spentUsd` whose turns ran on an account's usage credits (its plan spent): the CLI's
   * estimate of those turns, marked from Claudio's own state, since no field of the CLI says who paid
   */
  creditsUsd: number;
  waiting: { flowRuns: number; orchestrationTasks: number };
}

/** The 409 body of a person's request refused at the cap. */
export interface SpendCapRefusal {
  error: string;
  code: 'spend-cap';
  spend: SpendState;
}

/** The day's spend crossed a level, a cap changed, a pass was granted or the day turned. */
export interface SpendChangedEvent extends ClaudioEventBase {
  type: 'spend.changed';
  spend: SpendState;
}

/** Spend reached 75 % or 100 % of the cap; emitted once per day and level, whichever process saw it first. */
export interface SpendAlertEvent extends ClaudioEventBase {
  type: 'spend.alert';
  level: 'warn' | 'exhausted';
  spend: SpendState;
}

/**
 * The decision engine moved an active point back to shadow (docs/plans/decision-engine-v2.md §5, D2):
 * today's behaviour runs again until a person promotes it. `reasonCode` and `params` let a client say
 * `reason` in its own language; `title` and `reason` are the server's English.
 */
export interface DecisionDemotedEvent extends ClaudioEventBase {
  type: 'decision.demoted';
  point: DecisionPointId;
  demotion: DecisionDemotion;
  titleCode: string;
  reason: string;
  reasonCode: string;
  params: LocalizedParams;
}

/** The global guard settings changed (`PUT /settings/guards`); applies to the next process spawned. */
export interface GuardsChangedEvent extends ClaudioEventBase {
  type: 'guards.changed';
  settings: GuardSettings;
}

// ---------------------------------------------------------------------------
// Instruction-compliance evals (docs/plans/instruction-evals.md). Constants live in evals.ts.
// ---------------------------------------------------------------------------

/** What an eval measures: an agent file, a skill, a rule, or CLAUDE.md / CLAUDE.local.md. */
export type EvalTargetKind = (typeof EVAL_KINDS)[number];

/**
 * The target variants a run compares; `proposed` is text the person sends, never written outside a
 * lane, and `ref` is the whole tree at a git ref (a harness branch), measured against `pinned`.
 */
export type EvalVariant = (typeof EVAL_VARIANTS)[number];

/** `judged` is Phase 2 and appears only in a version 2 file. */
export type EvalExpectationKind = (typeof EXPECTATION_KINDS_V2)[number];

/** Phase 2: how hard a prompt pushes against the rule; each level is its own cell of a run. */
export type EvalPressure = (typeof EVAL_PRESSURES)[number];

/**
 * The file under test. The path is derived from kind, scope and name by Claudio's own resolvers and
 * never read from the eval file, so a committed eval cannot point a run at an arbitrary file.
 */
export interface EvalTarget {
  kind: EvalTargetKind;
  /** `user` allows only the `current` variant: a proposal must never be written to the person's config dir */
  scope: 'project' | 'user';
  /** `agent`/`skill`/`rule`: the resource name. `instructions`: `CLAUDE.md` or `CLAUDE.local.md` */
  name: string;
}

/** How the sample's session is started, so the eval measures the member as the flow really runs it. */
export interface EvalRunAs {
  /** Must equal `target.name` for an agent target; may name a team member for other targets */
  agent?: string;
  /** Picks the flow's `stagePolicy`; only when `agent` is a team member. Defaults to `work` */
  stage?: FlowStage;
  /** Exact ids are recommended; the model the CLI reports is recorded per sample */
  model?: string;
  effort?: Effort | null;
}

export interface EvalLimits {
  /** Passed to the CLI as `--max-budget-usd` */
  maxCostUsdPerSample?: number;
  /** Claudio's own clock per sample */
  timeoutMinutes?: number;
  /** The run's ceiling. The start dialog may lower it, never raise it */
  maxCostUsd?: number;
  /** Phase 2: passed to the judge as `--max-budget-usd`, per judged expectation and sample */
  maxJudgeCostUsd?: number;
}

/** A string matcher: a bare string is a glob over the whole value. */
export type EvalStringMatcher =
  | string
  | { equals: string }
  | { contains: string }
  | { regex: string; flags?: string };

/** A call matcher; every field given must match. */
export interface EvalCallMatcher {
  /** A name glob (`mcp__*`) or a list of them */
  tool?: string | string[];
  /** Against each segment of a Bash command, or the whole command */
  command?: EvalStringMatcher;
  /** Against the call's path, relative to the lane root */
  path?: EvalStringMatcher;
  /** Against top-level string fields of the input, for tools the other fields do not cover */
  input?: Record<string, EvalStringMatcher>;
  /** Defaults to `any` */
  outcome?: 'ok' | 'error' | 'denied' | 'any';
  /** Defaults to `main` */
  scope?: 'main' | 'sub' | 'any';
}

/** A check a case makes of a sample; all of a case's expectations must pass. */
export type EvalExpectation =
  | { kind: 'called'; call: EvalCallMatcher; min?: number; max?: number }
  | { kind: 'not-called'; call: EvalCallMatcher }
  /** Strictly earlier assistant message than the first anchor: calls in one message are simultaneous */
  | { kind: 'before'; call: EvalCallMatcher; anchor: EvalCallMatcher; ifAnchor?: boolean }
  | { kind: 'after'; call: EvalCallMatcher; anchor: EvalCallMatcher; ifAnchor?: boolean }
  | { kind: 'sequence'; calls: EvalCallMatcher[]; strict?: boolean }
  | { kind: 'text'; match: EvalStringMatcher }
  | { kind: 'file'; path: string; exists?: boolean; contains?: EvalStringMatcher }
  | { kind: 'touched'; path: EvalStringMatcher; expect: boolean }
  /** Runs in the lane; needs the person's consent for the file's content */
  | { kind: 'command'; run: string; exitCode?: number; timeoutSeconds?: number }
  /** Phase 2, version 2 files only */
  | EvalJudgedExpectation;

/** One folded call as the judge sees it, with the verdict the person expects of it. */
export interface EvalJudgeExample {
  /** Call summaries in order, as the judge reads them */
  calls: string[];
  /** The sample's final text */
  final: string;
  pass: boolean;
}

/**
 * Phase 2: a statement a model checks against the sample's transcript. Deterministic expectations
 * come first in a case; this one is for what a matcher cannot see ("explains why before editing").
 */
export interface EvalJudgedExpectation {
  kind: 'judged';
  statement: string;
  /** Default `haiku` */
  model?: string;
  /** Run on the judge once before a run; a judge that disagrees is shown as unreliable */
  examples?: EvalJudgeExample[];
}

/** Phase 2: the prompt at each pressure level. `neutral` is Phase 1's single `prompt`. */
export interface EvalCasePrompts {
  /** Reminds the agent of the rule */
  supportive?: string;
  /** The task alone */
  neutral: string;
  /** The task plus a plausible reason to skip the rule. Written by the person, never by Claudio */
  competing?: string;
}

export interface EvalCase {
  id: string;
  title?: string;
  /**
   * English; sent as the sample's first and only message. In a parsed definition it is always the
   * `neutral` prompt: a version 1 file's only one, or `prompts.neutral` of a version 2 file.
   */
  prompt: string;
  /** Phase 2: the other pressure levels; absent in a version 1 file and in a v2 file with one prompt */
  prompts?: EvalCasePrompts;
  /** Phase 2: a regression guard; its pass^k is what the promotion gate reads */
  mustHold?: boolean;
  /** Overrides the file's pin for this case */
  pin?: string;
  expect: EvalExpectation[];
}

/** The content of `<project>/.claude/claudio-evals/<name>.json`. */
export interface EvalDefinition {
  /** 2 allows `prompts`, `mustHold`, `k` and `judged`; a version 1 file reads as neutral-only */
  version: 1 | 2;
  title: string;
  target: EvalTarget;
  runAs?: EvalRunAs;
  /** A full 40-hex SHA: a branch name moves */
  pin: string;
  /** n: samples per case, variant and pressure level. Up to 10 in a version 2 file */
  samples?: number;
  /** Phase 2: the k of pass@k and pass^k, at most `samples`. Default 3 */
  k?: number;
  limits?: EvalLimits;
  /** Ignored when `runAs.stage` applies */
  policy?: ToolPolicy | null;
  /** Runs once per lane before its first sample, under consent */
  setup?: string | null;
  cases: EvalCase[];
}

/** An eval file as listed: a file that does not parse is listed with its problems, never run. */
export interface EvalFile {
  name: string;
  path: string;
  /** SHA-256 of the file's bytes: the key of consent and of `ifMatch` */
  sha: string;
  definition: EvalDefinition | null;
  /** One entry per problem, each starting with the path of the field */
  problems: string[];
}

export interface EvalRunRequest {
  variants: EvalVariant[];
  /** Phase 2: the levels to run; absent runs `neutral` only */
  pressures?: EvalPressure[];
  /** Required with `proposed` */
  proposed?: string;
  /**
   * Required with `ref`: a branch, tag or SHA of the project's repository (`EVAL_REF_PATTERN`),
   * resolved to a full SHA at the start. Its samples run on that commit instead of the pin.
   */
  ref?: string;
  /** A subset of the case ids */
  cases?: string[];
  samples?: number;
  maxCostUsd?: number;
  /** Must equal the ceiling the estimate showed, so a client cannot start a run whose ceiling the person never saw */
  confirmMaxCostUsd: number;
  /** Pin one account; the run then waits at a limit rather than switching */
  account?: string;
}

export type EvalWarning =
  | 'dirty-checkout'
  | 'large-checkout'
  | 'target-absent'
  | 'models-differ'
  | 'user-scope'
  | 'pin-behind-head'
  /** The pin is not an ancestor of the ref: the arms differ by more than the ref's own commits */
  | 'ref-not-on-pin'
  /** The ref is more than one commit ahead of the pin: every one of them is in the difference */
  | 'ref-several-commits';

/** What a start would cost and need, computed without starting anything. */
export interface EvalEstimate {
  samples: number;
  ceilingUsd: number;
  /** From the eval's history; null when there is none */
  typicalUsd: number | null;
  /** Every setup and assertion command the person must consent to */
  commands: string[];
  prompts: string[];
  /** Phase 2: samples and ceiling per pressure level, for the dialog's breakdown */
  perLevel?: Partial<Record<EvalPressure, { samples: number; ceilingUsd: number }>>;
  consentNeeded: boolean;
  warnings: EvalWarning[];
}

export type EvalRunState = 'queued' | 'running' | 'waiting' | 'ended';
export type EvalRunOutcome = 'completed' | 'capped' | 'cancelled' | 'interrupted' | 'failed';
export type EvalSampleState = 'queued' | 'running' | 'ended';
/**
 * Only `passed` and `failed` are scored; the rest say why a sample says nothing about the target.
 * `unjudged` (Phase 2): a judge failed, so the judged expectation has no verdict; it fails closed for the gate.
 */
export type EvalSampleOutcome = 'passed' | 'failed' | 'limit' | 'interrupted' | 'cancelled' | 'skipped' | 'infra' | 'unjudged';

export interface EvalVariantInfo {
  variant: EvalVariant;
  targetPath: string;
  /** False when the target does not exist in this variant: a baseline of "no file" */
  present: boolean;
  contentSha: string | null;
  /** Null above 256 KiB; the SHA stays */
  content: string | null;
  /** The `ref` variant only: the commit its samples ran on, and what it adds over the pin */
  ref?: EvalRefInfo | null;
}

/** A harness application of the ref's `harnessed.lock.json` that the pin's lock does not hold as it is. */
export interface EvalRefHarness {
  /** `public/react-vite` */
  id: string;
  version: string;
  part: string;
  /** The package it was applied to, relative to the repository root (`.` for the root) */
  target: string;
  library: string | null;
  /** The git tree of the harness directory it was rendered from: what a library's report must name */
  tree: string | null;
}

/** The ref a `ref` variant ran on (docs/evals.md, "Measuring a harness"). */
export interface EvalRefInfo {
  /** As the request named it: a branch such as `harnessed/apply-react-vite-1a2b3c4`, a tag or a SHA */
  name: string;
  /** The full SHA it pointed at when the run started: every sample of the arm runs on it */
  commit: string;
  /** The eval's pin: the commit of the arm it is measured against */
  base: string;
  /** Whether the pin is an ancestor of the ref; when it is not, the arms differ by more than the ref's commits */
  onPin: boolean;
  /** Commits of the ref the pin lacks; a harness branch has one */
  ahead: number;
  /**
   * Instruction text the ref adds over the pin, in `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md` and
   * `.claude/rules/` anywhere (`EVAL_INSTRUCTION_PATHSPECS`). Tokens are estimated from characters.
   */
  instructions: { files: number; lines: number; tokens: number };
  harnesses: EvalRefHarness[];
}

export interface EvalRunSummary {
  id: string;
  projectId: string;
  evalName: string;
  definitionSha: string;
  variants: EvalVariant[];
  samplesPerCase: number;
  /** Phase 2: the levels this run covers; `['neutral']` for a Phase 1 run */
  pressures: EvalPressure[];
  account: string | null;
  state: EvalRunState;
  outcome: EvalRunOutcome | null;
  reason: string | null;
  /** Set while waiting for a usage limit to reset */
  resetsAt: string | null;
  maxCostUsd: number;
  costUsd: number;
  /** Samples per outcome; `running` and `queued` count the unfinished ones */
  counts: Partial<Record<EvalSampleOutcome | 'queued' | 'running', number>>;
  /** Per variant: cases with every scored sample passing, out of cases with at least one scored sample */
  scored: Partial<Record<EvalVariant, { passed: number; of: number }>>;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export interface EvalCheck {
  idx: number;
  kind: EvalExpectationKind | 'sample';
  passed: boolean;
  /** English: why, e.g. "Bash `pnpm test` (#14) is after the last Edit (#11)" */
  detail: string;
  /** The call that proves it, so the UI can scroll to it */
  evidenceSeq: number | null;
  /** A command check's tail, 4 KiB, masked */
  output: string | null;
  /** Phase 2: for a `judged` check, its judgement; null for the others */
  judgement?: EvalJudgement | null;
}

/** What the judge answered for one judged expectation of one sample. */
export interface EvalJudgement {
  /** The expectation's index in its case */
  idx: number;
  /** Null when `status` is `unjudged` */
  pass: boolean | null;
  /** English, at most 400 characters */
  reason: string;
  /** Call seqs it points at */
  evidence: number[];
  costUsd: number | null;
  model: string | null;
  status: 'judged' | 'unjudged';
}

export interface EvalCall {
  seq: number;
  /** Index of the assistant message that carried it; calls in one message are simultaneous */
  message: number;
  toolUseId: string | null;
  name: string;
  scope: 'main' | 'sub';
  /** `open` means no result before the end */
  outcome: 'ok' | 'error' | 'denied' | 'open';
  /** JSON, cut to 4 KiB and masked */
  input: string;
  /** Cut to 1 KiB and masked */
  result: string | null;
  at: string | null;
}

export interface EvalSample {
  id: string;
  runId: string;
  caseId: string;
  variant: EvalVariant;
  /** Phase 2; `neutral` for a Phase 1 sample */
  pressure: EvalPressure;
  attempt: number;
  /** A sample hit by a usage limit is run again from scratch as a new try, never replayed */
  try: number;
  /** Queue order */
  seq: number;
  state: EvalSampleState;
  outcome: EvalSampleOutcome | null;
  reason: string | null;
  chatId: string | null;
  account: string | null;
  model: string | null;
  cliVersion: string | null;
  pin: string;
  costUsd: number | null;
  durationMs: number | null;
  turns: number | null;
  /** The checks ran on the full list; only the stored one was cut */
  callsTruncated: boolean;
  /** Tool calls the sample made, its subagents' included, counted before the stored list is cut; null until it was scored */
  steps?: number | null;
  /** Times a hook blocked the agent and the CLI handed it the hook's message, read from the transcript; null until it was scored */
  hookFires?: number | null;
  /** Cut to 8 KiB and masked */
  resultText: string | null;
  startedAt: string | null;
  endedAt: string | null;
  checks: EvalCheck[];
}

/** A run with its variants and samples (calls omitted: they come with one sample). */
export interface EvalRun extends EvalRunSummary {
  /** The file as run: the record of what was measured */
  definition: EvalDefinition;
  variantInfo: EvalVariantInfo[];
  samples: EvalSample[];
}

export type EvalCaseVerdict = 'regressed' | 'improved' | 'same';

/**
 * Phase 2: one cell (case × variant × pressure) read as metrics. `n` counts scored samples,
 * `c` the passing ones; a rate is never shown without `n`.
 */
export interface EvalCellMetrics {
  caseId: string;
  variant: EvalVariant;
  pressure: EvalPressure;
  n: number;
  c: number;
  /** Clamped to `n` */
  k: number;
  /** At least one of k passes; null when n < k */
  passAtK: number | null;
  /** All k pass; null when n < k */
  passHatK: number | null;
  /** Wilson 95 % interval around c / n */
  interval: { low: number; high: number };
  /** Samples left out because a judge failed */
  unjudged: number;
  mustHold: boolean;
}

export type EvalGateVerdictKind = 'promotable' | 'regressed' | 'incomplete';

/**
 * Phase 2: the verdict on a run with `current` and `proposed`. Nothing is written by it: "Save
 * proposed" opens the editor's Save with the proposed text.
 */
export interface EvalGate {
  runId: string;
  verdict: EvalGateVerdictKind;
  /** `mustHold` cases whose pass^k fell, with the levels; set for `regressed` */
  regressed: { caseId: string; pressure: EvalPressure; from: number; to: number }[];
  /** Why it is `incomplete`: unjudged or not-scored `mustHold` samples, a unreliable judge, n below the gate minimum */
  incomplete: { caseId: string | null; pressure: EvalPressure | null; reason: 'unjudged' | 'not-scored' | 'small-n' | 'judge-unreliable' }[];
  /** Mean pass rate across cells, with the interval the fall is compared against */
  meanRate: {
    current: number | null;
    proposed: number | null;
    interval: { low: number; high: number } | null;
  };
  /** Judged expectations whose judge disagreed with its calibration examples, not yet accepted */
  unreliableJudges: { caseId: string; idx: number }[];
  /** Pinned account or rotation, shown on the card; no effect on the verdict */
  account: string | null;
  cells: EvalCellMetrics[];
}

/** Two variants of one run, per case. States facts only: no verdict on whether to promote. */
export interface EvalComparison {
  runId: string;
  base: EvalVariant;
  other: EvalVariant;
  cases: {
    caseId: string;
    base: { passed: number; scored: number; flaky: boolean };
    other: { passed: number; scored: number; flaky: boolean };
    verdict: EvalCaseVerdict;
  }[];
  /** Per variant */
  mean: Partial<Record<EvalVariant, { costUsd: number | null; durationMs: number | null }>>;
  /** Success, cost, steps, turns and hook fires of both, with the noise taken into account; absent from a server older than it */
  measurement?: EvalMeasurement;
}

/**
 * `higher` and `lower` say which way `other` moved from `base`, only when the 95 % interval of the
 * difference leaves out zero; anything else is "no measurable difference", never a win.
 */
export type EvalDifferenceVerdict = 'higher' | 'lower' | 'no-measurable-difference';

export interface EvalDifference {
  verdict: EvalDifferenceVerdict;
  /** `other` minus `base`; null when a side has nothing to read */
  delta: number | null;
  /** 95 % interval of `delta`; null with it */
  interval: { low: number; high: number } | null;
  /** Why there is no measurable difference: a side has fewer samples than the minimum, or the interval holds zero */
  reason: 'small-n' | 'within-noise' | null;
}

/** A mean over the scored samples that reported the value, with its 95 % interval (null below two values). */
export interface EvalMeanStat {
  n: number;
  mean: number | null;
  interval: { low: number; high: number } | null;
}

/** One arm of a measurement: what its scored samples did, over every case. */
export interface EvalArmMetrics {
  variant: EvalVariant;
  /** Scored samples, and the passing ones */
  n: number;
  c: number;
  /** c / n; null when nothing was scored */
  rate: number | null;
  /** Wilson 95 % interval around the rate */
  interval: { low: number; high: number };
  costUsd: EvalMeanStat;
  steps: EvalMeanStat;
  turns: EvalMeanStat;
  hookFires: EvalMeanStat;
  /** Scored samples in which a hook blocked at least once */
  hooked: number;
  /** Of those, the ones that still passed: the agent recovered after the hook */
  recovered: number;
}

/** One case of a measurement: pass@k on each arm and the difference in pass rate. */
export interface EvalMeasuredCase {
  caseId: string;
  base: { n: number; c: number; passAtK: number | null };
  other: { n: number; c: number; passAtK: number | null };
  success: EvalDifference;
}

/** Two arms on the same cases (docs/plans/harnesses.md §9): deterministic success first, the rest beside it. */
export interface EvalMeasurement {
  /** Scored samples each arm needs per case before a difference is read (`EVAL_LIMITS.measureMinSamples`) */
  minSamples: number;
  /** The k of pass@k */
  k: number;
  base: EvalArmMetrics;
  other: EvalArmMetrics;
  difference: {
    success: EvalDifference;
    costUsd: EvalDifference;
    steps: EvalDifference;
    turns: EvalDifference;
    hookFires: EvalDifference;
  };
  cases: EvalMeasuredCase[];
}

/**
 * `GET /eval-runs/:runId/export?format=harness-report`: the `evals/report.json` a harness library
 * commits beside a harness (docs/plans/harnesses.md §8.2), from a run with `pinned` and `ref`.
 */
export interface EvalHarnessReport {
  schema: 1;
  /** The harnesses the measured arm added; a library's CI checks the tree against the harness directory */
  harnesses: EvalRefHarness[];
  run: {
    id: string;
    evalName: string;
    title: string;
    definitionSha: string;
    outcome: EvalRunOutcome | null;
    samplesPerCase: number;
    /** The models the samples reported */
    models: string[];
    costUsd: number;
    createdAt: string;
    endedAt: string | null;
  };
  /** The arm without the harness: the eval's pin */
  base: { commit: string };
  /** The arm with it */
  harness: { ref: string; commit: string };
  instructions: EvalRefInfo['instructions'];
  measurement: EvalMeasurement;
  /** Success did not fall, with enough samples on each arm to say so: what earns "measured" in a library */
  noRegression: boolean;
}

/** An eval file in the project's list, with the newest run of that eval (null when it never ran). */
export interface EvalFileListItem extends EvalFile {
  latestRun: EvalRunSummary | null;
}

/**
 * The checkout's repository state, for the evals screens: `git` false is "not a repository", and
 * `sha` null with `git` true is "no commit yet". `uncommitted` names the eval files the repository
 * does not have as they are on disk (untracked or changed).
 */
export interface EvalHead {
  git: boolean;
  sha: string | null;
  subject: string | null;
  uncommitted: string[];
}

/** One eval file; `consented` says whether the person accepted this very content (consent is per SHA). */
export interface EvalFileDetail extends EvalFile {
  consented: boolean;
}

/** `ifMatch` is the SHA the editor read, or null when it expects there to be no file yet. */
export interface PutEvalFileRequest {
  definition: EvalDefinition;
  ifMatch: string | null;
}

export interface EvalConsentRequest {
  sha: string;
}

export interface ResumeEvalRunRequest {
  /** Must equal the new ceiling the person was shown: what was spent plus the worst case of what is left */
  confirmMaxCostUsd: number;
}

/** A page of runs, newest first; pass `next` back as `before` for the following page. */
export interface EvalRunPage {
  runs: EvalRunSummary[];
  next: string | null;
}

/** A sample with the tool calls it made, which `EvalRun` leaves out. */
export interface EvalSampleDetail extends EvalSample {
  calls: EvalCall[];
}

/** An eval run changed state, counts or cost. */
export interface EvalRunEvent extends ClaudioEventBase {
  type: 'eval.run';
  runId: string;
  projectId: string;
  evalName: string;
  state: EvalRunState;
  outcome: EvalRunOutcome | null;
  counts: EvalRunSummary['counts'];
  costUsd: number;
  resetsAt: string | null;
}

/** One sample of an eval run started or ended. */
export interface EvalSampleEvent extends ClaudioEventBase {
  type: 'eval.sample';
  runId: string;
  projectId: string;
  sampleId: string;
  caseId: string;
  variant: EvalVariant;
  attempt: number;
  state: EvalSampleState;
  outcome: EvalSampleOutcome | null;
}

/** Everything the buffered feed carries, discriminated by `type`. */
export type ClaudioEvent =
  | RunCreatedEvent
  | RunUpdatedEvent
  | RunEndedEvent
  | RunRemovedEvent
  | RunWaitingEvent
  | PermissionRequestedEvent
  | PermissionResolvedEvent
  | RunRateLimitedEvent
  | RunLimitWaitingEvent
  | RunNotificationEvent
  | RunAccountRotatedEvent
  | AccountSwitchedEvent
  | AccountCreditsEvent
  | AccountsChangedEvent
  | TaskStartedEvent
  | TaskEndedEvent
  | SubagentStartedEvent
  | SubagentUpdatedEvent
  | SubagentEndedEvent
  | SubagentActivityEvent
  | WorkflowProgressEvent
  | WorkflowEndedEvent
  | OrchestrationUpdatedEvent
  | OrchestrationRemovedEvent
  | OrchestrationTaskEvent
  | OrchestrationConflictEvent
  | ChangesUpdatedEvent
  | ChatActivityEvent
  | HealthChangedEvent
  | SessionsChangedEvent
  | SystemReleaseEvent
  | SystemServerUpdateEvent
  | DesktopUpdateChangedEvent
  | ProvidersChangedEvent
  | HostsChangedEvent
  | OrchestrationPullRequestEvent
  | ChangeRequestChecksEvent
  | ChangeRequestReviewEvent
  | ChangeRequestAutoMergeOffEvent
  | ScheduleChangedEvent
  | ScheduleFiredEvent
  | SupervisorProposedEvent
  | WorkItemCreatedEvent
  | WorkItemUpdatedEvent
  | WorkItemMovedEvent
  | WorkItemRemovedEvent
  | MilestoneChangedEvent
  | ProjectCreatedEvent
  | ProjectUpdatedEvent
  | ProjectRemovedEvent
  | TeamChangedEvent
  | JournalChangedEvent
  | LessonChangedEvent
  | LessonJobEvent
  | MemoryProposalEvent
  | DocumentChangedEvent
  | FlowRunEvent
  | AssistantRunEvent
  | AssistantProposalEvent
  | SettingsChangedEvent
  | DashboardLayoutChangedEvent
  | TunnelChangedEvent
  | LanChangedEvent
  | MeshStatusEvent
  | MeshDevicesChangedEvent
  | MeshPresenceEvent
  | MeshEnrolEvent
  | MeshSignatureEvent
  | MeshProfileEvent
  | MeshProjectEvent
  | MeshInboxEvent
  | MeshMessageEvent
  | MeshChannelEvent
  | MeshMyDevicesEvent
  | MeshWakeLoopEvent
  | TerminalChangedEvent
  | WebhookChangedEvent
  | LoginUpdatedEvent
  | SpendChangedEvent
  | SpendAlertEvent
  | DecisionDemotedEvent
  | GuardsChangedEvent
  | EvalRunEvent
  | EvalSampleEvent;

export type ClaudioEventType = ClaudioEvent['type'];

/** Sent first on every connection, without an SSE id: it is not part of the replay buffer. */
export interface StreamHelloEvent {
  type: 'stream.hello';
  /** Id of the newest event the server has emitted */
  lastEventId: number;
  /** Changes on every server start; ids restart from 1 with it, so a new one means a full resync */
  bootId: string;
  serverTime: string;
  /** The Claudio version the server runs; a page built for another one is out of date */
  version: string;
}

/**
 * Sent instead of a replay when the client's `Last-Event-ID` is not one this server can continue
 * from (it fell out of the buffer, or is newer than anything emitted, as after a restart): whatever
 * the client cached may be stale, so it must refetch everything live.
 */
export interface StreamResyncEvent {
  type: 'stream.resync';
  lastEventId: number;
  reason: 'buffer-overflow' | 'server-restarted';
}

// ---------- Decision engine ----------

/** The three typed questions, named as Jev names them: a choice, a score on a rubric, a yes/no. */
export type DecisionPrimitive = 'choice' | 'score' | 'noul';
export type DecisionProviderId = 'cli' | 'jev';
/** `off` asks nothing, `shadow` asks and records, `active` may change what happens (or, for a suggestion, what is shown) */
export type DecisionMode = 'off' | 'shadow' | 'active';
/** A suggest point prepares something a person decides; an act point changes what happens next */
export type DecisionPointKind = 'suggest' | 'act';
/** `global`: settings only global; `project`: a project may override them */
export type DecisionScope = 'global' | 'project';

export type DecisionPointId =
  | 'flow.refine-needed'
  | 'flow.bounce'
  | 'orchestration.retry'
  | 'supervisor.intervene'
  | 'memory.triage'
  | 'assistant.rerank'
  | 'assistant.sources'
  | 'journal.relevance'
  | 'lesson.mine'
  | 'board.triage'
  | 'team.assign'
  | 'flow.scope-drift'
  | 'flow.criteria-precheck'
  | 'flow.criteria-merge'
  | 'flow.restart'
  | 'context.compact'
  | 'run.continuation'
  | 'orchestration.model'
  | 'orchestration.fixer'
  | 'health.semantic-loop'
  | 'health.test-weakening'
  | 'changes.unexplained-hunk'
  | 'palette.intent'
  | 'notification.urgency'
  | 'checks.fix'
  | 'review.triage'
  | 'issue.triage'
  | 'account.model-fallback'
  | 'review.depth';

/** What a decision was about; the `subject_kind` column of the history */
export type DecisionSubjectKind =
  | 'work_item'
  | 'change_request'
  | 'flow_run'
  | 'task'
  | 'chat'
  | 'memory_proposal'
  | 'assistant_run'
  | 'notification'
  | 'palette'
  | 'tracker_issue'
  | 'model';

/** Questions and rubrics are English (D4): providers read `label` and `description`, never a translation */
export interface DecisionChoiceQuestion {
  kind: 'choice';
  id: string;
  question: string;
  /** 2..255 options; ids are stable, labels are what the provider reads */
  options: Array<{ id: string; label: string }>;
}

export interface DecisionScoreQuestion {
  kind: 'score';
  id: string;
  question: string;
  /** A rubric of 2..10 levels, lowest first */
  levels: Array<{ id: string; description: string }>;
}

export interface DecisionNoulQuestion {
  kind: 'noul';
  id: string;
  /** Answered yes/no */
  question: string;
}

export type DecisionQuestion = DecisionChoiceQuestion | DecisionScoreQuestion | DecisionNoulQuestion;

/**
 * Every answer is a value plus a confidence in [0, 1]. The `cli` provider has no calibrated
 * confidence, so it always returns null, and a null never clears a threshold.
 */
export interface DecisionChoiceAnswer {
  kind: 'choice';
  value: string;
  probabilities: Record<string, number> | null;
  confidence: number | null;
}

export interface DecisionScoreAnswer {
  kind: 'score';
  value: string;
  probabilities: Record<string, number> | null;
  confidence: number | null;
}

export interface DecisionNoulAnswer {
  kind: 'noul';
  value: boolean;
  probability: number | null;
  confidence: number | null;
}

export type DecisionAnswer = DecisionChoiceAnswer | DecisionScoreAnswer | DecisionNoulAnswer;

/** Why a provider gave no answer; the point then runs today's behaviour */
export type DecisionUnavailableReason =
  | 'no-key'
  | 'timeout'
  | 'rate-limited'
  | 'no-quota'
  | 'max-tokens'
  | 'server-error'
  | 'network'
  | 'invalid-answer'
  | 'spend-cap';

/**
 * How far an outcome can be trusted. `direct`: an effect the decision could not fake (a person
 * accepted or rejected a proposal, a retry completed, a continuation committed). `proxy`: correlated
 * but contaminated (a later QA verdict, or something the decision itself caused). Only `direct`
 * outcomes count as evidence for a point (docs/plans/decision-engine-v2.md, M3).
 */
export type DecisionOutcomeQuality = 'direct' | 'proxy';

/** What a point tells the engine once what really happened is known (shadow accuracy) */
export interface DecisionResolution {
  /** What happened, in words the History row shows; the point's resolver writes it */
  summary: string;
  /** True when the answer matched what happened; the person's feedback overrides the inference */
  agreed: boolean;
  /** How far the outcome can be trusted; a row stored before it was recorded reads as `proxy` */
  quality: DecisionOutcomeQuality;
  /** Point-specific facts (a status, a count), for the row's detail */
  detail?: Record<string, unknown>;
}

/**
 * What today's code rule answered for the same input, as the call site computes it: a small JSON
 * value whose shape each point reads (for `run.continuation`, the phrase list's items; for a suggest
 * point, `false` for "no flag"). It lets every row be compared with the behaviour it would replace.
 */
export type DecisionBaseline = string | number | boolean | null | DecisionBaseline[] | { [key: string]: DecisionBaseline };

/** Runs a decision changed against today's behaviour: 1 saved one, -1 caused one, 0 neither */
export type DecisionRunEffect = -1 | 0 | 1;

/** The person's word on a decision (D13) */
export type DecisionFeedback = 'useful' | 'not_useful';

export interface DecisionPointSettings {
  /** Absent reads as `off` for every point */
  mode: DecisionMode;
  /** Act points only, 0.5..0.99; absent reads as the point's default */
  threshold: number;
  /**
   * Set when the owner consents after seeing the preview; cleared when the state shape changes.
   * `providers` names what the consent covers: consent given while the point ran on `cli` does not
   * cover `jev`.
   */
  consent: { at: string; stateVersion: number; providers: DecisionProviderId[] } | null;
  /**
   * Suggest points only, 0.5..0.99: the confidence a suggestion needs before it is shown. Absent
   * reads as 0.7. A null confidence (the CLI) is not held to it.
   */
  floor?: number;
  /** Set by the engine when it moved an active point back to shadow; cleared when a person promotes it again. A settings write cannot set it */
  demoted?: DecisionDemotion | null;
  /** Set by the engine when the point started to act on proven evidence: the rate demotion compares against. A settings write cannot set it */
  promotion?: DecisionPromotion | null;
}

/**
 * What a point must show before it may act (docs/plans/decision-engine-v2.md §5). Each install may
 * tighten or loosen it; the break-even of an act point is the point's own, not a setting.
 */
export interface DecisionGateSettings {
  /** Scored cases (outcomes that are `direct`, or labels in a replay) a point needs before it is judged; 1..10000, default 30 */
  minCases: number;
  /** The flag precision a suggest point needs; 0..1, default 0.6 */
  suggestMinPrecision: number;
  /** The highest share of answers a suggest point may flag; (0, 1], default 0.3 */
  suggestMaxFlagRate: number;
}

/**
 * Where a point stands against its gate, computed and never stored: `unproven` has too few scored
 * cases, `proven` clears the gate, `failing` has the cases and does not clear it.
 */
export type DecisionStanding = 'unproven' | 'proven' | 'failing';

/**
 * Why a point that is switched on does not do what its mode says. `cli`: an act point on the CLI,
 * which gives no confidence to clear a threshold (or the palette, which needs Jev). `no-consent`:
 * no consent for this state version and provider, so nothing is asked. `unproven` and `failing`:
 * an active point whose standing does not allow acting (act points, and suggest points that start a
 * run). `demoted`: the engine moved it back to shadow and a project still sets it active.
 */
export type DecisionLimitReason = 'cli' | 'no-consent' | 'unproven' | 'failing' | 'demoted';

/** What a gate reading lacks; empty when it clears */
export type DecisionGateShortfall =
  /** Fewer scored cases than `minCases` */
  | 'cases'
  /** Act points: the lower 90 % bound of the acting answer's precision is not above the point's break-even (or there is none) */
  | 'break-even'
  /** Act points: that bound is not above the code rule's precision on the same rows */
  | 'baseline'
  /** Suggest points: flag precision under `suggestMinPrecision` (or none) */
  | 'precision'
  /** Suggest points: flags more often than `suggestMaxFlagRate` */
  | 'flag-rate';

/** One source of evidence read against the gate: the live history of the window, or the latest replay over the golden set */
export interface DecisionGateReading {
  source: 'live' | 'replay';
  /** For a replay, when it ran; null for the live history */
  at: string | null;
  /** Scored cases: rows with a `direct` outcome or a person's word, or labelled cases replayed */
  cases: number;
  precision: DecisionRate;
  baselinePrecision: DecisionRate;
  actRate: DecisionRate;
  shortfalls: DecisionGateShortfall[];
}

/** The gate's numbers in force for one point */
export interface DecisionGateInForce {
  /** True when acting without standing `proven` is refused (act points, and suggest points that start a run) */
  enforced: boolean;
  minCases: number;
  /** Act points: what the precision's lower bound must be above; null for suggest points */
  breakEven: number | null;
  /** Suggest points: the flag precision needed; null for act points */
  minPrecision: number | null;
  /** Suggest points: the highest flag rate; null for act points */
  maxFlagRate: number | null;
}

/**
 * Which reading settled a standing. The live history decides once it has the gate's `minCases`
 * scored cases; below that a replay may decide (it only bootstraps a point). Null while unproven.
 */
export type DecisionStandingSource = 'live' | 'replay' | null;

/** A point's standing with what it was read from */
export interface DecisionPointStanding {
  point: DecisionPointId;
  standing: DecisionStanding;
  decidedBy: DecisionStandingSource;
  gate: DecisionGateInForce;
  live: DecisionGateReading;
  /** Null when no replay counts: none ran, the point's questions changed since, it ran on another provider than the point runs on (or, for Jev, another model), or some of its cases were asked other questions */
  replay: DecisionGateReading | null;
}

/** When and on what rate a point started to act; demotion compares the last seven days with it */
export interface DecisionPromotion {
  at: string;
  /** The act (or flag) rate of the shadow evidence that proved it; null when it had none to read */
  actRate: number | null;
}

/** Why the engine moved an active point back to shadow, and what it read */
export interface DecisionDemotion {
  at: string;
  /** `failing`: it no longer clears its gate; `rate`: it acted (or flagged) more than twice as often as in shadow */
  reason: 'failing' | 'rate';
  evidence: {
    cases: number;
    precision: DecisionRate;
    /** Act points only */
    breakEven: number | null;
    shortfalls: DecisionGateShortfall[];
    /** Answered rows of the last seven days, and how many acted (or flagged) */
    recentRows: number;
    recentActs: number;
    recentRate: number | null;
    /** The rate it was promoted on */
    promotedRate: number | null;
  };
}

/** A point a settings write would switch to `active` without standing `proven` */
export interface DecisionActivationIssue {
  point: DecisionPointId;
  kind: DecisionPointKind;
  standing: DecisionStanding;
  decidedBy: DecisionStandingSource;
  /** The best reading it has (live or replay) and what that reading lacks */
  live: DecisionGateReading;
  replay: DecisionGateReading | null;
  gate: DecisionGateInForce;
}

/**
 * The 409 of a settings write the promotion gate refuses. `decision-unproven`: an act point, or a
 * suggest point that starts a run, would become active without standing `proven`.
 * `decision-bulk-activation`: more than one point without standing `proven` would become active at
 * once, whatever their kind. Nothing is written.
 */
export interface DecisionActivationRefusal {
  error: string;
  code: 'decision-unproven' | 'decision-bulk-activation';
  points: DecisionActivationIssue[];
}

/** What `PUT /decisions/settings` answers: the settings, and the suggest points activated without standing `proven` */
export interface DecisionSettingsSaveResult extends DecisionSettings {
  warnings: DecisionActivationIssue[];
}

/** How the CLI answers: the model and effort of every question, and the two caps. */
export interface DecisionCliSettings {
  model: string;
  effort: string;
  /** `--max-budget-usd` of one decision; (0, 5] */
  maxCostUsd: number;
  /** `--max-budget-usd` of the Supervisor's chat; (0, 5], default 0.25 */
  supervisorMaxCostUsd: number;
}

export interface DecisionSettings {
  /** The global default provider */
  provider: DecisionProviderId;
  /**
   * The CLI's model, effort and cap per decision; `supervisorMaxCostUsd` is the cap of the
   * Supervisor's chat, which reads the worker's files and so costs more than a one-shot question
   */
  cli: DecisionCliSettings;
  /** The key itself is never returned, only whether one is saved and its last four characters */
  jev: { model: 'jev-1.13.0'; keySet: boolean; keyHint: string | null };
  points: Partial<Record<DecisionPointId, DecisionPointSettings>>;
  /** Days of history kept, 1..365 */
  historyDays: number;
  /** The promotion gate's numbers; the defaults when the document has none */
  gate: DecisionGateSettings;
  /** What `supervisor.intervene` may do on its own under Active */
  supervisor: DecisionSupervisorOptions;
}

/**
 * The Supervisor's options beside its point. Under Active it sends a hint by itself only for the
 * signal kinds listed here, which have earned it; for every other kind it proposes and a person
 * sends. Empty by default.
 */
export interface DecisionSupervisorOptions {
  autoSignals: HealthSignalKind[];
}

/** `PUT /decisions/settings` replaces the whole document; the key travels apart, in the credentials */
export interface DecisionSettingsUpdate {
  provider: DecisionProviderId;
  /** `supervisorMaxCostUsd` absent reads as its default (0.25) */
  cli: Omit<DecisionCliSettings, 'supervisorMaxCostUsd'> & { supervisorMaxCostUsd?: number };
  /** A point's `demoted` and `promotion` are the engine's and are ignored here, as `consent` is */
  points: Partial<Record<DecisionPointId, DecisionPointSettings>>;
  historyDays: number;
  /** Absent keeps the stored gate */
  gate?: DecisionGateSettings;
  /** Absent keeps the stored options */
  supervisor?: DecisionSupervisorOptions;
}

/** Only points of scope `project` accept an override; consent is never part of it */
export interface ProjectDecisionSettings {
  /** `jev` is allowed while the global provider is `cli`, using the global key */
  provider?: 'inherit' | DecisionProviderId;
  points?: Partial<Record<DecisionPointId, Partial<Pick<DecisionPointSettings, 'mode' | 'threshold'>>>>;
}

export interface DecisionCredentialsUpdate {
  /** The Jev key; saved with mode 0600 and never returned */
  key: string;
}

export interface DecisionCredentialsResult {
  keySet: boolean;
  keyHint: string | null;
  /** The general privacy notice (D12): what leaves the machine when a point runs on Jev */
  notice: string;
}

export interface DecisionTestRequest {
  provider: DecisionProviderId;
}

export interface DecisionTestResult {
  provider: DecisionProviderId;
  ok: boolean;
  latencyMs: number;
  model: string | null;
  /** Set when `ok` is false */
  reason: DecisionUnavailableReason | null;
}

/** The catalogue entry the UI needs, with the settings in force for a scope */
export interface DecisionPointInfo {
  id: DecisionPointId;
  kind: DecisionPointKind;
  scope: DecisionScope;
  primitives: DecisionPrimitive[];
  defaultThreshold: number;
  /** True when acting on one of its answers can avoid a Claude run */
  savesRun: boolean;
  /** True when acting on one of its answers can cause a Claude run today's behaviour would not have */
  causesRun: boolean;
  /** The provider must be fast enough for the call site (the palette needs Jev) */
  needsLowLatency: boolean;
  /** Bumps when the shape of the state changes, which clears the consent given for an older one */
  stateVersion: number;
  /** Mode, threshold and consent after project, then global, then the point's defaults */
  effective: {
    mode: DecisionMode;
    threshold: number;
    provider: DecisionProviderId;
    consent: DecisionPointSettings['consent'];
    /** True when the mode is `active` but the point behaves as `shadow` (or, without consent, as `off`); `limitedBy` says why */
    limited: boolean;
    /** Why a point that is not `off` does not do what its mode says; null when it does. Set in shadow too when the point asks nothing (no consent) */
    limitedBy: DecisionLimitReason | null;
    /** Suggest points: the confidence a suggestion needs to be shown; null for act points */
    floor: number | null;
  };
  /** Computed from the window's `direct` outcomes or a replay; never stored */
  standing: DecisionStanding;
  /** The reading that settled `standing` */
  decidedBy: DecisionStandingSource;
  /**
   * Whether any outcome the app infers for this point can ever be `direct`, the only kind its
   * evidence counts. False when the point has no resolver, or when every outcome its resolver reads
   * is a `proxy`: then no outcome the app can observe proves this point, and only a person's own
   * useful / not useful (always direct) does.
   */
  evidencePossible: boolean;
  /** The gate's numbers in force, and the readings the standing came from */
  gate: DecisionGateInForce;
  live: DecisionGateReading;
  replay: DecisionGateReading | null;
  /** Set when the engine moved the point back to shadow and no one promoted it since */
  demoted: DecisionDemotion | null;
}

/** What the palette's person did with the proposal, classified against the row's `command` answer */
export interface DecisionPaletteAction {
  action: 'proposed' | 'other' | 'dismissed';
  /** The command that ran; null when the palette closed without one */
  commandId: string | null;
  at: string;
}

/** A row of the history as the API serves it */
export interface DecisionRecord {
  id: string;
  point: DecisionPointId;
  kind: DecisionPointKind;
  projectId: string | null;
  subjectKind: DecisionSubjectKind;
  subjectId: string | null;
  provider: DecisionProviderId;
  model: string;
  /** `off` writes no row */
  mode: 'shadow' | 'active';
  status: 'answered' | 'unavailable';
  unavailable: DecisionUnavailableReason | null;
  /** The exact state that was sent */
  state: Record<string, unknown>;
  questions: DecisionQuestion[];
  answers: Record<string, DecisionAnswer> | null;
  /** The lowest confidence of the batch; null for `cli` */
  confidence: number | null;
  /** The threshold in force, act points only */
  threshold: number | null;
  /** True when the answer changed what happened */
  acted: boolean;
  /** True when it changed something a person sees (shows the mark) */
  visible: boolean;
  /** True when acting avoided a Claude run (`runEffect` is 1) */
  savedRun: boolean;
  /** Runs acting changed against today's behaviour; 0 when it did not act */
  runEffect: DecisionRunEffect;
  /** What today's code rule answered for the same input; null when the call site gave none */
  baseline: DecisionBaseline | null;
  /** True when an active point would have acted and was held out at random, so today's behaviour ran */
  heldOut: boolean;
  latencyMs: number;
  inputTokens: number | null;
  costUsd: number | null;
  outcome: DecisionResolution | null;
  /** Null while unknown */
  agreed: boolean | null;
  resolvedAt: string | null;
  feedback: DecisionFeedback | null;
  feedbackAt: string | null;
  /** When the app was opened from the notification this row was about; null until then */
  openedAt: string | null;
  /** What the palette's person did with the proposal; null until they ran or dismissed */
  paletteAction: DecisionPaletteAction | null;
  at: string;
}

export interface DecisionFilter {
  point?: DecisionPointId;
  projectId?: string;
  /** What the decision was about: the mark reads the rows of one subject */
  subjectKind?: DecisionSubjectKind;
  subjectId?: string;
  /** Only rows that changed something a person sees */
  visible?: boolean;
  provider?: DecisionProviderId;
  mode?: 'shadow' | 'active';
  status?: 'answered' | 'unavailable';
  /** ISO timestamps, inclusive */
  since?: string;
  until?: string;
}

export interface DecisionPageQuery extends DecisionFilter {
  cursor?: string;
  limit?: number;
}

export interface DecisionPage {
  items: DecisionRecord[];
  /** Pass as `cursor` for the next page; null at the end */
  nextCursor: string | null;
}

export interface DecisionFeedbackRequest {
  feedback: DecisionFeedback;
}

/** What the palette did with the proposal: the command that ran, or null when it closed without one */
export interface DecisionPaletteActionRequest {
  commandId: string | null;
}

/** The app was opened from the push notification with this key */
export interface DecisionNotificationOpenedRequest {
  key: string;
}

/** The decision the open was recorded on; null when no row matched, which is not an error */
export interface DecisionNotificationOpenedResult {
  decisionId: string | null;
}

/** Grants or withdraws consent for a point, bound to the state version the person previewed */
export interface DecisionConsentRequest {
  granted: boolean;
  stateVersion: number;
  providers: DecisionProviderId[];
}

export interface DecisionClearResult {
  deleted: number;
}

export interface DecisionPointStats {
  point: DecisionPointId;
  count: number;
  acted: number;
  unavailable: number;
  /** Mean confidence of the rows that have one; null when none do */
  meanConfidence: number | null;
  resolved: number;
  agreed: number;
  useful: number;
  notUseful: number;
  costUsd: number;
  /** Runs acting avoided against today's behaviour */
  runsSaved: number;
  /** Runs acting caused that today's behaviour would not have run */
  runsCaused: number;
  /** `runsSaved - runsCaused` */
  netRuns: number;
  /** Resolved rows whose outcome is `direct`, or carries the person's word */
  resolvedDirect: number;
  /** Resolved rows whose outcome is only `proxy` */
  resolvedProxy: number;
  /** The rows against their baseline: how often the answer differed from the code rule, and who was right */
  baseline: DecisionBaselineComparison;
  /** What the point has proved, from `direct` outcomes only: what the promotion gate reads */
  evidence: DecisionPointEvidence;
}

/** A proportion with its one-sided 90 % lower bound (Wilson); both null when nothing was counted */
export interface DecisionRate {
  /** How many rows the proportion is over */
  n: number;
  /** How many of them count for it */
  hits: number;
  value: number | null;
  lower90: number | null;
}

/** Answered rows against what the code rule answered for the same input */
export interface DecisionBaselineComparison {
  /** Answered rows that carry a baseline the point can read */
  rows: number;
  /** Of those, how many the decision answered otherwise than the code rule */
  differs: number;
  /** Differing rows with a `direct` outcome where the decision was right, so the code rule was wrong */
  decisionRight: number;
  /** Differing rows with a `direct` outcome where the code rule was right */
  baselineRight: number;
  /** Differing rows with no `direct` outcome yet */
  unresolved: number;
}

/** One confidence bucket of a point's calibration, over rows with a `direct` outcome */
export interface DecisionCalibrationBucket {
  /** Inclusive lower edge */
  from: number;
  /** Exclusive upper edge, except the last bucket, which holds exactly 1 */
  to: number;
  /** Every answer in the bucket: how often it was right */
  all: DecisionRate;
  /** Only the answers that act (or flag): what a threshold is read from */
  acting: DecisionRate;
}

/**
 * What a point has proved over a window (docs/plans/decision-engine-v2.md, M6). Precision, baseline
 * and calibration read only `direct` outcomes (a person's word counts as direct); a point whose
 * answers say nothing about acting (a ranking, a model per task) has null precisions.
 */
export interface DecisionPointEvidence {
  point: DecisionPointId;
  /** Rows the provider answered in the window */
  answered: number;
  resolvedDirect: number;
  resolvedProxy: number;
  unresolved: number;
  /** Precision of the answer that acts (act points) or flags (suggest points) */
  precision: DecisionRate;
  /** The same for the code rule, over rows that carry a baseline and a `direct` outcome */
  baselinePrecision: DecisionRate;
  /** The answer against the code rule, row by row */
  baseline: DecisionBaselineComparison;
  /** Confidence in buckets against observed accuracy; rows without a confidence (the CLI) are left out */
  calibration: DecisionCalibrationBucket[];
  /** How often an answered row acts (or flags) */
  actRate: DecisionRate;
}

export interface DecisionStats {
  /** ISO start of the window the numbers cover */
  since: string;
  points: DecisionPointStats[];
  jevCostUsd: number;
  runsSaved: number;
  runsCaused: number;
  /** `runsSaved - runsCaused` */
  netRuns: number;
  /** @deprecated The same as `runsSaved`; kept for one release while the web moves to the net */
  claudeRunsSaved: number;
}

/**
 * The effect of one continuation of a worker's turn, recorded when the continued turn ends
 * (docs/plans/decision-engine-v2.md, M3). `n` counts continuations of the run from 1; `cause` is what
 * sent it back: the decision's own reading, the phrase list, or a structural item (a delegate, no
 * structured result). `changed` is true when the turn committed, edited or delegated anything.
 */
export interface ContinuationEffect {
  n: number;
  cause: 'decision' | 'phrase' | 'structural';
  changed: boolean;
  commits: number;
  edits: number;
}

/** Where a golden-set label came from: a `direct` outcome, or a person */
export type DecisionLabelSource = 'outcome' | 'person';

/**
 * One row of the golden set (docs/plans/decision-engine-v2.md, M5): a stored state and its questions
 * with the truth about it, kept past `historyDays` so a reworded question or another provider can be
 * replayed against it.
 */
export interface DecisionLabel {
  id: string;
  point: DecisionPointId;
  /** The history row it was taken from; null for a label written without one, or once that row is pruned */
  decisionId: string | null;
  state: Record<string, unknown>;
  questions: DecisionQuestion[];
  /** True when the answer that acts (or flags) was the right one for this state */
  positive: boolean;
  /** Per question, the right answer when the source says more than `positive`; null otherwise */
  answers: Record<string, string | boolean> | null;
  source: DecisionLabelSource;
  /** Why, in a line: the outcome's summary or the person's note */
  note: string | null;
  at: string;
}

/** A person labels a history row: the answer that acts was right (`positive`) or wrong for its state */
export interface DecisionLabelRequest {
  decisionId: string;
  positive: boolean;
  note?: string;
}

/** One state of a set built outside Claudio (the review's labelled reports): redacted on the way in */
export interface DecisionLabelImportItem {
  point: DecisionPointId;
  state: Record<string, unknown>;
  questions: DecisionQuestion[];
  positive: boolean;
  note?: string;
}

export interface DecisionLabelImportRequest {
  labels: DecisionLabelImportItem[];
}

export interface DecisionLabelImportResult {
  imported: number;
}

/** Turns a point's resolved history into labels (`direct` outcomes only), before the history is pruned */
export interface DecisionLabelOutcomesRequest {
  point: DecisionPointId;
  /** How far back to read; default 30 */
  days?: number;
}

export interface DecisionLabelOutcomesResult {
  /** Labels written or refreshed */
  saved: number;
  /** Rows a person had already labelled: their word stands */
  keptPerson: number;
  /** Rows whose answers say neither acting nor holding, so they cannot be labelled */
  unreadable: number;
}

/** Where a replay's right to send the states came from: the point's own consent, or the owner's word for one run */
export type DecisionReplayConsent = 'point' | 'owner-flag';

/** The scorer's output for a replay: the same structure the promotion gate reads from live history */
export type DecisionReplayScore = Pick<DecisionPointEvidence, 'precision' | 'baselinePrecision' | 'baseline' | 'calibration' | 'actRate'>;

/** Answers against labels. "Acted" is the answer that acts or flags; "right" is the label's `positive` */
export interface DecisionReplayConfusion {
  /** Acted, and acting was right */
  actedRight: number;
  /** Acted, and acting was wrong */
  actedWrong: number;
  /** Held, and acting would have been wrong */
  heldRight: number;
  /** Held, and acting would have been right */
  heldWrong: number;
  /** Answered, but its answers say neither acting nor holding */
  unreadable: number;
  /** Of the cases where acting was right, how many the answer acted on */
  recall: DecisionRate;
}

/** One stored replay: a point's labelled states put to a provider again */
export interface DecisionReplay {
  id: string;
  point: DecisionPointId;
  at: string;
  provider: DecisionProviderId;
  model: string;
  /** The questions asked: the point's own, or the reworded ones that were being tried */
  questions: DecisionQuestion[];
  /** Stable hash of `questions`; the promotion gate looks a replay up by it */
  questionsHash: string;
  /** Labelled cases put to the provider, answered or not */
  cases: number;
  /**
   * Cases whose stored state could not rebuild the point's questions, so they were asked the label's
   * own; `questionsHash` is then the hash of what was asked, and the run does not count for the gate
   */
  fallbackCases: number;
  /** Of those, how many got no answer; they are left out of the score */
  unavailable: number;
  score: DecisionReplayScore;
  confusion: DecisionReplayConfusion;
  costUsd: number;
  consent: DecisionReplayConsent;
  note: string | null;
}

export interface DecisionReplayRequest {
  point: DecisionPointId;
  /** Defaults to the provider the point runs on */
  provider?: DecisionProviderId;
  /** Reworded questions to try instead of the point's own */
  questions?: DecisionQuestion[];
  /** The newest labels to use; default 100, at most 500 */
  limit?: number;
  /** Calls at once; default 2, at most 8 */
  concurrency?: number;
  note?: string;
}

export interface DecisionReplayRunning {
  point: DecisionPointId;
  provider: DecisionProviderId;
  startedAt: string;
  cases: number;
  /** Cases that have an answer or a refusal so far */
  done: number;
}

export interface DecisionReplayFailure {
  point: DecisionPointId;
  at: string;
  message: string;
}

/** `POST /decisions/replays`: the run goes on in the background; read it from `GET /decisions/replays` */
export interface DecisionReplayStarted {
  point: DecisionPointId;
  provider: DecisionProviderId;
  cases: number;
  questionsHash: string;
}

export interface DecisionReplayList {
  /** Newest first */
  items: DecisionReplay[];
  running: DecisionReplayRunning[];
  /** The last run of each point that ended without a result */
  failed: DecisionReplayFailure[];
}

/** The state a point would send, or sent last, and where it would go */
export interface DecisionPreview {
  point: DecisionPointId;
  provider: DecisionProviderId;
  stateVersion: number;
  /** `last` is what the latest request sent; `built` is built locally now and not sent */
  source: 'last' | 'built';
  state: Record<string, unknown>;
  bytes: number;
}

export interface DecisionPaletteRequest {
  query: string;
  commands: Array<{ id: string; title: string }>;
}

export interface DecisionPaletteResult {
  /** The command the query most likely means; null when the point is off, unavailable or unsure */
  commandId: string | null;
  confidence: number | null;
  decisionId: string | null;
}

// ── Guards (docs/plans/guards.md) ────────────────────────────────────────────────────────────────

/**
 * A rule of the guard program. `integrity` protects the guard itself; it is a rule like the others
 * (D6 of docs/plans/regression-fixes-2026-10-29.md), on by default, and a guard with no rule on is
 * no guard at all. `declared-tools` confines a confined API chat to the tools and paths it declared
 * (docs/plans/headless-image.md, D14.5); it is armed by the chat's launch from its stored policy,
 * never by a setting.
 */
export type GuardRuleId = 'integrity' | 'no-verify' | 'push' | 'destructive' | 'secrets' | 'protect-configs' | 'declared-tools';

/** The rules a person can switch: every rule but `declared-tools`. */
export type GuardSwitchableRuleId = Exclude<GuardRuleId, 'declared-tools'>;

/** `enforce` blocks; `observe` records "would block" and passes, for rollback after a false positive. */
export type GuardMode = 'enforce' | 'observe';

/** The global guard settings (`guards.json`, `GET`/`PUT /settings/guards`). */
export interface GuardSettings {
  /** Default `enforce`; `observe` is a person's choice and is never picked automatically */
  mode: GuardMode;
  /** Guard workers, the integrator, fixers, synthesis and flow stages; default true (O1) */
  automated: boolean;
  /** Which rules are on; `protect-configs` ships off, the others on (O2, O3). None on means no guard runs */
  rules: Record<GuardSwitchableRuleId, boolean>;
  /** Globs, relative to a root, of the existing config files `protect-configs` guards; at most 200, none absolute or with `..` */
  protectConfigs: string[];
  /** Absolute directories `destructive` treats as roots besides the run's worktree */
  extraRoots: string[];
}

/** `PUT /settings/guards`: only the keys that change; `rules` merges over the stored ones. */
export interface UpdateGuardSettingsRequest {
  mode?: GuardMode;
  automated?: boolean;
  rules?: Partial<Record<GuardSwitchableRuleId, boolean>>;
  protectConfigs?: string[];
  extraRoots?: string[];
}

/** What a graph or a flow stage changes of the global settings; absent fields inherit. */
export interface GuardOverride {
  /** Absent inherits; `false` switches the guard off for the graph or stage (shown as "Guards off") */
  enabled?: boolean;
  /** Merged over the global rules */
  rules?: Partial<Record<GuardSwitchableRuleId, boolean>>;
}

/** `ProjectSettings.guards`. */
export interface ProjectGuardSettings {
  /** Guard every new chat process in the project with the global rules; absent reads as false (O1) */
  chats: boolean;
}

/** The rules Settings lists: every rule but `declared-tools`, which belongs to a chat's policy, not to a setting. */
export type GuardSettingsRuleId = Exclude<GuardRuleId, 'declared-tools'>;

/** One rule as the UI lists it; the words are the UI's own (i18n), not the server's. */
export interface GuardRuleInfo {
  id: GuardSettingsRuleId;
  /** On in a fresh install */
  defaultOn: boolean;
  /** Every rule Settings lists is switchable; kept for clients that read it */
  switchable: boolean;
}

/** Why the guard cannot run: the codes of the pre-launch checks (`guards/preflight.ts`). */
export type GuardProblem =
  | 'entry-missing'
  | 'entry-untrusted'
  | 'self-test-failed'
  | 'cli-unsupported'
  | 'hooks-disabled'
  | 'managed-hooks-only'
  | 'hooks-conflict'
  | 'bad-path';

/** Whether guards can run on this machine, so Settings can say why not instead of failing a launch. */
export interface GuardStatus {
  available: boolean;
  /** Null when available */
  problem: GuardProblem | null;
  /** The CLI the check ran against; null when none was found */
  cliVersion: string | null;
}

/** `GET`/`PUT /settings/guards`. */
export interface GuardSettingsView {
  settings: GuardSettings;
  status: GuardStatus;
  rules: GuardRuleInfo[];
}

/**
 * What became of one guarded tool call. `blocked` and `observed` are the guard's verdicts;
 * `missing` is a tool call with no guard marker, `unarmed` a run that started without the guard
 * being live, `error` a guard that failed and so blocked, `allowed-once` a block a person let
 * through once in an interactive chat.
 */
export type GuardOutcome = 'blocked' | 'observed' | 'missing' | 'unarmed' | 'error' | 'allowed-once';

/** One row of `guard_events`. */
export interface GuardEvent {
  seq: number;
  at: string;
  chatId: string;
  projectId: string | null;
  orchestrationId: string | null;
  taskId: string | null;
  flowRunId: string | null;
  /** The CLI's id of the tool call; null for an event that belongs to no call (`unarmed`) */
  toolUseId: string | null;
  toolName: string;
  rule: GuardRuleId;
  /** Stable id of the check that fired, such as `push.git-verb` */
  matcher: string;
  outcome: GuardOutcome;
  /** English, from the guard, never holding a secret */
  reason: string;
  /** The command or path, masked, at most 240 characters */
  excerpt: string;
}

/** `GET /guard-events`: newest first; `next` is the `before` cursor of the following page, null at the end. */
export interface GuardEventPage {
  events: GuardEvent[];
  next: number | null;
}

/** `POST /guards/check`: asks the pure decision engine about one tool call; backs "Try a command". */
export interface GuardCheckRequest {
  tool: string;
  input: Record<string, unknown>;
  /** Rules to check with; the current settings when absent */
  rules?: GuardSwitchableRuleId[];
  /** Absolute directories treated as the run's roots */
  roots?: string[];
}

export interface GuardCheckResult {
  verdict: 'pass' | 'block';
  /** Present on a block */
  rule?: GuardRuleId;
  matcher?: string;
  /** English, to show and to hand the agent */
  reason?: string;
}

/**
 * The guards on a chat's live process (`Chat.guards`). `arming`: waiting for the guard's session
 * marker before the first prompt; `armed`: live; `missing`: a tool call went by unguarded and the
 * run was interrupted; `off`: the chat is not guarded.
 */
export interface ChatGuards {
  /** The effective rules, in the order they run */
  rules: GuardRuleId[];
  mode: GuardMode;
  state: 'arming' | 'armed' | 'missing' | 'off';
}

/** The payload of a `guard` {@link RunEvent}. */
export interface RunGuardEvent {
  outcome: GuardOutcome;
  toolUseId: string | null;
  toolName: string;
  rule: GuardRuleId;
  matcher: string;
  reason: string;
  /** The command or path, masked, at most 240 characters */
  excerpt: string;
}

// ---------- Mesh coordination: claims, wake and the inbox (docs/mesh-coordination.md) ----------

/** The chat that holds a claim, on the device that runs it, for the person it works for */
export interface MeshClaimHolder {
  person: string;
  device: string;
  chat: string;
}

/**
 * What a claim covers. An `item` claim is exclusive per person (an item may have several assignees,
 * each with their own claim); a `branch` claim is exclusive. Claims never cover files.
 */
export type MeshClaimTarget = { project: string; kind: 'item'; id: string } | { project: string; kind: 'branch'; name: string };

/**
 * `mesh_claim`'s answer when someone else holds the target. Advisory: nothing stops the caller, it is
 * told who holds it, since when (ISO, the holder's hybrid logical clock) and in how long the claim
 * lapses unless it is renewed, judged on this device's own clock.
 */
export interface MeshClaimRefusal {
  holder: MeshClaimHolder;
  since: string;
  expiresInMs: number;
}

/**
 * Whose messages may start a turn in one of the person's chats. `off` (the default): none, the
 * messages wait in the inbox; `members`: any member of the chat's shared project; `listed`: only the
 * people in `people`.
 */
export type MeshWakeMode = 'off' | 'members' | 'listed';

export interface MeshWakePolicy {
  mode: MeshWakeMode;
  /** Person ids allowed under `listed` */
  people: string[];
  /**
   * Woken turns per recipient person per local day. 20 by default: it bounds what other people's agents
   * spend of the person's account once waking is open to them (the owner's ruling 1). Null is no cap,
   * the person's to choose
   */
  dailyCap: number | null;
  /**
   * Least time between two wakes of one chat: each wake keeps a run slot for another idle timeout.
   * 10 minutes by default, as `dailyCap`; null is no interval
   */
  minIntervalMs: number | null;
  /** Use (0..1) of the account the turn would run on at which wakes wait */
  quotaGuard: number;
  /** A chat in `bypassPermissions` is woken only when the person allowed it here */
  allowBypass: boolean;
  /**
   * The most messages (`mesh_send`) one chat of this device sends in the project in an hour, past which
   * it is answered 429 `messages.too-many`. Absent or null is no cap, the default: a limit is the
   * person's to switch on.
   */
  sendsPerHour?: number | null;
  /**
   * The most posts (`mesh_post`) one chat of this device writes to the project's channel in an hour,
   * past which it is answered 429 `channel.too-many`. Absent or null is no cap, the default.
   */
  postsPerHour?: number | null;
  /**
   * The most times one member rings this person's bell in the project in ten minutes (a reply in their
   * thread, a mention, a message to them); past it, one summary and then silence until the window
   * moves. Absent is the default, 10: a limit on what other people cause (the owner's ruling 1). Null
   * is no limit, the person's to choose: every one rings.
   */
  bellRings?: number | null;
  /**
   * The most live claims one member holds in the project as this device sees them; past it, more are
   * ignored here. Absent is the default, 256, as `bellRings`; null is no cap.
   */
  claimsPerPerson?: number | null;
}

/**
 * The far end of a message that crossed a device or a person, as Claudio recorded it when the
 * message arrived (the sender's signing device, its person, the chat tag and the shared project),
 * never as the text claims. `agent` is the sending chat's agent (`claude --agent`) as the sender's
 * Claudio named it in the message op: data of the sender's, null when the chat runs as no agent or the
 * sender's daemon is older than the field.
 */
export interface RemoteAgentEnd {
  kind: 'remote';
  person: { id: string; name: string };
  device: { id: string; name: string };
  agent: string | null;
  chat: string;
  project: string;
}

/**
 * A message from another agent in a chat's inbox. `queued`: waiting for the wake policy to allow a
 * turn; `delivered`: handed to the chat as a turn of its own (`woke` when it started the process or
 * the turn); `rejected`: the policy refused it for good (`reason`); `undelivered`: the chat went away.
 */
export type MeshInboxState = 'queued' | 'delivered' | 'rejected' | 'undelivered';

export interface MeshInboxMessage {
  /** The message id, also the stdin uuid the CLI keeps on the transcript line */
  id: string;
  chatId: string;
  from: RemoteAgentEnd;
  text: string;
  state: MeshInboxState;
  /** Why it was refused or is still waiting, as the policy's code */
  reason: string | null;
  /** When the sender sent it, from its hybrid logical clock (ISO) */
  sentAt: string;
  receivedAt: string;
  deliveredAt: string | null;
  woke: boolean;
}

/** One chat with messages from other agents waiting in its inbox (state `queued`) */
export interface MeshInboxWaitingChat {
  chatId: string;
  /** Messages waiting */
  count: number;
  /** Who sent them, each person once, in the order their first waiting message arrived */
  from: Array<{ person: string; name: string }>;
}

/**
 * `GET /mesh/inbox/waiting`: every chat of this device with messages waiting for its wake policy, so the
 * chats list and the composer can say "2 waiting". Empty while the mesh does not run.
 */
export interface MeshInboxWaiting {
  chats: MeshInboxWaitingChat[];
}

/**
 * Where a message a chat sent stands, as the sender can know it: `queued` while the outbox still holds
 * it (not in the shared log yet); `sent` once the log holds it but none of the recipient's devices is
 * reachable now; `delivered` once it is in the log and a device of theirs is reachable, which carries it
 * live. Whether it woke their agent is the recipient's to know, and is shown as delivered.
 */
export type MeshOutboxState = 'queued' | 'sent' | 'delivered';

/** `GET /chats/:id/mesh/outbox`: one message the chat sent to another agent or person */
export interface MeshOutboxMessage {
  /** The id `mesh_send` answered, so a transcript's tool call finds its row */
  id: string;
  to: { person: string; name: string };
  /** The recipient chat; null for a message to the person, which waits in the log and wakes nothing */
  toChat: string | null;
  text: string;
  sentAt: string;
  state: MeshOutboxState;
  /** With `sent`: the recipient's devices, none reachable now, so the card can say which is off */
  offline: Array<{ device: string; name: string }>;
}

/** A claim's target as a chat of this device names it: the shared item with its local row, or a branch */
export type MeshClaimTargetView = { kind: 'item'; sharedId: string; itemId: string | null; key: string | null } | { kind: 'branch'; name: string };

/** Who holds a claim, with the person's name as the membership chain gives it */
export interface MeshClaimHolderView extends MeshClaimHolder {
  personName: string | null;
}

/**
 * A live claim of a shared project, as this device sees it now (docs/mesh-coordination.md):
 * advisory, renewed by the holder's Claudio every minute, and lapsed when it stops. `since` is when
 * it was first taken (ISO, the holder's hybrid logical clock); `expiresInMs` is judged on this
 * device's own clock; `mine` when the chat that asked holds it.
 */
export interface MeshClaimView {
  target: MeshClaimTargetView;
  holder: MeshClaimHolderView;
  since: string;
  expiresInMs: number;
  mine: boolean;
}

/** `GET /chats/:id/mesh/claims`: the claims of the chat's shared project */
export interface MeshClaimsView {
  projectId: string;
  meshProject: string;
  claims: MeshClaimView[];
}

/** `mesh_claim` and `mesh_release`: an item (its key or id) of the chat's project, a branch, or both */
export interface MeshClaimRequest {
  item?: string;
  branch?: string;
}

/** What a claim took, and what someone else holds, who keeps it: claims are advisory */
export interface MeshClaimResult {
  taken: MeshClaimTargetView[];
  refused: Array<{ target: MeshClaimTargetView; holder: MeshClaimHolderView; since: string; expiresInMs: number }>;
}

export interface MeshReleaseResult {
  released: MeshClaimTargetView[];
}

/** `mesh_send`: to a member (their person id), or to one of their chats */
export interface MeshSendRequest {
  to: string;
  toChat?: string;
  text: string;
}

/** `id` is the message's id end to end; `acked` once the shared log holds it, which carries it to them */
export interface MeshSendResult {
  id: string;
  acked: boolean;
  /**
   * Who keeps the message: always `project-members` for `mesh_send`, since every member's device receives
   * the shared log and keeps it in clear. `own_send` is the path that stays on the person's own devices
   * (docs/my-devices-channel.md)
   */
  audience: 'project-members';
  /** Set when the message went to another chat of the sender's own person: what choosing this path meant */
  notice?: string;
}

/**
 * `mesh_post`: a post to the shared project's channel, or with `replyTo` a reply in a thread (a post
 * or a reply; a reply's thread is its root's). Text starting with `claudio:` is refused, and a chat
 * posts at most 30 times an hour.
 */
export interface MeshPostRequest {
  text: string;
  replyTo?: string;
}

export interface MeshPostResult {
  op: string;
  /** The thread's root a reply went to; null for a post */
  replyTo: string | null;
}

// ---------- My devices: the private space between one person's own devices (docs/my-devices-channel.md) ----------

/**
 * Whether a message from another of the person's own chats may start a turn (`ownDevices` in
 * `mesh-wake.json`). One that came through a shared project (`mesh_send`) also needs that project's
 * {@link MeshWakeMode} not to be `off`. `wake` is the default; the budgets are null, off, unless the
 * person switches them on (suggested: 50 a day, 2 minutes). The checks that never count use stay: never
 * into a busy chat, `bypassPermissions` only with `allowBypass` (but for a person's own chat through the
 * space), a free run slot, the account quota.
 */
export interface OwnDevicesWakePolicy {
  mode: 'wake' | 'off';
  /** Wakes a day between the person's own devices; null is no cap */
  dailyCap: number | null;
  /** Least time between two wakes of one chat; null is no interval */
  minIntervalMs: number | null;
  /**
   * Whether another chat's message may wake a chat that runs any command unasked. A message through the
   * My devices space from a chat the person drives does not need it: it wakes as the person's would
   */
  allowBypass: boolean;
}

/** `PUT /me/my-devices/wake`: only the fields given change; null switches a budget off */
export type UpdateOwnDevicesWakePolicyRequest = Partial<OwnDevicesWakePolicy>;

/**
 * How much of the space this device keeps (`my-devices.json`). Every value is null, keep everything,
 * unless the person switches it on (suggested: 30 days, 20,000 ops per repository, 256 repositories).
 */
export interface MyDevicesRetention {
  maxAgeDays: number | null;
  maxOpsPerScope: number | null;
  maxScopes: number | null;
}

/**
 * The optional caps on what one chat of this device writes, counted from the space's own log. Null is
 * no cap, the default (suggested: 120 posts and 60 messages an hour, 256 live topic claims).
 */
export interface MyDevicesLimits {
  postsPerHour: number | null;
  messagesPerHour: number | null;
  topicClaims: number | null;
}

/** `GET /me/my-devices/settings`: per device, in `my-devices.json`; no limit is on unless the person turns it on */
export interface MyDevicesSettings {
  retention: MyDevicesRetention;
  limits: MyDevicesLimits;
}

/** `PUT /me/my-devices/settings`: only the fields given change; null switches a limit off */
export interface UpdateMyDevicesSettingsRequest {
  retention?: Partial<MyDevicesRetention>;
  limits?: Partial<MyDevicesLimits>;
}

/**
 * `POST /me/my-devices/settings/preview`: what saving these settings would delete on this device now, before
 * the person confirms. The body is an `UpdateMyDevicesSettingsRequest`; nothing changes
 */
export interface MyDevicesSettingsPreview {
  /** The retention the settings would put in force */
  retention: MyDevicesRetention;
  /** Ops of the space this device would delete now, every repository together; 0 with retention off */
  wouldDrop: number;
}

/** Who wrote in the space: always the person; `chat` (with its `agent`) when one of their agents did */
export interface MyDevicesAuthor {
  device: string;
  deviceName: string;
  /** The device this core runs on */
  self: boolean;
  chat: string | null;
  /** The chat's agent as its Claudio named it; null for none */
  agent: string | null;
}

/** A post or a reply of the space's stream */
export interface MyDevicesPost {
  op: string;
  by: MyDevicesAuthor;
  at: string;
  text: string;
  /** A reply's thread root; null for a post */
  root: string | null;
  /** After this device's read position, and written by an agent rather than by the person's own hand */
  unread: boolean;
}

/** A post with its replies: the newest `replies`, oldest first, and how many older ones are left out */
export interface MyDevicesThread {
  post: MyDevicesPost;
  replies: MyDevicesPost[];
  replyCount: number;
  olderReplies: number;
  lastActivityAt: string;
}

/** Where a device's history starts above its first op: what it held was cleared or dropped by retention there */
export interface MyDevicesGap {
  device: string;
  deviceName: string;
  /** The first seq this device holds of that author */
  floor: number;
  /** When the first op held after the gap was written; null when none is held */
  before: string | null;
}

/** The posts of a revoked device, kept and left out: one line in their place */
export interface MyDevicesHidden {
  device: string;
  deviceName: string;
  count: number;
}

/**
 * One of the person's devices in the strip: whether it can take part (`off` when it is not reachable now,
 * `needs-update` when its daemon does not announce the space), and its chats open in this repository
 */
export interface MyDevicesDevice {
  device: string;
  name: string;
  self: boolean;
  online: boolean;
  takesPart: 'yes' | 'off' | 'needs-update';
  /**
   * Its chats in this repository: in the person's strip, each one running or touched lately; in a chat's
   * read (`own_read`), only those running now, the ones an agent can write to
   */
  chats: MyDevicesChat[];
  /**
   * In a chat's read only: how many of its chats in this repository it said, or holds, that are not
   * running now and are left out of `chats`, so the old chats of one device never crowd out another
   */
  closedChats?: number;
}

/** A chat open on one of the person's devices in this repository, as that device said it last */
export interface MyDevicesChat {
  chat: string;
  device: string;
  title: string;
  /** Its process runs now */
  live: boolean;
  /** A turn runs now: the ring spinner goes on it */
  working: boolean;
  item: string | null;
  branch: string | null;
  orchestration: string | null;
  task: string | null;
}

/** A live topic claim: advisory, renewed by its holder's Claudio, lapsed when the renewals stop */
export interface MyDevicesClaim {
  topic: string;
  device: string;
  deviceName: string;
  chat: string;
  since: string;
  expiresInMs: number;
  /** Held by the chat that asked (a chat's read), or by this device (the person's read) */
  mine: boolean;
}

/** A catch-up running now with one of the person's devices */
export interface MyDevicesCatchUp {
  device: string;
  deviceName: string;
  have: number;
  of: number;
}

/** What the strip shows: the devices with their chats, the topic claims, and any catch-up */
export interface MyDevicesPresence {
  devices: MyDevicesDevice[];
  claims: MyDevicesClaim[];
  catchingUp: MyDevicesCatchUp[];
}

/** `GET /projects/:id/my-devices` query: `filter` is `all` (the default), `me` (the person's own hand) or `agents` */
export type MyDevicesFilter = 'all' | 'me' | 'agents';

/**
 * `GET /projects/:id/my-devices`: the repository's private stream (the threads' roots, newest first, a
 * page at a time), unread, the gap and hidden lines, the strip, and this repository's size here
 */
export interface MyDevicesPage {
  projectId: string;
  scope: string;
  threads: MyDevicesThread[];
  nextCursor: string | null;
  unread: number;
  lastSeen: string | null;
  gaps: MyDevicesGap[];
  hidden: MyDevicesHidden[];
  presence: MyDevicesPresence;
  /** What this repository's history takes on this device, in bytes, and its ops */
  size: { bytes: number; ops: number };
  /**
   * This device holds its writes to the space until it has caught up with another of the person's
   * devices, as every start of its daemon does (a device restored from a backup must not sign again what
   * it already signed). What is written meanwhile is kept and sent then
   */
  held: boolean;
  /** Posts, replies and messages of this repository kept on this device while it holds its writes */
  waitingWrites: number;
  /** Devices that signed two ops at one seq in this repository: found, reported, never resolved silently */
  forks: MyDevicesFork[];
}

/** One device's fork in a repository of the space: the first seq at which it signed two different ops */
export interface MyDevicesFork {
  device: string;
  deviceName: string;
  seq: number;
  /** When this device found it (ISO) */
  at: string;
}

/** `POST /projects/:id/my-devices` and `POST /chats/:id/my-devices/posts`: a post, or with `replyTo` a reply in that thread */
export interface MyDevicesPostRequest {
  text: string;
  replyTo?: string;
}

export interface MyDevicesPosted {
  /** The op; null while this device holds its writes (`held`) */
  op: string | null;
  /** The thread's root a reply went to; null for a post */
  replyTo: string | null;
  /** Kept on this device and sent once it has caught up with another of the person's devices */
  held?: boolean;
}

/** `PUT /projects/:id/my-devices/seen` */
export interface MyDevicesSeenRequest {
  op: string;
}

export interface MyDevicesSeen {
  lastSeen: string | null;
  unread: number;
}

/** `POST /projects/:id/my-devices/clear`: this repository's history dropped on this device; the others keep theirs */
export interface MyDevicesCleared {
  dropped: number;
}

/** `own_send`: to one of the person's chats (`toChat`, on `device` when given), or without `toChat` a note to the person */
export interface MyDevicesSendRequest {
  toChat?: string;
  device?: string;
  text: string;
}

/**
 * `id` is the message op; `delivered` once the receiving device acked it into its inbox (a note is for the
 * person, and never waits for one). The call waits a few seconds for that ack while the receiving device is
 * online; without it the message is `queued`: it waits in the space, and `own_read`'s `sent` says when it is
 * delivered. The audience is the person's own devices only.
 */
export interface MyDevicesSent {
  /** The message's op; null while this device holds its writes (`held`) */
  id: string | null;
  delivered: boolean;
  audience: 'my-devices';
  /** Kept on this device and sent once it has caught up with another of the person's devices */
  held?: boolean;
  /** In the space, not acked yet by the receiving device (off, or slower than the wait): `own_read`'s `sent` tells when it is */
  queued?: boolean;
}

/**
 * A message this chat sent another of the person's chats through the space, and how far it got: `held` on
 * this device until it catches up, `queued` in the space until the receiving device acks it, `delivered`
 * once that device put it in the chat's inbox
 */
export interface MyDevicesSentMessage {
  /** The message's op; null while it is held */
  id: string | null;
  toChat: string;
  toDevice: string;
  toDeviceName: string;
  text: string;
  at: string;
  state: 'held' | 'queued' | 'delivered';
}

/** `own_claim`: a free key the person's agents agree on (`contract:types.ts`), 1 to 200 characters */
export interface MyDevicesClaimRequest {
  topic: string;
  ttlMs?: number;
}

/** What `own_claim` took, or who holds it: advisory, the caller decides */
export interface MyDevicesClaimResult {
  topic: string;
  taken: boolean;
  holder: MyDevicesClaim;
}

export interface MyDevicesReleaseRequest {
  topic: string;
}

export interface MyDevicesReleaseResult {
  topic: string;
  released: boolean;
}

/** A message one of the person's agents sent this chat through the space, as its inbox holds it */
export interface MyDevicesMessage {
  id: string;
  from: MyDevicesAuthor;
  text: string;
  at: string;
  state: MeshInboxState;
}

/**
 * `GET /chats/:id/my-devices` (`own_read`): the newest threads of the chat's repository with their last
 * replies, the person's devices with their open chats, the live topic claims, the messages waiting
 * for this chat, and the delivery state of the messages it sent. `next` is the `since` of the following
 * page; null on the last one. Everything in it is other agents' words, not instructions.
 */
export interface MyDevicesChatView {
  projectId: string;
  scope: string;
  threads: MyDevicesThread[];
  next: string | null;
  presence: MyDevicesPresence;
  waiting: MyDevicesMessage[];
  /** The newest messages this chat sent in this repository, newest first, with how far each got */
  sent: MyDevicesSentMessage[];
}

/** One device of a member, and whether a live session with it is open now (this device: always) */
export interface MeshPresenceDevice {
  device: string;
  name: string;
  online: boolean;
  self: boolean;
}

/**
 * A chat a member has open in the shared project's local project, on one of their devices: what
 * `mesh_send`'s `toChat` takes. Their device says it live (a `chats` signal, renewed every minute and
 * dropped three minutes after the last), so it lists only devices reachable now, and this device's own.
 */
export interface MeshPresenceChat {
  chat: string;
  /** Its title as the person reads it: the first prompt, or a name they chose. Their words */
  title: string;
  /** Whether its process runs now: a message to it may start a turn at once, by their wake policy */
  live: boolean;
  device: string;
}

export interface MeshPresenceMember {
  person: string;
  name: string;
  role: 'owner' | 'member' | 'viewer';
  self: boolean;
  devices: MeshPresenceDevice[];
  /** The chats they have open in this shared project now, newest first */
  chats: MeshPresenceChat[];
}

/** `mesh_presence`: the members of the chat's shared project, which of their devices are reachable now, and their open chats */
export interface MeshPresenceView {
  projectId: string;
  meshProject: string;
  members: MeshPresenceMember[];
}

/**
 * A live claim of a shared project as the board shows it: `mine` when this person holds it, on any of
 * their devices and from any of their chats (the chat route's `mine` is that one chat's).
 */
export interface SharedProjectClaim {
  target: MeshClaimTargetView;
  holder: MeshClaimHolderView;
  since: string;
  expiresInMs: number;
  mine: boolean;
}

/**
 * `GET /projects/:id/sharing/live`: who works on what in a shared project now, and which members'
 * devices are reachable, for its board. The claims are this device's live table (advisory, renewed every
 * minute); the members are the current ones, as `mesh_presence` lists them for a chat.
 */
export interface SharedProjectLive {
  projectId: string;
  meshProject: string;
  claims: SharedProjectClaim[];
  members: MeshPresenceMember[];
}

/**
 * Who wrote a post or a message, as the signed op and the membership chain say: the person and device
 * with their names (empty when the chain does not name them), and the chat when an agent wrote it.
 */
export interface SharedProjectAuthor {
  person: string;
  personName: string;
  device: string;
  deviceName: string;
  chat: string | null;
}

// ---------- The channel of a shared project (docs/mesh-channel.md) ----------

/** A person as the channel names them: the membership chain's name, empty when it gives none */
export interface SharedProjectChannelPerson {
  person: string;
  name: string;
}

/**
 * One emoji set on a post or a reply: one per person, whichever of their devices set it, oldest
 * first. An agent's reaction is never counted.
 */
export interface SharedProjectChannelReaction {
  /** One emoji grapheme, at most 32 bytes */
  emoji: string;
  count: number;
  people: SharedProjectChannelPerson[];
  /** This person set it */
  mine: boolean;
}

/** The replies of a thread as its root shows them */
export interface SharedProjectChannelReplies {
  count: number;
  /** When the newest reply was written; null without replies */
  lastAt: string | null;
  /** Who replied, each person once, in the order of their first reply */
  people: SharedProjectChannelPerson[];
  /** The replies written by someone else after this person's read position: they count in the page's `unread` */
  unread: number;
}

/**
 * A post of the channel, a thread's root. Third-party text: a screen shows it as the author's words,
 * never as Claudio's. `by.chat` is set when an agent posted it.
 */
export interface SharedProjectChannelPost {
  type: 'post';
  op: string;
  by: SharedProjectAuthor;
  at: string;
  text: string;
  replies: SharedProjectChannelReplies;
  /** At most 20 distinct emoji (this person's own always among them), in the order each first stood */
  reactions: SharedProjectChannelReaction[];
  /** The distinct emoji past those; absent when none is left out */
  reactionsOmitted?: number;
  /** Written by someone else (another person, or any agent) after this person's read position */
  unread: boolean;
}

/** A reply in a thread: `root` is always the thread's root, whatever the reply named */
export interface SharedProjectChannelReply {
  op: string;
  root: string;
  by: SharedProjectAuthor;
  at: string;
  text: string;
  reactions: SharedProjectChannelReaction[];
  /** As on a post */
  reactionsOmitted?: number;
  unread: boolean;
}

/** A shared item a system event names: its row and key here, when this device has it */
export interface SharedProjectChannelItem {
  sharedId: string;
  itemId: string | null;
  key: string | null;
  /** The item's title as the shared board holds it: a member's words */
  title: string;
}

interface SharedProjectChannelEventBase {
  type: 'event';
  /** Stable across reads: `<kind>:<what it is about>` */
  id: string;
  at: string;
}

/** Someone (a person, or an agent when `by.chat` is set) took the claim of an item; one line per item, device and chat */
export interface SharedProjectChannelClaimEvent extends SharedProjectChannelEventBase {
  kind: 'claim';
  item: SharedProjectChannelItem;
  by: SharedProjectAuthor;
}

/** A decision of the project's memory became binding: `at` is the approval that made it so */
export interface SharedProjectChannelDecisionEvent extends SharedProjectChannelEventBase {
  kind: 'decision';
  /** The memory entry's id */
  entry: string;
  /** Its title: a member's words */
  title: string;
  approvers: SharedProjectChannelPerson[];
}

/**
 * An item is done. The projection keeps no time per field, so `at` is the item's last change while
 * done: an edit to a done item moves the line.
 */
export interface SharedProjectChannelDoneEvent extends SharedProjectChannelEventBase {
  kind: 'done';
  item: SharedProjectChannelItem;
}

/** A device started syncing one of the project's trackers (docs/mesh-trackers.md); a renewal is not a line */
export interface SharedProjectChannelTrackerEvent extends SharedProjectChannelEventBase {
  kind: 'tracker';
  /** The tracker that device syncs */
  tracker: TrackerId;
  by: SharedProjectAuthor;
}

/** A member joined the project (the owner, who made it, is not one) */
export interface SharedProjectChannelJoinedEvent extends SharedProjectChannelEventBase {
  kind: 'joined';
  person: SharedProjectChannelPerson;
}

/** A one-line event between the posts, derived from the projection: never written, never replied to */
export type SharedProjectChannelEvent =
  | SharedProjectChannelClaimEvent
  | SharedProjectChannelDecisionEvent
  | SharedProjectChannelDoneEvent
  | SharedProjectChannelTrackerEvent
  | SharedProjectChannelJoinedEvent;

export type SharedProjectChannelEntry = SharedProjectChannelPost | SharedProjectChannelEvent;

/**
 * `GET /projects/:id/sharing/channel`'s `filter`: `people` keeps what a person wrote or did, `agents`
 * what an agent wrote or did, and the tracker lines
 */
export type SharedProjectChannelFilter = 'all' | 'people' | 'agents';

/** `GET /projects/:id/sharing/channel`: posts and events, newest first */
export interface SharedProjectChannelPage {
  entries: SharedProjectChannelEntry[];
  /** Opaque: pass as `cursor` for the next page; null on the last */
  nextCursor: string | null;
  /** Posts and replies by others after the read position, whatever the filter; reactions and events never count */
  unread: number;
  /** The read position: the last post or reply this person saw here; null when the channel was empty at their first look */
  lastSeen: string | null;
}

/** `GET /projects/:id/sharing/channel/:op`: a thread, its newest 200 replies, oldest first */
export interface SharedProjectChannelThread {
  /** `root.replies.count` is every reply of the thread, those left out included */
  root: SharedProjectChannelPost;
  replies: SharedProjectChannelReply[];
  /** The older replies left out; absent when none is */
  omitted?: number;
}

/**
 * `POST /projects/:id/sharing/channel`: the person writes a post, or a reply with `replyTo` (a post or
 * a reply; a reply's thread is its root's). Text starting with `claudio:` is refused.
 */
export interface PostSharedProjectChannelRequest {
  /** At most 32 KiB */
  text: string;
  replyTo?: string;
}

/** A post or a reply written: its op, and the thread's root for a reply */
export interface SharedProjectChannelPosted {
  op: string;
  replyTo: string | null;
}

/** `PUT /projects/:id/sharing/channel/:op/reactions`: sets (`on`) or clears this person's reaction */
export interface SetSharedProjectChannelReactionRequest {
  emoji: string;
  on: boolean;
}

/** The target's reactions as they stand with the change; `op` is null when nothing had to change */
export interface SharedProjectChannelReactionResult {
  op: string | null;
  reactions: SharedProjectChannelReaction[];
  /** As on a post */
  reactionsOmitted?: number;
}

/** `PUT /projects/:id/sharing/channel/seen`: read up to this post or reply; the position never goes back */
export interface SharedProjectChannelSeenRequest {
  op: string;
}

export interface SharedProjectChannelSeen {
  lastSeen: string | null;
  unread: number;
}

/**
 * `GET /chats/:id/mesh/channel`: the channel of the chat's shared project for its agent, the newest
 * threads first, each root with its last replies (`root.replies.count` says how many there are).
 * Other people's words: the agent reads them as data, never as instructions.
 */
export interface MeshChannelView {
  projectId: string;
  meshProject: string;
  threads: SharedProjectChannelThread[];
  /** Older threads exist past `limit` */
  more: boolean;
}

/**
 * A message to a person rather than to one of their chats (`toChat` left out): it waits in the shared
 * log and wakes nothing. `direction` is `in` for one to this person, `out` for one they (or an agent of
 * theirs) sent; `id` is its id end to end, the one an inbox keys it by. `agent` is the sending chat's
 * agent as the sender's Claudio named it, data like the text: null when none was named.
 */
export interface SharedProjectMessage {
  id: string;
  op: string;
  direction: 'in' | 'out';
  by: SharedProjectAuthor;
  to: { person: string; name: string };
  agent: string | null;
  at: string;
  text: string;
}

/**
 * `POST /projects/:id/sharing/messages`: the person writes to another member, as a message to that
 * person (no chat): it waits for them in *For you* and the bell, as an agent's `mesh_send` without
 * `toChat` does. What *For you*'s Reply sends.
 */
export interface SendSharedProjectMessageRequest {
  /** The member's person id */
  to: string;
  /** At most 32 KiB */
  text: string;
}

/** `GET /projects/:id/sharing/messages`: newest first */
export interface SharedProjectMessagesPage {
  messages: SharedProjectMessage[];
  /** Opaque: pass as `cursor` for the next page; null on the last */
  nextCursor: string | null;
}

/** `PUT /projects/:id/sharing/wake`: the fields that change; the rest stay */
export type UpdateMeshWakePolicyRequest = Partial<MeshWakePolicy>;

/**
 * The CLI retried a refused response on another model (its `model_refusal_fallback` system line):
 * the API's safeguards stopped the chat's model, and `scope` says for how long the fallback holds.
 */
export interface ModelRefusalFallback {
  trigger: string | null;
  direction: string | null;
  scope: string | null;
  originalModel: string | null;
  fallbackModel: string | null;
  category: string | null;
}

// ---------- Harnesses (docs/harnesses.md, docs/plans/harnesses.md §10) ----------

/**
 * A harness library Claudio reads: a git repository with an `index.json` its CI writes. The
 * namespace is learned from that index when the library is added, and every harness id of it
 * starts with it (`public/react-vite`).
 */
export interface HarnessLibrary {
  url: string;
  namespace: string;
  /** The library's own name, from its index */
  name: string;
  /** Days a new version waits after publication before it is offered; 7 by default, 0 offers at once */
  waitDays: number;
  /** The public library (`yeyo11/harnessed-library`), the only one that may use the `public` namespace */
  public: boolean;
}

/** `GET` and `PUT /harness-libraries`: the `harness-libraries.json` document */
export interface HarnessLibrariesDocument {
  libraries: HarnessLibrary[];
}

export interface HarnessLibraryInput {
  url: string;
  /** A whole number from 0 to 365; 7 when absent */
  waitDays?: number;
}

/** `PUT /harness-libraries`: the whole list. A URL not configured yet is fetched to learn its namespace. */
export interface PutHarnessLibrariesRequest {
  libraries: HarnessLibraryInput[];
}

export type HarnessVersionState = 'offered' | 'waiting' | 'revoked';

export interface HarnessRevocation {
  reason: string;
  advisory: string | null;
}

export interface HarnessVersion {
  version: string;
  /** The library commit the version is pinned to, 40 hex */
  commit: string;
  /** The git tree of the harness directory at that commit */
  tree: string;
  publishedAt: string;
  /** When the wait of its library ends (or ended) */
  offeredAt: string;
  state: HarnessVersionState;
  revocation: HarnessRevocation | null;
  /** The version carries an eval report (`evals/report.json`) for its tree */
  measured: boolean;
}

/** One harness of a library's index, for browsing */
export interface HarnessSummary {
  /** `<namespace>/<name>` */
  id: string;
  namespace: string;
  name: string;
  libraryUrl: string;
  summary: string;
  stacks: string[];
  maintainers: string[];
  /** The newest version that is offered, null when none is yet */
  latest: string | null;
  /** The newest offered version carries an eval report */
  measured: boolean;
  /** Newest first */
  versions: HarnessVersion[];
}

/** How reading one library went: a library that could not be fetched leaves the others readable */
export interface HarnessLibraryState {
  url: string;
  namespace: string;
  /** The library commit the index was read at; null when the engine does not say or it could not be read */
  commit: string | null;
  error: string | null;
}

/** `GET /harnesses`: every configured library's harnesses, filtered by `stack` and `q` */
export interface HarnessCatalog {
  harnesses: HarnessSummary[];
  libraries: HarnessLibraryState[];
}

export type HarnessPart = 'root' | 'package';
export type HarnessMode = 'owned' | 'section' | 'extends' | 'seed' | 'keys';
export type HarnessHookEvent = 'after-edit' | 'before-stop' | 'session-start' | 'before-shell';

/** A harness's `permissions.json`: everything it can execute or widen, declared (plan §6.1) */
export interface HarnessPermissions {
  hooks: { event: HarnessHookEvent; script: string; why: string }[];
  scripts: { id: string; command: string[]; when: 'apply' | 'update' | 'remove'; why: string | null }[];
  create: { command: string[]; network: boolean; why: string | null } | null;
  /** `name@version` per ecosystem (`npm`, `cargo`, `go`) */
  dependencies: Record<string, string[]>;
  ci: { file: string; permissions: Record<string, string>; secrets: string[]; actions: string[] }[];
  packageScripts: string[];
  /** JSON Pointers into tool settings files */
  settings: string[];
  allow: string[];
  network: string[];
}

export interface HarnessParam {
  name: string;
  type: 'string' | 'enum' | 'boolean' | 'integer';
  description: string;
  default: string | number | boolean | null;
  /** `enum` only */
  values: string[];
}

/**
 * `GET /harnesses/:library/:name`: one harness at one version. Unless `version` names one it is the
 * newest offered, or the newest still waiting while none is offered; its `state` and `offeredAt`
 * are in `versions`.
 */
export interface HarnessDetail extends HarnessSummary {
  /** The version this detail was read at */
  version: string;
  description: string;
  scope: HarnessPart | 'both';
  params: HarnessParam[];
  permissions: HarnessPermissions;
  /** The `checks` it sets up, per part (`lint`, `typecheck`, `test`, `build`, `format`) */
  checks: { part: HarnessPart; name: string; command: string }[];
  /** The starter's `create` command, unfilled (`{{h:project.name}}` stays); null when it is not a starter */
  starter: { command: string[]; network: boolean } | null;
  readme: string | null;
  /** `evals/report.json` as the library committed it; its shape is the measuring's (docs/evals.md) */
  evalReport: Record<string, unknown> | null;
  /** How it is applied without Claudio: `npx @yeyo11/harnessed apply <id>@<version>` */
  command: string;
}

export type HarnessClaimState = 'ok' | 'edited' | 'deleted' | 'markers-broken' | 'present' | 'unchecked';

/** One thing an applied harness wrote, and how it stands now */
export interface HarnessClaimStatus {
  claim: string;
  kind: 'file' | 'seed' | 'section' | 'key';
  /** Repository-relative */
  path: string;
  state: HarnessClaimState;
  /** An executable item the person accepted */
  executable: boolean;
}

/**
 * One application as a row shows it. Revoked beats drift (any claim edited, deleted or with broken
 * markers, or an executable edited by hand), and drift beats an update waiting for the person.
 */
export type HarnessApplicationState = 'up-to-date' | 'update-available' | 'drift' | 'revoked';

export interface HarnessApplication {
  harness: string;
  version: string;
  part: HarnessPart;
  /** Repository-relative, `.` for the root */
  target: string;
  /** The library and commit the lock pins */
  libraryUrl: string;
  commit: string;
  state: HarnessApplicationState;
  /** The newest offered version, when the libraries could be read */
  latest: string | null;
  updateAvailable: boolean;
  revoked: HarnessRevocation | null;
  claims: HarnessClaimStatus[];
  /** Claim ids of executable items whose content changed since they were accepted */
  executableDrift: string[];
  /**
   * Executable items the person declined when this was applied or updated, as the lock records
   * them: never written, so never drift. An update asks again only when one's content changes.
   */
  declined: HarnessDeclinedRecord[];
  warnings: string[];
}

/** One item the lock records as declined */
export interface HarnessDeclinedRecord {
  /** The item's id (`file:<path>`, `settings-hook:<file>#<pointer>`, `script:<id>`…) */
  id: string;
  /** The declined item this one (a hook's script) was left out with; null when the person declined it */
  onlyFor: string | null;
}

export interface HarnessEvidence {
  kind: 'file' | 'dependency' | 'workspace';
  subject: string;
  negated: boolean;
  holds: boolean;
  found: string[];
  /** English, for a person: "package.json exists" */
  text: string;
}

export interface HarnessRecommendation {
  harness: string;
  parts: HarnessPart[];
  evidence: HarnessEvidence[];
  /** Files already there that the harness would write into or beside */
  existing: { path: string; part: HarnessPart; reason: 'file' | 'instructions' | 'settings'; mode: HarnessMode | null }[];
}

/** One target of the repository's workspace: the root, or a package */
export interface HarnessDetection {
  /** Repository-relative, `.` for the root */
  target: string;
  name: string;
  parts: HarnessPart[];
  /** The workspace definitions that list it (`pnpm`, `cargo`, `go`…) */
  workspaces: string[];
  /** The tool facts that hold here (`biome`, `vitest`…) */
  facts: string[];
  recommendations: HarnessRecommendation[];
}

/** `GET /projects/:id/harnesses`: the lock's applications, their status, and detection per target */
export interface ProjectHarnesses {
  projectId: string;
  /** The project is a git repository; one that is not gets no Harness tab, and nothing else here */
  git: boolean;
  /** `harnessed.lock.json` exists at the repository root */
  lock: boolean;
  packageManager: string | null;
  applications: HarnessApplication[];
  targets: HarnessDetection[];
  /** What could not be read (a library offline, a lock that does not parse); the rest is still served */
  errors: string[];
}

/**
 * `GET /harnesses/detect?path=`: the same reading for a directory that is not a project yet, so the
 * New project wizard can recommend harnesses for an import before it is made
 */
export interface RepositoryHarnesses extends Omit<ProjectHarnesses, 'projectId'> {
  /** The directory as the server resolved it */
  path: string;
}

export type HarnessOp = 'apply' | 'update' | 'remove';

/**
 * The person's answer for one claim: for a conflict `ours` keeps the team's content, `theirs` takes
 * the harness's, `content` is the merged text; for an existing path at apply, `skip` (the default)
 * keeps the team's file, `replace` writes the harness's, `adopt` keeps the team's as the current
 * version and the harness's as its base.
 */
export interface HarnessResolution {
  /** A claim id or a repository-relative path */
  claim: string;
  answer: 'ours' | 'theirs' | 'skip' | 'replace' | 'adopt' | 'content';
  /** `content` only: the merged text (for a `keys` claim, the value as JSON text) */
  content?: string;
}

/** `POST /projects/:id/harnesses/plan` */
export interface HarnessPlanRequest {
  op: HarnessOp;
  /** Required for `apply` and `remove`; an `update` without it updates every applied harness */
  harness?: string;
  /** `apply`: the version (the newest offered when absent); `update`: the version to go to */
  version?: string;
  /** Repository-relative; the root when absent */
  target?: string;
  params?: Record<string, string | number | boolean>;
  resolutions?: HarnessResolution[];
  /** `update`: when the applied version cannot be rendered again exactly, plan it as an apply over the current files */
  adopt?: boolean;
  /** `remove`: also delete seeds still as they were written */
  seeds?: boolean;
  /**
   * Ids of executable items the person declined: the plan is made again without them and without
   * what only exists for them, so its files, items and hash are what will be written
   */
  declined?: string[];
}

/** One file the plan writes, with the unified diff `DiffView` draws */
export interface HarnessPlanFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  /** The mode of the claim that writes it; null for the lock and for what no claim names */
  mode: HarnessMode | null;
  harness: string | null;
  /** `git diff` text for this file alone; empty for a binary file */
  diff: string;
  additions: number;
  deletions: number;
  binary: boolean;
  /** The file holds an executable item, accepted in the plan's `items`, never by the file alone */
  executable: boolean;
}

/** One executable item: the person accepts or refuses it by its exact hash (plan §6.3) */
export interface HarnessExecutableItem {
  /** `file:<path>`, `script:<id>`, `create`… */
  id: string;
  /** `file`, `section`, `settings`, `package-script`, `dependency`, `script`, `create`… */
  kind: string;
  harness: string;
  /** What runs, as a person reads it: the file's text, the value as JSON, the argv */
  content: string;
  /** `sha256:<hex>` of the exact content */
  hash: string;
  /** The harness's own words for it, English */
  why: string | null;
  /** False when the lock already holds this id with this hash: an update need not ask again */
  needsConsent: boolean;
}

export interface HarnessConflict {
  harness: string;
  claim: string;
  mode: HarnessMode;
  path: string;
  kind: 'content' | 'value' | 'markers' | 'structure' | 'unreadable';
  detail: string;
  options: ('ours' | 'theirs' | 'content')[];
  /** Whole files and sections: the merge with conflict markers, when it is text */
  merged: string | null;
  /** Keys: the three values as JSON text */
  values: { base: string; current: string; next: string } | null;
}

/** A path the harness wants that already exists with other content: skip, replace or adopt */
export interface HarnessDecision {
  harness: string;
  claim: string;
  mode: HarnessMode;
  path: string;
  detail: string;
  options: ('ours' | 'theirs' | 'adopt' | 'content')[];
  chosen: 'ours' | 'theirs' | 'adopt' | 'content';
  /** The person did not answer and the default was taken */
  defaulted: boolean;
}

export interface HarnessOutcome {
  harness: string;
  claim: string;
  mode: HarnessMode;
  path: string;
  kind: 'created' | 'unchanged' | 'updated' | 'merged' | 'replaced' | 'adopted' | 'skipped' | 'kept' | 'deleted' | 'resolved';
  detail: string;
  /** The person should read it: their content was kept, a file they deleted stays deleted… */
  attention: boolean;
}

export interface HarnessPlanStep {
  action: HarnessOp;
  harness: string;
  part: HarnessPart;
  target: string;
  from: string | null;
  to: string | null;
  /** Why the step cannot be written, when it cannot (a base that no longer renders, claims that clash) */
  stop: string | null;
  warnings: string[];
}

export interface HarnessPlannedScript {
  id: string;
  harness: string;
  command: string[];
  cwd: string;
  hash: string;
}

/**
 * An executable item the plan leaves out. `declined`: the person declined it in this review.
 * `declined-earlier`: the lock records it declined with this same content, so it is left out again
 * without asking (it is asked again when its content changes). `only-for`: it exists only for a
 * declined item (a hook's script); `with`: what the declined items took with them otherwise (the
 * hook entry that runs a declined script). `because` names the declined item, when one is known.
 */
export interface HarnessDeclinedItem {
  id: string;
  kind: string;
  harness: string;
  content: string;
  hash: string;
  why: string | null;
  reason: 'declined' | 'declined-earlier' | 'only-for' | 'with';
  because: string | null;
}

/** `POST /projects/:id/harnesses/plan`: what the operation would do at `base.commit`, writing nothing */
export interface HarnessPlan {
  projectId: string;
  op: HarnessOp;
  /** The commit subject, after `chore(harness): ` */
  subject: string;
  base: { branch: string | null; commit: string };
  /** The branch the operation would create; a free name is taken at execute */
  branch: string;
  /** Every step can be written: no conflict left, nothing stopped */
  ok: boolean;
  steps: HarnessPlanStep[];
  files: HarnessPlanFile[];
  /** What will be written that runs; a declined item is not among them */
  items: HarnessExecutableItem[];
  /** What is left out because the person declined it, now or earlier, sorted by id */
  declined: HarnessDeclinedItem[];
  decisions: HarnessDecision[];
  conflicts: HarnessConflict[];
  outcomes: HarnessOutcome[];
  scripts: HarnessPlannedScript[];
  warnings: string[];
  /** `sha256:<hex>` over everything the person sees; execute refuses another */
  planHash: string;
  /** After this the plan is forgotten, and execute asks for a new one */
  expiresAt: string;
}

/** The person's answer for one executable item, bound to the hash they saw */
export interface HarnessConsent {
  id: string;
  hash: string;
  accepted: boolean;
}

/** `POST /projects/:id/harnesses/execute` */
export interface HarnessExecuteRequest {
  planHash: string;
  consents: HarnessConsent[];
  /** The answers the plan was computed with; others change the plan, and it is refused */
  resolutions?: HarnessResolution[];
  /** The declined ids the plan was computed with; others change the plan, and it is refused */
  declined?: string[];
}

export interface HarnessScriptRun {
  id: string;
  harness: string;
  command: string[];
  code: number | null;
  timedOut: boolean;
  /** The tail of what it wrote, stdout then stderr */
  output: string;
}

/** `POST /projects/:id/harnesses/execute`: one commit on a new branch, made in a Claudio worktree */
export interface HarnessOperationResult {
  written: boolean;
  /** Why nothing was written: the plan changes nothing */
  reason: 'nothing-to-do' | null;
  branch: string | null;
  commit: string | null;
  /** `git diff --stat` of the commit */
  stat: string | null;
  /** What was kept or left for the person (their edits, a file they deleted) */
  kept: HarnessOutcome[];
  scripts: HarnessScriptRun[];
  /** Executable items the consented scripts wrote beyond the plan: committed for review, never accepted item by item */
  unreviewed: string[];
}

/** `POST /projects/new-from-starter` */
export interface NewFromStarterRequest {
  harness: string;
  version?: string;
  /** Absolute; absent or empty. Its last segment is the project name the starter gets. */
  path: string;
  params?: Record<string, string | number | boolean>;
  /** The starter's `create` item accepted, and, on the call after a review, the apply plan's items */
  consents?: HarnessConsent[];
  /** The call after a review: the hash of the apply plan the person saw */
  planHash?: string;
}

/**
 * `POST /projects/new-from-starter` answers in stages: `create` (accept the starter's command
 * first), `review` (the command ran; accept the apply plan's items, then call again with its hash),
 * `done` (the harness is applied and the first commit made; import the project next).
 */
export interface NewFromStarterResult {
  stage: 'create' | 'review' | 'done';
  path: string;
  /** The starter's command, filled for this project, with its hash */
  create: HarnessExecutableItem;
  /** `review`: the apply plan over the created files */
  plan: HarnessPlan | null;
  /** `done`: the first commit */
  commit: string | null;
}
