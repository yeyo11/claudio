/** What a caught value says: an `Error`'s message, or the value as text. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Something asked for by id or name that does not exist: the API answers 404 with its message. The
 * one way to say "not found"; an error's words never decide its status.
 */
export class NotFoundError extends Error {
  readonly statusCode = 404;
}

/**
 * A refusal over the person's own configuration: a variable of the environment, or a file of theirs in
 * the data directory that does not read. Thrown bare it reads like a mistake of ours; this says it is
 * theirs to fix, which a server's start needs to know before it reports one (CLAUDIO-1).
 */
export class ConfigRefusal extends Error {}
