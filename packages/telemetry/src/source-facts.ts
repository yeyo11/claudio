import { NO_FACTS, type SourceFacts } from './facts.ts';

/**
 * Replaced in every bundle by what `scripts/source-facts.mjs` collects. A run from source keeps this
 * empty one: it has no DSN, so it sends nothing, and if one were given to it every word would be hidden.
 */
export const SOURCE_FACTS: SourceFacts = NO_FACTS;
