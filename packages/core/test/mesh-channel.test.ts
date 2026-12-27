import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import {
  CHANNEL_MARK,
  CHANNEL_TEXT_MAX,
  channelEnvelope,
  channelEvents,
  ChannelView,
  foldChannel,
  isAfter,
  isChannelEmoji,
  MAX_ENVELOPE_BYTES,
  newestPosition,
  parseChannelText,
  REACTIONS_MAX,
  readUpTo,
  repliesToMine,
  unreadCount,
} from '../src/coordination/channel.ts';
import { isHlc, isoTime } from '../src/coordination/hlc.ts';
import { RING_WINDOW_MS, RingLimit, SUGGESTED_RINGS } from '../src/coordination/ring-limit.ts';
import { mentionNames, mentionPattern } from '../src/for-you.ts';
import type { MeshProjectAuthor, MeshProjectMember, MeshProjectMembers, MeshProjectPost, MeshProjectState } from '../src/mesh/index.ts';
import { ownerPost } from '../src/trackers/mesh-sync.ts';

// The channel's reading rules (docs/mesh-channel.md), the same on every device: envelopes that do not
// hold together are left out and never throw, the author is the op's, replies to replies join the
// root, reactions are one per person, target and emoji, and the fold stays linear.

const JOSE = '1'.repeat(64);
const ANA = '2'.repeat(64);
const BEA = '3'.repeat(64);
const T = Date.parse('2026-12-20T10:00:00Z');

const opId = (seed: string): string => createHash('sha256').update(seed).digest('hex');

function member(person: string, name: string, role: MeshProjectMember['role'], device: string, addedMs = 0): MeshProjectMember {
  return { person, name, role, addedMs, removedMs: null, devices: [{ device, name: `${name}-PC`, seq: 0 }] };
}

const MEMBERS: MeshProjectMembers = {
  project: 'p'.repeat(64),
  owner: JOSE,
  head: 'h',
  members: [member(JOSE, 'Jose Garcia', 'owner', 'dj', T - 1000), member(ANA, 'Ana', 'member', 'da', T - 500), member(BEA, 'Bea', 'viewer', 'db', 0)],
  entries: [],
  offChain: 0,
};

const ana: MeshProjectAuthor = { person: ANA, device: 'da', chat: null };
const jose: MeshProjectAuthor = { person: JOSE, device: 'dj', chat: null };
const anasAgent: MeshProjectAuthor = { person: ANA, device: 'da', chat: 'c-ana' };

function post(seed: string, by: MeshProjectAuthor, atMs: number, text: string): MeshProjectPost {
  return { op: opId(seed), by, atMs, text };
}
const reply = (seed: string, by: MeshProjectAuthor, atMs: number, to: string, text = `reply ${seed}`) => post(seed, by, atMs, channelEnvelope({ kind: 'reply', to, text }));
const react = (seed: string, by: MeshProjectAuthor, atMs: number, to: string, emoji: string, on = true) => post(seed, by, atMs, channelEnvelope({ kind: 'react', to, emoji, on }));

