import { TELEMETRY_LEVELS, type TelemetryLevel, type TelemetryState } from '@claudio/shared';
import { debugsTelemetry, resolveConsent, sendsErrors, type TelemetryEvent } from '@claudio/telemetry';
import { installRoot, loadSentry, MAX_REPORTS_A_MINUTE, Reporter } from '@claudio/telemetry/node';
import { SOURCE_FACTS } from '@claudio/telemetry/source-facts';

/*
 * The MCP server's own reports. It holds no outbox and no egress of its own: each report is read
 * against the consent the API holds at that moment, then posted to the API's tunnel, which rebuilds it
 * again and stamps the installation id. The process is short-lived, so a report that cannot be sent is
 * lost rather than kept (docs/plans/telemetry.md, "Which SDK in each process").
 */

export interface McpTelemetryOptions {
  /** `CLAUDIO_API_URL`, which already ends in `/api` */
  baseUrl: string;
  token?: string | undefined;
  env: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  /** Debug output goes here: stdout is the JSON-RPC channel and must carry nothing else */
  stderr?: (line: string) => void;
  timeoutMs?: number;
}

export interface McpTelemetry {
  /** Never throws, and never waits: the report goes out in the background */
  report(error: unknown): void;
  /** Resolves once the reports under way are sent, or after `timeoutMs` */
  drain(timeoutMs: number): Promise<void>;
}

const MINUTE_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;

/** What the API tells this process about the installation, read for every report */
interface Consent {
  level: TelemetryLevel;
  dsn: string | null;
  release: string;
  environment: string;
}

function consentFrom(body: unknown): Consent | null {
  if (typeof body !== 'object' || body === null) return null;
  const state = body as Partial<TelemetryState>;
  if (!(TELEMETRY_LEVELS as readonly string[]).includes(state.level as string)) return null;
  if (typeof state.release !== 'string' || typeof state.environment !== 'string') return null;
  return { level: state.level as TelemetryLevel, dsn: typeof state.dsn === 'string' ? state.dsn : null, release: state.release, environment: state.environment };
}

/**
 * The DSN a report may be sent to, or null. The API's level is the person's choice; this process's own
 * environment can only refuse more (`DO_NOT_TRACK`, CI, a level set to off), never allow more.
 */
function destinationFor(consent: Consent, env: McpTelemetryOptions['env']): string | null {
  if (consent.level === 'off' || consent.dsn === null) return null;
  const local = resolveConsent({ env, stored: consent.level, dsn: consent.dsn });
  return sendsErrors(local.level) ? consent.dsn : null;
}

export function createMcpTelemetry(options: McpTelemetryOptions): McpTelemetry {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const print = options.stderr ?? (() => undefined);
  const headers: Record<string, string> = options.token ? { authorization: `Bearer ${options.token}` } : {};
  const inFlight = new Set<Promise<void>>();
  // The API's caps count what it receives; this bounds a loop in this process before anything is sent
  let minute = { start: 0, count: 0 };

  async function consent(): Promise<Consent | null> {
    try {
      const answer = await doFetch(`${options.baseUrl}/telemetry`, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) });
      if (!answer.ok) return null;
      return consentFrom(await answer.json());
    } catch {
      return null;
    }
  }

  async function post(event: TelemetryEvent, dsn: string): Promise<void> {
    const sentry = await loadSentry();
    if (debugsTelemetry(options.env)) {
      print(`claudio-mcp: telemetry (debug, not sent): ${JSON.stringify(event)}`);
      return;
    }
    const body = sentry.writeEnvelope('error', event, { dsn });
    const answer = await doFetch(`${options.baseUrl}/telemetry/envelope`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/x-sentry-envelope' },
      body: body as BodyInit,
      // A proxy's sign-in page must not be handed the report
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    await answer.body?.cancel();
  }

  async function send(error: unknown): Promise<void> {
    const found = await consent();
    if (found === null) return;
    const dsn = destinationFor(found, options.env);
    if (dsn === null) return;

    const posts: Promise<void>[] = [];
    const reporter = new Reporter({
      dsn,
      facts: SOURCE_FACTS,
      identity: { release: found.release, environment: found.environment, component: 'mcp' },
      roots: [installRoot(import.meta.url)],
      // Decided above, just now: a "no" that came after this moment is the API's to honour
      enabled: () => true,
      deliver: (event) => {
        posts.push(post(event, dsn).catch(() => undefined));
      },
    });
    reporter.error(error, { area: 'mcp' });
    await reporter.flush(timeoutMs);
    await Promise.all(posts);
  }

  return {
    report(error) {
      const now = Date.now();
      if (now - minute.start >= MINUTE_MS) minute = { start: now, count: 0 };
      minute.count += 1;
      if (minute.count > MAX_REPORTS_A_MINUTE) return;
      const work = send(error).catch(() => undefined);
      inFlight.add(work);
      void work.finally(() => inFlight.delete(work));
    },
    async drain(limitMs) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled([...inFlight]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, limitMs);
        }),
      ]);
      clearTimeout(timer);
    },
  };
}
