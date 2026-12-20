/*
 * The block Claudio adds under the person's first message when a chat of another of my devices is
 * continued here (docs/plans/chats-across-devices.md, D6, `continuedNote` in packages/core): it is
 * for the agent, in English, so the transcript draws it folded, as it draws the attached files apart
 * from what the person typed.
 */

const CONTINUED_RE = /\n*<continued-from-device>\n?([\s\S]*?)\n?<\/continued-from-device>/;
/** The note's first sentence names the other machine: "…started on another machine (PC-Rati) and goes on here…" */
const ORIGIN_RE = /^This conversation was started on another machine \((.{1,80}?)\) and goes on here/;

export interface ContinuedSplit {
  /** What the person typed, without the note */
  text: string;
  /** The note's lines, or null when the message has none */
  note: string | null;
  /** The device the chat came from, as the note names it; null when it does not */
  origin: string | null;
}

export function splitContinued(text: string): ContinuedSplit {
  const match = CONTINUED_RE.exec(text);
  if (!match) return { text, note: null, origin: null };
  const note = (match[1] ?? '').trim();
  return { text: text.slice(0, match.index) + text.slice(match.index + match[0].length), note, origin: ORIGIN_RE.exec(note)?.[1] ?? null };
}
