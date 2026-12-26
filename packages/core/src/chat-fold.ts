import { entryText, isModelName, type PolicyPart, type RunOutcome, type ToolPolicy } from '@claudio/shared';
import { isClaudioMcpWriteTool } from '@claudio/mcp';
import { ChatActivityTracker } from './chat-activity.ts';
import { LEGACY_PROVIDER } from './chat-records.ts';
import { commandKind } from './commands.ts';
import { commandClock, type ToolCall } from './health.ts';
import { judge, type NeutralRequest } from './policy-judge.ts';
import { worktreesChanged } from './git.ts';
import { grownSince, turnModelCosts, turnTokens } from './usage.ts';
import { foregroundCall, now, runsInBackground, type ChatHost, type ContextSignal, type LiveChat } from './live-chat.ts';
import type { DriverEvent, SessionInit } from './providers/driver.ts';

/** The next `seq` of a chat's stored entries; read once from the table, so a resumed chat carries on after what an earlier process wrote */
const entrySeq = new WeakMap<LiveChat, number>();

/** The lead's `EnterWorktree`/`ExitWorktree` calls still waiting for their result, by tool use id */
const worktreeCalls = new WeakMap<LiveChat, Map<string, 'enter' | 'exit'>>();
/** The `PushNotification` calls already passed on, so a line read twice does not notify twice */
const notified = new WeakMap<LiveChat, Set<string>>();

/** What a chat's `PushNotification` call asks to tell the person (Agent SDK `PushNotificationInput`) */
export interface AgentNotification {
  toolUseId: string;
  message: string;
}

/**
 * Records what a non-Claude chat streamed as rows, the transcript of a provider that keeps none
 * Claudio can read. Claude's own JSONL is its transcript, so it is not copied.
 */
export function recordEntry(host: ChatHost, chat: LiveChat, entry: Extract<DriverEvent, { kind: 'message' }>['entry']): void {
  if (chat.driver.manifest.id === LEGACY_PROVIDER) return;
  try {
    const seq = entrySeq.get(chat) ?? (host.db.chatEntries(chat.id).at(-1)?.seq ?? -1) + 1;
    host.db.appendChatEntries(chat.id, [{ seq, at: entry.timestamp || now(), entry }]);
    entrySeq.set(chat, seq + 1);
  } catch {
    // the transcript only loses this entry; the chat goes on
  }
}

/**
 * When a command's own clock started (`commandClock`): a call of a parallel batch that waited for a
 * sibling is timed from the sibling's end, not from the message it arrived in, or its wait would count
 * as the command's running time and inflate what "usual" means. Null where the clock cannot say, which
 * leaves the message's time. The calls are read from the live execution's events as the health read does.
 */
function ownClock(chat: LiveChat, toolUseId: string): string | null {
  const since = chat.execution?.startedAt;
  if (!since) return null;
  const calls = new Map<string, ToolCall>();
  for (const event of chat.events) {
    if (event.ts < since || !event.entry) continue;
    const parent = event.entry.parentToolUseId ?? null;
    for (const block of event.entry.blocks) {
      if (block.type === 'tool_use') {
        const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {};
        calls.set(block.id, { id: block.id, name: block.name, input, at: event.ts, endedAt: null, isError: false, result: '', ...(parent ? { parentToolUseId: parent } : {}) });
      } else if (block.type === 'tool_result') {
        const call = calls.get(block.toolUseId);
        if (call) Object.assign(call, { endedAt: event.ts, isError: block.isError });
      }
    }
  }
  const call = calls.get(toolUseId);
  return call ? commandClock({ calls: [...calls.values()] }, call) : null;
}

/** Read when used, so a test can shorten them */
export const idleTimeoutMs = (): number => Number(process.env.CLAUDIO_IDLE_TIMEOUT_MS ?? 10 * 60_000);
const viewedIdleMaxMs = (): number => Number(process.env.CLAUDIO_VIEWED_IDLE_MAX_MS ?? 60 * 60_000);
/**
 * How long after a result the CLI is given to start on the messages it holds: it starts the next turn
 * at once and reads them back as it does. Read when used, so a test can shorten it.
 */
const readBackMs = (): number => Number(process.env.CLAUDIO_READ_BACK_MS ?? 5000);
/** Why a message the agent went on without is lost */
export const NOT_READ = 'the agent went on without reading it';

/**
 * Folds what a driver reports into the chat it belongs to: the settings, the ticker, the history of
 * commands, the executions and the feed. Whatever the agent's protocol looked like, this is all
 * `ChatManager` knows of it.
 */
/**
 * What the agent sends only while a turn runs: the first of these, after a process was started to
 * continue a cut turn, says it did. The start's own lines (`init`), notices and stderr say nothing.
 */
