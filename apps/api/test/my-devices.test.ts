import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_SETTINGS_FILE } from '@claudio/core';
import type { MyDevicesSettings, OwnDevicesWakePolicy, Project } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { accessOf } from '../src/openapi/routes.ts';

// The routes of the private space between the person's own devices (docs/my-devices-channel.md) with no
// daemon binary: who may call them, what comes before the daemon, and the settings and the wake policy,
// each limit off and waking on by default. The space itself, against a fake daemon, is
// packages/core/test/my-devices-space.test.ts.

let app: FastifyInstance;
let core: Core;
let root: string;
let project: Project;
const OP = 'c'.repeat(64);

const inject = (method: string, url: string, body?: unknown) =>
  app.inject({ method: method as 'GET', url, ...(body === undefined ? {} : { payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'claudio-api-my-devices-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: join(root, 'no-such-claudio-mesh') }));
  core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: dataDir,
      CLAUDIO_SECRET_KEY: randomBytes(32).toString('hex'),
    }),
  );
  app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  const dir = join(root, 'no-remote');
  mkdirSync(dir);
  project = (await inject('POST', '/api/projects/import', { path: dir, name: 'Alone', modules: ['board'] })).json<Project>();
});

after(async () => {
  await app.close();
  await core.shutdown();
  rmSync(root, { recursive: true, force: true });
});

test('a project whose repository has no remote has no private space: 404 my-devices.no-scope, which says what to do', async () => {
  for (const [method, path, body] of [
    ['GET', '', undefined],
    ['POST', '', { text: 'hello' }],
    ['PUT', '/seen', { op: OP }],
    ['POST', '/clear', undefined],
    ['GET', `/${OP}`, undefined],
  ] as const) {
    const res = await inject(method, `/api/projects/${project.id}/my-devices${path}`, body);
    assert.equal(res.statusCode, 404, `${method} ${path}: ${res.body}`);
    assert.equal(res.json<{ code?: string }>().code, 'my-devices.no-scope', path);
    assert.match(res.json<{ error: string }>().error, /Add a remote/);
  }
  assert.equal((await inject('GET', '/api/projects/nope/my-devices')).statusCode, 404);
});

test('a chat that is not here is 404 on every own_* route', async () => {
  for (const [method, path] of [
    ['GET', ''],
    ['POST', '/posts'],
    ['POST', '/messages'],
    ['POST', '/claims'],
    ['POST', '/claims/release'],
  ] as const) {
    const res = await inject(method, `/api/chats/nope/my-devices${path}`, method === 'POST' ? {} : undefined);
    assert.equal(res.statusCode, 404, `${method} ${path}: ${res.body}`);
    assert.equal(res.json<{ code?: string }>().code, 'no-such-chat');
  }
});

test('the settings default to every limit off, round-trip, and take null for off', async () => {
  const off: MyDevicesSettings = { retention: { maxAgeDays: null, maxOpsPerScope: null, maxScopes: null }, limits: { postsPerHour: null, messagesPerHour: null, topicClaims: null } };
  assert.deepEqual((await inject('GET', '/api/me/my-devices/settings')).json(), off);
  const on = await inject('PUT', '/api/me/my-devices/settings', { retention: { maxAgeDays: 30 }, limits: { postsPerHour: 120 } });
  assert.equal(on.statusCode, 200, on.body);
  assert.deepEqual(on.json<MyDevicesSettings>().retention.maxAgeDays, 30);
  assert.deepEqual(on.json<MyDevicesSettings>().limits.postsPerHour, 120);
  assert.deepEqual((await inject('GET', '/api/me/my-devices/settings')).json<MyDevicesSettings>().limits.postsPerHour, 120);
  for (const bad of [{ limits: { postsPerHour: 0 } }, { retention: { maxAgeDays: 'a month' } }, { limits: { other: 1 } }, { other: true }]) {
    assert.equal((await inject('PUT', '/api/me/my-devices/settings', bad)).statusCode, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await inject('PUT', '/api/me/my-devices/settings', { retention: { maxAgeDays: null }, limits: { postsPerHour: null } })).json(), off);
});

