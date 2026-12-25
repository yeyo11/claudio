import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { ClaudioEvent } from '@claudio/shared';
import { Db } from '../src/db.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import {
  MeshError,
  type MeshMethods,
  type MeshProjectAppend,
  type MeshProjectApproval,
  type MeshProjectAuthor,
  type MeshProjectHistoryEntry,
  type MeshProjectIntake,
  type MeshProjectItem,
  type MeshProjectMember,
  type MeshProjectMemoryEntry,
  type MeshProjectMilestone,
  type MeshProjectPolicy,
  type MeshProjectRole,
  type MeshProjectTicket,
  type MeshServiceEvent,
} from '../src/mesh/index.ts';
import { forYou, snoozeForYou, unsnoozeForYou } from '../src/for-you.ts';
import { IntakeService } from '../src/intake.ts';
import { JournalService } from '../src/journal.ts';
import { SharedMemory } from '../src/shared-memory.ts';
import { SharedProjectError, SharedProjects, type SharedProjectsPlace } from '../src/shared-projects.ts';
import { WorkItemError, WorkItemService } from '../src/work-items.ts';
import { tempConfig } from './helpers.ts';

/*
 * The core's side of shared projects against a fake daemon: an in-memory project per shared project
 * that takes `project.append` the way the daemon does (an op per request, Done refused to a chat)
 * and answers `project.state` from what it holds. The real daemon's rules are the crate's tests and
 * shared-projects-daemon.test.ts; here it is what the core sends and what it writes into the rows.
 */

const ME = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const DEVICE = 'd'.repeat(64);
const ANA_DEVICE = 'e'.repeat(64);

interface FakeProject {
  id: string;
  name: string;
  owner: string;
  remote: string | null;
  members: MeshProjectMember[];
  head: string;
  items: MeshProjectItem[];
  milestones?: MeshProjectMilestone[];
  intake?: Record<string, MeshProjectIntake>;
  policy?: MeshProjectPolicy;
  memory?: MeshProjectMemoryEntry[];
  approval?: MeshProjectApproval;
  /** Each item's writes after its create, as `project.log` answers them for one item */
  history?: Record<string, MeshProjectHistoryEntry[]>;
  /** The last op of each device this replica holds, as `project.state` answers its heads */
  heads?: Record<string, { seq: number; op: string }>;
  seq: number;
}

const OPEN_RULE: MeshProjectApproval = { approvers: 'members', people: [], required: 1 };

/** Whether the rule names the person among its approvers, as the daemon's verdict checks it */
const approves = (p: { owner: string; approval?: MeshProjectApproval }, person: string): boolean => {
  const rule = p.approval ?? OPEN_RULE;
  return person === p.owner || rule.approvers === 'members' || (rule.approvers === 'people' && rule.people.includes(person));
};

/** Each entry's status as the daemon's projection works it out from the approvals held */
function memoryOf(p: FakeProject): MeshProjectMemoryEntry[] {
  const memory = structuredClone(p.memory ?? []).map((e): MeshProjectMemoryEntry => ({
    ...e,
    status: e.withdrawal ? 'withdrawn' : e.fields.kind === 'note' || e.approvals.length >= e.required ? 'approved' : 'proposed',
    supersededBy: [],
  }));
  for (const e of memory) {
    const old = memory.find((x) => x.id === e.fields.supersedes && x.fields.kind === 'decision');
    if (e.fields.kind !== 'decision' || e.status !== 'approved' || !old || old.status === 'withdrawn') continue;
    old.supersededBy.push(e.id);
    old.status = 'superseded';
  }
  return memory;
}

const OPEN_POLICY: MeshProjectPolicy = { create: 'members', creators: [], agents: true, arrival: 'nobody', arrivalPeople: [] };

class FakeDaemon {
  readonly status: { availability: string; identity: { state: string; person: string | null; deviceId?: string | null; holdsPersonKey?: boolean } | null } = {
    availability: 'running',
    identity: { state: 'enrolled', person: ME, deviceId: DEVICE },
  };
  readonly projects = new Map<string, FakeProject>();
  readonly appends: Array<{ project: string; ops: MeshProjectAppend[]; chat?: string }> = [];
  readonly tickets = new Map<string, MeshProjectTicket>();
  private readonly listeners = new Set<(event: MeshServiceEvent) => void>();
  private ids = 0;

