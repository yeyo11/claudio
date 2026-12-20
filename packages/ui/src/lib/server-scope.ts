/*
 * Which Claudio server this page talks to, and the three things that follow from it: the base of
 * its API, the prefix of its routes and the suffix of its browser-storage keys.
 *
 * The scope is a property of the address and is fixed for the life of the page: `/s/<id>/…` is the
 * server `<id>` driven through this one (docs/plans/claudio-servers.md §4.3), everything else is
 * this server. Switching servers is a navigation to the other address, so no module state, cache,
 * draft or stream of one server can be mistaken for another's. This file sits at the bottom of the
 * web stack because the chat package keys its drafts by it too.
 */

/** The fixed id of the server the page was opened from. A remote's id is never this one. */
export const LOCAL_SERVER_ID = 'local';

/** This server's own API, where the hub's sign-in and every hub-only call go, whatever the scope */
export const HUB_API = '/api';

/** First path segment of every route of a remote scope */
export const SCOPE_SEGMENT = 's';

/**
 * First path segment of every route of another of the person's devices, reached through this one's
 * mesh gateway (docs/devices-ui.md, decision 2.3 A: `/d/<device id>/…`). Its scope id is
 * `d:<device id>`: the colon never appears in a server id, so the two kinds of scope cannot meet in a
 * storage key or a cache hash.
 */
export const DEVICE_SEGMENT = 'd';

const DEVICE_PREFIX = 'd:';

// What `servers.json` ids look like. Narrow on purpose: the id goes into a path and a storage key,
// and an address like `/s/..%2f..` must not become a base that points somewhere else.
const SERVER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** An id that may name a remote: well formed, and not the reserved `local` */
export function isRemoteServerId(value: string | null | undefined): value is string {
  return typeof value === 'string' && value !== LOCAL_SERVER_ID && SERVER_ID.test(value);
}

// A device's id is its public key in hex (docs/mesh-devices.md); nothing else may name one in a path
const DEVICE_ID = /^[0-9a-f]{16,128}$/;

/** A device's id as the mesh writes it: lower-case hex, nothing that could climb out of a path */
export function isDeviceId(value: string | null | undefined): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}

/** The scope id of another of the person's devices */
export function deviceScopeId(deviceId: string): string {
  return `${DEVICE_PREFIX}${deviceId}`;
}

/** The device a scope id names, or null for this server's scope and a Servers remote's */
export function deviceOfScope(scopeId: string): string | null {
  if (!scopeId.startsWith(DEVICE_PREFIX)) return null;
  const device = scopeId.slice(DEVICE_PREFIX.length);
  return isDeviceId(device) ? device : null;
}

/**
 * `/s/<id>/rest` or `/d/<device>/rest` → the scope id and the path inside that scope; null for any
 * address outside a remote scope
 */
export function parseScopedPath(pathname: string): { serverId: string; path: string } | null {
  const parts = pathname.split('/');
  const id = parts[2];
  const rest = `/${parts.slice(3).join('/')}`;
  if (parts[1] === SCOPE_SEGMENT) return isRemoteServerId(id) ? { serverId: id, path: rest } : null;
  if (parts[1] === DEVICE_SEGMENT) return isDeviceId(id) ? { serverId: deviceScopeId(id), path: rest } : null;
  return null;
}

/** The API a scope talks to: the hub's own, a remote's through the hub's gateway, or a device's through the mesh gateway */
export function apiBase(serverId: string): string {
  if (serverId === LOCAL_SERVER_ID) return HUB_API;
  const device = deviceOfScope(serverId);
  if (device) return `${HUB_API}/forward/${device}/api`;
  return `${HUB_API}/servers/${encodeURIComponent(serverId)}/api`;
}

/** The router's basename for a scope; `undefined` for the local one, whose routes are unprefixed */
export function routerBasename(serverId: string): string | undefined {
  if (serverId === LOCAL_SERVER_ID) return undefined;
  const device = deviceOfScope(serverId);
  return device ? `/${DEVICE_SEGMENT}/${device}` : `/${SCOPE_SEGMENT}/${serverId}`;
}

/** Where a path of a scope lives in the browser's address bar */
export function scopedHref(serverId: string, path: string): string {
  const prefix = routerBasename(serverId) ?? '';
  return path === '/' && prefix ? prefix : `${prefix}${path}`;
}

/**
 * A browser-storage key of per-server data. The local server keeps its keys exactly as they were
 * (nothing to migrate), a remote's carry `:<serverId>`. Theme, language and motion never go through
 * this: they belong to the person, not to a server.
 */
export function scopedKey(key: string, serverId: string = activeServerId()): string {
  return serverId === LOCAL_SERVER_ID ? key : `${key}:${serverId}`;
}

let active: string | null = null;

function detect(): string {
  if (typeof window === 'undefined') return LOCAL_SERVER_ID;
  return parseScopedPath(window.location.pathname)?.serverId ?? LOCAL_SERVER_ID;
}

/** The scope of this page: read from the address the first time it is asked, then fixed */
export function activeServerId(): string {
  active ??= detect();
  return active;
}

/** The API base of this page's scope */
export function activeBase(): string {
  return apiBase(activeServerId());
}

/** The other device this page drives through the mesh gateway, or null on this device and in a Servers scope */
export function activeDeviceId(): string | null {
  return deviceOfScope(activeServerId());
}

/** For tests: pins the scope, or with `null` makes the next read detect it again */
export function setActiveServer(serverId: string | null): void {
  active = serverId;
}
