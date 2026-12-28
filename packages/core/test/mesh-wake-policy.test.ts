import assert from 'node:assert/strict';
import test from 'node:test';
import { decideWake, DEFAULT_OWN_DEVICES_WAKE_POLICY, DEFAULT_WAKE_POLICY, WAKE_ROLE_TABLE, type WakeInput, type WakeRole } from '../src/coordination/wake-policy.ts';

// The wake policy (docs/mesh-coordination.md): a pure function, asked before any CLI call. Each
// refusal, the boundaries of the cap, the interval and the quota guard, and the order of the checks.

function input(over: Partial<WakeInput> = {}): WakeInput {
  return {
    policy: { ...DEFAULT_WAKE_POLICY, mode: 'members' },
    sender: { person: 'ana', member: true, revoked: false },
    ownDevice: false,
    mySpace: false,
    chat: { state: 'idle', permissionMode: 'manual', role: 'interactive', anyCommand: false },
    queuedAhead: 0,
    wokenToday: 0,
    sinceLastWakeMs: null,
    admission: { room: true },
    quota: { account: 'acc-1', utilization: 0.3, out: false },
    ...over,
  };
}

test('a member writing to an idle chat wakes it; a chat with no process is respawned', () => {
  assert.deepEqual(decideWake(input()), { action: 'wake', respawn: false });
  assert.deepEqual(decideWake(input({ chat: { state: 'no-process', permissionMode: 'manual', role: 'interactive', anyCommand: false } })), { action: 'wake', respawn: true });
});

test('the default policy for other people is off and keeps the message without a turn', () => {
  assert.equal(DEFAULT_WAKE_POLICY.mode, 'off');
  assert.deepEqual(decideWake(input({ policy: DEFAULT_WAKE_POLICY })), { action: 'queue', reason: 'policy-off' });
});

// docs/my-devices-channel.md: a message through the My devices space goes by `ownDevices`, on by default
test('a message through the My devices space wakes an idle chat with no stored policy, whatever the project policy says', () => {
  assert.deepEqual(DEFAULT_OWN_DEVICES_WAKE_POLICY, { mode: 'wake', dailyCap: null, minIntervalMs: null, allowBypass: false });
  const mine = (over: Partial<WakeInput> = {}) => decideWake(input({ policy: DEFAULT_WAKE_POLICY, ownDevice: true, mySpace: true, ...over }));
  assert.deepEqual(mine(), { action: 'wake', respawn: false });
  assert.deepEqual(mine({ ownDevices: { ...DEFAULT_OWN_DEVICES_WAKE_POLICY, mode: 'off' } }), { action: 'queue', reason: 'policy-off' });
});

// The owner's ruling on M4 of the own-devices review: a shared project's `off` also holds for `mesh_send`
// between the person's own chats, which carries what the sending agent read there, other members' text included
test("a shared project's off holds for a message between my own chats that came through it", () => {
  assert.deepEqual(decideWake(input({ policy: DEFAULT_WAKE_POLICY, ownDevice: true })), { action: 'queue', reason: 'policy-off' });
});

test("once a shared project allows waking, a message between my own chats through it goes by my own-devices policy and budgets", () => {
  const project = { ...DEFAULT_WAKE_POLICY, mode: 'members' as const, dailyCap: 1, minIntervalMs: 600_000 };
  const through = (over: Partial<WakeInput> = {}) => decideWake(input({ policy: project, ownDevice: true, wokenToday: 5, sinceLastWakeMs: 0, ...over }));
  assert.deepEqual(through(), { action: 'wake', respawn: false }, "the project's budgets are for other people");
  assert.deepEqual(through({ policy: { ...project, mode: 'listed', people: [] } }), { action: 'wake', respawn: false }, 'my own devices are listed by definition');
  assert.deepEqual(through({ ownDevices: { ...DEFAULT_OWN_DEVICES_WAKE_POLICY, mode: 'off' } }), { action: 'queue', reason: 'policy-off' });
  assert.deepEqual(through({ ownDevices: { ...DEFAULT_OWN_DEVICES_WAKE_POLICY, dailyCap: 5 } }), { action: 'queue', reason: 'daily-cap' });
});

