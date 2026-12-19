import type { IssueRef, IssueSyncState, WorkItemDetail } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleDot, ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, keys } from '../../../api';
import { ICON_SM } from '@claudio/ui/components/icons';
import { Spinner } from '@claudio/ui/components/Spinner';
import { useToast } from '@claudio/ui/components/Toast';
import { timeAgo } from '@claudio/ui/lib/format';
import { canSyncAgain, issueChipText, SYNC_TONE, trackerWords } from '../../../lib/trackers';
import { isEnrolled, useMeshStatus } from '../../../lib/api/me';
import { useSharedProject, useTrackerSync } from '../../../lib/api/sharing';

/** An issue's sync state as a dot and a word; the word is what says it, the colour only agrees. */
export function SyncMark({ state }: { state: IssueSyncState }) {
  const { t } = useTranslation('issues');
  const tone = SYNC_TONE[state];
  return (
    <span className={`iss-sync is-${tone ?? 'idle'}`}>
      <i className="iss-dot" aria-hidden />
      {t(`sync.${state}`)}
    </span>
  );
}

/**
 * In a shared project an issue's failed sync can be a rule rather than a fault (decisions 11.4 B and
 * 11.5 B): a link outside the syncing member's scope is said neutrally, "sin sincronizar: fuera del
 * alcance de Ana", and a call limit in the warn tone, "límite de llamadas"; every other state as ever.
 */
export function SharedSyncMark({ issue, owner }: { issue: Pick<IssueRef, 'syncState' | 'syncReason'>; owner: string | null }) {
  const { t } = useTranslation('sharedWork');
  if (issue.syncState === 'failed' && issue.syncReason === 'forbidden')
    return (
      <span className="iss-sync is-neutral" data-testid="iss-sync-forbidden">
        {owner ? t('chips.forbidden', { name: owner }) : t('chips.forbiddenNobody')}
      </span>
    );
  if (issue.syncState === 'failed' && issue.syncReason === 'rate-limited')
    return (
      <span className="iss-sync is-warn" data-testid="iss-sync-rate-limited">
        <i className="iss-dot" aria-hidden />
        {t('chips.rateLimited')}
      </span>
    );
  return <SyncMark state={issue.syncState} />;
}

/** Who syncs a shared project's tracker, as a chip names them; null for a project that is not shared */
function useSyncOwnerName(projectId: string | undefined, tracker: IssueRef['tracker'] | undefined): { shared: boolean; owner: string | null } {
  const { t } = useTranslation('sharedWork');
  const running = isEnrolled(useMeshStatus().data);
  const shared = useSharedProject(projectId ?? null, running && projectId !== undefined);
  const sync = useTrackerSync(projectId ?? '', Boolean(shared) && tracker !== undefined).data;
  if (!shared) return { shared: false, owner: null };
  const owner = sync?.owners.find((o) => o.tracker === tracker && o.device !== null);
  if (!owner) return { shared: true, owner: null };
  return { shared: true, owner: owner.me ? t('board.you') : (owner.personName ?? null) };
}

/** The issues of the item grouped by tracker, in the order they were linked. */
function byTracker(issues: readonly IssueRef[]): Array<[IssueRef['tracker'], IssueRef[]]> {
  const groups = new Map<IssueRef['tracker'], IssueRef[]>();
  for (const issue of issues) groups.set(issue.tracker, [...(groups.get(issue.tracker) ?? []), issue]);
  return [...groups];
}

/**
 * One chip per issue under the title: its key in mono, where its sync stands and a link to the
 * tracker. The title of an issue is a stranger's text and never goes into the chip.
 */
