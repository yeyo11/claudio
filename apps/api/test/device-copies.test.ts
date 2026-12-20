import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { DeviceCopiesView, DeviceCopyManifest, MyDevice } from '@claudio/shared';
import { Core, copyCheck, loadConfig } from '@claudio/core';
import { fakeMesh, type FakeDevice } from '../../../packages/core/test/mesh-fake-pair.ts';
import { deviceConfig, until } from '../../../packages/core/test/placement-rig.ts';
import { buildApp } from '../src/app.ts';

/*
 * The copies' routes (docs/plans/chats-across-devices.md, "API"): two whole wrappers behind fake
 * `claudio-mesh` daemons, both asking for the owner's token. What B serves its other devices is reached
 * only through the gateway, as `device:<A>`; the person's routes on A refuse a forwarded request and
 * every caller under auth mode `none`.
 */

process.env.FAKE_CLAUDE_LOGGED_IN = '1';

const scratch = mkdtempSync(join(tmpdir(), 'device-copies-'));
const mesh = fakeMesh(scratch, ['A', 'B']);
const [A, B] = mesh.devices as [FakeDevice, FakeDevice];

interface Wrapper {
  app: FastifyInstance;
  core: Core;
  call(method: string, url: string, opts?: { body?: unknown; headers?: Record<string, string> }): Promise<LightMyRequestResponse>;
}

const wrappers: Wrapper[] = [];
const cores: Core[] = [];
after(async () => {
  for (const { app } of wrappers) await app.close();
  for (const core of cores) await core.shutdown();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function wrapper(device: FakeDevice): Promise<Wrapper> {
  const root = join(scratch, device.name);
  const core = new Core(deviceConfig(root, mesh, device));
  cores.push(core);
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  await app.ready();
  const json = { 'content-type': 'application/json' };
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: json });
  const token = created.json<{ token: string }>().token;
  await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'token' }), headers: { ...json, authorization: `Bearer ${token}` } });
  const w: Wrapper = {
    app,
    core,
    call: (method, url, opts = {}) =>
      app.inject({
        method: method as 'GET',
        url,
        headers: { authorization: `Bearer ${token}`, ...(opts.body === undefined ? {} : json), ...opts.headers },
        ...(opts.body === undefined ? {} : { payload: JSON.stringify(opts.body) }),
      }),
  };
  wrappers.push(w);
  return w;
}

let a: Wrapper;
let b: Wrapper;
const chatId = randomUUID();
let transcript = '';
const started = new Date().toISOString();
const line = (n: number): string => `${JSON.stringify({ type: 'user', uuid: `${chatId}-${String(n)}`, timestamp: started, cwd: join(scratch, 'B', 'work'), message: { role: 'user', content: `Task line ${String(n)}` } })}\n`;
const code = (res: LightMyRequestResponse): string => res.json<{ code: string }>().code;

