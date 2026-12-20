import assert from 'node:assert/strict';
import test from 'node:test';
import { API_VERSION } from '@claudio/shared';
import type { ChatSummary, DeviceCopyChat, MyDevice, OrchestrationSummary } from '@claudio/shared';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../src/db.ts';
import { DeviceCopyStore } from '../src/copies/store.ts';
import { PER_DEVICE_CONCURRENCY, VIEW_BUDGET_BYTES, devicesChats, devicesNotifications, devicesOrchestrations, readJsonAnswer, updateDevices, type DeviceCall, type DeviceCaller } from '../src/mesh/device-views.ts';
import { Readable } from 'node:stream';
import { MeshError } from '../src/mesh/protocol.ts';

/*
 * The views across my devices and Update all my devices (docs/mesh-devices.md) over a fake
 * `DeviceCaller`: who is asked, who is not, the bound on the wait, the order and the tags of the
 * items, and each update route a device is taken through. The whole path through two cores and their
 * daemons is apps/api/test/mesh-devices.test.ts.
 */

const device = (name: string, extra: Partial<MyDevice> = {}): MyDevice => ({
  device: name.padEnd(64, '0'),
  name,
  self: false,
  online: true,
  sinceMs: 1,
  lastSeenMs: 1,
  rttMs: 1,
  apiVersion: { current: API_VERSION, min: API_VERSION },
  serves: true,
  fit: 'ok',
  kind: null,
  ...extra,
});

test('a view asks the devices in parallel, never asks one that is off, and bounds the wait of one that hangs', async () => {
  const asked: string[] = [];
  const caller: DeviceCaller = async (d, call: DeviceCall) => {
    asked.push(`${d.name} ${call.path}`);
    if (d.name === 'Slow') {
      await new Promise((resolve, reject) => {
        call.signal.addEventListener('abort', () => reject(new MeshError('aborted', 'given up')));
        setTimeout(resolve, 10_000).unref();
      });
    }
    if (d.name === 'Broken') throw new MeshError('target-failed', 'its core broke');
    return { status: 200, bytes: 100, body: [{ id: `${d.name}-1`, updatedAt: d.name === 'A' ? '2026-12-18T10:00:00Z' : '2026-12-18T11:00:00Z' }] };
  };
  const started = Date.now();
  const view = await devicesChats(
    [device('A', { self: true }), device('B'), device('Off', { online: false, serves: false, apiVersion: null, fit: 'unknown' }), device('Old', { fit: 'device-too-old' }), device('Slow'), device('Broken'), device('Quiet', { serves: false, apiVersion: null, fit: 'unknown' })],
    caller,
    { limit: 10, timeoutMs: 300 },
  );
  assert.ok(Date.now() - started < 2_000, 'a hanging device is given up at its deadline');
  assert.deepEqual(
    view.devices.map((d) => [d.name, d.status, d.update, d.error?.code ?? null]),
    [
      ['A', 'ok', null, null],
      ['B', 'ok', null, null],
      ['Off', 'off', null, null],
      ['Old', 'version-mismatch', 'device', 'forward.version-mismatch'],
      ['Slow', 'error', null, 'forward.timeout'],
      ['Broken', 'error', null, 'forward.target-failed'],
      ['Quiet', 'error', null, 'forward.not-serving'],
    ],
  );
  assert.deepEqual(asked.sort(), ['A /api/chats?limit=10', 'B /api/chats?limit=10', 'Broken /api/chats?limit=10', 'Slow /api/chats?limit=10']);
  assert.deepEqual(
    view.items.map((i) => i.chat.id),
    ['B-1', 'A-1'],
    'tagged items, newest first',
  );
  assert.equal(view.items[0]?.device, device('B').device);
});

