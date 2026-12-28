import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshRpcClient, type ProbeOutcome } from './client.ts';
import type { MeshEvent } from './protocol.ts';

/*
 * Runs the `claudio-mesh` daemon as a child process (plan §7.1, the shape the Collaborators host
 * has): finds the binary, starts it on its socket and data directory, dials it, starts it again with
 * a backoff when it dies, and stops it with the core. A daemon that keeps dying is given up; with no
 * binary the mesh is simply `unavailable`, and nothing else of the core notices. While it runs it is
 * probed, and one that stopped answering is killed and goes through the same restart.
 */

/** Where the daemon's binary is, when no setting names it */
export const MESH_BIN_ENV = 'CLAUDIO_MESH_BIN';
/** The daemon's file name, in a package and on the PATH */
export const MESH_BIN_NAME = 'claudio-mesh';

/**
 * The file the relay's access token is handed over in (`--relay-token-file`), in the daemon's
 * private data directory: written 0600 just before each start and removed once the daemon answers,
 * since it reads the file before it opens its socket. Never an argument or a variable, which every
 * process of the user (and the daemon's own children) could read.
 */
export const RELAY_TOKEN_FILE = 'relay-token';

/** Past this a Unix socket path no longer fits `sun_path` (108 bytes on Linux, 104 on macOS) */
const MAX_SOCKET_PATH = 100;
const STOP_TIMEOUT_MS = 3_000;

/*
 * The liveness probe's defaults. A healthy daemon answers the probe in well under a millisecond: it
 * takes no lock and touches no disk, it only needs one of the runtime's workers free. 5 s is
 * thousands of times that, and a miss is counted only after the core's own event loop had its turn
 * (`MeshRpcClient.probe`). A daemon is killed after three misses in a row, the first and the last
 * 30 s apart: no answer at all for at least 35 s, which one slow fsync, a swap storm or a busy
 * moment does not reach. A frozen daemon is restarted 35 to 45 s after it froze, and calls fail at
 * once from the first miss on, instead of each waiting 30 s.
 */
/** The wait between the end of one probe and the next */
export const LIVENESS_INTERVAL_MS = 10_000;
/** How long one probe waits for its answer */
export const LIVENESS_TIMEOUT_MS = 5_000;
/** Misses in a row that get the daemon killed and started again */
export const LIVENESS_FAILURES = 3;

/*
 * Kills for not answering are counted apart from crashes. The crash rule (5 restarts within 60 s)
 * never sees them: a kill comes 45 s after the start, so a daemon that froze at every start was
 * killed and started again every 46 s for hours, and the person never saw why the mesh did not work
 * (CLAUDIO-3). Three kills within 15 minutes give it up as `kept-dying`, with the notice and its
 * "Check again": two restarts were given the chance to come up, which a one-off freeze (a swap storm,
 * a slow disk) passes, and the give-up comes about 2.5 minutes after the first freeze, not never.
 * A daemon that then answered every probe for 10 minutes earned a clean count, so one that freezes
 * now and then, far apart, is still restarted each time.
 */
/** Kills for not answering, within `UNRESPONSIVE_WINDOW_MS`, that give the daemon up */
export const UNRESPONSIVE_DEATHS = 3;
export const UNRESPONSIVE_WINDOW_MS = 15 * 60_000;
/** How long a daemon answers every probe before its earlier kills are forgotten */
export const ANSWERED_RESET_MS = 10 * 60_000;

export type MeshUnavailableReason = 'no-binary' | 'vault-unsealed' | 'kept-dying' | 'unsafe-socket-dir';

export interface MeshUnavailable {
  reason: MeshUnavailableReason;
  message: string;
}

export interface MeshDeath {
  code: number | null;
  signal: string | null;
  /** The supervisor killed it: it had stopped answering */
  unresponsive: boolean;
  /** The last lines it wrote to stderr, then, for one killed for not answering, its threads' line */
  output: readonly string[];
  /** What its threads were doing just before it was killed for not answering, where `/proc` tells */
  threads?: MeshThreads;
  /** Where and why it panicked, when that is what ended it */
  panic?: MeshPanic;
}

/** The daemon's panic hook (crates/claudio-mesh/src/panic_line.rs) */
export interface MeshPanic {
  /** `<crate>/<path>`, or `<external>` for a file the daemon would not name */
  file: string;
  line: number;
  message: string;
}

/** Enough for a panic and its backtrace's first frames */
const OUTPUT_LINES = 20;

