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
import type { ClaudioEvent, JoinSharedProjectResult, MeshEnrolStarted, MeshEnrolRequest, MeshStatus, Project, SharedProject, SharedProjectInvite, SharedProjectTicket, SharedProjectView, WorkItem } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import type { MeshProjectMember } from '../../../packages/core/src/mesh/protocol.ts';
import { confirmEverySignature } from '../../../packages/core/test/mesh-confirm.ts';

/*
 * One person's two devices and a shared project over the real `claudio-mesh` daemon
 * (crates/claudio-mesh), built with `cargo build` when cargo is on the PATH (or taken from
 * CLAUDIO_MESH_TEST_BIN), skipped otherwise, and in CI unless a binary is given or already built (as
 * shared-projects-daemon.test.ts). A creates the person and enrols B by code; each has a checkout of
 * the same repository, a local bare one, with the same board. A shares the project and asks for a
 * ticket for its own person; B joins with it as the owner, sends none of its items, takes A's as
 * they arrive instead of writing them twice, and the two exchange new items; then B leaves on its own,
 * while A, which holds the person key, does not (docs/mesh-projects.md).
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const FAKE_SHARED = new URL('../../../packages/core/test/fixtures/fake-mesh-shared.mjs', import.meta.url).href;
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
const scratch = mkdtempSync(join(tmpdir(), 'own-devices-'));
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
  // An injected request has no socket for the peer check to find, which `mode: none` refuses on
  // the person key's routes (security.ts, PERSON_KEY_ROUTES): this process is the person here
  core.terminals.peer.check = () => 'not-agent';
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  wrappers.push({ app, core });
  // The person confirms what the person key signs as soon as it waits: this test is about something else
  confirmEverySignature((listener) => core.mesh.onEvent(listener), (id) => core.mesh.approveSignature(id));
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
  return { core, send, get };
}

/** A checkout of the repository, imported as a project, with the board each device has */
async function board(w: Wrapper, name: string, remote: string, titles: string[]): Promise<Project> {
  const path = join(scratch, `${name}-board`);
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', path]);
  execFileSync('git', ['-C', path, 'remote', 'add', 'origin', remote]);
  const project = (await w.send('POST', '/api/projects/import', { path, name: 'Board', modules: ['board'] })).body as Project;
  for (const title of titles) assert.equal((await w.send('POST', `/api/projects/${project.id}/work-items`, { title, status: 'todo' })).status, 201);
  return project;
}

/** One person on two devices: `first` creates them, `second` is enrolled by the code it shows, typed on the first */
async function twoDevices(first: string, second: string, bin: string): Promise<{ a: Wrapper; b: Wrapper; person: string; bDevice: string }> {
  const a = await wrapper(first, bin);
  assert.equal((await a.send('POST', '/api/me', { personName: 'Jose', deviceName: first })).status, 201);
  const person = (await a.get<MeshStatus>('/api/me')).identity?.person;
  assert.ok(person);
  const qr = await until(`${first} to show its QR payload`, async () => (await a.get<MeshStatus>('/api/me')).identity?.qr);
  const b = await wrapper(second, bin);
  assert.equal((await a.send('POST', '/api/devices/enrol/open', {})).status, 200);
  const start = await b.send('POST', '/api/devices/enrol/start', { qr, deviceName: second });
  assert.equal(start.status, 200, start.text);
  const started = start.body as MeshEnrolStarted;
  await until(`the request on ${first}`, async () => (await a.get<MeshEnrolRequest[]>('/api/devices/enrol/pending')).some((r) => r.device === started.deviceId));
  const approved = await a.send('POST', '/api/devices/enrol/approve', { device: started.deviceId, code: started.code });
  assert.equal(approved.status, 200, approved.text);
  await until(`${second} enrolled`, async () => (await b.get<MeshStatus>('/api/me')).identity?.state === 'enrolled');
  assert.equal((await b.get<MeshStatus>('/api/me')).identity?.person, person, 'one person, two devices');
  return { a, b, person, bDevice: started.deviceId };
}

const code = (body: unknown): string | undefined => (body as { code?: string } | null)?.code;
const titles = (items: WorkItem[]): string[] => items.map((i) => i.title).sort();

