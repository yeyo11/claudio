import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import {
  FORWARD_MAX_BODY,
  forwardFailure,
  forwardRequestHeaders,
  forwardResponseHeaders,
  forwardTarget,
  isDeviceActor,
  isForwardRefusal,
  queryWithoutToken,
  retryWhenLost,
  type Core,
  type ForwardResponse,
  type ForwardSocket,
} from '@claudio/core';
import type { AuthMode } from '@claudio/shared';
import { isOwnerActor, type Guard } from '../security.ts';
import { TICKET_TTL_MS, originAllowed } from '../terminal-socket.ts';
import { UPLOAD_BODY_LIMIT } from './uploads.ts';

/**
 * The device gateway, entry side (docs/mesh-devices.md): `/api/forward/:device/api/*` is another of
 * the person's devices' `/api/*`, reached over the mesh daemons (plan §7.5). It keeps the lessons of
 * Servers' gateway, the feature it replaced (docs/decisions/remove-servers.md): the browser only talks to this device; the path stays
 * under `/api/` however it is decoded; one hop; this device's `Authorization`, cookies, `Origin` and
 * `X-Forwarded-*` stay here; a redirect is never followed; `Set-Cookie`, CORS and every header that
 * acts on this origin are dropped; a content type a browser would run becomes a download; and a
 * device out of the version range is refused with the side to update.
 */

export const FORWARD_URL = '/forward/:device/*';
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
const TICKET_ROUTE = /^\/api\/terminals\/([^/]+)\/ticket$/;
const SOCKET_ROUTE = /^\/api\/terminals\/([^/]+)\/socket$/;
const TICKET_LIMIT = 16 * 1024;
const MAX_RELAYED_TICKETS = 1024;
/** How long a socket opened on the device waits for the browser's side to be bridged to it */
const BRIDGE_WAIT_MS = 10_000;

/**
 * The largest page of JSON read whole before it is answered. The device views ask for pages well under
 * it (the My devices page of a busy repository is tens of KB); a larger answer streams on as it came.
 */
export const WHOLE_PAGE_BYTES = 8 * 1024 * 1024;

const hash = (ticket: string): string => createHash('sha256').update(ticket).digest('hex');

/**
 * The largest request body relayed: the largest the API takes as an upload of its own, a file
 * (`POST /uploads`) or a workspace archive. The gateway hands the body on without parsing it, so this
 * is the only bound on what one request makes this device stream into another.
 */
export const gatewayBodyLimit = (core: Core): number => Math.max(UPLOAD_BODY_LIMIT, core.workspaces.settings.maxCompressedBytes);

/**
 * The device terminal tickets this entry saw minted through the gateway, bound to the device, the
 * terminal, the actor who asked and the page's origin, for 30 s and one use. A browser's WebSocket
 * cannot carry this device's token, so only a ticket this device saw minted opens the relayed socket:
 * nobody can use the entry to try tickets on another device.
 */
class RelayedTickets {
  private readonly held = new Map<string, { device: string; terminal: string; actor: string; origin: string | null; expires: number }>();

  record(ticket: string, device: string, terminal: string, actor: string, origin: string | null): void {
    const now = Date.now();
    for (const [key, held] of this.held) if (held.expires <= now) this.held.delete(key);
    if (this.held.size >= MAX_RELAYED_TICKETS) {
      const oldest = this.held.keys().next();
      if (!oldest.done) this.held.delete(oldest.value);
    }
    this.held.set(hash(ticket), { device, terminal, actor, origin, expires: now + TICKET_TTL_MS });
  }

  /** The actor, or null; spent whatever the answer */
  consume(ticket: string, device: string, terminal: string, origin: string | null): string | null {
    const key = hash(ticket);
    const held = this.held.get(key);
    if (!held) return null;
    this.held.delete(key);
    if (held.expires <= Date.now() || held.device !== device || held.terminal !== terminal || held.origin === null || held.origin !== origin) return null;
    return held.actor;
  }
}

