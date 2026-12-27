import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { MeshClaimTarget } from '@claudio/shared';
import { CHANNEL_MARK, channelEnvelope } from '../src/coordination/channel.ts';
import { CLAIM_GRACE_MS, CLAIM_TTL_MS, ClaimTable, SUGGESTED_CLAIMS_PER_PERSON } from '../src/coordination/claims.ts';
import type { WakeChatView, WakeHost } from '../src/coordination/wake.ts';
import { COORDINATION_VERSION, type ClaimMessage } from '../src/coordination/transport.ts';
import { Db } from '../src/db.ts';
import { messageIdOf } from '../src/coordination/daemon-transport.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import type { MeshProjectMember, MeshProjectMembers, MeshProjectMessage, MeshProjectPost, MeshProjectState, MeshServiceEvent } from '../src/mesh/index.ts';
import { MESH_WAKE_FILE, MeshCoordination } from '../src/mesh-coordination.ts';
import { SharedProjectError, type SharedProjectRead, type SharedProjects } from '../src/shared-projects.ts';
import { TRACKER_SYNC_MARK } from '../src/trackers/mesh-sync.ts';
import { tempConfig } from './helpers.ts';

// Phase 4's coordination over the daemon's transport, as the security review of shared projects
// left it (docs/mesh-shared-projects.md#security-review): a member's message reaches only chats of
// the shared project it came through, a viewer's or a removed member's claims count for nothing, and
// one member's flood of claims stops at a bound. And what the board and the screens read of a shared
// project: its live claims and presence, its channel, and the messages sent without a chat.

const P = 'a'.repeat(64);
const JOSE = '1'.repeat(64);
const ANA = '2'.repeat(64);
const BEA = '3'.repeat(64);

function member(person: string, name: string, role: MeshProjectMember['role'], device: string): MeshProjectMember {
  return { person, name, role, addedMs: 0, removedMs: role === null ? 1 : null, devices: [{ device, name: `${name}-PC`, seq: 0 }] };
}

function members(anaRole: MeshProjectMember['role'] = 'member'): MeshProjectMembers {
  return {
    project: P,
    owner: JOSE,
    head: `head-${String(anaRole)}`,
    members: [member(JOSE, 'Jose', 'owner', 'dj'), member(ANA, 'Ana', anaRole, 'da'), member(BEA, 'Bea', 'viewer', 'db')],
    entries: [],
    offChain: 0,
  };
}

function state(messages: MeshProjectMessage[], channel: MeshProjectPost[] = []): MeshProjectState {
  return {
    project: P,
    name: 'Board',
    owner: JOSE,
    role: 'owner',
    members: 'head',
    heads: {},
    hash: 'h',
    items: [],
    channel,
    messages,
    milestones: [],
    intake: {},
    policy: { create: 'members', creators: [], agents: true, arrival: 'nobody', arrivalPeople: [] },
    memory: [],
    approval: { approvers: 'members', people: [], required: 1 },
    counts: { ops: 0, effective: 0, excluded: 0, waiting: 0, pending: 0 },
  };
}

/**
 * Jose's core: chat `c-in` works in the local project shared as P, `c-other` in a project that is
 * not shared, `c-none` in none. Ana and Bea are members of P on other devices.
 */
function rig(dataDir: string = mkdtempSync(join(tmpdir(), 'claudio-coordination-'))) {
  const listeners = new Set<(event: MeshServiceEvent) => void>();
  const readers = new Set<(read: SharedProjectRead) => void>();
  let last: { state: MeshProjectState; members: MeshProjectMembers } | null = null;
  const projects: Record<string, string | null> = { 'c-in': 'local-1', 'c-other': 'local-2', 'c-none': null };
  const delivered: string[] = [];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const events: ClaudioEventInput[] = [];
  const appended: Array<{ projectId: string; ops: unknown[] }> = [];
  const live = new Set<string>();
  const ownWakes: Array<[string, string, string]> = [];
  let written = 0;
  /** A new op id for every op the rig's daemon writes: e…e1, e…e2 */
  const nextOp = (fill: string) => (written += 1).toString(16).padStart(64, fill);
  const view: WakeChatView = { state: 'idle', permissionMode: 'manual', role: 'interactive', anyCommand: false, admission: { room: true }, quota: { account: null, utilization: null, out: false } };
  const wakeHost: WakeHost = {
    view: (chatId) => (chatId in projects ? view : null),
    deliver: (chatId) => void delivered.push(chatId),
  };
  const shared = {
    onRead: (listener: (read: SharedProjectRead) => void) => {
      readers.add(listener);
      return () => void readers.delete(listener);
    },
    lastRead: (meshProject: string) => (meshProject === P ? last : null),
    meshProjectOf: (projectId: string) => (projectId === 'local-1' ? P : null),
    localProjectOf: (meshProject: string) => (meshProject === P ? 'local-1' : null),
    isMember: (meshProject: string, person: string) => meshProject === P && (last?.members.members.some((m) => m.person === person && m.role !== null) ?? false),
    sharedItemOf: () => null,
    localItemOfShared: () => null,
    policy: () => ({ refusal: null, members: new Set<string>() }),
    linked: () => [{ projectId: 'local-1', meshProject: P }],
    person: () => JOSE,
    appendOps: (projectId: string, ops: unknown[]) => {
      appended.push({ projectId, ops });
      return Promise.resolve(ops.map((o) => ({ type: (o as { type: string }).type, op: nextOp('e') })));
    },
    refresh: () => Promise.resolve(),
    projectRead: (projectId: string) => {
      if (projectId !== 'local-1') return Promise.reject(new SharedProjectError('this project is not shared', 404, 'not-shared'));
      return last ? Promise.resolve(last) : Promise.reject(new SharedProjectError('the shared project could not be read', 503, 'unread'));
    },
  } as unknown as SharedProjects;
  const db = new Db(tempConfig());
  const coordination = new MeshCoordination({
    dataDir,
    db,
    mesh: {
      onEvent: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      projectService: () => ({
        project: (async (method: string, params: Record<string, unknown>) => {
          calls.push({ method, params });
          return method === 'project.append' ? { ops: [{ type: 'message', op: nextOp('f') }], hash: 'h' } : { devices: [], live: [{ device: 'da', person: ANA, name: 'Ana-PC' }] };
        }) as never,
      }),
      devices: () => Promise.resolve({ person: JOSE, personName: 'Jose', devices: [] }),
      status: { availability: 'running', identity: { state: 'enrolled', person: JOSE, personName: 'Jose', deviceId: 'dj', deviceName: 'J' } },
    },
    shared,
    items: { find: () => null, findByKey: () => null, linksOfChat: () => [], linksOfTask: () => [] },
    chats: {
      exists: (chatId) => chatId in projects,
      projectOf: (chatId) => projects[chatId] ?? null,
      live: (chatId) => live.has(chatId),
      ids: () => Object.keys(projects),
      notice: () => undefined,
      agentOf: (chatId) => (chatId === 'c-in' ? 'backend' : null),
      summaryOf: (chatId) => (chatId in projects ? { title: `Title of ${chatId}`, updatedAt: new Date().toISOString() } : null),
      wakeHost,
    },
    observe: () => () => undefined,
    emit: (event) => void events.push(event),
    ownChatsWoke: (projectId, from, to) => void ownWakes.push([projectId, from, to]),
  });
  coordination.start();
  const read = (messages: MeshProjectMessage[] = [], anaRole: MeshProjectMember['role'] = 'member', channel: MeshProjectPost[] = [], patch: Partial<MeshProjectState> = {}) => {
    last = { state: { ...state(messages, channel), ...patch }, members: members(anaRole) };
    for (const reader of readers) reader({ projectId: 'local-1', meshProject: P, state: last.state, members: last.members });
  };
  const signal = (person: string, device: string, payload: unknown) => {
    const event: MeshServiceEvent = { event: 'project.signal', params: { project: P, person, personName: '', device, deviceName: '', payload: JSON.stringify(payload) } };
    for (const listener of listeners) listener(event);
  };
  const peer = (person: string, device: string, up: boolean) => {
    const event: MeshServiceEvent = { event: 'project.peer', params: { device, person, name: '', up } };
    for (const listener of listeners) listener(event);
  };
  const close = async () => {
    await coordination.stop();
    db.close();
  };
  return { coordination, delivered, calls, events, appended, live, ownWakes, read, signal, peer, close };
}

