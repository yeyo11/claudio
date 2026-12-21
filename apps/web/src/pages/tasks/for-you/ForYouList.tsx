import type { ForYouEntry, ForYouPage, ForYouReason } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlarmClock, ChevronRight, Link2 } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { MoreActions } from '@claudio/ui/components/controls/MoreActions';
import type { MenuEntry, MenuItem } from '@claudio/ui/components/controls/Menu';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { FullText } from '@claudio/ui/components/FullText';
import { ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { intlLocale } from '@claudio/ui/i18n/language';
import { formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { keys } from '../../../api';
import { meshProjectKeys, meshProjectsApi, useMemberName } from '../../../lib/api/mesh-projects';
import { taskPath } from '../../../lib/work-items';
import { useRoleName } from '../../team/RoleAvatar';
import { groupEntries, leadReason, messagePath, messageTitle, senderName, snoozeChoices, snoozeUntil, type ForYouGroup, type ForYouGrouping, type ForYouReasonKind, type SnoozeChoice } from './model';

/*
 * The rows of *For you* (decisions 7.1–7.5 and 9.2 C), the same in the Tasks tab and the Home widget:
 * the item's key and title, its project ("shared" when it is), when, one reason by priority and
 * "+n" for the others (7.3 A); open, the reason's own action, and "Snooze" (7.4). "Waits for you" is
 * the idle status, always with its word.
 */

/** Where a decision to approve is read: its project's journal */
export const journalPath = (projectId: string): string => `/?project=${encodeURIComponent(projectId)}&view=memory&section=journal`;

/** Where the row opens: the item's page, the journal for a decision, or the message with its reply */
function entryPath(entry: ForYouEntry): string {
  if (entry.item) return taskPath(entry.item.key);
  if (entry.message) return messagePath(entry.message.id);
  return journalPath(entry.entry?.projectId ?? '');
}

/** The reason's label: "Decide", "Review", "Ana mentions you", "Approve decision", "Assigned" */
function useReasonLabel() {
  const { t } = useTranslation('mesh');
  const memberName = useMemberName();
  const roleName = useRoleName();
  return (reason: ForYouReason, entry?: ForYouEntry): string => {
    if (reason.kind === 'message') {
      // As the bell says it: the agent, when one wrote it
      const m = entry?.message;
      if (!m) return t('forYou.reason.message');
      return m.agent ? t('forYou.reason.messageFromAgent', { name: senderName(m), agent: m.agent }) : t('forYou.reason.messageFrom', { name: senderName(m) });
    }
    if (reason.kind !== 'mention') return t(`forYou.reason.${reason.kind}`);
    const by = reason.by.kind === 'agent' && reason.by.role ? roleName(reason.by.role) : memberName(reason.by.person);
    return by ? t('forYou.reason.mentionBy', { name: by }) : t('forYou.reason.mention');
  };
}

/** The reason's own action: approving inline; the others are done where the item is */
function useReasonAction(entry: ForYouEntry, reason: ForYouReason | undefined): { label: string; href?: string; onSelect?: () => void; pending: boolean } | null {
  const { t } = useTranslation('mesh');
  const toast = useToast();
  const queryClient = useQueryClient();
  const approve = useMutation({
    mutationFn: (entryId: string) => meshProjectsApi.approveEntry(entryId),
    onSuccess: (approved) => {
      void queryClient.invalidateQueries({ queryKey: meshProjectKeys.forYou });
      void queryClient.invalidateQueries({ queryKey: keys.journal(approved.projectId) });
      toast.success(approved.status === 'approved' ? t('memory.approvedNow') : t('memory.approvedWaits'));
    },
    onError: (error) => toast.error(t('memory.approveFailed'), error),
  });
  if (!reason) return null;
  if (reason.kind === 'approve' && entry.entry?.mayApprove) return { label: t('memory.approve'), onSelect: () => approve.mutate(reason.entryId), pending: approve.isPending };
  const verb = reason.kind === 'decision' ? 'decide' : reason.kind === 'review' ? 'review' : reason.kind === 'mention' || reason.kind === 'message' ? 'reply' : reason.kind === 'approve' ? 'read' : null;
  if (!verb) return null;
  return { label: t(`forYou.action.${verb}`), href: entryPath(entry), pending: false };
}

function ReasonAction({ action }: { action: NonNullable<ReturnType<typeof useReasonAction>> }) {
  if (action.href)
    return (
      <Link to={action.href} className="btn btn-small for-you-action">
        {action.label}
      </Link>
    );
  return (
    <button type="button" className="btn btn-small for-you-action" disabled={action.pending} onClick={action.onSelect}>
      {action.label}
    </button>
  );
}

/** When a snooze ends, as a person says it: the weekday and the hour, or the date for a week */
const snoozeWhen = (until: Date): string =>
  new Intl.DateTimeFormat(intlLocale(), { weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(until);

/** Snoozing: until tomorrow, Monday or a week, with Undo in the toast that confirms it */
function useSnooze(entry: ForYouEntry) {
  const { t } = useTranslation('mesh');
  const toast = useToast();
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: meshProjectKeys.forYou });
  const undo = useMutation({ mutationFn: () => meshProjectsApi.unsnooze(entry.key), onSuccess: refresh, onError: (error) => toast.error(t('forYou.snooze.failed'), error) });
  const snooze = useMutation({
    mutationFn: (choice: SnoozeChoice) => meshProjectsApi.snooze({ key: entry.key, until: snoozeUntil(choice).toISOString() }),
    // The row leaves with the person's choice, not a round trip later, which would move the list under them
    onMutate: () => {
      queryClient.setQueriesData<ForYouPage>({ queryKey: meshProjectKeys.forYou }, (page) =>
        page && page.entries.some((e) => e.key === entry.key)
          ? { ...page, entries: page.entries.filter((e) => e.key !== entry.key), total: Math.max(page.total - 1, 0), snoozed: page.snoozed + 1 }
          : page,
      );
    },
    onSettled: (_, error) => {
      if (error) refresh();
    },
    onSuccess: (_, choice) => {
      refresh();
      toast.show({ tone: 'ok', title: t(`forYou.snooze.done.${choice}`), action: { label: t('forYou.snooze.undo'), onClick: () => undo.mutate() } });
    },
    onError: (error) => toast.error(t('forYou.snooze.failed'), error),
  });
  // Each choice says when the row comes back
  const items: MenuItem[] = snoozeChoices().map((choice) => ({ id: choice, label: t(`forYou.snooze.${choice}`), meta: snoozeWhen(snoozeUntil(choice)), onSelect: () => snooze.mutate(choice) }));
  return { items, pending: snooze.isPending };
}

/** "Snooze" on a desktop row: a menu by the button */
function SnoozeMenu({ entry, title }: { entry: ForYouEntry; title: string }) {
  const { t } = useTranslation('mesh');
  const { items, pending } = useSnooze(entry);
  const label = t('forYou.snooze.labelOf', { title });
  return (
    <MoreActions
      label={label}
      title={t('forYou.snooze.label')}
      align="end"
      entries={items}
      trigger={
        <button type="button" className="btn btn-small btn-quiet for-you-snooze" aria-label={label} disabled={pending}>
          <AlarmClock {...ICON_SM} />
          <span className="for-you-snooze-word" aria-hidden>
            {t('forYou.snooze.label')}
          </span>
        </button>
      }
    />
  );
}

/**
 * On a phone the reason's action and "Snooze" share one trailing sheet, so a row keeps the height
 * of its text (the preview's 70 px) instead of growing a line of buttons.
 */
function RowSheet({ entry, title, action }: { entry: ForYouEntry; title: string; action: ReturnType<typeof useReasonAction> }) {
  const { t } = useTranslation('mesh');
  const { items, pending } = useSnooze(entry);
  const navigate = useNavigate();
  const entries: MenuEntry[] = [];
  // A router navigation, not a plain link: an href in the sheet would reload the whole app
  if (action) entries.push({ id: 'reason', label: action.label, onSelect: action.href ? () => navigate(action.href ?? '') : action.onSelect, disabled: action.pending });
  entries.push({ id: 'snooze', label: t('forYou.snooze.label'), items });
  return <MoreActions label={t('forYou.snooze.moreOf', { title })} title={title} align="end" className="for-you-more-actions" entries={entries} />;
}

/** One row: what waits, where, since when, why, and what to do */
export function ForYouRow({
  entry,
  actions = true,
  reasonShown = true,
  projectShown = true,
}: {
  entry: ForYouEntry;
  actions?: boolean;
  /** False under a group named by the same reason, which says it already */
  reasonShown?: boolean;
  /** False under a group named by the project */
  projectShown?: boolean;
}) {
  const { t } = useTranslation('mesh');
  const label = useReasonLabel();
  const lead = leadReason(entry);
  const title = entry.item?.title ?? entry.entry?.decision?.title ?? entry.entry?.text ?? (entry.message ? messageTitle(entry.message.text) : '');
  const href = entryPath(entry);
  const narrow = useMediaQuery(NARROW);
  const action = useReasonAction(entry, lead?.lead);
  // A message's badge names who wrote, which the group's heading ("Messages") does not
  const badge = reasonShown || lead?.lead.kind === 'message';
  const showReason = lead && (badge || lead.more > 0);
  return (
    <li className="for-you-row">
      <Link to={href} className="for-you-open">
        {entry.item ? <span className="workitem-key for-you-key">{entry.item.key}</span> : <span className="workitem-key for-you-key" aria-hidden />}
        <span className="for-you-main">
          <FullText className="for-you-title ellipsis">{title}</FullText>
          <span className="for-you-meta small muted">
            {projectShown && <FullText className="ellipsis">{entry.projectName}</FullText>}
            {projectShown && entry.shared && (
              <span className="for-you-shared">
                <Link2 {...ICON_SM} aria-hidden />
                {t('forYou.shared')}
              </span>
            )}
            <span className="tnum nowrap">{timeAgo(entry.at)}</span>
            {showReason && (
              // The tag sits beside the meta, as the preview draws it, so a row stays two lines tall
              <span className="for-you-reasons">
                {badge && <span className={`badge for-you-reason is-${lead.lead.kind}`}><FullText className="ellipsis">{label(lead.lead, entry)}</FullText></span>}
                {lead.more > 0 && (
                  // Inside the row's link, so not a control of its own: the tooltip for a pointer, the words for a screen reader
                  <Tooltip content={entry.reasons.map((r) => label(r, entry)).join(' · ')}>
                    <span className="small muted tnum for-you-more-reasons">
                      <span aria-hidden>{t('forYou.more', { n: formatNumber(lead.more) })}</span>
                      <span className="sr-only">{entry.reasons.map((r) => label(r, entry)).join(', ')}</span>
                    </span>
                  </Tooltip>
                )}
              </span>
            )}
          </span>
        </span>
        {!actions && <ChevronRight {...ICON_SM} className="for-you-chevron" aria-hidden />}
      </Link>
      {actions && lead && (
        <span className="for-you-actions">
          {narrow ? (
            <RowSheet entry={entry} title={title} action={action} />
          ) : (
            <>
              {action && <ReasonAction action={action} />}
              <SnoozeMenu entry={entry} title={title} />
            </>
          )}
        </span>
      )}
    </li>
  );
}

/** A group of the list, headed by the action owed ("Decide") or the project; by time it is one list with no heading */
function Group({ group }: { group: ForYouGroup }) {
  const { t } = useTranslation('mesh');
  const headingId = useId();
  const named = group.kind !== 'all';
  return (
    <section className="for-you-group" aria-labelledby={named ? headingId : undefined}>
      {named && (
        <h2 id={headingId} className="section-label for-you-group-label">
          <FullText className="ellipsis">{group.kind === 'reason' ? t(`forYou.group.${group.id as ForYouReasonKind}`) : group.label}</FullText>
          {group.shared && (
            <span className="for-you-shared">
              <Link2 {...ICON_SM} aria-hidden />
              {t('forYou.shared')}
            </span>
          )}
          <span className="tnum">{formatNumber(group.entries.length)}</span>
        </h2>
      )}
      <ul className="card for-you-list">
        {group.entries.map((entry) => (
          <ForYouRow key={entry.key} entry={entry} reasonShown={group.kind !== 'reason'} projectShown={group.kind !== 'project'} />
        ))}
      </ul>
    </section>
  );
}

/** The whole list, grouped */
export function ForYouGroups({ entries, grouping }: { entries: readonly ForYouEntry[]; grouping: ForYouGrouping }) {
  return (
    <div className="for-you-groups">
      {groupEntries(entries, grouping).map((group) => (
        <Group key={group.id} group={group} />
      ))}
    </div>
  );
}