test('between my devices, with both budgets null, 1,000 wakes in a day all go; the always-on checks still hold', () => {
  const own = (over: Partial<WakeInput>) => decideWake(input({ policy: DEFAULT_WAKE_POLICY, ownDevice: true, mySpace: true, ...over }));
  for (let n = 0; n < 1_000; n += 1) assert.equal(own({ wokenToday: n, sinceLastWakeMs: 0 }).action, 'wake');
  assert.deepEqual(own({ chat: { state: 'busy', permissionMode: 'manual', role: 'interactive', anyCommand: false } }), { action: 'queue', reason: 'busy' });
  assert.deepEqual(own({ chat: { state: 'idle', permissionMode: 'bypassPermissions', role: 'interactive', anyCommand: false } }), { action: 'queue', reason: 'bypass' });
  assert.equal(own({ chat: { state: 'idle', permissionMode: 'bypassPermissions', role: 'interactive', anyCommand: false }, ownDevices: { ...DEFAULT_OWN_DEVICES_WAKE_POLICY, allowBypass: true } }).action, 'wake');
  assert.deepEqual(own({ chat: { state: 'no-process', permissionMode: 'manual', role: 'interactive', anyCommand: false }, admission: { room: false } }), { action: 'queue', reason: 'no-slot' });
  assert.deepEqual(own({ quota: { account: 'a', utilization: 0.9, out: false } }), { action: 'queue', reason: 'quota' });
  assert.deepEqual(own({ sender: { person: 'ana', member: true, revoked: true } }), { action: 'reject', reason: 'revoked' });
});

test('each own-device budget switched on queues at its value', () => {
  const ownDevices = { ...DEFAULT_OWN_DEVICES_WAKE_POLICY, dailyCap: 50, minIntervalMs: 120_000 };
  const own = (over: Partial<WakeInput>) => decideWake(input({ policy: DEFAULT_WAKE_POLICY, ownDevice: true, mySpace: true, ownDevices, ...over }));
  assert.equal(own({ wokenToday: 49 }).action, 'wake');
  assert.deepEqual(own({ wokenToday: 50 }), { action: 'queue', reason: 'daily-cap' });
  assert.deepEqual(own({ sinceLastWakeMs: 119_000 }), { action: 'queue', reason: 'interval', retryInMs: 1_000 });
  assert.equal(own({ sinceLastWakeMs: 120_000 }).action, 'wake');
});

test('a revoked device, a non-member, an unlisted person and a gone chat are rejected', () => {
  assert.deepEqual(decideWake(input({ sender: { person: 'ana', member: true, revoked: true } })), { action: 'reject', reason: 'revoked' });
  assert.deepEqual(decideWake(input({ sender: { person: 'eve', member: false, revoked: false } })), { action: 'reject', reason: 'not-member' });
  const listed = { ...DEFAULT_WAKE_POLICY, mode: 'listed' as const, people: ['bob'] };
  assert.deepEqual(decideWake(input({ policy: listed })), { action: 'reject', reason: 'not-listed' });
  assert.deepEqual(decideWake(input({ policy: { ...listed, people: ['ana'] } })), { action: 'wake', respawn: false });
  assert.deepEqual(decideWake(input({ policy: listed, ownDevice: true })), { action: 'wake', respawn: false }, 'the person own devices are listed by definition');
  assert.deepEqual(decideWake(input({ chat: { state: 'gone', permissionMode: 'manual', role: 'interactive', anyCommand: false } })), { action: 'reject', reason: 'chat-gone' });
});

test('a busy, starting or leaving chat is never written to: the message waits', () => {
  for (const state of ['busy', 'starting', 'leaving'] as const) {
    assert.deepEqual(decideWake(input({ chat: { state, permissionMode: 'manual', role: 'interactive', anyCommand: false } })), { action: 'queue', reason: 'busy' });
  }
  assert.deepEqual(decideWake(input({ queuedAhead: 1 })), { action: 'queue', reason: 'queued-ahead' });
});

test('a chat in bypassPermissions is woken only when the person allowed it', () => {
  const chat = { state: 'idle' as const, permissionMode: 'bypassPermissions' as const, role: 'interactive' as const, anyCommand: false };
  assert.deepEqual(decideWake(input({ chat })), { action: 'queue', reason: 'bypass' });
  assert.deepEqual(decideWake(input({ chat, policy: { ...DEFAULT_WAKE_POLICY, mode: 'members', allowBypass: true } })), { action: 'wake', respawn: false });
});

// The owner's ruling 1: the budgets on what other people's agents start are on by default; the person may switch them off
test('the default budgets for other people are 20 a day and 10 minutes; with both null, 1,000 wakes in a day all go', () => {
  assert.deepEqual([DEFAULT_WAKE_POLICY.dailyCap, DEFAULT_WAKE_POLICY.minIntervalMs], [20, 600_000], 'the owner\'s ruling 1: limits on what other people cause are on');
  assert.equal(DEFAULT_WAKE_POLICY.quotaGuard, 0.85, 'the quota guard protects the account and stays on');
  const opened = { ...DEFAULT_WAKE_POLICY, mode: 'members' as const };
  assert.deepEqual(decideWake(input({ policy: opened, wokenToday: 20 })), { action: 'queue', reason: 'daily-cap' });
  const policy = { ...opened, dailyCap: null, minIntervalMs: null };
  assert.deepEqual(decideWake(input({ policy, wokenToday: 1_000, sinceLastWakeMs: 0 })), { action: 'wake', respawn: false });
  assert.deepEqual(decideWake(input({ policy, wokenToday: 1_000, sinceLastWakeMs: 0, quota: { account: 'acc-1', utilization: 0.9, out: false } })), { action: 'queue', reason: 'quota' });
});