const TURN_SIGNS: ReadonlySet<DriverEvent['kind']> = new Set([
  'message', 'delta', 'block-started', 'block-stopped', 'structured-delta', 'stop-reason', 'command-started', 'command-ended',
  'heartbeat', 'task', 'permission-request', 'delivered', 'compacting', 'compacted', 'rate-limit', 'failed', 'result',
]);

export function foldEvent(host: ChatHost, chat: LiveChat, event: DriverEvent): void {
  if (chat.continueTimer && TURN_SIGNS.has(event.kind)) {
    clearTimeout(chat.continueTimer);
    chat.continueTimer = null;
  }
  switch (event.kind) {
    case 'init': {
      // The session exists now: a respawn resumes it, and a fork is no longer waiting to be made
      chat.created = true;
      chat.forkFrom = null;
      if (chat.driver.sessionIds === 'assigned') {
        // The agent names the session. The first id is recorded; another one later would point the
        // chat at a different conversation without anyone noticing, so it fails the execution
        const native = event.nativeSessionId ?? event.sessionId;
        if (native && chat.nativeId && native !== chat.nativeId) {
          host.failProtocol(chat, `The agent reported session ${native} for a chat bound to ${chat.nativeId}; refusing to rebind it.`);
          return;
        }
        if (native && !chat.nativeId) {
          chat.nativeId = native;
          host.persist(chat);
        }
      } else if (event.sessionId && event.sessionId !== chat.id) {
        // The id was Claudio's to choose, and the agent takes it; if it ever answered otherwise, the
        // chat would be one row on disk and another here, so say so where the person can see it
        chat.push({ kind: 'notice', text: `The CLI reported session ${event.sessionId} for the chat ${chat.id}; its transcript is not where this chat expects it.` });
      }
      chat.setSettings({
        ...(event.permissionMode ? { permissionMode: event.permissionMode } : {}),
        ...(event.model ? { model: event.model } : {}),
      });
      chat.capabilities = event.capabilities;
      const init: SessionInit = {
        version: event.environment.cliVersion ?? null,
        tools: event.environment.tools ?? [],
        mcpServers: (event.environment.mcpServers ?? []).map((s) => ({ name: s.name, status: s.status })),
        structuredOutput: chat.opts.jsonSchema !== undefined,
        toolsNarrowed: Boolean(chat.opts.confine || chat.opts.apiAsked?.builtinTools || chat.opts.disallowedTools?.length || chat.opts.agent),
      };
      // Known from the version the process runs, so a first turn that ends before anything is read
      // back (a local command) does not stop every later message from being followed
      if (chat.reportsDelivery === null) chat.reportsDelivery = chat.driver.readsBack?.(init) ?? null;
      if (event.cwd) {
        // Started with `--worktree`, the CLI has just made (or adopted) the worktree it reports
        if (chat.opts.worktree && chat.workingDir !== event.cwd) worktreesChanged();
        chat.workingDir = event.cwd;
        chat.activity.setCwd(event.cwd);
      }
      host.environments.observe({ cwd: chat.cwd, observedAt: now(), chatId: chat.id, ...event.environment });
      chat.push(event.run);
      // What the first event confirms about the installed agent: Core hands it to the detector
      host.emit('chat-init', chat.provider, init);
      return;
    }

    case 'mode-changed':
      chat.setSettings({ permissionMode: event.mode });
      chat.updatedAt = now();
      return;

    // The CLI summarises the conversation: the ticker says so, and ContextControl keeps the row and its lease. The
    // status repeats on a timer, so it is not pushed as an event: only the activity and the signal change
    case 'compacting':
      chat.activity.compacting(event.active, now());
      chat.activityAt = now();
      host.noteActivity(chat);
      host.emit('chat-context', chat.id, { kind: 'driver', event } satisfies ContextSignal);
      return;

    case 'compacted':
      chat.activity.compacting(false, now());
      host.noteActivity(chat);
      // The divider shows at once, and the meter reads the boundary's figures until the next response
      chat.push(event.run);
      host.emit('chat-context', chat.id, { kind: 'driver', event } satisfies ContextSignal);
      return;

    case 'compact-failed':
      chat.activity.compacting(false, now());
      host.noteActivity(chat);
      // An interrupted compaction fails by the CLI's own count (recorded, F14), but it is the person's doing
      host.emit('chat-context', chat.id, { kind: 'driver', event, interrupted: chat.interruptRequested, stopped: chat.stopRequested } satisfies ContextSignal);
      return;

    case 'block-started':
      // The ticker reacts to the block, not to the message that closes it: a tool call is named
      // here, seconds before its arguments have finished streaming
      chat.activity.blockStarted(event.block, now());
      chat.partial = event.streams === 'other' ? null : { block: event.streams, text: '' };
      chat.partialSent = null;
      chat.structured = event.structured ? '' : null;
      return;

    case 'structured-delta':
      chat.structured = (chat.structured ?? '') + event.json;
      host.emit('chat-structured', chat.id, chat.structured);
      return;

    case 'delta':
      if (!chat.partial) return;
      chat.partial.text += event.text;
      chat.emitPartial();
      return;

    case 'block-stopped':
      chat.activity.blockStopped();
      chat.partial = null;
      chat.partialSent = null;
      chat.structured = null;
      return;

    case 'stop-reason':
      chat.stopReason = event.reason;
      // The end of one API message, which the turn outlives when it called tools: the OpenAI surface
      // hands a client its calls here, while the CLI waits on them
      host.emit('chat-stop-reason', chat.id, event.reason);
      return;

    // Kept for the health of the chat and not pushed as an event: it says a command is alive and
    // how long it has run, which no transcript view needs and which would fill the buffer
    case 'heartbeat':
      if (event.toolUseId && event.elapsedSeconds !== null) chat.heartbeats.set(event.toolUseId, { elapsedSeconds: event.elapsedSeconds, at: now() });
      chat.activityAt = now();
      return;

    // Notes how long each shell command took, by kind, once its result arrives: the history that
    // "far longer than usual" is measured against. A command a person cancelled is recorded as such,
    // and one that failed is too: neither says how long the command takes when it works.
    case 'command-started': {
      const kind = commandKind(event.command);
      if (kind) chat.openCommands.set(event.toolUseId, { command: event.command, kind, startedAt: now() });
      return;
    }
    case 'command-ended': {
      chat.heartbeats.delete(event.toolUseId);
      const open = chat.openCommands.get(event.toolUseId);
      if (!open) return;
      chat.openCommands.delete(event.toolUseId);
      const outcome = chat.cancelled.delete(event.toolUseId) ? 'cancelled' : event.isError ? 'error' : 'ok';
      try {
        host.db.recordCommand({ kind: open.kind, chatId: chat.id, toolUseId: event.toolUseId, startedAt: open.startedAt, durationMs: Date.now() - Date.parse(ownClock(chat, event.toolUseId) ?? open.startedAt), outcome });
      } catch {
        // the history only loses one run of a command
      }
      return;
    }

    case 'message': {
      const { entry } = event;
      trackActivity(chat, entry);
      recordEntry(host, chat, entry);
      // The lead's scheduling calls and their results: what it left to fire later in this process
      if (chat.scheduled.observe(entry)) host.scheduleChanged(chat);
      // The lead's own calls and their results: a subagent's worktree is its own
      if (!entry.isSidechain) followWorktree(host, chat, entry);
      passOnNotifications(host, chat, entry);
      // The agent can start a turn on its own (e.g. after a background task notification)
      if (entry.role === 'assistant' && chat.status === 'idle') {
        if (chat.idleTimer) clearTimeout(chat.idleTimer);
        chat.idleSince = null;
        chat.setStatus('busy');
      }
      if (event.mainAgent) {
        // The lead is on a turn, whether a message started it or a task notification did; one it
        // opened on its own is written down as one a message opens is
        const opened = !chat.turnOpen;
        chat.turnOpen = true;
        if (opened) {
          // Nothing of ours is in it: what a limit would make go on is the session, not our last message
          if (chat.turnOver) {
            chat.unwrittenTurn = true;
            chat.turnMessages = [];
          }
          host.persist(chat);
          // The CLI goes on with the account it was launched on, whose plan may be spent by now
          host.turnOpenedByAgent(chat);
          // No message of anyone's opened it: a job or a wakeup the agent scheduled that is due now is
          // why, which the stream does not say in any documented field (a Monitor event's line is in
          // the transcript, docs/scheduled-turns.md)
          const fire = chat.scheduled.take();
          // Dated just before the answer it started, so its row sits above it on the page and on a reload
          const opening = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN;
          if (fire) host.scheduleEvent(chat, 'fired', fire, Number.isFinite(opening) ? new Date(opening - 1).toISOString() : undefined);
        }
        if (event.stopReason !== undefined) chat.stopReason = event.stopReason;
        const text = entryText(entry);
        if (text) chat.lastText = text.slice(0, 2000);
        // A slash command's reply comes from `<synthetic>`, which a resume would pass back as `--model`
        if (isModelName(entry.model)) chat.setSettings({ model: entry.model });
      }
      chat.push(event.run);
      if (entry.compaction?.part === 'summary') host.emit('chat-context', chat.id, { kind: 'summary', entry } satisfies ContextSignal);
      return;
    }

    case 'task':
      // The driver has already folded it into the branches: a notification may have ended an agent
      dropEndedBranches(chat);
      chat.push(event.run);
      if (!runsInBackground(chat.branches)) {
        // What waited for the background work to end can go ahead now: a person's account switch, and
        // the end of a one-turn chat's input, which the work held open past its result
        if (chat.opts.keepAlive === false) endOneTurn(chat);
        host.emit('chat-background-settled', chat.id);
      }
      return;

    case 'failed':
      host.failProtocol(chat, event.reason);
      return;

    case 'rate-limit':
      // A rejection whose overage fields say credits took over is no limit of the turn's: whether
      // credits may pay is the credits check's (`observeLimit`), and a refusal still ends in a 429
      if (event.info.status === 'rejected' && !creditsTookOver(event.info)) chat.rateLimited = true;
      host.observeLimit(chat, event);
      return;

    case 'permission-request':
      askPermission(host, chat, event.question);
      return;

    // The agent withdrew the question: the broker settles it, and the answer that was waiting is dropped
    case 'permission-withdrawn':
      if (chat.permissionHost) chat.permissionHost.withdrawn(event.id);
      else host.permissions?.withdraw(event.id);
      return;

    case 'result':
      foldResult(host, chat, event);
      return;

    case 'delivered':
      foldDelivered(host, chat, event.ids);
      return;

    case 'guard-armed':
      host.guardArmed(chat);
      return;

    case 'guard':
      chat.push(event.run);
      host.emit('chat-guard', chat.id, event.guard);
      return;

    case 'guard-missing':
      // A chat already stopped for it says so once, and a stop's synthetic results carry no marker
      // either. An interrupt's are excused by the driver, call by call, so a mark the interrupt left
      // behind can never hide a real one (report §1.7)
      if (chat.guardState === 'missing' || chat.stopRequested) return;
      chat.push(event.run);
      host.emit('chat-guard', chat.id, event.guard);
      host.guardMissing(chat);
      return;

    case 'stderr':
      chat.push({ kind: 'stderr', text: event.text });
      return;

    case 'unreadable':
      chat.push({ kind: 'other', text: event.text });
      return;

    case 'notice':
      chat.push({ kind: 'notice', text: event.text });
      return;

    case 'model-fallback': {
      const { originalModel, fallbackModel, scope } = event.fallback;
      const models = originalModel && fallbackModel ? `from ${originalModel} to ${fallbackModel}` : fallbackModel ? `to ${fallbackModel}` : 'to another model';
      chat.push({
        kind: 'notice',
        text: `The API's safeguards stopped a response, and the CLI retried it ${models}${scope === 'session' ? ' for the rest of the session' : ''}.`,
        data: { reason: 'model-fallback', fallback: { ...event.fallback } },
      });
      host.emit('chat-model-fallback', chat.id, event.fallback);
      return;
    }
  }
}

