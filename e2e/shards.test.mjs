// The split and the merged report, without a browser: `node --test e2e/shards.test.mjs`.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { GRACE_MS } from './watchdog.mjs';
import { childTimingsPath, createBlockReader, createMerger, mergeTimings } from './parallel.mjs';
import { defaultShardCount, groupSpecs, loadTimings, median, parseCount, parseShard, predictSeconds, runLimit, specLimit, splitSpecs } from './shards.mjs';

const spec = (file, fake = false) => ({ file, fake });

test('parseShard takes k/N with 1 ≤ k ≤ N and nothing else', () => {
  assert.deepEqual(parseShard('2/4'), { index: 2, count: 4 });
  assert.deepEqual(parseShard(' 1 / 1 '), { index: 1, count: 1 });
  for (const bad of ['0/4', '5/4', '1/0', '2', '', 'a/b', '1.5/4', '-1/4', undefined]) assert.equal(parseShard(bad), null, String(bad));
});

test('parseCount takes a whole number of 1 or more', () => {
  assert.equal(parseCount('3'), 3);
  for (const bad of ['0', '-1', '1.5', 'x', '']) assert.equal(parseCount(bad), null, bad);
});

test('loadTimings treats a missing or broken table as empty and drops bad entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-shards-test-'));
  try {
    assert.deepEqual(loadTimings(join(dir, 'missing.json')), {});
    writeFileSync(join(dir, 'broken.json'), '{');
    assert.deepEqual(loadTimings(join(dir, 'broken.json')), {});
    writeFileSync(join(dir, 'ok.json'), JSON.stringify({ 'a.spec.mjs': 12.5, 'b.spec.mjs': 'x', 'c.spec.mjs': 0, 'd.spec.mjs': -3 }));
    assert.deepEqual(loadTimings(join(dir, 'ok.json')), { 'a.spec.mjs': 12.5 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('median of the known durations, or 1 when none is known', () => {
  assert.equal(median([]), 1);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('every spec is a group of its own, the fakeCli ones included', () => {
  const groups = groupSpecs([spec('b'), spec('z', true), spec('a'), spec('y', true)], { a: 2, b: 3, y: 10, z: 20 });
  assert.deepEqual(groups, [
    { files: ['a'], weight: 2 },
    { files: ['b'], weight: 3 },
    { files: ['y'], weight: 10 },
    { files: ['z'], weight: 20 },
  ]);
});

test('a spec missing from the table weighs the median of the known ones', () => {
  const groups = groupSpecs([spec('a'), spec('b'), spec('c'), spec('new')], { a: 1, b: 5, c: 9 });
  assert.equal(groups.find((g) => g.files[0] === 'new')?.weight, 5);
});

test('the split is longest first into the lightest shard, and covers every spec once', () => {
  const entries = [spec('a'), spec('b'), spec('c'), spec('d'), spec('e'), spec('f1', true), spec('f2', true)];
  const timings = { a: 50, b: 40, c: 30, d: 20, e: 10, f1: 25, f2: 20 };
  const shards = splitSpecs(entries, timings, 3);
  // a (50) → 1, b (40) → 2, c (30) → 3, f1 (25) → 3, then each to the lightest: d → 2, f2 → 1, e → 3
  assert.deepEqual(
    shards.map((s) => s.files),
    [['a', 'f2'], ['b', 'd'], ['c', 'e', 'f1']],
  );
  assert.deepEqual(shards.map((s) => s.seconds), [70, 60, 65]);
  assert.deepEqual(shards.flatMap((s) => s.files).sort(), entries.map((e) => e.file).sort());
});

test('the same inputs give the same split, whatever order the specs came in', () => {
  const entries = Array.from({ length: 30 }, (_, i) => spec(`s${String(i).padStart(2, '0')}.spec.mjs`, i % 7 === 0));
  const timings = Object.fromEntries(entries.filter((_, i) => i % 3).map((e, i) => [e.file, (i * 37) % 23 + 1]));
  const once = splitSpecs(entries, timings, 4);
  const again = splitSpecs([...entries].reverse(), { ...timings }, 4);
  assert.deepEqual(again, once);
});

test('many fakeCli specs spread over the shards instead of piling into one', () => {
  // The shape of 2026-10-17: a third of the specs on the fake CLI, together near half of the time
  const entries = Array.from({ length: 90 }, (_, i) => spec(`s${String(i).padStart(2, '0')}.spec.mjs`, i % 3 === 0));
  const timings = Object.fromEntries(entries.map((e, i) => [e.file, e.fake ? 30 : 15 + (i % 5)]));
  const shards = splitSpecs(entries, timings, 4);
  const seconds = shards.map((s) => s.seconds);
  assert.ok(Math.max(...seconds) - Math.min(...seconds) <= 30, `balanced: ${seconds}`);
  for (const s of shards) assert.ok(s.files.some((f) => entries.find((e) => e.file === f)?.fake), 'each shard runs some fakeCli specs');
});

test('ties go to the lower shard and by file name, and no timings means equal weights', () => {
  const shards = splitSpecs([spec('c'), spec('a'), spec('b'), spec('d')], {}, 2);
  assert.deepEqual(shards.map((s) => s.files), [['a', 'c'], ['b', 'd']]);
});

test('more shards than groups leaves the extra shards empty', () => {
  const shards = splitSpecs([spec('a'), spec('b', true), spec('c', true)], {}, 4);
  assert.deepEqual(shards.map((s) => s.files), [['a'], ['b'], ['c'], []]);
});

test('the default count is one shard per two cores, at most 4 and at most one per group', () => {
  assert.equal(defaultShardCount(1, 50), 1);
  assert.equal(defaultShardCount(2, 50), 1);
  assert.equal(defaultShardCount(6, 50), 3);
  assert.equal(defaultShardCount(12, 50), 4);
  assert.equal(defaultShardCount(64, 50), 4);
  assert.equal(defaultShardCount(12, 1), 1);
  assert.equal(defaultShardCount(12, 0), 1);
});

test('a shard’s output is cut into spec blocks, its own lines, and a summary that is dropped', () => {
  const blocks = [];
  const other = [];
  const reader = createBlockReader({ block: (file, text, ok) => blocks.push({ file, text, ok }), other: (text) => other.push(text) });
  for (const line of [
    'said by a.spec while it ran',
    '✓ a.spec.mjs (1.0s)',
    '- b.spec.mjs (skipped: set E2E_LIVE=1)',
    '- restarting the server with the fake CLI (e2e/fake-cli)',
    '✗ c.spec.mjs',
    '  assertion failed: nope',
    '  second line',
    '- stopping: the timed-out spec may still be driving the browser',
    '',
    'failed:',
    '✗ c.spec.mjs',
    '1 spec(s) failed',
  ]) reader.line(line);
  reader.end();
  assert.deepEqual(blocks, [
    { file: 'a.spec.mjs', text: 'said by a.spec while it ran\n✓ a.spec.mjs (1.0s)', ok: true },
    { file: 'b.spec.mjs', text: '- b.spec.mjs (skipped: set E2E_LIVE=1)', ok: true },
    { file: 'c.spec.mjs', text: '✗ c.spec.mjs\n  assertion failed: nope\n  second line', ok: false },
  ]);
  assert.deepEqual(other, ['- restarting the server with the fake CLI (e2e/fake-cli)', '- stopping: the timed-out spec may still be driving the browser']);
});

test('blocks are printed in the global order, each as soon as the ones before it are', () => {
  const printed = [];
  const merger = createMerger(['a', 'b', 'c', 'd'], (text) => printed.push(text));
  merger.add('c', 'C');
  merger.add('b', 'B');
  assert.deepEqual(printed, []);
  merger.add('a', 'A');
  assert.deepEqual(printed, ['A', 'B', 'C']);
  merger.add('a', 'again');
  merger.add('d', 'D');
  assert.deepEqual(printed, ['A', 'B', 'C', 'D']);
});

test('a split shard’s parts cover its specs once each and balance by the table', () => {
  const timings = { a: 100, b: 90, c: 50, d: 40, e: 10, f: 5 };
  const all = Object.keys(timings).map((f) => spec(f, f === 'e'));
  const [shard] = splitSpecs(all, timings, 1);
  const parts = splitSpecs(all.filter((e) => shard.files.includes(e.file)), timings, 2);
  assert.deepEqual(parts.flatMap((p) => p.files).sort(), shard.files);
  assert.deepEqual(parts.map((p) => p.seconds), [150, 145]);
});

test('the predicted seconds of some specs sum the table, a missing one at the median', () => {
  assert.equal(predictSeconds(['a', 'b'], { a: 10, b: 20, c: 60 }), 30);
  assert.equal(predictSeconds(['a', 'x'], { a: 10, b: 20, c: 60 }), 30);
  assert.equal(predictSeconds([], { a: 10 }), 0);
});

test('a spec with a recorded time is held to a multiple of it, at least the floor and never above what it declares', () => {
  const at = (recordedSeconds, declaredMs = 600_000) => specLimit({ declaredMs, recordedSeconds, factor: 3, minMs: 60_000 });
  assert.deepEqual(at(165.5), { ms: 497_000, derived: true }, 'merge: 3 × 165.5 s, up to the second, instead of 600 s');
  assert.deepEqual(at(5), { ms: 60_000, derived: true }, 'a short spec gets the floor');
  assert.deepEqual(at(100, 180_000), { ms: 180_000, derived: false }, 'never above the declared limit');
  assert.deepEqual(at(undefined), { ms: 600_000, derived: false }, 'no recorded time: the declared limit');
  assert.deepEqual(specLimit({ declaredMs: 600_000, recordedSeconds: 10, factor: 0, minMs: 60_000 }), { ms: 600_000, derived: false }, 'factor 0 turns it off');
});

test('the run limit follows the predicted seconds when a factor is set, and never passes the cap', () => {
  assert.deepEqual(runLimit({ capMs: 960_000, predictedSeconds: 200, factor: 1.4, marginMs: 75_000 }), { ms: 355_000, derived: true });
  assert.deepEqual(runLimit({ capMs: 300_000, predictedSeconds: 200, factor: 1.4, marginMs: 75_000 }), { ms: 300_000, derived: false });
  assert.deepEqual(runLimit({ capMs: 960_000, predictedSeconds: 200, factor: 0, marginMs: 75_000 }), { ms: 960_000, derived: false });
});

test('the parts’ timings fold into the one file the shard uploads, and the parts are removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-shards-test-'));
  try {
    const target = join(dir, 'e2e-timings', 'timings-3.json');
    assert.equal(childTimingsPath(target, 2), join(dir, 'e2e-timings', 'timings-3-2.json'));
    const parts = [childTimingsPath(target, 1), childTimingsPath(target, 2), childTimingsPath(target, 3)];
    mkdirSync(join(dir, 'e2e-timings'));
    writeFileSync(parts[0], JSON.stringify({ 'b.spec.mjs': 2 }));
    writeFileSync(parts[1], JSON.stringify({ 'a.spec.mjs': 1 }));
    // the third part's child died before it wrote anything
    assert.equal(mergeTimings(target, parts), 2);
    assert.equal(readFileSync(target, 'utf8'), '{\n  "a.spec.mjs": 1,\n  "b.spec.mjs": 2\n}\n');
    assert.ok(parts.every((p) => !existsSync(p)));
    // e2e/timings-update.mjs takes timings-<k>.json and nothing else from an artifact
    assert.match(target, /timings-\d+\.json$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('in CI, a hang in any part of any shard is stopped by name within 435 s of its part’s start, and no part is cut before 1.3 times its predicted time', () => {
  // The first red of a run may take 9 minutes (docs/plans/ci-speed.md); before the part's clock come
  // about 10 s for the `changes` job, up to 45 s of setup and 3 s of start, and after the stop about
  // 35 s of killing what is left and the uploads (docs/decisions/e2e-two-parts-per-shard.md). So the
  // worst a part may take to be stopped, its own limit or its watchdog's GRACE_MS after it, has to
  // stay within 435 s. A suite that grows past it needs more shards or parts, not a larger limit
  const here = dirname(fileURLToPath(import.meta.url));
  const workflow = readFileSync(join(here, '..', '.github', 'workflows', 'e2e.yml'), 'utf8');
  const env = (name) => Number(new RegExp(`^\\s+${name}: '([0-9.]+)'$`, 'm').exec(workflow)?.[1]);
  const shards = JSON.parse(/shards:[\s\S]*?default: '(\[[^\]]*\])'/.exec(workflow)?.[1] ?? '[]').length;
  const [capMs, factor, marginMs, parts] = [env('E2E_TIMEOUT'), env('E2E_TIMEOUT_FACTOR'), env('E2E_TIMEOUT_MARGIN'), env('E2E_SHARDS')];
  assert.ok(shards > 0 && capMs > 0 && factor > 0 && marginMs > 0 && parts > 0, 'e2e.yml sets the shards and the run limit');
  const timings = loadTimings(join(here, 'timings.json'));
  const all = readdirSync(join(here, 'specs')).filter((f) => f.endsWith('.spec.mjs')).map((file) => spec(file));
  let worst = 0;
  for (const shard of splitSpecs(all, timings, shards)) {
    for (const part of splitSpecs(all.filter((e) => shard.files.includes(e.file)), timings, parts)) {
      const predicted = predictSeconds(part.files, timings);
      const limit = runLimit({ capMs, predictedSeconds: predicted, factor, marginMs });
      assert.ok(limit.ms >= 1.3 * predicted * 1000, `a part of ${Math.round(predicted)} s may run to ${limit.ms / 1000} s only`);
      worst = Math.max(worst, limit.ms);
    }
  }
  assert.ok(worst + GRACE_MS <= 435_000, `the worst part is stopped ${(worst + GRACE_MS) / 1000} s after its start`);
});
