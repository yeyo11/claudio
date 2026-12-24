// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConfigResource, HarnessCatalog, HarnessDetail, HarnessLibrariesDocument, HarnessSummary, HarnessVersion, Project } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { keys } from '../src/api';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { ToastProvider } from '@claudio/ui/components/Toast';
import i18n from '../src/i18n';
import { en, es } from '../src/i18n/resources';
import { DirtyProvider } from '../src/lib/dirty';
import { ProjectScopeProvider } from '../src/lib/project-scope';
import { harnessLibraryKeys } from '../src/lib/api/harness-library';
import { HarnessDetailPage } from '../src/pages/harnesses/HarnessDetail';
import { HarnessesSetting } from '../src/pages/harnesses/LibrariesSetting';
import { HarnessLibraryPage } from '../src/pages/harnesses/Library';
import { InProjectList } from '../src/pages/home/resources/parts';

// The harness library, one harness's page and the libraries setting (DesktopHarnesses,
// DesktopHarnessDetail, docs/plans/harnesses.md §10.3): drawn from what the API answers, in both
// languages, with what a harness runs said before anything else.

const PUBLIC_URL = 'https://github.com/yeyo11/harnessed-library';
const PRIVATE_URL = 'https://git.example.com/acme/harnesses.git';

const version = (over: Partial<HarnessVersion> = {}): HarnessVersion => ({
  version: '1.5.0',
  commit: '9c1e4b7aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  tree: 'b'.repeat(40),
  publishedAt: '2026-12-09T10:00:00Z',
  offeredAt: '2026-12-16T10:00:00Z',
  state: 'offered',
  revocation: null,
  measured: true,
  ...over,
});

const summary = (over: Partial<HarnessSummary> = {}): HarnessSummary => ({
  id: 'public/tanstack-start',
  namespace: 'public',
  name: 'tanstack-start',
  libraryUrl: PUBLIC_URL,
  summary: 'A web app with file routes, server functions and a hook that blocks a red tsc',
  stacks: ['TanStack Start', 'React'],
  maintainers: ['yeyo11'],
  latest: '1.5.0',
  measured: true,
  versions: [version()],
  ...over,
});

const CATALOG: HarnessCatalog = {
  harnesses: [
    summary(),
    summary({ id: 'public/rust-cli', name: 'rust-cli', summary: 'A Rust CLI with pedantic clippy', stacks: ['Rust'], measured: false, latest: '0.9.0', versions: [version({ version: '0.9.0', measured: false })] }),
    summary({ id: 'acme/nestjs', namespace: 'acme', name: 'nestjs', libraryUrl: PRIVATE_URL, summary: 'Our API template', stacks: ['NestJS'], measured: false, latest: null, versions: [version({ state: 'waiting', measured: false })] }),
  ],
  libraries: [
    { url: PUBLIC_URL, namespace: 'public', commit: 'c'.repeat(40), error: null },
    { url: PRIVATE_URL, namespace: 'acme', commit: null, error: null },
  ],
};

const LIBRARIES: HarnessLibrariesDocument = {
  libraries: [
    { url: PUBLIC_URL, namespace: 'public', name: 'harnessed-library', waitDays: 7, public: true },
    { url: PRIVATE_URL, namespace: 'acme', name: 'Acme harnesses', waitDays: 0, public: false },
  ],
};

