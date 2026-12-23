/**
 * `off` sends nothing; `errors` is error and crash reports, the log lines around them and sampled
 * timings; `all` adds usage counts, which a person turns on themselves (docs/plans/telemetry.md, Q1).
 */
export const TELEMETRY_LEVELS = ['off', 'errors', 'all'] as const;
export type TelemetryLevel = (typeof TELEMETRY_LEVELS)[number];

export const DEFAULT_TELEMETRY_LEVEL: TelemetryLevel = 'errors';

/** Why a level cannot be changed from the UI */
export type TelemetryForce = 'do-not-track' | 'ci' | 'env' | 'no-dsn';

export interface TelemetryConsent {
  level: TelemetryLevel;
  source: 'env' | 'file' | 'default';
  /** Absent when the person's own choice, or the default, decided */
  forcedBy?: TelemetryForce;
  /** The variable that decided, for the UI to name */
  variable?: string;
}

type Env = Readonly<Record<string, string | undefined>>;

/** Compose files pass `VAR=${VAR:-}` through: an empty value means nobody set it */
const read = (env: Env, name: string): string => (env[name] ?? '').trim();

const saysNo = (value: string): boolean => ['0', 'false', 'no', 'off'].includes(value.toLowerCase());

/** One variable each CI vendor always sets; `CI` alone covers most of them, but not all set it */
const CI_VARIABLES = [
  'CI',
  'CONTINUOUS_INTEGRATION',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'BUILDKITE',
  'CIRCLECI',
  'TRAVIS',
  'JENKINS_URL',
  'TEAMCITY_VERSION',
  'TF_BUILD',
  'BITBUCKET_BUILD_NUMBER',
  'CODEBUILD_BUILD_ARN',
  'DRONE',
  'APPVEYOR',
  'WOODPECKER',
  'SEMAPHORE',
  'FORGEJO_ACTIONS',
  'GITEA_ACTIONS',
] as const;

/** The CI variable that is set, or undefined outside CI */
export function ciVariable(env: Env): string | undefined {
  return CI_VARIABLES.find((name) => read(env, name) !== '' && !saysNo(read(env, name)));
}

/**
 * The level an operator wrote. A value that is none of the three turns telemetry off: whoever set the
 * variable was deciding about it, and the one mistake that must not happen is sending against a "no"
 * spelled in a way nobody foresaw.
 */
function levelFromEnv(value: string): TelemetryLevel {
  const asked = value.toLowerCase();
  if ((TELEMETRY_LEVELS as readonly string[]).includes(asked)) return asked as TelemetryLevel;
  return ['1', 'true', 'on', 'yes'].includes(asked) ? DEFAULT_TELEMETRY_LEVEL : 'off';
}

export interface ConsentInput {
  env: Env;
  /** The level in `app-settings.json`, or undefined when nobody chose one */
  stored?: TelemetryLevel | undefined;
  /** Where events would go (`resolveDsn`); without one there is nothing to consent to */
  dsn: string | undefined;
}

/**
 * What this installation agreed to send. The two refusals a person or a build system makes for every
 * program (`DO_NOT_TRACK`, CI) win over Claudio's own variable, so neither needs to know its name.
 */
export function resolveConsent({ env, stored, dsn }: ConsentInput): TelemetryConsent {
  // Only `0` and `false` mean "track me"; any other value is somebody asking not to be
  const doNotTrack = read(env, 'DO_NOT_TRACK').toLowerCase();
  if (doNotTrack !== '' && doNotTrack !== '0' && doNotTrack !== 'false') return { level: 'off', source: 'env', forcedBy: 'do-not-track', variable: 'DO_NOT_TRACK' };
  const ci = ciVariable(env);
  if (ci !== undefined) return { level: 'off', source: 'env', forcedBy: 'ci', variable: ci };
  const asked = read(env, 'CLAUDIO_TELEMETRY');
  const fromEnv = asked === '' ? undefined : levelFromEnv(asked);
  if (fromEnv === 'off') return { level: 'off', source: 'env', forcedBy: 'env', variable: 'CLAUDIO_TELEMETRY' };
  if (dsn === undefined) return { level: 'off', source: 'default', forcedBy: 'no-dsn' };
  if (fromEnv !== undefined) return { level: fromEnv, source: 'env', forcedBy: 'env', variable: 'CLAUDIO_TELEMETRY' };
  if (stored !== undefined) return { level: stored, source: 'file' };
  return { level: DEFAULT_TELEMETRY_LEVEL, source: 'default' };
}

export const sendsErrors = (level: TelemetryLevel): boolean => level !== 'off';
export const countsUsage = (level: TelemetryLevel): boolean => level === 'all';

/**
 * Where events go: `CLAUDIO_TELEMETRY_DSN`, for an operator with a Sentry of their own, or the one
 * built in. An operator's DSN that does not parse is no destination at all, rather than a reason to
 * fall back to Claudio's: they had asked for the events to go somewhere else.
 */
export function resolveDsn(env: Env, builtIn: string | undefined): string | undefined {
  const own = read(env, 'CLAUDIO_TELEMETRY_DSN');
  const dsn = own === '' ? (builtIn ?? '').trim() : own;
  return isDsn(dsn) ? dsn : undefined;
}

function isDsn(text: string): boolean {
  try {
    const url = new URL(text);
    return (url.protocol === 'https:' || url.protocol === 'http:') && /^\w+$/.test(url.username) && /\/\d+$/.test(url.pathname);
  } catch {
    return false;
  }
}
