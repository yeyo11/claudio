import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { HarnessExecutableItem } from '@claudio/shared';
import { Db } from '../src/db.ts';
import { HarnessEngineRefusal, type EngineOperationInput, type EnginePlan, type EngineWriteInput, type HarnessEngine } from '../src/harnesses/engine.ts';
import { HarnessError } from '../src/harnesses/errors.ts';
import { harnessedEngine, importHarnessed } from '../src/harnesses/harnessed.ts';
import { DEFAULT_LIBRARIES, HARNESS_LIBRARIES_FILE } from '../src/harnesses/libraries.ts';
import { HarnessService, leftOutWith } from '../src/harnesses/service.ts';
import { tempConfig } from './helpers.ts';

// The harness service over a fake engine and a scratch repository (docs/harnesses.md): the
// libraries document, plan → consent → execute with its refusals, the consent rows, and the branch
// made in a worktree of Claudio's own while the person's checkout is left as it was.

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const HOOK: HarnessExecutableItem = {
  id: 'file:.claude/hooks/harnessed/demo/check.sh',
  kind: 'file',
  harness: 'public/demo',
  content: '#!/bin/sh\nexit 0\n',
  hash: 'sha256:hook',
  why: 'Block the end of a turn while the check fails',
  needsConsent: true,
};

/** Plans one instructions file and one hook script; `hash` is what the next plan will be computed to */
class FakeEngine implements HarnessEngine {
  hash = 'sha256:plan-1';
  writes: EngineWriteInput[] = [];
  plans: EngineOperationInput[] = [];
  inspected: string[] = [];

  /** Planned without the hook when it is declined, to another hash, as the engine does */
  private planned(declined: readonly string[] = []): EnginePlan {
    const text = (s: string) => ({ content: new TextEncoder().encode(s), executable: false });
    const out = declined.includes(HOOK.id);
    const { needsConsent: _asked, ...hook } = HOOK;
    return {
      op: 'apply',
      subject: 'apply public/demo 1.0.0',
      slug: 'apply-demo',
      ok: true,
      planHash: out ? `${this.hash}-without-hook` : this.hash,
      steps: [{ action: 'apply', harness: 'public/demo', part: 'root', target: '.', from: null, to: '1.0.0', stop: null, warnings: [] }],
      items: out ? [] : [HOOK],
      declined: out ? [{ ...hook, reason: 'declined', because: null }] : [],
      decisions: [],
      conflicts: [],
      outcomes: [{ harness: 'public/demo', claim: 'section:AGENTS.md#public/demo#instructions', mode: 'section', path: 'AGENTS.md', kind: 'created', detail: 'created', attention: false }],
      scripts: [],
      warnings: [],
      changes: [
        { path: 'AGENTS.md', after: text('# Demo\nRun the checks.\n') },
        { path: 'README.md', before: text('# Repo\n'), after: text('# Repo\n\nHarnessed.\n') },
        ...(out ? [] : [{ path: '.claude/hooks/harnessed/demo/check.sh', after: { content: new TextEncoder().encode(HOOK.content), executable: true } }]),
      ],
    };
  }

  async inspectLibrary(url: string) {
    this.inspected.push(url);
    return url.includes('clash') ? { namespace: 'acme', name: 'Clash' } : { namespace: url.includes('public-claim') ? 'public' : 'acme', name: 'Acme harnesses' };
  }
  async catalog() {
    return { harnesses: [], libraries: [] };
  }
  async detail() {
    return null;
  }
  async overview() {
    return { lock: false, packageManager: null, applications: [], targets: [], errors: [] };
  }
  async plan(input: EngineOperationInput) {
    this.plans.push(input);
    return this.planned(input.declined);
  }
  async write(input: EngineWriteInput) {
    this.writes.push(input);
    const plan = this.planned(input.declined);
    if (plan.planHash !== input.planHash) throw new HarnessEngineRefusal('plan-changed', 'The plan changed since it was shown: review it again');
    for (const change of plan.changes) {
      if (!change.after) continue;
      mkdirSync(join(input.dir, change.path, '..'), { recursive: true });
      writeFileSync(join(input.dir, change.path), change.after.content, { mode: change.after.executable ? 0o755 : 0o644 });
    }
    return { written: true, reason: null, plan, scripts: [], unreviewed: [], message: `chore(harness): ${plan.subject}\n` };
  }
  async starterItem() {
    return { create: { ...HOOK, id: 'create', kind: 'create', content: 'pnpm create demo', hash: 'sha256:create' }, version: '1.0.0' };
  }
  async createStarter() {
    return { create: { ...HOOK, id: 'create', kind: 'create', content: 'pnpm create demo', hash: 'sha256:create' }, version: '1.0.0', plan: this.planned() };
  }
}