/** Longer than the coordination's wait for changes to the live claims to settle */
const settled = () => new Promise((done) => setTimeout(done, 400));

function message(op: string, toChat: string): MeshProjectMessage {
  return { op: op.repeat(64), by: { person: ANA, device: 'da', chat: 'c-ana' }, atMs: Date.now(), text: 'run the migration', to: JOSE, toChat };
}

function claim(holder: { person: string; device: string; chat: string }, name: string): ClaimMessage {
  const hlc = { wall: Date.now(), counter: 0, node: holder.device };
  return { v: COORDINATION_VERSION, type: 'claim', op: 'claim', target: { project: P, kind: 'branch', name }, holder, ttlMs: CLAIM_TTL_MS, since: hlc, hlc };
}

test("a member's message reaches only a chat of the shared project it came through", async () => {
  const r = rig();
  try {
    r.read();
    await r.coordination.setWakePolicy('local-1', { mode: 'members' });
    r.read([message('1', 'c-other'), message('2', 'c-none'), message('3', 'c-in')]);
    assert.deepEqual(r.delivered, ['c-in'], 'the project wake policy wakes its own chats, never one of another project or of none');
    assert.equal((await r.coordination.inbox('c-in')).length, 1);
  } finally {
    await r.close();
  }
});

test("a viewer's claim is not heard, and a removed member's claims go at the next read", async () => {
  const r = rig();
  try {
    r.read();
    r.signal(BEA, 'db', claim({ person: BEA, device: 'db', chat: 'c-bea' }, 'feat/viewer'));
    r.signal(ANA, 'da', claim({ person: ANA, device: 'da', chat: 'c-ana' }, 'feat/ana'));
    const held = (await r.coordination.claims('c-in')).claims.map((c) => c.holder.person);
    assert.deepEqual(held, [ANA], 'only a writer holds a claim');
    r.read([], null);
    assert.deepEqual((await r.coordination.claims('c-in')).claims, [], 'the owner removed Ana: her claim is gone at once');
    r.signal(ANA, 'da', claim({ person: ANA, device: 'da', chat: 'c-ana' }, 'feat/again'));
    assert.deepEqual((await r.coordination.claims('c-in')).claims, [], 'and she claims nothing more');
  } finally {
    await r.close();
  }
});

test('with no cap, the default, a member holds as many live claims as they take', () => {
  const table = new ClaimTable(() => 0);
  const ana = { person: ANA, device: 'da', chat: 'c-ana' };
  const n = SUGGESTED_CLAIMS_PER_PERSON * 4;
  assert.equal(Array.from({ length: n }, (_, i) => table.apply(claim(ana, `flood/${String(i)}`)).kind).filter((k) => k === 'taken').length, n);
});

test("with the cap switched on, one member's flood of claims stops there, and the others still claim", () => {
  const cap = SUGGESTED_CLAIMS_PER_PERSON;
  const table = new ClaimTable(() => 0, CLAIM_GRACE_MS, (project) => (project === P ? cap : null));
  const ana = { person: ANA, device: 'da', chat: 'c-ana' };
  const taken = Array.from({ length: cap * 4 }, (_, i) => table.apply(claim(ana, `flood/${String(i)}`)).kind).filter((k) => k === 'taken').length;
  assert.equal(taken, cap);
  assert.equal(table.list().length, cap);
  const target: MeshClaimTarget = { project: P, kind: 'branch', name: 'feat/jose' };
  assert.equal(table.apply({ ...claim({ person: JOSE, device: 'dj', chat: 'c-in' }, 'feat/jose'), target }).kind, 'taken');
  // A renewal of what Ana holds still goes through
  assert.equal(table.apply({ ...claim(ana, 'flood/0'), op: 'renew' }).kind, 'taken');
});

test("the board sees every live claim of the shared project, mine for any of this person's, and who is online", async () => {
  const r = rig();
  try {
    r.read();
    r.signal(ANA, 'da', claim({ person: ANA, device: 'da', chat: 'c-ana' }, 'feat/ana'));
    await r.coordination.claim('c-in', { branch: 'feat/jose' });
    const live = await r.coordination.live('local-1');
    assert.equal(live.meshProject, P);
    assert.deepEqual(
      live.claims.map((c) => [c.target.kind === 'branch' ? c.target.name : '', c.holder.person, c.holder.personName, c.mine]).sort(),
      [
        ['feat/ana', ANA, 'Ana', false],
        ['feat/jose', JOSE, 'Jose', true],
      ],
    );
    assert.deepEqual(
      live.members.map((m) => [m.name, m.role, m.self, m.devices.map((d) => d.online)]),
      [
        ['Jose', 'owner', true, [true]],
        ['Ana', 'member', false, [true]],
        ['Bea', 'viewer', false, [false]],
      ],
    );
    await assert.rejects(r.coordination.live('local-2'), { statusCode: 404, reason: 'not-shared' });
  } finally {
    await r.close();
  }
});

test('a change to the live claims is told once per project as `live`; a renewal is not, a member coming or going is', async () => {
  const r = rig();
  try {
    r.read();
    await settled();
    const live = () => r.events.filter((e) => e.type === 'mesh.project' && e.change === 'live');
    const ana = { person: ANA, device: 'da', chat: 'c-ana' };
    r.signal(ANA, 'da', claim(ana, 'feat/one'));
    r.signal(ANA, 'da', claim(ana, 'feat/two'));
    await settled();
    assert.equal(live().length, 1, 'two claims in a row are one event');
    assert.deepEqual(live()[0], { type: 'mesh.project', title: 'Who works on Board now changed', projectId: 'local-1', meshProject: P, change: 'live' });
    r.signal(ANA, 'da', { ...claim(ana, 'feat/one'), op: 'renew' });
    await settled();
    assert.equal(live().length, 1, 'a renewal changes nothing the board shows');
    r.signal(ANA, 'da', { ...claim(ana, 'feat/one'), op: 'release' });
    await settled();
    assert.equal(live().length, 2, 'a release is told');
    r.peer(BEA, 'db', true);
    await settled();
    assert.equal(live().length, 3, "a member's device coming online is told");
  } finally {
    await r.close();
  }
});

const CT = Date.parse('2026-12-19T10:00:00Z');
function cpost(op: string, atMs: number, text: string, by: { person: string; device: string; chat: string | null } = { person: ANA, device: 'da', chat: null }): MeshProjectPost {
  return { op: op.repeat(64), by, atMs, text };
}
const JOSE_BY = { person: JOSE, device: 'dj', chat: null };

