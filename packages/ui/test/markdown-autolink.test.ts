import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import type { InlineNode } from '@tanstack/markdown';
import { autolinkExtension } from '../src/lib/markdown-autolink.ts';

const transform = autolinkExtension().transformInline as unknown as (nodes: InlineNode[]) => InlineNode[];
const links = (value: string): string[] => transform([{ type: 'text', value }]).flatMap((n) => (n.type === 'link' ? [n.href] : []));

test('a link drops the punctuation after it and the parens it did not open, and keeps its own', () => {
  assert.deepEqual(links('(see http://a.com/x).'), ['http://a.com/x']);
  assert.deepEqual(links('http://a.com/Foo_(bar)'), ['http://a.com/Foo_(bar)']);
  assert.deepEqual(links('(http://a.com/Foo_(bar)).'), ['http://a.com/Foo_(bar)']);
  assert.deepEqual(links('http://a.com/x).)!)'), ['http://a.com/x']);
  assert.deepEqual(links('http://a.com/)('), ['http://a.com/)(']);
});

test('a text of 64,000 characters is linked in a time that follows its length, whatever it repeats', () => {
  for (const unit of [')', '.)', '(', '()', '.', 'a@', 'a.', 'a@a.', '<http://a', 'www.', 'http://a) ']) {
    const value = `http://a${unit.repeat(Math.floor(64_000 / unit.length))}`;
    const start = performance.now();
    links(value);
    const took = performance.now() - start;
    // Counting the parens again at every step took a minute here; the bound leaves room for a busy machine
    assert.ok(took < 1000, `${JSON.stringify(unit)}: ${took.toFixed(0)} ms`);
  }
});
