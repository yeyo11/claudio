import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test, { after } from 'node:test';
import type { AuthMode, ChatSummary, DeviceCopyChat, MyDevice, OrchestrationSummary } from '@claudio/shared';
import type { MeshServiceEvent } from '../src/mesh/index.ts';
import { API_VERSION } from '@claudio/shared';
import { migrate, type Db } from '../src/db.ts';
import { loadConfig } from '../src/paths.ts';
import { MeshError } from '../src/mesh/protocol.ts';
import type { MeshHost } from '../src/mesh-host.ts';
import { CHAT_CAP_BYTES, CopiesError, CopyPuller, CopySource, DeviceCopies, DeviceCopyStore, GitFacts, COPIES_CAP_BYTES, MANIFEST_CHATS, MANIFEST_FILES_PER_CHAT, MANIFEST_ORCHESTRATIONS, MANIFEST_STRING_MAX, PIECE_BYTES, manifestFrom, type DeviceCopiesDeps } from '../src/copies/index.ts';

/*
 * The puller, the housekeeping and the reader (docs/plans/chats-across-devices.md, D2, D3, D5): this
 * device (A) pulls from a real origin (B's `CopySource` over a real transcripts folder) through a fake
 * gateway that hands each request to B as `device:<A>`, as the daemons do. What is checked is what
 * lands on A's disk and rows: the offset, a rewrite, a cut round, the idle cost, the caps, the age and
 * deletion rules, a low disk, both sides of a revocation and auth mode `none`.
 */

