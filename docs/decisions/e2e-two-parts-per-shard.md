---
created_at: 2026-12-17T12:30:00Z
updated_at: 2026-12-17T14:30:00Z
tags:
    - decision
    - ci
    - e2e
    - performance
    - testing
---
# Decision: two parts per CI e2e shard, and hang limits from recorded times

Two targets of [the CI-speed plan](../plans/ci-speed.md) were missed on 2026-12-17: time to green
p50 ≤ 8 min (it was 9.0) and time to first red p95 ≤ 9 min (25.1, set by a shard that hung to the
job's 20-minute limit). This records what closes them.

## Two parts per shard

- **Why the setup was not the lever.** On 8 green `workflow_dispatch` runs of `main` (48 shard
  jobs), the critical path, from the first job's start to the last e2e shard's end, had a median of
  8.90 min. A shard job spent about 29 s before the e2e step (checkout 4, pnpm 5, setup-node 5,
  install 3, build 3, Claude CLI 7) and 465 s in it. Cutting all of the setup could not reach 8 min.
  A seventh shard would make 13 jobs, above the plan's ceiling of 12.
- **What changed.** Each shard job runs its specs as two parts side by side. `E2E_SHARDS=2` beside
  `E2E_SHARD=k/6` makes the runner cut its shard again, by `e2e/timings.json`, into two balanced
  parts (`e2e/shards.mjs`, the same longest-first split). It runs each part as a child with its own
  sandbox, port, server and Chrome (`e2e/parallel.mjs`, the code the local Sluice gate already used
  for its two shards). A part learns which it is from `E2E_SUBSHARD=j/2`, set by the parent. Each
  part runs its fakeCli specs last, behind one restart of its own server, as a shard did.
- **What stays the same per shard.** One log (`e2e-shots/e2e.log`), with the specs in one run's
  order and each part's own lines prefixed `[part j]`. One timings file: the parts write
  `timings-k-1.json` and `timings-k-2.json`, and the parent folds them into `timings-k.json` and
  removes them, so the artifact and `e2e/timings-update.mjs` (which reads `timings-<k>.json`) are
  unchanged, and so is the drift notice. Each part has its own watchdog (#263).
- **The runner's room.** A GitHub runner has 4 vCPU and 16 GB. On the first runs, memory available
  stayed above 11 GB and the load near 4. Each part took 0.84 to 1.22 times its predicted seconds,
  boots included: the table was measured with one Chrome a job.
- **Setup.** The only free trim measured was setup-node's pnpm cache. One run of #274 installed
  without it: setup-node and `pnpm install` took a median 6.5 s a job, against 6 s with the cache in
  the jobs beside them, so the cache stays. The rest of the 25 s (checkout, pnpm, build, the Claude
  CLI the specs need) was left as it was: together it is less than one spec of the longest part.

## Hang limits from recorded times

- **A spec's limit.** A spec with a time in `e2e/timings.json` is held to 3 times it
  (`E2E_SPEC_TIMEOUT_FACTOR`), at least 60 s (`E2E_SPEC_TIMEOUT_MIN`), and never more than it
  declares with `export const timeout` (or `E2E_SPEC_TIMEOUT`). `merge` and `ui-overlays` declared
  600 s, `overflow` and `ui-invariants` 900 s; no recorded run comes near those. A spec timed out on
  a derived limit says so under its `✗` line, with its recorded time and the knobs. A spec whose
  recorded time does not stand for its run keeps its own limit with `export const fixedTimeout =
  true` and a comment saying why. `chat-audit-delivery` is the one: its 0.1 s is the skip without
  `E2E_CHAT_AUDIT`. Live specs keep theirs too. `E2E_SPEC_TIMEOUT_FACTOR=0` turns the rule off.
- **The run's limit.** With `E2E_TIMEOUT_FACTOR` set, a run's limit is that factor times the
  seconds its specs should take, plus `E2E_TIMEOUT_MARGIN` for the server's boot, Chrome's launch
  and the fakeCli restart. It never goes above `E2E_TIMEOUT`, which stays the cap. CI sets 1.3, 60 s
  and 420 s: about 356 s for a part predicted at 227 s. The cap leaves room for a refresh of the table
from the slower runs of two parts a job (about 15 % more, so about 400 s). Each part logs its limit and how it was
  reached (`- run limit 356 s (1.3 × 227 s predicted + 60 s …)`), and the message that stops it
  names the phase it was in. Off CI the factor is unset and the run keeps `E2E_TIMEOUT`.
- **The nested limits.** Each part's watchdog acts `GRACE_MS` (30 s) after the run's limit. The
  parent's own limit comes 30 s after that, for a part that could do neither. The step's
  `timeout-minutes` went from 18 to 9 and the job's from 20 to 11, so each comes after the one before
  it even at the cap.

## The worst case

A run's clock starts with its first job (`scripts/ci-stats.mjs`). For the current table, from that
start (setup and the `changes` job as measured on #274):

| | Seconds |
|---|---|
| `changes`, until the e2e jobs start | about 10 |
| Setup before the e2e step (the most seen in 54 jobs; median 28) | 45 |
| Pnpm and the runner's start, before the part's clock | about 3 |
| The worst part's limit (1.3 × 227 + 60, rounded up) | 356 |
| The watchdog, when the runner cannot stop itself | +30 |
| Stopping: SIGTERM, 10 s, SIGKILL, every group | about 25 |
| The drift notice and the two uploads | about 10 |
| **A hang anywhere in the e2e step fails by name within** | **about 479 (8.0 min)** |

With the median setup it is about 462 s (7.7 min). A hang in a spec with a derived limit below the
run's ends sooner. If the table grows until the worst part's limit is 405 s, the guard below's edge,
the same sum is about 528 s (8.8 min); past it, the guard fails first. Only if the
runner and its watchdog both failed would the parent end it, 60 s later, and the step's 9 minutes
after that. A hang before the e2e step (an install that never returns) is ended by the job's 11.

- **The proof.** `e2e/harness.test.mjs` runs the real runner in CI's shape (`E2E_SHARD=1/1`,
  `E2E_SHARDS=2`) over two specs that hang. One has a recorded second and fails at its derived 3 s,
  by name, with its limit explained. The other keeps its declared 600 s (`fixedTimeout`) and is
  stopped by its part's derived run limit (1 × 1 s + 30 s), by name, before any watchdog acts. No
  Chrome, server or sandbox is left, and the shard's one timings file is written.
  `e2e/shards.test.mjs` reads `e2e.yml` and the table, and fails when the worst part's limit plus
  the watchdog's grace passes 435 s, or when the cap would cut a part before 1.3 times its
  predicted time. A suite that grows past that needs more shards or parts, not a larger limit.
- **Counted as red.** A part that the runner or its watchdog stops exits 1, so the job is a
  `failure`, and `scripts/ci-stats.mjs` counts it as a first red. A job its own `timeout-minutes`
  kills is `cancelled` beside a failed `test` gate, which the script has counted as red since #264.

## Measured

Before: the 8 green `workflow_dispatch` runs of `main` above (48 shard jobs). After: the 9 CI runs of
#274 that ran every shard (54 shard jobs), 6 of them green, 3 on the final tree. Times are from the
run's first job, as `scripts/ci-stats.mjs` counts them.

| | Before | After | n after |
|---|---|---|---|
| e2e step per shard, median (max) | 465 s (492) | 253 s (289) | 54 jobs |
| Shard job, median | 502 s | 293 s | 54 jobs |
| Setup before the e2e step, median | 29 s | 28 s | 54 jobs |
| Critical path to the last shard's end, median (max) | 8.90 min (9.05) | 5.38 min (5.97) | 9 runs |
| Every job done (time to green, less the gate's seconds), median | 8.86 min | 6.78 min | 6 green runs |

The e2e shards are no longer the long pole: `static` is, at 6 to 7.3 min (the image build and the
e2e runner's own tests, about 5 min after it). Reaching about 6 min to green goes through that job.

Three of the nine runs were red, each investigated rather than rerun, each fixed at its cause in
#274.

The first run failed `chats.spec`. The spec wrote three transcripts and read
`/chats` at once. The listing trusts the transcripts watcher (`packages/core/src/sessions.ts`), so
a file written a moment ago is listed only once the watcher reports it, and on the loaded runner
that came after the read. The spec now waits up to 10 s for the three to be listed, as the page
would.

A later run failed `reviews.spec` the same way. The block was read before the merge request's
approval, a query of its own, had answered, and the spec now waits for the approval's row. Both are
waits a spec skipped, which the doubled load made visible; neither is a fault of the app. The third
red was a unit test, `apps/desktop/test/live-monitor.test.ts`, whose first gap between two reads
measured 88 ms of a 100 ms quiet spell. The feed's refusal can open the spell before the overview's
first read reaches the server; the test now counts from the first request of the two
([the flake ledger](../plans/ci-flaky-tests-2026-12.md#left-open)).

## Related

[[plans/ci-speed.md]] · [[plans/ci-flaky-tests-2026-12.md]] · [[development.md]] · [[ci-stats.md]] ·
[[decisions/e2e-through-sluice.md]] · [[decisions/e2e-on-github.md]] · [[plans/ci-e2e-shards.md]]
