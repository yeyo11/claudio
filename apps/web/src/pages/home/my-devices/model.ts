import type { MyDevicesAuthor, MyDevicesChat, MyDevicesDevice, MyDevicesGap, MyDevicesHidden, MyDevicesPage, MyDevicesPresence, MyDevicesThread } from '@claudio/shared';
import { dayOf, GROUP_GAP_MS, type DayLabel } from '../channel/model';

/*
 * What the My devices tab computes from the space's pages (docs/my-devices-channel.md, plan §6.3): the
 * rows in reading order with the Canal tab's day separators, grouping and "new messages" marker, the
 * line in place of a cleared device's history and of a revoked device's posts, and the order of the
 * presence strip. Pure, so the web tests read it without a screen.
 */

export type MyDevicesRow =
  | { kind: 'day'; key: string; day: DayLabel }
  | { kind: 'new'; key: string }
  | { kind: 'hidden'; key: string; hidden: MyDevicesHidden }
  | { kind: 'gap'; key: string; gap: MyDevicesGap }
  | { kind: 'post'; key: string; thread: MyDevicesThread; cont: boolean };

/** One author for grouping: the device, and the chat when an agent wrote it */
export const authorKey = (by: MyDevicesAuthor): string => `${by.device}:${by.chat ?? ''}`;

