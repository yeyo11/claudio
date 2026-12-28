import { randomBytes } from 'node:crypto';
import { release as osRelease } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRebuilder, MAX_BREADCRUMBS, type LEVELS, type Rebuild, type TelemetryArea, type TelemetryBreadcrumb, type TelemetryEvent, type TelemetryIdentity } from './event.ts';
import type { FactsSource } from './facts.ts';
import { createScrubber, type Scrub } from './scrub.ts';
import type { SentryClient } from './sentry.ts';

/*
 * What a Node process of Claudio's reports with: the server, and through it the desktop shell, its
 * daemon and the MCP server. It never installs a process handler and never throws into its caller.
 */

/** The Sentry SDK, run for the first time here and only by who has something to send */
export const loadSentry = (): Promise<typeof import('./sentry.ts')> => import('./sentry.ts');

/**
 * Where this process's own files are, from the `import.meta.url` of any module in it: the bundle's
 * directory, or the repository when it runs from source.
 */
export function installRoot(moduleUrl: string): string {
  const file = fileURLToPath(moduleUrl);
  const source = /^(.*)[\\/](?:packages|apps)[\\/][\w-]+[\\/]src[\\/]/.exec(file)?.[1];
  return source ?? dirname(file);
}

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' };

/** The rebuild cuts both versions to their major number */
export const machineContexts = (): Record<string, Record<string, unknown>> => ({
  os: { name: OS_NAMES[process.platform], version: osRelease(), arch: process.arch },
  runtime: process.versions.electron ? { name: 'Electron', version: process.versions.electron } : { name: 'node', version: process.versions.node },
});

export type LogLevel = Extract<(typeof LEVELS)[number], 'error' | 'warning'>;

/** How many of the process's last warnings and errors are kept, in memory only */
export const LOG_RING_LINES = 50;

/** The last warnings and errors, scrubbed as they come in: the raw text is never kept */
export class LogRing {
  private lines: TelemetryBreadcrumb[] = [];

  constructor(private readonly scrub: Scrub) {}

  add(level: LogLevel, line: string, at = Date.now()): void {
    const message = this.scrub(line);
    if (message === '') return;
    this.lines.push({ category: 'log', message, level, timestamp: at / 1000 });
    if (this.lines.length > LOG_RING_LINES) this.lines.shift();
  }

  recent(): TelemetryBreadcrumb[] {
    return this.lines.slice(-MAX_BREADCRUMBS);
  }

  clear(): void {
    this.lines = [];
  }
}

export interface ReportContext {
  area?: TelemetryArea;
  /** The route's template, never the URL that was asked for */
  route?: string;
  status?: number;
  /** The request came from another of the person's devices */
  forwarded?: boolean;
  level?: 'fatal' | 'error' | 'warning';
  /** The last lines a child process wrote before it died */
  output?: readonly string[];
  /** When it happened, in milliseconds since the epoch, for a failure reported later than it happened: its lines carry it */
  at?: number;
}

export interface Timing {
  /** The route's template */
  route: string;
  area?: TelemetryArea;
  status: number;
  /** Milliseconds since the epoch */
  startedAt: number;
  durationMs: number;
}

export interface ReporterOptions {
  dsn: string;
  facts: FactsSource;
  identity: TelemetryIdentity;
  roots: readonly string[];
  /** Asked before each report, so a "no" counts from then on */
  enabled: () => boolean;
  /** This installation's id, where the process has it; the server stamps it on what others send */
  installId?: () => string | undefined;
  /** Takes an event that may leave: it was rebuilt from the allow-list */
  deliver: (event: TelemetryEvent) => void;
  /** Told when telemetry itself fails, which must not go unsaid nor reach the caller */
  onFailure?: (error: unknown) => void;
}

/** A loop that throws must not spend the process on reports nobody will send: the caps are far below this */
export const MAX_REPORTS_A_MINUTE = 10;

export class Reporter {
  private ring: LogRing | null = null;
  private client: SentryClient | null = null;
  private rebuilder: { installId: string | undefined; rebuild: Rebuild } | null = null;
  private readonly pending = new Set<Promise<void>>();
  private minute = { start: 0, count: 0 };

  constructor(private readonly options: ReporterOptions) {}

