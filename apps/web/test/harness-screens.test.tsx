// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { HarnessApplication, HarnessDeclinedItem, HarnessExecutableItem, HarnessPlan, Project, ProjectHarnesses } from '@claudio/shared';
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
  declined: [],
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

test('a harness that fits but still waits says from when and reviews that version only when asked', async () => {
  const waiting = { version: '1.0.0', commit: 'a'.repeat(40), tree: 'b'.repeat(40), publishedAt: '2126-12-23T10:00:00Z', offeredAt: '2126-12-30T10:00:00Z', state: 'waiting', revocation: null, measured: false };
  const summary = { id: 'public/typescript-lib', namespace: 'public', name: 'typescript-lib', libraryUrl: 'https://github.com/yeyo11/harnessed-library', summary: 'A library', stacks: [], maintainers: [], latest: null, measured: false, versions: [waiting] };
  const html = await render(<ProjectHarness project={project} />, 'en', (client) => {
    client.setQueryData(harnessKeys.project('p1'), overview);
    client.setQueryData(harnessKeys.catalog, { harnesses: [summary], libraries: [] });
  });
  assert.match(html, /h-waiting h-tone-warn"><svg.*?<\/svg>Available from 12\/30\/2126</);
  assert.match(html, /harness=public%2Ftypescript-lib&amp;target=packages%2Fshared&amp;version=1\.0\.0"[^>]*>(?:<svg.*?<\/svg>)?Use this version now</);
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
  declined: [],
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
  assert.match(blocked, /Answer the 3 items that run, in step 2: accept or leave out each one\./);
  assert.match(blocked, /harnessed\/update-tanstack-start-e41b2a0/);
  assert.match(blocked, /chore\(harness\): update tanstack-start to 1\.5\.0 in apps\/web/);
  assert.match(blocked, /Still to answer \(3\)/);
  assert.match(blocked, /Left out \(0\)/);
  assert.match(blocked, /Nothing: you left nothing out\./);
  const all = new Set([hook, flow, dep].map(consentKey));
  const ready = await render(<ReviewConfirm plan={p} accepted={all} blockers={blockers(p, all)} creating={false} onBack={noop} onCreate={noop} />);
  assert.doesNotMatch(ready, /class="btn btn-primary btn-tall"[^>]*disabled/);
  assert.match(ready, /Nothing: you answered every one, one by one\./);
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

const declinedItem = (from: HarnessExecutableItem, reason: HarnessDeclinedItem['reason'], because: string | null = null): HarnessDeclinedItem => ({
  id: from.id,
  kind: from.kind,
  harness: from.harness,
  content: from.content,
  hash: from.hash,
  why: from.why,
  reason,
  because,
});

const stop = item('settings-hook:apps/web/.claude/settings.json#/hooks/Stop', 'settings-hook', { content: '[{"hooks":[{"command":"apps/web/.claude/hooks/typecheck.sh"}]}]' });
const answering = (declined: ReadonlySet<string> = new Set()) => ({ declined, onAnswer: noop });

test('in a project\'s review each item is answered accept or leave out, with neither given beforehand', async () => {
  const html = await render(<ReviewRuns plan={plan()} accepted={new Set()} onToggle={noop} answering={answering()} onBack={noop} onNext={noop} />);
  assert.doesNotMatch(html, /role="switch"/);
  assert.equal([...html.matchAll(/aria-pressed="false"/g)].length, 6, 'two answers per item, none pressed');
  assert.equal([...html.matchAll(/>Leave out</g)].length, 3);
  assert.match(html, /Answered 0 of 3/);
  assert.match(html, /The branch waits for your answer\./);
  assert.match(html, /What you leave out is not written/);
});

test('a declined item stays in its place, answered, with what leaves with it; the plan made without it holds the rest', async () => {
  // The hook was declined: the plan was made again without it and without the script only it runs
  const p = plan({ items: [flow, dep], declined: [declinedItem(hook, 'only-for', stop.id), declinedItem(stop, 'declined')] });
  const html = await render(<ReviewRuns plan={p} accepted={new Set([consentKey(flow)])} onToggle={noop} answering={answering(new Set([stop.id]))} onBack={noop} onNext={noop} />);
  assert.match(html, /Answered 2 of 3/);
  assert.match(html, /<div class="x-item is-declined" data-item="settings-hook:apps\/web\/\.claude\/settings\.json#\/hooks\/Stop" data-answer="decline"/);
  assert.match(html, /aria-pressed="true"[^>]*>Leave out</);
  assert.match(html, /Left out: not written, and the rest goes ahead\./);
  assert.match(html, /Leaves with it:.*apps\/web\/\.claude\/hooks\/typecheck\.sh/s);
  assert.equal([...html.matchAll(/class="x-item[^"]*" data-item=/g)].length, 3, 'the script that left with the hook is not asked on its own');
});

test('an item left out earlier at the same text stays out without a question', async () => {
  const p = plan({ items: [flow], declined: [declinedItem(dep, 'declined-earlier')] });
  const html = await render(<ReviewRuns plan={p} accepted={new Set()} onToggle={noop} answering={answering()} onBack={noop} onNext={noop} />);
  assert.match(html, /Left out before, unchanged/);
  assert.match(html, /Stays out, as you chose\./);
  assert.equal([...html.matchAll(/aria-pressed=/g)].length, 2, 'only the item still in the plan asks');
});

test('step 3 says what each declined item leaves out, and the branch can be made with the rest', async () => {
  const p = plan({ items: [flow, dep], declined: [declinedItem(hook, 'only-for', stop.id), declinedItem(stop, 'declined')] });
  const all = new Set([flow, dep].map(consentKey));
  const html = await render(<ReviewConfirm plan={p} accepted={all} blockers={blockers(p, all)} creating={false} onBack={noop} onCreate={noop} />);
  assert.doesNotMatch(html, /class="btn btn-primary btn-tall"[^>]*disabled/, 'a decline is an answer: nothing waits');
  assert.match(html, /Left out \(2\)/);
  assert.match(html, /2 items left out/);
  assert.match(html, /apps\/web\/\.claude\/settings\.json#\/hooks\/Stop<\/span><span class="muted"> · takes with it:<\/span><ul class="h-list"><li class="mono">apps\/web\/\.claude\/hooks\/typecheck\.sh<\/li>/);
  // While the plan is made again with a new answer, the one on screen is not the one that would be written
  const busy = await render(<ReviewConfirm plan={p} accepted={all} blockers={blockers(p, all)} creating={false} replanning onBack={noop} onCreate={noop} />);
  assert.match(busy, /<button [^>]*class="btn btn-primary btn-tall"[^>]*disabled=""/);
  assert.match(busy, /Planning again with your answers/);
});

test('the tab shows what the person left out as declined, never as local changes', async () => {
  const declinedApp = app({
    harness: 'public/guard',
    target: '.',
    part: 'root',
    // Opened, as a row with an update is, so its detail is drawn
    state: 'update-available',
    updateAvailable: true,
    latest: '1.5.0',
    declined: [
      { id: 'file:.claude/hooks/harnessed/guard/check.sh', onlyFor: 'settings-hook:.claude/settings.json#/hooks/Stop' },
      { id: 'settings-hook:.claude/settings.json#/hooks/Stop', onlyFor: null },
    ],
  });
  const html = await tab('en', { ...overview, applications: [declinedApp], targets: [{ target: '.', name: 'shop', parts: ['root'], workspaces: [], facts: [], recommendations: [] }] });
  assert.match(html, /2 items left out/);
  assert.doesNotMatch(html, /Local changes/);
  assert.match(html, /What you left out/);
  assert.match(html, /Never written, so it is not a local change/);
  assert.match(html, /\.claude\/settings\.json#\/hooks\/Stop<\/span><span class="h-faint">you left it out<\/span>/);
  assert.match(html, /\.claude\/hooks\/harnessed\/guard\/check\.sh<\/span><span class="h-faint">goes with it<\/span>/);
  await i18n.changeLanguage('es');
  const es = await tab('es', { ...overview, applications: [declinedApp], targets: [{ target: '.', name: 'shop', parts: ['root'], workspaces: [], facts: [], recommendations: [] }] });
  assert.match(es, /2 cosas dejadas fuera/);
  assert.match(es, /Lo que dejaste fuera/);
});
