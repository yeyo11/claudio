import { useQuery } from '@tanstack/react-query';
import { Terminal } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TranscriptEntry } from '@claudio/shared';
import { api } from '../../api';
import { useFallbackInterval } from '../../lib/events';
import { stepWords } from '@claudio/chat-ui/components/StepsView';
import { useRiskContext } from '@claudio/chat-ui/lib/agent';
import { transcriptRows } from '@claudio/chat-ui/lib/chat-steps';
import { openCallInTurn } from '@claudio/chat-ui/lib/liveness';
import { currentTurn, stepRows, turnCommands, type CallOutcome } from '@claudio/chat-ui/lib/turn-steps';
import { describeCall, lastEventAt } from '../../lib/observe';
import { formatClock, formatDuration, toMs } from '@claudio/ui/lib/format';
import { ICON_SM } from '@claudio/ui/components/icons';

/** A clock that re-renders its reader every second while `on`: an age on screen has to move. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!on) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

/** The newest part of a chat's transcript, for a chat the page does not already hold. */
export function useChatTail(chatId: string | null, live: boolean): TranscriptEntry[] | null {
  const fallback = useFallbackInterval();
  const { data } = useQuery({
    // Under the chat's own key: the events that say the chat moved refresh it, so it polls only while the feed is down
    queryKey: ['chat', chatId, 'tail'],
    queryFn: () => api.chat(chatId ?? '', { limit: 40 }),
    enabled: Boolean(chatId),
    refetchInterval: live ? fallback : false,
  });
  return data?.entries ?? null;
}

/**
 * What the agent is running right now, and how long since it last did anything. The second is the
 * one that says "stuck": a long command with a fresh last event is working, one with a stale last
 * event is not.
 */
export function ActivityLine({ entries, live }: { entries: TranscriptEntry[] | null; live: boolean }) {
  const { t } = useTranslation('observe');
  const now = useNow(live);
  if (!entries) return null;
  const running = openCallInTurn(entries);
  const last = toMs(lastEventAt(entries));
  const since = toMs(running?.at);
  return (
    <div className="stack-tight obs-now" aria-live="off">
      {live && running ? (
        <p className="obs-running">
          <Terminal {...ICON_SM} />
          <span>
            <span className="strong">{t('activity.runningNow', { tool: running.name })}</span> <span className="mono small break">{describeCall(running.name, running.input)}</span>
            {since !== null && <span className="muted small"> · {t('activity.for', { time: formatDuration(Math.max(0, now - since)) })}</span>}
          </span>
        </p>
      ) : (
        live && <p className="muted small">{t('activity.thinking')}</p>
      )}
      {last !== null && (
        <p className="muted small">{t('activity.lastEvent', { time: formatDuration(Math.max(0, now - last)) })}</p>
      )}
    </div>
  );
}

const OUTCOME_CLASS: Record<CallOutcome, string> = { ok: 'muted', failed: 'obs-call-bad', running: 'obs-call-live', interrupted: 'obs-call-warn' };

/**
 * "This turn's commands" (docs/plans/chat-3d-steps.md §1.8): every call of the current turn under
 * its step's title, with the exact command, path, address or query the timeline leaves out. Worked
 * out here from the entries the page already holds, with the same pass the transcript draws from.
 */
export function TurnCommands({ entries, working }: { entries: TranscriptEntry[]; working: boolean }) {
  const { t } = useTranslation('observe');
  const { t: tChat } = useTranslation('chat');
  const { cwd } = useRiskContext();
  const groups = useMemo(() => {
    const model = stepRows(transcriptRows(entries), { working, cwd });
    const turn = currentTurn(model);
    return turn ? turnCommands(model, turn).filter((group) => group.calls.length > 0) : [];
  }, [entries, working, cwd]);
  if (groups.length === 0) return <p className="muted small">{t('turnCommands.none')}</p>;
  return (
    <div className="stack-tight obs-turn">
      {groups.map(({ step, calls }) => (
        <div key={step.key} className="obs-turn-step">
          <h3 className="obs-turn-title small strong">{stepWords(tChat, step).text}</h3>
          <ul className="obs-turn-calls">
            {calls.map((call) => (
              <li key={call.id} className="obs-turn-call">
                <span className="mono small break obs-turn-literal">{call.literal || call.name}</span>
                <span className="small tnum obs-turn-meta">
                  <span className={OUTCOME_CLASS[call.outcome]}>{t(`turnCommands.outcome.${call.outcome}`)}</span>
                  {call.at && <span className="muted"> · {formatClock(call.at)}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