test('the notifications view pairs each waiting chat with its requests, oldest first', async () => {
  const caller: DeviceCaller = async (d, call) => {
    if (call.path.startsWith('/api/chats?state=waiting')) return { status: 200, bytes: 50, body: [{ id: `${d.name}-chat` }] };
    return { status: 200, bytes: 50, body: [{ id: `${d.name}-req`, requestedAt: d.name === 'B' ? '2026-12-18T09:00:00Z' : '2026-12-18T10:00:00Z' }] };
  };
  const view = await devicesNotifications([device('A', { self: true }), device('B')], caller, { limit: 10 });
  assert.deepEqual(
    view.items.map((i) => [i.chat.id, i.requests.map((r) => r.id)]),
    [
      ['B-chat', ['B-req']],
      ['A-chat', ['A-req']],
    ],
  );
});

test('update all my devices takes each through its own update route, leaves a newer one alone and says why for each', async () => {
  const posts: string[] = [];
  const statuses: Record<string, { bundle: unknown; desktop: unknown; version: string; post?: { status: number; body: unknown; bytes: number } }> = {
    Bundle: { version: '1.0.0', bundle: { state: 'idle', unsupportedReason: null, running: '1.0.0', target: null, offer: { version: '1.1.0', installable: true, blocked: null } }, desktop: { state: 'unavailable', restartNeeded: false, installed: '1.0.0' } },
    Ready: { version: '1.0.0', bundle: { state: 'ready', unsupportedReason: null, running: '1.0.0', target: '1.1.0', offer: null }, desktop: { state: 'unavailable', restartNeeded: false, installed: '1.0.0' } },
    Shell: { version: '1.0.0', bundle: { state: 'idle', unsupportedReason: null, running: '1.0.0', target: null, offer: { version: '1.1.0', installable: false, blocked: 'needs-shell' } }, desktop: { state: 'up-to-date', restartNeeded: false, installed: '1.0.0' } },
    Current: { version: '1.1.0', bundle: { state: 'idle', unsupportedReason: null, running: '1.1.0', target: null, offer: null }, desktop: { state: 'unavailable', restartNeeded: false, installed: '1.1.0' } },
    Newer: { version: '2.0.0', bundle: {}, desktop: {} },
    Source: { version: '1.0.0', bundle: { state: 'idle', unsupportedReason: 'not-docker', running: '1.0.0', target: null, offer: null }, desktop: { state: 'unavailable', restartNeeded: false, installed: '1.0.0' } },
    OpenAuth: { version: '1.0.0', bundle: { state: 'idle', unsupportedReason: 'no-launcher', running: '1.0.0', target: null, offer: null }, desktop: { state: 'idle', restartNeeded: false, installed: '1.0.0' }, post: { status: 403, bytes: 60, body: { error: 'needs a token', code: 'update.needs-auth' } } },
  };
  const caller: DeviceCaller = async (d, call) => {
    const s = statuses[d.name];
    if (!s) throw new Error(d.name);
    if (call.method === 'POST') {
      posts.push(`${d.name} ${call.path} ${JSON.stringify(call.body ?? null)}`);
      return s.post ?? { status: 202, bytes: 2, body: {} };
    }
    if (call.path === '/api/meta') return { status: 200, bytes: 20, body: { version: s.version } };
    if (call.path === '/api/system/server-update') return { status: 200, bytes: 200, body: s.bundle };
    return { status: 200, bytes: 100, body: s.desktop };
  };
  const devices = [...Object.keys(statuses).map((name) => device(name)), device('Off', { online: false, serves: false, apiVersion: null, fit: 'unknown' })];
  const result = await updateDevices(devices, caller, { version: '1.1.0' });
  assert.deepEqual(
    result.map((r) => [r.name, r.outcome, r.via, r.code]),
    [
      ['Bundle', 'started', 'server-bundle', null],
      ['Ready', 'applying', 'server-bundle', null],
      ['Shell', 'started', 'desktop-package', null],
      ['Current', 'up-to-date', 'server-bundle', null],
      ['Newer', 'newer', null, null],
      ['Source', 'unsupported', null, 'update.not-docker'],
      ['OpenAuth', 'refused', 'desktop-package', 'update.needs-auth'],
      ['Off', 'off', null, null],
    ],
  );
  assert.deepEqual(posts.sort(), [
    'Bundle /api/system/server-update/download {"version":"1.1.0"}',
    'OpenAuth /api/system/desktop-update null',
    'Ready /api/system/server-update/apply {"whenIdle":true}',
    'Shell /api/system/desktop-update null',
  ]);
});

