#!/usr/bin/env node
// How fast and how trustworthy CI is, as Markdown tables (or raw figures with --json): the numbers
// the time budget of docs/plans/ci-speed.md is written in, so every phase of that plan is measured
// the same way before and after it lands.
//
//   node scripts/ci-stats.mjs [--runs N | --since YYYY-MM-DD] [--workflow ci.yml] [--repo owner/name]
//                             [--gate test] [--exclude YYYY-MM-DD]… [--json]
//
// Reads GitHub's REST API through the `gh` CLI, so it needs `gh` signed in (or GH_TOKEN, as in the
// weekly workflow). No dependencies. --exclude drops the runs created on a day (UTC), for a burst
// whose queueing would otherwise stand in for CI's own time: on 2026-12-14 a batch of reruns from
// forks filled the account's concurrent-job limit and runs waited up to an hour for a runner.
//
// Definitions (docs/ci-stats.md):
// - A run's *first real attempt* is the first attempt that has jobs. A pull request from a fork
//   starts with an attempt GitHub holds for approval (`action_required`) and that never ran, and
//   counting it would measure how long the approval took, not CI.
// - An attempt's clock starts when its first job started. Jobs of a held attempt are created when
//   the run is, and wait for the approval, so their `created_at` would count that wait too. What
//   this leaves out is the first job's own queue wait, which the queue row reports (median 2 s).
// - Time to green: a pull_request run whose first real attempt succeeded, until its last job ended.
// - Time to first red: a pull_request run whose first real attempt had a failed job, until the
//   first failed job ended. The aggregate gate (`--gate`) is left out: it fails because another
//   job did, never first on its own.
// - A flake event: an attempt with a failed job followed, in the same run (so on the same commit),
//   by an attempt that succeeded. A rerun that went green with no code change.

import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const MIN = 60_000;

// ---------- pure figures (tested in ci-stats.test.mjs) ----------

/** Nearest-rank percentile of a list of numbers; null for an empty list. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

const ms = (iso) => (iso ? Date.parse(iso) : NaN);

/** A job's name with the shard numbers folded, so `e2e / e2e (2/4)` and `e2e (3/6)` count together. */
export function jobKind(name) {
  return name.replace(/^e2e \/ /, '').replace(/\s*\(\d+\/\d+\)$/, ' (shard)');
}

/** A step's name with the shard numbers folded, as `jobKind` does for jobs. */
export function stepKind(name) {
  return name.replace(/,?\s*shard \d+ of \d+$/, '');
}

