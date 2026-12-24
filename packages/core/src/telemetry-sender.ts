import { loadSentry } from '@claudio/telemetry/node';
import type { TelemetryStore } from './telemetry-store.ts';

/*
 * The one way out: it takes what waits in the outbox to Sentry. Nothing else in Claudio calls the
 * ingest, but for a server that could not start (telemetry-start.ts). It never runs in a core on its
 * own; the server starts it, so a test that builds a core sends nothing.
 */

/** Reports of one failure arrive together, and leave together */
const BATCH_MS = 3_000;
/** How often it looks at the outbox with nobody telling it to: another process's rows, a finished day's counts */
const IDLE_MS = 3_600_000;
const FIRST_RETRY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** A claim older than this was left by a process that died: a request never lasts so long */
const CLAIM_LOST_MS = 5 * 60_000;
const BATCH_ROWS = 50;

export interface TelemetrySenderDeps {
  store: TelemetryStore;
  /** Where to, or undefined when nothing may be sent now. Read before every request */
  destination: () => string | undefined;
  /** Called at the start of each round, to queue the counts of the days that ended */
  collect?: (() => void) | undefined;
  onFailure?: ((error: unknown) => void) | undefined;
  fetch?: typeof fetch | undefined;
  now?: (() => number) | undefined;
}

export class TelemetrySender {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private round: Promise<void> | null = null;
  private request: AbortController | null = null;
  private failures = 0;
  /** Nothing is sent before this moment, in milliseconds since the epoch */
  private holdUntil = 0;

  constructor(private readonly deps: TelemetrySenderDeps) {
    this.fetchFn = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.running = true;
    this.schedule(BATCH_MS);
  }

  /** Something was queued */
  nudge(): void {
    if (this.running && this.round === null) this.schedule(Math.max(BATCH_MS, this.holdUntil - this.now()));
  }

  /** Ends the request under way: the person turned reports off */
  cancel(): void {
    this.request?.abort();
  }

  /** Ends for good. What was being sent goes back to the queue, for the next server */
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.cancel();
    await this.round;
  }

  /** When the next round may send, for the tests */
  get heldUntil(): number {
    return this.holdUntil;
  }

  /** Sends what waits, one round at a time */
  flush(): Promise<void> {
    this.round ??= this.send()
      .catch((error: unknown) => this.deps.onFailure?.(error))
      .finally(() => {
        this.round = null;
        if (this.running) this.schedule(Math.min(IDLE_MS, Math.max(BATCH_MS, this.holdUntil > this.now() ? this.holdUntil - this.now() : IDLE_MS)));
      });
    return this.round;
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), ms);
    this.timer.unref();
  }

  private limits: import('@claudio/telemetry/sentry').Limits | null = null;

  private async send(): Promise<void> {
    const { store, destination, collect } = this.deps;
    if (destination() === undefined) return;
    store.releaseClaims(new Date(this.now() - CLAIM_LOST_MS));
    collect?.();
    if (this.holdUntil > this.now()) return;
    // Nothing to send is no reason to run the SDK
    if (store.queued(1).length === 0) return;
    const sentry = await loadSentry();
    this.limits ??= new sentry.Limits();
    for (const row of store.queued(BATCH_ROWS)) {
      const dsn = destination();
      const url = dsn === undefined ? undefined : sentry.ingestUrl(dsn);
      if (url === undefined || this.holdUntil > this.now()) return;
      if (this.limits.until(row.kind) > this.now() || !store.claim(row.id, new Date(this.now()))) continue;
      const outcome = await this.post(url, sentry.writeEnvelope(row.kind, JSON.parse(row.payload) as object, { now: new Date(this.now()) }), this.limits);
      store.settle(row.id, outcome, new Date(this.now()));
      if (outcome === 'queued' && this.limits.until(row.kind) <= this.now()) {
        // The network or Sentry itself is down: everything waits, longer each time, and not in step with the other installations
        this.failures += 1;
        this.holdUntil = this.now() + Math.min(IDLE_MS, FIRST_RETRY_MS * 2 ** (this.failures - 1)) * (0.75 + Math.random() / 2);
        return;
      }
      if (outcome === 'sent') this.failures = 0;
    }
  }

  private async post(url: string, body: string | Uint8Array, limits: import('@claudio/telemetry/sentry').Limits): Promise<'sent' | 'dropped' | 'queued'> {
    this.request = new AbortController();
    try {
      const answer = await this.fetchFn(url, {
        method: 'POST',
        body: body as BodyInit,
        headers: { 'content-type': 'application/x-sentry-envelope' },
        // A network's sign-in page must not be handed the report
        redirect: 'error',
        signal: AbortSignal.any([this.request.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      await answer.body?.cancel();
      limits.read(answer.status, answer.headers, this.now());
      if (answer.ok) return 'sent';
      // Refused for what it is (a revoked key, a shape it does not take): sending it again changes nothing
      return answer.status === 429 || answer.status >= 500 ? 'queued' : 'dropped';
    } catch {
      return 'queued';
    } finally {
      this.request = null;
    }
  }
}

