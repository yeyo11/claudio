import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DESKTOP_ACTOR, MAX_AUDIT_PATH, TYPED_COMPACT, chatActor, deviceForbidden, isDeviceActor, sensitiveRead, type Core, type RuntimeHosts } from '@claudio/core';
import type { AuthMode, ChatOrigin, HostRefusal, OrchestrationSpec, Schedule } from '@claudio/shared';
import { allowedOrigin } from './origins.ts';
import { ROUTE_DOCS, accessOf } from './openapi/routes.ts';

/**
 * The guard in front of every route, and the audit trail behind every write.
 *
 * Both are hooks on the root instance rather than a plugin around the API: `/openapi.json`
 * is registered outside the `/api` prefix and must be guarded too, and a hook is the only thing a
 * hijacked reply (the event streams) still goes through.
 */

const API_PREFIX = '/api';
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The routes that check their own proof, keyed as `ROUTE_DOCS` keys them; each is `open` there. The
 * receivers a code host delivers to cannot send a bearer token: a delivery is believed by its
 * signature (or token header), checked over the raw body inside the route. The `/v1` client-tool stub
 * a chat's CLI calls (`routes/openai-tools.ts`) is reached by a confined API chat, which holds no
 * credential for this API (D14.3 of docs/plans/headless-image.md): its CLI presents the stub
 * session's own secret, which opens that one session and nothing else. They answer to no actor and
 * write no audit line (a delivery is not the person's change, and a host or a CLI may send many),
 * stay open in read-only mode, since a delivery only moves a next read to now, and the host
 * allowlist still applies. Every other `open` route is a probe, which skips the host check too.
 */
const RECEIVERS = new Set([
  'POST /webhooks/github/:registrationId',
  'POST /webhooks/gitlab/:registrationId',
  'POST /openai/client-tools/:id/mcp',
  'GET /openai/client-tools/:id/mcp',
  'DELETE /openai/client-tools/:id/mcp',
]);

/**
 * The one route exempt from the host check: it is how the owner adds the host they are dialling.
 * It still needs the owner's bearer token, which a DNS-rebinding page cannot hold (it lives in the
 * real origin's storage and a browser never sends an `Authorization` header by itself).
 */
const HOST_CLAIM = 'POST /security/allowed-hosts/claim';

/**
 * The write that compares the `Origin` itself, against the authority the dev server forwarded when it
 * is believed, and records a refusal in the terminal's history where the person looks for it: the
 * cross-site check of an open install leaves it to the route rather than answer first with less.
 */
const OWN_ORIGIN_CHECK = new Set(['POST /terminals/:id/ticket']);

/**
 * `EventSource` and the browser's own GETs (an `<img src>`, a link) cannot carry an
 * `Authorization` header, so these nine accept the credential as `?token=`. They are the only
 * ones: a token in a query string ends up in access logs, and a route that can be called with
 * `fetch` has no excuse. `GET /api/events` is the one the plan names; the chat stream is the same
 * kind of `EventSource`, an attachment and an image a tool gave back (of a chat here, or of the copy
 * of another device's) are what the chat renders inline, and a transcript export is
 * a download link the browser follows itself — fetching a whole transcript into a blob to save it
 * would hold it twice in memory for no gain. A project export is the same download, only longer,
 * and so are an eval run's and a project's lessons (the Lessons tab links to it with the token, as
 * it does the others, so without it the link answered 401 wherever a token or OIDC is on).
 */
const QUERY_TOKEN = new Set([
  'GET /events',
  'GET /chats/:id/stream',
  'GET /uploads/:id/content',
  'GET /chats/:id/media/:toolUseId/:index',
  'GET /me/device-copies/:device/chats/:id/media/:toolUseId/:index',
  'GET /chats/:id/export',
  'GET /projects/:id/export',
  'GET /eval-runs/:runId/export',
  'GET /projects/:id/lessons/export',
]);

/**
 * The device gateway (`routes/forward.ts`) relays another device's own `QUERY_TOKEN` routes, which the
 * browser opens through it the same way: this device's token rides in `?token=` there too, on those
 * paths only, and the gateway takes it off before the request leaves. Its relay of a device's terminal
 * socket is opened by a ticket the gateway checks itself, as `TERMINAL_SOCKET` is by its route
 * (docs/mesh-devices.md).
 */
const FORWARD_GET = 'GET /forward/:device/*';
const FORWARD_QUERY_TOKEN = [...QUERY_TOKEN].map((route) => new RegExp(`^/api/forward/[0-9a-fA-F]{64}/api${(route.split(' ')[1] ?? '').replace(/:[A-Za-z]+/g, '[^/]+')}$`));
const FORWARD_SOCKET = /^\/api\/forward\/[0-9a-fA-F]{64}\/api\/terminals\/[^/]+\/socket$/;

function acceptsQueryToken(route: string | null, path: string): boolean {
  if (route === null) return false;
  return (
    QUERY_TOKEN.has(route) ||
    (route === FORWARD_GET && FORWARD_QUERY_TOKEN.some((pattern) => pattern.test(path)))
  );
}

/**
 * Who a request mounted in-process acts as: one another of the person's devices forwarded
 * (`device:<id>`, the daemon's claim) or one an aggregated view asked this device as the person who
 * called it. Only the process's own `inject` can carry it (`routes/forwarded.ts`); null for anything
 * else, a request from the network that names it included.
 */
export interface InProcessClaims {
  take(req: FastifyRequest): string | null;
}

/**
 * Loopback is always ours: it is where a local install lives, and it is the address a rebinding
 * name resolves to on the second lookup. `::ffff:127.x.x.x` is the same address seen through a
 * dual-stack socket.
 */
export const LOOPBACK = /^(?:localhost|::1|(?:::ffff:)?127(?:\.\d{1,3}){3})$/;

/** The authority without its port, with IPv6 brackets removed, lowercased so a name compares. */
export function hostNameOf(authority: string): string {
  const value = authority.trim().toLowerCase();
  if (value.startsWith('[')) {
    const close = value.indexOf(']');
    return close === -1 ? value.slice(1) : value.slice(1, close);
  }
  const colon = value.indexOf(':');
  // Two colons and no brackets is an address written bare, not a name followed by a port
  return colon === -1 || value.includes(':', colon + 1) ? value : value.slice(0, colon);
}

/**
 * The allowlist, read once into the two shapes it is matched by: the names answered outright, and
 * the suffixes a `*.` pattern stands for.
 *
 * A pattern exists for a deployment whose name is not fixed — a tunnel that mints a new host on
 * every start, a preview environment per branch — where naming each one would mean editing the
 * configuration as often as the host changes. It covers the subdomains of a domain and never the
 * domain itself, so an apex that is also served is listed on its own. The leading dot is kept in
 * the suffix, and that is the whole of what stops `*.example.com` from also answering to
 * `evil-example.com`.
 */
function allowlist(patterns: readonly string[]): { names: ReadonlySet<string>; suffixes: readonly string[] } {
  const names = new Set<string>();
  const suffixes: string[] = [];
  for (const pattern of patterns) {
    if (pattern.startsWith('*.')) suffixes.push(pattern.slice(1));
    else names.add(pattern);
  }
  return { names, suffixes };
}

/**
 * Whether this wrapper answers to the authority the client dialled.
 *
 * A browser sends the name it was pointed at, so a page served from a name with a one-second TTL
 * that rebinds to 127.0.0.1 arrives here carrying that name, and same-origin policy has stopped
 * protecting the install. Refusing an authority nobody configured is what closes it: a local
 * install is reached through loopback, and `CLAUDIO_ALLOWED_HOSTS` names whatever else a
 * deployment answers to.
 *
 * A request with no `Host` at all passes: HTTP/1.1 requires one and every browser sends one, so it
 * cannot be the rebinding case, and refusing it would only cost an HTTP/1.0 probe.
 */
function hostAllowed(authority: string | undefined, allowed: ReturnType<typeof allowlist>, runtime: RuntimeHosts, singleLabel: boolean): boolean {
  if (authority === undefined) return true;
  const name = hostNameOf(authority);
  return (
    LOOPBACK.test(name) ||
    (singleLabel && isSingleLabel(name)) ||
    allowed.names.has(name) ||
    allowed.suffixes.some((suffix) => name.endsWith(suffix)) ||
    runtime.get(name) !== undefined
  );
}

/**
 * A name with no dot that is not an address: what Docker's embedded DNS answers for a compose
 * service (`claudio`). A rebinding attack needs a name the attacker's resolver answers for, and a
 * single label only reaches the local resolver and its search domains, which are the operator's.
 * So a headless Claudio, which runs next to its project's containers, answers to one without the
 * name being configured (docs/plans/headless-image.md, D10). A bare number is an IPv4 address in
 * another spelling (`2130706433` is 127.0.0.1), and is never a name.
 */
export function isSingleLabel(name: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) && !/^(?:\d+|0x[0-9a-f]+)$/.test(name);
}

