import type { SharedProjectChannelThread } from '@claudio/shared';
import { X } from 'lucide-react';
import { useEffect } from 'react';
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

/**
 * A thread: its root on top, the replies oldest first, and the box to reply. A side panel beside
 * the stream on a desktop; on a phone the whole screen, with a back arrow to the channel (decision C5).
 */
export function Thread({ op, aim, onClose, onSeen }: { op: string; aim: string | null; onClose: () => void; onSeen: (op: string) => void }) {
  const { t } = useTranslation('channel');
  const scope = useChannelScope();
  const thread = useChannelThread(scope.projectId, op, true);
  const data = thread.data;
  const seen = data ? threadSeenOp(data) : null;

  // Opening it shows every reply: what is on screen is read, once the panel holds it and the tab is in view
  useEffect(() => {
    if (!seen) return;
    const mark = () => {
      if (document.visibilityState === 'visible') onSeen(seen);
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [seen, onSeen]);

  // A link to one reply (the bell's) shows that reply, which may be far down a long thread
  const holdsAim = aim !== null && (data?.replies.some((r) => r.op === aim) ?? false);
  useEffect(() => {
    if (holdsAim && aim) document.querySelector(`[data-testid=channel-thread] [data-op="${CSS.escape(aim)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [holdsAim, aim]);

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
      {data.omitted !== undefined && data.omitted > 0 && <p className="muted">{t('thread.omitted', { count: data.omitted, n: formatNumber(data.omitted) })}</p>}
      {data.replies.map((reply) => (
        <Message key={reply.op} data={reply} inThread unread={reply.unread} />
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
            <Composer key={data.root.op} replyTo={data.root.op} />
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
          <Composer key={data.root.op} replyTo={data.root.op} />
        </div>
      )}
    </aside>
  );
}
