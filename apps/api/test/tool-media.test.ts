import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig } from '@claudio/core';
import type { ChatDetail } from '@claudio/shared';
import { buildApp } from '../src/app.ts';

// GET /chats/:id/media/:toolUseId/:index: an image or a PDF one of the chat's tools gave back, as the
// page's `<img>` asks for it. Only what is safe to draw in the browser, and only to who reads the chat.

process.env.FAKE_CLAUDE_LOGGED_IN = '1';
const CHAT = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PNG = Buffer.from('\x89PNG a screenshot', 'latin1');
const PDF = Buffer.from('%PDF-1.4 a document');
const block = (type: string, media_type: string, bytes: Buffer) => ({ type, source: { type: 'base64', media_type, data: bytes.toString('base64') } });
const line = (id: string, content: unknown[]) => `${JSON.stringify({ type: 'user', uuid: `u-${id}`, timestamp: '2026-01-01T10:00:00Z', cwd: '/work/media', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })}\n`;

const root = mkdtempSync(join(tmpdir(), 'claudio-api-media-'));
let app: FastifyInstance;
let core: Core;
let file: string;
const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `/api${url}`, headers });

before(async () => {
  const config = loadConfig({ CLAUDE_CONFIG_DIR: join(root, 'claude'), CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'), CLAUDIO_DATA_DIR: join(root, 'data') });
  const dir = join(config.projectsDir, '-work-media');
  mkdirSync(join(dir, CHAT, 'subagents'), { recursive: true });
  file = join(dir, `${CHAT}.jsonl`);
  writeFileSync(
    file,
    `${JSON.stringify({ type: 'user', uuid: 'p1', timestamp: '2026-01-01T10:00:00Z', cwd: '/work/media', message: { role: 'user', content: 'Look at the screen' } })}\n` +
      line('toolu_png', [block('image', 'image/png', PNG)]) +
      line('toolu_pdf', [{ type: 'text', text: 'PDF file read' }, block('document', 'application/pdf', PDF)]) +
      line('toolu_svg', [block('image', 'image/svg+xml', Buffer.from('<svg onload="alert(1)"/>'))]),
  );
  writeFileSync(join(dir, CHAT, 'subagents', 'agent-a1.jsonl'), line('toolu_sub', [block('image', 'image/webp', PNG)]));
  core = new Core(config);
  app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  await app.ready();
});
after(async () => {
  await app.close();
  await core.shutdown();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('the transcript names the media and the route serves its bytes inline, safely and cached', async () => {
  const detail = (await get(`/chats/${CHAT}`)).json<ChatDetail>();
  const named = detail.entries.flatMap((e) => e.blocks).flatMap((b) => (b.type === 'tool_result' ? [[b.toolUseId, b.media?.[0]?.index, b.media?.[0]?.sizeBytes]] : []));
  assert.deepEqual(named.slice(0, 2), [['toolu_png', 0, PNG.length], ['toolu_pdf', 1, PDF.length]]);

  const png = await get(`/chats/${CHAT}/media/toolu_png/0`);
  assert.equal(png.statusCode, 200);
  assert.deepEqual(png.rawPayload, PNG);
  assert.equal(png.headers['content-type'], 'image/png');
  assert.equal(png.headers['x-content-type-options'], 'nosniff');
  assert.match(String(png.headers['cache-control']), /^private, .*immutable/);
  assert.match(String(png.headers['content-disposition']), /^inline; filename\*=UTF-8''toolu_png-0\.png$/);
  const pdf = await get(`/chats/${CHAT}/media/toolu_pdf/1`);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.deepEqual(pdf.rawPayload, PDF);
});

test("a subagent's image is served from its own transcript", async () => {
  assert.equal((await get(`/chats/${CHAT}/media/toolu_sub/0`)).statusCode, 404);
  const res = await get(`/chats/${CHAT}/media/toolu_sub/0?agent=a1`);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.rawPayload, PNG);
});

test('what is not there, or is not an image or a PDF the browser may draw, is a 404 nobody keeps', async () => {
  for (const path of ['toolu_svg/0', 'toolu_png/1', 'toolu_pdf/0', 'toolu_none/0']) {
    const res = await get(`/chats/${CHAT}/media/${path}`);
    assert.equal(res.statusCode, 404, path);
    assert.match(String(res.headers['cache-control']), /no-cache/, path);
    assert.ok(res.json<{ error: string }>().error, path);
  }
  assert.equal((await get('/chats/nope/media/toolu_png/0')).statusCode, 404);
  assert.equal((await get(`/chats/${CHAT}/media/toolu_png/first`)).statusCode, 400);
  assert.equal((await get(`/chats/${CHAT}/media/toolu_png/0?agent=..%2F..`)).statusCode, 400);
});

test('a result the live stream announced before its line was written is waited for', async () => {
  const runtime = core.runtime.get.bind(core.runtime);
  core.runtime.get = ((id: string) => (id === CHAT ? { pid: process.pid } : runtime(id))) as typeof core.runtime.get;
  try {
    const asked = get(`/chats/${CHAT}/media/toolu_late/0`);
    setTimeout(() => appendFileSync(file, line('toolu_late', [block('image', 'image/png', PNG)])), 400);
    assert.equal((await asked).statusCode, 200);
  } finally {
    core.runtime.get = runtime;
  }
});

// Last: it closes the wrapper to whoever brings no credential
test('it takes the credential an <img> can carry, and is closed to who cannot read the chat', async () => {
  const json = { 'content-type': 'application/json' };
  const { token } = (await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: json })).json<{ token: string }>();
  await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'token' }), headers: { ...json, authorization: `Bearer ${token}` } });
  const path = `/chats/${CHAT}/media/toolu_png/0`;
  assert.equal((await get(path)).statusCode, 401);
  assert.equal((await get(`${path}?token=wrong-token-of-enough-length`)).statusCode, 401);
  assert.equal((await get(`${path}?token=${encodeURIComponent(token)}`)).statusCode, 200);
  assert.equal((await get(path, { authorization: `Bearer ${token}` })).statusCode, 200);
  // A chat's token reads this exactly as it reads the chat
  const chat = { authorization: `Bearer ${core.security.chatTokens.mint('chat-media')}` };
  assert.equal((await get(path, chat)).statusCode, (await get(`/chats/${CHAT}`, chat)).statusCode);
});