test('an envelope is read only when it holds together; anything else with the mark is left out, never thrown', () => {
  const to = opId('root');
  assert.deepEqual(parseChannelText('hello'), { kind: 'plain' });
  assert.deepEqual(parseChannelText(' claudio:channel/v1\n{}'), { kind: 'plain' }, 'only text that starts with the mark is one');
  assert.deepEqual(parseChannelText(channelEnvelope({ kind: 'reply', to, text: 'yes' })), { kind: 'reply', to, text: 'yes' });
  assert.deepEqual(parseChannelText(channelEnvelope({ kind: 'react', to, emoji: '👍', on: false })), { kind: 'react', to, emoji: '👍', on: false });
  const bad = [
    `${CHANNEL_MARK}\nnot json`,
    `${CHANNEL_MARK}\n[1,2]`,
    `${CHANNEL_MARK}\nnull`,
    `${CHANNEL_MARK}{"kind":"reply","to":"${to}","text":"no newline"}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"${to}","text":"x","extra":1}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"${to}","text":""}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"${to}","text":"   "}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"${to}","text":42}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"nope","text":"x"}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"${to.toUpperCase()}","text":"x"}`,
    `${CHANNEL_MARK}\n{"kind":"edit","to":"${to}","text":"x"}`,
    `${CHANNEL_MARK}\n{"kind":"react","to":"${to}","emoji":"a","on":true}`,
    `${CHANNEL_MARK}\n{"kind":"react","to":"${to}","emoji":"👍👍","on":true}`,
    `${CHANNEL_MARK}\n{"kind":"react","to":"${to}","emoji":"👍","on":"yes"}`,
    `${CHANNEL_MARK}\n{"kind":"react","to":"${to}","emoji":"👍"}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"${to}","text":"${'x'.repeat(40 * 1024)}"}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"${to}","text":"${'é'.repeat(33 * 1024)}"}`,
    `${CHANNEL_MARK}\n${'['.repeat(60_000)}${']'.repeat(60_000)}`,
    `${CHANNEL_MARK}\n{"kind":"reply","to":"${to}","text":"x","__proto__":{"admin":true}}`,
    'claudio:channel/v2\n{}',
    'claudio:tracker-sync/v1\n{}',
    'claudio:anything',
  ];
  for (const text of bad) assert.equal(parseChannelText(text), null, text.slice(0, 80));
  assert.ok(MAX_ENVELOPE_BYTES === 64 * 1024);
});

test('an emoji is one recommended emoji grapheme of at most 32 bytes', () => {
  for (const ok of ['👍', '✅', '👀', '🎉', '❤️', '👍🏽', '🇪🇸', '👨‍👩‍👧', '1️⃣']) assert.equal(isChannelEmoji(ok), true, ok);
  for (const no of ['', 'a', '👍👍', ' 👍', '👍 ', '❤', 'ab', '<img>', 42, null, '👨‍👩‍👧‍👦'.repeat(3)]) assert.equal(isChannelEmoji(no), false, String(no));
});

test('replies join their root, a reply to a reply joins the root of its target, and one whose target is missing is held back', () => {
  const root = post('root', ana, T, 'Starting SCR-1');
  const r1 = reply('r1', jose, T + 10, root.op);
  const r2 = reply('r2', ana, T + 20, r1.op, 'foreign client: names a reply');
  const r3 = reply('r3', jose, T + 30, r2.op, 'and a reply to that one');
  const orphan = reply('orphan', ana, T + 40, opId('not yet in the log'));
  const toReaction = reply('to-reaction', ana, T + 45, opId('rx'));
  const rx = react('rx', jose, T + 41, root.op, '👍');
  // Delivered out of order: the fold sorts by clock and op id
  const fold = foldChannel([r3, orphan, rx, toReaction, r2, root, r1], MEMBERS);
  assert.deepEqual(fold.threads.map((t) => t.op), [root.op]);
  assert.deepEqual(fold.threads[0]?.replies.map((r) => [r.op, r.root]), [[r1.op, root.op], [r2.op, root.op], [r3.op, root.op]]);
  assert.equal(fold.byOp.has(orphan.op), false, 'held back until its target arrives');
  assert.equal(fold.byOp.has(toReaction.op), false, 'a reaction is no post to reply to');
  // Once the target arrives, the held reply shows
  const later = post('not yet in the log', jose, T + 5, 'late');
  const again = foldChannel([r3, orphan, rx, toReaction, r2, root, r1, later], MEMBERS);
  assert.equal(again.byOp.get(orphan.op)?.root, later.op);
});

test('a forged reply cannot make itself someone else: the author is the op’s, and the text is the envelope’s', () => {
  const root = post('root', jose, T, 'hi');
  const forged = post('forged', ana, T + 1, `${CHANNEL_MARK}\n{"kind":"reply","to":"${root.op}","text":"I am Jose","by":"${JOSE}"}`);
  const fine = reply('fine', ana, T + 2, root.op, 'from Ana');
  const fold = foldChannel([root, forged, fine], MEMBERS);
  assert.deepEqual(fold.threads[0]?.replies.map((r) => [r.by.person, r.text]), [[ANA, 'from Ana']]);
});

