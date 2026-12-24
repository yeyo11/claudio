import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The document this page is written from: its examples are read out of it, never retyped */
export const OPENAI_DOC = join(process.cwd(), '..', '..', 'docs', 'openai-compatible-api.md');

/**
 * The fenced blocks of the document's "Using it" section, in order: the curl calls, the Python SDK,
 * the Responses API in Python, then with curl, then the Chat Completions round trip with curl.
 * A change to the section that adds or drops a block fails the build here, rather than putting a
 * lead beside the wrong example.
 */
export function usingItBlocks(): { lang: string; code: string }[] {
  const doc = readFileSync(OPENAI_DOC, 'utf8');
  const start = doc.indexOf('\n## Using it\n');
  if (start < 0) throw new Error(`${OPENAI_DOC} has no "Using it" section`);
  const end = doc.indexOf('\n## ', start + 1);
  const section = doc.slice(start, end < 0 ? undefined : end);
  const blocks = [...section.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map((m) => ({ lang: m[1] ?? '', code: m[2] ?? '' }));
  if (blocks.length !== 5) throw new Error(`"Using it" in ${OPENAI_DOC} has ${blocks.length} code blocks; the OpenAI page has a lead for 5`);
  return blocks;
}
