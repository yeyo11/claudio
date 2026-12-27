#!/usr/bin/env node
// `pnpm test` cut into the parts CI runs as parallel jobs. One job running every package took about
// 12 of the old `checks` job's 17.6 minutes, with the core alone a 10-minute window
// (docs/decisions/ci-split-checks.md). The parts come from the root `test` script, so a package added
// there is tested by CI without touching this file or the workflow:
//
//   node scripts/unit-tests.mjs core 1/2 [--timings <file>]   part 1 of the core's files, by recorded time
//   node scripts/unit-tests.mjs api                           one package on its own (also `site`, after its build)
//   node scripts/unit-tests.mjs rest                          every other package, then the root's tail
//   node scripts/unit-tests.mjs docs                          only the test files that read docs/ (DOC_TESTS)
//   node scripts/unit-tests.mjs daemon                        the core's and the API's real-daemon tests, against
//                                                             the mesh daemon's debug build (the `mesh-daemon` gate)
//   node scripts/unit-tests.mjs --check                       the parts cover `pnpm test`, the table every file,
//                                                             the local gates every part, and DOC_TESTS every
//                                                             test file that reads docs
//   node scripts/unit-tests.mjs --record core <file>...       rebuild the core's table from measured runs
//
// The local gates of .sluice.toml cut it finer than CI's jobs, by the same script: `accounts`, `mcp`,
// `web` (with ui, chat-ui and shared) and `others` (whatever is left, then the root's tail), besides
// `core k/N` and `api`. A change to one package then reruns only its gates, and each gate's memory is
// its own (docs/decisions/local-verify-gates.md). CI's `rest` is unchanged: every package but core and api.
//
// `--concurrency <n>` runs a part's test files <n> at a time (`--test-concurrency`), so a gate's weight
// in Sluice's budget is what it really uses; without it, node's default (one per core but one) applies.
// `--timings` makes a split part also write each file's measured seconds (scripts/test-timings-reporter.mjs);
// CI uploads them, and `--record` folds them back into scripts/unit-timings.json.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShard } from '../e2e/shards.mjs';
import { compareDocReaders, compareTimings, expandGlobs, hookGates, localGateProblems, localGroups, mergeTimings, parsePackageTest, parseRootTest, parseSluiceConfig, partFiles, readsDocs, skipsDaemonUnderCi } from './unit-parts.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TABLE = join(ROOT, 'scripts/unit-timings.json');
const REPORTER = join(ROOT, 'scripts/test-timings-reporter.mjs');

// The parts that run on their own. `split` ones are cut by file over the table; the rest of the root
// script's packages form the `rest` part.
const PARTS = {
  core: { pkg: '@claudio/core', dir: 'packages/core', split: true },
  api: { pkg: '@claudio/api', dir: 'apps/api', split: false },
  // The public website: its tests read the built site (out/), so CI's `site` job and the `test-site`
  // gate build it first, and it stays out of `rest`, whose job builds nothing
  site: { pkg: '@claudio/site', dir: 'apps/site', split: false },
};

// The test files that read the repository's documentation, by package: all a pull request that
// changes only docs/ or Markdown can break besides docs/status.md's counts, so CI's docs-only path
// runs these and skips the other unit tests (docs/decisions/ci-docs-path-and-drafts.md). Listed by
// hand rather than found at run time so the path stays a plain list; `--check` fails when a test
// file reads docs and is not here, or an entry no longer does.
const DOC_TESTS = {
  'apps/api': ['test/rest-api-doc.test.ts'],
  'apps/desktop': ['test/pages.test.ts', 'test/splash.test.ts'],
  'packages/telemetry': ['test/docs.test.ts'],
};

