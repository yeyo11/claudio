import type { AuthMode } from './types.ts';

/**
 * Whether `CLAUDIO_CORS_ORIGIN` is the wildcard, and under which mode it is ignored. One definition
 * for the API (who may read) and the core (what the status says), so the two cannot drift.
 */
export function isCorsWildcard(configured: string | undefined): boolean {
  return configured?.trim() === '*';
}

/** The wildcard is honoured only where a foreign page has no way in without a credential it cannot send */
export function corsWildcardIgnored(configured: string | undefined, mode: AuthMode): boolean {
  return mode === 'none' && isCorsWildcard(configured);
}
