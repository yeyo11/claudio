// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { HarnessCatalog, HarnessDetail, HarnessExecutableItem, HarnessPlan, HarnessSummary, HarnessVersion, ProjectTemplate, RepositoryHarnesses } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@claudio/ui/components/controls';
import i18n from '../src/i18n';
import { en, es } from '../src/i18n/resources';
import { harnessLibraryKeys } from '../src/lib/api/harness-library';
import { HarnessBody, HarnessMode, HarnessSuggestion } from '../src/pages/projects/HarnessStep';
import { ReviewRuns } from '../src/pages/home/harness/ReviewRuns';
import { StarterReview } from '../src/pages/projects/StarterReview';
import type { Starter } from '../src/pages/projects/use-starter';
import type { Draft, Wizard } from '../src/pages/projects/wizard';

// The New project wizard's harness step, the summary's line about harnesses and the review of the
// starter's plan (DesktopHarnessNewProject, docs/plans/harnesses.md §4.5): what a person sees at each
// moment, in both languages. The wiring (which request goes when) is the model's, in harness-starter.test.ts.

const PUBLIC_URL = 'https://github.com/yeyo11/harnessed-library';

const version: HarnessVersion = { version: '1.5.0', commit: '9c1e4b7'.padEnd(40, 'a'), tree: 'b'.repeat(40), publishedAt: '2026-12-09T10:00:00Z', offeredAt: '2026-12-16T10:00:00Z', state: 'offered', revocation: null, measured: true };

const summary = (over: Partial<HarnessSummary> = {}): HarnessSummary => ({
  id: 'public/tanstack-start',
  namespace: 'public',
  name: 'tanstack-start',
  libraryUrl: PUBLIC_URL,
  summary: 'A web app with file routes and a hook that blocks a red tsc',
  stacks: ['TanStack Start'],
  maintainers: ['yeyo11'],
  latest: '1.5.0',
  measured: true,
  versions: [version],
  ...over,
});

const detail = (over: Partial<HarnessDetail> = {}): HarnessDetail => ({
  ...summary(),
  version: '1.5.0',
  description: 'A web app with file routes',
  scope: 'both',
  params: [{ name: 'testRunner', type: 'enum', description: 'The test runner', default: 'vitest', values: ['vitest', 'jest'] }],
  permissions: { hooks: [], scripts: [], create: null, dependencies: {}, ci: [], packageScripts: [], settings: [], allow: [], network: [] },
  checks: [
    { part: 'package', name: 'lint', command: 'pnpm lint' },
    { part: 'package', name: 'typecheck', command: 'pnpm typecheck' },
  ],
  starter: { command: ['pnpm', 'create', '@tanstack/start@1.120.3', '{{h:project.name}}'], network: true },
  readme: null,
  evalReport: null,
  command: 'npx @yeyo11/harnessed apply public/tanstack-start@1.5.0',
  ...over,
});

const CATALOG: HarnessCatalog = {
  harnesses: [summary(), summary({ id: 'public/typescript-lib', name: 'typescript-lib', summary: 'A library with exports and a build', latest: '1.1.0' }), summary({ id: 'acme/nestjs', namespace: 'acme', name: 'nestjs', latest: null })],
  libraries: [{ url: PUBLIC_URL, namespace: 'public', commit: 'c'.repeat(40), error: null }],
};

const create: HarnessExecutableItem = {
  id: 'create:tienda',
  kind: 'create',
  harness: 'public/tanstack-start',
  content: 'pnpm create @tanstack/start@1.120.3 tienda --package-manager pnpm',
  hash: `sha256:e7b2c0${'0'.repeat(54)}4f19`,
  why: 'Makes the first code of the project',
  needsConsent: true,
};

const draft = (over: Partial<Draft> = {}): Draft => ({
  source: 'local',
  name: 'tienda',
  path: '',
  gitUrl: '',
  prefix: null,
  template: 'software',
  modules: [],
  propose: false,
  harnessOn: true,
  harness: { id: 'public/tanstack-start', version: null, params: {} },
  ...over,
});

