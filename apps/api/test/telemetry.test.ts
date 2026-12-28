import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Core, loadConfig, TelemetryReports } from '@claudio/core';
import type { TelemetryLedgerEntry, TelemetryState } from '@claudio/shared';
import { fakeIngest } from '../../../packages/core/test/fake-ingest.ts';
import { collectSourceFacts } from '../../../packages/telemetry/scripts/source-facts.mjs';
import { CANARIES, leaked } from '../../../packages/telemetry/test/canaries.ts';
import { buildApp, type AppOptions } from '../src/app.ts';
import { startServer } from '../src/server.ts';
import { areaOf, ENVELOPES_A_MINUTE, EnvelopeLimit } from '../src/telemetry.ts';

const roots = new Set<string>();
const cores = new Set<Core>();
after(async () => {
  await Promise.all([...cores].map((core) => core.shutdown()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  await ingest.close();
});

// The service reads the process's own environment, and CI (where these run) would force `off`
for (const name of ['CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'CLAUDIO_TELEMETRY']) delete process.env[name];
const ingest = await fakeIngest();
process.env.CLAUDIO_TELEMETRY_DSN = ingest.dsn;

async function wrapper(log: Pick<AppOptions, 'logLevel' | 'logStream'> = { logLevel: 'silent' }): Promise<{ app: FastifyInstance; core: Core }> {
  const root = mkdtempSync(join(tmpdir(), 'claudio-telemetry-'));
  roots.add(root);
  const core = new Core(
    loadConfig({ CLAUDE_BIN: '/nonexistent/claude', CLAUDE_CONFIG_DIR: join(root, 'claude'), CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'), CLAUDIO_DATA_DIR: join(root, 'data') }),
  );
  cores.add(core);
  return { app: await buildApp(core, { ...log, webDist: join(root, 'no-ui') }), core };
}

/** An envelope as a page posts it, with one error in it */
const envelope = (value = 'database is locked', dsn = ingest.dsn): string =>
  `${JSON.stringify({ dsn, sent_at: value })}\n{"type":"attachment","filename":${JSON.stringify(value)}}\n${JSON.stringify(value)}\n{"type":"event"}\n${JSON.stringify({ message: value, tags: { component: 'web', url: value }, request: { url: value }, exception: { values: [{ type: 'TypeError', value }] } })}\n`;

interface Reported {
  level?: string;
  transaction?: string;
  tags: Record<string, unknown>;
  exception?: { values: { type: string; code?: string; value?: string }[] };
  breadcrumbs?: { message: string }[];
}

const facts = await collectSourceFacts();

/** A wrapper whose reports know Claudio's wording, as a bundle's do, and every timing is sent */
async function reporting(): Promise<{ app: FastifyInstance; core: Core; sent: () => Promise<Reported[]> }> {
  // At its usual level, since a line the logger drops is not kept for a report either
  const { app, core } = await wrapper({ logLevel: 'warn', logStream: { write: () => undefined } });
  const telemetryReports = new TelemetryReports({ telemetry: core.telemetry, dataDir: core.config.dataDir, identity: { component: 'server', distribution: 'source' }, facts, sampleRate: 1 });
  Object.assign(core, { telemetryReports });
  const from = ingest.received.length;
  return {
    app,
    core,
    sent: async () => {
      await telemetryReports.settled();
      await telemetryReports.flush();
      return ingest.received.slice(from).map((one) => one.payload as unknown as Reported);
    },
  };
}

const send = (method: 'POST' | 'PUT', url: string, body: unknown): InjectOptions => ({ method, url, payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

test('the level is read and changed, the id renewed and the ledger listed', async () => {
  const { app, core } = await wrapper();
  const before = (await app.inject('/api/telemetry')).json<TelemetryState>();
  assert.deepEqual([before.level, before.noticeSeen, before.installId], ['errors', false, null]);

  const changed = await app.inject(send('PUT', '/api/telemetry', { level: 'all', noticeSeen: true }));
  assert.equal(changed.statusCode, 200);
  assert.deepEqual([changed.json<TelemetryState>().level, changed.json<TelemetryState>().noticeSeen], ['all', true]);
  assert.ok((await app.inject({ method: 'POST', url: '/api/telemetry/install-id' })).json<TelemetryState>().installId);

  core.telemetry.store.enqueue('error', '{"level":"error"}');
  const ledger = (await app.inject('/api/telemetry/sent')).json<TelemetryLedgerEntry[]>();
  assert.deepEqual(ledger.map((e) => [e.kind, e.state, e.event]), [['error', 'queued', { level: 'error' }]]);

  // The app settings are the same choice by another door
  await app.inject(send('PUT', '/api/settings/app', { telemetry: 'off' }));
  assert.deepEqual((await app.inject('/api/telemetry/sent')).json<TelemetryLedgerEntry[]>().map((e) => e.state), ['dropped']);
  await app.close();
});

test('the intake routes write no audit line, a refused one and a change of consent do', async () => {
  const { app, core } = await wrapper();
  await app.inject(send('PUT', '/api/telemetry', { level: 'all' }));
  assert.equal((await app.inject(send('POST', '/api/telemetry/usage', { name: 'screen.home' }))).json<{ counted: boolean }>().counted, true);
  assert.equal((await app.inject({ method: 'POST', url: '/api/telemetry/envelope', payload: envelope(), headers: { 'content-type': 'application/x-sentry-envelope' } })).statusCode, 200);
  assert.equal((await app.inject(send('POST', '/api/telemetry/usage', { name: '/home/canary' }))).statusCode, 400);
  const audited = core.db.connection.prepare('SELECT route, status FROM audit').all() as { route: string; status: number }[];
  assert.deepEqual(audited.map((row) => `${row.route} ${String(row.status)}`).sort(), ['POST /telemetry/usage 400', 'PUT /telemetry 200']);
  assert.equal((await app.inject({ method: 'POST', url: '/api/telemetry/envelope', payload: 'x'.repeat(200 * 1024 + 1), headers: { 'content-type': 'text/plain' } })).statusCode, 413);
  await app.close();
});

test("a chat's token reads the state and reports, but changes nothing", async () => {
  const { app, core } = await wrapper();
  const made = await app.inject(send('POST', '/api/security/token', {}));
  const owner = made.json<{ token: string }>().token;
  await app.inject(send('PUT', '/api/security/auth', { mode: 'token' }));
  const token = core.security.chatTokens.mint('chat-42');
  const fromChat = (options: InjectOptions): InjectOptions => ({ ...options, remoteAddress: '127.0.0.1', headers: { ...options.headers, host: '127.0.0.1:34331', authorization: `Bearer ${token}` } });
  assert.equal((await app.inject(fromChat({ url: '/api/telemetry' }))).statusCode, 200);
  for (const options of [
    send('PUT', '/api/telemetry', { level: 'all' }),
    { method: 'POST' as const, url: '/api/telemetry/install-id' },
    send('PUT', '/api/settings/app', { telemetry: 'all' }),
    send('PUT', '/api/settings/app', { telemetryNoticeSeen: true }),
  ]) {
    assert.equal((await app.inject(fromChat(options))).statusCode, 403, `${String(options.method)} ${String(options.url)}`);
  }
  const state = await app.inject({ url: '/api/telemetry', headers: { authorization: `Bearer ${owner}` } });
  assert.equal(state.json<TelemetryState>().level, 'errors');
  await app.close();
});

test('a route that breaks is reported by its template, area and status, with the lines logged before it', async () => {
  const { app, core, sent } = await reporting();
  Object.assign(core.telemetry, { sent: () => { throw new TypeError("cannot read '/home/zoraida/quillberg'"); } });
  app.log.warn({ path: '/home/zoraida' }, 'slow request');
  const answer = await app.inject('/api/telemetry/sent?project=quillberg');
  assert.equal(answer.statusCode, 500);
  const events = await sent();
  assert.equal(events.length, 1);
  assert.deepEqual(events[0]?.tags, { component: 'server', distribution: 'source', route: 'GET /api/telemetry/sent', area: 'server', status: 500 });
  assert.equal(events[0]?.exception?.values[0]?.type, 'TypeError');
  assert.equal(events[0]?.breadcrumbs?.[0]?.message, 'slow request');
  assert.equal(/zoraida|quillberg/.test(JSON.stringify(events)), false);
  await app.close();
});

test('an answer that is no fault of ours is not reported: a refusal, a missing thing, a device that is off', async () => {
  const { app, core, sent } = await reporting();
  for (const [status, message] of [[400, 'no'], [404, 'not here'], [409, 'busy'], [502, 'the host did not answer'], [503, 'the device is off'], [504, 'too slow']] as const) {
    Object.assign(core.telemetry, { sent: () => { throw Object.assign(new Error(message), { statusCode: status }); } });
    assert.equal((await app.inject('/api/telemetry/sent')).statusCode, status);
  }
  assert.equal((await app.inject('/api/nowhere')).statusCode, 404);
  assert.deepEqual((await sent()).filter((event) => event.exception), []);
  await app.close();
});

test('a 503 that hides a broken bundle is reported with what broke it: the engine 0.24.0 could not load', async () => {
  const { app, core, sent } = await reporting();
  core.harnesses.useEngine(() => Promise.reject(Object.assign(new Error("Cannot find package '@yeyo11/harnessed' imported from /home/zoraida/server.mjs"), { code: 'ERR_MODULE_NOT_FOUND' })));
  const repository = mkdtempSync(join(tmpdir(), 'claudio-telemetry-'));
  roots.add(repository);
  execFileSync('git', ['init', '--quiet', repository]);
  const answer = await app.inject(`/api/harnesses/detect?path=${repository}`);
  assert.equal(answer.statusCode, 503, answer.body);
  const [event] = await sent();
  assert.deepEqual(event?.exception?.values.map((value) => value.code).filter(Boolean), ['ERR_MODULE_NOT_FOUND']);
  assert.deepEqual([event?.tags.area, event?.tags.status], ['harnesses', 503]);
  assert.equal(JSON.stringify(event).includes('zoraida'), false);
  await app.close();
});

test('a request\'s timing is sent by its route; health checks, telemetry and what no route answers are not timed', async () => {
  const { app, sent } = await reporting();
  for (const url of ['/api/projects?name=quillberg', '/api/chats/quillberg-zoraida', '/api/health', '/api/telemetry', '/quillberg']) await app.inject(url);
  const events = await sent();
  assert.deepEqual(events.map((event) => event.transaction).sort(), ['GET /api/chats/:id', 'GET /api/projects']);
  assert.equal(/zoraida|quillberg/.test(JSON.stringify(events)), false);
  await app.close();
});

test('the tunnel takes a page\'s envelope whatever its body says it is, and lets nothing private through', async () => {
  const { app, core, sent } = await reporting();
  for (const [index, headers] of [{ 'content-type': 'text/plain;charset=UTF-8' }, { 'content-type': 'application/x-sentry-envelope' }, { 'content-type': 'application/json' }, {}].entries()) {
    const canary = CANARIES[index]!;
    const answer = await app.inject({ method: 'POST', url: '/api/telemetry/envelope', payload: envelope(canary.text), headers });
    assert.deepEqual([answer.statusCode, answer.body], [200, '{}'], JSON.stringify(headers));
  }
  for (const canary of CANARIES.slice(4)) await app.inject({ method: 'POST', url: '/api/telemetry/envelope', payload: envelope(canary.text) });
  assert.ok((await sent()).length > 0);
  const outside = JSON.stringify([ingest.received, core.telemetry.sent()]);
  for (const canary of CANARIES) assert.deepEqual(leaked(outside, canary).filter((mark) => mark !== '192.168'), [], canary.kind);
  await app.close();
});

test('the tunnel is no way to another project, nor for more than a page needs', async () => {
  const { app, core } = await reporting();
  const post = (payload: string) => app.inject({ method: 'POST', url: '/api/telemetry/envelope', payload });
  const wrong = await post(envelope('x', 'https://key@o1.ingest.sentry.io/9'));
  assert.deepEqual([wrong.statusCode, wrong.json<{ code: string }>().code], [403, 'telemetry.wrong-dsn']);
  const bad = await post('zoraida');
  assert.deepEqual([bad.statusCode, bad.json<{ code: string }>().code, bad.body.includes('zoraida')], [400, 'telemetry.bad-envelope', false]);
  for (let n = 2; n < ENVELOPES_A_MINUTE; n += 1) assert.equal((await post(envelope())).statusCode, 200, String(n));
  const limited = await post(envelope());
  assert.deepEqual([limited.statusCode, limited.json<{ code: string }>().code], [429, 'telemetry.rate-limited']);
  assert.ok(Number(limited.headers['retry-after']) > 0);
  assert.equal(core.telemetry.sent().length, 1, 'one failure is one row');
  await app.close();
});

test('with reports off a page\'s envelope is taken and forgotten', async () => {
  const { app, core, sent } = await reporting();
  await app.inject(send('PUT', '/api/telemetry', { level: 'off' }));
  assert.equal((await app.inject({ method: 'POST', url: '/api/telemetry/envelope', payload: envelope() })).statusCode, 200);
  assert.deepEqual([await sent(), core.telemetry.sent()], [[], []]);
  await app.close();
});

test('each client has its own allowance, and it comes back after a minute', () => {
  let now = 0;
  const limit = new EnvelopeLimit(() => now);
  for (let n = 0; n < ENVELOPES_A_MINUTE; n += 1) assert.equal(limit.take('one'), 0);
  assert.equal(limit.take('one'), 60);
  assert.equal(limit.take('two'), 0);
  now = 60_000;
  assert.equal(limit.take('one'), 0);
});

test('a route belongs to the area it serves', () => {
  for (const [route, area] of [['/api/chats/:id', 'chats'], ['/api/work-items/:id', 'work-items'], ['/api/system/update', 'updates'], ['/api/system', 'server'], ['/*', 'server']] as const) assert.equal(areaOf(route), area, route);
});

test('a headless Claudio says once at start that it reports, and how to stop it; one that does not says nothing', async () => {
  const start = async (extra: Record<string, string>): Promise<string> => {
    const root = mkdtempSync(join(tmpdir(), 'claudio-telemetry-'));
    roots.add(root);
    const env: Record<string, string> = {
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: join(root, 'data'),
      CLAUDIO_PROFILE: 'headless',
      CLAUDIO_AUTH_MODE: 'token',
      CLAUDIO_AUTH_TOKEN: 'telemetry-test-token-0123456789abcdef',
      CLAUDIO_TUNNEL: 'off',
      CLAUDIO_DAILY_SPEND_CAP_USD: '5',
      CLAUDIO_DEFAULT_PERMISSION_MODE: 'dontAsk',
      ...extra,
    };
    const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    const write = process.stdout.write.bind(process.stdout);
    let out = '';
    process.stdout.write = ((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    Object.assign(process.env, env);
    try {
      await (await startServer({ port: 0, portFallback: false })).close();
    } finally {
      process.stdout.write = write;
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    return out;
  };
  const said = await start({});
  assert.equal(said.split('anonymous error reports').length, 2, said);
  assert.match(said, /CLAUDIO_TELEMETRY=off or DO_NOT_TRACK=1/);
  assert.equal(said.includes('usage counts'), false);
  assert.equal((await start({ CLAUDIO_TELEMETRY: 'off' })).includes('error reports'), false);
});

test('a start that fails on a plain Error, a mistake of ours, is reported; a refusal a person has to fix is not', async (t) => {
  const start = async (extra: Record<string, string>): Promise<{ failure: boolean; reported: Reported[]; message: string }> => {
    const root = mkdtempSync(join(tmpdir(), 'claudio-start-failure-'));
    roots.add(root);
    const env: Record<string, string> = {
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: join(root, 'data'),
      CLAUDIO_TUNNEL: 'off',
      ...extra,
    };
    const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    Object.assign(process.env, env);
    const from = ingest.received.length;
    let message = '';
    try {
      await assert.rejects(startServer({ port: 0, portFallback: false }), (err: Error) => ((message = err.message), true));
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    return { failure: existsSync(join(root, 'data', 'telemetry-start-failure.json')), reported: ingest.received.slice(from).map((one) => one.payload as unknown as Reported), message };
  };

  // A bug in the core's construction, thrown the way most of the core throws: a bare `new Error`
  const drivers = t.mock.method(Core.prototype as unknown as { sessionDrivers: () => unknown }, 'sessionDrivers', () => {
    throw new Error('the drivers were asked for before the vault');
  });
  const bug = await start({});
  drivers.mock.restore();
  assert.equal(bug.message, 'the drivers were asked for before the vault');
  assert.equal(bug.failure, true, 'the next server is told');
  assert.deepEqual(
    bug.reported.map((event) => [event.level, event.tags.area, event.exception?.values.at(-1)?.type]),
    [['fatal', 'server', 'Error']],
  );

  // What a person has to fix stays theirs: a headless Claudio refused for its configuration, a
  // variable the configuration refuses, and one the core refuses while it is built
  for (const [env, said] of [
    [{ CLAUDIO_PROFILE: 'headless', CLAUDIO_AUTH_MODE: 'token', CLAUDIO_AUTH_TOKEN: 'start-failure-test-token-0123456789', CLAUDIO_DEFAULT_PERMISSION_MODE: 'dontAsk' }, /^a headless Claudio does not start/],
    [{ CLAUDIO_LAN_PORT: 'zoraida' }, /^CLAUDIO_LAN_PORT: /],
    [{ CLAUDIO_SECRET_KEY: 'quillberg' }, /^CLAUDIO_SECRET_KEY must be 32 bytes/],
  ] as const) {
    const refusal = await start(env);
    assert.match(refusal.message, said);
    assert.deepEqual([refusal.failure, refusal.reported.length], [false, 0], JSON.stringify(env));
  }
});
