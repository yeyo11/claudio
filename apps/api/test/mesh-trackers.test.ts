import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_SETTINGS_FILE } from '@claudio/core';
import type { Project } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { ROUTE_DOCS } from '../src/openapi/routes.ts';

// The routes of a shared project's trackers with no daemon binary (docs/mesh-trackers.md): a project
// that is not shared is refused by the core first, a chat's token by the guard, and both routes are
// documented. Two cores syncing a tracker over the real daemon are mesh-trackers-daemon.test.ts.

let app: FastifyInstance;
let core: Core;
let root: string;
let project: Project;

const inject = (method: string, url: string, body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: method as 'GET', url, ...(body === undefined ? { headers } : { payload: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }) });

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'claudio-api-mesh-trackers-'));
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
  const repo = join(root, 'board');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  project = (await inject('POST', '/api/projects/import', { path: repo, name: 'Board', modules: ['board'] })).json<Project>();
});

after(async () => {
  await app.close();
  await core.shutdown();
  rmSync(root, { recursive: true, force: true });
});

const calls = (): Array<[string, string]> => [
  ['GET', `/api/projects/${project.id}/sharing/trackers`],
  ['POST', `/api/projects/${project.id}/sharing/trackers/owner`],
];

test('a project that is not shared has no sync owner to read or take', async () => {
  for (const [method, url] of calls()) {
    const res = await inject(method, url, undefined);
    assert.equal(res.statusCode, 404, `${method} ${url}`);
    assert.equal(res.json<{ code: string }>().code, 'not-shared', `${method} ${url}`);
  }
});

test("a chat's token is refused on both tracker sync routes, the read included", async () => {
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const { token } = created.json<{ token: string }>();
  assert.equal((await inject('PUT', '/api/security/auth', { mode: 'token' })).statusCode, 200);
  try {
    const chat = core.security.chatTokens.mint('chat-7');
    for (const [method, url] of calls()) {
      const res = await inject(method, url, undefined, { host: '127.0.0.1:34331', authorization: `Bearer ${chat}` });
      assert.equal(res.statusCode, 403, `${method} ${url}`);
      assert.equal(res.json<{ code: string }>().code, 'chat-forbidden', `${method} ${url}`);
    }
  } finally {
    await inject('PUT', '/api/security/auth', { mode: 'none' }, { authorization: `Bearer ${token}` });
  }
});

test('every tracker sync route is documented with its tag and the person access class', () => {
  const routes = Object.entries(ROUTE_DOCS).filter(([, doc]) => doc.tags[0] === 'Shared trackers');
  assert.deepEqual(routes.map(([route]) => route).sort(), calls().map(([method, url]) => `${method} ${url.replace('/api', '').replace(project.id, ':id')}`).sort());
  for (const [route, doc] of routes) assert.equal(doc.access, 'person', route);
});
