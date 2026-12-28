import { connect, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { API_VERSION, API_VERSION_MIN, errorMessage, isRecord } from '@claudio/shared';
import { MeshRpcClient, toError, untrustedSocket } from './client.ts';
import { FRAME, FrameDecoder, MAX_DATA, encodeFrame, encodeJsonFrame, type Frame, type FrameKind } from './forward-frames.ts';
import { MeshError, type MeshApiRange, type MeshVia } from './protocol.ts';

/*
 * Forwarding between the person's devices (plan §7.5, docs/mesh-daemon.md "Forwarding between my
 * devices"): a request this core sends to another of the person's devices, served by that device's
 * core and streamed back, through the two `claudio-mesh` daemons.
 *
 * - `ForwardClient` is the entry side: `request` (a page, a body both ways, an event stream) and
 *   `socket` (a WebSocket, the terminal's). Each opens a connection of its own to the daemon's
 *   socket, sends `forward.open` and then tunnel frames (forward-frames.ts).
 * - `ForwardServer` is the target side: it tells the daemon this core serves forwarded requests
 *   (`forward.serve`), takes each one it announces (`forward.accept`) and hands it to a
 *   `ForwardInboundHandler`, which the routes mount.
 *
 * Who asks is the daemon's claim, `from: {person, device, deviceName}`, in its answer to
 * `forward.accept`: it comes over the daemon's Unix socket, which this core dialled itself after
 * checking the file is a socket of this user's, never over HTTP. The daemon drops every request
 * header but a short allowlist, so nothing from the network can pass for the claim. A forwarded
 * request acts as `device:<id>` (`deviceActor`), the person through that device.
 */

/** The actor a forwarded request acts as: the person, through that device */
export const DEVICE_ACTOR_PREFIX = 'device:';

export type DeviceActor = `device:${string}`;

export function deviceActor(device: string): DeviceActor {
  return `${DEVICE_ACTOR_PREFIX}${device}`;
}

export function isDeviceActor(actor: string | null | undefined): actor is DeviceActor {
  return typeof actor === 'string' && actor.startsWith(DEVICE_ACTOR_PREFIX) && actor.length > DEVICE_ACTOR_PREFIX.length;
}

/**
 * Whether this core's web, which speaks `speaks`, can drive a device whose core answers `range`
 * (docs/mesh-devices.md, "The version range"): `device-too-old` when the device must be
 * updated, `this-too-old` when this one must, `unknown` while the device's core has not said.
 * A device outside the range is reported as such, never half-used.
 */
export type ApiFit = 'ok' | 'device-too-old' | 'this-too-old' | 'unknown';

export function apiFit(range: MeshApiRange | null | undefined, speaks: number = API_VERSION): ApiFit {
  if (!range) return 'unknown';
  if (speaks > range.current) return 'device-too-old';
  if (speaks < range.min) return 'this-too-old';
  return 'ok';
}

/** The range this core answers, as `forward.serve` announces it */
export const LOCAL_API_RANGE: MeshApiRange = { current: API_VERSION, min: API_VERSION_MIN };

export type ForwardKind = 'http' | 'ws';
export type ForwardHeaders = Record<string, string>;

/** Who a forwarded request comes from, as the device's own daemon vouches */
export interface ForwardClaim {
  person: string;
  device: string;
  deviceName: string;
}

// ---------- A tunnel: one connection to the daemon, one request ----------

interface OpenedTunnel {
  result: unknown;
  tunnel: Tunnel;
}

/**
 * Connects to the daemon's socket, sends `method` and reads its answer line; what follows the line
 * is tunnel frames. A refusal rejects with the daemon's reason.
 */
function openTunnel(socketPath: string, method: 'forward.open' | 'forward.accept', params: unknown, options: { expectedUid?: number; timeoutMs: number; signal?: AbortSignal }): Promise<OpenedTunnel> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let pending: Buffer[] = [];
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      reject(error);
    };
    const onAbort = (): void => fail(new MeshError('aborted', 'the request was aborted'));
    const timer = setTimeout(() => fail(new MeshError('timeout', `the mesh daemon did not answer ${method}`)), options.timeoutMs);
    if (options.signal?.aborted) return onAbort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    socket.on('error', (error) => fail(new MeshError('disconnected', `the mesh daemon's socket: ${errorMessage(error)}`)));
    socket.on('close', () => fail(new MeshError('disconnected', 'the mesh daemon closed the connection')));
    socket.on('connect', () => {
      const refusal = untrustedSocket(socketPath, options.expectedUid);
      if (refusal) return fail(new MeshError('disconnected', refusal));
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })}\n`);
    });
    const onData = (chunk: Buffer): void => {
      pending.push(chunk);
      const all = Buffer.concat(pending);
      const newline = all.indexOf(0x0a);
      if (newline < 0) {
        if (all.length > 1024 * 1024) fail(new MeshError('bad-answer', `the mesh daemon's answer to ${method} is too long`));
        pending = [all];
        return;
      }
      socket.off('data', onData);
      let message: unknown;
      try {
        message = JSON.parse(all.subarray(0, newline).toString('utf8'));
      } catch {
        return fail(new MeshError('bad-answer', `the mesh daemon answered ${method} with something that is not JSON`));
      }
      if (!isRecord(message)) return fail(new MeshError('bad-answer', `the mesh daemon answered ${method} with something that is not an object`));
      if (isRecord(message.error)) return fail(toError(message.error));
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      socket.removeAllListeners('error');
      socket.removeAllListeners('close');
      socket.removeAllListeners('connect');
      const tunnel = new Tunnel(socket, options.signal);
      resolve({ result: message.result ?? null, tunnel });
      tunnel.feed(all.subarray(newline + 1));
    };
    socket.on('data', onData);
  });
}

