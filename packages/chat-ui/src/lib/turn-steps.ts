import type { ChatActivity, TranscriptEntry } from '@claudio/shared';
import type { Branch } from './chat-branches';
import { holdsGuardBlock, readNotices } from './chat-notice';
import { callHint, stepDuration, type StepCall, type StepPart, type TranscriptRow } from './chat-steps';
import type { ListedRow } from './relay-rows';
import { asInput, fetchUrl, lensOf, relativePath, toolHint, WEB_FETCH_AGENT, type ToolHint } from './tool-lens';

/*
 * The agent's work as steps on a timeline (docs/plans/chat-3d-steps.md §1). A second pure pass over
 * the rows `transcriptRows` already makes: it splits each run of calls into steps, gives each step a
 * kind and a state, groups rows into turns, and says which rows a finished turn folds away. Titles
 * and outcomes are data (i18n keys and counts), never strings, so the view words them and this file
 * stays free of React and i18n. Steps are built left to right with no lookahead: a step on screen
 * never splits or changes kind later, only the last one grows (§1.3).
 */

// ---------- kinds and lexicons (§1.2) ----------

/** The seven kinds of step, each drawn as its own piece. */
export const STEP_KINDS = ['understand', 'build', 'fix', 'test', 'help', 'wait', 'deliver'] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** What one call is on its own. `fix` is never a call's kind: it is a `build` step that follows a failed check. */
export type CallKind = Exclude<StepKind, 'fix'>;

/** Tools that read, search or plan. A provider's own names for the same things are added here. */
export const UNDERSTAND_TOOLS: readonly string[] = [
  'Read',
  'NotebookRead',
  'Grep',
  'Glob',
  'LS',
  'WebFetch',
  'WebSearch',
  'ToolSearch',
  'Skill',
  'TodoWrite',
  // The planning tools: several carry a write verb in their name, so they are listed rather than guessed
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'EnterPlanMode',
  'ListAgents',
  'ListPeers',
];

/** Tools that write files. */
export const BUILD_TOOLS: readonly string[] = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];

/** Tools that hand work to another agent. */
export const HELP_TOOLS: readonly string[] = ['Agent', 'Task', 'SendMessage', 'Workflow'];

/**
 * The last segment of the MCP tools that message, wake or coordinate with other agents: the mesh's,
 * and the private space between the person's own devices (`own_*`, docs/my-devices-channel.md), whose
 * `own_post` and `own_send` would otherwise read as file writes by their verb. `own_read` is a read.
 */
export const HELP_MCP_TOOLS: readonly string[] = ['mesh_send', 'mesh_post', 'mesh_wake', 'own_post', 'own_send', 'own_claim', 'own_release'];

/**
 * Tools whose call is a message written to another agent, and the last segment of the MCP ones. Its
 * card sits under the step (§1.6), and a fold never hides words sent to someone, as it never hides
 * the answer: the step stays on screen when its turn folds.
 */
export const MESSAGE_TOOLS: readonly string[] = ['SendMessage'];
export const MESSAGE_MCP_TOOLS: readonly string[] = ['mesh_send', 'own_send'];

/** Tools that stop and wait for the person. */
export const WAIT_TOOLS: readonly string[] = ['AskUserQuestion', 'ExitPlanMode'];

/** Tools that hand something over outside the chat. */
export const DELIVER_TOOLS: readonly string[] = ['PushNotification'];

/** Tools whose input is a shell command, classified by that command; `commandExecution` and `execute` are protocol kinds. */
export const COMMAND_TOOLS: readonly string[] = ['Bash', 'Monitor', 'commandExecution', 'execute'];

/** The tool kinds a provider's protocol reports instead of a tool's own name (`wire-words.ts`). */
export const PROTOCOL_KINDS: Readonly<Record<string, CallKind>> = {
  read: 'understand',
  search: 'understand',
  fetch: 'understand',
  think: 'understand',
  fileChange: 'build',
  edit: 'build',
  delete: 'build',
  move: 'build',
};

/** Programs that only read. A command is read-only when every one of its commands starts with one. */
export const READ_ONLY_COMMANDS: readonly string[] = ['cat', 'head', 'tail', 'less', 'ls', 'tree', 'find', 'grep', 'rg', 'wc', 'stat', 'file', 'du', 'df', 'pwd', 'which', 'echo', 'jq'];

/** `git` subcommands that only read. */
export const READ_ONLY_GIT: readonly string[] = ['log', 'show', 'diff', 'status', 'blame', 'branch', 'rev-parse'];

/**
 * Words that make a command a check. A word is matched whole, and a script name is split at `:`
 * (`test:unit`); `go test` and `cargo test` are matched by `test`.
 */
export const CHECK_WORDS: readonly string[] = ['test', 'spec', 'vitest', 'jest', 'pytest', 'playwright', 'e2e', 'typecheck', 'tsc', 'lint', 'eslint', 'check', 'verify'];

/**
 * Programs whose arguments are paths or text, never a check to run: `mkdir test` makes a folder and
 * `git checkout test` a branch. `test` and `[` are the shell's own condition.
 */
export const NOT_CHECK_PROGRAMS: readonly string[] = ['test', '[', 'mkdir', 'touch', 'rm', 'rmdir', 'cp', 'mv', 'ln', 'chmod', 'chown', 'git', 'sed', 'awk', 'printf'];

/** The last segment of an MCP tool that runs checks. */
export const CHECK_MCP_TOOLS: readonly string[] = ['verify', 'test', 'check'];

/** Verbs that make a tool nobody listed a `build`: one of them anywhere in its name's words. */
export const WRITE_VERBS: readonly string[] = ['create', 'update', 'write', 'delete', 'send', 'post', 'set', 'add', 'remove', 'move'];

/** What a `deliver` step handed over; its title and its turn's outcome say so. */
export type DeliverAction = 'commit' | 'push' | 'pullRequest' | 'mergeRequest' | 'notification' | 'copy';

