import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig, MESH_BIN_ENV, MESH_SETTINGS_FILE } from '@claudio/core';
import type { ForYouPage, MeshStatus, Project, SharedProjectIntake, SharedProjectInvite, SharedTrackerSync, TrackerImportResult, WorkItem, WorkItemDetail } from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { confirmEverySignature } from '../../../packages/core/test/mesh-confirm.ts';

/*
 * Two cores syncing one YouTrack against a shared project, over the real `claudio-mesh` daemon on
 * loopback with relays off (built with `cargo build` when cargo is on the PATH, or taken from
 * CLAUDIO_MESH_TEST_BIN; skipped otherwise, and in CI unless a binary is given or already built, as
 * shared-projects-daemon.test.ts), and the fake `youtrack-app` the e2e suite uses
 * (e2e/fake-trackers), whose state both cores share. Jose and Ana both have YouTrack configured;
 * Jose's device takes the sync, Jose imports an issue, Ana sees the item with its issue, and Ana's
 * move reaches YouTrack once, through Jose's device. Then the owner's intake policy: an import is the
 * person's create, tagged as the tracker's, so it counts where agents may not create, and it arrives
 * assigned to the people the policy names, as Claudio's act rather than an agent's.
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const FAKE_YOUTRACK = resolve(fileURLToPath(new URL('../../../e2e/fake-trackers/youtrack-app', import.meta.url)));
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
const scratch = mkdtempSync(join(tmpdir(), 'mesh-trackers-'));
const wrappers: Array<{ app: FastifyInstance; core: Core }> = [];
const stateDirBefore = process.env.FAKE_STATE_DIR;
after(async () => {
  for (const { app, core } of wrappers) {
    await app.close();
    await core.shutdown();
  }
  if (stateDirBefore === undefined) delete process.env.FAKE_STATE_DIR;
  else process.env.FAKE_STATE_DIR = stateDirBefore;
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
  send: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: unknown; text: string }>;
  get: <T>(url: string) => Promise<T>;
}

async function wrapper(name: string, bin: string): Promise<Wrapper> {
  const root = join(scratch, name);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: bin, relay: 'off', bind: ['127.0.0.1:0'] }));
  writeFileSync(join(dataDir, 'trackers.json'), JSON.stringify({ trackers: { youtrack: { enabled: true, binaryPath: FAKE_YOUTRACK } } }));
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
  return { send, get };
}

/** A project on a checkout of the remote */
async function checkout(w: Wrapper, path: string, remote: string, name: string): Promise<Project> {
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', path]);
  execFileSync('git', ['-C', path, 'remote', 'add', 'origin', remote]);
  return (await w.send('POST', '/api/projects/import', { path, name, modules: ['board'] })).body as Project;
}

/** YouTrack signed in on the wrapper and chosen as the project's tracker */
async function withYoutrack(w: Wrapper, project: Project): Promise<void> {
  const credentials = await w.send('PUT', '/api/trackers/youtrack/credentials', { host: 'https://yt.example', token: 'perm-good' });
  assert.equal(credentials.status, 200, credentials.text);
  const tracker = await w.send('PUT', `/api/projects/${project.id}/tracker`, { id: 'youtrack', scope: 'PROJ', query: '', statusMap: { in_progress: 'In Progress', in_review: 'To Verify', done: 'Done' } });
  assert.equal(tracker.status, 200, tracker.text);
}

const code = (body: unknown): string | undefined => (body as { code?: string } | null)?.code;

/** The State writes the fake YouTrack took, from its call log */
function stateWrites(): Array<{ args: string[] }> {
  const file = join(scratch, 'fake-trackers', 'youtrack.calls');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args: string[] })
    .filter((call) => call.args.includes('--method') && call.args[call.args.indexOf('--method') + 1] === 'POST');
}