  /** Keeps a warning or an error for the reports to come */
  log(level: LogLevel, line: string): void {
    this.safely(() => {
      if (!this.options.enabled()) return;
      this.ring ??= new LogRing(createScrubber({ facts: this.options.facts, roots: this.options.roots }));
      this.ring.add(level, line);
    });
  }

  /** Forgets the lines kept so far: the person turned reports off */
  forget(): void {
    this.ring?.clear();
  }

  error(thrown: unknown, context: ReportContext = {}): void {
    this.safely(() => {
      if (!this.options.enabled() || !this.admitted()) return;
      const error = thrown instanceof Error ? thrown : new Error(String(thrown));
      const { area, route, status, forwarded, level, output = [], at } = context;
      // Taken now: the SDK may still be loading, and the lines after the failure are not about it
      const now = (at !== undefined && Number.isFinite(at) ? at : Date.now()) / 1000;
      const breadcrumbs = [...(this.ring?.recent() ?? []), ...output.map((message) => ({ category: 'log', message, level: 'error' as const, timestamp: now }))].slice(-MAX_BREADCRUMBS);
      const tags = { ...(area ? { area } : {}), ...(route ? { route } : {}), ...(status !== undefined ? { status } : {}), ...(forwarded ? { forwarded: true } : {}) };
      this.withClient((client) => client.error(error, { tags, contexts: machineContexts(), breadcrumbs, ...(level ? { level } : {}) }));
    });
  }

  /** The timing of one request; whoever calls has already sampled */
  timing({ route, area, status, startedAt, durationMs }: Timing): void {
    this.safely(() => {
      if (!this.options.enabled()) return;
      this.withClient((client, { spanStatus }) =>
        client.transaction({
          type: 'transaction',
          platform: 'node',
          transaction: route,
          start_timestamp: startedAt / 1000,
          timestamp: (startedAt + durationMs) / 1000,
          tags: { route, status, ...(area ? { area } : {}) },
          contexts: { ...machineContexts(), trace: { trace_id: randomBytes(16).toString('hex'), span_id: randomBytes(8).toString('hex'), op: 'http.server', status: spanStatus(status) } },
        }),
      );
    });
  }

  /** Resolves once what was reported so far has been delivered, or after `timeoutMs` */
  async flush(timeoutMs: number): Promise<void> {
    await Promise.all(this.pending);
    await this.client?.flush(timeoutMs);
  }

  private readonly rebuild: Rebuild = (raw) => {
    const installId = this.options.installId?.();
    if (this.rebuilder === null || this.rebuilder.installId !== installId) {
      const { facts, roots, identity } = this.options;
      this.rebuilder = { installId, rebuild: createRebuilder({ facts, roots, identity, installId }) };
    }
    return this.rebuilder.rebuild(raw);
  };

  private withClient(use: (client: SentryClient, sentry: typeof import('./sentry.ts')) => void): void {
    const task = (async () => {
      const sentry = await loadSentry();
      this.client ??= new sentry.SentryClient({ dsn: this.options.dsn, rebuild: this.rebuild, deliver: (event) => this.safely(() => this.options.deliver(event)) });
      use(this.client, sentry);
    })().catch((error: unknown) => this.options.onFailure?.(error));
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task));
  }

  private admitted(): boolean {
    const now = Date.now();
    if (now - this.minute.start >= 60_000) this.minute = { start: now, count: 0 };
    this.minute.count += 1;
    return this.minute.count <= MAX_REPORTS_A_MINUTE;
  }

  private safely(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.options.onFailure?.(error);
    }
  }
}

/**
 * Also hands `console.warn` and `console.error` to `keep`: the core has no logger of its own and writes
 * its warnings there. The lines are still printed. Returns the way back.
 */
export function tapConsole(keep: (level: LogLevel, line: string) => void): () => void {
  const { warn, error } = console;
  const tapped = (level: LogLevel, print: typeof console.warn): typeof console.warn => (...args: unknown[]) => {
    if (typeof args[0] === 'string') keep(level, args[0]);
    print.apply(console, args);
  };
  const [ownWarn, ownError] = [tapped('warning', warn), tapped('error', error)];
  console.warn = ownWarn;
  console.error = ownError;
  return () => {
    // Somebody who replaced them since keeps their own
    if (console.warn === ownWarn) console.warn = warn;
    if (console.error === ownError) console.error = error;
  };
}

