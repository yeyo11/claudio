import { displayTitle } from './chat-title.ts';
import { detailHref } from './detail.ts';
import type { AccountCreditsEvent, ClaudioEvent, ChatSummary, LocalizedParams, PermissionRequest, RunWaitingReason } from './types.ts';

/*
 * What a notification is and which events make one. Pure on purpose (no React, no DOM, no storage,
 * nothing that needs a browser): it lives here so that the web's toasts and the server's push
 * sender read the same event through the same function and can never disagree about what "waiting
 * for you" means. The browser's own bookkeeping — the stored list, dedupe against it, read state —
 * stays in `apps/web/src/lib/notifications-model.ts`.
 *
 * The words are given by a `NotificationText`, because the web says them in the person's language
 * and the server has no language to say them in. Its text is made when the notification is made,
 * not when it is shown: a notification is stored with the words it was born with, the way the
 * browser's own notifications are.
 */

export type NotificationKind = 'waiting' | 'message' | 'run' | 'orchestration' | 'conflict' | 'limit' | 'activity' | 'health';
/** `high` needs the person, `normal` is worth knowing, `low` stays in the center without a toast. */
export type NotificationPriority = 'high' | 'normal' | 'low';
export type NotificationTone = 'ok' | 'bad' | 'warn' | 'info';

/** A notification as an event makes it, before a client gives it a read state. */
export interface NotificationDraft {
  id: string;
  /** What makes two notifications the same news; see `dedupeMs` */
  key: string;
  at: string;
  kind: NotificationKind;
  priority: NotificationPriority;
  tone: NotificationTone;
  title: string;
  body: string;
  /** Where clicking it goes */
  href: string | null;
  runId: string | null;
  orchestrationId: string | null;
  /**
   * The request a plain tool permission waits on, which Allow and Deny can answer from the list.
   * Null for a question or a plan, which two buttons cannot answer, and for every other kind.
   */
  permissionId: string | null;
  /** Another draft with the same key inside this window is dropped; 0 keeps the key unique forever */
  dedupeMs: number;
  /**
   * One thing the notification can do where it is shown: `stop-own-waking` switches off waking between
   * the person's own devices (`PUT /me/my-devices/wake` with `mode: 'off'`), the loop notice's action.
   * Absent for every other notification.
   */
  action?: 'stop-own-waking';
}

/** As much of a stored notification as {@link settlesWaiting} needs to recognise one. */
export type NotificationMatch = Pick<NotificationDraft, 'key' | 'kind' | 'runId'>;

/**
 * The sentences a notification is made of. One method per key of the web's
 * `components:notificationText`, so a client that has translations passes them straight through
 * and nothing here has to know about i18next.
 */
export interface NotificationText {
  waitingPermission(name: string, tool: string): string;
  waitingQuestion(name: string): string;
  waitingPlan(name: string): string;
  permission(tool: string): string;
  question(): string;
  plan(): string;
  runFinished(name: string): string;
  runReady(): string;
  runError(): string;
  turns(count: number): string;
  rateLimited(name: string): string;
  rateLimitedBody(): string;
  /**
   * Work that waits for a reset. Optional
   * so a client with its own translations keeps compiling until it has said them: the English
   * below stands in for what it lacks.
   */
  limitWaitingBody?(resetsAt: string | null): string;
  /** The daily spend cap's two alerts; optional for the same reason, with the English below standing in */
  spendWarnTitle?(): string;
  spendExhaustedTitle?(): string;
  spendBody?(spentUsd: number, capUsd: number): string;
  /** An account began running work on its usage credits; optional, with the English below standing in */
  creditsTitle?(name: string): string;
  /** Its body: the month's amounts as `get_usage` said them, when it did */
  creditsBody?(amounts: CreditsAmounts): string;
  orchestrationFinished(name: string): string;
  orchestrationFailed(name: string): string;
  orchestrationDoneBody(): string;
  orchestrationFailedBody(): string;
  conflict(count: number, branch: string): string;
  conflictResolving(count: number, branch: string): string;
  fromSubagent(): string;
  supervisorProposed(name: string): string;
  /** A member wrote to the person rather than to a chat; optional, with the English below standing in */
  meshMessage?(name: string): string;
  /** The same, when an agent of theirs wrote it */
  meshMessageAgent?(name: string, agent: string): string;
  /** Someone replied in a channel thread the person wrote in; optional, with the English below standing in */
  meshChannelReply?(name: string): string;
  /** A channel post or reply names the person with `@`; optional for the same reason */
  meshChannelMention?(name: string): string;
  /** Two of the person's chats keep waking each other; optional, with the English below standing in */
  wakeLoop?(first: string, second: string): string;
  wakeLoopBody?(): string;
  /** A member past the ring limit: one line for everything more they write in the next minutes */
  meshMessageMany?(name: string): string;
  meshChannelMany?(name: string): string;
  /**
   * A sentence the server wrote, by its stable code. A client with translations says it in the
   * person's language; without them the server's own English is already the sentence.
   */
  serverText(code: string | undefined, params: LocalizedParams | undefined, fallback: string): string;
}