test('the daily cap counts per recipient person and queues at the cap', () => {
  const policy = { ...DEFAULT_WAKE_POLICY, mode: 'members' as const, dailyCap: 20 };
  assert.equal(decideWake(input({ policy, wokenToday: 19 })).action, 'wake');
  assert.deepEqual(decideWake(input({ policy, wokenToday: 20 })), { action: 'queue', reason: 'daily-cap' });
});

test('two wakes of one chat are at least the minimum interval apart, and the wait says how long', () => {
  const policy = { ...DEFAULT_WAKE_POLICY, mode: 'members' as const, minIntervalMs: 600_000 };
  assert.deepEqual(decideWake(input({ policy, sinceLastWakeMs: 599_000 })), { action: 'queue', reason: 'interval', retryInMs: 1_000 });
  assert.equal(decideWake(input({ policy, sinceLastWakeMs: 600_000 })).action, 'wake');
});

test('admission is read only for a respawn, and no slot queues it', () => {
  const none = { room: false, reason: 'every run slot is taken' };
  assert.deepEqual(decideWake(input({ chat: { state: 'no-process', permissionMode: 'manual', role: 'interactive', anyCommand: false }, admission: none })), { action: 'queue', reason: 'no-slot' });
  assert.equal(decideWake(input({ admission: none })).action, 'wake', 'a live idle process needs no new slot');
});

test('the quota guard reads the account the turn would run on', () => {
  assert.deepEqual(decideWake(input({ quota: { account: 'acc-1', utilization: 0.85, out: false } })), { action: 'queue', reason: 'quota' });
  assert.equal(decideWake(input({ quota: { account: 'acc-1', utilization: 0.849, out: false } })).action, 'wake');
  assert.deepEqual(decideWake(input({ quota: { account: 'acc-1', utilization: null, out: true } })), { action: 'queue', reason: 'quota' });
  assert.equal(decideWake(input({ quota: { account: null, utilization: null, out: false } })).action, 'wake');
});

test('who sent it is judged before the chat, and the chat before the budgets', () => {
  const everything = input({
    policy: { ...DEFAULT_WAKE_POLICY, mode: 'members', dailyCap: 20 },
    sender: { person: 'eve', member: false, revoked: true },
    chat: { state: 'busy', permissionMode: 'manual', role: 'interactive', anyCommand: false },
    wokenToday: 99,
    quota: { account: 'a', utilization: 1, out: true },
  });
  assert.deepEqual(decideWake(everything), { action: 'reject', reason: 'revoked' });
  assert.deepEqual(decideWake({ ...everything, sender: { person: 'ana', member: true, revoked: false } }), { action: 'queue', reason: 'busy' });
  assert.deepEqual(decideWake({ ...everything, sender: { person: 'ana', member: true, revoked: false }, chat: { state: 'idle', permissionMode: 'manual', role: 'interactive', anyCommand: false } }), { action: 'queue', reason: 'daily-cap' });
});

// H4 of the security review, with the owner's ruling 2: THE table of which chats a message may wake.
// Interactive chats and workers whose task still runs; never a finished task's chat, a stage or a chat
// that reviews or judges, nor a run whose person switched its coordination off: there it waits in the inbox
test('the table of wakeable roles', () => {
  const expected: Record<WakeRole, 'wake' | 'inbox'> = {
    interactive: 'wake',
    worker: 'wake',
    'worker-between-turns': 'inbox',
    'worker-finished': 'inbox',
    'worker-tools-off': 'inbox',
    'flow-refine': 'inbox',
    'flow-work': 'inbox',
    'flow-verify': 'inbox',
    review: 'inbox',
    'after-workers': 'inbox',
    workflow: 'inbox',
    other: 'inbox',
  };
  assert.deepEqual(WAKE_ROLE_TABLE, expected);
  for (const role of Object.keys(expected) as WakeRole[]) {
    for (const ownDevice of [false, true]) {
      const decision = decideWake(input({ ownDevice, mySpace: ownDevice, chat: { state: 'idle', permissionMode: 'manual', role, anyCommand: false } }));
      assert.deepEqual(decision, expected[role] === 'wake' ? { action: 'wake', respawn: false } : { action: 'queue', reason: 'role' }, `${role}, own device ${String(ownDevice)}`);
    }
  }
});