const has = (list: readonly string[], value: string) => list.includes(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A tool name's words: `kb_add_document` → kb, add, document; `CronCreate` → cron, create. */
function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

export const hasWriteVerb = (name: string): boolean => nameWords(name).some((word) => has(WRITE_VERBS, word));

/** An MCP tool's own name, its server left out: a vendor's server is never matched by its prefix. */
export const mcpToolName = (name: string): string => name.split('__').at(-1) ?? name;

/** The call is a message to another agent: its step stays on screen when the turn folds. */
export const sendsMessage = (name: string | null): boolean =>
  name !== null && (has(MESSAGE_TOOLS, name) || (name.startsWith('mcp__') && has(MESSAGE_MCP_TOOLS, mcpToolName(name))));

// ---------- shell commands ----------

/** A file a command sends its output to with `>` (`append` for `>>`), as written. */
export interface RedirectTarget {
  path: string;
  append: boolean;
}

/** One simple command of a shell line: its words, whether it writes a file through `>`, and which. */
export interface CommandSegment {
  words: string[];
  writes: boolean;
  /** Where its output goes; `/dev/*` is left out, since nothing is written there */
  targets: RedirectTarget[];
}

/**
 * The simple commands of a shell line, split at `&&`, `||`, `;`, `|`, `&`, new lines and subshells,
 * with quotes removed. Here-document bodies are skipped, since they are text and not commands.
 * A rough reading on purpose: it only has to tell reading, checking, building and delivering apart.
 */
export function commandSegments(command: string): CommandSegment[] {
  const segments: CommandSegment[] = [];
  let words: string[] = [];
  let word = '';
  let started = false;
  let writes = false;
  let targets: RedirectTarget[] = [];
  let append = false;
  let target: 'write' | 'read' | 'heredoc' | null = null;
  const heredocs: string[] = [];
  const endWord = () => {
    if (!started) return;
    if (target === 'write') {
      if (!word.startsWith('/dev/')) {
        writes = true;
        targets.push({ path: word, append });
      }
    } else if (target === 'heredoc') heredocs.push(word);
    else if (target === null) words.push(word);
    target = null;
    word = '';
    started = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0) segments.push({ words, writes, targets });
    words = [];
    writes = false;
    targets = [];
  };
  /** Reads a redirection's operator from `at` (its first `>`) and returns where its target starts. */
  const redirect = (at: number): number => {
    append = command[at + 1] === '>';
    let i = at + (append ? 2 : 1);
    if (command[i] === '&') {
      i++;
      while (i < command.length && /[\d-]/.test(command[i] as string)) i++;
    } else target = 'write';
    return i;
  };
  let i = 0;
  while (i < command.length) {
    const ch = command[i] as string;
    const next = command[i + 1];
    if (ch === "'") {
      const close = command.indexOf("'", i + 1);
      const end = close === -1 ? command.length : close;
      word += command.slice(i + 1, end);
      started = true;
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === '\\' && i + 1 < command.length) i++;
        word += command[i];
        i++;
      }
      started = true;
      i++;
      continue;
    }
    if (ch === '\\') {
      if (next !== undefined && next !== '\n') {
        word += next;
        started = true;
      }
      i += 2;
      continue;
    }
    if (ch === '\n') {
      endSegment();
      i++;
      // A here-document's body runs to the line that is its delimiter
      while (heredocs.length > 0 && i < command.length) {
        const lineEnd = command.indexOf('\n', i);
        const line = command.slice(i, lineEnd === -1 ? command.length : lineEnd);
        i = lineEnd === -1 ? command.length : lineEnd + 1;
        if (line.trim() === heredocs[0]) heredocs.shift();
      }
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      endWord();
      i++;
      continue;
    }
    if (ch === ';' || ch === '(' || ch === ')' || ch === '`' || ch === '{' || ch === '}') {
      endSegment();
      i++;
      continue;
    }
    if (ch === '&' && next === '>') {
      // `&>` sends both streams to a file: a redirection, not the end of a command
      endWord();
      i = redirect(i + 1);
      continue;
    }
    if (ch === '&' || ch === '|') {
      endSegment();
      i += next === ch ? 2 : 1;
      continue;
    }
    if (ch === '>') {
      // `2>` names a descriptor, not a word
      if (started && /^\d+$/.test(word)) {
        word = '';
        started = false;
      } else endWord();
      i = redirect(i);
      continue;
    }
    if (ch === '<') {
      endWord();
      if (next === '<') {
        if (command[i + 2] === '<') {
          i += 3;
          continue;
        }
        i += command[i + 2] === '-' ? 3 : 2;
        target = 'heredoc';
      } else {
        i++;
        target = 'read';
      }
      continue;
    }
    word += ch;
    started = true;
    i++;
  }
  endSegment();
  return segments;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A command's words without what only sets it up: `VAR=1`, `env`, `time`. */
function programWords(words: readonly string[]): string[] {
  let i = 0;
  for (;;) {
    const word = words[i];
    if (word === undefined) break;
    if (ASSIGNMENT.test(word)) i++;
    else if (word === 'env' || word === 'time') {
      i++;
      while (words[i]?.startsWith('-')) i++;
    } else break;
  }
  return words.slice(i);
}

/** `git -C dir log` → `log`. */
function gitSubcommand(words: readonly string[]): string | null {
  for (let i = 1; i < words.length; i++) {
    const word = words[i] as string;
    if (word === '-C' || word === '-c') i++;
    else if (!word.startsWith('-')) return word;
  }
  return null;
}

/** Asking a program what it is (`node --version`) or what it would do (`--dry-run`) changes nothing. */
export const ASKING_FLAGS: readonly string[] = ['--version', '-V', '--help'];
export const DRY_RUN_FLAG = '--dry-run';

function isReadOnly(segment: CommandSegment): boolean {
  if (segment.writes) return false;
  const [program, ...args] = segment.words;
  if (program === undefined) return true;
  if ((args.length === 1 && has(ASKING_FLAGS, args[0] as string)) || args.includes(DRY_RUN_FLAG)) return true;
  if (program === 'find') return !args.some((arg) => arg === '-delete' || arg.startsWith('-exec') || arg.startsWith('-ok'));
  if (program === 'sed') return args.includes('-n') && !args.some((arg) => arg.startsWith('-i'));
  if (program === 'git') {
    const sub = gitSubcommand(segment.words);
    return sub !== null && has(READ_ONLY_GIT, sub);
  }
  return has(READ_ONLY_COMMANDS, program);
}

function isCheck(segment: CommandSegment): boolean {
  const program = segment.words[0];
  if (program === undefined || has(NOT_CHECK_PROGRAMS, program) || isReadOnly(segment)) return false;
  return segment.words.some((word) =>
    word
      .replace(/^-+/, '')
      .split(':')
      .some((piece) => has(CHECK_WORDS, piece)),
  );
}

/** A path made absolute against `cwd`, with `.` and `..` worked out. */
function resolvePath(path: string, cwd: string): string {
  const parts: string[] = [];
  for (const part of `${path.startsWith('/') ? '' : `${cwd}/`}${path}`.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/** Whether `path` lands outside the chat's folder: a home path always does; anything else needs the folder to know. */
function outsideFolder(path: string, cwd: string | null | undefined): boolean {
  if (path.startsWith('~') || path.startsWith('$HOME')) return true;
  if (!cwd) return false;
  const root = resolvePath('.', cwd);
  const resolved = resolvePath(path, cwd);
  return resolved !== root && !resolved.startsWith(root === '/' ? '/' : `${root}/`);
}

/** Where a `cp` or `mv` puts its files: `-t dir`, or its last argument. */
function copyDestination(args: readonly string[]): string | null {
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '-t' || arg === '--target-directory') return args[i + 1] ?? null;
    if (arg.startsWith('--target-directory=')) return arg.slice('--target-directory='.length);
    if (!arg.startsWith('-')) operands.push(arg);
  }
  return operands.length >= 2 ? (operands.at(-1) ?? null) : null;
}

function deliverOf(words: readonly string[], cwd: string | null | undefined): DeliverAction | null {
  const [program, first, second] = words;
  if (words.includes(DRY_RUN_FLAG)) return null;
  if (program === 'git') {
    const sub = gitSubcommand(words);
    return sub === 'commit' ? 'commit' : sub === 'push' ? 'push' : null;
  }
  if (program === 'gh' && first === 'pr' && second === 'create') return 'pullRequest';
  if (program === 'glab' && first === 'mr' && second === 'create') return 'mergeRequest';
  if (program === 'cp' || program === 'mv') {
    const destination = copyDestination(words.slice(1));
    return destination !== null && outsideFolder(destination, cwd) ? 'copy' : null;
  }
  return null;
}

/** What a shell command hands over, read from its last command that delivers; null when it delivers nothing. */
export function commandDelivery(command: string, cwd?: string | null): DeliverAction | null {
  let found: DeliverAction | null = null;
  for (const segment of commandSegments(command)) found = deliverOf(programWords(segment.words), cwd) ?? found;
  return found;
}

/** A file a call wrote: `whole` when it was written from nothing (`Write`, `>`, `tee`, `cp`), not changed in place. */
export interface FileWrite {
  /** Absolute when the chat's folder is known, as written otherwise */
  path: string;
  whole: boolean;
}

/** Folders whose files are scratch, never the work: a write there is not counted. */
const SCRATCH = ['/tmp/', '/var/tmp/', '/dev/'];

/** The operands of `sed -i`: the files it edits in place, after its script unless `-e` or `-f` gave one. */
function sedFiles(args: readonly string[]): string[] | null {
  let inPlace = false;
  let script = false;
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '-e' || arg === '-f' || arg === '--expression' || arg === '--file') {
      script = true;
      i++;
    } else if (arg.startsWith('--expression=') || arg.startsWith('--file=')) script = true;
    else if (arg === '--in-place' || arg.startsWith('--in-place=') || /^-[a-zA-Z]*i/.test(arg)) inPlace = true;
    else if (!arg.startsWith('-')) operands.push(arg);
  }
  if (!inPlace) return null;
  return script ? operands : operands.slice(1);
}

