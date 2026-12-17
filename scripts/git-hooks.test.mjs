import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./git-hooks.mjs', import.meta.url));

/** A scratch clone, with the script run in it as `pnpm install`'s prepare would, outside CI. */
function clone(t) {
  // git reports the real path, and TMPDIR may be a link
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'claudio-git-hooks-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  delete env.CI;
  const git = (...args) => spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  const prepare = (extra = {}) => spawnSync(process.execPath, [SCRIPT], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });
  const hooksPath = () => git('config', '--get', 'core.hooksPath').stdout.trim();
  return { dir, git, prepare, hooksPath };
}

test('a clone without hooks gets the repository hooks on install', (t) => {
  const c = clone(t);
  const run = c.prepare();
  assert.equal(run.status, 0);
  assert.equal(c.hooksPath(), '.githooks');
  assert.match(run.stdout, /set to \.githooks/);
});

test('hooks a clone already chose are left alone, and only reported when they are not ours', (t) => {
  const c = clone(t);
  c.git('config', 'core.hooksPath', '/somewhere/else');
  const run = c.prepare();
  assert.equal(run.status, 0);
  assert.equal(c.hooksPath(), '/somewhere/else');
  assert.match(run.stdout, /left as it is/);

  assert.equal(c.git('config', 'core.hooksPath', '.githooks').status, 0);
  assert.equal(c.prepare().stdout, '', 'the relative path is what it wants, and says nothing');
});

test('our hooks by an absolute path are kept, with the relative command that lets each worktree run its own', (t) => {
  const c = clone(t);
  c.git('config', 'core.hooksPath', join(c.dir, '.githooks'));
  const run = c.prepare();
  assert.equal(run.status, 0);
  assert.equal(c.hooksPath(), join(c.dir, '.githooks'), 'a value the clone chose is not rewritten');
  assert.match(run.stdout, /every worktree runs that checkout's hooks/);
  assert.match(run.stdout, /git config core\.hooksPath \.githooks/);
});

test('in CI the install leaves git alone', (t) => {
  const c = clone(t);
  const run = c.prepare({ CI: 'true' });
  assert.equal(run.status, 0);
  assert.equal(c.hooksPath(), '');
});

test('outside a git checkout the install neither fails nor prints', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-git-hooks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) };
  delete env.CI;
  const run = spawnSync(process.execPath, [SCRIPT], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
});
