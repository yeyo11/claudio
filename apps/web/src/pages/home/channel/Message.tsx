import type { SharedProjectAuthor, SharedProjectChannelEvent, SharedProjectChannelItem, SharedProjectChannelReaction, SharedProjectChannelReplies } from '@claudio/shared';
import { CircleCheck, Copy, Ellipsis, Lock, MessageSquare, Plus, RefreshCw, Reply, ShieldCheck, Smile, Sparkles, UserPlus, type LucideIcon } from 'lucide-react';
import { Suspense, useRef, type PointerEvent as ReactPointerEvent, type Ref } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { MoreActions, Tooltip } from '@claudio/ui/components/controls';
import { ICON_SM, Monogram } from '@claudio/ui/components/icons';
import { markHue, MemberWord, PersonMark } from '@claudio/ui/components/marks';
import { LazyMarkdown } from '@claudio/ui/components/LazyMarkdown';
import { formatDateTime, formatList, formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { trackerWords } from '../../../lib/trackers';
import { useChannelScope, type ChannelTarget } from './context';
import { ownChatPath } from './model';
import { PickerPopover } from './Picker';

/*
 * One message of the channel, a post or a reply, and the one-line events between them, as the
 * previews draw them (docs/design-system/mesh-previews/channel.html). Text is a member's words:
 * Markdown through the app's renderer, which never interprets HTML and shows an image as a link, so
 * nothing a member writes loads anything by itself. Nothing here is live, so nothing moves.
 */

/** How long a finger rests on a message before its sheet opens */
const LONG_PRESS_MS = 500;

/** The name a message is signed with: the person's own (decision C3), or "Ana's agent" */
export function useAuthorName() {
  const { t } = useTranslation('channel');
  return (by: SharedProjectAuthor): string => (by.chat ? t('agentOf', { name: by.personName || by.deviceName }) : by.personName || by.deviceName);
}

function Time({ at }: { at: string }) {
  return (
    <time className="ch-time" dateTime={at} title={formatDateTime(at)}>
      {timeAgo(at)}
    </time>
  );
}

export function Reactions({ op, reactions, omitted = 0 }: { op: string; reactions: readonly SharedProjectChannelReaction[]; omitted?: number }) {
  const { t } = useTranslation('channel');
  const scope = useChannelScope();
  if (reactions.length === 0) return null;
  return (
    <div className="ch-reacts">
      {reactions.map((r) => {
        const names = formatList(r.people.map((p) => p.name || '?'));
        const pill = (
          <span className="pill">
            <span>{r.emoji}</span>
            <span className="tnum">{formatNumber(r.count)}</span>
          </span>
        );
        return scope.writes ? (
          <Tooltip key={r.emoji} content={t('reaction.pill', { emoji: r.emoji, n: formatNumber(r.count), names })}>
            <button
              type="button"
              className={`ch-react${r.mine ? ' mine' : ''}`}
              aria-pressed={r.mine}
              aria-label={t(r.mine ? 'reaction.pillMine' : 'reaction.pillAdd', { emoji: r.emoji, n: formatNumber(r.count), names })}
              onClick={() => scope.react(op, r.emoji, !r.mine)}
            >
              {pill}
            </button>
          </Tooltip>
        ) : (
          <span key={r.emoji} className={`ch-react${r.mine ? ' mine' : ''}`} role="img" aria-label={t('reaction.pill', { emoji: r.emoji, n: formatNumber(r.count), names })}>
            {pill}
          </span>
        );
      })}
      {omitted > 0 && (
        <Tooltip content={t('reaction.omitted', { count: omitted, n: formatNumber(omitted) })}>
          <span className="ch-react" role="img" aria-label={t('reaction.omitted', { count: omitted, n: formatNumber(omitted) })}>
            <span className="pill tnum">+{formatNumber(omitted)}</span>
          </span>
        </Tooltip>
      )}
      {scope.writes && !scope.touch && (
        <PickerPopover
          purpose="react"
          onPick={(emoji) => scope.react(op, emoji, true)}
          trigger={
            <button type="button" className="ch-react add" aria-label={t('actions.react')}>
              <span className="pill">
                <Plus {...ICON_SM} />
              </span>
            </button>
          }
        />
      )}
    </div>
  );
}

function ThreadLink({ root, replies }: { root: string; replies: SharedProjectChannelReplies }) {
  const { t } = useTranslation('channel');
  const scope = useChannelScope();
  if (replies.count === 0) return null;
  return (
    <button type="button" className="ch-thread" onClick={() => scope.openThread(root)} data-testid="channel-thread-link">
      <Reply {...ICON_SM} />
      <span>{t('replies', { count: replies.count, n: formatNumber(replies.count) })}</span>
      {replies.unread > 0 && <span className="ch-thread-new">· {t('newReplies', { count: replies.unread, n: formatNumber(replies.unread) })}</span>}
      {replies.lastAt && <span className="ch-thread-last">· {t('lastReply', { when: timeAgo(replies.lastAt) })}</span>}
    </button>
  );
}

/** The floating bar of a message, shown on hover and while focus is inside it: react, reply, more */
function ActionBar({ target, inThread }: { target: ChannelTarget; inThread: boolean }) {
  const { t } = useTranslation('channel');
  const scope = useChannelScope();
  return (
    <div className="ch-actions" role="toolbar" aria-label={t('actions.bar')}>
      {scope.writes && (
        <PickerPopover
          purpose="react"
          onPick={(emoji) => scope.react(target.op, emoji, true)}
          trigger={
            <button type="button" className="icon-btn" aria-label={t('actions.react')}>
              <Smile {...ICON_SM} />
            </button>
          }
        />
      )}
      {!inThread && (
        <button type="button" className="icon-btn" aria-label={scope.writes ? t('actions.reply') : t('actions.openThread')} onClick={() => scope.openThread(target.root)}>
          <Reply {...ICON_SM} />
        </button>
      )}
      <MoreActions label={t('actions.more')} entries={[{ id: 'copy', label: t('actions.copy'), icon: Copy, onSelect: () => scope.copy(target.text) }]} />
    </div>
  );
}

/** A long press opens the message's sheet on a touch screen; a move or a lift before then is a scroll or a tap */
function useLongPress(open: () => void) {
  const timer = useRef<number | null>(null);
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    onPointerDown: (event: ReactPointerEvent) => {
      if (event.pointerType !== 'touch') return;
      cancel();
      timer.current = window.setTimeout(() => {
        timer.current = null;
        open();
      }, LONG_PRESS_MS);
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerMove: cancel,
    onPointerLeave: cancel,
  };
}

export interface MessageData {
  op: string;
  root: string;
  by: SharedProjectAuthor;
  at: string;
  text: string;
  reactions: readonly SharedProjectChannelReaction[];
  /** Distinct emoji left out of `reactions` */
  reactionsOmitted?: number;
  replies?: SharedProjectChannelReplies;
}

/**
 * A post or a reply. `cont` folds it into the author's group above it: no mark and no head. An
 * agent's post carries its square mark and "Agente de Ana", no rail (decision C2); its chat is a link
 * only when it is this person's own chat, on this device.
 */
export function Message({ data, cont = false, inThread = false, unread = false, rowRef }: { data: MessageData; cont?: boolean; inThread?: boolean; unread?: boolean; rowRef?: Ref<HTMLElement> }) {
  const { t } = useTranslation('channel');
  const scope = useChannelScope();
  const authorName = useAuthorName();
  const agent = data.by.chat !== null;
  const mine = data.by.person === scope.me.person;
  const name = authorName(data.by);
  const chat = ownChatPath(data.by, scope.me);
  const target: ChannelTarget = { op: data.op, root: data.root, text: data.text, author: name, at: data.at };
  const press = useLongPress(() => scope.openSheet(target));
  return (
    <article
      ref={rowRef}
      className={['ch-msg', cont ? 'cont' : '', agent ? 'agent' : '', scope.touch ? 'touch' : ''].filter(Boolean).join(' ')}
      data-op={data.op}
      data-unread={unread || undefined}
      aria-label={name}
      data-testid="channel-message"
      {...(scope.touch ? press : {})}
      onContextMenu={scope.touch ? (event) => event.preventDefault() : undefined}
    >
      {!cont &&
        (agent ? (
          <Monogram name={name} size={28} hue={markHue(data.by.person)} glyph={Sparkles} className="ch-agent-mark" />
        ) : (
          <PersonMark person={data.by.person} name={data.by.personName || data.by.deviceName} size={28} className="ch-av" />
        ))}
      <div className="ch-body">
        {!cont && (
          <div className="ch-head">
            <span className="ch-name">{name}</span>
            {!agent && !mine && <MemberWord />}
            <Time at={data.at} />
          </div>
        )}
        <div className="ch-text rich md">
          {/* Lazy: a renderer chunk that would not load leaves the text as typed, not the whole tab failed */}
          <Suspense fallback={<div className="prose">{data.text}</div>}>
            <LazyMarkdown text={data.text} inline={scope.inline} />
          </Suspense>
        </div>
        <Reactions op={data.op} reactions={data.reactions} omitted={data.reactionsOmitted} />
        {data.replies && !inThread && <ThreadLink root={data.root} replies={data.replies} />}
        {chat && (
          <Link to={chat} className="ch-chatlink">
            <MessageSquare {...ICON_SM} />
            <span>{t('openChat')}</span>
          </Link>
        )}
      </div>
      {scope.touch ? (
        // The long press is a shortcut nobody is told about: this is the way in that shows, and that a keyboard reaches
        <button type="button" className="icon-btn ch-more" aria-label={t('actions.more')} aria-haspopup="dialog" onClick={() => scope.openSheet(target)}>
          <Ellipsis {...ICON_SM} />
        </button>
      ) : (
        <ActionBar target={target} inThread={inThread} />
      )}
    </article>
  );
}

const EVENT_ICON: Record<SharedProjectChannelEvent['kind'], LucideIcon> = {
  claim: Lock,
  decision: ShieldCheck,
  done: CircleCheck,
  tracker: RefreshCw,
  joined: UserPlus,
};

/** An item an event names: its key, boxed as the board writes it, or its title when this device has no key */
function Item({ item }: { item: SharedProjectChannelItem }) {
  if (item.key) return <span className="workitem-key boxed">{item.key}</span>;
  return <span className="ch-item-title">{item.title}</span>;
}

/** A one-line event between the messages, as a pull request's timeline draws one; never replied to */
export function EventLine({ event }: { event: SharedProjectChannelEvent }) {
  const { t } = useTranslation('channel');
  const Icon = EVENT_ICON[event.kind];
  const who = <span className="ch-who" />;
  const tone = event.kind === 'decision' || event.kind === 'done' ? ' c-ok' : '';
  let text;
  switch (event.kind) {
    case 'claim':
      text = (
        <Trans t={t} i18nKey={event.by.chat ? 'event.claimAgent' : 'event.claim'} values={{ name: event.by.personName || event.by.deviceName }} components={{ who, item: <Item item={event.item} /> }} />
      );
      break;
    case 'decision': {
      const names = formatList(event.approvers.map((p) => p.name).filter(Boolean));
      text = <Trans t={t} i18nKey={names ? 'event.decision' : 'event.decisionNoNames'} values={{ names, title: event.title }} components={{ who }} />;
      break;
    }
    case 'done':
      text = <Trans t={t} i18nKey="event.done" components={{ item: <Item item={event.item} /> }} />;
      break;
    case 'tracker': {
      // The member first: a device's name is its owner's choice, so alone it could read as another person
      const named = event.by.personName !== '' && event.by.deviceName !== '';
      text = (
        <Trans
          t={t}
          i18nKey={named ? 'event.tracker' : 'event.trackerOneName'}
          values={{ name: event.by.personName || event.by.deviceName, device: event.by.deviceName, tracker: trackerWords(event.tracker).label }}
          components={{ who }}
        />
      );
      break;
    }
    case 'joined':
      text = <Trans t={t} i18nKey="event.joined" values={{ name: event.person.name }} components={{ who }} />;
      break;
  }
  return (
    <div className="ch-sys" data-testid="channel-event" data-kind={event.kind}>
      <span className={`ch-sysico${tone}`} aria-hidden>
        <Icon {...ICON_SM} />
      </span>
      <span className="ch-sys-text">{text}</span>
      <Time at={event.at} />
    </div>
  );
}
