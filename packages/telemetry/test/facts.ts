import { collectSourceFacts } from '../scripts/source-facts.mjs';
import type { SourceFacts } from '../src/index.ts';

let collected: Promise<SourceFacts> | undefined;

/** The facts a bundle of this very tree would carry: what the tests promise is what ships */
export const sourceFacts = (): Promise<SourceFacts> => (collected ??= collectSourceFacts());