/** The body as it arrives, counted and never held; past `limit` the copy fails, which ends the forwarded request with it */
function counted(source: Readable, limit: number, over: () => void): Transform {
  let size = 0;
  const copy = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > limit) {
        over();
        callback(new Error('the body is larger than the gateway relays'));
        return;
      }
      callback(null, chunk);
    },
  });
  source.once('error', (error) => copy.destroy(error));
  source.pipe(copy);
  return copy;
}

/**
 * A successful JSON answer read whole, up to `limit`: a connection lost inside it fails here, where
 * the request can still be asked again, instead of after the browser got half a page. Past the limit,
 * what was read and the rest stream on; anything else (an event stream, a file) is left as it is (null).
 */
async function readPage(res: ForwardResponse, limit: number): Promise<Buffer | Readable | null> {
  const type = res.headers['content-type'] ?? '';
  if (res.status < 200 || res.status >= 300 || !type.toLowerCase().startsWith('application/json')) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  const pieces = res.body[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  for (;;) {
    const next = await pieces.next();
    if (next.done) return Buffer.concat(chunks);
    chunks.push(next.value);
    size += next.value.length;
    if (size > limit) break;
  }
  return Readable.from(
    (async function* rest() {
      yield* chunks;
      for (;;) {
        const next = await pieces.next();
        if (next.done) return;
        yield next.value;
      }
    })(),
  );
}

async function readLimited(body: Readable, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      body.destroy();
      return null;
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

interface Refusal {
  status: number;
  code: string;
  error: string;
  update?: 'device' | 'this';
}

/**
 * Only the person, signed in, and only from where they stand: a device's forwarded request driving
 * this gateway would be a second hop, the desktop shell's or a chat's credential
 * is not the person's, and with authentication off nobody is.
 */
export function gatewayCallerRefusal(actor: string | null, mode: AuthMode): Refusal | null {
  if (isDeviceActor(actor)) return { status: 403, code: 'forward.one-hop', error: 'a forwarded request cannot reach another device through this one (one hop)' };
  // Under `none` every process of this machine (another user, a chat without its token, a page's
  // `<img>` on localhost) is `local`, and the gateway would make each the owner of every device
  if (mode === 'none') return { status: 403, code: 'forward.needs-auth', error: 'reaching your other devices needs this Claudio to ask for a sign-in: turn on token or OIDC authentication' };
  if (!isOwnerActor(actor)) return { status: 403, code: 'forward.not-owner', error: 'only the person reaches their other devices' };
  return null;
}

export const forwardRoutes: FastifyPluginAsync<{ core: Core; guard: Guard }> = async (app, { core, guard }) => {
  // The body goes to the device as it arrived: no parser here reads it; `relay` counts it against the cap
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (_req, _payload, done) => done(null));

  const tickets = new RelayedTickets();
  const sockets = new WeakMap<FastifyRequest, ForwardSocket>();
  const live = new Set<() => void>();
  app.addHook('preClose', (done) => {
    for (const end of live) end();
    done();
  });

  const send = (reply: FastifyReply, refusal: Refusal): FastifyReply =>
    reply.status(refusal.status).send({ error: refusal.error, code: refusal.code, ...(refusal.update ? { update: refusal.update } : {}) });

  /** A forwarding error as its status and code; a version mismatch names the side to update from the device's range */
  const failure = async (reply: FastifyReply, device: string, error: unknown): Promise<FastifyReply> => {
    const known = await core.mesh.myDevices().catch(() => []);
    const entry = known.find((d) => d.device === device);
    return send(reply, forwardFailure(error, entry?.name || device.slice(0, 12), entry?.fit ?? 'unknown'));
  };

  /** What every request must pass before anything is dialled */
  const admit = (req: FastifyRequest): { device: string; path: string; query: string } | Refusal => {
    const located = forwardTarget(req.url);
    if (isForwardRefusal(located)) return located;
    const refused = gatewayCallerRefusal(req.actor, core.security.mode);
    if (refused) return refused;
    if (core.mesh.status.identity?.deviceId === located.device) return { status: 400, code: 'forward.self', error: 'this is the device you are on: call its own /api directly' };
    return located;
  };

  const relay = async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const admitted = admit(req);
    if ('status' in admitted) return send(reply, admitted);
    const { device, path, query } = admitted;
    const limit = Math.min(gatewayBodyLimit(core), FORWARD_MAX_BODY);
    const tooLarge = (): FastifyReply =>
      reply
        .status(413)
        .header('connection', 'close')
        .send({ error: `the body is larger than the ${String(Math.floor(limit / (1024 * 1024)))} MB the gateway relays`, code: 'forward.body-too-large' });
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) return tooLarge();
    let client: ReturnType<Core['mesh']['forwardClient']>;
    try {
      client = core.mesh.forwardClient();
    } catch (error) {
      return failure(reply, device, error);
    }
    const ticket = req.method === 'POST' ? TICKET_ROUTE.exec(path) : null;
    const hasBody = req.headers['transfer-encoding'] !== undefined || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0');
    // The browser went away (a closed tab, a stream given up): the device's request goes too
    const abort = new AbortController();
    const end = (): void => abort.abort();
    live.add(end);
    reply.raw.once('close', () => {
      abort.abort();
      live.delete(end);
    });
    let over = false;
    let res: ForwardResponse;
    let page: Buffer | Readable | null = null;
    const ask = (retry: boolean): Promise<ForwardResponse> =>
      client.request(device, {
        method: req.method,
        path: `${path}${queryWithoutToken(query)}`,
        headers: forwardRequestHeaders(req.headers),
        ...(hasBody
          ? {
              body: counted(req.raw, limit, () => {
                over = true;
              }),
            }
          : {}),
        signal: abort.signal,
        retry,
      });
    try {
      if (req.method === 'GET' && !hasBody) {
        // A page is read whole first: a connection to the device lost under its head or its body is
        // asked again once, and if that fails too the browser gets a refusal naming the device (two
        // devices that dialled each other at once cut a 67 KB page in half before, plan §7.5)
        ({ res, page } = await retryWhenLost({ method: 'GET', signal: abort.signal }, async () => {
          const got = await ask(false);
          return { res: got, page: await readPage(got, WHOLE_PAGE_BYTES) };
        }));
      } else res = await ask(true);
    } catch (error) {
      if (over && !reply.raw.destroyed) return tooLarge();
      if (reply.raw.destroyed) return reply.hijack();
      return failure(reply, device, error);
    }
    const status = res.status;
    // The device's own sign-in never answers a forwarded request: a 401 passed on would read as this device's sign-in lapsing
    if (status === 401) {
      res.body.destroy();
      return send(reply, { status: 502, code: 'forward.target-refused', error: `${res.deviceName} refused the request as unauthenticated` });
    }
    // Followed by the browser, a redirect could send a write to any path of this origin: it never leaves the gateway
    if (status >= 300 && status < 400 && status !== 304) {
      res.body.destroy();
      return send(reply, { status: 502, code: 'forward.redirect-refused', error: `${res.deviceName} answered with a redirect, which the gateway never follows` });
    }
    void reply.status(status).headers(forwardResponseHeaders(res.headers));
    if (ticket && status === 200) {
      const answer = await readLimited(res.body, TICKET_LIMIT);
      if (answer === null) return send(reply, { status: 502, code: 'forward.bad-answer', error: 'the ticket answer is larger than a ticket' });
      try {
        const minted = JSON.parse(answer.toString('utf8')) as { ticket?: unknown };
        if (typeof minted.ticket === 'string') tickets.record(minted.ticket, device, ticket[1] ?? '', req.actor ?? 'local', req.headers.origin ?? null);
      } catch {
        // Not a ticket: passed on as it is, and it opens nothing
      }
      return reply.send(answer);
    }
    if (status === 204 || status === 304 || req.method === 'HEAD') {
      res.body.destroy();
      return reply.send();
    }
    return reply.send(page ?? res.body);
  };

  /**
   * A WebSocket: the device's terminal socket, and nothing else. This device checks its own ticket
   * and the page's origin, opens the socket on the device, and only then accepts the browser's, so
   * a refusal arrives as the status it is. The device's own gate then decides.
   */
  const openSocket = async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    if (req.headers.upgrade === undefined) return undefined;
    // A GET that names an upgrade it is not making spends no ticket and opens nothing
    if (!(req as FastifyRequest & { ws?: boolean }).ws) return send(reply, { status: 400, code: 'forward.not-an-upgrade', error: 'a WebSocket is opened by a real upgrade' });
    const refusedCaller = core.security.mode === 'none' ? gatewayCallerRefusal('local', 'none') : null;
    if (refusedCaller) return send(reply, refusedCaller);
    const located = forwardTarget(req.url);
    if (isForwardRefusal(located)) return send(reply, located);
    const socketRoute = SOCKET_ROUTE.exec(located.path);
    if (req.headers.upgrade.toLowerCase() !== 'websocket' || !socketRoute) return send(reply, { status: 404, code: 'forward.not-a-socket', error: "only a device's terminal socket is relayed as a WebSocket" });
    if (!originAllowed(req)) return send(reply, { status: 403, code: 'terminal.bad-origin', error: 'the socket must be opened from the page this wrapper serves' });
    const presented = new URLSearchParams(located.query).get('ticket');
    if (!presented) return send(reply, { status: 401, code: 'terminal.bad-ticket', error: 'a ticket is required' });
    const key = guard.backoffKey(req);
    const wait = guard.backoff.retryAfter(key);
    if (wait > 0) {
      void reply.header('Retry-After', String(wait));
      return send(reply, { status: 429, code: 'terminal.bad-ticket', error: 'too many failed tickets from this address' });
    }
    const actor = tickets.consume(presented, located.device, socketRoute[1] ?? '', req.headers.origin ?? null);
    if (actor === null) {
      guard.backoff.fail(key);
      return send(reply, { status: 401, code: 'terminal.bad-ticket', error: 'the ticket is wrong, used or expired' });
    }
    req.actor = actor;
    let socket: ForwardSocket;
    try {
      const protocol = req.headers['sec-websocket-protocol'];
      socket = await core.mesh.forwardClient().socket(located.device, { path: `${located.path}${queryWithoutToken(located.query)}`, ...(typeof protocol === 'string' ? { headers: { 'sec-websocket-protocol': protocol } } : {}) });
    } catch (error) {
      return failure(reply, located.device, error);
    }
    sockets.set(req, socket);
    // The bridge takes it next; one that never comes (the client went away during the upgrade) must not leave it open on the device
    const unclaimed = setTimeout(() => {
      if (sockets.get(req) !== socket) return;
      sockets.delete(req);
      socket.close(1001, 'the client went away');
    }, BRIDGE_WAIT_MS);
    unclaimed.unref();
    return undefined;
  };

  const bridge = (ws: WebSocket, req: FastifyRequest): void => {
    const tunnel = sockets.get(req);
    sockets.delete(req);
    if (!tunnel) {
      ws.close(1011, 'no socket on the device');
      return;
    }
    const end = (): void => {
      tunnel.close(1001, 'the server is closing');
      ws.terminate();
    };
    live.add(end);
    ws.on('message', (data: Buffer, binary: boolean) => {
      try {
        tunnel.send(binary ? data : data.toString('utf8'));
      } catch {
        ws.close(1009, 'message too large');
      }
    });
    ws.on('close', (code: number, reason: Buffer) => {
      live.delete(end);
      tunnel.close(code === 1005 || code === 1006 ? 1000 : code, reason.toString('utf8'));
    });
    ws.on('error', () => ws.terminate());
    tunnel.onMessage((data) => {
      if (ws.readyState === ws.OPEN) ws.send(data);
    });
    tunnel.onClose((code, reason) => {
      live.delete(end);
      if (ws.readyState === ws.OPEN) ws.close(code === 1005 || code === 1006 ? 1011 : code, reason);
    });
  };

  const sockets_ = app.hasDecorator('websocketServer');
  for (const method of METHODS) {
    app.route({
      method,
      url: FORWARD_URL,
      // Nothing is compressed or decompressed on the hop: a stream must flush each event as the device writes it
      compress: false,
      decompress: false,
      handler: relay,
      ...(method === 'GET' && sockets_ ? { preHandler: openSocket, wsHandler: bridge } : {}),
    });
  }
};
