import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_PLACEMENT_CANDIDATE_REASON, MAX_PLACEMENT_CANDIDATES, type MyDevice, type Orchestration, type OrchestrationSpec, type PlacementCapacity } from '@claudio/shared';
import { choosePlacement, headroom, weighCandidates, MAX_PLACED_IN_FLIGHT, MAX_PLACED_KEPT, MAX_PROBES, parsePlaceTask, placedStatusOf, PLACEMENT_SETTINGS_FILE, PlacementEntry, PlacementError, PlacementSettingsStore, PlacementTarget, publicUrlOf, tighteningOnly, worthAsking, type PlacementCandidate, type PlacementDecision } from '../src/placement/index.ts';
import { sensitiveRead } from '../src/mesh/gateway.ts';

const B_ID = 'b'.repeat(64);

/*
 * The placement policy (docs/mesh-placement.md): a pure function of what the person's devices said
 * about themselves. And the target's refusals, before any git or orchestration work.
 */

const GiB = 1024 ** 3;
const room = (over: Partial<PlacementCapacity> = {}): PlacementCapacity => ({ cpus: 16, load1: 1, memTotalBytes: 32 * GiB, memAvailableBytes: 24 * GiB, runSlots: 8, runsActive: 0, ...over });
const busy = room({ load1: 14, memAvailableBytes: 4 * GiB, runsActive: 7 });

function device(name: string, over: Partial<PlacementCandidate> = {}): PlacementCandidate {
  return { device: name.toLowerCase().padEnd(64, '0'), name, self: false, online: true, fit: 'ok', serves: true, capacity: room(), clone: true, accepts: true, ...over };
}
const here = (capacity: PlacementCapacity | null = room()): PlacementCandidate => device('Here', { self: true, capacity });

const where = (decision: PlacementDecision): string => (decision.kind === 'device' ? decision.name : decision.kind === 'here' ? 'here' : `refused:${decision.code}`);

test('a task stays here while this device has as much room as the others: moving it costs a push and a fetch', () => {
  assert.equal(where(choosePlacement([here(), device('Rati')], { pinned: null })), 'here');
});

test('a busy device sends a task to the device with the most room', () => {
  const decision = choosePlacement([here(busy), device('Rati', { capacity: room({ load1: 6 }) }), device('Lab')], { pinned: null });
  assert.equal(where(decision), 'Lab');
  assert.equal(decision.kind === 'device' && decision.pinned, false);
  assert.match(decision.kind === 'device' ? decision.reason : '', /^Lab has more room/);
});

test('a device without a clone of the project, with its setting off, off, out of range or not serving is never chosen', () => {
  const others = [
    device('NoClone', { clone: false }),
    device('Off', { online: false }),
    device('Refuses', { accepts: false }),
    device('Old', { fit: 'device-too-old' }),
    device('Silent', { serves: false }),
    device('Unasked', { clone: null }),
  ];
  assert.equal(where(choosePlacement([here(busy), ...others], { pinned: null })), 'here');
});

test('a device with no free slot or too little memory is not chosen unpinned, and this device is the fallback', () => {
  const full = device('Full', { capacity: room({ runsActive: 8 }) });
  const tight = device('Tight', { capacity: room({ memAvailableBytes: 100 * 1024 * 1024 }) });
  const decision = choosePlacement([here(room({ runsActive: 8, load1: 16 })), full, tight], { pinned: null });
  assert.equal(where(decision), 'here');
  assert.match(decision.kind === 'here' ? decision.reason : '', /no other device of yours can take it/);
});

