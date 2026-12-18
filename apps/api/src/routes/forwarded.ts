import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest, InjectOptions } from 'fastify';
import type { WebSocket } from 'ws';
import { MeshError, checkForwardPath, deviceForbidden, isDeviceActor, readJsonAnswer, type Core, type DeviceAnswer, type DeviceCall, type ForwardInboundHandler, type ForwardInboundRequest, type ForwardReply, type ForwardUpgrade } from '@claudio/core';
import type { InProcessClaims } from '../security.ts';

/**
 * The target side of the device gateway (docs/mesh-devices.md): a request another of the person's
 * devices forwarded, mounted into this app's own routes as the actor `device:<id>`, so this
 * device's own guard, routes, authorisation and audit decide, exactly as for a request of its own.
 * It is injected in-process: it never touches a socket of this server, and the actor rides in a
 * one-use claim only this process can hand out, never in a header the network could send.
 */

/** The header an in-process request carries its claim in; one the network sends opens nothing and is dropped */
const CLAIM_HEADER = 'x-claudio-in-process-claim';
/** A claim is taken by the guard within the same tick; a minute is only a bound on what is held */
const CLAIM_TTL_MS = 60_000;
const MAX_CLAIMS = 4096;

/**
 * The name and peer a mounted request shows. Not loopback, so nothing that trusts this machine (the
 * terminal's local rule, the desktop secret, a chat token's local check) mistakes it for a local
 * process; and the origin is its own, so the routes that compare `Origin` with `Host` (a terminal
 * ticket and its socket) see one page, as Servers' gateway shows a remote its own origin, and one
 * per device (`mountHost`).
 */
const MOUNT_HOST = 'claudio-mesh.invalid';
const MOUNT_PEER = 'claudio-mesh';

/**
 * The host a mounted request shows: its own per device, so what a device's request was handed (a
 * terminal ticket, bound to its origin) opens nothing for another device. A device id is 64
 * hexadecimal characters, one more than a DNS label holds, so it is written as two labels.
 */
export function mountHost(actor: string): string {
  const device = isDeviceActor(actor) ? actor.slice('device:'.length).toLowerCase() : null;
  return device && /^[0-9a-f]{64}$/.test(device) ? `${device.slice(0, 32)}.${device.slice(32)}.${MOUNT_HOST}` : MOUNT_HOST;
}

/** The claims of requests mounted in-process, each for one request and one use */
export class InProcessClaimStore implements InProcessClaims {
  private readonly held = new Map<string, { actor: string; expires: number }>();

  issue(actor: string): string {
    const now = Date.now();
    for (const [key, held] of this.held) if (held.expires <= now) this.held.delete(key);
    if (this.held.size >= MAX_CLAIMS) {
      const oldest = this.held.keys().next();
      if (!oldest.done) this.held.delete(oldest.value);
    }
    const claim = randomBytes(32).toString('base64url');
    this.held.set(claim, { actor, expires: now + CLAIM_TTL_MS });
    return claim;
  }

  take(req: FastifyRequest): string | null {
    const presented = req.headers[CLAIM_HEADER];
    if (presented === undefined) return null;
    // No route ever sees it, whoever sent it
    delete req.headers[CLAIM_HEADER];
    if (typeof presented !== 'string') return null;
    const held = this.held.get(presented);
    if (!held) return null;
    this.held.delete(presented);
    return held.expires > Date.now() ? held.actor : null;
  }

  headers(actor: string): Record<string, string> {
    const host = mountHost(actor);
    return { host, origin: `http://${host}`, [CLAIM_HEADER]: this.issue(actor) };
  }
}

/**
 * An in-process request that ends when `signal` aborts: the answer is destroyed, which closes it as a
 * client leaving closes a real one (an event stream stops, a long read gives up). The signal is not
 * handed to `inject` itself: light-my-request ties it to the answer's stream before anyone reads
 * it, and an abort there is an error nobody listens to, which takes the process down.
 */
async function injectUntil(app: FastifyInstance, options: InjectOptions, signal: AbortSignal): Promise<Awaited<ReturnType<FastifyInstance['inject']>>> {
  if (signal.aborted) throw new MeshError('aborted', 'the request was given up');
  const res = await app.inject({ ...options, payloadAsStream: true });
  const answer = res.raw.res;
  const end = (): void => {
    answer.destroy();
  };
  if (signal.aborted) end();
  else {
    signal.addEventListener('abort', end, { once: true });
    answer.once('close', () => signal.removeEventListener('abort', end));
  }
  return res;
}

/** Asks this device itself, as `actor`: the aggregated views' part for this device. Read as it streams, never past `call.maxBytes` */
export async function askHere(app: FastifyInstance, claims: InProcessClaimStore, actor: string, call: DeviceCall): Promise<DeviceAnswer> {
  const res = await injectUntil(
    app,
    {
      method: call.method,
      url: call.path,
      remoteAddress: MOUNT_PEER,
      headers: { accept: 'application/json', ...(call.body === undefined ? {} : { 'content-type': 'application/json' }), ...claims.headers(actor) },
      ...(call.body === undefined ? {} : { payload: JSON.stringify(call.body) }),
    },
    call.signal,
  );
  const read = await readJsonAnswer(res.stream(), call.maxBytes, call.signal);
  return { status: res.statusCode, ...read };
}

/**
 * The request body as the route will read it, or null when there is none. The daemons carry no
 * `Content-Length`, and Fastify reads no body without one, so a body that has bytes is handed on
 * chunked and an empty one not at all (a bodyless `POST` keeps answering as it does directly).
 */
