import assert from 'node:assert/strict';
import test from 'node:test';
import type { HarnessApplication, HarnessExecutableItem, HarnessPlan, ProjectHarnesses } from '@claudio/shared';
import { projectViews } from '../src/pages/dashboard/views';
import type { HarnessDeclinedItem } from '@claudio/shared';
import {
  answerOf,
  asReviewStep,
  blockers,
  declinedRecords,
  leftOut,
  withAnswer,
  changedPaths,
  claimPaths,
  consentKey,
  consentsFor,
  groupItems,
  harnessName,
  itemGroup,
  libraryHarnessPath,
  libraryName,
  libraryPath,
  parseReview,
  planRequest,
  reviewPath,
  shortHash,
  summarize,
  tally,
  targetNodes,
  updatesWaiting,
  withResolution,
  workspaceFile,
} from '../src/pages/home/harness/model';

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
  claims: [],
  executableDrift: [],
  declined: [],
  warnings: [],
  ...over,
});

const overview = (over: Partial<ProjectHarnesses> = {}): ProjectHarnesses => ({
  projectId: 'p1',
  git: true,
  lock: true,
  packageManager: 'pnpm',
  applications: [],
  targets: [],
  errors: [],
  ...over,
});

const item = (id: string, kind: string, over: Partial<HarnessExecutableItem> = {}): HarnessExecutableItem => ({
  id,
  kind,
  harness: 'public/tanstack-start',
  content: 'content',
  hash: `sha256:${id.length.toString(16).padStart(64, '0')}`,
  why: null,
  needsConsent: true,
  ...over,
});

const plan = (over: Partial<HarnessPlan> = {}): HarnessPlan => ({
  projectId: 'p1',
  op: 'update',
  subject: 'update tanstack-start to 1.5.0 in apps/web',
  base: { branch: 'main', commit: 'e41b2a0' + '0'.repeat(33) },
  branch: 'harnessed/update-tanstack-start-e41b2a0',
  ok: true,
  steps: [],
  files: [],
  items: [],
  declined: [],
  decisions: [],
  conflicts: [],
  outcomes: [],
  scripts: [],
  warnings: [],
  planHash: `sha256:${'4c7d19'.padEnd(64, '0')}`,
  expiresAt: '2026-12-23T13:00:00Z',
  ...over,
});

test('the repository is a tree: the root first, each package by path, and a target only the lock names still has its row', () => {
  const data = overview({
    targets: [
      { target: 'packages/ui', name: '@shop/ui', parts: ['package'], workspaces: ['pnpm'], facts: [], recommendations: [] },
      { target: '.', name: 'shop', parts: ['root'], workspaces: ['pnpm'], facts: ['biome'], recommendations: [] },
      { target: 'apps/web', name: '@shop/web', parts: ['package'], workspaces: ['pnpm'], facts: [], recommendations: [] },
    ],
    applications: [app(), app({ harness: 'public/monorepo-pnpm', target: '.', part: 'root' }), app({ harness: 'public/old', target: 'apps/gone' })],
  });
  const nodes = targetNodes(data);
  assert.deepEqual(
    nodes.map((n) => n.target),
    ['.', 'apps/gone', 'apps/web', 'packages/ui'],
  );
  assert.equal(nodes[0]?.root, true);
  assert.equal(nodes[0]?.name, null, 'the root is the repository, not a package with a name');
  assert.equal(nodes[1]?.name, null);
  assert.deepEqual(nodes[2]?.applications.map((a) => a.harness), ['public/tanstack-start']);
});

test('a harness already applied to a target is not recommended there again', () => {
  const recommendation = (harness: string) => ({ harness, parts: ['package' as const], evidence: [], existing: [] });
  const data = overview({
    targets: [{ target: 'apps/web', name: '@shop/web', parts: ['package'], workspaces: ['pnpm'], facts: [], recommendations: [recommendation('public/tanstack-start'), recommendation('public/vitest')] }],
    applications: [app()],
  });
  assert.deepEqual(targetNodes(data)[0]?.recommendations.map((r) => r.harness), ['public/vitest']);
});