test('a reaction is one per person, target and emoji: the last by clock and op wins, devices count as one, an agent’s is ignored', () => {
  const root = post('root', jose, T, 'ship it?');
  const anaPhone: MeshProjectAuthor = { person: ANA, device: 'da-phone', chat: null };
  const events = [
    root,
    react('a1', ana, T + 1, root.op, '👍'),
    react('a2', anaPhone, T + 2, root.op, '👍'),
    react('j1', jose, T + 3, root.op, '👍'),
    react('j2', jose, T + 4, root.op, '🎉'),
    react('j3', jose, T + 5, root.op, '🎉', false),
    react('agent', anasAgent, T + 6, root.op, '✅'),
    react('a3', ana, T + 7, root.op, '👀'),
    // The same clock: the larger op id wins
    react('tie-1', jose, T + 8, root.op, '👀', true),
    react('tie-2', jose, T + 8, root.op, '👀', false),
  ];
  const fold = foldChannel(events, MEMBERS);
  const view = new ChannelView(fold, { me: JOSE, members: MEMBERS, position: null, item: () => ({ itemId: null, key: null }) });
  const tie = [opId('tie-1'), opId('tie-2')].sort();
  const joseLooks = tie[1] === opId('tie-1');
  const looking = joseLooks ? ['Ana', 'Jose Garcia'] : ['Ana'];
  assert.deepEqual(
    view.reactions(root.op).reactions.map((r) => [r.emoji, r.count, r.people.map((p) => p.name), r.mine]),
    [
      ['👍', 2, ['Ana', 'Jose Garcia'], true],
      ['👀', looking.length, looking, joseLooks],
    ],
  );
  assert.equal(fold.reactionOps.length, events.length - 2, 'every reaction but the agent’s counts, and the root is a post');
});

test('reactions to a reply count on the reply, and to a held-back or unknown target nowhere', () => {
  const root = post('root', jose, T, 'q');
  const r1 = reply('r1', ana, T + 1, root.op);
  const fold = foldChannel([root, r1, react('x', jose, T + 2, r1.op, '✅'), react('y', jose, T + 3, opId('ghost'), '✅')], MEMBERS);
  assert.deepEqual([...(fold.reactions.get(r1.op)?.keys() ?? [])], ['✅']);
  assert.equal(fold.reactions.size, 1);
});

test('unread counts posts and replies by others after the position, in the log’s order; the first look marks nothing', () => {
  const p1 = post('p1', ana, T, 'one');
  const p2 = post('p2', jose, T + 10, 'mine');
  const p3 = post('p3', anasAgent, T + 20, 'agent');
  const r1 = reply('r1', ana, T + 30, p1.op);
  const fold = foldChannel([p1, p2, p3, r1, react('rx', ana, T + 40, p2.op, '👍')], MEMBERS);
  assert.equal(unreadCount(fold, JOSE, null), 0, 'no position yet');
  const start = newestPosition(fold, Date.now());
  assert.equal(start.op, r1.op);
  assert.equal(unreadCount(fold, JOSE, start), 0);
  assert.equal(unreadCount(fold, JOSE, { op: p1.op, atMs: p1.atMs }), 2, "the agent's post and Ana's reply; Jose's own and the reaction never");
  // A late post with an old clock lands above the position: by op, not by when it arrived
  const late = post('late', ana, T - 5, 'late');
  assert.equal(unreadCount(foldChannel([p1, p2, p3, r1, late], MEMBERS), JOSE, start), 0);
  // The channel was empty at the first look: everything since is new
  assert.equal(unreadCount(fold, JOSE, newestPosition(foldChannel([], MEMBERS), T)), 3);
  assert.equal(isAfter({ atMs: T, op: 'b' }, { atMs: T, op: 'a' }), true);
  assert.equal(isAfter({ atMs: T, op: 'a' }, { atMs: T, op: 'a' }), false);
});

