import assert from 'node:assert/strict';
import { test } from 'node:test';
import { USAGE_COUNTERS } from '@claudio/shared';
import { rebuildEnvelope, createRebuilder, usageReport, type TelemetryErrorEvent, type TelemetryEvent } from '../src/index.ts';
import { installRoot, LogRing, LOG_RING_LINES, MAX_REPORTS_A_MINUTE, Reporter, tapConsole, type LogLevel, type ReporterOptions } from '../src/node.ts';
import { clientOptions, ingestUrl, Limits, NOTHING_COLLECTED, readEnvelope, writeEnvelope } from '../src/sentry.ts';
import { CANARIES, leaked } from './canaries.ts';
import { sourceFacts } from './facts.ts';
import { rawError, ROOT } from './raw-events.ts';

/* What a Node process reports with. Nothing here reaches a network: what may leave is collected in a list. */

const DSN = 'http://key@127.0.0.1:9/1';

async function reporter(over: Partial<ReporterOptions> = {}): Promise<{ reporter: Reporter; events: TelemetryEvent[]; failures: unknown[] }> {
  const events: TelemetryEvent[] = [];
  const failures: unknown[] = [];
  const made = new Reporter({
    dsn: DSN,
    facts: await sourceFacts(),
    identity: { component: 'server', distribution: 'source', release: 'claudio@1.2.3' },
    roots: [installRoot(import.meta.url)],
    enabled: () => true,
    deliver: (event) => events.push(event),
    onFailure: (error) => failures.push(error),
    ...over,
  });
  return { reporter: made, events, failures };
}

const errorIn = (event: TelemetryEvent | undefined): TelemetryErrorEvent => {
  assert.ok(event && event.type !== 'transaction');
  return event;
};

test('the SDK is told to collect nothing, and is given no integration that looks at the process', () => {
  const flat = JSON.stringify(NOTHING_COLLECTED);
  assert.equal(/true|[1-9]/.test(flat), false, flat);
  const options = clientOptions({ dsn: DSN, rebuild: () => null, deliver: () => undefined });
  assert.deepEqual(options.integrations?.map((one) => one.name).sort(), ['Dedupe', 'EventFilters', 'LinkedErrors']);
  assert.equal(options.sendClientReports, false);
  for (const hook of [options.beforeSendLog, options.beforeBreadcrumb, options.beforeSendMetric]) assert.equal((hook as (value: unknown) => unknown)({}), null);
});

test('reporting adds no handler to the process', async () => {
  const names = ['uncaughtException', 'unhandledRejection', 'beforeExit', 'exit', 'SIGTERM'];
  const before = names.map((name) => process.listenerCount(name));
  const { reporter: made, events } = await reporter();
  made.error(new Error('database is locked'));
  await made.flush(2_000);
  assert.equal(events.length, 1);
  assert.deepEqual(names.map((name) => process.listenerCount(name)), before);
});

test('nothing private in an error, its causes, its log lines or a child process\'s output leaves', async () => {
  for (const canary of CANARIES) {
    const { reporter: made, events, failures } = await reporter();
    made.log('error', `chat failed: ${canary.text}`);
    made.log('warning', canary.text);
    const cause = Object.assign(new Error(`open '${canary.text}'`), { path: canary.text, code: canary.text });
    const error = Object.assign(new Error(canary.text, { cause }), { stderr: canary.text, spawnargs: [canary.text] });
    error.name = canary.text;
    made.error(error, { area: 'chats', route: `GET /chats/${canary.text}`, status: 500, output: [canary.text, `panicked at ${canary.text}`] });
    made.error(canary.text);
    made.timing({ route: `GET /${canary.text}`, status: 200, startedAt: Date.now(), durationMs: 5 });
    await made.flush(2_000);
    assert.deepEqual(failures, []);
    assert.equal(events.length, 2, `${canary.kind}: two errors, and no timing of a route that is none of ours`);
    assert.deepEqual(leaked(JSON.stringify(events), canary), [], canary.kind);
  }
});

