import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_SETTINGS_FILE } from '@claudio/core';
import type { ClaudioEvent, MeshSettingsView, MeshStatus } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { ROUTE_DOCS } from '../src/openapi/routes.ts';
import { forStream } from '../src/routes/events.ts';

// The person's routes with no daemon binary (docs/people.md): `GET /me` says why, every other
// route answers 503 without a daemon, and a chat's token is refused on all of them. The real daemon
// behind them is me-mesh-daemon.test.ts.

const json = (body: unknown) => ({ payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const DEVICE = 'b'.repeat(64);

let app: FastifyInstance;
let core: Core;
let root: string;

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'claudio-api-me-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  // A binary named that is not there: the environment's CLAUDIO_MESH_BIN, if any, is not looked at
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
});

after(async () => {
  await app.close();
  await core.shutdown();
  rmSync(root, { recursive: true, force: true });
});

/** Every person route but `GET /me` and the settings, with a body each would take */
const MESH_CALLS: Array<[string, string, unknown]> = [
  ['POST', '/api/me', { personName: 'Jose', deviceName: 'Desk' }],
  ['POST', '/api/me/recovery-file', { passphrase: 'correct horse battery staple' }],
  ['POST', '/api/me/recover', { file: '{}', passphrase: 'correct horse battery staple', deviceName: 'Desk' }],
  ['GET', '/api/devices', undefined],
  ['PATCH', `/api/devices/${DEVICE}`, { name: 'Laptop' }],
  ['DELETE', `/api/devices/${DEVICE}`, undefined],
  ['POST', `/api/devices/${DEVICE}/forget`, undefined],
  ['POST', '/api/devices/enrol/open', {}],
  ['POST', '/api/devices/enrol/close', undefined],
  ['GET', '/api/devices/enrol/pending', undefined],
  ['POST', '/api/devices/enrol/approve', { device: DEVICE, code: '123456' }],
  ['POST', '/api/devices/enrol/deny', { device: DEVICE }],
  ['POST', '/api/devices/enrol/start', { qr: 'claudio-mesh:v1:x', deviceName: 'Laptop' }],
  ['GET', '/api/presence', undefined],
  ['GET', '/api/me/profile', undefined],
  ['PUT', '/api/me/profile/switches', { plugins: false }],
  ['POST', '/api/me/profile/apply', undefined],
  // Signatures with the person key: listing, confirming and refusing them are the person's, on this device
  ['GET', '/api/me/signatures', undefined],
  ['POST', `/api/me/signatures/${'a'.repeat(32)}/approve`, undefined],
  ['POST', `/api/me/signatures/${'a'.repeat(32)}/deny`, undefined],
];

const inject = (method: string, url: string, body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: method as 'GET', url, ...(body === undefined ? { headers } : { payload: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }) });

test('without the binary GET /me reads unavailable: no-binary, and never 503', async () => {
  const res = await app.inject('/api/me');
  assert.equal(res.statusCode, 200);
  const status = res.json<MeshStatus>();
  assert.equal(status.availability, 'unavailable');
  assert.equal(status.unavailable?.reason, 'no-binary');
  assert.equal(status.identity, null);
});

test('without the binary every other mesh route answers 503 mesh-unavailable', async () => {
  for (const [method, url, body] of MESH_CALLS) {
    const res = await inject(method, url, body);
    assert.equal(res.statusCode, 503, `${method} ${url}`);
    assert.equal(res.json<{ code: string }>().code, 'mesh-unavailable', `${method} ${url}`);
  }
});

test('the settings say which binary the next start runs, and a bad one is refused with 400', async () => {
  const view = (await app.inject('/api/me/settings')).json<MeshSettingsView>();
  assert.equal(view.binary, null);
  assert.equal(view.settings.binPath, join(root, 'no-such-claudio-mesh'));
  const refused = await app.inject({ method: 'PUT', url: '/api/me/settings', ...json({ binPath: 'claudio-mesh' }) });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json<{ code: string }>().code, 'mesh-bad-request');
  const saved = await app.inject({ method: 'PUT', url: '/api/me/settings', ...json({ relay: 'off' }) });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json<MeshSettingsView>().settings.relay, 'off');
  assert.equal((await app.inject('/api/me')).json<MeshStatus>().unavailable?.reason, 'no-binary', 'started again, still without a binary');
});

