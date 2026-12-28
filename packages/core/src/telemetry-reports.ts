import { errorMessage, TELEMETRY_TRACES_SAMPLE_RATE } from '@claudio/shared';
import { countsUsage, createRebuilder, debugsTelemetry, rebuildEnvelope, sendsErrors, usageReport, type Rebuild, type SourceFacts, type TelemetryEvent, type TelemetryIdentity } from '@claudio/telemetry';
import { ensureInstallIdentity } from '@claudio/telemetry/install-id';
import { installRoot, loadSentry, Reporter, type LogLevel, type ReportContext, type Timing } from '@claudio/telemetry/node';
import { SOURCE_FACTS } from '@claudio/telemetry/source-facts';
import { takeServerExit, type ServerExit } from './launcher/protocol.ts';
import type { MeshDeath } from './mesh/index.ts';
import { TelemetrySender } from './telemetry-sender.ts';
import type { TelemetryService } from './telemetry-service.ts';
import { takeStartFailure } from './telemetry-start.ts';
import { ThrottledLog } from './throttled-log.ts';

/** A child of the server, or a server before this one, that ended when nobody asked it to */
export class ProcessExitError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProcessExitError';
  }
}

/** What a mesh daemon that ended when nobody asked it to is reported as */
export function meshDeathError({ code, signal, unresponsive, panic }: MeshDeath): ProcessExitError {
  if (unresponsive) return new ProcessExitError('mesh.daemon-unresponsive', 'the mesh daemon stopped answering and was killed');
  if (!panic) return new ProcessExitError('mesh.daemon-exit', `the mesh daemon exited (${signal ?? String(code)})`);
  const error = new ProcessExitError('mesh.daemon-panic', `the mesh daemon panicked: ${panic.message}`);
  // The daemon's own place, not this process's: Sentry groups by it, and the allow-list keeps a
  // Rust file only under its crate's name
  error.stack = `${error.name}: ${error.message}\n    at app:///crates/${panic.file}:${String(panic.line)}:1`;
  return error;
}

/**
 * What a server that died under the launcher is reported as, by the next one: with the reason it left,
 * and a stack of its own, since the one this process would give is the stack of the server reporting it.
 */
export function serverExitError({ code, reason }: Pick<ServerExit, 'code' | 'reason'>): ProcessExitError {
  // Each reason a whole sentence in the source, so the scrubber keeps it
  const error = new ProcessExitError(
    'launcher.server-exit',
    `the server exited with code ${String(code)} under the launcher${
      reason === undefined
        ? ''
        : reason === 'port-taken'
          ? ': its port was taken'
          : reason === 'pre-start'
            ? ': it failed before it started'
            : reason === 'start-failed'
              ? ': its start failed'
              : reason === 'refused:deliberate'
                ? ': it refused to start over a setting'
                : `: it refused to start (${reason.slice('refused:'.length)})`
    }`,
  );
  error.stack = `${error.name}: ${error.message}\n    at app:///packages/core/src/launcher/main.ts:1:1`;
  return error;
}

/** A page's envelope that is refused, with the status the route answers */
export class TelemetryEnvelopeError extends Error {
  constructor(
    readonly statusCode: 400 | 403,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TelemetryEnvelopeError';
  }
}

export interface TelemetryReportsDeps {
  telemetry: TelemetryService;
  dataDir: string;
  identity: TelemetryIdentity;
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  /** What the source says; a run from source has none, so a test brings its own */
  facts?: SourceFacts;
  /** The share of requests whose timing is sent; a test sends them all */
  sampleRate?: number;
  /** Where `CLAUDIO_TELEMETRY_DEBUG` writes, and what goes wrong in here */
  log?: (line: string) => void;
}

/** What this process is, for its reports' tags: the desktop's shell names itself, an image says `docker` */
export function telemetryIdentity(config: { distribution?: string | undefined; profile: string }, version: string, env: Readonly<Record<string, string | undefined>> = process.env): Pick<TelemetryIdentity, 'distribution' | 'component' | 'shell' | 'payload'> {
  const component = 'server';
  if (env.CLAUDIO_LAUNCHER === 'desktop') return { component, distribution: 'desktop', shell: env.CLAUDIO_SHELL_VERSION, payload: version };
  if (config.distribution === 'docker') return { component, distribution: config.profile === 'headless' ? 'docker-headless' : 'docker' };
  return { component, distribution: 'source' };
}