test('the channel lists its threads and events newest first, filters and pages, and leaves envelopes and tracker records out', async () => {
  const r = rig();
  try {
    const doneItem = { id: 'd'.repeat(64), rank: 'a', fields: { title: 'Translate', status: 'done' }, createdBy: JOSE_BY, createdMs: CT, updatedMs: CT + 5, conflicts: [], comments: [], claims: [] };
    r.read(
      [],
      'member',
      [
        cpost('1', CT, 'hello'),
        cpost('2', CT + 1, `${TRACKER_SYNC_MARK}\n{}`),
        cpost('3', CT + 2, 'second', { person: ANA, device: 'da', chat: 'c-ana' }),
        cpost('4', CT + 3, channelEnvelope({ kind: 'reply', to: '1'.repeat(64), text: 'a reply' }), JOSE_BY),
        cpost('5', CT + 4, channelEnvelope({ kind: 'react', to: '1'.repeat(64), emoji: '👍', on: true }), JOSE_BY),
        cpost('6', CT + 6, `${CHANNEL_MARK}\n{"kind":"reply","to":"${'1'.repeat(64)}","text":"x","by":"${JOSE}"}`),
      ],
      { items: [doneItem] },
    );
    const first = await r.coordination.channel('local-1');
    assert.deepEqual(
      first.entries.map((e) => (e.type === 'post' ? [e.type, e.text, e.by.personName, e.by.deviceName, e.by.chat] : [e.type, e.kind])),
      [
        ['event', 'done'],
        ['post', 'second', 'Ana', 'Ana-PC', 'c-ana'],
        ['post', 'hello', 'Ana', 'Ana-PC', null],
      ],
    );
    const hello = first.entries[2];
    assert.ok(hello?.type === 'post');
    assert.deepEqual(hello.replies, { count: 1, lastAt: new Date(CT + 3).toISOString(), people: [{ person: JOSE, name: 'Jose' }], unread: 0 });
    assert.deepEqual(hello.reactions, [{ emoji: '👍', count: 1, people: [{ person: JOSE, name: 'Jose' }], mine: true }]);
    assert.equal(hello.at, new Date(CT).toISOString());
    // The first look marks nothing as new
    assert.deepEqual([first.unread, first.lastSeen, first.nextCursor], [0, '4'.repeat(64), null]);
    assert.deepEqual((await r.coordination.channel('local-1', { filter: 'people' })).entries.map((e) => (e.type === 'post' ? e.text : e.kind)), ['done', 'hello']);
    assert.deepEqual((await r.coordination.channel('local-1', { filter: 'agents' })).entries.map((e) => (e.type === 'post' ? e.text : e.kind)), ['second']);
    const one = await r.coordination.channel('local-1', { limit: '2' });
    assert.equal(one.entries.length, 2);
    assert.ok(one.nextCursor);
    const next = await r.coordination.channel('local-1', { limit: '2', cursor: one.nextCursor });
    assert.deepEqual(next.entries.map((e) => e.type === 'post' && e.text), ['hello']);
    assert.equal(next.nextCursor, null);
    for (const bad of [{ limit: '0' }, { limit: '201' }, { cursor: 'nope' }, { filter: 'mine' }]) {
      await assert.rejects(r.coordination.channel('local-1', bad), { statusCode: 400 }, JSON.stringify(bad));
    }
    await assert.rejects(r.coordination.channel('local-2'), { statusCode: 404 });
    // A thread: the root and its replies, whichever of them is named
    const thread = await r.coordination.thread('local-1', '4'.repeat(64));
    assert.deepEqual([thread.root.op, thread.replies.map((x) => [x.text, x.root])], ['1'.repeat(64), [['a reply', '1'.repeat(64)]]]);
    await assert.rejects(r.coordination.thread('local-1', '5'.repeat(64)), { statusCode: 404, reason: 'channel.no-such-post' });
    await assert.rejects(r.coordination.thread('local-1', 'nope'), { statusCode: 400 });
  } finally {
    await r.close();
  }
});

test("unread counts others' posts and replies after the read position, which only moves forward", async () => {
  const r = rig();
  try {
    r.read([], 'member', [cpost('1', CT, 'one')]);
    assert.equal((await r.coordination.channel('local-1')).unread, 0);
    r.read([], 'member', [
      cpost('1', CT, 'one'),
      cpost('2', CT + 1, 'two'),
      cpost('3', CT + 2, 'mine', JOSE_BY),
      cpost('4', CT + 3, channelEnvelope({ kind: 'reply', to: '1'.repeat(64), text: 'r' }), { person: JOSE, device: 'dj', chat: 'c-in' }),
      cpost('5', CT + 4, channelEnvelope({ kind: 'react', to: '1'.repeat(64), emoji: '👀', on: true })),
    ]);
    const page = await r.coordination.channel('local-1');
    assert.equal(page.unread, 2, "Ana's post and Jose's own agent's reply; his own post and Ana's reaction never");
    assert.deepEqual(page.entries.map((e) => e.type === 'post' && [e.text, e.unread]), [['mine', false], ['two', true], ['one', false]]);
    assert.deepEqual(await r.coordination.seen('local-1', { op: '2'.repeat(64) }), { lastSeen: '2'.repeat(64), unread: 1 });
    assert.deepEqual(await r.coordination.seen('local-1', { op: '1'.repeat(64) }), { lastSeen: '2'.repeat(64), unread: 1 }, 'never back');
    assert.deepEqual(await r.coordination.seen('local-1', { op: '4'.repeat(64) }), { lastSeen: '4'.repeat(64), unread: 0 });
    await assert.rejects(r.coordination.seen('local-1', { op: '5'.repeat(64) }), { statusCode: 404, reason: 'channel.no-such-post' });
    await assert.rejects(r.coordination.seen('local-1', { op: '4'.repeat(64), other: 1 }), { statusCode: 400 });
  } finally {
    await r.close();
  }
});

test('the person writes posts, replies to the root of what they name, and reactions only when they change', async () => {
  const r = rig();
  try {
    const root = '1'.repeat(64);
    r.read([], 'member', [cpost('1', CT, 'one'), cpost('2', CT + 1, channelEnvelope({ kind: 'reply', to: root, text: 'r' }))]);
    const posted = await r.coordination.postAsPerson('local-1', { text: 'hello all' });
    assert.equal(posted.replyTo, null);
    const replied = await r.coordination.postAsPerson('local-1', { text: 'yes', replyTo: '2'.repeat(64) });
    assert.equal(replied.replyTo, root, "a reply's thread is its root's");
    assert.deepEqual(r.appended.map((a) => a.ops), [[{ type: 'post', text: 'hello all' }], [{ type: 'post', text: channelEnvelope({ kind: 'reply', to: root, text: 'yes' }) }]]);
    await assert.rejects(r.coordination.postAsPerson('local-1', { text: 'claudio:channel/v1\n{}' }), { statusCode: 400, reason: 'channel.reserved-text' });
    await assert.rejects(r.coordination.postAsPerson('local-1', { text: 'x', replyTo: '9'.repeat(64) }), { statusCode: 404, reason: 'channel.no-such-post' });
    await assert.rejects(r.coordination.postAsPerson('local-1', { text: 'x', to: ANA }), { statusCode: 400 });
    await assert.rejects(r.coordination.postAsPerson('local-1', { text: '€'.repeat(22_000), replyTo: root }), { statusCode: 400 }, 'the envelope would pass 64 KiB');
    const reacted = await r.coordination.react('local-1', root, { emoji: '👍', on: true });
    assert.ok(reacted.op);
    assert.deepEqual(reacted.reactions, [{ emoji: '👍', count: 1, people: [{ person: JOSE, name: 'Jose' }], mine: true }]);
    assert.deepEqual(r.appended[2]?.ops, [{ type: 'post', text: channelEnvelope({ kind: 'react', to: root, emoji: '👍', on: true }) }]);
    // Once the read holds it, asking again writes nothing
    r.read([], 'member', [cpost('1', CT, 'one'), cpost('7', CT + 2, channelEnvelope({ kind: 'react', to: root, emoji: '👍', on: true }), JOSE_BY)]);
    assert.deepEqual(await r.coordination.react('local-1', root, { emoji: '👍', on: true }), { op: null, reactions: reacted.reactions });
    assert.equal(r.appended.length, 3);
    const cleared = await r.coordination.react('local-1', root, { emoji: '👍', on: false });
    assert.deepEqual(cleared.reactions, []);
    await assert.rejects(r.coordination.react('local-1', root, { emoji: 'yes', on: true }), { statusCode: 400, reason: 'channel.bad-emoji' });
    await assert.rejects(r.coordination.react('local-1', root, { emoji: '👍', on: 'yes' }), { statusCode: 400 });
    await assert.rejects(r.coordination.react('local-1', '9'.repeat(64), { emoji: '👍', on: true }), { statusCode: 404, reason: 'channel.no-such-post' });
    await assert.rejects(r.coordination.postAsPerson('local-2', { text: 'x' }), { statusCode: 404, reason: 'not-shared' });
  } finally {
    await r.close();
  }
});

