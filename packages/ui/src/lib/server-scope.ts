/*
 * Which Claudio this page talks to, and the three things that follow from it: the base of its API,
 * the prefix of its routes and the suffix of its browser-storage keys.
 *
 * The scope is a property of the address and is fixed for the life of the page: `/d/<id>/…` is
 * another of the person's devices driven through this one (docs/devices-ui.md), everything else is
 * this server. Switching is a navigation to the other address, so no module state, cache, draft or
 * stream of one device can be mistaken for another's. This file sits at the bottom of the web stack
 * because the chat package keys its drafts by it too.
 */

/** The fixed id of the server the page was opened from. Another device's scope id is never this one. */
export const LOCAL_SERVER_ID = 'local';

/** This server's own API, where the hub's sign-in and every hub-only call go, whatever the scope */
export const HUB_API = '/api';

/**
 * First path segment of every route of another of the person's devices, reached through this one's
 * mesh gateway (docs/devices-ui.md, decision 2.3 A: `/d/<device id>/…`). Its scope id is
 * `d:<device id>`.
 */
export const DEVICE_SEGMENT = 'd';

const DEVICE_PREFIX = 'd:';

// A device's id is its public key in hex (docs/mesh-devices.md); nothing else may name one in a path,
// so an address like `/d/..%2f..` never becomes a base that points somewhere else
const DEVICE_ID = /^[0-9a-f]{16,128}$/;

/** A device's id as the mesh writes it: lower-case hex, nothing that could climb out of a path */
export function isDeviceId(value: string | null | undefined): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}

/** The scope id of another of the person's devices */
export function deviceScopeId(deviceId: string): string {
  return `${DEVICE_PREFIX}${deviceId}`;
}

/** The device a scope id names, or null for this server's own scope */
export function deviceOfScope(scopeId: string): string | null {
  if (!scopeId.startsWith(DEVICE_PREFIX)) return null;
  const device = scopeId.slice(DEVICE_PREFIX.length);
  return isDeviceId(device) ? device : null;
}

/**
 * `/d/<device>/rest` → the scope id and the path inside that scope; null for any address outside
 * another device's scope
 */
export function parseScopedPath(pathname: string): { serverId: string; path: string } | null {
  const parts = pathname.split('/');
  const id = parts[2];
  const rest = `/${parts.slice(3).join('/')}`;
  if (parts[1] === DEVICE_SEGMENT) return isDeviceId(id) ? { serverId: deviceScopeId(id), path: rest } : null;
  return null;
}

/** The API a scope talks to: this server's own, or a device's through the mesh gateway; anything else is this server's */
export function apiBase(serverId: string): string {
  const device = deviceOfScope(serverId);
  return device ? `${HUB_API}/forward/${device}/api` : HUB_API;
}

/** The router's basename for a scope; `undefined` for this server's, whose routes are unprefixed */
export function routerBasename(serverId: string): string | undefined {
  const device = deviceOfScope(serverId);
  return device ? `/${DEVICE_SEGMENT}/${device}` : undefined;
}

/** Where a path of a scope lives in the browser's address bar */
export function scopedHref(serverId: string, path: string): string {
  const prefix = routerBasename(serverId) ?? '';
  return path === '/' && prefix ? prefix : `${prefix}${path}`;
}

/**
 * A browser-storage key of per-device data. This server keeps its keys exactly as they were
 * (nothing to migrate), another device's carry `:<scope id>`. Theme, language and motion never go
 * through this: they belong to the person, not to a device.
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

/** The other device this page drives through the mesh gateway, or null on this device */
export function activeDeviceId(): string | null {
  return deviceOfScope(activeServerId());
}

/** For tests: pins the scope, or with `null` makes the next read detect it again */
export function setActiveServer(serverId: string | null): void {
  active = serverId;
}