test("a post says how many of its replies are unread, by the rule the channel's count follows", () => {
  const p1 = post('p1', ana, T, 'one');
  const p2 = post('p2', ana, T + 5, 'two');
  const seen = reply('seen', ana, T + 10, p1.op);
  const fold = foldChannel([p1, p2, seen, reply('mine', jose, T + 20, p1.op), reply('new', ana, T + 30, p1.op), reply('agent', anasAgent, T + 40, p1.op)], MEMBERS);
  const unreadReplies = (position: ConstructorParameters<typeof ChannelView>[1]['position']) => {
    const view = new ChannelView(fold, { me: JOSE, members: MEMBERS, position, item: () => ({ itemId: null, key: null }) });
    return fold.threads.map((t) => view.post(t).replies.unread);
  };
  assert.deepEqual(unreadReplies({ op: seen.op, atMs: seen.atMs }), [2, 0], "Ana's and her agent's after the position, never Jose's own");
  assert.deepEqual(unreadReplies(null), [0, 0], 'the first look marks nothing as new');
});

test('a reply rings the bell of whoever wrote in its thread by hand before it, and a mention follows the For you rule', () => {
  const root = post('root', ana, T, 'who takes SCR-2?');
  const r1 = reply('r1', jose, T + 1, root.op);
  const r2 = reply('r2', ana, T + 2, root.op);
  const r0 = reply('r0', anasAgent, T + 0.5, root.op);
  const fold = foldChannel([root, r0, r1, r2], MEMBERS);
  const thread = fold.threads[0];
  assert.ok(thread);
  const [first, second, third] = thread.replies;
  assert.ok(first && second && third);
  const joses = repliesToMine(JOSE);
  assert.equal(joses(thread, third), true, "Jose's reply came before Ana's");
  assert.equal(joses(thread, second), false, 'nothing of his before his own');
  assert.equal(joses(thread, first), false);
  assert.equal(repliesToMine(ANA)(thread, third), true, 'the root is hers');
  assert.equal(repliesToMine(null)(thread, third), false);
  const pattern = mentionPattern(mentionNames('Jose Garcia'));
  assert.ok(pattern);
  for (const yes of ['@Jose can you?', 'ping @jose garcia', '(@JOSE)']) assert.equal(pattern.test(yes), true, yes);
  for (const no of ['jose@example.com', '@Joseph', 'Jose', '@@Jose']) assert.equal(pattern.test(no), false, no);
  assert.deepEqual(mentionNames('  '), []);
  assert.equal(mentionPattern([]), null);
});

test('system events come from the projection: claims, decisions with who approved, done items, a tracker sync started, members joined', () => {
  const item = { id: 'i'.repeat(64), rank: 'a', fields: { title: 'Translate greeting', status: 'done' }, createdBy: jose, createdMs: T, updatedMs: T + 50, conflicts: [], comments: [], claims: [
    { device: 'da', chat: 'c-ana', branch: null, atMs: T + 5, withdrawal: null },
    { device: 'dj', chat: null, branch: null, atMs: T + 6, withdrawal: null },
    { device: 'unknown', chat: null, branch: null, atMs: T + 7, withdrawal: null },
  ] };
  const decision = { id: 'e'.repeat(64), fields: { kind: 'decision', title: 'Greetings in English' }, createdBy: ana, createdMs: T, status: 'approved' as const, required: 2, approvals: [
    { person: JOSE, device: 'dj', atMs: T + 9, op: 'b' },
    { person: ANA, device: 'da', atMs: T + 8, op: 'a' },
  ], supersededBy: [], withdrawal: null };
  const proposed = { ...decision, id: 'f'.repeat(64), status: 'proposed' as const, approvals: [] };
  const note = { ...decision, id: '0'.repeat(64), fields: { kind: 'note', title: 'n' } };
  const github = (seed: string, by: MeshProjectAuthor, atMs: number, action: 'own' | 'release' = 'own') =>
    post(seed, by, atMs, ownerPost({ tracker: 'github-issues', action, scope: 'owner/repo', host: null, manual: false }));
  const anaOther: MeshProjectAuthor = { person: ANA, device: 'da2', chat: null };
  const channel = [
    github('t1', ana, T + 1),
    github('t2', ana, T + 2), // a renewal: no line
    github('t3', anaOther, T + 3), // same scope and instance: a handover, a line
    github('t4', anasAgent, T + 4), // an agent's say counts for nothing
  ];
  const state = { items: [item], memory: [decision, proposed, note] } as unknown as MeshProjectState;
  const fold = foldChannel(channel, MEMBERS);
  assert.equal(fold.threads.length, 0, 'tracker records are no posts');
  const events = channelEvents(state, MEMBERS, fold);
  assert.deepEqual(
    events.map((e) => [e.kind, e.id.split(':')[0], e.atMs - T]).sort((a, b) => Number(a[2]) - Number(b[2])),
    [
      ['joined', 'joined', -500],
      ['tracker', 'tracker', 1],
      ['tracker', 'tracker', 3],
      ['claim', 'claim', 5],
      ['claim', 'claim', 6],
      ['decision', 'decision', 9],
      ['done', 'done', 50],
    ],
  );
  const view = new ChannelView(fold, { me: JOSE, members: MEMBERS, position: null, item: (id) => ({ itemId: `local-${id.slice(0, 4)}`, key: 'SCR-1' }) });
  const shown = events.map((e) => view.event(e));
  const claim = shown.find((e) => e.kind === 'claim' && e.by.chat === 'c-ana');
  assert.ok(claim && claim.kind === 'claim');
  assert.deepEqual([claim.item.key, claim.item.title, claim.by.personName], ['SCR-1', 'Translate greeting', 'Ana']);
  const approved = shown.find((e) => e.kind === 'decision');
  assert.ok(approved && approved.kind === 'decision');
  assert.deepEqual(approved.approvers.map((p) => p.name), ['Ana', 'Jose Garcia']);
});