  onEvent(listener: (event: MeshServiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  projectService(): { project: <M extends keyof MeshMethods>(method: M, params: MeshMethods[M]['params']) => Promise<MeshMethods[M]['result']> } {
    if (this.status.availability !== 'running') throw new MeshError('unavailable', 'the mesh is not running');
    return { project: (method, params) => this.call(method, params) };
  }

  nextId(): string {
    this.ids += 1;
    return this.ids.toString(16).padStart(64, '0');
  }

  /**
   * Another member's op, taken as the daemon would from a peer. `updatedMs`: the hybrid clock of the
   * write, for an item it creates or changes; the op's own sequence number otherwise.
   */
  remote(project: string, op: MeshProjectAppend, by: MeshProjectAuthor = { person: ANA, device: ANA_DEVICE, chat: null }, updatedMs?: number): string | undefined {
    const p = this.must(project);
    const out = this.apply(p, op, by);
    const touched = p.items.find((i) => i.id === out.item);
    if (touched && updatedMs !== undefined) touched.updatedMs = updatedMs;
    this.changed(p);
    return out.item ?? out.entry;
  }

  /** The owner's approval rule, as the owner's signed entry would set it */
  setApproval(project: string, rule: Partial<MeshProjectApproval>): void {
    const p = this.must(project);
    p.approval = { ...OPEN_RULE, ...rule };
    p.head = this.nextId();
    this.changed(p);
  }

  setRole(project: string, person: string, role: MeshProjectRole | null): void {
    const p = this.must(project);
    const member = p.members.find((m) => m.person === person);
    if (member) member.role = role;
    else p.members.push({ person, name: person === ANA ? 'Ana' : 'Someone', role, addedMs: 1, removedMs: null, devices: [] });
    p.head = this.nextId();
    this.changed(p);
  }

  private must(project: string): FakeProject {
    const p = this.projects.get(project);
    if (!p) throw new MeshError('no-such-project', 'no such project');
    return p;
  }

  private changed(p: FakeProject): void {
    setImmediate(() => {
      for (const l of this.listeners) l({ event: 'project.changed', params: { project: p.id, hash: this.hash(p), items: [], rebuilt: false } });
    });
  }

  private hash(p: FakeProject): string {
    return String(JSON.stringify(p.items).length) + ':' + String(p.seq);
  }

  /** The owner's policy, as the owner's signed entry would set it */
  setPolicy(project: string, policy: Partial<MeshProjectPolicy>): void {
    const p = this.must(project);
    p.policy = { ...OPEN_POLICY, ...policy };
    p.head = this.nextId();
    this.changed(p);
  }

  private apply(p: FakeProject, op: MeshProjectAppend, by: MeshProjectAuthor): { op: string; item?: string; milestone?: string; entry?: string } {
    const id = this.nextId();
    p.seq += 1;
    const heads = (p.heads ??= {});
    heads[by.device] = { seq: (heads[by.device]?.seq ?? 0) + 1, op: id };
    const policy = p.policy ?? OPEN_POLICY;
    const item = (which: string): MeshProjectItem => {
      const found = p.items.find((i) => i.id === which);
      if (!found) throw new MeshError('no-such-item', 'no such item');
      return found;
    };
    switch (op.type) {
      case 'item.create': {
        // The daemon's rules when an op is applied: who may create, and who an item arrives assigned to
        const owner = by.person === p.owner;
        if ((policy.create === 'owner' && !owner) || (policy.create === 'people' && !owner && !policy.creators.includes(by.person)) || (!policy.agents && by.chat && !by.chat.startsWith('tracker:'))) return { op: id };
        const fields = { ...(op.fields ?? {}) };
        const named = Array.isArray(fields.assignees) && fields.assignees.length > 0;
        if (!named && policy.arrival === 'creator') fields.assignees = [by.person];
        if (!named && policy.arrival === 'people') fields.assignees = policy.arrivalPeople.filter((person) => p.members.some((m) => m.person === person && m.role !== null));
        p.items.push({ id, rank: `r${String(p.seq).padStart(6, '0')}`, fields, createdBy: by, createdMs: p.seq, updatedMs: p.seq, conflicts: [], comments: [], claims: [] });
        return { op: id, item: id };
      }
      case 'milestone.create':
        (p.milestones ??= []).push({ id, fields: { ...op.fields }, createdBy: by, createdMs: p.seq, updatedMs: p.seq });
        return { op: id, milestone: id };
      case 'milestone.set': {
        const m = p.milestones?.find((x) => x.id === op.milestone);
        if (!m) throw new MeshError('no-such-milestone', 'no such milestone');
        m.fields[op.field] = op.value;
        return { op: id, milestone: op.milestone };
      }
      case 'entry.create': {
        // An agent's entry never counts; the author's own approval counts when they approve
        if (by.chat) return { op: id };
        const note = op.fields.kind === 'note';
        const mine = !note && approves(p, by.person) ? [{ person: by.person, device: by.device, atMs: p.seq, op: id }] : [];
        (p.memory ??= []).push({ id, fields: { ...op.fields }, createdBy: by, createdMs: p.seq, status: 'proposed', required: note ? 0 : (p.approval ?? OPEN_RULE).required, approvals: mine, supersededBy: [], withdrawal: null });
        return { op: id, entry: id };
      }
      case 'entry.approve': {
        const e = p.memory?.find((x) => x.id === op.entry);
        if (!e) throw new MeshError('no-such-entry', 'no such entry');
        if (!by.chat && approves(p, by.person) && !e.approvals.some((a) => a.person === by.person)) e.approvals.push({ person: by.person, device: by.device, atMs: p.seq, op: id });
        return { op: id, entry: op.entry };
      }
      case 'entry.withdraw': {
        const e = p.memory?.find((x) => x.id === op.entry);
        if (!e) throw new MeshError('no-such-entry', 'no such entry');
        // The daemon's pre-sign check: an entry that binds, or was withdrawn, is not a proposal any more
        if (e.withdrawal || e.fields.kind === 'note' || e.approvals.length >= e.required) throw new MeshError('not-proposed', 'the entry is no longer a proposal');
        e.withdrawal = { person: by.person, device: by.device, atMs: p.seq, op: id };
        return { op: id, entry: op.entry };
      }
      case 'member.remove': {
        const member = p.members.find((m) => m.person === op.person);
        if (member) Object.assign(member, { role: null, removedMs: p.seq });
        p.head = this.nextId();
        return { op: id };
      }
      case 'intake':
        if (by.chat) return { op: id };
        (p.intake ??= {})[by.person] = { mode: op.mode, agent: op.agent ?? null, device: op.device ?? by.device, atMs: p.seq, op: id };
        return { op: id };
      case 'item.set':
        item(op.item).fields[op.field] = op.value;
        ((p.history ??= {})[op.item] ??= []).push({ op: id, field: op.field, value: op.value, by, atMs: p.seq });
        return { op: id, item: op.item };
      case 'item.move': {
        const moved = item(op.item);
        moved.rank = `r${String(p.seq).padStart(6, '0')}`;
        // A move writes the rank and the status, as the daemon's projection records them
        const writes = ((p.history ??= {})[op.item] ??= []);
        writes.push({ op: id, field: 'rank', value: moved.rank, by, atMs: p.seq });
        if (op.status) {
          moved.fields.status = op.status;
          writes.push({ op: id, field: 'status', value: op.status, by, atMs: p.seq });
        }
        return { op: id, item: op.item };
      }
      case 'item.comment':
        item(op.item).comments.push({ op: id, by, atMs: Date.now() + p.seq, text: op.text });
        return { op: id, item: op.item };
      default:
        return { op: id };
    }
  }

  private summary(p: FakeProject): MeshMethods['project.list']['result']['projects'][number] {
    const me = p.members.find((m) => m.person === ME);
    return { project: p.id, name: p.name, owner: p.owner, ownerName: 'Owner', role: me?.role ?? null, remote: p.remote, ops: p.seq, hash: this.hash(p) };
  }

  // The fake answers as the daemon's JSON-RPC does; the casts are the protocol's own types, by method
  private async call<M extends keyof MeshMethods>(method: M, raw: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']> {
    await Promise.resolve();
    const params = raw as Record<string, unknown>;
    const answer = (value: unknown): MeshMethods[M]['result'] => value as MeshMethods[M]['result'];
    switch (method) {
      case 'project.create': {
        const id = this.nextId();
        const p: FakeProject = { id, name: String(params.name), owner: ME, remote: (params.remote as string | undefined) ?? null, members: [{ person: ME, name: 'Jose', role: 'owner', addedMs: 1, removedMs: null, devices: [{ device: DEVICE, name: 'A', seq: 0 }] }], head: id, items: [], seq: 0 };
        this.projects.set(id, p);
        return answer(this.summary(p));
      }
      case 'project.ticket': {
        const ticket = this.tickets.get(String(params.ticket));
        if (!ticket) throw new MeshError('bad-ticket', 'not an invite');
        return answer({ ...ticket, joined: this.projects.has(ticket.project) });
      }
      case 'project.join': {
        const ticket = this.tickets.get(String(params.ticket));
        if (!ticket) throw new MeshError('bad-ticket', 'not an invite');
        const p = this.projects.get(ticket.project);
        if (!p) throw new Error('the test seeds the project a ticket joins');
        // The owner's own ticket adds no member: the owner is in from the start
        if (!p.members.some((m) => m.person === ME)) p.members.push({ person: ME, name: 'Jose', role: ticket.role, addedMs: 2, removedMs: null, devices: [] });
        p.remote = (params.remote as string | undefined) ?? ticket.remote;
        return answer(this.summary(p));
      }
      case 'project.list':
        return answer({ projects: [...this.projects.values()].filter((p) => p.members.some((m) => m.person === ME)).map((p) => this.summary(p)) });
      case 'project.state': {
        const p = this.must(String(params.project));
        const me = p.members.find((m) => m.person === ME);
        return answer({
          project: p.id,
          name: p.name,
          owner: p.owner,
          role: me?.role ?? null,
          members: p.head,
          heads: structuredClone(p.heads ?? {}),
          hash: this.hash(p),
          items: [...p.items].sort((a, b) => a.rank.localeCompare(b.rank)).map((i) => structuredClone(i)),
          channel: [],
          messages: [],
          milestones: structuredClone(p.milestones ?? []),
          intake: structuredClone(p.intake ?? {}),
          policy: structuredClone(p.policy ?? OPEN_POLICY),
          memory: memoryOf(p),
          approval: structuredClone(p.approval ?? OPEN_RULE),
          counts: { ops: p.seq, effective: p.seq, excluded: 0, waiting: 0, pending: 0 },
        });
      }
      case 'project.members': {
        const p = this.must(String(params.project));
        return answer({ project: p.id, owner: p.owner, head: p.head, members: structuredClone(p.members), entries: [], offChain: 0 });
      }
      case 'project.log': {
        const p = this.projects.get(String(params.project));
        const history = typeof params.item === 'string' ? structuredClone(p?.history?.[params.item] ?? []) : [];
        return answer({ project: String(params.project), ops: [], more: false, heads: {}, history });
      }
      case 'project.append': {
        const p = this.must(String(params.project));
        const ops = params.ops as MeshProjectAppend[];
        const chat = params.chat as string | undefined;
        const role = p.members.find((m) => m.person === ME)?.role ?? null;
        if (role === null) throw new MeshError('not-a-member', 'not a member');
        for (const op of ops) {
          if (op.type === 'project.policy' || op.type === 'project.approval') {
            if (p.owner !== ME || chat) throw new MeshError('not-owner', "only the owner's person key sets the policy");
            continue;
          }
          if ((op.type === 'entry.create' || op.type === 'entry.approve' || op.type === 'entry.withdraw') && chat) throw new MeshError('forbidden', 'an agent does not write memory');
          if (op.type === 'entry.approve' && !approves(p, ME)) throw new MeshError('forbidden', 'not an approver');
          if (op.type === 'intake' && chat) throw new MeshError('forbidden', "an agent does not set its person's intake");
          const done = (op.type === 'item.set' && op.field === 'status' && op.value === 'done') || (op.type === 'item.move' && op.status === 'done') || (op.type === 'item.create' && op.fields?.status === 'done');
          if (chat && done) throw new MeshError('forbidden', 'only a person sets an item Done');
          if (role === 'viewer') throw new MeshError('forbidden', 'a viewer writes nothing');
        }
        this.appends.push({ project: p.id, ops, ...(chat ? { chat } : {}) });
        const out = ops.map((op) => {
          if (op.type === 'project.approval') {
            const { type: _type, ...rule } = op;
            p.approval = { ...OPEN_RULE, ...rule };
            p.head = this.nextId();
            return { type: op.type, entry: p.head };
          }
          if (op.type !== 'project.policy') return { type: op.type, ...this.apply(p, op, { person: ME, device: DEVICE, chat: chat ?? null }) };
          const { type: _type, ...policy } = op;
          p.policy = { ...OPEN_POLICY, ...policy };
          p.head = this.nextId();
          return { type: op.type, entry: p.head };
        });
        this.changed(p);
        return answer({ ops: out, hash: this.hash(p) });
      }
      case 'project.invite': {
        // The daemon signs a ticket for that person only and adds them to the chain, with no device yet
        const p = this.must(String(params.project));
        if (p.owner !== ME) throw new MeshError('not-owner', 'only the owner invites');
        const person = String(params.person);
        // The owner's own person: a ticket for the owner's other devices, no entry, and no other role
        if (person === p.owner) {
          if (params.role !== undefined) throw new MeshError('bad-params', "role: the owner's own devices join as the owner");
          return answer({ ticket: `ticket-secret-${this.nextId()}`, expiresMs: Date.now() + Number(params.ttlMs ?? 7 * 86_400_000), entry: null });
        }
        const role = params.role === 'viewer' ? 'viewer' : 'member';
        const member = p.members.find((m) => m.person === person);
        if (member) member.role = role;
        else p.members.push({ person, name: String(params.name), role, addedMs: p.seq, removedMs: null, devices: [] });
        p.head = this.nextId();
        const ticket = `ticket-secret-${this.nextId()}`;
        return answer({ ticket, expiresMs: Date.now() + Number(params.ttlMs ?? 7 * 86_400_000), entry: p.head });
      }
      case 'project.leave': {
        const p = this.must(String(params.project));
        // The daemon's rule: an owner's device leaves while another device of the owner holds the project
        const others = p.members.find((m) => m.person === ME)?.devices.some((d) => d.device !== DEVICE) ?? false;
        if (p.owner === ME && !others) throw new MeshError('forbidden', "this is the owner's last device in the project: the owner does not leave it");
        this.projects.delete(p.id);
        return answer({ project: p.id });
      }
      default:
        throw new MeshError('rpc', `the fake does not answer ${method}`);
    }
  }
}

function repo(path: string, remotes: Record<string, string>): void {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', path]);
  for (const [name, url] of Object.entries(remotes)) execFileSync('git', ['-C', path, 'remote', 'add', name, url]);
}

function setup() {
  const config = tempConfig();
  const db = new Db(config);
  const places = new Map<string, SharedProjectsPlace>();
  const place = (id: string, remotes: Record<string, string>): SharedProjectsPlace => {
    const path = join(config.dataDir, '..', 'repos', id);
    if (Object.keys(remotes).length) repo(path, remotes);
    else mkdirSync(path, { recursive: true });
    const p = { id, name: `Project ${id}`, path };
    places.set(id, p);
    return p;
  };
  const events: ClaudioEvent[] = [];
  const observers = new Set<(event: ClaudioEvent) => void>();
  let id = 0;
  const emit = (input: ClaudioEventInput): void => {
    id += 1;
    const event = { ...input, id, at: new Date().toISOString() } as ClaudioEvent;
    events.push(event);
    for (const o of observers) o(event);
  };
  const daemon = new FakeDaemon();
  let shared: SharedProjects | null = null;
  const items = new WorkItemService({
    db,
    project: (projectId) => (places.has(projectId) ? { keyPrefix: projectId.toUpperCase(), columnLimits: {} } : null),
    emit,
    shared: (projectId) => shared?.policy(projectId) ?? null,
    sharedIds: (ids) => shared?.sharedIds(ids) ?? new Map(),
    person: () => ME,
  });
  shared = new SharedProjects({
    dataDir: config.dataDir,
    db,
    mesh: daemon,
    items,
    project: (projectId) => places.get(projectId) ?? null,
    projects: () => [...places.values()],
    observe: (listener) => {
      observers.add(listener);
      return () => void observers.delete(listener);
    },
    emit,
  });
  shared.start();
  const settle = async (): Promise<void> => {
    // The fake announces a change on the next turn; its read is queued then
    for (let i = 0; i < 4; i += 1) {
      await new Promise((r) => setImmediate(r));
      await shared.settled();
    }
  };
  const observe = (listener: (event: ClaudioEvent) => void): (() => void) => {
    observers.add(listener);
    return () => void observers.delete(listener);
  };
  return { config, db, items, shared, daemon, events, place, settle, observe, emit };
}

/** {@link setup}, with a journal and the shared memory over it */
function memorySetup() {
  const base = setup();
  let memory: SharedMemory | null = null;
  const journal = new JournalService({
    db: base.db,
    emit: base.emit,
    item: (id) => {
      const item = base.items.find(id);
      return item ? { id: item.id, key: item.key, title: item.title, type: item.type, status: item.status } : null;
    },
    shared: {
      memoryPolicy: (projectId) => memory?.memoryPolicy(projectId) ?? null,
      sharedEntryIds: (ids) => memory?.sharedEntryIds(ids) ?? new Map(),
    },
  });
  memory = new SharedMemory({ db: base.db, shared: base.shared, journal, observe: base.observe });
  memory.start();
  return { ...base, journal, memory };
}

const agent = (chatId: string) => ({ actor: { kind: 'agent' as const, role: null }, cause: { kind: 'chat' as const, chatId, orchestrationId: null, taskId: null, event: 'chat.write' } });
const refusedWith = (statusCode: number) => (err: unknown) => err instanceof WorkItemError && err.statusCode === statusCode;
const sharedRefusal = (reason: string) => (err: unknown) => err instanceof SharedProjectError && err.reason === reason;
const opTypes = (daemon: FakeDaemon) => daemon.appends.flatMap((a) => a.ops.map((o) => o.type));

test('sharing a project sends its items as its first ops, and a project that is not shared keeps its rules', async () => {
  const { items, shared, daemon, events, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  place('p2', {});
  const epic = items.create('p1', { title: 'Epic', type: 'epic' });
  const child = items.create('p1', { title: 'Child', epicId: epic.id, status: 'todo' });
  items.create('p1', { title: 'Shipped', status: 'done' });
  items.comment(child.id, { body: 'A note from before' });
  const local = items.create('p2', { title: 'Stays local' });

  await assert.rejects(shared.share('p2', {}), sharedRefusal('no-remote'));
  await assert.rejects(shared.share('p1', { remote: 'upstream' }), sharedRefusal('no-such-remote'));
  const view = await shared.share('p1', {});
  await settle();
  assert.equal(view.role, 'owner');
  assert.equal(view.remote, 'https://github.com/acme/board.git');
  assert.equal(view.items, 3);
  assert.deepEqual(opTypes(daemon), ['item.create', 'item.create', 'item.create', 'item.set', 'item.comment']);
  const created = daemon.appends[0]?.ops ?? [];
  assert.deepEqual(
    created.map((o) => (o.type === 'item.create' ? o.fields?.title : null)),
    ['Epic', 'Child', 'Shipped'],
    'in board order, so each lands at the end of its column in the same order',
  );
  assert.ok(events.some((e) => e.type === 'mesh.project' && e.change === 'shared'));
  await assert.rejects(shared.share('p1', {}), sharedRefusal('already-shared'));

  // The rows follow the projection, and nothing was sent back
  const appended = daemon.appends.length;
  await settle();
  assert.equal(daemon.appends.length, appended);
  assert.equal(items.find(child.id)?.epicId, epic.id);
  assert.equal(items.comments(child.id).length, 1, 'the comment is not doubled when the projection is read back');

  // The project that is not shared: no op, no assignees, removable
  assert.equal(shared.policy('p2'), null);
  assert.throws(() => items.update(local.id, { assignees: [ANA] }), refusedWith(400));
  items.update(local.id, { title: 'Still local' });
  await settle();
  assert.equal(daemon.appends.length, appended);
  items.remove(local.id);
  assert.throws(() => items.remove(child.id), refusedWith(409), "a shared item is moved to Done, not deleted");
});

test('a local edit becomes an op, tagged with the chat when an agent made it, and only a person sets Done', async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  const item = items.create('p1', { title: 'Write the docs', status: 'todo' });
  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.appends.length = 0;

  items.update(item.id, { title: 'Write the shared docs' });
  await settle();
  assert.deepEqual(daemon.appends.at(-1), { project: meshProject, ops: [{ type: 'item.set', item: daemon.projects.get(meshProject)?.items[0]?.id, field: 'title', value: 'Write the shared docs' }] });

  items.update(item.id, { priority: 'high' }, agent('chat-1'));
  await settle();
  assert.equal(daemon.appends.at(-1)?.chat, 'chat-1', "an agent's write is tagged with its chat");

  // Done: refused to an agent before anything is written or sent
  const sent = daemon.appends.length;
  assert.throws(() => items.move(item.id, { status: 'done' }, agent('chat-1')), refusedWith(403));
  assert.throws(() => items.create('p1', { title: 'Done already', status: 'done' }, agent('chat-1')), refusedWith(403));
  assert.equal(items.find(item.id)?.status, 'todo');
  await settle();
  assert.equal(daemon.appends.length, sent);
  items.move(item.id, { status: 'in_progress' }, agent('chat-1'));
  items.move(item.id, { status: 'done' });
  await settle();
  const moves = daemon.appends.slice(sent).map((a) => [a.ops[0]?.type, a.ops[0]?.type === 'item.move' ? a.ops[0].status : null, a.chat ?? null]);
  assert.deepEqual(moves, [
    ['item.move', 'in_progress', 'chat-1'],
    ['item.move', 'done', null],
  ]);

  // Comments, criteria and assignees; an assignee is a member
  items.comment(item.id, { body: 'Looks good' });
  items.update(item.id, { acceptanceCriteria: [{ text: 'Every route documented' }] });
  assert.throws(() => items.update(item.id, { assignees: [ANA] }), refusedWith(400), 'Ana is not a member yet');
  items.update(item.id, { assignees: [ME] });
  await settle();
  const fields = daemon.appends.flatMap((a) => a.ops).flatMap((o) => (o.type === 'item.set' ? [o.field] : o.type === 'item.comment' ? ['comment'] : []));
  assert.ok(fields.includes('comment') && fields.includes('criteria') && fields.includes('assignees'), fields.join(', '));
  assert.deepEqual(items.find(item.id)?.assignees, [{ kind: 'person', person: ME }]);
});

test("other members' ops update the rows with the usual events, recorded as theirs, and are not sent back", async () => {
  const { items, shared, daemon, events, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setRole(meshProject, ANA, 'member');
  await settle();
  daemon.appends.length = 0;
  events.length = 0;

  const remote = daemon.remote(meshProject, { type: 'item.create', fields: { title: 'From Ana', status: 'todo', priority: 'urgent', labels: ['api'], assignees: [ANA, 'not-a-person'], criteria: [{ text: 'Converges', checked: true }, { nope: 1 }] } });
  assert.ok(remote);
  await settle();
  const row = items.list({ projectId: 'p1' }).find((i) => i.title === 'From Ana');
  assert.ok(row, 'the item is a row of the board');
  assert.equal(row.priority, 'urgent');
  assert.deepEqual(row.labels, ['api']);
  assert.deepEqual(row.assignees, [{ kind: 'person', person: ANA }], 'what is not a person id is dropped');
  assert.deepEqual(row.acceptanceCriteria.map((c) => [c.text, c.checked]), [['Converges', true]]);
  assert.ok(events.some((e) => e.type === 'workitem.created' && e.itemId === row.id));
  assert.deepEqual(items.history(row.id)[0]?.actor, { kind: 'person', role: null, person: ANA });

  daemon.remote(meshProject, { type: 'item.set', item: remote, field: 'title', value: 'From Ana, renamed' });
  daemon.remote(meshProject, { type: 'item.move', item: remote, status: 'in_review' }, { person: ANA, device: ANA_DEVICE, chat: 'her-chat' });
  daemon.remote(meshProject, { type: 'item.comment', item: remote, text: 'Done on my side' });
  await settle();
  const after = items.get(row.id);
  assert.equal(after.title, 'From Ana, renamed');
  assert.equal(after.status, 'in_review');
  assert.equal(after.comments.at(-1)?.body, 'Done on my side');
  assert.deepEqual(after.comments.at(-1)?.author, { kind: 'person', role: null, person: ANA });
  assert.ok(events.some((e) => e.type === 'workitem.moved' && e.itemId === row.id && e.status === 'in_review'));
  assert.ok(events.some((e) => e.type === 'workitem.updated' && e.itemId === row.id && e.changes.includes('title')));
  assert.ok(events.some((e) => e.type === 'mesh.project' && e.change === 'board'));
  assert.deepEqual(daemon.appends, [], 'nothing taken from the log is sent back');

  // A value the person sets locally goes out; the next read keeps it
  items.update(row.id, { title: 'Mine now' });
  await settle();
  assert.equal(daemon.appends.length, 1);
  assert.equal(items.find(row.id)?.title, 'Mine now');
});

test("each field a read writes is recorded as the member whose write it holds, not as the item's newest writer", async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setRole(meshProject, ANA, 'member');
  const remote = daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Ship it', status: 'todo' } });
  assert.ok(remote);
  await settle();
  const row = items.list({ projectId: 'p1' }).find((i) => i.title === 'Ship it');
  assert.ok(row);

  // Both edit at once: Ana's priority is older in the log than the title this person wrote here, and
  // reaches this device after it, so the read finds a newer write of this person's on the item
  daemon.remote(meshProject, { type: 'item.set', item: remote, field: 'priority', value: 'high' });
  items.update(row.id, { title: 'Ship it (mine)' });
  // And on another device of this person's, after Ana's move: one read writes both
  daemon.remote(meshProject, { type: 'item.move', item: remote, status: 'in_progress' });
  daemon.remote(meshProject, { type: 'item.set', item: remote, field: 'description', value: 'From my laptop' }, { person: ME, device: 'f'.repeat(64), chat: null });
  await settle();
  const after = items.get(row.id);
  assert.equal(after.priority, 'high');
  assert.equal(after.status, 'in_progress');
  assert.equal(after.description, 'From my laptop');
  const actorOf = (change: string) => after.history.find((h) => h.change === change)?.actor;
  assert.deepEqual(actorOf('priority'), { kind: 'person', role: null, person: ANA }, "the priority is Ana's");
  assert.deepEqual(actorOf('status'), { kind: 'person', role: null, person: ANA }, "the move is Ana's");
  assert.deepEqual(actorOf('description'), { kind: 'person', role: null }, "the description is this person's");
});

test('a viewer, a person the owner removed, and a mesh that is not running cannot write the shared board', async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  const item = items.create('p1', { title: 'Shared' });
  await shared.share('p1', {});
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setRole(meshProject, ME, 'viewer');
  await settle();
  assert.throws(() => items.create('p1', { title: 'No' }), refusedWith(403));
  assert.throws(() => items.update(item.id, { title: 'No' }), refusedWith(403));
  assert.throws(() => items.comment(item.id, { body: 'No' }), refusedWith(403));
  daemon.setRole(meshProject, ME, null);
  await settle();
  assert.throws(() => items.move(item.id, { status: 'todo' }), refusedWith(403));
  daemon.setRole(meshProject, ME, 'member');
  await settle();
  daemon.status.availability = 'stopped';
  assert.throws(() => items.update(item.id, { title: 'No' }), refusedWith(503));
  daemon.status.availability = 'running';
  items.update(item.id, { title: 'Yes' });
});

test('joining maps the shared project onto the checkout of the same repository, or says why it cannot', async () => {
  const { items, shared, daemon, events, place, settle } = setup();
  place('mine', { origin: 'https://github.com/Acme/Board' });
  place('fork', { origin: 'https://github.com/someone/board.git', upstream: 'https://github.com/acme/board.git' });
  place('other', { origin: 'https://github.com/acme/elsewhere.git' });
  const own = items.create('mine', { title: 'My own item' });
  // The owner's project, as the daemon holds it once Ana's ticket names it
  const meshProject = daemon.nextId();
  daemon.projects.set(meshProject, {
    id: meshProject,
    name: 'Board',
    owner: ANA,
    remote: 'https://github.com/acme/board.git',
    members: [{ person: ANA, name: 'Ana', role: 'owner', addedMs: 1, removedMs: null, devices: [] }],
    head: meshProject,
    items: [],
    seq: 0,
  });
  daemon.remote(meshProject, { type: 'item.create', fields: { title: "Ana's item", status: 'todo' } });
  const ticket = (over: Partial<MeshProjectTicket> = {}): string => {
    const text = `claudio-invite:1:${String(daemon.tickets.size)}`;
    daemon.tickets.set(text, { project: meshProject, name: 'Board', owner: ANA, ownerName: 'Ana', invitee: ME, inviteeName: 'Jose', role: 'member', remote: 'https://github.com/acme/board.git', issuedMs: 1, expiresMs: Date.now() + 60_000, expired: false, forMe: true, joined: false, ...over });
    return text;
  };

  const read = await shared.inspect({ ticket: ticket() });
  assert.deepEqual(read.checkouts.map((c) => c.projectId).sort(), ['fork', 'mine'], 'the same host and path, whatever the case on GitHub, and an upstream remote');
  assert.equal(read.joinedAs, null);
  await assert.rejects(shared.join({ ticket: ticket() }), sharedRefusal('ambiguous-checkout'));
  await assert.rejects(shared.join({ ticket: ticket(), projectId: 'other' }), sharedRefusal('not-a-checkout'));
  await assert.rejects(shared.join({ ticket: ticket({ remote: 'https://github.com/acme/nowhere.git' }) }), sharedRefusal('no-checkout'));
  await assert.rejects(shared.join({ ticket: ticket({ forMe: false, inviteeName: 'Bea' }) }), sharedRefusal('not-invitee'));
  await assert.rejects(shared.join({ ticket: ticket({ expired: true }) }), sharedRefusal('ticket-expired'));
  await assert.rejects(shared.join({ ticket: 'claudio-invite:1:nope' }), (err: unknown) => err instanceof MeshError && err.reason === 'bad-ticket');

  const joined = await shared.join({ ticket: ticket(), projectId: 'mine' });
  await settle();
  assert.equal(joined.shared.projectId, 'mine');
  assert.equal(joined.shared.role, 'member');
  assert.equal(joined.itemsShared, 1, "the local project's own item joins the shared board");
  assert.equal(daemon.projects.get(meshProject)?.remote, 'https://github.com/Acme/Board', "the daemon pushes with this checkout's URL");
  assert.deepEqual(items.list({ projectId: 'mine' }).map((i) => i.title).sort(), ["Ana's item", 'My own item']);
  assert.ok(daemon.appends.some((a) => a.ops.some((o) => o.type === 'item.create' && o.fields?.title === own.title)));
  assert.ok(events.some((e) => e.type === 'mesh.project' && e.change === 'joined' && e.projectId === 'mine'));
  await assert.rejects(shared.join({ ticket: ticket(), projectId: 'fork' }), sharedRefusal('already-joined'));
  assert.equal((await shared.inspect({ ticket: ticket() })).joinedAs, 'mine');

  // Leaving: the daemon lets go, the items stay as the project's own, and no op goes out any more
  const view = await shared.leave('mine');
  assert.equal(view.shared, null);
  assert.equal(shared.policy('mine'), null);
  assert.equal(items.list({ projectId: 'mine' }).length, 2);
  const sent = daemon.appends.length;
  items.update(own.id, { title: 'Mine alone' });
  await settle();
  assert.equal(daemon.appends.length, sent);
  await assert.rejects(shared.leave('mine'), sharedRefusal('not-shared'));
});

test("the owner's own person gets a ticket for their other devices: no name or role asked, no invite row, no membership change", async () => {
  const { db, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  await settle();
  const project = daemon.projects.get(shared.meshProjectOf('p1') ?? '');
  assert.ok(project);
  const head = project.head;
  await assert.rejects(shared.invite('p1', { person: ME, role: 'member' }), sharedRefusal('bad-request'), 'the owner\'s devices join as the owner');
  const invite = await shared.invite('p1', { person: ME.toUpperCase() });
  assert.match(invite.ticket, /^ticket-secret-/);
  assert.deepEqual([invite.person, invite.name, invite.role], [ME, 'Jose', 'owner']);
  assert.equal(project.head, head, 'the membership chain is untouched');
  assert.deepEqual(project.members.map((m) => [m.person, m.role]), [[ME, 'owner']]);
  assert.equal(db.connection.prepare('SELECT * FROM mesh_invites').all().length, 0, 'no pending invite to list or take back');
  assert.deepEqual((await shared.invites('p1')).invites, []);
  // A member's invite still needs a name
  await assert.rejects(shared.invite('p1', { person: ANA }), sharedRefusal('bad-request'));
});

const FIRST_DEVICE = 'f'.repeat(64);
const FIRST = { person: ME, device: FIRST_DEVICE, chat: null };

/** The owner's project as this device's daemon holds it right after joining with the owner's ticket: the chain, no op yet */
function ownProject(daemon: FakeDaemon): { meshProject: string; ticket: string } {
  const meshProject = daemon.nextId();
  daemon.projects.set(meshProject, {
    id: meshProject,
    name: 'Board',
    owner: ME,
    remote: 'https://github.com/acme/board.git',
    members: [{ person: ME, name: 'Jose', role: 'owner', addedMs: 1, removedMs: null, devices: [{ device: FIRST_DEVICE, name: 'A', seq: 3 }, { device: DEVICE, name: 'B', seq: 1 }] }],
    head: meshProject,
    items: [],
    seq: 0,
  });
  const ticket = `claudio-invite:1:own-${meshProject}`;
  daemon.tickets.set(ticket, { project: meshProject, name: 'Board', owner: ME, ownerName: 'Jose', invitee: ME, inviteeName: 'Jose', role: 'owner', remote: 'https://github.com/acme/board.git', issuedMs: 1, expiresMs: Date.now() + 60_000, expired: false, forMe: true, joined: false });
  return { meshProject, ticket };
}

/** Rows made now are older than a link made after it, to the millisecond */
const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 5));

