import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ClaudioEvent } from '@claudio/shared';
import { Db } from '../src/db.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import { MeshError } from '../src/mesh/protocol.ts';
import { MeshService } from '../src/mesh/service.ts';
import { MESH_BIN_ENV } from '../src/mesh/supervisor.ts';
import { SecretVault } from '../src/secret-vault.ts';
import { SharedProjectError, SharedProjects } from '../src/shared-projects.ts';
import { WorkItemError, WorkItemService } from '../src/work-items.ts';
import { tempConfig } from './helpers.ts';
import { confirmEverySignature } from './mesh-confirm.ts';

/*
 * Shared projects in the core over the real `claudio-mesh` daemon, built with `cargo build` when
 * cargo is on the PATH (or taken from CLAUDIO_MESH_TEST_BIN), skipped otherwise, and in CI unless a
 * binary is given or already built (as mesh-daemon.test.ts). One device on loopback with relays off,
 * its git remote a local bare repository: a project shared with its items, the daemon's projection
 * equal to the rows, edits sent as ops, Done refused to an agent by both the core and the daemon, an
 * invite read on the owner's side, and the owner refused leaving. Two devices converging are
 * apps/api/test/shared-projects-daemon.test.ts.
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
const scratch = mkdtempSync(join(tmpdir(), 'shared-projects-daemon-'));
const stops: Array<() => Promise<void>> = [];
after(async () => {
  for (const stop of stops) await stop();
  rmSync(scratch, { recursive: true, force: true });
});

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

test('a project shared through the real daemon: its items as ops, edits sent, Done kept from an agent', { timeout: BUILD_TIMEOUT_MS + 120_000, ...('skip' in found ? { skip: found.skip } : {}) }, async () => {
  if (!('bin' in found)) return;
  if (!process.env.CLAUDIO_MESH_TEST_BIN && !process.env[MESH_BIN_ENV]) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }

  // The remote and the checkout
  const remote = join(scratch, 'board.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const checkout = join(scratch, 'board');
  mkdirSync(checkout);
  git(checkout, 'init', '-q');
  git(checkout, 'remote', 'add', 'origin', remote);

  // The daemon, with the person
  const dataDir = join(scratch, 'device');
  const vault = new SecretVault({ dataDir, secretKey: randomBytes(32).toString('hex') });
  const service = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, binPath: found.bin, args: ['--bind', '127.0.0.1:0', '--relay', 'off'], deviceName: 'A' });
  stops.push(() => service.stop());
  confirmEverySignature((listener) => service.on(listener), (id) => service.approveSignature(id));
  service.start();
  await service.ready();
  await service.createPerson('Jose', 'A');

  // The core's side: rows, the shared projects and their events
  const config = tempConfig();
  const db = new Db(config);
  const events: ClaudioEvent[] = [];
  const observers = new Set<(event: ClaudioEvent) => void>();
  let id = 0;
  const emit = (input: ClaudioEventInput): void => {
    id += 1;
    const event = { ...input, id, at: new Date().toISOString() } as ClaudioEvent;
    events.push(event);
    for (const o of observers) o(event);
  };
  let shared: SharedProjects | null = null;
  const items = new WorkItemService({ db, project: () => ({ keyPrefix: 'BRD', columnLimits: {} }), emit, shared: (projectId) => shared?.policy(projectId) ?? null });
  shared = new SharedProjects({
    dataDir: config.dataDir,
    db,
    mesh: { onEvent: (listener) => service.on(listener), projectService: () => service, get status() { return service.status; } },
    items,
    project: (projectId) => (projectId === 'p1' ? { id: 'p1', name: 'Board', path: checkout } : null),
    projects: () => [{ id: 'p1', name: 'Board', path: checkout }],
    observe: (listener) => {
      observers.add(listener);
      return () => void observers.delete(listener);
    },
    emit,
  });
  shared.start();
  stops.unshift(() => shared?.stop() ?? Promise.resolve());

  const epic = items.create('p1', { title: 'Phase 3', type: 'epic' });
  const docs = items.create('p1', { title: 'Write the docs', epicId: epic.id, status: 'todo', labels: ['docs'] });
  items.comment(docs.id, { body: 'Start with the routes' });

  const view = await shared.share('p1', {});
  assert.equal(view.role, 'owner');
  assert.equal(view.remote, remote);
  assert.equal(view.items, 2);
  assert.equal(view.members.length, 1);
  assert.equal(view.members[0]?.me, true);
  const meshProject = view.meshProject;

  // The daemon's projection holds what the rows hold
  const state = await service.project('project.state', { project: meshProject });
  const byTitle = new Map(state.items.map((i) => [i.fields.title, i]));
  assert.equal(byTitle.get('Write the docs')?.fields.epic, byTitle.get('Phase 3')?.id, 'the epic is the shared item');
  assert.deepEqual(byTitle.get('Write the docs')?.fields.labels, ['docs']);
  assert.equal(byTitle.get('Write the docs')?.comments[0]?.text, 'Start with the routes');

  // An edit and a move become ops; the rows keep the projection's rank
  items.update(docs.id, { title: 'Write the shared docs', acceptanceCriteria: [{ text: 'Every route has a row' }] });
  items.move(docs.id, { status: 'in_progress' });
  await shared.settled();
  const after = await until('the edit in the projection', async () => {
    const s = await service.project('project.state', { project: meshProject });
    const item = s.items.find((i) => i.fields.title === 'Write the shared docs');
    return item?.fields.status === 'in_progress' ? item : null;
  });
  assert.deepEqual(after.fields.criteria, [{ text: 'Every route has a row', checked: false }]);
  await until('the rows to follow the projection', async () => {
    await shared?.settled();
    return items.find(docs.id)?.rank === after.rank;
  });

  // Done: the core refuses an agent before the daemon is asked, and the daemon refuses one too
  const agent = { actor: { kind: 'agent' as const, role: null }, cause: { kind: 'chat' as const, chatId: 'chat-1', orchestrationId: null, taskId: null, event: 'chat.write' } };
  assert.throws(() => items.move(docs.id, { status: 'done' }, agent), (err: unknown) => err instanceof WorkItemError && err.statusCode === 403);
  await assert.rejects(
    service.project('project.append', { project: meshProject, ops: [{ type: 'item.move', item: after.id, status: 'done' }], chat: 'chat-1' }),
    (err: unknown) => err instanceof MeshError && err.reason === 'forbidden',
  );
  items.move(docs.id, { status: 'done' });
  await until('Done set by the person', async () => {
    const s = await service.project('project.state', { project: meshProject });
    return s.items.find((i) => i.id === after.id)?.fields.status === 'done';
  });

  // An invite for another person: read on this side, it is not for this person
  const { publicKey } = generateKeyPairSync('ed25519');
  const ana = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('hex');
  const invite = await shared.invite('p1', { person: ana, name: 'Ana', role: 'viewer' });
  assert.match(invite.ticket, /^claudio-invite:1:/);
  assert.equal(invite.role, 'viewer');
  const read = await shared.inspect({ ticket: invite.ticket });
  assert.equal(read.forMe, false);
  assert.equal(read.inviteeName, 'Ana');
  assert.equal(read.joinedAs, 'p1');
  await assert.rejects(shared.join({ ticket: invite.ticket }), (err: unknown) => err instanceof SharedProjectError && err.reason === 'not-invitee');
  const members = await shared.sharing('p1');
  assert.deepEqual(members.shared?.members.map((m) => [m.name, m.role]), [
    ['Jose', 'owner'],
    ['Ana', 'viewer'],
  ]);
  await assert.rejects(shared.leave('p1'), (err: unknown) => err instanceof SharedProjectError && err.reason === 'owner');
  assert.ok(events.some((e) => e.type === 'mesh.project' && e.change === 'shared'));
});
