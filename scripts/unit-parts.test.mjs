import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileSeconds } from './test-timings-reporter.mjs';
import { compareDocReaders, compareTimings, expandGlobs, globToMatcher, hookGates, localGateProblems, localGroups, mergeTimings, parsePackageTest, parseRootTest, parseSluiceConfig, partFiles, readsDocs, skipsDaemonUnderCi } from './unit-parts.mjs';

test('the root test script yields its packages in order and the command after them', () => {
  const parsed = parseRootTest('pnpm --filter @claudio/shared --filter @claudio/core test && node --test e2e/fake-cli/claude.test.mjs');
  assert.deepEqual(parsed, { filters: ['@claudio/shared', '@claudio/core'], tail: 'node --test e2e/fake-cli/claude.test.mjs' });
  assert.deepEqual(parseRootTest('pnpm --filter a test'), { filters: ['a'], tail: '' });
});

test('a root test script of another shape is refused rather than leaving a package out of CI', () => {
  assert.throws(() => parseRootTest('pnpm -r test'));
  assert.throws(() => parseRootTest('pnpm --filter a --parallel test'));
  assert.throws(() => parseRootTest('vitest run'));
  assert.throws(() => parseRootTest(undefined));
});

test("the repository's own root test script parses", () => {
  const root = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const { filters } = parseRootTest(root.scripts.test);
  assert.ok(filters.includes('@claudio/core'));
  assert.ok(filters.includes('@claudio/api'));
});

test("a package's test script keeps its runner flags and gives up its trailing globs", () => {
  const parsed = parsePackageTest('node ../../scripts/test-tmp.mjs tsx --test --test-timeout=240000 --test-force-exit test/*.test.ts');
  assert.deepEqual(parsed.command, ['node', '../../scripts/test-tmp.mjs', 'tsx', '--test', '--test-timeout=240000', '--test-force-exit']);
  assert.deepEqual(parsed.globs, ['test/*.test.ts']);
  assert.throws(() => parsePackageTest('tsx --test test/a.test.ts'));
  assert.throws(() => parsePackageTest('tsx --test test/*.test.ts --test-force-exit'));
});

test('a glob matches file names in its directory only', () => {
  const { dir, re } = globToMatcher('test/*.test.ts');
  assert.equal(dir, 'test');
  assert.ok(re.test('db.test.ts'));
  assert.ok(!re.test('db.test.tsx'));
  assert.ok(!re.test('helpers.ts'));
  assert.throws(() => globToMatcher('test/*/x.test.ts'));
  const files = expandGlobs('/pkg', ['test/*.test.ts', 'test/*.test.tsx'], () => ['b.test.ts', 'a.test.tsx', 'helpers.ts', 'a.test.ts']);
  assert.deepEqual(files, ['test/a.test.ts', 'test/a.test.tsx', 'test/b.test.ts']);
});

test('the parts together run every file exactly once, balanced by recorded seconds', () => {
  const files = ['a', 'b', 'c', 'd', 'e'];
  const timings = { a: 100, b: 60, c: 50, d: 30, e: 20 };
  const one = partFiles(files, timings, 1, 2);
  const two = partFiles(files, timings, 2, 2);
  assert.deepEqual([...one.files, ...two.files].sort(), files);
  // Longest first: a to 1, b to 2, c to 2 (60 < 100), d to 1 (100 < 110), e to 2 (110 < 130)
  assert.deepEqual(one.files, ['a', 'd']);
  assert.deepEqual(two.files, ['b', 'c', 'e']);
  assert.equal(one.seconds + two.seconds, 260);
  assert.throws(() => partFiles(files, timings, 3, 2));
});

test('the same files and table give the same parts whatever order the files are listed in', () => {
  const timings = { a: 5, b: 5, c: 5, d: 5 };
  const forward = partFiles(['a', 'b', 'c', 'd'], timings, 1, 2).files;
  const backward = partFiles(['d', 'c', 'b', 'a'], timings, 1, 2).files;
  assert.deepEqual(forward, backward);
});

test('a test file missing from the table, or a table entry with no file, is reported', () => {
  assert.deepEqual(compareTimings(['a', 'b'], { a: 1, c: 2 }), { missing: ['b'], extra: ['c'] });
  assert.deepEqual(compareTimings(['a'], { a: 1 }), { missing: [], extra: [] });
});