test("the relay's token is write-only: kept in the vault, never in mesh.json, and no route answers it", async () => {
  const token = 'relay-token-api-3d9e1a-write-only';
  const saved = await app.inject({ method: 'PUT', url: '/api/me/settings', ...json({ relayToken: token }) });
  assert.equal(saved.statusCode, 200);
  assert.ok(!saved.payload.includes(token), 'the answer to the write does not carry it');
  const view = saved.json<MeshSettingsView>();
  assert.equal(view.relayToken, true);
  assert.equal(view.effectiveRelay, 'off', 'a relay set explicitly is kept');
  const read = await app.inject('/api/me/settings');
  assert.ok(!read.payload.includes(token), 'nor any read');
  assert.equal(read.json<MeshSettingsView>().relayToken, true);
  assert.ok(!(await app.inject('/api/me')).payload.includes(token));
  assert.ok(!readFileSync(join(root, 'data', MESH_SETTINGS_FILE), 'utf8').includes(token), 'never in mesh.json');
  // Back to the default relay: the person's own, now that a token is kept
  const own = (await app.inject({ method: 'PUT', url: '/api/me/settings', ...json({ relay: null }) })).json<MeshSettingsView>();
  assert.equal(own.effectiveRelay, own.ownRelay);
  // A malformed token is refused without echoing it
  const bad = await app.inject({ method: 'PUT', url: '/api/me/settings', ...json({ relayToken: `${token} two` }) });
  assert.equal(bad.statusCode, 400);
  assert.ok(!bad.payload.includes(token));
  // Forgotten, the default is n0 again
  const forgotten = (await app.inject({ method: 'PUT', url: '/api/me/settings', ...json({ relayToken: null }) })).json<MeshSettingsView>();
  assert.equal(forgotten.relayToken, false);
  assert.equal(forgotten.effectiveRelay, 'n0');
});

test("a chat's token is refused on every person route, reads included", async () => {
  const created = await app.inject({ method: 'POST', url: '/api/security/token', ...json({}) });
  const { token } = created.json<{ token: string }>();
  assert.equal((await app.inject({ method: 'PUT', url: '/api/security/auth', ...json({ mode: 'token' }) })).statusCode, 200);
  try {
    const chat = core.security.chatTokens.mint('chat-7');
    const fromChat = { host: '127.0.0.1:34331', authorization: `Bearer ${chat}` };
    const routes: Array<[string, string, unknown]> = [['GET', '/api/me', undefined], ['GET', '/api/me/settings', undefined], ['PUT', '/api/me/settings', { relay: 'n0' }], ['PUT', '/api/me/settings', { relayToken: 'from-a-chat' }], ...MESH_CALLS];
    for (const [method, url, body] of routes) {
      const res = await inject(method, url, body, fromChat);
      assert.equal(res.statusCode, 403, `${method} ${url}`);
      assert.equal(res.json<{ code: string }>().code, 'chat-forbidden', `${method} ${url}`);
    }
    const person = await inject('GET', '/api/me', undefined, { authorization: `Bearer ${token}` });
    assert.equal(person.statusCode, 200);
  } finally {
    await app.inject({ method: 'PUT', url: '/api/security/auth', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, payload: JSON.stringify({ mode: 'none' }) });
  }
});

/** Every route that asks for a signature with the person key, or lists, confirms or refuses one */
const PERSON_KEY_CALLS: Array<[string, string, unknown]> = [
  ['POST', '/api/me/recovery-file', { passphrase: 'correct horse battery staple' }],
  ['GET', '/api/me/signatures', undefined],
  ['POST', `/api/me/signatures/${'a'.repeat(32)}/approve`, undefined],
  ['POST', `/api/me/signatures/${'a'.repeat(32)}/deny`, undefined],
  ['PATCH', `/api/devices/${DEVICE}`, { name: 'Laptop' }],
  ['DELETE', `/api/devices/${DEVICE}`, undefined],
  ['POST', '/api/devices/enrol/approve', { device: DEVICE, code: '123456' }],
  ['POST', '/api/projects/p1/sharing', {}],
  ['POST', '/api/projects/p1/sharing/invites', { person: DEVICE, name: 'Bob' }],
  ['DELETE', `/api/projects/p1/sharing/invites/${DEVICE}`, undefined],
  ['PATCH', `/api/projects/p1/sharing/members/${DEVICE}`, { role: 'viewer' }],
  ['DELETE', `/api/projects/p1/sharing/members/${DEVICE}`, undefined],
  ['PUT', '/api/projects/p1/sharing/intake/policy', { create: 'owner' }],
  ['PUT', '/api/projects/p1/sharing/approval', { approvers: 'owner' }],
];

