import type { Chat, DeviceCopyStatus } from '@claudio/shared';
import { ArrowRight, ChevronLeft, Copy, Eye, MessageSquare, Power, Search, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { preloadMarkdown, Transcript, type SubagentLink } from '@claudio/chat-ui/components/Transcript';
import { FindBar, useFindFocus, useFindHighlight, useTranscriptFind } from '@claudio/chat-ui/components/TranscriptSearch';
import { AgentScope } from '@claudio/chat-ui/lib/agent';
import { displayTitle } from '@claudio/chat-ui/lib/chat-model';
import { subagentFor } from '@claudio/chat-ui/lib/chat-steps';
import { useStaticTranscript } from '@claudio/chat-ui/lib/chats';
import { useStickToBottom } from '@claudio/chat-ui/composer/stick-to-bottom';
import { Tooltip } from '@claudio/ui/components/controls/Tooltip';
import { Dialog } from '@claudio/ui/components/Dialog';
import { FullText } from '@claudio/ui/components/FullText';
import { ICON, ICON_SM } from '@claudio/ui/components/icons';
import { Empty, ErrorBox, Loading, PageHeader, Skeleton, usePageTitle } from '@claudio/ui/components/ui';
import { formatDateTime, formatHour } from '@claudio/ui/lib/format';
import { ApiRequestError } from '../api';
import { ContinueHere, useCopyErrorWords } from '../components/devices/ContinueHere';
import { MyDeviceMark } from '../components/devices/MyDeviceMark';
import { copiesApi, copiesKeys, useCopySubagent } from '../lib/api/copies';
import { useDevicesChats } from '../lib/api/devices';
import { useMyDevices } from '../lib/api/me';
import { copyCode } from '../lib/copies-model';
import { deviceHref, switchState } from '../lib/devices-model';
import { ChatLoading } from './chat/ChatLoading';

/*
 * A chat of another of my devices, read from its copy on this device (docs/plans/chats-across-devices.md,
 * D5; screen 2 B). The transcript, its search and its subagents are the components a local chat uses;
 * nothing that writes is drawn (no composer, no Changes, no logs, no task output: those live on the
 * origin's disk). The composer's place holds the bar that says it is a copy, up to when, and
 * "Continue here".
 */

/** "14:32" today, the date and hour on another day */
function upToWords(upTo: string | null): { key: 'upToTime' | 'upToDay' | 'upToUnknown'; value: string } {
  if (!upTo) return { key: 'upToUnknown', value: '' };
  const today = new Date(upTo).toDateString() === new Date().toDateString();
  return today ? { key: 'upToTime', value: formatHour(upTo) } : { key: 'upToDay', value: formatDateTime(upTo) };
}

/** The copy's status, from the lists across devices: the transcript route serves the chat, not how far it was copied */
function useCopyStatus(device: string, chatId: string): DeviceCopyStatus | null {
  const view = useDevicesChats(true);
  return view.data?.items.find((item) => item.device === device && item.chat.id === chatId)?.lastKnown?.copy ?? null;
}

/** The bar in the composer's place: read only, up to when, what is missing, and Continue here; or that the device is back */
export function CopyBar({ name, status, online, liveHref, onContinue }: { name: string; status: DeviceCopyStatus | null; online: boolean; liveHref: string; onContinue: () => void }) {
  const { t } = useTranslation('devices');
  const upTo = upToWords(status?.upTo ?? null);
  const until = t(`copies.page.${upTo.key}`, { time: upTo.value, when: upTo.value });
  return (
    <div className={`copy-bar ${online ? 'is-back' : ''}`.trim()} role="region" aria-label={t('copies.page.chip', { name })} data-testid="copy-bar" data-state={status?.state ?? 'unknown'}>
      {online ? <Power {...ICON_SM} className="copy-bar-icon" aria-hidden /> : <Eye {...ICON_SM} className="copy-bar-icon" aria-hidden />}
      <div className="copy-bar-text">
        {online ? (
          <p data-testid="copy-back">
            <strong>{t('copies.page.back', { name })}</strong> ·{' '}
            <a href={liveHref} className="copy-bar-live">
              {t('copies.page.openLive')}
            </a>
          </p>
        ) : null}
        <p>
          {!online && <strong>{t('copies.page.readOnly')} </strong>}
          <span className="muted">{until}</span>
        </p>
        {status?.state === 'behind' && (
          <p className="copy-bar-behind tone-warn" data-testid="copy-behind">
            <TriangleAlert {...ICON_SM} aria-hidden />
            <span>
              <strong>{t('copies.page.behindLead')}</strong> {t('copies.page.behind', { name })}
            </span>
          </p>
        )}
      </div>
      <button type="button" className="btn btn-primary copy-bar-continue" onClick={onContinue} data-testid="copy-continue">
        {t('copies.page.continue')}
        <ArrowRight {...ICON_SM} aria-hidden />
      </button>
    </div>
  );
}

/** One subagent of the copy, read from the copy's own route, in a dialog: the app's panel reads this device's chats */
function CopySubagent({ device, chatId, agentId, name, onClose }: { device: string; chatId: string; agentId: string; name: string; onClose: () => void }) {
  const { t } = useTranslation('devices');
  const words = useCopyErrorWords();
  const agent = useCopySubagent(device, chatId, agentId);
  const mediaUrl = useCallback((toolUseId: string, index: number) => copiesApi.toolMediaUrl(device, chatId, toolUseId, index, agentId), [device, chatId, agentId]);
  return (
    <Dialog title={t('copies.page.subagent', { name })} onClose={onClose} variant="drawer">
      {agent.isPending ? <Loading /> : agent.error || !agent.data ? <ErrorBox error={words(t('copies.page.subagentFailed'), agent.error)} /> : <Transcript entries={agent.data.entries} mediaUrl={mediaUrl} readOnly />}
    </Dialog>
  );
}

/** The header: back to the lists, the title, the project and branch, the "Copy of PC-Rati" chip, and search */
function CopyHeader({ chat, device, name, findOpen, onFind }: { chat: Chat; device: string; name: string; findOpen: boolean; onFind: () => void }) {
  const { t } = useTranslation(['devices', 'chat']);
  const project = chat.project?.name ?? chat.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  const branch = chat.worktree?.branch ?? null;
  return (
    <header className="chat-head copy-head">
      <Tooltip content={t('copies.page.backToChats')}>
        <Link to="/chats?devices=all" className="icon-btn chat-back" aria-label={t('copies.page.backToChats')}>
          <ChevronLeft {...ICON} />
        </Link>
      </Tooltip>
      <div className="chat-heading">
        <FullText as="h1" className="chat-title ellipsis">
          {displayTitle(chat)}
        </FullText>
        <span className="chat-sub copy-sub">
          {project && <FullText className="ellipsis copy-sub-project">{project}</FullText>}
          {branch && <FullText className="mono ellipsis copy-sub-branch">{branch}</FullText>}
          <span className="copy-chip" data-testid="copy-chip">
            <Copy size={12} strokeWidth={2} aria-hidden />
            <MyDeviceMark device={device} name={name} size={14} />
            <FullText className="ellipsis">{t('copies.page.chip', { name })}</FullText>
          </span>
        </span>
      </div>
      <div className="chat-head-actions">
        <Tooltip content={t('chat:find.button')}>
          <button type="button" className="icon-btn" aria-label={t('chat:find.button')} aria-pressed={findOpen} onClick={onFind}>
            <Search {...ICON_SM} />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}

export function DeviceCopyChat() {
  useEffect(() => preloadMarkdown(), []);
  const { t } = useTranslation(['devices', 'chat']);
  const { device = '', id = '' } = useParams();
  const words = useCopyErrorWords();
  const scroller = useRef<HTMLDivElement>(null);
  const read = useCallback((page?: { limit?: number; before?: number }) => copiesApi.chat(device, id, page), [device, id]);
  const mediaUrl = useCallback((toolUseId: string, index: number) => copiesApi.toolMediaUrl(device, id, toolUseId, index), [device, id]);
  const transcript = useStaticTranscript(copiesKeys.chat(device, id), read);
  const { chat } = transcript;
  const devices = useMyDevices(true, 15_000);
  const known = devices.data?.find((d) => d.device === device);
  const name = known?.name ?? t('copies.page.fallbackName');
  // Back and serving: the bar offers the live chat there, and the page does not jump (D5)
  const online = known ? switchState(known) === 'open' : false;
  const status = useCopyStatus(device, id);
  const [continuing, setContinuing] = useState(false);
  const [subagent, setSubagent] = useState<{ id: string; name: string } | null>(null);
  const { follow, listEnd } = useStickToBottom(scroller, Boolean(chat));
  usePageTitle(chat ? t('copies.page.pageTitle', { title: displayTitle(chat), name }) : t('copies.page.chip', { name }));

  const find = useTranscriptFind({ scope: ['device-copy', device, id], search: useCallback((q: string) => copiesApi.search(device, id, q), [device, id]) });
  const focus = useFindFocus(find.target, transcript.items, transcript.from, transcript.reach);
  useFindHighlight(scroller, find);

  const subagentList = chat?.children.subagents;
  const subagents = useMemo<SubagentLink | undefined>(
    () =>
      subagentList && subagentList.length > 0
        ? {
            find: (input) => subagentFor(input, subagentList)?.id ?? null,
            open: (agentId) => setSubagent({ id: agentId, name: subagentList.find((s) => s.id === agentId)?.description.trim() || agentId }),
          }
        : undefined,
    [subagentList],
  );

  if (transcript.query.isLoading) return <ChatLoading label={t('copies.page.chip', { name })} />;
  if (!chat) {
    const error = transcript.query.error;
    const missing = (error instanceof ApiRequestError && error.status === 404) || copyCode(error) === 'copies.not-found' || copyCode(error) === 'copies.no-device';
    return (
      <>
        <PageHeader title={t('copies.page.chip', { name })} />
        {missing ? (
          <Empty illustration="not-found" title={t('copies.page.notFound')}>
            <Trans t={t} i18nKey="copies.page.notFoundBody" components={{ anchor: <Link to="/chats?devices=all" /> }} />
          </Empty>
        ) : (
          <ErrorBox error={words(t('copies.page.failed'), error)} />
        )}
      </>
    );
  }

  const items = transcript.items;
  return (
    <AgentScope chat={chat}>
      <div className="run-layout copy-layout" data-testid="copy-page" data-device={device}>
        <section className="run-main" aria-label={t('copies.page.pageTitle', { title: displayTitle(chat), name })}>
          <CopyHeader chat={chat} device={device} name={name} findOpen={find.open} onFind={() => (find.open ? find.close() : find.show())} />
          <FindBar find={find} />
          <div className="run-stage">
            <div className="run-scroll" role="region" aria-label={t('copies.page.transcript', { name })} tabIndex={0} data-scroll-root ref={scroller}>
              {transcript.more && (
                <div className="transcript-earlier">
                  <ErrorBox error={transcript.loadError ? words(t('copies.page.failed'), transcript.loadError) : null} />
                  {transcript.loadingMore ? (
                    <Skeleton rows={3} height={5} />
                  ) : (
                    <button type="button" className="btn btn-small" onClick={transcript.loadEarlier}>
                      {t('chat:sessionView.loadEarlier', { n: transcript.from })}
                    </button>
                  )}
                </div>
              )}
              {items.length === 0 ? (
                <Empty icon={MessageSquare} title={t('copies.page.nothing')} />
              ) : (
                <Transcript entries={items} pinToBottom={follow} endRef={listEnd} onReachTop={transcript.loadEarlier} focus={focus} subagents={subagents} mediaUrl={mediaUrl} readOnly />
              )}
            </div>
          </div>
          <CopyBar name={name} status={status} online={online} liveHref={deviceHref({ device, self: false }, `/chats/${encodeURIComponent(id)}`)} onContinue={() => setContinuing(true)} />
        </section>
      </div>
      {continuing && <ContinueHere device={device} chatId={id} deviceName={name} title={displayTitle(chat)} onClose={() => setContinuing(false)} />}
      {subagent && <CopySubagent device={device} chatId={id} agentId={subagent.id} name={subagent.name} onClose={() => setSubagent(null)} />}
    </AgentScope>
  );
}
