/**
 * Text that is not the person's own typing, framed so the CLI cannot act on it before the model
 * reads it (docs/decisions/escape-at-mentions.md).
 *
 * The CLI reads `@path` in a user message as a file mention and attaches the file to the context
 * with no tool call and no permission check, wherever the mention sits in the message: inside a
 * JSON string, inside a fenced block, outside the working directory. A user message Claudio writes
 * carries text other people and other agents wrote (CI logs, review comments, issues, results of
 * other runs, the Supervisor's hints), so every `@` in such text is written as the JSON escape
 * `@`. JSON readers, models included, read it as `@`; the CLI looks for the character itself
 * and finds none. The person's own messages never pass through here: their mentions are a feature.
 */

/** How an at sign is written in material Claudio hands the CLI */
export const AT_ESCAPE = '\\u0040';

/** The text with every `@` written as `@`. Idempotent: an escaped text holds no `@`. */
export function escapeMentions(text: string): string {
  return text.replaceAll('@', AT_ESCAPE);
}

/** The inverse of {@link escapeMentions}, for a value Claudio reads back out of a prompt it built. */
export function unescapeMentions(text: string): string {
  return text.replaceAll(AT_ESCAPE, '@');
}

/**
 * A value as JSON for a prompt, with every `@` written as `@`. In JSON text an `@` can only
 * sit inside a string, where `@` is the same character, so the result parses to the same value.
 * `undefined` is written as `null`, as a block of data always has a body.
 */
export function jsonForPrompt(value: unknown, space?: number): string {
  return escapeMentions(JSON.stringify(value === undefined ? null : value, null, space) ?? 'null');
}
