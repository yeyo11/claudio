// A harness library to run the whole path against, built in a scratch directory as a real git
// repository: the same shape `yeyo11/harnessed-library` has (harnesses/<name>/, a CODEOWNERS and an
// index.json), fetched by the engine from a path on this machine, so nothing here needs a network.
//
// One harness, `e2e/guard`, published in three versions so a spec can walk an update:
//   1.0.0  the guide, an instruction section and a hook that runs before a turn ends
//   1.1.0  rewords rule one: it merges with a team's own edit of rule three
//   1.2.0  rewords rule two: it collides with a team's own edit of rule two
// The guide keeps a blank line between rules because the merge is by lines and two edits on
// neighbouring lines are one conflict, which is not what a spec about a clean merge means to test.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

export const NAMESPACE = 'e2e';
export const HARNESS = `${NAMESPACE}/guard`;
export const GUIDE = 'docs/GUARD.md';

const RULE_ONE = { '1.0.0': 'run the checks before you stop.', '1.1.0': 'run the checks and read what they print before you stop.', '1.2.0': 'run the checks and read what they print before you stop.' };
const RULE_TWO = { '1.0.0': 'keep changes small.', '1.1.0': 'keep changes small.', '1.2.0': 'keep changes small and focused on one thing.' };
const RULE_THREE = 'say what you changed.';

/** The guide as a version writes it, which is also what a spec reads back to know what the harness meant */
export const guideOf = (version) => `# Guard\n\nRule one: ${RULE_ONE[version]}\n\nRule two: ${RULE_TWO[version]}\n\nRule three: ${RULE_THREE}\n`;

const manifest = (version) => ({
  schema: 1,
  id: HARNESS,
  version,
  summary: 'Rules of the road for a small repository',
  description: 'A fixture harness: one guide the harness owns, an instruction section and a hook that runs before a turn ends.',
  stacks: ['e2e'],
  engines: { harnessed: '>=0.0.0' },
  detect: [{ file: 'README.md' }],
  scope: 'root',
  files: { root: [{ path: GUIDE, mode: 'owned' }] },
  intent: {
    root: {
      instructions: ['intent/instructions/guard.md'],
      hooks: [{ event: 'before-stop', script: 'intent/hooks/check.sh', blocking: true }],
    },
  },
  checks: { root: { test: 'sh scripts/check.sh' } },
});

// The settings key the hook lands in is derived from `hooks`, so declaring it too only earns a warning
const permissions = {
  hooks: [{ event: 'before-stop', script: 'intent/hooks/check.sh', why: 'Stop the turn while the guide is missing' }],
};

/** Runs git without the person's identity, signing or hooks, so the fixture is the same on every machine */
export function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** The engine's own command line, which the server also loads: `library index` is how a library without CI gets its index */
function engineBin() {
  const require = createRequire(join(root, 'packages/core/package.json'));
  return join(dirname(require.resolve('@yeyo11/harnessed/package.json')), 'dist/cli/index.js');
}

/**
 * Makes the library repository at `dir` and publishes `1.0.0`; `publish(version)` adds a later one.
 * Each version is a commit tagged `guard@<version>`, then the index is rebuilt and committed, so the
 * versions' commits are the ones the harness was written in and the index sits after them.
 */
export function createLibrary(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(join(dir, 'CODEOWNERS'), '/harnesses/guard/ @e2e\n');
  write(join(dir, 'README.md'), '# E2E library\n\nA fixture for the harness specs.\n');
  const base = join(dir, 'harnesses/guard');

  const publish = (version) => {
    write(join(base, 'harness.json'), `${JSON.stringify(manifest(version), null, 2)}\n`);
    write(join(base, 'permissions.json'), `${JSON.stringify(permissions, null, 2)}\n`);
    write(join(base, 'README.md'), `# guard ${version}\n\nA fixture harness.\n`);
    write(join(base, 'files/root', GUIDE), guideOf(version));
    write(join(base, 'intent/instructions/guard.md'), 'Read docs/GUARD.md before you change anything.\n');
    write(join(base, 'intent/hooks/check.sh'), '#!/bin/sh\ntest -f docs/GUARD.md\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `feat(guard): ${version}`);
    git(dir, 'tag', `guard@${version}`);
    execFileSync(process.execPath, [engineBin(), 'library', 'index', dir, '--namespace', NAMESPACE, '--name', 'E2E library'], { stdio: 'pipe' });
    git(dir, 'add', 'index.json');
    git(dir, 'commit', '-q', '-m', `chore: index after ${version}`);
  };

  publish('1.0.0');
  return { dir, publish };
}