/**
 * The key `FailureBackoff` counts a failed credential under. Only a presented credential gets
 * here: for local traffic the address is `127.0.0.1`, shared by every process on the machine, so a
 * request carrying none is refused without touching the count (see `FailureBackoff`).
 * The address alone is not enough: behind `socat`, Docker's published ports or a tunnel, every
 * client arrives from loopback, and keyed by `req.ip` a stranger's ten wrong guesses on the LAN
 * name would make the desktop on `localhost` wait too. So the key is the address and the name the
 * client dialled (`${ip}|${host}`), and the owner's own credential skips the wait altogether once it
 * has worked (`FailureBackoff.retryAfter`).
 * A request on a runtime host is keyed by the header its owner said carries the client's address,
 * and only there: on any other host nobody vouches for that header, and anybody on the machine
 * could set it to spend someone else's budget. Without a header, or without a value in it, the
 * host's traffic still gets a bucket of its own, apart from loopback. A host whose peers are the
 * clients themselves (`peerIsClient`, the LAN listener's addresses) is keyed by the socket's address.
 */
function backoffKey(req: FastifyRequest, runtime: RuntimeHosts): string {
  // No `Host` is no runtime host: the empty name is never one
  const name = req.headers.host === undefined ? '' : hostNameOf(req.headers.host);
  const host = runtime.get(name);
  if (!host) return `${req.ip}|${name}`;
  // The listener on the local network: the socket's peer is the device itself (`req.ip`, since the
  // app trusts no proxy header), so each device spends its own budget. A relay (the tunnel) runs on
  // this machine and arrives from loopback, so a peer that is not loopback is its own client too,
  // whatever name it wrote: a device on the network naming the tunnel must not spend the tunnel's
  if (host.peerIsClient || !LOOPBACK.test(req.ip)) return `runtime:${name}:${req.ip}`;
  const header = host.clientIpHeader ? req.headers[host.clientIpHeader] : undefined;
  // The last hop is the one the provider added; whatever comes before it the client could write
  const client = (Array.isArray(header) ? header.at(-1) : header)?.split(',').at(-1)?.trim();
  return client ? `runtime:${name}:${client}` : `runtime:${name}`;
}

/**
 * Whether a request came from a process on this machine and was dialled there, which is the only
 * place the desktop app's secret is ever sent from. A loopback socket is not enough on its own:
 * a tunnel and a reverse proxy both arrive from loopback, carrying the public name they were
 * reached on. `req.ip` is the socket's address, since the app does not trust proxy headers.
 */
function fromLocalMachine(req: FastifyRequest): boolean {
  const host = req.headers.host;
  return LOOPBACK.test(req.ip) && host !== undefined && LOOPBACK.test(hostNameOf(host));
}

/** How a request reached this process: straight, through a proxy on this machine we can vouch for, or relayed by something we cannot */
export type Forwarding = 'direct' | 'untrusted' | { host: string };

/**
 * Whether the forwarding headers on a request can be believed, and what they say. Nothing is
 * trusted by default: a header like `X-Forwarded-For` is whatever its sender wrote. The one proxy
 * we accept is the dev server's (`apps/web/vite.config.ts`, `xfwd: true`) and anything shaped like
 * it: the socket's peer is loopback, the `Host` it passed on is loopback, every hop in
 * `X-Forwarded-For` is loopback and `X-Forwarded-Host` (the page's own authority) is a loopback
 * name. A LAN device browsing the dev server shows up as a hop that is not loopback, a forwarded
 * host that is not loopback, or both, and so is `untrusted`. The standard `Forwarded` header is not
 * parsed: its presence alone is `untrusted`. A peer that is not loopback is never believed.
 */
export function forwardingOf(req: FastifyRequest): Forwarding {
  const { headers } = req;
  const forwardedFor = headers['x-forwarded-for'];
  const forwardedHost = headers['x-forwarded-host'];
  if (headers.forwarded === undefined && forwardedFor === undefined && forwardedHost === undefined) return 'direct';
  const peer = req.socket.remoteAddress;
  const host = headers.host;
  if (headers.forwarded !== undefined || forwardedFor === undefined || (forwardedHost !== undefined && typeof forwardedHost !== 'string')) return 'untrusted';
  if (peer === undefined || !LOOPBACK.test(peer) || host === undefined || !LOOPBACK.test(hostNameOf(host))) return 'untrusted';
  // A WebSocket upgrade through the dev server's proxy carries X-Forwarded-For but no X-Forwarded-Host
  // (its ws path adds for/port/proto only) and keeps the page's Host (`changeOrigin: false`), so the
  // Host, already checked to be loopback, is the name the page was dialled by
  const pageHost = forwardedHost ?? host;
  const hops = (Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor).split(',').map((hop) => hop.trim());
  if (hops.some((hop) => !LOOPBACK.test(hop.toLowerCase()))) return 'untrusted';
  // A list of hosts is a chain of proxies; one is all the dev server ever writes
  if (pageHost.includes(',') || !LOOPBACK.test(hostNameOf(pageHost))) return 'untrusted';
  return { host: pageHost };
}

/**
 * Whether a request came from this machine and nothing says it was relayed. A chat token may be
 * looked at only then, and the terminal opens under `mode: none` only then (`terminal-gate.ts`):
 * the socket peer is loopback, the name dialled is loopback, and no header says it was forwarded,
 * unless `forwardingOf` vouches for it (the dev server on this machine, reached from this machine).
 * The tunnel (`ssh -R` to 127.0.0.1) and any local reverse proxy arrive from loopback too, so the
 * peer alone would let a leaked chat token in from the internet; they are told apart by the public
 * name they carry and the headers they add. The socket is read rather than `req.ip`, so trusting a
 * proxy one day cannot widen this.
 */
export function fromLocalMachineStrict(req: FastifyRequest, runtime: RuntimeHosts): boolean {
  const peer = req.socket.remoteAddress;
  const host = req.headers.host;
  if (peer === undefined || !LOOPBACK.test(peer) || host === undefined) return false;
  const name = hostNameOf(host);
  // `localhost` is loopback by definition; a runtime host is refused even if it were named so
  if (!LOOPBACK.test(name) || runtime.get(name) !== undefined) return false;
  const forwarding = forwardingOf(req);
  if (forwarding === 'untrusted') return false;
  if (typeof forwarding === 'object' && runtime.get(hostNameOf(forwarding.host)) !== undefined) return false;
  return !runtime.list().some((each) => {
    const header = runtime.get(each)?.clientIpHeader;
    return header !== undefined && req.headers[header] !== undefined;
  });
}

/*
 * What a chat's own token may call is the route's access class in `ROUTE_DOCS` (`person`, `work`;
 * docs/security-model.md, "Chat tokens"), checked once the token is authenticated under a guarded
 * mode. Under `mode: none` the token only labels the request, and nothing but the two exceptions
 * below refuses it: the review gate and the terminal, whose routes check the label themselves
 * because an open install is still the person's, and what these guard must stay theirs there too.
 */

