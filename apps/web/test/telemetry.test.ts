import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { BrowserTelemetry, BrowserTelemetryConfig, PageTiming } from '@claudio/telemetry/browser';
import { USAGE_COUNTERS, type TelemetryState } from '@claudio/shared';
import { createPageTelemetry, type RouterLike, type TelemetryDeps } from '../src/lib/telemetry';
import { SCREEN_ROUTES, screenRoute, startedFeature } from '../src/lib/telemetry-routes';

const STATE: TelemetryState = {
  level: 'errors',
  source: 'default',
  noticeSeen: false,
  installId: null,
  dsn: 'https://abc@o1.ingest.example.invalid/1',
  release: 'claudio@0.24.0',
  environment: 'production',
  tracesSampleRate: 1,
};

function page(overrides: Partial<TelemetryDeps> = {}) {
  const calls: { url: string; body: string }[] = [];
  const captured: unknown[] = [];
  const timings: PageTiming[] = [];
  const navigations: string[] = [];
  const configs: BrowserTelemetryConfig[] = [];
  const painted: (() => void)[] = [];
  let listener: (state: { location: { pathname: string } }) => void = () => undefined;
  let clock = 1000;
  let loads = 0;
  const sdk: BrowserTelemetry = { captureException: (e) => void captured.push(e), navigated: (r) => void navigations.push(r), timing: (t) => void timings.push(t) };
  const deps: TelemetryDeps = {
    load: async () => {
      loads += 1;
      return { startBrowserTelemetry: (config) => (configs.push(config), sdk) };
    },
    fetch: async (url, init) => {
      calls.push({ url: String(url), body: String(init?.body) });
      return new Response('{}');
    },
    now: () => (clock += 1),
    pageStart: () => 1000,
    painted: (done) => void painted.push(done),
    random: () => 0,
    hidden: () => false,
    origin: () => 'http://localhost',
    userAgent: () => 'test',
    ...overrides,
  };
  const telemetry = createPageTelemetry(deps);
  const router = (pathname: string): RouterLike => ({
    state: { location: { pathname } },
    subscribe: (next) => {
      listener = next;
      return () => undefined;
    },
  });
  return { telemetry, router, go: (pathname: string) => listener({ location: { pathname } }), paint: () => painted.splice(0).forEach((done) => done()), calls, captured, timings, navigations, configs, loads: () => loads };
}
const counted = (p: ReturnType<typeof page>): string[] => p.calls.filter((c) => c.url === '/api/telemetry/usage').map((c) => (JSON.parse(c.body) as { name: string }).name);

test("every route of the app has a screen, under the very pattern App.tsx writes", () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const declared = [...app.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1] as string).filter((path) => path !== '*' && path !== '/connectors');
  assert.deepEqual([...declared].sort(), SCREEN_ROUTES.map((r) => r.path).sort());
  for (const { screen } of SCREEN_ROUTES) assert.ok((USAGE_COUNTERS as readonly string[]).includes(screen), screen);
});

test('a visited path is named by its pattern, and an unknown one not at all', () => {
  assert.equal(screenRoute('/chats/quillberg-repo')?.path, '/chats/:id');
  assert.equal(screenRoute('/chats/new')?.path, '/chats/new');
  assert.equal(screenRoute('/settings/general/telemetry')?.screen, 'screen.settings');
  assert.equal(screenRoute('/nowhere/at/all'), undefined);
});

test('only the calls that start something are features', () => {
  assert.equal(startedFeature('POST', '/chats'), 'feature.chat-start');
  assert.equal(startedFeature('POST', '/chats/abc/fork'), 'feature.chat-fork');
  assert.equal(startedFeature('POST', '/orchestrations/templates/t/launch'), 'feature.orchestration-start');
  assert.equal(startedFeature('POST', '/projects/p/work-items'), 'feature.work-item-create');
  assert.equal(startedFeature('GET', '/chats'), undefined);
  assert.equal(startedFeature('POST', '/chats/abc/messages'), undefined);
  assert.equal(startedFeature('POST', '/projects/new-from-starter', { path: '/x' }), undefined);
  assert.equal(startedFeature('POST', '/projects/new-from-starter', { planHash: 'h' }), 'feature.project-create');
});

test('with reports off the SDK is never loaded and what was held is dropped', async () => {
  const p = page();
  p.telemetry.report(new Error('at sign-in'));
  await p.telemetry.configure({ ...STATE, level: 'off', dsn: null });
  p.telemetry.report(new Error('later'));
  await p.telemetry.configure(STATE);
  assert.equal(p.loads(), 1);
  assert.deepEqual(p.captured, []);
});

test('errors from before the consent was known are sent once it is, and posts go to this server', async () => {
  const p = page();
  const early = new Error('at sign-in');
  p.telemetry.report(early);
  assert.equal(p.loads(), 0);
  await p.telemetry.configure(STATE);
  assert.deepEqual(p.captured, [early]);
  const config = p.configs[0] as BrowserTelemetryConfig;
  assert.equal(config.enabled(), true);
  await config.post('envelope');
  assert.deepEqual(p.calls.map((c) => c.url), ['/api/telemetry/envelope']);
  await p.telemetry.configure({ ...STATE, level: 'off', dsn: null });
  assert.equal(config.enabled(), false);
});

test('usage is counted only when the person opted in', async () => {
  for (const level of ['errors', 'off'] as const) {
    const p = page();
    p.telemetry.watch(p.router('/'));
    await p.telemetry.configure({ ...STATE, level });
    p.go('/chats');
    p.telemetry.called('POST', '/chats');
    p.telemetry.count('feature.harness-apply');
    assert.deepEqual(counted(p), [], level);
  }
  const p = page();
  p.telemetry.watch(p.router('/'));
  await p.telemetry.configure({ ...STATE, level: 'all' });
  p.go('/chats');
  p.go('/chats');
  p.go('/settings/general');
  p.go('/settings/appearance');
  p.go('/d/0123456789abcdef0123456789abcdef/chats/abc');
  p.telemetry.called('POST', '/chats');
  assert.deepEqual(counted(p), ['screen.home', 'screen.chats', 'screen.settings', 'screen.chat', 'feature.chat-start']);
});

test('page loads and navigations are timed under route patterns, when sampled', async () => {
  const p = page();
  p.telemetry.watch(p.router('/chats/quillberg'));
  p.telemetry.ready();
  await p.telemetry.configure(STATE);
  p.go('/tasks/CL-1');
  p.paint();
  assert.deepEqual(p.timings.map((t) => [t.op, t.route]), [['ui.load', '/chats/:id'], ['ui.navigation', '/tasks/:key']]);
  assert.deepEqual(p.navigations, ['/tasks/:key']);

  const unsampled = page({ random: () => 0.5 });
  unsampled.telemetry.watch(unsampled.router('/'));
  unsampled.telemetry.ready();
  await unsampled.telemetry.configure({ ...STATE, tracesSampleRate: 0.02 });
  unsampled.go('/tasks');
  unsampled.paint();
  assert.deepEqual(unsampled.timings, []);
});
