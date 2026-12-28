import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_BIN_ENV, MESH_SETTINGS_FILE } from '@claudio/core';
import type { MeshEnrolRequest, MeshEnrolStarted, MeshInboxMessage, MeshStatus, MyDevicesChatView, MyDevicesClaimResult, MyDevicesPage, MyDevicesSent, MyDevicesSettings, MyDevicesSettingsPreview, Project, SharedProjectInvite, SharedProjectView } from '@claudio/shared';
import { MeshInbox } from '../../../packages/core/src/coordination/inbox.ts';
import type { MeshMethods, MeshPresence } from '../../../packages/core/src/mesh/protocol.ts';
import { buildApp } from '../src/app.ts';
import { signInDefault } from './helpers.ts';
import { confirmEverySignature } from '../../../packages/core/test/mesh-confirm.ts';

/*
 * The private space between one person's own devices (docs/my-devices-channel.md) over the real
 * `claudio-mesh` daemon, built with `cargo build` when cargo is on the PATH (or taken from
 * CLAUDIO_MESH_TEST_BIN), skipped otherwise, as own-devices-daemon.test.ts. Jose has two devices, A and B,
 * each a real core over a real daemon; Ana has one, and shares a project with Jose, so her daemon holds
 * sessions with his. A post written through A's API is read through B's, and is in nothing of Ana's, core
 * or daemon; a message from a chat on A reaches a chat's inbox on B and comes back acked; presence and a
 * topic claim are seen across; B, switched off, catches up on what A wrote meanwhile; and switching
 * retention on says first how much it would delete.
 *
 * The second test runs the same protocol calls against the fake daemon (packages/core/test/fixtures/
 * fake-mesh-mine.mjs, what the browser suite runs on) and fails when the fake answers a field, or a type,
 * that the real daemon does not, or the other way round: the plan's protocol table
 * (docs/plans/my-devices-channel.md §4.6) is what both speak, and this keeps them from drifting apart.
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const FAKE_CLAUDE = fileURLToPath(new URL('../../../packages/core/test/fixtures/fake-claude.mjs', import.meta.url));
const FAKE_DAEMON = fileURLToPath(new URL('../../../packages/core/test/fixtures/fake-mesh-daemon.mjs', import.meta.url));
const BUILD_TIMEOUT_MS = 12 * 60_000;
/** A repository only the protocol probe writes in: its scope is apart from the project's */
const PROBE_KEY = 'probe.example/acme/protocol';

function daemonBinary(): { bin: string } | { skip: string } {
  const given = process.env.CLAUDIO_MESH_TEST_BIN ?? process.env[MESH_BIN_ENV];
  if (given) return { bin: given };
  if (process.env.CI) return { skip: `CI builds no claudio-mesh binary; set ${MESH_BIN_ENV} to run this` };
  const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return { skip: 'cargo is not on the PATH' };
  return { bin: join(CRATE, 'target', 'debug', 'claudio-mesh') };
}

const found = daemonBinary();
const scratch = mkdtempSync(join(tmpdir(), 'my-devices-'));
const running = new Set<Wrapper>();
// The fake CLI is a few megabytes; a busy host must not refuse its start (system-load.ts)
process.env.CLAUDIO_ADMIT_MEMORY_PRESSURE = '100';
process.env.CLAUDIO_ADMIT_MEMORY_FLOOR_MB = '0';
after(async () => {
  for (const w of running) await w.close();
  delete process.env.CLAUDIO_ADMIT_MEMORY_PRESSURE;
  delete process.env.CLAUDIO_ADMIT_MEMORY_FLOOR_MB;
  rmSync(scratch, { recursive: true, force: true });
});

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

interface Wrapper {
  core: Core;
  root: string;
  send: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: unknown; text: string }>;
  get: <T>(url: string) => Promise<T>;
  close: () => Promise<void>;
}

/** The vault key of each wrapper, so a wrapper started again on its data opens what it kept */
const vaultKeys = new Map<string, string>();

