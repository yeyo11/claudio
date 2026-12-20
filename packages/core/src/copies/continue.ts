import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, existsSync, lstatSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import {
  displayTitle,
  isEffort,
  isRecord,
  MODEL_RE,
  PERMISSION_MODES,
  type ChatSummary,
  type DeviceContinueEarlier,
  type DeviceContinueLeftBehind,
  type DeviceContinuePlace,
  type DeviceContinuePlan,
  type DeviceContinueProject,
  type DeviceCopyChat,
  type DeviceCopyGit,
  type DeviceCopyModelTotals,
  type DeviceCopyTotals,
  type Effort,
  type PermissionMode,
} from '@claudio/shared';
import { worktreesChanged } from '../git.ts';
import { compareVersions } from '../launcher/protocol.ts';
import type { ProjectRecord } from '../projects.ts';
import { normalizeRemote } from '../repos.ts';
import { sniffMediaType } from '../uploads.ts';
import { encodeProjectId } from '../workspace.ts';
import type { CopiesContext } from './index.ts';
import { CopiesError } from './settings.ts';
import type { DeviceChatRow, DeviceContinuationRow } from './store.ts';

/*
 * Continuing a copy here (docs/plans/chats-across-devices.md, D6, D7): the plan (project, branch,
 * start commit, what was left behind), then the copy staged in the CLI's projects folder, today's fork
 * with this device's folder and the origin's totals, and the row that marks the original.
 *
 * Everything the manifest says came from another machine and is read as hostile: ids are matched to
 * their shapes, a branch name to a narrow pattern and to `git check-ref-format`, commits as
 * hexadecimal, the subpath as a relative path with no dot segment; no value of it reaches git where it
 * could be read as an option, and none reaches the agent's note unescaped. The origin's permission
 * mode, account, tools, environment and secrets are never read: the new chat runs as a new chat here.
 */

/** Marks the note Claudio adds to the person's first message, so a transcript can draw it folded */
export const CONTINUED_OPEN = '<continued-from-device>';
export const CONTINUED_CLOSE = '</continued-from-device>';

/** The fetch of the origin's branch: no prompt, no hook, and never long enough to hold the dialog */
export const CONTINUE_FETCH_TIMEOUT_MS = 30_000;
/** Every other git call reads refs and objects here */
const GIT_TIMEOUT_MS = 10_000;
/** A worktree's checkout writes the whole tree */
const WORKTREE_TIMEOUT_MS = 120_000;
/** The person's first message; the note comes on top */
const PROMPT_MAX = 100_000;
/** Upload ids attached to the first message */
const ATTACHMENTS_MAX = 20;
/** An upload's `meta.json` from another device, read only up to this size */
const META_MAX_BYTES = 64 * 1024;
/** Changed paths the note names; the dialog has the reading's fifty */
const NOTE_PATHS = 5;
/** Where new worktrees go, under the repository's top level, as the CLI's own `--worktree` puts them */
const WORKTREES_DIR = join('.claude', 'worktrees');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Narrower than git's rules on purpose: never an option, never `@{…}`, never a space or a control character */
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}$/;
/** One segment of a subpath: no dot segment, no separator, no control character */
const SEGMENT = /^(?!\.{1,2}$)[^/\\\u0000-\u001f\u007f]{1,255}$/;
const PLACES: readonly DeviceContinuePlace[] = ['worktree', 'checkout', 'folder'];
const BODY_KEYS = new Set(['prompt', 'projectId', 'place', 'folder', 'model', 'effort', 'permissionMode', 'attachments']);

const badRequest = (message: string): CopiesError => new CopiesError(400, 'copies.bad-request', message);
const noChat = (): CopiesError => new CopiesError(404, 'copies.no-chat', 'no copy of that chat is kept here');

// ---------- git ----------

/**
 * git with no terminal to ask on, no hook and no fsmonitor of the repository's, in the C locale: a
 * credential prompt would hang the dialog, and a continuation runs nobody's hooks. Every argument
 * that came from another device is checked before it gets here, and none is ever first after a flag
 * that takes a value.
 */
function git(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      ['-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
      { timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
      (error, stdout, stderr) => {
        if (!error) return resolvePromise(stdout.trim());
        const first = `${stderr}\n${stdout}`
          .split('\n')
          .map((line) => line.trim())
          .find(Boolean);
        reject(new Error(withoutCredentials(first ?? error.message)));
      },
    );
  });
}

const gitOk = (cwd: string, args: string[]): Promise<boolean> => git(cwd, args).then(() => true, () => false);
const gitRead = (cwd: string, args: string[]): Promise<string | null> => git(cwd, args).then((out) => out || null, () => null);

/** A URL's user and password, which a git error can quote, never reach the screen; cut first, so the regex runs over little */
const withoutCredentials = (text: string): string => text.slice(0, 600).replace(/\/\/[^/@\s]*@/g, '//').slice(0, 300);

