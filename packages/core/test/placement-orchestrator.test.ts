import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { Orchestration, OrchestrationSpec, PlacedTaskStatus } from '@claudio/shared';
import { ChatManager } from '../src/chats.ts';
import { Db } from '../src/db.ts';
import { MeshError } from '../src/mesh/protocol.ts';
import { Orchestrator } from '../src/orchestrator.ts';
import type { PlacementDecision, PlaceQuery, TaskPlacer } from '../src/placement/index.ts';
import { tempConfig } from './helpers.ts';

/*
 * What the orchestrator does with placement, against a placer that records every call
 * (docs/mesh-placement.md): one hop only, and a placement that ends owes its device a stop and
 * the remote its refs until both are done, a restart included.
 */

const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const B = 'b'.repeat(64);

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'placement-orch-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Someone');
  git('config', 'user.email', 'someone@example.com');
  writeFileSync(join(dir, 'README.md'), 'project\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
  return dir;
}

/** A placer that would send every task to B, and records what it was asked */
class RecordingPlacer implements TaskPlacer {
  readonly calls: string[] = [];
  /** What each decision was asked */
  readonly queries: PlaceQuery[] = [];
  /** This device's placement setting */
  on = true;
  /** What each stop answers, in turn; past the list, it is acknowledged */
  stops: Array<Error | null> = [];
  enabled(): boolean {
    return this.on;
  }
  async decide(query: PlaceQuery): Promise<PlacementDecision> {
    this.calls.push('decide');
    this.queries.push(query);
    return { kind: 'device', device: B, name: 'B', pinned: false, reason: 'test' };
  }
  async start(): Promise<{ status: PlacedTaskStatus; baseCommit: string }> {
    this.calls.push('start');
    throw new Error('B refused');
  }
  async status(): Promise<PlacedTaskStatus> {
    throw new Error('not here');
  }
  async deliver(): Promise<{ commit: string | null }> {
    throw new Error('not here');
  }
  async stop(): Promise<void> {
    this.calls.push('stop');
    const answer = this.stops.shift();
    if (answer) throw answer;
  }
  async release(): Promise<boolean> {
    this.calls.push('release');
    return true;
  }
  goneForGood(): boolean {
    return false;
  }
  lost(): string | null {
    return null;
  }
  nameOf(): string {
    return 'B';
  }
}

function rig(): { orchestrator: Orchestrator; placer: RecordingPlacer; db: Db; cwd: string; config: ReturnType<typeof tempConfig> } {
  const config = { ...tempConfig(), claudeBin: FAKE_CLAUDE };
  const db = new Db(config);
  const orchestrator = new Orchestrator(config, new ChatManager(config, db), db);
  const placer = new RecordingPlacer();
  orchestrator.placer = placer;
  orchestrator.placementPollMs = 10;
  orchestrator.placementUpkeepMs = 10;
  return { orchestrator, placer, db, cwd: repo(), config };
}