/**
 * The server's own reports, and those the page and the other processes post to it. Whatever comes in is
 * rebuilt from the allow-list, held to this installation's caps and queued; `TelemetrySender` is what
 * sends it, and only once the server called `start`.
 */
export class TelemetryReports {
  private readonly roots = [installRoot(import.meta.url)];
  private readonly debug: boolean;
  private readonly print: (line: string) => void;
  private readonly failures: ThrottledLog;
  private readonly sender: TelemetrySender;
  private reporter: Reporter | null = null;
  private readonly reporters = new Set<Reporter>();
  private relayed: { installId: string | undefined; rebuild: Rebuild } | null = null;
  private started = false;
  private stopped = false;

  constructor(private readonly deps: TelemetryReportsDeps) {
    this.debug = debugsTelemetry(deps.env ?? process.env);
    this.print = deps.log ?? ((line) => console.log(line));
    this.failures = new ThrottledLog('telemetry', 3_600_000);
    this.sender = new TelemetrySender({
      store: deps.telemetry.store,
      destination: () => (this.enabled && !this.debug ? deps.telemetry.dsn : undefined),
      collect: () => this.collectUsage(),
      onFailure: (error) => this.failures.failed(error),
      fetch: deps.fetch,
    });
  }

  /** Whether anything may be reported now */
  get enabled(): boolean {
    return !this.stopped && sendsErrors(this.deps.telemetry.consent().level);
  }

  /** Starts sending, first of all what the servers before this one left word of */
  start(): void {
    this.started = true;
    this.consentChanged();
    const { dataDir, telemetry } = this.deps;
    try {
      const failure = takeStartFailure(dataDir);
      // Rebuilt once more: it comes from a file, which anybody with the data directory can write
      const event = failure && this.enabled ? this.relay()(failure.event) : null;
      if (failure && event && failure.sent) telemetry.store.recordSent('error', JSON.stringify(event), new Date(failure.at));
      else if (event) this.accept(event);
      const exit = takeServerExit(dataDir);
      const at = exit ? Date.parse(exit.at) : Number.NaN;
      if (exit) this.about(exit.version).error(serverExitError(exit), { area: 'launcher', level: 'fatal', output: exit.output, ...(Number.isNaN(at) ? {} : { at }) });
    } catch (error) {
      this.failures.failed(error);
    }
    this.sender.start();
  }

  /** What was reported so far is queued before the database closes; the next server sends what is left */
  async stop(timeoutMs = 2_000): Promise<void> {
    await this.settled(timeoutMs);
    this.stopped = true;
    await this.sender.stop();
  }

  /** The person changed the level: a "no" also forgets the log lines kept and ends the request under way */
  consentChanged(): void {
    if (!this.enabled) {
      this.reporter?.forget();
      this.sender.cancel();
      return;
    }
    if (!this.started) return;
    // An installation that never reported has no id until here
    this.installId();
    this.sender.nudge();
  }

  log(level: LogLevel, line: string): void {
    if (this.deps.telemetry.dsn !== undefined) this.own().log(level, line);
  }

  /** Reports a failure of this process. Never throws, and answers before anything is built */
  error(error: unknown, context: ReportContext = {}): void {
    if (this.deps.telemetry.dsn !== undefined) this.own().error(error, context);
  }

  /** A payload that did not start, reported as the version it is by the one that took over */
  rollback(from: string): void {
    if (this.deps.telemetry.dsn !== undefined) this.about(from).error(new ProcessExitError('launcher.rollback', 'Claudio did not start; the launcher went back to the version before'), { area: 'launcher', level: 'fatal' });
  }

  /** Whether this request's timing is one of the few that are sent */
  sampled(): boolean {
    return Math.random() < (this.deps.sampleRate ?? TELEMETRY_TRACES_SAMPLE_RATE) && this.enabled;
  }

  timing(timing: Timing): void {
    if (this.deps.telemetry.dsn !== undefined) this.own().timing(timing);
  }

