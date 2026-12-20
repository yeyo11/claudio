import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { GIT_READ_EVERY_MS, GitFacts, parseStatus, readGitFacts, runGit, type GitRunner } from '../src/copies/git-facts.ts';
import { bareRemote, cloneOf, git } from './placement-rig.ts';

/*
 * What the origin says of a chat's folder (docs/plans/chats-across-devices.md, D7), read from real
 * repositories: clean, dirty, with unpushed commits, never pushed, detached, and not a repository.
 */

const scratch = mkdtempSync(join(tmpdir(), 'copies-git-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const remote = bareRemote(scratch);

test('a clean clone: its branch, head, remote without credentials, everything pushed and nothing changed', async () => {
  const dir = cloneOf(remote, join(scratch, 'clean'));
  const facts = await readGitFacts(dir, runGit, () => 42);
  const head = git(dir, 'rev-parse', 'HEAD');
  assert.deepEqual(facts, { remote, subpath: '', branch: 'main', head, pushedHead: head, unpushed: 0, changed: 0, paths: [], atMs: 42 });
});

test("a reading never starts the repository's fsmonitor command", async () => {
  const dir = cloneOf(remote, join(scratch, 'fsmonitor'));
  const marker = join(scratch, 'fsmonitor-ran');
  const hook = join(scratch, 'fsmonitor-hook.sh');
  writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  git(dir, 'config', 'core.fsmonitor', hook);
  writeFileSync(join(dir, 'README.md'), 'changed\n');
  const facts = await readGitFacts(dir);
  assert.equal(facts?.changed, 1);
  assert.equal(existsSync(marker), false, 'the hook a repository names is never run by a reading');
});

test('a dirty checkout counts changed and untracked files, a leading-space status included', async () => {
  const dir = cloneOf(remote, join(scratch, 'dirty'));
  writeFileSync(join(dir, 'README.md'), 'changed\n');
  writeFileSync(join(dir, 'new.txt'), 'new\n');
  git(dir, 'mv', 'README.md', 'MOVED.md');
  const facts = await readGitFacts(dir);
  assert.equal(facts?.changed, 2);
  assert.deepEqual(facts?.paths.sort(), ['MOVED.md', 'new.txt']);
});

test('unpushed commits: their count, and the newest commit a remote-tracking ref holds', async () => {
  const dir = cloneOf(remote, join(scratch, 'unpushed'));
  const pushed = git(dir, 'rev-parse', 'HEAD');
  for (const name of ['a', 'b']) {
    writeFileSync(join(dir, name), name);
    git(dir, 'add', name);
    git(dir, 'commit', '-q', '-m', name);
  }
  git(dir, 'checkout', '-q', '-b', 'feat/login');
  const facts = await readGitFacts(dir);
  assert.equal(facts?.branch, 'feat/login');
  assert.equal(facts?.unpushed, 2);
  assert.equal(facts?.pushedHead, pushed);
  assert.equal(facts?.head, git(dir, 'rev-parse', 'HEAD'));
});

test('a repository never pushed: no remote, every commit unpushed, no pushed head', async () => {
  const dir = join(scratch, 'never');
  mkdirSync(dir);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  git(dir, 'config', 'user.name', 'Someone');
  git(dir, 'config', 'user.email', 'someone@example.com');
  writeFileSync(join(dir, 'x'), 'x');
  git(dir, 'add', 'x');
  git(dir, 'commit', '-q', '-m', 'x');
  const facts = await readGitFacts(dir);
  assert.equal(facts?.remote, null);
  assert.equal(facts?.unpushed, 1);
  assert.equal(facts?.pushedHead, null);
});

test('an empty repository has no head and nothing counted as pushed', async () => {
  const dir = join(scratch, 'empty');
  mkdirSync(dir);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const facts = await readGitFacts(dir);
  assert.equal(facts?.head, null);
  assert.equal(facts?.unpushed, null);
  assert.equal(facts?.pushedHead, null);
});

test('a detached checkout has no branch, and a subfolder says where it sits in the repository', async () => {
  const dir = cloneOf(remote, join(scratch, 'detached'));
  git(dir, 'checkout', '-q', '--detach');
  mkdirSync(join(dir, 'packages', 'app'), { recursive: true });
  writeFileSync(join(dir, 'packages', 'app', 'f'), 'f');
  const facts = await readGitFacts(join(dir, 'packages', 'app'));
  assert.equal(facts?.branch, null);
  assert.equal(facts?.head, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(facts?.subpath, 'packages/app');
});

test('a folder outside any repository, or one that went, has no reading', async () => {
  const dir = join(scratch, 'plain');
  mkdirSync(dir);
  assert.equal(await readGitFacts(dir), null);
  assert.equal(await readGitFacts(join(scratch, 'gone')), null);
});

test('credentials in the remote never travel', async () => {
  const dir = cloneOf(remote, join(scratch, 'creds'));
  git(dir, 'remote', 'set-url', 'origin', 'https://someone:secret@example.com/org/repo.git');
  assert.equal((await readGitFacts(dir))?.remote, 'https://example.com/org/repo.git');
});

test('porcelain -z: a rename takes its source field, and an entry never loses its first letter', () => {
  assert.deepEqual(parseStatus(' M a.txt\0R  new.txt\0old.txt\0?? b c.txt\0'), { changed: 3, paths: ['a.txt', 'new.txt', 'b c.txt'] });
  assert.deepEqual(parseStatus(''), { changed: 0, paths: [] });
});

test('a folder is read at most once a minute, the last reading stays after it went, and two asks share one reading', async () => {
  let now = 1_000;
  const calls: string[] = [];
  let gone = false;
  const run: GitRunner = async (cwd, args) => {
    calls.push(args[0] ?? '');
    if (gone) throw new Error('no such folder');
    return runGit(cwd, args);
  };
  const dir = cloneOf(remote, join(scratch, 'paced'));
  const facts = new GitFacts(run, () => now);
  await Promise.all([facts.refresh([dir]), facts.refresh([dir])]);
  const first = calls.length;
  assert.ok(first > 0);
  assert.equal(calls.filter((c) => c === 'rev-parse').length, 2, 'one reading for both asks: --show-prefix and HEAD once each');
  await facts.refresh([dir]);
  assert.equal(calls.length, first, 'not again within the minute');
  now += GIT_READ_EVERY_MS;
  gone = true;
  await facts.refresh([dir]);
  assert.ok(calls.length > first);
  assert.equal(facts.of(dir)?.branch, 'main', 'the last reading stays, with its time');
  assert.equal(facts.of(dir)?.atMs, 1_000);
});

test('a round reads ten folders at most', async () => {
  const seen = new Set<string>();
  const facts = new GitFacts(async (cwd) => {
    seen.add(cwd);
    throw new Error('not a repository');
  });
  await facts.refresh(Array.from({ length: 15 }, (_, i) => `/nowhere/${String(i)}`));
  assert.equal(seen.size, 10);
});