test('the summary counts what the person acts on: updates waiting, local changes, revoked', () => {
  const data = overview({
    targets: [{ target: '.', name: 'shop', parts: ['root'], workspaces: [], facts: [], recommendations: [] }],
    applications: [
      app({ state: 'update-available', updateAvailable: true, latest: '1.5.0' }),
      app({ harness: 'public/nestjs', state: 'drift', target: 'apps/api' }),
      app({ harness: 'public/lint', state: 'drift', target: 'packages/lint', updateAvailable: true, latest: '1.1.0' }),
      app({ harness: 'public/react-vite', state: 'revoked', target: 'packages/ui', revoked: { reason: 'leaks a token', advisory: null } }),
      app({ harness: 'public/go', target: 'packages/go' }),
    ],
  });
  assert.deepEqual(summarize(data), { harnesses: 5, targets: 6, updates: 2, drift: 2, revoked: 1 }, 'local changes and a version waiting count in both');
  assert.equal(updatesWaiting(data), 2, 'the tab and the bell tell of versions waiting');
  assert.equal(updatesWaiting(undefined), 0);
});

test('what an application wrote is counted by file, and what the team changed by path', () => {
  const web = app({
    claims: [
      { claim: 'a', kind: 'section', path: 'AGENTS.md', state: 'ok', executable: false },
      { claim: 'b', kind: 'key', path: 'package.json', state: 'edited', executable: true },
      { claim: 'c', kind: 'key', path: 'package.json', state: 'ok', executable: true },
      { claim: 'd', kind: 'file', path: 'biome.json', state: 'deleted', executable: false },
    ],
  });
  assert.deepEqual(claimPaths(web), ['AGENTS.md', 'biome.json', 'package.json']);
  assert.deepEqual(changedPaths(web), ['biome.json', 'package.json']);
});

test('an operation survives its address: what the review is asked is what the link said', () => {
  const path = reviewPath('p 1', { op: 'update', harness: 'public/tanstack-start', target: 'apps/web', version: '1.5.0', params: { ci: 'github', strict: true } });
  const query = new URL(path, 'http://x').searchParams;
  assert.match(path, /^\/projects\/p%201\/harnesses\/review\?/);
  const review = parseReview(query);
  assert.deepEqual(review, { op: 'update', harness: 'public/tanstack-start', target: 'apps/web', version: '1.5.0', params: { ci: 'github', strict: true } });
  assert.deepEqual(planRequest(review!, []), { op: 'update', harness: 'public/tanstack-start', target: 'apps/web', version: '1.5.0', params: { ci: 'github', strict: true } });
});

test('an address that names no operation, or a parameter that is no scalar, asks for nothing', () => {
  assert.equal(parseReview(new URLSearchParams('op=explode&harness=public/x')), null);
  assert.equal(parseReview(new URLSearchParams('op=apply')), null);
  const odd = parseReview(new URLSearchParams({ op: 'apply', harness: 'public/x', params: JSON.stringify({ a: { nested: 1 }, b: 2 }) }));
  assert.deepEqual(odd?.params, { b: 2 });
  assert.equal(parseReview(new URLSearchParams({ op: 'apply', harness: 'public/x', params: '{not json' }))?.params, undefined);
  assert.equal(parseReview(new URLSearchParams('op=remove&harness=public/x'))?.target, '.', 'the root when no target is named');
});

test('the answers are part of the request, so each one asks for its own plan', () => {
  const review = { op: 'update' as const, harness: 'public/x', target: '.' };
  const first = planRequest(review, [{ claim: 'c1', answer: 'ours' }]);
  const second = planRequest(review, withResolutionList());
  assert.deepEqual(first.resolutions, [{ claim: 'c1', answer: 'ours' }]);
  assert.equal(second.resolutions?.length, 2);
  assert.equal(planRequest(review, []).resolutions, undefined);
});

function withResolutionList() {
  return withResolution(withResolution([], { claim: 'c1', answer: 'ours' }), { claim: 'c2', answer: 'theirs' });
}

test('one claim has one answer: answering it again replaces the first', () => {
  const held = withResolution([{ claim: 'c1', answer: 'ours' }], { claim: 'c1', answer: 'content', content: 'merged' });
  assert.deepEqual(held, [{ claim: 'c1', answer: 'content', content: 'merged' }]);
});

test('what runs is grouped by where it acts: the machine, CI, dependencies', () => {
  const hook = item('file:apps/web/.claude/hooks/typecheck.sh', 'file');
  const flow = item('file:.github/workflows/web.yml', 'file');
  const dep = item('dependency:@playwright/test', 'dependency');
  const script = item('package-script:test:e2e', 'package-script');
  const apply = item('script:postapply-format', 'script');
  assert.deepEqual([hook, flow, dep, script, apply].map(itemGroup), ['machine', 'ci', 'deps', 'deps', 'machine']);
  assert.deepEqual(
    groupItems([dep, hook, flow, script, apply]).map((g) => [g.id, g.items.length]),
    [
      ['machine', 2],
      ['ci', 1],
      ['deps', 2],
    ],
  );
});

