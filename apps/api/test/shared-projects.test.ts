import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_SETTINGS_FILE } from '@claudio/core';
import type { ClaudioEvent, ForYouPage, Project, SharedProjectView, WorkItem } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { ROUTE_DOCS } from '../src/openapi/routes.ts';
import { forStream } from '../src/routes/events.ts';

// The shared projects' routes with no daemon binary (docs/mesh-shared-projects.md): what answers
// without the daemon, what answers 503, the refusals checked first, and a chat's token refused on
// every one. Two cores sharing a project over the real daemon are shared-projects-daemon.test.ts.

const PERSON = 'c'.repeat(64);

let app: FastifyInstance;
let core: Core;
let root: string;
let withRemote: Project;
let withoutRemote: Project;

const inject = (method: string, url: string, body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: method as 'GET', url, ...(body === undefined ? { headers } : { payload: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }) });

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'claudio-api-shared-'));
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
  // An injected request has no socket for the peer check to find, which `mode: none` refuses on
  // the person key's routes (security.ts, PERSON_KEY_ROUTES): this process is the person here
  core.terminals.peer.check = () => 'not-agent';
  app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  const repo = join(root, 'board');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/board.git']);
  const plain = join(root, 'notes');
  mkdirSync(plain);
  withRemote = (await inject('POST', '/api/projects/import', { path: repo, name: 'Board', modules: ['board'] })).json<Project>();
  withoutRemote = (await inject('POST', '/api/projects/import', { path: plain, name: 'Notes', modules: ['board'] })).json<Project>();
});

after(async () => {
  await app.close();
  await core.shutdown();
  rmSync(root, { recursive: true, force: true });
});

const calls = (): Array<[string, string, unknown]> => [
  ['GET', '/api/shared-projects', undefined],
  ['POST', '/api/shared-projects/inspect', { ticket: 'claudio-invite:1:00' }],
  ['POST', '/api/shared-projects/join', { ticket: 'claudio-invite:1:00' }],
  ['GET', `/api/projects/${withRemote.id}/sharing`, undefined],
  ['POST', `/api/projects/${withRemote.id}/sharing`, {}],
  ['DELETE', `/api/projects/${withRemote.id}/sharing`, undefined],
  ['POST', `/api/projects/${withRemote.id}/sharing/invites`, { person: PERSON, name: 'Ana' }],
  ['PATCH', `/api/projects/${withRemote.id}/sharing/members/${PERSON}`, { role: 'viewer' }],
  ['DELETE', `/api/projects/${withRemote.id}/sharing/members/${PERSON}`, undefined],
  ['GET', `/api/projects/${withRemote.id}/sharing/invites`, undefined],
  ['DELETE', `/api/projects/${withRemote.id}/sharing/invites/${PERSON}`, undefined],
  ['GET', `/api/projects/${withRemote.id}/sharing/intake`, undefined],
  ['PUT', `/api/projects/${withRemote.id}/sharing/intake/policy`, { create: 'owner' }],
  ['PUT', `/api/projects/${withRemote.id}/sharing/intake/mine`, { mode: 'manual' }],
  ['GET', `/api/projects/${withRemote.id}/sharing/approval`, undefined],
  ['PUT', `/api/projects/${withRemote.id}/sharing/approval`, { approvers: 'owner' }],
];

/** The person's own routes of this tag that need no shared project */
const personal = (): Array<[string, string, unknown]> => [['GET', '/api/for-you', undefined], ['POST', '/api/for-you/snooze', { key: 'item:x', until: '2999-01-01T00:00:00Z' }], ['DELETE', '/api/for-you/snooze/:key', undefined]];