/** The frames of one forwarded request, over its own connection to the daemon */
class Tunnel {
  private readonly decoder = new FrameDecoder();
  private queue: Frame[] = [];
  private listener: ((frame: Frame) => void) | null = null;
  private endListeners = new Set<(error: Error | null) => void>();
  private ended: Error | null | undefined;

  constructor(
    readonly socket: Socket,
    signal?: AbortSignal,
  ) {
    socket.on('data', (chunk: Buffer) => this.feed(chunk));
    socket.on('error', () => undefined);
    socket.on('close', () => this.finish(null));
    if (signal) {
      const onAbort = (): void => this.destroy(new MeshError('aborted', 'the request was aborted'));
      if (signal.aborted) onAbort();
      else {
        signal.addEventListener('abort', onAbort, { once: true });
        this.onEnd(() => signal.removeEventListener('abort', onAbort));
      }
    }
  }

  feed(chunk: Buffer): void {
    if (chunk.length === 0) return;
    let frames: Frame[];
    try {
      frames = this.decoder.push(chunk);
    } catch (error) {
      this.destroy(new MeshError('bad-frame', errorMessage(error)));
      return;
    }
    for (const frame of frames) {
      if (this.listener) this.listener(frame);
      else this.queue.push(frame);
    }
  }

  /** Every frame, the ones that arrived before included */
  onFrame(listener: (frame: Frame) => void): void {
    this.listener = listener;
    const queued = this.queue;
    this.queue = [];
    for (const frame of queued) listener(frame);
  }

  /** The connection ended: `null` when closed, else why */
  onEnd(listener: (error: Error | null) => void): void {
    if (this.ended !== undefined) listener(this.ended);
    else this.endListeners.add(listener);
  }

  get closed(): boolean {
    return this.ended !== undefined;
  }

  /** Writes a frame; resolves once the socket takes more (backpressure) */
  send(kind: FrameKind, body?: Buffer | string): Promise<void> {
    if (this.closed || this.socket.destroyed) return Promise.reject(new MeshError('disconnected', 'the forwarded request is over'));
    if (this.socket.write(encodeFrame(kind, body))) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = (): void => {
        this.socket.off('drain', done);
        this.socket.off('close', gone);
        resolve();
      };
      const gone = (): void => {
        this.socket.off('drain', done);
        reject(new MeshError('disconnected', 'the forwarded request is over'));
      };
      this.socket.on('drain', done);
      this.socket.once('close', gone);
    });
  }

  sendJson(kind: FrameKind, value: unknown): void {
    if (!this.closed && !this.socket.destroyed) this.socket.write(encodeJsonFrame(kind, value));
  }

  pause(): void {
    this.socket.pause();
  }

  resume(): void {
    this.socket.resume();
  }

  /** Lets queued frames out, then closes */
  end(): void {
    this.socket.end();
  }

  destroy(error: Error | null = null): void {
    this.finish(error);
    this.socket.destroy();
  }

  private finish(error: Error | null): void {
    if (this.ended !== undefined) return;
    this.ended = error;
    for (const listener of this.endListeners) listener(error);
    this.endListeners.clear();
  }
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
}

