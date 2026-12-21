/*
 * How text other people or their agents wrote is written in the JSON a model reads. One rule for the
 * messages between agents (packages/core/src/coordination/envelope.ts) and for the answers of
 * Claudio's MCP server (packages/mcp/src/server.ts), so the same words read the same on both ways in.
 */

/** How an at sign is written, so the CLI finds no file mention (docs/decisions/escape-at-mentions.md) */
export const AT_ESCAPE = '\\u0040';

/**
 * What JSON leaves raw but a reader may take for a line break, or that reorders or hides text: line and
 * paragraph separators, controls past U+001F (NEL among them), and format characters (bidi overrides,
 * zero-width and tag characters). Written as JSON escapes, so a sender's name or text cannot start what
 * reads as a new line in Claudio's voice, and still reads back as sent. An emoji stays as it is; the
 * joiner inside a composed one (a family) is a format character and is written as its escape.
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** JSON text with every character {@link UNSEEN} matches written as its `\uXXXX` escape (each half of a pair) */
export function escapeUnseen(json: string): string {
  return json.replace(UNSEEN, (c) => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''));
}

/**
 * Compact JSON of third-party text as a model is given it: no at sign and nothing unseen. Both only sit
 * inside a string there, where the escape is the same character, so it parses to the same value.
 */
export function escapeThirdParty(json: string): string {
  return escapeUnseen(json).replaceAll('@', AT_ESCAPE);
}
