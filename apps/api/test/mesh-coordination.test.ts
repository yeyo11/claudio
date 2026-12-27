import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, DEFAULT_WAKE_POLICY, loadConfig, MESH_SETTINGS_FILE, parseWakePolicy } from '@claudio/core';
import type { Project } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { ROUTE_DOCS } from '../src/openapi/routes.ts';

// The coordination routes with no daemon binary (docs/mesh-coordination.md): the refusals that come
// before the daemon, and the wake policy's parsing. Two people over the real daemons are
// mesh-coordination-daemon.test.ts.

let app: FastifyInstance;
let core: Core;
let root: string;
let project: Project;
const OP = 'c'.repeat(64);

const inject = (method: string, url: string, body?: unknown) =>
  app.inject({ method: method as 'GET', url, ...(body === undefined ? {} : { payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'claudio-api-coord-'));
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
  const dir = join(root, 'board');
  mkdirSync(dir);
  project = (await inject('POST', '/api/projects/import', { path: dir, name: 'Board', modules: ['board'] })).json<Project>();
});

after(async () => {
  await app.close();
  await core.shutdown();
  rmSync(root, { recursive: true, force: true });
});

test('a chat that is not here is 404, and a project that is not shared has no wake policy', async () => {
  for (const [method, url] of [
    ['GET', '/api/chats/nope/mesh/claims'],
    ['POST', '/api/chats/nope/mesh/claims'],
    ['POST', '/api/chats/nope/mesh/claims/release'],
    ['GET', '/api/chats/nope/mesh/presence'],
    ['GET', '/api/chats/nope/mesh/inbox'],
    ['GET', '/api/chats/nope/mesh/outbox'],
    ['POST', '/api/chats/nope/mesh/messages'],
    ['POST', '/api/chats/nope/mesh/posts'],
    ['GET', '/api/chats/nope/mesh/channel'],
  ] as const) {
    const res = await inject(method, url, method === 'POST' ? {} : undefined);
    assert.equal(res.statusCode, 404, `${method} ${url}: ${res.body}`);
    assert.equal(res.json<{ code?: string }>().code, 'no-such-chat');
  }
  const wake = await inject('GET', `/api/projects/${project.id}/sharing/wake`);
  assert.equal(wake.statusCode, 404);
  assert.equal(wake.json<{ code?: string }>().code, 'not-shared');
  assert.equal((await inject('PUT', `/api/projects/${project.id}/sharing/wake`, { mode: 'members' })).statusCode, 404);
  // The board's live view, the channel and the messages without a chat are a shared project's only
  for (const path of ['live', 'channel', 'messages', 'channel?filter=people&limit=10', `channel/${OP}`]) {
    const res = await inject('GET', `/api/projects/${project.id}/sharing/${path}`);
    assert.equal(res.statusCode, 404, `${path}: ${res.body}`);
    assert.equal(res.json<{ code?: string }>().code, 'not-shared', path);
  }
  // Writing to a member as the person is a shared project's only too
  const write = await inject('POST', `/api/projects/${project.id}/sharing/messages`, { to: '2'.repeat(64), text: 'hello' });
  assert.equal(write.statusCode, 404, write.body);
  assert.equal(write.json<{ code?: string }>().code, 'not-shared');
  // And so is the channel's writing: a post, a reaction, the read position
  for (const [method, path, body] of [
    ['POST', 'channel', { text: 'hello' }],
    ['PUT', `channel/${OP}/reactions`, { emoji: '👍', on: true }],
    ['PUT', 'channel/seen', { op: OP }],
  ] as const) {
    const res = await inject(method, `/api/projects/${project.id}/sharing/${path}`, body);
    assert.equal(res.statusCode, 404, `${method} ${path}: ${res.body}`);
    assert.equal(res.json<{ code?: string }>().code, 'not-shared', path);
  }
});

test('the chats with messages waiting answer an empty list while the mesh does not run, never 503', async () => {
  const res = await inject('GET', '/api/mesh/inbox/waiting');
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { chats: [] });
});

