import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { ClaudioEvent, JournalEntry, JournalPage, MemoryFile, MemoryProposal, Project, WorkItem } from '@claudio/shared';
import { Core, loadConfig } from '@claudio/core';
import { buildApp } from '../src/app.ts';

// The journal and memory proposal routes over a real core with scratch dirs and a missing CLI:
// nothing here spawns Claude or reads the real ~/.claude.
let app: FastifyInstance;
let core: Core;
let root: string;

const json = (body: unknown) => ({ payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

async function importProject(name: string, modules: string[]): Promise<Project & { dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-api-journal-project-'));
  const res = await app.inject({ method: 'POST', url: '/api/projects/import', ...json({ path: dir, name, modules }) });
  assert.equal(res.statusCode, 201, res.body);
  return { ...res.json<Project>(), dir };
}

async function feed(fn: () => Promise<void>): Promise<ClaudioEvent[]> {
  const events: ClaudioEvent[] = [];
  const stop = core.events.subscribe((e) => events.push(e));
  try {
    await fn();
  } finally {
    stop();
  }
  return events;
}

const qa = { proposedBy: { kind: 'agent' as const, role: 'qa' } };

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'claudio-api-journal-'));
  core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: join(root, 'data'),
    }),
  );
  app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
});

after(async () => {
  await app.close();
  await core.shutdown();
});