test('every channel write is a plain post op the 0.23 daemon already takes, so a member on an older Claudio is never blocked', async () => {
  const r = rig();
  try {
    const root = '1'.repeat(64);
    r.read([], 'member', [cpost('1', CT, 'one')]);
    await r.coordination.postAsPerson('local-1', { text: 'hello all' });
    await r.coordination.postAsPerson('local-1', { text: 'a reply', replyTo: root });
    await r.coordination.react('local-1', root, { emoji: '👍', on: true });
    await r.coordination.post('c-in', { text: 'an agent post' });
    await r.coordination.post('c-in', { text: 'an agent reply', replyTo: root });
    // The person's writes go through the coordination's own append, an agent's through the project call
    const written = [...r.appended.map((a) => a.ops), ...r.calls.filter((c) => c.method === 'project.append').map((c) => c.params.ops as unknown[])];
    assert.equal(written.length, 5);
    for (const group of written) {
      const ops = group as Array<Record<string, unknown>>;
      // One op, of the one kind with a single text field, and under the daemon's 64 KiB limit for it
      assert.equal(ops.length, 1);
      assert.deepEqual(Object.keys(ops[0] ?? {}).sort(), ['text', 'type']);
      assert.equal(ops[0]?.type, 'post');
      const text = ops[0]?.text;
      assert.equal(typeof text, 'string');
      assert.ok(Buffer.byteLength(String(text)) <= 64 * 1024);
    }
    // The daemon's own `post` op has no field but the text, and nothing of the channel added a kind
    const daemon = readFileSync(fileURLToPath(new URL('../../../crates/claudio-mesh/src/project/op.rs', import.meta.url)), 'utf8');
    assert.match(daemon, /Post \{\s*text: String,\s*\}/);
    assert.equal(/\bChannel|\bReact|\bReply/.test(daemon.slice(0, daemon.indexOf('#[cfg(test)]'))), false, 'no op kind for the channel');
  } finally {
    await r.close();
  }
});

test("a chat posts and replies as itself, never text with Claudio's mark, and at most `postsPerHour` times an hour once the person sets it", async () => {
  const r = rig();
  try {
    const root = '1'.repeat(64);
    r.read([], 'member', [cpost('1', CT, 'one')]);
    const replied = await r.coordination.post('c-in', { text: 'on it', replyTo: root });
    assert.equal(replied.replyTo, root);
    const append = r.calls.filter((c) => c.method === 'project.append');
    assert.deepEqual(append[0]?.params, { project: P, ops: [{ type: 'post', text: channelEnvelope({ kind: 'reply', to: root, text: 'on it' }) }], chat: 'c-in' });
    await assert.rejects(r.coordination.post('c-in', { text: 'claudio:tracker-sync/v1\n{}' }), { statusCode: 400, reason: 'channel.reserved-text' });
    await assert.rejects(r.coordination.post('c-in', { text: 'x', replyTo: '9'.repeat(64) }), { statusCode: 404, reason: 'channel.no-such-post' });
    // Posts the log already holds count, this device's and this chat's only
    const now = Date.now();
    const earlier = Array.from({ length: 20 }, (_, i): MeshProjectPost => ({ op: (0x100 + i).toString(16).padStart(64, 'a'), by: { person: JOSE, device: 'dj', chat: 'c-in' }, atMs: now - 1000 - i, text: `p${String(i)}` }));
    r.read([], 'member', [cpost('1', CT, 'one'), ...earlier, cpost('2', now - 10, 'other chat', { person: JOSE, device: 'dj', chat: 'c-other' }), cpost('3', now - 2 * 60 * 60_000, 'old', { person: JOSE, device: 'dj', chat: 'c-in' })]);
    await r.coordination.setWakePolicy('local-1', { postsPerHour: 30 });
    for (let i = 0; i < 9; i += 1) await r.coordination.post('c-in', { text: `post ${String(i)}` });
    await assert.rejects(r.coordination.post('c-in', { text: 'one too many' }), { statusCode: 429, reason: 'channel.too-many' });
    // The view the agent reads: the newest threads, each with its last replies
    const view = await r.coordination.chatChannel('c-in', { limit: '2' });
    assert.equal(view.projectId, 'local-1');
    assert.equal(view.threads.length, 2);
    assert.equal(view.more, true);
    await assert.rejects(r.coordination.chatChannel('c-other'), { statusCode: 409, reason: 'not-shared' });
    await assert.rejects(r.coordination.chatChannel('c-in', { limit: '51' }), { statusCode: 400 });
  } finally {
    await r.close();
  }
});

test('a post or a reply that arrives after the first read is told as mesh.channel, ringing for a reply in my thread or a mention', async () => {
  const r = rig();
  try {
    const mine = cpost('1', CT, 'who takes SCR-2?', JOSE_BY);
    r.read([], 'member', [mine, cpost('2', CT + 1, 'already here @Jose')]);
    assert.equal(r.events.filter((e) => e.type === 'mesh.channel').length, 0, 'what the log held when Claudio started rings nothing');
    r.read([], 'member', [
      mine,
      cpost('2', CT + 1, 'already here @Jose'),
      cpost('3', CT + 2, channelEnvelope({ kind: 'reply', to: mine.op, text: 'I do' })),
      cpost('4', CT + 3, `@jose look at ${'x'.repeat(400)}`, { person: ANA, device: 'da', chat: 'c-ana' }),
      cpost('5', CT + 4, 'my own @Jose', JOSE_BY),
      cpost('6', CT + 5, channelEnvelope({ kind: 'react', to: mine.op, emoji: '👍', on: true })),
      cpost('7', CT + 6, channelEnvelope({ kind: 'react', to: mine.op, emoji: '🎉', on: true })),
    ]);
    const told = r.events.flatMap((e) => (e.type === 'mesh.channel' ? [e] : []));
    assert.deepEqual(
      told.map((e) => [e.kind, e.op[0], e.root[0], e.from.name, e.from.chat, e.repliesToMyThread, e.mentionsMe, e.excerpt.length]),
      [
        ['reply', '3', '1', 'Ana', null, true, false, 4],
        ['post', '4', '4', 'Ana', 'c-ana', false, true, 280],
        ['post', '5', '5', 'Jose', null, false, false, 12],
        ['reaction', '7', '1', 'Ana', null, false, false, 0],
      ],
    );
    r.read([], 'member', [mine, cpost('3', CT + 2, channelEnvelope({ kind: 'reply', to: mine.op, text: 'I do' }))]);
    assert.equal(r.events.filter((e) => e.type === 'mesh.channel').length, 4, 'each is told once');
  } finally {
    await r.close();
  }
});