const PANIC_LINE = /^claudio-mesh panic at (\S+):(\d+): (.*)$/;

/**
 * The panic that ended the daemon. Only an abort (the shipped build) or Rust's exit code for a panic
 * counts: a debug build outlives a panicking task, and its line must not explain a later death.
 */
function panicOf(code: number | null, signal: string | null, output: readonly string[]): MeshPanic | undefined {
  if (signal !== 'SIGABRT' && code !== 101) return undefined;
  const found = output.map((line) => PANIC_LINE.exec(line)).findLast((match) => match !== null);
  return found ? { file: found[1] ?? '', line: Number(found[2]), message: found[3] ?? '' } : undefined;
}

/**
 * What the daemon's threads were doing, counted from `/proc/<pid>/task/*` (Linux; the daemon is this
 * user's child, so no privilege is needed). Read just before a daemon that stopped answering is
 * killed: every worker on a futex says a lock or a blocking call held the runtime, threads in disk
 * wait say I/O, threads on a CPU say work that never yields. Counts only, nothing the person wrote.
 */
export interface MeshThreads {
  total: number;
  /** On a CPU or ready for one (`R`) */
  running: number;
  /** Asleep in the kernel on a futex: a held mutex, a condition variable, an idle worker */
  futex: number;
  /** In uninterruptible sleep (`D`), most often disk I/O or swap */
  disk: number;
  other: number;
}

/** Counts a process's threads by what they wait on; null where `/proc` cannot tell (not Linux, the process gone) */
export function meshThreads(pid: number, proc = '/proc'): MeshThreads | null {
  let tids: string[];
  try {
    tids = readdirSync(join(proc, String(pid), 'task'));
  } catch {
    return null;
  }
  const counts: MeshThreads = { total: 0, running: 0, futex: 0, disk: 0, other: 0 };
  for (const tid of tids) {
    let state: string;
    let wchan = '';
    try {
      const stat = readFileSync(join(proc, String(pid), 'task', tid, 'stat'), 'utf8');
      // The command name is in parentheses and may hold either: the state follows the last one
      state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
    } catch {
      continue; // a thread that ended meanwhile
    }
    try {
      wchan = readFileSync(join(proc, String(pid), 'task', tid, 'wchan'), 'utf8');
    } catch {
      // Kept from a reader without ptrace access: the state alone still counts
    }
    counts.total += 1;
    if (state === 'R') counts.running += 1;
    else if (state === 'D') counts.disk += 1;
    else if (wchan.includes('futex')) counts.futex += 1;
    else counts.other += 1;
  }
  return counts.total > 0 ? counts : null;
}

export interface MeshSupervisorListener {
  /** A daemon is up and its event stream subscribed; again after every restart or reconnection */
  connected?(client: MeshRpcClient): void;
  /** The connection or the daemon was lost; a restart or a redial follows unless the mesh was given up */
  disconnected?(): void;
  event?(event: MeshEvent): void;
  /** The daemon died and is started again after a backoff */
  restarting?(info: { reason: string; attempt: number; delayMs: number }): void;
  unavailable?(reason: MeshUnavailable): void;
  /** The daemon died with nobody asking it to, once its stderr was read to its end */
  died?(death: MeshDeath): void;
  log?(message: string): void;
}

export interface MeshSupervisorOptions {
  /** The daemon's `--data-dir`: its state file, never a key */
  dataDir: string;
  /** The binary, from a setting; else the packaged one, `CLAUDIO_MESH_BIN` and the `PATH` (`meshBinary`) */
  binPath?: string | null;
  /** The socket; `<dataDir>/mesh.sock` by default, else see `meshSocketPath` */
  socketPath?: string;
  /** Flags on top of the socket, data directory and `--exit-with-stdin` (`--relay off`, `--bind …`) */
  args?: readonly string[];
  /**
   * The access token of the person's own relay, read at each start (the vault keeps it); null when
   * none is to be sent. The caller decides: only a relay named by URL gets it, never n0's.
   */
  relayToken?: () => string | null;
  /** Variables for the daemon on top of `PATH` and `HOME`; it gets nothing else of the server's environment */
  env?: NodeJS.ProcessEnv;
  listener?: MeshSupervisorListener;
  /** Restarts allowed within `restartWindowMs` before the daemon is given up as `kept-dying` */
  maxRestarts?: number;
  restartWindowMs?: number;
  restartDelayMs?: (attempt: number) => number;
  /** How long a started daemon has to answer on its socket before it counts as dead */
  readyTimeoutMs?: number;
  callTimeoutMs?: number;
  /** The liveness probe (`LIVENESS_*` above): its period, its own timeout, and the misses in a row that kill */
  livenessIntervalMs?: number;
  livenessTimeoutMs?: number;
  livenessFailures?: number;
  /** Kills for not answering within `unresponsiveWindowMs` that give the daemon up (`UNRESPONSIVE_*` above) */
  maxUnresponsiveDeaths?: number;
  unresponsiveWindowMs?: number;
  /** How long a daemon answers every probe before its earlier kills are forgotten */
  answeredResetMs?: number;
}

