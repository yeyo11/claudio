/*
 * The page's end of telemetry. Loaded lazily by `apps/web`, and only when this installation sends
 * reports. It never talks to Sentry: what it builds is posted to the person's own server, which
 * holds the templates, checks the consent again and rebuilds each event before it leaves. Texts
 * therefore keep their words here and lose only their structure (`CHECKED_AT_EGRESS`).
 */
import {
  addBreadcrumb,
  captureEvent,
  captureException,
  createTransport,
  dedupeIntegration,
  eventFiltersIntegration,
  globalHandlersIntegration,
  init,
  linkedErrorsIntegration,
  type BrowserOptions,
  type ErrorEvent,
  type Event,
  type ExhaustiveDataCollection,
} from '@sentry/react';
import { rebuildEnvelope } from './envelope.ts';
import { createRebuilder, MAX_BREADCRUMBS, type Rebuild, type TelemetryArea, type TelemetryContexts, type TelemetryEvent } from './event.ts';
import { CHECKED_AT_EGRESS } from './facts.ts';

/** The SDK does not export the type, only the transport that takes it */
type Envelope = Parameters<ReturnType<NonNullable<BrowserOptions['transport']>>['send']>[0];

export interface EnvelopeAnswer {
  status: number;
  rateLimits?: string | null;
  retryAfter?: string | null;
}

export interface BrowserTelemetryConfig {
  dsn: string;
  release: string;
  environment: string;
  /** The page's origin: the scripts under it are Claudio's own */
  origin: string;
  userAgent: string;
  /** Sends a serialised envelope to this installation's own server */
  post(body: string | Uint8Array): Promise<EnvelopeAnswer>;
  /** Consulted for every envelope, so turning reports off stops them without a reload */
  enabled(): boolean;
  /** The screen on show, as its route pattern: never the address */
  where(): { route?: string; area?: TelemetryArea };
  /** Whether a translator has rewritten the page; `pageTranslated` when not given */
  translated?(): boolean;
}

export interface PageTiming {
  route: string;
  op: 'ui.load' | 'ui.navigation';
  /** Seconds since the epoch */
  start: number;
  end: number;
}

export interface BrowserTelemetry {
  captureException(error: unknown): void;
  navigated(route: string): void;
  timing(timing: PageTiming): void;
}

/** From SDK v11 an unset category is collected, so every one is named; a new one breaks the build */
export const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies ExhaustiveDataCollection;

/** Names and major versions, from the allow-list's closed lists. Order matters: Edge says Chrome too, Chrome says Safari */
const BROWSERS: readonly [name: string, version: RegExp][] = [
  ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+)/],
  ['Electron', /\bElectron\/(\d+)/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /\b(?:Chrome|CriOS)\/(\d+)/],
  ['Safari', /\bVersion\/(\d+).*\bSafari\//],
];
const SYSTEMS: readonly [name: string, shape: RegExp][] = [
  ['Android', /Android/],
  ['iOS', /iPhone|iPad|iPod/],
  ['ChromeOS', /CrOS/],
  ['Windows', /Windows/],
  ['macOS', /Mac OS X/],
  ['Linux', /Linux/],
];

export function browserContexts(userAgent: string): TelemetryContexts {
  const os = SYSTEMS.find(([, shape]) => shape.test(userAgent))?.[0];
  const runtime = BROWSERS.map(([name, shape]) => ({ name, version: shape.exec(userAgent)?.[1] })).find((found) => found.version !== undefined);
  return { ...(os ? { os: { name: os } } : {}), ...(runtime?.version ? { runtime: { name: runtime.name, version: runtime.version } } : {}) };
}

function hex(bytes: number): string {
  // Not randomUUID: a phone reaches the server over the LAN on http, where a browser has none
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A Claudio or system code on the thrown value, which the SDK drops and the allow-list keeps */
function withCode(event: ErrorEvent, thrown: unknown): ErrorEvent {
  const code = (thrown as { code?: unknown } | null | undefined)?.code;
  const values = event.exception?.values;
  const caught = values?.at(-1);
  if (typeof code !== 'string' || !values || !caught) return event;
  return { ...event, exception: { ...event.exception, values: [...values.slice(0, -1), { ...caught, code } as typeof caught] } };
}

/** What react-dom calls on a node it owns at commit, and the browser names in the error it throws */
const COMMIT_DOM_CALL = /\b(?:removeChild|insertBefore)\b/;

/** Chrome's translator marks the page it rewrote, and wraps the words it put in in `<font>` */
function pageTranslated(): boolean {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc) return false;
  return /\btranslated-(?:ltr|rtl)\b/.test(doc.documentElement.className) || doc.querySelector('font') !== null;
}