test("the messages sent without a chat are this person's only, both ways, with the sending agent's name as data", async () => {
  const r = rig();
  try {
    const T = Date.parse('2026-12-19T10:00:00Z');
    const msg = (op: string, atMs: number, by: string, to: string, toChat: string | null, agent: string | null | undefined): MeshProjectMessage => ({
      op: op.repeat(64),
      by: { person: by, device: by === ANA ? 'da' : 'dj', chat: by === ANA ? 'c-ana' : 'c-in' },
      atMs,
      text: `from ${op}`,
      to,
      toChat,
      ...(agent === undefined ? {} : { agent }),
    });
    r.read([
      msg('1', T, ANA, JOSE, null, 'reviewer'),
      msg('2', T + 1, JOSE, ANA, null, null),
      msg('3', T + 2, ANA, BEA, null, 'reviewer'),
      msg('4', T + 3, ANA, JOSE, 'c-in', 'reviewer'),
      msg('5', T + 4, ANA, JOSE, null, 'evil\nname'),
      msg('6', T + 5, ANA, JOSE, null, undefined),
    ]);
    const page = await r.coordination.messages('local-1');
    assert.deepEqual(
      page.messages.map((m) => [m.text, m.direction, m.agent, m.to.name]),
      [
        ['from 6', 'in', null, 'Jose'],
        ['from 5', 'in', null, 'Jose'],
        ['from 2', 'out', null, 'Ana'],
        ['from 1', 'in', 'reviewer', 'Jose'],
      ],
      "Ana's message to Bea is theirs, and one to a chat is the inbox's",
    );
    assert.equal(page.messages[3]?.id, messageIdOf('1'.repeat(64)));
    assert.deepEqual(page.messages[3]?.by, { person: ANA, personName: 'Ana', device: 'da', deviceName: 'Ana-PC', chat: 'c-ana' });
    await assert.rejects(r.coordination.messages('local-1', { cursor: 'x' }), { statusCode: 400 });
  } finally {
    await r.close();
  }
});

test("a chat's message names its agent from Claudio's record of the chat, as data of the op", async () => {
  const r = rig();
  try {
    r.read();
    await r.coordination.send('c-in', { to: ANA, text: 'for you, Ana' });
    await r.coordination.send('c-in', { to: ANA, toChat: 'c-ana', text: 'for your chat' });
    const ops = r.calls.filter((c) => c.method === 'project.append').map((c) => (c.params.ops as Array<Record<string, unknown>>)[0]);
    assert.deepEqual(ops, [
      { type: 'message', to: ANA, text: 'for you, Ana', agent: 'backend' },
      { type: 'message', to: ANA, toChat: 'c-ana', text: 'for your chat', agent: 'backend' },
    ]);
  } finally {
    await r.close();
  }
});

test('the chats with messages waiting say how many and who sent them, and the arrival is told as mesh.inbox', async () => {
  const r = rig();
  try {
    r.read([message('1', 'c-in'), message('2', 'c-in')]);
    await settled();
    assert.deepEqual(r.coordination.inboxWaiting(), { chats: [{ chatId: 'c-in', count: 2, from: [{ person: ANA, name: 'Ana' }] }] });
    assert.ok(r.events.some((e) => e.type === 'mesh.inbox' && e.chatId === 'c-in'));
  } finally {
    await r.close();
  }
});

test("a chat's sent messages read as delivered while the recipient is reachable, and as sent naming their devices while not", async () => {
  const r = rig();
  try {
    const T = Date.parse('2026-12-19T10:00:00Z');
    // A message to Bea herself (no chat): only the log holds it, under its op
    r.read([{ op: '9'.repeat(64), by: { person: JOSE, device: 'dj', chat: 'c-in' }, atMs: T, text: 'for Bea', to: BEA, toChat: null }]);
    const sent = await r.coordination.send('c-in', { to: ANA, toChat: 'c-ana', text: 'for your chat' });
    const outbox = await r.coordination.outbox('c-in');
    assert.deepEqual(
      outbox.map((m) => [m.id, m.to.name, m.toChat, m.state, m.offline]),
      [
        [sent.id, 'Ana', 'c-ana', 'delivered', []],
        ['9'.repeat(64), 'Bea', null, 'sent', [{ device: 'db', name: 'Bea-PC' }]],
      ],
    );
    assert.deepEqual(await r.coordination.outbox('c-other').catch((e: SharedProjectError) => e.statusCode), 409, 'a chat of a project that is not shared');
  } finally {
    await r.close();
  }
});

/** A message to a person, with no chat, as the projection holds it */
function toPerson(op: string, by: string, to: string, atMs: number, text = `from ${op}`, chat: string | null = by === ANA ? 'c-ana' : null): MeshProjectMessage {
  return { op: op.repeat(64), by: { person: by, device: by === ANA ? 'da' : by === BEA ? 'db' : 'dj', chat }, atMs, text, to, toChat: null };
}

/** A device's list of open chats, as its core sends it */
const chatsSignal = (chats: Array<{ chat: string; title: string; live: boolean }>, project = P) => ({ v: COORDINATION_VERSION, type: 'chats', project, chats, ttlMs: 180_000 });

test('a message to the person without a chat waits in For you until they write back to its sender', async () => {
  const r = rig();
  try {
    const T = Date.now() - 60_000;
    r.read([toPerson('1', ANA, JOSE, T, 'Can you review the migration?'), toPerson('2', ANA, BEA, T), toPerson('3', BEA, JOSE, T + 1)]);
    const waiting = r.coordination.forYouMessages();
    assert.deepEqual(
      waiting.map((w) => [w.projectId, w.message.text, w.message.direction, w.message.by.personName]),
      [
        ['local-1', 'Can you review the migration?', 'in', 'Ana'],
        ['local-1', 'from 3', 'in', 'Bea'],
      ],
      "Ana's message to Bea is theirs",
    );
    assert.equal(waiting[0]?.message.id, messageIdOf('1'.repeat(64)));
    // Jose writes back to Ana, from any of his chats or as the person: hers is answered, Bea's still waits
    r.read([toPerson('1', ANA, JOSE, T), toPerson('3', BEA, JOSE, T + 1), { ...toPerson('4', JOSE, ANA, T + 2), toChat: 'c-ana' }]);
    assert.deepEqual(r.coordination.forYouMessages().map((w) => w.message.by.person), [BEA]);
    // An answer from before the message answers nothing, and one older than 90 days has gone
    r.read([toPerson('5', JOSE, BEA, T - 10), toPerson('3', BEA, JOSE, T + 1), toPerson('6', ANA, JOSE, Date.now() - 91 * 24 * 60 * 60_000)]);
    assert.deepEqual(r.coordination.forYouMessages().map((w) => w.message.op), ['3'.repeat(64)]);
  } finally {
    await r.close();
  }
});

test('a message to the person that arrives after the first read is told as mesh.message, and a restart rings nothing again', async () => {
  const r = rig();
  try {
    const T = Date.now();
    r.read([toPerson('1', ANA, JOSE, T - 1000)]);
    assert.equal(r.events.filter((e) => e.type === 'mesh.message').length, 0, 'what the log already held when Claudio started is For you only');
    r.read([toPerson('1', ANA, JOSE, T - 1000), toPerson('2', ANA, JOSE, T, 'x'.repeat(400)), toPerson('3', JOSE, ANA, T + 1), toPerson('4', ANA, BEA, T + 2), { ...toPerson('5', ANA, JOSE, T + 3), toChat: 'c-in' }]);
    const told = r.events.flatMap((e) => (e.type === 'mesh.message' ? [e] : []));
    assert.deepEqual(
      told.map((e) => [e.direction, e.messageId, e.from.name, e.excerpt.length, e.projectId]),
      [
        ['in', messageIdOf('2'.repeat(64)), 'Ana', 280, 'local-1'],
        ['out', messageIdOf('3'.repeat(64)), 'Jose', 6, 'local-1'],
      ],
      "Ana's message to Bea is not this person's, and one to a chat is the inbox's",
    );
    r.read([toPerson('2', ANA, JOSE, T)]);
    assert.equal(r.events.filter((e) => e.type === 'mesh.message').length, 2, 'a message is told once');
  } finally {
    await r.close();
  }
});

