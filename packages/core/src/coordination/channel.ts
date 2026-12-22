import {
  isRecord,
  type SharedProjectAuthor,
  type SharedProjectChannelEvent,
  type SharedProjectChannelItem,
  type SharedProjectChannelPerson,
  type SharedProjectChannelPost,
  type SharedProjectChannelReaction,
  type SharedProjectChannelReply,
  type SharedProjectChannelThread,
  type TrackerId,
} from '@claudio/shared';
import type { MeshProjectAuthor, MeshProjectMember, MeshProjectMembers, MeshProjectPost, MeshProjectState } from '../mesh/protocol.ts';
import { isoTime, isTime } from './hlc.ts';
import { isTrackerSyncPost, OWNER_STALE_MS, parseOwnerPost } from '../trackers/mesh-sync.ts';

/*
 * The channel of a shared project (docs/mesh-channel.md), as pure functions over the projection.
 *
 * Threads and reactions travel inside `post` ops, as tracker sync's records do: a post whose text is
 * `claudio:channel/v1`, a newline and one JSON object. An older daemon then has nothing new to
 * decode, so no member's log stalls behind an op kind it does not know. The price is that the daemon
 * checks nothing of the envelope: every device checks it here when reading, by the same rules, and
 * leaves out what does not hold together. The text is a member's (or a forger's): nothing in it is
 * believed but its shape; the author is always the op's, as the daemon verified it.
 *
 * Every function here is linear in the posts, after one sort: a project's whole channel is folded on
 * each read (docs/mesh-channel.md#size).
 */

/** The mark that opens an envelope */
export const CHANNEL_MARK = 'claudio:channel/v1';
/** What no person or agent may start a post with: the marks of Claudio's own records */
export const RESERVED_PREFIX = 'claudio:';
/** An envelope, mark included, in UTF-8 */
export const MAX_ENVELOPE_BYTES = 64 * 1024;
/** One emoji grapheme in UTF-8: a family with skin tones is about 30 */
export const MAX_EMOJI_BYTES = 32;
/** A post's or a reply's text, in UTF-16 code units, as every other text of the shared log */
export const CHANNEL_TEXT_MAX = 32 * 1024;
/** The replies a read of a thread gives, the newest */
export const THREAD_REPLIES_MAX = 200;
/** The distinct emoji a post or a reply shows; the rest are counted */
export const REACTIONS_MAX = 20;
/** The posts read ahead of this device's clock that a read position remembers one by one */
const AHEAD_MAX = 500;

const OP = /^[0-9a-f]{64}$/;
// Built at run time: the `v` flag is newer than the compile target, and Node 22 has it
const EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');
/**
 * Each string's answer, once: the emoji property set is large and a test costs microseconds, while a
 * channel uses a handful of emoji thousands of times. Bounded, so a forger's thousands of distinct
 * strings cost their tests and no memory.
 */
const emojiAnswers = new Map<string, boolean>();
const EMOJI_ANSWERS_MAX = 4096;

export type ChannelEnvelope = { kind: 'reply'; to: string; text: string } | { kind: 'react'; to: string; emoji: string; on: boolean };

/** What a post's text is: a plain post, an envelope, or `null` for what the channel leaves out */
export type ChannelText = { kind: 'plain' } | ChannelEnvelope | null;

/** One emoji grapheme as the Unicode list of recommended emoji has it (a keycap, a flag, a family…), at most 32 bytes */
export function isChannelEmoji(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_EMOJI_BYTES) return false;
  const known = emojiAnswers.get(value);
  if (known !== undefined) return known;
  const answer = Buffer.byteLength(value, 'utf8') <= MAX_EMOJI_BYTES && EMOJI.test(value);
  if (emojiAnswers.size < EMOJI_ANSWERS_MAX) emojiAnswers.set(value, answer);
  return answer;
}

/** Whether a text a person or an agent wants to post starts with a mark only Claudio writes */
export const isReservedText = (text: string): boolean => text.startsWith(RESERVED_PREFIX);

/** The text of a post that carries an envelope, its keys in a fixed order */
export function channelEnvelope(envelope: ChannelEnvelope): string {
  const body = envelope.kind === 'reply' ? { kind: 'reply', to: envelope.to, text: envelope.text } : { kind: 'react', to: envelope.to, emoji: envelope.emoji, on: envelope.on };
  return `${CHANNEL_MARK}\n${JSON.stringify(body)}`;
}

