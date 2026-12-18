import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { MyDevice, Orchestration, PlacementSettings } from '@claudio/shared';
import { Core } from '@claudio/core';
import { fakeMesh, type FakeDevice } from '../../../packages/core/test/mesh-fake-pair.ts';
import { bareRemote, cloneOf, deviceConfig, git, until } from '../../../packages/core/test/placement-rig.ts';
import { buildApp } from '../src/app.ts';

/*
 * Placement through the routes (docs/mesh-placement.md): two whole wrappers, each behind a fake
 * `claudio-mesh` daemon that forwards to the other's, both asking for the owner's token. A's graph
 * pins a task to B; every call A makes reaches B's `/placement/*` routes through the gateway, as
 * `device:<A>`, never with B's token.
 */

process.env.FAKE_CLAUDE_LOGGED_IN = '1';

const scratch = mkdtempSync(join(tmpdir(), 'mesh-placement-'));
const mesh = fakeMesh(scratch, ['A', 'B']);
const [A, B] = mesh.devices as [FakeDevice, FakeDevice];
const remote = bareRemote(scratch);

interface Wrapper {
  app: FastifyInstance;
  core: Core;
  call(method: string, url: string, body?: unknown): Promise<{ status: number; json: () => unknown; payload: string }>;
}

const wrappers: Wrapper[] = [];
after(async () => {
  for (const { app, core } of wrappers) {
    await app.close();
    await core.shutdown();
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function wrapper(device: FakeDevice): Promise<Wrapper> {
  const root = join(scratch, device.name);
  const core = new Core(deviceConfig(root, mesh, device));
  core.orchestrator.placementPollMs = 50;
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  await app.ready();
  const json = { 'content-type': 'application/json' };
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: json });
  const token = created.json<{ token: string }>().token;
  await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'token' }), headers: { ...json, authorization: `Bearer ${token}` } });
  const w: Wrapper = {
    app,
    core,
    call: async (method, url, body) => {
      const res = await app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : json) }, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
      return { status: res.statusCode, json: () => res.json(), payload: res.payload };
    },
  };
  wrappers.push(w);
  const clone = cloneOf(remote, join(root, 'clone'));
  assert.equal((await w.call('POST', '/api/projects/import', { path: clone })).status < 300, true);
  return w;
}

let a: Wrapper;
let b: Wrapper;

before(async () => {
  a = await wrapper(A);
  b = await wrapper(B);
  await until('B serving, as A sees it', async () => ((await a.call('GET', '/api/me/devices')).json() as MyDevice[]).find((d) => d.device === B.device)?.serves);
});

test('GET and PUT /me/placement read and change the setting, off by default, and refuse what is not a boolean', async () => {
  assert.deepEqual((await a.call('GET', '/api/me/placement')).json(), { enabled: false } satisfies PlacementSettings);
  const bad = await a.call('PUT', '/api/me/placement', { enabled: 'yes' });
  assert.equal(bad.status, 400);
  assert.equal((bad.json() as { code: string }).code, 'placement.bad-request');
  for (const w of [a, b]) assert.deepEqual((await w.call('PUT', '/api/me/placement', { enabled: true })).json(), { enabled: true });
});

test("the placement routes take only another of my devices: the owner's own token is refused", async () => {
  const probe = await b.call('GET', '/api/placement/probe?remote=x');
  assert.equal(probe.status, 403);
  assert.equal((probe.json() as { code: string }).code, 'placement.devices-only');
  assert.equal((await b.call('POST', '/api/placement/tasks', {})).status, 403);
});

test("through the gateway, another device probes this one and cannot change or read its placement setting", async () => {
  const probe = await a.call('GET', `/api/forward/${B.device}/api/placement/probe?remote=${encodeURIComponent(remote)}`);
  assert.equal(probe.status, 200, probe.payload);
  assert.deepEqual([(probe.json() as { accepts: boolean }).accepts, (probe.json() as { clone: boolean }).clone], [true, true]);
  assert.equal((await a.call('PUT', `/api/forward/${B.device}/api/me/placement`, { enabled: false })).status, 403);
  assert.equal((await a.call('GET', `/api/forward/${B.device}/api/me/placement`)).status, 403);
});