function rig(t: { after(fn: () => void): void }) {
  const config = tempConfig();
  const db = new Db(config);
  t.after(() => db.close());
  const repo = join(config.workspaceDir, 'shop');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# Repo\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const engine = new FakeEngine();
  const service = new HarnessService({
    dataDir: config.dataDir,
    db: db.connection,
    projectPath: (id) => {
      if (id !== 'p1') throw new HarnessError('not-found', 'project not found');
      return repo;
    },
    engine: async () => engine,
  });
  return { config, db, repo, engine, service };
}

const accept = (hash = HOOK.hash) => [{ id: HOOK.id, hash, accepted: true }];

test('a fresh install reads the public library alone, and a new library is fetched once to learn its namespace', async (t) => {
  const { service, engine, config } = rig(t);
  assert.deepEqual(await service.listLibraries(), DEFAULT_LIBRARIES);
  const saved = await service.replaceLibraries({ libraries: [{ url: DEFAULT_LIBRARIES[0]?.url }, { url: 'git@example.com:acme/harnesses.git', waitDays: 0 }] });
  assert.deepEqual(saved.map((l) => [l.namespace, l.waitDays, l.public]), [['public', 7, true], ['acme', 0, false]]);
  assert.deepEqual(engine.inspected, ['git@example.com:acme/harnesses.git']);
  // Stored as the settings document, without the derived `public`
  const stored = JSON.parse(readFileSync(join(config.dataDir, HARNESS_LIBRARIES_FILE), 'utf8')) as { libraries: Record<string, unknown>[] };
  assert.equal(stored.libraries[1]?.namespace, 'acme');
  assert.equal('public' in (stored.libraries[1] ?? {}), false);
  // Known again: not fetched a second time, and its wait can change
  await service.replaceLibraries({ libraries: [{ url: 'git@example.com:acme/harnesses', waitDays: 3 }] });
  assert.equal(engine.inspected.length, 1);
  assert.deepEqual((await service.listLibraries()).map((l) => l.waitDays), [3]);
});

test('a library address that could reach git as an option or a program, or a namespace twice, is refused before anything is written', async (t) => {
  const { service, config } = rig(t);
  for (const libraries of [
    [{ url: '--upload-pack=touch /tmp/x' }],
    [{ url: 'ext::sh -c touch% /tmp/x' }],
    [{ url: 'https://example.com/a b' }],
    [{ url: 'https://example.com/a' }, { url: 'https://EXAMPLE.com/a.git/' }],
    [{ url: 'https://example.com/a', waitDays: 1.5 }],
    [{ url: 'https://example.com/a', waitDays: 366 }],
    [{ url: 'https://example.com/acme' }, { url: 'https://example.com/clash' }],
    [{ url: 'https://example.com/public-claim' }],
  ]) {
    await assert.rejects(service.replaceLibraries({ libraries }), (err: unknown) => err instanceof HarnessError && err.reason === 'invalid', JSON.stringify(libraries));
  }
  assert.equal(existsSync(join(config.dataDir, HARNESS_LIBRARIES_FILE)), false);
});

