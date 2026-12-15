/**
 * The turns a chat's agent scheduled that fired, or were dropped with the process that held them
 * (docs/scheduled-turns.md). The CLI writes no line of the person's for a fire, so the transcript alone
 * would show an answer out of nowhere: the server records each one (`ChatDetail.scheduleEvents`) and
 * tells the page live with a notice, and each becomes a row at its time.
 */
import type { ChatDetail, ChatScheduledFire, ChatScheduleEvent, RunEvent } from '@claudio/shared';

/** The record a live notice carries, or null when the notice is not one */
export function scheduleEventOf(e: RunEvent): ChatScheduleEvent | null {
  const data = e.kind === 'notice' ? e.data : undefined;
  if (data?.reason !== 'schedule' || !data.event || typeof data.event !== 'object') return null;
  const event = data.event as Partial<ChatScheduleEvent>;
  if (typeof event.id !== 'string' || typeof event.at !== 'string' || typeof event.prompt !== 'string') return null;
  if (event.kind !== 'fired' && event.kind !== 'dropped') return null;
  return {
    id: event.id,
    at: event.at,
    kind: event.kind,
    source: event.source === 'wakeup' ? 'wakeup' : 'cron',
    jobId: typeof event.jobId === 'string' ? event.jobId : '',
    prompt: event.prompt,
    recurring: event.recurring === true,
  };
}

/** The page with one more record, once: a replayed stream hands the same notice again */
export function withScheduleEvent(page: ChatDetail, event: ChatScheduleEvent): ChatDetail {
  const held = page.scheduleEvents ?? [];
  if (held.some((e) => e.id === event.id)) return page;
  return { ...page, scheduleEvents: [...held, event] };
}

/**
 * The pending list a notice carries (`scheduled` when it changed, `schedule` when one fired), or
 * undefined when it carries none. The list over the composer is the chat's, and nothing else tells
 * the page it changed.
 */
export function scheduledFiresOf(e: RunEvent): ChatScheduledFire[] | undefined {
  const data = e.kind === 'notice' ? e.data : undefined;
  if ((data?.reason !== 'scheduled' && data?.reason !== 'schedule') || !Array.isArray(data.fires)) return undefined;
  return (data.fires as unknown[]).filter((f): f is ChatScheduledFire => {
    const fire = f as Partial<ChatScheduledFire> | null;
    return typeof fire?.id === 'string' && typeof fire.prompt === 'string' && typeof fire.keptUntil === 'string';
  });
}

/** The page with the chat's pending list replaced */
export function withScheduledFires(page: ChatDetail, fires: ChatScheduledFire[]): ChatDetail {
  const chat = { ...page.chat };
  if (fires.length) chat.scheduled = fires;
  else delete chat.scheduled;
  return { ...page, chat };
}
