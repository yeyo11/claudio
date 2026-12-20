import type { JournalEntry, JournalEntryKind } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookText, Check, GitCommitVertical, StickyNote, Trash2, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api, keys, useJournal } from '../../../api';
import { useConfirm } from '@claudio/ui/components/Dialog';
import { ICON_SM, Monogram } from '@claudio/ui/components/icons';
import { MemberWord, PersonMark } from '@claudio/ui/components/marks';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { formatDate, formatDateTime, formatHour, formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { taskPath } from '../../../lib/work-items';
import { usePersonName } from '../../tasks/item/hooks';
import { RoleAvatar, useRoleName } from '../../team/RoleAvatar';
import { DecisionCard, useActorView } from './DecisionCard';
import { dayGroups, journalShape } from './model';

const KIND_ICON: Record<JournalEntryKind, LucideIcon> = { closed: Check, decision: GitCommitVertical, memory: BookText, note: StickyNote };

/** How many entries a page reads, and how many more "Show more" adds. */
const PAGE = 30;

type Say = (key: string, values?: Record<string, string>) => string;

/** Who wrote an entry and who approved it, in one small line: "Product Owner · from AGN-12 · approved by you". */
function useCause() {
  const { t } = useTranslation('home');
  const { t: tp } = useTranslation('primitives');
  const roleName = useRoleName();
  const view = useActorView();
  const say = t as unknown as Say;
  // `named`: the person is already named beside the line ("Tú"), so "written by you" would say it twice
  return (entry: JournalEntry, named = false): string => {
    const parts: string[] = [];
    if (entry.kind === 'closed') {
      const by = entry.approvedBy;
      if (by?.kind === 'person' && by.person) parts.push(named ? say('memoryTab.journal.approvedDoneNamed') : say('memoryTab.journal.approvedDoneBy', { name: view(by).name }));
      else parts.push(by?.kind === 'person' || !by ? say('memoryTab.journal.approvedDone') : say('memoryTab.journal.closedBy'));
      return parts.join(' · ');
    }
    if (entry.author.kind === 'agent') parts.push(entry.author.role ? roleName(entry.author.role) : say('memoryTab.journal.agent'));
    // An author with a person id is another member of a shared project: never "you"
    else if (entry.author.person && !named) parts.push(view(entry.author).name, tp('marks.member'));
    else if ((entry.kind === 'note' || entry.kind === 'decision') && !named) parts.push(say('memoryTab.journal.byYou'));
    if (entry.documentPath) parts.push(entry.documentPath.split('/').pop() ?? entry.documentPath);
    if (entry.item) parts.push(say('memoryTab.journal.fromItem', { key: entry.item.key }));
    if (entry.approvedBy?.kind === 'person' && entry.author.kind !== 'person')
      parts.push(entry.approvedBy.person ? say('memoryTab.journal.approvedByName', { name: view(entry.approvedBy).name }) : say('memoryTab.journal.approvedByYou'));
    return parts.join(' · ');
  };
}

/** The entry's own line: the item closed, the decision, the memory, the note. */
function EntryText({ entry }: { entry: JournalEntry }) {
  const { t } = useTranslation('home');
  if (entry.kind === 'closed') {
    return (
      <span>
        {entry.item ? (
          <Link to={taskPath(entry.item.key)} className="journal-key">
            {entry.item.key}
          </Link>
        ) : null}{' '}
        {t('memoryTab.journal.closed')} · {entry.text}
      </span>
    );
  }
  if (entry.kind === 'decision') return <span>{t('memoryTab.journal.decision', { text: entry.text })}</span>;
  if (entry.kind === 'memory') return <span>{t('memoryTab.journal.memory', { text: entry.text })}</span>;
  return <span>{entry.text}</span>;
}

function DeleteEntry({ entry }: { entry: JournalEntry }) {
  const { t } = useTranslation(['home', 'common']);
  const confirm = useConfirm();
  const toast = useToast();
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.removeJournalEntry(entry.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.journal(entry.projectId) }),
    onError: (error) => toast.error(t('memoryTab.journal.deleteFailed'), error),
  });
  return (
    <button
      type="button"
      className="icon-btn journal-delete"
      aria-label={t('memoryTab.journal.delete')}
      disabled={remove.isPending}
      onClick={() =>
        void confirm({ title: t('memoryTab.journal.deleteTitle'), body: t('memoryTab.journal.deleteBody'), confirmLabel: t('common:actions.delete'), danger: true }).then(
          (ok) => ok && remove.mutate(),
        )
      }
    >
      <Trash2 {...ICON_SM} />
    </button>
  );
}

