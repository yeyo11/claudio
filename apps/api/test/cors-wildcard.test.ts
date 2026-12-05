import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { AuthConfig, AuthMode } from '@claudio/shared';
import { Core, loadConfig } from '@claudio/core';
import { buildApp } from '../src/app.ts';
import { allowedOrigin } from '../src/origins.ts';
import { originAllowed } from '../src/terminal-socket.ts';

/*
 * `CLAUDIO_CORS_ORIGIN='*'` under `mode: none` (docs/security-model.md): with
 * nothing to authenticate, echoing every origin would let any page the owner visits write to and
 * read from the API, so the wildcard is ignored there, for reads, writes and streams alike.
 */

const EVIL = 'https://evil.example.com';
const json = (body: unknown, headers: Record<string, string> = {}) => ({ payload: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });

const original = process.env.CLAUDIO_CORS_ORIGIN;
afterEach(() => {
  if (original === undefined) delete process.env.CLAUDIO_CORS_ORIGIN;
  else process.env.CLAUDIO_CORS_ORIGIN = original;
});

interface Wrapper {
  app: FastifyInstance;
  core: Core;
  logs: string[];
}

async function wrapper(t: { after: (fn: () => Promise<void>) => void }, cors: string | undefined): Promise<Wrapper> {
  if (cors === undefined) delete process.env.CLAUDIO_CORS_ORIGIN;
  else process.env.CLAUDIO_CORS_ORIGIN = cors;
  const root = mkdtempSync(join(tmpdir(), 'claudio-cors-wildcard-'));
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: join(root, 'data'),
    }),
  );
  const logs: string[] = [];
  const app = await buildApp(core, { logLevel: 'warn', logStream: { write: (line) => logs.push(line) }, webDist: join(root, 'no-ui') });
  t.after(async () => {
    await app.close();
    await core.shutdown();
  });
  return { app, core, logs };
}

/** Switches to `token` the way the settings page does, and answers the token */
async function toToken(app: FastifyInstance): Promise<string> {
  const { token } = (await app.inject({ method: 'POST', url: '/api/security/token', ...json({}) })).json<{ token: string }>();
  assert.equal((await app.inject({ method: 'PUT', url: '/api/security/auth', ...json({ mode: 'token' }, { authorization: `Bearer ${token}` }) })).statusCode, 200);
  return token;
}

async function streamHeaders(app: FastifyInstance, path: string, headers: Record<string, string>) {
  if (!app.server.listening) await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  return new Promise<Record<string, string | string[] | undefined>>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers }, (res) => {
      resolve(res.headers);
      req.destroy();
    });
    req.on('error', reject);
    req.end();
  });
}

test('allowedOrigin ignores the wildcard under none and echoes it under token and oidc', () => {
  const modes: AuthMode[] = ['none', 'token', 'oidc'];
  for (const mode of modes) {
    const wildcard = mode === 'none' ? null : EVIL;
    process.env.CLAUDIO_CORS_ORIGIN = '*';
    assert.equal(allowedOrigin(EVIL, mode), wildcard, `'*' under ${mode}`);
    process.env.CLAUDIO_CORS_ORIGIN = ' * ';
    assert.equal(allowedOrigin(EVIL, mode), wildcard, `' * ' under ${mode}`);
    // Nothing to echo, nothing to allow, in any mode
    process.env.CLAUDIO_CORS_ORIGIN = '*';
    assert.equal(allowedOrigin(undefined, mode), null);
    assert.equal(allowedOrigin('', mode), null);
    // An explicit list works in every mode, wildcard or not around it
    process.env.CLAUDIO_CORS_ORIGIN = 'https://panel.example.com';
    assert.equal(allowedOrigin('https://panel.example.com', mode), 'https://panel.example.com', `list under ${mode}`);
    assert.equal(allowedOrigin(EVIL, mode), null);
    process.env.CLAUDIO_CORS_ORIGIN = '   ';
    assert.equal(allowedOrigin(EVIL, mode), null);
    delete process.env.CLAUDIO_CORS_ORIGIN;
    assert.equal(allowedOrigin(EVIL, mode), null);
  }
});

