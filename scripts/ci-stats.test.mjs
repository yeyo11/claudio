import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStats, jobKind, percentile, renderMarkdown, stepKind, summariseAttempt } from './ci-stats.mjs';

const at = (minute) => new Date(Date.UTC(2026, 11, 1, 10, 0) + minute * 60_000).toISOString();

/** A job that was created at `created`, started at `start` and ended at `end` (minutes). */
const job = (name, conclusion, start, end, { created = start, steps = [] } = {}) => ({
  name,
  conclusion,
  created_at: at(created),
  started_at: at(start),
  completed_at: at(end),
  steps,
});

const step = (name, conclusion, start, end) => ({ name, conclusion, started_at: at(start), completed_at: at(end) });

const run = (id, attempts, { event = 'pull_request', branch = `b${id}` } = {}) => ({ id, event, head_branch: branch, head_sha: `sha${id}`, attempts });

test('percentile is nearest-rank, and null on nothing', () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([5], 95), 5);
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile([4, 1, 3, 2], 90), 4);
  assert.equal(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 95), 19);
});

test('shard numbers fold, so shards of any split count together', () => {
  assert.equal(jobKind('e2e / e2e (2/4)'), 'e2e (shard)');
  assert.equal(jobKind('e2e (3/6)'), 'e2e (shard)');
  assert.equal(jobKind('checks'), 'checks');
  assert.equal(stepKind('End-to-end (headless Chrome), shard 2 of 4'), 'End-to-end (headless Chrome)');
});

test('an attempt held for approval never ran, and the clock starts at its first job', () => {
  assert.equal(summariseAttempt([], 'test'), null);
  // The jobs were created when the run was, and started an hour later, after the approval
  const a = summariseAttempt([job('checks', 'success', 60, 75, { created: 0 }), job('test', 'success', 75, 76, { created: 0 })], 'test');
  assert.equal(a.start, Date.parse(at(60)));
  assert.equal((a.end - a.start) / 60_000, 16);
  assert.equal(a.success, true);
  assert.equal(a.jobs, 1, 'the aggregate gate is not counted as a job of its own');
});

test('time to green counts successful first attempts, split by whether e2e ran', () => {
  const stats = computeStats([
    run(1, [[job('checks', 'success', 0, 17), job('e2e / e2e (1/4)', 'success', 1, 13), job('test', 'success', 17, 18)]]),
    run(2, [[job('checks', 'success', 0, 16), job('e2e', 'skipped', 0, 0), job('test', 'success', 16, 16.5)]]),
    run(3, [[job('checks', 'success', 0, 20), job('test', 'success', 20, 21)]], { event: 'schedule' }),
  ]);
  assert.deepEqual(stats.timeToGreen.all, { n: 2, p50: 16.5, p90: 18, p95: 18 });
  assert.equal(stats.timeToGreen.full.n, 1);
  assert.equal(stats.timeToGreen.noE2e.n, 1);
  assert.equal(stats.jobsPerRun.p50, 1, 'skipped jobs and the gate are not counted');
});

test('time to first red is the first failed job, named with its failed step; the gate never counts', () => {
  const stats = computeStats([
    run(1, [[
      job('checks', 'failure', 0, 10, { steps: [step('Run pnpm lint', 'success', 0, 1), step('Run pnpm test', 'failure', 1, 10)] }),
      job('docker', 'failure', 0, 0.6, { steps: [step('Build the image', 'failure', 0, 0.6)] }),
      job('test', 'failure', 10, 10.1),
    ]]),
    run(2, [[job('e2e / e2e (2/4)', 'failure', 1, 12, { steps: [step('End-to-end (headless Chrome), shard 2 of 4', 'failure', 2, 12)] }), job('test', 'failure', 12, 12.1)]]),
  ]);
  assert.equal(stats.timeToFirstRed.n, 2);
  assert.equal(stats.timeToFirstRed.p50, 0.6);
  assert.deepEqual(stats.firstRedBy.map((r) => r.what).sort(), ['docker: Build the image', 'e2e (shard): End-to-end (headless Chrome)']);
  assert.equal(stats.timeToGreen.all.n, 0);
});

test('a job its own timeout killed counts as red, a run a newer push superseded does not', () => {
  const stats = computeStats([
    // The e2e shard is killed at its 20-minute limit: GitHub says cancelled, and the gate fails
    run(1, [[job('static', 'success', 0, 6), job('e2e / e2e (1/6)', 'cancelled', 1, 21), job('test', 'failure', 21, 21.1)]]),
    // A newer push cancels the whole run: the gate is cancelled too
    run(2, [[job('static', 'cancelled', 0, 3), job('e2e / e2e (1/6)', 'cancelled', 1, 3), job('test', 'cancelled', 3, 3)]]),
  ]);
  assert.equal(stats.timeToFirstRed.n, 1);
  assert.equal(stats.timeToFirstRed.p50, 21, "from the first job's start to the killed job's end");
  assert.deepEqual(stats.firstRedBy.map((r) => r.what), ['e2e (shard)']);
  assert.equal(stats.timeToGreen.all.n, 0);
});

test('a failed attempt followed by a green one on the same run is a flake event; a fix push is not', () => {
  const failed = [job('checks', 'failure', 0, 9, { steps: [step('Run pnpm test', 'failure', 1, 9)] }), job('test', 'failure', 9, 9)];
  const green = [job('checks', 'success', 30, 47), job('test', 'success', 47, 47)];
  const stats = computeStats([
    run(1, [failed, green]),
    run(2, [failed], { branch: 'fixed-later' }),
    run(3, [green], { branch: 'fixed-later' }),
    // A fork's held attempt, then the real one: no failure, no flake
    run(4, [[], green]),
  ]);
  assert.equal(stats.flakes.count, 1);
  assert.deepEqual(stats.flakes.events[0], { run: 1, branch: 'b1', sha: 'sha1', job: 'checks', step: 'Run pnpm test' });
  assert.equal(stats.runsPerBranch.p95, 2);
});

test('step durations come from successful jobs, and keep the shard so the split can be judged', () => {
  const stats = computeStats([
    run(1, [[
      job('e2e / e2e (1/4)', 'success', 0, 12, { steps: [step('End-to-end (headless Chrome), shard 1 of 4', 'success', 1, 11), step('Checkout', 'success', 0, 0.05)] }),
      job('e2e / e2e (2/4)', 'success', 0, 15, { steps: [step('End-to-end (headless Chrome), shard 2 of 4', 'success', 1, 15)] }),
    ]]),
  ]);
  assert.deepEqual(stats.steps.map((s) => [s.step, s.p50]), [
    ['End-to-end (headless Chrome), shard 2 of 4', 840],
    ['End-to-end (headless Chrome), shard 1 of 4', 600],
  ]);
});

test('the report renders every table, with a dash for what has no data', () => {
  const md = renderMarkdown(computeStats([]), { window: 'nothing' });
  assert.match(md, /^## CI figures: nothing/);
  assert.match(md, /\| Time to green, all \| 0 \| – \| – \| – \|/);
  assert.match(md, /\*\*Flake events\*\*.*: 0$/m);
});