async function commitOf(top: string, ref: string): Promise<string | null> {
  const sha = await gitRead(top, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return sha && SHA.test(sha) ? sha : null;
}

const isAncestor = (top: string, ancestor: string, of: string): Promise<boolean> => gitOk(top, ['merge-base', '--is-ancestor', ancestor, of]);

/** A branch name another device sent, held to the narrow pattern and to git's own rules */
async function validBranch(top: string, name: string | null): Promise<string | null> {
  if (name === null || !BRANCH.test(name) || name.includes('..') || name.endsWith('.lock') || name.endsWith('/')) return null;
  // `refs/remotes/origin/HEAD` is a symbolic ref: a forced fetch into it would move the branch it names
  if (name === 'HEAD') return null;
  // A full ref name starts with `refs/`, so git can never read it as an option
  return (await gitOk(top, ['check-ref-format', `refs/heads/${name}`])) ? name : null;
}

/** The default branch here: `origin/HEAD` when the clone knows it, else the checkout's own branch */
async function defaultBranch(top: string): Promise<{ name: string | null; tip: string | null }> {
  const symbolic = await gitRead(top, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (symbolic?.startsWith('refs/remotes/origin/')) {
    const tip = await commitOf(top, symbolic);
    if (tip) return { name: symbolic.slice('refs/remotes/origin/'.length), tip };
  }
  const name = await gitRead(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return { name, tip: await commitOf(top, 'HEAD') };
}

// ---------- what another device sent, checked ----------

/** The git reading of a manifest, with every value that could reach git or the note checked; null without one */
interface Facts {
  remote: string | null;
  /** Relative, with no dot segment; '' at the repository's top */
  subpath: string;
  branch: string | null;
  head: string | null;
  pushedHead: string | null;
  unpushed: number;
  changed: number;
  paths: string[];
  atMs: number;
}

/** The longest subpath read: deeper than any real checkout, short enough that nothing over it is slow */
const SUBPATH_MAX = 4096;

/** Trailing slashes off, without a regex: one over 100 KB of slashes would hold the event loop */
function trimSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0x2f) end -= 1;
  return text.slice(0, end);
}

function factsOf(git: DeviceCopyGit | null, nowMs: number): Facts | null {
  if (!isRecord(git)) return null;
  const count = (n: unknown): number => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? Math.min(n, 1_000_000) : 0);
  const subpath = typeof git.subpath === 'string' && git.subpath.length <= SUBPATH_MAX ? trimSlashes(git.subpath) : '';
  const safeSubpath = subpath === '' || subpath.split('/').every((segment) => SEGMENT.test(segment)) ? subpath : '';
  return {
    remote: typeof git.remote === 'string' && git.remote.length <= 2048 ? git.remote : null,
    subpath: safeSubpath,
    // Checked against git's own rules once there is a repository to ask
    branch: typeof git.branch === 'string' && BRANCH.test(git.branch) ? git.branch : null,
    head: typeof git.head === 'string' && SHA.test(git.head) ? git.head : null,
    pushedHead: typeof git.pushedHead === 'string' && SHA.test(git.pushedHead) ? git.pushedHead : null,
    unpushed: count(git.unpushed),
    changed: count(git.changed),
    paths: Array.isArray(git.paths) ? git.paths.slice(0, 50).filter((p): p is string => typeof p === 'string').map((p) => clean(p, 300)) : [],
    // A reading is never later than now: a time past what a Date holds would throw where the note prints it
    atMs: typeof git.atMs === 'number' && Number.isFinite(git.atMs) && git.atMs > 0 ? Math.min(git.atMs, nowMs) : 0,
  };
}

/** Text from another machine, made fit for one line of the note: no control character, no angle bracket that could close it */
function clean(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  return text.slice(0, max).replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim();
}

/** A string field of another device's summary; anything else reads as empty */
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The title the person reads on the origin. The name Claudio gives the CLI (`<dir>-<id prefix>`) carries
 * the origin's id, so under the new chat's id it would pass for a name somebody chose.
 */
const titleOf = (summary: ChatSummary, chatId: string): string =>
  clean(displayTitle({ id: chatId, title: text(summary.title), firstPrompt: text(summary.firstPrompt) }), 200);