test('a project that is not shared reads so without the daemon, and its items keep their rules', async () => {
  const view = await inject('GET', `/api/projects/${withRemote.id}/sharing`, undefined);
  assert.equal(view.statusCode, 200);
  assert.deepEqual(view.json<SharedProjectView>(), { projectId: withRemote.id, shared: null });
  assert.equal((await inject('GET', '/api/projects/nope/sharing', undefined)).json<{ code: string }>().code, 'no-such-project');
  assert.deepEqual((await inject('GET', '/api/shared-projects', undefined)).json(), []);

  const created = await inject('POST', `/api/projects/${withRemote.id}/work-items`, { title: 'Local item' });
  assert.equal(created.statusCode, 201);
  assert.deepEqual(created.json<WorkItem>().assignees, []);
  assert.equal(created.json<WorkItem>().sharedId, undefined, 'only an item of a shared project has a shared id');
  const assigned = await inject('PATCH', `/api/work-items/${created.json<WorkItem>().id}`, { assignees: [PERSON] });
  assert.equal(assigned.statusCode, 400, "a member's id on a project that is not shared");
  const mine = await inject('PATCH', `/api/work-items/${created.json<WorkItem>().id}`, { assignees: [{ kind: 'person' }, { kind: 'role', role: 'qa' }] });
  assert.deepEqual(mine.json<WorkItem>().assignees, [{ kind: 'person' }, { kind: 'role', role: 'qa' }]);
  assert.deepEqual(mine.json<WorkItem>().assignee, { kind: 'person' });

  // For you needs no mesh: the item assigned to the person, with its reason and its project
  const forYou = await inject('GET', '/api/for-you?limit=10', undefined);
  assert.equal(forYou.statusCode, 200);
  const page = forYou.json<ForYouPage>();
  assert.deepEqual(
    page.entries.map((e) => [e.item?.title, e.projectName, e.shared, e.reasons.map((r) => r.kind)]),
    [['Local item', 'Board', false, ['assigned']]],
  );
  assert.equal(page.nextCursor, null);
  assert.equal((await inject('GET', '/api/for-you?limit=0', undefined)).statusCode, 400);
  assert.equal((await inject('GET', '/api/for-you?cursor=nope', undefined)).statusCode, 400);
  assert.equal(page.snoozed, 0);

  // Snooze: hides the entry until a time, answers 201 then 200 when it only moves, and the delete undoes it
  const key = `item:${created.json<WorkItem>().id}`;
  const hour = (n: number) => new Date(Date.now() + n * 60 * 60_000).toISOString();
  const snooze = await inject('POST', '/api/for-you/snooze', { key, until: hour(1) });
  assert.equal(snooze.statusCode, 201, snooze.body);
  assert.equal(snooze.json<{ key: string }>().key, key);
  const hidden = (await inject('GET', '/api/for-you', undefined)).json<ForYouPage>();
  assert.deepEqual([hidden.entries.length, hidden.total, hidden.snoozed], [0, 0, 1]);
  assert.equal((await inject('POST', '/api/for-you/snooze', { key, until: hour(2) })).statusCode, 200);
  for (const body of [{ key: 'nope', until: hour(1) }, { key, until: 'soon' }, { key, until: hour(-1) }, { key, until: hour(24 * 91) }, { key }, 'x']) {
    assert.equal((await inject('POST', '/api/for-you/snooze', body)).statusCode, 400, JSON.stringify(body));
  }
  assert.equal((await inject('DELETE', `/api/for-you/snooze/${encodeURIComponent(key)}`, undefined)).statusCode, 204);
  assert.equal((await inject('DELETE', `/api/for-you/snooze/${encodeURIComponent(key)}`, undefined)).statusCode, 204, 'idempotent');
  assert.equal((await inject('GET', '/api/for-you', undefined)).json<ForYouPage>().entries.length, 1);
  const removed = await inject('DELETE', `/api/work-items/${created.json<WorkItem>().id}`, undefined);
  assert.equal(removed.statusCode, 200);
});

