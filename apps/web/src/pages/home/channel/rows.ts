/*
 * Finding a post's row in a stream drawn with the Canal tab's classes, shared by the Canal and the My
 * devices tabs: closing a thread gives focus back to the post whose thread it was, and on a phone,
 * where the thread replaced the stream, scrolls back to it.
 */

/** The row of a post in the stream on screen */
export const streamRow = (op: string) => document.querySelector<HTMLElement>(`.ch-stream [data-op="${CSS.escape(op)}"]`);

/** Focus goes to the post's own way into its thread */
export const focusRow = (row: HTMLElement | null) => row?.querySelector<HTMLElement>('.ch-thread, .ch-actions button, .ch-more')?.focus();

/** What the person does to move the page: any of them ends a hold */
const MOVES = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

export interface HoldEnv {
  /** Where the person's moves are heard */
  events: EventTarget;
  /** Calls back when the element's size changes; returns what stops it */
  observeResize: (target: Element, onResize: () => void) => () => void;
}

const browserEnv = (stream: Element): HoldEnv | null =>
  typeof ResizeObserver === 'undefined'
    ? null
    : {
        events: stream.ownerDocument,
        observeResize: (target, onResize) => {
          const observer = new ResizeObserver(onResize);
          observer.observe(target);
          return () => observer.disconnect();
        },
      };

/**
 * Keeps a stream's first placement (its end, or its "new messages" line) while its rows settle, until the
 * person moves the page. The posts are drawn as typed until the Markdown renderer's chunk lands and then
 * grow, so a placement made against the first heights left the newest post or the marker off screen.
 * Returns what stops it: the tab leaving, or a placement of its own (a thread's post scrolled back to).
 */
export function holdPlacement(stream: Element, place: () => void, env: HoldEnv | null = browserEnv(stream)): () => void {
  if (!env) return () => {};
  const unobserve = env.observeResize(stream, place);
  const stop = () => {
    unobserve();
    for (const move of MOVES) env.events.removeEventListener(move, stop, true);
  };
  for (const move of MOVES) env.events.addEventListener(move, stop, { capture: true, passive: true });
  return stop;
}