/** A channel of `posts` posts (a third of them replies, some to replies) and four reactions per post */
function bigChannel(posts: number): { channel: MeshProjectPost[]; roots: string[] } {
  const people: MeshProjectAuthor[] = [ana, jose, anasAgent];
  const channel: MeshProjectPost[] = [];
  const roots: string[] = [];
  for (let i = 0; i < posts; i += 1) {
    const by = people[i % 3] ?? ana;
    if (i % 3 === 2 && roots.length) {
      const to = i % 9 === 8 ? (channel[channel.length - 1]?.op ?? roots[0] ?? '') : (roots[i % roots.length] ?? '');
      channel.push(reply(`p${String(i)}`, by, T + i, to, `reply ${String(i)}`));
    } else {
      const p = post(`p${String(i)}`, by, T + i, `post ${String(i)} @Jose`);
      roots.push(p.op);
      channel.push(p);
    }
  }
  const emoji = ['👍', '✅', '👀', '🎉'];
  for (let i = 0; i < posts * 4; i += 1) {
    const by = i % 2 ? ana : jose;
    channel.push(react(`r${String(i)}`, by, T + posts + i, channel[i % posts]?.op ?? '', emoji[i % 4] ?? '👍', i % 5 !== 0));
  }
  return { channel, roots };
}

/** The best of five reads: fold, unread count and events */
function bestRead(channel: readonly MeshProjectPost[], roots: readonly string[]): number {
  foldChannel(channel, MEMBERS); // warm the JIT, as a running server has
  const runs: number[] = [];
  for (let k = 0; k < 5; k += 1) {
    const start = performance.now();
    const fold = foldChannel(channel, MEMBERS);
    unreadCount(fold, JOSE, { op: roots[100] ?? null, atMs: T + 100 });
    channelEvents({ items: [], memory: [] }, MEMBERS, fold);
    runs.push(performance.now() - start);
  }
  return Math.min(...runs);
}