test('one member imports through the device that syncs, the other sees the items, and their edit reaches the tracker once', { timeout: BUILD_TIMEOUT_MS + 240_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }
  // One YouTrack for both: the fake keeps its issues and its call log here
  process.env.FAKE_STATE_DIR = scratch;
  const remote = join(scratch, 'board.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);

  // ---- Jose shares his project; his device takes the sync of YouTrack
  const jose = await wrapper('Jose', found.bin);
  const josesProject = await checkout(jose, join(scratch, 'jose-board'), remote, 'Board');
  await withYoutrack(jose, josesProject);
  const shared = await jose.send('POST', `/api/projects/${josesProject.id}/sharing`, {});
  assert.equal(shared.status, 201, shared.text);
  await until('Jose to sync YouTrack', async () => (await jose.get<SharedTrackerSync>(`/api/projects/${josesProject.id}/sharing/trackers`)).owners.find((o) => o.tracker === 'youtrack' && o.me));

  // ---- Ana joins with YouTrack configured too: the sync stays on Jose's device
  const ana = await wrapper('Ana', found.bin);
  const anaPerson = (await ana.get<MeshStatus>('/api/me')).identity?.person;
  assert.ok(anaPerson);
  const anasProject = await checkout(ana, join(scratch, 'ana-board'), remote, 'Board (Ana)');
  const invited = await jose.send('POST', `/api/projects/${josesProject.id}/sharing/invites`, { person: anaPerson, name: 'Ana' });
  assert.equal(invited.status, 201, invited.text);
  const joined = await ana.send('POST', '/api/shared-projects/join', { ticket: (invited.body as SharedProjectInvite).ticket });
  assert.equal(joined.status, 201, joined.text);
  await until("Ana to read Jose's device as the owner", async () => (await ana.get<SharedTrackerSync>(`/api/projects/${anasProject.id}/sharing/trackers`)).owners.find((o) => o.tracker === 'youtrack' && o.personName === 'Jose' && !o.stale));
  await withYoutrack(ana, anasProject);
  // A configured device that reads a held sync leaves it where it is
  await new Promise((r) => setTimeout(r, 4_000));
  const onAna = (await ana.get<SharedTrackerSync>(`/api/projects/${anasProject.id}/sharing/trackers`)).owners.find((o) => o.tracker === 'youtrack');
  assert.equal(onAna?.personName, 'Jose');
  assert.equal(onAna?.me, false);
  const refused = await ana.send('POST', `/api/projects/${anasProject.id}/tracker/import`, { keys: ['PROJ-1'] });
  assert.equal(refused.status, 409, refused.text);
  assert.equal(code(refused.body), 'not-sync-owner');

  // ---- Jose imports; Ana's board gets the item with its issue, id and address
  const imported = await jose.send('POST', `/api/projects/${josesProject.id}/tracker/import`, { keys: ['PROJ-1'] });
  assert.equal(imported.status, 200, imported.text);
  assert.equal((imported.body as TrackerImportResult).imported.length, 1);
  const item = await until("the issue on Ana's board", async () => (await ana.get<WorkItem[]>(`/api/projects/${anasProject.id}/work-items`)).find((i) => i.title === 'Checkout total ignores the coupon'));
  const linked = await until("the issue linked on Ana's item", async () => (await ana.get<WorkItemDetail>(`/api/work-items/${item.id}`)).issues?.find((i) => i.key === 'PROJ-1'));
  assert.equal(linked.externalId, '2-1');
  assert.equal(linked.url, 'https://yt.example/issue/PROJ-1');

  // ---- Ana moves it: YouTrack is written once, by Jose's device, and Ana reads the outcome
  assert.equal(stateWrites().length, 0);
  const moved = await ana.send('POST', `/api/work-items/${item.id}/move`, { status: 'in_progress' });
  assert.equal(moved.status, 200, moved.text);
  await until('YouTrack written', () => stateWrites().length > 0);
  await until("the outcome on Ana's issue", async () => (await ana.get<WorkItemDetail>(`/api/work-items/${item.id}`)).issues?.find((i) => i.key === 'PROJ-1' && i.syncState === 'synced' && i.state === 'In Progress'));
  await new Promise((r) => setTimeout(r, 2_000));
  assert.equal(stateWrites().length, 1, 'written once, whatever both devices heard');

  // ---- The owner's intake policy: only he creates, no agent does, and items arrive assigned to both
  const josePerson = (await jose.get<MeshStatus>('/api/me')).identity?.person;
  assert.ok(josePerson);
  const policy = await jose.send('PUT', `/api/projects/${josesProject.id}/sharing/intake/policy`, { create: 'owner', agents: false, arrival: 'people', arrivalPeople: [josePerson, anaPerson] });
  assert.equal(policy.status, 200, policy.text);
  await until("the policy on Ana's device", async () => {
    const intake = await ana.get<SharedProjectIntake>(`/api/projects/${anasProject.id}/sharing/intake`);
    return !intake.policy.agents && intake.policy.create === 'owner' && !intake.mayCreate;
  });

  // ---- Jose's import counts though agents may not create, and arrives assigned to both people
  const second = await jose.send('POST', `/api/projects/${josesProject.id}/tracker/import`, { keys: ['PROJ-2'] });
  assert.equal(second.status, 200, second.text);
  assert.equal((second.body as TrackerImportResult).imported.length, 1);
  const both = [josePerson, anaPerson].sort();
  const assigned = (i: WorkItem): boolean => JSON.stringify(i.assignees.map((a) => (a.kind === 'person' ? a.person : a.kind)).sort()) === JSON.stringify(both);
  const arrived = await until("the import on Ana's board, assigned to both", async () => (await ana.get<WorkItem[]>(`/api/projects/${anasProject.id}/work-items`)).find((i) => i.title === 'Export orders as CSV' && assigned(i)));
  await until("the import assigned to both on Jose's board", async () => (await jose.get<WorkItem[]>(`/api/projects/${josesProject.id}/work-items`)).find((i) => i.title === 'Export orders as CSV' && assigned(i)));
  await until("the import's issue on Ana's item", async () => (await ana.get<WorkItemDetail>(`/api/work-items/${arrived.id}`)).issues?.find((i) => i.key === 'PROJ-2'));
  // Written by the device that syncs, so Claudio's own act on Ana's device, and it waits for her
  const detail = await ana.get<WorkItemDetail>(`/api/work-items/${arrived.id}`);
  assert.equal(detail.history.find((h) => h.change === 'created')?.actor.kind, 'system');
  const forAna = await until("the import in Ana's For you", async () => (await ana.get<ForYouPage>('/api/for-you')).entries.find((e) => e.item?.id === arrived.id));
  assert.ok(forAna.reasons.some((r) => r.kind === 'assigned'));
});