/**
 * The review gate fails closed, so what opens it is the person's: a chat must not accept its own
 * graph's gate (the acceptance is bound to the head) or plant the role file a reviewer reads. Under
 * `mode: none` a chat's token only labels the request, and the label is what refuses it. Accepting the
 * integrator's resolution of a task is the same kind of word: a resolution that kept none of a task's
 * changes is left out until someone who read the merge vouches for it, and an agent must not vouch for
 * its own graph's merge.
 */
const CHAT_FORBIDDEN_REVIEW_GATE = new Set([
  `POST ${API_PREFIX}/orchestrations/:id/review/accept`,
  `POST ${API_PREFIX}/projects/:id/review-roles/:role`,
  `POST ${API_PREFIX}/orchestrations/:id/tasks/:taskId/accept-resolution`,
]);
const CHAT_REVIEW_GATE_REFUSAL = "a chat's token cannot accept a review gate or a resolution, or write a reviewer's role: that is the person's";

/**
 * The owner's decision of 2026-11-08 (D12 of docs/plans/claudio-servers.md): a chat the person switched Claudio's own
 * MCP server on for drives orchestrations as the person does. On every `/orchestrations*` route its
 * token counts as the owner's, with no exception: no access class, no `workFields`, no review-gate
 * exception and no handler's own check of a chat (`fromChat`, which reads `actsAsOwner`) refuses it,
 * and a schedule's `target.spec` takes whatever `POST /orchestrations` then takes. The flag is read
 * from the chat at every request and never kept with the token, so switching the server off takes
 * the access away at the next request. Only a person's own chats qualify: an orchestration's workers
 * and Claudio's internal chats keep the classes whatever their tool record says, so a graph can
 * never widen what it runs. The audit still names the chat (`chat:<id>`).
 */
const ORCHESTRATION_ROUTE = /^[A-Z]+ \/orchestrations(?:\/|$)/;
const PERSON_CHAT_ORIGINS: ReadonlySet<ChatOrigin> = new Set<ChatOrigin>(['claudio', 'external']);
const orchestrationOwners = new WeakSet<FastifyRequest>();

/** Whether the chat `actor` names has Claudio's MCP server on right now, and is a person's chat */
export function claudioMcpChat(core: Core, actor: string | null): boolean {
  if (!actor?.startsWith('chat:')) return false;
  const chat = core.runtime.get(actor.slice('chat:'.length));
  return chat !== null && chat.tools?.claudioMcp === true && PERSON_CHAT_ORIGINS.has(chat.origin) && chat.orchestrationId === null && !chat.claudioAssistant;
}

/** Whether a chat's own request acts as the owner on this orchestration route (D12) */
export const actsAsOwner = (req: FastifyRequest): boolean => orchestrationOwners.has(req);

/**
 * The terminal is the person's own shell: a chat's token cannot open, read or type into one, and
 * reads are included because the list says which shells are open and where. Under `mode: none` a
 * chat's token only labels the request, and the label is what refuses it here (`terminal-gate.ts`
 * adds the peer-process check for a chat that sends no token at all).
 */
const CHAT_FORBIDDEN_TERMINAL = new Set([
  `GET ${API_PREFIX}/terminal`,
  `PUT ${API_PREFIX}/terminal/settings`,
  `GET ${API_PREFIX}/terminal/history`,
  `GET ${API_PREFIX}/terminals`,
  `POST ${API_PREFIX}/terminals`,
  `GET ${API_PREFIX}/terminals/:id`,
  `POST ${API_PREFIX}/terminals/:id/ticket`,
  `GET ${API_PREFIX}/terminals/:id/socket`,
  `DELETE ${API_PREFIX}/terminals/:id`,
]);

/**
 * What the person key signs, and the person's confirmation of it (docs/decisions/mesh-person-key-sealed.md):
 * the routes that make a signature wait for the person (a device's enrolment, renaming or revocation,
 * the recovery file, a shared project's owner entries) and the three that list, confirm and refuse
 * one. They are the person's, never an agent's, in every mode: under `mode: none` any local process
 * passes the guard, so a chat could otherwise both ask for a signature and confirm it, or export the
 * person key under a passphrase it chose. A chat's token is refused, its label included; from this
 * machine, the terminal's peer check refuses a chat's process and, under `mode: none`, a process it
 * cannot identify. It is defence in depth, not a boundary: a process that leaves the chat's tree and
 * environment escapes the check (docs/mesh-devices.md, "Threat model"). Device actors never get here:
 * the gateway refuses them first (`deviceForbidden`).
 */
const PERSON_KEY_ROUTES = new Set([
  `POST ${API_PREFIX}/me/recovery-file`,
  `GET ${API_PREFIX}/me/signatures`,
  `POST ${API_PREFIX}/me/signatures/:id/approve`,
  `POST ${API_PREFIX}/me/signatures/:id/deny`,
  `PATCH ${API_PREFIX}/devices/:id`,
  `DELETE ${API_PREFIX}/devices/:id`,
  `POST ${API_PREFIX}/devices/enrol/approve`,
  `POST ${API_PREFIX}/projects/:id/sharing`,
  `POST ${API_PREFIX}/projects/:id/sharing/invites`,
  `DELETE ${API_PREFIX}/projects/:id/sharing/invites/:person`,
  `PATCH ${API_PREFIX}/projects/:id/sharing/members/:person`,
  `DELETE ${API_PREFIX}/projects/:id/sharing/members/:person`,
  `PUT ${API_PREFIX}/projects/:id/sharing/intake/policy`,
  `PUT ${API_PREFIX}/projects/:id/sharing/approval`,
]);

async function personKeyRefusal(core: Core, req: FastifyRequest, mode: AuthMode): Promise<{ error: string; code: string } | null> {
  if (req.actor?.startsWith('chat:')) return { error: "a chat's token cannot ask for or confirm a signature with the person key: that is the person's", code: 'chat-forbidden' };
  const address = req.socket.remoteAddress;
  if (address === undefined || !LOOPBACK.test(address)) return null;
  const verdict = await core.terminals.peer.verdict({ address, port: req.socket.remotePort ?? 0, serverPort: req.socket.localPort ?? 0 });
  if (verdict === 'agent') return { error: "this request came from a chat's process: a signature with the person key is the person's, never an agent's", code: 'from-agent' };
  // With nothing guarding the API, a client nobody could identify is refused rather than trusted
  if (verdict === 'unknown' && mode === 'none') {
    return { error: 'this machine cannot tell which process made the request: turn on token authentication in Settings → Access & safety to sign with the person key', code: 'needs-auth' };
  }
  return null;
}

/**
 * The `claudio-bridge` mod's routes (docs/agent-messages.md): only the chat's own token, from this
 * machine, in every mode. A person's session, the owner's token and another chat's token are all
 * refused, so a chat's prompt-injected model can at most read its own pending messages early: it can
 * neither report a message as delivered for another chat nor read another chat's queue.
 */
const CHAT_OWN_BRIDGE = new Set([`GET ${API_PREFIX}/chats/:id/bridge/next`, `POST ${API_PREFIX}/chats/:id/bridge/:messageId`]);
/**
 * Writes to a chat's own subagents as the person: a chat's token may not target its own chat there,
 * or the lead could put words in the person's mouth for its subagents.
 */
const CHAT_NOT_SELF = new Set([`POST ${API_PREFIX}/chats/:id/subagents/:agentId/messages`, `DELETE ${API_PREFIX}/chats/:id/subagents/:agentId/messages/:messageId`]);

/**
 * The browser's `WebSocket` cannot send `Authorization`, so the terminal's socket carries its own
 * proof: a one-time ticket that the bearer-authenticated `POST /terminals/:id/ticket` handed out.
 * The route checks it, after the host allowlist, read-only and the gate, and a wrong one counts in
 * the back-off like a wrong token.
 */
const TERMINAL_SOCKET = 'GET /terminals/:id/socket';