const scratch = mkdtempSync(join(tmpdir(), 'copies-puller-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number): string => new Date(ms).toISOString();

const line = (n: number, text = `line ${String(n)}`): string => `${JSON.stringify({ type: 'user', uuid: `u${String(n)}`, timestamp: '2026-12-20T10:00:00.000Z', cwd: '/work', message: { role: 'user', content: text } })}\n`;

/** One answer of the fake gateway, as a `ForwardResponse` */
interface FakeAnswer {
  device: string;
  deviceName: string;
  via: null;
  slow: boolean;
  status: number;
  headers: Record<string, string>;
  body: Readable;
}

/**
 * What an origin does with one request before its `CopySource` sees it: an answer of its own (a liar,
 * a core that froze), or null to let the source answer
 */
type Intercept = (url: URL, headers: Record<string, string>, signal: AbortSignal | undefined) => Promise<FakeAnswer> | null;

/** One of my other devices, with its own transcripts folder and chat list behind a real `CopySource` */
interface Origin {
  id: string;
  name: string;
  source: CopySource;
  originDir: string;
  chats: ChatSummary[];
  online: boolean;
  intercept: Intercept | null;
  transcript(id: string): string;
}

interface Rig {
  copies: DeviceCopies;
  /** B's transcripts folder, one project */
  originDir: string;
  chats: ChatSummary[];
  /** Requests B got, as `<path>` */
  asked: string[];
  clock: { now: number };
  mesh: { online: boolean; failAfter: number | null; revoked: boolean; via: 'relay' | 'direct' | null };
  auth: { mode: AuthMode };
  db: DatabaseSync;
  b: Origin;
  /** Another origin, C, listed and pulled beside B */
  addOrigin(id: string, name: string): Origin;
  /** Hands the puller a mesh event, as the daemon would */
  emit(event: MeshServiceEvent): void;
  transcript(id: string): string;
  copyOf(id: string, device?: string): string;
}

function chat(id: string, updatedAt: number, fields: Partial<ChatSummary> = {}): ChatSummary {
  return { id, provider: 'claude-code', title: id, cwd: '/work', state: 'working', startedAt: iso(updatedAt - 60_000), updatedAt: iso(updatedAt), executions: [], claudioAssistant: null, policy: null, ...fields } as unknown as ChatSummary;
}

const answer = (device: string, status: number, headers: Record<string, string>, body: Buffer | string | Readable): FakeAnswer => ({ device, deviceName: device.slice(0, 1), via: null, slow: false, status, headers, body: body instanceof Readable ? body : Readable.from([Buffer.from(body)]) });

/** A body that never ends: a core that froze after its head */
const hangingBody = (): Readable => new Readable({ read: () => undefined });

function rig(): Rig {
  const root = mkdtempSync(join(scratch, 'rig-'));
  const clock = { now: Date.parse('2026-12-20T12:00:00Z') };
  const asked: string[] = [];
  const mesh = { online: true, failAfter: null as number | null, revoked: false, via: null as 'relay' | 'direct' | null };
  const origins = new Map<string, Origin>();
  const handlers: Array<(event: MeshServiceEvent) => void> = [];

  const addOrigin = (id: string, name: string): Origin => {
    const originDir = join(root, `origin-${name}`, 'projects', 'slug');
    mkdirSync(originDir, { recursive: true });
    const chats: ChatSummary[] = [];
    const originDb = new DatabaseSync(':memory:');
    migrate(originDb);
    const source = new CopySource({
      store: new DeviceCopyStore(originDb),
      git: new GitFacts(() => Promise.reject(new Error('not a repository')), () => clock.now),
      self: () => id,
      chats: () => Promise.resolve(chats),
      orchestrations: () => [{ id: 'orch-1', createdAt: iso(clock.now - 1000), status: 'running' } as unknown as OrchestrationSummary],
      projectsDir: join(root, `origin-${name}`, 'projects'),
      transcriptFile: (chatId) => Promise.resolve(join(originDir, `${chatId}.jsonl`)),
      knownUploads: () => [],
      scanUploads: () => undefined,
      uploadsDir: join(root, `origin-${name}`, 'uploads'),
      reported: () => null,
      audit: () => undefined,
      now: () => clock.now,
    });
    const origin: Origin = { id, name, source, originDir, chats, online: true, intercept: null, transcript: (chatId) => join(originDir, `${chatId}.jsonl`) };
    origins.set(id, origin);
    return origin;
  };
  const b = addOrigin(B, 'B');

  const fakeMesh = {
    get status() {
      return { identity: { state: mesh.revoked ? 'revoked' : 'enrolled', deviceId: A, deviceName: 'A' } };
    },
    onEvent: (handler: (event: MeshServiceEvent) => void) => {
      handlers.push(handler);
      return () => void handlers.splice(handlers.indexOf(handler), 1);
    },
    myDevices: (): Promise<MyDevice[]> =>
      Promise.resolve([
        { device: A, name: 'A', self: true, online: true, sinceMs: null, lastSeenMs: null, rttMs: null, apiVersion: { current: API_VERSION, min: API_VERSION }, serves: true, fit: 'ok', kind: null },
        ...[...origins.values()].map((o): MyDevice => {
          const online = o.id === B ? mesh.online : o.online;
          return { device: o.id, name: o.name, self: false, online, sinceMs: 1, lastSeenMs: clock.now, rttMs: 1, via: mesh.via, apiVersion: online ? { current: API_VERSION, min: API_VERSION } : null, serves: online, fit: online ? 'ok' : 'unknown', kind: 'laptop' };
        }),
      ]),
    forwardClient: () => ({
      request: async (device: string, init: { path: string; headers?: Record<string, string>; signal?: AbortSignal }) => {
        const origin = origins.get(device);
        assert.ok(origin, `a request to a device the rig does not know: ${device}`);
        if (device === B) {
          if (!mesh.online) throw new MeshError('device-offline', 'B is offline');
          if (mesh.failAfter !== null && asked.length >= mesh.failAfter) {
            mesh.online = false;
            throw new MeshError('device-offline', 'B went away');
          }
          asked.push(init.path);
        } else if (!origin.online) throw new MeshError('device-offline', `${origin.name} is offline`);
        const url = new URL(init.path, 'http://origin');
        const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
        const own = origin.intercept?.(url, headers, init.signal);
        if (own) return own;
        try {
          if (url.pathname === '/api/device-copies/manifest') {
            const got = await origin.source.manifest(`device:${A}`, headers['if-none-match']);
            return got.status === 304 ? answer(device, 304, { etag: got.etag }, '') : answer(device, 200, { etag: got.etag, 'content-type': 'application/json' }, JSON.stringify(got.body));
          }
          const file = /^\/api\/device-copies\/chats\/([^/]+)\/file$/.exec(url.pathname);
          if (file?.[1]) {
            const piece = await origin.source.piece(`device:${A}`, decodeURIComponent(file[1]), url.searchParams.get('path') ?? '', { check: url.searchParams.get('check') ?? undefined, range: headers.range });
            const range = piece.end > piece.start ? `bytes ${String(piece.start)}-${String(piece.end - 1)}/${String(piece.total)}` : `bytes */${String(piece.total)}`;
            return answer(device, piece.status, { 'content-range': range }, piece.bytes);
          }
          return answer(device, 404, {}, JSON.stringify({ code: 'not-found' }));
        } catch (error) {
          if (error instanceof CopiesError) return answer(device, error.statusCode, {}, JSON.stringify({ error: error.message, code: error.code }));
          throw error;
        }
      },
    }),
  };

  const config = loadConfig({ CLAUDE_BIN: '/nonexistent/claude', CLAUDE_CONFIG_DIR: join(root, 'here', 'claude'), CLAUDIO_WORKSPACE_DIR: join(root, 'here', 'workspace'), CLAUDIO_DATA_DIR: join(root, 'here', 'data') });
  mkdirSync(config.dataDir, { recursive: true });
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const auth = { mode: 'token' as AuthMode };
  const deps = {
    config,
    db: { connection: db } as unknown as Db,
    kind: () => 'laptop',
    mesh: fakeMesh as unknown as MeshHost,
    authMode: () => auth.mode,
    uploads: { dir: join(root, 'here', 'uploads') },
    orchestrations: () => [],
    transcriptFile: () => Promise.resolve(null),
    audit: () => undefined,
    log: () => undefined,
    now: () => clock.now,
  } as unknown as DeviceCopiesDeps;
  const copies = new DeviceCopies(deps);
  // The machine's own free space must not decide these tests; the floor has its own below
  (copies.puller as unknown as { freeBytes: () => Promise<number | null> }).freeBytes = () => Promise.resolve(100 * 1024 ** 3);
  return {
    copies,
    originDir: b.originDir,
    chats: b.chats,
    asked,
    clock,
    mesh,
    auth,
    db,
    b,
    addOrigin,
    emit: (event) => {
      for (const handler of [...handlers]) handler(event);
    },
    transcript: (id) => b.transcript(id),
    copyOf: (id, device = B) => copies.context.copyPath(device, `${id}.jsonl`),
  };
}

/** Sets the puller's deadlines, which a test reaches in milliseconds rather than minutes */
function deadlines(copies: DeviceCopies, times: { requestMs?: number; budgetMs?: number }): void {
  const puller = copies.puller as unknown as { requestTimeoutMs: number; deviceBudgetMs: number };
  if (times.requestMs !== undefined) puller.requestTimeoutMs = times.requestMs;
  if (times.budgetMs !== undefined) puller.deviceBudgetMs = times.budgetMs;
}

async function until<T>(read: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('a round lists the origin chats, copies each transcript whole, and the copy reads as a read-only chat', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), `${line(1, 'Fix the login')}${line(2)}`);
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();

  const rows = r.copies.store.chats({ device: B });
  assert.deepEqual(rows.map((row) => [row.chatId, row.copyState]), [[id, 'whole']]);
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), readFileSync(r.transcript(id), 'utf8'));
  assert.equal(statSync(r.copyOf(id)).mode & 0o777, 0o600);
  assert.equal(statSync(r.copies.context.deviceDir(B)).mode & 0o777, 0o700);
  assert.equal(r.copies.store.orchestrations({ device: B }).length, 1);
  assert.equal(r.copies.store.pull(B)?.name, 'B');

  const detail = await r.copies.reader.chat(B, id);
  assert.equal(detail.total, 2);
  assert.equal(detail.chat.alive, false);
  assert.equal(detail.chat.state, 'idle');
  assert.equal(detail.chat.execution, null);
  assert.equal(detail.chat.control.mode, 'readOnly');
  assert.equal(detail.stream, null);
  const found = await r.copies.reader.search(B, id, 'login');
  assert.ok(found.hits.length > 0);
  assert.equal(r.copies.reader.orchestration(B, 'orch-1').id, 'orch-1');
  await assert.rejects(r.copies.reader.chat(B, randomUUID()), (e: unknown) => e instanceof CopiesError && e.statusCode === 404);
});

