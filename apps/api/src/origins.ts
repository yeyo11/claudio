import { corsWildcardIgnored, isCorsWildcard, type AuthMode } from '@claudio/shared';

/**
 * Who, on another origin, may read what this API answers.
 *
 * The wildcard `*` echoes the caller, but only in `token` and `oidc` mode (docs/security-model.md).
 *
 * The CORS plugin cannot decide this alone: an event stream hijacks its reply and writes its own
 * headers, so it never reaches the plugin and would otherwise keep a second, laxer copy of the
 * rule. Both ask here instead, and the answer is read from the environment on every call so a
 * test — or a restart-free change — never talks to a stale copy.
 *
 * `CLAUDIO_CORS_ORIGIN` is unset by default: the UI is served from this same origin and in dev it
 * goes through the Vite proxy, so nobody is invited until somebody says so.
 */
export function allowedOrigin(origin: string | undefined, mode: AuthMode): string | null {
  const configured = process.env.CLAUDIO_CORS_ORIGIN?.trim();
  if (!configured || !origin) return null;
  // Under `none` nothing authenticates a caller, so a wildcard would let every page the owner visits
  // read and write this API: it is ignored there (explicit origins still work). The mode is a
  // required argument, read per request by each caller, because it can change while running.
  if (isCorsWildcard(configured)) return corsWildcardIgnored(configured, mode) ? null : origin;
  const allowed = configured.split(',').map((entry) => entry.trim());
  return allowed.includes(origin) ? origin : null;
}

/**
 * Says in the server log that the wildcard is being ignored. Called when the server starts and when
 * the mode is switched to `none`, never per request: the answer to a page is a refusal, and a line
 * for each would be noise the owner stops reading.
 */
export function warnWildcardIgnored(log: { warn: (line: string) => void }, mode: AuthMode): void {
  if (!corsWildcardIgnored(process.env.CLAUDIO_CORS_ORIGIN, mode)) return;
  log.warn(
    "CLAUDIO_CORS_ORIGIN='*' is ignored while authentication is off (mode none): external browser pages are refused. Turn on token or OIDC authentication, or list their origins instead of '*'.",
  );
}