/** Whether a phone's entry is marked as the person's: anything no role wrote. */
const byPerson = (entry: JournalEntry): boolean => !(entry.author.kind === 'agent' && entry.author.role);

/** The mark of who wrote an entry on a phone: the role, another member by name, or the person with "You" beside, as the reference writes it. */
function Author({ entry, person }: { entry: JournalEntry; person: string }) {
  const { t } = useTranslation('home');
  // A closed item is marked by whoever approved it: its author is Claudio itself
  const approver = entry.kind === 'closed' && entry.approvedBy?.kind === 'person' && entry.approvedBy.person ? entry.approvedBy : null;
  const view = useActorView()(approver ?? entry.author);
  if (entry.author.kind === 'agent' && entry.author.role) return <RoleAvatar role={entry.author.role} size="sm" />;
  if (view.member)
    return (
      <>
        <PersonMark person={view.person ?? ''} name={view.name} size={22} />
        <span className="journal-card-you">{view.name}</span>
        <MemberWord />
      </>
    );
  return (
    <>
      <Monogram name={person} size={22} />
      <span className="journal-card-you">{t('memoryTab.journal.you')}</span>
    </>
  );
}

/**
 * The project journal (decision 32): decisions taken and items closed, newest first, grouped by
 * day. The newest of it is handed to every flow run; the header says how much.
 */
