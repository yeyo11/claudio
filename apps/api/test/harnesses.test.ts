import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig } from '@claudio/core';
import type { HarnessLibrariesDocument, HarnessOperationResult, HarnessPlan, Project, ProjectHarnesses, RepositoryHarnesses } from '@claudio/shared';
import { HarnessEngineRefusal, type EnginePlan, type HarnessEngine } from '../../../packages/core/src/harnesses/engine.ts';
import { buildApp } from '../src/app.ts';

// The harness routes over a real core and a scratch repository, with an engine of the test's own
// (docs/harnesses.md): the libraries document, plan and execute end to end, the refusal of a plan
// hash that changed, and every write refused to a chat's token.

const json = (body: unknown, headers: Record<string, string> = {}) => ({ payload: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
const authed = (token: string, body: unknown) => json(body, { authorization: `Bearer ${token}` });
const fromChat = (token: string, body?: unknown) => ({
  remoteAddress: '127.0.0.1',
  ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  headers: { host: '127.0.0.1:34331', authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
});
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function fakeEngine(state: { hash: string }): HarnessEngine {
  const plan = (): EnginePlan => ({
    op: 'apply',
    subject: 'apply public/demo 1.0.0',
    slug: 'apply-demo',
    ok: true,
    planHash: state.hash,
    steps: [],
    items: [],
    declined: [],
    decisions: [],
    conflicts: [],
    outcomes: [],
    scripts: [],
    warnings: [],
    changes: [{ path: 'AGENTS.md', after: { content: new TextEncoder().encode('# Demo\n'), executable: false } }],
  });
  return {
    inspectLibrary: async () => ({ namespace: 'acme', name: 'Acme' }),
    catalog: async () => ({ harnesses: [], libraries: [] }),
    detail: async () => null,
    overview: async () => ({ lock: false, packageManager: null, applications: [], targets: [], errors: [] }),
    plan: async () => plan(),
    write: async (input) => {
      if (input.planHash !== state.hash) throw new HarnessEngineRefusal('plan-changed', 'The plan changed since it was shown: review it again');
      writeFileSync(join(input.dir, 'AGENTS.md'), '# Demo\n');
      return { written: true, reason: null, plan: plan(), scripts: [], unreviewed: [], message: 'chore(harness): apply public/demo 1.0.0\n' };
    },
    starterItem: async () => {
      throw new HarnessEngineRefusal('refused', 'not a starter');
    },
    createStarter: async () => {
      throw new HarnessEngineRefusal('refused', 'not a starter');
    },
  };
}

interface Wrapper {
  app: FastifyInstance;
  core: Core;
  root: string;
  project: Project;
  state: { hash: string };
}

async function wrapper(): Promise<Wrapper> {
  const root = mkdtempSync(join(tmpdir(), 'claudio-api-harnesses-'));
  const core = new Core(loadConfig({ CLAUDE_CONFIG_DIR: join(root, 'claude'), CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'), CLAUDIO_DATA_DIR: join(root, 'data') }));
  const state = { hash: 'sha256:one' };
  core.harnesses.useEngine(fakeEngine(state));
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  const path = join(root, 'shop');
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  writeFileSync(join(path, 'README.md'), '# Shop\n');
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'init');
  const res = await app.inject({ method: 'POST', url: '/api/projects/import', ...json({ path, name: 'shop', template: 'software', modules: ['board'] }) });
  assert.equal(res.statusCode, 201, res.body);
  return { app, core, root, project: res.json<Project>(), state };
}

const finish = (w: Wrapper) => async () => {
  await w.core.shutdown();
  await w.app.close();
  rmSync(w.root, { recursive: true, force: true });
};

test('plan and execute make one commit on a new branch, and a plan hash that changed is refused with 409', async (t) => {
  const w = await wrapper();
  t.after(finish(w));
  const libraries = await w.app.inject({ url: '/api/harness-libraries' });
  assert.equal(libraries.statusCode, 200);
  assert.deepEqual(libraries.json<HarnessLibrariesDocument>().libraries.map((l) => l.namespace), ['public']);

  const overview = await w.app.inject({ url: `/api/projects/${w.project.id}/harnesses` });
  assert.equal(overview.json<ProjectHarnesses>().git, true);
  assert.equal((await w.app.inject({ url: '/api/projects/nope/harnesses' })).statusCode, 404);

  const planUrl = `/api/projects/${w.project.id}/harnesses/plan`;
  const executeUrl = `/api/projects/${w.project.id}/harnesses/execute`;
  const plan = (await w.app.inject({ method: 'POST', url: planUrl, ...json({ op: 'apply', harness: 'public/demo' }) })).json<HarnessPlan>();
  assert.equal(plan.planHash, 'sha256:one');
  assert.match(plan.files[0]?.diff ?? '', /^\+# Demo$/m);

  // The engine now computes another plan: execute refuses it and makes no branch
  w.state.hash = 'sha256:two';
  const changed = await w.app.inject({ method: 'POST', url: executeUrl, ...json({ planHash: plan.planHash, consents: [] }) });
  assert.equal(changed.statusCode, 409);
  assert.equal(changed.json().code, 'plan-changed');
  assert.equal(git(w.project.path, 'branch', '--list', 'harnessed/*'), '');

  const again = (await w.app.inject({ method: 'POST', url: planUrl, ...json({ op: 'apply', harness: 'public/demo' }) })).json<HarnessPlan>();
  const done = await w.app.inject({ method: 'POST', url: executeUrl, ...json({ planHash: again.planHash, consents: [] }) });
  assert.equal(done.statusCode, 200, done.body);
  const result = done.json<HarnessOperationResult>();
  assert.equal(git(w.project.path, 'rev-parse', result.branch ?? 'missing'), result.commit);
  assert.equal(git(w.project.path, 'status', '--porcelain'), '');

  const unknown = await w.app.inject({ method: 'POST', url: executeUrl, ...json({ planHash: 'sha256:never', consents: [] }) });
  assert.equal(unknown.statusCode, 409);
  assert.equal(unknown.json().code, 'plan-unknown');
  const bad = await w.app.inject({ method: 'POST', url: planUrl, ...json({ op: 'install' }) });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().code, 'invalid');
});

test("a chat's token reads harnesses but cannot change libraries, plan, execute or start a project", async (t) => {
  const w = await wrapper();
  t.after(finish(w));
  const created = await w.app.inject({ method: 'POST', url: '/api/security/token', ...json({}) });
  const owner = (created.json() as { token: string }).token;
  await w.app.inject({ method: 'PUT', url: '/api/security/auth', ...authed(owner, { mode: 'token' }) });
  const chat = w.core.security.chatTokens.mint('chat-42');

  const refused: Array<[string, string, unknown]> = [
    ['PUT', '/api/harness-libraries', { libraries: [] }],
    ['POST', `/api/projects/${w.project.id}/harnesses/plan`, { op: 'apply', harness: 'public/demo' }],
    ['POST', `/api/projects/${w.project.id}/harnesses/execute`, { planHash: 'sha256:one', consents: [] }],
    ['POST', '/api/projects/new-from-starter', { harness: 'public/demo', path: join(w.root, 'fresh') }],
  ];
  for (const [method, url, body] of refused) {
    const res = await w.app.inject({ method: method as 'PUT', url, ...fromChat(chat, body) });
    assert.equal(res.statusCode, 403, `${method} ${url}`);
    assert.match(res.json().error, /chat's token/);
  }
  // Nothing was changed by those: the libraries are still the default
  const libraries = await w.app.inject({ url: '/api/harness-libraries', ...fromChat(chat) });
  assert.equal(libraries.statusCode, 200);
  assert.equal(libraries.json<HarnessLibrariesDocument>().libraries.length, 1);
  assert.equal((await w.app.inject({ url: `/api/projects/${w.project.id}/harnesses`, ...fromChat(chat) })).statusCode, 200);
  assert.equal((await w.app.inject({ url: '/api/harnesses', ...fromChat(chat) })).statusCode, 200);
  assert.equal((await w.app.inject({ url: `/api/harnesses/detect?path=${encodeURIComponent(join(w.root, 'shop'))}`, ...fromChat(chat) })).statusCode, 200);
  // And the owner's credential reaches the same writes
  const plan = await w.app.inject({ method: 'POST', url: `/api/projects/${w.project.id}/harnesses/plan`, ...authed(owner, { op: 'apply', harness: 'public/demo' }) });
  assert.equal(plan.statusCode, 200, plan.body);
});

test('detecting a directory before it is a project answers what the Harness tab reads, git:false outside a repository and 400 for a bad path', async (t) => {
  const w = await wrapper();
  t.after(finish(w));
  const detect = (path?: string) => w.app.inject({ url: `/api/harnesses/detect${path === undefined ? '' : `?path=${encodeURIComponent(path)}`}` });

  const repo = await detect(join(w.root, 'shop'));
  assert.equal(repo.statusCode, 200);
  assert.deepEqual(repo.json<RepositoryHarnesses>(), { path: join(w.root, 'shop'), git: true, lock: false, packageManager: null, applications: [], targets: [], errors: [] });

  const plain = join(w.root, 'not-a-repo');
  mkdirSync(plain, { recursive: true });
  assert.equal((await detect(plain)).json<RepositoryHarnesses>().git, false);
  const missing = await detect(join(w.root, 'missing'));
  assert.equal(missing.statusCode, 200);
  assert.equal(missing.json<RepositoryHarnesses>().git, false);

  for (const bad of [undefined, '', 'relative/dir']) {
    const res = await detect(bad);
    assert.equal(res.statusCode, 400, res.body);
  }
});
