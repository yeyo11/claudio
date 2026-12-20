import type { MyDevicesUpdate } from '@claudio/shared';
import { useSyncExternalStore } from 'react';

/*
 * Where Update all my devices is asked for (the switcher's menu, Tú's device list, the version
 * notice) and where its result lives until the person closes it (decision 4.3 A). The result is kept
 * in the tab's session storage, not in the page: the switcher may start the update from another
 * device's pages and land on Tú with a full load, and the card must still be there.
 */

const OPEN_EVENT = 'claudio:update-all';
const RESULT_KEY = 'claudio.devices.updateResult';

/** Asks the shell's host to open the confirmation dialog */
export function openUpdateAll(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function onOpenUpdateAll(listener: () => void): () => void {
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
}

const listeners = new Set<() => void>();
let cached: { raw: string | null; value: MyDevicesUpdate | null } = { raw: null, value: null };

function read(): MyDevicesUpdate | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(RESULT_KEY);
  } catch {
    return cached.value;
  }
  if (raw === cached.raw) return cached.value;
  let value: MyDevicesUpdate | null = null;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && 'devices' in parsed && Array.isArray(parsed.devices) && 'version' in parsed && typeof parsed.version === 'string') value = parsed as MyDevicesUpdate;
  } catch {
    value = null;
  }
  cached = { raw, value };
  return value;
}

/** Keeps the result until "Close", or clears it with null */
export function setUpdateResult(result: MyDevicesUpdate | null): void {
  try {
    if (result) sessionStorage.setItem(RESULT_KEY, JSON.stringify(result));
    else sessionStorage.removeItem(RESULT_KEY);
  } catch {
    // A browser that refuses storage still shows the result for as long as the page lives
    cached = { raw: result ? JSON.stringify(result) : null, value: result };
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useUpdateResult(): MyDevicesUpdate | null {
  return useSyncExternalStore(subscribe, read, () => null);
}
