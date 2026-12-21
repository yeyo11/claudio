import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { ChatDetail, DeviceCopiesView, MyDevice, MyDevicesChats, TranscriptSearchResult } from '@claudio/shared';
import { Core } from '@claudio/core';
import { fakeMesh, type FakeDevice } from '../../../packages/core/test/mesh-fake-pair.ts';
import { deviceConfig, until } from '../../../packages/core/test/placement-rig.ts';
import { buildApp } from '../src/app.ts';

/*
 * The chats of a device that is off, through two whole wrappers behind fake `claudio-mesh` daemons
 * (docs/plans/chats-across-devices.md, steps 1 and 2): A pulls B's manifest and transcript over the
 * gateway, B goes off, and A still lists B's chat (dimmed: `lastKnown`, never live) and reads it from
 * its copy. A chat's token and another device are refused the copy, as every `/me` route refuses them.
 */

process.env.FAKE_CLAUDE_LOGGED_IN = '1';

const scratch = mkdtempSync(join(tmpdir(), 'device-copies-pull-'));
const mesh = fakeMesh(scratch, ['A', 'B']);
const [A, B] = mesh.devices as [FakeDevice, FakeDevice];

interface Wrapper {
  app: FastifyInstance;
  core: Core;
  closed: boolean;
  call(method: string, url: string, opts?: { body?: unknown; headers?: Record<string, string> }): Promise<LightMyRequestResponse>;
}