test('a placement records every device it weighed, the chosen one first, each with why it lost', () => {
  const decision = choosePlacement(
    [
      here(busy),
      device('Rati', { capacity: room({ load1: 6 }), asked: true }),
      device('Lab', { asked: true }),
      device('NoClone', { clone: false, asked: true }),
      device('Off', { online: false }),
      device('Full', { capacity: room({ runsActive: 8 }) }),
      device('Quiet', { accepts: null, clone: null, asked: true }),
      device('Later', { accepts: null, clone: null }),
    ],
    { pinned: null },
  );
  assert.equal(where(decision), 'Lab');
  const rows = decision.kind === 'device' ? (decision.candidates ?? []) : [];
  assert.deepEqual(
    rows.map((c) => [c.name, c.chosen, c.code]),
    [
      ['Lab', true, null],
      ['Here', false, 'outscored'],
      ['Later', false, 'not-asked'],
      ['NoClone', false, 'no-clone'],
      ['Off', false, 'device-offline'],
      ['Quiet', false, 'unreachable'],
      ['Rati', false, 'outscored'],
      ['Full', false, 'no-room'],
    ].sort((a, b) => (a[1] === b[1] ? 0 : a[1] ? -1 : 1)),
  );
  assert.match(rows[0]?.reason ?? '', /^Lab has the most room/);
  assert.match(rows.find((c) => c.name === 'Here')?.reason ?? '', /for staying, against Lab's/);
  assert.match(rows.find((c) => c.name === 'Rati')?.reason ?? '', /^Rati's room 0\.\d\d against Lab's/);
  assert.ok(rows.every((c) => c.score === null || (c.score >= 0 && c.score <= 1)));
});

test("a placement's record is bounded in rows and in each reason, and a pinned task weighs its device only", () => {
  const many = Array.from({ length: MAX_PLACEMENT_CANDIDATES + 10 }, (_, i) => device(`D${String(i).padStart(2, '0')}${'x'.repeat(300)}`, { online: false }));
  const rows = weighCandidates([here(busy), device('Lab'), ...many], device('Lab').device, false);
  assert.equal(rows.length, MAX_PLACEMENT_CANDIDATES);
  assert.equal(rows[0]?.name, 'Lab');
  assert.ok(rows.every((c) => c.reason.length <= MAX_PLACEMENT_CANDIDATE_REASON));
  const pinned = choosePlacement([here(), device('Rati'), device('Lab')], { pinned: 'Rati' });
  assert.deepEqual(pinned.kind === 'device' ? pinned.candidates?.map((c) => [c.name, c.chosen, c.reason]) : null, [['Rati', true, 'pinned to Rati']]);
});

test('a pinned task goes to its device by name or id, even full, and to nothing else', () => {
  const full = device('Rati', { capacity: room({ runsActive: 8 }) });
  assert.equal(where(choosePlacement([here(busy), full, device('Lab')], { pinned: 'rati' })), 'Rati');
  assert.equal(where(choosePlacement([here(), full], { pinned: full.device })), 'Rati');
  assert.equal(where(choosePlacement([here(busy), full], { pinned: 'Here' })), 'here');
});

test('a pinned task that cannot run on its device is refused with the reason', () => {
  const cases: Array<[Partial<PlacementCandidate>, string, RegExp]> = [
    [{ online: false }, 'device-offline', /Rati is off/],
    [{ clone: false }, 'no-clone', /no clone of the project/],
    [{ accepts: false }, 'not-accepting', /placement setting is off/],
    [{ fit: 'this-too-old' }, 'version-mismatch', /update this device/],
    [{ serves: false }, 'not-serving', /does not serve/],
    [{ clone: null, accepts: null }, 'unreachable', /did not answer/],
  ];
  for (const [over, code, reason] of cases) {
    const decision = choosePlacement([here(), device('Rati', over)], { pinned: 'Rati' });
    assert.equal(where(decision), `refused:${code}`);
    assert.match(decision.kind === 'refused' ? decision.reason : '', reason);
  }
  assert.equal(where(choosePlacement([here(), device('Rati')], { pinned: 'Nowhere' })), 'refused:unknown-device');
  assert.equal(where(choosePlacement([here(), device('Rati'), device('rati', { device: 'f'.repeat(64) })], { pinned: 'Rati' })), 'refused:ambiguous-device');
});

test('only devices that could beat this one are asked about the project, best first and at most a few', () => {
  const many = ['A', 'B', 'C', 'D', 'E'].map((n, i) => device(n, { clone: null, accepts: null, capacity: room({ load1: i }) }));
  const asked = worthAsking([here(busy), ...many, device('Unknown', { capacity: null }), device('Off', { online: false })]);
  assert.deepEqual(asked.map((c) => c.name), ['A', 'B', 'C'].slice(0, MAX_PROBES));
  assert.deepEqual(worthAsking([here(), ...many]), [], 'an idle device asks nobody');
  assert.deepEqual(worthAsking([here(busy), device('Unknown', { capacity: null })]).map((c) => c.name), ['Unknown'], 'a capacity not reported yet is asked for');
});

test('headroom weighs free slots most, then CPU, then memory, and stays between 0 and 1', () => {
  assert.equal(headroom(room({ load1: 0, memAvailableBytes: 32 * GiB })), 1);
  assert.equal(headroom(room({ runsActive: 8, load1: 40, memAvailableBytes: 0 })), 0);
  assert.ok(headroom(room({ runsActive: 4 })) < headroom(room({ load1: 8 })));
});

// ---------- the target's refusals ----------

const settingsIn = (enabled: boolean): PlacementSettingsStore => {
  const dir = mkdtempSync(join(tmpdir(), 'placement-settings-'));
  writeFileSync(join(dir, PLACEMENT_SETTINGS_FILE), JSON.stringify({ enabled }));
  return new PlacementSettingsStore(dir);
};

function target(enabled: boolean, orchestrations: Orchestration[] = []): PlacementTarget {
  return new PlacementTarget({
    settings: settingsIn(enabled),
    orchestrations: {
      createPlaced: (_spec: OrchestrationSpec) => {
        throw new Error('not here');
      },
      list: () => orchestrations,
      stop: (id) => orchestrations.find((o) => o.id === id) as Orchestration,
    },
    clones: () => [{ path: '/projects/app', remote: 'git@github.com:me/app.git' }],
    capacity: () => room(),
  });
}

const refusal = (code: string) => (error: unknown) => error instanceof PlacementError && error.code === code;
const ME = `device:${'a'.repeat(64)}`;

test('the placement setting is off by default and written to placement.json', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'placement-settings-'));
  const store = new PlacementSettingsStore(dir);
  assert.deepEqual(store.get(), { enabled: false });
  assert.deepEqual(await store.update({ enabled: true }), { enabled: true });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, PLACEMENT_SETTINGS_FILE), 'utf8')), { enabled: true });
  assert.equal(new PlacementSettingsStore(dir).enabled, true);
  await assert.rejects(store.update({ enabled: 'yes' }), refusal('placement.bad-request'));
  await assert.rejects(store.update({ other: true }), refusal('placement.bad-request'));
});

