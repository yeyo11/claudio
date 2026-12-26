import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SendHorizontal } from 'lucide-react';
import { useSyncExternalStore, type KeyboardEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ICON_SM } from '@claudio/ui/components/icons';
import { ApiRequestError } from '../../../api';
import { myDevicesApi, myDevicesKeys } from '../../../lib/api/my-devices';
import { StableLabel } from '../channel/Picker';
import { useMyDevicesScope } from './context';

/** Why a post was refused, in the person's words: the text bound, else a sentence of ours, never the server's English */
export function postRefusal(error: unknown): 'tooLong' | 'forked' | 'fallback' {
  if (!(error instanceof ApiRequestError)) return 'fallback';
  // A device whose own history forked writes no more here: trying again never works
  return error.code === 'my-devices.too-large' ? 'tooLong' : error.code === 'my-devices.forked' ? 'forked' : 'fallback';
}

/**
 * The tab's box: the Canal tab's (`.ch-composer`), without mentions or emoji, since every reader is
 * the person. Enter sends. With `replyTo` it answers in that thread; key it by that op, so a refusal
 * in one thread never shows in another.
 */
export function Composer({ replyTo = null, onPosted }: { replyTo?: string | null; onPosted?: () => void }) {
  const { t } = useTranslation('myDevices');
  const scope = useMyDevicesScope();
  const client = useQueryClient();
  const draftKey = replyTo ?? '';
  const text = useSyncExternalStore(
    scope.drafts.subscribe,
    () => scope.drafts.get(draftKey),
    () => scope.drafts.get(draftKey),
  );
  const post = useMutation({
    mutationFn: (body: string) => myDevicesApi.post(scope.projectId, { text: body, ...(replyTo ? { replyTo } : {}) }),
    onSuccess: (_, body) => {
      scope.drafts.clearSent(draftKey, body);
      void client.invalidateQueries({ queryKey: myDevicesKeys.project(scope.projectId) });
      onPosted?.();
    },
  });
  const send = () => {
    const body = text.trim();
    if (!body || post.isPending) return;
    post.mutate(body);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      send();
    }
  };
  const label = replyTo ? t('composer.replyLabel') : t('composer.label');
  const placeholder = replyTo ? t('composer.replyPlaceholder') : t('composer.placeholder', { project: scope.projectName });
  const empty = text.trim() === '';
  const field = (
    <label className="ch-input">
      <span className="sr-only">{label}</span>
      <textarea
        rows={1}
        value={text}
        placeholder={placeholder}
        onChange={(event) => scope.drafts.set(draftKey, event.target.value)}
        onKeyDown={onKeyDown}
        data-testid={replyTo ? 'my-devices-reply-input' : 'my-devices-input'}
      />
    </label>
  );
  const sendButton = replyTo ? (
    <button type="button" className="btn btn-small" disabled={empty || post.isPending} onClick={send} data-testid="my-devices-reply-send">
      <StableLabel shown={post.isPending ? t('composer.sending') : t('composer.reply')} held={post.isPending ? t('composer.reply') : t('composer.sending')} />
    </button>
  ) : (
    <button type="button" className="icon-btn" aria-label={post.isPending ? t('composer.sending') : t('composer.send')} disabled={empty || post.isPending} onClick={send} data-testid="my-devices-send">
      <SendHorizontal {...ICON_SM} />
    </button>
  );
  return (
    <div className="ch-compose">
      {scope.narrow ? (
        <div className="ch-composer ch-composer-phone">
          {field}
          {sendButton}
        </div>
      ) : (
        <div className="ch-composer">
          {field}
          <div className="ch-tools">
            <span className="ch-tools-gap" />
            <span className="composer-keys ch-enter">
              <Trans t={t} i18nKey="composer.enterSends" components={{ kbd: <kbd /> }} />
            </span>
            {sendButton}
          </div>
        </div>
      )}
      {post.error && (
        <p className="ch-problem tone-bad" role="alert" data-testid="my-devices-problem">
          {t(`errors.${postRefusal(post.error)}`)}
        </p>
      )}
      {!replyTo && <p className="ch-hint">{t('composer.hint')}</p>}
    </div>
  );
}