/** The files one simple command writes, as written in it: redirections, `tee`, `cp`/`mv`, `sed -i`, `touch`. */
function segmentWrites(segment: CommandSegment): Array<{ path: string; whole: boolean }> {
  const out = segment.targets.map((target) => ({ path: target.path, whole: !target.append }));
  const [program, ...args] = segment.words;
  if (program === 'tee') {
    const append = args.includes('-a') || args.includes('--append');
    for (const arg of args) if (!arg.startsWith('-')) out.push({ path: arg, whole: !append });
  } else if (program === 'cp' || program === 'mv') {
    const destination = copyDestination(args);
    if (destination !== null) out.push({ path: destination, whole: true });
  } else if (program === 'sed') {
    for (const path of sedFiles(args) ?? []) out.push({ path, whole: false });
  } else if (program === 'touch') {
    // `touch` may only stamp a file that was there: changed, never claimed as created
    for (const arg of args) if (!arg.startsWith('-')) out.push({ path: arg, whole: false });
  }
  return out;
}

/**
 * The files of the chat's folder a shell command writes (docs/plans/chat-3d-steps.md §1.2): through
 * `>`/`>>` (a here-document into a file included), `tee`, `cp`/`mv` into the folder, `sed -i` and
 * `touch`, with `cd` inside the command followed. Conservative: a path the text cannot settle (a
 * variable, a glob, a `cd` to one), a scratch folder and anything outside the chat's folder are not
 * counted. A file written twice is listed once, whole if its first write was.
 */
export function commandWrites(command: string, cwd?: string | null): FileWrite[] {
  const found = new Map<string, FileWrite>();
  let dir: string | null = cwd ? resolvePath('.', cwd) : null;
  let lost = false;
  for (const raw of commandSegments(command)) {
    const segment = { ...raw, words: programWords(raw.words) };
    const [program, where] = segment.words;
    if (program === 'cd' || program === 'pushd') {
      if (where === undefined || where === '-' || /[$`*?~]/.test(where)) lost = true;
      else if (dir !== null) dir = resolvePath(where, dir);
      else if (!where.startsWith('/')) lost = true;
      else dir = resolvePath(where, '/');
      continue;
    }
    for (const write of segmentWrites(segment)) {
      const { path } = write;
      if (!path || /[$`*?{}]/.test(path) || path.startsWith('~')) continue;
      const absolute = path.startsWith('/');
      if (!absolute && lost) continue;
      const resolved = absolute ? resolvePath(path, '/') : dir !== null ? resolvePath(path, dir) : path;
      if (SCRATCH.some((folder) => `${resolved}/`.startsWith(folder))) continue;
      if (cwd && outsideFolder(resolved, cwd)) continue;
      if (!found.has(resolved)) found.set(resolved, { path: resolved, whole: write.whole });
    }
  }
  return [...found.values()];
}

/**
 * What a shell command is: one that delivers, then one that runs a check, then one where every
 * command only reads; anything else builds. `cd` moves and decides nothing. A command that writes
 * files and runs a check (`cat > a.test.ts <<E … E; node --test`) is a check by its main effect: its
 * exit status is the check's, so the step's state and the `fix` that may follow read it. The files
 * it wrote stay on its call (`StepCallInfo.writes`), and its title and its turn's outcome count them.
 */
export function commandKind(command: string, cwd?: string | null): Exclude<CallKind, 'help' | 'wait'> {
  const segments = commandSegments(command)
    .map((segment) => ({ ...segment, words: programWords(segment.words) }))
    .filter((segment) => segment.words.length > 0 && segment.words[0] !== 'cd' && segment.words[0] !== 'pushd' && segment.words[0] !== 'popd');
  if (segments.some((segment) => deliverOf(segment.words, cwd) !== null)) return 'deliver';
  if (segments.some(isCheck)) return 'test';
  if (segments.length > 0 && segments.every(isReadOnly)) return 'understand';
  return 'build';
}

/** The command a command tool ran; a protocol may send it as a list of words. */
export function commandOf(input: unknown): string {
  const command = asInput(input).command;
  if (Array.isArray(command)) return command.filter((word): word is string => typeof word === 'string').join(' ');
  return str(command);
}

const isWebFetchDelegation = (name: string, input: unknown) => (name === 'Agent' || name === 'Task') && asInput(input).subagent_type === WEB_FETCH_AGENT;

/**
 * What one call is, by the table of §1.2. A tool nobody listed reads as `understand` unless its name
 * has a write verb, and is never taken for a check or a delivery it may not be (§7.3).
 */
export function callKind(name: string | null, input: unknown, cwd?: string | null): CallKind {
  if (name === null) return 'understand';
  if (has(WAIT_TOOLS, name)) return 'wait';
  // The CLI fetches pages through a subagent: still a fetch (`tool-lens.ts`)
  if (isWebFetchDelegation(name, input)) return 'understand';
  if (has(HELP_TOOLS, name)) return 'help';
  if (has(DELIVER_TOOLS, name)) return 'deliver';
  if (has(COMMAND_TOOLS, name)) return commandKind(commandOf(input), cwd);
  if (has(BUILD_TOOLS, name)) return 'build';
  if (has(UNDERSTAND_TOOLS, name)) return 'understand';
  const protocol = PROTOCOL_KINDS[name];
  if (protocol) return protocol;
  if (name.startsWith('mcp__')) {
    const own = mcpToolName(name);
    if (has(HELP_MCP_TOOLS, own)) return 'help';
    if (has(CHECK_MCP_TOOLS, own)) return 'test';
    return hasWriteVerb(own) ? 'build' : 'understand';
  }
  return hasWriteVerb(name) ? 'build' : 'understand';
}

/** What a delivering call handed over, or null for a call that delivers nothing. */
export function callDelivery(name: string | null, input: unknown, cwd?: string | null): DeliverAction | null {
  if (name === null) return null;
  if (has(DELIVER_TOOLS, name)) return 'notification';
  if (has(COMMAND_TOOLS, name)) return commandDelivery(commandOf(input), cwd);
  return null;
}

/** The files a call writes, by its tool or its command; paths absolute against the chat's folder when it is known. */
export function callWrites(name: string | null, input: unknown, cwd?: string | null): FileWrite[] {
  if (name === null) return [];
  if (has(COMMAND_TOOLS, name)) return commandWrites(commandOf(input), cwd);
  if (!has(BUILD_TOOLS, name) && PROTOCOL_KINDS[name] !== 'build') return [];
  const path = pathOf(input);
  if (!path) return [];
  return [{ path: cwd && !path.startsWith('/') ? resolvePath(path, cwd) : path, whole: name === 'Write' }];
}

/**
 * The files a finished call did write. A tool that failed wrote nothing; a command that failed did
 * write when it is a check, since the failure is the check's (a test that fails after its files are
 * written), and is taken to have failed at its writing otherwise.
 */
export function wroteFiles(info: Pick<StepCallInfo, 'call' | 'kind' | 'writes'>): FileWrite[] {
  const result = info.call.result;
  if (result === null || info.writes.length === 0) return [];
  if (!result.isError) return info.writes;
  return info.call.name !== null && has(COMMAND_TOOLS, info.call.name) && info.kind === 'test' ? info.writes : [];
}

/**
 * The kind of a branch in the bar over the composer (§1.7): a workflow helps, a background command
 * is what its command is, and a subagent is what its current activity is. A waiting subagent shows
 * the `wait` piece. The activity's target is a short label, a command's description when it has
 * one, so a subagent's command is read from what that label says.
 */
export function activityKind(activity: Pick<ChatActivity, 'kind' | 'tool' | 'target'> | null, cwd?: string | null): CallKind {
  if (!activity) return 'understand';
  if (activity.kind === 'waiting') return 'wait';
  if (activity.kind !== 'tool' || !activity.tool) return 'understand';
  const input = has(COMMAND_TOOLS, activity.tool) ? { command: activity.target ?? '' } : {};
  return callKind(activity.tool, input, cwd);
}

