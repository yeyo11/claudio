#!/usr/bin/env node
// `pnpm test` cut into the parts CI runs as parallel jobs. One job running every package took about
// 12 of the old `checks` job's 17.6 minutes, with the core alone a 10-minute window
// (docs/decisions/ci-split-checks.md). The parts come from the root `test` script, so a package added
// there is tested by CI without touching this file or the workflow:
//
//   node scripts/unit-tests.mjs core 1/2 [--timings <file>]   part 1 of the core's files, by recorded time
//   node scripts/unit-tests.mjs api                           one package on its own
//   node scripts/unit-tests.mjs rest                          every other package, then the root's tail
//   node scripts/unit-tests.mjs docs                          only the test files that read docs/ (DOC_TESTS)
//   node scripts/unit-tests.mjs --check                       the parts cover `pnpm test`, the table every file,
//                                                             and DOC_TESTS every test file that reads docs
//   node scripts/unit-tests.mjs --record core <file>...       rebuild the core's table from measured runs
//
// `--timings` makes a split part also write each file's measured seconds (scripts/test-timings-reporter.mjs);
// CI uploads them, and `--record` folds them back into scripts/unit-timings.json.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShard } from '../e2e/shards.mjs';
import { compareDocReaders, compareTimings, expandGlobs, mergeTimings, parsePackageTest, parseRootTest, partFiles, readsDocs } from './unit-parts.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TABLE = join(ROOT, 'scripts/unit-timings.json');
const REPORTER = join(ROOT, 'scripts/test-timings-reporter.mjs');

// The parts that run on their own. `split` ones are cut by file over the table; the rest of the root
// script's packages form the `rest` part.
const PARTS = {
  core: { pkg: '@claudio/core', dir: 'packages/core', split: true },
  api: { pkg: '@claudio/api', dir: 'apps/api', split: false },
};

// The test files that read the repository's documentation, by package: all a pull request that
// changes only docs/ or Markdown can break besides docs/status.md's counts, so CI's docs-only path
// runs these and skips the other unit tests (docs/decisions/ci-docs-path-and-drafts.md). Listed by
// hand rather than found at run time so the path stays a plain list; `--check` fails when a test
// file reads docs and is not here, or an entry no longer does.
const DOC_TESTS = {
  'apps/api': ['test/rest-api-doc.test.ts'],
  'apps/desktop': ['test/pages.test.ts', 'test/splash.test.ts'],
  'packages/core': ['test/chat-notes.test.ts'],
};

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const rootTest = () => parseRootTest(readJson(join(ROOT, 'package.json')).scripts?.test);
const packageTest = (part) => parsePackageTest(readJson(join(ROOT, part.dir, 'package.json')).scripts?.test);
const testFilesOf = (part) => expandGlobs(join(ROOT, part.dir), packageTest(part).globs);
const table = () => {
  try {
    return readJson(TABLE);
  } catch {
    return {};
  }
};

function fail(message) {
  console.error(`unit-tests: ${message}`);
  process.exit(2);
}

