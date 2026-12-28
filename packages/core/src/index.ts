import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { ChatNotFoundError } from './chat-errors.ts';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { systemTempDirs } from './temp-dirs.ts';
import type {
  ClaudioLanguage,
  AuthVerification,
  ClaudioReleaseInfo,
  TrackerId,
  CliVersionInfo,
  LiveWork,
  StorageReport,
  ProcessUsageReport,
  SystemSample,
  SystemLoad,
  ProviderLimit,
  ChatProject,
  ChatSummary,
  ChatWorktree,
  ConfigFileRoot,
  ModelOption,
  CreateProjectRequest,
  FlowRun,
  FlowRunPage,
  FlowSpendPass,
  FlowStartWaitingResult,
  FlowWaiting,
  FlowRunQuery,
  ImportProjectRequest,
  MemoryFile,
  MemoryEntry,
  MemoryProjectSummary,
  MemorySearchResult,
  Overview,
  Account,
  AccountInUse,
  AccountView,
  AccountsRefreshResult,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  Project,
  ProjectCandidate,
  ProjectChange,
  ProjectModule,
  ProjectSettings,
  ProjectTeamMember,
  ProjectTemplate,
  ProjectPathInspection,
  ProjectRepo,
  ProjectWorktree,
  WorktreeCreator,
  RunWorkflowRequest,
  SetupState,
  SpendPurpose,
  SetupTool,
  ReadyStatus,
  ServerProfile,
  SystemInfo,
  UpdateProjectRequest,
  AvailableAgent,
  Board,
  CreateWorkItemFromMessageRequest,
  CreateWorkItemLinkRequest,
  Milestone,
  OrchestrateWorkItemsRequest,
  Orchestration,
  OrchestrationSpec,
  OrchestrationTimings,
  ReviewGateDetail,
  ReviewRoleInfo,
  ReviewRound,
  RelaunchOrchestrationRequest,
  WorkflowDefinition,
  ForYouPage,
  ForYouSnooze,
  WorkItem,
  WorkItemRef,
  WorkItemCause,
  WorkItemChanges,
  WorkItemDetail,
  WorkItemHistoryEntry,
  WorkItemHistoryValue,
  WorkItemFilter,
  WorkItemPage,
  WorkItemPageQuery,
  BoardQuery,
  WorkItemLink,
  WorkItemOrchestrationDraft,
  WorkOnWorkItemRequest,
  WorkOnWorkItemResult,
  FileDiff,
} from '@claudio/shared';
import type { ClaudioMcpToolset } from '@claudio/mcp';
import { ChatRetention, type RetainedChat } from './chat-retention.ts';
import { runsIn, type Subsystem } from './subsystems.ts';
import { CLAUDIO_LANGUAGES, claudioLanguage, DEFAULT_ASSISTANT_MODEL, displayTitle, errorMessage, isEffort, NotFoundError, workItemKey, type ClaudioAssistantMarker, type DecisionRecord, type Effort, type GuardStatus, type LessonList, type LessonSettings, type LessonStatus, type LimitWait, type ProjectCodeHost, type ProviderId, type RunGuardEvent, type ToolPolicy } from '@claudio/shared';
import { LEGACY_PROVIDER } from './chat-records.ts';
import { effortOption, resolveEffort, usedEffort } from './effort.ts';
import { rulesOnDriver } from './tool-policy.ts';
import pkg from '../package.json' with { type: 'json' };
import { AccountStore, DEFAULT_ID, isOut, PluginReconciler, readCache, SignInReconciler } from '@claudio/accounts';
import { ProviderRotation, openWaitOf, probeTargets } from './rotation.ts';
import { continueCutTurns } from './restart-resume.ts';
import type { ChatWork } from './chat-service.ts';
import { TelemetryService, telemetryRelease } from './telemetry-service.ts';
import { TelemetryStore } from './telemetry-store.ts';
import { meshDeathError, ProcessExitError, telemetryIdentity, TelemetryReports } from './telemetry-reports.ts';
import { reportStartFailure as reportStart } from './telemetry-start.ts';
import { AppSettingsStore } from './app-settings.ts';
import { createSettingsRegistry, type SettingsRegistry } from './settings-registry.ts';
import { startGuardSweep } from './guards/files.ts';
import { GuardLauncher, type GuardRequest } from './guards/launch.ts';
import { guardPolicyOf } from './guards/resolve.ts';
import type { ChatGuardPlan } from './live-chat.ts';
import type { AgentNotification } from './chat-fold.ts';
import { GuardSettingsStore } from './guards/settings.ts';
import { GuardEventStore } from './guards/events.ts';
import { SpendGate } from './spend.ts';
import { DashboardLayoutStore } from './dashboard-layouts.ts';
import { stateFromRun } from './chat-model.ts';
import { chatLinkName, WorkItemError, WorkItemService, type WorkItemLinkState } from './work-items.ts';
import { DEFAULT_DOCUMENTS_PATH, DocumentError, DocumentService, type DocumentsPlace } from './documents.ts';
import { documentsLine, ItemDocumentsError, syncItemDocuments, withDocumentsLine } from './item-documents.ts';
import { canBranch, existingItemWorktree, itemWorktree, orchestrationDraft, startOptions, titleFromMessage, WORK_CAUSE, WorkItemAutomation, workItemPrompt } from './work-links.ts';
import { TunnelManager } from './tunnel.ts';
import { LanListener } from './lan.ts';
import { MeshHost } from './mesh-host.ts';
import { SharedProjects } from './shared-projects.ts';
import { SharedMemory } from './shared-memory.ts';
import { IntakeService } from './intake.ts';
import { forYou, mentionNames, snoozeForYou, unsnoozeForYou } from './for-you.ts';
import { MeshCoordination } from './mesh-coordination.ts';
import { MyDevicesSpace } from './mesh/my-devices-space.ts';
import { chatWakeHost } from './coordination/index.ts';
import { claudioDocuments, cliExec, detectDeviceKind, DeviceAutoUpdateRuns, DeviceAutoUpdateStore, linuxHasBattery, profileSecrets, readCapacity, type MeshMethods, type MeshMineMethod, type ProfileWiring, type RunSlots } from './mesh/index.ts';
import { gatewayTransport, PlacementEntry, PlacementSettingsStore, PlacementTarget } from './placement/index.ts';
import { DeviceCopies } from './copies/index.ts';
import { LAN_TLS_CAPABILITY } from './lan-tls.ts';
import { ContextControl } from './context-control.ts';
import { ChatNotes } from './context-notes.ts';
import { ChatService, ChatStartError, type Placement, type RunningCounts } from './chat-service.ts';
import { ChatManager, type ChatConfinement, type ChatRuntime, type CoordinationAccess, type GuardSubject, type MeshChatView, type RunResult } from './chats.ts';
import { Connectors } from './connectors.ts';
import { ProjectDocsError, ProjectDocsService } from './project-docs.ts';
import type { TranscriptSummary } from './cli-facts.ts';
import { CliCanaryWatch } from './cli-canary.ts';
import { detectCli, execCli, getAuthStatus, type CliAuth } from './cli.ts';
import { CliVersionWatch } from './cli-version.ts';
import { ReleaseWatch } from './release-watch.ts';
import { ServerUpdates } from './updates/server-update.ts';
import { DesktopUpdates } from './updates/desktop-update.ts';
import { CliInstaller } from './updates/cli-install.ts';
import { resolveClaudeBin } from './claude-bin.ts';
import { claudeCodeManifest } from './providers/claude-code/manifest.ts';
import { storageReport } from './storage.ts';
import { ConfigExplorer } from './config/explorer.ts';
import { SettingsFiles } from './config/files.ts';
import { ChangeWatcher } from './change-watcher.ts';
import { Changes, type ChangeScope, type DiffOptions } from './changes.ts';
import { CredentialStore, type StoredCredentials } from './credentials.ts';
import { childEnv, useVaultForChildren } from './child-env.ts';
import { SecretVault } from './secret-vault.ts';
import { LoginService } from './setup/logins.ts';
import { setupMethods } from './setup/methods.ts';
import { Db } from './db.ts';
import { ChatUploads } from './chat-uploads.ts';
import { HealthMonitor, HealthService } from './health-service.ts';
import { permissionEvents, runRef, runRefOr, SessionsWatcher } from './event-sources.ts';
import { EventBus } from './events.ts';
import type { ProviderDriver, SessionInit } from './providers/driver.ts';
import { ClaudeCodeDriver } from './providers/claude-code/driver.ts';
import { CodeHostDetector } from './hosts/detector.ts';
import { CodeHostsSettingsStore } from './hosts/settings.ts';
import { DEFAULT_MESH_CALLS, TrackersSettingsStore } from './trackers/settings.ts';
import { TrackerError, TrackerImportService, type TrackerAccess } from './trackers/import.ts';
import { TrackerSyncService } from './trackers/sync.ts';
import { MeshTrackerSync, NOT_READY_ROUTE, sharedProjectIdsOnDisk } from './trackers/mesh-bridge.ts';
import { TrackerDetector } from './trackers/detector.ts';
import { YoutrackCredentialStore } from './trackers/youtrack/credentials.ts';
import { runHostCall } from './hosts/exec.ts';
import { ChildProcesses } from './child-processes.ts';
import { youtrackIssueUrl } from './trackers/youtrack/adapter.ts';
import { ProviderDetector } from './providers/detector.ts';
import { PROVIDER_MANIFESTS, ProviderRegistry } from './providers/registry.ts';
import { ProvidersSettingsStore } from './providers/settings.ts';
import { bareImportPath, normalizeRemote, RepoIndex, RepoPlaces, type Place } from './repos.ts';
import { TranscriptFolds } from './transcript-folds.ts';
import { lanesRoot } from './evals/lanes.ts';
import { PermissionBroker } from './permissions.ts';
import { PushService, riskLine } from './push.ts';
import { claudioMcp, claudioMcpSync, chatMcpSync, dynamicClaudioServer, assistantChatOptions, type ClaudioMcpIdentity, type ClaudioMcpLaunch, type AssistantChatOptions, type ChatMcpLaunch } from './claudio-mcp.ts';
import { claudioAssistantPrompt } from './claudio-assistant-prompt.ts';
import { ChatTools, ToolPresetStore, writeMcpConfigSync } from './chat-tools.ts';
import { McpConfig } from './config/mcp.ts';
import { ConfigResources } from './config/resources.ts';
import { projectScope, userScope, type ConfigScope } from './config/scope.ts';
import { Plugins } from './plugins.ts';
import { UploadStore } from './uploads.ts';
export { UPLOAD_LIMITS } from './uploads.ts';
export { escapeMentions, jsonForPrompt, unescapeMentions } from './prompt-data.ts';
import { MemoryStore } from './memory.ts';
import { JournalService } from './journal.ts';
import { listParam, MemoryIndex, MemorySearchError, type MemorySearchQuery } from './memory-search/index.ts';
import { EMPTY_SECTION, type LessonSection } from './lessons/render.ts';
import { escapeMentions } from './prompt-data.ts';
import { PASTED_NOTE } from './prompt-rules.ts';
import { commandsOf, coordinationPrompt, meshAccess, ownAccess, shellOf, type MeshAccess, type MeshRunRef } from './coordination/toolset.ts';
import { hasHostedRemote } from './share-key.ts';
import { LessonService } from './lessons/service.ts';
import { LessonStore } from './lessons/store.ts';
import { MemoryProposalService } from './memory-proposals.ts';
import { ReviewStore } from './review-store.ts';
import { DEFAULT_ROLE_BODIES, readRole, REVIEW_ROLES, roleFileName, type ReviewRole } from './review-roles.ts';
import { Orchestrator, PUSH_DENIED, summarizeOrchestration, validateEffort, type LaunchOrigin } from './orchestrator.ts';
import { orchestrationTimings } from './orchestration-timings.ts';
import { loadConfig, type CoreConfig } from './paths.ts';
import { admissionLimitsFrom, chatProcessUsage, readSystemLoad } from './system-load.ts';
import { samplerSettingsFrom, SystemSampler } from './system-history.ts';
import { recentProcessTable } from './processes.ts';
import { byStart, EXPORTED_ORIGINS, type ProjectExportSource } from './project-export.ts';
import { candidateKey, projectCandidates, ProjectSuggestions, suggestionExclusions } from './project-suggestions.ts';
import { parseKeyPrefix, parseModules, parseProjectSettings, parseProjectSetup, ProjectSettingsStore, settingsChanges } from './project-settings.ts';
import { PROJECT_TEMPLATES } from './project-templates.ts';
import { attachProject, ProjectStore, type ChatPlace, type ProjectRecord } from './projects.ts';
import { AuthStore } from './security/auth.ts';
import { ServerIdentity, lanTlsFingerprint } from './meta.ts';
import { recognizeSecrets } from './decisions/redact.ts';
import { Scheduler, spendHeldReason } from './schedules.ts';
import { SessionStore } from './sessions.ts';
import { AgentCatalog } from './agent-catalog.ts';
import { agentsDefinitionFile } from './agents-file.ts';
import { EvalConsents, EvalDefinitionStore, EvalFileError, evalTargetPath } from './evals/definition.ts';
import { EvalJudge } from './evals/judge.ts';
import { EvalRunner } from './evals/runner.ts';
import { EvalService } from './evals/service.ts';
import { HarnessService } from './harnesses/service.ts';
import { loadHarnessedEngine } from './harnesses/harnessed.ts';
import { EvalStore } from './evals/store.ts';
import { TeamService } from './team.ts';
import { FlowError, FlowService, stagePolicy, type FlowLaunch } from './flow.ts';
import { ChangeRequestService } from './change-requests.ts';
import { ChecksService } from './hosts/checks-service.ts';
import { MergeService, type MergeTarget } from './hosts/merge-service.ts';
import { mergeTargetOf } from './hosts/merge-target.ts';
import { ReviewsService } from './hosts/reviews-service.ts';
import { WebhookStore } from './webhook-store.ts';
import { WebhookSecrets } from './hosts/webhook-secrets.ts';
import { WebhookReceiver } from './hosts/webhook-receiver.ts';
import { WebhooksService } from './hosts/webhooks-service.ts';
import { OrchestrationPullRequestService } from './orchestration-pull-requests.ts';
import { codeHostAdapter, PullRequestService, PullRequestWatcher, type ApproveResult } from './pull-requests.ts';
import { AssistantError, AssistantService, type AssistantKnown, type AssistantLaunch, type AssistantProject } from './assistant.ts';
import { assistantGit } from './assistant-sources.ts';
import { git, gitAsyncText, isGitRepo, isGitRepoAsync, mainCheckout } from './git.ts';
import { hostOf } from './work-item-rows.ts';
import { DecisionEngine } from './decisions/engine.ts';
import { LessonMiningQueue } from './lessons/queue.ts';
import { runMiner } from './lessons/miner.ts';
import { DEFAULT_LESSON_SETTINGS, LessonSettingsStore } from './lessons/settings.ts';
import { SignalRecorder } from './lessons/signals.ts';
import { ChecksFix } from './decisions/checks-fix.ts';
import { IssueTriage } from './decisions/issue-triage.ts';
import { ReviewTriage } from './decisions/review-triage.ts';
import { DecisionResolvers } from './decisions/resolve.ts';
import { CliDecisionProvider, decisionRoute } from './decisions/providers/cli.ts';
import { providerLimitOf, type ProviderLimitSource } from './providers/limits.ts';
import { JevProvider } from './decisions/providers/jev.ts';
import { DecisionCredentialStore, DecisionSettingsStore, ModelFallbackStore } from './decisions/settings.ts';
import { DEFAULT_SUPERVISOR_PRESET, Supervisor, toolsOfRules, type SupervisorAnswer, type SupervisorQuestion } from './supervisor.ts';
export { DECISION_POINTS, decisionPoint } from './decisions/points.ts';
export { maskSecrets, recognizeSecrets, redactState, SECRET_MASK } from './decisions/redact.ts';
export { DecisionCredentialStore, DecisionSettingsStore, DEFAULT_DECISION_SETTINGS } from './decisions/settings.ts';
export { labelsFromOutcomes, parseQuestions, ReplayRunner } from './decisions/replay.ts';
export { DecisionActivationError } from './decisions/engine.ts';
export { hashQuestions, questionsHash } from './decisions/questions-hash.ts';
import { questionsHash } from './decisions/questions-hash.ts';
import { listWorkflowDefinitions } from './workflows.ts';
import { encodeProjectId, Workspace } from './workspace.ts';
import { TerminalService } from './terminals/service.ts';
import { TerminalSettingsStore } from './terminals/settings.ts';
import { TerminalStore } from './terminals/store.ts';
import { OpenAiConversationStore } from './openai/conversations.ts';
import { Workspaces, workspaceSettingsFromEnv } from './workspaces/index.ts';
import { declaredToolsGuard } from './guards/declared.ts';
import { OpenAiResponseStore } from './openai/responses-store.ts';
import { OpenAiChatPromptStore } from './openai/system-prompt.ts';

export { parseMcpScope } from './config/mcp.ts';
export { DEFAULT_TOOL_PRESETS } from './chat-tools.ts';
export { MCP_ENTRY_ENV } from './claudio-mcp.ts';
export { type TerminalClient, type TerminalConnection } from './terminals/service.ts';
export { TerminalError } from './terminals/errors.ts';
export type { PeerVerdict } from './terminals/peer.ts';
export { RESOURCE_KINDS } from './config/resources.ts';
export { parseVariant } from './config/scope.ts';
export { acquireDataDirLock, DataDirLockedError, DATA_DIR_LOCK_FILE } from './data-dir-lock.ts';
export { dataDirFrom, headlessStartProblems, loadConfig, PROVIDER_HOME_ENV, type CoreConfig, type HeadlessStart, type LanSwitch } from './paths.ts';
export { DEFAULT_LAN_PORT, LanListener, LanRefusedError, type LanNetwork, type LanRequestHandler, type LanUpgradeHandler } from './lan.ts';
export { LAN_TLS_CAPABILITY, ensureLanCertificate, lanCertificateFingerprint } from './lan-tls.ts';
export * from './placement/index.ts';
export {
  COPIES_CAP_BYTES,
  COPIES_FREE_FLOOR_BYTES,
  COPIES_MAX_AGE_DAYS,
  COPIES_MISSING_GRACE_MS,
  COPY_PROJECT,
  CopiesError,
  copyCheck,
  CopyContinuer,
  CopyPuller,
  CopyReader,
  CopySource,
  Continuations,
  DEVICE_COPIES_DIR,
  DEVICE_COPIES_SETTINGS_FILE,
  DeviceCopies,
  DeviceCopiesSettingsStore,
  DeviceCopyStore,
  GitFacts,
  isCopyDevice,
  isCopyPath,
  PIECE_BYTES,
  readGitFacts,
  type CopiesContext,
  type CopyPiece,
  type DeviceChatRow,
  type DeviceContinuationRow,
  type DeviceCopiesDeps,
  type DeviceOrchestrationRow,
  type DevicePullRow,
  type ManifestAnswer,
} from './copies/index.ts';
export { DEFAULT_MESH_SETTINGS, MESH_DATA_DIR, MESH_SETTINGS_FILE, MeshHost, MeshRequestError, meshArgs, meshEventFor, parseProfileSwitches, PROFILE_LEDGER_FILE, type MeshHostOptions } from './mesh-host.ts';
export {
  DeviceRefused,
  AUTO_UPDATE_FIRST_DELAY_MS,
  AUTO_UPDATE_INTERVAL_MS,
  AUTO_UPDATE_KEEP_RUNS,
  AUTO_UPDATE_VIEW_RUNS,
  DEFAULT_DEVICE_AUTO_UPDATE_SETTINGS,
  DEVICE_AUTO_UPDATE_FILE,
  DeviceAutoUpdateError,
  DeviceAutoUpdater,
  DeviceAutoUpdateRuns,
  DeviceAutoUpdateStore,
  PER_DEVICE_CONCURRENCY,
  VIEW_BUDGET_BYTES,
  readJsonAnswer,
  FORWARD_MAX_BODY,
  FORWARD_METHODS,
  LOCAL_API_RANGE,
  MESH_BIN_ENV,
  MeshError,
  UPDATE_TIMEOUT_MS,
  VIEW_TIMEOUT_MS,
  apiFit,
  checkForwardPath,
  connectionLost,
  deviceActor,
  deviceForbidden,
  devicesChats,
  devicesNotifications,
  devicesOrchestrations,
  forwardFailure,
  forwardRequestHeaders,
  forwardResponseHeaders,
  forwardTarget,
  isDeviceActor,
  isForwardRefusal,
  queryWithoutToken,
  retryWhenLost,
  sensitiveRead,
  updateDevices,
  type DeviceAnswer,
  type DeviceCall,
  type DeviceAutoUpdaterOptions,
  type DeviceCaller,
  type UpdateRules,
  type ForwardClient,
  type ForwardFailure,
  type ForwardInboundHandler,
  type ForwardInboundRequest,
  type ForwardMethod,
  type ForwardRefusal,
  type ForwardReply,
  type ForwardResponse,
  type ForwardSocket,
  type ForwardUpgrade,
  type MeshErrorReason,
} from './mesh/index.ts';
export { runsIn, SUBSYSTEMS, type Subsystem } from './subsystems.ts';
export { installProcessGuards } from './launcher/process-guards.ts';
export { ChatRetention, type RetainedChat } from './chat-retention.ts';
export { WorkspaceRefusal } from './workspaces/index.ts';
export * from './openai/index.ts';
export { parseGuardOverride } from './guards/settings.ts';
export { GUARD_ENTRY_ENV } from './guards/preflight.ts';
export { type GuardRequest } from './guards/launch.ts';
export { GuardEventStore } from './guards/events.ts';
export { decide as decideGuard } from './guards/decide.ts';
export { DEFAULT_LIMITS as GUARD_DEFAULT_LIMITS, type GuardRulesFile } from './guards/input.ts';
export { guardsWeakened, projectGuardsWeakened } from './guards/resolve.ts';
export { AppSettingsStore, RuntimeHosts } from './app-settings.ts';
export { TelemetryService, type TelemetryServiceDeps } from './telemetry-service.ts';
export { TelemetryStore, type TelemetryOutboxRow, type UsageCount } from './telemetry-store.ts';
export type { TelemetryBuild } from './telemetry-build.ts';
export { ProcessExitError, TelemetryEnvelopeError, TelemetryReports } from './telemetry-reports.ts';
export { tapConsole, type LogLevel, type ReportContext } from '@claudio/telemetry/node';
export type { TelemetryArea } from '@claudio/telemetry';
export { SettingsError } from './settings-registry.ts';
export type { ChatRuntime, RunResult } from './chats.ts';
export { AccountSwitchRefusal, ChatNotFoundError, ChatRefusal, MemoryRefusal, RunSlotRefusal } from './chats.ts';
export { REVIEW_ROLES, type ReviewRole } from './review-roles.ts';
export { ChatConflictError, DEFAULT_ORIGINS } from './chat-service.ts';
export { AgentMessageRefusal, AgentMessages, BRIDGE_UNAVAILABLE_MS, BRIDGE_WAIT_MAX_S, type AgentMessage } from './agent-messages.ts';
export * from './coordination/index.ts';
export { BRIDGE_MOD_FILES, BRIDGE_MOD_NAME, BRIDGE_MOD_VERSION, bridgeModDir, writeBridgeMod } from './bridge-mod.ts';
export { summarizeOrchestration, type LaunchOrigin } from './orchestrator.ts';
export { ServerUpdateRefusal } from './updates/server-update.ts';
export { DesktopUpdateRefusal, DesktopUpdates, type SystemctlRunner } from './updates/desktop-update.ts';
export { resolveClaudeBin, type ClaudeBinOptions } from './claude-bin.ts';
export { CliInstallRefusal } from './updates/cli-install.ts';
export { RELAUNCH_EXIT_CODE, RESTART_EXIT_CODE } from './launcher/protocol.ts';
export { ProviderRotation, RunNowRefusal, effectiveOnLimit, openWaitOf } from './rotation.ts';
export { EvalService } from './evals/service.ts';
export { EvalStartError } from './evals/runner.ts';
export { EvalFileError } from './evals/definition.ts';
export { exportRun } from './evals/export.ts';

export { chatState } from './chat-model.ts';
export { usageReport, type ChatSpend } from './usage-report.ts';
export { orchestrationTimings } from './orchestration-timings.ts';
export { ContextControl } from './context-control.ts';
export { ChatNotes, compactText, ContextRefusal, SESSION_NOTE_INSTRUCTIONS, TYPED_COMPACT } from './context-notes.ts';
export { usageBreakdown, usageSeries } from './usage-series.ts';
export { parseChangeScope, parseDiffContext, type DiffOptions } from './changes.ts';
export { chatToMarkdown, exportFilename } from './chat-export.ts';
export { deriveKeyPrefix, parseProjectSettings, parseProjectSetup } from './project-settings.ts';
export { PROJECT_TEMPLATES } from './project-templates.ts';
export { agentFileContent, RECORDS_IN_ENGLISH, TeamError, templateTeam } from './team.ts';
export { DENIED_TOOLS } from './assistant.ts';
export { assistantLanguage } from './assistant-answer.ts';
export { parseFlowRunQuery } from './flow.ts';
export { changeRequestRefusal, type ChangeRequestFix } from './change-requests.ts';
export { WebhooksError } from './hosts/webhooks-service.ts';
export { MergeError } from './hosts/merge-service.ts';
export { OrchestrationPullRequestError } from './orchestration-pull-requests.ts';
export { projectExportFilename, projectToJson, projectToMarkdown } from './project-export.ts';
export { Db, MAX_AUDIT_PATH } from './db.ts';
export { WorkItemError, type SharedItemSnapshot, type SharedItemsPolicy, type WorkItemCommentContext } from './work-items.ts';
export { SharedMemory, type SharedMemoryOptions } from './shared-memory.ts';
export { DEFAULT_APPROVAL_RULE, DEFAULT_INTAKE_POLICY, SHARED_PROJECTS_FILE, SharedProjectError, SharedProjects, type SharedProjectRead, type SharedProjectsOptions } from './shared-projects.ts';
export { IntakeService, isAssigned, type IntakeArrival, type IntakeOutcome, type IntakeServiceOptions } from './intake.ts';
export { FOR_YOU_PAGE, FOR_YOU_PAGE_MAX, forYou, mentionNames, mentionPattern, type ForYouOptions } from './for-you.ts';
export { MeshTrackerSync, type MeshTrackersOptions } from './trackers/mesh-bridge.ts';
export { isTrackerSyncPost, OWNER_RENEW_MS, OWNER_STALE_MS, TRACKER_SYNC_MARK } from './trackers/mesh-sync.ts';
export { MESH_WAKE_FILE, MeshCoordination, parseWakePolicy, type CoordinationChats, type MeshCoordinationOptions } from './mesh-coordination.ts';
export { MemoryIndex, MemorySearchError, MEMORY_TOKENIZER, type MemorySearchQuery } from './memory-search/index.ts';
export { DOCUMENT_CONTENT_MAX } from './documents.ts';
export { AuthStore, DESKTOP_ACTOR } from './security/auth.ts';
export { BASE_CAPABILITIES, INSTANCE_FILE, ServerIdentity, lanTlsFingerprint, readInstanceId } from './meta.ts';
export { CHAT_TOKEN_MAX_AGE_MS, CHAT_TOKEN_PREFIX, ChatTokenStore, chatActor } from './security/chat-tokens.ts';
export { type FetchLike } from './security/oidc.ts';
export { redactSecrets } from './security/redact.ts';
export { previewCron } from './schedules.ts';
export { SpendGate, localDayOf, localDayWindow } from './spend.ts';
export { EventBus, type ClaudioEventInput } from './events.ts';
export { defaultProvidersSettings } from './providers/settings.ts';
export { LessonStore } from './lessons/store.ts';
export { resolveUserPath } from './providers/path.ts';
export { idOfEndpoint } from './push.ts';
/** How long a hint written straight to a subagent is waited for before the lead is asked to pass it on */
const SUBAGENT_HINT_WAIT_MS = 25_000;

export { Supervisor, supervisorModeOf, SupervisorConflictError, type SupervisorAnswer, type SupervisorQuestion } from './supervisor.ts';

// Read from the package rather than written into this file: the release tooling then only edits
// package.json files, and never has to rewrite source to bump a version.
const CLAUDIO_VERSION = pkg.version;

/** Reports an error that kept the server from starting, before the process ends (docs/plans/telemetry.md, Q3) */
export const reportStartFailure = (error: unknown, options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {}): Promise<void> =>
  reportStart(error, {
    ...options,
    identity: (config) => ({ ...telemetryRelease(CLAUDIO_VERSION), ...telemetryIdentity(config, CLAUDIO_VERSION, options.env) }),
  });
const SYSTEM_TTL_MS = 30_000;
/** How long one reading of the overview's chats serves every caller, when no event says it changed */
const OVERVIEW_TTL_MS = 2_000;

/** The part of the overview read from the chats: what costs a listing, and is shared */
interface OverviewChats {
  glance: Awaited<ReturnType<ChatService['glance']>>;
  running: RunningCounts;
}

/** How long a shutdown waits for what it ended to write its last rows before the database closes: past a chat's stop grace */
const SHUTDOWN_GRACE_MS = 8_000;
/**
 * How long a restart waits for my other devices to say which of its cut turns they continued
 * (docs/plans/chats-across-devices.md, "The origin comes back"); past it, it goes on as before copies
 */
const CONTINUATIONS_WAIT_MS = 10_000;

/** Resolves when `work` settles or after `ms`, whichever comes first; never rejects */
function boundedWait(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref();
  });
  return Promise.race([work.then(() => undefined, () => undefined), deadline]).finally(() => clearTimeout(timer));
}
/** A memory search ref that names a journal entry */
const JOURNAL_REF = 'journal:';
/** What a superseded decision keeps of its score: still found, below what holds (docs/mesh-shared-memory.md) */
const SUPERSEDED_WEIGHT = 0.25;
/** How often an idle account's usage cache is read again */
const ACCOUNTS_CACHE_MS = 5 * 60_000;
/** A burst of account changes (a refresh reads every account in turn) is one `accounts.changed` */
const ACCOUNTS_CHANGED_DEBOUNCE_MS = 250;
/** The provider whose limit is the account in use's */
const CLAUDE_PROVIDER: ProviderId = 'claude-code';
/** How long a check of the account in use is good for */
const ACCOUNT_CHECK_MS = 30 * 60_000;
/** A wait's `get_usage` probe gives up after this: it takes seconds, and the next look asks again */
const WAIT_PROBE_TIMEOUT_MS = 30_000;

/** A system read before the account in use is added to it, which is done on every answer */
type SystemRead = Omit<SystemInfo, 'uptimeSec' | 'models' | 'auth' | 'profile'> & { auth: CliAuth };

/** A session's directory: the worktree the CLI recorded when it ran in one, else where it started. */
const placeOf = (s: TranscriptSummary): ChatPlace => ({ cwd: s.worktree?.path ?? s.projectPath, updatedAt: s.updatedAt });