test('execute writes the plan the person saw on a new branch, records every consent, and leaves the checkout alone', async (t) => {
  const { service, repo, db, config } = rig(t);
  const plan = await service.plan('p1', { op: 'apply', harness: 'public/demo' });
  const head = git(repo, 'rev-parse', 'HEAD');
  assert.equal(plan.base.commit, head);
  assert.equal(plan.base.branch, 'main');
  assert.equal(plan.branch, `harnessed/apply-demo-${head.slice(0, 7)}`);
  const readme = plan.files.find((f) => f.path === 'README.md');
  assert.equal(readme?.status, 'modified');
  assert.match(readme?.diff ?? '', /^diff --git a\/README\.md b\/README\.md/m);
  assert.match(readme?.diff ?? '', /^\+Harnessed\.$/m);
  assert.equal(readme?.additions, 2);
  const hook = plan.files.find((f) => f.path === HOOK.id.slice('file:'.length));
  assert.equal(hook?.status, 'added');
  assert.equal(hook?.executable, true);
  assert.equal(plan.files.find((f) => f.path === 'AGENTS.md')?.mode, 'section');
  // Planning left no worktree behind
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);

  const result = await service.execute('p1', { planHash: plan.planHash, consents: accept() }, 'token:owner');
  assert.equal(result.written, true);
  assert.equal(result.branch, plan.branch);
  assert.equal(git(repo, 'rev-parse', `${result.branch}`), result.commit);
  assert.equal(git(repo, 'log', '-1', '--format=%s', `${result.branch}`), 'chore(harness): apply public/demo 1.0.0');
  assert.match(git(repo, 'show', `${result.branch}:AGENTS.md`), /Run the checks/);
  assert.match(result.stat ?? '', /3 files changed/);
  // The person's checkout: still on main, untouched, and the lane is gone
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(repo, 'AGENTS.md')), false);
  assert.deepEqual(readdirSync(join(config.dataDir, 'harness-lanes')), []);

  const rows = service.consents.list('p1');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]?.itemId, rows[0]?.itemHash, rows[0]?.accepted, rows[0]?.actor, rows[0]?.planHash], [HOOK.id, HOOK.hash, true, 'token:owner', plan.planHash]);
  assert.equal(db.connection.prepare('SELECT COUNT(*) AS n FROM harness_consents').get()?.n, 1);
  // A plan is written once
  await assert.rejects(service.execute('p1', { planHash: plan.planHash, consents: accept() }, 'token:owner'), (err: unknown) => err instanceof HarnessError && err.reason === 'plan-unknown');
});

test('execute refuses a plan hash the engine no longer computes, and writes no branch', async (t) => {
  const { service, engine, repo } = rig(t);
  const plan = await service.plan('p1', { op: 'apply', harness: 'public/demo' });
  engine.hash = 'sha256:plan-2';
  await assert.rejects(service.execute('p1', { planHash: plan.planHash, consents: accept() }, 'local'), (err: unknown) => err instanceof HarnessError && err.reason === 'plan-changed' && err.statusCode === 409);
  assert.equal(engine.writes.length, 1);
  assert.equal(git(repo, 'branch', '--list', 'harnessed/*'), '');
});

test('execute refuses when HEAD moved, when the answers differ, or for a hash it never planned', async (t) => {
  const { service, engine, repo } = rig(t);
  await assert.rejects(service.execute('p1', { planHash: 'sha256:never', consents: [] }, 'local'), (err: unknown) => err instanceof HarnessError && err.reason === 'plan-unknown');

  const plan = await service.plan('p1', { op: 'apply', harness: 'public/demo' });
  await assert.rejects(
    service.execute('p1', { planHash: plan.planHash, consents: accept(), resolutions: [{ claim: 'README.md', answer: 'theirs' }] }, 'local'),
    (err: unknown) => err instanceof HarnessError && err.reason === 'plan-changed',
  );
  writeFileSync(join(repo, 'later.txt'), 'x\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'later');
  await assert.rejects(service.execute('p1', { planHash: plan.planHash, consents: accept() }, 'local'), (err: unknown) => err instanceof HarnessError && err.reason === 'plan-changed');
  assert.equal(engine.writes.length, 0);
});

test('an executable item refused, or accepted at another hash, writes nothing, and the refusal is recorded too', async (t) => {
  const { service, engine, repo } = rig(t);
  const plan = await service.plan('p1', { op: 'apply', harness: 'public/demo' });
  for (const consents of [[], [{ id: HOOK.id, hash: HOOK.hash, accepted: false }], accept('sha256:other')]) {
    await assert.rejects(service.execute('p1', { planHash: plan.planHash, consents }, 'token:owner'), (err: unknown) => err instanceof HarnessError && err.reason === 'consent-missing' && err.message.includes(HOOK.id));
  }
  assert.equal(engine.writes.length, 0);
  assert.equal(git(repo, 'branch', '--list', 'harnessed/*'), '');
  const rows = service.consents.list('p1');
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => !r.accepted));
});

