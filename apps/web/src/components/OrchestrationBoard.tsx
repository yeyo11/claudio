import type { LimitWait, Orchestration, OrchestrationTaskState } from '@claudio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  Ban,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CirclePause,
  Clock,
  CircleX,
  CornerDownRight,
  GitFork,
  Hand,
  Hourglass,
  ListChecks,
  MessageSquare,
  RotateCcw,
  RefreshCcw,
  Send,
  SkipForward,
  Square,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { TFunction } from 'i18next';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api, keys } from '../api';
import { useDetailPanel } from '../lib/detail';
import { GuardChip } from './GuardControls';
import { attemptLabel, blockedBy, decisionsOn, waitingSummary, waitShownOnGraph, workflowEnded, workflowWait } from '../lib/orchestration-board';
import { durationBetween, formatCost } from '@claudio/ui/lib/format';
import { useClockTick } from '@claudio/ui/lib/motion';
import { canRerun, dependantsOf } from '../lib/orchestration-v2';
import { orchestrationProgress } from '../lib/orchestration-steps';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { healthReason } from '../lib/server-strings';
import { withoutKey } from '../lib/work-item-links';
import { ActivityTicker } from '@claudio/ui/components/ActivityTicker';
import { Collapsible, Tooltip } from '@claudio/ui/components/controls';
import { DecisionMark } from './DecisionMark';
import { WaitActions, WaitLine } from './WaitLine';
import { useProviderLabel } from '../lib/provider-status';
import { useConfirm } from '@claudio/ui/components/Dialog';
import { useLinkedWorkItem, WorkItemKeyLink } from './WorkItemKeyLink';
import { ICON_SM } from '@claudio/ui/components/icons';
import { HealthBadge } from './observe/Health';
import { motion, useReducedMotion } from '@claudio/ui/components/motion';
import { ProgressBar } from '@claudio/ui/components/ProgressBar';
import { Spinner } from '@claudio/ui/components/Spinner';
import { useToast } from '@claudio/ui/components/Toast';
import { RichText } from '@claudio/chat-ui/components/Transcript';
import { ErrorBox, Field, statusText } from '@claudio/ui/components/ui';
import { lostPlacement, PlacementMark, PlacementWhy, placedElsewhere, useLostWords } from './Placement';

/**
 * A status is always its icon and its word, never a colour alone. `held` is the synthesis waiting on
 * a decision, which no task status expresses.
 */
export type BoardStatus = Orchestration['status'] | OrchestrationTaskState['status'] | 'held';

const STATUS: Record<BoardStatus, { icon: LucideIcon; tone: string }> = {
  pending: { icon: CircleDashed, tone: 'muted' },
  running: { icon: CircleDashed, tone: 'active' },
  completed: { icon: CircleCheck, tone: 'ok' },
  failed: { icon: CircleX, tone: 'bad' },
  blocked: { icon: CirclePause, tone: 'warn' },
  skipped: { icon: Ban, tone: 'muted' },
  stopped: { icon: Square, tone: 'warn' },
  interrupted: { icon: Zap, tone: 'warn' },
  waiting: { icon: Hand, tone: 'warn' },
  held: { icon: Hourglass, tone: 'warn' },
};

/** The statuses the shared `common:status.*` names do not cover are the board's own: they say what a person is asked for. */
function statusLabel(status: BoardStatus, t: TFunction<'orchestration'>): string {
  switch (status) {
    case 'waiting':
      return t('board.status.waiting');
    case 'held':
      return t('board.status.held');
    case 'interrupted':
      return t('board.status.interrupted');
    default:
      return statusText(status);
  }
}

export function BoardStatusBadge({ status, title }: { status: BoardStatus; title?: string }) {
  const { t } = useTranslation('orchestration');
  const { icon: Icon, tone } = STATUS[status];
  const label = statusLabel(status, t);
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {status === 'running' ? <Spinner /> : <Icon {...ICON_SM} />}
      {label}
    </span>
  );
}

const DONE = new Set(['completed', 'failed', 'skipped', 'stopped', 'interrupted']);