/** A device whose update routes answer `bundle`, with a record of every POST it got */
function updating(bundles: Record<string, { version: string; bundle: unknown; desktop?: unknown }>, posts: string[]): DeviceCaller {
  return async (d, call) => {
    const s = bundles[d.name];
    if (!s) throw new Error(d.name);
    if (call.method === 'POST') {
      posts.push(`${d.name} ${call.path}`);
      return { status: 202, bytes: 2, body: {} };
    }
    if (call.path === '/api/meta') return { status: 200, bytes: 20, body: { version: s.version } };
    if (call.path === '/api/system/server-update') return { status: 200, bytes: 200, body: s.bundle };
    return { status: 200, bytes: 100, body: s.desktop ?? { state: 'unavailable', restartNeeded: false, installed: s.version } };
  };
}

const idleBundle = (running: string, offer: unknown, extra: Record<string, unknown> = {}) => ({ state: 'idle', unsupportedReason: null, running, target: null, offer, ...extra });

test('a dry run posts nothing and predicts each outcome the real run gives', async () => {
  const bundles = {
    Download: { version: '1.0.0', bundle: idleBundle('1.0.0', { version: '1.1.0', installable: true, blocked: null }) },
    Ready: { version: '1.0.0', bundle: idleBundle('1.0.0', null, { state: 'ready', target: '1.1.0' }) },
    Shell: { version: '1.0.0', bundle: idleBundle('1.0.0', { version: '1.1.0', installable: false, blocked: 'needs-shell' }), desktop: { state: 'idle', restartNeeded: false, installed: '1.0.0' } },
    Current: { version: '1.1.0', bundle: idleBundle('1.1.0', null) },
    Newer: { version: '2.0.0', bundle: {} },
  };
  const devices = [...Object.keys(bundles).map((name) => device(name)), device('Off', { online: false, serves: false, apiVersion: null, fit: 'unknown' })];
  const realPosts: string[] = [];
  const real = await updateDevices(devices, updating(bundles, realPosts), { version: '1.1.0' });
  const dryPosts: string[] = [];
  const plan = await updateDevices(devices, updating(bundles, dryPosts), { version: '1.1.0', dryRun: true });
  assert.deepEqual(dryPosts, [], 'a plan changes nothing');
  assert.equal(realPosts.length, 3, 'the real run did post, so the comparison means something');
  assert.deepEqual(plan, real);
});

test('a run that never downgrades leaves a device whose target is not newer than what it runs as up to date', async () => {
  const bundles = {
    // A ready download that is older than what runs: applying it would be a downgrade
    OlderReady: { version: '1.2.0', bundle: idleBundle('1.2.0', null, { state: 'ready', target: '1.1.0' }) },
    SameOffer: { version: '1.1.0', bundle: idleBundle('1.1.0', { version: '1.1.0', installable: true, blocked: null }) },
    OlderOffer: { version: '1.2.0', bundle: idleBundle('1.2.0', { version: '1.1.0', installable: true, blocked: null }) },
    NewerOffer: { version: '1.0.0', bundle: idleBundle('1.0.0', { version: '1.1.0', installable: true, blocked: null }) },
    InstalledSame: { version: '1.1.0', bundle: idleBundle('1.1.0', { version: '1.2.0', installable: false, blocked: 'needs-shell' }), desktop: { state: 'idle', restartNeeded: true, installed: '1.1.0' } },
  };
  const devices = Object.keys(bundles).map((name) => device(name));
  const posts: string[] = [];
  const guarded = await updateDevices(devices, updating(bundles, posts), { version: '1.2.0', noDowngrade: true });
  assert.deepEqual(
    guarded.map((r) => [r.name, r.outcome]),
    [
      ['OlderReady', 'up-to-date'],
      ['SameOffer', 'up-to-date'],
      ['OlderOffer', 'up-to-date'],
      ['NewerOffer', 'started'],
      ['InstalledSame', 'up-to-date'],
    ],
  );
  assert.deepEqual(posts, ['NewerOffer /api/system/server-update/download']);
  const plain = await updateDevices(devices, updating(bundles, []), { version: '1.2.0' });
  assert.equal(plain.find((r) => r.name === 'OlderReady')?.outcome, 'applying', 'without the rule an older ready download is applied');
});

