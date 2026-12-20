import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { DeviceContinuation, MyDevice } from '@claudio/shared';
import { Db, migrate } from '../src/db.ts';
import { Continuations, continuationsOf, DeviceCopyStore, type CopiesContext } from '../src/copies/index.ts';
import { PULL_EVERY_RELAY_MS } from '../src/copies/puller.ts';
import { Core } from '../src/index.ts';
import { tempConfig } from './helpers.ts';

/*
 * What my other devices continued (docs/plans/chats-across-devices.md, D8): pulled from each device
 * that is on, each row held to the device that answered, read back as the notice on the original and
 * as the hold that keeps a restart from continuing a turn another device took.
 */

const SELF = 'b'.repeat(64);
const PC_RATI = 'a'.repeat(64);
const PC_LAB = 'c'.repeat(64);

function device(id: string, name: string, fields: Partial<MyDevice> = {}): MyDevice {
  return { device: id, name, self: false, online: true, sinceMs: 0, lastSeenMs: 0, rttMs: 1, via: 'direct', apiVersion: { current: 1, min: 1 }, serves: true, fit: 'ok', kind: 'laptop', ...fields };
}

interface Rig {
  continuations: Continuations;
  store: DeviceCopyStore;
  asked: string[];
  answers: Map<string, { status: number; body: unknown }>;
  devices: MyDevice[];
  clock: { now: number };
}

/** A context with a fake mesh: each device answers what `answers` holds for it */
function rig(opts: { enrolled?: boolean } = {}): Rig {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const store = new DeviceCopyStore(db);
  const asked: string[] = [];
  const answers = new Map<string, { status: number; body: unknown }>();
  const devices: MyDevice[] = [device(SELF, 'PC-Yeyo', { self: true })];
  const clock = { now: Date.parse('2026-12-20T12:00:00Z') };
  const enrolled = opts.enrolled ?? true;
  const mesh = {
    status: { identity: enrolled ? { state: 'enrolled', deviceId: SELF, deviceName: 'PC-Yeyo' } : null },
    myDevices: () => (enrolled ? Promise.resolve(devices) : Promise.reject(new Error('this device is not enrolled'))),
    forwardClient: () => ({
      request: (to: string, init: { path: string }) => {
        asked.push(`${to.slice(0, 4)} ${init.path}`);
        const answer = answers.get(to) ?? { status: 200, body: [] };
        return Promise.resolve({ status: answer.status, body: Readable.from([Buffer.from(JSON.stringify(answer.body))]) });
      },
    }),
  };
  const ctx = { store, mesh, self: () => (enrolled ? SELF : null), log: () => undefined, now: () => clock.now } as unknown as CopiesContext;
  return { continuations: new Continuations(ctx), store, asked, answers, devices, clock };
}

const row = (fields: Partial<DeviceContinuation> = {}): DeviceContinuation => ({ byDevice: PC_RATI, chatId: randomUUID(), sourceDevice: SELF, sourceChat: randomUUID(), at: '2026-12-20T11:00:00.000Z', ...fields });

test('a round asks every device that is on, and a row always names the device that answered, whatever its body says', async () => {
  const r = rig();
  const mine = randomUUID();
  r.devices.push(device(PC_RATI, 'PC-Rati'), device(PC_LAB, 'PC-Lab', { online: false }));
  // PC-Rati tries to speak for PC-Lab: the row is PC-Rati's
  r.answers.set(PC_RATI, { status: 200, body: [row({ byDevice: PC_LAB, sourceChat: mine })] });
  await r.continuations.round();
  assert.deepEqual(r.asked, ['aaaa /api/device-copies/continuations'], 'a device that is off is not asked, nor this one');
  assert.deepEqual(r.store.continuations().map((c) => [c.byDevice, c.sourceChat, c.state]), [[PC_RATI, mine, 'started']]);
  assert.equal(r.continuations.held(mine), true);
  assert.deepEqual(r.continuations.of(mine).map((c) => [c.device, c.name]), [[PC_RATI, 'PC-Rati']]);
  assert.equal(r.continuations.held(randomUUID()), false);
});

