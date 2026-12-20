import { execFile } from 'node:child_process';
import type { DeviceCopyGit } from '@claudio/shared';
import { stripCredentials } from '../repos.ts';

/*
 * What the origin says of each working folder while it is on (docs/plans/chats-across-devices.md,
 * D7): its repository, branch and head, what of it was pushed, and what is changed. Read with git's own
 * porcelain, never written: a reading, not a watch. Each folder at most once a minute, ten folders a
 * round, five seconds per git call; a reading stays, with its time, after its chats go quiet.
 */

/** One git call's budget: a status that takes longer is not worth holding the manifest for */
export const GIT_CALL_TIMEOUT_MS = 5_000;
/** How often one folder may be read again */
export const GIT_READ_EVERY_MS = 60_000;
/** Folders read in one round */
export const GIT_FOLDERS_PER_ROUND = 10;
/** Changed paths a reading carries */
export const GIT_PATHS = 50;

/** Runs git in a folder and answers its raw stdout; rejects when it fails or takes too long */
export type GitRunner = (cwd: string, args: string[]) => Promise<string>;

/**
 * git with no prompt, no hook, no fsmonitor, no optional lock and the C locale: a reading must never
 * wait on a credential, run the person's hooks or the repository's fsmonitor command (which `status`
 * would start), or take `index.lock` from under an agent that works there.
 */
export const runGit: GitRunner = (cwd, args) =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '--no-optional-locks', ...args],
      { timeout: GIT_CALL_TIMEOUT_MS, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

const SHA = /^[0-9a-f]{40,64}$/;

/** `git status --porcelain -z`: each entry is `XY path`, a rename or copy followed by its source path */
export function parseStatus(raw: string): { changed: number; paths: string[] } {
  const parts = raw.split('\0');
  const paths: string[] = [];
  let changed = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? '';
    if (part.length < 4) continue;
    changed += 1;
    if (paths.length < GIT_PATHS) paths.push(part.slice(3));
    // The source of a rename or a copy is the next field, not an entry of its own
    if (part[0] === 'R' || part[0] === 'C' || part[1] === 'R' || part[1] === 'C') i += 1;
  }
  return { changed, paths };
}

async function optional(run: GitRunner, cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await run(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** One folder read now; null when it is not inside a git checkout (or no longer exists) */
export async function readGitFacts(cwd: string, run: GitRunner = runGit, now: () => number = Date.now): Promise<DeviceCopyGit | null> {
  const prefix = await optional(run, cwd, ['rev-parse', '--show-prefix']);
  if (prefix === null) return null;
  const remoteUrl = await optional(run, cwd, ['remote', 'get-url', 'origin']);
  const branch = await optional(run, cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const headRead = await optional(run, cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const head = headRead && SHA.test(headRead) ? headRead : null;
  let unpushed: number | null = null;
  let pushedHead: string | null = null;
  if (head) {
    const count = await optional(run, cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
    unpushed = count !== null && /^\d+$/.test(count) ? Number(count) : null;
    if (unpushed === 0) {
      // Everything of HEAD is on a remote-tracking ref, unless there is none at all
      const any = await optional(run, cwd, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes']);
      pushedHead = any ? head : null;
    } else if (unpushed !== null) {
      // The boundary of what is not pushed: the newest commits a remote-tracking ref holds
      const boundary = await optional(run, cwd, ['rev-list', '--boundary', 'HEAD', '--not', '--remotes']);
      const first = boundary?.split('\n').find((line) => line.startsWith('-'))?.slice(1) ?? null;
      pushedHead = first && SHA.test(first) ? first : null;
    }
  }
  // Not through `optional`, which trims and would eat the leading space of a ` M` entry
  const statusRaw = await run(cwd, ['status', '--porcelain', '-z', '--untracked-files=normal']).catch(() => null);
  const { changed, paths } = statusRaw === null ? { changed: 0, paths: [] } : parseStatus(statusRaw);
  return {
    remote: remoteUrl ? stripCredentials(remoteUrl) : null,
    subpath: prefix.replace(/\/+$/, ''),
    branch: branch || null,
    head,
    pushedHead,
    unpushed,
    changed,
    paths,
    atMs: now(),
  };
}

/**
 * The last reading of every folder the manifests asked about. A folder is read again at most once a
 * minute; a round reads ten at most, the newest first; two manifests asking at once share the reading.
 */
export class GitFacts {
  private readonly readings = new Map<string, DeviceCopyGit | null>();
  private readonly readAt = new Map<string, number>();
  private readonly reading = new Map<string, Promise<void>>();

  constructor(
    private readonly run: GitRunner = runGit,
    private readonly now: () => number = Date.now,
  ) {}

  /** Reads the folders that are due, newest first as given; resolves once each has its reading */
  async refresh(cwds: readonly string[]): Promise<void> {
    const due: string[] = [];
    for (const cwd of new Set(cwds)) {
      if (due.length >= GIT_FOLDERS_PER_ROUND) break;
      const flying = this.reading.get(cwd);
      if (flying) {
        due.push(cwd);
        continue;
      }
      const at = this.readAt.get(cwd);
      if (at !== undefined && this.now() - at < GIT_READ_EVERY_MS) continue;
      due.push(cwd);
    }
    await Promise.all(due.map((cwd) => this.read(cwd)));
  }

  /** The last reading of a folder; null when there is none */
  of(cwd: string): DeviceCopyGit | null {
    return this.readings.get(cwd) ?? null;
  }

  private read(cwd: string): Promise<void> {
    const flying = this.reading.get(cwd);
    if (flying) return flying;
    this.readAt.set(cwd, this.now());
    const work = readGitFacts(cwd, this.run, this.now)
      .then(
        (facts) => {
          // A folder that went keeps its last reading: the screen says when it was made
          if (facts !== null || !this.readings.has(cwd)) this.readings.set(cwd, facts);
        },
        () => undefined,
      )
      .finally(() => this.reading.delete(cwd));
    this.reading.set(cwd, work);
    return work;
  }
}