test('a declined item is planned out and written out: the rest goes on the branch, and the decline is recorded as not accepted', async (t) => {
  const { service, engine, repo } = rig(t);
  const plan = await service.plan('p1', { op: 'apply', harness: 'public/demo', declined: [HOOK.id, HOOK.id] });
  assert.deepEqual(engine.plans[0]?.declined, [HOOK.id], 'each id once');
  assert.deepEqual(plan.items, []);
  assert.deepEqual(plan.declined.map((d) => [d.id, d.reason]), [[HOOK.id, 'declined']]);
  assert.equal(plan.files.some((f) => f.path.endsWith('check.sh')), false, 'the declined script is not among the files');
  assert.equal(plan.planHash, 'sha256:plan-1-without-hook');

  // The declines are part of the plan: others make another one, and an item cannot be both answers
  await assert.rejects(service.execute('p1', { planHash: plan.planHash, consents: [], declined: [] }, 'local'), (err: unknown) => err instanceof HarnessError && err.reason === 'plan-changed');
  await assert.rejects(service.execute('p1', { planHash: plan.planHash, consents: accept(), declined: [HOOK.id] }, 'local'), (err: unknown) => err instanceof HarnessError && err.reason === 'invalid' && err.message.includes(HOOK.id));
  assert.equal(engine.writes.length, 0);

  const result = await service.execute('p1', { planHash: plan.planHash, consents: [], declined: [HOOK.id] }, 'token:owner');
  assert.equal(result.written, true);
  assert.deepEqual(engine.writes.at(-1)?.declined, [HOOK.id]);
  assert.match(git(repo, 'show', `${result.branch}:AGENTS.md`), /Run the checks/);
  assert.equal(git(repo, 'ls-tree', '-r', '--name-only', `${result.branch}`).includes('check.sh'), false);
  const rows = service.consents.list('p1');
  assert.deepEqual(rows.map((r) => [r.itemId, r.accepted]), [[HOOK.id, false]]);
});

test('an item neither accepted nor declined still stops the operation: silence is never consent', async (t) => {
  const { service, engine } = rig(t);
  const plan = await service.plan('p1', { op: 'apply', harness: 'public/demo' });
  await assert.rejects(service.execute('p1', { planHash: plan.planHash, consents: [], declined: [] }, 'local'), (err: unknown) => err instanceof HarnessError && err.reason === 'consent-missing');
  assert.equal(engine.writes.length, 0);
});

test('what a declined script takes with it is named for it: the hook entry that runs it', () => {
  const item = (id: string, content: string): HarnessExecutableItem => ({ id, kind: id.slice(0, id.indexOf(':')), harness: 'public/demo', content, hash: `sha256:${id}`, why: null, needsConsent: true });
  const script = item('file:.claude/hooks/harnessed/demo/check.sh', '#!/bin/sh\n');
  const stop = item('settings-hook:.claude/settings.json#/hooks/Stop', '[{"hooks":[{"command":"\\"$CLAUDE_PROJECT_DIR\\"/.claude/hooks/harnessed/demo/check.sh"}]}]');
  const lint = item('package-script:package.json#/scripts/lint', '"biome check"');
  const base = { op: 'apply' as const, subject: 's', slug: 's', ok: true, planHash: 'h', steps: [], decisions: [], conflicts: [], outcomes: [], scripts: [], warnings: [], changes: [] };
  const full: EnginePlan = { ...base, items: [script, stop, lint], declined: [] };
  const { needsConsent: _asked, ...declined } = script;
  const without: EnginePlan = { ...base, items: [lint], declined: [{ ...declined, reason: 'declined', because: null }] };
  assert.deepEqual(leftOutWith(full, without).map((d) => [d.id, d.reason, d.because]), [[stop.id, 'with', script.id]]);
  // Two declined items and an entry that names neither: left out with them, for no one of them
  const other = { ...declined, id: 'file:Makefile', reason: 'declined' as const, because: null };
  const unnamed = { ...stop, content: '[]' };
  assert.deepEqual(leftOutWith({ ...full, items: [script, unnamed, lint] }, { ...without, declined: [...without.declined, other] }).map((d) => [d.id, d.because]), [[stop.id, null]]);
  assert.deepEqual(leftOutWith(full, full), []);
});

