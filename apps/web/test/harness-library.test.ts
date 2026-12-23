import assert from 'node:assert/strict';
import test from 'node:test';
import type { HarnessApplication, HarnessPermissions, HarnessSummary, HarnessVersion } from '@claudio/shared';
import {
  barShares,
  commandLine,
  daysUntil,
  declaredPermissions,
  dependencyList,
  filterHarnesses,
  harnessPath,
  libraryLabel,
  libraryUrlProblem,
  NO_FILTER,
  offeredVersion,
  ownersByPath,
  readReport,
  relativeTo,
  repositoryRoot,
  splitHarnessId,
  stacksOf,
  verdictOf,
  versionWords,
  type ReportMetric,
} from '../src/pages/harnesses/model';

// The library page and a harness's page work out their words from the API's answers: the filters,
// a version's wait, the permissions row by row and the eval report. Pure, so no page is needed.

const version = (over: Partial<HarnessVersion> = {}): HarnessVersion => ({
  version: '1.0.0',
  commit: 'a'.repeat(40),
  tree: 'b'.repeat(40),
  publishedAt: '2026-12-01T10:00:00Z',
  offeredAt: '2026-12-08T10:00:00Z',
  state: 'offered',
  revocation: null,
  measured: false,
  ...over,
});

const harness = (over: Partial<HarnessSummary> = {}): HarnessSummary => ({
  id: 'public/react-vite',
  namespace: 'public',
  name: 'react-vite',
  libraryUrl: 'https://github.com/yeyo11/harnessed-library',
  summary: 'A component library with Vite and Vitest',
  stacks: ['React', 'Vite', 'TypeScript'],
  maintainers: ['yeyo11'],
  latest: '1.0.0',
  measured: false,
  versions: [version()],
  ...over,
});

const permissions = (over: Partial<HarnessPermissions> = {}): HarnessPermissions => ({
  hooks: [],
  scripts: [],
  create: null,
  dependencies: {},
  ci: [],
  packageScripts: [],
  settings: [],
  allow: [],
  network: [],
  ...over,
});

test('the stacks are the catalogue tags, once each, in alphabetical order whatever their case', () => {
  const list = [harness(), harness({ id: 'acme/nestjs', namespace: 'acme', name: 'nestjs', stacks: ['nestjs', 'TypeScript', 'NestJS'] })];
  assert.deepEqual(stacksOf(list).map((stack) => stack.toLowerCase()), ['nestjs', 'react', 'typescript', 'vite']);
});

test('a harness is found by every word typed, in its name, summary, stacks or maintainers', () => {
  const list = [harness(), harness({ id: 'public/rust', name: 'rust', summary: 'A CLI with clippy', stacks: ['Rust'], maintainers: ['ferris'] })];
  assert.deepEqual(filterHarnesses(list, { ...NO_FILTER, q: 'vitest component' }).map((h) => h.name), ['react-vite']);
  assert.deepEqual(filterHarnesses(list, { ...NO_FILTER, q: 'FERRIS' }).map((h) => h.name), ['rust']);
  assert.deepEqual(filterHarnesses(list, { ...NO_FILTER, q: 'nothing like this' }), []);
});

test('the stack and library filters narrow the list and an empty one means all', () => {
  const list = [harness(), harness({ id: 'acme/nestjs', namespace: 'acme', name: 'nestjs', stacks: ['NestJS'] })];
  assert.equal(filterHarnesses(list, NO_FILTER).length, 2);
  assert.deepEqual(filterHarnesses(list, { ...NO_FILTER, stack: 'react' }).map((h) => h.name), ['react-vite']);
  assert.deepEqual(filterHarnesses(list, { ...NO_FILTER, library: 'acme' }).map((h) => h.name), ['nestjs']);
  assert.deepEqual(filterHarnesses(list, { q: '', stack: 'react', library: 'acme' }), []);
});

test('the version a card names is the newest one offered, never one still waiting or revoked', () => {
  const waiting = version({ version: '1.1.0', state: 'waiting' });
  const revoked = version({ version: '1.0.1', state: 'revoked', revocation: { reason: 'leaks a token', advisory: null } });
  assert.equal(offeredVersion(harness({ versions: [waiting, revoked, version()], latest: '1.0.0' }))?.version, '1.0.0');
  assert.equal(offeredVersion(harness({ versions: [waiting], latest: null })), null);
  // `latest` names a version that is no longer offered: the newest offered one stands in
  assert.equal(offeredVersion(harness({ versions: [revoked, version({ version: '0.9.0' })], latest: '1.0.1' }))?.version, '0.9.0');
});

test('days until a version is offered round up, and a past or unreadable moment is none', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(daysUntil('2026-12-13T12:00:00Z', now), 3);
  assert.equal(daysUntil('2026-12-10T12:00:01Z', now), 1);
  assert.equal(daysUntil('2026-12-10T11:59:59Z', now), null);
  assert.equal(daysUntil('soon', now), null);
});