test("the owner's second device joins the owner's shared project with the owner's ticket, without doubling the board", { timeout: BUILD_TIMEOUT_MS + 240_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }

  const { a, b, person } = await twoDevices('A', 'B', found.bin);

  // ---- Both checkouts hold the same board; B has one item of its own
  const remote = join(scratch, 'board.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const onA = await board(a, 'a', remote, ['Ship it', 'Write the docs']);
  const onB = await board(b, 'b', remote, ['Ship it', 'Write the docs', 'Only on B']);

  // ---- A shares the project, then asks for a ticket for its own person, which 0.26.1 refused
  // (`400 mesh-bad-params`, "person: the owner is already in")
  const shared = await a.send('POST', `/api/projects/${onA.id}/sharing`, {});
  assert.equal(shared.status, 201, shared.text);
  const withRole = await a.send('POST', `/api/projects/${onA.id}/sharing/invites`, { person, role: 'member' });
  assert.equal(withRole.status, 400, withRole.text);
  assert.equal(code(withRole.body), 'bad-request');
  const invited = await a.send('POST', `/api/projects/${onA.id}/sharing/invites`, { person });
  assert.equal(invited.status, 201, invited.text);
  const invite = invited.body as SharedProjectInvite;
  assert.deepEqual([invite.person, invite.name, invite.role], [person, 'Jose', 'owner']);

  // ---- B reads it and joins, as the owner, sending none of its items
  const read = await b.send('POST', '/api/shared-projects/inspect', { ticket: invite.ticket });
  assert.equal(read.status, 200, read.text);
  const ticketView = read.body as SharedProjectTicket;
  assert.deepEqual([ticketView.role, ticketView.forMe, ticketView.checkouts.map((c) => c.projectId)], ['owner', true, [onB.id]]);
  const joined = await b.send('POST', '/api/shared-projects/join', { ticket: invite.ticket });
  assert.equal(joined.status, 201, joined.text);
  const result = joined.body as JoinSharedProjectResult;
  assert.deepEqual([result.shared.projectId, result.shared.role, result.itemsShared], [onB.id, 'owner', 0]);

  // ---- A's items reach B, live, and B's own rows take them: nothing is doubled on either side
  await until("A's items taken by B's rows", async () => (await b.get<WorkItem[]>(`/api/projects/${onB.id}/work-items`)).filter((i) => i.sharedId).length === 2);
  assert.deepEqual(titles(await b.get<WorkItem[]>(`/api/projects/${onB.id}/work-items`)), ['Only on B', 'Ship it', 'Write the docs']);
  assert.deepEqual(titles(await a.get<WorkItem[]>(`/api/projects/${onA.id}/work-items`)), ['Ship it', 'Write the docs']);

  // ---- New items travel both ways between the owner's devices
  assert.equal((await b.send('POST', `/api/projects/${onB.id}/work-items`, { title: 'From B', status: 'todo' })).status, 201);
  await until("B's item on A", async () => (await a.get<WorkItem[]>(`/api/projects/${onA.id}/work-items`)).some((i) => i.title === 'From B'));
  assert.equal((await a.send('POST', `/api/projects/${onA.id}/work-items`, { title: 'From A', status: 'todo' })).status, 201);
  await until("A's item on B", async () => (await b.get<WorkItem[]>(`/api/projects/${onB.id}/work-items`)).some((i) => i.title === 'From A'));
  assert.deepEqual(titles(await a.get<WorkItem[]>(`/api/projects/${onA.id}/work-items`)), ['From A', 'From B', 'Ship it', 'Write the docs']);

  // ---- One member, the owner, with both devices; and no pending invite for the owner's own ticket
  const view = await until('both devices listed on A', async () => {
    const shown = (await a.get<SharedProjectView>(`/api/projects/${onA.id}/sharing`)).shared as SharedProject | null;
    return shown?.members.length === 1 && shown.members[0]?.devices.length === 2 ? shown : null;
  });
  assert.equal(view.members[0]?.role, 'owner');
  assert.deepEqual((await a.get<{ invites: unknown[] }>(`/api/projects/${onA.id}/sharing/invites`)).invites, []);

  // ---- Leaving: A holds the person key and keeps today's refusal; B, joined with the owner's
  // ticket, leaves on its own, and the membership and A's board are untouched
  const fromA = await a.send('DELETE', `/api/projects/${onA.id}/sharing`);
  assert.equal(fromA.status, 409, fromA.text);
  assert.equal(code(fromA.body), 'owner');
  const fromB = await b.send('DELETE', `/api/projects/${onB.id}/sharing`);
  assert.equal(fromB.status, 200, fromB.text);
  assert.equal((fromB.body as SharedProjectView).shared, null);
  assert.deepEqual(titles(await b.get<WorkItem[]>(`/api/projects/${onB.id}/work-items`)), ['From A', 'From B', 'Only on B', 'Ship it', 'Write the docs'], "B's rows stay, its own");
  const still = (await a.get<SharedProjectView>(`/api/projects/${onA.id}/sharing`)).shared as SharedProject | null;
  assert.deepEqual(still?.members.map((m) => [m.person, m.role]), [[person, 'owner']], 'the membership is untouched');
});