export function branchKind(branch: Pick<Branch, 'kind' | 'status' | 'activity' | 'command'>, cwd?: string | null): CallKind {
  if (branch.kind === 'workflow') return 'help';
  if (branch.kind === 'task') return branch.command ? commandKind(branch.command, cwd) : 'build';
  if (branch.status === 'waiting') return 'wait';
  return activityKind(branch.activity, cwd);
}

// ---------- the model ----------

/**
 * A step's state. `waiting` is the live step held by a permission prompt; `interrupted`, a step with
 * a call that never came back in a chat that is no longer on it.
 */
export type StepState = 'live' | 'waiting' | 'done' | 'failed' | 'interrupted';

/** The state a piece is drawn in (`StepPiece`): lit, waiting, a check's dial, or still graphite. */
export type PieceState = 'live' | 'wait' | 'ok' | 'bad' | 'still';

export interface StepPiece {
  kind: StepKind;
  state: PieceState;
}

/** What a title counts, by noun. `pdfs` and `images` come from the media a read gave back. */
export const STEP_NOUNS = ['files', 'images', 'pdfs', 'searches', 'pages', 'commands', 'agents', 'checks', 'workflows', 'tools'] as const;
export type StepNoun = (typeof STEP_NOUNS)[number];

export interface NounCount {
  noun: StepNoun;
  count: number;
}

const TITLE_STATES = ['live', 'done', 'failed', 'interrupted'] as const;
export type TitleState = (typeof TITLE_STATES)[number];

/** `steps.<kind>.<state>`, and the one title of a step held by a permission prompt. */
export type StepTitleKey = `steps.${StepKind}.${TitleState}` | 'steps.permission';

/** Every title key, for the locale files to hold each one. */
export const STEP_TITLE_KEYS: readonly StepTitleKey[] = [...STEP_KINDS.flatMap((kind) => TITLE_STATES.map((state): StepTitleKey => `steps.${kind}.${state}`)), 'steps.permission'];

/**
 * A step's title as data, for the view to word with i18next (§1.5). One target is named, as the tool
 * row names it (`target`); several are counted by noun (`counts`, in the order first seen). Only the
 * calls of the step's own kind are counted: a file read while building is part of the building.
 */
export interface StepTitle {
  key: StepTitleKey;
  /** The one thing the step was pointed at, null when there were several */
  target: ToolHint | null;
  counts: NounCount[];
  /** A `test` step's runs of checks; null for any other kind */
  runs: number | null;
  /** A `deliver` step's last hand-over; null for any other kind */
  deliver: DeliverAction | null;
  /**
   * How the files it counts were written: `whole` when every one was written from nothing (`Write`,
   * a shell `>`), `edit` when one was changed in place; null when it counts no written file
   */
  writes: 'whole' | 'edit' | null;
}

export interface StepFacts {
  /** From the step's first entry to its last, null when the transcript has no times */
  durationMs: number | null;
  calls: number;
  /** Calls that came back as errors; the view says it when the step itself did not fail */
  failedCalls: number;
}

/** One call of a step, with what it is alone and when it ran. */
export interface StepCallInfo {
  call: StepCall;
  kind: CallKind;
  /** The files of the chat's folder it writes, whatever its kind (`callWrites`); `wroteFiles` says which it did */
  writes: FileWrite[];
  /** The time of the entry that made the call, and of the one its result came in */
  at: string | null;
  endedAt: string | null;
}

/** A step: one row of the list, drawn as a piece beside its title. */
export interface StepRow {
  kind: 'turn-step';
  /** The transcript row's key and the step's first call: stable while the step grows */
  key: string;
  /** The key of the turn it belongs to */
  turn: string;
  /** Which stretch of its turn between two messages that stay on screen; the timeline's line breaks between them */
  segment: number;
  stepKind: StepKind;
  state: StepState;
  /** Calls and thinking, in order: what the opened step draws, as `StepView` does */
  parts: StepPart[];
  calls: StepCallInfo[];
  /** Every entry one of its blocks came from: a search hit in any of them points at this step */
  entries: TranscriptEntry[];
  startedAt: string | null;
  endedAt: string | null;
  isSidechain: boolean;
  /** The guard blocked one of its calls: the step opens by itself */
  blocked: boolean;
  title: StepTitle;
  facts: StepFacts;
  /** The call the live sub-line names: the last one still out, or the last one */
  current: StepCall | null;
  /** The transcript row it was cut from, for what still reads a whole row (branch cards, sent messages) */
  source: Extract<TranscriptRow, { kind: 'step' }>;
}

/** Short prose between two steps, drawn as a muted line in the timeline; still the entry's own view. */
export interface SayRow {
  kind: 'turn-say';
  key: string;
  turn: string;
  entry: TranscriptEntry;
}

/** Results whose calls are on a page not read yet: plain rows, with no piece (§1.3, rule 6). */
export interface LoneRow {
  kind: 'turn-lone';
  key: string;
  turn: string;
  parts: StepPart[];
  entries: TranscriptEntry[];
}

/** The one line a finished turn folds into; present whether the turn is folded or open. */
export interface FoldRow {
  kind: 'turn-fold';
  key: string;
  turn: Turn;
}

/** The rows the steps view lists. Rows nobody folds or splits pass through as `transcriptRows` and `withRelays` made them. */
export type StepsRow = StepRow | SayRow | LoneRow | FoldRow | Exclude<ListedRow, { kind: 'step' }>;

/**
 * What a finished turn achieved, the first rule that applies (§1.4): never its first or smallest
 * step. Counts may be 0. `checks` is true when what it made was then checked and the checks pass,
 * which the fold says after it ("Created 2 files · checks pass").
 */
export type TurnOutcome =
  | { key: 'steps.outcome.failedCheck' }
  | { key: 'steps.outcome.created'; count: number; checks: boolean }
  | { key: 'steps.outcome.changed'; count: number; checks: boolean }
  | { key: 'steps.outcome.delivered'; deliver: DeliverAction; checks: boolean }
  | { key: 'steps.outcome.fixed'; checks: boolean }
  | { key: 'steps.outcome.checked' }
  | { key: 'steps.outcome.delegated'; count: number }
  | { key: 'steps.outcome.lookedInto'; count: number };

export const OUTCOME_KEYS: readonly TurnOutcome['key'][] = [
  'steps.outcome.failedCheck',
  'steps.outcome.created',
  'steps.outcome.changed',
  'steps.outcome.delivered',
  'steps.outcome.fixed',
  'steps.outcome.checked',
  'steps.outcome.delegated',
  'steps.outcome.lookedInto',
];

/** A maximal run of rows the agent wrote: its steps, its thinking and its prose. */
export interface Turn {
  /** The key of its first row */
  key: string;
  isSidechain: boolean;
  /** The chat is on it now */
  live: boolean;
  /** It began on a page not read yet: no summary and no fold, since its counts would be a guess */
  partial: boolean;
  steps: number;
  stepKeys: string[];
  /** The keys of all its rows, in order, its fold row left out */
  rows: string[];
  /** The rows a fold leaves out: steps, narration, thinking and lone results. Prose that is not narration, and a step that sent a message, always stay */
  hidden: string[];
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  /** Its last step's piece, drawn still in the fold */
  last: StepPiece | null;
  outcome: TurnOutcome | null;
  /** Its last check failed */
  failed: boolean;
  /** A call never came back, or the person interrupted it */
  interrupted: boolean;
  /** The guard blocked one of its calls */
  blocked: boolean;
  /** It has a fold row: finished, with steps, whole, with something to fold, and neither failed nor interrupted (the owner's Q2) */
  foldable: boolean;
  /** Folded until the person opens it; a blocked turn starts open */
  foldedByDefault: boolean;
}

