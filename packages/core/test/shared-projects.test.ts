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
  type MeshProjectAuthor,
  type MeshProjectItem,
  type MeshProjectMember,
  type MeshProjectRole,
  type MeshProjectTicket,
  type MeshServiceEvent,
} from '../src/mesh/index.ts';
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
  seq: number;
}

class FakeDaemon {
  readonly status: { availability: string; identity: { state: string; person: string | null } | null } = { availability: 'running', identity: { state: 'enrolled', person: ME } };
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

  /** Another member's op, taken as the daemon would from a peer */
  remote(project: string, op: MeshProjectAppend, by: MeshProjectAuthor = { person: ANA, device: ANA_DEVICE, chat: null }): string | undefined {
    const p = this.must(project);
    const out = this.apply(p, op, by);
    this.changed(p);
    return out.item;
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

  private apply(p: FakeProject, op: MeshProjectAppend, by: MeshProjectAuthor): { op: string; item?: string } {
    const id = this.nextId();
    p.seq += 1;
    const item = (which: string): MeshProjectItem => {
      const found = p.items.find((i) => i.id === which);
      if (!found) throw new MeshError('no-such-item', 'no such item');
      return found;
    };
    switch (op.type) {
      case 'item.create':
        p.items.push({ id, rank: `r${String(p.seq).padStart(6, '0')}`, fields: { ...(op.fields ?? {}) }, createdBy: by, createdMs: p.seq, updatedMs: p.seq, conflicts: [], comments: [], claims: [] });
        return { op: id, item: id };
      case 'item.set':
        item(op.item).fields[op.field] = op.value;
        return { op: id, item: op.item };
      case 'item.move': {
        const moved = item(op.item);
        if (op.status) moved.fields.status = op.status;
        moved.rank = `r${String(p.seq).padStart(6, '0')}`;
        return { op: id, item: op.item };
      }
      case 'item.comment':
        item(op.item).comments.push({ op: id, by, atMs: Date.parse('2026-12-18T10:00:00Z') + p.seq, text: op.text });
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
        p.members.push({ person: ME, name: 'Jose', role: ticket.role, addedMs: 2, removedMs: null, devices: [] });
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
          heads: {},
          hash: this.hash(p),
          items: [...p.items].sort((a, b) => a.rank.localeCompare(b.rank)).map((i) => structuredClone(i)),
          channel: [],
          messages: [],
          counts: { ops: p.seq, effective: p.seq, excluded: 0, waiting: 0, pending: 0 },
        });
      }
      case 'project.members': {
        const p = this.must(String(params.project));
        return answer({ project: p.id, owner: p.owner, head: p.head, members: structuredClone(p.members), entries: [], offChain: 0 });
      }
      case 'project.log':
        return answer({ project: String(params.project), ops: [], more: false, heads: {}, history: [] });
      case 'project.append': {
        const p = this.must(String(params.project));
        const ops = params.ops as MeshProjectAppend[];
        const chat = params.chat as string | undefined;
        const role = p.members.find((m) => m.person === ME)?.role ?? null;
        if (role === null) throw new MeshError('not-a-member', 'not a member');
        for (const op of ops) {
          const done = (op.type === 'item.set' && op.field === 'status' && op.value === 'done') || (op.type === 'item.move' && op.status === 'done') || (op.type === 'item.create' && op.fields?.status === 'done');
          if (chat && done) throw new MeshError('forbidden', 'only a person sets an item Done');
          if (role === 'viewer') throw new MeshError('forbidden', 'a viewer writes nothing');
        }
        this.appends.push({ project: p.id, ops, ...(chat ? { chat } : {}) });
        const out = ops.map((op) => ({ type: op.type, ...this.apply(p, op, { person: ME, device: DEVICE, chat: chat ?? null }) }));
        this.changed(p);
        return answer({ ops: out, hash: this.hash(p) });
      }
      case 'project.leave': {
        const p = this.must(String(params.project));
        if (p.owner === ME) throw new MeshError('forbidden', 'the owner does not leave');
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
  return { config, db, items, shared, daemon, events, place, settle };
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
  assert.deepEqual(items.find(item.id)?.assignees, [ME]);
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
  assert.deepEqual(row.assignees, [ANA], 'what is not a person id is dropped');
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