/** A member's devices as `project.members` answers them: each field and its type, the revoked one last */
function deviceShapes(devices: MeshProjectMember['devices']): Array<Record<string, string>> {
  return [...devices]
    .sort((x, y) => Number(x.revoked === true) - Number(y.revoked === true))
    .map((d) => Object.fromEntries(Object.entries(d).sort(([x], [y]) => x.localeCompare(y)).map(([key, value]) => [key, key === 'revoked' ? String(value) : typeof value])));
}

/** The same owner with two devices, one revoked, as the fake the browser suite runs answers it */
async function fakeOwnerDevices(): Promise<MeshProjectMember['devices']> {
  const fake = (await import(FAKE_SHARED)) as {
    ensureShared(dir: string): string;
    createProject(dir: string, who: Record<string, unknown>): { id: string };
    phantomJoin(dir: string, project: string, who: Record<string, unknown>): void;
    phantomDeviceWrite(dir: string, who: Record<string, unknown>): void;
    phantomDeviceRevoke(dir: string, device: string): void;
    readProject(dir: string, project: string): unknown;
    membersOf(p: unknown, dir: string): MeshProjectMember[];
  };
  const dir = join(scratch, 'fake-shared');
  fake.ensureShared(dir);
  const who = { person: 'a'.repeat(64), personName: 'Jose', device: 'b'.repeat(64), deviceName: 'C' };
  fake.phantomDeviceWrite(dir, who);
  const project = fake.createProject(dir, { name: 'Board', remote: null, ...who });
  const lost = { ...who, device: 'c'.repeat(64), deviceName: 'D' };
  fake.phantomJoin(dir, project.id, lost);
  fake.phantomDeviceRevoke(dir, lost.device);
  const owner = fake.membersOf(fake.readProject(dir, project.id), dir).find((m) => m.person === who.person);
  assert.ok(owner);
  return owner.devices;
}

// L5 of the own-devices review: the browser suite reads a revoked device off the fake, so the fake's
// `project.members[].devices` must be what the real daemon answers
test('the fake daemon marks a revoked device in project.members as the real daemon does', { timeout: BUILD_TIMEOUT_MS + 240_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }
  const { a, b, person, bDevice } = await twoDevices('C', 'D', found.bin);
  const remote = join(scratch, 'revoked.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const onA = await board(a, 'c', remote, ['Ship it']);
  const onB = await board(b, 'd', remote, ['Ship it']);
  assert.equal((await a.send('POST', `/api/projects/${onA.id}/sharing`, {})).status, 201);
  const invite = (await a.send('POST', `/api/projects/${onA.id}/sharing/invites`, { person })).body as SharedProjectInvite;
  assert.equal((await b.send('POST', '/api/shared-projects/join', { ticket: invite.ticket })).status, 201);
  const view = await until('both devices listed on C', async () => {
    const shown = (await a.get<SharedProjectView>(`/api/projects/${onA.id}/sharing`)).shared as SharedProject | null;
    return shown?.members[0]?.devices.length === 2 ? shown : null;
  });
  assert.ok(onB.id);

  const revoked = await a.send('DELETE', `/api/devices/${bDevice}?reason=lost`);
  assert.equal(revoked.status, 200, revoked.text);
  const devices = await until('the revoked device marked in project.members', async () => {
    const answered = await a.core.mesh.projectService().project('project.members', { project: view.meshProject });
    const owner = answered.members.find((m) => m.person === person);
    return owner?.devices.some((d) => d.device === bDevice && d.revoked === true) ? owner.devices : null;
  });

  assert.deepEqual(deviceShapes(await fakeOwnerDevices()), deviceShapes(devices));
});