/** A folder `inside` names under `root`, kept there: null when it would leave it or does not exist */
function within(root: string, inside: string): string | null {
  const at = resolve(root, inside);
  if (at !== root && !at.startsWith(`${root}${sep}`)) return null;
  try {
    const real = realpathSync(at);
    const realRoot = realpathSync(root);
    if (real !== realRoot && !real.startsWith(`${realRoot}${sep}`)) return null;
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** `''` holds everything; otherwise the subdir itself and what is under it */
const subdirHolds = (root: string, subdir: string): boolean => root === '' || subdir === root || subdir.startsWith(`${root}/`);

/** Where a continuation runs, and how to take back what making it made */
interface Placed {
  cwd: string;
  head: string | null;
  branch: string | null;
  undo: () => Promise<void>;
}

// ---------- the request ----------

interface ContinueBody {
  prompt: string;
  projectId: string | null | undefined;
  place: DeviceContinuePlace | undefined;
  folder: string | undefined;
  model: string | undefined;
  effort: Effort | undefined;
  permissionMode: PermissionMode | undefined;
  attachments: string[];
}

function parseBody(raw: unknown): ContinueBody {
  if (!isRecord(raw)) throw badRequest('the body must be a JSON object');
  for (const key of Object.keys(raw)) if (!BODY_KEYS.has(key)) throw badRequest(`unknown field '${key}'`);
  const { prompt, projectId, place, folder, model, effort, permissionMode, attachments } = raw;
  if (typeof prompt !== 'string' || !prompt.trim()) throw badRequest('prompt is required');
  if (prompt.length > PROMPT_MAX) throw badRequest('prompt is too long');
  if (projectId !== undefined && projectId !== null && typeof projectId !== 'string') throw badRequest('projectId must be a project id');
  if (place !== undefined && !(PLACES as readonly unknown[]).includes(place)) throw badRequest(`place must be one of ${PLACES.join(', ')}`);
  if (folder !== undefined && (typeof folder !== 'string' || !isAbsolute(folder))) throw badRequest('folder must be an absolute path');
  if (model !== undefined && (typeof model !== 'string' || !MODEL_RE.test(model))) throw badRequest('model is not a model id');
  if (effort !== undefined && !isEffort(effort)) throw badRequest('effort is not an effort level');
  if (permissionMode !== undefined && !(PERMISSION_MODES as readonly unknown[]).includes(permissionMode)) throw badRequest(`permissionMode must be one of ${PERMISSION_MODES.join(', ')}`);
  if (attachments !== undefined && (!Array.isArray(attachments) || attachments.length > ATTACHMENTS_MAX || !attachments.every((a) => typeof a === 'string' && UUID.test(a)))) {
    throw badRequest(`attachments must be at most ${String(ATTACHMENTS_MAX)} upload ids`);
  }
  return {
    prompt: prompt.trim(),
    projectId: projectId as string | null | undefined,
    place: place as DeviceContinuePlace | undefined,
    folder: folder as string | undefined,
    model: model as string | undefined,
    effort: effort as Effort | undefined,
    permissionMode: permissionMode as PermissionMode | undefined,
    attachments: (attachments as string[] | undefined) ?? [],
  };
}

// ---------- the plan ----------

/** A project of this device that could hold the continuation, with its repository's top level when it has one */
interface Candidate {
  record: ProjectRecord;
  /** The checkout's top level, real path; null when the project is in no repository git can read */
  top: string | null;
  /** It is a clone of the origin's repository and holds the chat's subpath */
  same: boolean;
}

/** Everything the plan and the start both need, read once */
interface Prepared {
  plan: DeviceContinuePlan;
  row: DeviceChatRow;
  entry: DeviceCopyChat;
  facts: Facts | null;
  /** The copied main transcript; null when there is none to fork */
  transcript: string | null;
  project: Candidate | null;
  self: string;
}

export interface ContinueNoteInput {
  origin: string;
  here: string;
  /** The origin's working folder, and the one here */
  was: string;
  now: string;
  place: DeviceContinuePlace;
  /** For a new worktree: the commit it starts from and the origin's branch, and whether that is the default branch's */
  startCommit: string | null;
  branch: string | null;
  fromDefault: boolean;
  /** For the working copy: its commit and branch now */
  checkoutHead: string | null;
  checkoutBranch: string | null;
  leftBehind: DeviceContinueLeftBehind;
  /** Files attached there, and where they are here */
  uploads: Array<{ name: string; path: string }>;
}

const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

/** The block Claudio adds, in English, under the person's first message (D6) */
export function continuedNote(input: ContinueNoteInput): string {
  const lines = [
    `This conversation was started on another machine (${clean(input.origin, 80)}) and goes on here, on ${clean(input.here, 80)}.`,
    `Its working directory was ${clean(input.was, 500) || 'not known'}; it is now ${clean(input.now, 500)}.`,
    'Absolute paths, running processes, background tasks and temporary files of the other machine do not exist here.',
  ];
  if (input.place === 'worktree' && input.startCommit) {
    const of = input.fromDefault ? 'the default branch, because the commits of the branch it was on are not here' : (input.branch ?? 'a detached checkout');
    lines.push(`This checkout starts at ${input.startCommit.slice(0, 7)} of ${clean(of, 200)}.`);
  } else if (input.place === 'checkout') {
    lines.push(`It runs in this machine's working copy as it is${input.checkoutHead ? `, at ${input.checkoutHead.slice(0, 7)}${input.checkoutBranch ? ` of ${clean(input.checkoutBranch, 200)}` : ''}` : ''}; its files may differ from the other machine's.`);
  } else {
    lines.push("It runs in a folder picked on this machine; its files may differ from the other machine's.");
  }
  const left = input.leftBehind;
  if (!left.known || left.atMs === null) lines.push('It is not known whether unpushed or uncommitted work stayed on the other machine.');
  else if (left.unpushed === 0 && left.changed === 0) lines.push(`Everything was pushed as of ${iso(left.atMs)}.`);
  else {
    const what = [left.unpushed ? plural(left.unpushed, 'unpushed commit', 'unpushed commits') : null, left.changed ? plural(left.changed, 'changed file', 'changed files') : null].filter(Boolean).join(' and ');
    const named = left.paths.slice(0, NOTE_PATHS).map((p) => clean(p, 200));
    const list = named.length ? ` (${named.join(', ')}${left.changed > named.length ? ', …' : ''})` : '';
    lines.push(`Left behind there as of ${iso(left.atMs)}: ${what}${list}.`, 'Do not assume those changes exist: check before building on them.');
  }
  if (input.uploads.length) lines.push(`Files attached there are here now: ${input.uploads.map((u) => `${clean(u.name, 120)} at ${clean(u.path, 500)}`).join('; ')}.`);
  return [CONTINUED_OPEN, ...lines, CONTINUED_CLOSE].join('\n');
}

export class CopyContinuer {
  /** Source chats staged now, until the CLI made its copy or the start failed: a second continuation of one waits for that */
  private readonly staging = new Set<string>();

  constructor(protected readonly ctx: CopiesContext) {}

  /** `GET /me/device-copies/:device/chats/:id/continue`: what a continuation would do; starts nothing but the branch's fetch */
  async plan(device: string, chatId: string): Promise<DeviceContinuePlan> {
    return (await this.prepare(device, chatId, {})).plan;
  }

  /** `POST /me/device-copies/:device/chats/:id/continue` (a `ContinueDeviceChatRequest`): the new chat, started */
  async start(device: string, chatId: string, raw: unknown): Promise<ChatSummary> {
    const body = parseBody(raw);
    const prepared = await this.prepare(device, chatId, body);
    const { plan } = prepared;
    if (plan.blocked) throw new CopiesError(409, plan.blocked.code, plan.blocked.message);
    const transcript = prepared.transcript;
    if (!transcript) throw new CopiesError(409, 'copies.not-copied', 'nothing of that chat is copied here');
    if (this.staging.has(chatId)) throw new CopiesError(409, 'copies.already-here', 'that chat is being continued here already');
    // Marked before anything is awaited: two "Continue" at once must not both pass the check above
    this.staging.add(chatId);
    try {
      // The source's id is a chat id another device chose: one this device already has is never shadowed
      if (this.ctx.runtime.get(chatId) || (await this.ctx.sessions.summary(chatId))) throw new CopiesError(409, 'copies.already-here', 'a chat with that id is already on this device');
      return await this.stageAndFork(prepared, body, transcript);
    } catch (error) {
      this.staging.delete(chatId);
      throw error;
    }
  }

  private async stageAndFork(prepared: Prepared, body: ContinueBody, transcript: string): Promise<ChatSummary> {
    const placed = await this.place(prepared, body);
    try {
      return await this.stageAndForkIn(prepared, body, transcript, placed);
    } catch (error) {
      // Whatever failed after the worktree and its branch were made, they go: nothing of a start that did not happen stays
      await placed.undo();
      throw error;
    }
  }

  private async stageAndForkIn(prepared: Prepared, body: ContinueBody, transcript: string, placed: Placed): Promise<ChatSummary> {
    const { plan, entry } = prepared;
    const device = plan.device.id;
    const chatId = plan.chatId;
    const cwd = placed.cwd;
    const uploads = await this.importUploads(device, entry);
    const note = continuedNote({
      origin: plan.device.name,
      here: plan.here,
      was: text(entry.summary.cwd),
      now: cwd,
      place: plan.place,
      startCommit: plan.startCommit,
      branch: plan.branch,
      fromDefault: plan.startFrom === 'default-branch',
      checkoutHead: placed.head,
      checkoutBranch: placed.branch,
      leftBehind: plan.leftBehind,
      uploads,
    });

    // The row first, as `staging`: a crash from here on leaves what the boot clears
    const id = randomUUID();
    const stagedDir = join(this.ctx.config.projectsDir, encodeProjectId(cwd));
    const stagedPath = join(stagedDir, `${chatId}.jsonl`);
    const at = new Date(this.now()).toISOString();
    this.ctx.store.putContinuation({ byDevice: prepared.self, chatId: id, sourceDevice: device, sourceChat: chatId, state: 'staging', stagedPath, at });
    // Never listed as a chat of this device while it sits in the CLI's folder
    this.ctx.sessions.hide(chatId);
    const unstage = (): void => {
      rmSync(stagedPath, { force: true });
      // The listing forgets the file before it may show the id again, whether or not a watcher saw it go
      this.ctx.sessions.invalidate(basename(stagedDir));
      this.ctx.sessions.unhide(chatId);
    };
    let made = false;
    try {
      await mkdir(stagedDir, { recursive: true, mode: 0o700 });
      // A file of that name already there is never overwritten
      await copyFile(transcript, stagedPath, constants.COPYFILE_EXCL);
      made = true;
      await chmod(stagedPath, 0o600);
      // Which file the staging made: the boot after a crash removes that one only, never one that was there before
      const staged = lstatSync(stagedPath);
      this.ctx.store.setContinuation(prepared.self, id, 'staging', stagedPath, { ino: staged.ino, size: staged.size });
    } catch (error) {
      const exists = !made && isRecord(error) && error.code === 'EEXIST';
      // A file that was there before is not this continuation's to remove
      if (made) unstage();
      else this.ctx.sessions.unhide(chatId);
      this.ctx.store.removeContinuation(prepared.self, id);
      if (exists) throw new CopiesError(409, 'copies.already-here', "a transcript with that chat's id is already in this device's projects folder");
      throw error;
    }

    const settled = (created: boolean): void => {
      unstage();
      this.staging.delete(chatId);
      if (created) this.ctx.store.setContinuation(prepared.self, id, 'started', null);
      else this.ctx.store.removeContinuation(prepared.self, id);
      this.ctx.log(created ? `copies: continued chat ${chatId} of ${device.slice(0, 12)} here as ${id}` : `copies: the CLI did not continue chat ${chatId} of ${device.slice(0, 12)}`);
    };
    try {
      return await this.ctx.chats.continueCopy(
        chatId,
        {
          prompt: `${body.prompt}\n\n${note}`,
          cwd,
          // The title becomes the CLI's `--name`: never something that starts like a flag
          title: titleOf(entry.summary, chatId).replace(/^-+\s*/, '') || chatId,
          ...(body.model !== undefined ? { model: body.model } : {}),
          ...(body.effort !== undefined ? { effort: body.effort } : {}),
          ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
          originModel: typeof entry.summary.model === 'string' && MODEL_RE.test(entry.summary.model) ? entry.summary.model : null,
          ...(body.attachments.length ? { attachments: body.attachments } : {}),
        },
        { id, device: { id: device, name: plan.device.name }, reported: totalsOf(entry), settled },
      );
    } catch (error) {
      // Refused before any process started (the cap, no slot, an unknown model): nothing of it stays; the caller undoes the place
      unstage();
      this.ctx.store.removeContinuation(prepared.self, id);
      throw error;
    }
  }

  /** At boot: what a crash left staged (a `staging` row and its file) is cleared */
  recover(): void {
    // Only this device writes `staging` rows; a pulled row is always `started`. The device id may not be known yet at boot
    for (const row of this.ctx.store.continuations({ state: 'staging' })) {
      const staged = row.stagedPath !== null && this.isStagedPath(row.stagedPath) ? row.stagedPath : null;
      // Only the file the staging made: a crash between the row and the copy leaves a path whose file was there before
      if (staged && this.isWhatWasStaged(staged, row)) rmSync(staged, { force: true });
      // The copy was made when the new session's own transcript is there; otherwise the continuation never was
      const made = staged !== null && UUID.test(row.chatId) && existsSync(join(dirname(staged), `${row.chatId}.jsonl`));
      if (made) this.ctx.store.setContinuation(row.byDevice, row.chatId, 'started', null);
      else this.ctx.store.removeContinuation(row.byDevice, row.chatId);
    }
  }

  // ---------- inside ----------

  private now(): number {
    return (this.ctx.now ?? Date.now)();
  }

  /** Whether the file at `path` is still the one the staging made: a regular file of the inode and size it recorded */
  private isWhatWasStaged(path: string, row: DeviceContinuationRow): boolean {
    if (row.stagedIno === null || row.stagedIno === undefined || row.stagedSize === null || row.stagedSize === undefined) return false;
    try {
      const info = lstatSync(path);
      return info.isFile() && info.ino === row.stagedIno && info.size === row.stagedSize;
    } catch {
      return false;
    }
  }

  /** A path this module could have staged: `<projects>/<one folder>/<uuid>.jsonl`, nothing else is ever removed */
  private isStagedPath(path: string): boolean {
    const root = resolve(this.ctx.config.projectsDir);
    const at = resolve(path);
    return at === path && dirname(dirname(at)) === root && /^[0-9a-f-]{36}\.jsonl$/.test(basename(at)) && UUID.test(basename(at, '.jsonl'));
  }

  private hereName(): string {
    return this.ctx.mesh.status.identity?.deviceName ?? hostname();
  }

  private deviceName(device: string): string {
    return this.ctx.store.pull(device)?.name ?? device.slice(0, 12);
  }

  private async prepare(device: string, chatId: string, body: Partial<ContinueBody>): Promise<Prepared> {
    // Refuses anything but a device id
    this.ctx.deviceDir(device);
    if (!UUID.test(chatId)) throw noChat();
    const self = this.ctx.self();
    if (device === self) throw new CopiesError(400, 'copies.self', "this device's own chats are not copies");
    const row = this.ctx.store.chat(device, chatId);
    if (!row || row.missingAt !== null) throw noChat();
    const entry = row.entry;
    const summary = entry.summary;
    const transcript = this.transcriptOf(device, chatId);
    const facts = factsOf(entry.git, this.now());
    const blocked = this.blocked(self, entry, row, transcript);

    const candidates = await this.candidates(facts);
    const asked = body.projectId === undefined ? undefined : body.projectId === null ? null : (this.ctx.projects.get(body.projectId) ?? 'unknown');
    if (asked === 'unknown') throw new CopiesError(404, 'copies.no-project', 'no such project on this device');
    let project: Candidate | null;
    if (asked === undefined) project = candidates[0] ?? null;
    else if (asked === null) project = null;
    else project = candidates.find((c) => c.record.id === asked.id) ?? { record: asked, top: await this.topOf(asked.path), same: false };

    const place: DeviceContinuePlace = body.place ?? (project?.same ? 'worktree' : project ? 'checkout' : 'folder');
    if (place === 'worktree' && !project?.same) throw new CopiesError(409, 'copies.no-repository', "a new worktree needs a project with the chat's repository");
    if (place === 'checkout' && !project) throw new CopiesError(409, 'copies.no-project', 'the working copy needs a project');

    // The origin's branch, fetched into this clone, and where a worktree starts
    let branch: string | null = null;
    let fetch: DeviceContinuePlan['fetch'] = null;
    let startCommit: string | null = null;
    let startFrom: DeviceContinuePlan['startFrom'] = null;
    let headPushed = false;
    let newBranch: string | null = null;
    if (project?.same && project.top) {
      const top = project.top;
      branch = await validBranch(top, facts?.branch ?? null);
      // Nothing goes to the network for a chat that cannot be continued anyway
      if (branch && !blocked) {
        fetch = await git(top, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], CONTINUE_FETCH_TIMEOUT_MS).then(
          () => ({ ok: true, error: null }),
          (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }),
        );
      }
      const remoteTip = branch ? await commitOf(top, `refs/remotes/origin/${branch}`) : null;
      const head = facts?.head ?? null;
      const pushedHead = facts?.pushedHead ?? null;
      const here = async (sha: string | null): Promise<string | null> => (sha && (await gitOk(top, ['cat-file', '-e', `${sha}^{commit}`])) ? sha : null);
      const headHere = await here(head);
      const pushedHere = await here(pushedHead);
      // The head came with the fetch: what the reading counted as unpushed was pushed since
      headPushed = headHere !== null && remoteTip !== null && (await isAncestor(top, headHere, remoteTip));
      const holdsPushed = pushedHere !== null && remoteTip !== null && (await isAncestor(top, pushedHere, remoteTip));
      const fallback = await defaultBranch(top);
      if (remoteTip && (holdsPushed || headPushed)) {
        startCommit = remoteTip;
        startFrom = 'remote-branch';
      } else if (pushedHere) {
        startCommit = pushedHere;
        startFrom = 'pushed-head';
      } else if (fallback.tip) {
        startCommit = fallback.tip;
        startFrom = 'default-branch';
      }
      if (place === 'worktree') newBranch = await this.branchName(top, chatId, branch, fallback.name);
    }

    const leftBehind: DeviceContinueLeftBehind = facts
      ? { known: facts.atMs > 0, atMs: facts.atMs > 0 ? facts.atMs : null, unpushed: headPushed ? 0 : facts.unpushed, changed: facts.changed, paths: facts.paths }
      : { known: false, atMs: null, unpushed: 0, changed: 0, paths: [] };

    const here = this.hereName();
    const names = new Map<string, string>();
    const earlier: DeviceContinueEarlier[] = this.ctx.store.continuations({ sourceDevice: device, sourceChat: chatId, state: 'started' }).map((c) => {
      const isHere = c.byDevice === self;
      if (!names.has(c.byDevice)) names.set(c.byDevice, isHere ? here : this.deviceName(c.byDevice));
      return { byDevice: c.byDevice, chatId: c.chatId, sourceDevice: c.sourceDevice, sourceChat: c.sourceChat, at: c.at, name: names.get(c.byDevice) ?? c.byDevice.slice(0, 12), here: isHere };
    });

    const originModel = typeof summary.model === 'string' && MODEL_RE.test(summary.model) ? summary.model : null;
    const model = originModel ? await this.ctx.chats.checkModel(undefined, originModel).then(() => originModel, () => null) : null;
    const localCli = await this.localCliVersion();
    const projects: DeviceContinueProject[] = candidates.map((c) => ({ id: c.record.id, name: c.record.name, path: c.record.path }));

    const plan: DeviceContinuePlan = {
      device: { id: device, name: this.deviceName(device) },
      chatId,
      title: titleOf(summary, chatId) || chatId,
      here,
      projects,
      projectId: project?.record.id ?? null,
      branch,
      fetch,
      startCommit,
      startFrom,
      place,
      newBranch,
      leftBehind,
      earlier,
      // What a new chat here starts with: the origin's mode never travels
      permissionMode: body.permissionMode ?? this.ctx.runtime.defaults.defaultPermissionMode,
      model: body.model ?? model,
      effort: body.effort ?? null,
      contextTokens: typeof summary.context?.used === 'number' ? summary.context.used : null,
      wasWorking: summary.state === 'working',
      cliNewer: typeof summary.cliVersion === 'string' && localCli !== null && /^\d+(\.\d+)*$/.test(summary.cliVersion) && compareVersions(summary.cliVersion, localCli) > 0,
      blocked,
    };
    return { plan, row, entry, facts, transcript, project, self: self ?? '' };
  }

  /** Why the chat cannot be continued now; null when it can */
  private blocked(self: string | null, entry: DeviceCopyChat, row: DeviceChatRow, transcript: string | null): DeviceContinuePlan['blocked'] {
    if (!self) return { code: 'copies.not-enrolled', message: 'this device is not enrolled in the mesh' };
    if (!this.ctx.settings.keep) return { code: 'copies.off', message: "this device does not keep my other devices' chats" };
    if (entry.offer === 'excluded' || row.copyState === 'excluded') return { code: 'copies.excluded', message: 'what this chat may do is fixed by the device that started it' };
    if (entry.offer === 'too-large' || row.copyState === 'too-large') return { code: 'copies.too-large', message: 'its transcript is too large to be copied' };
    if (!transcript) return { code: 'copies.not-copied', message: 'nothing of this chat is copied here' };
    return null;
  }

  /** The copied main transcript, a regular file with something in it; null otherwise */
  private transcriptOf(device: string, chatId: string): string | null {
    const path = this.ctx.copyPath(device, `${chatId}.jsonl`);
    try {
      const stat = lstatSync(path);
      return stat.isFile() && stat.size > 0 ? path : null;
    } catch {
      return null;
    }
  }

  /** The projects here that are clones of the origin's repository and hold its subpath, those on disk first */
  private async candidates(facts: Facts | null): Promise<Candidate[]> {
    if (!facts?.remote) return [];
    const wanted = normalizeRemote(facts.remote);
    const out: Candidate[] = [];
    for (const record of this.ctx.projects.list()) {
      if (!record.repo?.remote || normalizeRemote(record.repo.remote) !== wanted) continue;
      if (!subdirHolds(record.repo.subdir, facts.subpath)) continue;
      const top = await this.topOf(record.path);
      if (top) out.push({ record, top, same: true });
    }
    return out;
  }

  private async topOf(path: string): Promise<string | null> {
    if (!existsSync(path)) return null;
    const top = await gitRead(path, ['rev-parse', '--show-toplevel']);
    if (!top) return null;
    try {
      return realpathSync(top);
    } catch {
      return null;
    }
  }

  /**
   * The branch a new worktree takes: the origin's own name when no local branch has it and it is not
   * the default branch, so the work can be pushed to the same pull request; otherwise
   * `<branch>-continued-<4>`, the same four characters for the plan and the start.
   */
  private async branchName(top: string, chatId: string, branch: string | null, defaultName: string | null): Promise<string | null> {
    const taken = (name: string): Promise<boolean> => gitOk(top, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`]);
    if (branch && branch !== defaultName && !(await taken(branch))) return branch;
    const base = branch ?? 'continued';
    for (let i = 0; i < 16; i += 1) {
      const suffix = createHash('sha256').update(`${chatId}:${String(i)}`).digest('hex').slice(0, 4);
      const name = branch ? `${base}-continued-${suffix}` : `${base}-${suffix}`;
      if ((await validBranch(top, name)) && !(await taken(name))) return name;
    }
    return null;
  }

  /** The folder the chat runs in here, made when it is a new worktree; `undo` removes only what this made */
  private async place(prepared: Prepared, body: ContinueBody): Promise<Placed> {
    const { plan, project, facts } = prepared;
    const nothing = async (): Promise<void> => undefined;
    if (plan.place === 'folder') {
      if (!body.folder) throw badRequest('folder is required with place folder');
      let real: string;
      try {
        real = realpathSync(body.folder);
      } catch {
        throw badRequest('folder does not exist');
      }
      if (!statSync(real).isDirectory()) throw badRequest('folder is not a directory');
      // The copies and the data directory are Claudio's, never a place to work in
      const data = realpathSync(this.ctx.config.dataDir);
      if (real === data || real.startsWith(`${data}${sep}`)) throw badRequest("folder cannot be inside Claudio's data directory");
      return { cwd: real, head: null, branch: null, undo: nothing };
    }
    if (!project) throw new CopiesError(409, 'copies.no-project', 'no project to continue in');
    if (plan.place === 'checkout') {
      const top = project.top;
      // In the chat's own subfolder when this clone has it, else the project's folder
      const inSub = top && project.same && facts ? within(top, facts.subpath) : null;
      const cwd = inSub ?? within(project.record.path, '.');
      if (!cwd) throw new CopiesError(409, 'copies.no-project', "the project's folder is not on disk");
      const head = top ? await commitOf(top, 'HEAD') : null;
      const branch = top ? await gitRead(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : null;
      return { cwd, head, branch, undo: nothing };
    }
    const top = project.top;
    if (!top || !plan.startCommit || !plan.newBranch) throw new CopiesError(409, 'copies.no-start', 'there is no commit here to start a worktree from');
    const newBranch = plan.newBranch;
    const slug = newBranch.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80);
    let path = join(top, WORKTREES_DIR, slug);
    for (let i = 2; existsSync(path); i += 1) path = join(top, WORKTREES_DIR, `${slug}-${String(i)}`);
    // The path is absolute and the branch checked: neither can be read as an option
    try {
      await git(top, ['worktree', 'add', '--quiet', '-b', newBranch, path, plan.startCommit], WORKTREE_TIMEOUT_MS);
    } catch (error) {
      throw new CopiesError(409, 'copies.worktree-failed', `the worktree could not be made: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      worktreesChanged();
    }
    const real = realpathSync(path);
    const sub = facts ? within(real, facts.subpath) : null;
    return {
      cwd: sub ?? real,
      head: plan.startCommit,
      branch: newBranch,
      undo: async () => {
        await git(top, ['worktree', 'remove', '--force', path]).catch(() => undefined);
        await git(top, ['branch', '-D', newBranch]).catch(() => undefined);
        worktreesChanged();
      },
    };
  }

  /**
   * The chat's attached files other than images and PDFs (which are inside the transcript), copied
   * into this device's uploads: the note says where each one is now. One that cannot be read or is
   * over the upload limits is left out.
   */
  private async importUploads(device: string, entry: DeviceCopyChat): Promise<Array<{ name: string; path: string }>> {
    const out: Array<{ name: string; path: string }> = [];
    const payloads = entry.files.filter((f) => f.kind === 'upload' && /^uploads\/[0-9a-f-]{36}\/payload(\.[a-z0-9]{1,10})?$/.test(f.path));
    for (const file of payloads) {
      try {
        const payload = this.ctx.copyPath(device, file.path);
        const meta = this.ctx.copyPath(device, join(dirname(file.path), 'meta.json'));
        const metaInfo = lstatSync(meta);
        // Another device's metadata is a few hundred bytes: anything larger is not read, nor a name longer than a file name
        if (!lstatSync(payload).isFile() || !metaInfo.isFile() || metaInfo.size > META_MAX_BYTES) continue;
        const described: unknown = JSON.parse(readFileSync(meta, 'utf8'));
        const name = isRecord(described) && typeof described.name === 'string' && described.name.length <= 1024 ? described.name : basename(file.path);
        const bytes = readFileSync(payload);
        const type = sniffMediaType(bytes, name);
        if (type.startsWith('image/') || type === 'application/pdf') continue;
        const saved = this.ctx.uploads.save(name, bytes);
        out.push({ name: saved.name, path: saved.path });
      } catch {
        // Not copied yet, unreadable or over the limits: the transcript still names it
      }
    }
    return out;
  }

  /** The CLI version this device's newest chat ran; null when none says */
  private async localCliVersion(): Promise<string | null> {
    const listed = await this.ctx.sessions.listSessions().catch(() => []);
    const version = listed.find((s) => typeof s.cliVersion === 'string' && /^\d+(\.\d+)*$/.test(s.cliVersion))?.cliVersion;
    return version ?? null;
  }
}

/** The origin's last totals, held to their shape: a fork starts from them, so its first turn is billed only itself */
function totalsOf(entry: DeviceCopyChat): DeviceCopyTotals | null {
  const reported = entry.reported;
  if (!isRecord(reported) || typeof reported.costUsd !== 'number' || !Number.isFinite(reported.costUsd) || reported.costUsd < 0 || !Array.isArray(reported.models)) return null;
  const numeric = ['costUsd', 'contextWindow', 'inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'webSearchRequests', 'maxOutputTokens'] as const;
  const models = reported.models.filter(isRecord).flatMap((m) => {
    if (typeof m.model !== 'string' || !MODEL_RE.test(m.model.replace(/\[1m\]$/i, ''))) return [];
    const kept: DeviceCopyModelTotals = { model: m.model };
    for (const key of numeric) {
      const value = m[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) kept[key] = value;
    }
    return [kept];
  });
  return { costUsd: reported.costUsd, models };
}
