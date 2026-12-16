// How CI cuts `pnpm test` into parallel jobs, kept apart from the command so it can be tested without
// running a suite. Every part is derived from the root `test` script and each package's own `test`
// script, never copied from them: the local gate (`pnpm test`) and CI then cannot disagree about which
// packages are tested, nor with which runner flags.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { splitSpecs } from '../e2e/shards.mjs';

/**
 * The root `test` script as `{ filters, tail }`: the packages it filters, in order, and what runs
 * after them (`&& ...`). Anything else is an error, so a reshaped script fails the check loudly
 * instead of leaving a package out of CI.
 */
export function parseRootTest(script) {
  const [head = '', ...after] = String(script ?? '').split(' && ');
  const words = head.trim().split(/\s+/);
  if (words[0] !== 'pnpm' || words.at(-1) !== 'test') {
    throw new Error(`the root test script must be "pnpm --filter <pkg>... test [&& ...]", got: ${script}`);
  }
  const filters = [];
  for (let i = 1; i < words.length - 1; i += 2) {
    const flag = words[i];
    const name = words[i + 1];
    if (flag !== '--filter' || !name || name === 'test') {
      throw new Error(`the root test script must be "pnpm --filter <pkg>... test [&& ...]", got: ${script}`);
    }
    filters.push(name);
  }
  if (filters.length === 0) throw new Error('the root test script filters no package');
  return { filters, tail: after.join(' && ').trim() };
}

/**
 * A package's `test` script split into the command before its file globs and the globs themselves.
 * The globs must come last (`... tsx --test <flags> test/*.test.ts`), which is how every package
 * writes it, so a part can put its own file list in their place.
 */
export function parsePackageTest(script) {
  const words = String(script ?? '').trim().split(/\s+/).filter(Boolean);
  const first = words.findIndex((w) => w.includes('*'));
  if (first < 1) throw new Error(`a split package's test script must end in its file globs, got: ${script}`);
  const globs = words.slice(first);
  if (!globs.every((g) => g.includes('*'))) throw new Error(`a split package's test script must end in its file globs, got: ${script}`);
  return { command: words.slice(0, first), globs };
}

/** `test/*.test.ts` as a RegExp over a file name, with the directory apart. One `*`-free directory only. */
export function globToMatcher(glob) {
  const slash = glob.lastIndexOf('/');
  const dir = slash < 0 ? '.' : glob.slice(0, slash);
  const name = glob.slice(slash + 1);
  if (dir.includes('*')) throw new Error(`only file-name globs are supported, got: ${glob}`);
  const source = name.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return { dir, re: new RegExp(`^${source}$`) };
}

/** The files a package's globs match, relative to the package and sorted, as the shell would expand them. */
export function expandGlobs(pkgDir, globs, list = (dir) => readdirSync(join(pkgDir, dir))) {
  const files = new Set();
  for (const glob of globs) {
    const { dir, re } = globToMatcher(glob);
    for (const name of list(dir)) if (re.test(name)) files.add(dir === '.' ? name : `${dir}/${name}`);
  }
  return [...files].sort();
}

/**
 * The files of part `index` of `count`, greedy longest-first over the recorded seconds, the same split
 * as the e2e shards (e2e/shards.mjs). A file the table lacks weighs the median there; the `--check` of
 * scripts/unit-tests.mjs is what keeps that from happening silently.
 */
export function partFiles(files, timings, index, count) {
  const parts = splitSpecs(files.map((file) => ({ file })), timings, count);
  const part = parts[index - 1];
  if (!part) throw new Error(`no part ${index} of ${count}`);
  return part;
}

/** Test files missing from the table, and table entries for files that no longer exist. */
export function compareTimings(files, timings) {
  const known = new Set(Object.keys(timings));
  const present = new Set(files);
  return {
    missing: files.filter((f) => !known.has(f)),
    extra: [...known].filter((f) => !present.has(f)).sort(),
  };
}

/**
 * A package's table rebuilt from measured runs (`{ file: seconds }` each, as the timings reporter
 * writes them). Every test file must have been measured, so a lost part cannot drop files from the
 * table; a file measured twice keeps the larger value.
 */
export function mergeTimings(files, measured) {
  const merged = {};
  for (const run of measured) {
    for (const [file, seconds] of Object.entries(run)) {
      if (typeof seconds !== 'number' || !(seconds > 0)) continue;
      merged[file] = Math.max(merged[file] ?? 0, seconds);
    }
  }
  const { missing } = compareTimings(files, merged);
  if (missing.length > 0) throw new Error(`no measurement for ${missing.length} test file(s): ${missing.slice(0, 10).join(', ')}`);
  return Object.fromEntries(files.map((f) => [f, merged[f]]));
}

// How a test opens a file of the repository's documentation: a URL climbing from the test to `docs/`
// or to a top-level Markdown file (`new URL('../../../docs/rest-api.md', import.meta.url)`), or a path
// joined to the repository root's constant (`join(REPO, 'docs/...')`). Paths a test builds in a temp
// directory (`join(dir, 'docs', ...)`) and strings it only passes around are not reads, and match
// neither.
const DOC_READS = [/new URL\(\s*['"`](?:\.\.\/)+(?:docs\/|[A-Z][A-Z_]*\.md['"`])/, /\b(?:ROOT|REPO)\s*,\s*['"`](?:docs[/'"`]|[A-Z][A-Z_]*\.md['"`])/];

/** Whether a test file's source reads the repository's documentation, so a docs-only change can break it. */
export function readsDocs(source) {
  return DOC_READS.some((re) => re.test(source));
}

/**
 * The docs part's listed files against the test files that read documentation: a reader the list
 * lacks would let a docs-only pull request break it unseen, and a listed file that is gone or no
 * longer reads docs is a stale entry.
 */
export function compareDocReaders(listed, readers, exists) {
  const known = new Set(listed);
  const reading = new Set(readers);
  return {
    unlisted: readers.filter((f) => !known.has(f)).sort(),
    gone: listed.filter((f) => !exists(f)).sort(),
    stale: listed.filter((f) => exists(f) && !reading.has(f)).sort(),
  };
}