/**
 * Where a package puts the daemon, from the server bundle's own file: `mesh/claudio-mesh` beside it
 * (the image's `/app/mesh`, and an in-app update's own copy, which unpacks to `<version>/mesh`), and
 * beside the folder it sits in (the desktop app's `<resources>/mesh`, the bundle being in
 * `<resources>/server`). `resourcesPath` is Electron's, when the core runs in its process. From
 * source none of these exists, and the list finds no file.
 */
export function packagedMeshBinaries(
  bundleFile: string = fileURLToPath(import.meta.url),
  resourcesPath: string | undefined = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
): string[] {
  const dir = dirname(bundleFile);
  const found = [join(dir, 'mesh', MESH_BIN_NAME), join(dir, '..', 'mesh', MESH_BIN_NAME)];
  if (resourcesPath) found.push(join(resourcesPath, 'mesh', MESH_BIN_NAME));
  return [...new Set(found)];
}

function executableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The daemon's binary: the one the setting names, else the one packaged with the app (the desktop's
 * resources, the image's `/app`, an update's own), else `CLAUDIO_MESH_BIN`, else `claudio-mesh` on the
 * `PATH`. Each counts only when it is an executable file, so a stale setting falls through to the next.
 * The packaged binary comes before the variable so that the daemon shipped with a core is the one that
 * runs with it.
 */
export function meshBinary(
  binPath: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  packaged: readonly string[] = packagedMeshBinaries(),
): string | null {
  for (const path of [binPath, ...packaged, env[MESH_BIN_ENV]]) if (path && executableFile(path)) return path;
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, MESH_BIN_NAME);
    if (executableFile(candidate)) return candidate;
  }
  return null;
}