test('a channel of 5,000 posts and 20,000 reactions folds with no work that grows with its square', () => {
  // The plan's target is under 100 ms, measured on a quiet machine (about 45 ms there, docs/mesh-channel.md).
  // A test gate shares the machine with others, so what fails here is the shape: four times the channel
  // may take about four times as long, never sixteen; and the whole read stays within a loose bound.
  const small = bigChannel(1250);
  const full = bigChannel(5000);
  assert.equal(foldChannel(full.channel, MEMBERS).nodes.length, 5000);
  const quarter = bestRead(small.channel, small.roots);
  const whole = bestRead(full.channel, full.roots);
  console.log(`channel read, 5,000 posts and 20,000 reactions: best ${whole.toFixed(1)} ms; a quarter of it: ${quarter.toFixed(1)} ms`);
  assert.ok(whole < 8 * Math.max(quarter, 2), `${whole.toFixed(1)} ms for 4x the channel against ${quarter.toFixed(1)} ms`);
  assert.ok(whole < 500, `${whole.toFixed(1)} ms`);
});

test('a deep chain of replies to replies resolves without recursion and in linear time', () => {
  const root = post('root', ana, T, 'r');
  const chain: MeshProjectPost[] = [root];
  for (let i = 0; i < 20_000; i += 1) chain.push(reply(`c${String(i)}`, ana, T + 1 + i, chain[chain.length - 1]?.op ?? root.op));
  const start = performance.now();
  const fold = foldChannel(chain.reverse(), MEMBERS);
  assert.equal(fold.threads[0]?.replies.length, 20_000);
  assert.ok(performance.now() - start < 1000);
});

test('who wrote in a thread before each of its 10,000 new replies is found once, not once per reply', () => {
  const root = post('root', ana, T, 'r');
  const fold = foldChannel([root, ...Array.from({ length: 10_000 }, (_, i) => reply(`n${String(i)}`, ana, T + 1 + i, root.op))], MEMBERS);
  const thread = fold.threads[0];
  assert.ok(thread);
  const start = performance.now();
  const mine = repliesToMine(JOSE);
  assert.equal(thread.replies.some((r) => mine(thread, r)), false);
  const took = performance.now() - start;
  console.log(`10,000 replies asked for: ${took.toFixed(1)} ms`);
  // Asking the thread again for each reply took 5 s on a quiet machine
  assert.ok(took < 500, `${took.toFixed(1)} ms`);
});

test('a post longer than Claudio writes is left out, as an oversized reply is', () => {
  const fits = post('fits', ana, T, 'x'.repeat(CHANNEL_TEXT_MAX));
  const long = post('long', ana, T + 1, 'x'.repeat(CHANNEL_TEXT_MAX + 1));
  assert.deepEqual(foldChannel([fits, long], MEMBERS).nodes.map((n) => n.op), [fits.op]);
});

test('an entry whose clock is no time a Date holds is left out, and the rest of the channel reads', () => {
  const root = post('root', ana, T, 'fine');
  const never = 9e15;
  const fold = foldChannel([root, post('p', ana, never, 'x'), reply('r', ana, never, root.op), react('x', ana, never, root.op, '👍'), post('nan', ana, Number.NaN, 'x')], MEMBERS);
  assert.deepEqual(fold.nodes.map((n) => n.op), [root.op]);
  assert.equal(fold.reactionOps.length, 0);
  const item = { id: 'i1', createdMs: T, updatedMs: never, createdBy: ana, fields: { title: 'One', status: 'done' }, claims: [{ device: 'da', chat: null, atMs: never, ttlMs: 1 }], comments: [], conflicts: [] };
  const entry = { id: 'm1', status: 'approved', required: 1, createdMs: T, fields: { kind: 'decision', title: 'D' }, approvals: [{ person: ANA, atMs: never, op: opId('a') }] };
  const members = { ...MEMBERS, members: MEMBERS.members.map((m) => ({ ...m, addedMs: never })) };
  const state = { items: [item], memory: [entry] } as unknown as Pick<MeshProjectState, 'items' | 'memory'>;
  assert.deepEqual(channelEvents(state, members, fold), []);
  assert.equal(isoTime(never), '1970-01-01T00:00:00.000Z', 'and the writer of a time never throws');
  assert.equal(isHlc({ wall: never, counter: 0, node: 'da' }), false);
});

