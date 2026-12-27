// A page that outlived a deploy: noticing it, and reloading into the build the server serves now.
//
// The page never reloads on its own. A half-written message in the composer is worth more than
// being current, so all this module does is raise an offer the shell shows as a banner, and carry
// out the reload once the person presses it.
import { useSyncExternalStore } from 'react';
import { chunkFile, isChunkLoadError } from '@claudio/ui/lib/chunks';
import { activeServerId, LOCAL_SERVER_ID } from '@claudio/ui/lib/server-scope';
import { useUnreachable } from './reachability';

// Replaced by Vite's `define` with the root package.json's version (vite.config.ts). Under the unit
// tests nothing replaces it, and `typeof` is the one way to read an undeclared name without throwing.
declare const __CLAUDIO_VERSION__: string | undefined;

/** The Claudio version this bundle was built from; empty when the build did not say. */
export const BUILD_VERSION: string = typeof __CLAUDIO_VERSION__ === 'string' ? __CLAUDIO_VERSION__ : '';

/**
 * The version the server moved to, or null when the page is current. A server older than the
 * `version` field sends none, and a build that does not know its own version cannot tell: neither
 * is a reason to interrupt anyone.
 */
export function serverVersionChange(build: string, server: unknown): string | null {
  if (!build || typeof server !== 'string' || server === '' || server === build) return null;
  return server;
}

// Told apart in @claudio/ui, where `lazyChunk` needs it too; re-exported for the app's own callers
export { isChunkLoadError };

// ---------- the offer ----------

export type ReloadOffer =
  /** The server says it runs another version */
  | { reason: 'updated'; version: string }
  /** A chunk of this build is gone, so the server changed even though no hello said to what */
  | { reason: 'stale' };

/** What the banner shows, for a page built as `build`. One per page; the tests make their own. */
export class ReloadOffers {
  private offer: ReloadOffer | null = null;
  /** The version the person already waved away: the next hello with it does not bring it back. */
  private dismissed: string | null = null;
  private readonly listeners = new Set<() => void>();
  /** Pages on screen that say the same thing with their own Reload: the banner steps aside for them */
  private pages = 0;

  constructor(private readonly build: string) {}

  /** What the banner shows: nothing while a page that is itself the offer holds it back */
  current = (): ReloadOffer | null => (this.pages > 0 ? null : this.offer);

  /** The offer whether or not the banner is held: what the page holding it reads to say why */
  standing = (): ReloadOffer | null => this.offer;