before(async () => {
  a = await wrapper(A);
  b = await wrapper(B);
  const dir = join(b.core.config.projectsDir, join(scratch, 'B', 'work').replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  transcript = join(dir, `${chatId}.jsonl`);
  writeFileSync(transcript, `${line(1)}${line(2)}`);
  await until('B serving, as A sees it', async () => ((await a.call('GET', '/api/me/devices')).json() as MyDevice[]).find((d) => d.device === B.device)?.serves);
});

const viaGateway = (path: string, headers?: Record<string, string>): Promise<LightMyRequestResponse> => a.call('GET', `/api/forward/${B.device}/api${path}`, headers ? { headers } : {});

test("what a device serves its others refuses the owner's own token", async () => {
  for (const path of ['/api/device-copies/manifest', `/api/device-copies/chats/${chatId}/file?path=${chatId}.jsonl`, '/api/device-copies/continuations']) {
    const res = await b.call('GET', path);
    assert.equal(res.statusCode, 403, path);
    assert.equal(code(res), 'copies.devices-only');
  }
});

test('through the gateway, another of my devices reads the manifest, with an ETag that answers 304 while nothing changed', async () => {
  const res = await until('B to list its chat', async () => {
    const answer = await viaGateway('/device-copies/manifest');
    return answer.statusCode === 200 && answer.json<DeviceCopyManifest>().chats.some((c) => c.summary.id === chatId) ? answer : null;
  });
  const manifest = res.json<DeviceCopyManifest>();
  assert.equal(manifest.device, B.device);
  const entry = manifest.chats.find((c) => c.summary.id === chatId);
  assert.equal(entry?.offer, 'offered');
  assert.deepEqual(entry?.files.map((f) => [f.path, f.size]), [[`${chatId}.jsonl`, Buffer.byteLength(`${line(1)}${line(2)}`)]]);
  const etag = res.headers.etag;
  assert.equal(typeof etag, 'string');
  const again = await viaGateway('/device-copies/manifest', { 'if-none-match': String(etag) });
  assert.equal(again.statusCode, 304);
});

test('through the gateway, a file comes in pieces: from byte 0, then on from the offset when check matches', async () => {
  const first = await viaGateway(`/device-copies/chats/${chatId}/file?path=${encodeURIComponent(`${chatId}.jsonl`)}`);
  assert.equal(first.statusCode, 200, first.payload);
  const held = first.rawPayload;
  assert.equal(held.toString(), `${line(1)}${line(2)}`);
  assert.equal(first.headers['content-range'], `bytes 0-${String(held.length - 1)}/${String(held.length)}`);
  appendFileSync(transcript, `${line(3)}{"half":`);
  const next = await viaGateway(`/device-copies/chats/${chatId}/file?path=${encodeURIComponent(`${chatId}.jsonl`)}&check=${copyCheck(held)}`, { range: `bytes=${String(held.length)}-` });
  assert.equal(next.statusCode, 206, next.payload);
  assert.equal(next.rawPayload.toString(), line(3), 'never half a line');
  const outside = await viaGateway(`/device-copies/chats/${chatId}/file?path=${encodeURIComponent('../../.credentials.json')}`);
  assert.equal(outside.statusCode, 404);
  // B's audit names A, once, for starting to copy the chat
  const audit = (await b.call('GET', '/api/audit')).json<{ entries: Array<{ actor: string; path: string }> }>();
  assert.deepEqual(audit.entries.filter((e) => e.path === `/api/device-copies/chats/${chatId}/file`).map((e) => e.actor), [`device:${A.device}`]);
});

test("through the gateway, another device neither reads nor changes this device's copies", async () => {
  assert.equal((await viaGateway('/me/device-copies')).statusCode, 403);
  assert.equal((await a.call('PUT', `/api/forward/${B.device}/api/me/device-copies`, { body: { keep: false } })).statusCode, 403);
});

test('the person reads and changes what this device keeps, and refuses what is not a boolean', async () => {
  const view = (await a.call('GET', '/api/me/device-copies')).json<DeviceCopiesView>();
  assert.equal(view.settings.keep, view.defaultKeep);
  assert.equal(view.limitBytes, 1024 * 1024 * 1024);
  const off = await a.call('PUT', '/api/me/device-copies', { body: { keep: false } });
  assert.equal(off.statusCode, 200);
  assert.equal(off.json<DeviceCopiesView>().settings.keep, false);
  const bad = await a.call('PUT', '/api/me/device-copies', { body: { keep: 'yes' } });
  assert.equal(bad.statusCode, 400);
  assert.equal(code(bad), 'copies.bad-request');
});

test('a copy route names a device by its id: anything else is not a device kept here', async () => {
  const res = await a.call('GET', `/api/me/device-copies/..%2F..%2Fetc/chats/${chatId}`);
  assert.equal(res.statusCode, 404);
  assert.equal(code(res), 'copies.no-device');
  assert.equal((await a.call('DELETE', `/api/me/device-copies/${B.device}`)).json<{ ok: boolean }>().ok, true);
});

test('a chat this device keeps no copy of has no plan to continue, and cannot be continued', async () => {
  const plan = await a.call('GET', `/api/me/device-copies/${B.device}/chats/${chatId}/continue`);
  assert.equal(plan.statusCode, 404);
  assert.equal(code(plan), 'copies.no-chat');
  const started = await a.call('POST', `/api/me/device-copies/${B.device}/chats/${chatId}/continue`, { body: { prompt: 'Carry on' } });
  assert.equal(started.statusCode, 404);
  assert.equal(code(started), 'copies.no-chat');
});

test("under auth mode none the person's copy routes answer 403 forward.needs-auth", async () => {
  const root = mkdtempSync(join(scratch, 'none-'));
  const core = new Core(loadConfig({ CLAUDE_BIN: '/nonexistent/claude', CLAUDE_CONFIG_DIR: join(root, 'claude'), CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'), CLAUDIO_DATA_DIR: join(root, 'data') }));
  cores.push(core);
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  wrappers.push({ app, core, call: () => Promise.reject(new Error('unused')) });
  for (const [method, url] of [['GET', '/api/me/device-copies'], ['GET', `/api/me/device-copies/${B.device}/chats/${chatId}`], ['POST', `/api/me/device-copies/${B.device}/chats/${chatId}/continue`]] as const) {
    const res = await app.inject({ method, url, ...(method === 'POST' ? { payload: '{}', headers: { 'content-type': 'application/json' } } : {}) });
    assert.equal(res.statusCode, 403, url);
    assert.equal(code(res), 'forward.needs-auth');
  }
});