test('nothing is accepted until the person accepts it, one item at a time, bound to the hash they read', () => {
  const a = item('file:a.sh', 'file');
  const b = item('file:bb.sh', 'file');
  const p = plan({ items: [a, b] });
  assert.deepEqual(tally(p, new Set()), { asked: 2, accepted: 0, declined: 0 });
  assert.deepEqual(consentsFor(p, new Set()), [
    { id: a.id, hash: a.hash, accepted: false },
    { id: b.id, hash: b.hash, accepted: false },
  ]);
  const one = new Set([consentKey(a)]);
  assert.deepEqual(tally(p, one), { asked: 2, accepted: 1, declined: 0 });
  assert.deepEqual(
    consentsFor(p, one).map((c) => c.accepted),
    [true, false],
  );
  // The plan moved under the person: the same id at another text is a new question
  const moved = plan({ items: [{ ...a, hash: 'sha256:other' }, b] });
  assert.deepEqual(tally(moved, one), { asked: 2, accepted: 0, declined: 0 });
});

test('an item the lock already holds at this hash is not asked again, and sends no answer', () => {
  const settled = item('file:old.sh', 'file', { needsConsent: false });
  const fresh = item('file:new.sh', 'file');
  const p = plan({ items: [settled, fresh] });
  assert.deepEqual(tally(p, new Set()), { asked: 1, accepted: 0, declined: 0 });
  assert.deepEqual(consentsFor(p, new Set()).map((c) => c.id), ['file:new.sh']);
});

test('Create branch waits for conflicts, a step that cannot be written, and every item that asks', () => {
  const a = item('file:a.sh', 'file');
  const conflict = { harness: 'h', claim: 'c', mode: 'owned' as const, path: 'x', kind: 'content' as const, detail: '', options: ['ours' as const], merged: null, values: null };
  const stopped = { action: 'update' as const, harness: 'h', part: 'package' as const, target: '.', from: '1', to: '2', stop: 'claims clash', warnings: [] };
  assert.deepEqual(blockers(plan({ items: [a], conflicts: [conflict], steps: [stopped], ok: false }), new Set()), [
    { kind: 'conflicts', count: 1 },
    { kind: 'steps', count: 1 },
    { kind: 'not-answered', count: 1 },
  ]);
  assert.deepEqual(blockers(plan({ items: [a] }), new Set([consentKey(a)])), []);
  assert.deepEqual(blockers(plan(), new Set()), [], 'a plan of text only has nothing to accept');
});

test('a hash is read by its ends, a library by its owner and name, a harness without its namespace', () => {
  assert.equal(shortHash(`sha256:3f9a0c${'1'.repeat(52)}c21e`), '3f9a0c…c21e');
  assert.equal(shortHash('sha256:abc'), 'abc');
  assert.equal(libraryName({ url: 'https://github.com/yeyo11/harnessed-library.git', namespace: 'public' }), 'yeyo11/harnessed-library');
  assert.equal(libraryName({ url: 'git@github.com:acme/harnesses', namespace: 'acme' }), 'acme/harnesses');
  assert.equal(libraryName({ url: '/srv/library', namespace: 'local' }), 'srv/library', 'a library on disk is read by its last two folders');
  assert.equal(libraryName({ url: 'library', namespace: 'local' }), 'local');
  assert.equal(harnessName('public/react-vite'), 'react-vite');
});

test('the links other screens use lead to the library and to the review', () => {
  assert.equal(libraryHarnessPath('public/react-vite'), '/harnesses/public/react-vite');
  assert.equal(libraryPath('p1', 'apps/web'), '/harnesses?project=p1&target=apps%2Fweb');
  assert.equal(asReviewStep('3'), 3);
  assert.equal(asReviewStep('9'), 1);
  assert.equal(workspaceFile(['pnpm']), 'pnpm-workspace.yaml');
  assert.equal(workspaceFile([]), null);
});

test('the Harness tab belongs to a project that is a git repository, between Resources and Worktrees', () => {
  assert.ok(!projectViews([]).includes('harness'));
  assert.deepEqual(projectViews([], false, true), ['people', 'resources', 'harness', 'worktrees', 'settings']);
});