test('a chat whose transcript the origin can no longer give is listed with no copy, not as whole', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1, 'Fix the login'));
  r.chats.push(chat(id, r.clock.now - 60_000));
  r.b.intercept = (url) => (url.pathname.endsWith('/file') ? Promise.resolve(answer(B, 404, {}, JSON.stringify({ code: 'copies.not-found' }))) : null);
  await r.copies.puller.round();
  assert.deepEqual(r.copies.store.chats({ device: B }).map((row) => [row.chatId, row.copyState]), [[id, 'none']]);
});

test('a chat that grows is fetched from the copy offset with its check, and an idle origin costs one request', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  const before = readFileSync(r.copyOf(id)).length;

  appendFileSync(r.transcript(id), `${line(2)}{"half":`);
  r.chats[0] = chat(id, r.clock.now - 30_000);
  r.asked.length = 0;
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(r.asked.length, 2, r.asked.join('\n'));
  assert.match(r.asked[1] ?? '', /check=[0-9a-f]{64}/);
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), `${line(1)}${line(2)}`, 'appended from the offset, never half a line');
  assert.ok(readFileSync(r.copyOf(id)).length > before);

  r.asked.length = 0;
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.deepEqual(r.asked, ['/api/device-copies/manifest'], 'one small request while nothing moves');
});

test('a transcript the origin rewrote is fetched again from byte 0 and replaces the copy whole', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), `${line(1)}${line(2)}${line(3)}`);
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  writeFileSync(r.transcript(id), `${line(1, 'rewritten')}${line(2)}${line(3)}${line(4)}`);
  r.chats[0] = chat(id, r.clock.now - 10_000);
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), readFileSync(r.transcript(id), 'utf8'));
  assert.equal(existsSync(`${r.copyOf(id)}.part`), false);
  assert.equal(r.copies.store.chat(B, id)?.copyState, 'whole');
});

test('a round cut by the device going off leaves a copy behind that ends on a whole line, and the next round finishes it', async () => {
  const r = rig();
  const id = randomUUID();
  const big = 'x'.repeat(200 * 1024);
  let text = '';
  for (let n = 0; n < 14; n++) text += line(n, big);
  writeFileSync(r.transcript(id), text);
  assert.ok(text.length > 2 * PIECE_BYTES);
  r.chats.push(chat(id, r.clock.now - 60_000));
  // The manifest and one piece, then B goes off
  r.mesh.failAfter = 2;
  await r.copies.puller.round();
  const row = r.copies.store.chat(B, id);
  assert.equal(row?.copyState, 'behind');
  const held = readFileSync(r.copyOf(id), 'utf8');
  assert.ok(held.length > 0 && held.length < text.length);
  assert.ok(held.endsWith('\n'), 'the copy ends on a whole line');
  assert.equal((await r.copies.reader.chat(B, id)).total, held.split('\n').length - 1, 'a copy behind still reads');

  r.mesh.online = true;
  r.mesh.failAfter = null;
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), text);
  assert.equal(r.copies.store.chat(B, id)?.copyState, 'whole');
});