/** Whether an envelope's text fits the bound every reader holds it to */
export const envelopeFits = (text: string): boolean => text.length <= MAX_ENVELOPE_BYTES && Buffer.byteLength(text, 'utf8') <= MAX_ENVELOPE_BYTES;

/**
 * A post's text read: `plain` for one without Claudio's marks; the envelope when it holds together;
 * null for anything else that starts with `claudio:` (a tracker-sync record, a later version's mark, a
 * malformed, oversized or forged envelope). Never throws.
 */
export function parseChannelText(text: string): ChannelText {
  if (!text.startsWith(RESERVED_PREFIX)) return { kind: 'plain' };
  if (!text.startsWith(`${CHANNEL_MARK}\n`) || !envelopeFits(text)) return null;
  let body: unknown;
  try {
    body = JSON.parse(text.slice(CHANNEL_MARK.length + 1));
  } catch {
    return null;
  }
  if (!isRecord(body) || Array.isArray(body) || typeof body.to !== 'string' || !OP.test(body.to)) return null;
  const keys = Object.keys(body);
  if (body.kind === 'reply') {
    if (keys.length !== 3 || typeof body.text !== 'string' || !body.text.trim() || body.text.length > CHANNEL_TEXT_MAX) return null;
    return { kind: 'reply', to: body.to, text: body.text };
  }
  if (body.kind === 'react') {
    if (keys.length !== 4 || !isChannelEmoji(body.emoji) || typeof body.on !== 'boolean') return null;
    return { kind: 'react', to: body.to, emoji: body.emoji, on: body.on };
  }
  return null;
}

// ---------- The fold ----------

/** A post or a reply the channel shows: `root` is its own op for a post */
export interface ChannelNode {
  op: string;
  by: MeshProjectAuthor;
  atMs: number;
  text: string;
  root: string;
}

export interface ChannelThread extends ChannelNode {
  /** Oldest first */
  replies: ChannelNode[];
}

/** One person's reaction that stands: the op that set it last */
export interface ChannelReactionMark {
  person: string;
  atMs: number;
  op: string;
}

/** A device that started syncing one of the project's trackers */
export interface ChannelTrackerStart {
  op: string;
  by: MeshProjectAuthor;
  atMs: number;
  tracker: TrackerId;
}

export interface ChannelFold {
  /** The posts, oldest first */
  threads: ChannelThread[];
  /** Every post and reply shown, oldest first */
  nodes: ChannelNode[];
  byOp: ReadonlyMap<string, ChannelNode>;
  threadOf: ReadonlyMap<string, ChannelThread>;
  /** By target op, then by emoji in the order it first stood: the people whose reaction stands, oldest first */
  reactions: ReadonlyMap<string, ReadonlyMap<string, ChannelReactionMark[]>>;
  /** Every reaction op that counts, set or cleared, oldest first: what changed a target's reactions */
  reactionOps: Array<{ op: string; atMs: number; target: string; by: MeshProjectAuthor }>;
  trackers: ChannelTrackerStart[];
}

/** The log's order: clock, then op id */
export const compareNodes = (a: { atMs: number; op: string }, b: { atMs: number; op: string }): number => a.atMs - b.atMs || (a.op < b.op ? -1 : a.op > b.op ? 1 : 0);

/**
 * The projection's posts folded into threads and reactions, by the reading rules:
 * - a reply names its thread's root; one that names a reply (a foreign client's) joins that reply's
 *   root; one whose target is not in the log yet, or is no post, is held back (left out until it is);
 * - a reaction is one per person, target and emoji, the last by clock and op id winning; a person's
 *   devices count as one, and an agent's reaction (a post tagged with a chat) is ignored;
 * - an envelope that does not hold together, or any other text with Claudio's mark, is left out;
 * - so is a post longer than Claudio writes, and anything whose clock is no time a `Date` holds.
 */