test("an answer is held to its shape: rows with ids that are not ids are dropped, a body that is not a list keeps what was known", async () => {
  assert.deepEqual(continuationsOf([{ chatId: '../x', sourceDevice: SELF, sourceChat: randomUUID(), at: 'now' }, 'junk', null]), []);
  const now = Date.parse('2026-12-20T12:00:00Z');
  assert.deepEqual(
    continuationsOf([{ chatId: randomUUID(), sourceDevice: SELF, sourceChat: randomUUID(), at: '9999-01-01T00:00:00Z' }], now).map((c) => c.at),
    ['2026-12-20T12:00:00.000Z'],
    'a time is never later than now',
  );
  assert.throws(() => continuationsOf({ rows: [] }));
  const r = rig();
  r.devices.push(device(PC_RATI, 'PC-Rati'));
  const kept = randomUUID();
  r.answers.set(PC_RATI, { status: 200, body: [row({ sourceChat: kept })] });
  await r.continuations.round();
  r.answers.set(PC_RATI, { status: 200, body: { not: 'a list' } });
  r.clock.now += 60_000;
  await r.continuations.round();
  assert.equal(r.continuations.held(kept), true, 'a bad answer replaces nothing');
  r.answers.set(PC_RATI, { status: 404, body: { error: 'not found' } });
  r.clock.now += 60_000;
  await r.continuations.round();
  r.clock.now += 60_000;
  assert.equal(r.continuations.held(kept), false, 'a device too old to have copies continued nothing');
});

test('a device behind a relay is asked every five minutes, not every round', async () => {
  const r = rig();
  r.devices.push(device(PC_RATI, 'PC-Rati', { via: 'relay' }));
  await r.continuations.round();
  r.clock.now += 60_000;
  await r.continuations.round();
  assert.equal(r.asked.length, 1);
  r.clock.now += PULL_EVERY_RELAY_MS;
  await r.continuations.round();
  assert.equal(r.asked.length, 2);
});

test('what this device continued itself never marks its own chats, and a device that is not enrolled has nothing to wait for', async () => {
  const r = rig();
  const chat = randomUUID();
  r.store.putContinuation({ ...row({ byDevice: SELF, sourceDevice: SELF, sourceChat: chat }), state: 'started', stagedPath: null });
  assert.equal(r.continuations.held(chat), false);
  assert.notEqual(r.continuations.firstRound(), null);
  assert.equal(rig({ enrolled: false }).continuations.firstRound(), null);
});

test('a restart waits for a device that connects a moment after the start, and learns what it continued', async () => {
  const r = rig();
  const chat = randomUUID();
  const rati = device(PC_RATI, 'PC-Rati', { online: false });
  r.devices.push(rati);
  r.answers.set(PC_RATI, { status: 200, body: [{ chatId: randomUUID(), sourceDevice: SELF, sourceChat: chat, at: '2026-12-20T11:00:00Z' }] });
  let settled = false;
  const first = r.continuations.firstRound()?.then(() => (settled = true));
  await r.continuations.round();
  assert.equal(settled, false, 'nobody answered yet');
  assert.equal(r.continuations.held(chat), false);
  rati.online = true;
  await first;
  r.clock.now += 3_000;
  assert.equal(r.continuations.held(chat), true, 'the turn it took is held before the restart goes on');
});

test('with another device known from before, a restart waits even while the daemon has not said who this device is', () => {
  const r = rig({ enrolled: false });
  assert.equal(r.continuations.firstRound(), null, 'nobody known: nothing to wait for');
  r.store.notePull(PC_RATI, { name: 'PC-Rati' });
  assert.notEqual(r.continuations.firstRound(), null);
  r.continuations.stop();
});

test('a chat of this device that another continued lists where, oldest first; one nobody continued has no field at all', async () => {
  const config = tempConfig();
  const id = randomUUID();
  const other = randomUUID();
  // Two chats a previous server left, which the core restores as it starts
  const before = new Db(config);
  before.saveChats(
    [id, other].map((chatId) => ({
      record: { id: chatId, name: 'Login form', cwd: config.workspaceDir, workingDir: config.workspaceDir, origin: 'claudio' as const, orchestrationId: null, orchestrationTaskId: null, derivedFrom: null, prompt: 'go', lastText: null, model: null, permissionMode: 'manual' as const, permissionPrompts: 'none' as const, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      executions: [],
    })),
    200,
  );
  before.close();
  const core = new Core(config);
  try {
    Object.assign(core.copies.context, { self: () => SELF });
    const deadline = Date.now() + 10_000;
    while (!core.runtime.get(id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    core.copies.store.notePull(PC_RATI, { name: 'PC-Rati' });
    core.copies.store.replaceContinuationsBy(PC_RATI, [row({ sourceChat: id, at: '2026-12-20T10:00:00.000Z' })]);
    core.copies.store.replaceContinuationsBy(PC_LAB, [row({ byDevice: PC_LAB, sourceChat: id, at: '2026-12-20T09:00:00.000Z' })]);
    const chat = await core.chats.get(id, { fresh: true });
    assert.deepEqual(chat?.continuedOn?.map((c) => [c.device, c.name]), [
      [PC_LAB, PC_LAB.slice(0, 12)],
      [PC_RATI, 'PC-Rati'],
    ]);
    assert.equal((await core.chats.get(other, { fresh: true }))?.continuedOn, undefined);
  } finally {
    core.shutdown();
  }
});
