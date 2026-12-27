import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { Orchestration, OrchestrationSpec } from '@claudio/shared';
import { Core, PlacementError } from '../src/index.ts';
import { parsePlaceTask, PLACED_TASK_FIELDS } from '../src/placement/target.ts';
import type { ForwardInboundHandler } from '../src/mesh/index.ts';
import { fakeMesh, type FakeDevice } from './mesh-fake-pair.ts';
import { bareRemote, cloneOf, deviceConfig, git, until } from './placement-rig.ts';

/*
 * Placement between two whole cores (docs/mesh-placement.md). A and B each run behind a fake
 * `claudio-mesh` daemon that forwards to the other's (mesh-fake-pair.ts), and B serves the
 * placement calls through its own `PlacementTarget` (the API mounts the same calls as routes; its
 * test is apps/api/test/mesh-placement.test.ts). The project's remote is a local bare repository,
 * and each device has its own clone: the branch really travels through it.
 */

process.env.FAKE_CLAUDE_LOGGED_IN = '1';

const scratch = mkdtempSync(join(tmpdir(), 'placement-devices-'));
const mesh = fakeMesh(scratch, ['A', 'B']);
const [A, B] = mesh.devices as [FakeDevice, FakeDevice];
const remote = bareRemote(scratch);
const cloneA = cloneOf(remote, join(scratch, 'clone-a'));
const cloneB = cloneOf(remote, join(scratch, 'clone-b'));

const cores: Core[] = [];
let a: Core;
let b: Core;

