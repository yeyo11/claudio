import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileSeconds } from './test-timings-reporter.mjs';
import { compareTimings, expandGlobs, globToMatcher, mergeTimings, parsePackageTest, parseRootTest, partFiles } from './unit-parts.mjs';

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