export function Journal({ projectId, phone = false, onSupersede }: { projectId: string; phone?: boolean; onSupersede?: (entry: JournalEntry) => void }) {
  const { t } = useTranslation(['home', 'mesh']);
  const [limit, setLimit] = useState(PAGE);
  const journal = useJournal(projectId, { limit });
  const cause = useCause();
  const person = usePersonName();
  const page = journal.data;
  // Newest first by when it happened: an entry written late about an earlier day still sorts by its day
  const sorted = [...(page?.entries ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // What waits for approvals is read above the timeline, and a replaced decision under its replacement
  const shape = journalShape(sorted);
  const groups = dayGroups(shape.timeline, new Date());
  const say = t as unknown as Say;
  const dayLabel = (day: string) => (day === 'today' ? t('memoryTab.journal.today') : day === 'yesterday' ? t('memoryTab.journal.yesterday') : formatDate(day));

  const more = page?.nextBefore && (
    <button type="button" className="btn doc-quiet btn-small journal-more" disabled={journal.isFetching} onClick={() => setLimit((n) => Math.min(n + PAGE * 2, 200))}>
      {t('memoryTab.journal.more')}
    </button>
  );

  const body = journal.isLoading ? (
    <Skeleton rows={4} height={16} />
  ) : journal.error ? (
    <ErrorBox error={journal.error} />
  ) : groups.length === 0 && shape.proposed.length === 0 ? (
    <p className="small muted memory-none">{t('memoryTab.journal.none')}</p>
  ) : phone ? (
    <>
      {groups.map((group) => (
        <section key={group.day} className="journal-day">
          <h2 className="section-label">{dayLabel(group.day)}</h2>
          <ul className="card journal-cards is-timeline">
            {group.entries.map((entry) =>
              entry.kind === 'decision' || entry.status === 'withdrawn' ? (
                <li key={entry.id} className="journal-card is-decision">
                  <DecisionCard entry={entry} replaced={shape.replaced.get(entry.id)} onSupersede={onSupersede} compact phoneCard />
                </li>
              ) : (
              <li key={entry.id} className="journal-card">
                <div className="journal-card-top">
                  <span className="badge journal-kind">
                    {(() => {
                      const Icon = KIND_ICON[entry.kind];
                      return <Icon size={11} strokeWidth={2} aria-hidden />;
                    })()}
                    {say(`memoryTab.journal.kind.${entry.kind}`)}
                  </span>
                  {entry.item && <span className="workitem-key">{entry.item.key}</span>}
                  <span className="doc-fill" />
                  <time className="small muted tnum" dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)}>
                    {formatHour(entry.createdAt)}
                  </time>
                </div>
                <p className="journal-card-text">{entry.text}</p>
                <div className="journal-card-by">
                  <Author entry={entry} person={person} />
                  <span>{byPerson(entry) ? [cause(entry, true)].filter(Boolean).map((text) => `· ${text}`) : cause(entry)}</span>
                </div>
              </li>
              ),
            )}
          </ul>
        </section>
      ))}
      {more}
    </>
  ) : (
    <div className="journal-list">
      {groups.map((group) => (
        <section key={group.day} className="journal-day" aria-label={dayLabel(group.day)}>
          <h3 className="section-label journal-day-label">{dayLabel(group.day)}</h3>
          <ul className="journal-entries">
            {group.entries.map((entry) => {
              const Icon = KIND_ICON[entry.kind];
              if (entry.kind === 'decision' || entry.status === 'withdrawn')
                return (
                  <li key={entry.id} className="history-entry journal-entry is-decision">
                    <span className="history-icon" aria-hidden>
                      <span>
                        <Icon size={11} strokeWidth={2} />
                      </span>
                    </span>
                    <DecisionCard entry={entry} replaced={shape.replaced.get(entry.id)} onSupersede={onSupersede} className="journal-decision" compact cause={cause(entry)} />
                    {!entry.sharedId && <DeleteEntry entry={entry} />}
                    <time dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)}>
                      {timeAgo(entry.createdAt)}
                    </time>
                  </li>
                );
              return (
                <li key={entry.id} className="history-entry journal-entry">
                  <span className="history-icon" aria-hidden>
                    <span>
                      <Icon size={11} strokeWidth={2} />
                    </span>
                  </span>
                  <span className="history-text">
                    <EntryText entry={entry} />
                    <span className="history-cause">{cause(entry)}</span>
                  </span>
                  {/* A shared entry is in the project's signed log: it is withdrawn there, never deleted here */}
                  {!entry.sharedId && <DeleteEntry entry={entry} />}
                  <time dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)}>
                    {timeAgo(entry.createdAt)}
                  </time>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {more}
    </div>
  );

  const total = page?.total ?? 0;
  const toApprove = shape.proposed.length > 0 && <ToApprove entries={shape.proposed} phone={phone} />;
  if (phone) {
    return (
      <>
        <p className="small muted memory-phone-intro">{t('memoryTab.journal.phoneIntro', { n: formatNumber(page?.handed.entries ?? 0) })}</p>
        {toApprove}
        {body}
      </>
    );
  }
  return (
    <section className="card memory-card" aria-labelledby="memory-journal-title">
      <div className="card-head">
        <h2 id="memory-journal-title">{t('memoryTab.journal.title')}</h2>
        <span className="doc-fill" />
        <span className="small muted tnum">{t('memoryTab.journal.summary', { count: total, n: formatNumber(total) })}</span>
      </div>
      {toApprove}
      {body}
    </section>
  );
}

/**
 * "To approve" (decision 9.2 C): the proposals of a shared project that wait for approvals, above the
 * timeline, with how many of them wait for this person.
 */
function ToApprove({ entries, phone }: { entries: JournalEntry[]; phone: boolean }) {
  const { t } = useTranslation('mesh');
  const mine = entries.filter((e) => e.mayApprove).length;
  // On a phone the journal has no h2 above this, so it is the first heading level
  const Heading = phone ? 'h2' : 'h3';
  return (
    <section className={`journal-to-approve ${phone ? 'is-phone' : ''}`.trim()} aria-labelledby="journal-to-approve-title">
      <Heading id="journal-to-approve-title" className="section-label journal-to-approve-label">
        {t('memory.toApprove')}
        <span className="doc-fill" />
        {mine > 0 && <span className="badge badge-idle">{t('memory.waitsForYou', { count: mine, n: formatNumber(mine) })}</span>}
      </Heading>
      <ul className="journal-to-approve-list">
        {entries.map((entry) => (
          <li key={entry.id}>
            <DecisionCard entry={entry} />
          </li>
        ))}
      </ul>
    </section>
  );
}