/** Facade wiring every core service together; the API layer only talks to this. */
export class Core {
  readonly config: CoreConfig;
  /** What this server registers and starts (`CLAUDIO_PROFILE`; docs/plans/headless-image.md, D2) */
  readonly profile: ServerProfile;
  private readonly startedSubsystems = new Set<Subsystem>();
  /** Deletes idle chats in headless (D15); null in a profile that keeps them */
  private retention: ChatRetention | null = null;
  readonly db: Db;
  readonly telemetry: TelemetryService;
  /** What this installation reports, its own and what the page and its other processes post */
  readonly telemetryReports: TelemetryReports;
  /** Which chat a stateless OpenAI client's history belongs to (docs/openai-compatible-api.md) */
  readonly openaiConversations: OpenAiConversationStore;
  /** The responses `POST /v1/responses` stored for `previous_response_id` (docs/openai-compatible-api.md, phase 5) */
  readonly openaiResponses: OpenAiResponseStore;
  /** The two parts of each API chat's system prompt (docs/openai-compatible-api.md, "The system prompt") */
  readonly openaiChatPrompts: OpenAiChatPromptStore;
  /** Ephemeral copies of source trees made from a `tar.gz` (docs/plans/headless-image.md, D7) */
  readonly workspaces: Workspaces;
  private readonly reviewStore: ReviewStore;
  /** Every change worth telling a client about; what `GET /api/events` streams */
  readonly events = new EventBus();
  /**
   * Which agents are on this machine and whether each is ready: one cache, one TTL, and
   * `providers.changed` when a status changes. Claude Code's reading is the system read below, so the
   * CLI is asked once for both.
   */
  readonly providers: ProviderDetector;
  /** Which providers are on, their order, the default and binary overrides (`providers.json`) */
  readonly providersSettings: ProvidersSettingsStore;
  /**
   * Which code host CLIs (`gh`, `glab`) are on this machine, who is signed in to which host, and
   * `hosts.changed` when a status changes. A project's readiness runs its own probes instead.
   */
  readonly hosts: CodeHostDetector;
  /** The probes and host calls this core started, ended and waited for by `shutdown` */
  private readonly children = new ChildProcesses();
  /** Which code hosts are on and a binary of the person's own (`hosts.json`) */
  readonly hostsSettings: CodeHostsSettingsStore;
  /** Which issue trackers are on and a binary of the person's own (`trackers.json`) */
  readonly trackersSettings: TrackersSettingsStore;
  /** Whether each issue tracker is ready: a host's tracker reads its host's CLI and sign-in */
  readonly trackers: TrackerDetector;
  /** The YouTrack instance and token `youtrack-app` is handed (`youtrack-credentials.json`, decision 3) */
  readonly youtrackCredentials: YoutrackCredentialStore;
  readonly permissions: PermissionBroker;
  /** Processes and live streams of the chats Claudio drives */
  readonly runtime: ChatManager;
  /** The chats the API serves: the transcript, the runtime and the CLI's own list, as one */
  readonly chats: ChatService;
  /** The chat's context window: its breakdown, Compact now and the rows of every compaction */
  readonly context: ContextControl;
  /** Session notes: the summary a compaction continued from, kept per chat */
  readonly notes: ChatNotes;
  readonly sessions: SessionStore;
  readonly orchestrator: Orchestrator;
  /** Today's spend against the daily cap: the start gate every automated unit of work asks (docs/plans/agent-run-improvements.md) */
  readonly spend: SpendGate;
  /** What a task, the integration branch or a chat has changed on disk */
  readonly changes: Changes;
  /** What a chat's health is read from: the calls it made, the history of how long commands take */
  readonly health: HealthService;
  private readonly healthMonitor: HealthMonitor;
  /** The optional model that drafts a hint when a worker's health turns bad; off unless the `supervisor.intervene` point says otherwise */
  readonly supervisor: Supervisor;
  /** The decision engine's settings (`decisions.json`) and its Jev key (`decision-credentials.json`, never returned) */
  readonly decisionSettings: DecisionSettingsStore;
  readonly modelFallbacks: ModelFallbackStore;
  readonly decisionCredentials: DecisionCredentialStore;
  /** The one door every decision point asks through; providers register themselves on it */
  readonly decisions: DecisionEngine;
  /** The `lesson_signals` rows a transcript cannot tell: a person's deny, a rewind, a rejected proposal */
  readonly lessonSignals: SignalRecorder;
  /** Turns a chat's corrections into lesson proposals, one miner run at a time (docs/plans/lessons.md, "Mining") */
  readonly lessonQueue: LessonMiningQueue;
  private readonly decisionResolvers: DecisionResolvers;
  readonly schedules: Scheduler;
  /** Web Push: the VAPID keypair, the installs registered to be woken, and the sender behind them */
  readonly push: PushService;
  readonly files: SettingsFiles;
  readonly explorer: ConfigExplorer;
  readonly plugins: Plugins;
  readonly memory: MemoryStore;
  readonly mcp: McpConfig;
  readonly toolPresets: ToolPresetStore;
  readonly connectors: Connectors;
  /** The Claude Docs each project knows, read and created through the Docs connector */
  readonly projectDocs: ProjectDocsService;
  readonly resources: ConfigResources;
  /** The agents a chat started in a folder can run as (`POST /chats` with `agent`) */
  readonly agents: AgentCatalog;
  readonly credentials: CredentialStore;
  /** The first setup's sign-ins: a key or a device code per tool, one live session per tool and host */
  readonly logins: LoginService;
  /** `secrets.json`: what a CLI reads from its environment, sealed, handed to that CLI's processes only */
  readonly vault: SecretVault;
  private readonly releaseVault: () => void;
  /** How the API is guarded: the auth mode, the token hash and read-only */
  readonly security: AuthStore;
  /** The person's own shells: opened by them, never driven by an agent. See docs/plans/terminal.md */
  readonly terminals: TerminalService;
  /**
   * The settings that change at runtime (`app-settings.json` under the environment), and the exact
   * hosts answered beside the allowlist. What applies now is read here, never from `config`
   */
  readonly appSettings: AppSettingsStore;
  /** Every server-side setting a row can reset, by its `data-setting` id, and the projects that override them */
  readonly settings: SettingsRegistry;
  /** The global guard settings, `guards.json` (docs/plans/guards.md); the same store is `core.guards` */
  readonly guards: GuardSettingsStore;
  /** Resolves, checks and writes the guard of every launch path (docs/plans/guards.md) */
  readonly guardLauncher: GuardLauncher;
  /** The guards' audit trail, `guard_events` (docs/plans/guards.md) */
  readonly guardEvents: GuardEventStore;
  /** Each Home's layout, per project and for All projects: `dashboard-layouts.json` */
  readonly dashboardLayouts: DashboardLayoutStore;
  /** The tunnel through `tailscale serve`: lends the node's verified name to `appSettings.runtimeHosts` */
  readonly tunnel: TunnelManager;
  /** The second listener, on the local network: lends its addresses to `appSettings.runtimeHosts` while it listens */
  readonly lan: LanListener;
  /** The person and their devices, over the `claudio-mesh` daemon it runs (docs/people.md) */
  readonly mesh: MeshHost;
  /** Projects shared with other people through the mesh, their boards kept equal to the shared log (docs/mesh-shared-projects.md) */
  readonly sharedProjects: SharedProjects;
  /** What this person's Claudio does with a shared project's item assigned to them (plan §3.1) */
  readonly intake: IntakeService;
  /** A shared project's journal as the project's shared memory, with its approvals (docs/mesh-shared-memory.md) */
  readonly sharedMemory: SharedMemory;
  /** Claims, messages between agents and the wake policy over the shared projects (docs/mesh-coordination.md) */
  readonly meshCoordination: MeshCoordination;
  /** The private space between the person's own devices (docs/my-devices-channel.md) */
  readonly myDevices: MyDevicesSpace;
  /** A shared project's trackers: who syncs them, and their issues as fields of the shared items (docs/mesh-trackers.md) */
  get meshTrackers(): MeshTrackerSync {
    if (!this.meshTrackerSync) throw new Error('the tracker sync of shared projects is not built yet');
    return this.meshTrackerSync;
  }
  /** Built after the shared projects, which it reads; the trackers' services ask it from before */
  private meshTrackerSync: MeshTrackerSync | null = null;
  /** Placing graph tasks on the person's other devices, and running theirs here (docs/mesh-placement.md) */
  /** The setting of Update all my devices on a schedule and its recorded runs; the API starts the scheduler (docs/mesh-devices.md) */
  readonly deviceAutoUpdate: { settings: DeviceAutoUpdateStore; runs: DeviceAutoUpdateRuns };
  readonly placement: { settings: PlacementSettingsStore; entry: PlacementEntry; target: PlacementTarget };
  /** The chats of my devices that are off: what this device serves of its own, and keeps of theirs (docs/plans/chats-across-devices.md) */
  readonly copies: DeviceCopies;
  /** Who this server is to another Claudio: `instance.json`, the API range, the capabilities (`GET /meta`) */
  readonly identity: ServerIdentity;
  readonly uploads: UploadStore;
  /** Which uploads belong to each chat, kept as rows so it holds for a chat not loaded since the start */
  readonly chatUploads: ChatUploads;
  /** What happens when Claude reaches its limit: the account to move to, else the waits and the timers behind them */
  readonly rotation: ProviderRotation;
  /** The instruction evals: files, runs and their export (docs/plans/instruction-evals.md) */
  readonly evals: EvalService;
  /** Harnesses: the libraries setting, browsing, and plan, consent and execute for a project (docs/harnesses.md) */
  readonly harnesses: HarnessService;
  /** The Claude accounts of this machine: one config dir each, chosen per process */
  readonly accounts: AccountStore;
  private accountsTimer: NodeJS.Timeout | null = null;
  /** Stops the sweep of the guard folder; set once it started */
  private stopGuardSweep: (() => void) | null = null;
  private sampler: SystemSampler | null = null;
  /** Set by `shutdown`: what was still on its way when it ran must not start anything */
  private closed = false;
  /**
   * Settles once the chats of the last run are back and what waited for them has started (or, shut
   * down first, has not). Whoever ends a Core it just made awaits it after `shutdown`, so nothing of
   * the boot is left to touch the closed database.
   */
  readonly restored: Promise<void>;
  readonly cliVersion: CliVersionWatch;
  /** What the installed CLI did under S1, S2 and S3c; see `CliCanaryWatch` */
  readonly cliCanary: CliCanaryWatch;
  /** Keeps every shared account's plugins at the default's with the CLI's own commands; see `PluginReconciler` */
  private readonly accountPlugins: PluginReconciler;
  /** The shared accounts the plugin pass last saw, so only a change of that set (not every usage reading) asks for one */
  private pluginTargetsKey = '';
  /** Copies the default's MCP sign-ins into every shared account's credentials file; see `SignInReconciler` */
  private readonly accountSignIns: SignInReconciler;
  /** The shared accounts the sign-in pass last saw */
  private signInTargetsKey = '';
  /** Whether a newer Claudio has been released: `release.json`, checked once a day */
  readonly release: ReleaseWatch;
  /** Claudio updating itself inside its container: signed bundles under /data/app (docs/plans/container-polish.md, D4) */
  readonly serverUpdates: ServerUpdates;
  /** The desktop app's package update through its root unit, and the restart onto it (docs/plans/remote-updates.md) */
  readonly desktopUpdates: DesktopUpdates;
  /** Claude Code installed in-app inside the container, under /data/cli */
  readonly cliInstaller: CliInstaller;
  readonly workspace: Workspace;
  /** Which repository each directory is in, remembered in `repo_places` (docs/plans/projects-as-repositories.md) */
  readonly repos: RepoIndex;
  private readonly projectStore: ProjectStore;
  /** What each project configures, one JSON document per project id, kept when the project is removed */
  private readonly projectSettingsStore: ProjectSettingsStore;
  private readonly projectSuggestions: ProjectSuggestions;
  /**
   * The work items of every project, kept in the shared database. Routes gate writes through
   * `workItemProject` and friends first: the store itself knows nothing of modules.
   */
  readonly workItems: WorkItemService;
  readonly documents: DocumentService;
  /** Moves items as the chats and nodes linked to them work, from the feed and the runtime's results */
  private readonly workLinks: WorkItemAutomation;
  /** Each project's team: its members' agent files plus the metadata in `settings.team` */
  readonly team: TeamService;
  /** Each project's journal: decisions, closed items and approved memory, handed to every flow run */
  readonly journal: JournalService;
  /** The memory search index over the journal, the work items and the memory files of every level */
  readonly memoryIndex: MemoryIndex;
  /** What the team proposes to remember, written to its target only once a person approves it */
  readonly memoryProposals: MemoryProposalService;
  readonly lessons: LessonService;
  /** `lessons.json`: read and changed through here so the queue and the service see the change at once */
  readonly lessonSettings: Pick<LessonSettingsStore, 'get' | 'update' | 'stored' | 'resetKeys'>;
  /** The flow by column: a team member's run when a card enters the column its role answers for */
  readonly flow: FlowService;
  /** Approved items' pull requests: opened with git and gh on the person's request, and watched until merged */
  readonly pullRequests: PullRequestService;
  /** Import and link tracker issues: what the project's tracker routes call */
  readonly trackerImport: TrackerImportService;
  readonly trackerSync: TrackerSyncService;
  private readonly pullRequestWatcher: PullRequestWatcher;
  /** The `checks.fix` decision point: asked once per failing head of an item's change request; off unless the person turns it on */
  private checksFix: ChecksFix | null = null;
  /** The change requests of orchestrations' integration branches */
  readonly orchestrationPullRequests: OrchestrationPullRequestService;
  /** The checks of a change request: the head commit's list, log tails, re-runs and cancels */
  readonly checks: ChecksService;
  readonly reviews: ReviewsService;
  readonly webhooks: WebhookStore;
  /** The 0600 files that hold each registration's signing secret; never returned by the API */
  readonly webhookSecrets: WebhookSecrets;
  /** Takes Claudio's own secrets back out of the redaction, at shutdown */
  private readonly forgetSecrets: () => void;
  /** What `POST /webhooks/:host/:registrationId` calls: verify, dedupe, then move the named rows' next read to now */
  readonly webhookReceiver: WebhookReceiver;
  /** Registers, tests, removes and re-points the hooks Claudio keeps on a repository; the receiver reads their secrets from `webhookSecrets` itself */
  readonly webhookService: WebhooksService;
  /** Merge, auto-merge and update from the base of a change request: the person's click, never a run */
  readonly merge: MergeService;
  /** `/change-requests/:id/…`: a row id of either table, resolved to the service that owns it */
  readonly changeRequests: ChangeRequestService;
  /** The project assistant: read-only runs that propose a team, resources and work items, each accepted on its own */
  readonly assistant: AssistantService;
  private readonly startedAt = Date.now();
  /**
   * The person's language, as their panel last said it (`noteLanguage`): what the chats Claudio
   * starts on its own, with no request of the person's behind them, are titled in.
   */
  private language: ClaudioLanguage = 'en';
  private readonly sessionsWatcher: SessionsWatcher;
  private readonly changeWatcher: ChangeWatcher;
  /** The chats' part of the overview being read or last read, dropped by any event that changes what it shows */
  private overviewMemo: { at: number; value: Promise<OverviewChats> } | null = null;
  private systemCache: { at: number; gen: number; value: SystemRead } | null = null;
  private systemPending: { gen: number; promise: Promise<SystemRead> } | null = null;
  private systemGen = 0;
  /** The CLI version the last system read saw, so a change reads the model lists again */
  private cliVersionSeen: string | null = null;