/** B's placement calls, as the API's routes answer them */
function serve(core: Core): ForwardInboundHandler {
  return {
    async http(request, reply) {
      const chunks: Buffer[] = [];
      for await (const chunk of request.body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      const text = Buffer.concat(chunks).toString('utf8');
      const body: unknown = text ? JSON.parse(text) : undefined;
      const url = new URL(request.path, 'http://device');
      const target = core.placement.target;
      let status = 200;
      let answer: unknown;
      try {
        const task = /^\/api\/placement\/tasks\/([^/]+)(\/deliver|\/stop)?$/.exec(url.pathname);
        if (request.method === 'GET' && url.pathname === '/api/placement/probe') answer = target.probe(request.actor, url.searchParams.get('remote'));
        else if (request.method === 'POST' && url.pathname === '/api/placement/tasks') {
          const taken = await target.accept(request.actor, body);
          status = taken.created ? 201 : 200;
          answer = taken.status;
        } else if (task?.[1] && !task[2] && request.method === 'GET') answer = target.status(request.actor, task[1]);
        else if (task?.[1] && task[2] === '/deliver') answer = await target.deliver(request.actor, task[1]);
        else if (task?.[1] && task[2] === '/stop') answer = await target.stop(request.actor, task[1]);
        else {
          status = 404;
          answer = { error: 'no such route' };
        }
      } catch (error) {
        status = error instanceof PlacementError ? error.statusCode : 500;
        answer = { error: (error as Error).message, ...(error instanceof PlacementError ? { code: error.code } : {}) };
      }
      reply.head(status, { 'content-type': 'application/json' });
      reply.end(JSON.stringify(answer));
    },
  };
}

async function device(fake: FakeDevice, clone: string): Promise<Core> {
  const core = new Core(deviceConfig(join(scratch, fake.name), mesh, fake));
  cores.push(core);
  core.mesh.serveForwarded(serve(core));
  core.orchestrator.placementPollMs = 50;
  core.orchestrator.placementUpkeepMs = 50;
  await core.importProject({ path: clone });
  await core.placement.settings.update({ enabled: true });
  return core;
}

before(async () => {
  a = await device(A, cloneA);
  b = await device(B, cloneB);
  await until('B serving, as A sees it', async () => (await a.mesh.myDevices()).find((d) => d.device === B.device)?.serves);
});

after(async () => {
  for (const core of cores) await core.shutdown().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const graph = (name: string, tasks: OrchestrationSpec['tasks']): OrchestrationSpec => ({ name, cwd: cloneA, worktree: true, permissionMode: 'acceptEdits', tasks });

async function settled(core: Core, id: string, ms = 60_000): Promise<Orchestration> {
  return until(`orchestration ${id} to settle`, () => {
    const orch = core.orchestrator.get(id);
    return orch && orch.status !== 'running' ? orch : null;
  }, ms);
}

test('a task pinned to another device runs there, and its branch comes back through the remote and is integrated here', async () => {
  const started = a.orchestrator.create(
    graph('pinned', [
      { id: 'api', name: 'API', prompt: 'FAKE-WRITE api.txt server', device: 'B' },
      { id: 'shell', name: 'Shell', prompt: 'FAKE-WRITE shell.txt electron', dependsOn: ['api'] },
    ]),
  );
  const orch = await settled(a, started.id);
  assert.equal(orch.status, 'completed', orch.tasks.map((t) => `${t.id}: ${String(t.error)}`).join('; '));
  const api = orch.tasks.find((t) => t.id === 'api');
  assert.equal(api?.placement?.device, B.device);
  assert.equal(api?.placement?.deviceName, 'B');
  assert.equal(api?.placement?.state, 'delivered');
  assert.equal(api?.placement?.pinned, true);
  assert.ok(api?.placement?.remoteChatId, 'the chat on B is named, to open through the gateway');
  // The worker ran on B, in B's clone, from the base A pushed
  const there = b.orchestrator.get(api?.placement?.remoteOrchestrationId ?? '');
  assert.equal(there?.placedFrom?.device, A.device);
  assert.equal(there?.placedFrom?.taskId, 'api');
  assert.ok(there?.tasks[0]?.worktree?.startsWith(cloneB));
  assert.equal(there?.integration ?? null, null, 'B hands the branch back instead of integrating it');
  // Its dependant here built on what came back, and the integration holds both
  assert.match(orch.tasks.find((t) => t.id === 'shell')?.result ?? '', /api\.txt/);
  assert.equal(orch.integration?.status, 'merged');
  assert.equal(git(cloneA, 'show', `${orch.integration?.branch ?? ''}:api.txt`), 'server');
  assert.equal(git(cloneA, 'show', `${orch.integration?.branch ?? ''}:shell.txt`), 'electron');
  // The refs it travelled through are gone from the remote once it was back
  await until('the placement refs removed from the remote', () => git(remote, 'for-each-ref', 'refs/claudio/') === '');
});

test('stopping the graph here stops the task on the device that runs it', async () => {
  const gate = join(scratch, 'never');
  const started = a.orchestrator.create(graph('stopped', [{ id: 'slow', name: 'Slow', prompt: `FAKE-WAIT-FOR ${gate}`, device: B.device }]));
  const placed = await until('the task running on B', () => {
    const task = a.orchestrator.get(started.id)?.tasks[0];
    return task?.placement?.state === 'running' && task.placement.remoteOrchestrationId ? task.placement : null;
  });
  a.orchestrator.stop(started.id);
  const there = await until('the graph on B stopped', () => {
    const orch = b.orchestrator.get(placed.remoteOrchestrationId ?? '');
    return orch?.status === 'stopped' ? orch : null;
  });
  assert.equal(there.tasks[0]?.status, 'stopped');
  assert.equal(a.orchestrator.get(started.id)?.tasks[0]?.placement?.state, 'stopped');
  // Nothing of it is left on the remote, nor B's copy of its base
  await until('the refs of the stopped task gone from the remote', () => !git(remote, 'for-each-ref', 'refs/claudio/').includes(placed.placementId));
  assert.equal(git(cloneB, 'for-each-ref', `refs/claudio/placement/${placed.placementId}`), '');
  await until('the stop acknowledged', () => a.orchestrator.get(started.id)?.tasks[0]?.placement?.stopOwed === false);
});

test("a placed task runs under the stricter of the target's guards and the graph's: only what tightens travels", async () => {
  const started = a.orchestrator.create({
    ...graph('guards', [{ id: 'g', name: 'G', prompt: 'FAKE-WRITE g.txt guarded', device: 'B' }]),
    guards: { enabled: false, rules: { push: false, 'protect-configs': true } },
  });
  const placed = await until('the task placed on B', () => a.orchestrator.get(started.id)?.tasks[0]?.placement?.remoteOrchestrationId);
  assert.deepEqual(b.orchestrator.get(placed)?.guards, { rules: { 'protect-configs': true } });
  await settled(a, started.id);
});

test("the target names the caller from its own device list, and a task another device is taking reads as unknown to the others", async () => {
  const placementId = '3f8fad5b-d9cb-469f-a165-70867728950e';
  const base = git(cloneA, 'rev-parse', 'HEAD');
  git(cloneA, 'push', '-q', 'origin', `${base}:refs/claudio/placement/${placementId}/base`);
  const request = {
    placementId,
    remote,
    baseCommit: base,
    fromName: 'Spoofed',
    orchestration: { id: 'o', name: 'direct', objective: null, model: null, effort: null, permissionMode: 'acceptEdits', allowedTools: [], permissionPrompts: 'none', maxAttempts: 1 },
    task: { id: 'd', name: 'D', prompt: 'FAKE-WRITE d.txt direct' },
  };
  const first = b.placement.target.accept(`device:${A.device}`, request);
  // While A's is being taken, another device asking for the same id learns nothing of it
  await assert.rejects(b.placement.target.accept(`device:${'c'.repeat(64)}`, request), (e: unknown) => e instanceof PlacementError && e.code === 'placement.not-found');
  const taken = await first;
  assert.equal(taken.created, true);
  assert.equal(b.orchestrator.get(taken.status.orchestrationId)?.placedFrom?.deviceName, 'A');
  b.orchestrator.stop(taken.status.orchestrationId);
  git(cloneA, 'push', '-q', 'origin', `:refs/claudio/placement/${placementId}/base`);
});

test('with placement off a task runs here as before, and one pinned to another device fails saying why', async () => {
  await a.placement.settings.update({ enabled: false });
  try {
    const plain = await settled(a, a.orchestrator.create(graph('off', [{ id: 'here', name: 'Here', prompt: 'FAKE-WRITE here.txt local' }])).id);
    assert.equal(plain.status, 'completed');
    assert.equal(plain.tasks[0]?.placement ?? null, null);
    const pinned = await settled(a, a.orchestrator.create(graph('off-pinned', [{ id: 'there', name: 'There', prompt: 'FAKE-WRITE x.txt y', device: 'B' }])).id);
    assert.equal(pinned.status, 'waiting');
    assert.match(pinned.tasks[0]?.error ?? '', /pinned to B: placement is off on this device/);
  } finally {
    await a.placement.settings.update({ enabled: true });
  }
});

test('a task pinned to a device that does not exist fails with the reason, and a pin needs worktrees', async () => {
  const orch = await settled(a, a.orchestrator.create(graph('unknown', [{ id: 'there', name: 'There', prompt: 'FAKE-WRITE x.txt y', device: 'PC-Nowhere' }])).id);
  assert.match(orch.tasks[0]?.error ?? '', /PC-Nowhere is not one of your devices/);
  assert.throws(() => a.orchestrator.create({ ...graph('shared', [{ id: 't', name: 't', prompt: 'p', device: 'B' }]), worktree: false }), /needs the graph engine with a worktree per task/);
});

// M6 of the review of the owner-devices and worker-mesh changes: the person's `meshTools: false` was
// dropped from a task placed on another device, which then applied its own default (on)
test("the person's no to the coordination tools travels with a placed task, the graph's and the task's own", async () => {
  for (const [what, spec] of [
    ["the graph's", { ...graph('mesh-graph', [{ id: 'm', name: 'M', prompt: 'FAKE-WRITE m.txt quiet', device: 'B' }]), meshTools: false }],
    ["the task's", graph('mesh-task', [{ id: 'm', name: 'M', prompt: 'FAKE-WRITE m.txt quiet', device: 'B', meshTools: false }])],
  ] as const) {
    const started = a.orchestrator.create(spec);
    const placed = await until(`${what} task placed on B`, () => a.orchestrator.get(started.id)?.tasks[0]?.placement?.remoteOrchestrationId);
    assert.equal(b.orchestrator.get(placed)?.tasks[0]?.meshTools, false, what);
    await settled(a, started.id);
  }
});

// Every field of a task that changes how its worker runs either travels with a placed task or is
// named here as one that stays on the entry device, with why: a new field fails the type check of
// `PLACED_TASK_FIELDS` until someone decides, and this test until the decision holds
test('every behavioural field of a task is carried to the device that runs it, or explicitly kept here', () => {
  const carried = Object.entries(PLACED_TASK_FIELDS).filter(([, how]) => how === 'carried').map(([field]) => field).sort();
  assert.deepEqual(carried, ['effort', 'id', 'limits', 'meshTools', 'model', 'name', 'prompt']);
  const request = {
    placementId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    remote: 'git@example.com:shop.git',
    baseCommit: 'a'.repeat(40),
    fromName: 'A',
    orchestration: { id: 'o', name: 'g', objective: null, model: null, effort: null, permissionMode: 'acceptEdits', allowedTools: [], permissionPrompts: 'none', maxAttempts: 1 },
    task: { id: 't', name: 'T', prompt: 'p', model: 'sonnet', effort: 'high', limits: { maxCostUsd: 2 }, meshTools: false },
  };
  const parsed = parsePlaceTask(request);
  for (const field of carried) assert.deepEqual((parsed.task as Record<string, unknown>)[field], (request.task as Record<string, unknown>)[field], field);
  assert.throws(() => parsePlaceTask({ ...request, task: { ...request.task, meshTools: 'no' } }), /meshTools/);
});

// Last: B goes away for good
test('a device that goes off mid-task leaves the task interrupted, naming it, and a retry runs it here', async () => {
  const gate = join(scratch, 'gate-off');
  const pinnedGraph = a.orchestrator.create(graph('off-mid-task-pinned', [{ id: 'cut', name: 'Cut', prompt: `FAKE-WAIT-FOR ${gate}\nFAKE-WRITE cut.txt done`, device: 'B' }]));
  await until('the task running on B', () => a.orchestrator.get(pinnedGraph.id)?.tasks[0]?.placement?.state === 'running');
  await b.shutdown();
  const lost = await until('the task interrupted', () => {
    const orch = a.orchestrator.get(pinnedGraph.id);
    return orch?.tasks[0]?.status === 'interrupted' ? orch : null;
  });
  assert.equal(lost.tasks[0]?.placement?.state, 'lost');
  assert.match(lost.tasks[0]?.error ?? '', /^B went off mid-task; retry it to run it here/);
  assert.equal(lost.status, 'waiting', 'nothing runs it again until a person decides');
  writeFileSync(gate, '');
  a.orchestrator.retryTask(pinnedGraph.id, 'cut');
  const done = await settled(a, pinnedGraph.id);
  assert.equal(done.status, 'completed', String(done.tasks[0]?.error));
  assert.equal(done.tasks[0]?.placement?.state, 'returned', 'it ran here');
  // B is gone, so A deletes the refs itself
  await until('the refs of the lost task gone from the remote', () => git(remote, 'for-each-ref', 'refs/claudio/') === '');
  assert.ok(existsSync(done.tasks[0]?.worktree ?? ''), 'in its worktree on this device');
  assert.equal(git(cloneA, 'show', `${done.integration?.branch ?? ''}:cut.txt`), 'done');
});