async function settled(orchestrator: Orchestrator, id: string): Promise<Orchestration> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const orch = orchestrator.get(id);
    if (orch && orch.status !== 'running') return orch;
    if (Date.now() > deadline) throw new Error('the graph never settled');
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function until(what: string, probe: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const spec = (cwd: string, tasks: OrchestrationSpec['tasks']): OrchestrationSpec => ({ name: 'g', cwd, worktree: true, permissionMode: 'acceptEdits', tasks });

test('a graph another device placed here is never placed again, whatever the setting here', async () => {
  const { orchestrator, placer, db, cwd } = rig();
  const base = execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const placed = orchestrator.createPlaced(spec(cwd, [{ id: 't', name: 't', prompt: 'FAKE-WRITE t.txt here' }]), { placementId: '0f8fad5b-d9cb-469f-a165-70867728950e', device: 'a'.repeat(64), deviceName: 'A', orchestrationId: 'o', taskId: 't' }, base);
  const done = await settled(orchestrator, placed.id);
  assert.equal(done.status, 'completed', String(done.tasks[0]?.error));
  assert.deepEqual(placer.calls, [], 'the placer was never asked');
  assert.throws(() => orchestrator.createPlaced(spec(cwd, [{ id: 't', name: 't', prompt: 'p', device: 'C' }]), { placementId: '1f8fad5b-d9cb-469f-a165-70867728950e', device: 'a'.repeat(64), deviceName: 'A', orchestrationId: 'o', taskId: 't' }, base), /not placed again/);
  orchestrator.close();
  db.close();
});

test('a graph a chat or another device launched pins nothing and is never placed', async () => {
  const { orchestrator, placer, db, cwd } = rig();
  assert.throws(
    () => orchestrator.create(spec(cwd, [{ id: 't', name: 't', prompt: 'p', device: 'C' }]), { noPlacement: true }),
    (error: Error & { statusCode?: number; reason?: string }) => error.statusCode === 403 && error.reason === 'placement.not-allowed',
  );
  const launched = orchestrator.create(spec(cwd, [{ id: 't', name: 't', prompt: 'FAKE-WRITE t.txt here' }]), { noPlacement: true });
  assert.equal(launched.noPlacement, true);
  const done = await settled(orchestrator, launched.id);
  assert.equal(done.status, 'completed', String(done.tasks[0]?.error));
  assert.deepEqual(placer.calls, []);
  orchestrator.close();
  db.close();
});

test("the launch's switch overrides this device's setting for its own tasks: 'here' asks nobody, 'devices' places with the setting off", async () => {
  const { orchestrator, placer, db, cwd } = rig();
  const here = orchestrator.create({ ...spec(cwd, [{ id: 't', name: 't', prompt: 'FAKE-WRITE t.txt here' }]), placement: 'here' });
  assert.equal(here.placement, 'here');
  assert.equal((await settled(orchestrator, here.id)).status, 'completed');
  assert.deepEqual(placer.calls, [], "'here' never asks the placer");
  assert.equal(orchestrator.specOf(here.id).placement, 'here', 'a relaunch keeps the choice');

  placer.on = false;
  const devices = orchestrator.create({ ...spec(cwd, [{ id: 't', name: 't', prompt: 'FAKE-WRITE t.txt here' }]), placement: 'devices' });
  await settled(orchestrator, devices.id);
  assert.equal(placer.queries[0]?.wanted, true, "'devices' asks with the setting off");

  assert.throws(() => orchestrator.create({ ...spec(cwd, [{ id: 't', name: 't', prompt: 'p' }]), placement: 'anywhere' as never }), /placement must be/);
  orchestrator.close();
  db.close();
});

test("a device that could not take an unpinned task leaves the task here, and its base's refs are deleted and the device told to stop", async () => {
  const { orchestrator, placer, db, cwd } = rig();
  const launched = orchestrator.create(spec(cwd, [{ id: 't', name: 't', prompt: 'FAKE-WRITE t.txt here' }]));
  const done = await settled(orchestrator, launched.id);
  assert.equal(done.status, 'completed', String(done.tasks[0]?.error));
  assert.equal(done.tasks[0]?.placement?.state, 'returned');
  await until('the stop and the refs done', () => placer.calls.includes('stop') && placer.calls.includes('release'));
  await until('the placement owes nothing', () => orchestrator.get(launched.id)?.tasks[0]?.placement?.stopOwed === false && orchestrator.get(launched.id)?.tasks[0]?.placement?.refsCleared === true);
  orchestrator.close();
  db.close();
});

test('a hand-over a restart cut is told to stop, again until the device acknowledges it, and its refs are deleted', async () => {
  const { orchestrator: first, db, cwd, config } = rig();
  first.placer = null;
  const launched = first.create(spec(cwd, [{ id: 't', name: 't', prompt: 'FAKE-WAIT-FOR /nonexistent/never' }]));
  first.stop(launched.id);
  first.close();
  // As the store holds it when the process died during the hand-over
  const stored = db.loadOrchestrations().find((o) => o.id === launched.id) as Orchestration;
  stored.status = 'running';
  stored.endedAt = null;
  const task = stored.tasks[0];
  assert.ok(task);
  task.status = 'running';
  task.placement = { placementId: '2f8fad5b-d9cb-469f-a165-70867728950e', device: B, deviceName: 'B', pinned: true, reason: 'pinned to B', state: 'starting', baseCommit: '', remoteOrchestrationId: null, remoteChatId: null, remoteStatus: null, resultCommit: null, lastSeenAt: null, failures: 0, refsCleared: false };
  db.saveOrchestrations([stored]);

  const again = new Orchestrator({ ...config, claudeBin: FAKE_CLAUDE }, new ChatManager(config, db), db);
  const placer = new RecordingPlacer();
  placer.stops = [new MeshError('device-offline', 'B is offline')];
  again.placer = placer;
  again.placementPollMs = 10;
  again.placementUpkeepMs = 10;
  again.recover();
  await until('the stop acknowledged', () => again.get(launched.id)?.tasks[0]?.placement?.stopOwed === false);
  assert.equal(placer.calls.filter((c) => c === 'stop').length, 2, 'asked again after the device was off');
  assert.ok(placer.calls.includes('release'));
  const after = again.get(launched.id);
  assert.equal(after?.tasks[0]?.status, 'interrupted');
  assert.equal(after?.tasks[0]?.placement?.state, 'lost');
  again.close();
  db.close();
});