test("the owner's other device joins with the owner's ticket and pairs its own items with the shared ones once they arrived, instead of doubling the board", async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('mine', { origin: 'https://github.com/acme/board.git' });
  // This device's board: the same items as the first device's, and one of its own
  const ship = items.create('mine', { title: 'Ship it', description: 'Before Friday', status: 'todo' });
  const docs = items.create('mine', { title: 'Write the docs', status: 'backlog' });
  items.comment(docs.id, { body: 'Start with the API' });
  const own = items.create('mine', { title: 'Only on this device', status: 'todo' });
  await tick();
  const { meshProject, ticket } = ownProject(daemon);

  const read = await shared.inspect({ ticket });
  assert.equal(read.role, 'owner');
  const joined = await shared.join({ ticket });
  await settle();
  assert.equal(joined.shared.role, 'owner');
  assert.equal(joined.itemsShared, 0, "the owner's board is shared already, from the device that shared it");
  assert.deepEqual(opTypes(daemon), [], 'nothing of this board is sent when it joins');
  assert.deepEqual(daemon.projects.get(meshProject)?.members.map((m) => m.person), [ME], 'no second membership');

  // The first device's ops arrive, changed there after this device's copies: the same items are paired
  // with this device's rows, which take the shared values, and are not written twice
  const later = Date.now() + 60_000;
  const shipped = daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Ship it', description: 'Before Friday', status: 'in_progress' } }, FIRST, later);
  const written = daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Write the docs', description: '', status: 'backlog' } }, FIRST, later);
  assert.ok(shipped && written);
  daemon.remote(meshProject, { type: 'item.comment', item: written, text: 'Start with the API' }, FIRST);
  daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'From the first device', status: 'todo' } }, FIRST);
  await settle();
  const board = items.list({ projectId: 'mine' });
  assert.deepEqual(board.map((i) => i.title).sort(), ['From the first device', 'Only on this device', 'Ship it', 'Write the docs']);
  assert.equal(items.find(ship.id)?.sharedId, shipped, 'the row this device had is the shared item now');
  assert.equal(items.find(ship.id)?.status, 'in_progress', 'with the shared values, which are newer');
  assert.ok(
    items.history(ship.id).some((h) => JSON.stringify(h).includes('todo')),
    "and this copy's own value kept in the item's history",
  );
  assert.equal(items.find(docs.id)?.sharedId, written);
  assert.equal(items.comments(docs.id).length, 1, 'its comment is not doubled');
  assert.equal(daemon.projects.get(meshProject)?.items.length, 3, 'the shared board holds each item once');
  assert.deepEqual(opTypes(daemon), [], 'and this device sent nothing back');

  // The item only this device had is shared once the person works on it
  items.update(own.id, { title: 'Only on this device, now shared' });
  await settle();
  assert.deepEqual(opTypes(daemon), ['item.create']);
  assert.equal(daemon.projects.get(meshProject)?.items.length, 4);
  // An item made after joining is never paired with another: it is sent as its own
  items.create('mine', { title: 'From the first device', status: 'todo' });
  await settle();
  assert.equal(daemon.projects.get(meshProject)?.items.length, 5);
});

