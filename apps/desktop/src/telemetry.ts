// Error reports of the desktop's own processes, the shell and its daemon (docs/plans/telemetry.md).
// Neither sends anything to the error tracker. A report is rebuilt from the allow-list, left in a
// spool in the data directory and handed to the Claudio server once one answers: the server keeps the
// consent, the DSN, the caps and Claudio's message templates, and is the one way out of the machine.
// Free of Electron, so both processes and their tests share it.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHECKED_AT_EGRESS, resolveConsent, sendsErrors, TELEMETRY_LEVELS, type TelemetryArea, type TelemetryEvent, type TelemetryLevel } from '@claudio/telemetry';
import { loadSentry, Reporter } from '@claudio/telemetry/node';

/** In `<dataDir>`: one file per report that waits for a server */
export const SPOOL_DIR = 'telemetry-spool';
/** A desktop whose server never starts must not fill the disk, nor spend the day's cap once it does */
export const SPOOL_MAX = 50;
const SPOOL_AGE_MS = 7 * 24 * 3_600_000;
/** A report claimed by a process that died while sending it is taken up again after this */
const CLAIM_AGE_MS = 5 * 60_000;
/** The end of a server's stderr that travels with the report of its death */
export const OUTPUT_LINES = 20;

/**
 * Stands where the SDK wants a DSN. Nothing is ever sent to it: the transport hands every event back,
 * and the server says which DSN the envelope is for.
 */
const SPOOL_DSN = 'https://spool@spool.invalid/0';

export class DesktopProcessError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DesktopProcessError';
  }
}

export class DesktopServerError extends Error {
  constructor(
    readonly code: string,
    message: string,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'DesktopServerError';
  }
}

// Electron's reasons for a process that went, as codes written out so the server knows them
const GONE_REASONS: Readonly<Record<string, { code: string }>> = {
  'abnormal-exit': { code: 'desktop.abnormal-exit' },
  killed: { code: 'desktop.killed' },
  crashed: { code: 'desktop.crashed' },
  oom: { code: 'desktop.oom' },
  'launch-failed': { code: 'desktop.launch-failed' },
  'integrity-failure': { code: 'desktop.integrity-failure' },
  'memory-eviction': { code: 'desktop.memory-eviction' },
};

/** The report for a renderer or child process that went, or null for one that ended as it should */
export function processGone(kind: string, reason: string, exitCode: number): DesktopProcessError | null {
  const found = GONE_REASONS[reason];
  if (!found) return null;
  // Whole sentences rather than a hole for the kind: what fills a hole does not survive the server's scrubber
  return new DesktopProcessError(
    found.code,
    kind === 'renderer'
      ? `the window renderer of the desktop app went away with exit code ${String(exitCode)}`
      : kind === 'GPU'
        ? `the GPU process of the desktop app went away with exit code ${String(exitCode)}`
        : kind === 'Utility'
          ? `a utility process of the desktop app went away with exit code ${String(exitCode)}`
          : `a child process of the desktop app went away with exit code ${String(exitCode)}`,
  );
}

/** The report for a server the daemon saw end by itself */
export function serverEnded({ code, ready, crashes }: { code: number; ready: boolean; crashes: number }): DesktopServerError {
  return ready
    ? new DesktopServerError('desktop.server-exit', `the server stopped unexpectedly ${String(crashes)} times in ten minutes, last with code ${String(code)}`)
    : new DesktopServerError('desktop.server-start', `the server did not start and ended with code ${String(code)}`);
}

/** `ServerProcess` words an exit as one sentence, a blank line and the end of the server's stderr */
export const stderrOf = (detail: string): string[] => detail.split('\n').slice(1);

export interface DesktopReportContext {
  area?: TelemetryArea;
  level?: 'fatal' | 'error' | 'warning';
  /** The last lines a child process wrote before it died */
  output?: readonly string[];
}

/** The running server, with the desktop's own credential */
export interface SpoolServer {
  origin: string;
  headers: Record<string, string>;
}

export interface DesktopTelemetryOptions {
  dataDir: string;
  version: string;
  component: 'desktop-shell' | 'desktop-daemon';
  /** Where this process's own files are, so its frames are named and everyone else's are not */
  roots: readonly string[];
  /** The environment the server runs with: its switches decide here too */
  env: () => Readonly<Record<string, string | undefined>>;
  log: (line: string) => void;
}

/**
 * The level in `app-settings.json`, read from disk because these processes report exactly when no
 * server can be asked. A file that cannot be read may hold a "no".
 */