/** The figures of one attempt: its jobs as {name, conclusion, created, started, completed, steps}. */
export function summariseAttempt(jobs, gate) {
  const real = jobs.filter((j) => j.conclusion !== 'skipped' && j.name !== gate);
  if (jobs.length === 0) return null;
  const started = jobs.map((j) => ms(j.started_at)).filter((t) => !Number.isNaN(t));
  if (started.length === 0) return null;
  const start = Math.min(...started);
  const end = Math.max(...jobs.map((j) => ms(j.completed_at ?? j.started_at ?? j.created_at)));
  const gateJob = jobs.find((j) => j.name === gate);
  // GitHub reports a job its own `timeout-minutes` killed as `cancelled`, the same word as a run a
  // newer push superseded. They differ at the gate: it runs on `!cancelled()` and fails beside a
  // killed job, and is itself cancelled or skipped when the whole run was. A cancelled job beside a
  // failed gate is therefore a failure: the 20-minute e2e hang of run 49989813113 would otherwise
  // count as neither green nor red
  const timedOut = gateJob?.conclusion === 'failure';
  const failed = real.filter((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out' || (timedOut && j.conclusion === 'cancelled'));
  const cancelled = !timedOut && jobs.some((j) => j.conclusion === 'cancelled');
  const firstFailed = failed.sort((a, b) => ms(a.completed_at) - ms(b.completed_at))[0];
  const failedStepName = firstFailed?.steps?.find((s) => s.conclusion === 'failure')?.name;
  const failedStep = failedStepName ? stepKind(failedStepName) : null;
  const success = failed.length === 0 && !cancelled && (gateJob ? gateJob.conclusion === 'success' : true);
  return {
    start,
    end,
    success,
    cancelled,
    jobs: real.length,
    fullE2e: real.some((j) => /^(e2e \/ )?e2e \(\d+\/\d+\)$/.test(j.name) && j.conclusion === 'success'),
    jobMinutes: real.reduce((sum, j) => sum + Math.max(0, ms(j.completed_at) - ms(j.started_at)), 0) / MIN,
    firstRed: firstFailed
      ? { minutes: (ms(firstFailed.completed_at) - start) / MIN, job: jobKind(firstFailed.name), step: failedStep }
      : null,
  };
}

/**
 * Everything the report prints, from runs as GitHub lists them, each with `attempts`: an array, in
 * attempt order, of that attempt's jobs as GitHub lists them.
 */
export function computeStats(runs, { gate = 'test' } = {}) {
  const green = { all: [], full: [], noE2e: [] };
  const firstRed = [];
  const flakes = [];
  const jobsPerRun = [];
  const jobMinutes = [];
  const queue = [];
  const steps = new Map(); // `${job kind}\u0000${step}` -> seconds[]
  const runsPerBranch = new Map();

  for (const run of runs) {
    const attempts = run.attempts.map((jobs) => summariseAttempt(jobs, gate));
    const firstIndex = attempts.findIndex((a) => a !== null);
    if (firstIndex === -1) continue;
    const first = attempts[firstIndex];
    const isPr = run.event === 'pull_request';

    for (const jobs of run.attempts) {
      for (const job of jobs) {
        if (job.started_at && job.created_at) queue.push((ms(job.started_at) - ms(job.created_at)) / 1000);
        if (job.conclusion !== 'success') continue;
        for (const step of job.steps ?? []) {
          if (step.conclusion !== 'success' || !step.started_at || !step.completed_at) continue;
          // Shard numbers stay in the step's name here: the spread between shards is the figure
          // that says whether the e2e split is balanced
          const key = `${jobKind(job.name)}\u0000${step.name}`;
          if (!steps.has(key)) steps.set(key, []);
          steps.get(key).push((ms(step.completed_at) - ms(step.started_at)) / 1000);
        }
      }
    }

    if (isPr) {
      runsPerBranch.set(run.head_branch, (runsPerBranch.get(run.head_branch) ?? 0) + 1);
      jobsPerRun.push(first.jobs);
      if (first.success) {
        const minutes = (first.end - first.start) / MIN;
        green.all.push(minutes);
        (first.fullE2e ? green.full : green.noE2e).push(minutes);
        if (first.fullE2e) jobMinutes.push(first.jobMinutes);
      } else if (first.firstRed) {
        firstRed.push(first.firstRed);
      }
    }

    for (let i = firstIndex; i < attempts.length - 1; i++) {
      const failed = attempts[i];
      if (!failed?.firstRed) continue;
      const later = attempts.slice(i + 1).find((a) => a?.success);
      if (later) {
        flakes.push({ run: run.id, branch: run.head_branch, sha: run.head_sha, job: failed.firstRed.job, step: failed.firstRed.step });
        break;
      }
    }
  }

  const spread = (values) => ({ n: values.length, p50: percentile(values, 50), p90: percentile(values, 90), p95: percentile(values, 95) });
  const byKind = new Map();
  for (const red of firstRed) {
    const key = red.step ? `${red.job}: ${red.step}` : red.job;
    if (!byKind.has(key)) byKind.set(key, []);
    byKind.get(key).push(red.minutes);
  }

  return {
    runs: runs.length,
    timeToGreen: { all: spread(green.all), full: spread(green.full), noE2e: spread(green.noE2e) },
    timeToFirstRed: spread(firstRed.map((r) => r.minutes)),
    firstRedBy: [...byKind].map(([what, minutes]) => ({ what, ...spread(minutes) })).sort((a, b) => b.n - a.n || a.p50 - b.p50),
    flakes: { count: flakes.length, per100Runs: runs.length ? (100 * flakes.length) / runs.length : null, events: flakes },
    jobsPerRun: spread(jobsPerRun),
    jobMinutesPerCleanRun: spread(jobMinutes),
    queueSeconds: spread(queue),
    runsPerBranch: spread([...runsPerBranch.values()]),
    steps: [...steps]
      .map(([key, seconds]) => {
        const [job, step] = key.split('\u0000');
        return { job, step, ...spread(seconds) };
      })
      .filter((s) => s.p50 >= 10)
      .sort((a, b) => b.p50 - a.p50),
  };
}

// ---------- the report ----------

const num = (v, digits = 1) => (v === null || v === undefined ? '–' : v.toFixed(digits));

export function renderMarkdown(stats, { window }) {
  const row = (label, s, digits = 1) => `| ${label} | ${s.n} | ${num(s.p50, digits)} | ${num(s.p90, digits)} | ${num(s.p95, digits)} |`;
  const lines = [
    `## CI figures: ${window}`,
    '',
    `${stats.runs} runs. Pull-request runs only, first attempt that ran, unless a row says otherwise; minutes unless marked.`,
    '',
    '| Metric | n | p50 | p90 | p95 |',
    '|---|---|---|---|---|',
    row('Time to green, all', stats.timeToGreen.all),
    row('Time to green, e2e ran', stats.timeToGreen.full),
    row('Time to green, e2e skipped', stats.timeToGreen.noE2e),
    row('Time to first red', stats.timeToFirstRed),
    row('Jobs per run', stats.jobsPerRun, 0),
    row('Job-minutes per clean run with e2e', stats.jobMinutesPerCleanRun),
    row('Runs per branch', stats.runsPerBranch, 0),
    row('Queue wait per job, seconds (every event)', stats.queueSeconds, 0),
    '',
    `**Flake events** (a failed attempt, then a green one on the same commit, every event): ${stats.flakes.count}` +
      (stats.flakes.per100Runs === null ? '' : `, ${num(stats.flakes.per100Runs)} per 100 runs`),
    '',
  ];
  if (stats.flakes.events.length) {
    lines.push('| Run | Branch | Failed first |', '|---|---|---|');
    for (const f of stats.flakes.events) lines.push(`| ${f.run} | \`${f.branch}\` | ${f.job}${f.step ? `: ${f.step}` : ''} |`);
    lines.push('');
  }
  if (stats.firstRedBy.length) {
    lines.push('### What failed first', '', '| Job: step | n | p50 | p90 | p95 |', '|---|---|---|---|---|');
    for (const r of stats.firstRedBy) lines.push(row(r.what, r));
    lines.push('');
  }
  if (stats.steps.length) {
    lines.push('### Steps of 10 s or more (successful jobs, seconds)', '', '| Job | Step | n | p50 | p90 | p95 |', '|---|---|---|---|---|---|');
    for (const s of stats.steps) lines.push(`| ${s.job} | ${s.step} | ${s.n} | ${num(s.p50, 0)} | ${num(s.p90, 0)} | ${num(s.p95, 0)} |`);
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- fetching ----------

const run = promisify(execFile);

async function gh(path) {
  const { stdout } = await run('gh', ['api', '-H', 'Accept: application/vnd.github+json', path], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function pool(items, size, work) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]);
      }
    }),
  );
  return out;
}

