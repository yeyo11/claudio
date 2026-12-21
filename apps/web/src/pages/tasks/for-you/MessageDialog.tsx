import type { ForYouEntry, ForYouPage, SharedProjectMessage } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Dialog } from '@claudio/ui/components/Dialog';
import { Sheet } from '@claudio/ui/components/controls/Sheet';
import { useToast } from '@claudio/ui/components/Toast';
import { timeAgo } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { useProjects } from '../../../api';
import { meshProjectKeys, meshProjectsApi } from '../../../lib/api/mesh-projects';
import { quotedForChat, senderName } from './model';

/*
 * A message a member (or an agent of theirs) wrote to the person rather than to a chat, opened from
 * *For you*, the bell or the Home widget: their words, a reply that goes back to them as a message to
 * their person, or a new chat in the project seeded with it (docs/for-you-screen.md, "Messages").
 * The text is theirs: shown as written, never as Claudio's.
 */

const FORM_ID = 'for-you-reply-form';
/** The server's bound on a message, in characters */
const MAX_TEXT = 32 * 1024;

export function MessageDialog({ entry, message, onClose }: { entry: ForYouEntry; message: SharedProjectMessage; onClose: () => void }) {
  const { t } = useTranslation('mesh');
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const phone = useMediaQuery(NARROW);
  const projects = useProjects(false).data ?? [];
  const [reply, setReply] = useState('');
  const [touched, setTouched] = useState(false);
  const name = senderName(message);
  const path = projects.find((p) => p.id === entry.projectId)?.path ?? null;
  const empty = reply.trim().length === 0;

  const send = useMutation({
    mutationFn: () => meshProjectsApi.sendMessage(entry.projectId, { to: message.by.person, text: reply }),
    onSuccess: () => {
      // An answered message leaves For you; the row goes now rather than a read later
      queryClient.setQueriesData<ForYouPage>({ queryKey: meshProjectKeys.forYou }, (page) =>
        page && page.entries.some((e) => e.key === entry.key) ? { ...page, entries: page.entries.filter((e) => e.key !== entry.key), total: Math.max(page.total - 1, 0) } : page,
      );
      void queryClient.invalidateQueries({ queryKey: meshProjectKeys.forYou });
      toast.success(t('forYou.message.sent', { name }));
      onClose();
    },
    onError: (error) => toast.error(t('forYou.message.sendFailed'), error),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!empty && !send.isPending) send.mutate();
  };

  const openChat = () => {
    if (!path) return;
    const prompt = t('forYou.message.chatPrompt', { name, project: entry.projectName, quote: quotedForChat(message.text) });
    onClose();
    navigate(`/chats/new?cwd=${encodeURIComponent(path)}`, { state: { prompt } });
  };

  const title = t('forYou.message.title', { name });
  const body = (
    <form id={FORM_ID} className={`for-you-message${phone ? ' is-sheet' : ''}`} onSubmit={submit}>
      <p className="small muted for-you-message-meta">
        {message.agent ? t('forYou.message.byAgent', { agent: message.agent, project: entry.projectName }) : t('forYou.message.byPerson', { project: entry.projectName })}
        {' · '}
        <span className="tnum">{timeAgo(message.at)}</span>
      </p>
      {/* A long message scrolls in its own box on a desktop, so the box takes the keyboard; the sheet scrolls as one */}
      <blockquote className="for-you-message-text" tabIndex={phone ? undefined : 0} role="region" aria-label={t('forYou.message.words', { name })}>
        {message.text}
      </blockquote>
      <label className="field field-area">
        <span className="field-label">{t('forYou.message.reply')}</span>
        <textarea
          rows={4}
          maxLength={MAX_TEXT}
          value={reply}
          data-autofocus
          aria-required
          aria-invalid={touched && empty}
          aria-describedby={touched && empty ? 'for-you-reply-error' : undefined}
          placeholder={t('forYou.message.replyPlaceholder', { name })}
          onChange={(e) => setReply(e.target.value)}
        />
      </label>
      {/* Its room is kept while it is hidden, so pressing Send with nothing written moves nothing */}
      <p id="for-you-reply-error" className={`field-error small${touched && empty ? '' : ' field-hint-reserved'}`} role={touched && empty ? 'alert' : undefined} aria-hidden={!(touched && empty)}>
        {t('forYou.message.required')}
      </p>
    </form>
  );
  const footer = (
    <>
      {/* A project with no folder on this device has nowhere to start a chat */}
      {path && (
        <button type="button" className="btn" onClick={openChat}>
          {t('forYou.message.openChat')}
        </button>
      )}
      <button type="submit" form={FORM_ID} className="btn btn-primary" disabled={send.isPending}>
        {t('forYou.message.send')}
      </button>
    </>
  );
  if (phone) {
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()} title={title} footer={<div className="for-you-message-foot">{footer}</div>}>
        {body}
      </Sheet>
    );
  }
  return (
    <Dialog title={title} onClose={onClose} footer={footer}>
      {body}
    </Dialog>
  );
}