test('messages between my devices wake by default with no budget, and the wake policy round-trips', async () => {
  const wake: OwnDevicesWakePolicy = { mode: 'wake', dailyCap: null, minIntervalMs: null, allowBypass: false };
  assert.deepEqual((await inject('GET', '/api/me/my-devices/wake')).json(), wake);
  const set = await inject('PUT', '/api/me/my-devices/wake', { dailyCap: 50, minIntervalMs: 120_000 });
  assert.equal(set.statusCode, 200, set.body);
  assert.deepEqual(set.json(), { ...wake, dailyCap: 50, minIntervalMs: 120_000 });
  assert.equal((await inject('PUT', '/api/me/my-devices/wake', { mode: 'members' })).statusCode, 400);
  assert.deepEqual((await inject('PUT', '/api/me/my-devices/wake', { dailyCap: null, minIntervalMs: null })).json(), wake);
});

test("a chat's token is refused the person's routes of the space, reads included; the own_* routes are the chat's", async () => {
  const personRoutes = [
    ['GET', '/projects/:id/my-devices'],
    ['POST', '/projects/:id/my-devices'],
    ['PUT', '/projects/:id/my-devices/seen'],
    ['POST', '/projects/:id/my-devices/clear'],
    ['GET', '/projects/:id/my-devices/:op'],
    ['GET', '/me/my-devices/settings'],
    ['PUT', '/me/my-devices/settings'],
    ['GET', '/me/my-devices/wake'],
    ['PUT', '/me/my-devices/wake'],
  ] as const;
  for (const [method, path] of personRoutes) assert.equal(accessOf(method, path), 'person', `${method} ${path}`);
  for (const [method, path] of [
    ['GET', '/chats/:id/my-devices'],
    ['POST', '/chats/:id/my-devices/posts'],
    ['POST', '/chats/:id/my-devices/messages'],
    ['POST', '/chats/:id/my-devices/claims'],
    ['POST', '/chats/:id/my-devices/claims/release'],
  ] as const) {
    assert.equal(accessOf(method, path), 'work', `${method} ${path}`);
  }
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const { token } = created.json<{ token: string }>();
  assert.equal((await inject('PUT', '/api/security/auth', { mode: 'token' })).statusCode, 200);
  try {
    const chat = core.security.chatTokens.mint('chat-7');
    const as = (bearer: string, method: string, url: string, body?: unknown) =>
      app.inject({
        method: method as 'GET',
        url,
        headers: { host: '127.0.0.1:34331', authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
      });
    for (const [method, path] of personRoutes) {
      const url = `/api${path.replace(':id', project.id).replace(':op', OP)}`;
      const res = await as(chat, method, url, method === 'GET' ? undefined : {});
      assert.equal(res.statusCode, 403, `${method} ${url}: ${res.body}`);
      assert.equal(res.json<{ code: string }>().code, 'chat-forbidden', url);
    }
    // A chat's token acts for its own chat only
    const other = await as(chat, 'GET', '/api/chats/chat-8/my-devices');
    assert.equal(other.statusCode, 403, other.body);
    assert.equal(other.json<{ code: string }>().code, 'chat-not-own');
    assert.equal((await as(token, 'GET', '/api/me/my-devices/settings')).statusCode, 200, "the person's token reads them");
  } finally {
    await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'none' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, host: '127.0.0.1:34331' } });
  }
});