export interface StepsModel {
  /** Every row, fold rows included and nothing left out; `visibleRows` applies the folds */
  rows: StepsRow[];
  turns: Turn[];
}

export interface StepsContext {
  /** The chat is working: its last row is being worked on */
  working: boolean;
  /** The calls a permission prompt holds (`toolUseId`s) */
  waiting?: ReadonlySet<string>;
  /** The chat's folder: paths are named relative to it, and a copy out of it delivers */
  cwd?: string | null;
  /** The page starts after the transcript does: the first turn may have begun on a page not read yet */
  earlier?: boolean;
  /** The model of the previous call, whose unchanged rows and turns are returned by identity */
  previous?: StepsModel;
}

/** A message is narration when it is this short, one paragraph, and no list, code, table or heading. */
export const NARRATION_MAX_CHARS = 280;

const textOf = (entry: TranscriptEntry): string =>
  entry.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n\n')
    .trim();

const isProse = (entry: TranscriptEntry): boolean => entry.blocks.some((block) => block.type !== 'thinking' && (block.type !== 'text' || block.text.trim() !== ''));

/** Whether an agent's message is short enough to read as a line between two steps. */
export function isNarration(entry: TranscriptEntry): boolean {
  if (entry.blocks.some((block) => block.type !== 'text' && block.type !== 'thinking')) return false;
  const text = textOf(entry);
  if (!text || text.length > NARRATION_MAX_CHARS) return false;
  if (/\n\s*\n/.test(text) || text.includes('```')) return false;
  return !text.split('\n').some((line) => /^\s*([-*+]\s|\d+[.)]\s|#|\||>|\s{4})/.test(line));
}

/** The piece a step is drawn with. */
export function pieceOf(step: Pick<StepRow, 'stepKind' | 'state'>): StepPiece {
  const state: PieceState =
    step.state === 'live' ? 'live' : step.state === 'waiting' ? 'wait' : step.state === 'failed' ? 'bad' : step.state === 'done' && step.stepKind === 'test' ? 'ok' : 'still';
  return { kind: step.stepKind, state };
}

/** A step's piece as a fold draws it: never lit, since the turn is over. */
function stillPiece(step: Pick<StepRow, 'stepKind' | 'state'>): StepPiece {
  const piece = pieceOf(step);
  return piece.state === 'live' || piece.state === 'wait' ? { ...piece, state: 'still' } : piece;
}

/** What the live sub-line says, in the shape the activity strip reads (`activityVerb`, `activityTarget`). */
export function liveActivity(step: Pick<StepRow, 'state' | 'current' | 'calls'>, cwd?: string | null): ChatActivity | null {
  if (step.state !== 'live' && step.state !== 'waiting') return null;
  const current = step.current;
  if (!current || current.name === null) return null;
  const since = step.calls.find((info) => info.call === current)?.at ?? '';
  return { kind: step.state === 'waiting' ? 'waiting' : 'tool', tool: current.name, target: toolHint(current.name, current.input, cwd, callHint).text, since };
}

// ---------- titles ----------

const IMAGE_PATH = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
const PDF_PATH = /\.pdf$/i;

const pathOf = (input: unknown): string => {
  const o = asInput(input);
  return str(o.file_path) || str(o.notebook_path) || str(o.path);
};

/** What one call counts as in a title, and what makes two of them the same thing (null: every call counts). */
function nounOf(info: StepCallInfo, stepKind: StepKind): { noun: StepNoun; id: string | null } {
  const { call } = info;
  const name = call.name ?? '';
  if (stepKind === 'test') return { noun: 'checks', id: null };
  if (name === 'Workflow') return { noun: 'workflows', id: null };
  if (info.kind === 'help') {
    const o = asInput(call.input);
    const who = str(o.to) || str(o.subagent_type) || str(o.description) || str(o.recipient);
    return { noun: 'agents', id: who || call.id };
  }
  if (has(COMMAND_TOOLS, name)) return { noun: 'commands', id: null };
  switch (lensOf(call.name, call.input)) {
    case 'read': {
      const path = pathOf(call.input);
      const media = call.result?.media ?? [];
      if (media.some((item) => item.mediaType === 'application/pdf') || PDF_PATH.test(path)) return { noun: 'pdfs', id: path || call.id };
      if (media.some((item) => item.mediaType.startsWith('image/')) || IMAGE_PATH.test(path)) return { noun: 'images', id: path || call.id };
      return { noun: 'files', id: path || call.id };
    }
    case 'edit':
      return { noun: 'files', id: pathOf(call.input) || call.id };
    case 'search':
    case 'websearch':
    case 'toolsearch':
      return { noun: 'searches', id: null };
    case 'fetch':
      return { noun: 'pages', id: fetchUrl(call.input) || null };
    default:
      break;
  }
  if (PROTOCOL_KINDS[name] === 'build') return { noun: 'files', id: pathOf(call.input) || call.id };
  if (name === 'search') return { noun: 'searches', id: null };
  if (name === 'fetch') return { noun: 'pages', id: fetchUrl(call.input) || null };
  if (name === 'read') return { noun: 'files', id: pathOf(call.input) || call.id };
  return { noun: 'tools', id: null };
}

/** The calls a title speaks of: those of the step's own kind (a `fix` step's are builds). */
const ownCalls = (stepKind: StepKind, calls: readonly StepCallInfo[]): StepCallInfo[] => calls.filter((info) => info.kind === (stepKind === 'fix' ? 'build' : stepKind));

/** One thing a title counts: its noun, what makes two the same (null: each counts), how it is named, and for a written file whether it was written whole. */
interface Counted {
  noun: StepNoun;
  id: string | null;
  hint: ToolHint;
  whole?: boolean;
}

const filesWritten = (info: StepCallInfo, cwd: string | null | undefined): Counted[] =>
  wroteFiles(info).map((write) => ({ noun: 'files', id: write.path, hint: { text: relativePath(write.path, cwd) }, whole: write.whole }));

/** What one call counts as: the files it wrote when it is a write, its noun otherwise. */
function countedOf(info: StepCallInfo, stepKind: StepKind, cwd: string | null | undefined): Counted[] {
  if (stepKind !== 'test') {
    const files = filesWritten(info, cwd);
    if (files.length > 0) return files;
  }
  const { noun, id } = nounOf(info, stepKind);
  return [{ noun, id, hint: toolHint(info.call.name, info.call.input, cwd, callHint) }];
}

function titleOf(stepKind: StepKind, state: StepState, calls: readonly StepCallInfo[], cwd: string | null | undefined): StepTitle {
  const own = ownCalls(stepKind, calls);
  // A finished check that wrote files first speaks of those files, and says how the check came back
  const written = stepKind === 'test' && (state === 'done' || state === 'failed') ? own.flatMap((info) => filesWritten(info, cwd)) : [];
  const counted = written.length > 0 ? written : own.flatMap((info) => countedOf(info, stepKind, cwd));
  const seen = new Map<StepNoun, Set<string>>();
  const counts = new Map<StepNoun, number>();
  const files: Counted[] = [];
  for (const thing of counted) {
    const { noun, id } = thing;
    if (id !== null) {
      const ids = seen.get(noun) ?? new Set<string>();
      seen.set(noun, ids);
      if (ids.has(id)) continue;
      ids.add(id);
    }
    if (noun === 'files') files.push(thing);
    counts.set(noun, (counts.get(noun) ?? 0) + 1);
  }
  const first = counted[0]?.hint;
  const target = first && first.text && counted.every((thing) => thing.hint.text === first.text) ? first : null;
  let deliver: DeliverAction | null = null;
  if (stepKind === 'deliver') for (const info of own) deliver = callDelivery(info.call.name, info.call.input, cwd) ?? deliver;
  const titleState: TitleState = state === 'waiting' ? 'live' : state;
  const writes = files.some((file) => file.whole !== undefined) ? (files.every((file) => file.whole === true) ? 'whole' : 'edit') : null;
  return {
    key: state === 'waiting' ? 'steps.permission' : `steps.${stepKind}.${titleState}`,
    target,
    counts: [...counts].map(([noun, count]) => ({ noun, count })),
    runs: stepKind === 'test' ? own.length : null,
    deliver,
    writes,
  };
}

// ---------- the pass ----------

interface StepDraft {
  kind: StepKind;
  key: string;
  parts: StepPart[];
  calls: StepCallInfo[];
  entries: TranscriptEntry[];
  source: Extract<TranscriptRow, { kind: 'step' }>;
  /** Index of the input row it was cut from */
  from: number;
}

interface LoneDraft {
  key: string;
  parts: StepPart[];
  entries: TranscriptEntry[];
}

type Member = { type: 'step'; step: StepDraft } | { type: 'lone'; lone: LoneDraft } | { type: 'entry'; row: Extract<TranscriptRow, { kind: 'entry' }> };

interface TurnDraft {
  members: Member[];
  isSidechain: boolean;
  /** Index of its first input row */
  from: number;
  /** Index of its last input row */
  to: number;
  /** How the last check of the turn came back, in the order results arrived: what makes the next build a `fix` */
  lastCheck: 'passed' | 'failed' | null;
}

const addEntry = (entries: TranscriptEntry[], entry: TranscriptEntry) => {
  if (entries.at(-1) !== entry && !entries.includes(entry)) entries.push(entry);
};

/** Whether a call of `call` kind joins a step of `step` kind (§1.3, rule 2). */
function joins(step: StepKind, call: CallKind): boolean {
  if (call === 'wait' || step === 'wait') return false;
  if (call === step) return true;
  if (step === 'fix' && call === 'build') return true;
  return call === 'understand' && (step === 'build' || step === 'fix' || step === 'test');
}

/** Cuts one transcript step row into steps and lone results, block by block, in the order they came. */
function cutRow(row: Extract<TranscriptRow, { kind: 'step' }>, index: number, turn: TurnDraft, cwd: string | null | undefined): Member[] {
  const members: Member[] = [];
  const parts = row.parts;
  let k = 0;
  let step: StepDraft | null = null;
  let lone: LoneDraft | null = null;
  let leading: Array<{ part: StepPart; entry: TranscriptEntry }> = [];
  const seen = new Map<string, { step: StepDraft; info: StepCallInfo }>();
  let lones = 0;
  // Mirrors `partsOf` in chat-steps.ts, so each block finds the very part object that row holds
  for (const entry of row.entries) {
    for (const block of entry.blocks) {
      if (block.type === 'thinking') {
        if (!block.text.trim()) continue;
        const part = parts[k++];
        if (!part) continue;
        const holder = step ?? lone;
        if (holder) {
          holder.parts.push(part);
          addEntry(holder.entries, entry);
        } else leading.push({ part, entry });
      } else if (block.type === 'tool_use') {
        const part = parts[k++];
        if (!part || part.kind !== 'call') continue;
        const kind = callKind(part.name, part.input, cwd);
        if (!step || !joins(step.kind, kind)) {
          lone = null;
          step = {
            kind: kind === 'build' && turn.lastCheck === 'failed' ? 'fix' : kind,
            key: `${row.key}:${part.id}`,
            parts: [],
            calls: [],
            entries: [],
            source: row,
            from: index,
          };
          for (const lead of leading) {
            step.parts.push(lead.part);
            addEntry(step.entries, lead.entry);
          }
          leading = [];
          members.push({ type: 'step', step });
        }
        const info: StepCallInfo = { call: part, kind, writes: callWrites(part.name, part.input, cwd), at: entry.timestamp, endedAt: null };
        step.parts.push(part);
        step.calls.push(info);
        addEntry(step.entries, entry);
        seen.set(part.id, { step, info });
      } else if (block.type === 'tool_result') {
        const held = seen.get(block.toolUseId);
        if (held) {
          held.info.endedAt = entry.timestamp;
          addEntry(held.step.entries, entry);
          if (held.info.kind === 'test') turn.lastCheck = block.isError ? 'failed' : 'passed';
          continue;
        }
        const part = parts[k++];
        if (!part) continue;
        if (!lone) {
          step = null;
          lone = { key: `${row.key}:lone${lones++}`, parts: [], entries: [] };
          for (const lead of leading) {
            lone.parts.push(lead.part);
            addEntry(lone.entries, lead.entry);
          }
          leading = [];
          members.push({ type: 'lone', lone });
        }
        lone.parts.push(part);
        addEntry(lone.entries, entry);
      }
    }
  }
  return members;
}

const pendingCall = (info: StepCallInfo) => info.call.name !== null && info.call.result === null;

function stateOf(draft: StepDraft, live: boolean, inLiveTurn: boolean, waiting: ReadonlySet<string>): StepState {
  const pending = draft.calls.some(pendingCall);
  // Calls sent together may still be out in an earlier step of the turn being worked on
  if (live || (pending && inLiveTurn)) return draft.calls.some((info) => info.call.result === null && waiting.has(info.call.id)) ? 'waiting' : 'live';
  if (pending) return 'interrupted';
  const judged = draft.kind === 'test' ? draft.calls.filter((info) => info.kind === 'test') : draft.calls;
  const last = judged.filter((info) => info.call.result !== null).at(-1);
  return last?.call.result?.isError ? 'failed' : 'done';
}

function stepOf(draft: StepDraft, turn: string, segment: number, state: StepState, cwd: string | null | undefined): StepRow {
  const outstanding = draft.calls.filter(pendingCall).at(-1);
  const startedAt = draft.entries[0]?.timestamp ?? null;
  const endedAt = draft.entries.at(-1)?.timestamp ?? null;
  return {
    kind: 'turn-step',
    key: draft.key,
    turn,
    segment,
    stepKind: draft.kind,
    state,
    parts: draft.parts,
    calls: draft.calls,
    entries: draft.entries,
    startedAt,
    endedAt,
    isSidechain: draft.source.isSidechain,
    blocked: holdsGuardBlock(draft.parts),
    title: titleOf(draft.kind, state, draft.calls, cwd),
    facts: {
      durationMs: stepDuration({ startedAt, endedAt }),
      calls: draft.calls.length,
      failedCalls: draft.calls.filter((info) => info.call.result?.isError === true).length,
    },
    current: outstanding?.call ?? draft.calls.at(-1)?.call ?? null,
    source: draft.source,
  };
}

/** A path a call read, so that writing it later is a change and not a creation. */
function readPath(info: StepCallInfo, cwd: string | null | undefined): string | null {
  if (info.kind !== 'understand' || lensOf(info.call.name, info.call.input) !== 'read') return null;
  const path = pathOf(info.call.input);
  if (!path) return null;
  return cwd && !path.startsWith('/') ? resolvePath(path, cwd) : path;
}

/**
 * What a finished turn achieved (§1.4), by the first rule that applies:
 *
 * 1. its last check failed;
 * 2. it wrote files (of any step: a check that wrote its test counts): created when every one was
 *    written whole and nothing earlier on the page read or wrote it, changed otherwise;
 * 3. it delivered (a commit, a push, a pull request);
 * 4. it fixed what a check had found, without a file to count;
 * 5. its checks pass;
 * 6. it only delegated;
 * 7. it looked into things.
 *
 * Rules 2 to 4 carry whether the turn's last check passed. `touched` holds the paths earlier turns
 * read or wrote, and gains this turn's; `earlier` (the page starts after the transcript does) means
 * a path may have been there all along, so nothing is said to be created.
 */
function outcomeOf(steps: readonly StepRow[], failed: boolean, touched: Set<string>, earlier: boolean, cwd: string | null | undefined): TurnOutcome | null {
  const files = new Map<string, boolean>();
  for (const step of steps) {
    for (const info of step.calls) {
      const read = readPath(info, cwd);
      if (read !== null) touched.add(read);
      for (const write of wroteFiles(info)) {
        if (!files.has(write.path)) files.set(write.path, write.whole && !earlier && !touched.has(write.path));
        touched.add(write.path);
      }
    }
  }
  if (steps.length === 0) return null;
  if (failed) return { key: 'steps.outcome.failedCheck' };
  const lastTest = steps.filter((step) => step.stepKind === 'test').at(-1);
  const checks = lastTest?.state === 'done';
  if (files.size > 0) return { key: [...files.values()].every(Boolean) ? 'steps.outcome.created' : 'steps.outcome.changed', count: files.size, checks };
  const delivered = steps.filter((step) => step.stepKind === 'deliver').at(-1);
  if (delivered) return { key: 'steps.outcome.delivered', deliver: delivered.title.deliver ?? 'notification', checks };
  if (steps.some((step) => step.stepKind === 'fix')) return { key: 'steps.outcome.fixed', checks };
  if (checks) return { key: 'steps.outcome.checked' };
  if (steps.every((step) => step.stepKind === 'help')) {
    const agents = new Set<string>();
    for (const step of steps) for (const info of step.calls) if (info.kind === 'help') agents.add(nounOf(info, 'help').id ?? info.call.id);
    return { key: 'steps.outcome.delegated', count: agents.size };
  }
  const sources = new Set<string>();
  for (const step of steps) {
    for (const info of step.calls) {
      if (info.kind !== 'understand') continue;
      const hint = toolHint(info.call.name, info.call.input, null, callHint).text;
      sources.add(hint ? `${info.call.name ?? ''}:${hint}` : info.call.id);
    }
  }
  return { key: 'steps.outcome.lookedInto', count: sources.size };
}

/** Whether a row a person or the system wrote says the turn before it was interrupted. */
const saysInterrupted = (row: ListedRow | undefined): boolean =>
  row?.kind === 'entry' && row.entry.role === 'user' && row.entry.blocks.some((block) => block.type === 'text' && readNotices(block.text).notices.some((notice) => notice.kind === 'interrupt'));

// ---------- reuse ----------

const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item, i) => item === b[i]);
const sameCalls = (a: readonly StepCallInfo[], b: readonly StepCallInfo[]) =>
  a.length === b.length && a.every((info, i) => { const other = b[i]; return other !== undefined && info.call === other.call && info.kind === other.kind && info.at === other.at && info.endedAt === other.endedAt; });