  /**
   * An envelope a page or another process of this installation posted. It is rebuilt here whatever its
   * sender did to it: an old page's bundle may still be open on a phone.
   */
  async receive(body: string | Uint8Array): Promise<void> {
    const dsn = this.deps.telemetry.dsn;
    // A page from before the person said no: its report is taken and dropped, so it does not try again
    if (!this.enabled || dsn === undefined) return;
    const sentry = await loadSentry();
    let envelope;
    try {
      envelope = sentry.readEnvelope(body);
    } catch {
      throw new TelemetryEnvelopeError(400, 'telemetry.bad-envelope', 'the body is not an envelope');
    }
    if ((envelope[0] as { dsn?: unknown } | null)?.dsn !== sentry.dsnText(dsn)) throw new TelemetryEnvelopeError(403, 'telemetry.wrong-dsn', "the envelope is not for this installation's error tracker");
    const rebuilt = rebuildEnvelope(envelope, this.relay());
    // Asked again: the SDK may have been loading while the person said no
    if (rebuilt && this.enabled) this.accept(rebuilt[1][0][1]);
  }

  /** Resolves once what was reported so far is in the outbox */
  async settled(timeoutMs = 2_000): Promise<void> {
    await Promise.all([...this.reporters].map((reporter) => reporter.flush(timeoutMs)));
  }

  /** Sends what waits now, for the tests and for a server about to exit */
  flush(): Promise<void> {
    return this.sender.flush();
  }

  private accept(event: TelemetryEvent): void {
    if (!this.enabled) return;
    const payload = JSON.stringify(event);
    if (this.debug) {
      this.print(`telemetry (debug, not sent): ${payload}`);
      return;
    }
    const kind = event.type === 'transaction' ? 'transaction' : 'error';
    const { store } = this.deps.telemetry;
    if (!store.admit(kind, event.type === 'transaction' ? '' : JSON.stringify(event.fingerprint))) return;
    store.enqueue(kind, payload);
    this.sender.nudge();
  }

  /** The counts of the days that ended, in UTC, as one report that names no installation */
  private collectUsage(): void {
    const { telemetry, identity } = this.deps;
    if (!countsUsage(telemetry.consent().level)) return;
    const report = usageReport(telemetry.store.takeUsage(new Date().toISOString().slice(0, 10)), identity);
    if (report) telemetry.store.enqueue('usage', JSON.stringify(report));
  }

  private own(): Reporter {
    return (this.reporter ??= this.reporterOf(this.deps.identity));
  }

  /** A reporter for what happened to another version than the one that runs */
  private about(version: string): Reporter {
    const { identity } = this.deps;
    return this.reporterOf({ ...identity, release: `claudio@${version}`, ...(identity.payload ? { payload: version } : {}) });
  }

  private reporterOf(identity: TelemetryIdentity): Reporter {
    const reporter = new Reporter({
      dsn: this.deps.telemetry.dsn ?? '',
      facts: this.deps.facts ?? SOURCE_FACTS,
      identity,
      roots: this.roots,
      enabled: () => this.enabled,
      installId: () => this.installId(),
      deliver: (event) => this.accept(event),
      onFailure: (error) => this.failures.failed(error),
    });
    this.reporters.add(reporter);
    return reporter;
  }

  /**
   * What another process sent keeps its component and its release, since a cached page is of an older
   * one and its source maps too; the rest of the identity is this installation's.
   */
  private relay(): Rebuild {
    const installId = this.installId();
    if (this.relayed === null || this.relayed.installId !== installId) {
      const { release: _release, component: _component, ...identity } = this.deps.identity;
      this.relayed = { installId, rebuild: createRebuilder({ facts: this.deps.facts ?? SOURCE_FACTS, roots: this.roots, identity, installId }) };
    }
    return this.relayed.rebuild;
  }

  private installId(): string | undefined {
    try {
      return ensureInstallIdentity(this.deps.dataDir).installId;
    } catch (error) {
      // A data directory nobody can write: the report goes without an id
      this.failures.failed(new Error(`the installation id could not be written: ${errorMessage(error)}`));
      return undefined;
    }
  }
}
