import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { promisify } from 'node:util';
import type { HarnessPlanFile } from '@claudio/shared';
import { branchExists, evalGit, identity, worktreesChanged } from '../git.ts';
import type { EngineFileChange, EngineFileState } from './engine.ts';

const run = promisify(execFile);

/**
 * The git a harness operation runs on the person's repository runs none of its code: no hooks
 * (`post-checkout` on the worktree, `post-commit` on the commit), no fsmonitor daemon, and no textconv
 * or external diff driver (docs/security-model.md, "What a repository can make Claudio run").
 */
export const harnessGit = evalGit;

/** The repository-relative path as a path under `root`, refused when it would leave it */
function inside(root: string, path: string): string {
  const clean = normalize(path);
  if (clean === '' || isAbsolute(clean) || clean === '..' || clean.startsWith(`..${sep}`)) throw new Error(`the engine named a path outside the repository: ${path}`);
  return join(root, clean);
}

async function put(root: string, path: string, state: EngineFileState): Promise<void> {
  const file = inside(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, state.content);
  await chmod(file, state.executable ? 0o755 : 0o644);
}

const countLines = (diff: string, sign: '+' | '-'): number =>
  diff.split('\n').filter((line) => line.startsWith(sign) && !line.startsWith(`${sign}${sign}${sign} `)).length;

/**
 * The unified diff of one planned change, as `git diff` writes it for the person's repository: the
 * two sides are written under `a/` and `b/` of a scratch directory and compared with `--no-index`,
 * so a plan over a directory that is no repository yet (a project a starter made) diffs the same.
 */
export async function diffChange(scratchRoot: string, change: EngineFileChange): Promise<Pick<HarnessPlanFile, 'status' | 'diff' | 'additions' | 'deletions' | 'binary'>> {
  const status = change.before === undefined ? 'added' : change.after === undefined ? 'deleted' : 'modified';
  await mkdir(scratchRoot, { recursive: true });
  const scratch = await mkdtemp(join(scratchRoot, 'diff-'));
  try {
    if (change.before) await put(join(scratch, 'a'), change.path, change.before);
    if (change.after) await put(join(scratch, 'b'), change.path, change.after);
    const left = change.before ? `a/${change.path}` : '/dev/null';
    const right = change.after ? `b/${change.path}` : '/dev/null';
    let diff: string;
    try {
      const out = await run('git', ['-c', 'core.hooksPath=/dev/null', 'diff', '--no-index', '--no-textconv', '--no-ext-diff', '--no-color', '--src-prefix=', '--dst-prefix=', '--', left, right], {
        cwd: scratch,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        timeout: 30_000,
      });
      diff = out.stdout;
    } catch (err) {
      // `--no-index` exits 1 when the sides differ, which is the case worth showing
      const e = err as { code?: number; stdout?: string; stderr?: string; message: string };
      if (e.code !== 1 || typeof e.stdout !== 'string') throw new Error(`git diff: ${(e.stderr ?? e.message).trim()}`);
      diff = e.stdout;
    }
    const binary = /^Binary files .* differ$/m.test(diff);
    return { status, diff: binary ? '' : diff, additions: binary ? 0 : countLines(diff, '+'), deletions: binary ? 0 : countLines(diff, '-'), binary };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** A branch name no branch has yet: `<base>`, then `<base>-2`, `<base>-3`… */
export function freeBranch(repo: string, base: string): string {
  if (!branchExists(repo, base)) return base;
  for (let n = 2; ; n++) if (!branchExists(repo, `${base}-${n}`)) return `${base}-${n}`;
}

/** A worktree of `commit` in a new directory under `root`, on `branch` (created there) or detached */
export async function addLane(repo: string, root: string, commit: string, branch?: string): Promise<string> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(root, 'lane-'));
  try {
    harnessGit(repo, ['worktree', 'add', '--quiet', ...(branch ? ['-b', branch] : ['--detach']), dir, commit]);
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  } finally {
    worktreesChanged();
  }
  return dir;
}

export async function removeLane(repo: string, dir: string): Promise<void> {
  try {
    harnessGit(repo, ['worktree', 'remove', '--force', dir]);
  } catch {
    /* gone already, or never registered: the directory goes below */
  } finally {
    await rm(dir, { recursive: true, force: true });
    try {
      harnessGit(repo, ['worktree', 'prune']);
    } catch {
      /* nothing to prune */
    }
    worktreesChanged();
  }
}

/** Stages everything in `dir` and commits it; returns the commit */
export function commitEverything(dir: string, message: string): string {
  harnessGit(dir, ['add', '--all']);
  harnessGit(dir, [...identity(dir), 'commit', '--quiet', '--no-verify', '--allow-empty', '-m', message]);
  return harnessGit(dir, ['rev-parse', 'HEAD']);
}

export function diffStat(dir: string, from: string, to: string): string {
  return harnessGit(dir, ['diff', '--no-textconv', '--no-ext-diff', '--stat', from, to]);
}