test('measured runs rebuild the table for the current files only, and refuse to drop one', () => {
  const merged = mergeTimings(['a', 'b'], [{ a: 3, gone: 9 }, { b: 4, a: 5 }]);
  assert.deepEqual(merged, { a: 5, b: 4 });
  assert.throws(() => mergeTimings(['a', 'b'], [{ a: 3 }]), /no measurement for 1/);
});

test('the timings reporter keeps one entry per file, from the event named by the path it was given', async () => {
  const cwd = '/repo/packages/core';
  const file = `${cwd}/test/db.test.ts`;
  async function* events() {
    yield { type: 'test:complete', data: { file, nesting: 0, name: 'opens the database', details: { duration_ms: 900 } } };
    yield { type: 'test:complete', data: { file, nesting: 1, name: 'test/db.test.ts', details: { duration_ms: 50 } } };
    yield { type: 'test:pass', data: { file, nesting: 0, name: 'test/db.test.ts', details: { duration_ms: 1 } } };
    yield { type: 'test:complete', data: { file, nesting: 0, name: 'test/db.test.ts', details: { duration_ms: 12_345 } } };
    yield { type: 'test:complete', data: { file: `${cwd}/test/a.test.ts`, nesting: 0, name: 'test/a.test.ts', details: { duration_ms: 20 } } };
  }
  assert.deepEqual(await fileSeconds(events(), cwd), { 'test/a.test.ts': 0.1, 'test/db.test.ts': 12.3 });
});

// The samples are built at run time: written out whole, they would make this file a docs reader too
const opened = (quote, path) => `readFileSync(new URL(${quote}${path}${quote}, import.meta.url), 'utf8')`;
const joined = (root, path) => `readFileSync(join(${root}, '${path}'), 'utf8')`;

test("a test that opens the repository's docs or a top-level Markdown file is a docs reader", () => {
  assert.ok(readsDocs(opened("'", '../../../docs/rest-api.md')));
  assert.ok(readsDocs(opened('`', '../../../docs/design-system/illustrations/offline.svg')));
  assert.ok(readsDocs(opened("'", '../../README.md')));
  assert.ok(readsDocs(joined('REPO', 'docs/status.md')));
  assert.ok(readsDocs(joined('ROOT', 'CONTRIBUTING.md')));
});

test('docs a test writes in a temp directory, or names as data, are not reads of the repository', () => {
  assert.ok(!readsDocs("writeFileSync(join(dir, 'docs', 'specs', 'board.md'), '# Board');"));
  assert.ok(!readsDocs("writeFileSync(join(root, 'README.md'), '# shop');"));
  assert.ok(!readsDocs("assert.equal(liveFile('../../README.md', where, paths), 'README.md');"));
  assert.ok(!readsDocs("new URL('../../../packages/core/test/fixtures/fake-claude.mjs', import.meta.url)"));
  assert.ok(!readsDocs("{ root: 'docs', exists: true }"));
});

test('a docs reader missing from the list, and a listed file gone or no longer reading docs, are reported', () => {
  const exists = (f) => f !== 'a/test/gone.test.ts';
  const listed = ['a/test/doc.test.ts', 'a/test/gone.test.ts', 'b/test/was.test.ts'];
  const readers = ['a/test/doc.test.ts', 'c/test/new.test.ts'];
  assert.deepEqual(compareDocReaders(listed, readers, exists), {
    unlisted: ['c/test/new.test.ts'],
    gone: ['a/test/gone.test.ts'],
    stale: ['b/test/was.test.ts'],
  });
  assert.deepEqual(compareDocReaders(['a/test/doc.test.ts'], ['a/test/doc.test.ts'], exists), { unlisted: [], gone: [], stale: [] });
});

test('the local groups take their packages, and others gets every package nobody named', () => {
  const filters = ['s', 'a', 'c', 'api', 'm', 'w', 'u', 'd'];
  assert.deepEqual(localGroups(filters, ['c', 'api'], { mcp: ['m'], web: ['w', 'u', 's'] }), { mcp: ['m'], web: ['w', 'u', 's'], others: ['a', 'd'] });
  assert.throws(() => localGroups(filters, ['c'], { web: ['nope'] }), /does not test/);
  assert.throws(() => localGroups(filters, ['c'], { one: ['c'] }), /two local parts/);
});

