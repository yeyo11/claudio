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
import type { ClaudioEvent, JoinSharedProjectResult, MeshStatus, Project, SharedProject, SharedProjectInvite, SharedProjectTicket, SharedProjectView, WorkItem, WorkItemDetail } from '@claudio/shared';
import { buildApp } from '../src/app.ts';

/*
 * Two cores sharing a project over the real `claudio-mesh` daemon (crates/claudio-mesh), built with
 * `cargo build` when cargo is on the PATH (or taken from CLAUDIO_MESH_TEST_BIN), skipped otherwise,
 * and in CI unless a binary is given or already built (as me-mesh-daemon.test.ts). Jose and Ana are
 * two people, each on a wrapper of their own on loopback with relays off, each with a checkout of the
 * same repository, a local bare one. Jose shares his project and invites Ana; she joins from the
 * ticket onto her checkout; both edit the same item at once, through the work item routes, and the
 * two boards converge; then Ana leaves and Jose removes her.
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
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
const scratch = mkdtempSync(join(tmpdir(), 'shared-mesh-'));
const wrappers: Array<{ app: FastifyInstance; core: Core }> = [];
after(async () => {
  for (const { app, core } of wrappers) {
    await app.close();
    await core.shutdown();
  }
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
  events: ClaudioEvent[];
  send: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: unknown; text: string }>;
  get: <T>(url: string) => Promise<T>;
}

async function wrapper(name: string, bin: string): Promise<Wrapper> {
  const root = join(scratch, name);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: bin, relay: 'off', bind: ['127.0.0.1:0'] }));
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: dataDir,
      CLAUDIO_SECRET_KEY: randomBytes(32).toString('hex'),
    }),
  );
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  wrappers.push({ app, core });
  const events: ClaudioEvent[] = [];
  core.events.subscribe((event) => events.push(event));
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
  return { core, events, send, get };
}

function checkout(path: string, remote: string): void {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', path]);
  execFileSync('git', ['-C', path, 'remote', 'add', 'origin', remote]);
}

const code = (body: unknown): string | undefined => (body as { code?: string } | null)?.code;

test('two cores share a project, edit the same item at once and converge', { timeout: BUILD_TIMEOUT_MS + 240_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }
  const remote = join(scratch, 'board.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);

  // ---- Jose shares his project, with its items
  const jose = await wrapper('Jose', found.bin);
  checkout(join(scratch, 'jose-board'), remote);
  const josesProject = (await jose.send('POST', '/api/projects/import', { path: join(scratch, 'jose-board'), name: 'Board', modules: ['board'] })).body as Project;
  const first = (await jose.send('POST', `/api/projects/${josesProject.id}/work-items`, { title: 'Ship shared projects', status: 'todo' })).body as WorkItem;
  const shared = await jose.send('POST', `/api/projects/${josesProject.id}/sharing`, {});
  assert.equal(shared.status, 201, shared.text);
  const sharedProject = shared.body as SharedProject;
  assert.equal(sharedProject.role, 'owner');
  assert.equal(sharedProject.items, 1);
  assert.ok(jose.events.some((e) => e.type === 'mesh.project' && e.change === 'shared'));

  // ---- Ana, a person of her own, with a checkout of the same repository
  const ana = await wrapper('Ana', found.bin);
  const anaPerson = (await ana.get<MeshStatus>('/api/me')).identity?.person;
  assert.ok(anaPerson);
  checkout(join(scratch, 'ana-board'), remote);
  const anasProject = (await ana.send('POST', '/api/projects/import', { path: join(scratch, 'ana-board'), name: 'Board (Ana)', modules: ['board'] })).body as Project;

  const invited = await jose.send('POST', `/api/projects/${josesProject.id}/sharing/invites`, { person: anaPerson, name: 'Ana' });
  assert.equal(invited.status, 201, invited.text);
  const { ticket } = invited.body as SharedProjectInvite;
  assert.equal(code((await jose.send('POST', '/api/shared-projects/join', { ticket })).body), 'not-invitee', 'a ticket admits its invitee only');

  const read = await ana.send('POST', '/api/shared-projects/inspect', { ticket });
  assert.equal(read.status, 200, read.text);
  const ticketView = read.body as SharedProjectTicket;
  assert.equal(ticketView.forMe, true);
  assert.deepEqual(ticketView.checkouts.map((c) => c.projectId), [anasProject.id]);
  const joined = await ana.send('POST', '/api/shared-projects/join', { ticket });
  assert.equal(joined.status, 201, joined.text);
  assert.equal((joined.body as JoinSharedProjectResult).shared.projectId, anasProject.id);
  assert.equal((joined.body as JoinSharedProjectResult).shared.role, 'member');

  // ---- Jose's item reaches Ana's board, live
  const onAna = await until("Jose's item on Ana's board", async () =>
    (await ana.get<WorkItem[]>(`/api/projects/${anasProject.id}/work-items`)).find((i) => i.title === 'Ship shared projects'),
  );
  assert.equal(onAna.status, 'todo');

  // ---- Both edit the same item at once, each through their own wrapper
  const [fromJose, fromAna] = await Promise.all([
    jose.send('PATCH', `/api/work-items/${first.id}`, { title: 'Ship it (Jose)' }),
    ana.send('PATCH', `/api/work-items/${onAna.id}`, { title: 'Ship it (Ana)', priority: 'high' }),
  ]);
  assert.equal(fromJose.status, 200, fromJose.text);
  assert.equal(fromAna.status, 200, fromAna.text);
  const moved = await ana.send('POST', `/api/work-items/${onAna.id}/move`, { status: 'in_progress' });
  assert.equal(moved.status, 200, moved.text);
  const comment = await jose.send('POST', `/api/work-items/${first.id}/comments`, { body: 'On it with you' });
  assert.equal(comment.status, 201, comment.text);

  // ---- The two boards converge: one title, Ana's priority and move, Jose's comment, one hash
  const converged = await until('the two boards to converge', async () => {
    const [a, b] = await Promise.all([jose.get<WorkItemDetail>(`/api/work-items/${first.id}`), ana.get<WorkItemDetail>(`/api/work-items/${onAna.id}`)]);
    const [ha, hb] = await Promise.all([jose.get<SharedProjectView>(`/api/projects/${josesProject.id}/sharing`), ana.get<SharedProjectView>(`/api/projects/${anasProject.id}/sharing`)]);
    const same = a.title === b.title && a.priority === b.priority && a.status === b.status && a.comments.length === b.comments.length && ha.shared?.hash === hb.shared?.hash;
    return same && a.priority === 'high' && a.status === 'in_progress' && a.comments.length === 1 ? { a, b } : null;
  });
  assert.ok(['Ship it (Jose)', 'Ship it (Ana)'].includes(converged.a.title), converged.a.title);
  assert.equal(converged.b.comments[0]?.body, 'On it with you');
  assert.ok(converged.b.comments[0]?.author.person, "on Ana's side the comment is Jose's");
  assert.equal(converged.a.history.find((h) => h.change === 'priority')?.actor.person, anaPerson, "on Jose's side the priority is Ana's");
  assert.ok(jose.events.some((e) => e.type === 'workitem.moved' && e.itemId === first.id && e.status === 'in_progress'), "Ana's move is a workitem.moved event on Jose's side");

  // ---- An item Ana creates reaches Jose
  const anas = await ana.send('POST', `/api/projects/${anasProject.id}/work-items`, { title: "Ana's follow-up", assignees: [anaPerson] });
  assert.equal(anas.status, 201, anas.text);
  const onJose = await until("Ana's item on Jose's board", async () => (await jose.get<WorkItem[]>(`/api/projects/${josesProject.id}/work-items`)).find((i) => i.title === "Ana's follow-up"));
  assert.deepEqual(onJose.assignees, [anaPerson]);

  // ---- Ana leaves on her device and keeps her items; Jose removes her
  const left = await ana.send('DELETE', `/api/projects/${anasProject.id}/sharing`);
  assert.equal(left.status, 200, left.text);
  assert.equal((left.body as SharedProjectView).shared, null);
  assert.equal((await ana.get<WorkItem[]>(`/api/projects/${anasProject.id}/work-items`)).length, 2);
  assert.equal(code((await jose.send('DELETE', `/api/projects/${josesProject.id}/sharing`)).body), 'owner');
  const removed = await jose.send('DELETE', `/api/projects/${josesProject.id}/sharing/members/${anaPerson}`);
  assert.equal(removed.status, 200, removed.text);
  assert.equal((removed.body as SharedProject).members.find((m) => m.person === anaPerson)?.role, null);
});