const meshMessageEnglish = (name: string): string => `${name} wrote to you`;
const wakeLoopEnglish = (first: string, second: string): string => `${first} and ${second} keep waking each other`;
const wakeLoopBodyEnglish = (): string => 'Two of your chats keep answering each other. Nothing was paused: stop waking if you want it to end.';
const meshMessageAgentEnglish = (name: string, agent: string): string => `${name}'s agent ${agent} wrote to you`;

const meshChannelReplyEnglish = (name: string): string => `${name} replied in a thread of yours`;
const meshChannelMentionEnglish = (name: string): string => `${name} mentioned you in the channel`;
const meshMessageManyEnglish = (name: string): string => `${name} is sending you many messages`;
const meshChannelManyEnglish = (name: string): string => `${name} is writing a lot in the channel`;

const limitWaitingBodyEnglish = (resetsAt: string | null): string =>
  resetsAt ? `It goes on when the limit resets, at ${resetsAt.slice(0, 16).replace('T', ' ')} UTC.` : 'It goes on when the limit resets; no reset time is known.';

// The threshold through Intl, as the web formats every percentage: English writes 75%, no space
const WARN_SHARE = new Intl.NumberFormat('en', { style: 'percent' }).format(0.75);
const spendWarnTitleEnglish = (): string => `Today's spend is at ${WARN_SHARE} of the cap`;
const spendExhaustedTitleEnglish = (): string => 'Daily spend cap reached: automatic work waits until 00:00';
const spendBodyEnglish = (spentUsd: number, capUsd: number): string => `$${spentUsd.toFixed(2)} of $${capUsd.toFixed(2)}, as the CLI reported it.`;

/** The month's credits as an `account.credits` event carries them, in minor units */
export type CreditsAmounts = Pick<AccountCreditsEvent, 'usedMinor' | 'limitMinor' | 'currency' | 'exponent'>;

const creditsTitleEnglish = (name: string): string => `${name} is running work on its usage credits`;
const creditsBodyEnglish = (amounts: CreditsAmounts): string => {
  const plan = 'Its plan is spent; the turn is paid from its credits.';
  if (amounts.usedMinor === undefined) return plan;
  const exponent = amounts.exponent ?? 2;
  // As the web's `formatCredits` says it in English, so the push and the toast read the same
  const digits = { minimumFractionDigits: exponent, maximumFractionDigits: exponent };
  const money = (minor: number): string => {
    const value = minor / 10 ** exponent;
    try {
      return new Intl.NumberFormat('en', amounts.currency ? { style: 'currency', currency: amounts.currency, ...digits } : digits).format(value);
    } catch {
      return `${new Intl.NumberFormat('en', digits).format(value)} ${amounts.currency ?? ''}`.trim();
    }
  };
  const limit = amounts.limitMinor ?? null;
  return `${plan} ${limit !== null && limit > 0 ? `${money(amounts.usedMinor)} of ${money(limit)}` : money(amounts.usedMinor)} this month.`;
};

/**
 * The English of `apps/web/src/i18n/locales/en/components.json`, for a caller with no translations
 * of its own — the push sender. `apps/web/test/notifications-text.test.ts` fails when the two drift.
 */