// Security review of the sealed person key: under `mode: none` any local process passes the guard,
// so a chat could ask for a signature (the recovery file under its own passphrase, its own device
// enrolled with the key) and confirm it itself. These routes look at which process asked
test('under mode none a chat, its process or a process nobody can identify never asks for or confirms a signature with the person key', async (t) => {
  t.after(() => {
    core.terminals.peer.check = () => 'not-agent';
  });
  assert.equal(core.security.mode, 'none');
  const chat = core.security.chatTokens.mint('chat-9');
  const refusedAs = async (code: string, headers: Record<string, string> = {}) => {
    for (const [method, url, body] of PERSON_KEY_CALLS) {
      const res = await inject(method, url, body, headers);
      assert.equal(res.statusCode, 403, `${method} ${url}`);
      assert.equal(res.json<{ code: string }>().code, code, `${method} ${url}`);
    }
  };
  // A chat's token only labels a request under none, and the label is refused
  await refusedAs('chat-forbidden', { authorization: `Bearer ${chat}` });
  // No token at all, from a chat's process or one it started
  core.terminals.peer.check = () => 'agent';
  await refusedAs('from-agent');
  // A process the check cannot identify: under none nothing else tells it from an agent
  core.terminals.peer.check = () => 'unknown';
  await refusedAs('needs-auth');
  // The person's own process passes, to the mesh's own answer
  core.terminals.peer.check = () => 'not-agent';
  for (const [method, url, body] of PERSON_KEY_CALLS) {
    const res = await inject(method, url, body);
    assert.notEqual(res.statusCode, 403, `${method} ${url}: ${res.body}`);
  }
  // What signs nothing with the person key does not look
  core.terminals.peer.check = () => 'agent';
  assert.equal((await inject('GET', '/api/me', undefined)).statusCode, 200);
  assert.equal((await inject('POST', '/api/devices/enrol/open', {})).statusCode, 503);
});

test("the mesh events reach the owner's stream and no other", () => {
  const status = core.mesh.status;
  const events: ClaudioEvent[] = [
    { id: 1, at: '', title: 'Mesh unavailable', type: 'mesh.status', mesh: status },
    { id: 2, at: '', title: 'Devices changed', type: 'mesh.devices' },
    { id: 3, at: '', title: 'B is online', type: 'mesh.presence', device: DEVICE, name: 'B', online: true, reason: null },
    { id: 4, at: '', title: 'B asks', type: 'mesh.enrol', enrol: { kind: 'requested', device: DEVICE, name: 'B', address: null, expiresMs: 1 } },
    { id: 5, at: '', title: 'Your profile changed on another device', type: 'mesh.profile', change: 'changed', items: ['file:CLAUDE.md'], from: DEVICE, notApplied: 0 },
    { id: 6, at: '', title: 'Revoke the device', type: 'mesh.signature', signature: { kind: 'pending', request: { id: 'a'.repeat(32), kind: 'revoke', summary: 'Revoke the device', data: { device: DEVICE }, atMs: 1, expiresMs: 2 } } },
  ];
  for (const event of events) {
    assert.equal(forStream(event, true), event);
    assert.equal(forStream(event, false), null, event.type);
  }
});

test('every person route is documented with the People tag and the person access class', () => {
  const people = Object.entries(ROUTE_DOCS).filter(([, doc]) => doc.tags[0] === 'People');
  assert.equal(people.length, 55);
  for (const [route, doc] of people) assert.equal(doc.access, 'person', route);
});
