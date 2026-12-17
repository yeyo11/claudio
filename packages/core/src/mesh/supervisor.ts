import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

/** Past this a Unix socket path no longer fits `sun_path` (108 bytes on Linux, 104 on macOS) */
const MAX_SOCKET_PATH = 100;
const STOP_TIMEOUT_MS = 3_000;

export type MeshUnavailableReason = 'no-binary' | 'vault-unsealed' | 'kept-dying';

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
  /** The binary, from a setting; else `CLAUDIO_MESH_BIN` */
  binPath?: string | null;
  /** The socket; `<dataDir>/mesh.sock` by default, or one in the temp directory when that path is too long */
  socketPath?: string;
  /** Flags on top of the socket, data directory and `--exit-with-stdin` (`--relay off`, `--bind …`) */
  args?: readonly string[];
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

/** The binary named by the setting or the environment, when it is there and executable */
export function meshBinary(binPath: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const path = binPath || env[MESH_BIN_ENV];
  if (!path) return null;
  try {
    accessSync(path, constants.X_OK);
    return path;
  } catch {
    return null;
  }
}

export function meshSocketPath(dataDir: string): string {
  const beside = join(dataDir, 'mesh.sock');
  if (beside.length <= MAX_SOCKET_PATH) return beside;
  return join(tmpdir(), `claudio-mesh-${createHash('sha256').update(dataDir).digest('hex').slice(0, 16)}.sock`);
}

export class MeshSupervisor {
  readonly client: MeshRpcClient;
  readonly socketPath: string;
  private child: ChildProcess | null = null;
  private running = false;
  private failure: MeshUnavailable | null = null;
  private readonly restarts: number[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private exited: Promise<void> = Promise.resolve();

  constructor(private readonly opts: MeshSupervisorOptions) {
    this.socketPath = opts.socketPath ?? meshSocketPath(opts.dataDir);
    this.client = new MeshRpcClient({
      socketPath: this.socketPath,
      callTimeoutMs: opts.callTimeoutMs,
      onConnect: () => {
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
   * Starts the daemon. A mesh given up for a missing binary looks for it again, so a binary
   * installed later (or a setting changed) is picked up on the next start.
   */
  start(): MeshUnavailable | null {
    if (this.running) return null;
    if (this.failure?.reason === 'no-binary') this.failure = null;
    if (this.failure) return this.failure;
    const bin = meshBinary(this.opts.binPath, this.opts.env ?? process.env);
    if (!bin) {
      return this.giveUp({ reason: 'no-binary', message: `no mesh daemon binary: set ${MESH_BIN_ENV} or the setting to the claudio-mesh executable` });
    }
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
    if (!child) return this.exited;
    const killTimer = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
    child.stdin?.end();
    child.kill('SIGTERM');
    await this.exited;
    clearTimeout(killTimer);
  }

  private spawn(bin: string): void {
    mkdirSync(this.opts.dataDir, { recursive: true, mode: 0o700 });
    const args = ['--socket', this.socketPath, '--data-dir', this.opts.dataDir, '--exit-with-stdin', ...(this.opts.args ?? [])];
    // Nothing of the server's environment: the daemon holds no CLAUDIO_* secret but the keys it is handed
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ...this.opts.env };
    delete env[MESH_BIN_ENV];
    let child: ChildProcess;
    try {
      // stdin stays open and unread: when the core dies without a word the daemon sees it close and stops
      child = spawn(bin, args, { env, stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (error) {
      this.lost(`the mesh daemon could not start: ${String(error)}`);
      return;
    }
    this.child = child;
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
