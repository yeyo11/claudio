import type { MyDevicesAuthor, MyDevicesGap, MyDevicesHidden, MyDevicesPost, MyDevicesThread } from '@claudio/shared';
import { Copy, Ellipsis, Eraser, EyeOff, MessageSquare, Reply, Send, Sparkles } from 'lucide-react';
import { Suspense, type Ref } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { MoreActions, type MenuEntry } from '@claudio/ui/components/controls';
import { ICON_SM, Monogram } from '@claudio/ui/components/icons';
import { markHue, PersonMark } from '@claudio/ui/components/marks';
import { LazyMarkdown } from '@claudio/ui/components/LazyMarkdown';
import { formatDateTime, formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { useMyDevicesScope, type MyDevicesTarget } from './context';
import { unreadReplies } from './model';

/*
 * One post of the My devices tab, a post or a reply, drawn with the Canal tab's classes (`.ch-msg`):
 * the person's own hand under their mark and name with the device it was written on, or an agent's
 * square mark and "Agente en PC-Rati". No reactions in the first version (plan Q14). Text is an
 * agent's words: Markdown through the app's renderer, which never interprets HTML. Nothing here is
 * live, so nothing moves.
 */

/** The name a post is signed with: "Agente en PC-Rati", or the person's own name (else "Tú") */
export function useAuthorName() {
  const { t } = useTranslation('myDevices');
  const scope = useMyDevicesScope();
  return (by: MyDevicesAuthor): string => (by.chat ? t('agentOn', { device: by.deviceName }) : scope.me.personName || t('you'));
}

function Time({ at }: { at: string }) {
  return (
    <time className="ch-time" dateTime={at} title={formatDateTime(at)}>
      {timeAgo(at)}
    </time>
  );
}

/** The address of a chat an agent's post came from, only when it runs on this device */
export function ownChatPath(by: MyDevicesAuthor): string | null {
  return by.chat && by.self ? `/chats/${encodeURIComponent(by.chat)}` : null;
}

/** "Copiar texto", and "Publicar en el canal del proyecto" when the project is shared */
export function postEntries(t: TFunction<'myDevices'>, target: MyDevicesTarget, copy: (text: string) => void, publish: ((text: string) => Promise<void>) | null): MenuEntry[] {
  const entries: MenuEntry[] = [{ id: 'copy', label: t('actions.copy'), icon: Copy, onSelect: () => copy(target.text) }];
  if (publish) entries.push({ id: 'publish', label: t('actions.publish'), icon: Send, onSelect: () => void publish(target.text) });
  return entries;
}

function ThreadLink({ thread }: { thread: MyDevicesThread }) {
  const { t } = useTranslation('myDevices');
  const scope = useMyDevicesScope();
  if (thread.replyCount === 0) return null;
  const fresh = unreadReplies(thread);
  return (
    <button type="button" className="ch-thread" onClick={() => scope.openThread(thread.post.op)} data-testid="my-devices-thread-link">
      <Reply {...ICON_SM} />
      <span>{t('replies', { count: thread.replyCount, n: formatNumber(thread.replyCount) })}</span>
      {fresh > 0 && <span className="ch-thread-new">· {t('newReplies', { count: fresh, n: formatNumber(fresh) })}</span>}
      <span className="ch-thread-last">· {t('lastReply', { when: timeAgo(thread.lastActivityAt) })}</span>
    </button>
  );
}

/**
 * A post or a reply. `cont` folds it into the author's group above it: no mark and no head. A post
 * carries its thread (the link to its replies); a reply in the thread panel does not.
 */
export function Post({ post, thread, cont = false, rowRef }: { post: MyDevicesPost; thread?: MyDevicesThread; cont?: boolean; rowRef?: Ref<HTMLElement> }) {
  const { t } = useTranslation('myDevices');
  const scope = useMyDevicesScope();
  const authorName = useAuthorName();
  const agent = post.by.chat !== null;
  const name = authorName(post.by);
  const chat = ownChatPath(post.by);
  const root = post.root ?? post.op;
  const target: MyDevicesTarget = { op: post.op, root, text: post.text, author: name, at: post.at };
  const person = scope.me.person ?? post.by.device;
  return (
    <article
      ref={rowRef}
      className={['ch-msg', cont ? 'cont' : '', agent ? 'agent' : '', scope.touch ? 'touch' : ''].filter(Boolean).join(' ')}
      data-op={post.op}
      data-unread={post.unread || undefined}
      aria-label={name}
      data-testid="my-devices-post"
    >
      {!cont &&
        (agent ? (
          <Monogram name={name} size={28} hue={markHue(person)} glyph={Sparkles} className="ch-agent-mark" />
        ) : (
          <PersonMark person={person} name={scope.me.personName || name} size={28} className="ch-av" />
        ))}
      <div className="ch-body">
        {!cont && (
          <div className="ch-head">
            <span className="ch-name">{name}</span>
            {!agent && <span className="md-device muted">{t('onDevice', { device: post.by.deviceName })}</span>}
            <Time at={post.at} />
          </div>
        )}
        <div className="ch-text rich md">
          {/* Lazy: a renderer chunk that would not load leaves the text as typed, not the whole tab failed */}
          <Suspense fallback={<div className="prose">{post.text}</div>}>
            <LazyMarkdown text={post.text} />
          </Suspense>
        </div>
        {thread && <ThreadLink thread={thread} />}
        {chat && (
          <Link to={chat} className="ch-chatlink">
            <MessageSquare {...ICON_SM} />
            <span>{t('openChat')}</span>
          </Link>
        )}
      </div>
      {scope.touch ? (
        <button type="button" className="icon-btn ch-more" aria-label={t('actions.more')} aria-haspopup="dialog" onClick={() => scope.openSheet(target)}>
          <Ellipsis {...ICON_SM} />
        </button>
      ) : (
        <div className="ch-actions" role="toolbar" aria-label={t('actions.bar')}>
          {thread && (
            <button type="button" className="icon-btn" aria-label={t('actions.reply')} onClick={() => scope.openThread(root)}>
              <Reply {...ICON_SM} />
            </button>
          )}
          <MoreActions label={t('actions.more')} entries={postEntries(t, target, scope.copy, scope.publish)} />
        </div>
      )}
    </article>
  );
}

/** The line in place of a device's cleared history: "Las publicaciones anteriores se borraron en PC-Yeyo" */
export function GapLine({ gap }: { gap: MyDevicesGap }) {
  const { t } = useTranslation('myDevices');
  return (
    <div className="ch-sys" data-testid="my-devices-gap">
      <span className="ch-sysico" aria-hidden>
        <Eraser {...ICON_SM} />
      </span>
      <span className="ch-sys-text">{t('gap', { device: gap.deviceName })}</span>
      {gap.before && <Time at={gap.before} />}
    </div>
  );
}

/** The line in place of a revoked device's posts, kept and left out */
export function HiddenLine({ hidden }: { hidden: MyDevicesHidden }) {
  const { t } = useTranslation('myDevices');
  return (
    <div className="ch-sys" data-testid="my-devices-hidden">
      <span className="ch-sysico" aria-hidden>
        <EyeOff {...ICON_SM} />
      </span>
      <span className="ch-sys-text">{t('hidden', { count: hidden.count, n: formatNumber(hidden.count), device: hidden.deviceName })}</span>
    </div>
  );
}