async function bodyOf(body: Readable): Promise<Readable | null> {
  const iterator = body[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) return null;
  return Readable.from(
    (async function* rest() {
      yield first.value as Buffer;
      for (;;) {
        const next = await iterator.next();
        if (next.done) return;
        yield next.value as Buffer;
      }
    })(),
  );
}

function refuse(reply: ForwardReply, status: number, code: string, error: string): void {
  reply.head(status, { 'content-type': 'application/json; charset=utf-8' });
  reply.end(JSON.stringify({ error, code }));
}

/** The answer's headers as strings; the daemon keeps only its allowlist of them */
function stringHeaders(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === 'string') out[name] = value;
    else if (typeof value === 'number') out[name] = String(value);
    else if (Array.isArray(value)) out[name] = value.join(', ');
  }
  return out;
}

/** Checked again here, whatever the daemons checked: the path, and what a device may never reach */
function refusalOf(request: ForwardInboundRequest): { status: number; code: string; error: string } | null {
  const bare = request.path.split('?')[0] ?? request.path;
  return checkForwardPath(bare) ?? deviceForbidden(request.method, bare);
}

async function serveHttp(app: FastifyInstance, claims: InProcessClaimStore, request: ForwardInboundRequest, reply: ForwardReply): Promise<void> {
  const refused = refusalOf(request);
  if (refused) return refuse(reply, refused.status, refused.code, refused.error);
  const abort = new AbortController();
  reply.onClose(() => abort.abort());
  const body = request.method === 'GET' || request.method === 'HEAD' ? null : await bodyOf(request.body);
  const res = await injectUntil(
    app,
    {
      method: request.method as InjectOptions['method'],
      url: request.path,
      remoteAddress: MOUNT_PEER,
      headers: { ...request.headers, ...(body ? { 'transfer-encoding': 'chunked' } : {}), ...claims.headers(request.actor) },
      ...(body ? { payload: body } : {}),
    },
    abort.signal,
  );
  reply.head(res.statusCode, stringHeaders(res.headers));
  const stream = res.stream();
  try {
    for await (const chunk of stream) {
      if (reply.closed) break;
      await reply.write(chunk as Buffer);
    }
  } catch {
    // The asker left, or the route broke its answer off: the tunnel ends below either way
  }
  if (reply.closed) {
    stream.destroy();
    abort.abort();
    return;
  }
  reply.end();
}

/** What `@fastify/websocket` decorates the app with; absent where no WebSocket is served (headless) */
type InjectWS = (path: string, upgradeContext: Record<string, unknown>) => Promise<WebSocket>;

/** A close code a WebSocket may send: 1005 and 1006 only describe what happened */
const sendableCode = (code: number): number => (code === 1000 || (code >= 3000 && code <= 4999) || (code >= 1001 && code <= 1014 && code !== 1005 && code !== 1006) ? code : 1000);

async function serveSocket(injectWS: InjectWS, claims: InProcessClaimStore, request: ForwardInboundRequest, upgrade: ForwardUpgrade): Promise<void> {
  const refused = refusalOf(request);
  if (refused) return upgrade.refuse(refused.status, JSON.stringify({ error: refused.error, code: refused.code }));
  let ws: WebSocket;
  try {
    ws = await injectWS(request.path, {
      headers: { ...request.headers, ...claims.headers(request.actor) },
      // The peer the guard and the terminal's gate read: not this machine
      socket: { remoteAddress: MOUNT_PEER, remotePort: 0, localPort: 0, encrypted: false, destroy: () => undefined },
    });
  } catch (error) {
    const status = Number(/(\d{3})/.exec(error instanceof Error ? error.message : '')?.[1] ?? 502);
    return upgrade.refuse(status >= 400 && status < 600 ? status : 502, JSON.stringify({ error: 'the socket was refused here', code: 'forward.socket-refused' }));
  }
  const tunnel = upgrade.accept();
  ws.on('message', (data: Buffer, binary: boolean) => {
    try {
      tunnel.send(binary ? data : data.toString('utf8'));
    } catch {
      ws.close(1009, 'message too large');
    }
  });
  ws.on('close', (code: number, reason: Buffer) => tunnel.close(sendableCode(code), reason.toString('utf8')));
  ws.on('error', () => ws.terminate());
  tunnel.onMessage((data) => {
    if (ws.readyState === ws.OPEN) ws.send(data);
  });
  tunnel.onClose((code, reason) => {
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(sendableCode(code), reason);
  });
}

/** The handler the mesh serves the person's other devices with, mounted into `app` */
export function forwardedHandler(app: FastifyInstance, claims: InProcessClaimStore): ForwardInboundHandler {
  const injectWS = app.hasDecorator('injectWS') ? ((app as unknown as { injectWS: InjectWS }).injectWS.bind(app) as InjectWS) : null;
  return {
    http: (request, reply) => serveHttp(app, claims, request, reply),
    ...(injectWS ? { socket: (request: ForwardInboundRequest, upgrade: ForwardUpgrade) => serveSocket(injectWS, claims, request, upgrade) } : {}),
  };
}

/** Serves forwarded requests once the app is ready, and stops with it */
export function serveForwardedRequests(app: FastifyInstance, core: Core, claims: InProcessClaimStore): void {
  app.addHook('onReady', async () => {
    core.mesh.serveForwarded(forwardedHandler(app, claims));
  });
  app.addHook('preClose', async () => {
    core.mesh.serveForwarded(null);
  });
}
