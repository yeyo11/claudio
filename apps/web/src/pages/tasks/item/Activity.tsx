import type { FlowRun, WorkItemComment, WorkItemDetail, WorkItemHistoryEntry, WorkItemPriority, WorkItemStatus, WorkItemType } from '@claudio/shared';
import { ArrowRight, ArrowUp, Check, GitPullRequest, Hourglass, Link2, MessageSquare, Pencil, Play, Plus, RotateCcw, type LucideIcon } from 'lucide-react';
import { Suspense, useState, type FormEvent } from 'react';
import { LazyMarkdown as Markdown } from '@claudio/ui/components/LazyMarkdown';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useWorkItemRuns } from '../../../api';
import { MemberWord } from '@claudio/ui/components/marks';
import { Segmented } from '@claudio/ui/components/ui';
import { formatDateTime, timeAgo } from '@claudio/ui/lib/format';
import { columnMeta, priorityMeta } from '../../../lib/work-items';
import { RoleAvatar, useRoleName } from '../../team/RoleAvatar';
import { AgentMark } from './Criteria';
import { useReadOnly } from '../board/shared';
import { usePersonName, type ItemActions } from './hooks';
import { activityOf, causeLine, historyLine, historyPullRequestHost, isAssignee as isAssigneeValue, shortId, type ActivityFilter, type HistoryLine } from './model';
import { assigneesIn, PersonFace, useActorName } from './people';
import { useAssigneesName } from './fields';
import { RunStatusBadge, useFailureReason } from './RunParts';
import { commentRun, failureCommentRun, retriesOf, runStep } from './runs';


const HISTORY_ICON: Record<HistoryLine['icon'], LucideIcon> = {
  created: Plus,
  forward: ArrowRight,
  start: Play,
  done: Check,
  check: Check,
  edit: Pencil,
  relation: Link2,
  link: MessageSquare,
  wait: Hourglass,
  pr: GitPullRequest,
};

function HistoryItem({ entry }: { entry: WorkItemHistoryEntry }) {
  const { t } = useTranslation('workItem');
  const { t: tt } = useTranslation('tasks');
  const actor = useActorName()(entry.actor);
  const assigneesName = useAssigneesName();
  const line = historyLine(entry);
  // Whom it was assigned to: the person here, another member, or the whole list of a shared item
  const person = entry.change === 'assignee' ? assigneesName(isAssigneeValue(entry.to) ? [entry.to] : []) : assigneesName(assigneesIn(entry.to));
  // Columns, types and priorities travel as ids; the page says them in its language
  const word = (name: string, value: string): string => {
    if (entry.change === 'status') return tt(columnMeta(value as WorkItemStatus).label);
    if (entry.change === 'type') return tt(`type.${value as WorkItemType}`);
    if (entry.change === 'priority' && name === 'to') return tt(priorityMeta(value as WorkItemPriority).label);
    return value;
  };
  const values = Object.fromEntries(Object.entries({ ...line.values, person }).map(([name, value]) => [name, word(name, value)]));
  const cause = causeLine(entry.cause, historyPullRequestHost(entry));
  const who = (
    <>
      {actor.name}
      {actor.kind === 'person' && !actor.me && (
        <>
          {' '}
          <MemberWord />
        </>
      )}
    </>
  );
  const Icon = HISTORY_ICON[line.icon];
  // The keys are checked against the English file where the model builds them (HistoryKey,
  // CauseKey); a union of them with a bag of values is more than t's overloads resolve
  const say = t as unknown as (key: string, values: Record<string, string>) => string;
  return (
    <li className="history-entry">
      <span className="history-icon" aria-hidden>
        <span>
          <Icon size={11} strokeWidth={2} />
        </span>
      </span>
      <span className="history-text">
        <span>
          {say(line.key, values)}
          {line.strong && (
            <>
              {' '}
              <b>{values[line.strong]}</b>
            </>
          )}
        </span>
        <span className="history-cause">
          {who}
          {cause && ` · ${say(cause.key, cause.values)}`}
        </span>
      </span>
      <time dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)}>
        {timeAgo(entry.createdAt)}
      </time>
    </li>
  );
}

