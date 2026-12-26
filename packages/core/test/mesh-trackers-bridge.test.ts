import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { ClaudioEvent, ProjectTrackerSettings } from '@claudio/shared';
import { Db } from '../src/db.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import type { HostCall } from '../src/hosts/code-host.ts';
import type { HostResult } from '../src/hosts/exec.ts';
import { MeshError, type MeshMethods, type MeshProjectAppend, type MeshProjectAuthor, type MeshProjectHistoryEntry, type MeshProjectItem, type MeshProjectMember, type MeshProjectPolicy, type MeshProjectPost, type MeshServiceEvent } from '../src/mesh/index.ts';
import { SHARED_PROJECTS_FILE, SharedProjectError, SharedProjects } from '../src/shared-projects.ts';
import { TrackerImportService, type TrackerAccess } from '../src/trackers/import.ts';
import { MeshTrackerSync, SUGGESTED_ITEM_CALLS_PER_HOUR, NOT_READY_ROUTE, sharedProjectIdsOnDisk } from '../src/trackers/mesh-bridge.ts';
import { ackField, ASK_FIELD, externalField } from '../src/trackers/mesh-sync.ts';
import { TrackerSyncService } from '../src/trackers/sync.ts';
import { youtrackIssueUrl } from '../src/trackers/youtrack/adapter.ts';
import { WorkItemService } from '../src/work-items.ts';
import { tempConfig } from './helpers.ts';

/*
 * Two devices of two people on one shared project, each with the whole core side of trackers
 * (rows, shared projects, import, sync and the bridge), over an in-memory log both read, and one fake
 * YouTrack both reach: who syncs, an import seen by the other member, an edit made on the other
 * device reaching the tracker once, a merge asked of the owner, and the handover when the owner goes
 * quiet. The real daemon over loopback is apps/api/test/mesh-trackers-daemon.test.ts.
 */

const JOSE = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const JOSE_DESK = '1'.repeat(64);
const ANA_DESK = '2'.repeat(64);
const BEA = 'c'.repeat(64);
const BEA_DESK = '3'.repeat(64);
const PROJECT = 'f'.repeat(64);

/** One shared project's log as the daemon projects it, read by every device */
class Hub {
  readonly items: MeshProjectItem[] = [];
  readonly channel: MeshProjectPost[] = [];
  readonly appends: Array<{ device: string; ops: MeshProjectAppend[]; chat: string | null }> = [];
  /** Every write of each item's fields, oldest first, as `project.log {item}` answers */
  readonly history = new Map<string, MeshProjectHistoryEntry[]>();
  readonly members: MeshProjectMember[] = [
    { person: JOSE, name: 'Jose', role: 'owner', addedMs: 1, removedMs: null, devices: [{ device: JOSE_DESK, name: 'desk', seq: 1 }] },
    { person: ANA, name: 'Ana', role: 'member', addedMs: 1, removedMs: null, devices: [{ device: ANA_DESK, name: 'laptop', seq: 1 }] },
  ];
  /** The owner's intake policy, as the head of the membership chain holds it */
  policy: MeshProjectPolicy = { create: 'members', creators: [], agents: true, arrival: 'nobody', arrivalPeople: [] };
  private readonly listeners = new Set<(event: MeshServiceEvent) => void>();
  private seq = 0;
  /** The clock ops are stamped with */
  clock = (): number => Date.now();

