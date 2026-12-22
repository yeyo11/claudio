import * as RadixPopover from '@radix-ui/react-popover';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AtSign, SendHorizontal, Smile } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { LAYER_ATTR, layerCollisionPadding } from '@claudio/ui/components/controls/layer';
import { ICON_SM } from '@claudio/ui/components/icons';
import { PersonMark } from '@claudio/ui/components/marks';
import { ApiRequestError } from '../../../api';
import { sharingApi, sharingKeys } from '../../../lib/api/sharing';
import { useChannelScope } from './context';
import { applyMention, matchMentionables, mentionQuery } from './model';
import { PickerPopover, StableLabel } from './Picker';

/** The refusals of the channel's routes a person can do something about, in their words */
const KNOWN: Record<string, 'reservedText' | 'noSuchPost' | 'badEmoji'> = {
  'channel.reserved-text': 'reservedText',
  'channel.no-such-post': 'noSuchPost',
  'channel.bad-emoji': 'badEmoji',
};

export function channelRefusal(error: unknown): 'reservedText' | 'noSuchPost' | 'badEmoji' | 'fallback' {
  return (error instanceof ApiRequestError && error.code && KNOWN[error.code]) || 'fallback';
}

/** How many members the `@` list shows at once */
const MENTION_ROWS = 6;

/**
 * The channel's box: a chat's composer without the energy border, since a draft is a person's, not
 * an agent's turn. `@` lists the members as the person types (the arrows move, Enter or Tab picks,
 * Escape closes) and Enter sends. With `replyTo` it answers in that thread; key it by that op, so
 * a refusal or a post on its way in one thread never shows in another.
 */
