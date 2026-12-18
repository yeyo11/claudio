import { execFile } from 'node:child_process';
import { stripCredentials } from '../repos.ts';

/*
 * How a placed task's branch travels (docs/mesh-placement.md): through the project's own remote,
 * `origin`, under `refs/claudio/placement/<id>/`, never a branch. A clone fetches no ref there by
 * default, a host's branch list and its CI never see one, and the refs are deleted once the result
 * is back. Claudio pushes them with the person's own git credentials; no agent ever pushes.
 */

const GIT_TIMEOUT_MS = 120_000;
const PLACEMENT_ID = /^[0-9a-f-]{8,64}$/;
const SHA = /^[0-9a-f]{40,64}$/;

export const placementRef = (placementId: string, kind: 'base' | 'result'): string => {
  if (!PLACEMENT_ID.test(placementId)) throw new Error('a placement id is a UUID');
  return `refs/claudio/placement/${placementId}/${kind}`;
};

export const isPlacementId = (value: unknown): value is string => typeof value === 'string' && PLACEMENT_ID.test(value);
export const isCommit = (value: unknown): value is string => typeof value === 'string' && SHA.test(value);

/**
 * git with no terminal to ask on and no hook of the person's: a credential prompt would hang the
 * task until the timeout, and a pre-push hook (a repository's test gates) would run the whole suite
 * for a ref no one reviews.
 */
function run(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args],
      { timeout: GIT_TIMEOUT_MS, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout.trim());
        const first = `${stderr}\n${stdout}`.split('\n').map((line) => line.trim()).find(Boolean);
        reject(new Error(`git ${args[0] ?? ''}: ${first ?? err.message}`));
      },
    );
  });
}

/** `origin`'s URL without credentials; null when the checkout has none */
export async function originUrl(cwd: string): Promise<string | null> {
  try {
    const url = await run(cwd, ['remote', 'get-url', 'origin']);
    return url ? stripCredentials(url) : null;
  } catch {
    return null;
  }
}

export async function headOf(dir: string): Promise<string> {
  return run(dir, ['rev-parse', 'HEAD']);
}

/** Pushes `commit` to `ref` on origin, replacing what an earlier attempt left there */
export async function pushRef(cwd: string, commit: string, ref: string): Promise<void> {
  if (!isCommit(commit)) throw new Error('not a commit id');
  await run(cwd, ['push', '--no-verify', '--quiet', 'origin', `+${commit}:${ref}`]);
}

/** Fetches `ref` from origin into the same ref here, and answers the commit it names */
export async function fetchRef(cwd: string, ref: string): Promise<string> {
  await run(cwd, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', `+${ref}:${ref}`]);
  return run(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]);
}

/** Moves a worktree's branch forward to `commit`; refuses anything that is not a fast-forward */
export async function fastForward(worktree: string, commit: string): Promise<void> {
  if (!isCommit(commit)) throw new Error('not a commit id');
  await run(worktree, ['merge', '--ff-only', '--quiet', commit]);
}

/** Removes the refs here and on origin; what fails stays for the next clean-up, and nothing waits on it */
export async function dropRefs(cwd: string, refs: string[], remote: boolean): Promise<void> {
  for (const ref of refs) await run(cwd, ['update-ref', '-d', ref]).catch(() => undefined);
  if (remote) await run(cwd, ['push', '--no-verify', '--quiet', 'origin', ...refs.map((ref) => `:${ref}`)]).catch(() => undefined);
}

/** The commit a branch points at; null when there is no such branch */
export async function branchCommit(cwd: string, branch: string): Promise<string | null> {
  try {
    return await run(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  } catch {
    return null;
  }
}