function run(cmd, args, options = {}) {
  console.log(`\n$ ${[cmd, ...args].join(' ')}`);
  const result = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...options });
  if (result.error) fail(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function check() {
  const problems = [];
  let filters = [];
  try {
    ({ filters } = rootTest());
  } catch (err) {
    problems.push(err.message);
  }
  const timings = table();
  for (const [name, part] of Object.entries(PARTS)) {
    if (filters.length > 0 && !filters.includes(part.pkg)) problems.push(`the root test script no longer tests ${part.pkg}, which CI runs as the "${name}" part`);
    if (!part.split) continue;
    let files;
    try {
      files = testFilesOf(part);
    } catch (err) {
      problems.push(err.message);
      continue;
    }
    const { missing, extra } = compareTimings(files, timings[name] ?? {});
    if (missing.length > 0) {
      problems.push(
        `scripts/unit-timings.json has no seconds for ${missing.length} ${name} test file(s): ${missing.join(', ')}. ` +
          'Add each with its duration (a local run of the file says it), or fold in the unit-core-timings-* artifacts of a CI run: ' +
          `node scripts/unit-tests.mjs --record ${name} <downloaded json files>`,
      );
    }
    if (extra.length > 0) problems.push(`scripts/unit-timings.json lists ${name} test file(s) that no longer exist: ${extra.join(', ')}. Remove them.`);
  }
  problems.push(...checkDocTests());
  if (problems.length > 0) {
    for (const p of problems) console.error(`✗ ${p}`);
    process.exit(1);
  }
  console.log(`✓ the CI parts cover pnpm test, scripts/unit-timings.json lists every file of ${Object.keys(PARTS).filter((n) => PARTS[n]?.split).join(', ')}, and DOC_TESTS every test that reads docs`);
}

function checkDocTests() {
  const listed = Object.entries(DOC_TESTS).flatMap(([dir, files]) => files.map((f) => `${dir}/${f}`));
  // Tracked test files of every kind, so a reader in a package added later is found too
  const tests = execFileSync('git', ['ls-files', '--', '*.test.ts', '*.test.tsx', '*.test.mjs'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .filter(Boolean);
  const readers = tests.filter((f) => existsSync(join(ROOT, f)) && readsDocs(readFileSync(join(ROOT, f), 'utf8')));
  const { unlisted, gone, stale } = compareDocReaders(listed, readers, (f) => existsSync(join(ROOT, f)));
  const problems = [];
  if (unlisted.length > 0) {
    problems.push(`test file(s) read docs/ but are not in DOC_TESTS of scripts/unit-tests.mjs, so a docs-only pull request would not run them: ${unlisted.join(', ')}. Add each under its package.`);
  }
  if (gone.length > 0) problems.push(`DOC_TESTS of scripts/unit-tests.mjs lists test file(s) that no longer exist: ${gone.join(', ')}. Remove them.`);
  if (stale.length > 0) problems.push(`DOC_TESTS of scripts/unit-tests.mjs lists test file(s) that no longer read docs/: ${stale.join(', ')}. Remove them.`);
  return problems;
}

function runDocs() {
  for (const [dir, files] of Object.entries(DOC_TESTS)) {
    const { command } = parsePackageTest(readJson(join(ROOT, dir, 'package.json')).scripts?.test);
    const [cmd, ...args] = command;
    const pkgDir = join(ROOT, dir);
    const PATH = [join(pkgDir, 'node_modules/.bin'), join(ROOT, 'node_modules/.bin'), process.env.PATH].join(delimiter);
    run(cmd, [...args, ...files], { cwd: pkgDir, env: { ...process.env, PATH } });
  }
}

function record(name, paths) {
  const part = PARTS[name];
  if (!part?.split) fail(`"${name}" is not a split part`);
  if (paths.length === 0) fail('--record needs the measured timings files');
  let merged;
  try {
    merged = mergeTimings(testFilesOf(part), paths.map(readJson));
  } catch (err) {
    fail(err.message);
  }
  const all = { ...table(), [name]: merged };
  writeFileSync(TABLE, `${JSON.stringify(all, null, 2)}\n`);
  console.log(`scripts/unit-timings.json: ${Object.keys(merged).length} ${name} files recorded`);
}

function runSplit(name, part, shardText, timingsOut) {
  const shard = parseShard(shardText);
  if (!shard) fail(`"${name}" takes its part as k/N, got: ${shardText ?? '(nothing)'}`);
  const { command, globs } = packageTest(part);
  const dir = join(ROOT, part.dir);
  const files = expandGlobs(dir, globs);
  const { files: mine, seconds } = partFiles(files, table()[name] ?? {}, shard.index, shard.count);
  console.log(`${name} ${shard.index}/${shard.count}: ${mine.length} of ${files.length} files, about ${Math.round(seconds)} s of file time by scripts/unit-timings.json`);
  // Naming a reporter replaces the default one, so the spec reporter is named too
  const reporters = timingsOut ? ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${REPORTER}`, `--test-reporter-destination=${resolve(timingsOut)}`] : [];
  const [cmd, ...args] = command;
  // What `pnpm run` would put on PATH for the package's script: its own bins, then the root's
  const PATH = [join(dir, 'node_modules/.bin'), join(ROOT, 'node_modules/.bin'), process.env.PATH].join(delimiter);
  run(cmd, [...args, ...reporters, ...mine], { cwd: dir, env: { ...process.env, PATH } });
}

function runRest() {
  const { filters, tail } = rootTest();
  const own = new Set(Object.values(PARTS).map((p) => p.pkg));
  const rest = filters.filter((f) => !own.has(f));
  run('pnpm', [...rest.flatMap((f) => ['--filter', f]), 'test']);
  if (tail) run('sh', ['-c', tail]);
}

const [first, ...rest] = process.argv.slice(2);
if (first === '--check') check();
else if (first === '--record') record(rest[0], rest.slice(1));
else if (first === 'rest') runRest();
else if (first === 'docs') runDocs();
else if (first && PARTS[first]) {
  const part = PARTS[first];
  if (part.split) {
    const at = rest.indexOf('--timings');
    runSplit(first, part, rest[0], at >= 0 ? rest[at + 1] : undefined);
  } else run('pnpm', ['--filter', part.pkg, 'test']);
} else fail(`usage: node scripts/unit-tests.mjs <${[...Object.keys(PARTS), 'rest', 'docs'].join('|')}> [k/N] [--timings <file>] | --check | --record <part> <file>...`);
