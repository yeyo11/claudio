// A harness library for the harnesses clip, built in the sandbox as a real git repository in the
// shape e2e/harness-library/library.mjs builds (harnesses/<name>/, tags per version, the engine's own
// index), with invented harnesses so the catalogue reads like a team's and not like a fixture.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { root } from './world.mjs';

export const NAMESPACE = 'northwind';

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=Maya Lind', '-c', 'user.email=maya@northwind.dev', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function engineBin() {
  const require = createRequire(join(root, 'packages/core/package.json'));
  return join(dirname(require.resolve('@yeyo11/harnessed/package.json')), 'dist/cli/index.js');
}

const HARNESSES = [
  {
    name: 'node-service',
    summary: 'Tests before a turn ends, and a guide for a Node service',
    description: 'A guide to how the service is laid out, an instruction to read it first, and a hook that runs the tests before an agent stops.',
    guide: ['docs/AGENTS.md', '# Working on this service\n\nRun `node --test` before you stop.\n\nKeep a route and its test in the same change.\n\nSay what you changed, and why.\n'],
    instruction: 'Read docs/AGENTS.md before you change anything.\n',
    hook: ['before-stop', 'intent/hooks/tests.sh', '#!/bin/sh\nnode --test\n', 'Stop the turn while the tests fail'],
    readme: '# node-service\n\nFor a Node HTTP service: the agent reads the guide first and cannot end a turn on failing tests.\n',
  },
  {
    name: 'release-notes',
    summary: 'Release notes from the merged pull requests',
    description: 'A skill that drafts the notes from the merged pull requests, and a check that the changelog was touched.',
    guide: ['docs/RELEASING.md', '# Releasing\n\nDraft the notes from the merged pull requests.\n\nOne line per change, grouped by kind.\n'],
    instruction: 'Follow docs/RELEASING.md when asked for release notes.\n',
    hook: ['before-stop', 'intent/hooks/changelog.sh', '#!/bin/sh\ntest -f CHANGELOG.md\n', 'Stop the turn while the changelog is missing'],
    readme: '# release-notes\n\nDrafts release notes the way the team writes them.\n',
  },
  {
    name: 'docs-style',
    summary: 'House style for the documentation',
    description: 'The style guide, and an instruction to follow it in every document.',
    guide: ['docs/STYLE.md', '# Style\n\nSentence case for headings.\n\nShort sentences, plain words.\n'],
    instruction: 'Write every document in the style of docs/STYLE.md.\n',
    hook: null,
    readme: '# docs-style\n\nThe house style for every document an agent writes.\n',
  },
];

/** Makes the library at `dir`, one version per harness; answers its path for `PUT /harness-libraries`. */
export function createLibrary(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(join(dir, 'CODEOWNERS'), HARNESSES.map((h) => `/harnesses/${h.name}/ @maya`).join('\n') + '\n');
  write(join(dir, 'README.md'), '# Northwind harnesses\n\nHow our repositories are set up for agents.\n');
  for (const h of HARNESSES) {
    const base = join(dir, 'harnesses', h.name);
    const [guidePath, guide] = h.guide;
    const hooks = h.hook ? [{ event: h.hook[0], script: h.hook[1], blocking: true }] : [];
    const manifest = {
      schema: 1,
      id: `${NAMESPACE}/${h.name}`,
      version: '1.0.0',
      summary: h.summary,
      description: h.description,
      stacks: ['node'],
      engines: { harnessed: '>=0.0.0' },
      detect: [{ file: 'README.md' }],
      scope: 'root',
      files: { root: [{ path: guidePath, mode: 'owned' }] },
      intent: { root: { instructions: [`intent/instructions/${h.name}.md`], ...(hooks.length ? { hooks } : {}) } },
      checks: { root: { test: 'node --test' } },
    };
    write(join(base, 'harness.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    write(join(base, 'permissions.json'), `${JSON.stringify(h.hook ? { hooks: [{ event: h.hook[0], script: h.hook[1], why: h.hook[3] }] } : {}, null, 2)}\n`);
    write(join(base, 'README.md'), h.readme);
    write(join(base, 'files/root', guidePath), guide);
    write(join(base, `intent/instructions/${h.name}.md`), h.instruction);
    if (h.hook) write(join(base, h.hook[1]), h.hook[2]);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `feat(${h.name}): 1.0.0`);
    git(dir, 'tag', `${h.name}@1.0.0`);
  }
  execFileSync(process.execPath, [engineBin(), 'library', 'index', dir, '--namespace', NAMESPACE, '--name', 'Northwind harnesses'], { stdio: 'pipe' });
  git(dir, 'add', 'index.json');
  git(dir, 'commit', '-q', '-m', 'chore: index');
  return dir;
}