test('only another of my devices may probe or hand a task, and a clone is matched however its remote is spelled', async () => {
  const t = target(true);
  assert.throws(() => t.probe('local', 'https://github.com/me/app'), refusal('placement.devices-only'));
  assert.throws(() => t.probe(`token:x`, 'https://github.com/me/app'), refusal('placement.devices-only'));
  await assert.rejects(t.accept('desktop', {}), refusal('placement.devices-only'));
  assert.deepEqual([t.probe(ME, 'https://github.com/me/app/').clone, t.probe(ME, 'ssh://git@github.com/me/app.git').clone, t.probe(ME, 'https://github.com/me/other').clone], [true, true, false]);
});

test('a device with placement off refuses the probe and every task with 409', async () => {
  const t = target(false);
  await new Promise((r) => setTimeout(r, 20));
  assert.throws(() => t.probe(ME, 'https://github.com/me/app'), (e: unknown) => refusal('placement.off')(e) && (e as PlacementError).statusCode === 409);
  await assert.rejects(t.accept(ME, {}), refusal('placement.off'));
});

test('a task request is checked field by field, and a device without a clone refuses it', async () => {
  const t = target(true);
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(t.accept(ME, { placementId: 'nope' }), refusal('placement.bad-request'));
  const request = {
    placementId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    remote: 'https://github.com/me/elsewhere',
    baseCommit: 'a'.repeat(40),
    fromName: 'PC-Yeyo',
    orchestration: { id: 'o', name: 'g', objective: null, model: null, effort: null, permissionMode: 'acceptEdits', allowedTools: [], permissionPrompts: 'none', maxAttempts: 2 },
    task: { id: 't', name: 't', prompt: 'p' },
  };
  await assert.rejects(t.accept(ME, { ...request, orchestration: { ...request.orchestration, permissionMode: 'yolo' } }), refusal('placement.bad-request'));
  await assert.rejects(t.accept(ME, request), refusal('placement.no-clone'));
});

test("another device's placed task reads as unknown", async () => {
  const placed = { id: 'o', status: 'running', tasks: [{ id: 't', status: 'running' }], placedFrom: { placementId: '0f8fad5b-d9cb-469f-a165-70867728950e', device: 'b'.repeat(64), deviceName: 'B', orchestrationId: 'x', taskId: 't' } } as unknown as Orchestration;
  const t = target(true, [placed]);
  assert.throws(() => t.status(ME, '0f8fad5b-d9cb-469f-a165-70867728950e'), refusal('placement.not-found'));
  assert.equal(t.status(`device:${'b'.repeat(64)}`, '0f8fad5b-d9cb-469f-a165-70867728950e').orchestrationId, 'o');
  await assert.rejects(t.stop(ME, '0f8fad5b-d9cb-469f-a165-70867728950e'), refusal('placement.not-found'));
});