export const englishNotificationText: NotificationText = {
  waitingPermission: (name, tool) => `${name} needs your approval to use ${tool}`,
  waitingQuestion: (name) => `${name} is asking you a question`,
  waitingPlan: (name) => `${name} has a plan for you to approve`,
  permission: (tool) => `Approve or deny ${tool} to let it continue.`,
  question: () => 'It is waiting for your answer.',
  plan: () => 'Review the plan and approve it, or ask for changes.',
  runFinished: (name) => `${name} finished`,
  runReady: () => 'It is ready for your next message.',
  runError: () => 'It ended with an error.',
  turns: (count) => `${count} ${count === 1 ? 'turn' : 'turns'}`,
  rateLimited: (name) => `${name} hit a rate limit`,
  rateLimitedBody: () => 'The turn stopped because the account ran out of quota.',
  limitWaitingBody: limitWaitingBodyEnglish,
  spendWarnTitle: spendWarnTitleEnglish,
  spendExhaustedTitle: spendExhaustedTitleEnglish,
  spendBody: spendBodyEnglish,
  creditsTitle: creditsTitleEnglish,
  creditsBody: creditsBodyEnglish,
  orchestrationFinished: (name) => `Orchestration ${name} finished`,
  orchestrationFailed: (name) => `Orchestration ${name} failed`,
  orchestrationDoneBody: () => 'Every task completed.',
  orchestrationFailedBody: () => 'A task failed and the graph stopped.',
  conflict: (count, branch) => `${count} ${count === 1 ? 'file' : 'files'} in ${branch} need your attention.`,
  conflictResolving: (count, branch) => `${count} ${count === 1 ? 'file' : 'files'} in ${branch}.`,
  fromSubagent: () => 'Started by a subagent.',
  supervisorProposed: (name) => `${name}: the supervisor proposes a hint`,
  meshMessage: meshMessageEnglish,
  meshMessageAgent: meshMessageAgentEnglish,
  meshChannelReply: meshChannelReplyEnglish,
  meshChannelMention: meshChannelMentionEnglish,
  meshMessageMany: meshMessageManyEnglish,
  meshChannelMany: meshChannelManyEnglish,
  serverText: (_code, _params, fallback) => fallback,
};

/** In the order the preferences list them; their labels are `components:notificationPanel.kinds`. */
export const KINDS: NotificationKind[] = ['waiting', 'message', 'run', 'orchestration', 'conflict', 'limit', 'activity', 'health'];

/**
 * How much a notification may interrupt: a toast in the page, a system notification for a hidden
 * tab, a push to a phone. The bell keeps every notification whatever the level; the kinds decide
 * what is kept at all, the level what is worth breaking into someone's work for.
 */
export type NotificationLevel = 'all' | 'important' | 'urgent' | 'silent';
export const LEVELS: NotificationLevel[] = ['all', 'important', 'urgent', 'silent'];
/** A chat finishing a turn is the most frequent news and rarely worth an interruption. */
export const DEFAULT_LEVEL: NotificationLevel = 'important';

/**
 * Whether a notification interrupts at this level. The same function decides for the page and for
 * the push sender, so a phone is never woken for something the open page would only have kept.
 */
export function interrupts(notification: Pick<NotificationDraft, 'kind' | 'priority' | 'tone'>, level: NotificationLevel): boolean {
  if (notification.priority === 'low') return false;
  switch (level) {
    case 'all':
      return true;
    case 'important':
      return (
        notification.priority === 'high' ||
        notification.tone === 'bad' ||
        notification.kind === 'orchestration' ||
        notification.kind === 'conflict'
      );
    case 'urgent':
      return notification.priority === 'high';
    case 'silent':
      return false;
  }
}

const DEDUPE_MS = 60_000;

/**
 * The key a test push starts with. The service worker reads it (as a literal: it has no bundle) to
 * show a test even while the page is in front — the page asked for it and has no toast of its own
 * to show, since a test never goes through the event bus.
 */
export const TEST_PUSH_KEY_PREFIX = 'push:test:';

/** The search param that names the prompt a chat page should bring into view. */
export const PROMPT_PARAM = 'prompt';

// A run id on the wire is the id of the chat it works on. With `promptId`, the chat opens scrolled
// to that prompt instead of at the end of the transcript.
export const chatHref = (chatId: string, promptId?: string): string =>
  `/chats/${encodeURIComponent(chatId)}${promptId ? `?${PROMPT_PARAM}=${encodeURIComponent(promptId)}` : ''}`;
