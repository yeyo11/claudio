// Code split off the main bundle, loaded on first use, and what happens when that load fails.
//
// A dynamic import fails for two very different reasons: the file is gone (the server moved to
// another build), or the request never finished (the page navigated away, a service worker stopped
// with it in flight, a network blip). `React.lazy` cannot tell them apart and hands both to the
// nearest error boundary, and React logs every error a boundary catches to the console. So every
// lazy component of the app goes through `lazyChunk`, which never rejects for a chunk: it asks once
// more, and when the chunk still does not load it draws the caller's fallback in its place and
// tells the app's policy, which decides whether the file is really gone.
import { lazy, useEffect, useState, type ComponentType } from 'react';

// Each engine words it its own way (Chrome, Safari, Firefox), and Vite has one for a stylesheet.
// WebKit also says "'text/html' is not a valid JavaScript MIME type" when a script URL answered
// with the shell, and a bare "Load failed" when an import cannot be fetched.
const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|is not a valid JavaScript MIME type/i;
// "Load failed" is also what WebKit says about any fetch that fails (the API, an image), so it only
// counts when the same message names the import or the build's `/assets/` file it was after
const IMPORT_LOAD_FAILED = /\bLoad failed\b[^]*(?:\bimport|\/assets\/)|(?:\bimport|\/assets\/)[^]*\bLoad failed\b/i;

const isChunkMessage = (message: string): boolean => CHUNK_ERROR.test(message) || IMPORT_LOAD_FAILED.test(message);

const messageOf = (error: unknown): string | null => {
  if (typeof error === 'string') return error;
  if (!error || typeof error !== 'object') return null;
  const { message } = error as { message?: unknown };
  return typeof message === 'string' ? message : null;
};

/**
 * Whether an error is a lazy chunk that would not load. After a deploy the old build's hashed files
 * are gone from the server, so the first route this page has not visited yet fails to load; an
 * aborted request fails with the same words.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'ChunkLoadError') return true;
  const message = messageOf(error);
  return message !== null && isChunkMessage(message);
}

// An absolute URL, or the build's `/assets/` path Vite names for a stylesheet it could not preload
const FILE_IN_MESSAGE = /https?:\/\/[^\s'"()]+|\/assets\/[^\s'"()]+/;

/**
 * The file a chunk error names, resolved against `base`, when it is one of this origin's: the one
 * thing that can be asked whether it is still there. Null when the engine did not say (WebKit's
 * "Importing a module script failed.") or named another origin's file.
 */
export function chunkFile(error: unknown, base: string): string | null {
  if (!isChunkLoadError(error)) return null;
  const found = FILE_IN_MESSAGE.exec(messageOf(error) ?? '')?.[0];
  if (!found) return null;
  try {
    const url = new URL(found, base);
    return url.origin === new URL(base).origin ? url.href : null;
  } catch {
    return null;
  }
}

/** How long a chunk that failed to load is given before it is asked for again. */
export const CHUNK_RETRY_MS = 600;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Loads a chunk, asking once more after a moment when it fails as a chunk does: a network blip or a
 * server restarting fails the first request of a chunk that is still there. Resolves to null when
 * the second answer is the same; any other failure is thrown.
 */
export async function loadChunk<T>(load: () => Promise<T>, wait: (ms: number) => Promise<void> = pause): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    if (!isChunkLoadError(error)) throw error;
  }
  await wait(CHUNK_RETRY_MS);
  try {
    return await load();
  } catch (error) {
    if (!isChunkLoadError(error)) throw error;
    return null;
  }
}

/** What the app decides about chunks; the packages only draw. */
export interface ChunkPolicy {
  /** Loads a chunk, resolving to null when it would not load (`loadChunk` by default) */
  load<T>(load: () => Promise<T>): Promise<T | null>;
  /** A chunk would not load, with the last error it failed with: whether that is a new build is the app's call */
  failed(error: unknown): void;
}

const BY_DEFAULT: ChunkPolicy = { load: (load) => loadChunk(load), failed: () => {} };
let policy: ChunkPolicy = BY_DEFAULT;

/** The app sets its policy once, before anything lazy is drawn. Returns what puts the default back (for the tests). */
export function setChunkPolicy(next: ChunkPolicy): () => void {
  policy = next;
  return () => {
    policy = BY_DEFAULT;
  };
}

/** The fallback of a piece the screen does without: a panel that does not open, an option that does not show. */
export const Nothing = (): null => null;

/**
 * `React.lazy`, for code that may not load. A chunk that fails is asked for once more (the policy's
 * `load`); when it still fails, `fallback` is drawn with the same props instead of the error going
 * to a boundary (which React logs, and which took a widget, a tab or the whole page down), and the
 * policy is told. `React.lazy` keeps whatever it resolved for good, so after a fallback the next
 * mount starts a load of its own rather than finding the fallback cached for the session. Any
 * other failure is thrown as before.
 */
export function lazyChunk<P extends object>(load: () => Promise<ComponentType<P>>, fallback: ComponentType<P>): ComponentType<P> {
  const Fallback = fallback;
  const attempt = (): ComponentType<P> => {
    const Loaded: ComponentType<P> = lazy(async () => {
      let failure: unknown;
      const loaded = await policy.load(() =>
        load().catch((error: unknown) => {
          failure = error;
          throw error;
        }),
      );
      if (loaded) return { default: loaded };
      policy.failed(failure);
      // This mount shows the fallback, and its unmount readies a load of its own for the next one.
      // The attempt is not replaced here, while the tree still suspends: React drops the state of a
      // tree that suspended on its first render and mounts it again once the promise settles, so a
      // wrapper reading the attempt at mount would pick a fresh one and ask for the chunk without end.
      const Missing = (props: P) => {
        useEffect(
          () => () => {
            if (current === Loaded) current = attempt();
          },
          [],
        );
        return <Fallback {...props} />;
      };
      return { default: Missing };
    });
    return Loaded;
  };
  let current = attempt();
  return function LazyChunk(props: P) {
    // Read once per mount: a mount after a fallback picks up the fresh attempt
    const [Loaded] = useState(() => current);
    return <Loaded {...props} />;
  };
}