const declined = (id: string, reason: HarnessDeclinedItem['reason'], because: string | null = null): HarnessDeclinedItem => ({
  id,
  kind: id.slice(0, id.indexOf(':')),
  harness: 'public/tanstack-start',
  content: 'content',
  hash: `sha256:${id.length.toString(16).padStart(64, '0')}`,
  why: null,
  reason,
  because,
});

test('an item has one answer, accept or leave out, and none until the person gives it', () => {
  const a = item('settings-hook:.claude/settings.json#/hooks/Stop', 'settings-hook');
  let held: { accepted: ReadonlySet<string>; declined: ReadonlySet<string> } = { accepted: new Set(), declined: new Set() };
  assert.equal(answerOf(a, held.accepted, held.declined), null, 'silence is neither');
  held = withAnswer(held, a, 'accept');
  assert.equal(answerOf(a, held.accepted, held.declined), 'accept');
  held = withAnswer(held, a, 'decline');
  assert.equal(answerOf(a, held.accepted, held.declined), 'decline');
  assert.equal(held.accepted.size, 0, 'declining drops the accept');
  held = withAnswer(held, a, 'accept');
  assert.deepEqual([...held.declined], [], 'accepting takes it back in');
  // An accept is bound to the text read: a new hash replaces it rather than standing beside it
  held = withAnswer(held, { ...a, hash: 'sha256:moved' }, 'accept');
  assert.deepEqual([...held.accepted], [`${a.id}@sha256:moved`]);
});

test('the declined ids are part of the plan request, sorted, so the same answers are the same plan', () => {
  const review = { op: 'apply' as const, harness: 'public/tanstack-start', target: '.' };
  assert.equal('declined' in planRequest(review, []), false);
  assert.deepEqual(planRequest(review, [], new Set(['script:b', 'file:a'])).declined, ['file:a', 'script:b']);
});

test('what the person declined counts as answered, and only an item with no answer stops the branch', () => {
  const hookItem = item('settings-hook:.claude/settings.json#/hooks/Stop', 'settings-hook');
  const lint = item('package-script:package.json#/scripts/lint', 'package-script');
  // The plan was made again without the hook: it left the items for the declined list, with its script
  const p = plan({ items: [lint], declined: [declined('file:.claude/hooks/check.sh', 'only-for', hookItem.id), declined(hookItem.id, 'declined')] });
  assert.deepEqual(tally(p, new Set()), { asked: 2, accepted: 0, declined: 1 });
  assert.deepEqual(blockers(p, new Set()), [{ kind: 'not-answered', count: 1 }]);
  assert.deepEqual(blockers(p, new Set([consentKey(lint)])), []);
  assert.deepEqual(consentsFor(p, new Set([consentKey(lint)])).map((c) => c.id), [lint.id], 'a declined item sends its id as declined, never a consent');
});

test('step 3 lists what is left out per declined item, with what goes with it', () => {
  const hookId = 'settings-hook:.claude/settings.json#/hooks/Stop';
  const p = plan({
    declined: [
      declined('dependency:package.json#/devDependencies/vitest', 'declined-earlier'),
      declined('file:.claude/hooks/check.sh', 'only-for', hookId),
      declined('file:Makefile', 'declined'),
      declined('settings-hook:.claude/settings.json#/hooks/PostToolUse', 'with', null),
      declined(hookId, 'declined'),
    ],
  });
  assert.deepEqual(
    leftOut(p).map((entry) => [entry.item?.id ?? null, entry.with.map((d) => d.id)]),
    [
      ['dependency:package.json#/devDependencies/vitest', []],
      ['file:Makefile', []],
      [hookId, ['file:.claude/hooks/check.sh']],
      [null, ['settings-hook:.claude/settings.json#/hooks/PostToolUse']],
    ],
  );
  assert.deepEqual(leftOut(plan()), []);
});

test('the lock\'s declined items read as what the person left out, each with what went with it', () => {
  const hookId = 'settings-hook:.claude/settings.json#/hooks/Stop';
  const records = declinedRecords(app({ declined: [{ id: 'file:.claude/hooks/check.sh', onlyFor: hookId }, { id: hookId, onlyFor: null }] }));
  assert.deepEqual(records.map((r) => [r.record.id, r.with.map((w) => w.id)]), [[hookId, ['file:.claude/hooks/check.sh']]]);
  // A script whose hook is no longer recorded still shows, on its own
  assert.deepEqual(declinedRecords(app({ declined: [{ id: 'file:x.sh', onlyFor: 'settings-hook:gone' }] })).map((r) => r.record.id), ['file:x.sh']);
});
