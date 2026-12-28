import { ConfigRefusal } from '@claudio/shared';

/**
 * A failure the caller cannot act on: its text is for us, not for them.
 *
 * Core refuses on purpose with a hand-thrown `Error` — or with one that declares its status, the
 * way `ChatConflictError` does, or that it is about the person's configuration (`ConfigRefusal`) —
 * and that text is the answer. Everything else (a `TypeError`, a `SyntaxError`, an `ENOENT` carrying
 * the absolute path it tried to open) is a bug in this process, and its message spells out where the
 * host keeps its files and who runs it.
 *
 * At `start` nobody asked anything, so a bare `Error` answers no one and is as likely a mistake of
 * ours (CLAUDIO-1): there only a refusal that declares itself is deliberate, and the rest is reported.
 */
export function deliberate(err: Error & { statusCode?: number; code?: string; validation?: unknown }, at: 'request' | 'start' = 'request'): boolean {
  if (typeof err.statusCode === 'number') return true;
  if (err.validation !== undefined) return true;
  if (err instanceof ConfigRefusal) return true;
  if (at === 'start') return false;
  // Node stamps what it raises itself with `code` / `syscall`; only `new Error(...)` arrives bare
  return Object.getPrototypeOf(err) === Error.prototype && err.code === undefined && !('syscall' in err);
}