test("a chat's token is refused the board's live view, the channel and the messages, reads included", async () => {
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const { token } = created.json<{ token: string }>();
  assert.equal((await inject('PUT', '/api/security/auth', { mode: 'token' })).statusCode, 200);
  try {
    const chat = core.security.chatTokens.mint('chat-7');
    for (const path of ['live', 'channel', 'messages', 'wake', `channel/${OP}`]) {
      const res = await app.inject({ method: 'GET', url: `/api/projects/${project.id}/sharing/${path}`, headers: { host: '127.0.0.1:34331', authorization: `Bearer ${chat}` } });
      assert.equal(res.statusCode, 403, path);
      assert.equal(res.json<{ code: string }>().code, 'chat-forbidden', path);
    }
    // Nor may it write to a member as the person: a reply of For you is the person's own words
    const write = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/sharing/messages`,
      payload: JSON.stringify({ to: '2'.repeat(64), text: 'from an agent' }),
      headers: { host: '127.0.0.1:34331', authorization: `Bearer ${chat}`, 'content-type': 'application/json' },
    });
    assert.equal(write.statusCode, 403, write.body);
    assert.equal(write.json<{ code: string }>().code, 'chat-forbidden');
    // Nor write in the channel as the person: its own posts go through its chat, and it never reacts
    for (const [method, path, body] of [
      ['POST', 'channel', { text: 'from an agent' }],
      ['PUT', `channel/${OP}/reactions`, { emoji: '👍', on: true }],
      ['PUT', 'channel/seen', { op: OP }],
    ] as const) {
      const res = await app.inject({
        method,
        url: `/api/projects/${project.id}/sharing/${path}`,
        payload: JSON.stringify(body),
        headers: { host: '127.0.0.1:34331', authorization: `Bearer ${chat}`, 'content-type': 'application/json' },
      });
      assert.equal(res.statusCode, 403, `${method} ${path}: ${res.body}`);
      assert.equal(res.json<{ code: string }>().code, 'chat-forbidden', path);
    }
    // A chat's token never reads For you, where the person's messages are
    const forYou = await app.inject({ method: 'GET', url: '/api/for-you', headers: { host: '127.0.0.1:34331', authorization: `Bearer ${chat}` } });
    assert.equal(forYou.statusCode, 403);
    // Which chats have messages waiting is the person's, across their chats
    const waiting = await app.inject({ method: 'GET', url: '/api/mesh/inbox/waiting', headers: { host: '127.0.0.1:34331', authorization: `Bearer ${chat}` } });
    assert.equal(waiting.statusCode, 403);
    assert.equal(waiting.json<{ code: string }>().code, 'chat-forbidden');
    // A chat reads its own outbox only
    const other = await app.inject({ method: 'GET', url: '/api/chats/chat-8/mesh/outbox', headers: { host: '127.0.0.1:34331', authorization: `Bearer ${chat}` } });
    assert.equal(other.statusCode, 403);
    assert.equal(other.json<{ code: string }>().code, 'chat-not-own');
  } finally {
    await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'none' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });
  }
});

test('the wake policy takes only the fields it knows, in range, and keeps the rest', () => {
  const next = parseWakePolicy({ mode: 'listed', people: ['A'.repeat(64), 'a'.repeat(64)], dailyCap: 5 }, DEFAULT_WAKE_POLICY);
  assert.deepEqual(next, { ...DEFAULT_WAKE_POLICY, mode: 'listed', people: ['a'.repeat(64)], dailyCap: 5 });
  // The owner's ruling 1: the budgets on other people's agents are on by default; null switches one off,
  // and a cap on the person's own chats (`postsPerHour`) is off until switched on
  assert.equal(DEFAULT_WAKE_POLICY.dailyCap, 20);
  assert.equal(DEFAULT_WAKE_POLICY.minIntervalMs, 600_000);
  const changed = parseWakePolicy({ dailyCap: 5, minIntervalMs: null, postsPerHour: 30 }, DEFAULT_WAKE_POLICY);
  assert.deepEqual(changed, { ...DEFAULT_WAKE_POLICY, dailyCap: 5, minIntervalMs: null, postsPerHour: 30 });
  assert.deepEqual(parseWakePolicy({ dailyCap: 20, minIntervalMs: 600_000, postsPerHour: null }, changed), DEFAULT_WAKE_POLICY);
  for (const bad of [{ mode: 'always' }, { people: ['jose'] }, { dailyCap: -1 }, { dailyCap: 'many' }, { quotaGuard: 2 }, { quotaGuard: null }, { allowBypass: 'yes' }, { minIntervalMs: 1.5 }, { postsPerHour: 0 }, { other: 1 }, []]) {
    assert.throws(() => parseWakePolicy(bad, DEFAULT_WAKE_POLICY), { statusCode: 400 }, JSON.stringify(bad));
  }
});

test("every coordination route is documented under its tag; the chat's writes take only their fields, and the policy is the person's", () => {
  const docs = ROUTE_DOCS as Record<string, { tags: string[]; access?: string; workFields?: readonly string[] }>;
  const routes = Object.keys(docs).filter((r) => r.includes('/mesh/') || /\/sharing\/(?:wake|live|channel|messages)(?:\/|$)/.test(r));
  assert.equal(routes.length, 20);
  for (const route of routes) assert.deepEqual(docs[route]?.tags, ['Mesh coordination'], route);
  for (const route of routes.filter((r) => r.startsWith('POST /chats/'))) {
    assert.equal(docs[route]?.access, 'work', route);
    assert.ok(docs[route]?.workFields?.length, route);
  }
  for (const route of routes.filter((r) => r.includes('/sharing/') || r === 'GET /mesh/inbox/waiting')) assert.equal(docs[route]?.access, 'person', route);
});
