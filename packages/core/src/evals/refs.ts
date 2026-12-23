import { EVAL_INSTRUCTION_PATHSPECS, EVAL_LIMITS, EVAL_REF_PATTERN, isRecord, type EvalRefHarness, type EvalRefInfo } from '@claudio/shared';
import { gitRaw } from '../git.js';

/*
 * The `ref` variant's git (docs/evals.md, "Measuring a harness"): the whole tree at a ref is one arm,
 * the pin the other. Every call runs no repository code: hooks, the fsmonitor, textconv and external
 * diff drivers are off, as for every git command an eval makes.
 */

const GIT_QUIET = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** The engine's lockfile at the repository root (docs/plans/harnesses.md §2). */
export const HARNESS_LOCK_FILE = 'harnessed.lock.json';

/** A ref the pattern refuses or git cannot resolve to a commit. */
export class EvalRefError extends Error {
  constructor(
    readonly code: 'ref-invalid' | 'ref-missing',
    message: string,
  ) {
    super(message);
    this.name = 'EvalRefError';
  }
}

/** The full SHA a ref names now; refuses anything that is not a plain branch, tag or SHA. */
export function resolveRef(repo: string, ref: string): string {
  if (!EVAL_REF_PATTERN.test(ref) || ref.includes('..')) throw new EvalRefError('ref-invalid', `"${ref}" is not a branch, tag or commit name`);
  try {
    const sha = gitRaw(repo, [...GIT_QUIET, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { timeout: 10_000 }).trim();
    if (/^[0-9a-f]{40}$/.test(sha)) return sha;
  } catch {
    /* the refusal below */
  }
  throw new EvalRefError('ref-missing', `the ref ${ref} is not a commit of this repository`);
}

/** Whether `base` is an ancestor of `commit` (itself included). */
export function isAncestor(repo: string, base: string, commit: string): boolean {
  try {
    gitRaw(repo, [...GIT_QUIET, 'merge-base', '--is-ancestor', base, commit], { timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

function commitsAhead(repo: string, base: string, commit: string): number {
  try {
    return Number(gitRaw(repo, [...GIT_QUIET, 'rev-list', '--count', `${base}..${commit}`], { timeout: 30_000 }).trim()) || 0;
  } catch {
    return 0;
  }
}

/**
 * The instruction text `commit` adds over `base`: added lines in the files the CLI loads as memory
 * or rules, and an estimate of their tokens. Removed lines are not subtracted: what is measured is
 * what the agent is given to read.
 */
export function instructionsAdded(repo: string, base: string, commit: string): EvalRefInfo['instructions'] {
  const diff = gitRaw(
    repo,
    [...GIT_QUIET, 'diff', '--no-textconv', '--no-ext-diff', '--no-color', '--no-renames', '--unified=0', base, commit, '--', ...EVAL_INSTRUCTION_PATHSPECS],
    { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 },
  );
  const files = new Set<string>();
  let file: string | null = null;
  let inHunk = false;
  let lines = 0;
  let chars = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = null;
      inHunk = false;
    } else if (!inHunk && line.startsWith('+++ ')) {
      file = line.slice(4);
    } else if (line.startsWith('@@')) {
      inHunk = true;
    } else if (inHunk && line.startsWith('+') && file !== null) {
      // Inside a hunk a `+` is content, even one that reads like a header
      lines++;
      chars += line.length - 1;
      files.add(file);
    }
  }
  return { files: files.size, lines, tokens: Math.ceil(chars / EVAL_LIMITS.charsPerToken) };
}

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** The applications of the lock at `commit`; none when it has no lock or one that does not parse. */
function applicationsAt(repo: string, commit: string): EvalRefHarness[] {
  let raw: unknown;
  try {
    raw = JSON.parse(gitRaw(repo, [...GIT_QUIET, 'show', `${commit}:${HARNESS_LOCK_FILE}`], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }));
  } catch {
    return [];
  }
  const apps = isRecord(raw) && Array.isArray(raw.applications) ? raw.applications : [];
  return apps.flatMap((app): EvalRefHarness[] => {
    if (!isRecord(app)) return [];
    const id = text(app.harness);
    const version = text(app.version);
    if (!id || !version) return [];
    const source = isRecord(app.source) ? app.source : {};
    return [{ id, version, part: text(app.part) ?? 'root', target: text(app.target) ?? '.', library: text(source.library), tree: text(source.tree) }];
  });
}

const keyOf = (h: EvalRefHarness): string => JSON.stringify([h.id, h.version, h.part, h.target, h.library, h.tree]);

/** The applications the ref's lock holds that the pin's does not hold as they are: what the arm adds. */
export function harnessesAdded(repo: string, base: string, commit: string): EvalRefHarness[] {
  const before = new Set(applicationsAt(repo, base).map(keyOf));
  return applicationsAt(repo, commit).filter((h) => !before.has(keyOf(h)));
}

/** Everything a run records about its `ref` arm, read once at the start. */
export function refInfo(repo: string, name: string, commit: string, base: string): EvalRefInfo {
  return {
    name,
    commit,
    base,
    onPin: isAncestor(repo, base, commit),
    ahead: commitsAhead(repo, base, commit),
    instructions: instructionsAdded(repo, base, commit),
    harnesses: harnessesAdded(repo, base, commit),
  };
}