const DETAIL: HarnessDetail = {
  ...summary(),
  version: '1.5.0',
  description: 'A web app with file routes, server functions, Vitest and Playwright',
  scope: 'both',
  params: [{ name: 'testRunner', type: 'enum', description: 'The test runner', default: 'vitest', values: ['vitest', 'jest'] }],
  permissions: {
    hooks: [{ event: 'before-stop', script: '.claude/hooks/typecheck.sh', why: 'Blocks the end of a turn while tsc fails' }],
    scripts: [{ id: 'format', command: ['pnpm', 'exec', 'biome', 'format', '--write', '.'], when: 'apply', why: null }],
    create: null,
    dependencies: { npm: ['@biomejs/biome@2.3.8', 'vitest@3.2.1'] },
    ci: [{ file: '.github/workflows/web.yml', permissions: { contents: 'read' }, secrets: [], actions: ['actions/checkout@abc'] }],
    packageScripts: [],
    settings: [],
    allow: [],
    network: ['registry.npmjs.org'],
  },
  checks: [{ part: 'package', name: 'typecheck', command: 'pnpm typecheck' }],
  starter: null,
  readme: '# tanstack-start\n\nA starter.',
  evalReport: {
    tasks: 24,
    samples: 5,
    model: 'Sonnet 5',
    measuredAt: '2026-12-14T10:00:00Z',
    version: '1.5.0',
    metrics: [
      { id: 'resolved', with: 18, without: 13, of: 24, noise: 3 },
      { id: 'steps', with: 31, without: 33, noise: 4 },
    ],
  },
  command: 'npx @yeyo11/harnessed apply public/tanstack-start@1.5.0',
  versions: [version({ version: '1.6.0', state: 'waiting', publishedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), offeredAt: new Date(Date.now() + 4.5 * 86_400_000).toISOString() }), version(), version({ version: '1.4.0', state: 'revoked', revocation: { reason: 'it leaked a token', advisory: null } })],
};

const PROJECTS = [{ id: 'p1', name: 'claudio', path: '/work/claudio', exists: true, repo: { root: '/work/claudio' } }] as unknown as Project[];

function client(seed: (client: QueryClient) => void): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed(queryClient);
  return queryClient;
}