  /**
   * A page that is itself the offer (a route whose code is gone) holds the banner back while it
   * shows, so the screen has one Reload, the page's, and not the same gradient button twice. The
   * offer stays: the next page brings the banner back. Returns what lets go.
   */
  holdBanner(): () => void {
    this.pages += 1;
    this.emit();
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.pages -= 1;
      this.emit();
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Called with every `stream.hello`, so a reconnection after a server restart is when the page notices. */
  serverVersion(server: unknown): void {
    const version = serverVersionChange(this.build, server);
    if (version === null) {
      // The server went back to this build (a rollback): what was offered is no longer true
      if (this.offer?.reason === 'updated' && server === this.build) this.set(null);
      return;
    }
    if (version === this.dismissed || (this.offer?.reason === 'updated' && this.offer.version === version)) return;
    this.set({ reason: 'updated', version });
  }

  /** A lazy chunk failed to load. It shows even after a dismissal: the route it broke is right there. */
  staleChunk(): void {
    // A hello already said which version replaced this one, which is the better sentence
    if (this.offer) return;
    this.set({ reason: 'stale' });
  }

  dismiss(): void {
    if (this.offer?.reason === 'updated') this.dismissed = this.offer.version;
    this.set(null);
  }

  private set(next: ReloadOffer | null): void {
    this.offer = next;
    this.emit();
  }

  private emit(): void {
    this.listeners.forEach((listener) => listener());
  }
}

const offers = new ReloadOffers(BUILD_VERSION);

/**
 * The version a `stream.hello` carries. Inside another device's pages the feed is that device's,
 * through the gateway, while the page itself is still this device's own build: a device on another
 * version says nothing a reload could fix, and offering one kept the banner up for good (the page
 * reloaded into the same build). That skew is `ServerSkewBanner`'s to tell, so it is not an offer.
 */
export const noticeServerVersion = (server: unknown, remote: boolean = activeServerId() !== LOCAL_SERVER_ID, target: ReloadOffers = offers): void => {
  if (!remote) target.serverVersion(server);
};
/**
 * What the server answers for a file now: its status, or null when no answer came (offline, the
 * request blocked or aborted). A HEAD, past every cache: the worker answers only GETs, and a
 * response the browser kept from before says nothing about the server today. A redirected answer is
 * none either: behind a login proxy (Cloudflare Access) the HEAD lands on a sign-in page's 200.
 */
export type FileProbe = (url: string) => Promise<number | null>;

export const probeFile: FileProbe = (url) =>
  fetch(url, { method: 'HEAD', cache: 'no-store' }).then(
    (res) => (res.redirected ? null : res.status),
    () => null,
  );

/**
 * A chunk would not load. That alone says nothing: a navigation that aborted the request, a service
 * worker stopped with it in flight, or a network blip fail with the same words as a file a deploy
 * removed, and Vite raises `vite:preloadError` for all of them, handled or not. Only a file the
 * server says is not there (404, which is what it answers for a missing `/assets/` file, never the
 * shell) is a page that outlived its build, and only that is offered a reload. An error that does
 * not name a file of this origin (WebKit's "Importing a module script failed.") cannot be asked
 * about, so it offers nothing either; a new version still announces itself in the next hello.
 * Exported for the tests, which hand in their own probe and offers.
 */
export async function noticeChunkFailure(error: unknown, probe: FileProbe = probeFile, target: ReloadOffers = offers): Promise<void> {
  const url = chunkFile(error, typeof location === 'undefined' ? 'http://claudio.invalid/' : location.href);
  if (url === null) return;
  if ((await probe(url)) === 404) target.staleChunk();
}
export const noticeStaleChunk = (error: unknown): void => void noticeChunkFailure(error);
export const dismissReloadOffer = (): void => offers.dismiss();
export const holdReloadBanner = (): (() => void) => offers.holdBanner();

export function useReloadOffer(): ReloadOffer | null {
  const offer = useSyncExternalStore(offers.subscribe, offers.current, offers.current);
  // A server that cannot be reached has its own screen, and a reload would only fail the same way:
  // the offer is kept, and comes back if the server answers with another version
  return useUnreachable() ? null : offer;
}

/**
 * The offer as a piece whose code would not load reads it, the stale page included: that page holds
 * the banner back on mount, and through `useReloadOffer` it would then never see the 404 that raised it
 */
export function useStandingReloadOffer(): ReloadOffer | null {
  const offer = useSyncExternalStore(offers.subscribe, offers.standing, offers.standing);
  return useUnreachable() ? null : offer;
}

// ---------- the reload ----------

/** Long enough for a phone to fetch the new shell; short enough that the button does not seem dead. */
export const WORKER_HANDOVER_MS = 5000;

/** What of `navigator.serviceWorker` the reload uses, so the tests can hand in a fake. */
export interface WorkerContainer {
  readonly controller: unknown;
  getRegistration(): Promise<{ update(): Promise<unknown>; readonly installing: unknown; readonly waiting: unknown } | undefined>;
  addEventListener(type: 'controllerchange', listener: () => void): void;
  removeEventListener(type: 'controllerchange', listener: () => void): void;
}

/**
 * Reloads into the build the server serves now.
 *
 * With a service worker in control, a plain reload is answered by that worker from the shell of its
 * own build, and the page comes back exactly as stale as it was. So the worker is asked to update
 * first. The new one calls `skipWaiting()` and `clients.claim()` itself, and once it controls the
 * page (`controllerchange`) the reload reaches the new shell. When `update()` finds nothing newer,
 * the worker in control already is the new one and there is nothing to wait for. The wait has a
 * limit: a worker that never takes over must not leave the button doing nothing.
 */
export async function reloadApp({
  container = typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? (navigator.serviceWorker as WorkerContainer) : undefined,
  reload = () => window.location.reload(),
  timeoutMs = WORKER_HANDOVER_MS,
}: { container?: WorkerContainer; reload?: () => void; timeoutMs?: number } = {}): Promise<void> {
  if (!container?.controller) return reload();
  let registration: Awaited<ReturnType<WorkerContainer['getRegistration']>>;
  try {
    registration = await container.getRegistration();
  } catch {
    return reload();
  }
  if (!registration) return reload();

  let onChange = (): void => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Listening before asking: the new worker may claim the page before `update()` resolves
  const handedOver = new Promise<void>((resolve) => {
    onChange = resolve;
    container.addEventListener('controllerchange', onChange);
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await registration.update();
    if (registration.installing || registration.waiting) await handedOver;
  } catch {
    // Offline or the script failed to parse: the reload is still the best there is
  } finally {
    clearTimeout(timer);
    container.removeEventListener('controllerchange', onChange);
  }
  reload();
}

/**
 * Listens for the chunk failures no route wrapper catches: Vite's own preload of a lazy module's
 * dependencies, and a dynamic import some component awaited without handling it.
 */
export function watchChunkErrors(): void {
  if (typeof window === 'undefined') return;
  // Vite raises it for every failed import of a lazy module, even one its caller handles: what it
  // carries is checked like any other chunk failure, and the import still rejects for its caller
  window.addEventListener('vite:preloadError', (event) => noticeStaleChunk((event as Event & { payload?: unknown }).payload));
  window.addEventListener('unhandledrejection', (event) => {
    if (isChunkLoadError(event.reason)) noticeStaleChunk(event.reason);
  });
}