test('without the daemon the routes that need it answer 503, after the refusals the core checks first', async () => {
  for (const [method, url, body] of [calls()[1], calls()[2], calls()[4]] as Array<[string, string, unknown]>) {
    const res = await inject(method, url, body);
    assert.equal(res.statusCode, 503, `${method} ${url}: ${res.body}`);
    assert.equal(res.json<{ code: string }>().code, 'mesh-unavailable', `${method} ${url}`);
  }
  const noRemote = await inject('POST', `/api/projects/${withoutRemote.id}/sharing`, {});
  assert.equal(noRemote.statusCode, 409);
  assert.equal(noRemote.json<{ code: string }>().code, 'no-remote');
  for (const [method, url, body] of calls().slice(5)) {
    const res = await inject(method, url, body);
    assert.equal(res.statusCode, 404, `${method} ${url}`);
    assert.equal(res.json<{ code: string }>().code, 'not-shared', `${method} ${url}`);
  }
  const badBody = await inject('POST', '/api/shared-projects/join', { ticket: '' });
  assert.equal(badBody.statusCode, 400);
  assert.equal(badBody.json<{ code: string }>().code, 'bad-request');
});

test("a chat's token is refused on every shared project route, reads included", async () => {
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const { token } = created.json<{ token: string }>();
  assert.equal((await inject('PUT', '/api/security/auth', { mode: 'token' })).statusCode, 200);
  try {
    const chat = core.security.chatTokens.mint('chat-7');
    for (const [method, url, body] of [...calls(), ...personal()]) {
      const res = await inject(method, url, body, { host: '127.0.0.1:34331', authorization: `Bearer ${chat}` });
      assert.equal(res.statusCode, 403, `${method} ${url}`);
      assert.equal(res.json<{ code: string }>().code, 'chat-forbidden', `${method} ${url}`);
    }
  } finally {
    await inject('PUT', '/api/security/auth', { mode: 'none' }, { authorization: `Bearer ${token}` });
  }
});

test("a chat's token acts in the mesh for its own chat only, with a code of its own", async () => {
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const { token } = created.json<{ token: string }>();
  assert.equal((await inject('PUT', '/api/security/auth', { mode: 'token' })).statusCode, 200);
  try {
    const chat = core.security.chatTokens.mint('chat-7');
    const as = { host: '127.0.0.1:34331', authorization: `Bearer ${chat}` };
    for (const [method, path, body] of [
      ['GET', 'mesh/claims', undefined],
      ['POST', 'mesh/claims', { branch: 'feat/x' }],
      ['POST', 'mesh/claims/release', {}],
      ['GET', 'mesh/inbox', undefined],
      ['POST', 'mesh/messages', { to: PERSON, text: 'hi' }],
      ['POST', 'mesh/posts', { text: 'hi' }],
      ['GET', 'mesh/channel', undefined],
    ] as const) {
      const sibling = await inject(method, `/api/chats/chat-8/${path}`, body, as);
      assert.equal(sibling.statusCode, 403, `${method} ${path}`);
      // Not the guard's `chat-forbidden`: the route is a chat's work, the chat is someone else's
      assert.equal(sibling.json<{ code: string }>().code, 'chat-not-own', `${method} ${path}`);
      // Its own chat gets past the sibling check; this device holds no chat-7, so it has no coordination
      // access, and the owner's ruling on M1 of the 2026-12-27 review refuses it with a code of its own
      const own = await inject(method, `/api/chats/chat-7/${path}`, body, as);
      assert.equal(own.json<{ code?: string }>().code, 'mesh.tools-off', `${method} ${path} on its own chat`);
    }
  } finally {
    await inject('PUT', '/api/security/auth', { mode: 'none' }, { authorization: `Bearer ${token}` });
  }
});

test("the shared project event reaches the owner's stream and no other", () => {
  const event: ClaudioEvent = { id: 1, at: '', title: 'Shared Board', type: 'mesh.project', projectId: withRemote.id, meshProject: 'd'.repeat(64), change: 'shared' };
  assert.equal(forStream(event, true), event);
  assert.equal(forStream(event, false), null);
});

test('every shared project route is documented with its tag and the person access class', () => {
  const routes = Object.entries(ROUTE_DOCS).filter(([, doc]) => doc.tags[0] === 'Shared projects');
  assert.deepEqual(routes.map(([route]) => route).sort(), [...calls(), ...personal()].map(([method, url]) => `${method} ${url.replace('/api', '').replace(withRemote.id, ':id').replace(PERSON, ':person')}`).sort());
  for (const [route, doc] of routes) assert.equal(doc.access, 'person', route);
});