/**
 * The agent took these messages: each leaves the pending list and the page hears it was delivered,
 * one event per id, so a prompt the agent made of several messages resolves every one of them.
 */
function foldDelivered(host: ChatHost, chat: LiveChat, ids: string[]): void {
  chat.reportsDelivery = true;
  let taken = false;
  for (const id of ids) {
    const ours = chat.turnMessages.find((m) => m.id === id);
    if (ours) ours.read = true;
    const message = chat.pending.get(id);
    if (message?.state !== 'written') {
      // One given up on as not read, which the agent took after all
      if (chat.unlose(id)) taken = true;
      continue;
    }
    taken = true;
    chat.pending.delete(id);
    chat.push({ kind: 'delivery', delivery: { id, state: 'delivered', source: message.source, at: now() } });
  }
  if (taken) {
    // A message of ours is in a turn of the lead's, the running one or one it starts on it now; and
    // what else waits is looked at again at that turn's result
    chat.turnOpen = true;
    if (chat.settleTimer) clearTimeout(chat.settleTimer);
    chat.settleTimer = null;
  }
  // The agent is on it: within the turn that runs, or as a turn of its own after the last result,
  // which can stream nothing whole for a long while
  if (chat.status === 'idle') {
    if (chat.idleTimer) clearTimeout(chat.idleTimer);
    chat.idleSince = null;
    chat.setStatus('busy');
  }
  host.persist(chat);
}

