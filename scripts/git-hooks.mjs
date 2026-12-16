#!/usr/bin/env node
// Points git at the repository's hooks (.githooks) the first time a clone installs its dependencies,
// as `git config core.hooksPath .githooks` once per clone would. Without them a push reaches CI with
// no Sluice pass at all: on 2026-12-16 three of one clone's nine pushes did (docs/plans/ci-speed.md, L1).
//
// Run by the root `prepare` script, so it never fails an install and stays quiet where hooks make
// no sense: in CI, outside a git checkout (the Docker image installs from copied manifests), or when
// the clone already chose its hooks. A core.hooksPath set to anything else (`sluice hooks on`, a
// hook manager) is left alone and only reported.
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';

const WANTED = '.githooks';
const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });

function main() {
  if (process.env.CI) return;
  if (git('rev-parse', '--is-inside-work-tree').stdout?.trim() !== 'true') return;
  const current = git('config', '--get', 'core.hooksPath');
  const value = current.status === 0 ? current.stdout.trim() : '';
  // The same hooks by an absolute path: this checkout's, or the main checkout's seen from a worktree
  const top = git('rev-parse', '--show-toplevel').stdout?.trim() ?? '';
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir').stdout?.trim() ?? '';
  const ours = new Set([WANTED, join(top, WANTED), join(dirname(common), WANTED)]);
  if (value && ours.has(resolve(top, value))) return;
  if (ours.has(value)) return;
  if (value) {
    console.log(`git-hooks: core.hooksPath is ${value}, not ${WANTED}; left as it is. The pre-commit and pre-push checks run only if those hooks call Sluice (docs/development.md).`);
    return;
  }
  const set = git('config', 'core.hooksPath', WANTED);
  if (set.status === 0) console.log(`git-hooks: core.hooksPath set to ${WANTED}, so commits and pushes verify through Sluice (docs/development.md).`);
  else console.log(`git-hooks: could not set core.hooksPath (${set.stderr.trim()}); run: git config core.hooksPath ${WANTED}`);
}

try {
  main();
} catch (err) {
  // An install must never fail over hooks
  console.log(`git-hooks: skipped (${err instanceof Error ? err.message : String(err)})`);
}
