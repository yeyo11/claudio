import assert from 'node:assert/strict';
import test from 'node:test';
import { addBreadcrumb, getCurrentScope, getIsolationScope } from '@sentry/react';
import { browserContexts, browserOptions, DATA_COLLECTION, startBrowserTelemetry, type BrowserTelemetryConfig } from '../src/browser.ts';
import { createRebuilder } from '../src/event.ts';
import { NO_FACTS } from '../src/facts.ts';

const DSN = 'https://abc123@o1.ingest.example.invalid/42';
const ORIGIN = 'http://192.0.2.7:8797';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.54 Safari/537.36';
/** What the page itself must already have taken out; words are the server's to hide */
const STRUCTURE = ['/home/quillberg', 'quillberg@example.com', 'sk-ant-oat01-canaryCANARY1234567890abcd', '203.0.113.9', '192.0.2.7'];
const SENTENCE = 'please rewrite the zanzibar ledger';

let enabled = true;
const sent: string[] = [];
const config: BrowserTelemetryConfig = {
  dsn: DSN,
  release: 'claudio@0.24.0',
  environment: 'production',
  origin: ORIGIN,
  userAgent: UA,
  post: async (body) => {
    sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
    return { status: 200 };
  },
  enabled: () => enabled,
  where: () => ({ route: '/chats/:id', area: 'chats' }),
};

async function until(ready: () => boolean): Promise<void> {
  while (!ready()) await new Promise((resolve) => setImmediate(resolve));
}
const lines = (envelope: string): unknown[] => envelope.split('\n').filter(Boolean).map((line) => JSON.parse(line) as unknown);

test('nothing is collected on the SDK its own, and only what is named runs', () => {
  const options = browserOptions(config);
  assert.equal(options.dataCollection, DATA_COLLECTION);
  assert.equal(options.defaultIntegrations, false);
  assert.equal(options.sendClientReports, false);
  assert.equal(options.traceLifecycle, 'static');
  assert.equal(options.tracesSampleRate, undefined);
  assert.deepEqual(
    (options.integrations as { name: string }[]).map((i) => i.name),
    ['EventFilters', 'LinkedErrors', 'Dedupe', 'GlobalHandlers'],
  );
  assert.deepEqual(DATA_COLLECTION.httpBodies, []);
  assert.ok(Object.values(DATA_COLLECTION).every((v) => v === false || v === 0 || Array.isArray(v) || (typeof v === 'object' && Object.values(v).every((x) => x === false))));
  assert.equal(options.beforeBreadcrumb?.({ category: 'fetch', message: 'GET /x' }), null);
});

test('the real SDK posts one rebuilt event to the server, with no path, token or address in it', async () => {
  const telemetry = startBrowserTelemetry(config);
  const canaries = [...STRUCTURE, SENTENCE].join(' ');
  for (const scope of [getCurrentScope(), getIsolationScope()]) {
    scope.setUser({ email: 'quillberg@example.com', ip_address: '203.0.113.9' });
    scope.setExtra('prompt', canaries);
    scope.setTag('repo', 'quillberg-repo');
    scope.addAttachment({ filename: 'notes.txt', data: canaries });
  }
  addBreadcrumb({ category: 'console', message: canaries });
  telemetry.navigated('/tasks');
  const error = Object.assign(new TypeError(`${canaries} failed`), { code: 'ENOENT' });
  error.stack = `TypeError: x\n    at load (${ORIGIN}/assets/index-AbCd1234.js:1:200)\n    at other (file:///home/quillberg/secret.js:2:3)`;
  telemetry.captureException(error);
  await until(() => sent.length === 1);

  const body = sent[0] ?? '';
  for (const canary of [...STRUCTURE, 'quillberg-repo', 'notes.txt']) assert.ok(!body.includes(canary), canary);
  const [header, item, event] = lines(body) as [Record<string, unknown>, { type: string }, Record<string, any>];
  assert.equal(header.dsn, DSN);
  assert.equal(item.type, 'event');
  assert.equal(lines(body).length, 3, 'one item: no attachment');
  assert.equal(event.user, undefined);
  assert.equal(event.extra, undefined);
  assert.equal(event.request, undefined);
  assert.deepEqual(event.tags, { component: 'web', route: '/chats/:id', area: 'chats', code: 'ENOENT' });
  assert.deepEqual(event.contexts, { os: { name: 'Linux' }, runtime: { name: 'Chrome', version: '141' } });
  assert.deepEqual(event.breadcrumbs.map((b: { message: string }) => b.message), ['/tasks']);
  assert.equal(event.exception.values[0].type, 'TypeError');
  assert.equal(event.exception.values[0].code, 'ENOENT');
  assert.ok(event.exception.values[0].stacktrace.frames.some((f: { filename: string }) => f.filename === 'app:///assets/index-AbCd1234.js'));

  // The server's second pass, with the templates it holds, is what takes the words out
  const atEgress = createRebuilder({ facts: { ...NO_FACTS, routes: ['/chats/:id', '/tasks'], errorTypes: ['TypeError'] }, identity: { component: 'web' } })(event);
  const out = JSON.stringify(atEgress);
  assert.ok(atEgress);
  for (const word of ['zanzibar', 'ledger', 'quillberg']) assert.ok(!out.includes(word), word);
});

