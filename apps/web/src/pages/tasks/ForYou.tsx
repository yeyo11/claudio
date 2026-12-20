import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Card, Empty, ErrorBox, Segmented, Skeleton } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { useForYou } from '../../lib/api/mesh-projects';
import { ForYouGroups } from './for-you/ForYouList';
import { MessageDialog } from './for-you/MessageDialog';
import { GROUPINGS, isGrouping, MESSAGE_PARAM, type ForYouGrouping } from './for-you/model';
import { PhoneTasksHeader, TasksHeader } from './toolbar/TasksHeader';

/** How many entries a read asks for, and how many more "Show more" adds */
export const FOR_YOU_PAGE = 50;
const GROUP_PARAM = 'group';

/**
 * `/tasks/for-you` (decisions 7.1 C, 7.2, 7.5 A): everything that waits for the person, across every
 * project, shared or not, grouped by the action owed (the default), by project or as one list by
 * time. The grouping lives in the address so a link keeps it, and so does an open message
 * (`?message=<id>`), which the bell and the Home widget link to.
 */
export function ForYou() {
  const { t } = useTranslation('mesh');
  const phone = useMediaQuery(NARROW);
  const [params, setParams] = useSearchParams();
  const raw = params.get(GROUP_PARAM);
  const grouping: ForYouGrouping = isGrouping(raw) ? raw : 'reason';
  const [limit, setLimit] = useState(FOR_YOU_PAGE);
  const page = useForYou(limit);
  const entries = page.data?.entries ?? [];
  const total = page.data?.total ?? 0;
  const snoozed = page.data?.snoozed ?? 0;
  const messageId = params.get(MESSAGE_PARAM);
  const opened = messageId ? entries.find((e) => e.message?.id === messageId) : undefined;
  const closeMessage = () =>
    setParams(
      (old) => {
        const query = new URLSearchParams(old);
        query.delete(MESSAGE_PARAM);
        return query;
      },
      { replace: true },
    );

  const setGrouping = (next: ForYouGrouping) =>
    setParams(
      (old) => {
        const query = new URLSearchParams(old);
        if (next === 'reason') query.delete(GROUP_PARAM);
        else query.set(GROUP_PARAM, next);
        return query;
      },
      { replace: true },
    );

  const subtitle = (
    <>
      {t('forYou.summary', { count: total, n: formatNumber(total) })}
      {snoozed > 0 && ` · ${t('forYou.snoozedCount', { count: snoozed, n: formatNumber(snoozed) })}`}
    </>
  );

  const switcher = (
    <Segmented<ForYouGrouping>
      className="for-you-grouping"
      label={t('forYou.groupBy')}
      value={grouping}
      onChange={setGrouping}
      options={GROUPINGS.map((value) => ({ value, label: t(`forYou.grouping.${value}`) }))}
    />
  );

  let body;
  if (page.error && !page.data) body = <ErrorBox error={page.error} />;
  else if (page.isLoading)
    body = (
      <Card>
        <Skeleton rows={5} height={22} />
      </Card>
    );
  else if (entries.length === 0)
    body = (
      <section className="card glow-top workitem-empty">
        <Empty illustration="board" size={phone ? 'md' : 'lg'} title={t('forYou.emptyTitle')}>
          {snoozed > 0 ? t('forYou.emptyBodySnoozed', { count: snoozed, n: formatNumber(snoozed) }) : t('forYou.emptyBody')}
        </Empty>
      </section>
    );
  else
    body = (
      <>
        <div className="for-you-toolbar">{switcher}</div>
        <ForYouGroups entries={entries} grouping={grouping} />
        {page.data?.nextCursor && limit < 200 && (
          <button type="button" className="btn btn-quiet list-more for-you-more" disabled={page.isFetching} onClick={() => setLimit((n) => Math.min(n + FOR_YOU_PAGE, 200))}>
            {t('forYou.showMore')}
          </button>
        )}
      </>
    );

  return (
    <div className="tasks-page for-you-page">
      {phone ? <PhoneTasksHeader view="for-you" title={t('forYou.title')} subtitle={subtitle} /> : <TasksHeader view="for-you" subtitle={subtitle} actions={null} />}
      {body}
      {opened?.message && <MessageDialog entry={opened} message={opened.message} onClose={closeMessage} />}
    </div>
  );
}