/** A core and its API on `<scratch>/<name>`, over the daemon `bin`; started again on the same data when it ran before */
async function wrapper(name: string, bin: string): Promise<Wrapper> {
  const root = join(scratch, name);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: bin, relay: 'off', bind: ['127.0.0.1:0'] }));
  signInDefault(join(root, 'claude'));
  const vault = vaultKeys.get(name) ?? randomBytes(32).toString('hex');
  vaultKeys.set(name, vault);
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: FAKE_CLAUDE,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: dataDir,
      CLAUDIO_SECRET_KEY: vault,
    }),
  );
  // An injected request has no socket for the peer check to find, which `mode: none` refuses on
  // the person key's routes (security.ts, PERSON_KEY_ROUTES): this process is the person here
  core.terminals.peer.check = () => 'not-agent';
  const app: FastifyInstance = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  // The person confirms what the person key signs as soon as it waits: this test is about something else
  confirmEverySignature((listener) => core.mesh.onEvent(listener), (id) => core.mesh.approveSignature(id));
  const send: Wrapper['send'] = async (method, url, body) => {
    const res = await app.inject({ method: method as 'GET', url, ...(body === undefined ? {} : { payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
    let parsed: unknown = null;
    try {
      parsed = res.json();
    } catch {
      parsed = null;
    }
    return { status: res.statusCode, body: parsed, text: res.body };
  };
  const get = async <T,>(url: string): Promise<T> => {
    const res = await send('GET', url);
    assert.equal(res.status, 200, `GET ${url}: ${res.text}`);
    return res.body as T;
  };
  let closed = false;
  const w: Wrapper = {
    core,
    root,
    send,
    get,
    close: async () => {
      if (closed) return;
      closed = true;
      running.delete(w);
      core.runtime.stopAll();
      await app.close();
      await core.shutdown();
    },
  };
  running.add(w);
  await until(`${name}'s mesh running`, async () => (await get<MeshStatus>('/api/me')).availability === 'running');
  return w;
}

type Mine = <M extends keyof MeshMethods & `mine.${string}`>(method: M, params: MeshMethods[M]['params']) => Promise<MeshMethods[M]['result']>;
const mineOf =
  (w: Wrapper): Mine =>
  (method, params) =>
    w.core.mesh.projectService().mine(method, params);

async function identity(w: Wrapper): Promise<{ person: string; device: string }> {
  const id = await until('enrolled', async () => {
    const me = (await w.get<MeshStatus>('/api/me')).identity;
    return me?.state === 'enrolled' && me.person && me.deviceId ? me : null;
  });
  return { person: id.person ?? '', device: id.deviceId ?? '' };
}

/** A checkout of the repository at `remote`, imported as a project */
async function checkout(w: Wrapper, path: string, remote: string, name: string): Promise<Project> {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', path]);
  execFileSync('git', ['-C', path, 'remote', 'add', 'origin', remote]);
  const res = await w.send('POST', '/api/projects/import', { path, name, modules: ['board'] });
  assert.equal(res.status < 300, true, res.text);
  return res.body as Project;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    let st;
    try {
      st = statSync(path);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...filesUnder(path));
    else if (st.isFile()) out.push(path);
  }
  return out;
}

/** The files under `dir` that hold `text`, its bytes as written */
function holding(dir: string, text: string): string[] {
  const needle = Buffer.from(text, 'utf8');
  return filesUnder(dir).filter((f) => {
    try {
      return readFileSync(f).includes(needle);
    } catch {
      return false;
    }
  });
}

/**
 * A chat's inbox for the space, read from the core's store: `GET /chats/:id/mesh/inbox` answers only for a
 * chat of a shared project, and this repository is not shared on B
 */
const inboxOf = (w: Wrapper, chatId: string, scope: string): MeshInboxMessage[] => new MeshInbox(w.core.db.connection).ofScope(chatId, scope);

const code = (body: unknown): string | undefined => (body as { code?: string } | null)?.code;
const reasonOf = (error: unknown): string | undefined => (error as { reason?: string } | null)?.reason;
const texts = (page: MyDevicesPage): string[] => page.threads.map((t) => t.post.text);

// ---------- The protocol probe: the same calls, the same checks, against the real daemon and the fake ----------

interface ProbeSide {
  w: Wrapper;
  device: string;
  name: string;
}

/**
 * Every `mine.*` method of the plan's table, and the events and the presence field it names, called on two
 * devices of one person in a repository of their own. Asserts what each answer must say, and answers them
 * all, by name, for the shapes to be compared.
 */
async function probe(a: ProbeSide, b: ProbeSide): Promise<Record<string, unknown>> {
  const ma = mineOf(a.w);
  const mb = mineOf(b.w);
  const out: Record<string, unknown> = {};
  const events: Array<{ event: string; params: unknown }> = [];
  const stop = b.w.core.mesh.onEvent((e) => events.push(e));
  try {
    // A share key names its scope, the same on both devices
    const named = await ma('mine.status', { shareKey: PROBE_KEY });
    out['mine.status {shareKey}'] = named;
    assert.match(named.scope ?? '', /^[0-9a-f]{64}$/);
    assert.deepEqual([named.enabled, named.version, named.holdsKey, named.scopes], [true, 2, true, []]);
    assert.equal(named.held, false, 'the first device holds no write: it has nothing to catch up on');
    const scope = named.scope ?? '';
    assert.equal((await mb('mine.status', { shareKey: PROBE_KEY })).scope, scope, 'one scope for the repository on both devices');
    await until('B announced the space to A', async () => (await ma('mine.status', {})).peers.some((p) => p.device === b.device && p.online && p.space));

    // An op as the table has it: `at` nested, the payload one JSON object; text holding JSON is refused
    const first = await ma('mine.append', { scope, payload: { v: 1, kind: 'post', text: 'probe one' }, chat: 'probe-chat' });
    out['mine.append'] = first;
    assert.deepEqual([first.scope, first.device, first.seq, first.chat, first.payload], [scope, a.device, 1, 'probe-chat', { v: 1, kind: 'post', text: 'probe one' }]);
    assert.match(first.op, /^[0-9a-f]+$/);
    assert.ok(first.at.atMs > 0 && Number.isInteger(first.at.c));
    await assert.rejects(ma('mine.append', { scope, payload: '{"kind":"post"}' as unknown as Record<string, unknown> }), (error) => reasonOf(error) === 'bad-params');

    // B reads it: cursor, floors, nothing hidden or missing
    const read = await until("B holds A's op", async () => {
      const r = await mb('mine.read', { scope });
      return r.ops.length ? r : null;
    });
    out['mine.read'] = read;
    assert.equal(read.scope, scope);
    assert.deepEqual(read.ops, [first]);
    assert.deepEqual([read.cursor, read.floors, read.more, read.gaps, read.hidden, read.unreadable], [{ [a.device]: 1 }, { [a.device]: 1 }, false, [], [], 0]);
    const changed = await until('mine.changed on B', () => events.find((e) => e.event === 'mine.changed' && (e.params as { scope: string }).scope === scope));
    out['event mine.changed'] = changed.params;
    assert.deepEqual(changed.params, { scope, devices: [a.device], from: a.device });
    const again = await mb('mine.read', { scope, after: read.cursor });
    assert.deepEqual([again.ops, again.more], [[], false]);

    const status = await mb('mine.status', { scope });
    out['mine.status {scope}'] = status;
    assert.equal(status.scope, scope);
    assert.equal(status.scopes.length, 1);
    const held = status.scopes[0];
    assert.ok(held);
    assert.deepEqual([held.scope, held.ops, held.authors, held.catchingUp, held.forks], [scope, 1, [{ device: a.device, floor: 1, head: 1, ops: 1 }], [], []]);
    assert.ok(held.bytes > 0 && held.lastWriteMs > 0);
    out['mine.status {}'] = await mb('mine.status', {});

    // A page of one, then the rest
    const second = await ma('mine.append', { scope, payload: { v: 1, kind: 'post', text: 'probe two' } });
    assert.deepEqual([second.seq, second.chat], [2, null]);
    await until("B holds A's second op", async () => (await mb('mine.read', { scope, after: read.cursor })).ops.length === 1);
    const paged = await mb('mine.read', { scope, limit: 1 });
    out['mine.read {limit: 1}'] = paged;
    assert.deepEqual([paged.ops.map((o) => o.seq), paged.cursor, paged.more], [[1], { [a.device]: 1 }, true]);

    // A signal reaches B, and is never logged
    const signalled = await ma('mine.signal', { scope, payload: '{"probe":true}' });
    out['mine.signal'] = signalled;
    assert.deepEqual([signalled.scope, signalled.devices.includes(b.device)], [scope, true]);
    const signal = await until('mine.signal on B', () => events.find((e) => e.event === 'mine.signal'));
    out['event mine.signal'] = signal.params;
    assert.deepEqual(signal.params, { scope, device: a.device, deviceName: a.name, payload: '{"probe":true}' });

    // presence.list says which device announced the space
    const seen = (await a.w.core.mesh.projectService().presence()).find((d: MeshPresence) => d.device === b.device);
    // The fields the plan's table names for the space; the rest of a presence row (addresses, the API range
    // of forwarding, capacity) is the device protocol's, which the fake does not speak
    out['presence.list device'] = seen ? { device: seen.device, name: seen.name, online: seen.online, mine: seen.mine } : null;
    assert.deepEqual([seen?.online, seen?.mine], [true, 2]);

    // Retention: a dry run counts, and changes nothing; off drops nothing
    const dry = await mb('mine.configure', { retention: { maxAgeDays: null, maxOpsPerScope: 1, maxScopes: null }, dryRun: true });
    out['mine.configure {dryRun}'] = dry;
    assert.deepEqual(dry, { retention: { maxAgeDays: null, maxOpsPerScope: 1, maxScopes: null }, wouldDrop: 1 });
    const configured = await mb('mine.configure', { retention: { maxAgeDays: null, maxOpsPerScope: null, maxScopes: null } });
    out['mine.configure'] = configured;
    assert.deepEqual(configured, { retention: { maxAgeDays: null, maxOpsPerScope: null, maxScopes: null }, dropped: 0 });
    assert.equal((await mb('mine.read', { scope })).ops.length, 2, 'the dry run dropped nothing');

    // Clear: B's copy goes, each author's head stays, and the cursor passes the gap
    const cleared = await mb('mine.clear', { scope });
    out['mine.clear'] = cleared;
    assert.deepEqual(cleared, { scope, dropped: 2 });
    const after = await mb('mine.read', { scope });
    out['mine.read after a clear'] = after;
    assert.deepEqual([after.ops, after.cursor, after.floors, after.gaps, after.more], [[], { [a.device]: 2 }, { [a.device]: 3 }, [{ device: a.device, from: 1, to: 2 }], false]);
    const emptied = (await mb('mine.status', { scope })).scopes[0];
    assert.deepEqual([emptied?.ops, emptied?.authors], [0, [{ device: a.device, floor: 3, head: 2, ops: 0 }]]);
    return out;
  } finally {
    stop();
  }
}

// ---------- Shape comparison ----------

type Skeleton = string | Skeleton[] | { [key: string]: Skeleton };

/** What a value looks like: its keys and types, every element of an array, with ids (64 hex digits) as keys folded into one */
function skeleton(value: unknown): Skeleton {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.map(skeleton);
  if (typeof value === 'object') {
    const out: Record<string, Skeleton> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) out[/^[0-9a-f]{64}$/.test(key) ? '<id>' : key] = skeleton(v);
    return out;
  }
  return typeof value;
}

/**
 * Where two skeletons differ: a field one side has and the other lacks, another type, null on one side
 * only, or arrays of another length; every element is compared, since the probe makes the same calls
 * on both sides and an empty list on one side would hide what the other answers
 */
function drift(path: string, real: Skeleton, fake: Skeleton, out: string[]): void {
  if (Array.isArray(real) || Array.isArray(fake)) {
    if (!Array.isArray(real) || !Array.isArray(fake)) out.push(`${path}: an array on one side only`);
    else if (real.length !== fake.length) out.push(`${path}: ${String(real.length)} elements on the real daemon, ${String(fake.length)} on the fake`);
    else real.forEach((r, i) => drift(`${path}[${String(i)}]`, r, fake[i] ?? 'missing', out));
    return;
  }
  if (typeof real === 'object' || typeof fake === 'object') {
    if (typeof real !== 'object' || typeof fake !== 'object') {
      out.push(`${path}: an object on one side only`);
      return;
    }
    for (const key of new Set([...Object.keys(real), ...Object.keys(fake)])) {
      const r = real[key];
      const f = fake[key];
      if (r === undefined) out.push(`${path}.${key}: only the fake answers it`);
      else if (f === undefined) out.push(`${path}.${key}: only the real daemon answers it`);
      else drift(`${path}.${key}`, r, f, out);
    }
    return;
  }
  if (real !== fake) out.push(`${path}: ${real} on the real daemon, ${fake} on the fake`);
}

/** What the real daemon answered to the probe, for the fake's to be compared with */
let realProbe: Record<string, unknown> | null = null;

test("one person's two devices share a private space over the real daemons, and another person gets nothing of it", { timeout: BUILD_TIMEOUT_MS + 360_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }

  // ---- A creates Jose; B is enrolled by the code it shows, typed on A, and receives the profile key
  const a = await wrapper('A', found.bin);
  assert.equal((await a.send('POST', '/api/me', { personName: 'Jose', deviceName: 'A' })).status, 201);
  const joseA = await identity(a);
  const qr = await until('A to show its QR payload', async () => (await a.get<MeshStatus>('/api/me')).identity?.qr);
  let b = await wrapper('B', found.bin);
  assert.equal((await a.send('POST', '/api/devices/enrol/open', {})).status, 200);
  const start = await b.send('POST', '/api/devices/enrol/start', { qr, deviceName: 'B' });
  assert.equal(start.status, 200, start.text);
  const started = start.body as MeshEnrolStarted;
  await until('the request on A', async () => (await a.get<MeshEnrolRequest[]>('/api/devices/enrol/pending')).some((r) => r.device === started.deviceId));
  const approved = await a.send('POST', '/api/devices/enrol/approve', { device: started.deviceId, code: started.code });
  assert.equal(approved.status, 200, approved.text);
  const joseB = await identity(b);
  assert.equal(joseB.person, joseA.person, 'one person, two devices');
  await until('the profile key on B', async () => (await mineOf(b)('mine.status', {})).holdsKey);

  // ---- The protocol, call by call, before anything else is written on these devices
  realProbe = await probe({ w: a, device: joseA.device, name: 'A' }, { w: b, device: joseB.device, name: 'B' });

  // ---- One repository, a checkout on each of Jose's devices; Ana joins the project Jose shares, so
  // her daemon holds sessions with his
  // A remote with a host, as a person's are: a local path has no share key, so no scope. Nothing here
  // fetches or pushes it
  const remote = 'https://example.invalid/acme/app.git';
  const onA = await checkout(a, join(scratch, 'a-app'), remote, 'App');
  const onB = await checkout(b, join(scratch, 'b-app'), remote, 'App');
  assert.equal((await a.send('POST', `/api/projects/${onA.id}/sharing`, {})).status, 201);
  const ana = await wrapper('Ana', found.bin);
  assert.equal((await ana.send('POST', '/api/me', { personName: 'Ana', deviceName: 'Ana' })).status, 201);
  const anaId = await identity(ana);
  const onAna = await checkout(ana, join(scratch, 'ana-app'), remote, 'App (Ana)');
  const invite = (await a.send('POST', `/api/projects/${onA.id}/sharing/invites`, { person: anaId.person, name: 'Ana' })).body as SharedProjectInvite;
  assert.equal((await ana.send('POST', '/api/shared-projects/join', { ticket: invite.ticket })).status, 201);
  await until('Ana in the shared project', async () => ((await ana.get<SharedProjectView>(`/api/projects/${onAna.id}/sharing`)).shared ? true : null));

  // ---- Chats: one on A that keeps working, one on B
  const releaseA = join(scratch, 'release-a');
  const chatA = (await a.send('POST', '/api/chats', { prompt: `FAKE-WAIT-FOR ${releaseA}`, cwd: join(scratch, 'a-app') })).body as { id: string };
  assert.ok(chatA.id);
  const chatB = (await b.send('POST', '/api/chats', { prompt: 'hello', cwd: join(scratch, 'b-app') })).body as { id: string };
  assert.ok(chatB.id);

  // ---- A post written through A's API is read through B's
  const secret = 'only-for-joses-devices-4c1e';
  const posted = await a.send('POST', `/api/projects/${onA.id}/my-devices`, { text: secret });
  assert.equal(posted.status, 201, posted.text);
  const onBPage = await until("the post on B's stream", async () => {
    const page = await b.get<MyDevicesPage>(`/api/projects/${onB.id}/my-devices`);
    return texts(page).includes(secret) ? page : null;
  });
  const post = onBPage.threads.find((t) => t.post.text === secret)?.post;
  assert.deepEqual([post?.by.device, post?.by.self, post?.by.chat], [joseA.device, false, null]);
  assert.equal(onBPage.scope, (await a.get<MyDevicesPage>(`/api/projects/${onA.id}/my-devices`)).scope, 'one scope for both clones');

  // ---- Presence: A takes part, with its chat open in this repository, as B sees it
  await until("A and its chat in B's strip", async () => {
    const page = await b.get<MyDevicesPage>(`/api/projects/${onB.id}/my-devices`);
    const seen = page.presence.devices.find((d) => d.device === joseA.device);
    return seen?.online && seen.takesPart === 'yes' && seen.chats.some((c) => c.chat === chatA.id);
  });

  // ---- A topic claim of A's chat is seen on B, and refused to B's chat
  const claimed = await a.send('POST', `/api/chats/${chatA.id}/my-devices/claims`, { topic: 'contract:types.ts' });
  assert.equal(claimed.status, 200, claimed.text);
  assert.equal((claimed.body as MyDevicesClaimResult).taken, true);
  await until("A's claim on B", async () => (await b.get<MyDevicesPage>(`/api/projects/${onB.id}/my-devices`)).presence.claims.some((c) => c.topic === 'contract:types.ts' && c.device === joseA.device && c.chat === chatA.id));
  const refused = (await b.send('POST', `/api/chats/${chatB.id}/my-devices/claims`, { topic: 'contract:types.ts' })).body as MyDevicesClaimResult;
  assert.deepEqual([refused.taken, refused.holder.device], [false, joseA.device]);

  // ---- A message from A's chat reaches B's chat's inbox, and B's ack comes back to A's daemon
  const scope = onBPage.scope;
  const message = 'take the API half, I take the UI-77d2';
  const sentRes = await a.send('POST', `/api/chats/${chatA.id}/my-devices/messages`, { toChat: chatB.id, device: joseB.device, text: message });
  assert.equal(sentRes.status, 201, sentRes.text);
  const sent = sentRes.body as MyDevicesSent;
  assert.equal(sent.audience, 'my-devices');
  // B is online and its core acks the message into the chat's inbox: the answer says so (0.27.0 said
  // `delivered: false` here, having read the ack before B could have written it)
  assert.deepEqual([sent.delivered, sent.queued], [true, undefined], sentRes.text);
  const sentOnA = (await a.get<MyDevicesChatView>(`/api/chats/${chatA.id}/my-devices`)).sent;
  assert.deepEqual(sentOnA.map((m) => [m.id, m.toChat, m.toDevice, m.state]), [[sent.id, chatB.id, joseB.device, 'delivered']]);
  await until("the message in B's chat's inbox", () => inboxOf(b, chatB.id, scope).some((m) => m.text === message && m.from.device.id === joseA.device));
  // A real wake: B's chat is an interactive one, idle, so the message starts a turn of its own
  await until("the message woke B's chat", () => inboxOf(b, chatB.id, scope).some((m) => m.text === message && m.state === 'delivered' && m.woke), 60_000);
  // Every page: the log holds long posts by then, and a page stops at about 4 MiB
  const acked = async (op: string | null): Promise<boolean> => {
    if (op === null) return false;
    let after: Record<string, number> | undefined;
    for (;;) {
      const page = await mineOf(a)('mine.read', { scope, ...(after ? { after } : {}) });
      if (page.ops.some((o) => o.device === joseB.device && o.payload.kind === 'ack' && o.payload.message === op)) return true;
      if (!page.more || !page.ops.length) return false;
      after = page.cursor;
    }
  };
  await until("B's ack on A", () => acked(sent.id));

  // ---- Ana: her core has no space without a second device, her daemon got no frame of Jose's, and no
  // file of hers holds a byte of the post or the message; B's own files do (its core keeps rows in clear)
  const anaPage = await ana.send('GET', `/api/projects/${onAna.id}/my-devices`);
  assert.deepEqual([anaPage.status, code(anaPage.body)], [409, 'my-devices.alone'], anaPage.text);
  const anaStatus = await mineOf(ana)('mine.status', {});
  assert.deepEqual([anaStatus.framesReceived, anaStatus.scopes], [0, []]);
  assert.deepEqual(holding(ana.root, secret), [], "the post is in Ana's files");
  assert.deepEqual(holding(ana.root, message), [], "the message is in Ana's files");
  assert.notDeepEqual(holding(b.root, secret), [], "the post is in none of B's files: the check finds nothing anywhere");

  // ---- Ana gets a second device, with a clone of the same repository: her own space, a scope that is
  // not Jose's, and nothing crosses between the two persons' spaces either way
  const anaQr = await until("Ana's QR payload", async () => (await ana.get<MeshStatus>('/api/me')).identity?.qr);
  const ana2 = await wrapper('Ana2', found.bin);
  assert.equal((await ana.send('POST', '/api/devices/enrol/open', {})).status, 200);
  const ana2Start = await ana2.send('POST', '/api/devices/enrol/start', { qr: anaQr, deviceName: 'Ana2' });
  assert.equal(ana2Start.status, 200, ana2Start.text);
  const ana2Started = ana2Start.body as MeshEnrolStarted;
  await until("the request on Ana's device", async () => (await ana.get<MeshEnrolRequest[]>('/api/devices/enrol/pending')).some((r) => r.device === ana2Started.deviceId));
  const ana2Approved = await ana.send('POST', '/api/devices/enrol/approve', { device: ana2Started.deviceId, code: ana2Started.code });
  assert.equal(ana2Approved.status, 200, ana2Approved.text);
  assert.equal((await identity(ana2)).person, anaId.person, 'one person, two devices');
  await until("the profile key on Ana's second device", async () => (await mineOf(ana2)('mine.status', {})).holdsKey);
  const onAna2 = await checkout(ana2, join(scratch, 'ana2-app'), remote, 'App (Ana 2)');
  const anaSecret = 'only-for-anas-devices-9b3f';
  await until("Ana's post", async () => (await ana.send('POST', `/api/projects/${onAna.id}/my-devices`, { text: anaSecret })).status === 201);
  const anaPage2 = await until("Ana's post on her second device", async () => {
    const res = await ana2.send('GET', `/api/projects/${onAna2.id}/my-devices`);
    const page = res.body as MyDevicesPage;
    return res.status === 200 && texts(page).includes(anaSecret) ? page : null;
  }, 60_000);
  assert.notEqual(anaPage2.scope, scope, "one repository, two persons: Ana's scope is not Jose's");
  assert.equal(texts(anaPage2).includes(secret), false, "Jose's post is in Ana's space");
  assert.equal(texts(await a.get<MyDevicesPage>(`/api/projects/${onA.id}/my-devices`)).includes(anaSecret), false, "Ana's post is in Jose's space");
  for (const w of [a, b]) assert.equal((await mineOf(w)('mine.status', {})).scopes.some((held) => held.scope === anaPage2.scope), false, "a daemon of Jose's holds Ana's scope");
  for (const w of [ana, ana2]) assert.equal((await mineOf(w)('mine.status', {})).scopes.some((held) => held.scope === scope), false, "a daemon of Ana's holds Jose's scope");
  for (const w of [ana, ana2]) assert.deepEqual([...holding(w.root, secret), ...holding(w.root, message)], [], "Jose's words are in Ana's files");
  for (const w of [a, b]) assert.deepEqual(holding(w.root, anaSecret), [], "Ana's words are in Jose's files");
  await ana2.close();

  // ---- B is switched off; A writes meanwhile, and messages B's chat; B, back, catches up on all of it.
  // Among it 300 posts of 32 KiB (H1 of the security review): more than the core's 8 MiB line in one
  // page, which the daemon now cuts at about 4 MiB
  await b.close();
  const LONG = 300;
  for (let i = 0; i < LONG; i += 1) assert.equal((await a.send('POST', `/api/projects/${onA.id}/my-devices`, { text: `long-${String(i)} ${'x'.repeat(32_000)}` })).status, 201);
  const whileOff = ['written while B was off 1', 'written while B was off 2', 'written while B was off 3'];
  for (const text of whileOff) assert.equal((await a.send('POST', `/api/projects/${onA.id}/my-devices`, { text })).status, 201);
  const queued = (await a.send('POST', `/api/chats/${chatA.id}/my-devices/messages`, { toChat: chatB.id, device: joseB.device, text: 'while you were off' })).body as MyDevicesSent;
  assert.deepEqual([queued.delivered, queued.queued], [false, true], 'B is off: the message waits in A’s log');
  b = await wrapper('B', found.bin);
  await until('B caught up on what A wrote while it was off', async () => {
    const page = await b.get<MyDevicesPage>(`/api/projects/${onB.id}/my-devices`);
    return whileOff.every((t) => texts(page).includes(t));
  }, 120_000);
  const longRows = (b.core.db.connection.prepare("SELECT COUNT(*) AS n FROM my_devices_ops WHERE kind = 'post' AND body LIKE '%long-%'").get() as { n: number }).n;
  assert.equal(longRows, LONG, 'every long post reached B');
  assert.equal((await b.send('GET', `/api/projects/${onB.id}/my-devices/${(posted.body as { op: string }).op}`)).status, 200, 'and what it held before');
  await until("the queued message in B's chat's inbox", () => inboxOf(b, chatB.id, scope).some((m) => m.text === 'while you were off'), 60_000);
  await until("B's ack of the queued message on A", () => acked(queued.id), 60_000);
  // and A's chat learns it through own_read
  await until("the queued message delivered in A's own_read", async () => (await a.get<MyDevicesChatView>(`/api/chats/${chatA.id}/my-devices`)).sent.some((m) => m.id === queued.id && m.state === 'delivered'), 60_000);

  // ---- Retention: switching it on says first how much it would delete on this device, and deletes nothing
  const held = (await mineOf(b)('mine.status', { scope })).scopes[0]?.ops ?? 0;
  assert.ok(held > 1, `B holds the repository's ops (${String(held)})`);
  const preview = await b.send('POST', '/api/me/my-devices/settings/preview', { retention: { maxOpsPerScope: 1 } });
  assert.equal(preview.status, 200, preview.text);
  assert.deepEqual(preview.body as MyDevicesSettingsPreview, { retention: { maxAgeDays: null, maxOpsPerScope: 1, maxScopes: null }, wouldDrop: held - 1 });
  assert.deepEqual(((await b.send('POST', '/api/me/my-devices/settings/preview', {})).body as MyDevicesSettingsPreview).wouldDrop, 0, 'retention off deletes nothing');
  assert.equal((await b.send('POST', '/api/me/my-devices/settings/preview', { retention: { maxOpsPerScope: 0 } })).status, 400);
  assert.deepEqual((await b.get<MyDevicesSettings>('/api/me/my-devices/settings')).retention, { maxAgeDays: null, maxOpsPerScope: null, maxScopes: null }, 'nothing was saved');
  assert.equal((await mineOf(b)('mine.status', { scope })).scopes[0]?.ops, held, 'nothing was deleted');

  writeFileSync(releaseA, 'go');
});