function sameStep(a: StepRow, b: StepRow): boolean {
  return (
    a.key === b.key &&
    a.turn === b.turn &&
    a.segment === b.segment &&
    a.stepKind === b.stepKind &&
    a.state === b.state &&
    a.source === b.source &&
    a.current === b.current &&
    a.blocked === b.blocked &&
    sameList(a.parts, b.parts) &&
    sameList(a.entries, b.entries) &&
    sameCalls(a.calls, b.calls) &&
    JSON.stringify(a.title) === JSON.stringify(b.title) &&
    JSON.stringify(a.facts) === JSON.stringify(b.facts)
  );
}

function sameRow(a: StepsRow, b: StepsRow): boolean {
  if (a.kind === 'turn-step' && b.kind === 'turn-step') return sameStep(a, b);
  if (a.kind === 'turn-say' && b.kind === 'turn-say') return a.key === b.key && a.turn === b.turn && a.entry === b.entry;
  if (a.kind === 'turn-lone' && b.kind === 'turn-lone') return a.key === b.key && a.turn === b.turn && sameList(a.parts, b.parts) && sameList(a.entries, b.entries);
  if (a.kind === 'turn-fold' && b.kind === 'turn-fold') return a.key === b.key && a.turn === b.turn;
  return a === b;
}