export function foldChannel(channel: readonly MeshProjectPost[], members: Pick<MeshProjectMembers, 'owner' | 'members'>): ChannelFold {
  const sorted = [...channel].filter((p) => typeof p.op === 'string' && typeof p.text === 'string' && isTime(p.atMs)).sort(compareNodes);
  const threadOf = new Map<string, ChannelThread>();
  const replies = new Map<string, { post: MeshProjectPost; to: string; text: string }>();
  const reacts: Array<{ post: MeshProjectPost; to: string; emoji: string; on: boolean }> = [];
  const trackerPosts: MeshProjectPost[] = [];
  const threads: ChannelThread[] = [];
  for (const post of sorted) {
    // A forged copy of an op id is the daemon's to refuse; here the first one stands
    if (threadOf.has(post.op) || replies.has(post.op)) continue;
    const read = parseChannelText(post.text);
    if (read === null) {
      if (isTrackerSyncPost(post.text)) trackerPosts.push(post);
      continue;
    }
    if (read.kind === 'plain') {
      // The daemon takes a text of any length; the bound Claudio writes by is also the one it reads by
      if (post.text.length > CHANNEL_TEXT_MAX) continue;
      const thread: ChannelThread = { op: post.op, by: post.by, atMs: post.atMs, text: post.text, root: post.op, replies: [] };
      threadOf.set(post.op, thread);
      threads.push(thread);
    } else if (read.kind === 'reply') replies.set(post.op, { post, to: read.to, text: read.text });
    else reacts.push({ post, to: read.to, emoji: read.emoji, on: read.on });
  }

  // Each reply's root, following replies to replies with the answers remembered: linear, and a cycle
  // (which op ids, being hashes of what names them, cannot form) ends in nothing rather than a loop
  const rootOf = new Map<string, string | null>();
  const resolve = (start: string): string | null => {
    const path = new Set<string>();
    let at = start;
    let found: string | null = null;
    for (;;) {
      if (threadOf.has(at)) {
        found = at;
        break;
      }
      const known = rootOf.get(at);
      if (known !== undefined) {
        found = known;
        break;
      }
      const reply = replies.get(at);
      if (!reply || path.has(at)) break;
      path.add(at);
      at = reply.to;
    }
    for (const op of path) rootOf.set(op, found);
    return found;
  };
  const byOp = new Map<string, ChannelNode>(threads.map((t) => [t.op, t]));
  for (const { post, text } of replies.values()) {
    const root = resolve(post.op);
    const thread = root === null ? undefined : threadOf.get(root);
    if (!thread) continue;
    const node: ChannelNode = { op: post.op, by: post.by, atMs: post.atMs, text, root: thread.op };
    thread.replies.push(node);
    byOp.set(node.op, node);
  }
  // `replies` iterates in the sorted order, so each thread's replies already are oldest first
  const nodes = [...byOp.values()].sort(compareNodes);

  const standing = new Map<string, { target: string; emoji: string; mark: ChannelReactionMark; on: boolean }>();
  const reactionOps: ChannelFold['reactionOps'] = [];
  for (const { post, to, emoji, on } of reacts) {
    if (post.by.chat !== null || !byOp.has(to)) continue;
    reactionOps.push({ op: post.op, atMs: post.atMs, target: to, by: post.by });
    standing.set(`${to}\u0000${post.by.person}\u0000${emoji}`, { target: to, emoji, on, mark: { person: post.by.person, atMs: post.atMs, op: post.op } });
  }
  const set = [...standing.values()].filter((s) => s.on).sort((a, b) => compareNodes(a.mark, b.mark));
  const reactions = new Map<string, Map<string, ChannelReactionMark[]>>();
  for (const { target, emoji, mark } of set) {
    const byEmoji = reactions.get(target) ?? new Map<string, ChannelReactionMark[]>();
    reactions.set(target, byEmoji);
    const marks = byEmoji.get(emoji) ?? [];
    byEmoji.set(emoji, marks);
    marks.push(mark);
  }

  return { threads, nodes, byOp, threadOf, reactions, reactionOps, trackers: trackerStarts(trackerPosts, members) };
}

/**
 * Who started syncing a tracker, by the rules `syncOwners` (../trackers/mesh-sync.ts) applies to the
 * same records: only a person's own record from a member who writes, and while a device holds the sync
 * only that device, the project's owner, or one syncing the same scope and instance takes it. A
 * renewal by the device that holds it starts nothing.
 */