// M2 of the 2026-12-27 review, the owner's ruling: what a run Claudio started sends never wakes an
// interactive chat, whatever the policy; it waits in the inbox. A person's chat still wakes one, and
// a message from a device too old to say who sent it reads as before (0.26.1's senders are person's chats)
test("a message from a run Claudio started waits in an interactive chat's inbox; one from a person's chat wakes it", () => {
  for (const ownDevice of [false, true]) {
    const chat = { state: 'idle', permissionMode: 'manual', role: 'interactive', anyCommand: false } as const;
    assert.deepEqual(decideWake(input({ ownDevice, chat, sender: { person: 'ana', member: true, revoked: false, run: 'claudio' } })), { action: 'queue', reason: 'sender' }, `own device ${String(ownDevice)}`);
    assert.deepEqual(decideWake(input({ ownDevice, chat, sender: { person: 'ana', member: true, revoked: false, run: 'person' } })), { action: 'wake', respawn: false });
    assert.deepEqual(decideWake(input({ ownDevice, chat, sender: { person: 'ana', member: true, revoked: false } })), { action: 'wake', respawn: false });
  }
});

// M5 of the security review, with the owner's ruling 3: a chat that runs any shell command unasked is
// bypassPermissions for waking, and only the same switch lets a message wake it
test('a chat that runs any command unasked is woken only when the person allows bypass', () => {
  const free = { state: 'idle' as const, permissionMode: 'acceptEdits' as const, role: 'interactive' as const, anyCommand: true };
  assert.deepEqual(decideWake(input({ chat: free })), { action: 'queue', reason: 'bypass' });
  assert.deepEqual(decideWake(input({ chat: free, ownDevice: true, mySpace: true })), { action: 'queue', reason: 'bypass' });
  assert.equal(decideWake(input({ chat: free, policy: { ...DEFAULT_WAKE_POLICY, mode: 'members', allowBypass: true } })).action, 'wake');
  assert.equal(decideWake(input({ chat: free, ownDevice: true, mySpace: true, ownDevices: { ...DEFAULT_OWN_DEVICES_WAKE_POLICY, allowBypass: true } })).action, 'wake');
});

// The owner's three-machine test of 0.27.0: `own_send` from his interactive chat on one device to his
// interactive chat on another, which runs in bypassPermissions as all of his do, stayed queued with
// reason `bypass` until he told that chat to call `own_read`. A chat the person drives, writing through
// the My devices space, is the person's own agent: its message starts a turn there as the person's would.
// What a run Claudio started sends, a sender that did not say, and anything through a shared project
// still need `allowBypass`
test('a message from a chat the person drives, through the My devices space, wakes a chat that runs any command unasked', () => {
  const person = { person: 'jose', member: true, revoked: false, run: 'person' as const };
  const own = (over: Partial<WakeInput>) => decideWake(input({ policy: DEFAULT_WAKE_POLICY, ownDevice: true, mySpace: true, sender: person, ...over }));
  const bypass = { state: 'idle' as const, permissionMode: 'bypassPermissions' as const, role: 'interactive' as const, anyCommand: false };
  const free = { state: 'idle' as const, permissionMode: 'acceptEdits' as const, role: 'interactive' as const, anyCommand: true };
  assert.deepEqual(own({ chat: bypass }), { action: 'wake', respawn: false });
  assert.deepEqual(own({ chat: free }), { action: 'wake', respawn: false });
  assert.deepEqual(own({ chat: { ...bypass, state: 'no-process' } }), { action: 'wake', respawn: true });
  assert.deepEqual(own({ chat: { ...bypass, role: 'worker' } }), { action: 'wake', respawn: false });
  // Every other check still holds
  assert.deepEqual(own({ chat: { ...bypass, state: 'busy' } }), { action: 'queue', reason: 'busy' });
  assert.deepEqual(own({ chat: bypass, ownDevices: { ...DEFAULT_OWN_DEVICES_WAKE_POLICY, mode: 'off' } }), { action: 'queue', reason: 'policy-off' });
  // A run Claudio started, writing to a worker that runs any command unasked: only with the switch
  const worker = { ...bypass, role: 'worker' as const };
  assert.deepEqual(own({ chat: worker, sender: { ...person, run: 'claudio' } }), { action: 'queue', reason: 'bypass' });
  assert.equal(own({ chat: worker, sender: { ...person, run: 'claudio' }, ownDevices: { ...DEFAULT_OWN_DEVICES_WAKE_POLICY, allowBypass: true } }).action, 'wake');
  // A sender that did not say who drives it
  assert.deepEqual(own({ chat: bypass, sender: { person: 'jose', member: true, revoked: false } }), { action: 'queue', reason: 'bypass' });
  // Through a shared project, whose log carries other members' text: the switch still decides
  const project = { ...DEFAULT_WAKE_POLICY, mode: 'members' as const };
  assert.deepEqual(own({ chat: bypass, mySpace: false, policy: project }), { action: 'queue', reason: 'bypass' });
});