test('subagents travel with their chat and read as ended', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  mkdirSync(join(r.originDir, id, 'subagents'), { recursive: true });
  writeFileSync(join(r.originDir, id, 'subagents', 'agent-abc123.jsonl'), `${JSON.stringify({ type: 'user', uuid: 's1', isSidechain: true, timestamp: '2026-12-20T10:00:00.000Z', message: { role: 'user', content: 'look around' } })}\n`);
  writeFileSync(join(r.originDir, id, 'subagents', 'agent-abc123.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'look around', toolUseId: 'tu1' }));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  const transcript = await r.copies.reader.subagent(B, id, 'abc123');
  assert.equal(transcript.entries.length, 1);
  assert.notEqual(transcript.status, 'running');
  await assert.rejects(r.copies.reader.subagent(B, id, '../x'), (e: unknown) => e instanceof CopiesError && e.statusCode === 400);
});

test('a chat the origin stops listing is hidden at once and its files and row go a day later', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  r.chats.length = 0;
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(r.copies.store.chats({ device: B }).length, 0, 'hidden at once');
  assert.ok(existsSync(r.copyOf(id)), 'the files stay through the grace');
  await assert.rejects(r.copies.reader.chat(B, id), (e: unknown) => e instanceof CopiesError && e.code === 'copies.not-found');

  r.mesh.online = false;
  r.clock.now += DAY + 1000;
  await r.copies.puller.round();
  assert.equal(r.copies.store.chat(B, id), null);
  assert.equal(existsSync(r.copyOf(id)), false);
});

test('a chat whose last activity is over 30 days old goes, files and row, even while its device is off', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  r.mesh.online = false;
  r.clock.now += 31 * DAY;
  await r.copies.puller.round();
  assert.equal(r.copies.store.chat(B, id), null);
  assert.equal(existsSync(r.copyOf(id)), false);
  assert.equal(r.copies.store.orchestrations({ device: B, missing: true }).length, 0);
});

test('past the cap of all copies the least recently active chats lose their files and stay listed as evicted', async () => {
  const r = rig();
  const store = r.copies.store;
  const newer = randomUUID();
  const older = randomUUID();
  const entry = (id: string, at: number, size: number): DeviceCopyChat => ({ summary: chat(id, at), reported: null, git: null, offer: 'offered', files: [{ path: `${id}.jsonl`, kind: 'transcript', size, mtimeMs: at }] });
  // Sizes as a manifest says them; only the older chat's file is here, as if copied before the newer one grew
  store.applyManifest(B, { device: B, chats: [entry(newer, r.clock.now - 1000, COPIES_CAP_BYTES - 10), entry(older, r.clock.now - 5000, 100)], orchestrations: [] }, iso(r.clock.now));
  mkdirSync(join(r.copyOf(older), '..'), { recursive: true });
  writeFileSync(r.copyOf(older), line(1));
  store.setCopy(B, older, { state: 'whole', bytes: 100 });
  r.mesh.online = false;
  await r.copies.puller.round();
  assert.equal(store.chat(B, older)?.copyState, 'evicted');
  assert.equal(store.chat(B, older)?.bytes, 0);
  assert.equal(existsSync(r.copyOf(older)), false);
  assert.equal(store.chats({ device: B }).length, 2, 'both stay listed');
});

test('under the free-disk floor the lists are pulled and nothing is copied', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  class LowDisk extends CopyPuller {
    protected override freeBytes(): Promise<number | null> {
      return Promise.resolve(1024);
    }
  }
  await new LowDisk(r.copies.context).round();
  assert.equal(r.copies.store.chat(B, id)?.copyState, 'none');
  assert.equal(existsSync(r.copyOf(id)), false);
  assert.equal((await r.copies.view()).devices[0]?.chats, 1);
});

test('with keep off the lists go on, no file is kept, and nothing reads', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  await r.copies.settings.update({ keep: false });
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(r.copies.store.chat(B, id)?.copyState, 'none');
  assert.equal(existsSync(r.copyOf(id)), false);
  await assert.rejects(r.copies.reader.chat(B, id), (e: unknown) => e instanceof CopiesError && e.code === 'copies.not-kept');
});

test('under auth mode none nothing is pulled', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  r.auth.mode = 'none';
  await r.copies.puller.round();
  assert.deepEqual(r.asked, []);
  assert.equal(r.copies.store.devices().length, 0);
});

test('a device behind a relay is pulled every 5 minutes, not every round', async () => {
  const r = rig();
  r.mesh.via = 'relay';
  await r.copies.puller.round();
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(r.asked.length, 1);
  r.clock.now += 5 * 60_000;
  await r.copies.puller.round();
  assert.equal(r.asked.length, 2);
});

test('revoked, both sides: a device deleted from the list loses its copies here; a device itself revoked drops every copy', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  r.mesh.online = false;
  // A revoked device keeps its copies here until the person deletes it from the list
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.ok(existsSync(r.copyOf(id)));
  r.db.prepare('INSERT INTO mesh_forgotten_devices (device, forgotten_at) VALUES (?, ?)').run(B, iso(r.clock.now));
  await r.copies.puller.round();
  assert.deepEqual(r.copies.store.devices(), []);
  assert.equal(existsSync(r.copies.context.deviceDir(B)), false);

  const s = rig();
  writeFileSync(s.transcript(id), line(1));
  s.chats.push(chat(id, s.clock.now - 60_000));
  await s.copies.puller.round();
  s.mesh.revoked = true;
  await s.copies.puller.round();
  assert.deepEqual(s.copies.store.devices(), []);
  assert.equal(existsSync(s.copies.context.dir), false);
});