export function storedLevel(dataDir: string): TelemetryLevel | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, 'app-settings.json'), 'utf8')) as { telemetry?: unknown } | null;
    return TELEMETRY_LEVELS.find((level) => level === raw?.telemetry);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : 'off';
  }
}

export class DesktopTelemetry {
  private readonly dir: string;
  private readonly reporter: Reporter;
  private flushing: Promise<void> = Promise.resolve();

  constructor(private readonly o: DesktopTelemetryOptions) {
    this.dir = join(o.dataDir, SPOOL_DIR);
    this.reporter = new Reporter({
      dsn: SPOOL_DSN,
      facts: CHECKED_AT_EGRESS,
      identity: { release: `claudio@${o.version}`, component: o.component, distribution: 'desktop', shell: o.version },
      roots: o.roots,
      enabled: () => this.enabled,
      deliver: (event) => this.spool(event),
      onFailure: (error) => o.log(`telemetry: ${error instanceof Error ? error.message : String(error)}`),
    });
  }

  private get enabled(): boolean {
    return sendsErrors(resolveConsent({ env: this.o.env(), stored: storedLevel(this.o.dataDir), dsn: SPOOL_DSN }).level);
  }

  /** Resolves once the report is in the spool; never rejects */
  async report(error: unknown, { output, ...context }: DesktopReportContext = {}): Promise<void> {
    this.reporter.error(error, { ...context, ...(output ? { output: output.filter((line) => line.trim() !== '').slice(-OUTPUT_LINES) } : {}) });
    await this.settled();
  }

  /** Resolves once everything reported so far is in the spool */
  async settled(timeoutMs = 2_000): Promise<void> {
    await this.reporter.flush(timeoutMs).catch(() => undefined);
  }

  /** Hands what waits to the server. Never rejects: what did not go stays for the next time */
  flush(server: SpoolServer): Promise<void> {
    this.flushing = this.flushing.then(() => this.send(server)).catch(() => undefined);
    return this.flushing;
  }

  private spool(event: TelemetryEvent): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    // Named by its time, so the oldest sort first
    writeFileSync(join(this.dir, `${String(Date.now())}-${randomUUID()}.json`), JSON.stringify(event), { mode: 0o600 });
    for (const name of this.waiting().slice(0, -SPOOL_MAX)) rmSync(join(this.dir, name), { force: true });
  }

  /** The reports that wait, oldest first; old ones are dropped and abandoned claims taken back */
  private waiting(): string[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const found: string[] = [];
    for (const name of names) {
      const file = join(this.dir, name);
      try {
        const age = Date.now() - statSync(file).mtimeMs;
        if (age > SPOOL_AGE_MS) rmSync(file, { force: true });
        else if (name.endsWith('.json')) found.push(name);
        else if (name.endsWith('.sending') && age > CLAIM_AGE_MS) {
          renameSync(file, file.slice(0, -'.sending'.length));
          found.push(name.slice(0, -'.sending'.length));
        }
      } catch {
        // The other process of the desktop took it
      }
    }
    return found.sort();
  }

  private drop(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }

  private async send({ origin, headers }: SpoolServer): Promise<void> {
    if (!this.enabled) return this.drop();
    const names = this.waiting();
    if (names.length === 0) return;
    const answer = await fetch(`${origin}/api/telemetry`, { headers, signal: AbortSignal.timeout(10_000) });
    // A server from before telemetry, or one that refuses: the reports wait for another
    if (!answer.ok) return;
    const { level, dsn } = (await answer.json()) as { level?: unknown; dsn?: unknown };
    if (level === 'off' || dsn === null) return this.drop();
    if (typeof dsn !== 'string') return;
    const sentry = await loadSentry();
    for (const name of names) {
      const file = join(this.dir, name);
      const claimed = `${file}.sending`;
      try {
        // The claim: the window and the daemon share the spool, and only one rename wins
        renameSync(file, claimed);
      } catch {
        continue;
      }
      let body: string | Uint8Array;
      try {
        body = sentry.writeEnvelope('error', JSON.parse(readFileSync(claimed, 'utf8')) as object, { dsn });
      } catch {
        rmSync(claimed, { force: true });
        continue;
      }
      let status = 0;
      try {
        status = (
          await fetch(`${origin}/api/telemetry/envelope`, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/x-sentry-envelope' },
            body: body as RequestInit['body'],
            signal: AbortSignal.timeout(10_000),
          })
        ).status;
      } catch {
        // No server after all
      }
      // 400 and 413 say this report will never be taken
      if ((status >= 200 && status < 300) || status === 400 || status === 413) rmSync(claimed, { force: true });
      else {
        renameSync(claimed, file);
        return;
      }
    }
  }
}
