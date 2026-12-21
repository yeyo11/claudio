import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, openSync, statSync, utimesSync, writeFileSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Chat } from '@claudio/shared';
import { chatToMarkdown } from '../src/chat-export.ts';
import { SessionStore } from '../src/sessions.ts';
import { tempConfig } from './helpers.ts';

// The images and PDFs the agent's tools gave back, read from the transcripts that hold them
// (docs/chat-tool-rows-and-branches.md): by the call's id and the item's place, from the one line it
// is on, whether the chat's own or a subagent's.

const CHAT = 'aaaa-1111';
const image = (bytes: string, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data: Buffer.from(bytes).toString('base64') } });
const result = (id: string, content: unknown[]) => JSON.stringify({ type: 'user', uuid: `u-${id}`, timestamp: '2026-01-01T10:00:00Z', cwd: '/work/media', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const prompt = (text: string) => JSON.stringify({ type: 'user', uuid: `p-${text}`, timestamp: '2026-01-01T10:00:00Z', cwd: '/work/media', message: { role: 'user', content: text } });

function chat(lines: string[]): { store: SessionStore; file: string; dir: string } {
  const config = tempConfig();
  const dir = join(config.projectsDir, '-work-media');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${CHAT}.jsonl`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  return { store: new SessionStore(config), file, dir };
}

const read = async (store: SessionStore, id: string, index: number, opts?: { agentId?: string; runId?: string }) => {
  const media = await store.toolMedia(CHAT, id, index, opts);
  return media && { type: media.mediaType, text: media.bytes.toString() };
};

test("an image is served by its call and its place among the result's items", async () => {
  // The CLI also writes the request it sent, with the same call and the same image: not the result's line
  const blob = JSON.stringify({ type: 'api-request-blob', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_a', content: [image('another copy')] }] } });
  const { store } = chat([prompt('look'), blob, result('toolu_a', [{ type: 'text', text: 'two pages' }, image('page one', 'image/jpeg'), image('page two', 'image/jpeg')]), result('toolu_b', [{ type: 'text', text: 'no picture' }])]);
  assert.deepEqual(await read(store, 'toolu_a', 1), { type: 'image/jpeg', text: 'page one' });
  assert.deepEqual(await read(store, 'toolu_a', 2), { type: 'image/jpeg', text: 'page two' });
  assert.equal(await read(store, 'toolu_a', 0), null, 'the text beside them is not media');
  assert.equal(await read(store, 'toolu_a', 3), null);
  assert.equal(await read(store, 'toolu_b', 0), null);
  assert.equal(await read(store, 'toolu_nope', 0), null);
  assert.equal(await store.toolMedia('no-such-chat', 'toolu_a', 1), null);
});

test('an image is found once its line is written, before and after its newline', async () => {
  const { store, file } = chat([prompt('look')]);
  assert.equal(await read(store, 'toolu_live', 0), null);
  appendFileSync(file, result('toolu_live', [image('fresh')]));
  assert.deepEqual(await read(store, 'toolu_live', 0), { type: 'image/png', text: 'fresh' });
  appendFileSync(file, `\n${prompt('and then')}\n`);
  assert.deepEqual(await read(store, 'toolu_live', 0), { type: 'image/png', text: 'fresh' });
});

test('once a transcript is indexed, an image is read from its own line and the rest is not parsed again', async () => {
  const first = prompt('look');
  const { store, file } = chat([first, result('toolu_a', [image('kept')])]);
  await store.getSession(CHAT, { limit: 1 });
  // What comes before the image, its newline included, is overwritten without the file's stat saying
  // so: a second pass over the file would read one broken line and find nothing
  const before = statSync(file);
  const fd = openSync(file, 'r+');
  writeSync(fd, 'x'.repeat(Buffer.byteLength(first) + 1), 0);
  closeSync(fd);
  utimesSync(file, before.atime, before.mtime);
  assert.deepEqual(await read(store, 'toolu_a', 0), { type: 'image/png', text: 'kept' });
});

test('a transcript replaced under the index is indexed again before an image is called missing', async () => {
  const { store, file } = chat([prompt('look'), result('toolu_a', [image('old')])]);
  assert.deepEqual(await read(store, 'toolu_a', 0), { type: 'image/png', text: 'old' });
  writeFileSync(file, `${prompt('a longer first line than the one before')}\n${result('toolu_a', [image('new')])}\n`);
  assert.deepEqual(await read(store, 'toolu_a', 0), { type: 'image/png', text: 'new' });
});

test("a subagent's image comes from its own transcript, and a workflow agent's from its run's", async () => {
  const { store, dir } = chat([prompt('delegate')]);
  const agents = join(dir, CHAT, 'subagents');
  mkdirSync(join(agents, 'workflows', 'wf_run-1'), { recursive: true });
  writeFileSync(join(agents, 'agent-a1.jsonl'), `${result('toolu_s', [image('seen by the subagent')])}\n`);
  writeFileSync(join(agents, 'workflows', 'wf_run-1', 'agent-a2.jsonl'), `${result('toolu_w', [image('seen by the workflow')])}\n`);
  assert.deepEqual(await read(store, 'toolu_s', 0, { agentId: 'a1' }), { type: 'image/png', text: 'seen by the subagent' });
  assert.deepEqual(await read(store, 'toolu_w', 0, { agentId: 'a2', runId: 'wf_run-1' }), { type: 'image/png', text: 'seen by the workflow' });
  assert.equal(await read(store, 'toolu_s', 0), null, "the chat's own transcript does not hold it");
  assert.equal(await read(store, 'toolu_s', 0, { agentId: 'gone' }), null);
  await assert.rejects(store.toolMedia(CHAT, 'toolu_s', 0, { agentId: '../../etc' }), /invalid agent id/);
});

test('an export says in words which images a tool gave back', () => {
  const cost = { usd: null, tokens: [], total: { total: 0, input: 0, output: 0, cacheRead: 0, cacheCreation: 0 } };
  const markdown = chatToMarkdown({ id: CHAT, title: 'Look', cwd: '/work', project: null, model: null, startedAt: null, updatedAt: null, cost } as unknown as Chat, [
    { uuid: '1', role: 'assistant', timestamp: null, model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'tool_use', id: 'toolu_a', name: 'Read', input: { file_path: '/work/shot.png' } }] },
    { uuid: '2', role: 'user', timestamp: null, model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'tool_result', toolUseId: 'toolu_a', content: '', isError: false, media: [{ index: 0, mediaType: 'image/png', sizeBytes: 262_488 }] }] },
  ]);
  assert.match(markdown, /_\[image: image\/png, 256 KB\]_/);
  assert.doesNotMatch(markdown, /\(empty\)/);
});