// Local only (CI runs these inside `rest`). `others` is what the root script tests besides PARTS and
// these, so it never has to be listed.
const GROUPS = {
  accounts: ['@claudio/accounts'],
  mcp: ['@claudio/mcp'],
  web: ['@claudio/web', '@claudio/ui', '@claudio/chat-ui', '@claudio/shared'],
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
  problems.push(...checkDaemonTests());
  try {
    localGroups(filters, Object.values(PARTS).map((p) => p.pkg), GROUPS);
    const config = parseSluiceConfig(readFileSync(join(ROOT, '.sluice.toml'), 'utf8'));
    const prePush = hookGates(readFileSync(join(ROOT, '.githooks/pre-push'), 'utf8'));
    const parts = { ...Object.fromEntries(Object.entries(PARTS).map(([n, p]) => [n, p.split])), ...Object.fromEntries(Object.keys(GROUPS).map((n) => [n, false])), others: false };
    problems.push(...localGateProblems({ ...config, prePush }, parts));
  } catch (err) {
    problems.push(err.message);
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`✗ ${p}`);
    process.exit(1);
  }
  console.log(`✓ the CI parts and the local gates cover pnpm test, the pre-push hook runs every pre-push gate, scripts/unit-timings.json lists every file of ${Object.keys(PARTS).filter((n) => PARTS[n]?.split).join(', ')}, and DOC_TESTS every test that reads docs`);
}