test('a write from another site is refused under none even with the wildcard set', async (t) => {
  const { app } = await wrapper(t, '*');
  // A body-less POST is a simple request: the browser sends it without asking first
  const refused = await app.inject({ method: 'POST', url: '/api/chats', headers: { origin: EVIL } });
  assert.equal(refused.statusCode, 403, refused.body);
  assert.equal(refused.json<{ code: string }>().code, 'cross-site');
  const marked = await app.inject({ method: 'POST', url: '/api/chats', headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(marked.statusCode, 403);
});

test('the same write passes the cross-site gate when the origin is listed explicitly', async (t) => {
  const { app } = await wrapper(t, `https://panel.example.com,${EVIL}`);
  const res = await app.inject({ method: 'POST', url: '/api/chats', headers: { origin: EVIL } });
  assert.notEqual(res.statusCode, 403, res.body);
  const other = await app.inject({ method: 'POST', url: '/api/chats', headers: { origin: 'https://other.example.org' } });
  assert.equal(other.statusCode, 403);
});

test('the CORS plugin answers no origin under none and the caller under token, with the wildcard', async (t) => {
  const { app } = await wrapper(t, '*');
  const none = await app.inject({ url: '/api/health', headers: { origin: EVIL } });
  assert.equal(none.headers['access-control-allow-origin'], undefined);
  const preflight = await app.inject({ method: 'OPTIONS', url: '/api/chats', headers: { origin: EVIL, 'access-control-request-method': 'POST' } });
  assert.equal(preflight.headers['access-control-allow-origin'], undefined);

  const token = await toToken(app);
  const guarded = await app.inject({ url: '/api/health', headers: { origin: EVIL, authorization: `Bearer ${token}` } });
  assert.equal(guarded.headers['access-control-allow-origin'], EVIL);
});

test('the event stream and a chat stream carry no allow-origin under none, and do under token', async (t) => {
  const { app } = await wrapper(t, '*');
  const created = await app.inject({ method: 'POST', url: '/api/chats', ...json({ prompt: 'hello' }) });
  assert.equal(created.statusCode, 201, created.body);
  const paths = ['/api/events', `/api/chats/${created.json<{ id: string }>().id}/stream`];
  for (const path of paths) {
    const none = await streamHeaders(app, path, { origin: EVIL });
    assert.equal(none['access-control-allow-origin'], undefined, `${path} under none`);
    assert.match(String(none['content-type']), /text\/event-stream/);
  }
  const token = await toToken(app);
  for (const path of paths) {
    const guarded = await streamHeaders(app, path, { origin: EVIL, authorization: `Bearer ${token}` });
    assert.equal(guarded['access-control-allow-origin'], EVIL, `${path} under token`);
  }
});

test('switching the mode at runtime flips the answer without a restart', async (t) => {
  const { app } = await wrapper(t, '*');
  const read = async (headers: Record<string, string>) => (await app.inject({ url: '/api/health', headers: { origin: EVIL, ...headers } })).headers['access-control-allow-origin'];
  assert.equal(await read({}), undefined);
  const token = await toToken(app);
  const auth = { authorization: `Bearer ${token}` };
  assert.equal(await read(auth), EVIL);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/security/auth', ...json({ mode: 'none' }, auth) })).statusCode, 200);
  assert.equal(await read({}), undefined);
});

test('oidc echoes the wildcard over HTTP like token does', async (t) => {
  const { app } = await wrapper(t, '*');
  const token = await toToken(app);
  const put = await app.inject({
    method: 'PUT',
    url: '/api/security/auth',
    ...json({ mode: 'oidc', oidc: { issuer: 'https://login.example.com', audience: 'claudio', clientId: 'c' } }, { authorization: `Bearer ${token}` }),
  });
  assert.equal(put.statusCode, 200, put.body);
  const res = await app.inject({ url: '/api/health', headers: { origin: EVIL } });
  assert.equal(res.headers['access-control-allow-origin'], EVIL);
});

test('the status says the wildcard is ignored exactly while it is set and the mode is none', async (t) => {
  const { app } = await wrapper(t, '*');
  const status = async (headers: Record<string, string> = {}) => (await app.inject({ url: '/api/security/auth', headers })).json<AuthConfig>().corsWildcardIgnored;
  assert.equal(await status(), true);
  const token = await toToken(app);
  const auth = { authorization: `Bearer ${token}` };
  assert.equal(await status(auth), false);
  const back = await app.inject({ method: 'PUT', url: '/api/security/auth', ...json({ mode: 'none' }, auth) });
  assert.equal(back.json<AuthConfig>().corsWildcardIgnored, true);

  const listed = await wrapper(t, 'https://panel.example.com');
  assert.equal((await listed.app.inject({ url: '/api/security/auth' })).json<AuthConfig>().corsWildcardIgnored, false);
  const unset = await wrapper(t, undefined);
  assert.equal((await unset.app.inject({ url: '/api/security/auth' })).json<AuthConfig>().corsWildcardIgnored, false);
});

test('the server warns once at startup and once per switch to none, never per request', async (t) => {
  const { app, logs } = await wrapper(t, '*');
  const warned = () => logs.filter((line) => line.includes('CLAUDIO_CORS_ORIGIN')).length;
  assert.equal(warned(), 1);
  for (let i = 0; i < 3; i++) await app.inject({ url: '/api/health', headers: { origin: EVIL } });
  assert.equal(warned(), 1, 'requests add nothing');
  const token = await toToken(app);
  const auth = { authorization: `Bearer ${token}` };
  assert.equal(warned(), 1, 'a switch to token adds nothing');
  await app.inject({ method: 'PUT', url: '/api/security/auth', ...json({ mode: 'none' }, auth) });
  assert.equal(warned(), 2, 'the switch back to none warns again');
  await app.inject({ method: 'PUT', url: '/api/security/auth', ...json({ readOnly: false }) });
  assert.equal(warned(), 2, 'a save that leaves the mode alone adds nothing');

  const quiet = await wrapper(t, 'https://panel.example.com');
  assert.equal(quiet.logs.filter((line) => line.includes('CLAUDIO_CORS_ORIGIN')).length, 0);
});

test('a terminal socket never takes the wildcard, in any mode', () => {
  const modes: AuthMode[] = ['none', 'token', 'oidc'];
  for (const authMode of modes) {
    const req = (origin: string) => ({ headers: { origin, host: '127.0.0.1:1' }, authMode }) as unknown as Parameters<typeof originAllowed>[0];
    process.env.CLAUDIO_CORS_ORIGIN = '*';
    assert.equal(originAllowed(req(EVIL)), false, `'*' under ${authMode}`);
    process.env.CLAUDIO_CORS_ORIGIN = EVIL;
    assert.equal(originAllowed(req(EVIL)), true, `listed under ${authMode}`);
  }
});