test("the person's reply goes back to the sender as a message to their person, never to a chat, and only to a member", async () => {
  const r = rig();
  try {
    r.read();
    const sent = await r.coordination.sendAsPerson('local-1', { to: ANA, text: 'Yes, after lunch' });
    assert.deepEqual(r.appended, [{ projectId: 'local-1', ops: [{ type: 'message', to: ANA, text: 'Yes, after lunch' }] }]);
    assert.equal(sent.direction, 'out');
    assert.equal(sent.by.chat, null);
    assert.equal(sent.to.name, 'Ana');
    await assert.rejects(r.coordination.sendAsPerson('local-1', { to: JOSE, text: 'me' }), { statusCode: 400 });
    await assert.rejects(r.coordination.sendAsPerson('local-1', { to: '9'.repeat(64), text: 'who' }), { statusCode: 409, reason: 'not-a-member' });
    await assert.rejects(r.coordination.sendAsPerson('local-1', { to: ANA, text: 'x', toChat: 'c-ana' }), { statusCode: 400 });
    await assert.rejects(r.coordination.sendAsPerson('local-2', { to: ANA, text: 'x' }), { statusCode: 404, reason: 'not-shared' });
    assert.equal(r.appended.length, 1);
  } finally {
    await r.close();
  }
});

test("mesh_presence lists each member's open chats: this device's own, and what the others said live, never a viewer's", async () => {
  const r = rig();
  try {
    r.read();
    r.live.add('c-in');
    r.signal(ANA, 'da', chatsSignal([{ chat: 'c-ana', title: 'Fix the login\u0007', live: true }]));
    r.signal(BEA, 'db', chatsSignal([{ chat: 'c-bea', title: 'Viewer', live: true }]));
    r.signal(ANA, 'da', chatsSignal([{ chat: 'c-elsewhere', title: 'Other', live: true }], 'b'.repeat(64)));
    const view = await r.coordination.presence('c-in');
    const chats = Object.fromEntries(view.members.map((m) => [m.name, m.chats]));
    assert.deepEqual(chats.Jose, [{ chat: 'c-in', title: 'Title of c-in', live: true, device: 'dj' }], "this device's chats of the shared project only");
    assert.deepEqual(chats.Ana, [{ chat: 'c-ana', title: 'Fix the login ', live: true, device: 'da' }], 'a list from another project is not this one');
    assert.deepEqual(chats.Bea, [], "a viewer's chats take no message");
    // Her device gone, her chats are no longer listed
    r.peer(ANA, 'da', false);
    assert.deepEqual((await r.coordination.presence('c-in')).members.find((m) => m.name === 'Ana')?.chats, []);
  } finally {
    await r.close();
  }
});

test('this device says its open chats of each shared project to its members, and none of another project', async () => {
  const r = rig();
  try {
    r.read();
    r.peer(ANA, 'da', true);
    await new Promise((done) => setTimeout(done, 1_200));
    const said = r.calls.filter((c) => c.method === 'project.signal').map((c) => JSON.parse(String(c.params.payload)) as { type: string; project: string; chats: Array<{ chat: string }> });
    const lists = said.filter((m) => m.type === 'chats');
    assert.ok(lists.length >= 1, 'a session that opens hears the list');
    for (const list of lists) {
      assert.equal(list.project, P);
      assert.deepEqual(list.chats.map((c) => c.chat), ['c-in']);
    }
  } finally {
    await r.close();
  }
});

test('with the bell limit switched off by the person, a burst that rings rings each time', async () => {
  const r = rig();
  try {
    r.read();
    await r.coordination.setWakePolicy('local-1', { bellRings: null });
    const op = (n: number) => n.toString(16).padStart(64, '0');
    const posts = (from: number, count: number, text: string): MeshProjectPost[] => Array.from({ length: count }, (_, i) => ({ ...cpost('0', CT + from + i, text), op: op(from + i) }));
    r.read([], 'member', posts(1, 50, 'hey @Jose'));
    const bells = r.events.flatMap((e) => (e.type === 'mesh.channel' ? [e.bell] : []));
    assert.deepEqual(bells, Array.from({ length: 50 }, () => undefined), 'fifty rings: the person switched the limit off');
  } finally {
    await r.close();
  }
});

test('with the bell limit on by default, a burst that rings does so ten times and then once for the rest', async () => {
  const r = rig();
  try {
    r.read();
    const op = (n: number) => n.toString(16).padStart(64, '0');
    const posts = (from: number, count: number, text: string): MeshProjectPost[] => Array.from({ length: count }, (_, i) => ({ ...cpost('0', CT + from + i, text), op: op(from + i) }));
    const quiet = posts(1, 500, 'nothing for you');
    r.read([], 'member', quiet);
    const told = () => r.events.flatMap((e) => (e.type === 'mesh.channel' ? [e] : []));
    assert.deepEqual(told().map((e) => [e.op, e.bell]), [[op(500), undefined]], 'one event, the newest');
    r.events.length = 0;
    r.read([], 'member', [...quiet, ...posts(501, 50, 'hey @Jose')]);
    assert.deepEqual(told().map((e) => e.bell), [...Array.from({ length: 10 }, () => undefined), 'summary', 'none'], 'ten rings, a summary, and one refresh for what is left');
    r.events.length = 0;
    r.read([], 'member', [...quiet, ...posts(501, 51, 'hey @Jose')]);
    assert.deepEqual(told().map((e) => [e.op, e.bell]), [[op(551), 'none']], 'a later one still refreshes the screens');
  } finally {
    await r.close();
  }
});

test('messages to this person ring by the same limit, and one with an impossible clock breaks no list', async () => {
  const r = rig();
  try {
    r.read();
    const sent = Array.from({ length: 30 }, (_, i): MeshProjectMessage => ({ ...message('0', ''), op: (i + 1).toString(16).padStart(64, '0'), toChat: null, atMs: i === 29 ? 9e15 : CT + i }));
    r.read(sent);
    const bells = r.events.flatMap((e) => (e.type === 'mesh.message' ? [e.bell] : []));
    assert.deepEqual(bells, [...Array.from({ length: 10 }, () => undefined), 'summary', 'none']);
    assert.equal((await r.coordination.messages('local-1')).messages.length, 30);
    assert.equal(r.coordination.forYouMessages().some((m) => m.message.at.startsWith('1970')), true);
  } finally {
    await r.close();
  }
});

test('a thread gives its newest 200 replies with the count of all, and an agent its last 20, each saying how many are left out', async () => {
  const r = rig();
  try {
    const root = cpost('f', CT, 'root');
    const replies = Array.from({ length: 250 }, (_, i): MeshProjectPost => ({ ...cpost('0', CT + 1 + i, channelEnvelope({ kind: 'reply', to: root.op, text: String(i) })), op: (i + 1).toString(16).padStart(64, '0') }));
    r.read([], 'member', [root, ...replies]);
    const thread = await r.coordination.thread('local-1', root.op);
    assert.deepEqual([thread.replies.length, thread.omitted, thread.root.replies.count, thread.replies[0]?.text, thread.replies.at(-1)?.text], [200, 50, 250, '50', '249']);
    const forAgent = (await r.coordination.chatChannel('c-in')).threads[0];
    assert.deepEqual([forAgent?.replies.length, forAgent?.omitted], [20, 230]);
    r.read([], 'member', [root, ...replies.slice(0, 2)]);
    assert.equal('omitted' in (await r.coordination.thread('local-1', root.op)), false, 'absent when none is left out');
  } finally {
    await r.close();
  }
});

test('what was read ahead of this clock is kept with the position, across a restart of the reader', async () => {
  const r = rig();
  try {
    const now = Date.now();
    const old = cpost('1', now - 1000, 'old');
    r.read([], 'member', [old]);
    await r.coordination.channel('local-1');
    const ahead = cpost('2', now + 500_000, 'dated ahead');
    r.read([], 'member', [old, ahead]);
    assert.deepEqual(await r.coordination.seen('local-1', { op: ahead.op }), { lastSeen: ahead.op, unread: 0 });
    r.read([], 'member', [old, ahead, cpost('3', now + 60_000, 'written after')]);
    assert.equal((await r.coordination.channel('local-1')).unread, 1);
  } finally {
    await r.close();
  }
});