test('a project that is no git repository has no harnesses, and a plan for it is refused', async (t) => {
  const { service, config, db } = rig(t);
  const plain = join(config.workspaceDir, 'plain');
  mkdirSync(plain, { recursive: true });
  const other = new HarnessService({ dataDir: config.dataDir, db: db.connection, projectPath: () => plain, engine: async () => new FakeEngine() });
  assert.deepEqual(await other.project('x'), { projectId: 'x', git: false, lock: false, packageManager: null, applications: [], targets: [], errors: [] });
  await assert.rejects(other.plan('x', { op: 'apply', harness: 'public/demo' }), (err: unknown) => err instanceof HarnessError && err.reason === 'not-git');
  await assert.rejects(service.plan('p1', { op: 'apply', harness: 'Not An Id' }), (err: unknown) => err instanceof HarnessError && err.reason === 'invalid');
});

test('an engine that cannot be loaded answers 503 with why, and is tried again on the next request', async (t) => {
  const { service } = rig(t);
  let calls = 0;
  service.useEngine(async () => {
    calls++;
    throw new Error('Cannot find package');
  });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(service.catalog(), (err: unknown) => err instanceof HarnessError && err.statusCode === 503 && /Cannot find package/.test(err.message));
  }
  assert.equal(calls, 2);
});

test('a starter is shown before it runs, its plan is reviewed, and the first commit is made after', async (t) => {
  const { service, config } = rig(t);
  const path = join(config.workspaceDir, 'fresh');
  const first = await service.newFromStarter({ harness: 'public/demo', path }, 'local');
  assert.equal(first.stage, 'create');
  assert.equal(existsSync(path), false);
  const second = await service.newFromStarter({ harness: 'public/demo', path, consents: [{ id: 'create', hash: first.create.hash, accepted: true }] }, 'local');
  assert.equal(second.stage, 'review');
  assert.match(second.plan?.files.find((f) => f.path === 'AGENTS.md')?.diff ?? '', /^\+# Demo$/m);
  // A plan it did not show is not written
  await assert.rejects(service.newFromStarter({ harness: 'public/demo', path, planHash: 'sha256:never', consents: accept() }, 'local'), (err: unknown) => err instanceof HarnessError && err.reason === 'plan-unknown');
  mkdirSync(path, { recursive: true });
  const done = await service.newFromStarter({ harness: 'public/demo', path, planHash: second.plan?.planHash, consents: accept() }, 'local');
  assert.equal(done.stage, 'done');
  assert.equal(git(path, 'rev-parse', 'HEAD'), done.commit);
  assert.equal(git(path, 'log', '-1', '--format=%s'), 'chore: create fresh from public/demo 1.0.0');
});

test('the real engine loads, and the adapter reads a workspace and refuses an unknown library in its own words', async (t) => {
  const { config } = rig(t);
  const mod = await importHarnessed();
  const engine = harnessedEngine(mod, { cacheDir: join(config.dataDir, 'harnessed', 'cache') });
  const repo = join(config.workspaceDir, 'mono');
  mkdirSync(join(repo, 'apps', 'web'), { recursive: true });
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'mono', private: true, packageManager: 'pnpm@10.17.1' }));
  writeFileSync(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n');
  writeFileSync(join(repo, 'apps', 'web', 'package.json'), JSON.stringify({ name: '@mono/web', dependencies: { react: '19.0.0' } }));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');

  const read = await engine.overview(repo, []);
  assert.equal(read.lock, false);
  assert.equal(read.packageManager, 'pnpm');
  assert.deepEqual(read.targets.map((target) => target.target), ['.', 'apps/web']);
  assert.deepEqual(read.applications, []);

  await assert.rejects(engine.plan({ dir: repo, libraries: [], request: { op: 'apply', harness: 'public/demo' }, resolutions: [], declined: [] }), (err: unknown) => err instanceof HarnessEngineRefusal && err.reason === 'refused' && /namespace "public"/.test(err.message));
});