async function render(node: ReactNode, at: string, language: 'en' | 'es', seed: (client: QueryClient) => void, route = '/harnesses'): Promise<string> {
  await i18n.changeLanguage(language);
  return renderToStaticMarkup(
    <QueryClientProvider client={client(seed)}>
      <TooltipProvider>
        <ToastProvider>
          <ConfirmProvider>
            <RouterProvider
              router={createMemoryRouter(
                [
                  {
                    path: route,
                    element: (
                      <DirtyProvider>
                        <ProjectScopeProvider>{node}</ProjectScopeProvider>
                      </DirtyProvider>
                    ),
                  },
                ],
                { initialEntries: [at] },
              )}
            />
          </ConfirmProvider>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const seedLibrary = (c: QueryClient) => {
  c.setQueryData(harnessLibraryKeys.catalog, CATALOG);
  c.setQueryData(harnessLibraryKeys.libraries, LIBRARIES);
};
const seedDetail = (c: QueryClient) => {
  c.setQueryData(harnessLibraryKeys.detail('public', 'tanstack-start', undefined), DETAIL);
  c.setQueryData(harnessLibraryKeys.libraries, LIBRARIES);
  c.setQueryData(keys.projects, PROJECTS);
};

const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

test('the library lists every harness as a card with its version, its trust and what it measured', async () => {
  const html = await render(<HarnessLibraryPage />, '/harnesses', 'en', seedLibrary);
  const text = words(html);
  assert.match(text, /Harnesses Instructions, agents, checks and CI for each stack\./);
  assert.match(text, /3 harnesses/);
  assert.match(text, /from yeyo11\/harnessed-library and git\.example\.com\/acme\/harnesses/);
  assert.match(text, /tanstack-start 1\.5\.0/);
  assert.match(text, /Reviewed measured/);
  // A card links to the harness's own page, by library namespace and name
  assert.match(html, /href="\/harnesses\/public\/tanstack-start"/);
  assert.match(html, /href="\/harnesses\/acme\/nestjs"/);
  // A private library's harness is not "Reviewed", and one whose every version waits says so
  assert.match(text, /nestjs Our API template Private waiting/);
  // The way to the libraries is a link, not a second page of settings
  assert.match(html, /href="\/settings\/extensions\/harnesses"/);
});

test('with more than one library the page also filters by library', async () => {
  const two = await render(<HarnessLibraryPage />, '/harnesses', 'en', seedLibrary);
  assert.match(words(two), /Stack All/);
  assert.match(words(two), /Library All/);
  const one = await render(<HarnessLibraryPage />, '/harnesses', 'en', (c) => {
    c.setQueryData(harnessLibraryKeys.catalog, { ...CATALOG, harnesses: CATALOG.harnesses.slice(0, 2) });
    c.setQueryData(harnessLibraryKeys.libraries, { libraries: LIBRARIES.libraries.slice(0, 1) });
  });
  assert.doesNotMatch(words(one), /Library All/);
});

test('the filters live in the address: a stack narrows the cards and says what is chosen', async () => {
  const html = await render(<HarnessLibraryPage />, '/harnesses?stack=Rust', 'en', seedLibrary);
  const text = words(html);
  assert.match(text, /1 harness\b/);
  assert.match(text, /rust-cli/);
  assert.doesNotMatch(text, /tanstack-start 1\.5\.0/);
  assert.match(text, /Stack Rust/);
});

test('a search with no match offers to take the filters off', async () => {
  const html = await render(<HarnessLibraryPage />, '/harnesses?q=zzz', 'en', seedLibrary);
  assert.match(words(html), /No harness matches/);
  assert.match(words(html), /Reset filters/);
});

test('a library that could not be read is named with the reason, and the others still show', async () => {
  const html = await render(<HarnessLibraryPage />, '/harnesses', 'en', (c) => {
    c.setQueryData(harnessLibraryKeys.catalog, { ...CATALOG, libraries: [CATALOG.libraries[0], { url: PRIVATE_URL, namespace: 'acme', commit: null, error: 'authentication failed' }] });
    c.setQueryData(harnessLibraryKeys.libraries, LIBRARIES);
  });
  assert.match(words(html), /git\.example\.com\/acme\/harnesses could not be read: authentication failed/);
  assert.match(words(html), /tanstack-start/);
});

test('with no harness at all the page leads to adding a library', async () => {
  const html = await render(<HarnessLibraryPage />, '/harnesses', 'en', (c) => {
    c.setQueryData(harnessLibraryKeys.catalog, { harnesses: [], libraries: [] });
    c.setQueryData(harnessLibraryKeys.libraries, { libraries: [] });
  });
  assert.match(words(html), /No harnesses yet/);
  // Nothing to search or filter: the toolbar is not drawn
  assert.doesNotMatch(html, /Search harnesses/);
  assert.match(html, /href="\/settings\/extensions\/harnesses"/);
});

test('the library reads in Spanish with the glossary word', async () => {
  const text = words(await render(<HarnessLibraryPage />, '/harnesses', 'es', seedLibrary));
  assert.match(text, /Arneses Instrucciones, agentes, checks y CI para cada stack\./);
  assert.match(text, /3 arneses/);
  assert.match(text, /Revisado medido/);
  assert.match(text, /Biblioteca Todos/);
  assert.match(text, /Bibliotecas en Ajustes/);
});

test('a harness says what it runs and touches first, each row with its exact literals', async () => {
  const html = await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'en', seedDetail, '/harnesses/:namespace/:name');
  const text = words(html);
  assert.match(text, /What it runs and what it touches/);
  assert.match(text, /1 hook before the agent stops → \.claude\/hooks\/typecheck\.sh \. Blocks the end of a turn while tsc fails/);
  assert.match(text, /1 script pnpm exec biome format --write \. , when applying/);
  assert.match(text, /1 CI workflow \.github\/workflows\/web\.yml , permissions contents: read , no secrets, 1 action/);
  assert.match(text, /2 dependencies @biomejs\/biome@2\.3\.8 , vitest@3\.2\.1/);
  assert.match(text, /Network only registry\.npmjs\.org/);
  assert.match(text, /Nothing is accepted by default\./);
  // What it runs comes before what it brings
  assert.ok(text.indexOf('What it runs and what it touches') < text.indexOf('What it brings'));
});

test('a harness shows its two arms and says "no measurable difference" under the noise', async () => {
  const text = words(await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'en', seedDetail, '/harnesses/:namespace/:name'));
  assert.match(text, /Measured quality 24 tasks · 5 samples per task and arm · Sonnet 5/);
  assert.match(text, /With the harness 18 of 24/);
  assert.match(text, /Without 13 of 24/);
  assert.match(text, /Solves 5 more\. More than the noise of 3\./);
  assert.match(text, /No measurable difference\. 31 against 33 is within the noise\./);
});