export function IssueChips({ item }: { item: Pick<WorkItemDetail, 'issues'> & { projectId?: string } }) {
  const { t } = useTranslation('issues');
  const issues = item.issues ?? [];
  const sync = useSyncOwnerName(item.projectId, issues[0]?.tracker);
  if (issues.length === 0) return null;
  return (
    <ul className="iss-chips" aria-label={t('chip.label')}>
      {issues.map((issue) => {
        const words = trackerWords(issue.tracker);
        // The link is named by what it shows, key then sync word (the space keeps them two words for
        // a reader; the flex chip does not draw it), and only where it leads is said off screen
        const inner = (
          <>
            <b className="iss-key">{issueChipText(issue)}</b>{' '}
            {sync.shared ? <SharedSyncMark issue={issue} owner={sync.owner} /> : <SyncMark state={issue.syncState} />}
            {issue.url && <ExternalLink {...ICON_SM} aria-hidden />}
          </>
        );
        return issue.url ? (
          <li key={`${issue.tracker}-${issue.key}`} className="iss-li">
            <a className="iss-chip" href={issue.url} target="_blank" rel="noreferrer">
              {inner} <span className="sr-only">{t('chip.opensIn', { tracker: words.label })}</span>
            </a>
          </li>
        ) : (
          <li key={`${issue.tracker}-${issue.key}`} className="iss-li">
            <span className="iss-chip">{inner}</span>
          </li>
        );
      })}
    </ul>
  );
}

function IssueRow({ item, issue }: { item: Pick<WorkItemDetail, 'id'>; issue: IssueRef }) {
  const { t } = useTranslation('issues');
  const qc = useQueryClient();
  const toast = useToast();
  const words = trackerWords(issue.tracker);
  // The answer is the item itself, with the chip's new state; the board reads it again
  const sync = useMutation({
    mutationFn: () => api.syncWorkItemIssue(item.id, issue.key, issue.tracker),
    onSuccess: (updated) => {
      qc.setQueryData<WorkItemDetail>(keys.workItem(item.id), (old) => (old ? { ...old, ...updated } : old));
      void qc.invalidateQueries({ queryKey: keys.workItems });
    },
    onError: (error) => {
      toast.error(t('panel.againFailed'), error);
      void qc.invalidateQueries({ queryKey: keys.workItem(item.id) });
    },
  });
  const failed = issue.syncState === 'failed';
  return (
    <div className="addr-done iss-row">
      <div className="addr-head">
        <b className="iss-key">{issueChipText(issue)}</b>
        <SyncMark state={issue.syncState} />
        <span className="small muted">{t('panel.opened', { state: issue.state, tracker: words.label })}</span>
      </div>
      <p className="iss-title">{issue.title}</p>
      <p className="small muted">
        {failed ? t('panel.failedBecause', { tracker: words.label }) : issue.syncState === 'synced' && issue.syncedAt ? t('panel.synced', { when: timeAgo(issue.syncedAt) }) : t('panel.none')}
      </p>
      {failed && issue.syncReason && (
        <p className="small muted iss-reason">{t('panel.reason', { code: issue.syncReason, when: timeAgo(issue.syncedAt) })}</p>
      )}
      {canSyncAgain(issue) && (
        <div className="addr-acts">
          <button type="button" className="btn btn-small" disabled={sync.isPending} onClick={() => sync.mutate()}>
            {sync.isPending ? <Spinner /> : <RefreshCw {...ICON_SM} />}
            {t('panel.again')}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The item's issues as a panel beside the pull request's: one block per tracker with each issue's
 * state, why its last write failed and, only then, Sync again. Claudio writes once per event; the
 * second try is this click, never a timer.
 */
export function Issues({ item }: { item: Pick<WorkItemDetail, 'id' | 'issues'> }) {
  const { t } = useTranslation('issues');
  const issues = item.issues ?? [];
  if (issues.length === 0) return null;
  return (
    <>
      {byTracker(issues).map(([tracker, group]) => {
        const words = trackerWords(tracker);
        return (
          <section key={tracker} className="item-wait item-pr-wait iss-panel" aria-label={t('panel.title', { tracker: words.label })}>
            <div className="item-wait-head">
              <CircleDot {...ICON_SM} aria-hidden />
              <span className="item-wait-why">{words.label}</span>
              <span className="count">{group.length}</span>
            </div>
            <p className="small muted item-wait-hint">{t('panel.intro')}</p>
            <div className="addr-list">
              {group.map((issue) => (
                <IssueRow key={issue.key} item={item} issue={issue} />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}
