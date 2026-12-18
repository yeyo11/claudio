import { MeshError } from './protocol.ts';
import type { ApiFit } from './forward.ts';

/*
 * The rules of the device gateway (docs/mesh-devices.md): `/api/forward/<device>/api/*` is another of
 * the person's devices' `/api/*`, reached over the mesh daemons. It keeps every lesson of Servers'
 * gateway (docs/servers.md, "The gateway"; apps/api/src/routes/servers-gateway.ts): the path stays
 * under `/api/` however it is decoded, one hop, the entry's credentials stay on the entry, redirects
 * are never followed, nothing the device answers can act in the entry's origin, and a device out of
 * the version range is reported, never half-used. Only the transport changed: the daemons' iroh
 * stream instead of a paired token over HTTPS, so the device is told who asks by the daemon's
 * claim (`device:<id>`), never by a credential.
 */

/** The methods the daemon forwards; a WebSocket opens with `GET` */
export const FORWARD_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type ForwardMethod = (typeof FORWARD_METHODS)[number];

/** The largest request body the daemons carry (`--forward-max-body`) */
export const FORWARD_MAX_BODY = 64 * 1024 * 1024;

/** One hop: a device's own forwarding, Servers and its pairing are never reached through another device */
const ONE_HOP = /^\/api\/(?:servers|server-links|forward)(?:\/|$)/i;
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/;
const DEVICE_ID = /^[0-9a-f]{64}$/;

export interface ForwardRefusal {
  status: number;
  code: string;
  error: string;
}

export const isForwardRefusal = (value: unknown): value is ForwardRefusal =>
  typeof value === 'object' && value !== null && typeof (value as { status?: unknown }).status === 'number' && typeof (value as { code?: unknown }).code === 'string';

/**
 * The path on the device a request names, checked as the daemons check it, or why it is refused. The
 * path is decoded until it stops changing, and every spelling must stay under `/api/` with no dot
 * segment, empty segment or backslash, so no decoder between here and the device's router can make
 * it another path. An encoded slash, backslash, dot or NUL is refused outright, as the daemon does.
 */
export function checkForwardPath(path: string): ForwardRefusal | null {
  const refused = (error: string): ForwardRefusal => ({ status: 400, code: 'forward.path-refused', error });
  if (!path.startsWith('/api/')) return refused('the gateway relays a device’s /api/… only');
  if (/[\\\s#\u0000-\u001f\u007f]/.test(path) || /%(?:2f|5c|2e|00)/i.test(path)) return refused('an encoded slash, dot or backslash, a space or a control character is another path to whoever decodes it');
  let current = path;
  for (let round = 0; ; round += 1) {
    if (round === 4) return refused('the path is encoded too many times over');
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return refused('the path has a malformed escape');
    }
    if (!decoded.startsWith('/api/') || DOT_SEGMENT.test(decoded) || decoded.includes('//') || decoded.includes('\\')) return refused('the path must stay under /api/ however it is decoded');
    if (ONE_HOP.test(decoded)) return { status: 403, code: 'forward.one-hop', error: "a device's own forwarding and servers are never reached through another device" };
    if (decoded === current) break;
    current = decoded;
  }
  if (new URL(path, 'https://gateway.invalid').pathname !== path) return refused('the path is not in its normal form');
  return null;
}

/** The device and the path on it a gateway URL names (`/api/forward/<device>/api/…?query`), or why it is refused */
export function forwardTarget(url: string): { device: string; path: string; query: string } | ForwardRefusal {
  const mark = url.indexOf('?');
  const raw = mark === -1 ? url : url.slice(0, mark);
  const query = mark === -1 ? '' : url.slice(mark + 1);
  const match = /^\/api\/forward\/([^/]+)(\/.*)?$/.exec(raw);
  if (!match) return { status: 400, code: 'forward.path-refused', error: 'the gateway relays /api/forward/<device>/api/… only' };
  const device = (match[1] ?? '').toLowerCase();
  if (!DEVICE_ID.test(device)) return { status: 400, code: 'forward.bad-device', error: 'the device must be a device id: 64 hexadecimal characters' };
  const path = match[2] ?? '';
  const refusal = checkForwardPath(path);
  return refusal ?? { device, path, query };
}

/** The query without `token`, the entry's own credential for a stream; every other parameter as it was written */
export function queryWithoutToken(query: string): string {
  const kept = query.split('&').filter((part) => {
    if (!part) return false;
    const key = part.split('=')[0] ?? '';
    let name: string;
    try {
      name = decodeURIComponent(key.replace(/\+/g, ' '));
    } catch {
      name = key;
    }
    return name !== 'token';
  });
  return kept.length ? `?${kept.join('&')}` : '';
}

/**
 * Request headers that leave the entry, what the API reads. The daemons hold an allowlist of their
 * own and drop the rest; this one is the entry's, so `Authorization`, cookies, `Origin`,
 * `X-Forwarded-*` and `Sec-Fetch-*` never even reach the daemon.
 */
const REQUEST_HEADERS: ReadonlySet<string> = new Set(['accept', 'accept-language', 'cache-control', 'content-type', 'if-match', 'if-modified-since', 'if-none-match', 'last-event-id', 'range']);

export function forwardRequestHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || !REQUEST_HEADERS.has(name)) continue;
    const joined = Array.isArray(value) ? value.join(', ') : value;
    if (/[\r\n\u0000]/.test(joined)) continue;
    out[name] = joined;
  }
  return out;
}