function checkDaemonTests() {
  const problems = [];
  for (const part of [PARTS.core, PARTS.api]) {
    const dir = join(ROOT, part.dir);
    let files;
    try {
      files = expandGlobs(dir, packageTest(part).globs);
    } catch (err) {
      problems.push(err.message);
      continue;
    }
    for (const f of files) {
      const source = readFileSync(join(dir, f), 'utf8');
      if (source.includes(DAEMON_BIN_ENV) && !skipsDaemonUnderCi(source))
        problems.push(`${part.dir}/${f} reads ${DAEMON_BIN_ENV} but does not skip under CI without it (\`if (process.env.CI) return { skip: ... }\`): the test-* gates would run it on whatever build the worktree holds`);
    }
  }
  return problems;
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

/** A package's own test command over `files`, as `pnpm run` would start it, with `flags` before the files. */
function runFiles(dir, command, files, flags, env = {}) {
  const [cmd, ...args] = command;
  // What `pnpm run` would put on PATH for the package's script: its own bins, then the root's
  const PATH = [join(dir, 'node_modules/.bin'), join(ROOT, 'node_modules/.bin'), process.env.PATH].join(delimiter);
  run(cmd, [...args, ...flags, ...files], { cwd: dir, env: { ...process.env, ...env, PATH } });
}

// The tests that start the real mesh daemon (crates/claudio-mesh) take its binary from this variable
// and skip without one under CI=1, so in the `core` and `api` gates they skip: those gates build no
// Rust, and a build another gate left in the worktree must not change what they run (`--check` holds
// every such file to `skipsDaemonUnderCi`). The `mesh-daemon` gate builds the daemon and runs them here, the files of the core and the
// API that read the variable. Only those files get it: any other test must not find a binary.
const DAEMON_BIN_ENV = 'CLAUDIO_MESH_TEST_BIN';
const DAEMON_BUILD = 'crates/claudio-mesh/target/debug/claudio-mesh';

function runDaemon(concurrency) {
  const bin = process.env[DAEMON_BIN_ENV] || join(ROOT, DAEMON_BUILD);
  if (!existsSync(bin)) fail(`no claudio-mesh binary at ${bin}: build it first (cargo build --locked --manifest-path crates/claudio-mesh/Cargo.toml)`);
  for (const part of [PARTS.core, PARTS.api]) {
    const dir = join(ROOT, part.dir);
    const { command, globs } = packageTest(part);
    const files = expandGlobs(dir, globs).filter((f) => readFileSync(join(dir, f), 'utf8').includes(DAEMON_BIN_ENV));
    // A rename of the variable would otherwise leave the gate passing on nothing
    if (files.length === 0) fail(`no test file of ${part.pkg} reads ${DAEMON_BIN_ENV}`);
    console.log(`\n== ${part.pkg}: ${files.length} real-daemon test file(s), against ${bin}`);
    runFiles(dir, command, files, concurrencyFlags(concurrency), { [DAEMON_BIN_ENV]: bin });
  }
}

const concurrencyFlags = (concurrency) => (concurrency ? [`--test-concurrency=${concurrency}`] : []);

function runSplit(name, part, shardText, timingsOut, concurrency) {
  const shard = parseShard(shardText);
  if (!shard) fail(`"${name}" takes its part as k/N, got: ${shardText ?? '(nothing)'}`);
  const { command, globs } = packageTest(part);
  const dir = join(ROOT, part.dir);
  const files = expandGlobs(dir, globs);
  const { files: mine, seconds } = partFiles(files, table()[name] ?? {}, shard.index, shard.count);
  console.log(`${name} ${shard.index}/${shard.count}: ${mine.length} of ${files.length} files, about ${Math.round(seconds)} s of file time by scripts/unit-timings.json`);
  // Naming a reporter replaces the default one, so the spec reporter is named too
  const reporters = timingsOut ? ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${REPORTER}`, `--test-reporter-destination=${resolve(timingsOut)}`] : [];
  runFiles(dir, command, mine, [...concurrencyFlags(concurrency), ...reporters]);
}

/** Workspace package name → its directory, from packages/* and apps/* (pnpm-workspace.yaml). */
function packageDir(pkg) {
  for (const parent of ['packages', 'apps']) {
    for (const entry of readdirSync(join(ROOT, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        if (readJson(join(ROOT, parent, entry.name, 'package.json')).name === pkg) return `${parent}/${entry.name}`;
      } catch {
        // a directory without a package.json is not a package
      }
    }
  }
  return fail(`no workspace package is named ${pkg}`);
}

/** One package's whole suite: through pnpm as CI runs it, or file by file at a fixed concurrency. */
function runPackage(pkg, concurrency) {
  if (!concurrency) return run('pnpm', ['--filter', pkg, 'test']);
  const dir = packageDir(pkg);
  const { command, globs } = packageTest({ dir });
  console.log(`\n== ${pkg}`);
  runFiles(join(ROOT, dir), command, expandGlobs(join(ROOT, dir), globs), concurrencyFlags(concurrency));
}

function runRest() {
  const { filters, tail } = rootTest();
  const own = new Set(Object.values(PARTS).map((p) => p.pkg));
  const rest = filters.filter((f) => !own.has(f));
  run('pnpm', [...rest.flatMap((f) => ['--filter', f]), 'test']);
  if (tail) run('sh', ['-c', tail]);
}

function runGroup(name, concurrency) {
  const { filters, tail } = rootTest();
  const groups = localGroups(filters, Object.values(PARTS).map((p) => p.pkg), GROUPS);
  // One package after another: the gate's weight is one package's concurrency, not their sum
  for (const pkg of groups[name] ?? []) runPackage(pkg, concurrency);
  if (name === 'others' && tail) run('sh', ['-c', tail]);
}

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
};
const concurrencyText = flag('--concurrency');
const concurrency = concurrencyText === undefined ? undefined : Number(concurrencyText);
if (concurrency !== undefined && !(Number.isInteger(concurrency) && concurrency > 0)) fail(`--concurrency takes a whole number above 0, got: ${concurrencyText}`);
const timingsOut = flag('--timings');
const [first, ...rest] = args;
if (first === '--check') check();
else if (first === '--record') record(rest[0], rest.slice(1));
else if (first === 'rest') runRest();
else if (first === 'docs') runDocs();
else if (first === 'daemon') runDaemon(concurrency);
else if (first && (first in GROUPS || first === 'others')) runGroup(first, concurrency);
else if (first && PARTS[first]) {
  const part = PARTS[first];
  if (part.split) runSplit(first, part, rest[0], timingsOut, concurrency);
  else runPackage(part.pkg, concurrency);
} else fail(`usage: node scripts/unit-tests.mjs <${[...Object.keys(PARTS), 'rest', 'docs', 'daemon', ...Object.keys(GROUPS), 'others'].join('|')}> [k/N] [--concurrency <n>] [--timings <file>] | --check | --record <part> <file>...`);