const starter = (over: Partial<Starter> = {}): Starter => ({
  applies: true,
  active: true,
  path: '/work/tienda',
  item: create,
  stale: null,
  loading: false,
  error: null,
  accepted: false,
  accepts: new Set(),
  toggle: () => undefined,
  blocking: true,
  ...over,
});

const seed = (client: QueryClient) => {
  client.setQueryData(harnessLibraryKeys.catalog, CATALOG);
  client.setQueryData(harnessLibraryKeys.detail('public', 'tanstack-start', undefined), detail());
  client.setQueryData(harnessLibraryKeys.detail('public', 'typescript-lib', undefined), detail({ ...summary({ id: 'public/typescript-lib', name: 'typescript-lib', latest: '1.1.0' }), starter: null, params: [] }));
};

async function render(node: ReactNode, language = 'en', seeded: (client: QueryClient) => void = seed): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seeded(client);
  await i18n.changeLanguage(language);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>{node}</TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const noop = () => undefined;

test.beforeEach(async () => {
  await i18n.changeLanguage('en');
});

test('the step is one switch, with the harness off until the person turns it on', async () => {
  const off = await render(<HarnessMode draft={draft({ harnessOn: false })} set={noop} />);
  assert.match(off, /role="radiogroup"/);
  assert.match(words(off), /Without a harness With a harness/);
  assert.match(off, /aria-checked="true"[^>]*>(?:<[^>]+>)*Without a harness/);
  assert.match(await render(<HarnessMode draft={draft()} set={noop} />), /aria-checked="true"[^>]*>(?:<[^>]+>)*With a harness/);
});

test('a chosen harness shows its version and trust, its answers and the starter command with a switch that is off', async () => {
  const html = await render(<HarnessBody draft={draft()} set={noop} starter={starter()} />);
  const text = words(html);
  assert.match(text, /tanstack-start 1\.5\.0 Reviewed/);
  assert.match(text, /A web app with file routes and a hook that blocks a red tsc/);
  // The harness's own question, with its default chosen
  assert.match(text, /testRunner/);
  assert.match(text, /The test runner/);
  // The exact command the server worked out for this path, and the hash the accept is bound to
  assert.match(text, /pnpm create @tanstack\/start@1\.120\.3 tienda --package-manager pnpm/);
  assert.match(text, /sha256 e7b2c0…4f19/);
  assert.equal([...html.matchAll(/role="switch"/g)].length, 1, 'only the command asks to be accepted');
  assert.doesNotMatch(html, /role="switch"[^>]*aria-checked="true"|aria-checked="true"[^>]*role="switch"/);
  assert.match(text, /Create project waits for you to accept the command above\./);
  // The checks it sets up are named, and nothing says they are in use
  assert.match(text, /Checks it sets up/);
  assert.match(text, /pnpm lint/);
  assert.match(text, /Nothing uses them until you say so\./);
});

test('once the command is accepted the step stops asking', async () => {
  const html = await render(<HarnessBody draft={draft()} set={noop} starter={starter({ accepted: true, accepts: new Set([`${create.id}@${create.hash}`]), blocking: false })} />);
  assert.match(html, /aria-checked="true"/);
  assert.doesNotMatch(words(html), /Create project waits/);
});

test('without a name there is no command to show, and a folder that exists says why the starter cannot write', async () => {
  assert.match(words(await render(<HarnessBody draft={draft({ name: '' })} set={noop} starter={starter({ path: null, item: null })} />)), /Name the project to see the command the starter would run\./);
  const { ApiRequestError } = await import('../src/api');
  const taken = new ApiRequestError('exists', 409, undefined, 'refused');
  assert.match(words(await render(<HarnessBody draft={draft()} set={noop} starter={starter({ item: null, error: taken })} />)), /already has a folder with this name/);
});

test('with no harness chosen the step offers the ones that can start a project, and only those', async () => {
  const html = await render(<HarnessBody draft={draft({ harness: null })} set={noop} starter={starter({ active: false, item: null })} />);
  const text = words(html);
  assert.match(text, /tanstack-start 1\.5\.0/);
  // typescript-lib has no starter and nestjs has no version offered yet: neither is a way to start
  assert.doesNotMatch(text, /typescript-lib/);
  assert.doesNotMatch(text, /nestjs/);
  assert.match(html, /role="radiogroup"[^>]*aria-label="Harness to start from"/);
});