export function Composer({ replyTo = null, onPosted }: { replyTo?: string | null; onPosted?: () => void }) {
  const { t } = useTranslation('channel');
  const scope = useChannelScope();
  const client = useQueryClient();
  const box = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const draftKey = replyTo ?? '';
  const text = useSyncExternalStore(
    scope.drafts.subscribe,
    () => scope.drafts.get(draftKey),
    () => scope.drafts.get(draftKey),
  );
  const setText = (next: string) => scope.drafts.set(draftKey, next);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);

  const query = mentionQuery(text, caret);
  const matches = useMemo(() => (query ? matchMentionables(scope.people, query.query).slice(0, MENTION_ROWS) : []), [scope.people, query?.query, query]);
  const open = query !== null && matches.length > 0 && dismissed !== text;
  const index = Math.min(active, Math.max(0, matches.length - 1));
  useEffect(() => setActive(0), [query?.query]);

  const post = useMutation({
    mutationFn: (body: string) => sharingApi.channelPost(scope.projectId, { text: body, ...(replyTo ? { replyTo } : {}) }),
    onSuccess: (_, body) => {
      if (scope.drafts.clearSent(draftKey, body)) setCaret(0);
      void client.invalidateQueries({ queryKey: sharingKeys.channel(scope.projectId) });
      onPosted?.();
    },
  });

  const put = (next: string, at: number) => {
    setText(next);
    setCaret(at);
    // The caret goes where the inserted text ends, once React has written the value
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
    });
  };

  const pick = (name: string) => {
    if (!query) return;
    const next = applyMention(text, { start: query.start, caret }, name);
    put(next.text, next.caret);
  };

  const insert = (piece: string) => {
    const from = box.current?.selectionStart ?? text.length;
    const to = box.current?.selectionEnd ?? from;
    put(text.slice(0, from) + piece + text.slice(to), from + piece.length);
  };

  const send = () => {
    const body = text.trim();
    if (!body || post.isPending) return;
    post.mutate(body);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (open) {
      const current = matches[index];
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActive((index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) {
        if (current) {
          event.preventDefault();
          pick(current.name);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(text);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      send();
    }
  };

  const track = () => setCaret(box.current?.selectionStart ?? 0);
  const label = replyTo ? t('composer.replyLabel') : t('composer.label');
  const placeholder = replyTo ? t('composer.replyPlaceholder') : t('composer.placeholder', { project: scope.projectName });
  const problem = post.error ? channelRefusal(post.error) : null;
  const empty = text.trim() === '';

  const field = (
    <label className="ch-input">
      <span className="sr-only">{label}</span>
      <textarea
        ref={box}
        rows={1}
        value={text}
        placeholder={placeholder}
        onChange={(event) => {
          setText(event.target.value);
          setCaret(event.target.selectionStart);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={track}
        onClick={track}
        onSelect={track}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${String(index)}` : undefined}
        data-testid={replyTo ? 'channel-reply-input' : 'channel-input'}
      />
    </label>
  );

  const mentionButton = (
    <button type="button" className="icon-btn" aria-label={t('composer.mention')} onClick={() => insert(text.length > 0 && !/\s$/.test(text.slice(0, box.current?.selectionStart ?? text.length)) ? ' @' : '@')}>
      <AtSign {...ICON_SM} />
    </button>
  );

  const sendButton = replyTo ? (
    <button type="button" className="btn btn-small" disabled={empty || post.isPending} onClick={send} data-testid="channel-reply-send">
      <StableLabel shown={post.isPending ? t('composer.sending') : t('composer.reply')} held={post.isPending ? t('composer.reply') : t('composer.sending')} />
    </button>
  ) : (
    <button type="button" className="icon-btn" aria-label={post.isPending ? t('composer.sending') : t('composer.send')} disabled={empty || post.isPending} onClick={send} data-testid="channel-send">
      <SendHorizontal {...ICON_SM} />
    </button>
  );

  return (
    <div className="ch-compose">
      <RadixPopover.Root open={open} onOpenChange={(next) => !next && setDismissed(text)}>
        <RadixPopover.Anchor asChild>
          {scope.narrow ? (
            <div className="ch-composer ch-composer-phone">
              {mentionButton}
              {field}
              {sendButton}
            </div>
          ) : (
            <div className="ch-composer">
              {field}
              <div className="ch-tools">
                {mentionButton}
                {!replyTo && (
                  <PickerPopover
                    purpose="insert"
                    onPick={insert}
                    trigger={
                      <button type="button" className="icon-btn" aria-label={t('composer.emoji')}>
                        <Smile {...ICON_SM} />
                      </button>
                    }
                  />
                )}
                <span className="ch-tools-gap" />
                <span className="composer-keys ch-enter">
                  <Trans t={t} i18nKey="composer.enterSends" components={{ kbd: <kbd /> }} />
                </span>
                {sendButton}
              </div>
            </div>
          )}
        </RadixPopover.Anchor>
        <RadixPopover.Portal>
          <RadixPopover.Content
            aria-label={t('composer.members', { project: scope.projectName })}
            {...LAYER_ATTR}
            className="menu ch-mention-menu"
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={layerCollisionPadding()}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => event.target instanceof Element && event.target.closest('.ch-composer') && event.preventDefault()}
          >
            <div className="menu-group-label" aria-hidden>{t('composer.members', { project: scope.projectName })}</div>
            <div className="menu-viewport" role="listbox" id={listId} aria-label={t('composer.members', { project: scope.projectName })}>
              {matches.map((person, i) => (
                <div
                  key={person.person}
                  id={`${listId}-${String(i)}`}
                  role="option"
                  aria-selected={i === index}
                  data-highlighted={i === index ? '' : undefined}
                  className="menu-item"
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(person.name)}
                >
                  <PersonMark person={person.person} name={person.name} size={24} />
                  <span className="menu-item-text">{person.name}</span>
                  {person.me && <span className="ch-mention-you">{t('composer.you')}</span>}
                </div>
              ))}
            </div>
          </RadixPopover.Content>
        </RadixPopover.Portal>
      </RadixPopover.Root>
      {problem && (
        <p className="ch-problem tone-bad" role="alert" data-testid="channel-problem">
          {t(`errors.${problem}`)}
        </p>
      )}
      {!replyTo && <p className="ch-hint">{t('composer.hint')}</p>}
    </div>
  );
}