/**
 * The desktop app's secret exists to let its tray read what is live, so it reads and nothing
 * else: a secret that has to sit in a second process's memory is kept to the least it needs.
 */
const DESKTOP_METHODS = new Set(['GET', 'HEAD']);

/**
 * The exception (docs/plans/unified-updates.md, D8): where the desktop shell supervises the server
 * (`CLAUDIO_LAUNCHER=desktop`), the page in its window holds no owner credential, so the shell makes
 * the payload's update writes itself with its per-launch secret. Exactly these four, and only there;
 * under auth `none` they are the only routes that read a credential at all, so an agent's `curl` to
 * 127.0.0.1, which cannot hold the shell's secret, stays `local` and is refused by the routes.
 */
const DESKTOP_UPDATE_WRITES = new Set([
  `POST ${API_PREFIX}/system/server-update/download`,
  `POST ${API_PREFIX}/system/server-update/apply`,
  `DELETE ${API_PREFIX}/system/server-update/scheduled`,
  `POST ${API_PREFIX}/system/server-update/revert`,
]);

/**
 * The other write the shell and its daemon make, and only where they supervise the server: their own
 * error reports (docs/plans/telemetry.md). The tunnel rebuilds each one and holds it to the consent and
 * the caps, so it writes nothing of the person's.
 */
const DESKTOP_REPORT = `POST ${API_PREFIX}/telemetry/envelope`;

/** Failed authentications a client address gets for free before it is asked to wait. */
const FAILURES_BEFORE_WAIT = 10;
const FIRST_WAIT_MS = 1_000;
const MAX_WAIT_MS = 60_000;
/** A client that stops failing for this long is forgotten: a mistyped token leaves no trace. */
const FORGET_AFTER_MS = 15 * 60_000;
/** The map is fed by whoever can reach the port, so it is bounded rather than trusted. */
const MAX_CLIENTS = 1024;
/** Credentials remembered as having worked: the owner's token, a few chats', an OIDC token or two */
const MAX_TRUSTED = 64;

interface Failures {
  count: number;
  /** The last failure; both the wait and the forgetting are measured from it */
  at: number;
}

/** A credential is remembered by its hash only, so the map never holds a secret */
const credentialHash = (credential: string): string => createHash('sha256').update(credential).digest('hex');

/**
 * Failed authentications per client, with a wait that doubles.
 *
 * Written here rather than pulled in as a rate-limiting plugin, for the reason `cron.ts` gives for
 * its own parser: what this needs is a count and an instant per address, and a plugin would bring
 * a store, a policy language and a dependency to hold them. A token Claudio generates is 32 random
 * bytes and out of reach of guessing, but a token someone chooses is accepted from 16 characters,
 * and 16 characters under an unlimited online attack are not enough.
 *
 * The wait is per client (`backoffKey`: the address and the name dialled), not per credential, so
 * whoever shares both with an attacker would pay it too. What keeps the owner out of it is the
 * credential itself: one whose hash last succeeded is never made to wait, since being able to
 * present it is the proof the wait exists to ask for. A success does not wipe the count either: on
 * a shared key that would hand the guesser beside the owner a fresh allowance at every poll.
 *
 * Only a credential that was presented and failed is counted. A request with none at all is not a
 * guess: it cannot get closer to the token by repeating itself, and on a local install every
 * process on the machine shares 127.0.0.1, so a tray, a stale tab or a chat polling without a
 * credential would otherwise make the owner's own authenticated window wait.
 */
export class FailureBackoff {
  private readonly clients = new Map<string, Failures>();
  /** Hashes of the credentials that last succeeded, least recent first */
  private readonly trusted = new Set<string>();

  /** The clock is a parameter so a test can watch a wait grow and a client be forgotten. */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Seconds before this client's credential is looked at again; 0 when it may try now. A credential
   * that last succeeded is looked at at once: if it no longer works, `fail` forgets it.
   */
  retryAfter(client: string, credential?: string): number {
    if (credential !== undefined && this.trusted.has(credentialHash(credential))) return 0;
    const seen = this.clients.get(client);
    if (!seen) return 0;
    const now = this.now();
    if (now - seen.at >= FORGET_AFTER_MS) return 0;
    const remaining = seen.at + this.waitMs(seen.count) - now;
    return remaining > 0 ? Math.ceil(remaining / 1_000) : 0;
  }

  fail(client: string, credential?: string): void {
    // Revoked or rotated since it last worked: it waits like any other guess from now on
    if (credential !== undefined) this.trusted.delete(credentialHash(credential));
    const now = this.now();
    const seen = this.clients.get(client);
    const count = seen && now - seen.at < FORGET_AFTER_MS ? seen.count + 1 : 1;
    // Re-inserted, so the map runs least-recent first and eviction drops from the front
    this.clients.delete(client);
    this.clients.set(client, { count, at: now });
    this.evict(now);
  }

  /** Remembers the credential that worked; the client's failures stay counted (see the class) */
  succeed(credential: string): void {
    const hash = credentialHash(credential);
    this.trusted.delete(hash);
    this.trusted.add(hash);
    for (const old of this.trusted) {
      if (this.trusted.size <= MAX_TRUSTED) break;
      this.trusted.delete(old);
    }
  }

  /** Addresses remembered right now. Bounded by `MAX_CLIENTS`, which is what a test checks. */
  get size(): number {
    return this.clients.size;
  }

  private waitMs(count: number): number {
    if (count < FAILURES_BEFORE_WAIT) return 0;
    return Math.min(FIRST_WAIT_MS * 2 ** (count - FAILURES_BEFORE_WAIT), MAX_WAIT_MS);
  }

  private evict(now: number): void {
    if (this.clients.size <= MAX_CLIENTS) return;
    for (const [client, seen] of this.clients) {
      if (this.clients.size <= MAX_CLIENTS) return;
      if (now - seen.at >= FORGET_AFTER_MS) this.clients.delete(client);
    }
    // Still full: the least recent failure goes, which at worst hands one client a clean slate
    for (const client of this.clients.keys()) {
      if (this.clients.size <= MAX_CLIENTS) return;
      this.clients.delete(client);
    }
  }
}

/**
 * What read-only still lets through. Answering a prompt is the point of it: a person watching a
 * chat has to be able to unblock it. The guard's own switch stays reachable because a switch that
 * cannot be turned back is a trap, and it is administration of the wrapper, not of its work.
 */
const READ_ONLY_ALLOWED = new Set([
  'POST /chats/:id/permissions/:requestId',
  'PUT /security/auth',
]);

/**
 * Telemetry's intake writes no audit line: a page counting its screens and reporting its errors is
 * not a change a person made, and would push those out of the log
 */
const UNAUDITED = new Set([`POST ${API_PREFIX}/telemetry/usage`, `POST ${API_PREFIX}/telemetry/envelope`]);

/** The OpenAI-compatible surface, which needs a credential in every mode */
const OPENAI_SURFACE = new RegExp(`^${API_PREFIX}/v1(?:/|$)`);

/** A path this process serves itself and guards: the API and its OpenAPI document */
const guardedPath = (path: string): boolean => path === '/openapi.json' || path.startsWith(`${API_PREFIX}/`);

/**
 * Whether a request is guarded. The matched route decides: Fastify routes on the decoded path, so
 * the raw target is only a spelling of it (report §8.1: `/%61pi/chats` reached `/api/chats`
 * unguarded). A request no route took is guarded unless it is the web app's own, a file of the
 * bundle or the page the router falls back to: the UI is public so a 401 has a page to show. The
 * raw path can be read for that because `plainTarget` refused every other spelling first.
 */
const isGuarded = (routeUrl: string | undefined, path: string): boolean => (routeUrl !== undefined && guardedPath(routeUrl)) || guardedPath(path);