test('a harness without a report has no measured section, and one that cannot be drawn says so', async () => {
  const none = words(await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'en', (c) => {
    seedDetail(c);
    c.setQueryData(harnessLibraryKeys.detail('public', 'tanstack-start', undefined), { ...DETAIL, evalReport: null });
  }, '/harnesses/:namespace/:name'));
  assert.doesNotMatch(none, /Measured quality/);
  const odd = words(await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'en', (c) => {
    seedDetail(c);
    c.setQueryData(harnessLibraryKeys.detail('public', 'tanstack-start', undefined), { ...DETAIL, evalReport: { tables: [] } });
  }, '/harnesses/:namespace/:name'));
  assert.match(odd, /A report is attached, but this version of Claudio cannot draw it yet\./);
});

test('the versions say when each is offered, which one waits and which was revoked, and link to their own page', async () => {
  const html = await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'en', seedDetail, '/harnesses/:namespace/:name');
  const text = words(html);
  assert.match(text, /1\.5\.0 \d+\/\d+\/2026 · offered since \d+\/\d+\/2026/);
  assert.match(text, /1\.6\.0 .* offered in 5 days/);
  assert.match(text, /1\.4\.0 Revoked: it leaked a token/);
  assert.match(text, /A new version waits 7 days before it is offered/);
  assert.match(html, /href="\/harnesses\/public\/tanstack-start\?version=1\.6\.0"/);
  assert.match(text, /Version 1\.5\.0 · commit 9c1e4b7/);
  assert.match(text, /Reviewed/);
});

test('a revoked version is announced as an error beside the permissions, with its reason', async () => {
  const html = await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start?version=1.4.0', 'en', (c) => {
    seedDetail(c);
    c.setQueryData(harnessLibraryKeys.detail('public', 'tanstack-start', '1.4.0'), { ...DETAIL, version: '1.4.0' });
  }, '/harnesses/:namespace/:name');
  assert.match(html, /role="alert"/);
  assert.match(words(html), /Revoked\. it leaked a token/);
});

const waitingOnly = (c: QueryClient) => {
  seedDetail(c);
  const offeredAt = '2126-12-30T10:00:00Z';
  c.setQueryData(harnessLibraryKeys.detail('public', 'tanstack-start', undefined), { ...DETAIL, version: '1.0.0', latest: null, versions: [version({ version: '1.0.0', state: 'waiting', offeredAt })] });
};

test('a harness whose only version waits is drawn whole, says from when, and applying it is using that version on purpose', async () => {
  const html = await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'en', waitingOnly, '/harnesses/:namespace/:name');
  const text = words(html);
  assert.match(html, /alert alert-warn" role="status"><svg/);
  assert.match(text, /Waiting\. Version 1\.0\.0 is available from 12\/30\/2126\./);
  assert.match(text, /What it runs and what it touches/);
  assert.match(text, /Use this version now/);
  assert.doesNotMatch(text, /Apply to a project/);
  // Taking it early is never the screen's primary action
  assert.doesNotMatch(html, /btn-primary/);
  const es = words(await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'es', waitingOnly, '/harnesses/:namespace/:name'));
  assert.match(es, /En espera\. La versión 1\.0\.0 está disponible a partir del \S+2126\./);
  assert.match(es, /Usar ya esta versión/);
});

