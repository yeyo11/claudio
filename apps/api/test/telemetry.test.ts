import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Core, loadConfig } from '@claudio/core';
import type { TelemetryLedgerEntry, TelemetryState } from '@claudio/shared';
import { buildApp } from '../src/app.ts';

const roots = new Set<string>();
const cores = new Set<Core>();
after(async () => {
  await Promise.all([...cores].map((core) => core.shutdown()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// The service reads the process's own environment, and CI (where these run) would force `off`
for (const name of ['CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'CLAUDIO_TELEMETRY']) delete process.env[name];
process.env.CLAUDIO_TELEMETRY_DSN = 'http://key@127.0.0.1:9/1';

async function wrapper(): Promise<{ app: FastifyInstance; core: Core }> {
  const root = mkdtempSync(join(tmpdir(), 'claudio-telemetry-'));
  roots.add(root);
  const core = new Core(
    loadConfig({ CLAUDE_BIN: '/nonexistent/claude', CLAUDE_CONFIG_DIR: join(root, 'claude'), CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'), CLAUDIO_DATA_DIR: join(root, 'data') }),
  );
  cores.add(core);
  return { app: await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') }), core };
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
  assert.equal((await app.inject({ method: 'POST', url: '/api/telemetry/envelope', payload: '{}\n', headers: { 'content-type': 'application/x-sentry-envelope' } })).statusCode, 200);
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