test("a manifest is held to what this device takes: another device's is refused, and files not of their chat are left out", () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const id = randomUUID();
  const other = randomUUID();
  assert.throws(() => manifestFrom({ device: A, chats: [], orchestrations: [] }, B, now));
  const manifest = manifestFrom(
    {
      device: B,
      chats: [
        { summary: chat(id, now - 1000), offer: 'offered', files: [{ path: `${id}.jsonl`, kind: 'transcript', size: 10, mtimeMs: 1 }, { path: `${other}.jsonl`, kind: 'transcript', size: 10, mtimeMs: 1 }, { path: '../../etc/passwd', kind: 'transcript', size: 1, mtimeMs: 1 }, { path: `${id}/subagents/agent-a.jsonl`, kind: 'subagent', size: -1, mtimeMs: 1 }] },
        { summary: chat('not-a-uuid', now - 1000), offer: 'offered', files: [] },
      ],
      orchestrations: [{ id: 'o', createdAt: iso(0), status: 'done' }, { nope: true }],
    },
    B,
    now,
  );
  assert.deepEqual(manifest.chats.map((c) => [c.summary.id, c.files.map((f) => f.path)]), [[id, [`${id}.jsonl`]]]);
  assert.equal(manifest.orchestrations.length, 1);
});

test('a summary of another device is held to the shape the reader and the lists read: one that would throw is dropped, the missing parts get their empty values', async () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const good = randomUUID();
  const entry = (summary: unknown): unknown => ({ summary, offer: 'offered', files: [] });
  const base = chat(good, now - 1000) as unknown as Record<string, unknown>;
  const bad = (fields: Record<string, unknown>): unknown => entry({ ...base, id: randomUUID(), ...fields });
  const manifest = manifestFrom(
    {
      device: B,
      chats: [
        entry(base),
        bad({ executions: 'none' }),
        bad({ executions: [{ endedAt: 5 }] }),
        bad({ title: 42 }),
        bad({ state: 'flying' }),
        bad({ cost: { usd: 'free' } }),
        bad({ control: 'interactive' }),
        bad({ project: 'mine' }),
        bad({ context: { used: 'all' } }),
        bad({ updatedAt: 7 }),
        entry(null),
      ],
      orchestrations: [],
    },
    B,
    now,
  );
  assert.deepEqual(manifest.chats.map((c) => c.summary.id), [good]);
  const kept = manifest.chats[0]?.summary;
  assert.deepEqual([kept?.messageCount, kept?.cost.usd, kept?.control.mode, kept?.project, kept?.model], [0, null, 'readOnly', null, null]);

  // Stored and read back, the kept one reads; the dropped ones are in no list
  const r = rig();
  writeFileSync(r.transcript(good), line(1));
  r.chats.push(chat(good, now - 1000));
  // The origin's own manifest, with one entry that would make a read throw
  r.b.intercept = (url) =>
    url.pathname === '/api/device-copies/manifest'
      ? (async () => {
          const got = await r.b.source.manifest(`device:${A}`);
          assert.equal(got.status, 200);
          const body = got.status === 200 ? got.body : null;
          return answer(B, 200, { etag: '"m"' }, JSON.stringify({ ...body, chats: [...(body?.chats ?? []), bad({ executions: 'none' })] }));
        })()
      : null;
  await r.copies.puller.round();
  assert.deepEqual(r.copies.store.chats({ device: B }).map((c) => c.chatId), [good]);
  assert.equal((await r.copies.reader.chat(B, good)).chat.id, good);
});

test('every string of a manifest is bounded, and a subpath of slashes costs one pass', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const id = randomUUID();
  const slashes = `${'/'.repeat(100_000)}a`;
  const started = Date.now();
  const manifest = manifestFrom(
    {
      device: B,
      chats: [
        {
          summary: chat(id, now - 1000, { title: 'x'.repeat(100_000), cwd: slashes }),
          offer: 'offered',
          files: [],
          git: { remote: 'r'.repeat(100_000), subpath: slashes, branch: 'b'.repeat(100_000), head: null, pushedHead: null, unpushed: 1, changed: 1, paths: ['p'.repeat(100_000), 'ok'], atMs: now },
        },
      ],
      orchestrations: [],
    },
    B,
    now,
  );
  assert.ok(Date.now() - started < 1000, 'bounded in one pass');
  const [kept] = manifest.chats;
  assert.equal(kept?.summary.title.length, MANIFEST_STRING_MAX);
  assert.equal(kept?.summary.cwd.length, MANIFEST_STRING_MAX);
  assert.deepEqual([kept?.git?.remote, kept?.git?.subpath, kept?.git?.branch, kept?.git?.paths], [null, '', null, ['ok']]);
});