/** Response headers the browser gets from the device: no `Set-Cookie`, `Location`, CORS, HSTS or anything that acts on the entry's origin */
const RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-language',
  'content-range',
  'content-type',
  'etag',
  'last-modified',
  'retry-after',
  'vary',
  'x-accel-buffering',
]);

/**
 * What a device may answer as itself: JSON, event streams, its exports and the attachments it
 * shows inline. Anything else (an HTML page, an SVG, a script) would run in the entry's origin if
 * the browser opened it, so it becomes a download.
 */
const SAFE_TYPES: ReadonlySet<string> = new Set([
  'application/gzip',
  'application/json',
  'application/octet-stream',
  'application/pdf',
  'application/x-gzip',
  'application/x-ndjson',
  'application/x-tar',
  'application/zip',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'text/event-stream',
  'text/markdown',
  'text/plain',
]);

export function forwardResponseHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (RESPONSE_HEADERS.has(key)) out[key] = value;
  }
  const type = out['content-type'];
  const essence = type?.split(';')[0]?.trim().toLowerCase();
  if (essence !== undefined && !SAFE_TYPES.has(essence)) {
    out['content-type'] = 'application/octet-stream';
    out['content-disposition'] = 'attachment';
  }
  out['x-content-type-options'] = 'nosniff';
  return out;
}

/**
 * The status and code each of the daemons' refusals answers with. `version-mismatch` says which
 * side to update (`update`), from the device's range as presence last heard it.
 */
const REFUSALS: Record<string, { status: number; code: string }> = {
  unavailable: { status: 503, code: 'forward.mesh-unavailable' },
  disconnected: { status: 503, code: 'forward.mesh-unavailable' },
  'not-enrolled': { status: 409, code: 'forward.not-enrolled' },
  'no-such-device': { status: 404, code: 'forward.no-such-device' },
  'device-offline': { status: 409, code: 'forward.device-offline' },
  'device-revoked': { status: 409, code: 'forward.device-revoked' },
  'not-serving': { status: 409, code: 'forward.not-serving' },
  'version-mismatch': { status: 409, code: 'forward.version-mismatch' },
  'bad-path': { status: 400, code: 'forward.path-refused' },
  'bad-params': { status: 400, code: 'forward.bad-request' },
  'too-large': { status: 413, code: 'forward.body-too-large' },
  busy: { status: 503, code: 'forward.busy' },
  refused: { status: 403, code: 'forward.refused' },
  timeout: { status: 504, code: 'forward.timeout' },
  'target-failed': { status: 502, code: 'forward.target-failed' },
  'not-upgraded': { status: 502, code: 'forward.not-upgraded' },
};

export interface ForwardFailure extends ForwardRefusal {
  /** On `forward.version-mismatch`: the side to update */
  update?: 'device' | 'this';
}

/** The side a version mismatch asks to update, from the fit of the device's range */
export function sideToUpdate(fit: ApiFit): 'device' | 'this' | undefined {
  if (fit === 'device-too-old') return 'device';
  if (fit === 'this-too-old') return 'this';
  return undefined;
}

/** A forwarding error as the gateway answers it; anything the protocol does not name is `502 forward.failed` */
export function forwardFailure(error: unknown, deviceName: string, fit: ApiFit = 'unknown'): ForwardFailure {
  const reason = error instanceof MeshError ? error.reason : 'forward-failed';
  const known = REFUSALS[reason] ?? { status: 502, code: 'forward.failed' };
  const message = error instanceof Error ? error.message : 'the forwarded request failed';
  if (reason === 'version-mismatch') {
    const side = sideToUpdate(fit);
    const which = side === 'device' ? `update ${deviceName}` : side === 'this' ? 'update this device' : message;
    return { ...known, error: `${deviceName} and this device speak API versions the other does not take: ${which}`, ...(side ? { update: side } : {}) };
  }
  return { ...known, error: `${deviceName}: ${message}` };
}

/**
 * What a forwarded request (the actor `device:<id>`) may never do on the device it reaches: manage
 * the mesh identity, the devices or the person key, fan out again, or reach Servers. A device that
 * could would let one stolen machine enrol another, revoke the person's devices or export the person
 * key from any of them. It reads who it is and the device list, and nothing else here.
 */
const DEVICE_READS: ReadonlySet<string> = new Set(['/api/me', '/api/me/profile', '/api/me/settings', '/api/devices', '/api/presence']);
const MESH_MANAGEMENT = /^\/api\/(?:me|devices|presence)(?:\/|$)/;

export function deviceForbidden(method: string, path: string): ForwardRefusal | null {
  const bare = path.split('?')[0] ?? path;
  if (ONE_HOP.test(bare)) return { status: 403, code: 'forward.one-hop', error: "a forwarded request cannot reach this device's own forwarding or servers" };
  if (!MESH_MANAGEMENT.test(bare)) return null;
  if ((method === 'GET' || method === 'HEAD') && DEVICE_READS.has(bare.replace(/\/$/, ''))) return null;
  return { status: 403, code: 'forward.device-forbidden', error: "the person's identity, devices and keys are managed on the device itself, never through another one" };
}
