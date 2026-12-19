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
import type { MeshProjectMember, MeshProjectMembers, MeshProjectMessage, MeshProjectState, MeshServiceEvent } from '../src/mesh/index.ts';
import { MeshCoordination } from '../src/mesh-coordination.ts';
import type { SharedProjectRead, SharedProjects } from '../src/shared-projects.ts';
import { tempConfig } from './helpers.ts';

// Phase 4's coordination over the daemon's transport, as the security review of shared projects
// left it (docs/mesh-shared-projects.md#security-review): a member's message reaches only chats of
// the shared project it came through, a viewer's or a removed member's claims count for nothing, and
// one member's flood of claims stops at a bound.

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

function state(messages: MeshProjectMessage[]): MeshProjectState {
  return {
    project: P,
    name: 'Board',
    owner: JOSE,
    role: 'owner',
    members: 'head',
    heads: {},
    hash: 'h',
    items: [],
    channel: [],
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
        project: (async (method: string) => (method === 'project.append' ? { ops: [{ type: 'message', op: 'f'.repeat(64) }], hash: 'h' } : { devices: [] })) as never,
      }),
      devices: () => Promise.resolve({ person: JOSE, personName: 'Jose', devices: [] }),
      status: { availability: 'running', identity: { state: 'enrolled', person: JOSE, personName: 'Jose', deviceId: 'dj', deviceName: 'J' } },
    },
    shared,
    items: { find: () => null, findByKey: () => null, linksOfChat: () => [], linksOfTask: () => [] },
    chats: {
      exists: (chatId) => chatId in projects,
      projectOf: (chatId) => projects[chatId] ?? null,
      live: () => false,
      ids: () => Object.keys(projects),
      notice: () => undefined,
      wakeHost,
    },
    observe: () => () => undefined,
  });
  coordination.start();
  const read = (messages: MeshProjectMessage[] = [], anaRole: MeshProjectMember['role'] = 'member') => {
    last = { state: state(messages), members: members(anaRole) };
    for (const reader of readers) reader({ projectId: 'local-1', meshProject: P, state: last.state, members: last.members });
  };
  const signal = (person: string, device: string, payload: unknown) => {
    const event: MeshServiceEvent = { event: 'project.signal', params: { project: P, person, personName: '', device, deviceName: '', payload: JSON.stringify(payload) } };
    for (const listener of listeners) listener(event);
  };
  const close = async () => {
    await coordination.stop();
    db.close();
  };
  return { coordination, delivered, read, signal, close };
}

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