function headersOf(value: unknown): ForwardHeaders {
  const out: ForwardHeaders = {};
  if (!isRecord(value)) return out;
  for (const [key, header] of Object.entries(value)) if (typeof header === 'string') out[key] = header;
  return out;
}

function errorFrame(body: Buffer): MeshError {
  const value = parseJson(body);
  const reason = isRecord(value) && typeof value.reason === 'string' ? value.reason : 'forward-failed';
  const message = isRecord(value) && typeof value.message === 'string' ? value.message : 'the forwarded request failed';
  return new MeshError(reason, message);
}

/** A body to send: bytes, text or a stream of either */
export type ForwardBody = Buffer | string | AsyncIterable<Buffer | string>;

async function sendBody(tunnel: Tunnel, body: ForwardBody | undefined): Promise<void> {
  const piece = async (chunk: Buffer | string): Promise<void> => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    for (let at = 0; at < bytes.length; at += MAX_DATA) await tunnel.send(FRAME.DATA, bytes.subarray(at, at + MAX_DATA));
  };
  if (body !== undefined) {
    if (typeof body === 'string' || Buffer.isBuffer(body)) await piece(body);
    else for await (const chunk of body) await piece(chunk);
  }
  await tunnel.send(FRAME.END);
}

/**
 * A body coming through the tunnel, as a stream that holds the tunnel back while it is not read.
 * `last`: it is the last thing the tunnel carries (an answer), so its end closes the tunnel; a
 * request's body is followed by the answer this side writes.
 */
function bodyStream(tunnel: Tunnel, last: boolean): { stream: Readable; frame(frame: Frame): void } {
  let done = false;
  const stream = new Readable({
    read: () => tunnel.resume(),
    destroy: (error, callback) => {
      // Read no further: the daemons give the request up on both sides
      if (!done) tunnel.destroy();
      callback(error);
    },
  });
  // A body nobody listens to for errors must not take the process down when the other side leaves;
  // a reader still gets the error (an iterator throws it, a pipeline fails with it)
  stream.on('error', () => undefined);
  tunnel.onEnd((error) => {
    if (done) return;
    done = true;
    stream.destroy(error ?? new MeshError('forward-failed', 'the forwarded body broke off'));
  });
  return {
    stream,
    frame: (frame) => {
      if (done) return;
      if (frame.kind === FRAME.DATA) {
        if (!stream.push(frame.body)) tunnel.pause();
      } else if (frame.kind === FRAME.END) {
        done = true;
        stream.push(null);
        if (last) tunnel.end();
      } else if (frame.kind === FRAME.ERROR) {
        done = true;
        stream.destroy(errorFrame(frame.body));
        tunnel.destroy();
      } else {
        done = true;
        stream.destroy(new MeshError('bad-frame', `a frame of kind ${frame.kind} in an answer`));
        tunnel.destroy();
      }
    },
  };
}

// ---------- WebSockets ----------

/** A WebSocket tunnelled to another device (or from it), message by message */
export interface ForwardSocket {
  /** Sends one message; a string goes as text, bytes as binary */
  send(data: string | Buffer): void;
  /** Closes it; the other side answers with its own close */
  close(code?: number, reason?: string): void;
  onMessage(listener: (data: string | Buffer) => void): () => void;
  /** Once, with the close the other side sent, or 1006 when the tunnel went away without one */
  onClose(listener: (code: number, reason: string) => void): () => void;
}

class TunnelSocket implements ForwardSocket {
  private readonly messages = new Set<(data: string | Buffer) => void>();
  /** Messages that came before anyone listened (right behind the 101): handed to the first listener */
  private backlog: Array<string | Buffer> = [];
  private readonly closes = new Set<(code: number, reason: string) => void>();
  private sentClose = false;
  private closedWith: { code: number; reason: string } | null = null;

  constructor(private readonly tunnel: Tunnel) {
    tunnel.onFrame((frame) => this.frame(frame));
    tunnel.onEnd(() => this.closed(1006, 'the device went away'));
  }

