/*
 * Tells the server that this install's page is open and in front, so it does not also push what the
 * page already shows (docs/push-while-open.md). The rule lives here and not in a component so it can
 * be tested with a fake document: a beat while the page is visible and focused, every
 * `PRESENCE_BEAT_MS`, and a last one saying it left the moment it is hidden, blurred or closed.
 */

/** Well inside the server's 30 s mark, so one lost beat does not let a push through */
export const PRESENCE_BEAT_MS = 15_000;

export interface PresenceHost {
  visibilityState: () => 'visible' | 'hidden' | string;
  hasFocus: () => boolean;
  listen: (type: 'visibilitychange' | 'focus' | 'blur' | 'pagehide', handler: () => void) => () => void;
  setInterval: (handler: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
}

/** Starts reporting; the returned function stops it, saying the page left if it was in front. */
export function startPresence(host: PresenceHost, report: (present: boolean) => void): () => void {
  let timer: unknown = null;
  let reported = false;

  const inFront = (): boolean => host.visibilityState() === 'visible' && host.hasFocus();

  const beat = (): void => {
    reported = true;
    report(true);
  };

  const settle = (): void => {
    if (inFront()) {
      if (timer === null) {
        beat();
        timer = host.setInterval(beat, PRESENCE_BEAT_MS);
      }
      return;
    }
    if (timer !== null) {
      host.clearInterval(timer);
      timer = null;
    }
    // Said once, at once: waiting for the mark to expire would hold a push back for 30 s after the
    // person left
    if (reported) {
      reported = false;
      report(false);
    }
  };

  const off = (['visibilitychange', 'focus', 'blur', 'pagehide'] as const).map((type) => host.listen(type, settle));
  settle();
  return () => {
    for (const stop of off) stop();
    if (timer !== null) host.clearInterval(timer);
    timer = null;
    if (reported) report(false);
    reported = false;
  };
}

export const browserHost = (): PresenceHost => ({
  visibilityState: () => document.visibilityState,
  hasFocus: () => document.hasFocus(),
  listen: (type, handler) => {
    const target: EventTarget = type === 'visibilitychange' ? document : window;
    target.addEventListener(type, handler);
    return () => target.removeEventListener(type, handler);
  },
  setInterval: (handler, ms) => window.setInterval(handler, ms),
  clearInterval: (id) => window.clearInterval(id as number),
});