test("an owner's device that joined holds back writes of the rows it had until the owner's board arrives, then sends each once", async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('mine', { origin: 'https://github.com/acme/board.git' });
  const release = items.createMilestone('mine', { name: 'Release' });
  const ship = items.create('mine', { title: 'Ship it', status: 'todo', milestoneId: release.id });
  const epic = items.create('mine', { title: 'Docs', type: 'epic' });
  await tick();
  const { meshProject, ticket } = ownProject(daemon);
  await shared.join({ ticket });
  await settle();

  // The device that shared the project is off for days: the person works on the old rows meanwhile
  items.update(ship.id, { priority: 'high' });
  items.move(ship.id, { status: 'in_progress' });
  items.comment(ship.id, { body: 'Started on this laptop' });
  items.updateMilestone(release.id, { description: 'The spring one' });
  const fresh = items.create('mine', { title: 'Fresh', milestoneId: release.id });
  const child = items.create('mine', { title: 'A page', epicId: epic.id });
  const alone = items.create('mine', { title: 'Nothing old in it' });
  for (let i = 0; i < 5; i += 1) await settle();
  // What the person sees: every write taken on this device, the old rows and what names them not on the
  // shared board yet, and nothing sent that would be a second copy once the board arrives
  assert.equal(shared.policy('mine')?.refusal, null, 'the board is written, not refused');
  assert.equal(items.find(ship.id)?.priority, 'high');
  assert.equal(items.find(ship.id)?.status, 'in_progress');
  for (const id of [ship.id, fresh.id, child.id]) assert.equal(items.find(id)?.sharedId ?? null, null);
  assert.ok(items.find(alone.id)?.sharedId, 'an item that names nothing old goes out at once');
  assert.deepEqual(opTypes(daemon), ['item.create'], 'only that one');
  assert.equal(daemon.projects.get(meshProject)?.milestones?.length ?? 0, 0, 'no second milestone');

  // The board arrives: the first device's item, older than this device's edits, and its milestone
  daemon.remote(meshProject, { type: 'milestone.create', fields: { name: 'Release', description: '', state: 'open' } }, FIRST);
  const sharedRelease = daemon.projects.get(meshProject)?.milestones?.[0]?.id;
  const shipped = daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Ship it', description: '', status: 'todo', milestone: sharedRelease } }, FIRST);
  const docs = daemon.remote(meshProject, { type: 'item.create', fields: { type: 'epic', title: 'Docs', description: '', status: 'backlog' } }, FIRST);
  await settle();
  await settle();
  const project = daemon.projects.get(meshProject);
  assert.ok(project && shipped && docs && sharedRelease);
  const titles = project.items.map((i) => String(i.fields.title)).sort();
  assert.deepEqual(titles, ['A page', 'Docs', 'Fresh', 'Nothing old in it', 'Ship it'], 'each item once on the shared board');
  assert.equal(project.milestones?.length, 1, 'one milestone, the shared one');
  assert.equal(items.find(ship.id)?.sharedId, shipped);
  const shippedNow = project.items.find((i) => i.id === shipped);
  assert.equal(shippedNow?.fields.priority, 'high', "this device's newer edit went out to the paired item");
  assert.equal(shippedNow?.fields.status, 'in_progress');
  assert.deepEqual(shippedNow?.comments.map((c) => c.text), ['Started on this laptop'], 'its comment once');
  assert.equal(project.milestones?.[0]?.fields.description, 'The spring one', 'the milestone edit, held, went out to the shared one');
  assert.equal(project.items.find((i) => i.fields.title === 'Fresh')?.fields.milestone, sharedRelease, 'the new item names the shared milestone');
  assert.equal(project.items.find((i) => i.fields.title === 'A page')?.fields.epic, docs, 'and the paired epic');
  assert.equal(items.list({ projectId: 'mine' }).length, 5, 'and no row doubled here');

  // The pairing ran once: an edit now goes straight out, and nothing is held any more
  const sent = daemon.appends.length;
  items.update(ship.id, { priority: 'low' });
  await settle();
  assert.equal(daemon.appends.length, sent + 1);
});

test("pairing takes only the owner's items from before joining, once, and identical rows stay apart rather than swap", async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('mine', { origin: 'https://github.com/acme/board.git' });
  const fix = items.create('mine', { title: 'Fix tests' });
  const twinA = items.create('mine', { title: 'Twin' });
  const twinB = items.create('mine', { title: 'Twin' });
  const done = items.create('mine', { title: 'Done here', status: 'todo' });
  items.update(done.id, { acceptanceCriteria: [{ text: 'Works' }] });
  await tick();
  const { meshProject, ticket } = ownProject(daemon);
  daemon.setRole(meshProject, ANA, 'member');
  await shared.join({ ticket });
  await settle();
  // Another member writes an item like a private row before the owner's board arrives: never paired
  daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Fix tests', description: '', status: 'backlog' } });
  await settle();
  assert.equal(items.find(fix.id)?.sharedId ?? null, null, "another member's item takes no row");
  // The owner's board, with two items like the two twin rows, and an older copy of the one done here
  daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Twin', description: '', status: 'backlog' } }, FIRST);
  daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Twin', description: '', status: 'backlog' } }, FIRST);
  const doneShared = daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Done here', description: '', status: 'todo', criteria: [{ text: 'Works', checked: false }] } }, FIRST);
  assert.ok(doneShared);
  await tick();
  // This device's copy changed after the first device's: it wins, as the log's last writer would
  items.move(done.id, { status: 'in_review' });
  await settle();
  await settle();
  assert.equal(items.find(twinA.id)?.sharedId ?? null, null, 'two identical rows and two identical items: none paired');
  assert.equal(items.find(twinB.id)?.sharedId ?? null, null);
  assert.equal(items.find(done.id)?.sharedId, doneShared);
  assert.equal(daemon.projects.get(meshProject)?.items.find((i) => i.id === doneShared)?.fields.status, 'in_review', "this copy's newer status went out");
  assert.equal(items.find(done.id)?.status, 'in_review', 'and stayed here');

  // Once paired, never again: a later item of the owner's like the private row takes nothing either
  daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Fix tests', description: '', status: 'backlog' } }, FIRST);
  await settle();
  assert.equal(items.find(fix.id)?.sharedId ?? null, null);
  // And the other member's item going away removes its own row, never the private one
  const anaRow = items.list({ projectId: 'mine' }).find((i) => i.title === 'Fix tests' && i.id !== fix.id && i.sharedId);
  assert.ok(anaRow);
  const p = daemon.projects.get(meshProject);
  assert.ok(p);
  p.items = p.items.filter((i) => i.createdBy.person !== ANA);
  daemon.remote(meshProject, { type: 'post', text: 'nudge' } as MeshProjectAppend, FIRST);
  await settle();
  assert.ok(items.find(fix.id), 'the private row stays');
});

test("a member's device pairs nothing: a first send that failed partway leaves its rows local, and a later item takes none", async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('mine', { origin: 'https://github.com/acme/board.git' });
  const first = items.create('mine', { title: 'Sent' });
  const second = items.create('mine', { title: 'Not sent' });
  await tick();
  const meshProject = daemon.nextId();
  daemon.projects.set(meshProject, { id: meshProject, name: 'Board', owner: ANA, remote: 'https://github.com/acme/board.git', members: [{ person: ANA, name: 'Ana', role: 'owner', addedMs: 1, removedMs: null, devices: [{ device: ANA_DEVICE, name: 'Ana', seq: 1 }] }], head: meshProject, items: [], seq: 0 });
  const ticket = 'claudio-invite:1:member';
  daemon.tickets.set(ticket, { project: meshProject, name: 'Board', owner: ANA, ownerName: 'Ana', invitee: ME, inviteeName: 'Jose', role: 'member', remote: 'https://github.com/acme/board.git', issuedMs: 1, expiresMs: Date.now() + 60_000, expired: false, forMe: true, joined: false });
  // The first send goes out partway: the daemon takes the first create and the rest never reaches it
  const service = daemon.projectService();
  const real = service.project;
  let appends = 0;
  daemon.projectService = () => ({
    project: (method, params) => {
      if (method !== 'project.append') return real(method, params);
      appends += 1;
      if (appends > 1) return Promise.reject(new MeshError('unavailable', 'the daemon went away'));
      const ops = (params as { ops: MeshProjectAppend[] }).ops;
      return real(method, { ...(params as object), ops: ops.slice(0, 1) } as typeof params);
    },
  });
  await shared.join({ ticket });
  daemon.projectService = () => service;
  await settle();
  assert.ok(items.find(first.id)?.sharedId, 'the first create went out');
  assert.equal(items.find(second.id)?.sharedId ?? null, null);
  // Ana writes an item like the unsent row: it arrives as hers, beside it
  daemon.remote(meshProject, { type: 'item.create', fields: { type: 'task', title: 'Not sent', description: '', status: 'backlog' } });
  await settle();
  assert.equal(items.find(second.id)?.sharedId ?? null, null, "a member's row is never taken by another's item");
  assert.equal(items.list({ projectId: 'mine' }).filter((i) => i.title === 'Not sent').length, 2);
});