/**
 * A translator or an extension that replaces nodes React owns makes React's next commit throw
 * `NotFoundError` from react-dom alone (CLAUDIO-2). In the page every frame is the one bundle, so
 * the shape of the error and what the translator left on the page are what tell it from a bug of
 * Claudio's. A tag, not a drop: a bug of ours can take the same shape, and it must still arrive.
 */
function withDomConflict(event: ErrorEvent, thrown: unknown, translated: () => boolean): ErrorEvent {
  const own = (thrown ?? {}) as { name?: unknown; message?: unknown };
  const caught = event.exception?.values?.at(-1);
  const name = typeof own.name === 'string' ? own.name : caught?.type;
  const message = typeof own.message === 'string' ? own.message : caught?.value;
  if (name !== 'NotFoundError' || typeof message !== 'string' || !COMMIT_DOM_CALL.test(message)) return event;
  return { ...event, tags: { ...event.tags, dom_conflict: translated() ? 'translator' : 'unknown' } };
}

export function browserOptions(config: BrowserTelemetryConfig): BrowserOptions {
  const translated = config.translated ?? pageTranslated;
  const rebuild: Rebuild = createRebuilder({
    facts: CHECKED_AT_EGRESS,
    roots: [config.origin],
    identity: { release: config.release, environment: config.environment, component: 'web' },
  });
  const prepared = <T extends Event>(event: T): T | null => {
    const here = config.where();
    const rebuilt: TelemetryEvent | null = rebuild({
      ...event,
      platform: 'javascript',
      contexts: { ...event.contexts, ...browserContexts(config.userAgent) },
      tags: { ...event.tags, ...here },
    });
    return rebuilt as unknown as T | null;
  };
  return {
    dsn: config.dsn,
    release: config.release,
    environment: config.environment,
    defaultIntegrations: false,
    // No breadcrumbs, fetch, console or DOM integration: what was clicked and fetched is content
    integrations: [eventFiltersIntegration(), linkedErrorsIntegration(), dedupeIntegration(), globalHandlersIntegration()],
    dataCollection: DATA_COLLECTION,
    sendClientReports: false,
    traceLifecycle: 'static',
    maxBreadcrumbs: MAX_BREADCRUMBS,
    beforeBreadcrumb: (breadcrumb) => (breadcrumb.category === 'navigation' ? breadcrumb : null),
    beforeSend: (event, hint) => prepared(withDomConflict(withCode(event, hint.originalException), hint.originalException, translated)),
    beforeSendTransaction: (event) => prepared(event),
    transport: (options) => {
      const inner = createTransport(options, async ({ body }) => {
        const answer = await config.post(body);
        return { statusCode: answer.status, headers: { 'x-sentry-rate-limits': answer.rateLimits ?? null, 'retry-after': answer.retryAfter ?? null } };
      });
      return {
        // The guard that counts: an attachment on a scope gets past `beforeSend`
        send: (envelope: Envelope) => {
          const rebuilt = config.enabled() ? rebuildEnvelope(envelope, rebuild) : null;
          if (!rebuilt) return Promise.resolve({});
          // The server checks the destination named here before it forwards
          const [header, items] = rebuilt;
          return inner.send([{ ...header, dsn: config.dsn }, items] as unknown as Envelope);
        },
        flush: (timeout) => inner.flush(timeout),
      };
    },
  };
}

export function startBrowserTelemetry(config: BrowserTelemetryConfig): BrowserTelemetry {
  init(browserOptions(config));
  return {
    captureException: (error) => {
      captureException(error);
    },
    navigated: (route) => {
      addBreadcrumb({ category: 'navigation', message: route });
    },
    // Built by hand: the SDK's browser tracing names a page load after its address, which holds ids
    timing: ({ route, op, start, end }) => {
      captureEvent({
        type: 'transaction',
        transaction: route,
        start_timestamp: start,
        timestamp: end,
        contexts: { trace: { trace_id: hex(16), span_id: hex(8), op } },
      });
    },
  };
}