test('a harness with no starter is told apart from a failure: it applies to a repository that already exists', async () => {
  const html = await render(<HarnessBody draft={draft({ harness: { id: 'public/typescript-lib', version: null, params: {} } })} set={noop} starter={starter({ item: null })} />);
  assert.match(words(html), /typescript-lib has no starter: it is applied to a repository that already exists\./);
});

test('the step reads in Spanish with the glossary word', async () => {
  const text = words(await render(<HarnessBody draft={draft()} set={noop} starter={starter()} />, 'es'));
  assert.match(text, /tanstack-start 1\.5\.0 Revisado/);
  assert.match(text, /Crear proyecto espera a que aceptes el comando de arriba\./);
  assert.match(text, /Checks que configura/);
  assert.match(words(await render(<HarnessMode draft={draft()} set={noop} />, 'es')), /Sin arnés Con arnés/);
});

const template = (over: Partial<ProjectTemplate> = {}): ProjectTemplate => ({ id: 'software', name: 'Professional software', description: '', modules: [], board: { types: [], columnLimits: {} }, team: [], optionalTeam: [], suggestsHarnesses: true, ...over });
const wizard = (over: Partial<Wizard> = {}): Wizard => ({ template: template(), inspection: { repo: { remote: null } }, ...over }) as unknown as Wizard;

const detection = (over: Partial<RepositoryHarnesses> = {}): RepositoryHarnesses => ({
  path: '/work/shop',
  git: true,
  lock: false,
  packageManager: 'pnpm',
  applications: [],
  targets: [
    { target: '.', name: 'shop', parts: ['root'], workspaces: ['pnpm'], facts: [], recommendations: [{ harness: 'public/monorepo-pnpm', parts: ['root'], evidence: [], existing: [] }] },
    { target: 'apps/web', name: '@shop/web', parts: ['package'], workspaces: ['pnpm'], facts: [], recommendations: [{ harness: 'public/react-vite', parts: ['package'], evidence: [], existing: [] }] },
  ],
  errors: [],
  ...over,
});
const seedDetection = (found: RepositoryHarnesses) => (client: QueryClient) => {
  seed(client);
  client.setQueryData(['harness-starter', 'detect', '/work/shop'], found);
};
const imported = (over: Partial<Draft> = {}) => draft({ path: '/work/shop', harnessOn: false, harness: null, ...over });

