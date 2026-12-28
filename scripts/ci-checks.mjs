#!/usr/bin/env node
// The checks CI runs besides lint, typecheck and the unit tests, in one place, so the pre-push gates
// (`ci-checks` and `e2e-runner` in .sluice.toml) and CI run the same list and cannot drift apart. Two pull requests
// reached CI with failures only CI ran (docs/status.md counts, then a build-time check), which is why
// this exists. Nothing here writes to the tree: every step only checks.
//
//   node scripts/ci-checks.mjs                 every step
//   node scripts/ci-checks.mjs --only <name>   one group (`fast`, the local `ci-checks` gate; `docs`, CI's
//                                              docs-only path) or one step, by its id (`runner-tests`,
//                                              the local `e2e-runner` gate)
//
// CI's `static` job runs the `fast` group right after lint and typecheck: those steps are
// deterministic and take seconds, so they report within about a minute. The group bundles the API into a
// scratch directory (apps/api/scripts/bundle.mjs, which runs scripts/bundle-guard.mjs on its output)
// and starts it (scripts/bundle-smoke.mjs): nothing else in CI runs the bundle the desktop app and
// the image ship, and 0.24.0 shipped one that could not load the harness engine
// (docs/decisions/test-the-bundle.md). Both take about 4 s. The runner's own tests take
// about four minutes and run last there, after the audit and the image (`--only runner-tests`; they
// serve the apps/web/dist the build step made). They all used to run last in one serial job, so a
// stale docs/status.md was reported after 17 minutes.
//
// A pull request that changes only documentation runs the `docs` group instead: the one step here
// that reads docs/. The others read code, the shared types, e2e/ or the build, which such a change
// cannot touch (docs/decisions/ci-docs-path-and-drafts.md).
//
// Left out on purpose: `pnpm audit` (it asks the registry, and a new advisory against a dependency
// fails any branch, so it stays CI's) and the e2e suite (its own `e2e` gate).
//
// `--scratch-build` builds the web app into a directory of its own, removed afterwards, instead of
// apps/web/dist. The local `ci-checks` gate passes it: it runs beside the `e2e-runner` gate, whose
// runner serves apps/web/dist for minutes, and Vite empties its outDir before writing
// (docs/decisions/local-verify-gates.md). CI does not: its runner tests serve the build made here.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const scratch = process.argv.includes('--scratch-build') ? mkdtempSync(join(tmpdir(), 'claudio-ci-build-')) : null;
process.on('exit', () => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});
// The API's bundles go to a directory of their own, always: the API's packaging tests, a pre-push gate
// beside this one, rebuild apps/api/dist while they run
let apiBundleDir = null;
const apiBundle = () => (apiBundleDir ??= mkdtempSync(join(tmpdir(), 'claudio-ci-bundle-')));
process.on('exit', () => {
  if (apiBundleDir) rmSync(apiBundleDir, { recursive: true, force: true });
});
const bundleApi = () => spawnSync('node', ['apps/api/scripts/bundle.mjs', '--outdir', apiBundle()], { stdio: 'inherit' }).status;
const buildArgs = scratch ? ['--filter', '@claudio/web', 'exec', 'vite', 'build', '--outDir', scratch, '--emptyOutDir'] : ['build'];
// `--dist <dir>` points the build-reading step at another build: its own test hands it a fake one
const distAt = process.argv.indexOf('--dist');
const dist = distAt >= 0 ? resolve(process.argv[distAt + 1] ?? '') : (scratch ?? 'apps/web/dist');

/**
 * three.js stays out of what the page loads before it can paint (plan chat-3d-steps §3.3): the step
 * pieces' engine is a lazy chunk, fetched only when a piece needs 3D. From index.html's module
 * scripts and preloads, every chunk reachable by a static `import`/`export … from` is read, and none
 * may hold three's core, which always carries the `__THREE__` marker. A dynamic `import()` is not
 * followed: that is the lazy boundary.
 */