test("an owner's device that joined leaves on its own; the owner's device that holds the person key, or the last one, does not", async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('mine', { origin: 'https://github.com/acme/board.git' });
  items.create('mine', { title: 'Mine' });
  await tick();
  const { meshProject, ticket } = ownProject(daemon);
  await shared.join({ ticket });
  await settle();
  // A device with the person key keeps today's refusal, before anything is asked of the daemon
  daemon.status.identity = { ...(daemon.status.identity ?? { state: 'enrolled', person: ME }), holdsPersonKey: true };
  await assert.rejects(shared.leave('mine'), sharedRefusal('owner'));
  daemon.status.identity = { ...daemon.status.identity, holdsPersonKey: false };
  // The daemon's word: with no other device of the owner in the project it is the last one
  const p = daemon.projects.get(meshProject);
  assert.ok(p);
  const devices = p.members[0]?.devices ?? [];
  const [member] = p.members;
  assert.ok(member);
  member.devices = devices.filter((d) => d.device === DEVICE);
  await assert.rejects(shared.leave('mine'), sharedRefusal('owner'));
  assert.equal(shared.isShared('mine'), true);
  member.devices = devices;
  const head = p.head;
  const view = await shared.leave('mine');
  assert.equal(view.shared, null);
  assert.equal(p.head, head, 'the membership is untouched');
  assert.equal(items.list({ projectId: 'mine' }).length, 1, 'the rows stay, this project\'s own');
});

test('an invite this version cannot read asks to update this device', async () => {
  const { shared, daemon } = setup();
  const service = daemon.projectService();
  daemon.projectService = () => ({
    project: (method, params) => (method === 'project.ticket' ? Promise.reject(new MeshError('bad-answer', 'the mesh daemon answered project.ticket with a value of the wrong shape')) : service.project(method, params)),
  });
  await assert.rejects(shared.inspect({ ticket: 'claudio-invite:1:future' }), sharedRefusal('update-needed'));
  await assert.rejects(shared.join({ ticket: 'claudio-invite:1:future' }), sharedRefusal('update-needed'));
});

test('the owner does not leave, and only the owner changes membership', async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  items.create('p1', { title: 'One' });
  await shared.share('p1', {});
  await settle();
  await assert.rejects(shared.leave('p1'), sharedRefusal('owner'));
  await assert.rejects(shared.invite('p1', { person: 'nope', name: 'Ana' }), sharedRefusal('bad-request'));
  await assert.rejects(shared.invite('p1', { person: ANA, name: 'Ana', role: 'owner' }), sharedRefusal('bad-request'));
  await assert.rejects(shared.setRole('p1', ANA, { role: 'admin' }), sharedRefusal('bad-request'));
  await assert.rejects(shared.invite('p2', { person: ANA, name: 'Ana' }), sharedRefusal('not-shared'));
  assert.equal(daemon.projects.size, 1, 'the owner still holds the shared project');
});

test("the owner's pending invites never hold the ticket, and a revoked invite removes the invitee from the chain", async () => {
  const { db, shared, daemon, place, settle } = setup();
  const CARL = 'c'.repeat(64);
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  await settle();
  const meshProject = shared.meshProjectOf('p1') ?? '';
  const project = daemon.projects.get(meshProject);
  assert.ok(project);
  const { ticket } = await shared.invite('p1', { person: ANA, name: 'Ana' });
  await shared.invite('p1', { person: CARL, name: 'Carl', role: 'viewer' });
  assert.match(ticket, /^ticket-secret-/);

  // A ticket is a credential: it is answered once, to the invite, and kept nowhere after it
  const pending = await shared.invites('p1');
  assert.deepEqual(pending.invites.map((i) => [i.person, i.name, i.role]).sort(), [[ANA, 'Ana', 'member'], [CARL, 'Carl', 'viewer']]);
  for (const invite of pending.invites) assert.deepEqual(Object.keys(invite).sort(), ['expiresAt', 'issuedAt', 'name', 'person', 'role']);
  assert.ok(!JSON.stringify(pending).includes('ticket-secret-'), 'no ticket in the list');
  const rows = db.connection.prepare('SELECT * FROM mesh_invites').all();
  assert.equal(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes('ticket-secret-'), 'no ticket in the rows');

  // Once a device of Ana's joined, hers is no invite to take back: removing the member is
  const ana = project.members.find((m) => m.person === ANA);
  ana?.devices.push({ device: ANA_DEVICE, name: 'PC-Ana', seq: 1 });
  project.head = daemon.nextId();
  await shared.refresh('p1');
  assert.deepEqual((await shared.invites('p1')).invites.map((i) => i.person), [CARL]);
  await assert.rejects(shared.revokeInvite('p1', ANA), sharedRefusal('invite-redeemed'));

  // Revoking Carl's removes him from the chain; a second revoke, or one nobody was invited for, finds none
  await shared.revokeInvite('p1', CARL);
  assert.deepEqual(daemon.appends.at(-1)?.ops, [{ type: 'member.remove', person: CARL }]);
  assert.equal(project.members.find((m) => m.person === CARL)?.role, null);
  assert.deepEqual((await shared.invites('p1')).invites, []);
  await assert.rejects(shared.revokeInvite('p1', CARL), sharedRefusal('no-pending-invite'));
  await assert.rejects(shared.revokeInvite('p1', 'f'.repeat(64)), sharedRefusal('no-pending-invite'));
  await assert.rejects(shared.revokeInvite('p1', 'nope'), sharedRefusal('bad-request'));

  // Only the owner lists or takes back invites
  daemon.setRole(meshProject, ME, 'member');
  await settle();
  await assert.rejects(shared.invites('p1'), sharedRefusal('mesh-not-owner'));
  await assert.rejects(shared.revokeInvite('p1', ANA), sharedRefusal('mesh-not-owner'));
});

test('relations and milestones are shared both ways, and the shared id is served on the item', async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  const milestone = items.createMilestone('p1', { name: 'v1' });
  const first = items.create('p1', { title: 'First', milestoneId: milestone.id });
  const second = items.create('p1', { title: 'Second' });
  items.relate(first.id, { type: 'blocks', itemId: second.id });
  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  const p = daemon.projects.get(meshProject);
  const meshMilestone = p?.milestones?.[0];
  assert.deepEqual(meshMilestone?.fields, { name: 'v1', description: '', state: 'open' }, 'the milestone goes before the items that name it');
  const meshFirst = p?.items.find((i) => i.fields.title === 'First');
  const meshSecond = p?.items.find((i) => i.fields.title === 'Second');
  assert.ok(meshFirst && meshSecond && meshMilestone);
  assert.equal(meshFirst.fields.milestone, meshMilestone.id);
  assert.deepEqual(meshFirst.fields.blocks, [meshSecond.id], 'what an item blocks travels as its shared ids');
  assert.equal(items.find(first.id)?.sharedId, meshFirst.id);
  assert.equal(items.find(second.id)?.relations[0]?.type, 'blocked_by');

  // A local edit of the milestone and a relation removed go out as ops
  daemon.appends.length = 0;
  items.updateMilestone(milestone.id, { state: 'closed' });
  items.unrelate(first.id, second.id);
  await settle();
  const sets = daemon.appends.flatMap((a) => a.ops).map((o) => (o.type === 'milestone.set' || o.type === 'item.set' ? [o.type, o.field, o.value] : [o.type]));
  assert.deepEqual(sets, [
    ['milestone.set', 'state', 'closed'],
    ['item.set', 'blocks', []],
  ]);
  assert.throws(() => items.deleteMilestone(milestone.id), refusedWith(409), 'the shared log has no deletion: a milestone is closed');

  // Ana's milestone and relation come into the rows
  daemon.setRole(meshProject, ANA, 'member');
  const id = daemon.nextId();
  (p.milestones ??= []).push({ id, fields: { name: 'v2', description: 'Next', state: 'open' }, createdBy: { person: ANA, device: ANA_DEVICE, chat: null }, createdMs: 1, updatedMs: 1 });
  daemon.remote(meshProject, { type: 'item.set', item: meshSecond.id, field: 'milestone', value: id });
  daemon.remote(meshProject, { type: 'item.set', item: meshSecond.id, field: 'blocks', value: [meshFirst.id] });
  await settle();
  const v2 = items.milestones('p1').find((m) => m.name === 'v2');
  assert.equal(v2?.description, 'Next');
  assert.equal(items.find(second.id)?.milestoneId, v2?.id);
  assert.deepEqual(items.find(second.id)?.relations.map((r) => [r.type, r.item.id]), [['blocks', first.id]]);
  assert.deepEqual(items.find(first.id)?.relations.map((r) => [r.type, r.item.id]), [['blocked_by', second.id]]);
  // A cycle two members made at once: the edge that would close it is left out
  daemon.remote(meshProject, { type: 'item.set', item: meshFirst.id, field: 'blocks', value: [meshSecond.id] });
  await settle();
  assert.deepEqual(items.find(first.id)?.relations.map((r) => r.type), ['blocked_by']);
});

test('the single assignee folds into the list: in a shared project a person is a member by id, and roles stay on the device', async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  place('p2', {});
  // A project that is not shared takes the person and roles, never a member's id
  const local = items.create('p2', { title: 'Mine', assignee: { kind: 'person' } });
  assert.deepEqual(local.assignees, [{ kind: 'person' }]);
  assert.deepEqual(local.assignee, { kind: 'person' }, 'the single assignee reads as the first of the list');
  assert.deepEqual(items.update(local.id, { assignees: [{ kind: 'person' }, { kind: 'role', role: 'qa' }] }).assignees, [{ kind: 'person' }, { kind: 'role', role: 'qa' }]);
  assert.equal(items.list({ projectId: 'p2', assignee: ['role:qa'] }).length, 1);
  assert.equal(items.list({ projectId: 'p2', assignee: ['person'] }).length, 1);
  assert.equal(items.list({ projectId: 'p2', assignee: ['none'] }).length, 0);
  assert.deepEqual(items.update(local.id, { assignee: null }).assignees, [], 'the deprecated single assignee replaces the whole list');
  assert.throws(() => items.update(local.id, { assignees: [{ kind: 'person', person: ANA }] }), refusedWith(400));

  const item = items.create('p1', { title: 'Shared', assignee: { kind: 'person' } });
  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  const meshItem = daemon.projects.get(meshProject)?.items[0];
  assert.ok(meshItem);
  assert.deepEqual(meshItem.fields.assignees, [ME], 'this person, by their id');
  assert.deepEqual(items.find(item.id)?.assignees, [{ kind: 'person', person: ME }]);

  daemon.setRole(meshProject, ANA, 'member');
  await settle();
  daemon.appends.length = 0;
  items.update(item.id, { assignees: [{ kind: 'person' }, ANA, { kind: 'role', role: 'qa' }] });
  await settle();
  assert.deepEqual(daemon.appends.flatMap((a) => a.ops), [{ type: 'item.set', item: meshItem.id, field: 'assignees', value: [ME, ANA] }], 'the role is not shared');
  assert.equal(items.list({ projectId: 'p1', assignee: [`person:${ANA}`] }).length, 1);
  daemon.remote(meshProject, { type: 'item.set', item: meshItem.id, field: 'assignees', value: [ANA] });
  await settle();
  assert.deepEqual(items.find(item.id)?.assignees, [{ kind: 'person', person: ANA }, { kind: 'role', role: 'qa' }], "the members follow the log, and this device's role stays");
});