test('a manifest is cut at the chats and orchestrations an origin lists, and at the files one chat lists', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const chats = Array.from({ length: MANIFEST_CHATS + 100 }, () => {
    const id = randomUUID();
    return { summary: chat(id, now - 1000), offer: 'offered', files: [] as unknown[] };
  });
  const first = chats[0];
  assert.ok(first);
  const id = first.summary.id;
  first.files = Array.from({ length: MANIFEST_FILES_PER_CHAT + 500 }, (_, n) => ({ path: `${id}/tool-results/r${String(n)}.txt`, kind: 'tool-result', size: 0, mtimeMs: 1 }));
  const orchestrations = Array.from({ length: MANIFEST_ORCHESTRATIONS + 30 }, (_, n) => ({ id: `o${String(n)}`, createdAt: iso(now - n), status: 'done' }));
  const manifest = manifestFrom({ device: B, chats, orchestrations }, B, now);
  assert.equal(manifest.chats.length, MANIFEST_CHATS);
  assert.equal(manifest.orchestrations.length, MANIFEST_ORCHESTRATIONS);
  assert.equal(manifest.chats[0]?.files.length, MANIFEST_FILES_PER_CHAT);
});

test("a device that lies about its times and sizes cannot push out another device's copies, and its rows age like any other", async () => {
  const r = rig();
  const c = r.addOrigin(C, 'C');
  const kept = randomUUID();
  writeFileSync(c.transcript(kept), line(1));
  // C's chat is three days old: by its own time it would rank after every chat B claims
  c.chats.push(chat(kept, r.clock.now - 3 * DAY));
  r.mesh.online = false;
  await r.copies.puller.round();
  assert.equal(r.copies.store.chat(C, kept)?.copyState, 'whole');

  // B lists 300 chats from the year 9999, each declaring the per-chat cap, and serves none of them
  const flood = JSON.stringify({
    device: B,
    chats: Array.from({ length: 300 }, () => {
      const id = randomUUID();
      return { summary: chat(id, Date.parse('9999-01-01T00:00:00Z')), reported: null, git: null, offer: 'offered', files: [{ path: `${id}.jsonl`, kind: 'transcript', size: CHAT_CAP_BYTES, mtimeMs: 1 }] };
    }),
    orchestrations: [{ id: 'o', createdAt: '9999-01-01T00:00:00.000Z', status: 'running' }],
  });
  r.b.intercept = (url) => Promise.resolve(url.pathname === '/api/device-copies/manifest' ? answer(B, 200, { etag: '"flood"' }, flood) : answer(B, 404, {}, JSON.stringify({ code: 'copies.not-found' })));
  r.mesh.online = true;
  r.clock.now += 20_000;
  await r.copies.puller.round();
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(r.copies.store.chat(C, kept)?.copyState, 'whole', "C's copy keeps its place");
  assert.ok(existsSync(r.copyOf(kept, C)));
  const flooded = r.copies.store.chats({ device: B });
  assert.equal(flooded.length, 300);
  assert.ok(flooded.every((row) => row.updatedAt <= iso(r.clock.now) && row.entry.summary.updatedAt !== null && row.entry.summary.updatedAt <= iso(r.clock.now)), 'times are never later than the pull');
  assert.ok((r.copies.store.orchestrations({ device: B })[0]?.createdAt ?? '') <= iso(r.clock.now));

  // A month on, with both devices off, B's rows go as any others would
  r.mesh.online = false;
  c.online = false;
  r.clock.now += 31 * DAY;
  await r.copies.puller.round();
  assert.equal(r.copies.store.chats({ device: B, missing: true }).length, 0);
  assert.equal(r.copies.store.orchestrations({ device: B, missing: true }).length, 0);
});

test('past its fair part of the cap a device loses its own least recently active chats first, never those of a device within its part', async () => {
  const r = rig();
  const store = r.copies.store;
  const entry = (id: string, at: number, size: number): DeviceCopyChat => ({ summary: chat(id, at), reported: null, git: null, offer: 'offered', files: [{ path: `${id}.jsonl`, kind: 'transcript', size, mtimeMs: at }] });
  const hold = (device: string, id: string, bytes: number): void => {
    mkdirSync(join(r.copyOf(id, device), '..'), { recursive: true });
    writeFileSync(r.copyOf(id, device), line(1));
    store.setCopy(device, id, { state: 'whole', bytes });
  };
  const half = COPIES_CAP_BYTES / 2;
  // B holds three quarters of the cap in two chats; C, older, holds a third
  const [bNew, bOld, cOld] = [randomUUID(), randomUUID(), randomUUID()];
  store.applyManifest(B, { device: B, chats: [entry(bNew, r.clock.now - 1000, half), entry(bOld, r.clock.now - 2000, half / 2)], orchestrations: [] }, iso(r.clock.now));
  store.applyManifest(C, { device: C, chats: [entry(cOld, r.clock.now - 5 * DAY, COPIES_CAP_BYTES / 3)], orchestrations: [] }, iso(r.clock.now));
  hold(B, bNew, half);
  hold(B, bOld, half / 2);
  hold(C, cOld, COPIES_CAP_BYTES / 3);
  r.mesh.online = false;
  await r.copies.puller.round();
  assert.equal(store.chat(C, cOld)?.copyState, 'whole', 'C is within its part');
  assert.equal(store.chat(B, bNew)?.copyState, 'whole');
  assert.equal(store.chat(B, bOld)?.copyState, 'evicted', "B's own oldest chat goes");
  assert.equal(existsSync(r.copyOf(bOld)), false);
  assert.ok(existsSync(r.copyOf(cOld, C)));
});