  send(data: string | Buffer): void {
    if (this.sentClose || this.closedWith) return;
    const text = typeof data === 'string';
    const bytes = text ? Buffer.from(data) : data;
    if (bytes.length > MAX_DATA) throw new MeshError('too-large', `a WebSocket message of at most ${MAX_DATA} bytes`);
    void this.tunnel.send(text ? FRAME.WS_TEXT : FRAME.WS_BINARY, bytes).catch(() => undefined);
  }

  close(code = 1000, reason = ''): void {
    if (this.sentClose || this.closedWith) return;
    this.sentClose = true;
    this.tunnel.sendJson(FRAME.WS_CLOSE, { code, reason });
    // The other side answers with its close; one that does not is given up
    setTimeout(() => this.tunnel.destroy(), 5_000).unref();
  }

  onMessage(listener: (data: string | Buffer) => void): () => void {
    this.messages.add(listener);
    const early = this.backlog;
    this.backlog = [];
    for (const data of early) listener(data);
    return () => this.messages.delete(listener);
  }

  private message(data: string | Buffer): void {
    if (this.messages.size === 0) this.backlog.push(data);
    else for (const listener of this.messages) listener(data);
  }

  onClose(listener: (code: number, reason: string) => void): () => void {
    if (this.closedWith) {
      listener(this.closedWith.code, this.closedWith.reason);
      return () => undefined;
    }
    this.closes.add(listener);
    return () => this.closes.delete(listener);
  }

  private frame(frame: Frame): void {
    if (frame.kind === FRAME.WS_TEXT) this.message(frame.body.toString('utf8'));
    else if (frame.kind === FRAME.WS_BINARY) this.message(frame.body);
    else if (frame.kind === FRAME.WS_CLOSE) {
      const value = parseJson(frame.body);
      const code = isRecord(value) && typeof value.code === 'number' ? value.code : 1005;
      const reason = isRecord(value) && typeof value.reason === 'string' ? value.reason : '';
      if (!this.sentClose) {
        this.sentClose = true;
        this.tunnel.sendJson(FRAME.WS_CLOSE, { code, reason });
      }
      this.closed(code, reason);
      this.tunnel.end();
    } else {
      this.closed(1006, frame.kind === FRAME.ERROR ? errorFrame(frame.body).message : 'a frame out of place');
      this.tunnel.destroy();
    }
  }

  private closed(code: number, reason: string): void {
    if (this.closedWith) return;
    this.closedWith = { code, reason };
    for (const listener of this.closes) listener(code, reason);
    this.closes.clear();
  }
}

// ---------- The entry side ----------

export interface ForwardClientOptions {
  /** The daemon's socket (`MeshService.socketPath`) */
  socketPath: string;
  /** The API version this core's web speaks; `API_VERSION` by default */
  apiVersion?: number;
  /** The user the socket file must belong to; this process's by default */
  expectedUid?: number;
  /** How long the daemon has to answer `forward.open`, and the device to answer with a head; 30 s by default */
  timeoutMs?: number;
}

export interface ForwardRequestInit {
  method?: string;
  /** Under `/api/`, with its query; the daemon refuses anything else (`bad-path`) */
  path: string;
  /** Only an allowlist reaches the device (`accept`, `content-type`, `last-event-id`, `range`, …) */
  headers?: ForwardHeaders;
  body?: ForwardBody;
  signal?: AbortSignal;
  /**
   * Whether a GET or HEAD without a body is asked once more when the connection to the device is
   * lost before its answer's head (`connection-lost`); on by default. A caller that retries the
   * whole answer itself (`retryWhenLost`) turns it off, so a request is asked again only once.
   */
  retry?: boolean;
}

/** The connection to the device went away under the request (the daemon's `connection-lost`), rather than the device saying no */
export function connectionLost(error: unknown): boolean {
  return error instanceof MeshError && error.reason === 'connection-lost';
}

const IDEMPOTENT: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/**
 * Runs `attempt`, and once more when the connection to the device was lost on the way and asking
 * again changes nothing on the device: a GET or HEAD with no body, not given up. Two devices that
 * dialled each other at once, or a connection the device replaced, cost a page one more round trip
 * instead of half an answer.
 */
export async function retryWhenLost<T>(init: { method?: string; body?: unknown; signal?: AbortSignal }, attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!connectionLost(error) || init.body !== undefined || !IDEMPOTENT.has((init.method ?? 'GET').toUpperCase()) || init.signal?.aborted) throw error;
    return attempt();
  }
}