test('an approval rule that asks for more approvals than people who may approve is refused before it is signed', async () => {
  const { shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  await settle();
  const approvalOps = () => daemon.appends.flatMap((a) => a.ops).filter((o) => o.type === 'project.approval');

  // The owner alone: one approval is all a rule can ask for
  await assert.rejects(shared.setApproval('p1', { approvers: 'members', required: 2 }), sharedRefusal('unmeetable-rule'));
  // Ana and a viewer join; a viewer never approves, so two people may
  daemon.setRole(meshProject, ANA, 'member');
  daemon.setRole(meshProject, 'c'.repeat(64), 'viewer');
  await settle();
  await assert.rejects(shared.setApproval('p1', { approvers: 'members', required: 3 }), sharedRefusal('unmeetable-rule'), 'two members, three approvals: the run of 2026-12-20');
  await assert.rejects(shared.setApproval('p1', { approvers: 'owner', required: 2 }), sharedRefusal('unmeetable-rule'));
  await assert.rejects(shared.setApproval('p1', { approvers: 'people', people: ['c'.repeat(64)], required: 2 }), sharedRefusal('unmeetable-rule'), 'the viewer named does not count');
  assert.deepEqual(approvalOps(), [], 'nothing refused reached the log');

  assert.equal((await shared.setApproval('p1', { approvers: 'members', required: 2 })).rule.required, 2);
  assert.equal((await shared.setApproval('p1', { approvers: 'people', people: [ANA], required: 2 })).rule.required, 2);
  assert.equal(approvalOps().length, 2);
});

test("the owner's intake policy decides who creates items, and each person sets their own intake", async () => {
  const { items, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  await settle();
  assert.deepEqual((await shared.intake('p1')).policy, { create: 'members', creators: [], agents: true, arrival: 'nobody', arrivalPeople: [] });

  await assert.rejects(shared.setPolicy('p1', { create: 'people' }), sharedRefusal('bad-request'), "'people' names someone");
  await assert.rejects(shared.setPolicy('p1', { create: 'owner', arrivalPeople: [ANA] }), sharedRefusal('bad-request'));
  const set = await shared.setPolicy('p1', { create: 'members', agents: false, arrival: 'creator' });
  assert.deepEqual(set.policy, { create: 'members', creators: [], agents: false, arrival: 'creator', arrivalPeople: [] });
  assert.ok(daemon.appends.at(-1)?.ops.some((o) => o.type === 'project.policy'));
  // An agent may not create items now; the person may, and the item arrives assigned to its creator
  const sent = daemon.appends.length;
  assert.throws(() => items.create('p1', { title: 'From an agent' }, agent('chat-1')), refusedWith(403));
  assert.equal(daemon.appends.length, sent, 'refused before anything is written or sent');
  const mine = items.create('p1', { title: 'Mine' });
  await settle();
  assert.deepEqual(items.find(mine.id)?.assignees, [{ kind: 'person', person: ME }], 'assigned on arrival, as every replica applies it');

  // A project whose owner is someone else, with items from the owner only
  const p = daemon.projects.get(meshProject);
  assert.ok(p);
  p.owner = ANA;
  daemon.setPolicy(meshProject, { create: 'owner' });
  await settle();
  assert.equal((await shared.intake('p1')).mayCreate, false);
  assert.throws(() => items.create('p1', { title: 'Not mine to make' }), refusedWith(403));

  // A person's own intake: an op without a chat, and the device that acts is this one by default
  await assert.rejects(shared.setMyIntake('p1', { mode: 'agent' }), sharedRefusal('bad-request'));
  await assert.rejects(shared.setMyIntake('p1', { mode: 'flow', device: 'f'.repeat(64) }), sharedRefusal('bad-request'), 'not one of my devices');
  const intake = await shared.setMyIntake('p1', { mode: 'agent', agent: 'backend' });
  assert.deepEqual(intake.mine, { mode: 'agent', agent: 'backend', device: DEVICE, here: true });
  assert.deepEqual(daemon.appends.at(-1), { project: meshProject, ops: [{ type: 'intake', mode: 'agent', agent: 'backend' }] });
});

test('an item assigned to the person arrives once, and their intake hands it to the flow or an agent on the device it names', async () => {
  const { db, items, shared, daemon, place, settle, observe } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  const flowed: string[] = [];
  const started: Array<[string, string]> = [];
  const intake = new IntakeService({
    db,
    shared,
    items,
    observe,
    person: () => ME,
    admitToFlow: (itemId) => {
      flowed.push(itemId);
      return true;
    },
    startAgent: async (itemId, name) => {
      await Promise.resolve();
      started.push([itemId, name]);
      if (name === 'broken') throw new Error('agent-unknown');
    },
  });
  intake.start();
  await shared.share('p1', {});
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setRole(meshProject, ANA, 'member');
  await settle();
  const tick = async (): Promise<void> => {
    await settle();
    await new Promise((r) => setImmediate(r));
    await intake.settled();
  };
  const rowOf = (title: string) => items.list({ projectId: 'p1' }).find((i) => i.title === title);

  // Manual (the default): it waits in For you
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Manual', status: 'todo', assignees: [ME] } });
  await tick();
  const manual = rowOf('Manual');
  assert.ok(manual);
  assert.equal(intake.arrival(manual.id)?.outcome, 'waiting');

  // Flow: Ana's item assigned to me goes to the flow; her later move of it starts its new column's run
  await shared.setMyIntake('p1', { mode: 'flow' });
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Flow', status: 'todo', assignees: [ME] } });
  await tick();
  const flow = rowOf('Flow');
  assert.ok(flow?.sharedId);
  assert.deepEqual(flowed, [flow.id]);
  daemon.remote(meshProject, { type: 'item.move', item: flow.sharedId, status: 'in_progress' });
  await tick();
  assert.deepEqual(flowed, [flow.id, flow.id]);
  // Not assigned to me: nothing
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Hers', status: 'todo', assignees: [ANA] } });
  await tick();
  assert.equal(flowed.length, 2);

  // Agent: a chat starts as the agent, once; reassigned away, the arrival is forgotten
  await shared.setMyIntake('p1', { mode: 'agent', agent: 'backend' });
  const hers = rowOf('Hers');
  assert.ok(hers?.sharedId);
  daemon.remote(meshProject, { type: 'item.set', item: hers.sharedId, field: 'assignees', value: [ANA, ME] });
  await tick();
  assert.deepEqual(started, [[hers.id, 'backend']]);
  daemon.remote(meshProject, { type: 'item.set', item: hers.sharedId, field: 'title', value: 'Hers, renamed' });
  await tick();
  assert.equal(started.length, 1, 'an edit that is not an assignment starts nothing');
  daemon.remote(meshProject, { type: 'item.set', item: hers.sharedId, field: 'assignees', value: [ANA] });
  await tick();
  assert.equal(intake.arrival(hers.id), null, 'no longer an assignee: the arrival is forgotten');

  // Another of my devices acts: this one records it and starts nothing
  await shared.setMyIntake('p1', { mode: 'agent', agent: 'broken' });
  const p = daemon.projects.get(meshProject);
  const mine = p?.intake?.[ME];
  assert.ok(mine);
  mine.device = 'c'.repeat(64);
  daemon.remote(meshProject, { type: 'item.set', item: hers.sharedId, field: 'assignees', value: [ME] });
  await tick();
  assert.equal(intake.arrival(hers.id)?.outcome, 'elsewhere');
  assert.equal(started.length, 1);
  // A start that fails is kept with its reason
  mine.device = DEVICE;
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Broken', status: 'todo', assignees: [ME] } });
  await tick();
  const broken = rowOf('Broken');
  assert.ok(broken);
  assert.equal(intake.arrival(broken.id)?.outcome, 'failed');
  assert.match(intake.arrival(broken.id)?.detail ?? '', /agent-unknown/);
  await intake.stop();
});

// Security review of phase 3, finding 2: an agent's item assigned to its own person started the next
// agent under an `agent` intake, and that one's follow-up item the one after it, without end
test('an item an agent assigned waits for the person whatever their intake, so no agent starts another', async () => {
  const { db, items, shared, daemon, place, settle, observe } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  const started: string[] = [];
  const flowed: string[] = [];
  const intake = new IntakeService({
    db,
    shared,
    items,
    observe,
    person: () => ME,
    admitToFlow: (itemId) => {
      flowed.push(itemId);
      return true;
    },
    startAgent: async (itemId) => void started.push(itemId),
  });
  intake.start();
  await shared.share('p1', {});
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setRole(meshProject, ANA, 'member');
  await settle();
  const tick = async (): Promise<void> => {
    await settle();
    await new Promise((r) => setImmediate(r));
    await intake.settled();
  };
  const rowOf = (title: string) => items.list({ projectId: 'p1' }).find((i) => i.title === title);
  await shared.setMyIntake('p1', { mode: 'agent', agent: 'backend' });

  // This person's own agent files a follow-up assigned to them
  const own = items.create('p1', { title: 'Follow-up', status: 'todo', assignees: [{ kind: 'person' }] }, { actor: { kind: 'agent', role: 'developer' } });
  await tick();
  assert.equal(intake.arrival(own.id)?.outcome, 'waiting');
  assert.match(intake.arrival(own.id)?.detail ?? '', /an agent assigned it/);
  // Ana's agent creates one assigned to this person, and assigns another
  daemon.remote(meshProject, { type: 'item.create', fields: { title: "Her agent's", status: 'todo', assignees: [ME] } }, { person: ANA, device: ANA_DEVICE, chat: 'her-chat' });
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Hers', status: 'todo' } });
  await tick();
  const herAgents = rowOf("Her agent's");
  assert.ok(herAgents);
  assert.equal(intake.arrival(herAgents.id)?.outcome, 'waiting');
  const hers = rowOf('Hers');
  assert.ok(hers?.sharedId);
  daemon.remote(meshProject, { type: 'item.set', item: hers.sharedId, field: 'assignees', value: [ME] }, { person: ANA, device: ANA_DEVICE, chat: 'her-chat' });
  await tick();
  assert.equal(intake.arrival(hers.id)?.outcome, 'waiting');
  // Under a flow intake too
  await shared.setMyIntake('p1', { mode: 'flow' });
  const flowOwn = items.create('p1', { title: 'Flow follow-up', status: 'todo', assignees: [{ kind: 'person' }] }, { actor: { kind: 'agent', role: 'developer' } });
  await tick();
  assert.equal(intake.arrival(flowOwn.id)?.outcome, 'waiting');
  assert.deepEqual(started, []);
  assert.deepEqual(flowed, []);

  // A person's assignment still starts it: Ana herself, then this person by hand
  await shared.setMyIntake('p1', { mode: 'agent', agent: 'backend' });
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'From Ana herself', status: 'todo', assignees: [ME] } });
  await tick();
  const fromAna = rowOf('From Ana herself');
  assert.ok(fromAna);
  assert.equal(intake.arrival(fromAna.id)?.outcome, 'agent');
  const byHand = items.create('p1', { title: 'By hand', status: 'todo' });
  items.update(byHand.id, { assignees: [{ kind: 'person' }] });
  await tick();
  assert.equal(intake.arrival(byHand.id)?.outcome, 'agent');
  assert.deepEqual(started, [fromAna.id, byHand.id]);
  await intake.stop();
});

test('For you gathers, across projects shared and not, what is assigned to the person, waits for them, or mentions them, a page at a time', async () => {
  const { db, items, shared, daemon, place, settle } = setup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  place('p2', {});
  const view = (query: { limit?: unknown; cursor?: unknown } = {}) =>
    forYou(
      {
        db,
        items,
        projectName: (id) => (id === 'p1' || id === 'p2' ? `Project ${id}` : null),
        isShared: (id) => shared.isShared(id),
        person: () => ME,
        names: () => ['Jose Antonio', 'Jose'],
        approvals: () => [],
      },
      query,
    );
  // Not shared: the person, a review waiting for them, a decision
  const mine = items.create('p2', { title: 'Mine', assignee: { kind: 'person' } });
  const review = items.create('p2', { title: 'To review', status: 'in_review' });
  const waiting = items.create('p2', { title: 'Waits for approval' });
  items.setFlowState(waiting.id, { waiting: 'approval' }, { actor: { kind: 'system', role: null } });
  items.create('p2', { title: 'Done and mine', status: 'done', assignee: { kind: 'person' } });
  items.create('p2', { title: 'Someone else', assignee: { kind: 'role', role: 'qa' } });

  // Shared: assigned by id, a review of an item not assigned to me is not mine, a mention by Ana
  await shared.share('p1', {});
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setRole(meshProject, ANA, 'member');
  await settle();
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Assigned to me', status: 'todo', assignees: [ME] } });
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Her review', status: 'in_review', assignees: [ANA] } });
  const talked = daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Talked about', status: 'todo' } });
  assert.ok(talked);
  daemon.remote(meshProject, { type: 'item.comment', item: talked, text: 'What do you think, @jose?' });
  daemon.remote(meshProject, { type: 'item.comment', item: talked, text: 'Not a mention: someone@jose.example, @Josefina' });
  await settle();
  items.comment(mine.id, { body: 'Note to self, @Jose' });

  const page = view();
  const byTitle = new Map(page.entries.map((e) => [e.item?.title, e.reasons.map((r) => r.kind)]));
  assert.deepEqual(Object.fromEntries(byTitle), {
    Mine: ['assigned'],
    'To review': ['review'],
    'Waits for approval': ['decision'],
    'Assigned to me': ['assigned'],
    'Talked about': ['mention'],
  });
  const mention = page.entries.find((e) => e.item?.title === 'Talked about');
  assert.equal(mention?.shared, true);
  assert.equal(mention?.projectName, 'Project p1');
  assert.deepEqual(mention?.reasons[0]?.kind === 'mention' ? mention.reasons[0].by : null, { kind: 'person', role: null, person: ANA });
  assert.equal(page.total, 5);
  assert.deepEqual([...page.entries.map((e) => e.at)], [...page.entries.map((e) => e.at)].sort().reverse(), 'newest first');

  // Two at a time: the same entries, in the same order, and no more
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const next = view({ limit: 2, ...(cursor ? { cursor } : {}) });
    assert.ok(next.entries.length <= 2);
    seen.push(...next.entries.map((e) => e.key));
    cursor = next.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, page.entries.map((e) => e.key));
  assert.throws(() => view({ limit: 0 }), refusedWith(400));
  assert.throws(() => view({ cursor: 'not-a-cursor' }), refusedWith(400));
});