test('an error keeps what repairs it: its code, its causes, where it broke and what was logged before', async () => {
  const { reporter: made, events } = await reporter({ roots: [ROOT], installId: () => '7d1c2f0e-5b8a-4c3d-9e6f-0a1b2c3d4e5f' });
  made.log('warning', 'slow request');
  const cause = Object.assign(new Error("ENOENT: no such file or directory, open '/home/zoraida/x'"), { code: 'ENOENT' });
  const error = new TypeError('database is locked', { cause });
  // As the bundle's own stack says it: a run from source has no file a report may name
  error.stack = `TypeError: database is locked\n    at Chats.start (file://${ROOT}/server.mjs:1200:7)`;
  made.error(error, { area: 'chats', route: 'GET /api/chats/:id', status: 500, forwarded: true, level: 'fatal' });
  made.log('error', 'logged after the failure');
  await made.flush(2_000);
  const event = errorIn(events[0]);
  assert.deepEqual(event.tags, { component: 'server', distribution: 'source', area: 'chats', route: 'GET /api/chats/:id', status: 500, forwarded: 'true' });
  assert.equal(event.level, 'fatal');
  assert.deepEqual(event.exception.values.map((value) => [value.type, value.code]), [['Error', 'ENOENT'], ['TypeError', undefined]]);
  assert.deepEqual(event.exception.values[1]?.stacktrace?.frames, [{ filename: 'app:///server.mjs', function: 'Chats.start', lineno: 1200, colno: 7, in_app: true }]);
  assert.deepEqual(event.breadcrumbs?.map((crumb) => [crumb.level, crumb.message]), [['warning', 'slow request']]);
  assert.equal(event.user?.id, '7d1c2f0e-5b8a-4c3d-9e6f-0a1b2c3d4e5f');
});

test('a timing carries its route, its status and how long it took, and no installation id', async () => {
  const { reporter: made, events } = await reporter({ installId: () => '7d1c2f0e-5b8a-4c3d-9e6f-0a1b2c3d4e5f' });
  made.timing({ route: 'GET /api/chats/:id', area: 'chats', status: 404, startedAt: 1_797_000_000_000, durationMs: 250 });
  await made.flush(2_000);
  const event = events[0];
  assert.ok(event?.type === 'transaction');
  assert.deepEqual([event.transaction, event.start_timestamp, event.timestamp, event.contexts.trace.status], ['GET /api/chats/:id', 1_797_000_000, 1_797_000_000.25, 'not_found']);
  assert.equal(JSON.stringify(event).includes('7d1c2f0e'), false);
});

test('with reports off nothing is kept, built or sent, and a "no" counts at once', async () => {
  let on = false;
  const { reporter: made, events } = await reporter({ enabled: () => on });
  made.log('error', 'slow request');
  made.error(new Error('database is locked'));
  await made.flush(500);
  assert.deepEqual(events, []);
  on = true;
  made.log('error', 'slow request');
  made.forget();
  made.error(new Error('database is locked'));
  await made.flush(2_000);
  assert.equal(errorIn(events[0]).breadcrumbs, undefined, 'neither the line of when it was off nor the forgotten one');
});

test('a loop that throws is reported a few times a minute, and a failure of telemetry never reaches the caller', async () => {
  const { reporter: made, events } = await reporter();
  for (let n = 0; n < MAX_REPORTS_A_MINUTE * 5; n += 1) made.error(Object.assign(new Error('database is locked'), { n }));
  await made.flush(2_000);
  assert.ok(events.length > 0 && events.length <= MAX_REPORTS_A_MINUTE, String(events.length));

  const broken = await reporter({ deliver: () => { throw new Error('the outbox is full'); } });
  broken.reporter.error(new Error('database is locked'));
  await broken.reporter.flush(2_000);
  assert.equal(broken.failures.length, 1);
});

test('the log ring is bounded and holds only scrubbed text', () => {
  const ring = new LogRing((text) => text.replace('zoraida', '<w>'));
  for (let n = 0; n < LOG_RING_LINES * 2; n += 1) ring.add('warning', `zoraida ${String(n)}`);
  assert.equal(JSON.stringify(ring).includes('zoraida'), false);
  assert.equal(ring.recent().at(-1)?.message, `<w> ${String(LOG_RING_LINES * 2 - 1)}`);
  ring.clear();
  assert.deepEqual(ring.recent(), []);
});

