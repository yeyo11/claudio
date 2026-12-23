/*
 * The page's telemetry: whether it may report at all, what screen it is on, and the usage counts.
 * The SDK is a chunk of its own, asked for only once this installation's server says reports are on,
 * so a page with telemetry off never loads it. Everything goes to this installation's `/api`, never
 * through another device's base: another device's consent and way out are its own.
 */
import type { BrowserTelemetry, BrowserTelemetryConfig } from '@claudio/telemetry/browser';
import type { TelemetryState, UsageCounter } from '@claudio/shared';
import { HUB_API, parseScopedPath } from '@claudio/ui/lib/server-scope';
import { authHeaders } from './auth';
import { screenRoute, startedFeature, type ScreenRoute } from './telemetry-routes';

/** Errors kept while nobody knows yet whether they may be sent, such as those of the sign-in screen */
const MAX_HELD = 10;
/** A navigation that took longer than this was a tab left in the background, not a slow screen */
const MAX_TIMING_S = 30;

export interface TelemetryDeps {
  load(): Promise<{ startBrowserTelemetry(config: BrowserTelemetryConfig): BrowserTelemetry }>;
  fetch: typeof fetch;
  /** Seconds since the epoch */
  now(): number;
  /** When the page started loading, in the same seconds */
  pageStart(): number;
  /** Runs `done` once what the last render drew is on screen */
  painted(done: () => void): void;
  random(): number;
  hidden(): boolean;
  origin(): string;
  userAgent(): string;
}

/** The part of the data router that is read here */
export interface RouterLike {
  state: { location: { pathname: string } };
  subscribe(listener: (state: { location: { pathname: string } }) => void): () => void;
}

export function createPageTelemetry(deps: TelemetryDeps) {
  let state: TelemetryState | undefined;
  let sdk: BrowserTelemetry | undefined;
  let loading = false;
  let held: unknown[] = [];
  let route: ScreenRoute | undefined;
  /** Path of the screen on show, so a query or a Settings tab is not a second visit */
  let visit: string | undefined;
  let loaded: number | undefined;
  let loadSent = false;

  const reporting = (): boolean => state !== undefined && state.level !== 'off' && state.dsn !== null;
  const counting = (): boolean => state?.level === 'all';

  const post = (path: string, contentType: string, body: BodyInit): Promise<Response> =>
    deps.fetch(`${HUB_API}${path}`, { method: 'POST', headers: { 'content-type': contentType, ...authHeaders() }, body });

  const count = (name: UsageCounter): void => {
    // A count that does not arrive is a count lost, never an error on somebody's screen
    if (counting()) void post('/telemetry/usage', 'application/json', JSON.stringify({ name })).catch(() => undefined);
  };

  const sampled = (): boolean => deps.random() < (state?.tracesSampleRate ?? 0);

  const sendLoad = (): void => {
    if (loadSent || !sdk || loaded === undefined || !route) return;
    loadSent = true;
    const start = deps.pageStart();
    if (sampled() && loaded - start < MAX_TIMING_S) sdk.timing({ route: route.path, op: 'ui.load', start, end: loaded });
  };

  const start = async (): Promise<void> => {
    if (sdk || loading) return;
    loading = true;
    try {
      const module = await deps.load();
      // Turned off while the chunk was on its way
      if (!reporting() || !state?.dsn) return;
      sdk = module.startBrowserTelemetry({
        dsn: state.dsn,
        release: state.release,
        environment: state.environment,
        origin: deps.origin(),
        userAgent: deps.userAgent(),
        enabled: reporting,
        where: () => (route ? { route: route.path, area: route.area } : {}),
        post: async (body) => {
          const res = await post('/telemetry/envelope', 'application/x-sentry-envelope', body as BodyInit);
          return { status: res.status, rateLimits: res.headers.get('x-sentry-rate-limits'), retryAfter: res.headers.get('retry-after') };
        },
      });
      for (const error of held.splice(0)) sdk.captureException(error);
      sendLoad();
    } catch {
      // The chunk is gone or blocked: the page works without it
    } finally {
      loading = false;
    }
  };

  const enter = (pathname: string): ScreenRoute | undefined => {
    const path = parseScopedPath(pathname)?.path ?? pathname;
    const next = screenRoute(path);
    const key = next?.screen === 'screen.settings' ? next.screen : path;
    if (key === visit) return undefined;
    visit = key;
    route = next;
    return next;
  };

  return {
    /** This installation's consent, as the server has it; asked again whenever it may have changed */
    configure(next: TelemetryState): Promise<void> {
      const first = state === undefined;
      state = next;
      if (first && route) count(route.screen);
      if (!reporting()) {
        held = [];
        return Promise.resolve();
      }
      return start();
    },

    /** An error something on the page caught; an uncaught one reaches the SDK by itself once it runs */
    report(error: unknown): void {
      if (state !== undefined && !reporting()) return;
      if (sdk) sdk.captureException(error);
      else if (held.length < MAX_HELD) held.push(error);
    },

    /** Whether the SDK is listening for uncaught errors itself */
    started: (): boolean => sdk !== undefined,

    watch(router: RouterLike): () => void {
      enter(router.state.location.pathname);
      return router.subscribe(({ location }) => {
        const next = enter(location.pathname);
        if (!next) return;
        count(next.screen);
        if (reporting()) sdk?.navigated(next.path);
        const from = deps.now();
        deps.painted(() => {
          const to = deps.now();
          if (reporting() && !deps.hidden() && to - from < MAX_TIMING_S && sampled()) sdk?.timing({ route: next.path, op: 'ui.navigation', start: from, end: to });
        });
      });
    },

    /** The first screen has painted */
    ready(): void {
      if (loaded !== undefined || deps.hidden()) return;
      loaded = deps.now();
      sendLoad();
    },

    /** Called for every API call that succeeded; most start nothing */
    called(method: string, path: string, body?: unknown): void {
      const feature = startedFeature(method, path, body);
      if (feature) count(feature);
    },

    count,
  };
}

const now = (): number => (performance.timeOrigin + performance.now()) / 1000;

export const telemetry = createPageTelemetry({
  load: () => import('@claudio/telemetry/browser'),
  fetch: (...args) => fetch(...args),
  now,
  pageStart: () => performance.timeOrigin / 1000,
  painted: (done) => requestAnimationFrame(() => requestAnimationFrame(done)),
  random: () => Math.random(),
  hidden: () => document.hidden,
  origin: () => window.location.origin,
  userAgent: () => navigator.userAgent,
});

/** Keeps what goes uncaught before the SDK runs; after that its own handlers take it */
export function watchEarlyErrors(): void {
  const keep = (error: unknown): void => {
    if (!telemetry.started()) telemetry.report(error);
  };
  window.addEventListener('error', (event) => {
    // A resource that failed to load has no error to report
    if (event.error) keep(event.error);
  });
  window.addEventListener('unhandledrejection', (event) => keep(event.reason));
}
