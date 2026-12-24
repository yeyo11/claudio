import {
  createStackParser,
  dedupeIntegration,
  disabledUntil,
  dsnToString,
  eventFiltersIntegration,
  getEnvelopeEndpointWithUrlEncodedAuth,
  getSpanStatusFromHttpCode,
  linkedErrorsIntegration,
  makeDsn,
  parseEnvelope,
  Scope,
  serializeEnvelope,
  updateRateLimits,
  type Envelope,
  type ErrorEvent,
  type Event,
  type ExhaustiveDataCollection,
  type RateLimits,
  type TransactionEvent,
} from '@sentry/core';
import { nodeStackLineParser, ServerRuntimeClient, type ServerRuntimeClientOptions } from '@sentry/core/server';
import { rebuildEnvelope, type RawEnvelope } from './envelope.ts';
import type { Rebuild, TelemetryEvent } from './event.ts';

/*
 * Everything of Claudio's that touches the Sentry SDK in a Node process. Only `loadSentry` (node.ts)
 * imports it, with `import()` and with telemetry on, so an installation that turned it off never runs
 * any of it. The names are imported one by one: `import('@sentry/core')` itself would keep the whole
 * SDK in the bundle (docs/plans/telemetry.md, S1).
 */

/** Every category off. `satisfies` makes a category a later SDK adds break the build instead of being collected */
export const NOTHING_COLLECTED = {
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

export interface ClientOptions {
  dsn: string;
  /** Asked for each event: the installation id in it can be renewed while the process runs */
  rebuild: Rebuild;
  deliver: (event: TelemetryEvent) => void;
}

/** The errors an event was made from, the one that was caught and every cause under it */
function chain(error: unknown): Error[] {
  const found: Error[] = [];
  const visit = (value: unknown): void => {
    if (!(value instanceof Error) || found.includes(value) || found.length >= 20) return;
    found.push(value);
    visit(value.cause);
    if (value instanceof AggregateError) for (const one of value.errors as unknown[]) visit(one);
  };
  visit(error);
  return found;
}

/** The SDK has no field for an error's `code`, which says more than its message; the rebuild reads it here */
function withCodes(event: Event, error: unknown): Event {
  const errors = chain(error);
  const values = event.exception?.values?.map((value) => {
    const code = (errors.find((one) => one.message === value.value && 'code' in one) as { code?: unknown } | undefined)?.code;
    return code === undefined ? value : { ...value, code };
  });
  return values ? { ...event, exception: { values } } : event;
}

/** What the client is made with, whole: a test holds it to collecting nothing on its own */
export function clientOptions({ dsn, rebuild, deliver }: ClientOptions): ServerRuntimeClientOptions {
  return {
    dsn,
    platform: 'node',
    dataCollection: NOTHING_COLLECTED,
    // An error is known by its message and its causes; nothing else of the process is asked for
    integrations: [eventFiltersIntegration(), linkedErrorsIntegration(), dedupeIntegration()],
    stackParser: createStackParser(nodeStackLineParser()),
    sendClientReports: false,
    // Else spans leave on their own, past `beforeSendTransaction`
    traceLifecycle: 'static',
    // It writes the host a request went to into the error's message
    enhanceFetchErrorMessages: false,
    beforeBreadcrumb: () => null,
    beforeSendLog: () => null,
    beforeSendMetric: () => null,
    beforeSend: (event, hint) => rebuild(withCodes(event, hint.originalException)) as unknown as ErrorEvent | null,
    beforeSendTransaction: (event) => rebuild(event) as unknown as TransactionEvent | null,
    // The guard that counts: whatever got past the hooks above reaches this, and only one rebuilt event leaves it
    transport: () => ({
      send: (envelope) => {
        const rebuilt = rebuildEnvelope(envelope as unknown as RawEnvelope, rebuild);
        if (rebuilt) deliver(rebuilt[1][0][1]);
        return Promise.resolve({});
      },
      flush: () => Promise.resolve(true),
    }),
  };
}

export interface CaptureInput {
  tags: Record<string, string | number | boolean>;
  contexts: Record<string, Record<string, unknown>>;
  breadcrumbs?: Event['breadcrumbs'];
  level?: 'fatal' | 'error' | 'warning';
}

/** The SDK as Claudio uses it: a client of its own, with no global `init`, no process handler and no listener */
export class SentryClient {
  private readonly client: ServerRuntimeClient;

  constructor(options: ClientOptions) {
    this.client = new ServerRuntimeClient(clientOptions(options));
    this.client.init();
  }

  error(error: Error, input: CaptureInput): void {
    const scope = new Scope();
    scope.setTags(input.tags);
    for (const [name, context] of Object.entries(input.contexts)) scope.setContext(name, context);
    for (const crumb of input.breadcrumbs ?? []) scope.addBreadcrumb(crumb);
    if (input.level) scope.setLevel(input.level);
    this.client.captureException(error, { originalException: error }, scope);
  }

  transaction(event: TransactionEvent): void {
    this.client.captureEvent(event, {}, new Scope());
  }

  /** Resolves once every event handed over was rebuilt and delivered, or after `timeoutMs` */
  async flush(timeoutMs: number): Promise<void> {
    await this.client.flush(timeoutMs);
  }
}

export const spanStatus = (httpStatus: number): string => getSpanStatusFromHttpCode(httpStatus).message ?? 'ok';

/** The DSN as an envelope's header carries it, which is how two of them are compared */
export function dsnText(dsn: string): string | undefined {
  const parts = makeDsn(dsn);
  return parts && dsnToString(parts);
}

/** An envelope as bytes read off the wire. Throws on anything that is not one */
export function readEnvelope(body: string | Uint8Array): RawEnvelope {
  const [header, items] = parseEnvelope(body) as unknown as [unknown, [unknown, unknown][]];
  return [
    header,
    items.map(([itemHeader, payload]) => {
      const type = (itemHeader as { type?: unknown } | null)?.type;
      // With a `length` in its header the payload is bytes, and only these two are ever read
      const json = payload instanceof Uint8Array && (type === 'event' || type === 'transaction');
      return [itemHeader, json ? (JSON.parse(new TextDecoder().decode(payload)) as unknown) : payload];
    }),
  ];
}

export type WireKind = 'error' | 'transaction' | 'usage';

const CATEGORY = { error: 'error', transaction: 'transaction', usage: 'trace_metric' } as const satisfies Record<WireKind, string>;

/** `payload` as the one item of an envelope. `dsn` goes in the header only for a server that forwards it */
export function writeEnvelope(kind: WireKind, payload: object, { now = new Date(), dsn }: { now?: Date; dsn?: string } = {}): string | Uint8Array {
  const count = (payload as { items?: unknown[] }).items?.length ?? 0;
  const item =
    kind === 'usage'
      ? { type: 'trace_metric', item_count: count, content_type: 'application/vnd.sentry.items.trace-metric+json' }
      : { type: kind === 'error' ? 'event' : 'transaction' };
  const id = (payload as { event_id?: string }).event_id;
  const header = { ...(id !== undefined ? { event_id: id } : {}), sent_at: now.toISOString(), ...(dsn !== undefined ? { dsn } : {}) };
  return serializeEnvelope([header, [[item, payload]]] as unknown as Envelope);
}

export function ingestUrl(dsn: string): string | undefined {
  const parts = makeDsn(dsn);
  return parts && getEnvelopeEndpointWithUrlEncodedAuth(parts);
}

/** What Sentry has asked to wait for, by kind; it answers with it on a 200 too */
export class Limits {
  private limits: RateLimits = {};

  read(status: number, headers: Headers, now: number): void {
    this.limits = updateRateLimits(this.limits, { statusCode: status, headers: { 'x-sentry-rate-limits': headers.get('x-sentry-rate-limits'), 'retry-after': headers.get('retry-after') } }, now);
  }

  /** Milliseconds since the epoch, or 0 when nothing holds the kind back */
  until(kind: WireKind): number {
    return disabledUntil(this.limits, CATEGORY[kind]);
  }
}
