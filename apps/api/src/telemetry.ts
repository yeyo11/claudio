import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { isDeviceActor, type Core, type TelemetryArea } from '@claudio/core';
import { deliberate } from './errors.ts';
import { isStream } from './request-log.ts';

/** The product area a route belongs to, by its first segment; the ones left out are the server's own */
const AREAS: Readonly<Record<string, TelemetryArea>> = {
  accounts: 'accounts',
  assistant: 'assistant',
  chats: 'chats',
  subagents: 'chats',
  uploads: 'chats',
  config: 'config',
  connectors: 'config',
  guards: 'config',
  memory: 'config',
  plugins: 'config',
  decisions: 'decisions',
  documents: 'documents',
  'eval-runs': 'evals',
  'flow-runs': 'flow',
  'for-you': 'flow',
  harnesses: 'harnesses',
  'harness-libraries': 'harnesses',
  hosts: 'hosts',
  'change-requests': 'hosts',
  trackers: 'hosts',
  webhooks: 'hosts',
  me: 'mesh',
  mesh: 'mesh',
  devices: 'mesh',
  'device-copies': 'mesh',
  forward: 'mesh',
  placement: 'mesh',
  presence: 'mesh',
  'shared-projects': 'mesh',
  v1: 'openai',
  openai: 'openai',
  orchestrations: 'orchestrations',
  workflows: 'orchestrations',
  projects: 'projects',
  workspaces: 'projects',
  schedules: 'schedules',
  settings: 'settings',
  setup: 'setup',
  terminal: 'terminal',
  terminals: 'terminal',
  usage: 'usage',
  limits: 'usage',
  spend: 'usage',
  'work-items': 'work-items',
  milestones: 'work-items',
  tasks: 'work-items',
};

export const areaOf = (route: string): TelemetryArea => {
  if (/^\/api\/system\/.*update/.test(route)) return 'updates';
  return AREAS[/^\/api\/([^/]+)/.exec(route)?.[1] ?? ''] ?? 'server';
};

/** A state of something else (a device that is off, a host nobody reaches), unless it says what broke it */
const PASSING = new Set([502, 503, 504]);

/**
 * Whether a 5xx is a fault of ours. A refusal thrown with 503 is an answer; one that wraps an error
 * is not: the harness engine that did not load in 0.24.0 answered a polite 503.
 */
export function isFault(error: Error, status: number): boolean {
  if (status < 500) return false;
  return !PASSING.has(status) || error.cause !== undefined || (status === 502 && !deliberate(error));
}

/** Asked for all day, by a probe or by telemetry itself */
const UNTIMED = /^\/api\/(?:health|ready|telemetry)(?:\/|$)/;

/**
 * Reports what fails and samples how long the rest takes, for every route. The error is taken where it
 * is thrown and reported once the status is known, because each plugin's error handler decides its own.
 * Only the route's template is read, never the URL.
 */
export function registerTelemetry(app: FastifyInstance, core: Core): void {
  const thrown = new WeakMap<FastifyRequest, Error>();
  app.addHook('onError', async (req, _reply, error) => {
    thrown.set(req, error);
  });
  app.addHook('onResponse', async (req, reply) => {
    const url = req.routeOptions.url;
    const status = reply.statusCode;
    const route = url === undefined ? undefined : `${req.method} ${url}`;
    const area = url === undefined ? 'server' : areaOf(url);
    const error = thrown.get(req);
    if (error && isFault(error, status)) core.telemetryReports.error(error, { ...(route ? { route } : {}), area, status, forwarded: req.actor !== null && isDeviceActor(req.actor) });
    // A stream lasts as long as somebody watches it
    if (route === undefined || UNTIMED.test(url ?? '') || isStream(reply) || !core.telemetryReports.sampled()) return;
    core.telemetryReports.timing({ route, area, status, startedAt: Date.now() - reply.elapsedTime, durationMs: reply.elapsedTime });
  });
}

const [WARN, ERROR] = [40, 50];

/** Pino's hook: a copy of each warning's and error's message, never of the object logged beside it */
export function keepLogLines(core: Core): { logMethod: (this: FastifyBaseLogger, args: unknown[], method: (...args: unknown[]) => void, level: number) => void } {
  return {
    logMethod(args, method, level) {
      if (level >= WARN) {
        const line = args.slice(0, 2).find((arg) => typeof arg === 'string') ?? (args[0] instanceof Error ? args[0].message : undefined);
        if (line !== undefined) core.telemetryReports.log(level >= ERROR ? 'error' : 'warning', line);
      }
      method.apply(this, args);
    },
  };
}

/** What a page may post to the tunnel */
export const ENVELOPES_A_MINUTE = 30;
/** Clients remembered at once; past it the oldest starts afresh */
const MAX_CLIENTS = 1_000;

/** At most so many envelopes a minute from each client, whatever this installation's caps let through later */
export class EnvelopeLimit {
  private readonly clients = new Map<string, { since: number; count: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Seconds to wait, or 0 when this one is taken */
  take(client: string): number {
    const now = this.now();
    const seen = this.clients.get(client);
    if (seen && now - seen.since < 60_000) {
      seen.count += 1;
      return seen.count > ENVELOPES_A_MINUTE ? Math.ceil((seen.since + 60_000 - now) / 1000) : 0;
    }
    this.clients.delete(client);
    this.clients.set(client, { since: now, count: 1 });
    const oldest = this.clients.size > MAX_CLIENTS ? this.clients.keys().next().value : undefined;
    if (oldest !== undefined) this.clients.delete(oldest);
    return 0;
  }
}
