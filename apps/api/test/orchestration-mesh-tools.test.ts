import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Core, loadConfig } from '@claudio/core';
import { buildApp } from '../src/app.ts';

// The coordination tools of a shared project for a graph's workers (docs/mesh-coordination.md#workers-and-flow-runs):
// on by default, so a chat's token, a planner's included, may only take them away (`meshTools: false`)
// and never give them where the person said no, on the graph, on a task, in a relaunch or in a schedule.

const roots = new Set<string>();
const cores = new Set<Core>();
after(async () => {
  await Promise.all([...cores].map((core) => core.shutdown()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function wrapper(): Promise<{ app: FastifyInstance; core: Core; root: string }> {
  const root = mkdtempSync(join(tmpdir(), 'claudio-mesh-tools-'));
  roots.add(root);
  const core = new Core(loadConfig({ CLAUDE_BIN: '/nonexistent/claude', CLAUDE_CONFIG_DIR: join(root, 'claude'), CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'), CLAUDIO_DATA_DIR: join(root, 'data') }));
  cores.add(core);
  return { app: await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') }), core, root };
}

const request = (headers: Record<string, string>, method: InjectOptions['method'], url: string, body: unknown): InjectOptions => ({
  method,
  url,
  remoteAddress: '127.0.0.1',
  headers: { host: '127.0.0.1:34331', 'content-type': 'application/json', ...headers },
  payload: JSON.stringify(body),
});

const answerOf = (answer: { statusCode: number; json: () => unknown }) => {
  const body = answer.json() as { code?: string; field?: string; error?: string };
  return [answer.statusCode, body.code ?? null, body.field ?? null];
};

test("a chat's token may take the workers' mesh tools away but never give them; the person may do either, and anything but a boolean is refused", async (t) => {
  const { app, core, root } = await wrapper();
  t.after(() => app.close());
  const cwd = join(root, 'shop');
  mkdirSync(cwd, { recursive: true });
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const { token: person } = created.json() as { token: string };
  await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'token' }), headers: { 'content-type': 'application/json' } });
  const chat = core.security.chatTokens.mint('chat-42');
  const asChat = (method: InjectOptions['method'], url: string, body: unknown) => app.inject(request({ authorization: `Bearer ${chat}` }, method, url, body));
  const asPerson = (method: InjectOptions['method'], url: string, body: unknown) => app.inject(request({ authorization: `Bearer ${person}` }, method, url, body));
  // A task that depends on itself fails the launch after every check of who may send what, so nothing starts
  const looped = (extra: Record<string, unknown> = {}) => ({ id: 'a', name: 'a', prompt: 'p', dependsOn: ['a'], ...extra });
  const graph = (extra: Record<string, unknown> = {}, task: Record<string, unknown> = {}) => ({ name: 'g', cwd, tasks: [looped(task)], ...extra });

  // The launch: `false` passes on the graph and on a task, `true` is the person's on either
  assert.deepEqual(answerOf(await asChat('POST', '/api/orchestrations', graph({ meshTools: false }, { meshTools: false }))), [400, null, null]);
  assert.deepEqual(answerOf(await asChat('POST', '/api/orchestrations', graph({ meshTools: true }))), [403, 'chat-forbidden-field', 'meshTools']);
  assert.deepEqual(answerOf(await asChat('POST', '/api/orchestrations', graph({}, { meshTools: true }))), [403, 'chat-forbidden-field', 'tasks[0].meshTools']);
  assert.deepEqual(answerOf(await asPerson('POST', '/api/orchestrations', graph({ meshTools: true }, { meshTools: true }))), [400, null, null]);
  const notABoolean = await asPerson('POST', '/api/orchestrations', { name: 'g', cwd, meshTools: 'yes', tasks: [{ id: 'a', name: 'a', prompt: 'p' }] });
  assert.equal(notABoolean.statusCode, 400);
  assert.match((notABoolean.json() as { error: string }).error, /meshTools must be true or false/);

  // A relaunch's tasks: the same rule (its spec is the person's whatever it holds)
  assert.deepEqual(answerOf(await asChat('POST', '/api/orchestrations/nope/relaunch', { tasks: [looped({ meshTools: true })] })), [403, 'chat-forbidden-field', 'tasks[0].meshTools']);
  assert.equal((await asChat('POST', '/api/orchestrations/nope/relaunch', { tasks: [looped({ meshTools: false })] })).statusCode, 404);

  // A schedule's graph is started later from what the agent could send now
  const schedule = (spec: unknown) => asChat('POST', '/api/schedules', { name: 'nightly', cron: '0 3 * * *', enabled: false, target: { kind: 'orchestration', spec } });
  const nightly = (extra: Record<string, unknown> = {}, task: Record<string, unknown> = {}) => ({ name: 'nightly', cwd, tasks: [{ id: 'a', name: 'a', prompt: 'p', ...task }], ...extra });
  assert.deepEqual(answerOf(await schedule(nightly({ meshTools: true }))), [403, 'chat-forbidden-field', 'target.spec.meshTools']);
  assert.deepEqual(answerOf(await schedule(nightly({}, { meshTools: true }))), [403, 'chat-forbidden-field', 'target.spec.tasks[0].meshTools']);
  assert.equal((await schedule(nightly({ meshTools: false }, { meshTools: false }))).statusCode, 201);
});

// M3 of the review of the owner-devices and worker-mesh changes: a relaunch replaces the task list and a
// schedule's edit its target whole, so a chat's token that leaves `meshTools` out would turn a task's
// (or the graph's) no back into the default, on. It is refused; the person may still change either.
test("a chat's token cannot drop the person's `meshTools: false` by leaving it out of a relaunch's tasks or a schedule's edit", async (t) => {
  const { app, core, root } = await wrapper();
  t.after(() => app.close());
  const cwd = join(root, 'shop');
  mkdirSync(cwd, { recursive: true });
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const { token: person } = created.json() as { token: string };
  await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'token' }), headers: { 'content-type': 'application/json' } });
  const chat = core.security.chatTokens.mint('chat-43');
  const asChat = (method: InjectOptions['method'], url: string, body: unknown) => app.inject(request({ authorization: `Bearer ${chat}` }, method, url, body));
  const asPerson = (method: InjectOptions['method'], url: string, body: unknown) => app.inject(request({ authorization: `Bearer ${person}` }, method, url, body));

  // A graph the person launched with a task that said no; it ends at once, its CLI missing
  const launched = await asPerson('POST', '/api/orchestrations', {
    name: 'g',
    cwd,
    worktree: false,
    synthesize: false,
    tasks: [
      { id: 'quiet', name: 'quiet', prompt: 'p', meshTools: false },
      { id: 'talks', name: 'talks', prompt: 'p' },
    ],
  });
  assert.equal(launched.statusCode, 201, launched.body);
  const id = (launched.json() as { id: string }).id;
  await asPerson('POST', `/api/orchestrations/${id}/stop`, {});
  for (let i = 0; i < 200 && core.orchestrator.get(id)?.status === 'running'; i++) await new Promise((r) => setTimeout(r, 25));
  assert.notEqual(core.orchestrator.get(id)?.status, 'running');

  const tasks = (quiet: Record<string, unknown>) => [
    { id: 'quiet', name: 'quiet', prompt: 'p2', ...quiet },
    { id: 'talks', name: 'talks', prompt: 'p2' },
  ];
  assert.deepEqual(answerOf(await asChat('POST', `/api/orchestrations/${id}/relaunch`, { tasks: tasks({}) })), [403, 'chat-forbidden-field', 'tasks[0].meshTools']);
  assert.notEqual((await asChat('POST', `/api/orchestrations/${id}/relaunch`, { tasks: tasks({ meshTools: false }) })).statusCode, 403, 'kept, it passes');
  assert.notEqual((await asPerson('POST', `/api/orchestrations/${id}/relaunch`, { tasks: tasks({}) })).statusCode, 403, 'the person may change it');
  // M8 of the security review: renaming the task that said no, and leaving the field out, is the same drop
  const renamed = [
    { id: 'quiet-2', name: 'quiet', prompt: 'p2' },
    { id: 'talks', name: 'talks', prompt: 'p2' },
  ];
  assert.deepEqual(answerOf(await asChat('POST', `/api/orchestrations/${id}/relaunch`, { tasks: renamed })), [403, 'chat-forbidden-field', 'tasks[0].meshTools']);
  assert.notEqual((await asChat('POST', `/api/orchestrations/${id}/relaunch`, { tasks: [{ ...renamed[0], meshTools: false }, renamed[1]] })).statusCode, 403, 'a new task that says no passes');

  // A schedule the person made, with the graph's no and a task's
  const spec = (graphNo: boolean, taskNo: boolean) => ({ name: 'nightly', cwd, ...(graphNo ? { meshTools: false } : {}), tasks: [{ id: 'a', name: 'a', prompt: 'p', ...(taskNo ? { meshTools: false } : {}) }] });
  const made = await asPerson('POST', '/api/schedules', { name: 'nightly', cron: '0 3 * * *', enabled: false, target: { kind: 'orchestration', spec: spec(true, true) } });
  assert.equal(made.statusCode, 201, made.body);
  const scheduleId = (made.json() as { id: string }).id;
  const edit = (body: unknown) => asChat('PATCH', `/api/schedules/${scheduleId}`, body);
  assert.deepEqual(answerOf(await edit({ target: { kind: 'orchestration', spec: spec(false, true) } })), [403, 'chat-forbidden-field', 'target.spec.meshTools']);
  assert.deepEqual(answerOf(await edit({ target: { kind: 'orchestration', spec: spec(true, false) } })), [403, 'chat-forbidden-field', 'target.spec.tasks[0].meshTools']);
  assert.deepEqual(answerOf(await edit({ target: { kind: 'orchestration', spec: { ...spec(true, false), tasks: [{ id: 'b', name: 'a', prompt: 'p' }] } } })), [403, 'chat-forbidden-field', 'target.spec.tasks[0].meshTools'], 'a task renamed');
  assert.equal((await edit({ target: { kind: 'orchestration', spec: spec(true, true) } })).statusCode, 200);
  assert.equal((await edit({ enabled: false })).statusCode, 200, 'an edit that leaves the target alone keeps it');
  assert.equal((await asPerson('PATCH', `/api/schedules/${scheduleId}`, { target: { kind: 'orchestration', spec: spec(false, false) } })).statusCode, 200, 'the person may');
});