/** The answer to a chat's token on what is the person's, naming the route's summary when it has one */
function personRefusal(route: string | null): { error: string; code: 'chat-forbidden' } {
  const summary = route ? ROUTE_DOCS[route]?.summary : undefined;
  return {
    error: `a chat's token cannot do this${summary ? ` (${summary.charAt(0).toLowerCase()}${summary.slice(1)})` : ''}: it is the person's`,
    code: 'chat-forbidden',
  };
}

const COMPACT_ROUTE = 'POST /chats/:id/compact';

/**
 * The `work` routes whose field becomes the text of a turn of a chat that has a history: a
 * `/compact` there is refused to a chat's token as the compact route is. `POST /chats` is not
 * listed: a new chat has nothing to compact, and a hint reaches the agent framed, never as a command
 */
const TYPED_COMMAND_FIELDS: Readonly<Record<string, string>> = {
  'POST /chats/:id/messages': 'text',
  'POST /chats/:id/resume': 'prompt',
  'POST /chats/:id/fork': 'prompt',
};

/** The matched route keyed as `ROUTE_DOCS` keys it (`POST /chats/:id/stop`), or null for what is not an API route */
function apiRoute(req: FastifyRequest): string | null {
  const url = req.routeOptions.url;
  return url?.startsWith(`${API_PREFIX}/`) ? `${req.method} ${url.slice(API_PREFIX.length)}` : null;
}

const pathOf = (url: string): string => url.split('?')[0] ?? url;

/**
 * The letters, digits and `-._~` of RFC 3986: a client never has to percent-encode them, so an
 * encoded one is only ever another spelling of a path (`/%61pi`, `/%2e%2e/`).
 */
const ENCODED_UNRESERVED = /%(?:[46][1-9a-f]|[57][0-9a]|3[0-9]|2[de]|5f|7e)/i;
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/;

/**
 * Whether the request target is a plain origin-form path, the one spelling the guard reads. An
 * absolute-form target (`GET http://x/api/health`), a dot segment, a malformed escape or an encoded
 * unreserved character is refused before anything else. Escapes of anything else stay: a file or
 * server name with a space or an accent in it is a real path, and the route is what decides.
 */
function plainTarget(url: string, path: string): boolean {
  if (!url.startsWith('/') || DOT_SEGMENT.test(path) || ENCODED_UNRESERVED.test(path)) return false;
  try {
    decodeURI(path);
    return true;
  } catch {
    return false;
  }
}

function credentialOf(req: FastifyRequest, route: string | null): string | undefined {
  const [scheme, ...rest] = (req.headers.authorization ?? '').split(' ');
  // An empty bearer is no credential rather than a wrong one, so it is not counted as a guess
  if (scheme?.toLowerCase() === 'bearer' && rest.length) return rest.join(' ').trim() || undefined;
  // A header that is not a bearer token (a proxy's own `Basic`, say) is not ours: fall through
  if (!acceptsQueryToken(route, pathOf(req.url))) return undefined;
  const token = (req.query as { token?: unknown } | undefined)?.token;
  return typeof token === 'string' && token ? token : undefined;
}

/**
 * One line about what a request did, taken from the route's own documentation. Built from the
 * route and never from the payload: a body holds prompts and secrets and is not written down.
 */
export function auditSummary(method: string, routeUrl: string | undefined, path: string): string {
  const route = auditRoute(method, routeUrl);
  const doc = route ? ROUTE_DOCS[route] : undefined;
  return doc?.summary ?? `${method} ${path}`;
}

/**
 * The route a request matched, keyed as `ROUTE_DOCS` keys it (`POST /chats/:id/stop`), or null when
 * Fastify matched none. Stored beside the English summary so the web can word the row in the
 * reader's language (`auditRoutes` in its locales) without a second copy of every summary here.
 */
export function auditRoute(method: string, routeUrl: string | undefined): string | null {
  const pattern = routeUrl?.startsWith(`${API_PREFIX}/`) ? routeUrl.slice(API_PREFIX.length) : undefined;
  return pattern ? `${method} ${pattern}` : null;
}

/**
 * Whether an actor is the owner: the holder of the owner token or an OIDC identity. Not the open
 * install's `local`, the desktop app's own credential, a chat, a webhook or nobody.
 */
export function isOwnerActor(actor: string | null): actor is string {
  if (actor === null) return false;
  return actor !== 'local' && actor !== DESKTOP_ACTOR && actor !== 'anonymous' && actor !== 'webhook' && !actor.startsWith('chat:');
}