/**
 * Whether a rejected event's `overageStatus` says usage credits cover what the plan refused. A
 * rejection while `isUsingOverage` is the overage itself refused: a limit.
 */
function creditsTookOver(info: { isUsingOverage?: boolean; overageStatus?: string }): boolean {
  return info.isUsingOverage !== true && (info.overageStatus === 'allowed' || info.overageStatus === 'allowed_warning');
}

function foldResult(host: ChatHost, chat: LiveChat, event: Extract<DriverEvent, { kind: 'result' }>): void {
  // What this turn alone used and cost. The agent reports both figures cumulative over the session,
  // across its processes (a resume restores them, a fork starts from its parent's), so each is the
  // growth since the session's previous report, which the chat keeps across spawns and restarts. A
  // total that came back lower started again and counts whole. The baselines move here, whether or
  // not an execution is open: one that moved only with an execution would bill the next turn for
  // this one, and the tokens beside it would then disagree with its cost
  const reportedCost = event.costUsd !== undefined && Number.isFinite(event.costUsd) ? event.costUsd : null;
  const turnCost = reportedCost !== null ? grownSince(chat.lastReportedCostUsd, reportedCost) : null;
  const modelCosts = turnModelCosts(chat.lastReportedModelUsage, event.modelUsage);
  chat.lastTurn = { tokens: turnTokens(chat.lastReportedModelUsage, event.modelUsage), costUsd: turnCost };
  if (event.modelUsage.length > 0) chat.lastReportedModelUsage = event.modelUsage;
  if (reportedCost !== null) chat.lastReportedCostUsd = reportedCost;
  chat.results++;
  const execution = chat.execution;
  if (execution) {
    execution.turns += event.turns;
    // An execution's cost is what its own turns cost, so a chat's executions add up to the session
    if (turnCost !== null) {
      execution.costUsd = (execution.costUsd ?? 0) + turnCost;
      if (turnCost > 0) host.recordSpend(chat, execution, turnCost);
    } else if (event.costUsd === undefined) host.recordSpend(chat, execution, null);
    host.learnModelCosts(execution, modelCosts);
  }
  host.learnWindows(event.modelUsage);
  // A rejected rate_limit_event this process heard since its last turn that went through (`rateLimited`),
  // then a "success" that carries nothing: no text and no structured output
  const diedAtLimit =
    !event.isError && !event.authFailed && !event.rateLimited && chat.rateLimited && !chat.authFailed && !event.text.trim() && event.structuredOutput === undefined;
  if (event.authFailed) {
    // Handled as a limit is (the account cannot take the turn, the rotation has it), but the account
    // is out until it signs in again rather than until a reset
    chat.rateLimited = true;
    chat.authFailed = true;
    host.observeSignIn(chat, true);
  } else if (event.rateLimited) {
    chat.rateLimited = true;
    host.observeLimit(chat, event);
  } else if (diedAtLimit) {
    // Refused at the limit (the rejected event) and over with nothing in it: the turn died there, which
    // the limit's path moves or waits for. Read as a success, an orchestration task whose account ran
    // out was marked completed with no result and no commit (December 2026)
  } else if (!event.isError) {
    host.observeSignIn(chat, false);
    // A turn went through: the accounts an earlier one died on may have reset since
    chat.limitedAccounts.clear();
    // and a rejected event the CLI went on past was no limit. Before 2026-11-16 the mark stayed for the
    // process's life, and its end for an update wrote `cause: 'rate-limit'`, which the next start read
    // as a chat stopped at its limit with the plan at 83 % (docs/reports/credits-never-leak-2026-11-16.md).
    // A stop Claudio asked for (a credits stop, a workflow's limit) keeps it: the result raced the stop
    if (!chat.stopRequested && !chat.creditsStop && !chat.limitRequested) chat.rateLimited = false;
  }
  const isError = event.isError || diedAtLimit;
  const purpose = chat.purpose;
  const interrupted = chat.interruptRequested;
  const cause = !isError ? undefined : chat.interruptRequested || chat.stopRequested ? 'stopped' : event.budget ? 'budget' : chat.rateLimited ? 'rate-limit' : undefined;
  const stopReason = event.stopReason ?? chat.stopReason;
  // The next turn's reason is its own
  chat.stopReason = null;
  const byAgent = chat.turnMessages[0]?.source === 'agent';
  chat.lastResult = {
    isError,
    result: event.text,
    structuredOutput: event.structuredOutput,
    costUsd: chat.costUsd,
    ...(cause ? { cause } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(purpose ? { purpose } : {}),
    ...(byAgent ? { startedBy: 'agent' as const } : {}),
  };
  // An interrupted turn ends as an error by the agent's own count, but nothing went wrong
  if (isError && !chat.interruptRequested) chat.error = diedAtLimit ? 'the turn ended with nothing after its account refused it at the usage limit' : event.failure;
  chat.interruptRequested = false;
  chat.turnOpen = false;
  // Its spend is recorded above: the next turn is paid by whatever it runs on
  chat.paidTurn = false;
  chat.foreground.clear();
  chat.activity.turnEnded();
  // A foreground agent the turn ended on without its answer (an interrupt) is not running any more,
  // as a call left open is not (`trace`); a background one outlives the turn
  chat.branches.endForeground(now());
  chat.branchActivity.clear();
  host.persist(chat);
  chat.push({ ...event.run, outcome: { ...(event.run.outcome as RunOutcome), ...(diedAtLimit ? { isError: true } : {}), ...(cause ? { cause } : {}), ...(stopReason ? { stopReason } : {}) } });
  // Every result, where waitForResult only hands out the first: a chat continued by hand keeps
  // producing them, and whoever the chat works for has to hear about each
  host.emit('chat-result', chat.id, chat.lastResult);
  if (purpose) host.emit('chat-context', chat.id, { kind: 'result', result: chat.lastResult, interrupted } satisfies ContextSignal);
  if (chat.reportsDelivery === null) {
    // The turn ended and the agent never said it took the message that started it: it does not say,
    // and what was written to it is not followed any further
    chat.reportsDelivery = false;
    for (const message of chat.written()) chat.pending.delete(message.id);
  }
  // The turn that ended ran on the message that opened it, whether or not the agent read it back: a
  // local command's turn reads nothing back. Only one written into a running turn can be dropped unseen
  for (const message of chat.written()) {
    if (!message.opens) continue;
    chat.pending.delete(message.id);
    chat.push({ kind: 'delivery', delivery: { id: message.id, state: 'delivered', source: message.source, at: now() } });
  }
  chat.turnOver = true;
  if (event.modelRejected) {
    // No turn of this process can run on a model the agent refuses: left to go idle, the chat would
    // look healthy until the next message failed the same way. The execution fails with why
    host.failProtocol(chat, `model-rejected: the agent refused the model ${chat.opts.model ?? chat.model ?? 'it was started with'}: ${event.failure}`);
    return;
  }
  if (chat.opts.keepAlive === false) {
    endOneTurn(chat);
  } else if (chat.written().length > 0) {
    // The agent has messages of ours still to read and goes on with them as its next turn, reading
    // each back as it starts: the chat is not waiting for anyone, for as long as that takes
    if (chat.idleTimer) clearTimeout(chat.idleTimer);
    chat.idleSince = null;
    awaitReadBack(host, chat);
  } else {
    goIdle(chat);
  }
  // Last, so the limit check above still knew this was housekeeping
  host.maybeLimit(chat);
  chat.purpose = null;
}

/**
 * Ends a one-turn chat's input (`keepAlive: false`: an orchestration's worker, a flow member) once
 * its turn is over: its starter goes on from the process's exit (the orchestrator continues a worker
 * once it has exited, and follows any later result of its chat). Never while work runs in the
 * background (D3): with its input closed the CLI waits for that work only up to its ceiling
 * (`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`) and then kills it, so the input stays open until the work
 * settles, and the agent's turn on the work's notification, if it takes one, ends it again at its
 * result. Nor while the driver still holds a turn, which it would write after the end of the input.
 */
function endOneTurn(chat: LiveChat): void {
  if (!chat.turnOver || chat.turnOpen) return;
  if (chat.session?.holdsTurns?.() || runsInBackground(chat.branches)) return;
  chat.session?.endInput();
}

/**
 * The lead is waiting for the person: the chat reads idle, and its process is kept for the next
 * message until the idle timeout ends its input.
 */
export function goIdle(chat: LiveChat): void {
  chat.setStatus('idle');
  chat.idleSince = Date.now();
  if (chat.idleTimer) clearTimeout(chat.idleTimer);
  const onIdle = () => {
    // Someone has the chat open: their next message should not wait for a cold start. Bounded, so a
    // tab forgotten open does not hold a process for ever (a hidden tab lets go of its stream after 30 s anyway)
    // A caller preparing a turn for this process (`holdForTurn`) is about to write to it. Work the
    // agent runs in the background would be wound down by the CLI once its input ended (D3), so the
    // input stays open for as long as that work runs
    // What the agent scheduled fires only while this process lives: it is kept for it, up to the
    // limit `scheduled.holds` keeps (docs/scheduled-turns.md)
    if (chat.preparing > 0 || runsInBackground(chat.branches) || chat.scheduled.holds() || (chat.viewers > 0 && Date.now() - (chat.idleSince ?? 0) < viewedIdleMaxMs())) {
      chat.idleTimer = setTimeout(onIdle, idleTimeoutMs());
      chat.idleTimer.unref();
      return;
    }
    chat.session?.endInput();
  };
  chat.idleTimer = setTimeout(onIdle, idleTimeoutMs());
  chat.idleTimer.unref();
}

/**
 * A result arrived with messages of ours still in the agent's queue. The CLI starts its next turn on
 * them at once and reads each back as it does; one not read back by then was dropped on the way (a
 * `UserPromptSubmit` hook can end a prompt, and the CLI says so on no documented channel). It is
 * settled `not-read`, so a message the agent never takes cannot keep the chat busy, its card waiting
 * and its run slot held. Only the messages written before the result: one sent since starts a turn
 * of its own. A turn the CLI started meanwhile leaves the rest to its own result.
 */
function awaitReadBack(host: ChatHost, chat: LiveChat): void {
  if (chat.settleTimer) clearTimeout(chat.settleTimer);
  const proc = chat.proc;
  chat.settleTimer = setTimeout(() => {
    chat.settleTimer = null;
    if (chat.proc !== proc || !chat.alive || chat.turnOpen) return;
    const stale = chat.written().filter((m) => m.results < chat.results);
    for (const message of stale) {
      chat.pending.delete(message.id);
      chat.lose(message, NOT_READ, 'not-read');
    }
    if (stale.length) host.persist(chat);
    if (chat.written().length === 0 && chat.status === 'busy') goIdle(chat);
  }, readBackMs());
  chat.settleTimer.unref();
}

/** The parts of a policy a request falls under; a driver lists in `host` the ones it leaves to the judge. */
function partsOf(request: NeutralRequest): PolicyPart[] {
  switch (request.kind) {
    case 'command':
      return ['commands', 'gitPush'];
    case 'edit':
      return ['edit'];
    case 'read':
      return ['read'];
    case 'fetch':
      return ['network'];
    case 'delegate':
      return ['delegate'];
    case 'other':
      return [];
  }
}

function hostJudges(chat: LiveChat, policy: ToolPolicy, request: NeutralRequest): boolean {
  const host = chat.driver.translatePolicy(policy).host;
  return !!host && partsOf(request).some((part) => host.includes(part));
}

/** The agent asks the host something: a tool permission, a question, a plan to approve. */
function askPermission(host: ChatHost, chat: LiveChat, question: Extract<DriverEvent, { kind: 'permission-request' }>['question']): void {
  const session = chat.session;
  const broker = host.permissions;
  // A program answers for this chat (the OpenAI surface's client tools): before the policy too, so
  // the built-in tools of such a chat are refused exactly as `permissionPrompts: 'none'` refuses them
  if (chat.permissionHost && chat.opts.permissionPrompts === 'host') {
    chat.permissionHost.ask(question, (decision) => session?.answerPermission(question.id, decision));
    return;
  }
  // An API client's chat never asks a person, even when its host is not attached (after a restart)
  if (chat.origin === 'api') {
    session?.answerPermission(question.id, { behavior: 'deny', message: 'Nobody is answering permission prompts for this chat' });
    return;
  }
  const policy = chat.opts.toolConfig?.policy;
  if (policy && question.request && hostJudges(chat, policy, question.request)) {
    // Decided by Claudio's policy, not by the agent's own rules: the part is listed as `host`
    const verdict = judge(policy, question.request);
    if (verdict !== 'ask') {
      const allowed = verdict === 'allow';
      chat.push({ kind: 'notice', text: `${allowed ? 'Allowed' : 'Denied'} by the chat's policy: ${question.toolName}`, data: { toolUseId: question.toolUseId, verdict } });
      session?.answerPermission(question.id, allowed ? { behavior: 'allow' } : { behavior: 'deny', message: "Denied by the chat's tool policy" });
      return;
    }
  }
  if (!broker || chat.opts.permissionPrompts !== 'host') {
    session?.answerPermission(question.id, { behavior: 'deny', message: 'Nobody is answering permission prompts for this chat' });
    return;
  }
  const isWrite = isClaudioMcpWriteTool(question.toolName);
  chat.pendingPrompts++;
  chat.activity.setPendingPrompts(chat.pendingPrompts, now());
  void broker
    .ask({
      id: question.id,
      runId: chat.id,
      toolName: question.toolName,
      toolUseId: question.toolUseId,
      input: question.input,
      requestedAt: now(),
      ...(question.description !== undefined ? { description: question.description } : {}),
      // No "always allow" for a write of Claudio's own: each one is confirmed on its own, every time
      ...(question.suggestions && !isWrite ? { suggestions: question.suggestions } : {}),
      ...(question.requiresUserInteraction ? { requiresUserInteraction: true } : {}),
    })
    .then((decision) => {
      chat.pendingPrompts = Math.max(0, chat.pendingPrompts - 1);
      chat.activity.setPendingPrompts(chat.pendingPrompts, now());
      host.noteActivity(chat);
      // Withdrawn by the agent, or the process is gone: nobody is waiting for an answer
      if (!decision) return;
      // An allow cannot carry rules either, so a later write is never allowed without asking
      if (isWrite && decision.behavior === 'allow') {
        const { updatedPermissions: _rules, ...once } = decision;
        session?.answerPermission(question.id, once);
        return;
      }
      session?.answerPermission(question.id, decision);
    });
}

/**
 * Feeds the tickers: the main agent's calls and results to the chat's, and a subagent's to its own,
 * keyed by the call that launched it. To the chat's ticker a subagent is the call that started it,
 * which stays open until the subagent reports back.
 */
/**
 * The lead moved into a worktree (`EnterWorktree`) or back out of it (`ExitWorktree`): the chat
 * follows it on the call's result, from the documented output (`worktreePath`, `originalCwd`), not on
 * the next turn's `init`, so the rest of this turn's edits are looked for where they land. Git has one
 * more or one fewer worktree, which every list of them reads again.
 */
function followWorktree(host: ChatHost, chat: LiveChat, entry: Extract<DriverEvent, { kind: 'message' }>['entry']): void {
  for (const block of entry.blocks) {
    if (block.type === 'tool_use' && (block.name === 'EnterWorktree' || block.name === 'ExitWorktree')) {
      const calls = worktreeCalls.get(chat) ?? new Map<string, 'enter' | 'exit'>();
      calls.set(block.id, block.name === 'EnterWorktree' ? 'enter' : 'exit');
      worktreeCalls.set(chat, calls);
    } else if (block.type === 'tool_result') {
      const calls = worktreeCalls.get(chat);
      const call = calls?.get(block.toolUseId);
      if (!calls || !call) continue;
      calls.delete(block.toolUseId);
      const output = !block.isError && block.detail?.kind === 'data' ? block.detail.value : null;
      if (!output || typeof output !== 'object') continue;
      const o = output as Record<string, unknown>;
      const dir = call === 'enter' ? o.worktreePath : o.originalCwd;
      if (typeof dir !== 'string' || !dir) continue;
      worktreesChanged();
      if (chat.workingDir === dir) continue;
      chat.workingDir = dir;
      chat.activity.setCwd(dir);
      host.persist(chat);
    }
  }
}

/**
 * A `PushNotification` call is the agent asking for the person: Claudio has no Remote Control for
 * the CLI to push through, so it tells the person itself, as a notification of the chat. Read from
 * the call's documented input; what the CLI answered the model stays as it was.
 */
function passOnNotifications(host: ChatHost, chat: LiveChat, entry: Extract<DriverEvent, { kind: 'message' }>['entry']): void {
  for (const block of entry.blocks) {
    if (block.type !== 'tool_use' || block.name !== 'PushNotification') continue;
    const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {};
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message) continue;
    const seen = notified.get(chat) ?? new Set<string>();
    if (seen.has(block.id)) continue;
    seen.add(block.id);
    notified.set(chat, seen);
    host.emit('chat-notification', chat.id, { toolUseId: block.id, message } satisfies AgentNotification);
  }
}