test('the fake daemon answers the protocol as the real daemon does', { timeout: 120_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  // Two devices of one person on the fake, as the browser suite runs them (docs/mesh-fake-daemon.md)
  const store = join(scratch, 'fake-store');
  mkdirSync(join(store, 'bin'), { recursive: true });
  const launcher = join(store, 'bin', 'claudio-mesh-jose');
  writeFileSync(launcher, `#!/usr/bin/env node\nprocess.env.FAKE_MESH_SHARED = ${JSON.stringify(store)};\nprocess.env.FAKE_MESH_PERSON = 'jose';\nawait import(${JSON.stringify(FAKE_DAEMON)});\n`);
  chmodSync(launcher, 0o755);
  const fa = await wrapper('fake-A', launcher);
  assert.equal((await fa.send('POST', '/api/me', { personName: 'Jose', deviceName: 'A' })).status, 201);
  const fb = await wrapper('fake-B', launcher);
  assert.equal((await fb.send('POST', '/api/me', { personName: 'Jose', deviceName: 'B' })).status, 201);
  const ida = await identity(fa);
  const idb = await identity(fb);
  assert.equal(ida.person, idb.person);
  await until('B online on A', async () => (await fa.core.mesh.projectService().presence()).some((d: MeshPresence) => d.device === idb.device && d.online));

  const fakeProbe = await probe({ w: fa, device: ida.device, name: 'A' }, { w: fb, device: idb.device, name: 'B' });
  await fa.close();
  await fb.close();
  // Without the real daemon's half there is nothing to compare: the test fails rather than pass empty
  assert.ok(realProbe, "the real daemon's half did not run: its test failed, or ran after this one");
  const differences: string[] = [];
  for (const name of new Set([...Object.keys(realProbe), ...Object.keys(fakeProbe)])) drift(name, skeleton(realProbe[name]), skeleton(fakeProbe[name]), differences);
  assert.deepEqual(differences, [], 'the fake and the real daemon answer the same shapes');
});
