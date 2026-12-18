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
    ['POST', '/api/chats/nope/mesh/messages'],
    ['POST', '/api/chats/nope/mesh/posts'],
  ] as const) {
    const res = await inject(method, url, method === 'POST' ? {} : undefined);
    assert.equal(res.statusCode, 404, `${method} ${url}: ${res.body}`);
    assert.equal(res.json<{ code?: string }>().code, 'no-such-chat');
  }
  const wake = await inject('GET', `/api/projects/${project.id}/sharing/wake`);
  assert.equal(wake.statusCode, 404);
  assert.equal(wake.json<{ code?: string }>().code, 'not-shared');
  assert.equal((await inject('PUT', `/api/projects/${project.id}/sharing/wake`, { mode: 'members' })).statusCode, 404);
});

test('the wake policy takes only the fields it knows, in range, and keeps the rest', () => {
  const next = parseWakePolicy({ mode: 'listed', people: ['A'.repeat(64), 'a'.repeat(64)], dailyCap: 5 }, DEFAULT_WAKE_POLICY);
  assert.deepEqual(next, { ...DEFAULT_WAKE_POLICY, mode: 'listed', people: ['a'.repeat(64)], dailyCap: 5 });
  for (const bad of [{ mode: 'always' }, { people: ['jose'] }, { dailyCap: -1 }, { quotaGuard: 2 }, { allowBypass: 'yes' }, { minIntervalMs: 1.5 }, { other: 1 }, []]) {
    assert.throws(() => parseWakePolicy(bad, DEFAULT_WAKE_POLICY), { statusCode: 400 }, JSON.stringify(bad));
  }
});

test("every coordination route is documented under its tag; the chat's writes take only their fields, and the policy is the person's", () => {
  const docs = ROUTE_DOCS as Record<string, { tags: string[]; access?: string; workFields?: readonly string[] }>;
  const routes = Object.keys(docs).filter((r) => r.includes('/mesh/') || r.endsWith('/sharing/wake'));
  assert.equal(routes.length, 9);
  for (const route of routes) assert.deepEqual(docs[route]?.tags, ['Mesh coordination'], route);
  for (const route of routes.filter((r) => r.startsWith('POST /chats/'))) {
    assert.equal(docs[route]?.access, 'work', route);
    assert.ok(docs[route]?.workFields?.length, route);
  }
  assert.equal(docs['GET /projects/:id/sharing/wake']?.access, 'person');
  assert.equal(docs['PUT /projects/:id/sharing/wake']?.access, 'person');
});
