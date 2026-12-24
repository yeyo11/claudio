import assert from 'node:assert/strict';
import test from 'node:test';
import { Db } from '../src/db.ts';
import { TelemetrySender } from '../src/telemetry-sender.ts';
import { TELEMETRY_CAPS, TelemetryStore } from '../src/telemetry-store.ts';
import { fakeIngest } from './fake-ingest.ts';
import { tempConfig } from './helpers.ts';

const EVENT = '{"event_id":"0123456789abcdef0123456789abcdef","level":"error"}';
const HOUR = 3_600_000;

async function setup(t: test.TestContext) {
  const ingest = await fakeIngest();
  const db = new Db(tempConfig());
  const store = new TelemetryStore(db.connection);
  const state = { on: true, now: Date.parse('2026-12-24T10:00:00Z') };
  const failures: unknown[] = [];
  const sender = new TelemetrySender({ store, destination: () => (state.on ? ingest.dsn : undefined), now: () => state.now, onFailure: (error) => failures.push(error) });
  t.after(async () => {
    await sender.stop();
    await ingest.close();
    db.close();
    assert.deepEqual(failures, []);
  });
  const queue = (kind: 'error' | 'transaction' | 'usage' = 'error'): number => store.enqueue(kind, EVENT, new Date(state.now));
  const states = (): string[] => store.ledger().map((entry) => entry.state).reverse();
  return { ingest, store, state, sender, queue, states };
}

async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('what waits is sent once, as an envelope that says nothing of the machine', async (t) => {
  const { ingest, sender, queue, states } = await setup(t);
  queue();
  await sender.flush();
  await sender.flush();
  assert.deepEqual(states(), ['sent']);
  assert.equal(ingest.received.length, 1);
  const { url, headers, body } = ingest.received[0]!;
  assert.match(url, /^\/api\/1\/envelope\/\?sentry_version=7&sentry_key=key$/);
  assert.equal(headers['content-type'], 'application/x-sentry-envelope');
  assert.deepEqual(body.split('\n'), ['{"event_id":"0123456789abcdef0123456789abcdef","sent_at":"2026-12-24T10:00:00.000Z"}', '{"type":"event"}', EVENT]);
  // What `fetch` adds on its own: none of it names the person, the machine or this version
  assert.deepEqual(Object.keys(headers).filter((name) => !['accept', 'accept-encoding', 'accept-language', 'connection', 'content-length', 'content-type', 'host', 'sec-fetch-mode', 'user-agent'].includes(name)), []);
  assert.equal(headers['user-agent'], 'node');
});

test('with Sentry or the network down everything waits, longer each time, and then leaves', async (t) => {
  const { ingest, sender, queue, states, state } = await setup(t);
  queue();
  queue();
  ingest.answer = { status: 503 };
  const waits: number[] = [];
  for (let round = 0; round < 9; round += 1) {
    await sender.flush();
    waits.push(sender.heldUntil - state.now);
    const { begun } = ingest;
    await sender.flush();
    assert.equal(ingest.begun, begun, 'nothing is tried before its time');
    state.now = sender.heldUntil;
  }
  assert.equal(ingest.begun, 9, 'one request a round: the second row waits with the first');
  assert.ok(waits[0]! >= 45_000 && waits[0]! <= 75_000, String(waits[0]));
  assert.ok(waits[3]! > waits[0]! * 3, waits.join());
  assert.ok(waits.every((wait) => wait <= HOUR * 1.25), waits.join());
  assert.deepEqual(states(), ['queued', 'queued']);
  ingest.answer = { status: 200 };
  await sender.flush();
  assert.deepEqual(states(), ['sent', 'sent']);
});

test('a refused report is dropped; it does not hold the ones behind it', async (t) => {
  const { ingest, sender, queue, states } = await setup(t);
  queue();
  queue();
  ingest.answer = { status: 400 };
  await sender.flush();
  assert.deepEqual(states(), ['dropped', 'dropped']);
  assert.equal(sender.heldUntil, 0);
});

