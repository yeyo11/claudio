import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Orchestration, OrchestrationSpec, PlacementCapacity } from '@claudio/shared';
import { choosePlacement, headroom, MAX_PROBES, PLACEMENT_SETTINGS_FILE, PlacementError, PlacementSettingsStore, PlacementTarget, worthAsking, type PlacementCandidate, type PlacementDecision } from '../src/placement/index.ts';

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
  const store = new PlacementSettingsStore(dir);
  void store.update({ enabled });
  return store;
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

test('a device with placement off says so and takes no task', async () => {
  const t = target(false);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(t.probe(ME, 'https://github.com/me/app').accepts, false);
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

test("another device's placed task reads as unknown", () => {
  const placed = { id: 'o', status: 'running', tasks: [{ id: 't', status: 'running' }], placedFrom: { placementId: '0f8fad5b-d9cb-469f-a165-70867728950e', device: 'b'.repeat(64), deviceName: 'B', orchestrationId: 'x', taskId: 't' } } as unknown as Orchestration;
  const t = target(true, [placed]);
  assert.throws(() => t.status(ME, '0f8fad5b-d9cb-469f-a165-70867728950e'), refusal('placement.not-found'));
  assert.equal(t.status(`device:${'b'.repeat(64)}`, '0f8fad5b-d9cb-469f-a165-70867728950e').orchestrationId, 'o');
  assert.throws(() => t.stop(ME, '0f8fad5b-d9cb-469f-a165-70867728950e'), refusal('placement.not-found'));
});
