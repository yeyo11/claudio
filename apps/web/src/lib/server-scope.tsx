import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { activeBase, activeDeviceId, activeServerId, deviceScopeId, LOCAL_SERVER_ID, scopedHref } from '@claudio/ui/lib/server-scope';
import { DeviceScopeGate } from '../components/devices/DeviceScopeGate';
import { requestResponseAt } from '../api';
import { isHubOnly, RECORD_READ_MS, routeOnServer, type RecordExists } from './server-routes';

/*
 * The Claudio the page drives: this one (`local`) or another of the person's devices reached through
 * it over the mesh, whose pages live under `/d/<device id>/…` (docs/devices-ui.md).
 *
 * The scope is the address, fixed when the page loads: the API client, the event feed, the query
 * cache, the browser-storage keys and the router's basename are all derived from it, so nothing of
 * one device can be shown or written as another's. Switching is therefore a navigation to the
 * other address, not a state change.
 */

/** A record is there when its read answers 2xx; any refusal (a 404, a 409 of the gateway) or a failure is not */
export const recordExists: RecordExists = async (base, path, signal) => {
  await requestResponseAt(base, path, { signal, timeoutMs: RECORD_READ_MS });
  return true;
};

export interface ServerScope {
  /** `'local'`, or the scope id (`d:<device id>`) of the other device this page drives */
  serverId: string;
  /** The API base of the scope: `/api`, or `/api/forward/<device>/api` through the mesh gateway */
  base: string;
  /** Another device's scope: pages that belong to this device alone are not drawn */
  remote: boolean;
  /** The other device of the person this page drives through the mesh gateway (`/d/<id>/…`); null otherwise */
  deviceId: string | null;
  /**
   * Opens another of the person's devices, or this one again with `null`: on the same page when it
   * exists there (a page that names a record, when that device has the record), else on the list the
   * record belongs to, else on its Home. The device list is the whole trust (docs/mesh-devices.md).
   */
  switchToDevice: (device: string | null) => Promise<void>;
}

const Context = createContext<ServerScope | null>(null);

export function ServerScopeProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const serverId = activeServerId();
  const switchToDevice = useCallback(
    async (device: string | null) => {
      const to = device === null ? LOCAL_SERVER_ID : deviceScopeId(device);
      const page = await routeOnServer(pathname, to, recordExists);
      // A full load, on purpose: module-level state (the feed, notifications, drafts in memory)
      // belongs to one device and is rebuilt from the new address
      window.location.assign(scopedHref(to, page));
    },
    [pathname],
  );
  const value = useMemo<ServerScope>(
    () => ({ serverId, base: activeBase(), remote: serverId !== LOCAL_SERVER_ID, deviceId: activeDeviceId(), switchToDevice }),
    [serverId, switchToDevice],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useServerScope(): ServerScope {
  const value = useContext(Context);
  if (!value) throw new Error('useServerScope needs a ServerScopeProvider above it');
  return value;
}

/**
 * Whether the surface of this device alone at `path` (an address, a Settings `#section`) is hidden
 * here. One helper, so the rule is not scattered as checks of the scope.
 */
export function useHubOnlyHidden(path: string): boolean {
  // The scope is the address and never changes under a mounted page, so no context is needed
  return activeServerId() !== LOCAL_SERVER_ID && isHubOnly(path, activeServerId());
}

/**
 * Inside another of the person's devices the pages wait for that device to be known and to answer
 * (`DeviceScopeGate`); this device's own scope renders its children at once, without a read.
 */
export function ServerScopeGate({ children }: { children: ReactNode }) {
  const { deviceId } = useServerScope();
  if (deviceId) return <DeviceScopeGate device={deviceId}>{children}</DeviceScopeGate>;
  return <>{children}</>;
}
