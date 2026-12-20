import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshRpcClient } from './client.ts';
import type { MeshEvent } from './protocol.ts';

/*
 * Runs the `claudio-mesh` daemon as a child process (plan §7.1, the shape the Collaborators host
 * has): finds the binary, starts it on its socket and data directory, dials it, starts it again with
 * a backoff when it dies, and stops it with the core. A daemon that keeps dying is given up; with no
 * binary the mesh is simply `unavailable`, and nothing else of the core notices.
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

export type MeshUnavailableReason = 'no-binary' | 'vault-unsealed' | 'kept-dying' | 'unsafe-socket-dir';

export interface MeshUnavailable {
  reason: MeshUnavailableReason;
  message: string;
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
  private restartTimer: NodeJS.Timeout | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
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
        opts.listener?.connected?.(this.client);
      },
      onDisconnect: () => opts.listener?.disconnected?.(),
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
    this.secret = randomBytes(32);
    // The first line of stdin, read before anything else; stdin then stays open and unread
    child.stdin?.write(`${this.secret.toString('hex')}\n`);
    let release!: () => void;
    this.exited = new Promise((resolve) => (release = resolve));
    let tail = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      tail += chunk;
      const lines = tail.split('\n');
      tail = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) this.opts.listener?.log?.(line.trim());
    });
    child.stdin?.on('error', () => undefined);
    child.on('error', (error) => {
      this.opts.listener?.log?.(`claudio-mesh: ${error.message}`);
      // A spawn that failed emits no exit
      if (child.pid === undefined) this.childGone(child, `the mesh daemon could not start: ${error.message}`, release);
    });
    child.on('exit', (code, signal) => this.childGone(child, `the mesh daemon exited (${signal ?? String(code)})`, release));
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

  private childGone(child: ChildProcess, reason: string, release: () => void): void {
    release();
    if (this.child !== child) return;
    this.removeRelayToken();
    this.child = null;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.client.stop();
    if (this.running) this.lost(reason);
  }

  /** The daemon died with nobody asking it to */
  private lost(reason: string): void {
    this.opts.listener?.log?.(reason);
    const now = Date.now();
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
