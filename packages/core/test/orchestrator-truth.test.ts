import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import type { LimitWait, Orchestration, OrchestrationTaskState, VerificationSpec } from '@claudio/shared';
import { ChatManager } from '../src/chats.ts';
import { Db } from '../src/db.ts';
import { Orchestrator } from '../src/orchestrator.ts';
import { ClaudeCodeDriver } from '../src/providers/claude-code/driver.ts';
import { tempConfig } from './helpers.ts';

// The orchestrator tells the truth about a task: four defects seen on real runs (December 2026).
// (a) a process the account's quota killed was marked completed with no result, and the checks then
//     passed on a branch with nothing new; (b) a task read failed while its chat went on working on
//     another account; (c) Claudio's own commits went round the repository's commit hooks; (d) a task
//     whose branch did not merge left the graph `completed`, and a full disk lost the final report.

const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));

function repoWithCommit(): string {
  const repo = mkdtempSync(join(tmpdir(), 'claudio-truth-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe', encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Someone');
  git('config', 'user.email', 'someone@example.com');
  writeFileSync(join(repo, 'README.md'), 'project\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
  return repo;
}

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();

async function until<T>(read: () => T, done: (value: T) => boolean, what: string, ms = 30_000): Promise<T> {
  const deadline = performance.now() + ms;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function settled(orchestrator: Orchestrator, id: string): Promise<Orchestration> {
  return (await until(() => orchestrator.get(id), (o) => !!o && o.status !== 'running', 'the graph to end', 120_000)) as Orchestration;
}

function graph(hooks: { held?: boolean } = {}) {
  const config = { ...tempConfig(), claudeBin: FAKE_CLAUDE };
  const db = new Db(config);
  const repo = repoWithCommit();
  const runs = new ChatManager(config, db, [new ClaudeCodeDriver(FAKE_CLAUDE)]);
  const orchestrator = new Orchestrator(config, runs, db);
  const state = { held: hooks.held ?? false, waiting: null as LimitWait | null };
  orchestrator.limitHeld = () => state.held;
  orchestrator.waitOf = () => state.waiting;
  orchestrator.releaseWait = () => undefined;
  const taskOf = (id: string, task: string) => orchestrator.get(id)?.tasks.find((t) => t.id === task) as OrchestrationTaskState;
  return { config, db, repo, runs, orchestrator, state, taskOf };
}

const spec = (repo: string, tasks: Array<{ id: string; prompt: string; dependsOn?: string[] }>, extra = {}) => ({
  name: 'truth',
  cwd: repo,
  worktree: true,
  synthesize: false,
  tasks: tasks.map((t) => ({ name: t.id, ...t })),
  ...extra,
});

// ---------- (a) a task is completed only by a result ----------

test('a turn the quota killed with nothing in it is a limit, not a completion: the task goes on when the turn is replayed', async () => {
  const { db, repo, runs, orchestrator, taskOf } = graph({ held: true });
  const started = orchestrator.create(spec(repo, [{ id: 'a', prompt: 'FAKE-WRITE a.txt done\nFAKE-QUOTA-EMPTY-ONCE' }], { worktree: false }));
  const chat = (await until(() => taskOf(started.id, 'a').runId, Boolean, 'the task to start')) as string;
  await until(() => runs.atLimit(chat), Boolean, 'the chat to be at its limit');
  await new Promise((r) => setTimeout(r, 200));
  const held = taskOf(started.id, 'a');
  assert.equal(held.status, 'running', 'an empty turn at the limit is not a completion');
  assert.equal(held.result, null);
  assert.equal(held.attempts, 1);

  // The rotation finds an account with room and replays the turn there
  assert.equal(await runs.replayLastTurn(chat, 'another-account'), true);
  const orch = await settled(orchestrator, started.id);
  const a = orch.tasks[0] as OrchestrationTaskState;
  assert.equal(a.status, 'completed', a.error ?? '');
  assert.match(a.result ?? '', /files=/);
  assert.equal(a.attempts, 1, 'the replay is not a new attempt');
  db.close();
});

test('a turn that ends with no result is no completion: it is tried again, and fails once the attempts are spent', async () => {
  const { db, repo, orchestrator } = graph();
  const retried = await settled(orchestrator, orchestrator.create(spec(repo, [{ id: 'a', prompt: 'FAKE-EMPTY-ONCE' }], { worktree: false })).id);
  const a = retried.tasks[0] as OrchestrationTaskState;
  assert.equal(a.status, 'completed', a.error ?? '');
  assert.equal(a.attempts, 2, 'the empty turn was a failed attempt');
  assert.match(a.result ?? '', /retried|files=/);

  const spent = await settled(orchestrator, orchestrator.create(spec(repo, [{ id: 'b', prompt: 'FAKE-EMPTY-ONCE' }], { worktree: false, maxAttempts: 1 })).id);
  const b = spent.tasks[0] as OrchestrationTaskState;
  assert.equal(b.status, 'failed');
  assert.equal(b.result, null);
  assert.match(b.error ?? '', /ended without a result/);
  assert.notEqual(spent.status, 'completed');
  db.close();
});

test('checks that ran over a branch with no change from its base say so instead of passing silently', async () => {
  const { db, repo, orchestrator } = graph();
  const started = orchestrator.create({ ...spec(repo, [{ id: 'idle', prompt: 'look around' }]), verification: { commands: ['true'], e2eSpecs: false } as VerificationSpec });
  const orch = await settled(orchestrator, started.id);
  const v = orch.verification;
  assert.ok(v, 'the checks ran');
  assert.equal(v.unchanged, true, 'the branch has nothing new');
  assert.match(v.report, /no change from/);
  // M4 of the 2026-12-27 review, the owner's ruling: a pass over the base is no pass of the tasks' work
  assert.equal(v.status, 'inconclusive');
  // Without failGraph the checks never fail the graph, inconclusive or not
  assert.equal(orch.status, 'completed');
  db.close();
});

test('under failGraph, checks over a branch with no change are inconclusive and fail the graph (M4)', async () => {
  const { db, repo, orchestrator } = graph();
  const started = orchestrator.create({ ...spec(repo, [{ id: 'idle', prompt: 'look around' }]), verification: { commands: ['true'], e2eSpecs: false, failGraph: true } as VerificationSpec });
  const orch = await settled(orchestrator, started.id);
  assert.equal(orch.verification?.status, 'inconclusive');
  assert.equal(orch.status, 'failed');
  assert.match(orch.error ?? '', /no change/);
  db.close();
});

// ---------- (b) the status follows the process really running ----------

test('a task whose process Claudio stops at a limit mid-turn is not failed: it follows the turn replayed on another account', async () => {
  const { db, repo, runs, orchestrator, taskOf } = graph({ held: true });
  const gate = join(mkdtempSync(join(tmpdir(), 'claudio-truth-gate-')), 'go');
  const started = orchestrator.create(spec(repo, [{ id: 'a', prompt: `FAKE-WAIT-FOR ${gate}\nFAKE-WRITE a.txt done` }], { worktree: false }));
  const chat = (await until(() => taskOf(started.id, 'a').runId, Boolean, 'the task to start')) as string;
  await until(() => runs.get(chat)?.pid, Boolean, 'the worker to spawn');
  await until(() => runs.get(chat)?.status, (s) => s === 'busy', 'the worker to be at work');

  // Its account ran out mid-turn (a credits stop, a refused subagent): Claudio stops the process
  assert.equal(runs.limitReached(chat, { resetsAt: null, rateLimitType: null, auth: false }), true);
  await until(() => runs.get(chat)?.pid ?? null, (pid) => pid === null, 'the limited process to end');
  await new Promise((r) => setTimeout(r, 200));
  const held = taskOf(started.id, 'a');
  assert.equal(held.status, 'running', held.error ?? '');
  assert.equal(held.error, null);

  writeFileSync(gate, '');
  assert.equal(await runs.replayLastTurn(chat, 'another-account'), true);
  const orch = await settled(orchestrator, started.id);
  const a = orch.tasks[0] as OrchestrationTaskState;
  assert.equal(a.status, 'completed', a.error ?? '');
  assert.equal(a.attempts, 1);
  db.close();
});

// ---------- (c) Claudio's commits pass the repository's hooks ----------

/** A commit-msg hook that refuses any subject outside Conventional Commits, as commitlint would. */
function conventionalHook(repo: string): void {
  const hook = join(repo, '.git', 'hooks', 'commit-msg');
  writeFileSync(hook, '#!/bin/sh\nhead -1 "$1" | grep -qE \'^(feat|fix|chore|docs|test|refactor|build|ci)(\\([^)]+\\))?!?: \' && exit 0\necho "commit-msg: the subject must follow Conventional Commits" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
}

test('a commit the repository hook refuses is not made: the work stays uncommitted and the task needs attention with the hook\'s message', async () => {
  const { db, repo, orchestrator } = graph();
  conventionalHook(repo);
  const orch = await settled(orchestrator, orchestrator.create(spec(repo, [{ id: 'a', prompt: 'FAKE-WRITE a.txt done' }])).id);
  const a = orch.tasks[0] as OrchestrationTaskState;
  assert.notEqual(a.status, 'completed');
  assert.equal(a.attention?.kind, 'commit-refused');
  assert.match(a.attention?.message ?? '', /must follow Conventional Commits/);
  assert.equal(a.commit ?? null, null);
  assert.ok(a.worktree && existsSync(a.worktree));
  assert.match(git(a.worktree as string, 'status', '--porcelain'), /a\.txt/, 'the work is still there, uncommitted');
  assert.equal(git(a.worktree as string, 'rev-parse', 'HEAD'), a.baseCommit, 'nothing was committed round the hook');
  assert.notEqual(orch.status, 'completed');
  db.close();
});

test('a stop and a resume while the commit hooks run do not let the stopped attempt complete the resumed task (H2)', async () => {
  const { db, repo, orchestrator, taskOf } = graph();
  const dir = mkdtempSync(join(tmpdir(), 'claudio-truth-h2-'));
  const [inHook, hookGo, turnGo] = ['in-hook', 'hook-go', 'turn-go'].map((f) => join(dir, f)) as [string, string, string];
  // The first commit's pre-commit hook waits for the test; later ones pass at once
  const hook = join(repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, `#!/bin/sh\nif [ ! -e ${inHook} ]; then touch ${inHook}; n=0; while [ ! -e ${hookGo} ] && [ $n -lt 1200 ]; do sleep 0.05; n=$((n+1)); done; fi\nexit 0\n`);
  chmodSync(hook, 0o755);
  // Whatever fails, nothing of the test is left waiting
  after(() => {
    writeFileSync(hookGo, '');
    writeFileSync(turnGo, '');
  });
  const started = orchestrator.create(spec(repo, [{ id: 'a', prompt: `FAKE-WRITE a.txt first attempt\nFAKE-HOLD-LATER ${turnGo}` }, { id: 'b', prompt: 'after a', dependsOn: ['a'] }]));
  await until(() => existsSync(inHook), Boolean, 'the first commit to be in its hook');

  // Stopped and resumed while the hook runs: the task runs again, as a new attempt
  orchestrator.stop(started.id);
  orchestrator.resume(started.id);
  await until(() => taskOf(started.id, 'a').status, (s) => s === 'running', 'the task to run again');

  writeFileSync(hookGo, '');
  const worktree = taskOf(started.id, 'a').worktree as string;
  await until(() => git(worktree, 'rev-parse', 'HEAD'), (head) => head !== taskOf(started.id, 'a').baseCommit, 'the stopped attempt\'s commit to land');
  await new Promise((r) => setTimeout(r, 300));
  const a = taskOf(started.id, 'a');
  assert.equal(a.status, 'running', 'the stopped attempt\'s result does not complete the running one');
  assert.equal(a.result, null);
  assert.equal(taskOf(started.id, 'b').status, 'pending', 'nothing that waits on it starts');

  writeFileSync(turnGo, '');
  const orch = await settled(orchestrator, started.id);
  assert.equal(orch.tasks[0]?.status, 'completed', orch.tasks[0]?.error ?? '');
  db.close();
});

test('work git could not commit for a reason that is not a hook fails the task with attention, and is never merged (H3, L1)', async () => {
  const { db, repo, orchestrator, taskOf } = graph();
  const gate = join(mkdtempSync(join(tmpdir(), 'claudio-truth-h3-')), 'go');
  const started = orchestrator.create(spec(repo, [{ id: 'a', prompt: `FAKE-WRITE a.txt done\nFAKE-WAIT-FOR ${gate}` }]));
  const worktree = (await until(() => taskOf(started.id, 'a').worktree, (w) => !!w && existsSync(w), 'the worktree')) as string;
  // A worker killed mid-git leaves its lock behind
  const gitDir = git(worktree, 'rev-parse', '--absolute-git-dir');
  writeFileSync(join(gitDir, 'index.lock'), '');
  writeFileSync(gate, '');
  const orch = await settled(orchestrator, started.id);
  const a = orch.tasks[0] as OrchestrationTaskState;
  assert.equal(a.status, 'failed');
  assert.equal(a.attention?.kind, 'uncommitted');
  assert.match(a.attention?.message ?? '', /index\.lock/);
  assert.doesNotMatch(a.error ?? '', /hooks/, 'git\'s failure is not reported as the hooks\'');
  assert.match(git(worktree, 'status', '--porcelain'), /a\.txt/, 'the work is still in the worktree');
  assert.notEqual(orch.status, 'completed');
  assert.notEqual(orch.integration?.status, 'merged');
  db.close();
});

test('a worktree left with an unfinished merge that has conflicts fails the task with attention, not completed (H3)', async () => {
  const { db, repo, orchestrator, taskOf } = graph();
  const gate = join(mkdtempSync(join(tmpdir(), 'claudio-truth-h3m-')), 'go');
  const started = orchestrator.create(spec(repo, [{ id: 'a', prompt: `FAKE-WAIT-FOR ${gate}` }]));
  const worktree = (await until(() => taskOf(started.id, 'a').worktree, (w) => !!w && existsSync(w), 'the worktree')) as string;
  const g = (...args: string[]) => execFileSync('git', ['-C', worktree, '-c', 'user.name=W', '-c', 'user.email=w@example.com', ...args], { stdio: 'pipe' });
  // The worker started a merge and left it with a conflict
  const here = git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD');
  g('checkout', '-q', '-b', 'side');
  writeFileSync(join(worktree, 'README.md'), 'side\n');
  g('commit', '-qam', 'side');
  g('checkout', '-q', here);
  writeFileSync(join(worktree, 'README.md'), 'here\n');
  g('commit', '-qam', 'here');
  assert.throws(() => g('merge', 'side'));
  writeFileSync(gate, '');
  const orch = await settled(orchestrator, started.id);
  const a = orch.tasks[0] as OrchestrationTaskState;
  assert.equal(a.status, 'failed');
  assert.equal(a.attention?.kind, 'uncommitted');
  assert.match(a.attention?.message ?? '', /README\.md/);
  assert.notEqual(orch.status, 'completed');
  db.close();
});

test('with a convention detected, the task and merge commits follow it and pass the hook', async () => {
  const { db, repo, orchestrator } = graph();
  writeFileSync(join(repo, 'commitlint.config.cjs'), "module.exports = { extends: ['@commitlint/config-conventional'] };\n");
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'chore: add commitlint');
  conventionalHook(repo);
  const orch = await settled(
    orchestrator,
    orchestrator.create(spec(repo, [{ id: 'a', prompt: 'FAKE-WRITE a.txt done' }, { id: 'b', prompt: 'FAKE-WRITE b.txt done' }])).id,
  );
  for (const t of orch.tasks) {
    assert.equal(t.status, 'completed', t.error ?? '');
    assert.ok(t.commit, `${t.id} was committed`);
  }
  assert.equal(orch.integration?.status, 'merged', orch.integration?.error ?? '');
  const subjects = git(repo, 'log', '--format=%s', `${orch.baseCommit}..${orch.integration?.branch}`).split('\n');
  assert.ok(subjects.length >= 3, subjects.join('\n'));
  for (const subject of subjects) assert.match(subject, /^chore(\([^)]+\))?: /, subject);
  assert.equal(orch.status, 'completed');
  db.close();
});

// ---------- (d) a merge that failed and a full disk ----------

test('a task whose branch could not be merged leaves the graph failed, with the conflict named on the task and the graph', async () => {
  const saved = process.env.FAKE_CLAUDE_INTEGRATOR_GIVES_UP;
  process.env.FAKE_CLAUDE_INTEGRATOR_GIVES_UP = '1';
  const { db, repo, orchestrator } = graph();
  try {
    const orch = await settled(
      orchestrator,
      orchestrator.create(spec(repo, [{ id: 'left', prompt: 'FAKE-WRITE same.txt from left' }, { id: 'right', prompt: 'FAKE-WRITE same.txt from right' }], { synthesize: true })).id,
    );
    assert.equal(orch.integration?.status, 'conflicted');
    assert.equal(orch.status, 'failed');
    assert.match(orch.error ?? '', /right/);
    assert.match(orch.error ?? '', /same\.txt/);
    const right = orch.tasks.find((t) => t.id === 'right');
    assert.equal(right?.attention?.kind, 'merge-conflict');
    assert.deepEqual(right?.attention?.paths, ['same.txt']);
    assert.equal(orch.tasks.find((t) => t.id === 'left')?.attention ?? null, null);
  } finally {
    if (saved === undefined) delete process.env.FAKE_CLAUDE_INTEGRATOR_GIVES_UP;
    else process.env.FAKE_CLAUDE_INTEGRATOR_GIVES_UP = saved;
    db.close();
  }
});

test('an integrator resolution that keeps none of a task\'s changes leaves that task out, not merged (M3)', async () => {
  const saved = process.env.FAKE_CLAUDE_INTEGRATOR_OURS;
  process.env.FAKE_CLAUDE_INTEGRATOR_OURS = '1';
  const { db, repo, orchestrator } = graph();
  try {
    const orch = await settled(
      orchestrator,
      orchestrator.create(spec(repo, [{ id: 'left', prompt: 'FAKE-WRITE same.txt from left' }, { id: 'right', prompt: 'FAKE-WRITE same.txt from right' }])).id,
    );
    const right = orch.tasks.find((t) => t.id === 'right');
    assert.equal(orch.integration?.status, 'conflicted', orch.integration?.error ?? '');
    assert.ok(!orch.integration?.merged.includes('right'));
    assert.equal(right?.attention?.kind, 'merge-conflict');
    assert.match(right?.attention?.message ?? '', /none of its changes/);
    assert.equal(orch.status, 'failed');
    // Integrated again, the branch is already in: judged again by the merge that brought it in, never called merged
    const first = orch.integration?.startedAt;
    orchestrator.retryIntegration(orch.id);
    const again = (await until(() => orchestrator.get(orch.id), (o) => !!o?.integration && o.integration.startedAt !== first && o.integration.endedAt !== null, 'the second integration')) as Orchestration;
    assert.equal(again.integration?.status, 'conflicted', again.integration?.error ?? '');
    assert.ok(!again.integration?.merged.includes('right'));
    assert.match(again.tasks.find((t) => t.id === 'right')?.attention?.message ?? '', /none of its changes/);
  } finally {
    if (saved === undefined) delete process.env.FAKE_CLAUDE_INTEGRATOR_OURS;
    else process.env.FAKE_CLAUDE_INTEGRATOR_OURS = saved;
    db.close();
  }
});

test('a person accepts a resolution that kept the merged side: the task is merged, the acceptance is recorded and holds for that merge only', async () => {
  const saved = process.env.FAKE_CLAUDE_INTEGRATOR_OURS;
  process.env.FAKE_CLAUDE_INTEGRATOR_OURS = '1';
  const { db, repo, orchestrator } = graph();
  const integrated = async (id: string, before: string | null | undefined, what: string): Promise<Orchestration> =>
    (await until(() => orchestrator.get(id), (o) => !!o?.integration && o.integration.startedAt !== before && o.integration.endedAt !== null, what)) as Orchestration;
  try {
    const orch = await settled(
      orchestrator,
      orchestrator.create(spec(repo, [{ id: 'left', prompt: 'FAKE-WRITE same.txt from left' }, { id: 'right', prompt: 'FAKE-WRITE same.txt from right' }])).id,
    );
    assert.equal(orch.integration?.status, 'conflicted', orch.integration?.error ?? '');
    const dropped = orch.integration?.droppedByResolution ?? [];
    assert.deepEqual(dropped.map((d) => d.taskId), ['right'], 'the task the resolution kept nothing of is named, with its merge');
    const merge = dropped[0]?.merge ?? '';
    assert.match(merge, /^[0-9a-f]{40}$/);

    // Only a task the resolution dropped can have its resolution accepted
    assert.throws(() => orchestrator.acceptResolution(orch.id, 'left', 'owner'), (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 409 && (e as { reason?: string }).reason === 'resolution-not-acceptable');
    assert.throws(() => orchestrator.acceptResolution(orch.id, 'nope', 'owner'), (e: unknown) => (e as { statusCode?: number }).statusCode === 404);
    assert.throws(() => orchestrator.acceptResolution('nope', 'right', 'owner'), (e: unknown) => (e as { statusCode?: number }).statusCode === 404);

    const first = orch.integration?.startedAt;
    orchestrator.acceptResolution(orch.id, 'right', 'owner');
    const accepted = await integrated(orch.id, first, 'the integration after the acceptance');
    assert.equal(accepted.integration?.status, 'merged', accepted.integration?.error ?? '');
    assert.deepEqual([...(accepted.integration?.merged ?? [])].sort(), ['left', 'right']);
    assert.deepEqual(accepted.integration?.droppedByResolution ?? [], []);
    assert.equal(accepted.tasks.find((t) => t.id === 'right')?.attention ?? null, null);
    const record = accepted.integration?.acceptedResolutions ?? [];
    assert.equal(record.length, 1);
    assert.deepEqual({ taskId: record[0]?.taskId, merge: record[0]?.merge, by: record[0]?.by }, { taskId: 'right', merge, by: 'owner' });
    assert.ok(!Number.isNaN(Date.parse(record[0]?.at ?? '')), 'when it was accepted');
    await until(() => orchestrator.get(orch.id)?.status, (s) => s === 'completed', 'the graph to complete');

    // Integrated again, the same merge still brings the task in: the acceptance holds
    const second = accepted.integration?.startedAt;
    orchestrator.retryIntegration(orch.id);
    const again = await integrated(orch.id, second, 'the second integration');
    assert.equal(again.integration?.status, 'merged', again.integration?.error ?? '');
    assert.deepEqual(again.integration?.acceptedResolutions?.map((a) => a.merge), [merge]);

    // A new commit on the task's branch is a new merge, resolved again: judged again, not covered by the old acceptance
    const right = again.tasks.find((t) => t.id === 'right');
    const worktree = right?.worktree ?? '';
    writeFileSync(join(worktree, 'same.txt'), 'from right, again');
    git(worktree, 'commit', '-q', '-am', 'right again');
    const third = again.integration?.startedAt;
    orchestrator.retryIntegration(orch.id);
    const judged = await integrated(orch.id, third, 'the integration of the new merge');
    assert.equal(judged.integration?.status, 'conflicted', judged.integration?.error ?? '');
    const now = judged.integration?.droppedByResolution ?? [];
    assert.deepEqual(now.map((d) => d.taskId), ['right']);
    assert.notEqual(now[0]?.merge, merge);
    assert.match(judged.tasks.find((t) => t.id === 'right')?.attention?.message ?? '', /none of its changes/);
  } finally {
    if (saved === undefined) delete process.env.FAKE_CLAUDE_INTEGRATOR_OURS;
    else process.env.FAKE_CLAUDE_INTEGRATOR_OURS = saved;
    db.close();
  }
});

test("a resolution that drops one task's changes is seen even when another task's merge changed the same path (dropped-by-resolution)", async () => {
  const saved = process.env.FAKE_CLAUDE_INTEGRATOR_OURS;
  process.env.FAKE_CLAUDE_INTEGRATOR_OURS = 'last';
  const { db, repo, orchestrator } = graph();
  try {
    const orch = await settled(
      orchestrator,
      orchestrator.create(
        spec(repo, [
          { id: 'left', prompt: 'FAKE-WRITE same.txt from left' },
          { id: 'mid', prompt: 'FAKE-WRITE same.txt from mid' },
          { id: 'right', prompt: 'FAKE-WRITE same.txt from right' },
        ]),
      ).id,
    );
    assert.equal(git(orch.integration?.worktree ?? repo, 'show', 'HEAD:same.txt'), 'from mid', 'mid was resolved with its side');
    assert.equal(orch.integration?.status, 'conflicted', orch.integration?.error ?? '');
    assert.match(orch.tasks.find((t) => t.id === 'right')?.attention?.message ?? '', /none of its changes/);
    assert.equal(orch.tasks.find((t) => t.id === 'mid')?.attention ?? null, null, 'mid kept its changes');
    assert.equal(orch.tasks.find((t) => t.id === 'left')?.attention ?? null, null);
    assert.ok(!orch.integration?.merged.includes('right'));
  } finally {
    if (saved === undefined) delete process.env.FAKE_CLAUDE_INTEGRATOR_OURS;
    else process.env.FAKE_CLAUDE_INTEGRATOR_OURS = saved;
    db.close();
  }
});

test('two tasks that make the same change merge cleanly, and neither is called dropped on a second integration', async () => {
  const { db, repo, orchestrator } = graph();
  try {
    const orch = await settled(
      orchestrator,
      orchestrator.create(spec(repo, [{ id: 'one', prompt: 'FAKE-WRITE same.txt agreed' }, { id: 'two', prompt: 'FAKE-WRITE same.txt agreed' }])).id,
    );
    assert.equal(orch.integration?.status, 'merged', orch.integration?.error ?? '');
    const first = orch.integration?.startedAt;
    orchestrator.retryIntegration(orch.id);
    const again = (await until(() => orchestrator.get(orch.id), (o) => !!o?.integration && o.integration.startedAt !== first && o.integration.endedAt !== null, 'the second integration')) as Orchestration;
    assert.equal(again.integration?.status, 'merged', again.integration?.error ?? '');
    assert.deepEqual([...(again.integration?.merged ?? [])].sort(), ['one', 'two']);
  } finally {
    db.close();
  }
});

test('with the disk nearly full the integration and the synthesis do not start, and say why', async () => {
  const { db, repo, orchestrator } = graph();
  orchestrator.freeBytes = () => 5 * 1024 * 1024;
  const orch = await settled(orchestrator, orchestrator.create(spec(repo, [{ id: 'a', prompt: 'FAKE-WRITE a.txt done' }], { synthesize: true })).id);
  assert.equal(orch.integration?.status, 'failed');
  assert.match(orch.integration?.error ?? '', /free disk space/);
  assert.equal(orch.synthesisRunId ?? null, null, 'no synthesis was started');
  assert.match(orch.finalResult ?? '', /not started.*free disk space/s);
  assert.equal(orch.status, 'failed');
  db.close();
});