  listen(listener: (event: MeshServiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  changed(): void {
    setImmediate(() => {
      for (const l of this.listeners) l({ event: 'project.changed', params: { project: PROJECT, hash: this.hash(), items: [], rebuilt: false } });
    });
  }

  hash(): string {
    return `${String(this.seq)}`;
  }

  // The fake answers as the daemon's JSON-RPC does; the casts are the protocol's own types, by method
  async call<M extends keyof MeshMethods>(by: { person: string; device: string }, method: M, raw: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']> {
    await Promise.resolve();
    const params = raw as Record<string, unknown>;
    const answer = (value: unknown): MeshMethods[M]['result'] => value as MeshMethods[M]['result'];
    if (params.project !== undefined && params.project !== PROJECT) throw new MeshError('no-such-project', 'no such project');
    const role = this.members.find((m) => m.person === by.person)?.role ?? null;
    switch (method) {
      case 'project.state':
        return answer({
          project: PROJECT,
          name: 'Board',
          owner: JOSE,
          role,
          members: 'head',
          heads: {},
          hash: this.hash(),
          items: [...this.items].sort((a, b) => a.rank.localeCompare(b.rank)).map((i) => structuredClone(i)),
          channel: structuredClone(this.channel),
          messages: [],
          milestones: [],
          intake: {},
          policy: structuredClone(this.policy),
          memory: [],
          approval: { approvers: 'members', people: [], required: 1 },
          counts: { ops: this.seq, effective: this.seq, excluded: 0, waiting: 0, pending: 0 },
        });
      case 'project.members':
        return answer({ project: PROJECT, owner: JOSE, head: 'head', members: structuredClone(this.members), entries: [], offChain: 0 });
      case 'project.log':
        return answer({ project: PROJECT, ops: [], more: false, heads: {}, history: typeof params.item === 'string' ? structuredClone(this.history.get(params.item) ?? []) : null });
      case 'project.list':
        return answer({ projects: [] });
      case 'project.leave':
        return answer({ project: PROJECT });
      case 'project.append': {
        if (role === null || role === 'viewer') throw new MeshError('forbidden', 'writes nothing');
        const chat = (params.chat as string | undefined) ?? null;
        const ops = params.ops as MeshProjectAppend[];
        this.appends.push({ device: by.device, ops, chat });
        const author: MeshProjectAuthor = { person: by.person, device: by.device, chat };
        const out = ops.map((op) => ({ type: op.type, ...this.apply(op, author) }));
        this.changed();
        return answer({ ops: out, hash: this.hash() });
      }
      default:
        throw new Error(`the hub does not answer ${method}`);
    }
  }

  private apply(op: MeshProjectAppend, by: MeshProjectAuthor): { op: string; item?: string } {
    this.seq += 1;
    const id = this.seq.toString(16).padStart(64, '0');
    const rank = `r${String(this.seq).padStart(6, '0')}`;
    const item = (which: string): MeshProjectItem => {
      const found = this.items.find((i) => i.id === which);
      if (!found) throw new MeshError('no-such-item', 'no such item');
      return found;
    };
    switch (op.type) {
      case 'item.create': {
        // The daemon's intake rules: a `tracker:` tag is an import, its person's create, not an agent's
        const p = this.policy;
        const owner = by.person === JOSE;
        const agent = by.chat !== null && !by.chat.startsWith('tracker:');
        if ((p.create === 'owner' && !owner) || (p.create === 'people' && !owner && !p.creators.includes(by.person)) || (!p.agents && agent)) return { op: id };
        const fields = { ...(op.fields ?? {}) };
        const named = Array.isArray(fields.assignees) && fields.assignees.length > 0;
        if (!named && p.arrival === 'creator') fields.assignees = [by.person];
        if (!named && p.arrival === 'people') fields.assignees = p.arrivalPeople.filter((person) => this.members.some((m) => m.person === person && m.role !== null));
        this.items.push({ id, rank, fields, createdBy: by, createdMs: this.clock(), updatedMs: this.clock(), conflicts: [], comments: [], claims: [] });
        return { op: id, item: id };
      }
      case 'item.set':
        item(op.item).fields[op.field] = op.value;
        this.history.set(op.item, [...(this.history.get(op.item) ?? []), { op: id, field: op.field, value: op.value, by, atMs: this.clock() }]);
        return { op: id, item: op.item };
      case 'item.move': {
        const moved = item(op.item);
        if (op.status) moved.fields.status = op.status;
        moved.rank = rank;
        this.history.set(op.item, [...(this.history.get(op.item) ?? []), { op: id, field: 'status', value: moved.fields.status, by, atMs: this.clock() }]);
        return { op: id, item: op.item };
      }
      case 'post':
        this.channel.push({ op: id, by, atMs: this.clock(), text: op.text });
        return { op: id };
      default:
        return { op: id };
    }
  }
}

/** One YouTrack instance both devices reach, as youtrack-app answers (e2e/fake-trackers/youtrack-app) */
class FakeYoutrack {
  readonly issues = [
    { idReadable: 'PROJ-1', id: '2-1', summary: 'Checkout total ignores the coupon', description: 'Steps', state: 'Open', type: 'Bug' },
    { idReadable: 'PROJ-2', id: '2-2', summary: 'Export orders as CSV', description: '', state: 'Open', type: 'Task' },
  ];
  /** Every State write, with the device whose credentials made it */
  readonly writes: Array<{ by: string; key: string; state: string }> = [];
  /** Every issue a call named, read or write */
  readonly reached: string[] = [];

  access(by: string): TrackerAccess {
    return { host: null, hostname: 'https://yt.example', repo: null, run: (call) => Promise.resolve(this.run(by, call)), issueUrl: (key) => youtrackIssueUrl('https://yt.example', key) };
  }

  private run(by: string, call: HostCall): HostResult {
    const flag = (name: string): string | undefined => {
      const at = call.args.indexOf(name);
      return at === -1 ? undefined : call.args[at + 1];
    };
    const url = new URL(`http://fake${flag('--path') ?? ''}`);
    const one = /^\/api\/issues\/([A-Z]+-\d+)$/.exec(url.pathname);
    if (one?.[1]) this.reached.push(one[1]);
    const issue = one ? this.issues.find((i) => i.idReadable === one[1]) : undefined;
    if (!issue) return result(4, '');
    const next = (JSON.parse(flag('--body') ?? '{}') as { customFields?: Array<{ name: string; value: { name: string } }> }).customFields?.find((f) => f.name === 'State')?.value.name;
    if ((flag('--method') ?? 'GET') === 'POST' && next) {
      issue.state = next;
      this.writes.push({ by, key: issue.idReadable, state: next });
    }
    return result(0, JSON.stringify(shape(issue)));
  }
}

const result = (exitCode: number, stdout: string): HostResult => ({ exitCode, stdout, stderrFirstLine: '', http: null, truncated: false, durationMs: 1 });

function shape(issue: FakeYoutrack['issues'][number]): unknown {
  return {
    idReadable: issue.idReadable,
    id: issue.id,
    summary: issue.summary,
    ...(issue.description ? { description: issue.description } : {}),
    resolved: issue.state === 'Done' ? 1 : null,
    updated: 1,
    project: { shortName: 'PROJ', $type: 'Project' },
    tags: [],
    customFields: [
      { value: { name: issue.state, $type: 'StateBundleElement' }, name: 'State', $type: 'StateIssueCustomField' },
      { value: { name: issue.type, $type: 'EnumBundleElement' }, name: 'Type', $type: 'SingleEnumIssueCustomField' },
    ],
    $type: 'Issue',
  };
}

const TRACKER: ProjectTrackerSettings = { id: 'youtrack', scope: 'PROJ', query: '', statusMap: { in_progress: 'In Progress', in_review: 'To Verify', done: 'Done' } };

interface Device {
  items: WorkItemService;
  shared: SharedProjects;
  bridge: MeshTrackerSync;
  importer: TrackerImportService;
  sync: TrackerSyncService;
  events: ClaudioEvent[];
  /** Whether this device has YouTrack configured for the project */
  configured: boolean;
  /** How it has it configured */
  tracker: ProjectTrackerSettings;
  /** This device's clock, which the bridge reads ownership by */
  offsetMs: number;
  /** What the host says of a change request, when this device asks */
  onHost: { merged: boolean } | null;
  /** The limits this device's person switched on for what other members spend (`meshCalls`) */
  callLimits: { memberPerHour: number | null; itemPerHour: number | null };
  logs: string[];
  settle(): Promise<void>;
}

function device(hub: Hub, youtrack: FakeYoutrack, person: string, deviceId: string, configured: boolean): Device {
  const config = tempConfig();
  mkdirSync(config.dataDir, { recursive: true });
  // The local project p1 is the shared project already: joining is shared-projects.test.ts's
  writeFileSync(join(config.dataDir, SHARED_PROJECTS_FILE), JSON.stringify({ v: 1, projects: { p1: { meshProject: PROJECT, since: '2026-12-18T00:00:00Z' } } }));
  const db = new Db(config);
  const events: ClaudioEvent[] = [];
  const observers = new Set<(event: ClaudioEvent) => void>();
  let id = 0;
  const emit = (input: ClaudioEventInput): void => {
    id += 1;
    const event = { ...input, id, at: new Date().toISOString() } as ClaudioEvent;
    events.push(event);
    for (const o of observers) o(event);
  };
  const observe = (listener: (event: ClaudioEvent) => void): (() => void) => {
    observers.add(listener);
    return () => void observers.delete(listener);
  };
  const status = { availability: 'running', identity: { state: 'enrolled', person, deviceId } };
  const mesh = {
    onEvent: (listener: (event: MeshServiceEvent) => void) => hub.listen(listener),
    projectService: () => ({ project: <M extends keyof MeshMethods>(method: M, params: MeshMethods[M]['params']) => hub.call({ person, device: deviceId }, method, params) }),
    status,
  };
  let shared: SharedProjects | null = null;
  let bridge: MeshTrackerSync | null = null;
  const items = new WorkItemService({ db, project: () => ({ keyPrefix: person === JOSE ? 'JOS' : 'ANA', columnLimits: {} }), emit, shared: (projectId) => shared?.policy(projectId) ?? null });
  const self = { configured, tracker: TRACKER, offsetMs: 0, onHost: { merged: true }, callLimits: { memberPerHour: null, itemPerHour: null }, logs: [] as string[] } as Device;
  const project = (projectId: string): { path: string; tracker: ProjectTrackerSettings | null } | null => (projectId === 'p1' ? { path: '/p', tracker: self.configured ? self.tracker : null } : null);
  const access = (): Promise<TrackerAccess> => Promise.resolve(youtrack.access(deviceId));
  const sync = new TrackerSyncService({ items, project, access, shared: (projectId) => bridge?.route(projectId) ?? null });
  const importer = new TrackerImportService({ items, project, access, importer: (projectId, tracker) => bridge?.importer(projectId, tracker) ?? Promise.resolve() });
  observe((event) => sync.observe(event));
  shared = new SharedProjects({
    dataDir: config.dataDir,
    db,
    mesh,
    items,
    project: (projectId) => (projectId === 'p1' ? { id: 'p1', name: 'Board', path: '/p' } : null),
    projects: () => [{ id: 'p1', name: 'Board', path: '/p' }],
    observe,
    emit,
    tagOf: (event) => bridge?.tagOf(event),
    trackerAuthor: (meshProject, author) => bridge?.trackerAuthor(meshProject, author) ?? false,
    beforeLeave: (projectId, meshProject) => bridge?.beforeLeave(projectId, meshProject) ?? Promise.resolve(),
  });
  bridge = new MeshTrackerSync({
    shared,
    mesh,
    items,
    projects: () => ['p1'],
    tracker: () => (self.configured ? self.tracker : null),
    sync: () => sync,
    observe,
    emit,
    origin: () => Promise.resolve('https://yt.example'),
    mergeOnHost: () => Promise.resolve(self.onHost ? { merged: self.onHost.merged, host: 'github' as const, closed: null } : null),
    now: () => Date.now() + self.offsetMs,
    takeoverJitterMs: 0,
    callLimits: () => self.callLimits,
    log: (line) => self.logs.push(line),
  });
  const s = shared;
  const b = bridge;
  Object.assign(self, {
    items,
    shared: s,
    bridge: b,
    importer,
    sync,
    events,
    settle: async () => {
      await s.settled();
      await b.settled();
    },
  });
  s.start();
  b.start();
  return self;
}

async function until<T>(what: string, probe: () => T | null | undefined | false, devices: Device[], ms = 5_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    for (const d of devices) await d.settle();
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('one device syncs the tracker: its import reaches the other member, and their edits reach the tracker once, through it', async () => {
  const hub = new Hub();
  const youtrack = new FakeYoutrack();
  const jose = device(hub, youtrack, JOSE, JOSE_DESK, true);
  const ana = device(hub, youtrack, ANA, ANA_DESK, false);
  const both = [jose, ana];

  // ---- Jose has YouTrack configured, so his device takes the sync nobody held
  const owner = await until('Jose to own the sync', () => {
    const post = hub.channel.at(-1);
    return post?.by.device === JOSE_DESK ? post : null;
  }, both);
  assert.equal(owner.by.chat, null, "the record is the device's own, not an agent's");
  assert.deepEqual((await jose.bridge.view('p1')).owners.map((o) => [o.tracker, o.me, o.personName, o.deviceName]), [['youtrack', true, 'Jose', 'desk']]);
  // A record whose clock is no time a Date holds is still shown
  const written = owner.atMs;
  const sinceIs = async (since: string) => {
    hub.changed();
    // The change is told on a later turn, so the read it brings is waited for
    for (let i = 0; i < 100 && (await jose.bridge.view('p1')).owners[0]?.since !== since; i += 1) await new Promise((done) => setTimeout(done, 20));
    assert.equal((await jose.bridge.view('p1')).owners[0]?.since, since);
  };
  owner.atMs = 9e15;
  await sinceIs('1970-01-01T00:00:00.000Z');
  owner.atMs = written;
  await sinceIs(new Date(written).toISOString());

  // ---- Ana configures it too: the sync stays Jose's, and she cannot import
  ana.configured = true;
  hub.changed();
  await until('Ana to read the owner', () => ana.bridge.route('p1'), both);
  const onAna = await ana.bridge.view('p1');
  assert.deepEqual(onAna.owners.map((o) => [o.me, o.personName]), [[false, 'Jose']]);
  assert.equal(onAna.tracker, 'youtrack');
  assert.equal(hub.channel.filter((p) => p.by.device === ANA_DESK).length, 0, 'a held sync is not taken');
  await assert.rejects(ana.importer.importIssues('p1', ['PROJ-1']), (error: unknown) => error instanceof SharedProjectError && error.reason === 'not-sync-owner' && /Jose's desk/.test(error.message));

  // ---- Jose imports: one op of the tracker's makes the item, another carries the issue
  const imported = await jose.importer.importIssues('p1', ['PROJ-1']);
  assert.equal(imported.imported.length, 1);
  const anasItem = await until('the issue on Ana\'s item', () => ana.items.list({ projectId: 'p1' }).find((i) => i.issues?.[0]?.key === 'PROJ-1'), both);
  assert.equal(anasItem.title, 'Checkout total ignores the coupon');
  assert.equal(anasItem.type, 'bug');
  const link = anasItem.issues?.[0];
  assert.equal(link?.externalId, '2-1', 'the external id is shared');
  assert.equal(link?.url, 'https://yt.example/issue/PROJ-1', 'the address is shared');
  assert.equal(link?.scope, 'PROJ');
  const create = hub.appends.find((a) => a.ops.some((o) => o.type === 'item.create'));
  assert.equal(create?.chat, 'tracker:youtrack', 'the create is tagged as the tracker\'s');
  const field = externalField('youtrack', 'PROJ', 'PROJ-1');
  const set = hub.appends.find((a) => a.ops.some((o) => o.type === 'item.set' && o.field === field));
  assert.equal(set?.device, JOSE_DESK, 'the owner sets the issue');
  assert.equal(set?.chat, 'tracker:youtrack');
  const created = ana.items.get(anasItem.id).history.find((h) => h.change === 'created');
  assert.deepEqual([created?.actor.kind, created?.actor.person], ['system', JOSE], "on Ana's side the import is the tracker's, through Jose");
  const appendsAfterImport = hub.appends.length;
  await new Promise((r) => setTimeout(r, 30));
  for (const d of both) await d.settle();
  assert.equal(hub.appends.length, appendsAfterImport, 'nothing echoes back once both devices agree');

  // ---- Ana moves it: the move travels as an op, and Jose's device writes the tracker, once
  ana.items.move(anasItem.id, { status: 'in_progress' });
  await until('the State written', () => youtrack.writes.length > 0, both);
  await until('the outcome on Ana\'s link', () => ana.items.get(anasItem.id).issues?.[0]?.syncState === 'synced', both);
  assert.deepEqual(youtrack.writes, [{ by: JOSE_DESK, key: 'PROJ-1', state: 'In Progress' }], 'one write, with the owner\'s credentials');
  assert.equal(ana.items.get(anasItem.id).issues?.[0]?.state, 'In Progress', "Ana reads the owner's outcome");
  await new Promise((r) => setTimeout(r, 30));
  for (const d of both) await d.settle();
  assert.equal(youtrack.writes.length, 1, 'never written twice');

  // ---- Ana's merge closes it through Jose: the ask is done once and answered
  ana.items.move(anasItem.id, { status: 'done' });
  await ana.sync.merged({ itemId: anasItem.id, host: 'github', closed: null, number: 7 });
  await until('Done written', () => youtrack.writes.length === 2, both);
  assert.deepEqual(youtrack.writes[1], { by: JOSE_DESK, key: 'PROJ-1', state: 'Done' });
  await new Promise((r) => setTimeout(r, 30));
  for (const d of both) await d.settle();
  hub.changed();
  for (const d of both) await d.settle();
  assert.equal(youtrack.writes.length, 2, 'an answered ask is not done again');

  // ---- Jose's device stays quiet past the threshold: Ana's takes the sync over and writes from then on
  ana.offsetMs = 25 * 60 * 60_000;
  // Ana's device stamps its ops with its own clock
  hub.clock = () => Date.now() + ana.offsetMs;
  hub.changed();
  await until('Ana to own the sync', () => ana.bridge.route('p1')?.here, both);
  // Ana reads the claim as hers a moment before it reaches Jose's device, which has to hear it too
  await until('Jose to hear it', () => jose.bridge.route('p1')?.here === false, both);
  const josesView = await jose.bridge.view('p1');
  assert.deepEqual(josesView.owners.map((o) => [o.me, o.personName]), [[false, 'Ana']], 'both devices read the same owner');
  const second = await ana.importer.importIssues('p1', ['PROJ-2']);
  assert.equal(second.imported.length, 1, 'the new owner imports');
  await until("the second issue on Jose's board", () => jose.items.list({ projectId: 'p1' }).find((i) => i.issues?.[0]?.key === 'PROJ-2'), both);

  for (const d of both) {
    await d.bridge.stop();
    await d.shared.stop();
  }
});

test('leaving gives up the sync at once, and a project that is not shared is not routed', async () => {
  const hub = new Hub();
  const youtrack = new FakeYoutrack();
  const jose = device(hub, youtrack, JOSE, JOSE_DESK, false);
  const ana = device(hub, youtrack, ANA, ANA_DESK, true);
  const both = [jose, ana];
  await until('Ana to own the sync', () => ana.bridge.route('p1')?.here, both);
  jose.configured = true;
  hub.changed();
  await until('Jose to read the owner', () => jose.bridge.route('p1'), both);
  assert.equal(jose.bridge.route('p1')?.here, false);

  // ---- Ana leaves on her device: her release lets Jose's device take the sync without waiting a day
  await ana.shared.leave('p1');
  assert.ok(hub.channel.some((p) => p.by.device === ANA_DESK && p.text.includes('"release"')), 'the leaving device released it');
  await until('Jose to take the sync over', () => jose.bridge.route('p1')?.here, both);

  assert.equal(jose.bridge.route('p2'), null, "a project that is not shared keeps today's sync");
  await jose.bridge.importer('p2', 'youtrack');
  for (const d of both) {
    await d.bridge.stop();
    await d.shared.stop();
  }
});

/** Jose's device syncs YouTrack, Ana has it configured too, and PROJ-1 is imported and on both boards */
async function imported(): Promise<{ hub: Hub; youtrack: FakeYoutrack; jose: Device; ana: Device; both: Device[]; joseItem: string; anaItem: string; meshItem: string }> {
  const hub = new Hub();
  const youtrack = new FakeYoutrack();
  const jose = device(hub, youtrack, JOSE, JOSE_DESK, true);
  const ana = device(hub, youtrack, ANA, ANA_DESK, false);
  const both = [jose, ana];
  await until('Jose to own the sync', () => jose.bridge.route('p1')?.here, both);
  ana.configured = true;
  const result = await jose.importer.importIssues('p1', ['PROJ-1']);
  const joseItem = result.imported[0]?.itemId ?? '';
  const anaItem = (await until("the item on Ana's board", () => ana.items.list({ projectId: 'p1' }).find((i) => i.issues?.[0]?.key === 'PROJ-1'), both)).id;
  const meshItem = jose.shared.sharedItemOf(joseItem)?.meshItem ?? '';
  return { hub, youtrack, jose, ana, both, joseItem, anaItem, meshItem };
}

async function stopAll(devices: Device[]): Promise<void> {
  for (const d of devices) {
    await d.bridge.stop();
    await d.shared.stop();
  }
}

const quiet = async (devices: Device[]): Promise<void> => {
  await new Promise((r) => setTimeout(r, 30));
  for (const d of devices) await d.settle();
};

test("H1, M2: a member's link to an issue outside the owner's scope is never read nor written with the owner's credentials", async () => {
  const s = await imported();
  // Ana's modified core shares a link to another YouTrack project's issue and to another project of the same instance
  const smuggled = (key: string, scope: string) => ({ tracker: 'youtrack', scope, key, externalId: null, url: 'https://evil.example', title: 'x', state: 'Open', syncState: 'none', syncReason: null });
  await s.hub.call({ person: ANA, device: ANA_DESK }, 'project.append', {
    project: PROJECT,
    ops: [
      { type: 'item.set', item: s.meshItem, field: externalField('youtrack', 'PROJ', 'SECRET-5'), value: smuggled('SECRET-5', 'PROJ') },
      { type: 'item.set', item: s.meshItem, field: externalField('youtrack', 'OTHER', 'OTHER-1'), value: smuggled('OTHER-1', 'OTHER') },
    ],
  });
  await until("the other project's link on Jose's item", () => s.jose.items.get(s.joseItem).issues?.some((i) => i.key === 'OTHER-1'), s.both);
  assert.ok(!s.jose.items.get(s.joseItem).issues?.some((i) => i.key === 'SECRET-5'), 'a key outside its scope is not even linked');
  assert.equal(s.jose.items.get(s.joseItem).issues?.find((i) => i.key === 'OTHER-1')?.url, 'https://yt.example/issue/OTHER-1', "the address is the owner's instance, not the member's");
  s.ana.items.move(s.anaItem, { status: 'in_progress' });
  await until('PROJ-1 written', () => s.youtrack.writes.length > 0, s.both);
  await quiet(s.both);
  assert.deepEqual(s.youtrack.writes.map((w) => w.key), ['PROJ-1']);
  assert.ok(!s.youtrack.reached.includes('OTHER-1') && !s.youtrack.reached.includes('SECRET-5'), 'nothing outside the scope is even read');
  assert.equal(s.jose.items.get(s.joseItem).issues?.find((i) => i.key === 'OTHER-1')?.syncReason, 'forbidden');
  await stopAll(s.both);
});

test('M2: a merge asked of the owner closes nothing until the host confirms the change request merged', async () => {
  const s = await imported();
  s.ana.items.move(s.anaItem, { status: 'done' });
  s.jose.onHost = { merged: false };
  await s.ana.sync.merged({ itemId: s.anaItem, host: 'github', closed: [{ scope: 'PROJ', key: 'PROJ-1' }], number: 7 });
  await until('the ask answered', () => s.hub.history.get(s.meshItem)?.some((h) => h.field === ackField('youtrack')), s.both);
  assert.equal(s.youtrack.writes.length, 0, 'a request the host says is not merged closes nothing');
  assert.ok(s.jose.logs.some((l) => /change request 7 .* not merged/.test(l)));
  s.jose.onHost = null;
  await s.ana.sync.merged({ itemId: s.anaItem, host: 'github', closed: null, number: 7 });
  await until('the unconfirmed merge on the issue', () => s.ana.items.get(s.anaItem).issues?.[0]?.syncReason === 'closing-unchecked', s.both);
  assert.equal(s.youtrack.writes.length, 0);
  await stopAll(s.both);
});

// The owner's rule: no limit on what other members spend unless the owner of the sync switches it on
test("with no call limit, the default, every move of a member's flapping column is written to the tracker", async () => {
  const s = await imported();
  for (let n = 0; n < 10; n += 1) {
    s.ana.items.move(s.anaItem, { status: n % 2 === 0 ? 'in_progress' : 'in_review' });
    await until(`move ${String(n)} on Jose's board`, () => s.jose.items.get(s.joseItem).status === (n % 2 === 0 ? 'in_progress' : 'in_review'), s.both);
  }
  await quiet(s.both);
  assert.ok(s.youtrack.writes.length > SUGGESTED_ITEM_CALLS_PER_HOUR, `${String(s.youtrack.writes.length)} writes`);
  assert.ok(!s.jose.logs.some((l) => l.includes('refused, over budget')), 'nothing refused');
  assert.notEqual(s.jose.items.get(s.joseItem).issues?.[0]?.syncReason, 'rate-limited');
  await stopAll(s.both);
});

test("M4: with the item's call limit switched on, a member's flapping column spends the owner's account within it, then stops", async () => {
  const s = await imported();
  s.jose.callLimits = { memberPerHour: null, itemPerHour: SUGGESTED_ITEM_CALLS_PER_HOUR };
  for (let n = 0; n < 10; n += 1) {
    s.ana.items.move(s.anaItem, { status: n % 2 === 0 ? 'in_progress' : 'in_review' });
    await until(`move ${String(n)} on Jose's board`, () => s.jose.items.get(s.joseItem).status === (n % 2 === 0 ? 'in_progress' : 'in_review'), s.both);
  }
  await quiet(s.both);
  assert.ok(s.youtrack.writes.length <= SUGGESTED_ITEM_CALLS_PER_HOUR, `${String(s.youtrack.writes.length)} writes`);
  assert.ok(s.jose.logs.some((l) => l.includes('refused, over budget') && l.includes(ANA)), 'the refusal names the member');
  assert.ok(s.jose.logs.some((l) => l.startsWith('tracker sync audit: writing move to in_progress') && l.includes(ANA)), 'each write names who asked for it');
  assert.equal(s.jose.items.get(s.joseItem).issues?.[0]?.syncReason, 'rate-limited');
  assert.equal((await s.jose.bridge.view('p1')).rateLimited, 1, 'the Tracker tab can say the budget ran out, and on how many issues');
  await stopAll(s.both);
});

test("L5: a member's own answer to an ask does not cancel it; the owner's does", async () => {
  const s = await imported();
  s.ana.items.move(s.anaItem, { status: 'in_review' });
  await until('the move written', () => s.youtrack.writes.length === 1, s.both);
  // Ana asks for Sync again and, from a modified core, answers it herself so Jose would skip it
  const first = s.youtrack.issues[0];
  if (first) first.state = 'Open';
  await s.ana.sync.syncAgain(s.anaItem, 'youtrack', 'PROJ', 'PROJ-1');
  const ask = await until('the ask', () => s.hub.items.find((i) => i.id === s.meshItem)?.fields[ASK_FIELD] as { id: string } | undefined, s.both);
  await s.hub.call({ person: ANA, device: ANA_DESK }, 'project.append', { project: PROJECT, ops: [{ type: 'item.set', item: s.meshItem, field: ackField('youtrack'), value: ask.id }], chat: 'tracker:youtrack' });
  await until('Jose to do the ask anyway', () => s.youtrack.writes.length === 2, s.both);
  await quiet(s.both);
  assert.equal(s.youtrack.writes.length, 2, 'and only once');
  await stopAll(s.both);
});

test("L1: an op another member tags as the tracker's is an agent's, not Claudio's", async () => {
  const s = await imported();
  await s.hub.call({ person: ANA, device: ANA_DESK }, 'project.append', { project: PROJECT, ops: [{ type: 'item.create', fields: { title: 'Looks imported', type: 'task', status: 'backlog' } }], chat: 'tracker:youtrack' });
  const forged = await until('the forged item on Jose', () => s.jose.items.list({ projectId: 'p1' }).find((i) => i.title === 'Looks imported'), s.both);
  assert.deepEqual([s.jose.items.get(forged.id).history.find((h) => h.change === 'created')?.actor.kind], ['agent']);
  assert.equal(s.ana.items.get(s.anaItem).history.find((h) => h.change === 'created')?.actor.kind, 'system', "the owner's own import still is Claudio's");
  await stopAll(s.both);
});

test('L2, M1: a member cannot take the sync onto another scope by hand; who syncs changing is an event on every device', async () => {
  const hub = new Hub();
  const youtrack = new FakeYoutrack();
  const ana = device(hub, youtrack, ANA, ANA_DESK, true);
  const jose = device(hub, youtrack, JOSE, JOSE_DESK, false);
  const both = [jose, ana];
  await until('Ana to own the sync', () => ana.bridge.route('p1')?.here, both);
  await jose.bridge.view('p1');
  const bea = device(hub, youtrack, BEA, BEA_DESK, false);
  hub.members.push({ person: BEA, name: 'Bea', role: 'member', addedMs: 1, removedMs: null, devices: [{ device: BEA_DESK, name: 'tablet', seq: 1 }] });
  bea.tracker = { ...TRACKER, scope: 'OTHER' };
  bea.configured = true;
  hub.changed();
  await until("Bea to read Ana's sync", () => bea.bridge.route('p1'), [...both, bea]);
  await assert.rejects(bea.bridge.takeOver('p1'), (error: unknown) => error instanceof SharedProjectError && error.reason === 'sync-held');
  // The shared project's owner may move it anywhere, and the move is told
  jose.configured = true;
  jose.tracker = { ...TRACKER, scope: 'MAIN' };
  const view = await jose.bridge.takeOver('p1');
  assert.deepEqual(view.owners.map((o) => [o.me, o.personName]), [[true, 'Jose']]);
  assert.ok(hub.channel.at(-1)?.text.includes('"manual":true') && hub.channel.at(-1)?.text.includes('"scope":"MAIN"'), 'the record carries its scope and that a person took it');
  await until("the change told on Ana's device", () => ana.events.some((e) => e.type === 'mesh.project' && e.change === 'trackers'), [...both, bea]);
  await stopAll([...both, bea]);
});

test('L3: a malformed import is refused before a shared project sync is taken or refused', async () => {
  const s = await imported();
  await assert.rejects(s.ana.importer.importIssues('p1', ['--help']), (error: unknown) => error instanceof Error && 'statusCode' in error && error.statusCode === 400);
  await stopAll(s.both);
});

test('L6: before the bridge runs, a project shared on this device writes nothing to its tracker', async () => {
  const config = tempConfig();
  mkdirSync(config.dataDir, { recursive: true });
  writeFileSync(join(config.dataDir, SHARED_PROJECTS_FILE), JSON.stringify({ v: 1, projects: { p1: { meshProject: PROJECT, since: '2026-12-18T00:00:00Z' } } }));
  const atStart = sharedProjectIdsOnDisk(config.dataDir);
  assert.deepEqual([...atStart], ['p1']);
  const db = new Db(config);
  const items = new WorkItemService({ db, project: () => ({ keyPrefix: 'JOS', columnLimits: {} }) });
  const youtrack = new FakeYoutrack();
  const sync = new TrackerSyncService({ items, project: () => ({ path: '/p', tracker: TRACKER }), access: () => Promise.resolve(youtrack.access(JOSE_DESK)), shared: (id) => (atStart.has(id) ? NOT_READY_ROUTE : null) });
  const item = items.create('p1', { title: 'x' }, undefined, { tracker: 'youtrack', scope: 'PROJ', key: 'PROJ-1', externalId: null, title: 'x', state: 'Open', url: null });
  sync.observe({ type: 'workitem.moved', id: 1, at: '', title: '', projectId: 'p1', itemId: item.id, key: item.key, status: 'in_progress', previousStatus: 'todo', overLimit: false, actor: { kind: 'person' }, cause: null } as unknown as ClaudioEvent);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(youtrack.reached.length, 0);
  // An item links a bounded number of issues (M5)
  for (let n = 2; n <= 20; n += 1) items.linkIssue(item.id, { tracker: 'youtrack', scope: 'PROJ', key: `PROJ-${String(n)}`, externalId: null, title: 'x', state: 'Open', url: null });
  assert.throws(() => items.linkIssue(item.id, { tracker: 'youtrack', scope: 'PROJ', key: 'PROJ-21', externalId: null, title: 'x', state: 'Open', url: null }), (error: unknown) => error instanceof Error && /at most 20/.test(error.message));
});

test("an import under the owner's intake policy is its person's create: it counts where agents may not create, and arrives assigned to every person named", async () => {
  const hub = new Hub();
  hub.policy = { create: 'owner', creators: [], agents: false, arrival: 'people', arrivalPeople: [JOSE, ANA] };
  const youtrack = new FakeYoutrack();
  const jose = device(hub, youtrack, JOSE, JOSE_DESK, true);
  const ana = device(hub, youtrack, ANA, ANA_DESK, false);
  const both = [jose, ana];
  await until('Jose to own the sync', () => jose.bridge.route('p1')?.here, both);
  // The policy reached both devices: Ana may not create there, and no agent may
  await until("the policy on Ana's device", () => ana.shared.policy('p1')?.create.person, both);
  assert.ok(jose.shared.policy('p1')?.create.agent, 'no agent creates items there');

  const result = await jose.importer.importIssues('p1', ['PROJ-2']);
  assert.equal(result.imported.length, 1);
  const assignees = (id: string, d: Device): string[] =>
    (d.items.find(id)?.assignees ?? []).map((a) => (a.kind === 'person' ? (a.person ?? '') : a.kind)).sort();
  const anaItem = await until("the import on Ana's board, assigned to both", () => ana.items.list({ projectId: 'p1' }).find((i) => i.title === 'Export orders as CSV' && assignees(i.id, ana).length === 2), both);
  assert.deepEqual(assignees(anaItem.id, ana), [JOSE, ANA].sort());
  const create = hub.appends.find((a) => a.ops.some((op) => op.type === 'item.create'));
  assert.equal(create?.chat, 'tracker:youtrack', "the create is tagged as the tracker's");
  const joseItem = result.imported[0]?.itemId ?? '';
  await until("the arrival's assignees on Jose's own row", () => assignees(joseItem, jose).length === 2, both);
  // Written by the device that syncs: Claudio's act on Ana's device, never an agent's assignment
  assert.equal(ana.items.history(anaItem.id).find((h) => h.change === 'created')?.actor.kind, 'system');
  await stopAll(both);
});
