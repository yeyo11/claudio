import { lstatSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { errorMessage, isRecord } from '@claudio/shared';
import { MESH_RESULT_GUARDS, MeshError, parseMeshEvent, type MeshEvent, type MeshMethod, type MeshMethods } from './protocol.ts';

/*
 * The core's JSON-RPC 2.0 client of the `claudio-mesh` daemon: one JSON object per line on its Unix
 * socket (docs/mesh-daemon.md). One connection carries both the calls and the event stream
 * (`events.subscribe` is sent first on every connection). While started, a dropped connection is
 * dialled again with a backoff, so a daemon the supervisor restarts on the same socket is picked up
 * without anyone asking.
 *
 * Nothing is written on a connection until the socket file is known to be this user's: `identity.load`
 * hands the daemon the keys, and a socket another user bound first must not get them. Every answer
 * and event is checked against the protocol's shapes before it is handed on as its type.
 */

/** The longest line accepted from the daemon; its own requests are capped at 1 MiB, a device list at 4 MiB */
const MAX_LINE = 8 * 1024 * 1024;

/**
 * The method `probe` asks. No daemon knows it, on purpose: an unknown method is answered with
 * `-32601` from a task of its own, without a lock, a file or the network, so its answer measures
 * only whether the daemon's runtime still runs. It must not start with `project.`, which the daemon
 * hands to the shared projects' code.
 */
export const LIVENESS_METHOD = 'core.liveness';

/** What a liveness probe saw: any answer (an error too), none in time, or no connection to ask on */
export type ProbeOutcome = 'answered' | 'timeout' | 'disconnected';

export interface MeshClientOptions {
  socketPath: string;
  /** Every connection, once its event stream is subscribed: the place to read the state again */
  onConnect?(): void;
  /** A connection that was up is gone; calls in flight have failed with `disconnected` */
  onDisconnect?(): void;
  onEvent?(event: MeshEvent): void;
  /** A call with no answer within this long fails with `timeout`; 30 s by default */
  callTimeoutMs?: number;
  /** The wait before dialling again after `attempt` failures in a row; 50 ms doubling to 2 s by default */
  reconnectDelayMs?: (attempt: number) => number;
  /** The user the socket file must belong to; this process's by default */
  expectedUid?: number;
  /** A connection was dropped unused because the socket is not this user's */
  onRefusedSocket?(message: string): void;
  /** A notification that is none of the protocol's events (`forward.incoming` on a serving connection) */
  onNotification?(method: string, params: unknown): void;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class MeshRpcClient {
  private socket: Socket | null = null;
  private subscribed = false;
  private started = false;
  private attempts = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private buffer = '';
  private waiters: Array<() => void> = [];
  /** Why calls fail at once, while the supervisor knows the daemon stopped answering (`setUnresponsive`) */
  private unresponsive: string | null = null;

  constructor(private readonly opts: MeshClientOptions) {}

  /** Whether a connection is up and its event stream subscribed */
  get connected(): boolean {
    return this.subscribed;
  }

  /** Starts dialling, and keeps the connection up until `stop` */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.attempts = 0;
    this.dial();
  }

  /** Closes the connection and stops dialling; calls in flight fail with `disconnected` */
  stop(): void {
    this.started = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.removeAllListeners();
      socket.on('error', () => undefined);
      socket.destroy();
    }
    this.dropped(socket !== null && this.subscribed);
  }

  /** Resolves once connected; rejects with `timeout` when that takes longer than `timeoutMs` */
  waitConnected(timeoutMs: number): Promise<void> {
    if (this.subscribed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        reject(new MeshError('timeout', `the mesh daemon's socket did not answer within ${timeoutMs} ms`));
      }, timeoutMs);
      this.waiters.push(done);
    });
  }

  async call<M extends MeshMethod>(method: M, params: MeshMethods[M]['params'], options: { timeoutMs?: number } = {}): Promise<MeshMethods[M]['result']> {
    // A daemon that does not answer a probe would keep each call waiting for its whole timeout
    if (this.unresponsive) throw new MeshError('unavailable', this.unresponsive);
    const result = await this.send(method, params, options.timeoutMs);
    const guard = MESH_RESULT_GUARDS[method];
    if (!guard(result)) throw new MeshError('bad-answer', `the mesh daemon answered ${method} with a value of the wrong shape`);
    return result;
  }

  /**
   * While `message` is set, calls fail at once with `unavailable` instead of waiting for an answer
   * that is not coming; the calls already in flight keep their own timeouts. A new connection clears it.
   */
  setUnresponsive(message: string | null): void {
    this.unresponsive = message;
  }

  /**
   * Sends `LIVENESS_METHOD` and says whether anything came back within `timeoutMs`. Before it counts
   * as `timeout` the answer gets one more turn of the event loop: when the core's own loop was the
   * one held up, the answer may sit read-ready on the socket behind the timer that just fired.
   */
  probe(timeoutMs: number): Promise<ProbeOutcome> {
    const socket = this.socket;
    if (!socket || !this.subscribed) return Promise.resolve('disconnected');
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        setImmediate(() => {
          if (!this.pending.delete(id)) return;
          resolve('timeout');
        });
      }, timeoutMs);
      this.pending.set(id, {
        resolve: () => resolve('answered'),
        // An error answer is an answer; only the connection's drop rejects with `disconnected`
        reject: (error) => resolve(error instanceof MeshError && error.reason === 'disconnected' && error.code === undefined ? 'disconnected' : 'answered'),
        timer,
      });
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: LIVENESS_METHOD, params: {} })}\n`);
    });
  }

  /** A request without an id: the daemon runs it and answers nothing */
  notify<M extends MeshMethod>(method: M, params: MeshMethods[M]['params']): void {
    if (!this.subscribed || !this.socket) return;
    this.socket.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  private send(method: string, params: unknown, timeoutMs?: number, raw = false): Promise<unknown> {
    const socket = this.socket;
    if (!socket || (!this.subscribed && !raw)) return Promise.reject(new MeshError('disconnected', 'the mesh daemon is not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new MeshError('timeout', `the mesh daemon did not answer ${method}`));
      }, timeoutMs ?? this.opts.callTimeoutMs ?? 30_000);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  private dial(): void {
    if (!this.started || this.socket) return;
    const socket = connect(this.opts.socketPath);
    this.socket = socket;
    this.buffer = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      const refusal = this.untrustedSocket();
      if (refusal) {
        this.opts.onRefusedSocket?.(refusal);
        socket.destroy();
        return;
      }
      void this.send('events.subscribe', {}, undefined, true).then(
        () => {
          if (this.socket !== socket) return;
          this.attempts = 0;
          this.subscribed = true;
          for (const waiter of this.waiters.splice(0)) waiter();
          this.opts.onConnect?.();
        },
        // The connection went down before the answer: its close handler dials again
        () => socket.destroy(),
      );
    });
    socket.on('data', (chunk: string) => this.receive(socket, chunk));
    socket.on('error', () => undefined);
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      const wasUp = this.subscribed;
      this.dropped(wasUp);
      if (!this.started) return;
      this.attempts += 1;
      const delay = (this.opts.reconnectDelayMs ?? ((n) => Math.min(2_000, 50 * 2 ** Math.min(n - 1, 6))))(this.attempts);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.dial();
      }, delay);
      this.retryTimer.unref?.();
    });
  }

  /** Why the socket must not be written to, or null when it is a socket of this user's */
  private untrustedSocket(): string | null {
    return untrustedSocket(this.opts.socketPath, this.opts.expectedUid);
  }

  private dropped(wasUp: boolean): void {
    this.subscribed = false;
    this.unresponsive = null;
    this.buffer = '';
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new MeshError('disconnected', 'the connection to the mesh daemon closed'));
    }
    this.pending.clear();
    if (wasUp) this.opts.onDisconnect?.();
  }

  private receive(socket: Socket, chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.line(line);
      // A handler may have closed this connection: what is left of the buffer belongs to no one
      if (this.socket !== socket) return;
      newline = this.buffer.indexOf('\n');
    }
    if (this.buffer.length > MAX_LINE) socket.destroy();
  }

  private line(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (isRecord(message.error)) pending.reject(toError(message.error));
      else pending.resolve(message.result ?? null);
      return;
    }
    if (typeof message.method === 'string') {
      // An event the protocol does not name, or whose params have another shape, is dropped
      const event = parseMeshEvent(message.method, message.params);
      if (event) this.opts.onEvent?.(event);
      else this.opts.onNotification?.(message.method, message.params);
    }
  }
}

/**
 * Why the daemon's socket must not be written to, or null when it is a socket of this user's
 * (`expectedUid`, this process's by default). Checked on every connection before its first byte.
 */
export function untrustedSocket(socketPath: string, expectedUid?: number): string | null {
  const uid = expectedUid ?? process.getuid?.();
  if (uid === undefined) return null;
  try {
    const stat = lstatSync(socketPath);
    if (!stat.isSocket()) return `${socketPath} is not a socket`;
    if (stat.uid !== uid) return `${socketPath} is owned by uid ${stat.uid}, not ${uid}: nothing is sent to it`;
    return null;
  } catch (error) {
    return `${socketPath} cannot be checked: ${errorMessage(error)}`;
  }
}

export function toError(error: Record<string, unknown>): MeshError {
  const data = isRecord(error.data) ? error.data : {};
  const reason = typeof data.reason === 'string' ? data.reason : error.code === -32602 ? 'bad-params' : 'rpc';
  const message = typeof error.message === 'string' ? error.message : reason;
  return new MeshError(reason, message, typeof error.code === 'number' ? error.code : undefined);
}
