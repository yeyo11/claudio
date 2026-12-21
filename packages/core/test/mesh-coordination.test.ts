import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { MeshClaimTarget } from '@claudio/shared';
import { CLAIM_TTL_MS, ClaimTable, MAX_CLAIMS_PER_PERSON } from '../src/coordination/claims.ts';
import type { WakeChatView, WakeHost } from '../src/coordination/wake.ts';
import { COORDINATION_VERSION, type ClaimMessage } from '../src/coordination/transport.ts';
import { Db } from '../src/db.ts';
import { messageIdOf } from '../src/coordination/daemon-transport.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import type { MeshProjectMember, MeshProjectMembers, MeshProjectMessage, MeshProjectPost, MeshProjectState, MeshServiceEvent } from '../src/mesh/index.ts';
import { MeshCoordination } from '../src/mesh-coordination.ts';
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
function rig() {
  const listeners = new Set<(event: MeshServiceEvent) => void>();
  const readers = new Set<(read: SharedProjectRead) => void>();
  let last: { state: MeshProjectState; members: MeshProjectMembers } | null = null;
  const projects: Record<string, string | null> = { 'c-in': 'local-1', 'c-other': 'local-2', 'c-none': null };
  const delivered: string[] = [];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const events: ClaudioEventInput[] = [];
  const appended: Array<{ projectId: string; ops: unknown[] }> = [];
  const live = new Set<string>();
  const view: WakeChatView = { state: 'idle', permissionMode: 'manual', admission: { room: true }, quota: { account: null, utilization: null, out: false } };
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
      return Promise.resolve([{ type: 'message', op: 'e'.repeat(64) }]);
    },
    refresh: () => Promise.resolve(),
    projectRead: (projectId: string) => {
      if (projectId !== 'local-1') return Promise.reject(new SharedProjectError('this project is not shared', 404, 'not-shared'));
      return last ? Promise.resolve(last) : Promise.reject(new SharedProjectError('the shared project could not be read', 503, 'unread'));
    },
  } as unknown as SharedProjects;
  const db = new Db(tempConfig());
  const coordination = new MeshCoordination({
    dataDir: mkdtempSync(join(tmpdir(), 'claudio-coordination-')),
    db,
    mesh: {
      onEvent: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      projectService: () => ({
        project: (async (method: string, params: Record<string, unknown>) => {
          calls.push({ method, params });
          return method === 'project.append' ? { ops: [{ type: 'message', op: 'f'.repeat(64) }], hash: 'h' } : { devices: [], live: [{ device: 'da', person: ANA, name: 'Ana-PC' }] };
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
  });
  coordination.start();
  const read = (messages: MeshProjectMessage[] = [], anaRole: MeshProjectMember['role'] = 'member', channel: MeshProjectPost[] = []) => {
    last = { state: state(messages, channel), members: members(anaRole) };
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
  return { coordination, delivered, calls, events, appended, live, read, signal, peer, close };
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

test("one member's flood of claims stops at the bound, and the others still claim", () => {
  const table = new ClaimTable(() => 0);
  const ana = { person: ANA, device: 'da', chat: 'c-ana' };
  const taken = Array.from({ length: MAX_CLAIMS_PER_PERSON * 4 }, (_, i) => table.apply(claim(ana, `flood/${String(i)}`)).kind).filter((k) => k === 'taken').length;
  assert.equal(taken, MAX_CLAIMS_PER_PERSON);
  assert.equal(table.list().length, MAX_CLAIMS_PER_PERSON);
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

test('the channel lists its posts newest first, pages, and leaves the tracker-sync posts out unless asked', async () => {
  const r = rig();
  try {
    const T = Date.parse('2026-12-19T10:00:00Z');
    const post = (op: string, atMs: number, text: string, chat: string | null = null): MeshProjectPost => ({ op: op.repeat(64), by: { person: ANA, device: 'da', chat }, atMs, text });
    r.read([], 'member', [post('1', T, 'hello'), post('2', T + 1, `${TRACKER_SYNC_MARK}\n{}`), post('3', T + 2, 'second', 'c-ana')]);
    const first = await r.coordination.channel('local-1');
    assert.deepEqual(first.posts.map((p) => [p.text, p.by.personName, p.by.deviceName, p.by.chat, p.trackerSync]), [
      ['second', 'Ana', 'Ana-PC', 'c-ana', false],
      ['hello', 'Ana', 'Ana-PC', null, false],
    ]);
    assert.equal(first.nextCursor, null);
    assert.equal(first.posts[1]?.at, new Date(T).toISOString());
    const all = await r.coordination.channel('local-1', { trackerSync: 'true' });
    assert.deepEqual(all.posts.map((p) => p.trackerSync), [false, true, false]);
    const one = await r.coordination.channel('local-1', { limit: '1' });
    assert.deepEqual(one.posts.map((p) => p.text), ['second']);
    assert.ok(one.nextCursor);
    const next = await r.coordination.channel('local-1', { limit: '1', cursor: one.nextCursor });
    assert.deepEqual(next.posts.map((p) => p.text), ['hello']);
    assert.equal(next.nextCursor, null);
    for (const bad of [{ limit: '0' }, { limit: '201' }, { cursor: 'nope' }, { trackerSync: 'yes' }]) {
      await assert.rejects(r.coordination.channel('local-1', bad), { statusCode: 400 }, JSON.stringify(bad));
    }
    await assert.rejects(r.coordination.channel('local-2'), { statusCode: 404 });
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
