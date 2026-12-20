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
import type {
  ClaudioEvent,
  ForYouPage,
  JournalEntry,
  JournalPage,
  JoinSharedProjectResult,
  MemorySearchResult,
  MeshStatus,
  Milestone,
  Project,
  SharedProject,
  SharedProjectApproval,
  SharedProjectIntake,
  SharedProjectInvite,
  SharedProjectTicket,
  SharedProjectView,
  WorkItem,
  WorkItemDetail,
} from '@claudio/shared';
import { buildApp } from '../src/app.ts';
import { confirmEverySignature } from '../../../packages/core/test/mesh-confirm.ts';

/*
 * Two cores sharing a project over the real `claudio-mesh` daemon (crates/claudio-mesh), built with
 * `cargo build` when cargo is on the PATH (or taken from CLAUDIO_MESH_TEST_BIN), skipped otherwise,
 * and in CI unless a binary is given or already built (as me-mesh-daemon.test.ts). Jose and Ana are
 * two people, each on a wrapper of their own on loopback with relays off, each with a checkout of the
 * same repository, a local bare one. Jose shares his project and invites Ana; she joins from the
 * ticket onto her checkout; both edit the same item at once, through the work item routes, and the
 * two boards converge; a decision and its approvals converge in both journals; then Ana leaves and
 * Jose removes her.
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
  // An injected request has no socket for the peer check to find, which `mode: none` refuses on
  // the person key's routes (security.ts, PERSON_KEY_ROUTES): this process is the person here
  core.terminals.peer.check = () => 'not-agent';
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  wrappers.push({ app, core });
  // The person confirms what the person key signs as soon as it waits: these tests are about something else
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
  const josesProject = (await jose.send('POST', '/api/projects/import', { path: join(scratch, 'jose-board'), name: 'Board', modules: ['board', 'memory'] })).body as Project;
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
  const anasProject = (await ana.send('POST', '/api/projects/import', { path: join(scratch, 'ana-board'), name: 'Board (Ana)', modules: ['board', 'memory'] })).body as Project;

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
  assert.deepEqual(onJose.assignees, [{ kind: 'person', person: anaPerson }]);
  assert.ok(onJose.sharedId, 'the shared id is served');
  assert.equal(onJose.sharedId, (anas.body as WorkItem).sharedId ?? (await ana.get<WorkItem>(`/api/work-items/${(anas.body as WorkItem).id}`)).sharedId, 'the same on both devices, where the key is not');

  // ---- A milestone and a relation travel: Jose's milestone and "blocks" reach Ana's rows
  const v1 = await jose.send('POST', `/api/projects/${josesProject.id}/milestones`, { name: 'v1' });
  assert.equal(v1.status, 201, v1.text);
  assert.equal((await jose.send('PATCH', `/api/work-items/${first.id}`, { milestoneId: (v1.body as Milestone).id })).status, 200);
  const related = await jose.send('POST', `/api/work-items/${first.id}/relations`, { type: 'blocks', itemId: onJose.id });
  assert.ok(related.status === 200 || related.status === 201, related.text);
  const anasFollowUp = (anas.body as WorkItem).id;
  await until('the milestone and the relation on Ana\'s board', async () => {
    const milestones = await ana.get<Milestone[]>(`/api/projects/${anasProject.id}/milestones`);
    const mine = await ana.get<WorkItemDetail>(`/api/work-items/${anasFollowUp}`);
    const shipped = await ana.get<WorkItemDetail>(`/api/work-items/${onAna.id}`);
    const local = milestones.find((m) => m.name === 'v1');
    return local && shipped.milestoneId === local.id && mine.relations.some((r) => r.type === 'blocked_by' && r.item.id === onAna.id);
  });

  // ---- The owner's intake policy: only the owner creates items, and they arrive assigned to Ana
  const policy = await jose.send('PUT', `/api/projects/${josesProject.id}/sharing/intake/policy`, { create: 'owner', arrival: 'people', arrivalPeople: [anaPerson] });
  assert.equal(policy.status, 200, policy.text);
  assert.equal(code((await ana.send('PUT', `/api/projects/${anasProject.id}/sharing/intake/policy`, { create: 'members' })).body), 'mesh-not-owner');
  await until('the policy on Ana\'s side', async () => !(await ana.get<SharedProjectIntake>(`/api/projects/${anasProject.id}/sharing/intake`)).mayCreate);
  const refused = await ana.send('POST', `/api/projects/${anasProject.id}/work-items`, { title: 'Not hers to make' });
  assert.equal(refused.status, 403, refused.text);
  const mine = await ana.send('PUT', `/api/projects/${anasProject.id}/sharing/intake/mine`, { mode: 'flow' });
  assert.equal(mine.status, 200, mine.text);
  assert.deepEqual({ ...(mine.body as SharedProjectIntake).mine, device: null }, { mode: 'flow', agent: null, device: null, here: true });
  const triage = await jose.send('POST', `/api/projects/${josesProject.id}/work-items`, { title: 'Triage me', status: 'backlog' });
  assert.equal(triage.status, 201, triage.text);
  const arrived = await until('the new item assigned to Ana on both sides', async () => {
    const onJoseSide = await jose.get<WorkItem>(`/api/work-items/${(triage.body as WorkItem).id}`);
    const onAnaSide = (await ana.get<WorkItem[]>(`/api/projects/${anasProject.id}/work-items`)).find((i) => i.title === 'Triage me');
    const assigned = (i: WorkItem | undefined) => JSON.stringify(i?.assignees) === JSON.stringify([{ kind: 'person', person: anaPerson }]);
    return assigned(onJoseSide) && assigned(onAnaSide) ? onAnaSide : null;
  });
  assert.equal(jose.core.sharedProjects.intakeOf(josesProject.id, anaPerson).mode, 'flow', "Ana's intake reached Jose's replica");
  const forYou = await ana.get<ForYouPage>('/api/for-you');
  assert.ok(forYou.entries.some((e) => e.item?.id === arrived?.id && e.shared && e.reasons.some((r) => r.kind === 'assigned')), JSON.stringify(forYou.entries.map((e) => e.item?.title)));

  // ---- Shared memory (docs/mesh-shared-memory.md): Jose asks for two approvals, so Ana's decision waits for his
  const rule = await jose.send('PUT', `/api/projects/${josesProject.id}/sharing/approval`, { approvers: 'members', required: 2 });
  assert.equal(rule.status, 200, rule.text);
  assert.equal(code((await ana.send('PUT', `/api/projects/${anasProject.id}/sharing/approval`, { approvers: 'owner' })).body), 'mesh-not-owner');
  await until("the approval rule on Ana's side", async () => (await ana.get<SharedProjectApproval>(`/api/projects/${anasProject.id}/sharing/approval`)).rule.required === 2);
  const decided = await ana.send('POST', `/api/projects/${anasProject.id}/journal`, {
    kind: 'decision',
    title: 'Keep the board in rows',
    decided: 'The rows are a copy of the projection',
    rejected: [{ option: 'Serve the board from the log', why: 'a second code path' }],
    itemId: anasFollowUp,
  });
  assert.equal(decided.status, 201, decided.text);
  const anasDecision = decided.body as JournalEntry;
  assert.ok(anasDecision.sharedId, 'answered once the log holds it');
  assert.equal(anasDecision.status, 'proposed');
  assert.equal(anasDecision.approvalsNeeded, 2);
  const journalOf = async (w: Wrapper, projectId: string) => (await w.get<JournalPage>(`/api/projects/${projectId}/journal`)).entries;
  const onJoseSide = await until("Ana's decision in Jose's journal", async () => (await journalOf(jose, josesProject.id)).find((e) => e.sharedId === anasDecision.sharedId));
  assert.equal(onJoseSide.status, 'proposed');
  assert.equal(onJoseSide.author.person, anaPerson, "on Jose's side the decision is Ana's");
  assert.equal(onJoseSide.decision?.title, 'Keep the board in rows');
  assert.deepEqual(onJoseSide.decision?.rejected, [{ option: 'Serve the board from the log', why: 'a second code path' }]);
  assert.equal(onJoseSide.itemId, onJose.id, 'the item it is about, by the shared id');
  assert.equal(onJoseSide.mayApprove, true);
  assert.equal(onJoseSide.text, anasDecision.text);
  // Jose approves it: both journals converge on a binding decision with both approvals
  const approved = await jose.send('POST', `/api/journal/${onJoseSide.id}/approve`);
  assert.equal(approved.status, 200, approved.text);
  assert.equal((approved.body as JournalEntry).status, 'approved');
  assert.equal(code((await jose.send('POST', `/api/journal/${onJoseSide.id}/approve`)).body), 'not-proposed');
  const onAnaSide = await until("Jose's approval on Ana's side", async () => (await journalOf(ana, anasProject.id)).find((e) => e.id === anasDecision.id && e.status === 'approved'));
  assert.deepEqual(onAnaSide.approvals.map((a) => a.by.person ?? 'Ana').sort(), ['Ana', (await jose.get<MeshStatus>('/api/me')).identity?.person].sort());
  // Jose reverses it; once Ana approves the reversal, the first decision is superseded on both sides
  const reversal = await jose.send('POST', `/api/projects/${josesProject.id}/journal`, { kind: 'decision', title: 'Serve the board from the log', decided: 'One code path after all', supersedes: onJoseSide.id });
  assert.equal(reversal.status, 201, reversal.text);
  const reversalOnAna = await until("Jose's reversal in Ana's journal", async () => (await journalOf(ana, anasProject.id)).find((e) => e.sharedId === (reversal.body as JournalEntry).sharedId));
  assert.equal(reversalOnAna.decision?.supersedes, anasDecision.id);
  assert.equal((await ana.send('POST', `/api/journal/${reversalOnAna.id}/approve`)).status, 200);
  await until('the first decision superseded on both sides', async () => {
    const [j, a] = await Promise.all([journalOf(jose, josesProject.id), journalOf(ana, anasProject.id)]);
    return j.find((e) => e.id === onJoseSide.id)?.status === 'superseded' && a.find((e) => e.id === anasDecision.id)?.status === 'superseded';
  });
  // The memory search finds it on Jose's side, marked as Ana's and as superseded
  const searched = await jose.get<MemorySearchResult>(`/api/projects/${josesProject.id}/memory/search?q=${encodeURIComponent('board rows projection')}`);
  const hit = searched.hits.find((h) => h.ref === `journal:${onJoseSide.id}`);
  assert.ok(hit, JSON.stringify(searched.hits.map((h) => h.ref)));
  assert.equal(hit.status, 'superseded');
  assert.equal(hit.teammate, true);
  assert.equal((await ana.send('DELETE', `/api/journal/${anasDecision.id}`)).status, 409, "a shared project's memory keeps its entries");

  // Jose proposes one more: it waits in Ana's For you, she snoozes it and brings it back, then withdraws it
  const tentative = await jose.send('POST', `/api/projects/${josesProject.id}/journal`, { kind: 'decision', title: 'Drop the rows', decided: 'Read from the log' });
  assert.equal(tentative.status, 201, tentative.text);
  assert.equal((tentative.body as JournalEntry).status, 'proposed');
  const tentativeOnAna = await until("Jose's proposal in Ana's journal", async () => (await journalOf(ana, anasProject.id)).find((e) => e.sharedId === (tentative.body as JournalEntry).sharedId));
  assert.equal(tentativeOnAna.mayApprove, true);
  assert.equal(tentativeOnAna.mayWithdraw, true);
  assert.equal(tentativeOnAna.withdrawal, null);
  const waiting = (await ana.get<ForYouPage>('/api/for-you')).entries.find((e) => e.entry?.id === tentativeOnAna.id);
  assert.ok(waiting, 'a proposal she may approve is in her For you');
  assert.equal(waiting.item, null);
  assert.equal(waiting.key, `entry:${tentativeOnAna.id}`);
  assert.deepEqual(waiting.reasons.map((r) => r.kind), ['approve']);
  const until90 = new Date(Date.now() + 60 * 60_000).toISOString();
  const snoozed = await ana.send('POST', '/api/for-you/snooze', { key: waiting.key, until: until90 });
  assert.equal(snoozed.status, 201, snoozed.text);
  assert.deepEqual(snoozed.body, { key: waiting.key, until: until90 });
  const hiddenPage = await ana.get<ForYouPage>('/api/for-you');
  assert.equal(hiddenPage.entries.some((e) => e.key === waiting.key), false);
  assert.ok(hiddenPage.snoozed >= 1);
  assert.equal((await ana.send('DELETE', `/api/for-you/snooze/${encodeURIComponent(waiting.key)}`)).status, 204);
  assert.ok((await ana.get<ForYouPage>('/api/for-you')).entries.some((e) => e.key === waiting.key), 'the undo brings it back');
  const withdrawn = await ana.send('POST', `/api/journal/${tentativeOnAna.id}/withdraw`);
  assert.equal(withdrawn.status, 200, withdrawn.text);
  const gone = withdrawn.body as JournalEntry;
  assert.equal(gone.status, 'withdrawn');
  assert.equal(gone.withdrawal?.by.person, undefined, 'hers: no person on her own side');
  assert.equal(gone.mayWithdraw, false);
  assert.equal(code((await ana.send('POST', `/api/journal/${tentativeOnAna.id}/withdraw`)).body), 'not-proposed');
  const onJosesSide = await until("Ana's withdrawal on Jose's side", async () => (await journalOf(jose, josesProject.id)).find((e) => e.id === (tentative.body as JournalEntry).id && e.status === 'withdrawn'));
  assert.equal(onJosesSide.withdrawal?.by.person, anaPerson);
  assert.equal(code((await jose.send('POST', `/api/journal/${onJosesSide.id}/approve`)).body), 'not-proposed', 'a withdrawn proposal is not approved');
  assert.equal((await ana.get<ForYouPage>('/api/for-you')).entries.some((e) => e.key === waiting.key), false);

  // ---- Ana leaves on her device and keeps her items; Jose removes her
  const left = await ana.send('DELETE', `/api/projects/${anasProject.id}/sharing`);
  assert.equal(left.status, 200, left.text);
  assert.equal((left.body as SharedProjectView).shared, null);
  assert.equal((await ana.get<WorkItem[]>(`/api/projects/${anasProject.id}/work-items`)).length, 3, "her follow-up, the item she joined to and the one that arrived assigned to her");
  assert.equal(code((await jose.send('DELETE', `/api/projects/${josesProject.id}/sharing`)).body), 'owner');
  const removed = await jose.send('DELETE', `/api/projects/${josesProject.id}/sharing/members/${anaPerson}`);
  assert.equal(removed.status, 200, removed.text);
  assert.equal((removed.body as SharedProject).members.find((m) => m.person === anaPerson)?.role, null);
});