test('the command that applies a harness without Claudio is on the page, copyable', async () => {
  const text = words(await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'en', seedDetail, '/harnesses/:namespace/:name'));
  assert.match(text, /\$ npx @yeyo11\/harnessed apply public\/tanstack-start@1\.5\.0/);
  assert.match(text, /Copy/);
  assert.match(text, /Apply to a project/);
});

test('the harness page reads in Spanish', async () => {
  const text = words(await render(<HarnessDetailPage />, '/harnesses/public/tanstack-start', 'es', seedDetail, '/harnesses/:namespace/:name'));
  assert.match(text, /Qué ejecuta y qué toca/);
  assert.match(text, /1 hook antes de que el agente pare/);
  assert.match(text, /Sin diferencia medible\./);
  assert.match(text, /Resuelve 5 más\./);
  assert.match(text, /Nada viene aceptado de antemano\./);
  assert.match(text, /Aplicar a un proyecto/);
  assert.match(text, /Una versión nueva espera 7 días antes de ofrecerse/);
});

test('the libraries setting lists each library with its namespace and its wait, and keeps the public one', async () => {
  const html = await render(<HarnessesSetting />, '/settings/extensions/harnesses', 'en', (c) => c.setQueryData(harnessLibraryKeys.libraries, LIBRARIES), '/settings/extensions/harnesses');
  const text = words(html);
  assert.match(text, /Libraries Browse harnesses/);
  assert.match(text, /harnessed-library Public/);
  assert.doesNotMatch(text, /Namespace public/);
  assert.match(text, /Namespace acme/);
  assert.match(text, /A new version waits 7 days/);
  assert.match(text, /Acme harnesses/);
  assert.match(text, /A new version is offered at once/);
  // Only a library of the person's own can be removed
  assert.match(html, /aria-label="Remove Acme harnesses"/);
  assert.doesNotMatch(html, /aria-label="Remove harnessed-library"/);
  assert.match(html, /href="\/harnesses"/);
  assert.match(text, /Add a library Git address/);
  assert.match(text, /Fetched with your own git; Claudio keeps no credential\./);
});

test('a resource a harness wrote says whose it is and that the next update merges an edit; the others stay as they were', async () => {
  const resource = (name: string, path: string) => ({ kind: 'agents', name, path, format: 'markdown', description: 'Reviews routes', content: '', updatedAt: null }) as ConfigResource;
  const owned = resource('route-reviewer', '/work/claudio/.claude/agents/route-reviewer.md');
  const own = resource('mine', '/work/claudio/.claude/agents/mine.md');
  const html = await render(
    <InProjectList
      kinds={['agents']}
      resources={{ agents: [owned, own] }}
      loading={false}
      current={null}
      teamMembers={0}
      teamTo="/team"
      onOpen={() => undefined}
      harnessOf={(path) => (path === owned.path ? { harness: 'public/react-vite', version: '1.2.0' } : undefined)}
    />,
    '/',
    'en',
    () => undefined,
    '/',
  );
  assert.match(words(html), /route-reviewer .*From public\/react-vite 1\.2\.0 · your edits merge into its next update/);
  assert.equal(html.match(/resource-item-harness/g)?.length, 1);
  const spanish = words(await render(<InProjectList kinds={['agents']} resources={{ agents: [owned] }} loading={false} current={null} teamMembers={0} teamTo="/team" onOpen={() => undefined} harnessOf={() => ({ harness: 'public/react-vite', version: '1.2.0' })} />, '/', 'es', () => undefined, '/'));
  assert.match(spanish, /De public\/react-vite 1\.2\.0 · tus cambios se fusionan en su próxima actualización/);
});

test('every string the harness screens use exists in English and Spanish', () => {
  const flat = (value: unknown, prefix = ''): string[] =>
    typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([key, inner]) => flat(inner, `${prefix}${key}.`)) : [prefix.slice(0, -1)];
  assert.deepEqual(flat(es.harnessLibrary).sort(), flat(en.harnessLibrary).sort());
});
