import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { ClaudioEvent, ProjectTrackerSettings } from '@claudio/shared';
import { Db } from '../src/db.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import type { HostCall } from '../src/hosts/code-host.ts';
import type { HostResult } from '../src/hosts/exec.ts';
import { MeshError, type MeshMethods, type MeshProjectAppend, type MeshProjectAuthor, type MeshProjectItem, type MeshProjectMember, type MeshProjectPost, type MeshServiceEvent } from '../src/mesh/index.ts';
import { SHARED_PROJECTS_FILE, SharedProjectError, SharedProjects } from '../src/shared-projects.ts';
import { TrackerImportService, type TrackerAccess } from '../src/trackers/import.ts';
import { MeshTrackerSync } from '../src/trackers/mesh-bridge.ts';
import { externalField } from '../src/trackers/mesh-sync.ts';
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
const PROJECT = 'f'.repeat(64);

/** One shared project's log as the daemon projects it, read by every device */
class Hub {
  readonly items: MeshProjectItem[] = [];
  readonly channel: MeshProjectPost[] = [];
  readonly appends: Array<{ device: string; ops: MeshProjectAppend[]; chat: string | null }> = [];
  readonly members: MeshProjectMember[] = [
    { person: JOSE, name: 'Jose', role: 'owner', addedMs: 1, removedMs: null, devices: [{ device: JOSE_DESK, name: 'desk', seq: 1 }] },
    { person: ANA, name: 'Ana', role: 'member', addedMs: 1, removedMs: null, devices: [{ device: ANA_DESK, name: 'laptop', seq: 1 }] },
  ];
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
          counts: { ops: this.seq, effective: this.seq, excluded: 0, waiting: 0, pending: 0 },
        });
      case 'project.members':
        return answer({ project: PROJECT, owner: JOSE, head: 'head', members: structuredClone(this.members), entries: [], offChain: 0 });
      case 'project.log':
        return answer({ project: PROJECT, ops: [], more: false, heads: {}, history: [] });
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
      case 'item.create':
        this.items.push({ id, rank, fields: { ...(op.fields ?? {}) }, createdBy: by, createdMs: this.clock(), updatedMs: this.clock(), conflicts: [], comments: [], claims: [] });
        return { op: id, item: id };
      case 'item.set':
        item(op.item).fields[op.field] = op.value;
        return { op: id, item: op.item };
      case 'item.move': {
        const moved = item(op.item);
        if (op.status) moved.fields.status = op.status;
        moved.rank = rank;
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
  /** This device's clock, which the bridge reads ownership by */
  offsetMs: number;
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
  const self = { configured, offsetMs: 0 } as Device;
  const project = (projectId: string): { path: string; tracker: ProjectTrackerSettings | null } | null => (projectId === 'p1' ? { path: '/p', tracker: self.configured ? TRACKER : null } : null);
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
    beforeLeave: (projectId, meshProject) => bridge?.beforeLeave(projectId, meshProject) ?? Promise.resolve(),
  });
  bridge = new MeshTrackerSync({
    shared,
    mesh,
    items,
    projects: () => ['p1'],
    tracker: () => (self.configured ? TRACKER : null),
    sync: () => sync,
    observe,
    now: () => Date.now() + self.offsetMs,
    takeoverJitterMs: 0,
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
  await ana.sync.merged({ itemId: anasItem.id, host: 'github', closed: null });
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