function trackActivity(chat: LiveChat, entry: Extract<DriverEvent, { kind: 'message' }>['entry']): void {
  if (entry.isSidechain) return trackBranch(chat, entry);
  for (const block of entry.blocks) {
    if (block.type === 'tool_use') {
      const input = (block.input ?? {}) as Record<string, unknown>;
      chat.activity.called(block.id, block.name, input, entry.timestamp || now());
      const holds = foregroundCall(block.name, input);
      if (holds) chat.foreground.set(block.id, holds);
    } else if (block.type === 'tool_result') {
      chat.activity.answered(block.toolUseId);
      // Returned, or sent to the background: a message waits for it no more
      chat.foreground.delete(block.toolUseId);
      // The subagent this call launched reported back. A background one only said it was launched,
      // and goes on until its task notification
      const sub = chat.branches.subagents.get(block.toolUseId);
      if (!(sub?.background && sub.status === 'running')) chat.branchActivity.delete(block.toolUseId);
    }
  }
}

/** A subagent's own calls and results, from its sidechain; its text is not on the stream, so only calls tell. */
function trackBranch(chat: LiveChat, entry: Extract<DriverEvent, { kind: 'message' }>['entry']): void {
  const parent = entry.parentToolUseId;
  if (!parent) return;
  // A line that arrives after the agent ended must not bring back a ticker nobody would clear
  const sub = chat.branches.subagents.get(parent);
  if (sub && sub.status !== 'running') return;
  let tracker = chat.branchActivity.get(parent);
  for (const block of entry.blocks) {
    if (block.type === 'tool_use') {
      if (!tracker) {
        tracker = new ChatActivityTracker(chat.workingDir ?? chat.cwd);
        chat.branchActivity.set(parent, tracker);
      }
      tracker.called(block.id, block.name, (block.input ?? {}) as Record<string, unknown>, entry.timestamp || now());
    } else if (block.type === 'tool_result') {
      tracker?.answered(block.toolUseId);
    }
  }
}

/** Forgets the tickers of subagents that are over: a task notification ends a background one. */
function dropEndedBranches(chat: LiveChat): void {
  for (const toolUseId of chat.branchActivity.keys()) {
    const sub = chat.branches.subagents.get(toolUseId);
    if (sub && sub.status !== 'running') chat.branchActivity.delete(toolUseId);
  }
}
