import type { JournalEntry, WorkItemActor } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BookText, Check, CircleCheck, GitCommitVertical, Hourglass, Replace, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { keys } from '../../../api';
import { Collapsible } from '@claudio/ui/components/controls';
import { useConfirm } from '@claudio/ui/components/Dialog';
import { ICON_SM, Monogram } from '@claudio/ui/components/icons';
import { MemberWord, PersonMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { formatDate, formatDateTime, formatHour, formatList, formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { meshProjectKeys, meshProjectsApi, useMemberName } from '../../../lib/api/mesh-projects';
import { sharingKeys } from '../../../lib/api/sharing';
import { usePersonName } from '../../tasks/item/hooks';
import { RoleAvatar, useRoleName } from '../../team/RoleAvatar';

/*
 * A decision of the journal as the team reads it (decisions 9.1 C, 9.2 C, 9.3 B, 9.6 in
 * docs/design-system/mesh-previews/decisions.md): MADR's reading order folded to title and what was
 * decided, its status always as a word with its icon, the decisions it replaced folded under it, and
 * on a proposal the ways forward: approve, withdraw, or propose another that replaces it.
 */

export interface ActorView {
  name: string;
  /** The person using Claudio here */
  me: boolean;
  /** Another member of a shared project */
  member: boolean;
  person: string | null;
  role: string | null;
}

/** Who an actor is, as the journal names them: the person here, a member by name, or an agent by its role */
export function useActorView(): (actor: WorkItemActor) => ActorView {
  const { t } = useTranslation('mesh');
  const memberName = useMemberName();
  const roleName = useRoleName();
  const myName = usePersonName();
  return (actor) => {
    if (actor.kind === 'agent') return { name: actor.role ? roleName(actor.role) : t('memory.agent'), me: false, member: false, person: actor.person ?? null, role: actor.role ?? null };
    if (actor.person) return { name: memberName(actor.person) ?? t('memory.someMember'), me: false, member: true, person: actor.person, role: null };
    return { name: myName, me: true, member: false, person: null, role: null };
  };
}

/**
 * Who wrote it, as the journal's other entries say it: a role by its avatar, the person here by their
 * monogram and "You", another member by their round mark (X2) with "· member"
 */
function AuthorLine({ entry }: { entry: JournalEntry }) {
  const { t } = useTranslation('home');
  const view = useActorView()(entry.author);
  return (
    <span className="decision-author">
      {view.role ? (
        <RoleAvatar role={view.role} size="sm" />
      ) : view.me ? (
        <Monogram name={view.name} size={22} />
      ) : (
        <PersonMark person={view.person ?? ''} name={view.name} size={22} />
      )}
      <span className="ellipsis">{view.me ? t('memoryTab.journal.you') : view.name}</span>
      {view.member && <MemberWord />}
    </span>
  );
}

/** The status, always a word with its icon: approved (ok), waiting for approvals (idle), withdrawn (neutral) */
export function DecisionStatus({ entry }: { entry: JournalEntry }) {
  const { t } = useTranslation('mesh');
  const actor = useActorView();
  const names = (list: WorkItemActor[]) => formatList(list.map((a) => (actor(a).me ? t('memory.you') : actor(a).name)));
  if (entry.status === 'withdrawn' && entry.withdrawal)
    return (
      <p className="decision-status small muted">
        <Undo2 {...ICON_SM} />
        <span className="strong">{t('memory.status.withdrawn')}</span>
        <span>{t('memory.withdrawnBy', { name: actor(entry.withdrawal.by).me ? t('memory.you') : actor(entry.withdrawal.by).name, when: formatDate(entry.withdrawal.at) })}</span>
      </p>
    );
  if (entry.status === 'proposed') {
    const missing = Math.max(entry.approvalsNeeded - entry.approvals.length, 0);
    const author = actor(entry.author);
    return (
      <p className="decision-status small">
        <span className="badge badge-idle decision-missing">
          <Hourglass size={11} strokeWidth={2} aria-hidden />
          {t('memory.missing', { count: missing, n: formatNumber(missing) })}
        </span>
        <span className="muted tnum">
          {t('memory.progress', { have: formatNumber(entry.approvals.length), need: formatNumber(entry.approvalsNeeded) })}
          {' · '}
          {author.me ? t('memory.proposedByYou', { when: timeAgo(entry.createdAt) }) : t('memory.proposedBy', { name: author.name, when: timeAgo(entry.createdAt) })}
        </span>
      </p>
    );
  }
  if (entry.approvals.length === 0) return null;
  const last = entry.approvals[entry.approvals.length - 1];
  return (
    <p className="decision-status small">
      <span className="text-ok decision-ok">
        <CircleCheck {...ICON_SM} />
        {t('memory.status.approved')}
      </span>
      <span className="muted">{t('memory.approvedBy', { names: names(entry.approvals.map((a) => a.by)), when: last ? formatDate(last.at) : '' })}</span>
    </p>
  );
}

/** Approve and withdraw, with what each answers; shared by the card and For you */
export function useEntryActions(entry: JournalEntry) {
  const { t } = useTranslation('mesh');
  const queryClient = useQueryClient();
  const toast = useToast();
  const settle = () => {
    void queryClient.invalidateQueries({ queryKey: keys.journal(entry.projectId) });
    void queryClient.invalidateQueries({ queryKey: meshProjectKeys.forYou });
    void queryClient.invalidateQueries({ queryKey: sharingKeys.approval(entry.projectId) });
  };
  const approve = useMutation({
    mutationFn: () => meshProjectsApi.approveEntry(entry.id),
    onSuccess: (next) => {
      settle();
      toast.success(next.status === 'approved' ? t('memory.approvedNow') : t('memory.approvedWaits'));
    },
    onError: (error) => toast.error(t('memory.approveFailed'), error),
  });
  const withdraw = useMutation({
    mutationFn: () => meshProjectsApi.withdrawEntry(entry.id),
    onSuccess: () => {
      settle();
      toast.success(t('memory.withdrawn'));
    },
    onError: (error) => toast.error(t('memory.withdrawFailed'), error),
  });
  return { approve, withdraw, busy: approve.isPending || withdraw.isPending };
}

/** Approve, Withdraw (any member who writes, 9.6) and, on a binding decision, propose one that replaces it */
function DecisionActions({ entry, onSupersede }: { entry: JournalEntry; onSupersede?: ((entry: JournalEntry) => void) | undefined }) {
  const { t } = useTranslation('mesh');
  const confirm = useConfirm();
  const { approve, withdraw, busy } = useEntryActions(entry);
  const replaceable = entry.kind === 'decision' && entry.status === 'approved' && onSupersede;
  if (!entry.mayApprove && !entry.mayWithdraw && !replaceable) return null;
  return (
    <div className="decision-actions">
      {entry.mayApprove && (
        <button type="button" className="btn btn-small decision-approve" disabled={busy} onClick={() => approve.mutate()}>
          <Check {...ICON_SM} />
          {t('memory.approve')}
        </button>
      )}
      {entry.mayWithdraw && (
        <button
          type="button"
          className="btn btn-small btn-quiet decision-withdraw"
          disabled={busy}
          onClick={() =>
            void confirm({ title: t('memory.withdrawTitle'), body: t('memory.withdrawBody'), confirmLabel: t('memory.withdraw'), danger: true }).then((ok) => ok && withdraw.mutate())
          }
        >
          <Undo2 {...ICON_SM} />
          {t('memory.withdraw')}
        </button>
      )}
      {replaceable && (
        <button type="button" className="btn btn-small btn-quiet decision-supersede" onClick={() => onSupersede(entry)}>
          <Replace {...ICON_SM} />
          {entry.sharedId ? t('memory.supersede') : t('memory.supersedeLocal')}
        </button>
      )}
      {entry.status === 'proposed' && !entry.mayApprove && entry.approvals.length < entry.approvalsNeeded && <span className="small muted">{t('memory.waitsForOthers')}</span>}
    </div>
  );
}

/** The title an entry goes by: its decision's, else its first line */
export const entryTitle = (entry: Pick<JournalEntry, 'decision' | 'text'>): string => entry.decision?.title || entry.text.split('\n')[0] || entry.text;

/**
 * One decision (or a proposed memory entry): kind, title, what was decided, a fold with its context
 * and the options it rejected, its status, the decisions it replaced folded under it (9.3 B), and
 * its actions.
 */
export function DecisionCard({
  entry,
  replaced = [],
  onSupersede,
  className = '',
  compact = false,
  time = 'ago',
  cause,
  phoneCard = false,
}: {
  entry: JournalEntry;
  replaced?: readonly JournalEntry[];
  onSupersede?: ((entry: JournalEntry) => void) | undefined;
  className?: string;
  /** On the timeline (9.1 C): the title and its status, with what was decided inside the fold */
  compact?: boolean;
  /** Under a day's heading the hour says when; elsewhere, how long ago, as the journal's other entries */
  time?: 'hour' | 'ago';
  /** On the desktop timeline: who wrote it, in the words the other entries use; the row says when */
  cause?: string;
  /** The phone's journal card: the time on the right of the top line, who wrote it under the entry, as a note's card */
  phoneCard?: boolean;
}) {
  const { t } = useTranslation(['mesh', 'home']);
  const decision = entry.decision;
  const decided = decision?.decided || entry.text;
  const hasMore = Boolean(decision && (compact || decision.context || decision.rejected.length > 0));
  return (
    <article className={`decision-card is-${entry.status} ${compact ? 'is-compact' : ''} ${className}`.replace(/\s+/g, ' ').trim()} aria-label={entryTitle(entry)}>
      <div className="decision-card-top">
        <span className="badge journal-kind">
          {entry.kind === 'memory' ? <BookText size={11} strokeWidth={2} aria-hidden /> : <GitCommitVertical size={11} strokeWidth={2} aria-hidden />}
          {t(`home:memoryTab.journal.kind.${entry.kind}`)}
        </span>
        {phoneCard ? (
          <>
            <span className="doc-fill" />
            <time className="small muted tnum" dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)}>
              {formatHour(entry.createdAt)}
            </time>
          </>
        ) : cause !== undefined ? (
          cause && <span className="history-cause">{cause}</span>
        ) : (
          <>
            <time className="small muted tnum" dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)}>
              {time === 'hour' ? formatHour(entry.createdAt) : timeAgo(entry.createdAt)}
            </time>
            <span className="doc-fill" />
            <AuthorLine entry={entry} />
          </>
        )}
      </div>
      {decision ? (
        <>
          <h3 className="decision-card-title">{decision.title}</h3>
          {!compact && (
            <div className="decision-card-part">
              <span className="decision-card-label">{t('mesh:memory.decided')}</span>
              <p className="decision-card-text">{decided}</p>
            </div>
          )}
        </>
      ) : (
        <p className="decision-card-text">{entry.text}</p>
      )}
      {hasMore && decision && (
        <Collapsible className="fold decision-more" title={compact ? t('mesh:memory.decidedAndWhy') : t('mesh:memory.contextAndRejected')}>
          {compact && (
            <div className="decision-card-part">
              <span className="decision-card-label">{t('mesh:memory.decided')}</span>
              <p className="decision-card-text">{decided}</p>
            </div>
          )}
          {decision.context && (
            <div className="decision-card-part">
              <span className="decision-card-label">{t('mesh:memory.context')}</span>
              <p className="decision-card-text">{decision.context}</p>
            </div>
          )}
          {decision.rejected.length > 0 && (
            <div className="decision-card-part">
              <span className="decision-card-label">{t('mesh:memory.rejected')}</span>
              <ul className="decision-rejected">
                {decision.rejected.map((option) => (
                  <li key={option.option}>
                    <span className="strong">{option.option}</span>
                    {option.why && <span className="muted"> · {option.why}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Collapsible>
      )}
      <DecisionStatus entry={entry} />
      {phoneCard && (
        <div className="journal-card-by">
          <AuthorLine entry={entry} />
        </div>
      )}
      {replaced.length > 0 && (
        <Collapsible className="fold decision-replaced" title={t('mesh:memory.replaces', { count: replaced.length, n: formatNumber(replaced.length) })}>
          <ul className="decision-replaced-list">
            {replaced.map((old) => (
              <li key={old.id}>
                <span className="decision-replaced-title">{entryTitle(old)}</span>
                <span className="small muted">{t('mesh:memory.replacedOn', { when: formatDate(entry.approvals[entry.approvals.length - 1]?.at ?? entry.createdAt) })}</span>
              </li>
            ))}
          </ul>
        </Collapsible>
      )}
      {decision?.supersedes && replaced.length === 0 && (
        <p className="small muted decision-supersedes">
          <ArrowRight {...ICON_SM} />
          {t('mesh:memory.supersedesOne')}
        </p>
      )}
      <DecisionActions entry={entry} onSupersede={onSupersede} />
    </article>
  );
}