test('a timing is a transaction named after its route', async () => {
  sent.length = 0;
  const telemetry = startBrowserTelemetry(config);
  telemetry.timing({ route: '/tasks', op: 'ui.navigation', start: 1_800_000_000, end: 1_800_000_001 });
  await until(() => sent.length === 1);
  const [, item, event] = lines(sent[0] ?? '') as [unknown, { type: string }, Record<string, any>];
  assert.equal(item.type, 'transaction');
  assert.equal(event.transaction, '/tasks');
  assert.equal(event.contexts.trace.op, 'ui.navigation');
  assert.equal(event.user, undefined);
});

test('turned off, nothing more is posted', async () => {
  sent.length = 0;
  const telemetry = startBrowserTelemetry(config);
  enabled = false;
  telemetry.captureException(new Error('after the switch'));
  enabled = true;
  telemetry.captureException(new Error('after it again'));
  await until(() => sent.length === 1);
  assert.ok(sent[0]?.includes('after it again'));
  assert.equal(sent.length, 1);
});

test('a user agent gives only names from the closed lists and major versions', () => {
  assert.deepEqual(browserContexts('Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 Version/19.1 Mobile/15E148 Safari/604.1'), { os: { name: 'iOS' }, runtime: { name: 'Safari', version: '19' } });
  assert.deepEqual(browserContexts('somebody-of-its-own'), {});
});

// CLAUDIO-2: Chrome's translator wraps React's text nodes in <font>, and the next commit's removeChild
// throws from react-dom alone. In the page every frame is the one bundle, so its shape and what the
// translator leaves on the page are what tell it from a bug of Claudio's; the event is still sent.
async function sentFor(error: unknown, translated: boolean): Promise<Record<string, any>> {
  sent.length = 0;
  startBrowserTelemetry({ ...config, translated: () => translated }).captureException(error);
  await until(() => sent.length === 1);
  return (lines(sent[0] ?? '') as [unknown, unknown, Record<string, any>])[2];
}
const withStack = (error: Error): Error => {
  error.stack = `${error.name}: ${error.message}\n    at bu (${ORIGIN}/assets/index-BIktR4ag.js:8:4100)\n    at xu (${ORIGIN}/assets/index-BIktR4ag.js:8:3900)`;
  return error;
};
const notFound = (method: string) =>
  withStack(new DOMException(`Failed to execute '${method}' on 'Node': The node to be removed is not a child of this node.`, 'NotFoundError') as unknown as Error);

test('a removeChild NotFoundError on a translated page is tagged as the translator, and still sent', async () => {
  const event = await sentFor(notFound('removeChild'), true);
  assert.equal(event.tags.dom_conflict, 'translator');
  assert.equal(event.exception.values.at(-1).type, 'NotFoundError');
});

test('an insertBefore NotFoundError with no translator seen is tagged as a foreign change of unknown origin', async () => {
  const event = await sentFor(notFound('insertBefore'), false);
  assert.equal(event.tags.dom_conflict, 'unknown');
});

test('any other error carries no such tag, translated page or not', async () => {
  assert.equal((await sentFor(withStack(new TypeError("Cannot read properties of undefined (reading 'removeChild')")), true)).tags.dom_conflict, undefined);
  assert.equal((await sentFor(withStack(new DOMException('The object can not be found here.', 'NotFoundError') as unknown as Error), true)).tags.dom_conflict, undefined);
});

test("the server's rebuild keeps the tag's closed values and drops any other", () => {
  const rebuild = createRebuilder({ facts: NO_FACTS, identity: { component: 'web' } });
  const tagged = (value: unknown) => rebuild({ exception: { values: [{ type: 'Error', value: 'x' }] }, tags: { dom_conflict: value } })?.tags;
  assert.equal(tagged('translator')?.dom_conflict, 'translator');
  assert.equal(tagged('unknown')?.dom_conflict, 'unknown');
  assert.equal(tagged('quillberg')?.dom_conflict, undefined);
});

test("without a check of its own, a page is translated when Chrome's translator marked <html> or put a <font> in it", async () => {
  const page = (className: string, font: boolean) => ({ documentElement: { className }, querySelector: (selector: string) => (selector === 'font' && font ? {} : null) });
  const global = globalThis as { document?: unknown };
  const conflict = async (): Promise<unknown> => {
    sent.length = 0;
    startBrowserTelemetry(config).captureException(notFound('removeChild'));
    await until(() => sent.length === 1);
    return (lines(sent[0] ?? '') as [unknown, unknown, Record<string, any>])[2].tags.dom_conflict;
  };
  try {
    global.document = page('translated-ltr', false);
    assert.equal(await conflict(), 'translator');
    global.document = page('', true);
    assert.equal(await conflict(), 'translator');
    global.document = page('dark', false);
    assert.equal(await conflict(), 'unknown');
  } finally {
    delete global.document;
  }
  assert.equal(await conflict(), 'unknown');
});
