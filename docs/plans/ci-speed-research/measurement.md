# CI speed and reliability: evidence base for claudio

**Scope.** The last 100 `ci.yml` runs, 2026-12-06 to 2026-12-16. That is 107 job sets, including earlier attempts, and about 321 sampled runner jobs. Repo `yeyo11/claudio` is public, so the runners are 4-vCPU Linux. The raw data stayed on the machine that measured it; re-pull it with `gh` when needed.

## 1. Pipeline shape

`ci.yml` triggers on `pull_request`, a daily cron at 05:00 on main, and `workflow_dispatch`. It does not run on push to main. Concurrency is per ref with cancel-in-progress.

`e2e.yml` is now only a `workflow_call`, reused by `ci.yml`. The 65 `workflow_dispatch` runs of `e2e.yml` date from 2026-10-17 to 2026-11-07.

| Job | Needs | Steps (serial) | Typical time |
|---|---|---|---|
| `changes` | none | checkout (depth 2), then a shell script that decides `e2e=true/false` | 8 s |
| `checks` | none | checkout, pnpm setup, node setup with pnpm store cache, `pnpm install --frozen-lockfile`, `pnpm audit`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm ci:checks` | 17.6 min |
| `docker` | none (skipped for release-please) | checkout, `docker build` with no layer cache, a smoke script | 68 s |
| `e2e / plan` | `changes`, only if `e2e=true` | validates inputs, emits the shard matrix | 3 s |
| `e2e (k/4)` ×4 | `plan` | checkout, pnpm setup, node setup, install, `pnpm build`, install the Claude CLI via curl, `pnpm e2e` with `E2E_SHARD=k/4`, upload screenshots on failure | 11 to 14.5 min |
| `test` | `changes`, `checks`, `e2e` | aggregate gate, the only required check; runs on `!cancelled()` | 3 s |

- **`pnpm test`:**
  - It is `pnpm --filter <9 pkgs> test`, so pnpm's default workspace concurrency of 4 runs packages in parallel.
  - Each package runs `tsx --test --test-force-exit --test-timeout=240000 test/*.test.ts`, wrapped by `scripts/test-tmp.mjs`.
  - Node's test runner runs files in parallel inside each package.
  - After the packages, `node --test e2e/fake-cli/claude.test.mjs e2e/fake-cli/mcp.test.mjs` runs.
  - There are 745 test files: core 315, web 247, api 91, desktop 21, chat-ui 19, accounts 16, ui 15, shared 12, mcp 9.
- **`pnpm ci:checks`** runs four steps serially:
  - the OpenAPI drift check, 3.8 s;
  - the `docs/status.md` counts, 0.1 s;
  - `pnpm build`, 2.5 s;
  - the e2e runner's own tests (`shards.test.mjs` and `harness.test.mjs`), 226 s median. This is the real runner over probe specs.
- **e2e sharding.** `e2e/shards.mjs` does a greedy longest-first split over the checked-in `e2e/timings.json`. There are 117 spec files. Each shard's fakeCli specs run last, behind one server restart.
- **Caches.**
  - The pnpm store is cached through `setup-node cache: pnpm`, so install takes 3 s.
  - Chrome is preinstalled on the runner and is not cached.
  - Build outputs are not cached, but the build takes only 2 to 3 s.
  - There is no cache for tsx or Node compile output, and none for Docker layers.
- **Docs-only PRs** (`docs/` or `*.md` only):
  - They skip `e2e`, but `checks` still runs the full 17 min, including all unit tests and the 226 s harness test.
  - `docker` still runs.
  - Only 2 of 84 PR runs were docs-only skips. 17 more were release-please skips.

## 2. Timings

### Per job, successful runs

| Job | n | Median | p90 | p95 |
|---|---|---|---|---|
| `checks` | 78 | 1055 s (17.6 min) | 1285 s | 1302 s |
| `e2e (k/4)`, all shards | 334 | 655 s | 901 s | 918 s |
| `docker` | 90 | 68 s | 80 s | 84 s |
| `changes` | 107 | 8 s | 12 s | 13 s |
| `e2e / plan` | 88 | 3 s | 5 s | 5 s |
| `test` | 73 | 3 s | 5 s | 5 s |

### Per step

| Step | Median | p90 | p95 |
|---|---|---|---|
| e2e shard 2 `pnpm e2e` | 861 s | 895 s | 900 s |
| `checks`: `pnpm test` | 751 s | 927 s | 946 s |
| e2e shard 1 `pnpm e2e` | 647 s | 735 s | 749 s |
| e2e shard 4 `pnpm e2e` | 608 s | 624 s | 630 s |
| e2e shard 3 `pnpm e2e` | 602 s | 625 s | 709 s |
| `checks`: `ci:checks` | 229 s | 267 s | 272 s |
| `docker`: build image | 55 s | 66 s | 69 s |
| `checks`: `pnpm typecheck` | 41 s | 55 s | 56 s |

Everything else is 10 s or less: lint 7 s, the Claude CLI install 6 s, and checkout, pnpm setup, node setup and install at 3 to 4 s each. The audit step takes 1 s.

**The 5 slowest steps** are the e2e step on shard 2 (861 s), `pnpm test` (751 s), the e2e step on shard 1 (647 s), the e2e steps on shards 3 and 4 (about 605 s), and `ci:checks` (229 s). Of the 229 s, 226 s is the harness test.

### Critical path

- **Critical path** (successful PR runs with e2e, n=54, excluding queueing): the median is 1044 s and the p90 is 1290 s. It is set by `checks`, not e2e. The slowest shard has a median of 893 s and a p90 of 924 s.
- **Per-job overhead:** every job pays about 15 to 25 s of setup (checkout, pnpm, node, install, CLI install). Shard job time is roughly 35 s of setup plus the spec time.
- **Wall time to green** is about 17.5 min median and 21.5 min p90 per attempt.
- **Queue** (created to started, for jobs with no `needs`):
  - The median is 2 s. This is the normal case.
  - The 2026-12-14 burst caused all the long waits. 515 jobs were created that day, the mean wait was 639 s, 63 jobs waited more than 10 min, and the maximum was 3215 s (54 min).
  - On every other day the mean wait was 2 s.
  - The cause was a batch of fork-PR runs and reruns, with about 8 jobs each, exceeding the concurrency limit.
  - Shard waits after `plan` were therefore inflated in that window. I did not use them for any other figure.

## 3. Reliability

### Rates

| Item | Value |
|---|---|
| `checks` failure rate | 22 of 105 job runs (21%) |
| `e2e` shard failure rate | 10 of 344 (2.9%), 4 of them in 1 dependabot run |
| `test` gate failures | 27 of 105; these mirror the jobs above and are not separate failures |
| Runs with `attempt>1` | 39 of 100. 43 of 52 earlier attempts were `action_required` (fork PR approval), not failures |
| Genuine failed-then-rerun attempts | 9 |
| Cancelled runs | 5 PR runs (superseded pushes) |

All 9 failed-then-rerun SHAs ended green with no code change, so they are flaky candidates. The scheduled run on main failed 8 of 11 times, and every one of those was `pnpm audit`.

**Why `checks` fails (22):**
- `pnpm audit` accounts for 15: 8 scheduled runs, 5 fork-PR attempts (2026-12-06 to 12-10, 56 to 62 advisories) and 2 dependabot PRs. When it fails, lint, typecheck and the tests never run, so it hides everything else.
- `docs/status.md` counts out of date account for 2. These are real, deterministic errors.
- A flaky unit test accounts for 5.

### Flaky candidates (same SHA failed, then passed on rerun)

| PR branch | Failed on first run | Cause |
|---|---|---|
| fix/lan-test-port-zero | `checks` | `db.test.ts` "database is locked" (migration test), plus `workflow-watchdog` timeout |
| fix/parked-start-unrecorded | `checks` | `workflow-watchdog.test.ts` timeout |
| fix/detached-chat-timers | `checks` | `apps/api/test/accounts.test.ts` |
| feat/mcp-run-query | `checks` | `apps/api/test/accounts.test.ts` |
| fix/a11y-core-fixed-shell | `e2e (4/4)` | `accounts-config.spec` |
| fix/cli-probes-at-shutdown | `e2e (1/4)` | `merge.spec` |
| fix/motion-off-scrolling | `e2e (4/4)` | CLI installer `curl` exit 35 (TLS) |
| fix/lessons-export-query-token | `e2e (1/4)` | `search.spec` |
| main (`workflow_dispatch`) | `e2e (1/4)` | `search.spec` |

### Ranked flaky tests and specs

Counts come from failure logs in the window, which has about 88 e2e runs and 105 `checks` runs. The e2e `Dec 14` rows come from the 12-PR concurrent-load batch.

| Rank | Test or spec | Failures | Failure mode |
|---|---|---|---|
| 1 | `e2e/specs/search.spec.mjs` | 2 | "the API finds every hit, loaded or not" |
| 1 | `packages/core/test/workflow-watchdog.test.ts` ("a workflow whose end only its record tells…") | 2 | timed out waiting for the graph to end (90 s) |
| 1 | `apps/api/test/accounts.test.ts` | 2 | two different tests: install default `undefined` vs `'shared'`, and PATCH returned 500 |
| 4 | `packages/core/test/db.test.ts` ("two processes upgrading an old database…") | 1 | "database is locked" |
| 4 | `packages/core/test/live-chat-guards.test.ts` ("holds the first message until the guard has armed") | 1 | timed out waiting for the guard to arm (15 s) |
| 4 | `e2e/specs/accounts-config.spec.mjs` | 1 | timed out clicking a listbox option |
| 4 | `e2e/specs/merge.spec.mjs` | 1 | axe color-contrast on `.toast-title` |
| 4 | `e2e/specs/reload.spec.mjs` | 1 | timed out waiting for the boot fallback (dependabot run) |
| 4 | Claude CLI install step | 1 | `curl` exit 35 (TLS) |

- **Real regressions, not flakes:**
  - A dependabot bump broke the code editor in 4 shards: `a11y-team`, `memory`, `tasks-review`, `documents`, `create-ai-stream`, `assistant`, `team*`, `evals` and `suggest` all failed.
  - The two `ci:checks` failures on stale `docs/status.md` are also real.
- **Suspects with no failures in the window:**
  - `apps/web/test/decisions-tab.test.tsx` has not failed in these 100 runs.
  - The `servers.test.ts` LAN timeout is not seen. The LAN test was changed in #180 to probe a closed port instead of port 0.
  - `e2e/harness.test.mjs` no longer uses port 9000. It uses `E2E_HARNESS_PORT` or `8900 + pid % 25 * 8`.
  - The earlier `e2e.yml` dispatch runs (2026-10-17 to 11-07) showed `terminal.spec` (7 failures), `updates-desktop`, `security` and `collaborators` (5 each), `webhooks` (4) and `chat-account-switch` (3) as the most frequent. Those runs were developer experiments, including a deliberate `zz-smoke-fail`, so I treat them as weak evidence. 42 of 136 shard jobs failed in that set.

## 4. Per-PR cost (56 PRs merged since 2026-11-16)

| Metric | Value |
|---|---|
| CI runs per PR | 1.96 on average, median 2 (excluding release PR #127, which had 46 runs) |
| Job-minutes per PR | median 117.5, mean 122.6, p90 191 |
| Total job-minutes for the 56 PRs | 7404 |
| Job-minutes per single clean run | about 59 (`checks` 17.6 + 4 shards of 11 to 14.5 + `docker` 1.1 + small jobs) |
| Open to merge, author yeyo11 (23 PRs) | median 1.9 h, max 39 h |
| Open to merge, rubenfgr (30 PRs) | median 205 h, max 258 h (batch review) |
| Open to merge, release bot (4) | median 8 h |
| Open to merge, dependabot (2) | median 34 h |
| PRs with at least one failed non-aggregate job | 38 of 56 |

## 5. Test suite profile

- **Runner:** `tsx --test` with node:test and the TAP reporter, one process per package, with files in parallel inside it. It prints `duration_ms` for every test.
- **Time split.** The "Window" column is first to last output line per package, so core and api overlap in time:

| Package | Tests | Window | Top-level test time (CPU-s) |
|---|---|---|---|
| core | 4706 | 605 s | 1297 |
| api | 860 | 372 s | 723 |
| web | 2290 | 115 s | 44 |
| accounts | not counted | 53 s | 59 |
| mcp | 70 | 40 s | 33 |
| desktop | 194 | 7 s | 15 |
| ui, chat-ui, shared | 55, 168, 314 | 2 to 4 s | about 1 each |

- **Where the time goes:** about 2170 CPU-seconds in total, against a 4-core floor of roughly 540 s. `pnpm test` takes 751 s, about 72% efficiency, and core is the long pole.
- **Slowest tests:** accounts "the CLI canary" 52 s, core "argv and command of a chat…" 25 s, api "authorising a connector…" 21 s, api "a client that disconnects interrupts its chat" 15 s, core "guard program" 15 s.
- **e2e shard balance.** In a 12-run sample, spec seconds per shard were 712, 761, 594 and 595, against a perfect 665. Shard 2 therefore takes 861 s of step time while the others take about 605 s. The mean is about 680 s, so perfect balance would cut the slowest shard by roughly 3 min.
- **`e2e/timings.json` is stale.** It lists 98 specs and 13 running specs are missing from it. `ui-invariants.spec.mjs` is listed at 30 s but takes 145 s, and `overflow.spec.mjs` is absent but takes 132 s. `remote-access`, `updates-desktop` and `decisions` have also drifted by more than 40%.
- **15 slowest e2e specs (median of 12 runs):**

| Spec | Seconds |
|---|---|
| `merge.spec.mjs` | 168 |
| `ui-invariants.spec.mjs` | 145 |
| `overflow.spec.mjs` | 132 |
| `a11y-core.spec.mjs` | 116 |
| `collaborators.spec.mjs` | 93 |
| `shell.spec.mjs` | 90 |
| `motion.spec.mjs` | 88 |
| `reviews.spec.mjs` | 80 |
| `a11y-shell.spec.mjs` | 71 |
| `pages.spec.mjs` | 67 |
| `a11y-team.spec.mjs` | 61 |
| `a11y-projects.spec.mjs` | 58 |
| `agent-messages.spec.mjs` | 47 |
| `assistant.spec.mjs` | 46 |
| `terminal.spec.mjs` | 44 |

  Together they are 22 specs over 30 s, and the 110 specs total 2662 s. The largest single spec (168 s) sets a floor on how finely sharding can balance.
- **Shard-count ceiling.** With real durations, 5 shards would give a max of 533 spec-s, 6 would give 445 and 8 would give 333. A fixed 35 s setup is added to each.

## 6. Quick wins visible in the config

1. **`checks` is fully serial and is the critical path.** Lint, typecheck, `pnpm test`, `ci:checks` and the audit could run as parallel jobs, or at least in parallel. They share nothing but the install.
2. **Split `pnpm test`.** Core (605 s) and api (372 s) dominate. Running core, api and "everything else" as three jobs would bring the unit-test leg down to about core alone. Splitting core's 315 files in two would bring it lower still.
3. **Move the e2e runner's own tests (226 s) off the tail.** It is almost 4 min of the 17.6 and could run in its own job, concurrent with the rest.
4. **Rebalance e2e.**
   - Regenerate `timings.json` from CI logs and add a check that fails when a spec is missing or drifts, so the table cannot go stale again.
   - Splitting the 7 specs over 85 s would help granularity.
   - More shards raise the number of concurrent jobs, which matters during bursts like 12-14.
5. **The audit step runs first and blocks the rest.** It takes 1 s, but a failure stops lint, typecheck and tests from reporting. It caused 15 of 22 `checks` failures, including the red daily run on main for most of the last 3 weeks. A separate or non-blocking job (the daily cron, or `continue-on-error` on PRs) would keep the rest informative. The cost is the loss of the PR-time gate the workflow comments describe.
6. **Docs-only PRs still pay 17.6 min of `checks` plus `docker`.** The skip only covers e2e. A docs-only path could run just `ci:checks`, lint and the docs tests, which read the README and docs.
7. **Small items.**
   - The build is not worth caching or deduplicating. It takes 2 to 3 s, in both `checks` and each shard.
   - The CLI install is 6 s per shard and had one TLS failure, though the current script has `--retry-all-errors`. The failing run's head may predate that flag; I did not confirm it.
   - `docker build` has no layer cache (55 s), which is minor.
   - The tsx and Node compile caches are not persisted across runs. The benefit is untested.
8. **Fork PR approval** (`action_required`) accounts for 43 of the 52 earlier attempts. It adds manual waiting and a second run, not compute.

## Biggest bottlenecks, by minutes saved per PR

Savings are estimates, not measurements. The path to green is the longer of `checks` and e2e, so both must come down together.

| # | Bottleneck | Estimated saving per clean run |
|---|---|---|
| 1 | `checks` serial leg: split `pnpm test` into parallel jobs, move the harness test out, and run typecheck, lint and audit in parallel. Brings `checks` from 17.6 min to about 7 to 9 min | up to about 8 to 10 min wall, but only about 3 min once e2e becomes the limit. Job-minutes about unchanged |
| 2 | e2e shard imbalance and stale `timings.json`: shard 2 is 861 s against about 605 s for the others | about 3 min on the e2e path (to about 11.5 to 12 min) |
| 3 | e2e is capped at about 11 min with 4 shards. 5 to 6 shards, plus splitting the 168 s, 145 s and 132 s specs, gets to about 8 to 9 min | about 2 to 3 min, at a cost of 1 to 2 extra jobs per run |
| 4 | Flake reruns: 9 SHAs reran green with no code change, and 38 of 56 PRs saw at least one failed job. Each rerun costs about 59 job-minutes and 18 min wall. Fixing the top flaky tests removes about 1 rerun in 10 runs | about 1.5 min wall and 6 job-min per PR on average |
| 5 | Docs-only PRs still pay 17.6 min of `checks` | up to about 12 min on those PRs |
| 6 | Audit blocking: fixing the daily red and its 15 failures stops it hiding other failures | no time saved, large reliability gain |

Combined, bottlenecks 1 to 3 would bring wall time to green from about 17.5 min to about 9 to 11 min. The 12-14 queueing cannot be fixed in the config, but more, shorter jobs make it worse.