test('For you lists the proposals this person may approve, and a snooze hides an entry until its time, per person, with an undo', async () => {
  const { db, items, journal, shared, daemon, place, settle } = memorySetup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  place('p2', {});
  let me: string | null = ME;
  const view = (query: { limit?: unknown; cursor?: unknown } = {}) =>
    forYou(
      {
        db,
        items,
        projectName: (id) => (id === 'p1' || id === 'p2' ? `Project ${id}` : null),
        isShared: (id) => shared.isShared(id),
        person: () => me,
        names: () => [],
        approvals: () => journal.awaitingApproval(),
      },
      query,
    );
  const snoozing = { db, person: () => me };
  const inDays = (days: number): string => new Date(Date.now() + days * 24 * 60 * 60_000).toISOString();

  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setApproval(meshProject, { approvers: 'members', required: 2 });
  daemon.setRole(meshProject, ANA, 'member');
  const proposal = daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'decision', title: 'Use FTS5', decided: 'BM25 in SQLite', text: 'Use FTS5' } });
  const memory = daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'memory', text: 'The mesh daemon owns the log' } });
  // Not for approval: a note, an entry this person approved already, one of a project that is not shared
  daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'note', text: 'A note binds when written' } });
  const approvedByMe = daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'decision', title: 'Mine too', decided: 'x', text: 'Mine too' } });
  daemon.remote(meshProject, { type: 'entry.approve', entry: approvedByMe ?? '' }, { person: ME, device: DEVICE, chat: null });
  journal.create('p2', { kind: 'decision', text: 'Ship on Fridays' });
  const task = items.create('p2', { title: 'Mine', assignee: { kind: 'person' } });
  await settle();

  const page = view();
  const approve = page.entries.filter((e) => e.reasons.some((r) => r.kind === 'approve'));
  assert.equal(approve.length, 2, 'the decision and the memory entry, nothing else');
  const decision = approve.find((e) => e.entry?.sharedId === proposal);
  assert.ok(decision?.entry && memory);
  assert.equal(decision.item, null);
  assert.equal(decision.key, `entry:${decision.entry.id}`);
  assert.equal(decision.shared, true);
  assert.equal(decision.projectName, 'Project p1');
  assert.deepEqual(decision.reasons, [{ kind: 'approve', entryId: decision.entry.id, at: decision.entry.createdAt }]);
  assert.equal(decision.at, decision.entry.createdAt);
  assert.equal(decision.entry.mayApprove, true);
  const own = page.entries.find((e) => e.item?.id === task.id);
  assert.equal(own?.key, `item:${task.id}`);
  assert.equal(own?.entry, null);
  assert.equal(page.total, 3);
  assert.equal(page.snoozed, 0);

  // A cursor works on the key, whatever mix of items and entries the pages hold
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const next = view({ limit: 1, ...(cursor ? { cursor } : {}) });
    seen.push(...next.entries.map((e) => e.key));
    cursor = next.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, page.entries.map((e) => e.key));

  // Once someone else's approval binds it, or it is withdrawn, it is no longer for this person
  await memory_withdrawn(journal, decision.entry.id, daemon, meshProject, settle);
  assert.equal(view().entries.some((e) => e.key === decision.key), false);

  // A snooze hides the entry and counts it; a time already past, or more than 90 days away, is refused
  const { snooze, created } = snoozeForYou(snoozing, { key: `item:${task.id}`, until: inDays(1) });
  assert.equal(created, true);
  assert.equal(snooze.key, `item:${task.id}`);
  const hidden = view();
  assert.equal(hidden.entries.some((e) => e.key === `item:${task.id}`), false);
  assert.equal(hidden.snoozed, 1);
  assert.equal(hidden.total, page.total - 2, 'the snoozed item and the withdrawn decision are out of the count');
  assert.equal(snoozeForYou(snoozing, { key: `item:${task.id}`, until: inDays(2) }).created, false, 'a second snooze moves the first');
  assert.equal(view().snoozed, 1);
  for (const body of [
    null,
    [],
    { key: 'item:x' },
    { key: 'task:x', until: inDays(1) },
    { key: 'item:', until: inDays(1) },
    { key: 'item:a b', until: inDays(1) },
    { key: 5, until: inDays(1) },
    { key: 'item:x', until: 'tomorrow' },
    { key: 'item:x', until: 12 },
    { key: 'item:x', until: inDays(-1) },
    { key: 'item:x', until: inDays(91) },
  ]) {
    assert.throws(() => snoozeForYou(snoozing, body), refusedWith(400), JSON.stringify(body));
  }
  assert.equal(snoozeForYou(snoozing, { key: 'entry:gone', until: inDays(90) }).created, true, '90 days is the most');

  // Another person on this device has their own snoozes, and a device without a person keeps its own too
  me = ANA;
  assert.equal(view().snoozed, 0);
  me = null;
  snoozeForYou(snoozing, { key: `item:${task.id}`, until: inDays(1) });
  assert.equal(db.connection.prepare("SELECT COUNT(*) AS n FROM for_you_snoozes WHERE person = ''").get()?.n, 1);
  me = ME;

  // The undo, which is idempotent, and a snooze that ran out is pruned when read
  unsnoozeForYou(snoozing, `item:${task.id}`);
  unsnoozeForYou(snoozing, `item:${task.id}`);
  const back = view();
  assert.equal(back.snoozed, 0);
  assert.equal(back.entries.some((e) => e.key === `item:${task.id}`), true);
  snoozeForYou(snoozing, { key: `item:${task.id}`, until: inDays(1) }, Date.now() - 2 * 24 * 60 * 60_000);
  db.connection.prepare('UPDATE for_you_snoozes SET until = ? WHERE person = ?').run(new Date(Date.now() - 1000).toISOString(), ME);
  const expired = view();
  assert.equal(expired.snoozed, 0);
  assert.equal(expired.entries.some((e) => e.key === `item:${task.id}`), true, 'it is back once its time passed');
  assert.equal(db.connection.prepare('SELECT COUNT(*) AS n FROM for_you_snoozes WHERE person = ?').get(ME)?.n, 0, 'and the row is gone');
});

/** Withdraws the proposal through the shared memory, as a member who writes does */
async function memory_withdrawn(journal: JournalService, entryId: string, daemon: FakeDaemon, meshProject: string, settle: () => Promise<void>): Promise<void> {
  const sharedId = journal.find(entryId)?.sharedId;
  assert.ok(sharedId);
  daemon.remote(meshProject, { type: 'entry.withdraw', entry: sharedId }, { person: ANA, device: ANA_DEVICE, chat: null });
  await settle();
  assert.equal(journal.find(entryId)?.status, 'withdrawn');
}

test('joining writes the items already assigned to the person without starting anything, then new ones arrive', async () => {
  const { db, items, shared, daemon, place, settle, observe } = setup();
  place('mine', { origin: 'https://github.com/acme/board.git' });
  const started: string[] = [];
  const intake = new IntakeService({ db, shared, items, observe, person: () => ME, admitToFlow: () => true, startAgent: async (itemId) => void started.push(itemId) });
  intake.start();
  // Ana's project, where this person set an agent intake on another device and has an item assigned
  const meshProject = daemon.nextId();
  daemon.projects.set(meshProject, {
    id: meshProject,
    name: 'Board',
    owner: ANA,
    remote: 'https://github.com/acme/board.git',
    members: [{ person: ANA, name: 'Ana', role: 'owner', addedMs: 1, removedMs: null, devices: [] }],
    head: meshProject,
    items: [],
    intake: { [ME]: { mode: 'agent', agent: 'backend', device: DEVICE, atMs: 1, op: 'f'.repeat(64) } },
    seq: 0,
  });
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Waiting for me', status: 'todo', assignees: [ME] } });
  const ticket = 'claudio-invite:1:join';
  daemon.tickets.set(ticket, { project: meshProject, name: 'Board', owner: ANA, ownerName: 'Ana', invitee: ME, inviteeName: 'Jose', role: 'member', remote: 'https://github.com/acme/board.git', issuedMs: 1, expiresMs: Date.now() + 60_000, expired: false, forMe: true, joined: false });
  await shared.join({ ticket });
  await settle();
  await new Promise((r) => setImmediate(r));
  await intake.settled();
  const before = items.list({ projectId: 'mine' }).find((i) => i.title === 'Waiting for me');
  assert.ok(before);
  assert.equal(intake.arrival(before.id)?.outcome, 'skipped');
  assert.deepEqual(started, [], 'nothing starts on what was on the board before joining');

  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'New for me', status: 'todo', assignees: [ME] } });
  await settle();
  await new Promise((r) => setImmediate(r));
  await intake.settled();
  const fresh = items.list({ projectId: 'mine' }).find((i) => i.title === 'New for me');
  assert.ok(fresh);
  assert.deepEqual(started, [fresh.id]);
  await intake.stop();
});

// ---------- Shared project memory (docs/mesh-shared-memory.md) ----------

const entryOps = (daemon: FakeDaemon) => daemon.appends.flatMap((a) => a.ops).filter((o) => o.type === 'entry.create' || o.type === 'entry.approve' || o.type === 'entry.withdraw');

test('a decision written in a shared project travels as an entry op with its structure, and binds once the rule\'s approvals are in', async () => {
  const { journal, shared, daemon, events, place, settle } = memorySetup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setApproval(meshProject, { approvers: 'people', people: [ANA], required: 2 });
  await settle();
  assert.deepEqual((await shared.approval('p1')).rule, { approvers: 'people', people: [ANA], required: 2 });

  const written = journal.create('p1', {
    kind: 'decision',
    title: 'Keep the board in rows',
    context: 'Every reader of items reads rows',
    decided: 'The rows are a copy of the projection',
    rejected: [{ option: 'Serve the board from the log', why: 'a second code path' }],
    files: ['docs/mesh-shared-projects.md'],
  });
  assert.equal(written.status, 'proposed', 'it waits for the read before it says more');
  assert.match(written.text, /^Keep the board in rows\n\nDecided: The rows are a copy of the projection\n\nContext: Every reader/);
  assert.match(written.text, /Rejected:\n- Serve the board from the log: a second code path$/);
  await settle();
  const [create] = entryOps(daemon);
  assert.equal(create?.type, 'entry.create');
  assert.deepEqual(create.type === 'entry.create' ? create.fields : null, {
    kind: 'decision',
    text: written.text,
    title: 'Keep the board in rows',
    context: 'Every reader of items reads rows',
    decided: 'The rows are a copy of the projection',
    rejected: [{ option: 'Serve the board from the log', why: 'a second code path' }],
    files: ['docs/mesh-shared-projects.md'],
  });
  const mine = journal.find(written.id);
  assert.ok(mine?.sharedId);
  assert.equal(mine.status, 'proposed', 'the owner approves by writing it: one of two');
  assert.equal(mine.approvalsNeeded, 2);
  assert.deepEqual(mine.approvals.map((a) => a.by), [{ kind: 'person', role: null }]);
  assert.equal(mine.mayApprove, false, 'it carries their approval already');

  daemon.remote(meshProject, { type: 'entry.approve', entry: mine.sharedId });
  await settle();
  const bound = journal.find(written.id);
  assert.equal(bound?.status, 'approved');
  assert.deepEqual(bound.approvals.map((a) => a.by.person ?? 'me'), ['me', ANA]);
  assert.ok(events.some((e) => e.type === 'journal.changed' && e.action === 'updated' && e.entryId === written.id));
  // Nothing of what was read is sent back
  assert.equal(entryOps(daemon).length, 1);
});