function trackerStarts(posts: readonly MeshProjectPost[], members: Pick<MeshProjectMembers, 'owner' | 'members'>): ChannelTrackerStart[] {
  const writers = new Set(members.members.filter((m) => m.role === 'owner' || m.role === 'member').map((m) => m.person));
  const current = new Map<string, { device: string; atMs: number; scope: string; host: string | null }>();
  const out: ChannelTrackerStart[] = [];
  for (const post of posts) {
    if (post.by.chat !== null || !writers.has(post.by.person)) continue;
    const record = parseOwnerPost(post.text);
    if (!record) continue;
    const held = current.get(record.tracker);
    const live = held !== undefined && post.atMs - held.atMs <= OWNER_STALE_MS;
    const authority = held?.device === post.by.device || post.by.person === members.owner;
    if (record.action === 'release') {
      if (live && authority) current.delete(record.tracker);
      continue;
    }
    if (live && !authority && !(held.scope === record.scope && held.host === record.host)) continue;
    if (!live || held.device !== post.by.device) out.push({ op: post.op, by: post.by, atMs: post.atMs, tracker: record.tracker });
    current.set(record.tracker, { device: post.by.device, atMs: post.atMs, scope: record.scope, host: record.host });
  }
  return out;
}

// ---------- Reading position ----------

/**
 * Where this person read up to: an op and its clock; `op` null when the channel was empty then. The
 * clock is never ahead of this device's when it was set: `ahead` holds the ops read past it, so a post
 * dated ahead stays read without hiding what others write before its date comes.
 */
export interface ChannelPosition {
  op: string | null;
  atMs: number;
  ahead?: ReadonlySet<string>;
}

/** Written by someone other than this person's own hand: another person, or any agent, theirs included */
export const byOther = (by: MeshProjectAuthor, me: string | null): boolean => by.person !== me || by.chat !== null;

/** Whether a post or a reply comes after the position in the log's order; everything does before a first look */
export function isAfter(node: { atMs: number; op: string }, position: ChannelPosition | null): boolean {
  if (!position) return false;
  // The channel was empty at the first look: whatever it holds now came after, whatever its clock says
  if (position.op === null) return true;
  if (position.op === node.op || position.ahead?.has(node.op)) return false;
  return compareNodes(node, { atMs: position.atMs, op: position.op }) > 0;
}

/** The posts and replies by others after the position: what the tab counts */
export function unreadCount(fold: ChannelFold, me: string | null, position: ChannelPosition | null): number {
  if (!position) return 0;
  let n = 0;
  for (const node of fold.nodes) if (byOther(node.by, me) && isAfter(node, position)) n += 1;
  return n;
}

/**
 * The position once this person read up to `node`, with this device's clock at `now`: never behind
 * `current`, and never further on than `now`. What was read past that is kept by op, the newest
 * {@link AHEAD_MAX}; the ones a later position covers are dropped.
 */
export function readUpTo(fold: ChannelFold, node: ChannelNode, current: ChannelPosition | null, now: number): ChannelPosition {
  const reached = { op: node.op, atMs: Math.min(node.atMs, now) };
  const held = current && current.op !== null ? { op: current.op, atMs: current.atMs } : null;
  const base = held && compareNodes(reached, held) <= 0 ? held : reached;
  const read = (n: ChannelNode) => compareNodes(n, node) <= 0 || n.op === current?.op || (current?.ahead?.has(n.op) ?? false);
  const ahead = fold.nodes.filter((n) => compareNodes(n, base) > 0 && read(n)).map((n) => n.op);
  return { ...base, ahead: new Set(ahead.slice(-AHEAD_MAX)) };
}

/** The newest post or reply: where a first look puts the position, so it marks nothing as new */
export function newestPosition(fold: ChannelFold, now: number): ChannelPosition {
  const last = fold.nodes[fold.nodes.length - 1];
  return last ? readUpTo(fold, last, null, now) : { op: null, atMs: 0 };
}

// ---------- System events ----------

/** A one-line event derived from the projection, before the names and rows of this device are put in */
export type ChannelSystemEvent =
  | { kind: 'claim'; id: string; atMs: number; item: string; title: string; by: MeshProjectAuthor }
  | { kind: 'decision'; id: string; atMs: number; entry: string; title: string; approvers: string[] }
  | { kind: 'done'; id: string; atMs: number; item: string; title: string }
  | { kind: 'tracker'; id: string; atMs: number; tracker: TrackerId; by: MeshProjectAuthor }
  | { kind: 'joined'; id: string; atMs: number; person: string };

