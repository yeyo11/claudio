/**
 * What Claudio's own public source says: the wording of its messages, its error codes, its error
 * classes and its route templates. Collected from the source when a bundle is built
 * (`scripts/source-facts.mjs`), it is what a text is checked against: a word that is printed comes
 * from here, never from the text itself.
 */
export interface SourceFacts {
  /** One line of literal text each, with `HOLE` where the source interpolates a value */
  readonly templates: readonly string[];
  readonly codes: readonly string[];
  /** The part before the dot of codes built at run time, such as `terminal` in `terminal.<reason>` */
  readonly codePrefixes: readonly string[];
  readonly errorTypes: readonly string[];
  /** `GET /chats/:id` for the API, `/chats/:id` for the web */
  readonly routes: readonly string[];
}

export const HOLE = '\u0000';

/** Knows nothing, so nothing is recognised: every word is hidden, and every code and route is dropped */
export const NO_FACTS: SourceFacts = { templates: [], codes: [], codePrefixes: [], errorTypes: [], routes: [] };

/**
 * For a process whose events go through this installation's own server, which holds the facts and
 * rebuilds each event again before it is stored or sent (the web, the MCP server). Texts lose their
 * structure (paths, ids, tokens…) but keep their words, and codes and routes are held to their shape.
 * Never for a process that sends to Sentry itself.
 */
export const CHECKED_AT_EGRESS = 'checked-at-egress';

export type FactsSource = SourceFacts | typeof CHECKED_AT_EGRESS;
