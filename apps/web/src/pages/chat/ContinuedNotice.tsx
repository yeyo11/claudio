import type { ChatContinuedOn, ChatSummary } from '@claudio/shared';
import { ArrowUpRight, ChevronRight, Square, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { chatBusy } from '@claudio/chat-ui/lib/liveness';
import { Menu } from '@claudio/ui/components/controls/Menu';
import { FullText } from '@claudio/ui/components/FullText';
import { ICON_SM } from '@claudio/ui/components/icons';
import { formatList, formatNumber, timeAgo } from '@claudio/ui/lib/format';
import { useMyDevices } from '../../lib/api/me';
import { continuationHref } from '../../lib/copies-model';
import { useMinute } from '../../lib/minute';

/*
 * The original of a chat another of my devices continued from its copy (docs/plans/chats-across-devices.md,
 * D8; screen 4 A): a notice over the chat and a word in the list. The chat is not locked. When the
 * device was only asleep and its turn goes on, the notice turns warn and offers Stop, since two agents
 * would be doing the same work. Continued twice is said as such, each one on its own branch.
 */

/** The device's name as this device knows it now, else the one the continuation carried */
function useNames(): { name: (on: ChatContinuedOn) => string; self: string | null } {
  const devices = useMyDevices(true).data;
  return {
    name: (on) => devices?.find((d) => d.device === on.device)?.name ?? on.name,
    self: devices?.find((d) => d.self)?.device ?? null,
  };
}

/** "Continued on PC-Yeyo 2 h ago", or "Continued 2 times": the second line of a chat's row in the list */
export function ContinuedWord({ chat }: { chat: Pick<ChatSummary, 'continuedOn'> }) {
  const list = chat.continuedOn ?? [];
  // Most rows were never continued: they ask nothing of the device list
  return list.length > 0 ? <ContinuedWords list={list} /> : null;
}

function ContinuedWords({ list }: { list: readonly ChatContinuedOn[] }) {
  const { t } = useTranslation('devices');
  useMinute();
  const { name } = useNames();
  const last = list.at(-1);
  if (!last) return null;
  const words = list.length > 1 ? t('copies.original.listWordTimes', { n: formatNumber(list.length) }) : t('copies.original.listWord', { name: name(last), when: timeAgo(last.at) });
  return (
    <span className="crow-continued" data-testid="crow-continued">
      <ArrowUpRight size={11} strokeWidth={2} aria-hidden />
      <FullText className="crow-continued-word">{words}</FullText>
    </span>
  );
}

export function ContinuedNotice({ chat, stop }: { chat: ChatSummary; stop: { run: () => void; pending: boolean } }) {
  const { t } = useTranslation('devices');
  useMinute();
  const { name, self } = useNames();
  const list = chat.continuedOn ?? [];
  const last = list.at(-1);
  if (!last) return null;
  const working = chatBusy(chat);
  const lastName = name(last);
  const when = timeAgo(last.at);
  const names = [...new Set(list.map(name))];
  const several = list.length > 1;

  const open = several ? (
    <Menu
      label={t('copies.original.seeAll', { n: formatNumber(list.length) })}
      trigger={
        <button type="button" className="btn btn-small continued-open" data-testid="continued-all">
          {t('copies.original.seeAll', { n: formatNumber(list.length) })}
          <ChevronRight {...ICON_SM} aria-hidden />
        </button>
      }
      entries={list.map((on) => ({ id: `${on.device}:${on.chatId}`, label: t('copies.original.where', { name: name(on), when: timeAgo(on.at) }), icon: ArrowUpRight, href: continuationHref(on, self) }))}
    />
  ) : (
    <a href={continuationHref(last, self)} className="btn btn-small continued-open" data-testid="continued-open">
      <span>{t('copies.original.openOn', { name: lastName })}</span>
      <ChevronRight {...ICON_SM} aria-hidden />
    </a>
  );

  let text;
  if (working) {
    text = (
      <p>
        <strong className="continued-lead">{t('copies.original.workingLead')}</strong> {t('copies.original.working', { name: lastName, when })}
      </p>
    );
  } else if (several) {
    text = (
      <p>
        <strong>{names.length === 1 ? t('copies.original.twiceLead', { n: formatNumber(list.length), name: lastName }) : t('copies.original.twiceLeadMany', { n: formatNumber(list.length) })}</strong>
        {' · '}
        {t('copies.original.twiceBody', { whens: formatList(list.map((on) => (names.length === 1 ? timeAgo(on.at) : t('copies.original.where', { name: name(on), when: timeAgo(on.at) })))) })}
      </p>
    );
  } else {
    text = (
      <p>
        <strong>{t('copies.original.lead', { name: lastName, when })}</strong> {t('copies.original.body')}
      </p>
    );
  }

  return (
    <div className={`continued-notice ${working ? 'is-working' : ''}`.trim()} role="region" aria-label={t('copies.original.region')} data-testid="continued-notice" data-working={working || undefined} data-count={list.length}>
      {working ? <TriangleAlert {...ICON_SM} className="continued-icon" aria-hidden /> : <ArrowUpRight {...ICON_SM} className="continued-icon" aria-hidden />}
      <div className="continued-text">{text}</div>
      <div className="continued-actions">
        {working && (
          <button type="button" className="btn btn-small continued-stop" onClick={stop.run} disabled={stop.pending} data-testid="continued-stop">
            <Square {...ICON_SM} aria-hidden />
            {t('copies.original.stop')}
          </button>
        )}
        {open}
      </div>
    </div>
  );
}