  constructor(config: CoreConfig = loadConfig()) {
    this.config = config;
    this.profile = config.profile;
    // The default working directory is made once, here (D9): a chat's start never creates its folder
    mkdirSync(config.workspaceDir, { recursive: true });
    // Before anything spawns a CLI: every child environment reads its credentials from here
    this.vault = new SecretVault(config);
    this.releaseVault = useVaultForChildren(this.vault);
    this.providersSettings = new ProvidersSettingsStore(config);
    this.useResolvedClaudeBin(config);
    // The detector and the runtime share the drivers, so the models a handshake lists reach the
    // driver a mapping is checked against (a move needs the target's catalog to know its model)
    const drivers = this.sessionDrivers(config);
    // Built before the store, which asks it before every run; what it reads of the runtime and the
    // canary is read when a pass runs, and none runs before `start`
    this.accountSignIns = new SignInReconciler({
      defaultDir: config.configDir,
      stateFile: join(config.dataDir, 'account-sign-ins.json'),
      targets: () => this.accounts.pluginTargets(),
      // A running CLI never has its credentials file rewritten under it; unknown counts as busy
      idle: (account) => {
        try {
          return this.runtime.liveChatsOn(account).length === 0;
        } catch {
          return false;
        }
      },
      // S6-D1: a failed `s6` check means the CLI no longer reads what this would write, and a 401 says nothing more
      stopped: () => this.cliCanary.status().result?.checks.find((c) => c.id === 's6')?.state === 'fail',
      log: (line) => console.warn(line),
      changed: () => this.accountsChangedSoon(),
      closed: () => this.closed,
    });
    this.accounts = new AccountStore({
      dataDir: config.dataDir,
      defaultDir: config.configDir,
      claude: () => config.claudeBin,
      // The boot read of the models list and the usage reads end with the core, like every probe
      onSpawn: (child) => this.children.add(child),
      // What the CLI will see, the vault's credential included: a login with no file is still one
      defaultEnvCredential: () => {
        const env = childEnv('claude-code');
        return Boolean(env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY);
      },
      // Read when an account is removed, by which time the runtime exists
      liveChatsOn: (account) => this.runtime.liveChatsOn(account),
      beforeRun: (account) => void this.accountSignIns.beforeSpawn(account),
      signInsOf: (dir) => this.accountSignIns.diff(dir),
      // Read when an account is described, by which time the reconciler exists
      pluginsOf: (dir) => this.accountPlugins.diff(dir),
    });
    this.accounts.onChange(() => this.accountsChangedSoon());
    this.providers = new ProviderDetector({
      processes: this.children,
      config,
      otherAccount: () => this.readyAccountLabel(),
      defaultExpired: () => this.accounts.find(DEFAULT_ID)?.signInState === 'expired',
      limits: this.claudeLimits(),
      registry: new ProviderRegistry(PROVIDER_MANIFESTS, drivers),
      settings: () => this.providersSettings.get(),
      emit: (event) => this.events.emit(event),
      // A getter: the binary can move under a running server (an in-app CLI update)
      commandAliases: { get 'claude-code'() { return [config.claudeBin]; } },
      readClaude: async () => {
        const { cli, auth } = await this.system();
        // Beside the reading, never inside `/health`: a free check of the account in use, at most every 30 minutes
        this.checkAccountInUse();
        return { cli, auth };
      },
    });
    this.hostsSettings = new CodeHostsSettingsStore(config);
    this.trackersSettings = new TrackersSettingsStore(config);
    this.hosts = new CodeHostDetector({
      processes: this.children,
      adapter: codeHostAdapter,
      settings: () => this.hostsSettings.get(),
      emit: (event) => {
        // A CLI that was installed or signed in changes what every project's readiness says
        this.pullRequests.forgetReadiness();
        return this.events.emit(event);
      },
    });
    this.youtrackCredentials = new YoutrackCredentialStore(config, this.vault);
    this.trackers = new TrackerDetector({
      processes: this.children,
      hosts: this.hosts,
      adapter: codeHostAdapter,
      settings: () => this.trackersSettings.get(),
      youtrackCredentials: () => this.youtrackCredentials.get(),
    });
    this.db = new Db(config);
    this.repos = new RepoIndex({ places: new RepoPlaces(this.db.connection) });
    this.reviewStore = new ReviewStore(this.db.connection);
    this.openaiConversations = new OpenAiConversationStore(this.db.connection);
    this.openaiResponses = new OpenAiResponseStore(this.db.connection);
    this.openaiChatPrompts = new OpenAiChatPromptStore(this.db.connection);
    this.permissions = new PermissionBroker();
    this.credentials = new CredentialStore(config, this.vault);
    this.security = new AuthStore(config);
    if (this.security.environmentReset) {
      // A credential changed without a request, so the row is the only trace of who changed it
      this.db.appendAudit({
        at: this.security.environmentReset.at,
        actor: 'env',
        method: 'POST',
        path: '/api/security/token',
        status: 200,
        summary: 'Replace the token from CLAUDIO_AUTH_TOKEN (CLAUDIO_AUTH_TOKEN_RESET)',
      });
    }
    if (this.security.firstRunGenerated) {
      this.db.appendAudit({
        at: this.security.firstRunGenerated.at,
        actor: 'env',
        method: 'POST',
        path: '/api/security/token',
        status: 200,
        summary: 'Generate the first-run owner token',
      });
    }
    this.security.onFirstRunUsed = (at) =>
      this.db.appendAudit({ at, actor: 'token:first-run', method: 'POST', path: '/api/security/token', status: 200, summary: 'The first-run owner token was used for the first time' });
    this.guards = new GuardSettingsStore(config.dataDir, {
      onChange: (settings) => this.events.emit({ type: 'guards.changed', title: 'Guard settings changed', settings }),
    });
    this.guardEvents = new GuardEventStore(this.db.connection);
    this.appSettings = new AppSettingsStore(config, {
      emit: (event) => {
        // `system()` carries the default permission mode, and a cached copy would show the old one
        this.forgetSystem();
        this.events.emit(event);
      },
    });
    this.telemetry = new TelemetryService({ dataDir: config.dataDir, version: CLAUDIO_VERSION, appSettings: this.appSettings, store: new TelemetryStore(this.db.connection) });
    this.telemetryReports = new TelemetryReports({
      telemetry: this.telemetry,
      dataDir: config.dataDir,
      identity: { release: this.telemetry.release, environment: this.telemetry.environment, ...telemetryIdentity(config, CLAUDIO_VERSION) },
    });
    // Also for a change made through `PUT /settings/app` or a reset: nothing waiting outlives a "no"
    this.events.observe((event) => {
      if (event.type !== 'settings.changed') return;
      this.telemetry.sync();
      this.telemetryReports.consentChanged();
    });
    this.dashboardLayouts = new DashboardLayoutStore(config, {
      hasProject: async (id) => (await this.projects()).some((p) => p.id === id),
      emit: (event) => this.events.emit(event),
    });
    this.tunnel = new TunnelManager({
      dataDir: config.dataDir,
      tailscaleBin: config.tailscaleBin,
      ...(config.tunnelPort !== null ? { port: config.tunnelPort } : {}),
      enabled: config.tunnelEnabled,
      managed: config.tailscaleManaged,
      security: this.security,
      hosts: this.appSettings.runtimeHosts,
      emit: (event) => this.events.emit(event),
      // What the tunnel does by itself; what a person asks for is audited by the API's own hook
      audit: (row) => this.db.appendAudit({ at: new Date().toISOString(), actor: 'claudio', status: 200, ...row }),
    });
    this.lan = new LanListener({
      dataDir: config.dataDir,
      switch: config.lan,
      ...(config.lanPort !== null ? { port: config.lanPort } : {}),
      ...(config.lanBind !== null ? { bind: config.lanBind } : {}),
      security: this.security,
      hosts: this.appSettings.runtimeHosts,
      emit: (event) => this.events.emit(event),
      audit: (row) => this.db.appendAudit({ at: new Date().toISOString(), actor: 'claudio', status: 200, ...row }),
    });
    // Neither outlives the guard: both are closed before the first unguarded request
    this.security.beforeUnguarded.push(
      async () => {
        await this.tunnel.stop('unguarded');
      },
      async () => {
        await this.lan.stop('unguarded');
      },
    );
    // The listener was refused for the lack of a credential; it opens once there is one
    this.security.afterGuarded.push(() => this.lan.guarded());
    this.identity = new ServerIdentity({ dataDir: config.dataDir, version: CLAUDIO_VERSION, tlsFingerprint: () => lanTlsFingerprint(this.lan) });
    this.identity.declare(LAN_TLS_CAPABILITY);
    this.workspace = new Workspace(config);
    this.cliVersion = new CliVersionWatch(config);
    this.cliCanary = new CliCanaryWatch({
      db: this.db,
      claude: () => config.claudeBin,
      log: (line) => console.warn(line),
      onSpawn: (child) => this.children.add(child),
      changed: () => {
        this.accountsChangedSoon();
        // A canary that passes again lets copies stopped by a failed `s6` go ahead
        this.accountSignIns.nudge();
      },
      closed: () => this.closed,
      // The test preload sets the flag (scripts/test-tmp-preload.mjs); a person sets the variable
      off: process.env.CLAUDIO_CLI_CANARY === 'off' || Boolean((globalThis as Record<symbol, unknown>)[Symbol.for('claudio.cliCanaryOff')]),
    });
    this.accountPlugins = new PluginReconciler({
      defaultDir: config.configDir,
      claude: () => config.claudeBin,
      targets: () => this.accounts.pluginTargets(),
      // A running CLI is never given plugins moving under it; the pass waits for the account to be idle
      idle: (account) => this.runtime.liveChatsOn(account).length === 0,
      log: (line) => console.warn(line),
      onSpawn: (child) => this.children.add(child),
      changed: () => this.accountsChangedSoon(),
      closed: () => this.closed,
    });
    // The test preload sets the flag (scripts/test-tmp-preload.mjs); a person sets the variable
    if (process.env.CLAUDIO_ACCOUNT_PLUGINS !== 'off' && !(globalThis as Record<symbol, unknown>)[Symbol.for('claudio.accountPluginsOff')]) {
      this.accountPlugins.start();
      this.accounts.onChange(() => {
        const key = JSON.stringify(this.accounts.pluginTargets());
        if (key === this.pluginTargetsKey) return;
        this.pluginTargetsKey = key;
        this.accountPlugins.nudge();
      });
    }
    // The test preload sets the flag (scripts/test-tmp-preload.mjs); a person sets the variable
    if (process.env.CLAUDIO_ACCOUNT_SIGN_INS !== 'off' && !(globalThis as Record<symbol, unknown>)[Symbol.for('claudio.accountSignInsOff')]) {
      this.accountSignIns.start();
      this.accounts.onChange(() => {
        const key = JSON.stringify(this.accounts.pluginTargets());
        if (key === this.signInTargetsKey) return;
        this.signInTargetsKey = key;
        this.accountSignIns.nudge();
      });
    }
    // Every check judges whether its release installs here, the daily one included (`serverUpdates.inspect`)
    this.release = new ReleaseWatch(config, { current: CLAUDIO_VERSION, events: this.events, onChecked: () => void this.serverUpdates.inspect() });
    const securityState = () => ({ mode: this.security.mode, readOnly: this.security.readOnly });
    this.serverUpdates = new ServerUpdates({
      dataDir: config.dataDir,
      distribution: config.distribution,
      running: CLAUDIO_VERSION,
      release: () => this.release.latestRelease(),
      security: securityState,
      liveWork: () => this.liveWork(),
      carriesWork: () => config.parked !== undefined,
      audit: (row) => this.db.appendAudit({ at: new Date().toISOString(), actor: 'claudio', status: 200, ...row }),
      events: this.events,
      onRollback: (from) => this.telemetryReports.rollback(from),
    });
    this.desktopUpdates = new DesktopUpdates({
      version: CLAUDIO_VERSION,
      liveWork: () => this.liveWork(),
      audit: (row) => this.db.appendAudit({ at: new Date().toISOString(), actor: 'claudio', status: 200, ...row }),
      events: this.events,
    });
    this.startSubsystem('serverUpdates', () => {
      this.serverUpdates.auditRollback();
      // At start too, from the release the last check left: the card never offers what cannot install
      void this.serverUpdates.inspect();
    });
    this.cliInstaller = new CliInstaller({
      dataDir: config.dataDir,
      distribution: config.distribution,
      range: claudeCodeManifest.versions.range ?? '',
      pinned: () => this.cliVersion.pinned,
      current: () => this.systemKnown()?.cli.version ?? null,
      latest: () => this.cliVersion.latest,
      security: securityState,
      changed: async () => {
        this.forgetSystem();
        await this.system(true);
      },
    });
    this.projectStore = new ProjectStore(config, this.repos);
    this.projectSettingsStore = new ProjectSettingsStore(config);
    this.projectSuggestions = new ProjectSuggestions(config);
    this.team = new TeamService({
      dataDir: config.dataDir,
      project: async (id) => {
        const record = this.requireProject(id);
        return { ...record, settings: await this.projectSettings(id) };
      },
      saveSettings: (id, settings) => this.saveTeamSettings(id, settings),
      emit: (event) => this.events.emit(event),
    });
    this.uploads = new UploadStore(config.dataDir);
    this.runtime = new ChatManager(config, this.db, drivers);
    // A headless Claudio serves no bridge routes (docs/plans/headless-image.md, D1): its chats load no mod that would poll them
    if (this.profile === 'headless') this.runtime.subagentBridge = false;
    // One store, so the token a chat's process is handed is the one the guard accepts
    this.runtime.chatTokens = this.security.chatTokens;
    // A parked CLI's token outlives a restart as a hash in its row (D5); its row also names the CLI's version
    this.security.chatTokens.stored = this.runtime.parked;
    this.runtime.parked.cliVersion = () => this.cliVersionSeen;
    this.runtime.defaults = this.appSettings;
    this.runtime.permissions = this.permissions;
    this.runtime.assistantLaunch = (marker) => this.assistantChatLaunch(marker);
    this.runtime.chatMcpLaunch = (chat) => this.chatMcpLaunch(chat);
    this.runtime.meshToolsOf = (chat) => this.coordinationAccessOf(chat);
    this.runtime.taskWakeRole = (orchestrationId, taskId) => this.orchestrator.wakeRoleFor(orchestrationId, taskId);
    this.runtime.claudioServer = (chat) => this.claudioServer(chat);
    this.workspaces = new Workspaces({
      sql: this.db.connection,
      settings: workspaceSettingsFromEnv(process.env, config),
      chats: {
        running: () => this.runtime.list().flatMap((chat) => (chat.pid === null ? [] : [{ id: chat.id, dirs: [chat.cwd, chat.workingDir] }])),
        stop: (id) => {
          try {
            this.runtime.stop(id);
          } catch {
            // ended in between
          }
        },
        exited: (id) => this.runtime.exited(id),
      },
      log: (line) => console.warn(line),
    });
    this.workspaces.start();
    this.runtime.workspacesRoot = this.workspaces.root;
    this.runtime.providerSettings = () => this.providersSettings.get();
    this.runtime.bus = this.events;
    this.runtime.accounts = this.accounts;
    // A plan that reads spent under running work asks whether its credits are on (no turn, no token)
    this.runtime.probeUsage = (id) => this.probeAccount(id);
    this.runtime.projectOf = (dir) => this.projectOf(resolve(dir)).project?.id ?? null;
    // A rule set or changed under a running chat moves it off an account it no longer allows (D9)
    this.accounts.onChange(() => this.runtime.enforceRules());
    this.startSubsystem('accountsWatch', () => this.watchAccounts());
    this.sampler = new SystemSampler(this.db, () => this.chats.livePids(), () => admissionLimitsFrom(), samplerSettingsFrom());
    this.startSubsystem('sampler', () => this.sampler?.start());
    this.runtime.uploads = this.uploads;
    // The UI watches a run's event stream, so the prompt has to arrive on it
    this.permissions.on('requested', (request: PermissionRequest) => {
      this.runtime.notice(request.runId, `Permission requested for ${request.toolName}`, { permission: request });
      for (const event of permissionEvents(request, this.runtime.get(request.runId))) this.events.emit(event);
    });
    this.permissions.on('resolved', (request: PermissionRequest, decision: PermissionDecision | null) => {
      const outcome = decision ? decision.behavior : 'withdrawn';
      this.events.emit({
        type: 'permission.resolved',
        title: `${request.toolName} ${outcome === 'withdrawn' ? 'was withdrawn' : outcome === 'allow' ? 'allowed' : 'denied'}`,
        ...runRefOr(request.runId, this.runtime.get(request.runId)),
        permissionId: request.id,
        toolName: request.toolName,
        outcome,
      });
      // S-denied: a deny a person wrote, kept for the lessons' pre-filter when the project allows it
      if (decision?.behavior === 'deny') {
        void this.chats
          .get(request.runId)
          .then((chat) => this.lessonSignals.denied(request, decision, { chatId: request.runId, projectId: chat?.project?.id ?? null }))
          .catch(() => undefined);
      }
    });
    // Hangs off the bus as an observer, so it hears every event without counting as a client
    this.push = new PushService({ config, db: this.db, events: this.events });
    // Each transcript's fold is kept in the database, so a restart reads rows instead of every transcript
    this.sessions = new SessionStore(config, { folds: new TranscriptFolds(this.db.connection) });
    this.sessionsWatcher = new SessionsWatcher(config.projectsDir, this.events, { holdersOf: () => this.chats.holdersKey(), changes: this.sessions });
    this.orchestrator = new Orchestrator(config, this.runtime, this.db);
    // A running orchestration, or one waiting at a limit, is its project's work in progress for the rules' reserves
    this.runtime.activity.add(() => this.orchestrator.list().filter((o) => o.status === 'running' || o.status === 'waiting').map((o) => o.cwd));
    this.orchestrator.bus = this.events;
    this.guardLauncher = new GuardLauncher({
      dataDir: config.dataDir,
      settings: this.guards,
      capabilities: () => PROVIDER_MANIFESTS.find((m) => m.id === LEGACY_PROVIDER)?.capabilities ?? [],
    });
    this.orchestrator.guards = this.guardLauncher;
    // A broken guard is known before the first launch; the orchestrator's launches cannot wait for the self-test
    this.startSubsystem('guardSelfTest', () => this.guardLauncher.warm());
    // Every spawn derives its guard from the settings of now (D6), a respawn included
    this.runtime.guardPlanner = (chat) => this.guardsAtSpawn(chat);
    // The folder grows by a rules and a settings file per distinct plan; the ones no live process names go after a week
    this.startSubsystem('guardSweep', () => {
      this.stopGuardSweep = startGuardSweep(config.dataDir, () => this.runtime.liveGuardFiles(), (error) => {
        console.warn(`guards: the sweep of the guard folder failed: ${errorMessage(error)}`);
      });
    });
    this.spend = new SpendGate({
      db: this.db,
      cap: () => this.appSettings.dailySpendCapUsd,
      waiting: () => ({ flowRuns: this.flow.queuedCount(), orchestrationTasks: this.orchestrator.waitingForSpend() }),
      passOf: (id) => this.orchestrator.spendPassOf(id),
      grant: (id, day) => this.orchestrator.grantSpendPass(id, day),
      itemPassOf: (id) => this.flow.spendPassOf(id),
      grantItem: (id, day) => this.flow.grantSpendPass(id, day),
    });
    this.orchestrator.spendOpen = (id) => this.spend.allows('orchestration', { orchestrationId: id });
    // A cap raised or cleared, a new day or a pass opens the gate: what waited for it starts, oldest first
    this.spend.onChange(() => {
      this.flow.dispatch();
      this.orchestrator.spendChanged();
      this.events.emit({ type: 'spend.changed', title: 'Daily spend changed', spend: this.spend.state() });
    });
    this.spend.onAlert((level, spend) => {
      this.events.emit({ type: 'spend.alert', title: level === 'exhausted' ? 'Daily spend cap reached' : `Daily spend at ${new Intl.NumberFormat('en', { style: 'percent' }).format(0.75)} of the cap`, level, spend });
    });
    this.appSettings.onSpendCapChange = () => this.spend.capChanged();
    this.runtime.on('spend-recorded', () => this.spend.recorded());
    // A CLI that ended may have refreshed a sign-in (what rotation is learned from), and an account it
    // kept busy can take its copies now
    this.runtime.on('process-closed', () => this.accountSignIns.nudge());
    this.startSubsystem('spend', () => this.spend.start());
    this.orchestrator.workflowRecords = (sessionId) => this.sessions.workflows(sessionId, true);
    this.orchestrator.workflowJournal = (sessionId, runId, from) => this.sessions.workflowJournal(sessionId, runId, from);
    this.mcp = new McpConfig(config, this.children);
    this.toolPresets = new ToolPresetStore(config);
    this.health = new HealthService(this.runtime, this.db);
    this.orchestrator.health = (task) => {
      const chat = task.runId ? this.runtime.get(task.runId) : null;
      const context = task.runId ? this.orchestrator.taskContext(task.runId) : null;
      if (!chat || !context) return null;
      return this.health.read(chat.id, {
        state: stateFromRun({ status: chat.status, pendingPrompts: chat.pendingPrompts }),
        lastEnded: null,
        context: null,
        failedBranches: 0,
        limits: context.limits,
        taskElapsedMs: context.elapsedMs,
        taskSpentUsd: context.spentUsd,
      });
    };
    this.decisionCredentials = new DecisionCredentialStore(config);
    this.decisionSettings = new DecisionSettingsStore(config, this.decisionCredentials);
    // Before anything reads the point: `supervisor.json` folds into `supervisor.intervene` once
    this.decisionSettings.migrateSupervisor();
    this.supervisor = new Supervisor({
      settings: this.decisionSettings,
      db: this.db,
      ask: (question) => this.askSupervisor(question),
      // A page is the newest entries, which is all the supervisor reads. A subagent's steps are its
      // branch of the live stream: the call the signal is about is in the execution that runs now
      steps: async (chatId, agent) => {
        if (agent) return (this.runtime.messages(chatId) ?? []).filter((entry) => entry.parentToolUseId === agent.parentToolUseId).slice(-60);
        return (await this.sessions.getSession(chatId, { limit: 60 }))?.entries ?? [];
      },
      // Each names the message it queues for the lead, so one whose signal clears before it is read can be taken back
      hint: async (proposal, source) => {
        const messageId = randomUUID();
        if (proposal.orchestrationId && proposal.taskId) this.orchestrator.hintTask(proposal.orchestrationId, proposal.taskId, proposal.hint, source, messageId);
        else await this.chats.hint(proposal.chatId, proposal.hint, { source, messageId });
        return messageId;
      },
      relay: async (proposal, target, words, source) => {
        if (proposal.orchestrationId && proposal.taskId) {
          const messageId = randomUUID();
          this.orchestrator.relayTask(proposal.orchestrationId, proposal.taskId, target, words, source, messageId);
          return messageId;
        }
        return (await this.chats.relay(proposal.chatId, target, words, { source })).id;
      },
      messageAgent: async (chatId, agentId, words, source) => {
        const receipt = await this.chats.messageAgent(chatId, agentId, words, { source });
        // The mod answers within seconds; past the bridge's own 15 s without a poll the row is settled too
        const deadline = Date.now() + SUBAGENT_HINT_WAIT_MS;
        for (;;) {
          const state = this.runtime.agentMessages.get(chatId, receipt.id)?.state;
          if (state === 'delivered') return { delivered: true };
          if (state === 'undelivered' || state === undefined || Date.now() >= deadline) return { delivered: false };
          await new Promise<void>((resolve) => setTimeout(resolve, 250).unref());
        }
      },
      // The notice goes to whichever agent ran the command: `cancelCommand` reads it from the call itself
      cancel: async (proposal, toolUseId) => {
        await this.chats.cancelCommand(proposal.chatId, toolUseId, { reason: proposal.hint }, { source: 'supervisor' });
      },
      // The monitor is built below; until it is, nothing is known and nothing is held back
      current: (chatId) => (this.healthMonitor as HealthMonitor | undefined)?.current(chatId) ?? null,
      withdraw: (chatId, messageId) => this.runtime.cancelMessage(chatId, messageId).then(
        () => true,
        () => false,
      ),
      emit: (event) => this.events.emit(event),
      spendOpen: () => this.spend.allows('supervisor'),
      charge: (orchestrationId, costUsd) => this.orchestrator.chargeSupervisor(orchestrationId, costUsd),
      // The engine is built just below; a call only ever comes after the constructor
      decisions: { ask: (...args) => this.decisions.ask(...args), effective: (...args) => this.decisions.effective(...args) },
    });
    this.modelFallbacks = new ModelFallbackStore(config);
    this.decisions = new DecisionEngine({
      settings: this.decisionSettings,
      db: this.db,
      projectDecisions: (projectId) => this.projectSettingsStore.stored(projectId, this.projectStore.get(projectId)?.name)?.decisions ?? null,
      emit: (event) => this.events.emit(event),
      // The gate also takes a replay over the golden set, but only one run under the wording in force
      // and on the provider (for Jev, the model) the point runs on
      replayEvidence: (point, runsOn) => {
        const hash = questionsHash(point);
        const replay = hash ? this.db.latestDecisionReplay(point, hash, runsOn) : null;
        return replay
          ? { at: replay.at, cases: replay.cases - replay.unavailable, provider: replay.provider, model: replay.model, questionsHash: replay.questionsHash, score: replay.score }
          : null;
      },
    });
    this.decisions.register(
      new CliDecisionProvider({
        runtime: this.runtime,
        settings: this.decisionSettings,
        // A decision chat never waits: Claude Code answers, or says that every account is at its limit
        route: (cli) => decisionRoute(cli, this.accountView().atLimit),
        spendOpen: () => this.spend.allows('decision'),
      }),
    );
    // c6 left this wiring to the routes' worker: without it `jev` is never registered
    this.decisions.register(new JevProvider({ getKey: () => this.decisionCredentials.getKey() }));
    this.startSubsystem('decisionPruning', () => this.decisions.startPruning());
    this.lessonSignals = new SignalRecorder({ db: this.db, mode: (projectId) => this.decisions.effective('lesson.mine', projectId).mode });
    this.decisionResolvers = new DecisionResolvers({
      sql: this.db.connection,
      db: this.db,
      engine: this.decisions,
      historyDays: () => this.decisionSettings.get().historyDays,
      modelFallbacks: () => this.modelFallbacks.list(),
    });
    this.orchestrator.limitHeld = (chatId) => this.rotation.holds(chatId);
    this.orchestrator.waitOf = (chatId) => this.openWait(chatId);
    this.orchestrator.releaseWait = (chatId) => this.cancelWait(chatId);
    this.orchestrator.workflowLimit = (chatId, refusal) => this.runtime.limitReached(chatId, refusal);
    this.events.observe((event) => this.decisionResolvers.observe(event));
    this.startSubsystem('decisionResolvers', () => {
      this.decisionResolvers.start();
      // Demotion reads what the resolvers resolve, so it runs where they do, right after each sweep (D2)
      this.decisions.startReviewing();
    });
    this.orchestrator.decisions = this.decisions;
    this.orchestrator.projectOf = (cwd) => this.projectOf(resolve(cwd)).project?.id ?? null;
    this.orchestrator.sharedProject = (cwd) => {
      const id = this.projectOf(resolve(cwd)).project?.id;
      return id !== undefined && this.sharedProjects.meshProjectOf(id) !== null;
    };
    // The person's say over the coordination tools of a project's graphs, and whether they may write there
    this.orchestrator.meshStance = (cwd) => {
      const project = this.projectOf(resolve(cwd)).project;
      if (!project) return { writes: true, orchestrations: true };
      return { writes: this.meshWrites(project.id), orchestrations: this.projectSettingsStore.stored(project.id, project.name)?.orchestrations?.meshTools !== false };
    };
    // Whether a graph's repository has a scope in the private space and the person another device (`ownAccessFor`)
    this.orchestrator.ownReady = (cwd) => {
      const project = this.projectOf(resolve(cwd)).project;
      return project !== null && this.ownReadyFor(project.id);
    };
    this.push.decisions = this.decisions;
    this.push.recentRisk = (runId) => {
      const calls = this.runtime.trace(runId)?.calls;
      const chat = this.runtime.get(runId);
      if (!calls || !chat) return null;
      return riskLine(calls, { cwd: chat.workingDir, roots: [chat.cwd], tempDirs: systemTempDirs() });
    };
    this.health.decisions = this.decisions;
    this.healthMonitor = new HealthMonitor({
      runtime: this.runtime,
      health: this.health,
      emit: (event) => this.events.emit(event),
      taskOf: (chat) => this.orchestrator.taskContext(chat.id),
      onBad: (chat, task, signals) => {
        if (runsIn(this.profile, 'supervisor')) void this.supervisor.wake(chat, task, signals);
      },
      onChecked: (chat, signals) => {
        if (runsIn(this.profile, 'supervisor')) void this.supervisor.premise(chat.id, signals);
      },
    });
    this.startSubsystem('healthMonitor', () => this.healthMonitor.start());
    this.chats = new ChatService({
      processes: this.children,
      health: this.health,
      config,
      runtime: this.runtime,
      tools: new ChatTools(config, this.mcp, this.toolPresets),
      sessions: this.sessions,
      orchestrator: this.orchestrator,
      place: (dir, recorded) => this.place(dir, recorded),
      environmentOf: (chatId, dir) => this.runtime.environments.forChat(chatId, dir),
      modelsOf: (provider) => this.modelsOf(provider),
      windowOf: (model) => this.db.modelWindow(model),
      memberChat: (chatId) => this.memberChat(chatId),
      guardsForChat: (cwd, opts) => this.guardsForChat(cwd, opts),
      compact: (chat) => this.context.availability(chat),
      typedCompact: (id, request) => this.context.sendTyped(id, request),
      transcriptRead: (id, entries) => this.context.sawEntries(id, entries),
      rewound: (chat, resumeSessionAt) => void this.lessonSignals.rewound({ chatId: chat.id, projectId: chat.project?.id ?? null }, resumeSessionAt),
      workspaces: this.workspaces,
      declaredGuard: (request) => declaredToolsGuard(this.guardLauncher, request),
      // The copies are built further down: a list read before then has no continuation to show
      continuedOn: (chatId) => (this.copies as DeviceCopies | undefined)?.continuations.of(chatId) ?? [],
    });
    this.notes = new ChatNotes({
      db: this.db,
      check: (chatId) => this.context.assertAvailable(chatId),
      turn: (chatId, text) => this.context.startTurn(chatId, text, 'note'),
      compactionEntries: (chatId) => this.chats.compactionEntries(chatId),
    });
    this.context = new ContextControl({
      db: this.db,
      runtime: this.runtime,
      chats: this.chats,
      flowOwns: (chatId) => this.flow.ownsChat(chatId),
      assistantOwns: (chatId) => this.assistant.workOf(chatId) !== null,
      limitHeld: (chatId) => this.rotation.holds(chatId),
      notes: this.notes,
      emit: (event) => this.events.emit(event),
    });
    this.changes = new Changes({
      orchestrator: this.orchestrator,
      chats: this.chats,
      sessions: this.sessions,
      runtime: this.runtime,
      decisions: this.decisions,
      // A chat on a work item works in the item's worktree, cut from the project's checkout
      forkedFrom: (chatId) => {
        const itemId = this.workItems.linksOfChat(chatId).find((l) => l.kind === 'chat' && l.role !== 'origin')?.itemId;
        const item = itemId ? this.workItems.find(itemId) : null;
        return item ? (this.projectStore.get(item.projectId)?.path ?? null) : null;
      },
    });
    // The CLI's list of sessions is kept a while; a process of ours that started or ended changes
    // what it says about that chat, and a stale one would read it as held by someone else
    this.events.observe((event) => {
      const started = event.type === 'run.updated' && event.status !== event.previousStatus && event.status === 'starting';
      if (started || event.type === 'run.created' || event.type === 'run.ended' || event.type === 'run.removed') this.chats.forgetHolders();
    });
    // What the overview shows changes with nearly every event, but not with what a chat or a subagent
    // is doing this second, which arrives every second per working chat. What the chats spent
    // changes with a chat's run, its orchestration or its project, none of which the listing sees
    this.events.observe((event) => {
      if (event.type !== 'chat.activity' && event.type !== 'subagent.activity') this.overviewMemo = null;
      if (event.type.startsWith('run.') || event.type.startsWith('orchestration.') || event.type.startsWith('project.')) this.chats.forgetSpends();
    });
    this.changeWatcher = new ChangeWatcher(this.orchestrator, this.events);
    this.startSubsystem('changeWatcher', () => this.changeWatcher.start());
    this.files = new SettingsFiles();
    this.explorer = new ConfigExplorer(config.configDir);
    this.plugins = new Plugins(config);
    this.memory = new MemoryStore(config);
    this.workItems = new WorkItemService({
      db: this.db,
      project: (id) => {
        const settings = this.projectSettingsStore.stored(id, this.projectStore.get(id)?.name);
        return settings ? { keyPrefix: settings.keyPrefix, columnLimits: settings.board.columnLimits } : null;
      },
      emit: (event) => this.events.emit(event),
      linkState: (link) => this.workItemLinkState(link),
      decisions: this.decisions,
      // Built with the mesh, below: nothing writes an item before the constructor ends
      shared: (projectId) => this.sharedProjects.policy(projectId),
      sharedIds: (ids) => this.sharedProjects.sharedIds(ids),
      person: () => this.mesh.status.identity?.person ?? null,
    });
    this.documents = new DocumentService({
      items: this.workItems,
      place: (projectId, access) => this.documentsPlace(projectId, access),
      itemProject: async (itemId) => (await this.workItemAccess(itemId, 'write')).projectId,
      emit: (event) => this.events.emit(event),
    });
    this.workLinks = new WorkItemAutomation({
      items: this.workItems,
      writable: (id) => {
        const record = this.projectStore.get(id);
        return !!record && !!this.projectSettingsStore.stored(id, record.name)?.modules.includes('board');
      },
      orchestration: (id) => this.orchestrator.get(id),
      flowOwns: (chatId) => this.flow.ownsChat(chatId),
    });
    // What a shutdown stops is not work ending: the reactions to a chat's end stand down once the core closes
    this.events.observe((event) => {
      if (!this.closed) this.workLinks.observe(event);
    });
    const itemRef = (id: string): WorkItemRef | null => {
      const item = this.workItems.find(id);
      return item ? { id: item.id, key: item.key, title: item.title, type: item.type, status: item.status } : null;
    };
    this.journal = new JournalService({
      db: this.db,
      emit: (event) => this.events.emit(event),
      item: itemRef,
      decisions: this.decisions,
      lessons: (projectId) => this.lessonSection(projectId, 'handoff'),
      // Built just below: only a flow run's handoff calls it, never the constructor
      search: (query) => this.memoryIndex.search(query),
      // Built with the shared projects, further down: only reads and writes of entries call it
      shared: {
        memoryPolicy: (projectId) => this.sharedMemory.memoryPolicy(projectId),
        sharedEntryIds: (ids) => this.sharedMemory.sharedEntryIds(ids),
      },
      sources: (id) =>
        this.workItems
          .links(id)
          .filter((l) => l.kind === 'chat' || l.kind === 'orchestration')
          .map((l) => ({ kind: l.kind === 'orchestration' ? 'orchestration' : 'chat', chatId: l.chatId, orchestrationId: l.orchestrationId, taskId: l.taskId })),
    });
    // Every process hears its own moves only, so an item closed here is journalled here, once
    this.events.observe((event) => this.journal.observe(event));
    this.memoryIndex = new MemoryIndex({
      db: this.db.connection,
      projects: () => this.projectStore.list().map((p) => ({ id: p.id, path: p.path })),
      userDir: config.configDir,
      // Every account's dir, as `AccountStore` places them; listed without `ref`, which prepares an account for a run
      accountDirs: () => [config.configDir, ...this.accounts.list().filter((a) => a.id !== DEFAULT_ID).map((a) => join(config.dataDir, 'accounts', a.id))],
      itemKey: (id) => this.workItems.find(id)?.key ?? null,
      watch: true,
    });
    this.events.observe((event) => this.memoryIndex.observe(event));
    // Off the constructor's path: a first build reads every journal entry, item and memory file, and a
    // search that comes first builds it itself
    setImmediate(() => {
      if (this.closed) return;
      try {
        this.memoryIndex.start();
      } catch (error) {
        console.warn(`memory search: the index could not be built: ${errorMessage(error)}`);
      }
    }).unref();
    this.memoryProposals = new MemoryProposalService({
      db: this.db,
      journal: this.journal,
      memory: this.memory,
      project: (id) => {
        const record = this.projectStore.get(id);
        return record ? { path: record.path, memoryKey: encodeProjectId(record.path) } : null;
      },
      emit: (event) => this.events.emit(event),
      item: itemRef,
      decisions: this.decisions,
      // Built further down; read when a rule is approved
      resources: () => this.resources,
    });
    // S-rejected-proposal: a rejection that says why, for the chat the proposal came from
    this.events.observe((event) => {
      if (event.type !== 'memory.proposal' || event.action !== 'rejected') return;
      const proposal = this.memoryProposals.find(event.proposalId);
      if (!proposal?.rejectReason || !proposal.source?.chatId) return;
      this.lessonSignals.rejectedProposal({ chatId: proposal.source.chatId, projectId: proposal.projectId }, proposal.rejectReason, `Proposal: ${proposal.text.slice(0, 200)}`);
      void this.lessonQueue.rejectedProposal(proposal.source.chatId);
    });
    // `lessons.json` is read asynchronously; the queue asks synchronously, so it reads a copy at most 10 s old
    const lessonSettingsFile = new LessonSettingsStore(config);
    let lessonSettings = DEFAULT_LESSON_SETTINGS;
    let lessonSettingsAt = 0;
    const currentLessonSettings = () => {
      if (Date.now() - lessonSettingsAt > 10_000) {
        lessonSettingsAt = Date.now();
        void lessonSettingsFile.get().then((read) => (lessonSettings = read), () => undefined);
      }
      return lessonSettings;
    };
    const lessonSettingsChanged = (next: LessonSettings): LessonSettings => {
      lessonSettings = next;
      lessonSettingsAt = Date.now();
      this.lessons.invalidate();
      return next;
    };
    this.lessonSettings = {
      get: () => lessonSettingsFile.get(),
      update: async (patch) => lessonSettingsChanged(await lessonSettingsFile.update(patch)),
      stored: () => lessonSettingsFile.stored(),
      resetKeys: async (paths) => lessonSettingsChanged(await lessonSettingsFile.resetKeys(paths)),
    };
    const lessonStore = new LessonStore({ db: this.db, settings: currentLessonSettings });
    this.lessonQueue = new LessonMiningQueue({
      db: this.db,
      settings: currentLessonSettings,
      store: lessonStore,
      // The service is made below, and the queue proposes only once it runs a job, after start-up
      proposer: { propose: (request) => this.lessons.proposer().propose(request) },
      decisions: this.decisions,
      chat: async (chatId) => {
        const chat = await this.chats.get(chatId);
        if (!chat) return null;
        return {
          id: chat.id,
          projectId: chat.project?.id ?? null,
          origin: chat.origin,
          internal: chat.origin === 'internal',
          confined: false,
          assistant: !!chat.claudioAssistant,
          live: chat.alive && chat.state !== 'idle',
          driven: chat.origin === 'orchestration' || this.flow.ownsChat(chat.id),
        };
      },
      memoryOn: (projectId) => {
        const record = this.projectStore.get(projectId);
        return !!record && !!this.projectSettingsStore.stored(projectId, record.name)?.modules.includes('memory');
      },
      entries: async (chatId) => (await this.sessions.getSession(chatId, { limit: 1000 }))?.entries ?? [],
      corrections: (chatId) => this.sessions.corrections(chatId),
      rows: (chatId) => this.lessonSignals.forChat(chatId),
      instructions: async (projectId) => {
        const record = this.projectStore.get(projectId);
        const file = record ? join(record.path, 'CLAUDE.md') : null;
        return file && existsSync(file) ? await readFile(file, 'utf8') : null;
      },
      projectKey: (projectId) => this.projectStore.get(projectId)?.name ?? projectId,
      mine: (input, opts) => runMiner({ runtime: this.runtime, settings: currentLessonSettings }, input, opts),
      // The earliest account back: the job ran on one that is out now
      limitResetsAt: () => this.accountView().nextReset,
      emit: (event) => this.events.emit(event),
    });
    this.events.observe((event) => {
      if (!this.closed) this.lessonQueue.observe(event);
    });
    this.startSubsystem('lessonQueue', () => this.lessonQueue.start());
    this.lessons = new LessonService({
      store: lessonStore,
      proposals: this.memoryProposals,
      settings: currentLessonSettings,
      emit: (event) => this.events.emit(event),
    });
    this.events.observe((event) => {
      if (event.type === 'lesson.changed') this.lessons.invalidate();
    });
    this.runtime.lessonsFor = (projectId, orchestrated) => {
      const section = this.lessonSection(projectId, orchestrated ? 'worker' : 'chat');
      return section.text ? `${section.text}\n${PASTED_NOTE}` : '';
    };
    this.startSubsystem('lessons', () => this.lessons.start());
    this.checks = new ChecksService({ db: this.db.connection, resolve: (id) => this.changeRequests.target(id), emit: (event) => this.events.emit(event) });
    this.webhooks = new WebhookStore(this.db.connection);
    this.webhookSecrets = new WebhookSecrets(config);
    this.logins = new LoginService({
      processes: this.children,
      vault: this.vault,
      youtrack: this.youtrackCredentials,
      emit: (event) => this.events.emit(event),
      binary: (tool) => this.setupBinary(tool),
      readiness: (tool, host) => this.setupReadiness(tool, host),
      refusal: (tool) => (tool === 'tailscale' ? this.tailscaleRefusal() : null),
      // A rule left in the daemon's Serve config would outlive the sign-out, and only Claudio would know it
      beforeSignOut: async (tool) => {
        if (tool === 'tailscale') await this.tunnel.stop();
      },
      tailscaleName: config.tailscaleHostname,
    });
    // Claudio's own secrets are masked in everything that may leave the machine (a decision's state,
    // a handoff), whatever text surrounds them
    this.forgetSecrets = recognizeSecrets({
      values: () => [this.decisionCredentials.getKey() ?? '', ...this.vault.values(), ...this.webhookSecrets.values()],
      isSecret: (word) => this.security.isOwnSecret(word),
    });
    this.webhookReceiver = new WebhookReceiver({
      store: this.webhooks,
      secrets: this.webhookSecrets,
      sql: this.db.connection,
      nudge: (ids) => this.nudgeChangeRequests(ids),
      emit: (event) => this.events.emit(event),
    });
    this.reviews = new ReviewsService({ db: this.db.connection, resolve: (id) => this.changeRequests.reviewsTarget(id), emit: (event) => this.events.emit(event) });
    this.merge = new MergeService({
      db: this.db.connection,
      resolve: (id) => this.mergeTarget(id),
      checks: async (id, refresh) => (await this.checks.list(id, refresh ? { refresh: true } : {})).checks,
      unresolvedThreads: async (id) => (await this.reviews.threads(id)).threads.filter((t) => !t.isResolved).length,
      emit: (event) => this.events.emit(event),
      // The row's own watcher reads the host and moves the item to Done as the person (`merged()`)
      merged: async (id) => {
        const kind = this.changeRequests.kindOf(id);
        if (kind === 'work-item') await this.pullRequests.check(id, true);
        else if (kind === 'orchestration') await this.orchestrationPullRequests.check(id, true);
      },
    });
    this.pullRequests = new PullRequestService({
      processes: this.children,
      db: this.db,
      checks: this.checks,
      reviews: this.reviews,
      merge: this.merge,
      flowOn: (projectId) => this.flow.projectFlow(projectId).enabled,
      settings: () => this.hostsSettings.get(),
      items: this.workItems,
      project: (id) => {
        const record = this.projectStore.get(id);
        return record ? { path: record.path } : null;
      },
      busy: (itemId) => this.itemBusy(itemId),
      onMerged: (notice) => this.trackerSync.merged(notice),
      // Built after the flow, which it reads: the watcher cannot announce a failing head before then
      onChecksFailing: (notice) => this.checksFix?.onChecksFailing(notice),
      verdicts: (itemId) => this.flow.verdicts(itemId),
      // A tracker that is off gets no closing word in a change request's body either
      sharedProject: (id) => this.sharedProjects.meshProjectOf(id) !== null,
      projectTracker: (id) => {
        const tracker = this.projectSettingsStore.stored(id, this.projectStore.get(id)?.name)?.tracker ?? null;
        return tracker && this.trackerEnabled(tracker.id) ? tracker : null;
      },
      // The card's link is the address the person reaches the panel on: the tunnel when it is up
      webOrigin: () => {
        const tunnel = this.tunnel.status();
        return tunnel.state === 'active' && tunnel.url ? tunnel.url : (this.runtime.apiUrl?.replace(/\/api$/, '') ?? null);
      },
    });
    this.trackerImport = new TrackerImportService({
      items: this.workItems,
      project: (id) => {
        const record = this.projectStore.get(id);
        return record ? { path: record.path, tracker: this.projectSettingsStore.stored(id, record.name)?.tracker ?? null } : null;
      },
      access: (path, tracker) => this.trackerAccess(path, tracker),
      triage: new IssueTriage({ decisions: this.decisions, db: this.db }),
      importer: async (projectId, tracker) => {
        await this.meshTrackerSync?.importer(projectId, tracker);
      },
    });
    const sharedAtStart = sharedProjectIdsOnDisk(config.dataDir);
    this.trackerSync = new TrackerSyncService({
      items: this.workItems,
      project: (id) => {
        const record = this.projectStore.get(id);
        return record ? { path: record.path, tracker: this.projectSettingsStore.stored(id, record.name)?.tracker ?? null } : null;
      },
      access: (path, tracker) => this.trackerAccess(path, tracker),
      // Until the bridge runs, a project shared on this device writes nothing to its tracker from here:
      // syncing it as a local project could write what its sync owner writes too
      shared: (projectId) => (this.meshTrackerSync ? this.meshTrackerSync.route(projectId) : sharedAtStart.has(projectId) ? NOT_READY_ROUTE : null),
    });
    this.events.observe((event) => this.trackerSync.observe(event));
    // Links made before they recorded their repository read it from their project's tracker, once
    this.workItems.backfillIssueScopes((projectId, tracker) => {
      const settings = this.projectSettingsStore.stored(projectId, this.projectStore.get(projectId)?.name)?.tracker;
      return settings?.id === tracker ? settings.scope : null;
    });
    this.orchestrationPullRequests = new OrchestrationPullRequestService({
      processes: this.children,
      db: this.db,
      settings: () => this.hostsSettings.get(),
      codeHost: (path) => this.pullRequests.codeHost(path),
      emit: (event) => this.events.emit(event),
      checks: this.checks,
      reviews: this.reviews,
      merge: this.merge,
      runFix: (req) => this.orchestrator.runChecksFix(req),
    });
    this.changeRequests = new ChangeRequestService({
      db: this.db,
      checks: this.checks,
      reviews: this.reviews,
      merge: this.merge,
      pullRequests: this.pullRequests,
      orchestrationPullRequests: this.orchestrationPullRequests,
      orchestration: (id) => this.orchestrator.get(id),
      itemAccess: (itemId, access) => this.workItemAccess(itemId, access),
      triage: new ReviewTriage({ decisions: this.decisions }),
      viewed: (id) => this.pullRequestWatcher.view(id),
    });
    this.orchestrator.pullRequests = this.orchestrationPullRequests;
    this.webhookService = new WebhooksService({
      store: this.webhooks,
      secrets: this.webhookSecrets,
      target: async (projectId) => {
        const record = this.projectStore.get(projectId);
        if (!record) return null;
        const { readiness, remote } = await this.pullRequests.codeHost(record.path);
        return readiness.host && remote ? { host: readiness.host, hostname: remote.hostname, repoPath: remote.path } : null;
      },
      access: (projectId) => {
        const record = this.projectStore.get(projectId);
        if (!record) throw new Error('no such project');
        return this.pullRequests.hostAccess(record.path);
      },
      // The tunnel is tailnet-only (`tailscale serve`, never Funnel), so a code host on the internet
      // cannot deliver to it: no public origin, and polling carries the repositories alone
      publicUrl: () => null,
      emit: (event) => this.events.emit(event),
    });
    // `webhookService.observe` (re-pointing hooks at a new tunnel address) is not wired: the tunnel's
    // tailnet address is not one a code host can deliver to, so a hook must never be moved there
    // A healthy hook for a repository lets the pacer read its rows every 15 minutes instead of every two
    this.pullRequestWatcher = new PullRequestWatcher([this.pullRequests, this.orchestrationPullRequests], { signals: { webhookHealthy: (row) => this.webhookService.covers(row.url) } });
    this.events.observe((event) => this.pullRequests.observe(event));
    this.checksFix = new ChecksFix({
      decisions: this.decisions,
      sql: this.db.connection,
      checks: this.checks,
      pullRequests: this.pullRequests,
      item: (id) => this.workItems.find(id),
      // Claudio's own word on the card, not an agent's: the point only decides whether a fix may start by itself
      comment: (itemId, body) => void this.workItems.comment(itemId, { body }, { actor: { kind: 'system', role: null } }),
      project: (id) => {
        const record = this.projectStore.get(id);
        const settings = record ? this.projectSettingsStore.stored(id, record.name) : null;
        return record && settings ? { path: record.path, settings } : null;
      },
      spendOpen: () => this.spend.allows('flow'),
    });
    this.flow = new FlowService({
      db: this.db,
      spendOpen: (itemId) => this.spend.allows('flow', { itemId }),
      pullRequests: {
        conflictOf: (itemId) => this.pullRequests.conflictOf(itemId),
        settleConflict: (itemId) => this.pullRequests.settleConflict(itemId),
        verified: (itemId) => this.pullRequests.verified(itemId),
        awaitingVerify: (itemId) => this.pullRequests.awaitingVerify(itemId),
        fixPrompt: (itemId) => this.pullRequests.fixPrompt(itemId),
      },
      decisions: this.decisions,
      workDone: async (item) => {
        const path = this.projectStore.get(item.projectId)?.path;
        const summary = path ? await this.changes.itemChanges(path, item) : null;
        return summary ? { commits: summary.commits.map((c) => c.subject), paths: summary.files.map((f) => f.path) } : null;
      },
      items: this.workItems,
      project: (id) => {
        const record = this.projectStore.get(id);
        const settings = record ? this.projectSettingsStore.stored(id, record.name) : null;
        return record && settings ? { path: record.path, settings } : null;
      },
      handoff: async (id, topic) => (await this.journal.handoffFor(id, topic)).text,
      propose: (id, proposal, origin) => void this.memoryProposals.propose(id, proposal, origin),
      tie: async (itemId, document, options) => {
        await this.documents.tie(itemId, document, { ...options, requireFile: false });
      },
      launch: (launch, onStart) => this.launchFlowRun(launch, onStart),
      chatBusy: (chatId) => {
        const chat = this.runtime.get(chatId);
        return !!chat && stateFromRun({ status: chat.status, pendingPrompts: chat.pendingPrompts }) !== 'idle';
      },
      stop: (chatId) => {
        this.cancelWait(chatId);
        void this.runtime.stop(chatId);
      },
      activity: (chatId) => this.runtime.get(chatId)?.activity ?? null,
      delegates: (chatId) => this.runtime.get(chatId),
      streamPosition: (chatId) => this.runtime.streamPosition(chatId),
      events: (chatId, sinceSeq) => this.runtime.events(chatId, sinceSeq),
      language: () => this.language,
      limitHeld: (chatId) => this.rotation.holds(chatId),
      cost: (chatId) => this.runtime.get(chatId)?.costUsd ?? null,
      contextOf: async (chatId) => {
        const chat = await this.chats.get(chatId, { fresh: true });
        if (!chat) return null;
        const { used, window, compactedSince } = chat.context ?? { used: 0, window: null, compactedSince: undefined };
        const tokens = compactedSince?.postTokens ?? used;
        return {
          share: window ? tokens / window : null,
          usedTokens: tokens,
          window,
          compactable: !!chat.environment?.slashCommands.includes('compact') && !this.db.openCompaction(chatId),
        };
      },
      emit: (event) => this.events.emit(event),
    });
    this.team.runs = (projectId) => this.flow.runs(projectId);
    this.events.observe((event) => {
      if (!this.closed) this.flow.observe(event);
    });
    this.assistant = new AssistantService({
      db: this.db,
      items: this.workItems,
      project: (id) => this.assistantProject(id),
      known: (project) => this.assistantKnown(project),
      launch: (launch, onStart) => this.launchAssistantRun(launch, onStart),
      chatBusy: (chatId) => {
        const chat = this.runtime.get(chatId);
        return !!chat && stateFromRun({ status: chat.status, pendingPrompts: chat.pendingPrompts }) !== 'idle';
      },
      stop: (chatId) => {
        this.cancelWait(chatId);
        void this.runtime.stop(chatId);
      },
      limitHeld: (chatId) => this.rotation.holds(chatId),
      activity: (chatId) => this.runtime.get(chatId)?.activity ?? null,
      cost: (chatId) => this.runtime.get(chatId)?.costUsd ?? null,
      addMember: (project, member, content) => this.addAssistantMember(project, member, content),
      resourceExists: async (project, scope, kind, name) => (await this.resources.get(this.assistantScope(project, scope), kind, name)) !== null,
      saveResource: async (project, scope, kind, name, content) => {
        await this.resources.save(this.assistantScope(project, scope), kind, name, content);
      },
      evalFile: async (project, name) => {
        const file = await this.evals.file(project.id, name).catch((err: unknown) => {
          if (err instanceof EvalFileError && err.code === 'not-found') return null;
          throw err;
        });
        if (!file) return null;
        const target = file.definition?.target;
        const targetPath = target && target.scope === 'project' ? relative(project.path, evalTargetPath(target, project.path, config)).split(sep).join('/') : null;
        return { file, targetPath };
      },
      appendEvalCase: async (project, name, evalCase, ifMatch) => {
        await this.evals.appendCase(project.id, name, evalCase, ifMatch);
      },
      emit: (event) => this.events.emit(event),
      decisions: this.decisions,
    });
    this.events.observe((event) => {
      if (!this.closed) this.assistant.observe(event);
    });
    // Every result, not only a run's first: a chat worked on by hand ends many turns. The automation
    // hears it before the flow, which ends its run on it and so stops claiming the chat
    this.runtime.on('chat-result', (chatId: string, result: RunResult) => {
      // A compaction or a note turn is the chat's upkeep, not its work: no item moves and no run ends on it (D8)
      if (result.purpose) return;
      // A chat the shutdown stopped did not end its work: the run goes on after the restart. The
      // database stays open while the chats stop, so this is the one place that tells the two apart
      if (this.closed) return;
      this.workLinks.chatResult(chatId, result);
      void this.flow.chatResult(chatId, result);
      this.assistant.chatResult(chatId, result);
    });
    // "Create with AI" shows the file while the chat writes it, from the result it is streaming
    this.runtime.on('chat-init', (provider: ProviderId, init: SessionInit) => {
      const driver = this.runtime.providers.driverFor(provider);
      if (!driver) return;
      const confirmation = driver.confirm(init);
      this.runtime.providers.confirm(provider, confirmation, new Date().toISOString());
      this.providers.confirm(provider, confirmation);
    });
    this.runtime.on('chat-structured', (chatId: string, raw: string) => this.assistant.chatStructured(chatId, raw));
    // Every verdict the guard gives a chat is a row of the audit trail (docs/plans/guards.md, D10):
    // Settings' Recent blocks and the "N blocked" chips of tasks and flow runs read nothing else
    this.runtime.on('chat-guard', (chatId: string, guard: RunGuardEvent) => this.recordGuard(chatId, guard));
    // A chat's `PushNotification` call reaches the person through Claudio's own notifications
    this.runtime.on('chat-notification', (chatId: string, note: AgentNotification) => {
      const ref = runRefOr(chatId, this.runtime.get(chatId));
      this.events.emit({ type: 'run.notification', title: `${ref.runName}: ${note.message}`, ...ref, toolUseId: note.toolUseId, message: note.message });
    });
    // The graphs a restart cut off go on in the chats it restores, so only once those are back
    // Started last of all, once the chats it may resume or start are restored, so a slot judged at
    // boot finds the runtime it launches into ready
    this.schedules = new Scheduler(config, {
      chat: (request) => this.chats.create({ ...request, purpose: 'schedule' }),
      orchestration: (spec) => this.orchestrator.create(spec),
      // A chat waiting on a person is still in its turn: it has not ended, whatever it waits for
      running: ({ chatId, orchestrationId }) => {
        if (chatId) {
          const chat = this.runtime.get(chatId);
          return !!chat && stateFromRun({ status: chat.status, pendingPrompts: chat.pendingPrompts }) !== 'idle';
        }
        return !!orchestrationId && this.orchestrator.get(orchestrationId)?.status === 'running';
      },
    });
    this.schedules.bus = this.events;
    // A slot due soon holds its project's reserve; one with no account its rule allows is skipped (§7.2)
    this.runtime.activity.add(() => this.schedules.dueSoon());
    this.schedules.accountHold = (dir, model) => this.runtime.noRoomUnderRule(resolve(dir), model);
    // Over the daily cap a slot is skipped with its reason, never run late after midnight
    this.schedules.spendHold = () => {
      if (this.spend.allows('schedule')) return null;
      const state = this.spend.state();
      return spendHeldReason(state.spentUsd, state.capUsd ?? 0);
    };
    // A queued slot follows its predecessor as soon as it ends, not on the next tick. Not before the
    // chats are restored, though: until then a chat still going looks like one that ended
    let schedulesStarted = false;
    this.events.observe((event) => {
      if (!schedulesStarted) return;
      const ended =
        (event.type === 'run.updated' && event.status !== event.previousStatus) ||
        event.type === 'run.ended' ||
        event.type === 'run.removed' ||
        (event.type === 'orchestration.updated' && event.status !== 'running') ||
        event.type === 'orchestration.removed';
      if (ended) void this.schedules.drain().catch(() => undefined);
    });
    const restored = this.runtime.restore(this.sessions).finally(() => {
      // Shut down before the chats came back: nothing may start, and the database is closed. Started
      // anyway, the pull request watcher and the scheduler armed timers no shutdown would ever clear
      if (this.closed) return;
      this.startSubsystem('orchestrationRecovery', () => this.orchestrator.recover());
      this.startSubsystem('evals', () => void this.evals.load().catch(() => undefined));
      try {
        this.startSubsystem('flow', () => this.flow.recover());
        // The waits this process owns: its chats are back, so the sweeper can take their rows over
        void this.rotation.recover();
        // A person's turn the restart cut goes on by itself, or offers Continue (docs/plans/survive-restarts.md, D7)
        this.startSubsystem('restartResume', () => {
          const resume = (): void => {
            if (this.closed) return;
            // A chat another of my devices continued is offered Resume, like an old cut: two agents must not do the same work
            const report = continueCutTurns({ runtime: this.runtime, db: this.db, now: () => Date.now(), held: (chatId) => openWaitOf(this.db, chatId) !== null || this.copies.continuations.held(chatId) });
            for (const { chatId, error } of report.failed) console.warn(`restart: the cut turn of chat ${chatId} was not continued: ${error}`);
          };
          // What my other devices continued while this one was off arrives with their first round, which is waited for, bounded
          const round = this.copies.continuations.firstRound();
          if (round === null) resume();
          else void boundedWait(round, CONTINUATIONS_WAIT_MS).then(resume);
        });
        // After the chats are back, so a merge moves an item nothing is about to resume on
        this.startSubsystem('pullRequestWatcher', () => this.pullRequestWatcher.start());
      } catch {
        // Shut down before the chats came back: the database is closed, and nothing may start anyway
      }
      this.startSubsystem('assistant', () => void this.assistant.recover().catch(() => undefined));
      this.startSubsystem('schedules', () => {
        this.schedules.start();
        schedulesStarted = true;
      });
      // Every transcript is read once now rather than by whoever opens the first list, which
      // otherwise waits for seconds on a machine with hundreds of megabytes of them
      this.startSubsystem('transcriptWarmRead', () => void this.sessions.listSessions().catch(() => undefined));
      // Once the chats are back, so a chat a restart is about to resume is seen alive and kept
      this.startSubsystem('chatRetention', () => {
        this.retention = new ChatRetention({
          days: config.chatRetentionDays,
          chats: () => this.retainedChats(),
          remove: (id) => this.chats.remove(id),
          log: (line) => console.warn(line),
        });
        this.retention.start();
      });
    });
    this.restored = restored.then(
      () => undefined,
      (error: unknown) => {
        if (!this.closed) console.warn(`restore: ${errorMessage(error)}`);
      },
    );
    this.connectors = new Connectors(config, { account: () => this.accounts.ref(DEFAULT_ID), processes: this.children });
    this.projectDocs = new ProjectDocsService({ config, runtime: this.runtime, connectors: this.connectors });
    // A project's agent file is also a team member's: the team announces it, however it was written
    this.resources = new ConfigResources((change) => {
      if (change.kind !== 'agents' || change.scope.kind !== 'project') return;
      const path = change.scope.projectPath;
      for (const project of this.projectStore.list().filter((p) => p.path === path)) void this.team.agentFileChanged(project.id, change.name, change.action);
    });
    this.agents = new AgentCatalog({ config, resources: () => this.resources, plugins: async () => (await this.plugins.overview()).installed });
    const evalStore = new EvalStore(this.db.connection);
    const evalDefinitions = new EvalDefinitionStore();
    const evalConsents = new EvalConsents(config);
    const evalProjectPath = (id: string): string | null => this.projectStore.get(id)?.path ?? null;
    const evalRunner = new EvalRunner({
      store: evalStore,
      runtime: this.runtime,
      config,
      consents: evalConsents,
      definitions: evalDefinitions,
      emit: (event) => this.events.emit(event),
      projectPath: evalProjectPath,
      maxConcurrentRuns: () => this.runtime.defaults.maxConcurrentRuns,
      // No judge while Phase 2 is off, and none past the daily cap: a judged check then ends `unjudged` and spends nothing
      judgeFor: (maxCostUsd) => (this.appSettings.evalsPhase2 ? new EvalJudge({ runtime: this.runtime, maxCostUsd, spendOpen: () => this.spend.allows('person') }) : null),
      memberRun: (projectId, agent, stage) => {
        const settings = this.projectSettingsStore.stored(projectId, this.projectStore.get(projectId)?.name);
        const member = settings?.team?.members.find((m) => m.agent === agent);
        if (!member) return null;
        const { permissionMode, policy } = stagePolicy(stage, member.writes, {
          documentsPath: settings?.documents?.path ?? DEFAULT_DOCUMENTS_PATH,
          checks: [],
          commands: member.commands,
        });
        return { permissionMode, policy, model: member.model };
      },
      // Null when an account can take a sample; else when the earliest of the ones that could resets
      availability: (_model, account) => {
        const now = Date.now();
        const ready = this.accounts.list().filter((a) => a.enabled && a.signedIn && (account === null || a.id === account));
        const out = (a: (typeof ready)[number]): boolean => a.limits?.state === 'exhausted' && (a.limits.resetsAt === null || Date.parse(a.limits.resetsAt) > now);
        if (ready.length === 0 || !ready.every(out)) return null;
        const resets = ready.flatMap((a) => (a.limits?.resetsAt ? [Date.parse(a.limits.resetsAt)] : []));
        return { waitUntil: resets.length === ready.length ? Math.min(...resets) : null };
      },
    });
    this.harnesses = new HarnessService({
      dataDir: config.dataDir,
      db: this.db.connection,
      projectPath: (id) => {
        const project = this.projectStore.get(id);
        if (!project) throw new WorkItemError('project not found', 404);
        return project.path;
      },
      engine: () => loadHarnessedEngine({ cacheDir: join(config.dataDir, 'harnessed', 'cache') }),
    });
    this.evals = new EvalService({ store: evalStore, runner: evalRunner, definitions: evalDefinitions, consents: evalConsents, projectPath: evalProjectPath,
      teamOn: (id) => this.projectSettingsStore.stored(id, this.projectStore.get(id)?.name)?.modules.includes('team') ?? false,
    });
    this.rotation = new ProviderRotation({
      db: this.db,
      evalSample: (chatId) => this.evals.isSample(chatId),
      runtime: this.runtime,
      creditsStop: (chatId) => this.runtime.creditsStopOf(chatId),
      settings: () => this.providersSettings.get(),
      projectProviders: (projectId) => this.projectSettingsStore.stored(projectId, this.projectStore.get(projectId)?.name)?.providers ?? null,
      projectOf: (dir) => this.projectOf(resolve(dir)).project?.id ?? null,
      emit: (event) => this.events.emit(event),
      work: (chatId) => this.workOf(chatId),
      replay: (chatId, account) => this.orchestrator.replayWorkflow(chatId, account),
      // A wait goes on with the first account that has room, whichever it is (R10)
      accountsChanged: (listener) => this.accounts.onChange(listener),
      // A wait that knows no reset asks the CLI (`get_usage`, no turn) rather than wait for a reading nobody takes (cause 5)
      probe: (chatId, since) => this.probeForWait(chatId, since),
      ended: (move, end, reason) => {
        if (move.subjectKind === 'flow_run') this.flow.waitEnded(move, end, reason);
        else if (move.subjectKind === 'task') this.orchestrator.waitEnded(move, end, reason);
        else if (move.subjectKind === 'assistant_run') this.assistant.waitEnded(move, end, reason);
      },
    });
    this.startSubsystem('rotation', () => this.rotation.start());
    this.terminals = new TerminalService({
      store: new TerminalStore(this.db.connection),
      settings: new TerminalSettingsStore(config),
      vault: this.vault,
      version: CLAUDIO_VERSION,
      emit: (event) => this.events.emit(event),
      lookup: {
        project: async (id) => {
          const project = (await this.projects()).find((p) => p.id === id);
          return project ? { path: project.path, worktrees: project.worktrees.map((w) => w.path) } : null;
        },
        chat: async (id) => {
          const chat = await this.chats.get(id);
          return chat ? { cwd: chat.cwd, worktree: chat.worktree?.path ?? null, projectId: chat.project?.id ?? null } : null;
        },
        workspace: () => this.config.workspaceDir,
      },
      onHostDeath: ({ code, signal, output }) =>
        this.telemetryReports.error(new ProcessExitError('terminal.host-exit', `the terminal host exited (${signal ?? String(code)})`), { area: 'terminal', output }),
    });
    // Shells a previous server left running (it was killed hard) end before any new one opens
    this.startSubsystem('terminalStrays', () => this.terminals.reapStrays());
    const transcriptFile = async (sessionId: string): Promise<string | null> => {
      const summary = await this.sessions.summary(sessionId);
      return summary ? join(config.projectsDir, summary.projectId, `${summary.id}.jsonl`) : null;
    };
    this.chatUploads = new ChatUploads(this.db, this.uploads.dir, transcriptFile);
    // With no binary or no sealed vault it reads `unavailable` with its reason, and nothing else notices
    const runSlots = (): RunSlots => ({ slots: this.runtime.defaults.maxConcurrentRuns, active: this.runtime.activeCount() });
    // Read now: the server takes the desktop app's token out of the environment once the core is built
    const deviceKind = detectDeviceKind({ env: process.env, profile: config.profile, platform: process.platform, battery: () => linuxHasBattery() });
    this.mesh = new MeshHost({ dataDir: config.dataDir, vault: this.vault, emit: (event) => this.events.emit(event), profile: this.meshProfileWiring(config), runSlots, deviceKind, db: this.db.connection, log: (message) => console.warn(message), died: (death) => this.telemetryReports.error(meshDeathError(death), { area: 'mesh', output: death.output }),
    });
    this.startSubsystem('mesh', () => this.mesh.start());
    this.sharedProjects = new SharedProjects({
      dataDir: config.dataDir,
      db: this.db,
      mesh: this.mesh,
      items: this.workItems,
      project: (id) => {
        const record = this.projectStore.get(id);
        return record ? { id: record.id, name: record.name, path: record.path } : null;
      },
      projects: () => this.projectStore.list().map((record) => ({ id: record.id, name: record.name, path: record.path })),
      observe: (listener) => this.events.observe(listener),
      emit: (event) => this.events.emit(event),
      log: (message) => console.warn(message),
      tagOf: (event) => this.meshTrackerSync?.tagOf(event),
      trackerAuthor: (meshProject, author) => this.meshTrackerSync?.trackerAuthor(meshProject, author) ?? false,
      beforeLeave: (projectId, meshProject) => this.meshTrackerSync?.beforeLeave(projectId, meshProject) ?? Promise.resolve(),
    });
    this.sharedProjects.start();
    this.intake = new IntakeService({
      db: this.db,
      shared: this.sharedProjects,
      items: this.workItems,
      observe: (listener) => this.events.observe(listener),
      person: () => this.mesh.status.identity?.person ?? null,
      admitToFlow: (itemId) => this.flow.admit(itemId),
      startAgent: async (itemId, agent) => {
        await this.workOnItem(itemId, undefined, { agent });
      },
      log: (message) => console.warn(message),
    });
    this.intake.start();
    this.sharedMemory = new SharedMemory({
      db: this.db,
      shared: this.sharedProjects,
      journal: this.journal,
      observe: (listener) => this.events.observe(listener),
      log: (message) => console.warn(message),
    });
    this.sharedMemory.start();
    this.meshTrackerSync = new MeshTrackerSync({
      callLimits: () => this.trackersSettings.get().meshCalls ?? { ...DEFAULT_MESH_CALLS },
      shared: this.sharedProjects,
      mesh: this.mesh,
      items: this.workItems,
      projects: () => this.projectStore.list().map((record) => record.id),
      tracker: (projectId) => {
        const tracker = this.projectSettingsStore.stored(projectId, this.projectStore.get(projectId)?.name)?.tracker ?? null;
        return tracker && this.trackerEnabled(tracker.id) ? tracker : null;
      },
      origin: async (projectId, tracker) => {
        if (tracker === 'youtrack') return this.youtrackCredentials.get()?.host ?? null;
        const path = this.projectStore.get(projectId)?.path;
        return path ? `https://${(await this.pullRequests.hostAccess(path)).hostname}` : null;
      },
      mergeOnHost: (projectId, number) => this.pullRequests.mergeOnHost(projectId, number),
      sync: () => this.trackerSync,
      observe: (listener) => this.events.observe(listener),
      emit: (event) => this.events.emit(event),
      log: (message) => console.warn(message),
    });
    this.meshTrackerSync.start();
    this.meshCoordination = new MeshCoordination({
      dataDir: config.dataDir,
      db: this.db,
      mesh: this.mesh,
      shared: this.sharedProjects,
      items: this.workItems,
      chats: {
        exists: (id) => this.runtime.get(id) !== null,
        projectOf: (id) => {
          const chat = this.runtime.get(id);
          return chat ? (this.projectOf(resolve(chat.cwd)).project?.id ?? null) : null;
        },
        live: (id) => this.runtime.live(id),
        ids: () => this.runtime.list().map((chat) => chat.id),
        notice: (id, text, data) => this.runtime.notice(id, text, data),
        agentOf: (id) => this.runtime.executionExtrasOf(id).agent ?? null,
        summaryOf: (id) => {
          const chat = this.runtime.get(id);
          return chat ? { title: displayTitle({ id: chat.id, title: chat.name, firstPrompt: chat.prompt }), updatedAt: chat.updatedAt } : null;
        },
        wakeHost: chatWakeHost(this.runtime),
      },
      observe: (listener) => this.events.observe(listener),
      emit: (event) => this.events.emit(event),
      log: (message) => console.warn(message),
      // Built just below; a message before it exists has no loop to count towards yet
      ownChatsWoke: (projectId, from, to) => (this.myDevices as MyDevicesSpace | undefined)?.ownChatsWoke(projectId, from, to),
    });
    // A chat's process gone: its claims go at once, not after the TTL
    this.runtime.on('chat-process-exited', (chatId: string) => this.meshCoordination.chatExited(chatId));
    // A finished turn: a message from another agent that waited for it is asked about again
    this.runtime.on('chat-result', (chatId: string) => {
      if (!this.closed) this.meshCoordination.chatIdle(chatId);
    });
    this.meshCoordination.start();
    const wakeHost = chatWakeHost(this.runtime);
    const mesh = this.mesh;
    this.myDevices = new MyDevicesSpace({
      dataDir: config.dataDir,
      db: this.db,
      mesh: {
        onEvent: (listener) => this.mesh.onEvent(listener),
        // Async, so a mesh that does not run answers a rejection rather than a throw
        mine: async <M extends MeshMineMethod>(method: M, params: MeshMethods[M]['params']) => this.mesh.projectService().mine(method, params),
        devices: () => this.mesh.devices(),
        presence: () => this.mesh.presence(),
        get status() {
          return mesh.status;
        },
      },
      projectPath: (projectId) => this.projectStore.get(projectId)?.path ?? null,
      chats: {
        exists: (id) => this.runtime.get(id) !== null,
        projectOf: (id) => {
          const chat = this.runtime.get(id);
          return chat ? (this.projectOf(resolve(chat.cwd)).project?.id ?? null) : null;
        },
        live: (id) => this.runtime.live(id),
        ids: () => this.runtime.list().map((chat) => chat.id),
        notice: (id, text, data) => this.runtime.notice(id, text, data),
        agentOf: (id) => this.runtime.executionExtrasOf(id).agent ?? null,
        summaryOf: (id) => {
          const chat = this.runtime.get(id);
          return chat ? { title: displayTitle({ id: chat.id, title: chat.name, firstPrompt: chat.prompt }), updatedAt: chat.updatedAt } : null;
        },
        working: (id) => {
          const state = wakeHost.view(id)?.state;
          return state === 'busy' || state === 'starting';
        },
        // A chat this device does not hold sends nothing from here; unknown reads as Claudio's, never as a person's
        drivenByPerson: (id) => this.runtime.drivenByPerson(id) === true,
        workOf: (id) => {
          const link = this.workItems.linksOfChat(id).find((l) => l.role === 'work' || l.role === 'refine' || l.role === 'verify');
          const item = link ? this.workItems.find(link.itemId) : null;
          return { item: item?.key ?? null, branch: item?.branch ?? null, orchestration: null, task: null };
        },
      },
      wake: (chatId) => this.meshCoordination.wakeChat(chatId),
      waking: () => this.meshCoordination.ownDevicesPolicy().mode === 'wake',
      emit: (event) => this.events.emit(event),
      log: (message) => console.warn(message),
    });
    this.runtime.on('chat-process-exited', (chatId: string) => this.myDevices.chatExited(chatId));
    this.events.observe((event) => {
      if (event.type === 'run.created' || event.type === 'run.ended' || event.type === 'run.removed' || (event.type === 'run.updated' && event.status !== event.previousStatus)) this.myDevices.chatsChanged();
    });
    this.myDevices.start();
    this.deviceAutoUpdate = { settings: new DeviceAutoUpdateStore(config.dataDir), runs: new DeviceAutoUpdateRuns(this.db.connection) };
    const placementSettings = new PlacementSettingsStore(config.dataDir);
    this.placement = {
      settings: placementSettings,
      entry: new PlacementEntry({
        settings: placementSettings,
        devices: async () => {
          const devices = await this.mesh.myDevices();
          return { devices, presence: await this.mesh.mesh.presence() };
        },
        transport: gatewayTransport(() => this.mesh.forwardClient()),
        selfCapacity: () => readCapacity(runSlots()),
        // What placement chooses, pushes and deletes on the remote is Claudio's own doing: audited as such
        audit: (row) => this.db.appendAudit({ at: new Date().toISOString(), actor: 'claudio', status: 200, ...row }),
        log: (message) => console.warn(message),
      }),
      target: new PlacementTarget({
        settings: placementSettings,
        orchestrations: this.orchestrator,
        clones: () => this.projectStore.list().map((p) => ({ path: p.path, remote: p.repo?.remote ?? null })),
        capacity: () => readCapacity(runSlots()),
        deviceName: async (device) => (await this.mesh.devices()).devices.find((d) => d.device === device)?.name ?? null,
        log: (message) => console.warn(message),
      }),
    };
    this.orchestrator.placer = this.placement.entry;
    this.copies = new DeviceCopies({
      config,
      db: this.db,
      kind: () => deviceKind,
      mesh: this.mesh,
      authMode: () => this.security.mode,
      chats: this.chats,
      runtime: this.runtime,
      sessions: this.sessions,
      projects: this.projectStore,
      uploads: this.uploads,
      chatUploads: this.chatUploads,
      orchestrations: () => this.orchestrator.list().map((o) => summarizeOrchestration(this.orchestrator.view(o))),
      transcriptFile,
      // A device reading this one's chats is a person's device: audited under its own actor, as a forwarded write is
      audit: (row) => this.db.appendAudit({ at: new Date().toISOString(), ...row }),
      log: (message) => console.warn(message),
    });
    // Before the chats come back: a continuation a crash left staged must not show as a local chat
    this.copies.recover();
    this.settings = createSettingsRegistry({
      appSettings: this.appSettings,
      providers: this.providersSettings,
      // As `PUT /providers/settings` does: the answer does not wait for the probes, `providers.changed` tells the pages
      providersChanged: () => void this.providers.settingsChanged().catch((error: unknown) => console.warn(`providers: re-detection after a reset failed: ${errorMessage(error)}`)),
      lessons: this.lessonSettings,
      decisions: this.decisionSettings,
      guards: this.guards,
      terminals: this.terminals,
      tunnel: this.tunnel,
      lan: this.lan,
      accounts: this.accounts,
      projects: async () => {
        const records = this.projectStore.list();
        const settings = await this.projectSettingsStore.readAll(records);
        return records.map((record) => ({ id: record.id, name: record.name, settings: settings.get(record.id) }));
      },
    });
  }

