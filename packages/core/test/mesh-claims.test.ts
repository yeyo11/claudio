import assert from 'node:assert/strict';
import test from 'node:test';
import type { MeshClaimTarget } from '@claudio/shared';
import { ClaimKeeper, SecondChatRefusal, type ClaimLostNotice } from '../src/coordination/claim-keeper.ts';
import { CLAIM_GRACE_MS, CLAIM_TTL_MS, ClaimTable } from '../src/coordination/claims.ts';
import { ClockSkewError, compareHlc, HybridClock, MAX_SKEW_MS, type Hlc } from '../src/coordination/hlc.ts';
import { COORDINATION_VERSION, type ClaimMessage } from '../src/coordination/transport.ts';
import { FakeMesh, signer } from './fixtures/fake-mesh.ts';

// Claims between devices (docs/mesh-coordination.md): exclusivity, expiry on the observer's own
// monotonic clock, the HLC's order and skew bound, and the core's side over an in-memory mesh.

const ITEM: MeshClaimTarget = { project: 'p1', kind: 'item', id: 'w-1' };
const BRANCH: MeshClaimTarget = { project: 'p1', kind: 'branch', name: 'feat/x' };
const T0 = Date.parse('2026-12-17T10:00:00Z');

function message(op: ClaimMessage['op'], target: MeshClaimTarget, holder: { person: string; device: string; chat: string }, since: Hlc): ClaimMessage {
  return { v: COORDINATION_VERSION, type: 'claim', op, target, holder, ttlMs: CLAIM_TTL_MS, since, hlc: since };
}

const stamp = (wall: number, node: string, counter = 0): Hlc => ({ wall, counter, node });

/** A world of devices on one fake mesh, one monotonic clock for all, and each device's wall clock off by its own skew */
function world() {
  const mesh = new FakeMesh();
  let mono = 0;
  let wall = T0;
  const notices: Array<{ device: string; chat: string; text: string; data: ClaimLostNotice }> = [];
  const keepers: ClaimKeeper[] = [];
  const add = (person: string, device: string, skewMs = 0) => {
    const transport = mesh.device(signer(person, device));
    const keeper = new ClaimKeeper({
      transport,
      clock: new HybridClock(device, () => wall + skewMs),
      monotonic: () => mono,
      renewMs: 3_600_000,
      notice: (chat, text, data) => notices.push({ device, chat, text, data }),
    });
    keepers.push(keeper);
    return keeper;
  };
  const advance = (ms: number) => {
    mono += ms;
    wall += ms;
  };
  const close = () => {
    for (const k of keepers) k.close();
  };
  return { mesh, add, advance, notices, close };
}

test('the HLC orders by wall time, then counter, then node, and never goes back', () => {
  let wall = T0;
  const clock = new HybridClock('a', () => wall);
  const first = clock.now();
  wall -= 5_000;
  const second = clock.now();
  assert.ok(compareHlc(first, second) < 0, 'a wall clock stepping back does not take the stamps back');
  const received = clock.receive(stamp(T0 + 10_000, 'b', 3));
  assert.ok(compareHlc(second, received) < 0);
  assert.ok(compareHlc(received, clock.now()) < 0);
  assert.ok(compareHlc(stamp(1, 'a'), stamp(1, 'b')) < 0);
});

test('the HLC refuses a stamp more than 60 s ahead and stays where it was', () => {
  const clock = new HybridClock('a', () => T0);
  const before = clock.now();
  assert.throws(() => clock.receive(stamp(T0 + MAX_SKEW_MS + 1_000, 'b')), (err: unknown) => err instanceof ClockSkewError && err.aheadMs === 61_000);
  clock.receive(stamp(T0 + MAX_SKEW_MS - 1_000, 'b'));
  assert.ok(compareHlc(before, clock.now()) < 0);
});

test('an item claim is exclusive per person and a branch claim is exclusive', () => {
  const table = new ClaimTable(() => 0);
  const jose = { person: 'jose', device: 'd1', chat: 'c1' };
  const ana = { person: 'ana', device: 'd2', chat: 'c2' };
  assert.equal(table.apply(message('claim', ITEM, jose, stamp(T0, 'd1'))).kind, 'taken');
  assert.equal(table.apply(message('claim', ITEM, ana, stamp(T0 + 1, 'd2'))).kind, 'taken', 'another assignee holds their own claim on the item');
  assert.equal(table.apply(message('claim', ITEM, { ...jose, chat: 'c9' }, stamp(T0 + 2, 'd1'))).kind, 'refused', 'the same person cannot hold it twice');
  assert.equal(table.apply(message('claim', BRANCH, jose, stamp(T0, 'd1'))).kind, 'taken');
  assert.equal(table.apply(message('claim', BRANCH, ana, stamp(T0 + 5, 'd2'))).kind, 'refused');
});