/** Whether `Accept` ranks `text/html` above JSON: a person typing a URL, not a script */
function prefersHtml(accept: string | undefined): boolean {
  if (!accept) return false;
  const types = accept.split(',').map((part) => part.split(';')[0]?.trim().toLowerCase() ?? '');
  const html = types.indexOf('text/html');
  const json = types.findIndex((type) => type === 'application/json' || type === 'application/*');
  return html !== -1 && (json === -1 || html < json);
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * What a person sees when they type an unlisted host's `/api/...` or `/openapi.json` into a browser. Plain
 * HTML with no script and no stylesheet, English only (there is no locale before the app loads); the
 * app's own screen at `/` is where the token form lives.
 */
export function hostRefusalPage(host: string): string {
  const name = host.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>This Claudio does not answer to ${name} yet</title>
</head>
<body>
<main>
<h1>This Claudio does not answer to <code>${name}</code> yet</h1>
<p>It answers only to the addresses it was told about, so that no other site can drive it from your browser.</p>
<p>Add it where Claudio runs: name it in CLAUDIO_ALLOWED_HOSTS when you start the container, or open Claudio on localhost and add it in Settings &rarr; Access &amp; safety &rarr; Allowed hosts.</p>
<p>If this Claudio is protected with a token, <a href="/">open the app on this address</a>: it offers to add the host when you paste the owner token.</p>
</main>
</body>
</html>
`;
}

/** What the terminal's routes share with the guard: the back-off a wrong ticket counts in, and the key it counts under */
export interface Guard {
  backoff: FailureBackoff;
  backoffKey(req: FastifyRequest): string;
}

export function registerSecurity(app: FastifyInstance, core: Core, claims?: InProcessClaims): Guard {
  // `null` and not a string: Fastify v5 refuses a shared reference, and the value is per request
  app.decorateRequest('actor', null);
  // The mode as it is when asked, for what has no `core` at hand (a hijacked stream); a getter, so
  // nothing keeps a copy that a switch in the settings would leave stale
  app.decorateRequest('authMode', { getter: () => core.security.mode });

  // Read on every request, because the settings page can change it, but only rebuilt when it did:
  // the store hands out the same array until then. It comes from the core rather than from
  // `process.env`, so a test can build a wrapper with its own.
  let configured = { from: core.appSettings.allowedHosts, allowed: allowlist(core.appSettings.allowedHosts) };
  const allowedHosts = (): ReturnType<typeof allowlist> => {
    const from = core.appSettings.allowedHosts;
    if (from !== configured.from) configured = { from, allowed: allowlist(from) };
    return configured.allowed;
  };
  const runtimeHosts = core.appSettings.runtimeHosts;
  const backoff = new FailureBackoff();
  // Requests a chat's token authenticated under a guarded mode: `preHandler` reads their bodies
  const chatCredentials = new WeakSet<FastifyRequest>();
  const desktopUpdateWrite = (req: FastifyRequest): boolean => core.serverUpdates.desktopHost && DESKTOP_UPDATE_WRITES.has(`${req.method} ${req.routeOptions.url ?? ''}`);

  const desktopReport = (req: FastifyRequest): boolean => core.serverUpdates.desktopHost && `${req.method} ${req.routeOptions.url ?? ''}` === DESKTOP_REPORT;

  /**
   * Checks the credential a request presents, the one flow every guarded check goes through: no
   * credential is refused without touching the back-off, a client in its back-off waits (429) unless
   * the credential is one that last worked, a wrong credential counts and is refused, a right one is
   * remembered and names the actor. `resolve` says whose a credential is; `refuse` writes the 401 of
   * the caller's rule. Returns the actor, or null once the reply has been sent.
   */
  const authenticate = async (
    req: FastifyRequest,
    reply: FastifyReply,
    route: string | null,
    mode: string,
    refuse: () => unknown,
    resolve: (credential: string) => Promise<{ actor: string; chat: boolean } | null>,
  ): Promise<{ actor: string; chat: boolean } | null> => {
    const credential = credentialOf(req, route);
    // Nothing to check is nothing guessed: neither counted nor made to wait, so a local process
    // polling without a credential cannot lock the owner out of their own install
    if (credential === undefined) {
      void refuse();
      return null;
    }
    const client = backoffKey(req, runtimeHosts);
    const wait = backoff.retryAfter(client, credential);
    if (wait > 0) {
      req.actor = 'anonymous';
      // Not counted as another failure: a client that kept trying would never serve its wait
      void reply.header('Retry-After', String(wait)).status(429).send({ error: 'too many failed authentications from this address', mode });
      return null;
    }
    const found = await resolve(credential);
    if (!found) {
      backoff.fail(client, credential);
      void refuse();
      return null;
    }
    backoff.succeed(credential);
    req.actor = found.actor;
    return found;
  };

  app.addHook('onRequest', async (req, reply) => {
    const path = pathOf(req.url);
    // Before anything else, a preflight included: every rule below reads one spelling of the path
    if (!plainTarget(req.url, path)) {
      req.actor = 'anonymous';
      void reply.status(400).send({
        error: 'the request target must be a plain path: no absolute URL, no `.` or `..` segment, and no letter, digit or `-._~` percent-encoded',
        code: 'request-target',
      });
      return reply;
    }
    // A CORS preflight carries no credential by definition, and answering it reveals nothing
    if (req.method === 'OPTIONS') return;
    // Mounted in-process: who asks was proved before it got here (the daemon's claim for another
    // device, the caller's own credential for an aggregated view), and no host, credential or
    // origin of the network is in it. What a device may never do, and read-only, still hold
    const claimed = claims?.take(req) ?? null;
    if (claimed !== null) {
      req.actor = claimed;
      const forbidden = isDeviceActor(claimed) ? deviceForbidden(req.method, path) : null;
      if (forbidden) {
        void reply.status(forbidden.status).send({ error: forbidden.error, code: forbidden.code });
        return reply;
      }
      if (core.security.readOnly && MUTATING.has(req.method)) {
        const claimedRoute = apiRoute(req);
        // Read-only binds another device whole: none of its exceptions (turning it off among them) is theirs
        if (isDeviceActor(claimed) || claimedRoute === null || !READ_ONLY_ALLOWED.has(claimedRoute)) {
          void reply.status(405).send({ error: 'read-only mode is on: this wrapper accepts no changes.' });
          return reply;
        }
      }
      return;
    }
    const route = apiRoute(req);
    const guarded = isGuarded(req.routeOptions.url, path);
    // A request no route took needs a credential, and there is nothing behind it to refuse a chat
    const access = route ? accessOf(req.method, route.slice(route.indexOf(' ') + 1)) : 'work';
    const receiver = guarded && access === 'open' && route !== null && RECEIVERS.has(route);
    const probe = guarded && access === 'open' && !receiver;
    const mode = core.security.mode;
    // Before the credential, because an authority this wrapper does not serve is refused whether
    // or not the caller holds one: under `mode: 'none'` there is no credential to refuse it by
    if (guarded && !probe && route !== HOST_CLAIM && !hostAllowed(req.headers.host, allowedHosts(), runtimeHosts, core.profile === 'headless')) {
      req.actor = 'anonymous';
      const host = hostNameOf(req.headers.host ?? '');
      if (req.method === 'GET' && prefersHtml(req.headers.accept)) {
        void reply.status(421).type('text/html; charset=utf-8').send(hostRefusalPage(host));
        return reply;
      }
      const refusal: HostRefusal = {
        error: 'this wrapper does not answer to that host. Reach it on localhost, or name the host in CLAUDIO_ALLOWED_HOSTS.',
        code: 'host-not-allowed',
        host,
        mode,
        canClaim: (mode === 'token' || mode === 'oidc') && !core.security.readOnly,
        firstRunToken: core.security.firstRunPending,
      };
      void reply.status(421).send(refusal);
      return reply;
    }
    if (probe) return;
    if (receiver) {
      req.actor = 'webhook';
      return;
    }
    // With nothing to authenticate, the browser itself is the only thing that tells a page of this
    // app from a page of any other site that posts here: a body-less POST is a simple request no
    // preflight stops (report §8.8). Guarded modes need a bearer token, which no page sends unasked
    if (mode === 'none' && guarded && MUTATING.has(req.method) && !(route !== null && OWN_ORIGIN_CHECK.has(route)) && crossSite(req, mode)) {
      req.actor = 'anonymous';
      void reply.status(403).send({ error: 'a page of another site cannot change anything here', code: 'cross-site' });
      return reply;
    }
    // A socket's ticket is its credential; the route checks it once the gate has had its say
    const ticketed =
      route === TERMINAL_SOCKET ||
      // Only a real upgrade is ticketed: a plain GET that merely names one is authenticated as any GET
      (route === FORWARD_GET && req.headers.upgrade !== undefined && /\bupgrade\b/i.test(String(req.headers.connection ?? '')) && FORWARD_SOCKET.test(path));
    if (ticketed && mode !== 'none') req.actor = 'anonymous';
    if (guarded && mode !== 'none' && !ticketed) {
      // Still audited when it is a write, and as what it was: nobody we could name
      const refuse = () => {
        req.actor = 'anonymous';
        // The mode travels with the refusal: it is what tells the UI whether to ask for a token
        // or to send the person to their identity provider, without an open route to ask first.
        return reply
          .header('WWW-Authenticate', mode === 'token' ? 'Bearer realm="Claudio"' : `Bearer realm="Claudio", error="invalid_token"`)
          .status(401)
          .send({ error: 'authentication required', mode, ...(core.security.firstRunPending ? { firstRunToken: true } : {}) });
      };
      const found = await authenticate(req, reply, route, mode, refuse, async (credential) => {
        const owner = await core.security.actorFor(credential, fromLocalMachine(req));
        // The owner's credential first; a chat token is only ever the fallback, and fails the same
        // way. Told apart by where it came from, not by its prefix: an OIDC subject could be anything
        const chat = owner === null ? core.security.chatActorFor(credential, fromLocalMachineStrict(req, runtimeHosts)) : null;
        const actor = owner ?? chat;
        return actor ? { actor, chat: chat !== null } : null;
      });
      if (!found) return reply;
      if (found.actor === DESKTOP_ACTOR && !DESKTOP_METHODS.has(req.method) && !desktopUpdateWrite(req) && !desktopReport(req)) {
        void reply.status(403).send({ error: "the desktop app's own credential only reads; sign in with the API token to change anything" });
        return reply;
      }
      if (found.chat) chatCredentials.add(req);
    }
    // The OpenAI-compatible routes start chats that may run commands for whoever calls them, so an
    // open install still asks them for a credential: the owner's token, or a chat's own from this
    // machine (docs/openai-compatible-api.md). Guarded modes already asked above
    if (mode === 'none' && guarded && (OPENAI_SURFACE.test(req.routeOptions.url ?? '') || OPENAI_SURFACE.test(path))) {
      const refuse = (): void => {
        req.actor = 'anonymous';
        const error = core.security.config.tokenSet
          ? 'authentication required: send the API token as `Authorization: Bearer <token>`'
          : 'authentication required: this API runs commands for its callers, so it needs a token even with authentication off. Set one in Settings → Access & safety (or `POST /api/security/token`) and send it as `Authorization: Bearer <token>`';
        void reply.header('WWW-Authenticate', 'Bearer realm="Claudio"').status(401).send({ error, mode });
      };
      const found = await authenticate(req, reply, route, mode, refuse, async (credential) => {
        // The owner's API token whatever the mode, or a chat's own from this machine
        const actor = core.security.credentialActorFor(credential, fromLocalMachineStrict(req, runtimeHosts));
        return actor ? { actor, chat: actor.startsWith('chat:') } : null;
      });
      if (!found) return reply;
    }
    // Open mode grants everything already, so a chat's token only labels who wrote: a missing, wrong
    // or expired one leaves `local` and is never refused
    if (mode === 'none' && req.actor === null && desktopUpdateWrite(req) && core.security.isDesktopCredential(credentialOf(req, route), fromLocalMachine(req))) {
      req.actor = DESKTOP_ACTOR;
    }
    if (mode === 'none' && req.actor === null) {
      const presented = credentialOf(req, route);
      const chatId = presented === undefined ? null : core.security.chatTokens.verify(presented);
      if (chatId !== null) req.actor = chatActor(chatId);
    }
    req.actor ??= 'local';
    // Read now, from the chat: a server switched off a moment ago no longer counts (D12)
    if (route !== null && ORCHESTRATION_ROUTE.test(route) && claudioMcpChat(core, req.actor)) orchestrationOwners.add(req);

    // The three exceptions, which hold in every mode (see the note above the review gate's set)
    const key = `${req.method} ${req.routeOptions.url ?? path}`;
    if (req.actor.startsWith('chat:') && CHAT_FORBIDDEN_REVIEW_GATE.has(key) && !orchestrationOwners.has(req)) {
      void reply.status(403).send({ error: CHAT_REVIEW_GATE_REFUSAL, code: 'chat-forbidden' });
      return reply;
    }

    if (req.actor.startsWith('chat:') && CHAT_FORBIDDEN_TERMINAL.has(key)) {
      const id = (req.params as { id?: unknown } | undefined)?.id;
      core.terminals.recordRefusal({
        terminalId: typeof id === 'string' && core.terminals.get(id) ? id : null,
        actor: req.actor,
        client: fromLocalMachineStrict(req, runtimeHosts) ? 'local' : (req.socket.remoteAddress ?? 'unknown'),
        origin: req.headers.origin ?? null,
        reason: 'chat-token',
      });
      void reply.status(403).send({
        error: "a chat's token cannot open, read or type into a terminal: the terminal is the person's",
        code: 'terminal.chat-token',
        reason: 'chat-token',
      });
      return reply;
    }

    // A headless Claudio does not serve them: the route's own 404 answers (headless.ts)
    if (CHAT_OWN_BRIDGE.has(key) && core.profile !== 'headless') {
      const id = (req.params as { id?: unknown } | undefined)?.id;
      if (typeof id !== 'string' || req.actor !== chatActor(id) || !fromLocalMachineStrict(req, runtimeHosts)) {
        void reply.status(403).send({ error: "only the chat's own bridge, on this machine, reads and reports its messages to subagents", code: 'bridge.own-chat-only' });
        return reply;
      }
    }
    if (CHAT_NOT_SELF.has(key) && core.profile !== 'headless') {
      const id = (req.params as { id?: unknown } | undefined)?.id;
      if (typeof id === 'string' && req.actor === chatActor(id)) {
        void reply.status(403).send({ error: "a chat's token cannot write to its own subagents as the person: message them with SendMessage", code: 'chat-not-self' });
        return reply;
      }
    }

    if (PERSON_KEY_ROUTES.has(key)) {
      const refusal = await personKeyRefusal(core, req, mode);
      if (refusal) {
        void reply.status(403).send(refusal);
        return reply;
      }
    }

    // The class of the matched route, for a chat's token a guarded mode authenticated
    if (chatCredentials.has(req) && access === 'person' && !orchestrationOwners.has(req)) {
      void reply.status(403).send(personRefusal(route));
      return reply;
    }

    if (core.security.readOnly && MUTATING.has(req.method) && guarded) {
      if (route === null || !READ_ONLY_ALLOWED.has(route)) {
        void reply.status(405).send({
          error: 'read-only mode is on: this wrapper accepts no changes. Turn it off with PUT /api/security/auth, which stays open for exactly that.',
        });
        return reply;
      }
    }
    return;
  });

  // The body of a `work` write a chat's token sends holds only the fields the route lists for it
  // (`workFields`): a sibling started with `bypassPermissions` or a wider tool list would undo the
  // rules the class enforces (report §8.3). Read once the body is parsed, so in `preHandler`
  app.addHook('preHandler', async (req, reply) => {
    // A chat that acts as the owner here (D12) may send every field the person may
    if (!chatCredentials.has(req) || orchestrationOwners.has(req)) return;
    const route = apiRoute(req);
    const body: unknown = req.body;
    // Compacting is the person's (`POST /chats/:id/compact` is `person`). The text of a turn that
    // starts with `/compact` is the CLI's command whichever route carried it, and whether Claudio
    // took it as typed (an idle chat) or passed it on as a message (a busy chat, a resume, a fork),
    // so the text is refused here rather than where Claudio would have recorded a compaction
    const textField = route ? TYPED_COMMAND_FIELDS[route] : undefined;
    if (textField !== undefined && body !== null && typeof body === 'object' && !Array.isArray(body)) {
      const text: unknown = (body as Record<string, unknown>)[textField];
      if (typeof text === 'string' && TYPED_COMPACT.test(text.trim())) {
        void reply.status(403).send(personRefusal(COMPACT_ROUTE));
        return reply;
      }
    }
    const fields = route ? ROUTE_DOCS[route]?.workFields : undefined;
    if (!fields || body === null || typeof body !== 'object' || Array.isArray(body)) return;
    const refuse = (field: string, allowed: readonly string[], where: string) => {
      void reply.status(403).send({
        error: `a chat's token cannot set \`${where}${field}\` here: it is the person's. An agent may send ${allowed.map((name) => `\`${name}\``).join(', ')}`,
        code: 'chat-forbidden-field',
        field: `${where}${field}`,
      });
      return reply;
    };
    const field = Object.keys(body).find((name) => !fields.includes(name));
    if (field !== undefined) return refuse(field, fields, '');
    // The workers' coordination tools are on by default in a shared project: an agent may take them
    // away, never give them where the person said no (docs/mesh-coordination.md#workers-and-flow-runs)
    const given = route ? meshToolsGiven(route, body) : null;
    if (given !== null) return refuseMeshTools(reply, given);
    // A relaunch replaces the task list whole: a task the person set to `false`, resent without it,
    // would fall back to the default, on. Kept or refused, never dropped (M3)
    const dropped = route === 'POST /orchestrations/:id/relaunch' ? relaunchDropsNo(core, (req.params as { id?: unknown }).id, body) : null;
    if (dropped !== null) return refuseDroppedNo(reply, dropped);
    // A schedule's target is what a chat or an orchestration is started from later, so it is held to
    // the fields the same agent could send to start one now: never a permission mode or a tool list
    const target: unknown = route && ROUTE_DOCS[route]?.workTarget ? (body as { target?: unknown }).target : undefined;
    if (target !== null && typeof target === 'object' && !Array.isArray(target)) {
      const { chat, spec } = target as { chat?: unknown; spec?: unknown };
      const checks: Array<[unknown, string, string]> = [
        [chat, 'POST /chats', 'target.chat.'],
        [spec, 'POST /orchestrations', 'target.spec.'],
      ];
      const stray = Object.keys(target).find((name) => !['kind', 'chat', 'spec'].includes(name));
      if (stray !== undefined) return refuse(stray, ['kind', 'chat', 'spec'], 'target.');
      // The spec is what `POST /orchestrations` takes, so a chat that acts as the owner there sends it whole (D12)
      const ownsSpec = claudioMcpChat(core, req.actor);
      for (const [part, source, where] of checks) {
        if (ownsSpec && source === 'POST /orchestrations') continue;
        const allowed = ROUTE_DOCS[source]?.workFields;
        if (!allowed || part === null || typeof part !== 'object' || Array.isArray(part)) continue;
        const bad = Object.keys(part).find((name) => !allowed.includes(name));
        if (bad !== undefined) return refuse(bad, allowed, where);
      }
      const scheduled = ownsSpec ? null : meshToolsIn(spec, 'target.spec.');
      if (scheduled !== null) return refuseMeshTools(reply, scheduled);
      // An edit replaces the target whole: the graph's or a task's `false` left out would become on
      const droppedHere = ownsSpec || route !== 'PATCH /schedules/:id' ? null : scheduleDropsNo(core, (req.params as { id?: unknown }).id, spec);
      if (droppedHere !== null) return refuseDroppedNo(reply, droppedHere);
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    // Another device's reads of what holds the person's work or credentials whole are recorded as writes are
    const deviceRead = isDeviceActor(req.actor) && sensitiveRead(req.method, pathOf(req.url));
    if ((!MUTATING.has(req.method) && !deviceRead) || req.actor === 'webhook') return;
    // A refused one is still recorded: somebody was turned away
    if (reply.statusCode < 400 && UNAUDITED.has(`${req.method} ${req.routeOptions.url ?? ''}`)) return;
    const path = pathOf(req.url);
    const anonymous = req.actor === 'anonymous';
    // A refused spelling of a path is a refusal like the others, whatever it looked like
    if (!anonymous && !(req.routeOptions.url ?? path).startsWith(`${API_PREFIX}/`) && !path.startsWith(`${API_PREFIX}/`)) return;
    const stored = path.length > MAX_AUDIT_PATH ? path.slice(0, MAX_AUDIT_PATH) : path;
    const entry = {
      at: new Date().toISOString(),
      actor: req.actor ?? 'local',
      method: req.method,
      // The query string is dropped: it can carry `?token=`, and the path is what a filter needs
      path: stored,
      status: reply.statusCode,
      summary: auditSummary(req.method, req.routeOptions.url, stored),
      route: auditRoute(req.method, req.routeOptions.url),
    };
    // Whoever can reach the port writes these, so they go to their own small ring and can never
    // push what identified callers did out of the log
    if (anonymous) core.db.appendAuditRefusal(entry);
    else core.db.appendAudit(entry);
  });

  return { backoff, backoffKey: (req) => backoffKey(req, runtimeHosts) };
}

/**
 * Where a graph a chat's token sends gives its workers the coordination tools (`meshTools: true`, on
 * the graph or on a task), or null. They are on by default in a shared project, so `false` only takes
 * them away and is the agent's to send; `true` could undo the person's no, and is the person's. This
 * reads only the body: leaving a `false` out of what replaces a graph is {@link droppedNo}'s, and the
 * project's `orchestrations.meshTools: false`, which no graph undoes, is the core's (`Orchestrator.meshAccessFor`).
 */
function meshToolsIn(spec: unknown, where: string): string | null {
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const { meshTools, tasks } = spec as { meshTools?: unknown; tasks?: unknown };
  if (meshTools === true) return `${where}meshTools`;
  if (!Array.isArray(tasks)) return null;
  const index = tasks.findIndex((task: unknown) => task !== null && typeof task === 'object' && (task as { meshTools?: unknown }).meshTools === true);
  return index === -1 ? null : `${where}tasks[${index}].meshTools`;
}

/**
 * Where a new graph leaves out a `meshTools: false` the old one held: the graph's own, or a task's, by
 * its id or under a new one (a task the old graph did not have on). `true` is refused before (`meshToolsIn`); what is not sent is the default, on, so leaving
 * the field out would undo the person's no. Null when nothing is dropped.
 */
function droppedNo(old: { meshTools?: boolean; tasks?: ReadonlyArray<{ id: string; meshTools?: boolean }> }, sent: unknown, where: string, graphToo: boolean): string | null {
  if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) return null;
  const { meshTools, tasks } = sent as { meshTools?: unknown; tasks?: unknown };
  if (graphToo && old.meshTools === false && meshTools !== false) return `${where}meshTools`;
  if (!Array.isArray(tasks)) return null;
  const oldTasks = old.tasks ?? [];
  if (!oldTasks.some((task) => task.meshTools === false)) return null;
  // A task is the person's no unless it is one the old graph had on: renaming the task that said no
  // (a new id) and leaving the field out is the same drop as keeping its id (M8 of the security review)
  const on = new Set(oldTasks.filter((task) => task.meshTools !== false).map((task) => task.id));
  const index = tasks.findIndex((task: unknown) => {
    if (task === null || typeof task !== 'object') return false;
    const { id, meshTools: own } = task as { id?: unknown; meshTools?: unknown };
    return !(typeof id === 'string' && on.has(id)) && own !== false;
  });
  return index === -1 ? null : `${where}tasks[${index}].meshTools`;
}

/** A relaunch's tasks against the graph it starts from; an unknown graph is the route's 404 */
function relaunchDropsNo(core: Core, id: unknown, body: object): string | null {
  if (typeof id !== 'string') return null;
  let old: OrchestrationSpec;
  try {
    old = core.orchestrator.specOf(id);
  } catch {
    return null;
  }
  // A chat's token sends only `tasks` here: the graph's own setting is kept from the original
  return droppedNo(old, { tasks: (body as { tasks?: unknown }).tasks }, '', false);
}

/** A schedule edit's graph against the one it replaces; an unknown schedule is the route's 404 */
function scheduleDropsNo(core: Core, id: unknown, spec: unknown): string | null {
  if (typeof id !== 'string' || spec === undefined) return null;
  let target: Schedule['target'];
  try {
    target = core.schedules.get(id).target;
  } catch {
    return null;
  }
  return target.kind === 'orchestration' ? droppedNo(target.spec, spec, 'target.spec.', true) : null;
}

function refuseDroppedNo(reply: FastifyReply, field: string): FastifyReply {
  void reply.status(403).send({
    error: `a chat's token cannot leave \`${field}\` out: the person set it to false, and left out it would become the default, on. Send \`false\` to keep it; changing it is the person's`,
    code: 'chat-forbidden-field',
    field,
  });
  return reply;
}

/** The graph a route's body launches, for `meshToolsIn`: a launch's body, a relaunch's tasks */
function meshToolsGiven(route: string, body: object): string | null {
  if (route === 'POST /orchestrations') return meshToolsIn(body, '');
  if (route === 'POST /orchestrations/:id/relaunch') return meshToolsIn({ tasks: (body as { tasks?: unknown }).tasks }, '');
  return null;
}

function refuseMeshTools(reply: FastifyReply, field: string): FastifyReply {
  void reply.status(403).send({
    error: `a chat's token cannot set \`${field}\` to true: giving the workers the coordination tools where the person said no is the person's. An agent may send \`false\`, or leave it out for the default`,
    code: 'chat-forbidden-field',
    field,
  });
  return reply;
}

/**
 * Whether a write comes from a page of another site. A request with no `Origin` and no
 * `Sec-Fetch-Site` is not a browser's (a CLI, a script, a chat's `curl`) and passes; an origin on
 * `CLAUDIO_CORS_ORIGIN` passes; otherwise the page must have been served from the authority it is
 * writing to (behind the dev server, the one it forwarded). An opaque origin (`null`) is never ours.
 */
function crossSite(req: FastifyRequest, mode: AuthMode): boolean {
  const origin = req.headers.origin;
  if (origin !== undefined && allowedOrigin(origin, mode) !== null) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return true;
  if (origin === undefined) return false;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return true;
  }
  const forwarding = forwardingOf(req);
  const own = typeof forwarding === 'object' ? forwarding.host : req.headers.host;
  return own === undefined || host.toLowerCase() !== own.toLowerCase();
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Who made the request: a token id, an OIDC subject, `desktop`, `chat:<chatId>`, `device:<id>` for another of the person's devices, `webhook`, `anonymous` for a refused host, or `local` when nothing guards the API */
    actor: string | null;
    /** The auth mode right now, read when asked: it can change under a running server */
    readonly authMode: AuthMode;
  }
}
