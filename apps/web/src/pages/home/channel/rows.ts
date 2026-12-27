/*
 * Finding a post's row in a stream drawn with the Canal tab's classes, shared by the Canal and the My
 * devices tabs: closing a thread gives focus back to the post whose thread it was, and on a phone,
 * where the thread replaced the stream, scrolls back to it.
 */

/** The row of a post in the stream on screen */
export const streamRow = (op: string) => document.querySelector<HTMLElement>(`.ch-stream [data-op="${CSS.escape(op)}"]`);

/** Focus goes to the post's own way into its thread */
export const focusRow = (row: HTMLElement | null) => row?.querySelector<HTMLElement>('.ch-thread, .ch-actions button, .ch-more')?.focus();