// ---------- stepRows ----------

const isTranscriptRow = (row: ListedRow): row is TranscriptRow => row.kind === 'entry' || row.kind === 'step' || row.kind === 'compaction';
const isAgentRow = (row: ListedRow): row is Extract<TranscriptRow, { kind: 'step' | 'entry' }> =>
  row.kind === 'step' || (row.kind === 'entry' && row.entry.role === 'assistant' && !row.entry.compaction);
const sidechainOf = (row: Extract<TranscriptRow, { kind: 'step' | 'entry' }>) => (row.kind === 'step' ? row.isSidechain : row.entry.isSidechain);

/**
 * The steps view's rows (§1.3, §1.4): each run of calls cut into steps, each step in its turn, short
 * prose between steps as narration, and a fold row before each finished turn. `rows` are what
 * `withRelays(transcriptRows(entries), …)` gives. Pure and deterministic; with `ctx.previous`, every
 * row and turn that did not change is the very object it was, so streaming redraws only the last step.
 */
export function stepRows(rows: readonly ListedRow[], ctx: StepsContext): StepsModel {
  const cwd = ctx.cwd ?? null;
  const waiting = ctx.waiting ?? new Set<string>();
  // Paths read or written so far on the page: a file written after them was changed, not created
  const touched = new Set<string>();
  let lastIndex = -1;
  rows.forEach((row, i) => {
    if (isTranscriptRow(row)) lastIndex = i;
  });

  // Rows in order, each either outside any turn or a member of one
  const drafts: TurnDraft[] = [];
  const order: Array<{ turn: TurnDraft } | { row: Exclude<ListedRow, { kind: 'step' }> }> = [];
  let turn: TurnDraft | null = null;
  rows.forEach((row, i) => {
    if (!isAgentRow(row)) {
      turn = null;
      // A step row is always an agent's, so what reaches here never is one
      order.push({ row: row as Exclude<ListedRow, { kind: 'step' }> });
      return;
    }
    if (!turn || turn.isSidechain !== sidechainOf(row)) {
      turn = { members: [], isSidechain: sidechainOf(row), from: i, to: i, lastCheck: null };
      drafts.push(turn);
      order.push({ turn });
    }
    turn.to = i;
    if (row.kind === 'step') turn.members.push(...cutRow(row, i, turn, cwd));
    else turn.members.push({ type: 'entry', row });
  });

  const before = new Map<string, StepsRow>();
  const beforeTurns = new Map<string, Turn>();
  for (const row of ctx.previous?.rows ?? []) before.set(row.key, row);
  for (const old of ctx.previous?.turns ?? []) beforeTurns.set(old.key, old);
  const keep = <T extends StepsRow>(row: T): T => {
    const old = before.get(row.key);
    return old && sameRow(old, row) ? (old as T) : row;
  };

  const out: StepsRow[] = [];
  const turns: Turn[] = [];
  for (const item of order) {
    if ('row' in item) {
      out.push(item.row);
      continue;
    }
    const draft = item.turn;
    const first = draft.members[0];
    const key = first?.type === 'step' ? first.step.key : first?.type === 'lone' ? first.lone.key : (first?.row.key ?? `turn-${draft.from}`);
    const live = ctx.working && draft.to === lastIndex;
    const lastStep = draft.members.filter((m): m is Extract<Member, { type: 'step' }> => m.type === 'step').at(-1)?.step ?? null;
    const liveStep = live && lastStep && lastStep.from === lastIndex && draft.members.at(-1)?.type === 'step' ? lastStep : null;
    const hasLone = draft.members.some((m) => m.type === 'lone');
    const partial = hasLone || (ctx.earlier === true && drafts[0] === draft && !rows.slice(0, draft.from).some(isTranscriptRow));

    // The answer is the turn's last prose; it and any prose that is not narration stay on screen and split segments
    const prose = new Set(draft.members.flatMap((m, i) => (m.type === 'entry' && isProse(m.row.entry) ? [i] : [])));
    const answer = [...prose].at(-1) ?? -1;
    // Prose that stays on screen when the turn folds: the answer, and anything too long to be narration
    const stays = new Set([...prose].filter((i) => i === answer || !isNarration((draft.members[i] as Extract<Member, { type: 'entry' }>).row.entry)));
    // Narration sits between two steps with no message that stays on screen between them: walk
    // forwards for the step before, backwards for the step after
    const afterStep: boolean[] = [];
    let open = false;
    draft.members.forEach((member, i) => {
      if (member.type === 'step') open = true;
      else if (stays.has(i)) open = false;
      afterStep[i] = open;
    });
    const says = new Set<number>();
    open = false;
    for (let i = draft.members.length - 1; i >= 0; i--) {
      const member = draft.members[i] as Member;
      if (member.type === 'step') open = true;
      else if (stays.has(i)) open = false;
      else if (prose.has(i) && open && afterStep[i]) says.add(i);
    }

    let segment = 0;
    const steps: StepRow[] = [];
    const members: StepsRow[] = [];
    const hidden: string[] = [];
    draft.members.forEach((member, i) => {
      if (member.type === 'step') {
        const state = stateOf(member.step, member.step === liveStep, live, waiting);
        const row = keep(stepOf(member.step, key, segment, state, cwd));
        steps.push(row);
        members.push(row);
        if (!row.calls.some((info) => sendsMessage(info.call.name))) hidden.push(row.key);
      } else if (member.type === 'lone') {
        const row = keep<LoneRow>({ kind: 'turn-lone', key: member.lone.key, turn: key, parts: member.lone.parts, entries: member.lone.entries });
        members.push(row);
        hidden.push(row.key);
      } else if (says.has(i)) {
        const row = keep<SayRow>({ kind: 'turn-say', key: member.row.key, turn: key, entry: member.row.entry });
        members.push(row);
        hidden.push(row.key);
      } else {
        members.push(member.row);
        // Prose that stays splits the timeline once it has steps above it
        if (prose.has(i)) segment += steps.length > 0 ? 1 : 0;
        // Thinking on its own folds with the steps around it
        else hidden.push(member.row.key);
      }
    });

    const lastTest = steps.filter((step) => step.stepKind === 'test').at(-1);
    const failed = lastTest?.state === 'failed';
    const interrupted = !live && (steps.some((step) => step.state === 'interrupted') || saysInterrupted(rows[draft.to + 1]));
    const blocked = steps.some((step) => step.blocked);
    const finalStep = steps.at(-1);
    const times = members.flatMap((row) => (row.kind === 'turn-step' ? [row.startedAt, row.endedAt] : row.kind === 'entry' ? [row.entry.timestamp] : row.kind === 'turn-say' ? [row.entry.timestamp] : row.kind === 'turn-lone' ? row.entries.map((e) => e.timestamp) : []));
    const startedAt = times.find((at): at is string => typeof at === 'string') ?? null;
    const endedAt = times.filter((at): at is string => typeof at === 'string').at(-1) ?? null;
    // A turn whose every row stays on screen (steps that only sent messages) has nothing to fold
    const foldable = !live && !partial && steps.length > 0 && hidden.length > 0 && !failed && !interrupted;
    // Every turn, a partial one too, adds the paths it touched before the next is judged
    const outcome = outcomeOf(steps, failed, touched, ctx.earlier === true, cwd);
    const fresh: Turn = {
      key,
      isSidechain: draft.isSidechain,
      live,
      partial,
      steps: steps.length,
      stepKeys: steps.map((step) => step.key),
      rows: members.map((row) => row.key),
      hidden,
      startedAt,
      endedAt,
      durationMs: stepDuration({ startedAt, endedAt }),
      last: finalStep ? stillPiece(finalStep) : null,
      outcome: partial ? null : outcome,
      failed,
      interrupted,
      blocked,
      foldable,
      foldedByDefault: foldable && !blocked,
    };
    const old = beforeTurns.get(key);
    const done = old && JSON.stringify(old) === JSON.stringify(fresh) ? old : fresh;
    turns.push(done);

    // The fold row goes where the first row it folds is, so prose that opens the turn stays above it
    const folds = new Set(hidden);
    const at = members.findIndex((row) => folds.has(row.key));
    if (foldable && at !== -1) members.splice(at, 0, keep<FoldRow>({ kind: 'turn-fold', key: `${key}:fold`, turn: done }));
    out.push(...members);
  }
  const previous = ctx.previous?.rows;
  return { rows: previous && sameList(previous, out) ? previous : out, turns: ctx.previous && sameList(ctx.previous.turns, turns) ? ctx.previous.turns : turns };
}