test("another member's decision arrives as theirs, waits for this person's approval, and an approved one supersedes it", async () => {
  const { journal, memory, shared, daemon, place, settle } = memorySetup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setApproval(meshProject, { approvers: 'members', required: 2 });
  daemon.setRole(meshProject, ANA, 'member');
  const first = daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'decision', title: 'Use FTS5', decided: 'BM25 in SQLite', text: 'Use FTS5\n\nDecided: BM25 in SQLite' } });
  // An agent's entry never counts, on any device
  daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'note', text: 'by a chat' } }, { person: ANA, device: ANA_DEVICE, chat: 'c1' });
  await settle();
  const rows = journal.page('p1').entries;
  assert.equal(rows.length, 1);
  const theirs = rows[0];
  assert.ok(theirs && first);
  assert.equal(theirs.sharedId, first);
  assert.deepEqual(theirs.author, { kind: 'person', role: null, person: ANA });
  assert.equal(theirs.decision?.title, 'Use FTS5');
  assert.equal(theirs.status, 'proposed');
  assert.equal(theirs.mayApprove, true);
  assert.deepEqual(journal.marks([theirs.id]).get(theirs.id), { status: 'proposed', teammate: true });
  // Their entry is the log's: it is not deleted here, nor sent back
  assert.throws(() => journal.remove(theirs.id), refusedWith(409));

  const approved = await memory.approve(theirs.id);
  assert.equal(approved.status, 'approved');
  assert.equal(approved.mayApprove, false);
  assert.deepEqual(entryOps(daemon), [{ type: 'entry.approve', entry: first }]);
  await assert.rejects(memory.approve(theirs.id), sharedRefusal('not-proposed'));

  // Ana reverses it; once approved here too, the first is superseded, still there and marked
  const second = daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'decision', title: 'Use Tantivy', decided: 'A second index', supersedes: first } });
  await settle();
  const reversal = journal.page('p1').entries.find((e) => e.sharedId === second);
  assert.ok(reversal);
  assert.equal(reversal.decision?.supersedes, theirs.id, 'the shared id is read as the local entry');
  assert.equal(journal.find(theirs.id)?.status, 'approved', 'a proposed reversal changes nothing yet');
  await memory.approve(reversal.id);
  const old = journal.find(theirs.id);
  assert.equal(old?.status, 'superseded');
  assert.deepEqual(old.decision?.supersededBy, [reversal.id]);
  assert.deepEqual(journal.marks([theirs.id]).get(theirs.id), { status: 'superseded', teammate: true });
  // The handoff says whose it is and that it no longer holds, after what still does
  const text = journal.handoff('p1').text;
  assert.match(text, /decision \(by a teammate; superseded: do not act on it\): Use FTS5/);
  assert.ok(text.indexOf('Use Tantivy') < text.indexOf('Use FTS5'), 'the superseded decision comes last');
});

test('any member with write access withdraws a proposal, an approved entry cannot be, and a withdrawn one binds nothing and leaves the handoff', async () => {
  const { journal, memory, shared, daemon, place, settle } = memorySetup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  place('p2', {});
  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  // Two approvals needed, so what Ana writes stays a proposal
  daemon.setApproval(meshProject, { approvers: 'people', people: [ANA], required: 2 });
  daemon.setRole(meshProject, ANA, 'member');
  const first = daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'decision', title: 'Use FTS5', decided: 'BM25 in SQLite', text: 'Use FTS5' } });
  await settle();
  const theirs = journal.page('p1').entries.find((e) => e.sharedId === first);
  assert.ok(theirs && first);
  assert.equal(theirs.status, 'proposed');
  assert.equal(theirs.mayWithdraw, true, 'a member who writes may withdraw');
  assert.equal(theirs.withdrawal, null);

  const withdrawn = await memory.withdraw(theirs.id);
  assert.equal(withdrawn.status, 'withdrawn');
  assert.deepEqual(withdrawn.withdrawal?.by, { kind: 'person', role: null }, 'this person is the one without a `person`');
  assert.equal(withdrawn.mayWithdraw, false);
  assert.equal(withdrawn.mayApprove, false);
  assert.deepEqual(entryOps(daemon), [{ type: 'entry.withdraw', entry: first }]);
  assert.ok(journal.page('p1').entries.some((e) => e.id === theirs.id), 'the rows keep it as a record');
  assert.equal(journal.handoff('p1').text.includes('Use FTS5'), false, 'a run is not handed what never bound');
  assert.deepEqual(journal.marks([theirs.id]).get(theirs.id), { status: 'withdrawn', teammate: true });
  await assert.rejects(memory.withdraw(theirs.id), sharedRefusal('not-proposed'));
  await assert.rejects(memory.approve(theirs.id), sharedRefusal('not-proposed'));

  // An approved entry is not withdrawn; a note is no proposal
  daemon.setApproval(meshProject, { approvers: 'members', required: 1 });
  const mine = journal.create('p1', { kind: 'decision', title: 'Keep rows', decided: 'Rows are a copy' });
  await settle();
  assert.equal(journal.find(mine.id)?.status, 'approved');
  await assert.rejects(memory.withdraw(mine.id), sharedRefusal('not-proposed'));
  const note = journal.create('p1', { kind: 'note', text: 'Asked on the channel' });
  await assert.rejects(memory.withdraw(note.id), sharedRefusal('bad-request'));
  // A project that is not shared has nothing to withdraw
  const local = journal.create('p2', { kind: 'decision', text: 'Ship on Fridays' });
  await assert.rejects(memory.withdraw(local.id), sharedRefusal('not-shared'));
  await assert.rejects(memory.withdraw('nope'), sharedRefusal('not-found'));

  // A viewer cannot, and `mayWithdraw` says so before they try
  daemon.setApproval(meshProject, { approvers: 'people', people: [ANA], required: 2 });
  const second = daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'decision', title: 'Use Tantivy', decided: 'A second index', text: 'Use Tantivy' } });
  await settle();
  const proposal = journal.page('p1').entries.find((e) => e.sharedId === second);
  assert.ok(proposal);
  assert.equal(proposal.mayWithdraw, true);
  daemon.setRole(meshProject, ME, 'viewer');
  await settle();
  assert.equal(journal.find(proposal.id)?.mayWithdraw, false);
  await assert.rejects(memory.withdraw(proposal.id), (err: unknown) => err instanceof SharedProjectError && err.statusCode === 403);
});


test("a note binds when written, an entry of a project that is not shared needs no approval, and the shared memory keeps its entries", async () => {
  const { journal, memory, shared, daemon, place, settle } = memorySetup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  place('p2', {});
  await shared.share('p1', {});
  await settle();
  const note = journal.create('p1', { kind: 'note', text: 'Asked on the channel' });
  assert.equal(note.status, 'approved');
  await settle();
  const sent = journal.find(note.id);
  assert.ok(sent?.sharedId);
  assert.equal(sent.approvalsNeeded, 0);
  assert.throws(() => journal.remove(note.id), refusedWith(409));
  await assert.rejects(memory.approve(note.id), sharedRefusal('bad-request'));
  assert.throws(() => journal.create('p1', { kind: 'note', text: 'x', title: 'Only a decision has one' }), refusedWith(400));
  assert.throws(() => journal.create('p1', { kind: 'decision', title: 'Nothing decided' }), refusedWith(400));
  assert.throws(() => journal.create('p1', { kind: 'decision', text: 'x', supersedes: note.id }), refusedWith(400));

  // A project that is not shared: a decision binds when written, and an approved reversal supersedes it
  const local = journal.create('p2', { kind: 'decision', text: 'Ship on Fridays' });
  assert.equal(local.status, 'approved');
  assert.equal(local.sharedId, null);
  assert.equal(local.decision?.title, 'Ship on Fridays');
  await assert.rejects(memory.approve(local.id), sharedRefusal('not-shared'));
  const reversal = journal.create('p2', { kind: 'decision', title: 'Never on Fridays', decided: 'Ship on Thursdays', supersedes: local.id });
  assert.equal(journal.find(local.id)?.status, 'superseded');
  assert.deepEqual(journal.find(local.id)?.decision?.supersededBy, [reversal.id]);
  assert.throws(() => journal.create('p1', { kind: 'decision', text: 'x', supersedes: local.id }), refusedWith(404), 'a decision of another project');
  journal.remove(local.id);
  assert.equal(entryOps(daemon).filter((o) => o.type === 'entry.create').length, 1, 'only the shared project sends');

  // Nothing is written while the mesh does not run, and a viewer writes no memory
  daemon.status.availability = 'stopped';
  assert.throws(() => journal.create('p1', { kind: 'note', text: 'No' }), refusedWith(503));
  daemon.status.availability = 'running';
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setRole(meshProject, ME, 'viewer');
  await settle();
  assert.throws(() => journal.create('p1', { kind: 'note', text: 'No' }), refusedWith(403));
});

test('a memory entry written while the mesh is down is shared at the next read, and an approved proposal waits for the rule', async () => {
  const { journal, shared, daemon, place, settle } = memorySetup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  assert.ok(meshProject);
  daemon.setApproval(meshProject, { approvers: 'owner', required: 2 });
  await settle();
  daemon.status.availability = 'stopped';
  // A proposal the person approved into the journal: Claudio's write, which the mesh being down does not stop
  const entry = journal.add('p1', { kind: 'memory', text: 'Run the e2e suite through Sluice', author: { kind: 'agent', role: 'qa' }, approvedBy: { kind: 'person', role: null } });
  assert.equal(entry.status, 'proposed');
  await settle();
  assert.equal(journal.find(entry.id)?.sharedId, null);
  daemon.status.availability = 'running';
  await shared.refresh('p1');
  await settle();
  const shared1 = journal.find(entry.id);
  assert.ok(shared1?.sharedId, 'sent after the read that found it missing');
  assert.equal(shared1.status, 'proposed', 'two approvals are asked for, the owner gave one');
  assert.equal(shared1.approvalsNeeded, 2);
  const ops = entryOps(daemon);
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0]?.type === 'entry.create' ? ops[0].fields : null, { kind: 'memory', text: 'Run the e2e suite through Sluice' });
});

test('a member whose dates are no time a Date holds stops neither the board, the members nor the memory from being read', async () => {
  const { items, journal, shared, daemon, place, settle } = memorySetup();
  place('p1', { origin: 'https://github.com/acme/board.git' });
  await shared.share('p1', {});
  await settle();
  const [meshProject] = [...daemon.projects.keys()];
  const project = meshProject ? daemon.projects.get(meshProject) : undefined;
  assert.ok(meshProject && project);
  daemon.setRole(meshProject, ANA, 'member');
  const never = 9e15;
  const first = daemon.remote(meshProject, { type: 'item.create', fields: { title: 'First', status: 'todo' } });
  assert.ok(first);
  daemon.remote(meshProject, { type: 'item.comment', item: first, text: 'dated nowhere' });
  daemon.remote(meshProject, { type: 'entry.create', fields: { kind: 'decision', title: 'Keep it', decided: 'Yes' } });
  // Before the core reads any of it: the changes above are told on a later turn
  for (const item of project.items) for (const c of item.comments) c.atMs = never;
  for (const e of project.memory ?? []) {
    e.createdMs = never;
    for (const a of e.approvals) a.atMs = never;
  }
  for (const m of project.members) if (m.person === ANA) Object.assign(m, { addedMs: never, removedMs: never });
  daemon.remote(meshProject, { type: 'item.create', fields: { title: 'Second', status: 'todo' } });
  await settle();
  const rows = items.list({ projectId: 'p1' });
  const theirs = rows.find((i) => i.title === 'First');
  assert.ok(theirs && rows.some((i) => i.title === 'Second'), 'the items after it are read too');
  assert.deepEqual(items.comments(theirs.id).map((c) => [c.body, c.createdAt]), [['dated nowhere', '1970-01-01T00:00:00.000Z']]);
  assert.deepEqual(journal.page('p1').entries.map((e) => e.decision?.title), ['Keep it']);
  const ana = (await shared.sharing('p1')).shared?.members.find((m) => m.person === ANA);
  assert.deepEqual([ana?.addedAt, ana?.removedAt], ['1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z']);
});
