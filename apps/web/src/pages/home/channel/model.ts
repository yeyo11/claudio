import type { SharedProjectAuthor, SharedProjectChannelEntry, SharedProjectChannelEvent, SharedProjectChannelPost, SharedProjectMember } from '@claudio/shared';
import type { InlineNode, MarkdownExtension } from '@tanstack/markdown';

/*
 * What the Canal tab computes from the channel's pages (docs/mesh-channel.md): the rows in reading
 * order with their day separators, grouping and the "new messages" marker, the mentions a draft can
 * complete, and the inline pass that marks mentions and task keys in a post's Markdown. Pure, so the
 * web tests read it without a screen.
 */

/** The short picker (decision C4): native emoji, the four the previews draw first */
export const QUICK_REACTIONS = ['👍', '✅', '👀', '🎉'] as const;

/** Behind the picker's "+": a few more, each one emoji the core accepts (`\p{RGI_Emoji}`) */
export const MORE_REACTIONS = ['❤️', '😄', '🙏', '🚀', '🔥', '🤔', '👏', '🙌', '💯', '⚠️', '🐛', '😕'] as const;

/** Two posts of one author closer than this, on one day and with nothing between, read as one group */
export const GROUP_GAP_MS = 5 * 60_000;

export type DayLabel = { kind: 'today' } | { kind: 'yesterday' } | { kind: 'date'; at: string };

export type ChannelRow =
  | { kind: 'day'; key: string; day: DayLabel }
  | { kind: 'new'; key: string }
  | { kind: 'post'; key: string; post: SharedProjectChannelPost; cont: boolean }
  | { kind: 'event'; key: string; event: SharedProjectChannelEvent };

const keyOf = (entry: SharedProjectChannelEntry): string => (entry.type === 'post' ? `post:${entry.op}` : `event:${entry.id}`);

