import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debugsTelemetry, resolveConsent, resolveDsn, sendsErrors, type TelemetryEvent, type TelemetryIdentity } from '@claudio/telemetry';
import { ensureInstallIdentity } from '@claudio/telemetry/install-id';
import { installRoot, loadSentry, Reporter } from '@claudio/telemetry/node';
import { SOURCE_FACTS } from '@claudio/telemetry/source-facts';
import { AppSettingsStore } from './app-settings.ts';
import { loadConfig } from './paths.ts';
import { TELEMETRY_BUILD, type TelemetryBuild } from './telemetry-build.ts';
import { storedLevel } from './telemetry-service.ts';

/*
 * A server that could not start has no outbox and may have no database: that may be what failed. Its
 * report goes out from here, once an hour at most whatever keeps restarting it, and a file in the data
 * directory carries it to the ledger of the next server that does start.
 */

export const START_FAILURE_FILE = 'telemetry-start-failure.json';
const EVERY_MS = 3_600_000;

export interface StartFailure {
  at: string;
  sent: boolean;
  event: TelemetryEvent;
}

function readStartFailure(dataDir: string): StartFailure | null {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, START_FAILURE_FILE), 'utf8')) as Partial<StartFailure> | null;
    if (typeof raw?.at !== 'string' || Number.isNaN(Date.parse(raw.at)) || typeof raw.event !== 'object' || raw.event === null) return null;
    return { at: raw.at, sent: raw.sent === true, event: raw.event };
  } catch {
    return null;
  }
}

/** What the last failed start left, once: reading it removes it */
export function takeStartFailure(dataDir: string): StartFailure | null {
  const failure = readStartFailure(dataDir);
  rmSync(join(dataDir, START_FAILURE_FILE), { force: true });
  return failure;
}

export interface StartFailureOptions {
  env?: NodeJS.ProcessEnv;
  build?: TelemetryBuild;
  identity: (config: ReturnType<typeof loadConfig>) => TelemetryIdentity;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Never throws, and holds the exit no longer than `timeoutMs` */
export async function reportStartFailure(error: unknown, options: StartFailureOptions): Promise<void> {
  const { env = process.env, build = TELEMETRY_BUILD, timeoutMs = 3_000 } = options;
  try {
    const dsn = resolveDsn(env, build.dsn);
    if (dsn === undefined) return;
    const config = loadConfig(env);
    if (!sendsErrors(resolveConsent({ env, stored: storedLevel(new AppSettingsStore(config)), dsn }).level)) return;
    const last = readStartFailure(config.dataDir);
    if (last && Date.now() - Date.parse(last.at) < EVERY_MS) return;

    const { installId } = ensureInstallIdentity(config.dataDir);
    let event: TelemetryEvent | undefined;
    const reporter = new Reporter({
      dsn,
      facts: SOURCE_FACTS,
      identity: options.identity(config),
      roots: [installRoot(import.meta.url)],
      enabled: () => true,
      installId: () => installId,
      deliver: (built) => {
        event = built;
      },
    });
    reporter.error(error, { area: 'server', level: 'fatal' });
    await reporter.flush(timeoutMs);
    if (event === undefined) return;

    const failure: StartFailure = { at: new Date().toISOString(), sent: false, event };
    const write = (value: StartFailure): void => writeFileSync(join(config.dataDir, START_FAILURE_FILE), `${JSON.stringify(value)}\n`, { mode: 0o600 });
    // Before it is sent: a directory that cannot remember it was would send it at every restart
    write(failure);
    const sentry = await loadSentry();
    const url = sentry.ingestUrl(dsn);
    if (url === undefined || debugsTelemetry(env)) return;
    const answer = await (options.fetch ?? fetch)(url, {
      method: 'POST',
      body: sentry.writeEnvelope('error', event) as BodyInit,
      headers: { 'content-type': 'application/x-sentry-envelope' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (answer.ok) write({ ...failure, sent: true });
  } catch {
    // The start's own error is the one the person has to see
  }
}