  /** The run, task or item a chat works for: what makes its limit the rotation's. Null for a person's chat. */
  private workOf(chatId: string): ChatWork | null {
    return this.flow.workOf(chatId) ?? this.orchestrator.workOf(chatId) ?? this.assistant.workOf(chatId);
  }

  /** The wait for a limit to reset that a chat is in, as the work it belongs to shows it. */
  private openWait(chatId: string): LimitWait | null {
    return openWaitOf(this.db, chatId);
  }

  /** A chat that is stopped on purpose is not waited for any more: its wait ends, and the work it belonged to with it. */
  private cancelWait(chatId: string): void {
    const id = this.rotation.waitOf(chatId);
    if (id) this.rotation.cancel(id);
  }

  /**
   * What the CLI and the account are, as the last read left them. Reading spawns two `claude`
   * processes, so callers that ask at once share one read and a value only aged out by the clock is
   * served while its replacement is on its way: a burst costs one detection, not one per caller.
   * Only `force` and a change of account wait, because answering with the account that just went
   * would be wrong rather than merely old.
   */
  async system(force = false): Promise<SystemInfo> {
    const cached = this.systemCache;
    if (!force && cached && cached.gen === this.systemGen) {
      if (Date.now() - cached.at > SYSTEM_TTL_MS) void this.readSystem().catch(() => undefined);
      return this.withUptime(cached.value);
    }
    return this.withUptime(await this.readSystem(!force));
  }

