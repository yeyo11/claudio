import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessage, type ChatScheduledFire } from '@claudio/shared';
import { AlarmClock, ChevronRight, CircleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { chatKeys } from '@claudio/chat-ui/lib/context';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import { Sheet } from '@claudio/ui/components/controls/Sheet';
import { ICON_SM } from '@claudio/ui/components/icons';
import { Spinner } from '@claudio/ui/components/Spinner';
import { daysAgo, formatDateTime, formatHour, toMs } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { api } from '../../api';
import { describeCron } from '../../lib/cron-words';

/** A moment to come: the bare hour when it is today, the date and hour otherwise */
function when(at: string | null): string {
  if (!at) return '';
  return daysAgo(at) === 0 ? formatHour(at) : formatDateTime(at);
}

/** Whether a one-shot fire comes after Claudio stops keeping the process for it, and so may never run */
const pastLimit = (fire: ChatScheduledFire): boolean => !fire.recurring && fire.nextFireAt !== null && (toMs(fire.nextFireAt) ?? 0) > (toMs(fire.keptUntil) ?? Infinity);

function FireRow({ chatId, fire }: { chatId: string; fire: ChatScheduledFire }) {
  const { t } = useTranslation('chats');
  const queryClient = useQueryClient();
  const promptId = useId();
  const cancel = useMutation({
    mutationFn: () => api.cancelScheduled(chatId, fire.id),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      void queryClient.invalidateQueries({ queryKey: chatKeys.chatScope(chatId) });
    },
  });
  // Held from the click until the agent's tool result takes the job off the list
  const cancelling = fire.cancelling === true || cancel.isPending || cancel.isSuccess;
  const late = pastLimit(fire);
  const cron = fire.recurring && fire.cron ? fire.cron : null;
  const how = fire.source === 'wakeup' ? t('scheduled.loop') : cron ? (describeCron(cron) ?? t('scheduled.recurring')) : fire.recurring ? t('scheduled.recurring') : t('scheduled.once');
  return (
    <div className={`chat-scheduled-row ${late ? 'is-late' : ''}`.trimEnd()} data-job={fire.id}>
      <div className="chat-scheduled-main">
        <span className="chat-scheduled-prompt" id={promptId} title={fire.prompt}>
          {fire.prompt}
        </span>
        <span className="chat-scheduled-facts">
          <span>{how}</span>
          {cron && <span className="mono">{cron}</span>}
          {fire.nextFireAt && <span className="chat-scheduled-time">{t('scheduled.next', { time: when(fire.nextFireAt) })}</span>}
          {late && (
            <span className="chat-scheduled-late">
              <CircleAlert {...ICON_SM} aria-hidden />
              {t('scheduled.pastLimit')}
            </span>
          )}
        </span>
        {cancel.error && (
          <span className="chat-scheduled-error" role="alert">
            {t('scheduled.cancelFailed', { error: errorMessage(cancel.error) })}
          </span>
        )}
      </div>
      <button
        type="button"
        className="btn btn-small chat-scheduled-cancel"
        onClick={() => cancel.mutate()}
        disabled={cancelling}
        aria-busy={cancelling}
        // Every row has its own Cancel: the prompt says which turn it cancels
        aria-describedby={promptId}
        data-states="idle|loading"
        data-state={cancelling ? 'loading' : 'idle'}
      >
        <span className="btn-states">
          <span className="btn-state-idle">{t('scheduled.cancel')}</span>
          <span className="btn-state-loading">
            <Spinner /> {t('scheduled.cancelling')}
          </span>
        </span>
      </button>
    </div>
  );
}

function FireList({ chatId, fires }: { chatId: string; fires: ChatScheduledFire[] }) {
  const { t } = useTranslation('chats');
  const until = fires[0]?.keptUntil ?? null;
  return (
    <div className="chat-scheduled-list" role="group" aria-label={t('scheduled.title')}>
      {fires.map((fire) => (
        <FireRow key={fire.id} chatId={chatId} fire={fire} />
      ))}
      {until && <p className="chat-scheduled-rule">{t('scheduled.rule', { time: formatDateTime(until) })}</p>}
    </div>
  );
}

/**
 * The turns the chat's agent scheduled in its CLI process, over the composer: one folded line (how
 * many and the next), the list under it, or as a sheet on a phone. Not live: nothing runs until one
 * fires, so it takes no live colour and no motion. Not on the page when nothing is pending.
 */
export function ScheduledTurns({ chatId, fires }: { chatId: string; fires: ChatScheduledFire[] | undefined }) {
  const { t } = useTranslation('chats');
  const phone = useMediaQuery(NARROW);
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  if (!fires?.length) return null;
  const next = fires[0];
  const late = fires.some(pastLimit);
  const bar = (
    <>
      <AlarmClock {...ICON_SM} className="chat-scheduled-icon" aria-hidden />
      <span className="chat-branches-count">{t('scheduled.count', { count: fires.length })}</span>
      {next && (
        <span className="chat-branches-now">
          {/* The prompt first: it is what a person knows the turn by, and the time is what gives way */}
          {next.prompt}
          {next.nextFireAt ? ` · ${t('scheduled.next', { time: when(next.nextFireAt) })}` : ''}
        </span>
      )}
      {late && <CircleAlert {...ICON_SM} className="chat-scheduled-late-icon" aria-label={t('scheduled.pastLimit')} />}
    </>
  );
  if (phone) {
    return (
      <div className="chat-branches chat-scheduled is-phone">
        <button type="button" className="chat-branches-bar" aria-expanded={sheet} aria-haspopup="dialog" onClick={() => setSheet(true)}>
          {bar}
          <ChevronRight {...ICON_SM} className="collapsible-chevron" />
          <span className="sr-only">{t('scheduled.show')}</span>
        </button>
        <Sheet open={sheet} onOpenChange={setSheet} title={t('scheduled.title')} side="bottom" className="chat-scheduled-sheet">
          <FireList chatId={chatId} fires={fires} />
        </Sheet>
      </div>
    );
  }
  return (
    <div className="chat-branches chat-scheduled">
      <Collapsible
        triggerClassName="chat-branches-bar"
        open={open}
        onOpenChange={setOpen}
        title={
          <>
            {bar}
            <span className="sr-only">{open ? t('scheduled.hide') : t('scheduled.show')}</span>
          </>
        }
      >
        <FireList chatId={chatId} fires={fires} />
      </Collapsible>
    </div>
  );
}