const wrappers: Wrapper[] = [];
after(async () => {
  for (const w of wrappers) {
    if (w.closed) continue;
    await w.app.close();
    await w.core.shutdown();
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function wrapper(device: FakeDevice): Promise<Wrapper> {
  const root = join(scratch, device.name);
  const core = new Core(deviceConfig(root, mesh, device));
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  await app.ready();
  const json = { 'content-type': 'application/json' };
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: json });
  const token = created.json<{ token: string }>().token;
  await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'token' }), headers: { ...json, authorization: `Bearer ${token}` } });
  const w: Wrapper = {
    app,
    core,
    closed: false,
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
const started = new Date().toISOString();
const line = (n: number, text: string): string => `${JSON.stringify({ type: 'user', uuid: `${chatId}-${String(n)}`, timestamp: started, cwd: join(scratch, 'B', 'work'), message: { role: 'user', content: text } })}\n`;
const SHOT = Buffer.from('\x89PNG what the tool saw', 'latin1');
const shot = (id: string): string => `${JSON.stringify({ type: 'user', uuid: `${chatId}-${id}`, timestamp: started, cwd: join(scratch, 'B', 'work'), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: SHOT.toString('base64') } }] }] } })}\n`;
const code = (res: LightMyRequestResponse): string => res.json<{ code: string }>().code;
const copyUrl = (suffix = ''): string => `/api/me/device-copies/${B.device}/chats/${chatId}${suffix}`;

before(async () => {
  a = await wrapper(A);
  b = await wrapper(B);
  // Whatever kind of machine runs the test, A keeps copies
  assert.equal((await a.call('PUT', '/api/me/device-copies', { body: { keep: true } })).statusCode, 200);
  // Nor does the free space of its temporary folder decide (a tmpfs is often under the 5 GiB floor)
  (a.core.copies.puller as unknown as { freeBytes: () => Promise<number | null> }).freeBytes = () => Promise.resolve(100 * 1024 ** 3);
  const dir = join(b.core.config.projectsDir, join(scratch, 'B', 'work').replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${chatId}.jsonl`), `${line(1, 'Refactor the payment form')}${line(2, 'And add its tests')}${shot('toolu_main')}`);
  mkdirSync(join(dir, chatId, 'subagents'), { recursive: true });
  writeFileSync(join(dir, chatId, 'subagents', 'agent-a1.jsonl'), shot('toolu_sub'));
  await until('B serving, as A sees it', async () => ((await a.call('GET', '/api/me/devices')).json() as MyDevice[]).find((d) => d.device === B.device)?.serves);
  await until("A to copy B's chat whole", async () => {
    await a.core.copies.puller.round();
    return a.core.copies.store.chat(B.device, chatId)?.copyState === 'whole';
  });
});

test("an image a tool gave back on another device is served through the gateway, byte for byte", async () => {
  const res = await a.call('GET', `/api/forward/${B.device}/api/chats/${chatId}/media/toolu_main/0`);
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['content-type'], 'image/png');
  assert.deepEqual(res.rawPayload, SHOT);
});

test('another device is refused what this one keeps of the others, through the gateway', async () => {
  const res = await b.call('GET', `/api/forward/${A.device}${copyUrl()}`);
  assert.equal(res.statusCode, 403);
  assert.equal(code(res), 'forward.device-forbidden');
});

test("with B off, A lists B's chat from its rows, dimmed and never live, and reads it from its copy", async () => {
  b.closed = true;
  await b.app.close();
  await b.core.shutdown();
  await until('B off, as A sees it', async () => ((await a.call('GET', '/api/me/devices')).json() as MyDevice[]).find((d) => d.device === B.device)?.online === false);

  const view = (await a.call('GET', '/api/me/devices/chats')).json<MyDevicesChats>();
  const status = view.devices.find((d) => d.device === B.device);
  assert.equal(status?.status, 'off');
  assert.equal(typeof status?.lastSeenMs, 'number');
  const item = view.items.find((i) => i.chat.id === chatId);
  assert.equal(item?.device, B.device);
  assert.equal(item?.chat.alive, false);
  assert.equal(item?.chat.state, 'idle');
  assert.equal(item?.lastKnown?.copy.state, 'whole');
  assert.equal(typeof item?.lastKnown?.copy.upTo, 'string');
  const waiting = (await a.call('GET', '/api/me/devices/chats?state=waiting')).json<MyDevicesChats>();
  assert.equal(waiting.items.some((i) => i.chat.id === chatId), false);

  const page = await a.call('GET', copyUrl());
  assert.equal(page.statusCode, 200, page.payload);
  const detail = page.json<ChatDetail>();
  assert.equal(detail.total, 3);
  assert.equal(detail.chat.control.mode, 'readOnly');
  // The copy is the transcript, so the images in it are read here too, a subagent's included
  for (const suffix of ['/media/toolu_main/0', '/media/toolu_sub/0?agent=a1']) {
    const image = await a.call('GET', copyUrl(suffix));
    assert.equal(image.statusCode, 200, suffix);
    assert.deepEqual(image.rawPayload, SHOT, suffix);
  }
  assert.equal((await a.call('GET', copyUrl('/media/toolu_none/0'))).statusCode, 404);
  const search = await a.call('GET', copyUrl('/search?q=payment'));
  assert.equal(search.statusCode, 200, search.payload);
  assert.equal(search.json<TranscriptSearchResult>().hits.length, 1);

  const kept = (await a.call('GET', '/api/me/device-copies')).json<DeviceCopiesView>();
  const mine = kept.devices.find((d) => d.device === B.device);
  assert.equal(mine?.name, 'B');
  assert.equal(mine?.copied, 1);
});

test("a chat's token is refused the copy as it is every /me route", async () => {
  const token = a.core.security.chatTokens.mint('chat-copies');
  for (const url of [copyUrl(), copyUrl('/search?q=payment'), '/api/me/device-copies']) {
    const res = await a.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.statusCode, 403, url);
    assert.equal(code(res), 'chat-forbidden', url);
  }
});

test('deleting the copies of a device here empties its list and its reads', async () => {
  assert.equal((await a.call('DELETE', `/api/me/device-copies/${B.device}`)).statusCode, 200);
  const view = (await a.call('GET', '/api/me/devices/chats')).json<MyDevicesChats>();
  assert.equal(view.items.some((i) => i.chat.id === chatId), false);
  const page = await a.call('GET', copyUrl());
  assert.equal(page.statusCode, 404);
  assert.equal(code(page), 'copies.not-found');
});
