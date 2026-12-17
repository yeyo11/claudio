/** At most this many distinct words of a query reach FTS5: a handoff's query is a whole work item */
export const MAX_QUERY_TERMS = 64;
export const MAX_QUERY_LENGTH = 4_000;

/**
 * English and Spanish function words, taken out of a query before it is searched (docs/reports/memory-search-s5.md
 * §1.3, where it moved recall by 3 to 5 questions of 30): a wordy question is otherwise carried by the
 * long entries that hold "the" or "de" most. Words that are content here stay in: `no` and `not`
 * (a decision says what is not done), `can` and `will`, and `es` (the language code). Compared as
 * typed, lowercased, before accents are folded.
 */
export const QUERY_STOP_WORDS: ReadonlySet<string> = new Set([
  // English
  ...'a an the and or of to in on at for from with without by is are was were be been it its this that these those why how what when where which who do does did could should would as if than then so we our us you your i my me they their there here has have had'.split(' '),
  // Spanish
  ...'el la los las un una unos unas de del al y o u en con sin por para como cómo qué que cual cuál cuando cuándo donde dónde quien quién son era fue ser se su sus lo le les mi tu pero más mas muy ya sí si este esta estos estas ese esa eso aquí hay ha han'.split(' '),
]);

/**
 * A free-text query as an FTS5 expression: each word quoted (so `-`, `:`, `*` or `AND` in what a
 * person or an agent typed is never FTS5 syntax), joined with OR so BM25 ranks the entries that hold
 * more of them, and the rarer ones, first. Function words are dropped; a query made only of them
 * keeps them, so it never turns empty. Null when nothing searchable is left.
 */
export function matchExpression(query: string): string | null {
  const words = [...query.normalize('NFC').toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].map((match) => match[0]);
  const kept = words.filter((word) => !QUERY_STOP_WORDS.has(word));
  const seen = new Set<string>();
  for (const word of kept.length ? kept : words) {
    seen.add(word);
    if (seen.size >= MAX_QUERY_TERMS) break;
  }
  if (!seen.size) return null;
  return [...seen].map((term) => `"${term}"`).join(' OR ');
}