export interface ForwardResponse {
  device: string;
  deviceName: string;
  /** How the request travels, as the daemon said; null from a daemon that does not say */
  via: MeshVia | null;
  /** Through a relay: paced, with a body limit of its own, and worth telling the person (plan §7.6d) */
  slow: boolean;
  status: number;
  headers: ForwardHeaders;
  /** Streamed as the device's core writes it; destroying it gives the request up on both devices */
  body: Readable;
}

export interface ForwardSocketInit {
  path: string;
  headers?: ForwardHeaders;
  signal?: AbortSignal;
}

export class ForwardClient {
  constructor(private readonly opts: ForwardClientOptions) {}

  /**
   * Sends a request to `device` and resolves with the head of its answer, the body streaming
   * behind it. A device that is off, revoked or out of the version range is refused at once, with
   * a `MeshError` whose reason says which (`device-offline`, `device-revoked`, `version-mismatch`,
   * `not-serving`, `bad-path`, …); an answer that breaks off destroys the body with one
   * (`connection-lost` when the connection to the device went away). A GET or HEAD without a body
   * whose connection is lost before the head is asked once more (`retry`).
   */
  async request(device: string, init: ForwardRequestInit): Promise<ForwardResponse> {
    if (init.retry === false) return this.requestOnce(device, init);
    return retryWhenLost(init, () => this.requestOnce(device, init));
  }

  private async requestOnce(device: string, init: ForwardRequestInit): Promise<ForwardResponse> {
    const { result, tunnel } = await this.open(device, 'http', init.method ?? 'GET', init.path, init.headers, init.signal);
    const name = isRecord(result) && typeof result.name === 'string' ? result.name : '';
    const via: MeshVia | null = isRecord(result) && (result.via === 'relay' || result.via === 'direct') ? result.via : null;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        tunnel.destroy();
        reject(new MeshError('timeout', 'the device did not answer'));
      }, this.opts.timeoutMs ?? 30_000);
      let body: ReturnType<typeof bodyStream> | null = null;
      let answered = false;
      // Frames first: an answer that came with the daemon's line is read before its connection's end
      tunnel.onFrame((frame) => {
        if (body) return body.frame(frame);
        clearTimeout(timer);
        if (frame.kind === FRAME.HEAD) {
          const head = parseJson(frame.body);
          const status = isRecord(head) && typeof head.status === 'number' ? head.status : 0;
          if (status < 100 || status > 599) {
            tunnel.destroy();
            return reject(new MeshError('bad-frame', 'a head that is not one'));
          }
          body = bodyStream(tunnel, true);
          answered = true;
          resolve({ device, deviceName: name, via, slow: via === 'relay', status, headers: headersOf(isRecord(head) ? head.headers : null), body: body.stream });
        } else {
          answered = true;
          reject(frame.kind === FRAME.ERROR ? errorFrame(frame.body) : new MeshError('bad-frame', `a frame of kind ${frame.kind} before the head`));
          tunnel.destroy();
        }
      });
      tunnel.onEnd((error) => {
        clearTimeout(timer);
        if (!answered) reject(error ?? new MeshError('forward-failed', 'the forwarded request ended without an answer'));
      });
      sendBody(tunnel, init.body).catch((error: unknown) => {
        // The answer may already say why (a body over the limit); otherwise the request is given up
        if (!tunnel.closed && !(error instanceof MeshError)) tunnel.destroy(new MeshError('aborted', errorMessage(error)));
      });
    });
  }

  /** Opens a WebSocket on `device`; rejects with `not-upgraded` when its core answers anything but 101 */
  async socket(device: string, init: ForwardSocketInit): Promise<ForwardSocket> {
    const { tunnel } = await this.open(device, 'ws', 'GET', init.path, init.headers, init.signal);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        tunnel.destroy();
        reject(new MeshError('timeout', 'the device did not answer'));
      }, this.opts.timeoutMs ?? 30_000);
      let opened = false;
      let answered = false;
      tunnel.onFrame((frame) => {
        clearTimeout(timer);
        answered = true;
        const head = frame.kind === FRAME.HEAD ? parseJson(frame.body) : null;
        if (isRecord(head) && head.status === 101) {
          opened = true;
          // Frames that came behind the head go to the socket, in order
          resolve(new TunnelSocket(tunnel));
          return;
        }
        if (frame.kind === FRAME.ERROR) reject(errorFrame(frame.body));
        else reject(new MeshError('not-upgraded', `the device answered ${isRecord(head) ? String(head.status) : 'no head'} instead of opening the WebSocket`));
        tunnel.destroy();
      });
      tunnel.onEnd((error) => {
        clearTimeout(timer);
        if (!opened && !answered) reject(error ?? new MeshError('forward-failed', 'the WebSocket ended before it opened'));
      });
    });
  }

  private open(device: string, kind: ForwardKind, method: string, path: string, headers: ForwardHeaders | undefined, signal: AbortSignal | undefined): Promise<OpenedTunnel> {
    const params = { device, kind, method, path, headers: headers ?? {}, apiVersion: this.opts.apiVersion ?? API_VERSION };
    return openTunnel(this.opts.socketPath, 'forward.open', params, { expectedUid: this.opts.expectedUid, timeoutMs: this.opts.timeoutMs ?? 30_000, signal });
  }
}