function threeOutOfEntry() {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const fromRoot = (url) => join(dist, url.replace(/^\//, ''));
  const tags = /<script\b[^>]*\bsrc="([^"]+\.js)"|<link\b[^>]*\bhref="([^"]+\.js)"/g;
  const queue = [...html.matchAll(tags)].map((m) => ({ file: fromRoot(m[1] ?? m[2]), path: [] }));
  const statics = /\b(?:import|export)\s*(?:[\w$*{}\s,]*?\s*from\s*)?["'`]([^"'`]+\.js)["'`]/g;
  const seen = new Set();
  while (queue.length > 0) {
    const { file, path } = queue.shift();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const code = readFileSync(file, 'utf8');
    const chain = [...path, relative(dist, file)];
    if (code.includes('__THREE__')) {
      console.error(`three.js is in a chunk the entry loads statically: ${chain.join(' -> ')}`);
      return 1;
    }
    for (const [, spec] of code.matchAll(statics)) queue.push({ file: spec.startsWith('/') ? fromRoot(spec) : resolve(dirname(file), spec), path: chain });
  }
  if (seen.size === 0) {
    console.error(`no entry chunk found from ${join(dist, 'index.html')}`);
    return 1;
  }
  console.log(`${seen.size} chunk(s) load with the page, none with three.js`);
  return 0;
}

/**
 * The page tells browsers not to translate it (CLAUDIO-2): the app has its own languages, and a
 * translator that swaps the text nodes React owns makes its next commit throw, which took the whole
 * app to the route's error page. `translate="no"` on <html> is the standard; Chrome's translator also
 * reads Google's own meta. Read from the built page, which is what ships.
 */
function noTranslate() {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const root = /<html\b[^>]*>/i.exec(html)?.[0] ?? '';
  const missing = [
    ...(/\stranslate=["']?no\b/i.test(root) ? [] : ['translate="no" on <html>']),
    ...(/<meta\b(?=[^>]*\bname=["']?google\b)(?=[^>]*\bcontent=["']?notranslate\b)[^>]*>/i.test(html) ? [] : ['<meta name="google" content="notranslate">']),
  ];
  if (missing.length > 0) {
    console.error(`${join(dist, 'index.html')} lacks ${missing.join(' and ')}`);
    return 1;
  }
  console.log('the page asks browsers not to translate it');
  return 0;
}

const steps = [
  { id: 'openapi', groups: ['fast'], name: 'OpenAPI schemas are up to date with the shared types', cmd: 'pnpm', args: ['--filter', '@claudio/api', 'openapi:schemas', '--check'] },
  { id: 'docs-status', groups: ['fast', 'docs'], name: 'docs/status.md counts are up to date', cmd: 'node', args: ['scripts/docs-status.mjs', '--check'] },
  { id: 'unit-parts', groups: ['fast'], name: "The unit-test split's own tests", cmd: 'node', args: ['--test', 'scripts/unit-parts.test.mjs'] },
  { id: 'unit-parts-check', groups: ['fast'], name: "CI's unit-test parts cover pnpm test, scripts/unit-timings.json every split file, and the docs part every test that reads docs", cmd: 'node', args: ['scripts/unit-tests.mjs', '--check'] },
  // The CI shards are split on this table; a spec missing from it used to weigh the median in silence
  { id: 'e2e-timings', groups: ['fast'], name: 'e2e/timings.json has a timing for every spec and none for a gone one', cmd: 'node', args: ['e2e/timings-update.mjs', '--check'] },
  { id: 'build', groups: ['fast'], name: 'The web app builds', cmd: 'pnpm', args: buildArgs },
  // The bundles every artifact ships, then run: 0.24.0's desktop could not load the harness engine,
  // which only the bundle lacked (docs/decisions/test-the-bundle.md). bundle.mjs runs
  // scripts/bundle-guard.mjs itself; the smoke starts server.mjs and calls what loads lazily
  { id: 'api-bundle', groups: ['fast'], name: 'The API bundles, and reaches for no file it does not ship', run: bundleApi },
  {
    id: 'bundle-smoke',
    groups: ['fast'],
    name: 'The bundled server loads the modules it imports lazily',
    // On its own (`--only bundle-smoke`) it bundles first
    run: () => (existsSync(join(apiBundle(), 'server.mjs')) ? 0 : bundleApi()) || spawnSync('node', ['scripts/bundle-smoke.mjs', apiBundle()], { stdio: 'inherit' }).status,
  },
  { id: 'three-entry', groups: ['fast'], name: "three.js stays out of the web app's entry chunks", run: threeOutOfEntry },
  { id: 'no-translate', groups: ['fast'], name: 'The built page asks browsers not to translate it', run: noTranslate },
  // Every file in one process here; the local `e2e-runner` gate runs the same script with `--jobs`
  { id: 'runner-tests', groups: [], name: "The e2e runner's own tests", cmd: 'node', args: ['scripts/runner-tests.mjs'] },
];

const at = process.argv.indexOf('--only');
const only = at >= 0 ? process.argv[at + 1] : undefined;
const chosen = only === undefined ? steps : steps.filter((s) => s.groups.includes(only) || s.id === only);
if (chosen.length === 0) {
  const names = [...new Set([...steps.flatMap((s) => s.groups), ...steps.map((s) => s.id)])];
  console.error(`ci-checks: --only takes one of ${names.join(', ')}, got: ${only ?? '(nothing)'}`);
  process.exit(2);
}

for (const { name, cmd, args, run } of chosen) {
  console.log(`\n== ${name}`);
  const started = Date.now();
  const status = run ? run() : spawnSync(cmd, args, { stdio: 'inherit' }).status;
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (status !== 0) {
    console.error(`\n✗ ${name} (${secs} s)`);
    process.exit(status ?? 1);
  }
  console.log(`✓ ${name} (${secs} s)`);
}
