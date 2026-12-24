import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECKED_AT_EGRESS, createRebuilder, rebuildEnvelope, toTelemetryEvent, type TelemetryErrorEvent, type TelemetryTransaction } from '../src/index.ts';
import { sourceFacts } from './facts.ts';
import { rawError, rawTransaction, ROOT } from './raw-events.ts';

const installId = '7d1c2f0e-5b8a-4c3d-9e6f-0a1b2c3d4e5f';

test('an error event is exactly the allow-list', async () => {
  const event = toTelemetryEvent(rawError(), { facts: await sourceFacts(), roots: [ROOT], installId });
  assert.deepEqual(event, {
    event_id: '0123456789abcdef0123456789abcdef',
    platform: 'node',
    timestamp: 1_797_000_000.123,
    release: 'claudio@0.25.0',
    environment: 'production',
    tags: { distribution: 'desktop', component: 'server', shell: '0.24.0', payload: '0.25.0', route: 'GET /chats/:id', area: 'chats', status: 500, forwarded: 'true' },
    sdk: { name: 'claudio', version: '1', settings: { infer_ip: 'never' } },
    level: 'error',
    contexts: { os: { name: 'Linux', version: '7', arch: 'x64' }, runtime: { name: 'node', version: '24' } },
    user: { id: installId },
    exception: {
      values: [
        { type: 'Error', code: 'ENOENT', value: "ENOENT: no such file or directory, open '<path>'", stacktrace: { frames: [{ filename: 'node:internal/fs/promises', function: 'open', lineno: 639, colno: 25, in_app: false }] } },
        {
          type: 'TypeError',
          value: '<w>',
          stacktrace: { frames: [{ filename: '<external>', in_app: false }, { filename: 'app:///server.mjs', function: 'Chats.start', lineno: 1200, colno: 7, in_app: true }] },
        },
      ],
    },
    breadcrumbs: [
      { category: 'log', message: 'slow request', level: 'warning', timestamp: 1_797_000_000 },
      { category: 'navigation', message: '/chats/:id', timestamp: 1_797_000_001 },
    ],
    fingerprint: ['TypeError', '', 'app:///server.mjs:Chats.start'],
    debug_meta: { images: [{ type: 'sourcemap', debug_id: '550e8400-e29b-41d4-a716-446655440000', code_file: 'app:///server.mjs' }] },
  });
});

test('a transaction keeps its route and its times, and never the installation id', async () => {
  const event = toTelemetryEvent(rawTransaction(), { facts: await sourceFacts(), roots: [ROOT], installId });
  assert.deepEqual(event, {
    event_id: 'abcdef0123456789abcdef0123456789',
    platform: 'node',
    timestamp: 1_797_000_000.25,
    release: 'claudio@0.25.0',
    environment: 'production',
    tags: { component: 'server', route: 'GET /chats/:id', status: 200 },
    sdk: { name: 'claudio', version: '1', settings: { infer_ip: 'never' } },
    type: 'transaction',
    transaction: 'GET /chats/:id',
    transaction_info: { source: 'route' },
    start_timestamp: 1_797_000_000,
    contexts: { trace: { trace_id: '0123456789abcdef0123456789abcdef', span_id: '0123456789abcdef', op: 'http.server', status: 'ok' } },
    spans: [{ span_id: 'fedcba9876543210', trace_id: '0123456789abcdef0123456789abcdef', parent_span_id: '0123456789abcdef', op: 'task', status: 'ok', start_timestamp: 1_797_000_000.1, timestamp: 1_797_000_000.2 }],
  });
});

test('rebuilding again changes nothing, because the server rebuilds what another process rebuilt', async () => {
  const facts = await sourceFacts();
  const server = createRebuilder({ facts, installId });
  for (const raw of [rawError(), rawTransaction()]) {
    const once = createRebuilder({ facts, roots: [ROOT], installId })(raw);
    assert.deepEqual(server(once), once);
  }
});