// M1 of the 2026-12-27 review, the owner's ruling: a person's no to the coordination tools (the table's
// `none`, `meshTools: false`) holds against a direct call with the chat's own token, not only against the
// tools its process is handed. Reads need `read`, writes `write` or `ask`; the person is not held to it.
test("a chat's token whose coordination access is none is refused the chat's own routes; read access reads and does not write", async () => {
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const { token } = created.json<{ token: string }>();
  assert.equal((await inject('PUT', '/api/security/auth', { mode: 'token' })).statusCode, 200);
  const original = core.runtime.coordinationAccess.bind(core.runtime);
  try {
    const as = (bearer: string, method: string, url: string, body?: unknown) =>
      app.inject({
        method: method as 'GET',
        url,
        headers: { host: '127.0.0.1:34331', authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
      });
    const writes = [
      ['POST', 'my-devices/posts', { text: 'hi' }, 'my-devices.tools-off'],
      ['POST', 'my-devices/messages', { toChat: 'chat-2', text: 'wake up' }, 'my-devices.tools-off'],
      ['POST', 'my-devices/claims', { topic: 'area:auth' }, 'my-devices.tools-off'],
      ['POST', 'my-devices/claims/release', { topic: 'area:auth' }, 'my-devices.tools-off'],
      ['POST', 'mesh/messages', { to: 'p', text: 'wake up' }, 'mesh.tools-off'],
      ['POST', 'mesh/posts', { text: 'hi' }, 'mesh.tools-off'],
      ['POST', 'mesh/claims', {}, 'mesh.tools-off'],
      ['POST', 'mesh/claims/release', {}, 'mesh.tools-off'],
    ] as const;
    const reads = [
      ['GET', 'my-devices', 'my-devices.tools-off'],
      ['GET', 'mesh/inbox', 'mesh.tools-off'],
      ['GET', 'mesh/outbox', 'mesh.tools-off'],
      ['GET', 'mesh/claims', 'mesh.tools-off'],
      ['GET', 'mesh/presence', 'mesh.tools-off'],
      ['GET', 'mesh/channel', 'mesh.tools-off'],
    ] as const;

    // A chat this device does not hold has no access at all: refused before anything else is read
    const stranger = core.security.chatTokens.mint('chat-gone');
    const refused = await as(stranger, 'POST', '/api/chats/chat-gone/my-devices/messages', { toChat: 'chat-2', text: 'wake up' });
    assert.equal(refused.statusCode, 403, refused.body);
    assert.equal(refused.json<{ code: string }>().code, 'my-devices.tools-off');

    // A worker whose task, graph or project said no (`meshTools: false`): none, reads included
    core.runtime.coordinationAccess = (id) => (id === 'chat-off' ? { mesh: 'none', own: 'none' } : original(id));
    const off = core.security.chatTokens.mint('chat-off');
    for (const [method, path, body, code] of writes) {
      const res = await as(off, method, `/api/chats/chat-off/${path}`, body);
      assert.equal(res.statusCode, 403, `${method} ${path}: ${res.body}`);
      assert.equal(res.json<{ code: string }>().code, code, path);
    }
    for (const [method, path, code] of reads) {
      const res = await as(off, method, `/api/chats/chat-off/${path}`);
      assert.equal(res.statusCode, 403, `${method} ${path}: ${res.body}`);
      assert.equal(res.json<{ code: string }>().code, code, path);
    }

    // Read access: every read gets past the check (to whatever the space answers), no write does
    core.runtime.coordinationAccess = (id) => (id === 'chat-reads' ? { mesh: 'read', own: 'read' } : original(id));
    const reader = core.security.chatTokens.mint('chat-reads');
    for (const [method, path] of reads) {
      const res = await as(reader, method, `/api/chats/chat-reads/${path}`);
      assert.notEqual(res.json<{ code?: string }>().code?.endsWith('tools-off'), true, `${method} ${path}: ${res.body}`);
    }
    for (const [method, path, body, code] of writes) {
      const res = await as(reader, method, `/api/chats/chat-reads/${path}`, body);
      assert.equal(res.statusCode, 403, `${method} ${path}: ${res.body}`);
      assert.equal(res.json<{ code: string }>().code, code, path);
    }

    // The person is not held to a chat's access
    const person = await as(token, 'POST', '/api/chats/chat-off/my-devices/messages', { toChat: 'chat-2', text: 'from me' });
    assert.notEqual(person.json<{ code?: string }>().code, 'my-devices.tools-off', person.body);
  } finally {
    core.runtime.coordinationAccess = original;
    await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'none' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, host: '127.0.0.1:34331' } });
  }
});