test('an imported repository under a template that suggests harnesses is told which fit, and where to apply them', async () => {
  const text = words(await render(<dl><HarnessSuggestion draft={imported()} wizard={wizard()} /></dl>, 'en', seedDetection(detection())));
  assert.match(text, /Harnesses monorepo-pnpm , react-vite/);
  assert.match(text, /Apply them from the project's Harnesses tab once it exists\./);
});

test('a harness already applied is not suggested again, and when nothing fits the line says so', async () => {
  const applied = detection({ applications: [{ harness: 'public/react-vite' } as RepositoryHarnesses['applications'][number]] });
  const some = words(await render(<dl><HarnessSuggestion draft={imported()} wizard={wizard()} /></dl>, 'en', seedDetection(applied)));
  assert.match(some, /monorepo-pnpm/);
  assert.doesNotMatch(some, /react-vite/);
  const none = words(await render(<dl><HarnessSuggestion draft={imported()} wizard={wizard()} /></dl>, 'en', seedDetection(detection({ targets: [] }))));
  assert.match(none, /None fits yet/);
});

test('the suggestion is only for a template that suggests, and only for a directory that is a repository', async () => {
  const found = seedDetection(detection());
  assert.equal(await render(<dl><HarnessSuggestion draft={imported()} wizard={wizard({ template: template({ suggestsHarnesses: false }) })} /></dl>, 'en', found), '<dl></dl>');
  assert.equal(await render(<dl><HarnessSuggestion draft={imported()} wizard={wizard({ inspection: null })} /></dl>, 'en', found), '<dl></dl>');
  assert.equal(await render(<dl><HarnessSuggestion draft={imported()} wizard={wizard({ inspection: { repo: null } } as unknown as Partial<Wizard>)} /></dl>, 'en', found), '<dl></dl>');
});

test('a project that starts from a harness names it in the summary instead of suggesting', async () => {
  const text = words(await render(<dl><HarnessSuggestion draft={draft()} wizard={wizard()} /></dl>));
  assert.match(text, /Harness tanstack-start 1\.5\.0/);
});

const file = (path: string, over: Partial<HarnessPlan['files'][number]> = {}): HarnessPlan['files'][number] => ({ path, status: 'added', mode: 'owned', harness: 'public/tanstack-start', diff: '@@ -0,0 +1,2 @@\n+#!/usr/bin/env bash\n+exit 2\n', additions: 2, deletions: 0, binary: false, executable: false, ...over });
const hook: HarnessExecutableItem = { id: 'file:.claude/hooks/typecheck.sh', kind: 'file', harness: 'public/tanstack-start', content: '#!/usr/bin/env bash\nexit 2', hash: `sha256:${'ab'.repeat(32)}`, why: 'Block the end of a turn while tsc fails', needsConsent: true };
const plan: HarnessPlan = {
  projectId: '',
  op: 'apply',
  subject: 'apply tanstack-start 1.5.0',
  base: { branch: null, commit: '' },
  branch: 'harnessed/apply-tanstack-start',
  ok: true,
  steps: [],
  files: [file('AGENTS.md', { mode: 'section' }), file('.claude/hooks/typecheck.sh', { executable: true })],
  items: [hook],
  declined: [],
  decisions: [],
  conflicts: [],
  outcomes: [],
  scripts: [],
  warnings: [],
  planHash: `sha256:${'4c'.repeat(32)}`,
  expiresAt: '2026-12-23T13:00:00Z',
};

const review = (over: Partial<Parameters<typeof StarterReview>[0]> = {}) => (
  <StarterReview harness="public/tanstack-start" version="1.5.0" path="/work/tienda" plan={plan} accepted={new Set()} onToggle={noop} onBack={noop} onCreate={noop} creating={false} error={null} phone={false} {...over} />
);

test('the review of a starter opens on what it writes, in two steps, with no branch to name', async () => {
  const html = await render(review());
  const text = words(html);
  assert.match(text, /Create from tanstack-start/);
  assert.match(text, /\/work\/tienda/);
  assert.match(text, /What it writes 2 files/);
  assert.match(text, /What runs and what it touches/);
  assert.doesNotMatch(text, /branch/i, 'a starter commits into the new directory: there is no branch to create');
  // The step is in the heading row, and the diff of the first file is drawn
  assert.match(html, /aria-current="step"/);
  assert.match(text, /exit 2/);
});

test('what runs in a starter says the project is created, never that a branch waits, and the command is named by its harness', async () => {
  const text = words(await render(<ReviewRuns plan={{ ...plan, items: [hook, create] }} accepted={new Set()} onToggle={noop} onBack={noop} onNext={noop} starter confirm={<button type="button">Create project</button>} />));
  assert.match(text, /before the project is created\./);
  assert.match(text, /Create project waits until you accept it\./);
  assert.match(text, /Without it the project cannot be created from the harness\./);
  assert.match(text, /Run the tanstack-start starter/);
  assert.doesNotMatch(text, /branch/i);
  // The apply review keeps its own words
  assert.match(words(await render(<ReviewRuns plan={plan} accepted={new Set()} onToggle={noop} onBack={noop} onNext={noop} />)), /The branch waits until you accept it\./);
});

test('the review reads in Spanish', async () => {
  const text = words(await render(review(), 'es'));
  assert.match(text, /Crear desde tanstack-start/);
  assert.match(text, /Qué escribe 2 archivos/);
});

test('every string the starter screens use exists in English and Spanish', () => {
  const flat = (value: unknown, prefix = ''): string[] =>
    typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([key, inner]) => flat(inner, `${prefix}${key}.`)) : [prefix.slice(0, -1)];
  assert.deepEqual(flat(es.projects).sort(), flat(en.projects).sort());
  assert.deepEqual(flat(es.harness).sort(), flat(en.harness).sort());
});
