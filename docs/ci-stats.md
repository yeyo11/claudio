---
created_at: 2026-12-16T21:00:00Z
updated_at: 2026-12-17T11:00:00Z
tags:
    - ci
    - performance
    - flaky
    - measurement
    - runbook
---
# CI figures: how fast and how trustworthy CI is

`scripts/ci-stats.mjs` turns the GitHub Actions history of `ci.yml` into the numbers that CI's time
budget is written in (the [CI-speed plan](plans/ci-speed.md)). Every phase of that plan is measured
with this script before and after it lands, so the comparisons stay like for like. Before it, each
measurement was a one-off script that nobody could rerun.

## Running it

```bash
node scripts/ci-stats.mjs                          # the latest 100 completed runs
node scripts/ci-stats.mjs --runs 300
node scripts/ci-stats.mjs --since 2026-11-11 --exclude 2026-12-14
node scripts/ci-stats.mjs --json                   # raw figures, every flake event included
```

- It needs `gh` signed in, and reads only. There are no dependencies to install.
- `--workflow` picks another workflow file, `--repo` another repository, and `--gate` names the
  aggregate job (default `test`).
- 300 runs take about 50 s, eight API calls at a time.

The **`CI figures` workflow** (`.github/workflows/ci-stats.yml`) runs the script every Monday at
06:00 UTC over the latest 200 runs, and prints the report in the run's summary. It can also be run
from the Actions tab, with a run count and days to leave out. It never touches a pull request.

## What each figure means

Rows are for pull-request runs unless they say otherwise, because those are what an author waits
on. The daily run on `main` counts only in the flake and queue rows.

- **First attempt that ran.** A pull request from a fork starts with an attempt that GitHub holds
  for approval and that never runs. Counting it would measure how long the approval took. The script
  skips attempts with no jobs.
- **The clock** starts when the attempt's first job started, not when its jobs were created: jobs of
  a held attempt are created with the run and wait for the approval. This leaves out the first
  job's own queue wait, which has a median of 2 s and is reported in its own row.
- **Time to green.** For a run whose first attempt that ran succeeded: from the clock's start to the
  end of its last job. It is split by whether the e2e shards ran, since docs-only and release-please
  PRs skip them.
- **Time to first red.** For a run whose first attempt that ran had a failed job: from the clock's
  start to the end of the first job that failed. *What failed first* names that job and its failed
  step, with shard numbers folded. The aggregate gate is left out, because it only fails after
  another job has.
- **A job its own timeout killed** is red. GitHub reports it as `cancelled`, as it does a run that a
  newer push superseded. The aggregate gate tells them apart: it runs on `!cancelled()` and fails
  beside a killed job, and is cancelled itself when the whole run was. Before this rule, the e2e
  shard that hung until its 20-minute limit in run 49989813113 counted as neither green nor red.
- **Flake event.** An attempt with a failed job, followed in the same run by an attempt that
  succeeded. Reruns keep the commit, so this is a red that went green with no code change. A push
  that fixes the failure starts a new run and is not counted. All events count, including the
  daily run.
- **Jobs per run** counts the jobs that ran, without the gate. Each one takes a slot of the
  account's concurrent-job limit, which bursts fill (see below).
- **Job-minutes per clean run** sums the running time of every job in a successful run with e2e.
- **Runs per branch** is the number of runs per head branch in the window: a stand-in for runs
  per pull request.
- **Queue wait** is each job's `started_at` minus its `created_at`, over every event. A job that
  `needs` another is created when that one ends, so the wait is only the wait for a runner.
- **Steps of 10 s or more** come from successful jobs. Shard numbers stay in the step's name here,
  because the spread between shards is what shows whether the e2e split is balanced.
- Percentiles are nearest-rank.

## Reading it

- **Leave a queueing burst out with `--exclude`** when you compare phases. On 2026-12-14 a batch
  of reruns from forks filled the concurrent-job limit, and 23 runs waited up to an hour for
  runners. With that day in, time to green has a p90 of 100 minutes; without it, 21.
- The first measurement, over 2026-11-11 to 2026-12-16 without 2026-12-14 (259 runs):

  | Figure | n | p50 | p90 | p95 |
  |---|---|---|---|---|
  | Time to green | 137 | 16.9 | 20.8 | 21.3 |
  | Time to first red | 76 | 0.8 | 12.7 | 15.4 |
  | Job-minutes per clean run with e2e | 84 | 64.5 | 69.1 | 69.9 |

  It also found 6 flake events (2.3 per 100 runs).
- In that window the first red has a median of 0.8 min only because `pnpm audit` failed first 48
  times, mostly on fork PRs during the advisory period of 2026-12-06 to 12-13. Read the *What
  failed first* table, not the overall row, to see how long a test failure takes to show.

## Related

[[plans/ci-speed.md]] · [[plans/ci-flaky-tests-2026-11-09.md]] · [[plans/ci-e2e-shards.md]] ·
[[development.md]]