test('For you reads a log of 20,000 messages in time that follows its length', async () => {
  const r = rig();
  try {
    const T = Date.now() - 60_000;
    // Every one waits: the newest answer to Ana is older than all of hers
    const sent = Array.from({ length: 20_000 }, (_, i): MeshProjectMessage => ({ ...toPerson('0', ANA, JOSE, T + 1 + i), op: (i + 1).toString(16).padStart(64, '0') }));
    r.read([toPerson('f', JOSE, ANA, T), ...sent]);
    const start = performance.now();
    assert.equal(r.coordination.forYouMessages().length, 20_000);
    const took = performance.now() - start;
    console.log(`20,000 messages waiting: ${took.toFixed(1)} ms`);
    assert.ok(took < 1000, `${took.toFixed(1)} ms`);
    // The last answer, wherever it stands in the log, settles all that came before it and none after
    r.read([toPerson('f', JOSE, ANA, T + 15_000), toPerson('e', JOSE, ANA, T), ...sent]);
    assert.equal(r.coordination.forYouMessages().length, 5_001);
  } finally {
    await r.close();
  }
});

// The owner's rule that no usage limit is on by default: the channel's posts per hour are a setting of
// the project's coordination policy, off until the person sets a number
test("a chat's posts are not capped by default; `postsPerHour` caps each chat once the person sets it, and null switches it off again", async () => {
  const r = rig();
  try {
    r.read([], 'member', []);
    assert.equal(r.coordination.wakePolicy('local-1').postsPerHour ?? null, null, 'off by default');
    for (let i = 0; i < 500; i += 1) await r.coordination.post('c-in', { text: `post ${String(i)}` });
    await r.coordination.setWakePolicy('local-1', { postsPerHour: 2 });
    // What it posted before the cap was set counts too: it is the last hour's
    await assert.rejects(r.coordination.post('c-in', { text: 'one too many' }), { statusCode: 429, reason: 'channel.too-many' });
    await r.coordination.setWakePolicy('local-1', { postsPerHour: null });
    assert.equal(r.coordination.wakePolicy('local-1').postsPerHour ?? null, null);
    await r.coordination.post('c-in', { text: 'free again' });
    await assert.rejects(r.coordination.setWakePolicy('local-1', { postsPerHour: 0 }), { statusCode: 400 });
    await assert.rejects(r.coordination.setWakePolicy('local-1', { postsPerHour: 1.5 }), { statusCode: 400 });
    await assert.rejects(r.coordination.setWakePolicy('local-1', { postsPerHour: 'many' }), { statusCode: 400 });
  } finally {
    await r.close();
  }
});

// M4 of the review of the owner-devices and worker-mesh changes, under the owner's rule that no usage
// limit is on by default: a cap on a chat's mesh_send exists only as a setting of the project's
// coordination policy, off until the person sets a number
test("a chat's messages are not capped by default; `sendsPerHour` caps each chat once the person sets it, and null switches it off again", async () => {
  const r = rig();
  try {
    r.read();
    assert.equal(r.coordination.wakePolicy('local-1').sendsPerHour ?? null, null, 'off by default');
    for (let i = 0; i < 40; i += 1) await r.coordination.send('c-in', { to: ANA, text: `note ${String(i)}` });
    await r.coordination.setWakePolicy('local-1', { sendsPerHour: 2 });
    // What it sent before the cap was set counts too: it is the last hour's
    await assert.rejects(r.coordination.send('c-in', { to: ANA, text: 'one too many' }), { statusCode: 429, reason: 'messages.too-many' });
    await assert.rejects(r.coordination.send('c-in', { to: ANA, toChat: 'c-ana', text: 'to a chat too' }), { statusCode: 429, reason: 'messages.too-many' });
    await r.coordination.setWakePolicy('local-1', { sendsPerHour: null });
    await r.coordination.send('c-in', { to: ANA, text: 'free again' });
    await assert.rejects(r.coordination.setWakePolicy('local-1', { sendsPerHour: 0 }), { statusCode: 400 });
    await assert.rejects(r.coordination.setWakePolicy('local-1', { sendsPerHour: 'many' }), { statusCode: 400 });
  } finally {
    await r.close();
  }
});

// docs/my-devices-channel.md, the owner's Q6: an agent may still write to another chat of its own person
// through the shared project. Not refused, not rerouted into the private space, and the answer says what
// that path means: every member's device keeps the text in clear
test('mesh_send to this person own chat is accepted and says its audience is the project members', async () => {
  const r = rig();
  try {
    r.read();
    const own = await r.coordination.send('c-in', { to: JOSE, toChat: 'c-mine-elsewhere', text: 'for my other chat' });
    assert.equal(own.audience, 'project-members');
    assert.match(own.notice ?? '', /every member's device receives it and keeps it in clear/);
    assert.match(own.notice ?? '', /own_send/);
    assert.ok(r.calls.some((c) => c.method === 'project.append'), 'it went through the shared log');
    const other = await r.coordination.send('c-in', { to: ANA, toChat: 'c-ana', text: 'for Ana' });
    assert.equal(other.audience, 'project-members');
    assert.equal(other.notice, undefined, 'only a message to the sender own person carries the notice');
    assert.equal((await r.coordination.send('c-in', { to: ANA, text: 'to Ana herself' })).audience, 'project-members');
  } finally {
    await r.close();
  }
});

// The owner's ruling on M4 of the own-devices review, with no settings file at all
test("a message from my chat on another device through a shared project left at off waits in the inbox, never a turn", async () => {
  const r = rig();
  try {
    const fromMyOtherDevice: MeshProjectMessage = { op: '6'.repeat(64), by: { person: JOSE, device: 'dk', chat: 'c-far' }, atMs: Date.now(), text: 'run it', to: JOSE, toChat: 'c-in' };
    r.read([fromMyOtherDevice]);
    await settled();
    assert.deepEqual(r.delivered, []);
    assert.deepEqual((await r.coordination.inbox('c-in')).map((m) => [m.state, m.reason]), [['queued', 'policy-off']]);
    assert.deepEqual(r.ownWakes, [], 'what wakes nothing is no step of a loop');
    await r.coordination.send('c-in', { to: JOSE, toChat: 'c-mine-elsewhere', text: 'for my other chat' });
    assert.deepEqual(r.ownWakes, []);
    await r.coordination.setWakePolicy('local-1', { mode: 'members' });
    assert.deepEqual(r.delivered, ['c-in'], 'opening the project wakes what waited');
  } finally {
    await r.close();
  }
});

// M4 of the security review: a message between two of the person's own chats through a shared project
// wakes by the own-devices policy, so it reaches the loop detector: once when sent, once when another
// device of the person receives it, never for another person's message
test("mesh_send between the person's own chats reaches the loop detector, on the sending and the receiving device", async () => {
  const r = rig();
  try {
    r.read();
    await r.coordination.setWakePolicy('local-1', { mode: 'members' });
    await r.coordination.send('c-in', { to: JOSE, toChat: 'c-mine-elsewhere', text: 'for my other chat' });
    await r.coordination.send('c-in', { to: ANA, toChat: 'c-ana', text: 'for Ana' });
    assert.deepEqual(r.ownWakes, [['local-1', 'c-in', 'c-mine-elsewhere']]);
    r.ownWakes.length = 0;
    const fromMyOtherDevice: MeshProjectMessage = { op: '7'.repeat(64), by: { person: JOSE, device: 'dk', chat: 'c-far' }, atMs: Date.now(), text: 'back to you', to: JOSE, toChat: 'c-in' };
    r.read([fromMyOtherDevice, message('8', 'c-in')]);
    await settled();
    assert.deepEqual(r.ownWakes, [['local-1', 'c-far', 'c-in']]);
  } finally {
    await r.close();
  }
});

test('the own-devices wake policy is on with no budget by default, round-trips, and takes null for off', async () => {
  const r = rig();
  try {
    assert.deepEqual(r.coordination.ownDevicesPolicy(), { mode: 'wake', dailyCap: null, minIntervalMs: null, allowBypass: false });
    assert.deepEqual(await r.coordination.setOwnDevicesPolicy({ dailyCap: 50, minIntervalMs: 120_000 }), { mode: 'wake', dailyCap: 50, minIntervalMs: 120_000, allowBypass: false });
    assert.deepEqual(await r.coordination.setOwnDevicesPolicy({ mode: 'off', dailyCap: null }), { mode: 'off', dailyCap: null, minIntervalMs: 120_000, allowBypass: false });
    for (const raw of [{ mode: 'members' }, { dailyCap: 0 }, { minIntervalMs: -1 }, { allowBypass: 'yes' }, { other: 1 }]) {
      await assert.rejects(r.coordination.setOwnDevicesPolicy(raw), { statusCode: 400 }, JSON.stringify(raw));
    }
  } finally {
    await r.close();
  }
});

// H3 of the security review: the wake budgets the person sets through the card (20 a day, 10 minutes,
// the values it suggests) are the person's, and a restart never turns them into "no limit"
test('wake budgets set through setWakePolicy are kept across a reopen, in a file of version 2', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'claudio-coordination-'));
  const r = rig(dataDir);
  try {
    await r.coordination.setWakePolicy('local-1', { mode: 'members', dailyCap: 20, minIntervalMs: 600_000 });
  } finally {
    await r.close();
  }
  assert.equal((JSON.parse(readFileSync(join(dataDir, MESH_WAKE_FILE), 'utf8')) as { v: number }).v, 2);
  const again = rig(dataDir);
  try {
    const read = again.coordination.wakePolicy('local-1');
    assert.deepEqual([read.mode, read.dailyCap, read.minIntervalMs], ['members', 20, 600_000]);
  } finally {
    await again.close();
  }
});