/**
 * The rows the list draws: a folded turn keeps its fold row, its answer, its long prose and the
 * steps that sent a message, and leaves out the rest. `open` holds the turns the person opened (`true`) or closed (`false`); a turn
 * not in it starts as `foldedByDefault` says. Nothing folded: the model's own array.
 */
export function visibleRows(model: StepsModel, open: ReadonlyMap<string, boolean>): StepsRow[] {
  const hidden = new Set<string>();
  for (const turn of model.turns) if (isFolded(turn, open)) for (const key of turn.hidden) hidden.add(key);
  return hidden.size === 0 ? model.rows : model.rows.filter((row) => !hidden.has(row.key));
}

export const isFolded = (turn: Turn, open: ReadonlyMap<string, boolean>): boolean => turn.foldable && !(open.get(turn.key) ?? !turn.foldedByDefault);

const rowHolds = (row: StepsRow, entry: TranscriptEntry): boolean => {
  switch (row.kind) {
    case 'turn-step':
    case 'turn-lone':
      return row.entries.includes(entry);
    case 'turn-say':
    case 'entry':
      return row.entry === entry;
    case 'compaction':
      return row.boundary === entry || row.summary === entry;
    default:
      return false;
  }
};

/** The row that shows `entry`, for a search hit or a `focus`. */
export function stepsRowOf(model: StepsModel, entry: TranscriptEntry): StepsRow | undefined {
  return model.rows.find((row) => rowHolds(row, entry));
}

/** The turn `entry` is in, so a search hit into a folded turn can open it first; undefined outside any turn. */
export function turnOf(model: StepsModel, entry: TranscriptEntry): Turn | undefined {
  const row = stepsRowOf(model, entry);
  return row ? model.turns.find((turn) => turn.rows.includes(row.key)) : undefined;
}

/** The latest turn with steps in it: the one the Activity panel lists. */
export const currentTurn = (model: StepsModel): Turn | undefined => model.turns.filter((turn) => turn.steps > 0).at(-1);

// ---------- the Activity panel's list (§1.8) ----------

export type CallOutcome = 'ok' | 'failed' | 'running' | 'interrupted';

export interface TurnCommand {
  id: string;
  name: string;
  /** The exact command, path, URL or query, uncut */
  literal: string;
  outcome: CallOutcome;
  at: string | null;
  endedAt: string | null;
}

/** What a call was pointed at, exactly: the command, the path, the address, the query; an MCP tool's whole input. */
export function exactTarget(name: string | null, input: unknown): string {
  if (name !== null && has(COMMAND_TOOLS, name)) return commandOf(input);
  if (name !== null && isWebFetchDelegation(name, input)) return fetchUrl(input);
  const o = asInput(input);
  for (const key of ['command', 'file_path', 'notebook_path', 'url', 'query', 'pattern', 'path', 'skill', 'subagent_type', 'description', 'prompt', 'message']) {
    const value = str(o[key]).trim();
    if (value) return value;
  }
  return Object.keys(o).length > 0 ? JSON.stringify(o) : '';
}

/** Every call of a turn under its step, in order: "This turn's commands". */
export function turnCommands(model: StepsModel, turn: Turn): Array<{ step: StepRow; calls: TurnCommand[] }> {
  const steps = model.rows.filter((row): row is StepRow => row.kind === 'turn-step' && row.turn === turn.key);
  return steps.map((step) => ({
    step,
    calls: step.calls.flatMap((info): TurnCommand[] => {
      const { call } = info;
      if (call.name === null) return [];
      const outcome: CallOutcome = call.result === null ? (step.state === 'live' || step.state === 'waiting' ? 'running' : 'interrupted') : call.result.isError ? 'failed' : 'ok';
      return [{ id: call.id, name: call.name, literal: exactTarget(call.name, call.input), outcome, at: info.at, endedAt: info.endedAt }];
    }),
  }));
}