test('an origin that answers each piece from byte 0 with one byte ends that file without looping', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), `${line(1)}${line(2)}`);
  r.chats.push(chat(id, r.clock.now - 60_000));
  let pieces = 0;
  r.b.intercept = (url) => {
    if (!url.pathname.endsWith('/file')) return null;
    pieces += 1;
    // A loop that never ends would hang the test: it is cut here, and the count says it looped
    if (pieces > 50) return Promise.resolve(answer(B, 503, {}, JSON.stringify({ code: 'enough' })));
    return Promise.resolve(answer(B, 200, { 'content-range': 'bytes 0-0/1000' }, 'x'));
  };
  await r.copies.puller.round();
  assert.ok(pieces <= 2, `${String(pieces)} pieces for no progress`);
  assert.notEqual(r.copies.store.chat(B, id)?.copyState, 'whole');
});

test('a device that hangs never holds another: the other is copied meanwhile, and the hanging one is given up at its deadline', async () => {
  const r = rig();
  const c = r.addOrigin(C, 'C');
  const fast = randomUUID();
  writeFileSync(c.transcript(fast), line(1));
  c.chats.push(chat(fast, r.clock.now - 60_000));
  // B's core froze after the head of its manifest
  r.b.intercept = (url) => (url.pathname === '/api/device-copies/manifest' ? Promise.resolve(answer(B, 200, {}, hangingBody())) : null);
  const round = r.copies.puller.round();
  try {
    await until(() => r.copies.store.chat(C, fast)?.copyState === 'whole', "C's chat to be copied while B hangs");
    assert.deepEqual(r.copies.puller.inFlight(), [B]);
  } finally {
    r.copies.puller.stop();
  }
  await round;

  // With a deadline in reach: a body that hangs, then a head that never comes, are each given up and said so
  for (const hang of ['body', 'head'] as const) {
    const s = rig();
    deadlines(s.copies, { requestMs: 100 });
    s.b.intercept = (url) => (url.pathname === '/api/device-copies/manifest' ? (hang === 'body' ? Promise.resolve(answer(B, 200, {}, hangingBody())) : new Promise<FakeAnswer>(() => undefined)) : null);
    let ended = false;
    void s.copies.puller.round().then(() => (ended = true));
    try {
      await until(() => ended, `the round to end after the ${hang} hung`);
    } finally {
      s.copies.puller.stop();
    }
    assert.match(s.copies.store.pull(B)?.error ?? '', /did not answer within/);
  }
});

test("a device's turn has a time budget: an origin that drips a byte at a time is left for the next round", async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1, 'x'.repeat(10_000)));
  r.chats.push(chat(id, r.clock.now - 60_000));
  deadlines(r.copies, { budgetMs: 200 });
  r.b.intercept = (url, headers) => {
    if (!url.pathname.endsWith('/file')) return null;
    const from = Number(/^bytes=(\d+)-$/.exec(headers.range ?? '')?.[1] ?? 0);
    return Promise.resolve(answer(B, from === 0 ? 200 : 206, { 'content-range': `bytes ${String(from)}-${String(from)}/100000` }, 'x'));
  };
  let ended = false;
  void r.copies.puller.round().then(() => (ended = true));
  try {
    await until(() => ended, 'the turn to end at its budget');
  } finally {
    r.copies.puller.stop();
  }
  assert.equal(r.copies.store.chat(B, id)?.copyState, 'behind');
});

test('a revocation stops a pull that hangs, then deletes every copy', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  assert.ok(existsSync(r.copyOf(id)));
  r.copies.puller.start();
  try {
    r.b.intercept = (url) => (url.pathname === '/api/device-copies/manifest' ? Promise.resolve(answer(B, 200, {}, hangingBody())) : null);
    r.clock.now += 20_000;
    const round = r.copies.puller.round();
    await until(() => r.copies.puller.inFlight().includes(B), "B's turn to hang");
    r.mesh.revoked = true;
    r.emit({ event: 'identity.revoked', params: {} } as unknown as MeshServiceEvent);
    await round;
    await until(() => !existsSync(r.copies.context.dir) && r.copies.store.devices().length === 0, 'the copies to be deleted');
  } finally {
    r.copies.puller.stop();
  }
});

test('a chat being written while it is copied goes on from its offset, never fetched again from byte 0', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  appendFileSync(r.transcript(id), line(2));
  r.chats[0] = chat(id, r.clock.now - 30_000);
  const asked: string[] = [];
  // The chat writes another line between the manifest it served and the piece asked from it
  r.b.intercept = (url, headers) => {
    if (url.pathname.endsWith('/file')) {
      asked.push(headers.range ?? 'from byte 0');
      return null;
    }
    return (async () => {
      const got = await r.b.source.manifest(`device:${A}`);
      appendFileSync(r.transcript(id), line(3));
      return answer(B, 200, { etag: got.etag }, got.status === 200 ? JSON.stringify(got.body) : '');
    })();
  };
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.ok(asked.length > 0 && asked.every((range) => range.startsWith('bytes=')), asked.join(', '));
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), `${line(1)}${line(2)}`, 'up to the size the manifest offered');
  assert.equal(r.copies.store.chat(B, id)?.copyState, 'whole');

  r.b.intercept = null;
  r.chats[0] = chat(id, r.clock.now - 10_000);
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), `${line(1)}${line(2)}${line(3)}`);
});

