import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { collectSourceFacts } from '../scripts/source-facts.mjs';
import { createRebuilder } from '../src/event.ts';
import { usageReport, type UsageReport } from '../src/usage.ts';

// The privacy notice shows people what leaves their machine, so an example that the code would not
// produce is a false promise: each one has to come out of the rebuild exactly as it is printed.
const notice = readFileSync(new URL('../../../docs/telemetry.md', import.meta.url), 'utf8');
const examples = [...notice.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map(([, json]) => JSON.parse(json ?? '') as Record<string, unknown>);

test('the notice has one example of each kind of report', () => {
  assert.deepEqual(
    examples.map((example) => ('items' in example ? 'usage' : example.type === 'transaction' ? 'transaction' : 'error')),
    ['error', 'transaction', 'usage'],
  );
});

test('the error and timing examples are what the rebuild sends', async () => {
  const facts = await collectSourceFacts();
  for (const example of examples.filter((one) => !('items' in one))) {
    const rebuild = createRebuilder({ facts, installId: (example.user as { id: string } | undefined)?.id });
    assert.deepEqual(rebuild(example), example);
  }
});

test('the usage example is what a day of counts sends', () => {
  const example = examples.find((one) => 'items' in one) as unknown as UsageReport;
  const sent = usageReport([{ day: '2026-12-23', name: 'screen.chats', count: 12 }], { release: 'claudio@0.25.0', distribution: 'desktop' });
  assert.ok(sent);
  // The trace id is random for every count
  const printed = example.items[0]?.trace_id ?? '';
  assert.deepEqual({ ...sent, items: sent.items.map((item) => ({ ...item, trace_id: printed })) }, example);
});