test('a version says when it is offered, how long it waits, or why it was revoked', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');
  assert.deepEqual(versionWords(version(), now), { kind: 'offered', publishedAt: '2026-12-01T10:00:00Z', offeredAt: '2026-12-08T10:00:00Z' });
  assert.deepEqual(versionWords(version({ state: 'waiting' }), now), { kind: 'waiting', publishedAt: '2026-12-01T10:00:00Z', days: 5 });
  // A library with no wait offers it the day it is published: the same date twice says nothing
  assert.equal(versionWords(version({ offeredAt: '2026-12-01T10:00:00Z' }), now).kind, 'offered-at-once');
  assert.deepEqual(versionWords(version({ state: 'revoked', revocation: { reason: 'a leaked token', advisory: null } }), now), {
    kind: 'revoked',
    publishedAt: '2026-12-01T10:00:00Z',
    reason: 'a leaked token',
  });
});

test('only what a harness declares becomes a row of what it runs, and a harness of text files says so', () => {
  assert.deepEqual(declaredPermissions(permissions()), []);
  const rich = permissions({
    hooks: [{ event: 'before-stop', script: 'intent/hooks/typecheck.sh', why: 'Block a turn while tsc fails' }],
    scripts: [{ id: 'format', command: ['pnpm', 'exec', 'biome', 'format'], when: 'apply', why: null }],
    create: { command: ['pnpm', 'create', 'vite@6.0.0'], network: true, why: null },
    dependencies: { npm: ['vitest@3.2.1'], cargo: [] },
    ci: [{ file: '.github/workflows/web.yml', permissions: { contents: 'read' }, secrets: [], actions: [] }],
    network: ['registry.npmjs.org'],
  });
  assert.deepEqual(declaredPermissions(rich), ['hooks', 'scripts', 'create', 'ci', 'dependencies', 'network']);
  // An ecosystem with no entries is not a row of dependencies
  assert.deepEqual(declaredPermissions(permissions({ dependencies: { cargo: [] } })), []);
  assert.deepEqual(dependencyList(rich), [{ ecosystem: 'npm', spec: 'vitest@3.2.1' }]);
});

test('a command is shown as a person would type it, quoting what needs quoting', () => {
  assert.equal(commandLine(['pnpm', 'create', '@tanstack/start@1.2.3', '{{h:project.name}}']), 'pnpm create @tanstack/start@1.2.3 {{h:project.name}}');
  assert.equal(commandLine(['echo', 'two words', "it's"]), `echo 'two words' 'it'\\''s'`);
});

test('a library is named by owner and repository on GitHub, and by its address anywhere else', () => {
  assert.equal(libraryLabel('https://github.com/yeyo11/harnessed-library'), 'yeyo11/harnessed-library');
  assert.equal(libraryLabel('git@github.com:acme/harnesses.git'), 'acme/harnesses');
  assert.equal(libraryLabel('https://git.example.com/team/harnesses.git'), 'git.example.com/team/harnesses');
});

test('a harness lives at its library namespace and name, each one segment', () => {
  assert.equal(harnessPath('public', 'react-vite'), '/harnesses/public/react-vite');
  assert.equal(harnessPath('a/b', 'c d'), '/harnesses/a%2Fb/c%20d');
  assert.deepEqual(splitHarnessId('public/react-vite'), { namespace: 'public', name: 'react-vite' });
  assert.equal(splitHarnessId('react-vite'), null);
  assert.equal(splitHarnessId('public/'), null);
});

const report = (metrics: unknown[], more: Record<string, unknown> = {}) => ({ tasks: 24, samples: 5, model: 'Sonnet 5', measuredAt: '2026-12-14T10:00:00Z', version: '1.5.0', metrics, ...more });

test('a report is read as the measures it carries, and what it cannot draw is left out', () => {
  const read = readReport(
    report([
      { id: 'resolved', with: 18, without: 13, of: 24, noise: 3 },
      { id: 'checks', with: 0.92, without: 0.71 },
      { id: 'taste', with: 1, without: 0 },
      { id: 'cost', with: 'a lot', without: 0.36 },
    ]),
  );
  assert.deepEqual(read?.metrics.map((metric) => metric.id), ['resolved', 'checks']);
  assert.deepEqual(read?.metrics[0], { id: 'resolved', with: 18, without: 13, of: 24, noise: 3 });
  assert.equal(read?.metrics[1]?.noise, null);
  assert.equal(read?.tasks, 24);
  assert.equal(read?.model, 'Sonnet 5');
});

test('a report with nothing to draw reads as none, so the page can say so', () => {
  assert.equal(readReport(null), null);
  assert.equal(readReport({}), null);
  assert.equal(readReport(report([{ id: 'taste', with: 1, without: 0 }])), null);
  assert.equal(readReport({ metrics: 'many' }), null);
});

const metric = (over: Partial<ReportMetric>): ReportMetric => ({ id: 'resolved', with: 18, without: 13, of: 24, noise: 3, ...over });

