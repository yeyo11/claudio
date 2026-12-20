import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_BIN_ENV, MESH_SETTINGS_FILE } from '@claudio/core';
import type { MeshClaimResult, MeshClaimsView, MeshInboxMessage, MeshPresenceView, MeshSendResult, MeshStatus, MeshWakePolicy, Project, SharedProjectInvite, WorkItem, WorkOnWorkItemResult } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { signInDefault } from './helpers.ts';
import { confirmEverySignature } from '../../../packages/core/test/mesh-confirm.ts';

/*
 * Phase 4's coordination between two people over the real `claudio-mesh` daemon
 * (docs/mesh-coordination.md), built with `cargo build` when cargo is on the PATH (or taken from
 * CLAUDIO_MESH_TEST_BIN), skipped otherwise, as shared-projects-daemon.test.ts. Jose and Ana share a
 * project, each on a wrapper of their own on loopback with relays off and the fake CLI behind the
 * chats. Jose's "Work on it" claims the item; his chat claims a branch, which Ana's chat is refused;
 * his chat's messages reach Ana's chat's inbox through the shared log, wait while her wake policy is
 * off, are refused when it lists nobody, and wake her chat once it lets members in; and his claims
 * go when his chat's process does.
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const FAKE_CLAUDE = fileURLToPath(new URL('../../../packages/core/test/fixtures/fake-claude.mjs', import.meta.url));
const BUILD_TIMEOUT_MS = 12 * 60_000;

function daemonBinary(): { bin: string } | { skip: string } {
  const given = process.env.CLAUDIO_MESH_TEST_BIN ?? process.env[MESH_BIN_ENV];
  if (given) return { bin: given };
  if (process.env.CI && !existsSync(join(CRATE, 'target', 'debug', 'claudio-mesh'))) return { skip: `CI builds no claudio-mesh binary; set ${MESH_BIN_ENV} to run this` };
  const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return { skip: 'cargo is not on the PATH' };
  return { bin: join(CRATE, 'target', 'debug', 'claudio-mesh') };
}

const found = daemonBinary();
const scratch = mkdtempSync(join(tmpdir(), 'mesh-coord-'));
const wrappers: Array<{ app: FastifyInstance; core: Core }> = [];
// The fake CLI is a few megabytes; a busy host must not refuse its start (system-load.ts)
process.env.CLAUDIO_ADMIT_MEMORY_PRESSURE = '100';
process.env.CLAUDIO_ADMIT_MEMORY_FLOOR_MB = '0';
after(async () => {
  for (const { app, core } of wrappers) {
    core.runtime.stopAll();
    await app.close();
    await core.shutdown();
  }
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
  send: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: unknown; text: string }>;
  get: <T>(url: string) => Promise<T>;
}

async function wrapper(name: string, bin: string): Promise<Wrapper> {
  const root = join(scratch, name);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: bin, relay: 'off', bind: ['127.0.0.1:0'] }));
  signInDefault(join(root, 'claude'));
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: FAKE_CLAUDE,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: dataDir,
      CLAUDIO_SECRET_KEY: randomBytes(32).toString('hex'),
    }),
  );
  // An injected request has no socket for the peer check to find, which `mode: none` refuses on
  // the person key's routes (security.ts, PERSON_KEY_ROUTES): this process is the person here
  core.terminals.peer.check = () => 'not-agent';
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  wrappers.push({ app, core });
  // The person confirms what the person key signs as soon as it waits: these tests are about something else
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
  await until(`${name}'s mesh running`, async () => (await get<MeshStatus>('/api/me')).availability === 'running');
  const created = await send('POST', '/api/me', { personName: name, deviceName: `${name}'s desk` });
  assert.equal(created.status, 201, created.text);
  return { core, send, get };
}

function checkout(path: string, remote: string): void {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', path]);
  execFileSync('git', ['-C', path, 'remote', 'add', 'origin', remote]);
}

const code = (body: unknown): string | undefined => (body as { code?: string } | null)?.code;

test('two people coordinate over the daemons: claims refused to the second person, and messages that wake only under the policy', { timeout: BUILD_TIMEOUT_MS + 300_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }
  const remote = join(scratch, 'board.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  // Jose's chat works until this file exists: its process lives, and so do its claims
  const release = join(scratch, 'release-jose');

  // ---- Jose shares a project with an item; Ana joins on her checkout
  const jose = await wrapper('Jose', found.bin);
  const josePerson = (await jose.get<MeshStatus>('/api/me')).identity?.person;
  assert.ok(josePerson);
  checkout(join(scratch, 'jose-board'), remote);
  const josesProject = (await jose.send('POST', '/api/projects/import', { path: join(scratch, 'jose-board'), name: 'Board', modules: ['board'] })).body as Project;
  const item = (await jose.send('POST', `/api/projects/${josesProject.id}/work-items`, { title: 'Split the API', status: 'todo', description: `FAKE-WAIT-FOR ${release}` })).body as WorkItem;
  assert.equal((await jose.send('POST', `/api/projects/${josesProject.id}/sharing`, {})).status, 201);

  const ana = await wrapper('Ana', found.bin);
  const anaPerson = (await ana.get<MeshStatus>('/api/me')).identity?.person;
  assert.ok(anaPerson);
  checkout(join(scratch, 'ana-board'), remote);
  const anasProject = (await ana.send('POST', '/api/projects/import', { path: join(scratch, 'ana-board'), name: 'Board (Ana)', modules: ['board'] })).body as Project;
  const { ticket } = (await jose.send('POST', `/api/projects/${josesProject.id}/sharing/invites`, { person: anaPerson, name: 'Ana' })).body as SharedProjectInvite;
  assert.equal((await ana.send('POST', '/api/shared-projects/join', { ticket })).status, 201);
  const anasItem = await until("Jose's item on Ana's board", async () => (await ana.get<WorkItem[]>(`/api/projects/${anasProject.id}/work-items`)).find((i) => i.title === 'Split the API'));

  // ---- Ana's chat in the shared project; it sees Jose's device online
  const anaChat = (await ana.send('POST', '/api/chats', { prompt: 'hello', cwd: join(scratch, 'ana-board') })).body as { id: string };
  assert.ok(anaChat.id);
  await until("Jose's device online for Ana", async () => {
    const presence = await ana.get<MeshPresenceView>(`/api/chats/${anaChat.id}/mesh/presence`);
    return presence.members.find((m) => m.person === josePerson)?.devices.some((d) => d.online);
  });
  assert.equal(code((await ana.send('PUT', `/api/projects/${anasProject.id}/sharing/wake`, { mode: 'sometimes' })).body), 'bad-request');

  // ---- Jose works on the item: Claudio claims it for his chat, and his chat claims a branch
  const worked = await jose.send('POST', `/api/work-items/${item.id}/work`, {});
  assert.equal(worked.status, 201, worked.text);
  const joseChat = (worked.body as WorkOnWorkItemResult).chat.id;
  const mine = await until("Jose's claim on the item", async () => (await jose.get<MeshClaimsView>(`/api/chats/${joseChat}/mesh/claims`)).claims.find((c) => c.mine && c.target.kind === 'item'));
  assert.equal(mine.target.kind === 'item' ? mine.target.itemId : null, item.id);
  const branch = await jose.send('POST', `/api/chats/${joseChat}/mesh/claims`, { branch: 'task/split-api' });
  assert.equal(branch.status, 200, branch.text);
  assert.equal((branch.body as MeshClaimResult).taken.length, 1);

  // ---- Ana sees both, live; the branch is refused to her, and her own claim on the item is hers (per person)
  const seen = await until("Jose's claims on Ana's device", async () => {
    const view = await ana.get<MeshClaimsView>(`/api/chats/${anaChat.id}/mesh/claims`);
    const held = view.claims.filter((c) => c.holder.person === josePerson);
    return held.length === 2 ? held : null;
  });
  const onItem = seen.find((c) => c.target.kind === 'item');
  assert.equal(onItem?.target.kind === 'item' ? onItem.target.itemId : null, anasItem.id, "Ana's view names her own row of the item");
  assert.equal(onItem?.holder.personName, 'Jose');
  const refused = (await ana.send('POST', `/api/chats/${anaChat.id}/mesh/claims`, { branch: 'task/split-api' })).body as MeshClaimResult;
  assert.equal(refused.taken.length, 0);
  assert.equal(refused.refused[0]?.holder.person, josePerson);
  assert.equal(refused.refused[0]?.holder.chat, joseChat);
  assert.ok((refused.refused[0]?.expiresInMs ?? 0) > 0);
  const own = (await ana.send('POST', `/api/chats/${anaChat.id}/mesh/claims`, { item: anasItem.key })).body as MeshClaimResult;
  assert.equal(own.taken.length, 1, 'an item is claimed per person: two assignees each hold their own');

  // ---- A message from Jose's chat to Ana's waits in her inbox while her policy is off (the default)
  const policy = await ana.get<MeshWakePolicy>(`/api/projects/${anasProject.id}/sharing/wake`);
  assert.equal(policy.mode, 'off');
  const first = await jose.send('POST', `/api/chats/${joseChat}/mesh/messages`, { to: anaPerson, toChat: anaChat.id, text: 'I take the API half, you take the UI?' });
  assert.equal(first.status, 201, first.text);
  const firstId = (first.body as MeshSendResult).id;
  assert.equal((first.body as MeshSendResult).acked, true);
  const queued = await until('the message in Ana’s inbox', async () => (await ana.get<MeshInboxMessage[]>(`/api/chats/${anaChat.id}/mesh/inbox`)).find((m) => m.id === firstId));
  assert.equal(queued.state, 'queued');
  assert.equal(queued.reason, 'policy-off');
  assert.equal(queued.from.person.id, josePerson);
  assert.equal(queued.from.chat, joseChat);
  assert.equal(queued.woke, false);

  // ---- A policy that lists nobody refuses it for good
  await ana.send('PUT', `/api/projects/${anasProject.id}/sharing/wake`, { mode: 'listed', people: [] });
  await until('the message refused', async () => (await ana.get<MeshInboxMessage[]>(`/api/chats/${anaChat.id}/mesh/inbox`)).find((m) => m.id === firstId && m.state === 'rejected' && m.reason === 'not-listed'));

  // ---- Members may wake her chats: the next message starts a turn in Ana's chat
  const opened = await ana.send('PUT', `/api/projects/${anasProject.id}/sharing/wake`, { mode: 'members', minIntervalMs: 0 });
  assert.equal(opened.status, 200, opened.text);
  const second = await jose.send('POST', `/api/chats/${joseChat}/mesh/messages`, { to: anaPerson, toChat: anaChat.id, text: 'the schema moved to v2' });
  const secondId = (second.body as MeshSendResult).id;
  const woke = await until("Ana's chat woken", async () => (await ana.get<MeshInboxMessage[]>(`/api/chats/${anaChat.id}/mesh/inbox`)).find((m) => m.id === secondId && m.state === 'delivered'), 60_000);
  assert.equal(woke.woke, true);

  // ---- A chat's token acts for its own chat only, and a chat outside a shared project is told so
  mkdirSync(join(scratch, 'jose-elsewhere'), { recursive: true });
  const loose = (await jose.send('POST', '/api/chats', { prompt: 'hello', cwd: join(scratch, 'jose-elsewhere') })).body as { id?: string };
  if (loose.id) assert.equal(code((await jose.send('GET', `/api/chats/${loose.id}/mesh/claims`)).body), 'not-shared');

  // ---- Jose's chat ends: its claims go at once on Ana's device, not after the TTL
  writeFileSync(release, '');
  assert.equal((await jose.send('POST', `/api/chats/${joseChat}/stop`)).status < 300, true);
  await until("Jose's claims released on Ana's device", async () => {
    const view = await ana.get<MeshClaimsView>(`/api/chats/${anaChat.id}/mesh/claims`);
    return view.claims.every((c) => c.holder.person !== josePerson);
  });
  const free = (await ana.send('POST', `/api/chats/${anaChat.id}/mesh/claims`, { branch: 'task/split-api' })).body as MeshClaimResult;
  assert.equal(free.taken.length, 1);
});
