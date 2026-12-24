/*
 * What a release build writes into the bundle with esbuild's `define`. A source run has none of
 * them, which leaves it without a DSN and so without telemetry.
 */
declare const __CLAUDIO_TELEMETRY_DSN__: string | undefined;
declare const __CLAUDIO_TELEMETRY_ENVIRONMENT__: string | undefined;
declare const __CLAUDIO_TELEMETRY_SHA__: string | undefined;

export interface TelemetryBuild {
  dsn?: string | undefined;
  /** `production`, `edge` or `development` */
  environment?: string | undefined;
  /** The commit of an `edge` build, which shares its version with the release before it */
  sha?: string | undefined;
}

export const TELEMETRY_BUILD: TelemetryBuild = {
  dsn: typeof __CLAUDIO_TELEMETRY_DSN__ === 'string' ? __CLAUDIO_TELEMETRY_DSN__ : undefined,
  environment: typeof __CLAUDIO_TELEMETRY_ENVIRONMENT__ === 'string' ? __CLAUDIO_TELEMETRY_ENVIRONMENT__ : undefined,
  sha: typeof __CLAUDIO_TELEMETRY_SHA__ === 'string' ? __CLAUDIO_TELEMETRY_SHA__ : undefined,
};