// L4 of the 2026-12-27 review: 0.26.1 refuses a policy with a field it does not know and falls back to off,
// so a downgrade lost every policy this branch wrote. A field at its default is left out of the file (it
// reads as its default here), and only what the person changed away from it is written
test('a wake file keeps only the fields 0.26.1 reads unless the person changed a newer one, and reads back the same', async () => {
  const known = ['mode', 'people', 'dailyCap', 'minIntervalMs', 'quotaGuard', 'allowBypass'];
  const dataDir = mkdtempSync(join(tmpdir(), 'claudio-coordination-'));
  const stored = () => (JSON.parse(readFileSync(join(dataDir, MESH_WAKE_FILE), 'utf8')) as { projects: Record<string, Record<string, unknown>> }).projects['local-1'] ?? {};
  const r = rig(dataDir);
  try {
    await r.coordination.setWakePolicy('local-1', { mode: 'members', dailyCap: 20, minIntervalMs: 600_000 });
    assert.deepEqual(Object.keys(stored()).filter((k) => !known.includes(k)), [], '0.26.1 reads it whole');
  } finally {
    await r.close();
  }
  const again = rig(dataDir);
  try {
    const one = again.coordination.wakePolicy('local-1');
    assert.deepEqual([one.mode, one.dailyCap, one.minIntervalMs, one.bellRings, one.claimsPerPerson], ['members', 20, 600_000, 10, 256]);
    await again.coordination.setWakePolicy('local-1', { bellRings: 5 });
    assert.equal(stored().bellRings, 5, 'what the person changed is kept');
    assert.equal('claimsPerPerson' in stored(), false);
  } finally {
    await again.close();
  }
  const third = rig(dataDir);
  try {
    assert.deepEqual([third.coordination.wakePolicy('local-1').bellRings, third.coordination.wakePolicy('local-1').claimsPerPerson], [5, 256]);
  } finally {
    await third.close();
  }
});

// The owner's ruling 1: once waking is open to other members its budgets protect the account from
// their agents, so a file of the old version keeps the budgets it holds, 20 and 10 minutes included
test('a version 1 wake file keeps the budgets it holds', async () => {
  const policy = (mode: string, dailyCap: number | null, minIntervalMs: number | null) => ({ mode, people: [], dailyCap, minIntervalMs, quotaGuard: 0.85, allowBypass: false });
  for (const stored of [policy('members', 20, 600_000), policy('off', 20, 600_000), policy('members', 25, 300_000), policy('members', null, null)]) {
    const dataDir = mkdtempSync(join(tmpdir(), 'claudio-coordination-'));
    writeFileSync(join(dataDir, MESH_WAKE_FILE), JSON.stringify({ v: 1, projects: { 'local-1': stored } }));
    const r = rig(dataDir);
    try {
      const read = r.coordination.wakePolicy('local-1');
      assert.deepEqual([read.mode, read.dailyCap, read.minIntervalMs], [stored.mode, stored.dailyCap, stored.minIntervalMs], JSON.stringify(stored));
    } finally {
      await r.close();
    }
  }
});

// L1 of the own-devices review: a 0 written by hand is refused like any value a `PUT` refuses, and only
// that limit reads as its default: the rest of the stored policy stays
test('a stored bell or claim limit of 0 reads as the default, and keeps the rest of the policy', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'claudio-coordination-'));
  const stored = { mode: 'members', people: [], dailyCap: 0, minIntervalMs: null, quotaGuard: 0.85, allowBypass: false, bellRings: 0, claimsPerPerson: 0 };
  writeFileSync(join(dataDir, MESH_WAKE_FILE), JSON.stringify({ v: 2, projects: { 'local-1': stored } }));
  const r = rig(dataDir);
  try {
    const read = r.coordination.wakePolicy('local-1');
    assert.deepEqual([read.mode, read.dailyCap, read.minIntervalMs, read.bellRings, read.claimsPerPerson], ['members', 0, null, 10, 256]);
  } finally {
    await r.close();
  }
});

// The owner's ruling 1 (M6 of the security review): the limits on what other people can cause are on by
// default, with the values they always had; null switches one off, and the person's off survives a reopen
test("a project's limits against other people are on by default, and the person's null switches each off for good", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'claudio-coordination-'));
  const r = rig(dataDir);
  try {
    const first = r.coordination.wakePolicy('local-1');
    assert.deepEqual([first.mode, first.dailyCap, first.minIntervalMs, first.bellRings, first.claimsPerPerson], ['off', 20, 600_000, 10, 256]);
    // The person's own agents' caps stay off
    assert.deepEqual([first.sendsPerHour ?? null, first.postsPerHour ?? null], [null, null]);
    const opened = await r.coordination.setWakePolicy('local-1', { mode: 'members' });
    assert.deepEqual([opened.dailyCap, opened.minIntervalMs], [20, 600_000], 'opening waking to members keeps the budgets filled in');
    const off = await r.coordination.setWakePolicy('local-1', { bellRings: null, claimsPerPerson: null, dailyCap: null });
    assert.deepEqual([off.bellRings, off.claimsPerPerson, off.dailyCap], [null, null, null]);
    // 0 would read as the opposite of what it says (no limit): null is how a limit is switched off
    for (const raw of [{ bellRings: 0 }, { claimsPerPerson: 0 }, { bellRings: -1 }, { claimsPerPerson: 1.5 }, { bellRings: 'ten' }]) {
      await assert.rejects(r.coordination.setWakePolicy('local-1', raw), { statusCode: 400 }, JSON.stringify(raw));
    }
  } finally {
    await r.close();
  }
  const again = rig(dataDir);
  try {
    const read = again.coordination.wakePolicy('local-1');
    assert.deepEqual([read.bellRings, read.claimsPerPerson, read.dailyCap, read.minIntervalMs], [null, null, null, 600_000]);
  } finally {
    await again.close();
  }
});
