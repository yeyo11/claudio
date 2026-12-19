import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { API_VERSION, type AuthMode, type MyDevice } from '@claudio/shared';
import { migrate } from '../src/db.ts';
import {
  AUTO_UPDATE_FIRST_DELAY_MS,
  AUTO_UPDATE_INTERVAL_MS,
  AUTO_UPDATE_KEEP_RUNS,
  DEVICE_AUTO_UPDATE_FILE,
  DeviceAutoUpdateError,
  DeviceAutoUpdater,
  DeviceAutoUpdateRuns,
  DeviceAutoUpdateStore,
} from '../src/mesh/auto-update.ts';
import type { DeviceCaller } from '../src/mesh/device-views.ts';
import { MeshError } from '../src/mesh/protocol.ts';

/*
 * Update all my devices on a schedule (docs/mesh-devices.md, "Automatic updates"): the setting's file,
 * the timer through an injected clock, the skip reasons and the rows kept, with no real timers.
 */

const device = (name: string, extra: Partial<MyDevice> = {}): MyDevice => ({
  device: name.padEnd(64, '0'),
  name,
  self: name === 'A',
  online: true,
  sinceMs: 1,
  lastSeenMs: 1,
  rttMs: 1,
  kind: null, apiVersion: { current: API_VERSION, min: API_VERSION },
  serves: true,
  fit: 'ok',
  ...extra,
});

/** A device that runs `running` and is offered `offer` (null: nothing newer) */
const caller =
  (running: string, offer: string | null, posts: string[] = []): DeviceCaller =>
  async (_device, call) => {
    if (call.method === 'POST') {
      posts.push(call.path);
      return { status: 202, bytes: 2, body: {} };
    }
    if (call.path === '/api/meta') return { status: 200, bytes: 20, body: { version: running } };
    return { status: 200, bytes: 100, body: { state: 'idle', unsupportedReason: null, running, target: null, offer: offer === null ? null : { version: offer, installable: true, blocked: null } } };
  };