test('the journal is read with the Memory module off and changed only with it on', async () => {
  const project = await importProject('Quiet', []);
  const url = `/api/projects/${project.id}/journal`;
  const off = await app.inject({ method: 'POST', url, ...json({ text: 'Too early' }) });
  assert.equal(off.statusCode, 409);
  assert.match(off.json().error, /Memory module is off/);
  assert.equal((await app.inject(url)).statusCode, 200);
  assert.equal((await app.inject(`/api/projects/${project.id}/memory/proposals`)).statusCode, 200);
  assert.equal((await app.inject('/api/projects/nope/journal')).statusCode, 404);

  await app.inject({ method: 'PATCH', url: `/api/projects/${project.id}`, ...json({ modules: ['memory'] }) });
  let created: JournalEntry | null = null;
  const events = await feed(async () => {
    const res = await app.inject({ method: 'POST', url, ...json({ text: 'Columns stay fixed', kind: 'decision' }) });
    assert.equal(res.statusCode, 201, res.body);
    created = res.json<JournalEntry>();
  });
  const entry = created as JournalEntry | null;
  assert.equal(entry?.kind, 'decision');
  assert.deepEqual(
    events.filter((e) => e.type === 'journal.changed').map((e) => (e.type === 'journal.changed' ? `${e.action}:${e.kind}` : '')),
    ['added:decision'],
  );
  assert.equal((await app.inject({ method: 'POST', url, ...json({ text: 'x', kind: 'closed' }) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url, ...json({ text: 'x', itemId: 'nope' }) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url, ...json({ text: 'x', itemId: true }) })).statusCode, 400);

  const page = (await app.inject(`${url}?limit=10`)).json<JournalPage>();
  assert.deepEqual(page.entries.map((e) => e.text), ['Columns stay fixed']);
  assert.equal(page.handed.entries, 1);

  // Switched off again, the entry stays readable and cannot be deleted
  await app.inject({ method: 'PATCH', url: `/api/projects/${project.id}`, ...json({ modules: [] }) });
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/journal/${entry?.id ?? ''}` })).statusCode, 409);
  await app.inject({ method: 'PATCH', url: `/api/projects/${project.id}`, ...json({ modules: ['memory'] }) });
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/journal/${entry?.id ?? ''}` })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/journal/${entry?.id ?? ''}` })).statusCode, 404);
});

test('an item a person moves to done is journalled once', async () => {
  const project = await importProject('Closing', ['board', 'memory']);
  const item = (await app.inject({ method: 'POST', url: `/api/projects/${project.id}/work-items`, ...json({ title: 'Ship the board' }) })).json<WorkItem>();
  const move = (status: string) => app.inject({ method: 'POST', url: `/api/work-items/${item.id}/move`, ...json({ status }) });
  assert.equal((await move('done')).statusCode, 200);
  await move('in_progress');
  await move('done');
  const page = (await app.inject(`/api/projects/${project.id}/journal`)).json<JournalPage>();
  assert.deepEqual(page.entries.map((e) => `${e.kind}:${e.text}:${e.item?.key ?? ''}`), [`closed:Ship the board:${item.key}`]);
  assert.equal(page.entries[0]?.approvedBy?.kind, 'person');
});

test('a rule proposal keeps its paths, is written to .claude/rules, and answers 409 when its file has other paths', async () => {
  const project = await importProject('Ruled', ['memory']);
  const rule = (file: string, paths: string[], text: string) => core.memoryProposals.propose(project.id, { target: { kind: 'rule', file, section: null, paths }, text, reason: 'Only the migrations' }, qa);
  const approve = (id: string, body: unknown = {}) => app.inject({ method: 'POST', url: `/api/memory-proposals/${id}/approve`, ...json(body) });

  const first = rule('migrations.md', ['packages/core/src/db.ts'], 'Append migrations at the end');
  const listed = (await app.inject(`/api/projects/${project.id}/memory/proposals?status=pending`)).json<MemoryProposal[]>();
  assert.deepEqual(listed.find((p) => p.id === first.id)?.target.paths, ['packages/core/src/db.ts']);
  const done = await approve(first.id);
  assert.equal(done.statusCode, 200, done.body);
  assert.deepEqual(done.json<MemoryProposal>().target.paths, ['packages/core/src/db.ts']);
  assert.equal(readFileSync(join(project.dir, '.claude', 'rules', 'migrations.md'), 'utf8'), '---\npaths:\n  - "packages/core/src/db.ts"\n---\n\nAppend migrations at the end\n');

  const other = rule('migrations.md', ['docs/**'], 'Docs are English');
  const taken = await approve(other.id);
  assert.equal(taken.statusCode, 409);
  assert.match(taken.json<{ error: string }>().error, /\.claude\/rules\/migrations\.md exists with other paths; approve it under another name/);
  const renamed = await approve(other.id, { file: 'docs.md' });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json<MemoryProposal>().target.file, 'docs.md');
  assert.equal((await approve(rule('x.md', ['a/**'], 'x').id, { file: '../x.md' })).statusCode, 400);
});

test('approving writes each proposal to its target, and nothing is written before', async () => {
  const project = await importProject('Remembering', ['memory']);
  const toInstructions = core.memoryProposals.propose(project.id, { target: { kind: 'instructions', file: null, section: 'Testing' }, text: 'Use the fake CLI', reason: 'Never the real one' }, qa);
  const toMemory = core.memoryProposals.propose(project.id, { target: { kind: 'memory', file: 'fake-cli.md', section: null }, text: 'The fake CLI lives in e2e/', reason: 'Where to find it' }, qa);
  const toJournal = core.memoryProposals.propose(project.id, { target: { kind: 'journal', file: null, section: null }, text: 'QA runs every criterion', reason: 'Agreed' }, qa);
  const rejected = core.memoryProposals.propose(project.id, { target: { kind: 'journal', file: null, section: null }, text: 'Skip QA on Fridays', reason: 'Speed' }, qa);

  const pending = (await app.inject(`/api/projects/${project.id}/memory/proposals?status=pending`)).json<MemoryProposal[]>();
  assert.equal(pending.length, 4);
  assert.equal(existsSync(join(project.dir, 'CLAUDE.md')), false);
  assert.deepEqual((await app.inject(`/api/memory/${project.id}`)).json<MemoryFile[]>(), []);
  assert.equal((await app.inject(`/api/projects/${project.id}/memory/proposals?status=maybe`)).statusCode, 400);

  const events = await feed(async () => {
    const a = await app.inject({ method: 'POST', url: `/api/memory-proposals/${toInstructions.id}/approve`, ...json({ text: 'Use the fake CLI, always' }) });
    assert.equal(a.statusCode, 200, a.body);
    assert.equal(a.json<MemoryProposal>().approvedText, 'Use the fake CLI, always');
    assert.equal((await app.inject({ method: 'POST', url: `/api/memory-proposals/${toMemory.id}/approve` })).statusCode, 200);
    assert.equal((await app.inject({ method: 'POST', url: `/api/memory-proposals/${toJournal.id}/approve`, ...json({}) })).statusCode, 200);
    const r = await app.inject({ method: 'POST', url: `/api/memory-proposals/${rejected.id}/reject`, ...json({ reason: 'No' }) });
    assert.equal(r.json<MemoryProposal>().status, 'rejected');
  });
  assert.deepEqual(
    events.filter((e) => e.type === 'memory.proposal').map((e) => (e.type === 'memory.proposal' ? `${e.action}:${e.target.kind}` : '')),
    ['approved:instructions', 'approved:memory', 'approved:journal', 'rejected:journal'],
  );

  assert.equal(readFileSync(join(project.dir, 'CLAUDE.md'), 'utf8'), '## Testing\n\nUse the fake CLI, always\n');
  const files = (await app.inject(`/api/memory/${project.id}`)).json<MemoryFile[]>();
  assert.deepEqual(files.map((f) => f.name), ['MEMORY.md', 'fake-cli.md']);
  assert.equal(files[1]?.description, 'Where to find it');
  const journal = (await app.inject(`/api/projects/${project.id}/journal`)).json<JournalPage>();
  assert.deepEqual(journal.entries.map((e) => `${e.kind}:${e.text}:${e.author.role ?? ''}`), ['memory:QA runs every criterion:qa']);

  assert.equal((await app.inject({ method: 'POST', url: `/api/memory-proposals/${rejected.id}/approve` })).statusCode, 409);
  assert.equal((await app.inject({ method: 'POST', url: '/api/memory-proposals/nope/reject' })).statusCode, 404);
});

test("a chat's token cannot approve or reject a memory proposal, and the person's token can", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-api-journal-sec-'));
  const secured = new Core(loadConfig({ CLAUDE_BIN: '/nonexistent/claude', CLAUDE_CONFIG_DIR: join(dir, 'claude'), CLAUDIO_WORKSPACE_DIR: join(dir, 'workspace'), CLAUDIO_DATA_DIR: join(dir, 'data') }));
  const guarded = await buildApp(secured, { logLevel: 'silent', webDist: join(dir, 'no-ui') });
  try {
    const { token: owner } = (await guarded.inject({ method: 'POST', url: '/api/security/token', ...json({}) })).json<{ token: string }>();
    assert.equal((await guarded.inject({ method: 'PUT', url: '/api/security/auth', ...json({ mode: 'token' }) })).statusCode, 200);
    const chat = secured.security.chatTokens.mint('chat-42');
    const as = (token: string) => ({ method: 'POST' as const, remoteAddress: '127.0.0.1', headers: { host: '127.0.0.1:34331', authorization: `Bearer ${token}`, 'content-type': 'application/json' }, payload: '{}' });

    const projectDir = mkdtempSync(join(tmpdir(), 'claudio-api-journal-sec-project-'));
    const imported = await guarded.inject({ url: '/api/projects/import', ...as(owner), payload: JSON.stringify({ path: projectDir, name: 'Secured', modules: ['memory'] }) });
    assert.equal(imported.statusCode, 201, imported.body);
    const project = imported.json<Project>();
    const propose = (text: string) => secured.memoryProposals.propose(project.id, { target: { kind: 'instructions', file: null, section: 'Testing' }, text, reason: 'Because' }, qa);
    const approving = propose('Run the checks');
    const rejecting = propose('Skip the checks on Fridays');

    for (const url of [`/api/memory-proposals/${approving.id}/approve`, `/api/memory-proposals/${rejecting.id}/reject`]) {
      const res = await guarded.inject({ url, ...as(chat) });
      assert.equal(res.statusCode, 403, url);
      assert.equal(res.json<{ code: string }>().code, 'chat-forbidden');
    }
    // Refused before anything was decided or written
    assert.equal(secured.memoryProposals.find(approving.id)?.status, 'pending');
    assert.equal(existsSync(join(projectDir, 'CLAUDE.md')), false);

    const okApprove = await guarded.inject({ url: `/api/memory-proposals/${approving.id}/approve`, ...as(owner) });
    assert.equal(okApprove.statusCode, 200, okApprove.body);
    assert.equal((await guarded.inject({ url: `/api/memory-proposals/${rejecting.id}/reject`, ...as(owner) })).statusCode, 200);
  } finally {
    await guarded.close();
    await secured.shutdown();
  }
});

test('a decision is written with its structure, binds at once outside a shared project, and an approved reversal supersedes it', async () => {
  const project = await importProject('Decisions', ['memory']);
  const url = `/api/projects/${project.id}/journal`;
  const first = await app.inject({
    method: 'POST',
    url,
    ...json({ kind: 'decision', title: 'Columns stay fixed', decided: 'Five columns', context: 'The flow reads them', rejected: [{ option: 'Custom columns', why: 'the flow' }] }),
  });
  assert.equal(first.statusCode, 201, first.body);
  const decision = first.json<JournalEntry>();
  assert.equal(decision.status, 'approved');
  assert.equal(decision.sharedId, null);
  assert.equal(decision.approvalsNeeded, 0);
  assert.deepEqual(decision.decision?.rejected, [{ option: 'Custom columns', why: 'the flow' }]);
  assert.equal(decision.text, 'Columns stay fixed\n\nDecided: Five columns\n\nContext: The flow reads them\n\nRejected:\n- Custom columns: the flow');
  // Nothing to approve in a project that is not shared
  const approve = await app.inject({ method: 'POST', url: `/api/journal/${decision.id}/approve` });
  assert.equal(approve.statusCode, 409, approve.body);
  assert.equal(approve.json<{ code: string }>().code, 'not-shared');
  assert.equal((await app.inject({ method: 'POST', url: '/api/journal/nope/approve' })).statusCode, 404);
  // Nor to withdraw
  const withdraw = await app.inject({ method: 'POST', url: `/api/journal/${decision.id}/withdraw` });
  assert.equal(withdraw.statusCode, 409, withdraw.body);
  assert.equal(withdraw.json<{ code: string }>().code, 'not-shared');
  assert.equal((await app.inject({ method: 'POST', url: '/api/journal/nope/withdraw' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url, ...json({ kind: 'note', text: 'x', title: 'No' }) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url, ...json({ kind: 'decision', title: 'Nothing decided' }) })).statusCode, 400);

  const reversal = await app.inject({ method: 'POST', url, ...json({ kind: 'decision', text: 'Columns are the team to choose', supersedes: decision.id }) });
  assert.equal(reversal.statusCode, 201, reversal.body);
  const page = (await app.inject(url)).json<JournalPage>();
  const old = page.entries.find((e) => e.id === decision.id);
  assert.equal(old?.status, 'superseded');
  assert.deepEqual(old.decision?.supersededBy, [reversal.json<JournalEntry>().id]);
  // The memory search finds both, the superseded one marked and ranked below what holds
  const found = (await app.inject(`/api/projects/${project.id}/memory/search?q=columns`)).json<{ hits: Array<{ ref: string; status?: string }> }>();
  assert.deepEqual(
    found.hits.filter((h) => h.ref.startsWith('journal:')).map((h) => h.status),
    ['approved', 'superseded'],
  );
});
