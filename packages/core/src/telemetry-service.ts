import {
  TELEMETRY_LEVELS,
  TELEMETRY_TRACES_SAMPLE_RATE,
  USAGE_COUNTERS,
  type CountUsageResponse,
  type TelemetryEnvironment,
  type TelemetryLedgerEntry,
  type TelemetryLevel,
  type TelemetryState,
  type UpdateTelemetryRequest,
  type UsageCounter,
} from '@claudio/shared';
import { countsUsage, ENVIRONMENTS, resolveConsent, resolveDsn, sendsErrors, type TelemetryConsent } from '@claudio/telemetry';
import { readInstallIdentity, regenerateInstallIdentity } from '@claudio/telemetry/install-id';
import type { AppSettingsStore } from './app-settings.ts';
import { TELEMETRY_BUILD, type TelemetryBuild } from './telemetry-build.ts';
import type { TelemetryStore } from './telemetry-store.ts';

export interface TelemetryServiceDeps {
  dataDir: string;
  version: string;
  appSettings: AppSettingsStore;
  store: TelemetryStore;
  env?: Readonly<Record<string, string | undefined>>;
  build?: TelemetryBuild;
}

/** The level the person chose, or undefined when nobody has */
export function storedLevel(appSettings: AppSettingsStore): TelemetryLevel | undefined {
  // A settings file that cannot be read may hold a "no": nothing is sent until it can be
  if (appSettings.unreadable) return 'off';
  const settings = appSettings.get();
  return settings.sources.telemetry === 'file' ? settings.telemetry : undefined;
}

/** What a build calls itself in every report */
export function telemetryRelease(version: string, build: TelemetryBuild = TELEMETRY_BUILD): { release: string; environment: TelemetryEnvironment } {
  const environment = ENVIRONMENTS.find((name) => name === build.environment) ?? 'development';
  return { release: `claudio@${version}${environment === 'edge' && build.sha ? `+${build.sha}` : ''}`, environment };
}

const refuse = (message: string, statusCode: number, code: string): Error => Object.assign(new Error(message), { statusCode, code });

/** This installation's consent, its id, the ledger and the usage counts */
export class TelemetryService {
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly build: TelemetryBuild;

  constructor(private readonly deps: TelemetryServiceDeps) {
    this.env = deps.env ?? process.env;
    this.build = deps.build ?? TELEMETRY_BUILD;
  }

  get store(): TelemetryStore {
    return this.deps.store;
  }

  /** Where events would go; undefined in a build without a DSN */
  get dsn(): string | undefined {
    return resolveDsn(this.env, this.build.dsn);
  }

  /** Read on every use: the person can change their mind at any time */
  consent(): TelemetryConsent {
    return resolveConsent({ env: this.env, stored: storedLevel(this.deps.appSettings), dsn: this.dsn });
  }

  get environment(): TelemetryEnvironment {
    return telemetryRelease(this.deps.version, this.build).environment;
  }

  get release(): string {
    return telemetryRelease(this.deps.version, this.build).release;
  }

  state(): TelemetryState {
    const consent = this.consent();
    return {
      level: consent.level,
      source: consent.source,
      ...(consent.forcedBy ? { forcedBy: consent.forcedBy } : {}),
      ...(consent.variable ? { variable: consent.variable } : {}),
      noticeSeen: this.deps.appSettings.get().telemetryNoticeSeen,
      installId: readInstallIdentity(this.deps.dataDir)?.installId ?? null,
      dsn: sendsErrors(consent.level) ? (this.dsn ?? null) : null,
      release: this.release,
      environment: this.environment,
      tracesSampleRate: TELEMETRY_TRACES_SAMPLE_RATE,
    };
  }

  async update(input: unknown): Promise<TelemetryState> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw refuse('expected a JSON object', 400, 'telemetry.invalid');
    const body = input as Record<string, unknown>;
    const unknownKeys = Object.keys(body).filter((key) => key !== 'level' && key !== 'noticeSeen');
    if (unknownKeys.length) throw refuse(`unknown telemetry settings: ${unknownKeys.join(', ')}; known are level, noticeSeen`, 400, 'telemetry.invalid');
    const { level, noticeSeen } = body as UpdateTelemetryRequest;
    if (level !== undefined && !(TELEMETRY_LEVELS as readonly string[]).includes(level)) {
      throw refuse(`level must be one of ${TELEMETRY_LEVELS.join(', ')}`, 400, 'telemetry.invalid');
    }
    if (noticeSeen !== undefined && typeof noticeSeen !== 'boolean') throw refuse('noticeSeen must be true or false', 400, 'telemetry.invalid');

    const { forcedBy, variable } = this.consent();
    // A build without a DSN keeps the choice for one that has it; a forced level would only look changed
    if (level !== undefined && forcedBy !== undefined && forcedBy !== 'no-dsn') {
      throw refuse(`the level is set by the environment (${variable ?? forcedBy}) and cannot be changed here`, 409, 'telemetry.forced');
    }

    const settings = this.deps.appSettings.get();
    const changes = {
      ...(level !== undefined ? { telemetry: level } : {}),
      // A deploy that starts acknowledged stays so: saying it again is not an error
      ...(noticeSeen !== undefined && !(settings.sources.telemetryNoticeSeen === 'env' && noticeSeen === settings.telemetryNoticeSeen) ? { telemetryNoticeSeen: noticeSeen } : {}),
    };
    if (Object.keys(changes).length) await this.deps.appSettings.update(changes);
    this.sync();
    return this.state();
  }

  /** Forgets what a level no longer allows: nothing waiting outlives a "no" */
  sync(): void {
    const { level } = this.consent();
    if (!sendsErrors(level)) this.deps.store.dropPending();
    if (!countsUsage(level)) this.deps.store.clearUsage();
  }

  /**
   * A new id, unlinked from what was sent before, and nothing waiting under the old one is sent. An
   * installation that never had reports on is not given one here.
   */
  regenerateInstallId(): TelemetryState {
    if (readInstallIdentity(this.deps.dataDir) || sendsErrors(this.consent().level)) {
      this.deps.store.dropPending();
      regenerateInstallIdentity(this.deps.dataDir);
    }
    return this.state();
  }

  sent(): TelemetryLedgerEntry[] {
    return this.deps.store.ledger();
  }

  countUsage(name: unknown): CountUsageResponse {
    const known = USAGE_COUNTERS.find((counter): counter is UsageCounter => counter === name);
    if (!known) throw refuse('name must be one of the usage counters', 400, 'telemetry.unknown-counter');
    if (!countsUsage(this.consent().level)) return { counted: false };
    this.deps.store.countUsage(known);
    return { counted: true };
  }
}