/** The local calendar day of a moment, as the person's clock reads it */
function localDay(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1)}-${String(d.getDate())}`;
}

export function dayOf(at: string, now: number = Date.now()): DayLabel {
  const ms = new Date(at).getTime();
  const day = localDay(ms);
  if (day === localDay(now)) return { kind: 'today' };
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === localDay(yesterday.getTime())) return { kind: 'yesterday' };
  return { kind: 'date', at };
}

/** One author for grouping: the person, and the chat when an agent wrote it */
export const authorKey = (by: SharedProjectAuthor): string => `${by.person}:${by.chat ?? ''}`;

/** Every page's entries once each, oldest first: a page refreshed under a live post may repeat one */
export function readingOrder(pagesNewestFirst: ReadonlyArray<readonly SharedProjectChannelEntry[]>): SharedProjectChannelEntry[] {
  const seen = new Set<string>();
  const out: SharedProjectChannelEntry[] = [];
  for (const page of pagesNewestFirst) {
    for (const entry of page) {
      const key = keyOf(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
  }
  return out.reverse();
}

/**
 * The post the "Mensajes nuevos" marker goes above: the oldest unread one. Read when the tab opens and
 * then kept, so marking the posts as seen does not take the marker away under the person's eyes.
 */
export function firstUnread(oldestFirst: readonly SharedProjectChannelEntry[]): string | null {
  for (const entry of oldestFirst) if (entry.type === 'post' && entry.unread) return entry.op;
  return null;
}

/** The rows to draw, oldest first: a separator where the day changes, the marker, and each post's place in its group */
export function channelRows(oldestFirst: readonly SharedProjectChannelEntry[], marker: string | null, now: number = Date.now()): ChannelRow[] {
  const rows: ChannelRow[] = [];
  let lastDay: string | null = null;
  // The post just drawn, while nothing else came after it: what the next post may fold into
  let lastPost: SharedProjectChannelPost | null = null;
  for (const entry of oldestFirst) {
    const ms = new Date(entry.at).getTime();
    const day = localDay(ms);
    let broken = false;
    if (day !== lastDay) {
      rows.push({ kind: 'day', key: `day:${day}`, day: dayOf(entry.at, now) });
      lastDay = day;
      broken = true;
    }
    if (entry.type === 'post' && entry.op === marker) {
      rows.push({ kind: 'new', key: 'new' });
      broken = true;
    }
    if (entry.type === 'post') {
      const before = broken ? null : lastPost;
      const cont = before !== null && authorKey(before.by) === authorKey(entry.by) && ms - new Date(before.at).getTime() < GROUP_GAP_MS && before.replies.count === 0;
      rows.push({ kind: 'post', key: keyOf(entry), post: entry, cont });
      lastPost = entry;
    } else {
      rows.push({ kind: 'event', key: keyOf(entry), event: entry });
      lastPost = null;
    }
  }
  return rows;
}

/** The newest post of those that are unread, among the ops on screen: what "seen" moves to */
export function newestUnreadOf(oldestFirst: readonly SharedProjectChannelEntry[], visible: ReadonlySet<string>): string | null {
  for (let i = oldestFirst.length - 1; i >= 0; i--) {
    const entry = oldestFirst[i];
    if (entry?.type === 'post' && entry.unread && visible.has(entry.op)) return entry.op;
  }
  return null;
}

// ---------- Seen ----------

/**
 * Margins that shrink the viewport to its middle line. A row that crosses it either is whole on screen
 * or reaches past an edge, and then fills at least half the viewport: how a post too tall to ever be
 * half visible counts as seen.
 */
export const MIDDLE_LINE = '-50% 0px -50% 0px';

// ---------- Drafts ----------

/**
 * What the person has typed and not sent, by box: the channel's (`''`) and each thread's (its root's
 * op). Kept above the boxes, which come and go: a phone's thread takes the stream's place, and the
 * panel changes thread. Outside React's state so a key typed redraws its box and not every message.
 */
export interface Drafts {
  get: (box: string) => string;
  set: (box: string, text: string) => void;
  /** Empties the box only if it still holds what was sent: text typed meanwhile stays. Whether it did */
  clearSent: (box: string, sent: string) => boolean;
  subscribe: (listener: () => void) => () => void;
}

export function createDrafts(): Drafts {
  const texts = new Map<string, string>();
  const listeners = new Set<() => void>();
  const get = (box: string) => texts.get(box) ?? '';
  const set = (box: string, text: string) => {
    if (text === '') texts.delete(box);
    else texts.set(box, text);
    for (const listener of listeners) listener();
  };
  return {
    get,
    set,
    clearSent: (box, sent) => {
      if (get(box).trim() !== sent) return false;
      set(box, '');
      return true;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// ---------- Mentions ----------

/** Someone a draft can name with `@`: the members who are still in the project */
export interface Mentionable {
  person: string;
  name: string;
  me: boolean;
  role: SharedProjectMember['role'];
}

export function mentionables(members: readonly SharedProjectMember[]): Mentionable[] {
  return members.filter((m) => m.role !== null && m.name.trim() !== '').map((m) => ({ person: m.person, name: m.name.trim(), me: m.me, role: m.role }));
}

/** Folds case and accents, so "@jose" finds José */
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The `@word` the caret is in, if any: the `@` starts the text or follows a space or an opening
 * bracket, and what follows it holds no space. An address (`ana@example.com`) is not a mention.
 */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  const lead = at === 0 ? '' : before.charAt(at - 1);
  if (lead !== '' && !/[\s([{]/.test(lead)) return null;
  const query = before.slice(at + 1);
  if (/\s/.test(query) || query.length > 40) return null;
  return { start: at, query };
}

/** The members whose name, or a word of it, starts with what was typed; this person last */
export function matchMentionables(people: readonly Mentionable[], query: string): Mentionable[] {
  const q = fold(query);
  const hits = people.filter((p) => q === '' || fold(p.name).split(/\s+/).some((word) => word.startsWith(q)) || fold(p.name).startsWith(q));
  return [...hits].sort((a, b) => Number(a.me) - Number(b.me) || a.name.localeCompare(b.name));
}

/** The draft with the `@query` at the caret replaced by the name and a space */
export function applyMention(text: string, at: { start: number; caret: number }, name: string): { text: string; caret: number } {
  const insert = `@${name} `;
  const next = text.slice(0, at.start) + insert + text.slice(at.caret).replace(/^ /, '');
  return { text: next, caret: at.start + insert.length };
}

// ---------- Mentions and task keys inside a post ----------

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What a post's text marks: `@` and a member's name or its first word (the rule the core's bell uses),
 * and this project's task keys. Longer names first, so "@Ana María" is not cut at "Ana".
 */
export function channelPattern(names: readonly string[], keyPrefix: string | null): RegExp | null {
  const words = new Set<string>();
  for (const name of names) {
    const whole = name.trim();
    if (!whole) continue;
    words.add(whole);
    const first = whole.split(/\s+/)[0];
    if (first) words.add(first);
  }
  const alternatives: string[] = [];
  if (words.size > 0) {
    const sorted = [...words].sort((a, b) => b.length - a.length).map(escapeRegExp);
    alternatives.push(`(?<![\\p{L}\\p{N}_@.])@(?:${sorted.join('|')})(?![\\p{L}\\p{N}_])`);
  }
  if (keyPrefix) alternatives.push(`(?<![\\p{L}\\p{N}_-])${escapeRegExp(keyPrefix)}-\\d+(?![\\p{L}\\p{N}_])`);
  return alternatives.length > 0 ? new RegExp(alternatives.join('|'), 'giu') : null;
}

function span(className: string, value: string): InlineNode {
  return { type: 'inlineComponent', name: className, attributes: {}, tagName: 'span', properties: { className }, children: [{ type: 'text', value }] };
}

function markText(value: string, pattern: RegExp): InlineNode[] {
  const out: InlineNode[] = [];
  let from = 0;
  for (const match of value.matchAll(pattern)) {
    const start = match.index;
    if (start > from) out.push({ type: 'text', value: value.slice(from, start) });
    out.push(span(match[0].startsWith('@') ? 'ch-mention' : 'workitem-key boxed', match[0]));
    from = start + match[0].length;
  }
  if (from === 0) return [{ type: 'text', value }];
  if (from < value.length) out.push({ type: 'text', value: value.slice(from) });
  return out;
}

function mark(nodes: InlineNode[], pattern: RegExp): InlineNode[] {
  return nodes.flatMap((node): InlineNode[] => {
    if (node.type === 'text') return markText(node.value, pattern);
    // Code, links and images stay as their author wrote them
    if (node.type === 'strong' || node.type === 'emphasis' || node.type === 'strike') return [{ ...node, children: mark(node.children, pattern) }];
    return [node];
  });
}

/** The inline pass for `Markdown`'s `inline`: plain words only, never inside code or a link */
export function channelInline(names: readonly string[], keyPrefix: string | null): MarkdownExtension {
  const pattern = channelPattern(names, keyPrefix);
  return { name: 'channel-marks', transformInline: (nodes) => (pattern ? mark(nodes, pattern) : nodes) };
}

/**
 * A post as one plain line, for a sheet's description: the Markdown marks and the line breaks go. The
 * text is another member's, up to 32 KiB, so every pattern is linear: a link's parts stop at the next
 * opening mark, and a line's lead holds no line break, or a run of either would be read again from
 * each of its characters.
 */
export function plainText(text: string): string {
  return text
    .replace(/!?\[([^[\]]*)\]\([^()]*\)/g, '$1')
    // Only the marks Markdown pairs or puts at a line's start: a literal's own `_` or `|` stays
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/^[ \t]*(?:#{1,6}|>)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The address of this person's own chat, the only one an agent's post links to */
export function ownChatPath(by: SharedProjectAuthor, me: { person: string | null; device: string | null }): string | null {
  if (!by.chat || by.person !== me.person || by.device !== me.device) return null;
  return `/chats/${encodeURIComponent(by.chat)}`;
}