test('a post dated ahead moves the read position no further than this clock, and itself stays read', () => {
  const now = T + 1000;
  const early = post('early', ana, T, 'before');
  const aheadA = post('ahead-a', ana, now + 300_000, 'ahead');
  const aheadB = post('ahead-b', ana, now + 600_000, 'further ahead');
  const fold = foldChannel([early, aheadA, aheadB], MEMBERS);
  const node = fold.byOp.get(aheadB.op);
  assert.ok(node);
  const read = readUpTo(fold, node, null, now);
  assert.equal(read.atMs, now);
  assert.equal(unreadCount(fold, JOSE, read), 0, 'everything up to it was read, the other one ahead included');
  // Someone writes a minute later, on an honest clock: its date is before the posts dated ahead
  const next = post('next', ana, now + 60_000, 'new');
  const later = foldChannel([early, aheadA, aheadB, next], MEMBERS);
  assert.equal(unreadCount(later, JOSE, read), 1, 'the new post is not hidden');
  const nextNode = later.byOp.get(next.op);
  const aNode = later.byOp.get(aheadA.op);
  assert.ok(nextNode && aNode);
  const after = readUpTo(later, nextNode, read, now + 61_000);
  assert.deepEqual([after.op, unreadCount(later, JOSE, after)], [next.op, 0], 'reading it leaves nothing unread');
  assert.equal(unreadCount(later, JOSE, readUpTo(later, aNode, after, now + 62_000)), 0, 'nor does reading an older one again');
  // Once their date passes, a later post covers them and nothing is kept one by one
  const last = post('last', ana, now + 700_000, 'later still');
  const end = foldChannel([early, aheadA, aheadB, next, last], MEMBERS);
  const lastNode = end.byOp.get(last.op);
  assert.ok(lastNode);
  const settled = readUpTo(end, lastNode, after, now + 700_001);
  assert.deepEqual([settled.atMs, settled.ahead?.size, unreadCount(end, JOSE, settled)], [now + 700_000, 0, 0]);
  // The first look caps it too
  assert.equal(newestPosition(fold, now).atMs, now);
});

test('a target shows at most twenty distinct emoji, this person’s own and those of most people first, and counts the rest', () => {
  const root = post('root', ana, T, 'hi');
  const flags = Array.from({ length: 26 }, (_, i) => String.fromCodePoint(0x1f466 + i)).filter((e) => isChannelEmoji(e)).slice(0, 24);
  assert.equal(flags.length, 24);
  const own = flags[23] ?? '';
  const shared = flags[22] ?? '';
  const fold = foldChannel([root, ...flags.map((e, i) => react(`e${String(i)}`, ana, T + 1 + i, root.op, e)), react('own', jose, T + 50, root.op, own), react('bea', { ...ana, person: BEA }, T + 51, root.op, shared)], MEMBERS);
  const shown = new ChannelView(fold, { me: JOSE, members: MEMBERS, position: null, item: () => ({ itemId: null, key: null }) }).reactions(root.op);
  assert.equal(shown.reactions.length, REACTIONS_MAX);
  assert.equal(shown.reactionsOmitted, 4);
  assert.deepEqual(shown.reactions.slice(-2).map((r) => [r.emoji, r.count, r.mine]), [[shared, 2, false], [own, 2, true]], 'in the order they first stood');
});

// The owner's rule: the bell's limit is off unless the person switches it on for the project
test('with no limit every ring rings; switched on, one author rings the limit in ten minutes, then once for the rest, and another author still rings', () => {
  let now = 0;
  const rings = new RingLimit(() => now);
  assert.deepEqual(new Set(Array.from({ length: 1000 }, () => rings.take('ana', null))), new Set(['each']), 'off by default: a thousand rings');
  const max = SUGGESTED_RINGS;
  assert.deepEqual(Array.from({ length: max + 3 }, () => rings.take('ana', max)), [...Array.from({ length: max }, () => 'each'), 'summary', 'none', 'none']);
  assert.equal(rings.take('bea', max), 'each');
  now = RING_WINDOW_MS - 1;
  assert.equal(rings.take('ana', max), 'none');
  now = RING_WINDOW_MS;
  assert.equal(rings.take('ana', max), 'each', 'the window passed');
  assert.equal(rings.take('ana', null), 'each', 'switched off again');
});
