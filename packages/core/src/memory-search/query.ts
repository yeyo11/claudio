/** At most this many distinct words of a query reach FTS5: a handoff's query is a whole work item */
export const MAX_QUERY_TERMS = 64;
export const MAX_QUERY_LENGTH = 4_000;

/**
 * A free-text query as an FTS5 expression: each word quoted (so `-`, `:`, `*` or `AND` in what a
 * person or an agent typed is never FTS5 syntax), joined with OR so BM25 ranks the entries that hold
 * more of them, and the rarer ones, first. Null when nothing searchable is left.
 */
export function matchExpression(query: string): string | null {
  const seen = new Set<string>();
  for (const match of query.normalize('NFC').toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    seen.add(match[0]);
    if (seen.size >= MAX_QUERY_TERMS) break;
  }
  if (!seen.size) return null;
  return [...seen].map((term) => `"${term}"`).join(' OR ');
}
