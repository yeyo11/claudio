// The duration table's upkeep, without a network or a browser: `node --test e2e/timings.test.mjs`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSamples, checkTable, findDrift, formatTable, parseRunnerLog, rebuildTable, samplesFromTable } from './timings.mjs';

test('a runner log gives the seconds of every spec that passed, and nothing for the others', () => {
  const log = [
    'e2e / e2e (3/4)\tUNKNOWN STEP\t2026-12-16T17:40:59.3730670Z ✓ built in 2.00s',
    'e2e / e2e (3/4)\tUNKNOWN STEP\t2026-12-16T17:41:28.0197744Z ✓ config.spec.mjs (12.8s)',
    '✓ merge.spec.mjs (166.0s)',
    '- chat.spec.mjs (skipped: set E2E_LIVE=1)',
    '✗ search.spec.mjs',
    '  assertion failed: nope',
    '✓ config.spec.mjs (13s)',
  ].join('\n');
  assert.deepEqual(parseRunnerLog(log), { 'config.spec.mjs': [12.8, 13], 'merge.spec.mjs': [166] });
});

test('samples from several runs add up per spec', () => {
  const samples = addSamples({ 'a.spec.mjs': [1] }, { 'a.spec.mjs': [2], 'b.spec.mjs': [3] });
  assert.deepEqual(samples, { 'a.spec.mjs': [1, 2], 'b.spec.mjs': [3] });
});

test('a shard’s timing file reads as samples, without what is not a positive number', () => {
  assert.deepEqual(samplesFromTable({ 'a.spec.mjs': 4.2, 'b.spec.mjs': 0, 'c.spec.mjs': 'x' }), { 'a.spec.mjs': [4.2] });
  assert.deepEqual(samplesFromTable(['a.spec.mjs']), {});
  assert.deepEqual(samplesFromTable(null), {});
});

test('a refresh takes the median, keeps an unmeasured spec’s old value, drops gone specs and names the ones left without any', () => {
  const current = { 'a.spec.mjs': 10, 'live.spec.mjs': 0.1, 'gone.spec.mjs': 50, 'zero.spec.mjs': 0 };
  const samples = { 'a.spec.mjs': [30, 10, 20], 'new.spec.mjs': [7.04], 'gone.spec.mjs': [40] };
  const specs = ['zero.spec.mjs', 'new.spec.mjs', 'live.spec.mjs', 'a.spec.mjs', 'none.spec.mjs'];
  const { table, missing, kept } = rebuildTable(current, samples, specs);
  assert.deepEqual(table, { 'a.spec.mjs': 20, 'live.spec.mjs': 0.1, 'new.spec.mjs': 7 });
  assert.deepEqual(kept, ['live.spec.mjs']);
  assert.deepEqual(missing, ['none.spec.mjs', 'zero.spec.mjs']);
});

test('a measured spec never rounds down to a zero the split would ignore', () => {
  assert.deepEqual(rebuildTable({}, { 'fast.spec.mjs': [0.01] }, ['fast.spec.mjs']).table, { 'fast.spec.mjs': 0.1 });
});

test('the check names specs with no positive timing and timings of specs that no longer exist', () => {
  const table = { 'a.spec.mjs': 3, 'b.spec.mjs': 0, 'old.spec.mjs': 9 };
  assert.deepEqual(checkTable(table, ['c.spec.mjs', 'a.spec.mjs', 'b.spec.mjs']), { missing: ['b.spec.mjs', 'c.spec.mjs'], stale: ['old.spec.mjs'] });
  assert.deepEqual(checkTable({ 'a.spec.mjs': 3 }, ['a.spec.mjs']), { missing: [], stale: [] });
});

test('drift is a spec over twice its timing and well over it in seconds, slowest first', () => {
  const table = { 'a.spec.mjs': 30, 'b.spec.mjs': 2, 'c.spec.mjs': 100, 'd.spec.mjs': 10 };
  const measured = { 'a.spec.mjs': 145, 'b.spec.mjs': 6, 'c.spec.mjs': 190, 'd.spec.mjs': 40, 'new.spec.mjs': 80 };
  assert.deepEqual(findDrift(table, measured), [
    { file: 'a.spec.mjs', listed: 30, seconds: 145 },
    { file: 'd.spec.mjs', listed: 10, seconds: 40 },
  ]);
});

test('the table is written sorted, one spec per line, ending in a newline', () => {
  assert.equal(formatTable({ 'b.spec.mjs': 2, 'a.spec.mjs': 1.5 }), '{\n  "a.spec.mjs": 1.5,\n  "b.spec.mjs": 2\n}\n');
});
