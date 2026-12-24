import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_REPORTS_A_MINUTE } from '@claudio/telemetry/node';
import { createMcpTelemetry, type McpTelemetryOptions } from '../src/telemetry.ts';

/*
 * What the MCP server reports goes through the API's tunnel and nowhere else. The API is faked here:
 * no test sends anything to Sentry, and the DSN is one that does not resolve.
 */

const BASE = 'http://127.0.0.1:8797/api';
const TOKEN = 'tok-canary-secret';
const DSN = 'https://fakekey@sentry.invalid/1';

const STATE = {
  level: 'errors',
  source: 'default',
  noticeSeen: true,
  installId: null,
  dsn: DSN,
  release: 'claudio@0.24.0',
  environment: 'development',
  tracesSampleRate: 0.02,
};

// Planted where a real report would carry them: the message, the stack and the environment
const CANARIES = ['/home/canaryuser', 'canaryuser', 'canary@example.test', 'sk-ant-canary0123456789', 'canary-repo', 'canary-host.internal', '10.77.1.9', 'billing module', 'Quarterly canary plan', '/home/yeyo', TOKEN];

function leakyError(): Error {
  return new Error(
    'cannot open /home/canaryuser/work/canary-repo/secrets.env for canary@example.test with sk-ant-canary0123456789 on canary-host.internal 10.77.1.9; the prompt was "Refactor the billing module for chat Quarterly canary plan"',
  );
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** The API as this process sees it: the consent it answers with, and what the tunnel is given */
function fakeApi(state: unknown, tunnelStatus = 200) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: typeof init?.body === 'string' ? init.body : '' });
    if (url === `${BASE}/telemetry`) return Response.json(state);
    return new Response('{}', { status: tunnelStatus });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch, posts: () => calls.filter((call) => call.method === 'POST') };
}

function telemetry(api: ReturnType<typeof fakeApi>, extra: Partial<McpTelemetryOptions> = {}, stderr: string[] = []) {
  return createMcpTelemetry({ baseUrl: BASE, token: TOKEN, env: {}, fetch: api.fetch, stderr: (line) => stderr.push(line), ...extra });
}

test('an error goes to the API tunnel with the token, rebuilt as the MCP component and nothing else', async () => {
  const api = fakeApi(STATE);
  const reports = telemetry(api);
  reports.report(leakyError());
  await reports.drain(5_000);

  const [consent, ...posts] = api.calls;
  assert.equal(consent?.url, `${BASE}/telemetry`, 'consent is read before anything is sent');
  assert.equal(consent?.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(posts.length, 1);
  const [post] = posts;
  assert.equal(post?.url, `${BASE}/telemetry/envelope`);
  assert.equal(post?.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(post?.headers['content-type'], 'application/x-sentry-envelope');

  const [header, itemHeader, payload] = (post?.body ?? '').split('\n');
  assert.equal((JSON.parse(header ?? '') as { dsn?: string }).dsn, DSN, 'the tunnel checks this against the installation');
  assert.deepEqual(JSON.parse(itemHeader ?? ''), { type: 'event' });
  const event = JSON.parse(payload ?? '') as { release?: string; environment?: string; tags?: Record<string, unknown>; user?: unknown };
  assert.equal(event.release, STATE.release);
  assert.equal(event.environment, STATE.environment);
  assert.equal(event.tags?.component, 'mcp');
  assert.equal(event.tags?.area, 'mcp');
  assert.equal(event.user, undefined, 'the MCP server holds no installation id; the API stamps it');
  for (const canary of CANARIES) assert.equal(post?.body.includes(canary), false, `${canary} must not leave`);
});

test('with the level off, the API says so and nothing is posted', async () => {
  const api = fakeApi({ ...STATE, level: 'off', dsn: null });
  const reports = telemetry(api);
  reports.report(leakyError());
  await reports.drain(5_000);
  assert.equal(api.posts().length, 0);
});

test('without a destination (a build with no DSN), nothing is posted', async () => {
  const api = fakeApi({ ...STATE, dsn: null });
  const reports = telemetry(api);
  reports.report(leakyError());
  await reports.drain(5_000);
  assert.equal(api.posts().length, 0);
});

test('this process refuses what the environment refuses, even when the API would take it', async () => {
  for (const env of [{ DO_NOT_TRACK: '1' }, { CI: 'true' }, { CLAUDIO_TELEMETRY: 'off' }]) {
    const api = fakeApi(STATE);
    const reports = telemetry(api, { env });
    reports.report(leakyError());
    await reports.drain(5_000);
    assert.equal(api.posts().length, 0, JSON.stringify(env));
  }
});

test('debug prints the rebuilt report on stderr and sends nothing', async () => {
  const api = fakeApi(STATE);
  const stderr: string[] = [];
  const reports = telemetry(api, { env: { CLAUDIO_TELEMETRY_DEBUG: '1' } }, stderr);
  reports.report(leakyError());
  await reports.drain(5_000);
  assert.equal(api.posts().length, 0);
  assert.equal(stderr.length, 1);
  assert.match(stderr[0] ?? '', /telemetry \(debug, not sent\)/);
  for (const canary of CANARIES) assert.equal(stderr[0]?.includes(canary), false, `${canary} must not be printed`);
});

test('a tunnel that refuses or is unreachable does not throw into the server, and drain still returns', async () => {
  const refused = fakeApi(STATE, 500);
  const first = telemetry(refused);
  first.report(leakyError());
  await first.drain(5_000);
  assert.equal(refused.posts().length, 1);

  const unreachable = { calls: [] as Call[], posts: () => [] as Call[], fetch: (async () => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof globalThis.fetch };
  const second = telemetry(unreachable);
  second.report(leakyError());
  await second.drain(5_000);
});

test('reports beyond the per-minute bound are not read or sent', async () => {
  const api = fakeApi(STATE);
  const reports = telemetry(api);
  for (let i = 0; i < MAX_REPORTS_A_MINUTE + 2; i += 1) reports.report(leakyError());
  await reports.drain(5_000);
  assert.equal(api.posts().length, MAX_REPORTS_A_MINUTE);
});