test('a claim lapses at TTL plus grace after the last renewal received, on the observer clock', () => {
  let mono = 0;
  const table = new ClaimTable(() => mono);
  const jose = { person: 'jose', device: 'd1', chat: 'c1' };
  table.apply(message('claim', BRANCH, jose, stamp(T0, 'd1')));
  // An hour of renewals keeps it
  for (let i = 0; i < 60; i++) {
    mono += 60_000;
    table.apply(message('renew', BRANCH, jose, stamp(T0, 'd1')));
  }
  mono += CLAIM_TTL_MS + CLAIM_GRACE_MS - 1;
  assert.ok(table.holder(BRANCH, 'ana'));
  mono += 1;
  assert.equal(table.holder(BRANCH, 'ana'), null);
});

test('the holder wall clock does not move the expiry', () => {
  for (const skew of [-50_000, 0, 50_000]) {
    let mono = 0;
    const table = new ClaimTable(() => mono);
    const since = stamp(T0 + skew, 'd1');
    table.apply(message('claim', BRANCH, { person: 'jose', device: 'd1', chat: 'c1' }, since));
    mono += 194_999;
    assert.ok(table.holder(BRANCH, 'x'), `held at skew ${String(skew)}`);
    mono += 1;
    assert.equal(table.holder(BRANCH, 'x'), null, `freed at skew ${String(skew)}`);
  }
});

test('a race resolves to the earlier claim whatever order the messages arrive in', () => {
  const a = message('claim', BRANCH, { person: 'jose', device: 'd1', chat: 'c1' }, stamp(T0, 'd1'));
  const b = message('claim', BRANCH, { person: 'ana', device: 'd2', chat: 'c2' }, stamp(T0 + 10, 'd2'));
  const one = new ClaimTable(() => 0);
  one.apply(a);
  assert.equal(one.apply(b).kind, 'refused');
  const two = new ClaimTable(() => 0);
  two.apply(b);
  assert.equal(two.apply(a).kind, 'replaced');
  assert.equal(one.holder(BRANCH, 'x')?.holder.person, 'jose');
  assert.equal(two.holder(BRANCH, 'x')?.holder.person, 'jose');
});

test('a refusal names the holder, since when and in how long it lapses', () => {
  const w = world();
  try {
    const jose = w.add('jose', 'd1');
    const ana = w.add('ana', 'd2');
    jose.claim('c1', [BRANCH]);
    w.mesh.flush();
    assert.deepEqual(ana.refusalFor(BRANCH, 'c2'), { holder: { person: 'jose', device: 'd1', chat: 'c1' }, since: new Date(T0).toISOString(), expiresInMs: CLAIM_TTL_MS + CLAIM_GRACE_MS });
    const outcome = ana.claim('c2', [BRANCH]);
    assert.deepEqual(outcome.taken, []);
    assert.equal(outcome.refused[0]?.refusal.holder.chat, 'c1');
  } finally {
    w.close();
  }
});

test('the process exit releases the claims at once on every device', () => {
  const w = world();
  try {
    const jose = w.add('jose', 'd1');
    const ana = w.add('ana', 'd2');
    jose.claim('c1', [ITEM, BRANCH]);
    w.mesh.flush();
    assert.ok(ana.table.holder(BRANCH, 'ana'));
    jose.released('c1');
    w.mesh.flush();
    assert.equal(ana.table.holder(BRANCH, 'ana'), null);
    assert.equal(ana.table.holder(ITEM, 'jose'), null);
    assert.deepEqual(jose.held('c1'), []);
  } finally {
    w.close();
  }
});

test('no second chat of the same person on an item their claim holds, even from another device', () => {
  const w = world();
  try {
    const laptop = w.add('jose', 'd1');
    const desktop = w.add('jose', 'd3');
    laptop.claim('c1', [ITEM]);
    w.mesh.flush();
    assert.throws(() => desktop.assertNoSecondChat({ project: 'p1', kind: 'item', id: 'w-1' }, 'c7'), (err: unknown) => err instanceof SecondChatRefusal && err.statusCode === 409 && err.refusal.holder.chat === 'c1');
    // The holding chat itself is no second chat
    laptop.assertNoSecondChat({ project: 'p1', kind: 'item', id: 'w-1' }, 'c1');
    // Another person's claim on the item does not stop this person
    const ana = w.add('ana', 'd2');
    ana.assertNoSecondChat({ project: 'p1', kind: 'item', id: 'w-1' }, 'c8');
  } finally {
    w.close();
  }
});