/** A directory of this user's that no one else may read, write or enter */
export function privateDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path);
    const uid = process.getuid?.();
    return stat.isDirectory() && (uid === undefined || stat.uid === uid) && (stat.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

/**
 * Where the daemon's socket goes: `<dataDir>/mesh.sock`; when that path is too long for a Unix
 * socket, `$XDG_RUNTIME_DIR` if it is a private directory of this user's; else a directory of its
 * own in the temp directory, under a random name, which the supervisor makes 0700 when it starts
 * the daemon. Never a name in a shared directory that another user could work out and bind first:
 * the core hands whatever answers there the keys.
 */
export function meshSocketPath(dataDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const beside = join(dataDir, 'mesh.sock');
  if (beside.length <= MAX_SOCKET_PATH) return beside;
  const runtime = env.XDG_RUNTIME_DIR;
  if (runtime && privateDirectory(runtime)) {
    const inRuntime = join(runtime, `claudio-mesh-${createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0, 16)}.sock`);
    if (inRuntime.length <= MAX_SOCKET_PATH) return inRuntime;
  }
  return join(tmpdir(), `claudio-mesh-${randomBytes(8).toString('hex')}`, 'mesh.sock');
}

export class MeshSupervisor {
  readonly client: MeshRpcClient;
  readonly socketPath: string;
  private child: ChildProcess | null = null;
  /** The capability handed to the daemon that runs now (see `capability`) */
  private secret: Buffer = randomBytes(32);
  private running = false;
  private failure: MeshUnavailable | null = null;
  private readonly restarts: number[] = [];
  /** When the daemons killed for not answering were killed, the oldest first */
  private readonly unresponsiveDeaths: number[] = [];
  /** What the daemon killed for not answering was doing, for its death to tell */
  private killedThreads: { threads: MeshThreads; line: string } | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private livenessTimer: NodeJS.Timeout | null = null;
  /** Bumped whenever probing starts or stops, so the answer to a probe of an older connection is dropped */
  private livenessRun = 0;
  /** Why the daemon running now was killed by the supervisor, for the restart to say */
  private killedFor: string | null = null;
  private exited: Promise<void> = Promise.resolve();
  /** The socket's directory when the supervisor made it (the temp directory case), removed at stop */
  private madeSocketDir: string | null = null;

  constructor(private readonly opts: MeshSupervisorOptions) {
    this.socketPath = opts.socketPath ?? meshSocketPath(opts.dataDir);
    this.client = new MeshRpcClient({
      socketPath: this.socketPath,
      callTimeoutMs: opts.callTimeoutMs,
      onRefusedSocket: (message) => opts.listener?.log?.(`claudio-mesh: ${message}`),
      onConnect: () => {
        // Read at the daemon's start, before its socket opened: the file has done its work
        this.removeRelayToken();
        if (this.readyTimer) clearTimeout(this.readyTimer);
        this.readyTimer = null;
        this.watchLiveness();
        opts.listener?.connected?.(this.client);
      },
      onDisconnect: () => {
        this.stopLiveness();
        opts.listener?.disconnected?.();
      },
      onEvent: (event) => opts.listener?.event?.(event),
    });
  }

  /** Why the mesh cannot run here, once that is known */
  get unavailable(): MeshUnavailable | null {
    return this.failure;
  }

  /** The daemon's pid, for a test that kills it */
  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  /**
   * The capability of the daemon running now: 32 random bytes made for each start and handed over
   * on its stdin, a pipe only this process holds. With it, and from this process alone, the core
   * confirms a signature with the person key and reads the keys (docs/decisions/mesh-person-key-sealed.md).
   * Never in an argument, the environment, a file or a log.
   */
  get capability(): Buffer | null {
    return this.child ? this.secret : null;
  }

  /**
   * Starts the daemon. A mesh given up for a missing binary (or an unsafe socket directory) looks
   * again, so a binary installed later (or a setting changed) is picked up on the next start.
   */
  start(): MeshUnavailable | null {
    if (this.running) return null;
    if (this.failure?.reason === 'no-binary' || this.failure?.reason === 'unsafe-socket-dir') this.failure = null;
    if (this.failure) return this.failure;
    const bin = meshBinary(this.opts.binPath, this.opts.env ?? process.env);
    if (!bin) {
      return this.giveUp({ reason: 'no-binary', message: `no mesh daemon binary: none packaged with Claudio, none on the PATH; set ${MESH_BIN_ENV} or the setting to the claudio-mesh executable` });
    }
    const unsafe = this.prepareSocketDir();
    if (unsafe) return this.giveUp(unsafe);
    this.running = true;
    this.restarts.length = 0;
    this.unresponsiveDeaths.length = 0;
    this.spawn(bin);
    return null;
  }

  /** Stops the daemon gracefully (SIGTERM, then SIGKILL after 3 s) and waits for it to exit */
  async stop(): Promise<void> {
    this.running = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.stopLiveness();
    this.client.stop();
    const child = this.child;
    if (child) {
      const killTimer = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
      child.stdin?.end();
      child.kill('SIGTERM');
      await this.exited;
      clearTimeout(killTimer);
    } else {
      await this.exited;
    }
    if (this.madeSocketDir) rmSync(this.madeSocketDir, { recursive: true, force: true });
    this.madeSocketDir = null;
    this.removeRelayToken();
  }

  private get relayTokenFile(): string {
    return join(this.opts.dataDir, RELAY_TOKEN_FILE);
  }

  private removeRelayToken(): void {
    rmSync(this.relayTokenFile, { force: true });
  }

  /**
   * The socket's directory, when it is not the data directory: made 0700 if missing, and refused
   * unless it is this user's and private. Someone who saw the name (a process's arguments are
   * public) may make it first after a stop; then the mesh does not start rather than hand them the
   * keys.
   */
  private prepareSocketDir(): MeshUnavailable | null {
    const dir = dirname(this.socketPath);
    if (resolve(dir) === resolve(this.opts.dataDir)) return null;
    if (!existsSync(dir)) {
      try {
        mkdirSync(dir, { mode: 0o700 });
        this.madeSocketDir = dir;
      } catch (error) {
        return { reason: 'unsafe-socket-dir', message: `the mesh socket's directory ${dir} could not be made: ${String(error)}` };
      }
    }
    if (!privateDirectory(dir)) return { reason: 'unsafe-socket-dir', message: `the mesh socket's directory ${dir} is not a private directory of this user's` };
    return null;
  }

  private spawn(bin: string): void {
    mkdirSync(this.opts.dataDir, { recursive: true, mode: 0o700 });
    const args = ['--socket', this.socketPath, '--data-dir', this.opts.dataDir, '--exit-with-stdin', '--confirm-key-stdin', ...(this.opts.args ?? [])];
    // A file left by a start that never answered is replaced, never appended to or reused
    this.removeRelayToken();
    const token = this.opts.relayToken?.() ?? null;
    if (token) {
      try {
        writeFileSync(this.relayTokenFile, `${token}\n`, { mode: 0o600, flag: 'wx' });
      } catch (error) {
        this.lost(`the relay token could not be handed to the mesh daemon: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      args.push('--relay-token-file', this.relayTokenFile);
    }
    // Nothing of the server's environment: the daemon holds no CLAUDIO_* secret but the keys it is handed
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ...this.opts.env };
    delete env[MESH_BIN_ENV];
    let child: ChildProcess;
    try {
      // stdin stays open and unread: when the core dies without a word the daemon sees it close and stops
      child = spawn(bin, args, { env, stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (error) {
      this.removeRelayToken();
      this.lost(`the mesh daemon could not start: ${String(error)}`);
      return;
    }
    this.child = child;
    this.killedFor = null;
    this.killedThreads = null;
    this.secret = randomBytes(32);
    // The first line of stdin, read before anything else; stdin then stays open and unread
    child.stdin?.write(`${this.secret.toString('hex')}\n`);
    let release!: () => void;
    this.exited = new Promise((resolve) => (release = resolve));
    let tail = '';
    let output: string[] = [];
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      tail += chunk;
      const lines = tail.split('\n');
      tail = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) this.opts.listener?.log?.(line.trim());
      output = [...output, ...lines.map((line) => line.trim()).filter((line) => line !== '')].slice(-OUTPUT_LINES);
    });
    child.stdin?.on('error', () => undefined);
    child.on('error', (error) => {
      this.opts.listener?.log?.(`claudio-mesh: ${error.message}`);
      // A spawn that failed emits no exit
      if (child.pid === undefined) this.childGone(child, `the mesh daemon could not start: ${error.message}`, release);
    });
    child.on('exit', (code, signal) => {
      const killedFor = this.child === child ? this.killedFor : null;
      const killed = this.child === child ? this.killedThreads : null;
      const unasked = this.child === child && this.running;
      this.childGone(child, killedFor ?? `the mesh daemon exited (${signal ?? String(code)})`, release, killedFor !== null);
      if (unasked)
        child.once('close', () => {
          const lines = [...output, tail.trim()].filter((line) => line !== '');
          const panic = panicOf(code, signal, lines);
          // The threads' line last: the report keeps the newest lines, and it is the one that says why
          this.opts.listener?.died?.({ code, signal, unresponsive: killedFor !== null, output: killed ? [...lines, killed.line] : lines, ...(killed ? { threads: killed.threads } : {}), ...(panic ? { panic } : {}) });
        });
    });
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.child === child && !this.client.connected) {
        this.opts.listener?.log?.('claudio-mesh: no answer on its socket; killing it');
        child.kill('SIGKILL');
      }
    }, this.opts.readyTimeoutMs ?? 10_000);
    this.readyTimer.unref?.();
    this.client.start();
  }

  private childGone(child: ChildProcess, reason: string, release: () => void, unresponsive = false): void {
    release();
    if (this.child !== child) return;
    this.removeRelayToken();
    this.child = null;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.stopLiveness();
    this.client.stop();
    if (this.running) this.lost(reason, unresponsive);
  }

  /**
   * Probes the daemon on the connection just made, every `livenessIntervalMs`, one probe at a time.
   * The first miss makes calls fail at once; an answer clears that and the count; the
   * `livenessFailures`-th miss in a row kills the daemon, and its exit restarts it as a crash would.
   * A probe that finds the connection gone stops: the redial or the restart takes it from there.
   */
  private watchLiveness(): void {
    this.stopLiveness();
    const run = this.livenessRun;
    const child = this.child;
    if (!child) return;
    const interval = this.opts.livenessIntervalMs ?? LIVENESS_INTERVAL_MS;
    const timeout = this.opts.livenessTimeoutMs ?? LIVENESS_TIMEOUT_MS;
    const limit = this.opts.livenessFailures ?? LIVENESS_FAILURES;
    const log = (message: string): void => this.opts.listener?.log?.(`claudio-mesh: ${message}`);
    const resetAfter = this.opts.answeredResetMs ?? ANSWERED_RESET_MS;
    let misses = 0;
    /** Since when every probe was answered; null after a miss */
    let answeringSince: number | null = Date.now();
    const schedule = (): void => {
      this.livenessTimer = setTimeout(() => {
        this.livenessTimer = null;
        void this.client.probe(timeout).then(judge);
      }, interval);
      this.livenessTimer.unref?.();
    };
    const judge = (outcome: ProbeOutcome): void => {
      if (run !== this.livenessRun || this.child !== child || outcome === 'disconnected') return;
      if (outcome === 'answered') {
        if (misses > 0) {
          log(`answered again after ${misses} missed liveness ${misses === 1 ? 'probe' : 'probes'}`);
          this.client.setUnresponsive(null);
        }
        misses = 0;
        answeringSince ??= Date.now();
        if (this.unresponsiveDeaths.length > 0 && Date.now() - answeringSince >= resetAfter) {
          log(`answered every liveness probe for ${Math.round(resetAfter / 1000)} s; its earlier kills for not answering no longer count`);
          this.unresponsiveDeaths.length = 0;
        }
        schedule();
        return;
      }
      misses += 1;
      answeringSince = null;
      log(`no answer to a liveness probe within ${timeout} ms (${misses} of ${limit} in a row)`);
      if (misses === 1) this.client.setUnresponsive(`the mesh daemon is not answering: no answer to a liveness probe within ${timeout} ms`);
      if (misses < limit) {
        schedule();
        return;
      }
      const reason = `the mesh daemon stopped answering (${limit} liveness probes in a row, ${timeout} ms each)`;
      log(`${reason}; killing it`);
      // Read before the kill, while its threads still wait where they froze
      const threads = child.pid === undefined ? null : meshThreads(child.pid);
      if (threads) {
        const line = `threads before the kill: ${threads.total} in all, ${threads.running} running, ${threads.futex} waiting on a futex, ${threads.disk} in disk wait, ${threads.other} other`;
        log(line);
        this.killedThreads = { threads, line };
      }
      this.killedFor = reason;
      this.stopLiveness();
      // The calls in flight fail now, and the mesh reads `starting` until the new daemon answers
      this.client.stop();
      child.kill('SIGKILL');
    };
    schedule();
  }

  private stopLiveness(): void {
    this.livenessRun += 1;
    if (this.livenessTimer) clearTimeout(this.livenessTimer);
    this.livenessTimer = null;
  }

  /** The daemon died with nobody asking it to, or was killed for not answering */
  private lost(reason: string, unresponsive = false): void {
    this.opts.listener?.log?.(reason);
    const now = Date.now();
    if (unresponsive) {
      const window = this.opts.unresponsiveWindowMs ?? UNRESPONSIVE_WINDOW_MS;
      while (this.unresponsiveDeaths.length && (this.unresponsiveDeaths[0] ?? 0) < now - window) this.unresponsiveDeaths.shift();
      this.unresponsiveDeaths.push(now);
      const deaths = this.unresponsiveDeaths.length;
      if (deaths >= (this.opts.maxUnresponsiveDeaths ?? UNRESPONSIVE_DEATHS)) {
        this.running = false;
        this.giveUp({ reason: 'kept-dying', message: `${reason}, and stopped answering again after each of its last ${deaths - 1} restarts` });
        return;
      }
    }
    const window = this.opts.restartWindowMs ?? 60_000;
    while (this.restarts.length && (this.restarts[0] ?? 0) < now - window) this.restarts.shift();
    if (this.restarts.length >= (this.opts.maxRestarts ?? 5)) {
      this.running = false;
      this.giveUp({ reason: 'kept-dying', message: `${reason}, and kept dying` });
      return;
    }
    this.restarts.push(now);
    const attempt = this.restarts.length;
    const delayMs = (this.opts.restartDelayMs ?? ((n) => Math.min(30_000, 500 * 2 ** (n - 1))))(attempt);
    this.opts.listener?.restarting?.({ reason, attempt, delayMs });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.running || this.child) return;
      const bin = meshBinary(this.opts.binPath, this.opts.env ?? process.env);
      if (!bin) {
        this.running = false;
        this.giveUp({ reason: 'no-binary', message: 'the mesh daemon binary is gone' });
        return;
      }
      this.spawn(bin);
    }, delayMs);
    this.restartTimer.unref?.();
  }

  private giveUp(reason: MeshUnavailable): MeshUnavailable {
    this.failure = reason;
    this.opts.listener?.unavailable?.(reason);
    return reason;
  }
}