  /**
   * `cli` and `loggedIn` for `GET /api/health`, which is reachable with no credential: were it to
   * measure, a burst against it would become a burst of processes. So it reads Claude Code's provider
   * status as the last detection left it and never starts one.
   */
  claudeHealth(): { cli: boolean; loggedIn: boolean } {
    const status = this.providers.knownOne('claude-code');
    return {
      cli: status !== null && status.binaryPath !== null && status.version !== null,
      loggedIn: status !== null && this.providers.knownSignedIn('claude-code') === true,
    };
  }

  /**
   * `GET /api/ready`, reachable with no credential like `/api/health`, so it spawns nothing either:
   * it reads the last detection and the accounts as they were last read (D11). Ready means a chat
   * started now would run: the store is open, the CLI is there and an account is signed in.
   */
  readiness(): ReadyStatus {
    if (this.closed) return { ready: false, reason: 'starting' };
    const status = this.providers.knownOne('claude-code');
    // No detection has finished since the start: nothing is known yet, which is not a failure
    if (status === null) return { ready: false, reason: 'starting' };
    if (status.binaryPath === null || status.version === null) return { ready: false, reason: 'cli-missing' };
    const accounts = this.accounts.list().filter((a) => a.enabled);
    if (this.providers.knownSignedIn('claude-code') === true || accounts.some((a) => a.signedIn && a.signInState === 'ok')) return { ready: true };
    return { ready: false, reason: accounts.some((a) => a.signInState === 'expired' || a.signInState === 'incomplete') ? 'sign-in-expired' : 'signed-out' };
  }

  /** Every subsystem this core and its server started, in the order they started */
  get started(): ReadonlySet<Subsystem> {
    return this.startedSubsystems;
  }

  /**
   * Starts a subsystem when this profile runs it (`subsystems.ts`), and records that it did. The
   * server's own (the daily checks, the watchers, the tunnel) go through here too, so one table
   * says what a headless Claudio runs.
   */
  startSubsystem(subsystem: Subsystem, start: () => void): boolean {
    if (!runsIn(this.profile, subsystem)) return false;
    this.startedSubsystems.add(subsystem);
    start();
    return true;
  }

  /** The chats the retention sweeper judges, each with its last activity */
  private retainedChats(): RetainedChat[] {
    return this.db.loadChats().map(({ record, executions }) => {
      let last = record.updatedAt;
      for (const execution of executions) {
        const at = execution.endedAt ?? execution.startedAt;
        if (at > last) last = at;
      }
      return { id: record.id, lastActivityAt: last, alive: this.runtime.get(record.id)?.pid != null };
    });
  }

  /** What the last system read saw, whatever its age, without starting one */
  systemKnown(): SystemInfo | null {
    return this.systemCache ? this.withUptime(this.systemCache.value) : null;
  }

  /**
   * What the CLI and the account report changed, so the next caller measures rather than trust the
   * last reading. The reading itself is kept: it is what the liveness probe answers from, and a
   * probe that started failing on every account switch would have the container restarted under it.
   */
  private forgetSystem(): void {
    this.systemGen++;
  }

  /**
   * The models a provider lists, read from the CLI first when none is cached yet (the server warms the
   * lists at boot, but a request in its first moments would find none); empty when it cannot say
   */
  private async modelsOf(provider: ProviderId): Promise<ModelOption[]> {
    const driver = this.runtime.providers.driverFor(provider);
    if (!driver) return [];
    const listed = driver.models();
    if (listed.length) return listed;
    await this.accounts.warmModels().catch(() => undefined);
    return driver.models();
  }

  /** The catalog of the provider a new chat starts with */
  private defaultModels(): ModelOption[] {
    const { providers, providerSettings } = this.runtime;
    const id = providers.defaultSessionProvider(providerSettings?.() ?? this.providersSettings.get());
    return (id ? providers.driverFor(id)?.models() : null) ?? [];
  }

  private withUptime(value: SystemRead): SystemInfo {
    // Read here rather than with the rest: the rest costs two `claude` processes and is kept for
    // half a minute, while the models are the default account's stored `initialize` list
    // The account in use moves with rotation and sign-ins, faster than the system read is redone
    const view = this.accountView();
    return { ...value, profile: this.profile, auth: { ...value.auth, inUse: view.inUse, inUseReason: view.inUseReason }, models: this.defaultModels(), uptimeSec: Math.round((Date.now() - this.startedAt) / 1000) };
  }

  /**
   * The CLI changed under the running server (an in-app update, a package upgrade): what `/model`
   * offers may have changed with it, so every account's list is read again. The boot read is the
   * accounts watch's, so the first version seen only sets the mark.
   */
  private noteCliVersion(version: string | null): void {
    this.cliCanary.note(version);
    if (!version || version === this.cliVersionSeen) return;
    const changed = this.cliVersionSeen !== null;
    this.cliVersionSeen = version;
    if (changed) void this.accounts.warmModels({ checkVersion: true }).catch(() => undefined);
  }

  private readSystem(join = true): Promise<SystemRead> {
    const pending = this.systemPending;
    if (join && pending && pending.gen === this.systemGen) return pending.promise;
    const gen = this.systemGen;
    const at = Date.now();
    const promise: Promise<SystemRead> = (async () => {
      const cli = await detectCli(this.config, this.children);
      const auth = cli.installed
        ? await getAuthStatus(this.config, this.children)
        : { loggedIn: false, tokenSource: 'none' as const, error: 'Claude Code CLI not installed' };
      if (this.credentials.active && auth.tokenSource.startsWith('env-')) {
        auth.tokenSource = auth.tokenSource === 'env-oauth-token' ? 'wrapper-oauth-token' : 'wrapper-api-key';
      }
      const value = {
        cli,
        auth,
        configDir: this.config.configDir,
        workspaceDir: this.config.workspaceDir,
        defaultPermissionMode: this.appSettings.defaultPermissionMode,
        version: CLAUDIO_VERSION,
      };
      // A read that finished late never replaces a newer one
      if (gen === this.systemGen && (!this.systemCache || this.systemCache.at <= at)) {
        this.systemCache = { at, gen, value };
        this.noteCliVersion(cli.version);
        // The reading is already taken: the provider status is derived from it, not from a second spawn
        await this.providers.refresh({ only: ['claude-code'], claude: { cli, auth } }).catch(() => undefined);
      }
      return value;
    })().finally(() => {
      if (this.systemPending?.promise === promise) this.systemPending = null;
    });
    this.systemPending = { gen, promise };
    return promise;
  }

  private attach(dir: string): { project: ProjectRecord | null; place: Place } {
    const place = this.repos.place(dir);
    return { project: attachProject(this.projectStore.list(), resolve(dir), place), place };
  }

  /** The linked worktree a placement is in, as a chat shows it; null in a main checkout or outside a repository. */
  private chatWorktreeOf(place: Place): ChatWorktree | null {
    const top = place.repo?.worktree;
    if (!top) return null;
    return { path: top, name: this.repos.recordOf(top)?.name ?? (basename(top) || null), branch: place.repo?.branch ?? null, exists: place.exists || existsSync(top) };
  }

  /**
   * The project a directory belongs to and the worktree it is in, which is what a chat records. The
   * project is null when the directory is under none that was imported: a loose chat.
   */
  /**
   * The Lessons section a run is handed, or an empty one when the project does not allow it: the
   * Memory module off, the switch of that kind of run off, or a chat outside any project when
   * loose chats do not get global lessons. `handoff` is the journal's, for flow and assistant runs.
   */
  private lessonSection(projectId: string | null, kind: 'handoff' | 'chat' | 'worker'): LessonSection {
    if (projectId === null) return kind === 'handoff' || !this.lessons.delivery().looseChats ? EMPTY_SECTION : this.lessons.section(null);
    const settings = this.projectSettingsStore.stored(projectId, this.projectStore.get(projectId)?.name);
    if (!settings?.modules.includes('memory')) return EMPTY_SECTION;
    const { deliverToChats = true, deliverToWorkers = true, useGlobal = true } = settings.lessons ?? {};
    if ((kind === 'chat' && !deliverToChats) || (kind === 'worker' && !deliverToWorkers)) return EMPTY_SECTION;
    return this.lessons.section(projectId, { useGlobal });
  }

  /** A project's lessons (or the global ones with `null`) and what a run is handed now */
  lessonList(projectId: string | null, status?: LessonStatus): LessonList {
    const section = projectId === null ? (this.lessons.delivery().looseChats ? this.lessons.section(null) : EMPTY_SECTION) : this.lessonSection(projectId, 'handoff');
    return {
      lessons: this.lessons.list(projectId, status),
      handed: { lessons: section.lessons.length, bytes: section.bytes, budget: this.lessons.delivery().handoffBytes, overBudget: section.overBudget },
    };
  }

  /** One guard verdict on a chat, stored with what the chat works for; a replayed stream stores nothing twice. */
  private recordGuard(chatId: string, guard: RunGuardEvent): void {
    try {
      const chat = this.runtime.get(chatId);
      const task = this.orchestrator.taskContext(chatId);
      const run = this.flow.workOf(chatId);
      this.guardEvents.insert({
        chatId,
        projectId: chat ? this.projectOf(resolve(chat.workingDir || chat.cwd)).project?.id ?? null : null,
        orchestrationId: task?.orchestrationId ?? null,
        taskId: task?.taskId ?? null,
        flowRunId: run?.subjectId ?? null,
        toolUseId: guard.toolUseId,
        toolName: guard.toolName,
        rule: guard.rule,
        matcher: guard.matcher,
        outcome: guard.outcome,
        reason: guard.reason,
        excerpt: guard.excerpt,
      });
    } catch (err) {
      // Heard from the chat's stream: a closed database (shutting down) must not become the chat's error
      console.warn(`guard: the verdict on ${chatId} was not recorded: ${errorMessage(err)}`);
    }
  }

  projectOf(dir: string): { project: ChatProject | null; worktree: ChatWorktree | null } {
    const { project, place } = this.attach(dir);
    return { project: project ? { id: project.id, name: project.name } : null, worktree: this.chatWorktreeOf(place) };
  }

  /**
   * From here `config.claudeBin` is the binary Claudio runs, decided on every read (claude-bin.ts):
   * everything that launches the CLI reads it by absolute path, so a CLI installed in-app is used by
   * the next process without a restart, and the login shell's PATH never gets a say.
   */
  private useResolvedClaudeBin(config: CoreConfig): void {
    const configured = config.claudeBin;
    Object.defineProperty(config, 'claudeBin', {
      enumerable: true,
      configurable: true,
      get: () =>
        resolveClaudeBin({
          configured,
          dataDir: config.dataDir,
          distribution: config.distribution,
          override: () => this.providersSettings.get().providers['claude-code']?.binaryPath ?? null,
          // Not built yet while the constructor wires the drivers; nothing runs the CLI before it is
          pinned: () => (this.cliVersion as CliVersionWatch | undefined)?.pinned ?? null,
          range: claudeCodeManifest.versions.range ?? '',
        }),
    });
  }

  /** The one driver there is: Claude Code's. */
  private sessionDrivers(config: CoreConfig): ProviderDriver[] {
    return [new ClaudeCodeDriver(() => config.claudeBin)];
  }

  /**
   * Where a chat belongs: its project, and the worktree when it works in one. The CLI's record of
   * the worktree it created places it once the worktree is gone; its `originalCwd` is only ever
   * placed in turn, never taken as the repository (D3).
   */
  private place(dir: string, recorded: TranscriptSummary['worktree']): Placement {
    if (recorded) this.repos.learn(recorded);
    return this.projectOf(dir);
  }

  /** Saved workflows the Workflow tool can run by name, for a project directory and the user. */
  workflowDefinitions(cwd?: string): Promise<WorkflowDefinition[]> {
    return listWorkflowDefinitions(this.config.configDir, cwd);
  }

  /**
   * Starts a run that runs a saved workflow. The CLI has no command for it: a workflow only runs
   * through the Workflow tool, inside a session, so the run is asked to call it, and asking in
   * the user's own words is what the tool requires before it launches one.
   */
  async runWorkflow(request: RunWorkflowRequest): Promise<ChatSummary> {
    const name = request.name?.trim();
    if (!name) throw new Error('name is required');
    validateEffort(request.effort);
    const known = await this.workflowDefinitions(request.cwd);
    if (!known.some((w) => w.name === name)) throw new NotFoundError(`workflow "${name}" not found in .claude/workflows/`);
    const args = request.args?.trim();
    const prompt = [
      `Run the saved workflow "${name}" with the Workflow tool (pass name: "${name}"${args ? ' and the args below' : ''}).`,
      'Wait for it to finish, then report its result.',
      ...(args ? ['', 'Args:', args] : []),
    ].join('\n');
    const started = this.runtime.start({
      prompt,
      name: `workflow-${name}`,
      purpose: 'person',
      permissionPrompts: 'host',
      ...(request.cwd ? { cwd: request.cwd } : {}),
      ...(request.model ? { model: request.model } : {}),
      ...effortOption(resolveEffort('chat', request.model, request.effort)),
    });
    const chat = await this.chats.summaryOf(started.id);
    if (!chat) throw new ChatNotFoundError();
    return chat;
  }

  /**
   * Deletes every trace Claude Code keeps of a project: transcripts, tasks, file history and its
   * config entry. The CLI owns that layout, so it does the deleting. Irreversible, and separate
   * from `removeProject`, which only makes Claudio forget the directory.
   */
  async purgeProject(id: string): Promise<{ detail: string }> {
    const project = this.projectStore.get(id);
    if (!project) throw new NotFoundError('project not found');
    const res = await execCli(this.config, ['project', 'purge', project.path, '--yes'], { timeoutMs: 60_000 });
    if (res.code !== 0) throw new Error(res.stderr.trim() || 'claude project purge failed');
    // Only that project's transcripts went; the rest stay as they were read
    this.sessions.invalidate(encodeProjectId(project.path));
    return { detail: res.stdout.trim() };
  }

  /**
   * Maps the `?project=` of a config route to a scope. Only projects the wrapper knows about are
   * accepted, so the API cannot be pointed at arbitrary directories.
   */
  async resolveScope(projectId?: string): Promise<ConfigScope> {
    if (!projectId || projectId === 'user') return userScope(this.config);
    const project = this.projectStore.get(projectId);
    if (!project) throw new NotFoundError('project not found');
    if (!existsSync(project.path)) throw new Error('project directory is missing on disk');
    return projectScope(project.path);
  }

  /** Claude Code keys a project's memory by its directory, not by the id Claudio gives the project. */
  private memoryKey(projectId: string): string {
    const project = this.projectStore.get(projectId);
    if (!project) throw new NotFoundError('project not found');
    return encodeProjectId(project.path);
  }

  async memoryFiles(projectId: string): Promise<MemoryFile[]> {
    const files = await this.memory.list(this.memoryKey(projectId));
    return files.map((f) => ({ ...f, projectId }));
  }

  async saveMemory(projectId: string, name: string, content: unknown): Promise<MemoryFile> {
    return { ...(await this.memory.save(this.memoryKey(projectId), name, content)), projectId };
  }

  removeMemory(projectId: string, name: string): Promise<void> {
    return this.memory.remove(this.memoryKey(projectId), name);
  }

  /**
   * `GET /memory/search` and, with `projectId`, `GET /projects/:id/memory/search`: the memory of
   * every level that answers `q`, best first. The query string's lists (`levels`, `kinds`) come as
   * `a,b` or repeated.
   */
  searchMemory(query: { q?: unknown; levels?: unknown; kinds?: unknown; limit?: unknown; itemId?: unknown }, projectId?: string): MemorySearchResult {
    if (projectId !== undefined) this.requireProject(projectId);
    if (query.itemId !== undefined && typeof query.itemId !== 'string') throw new MemorySearchError('itemId must be the id of a work item');
    return this.markMemory(
      this.memoryIndex.search({
        q: typeof query.q === 'string' ? query.q : '',
        projectId: projectId ?? null,
        levels: listParam(query.levels) as MemorySearchQuery['levels'],
        kinds: listParam(query.kinds) as MemorySearchQuery['kinds'],
        limit: query.limit === undefined || query.limit === '' ? undefined : Number(query.limit),
        itemId: query.itemId || null,
      }),
    );
  }

  /**
   * The journal's say on a search (docs/mesh-shared-memory.md): each journal hit carries its entry's
   * status and whether a teammate wrote it, and a superseded decision is ranked down, so an agent does
   * not act on a reversed choice. The index itself knows only the text.
   */
  private markMemory(result: MemorySearchResult): MemorySearchResult {
    const ids = result.hits.flatMap((h) => (h.ref.startsWith(JOURNAL_REF) ? [h.ref.slice(JOURNAL_REF.length)] : []));
    const marks = this.journal.marks(ids);
    if (!marks.size) return result;
    const hits = result.hits.map((hit) => {
      const mark = hit.ref.startsWith(JOURNAL_REF) ? marks.get(hit.ref.slice(JOURNAL_REF.length)) : undefined;
      if (!mark) return hit;
      return { ...hit, status: mark.status, teammate: mark.teammate, score: mark.status === 'superseded' || mark.status === 'withdrawn' ? hit.score * SUPERSEDED_WEIGHT : hit.score };
    });
    // Stable: equal scores keep the index's order
    hits.sort((a, b) => b.score - a.score);
    return { ...result, hits };
  }

  /** `GET /memory/entries/:ref`: one whole entry of the memory index */
  memoryEntry(ref: string): MemoryEntry {
    const entry = this.memoryIndex.get(ref);
    if (!entry) throw new NotFoundError('memory entry not found');
    if (!ref.startsWith(JOURNAL_REF)) return entry;
    const mark = this.journal.marks([ref.slice(JOURNAL_REF.length)]).get(ref.slice(JOURNAL_REF.length));
    return mark ? { ...entry, status: mark.status, teammate: mark.teammate } : entry;
  }

  async memoryOverview(): Promise<MemoryProjectSummary[]> {
    const summaries = await Promise.all(
      this.projectStore.list().map(async (p) => {
        const files = await this.memory.list(encodeProjectId(p.path));
        const lastUpdated = files.map((f) => f.updatedAt ?? '').sort().at(-1) || null;
        return { projectId: p.id, projectPath: p.path, projectName: p.name, fileCount: files.length, lastUpdated };
      }),
    );
    return summaries.sort((a, b) => b.fileCount - a.fileCount || a.projectName.localeCompare(b.projectName));
  }

  async configFileRoots(): Promise<ConfigFileRoot[]> {
    const user = userScope(this.config);
    const roots: ConfigFileRoot[] = [{ id: 'user', label: 'User', path: user.claudeDir, exists: existsSync(user.claudeDir) }];
    for (const project of this.projectStore.list()) {
      if (!existsSync(project.path)) continue;
      const { claudeDir } = projectScope(project.path);
      roots.push({ id: project.id, label: project.name, path: claudeDir, exists: existsSync(claudeDir) });
    }
    return roots;
  }

  /** The CLI in use against the newest published one, as the last check left it: no network here. */
  /** Whether guards can run here, for Settings: the pre-launch checks (`guards/preflight.ts`) say why not */
  async guardStatus(): Promise<GuardStatus> {
    const version = (await this.system()).cli.version;
    return { ...(await this.guardLauncher.status()), cliVersion: version ?? null };
  }

  async cliVersionInfo(): Promise<CliVersionInfo> {
    const { cli } = await this.system();
    return this.cliVersion.info(cli.version, this.cliInstaller.info(cli.path));
  }

  /** Asks the registry now; the button on the System page, not something a page load may trigger. */
  async checkCliVersion(): Promise<CliVersionInfo> {
    await this.cliVersion.check();
    return this.cliVersionInfo();
  }

  /** What each live chat's process tree uses; the process table is at most two seconds old, the per-process figures are read on each call. See system-load.ts */
  processUsage(): ProcessUsageReport {
    const chats = chatProcessUsage(this.chats.livePids(), recentProcessTable());
    const rss = chats.reduce<number | null>((sum, c) => (sum === null || c.rssMb === null ? null : sum + c.rssMb), 0);
    return { chats, processes: chats.reduce((sum, c) => sum + c.processes, 0), rssMb: rss };
  }

  /** What the machine is doing now, and whether it admits a new chat; see system-load.ts. Read on each call. */
  systemLoad(): SystemLoad {
    return readSystemLoad(admissionLimitsFrom());
  }

  /** The stored readings of the machine, oldest first; see system-history.ts */
  systemHistory(query: { since?: string; until?: string; limit?: number; bucketSeconds?: number } = {}): SystemSample[] {
    return this.db.systemSamples(query);
  }

  /** Whether the folders that hold the state would survive replacing the container; see storage.ts */
  storageInfo(): StorageReport {
    const { configDir, dataDir, workspaceDir } = this.config;
    return storageReport(this.release.distribution, { config: configDir, data: dataDir, workspace: workspaceDir });
  }

  /** This Claudio against the newest release, as the last check left it: no network here. */
  releaseInfo(): ClaudioReleaseInfo {
    return this.release.info();
  }

  /** Asks GitHub now, for the Check for updates button. */
  async checkRelease(): Promise<ClaudioReleaseInfo> {
    await this.release.check();
    // Whether the new release installs here (a bundle, a valid signature, a base it fits) is in its
    // assets and signed manifest, judged now rather than on a page load
    await this.serverUpdates.inspect();
    return this.release.info();
  }

  /** What a restart would stop, counted as the overview counts it */
  async liveWork(): Promise<LiveWork> {
    const glance = await this.chats.glance({ origins: ['claudio', 'external', 'orchestration'] }, 0);
    return {
      working: glance.working,
      waiting: glance.waiting,
      running: this.orchestrator.runningCount(),
      // Every shell ends with the server (docs/terminal.md, Lifetime)
      terminals: this.terminals.running(),
    };
  }

  /** The version this server runs, as every client should expect it */
  get version(): string {
    return CLAUDIO_VERSION;
  }

  /** Claudio's own MCP server for a chat, and the flags that confine the chat to its read tools. */
  claudioMcp(): Promise<ClaudioMcpLaunch> {
    return claudioMcp({ dataDir: this.config.dataDir, apiUrl: this.runtime.apiUrl, version: CLAUDIO_VERSION });
  }

