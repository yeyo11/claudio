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
 * Whether a test that starts the real mesh daemon skips under CI=1 unless it was handed a binary: the
 * `test-*` gates set CI and no binary, and only `mesh-daemon` hands one over. A file that falls back to
 * a build it finds in the worktree (a debug binary `mesh-daemon` left, a "fresh" local build) makes a
 * gate's content depend on untracked state, and its pass is cached per tree all the same.
 */
export function skipsDaemonUnderCi(source) {
  return /if \(process\.env\.CI\) return \{ skip:/.test(source);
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

/**
 * The local groups of the root script's packages: `groups` as given, after the packages that run as
 * parts of their own (`own`), and `others` with whatever is left. `others` is derived, never listed,
 * so a package added to the root script is tested by a local gate without touching this split.
 */
export function localGroups(filters, own, groups) {
  const taken = new Set(own);
  for (const [name, pkgs] of Object.entries(groups)) {
    for (const pkg of pkgs) {
      if (!filters.includes(pkg)) throw new Error(`the local group "${name}" names ${pkg}, which the root test script does not test`);
      if (taken.has(pkg)) throw new Error(`${pkg} is in two local parts`);
      taken.add(pkg);
    }
  }
  return { ...groups, others: filters.filter((f) => !taken.has(f)) };
}

const tomlList = (text) => [...String(text ?? '').matchAll(/"([^"]*)"/g)].map((m) => m[1]);

/**
 * The gates of a `.sluice.toml` as `{ name, cmd, hooks }`, and its `[queue] gates`. Only what the
 * coverage check needs, from single-line keys: anything richer belongs to Sluice's own parser.
 */
export function parseSluiceConfig(text) {
  const gates = [];
  let queueGates = null;
  for (const section of String(text).split(/^(?=\[[^\]]+\]\s*$)/m)) {
    const header = /^\[([^\]]+)\]/.exec(section)?.[1];
    if (!header) continue;
    const key = (name) => new RegExp(`^${name}\\s*=\\s*(.*)$`, 'm').exec(section)?.[1];
    if (header.startsWith('gates.')) {
      const cmd = /^"(.*)"\s*(#.*)?$/.exec(key('cmd') ?? '')?.[1] ?? '';
      gates.push({ name: header.slice('gates.'.length), cmd, hooks: tomlList(key('hooks')) });
    } else if (header === 'queue' && key('gates') !== undefined) {
      queueGates = tomlList(key('gates'));
    }
  }
  return { gates, queueGates };
}

/** The gates a hook runs: the words of its `gates="..."` line, or null when it has none. */
export function hookGates(text) {
  const line = /^gates="([^"]*)"/m.exec(String(text))?.[1];
  return line === undefined ? null : line.split(/\s+/).filter(Boolean);
}

/**
 * What keeps the local gates from covering the suite before a push: a part no gate runs, a split
 * with a part missing, a pre-push gate the hook leaves out (or a hook gate that is not one), and a
 * pre-push gate a merge train would skip. `parts` maps each name `scripts/unit-tests.mjs` takes to
 * whether it is split.
 */
export function localGateProblems({ gates, queueGates, prePush }, parts) {
  const problems = [];
  const runs = gates.map((g) => ({ ...g, part: /scripts\/unit-tests\.mjs\s+([a-z-]+)(?:\s+(\d+)\/(\d+))?/.exec(g.cmd) }));
  for (const [name, split] of Object.entries(parts)) {
    const mine = runs.filter((g) => g.part?.[1] === name);
    if (mine.length === 0) {
      problems.push(`no gate of .sluice.toml runs the "${name}" part (node scripts/unit-tests.mjs ${name}${split ? ' k/N' : ''})`);
      continue;
    }
    if (!split) continue;
    const counts = new Set(mine.map((g) => g.part?.[3]));
    const count = Number([...counts][0]);
    const seen = new Set(mine.map((g) => Number(g.part?.[2])));
    if (counts.size !== 1 || !(count > 0) || seen.size !== count || mine.length !== count || ![...seen].every((k) => k >= 1 && k <= count)) {
      problems.push(`the gates of the "${name}" part must run each k/N of one N exactly once, got: ${mine.map((g) => `${g.name} (${g.part?.[2]}/${g.part?.[3]})`).join(', ')}`);
    }
  }
  for (const g of runs) {
    if (g.part && !g.hooks.includes('pre-push')) problems.push(`the gate "${g.name}" runs unit tests but is not a pre-push gate`);
  }
  const prePushGates = gates.filter((g) => g.hooks.includes('pre-push')).map((g) => g.name);
  if (prePush === null) problems.push('.githooks/pre-push has no gates="..." line');
  else {
    for (const name of prePushGates) if (!prePush.includes(name)) problems.push(`.githooks/pre-push does not run the pre-push gate "${name}"`);
    for (const name of prePush) if (!prePushGates.includes(name)) problems.push(`.githooks/pre-push runs "${name}", which is not a pre-push gate of .sluice.toml`);
  }
  if (queueGates !== null) {
    for (const name of prePushGates) if (!queueGates.includes(name)) problems.push(`[queue] gates leaves out the pre-push gate "${name}"`);
  }
  return problems;
}