function fixture(options: { mode?: AuthMode; devices?: () => Promise<MyDevice[]>; caller?: DeviceCaller; enabled?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'auto-update-'));
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const settings = new DeviceAutoUpdateStore(dir);
  const runs = new DeviceAutoUpdateRuns(db);
  let clock = 1_000_000;
  const timers = new Map<number, { run: () => void; ms: number }>();
  let nextHandle = 1;
  const logs: string[] = [];
  const updater = new DeviceAutoUpdater({
    settings,
    runs,
    devices: options.devices ?? (async () => [device('A'), device('B')]),
    caller: () => options.caller ?? caller('1.0.0', null),
    authMode: () => options.mode ?? 'token',
    version: '1.0.0',
    log: (line) => logs.push(line),
    now: () => clock,
    setTimer: (run, ms) => {
      const handle = nextHandle++;
      timers.set(handle, { run, ms });
      return handle;
    },
    clearTimer: (handle) => void timers.delete(handle as number),
  });
  return {
    dir,
    settings,
    runs,
    updater,
    timers,
    logs,
    advance: (ms: number) => void (clock += ms),
    /** Fires the one armed timer and waits for the run it started */
    async fire(): Promise<void> {
      const [handle, timer] = [...timers.entries()][0] ?? [];
      assert.ok(handle !== undefined && timer, 'a timer is armed');
      timers.delete(handle);
      timer.run();
      // The run is async: let it finish and arm the next
      for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('the setting is off by default, kept in its file, and refuses an unknown key or a value that is not a boolean', async () => {
  const f = fixture();
  try {
    assert.deepEqual(f.settings.get(), { enabled: false });
    assert.deepEqual(await f.settings.update({ enabled: true }), { enabled: true });
    assert.deepEqual(JSON.parse(readFileSync(join(f.dir, DEVICE_AUTO_UPDATE_FILE), 'utf8')), { enabled: true });
    assert.equal(new DeviceAutoUpdateStore(f.dir).enabled, true, 'read again from the file');
    for (const bad of [{ enabled: 'yes' }, { other: true }, [], null, 'x']) {
      await assert.rejects(f.settings.update(bad), (error: unknown) => error instanceof DeviceAutoUpdateError && error.statusCode === 400 && error.code === 'device-auto-update.bad-request');
    }
    assert.equal(f.settings.enabled, true, 'a refused change leaves the setting');
    writeFileSync(join(f.dir, DEVICE_AUTO_UPDATE_FILE), 'not json');
    assert.equal(new DeviceAutoUpdateStore(f.dir).enabled, false, 'a broken file reads as off');
  } finally {
    f.done();
  }
});

test('while enabled it runs ten minutes after the start and then every hour, recording each run', async () => {
  const posts: string[] = [];
  const f = fixture({ caller: caller('1.0.0', '1.1.0', posts) });
  try {
    await f.settings.update({ enabled: true });
    f.updater.start();
    assert.equal(f.timers.size, 1);
    assert.equal([...f.timers.values()][0]?.ms, AUTO_UPDATE_FIRST_DELAY_MS);
    assert.equal(f.updater.nextRunMs, 1_000_000 + AUTO_UPDATE_FIRST_DELAY_MS);

    f.advance(AUTO_UPDATE_FIRST_DELAY_MS);
    await f.fire();
    assert.equal(f.updater.view().runs.length, 1);
    assert.deepEqual(f.updater.view().runs[0]?.devices.map((d) => [d.name, d.outcome]), [['A', 'started'], ['B', 'started']]);
    assert.equal([...f.timers.values()][0]?.ms, AUTO_UPDATE_INTERVAL_MS, 'the next run is an hour later');
    assert.equal(f.updater.nextRunMs, 1_000_000 + AUTO_UPDATE_FIRST_DELAY_MS + AUTO_UPDATE_INTERVAL_MS);

    f.advance(AUTO_UPDATE_INTERVAL_MS);
    await f.fire();
    const runs = f.updater.view().runs;
    assert.equal(runs.length, 2);
    assert.ok((runs[0]?.atMs ?? 0) > (runs[1]?.atMs ?? 0), 'newest first');
    assert.equal(runs[0]?.version, '1.0.0');
    assert.equal(runs[0]?.skipped, null);
    assert.ok(f.logs.some((line) => line.includes('2 devices') && line.includes('started 2')), 'a summary line per run');
    f.updater.stop();
  } finally {
    f.done();
  }
});

test('switching it off cancels the timer, switching it on arms the first run again, and stopping leaves no timer', async () => {
  const f = fixture();
  try {
    f.updater.start();
    assert.equal(f.timers.size, 0, 'off by default: no timer');
    assert.equal(f.updater.nextRunMs, null);

    await f.settings.update({ enabled: true });
    f.updater.refresh();
    assert.equal(f.timers.size, 1);
    f.updater.refresh();
    assert.equal(f.timers.size, 1, 'refreshing again does not arm a second timer');

    await f.settings.update({ enabled: false });
    f.updater.refresh();
    assert.equal(f.timers.size, 0);
    assert.equal(f.updater.nextRunMs, null);

    await f.settings.update({ enabled: true });
    f.updater.refresh();
    assert.equal(f.timers.size, 1);
    f.updater.stop();
    assert.equal(f.timers.size, 0, 'stopped: no timer is left');
    f.updater.refresh();
    assert.equal(f.timers.size, 0, 'and none is armed afterwards');
  } finally {
    f.done();
  }
});

test('a timer that fires after the setting was turned off runs nothing', async () => {
  const f = fixture();
  try {
    await f.settings.update({ enabled: true });
    f.updater.start();
    await f.settings.update({ enabled: false });
    await f.fire();
    assert.deepEqual(f.runs.list(), []);
    assert.equal(f.timers.size, 0);
  } finally {
    f.done();
  }
});

test('a run that cannot ask any device is recorded with why: the mesh is down, this device is not enrolled, or auth is off', async () => {
  const cases: Array<[string, Parameters<typeof fixture>[0]]> = [
    ['mesh-unavailable', { devices: () => Promise.reject(new MeshError('unavailable', 'the mesh is not running')) }],
    ['mesh-unavailable', { devices: () => Promise.reject(new MeshError('disconnected', 'gone')) }],
    ['mesh-not-enrolled', { devices: () => Promise.reject(new MeshError('not-enrolled', 'this device is not enrolled')) }],
    ['forward.needs-auth', { mode: 'none' }],
  ];
  for (const [skipped, options] of cases) {
    const asked: string[] = [];
    const f = fixture({ ...options, caller: async (d, call) => (asked.push(`${d.name} ${call.path}`), { status: 200, bytes: 2, body: {} }) });
    try {
      const run = await f.updater.runNow();
      assert.equal(run.skipped, skipped);
      assert.deepEqual(run.devices, []);
      assert.deepEqual(asked, [], 'no device is asked');
      assert.equal(f.runs.list()[0]?.skipped, skipped);
    } finally {
      f.done();
    }
  }
});

test('only the newest 50 runs are kept', () => {
  const f = fixture();
  try {
    for (let i = 1; i <= AUTO_UPDATE_KEEP_RUNS + 7; i += 1) f.runs.add({ atMs: i, version: '1.0.0', skipped: null, devices: [] });
    const all = f.runs.list(1_000);
    assert.equal(all.length, AUTO_UPDATE_KEEP_RUNS);
    assert.equal(all[0]?.atMs, AUTO_UPDATE_KEEP_RUNS + 7);
    assert.equal(all.at(-1)?.atMs, 8);
    assert.equal(f.runs.list().length, 20, 'the view lists 20');
  } finally {
    f.done();
  }
});

test('a scheduled run never downgrades a device and applies only when idle', async () => {
  const posts: string[] = [];
  const bodies: unknown[] = [];
  const ready: DeviceCaller = async (_d, call) => {
    if (call.method === 'POST') {
      posts.push(call.path);
      bodies.push(call.body);
      return { status: 202, bytes: 2, body: {} };
    }
    if (call.path === '/api/meta') return { status: 200, bytes: 20, body: { version: '1.0.0' } };
    return { status: 200, bytes: 100, body: { state: 'ready', unsupportedReason: null, running: '1.0.0', target: '0.9.0', offer: null } };
  };
  const f = fixture({ caller: ready });
  try {
    const run = await f.updater.runNow();
    assert.deepEqual(run.devices.map((d) => d.outcome), ['up-to-date', 'up-to-date']);
    assert.deepEqual(posts, []);
  } finally {
    f.done();
  }
  const upgrade = fixture({ caller: async (d, call) => (call.method === 'POST' ? (bodies.push(call.body), { status: 202, bytes: 2, body: {} }) : call.path === '/api/meta' ? { status: 200, bytes: 20, body: { version: '1.0.0' } } : { status: 200, bytes: 100, body: { state: 'ready', unsupportedReason: null, running: '1.0.0', target: '1.1.0', offer: null } }) });
  try {
    await upgrade.updater.runNow();
    assert.ok(bodies.length > 0 && bodies.every((body) => (body as { whenIdle?: boolean }).whenIdle === true), 'applying waits for nothing to run');
  } finally {
    upgrade.done();
  }
});