// ---------- what the security review asked for ----------

const REQUEST = {
  placementId: '0f8fad5b-d9cb-469f-a165-70867728950e',
  remote: 'https://github.com/me/elsewhere',
  baseCommit: 'a'.repeat(40),
  fromName: 'PC-Yeyo',
  orchestration: { id: 'o', name: 'g', objective: null, model: null, effort: null, permissionMode: 'acceptEdits', allowedTools: [], permissionPrompts: 'none', maxAttempts: 2 },
  task: { id: 't', name: 't', prompt: 'p' },
};

test("a placed task's limits are held to a launch's own checks: finite numbers above zero, nothing else", () => {
  for (const limits of [{ maxCostUsd: -1 }, { maxCostUsd: 0 }, { maxMinutes: '5' }, { maxCostUsd: 1e400 }]) {
    assert.throws(() => parsePlaceTask({ ...REQUEST, task: { ...REQUEST.task, limits } }), refusal('placement.bad-request'), JSON.stringify(limits));
  }
  assert.deepEqual(parsePlaceTask({ ...REQUEST, task: { ...REQUEST.task, limits: { maxCostUsd: 2, other: 'x' } } }).task.limits, { maxCostUsd: 2 });
});

test("only what tightens a graph's guards travels: the target's own settings are the floor", () => {
  assert.deepEqual(tighteningOnly({ enabled: false, rules: { push: false, 'protect-configs': true } }), { rules: { 'protect-configs': true } });
  assert.deepEqual(tighteningOnly({ enabled: true }), { enabled: true });
  assert.equal(tighteningOnly({ enabled: false }), undefined);
  const parsed = parsePlaceTask({ ...REQUEST, orchestration: { ...REQUEST.orchestration, guards: { enabled: false } } });
  assert.equal(parsed.orchestration.guards, undefined, 'a guard switched off never reaches the target');
  assert.throws(() => parsePlaceTask({ ...REQUEST, orchestration: { ...REQUEST.orchestration, guards: { open: true } } }), refusal('placement.bad-request'));
});

test('one device has at most so many placed tasks running here, and so many kept', async () => {
  const graph = (i: number, status: string): Orchestration =>
    ({ id: `o${String(i)}`, status, tasks: [{ id: 't', status: 'running' }], placedFrom: { placementId: `${String(i).padStart(8, '0')}-0000-0000-0000-000000000000`, device: 'a'.repeat(64), deviceName: 'A', orchestrationId: 'x', taskId: 't' } }) as unknown as Orchestration;
  const busy = target(true, Array.from({ length: MAX_PLACED_IN_FLIGHT }, (_, i) => graph(i, 'running')));
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(busy.accept(ME, REQUEST), (e: unknown) => refusal('placement.too-many')(e) && (e as PlacementError).statusCode === 429);
  const kept = target(true, Array.from({ length: MAX_PLACED_KEPT }, (_, i) => graph(i, 'completed')));
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(kept.accept(ME, REQUEST), refusal('placement.too-many'));
  // Another device is not held to this one's count
  await assert.rejects(busy.accept(`device:${'c'.repeat(64)}`, REQUEST), refusal('placement.no-clone'));
});

test('a finished task that left no branch is delivered as no result, never as the base', async () => {
  const done = { id: 'o', cwd: '/nonexistent', baseCommit: 'a'.repeat(40), status: 'completed', tasks: [{ id: 't', status: 'completed', branch: null }], placedFrom: { placementId: REQUEST.placementId, device: 'a'.repeat(64), deviceName: 'A', orchestrationId: 'x', taskId: 't' } } as unknown as Orchestration;
  const t = target(true, [done]);
  await assert.rejects(t.deliver(ME, REQUEST.placementId), (e: unknown) => refusal('placement.no-result')(e) && (e as PlacementError).statusCode === 409);
});