// ---------- The target side ----------

export interface ForwardInboundRequest {
  /** The daemon's id for it */
  id: string;
  from: ForwardClaim;
  /** What it acts as here: the person, through that device */
  actor: DeviceActor;
  kind: ForwardKind;
  method: string;
  path: string;
  /** Only the allowlisted headers; never a credential, a cookie or anything that could pass for the claim */
  headers: ForwardHeaders;
  /** The request's body; already ended for a WebSocket */
  body: Readable;
}

/** The answer to a forwarded request; the device that asked streams it as it is written */
export interface ForwardReply {
  /** Once, before any body */
  head(status: number, headers?: ForwardHeaders): void;
  /** Resolves when the tunnel takes more: an event stream waits on it instead of buffering */
  write(chunk: Buffer | string): Promise<void>;
  end(chunk?: Buffer | string): void;
  /** Ends the answer with an error instead of a body's end */
  fail(reason: string, message: string): void;
  /** Whether the asker is gone (or the answer over) */
  readonly closed: boolean;
  /** The asker left before the answer's end: stop writing */
  onClose(listener: () => void): () => void;
}

export interface ForwardUpgrade {
  /** Opens the WebSocket (`101`) */
  accept(headers?: ForwardHeaders): ForwardSocket;
  /** Answers with a status instead (`401`, `404`, …) */
  refuse(status: number, body?: string): void;
}

/** What the routes mount to serve the person's other devices */
export interface ForwardInboundHandler {
  http(request: ForwardInboundRequest, reply: ForwardReply): void | Promise<void>;
  /** WebSockets (the terminal's); without it, each is refused with 404 */
  socket?(request: ForwardInboundRequest, upgrade: ForwardUpgrade): void | Promise<void>;
}

export interface ForwardServerOptions {
  socketPath: string;
  handler: ForwardInboundHandler;
  /** The range announced to the person's devices; this core's `API_VERSION_MIN..=API_VERSION` by default */
  apiVersion?: MeshApiRange;
  expectedUid?: number;
  log?(message: string): void;
}

function isClaim(value: unknown): value is ForwardClaim {
  return isRecord(value) && typeof value.person === 'string' && typeof value.device === 'string' && value.device.length > 0 && typeof value.deviceName === 'string';
}

class TunnelReply implements ForwardReply {
  private headSent = false;
  private finished = false;
  private readonly closeListeners = new Set<() => void>();

  constructor(private readonly tunnel: Tunnel) {
    tunnel.onEnd(() => {
      const early = !this.finished;
      this.finished = true;
      if (early) for (const listener of this.closeListeners) listener();
      this.closeListeners.clear();
    });
  }

  get closed(): boolean {
    return this.finished || this.tunnel.closed;
  }

  get started(): boolean {
    return this.headSent;
  }

  head(status: number, headers: ForwardHeaders = {}): void {
    if (this.headSent || this.closed) return;
    this.headSent = true;
    this.tunnel.sendJson(FRAME.HEAD, { status, headers });
  }

  async write(chunk: Buffer | string): Promise<void> {
    if (!this.headSent) this.head(200);
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    for (let at = 0; at < bytes.length && !this.closed; at += MAX_DATA) await this.tunnel.send(FRAME.DATA, bytes.subarray(at, at + MAX_DATA));
  }

  end(chunk?: Buffer | string): void {
    if (this.closed) return;
    if (!this.headSent) this.head(200);
    const last = chunk === undefined ? Promise.resolve() : this.write(chunk);
    void last.then(
      () => {
        if (this.closed) return;
        this.finished = true;
        void this.tunnel.send(FRAME.END).catch(() => undefined);
        this.tunnel.end();
      },
      () => undefined,
    );
  }