test('detecting a directory that is no project reads what a project reads, and a path that is no repository is git:false rather than a fault', async (t) => {
  const { service, repo, config } = rig(t);
  const read = await service.detectPath(`${repo}/`);
  assert.deepEqual(read, { path: repo, git: true, lock: false, packageManager: null, applications: [], targets: [], errors: [] });

  const plain = join(config.workspaceDir, 'plain');
  mkdirSync(plain, { recursive: true });
  const none = { git: false, lock: false, packageManager: null, applications: [], targets: [], errors: [] };
  assert.deepEqual(await service.detectPath(plain), { path: plain, ...none });
  assert.deepEqual(await service.detectPath(join(config.workspaceDir, 'missing')), { path: join(config.workspaceDir, 'missing'), ...none });
  assert.deepEqual(await service.detectPath(join(repo, 'README.md')), { path: join(repo, 'README.md'), ...none });
});

test('detecting a directory refuses a missing or relative path as invalid, and never writes', async (t) => {
  const { service, engine, repo } = rig(t);
  for (const bad of [undefined, '', '   ', 'relative/dir', '../shop', 42]) {
    await assert.rejects(service.detectPath(bad), (err: unknown) => err instanceof HarnessError && err.reason === 'invalid');
  }
  await service.detectPath(repo);
  assert.equal(engine.writes.length, 0);
  assert.equal(git(repo, 'branch', '--list', 'harnessed/*'), '');
});

/**
 * A library of one harness, `t/guard`: a guide it owns and a hook that runs before a turn ends (a
 * script and its settings entry, two items), indexed by the engine's own command line as a library
 * without CI is
 */