/** A stage's head in the graph view: its name and its tasks as a segmented bar, "1 of 3 done, 1 failed". */
export function StageHead({ title, tasks }: { title: string; tasks: OrchestrationTaskState[] }) {
  const { t } = useTranslation('orchestration');
  const completed = tasks.filter((t) => t.status === 'completed').length;
  return (
    <div className="board-col-head">
      <h3 className="board-col-title">{title}</h3>
      <span className="count tnum" aria-hidden>
        {completed}/{tasks.length}
      </span>
      <ProgressBar counts={orchestrationProgress(tasks)} unit={t('board.tasksUnit')} className="board-col-progress" />
    </div>
  );
}

/** The chat a task works in is its home: the board is where a task is followed, the chat where it can be read. */
function chatPath(task: OrchestrationTaskState): string | null {
  return task.sessionId ? `/chats/${encodeURIComponent(task.sessionId)}` : null;
}

/** Why the last attempt failed, once the task has started the next one and the task itself no longer says. */
function usePreviousError(task: OrchestrationTaskState): string | null {
  const retrying = task.status === 'running' && task.attempts > 1 && task.sessionId;
  const { data } = useQuery({
    queryKey: ['task-executions', task.sessionId, task.attempts],
    queryFn: () => api.chatExecutions(task.sessionId ?? ''),
    enabled: Boolean(retrying),
  });
  if (!retrying) return null;
  return task.error ?? [...(data ?? [])].reverse().find((e) => e.error)?.error ?? null;
}

