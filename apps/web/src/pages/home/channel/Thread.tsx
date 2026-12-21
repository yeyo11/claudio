import type { SharedProjectChannelThread } from '@claudio/shared';
import { X } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ICON } from '@claudio/ui/components/icons';
import { Skeleton } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { PhoneHeader } from '../../../components/shell/PhoneHeader';
import { useChannelThread } from '../../../lib/api/sharing';
import { Composer } from './Composer';
import { useChannelScope } from './context';
import { Message } from './Message';

/** The newest unread message of a thread, what opening it marks as seen: it is all on screen */
export function threadSeenOp(thread: SharedProjectChannelThread): string | null {
  for (let i = thread.replies.length - 1; i >= 0; i--) {
    const reply = thread.replies[i];
    if (reply?.unread) return reply.op;
  }
  return thread.root.unread ? thread.root.op : null;
}

const showReply = (op: string) => document.querySelector(`[data-testid=channel-thread] [data-op="${CSS.escape(op)}"]`)?.scrollIntoView({ block: 'center' });

/**
 * A thread: its root on top, the replies oldest first, and the box to reply. A side panel beside
 * the stream on a desktop; on a phone the whole screen, with a back arrow to the channel (decision C5).
 */
export function Thread({ op, aim, onClose, onSeen }: { op: string; aim: string | null; onClose: () => void; onSeen: ((op: string) => void) | null }) {
  const { t } = useTranslation('channel');
  const scope = useChannelScope();
  const thread = useChannelThread(scope.projectId, op, true);
  const data = thread.data;
  // An earlier visit's copy lacks what is new, and marking from it would hide which reply was
  const fresh = thread.isFetchedAfterMount;
  const seen = data && fresh ? threadSeenOp(data) : null;

  // Read once, as the thread opens: marking it as read must not move the line nor the scroll
  const [firstNew, setFirstNew] = useState<string | null | undefined>(undefined);
  if (firstNew === undefined && data && fresh) setFirstNew(data.replies.find((r) => r.unread)?.op ?? null);

  // Opening it shows every reply: what is on screen is read, once the panel holds it and the tab is in view
  useEffect(() => {
    if (!seen || !onSeen) return;
    const mark = () => {
      if (document.visibilityState === 'visible') onSeen(seen);
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [seen, onSeen]);

  // It opens at the reply a link names (the bell's), or at the first new one, which may be far down.
  // In the middle: at the edge the box to reply would cover it
  const at = aim ?? firstNew ?? null;
  const holds = at !== null && (data?.replies.some((r) => r.op === at) ?? false);
  useEffect(() => {
    if (holds && at) showReply(at);
  }, [holds, at]);

  // The person's own reply comes with the next read: it is shown then, wherever the thread stood
  const follow = useRef(false);
  const last = data?.replies[data.replies.length - 1];
  const lastOp = last?.op;
  const lastMine = last !== undefined && last.by.chat === null && last.by.person === scope.me.person;
  useEffect(() => {
    if (!follow.current || !lastOp || !lastMine) return;
    follow.current = false;
    showReply(lastOp);
  }, [lastOp, lastMine]);
  const posted = () => {
    follow.current = true;
  };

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
      <Message data={{ ...data.root, root: data.root.op }} inThread unread={data.root.unread} />
      <div className="ch-day ch-day-thread">{data.replies.length > 0 ? t('replies', { count: data.root.replies.count, n: formatNumber(data.root.replies.count) }) : t('thread.none')}</div>
      {data.omitted !== undefined && data.omitted > 0 && <p className="ch-omitted">{t('thread.omitted', { count: data.omitted, n: formatNumber(data.omitted) })}</p>}
      {data.replies.map((reply) => (
        <Fragment key={reply.op}>
          {reply.op === firstNew && (
            <div className="ch-new" data-testid="channel-thread-new">
              {t('new')}
            </div>
          )}
          <Message data={reply} inThread unread={reply.unread} />
        </Fragment>
      ))}
    </>
  );

  if (scope.narrow) {
    return (
      <div className="ch-thread-screen ch-phone" data-testid="channel-thread">
        <PhoneHeader className="project-phone-head" title={title} subtitle={where} back={{ label: t('thread.back'), onBack: onClose }} />
        <div className="ch-panel-body">{body}</div>
        {scope.writes && data && (
          <div className="ch-panel-foot">
            <Composer key={data.root.op} replyTo={data.root.op} onPosted={posted} />
          </div>
        )}
      </div>
    );
  }

  return (
    <aside
      className="ch-panel"
      aria-label={`${title} ${where}`}
      data-testid="channel-thread"
      // Escape from inside the panel closes it; a menu or a list open in it takes its own Escape first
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
      {scope.writes && data && (
        <div className="ch-panel-foot">
          <Composer key={data.root.op} replyTo={data.root.op} onPosted={posted} />
        </div>
      )}
    </aside>
  );
}