/**
 * A run a person started, as a history entry the core does not write: a retry of a failed run
 * ("Verification retried · yeyo · QA started chat 7c2e01"), or a waiting card started when the flow
 * was switched on ("Refinement started · yeyo · …"); queued while no chat has started yet.
 */
function RetryItem({ run, person }: { run: FlowRun; person: string }) {
  const { t } = useTranslation('workItem');
  const roleName = useRoleName();
  const role = roleName(run.role);
  const what = run.chatId ? t('run.retriedChat', { role, chat: shortId(run.chatId) }) : t('run.retriedQueued', { role });
  return (
    <li className="history-entry">
      <span className="history-icon" aria-hidden>
        <span>
          <RotateCcw size={11} strokeWidth={2} />
        </span>
      </span>
      <span className="history-text">
        <span>{run.retryOf === null && run.queuedBy === 'person' ? t(`run.startedWaiting.${runStep(run)}`) : t(`run.retried.${runStep(run)}`)}</span>
        <span className="history-cause">
          {person} · {what}
        </span>
      </span>
      <time dateTime={run.queuedAt} title={formatDateTime(run.queuedAt)}>
        {timeAgo(run.queuedAt)}
      </time>
    </li>
  );
}

/**
 * The comment the core writes when a run fails is English ("This verification run failed and moved
 * nothing: …"): drawn from the run instead, in the person's words, with the way to its chat.
 */
function FailureText({ run, column }: { run: FlowRun; column: WorkItemStatus }) {
  const { t } = useTranslation('workItem');
  const { t: tt } = useTranslation('tasks');
  const reason = useFailureReason()(run);
  return (
    <p>
      {t(`run.failedHead.${runStep(run)}`)} {reason} {t('run.stays', { column: tt(columnMeta(column).label) })}{' '}
      {run.chatId && (
        <Link to={`/chats/${run.chatId}`} className="comment-run-chat">
          {t('run.seeChat')}
        </Link>
      )}
    </p>
  );
}