test("a view's answers share one budget across devices, a device holds at most four requests at once, and each read is capped", async () => {
  // Every device answers a chat list as large as a whole view may read: the first fills it, the others pass it
  const big: DeviceCaller = async (d, call) => ({ status: 200, bytes: VIEW_BUDGET_BYTES / 2 + 1, body: [{ id: `${d.name}-${call.maxBytes}` }] });
  const view = await devicesChats([device('A', { self: true }), device('B'), device('C')], big, { limit: 10 });
  const failed = view.devices.filter((d) => d.status === 'error');
  assert.ok(failed.length >= 1, 'the budget is shared, so not every device fits');
  assert.ok(failed.every((d) => d.error?.code === 'forward.answer-too-large'));

  // A device with many waiting chats: never more than four of its requests in flight, and a request list read with a small cap
  let inFlight = 0;
  let most = 0;
  const caps: number[] = [];
  const many: DeviceCaller = async (_d, call) => {
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    if (call.path.startsWith('/api/chats?state=waiting')) return { status: 200, bytes: 10, body: Array.from({ length: 20 }, (_, i) => ({ id: `c${String(i)}` })) };
    caps.push(call.maxBytes);
    return { status: 200, bytes: 10, body: [{ id: 'r', requestedAt: '2026-12-18T09:00:00Z' }] };
  };
  const waiting = await devicesNotifications([device('B')], many, { limit: 50 });
  assert.equal(waiting.items.length, 20);
  assert.equal(most, PER_DEVICE_CONCURRENCY);
  assert.ok(caps.every((cap) => cap <= 256 * 1024), 'a request list is read with its own small cap');
});

test('an answer is read only up to its cap, and an aborted read gives the stream up', async () => {
  await assert.rejects(readJsonAnswer(Readable.from([Buffer.alloc(600, 32), Buffer.alloc(600, 32)]), 1000), (e: unknown) => e instanceof Error && 'code' in e && (e as { code: string }).code === 'forward.answer-too-large');
  assert.deepEqual(await readJsonAnswer(Readable.from([Buffer.from('[1,'), Buffer.from('2]')]), 1000), { body: [1, 2], bytes: 5 });
  const abort = new AbortController();
  const endless = new Readable({ read() {} });
  const reading = readJsonAnswer(endless, 1000, abort.signal);
  abort.abort();
  await assert.rejects(reading);
  assert.equal(endless.destroyed, true);
});