test('a dropped connection frees no claim; a holder back after its claim lapsed and was taken is told it lost', () => {
  const w = world();
  try {
    const jose = w.add('jose', 'd1');
    const ana = w.add('ana', 'd2');
    jose.claim('c1', [BRANCH]);
    w.mesh.flush();
    w.mesh.cut('d1');
    w.advance(100_000);
    assert.ok(ana.table.holder(BRANCH, 'ana'), 'cut off, the claim stands until it expires');
    // Its core goes on renewing into the void, so in its own eyes it still holds
    jose.renewAll();
    w.advance(95_000);
    assert.equal(ana.claim('c2', [BRANCH]).taken.length, 1);
    w.mesh.flush();
    w.mesh.restore('d1');
    w.mesh.flush();
    assert.deepEqual(jose.held('c1'), []);
    const notice = w.notices.find((n) => n.device === 'd1');
    assert.equal(notice?.chat, 'c1');
    assert.equal(notice?.data.why, 'refused');
    assert.equal(notice?.data.holder.person, 'ana');
    assert.equal(ana.table.holder(BRANCH, 'x')?.holder.person, 'ana');
    assert.deepEqual(ana.held('c2'), [BRANCH], "the comeback's stale refusal does not make the new holder give up");
    assert.equal(w.notices.filter((n) => n.device === 'd2').length, 0);
    // The loser learns who holds it from the next renewal
    ana.renewAll();
    w.mesh.flush();
    assert.equal(jose.table.holder(BRANCH, 'x')?.holder.person, 'ana');
  } finally {
    w.close();
  }
});

test('a holder back while its claim stands renews at once on the new session and keeps it', () => {
  const w = world();
  try {
    const jose = w.add('jose', 'd1');
    const ana = w.add('ana', 'd2');
    jose.claim('c1', [BRANCH]);
    w.mesh.flush();
    w.mesh.cut('d1');
    w.advance(150_000);
    w.mesh.restore('d1');
    w.mesh.flush();
    w.advance(150_000);
    assert.equal(ana.table.holder(BRANCH, 'x')?.holder.person, 'jose', 'the renewal on reconnect counted');
    assert.equal(w.notices.length, 0);
  } finally {
    w.close();
  }
});

test('after a core restart the chat claims again, and a claim taken meanwhile becomes a notice', () => {
  const w = world();
  try {
    const first = w.add('jose', 'd1');
    const ana = w.add('ana', 'd2');
    first.claim('c1', [ITEM, BRANCH]);
    w.mesh.flush();
    // The core dies without a word: its claims lapse on the other devices, and someone takes the branch
    w.mesh.remove('d1');
    w.advance(CLAIM_TTL_MS + CLAIM_GRACE_MS);
    ana.claim('c2', [BRANCH]);
    w.mesh.flush();
    const restarted = w.add('jose', 'd1');
    w.advance(30_000);
    ana.renewAll();
    w.mesh.flush();
    const outcome = restarted.reclaim('c1', [ITEM, BRANCH]);
    w.mesh.flush();
    assert.deepEqual(outcome.taken, [ITEM]);
    const notice = w.notices.find((n) => n.device === 'd1');
    assert.equal(notice?.data.why, 'restart');
    assert.equal(notice?.data.holder.person, 'ana');
    assert.match(notice?.text ?? '', /no longer holds the claim on branch feat\/x/);
  } finally {
    w.close();
  }
});

test('a claim signed by another device than the holder it names, or from a clock 61 s ahead, is ignored', () => {
  const w = world();
  try {
    const ana = w.add('ana', 'd2');
    const forger = w.mesh.device(signer('eve', 'd6'));
    forger.publish('p1', message('claim', BRANCH, { person: 'jose', device: 'd1', chat: 'c1' }, stamp(T0, 'd6')));
    const ahead = stamp(T0 + 61_000, 'd6');
    forger.publish('p1', { ...message('claim', BRANCH, { person: 'eve', device: 'd6', chat: 'c6' }, ahead), hlc: ahead });
    w.mesh.flush();
    assert.equal(ana.table.holder(BRANCH, 'x'), null);
  } finally {
    w.close();
  }
});

test('a race between two devices ends with one holder and a notice for the loser', () => {
  const w = world();
  try {
    const jose = w.add('jose', 'd1');
    const ana = w.add('ana', 'd2', 5_000);
    // Both claim before hearing of the other; jose's clock is earlier
    jose.claim('c1', [BRANCH]);
    ana.claim('c2', [BRANCH]);
    w.mesh.flush();
    assert.equal(jose.table.holder(BRANCH, 'x')?.holder.person, 'jose');
    assert.equal(ana.table.holder(BRANCH, 'x')?.holder.person, 'jose');
    assert.deepEqual(ana.held('c2'), []);
    assert.deepEqual(jose.held('c1'), [BRANCH]);
    assert.equal(w.notices.filter((n) => n.device === 'd2').length, 1);
    assert.equal(w.notices.find((n) => n.device === 'd2')?.data.why, 'race');
  } finally {
    w.close();
  }
});