function guardLibrary(dir: string): void {
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const base = 'harnesses/guard';
  put('CODEOWNERS', '/harnesses/guard/ @t\n');
  put(`${base}/harness.json`, JSON.stringify({
    schema: 1,
    id: 't/guard',
    version: '1.0.0',
    summary: 'A guide and a hook',
    stacks: ['t'],
    engines: { harnessed: '>=0.0.0' },
    detect: [{ file: 'README.md' }],
    scope: 'root',
    files: { root: [{ path: 'docs/GUARD.md', mode: 'owned' }] },
    intent: { root: { hooks: [{ event: 'before-stop', script: 'intent/hooks/check.sh', blocking: true }] } },
  }));
  put(`${base}/permissions.json`, JSON.stringify({ hooks: [{ event: 'before-stop', script: 'intent/hooks/check.sh', why: 'Stop the turn while the guide is missing' }] }));
  put(`${base}/README.md`, '# guard\n');
  put(`${base}/files/root/docs/GUARD.md`, '# Guard\n');
  put(`${base}/intent/hooks/check.sh`, '#!/bin/sh\ntest -f docs/GUARD.md\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'guard 1.0.0');
  git(dir, 'tag', 'guard@1.0.0');
  const bin = join(dirname(createRequire(import.meta.url).resolve('@yeyo11/harnessed/package.json')), 'dist/cli/index.js');
  execFileSync(process.execPath, [bin, 'library', 'index', dir, '--namespace', 't', '--name', 'Test library'], { stdio: 'pipe' });
  git(dir, 'add', 'index.json');
  git(dir, 'commit', '-q', '-m', 'index');
}

test('with the real engine, a declined hook leaves its script out, the rest is applied, and the lock and the tab call it declined, not drift', async (t) => {
  const { service, repo, config } = rig(t);
  const mod = await importHarnessed();
  service.useEngine(harnessedEngine(mod, { cacheDir: join(config.dataDir, 'harnessed', 'cache') }));
  const library = join(config.dataDir, 'library');
  guardLibrary(library);
  await service.replaceLibraries({ libraries: [{ url: library, waitDays: 0 }] });
  const request = { op: 'apply', harness: 't/guard', version: '1.0.0' };

  const whole = await service.plan('p1', request);
  const script = whole.items.find((i) => i.id.startsWith('file:'))?.id ?? '';
  const hook = whole.items.find((i) => i.id.startsWith('settings-hook:'))?.id ?? '';
  assert.match(script, /^file:\.claude\/hooks\/harnessed\/t\/guard\/.*check\.sh$/);
  assert.match(hook, /^settings-hook:\.claude\/settings\.json#\/hooks\/Stop/);
  assert.deepEqual(whole.declined, []);

  // Declining the hook takes the script that only it runs
  const noHook = await service.plan('p1', { ...request, declined: [hook] });
  assert.deepEqual(noHook.items, []);
  assert.deepEqual(noHook.declined.map((d) => [d.id, d.reason, d.because]), [[script, 'only-for', hook], [hook, 'declined', null]].sort((a, b) => ((a[0] ?? '') < (b[0] ?? '') ? -1 : 1)));
  assert.notEqual(noHook.planHash, whole.planHash);
  const paths = noHook.files.map((f) => f.path);
  assert.ok(paths.includes('docs/GUARD.md') && paths.includes('harnessed.lock.json'), paths.join());
  assert.ok(!paths.some((p) => p.endsWith('check.sh') || p === '.claude/settings.json'), paths.join());

  // Declining the script takes the hook entry that runs it, which the engine leaves unnamed
  const noScript = await service.plan('p1', { ...request, declined: [script] });
  assert.deepEqual(noScript.declined.map((d) => [d.id, d.reason, d.because]), [[script, 'declined', null], [hook, 'with', script]].sort((a, b) => ((a[0] ?? '') < (b[0] ?? '') ? -1 : 1)));

  const done = await service.execute('p1', { planHash: noHook.planHash, consents: [], declined: [hook] }, 'local');
  assert.equal(done.written, true);
  const files = git(repo, 'ls-tree', '-r', '--name-only', `${done.branch}`).split('\n');
  assert.ok(files.includes('docs/GUARD.md') && !files.some((f) => f.endsWith('check.sh')) && !files.includes('.claude/settings.json'), files.join());
  const lock = JSON.parse(git(repo, 'show', `${done.branch}:harnessed.lock.json`)) as { applications: { declined?: { id: string; onlyFor?: string }[] }[] };
  assert.deepEqual(lock.applications[0]?.declined?.map((d) => [d.id, d.onlyFor ?? null]), [[script, hook], [hook, null]].sort((a, b) => ((a[0] ?? '') < (b[0] ?? '') ? -1 : 1)));

  git(repo, 'merge', '--ff-only', '-q', `${done.branch}`);
  const read = await service.project('p1');
  const app = read.applications[0];
  assert.equal(app?.state, 'up-to-date');
  assert.deepEqual(app?.executableDrift, []);
  assert.ok(app?.claims.every((c) => c.state === 'ok'), JSON.stringify(app?.claims));
  assert.deepEqual(app?.declined, [{ id: script, onlyFor: hook }, { id: hook, onlyFor: null }].sort((a, b) => (a.id < b.id ? -1 : 1)));
});

test('a harness whose only version is still waiting is listed, read and recommended, and applies only when the version is named', async (t) => {
  const { service, config } = rig(t);
  const mod = await importHarnessed();
  const logged: string[] = [];
  service.useEngine(harnessedEngine(mod, { cacheDir: join(config.dataDir, 'harnessed', 'cache'), warn: (text) => logged.push(text) }));
  const library = join(config.dataDir, 'library');
  // Committed now, so a library that waits 7 days offers nothing yet
  guardLibrary(library);
  await service.replaceLibraries({ libraries: [{ url: library, waitDays: 7 }] });

  const [listed] = (await service.catalog()).harnesses;
  assert.equal(listed?.id, 't/guard');
  assert.equal(listed?.latest, null);
  assert.deepEqual(listed?.versions.map((v) => [v.version, v.state]), [['1.0.0', 'waiting']]);

  const detail = await service.detail('t', 'guard');
  assert.equal(detail.version, '1.0.0');
  assert.equal(detail.latest, null);
  assert.equal(detail.versions[0]?.state, 'waiting');
  assert.ok(Date.parse(detail.versions[0]?.offeredAt ?? '') > Date.now());
  assert.equal(detail.permissions.hooks.length, 1);

  const read = await service.project('p1');
  assert.deepEqual(read.targets.flatMap((target) => target.recommendations.map((r) => r.harness)), ['t/guard']);
  // Reading applies nothing, so nothing is logged as used
  assert.deepEqual(logged, []);

  await assert.rejects(service.plan('p1', { op: 'apply', harness: 't/guard' }), (err: unknown) => err instanceof HarnessError && /no version that can be offered yet/.test(err.message));
  const plan = await service.plan('p1', { op: 'apply', harness: 't/guard', version: '1.0.0' });
  assert.equal(plan.ok, true);
});