test('a graph task pinned to another device runs there through its routes, and comes back integrated here', async () => {
  const cwd = join(scratch, 'A', 'clone');
  const created = await a.call('POST', '/api/orchestrations', { name: 'pinned', cwd, worktree: true, permissionMode: 'acceptEdits', tasks: [{ id: 'api', name: 'API', prompt: 'FAKE-WRITE api.txt server', device: 'B' }] });
  assert.equal(created.status, 201, created.payload);
  const id = (created.json() as Orchestration).id;
  const orch = await until('the graph to finish', async () => {
    const read = (await a.call('GET', `/api/orchestrations/${id}`)).json() as Orchestration;
    return read.status !== 'running' ? read : null;
  }, 60_000);
  assert.equal(orch.status, 'completed', String(orch.tasks[0]?.error));
  const placement = orch.tasks[0]?.placement;
  assert.equal(placement?.state, 'delivered');
  assert.equal(git(cwd, 'show', `${orch.integration?.branch ?? ''}:api.txt`), 'server');
  // B ran it as an orchestration of its own, placed from A, and its audit names A for every write
  const there = (await b.call('GET', `/api/orchestrations/${placement?.remoteOrchestrationId ?? ''}`)).json() as Orchestration;
  assert.equal(there.placedFrom?.device, A.device);
  const audit = (await b.call('GET', '/api/audit')).json() as { entries: Array<{ actor: string; path: string; method: string; status: number }> };
  // What went through: the owner's own refused attempt of an earlier test is in the audit too, as a 403
  const writes = audit.entries.filter((e) => e.path.startsWith('/api/placement/tasks') && e.status < 400);
  assert.ok(writes.some((e) => e.method === 'POST' && e.path === '/api/placement/tasks'));
  assert.ok(writes.some((e) => e.path.endsWith('/deliver')));
  for (const entry of writes) assert.equal(entry.actor, `device:${A.device}`);
  // The task's chat on B opens through the gateway, from A
  const chat = await a.call('GET', `/api/forward/${B.device}/api/chats/${placement?.remoteChatId ?? ''}`);
  assert.equal(chat.status, 200, chat.payload);
});

test('a graph launched through the gateway pins nothing and is never placed: one hop only', async () => {
  const cwd = join(scratch, 'B', 'clone');
  const pinned = await a.call('POST', `/api/forward/${B.device}/api/orchestrations`, { name: 'hop', cwd, worktree: true, tasks: [{ id: 't', name: 't', prompt: 'p', device: 'A' }] });
  assert.equal(pinned.status, 403, pinned.payload);
  assert.equal((pinned.json() as { code: string }).code, 'placement.not-allowed');
  const plain = await a.call('POST', `/api/forward/${B.device}/api/orchestrations`, { name: 'hop', cwd, worktree: true, tasks: [{ id: 't', name: 't', prompt: 'FAKE-WRITE hop.txt b' }] });
  assert.equal(plain.status, 201, plain.payload);
  assert.equal((plain.json() as Orchestration).noPlacement, true);
});

test("a chat's token cannot pin a task to another device, nor launch a graph that placement would move", async () => {
  const token = a.core.security.chatTokens.mint('chat-42');
  const cwd = join(scratch, 'A', 'clone');
  const launch = (tasks: unknown[]) =>
    a.app.inject({
      method: 'POST',
      url: '/api/orchestrations',
      remoteAddress: '127.0.0.1',
      headers: { host: '127.0.0.1:34331', authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ name: 'from a chat', cwd, worktree: true, tasks }),
    });
  const pinned = await launch([{ id: 't', name: 't', prompt: 'p', device: 'B' }]);
  assert.equal(pinned.statusCode, 403, pinned.payload);
  assert.equal(pinned.json<{ code: string }>().code, 'placement.not-allowed');
  const plain = await launch([{ id: 't', name: 't', prompt: 'FAKE-WRITE chat.txt a' }]);
  assert.equal(plain.statusCode, 201, plain.payload);
  assert.equal(plain.json<Orchestration>().noPlacement, true);
});