const titleOf = (fields: Record<string, unknown>): string => (typeof fields.title === 'string' ? fields.title : '');

/**
 * The events of the channel: a claim taken (one line per item, device and chat: the projection keeps a
 * claim's last writer, and renewals are not ops), a decision made binding (with who approved it), an
 * item done, a device that started syncing a tracker, a member who joined. Never written, never stored.
 */
export function channelEvents(state: Pick<MeshProjectState, 'items' | 'memory'>, members: Pick<MeshProjectMembers, 'owner' | 'members'>, fold: ChannelFold): ChannelSystemEvent[] {
  const personOf = new Map<string, string>();
  for (const m of members.members) for (const d of m.devices) personOf.set(d.device, m.person);
  const out: ChannelSystemEvent[] = [];
  for (const item of state.items) {
    const title = titleOf(item.fields);
    for (const claim of item.claims) {
      const person = personOf.get(claim.device);
      if (!person || !isTime(claim.atMs)) continue;
      out.push({ kind: 'claim', id: `claim:${item.id}:${claim.device}:${claim.chat ?? ''}`, atMs: claim.atMs, item: item.id, title, by: { person, device: claim.device, chat: claim.chat } });
    }
    if (item.fields.status === 'done' && isTime(item.updatedMs)) out.push({ kind: 'done', id: `done:${item.id}`, atMs: item.updatedMs, item: item.id, title });
  }
  for (const entry of state.memory) {
    if (entry.fields.kind !== 'decision' || (entry.status !== 'approved' && entry.status !== 'superseded')) continue;
    const approvals = [...entry.approvals].sort(compareNodes);
    const binding = entry.required <= 0 ? entry.createdMs : approvals[entry.required - 1]?.atMs;
    if (!isTime(binding)) continue;
    out.push({ kind: 'decision', id: `decision:${entry.id}`, atMs: binding, entry: entry.id, title: titleOf(entry.fields), approvers: [...new Set(approvals.map((a) => a.person))] });
  }
  for (const start of fold.trackers) out.push({ kind: 'tracker', id: `tracker:${start.op}`, atMs: start.atMs, tracker: start.tracker, by: start.by });
  for (const m of members.members) {
    if (m.person === members.owner || !isTime(m.addedMs) || m.addedMs <= 0) continue;
    out.push({ kind: 'joined', id: `joined:${m.person}`, atMs: m.addedMs, person: m.person });
  }
  return out;
}

/** Whether an event is something a person did, for the channel's filter; the rest is an agent's or a device's */
export function eventByPerson(event: ChannelSystemEvent): boolean {
  if (event.kind === 'claim') return event.by.chat === null;
  return event.kind !== 'tracker';
}

// ---------- Views ----------

/** What a view needs of this device: the person, the names the chain gives, and the rows it has */
export interface ChannelViewContext {
  me: string | null;
  members: Pick<MeshProjectMembers, 'members'>;
  /** The read position; null before a first look */
  position: ChannelPosition | null;
  /** A shared item's row and key here */
  item(meshItem: string): { itemId: string | null; key: string | null };
}

/** Names by person and by device, looked up once per view rather than once per post */
export function namesOf(members: Pick<MeshProjectMembers, 'members'>): { person: (p: string) => string; device: (d: string) => string } {
  const people = new Map<string, MeshProjectMember>();
  const devices = new Map<string, string>();
  for (const m of members.members) {
    people.set(m.person, m);
    for (const d of m.devices) devices.set(d.device, d.name);
  }
  return { person: (p) => people.get(p)?.name ?? '', device: (d) => devices.get(d) ?? '' };
}

export class ChannelView {
  private readonly names: ReturnType<typeof namesOf>;

  constructor(
    readonly fold: ChannelFold,
    private readonly ctx: ChannelViewContext,
  ) {
    this.names = namesOf(ctx.members);
  }

  author(by: MeshProjectAuthor): SharedProjectAuthor {
    return { person: by.person, personName: this.names.person(by.person), device: by.device, deviceName: this.names.device(by.device), chat: by.chat };
  }

  person(person: string): SharedProjectChannelPerson {
    return { person, name: this.names.person(person) };
  }