test('a transcript rewritten shorter, or with the same size, is copied again; a .part of another version is never renamed over the copy', async () => {
  const r = rig();
  const id = randomUUID();
  let mtime = Date.parse('2026-12-20T11:00:00Z') / 1000;
  const write = (text: string): void => {
    writeFileSync(r.transcript(id), text);
    mtime += 10;
    utimesSync(r.transcript(id), mtime, mtime);
    r.chats[0] = chat(id, r.clock.now - 1000);
    r.clock.now += 20_000;
  };
  write(`${line(1)}${line(2)}${line(3)}`);
  await r.copies.puller.round();

  write(line(1, 'short'));
  await r.copies.puller.round();
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), line(1, 'short'), 'rewritten shorter');
  assert.equal(r.copies.store.chat(B, id)?.copyState, 'whole');

  write(line(1, 'SHORT'));
  await r.copies.puller.round();
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), line(1, 'SHORT'), 'rewritten with the same size');

  // A rewrite left half done by an older version, as long as the new one: it is not that version's
  const next = line(1, 'v4');
  writeFileSync(`${r.copyOf(id)}.part`, `${'X'.repeat(next.length - 1)}\n`);
  write(next);
  await r.copies.puller.round();
  assert.equal(readFileSync(r.copyOf(id), 'utf8'), next);
  assert.equal(existsSync(`${r.copyOf(id)}.part`), false);
});

test('files that leave a chat go and stop counting, and a chat that becomes excluded keeps nothing of its copy', async () => {
  const r = rig();
  const id = randomUUID();
  writeFileSync(r.transcript(id), line(1));
  const sub = join(r.originDir, id, 'subagents');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, 'agent-abc.jsonl'), line(2, 'y'.repeat(5000)));
  r.chats.push(chat(id, r.clock.now - 60_000));
  await r.copies.puller.round();
  const copiedSub = r.copies.context.copyPath(B, `${id}/subagents/agent-abc.jsonl`);
  assert.ok(existsSync(copiedSub));

  rmSync(join(sub, 'agent-abc.jsonl'));
  r.chats[0] = chat(id, r.clock.now - 30_000);
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(existsSync(copiedSub), false, 'the sidecar the origin dropped goes');
  assert.equal(r.copies.store.chat(B, id)?.bytes, statSync(r.copyOf(id)).size, 'only what stays counts');

  r.chats[0] = chat(id, r.clock.now - 10_000, { claudioAssistant: { projectId: null, language: 'en' } } as unknown as Partial<ChatSummary>);
  r.clock.now += 20_000;
  await r.copies.puller.round();
  assert.equal(r.copies.store.chat(B, id)?.copyState, 'excluded');
  assert.equal(existsSync(r.copyOf(id)), false);
  assert.equal(r.copies.store.chat(B, id)?.bytes, 0);
});

test("deleting a device's copies during its pull leaves nothing behind, and files no row stands for go", async () => {
  const r = rig();
  const id = randomUUID();
  let text = '';
  for (let n = 0; n < 6; n++) text += line(n, 'z'.repeat(300 * 1024));
  writeFileSync(r.transcript(id), text);
  r.chats.push(chat(id, r.clock.now - 60_000));
  // The second piece is held until the test lets it go
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let pieces = 0;
  r.b.intercept = (url) => {
    if (!url.pathname.endsWith('/file') || ++pieces < 2) return null;
    r.b.intercept = null;
    return gate.then(() => answer(B, 206, { 'content-range': `bytes ${String(statSync(r.copyOf(id)).size)}-${String(statSync(r.copyOf(id)).size + 9)}/${String(text.length)}` }, 'late piece'));
  };
  const round = r.copies.puller.round();
  await until(() => pieces >= 2, 'the second piece to be asked');
  await r.copies.forget(B);
  release();
  await round;
  assert.equal(existsSync(r.copies.context.deviceDir(B)), false, 'no file of the turn outlives the deletion');
  assert.deepEqual(r.copies.store.devices(), []);

  // Files no row stands for: a device kept nowhere, a chat with no row, an upload no chat lists
  const s = rig();
  const kept = randomUUID();
  writeFileSync(s.transcript(kept), line(1));
  s.chats.push(chat(kept, s.clock.now - 60_000));
  await s.copies.puller.round();
  const strays = [join(s.copies.context.deviceDir(C), 'projects', 'copy', `${randomUUID()}.jsonl`), s.copyOf(randomUUID()), join(s.copies.context.deviceDir(B), 'uploads', randomUUID(), 'payload.txt'), join(s.copies.context.deviceDir(B), 'junk', 'x')];
  for (const stray of strays) {
    mkdirSync(join(stray, '..'), { recursive: true });
    writeFileSync(stray, 'x');
  }
  s.clock.now += 20_000;
  await s.copies.puller.round();
  for (const stray of strays) assert.equal(existsSync(stray), false, stray);
  assert.equal(existsSync(join(s.copies.context.deviceDir(C))), false);
  assert.ok(existsSync(s.copyOf(kept)));
});