const CONFIG = `
version = 1
[gates.lint]
cmd = "pnpm run lint"
hooks = ["pre-commit"]

[gates.test-core-1]
cmd = "node scripts/unit-tests.mjs core 1/2 --concurrency 4"
hooks = ["pre-push"]

[gates.test-core-2]
cmd = "node scripts/unit-tests.mjs core 2/2 --concurrency 4" # a comment
hooks = ["pre-push"]

[gates.test-api]
cmd = "node scripts/unit-tests.mjs api"
hooks = ["pre-push"]

[queue]
gates = ["lint", "test-core-1", "test-core-2", "test-api"]
`;

test('a sluice config yields its gates with their command and hooks, and the queue gates', () => {
  const { gates, queueGates } = parseSluiceConfig(CONFIG);
  assert.deepEqual(gates.map((g) => g.name), ['lint', 'test-core-1', 'test-core-2', 'test-api']);
  assert.equal(gates[2]?.cmd, 'node scripts/unit-tests.mjs core 2/2 --concurrency 4');
  assert.deepEqual(gates[0]?.hooks, ['pre-commit']);
  assert.deepEqual(queueGates, ['lint', 'test-core-1', 'test-core-2', 'test-api']);
  assert.deepEqual(hookGates('#!/bin/sh\ngates="a  b c"\n'), ['a', 'b', 'c']);
  assert.equal(hookGates('#!/bin/sh\n'), null);
});

test('local gates that cover every part, in the hook and the queue, have no problems', () => {
  const config = parseSluiceConfig(CONFIG);
  assert.deepEqual(localGateProblems({ ...config, prePush: ['test-core-1', 'test-core-2', 'test-api'] }, { core: true, api: false }), []);
});

test('a part no gate runs, a split with a part missing, and a pre-push gate the hook or a train skips are all reported', () => {
  const config = parseSluiceConfig(CONFIG.replace('core 2/2', 'core 1/2'));
  const problems = localGateProblems({ ...config, queueGates: ['lint'], prePush: ['test-core-1', 'test-api', 'lint'] }, { core: true, api: false, mcp: false });
  assert.ok(problems.some((p) => /"core" part must run each k\/N/.test(p)), 'a part of the core is run twice and the other never');
  assert.ok(problems.some((p) => /runs the "mcp" part/.test(p)), 'no gate runs mcp');
  assert.ok(problems.some((p) => /does not run the pre-push gate "test-core-2"/.test(p)), 'the hook leaves a gate out');
  assert.ok(problems.some((p) => /runs "lint", which is not a pre-push gate/.test(p)), 'the hook runs a gate that is not pre-push');
  assert.ok(problems.some((p) => /\[queue\] gates leaves out the pre-push gate "test-api"/.test(p)), 'a train would skip a gate');
});

test("the repository's own gates cover every part, and the pre-push hook and the queue run them all", () => {
  const config = parseSluiceConfig(readFileSync(new URL('../.sluice.toml', import.meta.url), 'utf8'));
  const prePush = hookGates(readFileSync(new URL('../.githooks/pre-push', import.meta.url), 'utf8'));
  const parts = { core: true, api: false, accounts: false, mcp: false, web: false, others: false };
  assert.deepEqual(localGateProblems({ ...config, prePush }, parts), []);
});

// M6 of the web-and-tests review: a real-daemon test must not find a binary of its own under CI=1, or
// the `test-*` gates run it whenever `mesh-daemon` left a build in the worktree, and cache a pass whose
// content depended on that untracked file
test('a real-daemon test skips under CI unless it is handed a binary, whatever the worktree holds', () => {
  const given = "const given = process.env.CLAUDIO_MESH_TEST_BIN;\n  if (given) return { bin: given };\n";
  assert.ok(skipsDaemonUnderCi(`${given}  if (process.env.CI) return { skip: 'CI builds no claudio-mesh binary' };`));
  assert.ok(!skipsDaemonUnderCi(`${given}  if (process.env.CI && !existsSync(join(CRATE, 'target', 'debug', 'claudio-mesh'))) return { skip: 'x' };`), 'a debug build left by another gate');
  assert.ok(!skipsDaemonUnderCi(`${given}  if (process.env.CI) return freshLocalBuild() ? { bin: LOCAL_BIN } : { skip: 'x' };`), 'a fresh local build is still worktree state');
  assert.ok(!skipsDaemonUnderCi(given), 'no word on CI at all');
});
