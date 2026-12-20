import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, openSync, closeSync, ftruncateSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after } from 'node:test';
import type { ChatSummary, DeviceCopyManifest, OrchestrationSummary } from '@claudio/shared';
import { migrate } from '../src/db.ts';
import { CHAT_CAP_BYTES, copyCheck, CopySource, PIECE_BYTES, type CopySourceOptions } from '../src/copies/source.ts';
import { CopiesError, DeviceCopies, GitFacts, DeviceCopyStore, type DeviceCopiesDeps } from '../src/copies/index.ts';

/*
 * The origin's side of the copies (docs/plans/chats-across-devices.md, D2, D3): what this device
 * serves my other devices, and to whom. Over a real transcripts folder with fake chats around it.
 */

const scratch = mkdtempSync(join(tmpdir(), 'copies-source-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const DEVICE = `device:${'a'.repeat(64)}`;
const NOW = Date.parse('2026-12-20T12:00:00Z');
const iso = (ms: number): string => new Date(ms).toISOString();

function chat(id: string, fields: Partial<ChatSummary> = {}): ChatSummary {
  return { id, provider: 'claude-code', title: id, cwd: join(scratch, 'work'), startedAt: iso(NOW - 60_000), updatedAt: iso(NOW - 60_000), executions: [{ id: 'e1' }, { id: 'e2' }], claudioAssistant: null, ...fields } as unknown as ChatSummary;
}

interface Rig {
  source: CopySource;
  projectsDir: string;
  uploadsDir: string;
  audits: Array<{ actor: string; path: string }>;
  chats: ChatSummary[];
  dirOf: (id: string) => string;
}

function rig(chats: ChatSummary[], extra: Partial<CopySourceOptions> = {}): Rig {
  const root = mkdtempSync(join(scratch, 'rig-'));
  const projectsDir = join(root, 'projects');
  const uploadsDir = join(root, 'uploads');
  mkdirSync(join(projectsDir, 'slug'), { recursive: true });
  mkdirSync(uploadsDir, { recursive: true });
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const audits: Rig['audits'] = [];
  const dirOf = (id: string): string => join(projectsDir, 'slug', id);
  const source = new CopySource({
    store: new DeviceCopyStore(db),
    git: new GitFacts(() => Promise.reject(new Error('not a repository')), () => NOW),
    self: () => 'b'.repeat(64),
    chats: () => Promise.resolve(chats),
    orchestrations: () => [],
    projectsDir,
    transcriptFile: (id) => Promise.resolve(join(projectsDir, 'slug', `${id}.jsonl`)),
    knownUploads: () => [],
    scanUploads: () => undefined,
    uploadsDir,
    reported: () => ({ costUsd: 1.5, models: [{ model: 'opus', costUsd: 1.5 }] }),
    audit: (row) => audits.push({ actor: row.actor, path: row.path }),
    now: () => NOW,
    ...extra,
  });
  return { source, projectsDir, uploadsDir, audits, chats, dirOf };
}

const line = (n: number): string => `${JSON.stringify({ type: 'user', uuid: `u${String(n)}`, message: { role: 'user', content: `line ${String(n)}` } })}\n`;

async function manifestOf(source: CopySource): Promise<DeviceCopyManifest> {
  const answer = await source.manifest(DEVICE);
  assert.equal(answer.status, 200);
  return answer.status === 200 ? answer.body : (null as never);
}

async function refused(work: () => Promise<unknown>, status: number, code: string): Promise<void> {
  await assert.rejects(work, (error: unknown) => error instanceof CopiesError && error.statusCode === status && error.code === code);
}

test('only another of my devices reads what this one serves: the owner, a chat and nobody are refused', async () => {
  const id = randomUUID();
  const { source, projectsDir } = rig([chat(id)]);
  writeFileSync(join(projectsDir, 'slug', `${id}.jsonl`), line(1));
  for (const actor of ['token:owner', 'local', `chat:${id}`, null, undefined, 'device:']) {
    await refused(() => source.manifest(actor), 403, 'copies.devices-only');
    await refused(() => source.piece(actor, id, `${id}.jsonl`, {}), 403, 'copies.devices-only');
    assert.throws(() => source.continuations(actor), (error: unknown) => error instanceof CopiesError && error.code === 'copies.devices-only');
  }
  assert.equal((await source.manifest(DEVICE)).status, 200);
});

test('the manifest lists the recent chats with their files, the main transcript first and up to its last newline, and the assistant without files', async () => {
  const id = randomUUID();
  const assistant = randomUUID();
  const old = randomUUID();
  const { source, projectsDir, dirOf } = rig([chat(id), chat(assistant, { claudioAssistant: { projectId: null, language: 'en' } }), chat(old, { updatedAt: iso(NOW - 31 * 24 * 3600_000) })]);
  const main = `${line(1)}${line(2)}`;
  writeFileSync(join(projectsDir, 'slug', `${id}.jsonl`), `${main}{"half":`);
  writeFileSync(join(projectsDir, 'slug', `${assistant}.jsonl`), line(1));
  mkdirSync(join(dirOf(id), 'subagents', 'workflows', 'run-1'), { recursive: true });
  mkdirSync(join(dirOf(id), 'tool-results'), { recursive: true });
  writeFileSync(join(dirOf(id), 'subagents', 'agent-1.jsonl'), line(3));
  writeFileSync(join(dirOf(id), 'subagents', 'workflows', 'run-1', 'agent-2.jsonl'), line(4));
  writeFileSync(join(dirOf(id), 'tool-results', 'toolu_1.txt'), 'output');
  // Names a manifest never carries, and a link it never follows
  writeFileSync(join(dirOf(id), 'tool-results', '.hidden'), 'x');
  writeFileSync(join(dirOf(id), 'tool-results', 'with space.txt'), 'x');
  symlinkSync('/etc/hostname', join(dirOf(id), 'tool-results', 'link.txt'));

  const manifest = await manifestOf(source);
  assert.equal(manifest.device, 'b'.repeat(64));
  assert.deepEqual(manifest.chats.map((c) => c.summary.id), [id, assistant], 'a chat quiet for over 30 days is not listed');
  const entry = manifest.chats[0];
  assert.equal(entry?.offer, 'offered');
  assert.deepEqual(entry?.summary.executions, [{ id: 'e2' }], 'the last execution only');
  assert.deepEqual(entry?.reported, { costUsd: 1.5, models: [{ model: 'opus', costUsd: 1.5 }] });
  assert.deepEqual(
    entry?.files.map((f) => [f.path, f.kind]),
    [
      [`${id}.jsonl`, 'transcript'],
      [`${id}/subagents/agent-1.jsonl`, 'subagent'],
      [`${id}/subagents/workflows/run-1/agent-2.jsonl`, 'subagent'],
      [`${id}/tool-results/toolu_1.txt`, 'tool-result'],
    ],
  );
  assert.equal(entry?.files[0]?.size, Buffer.byteLength(main), 'a half-written last line is not offered');
  const excluded = manifest.chats[1];
  assert.equal(excluded?.offer, 'excluded');
  assert.deepEqual(excluded?.files, []);
});

test('the manifest answers an ETag, and 304 while nothing changed', async () => {
  const id = randomUUID();
  let now = NOW;
  const { source, projectsDir } = rig([chat(id)], { now: () => now });
  writeFileSync(join(projectsDir, 'slug', `${id}.jsonl`), line(1));
  const first = await source.manifest(DEVICE);
  assert.equal(first.status, 200);
  assert.match(first.etag, /^"[\w-]+"$/);
  assert.equal((await source.manifest(DEVICE, first.etag)).status, 304);
  now += 10_000;
  appendFileSync(join(projectsDir, 'slug', `${id}.jsonl`), line(2));
  const moved = await source.manifest(DEVICE, first.etag);
  assert.equal(moved.status, 200, 'a transcript that grew changes the manifest');
  assert.notEqual(moved.etag, first.etag);
});

test('a main transcript over the per-chat cap is listed as too large, with no files', async () => {
  const id = randomUUID();
  const { source, projectsDir } = rig([chat(id)]);
  const file = join(projectsDir, 'slug', `${id}.jsonl`);
  // Sparse: the size without writing the bytes
  const fd = openSync(file, 'w');
  ftruncateSync(fd, CHAT_CAP_BYTES + 10);
  closeSync(fd);
  appendFileSync(file, '\n');
  const [entry] = (await manifestOf(source)).chats;
  assert.equal(entry?.offer, 'too-large');
  assert.deepEqual(entry?.files, []);
});

test('an origin that cannot read its transcripts folder answers 503, never an empty manifest', async () => {
  const { source, projectsDir } = rig([]);
  rmSync(projectsDir, { recursive: true });
  await refused(() => source.manifest(DEVICE), 503, 'copies.unavailable');
});

test('a name outside the pattern, of another chat or of no file of the chat now, is refused as not found', async () => {
  const id = randomUUID();
  const other = randomUUID();
  const { source, projectsDir, dirOf } = rig([chat(id), chat(other)]);
  writeFileSync(join(projectsDir, 'slug', `${id}.jsonl`), line(1));
  writeFileSync(join(projectsDir, 'slug', `${other}.jsonl`), line(1));
  mkdirSync(join(dirOf(id), 'tool-results'), { recursive: true });
  symlinkSync('/etc/hostname', join(dirOf(id), 'tool-results', 'link.txt'));
  for (const path of ['../../etc/passwd', `${id}/../${other}.jsonl`, `${id}/subagents/../../x`, `${id}/./subagents/a`, `${other}.jsonl`, `${id}/tool-results/link.txt`, `${id}/tool-results/missing.txt`, `uploads/${randomUUID()}/payload.png`, '/etc/passwd', '', `${id}.JSONL`]) {
    await refused(() => source.piece(DEVICE, id, path, {}), 404, 'copies.not-found');
  }
  await refused(() => source.piece(DEVICE, 'not-a-uuid', 'not-a-uuid.jsonl', {}), 404, 'copies.not-found');
  await refused(() => source.piece(DEVICE, id, `${id}.jsonl`, { range: 'bytes=0-10' }), 416, 'copies.bad-range');
});

test('a piece goes on from the offset when check matches (206), and starts again from byte 0 when it does not (200)', async () => {
  const id = randomUUID();
  const { source, projectsDir, audits } = rig([chat(id)]);
  const file = join(projectsDir, 'slug', `${id}.jsonl`);
  writeFileSync(file, `${line(1)}${line(2)}`);
  const first = await source.piece(DEVICE, id, `${id}.jsonl`, {});
  assert.equal(first.status, 200);
  assert.equal(first.bytes.toString(), `${line(1)}${line(2)}`);
  assert.deepEqual(audits, [{ actor: DEVICE, path: `/api/device-copies/chats/${id}/file` }], 'one audit row when a device starts copying a chat');

  appendFileSync(file, line(3));
  const on = await source.piece(DEVICE, id, `${id}.jsonl`, { range: `bytes=${String(first.end)}-`, check: copyCheck(first.bytes) });
  assert.equal(on.status, 206);
  assert.equal(on.start, first.end);
  assert.equal(on.bytes.toString(), line(3));
  assert.equal(on.total, Buffer.byteLength(`${line(1)}${line(2)}${line(3)}`));
  assert.equal(audits.length, 1, 'a piece past byte 0 is not audited');

  // Nothing new: an empty 206 at the end
  const idle = await source.piece(DEVICE, id, `${id}.jsonl`, { range: `bytes=${String(on.end)}-`, check: copyCheck(Buffer.concat([first.bytes, on.bytes])) });
  assert.equal(idle.status, 206);
  assert.equal(idle.bytes.length, 0);

  // The file was rewritten under the copy: what it holds no longer matches
  writeFileSync(file, `${line(9)}${line(8)}${line(7)}`);
  const again = await source.piece(DEVICE, id, `${id}.jsonl`, { range: `bytes=${String(on.end)}-`, check: copyCheck(Buffer.concat([first.bytes, on.bytes])) });
  assert.equal(again.status, 200);
  assert.equal(again.start, 0);
  assert.equal(again.bytes.toString(), `${line(9)}${line(8)}${line(7)}`);
  const wrong = await source.piece(DEVICE, id, `${id}.jsonl`, { range: 'bytes=5-', check: createHash('sha256').update('nope').digest('hex') });
  assert.equal(wrong.status, 200);
  const missing = await source.piece(DEVICE, id, `${id}.jsonl`, { range: 'bytes=5-' });
  assert.equal(missing.status, 200, 'an offset past 0 with no check starts again');
});

test('the first piece a device takes of a chat is audited, whatever the file or the offset, and only once', async () => {
  const id = randomUUID();
  const second = randomUUID();
  const { source, projectsDir, audits, dirOf } = rig([chat(id), chat(second)]);
  writeFileSync(join(projectsDir, 'slug', `${id}.jsonl`), `${line(1)}${line(2)}`);
  writeFileSync(join(projectsDir, 'slug', `${second}.jsonl`), line(1));
  mkdirSync(join(dirOf(second), 'tool-results'), { recursive: true });
  writeFileSync(join(dirOf(second), 'tool-results', 'out.txt'), 'result');
  // From byte 1, with a check that does not match: still the copy's first piece of that chat
  await source.piece(DEVICE, id, `${id}.jsonl`, { range: 'bytes=1-' });
  await source.piece(DEVICE, id, `${id}.jsonl`, {});
  // A sidecar first
  await source.piece(DEVICE, second, `${second}/tool-results/out.txt`, {});
  await source.piece(DEVICE, second, `${second}.jsonl`, {});
  const other = `device:${'c'.repeat(64)}`;
  await source.piece(other, id, `${id}.jsonl`, { range: 'bytes=1-' });
  assert.deepEqual(
    audits.map((a) => [a.actor, a.path]),
    [
      [DEVICE, `/api/device-copies/chats/${id}/file`],
      [DEVICE, `/api/device-copies/chats/${second}/file`],
      [other, `/api/device-copies/chats/${id}/file`],
    ],
  );
});

test('names nobody offered are refused without a manifest built for each one', async () => {
  const id = randomUUID();
  let builds = 0;
  const { source, projectsDir } = rig([chat(id)], { chats: () => (builds++, Promise.resolve([chat(id)])) });
  writeFileSync(join(projectsDir, 'slug', `${id}.jsonl`), line(1));
  await manifestOf(source);
  for (let n = 0; n < 20; n++) await refused(() => source.piece(DEVICE, id, `${id}/tool-results/r${String(n)}.txt`, {}), 404, 'copies.not-found');
  assert.equal(builds, 1);
});

test('a .jsonl piece never ends in half a line, and the rest of that line comes once it is written', async () => {
  const id = randomUUID();
  const { source, projectsDir } = rig([chat(id)]);
  const file = join(projectsDir, 'slug', `${id}.jsonl`);
  writeFileSync(file, `${line(1)}{"type":"assist`);
  const first = await source.piece(DEVICE, id, `${id}.jsonl`, {});
  assert.equal(first.bytes.toString(), line(1));
  assert.equal(first.total, Buffer.byteLength(line(1)));
  appendFileSync(file, 'ant"}\n');
  const rest = await source.piece(DEVICE, id, `${id}.jsonl`, { range: `bytes=${String(first.end)}-`, check: copyCheck(first.bytes) });
  assert.equal(rest.status, 206);
  assert.equal(rest.bytes.toString(), '{"type":"assistant"}\n');
});

test('a piece is at most 1 MiB and ends at the last newline inside it; a line longer than a piece goes in pieces', async () => {
  const id = randomUUID();
  const { source, projectsDir } = rig([chat(id)]);
  const file = join(projectsDir, 'slug', `${id}.jsonl`);
  const short = `${'x'.repeat(1000)}\n`;
  const long = `${'y'.repeat(PIECE_BYTES + 100)}\n`;
  writeFileSync(file, `${short.repeat(600)}${long}`);
  const first = await source.piece(DEVICE, id, `${id}.jsonl`, {});
  assert.equal(first.end, short.length * 600, 'the long line does not fit: the piece stops before it');
  const second = await source.piece(DEVICE, id, `${id}.jsonl`, { range: `bytes=${String(first.end)}-`, check: copyCheck(first.bytes) });
  assert.equal(second.bytes.length, PIECE_BYTES);
  const third = await source.piece(DEVICE, id, `${id}.jsonl`, { range: `bytes=${String(second.end)}-`, check: copyCheck(second.bytes) });
  assert.equal(third.end, Buffer.byteLength(`${short.repeat(600)}${long}`));
});

test('an upload the chat attached is offered, with its metadata, and one it did not is refused', async () => {
  const id = randomUUID();
  const upload = randomUUID();
  const { source, projectsDir, uploadsDir } = rig([chat(id)], { knownUploads: () => [upload] });
  writeFileSync(join(projectsDir, 'slug', `${id}.jsonl`), line(1));
  mkdirSync(join(uploadsDir, upload));
  writeFileSync(join(uploadsDir, upload, 'payload.png'), 'png');
  writeFileSync(join(uploadsDir, upload, 'meta.json'), '{}');
  const [entry] = (await manifestOf(source)).chats;
  assert.deepEqual(entry?.files.filter((f) => f.kind === 'upload').map((f) => f.path), [`uploads/${upload}/meta.json`, `uploads/${upload}/payload.png`]);
  assert.equal((await source.piece(DEVICE, id, `uploads/${upload}/payload.png`, {})).bytes.toString(), 'png');
  const stranger = randomUUID();
  mkdirSync(join(uploadsDir, stranger));
  writeFileSync(join(uploadsDir, stranger, 'payload.png'), 'secret');
  await refused(() => source.piece(DEVICE, id, `uploads/${stranger}/payload.png`, {}), 404, 'copies.not-found');
});

test('continuations served are this device\'s started ones of the last 90 days, ids and times only', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const store = new DeviceCopyStore(db);
  const self = 'b'.repeat(64);
  const { source } = rig([], { store, self: () => self });
  store.putContinuation({ byDevice: self, chatId: 'new-1', sourceDevice: 'c'.repeat(64), sourceChat: 'old-1', state: 'started', stagedPath: null, at: iso(NOW - 3600_000) });
  store.putContinuation({ byDevice: self, chatId: 'new-2', sourceDevice: 'c'.repeat(64), sourceChat: 'old-2', state: 'staging', stagedPath: '/x', at: iso(NOW - 3600_000) });
  store.putContinuation({ byDevice: self, chatId: 'new-3', sourceDevice: 'c'.repeat(64), sourceChat: 'old-3', state: 'started', stagedPath: null, at: iso(NOW - 91 * 24 * 3600_000) });
  store.putContinuation({ byDevice: 'c'.repeat(64), chatId: 'theirs', sourceDevice: self, sourceChat: 'mine', state: 'started', stagedPath: null, at: iso(NOW) });
  assert.deepEqual(source.continuations(DEVICE), [{ byDevice: self, chatId: 'new-1', sourceDevice: 'c'.repeat(64), sourceChat: 'old-1', at: iso(NOW - 3600_000) }]);
});

test('the manifest lists only what the chat list shows by default: housekeeping, /v1 chats and workers are asked for by nobody', async () => {
  const asked: unknown[] = [];
  const root = mkdtempSync(join(scratch, 'deps-'));
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const deps = {
    config: { dataDir: root, projectsDir: join(root, 'projects') },
    db: { connection: db, chatUploadsScanned: () => true, chatUploads: () => [] },
    kind: () => 'laptop',
    mesh: { status: { identity: { deviceId: 'b'.repeat(64) } } },
    authMode: () => 'token',
    chats: {
      page: (filter: unknown) => {
        asked.push(filter);
        return Promise.resolve({ chats: [], total: 0, next: null });
      },
    },
    uploads: { dir: join(root, 'uploads') },
    chatUploads: { of: () => Promise.resolve([]) },
    orchestrations: (): OrchestrationSummary[] => [],
    transcriptFile: () => Promise.resolve(null),
    audit: () => undefined,
    log: () => undefined,
  } as unknown as DeviceCopiesDeps;
  mkdirSync(join(root, 'projects'));
  const copies = new DeviceCopies(deps);
  assert.equal((await copies.source.manifest(DEVICE)).status, 200);
  assert.deepEqual(asked, [{ origins: ['claudio', 'external'], limit: 300 }]);
});