test('a difference is a win or a loss only past the noise, and under it there is no measurable difference', () => {
  assert.deepEqual(verdictOf(metric({})), { verdict: 'better', diff: 5 });
  assert.equal(verdictOf(metric({ with: 14 })).verdict, 'none');
  assert.equal(verdictOf(metric({ with: 16 })).verdict, 'none');
  assert.equal(verdictOf(metric({ with: 9 })).verdict, 'worse');
});

test('for a cost or a number of steps, less is better', () => {
  assert.equal(verdictOf(metric({ id: 'cost', with: 0.2, without: 0.4, noise: 0.05 })).verdict, 'better');
  assert.equal(verdictOf(metric({ id: 'cost', with: 0.41, without: 0.36, noise: 0.01 })).verdict, 'worse');
  assert.equal(verdictOf(metric({ id: 'steps', with: 31, without: 33, noise: 4 })).verdict, 'none');
});

test('a report with no noise estimate claims nothing either way', () => {
  assert.equal(verdictOf(metric({ noise: null })).verdict, 'unknown');
  assert.equal(verdictOf(metric({ noise: null, with: 99 })).verdict, 'unknown');
});

test('the two bars of a measure share one scale, so they compare', () => {
  assert.deepEqual(barShares(metric({})), { with: 75, without: 54 });
  assert.deepEqual(barShares(metric({ id: 'checks', with: 0.92, without: 0.71, of: null })), { with: 92, without: 71 });
  assert.deepEqual(barShares(metric({ id: 'cost', with: 0.5, without: 0.25, of: null })), { with: 100, without: 50 });
  assert.deepEqual(barShares(metric({ id: 'steps', with: 0, without: 0, of: null })), { with: 0, without: 0 });
});

test('a library address is refused when git could take it as an option or run a helper, and when it is already there', () => {
  const existing = [{ url: 'https://github.com/yeyo11/harnessed-library' }];
  assert.equal(libraryUrlProblem('', existing), 'empty');
  assert.equal(libraryUrlProblem('  ', existing), 'empty');
  assert.equal(libraryUrlProblem('--upload-pack=evil', existing), 'unsafe');
  assert.equal(libraryUrlProblem('ext::sh -c touch% /tmp/x', existing), 'unsafe');
  assert.equal(libraryUrlProblem('https://example.com/a b', existing), 'unsafe');
  assert.equal(libraryUrlProblem('HTTPS://github.com/yeyo11/harnessed-library', existing), 'duplicate');
  assert.equal(libraryUrlProblem('https://github.com/acme/harnesses', existing), null);
});

test('a file belongs to a harness while its application owns it, and a seed, a section or a deleted file is not marked', () => {
  const application = (harness: string, claims: { path: string; kind: 'file' | 'seed' | 'section' | 'key'; state: 'ok' | 'edited' | 'deleted' }[]) =>
    ({ harness, version: '1.2.0', claims: claims.map((claim) => ({ claim: claim.path, executable: false, ...claim })) }) as unknown as HarnessApplication;
  const owners = ownersByPath([
    application('public/react-vite', [
      { path: '.claude/agents/reviewer.md', kind: 'file', state: 'ok' },
      { path: '.claude/skills/a11y/SKILL.md', kind: 'file', state: 'edited' },
      { path: 'src/main.tsx', kind: 'seed', state: 'ok' },
      { path: 'AGENTS.md', kind: 'section', state: 'ok' },
      { path: '.claude/commands/gone.md', kind: 'file', state: 'deleted' },
    ]),
    application('acme/other', [{ path: '.claude/agents/reviewer.md', kind: 'file', state: 'ok' }]),
  ]);
  assert.deepEqual([...owners.keys()], ['.claude/agents/reviewer.md', '.claude/skills/a11y/SKILL.md']);
  // An edited file is still the harness's: the next update merges the edit
  assert.deepEqual(owners.get('.claude/skills/a11y/SKILL.md'), { harness: 'public/react-vite', version: '1.2.0' });
  assert.equal(owners.get('.claude/agents/reviewer.md')?.harness, 'public/react-vite');
});

test('a resource path is read against the repository top level, and a path outside it matches nothing', () => {
  assert.equal(relativeTo('/work/claudio', '/work/claudio/.claude/agents/a.md'), '.claude/agents/a.md');
  assert.equal(relativeTo('/work/claudio/', '/work/claudio/x'), 'x');
  assert.equal(relativeTo('/work/claudio', '/work/claudio-other/x'), null);
  assert.equal(relativeTo('/work/claudio', '/home/me/.claude/agents/a.md'), null);
  assert.equal(repositoryRoot({ path: '/work/claudio', repo: null }), '/work/claudio');
  // A project below the checkout's top level: the owners' paths start at the top
  const repo = { commonDir: '/work/mono/.git', mainCheckout: '/work/mono', subdir: 'apps/web', remote: null, bare: false };
  assert.equal(repositoryRoot({ path: '/work/mono/apps/web', repo }), '/work/mono');
});