/** Where the daily spend cap is set: Settings → Runs & spend (the web's `settingsHref('runs', { section: 'spend-cap' })`) */
export const SPEND_CAP_HREF = '/settings/runs#spend-cap';
/** The Accounts page, where each account's credits setting is */
export const ACCOUNTS_HREF = '/accounts';
/** Where a decision point's mode is set: Settings → Decisions (the web's `settingsHref('decisions')`) */
export const DECISIONS_HREF = '/settings/decisions';
export const orchestrationHref = (id: string): string => `/orchestration/${encodeURIComponent(id)}`;
/** The search param of *For you* that opens a message to the person, with its reply */
export const FOR_YOU_MESSAGE_PARAM = 'message';
/** Where a message to the person opens: *For you*, on that message */
export const forYouMessageHref = (messageId: string): string => `/tasks/for-you?${FOR_YOU_MESSAGE_PARAM}=${encodeURIComponent(messageId)}`;
/**
 * Where a channel post opens: the Canal tab of its project, on that post. `project` and `view` are
 * the search params the project's page already reads; `post` is the op the tab scrolls to.
 */
export const channelPostHref = (projectId: string, op: string): string => `/?project=${encodeURIComponent(projectId)}&view=channel&post=${encodeURIComponent(op)}`;

/** Work delegated inside a chat says which chat by its session, or by its run when it has one of ours. */
const activityChat = (runId: string, sessionId: string | null): string | null => sessionId || runId || null;

type DraftFields = Omit<NotificationDraft, 'id' | 'at' | 'dedupeMs' | 'runId' | 'orchestrationId' | 'permissionId'> &
  Partial<Pick<NotificationDraft, 'dedupeMs' | 'runId' | 'orchestrationId' | 'permissionId'>>;

// The event id alone would collide after a server restart, which restarts the ids
const draft = (event: ClaudioEvent, fields: DraftFields): NotificationDraft => ({
  id: `${event.at}#${event.id}`,
  at: event.at,
  dedupeMs: DEDUPE_MS,
  runId: null,
  orchestrationId: null,
  permissionId: null,
  ...fields,
});

const waitingBody = (text: NotificationText, reason: RunWaitingReason, tool: string): string =>
  reason === 'permission' ? text.permission(tool) : reason === 'question' ? text.question() : text.plan();

const waitingTitle = (text: NotificationText, reason: RunWaitingReason, name: string, tool: string): string =>
  reason === 'permission' ? text.waitingPermission(name, tool) : reason === 'question' ? text.waitingQuestion(name) : text.waitingPlan(name);

const ACTIVITY_FAILED = new Set(['failed', 'killed', 'stopped', 'error']);

/** AskUserQuestion and ExitPlanMode reach the host as tool permission requests like any other. */
const reasonOf = (toolName: string): RunWaitingReason => (toolName === 'AskUserQuestion' ? 'question' : toolName === 'ExitPlanMode' ? 'plan' : 'permission');

/**
 * The `waiting` notifications for prompts a chat was already holding when the page loaded: their
 * `run.waiting` events came before there was anyone to hear them. The key is the live event's, so a
 * prompt that is in the list already is not told twice.
 */
export function waitingDrafts(
  chat: Pick<ChatSummary, 'id' | 'title' | 'firstPrompt' | 'orchestration'>,
  requests: readonly PermissionRequest[],
  text: NotificationText = englishNotificationText,
): NotificationDraft[] {
  return requests.map((request) => {
    const reason = reasonOf(request.toolName);
    return {
      id: `${request.requestedAt}#${request.id}`,
      at: request.requestedAt,
      dedupeMs: 0,
      key: `wait:${chat.id}:${request.id}`,
      kind: 'waiting',
      priority: 'high',
      tone: 'warn',
      title: waitingTitle(text, reason, displayTitle(chat), request.toolName),
      body: waitingBody(text, reason, request.toolName),
      href: chatHref(chat.id, request.id),
      runId: chat.id,
      orchestrationId: chat.orchestration?.id ?? null,
      // A request that waits on a person by design wants more than a yes or a no
      permissionId: reason === 'permission' && !request.requiresUserInteraction ? request.id : null,
    };
  });
}

