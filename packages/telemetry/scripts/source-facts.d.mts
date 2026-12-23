import type { Plugin } from 'esbuild';
import type { SourceFacts } from '../src/facts.ts';

export function collectSourceFacts(root?: string): Promise<SourceFacts>;
export function sourceFactsPlugin(): Plugin;