test("a page's event is finished by the server: its identity, the installation's id and the wording", async () => {
  const web = createRebuilder({ facts: CHECKED_AT_EGRESS, roots: ['http://192.168.1.4:8797'], identity: { component: 'web', release: 'claudio@0.25.0' } });
  const server = createRebuilder({ facts: await sourceFacts(), roots: [ROOT], identity: { distribution: 'docker' }, installId });
  const raw = {
    platform: 'javascript',
    tags: { route: '/chats/quillberg' },
    exception: { values: [{ type: 'Quillberg', value: 'zoraida wrote this', stacktrace: { frames: [{ filename: 'http://192.168.1.4:8797/assets/index-abc12345.js', function: 'Xe', lineno: 1, colno: 2204 }] } }] },
  };
  const sent = server(web(raw)) as TelemetryErrorEvent;
  assert.deepEqual(sent.tags, { distribution: 'docker', component: 'web' });
  assert.equal(sent.release, 'claudio@0.25.0');
  assert.deepEqual(sent.user, { id: installId });
  assert.equal(sent.exception.values[0]?.type, 'Error');
  assert.equal(sent.exception.values[0]?.value, '<w>');
  assert.equal(sent.exception.values[0]?.stacktrace?.frames[0]?.filename, 'app:///assets/index-abc12345.js');
});

test('a route is one the server or the web has, never a path that was visited', async () => {
  const rebuild = createRebuilder({ facts: await sourceFacts() });
  const named = (transaction: string): string | undefined => (rebuild({ ...rawTransaction(), transaction }) as TelemetryTransaction | null)?.transaction;
  assert.equal(named('GET /api/chats/:id'), 'GET /api/chats/:id');
  assert.equal(named('/settings/:group?/:detail?'), '/settings/:group?/:detail?');
  for (const visited of ['/chats/quillberg', 'GET /chats/550e8400', 'http://host/chats/:id', 'GET /chats/:id?q=quillberg', '/projects/:id/quillberg']) assert.equal(named(visited), undefined, visited);
});

test('a code is a system one, a Node one or one the source names', async () => {
  const rebuild = createRebuilder({ facts: await sourceFacts() });
  const coded = (code: unknown): string | undefined => (rebuild({ exception: { values: [{ type: 'Error', code }] } }) as TelemetryErrorEvent).tags.code;
  for (const code of ['ENOENT', 'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ABORT_ERR', 'ERR_HTTP2_STREAM_CANCEL', 'forward.version-mismatch']) assert.equal(coded(code), code);
  // Only the listed names: a code is a property anybody can set
  for (const code of ['MODULE_NOT_FOUND_ACME', 'ACME_NOT_FOUND', 'NOT_FOUND']) assert.equal(coded(code), undefined);
  for (const code of ['quillberg', 'terminal.quillberg', 'EQUILLBERG', 'quillberg.not-found', 7, null, {}]) assert.equal(coded(code), undefined, String(code));
});

test('only files Claudio ships are named, and nothing outside the install directory is', () => {
  const rebuild = createRebuilder({ facts: CHECKED_AT_EGRESS, roots: [ROOT, ''] });
  const file = (filename: string): string | undefined => (rebuild({ exception: { values: [{ stacktrace: { frames: [{ filename }] } }] } }) as TelemetryErrorEvent).exception.values[0]?.stacktrace?.frames[0]?.filename;
  assert.equal(file(`file://${ROOT}/server.mjs`), 'app:///server.mjs');
  assert.equal(file('node:internal/timers'), 'node:internal/timers');
  for (const other of [`${ROOT}/../../home/zoraida/x.js`, `${ROOT}/workspace/quillberg/index.js`, `${ROOT}-quillberg/server.mjs`, '/home/zoraida/server.mjs', 'app:///../zoraida/x.js', 'node:quillberg zoraida', 'server.mjs', '']) {
    assert.equal(file(other), '<external>', other);
  }
});

test("a function is named only in a file of ours, and only by what can be a name", () => {
  const rebuild = createRebuilder({ facts: CHECKED_AT_EGRESS, roots: [ROOT] });
  const called = (name: string, filename = `${ROOT}/server.mjs`): string | undefined => (rebuild({ exception: { values: [{ stacktrace: { frames: [{ filename, function: name }] } }] } }) as TelemetryErrorEvent).exception.values[0]?.stacktrace?.frames[0]?.function;
  for (const name of ['Chats.start', 'new Chats', 'async Chats.#start', 'Object.<anonymous>', 'run [as next]', 'Module._compile']) assert.equal(called(name), name);
  for (const name of ['192.168.47.203', 'quillberg-billing', 'zoraida vexley', 'zoraida@quillberg.example', 'Object.quillberg/x', 'ghp_Zq8Xw2Lm9Tk4Rv7Bn3Hc6Yd1', '']) assert.equal(called(name), undefined, name);
  assert.equal(called('start', '/home/zoraida/x.js'), undefined);
});