  /**
   * Starts a chat with the Claudio assistant (`POST /assistant/chats`): the person's prompt, the
   * project in scope as context if there is one, and nothing else of the chat is theirs to choose.
   * It runs in the project's directory when that exists, else in the workspace. Its confinement is
   * `assistantChatLaunch`, applied again at every process of the chat.
   */
  async startClaudioAssistantChat(input: unknown, language: ClaudioLanguage = 'en'): Promise<ChatSummary> {
    const body = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) throw new AssistantError('prompt is required', 400);
    if (body.projectId !== undefined && body.projectId !== null && typeof body.projectId !== 'string') throw new AssistantError('projectId must be text', 400);
    if (body.model !== undefined && body.model !== null && (typeof body.model !== 'string' || !body.model.trim())) throw new AssistantError('model must be text', 400);
    const project = typeof body.projectId === 'string' && body.projectId ? this.projectStore.get(body.projectId) : null;
    if (typeof body.projectId === 'string' && body.projectId && !project) throw new AssistantError('project not found', 404);
    if (body.effort !== undefined && body.effort !== null && !isEffort(body.effort)) throw new AssistantError('effort must be one of low, medium, high, xhigh, max', 400);
    const model = typeof body.model === 'string' ? body.model.trim() : DEFAULT_ASSISTANT_MODEL;
    const effort = resolveEffort('assistant', model, typeof body.effort === 'string' ? body.effort : undefined);
    return this.chats.create(
      { prompt, model, purpose: 'assistant', ...effortOption(effort), provider: LEGACY_PROVIDER, ...(project && existsSync(project.path) ? { cwd: project.path } : {}) },
      undefined,
      { projectId: project?.id ?? null, language },
      // The assistant is never guarded (docs/guards.md): its confinement is its own launch
      null,
    );
  }

  /** What the assistant chat of this marker runs with: `assistantChatOptions`, with the guide for its project and language. */
  private assistantChatLaunch(marker: ClaudioAssistantMarker): AssistantChatOptions {
    const project = marker.projectId ? this.projectStore.get(marker.projectId) : null;
    const scope = project ? { id: project.id, name: project.name, key: this.projectSettingsStore.stored(project.id, project.name)?.keyPrefix ?? '', path: project.path } : null;
    const launch = claudioMcpSync({ dataDir: this.config.dataDir, apiUrl: this.runtime.apiUrl, version: CLAUDIO_VERSION });
    return assistantChatOptions(launch, claudioAssistantPrompt(scope, marker.language));
  }

  /**
   * Claudio's own server for a process of a chat that is not the assistant: all of Claudio's tools
   * when the person switched them on for the chat, which then obey the chat's permission mode, and the
   * coordination toolsets the one table gives it (`coordinationAccessOf`): `own*` and `mesh*`.
   */
  private chatMcpLaunch(chat: { dir: string; permissionMode: PermissionMode; mcpConfig: string | null; claudioMcp: boolean; coordination: readonly ClaudioMcpToolset[] }): ChatMcpLaunch | null {
    const toolsets: ClaudioMcpToolset[] = [...(chat.claudioMcp ? (['claudio'] as const) : []), ...chat.coordination];
    if (!toolsets.length) return null;
    return chatMcpSync({ dataDir: this.config.dataDir, apiUrl: this.runtime.apiUrl, version: CLAUDIO_VERSION, toolsets }, chat.mcpConfig);
  }

  /**
   * What a process gets of the coordination tools of a shared project, by the one table
   * (`MESH_TOOLSET_TABLE`, docs/mesh-coordination.md#workers-and-flow-runs): an orchestration worker as
   * its graph and shell decide (`Orchestrator.meshAccessFor`), a flow run by the stage and shell its
   * launch recorded, both capped by the project as it is now. Every other chat, the graph's other runs
   * included, gets none.
   */
  private coordinationAccessOf(chat: MeshChatView): CoordinationAccess {
    return { mesh: this.meshAccessOf(chat), own: this.ownAccessOf(chat) };
  }

  /**
   * What a process gets of the private space between the person's own devices, by the `own_*` column
   * of the same table (`OWN_TOOLSET_TABLE`, docs/plans/my-devices-channel.md §6.1): a worker and a flow
   * run by their row, and an interactive chat gets the five with every write asking (`ask`), whether or
   * not the person switched all of Claudio's server on for it (§6.1: a chat started through `POST /chats`
   * has it off). Only where the repository has a scope and the person has another device: elsewhere every
   * call would be answered `404 my-devices.no-scope` or `409 my-devices.alone`.
   */
  private ownAccessOf(chat: MeshChatView): MeshAccess {
    if (chat.purpose === 'orchestration') {
      return chat.orchestrationId !== null && chat.orchestrationTaskId !== null ? this.orchestrator.ownAccessFor(chat.orchestrationId, chat.orchestrationTaskId, chat.provider) : 'none';
    }
    const project = this.projectOf(resolve(chat.cwd)).project;
    if (!project) return 'none';
    if (chat.purpose === 'flow') return chat.meshRun ? this.flowOwnAccess(project.id, chat.meshRun, chat.provider) : 'none';
    // A person's chat (`person`, or none recorded); the other runs Claudio starts by itself get nothing here
    if ((chat.purpose !== null && chat.purpose !== 'person') || chat.provider !== LEGACY_PROVIDER) return 'none';
    return this.ownReadyFor(project.id) ? 'ask' : 'none';
  }

  /** A flow run's access to the private space: its row of the `own_*` column, unless its flow said no */
  private flowOwnAccess(projectId: string, run: MeshRunRef, provider: string = LEGACY_PROVIDER): MeshAccess {
    const project = this.projectStore.get(projectId);
    if (!project) return 'none';
    return ownAccess({
      ...run,
      scoped: hasHostedRemote(project.path),
      ownDevices: this.myDevices.hasOtherDevice(),
      personSaysNo: this.projectSettingsStore.stored(projectId, project.name)?.flow?.meshTools === false,
      provider,
    });
  }

  /** The private space is there for a project's repository: it has a scope, and the person has another device */
  private ownReadyFor(projectId: string): boolean {
    const path = this.projectStore.get(projectId)?.path;
    return path !== undefined && this.myDevices.hasOtherDevice() && hasHostedRemote(path);
  }

  private meshAccessOf(chat: MeshChatView): MeshAccess {
    if (chat.purpose === 'orchestration') {
      return chat.orchestrationId !== null && chat.orchestrationTaskId !== null ? this.orchestrator.meshAccessFor(chat.orchestrationId, chat.orchestrationTaskId, chat.provider) : 'none';
    }
    if (chat.purpose !== 'flow' || !chat.meshRun) return 'none';
    const project = this.projectOf(resolve(chat.cwd)).project;
    return project ? this.flowMeshAccess(project.id, chat.meshRun, chat.provider) : 'none';
  }

  /** A flow run's access: its row of the table, while the project is shared and its flow did not say no */
  private flowMeshAccess(projectId: string, run: MeshRunRef, provider: string = LEGACY_PROVIDER): MeshAccess {
    return meshAccess({
      ...run,
      shared: this.sharedProjects.meshProjectOf(projectId) !== null,
      personSaysNo: this.projectSettingsStore.stored(projectId, this.projectStore.get(projectId)?.name)?.flow?.meshTools === false,
      provider,
      writes: this.meshWrites(projectId),
    });
  }

  /** Whether the person writes in a shared project: a viewer, or a person the owner removed, is refused for good (403) */
  private meshWrites(projectId: string): boolean {
    return this.sharedProjects.policy(projectId)?.refusal?.statusCode !== 403;
  }

  /** The same server for a live process, handed over with `mcp_set_servers`; null when it gets none. */
  private claudioServer(chat: { dir: string; permissionMode: PermissionMode; claudio: boolean; coordination: readonly ClaudioMcpToolset[] } & ClaudioMcpIdentity): Record<string, unknown> | null {
    // As at a launch: the coordination toolsets the chat gets (`coordinationAccessOf`) join, and stay when
    // the rest of Claudio's tools are switched off
    const toolsets: ClaudioMcpToolset[] = [...(chat.claudio ? (['claudio'] as const) : []), ...chat.coordination];
    if (!toolsets.length) return null;
    return dynamicClaudioServer({ dataDir: this.config.dataDir, apiUrl: this.runtime.apiUrl, version: CLAUDIO_VERSION, toolsets }, { chatId: chat.chatId, token: chat.token });
  }

  async setCredentials(credentials: StoredCredentials): Promise<SystemInfo> {
    await this.credentials.set(credentials);
    this.inUseCheckedAt.delete(DEFAULT_ID);
    return this.system(true);
  }

  /**
   * `claude auth login` on the CLI's own login succeeded. A token or an API key Claudio kept in the
   * vault would keep winning over the new credentials file (the variables beat it), so it is dropped.
   */
  async defaultSignedIn(): Promise<void> {
    const { auth } = await this.system(true);
    if (auth.tokenSource === 'wrapper-oauth-token' || auth.tokenSource === 'wrapper-api-key') await this.credentials.clear();
    this.inUseCheckedAt.delete(DEFAULT_ID);
    await this.accounts.confirm(DEFAULT_ID).catch(() => undefined);
    await this.system(true);
  }

  async clearCredentials(): Promise<SystemInfo> {
    await this.credentials.clear();
    this.inUseCheckedAt.delete(DEFAULT_ID);
    return this.system(true);
  }

  /** `claude auth status` only reports what is configured; this proves it with a minimal real request. */
  /**
   * What the first setup has done and what it has not, for the setup assistant and a "finish
   * setting up" card. Reads the detectors' caches (the first call waits for a detection).
   */
  async setupState(): Promise<SetupState> {
    const [providers, hosts, youtrack, tunnel] = await Promise.all([this.providers.statuses(), this.hosts.statuses(), this.trackers.status('youtrack'), this.tunnel.refresh()]);
    const auth = this.security.config;
    const credentials = this.youtrackCredentials.status();
    return {
      seen: this.appSettings.get().setupSeen,
      access: { mode: auth.mode, tokenSet: auth.tokenSet, readOnly: auth.readOnly },
      providers: providers
        .filter((status) => status.reason !== 'disabled')
        .map((status) => ({ id: status.id, label: status.label, state: status.state, reason: status.reason, account: status.account, keyStored: this.vault.has(status.id) })),
      hosts: hosts.map((status) => ({ id: status.id, cli: status.id === 'github' ? 'gh' : 'glab', state: status.state, reason: status.reason, hosts: status.hosts.map((entry) => ({ ...entry })) })),
      youtrack: { configured: credentials.host !== null && credentials.tokenSet, state: youtrack?.state ?? null, reason: youtrack?.reason ?? null },
      tailscale: { enabled: tunnel.enabled, managed: tunnel.managed, state: tunnel.tailscale.state, host: tunnel.tailscale.host },
      methods: setupMethods(),
      secrets: { sealed: this.vault.sealed, keyBeside: this.vault.keyBeside },
    };
  }

  /** The setup assistant was finished or skipped; refused like any app setting the environment owns */
  async markSetupSeen(): Promise<SetupState> {
    const settings = this.appSettings.get();
    if (!settings.setupSeen && settings.sources.setupSeen === 'env') {
      throw Object.assign(new Error('setupSeen is set by the environment (CLAUDIO_SETUP_SEEN) and cannot be changed here'), { statusCode: 409 });
    }
    if (!settings.setupSeen) await this.appSettings.update({ setupSeen: true });
    return this.setupState();
  }

  /**
   * Why Tailscale is not signed in from here, or null where it is: only the daemon the image starts
   * for Claudio is Claudio's to sign in, and only while the tunnel is offered at all.
   */
  private tailscaleRefusal(): string | null {
    if (!this.config.tailscaleManaged) return "This machine's Tailscale belongs to it: sign it in with the Tailscale app or tailscale up. Claudio signs in only the Tailscale it runs itself, in its Docker image.";
    if (!this.config.tunnelEnabled) return 'This Claudio does not offer the tunnel (CLAUDIO_TUNNEL is off), so it runs no Tailscale to sign in.';
    return null;
  }

  /** The binary a sign-in runs: the one the tool's detector resolved, the person's override included */
  private async setupBinary(tool: SetupTool): Promise<string | null> {
    if (tool === 'tailscale') return this.config.tailscaleBin;
    if (tool === 'gh' || tool === 'glab') return (await this.hosts.status(tool === 'gh' ? 'github' : 'gitlab'))?.binaryPath ?? null;
    if (tool === 'youtrack') return (await this.trackers.status('youtrack'))?.binaryPath ?? null;
    return (await this.providers.status(tool))?.binaryPath ?? null;
  }

  /** A tool's readiness read again after a sign-in or a sign-out: what decides whether it worked */
  private async setupReadiness(tool: SetupTool, host: string | null): Promise<boolean | null> {
    if (tool === 'tailscale') {
      // Signed in is any state past NeedsLogin: MagicDNS or HTTPS being off is the tailnet's setting, not the sign-in's
      const { tailscale } = await this.tunnel.refresh(true);
      return tailscale.state === 'ready' || tailscale.state === 'httpsDisabled' || tailscale.state === 'stopped';
    }
    if (tool === 'gh' || tool === 'glab') {
      const status = (await this.hosts.refresh()).find((s) => s.id === (tool === 'gh' ? 'github' : 'gitlab'));
      // Copilot falls back to gh's sign-in to github.com, and Copilot's Code is that sign-in: its
      // row has to move with gh's, not one detection TTL later
      if (tool === 'gh' && host === 'github.com') await this.providers.refresh({ only: ['copilot'] }).catch(() => undefined);
      return status?.hosts.find((entry) => entry.hostname === host)?.signedIn ?? false;
    }
    if (tool === 'youtrack') {
      const status = (await this.trackers.credentialsChanged('youtrack')).find((s) => s.id === 'youtrack');
      return status ? status.state === 'ready' : null;
    }
    if (tool === 'claude-code') {
      // The credential changed, so Core's shared read of the CLI is stale too
      const { cli, auth } = await this.system(true);
      await this.providers.refresh({ only: ['claude-code'], claude: { cli, auth } });
    } else {
      await this.providers.refresh({ only: [tool] });
    }
    return this.providers.knownSignedIn(tool);
  }

  async verifyAuth(): Promise<AuthVerification> {
    const inUse = this.accountInUse()?.id ?? null;
    const run = this.runtime.start({
      prompt: 'Reply with exactly: ok',
      model: 'haiku',
      name: 'auth-check',
      keepAlive: false,
      internal: true,
      permissionMode: 'manual',
      allowedTools: [],
    });
    const result = await this.runtime.waitForResult(run.id);
    this.runtime.remove(run.id);
    // The turn ran on the account new work starts on: a finished one is a check of it, a 401 marked it
    if (inUse && !result.isError) await this.accounts.markChecked(inUse).catch(() => undefined);
    const { auth } = await this.system(true);
    return { ok: !result.isError, detail: result.result.slice(0, 500), auth };
  }

  /**
   * The supervisor's question as a housekeeping chat, confined like a decision's one-shot (C3): no
   * transcript, no settings file of the person's or the project's, no MCP server, no way back into
   * Claudio, and only the tools of the `read-only` preset (the stored one, or the shipped one if it
   * was deleted) under `--restricted` and `dontAsk`, with `cli.supervisorMaxCostUsd` as
   * `--max-budget-usd`. Removed once it answers, like the auth check: the proposal is its record. A
   * start refused for room throws its refusal, which the Supervisor retries.
   */
  private async askSupervisor(question: SupervisorQuestion): Promise<SupervisorAnswer> {
    const preset = this.toolPresets.get('read-only') ?? DEFAULT_SUPERVISOR_PRESET;
    const allowedTools = preset.allowedTools ?? [];
    // A watcher reads: whatever the stored preset says, it never pushes
    const disallowedTools = [...new Set([...(preset.disallowedTools ?? []), ...PUSH_DENIED])];
    const run = this.runtime.start({
      prompt: question.prompt,
      cwd: question.cwd,
      model: question.model,
      name: 'supervisor',
      purpose: 'supervisor',
      keepAlive: false,
      internal: true,
      api: false,
      uploads: false,
      permissionMode: 'dontAsk',
      permissionPrompts: 'none',
      allowedTools,
      disallowedTools,
      confine: { tools: toolsOfRules(allowedTools), settingSources: [] },
      mcp: { servers: [], config: writeMcpConfigSync(this.config.dataDir, {}) },
      toolConfig: { preset, allowedTools, disallowedTools, mcp: null },
      maxBudgetUsd: question.maxCostUsd,
      // The draft answers `{ stuck, hint }`: whether to say anything is part of the answer, not prose to read
      jsonSchema: question.jsonSchema,
    });
    try {
      const result = await this.runtime.waitForResult(run.id);
      return { structured: result.structuredOutput, costUsd: result.costUsd, isError: result.isError };
    } finally {
      await Promise.race([this.runtime.exited(run.id), new Promise((r) => setTimeout(r, 10_000).unref())]);
      this.runtime.remove(run.id);
    }
  }

  /**
   * The projects the person imported, each with the chats under it and its repository's worktrees.
   * Nothing is discovered here: a directory Claude Code has run in is a project only once it is
   * imported.
   *
   * A repository's checkouts come from git's files (D6): the main one first, then every linked
   * worktree that exists and git would not prune, each with who in Claudio made it. Removed ones
   * are history in their chats, counted and never offered; eval lanes are Claudio's own scratch.
   */
  async projects(): Promise<Project[]> {
    const sessions = await this.sessions.listSessions();
    for (const s of sessions) if (s.worktree) this.repos.learn(s.worktree);
    // Counted from the chat list the project's page shows, so the figure agrees with it: a chat this
    // process runs (a "Work on it", a flow or an assistant chat) counts before the CLI writes its
    // transcript. Only where each chat is and when it moved are read; no chat is assembled
    const listed = await this.chats.placements();
    const records = this.projectStore.list();
    const settings = await this.projectSettingsStore.readAll(records);
    const real = (path: string) => this.repos.real(path);

    // Who made a worktree, the most specific maker first: what a run was for says more than a chat in it
    const creators = new Map<string, WorktreeCreator>();
    const made = (path: string | null | undefined, creator: WorktreeCreator) => {
      if (path && !creators.has(real(path))) creators.set(real(path), creator);
    };
    for (const orch of this.orchestrator.list()) {
      for (const task of orch.tasks) {
        if (!task.branch) continue;
        const path = task.worktree ?? join(orch.cwd, '.claude', 'worktrees', task.branch.replace(/^worktree-/, ''));
        made(path, { kind: 'orchestration', orchestrationId: orch.id, orchestrationName: orch.name, taskId: task.id, taskName: task.name });
      }
    }
    const items = this.db.connection.prepare('SELECT project_id, number, title, worktree FROM work_items WHERE worktree IS NOT NULL').all() as Array<{
      project_id: string;
      number: number;
      title: string | null;
      worktree: string;
    }>;
    for (const item of items) {
      const prefix = settings.get(item.project_id)?.keyPrefix;
      if (prefix) made(item.worktree, { kind: 'work-item', key: workItemKey(prefix, item.number), title: item.title });
    }
    // The session that first ran in a worktree the CLI made for it
    for (const s of [...sessions].sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))) {
      if (s.worktree) made(s.worktree.path, { kind: 'chat', chatId: s.id, title: s.title || null });
    }

    const MAIN = '';
    type Tally = { chatCount: number; lastActivity: string | null };
    const stats = new Map<string, Tally & { byWorktree: Map<string, Tally>; removed: Set<string> }>();
    const bump = (tally: Tally, at: string | null) => {
      tally.chatCount += 1;
      if (at && (!tally.lastActivity || at > tally.lastActivity)) tally.lastActivity = at;
    };
    for (const { placement: chat, updatedAt } of listed) {
      if (!chat.project) continue;
      const stat = stats.get(chat.project.id) ?? { chatCount: 0, lastActivity: null, byWorktree: new Map<string, Tally>(), removed: new Set<string>() };
      bump(stat, updatedAt);
      const key = chat.worktree ? real(chat.worktree.path) : MAIN;
      const of = stat.byWorktree.get(key) ?? { chatCount: 0, lastActivity: null };
      bump(of, updatedAt);
      stat.byWorktree.set(key, of);
      if (chat.worktree && !chat.worktree.exists) stat.removed.add(chat.worktree.path);
      stats.set(chat.project.id, stat);
    }

    const lanes = lanesRoot(this.config.dataDir);
    const underLanes = (path: string) => path === lanes || path.startsWith(`${lanes}/`);
    return records.map((p): Project => {
      const stat = stats.get(p.id);
      const { repo, insideWorktreeOf } = this.projectRepo(p);
      const worktrees: ProjectWorktree[] = [];
      if (repo) {
        for (const w of this.repos.worktreesOf(repo.commonDir, repo.mainCheckout)) {
          if (!w.exists || w.prunable || w.bare || underLanes(w.path)) continue;
          const chats = stat?.byWorktree.get(w.main ? MAIN : w.path);
          worktrees.push({
            path: w.path,
            cwd: repo.subdir ? join(w.path, repo.subdir) : w.path,
            name: w.main ? null : (this.repos.recordOf(w.path)?.name ?? w.id),
            branch: w.branch,
            main: w.main,
            detached: w.detached,
            locked: w.locked,
            chatCount: chats?.chatCount ?? 0,
            lastActivity: chats?.lastActivity ?? null,
            createdBy: w.main ? null : (creators.get(w.path) ?? null),
          });
        }
        worktrees.sort(
          (a, b) => Number(b.main) - Number(a.main) || (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '') || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
        );
      }
      return {
        id: p.id,
        name: p.name,
        path: p.path,
        repo,
        key: settings.get(p.id)?.keyPrefix ?? '',
        modules: settings.get(p.id)?.modules ?? [],
        worktrees,
        removedWorktrees: stat?.removed.size ?? 0,
        insideWorktreeOf,
        exists: existsSync(p.path),
        chatCount: stat?.chatCount ?? 0,
        lastActivity: stat?.lastActivity ?? null,
      };
    });
  }

  /**
   * A project's repository as the API shows it, from its record and where its path is now: the main
   * checkout, whether it is bare, and the main checkout's path when the project's own lies inside a
   * linked worktree (what re-pointing it, D12, would make of it).
   */
  private projectRepo(p: ProjectRecord): { repo: ProjectRepo | null; insideWorktreeOf: string | null } {
    if (!p.repo) return { repo: null, insideWorktreeOf: null };
    const facts = this.repos.place(p.path).repo;
    const same = facts?.commonDir === p.repo.commonDir ? facts : null;
    const bare = this.repos.configOf(p.repo.commonDir).bare;
    const mainCheckout = bare ? null : (same?.mainCheckout ?? this.repos.worktreesOf(p.repo.commonDir).find((w) => w.main)?.path ?? null);
    const repo: ProjectRepo = { commonDir: p.repo.commonDir, mainCheckout, subdir: p.repo.subdir, remote: p.repo.remote, bare };
    const insideWorktreeOf = same?.worktree ? (mainCheckout ? join(mainCheckout, same.subdir) : bareImportPath(p.repo.commonDir)) : null;
    return { repo, insideWorktreeOf };
  }

  /** The worktrees the CLI recorded in its transcripts are what let a chat in one find its repository. */
  private async chatPlaces(): Promise<ChatPlace[]> {
    const sessions = await this.sessions.listSessions();
    for (const s of sessions) if (s.worktree) this.repos.learn(s.worktree);
    return sessions.map(placeOf);
  }

  /** The repositories with the most chats that are not projects yet, then a few plain directories: what a first start offers to import (D8). */
  async projectCandidates(): Promise<ProjectCandidate[]> {
    const exclusions = suggestionExclusions(this.config, lanesRoot(this.config.dataDir), homedir());
    return projectCandidates(this.projectStore.list(), await this.chatPlaces(), this.repos, exclusions, this.projectSuggestions.hidden());
  }

  /** Stops offering one suggestion; `key` is a {@link ProjectCandidate}'s. */
  async hideProjectCandidate(key: unknown): Promise<void> {
    return this.projectSuggestions.hide(candidateKey(key));
  }

  async unhideProjectCandidate(key: unknown): Promise<void> {
    return this.projectSuggestions.unhide(candidateKey(key));
  }

  /**
   * What a path is before it is imported (D7): its repository, the path Import would record, why it
   * cannot be imported as it is, another clone of the same remote that already is a project, and how
   * many worktrees the repository has. Reads only.
   */
  inspectProjectPath(path: unknown): ProjectPathInspection {
    if (typeof path !== 'string' || !path.trim()) throw new Error('path is required');
    const target = this.projectStore.target(path.trim(), this.repos);
    const facts = target.place.repo;
    if (!facts) return { path: target.path, exists: target.exists, repo: null, importPath: target.importPath, conflict: target.conflict, sameRemoteAs: null, worktreeCount: 0 };
    const remote = this.repos.remoteOf(facts.commonDir);
    const repo: ProjectRepo = { commonDir: facts.commonDir, mainCheckout: target.mainCheckout, subdir: facts.bare ? '' : facts.subdir, remote, bare: target.bare };
    const worktreeCount = this.repos.worktreesOf(facts.commonDir, target.mainCheckout).filter((w) => !w.main && w.exists && !w.prunable).length;
    const normal = remote ? normalizeRemote(remote) : null;
    const clone = normal ? this.projectStore.list().find((p) => p.repo && p.repo.commonDir !== facts.commonDir && p.repo.remote && normalizeRemote(p.repo.remote) === normal) : undefined;
    return {
      path: target.path,
      exists: target.exists,
      repo,
      importPath: target.importPath,
      conflict: target.conflict,
      sameRemoteAs: clone ? { id: clone.id, name: clone.name } : null,
      worktreeCount,
    };
  }

  /**
   * A workspace is reached by its id only, so only as a confined API chat (D7): a project there would
   * open it to orchestrations, flows and the person's own chats, none of them confined
   */
  private refuseWorkspaceProject(path: unknown): void {
    if (typeof path === 'string' && path.trim() && (this.profile === 'headless' ? this.workspaces.overlaps(path.trim()) : this.workspaces.insideRoot(path.trim()))) {
      throw new Error(`${path.trim()} is or holds a workspace folder, which cannot be a project`);
    }
  }

  /**
   * Imports a directory and writes its settings from the template and modules asked for. A
   * directory that was a project before takes its old id back, and with it its settings and work
   * items.
   */
  async importProject(req: ImportProjectRequest): Promise<Project> {
    const setup = parseProjectSetup(req);
    const active = () => new Set(this.projectStore.list().map((p) => p.id));
    const imported = active();
    this.refuseWorkspaceProject(req.path);
    const record = await this.projectStore.add({ path: req.path, ...(req.name ? { name: req.name } : {}) }, this.repos, (path, repo) =>
      this.projectSettingsStore.idForPath(path, active(), repo, (old) => {
        const placed = this.repos.place(old).repo;
        return placed ? { commonDir: placed.commonDir, subdir: placed.subdir } : null;
      }),
    );
    const { settings, previous } = await this.projectSettingsStore.create(record, setup, this.projectStore.list());
    // A directory imported again can come back with other modules: whoever shows its tabs has to know
    if (previous) this.projectUpdated(record, settingsChanges(previous, settings), settings.modules);
    // Other tabs list projects too, and the All projects board takes the new one in
    if (!imported.has(record.id)) this.events.emit({ type: 'project.created', title: `${record.name} added`, projectId: record.id, projectName: record.name });
    return this.projectView(record.id);
  }

  /** A new directory in the workspace, imported straight away. The template is checked before the directory exists. */
  async createProject(req: CreateProjectRequest): Promise<Project> {
    const setup = parseProjectSetup(req);
    const { name, gitUrl } = req as { name?: unknown; gitUrl?: unknown };
    if (typeof name !== 'string') throw new Error('name is required: the name of the new directory');
    if (gitUrl !== undefined && gitUrl !== null && typeof gitUrl !== 'string') throw new Error('gitUrl must be a URL to clone');
    const path = await this.workspace.create(req.name ?? '', req.gitUrl || undefined);
    return this.importProject({ path, ...(setup.template ? { template: setup.template } : {}), ...(setup.modules ? { modules: setup.modules } : {}) });
  }

  /** The five built-in templates, as data a wizard draws. */
  projectTemplates(): ProjectTemplate[] {
    return structuredClone([...PROJECT_TEMPLATES]);
  }

  /**
   * Renames a project, changes its key prefix or its modules, or re-points it inside its own
   * repository (D12). Everything is validated before anything is written, so a prefix another
   * project holds does not leave a rename half done. Switching a module off only hides it: its data
   * stays where it is. Re-pointing keeps the id, so the chats, settings, work items and journal stay
   * with the project; nothing on disk changes, the worktree it pointed at included.
   */
  async updateProject(id: string, req: UpdateProjectRequest): Promise<Project> {
    const record = this.requireProject(id);
    const body: Partial<Record<keyof UpdateProjectRequest, unknown>> = req && typeof req === 'object' ? req : {};
    if (body.name === undefined && body.key === undefined && body.modules === undefined && body.path === undefined) throw new Error('name, key, modules or path is required');
    if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) throw new Error('name is required');
    const key = body.key === undefined ? undefined : parseKeyPrefix(body.key);
    const modules = body.modules === undefined ? undefined : parseModules(body.modules);
    this.refuseWorkspaceProject(body.path);
    const repointed = body.path === undefined ? null : await this.projectStore.planRepoint(id, body.path, this.repos);

    const active = this.projectStore.list();
    const { before, after } = await this.projectSettingsStore.update(record, (current) => ({ ...current, ...(key ? { keyPrefix: key } : {}), ...(modules ? { modules } : {}) }), active);
    const changes: ProjectChange[] = settingsChanges(before, after);
    let current = record;
    if (typeof body.name === 'string' && body.name.trim() !== record.name) {
      current = await this.projectStore.rename(id, body.name);
      if (current.name !== record.name) changes.push('name');
    }
    if (repointed && (repointed.path !== current.path || repointed.repo?.subdir !== current.repo?.subdir)) {
      current = { ...repointed, name: current.name };
      await this.projectStore.replace(current);
      // So a re-import by path finds it after a removal
      await this.projectSettingsStore.repath(current);
      changes.push('path');
    }
    this.projectUpdated(current, changes, after.modules);
    return this.projectView(id);
  }

  /** Off only when the person turned it off in `trackers.json`: a tracker with no entry is on. */
  private trackerEnabled(id: TrackerId): boolean {
    return this.trackersSettings.get().trackers[id]?.enabled !== false;
  }

  /**
   * The one door import, listing and sync go through to a tracker's CLI: a tracker the person turned
   * off reads and writes nothing, whatever the project's settings still say. The host's own
   * readiness is checked behind it, by `hostAccess`.
   */
  private async trackerAccess(projectPath: string, tracker: TrackerId): Promise<TrackerAccess> {
    if (!this.trackerEnabled(tracker)) throw new TrackerError('this tracker is turned off in the trackers settings', 409, 'tracker-disabled');
    if (tracker === 'youtrack') return this.youtrackAccess(projectPath);
    return this.pullRequests.hostAccess(projectPath);
  }

  /**
   * YouTrack is not the project's host: its calls go to the instance Claudio keeps the address and
   * token of, through the `youtrack-app` the detector found ready, with the token only in the
   * child's environment.
   */
  private async youtrackAccess(projectPath: string): Promise<TrackerAccess> {
    const status = await this.trackers.status('youtrack');
    const credentials = this.youtrackCredentials.get();
    if (!status || status.state !== 'ready' || !status.binaryPath || !credentials) {
      const reason = status?.state === 'not-installed' ? 'cli-missing' : status?.state === 'incompatible' ? 'cli-incompatible' : status?.state === 'signed-out' || !credentials ? 'tracker-signed-out' : 'unreachable';
      throw new TrackerError(`YouTrack is not ready (${status?.reason ?? status?.state ?? 'unknown'}): see Settings, Integrations`, 409, reason);
    }
    const binaryPath = status.binaryPath;
    const cwd = mainCheckout(projectPath);
    return {
      host: null,
      hostname: credentials.host,
      repo: null,
      // The address and token come from the vault, laid over by the execution layer (`buildHostEnv`)
      run: (call) => runHostCall(call, { binaryPath, cwd, baseEnv: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, processes: this.children }),
      issueUrl: (key) => youtrackIssueUrl(credentials.host, key),
    };
  }

  /** The project's settings document, created on first read with every module off. */
  async projectSettings(id: string): Promise<ProjectSettings> {
    return this.projectSettingsStore.read(this.requireProject(id), this.projectStore.list());
  }

  /** Replaces the settings document whole, after validating it. */
  async saveProjectSettings(id: string, input: unknown): Promise<ProjectSettings> {
    const record = this.requireProject(id);
    const settings = parseProjectSettings(input);
    const active = this.projectStore.list();
    const before = await this.projectSettingsStore.read(record, active);
    // The promotion gate holds for a project's override as for the global document (D1)
    this.decisions.checkProjectActivation(before.decisions ?? null, settings.decisions ?? null);
    await this.projectSettingsStore.write(record, settings, active);
    this.projectUpdated(record, settingsChanges(before, settings), settings.modules);
    return settings;
  }

  /**
   * What the team writes: only its team and its flow. The team hands back the whole document it
   * read, and writing all of it would put back a module switched since that read, and replace a part
   * a hand edit broke with the default the read answered for it.
   */
  private async saveTeamSettings(id: string, settings: ProjectSettings): Promise<ProjectSettings> {
    const record = this.requireProject(id);
    const { before, after } = await this.projectSettingsStore.update(
      record,
      (current) => {
        const { team: _team, flow: _flow, ...rest } = current;
        return parseProjectSettings({ ...rest, ...(settings.team ? { team: settings.team } : {}), ...(settings.flow ? { flow: settings.flow } : {}) });
      },
      this.projectStore.list(),
    );
    this.projectUpdated(record, settingsChanges(before, after), after.modules);
    return after;
  }

  /** 404 for a project that is not imported; the docs routes check it before they touch the registry. */
  assertProjectDocsProject(projectId: string): void {
    if (!this.projectStore.get(projectId)) throw new ProjectDocsError('project not found', 404);
  }

  /**
   * "Ask Claude about this document": a normal chat in the project, with the document's link in the
   * prompt, so the person drives any change in a chat they can watch. The Docs connector reaches it
   * through the account's own claude.ai connectors; nothing is pre-approved.
   */
  async askAboutProjectDoc(projectId: string, docId: string, language: ClaudioLanguage = 'en'): Promise<ChatSummary> {
    this.assertProjectDocsProject(projectId);
    const record = this.requireProject(projectId);
    const doc = this.projectDocs.find(projectId, docId);
    if (!existsSync(record.path)) throw new ProjectDocsError(`the project's directory ${record.path} is missing`, 409);
    // The title is the document's, which anyone it is shared with may have written
    const title = escapeMentions(doc.title);
    const lead = language === 'es' ? `Hablemos del documento «${title}»` : `Let's talk about the document "${title}"`;
    const prompt = [
      lead,
      `The document lives in Claude Docs: ${doc.url}`,
      'Use the Claude Docs connector to read it first. Change it only if I ask you to.',
    ].join('\n\n');
    return this.chats.create({ prompt, cwd: record.path });
  }

  private requireProject(id: string): ProjectRecord {
    const record = this.projectStore.get(id);
    if (!record) throw new NotFoundError('project not found');
    return record;
  }

  private projectUpdated(project: ProjectRecord, changes: ProjectChange[], modules: ProjectModule[]): void {
    this.lessons.invalidate();
    if (!changes.length) return;
    this.events.emit({ type: 'project.updated', title: `${project.name} updated`, projectId: project.id, projectName: project.name, changes, modules });
  }

  /**
   * Forgets a project in Claudio. What Claude Code keeps about it is `purgeProject`, and is not
   * touched; neither are its settings document and work items, which importing it again brings back.
   */
  async removeProject(id: string): Promise<void> {
    const record = this.projectStore.get(id);
    await this.projectStore.remove(id);
    if (record) this.events.emit({ type: 'project.removed', title: `${record.name} removed`, projectId: record.id, projectName: record.name });
  }

  // ---------- journal and memory proposals ----------

  /**
   * The settings of a project whose journal or memory proposals are read or decided. Both need the
   * project imported; a change also needs its Memory module on. With the module off everything
   * stays, only hidden (decision 4).
   */
  async memoryProject(projectId: string, access: 'read' | 'write'): Promise<ProjectSettings> {
    const settings = await this.projectSettings(projectId);
    if (access === 'write' && !settings.modules.includes('memory')) {
      throw new WorkItemError("the Memory module is off in this project: switch it on in the project's settings to change its memory", 409);
    }
    return settings;
  }

  // ---------- the flow by column ----------

  /** `GET /projects/:id/flow`: readable with the flow off, as a project's other modules are. */
  projectFlow(projectId: string) {
    this.requireProject(projectId);
    return this.flow.projectFlow(projectId);
  }

  /** `GET /projects/:id/flow/waiting`: the cards switching the flow on left waiting; none while it is off. */
  projectFlowWaiting(projectId: string): FlowWaiting {
    this.requireProject(projectId);
    return this.flow.waiting(projectId);
  }

  /**
   * `POST /projects/:id/flow/start-waiting`: a person starts the waiting cards, one run each, as if
   * each had entered its column. 409 while the flow is off.
   */
  /** The person lets a held card's run start past today's cap; the flow dispatches once the gate hears of it. */
  grantFlowSpendPass(itemId: string): FlowSpendPass {
    if (!this.workItems.find(itemId)) throw new NotFoundError('work item not found');
    return { itemId, day: this.spend.grantItemPass(itemId) };
  }

  startWaitingFlowRuns(projectId: string): FlowStartWaitingResult {
    this.requireProject(projectId);
    return this.flow.startWaiting(projectId);
  }

  /**
   * Keeps the language an `Accept-Language` header names, when it names one of Claudio's: the panel
   * sends the person's with every request. A header that names none (`*`, which a script's fetch
   * sends, or another language) leaves the last one as it was.
   */
  noteLanguage(header: unknown): void {
    if (typeof header !== 'string') return;
    const named = header.split(',').some((tag) => (CLAUDIO_LANGUAGES as readonly string[]).includes(tag.trim().toLowerCase().split(/[-_;]/)[0] ?? ''));
    if (named) this.language = claudioLanguage(header);
  }

  /**
   * `POST /decisions/:id/palette-action`: what the palette's person did with the proposal. Null when
   * the row is gone; the row unchanged on a later report. Throws for a row of another point.
   */
  reportPaletteAction(id: string, commandId: string | null): DecisionRecord | null {
    const row = this.db.decision(id);
    if (!row) return null;
    if (row.point !== 'palette.intent') throw Object.assign(new Error(`decision ${id} is not a palette.intent row`), { statusCode: 400 });
    const updated = this.db.setDecisionPaletteAction(id, commandId, new Date().toISOString());
    this.decisionResolvers.soon();
    return updated;
  }

  /** `POST /decisions/notification-opened`: the app was opened from the push with this key. */
  reportNotificationOpened(key: string): string | null {
    const id = this.db.markNotificationOpened(key, new Date().toISOString());
    if (id) this.decisionResolvers.soon();
    return id;
  }

  /** The person's language as the panel last said it. */
  personLanguage(): ClaudioLanguage {
    return this.language;
  }

  /** `GET /projects/:id/flow/runs`: the team's activity, a page at a time; readable with the flow off. */
  projectFlowRuns(projectId: string, query: FlowRunQuery = {}): FlowRunPage {
    this.requireProject(projectId);
    return this.flow.page(projectId, query);
  }

  /** `GET /work-items/:itemId/runs`: every flow run of an item, newest first, readable as the item is. */
  async workItemRuns(itemId: string): Promise<FlowRun[]> {
    await this.workItemAccess(itemId, 'read');
    return this.flow.itemRuns(itemId);
  }

  /**
   * `POST /flow-runs/:runId/retry`: queues a failed run's step again, as a person's move. Writing to
   * the item, so its project must be imported, as for any change to it.
   */
  async retryFlowRun(runId: string): Promise<FlowRun> {
    const run = this.flow.run(runId);
    if (!run) throw new FlowError('flow run not found', 404);
    await this.workItemAccess(run.itemId, 'write');
    return this.flow.retry(runId);
  }

  // ---------- the project assistant ----------

  private async assistantProject(projectId: string): Promise<AssistantProject> {
    const record = this.projectStore.get(projectId);
    if (!record) throw new AssistantError('project not found', 404);
    if (!existsSync(record.path)) throw new AssistantError("the project's directory is missing on disk", 409);
    return { id: record.id, name: record.name, path: record.path, settings: await this.projectSettings(projectId) };
  }

  /** A project's runs are listed while it is imported, whatever its directory's state. */
  assistantProjectExists(projectId: string): void {
    if (!this.projectStore.get(projectId)) throw new AssistantError('project not found', 404);
  }

  private assistantScope(project: AssistantProject, scope: 'project' | 'user'): ConfigScope {
    return scope === 'project' ? projectScope(project.path) : userScope(this.config);
  }

  /**
   * What a run is handed beside its directory. Each part is read on its own and a part that cannot be
   * read counts as none: the run can still read the directory, which is what it is for.
   */
  private async assistantKnown(project: AssistantProject): Promise<AssistantKnown> {
    const quiet = async <T>(read: () => Promise<T> | T, fallback: T): Promise<T> => {
      try {
        return await read();
      } catch {
        return fallback;
      }
    };
    const scope = projectScope(project.path);
    const [memory, agents, skills, commands, sessions] = await Promise.all([
      quiet(() => this.memory.list(encodeProjectId(project.path)), []),
      quiet(async () => (await this.resources.list(scope, 'agents')).map((r) => r.name), [] as string[]),
      quiet(async () => (await this.resources.list(scope, 'skills')).map((r) => r.name), [] as string[]),
      quiet(async () => (await this.resources.list(scope, 'commands')).map((r) => r.name), [] as string[]),
      quiet(() => this.sessions.listSessions(encodeProjectId(project.path)), []),
    ]);
    const journal = await quiet(() => this.journal.handoff(project.id), { text: '', entries: 0, bytes: 0, lessons: 0, lessonBytes: 0 });
    const items = await quiet(() => this.workItems.list({ projectId: project.id }), []);
    const milestones = await quiet(() => this.workItems.milestones(project.id).filter((m) => m.state === 'open').map((m) => m.name), [] as string[]);
    const commits = !(await isGitRepoAsync(project.path)) ? null : await quiet(async () => Number(await gitAsyncText(project.path, ['rev-list', '--count', 'HEAD'], 10_000)) || 0, 0);
    const chats = [...sessions].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    const instructions = await quiet(async () => {
      const file = join(project.path, 'CLAUDE.md');
      return existsSync(file) ? await readFile(file, 'utf8') : null;
    }, null);
    return {
      facts: {
        memoryFiles: memory.length,
        journalEntries: journal.entries,
        workItems: items.length,
        milestones,
        teamMembers: project.settings.team?.members.length ?? 0,
        resources: [...agents, ...skills, ...commands],
        chats: chats.length,
        commits,
      },
      journal: journal.text,
      chats: chats.map((c) => (c.firstPrompt ?? c.title).replace(/\s+/g, ' ').trim().slice(0, 140)).filter(Boolean),
      // No rules are listed yet: the assistant proposes them only once the rules resource is built
      resources: { agents, skills, commands, rules: [] },
      instructions,
      git: await quiet(() => assistantGit(project.path), null),
    };
  }

  /**
   * Starts an assistant run's chat in the project's directory: confined to the read tools (the only
   * ones it has, kept to the directory) in `dontAsk`, with no settings source, MCP server, preset or
   * uploads directory, the journal and CLAUDE.md appended but never recorded, the result held to the
   * run's schema, and one turn. A run a restart cut off continues in its own chat, confined again.
   */
  private async launchAssistantRun(launch: AssistantLaunch, onStart: (chatId: string, provider?: ProviderId, effort?: Effort | null) => void): Promise<void> {
    const resumed = launch.resumeChatId ? this.runtime.get(launch.resumeChatId) : null;
    // A run with no shell cannot push, and says so
    const policy: ToolPolicy = { ...launch.policy, gitPush: 'deny' };
    const options = {
      model: launch.model ?? undefined,
      ...effortOption(this.effortPassed(launch.effort)),
      appendSystemPrompt: launch.appendSystemPrompt || undefined,
      permissionMode: launch.permissionMode,
      allowedTools: launch.allowedTools,
      disallowedTools: launch.disallowedTools,
      toolPreset: null,
      mcp: { servers: [] },
      permissionPrompts: 'none' as const,
    };
    const confine: ChatConfinement = { tools: launch.tools, settingSources: [] };
    // Not recorded, as for a member's run: the CLI would otherwise send the run's prompt, rendered
    // for a confined session, to a person who continues the chat after the run
    const extras = { jsonSchema: launch.jsonSchema, keepAlive: false, confine, systemPromptSnapshot: 'off' as const, purpose: 'assistant' as const };
    // An assistant run is confined and never guarded (D12): said outright, not left to the project's opt-in
    if (launch.resumeChatId) {
      onStart(launch.resumeChatId, LEGACY_PROVIDER, this.effortPassed(options.effort) ?? (resumed ? usedEffort(resumed) : null));
      await this.chats.resume(launch.resumeChatId, { ...options, prompt: launch.prompt }, { ...extras, guards: null });
      return;
    }
    await this.chats.create(
      { ...options, ...extras, provider: LEGACY_PROVIDER, policy, prompt: launch.prompt, cwd: launch.cwd },
      (started) => onStart(started.id, LEGACY_PROVIDER, usedEffort(started)),
      undefined,
      null,
    );
  }

  /** The effort a chat starts with, from what was asked: none when it is not one of the levels. */
  private effortPassed(effort: string | null | undefined): Effort | null {
    return isEffort(effort) ? effort : null;
  }

  /**
   * A member the assistant proposed, added through the team service. When the run wrote its own
   * instructions, their file is written first, where no file of that name exists, so the team keeps
   * it as the person's; if the team then refuses the member, the file goes with it.
   */
  private async addAssistantMember(project: AssistantProject, member: ProjectTeamMember, content: string | null): Promise<void> {
    const dir = join(project.path, '.claude', 'agents');
    const file = join(dir, `${member.agent}.md`);
    let wrote = false;
    if (content !== null && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(member.agent) && !existsSync(file)) {
      await mkdir(dir, { recursive: true });
      try {
        await writeFile(file, content, { flag: 'wx' });
        wrote = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    try {
      await this.team.putMember(project.id, member.agent, { ...member, createFile: true });
    } catch (err) {
      if (wrote) await rm(file, { force: true });
      throw err;
    }
  }

  /**
   * A chat Claudio started for a run of its own, the flow's or the assistant's: a person who
   * continues it gets it back without the run's rules (`ChatService.resume`).
   */
  private memberChat(chatId: string): boolean {
    try {
      return this.flow.ranChat(chatId) || !!this.db.connection.prepare('SELECT 1 FROM assistant_runs WHERE chat_id = ? LIMIT 1').get(chatId);
    } catch {
      return false;
    }
  }

  /**
   * Starts a flow run's chat, as the member's agent with its model, the journal appended to the
   * system prompt, the stage's rules and budget, and the result held to the run's schema. Working
   * and verifying happen in the item's own worktree, which first gets the item's tied documents from
   * the checkout, where the refine wrote them (`syncItemDocuments`); refining in the checkout. A
   * Developer's run continues its own chat from an earlier round, or starts one if that chat cannot
   * be continued; a run a restart cut off continues in its chat or fails.
   */
  private async launchFlowRun(launch: FlowLaunch, onStart: (chatId: string, provider?: ProviderId, effort?: Effort | null) => void): Promise<void> {
    const { item, member, run } = launch;
    const record = this.requireProject(item.projectId);
    if (!existsSync(record.path)) throw new Error(`the project's directory ${record.path} is missing`);
    const resumed = launch.resumeChatId ? this.runtime.get(launch.resumeChatId) : null;
    // The member's own, else what the guides recommend for its model at this stage
    const effort = resolveEffort(run.stage, member.model, member.effort);
    const agentsFile = await this.flowAgentsFile(record.path, member);
    const place = launch.inWorktree ? itemWorktree(record.path, item) : null;
    if (place && (place.worktree !== item.worktree || place.branch !== item.branch)) {
      this.workItems.setWorktree(item.id, { worktree: place.worktree, branch: place.branch });
    }
    let prompt = launch.prompt;
    if (place) {
      // Before any chat: a resumed Developer's chat, or one a restart cut off, needs the spec too
      const settings = await this.projectSettings(item.projectId);
      const sync = await syncItemDocuments({
        item,
        links: this.workItems.links(item.id),
        projectPath: record.path,
        documentsRoot: settings.documents?.path ?? DEFAULT_DOCUMENTS_PATH,
        place,
      }).catch((err: unknown) => {
        throw new ItemDocumentsError(`the item's documents could not be brought into its worktree: ${errorMessage(err)}`);
      });
      for (const s of sync.skipped) console.warn(`[flow] ${item.key}: document ${s.path} not brought into the worktree: ${s.reason}`);
      const line = documentsLine(sync.present);
      // The short "carry on" prompt of a restart keeps to itself: the chat was already told
      if (line && !launch.continuing) prompt = withDocumentsLine(prompt, line);
    }
    // The stage's row of the coordination table: the same answer gives the process its tools and the
    // prompt its paragraph. A new chat is told; one the run continues was told when it began
    const meshRun: MeshRunRef = {
      role: `flow-${run.stage}`,
      shell: shellOf({ permissionMode: launch.permissionMode, allowedTools: launch.allowedTools, commands: commandsOf(launch.policy.commands.allow), prompts: 'none' }),
    };
    const meshParagraph = coordinationPrompt(this.flowMeshAccess(item.projectId, meshRun), this.flowOwnAccess(item.projectId, meshRun));
    if (!launch.resumeChatId && meshParagraph) prompt = `${prompt}\n\n${meshParagraph}`;
    // Guarded or not by the stage's override, the project and the global settings; a guard that cannot run fails the run before a chat exists
    const guards = await this.guardLauncher.prepare({
      kind: 'flow',
      stage: run.stage,
      cwd: place?.cwd ?? record.path,
      worktree: place?.cwd ?? null,
      mainCheckout: record.path,
      project: await this.projectSettings(item.projectId),
      projectId: item.projectId,
      policy: { commands: launch.policy.commands.allow !== 'none', edits: launch.policy.edit.allow !== 'none' },
    });
    const options = {
      model: member.model,
      ...effortOption(effort),
      appendSystemPrompt: launch.appendSystemPrompt || undefined,
      permissionMode: launch.permissionMode,
      allowedTools: launch.allowedTools,
      disallowedTools: launch.disallowedTools,
      ...(launch.maxBudgetUsd !== null ? { maxBudgetUsd: launch.maxBudgetUsd } : {}),
      toolPreset: null,
      permissionPrompts: 'none' as const,
    };
    const extras = { agent: member.agent, agentsFile, jsonSchema: launch.jsonSchema, systemPromptSnapshot: 'off' as const, uploads: false as const, keepAlive: false, purpose: 'flow' as const, lessons: 'handoff' as const };
    const link = (chatId: string): void => {
      try {
        this.workItems.link(item.id, { kind: 'chat', role: run.stage, chatId, teamRole: member.role }, { actor: { kind: 'agent', role: member.role } });
        this.meshCoordination.chatStarted(chatId);
      } catch {
        // The run knows its chat, and its result still lands; only the item's list of chats misses it
      }
    };
    if (launch.resumeChatId && launch.compactFirst) {
      // Before onStart, so the run never sees the compaction's chat, result or exit. It runs under the
      // run's own policy and budget (so a push stays denied), and never fails the run: one that does
      // not happen leaves the chat as it was
      await this.context.compactAndWait(launch.resumeChatId, { flowRunId: run.id, options: { ...options, agent: member.agent, agentsFile, guards } });
    }
    if (launch.resumeChatId) {
      const chatId = launch.resumeChatId;
      // Told first: the result is matched to the run by its chat, and may not wait for the resume to return
      // A chat goes on with the last execution's effort unless the run gives one
      onStart(chatId, LEGACY_PROVIDER, this.effortPassed(options.effort) ?? (resumed ? usedEffort(resumed) : null));
      try {
        await this.chats.resume(chatId, { ...options, prompt }, { ...extras, meshRun, guards });
        link(chatId);
        return;
      } catch (err) {
        // A new chat would know nothing of the run it is meant to carry on
        if (launch.continuing) throw err;
        // otherwise falls through to a chat of its own
      }
    }
    await this.chats.create(
      { ...options, ...extras, provider: LEGACY_PROVIDER, policy: launch.policy, prompt, cwd: place?.cwd ?? record.path },
      (started) => {
        onStart(started.id, LEGACY_PROVIDER, usedEffort(started));
        link(started.id);
      },
      undefined,
      guards,
      undefined,
      undefined,
      undefined,
      meshRun,
    );
  }

  /**
   * A person's chat in `cwd`: guarded when its project opted in and a rule is on. A run that can
   * neither run commands nor write files (`policy`), or is confined to a tool list, gets none (D12),
   * and so does the assistant, whose launch passes `null` before this is asked. Null leaves the chat
   * as it always ran.
   */
  private async guardsForChat(cwd: string, opts: { policy?: ToolPolicy | null; confined?: boolean } = {}): Promise<ChatGuardPlan | null> {
    const project = this.projectOf(resolve(cwd)).project;
    if (!project) return null;
    const settings = await this.projectSettings(project.id);
    return this.guardLauncher.prepare(this.chatGuardRequest(resolve(cwd), project.id, settings, opts));
  }

  private chatGuardRequest(cwd: string, projectId: string, project: Pick<ProjectSettings, 'guards' | 'flow'> | null, opts: { policy?: ToolPolicy | null; confined?: boolean }): GuardRequest {
    return {
      kind: 'chat',
      cwd,
      mainCheckout: this.projectStore.get(projectId)?.path ?? null,
      project,
      projectId,
      policy: guardPolicyOf(opts.policy),
      confined: !!opts.confined,
      interactive: true,
    };
  }

  /**
   * The guard plan of a spawn its caller handed none to (D6): derived again from the request the
   * chat's last plan came from, with the global settings and the project's as they are now, or, for
   * a person's chat that ran unguarded, from its project's opt-in. Synchronous, like the spawn: the
   * self-test ran when the chat's first plan was prepared, or at server start.
   */
  private guardsAtSpawn(chat: GuardSubject): ChatGuardPlan | null {
    const last = chat.plan?.request;
    let request: GuardRequest | null;
    if (last) {
      const projectId = last.projectId ?? null;
      const record = projectId ? this.projectStore.get(projectId) : undefined;
      request = projectId ? { ...last, project: this.projectSettingsStore.stored(projectId, record?.name) ?? last.project } : last;
    } else if (chat.person) {
      const project = this.projectOf(resolve(chat.cwd)).project;
      request = project
        ? this.chatGuardRequest(resolve(chat.cwd), project.id, this.projectSettingsStore.stored(project.id, project.name), { policy: chat.policy, confined: chat.confined })
        : null;
    } else request = null;
    return request ? this.guardLauncher.prepareNow(request) : null;
  }

  /**
   * The member's definition for `--agents`, from the agent file in the project's checkout: the item's
   * worktree only has the agent files that were committed, and the file a person edits in Claudio is
   * the one that should run. It carries what the file says of the agent (its tools, the tools it is
   * denied, as a list in either YAML form) and the member's model, which is Claudio's to set, so a
   * file's `model` never runs a role on a model its screen does not show. Named by its content, so
   * the same definition is one file.
   */
  private async flowAgentsFile(projectPath: string, member: ProjectTeamMember): Promise<string> {
    const { agent } = member;
    const source = join(projectPath, '.claude', 'agents', `${agent}.md`);
    let content: string;
    try {
      content = await readFile(source, 'utf8');
    } catch {
      throw new Error(`the agent file .claude/agents/${agent}.md is missing: write it again from the Team screen`);
    }
    return agentsDefinitionFile(content, agent, member.model, join(this.config.dataDir, 'flow-agents'));
  }

  // ---------- work items ----------
  //
  // A project whose Board module is off keeps its items, and they stay readable so nothing looks
  // lost; what it refuses is a change. A project removed from Claudio keeps them too, for the day
  // its directory is imported again, but it is not a place anything is created in.

  /**
   * The settings of a project its work items are read or written in. A write needs the project
   * imported and its Board module on; a read only needs it imported.
   */
  async workItemProject(projectId: string, access: 'read' | 'write'): Promise<ProjectSettings> {
    const settings = await this.projectSettings(projectId);
    if (access === 'write' && !settings.modules.includes('board')) {
      throw new WorkItemError("the Board module is off in this project: switch it on in the project's settings to change its work items", 409);
    }
    return settings;
  }

  /**
   * The documents folder of an imported project. A write needs its Documents module on; a read does
   * not, as the board's reads do not need the Board module.
   */
  private async documentsPlace(projectId: string, access: 'read' | 'write'): Promise<DocumentsPlace> {
    const record = this.requireProject(projectId);
    const settings = await this.projectSettings(projectId);
    if (access === 'write' && !settings.modules.includes('documents')) {
      throw new DocumentError("the Documents module is off in this project: switch it on in the project's settings to change its documents", 409);
    }
    return { projectPath: record.path, root: settings.documents?.path ?? DEFAULT_DOCUMENTS_PATH };
  }

  /** What `MergeService` needs for one row of either table: the host's calls, and the checkouts the branch lives in */
  private async mergeTarget(id: string): Promise<MergeTarget | null> {
    const base = await this.changeRequests.target(id);
    if (!base) return null;
    const sql = this.db.connection;
    const item = sql.prepare('SELECT host, item_id, project_id FROM work_item_pull_requests WHERE id = ?').get(id) as { host: string; item_id: string; project_id: string } | undefined;
    if (item) {
      const adapter = codeHostAdapter(hostOf(item.host));
      if (!adapter) return null;
      const record = this.projectStore.get(item.project_id);
      const work = this.workItems.find(item.item_id);
      // Only a worktree the item already has: reading a merge state makes no branch and no checkout
      const worktree = record && work ? existingItemWorktree(record.path, work) : null;
      const target = mergeTargetOf(base, hostOf(item.host), adapter, record ? { home: mainCheckout(record.path), worktree } : null);
      target.busy = () => this.itemBusy(item.item_id);
      return target;
    }
    const orch = sql.prepare('SELECT host, orchestration_id, cwd FROM orchestration_pull_requests WHERE id = ?').get(id) as { host: string; orchestration_id: string; cwd: string } | undefined;
    if (!orch) return null;
    const adapter = codeHostAdapter(hostOf(orch.host));
    if (!adapter) return null;
    const worktree = this.orchestrator.get(orch.orchestration_id)?.integration?.worktree ?? null;
    const target = mergeTargetOf(base, hostOf(orch.host), adapter, { home: mainCheckout(orch.cwd), worktree: worktree && existsSync(worktree) ? worktree : null });
    // The integration worktree is in use while the fixer Claudio started for this request works in it
    target.busy = () => Boolean(sql.prepare("SELECT 1 FROM orchestration_pull_requests WHERE id = ? AND fix_state = 'fixing'").get(id));
    return target;
  }

  /** A chat or a run is working on the item: what a push or a rewrite of its branch must not meet */
  private itemBusy(itemId: string): boolean {
    if (this.flow.itemRunning(itemId)) return true;
    return this.workItems.links(itemId).some((l) => l.role === 'work' && (l.chatState === 'working' || l.chatState === 'waiting' || l.taskStatus === 'running'));
  }

  /** The item, after the same check on the project it belongs to. Reads of a removed project's items still work. */
  /**
   * `GET /for-you`: what waits for the person across every project, shared or not: assigned to them,
   * waiting for their decision or review, or mentioning them (docs/mesh-shared-projects.md, "For you").
   */
  forYou(query: { limit?: unknown; cursor?: unknown } = {}): ForYouPage {
    return forYou(
      {
        db: this.db,
        items: this.workItems,
        projectName: (projectId) => this.projectStore.get(projectId)?.name ?? null,
        isShared: (projectId) => this.sharedProjects.isShared(projectId),
        person: () => this.mesh.status.identity?.person ?? null,
        names: () => mentionNames(this.mesh.status.identity?.personName),
        approvals: () => this.journal.awaitingApproval(),
        messages: () => [...this.meshCoordination.forYouMessages(), ...this.myDevices.notesForYou()],
      },
      query,
    );
  }

  /** `POST /for-you/snooze` */
  snoozeForYou(body: unknown): { snooze: ForYouSnooze; created: boolean } {
    return snoozeForYou({ db: this.db, person: () => this.mesh.status.identity?.person ?? null }, body);
  }

  /** `DELETE /for-you/snooze/:key` */
  unsnoozeForYou(key: string): void {
    unsnoozeForYou({ db: this.db, person: () => this.mesh.status.identity?.person ?? null }, key);
  }

  async workItemAccess(itemId: string, access: 'read' | 'write'): Promise<WorkItem> {
    const item = this.workItems.find(itemId);
    if (!item) throw new WorkItemError('work item not found', 404);
    await this.ownerAccess(item.projectId, access);
    return item;
  }

  /** The milestone, after the same check on its project. */
  async milestoneAccess(milestoneId: string, access: 'read' | 'write'): Promise<Milestone> {
    const milestone = this.workItems.milestone(milestoneId);
    await this.ownerAccess(milestone.projectId, access);
    return milestone;
  }

  private async ownerAccess(projectId: string, access: 'read' | 'write'): Promise<void> {
    if (this.projectStore.get(projectId)) await this.workItemProject(projectId, access);
    else if (access === 'write') throw new WorkItemError('its project is not imported: import the directory again to change it', 409);
  }

  /**
   * The All projects list: the items of every imported project whose Board module is on, as cards
   * (descriptions left out).
   */
  async allWorkItems(filter: Omit<WorkItemFilter, 'projectId'> = {}): Promise<WorkItem[]> {
    return this.workItems.cards(filter, await this.boardProjects());
  }

  /** The All projects list a page at a time. */
  async allWorkItemsPage(filter: Omit<WorkItemFilter, 'projectId'> = {}, query: WorkItemPageQuery = {}): Promise<WorkItemPage> {
    return this.workItems.page(filter, query, await this.boardProjects());
  }

  /**
   * The All projects board, counted over the projects shown only: the store's own counts would take
   * in the hidden ones, projects removed or with their board off.
   */
  async allWorkItemsBoard(filter: Omit<WorkItemFilter, 'projectId'> = {}, query: BoardQuery = {}): Promise<Board> {
    return this.workItems.board(null, filter, query, await this.boardProjects());
  }

  /**
   * The item a key names, with its page. An imported project's item wins over a removed project's
   * that had the same prefix; a removed project's item is still found when it is the only one, as
   * it is still readable by id.
   */
  async workItemByKey(key: string): Promise<WorkItemDetail> {
    const imported = new Set(this.projectStore.list().map((p) => p.id));
    const found = this.workItems.withKey(key);
    const item = found.find((i) => imported.has(i.projectId)) ?? found[0];
    if (!item) throw new WorkItemError('work item not found', 404);
    return this.workItemDetail(item.id);
  }

  private async boardProjects(): Promise<Set<string>> {
    const records = this.projectStore.list();
    const settings = await this.projectSettingsStore.readAll(records);
    return new Set([...settings].filter(([, s]) => s.modules.includes('board')).map(([id]) => id));
  }

  /**
   * What a link points at now, from what this process holds in memory: a chat it runs, a task of an
   * orchestration it knows. A chat that is not live here reads with no name and no state.
   */
  private workItemLinkState(link: WorkItemLink): WorkItemLinkState | null {
    const chat = link.chatId ? this.runtime.get(link.chatId) : null;
    const chatState = chat ? stateFromRun({ status: chat.status, pendingPrompts: chat.pendingPrompts }) : null;
    if (link.kind === 'orchestration' && link.orchestrationId) {
      const task = this.orchestrator.get(link.orchestrationId)?.tasks.find((t) => t.id === link.taskId);
      return { name: task?.name ?? null, taskStatus: task?.status ?? null, chatState };
    }
    return { name: chat ? chatLinkName(chat) : null, chatState };
  }

  /**
   * A chat link this process does not run (a terminal chat an item was created from, say) read from
   * the chat list, which is asynchronous and so cannot be what the store fills links with.
   */
  private async namedLinks(links: WorkItemLink[]): Promise<WorkItemLink[]> {
    return Promise.all(
      links.map(async (link) => {
        if (link.kind !== 'chat' || !link.chatId || link.name) return link;
        const chat = await this.chats.summaryOf(link.chatId).catch(() => null);
        return chat ? { ...link, name: chat.title, chatState: chat.state } : link;
      }),
    );
  }

  /**
   * The history with every chat named by its title. A chat link's entry is written with the name
   * this process knew, and a chat it does not run (a terminal chat an item was created from) had
   * none then, so it was written as `chat <id>`: its title is looked up now, when it is read.
   */
  private async namedHistory(entries: WorkItemHistoryEntry[]): Promise<WorkItemHistoryEntry[]> {
    const unnamed = (value: WorkItemHistoryValue): string | null => {
      if (!value || typeof value !== 'object' || Array.isArray(value) || !('label' in value) || 'key' in value) return null;
      return /^chat (\S+)$/.exec(value.label)?.[1] ?? null;
    };
    const ids = [...new Set(entries.filter((e) => e.change === 'link').flatMap((e) => [unnamed(e.from), unnamed(e.to)]).filter((id): id is string => !!id))];
    if (!ids.length) return entries;
    const titles = new Map<string, string>();
    await Promise.all(
      ids.map(async (id) => {
        const title = (await this.chats.summaryOf(id).catch(() => null))?.title?.trim();
        if (title) titles.set(id, title);
      }),
    );
    const named = (value: WorkItemHistoryValue): WorkItemHistoryValue => {
      const id = unnamed(value);
      const title = id ? titles.get(id) : undefined;
      return title && value && typeof value === 'object' && 'label' in value ? { ...value, label: title } : value;
    };
    return entries.map((e) => (e.change === 'link' ? { ...e, from: named(e.from), to: named(e.to) } : e));
  }

  /** `GET /work-items/:itemId/history`, with every chat named. */
  async workItemHistory(itemId: string): Promise<WorkItemHistoryEntry[]> {
    await this.workItemAccess(itemId, 'read');
    return this.namedHistory(this.workItems.history(itemId));
  }

  /** The item's page, with every link and every chat of its history named. */
  async workItemDetail(itemId: string): Promise<WorkItemDetail> {
    await this.workItemAccess(itemId, 'read');
    const detail = this.workItems.get(itemId);
    const path = this.projectStore.get(detail.projectId)?.path;
    const [links, history, pullRequestReadiness] = await Promise.all([
      this.namedLinks(detail.links),
      this.namedHistory(detail.history),
      path ? this.pullRequests.readiness(path).catch(() => null) : Promise.resolve(null),
    ]);
    return { ...detail, links, history, pullRequestReadiness };
  }

  /**
   * A project's board, with whether approving opens a pull request and how its checkout stands
   * against the default branch: both from git and gh, the second from local git only.
   */
  async workItemBoard(projectId: string, filter: Omit<WorkItemFilter, 'projectId'> = {}, query: BoardQuery = {}): Promise<Board> {
    await this.workItemProject(projectId, 'read');
    const board = this.workItems.board(projectId, filter, query);
    const path = this.projectStore.get(projectId)?.path;
    const readiness = path ? await this.pullRequests.readiness(path).catch(() => null) : null;
    const checkout = path && readiness?.status === 'ready' && readiness.defaultBranch ? this.pullRequests.checkout(path, readiness.defaultBranch) : null;
    return { ...board, pullRequestReadiness: readiness, checkout };
  }

  /** `GET /projects/:id/code-host`: whether the project can open change requests, and where `origin` points. Null for a project that is not imported. */
  async projectCodeHost(projectId: string): Promise<ProjectCodeHost | null> {
    const record = this.projectStore.get(projectId);
    return record ? this.pullRequests.codeHost(record.path) : null;
  }

  /** `POST /work-items/:itemId/pull-request`: the person's approval opens the item's pull request. */
  async approveWorkItem(itemId: string): Promise<ApproveResult> {
    await this.workItemAccess(itemId, 'write');
    return this.pullRequests.approve(itemId);
  }

  /** A webhook delivery named these change requests: each is read on the pacer's next pass. Nothing else changes. */
  nudgeChangeRequests(ids: readonly string[]): void {
    for (const id of ids) this.pullRequestWatcher.nudge(id);
  }

  /** `POST /work-items/:itemId/pull-request/refresh`: asks the host about the item's open PR now. */
  async refreshWorkItemPullRequest(itemId: string): Promise<WorkItem> {
    await this.workItemAccess(itemId, 'read');
    return this.pullRequests.refresh(itemId);
  }

  async workItemLinks(itemId: string): Promise<WorkItemLink[]> {
    await this.workItemAccess(itemId, 'read');
    return this.namedLinks(this.workItems.links(itemId));
  }

  /**
   * "Work on it": a chat in the project, in the item's own worktree (made the first time, found
   * again after), prompted with the item. The chat is linked in the tick it is spawned, before any
   * of its output can arrive, so the item follows it from its very first status.
   */
  async workOnItem(itemId: string, request?: WorkOnWorkItemRequest, as?: { agent: string }): Promise<WorkOnWorkItemResult> {
    const item = await this.workItemAccess(itemId, 'write');
    const record = this.requireProject(item.projectId);
    this.checkWorkable(item);
    const options = startOptions(request);
    if (!existsSync(record.path)) throw new WorkItemError(`the project's directory ${record.path} is missing`, 409);
    // A second chat of this person on an item their claim holds is not started, here or on another of their devices
    this.meshCoordination.assertCanStart(itemId);
    const place = itemWorktree(record.path, item);
    if (place && (place.worktree !== item.worktree || place.branch !== item.branch)) {
      this.workItems.setWorktree(itemId, { worktree: place.worktree, branch: place.branch });
    }
    const linked: { link?: WorkItemLink } = {};
    // `as`: the agent an intake starts the chat as (plan §3.1), checked against the folder's agents like any chat's
    const chat = await this.chats.create({ ...options, ...(as ? { agent: as.agent } : {}), prompt: workItemPrompt(item), cwd: place?.cwd ?? record.path }, (started) => {
      try {
        linked.link = this.workItems.link(itemId, { kind: 'chat', role: 'work', chatId: started.id });
      } catch (err) {
        // A chat nobody can find from its item would work unseen: it goes with the failed request
        this.runtime.stop(started.id);
        throw err;
      }
      this.workLinks.chatStarted(started.id);
      this.meshCoordination.chatStarted(started.id);
    });
    if (!linked.link) throw new ChatStartError('the chat started without being linked to its work item');
    return { item: this.workItems.find(itemId) ?? item, chat, link: linked.link };
  }

  /**
   * What "Work on it", a draft and a launch all refuse, the same way: an epic, which groups work
   * rather than being it; an item in done, which nothing an agent does may take out of it; and an
   * item a chat or a node is working on now, which a second one would pull two ways.
   */
  private checkWorkable(item: WorkItem, label = ''): void {
    if (item.type === 'epic') throw new WorkItemError(`${label}${item.key} is an epic, which groups work items: work on one of them instead`, 400);
    if (item.status === 'done') throw new WorkItemError(`${label}${item.key} is already done: move it back first to work on it again`, 409);
    const busy = this.workItems.links(item.id).find((l) => l.role === 'work' && (l.chatState === 'working' || l.chatState === 'waiting' || l.taskStatus === 'running'));
    if (busy) throw new WorkItemError(`${label}${item.key} is already being worked on${busy.name ? ` by ${busy.name}` : ''}`, 409);
  }

  /**
   * The graph a selection of one project's items becomes, for the person to review: nothing is
   * launched. The existing launch route takes it as it is and links each node to its item.
   */
  async orchestrateWorkItems(projectId: string, request?: OrchestrateWorkItemsRequest, language: ClaudioLanguage = 'en'): Promise<WorkItemOrchestrationDraft> {
    await this.workItemProject(projectId, 'write');
    const record = this.requireProject(projectId);
    const ids: unknown = request?.itemIds;
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string')) {
      throw new WorkItemError('itemIds must list the work items to orchestrate', 400);
    }
    if (new Set(ids).size !== ids.length) throw new WorkItemError('a work item is selected twice', 400);
    const items = (ids as string[]).map((id) => {
      const item = this.workItems.find(id);
      if (!item || item.projectId !== projectId) throw new WorkItemError(`${id} is not a work item of this project`, 400);
      this.checkWorkable(item);
      return item;
    });
    return orchestrationDraft(record, items, canBranch(record.path), language);
  }

  /**
   * Launches a graph. A node that names a work item must name one that may be changed, and only one
   * node per item: the item follows its node, and two nodes would pull it two ways.
   */
  async launchOrchestration(spec: OrchestrationSpec, origin: LaunchOrigin = {}): Promise<Orchestration> {
    await this.checkWorkItemNodes(spec?.tasks, spec?.cwd);
    return this.orchestrator.create(spec, origin);
  }

  /** A relaunch names its items as the first launch did, and is held to the same checks. */
  async relaunchOrchestration(id: string, changes: RelaunchOrchestrationRequest = {}, origin: LaunchOrigin = {}): Promise<Orchestration> {
    const spec = this.orchestrator.relaunchSpec(id, changes);
    await this.checkWorkItemNodes(spec.tasks, spec.cwd);
    return this.orchestrator.create(spec, { ...origin, relaunchedFrom: id });
  }

  private async checkWorkItemNodes(tasks: unknown, cwd: unknown): Promise<void> {
    const seen = new Set<string>();
    for (const task of Array.isArray(tasks) ? (tasks as Array<Partial<OrchestrationSpec['tasks'][number]> | null>) : []) {
      if (!task || typeof task !== 'object' || Array.isArray(task)) throw new WorkItemError('every task must be an object with an id and a prompt', 400);
      const itemId: unknown = task?.workItemId;
      if (itemId === undefined) continue;
      const label = `task '${String(task?.id)}'`;
      if (typeof itemId !== 'string' || !itemId) throw new WorkItemError(`${label}: workItemId must name a work item`, 400);
      if (seen.has(itemId)) throw new WorkItemError(`${label}: another node already works on that work item`, 400);
      seen.add(itemId);
      const item = this.workItems.find(itemId);
      if (!item) throw new WorkItemError(`${label}: work item ${itemId} not found`, 400);
      await this.ownerAccess(item.projectId, 'write');
      // A node moves its item as it works, so it must work in the item's project: a link made by
      // hand is held to the same
      const dir = typeof task.cwd === 'string' && task.cwd ? task.cwd : typeof cwd === 'string' && cwd ? cwd : this.config.workspaceDir;
      if (this.projectOf(resolve(dir)).project?.id !== item.projectId) {
        throw new WorkItemError(`${label}: ${item.key} is a work item of another project, and the graph does not run in its project`, 400);
      }
      // As "Work on it" is held to: a launch is the other way to put an agent on the item
      this.checkWorkable(item, `${label}: `);
      this.meshCoordination.assertCanStart(item.id);
    }
  }

  /**
   * A chat or a task linked to an item by hand. It must exist and belong to the item's project:
   * a link to nothing reads as work that is not there, and one to another project's chat would move
   * the item with work done elsewhere.
   */
  async linkWorkItem(itemId: string, request: CreateWorkItemLinkRequest): Promise<WorkItemLink> {
    const item = await this.workItemAccess(itemId, 'write');
    const input: Partial<Record<keyof CreateWorkItemLinkRequest, unknown>> = request && typeof request === 'object' && !Array.isArray(request) ? request : {};
    if (input.kind === 'chat' && typeof input.chatId === 'string' && input.chatId) {
      const chat = await this.chats.summaryOf(input.chatId);
      if (!chat) throw new WorkItemError(`chat ${input.chatId} not found`, 400);
      if (chat.project?.id !== item.projectId) throw new WorkItemError(`chat ${input.chatId} is not a chat of this item's project`, 400);
    }
    if (input.kind === 'orchestration' && typeof input.orchestrationId === 'string' && input.orchestrationId) {
      const orch = this.orchestrator.get(input.orchestrationId);
      if (!orch) throw new WorkItemError(`orchestration ${input.orchestrationId} not found`, 400);
      if (typeof input.taskId === 'string' && !orch.tasks.some((t) => t.id === input.taskId)) {
        throw new WorkItemError(`orchestration ${orch.name} has no task ${input.taskId}`, 400);
      }
      if (this.projectOf(orch.cwd).project?.id !== item.projectId) throw new WorkItemError(`orchestration ${orch.name} does not run in this item's project`, 400);
    }
    return this.workItems.link(itemId, request);
  }

  /** "Create a task from this message": an item in `backlog` of the chat's project, linked to the chat it came from. */
  async workItemFromMessage(chatId: string, request?: CreateWorkItemFromMessageRequest): Promise<WorkItem> {
    const text: unknown = request?.text;
    if (typeof text !== 'string' || !text.trim()) throw new WorkItemError('text is required: the message the task is made from', 400);
    const chat = await this.chats.summaryOf(chatId);
    if (!chat) throw new ChatNotFoundError();
    const projectId = chat.project?.id;
    if (!projectId) throw new WorkItemError('this chat is not in an imported project, so there is no board to add the task to', 409);
    await this.workItemProject(projectId, 'write');
    const cause: WorkItemCause = {
      kind: 'chat',
      chatId,
      orchestrationId: chat.orchestration?.id ?? null,
      taskId: chat.orchestration?.taskId ?? null,
      event: WORK_CAUSE.message,
    };
    const item = this.workItems.create(
      projectId,
      {
        title: typeof request?.title === 'string' && request.title.trim() ? request.title : titleFromMessage(text),
        description: text,
        status: 'backlog',
        ...(request?.type !== undefined ? { type: request.type } : {}),
        ...(request?.priority !== undefined ? { priority: request.priority } : {}),
      },
      { cause },
    );
    this.workItems.link(item.id, { kind: 'chat', role: 'origin', chatId }, { cause });
    return this.workItems.find(item.id) ?? item;
  }

  /**
   * Where an orchestration's time went, computed now from the graph and the executions of the chats
   * Claudio started for it. Null for an unknown id.
   */
  orchestrationTimings(id: string): OrchestrationTimings | null {
    const orch = this.orchestrator.get(id);
    if (!orch) return null;
    return orchestrationTimings(orch, this.runtime.list().filter((c) => c.orchestrationId === id), new Date(), this.reviewRounds(id));
  }

  // ---------- review gate ----------

  /** The rounds a graph's review ran, oldest first; none for a graph without a review */
  reviewRounds(id: string): ReviewRound[] {
    return this.reviewStore.rounds(id);
  }

  /**
   * The review gate of a graph: its summary, every round, and one page of the findings of a round (the
   * latest unless `round` names another). Null for an unknown id.
   */
  reviewDetail(id: string, query: { round?: number; blocking?: boolean; limit?: number; offset?: number } = {}): ReviewGateDetail | null {
    const orch = this.orchestrator.get(id);
    if (!orch) return null;
    const rounds = this.reviewStore.rounds(id);
    const chosen = query.round === undefined ? rounds.at(-1) : rounds.filter((r) => r.round === query.round).at(-1);
    const page = chosen
      ? this.reviewStore.findings(chosen.id, { limit: query.limit ?? 50, offset: query.offset ?? 0, ...(query.blocking !== undefined ? { blocking: query.blocking } : {}) })
      : { findings: [], total: 0 };
    return { state: orch.verification?.review ?? null, rounds, findings: page.findings, totalFindings: page.total };
  }

  acceptReview(id: string, reason: string, actor: string): Orchestration {
    return this.orchestrator.acceptReview(id, reason, actor);
  }

  retryReview(id: string): Orchestration {
    return this.orchestrator.retryReview(id);
  }

  /** The agents a chat of the project can start as; null when the project does not exist */
  async projectAgents(projectId: string): Promise<AvailableAgent[] | null> {
    const project = this.projectStore.get(projectId);
    return project ? this.agents.list(project.path) : null;
  }

  /** Which text each reviewer role runs with in a project: its own file or Claudio's built-in */
  async reviewRoles(projectId: string): Promise<ReviewRoleInfo[] | null> {
    const project = this.projectStore.get(projectId);
    if (!project) return null;
    return Promise.all(
      REVIEW_ROLES.map(async (role): Promise<ReviewRoleInfo> => {
        const r = await readRole(project.path, role);
        return { role, file: `.claude/agents/${roleFileName(role)}`, source: r.source, sha: r.sha, bytes: Buffer.byteLength(r.body), problem: r.problem };
      }),
    );
  }

  /**
   * Writes the built-in text of a role into the project's checkout, only where no file exists (`wx`),
   * as the team's agent files are written: a person's file is never overwritten. Null for an unknown project.
   */
  async writeReviewRole(projectId: string, role: ReviewRole): Promise<{ written: boolean; file: string } | null> {
    const project = this.projectStore.get(projectId);
    if (!project) return null;
    const file = `.claude/agents/${roleFileName(role)}`;
    const full = join(project.path, file);
    await mkdir(dirname(full), { recursive: true });
    try {
      await writeFile(full, `${DEFAULT_ROLE_BODIES[role]}\n`, { flag: 'wx' });
      return { written: true, file };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return { written: false, file };
      throw err;
    }
  }

  /** The items a chat worked on or created, for its header. Those of projects no longer imported are left out. */
  workItemsOfChat(chatId: string): WorkItem[] {
    const imported = new Set(this.projectStore.list().map((p) => p.id));
    const ids = [...new Set(this.workItems.linksOfChat(chatId).map((l) => l.itemId))];
    return this.workItems.cardsOf(ids).filter((item) => imported.has(item.projectId));
  }

  /** What the item's own branch changed, read as a chat's worktree is. */
  async workItemChanges(itemId: string, scope: ChangeScope = {}): Promise<WorkItemChanges> {
    const item = await this.workItemAccess(itemId, 'read');
    const path = this.projectStore.get(item.projectId)?.path ?? item.worktree ?? '';
    // The scope-drift point flags in the background; the page never waits for it
    if (!scope.commit && !scope.uncommitted) {
      void this.changes.scopeDrift(path, item, { id: item.id, projectId: item.projectId, title: item.title, criteria: item.acceptanceCriteria.map((c) => c.text) });
    }
    return { worktree: item.worktree, branch: item.branch, summary: await this.changes.itemChanges(path, item, scope) };
  }

  async workItemDiff(itemId: string, path: string, opts: DiffOptions = {}): Promise<FileDiff> {
    const item = await this.workItemAccess(itemId, 'read');
    return this.changes.itemDiff(this.projectStore.get(item.projectId)?.path ?? item.worktree ?? '', item, path, opts);
  }

  /**
   * A project and its chats, oldest first, for an export written one chat at a time. An unknown
   * project fails here, before anything is written, so it can still be answered with a 404.
   */
  async projectExport(id: string): Promise<ProjectExportSource> {
    const project = await this.projectView(id);
    const chats = (await this.chats.list({ project: id, origins: EXPORTED_ORIGINS })).sort(byStart);
    return { exportedAt: new Date().toISOString(), project, chats, load: (chatId) => this.chats.export(chatId) };
  }

  private async projectView(id: string): Promise<Project> {
    const project = (await this.projects()).find((p) => p.id === id);
    if (!project) throw new NotFoundError('project not found');
    return project;
  }

  /**
   * What the dashboard, the status bar and the tray show at a glance. The chats' part, the one that
   * reads the listing, is read once for every caller for {@link OVERVIEW_TTL_MS}, unless an event
   * says something it shows changed: the tray asks again on every run event, and several tabs ask
   * at once. The accounts and the limits are the stores' own, read as they are now.
   */
  async overview(): Promise<Overview> {
    const [system, { glance, running }] = await Promise.all([this.system(), this.overviewChats()]);
    const view = this.accountView();
    return {
      system,
      limits: this.limitReadings(view),
      accounts: view,
      counts: {
        projects: this.projectStore.list().length,
        chats: glance.total,
        chatsWorking: glance.working,
        chatsWaiting: glance.waiting,
        backgroundTasks: running.backgroundTasks,
        subagents: running.subagents,
        workflows: running.workflows,
        orchestrationsRunning: this.orchestrator.runningCount(),
      },
      recentChats: glance.recent,
    };
  }

  private overviewChats(): Promise<OverviewChats> {
    const memo = this.overviewMemo;
    if (memo && Date.now() - memo.at < OVERVIEW_TTL_MS) return memo.value;
    // The same list the chat pages show, so a count can never disagree with the page it links to;
    // what runs under the chats is counted from the runtime, which streams it, rather than read
    // from every chat's files
    const value = Promise.all([this.chats.glance({ origins: ['claudio', 'external', 'orchestration'] }, 10), this.chats.runningCounts()]).then(([glance, running]) => ({ glance, running }));
    const entry = { at: Date.now(), value };
    this.overviewMemo = entry;
    value.catch(() => {
      if (this.overviewMemo === entry) this.overviewMemo = null;
    });
    return value;
  }

  /**
   * The accounts as every screen reads them (D2 of docs/plans/regression-fixes-2026-10-29.md): the
   * account new work starts on, chosen by the same `choose` a chat's launch runs (pin-less, so it
   * honours `preferred`), the list, and whether every account that could take work is out.
   * `GET /auth.inUse`, `overview.accounts`, Claude's provider limit and the decision route read this
   * and nothing else, so the status bar, the chip and the cards cannot disagree.
   */
  accountView(now: number = Date.now()): AccountView {
    const accounts = this.accounts.list(now);
    const choice = this.accounts.pick({ current: null, now, accounts });
    const account = choice.account ? accounts.find((a) => a.id === choice.account) : undefined;
    const ready = accounts.filter((a) => a.enabled && a.signedIn);
    const out = ready.filter((a) => isOut(a.limits, now));
    const resets = out.flatMap((a) => (a.limits?.resetsAt ? [a.limits.resetsAt] : [])).sort((a, b) => Date.parse(a) - Date.parse(b));
    const inUse: AccountInUse | null = account
      ? {
          id: account.id,
          label: account.alias ?? account.email ?? account.id,
          kind: account.kind,
          signInState: account.signInState,
          checkedAt: account.checkedAt,
          limit: account.limits,
          plan: account.plan,
        }
      : null;
    return {
      inUse,
      inUseReason: inUse ? null : ready.length ? 'limit' : 'signed-out',
      accounts,
      atLimit: ready.length > 0 && out.length === ready.length,
      nextReset: resets[0] ?? null,
      settings: this.accounts.settings(),
    };
  }

  /** The account new work would start on; null when none can take work */
  private accountInUse(): AccountInUse | null {
    return this.accountView().inUse;
  }

  /**
   * Claude's limit is the account in use's. With every account out none is in use, and the reading
   * shown is the one of the account that is back first.
   */
  private claudeLimit(view: AccountView): ProviderLimit | null {
    const back = view.atLimit ? view.accounts.find((a) => a.limits?.resetsAt === view.nextReset && isOut(a.limits, Date.now())) : undefined;
    return providerLimitOf(CLAUDE_PROVIDER, view.inUse?.limit ?? back?.limits ?? null);
  }

  /** Where the provider detector reads Claude's limit, and hears that an account changed. */
  private claudeLimits(): ProviderLimitSource {
    return {
      get: (provider) => (provider === CLAUDE_PROVIDER ? this.claudeLimit(this.accountView()) : null),
      atLimit: (provider) => provider === CLAUDE_PROVIDER && this.accountView().atLimit,
      onChange: (listener) => {
        this.accountListeners.add(listener);
        return () => void this.accountListeners.delete(listener);
      },
    };
  }

  private readonly accountListeners = new Set<() => void>();
  private accountsChangedTimer: NodeJS.Timeout | null = null;

  /**
   * What the person's profile needs to run on this device (docs/mesh-profile.md): the default
   * account and its CLI, run as the plugin reconciler runs it; the canary of the CLI version in use,
   * which stops a kind of write when it fails; the rotation the sign-in reconciler learned; Claudio's
   * own documents through their stores; the vault's secrets that may travel; and the documents' files,
   * so an edit in Settings is sent like an edit in a terminal.
   */
  private meshProfileWiring(config: CoreConfig): ProfileWiring {
    // As `envFor` does for the default account: naming the stock `~/.claude` would move the CLI's state file
    const stock = !process.env.CLAUDE_CONFIG_DIR && resolve(config.configDir) === resolve(homedir(), '.claude');
    const signIns = this.accountSignIns;
    const presetsFile = join(config.dataDir, 'tool-presets.json');
    return {
      configDir: config.configDir,
      stateFile: stock ? join(homedir(), '.claude.json') : join(config.configDir, '.claude.json'),
      exec: cliExec({ claude: () => config.claudeBin, configDirEnv: stock ? null : config.configDir, onSpawn: (child) => this.children.add(child) }),
      canary: () => this.cliCanary.status().result,
      get rotation() {
        return signIns.rotation();
      },
      claudio: claudioDocuments({
        accounts: this.accounts,
        presets: this.toolPresets,
        presetsStored: () => existsSync(presetsFile),
        guards: this.guards,
        decisions: {
          get: () => this.decisionSettings.get(),
          stored: () => this.decisionSettings.stored(),
          save: (input) => this.decisions.saveSettings(input),
          resetKeys: (paths) => this.decisionSettings.resetKeys(paths),
        },
      }),
      secrets: profileSecrets(this.vault),
      alsoWatch: ['accounts.json', 'tool-presets.json', 'guards.json', 'decisions.json'].map((name) => join(config.dataDir, name)),
    };
  }

  /**
   * An account's reading or stored state changed (`AccountStore.onChange`). Before 2026-10-29 nothing
   * said so: the web refetched the accounts only on a rotation or a page action. One
   * `accounts.changed` per burst, and the detector looks at Claude's status again.
   */
  private accountsChangedSoon(): void {
    if (this.accountsChangedTimer || this.closed) return;
    this.accountsChangedTimer = setTimeout(() => {
      this.accountsChangedTimer = null;
      if (this.closed) return;
      this.events.emit({ type: 'accounts.changed', title: 'Accounts changed' });
      // A credits setting or cap changed under a turn that runs on credits: it stops at once if it may not go on (D4)
      this.runtime.recheckCredits();
      for (const listener of [...this.accountListeners]) {
        try {
          listener();
        } catch {
          // A listener's failure is its own: the event went out all the same
        }
      }
    }, ACCOUNTS_CHANGED_DEBOUNCE_MS);
    this.accountsChangedTimer.unref();
  }

  /** A signed-in account other than the CLI's own login, when there is one: Claude can run on it though the CLI itself is signed out. */
  private readyAccountLabel(): string | null {
    const found = this.accounts.list().find((a) => a.id !== DEFAULT_ID && a.enabled && a.signedIn);
    return found ? (found.alias ?? found.email ?? found.id) : null;
  }

  /**
   * Asks the CLI for the real usage of the accounts (`get_usage`, no turn): who they are for a login
   * account, then their windows, per-model limits and credits. One account at a time, each with its
   * own timeout, so one that hangs costs the others nothing. With `ids` only those are read (an
   * unknown id throws); otherwise every enabled one. A failure is reported per account and leaves
   * its last reading as it was.
   */
  async refreshAccountUsage(ids?: string[]): Promise<AccountsRefreshResult> {
    this.accounts.reload();
    const targets = ids ? ids.map((id) => this.accounts.get(id).id) : this.accounts.list().filter((a) => a.enabled).map((a) => a.id);
    const failed: { id: string; error: string }[] = [];
    for (const id of targets) {
      try {
        if (this.accounts.ref(id).kind === 'login') await this.accounts.refresh(id).catch(() => undefined);
        const reading = await this.accounts.fetchUsage(id);
        await this.runtime.noteAccountReading(id, reading);
        if (reading.cli?.available) await this.accounts.confirm(id);
      } catch (e) {
        failed.push({ id, error: errorMessage(e) });
      }
    }
    return { accounts: this.accounts.list(), failed };
  }

  /** The `get_usage` under way per account: waits that probe the same account at once share one */
  private readonly waitProbes = new Map<string, Promise<void>>();

  /**
   * The rotation's probe for a wait that knows no reset: `get_usage` for the accounts the chat could
   * go on with whose reading is older than `since`, one at a time, each bounded by its own timeout.
   * The reading is recorded as a Refresh records it, so the waits hear it as any reading.
   */
  private async probeForWait(chatId: string, since: number): Promise<void> {
    const run = this.runtime.get(chatId);
    if (!run) return;
    for (const id of probeTargets(run, this.accounts.list(), since)) await this.probeAccount(id);
  }

  /** One `get_usage` for the account, bounded by its own timeout, recorded as a Refresh records it; callers at once share it */
  private probeAccount(id: string): Promise<void> {
    let probe = this.waitProbes.get(id);
    if (!probe) {
      probe = this.accounts
        .fetchUsage(id, { timeoutMs: WAIT_PROBE_TIMEOUT_MS })
        .then((reading) => this.runtime.noteAccountReading(id, reading))
        .catch(() => undefined)
        .finally(() => this.waitProbes.delete(id));
      this.waitProbes.set(id, probe);
    }
    return probe;
  }

  private checkingInUse = false;
  /**
   * When each account was last checked, whatever the answer. `checkedAt` is set only by a `valid`
   * answer, so an API key, a variable or a credential `get_usage` cannot confirm would otherwise be
   * checked on every provider refresh. In memory: a restart may check once more, which is free.
   */
  private readonly inUseCheckedAt = new Map<string, number>();

  /**
   * The free check (`get_usage`) of the account in use, when it was never checked or not in the last
   * 30 minutes. It confirms a working credential; it cannot refuse one (see `checkCredential`).
   */
  private checkAccountInUse(): void {
    const inUse = this.accountInUse();
    if (!inUse || this.checkingInUse) return;
    if (inUse.checkedAt !== null && Date.now() - Date.parse(inUse.checkedAt) < ACCOUNT_CHECK_MS) return;
    const attempted = this.inUseCheckedAt.get(inUse.id);
    if (attempted !== undefined && Date.now() - attempted < ACCOUNT_CHECK_MS) return;
    this.inUseCheckedAt.set(inUse.id, Date.now());
    this.checkingInUse = true;
    void this.accounts
      .check(inUse.id)
      .catch(() => undefined)
      .finally(() => {
        this.checkingInUse = false;
      });
  }

  /**
   * Idle accounts have no stream: the CLI's own usage cache in each account dir is their last-known
   * reading, taken now and every few minutes. Best-effort, and a fresher stream reading always wins.
   */
  private watchAccounts(): void {
    const refresh = (): void => {
      for (const account of this.accounts.list()) {
        const reading = readCache(this.accounts.ref(account.id).dir);
        if (reading) void this.runtime.noteAccountReading(account.id, reading).catch(() => undefined);
      }
    };
    // An account whose sign-in was never read is skipped by `choose`: ask the CLI who it is
    const identify = (): void => {
      for (const account of this.accounts.list()) {
        if (account.kind === 'login' && !account.signedIn) void this.accounts.refresh(account.id).catch(() => undefined);
      }
    };
    // The CLI's `initialize` list is the only model list (no turn, no tokens). The first pass reads it
    // at boot, in the background, after asking the CLI its version, so a list read under an older CLI
    // is read again; the later ones read it for an account signed in since, or one whose read failed
    const pass = (checkVersion = false): void => {
      try {
        refresh();
        identify();
      } catch {
        // No cache is no reading, and an account that cannot be read stays as it was
      }
      void this.accounts.warmModels({ checkVersion }).catch(() => undefined);
    };
    pass(true);
    this.accountsTimer = setInterval(() => pass(), ACCOUNTS_CACHE_MS);
    this.accountsTimer.unref();
  }

  /** One reading per provider that has one, for the overview and the status bar. */
  private limitReadings(view: AccountView = this.accountView()): ProviderLimit[] {
    const claude = this.claudeLimit(view);
    return claude ? [claude] : [];
  }

  /**
   * Stops everything this core runs. What has to happen at once (every timer, every chat told to
   * stop) happens before it returns; the promise resolves once what was asked to end has ended and
   * the database is closed, which is what a process about to exit waits for. The evals, the
   * terminals and the chats' processes each write rows on their way out, so the
   * database closes after them, bounded by `SHUTDOWN_GRACE_MS`; a probe or host call left running
   * writes its config home after the server is gone (see `ChildProcesses`). A second call (a signal
   * during an in-app restart, a test that restarts a core) gets the first one's promise.
   */
  shutdown(): Promise<void> {
    this.shuttingDown ??= this.shutdownOnce();
    return this.shuttingDown;
  }

  private shuttingDown: Promise<void> | null = null;

  private async shutdownOnce(): Promise<void> {
    this.closed = true;
    this.memoryIndex.close();
    // Before anything else ends: what is still in flight (a health check, a holders poll, a chat's
    // exit) must not start a CLI of its own on the way out
    this.chats.close();
    this.accountPlugins.close();
    this.accountSignIns.close();
    this.forgetSecrets();
    this.releaseVault();
    this.pullRequestWatcher.stop();
    this.copies.stop();
    // First, while the database is still open for the row that says its host left; taking its
    // Serve rule away goes on, bounded, and the returned promise waits for it
    const tunnel = this.tunnel.shutdown();
    // Its names leave the allowlist and every connection on it ends before anything else closes
    const lan = this.lan.shutdown();
    this.logins.close();
    this.lessons.stop();
    this.cliVersion.stop();
    this.release.stop();
    this.serverUpdates.close();
    this.desktopUpdates.close();
    this.healthMonitor.stop();
    this.providers.close();
    this.hosts.close();
    this.lessonQueue.stop();
    this.decisionResolvers.stop();
    this.decisions.stop();
    // A demotion under way writes `decisions.json` and reads the database: it ends before the database closes
    const decisionReviews = this.decisions.settled();
    const evals = this.evals.close();
    this.orchestrator.close();
    this.spend.close();
    this.schedules.close();
    this.sessionsWatcher.close();
    this.changeWatcher.close();
    // Before the prompts are denied: a parked process keeps running for the next server, which asks
    // them again, so nothing of the shutdown may answer it or stop it (layer 2, t4)
    this.runtime.detachParked();
    this.permissions.close();
    this.push.close();
    if (this.accountsTimer) clearInterval(this.accountsTimer);
    if (this.accountsChangedTimer) clearTimeout(this.accountsChangedTimer);
    this.stopGuardSweep?.();
    this.sampler?.stop();
    const rotation = this.rotation.close();
    this.retention?.stop();
    const terminals = this.terminals.shutdown();
    // Closes the daemon's stdin and waits for it to exit; it removes its own socket
    // What the shared projects were sending reaches the daemon before it stops
    // The claims are released first, while the daemon still runs
    // The topic claims between the person's devices go too, said while the daemon still runs
    this.myDevices.stop();
    const mesh = this.meshCoordination
      .stop()
      .then(() => this.intake.stop())
      .then(() => this.sharedMemory.stop())
      .then(() => this.meshTrackerSync?.stop())
      .then(() => this.sharedProjects.stop())
      .then(() => this.mesh.stop());
    this.workspaces.close();
    const chats = this.runtime.stopAll();
    // Each writes its last rows on its way out (the shells that ended, the evals cut short, a chat's
    // final execution), so the database waits for them; one that hangs does not hold the exit for ever
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([evals, rotation, terminals, chats, tunnel, lan, decisionReviews, mesh]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SHUTDOWN_GRACE_MS);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);
    // After the chats ended: a chat's exit lists the accounts, and a listing records new links with a
    // save nobody awaits. One still under way when the promise resolved left a temp file in the data
    // dir of a server that had stopped (a test removing that dir failed with ENOTEMPTY)
    await Promise.race([
      this.accounts.settled(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SHUTDOWN_GRACE_MS);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);
    this.repos.flush();
    this.sessions.flush();
    // Last of all: what failed on the way out is reported too, and it is queued in the database
    await this.telemetryReports.stop();
    this.db.close();
    await this.children.close();
  }
}