test('the console still prints what is kept, and gets its own functions back', () => {
  const own = { warn: console.warn, error: console.error };
  const printed: unknown[][] = [];
  const kept: [LogLevel, string][] = [];
  console.warn = (...args: unknown[]) => void printed.push(args);
  const quiet = console.warn;
  try {
    const release = tapConsole((level, line) => kept.push([level, line]));
    console.warn('the disk is full', { path: 'x' });
    console.warn({ path: 'x' });
    assert.deepEqual(printed, [['the disk is full', { path: 'x' }], [{ path: 'x' }]]);
    assert.deepEqual(kept, [['warning', 'the disk is full']], 'the text alone, never the object beside it');
    release();
    assert.equal(console.warn, quiet);
  } finally {
    Object.assign(console, own);
  }
});

test('an envelope is read back as it was written, whichever way its items say their length', async () => {
  const rebuild = createRebuilder({ facts: await sourceFacts(), roots: [ROOT] });
  const event = rebuild(rawError());
  assert.ok(event);
  const text = writeEnvelope('error', event, { dsn: DSN, now: new Date('2026-12-24T10:00:00Z') });
  const read = readEnvelope(text);
  assert.deepEqual(read[0], { event_id: event.event_id, sent_at: '2026-12-24T10:00:00.000Z', dsn: DSN });
  assert.deepEqual(rebuildEnvelope(read, rebuild)?.[1][0][1], event);

  const payload = JSON.stringify(event);
  const measured = `{"dsn":"${DSN}"}\n{"type":"attachment","length":7}\nzoraida\n{"type":"event","length":${String(Buffer.byteLength(payload))}}\n${payload}\n`;
  assert.deepEqual(rebuildEnvelope(readEnvelope(Buffer.from(measured)), rebuild)?.[1], [[{ type: 'event' }, event]]);
  for (const bad of ['', 'zoraida', '{}\n{"type":"event","length":3}\n{x}\n']) assert.throws(() => readEnvelope(Buffer.from(bad)), bad);
});

test('what is sent to Sentry goes to its envelope endpoint, and its limits are heeded for each kind', () => {
  assert.match(ingestUrl('https://abc@o1.ingest.de.sentry.io/42') ?? '', /^https:\/\/o1\.ingest\.de\.sentry\.io\/api\/42\/envelope\/\?/);
  const limits = new Limits();
  limits.read(200, new Headers({ 'x-sentry-rate-limits': '60:transaction:key, 2700:trace_metric:organization' }), 1_000);
  assert.deepEqual([limits.until('error'), limits.until('transaction'), limits.until('usage')], [0, 61_000, 2_701_000]);
  limits.read(429, new Headers({ 'retry-after': '10' }), 1_000);
  assert.equal(limits.until('error'), 11_000);
});

test('usage leaves as one count per day and name, with the day as its only time and nothing of the installation', () => {
  const report = usageReport([{ day: '2026-12-22', name: 'screen.home', count: 3 }], { release: 'claudio@1.2.3', distribution: 'docker' });
  assert.ok(report);
  const { trace_id: trace, ...item } = report.items[0]!;
  assert.match(trace, /^[0-9a-f]{32}$/);
  assert.deepEqual(item, {
    timestamp: Date.parse('2026-12-22T00:00:00Z') / 1000,
    name: 'screen.home',
    type: 'counter',
    value: 3,
    attributes: { day: { value: '2026-12-22', type: 'string' }, 'sentry.release': { value: 'claudio@1.2.3', type: 'string' }, distribution: { value: 'docker', type: 'string' } },
  });
  assert.deepEqual(report.ingest_settings, { infer_ip: 'never', infer_user_agent: 'never' });
  const text = Buffer.from(writeEnvelope('usage', report)).toString();
  assert.deepEqual(JSON.parse(text.split('\n')[1]!), { type: 'trace_metric', item_count: 1, content_type: 'application/vnd.sentry.items.trace-metric+json' });
});

test('a usage row that is not a counter of ours on a day is left out', () => {
  const name = USAGE_COUNTERS[0];
  for (const { text } of CANARIES) {
    assert.equal(usageReport([{ day: '2026-12-22', name: text, count: 1 }, { day: text, name, count: 1 }], {}), null);
  }
  for (const count of [0, -1, 1.5, Number.NaN]) assert.equal(usageReport([{ day: '2026-12-22', name, count }], {}), null);
  assert.equal(usageReport([], {}), null);
});
