// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { HarnessApplication, HarnessExecutableItem, HarnessPlan, Project, ProjectHarnesses } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@claudio/ui/components/controls';
import i18n from '../src/i18n';
import { harnessKeys } from '../src/lib/api/harnesses';
import { ProjectHarness } from '../src/pages/home/harness/ProjectHarness';
import { ReviewAnswers } from '../src/pages/home/harness/ReviewAnswers';
import { ReviewConfirm } from '../src/pages/home/harness/ReviewConfirm';
import { ReviewFiles } from '../src/pages/home/harness/ReviewFiles';
import { ReviewRuns } from '../src/pages/home/harness/ReviewRuns';
import { blockers, consentKey } from '../src/pages/home/harness/model';

// The Harness tab and the apply review (docs/plans/harnesses.md §10.3): what the references draw,
// as markup. The interactions are the model's (harness-model.test.ts); these hold what a person
// sees when each one has happened.

const repo = { commonDir: '/tmp/shop/.git', mainCheckout: '/tmp/shop', subdir: '', remote: null, bare: false };
const project: Project = { id: 'p1', name: 'shop', path: '/tmp/shop', worktrees: [], repo, removedWorktrees: 0, insideWorktreeOf: null, exists: true, chatCount: 0, lastActivity: null, key: 'SHOP', modules: [] };

const app = (over: Partial<HarnessApplication> = {}): HarnessApplication => ({
  harness: 'public/tanstack-start',
  version: '1.4.0',
  part: 'package',
  target: 'apps/web',
  libraryUrl: 'https://github.com/yeyo11/harnessed-library',
  commit: 'a'.repeat(40),
  state: 'up-to-date',
  latest: '1.4.0',
  updateAvailable: false,
  revoked: null,
  claims: [{ claim: 'file:AGENTS.md', kind: 'section', path: 'AGENTS.md', state: 'ok', executable: false }],
  executableDrift: [],
  warnings: [],
  ...over,
});

const overview: ProjectHarnesses = {
  projectId: 'p1',
  git: true,
  lock: true,
  packageManager: 'pnpm',
  applications: [
    app({ state: 'update-available', updateAvailable: true, latest: '1.5.0' }),
    app({
      harness: 'public/nestjs',
      version: '2.1.0',
      target: 'apps/api',
      state: 'drift',
      // A file the team edited and a newer version waiting: the update is the case with most to merge
      updateAvailable: true,
      latest: '2.2.0',
      claims: [
        { claim: 'a', kind: 'file', path: 'biome.json', state: 'edited', executable: false },
        { claim: 'b', kind: 'file', path: 'tsconfig.json', state: 'ok', executable: false },
      ],
    }),
  ],
  targets: [
    { target: '.', name: 'shop', parts: ['root'], workspaces: ['pnpm'], facts: [], recommendations: [] },
    { target: 'apps/web', name: '@shop/web', parts: ['package'], workspaces: ['pnpm'], facts: [], recommendations: [] },
    { target: 'apps/api', name: '@shop/api', parts: ['package'], workspaces: ['pnpm'], facts: [], recommendations: [] },
    {
      target: 'packages/shared',
      name: '@shop/shared',
      parts: ['package'],
      workspaces: ['pnpm'],
      facts: [],
      recommendations: [
        {
          harness: 'public/typescript-lib',
          parts: ['package'],
          evidence: [{ kind: 'file', subject: 'tsconfig.json', negated: false, holds: true, found: ['tsconfig.json'], text: 'tsconfig.json exists' }],
          existing: [],
        },
      ],
    },
  ],
  errors: [],
};

