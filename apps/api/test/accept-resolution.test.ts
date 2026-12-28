import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig } from '@claudio/core';
import { buildApp } from '../src/app.ts';

// Accepting the integrator's resolution of a task is a person's call: the route's answers and who may call it
process.env.FAKE_CLAUDE_LOGGED_IN = '1';
const FAKE_CLAUDE = fileURLToPath(new URL('../../../packages/core/test/fixtures/fake-claude.mjs', import.meta.url));

let app: FastifyInstance;
let core: Core;
let projectPath: string;

before(async () => {
  const root = mkdtempSync(join(tmpdir(), 'claudio-api-accept-resolution-'));
  const workspace = join(root, 'workspace');
  projectPath = join(workspace, 'proj');
  mkdirSync(projectPath, { recursive: true });
  core = new Core(
    loadConfig({
      CLAUDE_BIN: FAKE_CLAUDE,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: workspace,
      CLAUDIO_DATA_DIR: join(root, 'data'),
    }),
  );
  app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
});

after(async () => {
  for (const o of core.orchestrator.list()) core.orchestrator.stop(o.id);
  core.runtime.stopAll();
  await app.close();
  await core.shutdown();
});

const post = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, remoteAddress: '127.0.0.1', headers: { host: '127.0.0.1:34331', 'content-type': 'application/json', ...headers }, payload: '{}' });

test('the accept-resolution route is documented with a summary and its tag', async () => {
  const spec = (await app.inject('/openapi.json')).json<{ paths: Record<string, Record<string, { summary?: string; tags?: string[] }>> }>();
  const op = spec.paths['/api/orchestrations/{id}/tasks/{taskId}/accept-resolution']?.post;
  assert.ok(op?.summary && op.tags?.includes('Orchestration'));
});

test('accepting a resolution answers 404 for an unknown graph or task, and 409 when there is nothing to accept or the integration runs', async () => {
  assert.equal((await post('/api/orchestrations/nope/tasks/a/accept-resolution')).statusCode, 404);
  const started = await app.inject({
    method: 'POST',
    url: '/api/orchestrations',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ name: 'plain', cwd: projectPath, synthesize: false, tasks: [{ id: 'a', name: 'a', prompt: 'hello' }] }),
  });
  assert.equal(started.statusCode, 201, started.body);
  const { id } = started.json<{ id: string }>();
  assert.equal((await post(`/api/orchestrations/${id}/tasks/nope/accept-resolution`)).statusCode, 404);

  const nothing = await post(`/api/orchestrations/${id}/tasks/a/accept-resolution`);
  assert.equal(nothing.statusCode, 409, nothing.body);
  assert.equal(nothing.json<{ code: string }>().code, 'resolution-not-acceptable');

  const live = core.orchestrator.get(id);
  assert.ok(live);
  live.integration = { branch: 'claudio/plain', worktree: null, status: 'merging', merged: [], conflicts: [], commit: null, error: null, integratorRunId: null, droppedByResolution: [{ taskId: 'a', merge: 'a'.repeat(40) }] };
  const running = await post(`/api/orchestrations/${id}/tasks/a/accept-resolution`);
  assert.equal(running.statusCode, 409, running.body);
  assert.equal(running.json<{ code: string }>().code, 'integration-running');
  assert.equal(live.integration.acceptedResolutions, undefined, 'nothing recorded on a refusal');
});

test("a chat's token cannot accept a resolution, even under mode none; a person can", async () => {
  const chat = core.security.chatTokens.mint('chat-42');
  const refused = await post('/api/orchestrations/nope/tasks/a/accept-resolution', { authorization: `Bearer ${chat}` });
  assert.equal(refused.statusCode, 403, refused.body);
  // The person, unlabelled under mode none, reaches the handler (404 for the unknown graph)
  assert.equal((await post('/api/orchestrations/nope/tasks/a/accept-resolution')).statusCode, 404);
});