  fail(reason: string, message: string): void {
    if (this.closed) return;
    this.finished = true;
    this.tunnel.sendJson(FRAME.ERROR, { reason, message });
    this.tunnel.end();
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }
}

export class ForwardServer {
  private readonly client: MeshRpcClient;
  private servingNow = false;

  constructor(private readonly opts: ForwardServerOptions) {
    this.client = new MeshRpcClient({
      socketPath: opts.socketPath,
      expectedUid: opts.expectedUid,
      // Every connection serves again: a daemon restarted on the same socket forgot this core
      onConnect: () => {
        void this.client.call('forward.serve', { apiVersion: opts.apiVersion ?? LOCAL_API_RANGE }).then(
          () => {
            this.servingNow = true;
          },
          (error: unknown) => opts.log?.(`mesh forward: could not serve: ${errorMessage(error)}`),
        );
      },
      onDisconnect: () => {
        this.servingNow = false;
      },
      onRefusedSocket: (message) => opts.log?.(`mesh forward: ${message}`),
      onNotification: (method, params) => {
        if (method === 'forward.incoming' && isRecord(params) && typeof params.id === 'string') void this.take(params.id);
      },
    });
  }

  /** Whether the daemon was told this core serves forwarded requests, on the connection up now */
  get serving(): boolean {
    return this.servingNow && this.client.connected;
  }

  start(): void {
    this.client.start();
  }

  /** Stops serving: requests on their way are refused (`not-serving`) by the daemon */
  stop(): void {
    this.servingNow = false;
    this.client.stop();
  }

  private async take(id: string): Promise<void> {
    let opened: OpenedTunnel;
    try {
      opened = await openTunnel(this.opts.socketPath, 'forward.accept', { id }, { expectedUid: this.opts.expectedUid, timeoutMs: 10_000 });
    } catch (error) {
      this.opts.log?.(`mesh forward: could not take ${id}: ${errorMessage(error)}`);
      return;
    }
    const { result, tunnel } = opened;
    if (!isRecord(result) || !isClaim(result.from) || (result.kind !== 'http' && result.kind !== 'ws') || typeof result.method !== 'string' || typeof result.path !== 'string') {
      tunnel.destroy();
      this.opts.log?.(`mesh forward: the daemon's answer to forward.accept ${id} has the wrong shape`);
      return;
    }
    const kind: ForwardKind = result.kind;
    const body = kind === 'http' ? bodyStream(tunnel, false) : null;
    const request: ForwardInboundRequest = {
      id,
      from: { person: result.from.person, device: result.from.device, deviceName: result.from.deviceName },
      actor: deviceActor(result.from.device),
      kind,
      method: result.method,
      path: result.path,
      headers: headersOf(result.headers),
      body: body?.stream ?? Readable.from([]),
    };
    if (!body) return this.upgrade(request, tunnel);
    tunnel.onFrame((frame) => body.frame(frame));
    const reply = new TunnelReply(tunnel);
    try {
      await this.opts.handler.http(request, reply);
    } catch (error) {
      if (!reply.started) reply.fail('target-failed', errorMessage(error));
      else tunnel.destroy();
    }
  }

  private async upgrade(request: ForwardInboundRequest, tunnel: Tunnel): Promise<void> {
    let answered = false;
    const upgrade: ForwardUpgrade = {
      accept: (headers = {}) => {
        if (answered) throw new MeshError('bad-state', 'the WebSocket was already answered');
        answered = true;
        tunnel.sendJson(FRAME.HEAD, { status: 101, headers });
        return new TunnelSocket(tunnel);
      },
      refuse: (status, text = '') => {
        if (answered) return;
        answered = true;
        tunnel.sendJson(FRAME.HEAD, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        if (text) void tunnel.send(FRAME.DATA, text).catch(() => undefined);
        void tunnel.send(FRAME.END).catch(() => undefined);
        tunnel.end();
      },
    };
    try {
      if (this.opts.handler.socket) await this.opts.handler.socket(request, upgrade);
      else upgrade.refuse(404, 'no WebSocket is served here');
    } catch (error) {
      if (!answered) upgrade.refuse(500, errorMessage(error));
    }
  }
}