/** The local calendar day of a moment, as the person's clock reads it */
function localDay(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1)}-${String(d.getDate())}`;
}

/** Every page's threads once each, oldest first: a page refreshed under a live post may repeat one */
export function readingOrder(pagesNewestFirst: ReadonlyArray<readonly MyDevicesThread[]>): MyDevicesThread[] {
  const seen = new Set<string>();
  const out: MyDevicesThread[] = [];
  for (const page of pagesNewestFirst) {
    for (const thread of page) {
      if (seen.has(thread.post.op)) continue;
      seen.add(thread.post.op);
      out.push(thread);
    }
  }
  return out.reverse();
}

/** The thread "Mensajes nuevos" goes above: the oldest whose root is unread, read once when the tab opens */
export function firstUnread(oldestFirst: readonly MyDevicesThread[]): string | null {
  return oldestFirst.find((t) => t.post.unread)?.post.op ?? null;
}

/** The newest unread root among those on screen: what "seen" moves to */
export function newestUnreadOf(oldestFirst: readonly MyDevicesThread[], visible: ReadonlySet<string>): string | null {
  for (let i = oldestFirst.length - 1; i >= 0; i--) {
    const thread = oldestFirst[i];
    if (thread?.post.unread && visible.has(thread.post.op)) return thread.post.op;
  }
  return null;
}

/** A thread's replies this device has not read yet */
export const unreadReplies = (thread: MyDevicesThread): number => thread.replies.filter((r) => r.unread).length;

/**
 * The rows to draw, oldest first. A revoked device's hidden posts are one line each at the top, since
 * they carry no time. A cleared device's history is one line just before the first post held after it
 * (its `before`): at the top when it names no time, at the end when every post shown is older. While
 * older pages are still to load (`complete` false), a gap older than every post shown waits for them.
 */
export function myDevicesRows(
  oldestFirst: readonly MyDevicesThread[],
  marker: string | null,
  lines: { gaps: readonly MyDevicesGap[]; hidden: readonly MyDevicesHidden[]; complete?: boolean } = { gaps: [], hidden: [] },
  now: number = Date.now(),
): MyDevicesRow[] {
  const rows: MyDevicesRow[] = [];
  const complete = lines.complete ?? true;
  for (const hidden of lines.hidden) if (hidden.count > 0) rows.push({ kind: 'hidden', key: `hidden:${hidden.device}`, hidden });
  const placed = new Set<string>();
  const gaps = [...lines.gaps].sort((a, b) => (a.before ?? '').localeCompare(b.before ?? ''));
  const oldest = oldestFirst[0]?.post.at;
  for (const gap of gaps) {
    if (gap.before !== null) continue;
    rows.push({ kind: 'gap', key: `gap:${gap.device}`, gap });
    placed.add(gap.device);
  }
  if (!complete) for (const gap of gaps) if (gap.before !== null && oldest !== undefined && gap.before <= oldest) placed.add(gap.device);
  let lastDay: string | null = null;
  let last: MyDevicesThread | null = null;
  for (const thread of oldestFirst) {
    const at = thread.post.at;
    const ms = new Date(at).getTime();
    let broken = false;
    for (const gap of gaps) {
      if (placed.has(gap.device) || gap.before === null || gap.before > at) continue;
      rows.push({ kind: 'gap', key: `gap:${gap.device}`, gap });
      placed.add(gap.device);
      broken = true;
    }
    const day = localDay(ms);
    if (day !== lastDay) {
      rows.push({ kind: 'day', key: `day:${day}`, day: dayOf(at, now) });
      lastDay = day;
      broken = true;
    }
    if (thread.post.op === marker) {
      rows.push({ kind: 'new', key: 'new' });
      broken = true;
    }
    const before = broken ? null : last;
    const cont = before !== null && authorKey(before.post.by) === authorKey(thread.post.by) && ms - new Date(before.post.at).getTime() < GROUP_GAP_MS && before.replyCount === 0;
    rows.push({ kind: 'post', key: `post:${thread.post.op}`, thread, cont });
    last = thread;
  }
  // Every post shown is older than what the device holds after the gap: it closes the stream
  for (const gap of gaps) if (!placed.has(gap.device)) rows.push({ kind: 'gap', key: `gap:${gap.device}`, gap });
  return rows;
}

/** The page's lines and strip, from the newest page asked: the first one, which the refreshes keep current */
export function pageHead(pages: readonly MyDevicesPage[] | undefined): Pick<MyDevicesPage, 'gaps' | 'hidden' | 'presence' | 'size' | 'unread' | 'held' | 'waitingWrites' | 'forks'> | null {
  const first = pages?.[0];
  return first
    ? { gaps: first.gaps, hidden: first.hidden, presence: first.presence, size: first.size, unread: first.unread, held: first.held, waitingWrites: first.waitingWrites, forks: first.forks }
    : null;
}

// ---------- The presence strip ----------

/** A chat working now first, then the live ones, then the rest; by title inside each */
const chatRank = (chat: MyDevicesChat): number => (chat.working ? 0 : chat.live ? 1 : 2);

export function orderChats(chats: readonly MyDevicesChat[]): MyDevicesChat[] {
  return [...chats].sort((a, b) => chatRank(a) - chatRank(b) || a.title.localeCompare(b.title));
}

/**
 * The devices as the strip lists them: those that take part first, with their live chats first, this
 * device leading its group; a device that cannot take part (off, or on an older daemon) after them, so
 * it is still listed with why.
 */
export function orderDevices(devices: readonly MyDevicesDevice[]): MyDevicesDevice[] {
  const rank = (d: MyDevicesDevice) => (d.takesPart === 'yes' ? 0 : 1);
  const live = (d: MyDevicesDevice) => (d.chats.some((c) => c.working || c.live) ? 0 : 1);
  return [...devices]
    .sort((a, b) => rank(a) - rank(b) || Number(b.self) - Number(a.self) || live(a) - live(b) || a.name.localeCompare(b.name))
    .map((d) => ({ ...d, chats: orderChats(d.chats) }));
}

/** What the chat's line says after its title: the task of an orchestration, else the item, else the branch */
export function chatWhere(chat: MyDevicesChat): { kind: 'task' | 'item' | 'branch'; value: string } | null {
  if (chat.task) return { kind: 'task', value: chat.task };
  if (chat.item) return { kind: 'item', value: chat.item };
  if (chat.branch) return { kind: 'branch', value: chat.branch };
  return null;
}

/** Whether the strip has anything to say: a device besides this one, a claim, or a catch-up */
export function stripHasContent(presence: MyDevicesPresence): boolean {
  return presence.devices.some((d) => !d.self || d.chats.length > 0) || presence.claims.length > 0 || presence.catchingUp.length > 0;
}