test('two reports of one failure share a fingerprint across builds of the web', () => {
  const rebuild = createRebuilder({ facts: CHECKED_AT_EGRESS, roots: [ROOT] });
  const print = (filename: string, name: string): string[] => (rebuild({ exception: { values: [{ type: 'TypeError', stacktrace: { frames: [{ filename, function: name }] } }] } }) as TelemetryErrorEvent).fingerprint;
  assert.deepEqual(print(`${ROOT}/assets/ChatView-Ab12_-9z.js`, 'Xe'), print(`${ROOT}/assets/ChatView-Zz98aB7c.js`, 'q'));
  assert.notDeepEqual(print(`${ROOT}/server.mjs`, 'one'), print(`${ROOT}/server.mjs`, 'two'));
});

test('lists are bounded and keep the end that matters', () => {
  const crumbs = Array.from({ length: 80 }, (_, i) => ({ category: 'log', message: `line ${String(i)}` }));
  const frames = Array.from({ length: 300 }, (_, i) => ({ filename: `${ROOT}/server.mjs`, lineno: i }));
  const event = createRebuilder({ facts: CHECKED_AT_EGRESS, roots: [ROOT] })({ breadcrumbs: crumbs, exception: { values: [{ stacktrace: { frames } }] } }) as TelemetryErrorEvent;
  assert.equal(event.breadcrumbs?.length, 30);
  assert.equal(event.breadcrumbs?.at(-1)?.message, 'line 79');
  assert.equal(event.exception.values[0]?.stacktrace?.frames.at(-1)?.lineno, 299);
  assert.match(event.event_id, /^[0-9a-f]{32}$/);
});

test('what is not an error or a transaction, or cannot be read, is not sent', () => {
  const rebuild = createRebuilder({ facts: CHECKED_AT_EGRESS });
  const hostile = { get exception(): unknown { throw new Error('no'); } };
  for (const raw of [undefined, null, 'text', 7, [], {}, { message: 'text' }, { type: 'replay_event' }, { type: 'feedback', exception: { values: [{}] } }, { exception: { values: 'x' } }, { type: 'transaction' }, hostile]) assert.equal(rebuild(raw), null);
});

test('an envelope leaves with its one event and nothing that came beside it', async () => {
  const rebuild = createRebuilder({ facts: await sourceFacts(), roots: [ROOT] });
  const now = (): Date => new Date('2026-12-23T10:00:00Z');
  const header = { event_id: 'x', sent_at: 'x', dsn: 'https://k@h/1', trace: { public_key: 'k', transaction: '/chats/quillberg' }, sdk: { name: 's' } };
  const attachment = [{ type: 'attachment', filename: 'quillberg.jsonl' }, 'zoraida'];
  const envelope = rebuildEnvelope([header, [attachment, [{ type: 'event', length: 3, extra: 'zoraida' }, rawError()], [{ type: 'log' }, { items: [] }]]], rebuild, now);
  assert.deepEqual(envelope, [{ event_id: '0123456789abcdef0123456789abcdef', sent_at: '2026-12-23T10:00:00.000Z' }, [[{ type: 'event' }, rebuild(rawError())]]]);
  assert.equal(rebuildEnvelope([header, [[{ type: 'transaction' }, rawTransaction()]]], rebuild)?.[1][0][0].type, 'transaction');
  for (const type of ['attachment', 'session', 'sessions', 'log', 'trace_metric', 'span', 'client_report', 'replay_event', 'profile', 'check_in', undefined]) assert.equal(rebuildEnvelope([header, [[{ type }, rawError()]]], rebuild), null, String(type));
  assert.equal(rebuildEnvelope([header, [[{ type: 'event' }, rawTransaction()]]], rebuild), null, 'a payload of another kind than its header says');
  for (const items of [undefined, null, 'x', [null], [[]], [[null, null]]]) assert.equal(rebuildEnvelope([null, items], rebuild), null);
});