function HintForm({ orchId, task, onDone }: { orchId: string; task: OrchestrationTaskState; onDone: () => void }) {
  const { t } = useTranslation(['orchestration', 'common']);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState('');
  const send = useMutation({
    mutationFn: () => api.hintOrchestrationTask(orchId, task.id, { text: text.trim() }),
    onSuccess: (next) => {
      queryClient.setQueryData(keys.orchestration(orchId), next);
      toast.success(t('board.hintSent'), t('board.hintSentBody', { name: task.name || task.id }));
      onDone();
    },
  });
  return (
    <form
      className="stack-tight task-hint"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) send.mutate();
      }}
    >
      <Field label={t('board.hintLabel')} hint={t('board.hintExplained')}>
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('board.hintPlaceholder')} autoFocus />
      </Field>
      <ErrorBox error={send.error} />
      <div className="form-actions">
        <button type="submit" className="btn btn-small btn-primary" disabled={send.isPending || !text.trim()}>
          <Send {...ICON_SM} /> {send.isPending ? t('board.sending') : t('board.sendHint')}
        </button>
        <button type="button" className="btn btn-small" onClick={onDone} disabled={send.isPending}>
          {t('common:actions.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Stop waiting and Run now, quiet then plain, as the reference draws them at a waiting task's foot. */
function WaitWayOut({ orchId, moveId, quiet }: { orchId: string; moveId: string; quiet: string }) {
  return <WaitActions moveId={moveId} quiet={quiet} invalidate={[keys.orchestration(orchId)]} />;
}

/**
 * What a person can do to a task: the decisions a failed graph waits for, a re-run, a hint. The
 * buttons go on the card's foot line with its links; the hint form and any error open under the
 * card's body, where there is room for them.
 */
function useTaskActions(orch: Orchestration, task: OrchestrationTaskState): { buttons: ReactNode; panel: ReactNode } {
  const { t } = useTranslation('orchestration');
  const { t: tm } = useTranslation('mesh');
  const { t: tv } = useTranslation('orchestrationV2');
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [hinting, setHinting] = useState(false);
  const decisions = decisionsOn(orch, task);
  const decide = useMutation({
    mutationFn: (action: 'retry' | 'retry-clean' | 'skip') =>
      action === 'retry'
        ? api.retryOrchestrationTask(orch.id, task.id)
        : action === 'retry-clean'
          ? api.retryOrchestrationTaskClean(orch.id, task.id)
          : api.skipOrchestrationTask(orch.id, task.id),
    onSuccess: (next) => queryClient.setQueryData(keys.orchestration(orch.id), next),
  });
  // A finished graph starts over from a task, which retrying a failed one in a running graph does not
  const rerunnable = canRerun(orch);
  const rerun = useMutation({
    mutationFn: () => api.rerunOrchestrationTask(orch.id, task.id),
    onSuccess: (next) => queryClient.setQueryData(keys.orchestration(orch.id), next),
  });
  const name = task.name || task.id;
  // Its device went off mid-task (5.5 A): the way back is to run it here, from its base
  const lost = lostPlacement(task);
  const behind = orch.tasks.filter((t) => t.status === 'blocked').length;
  // The task itself is not counted among what depends on it
  const dependants = dependantsOf(orch.tasks, task.id).length - 1;

  const buttons = (
    <>
      {task.waiting && !waitShownOnGraph(orch) && <WaitWayOut orchId={orch.id} moveId={task.waiting.moveId} quiet="btn-quiet" />}
      {decisions.hint && !hinting && (
        <button type="button" className="btn btn-small btn-quiet" onClick={() => setHinting(true)}>
          <Send {...ICON_SM} /> {t('board.sendAHint')}
        </button>
      )}
      {decisions.skip && (
        <button
          type="button"
          className="btn btn-small btn-quiet"
          disabled={decide.isPending}
          onClick={() =>
            void confirm({
              title: t('board.skipTitle', { name }),
              // Not `behind` itself: 0 would read as plural, and the text is singular unless several branches are held
              body: t('board.skipBody', { count: behind > 1 ? 2 : 1 }),
              confirmLabel: t('board.skipConfirm'),
            }).then((ok) => {
              if (ok) decide.mutate('skip');
            })
          }
        >
          <SkipForward {...ICON_SM} /> {t('board.skip')}
        </button>
      )}
      {decisions.retryClean && (
        <button
          type="button"
          className="btn btn-small"
          disabled={decide.isPending}
          onClick={() =>
            void confirm({
              title: t('board.retryCleanTitle', { name }),
              body: t('board.retryCleanBody'),
              confirmLabel: t('board.retryClean'),
              danger: true,
            }).then((ok) => {
              if (ok) decide.mutate('retry-clean');
            })
          }
        >
          <RotateCcw {...ICON_SM} /> {t('board.retryClean')}
        </button>
      )}
      {rerunnable && (
        <button
          type="button"
          className="btn btn-small"
          disabled={rerun.isPending}
          onClick={() =>
            void confirm({
              title: tv('rerun.title', { name }),
              body: dependants > 0 ? tv('rerun.bodyWithDependants', { count: dependants }) : tv('rerun.bodyAlone'),
              confirmLabel: tv('rerun.confirm'),
              danger: true,
            }).then((ok) => {
              if (ok) rerun.mutate();
            })
          }
        >
          <RefreshCcw {...ICON_SM} /> {tv('rerun.button')}
        </button>
      )}
      {lost && !decisions.retry && (
        <button type="button" className="btn btn-small placement-retry-here" disabled={decide.isPending} onClick={() => decide.mutate('retry')}>
          <RotateCcw {...ICON_SM} /> {tm('placement.retryHere')}
        </button>
      )}
      {decisions.retry && (
        <Tooltip content={t('board.retryTitle')}>
          <button type="button" className="btn btn-small btn-primary" disabled={decide.isPending} onClick={() => decide.mutate('retry')}>
            <RotateCcw {...ICON_SM} /> {t('board.retry')}
          </button>
        </Tooltip>
      )}
    </>
  );
  const panel = (
    <>
      {hinting && decisions.hint && <HintForm orchId={orch.id} task={task} onDone={() => setHinting(false)} />}
      <ErrorBox error={decide.error ?? rerun.error} />
    </>
  );
  return { buttons, panel };
}

/** How long a task has taken, read again every second while it runs. */
export function TaskDuration({ task }: { task: OrchestrationTaskState }) {
  // Only a running task's duration moves; an hour between reads of a finished one costs nothing
  useClockTick(task.status === 'running' ? 1000 : 3_600_000);
  return <>{task.startedAt ? durationBetween(task.startedAt, task.endedAt) : ''}</>;
}

/** The task's name, which opens its chat beside the page when it has one: following a worker should not mean leaving the graph. */
function TaskName({ task, id, className, level: Heading }: { task: OrchestrationTaskState; id: string; className: string; level: 'h3' | 'h4' }) {
  const { t } = useTranslation('orchestration');
  const { open } = useDetailPanel();
  const item = useLinkedWorkItem(task.workItemId);
  const name = withoutKey(task.name || task.id, item?.key);
  const chatId = task.sessionId;
  return (
    <Heading id={id} className={className}>
      {item && (
        <>
          <WorkItemKeyLink item={item} />{' '}
        </>
      )}
      {chatId ? (
        <Tooltip content={t('board.openChatBeside')}>
          <button type="button" className="link-btn task-name-btn" onClick={() => open({ kind: 'chat', chatId })}>
            {name}
          </button>
        </Tooltip>
      ) : (
        name
      )}
    </Heading>
  );
}

function TaskCost({ task }: { task: OrchestrationTaskState }) {
  const { t } = useTranslation('orchestration');
  return <span title={t('board.costTitle')}>{formatCost(task.costUsd)}</span>;
}

/** The status a task is drawn in: one waiting for a reset keeps its place but looks like the held ones (warn), not like live work. */
/** A task whose turn completed but whose branch the integration left out: not done for the graph */
function notMerged(task: OrchestrationTaskState): boolean {
  return task.status === 'completed' && task.attention?.kind === 'merge-conflict';
}

function shownStatus(task: OrchestrationTaskState): OrchestrationTaskState['status'] {
  return task.status === 'running' && task.waiting ? 'blocked' : task.status;
}

/**
 * A task's badge. A task waiting for its provider's limit to reset is still `running` for the graph
 * (it keeps its place), but nothing works: the badge says "waiting" with the clock and never spins.
 */
function TaskStatusBadge({ task }: { task: OrchestrationTaskState }) {
  const { t } = useTranslation(['components', 'orchestration']);
  // Its turn completed, but its branch is not in the graph's: never drawn as done in ok
  if (notMerged(task))
    return (
      <span className="badge badge-warn">
        <CircleAlert {...ICON_SM} />
        {t('orchestration:board.badgeNotMerged')}
      </span>
    );
  if (task.status === 'running' && task.waiting)
    return (
      <span className="badge badge-warn">
        <Clock {...ICON_SM} />
        {t('limitWait.badge')}
      </span>
    );
  return <BoardStatusBadge status={task.status} />;
}

/** A task's state as a mark beside its name: the ring while it runs, a shape once it has an outcome. The word is in its status box. */
function TaskMark({ status, waiting = false, notMerged: left = false }: { status: OrchestrationTaskState['status']; waiting?: boolean; notMerged?: boolean }) {
  if (left)
    return (
      <span className="task-mark is-warn" aria-hidden>
        <CircleAlert size={12} strokeWidth={2.25} />
      </span>
    );
  if (status === 'running' && waiting)
    return (
      <span className="task-mark is-warn" aria-hidden>
        <Clock size={12} strokeWidth={2.25} />
      </span>
    );
  if (status === 'running') return <Spinner variant="ring" />;
  const { icon: Icon, tone } = STATUS[status];
  return (
    <span className={`task-mark is-${tone}`} aria-hidden>
      <Icon size={12} strokeWidth={2.25} />
    </span>
  );
}

/** The wait strip of a task: what holds it is the limit. */
function TaskWaitLine({ wait }: { wait: LimitWait }) {
  const { t } = useTranslation('components');
  return <WaitLine wait={wait} why={t('limitWait.why')} />;
}

/**
 * The one line that says where a task stands, in words: what a running worker is doing (its
 * command, in mono), how a finished one ended, what a blocked one waits for.
 */
function TaskStatusBox({ orch, task }: { orch: Orchestration; task: OrchestrationTaskState }) {
  const { t } = useTranslation(['orchestration', 'primitives', 'components', 'mesh']);
  const attempt = attemptLabel(orch, task);
  const lostWords = useLostWords();
  const behind = task.status === 'blocked' ? blockedBy(orch, task) : [];
  const providerLabel = useProviderLabel();
  switch (task.status) {
    case 'running':
      // Waiting for a reset is not live work: no ticker, no spinner, the clock and the hour
      if (task.waiting && waitShownOnGraph(orch))
        // A workflow's wait is its lead's: the hour and the way out are said once, over the tasks
        return (
          <div className="task-box is-warn">
            <Clock {...ICON_SM} />
            <span>{t('components:limitWait.title', { name: providerLabel(task.waiting.provider) })}</span>
          </div>
        );
      if (task.waiting) return <TaskWaitLine wait={task.waiting} />;
      return task.activity ? (
        <div className="task-box is-live">
          <ActivityTicker activity={task.activity} className="task-ticker" />
        </div>
      ) : (
        <div className="task-box is-live">
          <Spinner variant="dots" />
          <span className="shimmer">{t('primitives:activity.thinking')}</span>
        </div>
      );
    case 'completed':
      if (notMerged(task))
        return (
          <div className="task-box is-warn">
            <CircleAlert {...ICON_SM} />
            <span>{t('board.box.notMerged')}</span>
          </div>
        );
      return (
        <div className="task-box is-ok">
          <CircleCheck {...ICON_SM} />
          <span>{attempt ?? t('board.box.completed')}</span>
        </div>
      );
    case 'failed':
      return (
        <div className="task-box is-bad">
          <CircleAlert {...ICON_SM} />
          <div className="task-box-text">
            <span className="strong">{attempt ?? t('board.box.failed')}</span>
            {/* A refused commit is said once, whole, by the attention notice below */}
            {task.error && task.attention?.kind !== 'commit-refused' && <span className="task-box-detail">{task.error}</span>}
          </div>
        </div>
      );
    case 'blocked':
      return (
        <div className="task-box is-warn">
          <CirclePause {...ICON_SM} />
          <span>
            {t('board.blockedNote')}
            {behind.length > 0 && <> {t('board.cannotStart', { count: behind.length, names: behind.map((b) => b.name || b.id).join(', ') })}</>}
          </span>
        </div>
      );
    case 'skipped':
      return (
        <div className="task-box">
          <Ban {...ICON_SM} />
          <span>{t('board.givenUp')}</span>
        </div>
      );
    case 'stopped':
    case 'interrupted':
      return (
        <div className="task-box is-warn">
          {task.status === 'stopped' ? <Square {...ICON_SM} /> : <Zap {...ICON_SM} />}
          <span>{lostPlacement(task) ? lostWords(task.placement) : t(`board.box.${task.status}`)}</span>
        </div>
      );
    case 'pending':
      return (
        <div className="task-box">
          <CircleDashed {...ICON_SM} />
          <span>{t('board.box.pending')}</span>
        </div>
      );
  }
}

/** Everything a task says beyond its head line, the same in a stage's card and in a graph node. */
function TaskBody({ orch, task, inspected, onInspect }: { orch: Orchestration; task: OrchestrationTaskState; inspected: boolean; onInspect?: () => void }) {
  const { t } = useTranslation('orchestration');
  const previousError = usePreviousError(task);
  const chat = chatPath(task);
  const finished = DONE.has(task.status);
  const actions = useTaskActions(orch, task);
  return (
    <>
      <TaskStatusBox orch={orch} task={task} />
      {task.status === 'running' && task.health && task.health.level !== 'ok' && (
        <div className="stack-tight">
          <HealthBadge health={task.health} />
          <div className="small">{healthReason(task.health)}</div>
        </div>
      )}
      {previousError && (
        <div className="alert alert-warn small">
          <CircleAlert className="alert-icon" {...ICON_SM} />
          <div className="alert-body">
            <span className="strong">{t('board.previousFailed')}</span> {previousError}
          </div>
        </div>
      )}
      {/* A lost placement says it above, in the person's words and as the warning it is */}
      {task.error && task.status !== 'running' && task.status !== 'failed' && !lostPlacement(task) && (
        <div className="alert alert-bad small">
          <CircleAlert className="alert-icon" {...ICON_SM} />
          <div className="alert-body">{task.error}</div>
        </div>
      )}
      {/* Its turn ended, but its work is not in: the hooks refused Claudio's commit, or its branch did not merge */}
      {task.attention && (
        <div className="alert alert-warn small" role="status">
          <CircleAlert className="alert-icon" {...ICON_SM} />
          <div className="alert-body stack-tight">
            <span className="strong">{t(task.attention.kind === 'commit-refused' ? 'board.attentionCommitRefused' : 'board.attentionMergeConflict')}</span>
            {/* The paths in a conflict are said in the page's words; what the hooks or git said is their own output, quoted as a literal */}
            {task.attention.kind === 'merge-conflict' && (task.attention.paths?.length ?? 0) > 0 ? (
              <span>
                {t('board.attentionPaths', { count: task.attention.paths?.length ?? 0 })}{' '}
                {task.attention.paths?.map((path, i) => (
                  <span key={path}>
                    {i > 0 && ', '}
                    <code className="mono break">{path}</code>
                  </span>
                ))}
              </span>
            ) : (
              <code className="mono break task-attention-output">{task.attention.message}</code>
            )}
          </div>
        </div>
      )}
      {placedElsewhere(task) && <PlacementWhy placement={task.placement} />}
      <Collapsible className="fold" title={t('board.prompt')}>
        <div className="prose small">{task.prompt}</div>
      </Collapsible>
      {task.result && (
        <Collapsible className="fold" title={t('board.result')}>
          <RichText text={task.result} />
        </Collapsible>
      )}
      {actions.panel}
      <div className="task-foot">
        <span className="task-foot-facts">
          <span className="badge task-id">{task.id}</span>
          {(task.dependsOn?.length ?? 0) > 0 && (
            <span className="meta-icon">
              <CornerDownRight size={12} strokeWidth={1.75} aria-hidden /> {t('board.after', { deps: task.dependsOn?.join(', ') })}
            </span>
          )}
          {task.model && <span className="mono">{task.model}</span>}
          <GuardChip count={task.guardBlocks} chatId={task.sessionId} />
          {/* The branch is how the work is found afterwards, so it is worth the space */}
          {task.branch && (
            <span className="mono ellipsis" title={task.worktree ?? undefined}>
              {task.branch}
            </span>
          )}
        </span>
        <div className="task-actions">
          {actions.buttons}
          {onInspect && task.status !== 'pending' && task.status !== 'blocked' && (
            <button type="button" className="btn btn-small btn-quiet" aria-pressed={inspected} onClick={onInspect}>
              <ListChecks {...ICON_SM} /> {t('board.work')}
            </button>
          )}
          {chat && finished && (
            <Tooltip content={t('board.forkTitle')}>
              <Link to={chat} className="btn btn-small btn-quiet">
                <GitFork {...ICON_SM} /> {t('board.fork')}
              </Link>
            </Tooltip>
          )}
          {chat && (
            <Link to={chat} className="btn btn-small">
              <MessageSquare {...ICON_SM} /> {t('board.openChat')}
            </Link>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * A task as a node of the graph view. It fills as it goes — a live stripe while it runs, full once
 * it has an outcome — so a wide graph can be read at a glance before a word of it is.
 */
export function TaskCard({
  orch,
  task,
  inspected = false,
  onInspect,
}: {
  orch: Orchestration;
  task: OrchestrationTaskState;
  /** Its work is open under the board */
  inspected?: boolean;
  onInspect?: () => void;
}) {
  const reduced = useReducedMotion();
  const titleId = useId();
  const shown = shownStatus(task);
  return (
    // Keyed on status so a task visibly settles into its new state when it changes
    <motion.article
      key={task.status}
      className={`board-task status-${shown}${notMerged(task) ? ' is-not-merged' : ''}`}
      aria-labelledby={titleId}
      initial={reduced ? false : { opacity: 0.4, scale: 0.98 }}
      // Fading a skipped task would drop its muted text below the contrast the badge needs
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.3 }}
    >
      <span className="board-task-fill" aria-hidden />
      <div className="board-task-head">
        <TaskStatusBadge task={task} />
        {placedElsewhere(task) && <PlacementMark placement={task.placement} />}
        <span className="muted small tnum board-task-facts">
          <TaskDuration task={task} />
          {task.costUsd > 0 && (
            <>
              {task.startedAt ? ' · ' : ''}
              <TaskCost task={task} />
            </>
          )}
        </span>
      </div>
      <TaskName task={task} id={titleId} className="board-task-name" level="h4" />
      <TaskBody orch={orch} task={task} inspected={inspected} onInspect={onInspect} />
    </motion.article>
  );
}

/**
 * A task's state in the one line a phone's summary card has for it: what a running worker is doing,
 * else how it ended or what it waits for, in its status colour and always in words.
 */
function TaskSummaryLine({ orch, task }: { orch: Orchestration; task: OrchestrationTaskState }) {
  const { t } = useTranslation(['orchestration', 'primitives', 'components', 'mesh']);
  const attempt = attemptLabel(orch, task);
  const lostWords = useLostWords();
  const providerLabel = useProviderLabel();
  if (task.status === 'running' && task.waiting) return <span className="task-row-summary is-warn">{t('components:limitWait.title', { name: providerLabel(task.waiting.provider) })}</span>;
  if (task.status === 'running')
    return task.activity ? (
      <ActivityTicker activity={task.activity} showElapsed={false} className="task-row-summary is-live" />
    ) : (
      <span className="task-row-summary shimmer">{t('primitives:activity.thinking')}</span>
    );
  let tone = 'muted';
  let text = t('board.box.pending');
  switch (task.status) {
    case 'completed':
      tone = notMerged(task) ? 'warn' : 'ok';
      text = notMerged(task) ? t('board.box.notMerged') : (attempt ?? t('board.box.completed'));
      break;
    case 'failed':
      tone = 'bad';
      text = attempt ?? t('board.box.failed');
      break;
    case 'blocked':
      tone = 'warn';
      text = t('board.summary.blocked');
      break;
    case 'skipped':
      text = t('board.summary.skipped');
      break;
    case 'stopped':
    case 'interrupted':
      tone = 'warn';
      text = lostPlacement(task) ? lostWords(task.placement) : t(`board.box.${task.status}`);
      break;
  }
  // A device's loss says why in a sentence: it wraps on a phone, where the line is the only place it is read
  const long = lostPlacement(task);
  return <span className={`task-row-summary is-${tone}${long ? ' is-wrap' : ''}`}>{text}</span>;
}

/**
 * A task as a card of the selected stage: its mark, name and numbers on one line, the box that says
 * what it is doing, then what a graph node says. The stage's most active task takes the page's
 * energy border (`energy`); any other running one takes the live rail.
 *
 * On a phone every other task is one line, as the reference draws it: its name, where it stands and
 * its numbers. Its box, its prompt and its actions open under it from the chevron.
 */
export function TaskRow({
  orch,
  task,
  inspected = false,
  onInspect,
  energy = false,
}: {
  orch: Orchestration;
  task: OrchestrationTaskState;
  inspected?: boolean;
  onInspect?: () => void;
  energy?: boolean;
}) {
  const { t } = useTranslation('orchestration');
  const titleId = useId();
  const shown = shownStatus(task);
  const bodyId = useId();
  const narrow = useMediaQuery(NARROW);
  const [open, setOpen] = useState(false);
  const summary = narrow && !energy;
  // Waiting for a reset is not live work: no rail, no energy border
  const live = task.waiting ? '' : energy ? 'live-energy' : task.status === 'running' ? 'live-rail' : '';
  const facts = (
    <span className="task-row-facts tnum small muted">
      <TaskDuration task={task} />
      {task.costUsd > 0 && (
        <>
          {task.startedAt ? ' · ' : ''}
          <TaskCost task={task} />
        </>
      )}
    </span>
  );
  return (
    <li className="task-row-item">
      <article className={`task-row status-${shown} ${live} ${summary ? 'is-summary' : ''}`.replace(/\s+/g, ' ').trim()} aria-labelledby={titleId}>
        <div className="task-row-head">
          <TaskMark status={task.status} waiting={Boolean(task.waiting)} notMerged={notMerged(task)} />
          {summary ? (
            <div className="task-row-title">
              <TaskName task={task} id={titleId} className="task-row-name" level="h3" />
              <TaskSummaryLine orch={orch} task={task} />
            </div>
          ) : (
            <TaskName task={task} id={titleId} className="task-row-name" level="h3" />
          )}
          <DecisionMark subjectKind="task" subjectId={task.id} />
          {placedElsewhere(task) && <PlacementMark placement={task.placement} />}
          {facts}
          {summary && (
            <button
              type="button"
              className="icon-btn task-row-toggle"
              aria-expanded={open}
              aria-controls={open ? bodyId : undefined}
              aria-label={t('board.taskDetails', { name: task.name || task.id })}
              onClick={() => setOpen((value) => !value)}
            >
              <ChevronDown {...ICON_SM} />
            </button>
          )}
        </div>
        {summary ? (
          open && (
            <div id={bodyId} className="task-row-body">
              <TaskBody orch={orch} task={task} inspected={inspected} onInspect={onInspect} />
            </div>
          )
        ) : (
          <TaskBody orch={orch} task={task} inspected={inspected} onInspect={onInspect} />
        )}
      </article>
    </li>
  );
}

/** What an orchestration in `waiting` asks of the person looking at it, and what is held until then. */
export function WaitingNotice({ orch }: { orch: Orchestration }) {
  const { t } = useTranslation('orchestration');
  const waiting = waitingSummary(orch);
  if (!waiting) return null;
  const { failed, stopped, blocked } = waiting;
  const held = orch.worktree && orch.synthesize ? t('board.heldBoth') : orch.synthesize ? t('board.heldSynthesis') : orch.worktree ? t('board.heldIntegration') : null;
  const names = (list: OrchestrationTaskState[]) => list.map((f) => f.name || f.id).join(', ');
  const behind = failed.length + stopped.length;
  const said = [
    ...(failed.length > 0 ? [t('board.failedForGood', { count: failed.length, names: names(failed) })] : []),
    ...(stopped.length > 0 ? [t('board.stoppedTasks', { count: stopped.length, names: names(stopped) })] : []),
  ].join(t('board.andJoin'));
  return (
    <div className="alert alert-warn alert-big" role="status">
      <Hand className="alert-icon" {...ICON_SM} />
      <div className="alert-body stack-tight">
        <div className="strong">{t('board.waitingTitle')}</div>
        <div className="small">
          {said}
          {blocked.length > 0 && ` ${behind === 1 ? t('board.blockedBehindIt', { count: blocked.length }) : t('board.blockedBehindThem', { count: blocked.length })}`}.
          {held && ` ${held}`} {t('board.decide')}
        </div>
      </div>
    </div>
  );
}

/**
 * A workflow held at a usage limit, said once for the whole graph: its one lead runs every task, so
 * the wait, its hour and stopping it are the graph's. Warn and still, as every wait.
 */
export function WorkflowWaitNotice({ orch }: { orch: Orchestration }) {
  const { t } = useTranslation(['orchestration', 'components']);
  const wait = workflowWait(orch);
  if (!wait) return null;
  return (
    <WaitLine
      wait={wait}
      why={t('board.workflowWaitWhy')}
      action={
        <span className="wait-line-go">
          <WaitWayOut orchId={orch.id} moveId={wait.moveId} quiet="btn-quiet" />
        </span>
      }
    />
  );
}

/**
 * The steps of a graph that are no task (the integration, the verification fix, the synthesis) held
 * at a usage limit: the server serves them as `stepWaits`, and each is one wait line with the same
 * two ways out as a task's. The review gate's reviewers say theirs on the gate's own card.
 */
export function StepWaitNotice({ orch }: { orch: Orchestration }) {
  const { t } = useTranslation('orchestration');
  const steps = (orch.stepWaits ?? []).filter((step) => step.role === 'integration' || step.role === 'verification' || step.role === 'synthesis');
  if (steps.length === 0) return null;
  return (
    <>
      {steps.map((step) => (
        <WaitLine
          key={step.moveId}
          wait={step}
          why={t('board.stepWaitWhy', { step: t(step.role === 'integration' ? 'board.stepWaitIntegration' : step.role === 'verification' ? 'board.stepWaitVerification' : 'board.stepWaitSynthesis') })}
          actions={<WaitWayOut orchId={orch.id} moveId={step.moveId} quiet="btn-quiet" />}
        />
      ))}
    </>
  );
}

/**
 * Why a workflow ended without finishing, at the top of the page: its tasks say what each of them
 * reached, and this says what took the run down, in the server's words, and that a resume keeps
 * what finished.
 */
export function WorkflowEndedNotice({ orch }: { orch: Orchestration }) {
  const { t } = useTranslation('orchestration');
  const ended = workflowEnded(orch);
  if (!ended) return null;
  const Icon = ended.tone === 'bad' ? CircleX : Square;
  return (
    <div className={ended.tone === 'bad' ? 'alert alert-bad' : 'alert alert-warn'} role={ended.tone === 'bad' ? 'alert' : 'status'}>
      <Icon className="alert-icon" {...ICON_SM} />
      <div className="alert-body stack-tight">
        <div className="strong">{ended.tone === 'bad' ? t('board.workflowFailedTitle') : t('board.workflowStoppedTitle')}</div>
        <div className="small break">{ended.error}</div>
        <div className="small">{t('board.workflowResumeHint')}</div>
      </div>
    </div>
  );
}
