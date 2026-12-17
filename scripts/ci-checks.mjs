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
// deterministic and take seconds, so they report within about a minute. The runner's own tests take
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
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = process.argv.includes('--scratch-build') ? mkdtempSync(join(tmpdir(), 'claudio-ci-build-')) : null;
process.on('exit', () => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});
const buildArgs = scratch ? ['--filter', '@claudio/web', 'exec', 'vite', 'build', '--outDir', scratch, '--emptyOutDir'] : ['build'];

const steps = [
  { id: 'openapi', groups: ['fast'], name: 'OpenAPI schemas are up to date with the shared types', cmd: 'pnpm', args: ['--filter', '@claudio/api', 'openapi:schemas', '--check'] },
  { id: 'docs-status', groups: ['fast', 'docs'], name: 'docs/status.md counts are up to date', cmd: 'node', args: ['scripts/docs-status.mjs', '--check'] },
  { id: 'unit-parts', groups: ['fast'], name: "The unit-test split's own tests", cmd: 'node', args: ['--test', 'scripts/unit-parts.test.mjs'] },
  { id: 'unit-parts-check', groups: ['fast'], name: "CI's unit-test parts cover pnpm test, scripts/unit-timings.json every split file, and the docs part every test that reads docs", cmd: 'node', args: ['scripts/unit-tests.mjs', '--check'] },
  // The CI shards are split on this table; a spec missing from it used to weigh the median in silence
  { id: 'e2e-timings', groups: ['fast'], name: 'e2e/timings.json has a timing for every spec and none for a gone one', cmd: 'node', args: ['e2e/timings-update.mjs', '--check'] },
  { id: 'build', groups: ['fast'], name: 'The web app builds', cmd: 'pnpm', args: buildArgs },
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

for (const { name, cmd, args } of chosen) {
  console.log(`\n== ${name}`);
  const started = Date.now();
  const run = spawnSync(cmd, args, { stdio: 'inherit' });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (run.status !== 0) {
    console.error(`\n✗ ${name} (${secs} s)`);
    process.exit(run.status ?? 1);
  }
  console.log(`✓ ${name} (${secs} s)`);
}