test("a placed task's status is taken only when it is the task asked about and its fields are what they claim", () => {
  const good = { placementId: REQUEST.placementId, orchestrationId: 'o', taskId: 't', chatId: null, status: 'running', graphStatus: 'running', result: null, error: null, costUsd: 0.5, attempts: 1, startedAt: null, endedAt: null };
  assert.ok(placedStatusOf(good, REQUEST.placementId));
  assert.equal(placedStatusOf(good, '1f8fad5b-d9cb-469f-a165-70867728950e'), null, 'another placement');
  assert.equal(placedStatusOf({ ...good, status: 'exploded' }, REQUEST.placementId), null);
  assert.equal(placedStatusOf({ ...good, graphStatus: 'x' }, REQUEST.placementId), null);
  assert.equal(placedStatusOf({ ...good, costUsd: -3 }, REQUEST.placementId), null);
  assert.equal(placedStatusOf({ ...good, result: 7 }, REQUEST.placementId), null);
});

test("another device's read of a placed task is in the target's audit", () => {
  assert.equal(sensitiveRead('GET', '/api/placement/tasks/0f8fad5b-d9cb-469f-a165-70867728950e'), true);
});

test('the anonymous URL a remote is read from, or none for one off the network', () => {
  assert.equal(publicUrlOf('git@github.com:me/app.git'), 'https://github.com/me/app.git');
  assert.equal(publicUrlOf('ssh://git@gitlab.com:22/me/app'), 'https://gitlab.com/me/app');
  assert.equal(publicUrlOf('https://token@github.com/me/app'), 'https://github.com/me/app');
  assert.equal(publicUrlOf('/srv/git/app.git'), null);
  assert.equal(publicUrlOf('file:///srv/git/app.git'), null);
});

test('a project whose origin is public is not placed unpinned, a pin still is, and each decision is audited', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'placement-public-'));
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/me/app']);
  const audit: string[] = [];
  const probes: string[] = [];
  const devices: MyDevice[] = [
    { device: 'f'.repeat(64), name: 'Here', self: true, online: true, sinceMs: null, lastSeenMs: null, rttMs: null, apiVersion: null, serves: true, fit: 'ok', kind: null },
    { device: B_ID, name: 'B', self: false, online: true, sinceMs: 1, lastSeenMs: 1, rttMs: 1, apiVersion: { current: 1, min: 1 }, serves: true, fit: 'ok', kind: null },
  ];
  const entry = new PlacementEntry({
    settings: settingsIn(true),
    devices: async () => ({ devices, presence: [] }),
    transport: {
      async call(_device, _method, path) {
        probes.push(path);
        return { status: 200, body: { accepts: true, clone: true, capacity: room() } };
      },
    },
    selfCapacity: () => busy,
    publicRemote: async () => true,
    audit: (row) => audit.push(row.summary),
  });
  await new Promise((r) => setTimeout(r, 20));
  const unpinned = await entry.decide({ cwd: dir, pinned: null, mergePending: false });
  assert.equal(unpinned.kind, 'here');
  assert.match(unpinned.kind === 'here' ? unpinned.reason : '', /public/);
  assert.deepEqual(probes, [], 'nobody was asked');
  const pinned = await entry.decide({ cwd: dir, pinned: 'B', mergePending: false });
  assert.equal(pinned.kind, 'device');
  assert.ok(audit.some((line) => /Placement: to B: pinned to B/.test(line)));
});

test('a device whose placement is off answers the probe with 409, which the entry reads as not taking tasks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'placement-off-'));
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', '/srv/git/app.git']);
  const devices: MyDevice[] = [
    { device: 'f'.repeat(64), name: 'Here', self: true, online: true, sinceMs: null, lastSeenMs: null, rttMs: null, apiVersion: null, serves: true, fit: 'ok', kind: null },
    { device: B_ID, name: 'B', self: false, online: true, sinceMs: 1, lastSeenMs: 1, rttMs: 1, apiVersion: { current: 1, min: 1 }, serves: true, fit: 'ok', kind: null },
  ];
  const entry = new PlacementEntry({
    settings: settingsIn(true),
    devices: async () => ({ devices, presence: [] }),
    transport: { call: async () => ({ status: 409, body: { error: 'off', code: 'placement.off' } }) },
    selfCapacity: () => busy,
  });
  await new Promise((r) => setTimeout(r, 20));
  const decision = await entry.decide({ cwd: dir, pinned: 'B', mergePending: false });
  assert.equal(decision.kind === 'refused' ? decision.code : decision.kind, 'not-accepting');
});