/** The notifications an event calls for; empty for nearly all of them. */
export function notificationsFor(event: ClaudioEvent, text: NotificationText = englishNotificationText): NotificationDraft[] {
  switch (event.type) {
    case 'run.waiting': {
      // Housekeeping runs (planner, auth check) never wait for a person
      if (event.internal) return [];
      return [
        draft(event, {
          // The permission id, not the run: a run can hold several prompts and each is its own news
          key: `wait:${event.runId}:${event.permissionId}`,
          dedupeMs: 0,
          kind: 'waiting',
          priority: 'high',
          tone: 'warn',
          title: event.title,
          body: waitingBody(text, event.reason, event.toolName),
          href: chatHref(event.runId, event.permissionId),
          runId: event.runId,
          orchestrationId: event.orchestrationId,
          permissionId: event.reason === 'permission' ? event.permissionId : null,
        }),
      ];
    }

    case 'run.updated': {
      // busy → idle is a finished turn: what an interactive run's "done" looks like. `run.ended`
      // covers the process exiting, and shares this key so that a one-shot run tells it once.
      if (event.internal || event.orchestrationId || event.previousStatus !== 'busy' || event.status !== 'idle') return [];
      return [
        draft(event, {
          key: `run-done:${event.runId}:${event.turns}`,
          kind: 'run',
          priority: 'normal',
          tone: 'ok',
          title: text.runFinished(event.runName),
          body: text.runReady(),
          href: chatHref(event.runId),
          runId: event.runId,
        }),
      ];
    }

    case 'run.ended': {
      // A worker of an orchestration reports through the orchestration; a stop is the person's own doing
      if (event.internal || event.orchestrationId || event.status === 'stopped') return [];
      const failed = event.status === 'failed';
      return [
        draft(event, {
          key: `${failed ? 'run-failed' : 'run-done'}:${event.runId}:${event.turns}`,
          kind: 'run',
          priority: 'normal',
          tone: failed ? 'bad' : 'ok',
          title: event.title,
          body: failed ? (event.error ?? text.runError()) : text.turns(event.turns),
          href: chatHref(event.runId),
          runId: event.runId,
        }),
      ];
    }

    case 'run.rateLimited':
      if (event.internal) return [];
      return [
        draft(event, {
          key: `limit:${event.runId}`,
          kind: 'limit',
          priority: 'normal',
          tone: 'warn',
          title: text.rateLimited(event.runName),
          body: text.rateLimitedBody(),
          href: chatHref(event.runId),
          runId: event.runId,
          orchestrationId: event.orchestrationId,
        }),
      ];

    case 'run.notification':
      // The agent asked for the person: a chat that is housekeeping has nobody to ask
      if (event.internal) return [];
      return [
        draft(event, {
          key: `agent-notification:${event.runId}:${event.toolUseId}`,
          dedupeMs: 0,
          kind: 'run',
          // The tool is meant for when the person should look now, so it reaches them at the default level
          priority: 'high',
          tone: 'info',
          title: event.runName,
          body: event.message,
          href: chatHref(event.runId),
          runId: event.runId,
          orchestrationId: event.orchestrationId,
        }),
      ];

    case 'run.limitWaiting':
      if (event.internal) return [];
      return [
        draft(event, {
          key: `limit-waiting:${event.runId}`,
          kind: 'limit',
          priority: 'normal',
          tone: 'warn',
          title: event.title,
          body: (text.limitWaitingBody ?? limitWaitingBodyEnglish)(event.resetsAt),
          href: chatHref(event.runId),
          runId: event.runId,
          orchestrationId: event.orchestrationId,
        }),
      ];

    case 'spend.alert': {
      const exhausted = event.level === 'exhausted';
      return [
        draft(event, {
          // One per day and level: the server writes each only once, so the day is what tells two apart
          key: `spend:${event.spend.day}:${event.level}`,
          kind: 'limit',
          priority: exhausted ? 'high' : 'normal',
          tone: exhausted ? 'bad' : 'warn',
          title: exhausted ? (text.spendExhaustedTitle ?? spendExhaustedTitleEnglish)() : (text.spendWarnTitle ?? spendWarnTitleEnglish)(),
          body: (text.spendBody ?? spendBodyEnglish)(event.spend.spentUsd, event.spend.capUsd ?? 0),
          href: SPEND_CAP_HREF,
        }),
      ];
    }

    case 'account.credits':
      return [
        draft(event, {
          // Once per account and day: the server raises it once, and the day tells two apart
          key: `credits:${event.day}:${event.account}`,
          dedupeMs: 0,
          kind: 'limit',
          priority: 'normal',
          tone: 'warn',
          title: (text.creditsTitle ?? creditsTitleEnglish)(event.label),
          body: (text.creditsBody ?? creditsBodyEnglish)(event),
          href: ACCOUNTS_HREF,
        }),
      ];

    case 'decision.demoted':
      return [
        draft(event, {
          key: `decision-demoted:${event.point}:${event.demotion.at}`,
          // What Claudio does on its own changed without the person: worth knowing, never urgent,
          // since it fell back to today's behaviour
          kind: 'health',
          priority: 'normal',
          tone: 'warn',
          title: text.serverText(event.titleCode, event.params, event.title),
          body: text.serverText(event.reasonCode, event.params, event.reason),
          href: DECISIONS_HREF,
        }),
      ];

    case 'orchestration.updated': {
      if (event.previousStatus === null || event.previousStatus === event.status) return [];
      if (event.status !== 'completed' && event.status !== 'failed') return [];
      const failed = event.status === 'failed';
      return [
        draft(event, {
          key: `orchestration:${event.orchestrationId}:${event.status}`,
          kind: 'orchestration',
          priority: 'normal',
          tone: failed ? 'bad' : 'ok',
          title: failed ? text.orchestrationFailed(event.orchestrationName) : text.orchestrationFinished(event.orchestrationName),
          body: failed ? text.orchestrationFailedBody() : text.orchestrationDoneBody(),
          href: orchestrationHref(event.orchestrationId),
          orchestrationId: event.orchestrationId,
        }),
      ];
    }

    case 'health.changed': {
      // A recovery is not news, and housekeeping runs are not something a person steps into
      if (event.internal || event.level === 'ok') return [];
      return [
        draft(event, {
          // The signals, not the level: a worker that goes from slow to looping is new news
          key: `health:${event.runId}:${event.signals.join(',')}`,
          kind: 'health',
          priority: event.level === 'bad' ? 'high' : 'normal',
          tone: event.level === 'bad' ? 'bad' : 'warn',
          title: event.title,
          body: text.serverText(event.reasonCode, event.params, event.reason),
          href: chatHref(event.runId),
          runId: event.runId,
          orchestrationId: event.orchestrationId,
        }),
      ];
    }

    case 'supervisor.proposed': {
      const { proposal } = event;
      // A task's proposal is acted on where its health is shown with the task's hint route: the board
      const href =
        proposal.orchestrationId && proposal.taskId
          ? `${orchestrationHref(proposal.orchestrationId)}?task=${encodeURIComponent(proposal.taskId)}`
          : chatHref(proposal.chatId);
      return [
        draft(event, {
          // One proposal per signal per chat, so its id is the news
          key: `supervisor:${proposal.id}`,
          dedupeMs: 0,
          kind: 'health',
          priority: 'normal',
          tone: 'info',
          title: text.supervisorProposed(event.taskName ?? event.runName),
          body: proposal.hint,
          href,
          runId: event.runId,
          orchestrationId: event.orchestrationId,
        }),
      ];
    }

    case 'mesh.message': {
      // What the person wrote is theirs to know already; only a message to them is news
      if (event.direction !== 'in' || event.bell === 'none') return [];
      const name = event.from.name || event.from.person.slice(0, 8);
      const many = event.bell === 'summary';
      return [
        draft(event, {
          key: `mesh-message:${event.messageId}`,
          dedupeMs: 0,
          kind: 'message',
          // Someone waits for an answer: it reaches the person at the default level, as an agent's notification does
          priority: 'high',
          tone: 'info',
          title: many
            ? (text.meshMessageMany ?? meshMessageManyEnglish)(name)
            : event.agent
              ? (text.meshMessageAgent ?? meshMessageAgentEnglish)(name, event.agent)
              : (text.meshMessage ?? meshMessageEnglish)(name),
          body: many ? '' : event.excerpt,
          href: forYouMessageHref(event.messageId),
        }),
      ];
    }

    case 'mesh.wake-loop': {
      // Told once per loop by one device (docs/my-devices-channel.md); a chat without a title is named by its id
      const name = (c: { chat: string; title: string } | undefined): string => (c ? c.title || c.chat.slice(0, 8) : '');
      return [
        draft(event, {
          key: `mesh-wake-loop:${event.chats.map((c) => c.chat).join('|')}`,
          dedupeMs: event.windowMs,
          kind: 'message',
          priority: 'high',
          tone: 'warn',
          title: (text.wakeLoop ?? wakeLoopEnglish)(name(event.chats[0]), name(event.chats[1])),
          body: (text.wakeLoopBody ?? wakeLoopBodyEnglish)(),
          href: event.projectId ? `/?project=${encodeURIComponent(event.projectId)}&view=my-devices` : '/me#my-devices',
          action: 'stop-own-waking',
        }),
      ];
    }

    case 'mesh.channel': {
      // Other posts only move the tab's unread count; the bell is for what is addressed to the person
      // (docs/mesh-channel.md). Both flags are false for what they wrote by hand, so an own post never
      // rings, and a reaction is told so a screen can refresh, never to ring.
      if (event.kind === 'reaction' || event.bell === 'none' || !(event.repliesToMyThread || event.mentionsMe)) return [];
      const name = event.from.name || event.from.person.slice(0, 8);
      const many = event.bell === 'summary';
      return [
        draft(event, {
          key: `mesh-channel:${event.op}`,
          dedupeMs: 0,
          kind: 'message',
          // A mention asks for the person; a reply in their thread is worth knowing
          priority: event.mentionsMe ? 'high' : 'normal',
          tone: 'info',
          title: many
            ? (text.meshChannelMany ?? meshChannelManyEnglish)(name)
            : event.mentionsMe
              ? (text.meshChannelMention ?? meshChannelMentionEnglish)(name)
              : (text.meshChannelReply ?? meshChannelReplyEnglish)(name),
          body: many ? '' : event.excerpt,
          href: channelPostHref(event.projectId, event.op),
        }),
      ];
    }

    case 'orchestration.conflict':
      return [
        draft(event, {
          key: `conflict:${event.orchestrationId}:${event.branch}:${event.integrationStatus}`,
          kind: 'conflict',
          priority: 'normal',
          tone: 'warn',
          title: event.title,
          body: event.resolving ? text.conflictResolving(event.paths.length, event.branch) : text.conflict(event.paths.length, event.branch),
          href: orchestrationHref(event.orchestrationId),
          orchestrationId: event.orchestrationId,
        }),
      ];

    case 'task.ended': {
      const chatOf = activityChat(event.runId, event.sessionId);
      const failed = ACTIVITY_FAILED.has(event.status);
      return [
        draft(event, {
          key: `task:${event.runId}:${event.taskId}`,
          kind: 'activity',
          priority: failed ? 'normal' : 'low',
          tone: failed ? 'bad' : 'info',
          title: event.title,
          body: event.summary ?? (event.fromSubagent ? text.fromSubagent() : ''),
          href: chatOf ? detailHref({ kind: 'task', chatId: chatOf, taskId: event.taskId }, chatHref(chatOf)) : null,
          runId: event.runId || null,
        }),
      ];
    }

    case 'subagent.ended': {
      const chatOf = activityChat(event.runId, event.sessionId);
      const failed = event.status !== 'completed';
      return [
        draft(event, {
          key: `subagent:${event.runId}:${event.toolUseId}`,
          kind: 'activity',
          priority: failed ? 'normal' : 'low',
          tone: failed ? 'bad' : 'info',
          title: event.title,
          body: event.description,
          href: chatOf ? (event.agentId ? detailHref({ kind: 'subagent', chatId: chatOf, agentId: event.agentId }, chatHref(chatOf)) : chatHref(chatOf)) : null,
          runId: event.runId || null,
        }),
      ];
    }

    case 'workflow.ended': {
      const chatOf = activityChat(event.runId, event.sessionId);
      const failed = event.status === 'failed';
      return [
        draft(event, {
          key: `workflow:${event.runId}:${event.workflowId}`,
          kind: 'activity',
          priority: failed ? 'normal' : 'low',
          tone: failed ? 'bad' : 'info',
          title: event.title,
          body: event.summary ?? '',
          // Only workflows the CLI ids as `wf_…` have agent transcripts to open, as on the workflow card
          href: chatOf ? (event.agentId && event.workflowId.startsWith('wf_') ? detailHref({ kind: 'workflow-agent', chatId: chatOf, workflowId: event.workflowId, agentId: event.agentId }, chatHref(chatOf)) : chatHref(chatOf)) : null,
          runId: event.runId || null,
        }),
      ];
    }

    default:
      return [];
  }
}

/**
 * Which existing notifications an event settles. A `waiting` one is over when its question is
 * answered, withdrawn, or its run is gone: the person no longer has anything to do about it.
 */
export function settlesWaiting(event: ClaudioEvent): ((notification: NotificationMatch) => boolean) | null {
  switch (event.type) {
    case 'permission.resolved':
      return (n) => n.key === `wait:${event.runId}:${event.permissionId}`;
    case 'run.ended':
    case 'run.removed':
      return (n) => n.kind === 'waiting' && n.runId === event.runId;
    default:
      return null;
  }
}