async function render(node: ReactNode, language = 'en', seed?: (client: QueryClient) => void): Promise<string> {
  const client = new QueryClient();
  seed?.(client);
  await i18n.changeLanguage(language);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>{node}</TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const tab = (language = 'en', data: ProjectHarnesses = overview) => render(<ProjectHarness project={project} />, language, (client) => client.setQueryData(harnessKeys.project('p1'), data));

test.beforeEach(async () => {
  await i18n.changeLanguage('en');
});

test('the tab draws the repository as a tree, with each harness, its state in words and what fits where there is none', async () => {
  await i18n.changeLanguage('es');
  const html = await tab('es');
  assert.match(html, /Repositorio/);
  assert.match(html, /2 arneses en 4 destinos/);
  assert.match(html, /2 actualizaciones disponibles/);
  assert.match(html, /1 con cambios locales/);
  for (const path of ['apps/web', 'apps/api', 'packages/shared']) assert.ok(html.includes(path), path);
  assert.match(html, /tanstack-start/);
  assert.match(html, /1\.5\.0 disponible/);
  assert.match(html, /Cambios locales/);
  assert.match(html, /Sin arnés\./);
  assert.match(html, /Encaja/);
  assert.match(html, /typescript-lib/);
  assert.match(html, /tsconfig\.json exists/, 'the evidence is the engine\'s own words');
});

test('an update waiting leads to its review, a drifted one offers its changes, and a recommendation offers Apply', async () => {
  const html = await tab();
  assert.match(html, /<a [^>]*href="\/projects\/p1\/harnesses\/review\?project=p1&amp;op=update&amp;harness=public%2Ftanstack-start&amp;target=apps%2Fweb&amp;version=1\.5\.0"[^>]*>.*?Review update/);
  assert.match(html, /<button [^>]*aria-expanded="false"[^>]*>(?:<svg.*?<\/svg>)?View changes/);
  assert.match(html, /<a [^>]*href="\/projects\/p1\/harnesses\/review\?project=p1&amp;op=update&amp;harness=public%2Fnestjs&amp;target=apps%2Fapi&amp;version=2\.2\.0"[^>]*>.*?Review update/, 'local changes do not hide the way to the update');
  assert.match(html, /href="\/projects\/p1\/harnesses\/review\?project=p1&amp;op=apply&amp;harness=public%2Ftypescript-lib&amp;target=packages%2Fshared"[^>]*>(?:<svg.*?<\/svg>)?Apply</);
  assert.match(html, /href="\/harnesses"[^>]*>(?:<svg.*?<\/svg>)?Browse the library/);
  // A state is never a colour alone: each badge carries its word
  assert.match(html, /badge-idle[^>]*>.*?1\.5\.0 available/);
  assert.match(html, /badge-warn[^>]*>.*?Local changes/);
});

test('an update waiting opens its detail, and what the team changed says it stays', async () => {
  const html = await tab();
  assert.match(html, /1\.4\.0 <span class="h-arrow">→<\/span> 1\.5\.0/);
  // Local changes are told when "View changes" opens them, not before
  assert.doesNotMatch(html, /Your changes stay/);
});

test('a repository with nothing applied and nothing that fits says so once, with the way to the library', async () => {
  const html = await tab('en', { ...overview, applications: [], lock: false, targets: [{ target: '.', name: 'shop', parts: ['root'], workspaces: [], facts: [], recommendations: [] }] });
  assert.match(html, /No harness here yet/);
  assert.match(html, /It does not exist yet\. The first harness you apply creates it\./);
});

test('a project that is no git repository gets the reason, not a tree', async () => {
  const html = await render(<ProjectHarness project={{ ...project, repo: null }} />);
  assert.match(html, /This project is not a git repository/);
  assert.doesNotMatch(html, /h-tree/);
});

const item = (id: string, kind: string, over: Partial<HarnessExecutableItem> = {}): HarnessExecutableItem => ({
  id,
  kind,
  harness: 'public/tanstack-start',
  content: kind === 'file' ? '#!/usr/bin/env bash\nexit 2' : 'pnpm install --lockfile-only',
  hash: `sha256:${id.length.toString(16).padStart(8, '0')}${'ab'.repeat(28)}`,
  why: 'Block the end of a turn while tsc fails.',
  needsConsent: true,
  ...over,
});

const hook = item('file:apps/web/.claude/hooks/typecheck.sh', 'file');
const flow = item('file:.github/workflows/web.yml', 'file', { content: 'permissions: contents: read' });
const dep = item('dependency:@playwright/test', 'dependency');
const settled = item('file:old.sh', 'file', { needsConsent: false });

const plan = (over: Partial<HarnessPlan> = {}): HarnessPlan => ({
  projectId: 'p1',
  op: 'update',
  subject: 'update tanstack-start to 1.5.0 in apps/web',
  base: { branch: 'main', commit: 'e41b2a0' + '0'.repeat(33) },
  branch: 'harnessed/update-tanstack-start-e41b2a0',
  ok: true,
  steps: [],
  files: [
    { path: 'AGENTS.md', status: 'modified', mode: 'section', harness: 'public/tanstack-start', diff: '@@ -1,2 +1,3 @@\n # shop\n-old line\n+new line\n+another line\n', additions: 2, deletions: 1, binary: false, executable: false },
    { path: 'apps/web/.claude/hooks/typecheck.sh', status: 'added', mode: 'owned', harness: 'public/tanstack-start', diff: '@@ -0,0 +1,2 @@\n+#!/usr/bin/env bash\n+exit 2\n', additions: 2, deletions: 0, binary: false, executable: true },
    { path: 'harnessed.lock.json', status: 'modified', mode: null, harness: null, diff: '@@ -1 +1 @@\n-{}\n+{"a":1}\n', additions: 1, deletions: 1, binary: false, executable: false },
  ],
  items: [hook, flow, dep],
  decisions: [],
  conflicts: [],
  outcomes: [],
  scripts: [],
  warnings: ['AGENTS.md goes from 142 to 144 lines.'],
  planHash: `sha256:${'4c7d19'.padEnd(64, '0')}`,
  expiresAt: '2026-12-23T13:00:00Z',
  ...over,
});

const noop = () => undefined;

test('every item that runs has its own accept, none is on, and there is no accept-all', async () => {
  const html = await render(<ReviewRuns plan={plan()} accepted={new Set()} onToggle={noop} onBack={noop} onNext={noop} />);
  assert.equal([...html.matchAll(/role="switch"/g)].length, 3, 'one switch per item');
  assert.equal([...html.matchAll(/role="switch"[^>]*aria-checked="false"|aria-checked="false"[^>]*role="switch"/g)].length, 3, 'nothing is preselected');
  assert.doesNotMatch(html, /aria-checked="true"/);
  assert.match(html, /Accepted 0 of 3/);
  assert.doesNotMatch(html, /accept all/i);
  // The exact text of each, the harness's reason and the hash the accept is bound to
  assert.match(html, /exit 2/);
  assert.match(html, /Block the end of a turn while tsc fails\./);
  assert.match(html, /sha256 (?:<[^>]+>)*[0-9a-f]{6}…[0-9a-f]{4}/);
  // Grouped by where each acts
  assert.match(html, /On your machine and in chats/);
  assert.match(html, /In CI/);
  assert.match(html, /Dependencies and package\.json scripts/);
});

test('accepting is one item at a time, and the tally follows', async () => {
  const html = await render(<ReviewRuns plan={plan()} accepted={new Set([consentKey(hook)])} onToggle={noop} onBack={noop} onNext={noop} />);
  assert.equal([...html.matchAll(/aria-checked="true"/g)].length, 1);
  assert.match(html, /Accepted 1 of 3/);
  assert.match(html, /Accepted at this exact text\./);
});

test('what the lock already holds at this hash is listed without a question', async () => {
  const html = await render(<ReviewRuns plan={plan({ items: [hook, settled] })} accepted={new Set()} onToggle={noop} onBack={noop} onNext={noop} />);
  assert.equal([...html.matchAll(/role="switch"/g)].length, 1);
  assert.match(html, /Accepted before, unchanged/);
});

test('a plan of text only says nothing runs and offers the way on', async () => {
  const html = await render(<ReviewRuns plan={plan({ items: [] })} accepted={new Set()} onToggle={noop} onBack={noop} onNext={noop} />);
  assert.match(html, /Nothing here runs/);
  assert.doesNotMatch(html, /role="switch"/);
});

test('Create branch is the one primary action, and it is off while anything is unanswered', async () => {
  const p = plan();
  const blocked = await render(<ReviewConfirm plan={p} accepted={new Set()} blockers={blockers(p, new Set())} creating={false} onBack={noop} onCreate={noop} />);
  assert.match(blocked, /<button [^>]*class="btn btn-primary btn-tall"[^>]*disabled=""/);
  assert.match(blocked, /Accept the 3 items that run, in step 2\./);
  assert.match(blocked, /harnessed\/update-tanstack-start-e41b2a0/);
  assert.match(blocked, /chore\(harness\): update tanstack-start to 1\.5\.0 in apps\/web/);
  assert.match(blocked, /Still to accept \(3\)/);
  const all = new Set([hook, flow, dep].map(consentKey));
  const ready = await render(<ReviewConfirm plan={p} accepted={all} blockers={blockers(p, all)} creating={false} onBack={noop} onCreate={noop} />);
  assert.doesNotMatch(ready, /class="btn btn-primary btn-tall"[^>]*disabled/);
  assert.match(ready, /Nothing: you accepted every one, one by one\./);
  assert.equal([...ready.matchAll(/btn-primary/g)].length, 1);
});

test('a conflict waits for an answer and offers keep, take and edit; a file already there offers its three', async () => {
  const conflict = { harness: 'public/nestjs', claim: 'file:biome.json', mode: 'extends' as const, path: 'biome.json', kind: 'content' as const, detail: 'Both changed line 4.', options: ['ours' as const, 'theirs' as const, 'content' as const], merged: '<<<<<<<', values: null };
  const decision = { harness: 'public/nestjs', claim: 'file:tsconfig.json', mode: 'owned' as const, path: 'tsconfig.json', detail: 'The file exists with other content.', options: ['ours' as const, 'theirs' as const, 'adopt' as const], chosen: 'ours' as const, defaulted: true };
  const html = await render(<ReviewAnswers plan={plan({ ok: false, conflicts: [conflict], decisions: [decision] })} resolutions={[]} onResolve={noop} busy={false} />);
  assert.match(html, /Needs your answer/);
  assert.match(html, /1 conflict waits for you/);
  assert.match(html, /Both changed line 4\./);
  for (const word of ['Keep mine', 'Take the harness&#x27;s', 'Edit', 'Replace', 'Adopt']) assert.ok(html.includes(word), word);
  // The default of an existing file is shown chosen; a conflict has no default
  assert.equal([...html.matchAll(/aria-pressed="true"/g)].length, 1);
  assert.match(html, /The file stays yours and the harness leaves it out\./);
});

test('an answered conflict keeps its row and shows its answer pressed, so nothing moves under the finger', async () => {
  const conflict = { harness: 'public/nestjs', claim: 'file:biome.json', mode: 'extends' as const, path: 'biome.json', kind: 'content' as const, detail: 'Both changed line 4.', options: ['ours' as const, 'theirs' as const, 'content' as const], merged: null, values: null };
  const html = await render(<ReviewAnswers plan={plan({ ok: false, conflicts: [conflict] })} resolutions={[{ claim: 'file:biome.json', answer: 'theirs' }]} onResolve={noop} busy={false} />);
  assert.match(html, /<button [^>]*aria-pressed="true"[^>]*>Take the harness&#x27;s</);
  assert.equal([...html.matchAll(/aria-pressed="true"/g)].length, 1);
  assert.doesNotMatch(html, /Change</);
});

test('step 1 lists the files with how each belongs to its harness, and marks the ones that run', async () => {
  await i18n.changeLanguage('es');
  const html = await render(<ReviewFiles plan={plan()} current={null} onSelect={noop} phone={false} onNext={noop} stale={false} />, 'es');
  assert.match(html, /Archivos/);
  assert.match(html, /1 se ejecuta/);
  assert.match(html, />sección</);
  assert.match(html, />entero</);
  assert.match(html, /Se ejecuta: lo aceptas en el paso 2/);
  assert.match(html, /\(raíz\)/);
  // The first file's diff is open in Reading, with what its mode means beside it
  assert.match(html, /Solo un bloque marcado de este archivo/);
  assert.match(html, /AGENTS\.md goes from 142 to 144 lines\./);
});

test('on a phone step 1 is the list of files alone until one is opened', async () => {
  const list = await render(<ReviewFiles plan={plan()} current={null} onSelect={noop} phone onNext={noop} stale={false} />);
  assert.match(list, /h-phone-files/);
  assert.doesNotMatch(list, /changes-diff-box/);
  const file = await render(<ReviewFiles plan={plan()} current="AGENTS.md" onSelect={noop} phone onNext={noop} stale={false} />);
  assert.match(file, /changes-diff-box/);
  assert.doesNotMatch(file, /changes-map/);
});