function parseArgs(argv) {
  const opts = { runs: 100, since: null, workflow: 'ci.yml', repo: process.env.GITHUB_REPOSITORY ?? null, gate: 'test', exclude: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--runs') opts.runs = Number(value());
    else if (a === '--since') opts.since = value();
    else if (a === '--workflow') opts.workflow = value();
    else if (a === '--repo') opts.repo = value();
    else if (a === '--gate') opts.gate = value();
    else if (a === '--exclude') opts.exclude.push(value());
    else if (a === '--json') opts.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!Number.isInteger(opts.runs) || opts.runs < 1) throw new Error('--runs must be a whole number of 1 or more');
  if (opts.since && Number.isNaN(Date.parse(opts.since))) throw new Error('--since must be a date, e.g. 2026-12-01');
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repo = opts.repo ?? execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
  const base = `repos/${repo}/actions`;

  // Runs still going have no verdict yet
  const runs = [];
  const created = opts.since ? `&created=${encodeURIComponent(`>=${opts.since}`)}` : '';
  for (let page = 1; ; page++) {
    const { workflow_runs: batch } = await gh(`${base}/workflows/${opts.workflow}/runs?status=completed&per_page=100&page=${page}${created}`);
    runs.push(...batch);
    const keptSoFar = runs.filter((r) => !opts.exclude.includes(r.created_at.slice(0, 10))).length;
    if (batch.length < 100 || (!opts.since && keptSoFar >= opts.runs)) break;
  }
  const kept = runs.filter((r) => !opts.exclude.includes(r.created_at.slice(0, 10)));
  const chosen = opts.since ? kept : kept.slice(0, opts.runs);

  const withAttempts = await pool(chosen, 8, async (run) => {
    const attempts = [];
    for (let n = 1; n <= run.run_attempt; n++) attempts.push((await gh(`${base}/runs/${run.id}/attempts/${n}/jobs?per_page=100`)).jobs);
    return { id: run.id, event: run.event, head_branch: run.head_branch, head_sha: run.head_sha, created_at: run.created_at, attempts };
  });

  const stats = computeStats(withAttempts, { gate: opts.gate });
  const dates = chosen.map((r) => r.created_at.slice(0, 10)).sort();
  const excluded = opts.exclude.length ? `, without ${opts.exclude.join(', ')}` : '';
  const window = `${opts.workflow} on ${repo}, ${dates[0] ?? '–'} to ${dates.at(-1) ?? '–'}${excluded}`;
  process.stdout.write(opts.json ? `${JSON.stringify({ window, ...stats }, null, 2)}\n` : `${renderMarkdown(stats, { window })}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