function CommentItem({ comment, runs }: { comment: WorkItemComment; runs: readonly FlowRun[] }) {
  const { t } = useTranslation('workItem');
  const roleName = useRoleName();
  const agent = comment.author.kind !== 'person';
  const author = useActorName()(comment.author);
  const role = comment.author.kind === 'agent' ? comment.author.role : null;
  const chat = comment.source?.chatId;
  // A flow run's comment names its run and how it ended; the agent's name already says who wrote it
  const run = commentRun(comment, runs);
  const failure = failureCommentRun(comment, runs);
  return (
    <li className={`comment ${agent ? 'agent' : ''}`.trim()}>
      {role ? <RoleAvatar role={role} /> : agent ? <AgentMark size={28} label={t('actor.agent')} /> : <PersonFace view={author} size={28} />}
      <div className="comment-body">
        <div className="comment-head">
          <b>{agent ? (role ? roleName(role) : t('actor.agent')) : author.name}</b>
          {!agent && !author.me && <MemberWord />}
          {run && run.state === 'ended' && <RunStatusBadge run={run} />}
          {agent && chat && <span className="small muted">{run ? `${t('run.flowRun')} · ${t('link.chat', { id: shortId(chat) })}` : t('link.chat', { id: shortId(chat) })}</span>}
          <time dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
            {timeAgo(comment.createdAt)}
          </time>
        </div>
        <div className="comment-text">
          {failure ? (
            <FailureText run={failure} column={failure.column} />
          ) : (
            <Suspense fallback={<p>{comment.body}</p>}>
              <Markdown text={comment.body} />
            </Suspense>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * The item's flow runs, which tell its flow comments, and the runs a person started among them, which are
 * history of their own. Read for every item, as its links read them: a run that failed before its
 * chat started leaves no link, yet its comment is one of the flow's.
 */
export function useItemRuns(item: Pick<WorkItemDetail, 'id' | 'links' | 'projectId'>): { runs: FlowRun[]; retries: FlowRun[] } {
  const runs = useWorkItemRuns(item.id).data ?? [];
  return { runs, retries: retriesOf(runs) };
}

/** The box a comment is written in; Ctrl/⌘ + Enter sends it as well as the button. */
export function CommentBox({ actions, compact = false }: { actions: ItemActions; compact?: boolean }) {
  const { t } = useTranslation('workItem');
  const [body, setBody] = useState('');
  const readOnly = useReadOnly() !== null;
  const send = (e?: FormEvent) => {
    e?.preventDefault();
    const text = body.trim();
    if (!text || actions.comment.isPending) return;
    actions.comment.mutate(text, { onSuccess: () => setBody('') });
  };
  // A comment on an item that takes no writes now would be refused: the page's line says why
  if (readOnly) return null;
  return (
    <form className={`comment-box ${compact ? 'is-compact' : ''}`.trim()} onSubmit={send} aria-label={t('activity.write')}>
      <label className="comment-field">
        {compact && <MessageSquare size={16} strokeWidth={1.75} aria-hidden />}
        <textarea
          rows={compact ? 1 : 2}
          value={body}
          aria-label={t('activity.write')}
          placeholder={t('activity.placeholder')}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send();
          }}
        />
      </label>
      <button type="submit" className={compact ? 'btn comment-send' : 'btn btn-small'} aria-label={t('activity.send')} disabled={!body.trim() || actions.comment.isPending}>
        {compact ? <ArrowUp size={18} strokeWidth={1.75} aria-hidden /> : t('activity.send')}
      </button>
    </form>
  );
}

/**
 * Comments by the person and by agents, interleaved with the history the store wrote, oldest
 * first: an automatic move names its cause. A segmented control narrows it to either.
 */
export function Activity({ item, actions, compact = false }: { item: WorkItemDetail; actions: ItemActions; compact?: boolean }) {
  const person = usePersonName();
  const { t } = useTranslation('workItem');
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const { runs, retries } = useItemRuns(item);
  const entries = activityOf(item.history, item.comments, filter, retries);
  return (
    <section className="workitem-section workitem-activity" aria-labelledby={`activity-${item.id}`}>
      <div className={compact ? 'workitem-section-head is-bare' : 'workitem-section-head'}>
        <h2 id={`activity-${item.id}`} className={compact ? 'sr-only' : 'workitem-h2 grow'}>
          {t('activity.title')}
        </h2>
        {/* On a phone the section's own tab already says what it holds, as the prototype draws it */}
        {!compact && (
          <Segmented<ActivityFilter>
            label={t('activity.filter')}
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: t('activity.all') },
              {
                value: 'comments',
                label: (
                  <>
                    {t('activity.comments')} <span className="segment-count">{item.comments.length}</span>
                  </>
                ),
              },
              {
                value: 'history',
                label: (
                  <>
                    {t('activity.history')} <span className="segment-count">{item.history.length + retries.length}</span>
                  </>
                ),
              },
            ]}
          />
        )}
      </div>
      {entries.length === 0 ? (
        <p className="muted small workitem-none">{filter === 'comments' ? t('activity.noComments') : t('activity.none')}</p>
      ) : (
        <ol className="activity">
          {entries.map((entry) =>
            entry.kind === 'history' ? (
              <HistoryItem key={entry.entry.id} entry={entry.entry} />
            ) : entry.kind === 'retry' ? (
              <RetryItem key={`retry-${entry.run.id}`} run={entry.run} person={person} />
            ) : (
              <CommentItem key={entry.comment.id} comment={entry.comment} runs={runs} />
            ),
          )}
        </ol>
      )}
      {!compact && <CommentBox actions={actions} />}
    </section>
  );
}