test('a limit on one kind holds that kind only, until it ends', async (t) => {
  const { ingest, sender, queue, states, state } = await setup(t);
  queue('transaction');
  queue('transaction');
  queue('error');
  ingest.answer = { status: 429, headers: { 'x-sentry-rate-limits': '600:transaction:project' } };
  await sender.flush();
  // The error went out and met the same 429, which names transactions: Sentry had no room for it either
  assert.deepEqual(states(), ['queued', 'queued', 'queued']);
  assert.equal(ingest.begun, 2, 'the second transaction was not tried');
  ingest.answer = { status: 200 };
  state.now = Math.max(sender.heldUntil, state.now);
  if (state.now >= Date.parse('2026-12-24T10:10:00Z')) state.now = Date.parse('2026-12-24T10:09:00Z');
  await sender.flush();
  assert.deepEqual(states(), ['queued', 'queued', 'sent']);
  state.now = Date.parse('2026-12-24T10:11:00Z');
  await sender.flush();
  assert.deepEqual(states(), ['sent', 'sent', 'sent']);
});

test('a "no" ends the request under way, and nothing more is sent', async (t) => {
  const { ingest, sender, queue, states, state, store } = await setup(t);
  queue();
  queue();
  ingest.answer = 'hang';
  const round = sender.flush();
  await until('the request', () => ingest.begun === 1);
  state.on = false;
  store.dropPending();
  sender.cancel();
  await round;
  assert.deepEqual(states(), ['dropped', 'dropped']);
  await sender.flush();
  assert.equal(ingest.begun, 1);
});

test('what was being sent when the server stops waits for the next one', async (t) => {
  const { ingest, sender, queue, states } = await setup(t);
  queue();
  ingest.answer = 'hang';
  const round = sender.flush();
  await until('the request', () => ingest.begun === 1);
  await sender.stop();
  await round;
  assert.deepEqual(states(), ['queued']);
});

test('a redirect is not followed: a network\'s sign-in page is handed nothing', async (t) => {
  const { ingest, sender, queue, states } = await setup(t);
  const portal = await fakeIngest();
  t.after(() => portal.close());
  queue();
  ingest.answer = { status: 307, headers: { location: `${portal.dsn.replace('key@', '').slice(0, -2)}/login` } };
  await sender.flush();
  assert.equal(portal.begun, 0);
  assert.deepEqual(states(), ['queued']);
});

test('a claim is another process\'s until it is clear that process died', async (t) => {
  const { ingest, sender, queue, states, state, store } = await setup(t);
  store.claim(queue(), new Date(state.now));
  await sender.flush();
  assert.equal(ingest.begun, 0);
  state.now += 6 * 60_000;
  await sender.flush();
  assert.deepEqual(states(), ['sent']);
});

test('two senders on one database send each row once', async (t) => {
  const { ingest, sender, queue, store, states } = await setup(t);
  for (let n = 0; n < 20; n += 1) queue();
  const other = new TelemetrySender({ store, destination: () => ingest.dsn });
  await Promise.all([sender.flush(), other.flush()]);
  assert.equal(ingest.received.length, 20);
  assert.deepEqual(new Set(states()), new Set(['sent']));
});

test('an installation reports one failure once an hour, and no more than its caps', async (t) => {
  const { store } = await setup(t);
  const start = Date.parse('2026-12-24T10:00:00Z');
  const admit = (fingerprint: string, at: number): boolean => store.admit('error', fingerprint, new Date(at));
  assert.equal(admit('one', start), true);
  assert.equal(admit('one', start + HOUR - 1), false);
  assert.equal(admit('one', start + HOUR + 1), true);

  const { store: fresh } = await setup(t);
  const inHour = Array.from({ length: TELEMETRY_CAPS.errorsAnHour + 5 }, (_, n) => fresh.admit('error', `a${String(n)}`, new Date(start)));
  assert.equal(inHour.filter(Boolean).length, TELEMETRY_CAPS.errorsAnHour);
  let day = TELEMETRY_CAPS.errorsAnHour;
  for (let hour = 1; hour < 23; hour += 1) for (let n = 0; n < 30; n += 1) if (fresh.admit('error', `${String(hour)}-${String(n)}`, new Date(start + hour * (HOUR + 1)))) day += 1;
  assert.equal(day, TELEMETRY_CAPS.errorsADay);
  assert.equal(fresh.admit('error', 'next day', new Date(start + 25 * HOUR)), true, 'the oldest left the window');

  const timings = Array.from({ length: TELEMETRY_CAPS.transactionsADay + 5 }, () => fresh.admit('transaction', '', new Date(start)));
  assert.equal(timings.filter(Boolean).length, TELEMETRY_CAPS.transactionsADay, 'timings have a cap of their own');
});