test('a device that does not answer lists its last known chats from the rows, idle and never live, and a revoked one is added from them', async () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const store = new DeviceCopyStore(db);
  const off = device('Off', { online: false, serves: false, apiVersion: null, fit: 'unknown', lastSeenMs: 1234 });
  const gone = 'r'.padEnd(64, '0');
  const summary = (id: string, state: string, updatedAt: string): ChatSummary => ({ id, state, alive: true, execution: { id: 'e' }, activity: { kind: 'tool' }, updatedAt, executions: [] }) as unknown as ChatSummary;
  const entry = (chat: ChatSummary): DeviceCopyChat => ({ summary: chat, reported: null, git: null, offer: 'offered', files: [] });
  store.applyManifest(off.device, { device: off.device, chats: [entry(summary('was-working', 'working', '2026-12-18T12:00:00Z'))], orchestrations: [{ id: 'o-off', createdAt: '2026-12-18T09:00:00Z', status: 'running' } as unknown as OrchestrationSummary] }, '2026-12-18T12:30:00.000Z');
  store.setCopy(off.device, 'was-working', { state: 'behind', copiedTo: '2026-12-18T12:00:00.000Z' });
  store.notePull(off.device, { name: 'Off', pulledAt: '2026-12-18T12:30:00.000Z' });
  store.applyManifest(gone, { device: gone, chats: [entry(summary('lost', 'idle', '2026-12-17T12:00:00Z'))], orchestrations: [] }, '2026-12-17T12:30:00.000Z');
  store.notePull(gone, { name: 'Lost', pulledAt: '2026-12-17T12:30:00.000Z' });
  // A live device's own rows are never used while it answers
  const live = device('B');
  store.applyManifest(live.device, { device: live.device, chats: [entry(summary('stale-of-b', 'idle', '2026-12-19T12:00:00Z'))], orchestrations: [] });
  const caller: DeviceCaller = async (d) => ({ status: 200, bytes: 10, body: d.name === 'B' ? [{ id: 'b-live', updatedAt: '2026-12-19T13:00:00Z', createdAt: '2026-12-19T13:00:00Z' }] : [] });
  const lastKnown = { store, revoked: [{ device: gone, name: 'Lost' }] };
  const devices = [device('A', { self: true }), live, off];

  const view = await devicesChats(devices, caller, { limit: 10, lastKnown });
  assert.deepEqual(
    view.devices.map((d) => [d.name, d.status, d.lastSeenMs ?? null]),
    [
      ['A', 'ok', null],
      ['B', 'ok', 1],
      ['Off', 'off', 1234],
      ['Lost', 'revoked', Date.parse('2026-12-17T12:30:00.000Z')],
    ],
  );
  assert.deepEqual(view.items.map((i) => i.chat.id), ['b-live', 'was-working', 'lost']);
  const stale = view.items.find((i) => i.chat.id === 'was-working');
  assert.deepEqual([stale?.chat.state, stale?.chat.alive, stale?.chat.execution, stale?.chat.activity], ['idle', false, null, null]);
  assert.deepEqual(stale?.lastKnown, { seenAtMs: Date.parse('2026-12-18T12:30:00.000Z'), state: 'working', copy: { state: 'behind', upTo: '2026-12-18T12:00:00.000Z' } });
  assert.equal(view.items.find((i) => i.chat.id === 'b-live')?.lastKnown, undefined);

  assert.equal(stale?.chat.continuedOn, undefined, 'nobody continued it yet');

  // Continued here since: the off device cannot say it, this one does
  const here = devices[0]?.device ?? '';
  store.putContinuation({ byDevice: here, chatId: 'new-here', sourceDevice: off.device, sourceChat: 'was-working', at: '2026-12-18T13:00:00.000Z', state: 'started', stagedPath: null });
  const after = await devicesChats(devices, caller, { limit: 10, lastKnown });
  assert.deepEqual(after.items.find((i) => i.chat.id === 'was-working')?.chat.continuedOn, [{ device: here, name: 'A', chatId: 'new-here', at: '2026-12-18T13:00:00.000Z' }]);

  const working = await devicesChats(devices, caller, { limit: 10, state: 'working', lastKnown });
  assert.deepEqual(working.items.map((i) => i.chat.id), ['b-live'], 'a stale chat never matches working or waiting');

  const orchestrations = await devicesOrchestrations(devices, caller, { limit: 10, lastKnown });
  assert.deepEqual(orchestrations.items.map((i) => [i.orchestration.id, i.lastKnown?.state ?? null]), [['b-live', null], ['o-off', 'running']]);
});