  /**
   * A target's reactions, in the order each emoji first stood: at most {@link REACTIONS_MAX}, this
   * person's own always among them and then those of most people, so one member who sets hundreds
   * crowds out nobody else's. `reactionsOmitted` counts the distinct emoji left out, when there are any.
   */
  reactions(target: string): { reactions: SharedProjectChannelReaction[]; reactionsOmitted?: number } {
    const byEmoji = this.fold.reactions.get(target);
    if (!byEmoji) return { reactions: [] };
    const all = [...byEmoji].map(([emoji, marks]) => ({ emoji, marks, mine: marks.some((m) => m.person === this.ctx.me) }));
    const kept = new Set(all.length <= REACTIONS_MAX ? all : [...all].sort((a, b) => Number(b.mine) - Number(a.mine) || b.marks.length - a.marks.length).filter((r, i) => r.mine || i < REACTIONS_MAX));
    const reactions = all.filter((r) => kept.has(r)).map(({ emoji, marks, mine }) => ({ emoji, count: marks.length, people: marks.map((m) => this.person(m.person)), mine }));
    return { reactions, ...(all.length > reactions.length ? { reactionsOmitted: all.length - reactions.length } : {}) };
  }

  unread(node: ChannelNode): boolean {
    return byOther(node.by, this.ctx.me) && isAfter(node, this.ctx.position);
  }

  post(thread: ChannelThread): SharedProjectChannelPost {
    const people: string[] = [];
    for (const r of thread.replies) if (!people.includes(r.by.person)) people.push(r.by.person);
    const last = thread.replies[thread.replies.length - 1];
    return {
      type: 'post',
      op: thread.op,
      by: this.author(thread.by),
      at: isoTime(thread.atMs),
      text: thread.text,
      replies: { count: thread.replies.length, lastAt: last ? isoTime(last.atMs) : null, people: people.map((p) => this.person(p)), unread: thread.replies.filter((r) => this.unread(r)).length },
      ...this.reactions(thread.op),
      unread: this.unread(thread),
    };
  }

  reply(node: ChannelNode): SharedProjectChannelReply {
    return { op: node.op, root: node.root, by: this.author(node.by), at: isoTime(node.atMs), text: node.text, ...this.reactions(node.op), unread: this.unread(node) };
  }

  /** A thread with its newest `max` replies, oldest first, and how many older ones it leaves out */
  thread(thread: ChannelThread, max: number): SharedProjectChannelThread {
    const omitted = Math.max(0, thread.replies.length - max);
    return { root: this.post(thread), replies: thread.replies.slice(omitted).map((r) => this.reply(r)), ...(omitted ? { omitted } : {}) };
  }

  event(event: ChannelSystemEvent): SharedProjectChannelEvent {
    const base = { type: 'event' as const, id: event.id, at: isoTime(event.atMs) };
    const item = (sharedId: string, title: string): SharedProjectChannelItem => ({ sharedId, ...this.ctx.item(sharedId), title });
    switch (event.kind) {
      case 'claim':
        return { ...base, kind: 'claim', item: item(event.item, event.title), by: this.author(event.by) };
      case 'decision':
        return { ...base, kind: 'decision', entry: event.entry, title: event.title, approvers: event.approvers.map((p) => this.person(p)) };
      case 'done':
        return { ...base, kind: 'done', item: item(event.item, event.title) };
      case 'tracker':
        return { ...base, kind: 'tracker', tracker: event.tracker, by: this.author(event.by) };
      case 'joined':
        return { ...base, kind: 'joined', person: this.person(event.person) };
    }
  }
}

/**
 * Whether a reply goes into a thread this person wrote in by hand, its root or a reply before it. Where
 * they first wrote in each thread is found once and kept for the answers that follow: a read may bring
 * thousands of replies to one thread. Made for one fold and thrown away with it.
 */
export function repliesToMine(me: string | null): (thread: ChannelThread, reply: ChannelNode) => boolean {
  const first = new Map<string, ChannelNode | null>();
  const mine = (n: ChannelNode) => n.by.person === me && n.by.chat === null;
  return (thread, reply) => {
    if (me === null) return false;
    if (mine(thread)) return true;
    let from = first.get(thread.op);
    if (from === undefined) {
      from = thread.replies.find(mine) ?? null;
      first.set(thread.op, from);
    }
    return from !== null && compareNodes(from, reply) < 0;
  };
}
