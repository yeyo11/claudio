import type { MyDevicesThread } from '@claudio/shared';
import { X } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ICON } from '@claudio/ui/components/icons';
import { Skeleton } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { PhoneHeader } from '../../../components/shell/PhoneHeader';
import { useMyDevicesThread } from '../../../lib/api/my-devices';
import { Composer } from './Composer';
import { useMyDevicesScope } from './context';
import { Post } from './Post';

/** The newest unread post of a thread, what opening it marks as seen: it is all on screen */
export function threadSeenOp(thread: MyDevicesThread): string | null {
  for (let i = thread.replies.length - 1; i >= 0; i--) {
    const reply = thread.replies[i];
    if (reply?.unread) return reply.op;
  }
  return thread.post.unread ? thread.post.op : null;
}

/**
 * A thread, as the Canal tab draws one: its root on top, the replies oldest first and the box to
 * reply. A side panel beside the stream on a desktop; on a phone the whole screen, with a back arrow.
 */
export function Thread({ op, onClose, onSeen }: { op: string; onClose: () => void; onSeen: ((op: string) => void) | null }) {
  const { t } = useTranslation('myDevices');
  const scope = useMyDevicesScope();
  const thread = useMyDevicesThread(scope.projectId, op, true);
  const data = thread.data;
  const fresh = thread.isFetchedAfterMount;
  const seen = data && fresh ? threadSeenOp(data) : null;
  const [firstNew, setFirstNew] = useState<string | null | undefined>(undefined);
  if (firstNew === undefined && data && fresh) setFirstNew(data.replies.find((r) => r.unread)?.op ?? null);

  useEffect(() => {
    if (!seen || !onSeen) return;
    const mark = () => {
      if (document.visibilityState === 'visible') onSeen(seen);
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [seen, onSeen]);

  const title = t('thread.title');
  const where = t('thread.in', { project: scope.projectName });
  const body = !data ? (
    thread.isError ? (
      <div className="ch-problem-row">
        <p className="ch-problem tone-bad" role="alert">
          {t('thread.loadFailed')}
        </p>
        <button type="button" className="btn btn-small" onClick={() => void thread.refetch()}>
          {t('errors.retry')}
        </button>
      </div>
    ) : (
      <Skeleton rows={3} height={18} />
    )
  ) : (
    <>
      <Post post={data.post} />
      <div className="ch-day ch-day-thread">{data.replyCount > 0 ? t('replies', { count: data.replyCount, n: formatNumber(data.replyCount) }) : t('thread.none')}</div>
      {data.olderReplies > 0 && <p className="ch-omitted">{t('thread.omitted', { count: data.olderReplies, n: formatNumber(data.olderReplies) })}</p>}
      {data.replies.map((reply) => (
        <Fragment key={reply.op}>
          {reply.op === firstNew && (
            <div className="ch-new" data-testid="my-devices-thread-new">
              {t('new')}
            </div>
          )}
          <Post post={reply} />
        </Fragment>
      ))}
    </>
  );
  const foot = data && (
    <div className="ch-panel-foot">
      <Composer key={data.post.op} replyTo={data.post.op} />
    </div>
  );

  if (scope.narrow) {
    return (
      <div className="ch-thread-screen ch-phone" data-testid="my-devices-thread">
        <PhoneHeader className="project-phone-head" title={title} subtitle={where} back={{ label: t('thread.back'), onBack: onClose }} />
        <div className="ch-panel-body">{body}</div>
        {foot}
      </div>
    );
  }
  return (
    <aside
      className="ch-panel"
      aria-label={`${title} ${where}`}
      data-testid="my-devices-thread"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) onClose();
      }}
    >
      <header className="ch-panel-head">
        <h2 className="ch-panel-title">
          {title} <span className="ch-panel-where">{where}</span>
        </h2>
        <button type="button" className="icon-btn" aria-label={t('thread.close')} onClick={onClose}>
          <X {...ICON} />
        </button>
      </header>
      <div className="ch-panel-body">{body}</div>
      {foot}
    </aside>
  );
}
