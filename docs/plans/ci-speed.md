---
created_at: 2026-12-16T18:30:00Z
updated_at: 2026-12-17T17:30:00Z
tags:
    - plan
    - ci
    - e2e
    - performance
    - flaky
    - agents
---
# Plan: a fast, trustworthy CI

Status: **built** (2026-12-17). Phases 1 to 7 and L1 to L6 are merged; phase 8 was dropped. The
measured result against the budget, what each phase built and what stays open are in the
[Outcome](#outcome); a second round after v0.21.0 met the CI budget. Was: **in progress** (2026-12-16).
Was: **proposed** (2026-12-16). Agents now open most pull requests, and
every one of them waits on CI. The owner wants that wait short, and wants a red run to mean a real
failure. This plan gives the diagnosis with our own numbers, what other teams did and what it cost
them, a time budget, and phases ranked by impact and effort. **The owner picks the phases.** Each
phase is then built in its own pull request.

## 1. Diagnosis: our CI today

The numbers come from two passes on 2026-12-16 over `ci.yml` on `yeyo11/claudio`:

- the last 100 runs (2026-12-06 to 12-16; 107 job sets, about 321 runner jobs);
- the last 300 runs (2026-11-11 to 12-16, 390 job sets), for the percentiles that need more failures
  than 100 runs hold.

The repository is public, so every job runs on a GitHub-hosted standard runner with 4 vCPU and
16 GB ([runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)).
Each claim below names its window.

### 1.1 Shape

| Job | Needs | What it does, in order | Median |
|---|---|---|---|
| `changes` | none | decides whether e2e runs (it does not for docs-only and release-please PRs) | 8 s |
| `checks` | none | install, `pnpm audit`, lint, typecheck, `pnpm test`, `pnpm ci:checks`, **serially** | 17.6 min |
| `docker` | none | builds the image with no layer cache, then a smoke test | 68 s |
| `e2e / plan` | `changes` | emits the shard matrix | 3 s |
| `e2e (k/4)` ×4 | `plan` | install, build, install the Claude CLI, `pnpm e2e` with `E2E_SHARD=k/4` | 11 to 14.5 min |
| `test` | all | the aggregate gate; the only required check | 3 s |

`concurrency` with `cancel-in-progress` per ref is already on. `ci.yml` does not run on pushes to
`main`, only on pull requests, on a daily schedule and on demand. TypeScript is already 7.0 (the
native `tsc`), and the e2e runner does not retry anything. So two levers the research ranks high
(`tsgo`, and "never retry silently") are already in place.

### 1.2 Where the time goes

**The critical path is `checks`, not e2e.** Over 54 successful PR runs with e2e, the critical path
was 1044 s at the median and 1290 s at p90. The slowest e2e shard is 893 s.

| Step of `checks` (successful jobs, n=217, 11-11 to 12-16) | Median | p90 | Starts at |
|---|---|---|---|
| `pnpm test` | 708 s | 901 s | 1.2 min |
| `pnpm ci:checks` (226 s of it is `shards.test.mjs` + `harness.test.mjs`) | 228 s | 265 s | 12.9 min |
| `pnpm typecheck` | 41 s | 55 s | 0.5 min |
| `pnpm lint` | 7 s | 9 s | 0.3 min |
| install, `pnpm audit` | 3 s, 1 s | | |

- **`pnpm test`.** `pnpm test` runs 745 test files in 9 packages, 4 packages at a time. Each package
  is one `tsx --test` process that runs its files in parallel.
  - **core** (315 files, 1297 CPU-s) has a 605 s window and is the long pole.
  - **api** (91 files, 723 CPU-s) has a 372 s window.
  - **web** has 115 s, **accounts** 53 s and **mcp** 40 s. The rest take seconds.
  - In total that is about 2170 CPU-s on 4 cores. The floor is about 540 s, so the step's 751 s runs
    at about 72 % efficiency.
  - The slowest single tests: accounts' CLI canary (52 s), a core argv test (25 s) and an api
    connector test (21 s).
- **e2e.**
  - The split is greedy longest-first over `e2e/timings.json`, but that table is stale. It was last
    touched 2026-11-09, and 14 of 111 specs have no usable timing: 13 are missing and one is 0.0.
    `shards.mjs` weighs each of those at the median, 13.6 s. Yet `overflow.spec` really takes 132 s,
    and `ui-invariants.spec` is listed at 30 s but takes 145 s.
  - So shard 2 takes 861 s, against about 605 s for the others. Perfect balance on 4 shards would be
    about 680 s.
  - The largest spec (`merge.spec`, 168 s) is the floor on how finely the suite can balance. With
    real durations, 5 shards give a max of 533 spec-s, 6 give 445 and 8 give 333, plus about 35 s
    of setup per shard.
- **Docs-only pull requests** skip e2e but save nothing on time to green (p50 17.3 min against 16.9
  for a full run): `checks` sets the wall time either way, and `docker` still runs.

### 1.3 Time to green and time to first red

| Metric (PR runs, attempt 1, 11-11 to 12-16) | n | p50 | p90 | p95 |
|---|---|---|---|---|
| Time to green, one run | 134 | 17.0 min | 20.9 min | 21.6 min |
| Time to first red signal, one run | 36 | 9.7 min | 13.0 min | 14.4 min |

The first red depends on which step fails:

| First failing step | n | Median |
|---|---|---|
| `pnpm audit` | 9 | 0.5 min |
| `docker` build | 5 | 0.6 min |
| `pnpm test` | 9 | 9.9 min |
| an e2e shard | 10 | 12.2 min |
| `ci:checks` (stale `docs/status.md` counts, OpenAPI drift) | 2 | 16.9 min |

A deterministic `docs/status.md` mistake waits **17 minutes** to be reported, only because its step
is last.

Per merged PR (59 merged since 11-16), timed from the first job to the first fully green attempt:

| PRs | n | p50 | p90 |
|---|---|---|---|
| The owner's | 22 | 18.6 min | 39.1 min |
| Those that needed more than one attempt | 11 | 19.6 min | 56.3 min |

A clean run costs about 59 job-minutes, and a merged PR 117 at the median, with 1.96 runs per PR.

### 1.4 Reliability

- **`checks` failed 21 % of the time** (22 of 105 job runs).
  - 15 of those were `pnpm audit`. Because it runs first, a failing audit hid lint, typecheck and
    the tests behind it.
  - The daily run on `main` was red from 12-01 to 12-13, for audit, and is green since 12-14 (the
    overrides in `package.json`).
  - The cause is structural and is still there: the next advisory against any dependency fails
    every open pull request, including ones that did not touch dependencies.
- **e2e shards failed 2.9 % of the time** (10 of 344). 4 of those were one dependabot run that
  really broke the code editor.
- **9 commits failed and then passed on a rerun with no code change.** Those are our flaky
  candidates:

  | Candidate | Failures | How it failed |
  |---|---|---|
  | `e2e/specs/search.spec.mjs` | 2 | "the API finds every hit, loaded or not" |
  | `packages/core/test/workflow-watchdog.test.ts` | 2 | graph end not seen in 90 s |
  | `apps/api/test/accounts.test.ts` | 2 | two different tests (an install default, a PATCH 500) |
  | `packages/core/test/db.test.ts` | 1 | "database is locked" in the two-process migration test |
  | `packages/core/test/live-chat-guards.test.ts` | 1 | the guard did not arm in 15 s |
  | `e2e/specs/accounts-config.spec.mjs` | 1 | a click on a listbox option timed out |
  | `e2e/specs/merge.spec.mjs` | 1 | axe colour contrast on `.toast-title` |
  | Claude CLI install | 1 | `curl` exit 35 (TLS) |

- **External services fail runs too.** On 2026-12-16 two PR runs failed at `docker build`: Docker
  Hub answered `429 Too Many Requests` to the runner's IP when the image fetched its base. Base
  images pulled from a registry without anonymous limits (a mirror, or `ghcr.io` copies) would
  remove that cause. It belongs with phase 4.
- **Fixed waits in `e2e/`.** There are 174 literal `sleep(<ms>)` calls in 61 spec files, 80.6 s in
  all if each runs once. The most common are `sleep(250)` ×49 and `sleep(300)` ×33. Not all are
  wrong (some pace a typing simulation), but each one is a candidate under the rule in
  [e2e-harness-waits.md](e2e-harness-waits.md).

### 1.5 Queueing and fork approvals

- **Queueing** matters only in bursts. The median wait is 2 s. On 2026-12-14 a batch of fork-PR
  runs and reruns made 63 jobs wait more than 10 minutes, and one wait reached 54 minutes.
  - A full PR run starts 8 jobs at once, so three runs side by side reach 20, the Free plan's limit
    of concurrent jobs ([Actions limits](https://docs.github.com/en/actions/reference/limits); 40 on
    Pro).
  - **Every phase that adds jobs makes bursts worse**, so this plan counts jobs.
- **Fork approvals** are not CI time, but they set the time to merge.
  - 30 of the 59 merged PRs came from a fork, and they sat about 8.5 days in `action_required`
    before any job ran.
  - 43 of the 52 earlier attempts in the 100-run window were these approvals.
  - Approval for fork workflows is a security setting on a public repository. It is a decision for
    the owner (§6), not a phase.

## 2. What the industry does

Five research passes (English, Chinese, Russian, Japanese/French/Spanish/German, and the Mercadona
Tech article the owner shared) were read for this plan. The figures are the sources' own. Vendor
figures are marked as vendor figures. "Secondary" means the source was read through a retelling,
not in the original.

### 2.1 The case closest to ours: Mercadona Tech

Mercadona Tech
([LinkedIn, 2026-12-16](https://www.linkedin.com/pulse/cuando-la-ci-se-convirti%C3%B3-en-un-cuello-de-botella-mercadonatech-icqae/))
merges 80 to 180 PRs a week, about 90 % of them written by Claude Code. They took the median from
about 7 to about 3 min, and p95 from about 10 to about 5.

- **What gave the most:** splitting one job into static checks plus tests, removing jobs that only
  aggregated results, and 3 test shards. That took two days.
- **Flakes:** retries went from about 5 % of runs to none. They fixed 13 root causes in about 32
  PRs, with no retries, skips or quarantine. Each cause was reproduced on `main` by forcing its
  trigger (clock, row order, random values) and each fix was proven with a mutation.
  - Sharding alone would have brought new flakes, because changing a test's neighbours is what
    triggered several of them.
- **Fewer runs for nothing:** grouped Dependabot, no CI on changes that do not touch code, and
  125 needless clock freezes removed.
- **Lessons:** measure first (duration, runs per PR, retry rate, time to merge), set a time budget
  and treat going over it as a bug.

### 2.2 Split serial jobs; shard by recorded time

- **Split the serial job, and drop `needs:` edges that only serialise.**
  - Rakus ([JJUG CCC 2026](https://speakerdeck.com/takatty/cutting-ci-time-by-50-percent-with-gradle-and-github-actions-job-splitting-design-and-pitfalls))
    halved test time with a 4-way matrix. Their lint had failed in 1.4 % of 1,856 runs, so tests
    stopped waiting for it.
  - A [Qiita write-up](https://qiita.com/gerrard15/items/aa584d7780810752e367) went from 5m06s to
    3m12s by starting e2e beside `checks` instead of after it (a single run).
  - Linear (secondary,
    [byteiota](https://byteiota.com/ai-coding-broke-linears-ci-4-fixes-that-halved-wait-time/))
    went the other way for tiny checks: it merged 7 small jobs into 2 and saved 11.8 % of its
    runner-minutes. **Split the heavy steps, batch the tiny ones.**
- **Shard by recorded duration, longest first, with a fallback for specs that have no data.**
  - Pinterest ([InfoQ, 2025-12](https://www.infoq.com/news/2025/12/pinterest-ci-build-reduction))
    cut its slowest shard by 55 %.
  - Rakus took its shard spread from 215 s to about 15 s.
  - freee ([2022](https://developers.freee.co.jp/entry/improving-ci-testing-for-next-quality)) went
    from 33.8 min real against 17.0 ideal, to 9.5 against 8.6.
  - VK ([Habr](https://habr.com/ru/companies/vk/articles/961616/)) saved 4 min with longest-first
    ordering.
  - Selectel ([Habr](https://habr.com/ru/articles/765012)) shows what goes wrong with count-based
    shards: they finish at uneven times.
  - Every team that keeps a timing table also has to keep it fresh. Ours went stale in five weeks.
- **Add shards only after per-shard setup is cheap, and stop when efficiency falls.**
  - Linear went from 4 to 8 shards only after cutting setup from 110–140 s to 67–73 s.
  - CyberAgent ([2026-10](https://developers.cyberagent.co.jp/blog/archives/66439/)) measured 92 %
    parallel efficiency at 4 workers and 76 % at 6, and stopped at 4.
  - Uber ([2022](https://www.uber.com/blog/how-we-halved-go-monorepo-ci-build-time)) got less than
    1/50 from 50 shards.

### 2.3 Caches: measure against no cache

- **pnpm.** KDDI ([Qiita, 2026-12-15](https://qiita.com/yuk046/items/d6357c96ccf0ccaec5fa))
  measured a clean pnpm install at 51 s, against 67 s on a cache hit and 208 s on a miss.
  - Linear dropped a 28 s `node_modules` restore for a 7.5 s filtered install.
  - Our install takes 3 s with the store cached, so this is not a lever for us. It is a warning not
    to add caches without measuring them.
- **Task caches pay only where the task is slow.**
  - Mercari's Turborepo remote cache
    ([2026-02](https://engineering.mercari.com/en/blog/entry/20260216-turborepo-remote-cache-accelerating-ci-to-move-fast/))
    took about 30 % off one repo and nothing off another, and has a 10 s cold start.
  - Tencent ([2023](https://cloud.tencent.com/developer/article/2310246)) works through when a
    remote cache is slower than running the task.
  - Our build takes 2–3 s, so there is nothing to cache.

### 2.4 Flaky tests are a process, not retries

- **Fixed waits and front-end races are the usual root cause.**
  - DeNA ([2026-03](https://engineering.dena.com/blog/2026/03/flaky-test-elimination-with-ai/))
    removed 81 of 84 sleeps with coding agents, and CI fell from over 20 min to about 7. Their
    warning: the agent called errors "unrelated" without checking, and kept deferring the real fix.
  - SHE ([Kaigi on Rails 2024](https://speakerdeck.com/hatsu38/yue-9000ge-nozi-dong-tesutono-shi-jian-wo50fen-10fen-niduan-suo-flakytesutowo1-percent-yi-xia-niyi-etahua))
    went from 59 sleeps to 13 and from 50 to 10 min.
  - Doctolib ([On Rails podcast, 2025](https://podcast.rubyonrails.org/2462975/episodes/17891804-florent-beaurain-optimizing-rails-tests-at-doctolib-scale))
    attributes 70–75 % of its e2e flakiness to front-end races, and caps how many e2e tests it has.
- **Big tests are flakier.** At Google, large tests were flaky 14 % of the time against 0.5 % for
  small ones ([2017](https://testing.googleblog.com/2017/04/where-do-our-flaky-tests-come-from.html)).
  Push logic checks down to unit tests (SmartHR,
  [2025](https://speakerdeck.com/qa/zi-dong-tesutonokosutotoxiang-kihe-tutemita): CI success went
  from about 70 % to 95 %+).
- **Detection.**
  - Rerun a suspect 10 times on one commit (an [Alibaba Cloud community case](http://developer.aliyun.com/article/1763677)).
  - Keep a per-test 7-day pass rate. hh.ru ([Habr, 2025](https://habr.com/ru/companies/hh/articles/923964))
    quarantines below 70 %, with a task and an owner, and opens a task only between 85 and 95 %.
  - GitHub ([2020](https://blog.github.com/engineering/engineering-principles/reducing-flaky-builds-by-18x/))
    went from about 1 commit in 11 red from flakiness to 1 in 200 by detecting flakes on retry and
    assigning the top ones.
- **Make retries visible, never silent.**
  - Sansan ([2025](https://buildersbox.corp-sansan.com/entry/2025/01/07/164549)) and Shopify
    ([2019](https://shopify.engineering/unreasonable-effectiveness-test-retries-android-monorepo-case-study))
    turn a pass-on-retry into a warning.
  - 2GIS ([Habr, 2026](https://habr.com/ru/articles/995782)) alerts on every retry on `main`.
- **Quarantine keeps running, has an owner and an expiry, and is left by hand.**
  - Atlassian ([Flakinator](https://www.atlassian.com/blog/atlassian-engineering/taming-test-flakiness-how-we-built-a-scalable-tool-to-detect-and-manage-flaky-tests))
    and PostHog ([2026](https://posthog.com/blog/10k-prs-a-month.md)) keep quarantined tests running
    non-blocking.
  - hh.ru keeps a never-quarantine list for critical tests, and 2GIS tracks time in quarantine as a
    metric.
  - Uber ([2024](https://www.uber.com/gb/en/blog/flaky-tests-overhaul/)) warns that quarantine
    without ownership becomes a graveyard.

### 2.5 Do less, safely

- **Skip by path with *skip* conditions,** so an unknown file runs everything, and say on the PR
  what was skipped (freee). An earlier skip bug at freee caused a production incident.
- **Affected-only tests.**
  - Cian ([Habr, 2025](https://habr.com/ru/post/958558)) halved unit-test time by mapping the diff
    to modules and their dependents. That is `pnpm --filter "...[origin/main]"` in our terms.
  - Shopify ([2020](https://shopify.engineering/spark-joy-by-running-fewer-tests)) kept 99.94 %
    recall with a call-graph map, and still runs the full suite on every deploy.
- **Selection has costs.**
  - Anthropic
    ([2026-09](https://claude.com/blog/agentic-coding-is-straining-ci-heres-how-we-scaled-test-impact-analysis-at-anthropic)):
    CI jobs grew 25× in six months. Their selection service became the bottleneck and went stale,
    and ended up mostly picking already-flaky tests.
  - Moab (secondary, [Ecosistema Startup](https://ecosistemastartup.com/?p=137919)) refuses diff
    selection on risk grounds and still keeps median CI under 1 min.
  - The choice depends on what a missed regression costs.

### 2.6 Agent-era load: two-step CI and merge queues

- Mergify ([2026-07](https://mergify.com/blog/merge-queues-and-ai-coding-agents), vendor, no
  numbers) proposes two steps: cheap checks on every push, and the heavy suite only when the PR is
  ready or in a merge queue.
- SmartHR runs e2e after merge, not on every branch push.
- **A merge queue amplifies flakiness**, because one failure restarts every run behind it. Samsara
  ([blog](https://www.samsara.com/ca/blog/improving-ci-cd-with-a-focus-on-developer-velocity)) fixed
  flakes first.
- Uber ([2025](https://www.uber.com/blog/slashing-ci-costs-at-uber)) cut builds per change by half
  with speculative queues, at a compute cost that grows with queue depth.
- Hooks that run CI's checks before push take load off CI (CircleCI,
  [2026](https://circleci.com/blog/test-hooks-ai-development), vendor). We already have this: the
  pre-push hook runs `test` and `ci-checks` through Sluice.

### 2.7 Toolchain and hardware

- **TypeScript 7** ([announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/))
  is 7.7–11.9× faster on full builds, and Linear reported -73 % on typecheck. We are already on it:
  our typecheck is 41 s.
- **Oxlint** took 55–68 % off lint at Linear. Our lint is 7 s, so it is not worth it.
- **Third-party runners** claim 2–3× (Depot, Blacksmith; vendor figures). Linear measured 34 %.
  - Shopify ([2021](https://shopify.engineering/faster-shopify-ci)) and Tinybird
    ([2023](https://www.tinybird.co/blog/better-ci-pipeline-with-data)) found that overhead and
    contention mattered more than raw speed.
  - Shopify capped the extra cost at +10 % and got its speed from removing overhead.

### 2.8 Per community

| Community | What sets it apart |
|---|---|
| English | Measurement and merge queues at scale (Shopify, Uber, GitHub, Atlassian). Retry-to-detect with an owner for the top flakes. Vendor claims are plentiful and unmeasured. |
| Chinese | "Precise testing" (精准测试) as a named discipline: coverage maps plus call graphs (ByteDance SmartEye, about 40 % less time). Incremental coverage as a gate. Brute-force parallelism before selection. A quarantine state machine with expiry and escalation. |
| Russian | Process rigour on flakes: statistical thresholds, SLAs, never-quarantine lists, no automatic exit (hh.ru, 2GIS). In-house per-test selection (T-Bank, Cian). Dashboards and an on-call rotation for CI (Avito). |
| Japanese | Cost-aware sharding with a stopping point (CyberAgent, Offers). Evidence against caches (KDDI). Skip conditions rather than run conditions (freee). Agents used to remove sleeps (DeNA). |
| French, Spanish, German | Doctolib: scored flakiness, e2e growth capped. Moab: sub-minute CI with no diff selection, on risk grounds. German sources were too thin to rank. |

## 3. Risks and known pitfalls

1. **More jobs, more queueing.** A full run starts 8 concurrent jobs today against a likely limit of
   20. Each job added to the split or the shards brings the next burst closer.
   - Mitigation: count jobs in every phase, merge tiny jobs (`changes` and `e2e / plan` become one;
     `docker` and audit join the static job), and keep a full run at 12 jobs at most.
2. **Setup per job eats the gain.** Every job pays about 20–35 s of checkout, pnpm, Node and
   install, and a shard also pays build and the CLI install. Splitting a 41 s step into its own job
   saves nothing.
3. **Splitting can expose hidden coupling.**
   - Core's files run in parallel in one process today. Two jobs change which files run side by
     side, which is how Mercadona's sharding surfaced new flakes. `db.test.ts` "database is locked"
     is that kind of test.
   - A new red after a split has to be treated as a real finding, not rerun.
4. **The required check stays `test`.** Branch protection names it, and a skipped required check
   would let a PR merge. A new job must join `test`'s `needs`, and `test` must still fail when any of
   them fails.
5. **Local gates must keep matching CI.** `scripts/ci-checks.mjs` is the one list that both the
   pre-push gate and CI run. A split must keep that single list (for example, a `--step` argument),
   not copy the steps into YAML.
6. **Timing tables go stale.** This is the cause of today's shard imbalance. Any timing-based split
   needs a check or an automatic refresh, or it decays again.
7. **Skipping by path can let a regression through.**
   - Tests read `README.md` and `docs/` (the REST route table, `docs/status.md`), so "docs only"
     does not mean "no tests".
   - `ci.yml` does not run on `main` after a merge; only the daily run is a safety net. Anything we
     skip on a PR is unchecked for up to a day.
8. **Quarantine becomes a graveyard** without an owner, an expiry and a metric. Retries hide flakes
   unless the pass-on-retry is reported.
9. **Agents defer root fixes** (DeNA). An agent told to "fix a flaky test" tends to lengthen a wait
   or weaken an assertion. [e2e-harness-waits.md](e2e-harness-waits.md) already forbids both.
10. **Workflow changes are proven only by a CI run.** Every phase's PR has to be read on its own run,
    and the numbers re-measured afterwards, not assumed.
11. **Taking `pnpm audit` off the PR path** loses the PR-time gate that `ci.yml` describes. A new
    advisory would then surface on the daily run, not on the next PR.

## 4. Time budget

Mercadona's rule is that going over budget is a bug. These targets are for PR runs (attempt 1, with
the 12-14 burst excluded), measured as in §1.3.

| Metric | Today | Target (owner, 2026-12-16) |
|---|---|---|
| Time to green, p50 | 17.0 min | **≤ 8 min** |
| Time to green, p95 | 21.6 min | **≤ 10 min** |
| Time to first red, p50 | 9.7 min | **≤ 4 min** |
| Time to first red, p95 | 14.4 min | **≤ 9 min** |
| First red from static checks (lint, typecheck, OpenAPI, `docs/status.md`) | 0.5–17 min | **≤ 2 min** |
| Docs-only PR, time to green | 17.3 min | **≤ 3 min** |
| Owner's PR, first job to green, p50 / p90 | 18.6 / 39 min | **≤ 9 / ≤ 16 min** |
| Runs that failed and then passed with no code change | 9 in 100 | **≤ 2 in 100** |
| Job-minutes per clean run | about 59 | **≤ 70** |
| Jobs started by one full run | 8 | **≤ 12** |

How the targets were reached:

- **`checks` split (phase 2).** The leg becomes as long as its slowest piece:
  - core alone on 4 cores is about 1297 CPU-s / 4 ≈ 5.5 min, plus setup. Split in two, about 3.5;
  - api alone is about 3–3.5 min;
  - the e2e runner's own tests take about 4.3 min;
  - the static checks take about 1.5 min.

  So the leg is about 5–6 min.
- **e2e rebalanced on 6 shards (phase 3).** About 445 spec-s per shard, plus about 1.5 min of
  setup, build and CLI, gives about 9 min.
- **Time to green** is the longer of the two legs plus the gate, so about 9–10 min after phases 2
  and 3. The owner's target of 8 min needs about 1.5–2 min more, and it has to come from the e2e
  leg without breaking the 12-job ceiling:
  - cut each shard's setup (about 1.5 min of install, build and CLI install today): build once and
    hand the bundle to the shards, cache the CLI download by its pinned installer hash;
  - split the specs that set the balance floor (`merge` 168 s, `ui-invariants` 145 s, `overflow`
    132 s), so 6 shards can sit near the 445 s mean;
  - trim the fixed waits in the slowest specs (phase 4) and the slowest unit tests (phase 6).

  If those miss, the next lever is 7 shards (13 jobs), decided with phase 1's numbers.

## 5. Phases, ranked

Ranked by impact over effort. Every phase states how we will know it paid off, measured with
phase 1's script over at least 30 PR runs after it lands, against the baseline in §1.

| # | Phase | Impact | Effort | Jobs per full run |
|---|---|---|---|---|
| 1 | Measure: a script for the budget's numbers | enables the rest | low | — |
| 2 | Split `checks`; audit off the critical path | **−7 to −8 min** to green; first red ≤ 2 min for static checks | low–medium | 8 → 10 (12 with phase 3) |
| 3 | Rebalance e2e: fresh timings that cannot go stale, 6 shards | −3 to −4 min once phase 2 is in | low–medium | +2 shards |
| 4 | Flakes at their root, plus a visible flake ledger | about −1 rerun in 10 runs; red means red | medium, ongoing | 0 (+1 non-blocking if quarantine is used) |
| 5 | Docs-only path | −12 min on docs PRs | low | fewer on docs PRs |
| 6 | Trim the slow unit tests and fixed e2e waits | −1 to −2 min | medium | 0 |
| 7 | Two-step CI for drafts, then a merge queue | fewer full runs per PR | medium | fewer per PR |
| 8 | Faster runners | unknown; vendor claims 2–3× | low effort, costs money | 0 |

### Phase 1. Measure (do first, small)

- **What.** `scripts/ci-stats.mjs` reads `gh api` and prints the table in §4: time to green, time to
  first red by step, reruns with no code change, failures per test and spec, queue wait, and jobs
  per run. It works over a window of runs or since a date.
  - A weekly scheduled job prints the same table to the run summary. It is non-blocking and costs
    one job a week.
- **Why first.** Every source that improved CI measured before and after (Shopify, Tinybird, Avito,
  Mercadona). Today's numbers came from one-off scripts that this plan cannot rerun.
- **Paid off when** the script reproduces §1.3 within 5 % on the same window, and every later phase
  quotes it.

### Phase 2. Split `checks`, and take audit off the critical path (the biggest win)

- **What.** Replace the serial `checks` job with parallel jobs, all in `test`'s `needs`:
  - `static`: install, lint, typecheck, then the `ci-checks.mjs` steps that are not the runner's
    tests (OpenAPI drift, `docs/status.md`, build), then the audit step and the `docker` image
    build and smoke test, which today is a job of its own. About 2.5 min.
  - `unit-core`, in 2 parts split by recorded duration, the same way as the e2e shards.
  - `unit-api`.
  - `unit-rest`: web, accounts, mcp, desktop, ui, chat-ui, shared and the fake-CLI tests, then the
    e2e runner's own tests (`shards.test.mjs`, `harness.test.mjs`). About 2 + 3.8 min.

  Merge `changes` and `e2e / plan` into one job. A full run with phase 3's 6 shards then starts 12
  jobs (1 + 1 + 2 + 1 + 1 + 6) plus the `test` gate, against 8 today. The tiny steps stay batched,
  as Linear did, so that the split does not buy speed with queueing.
- **`pnpm audit`.**
  - It becomes its own step in `static`, after the checks it used to hide.
  - On a PR it blocks only when the PR changes `package.json` or `pnpm-lock.yaml`, which is when the
    PR can cause an advisory. Otherwise it reports but does not fail `test`.
  - The daily run on `main` keeps it blocking, so the one-day ceiling stays.
  - This keeps the gate for the PRs that can introduce an advisory, and stops an unrelated advisory
    from turning every open PR red and hiding its real results.
- **`ci-checks.mjs`** stays the single list. It gains a way to run one step or a group, so the
  pre-push gate still runs all of it.
- **Paid off when:**
  - the `checks` leg's p50 is ≤ 6 min;
  - a static failure reports in ≤ 2 min;
  - time to green p50 ≤ 12 min (e2e becomes the limit);
  - job-minutes per clean run ≤ 70;
  - no new flaky test appears over 30 runs, and any that does goes to phase 4.

### Phase 3. Rebalance e2e, and keep it balanced

- **What.**
  - Have the runner write each spec's measured seconds as an artifact.
  - A script folds the median of recent CI runs into `e2e/timings.json`.
  - `ci-checks` fails when a spec is missing from the table (no more median fallback in silence).
  - Then go to 6 shards. This needs raising the `1 to 4` cap in `e2e.yml`.
  - Split the specs that set the balance floor (`merge` 168 s, `ui-invariants` 145 s, `overflow`
    132 s) along their existing sections.
  - Cut per-shard setup: build once and hand the bundle to the shards, and cache the Claude CLI
    download keyed by the installer hash `docker/Dockerfile` pins.
- **Paid off when:**
  - the slowest shard's p50 is ≤ 8 min and its spread to the fastest is ≤ 60 s;
  - no spec is missing from the table;
  - time to green p50 is ≤ 8 min with phase 2.

### Phase 4. Flakes at their root, and a ledger that shows them

- **What.**
  - Fix the 8 candidates in §1.4, one PR each, the way Mercadona did:
    1. reproduce on `main` by forcing the trigger (load, order, clock);
    2. fix the cause;
    3. prove the fix by running the test 20 times under load, or by mutating the code under test.
  - Then work through the 174 fixed sleeps, worst files first (`chat-audit-delivery`, `accounts`,
    `merge`).
  - Keep "no automatic retries". Phase 1's script reports every rerun that went green with no code
    change as a flake event, so a silent rerun shows up in the weekly table.
  - A quarantine lane is the owner's choice (§6). If we have one:
    - the spec keeps running in a non-blocking job;
    - it has an owner and an issue, and expires after 14 days;
    - it is left by hand only;
    - a never-quarantine list protects the critical paths (sign-in, chat, permissions).
- **Paid off when** reruns with no code change are ≤ 2 in 100 runs over 4 weeks, and none of the 8
  candidates fails again in that window.

### Phase 5. A docs-only path

- **What.** When only `docs/` or `*.md` change, run a short check and nothing else:
  - lint;
  - `ci-checks.mjs` without the build and the runner's tests;
  - the tests that read documentation, found by grepping for the files they open and listed
    explicitly.

  Skip the rest of the unit tests, e2e and the `docker` step, and say on the run summary what was skipped.
  The rule is written as a *skip* condition, so an unknown path runs everything (freee).
- **Paid off when** docs-only PRs reach green in ≤ 3 min, and no docs-only PR breaks the daily run
  on `main` over 4 weeks.
- **Affected-only unit tests** (`pnpm --filter "...[origin/main]"`) belong here too, but this plan
  does not propose them yet.
  - Most changes touch `core` or `shared`, which fan out to nearly everything.
  - With no post-merge run, a miss stays hidden for up to a day.
  - Revisit after phase 2, if `unit-rest` turns out to matter.

### Phase 6. Trim the slow tests

- **What.**
  - Profile the 20 slowest unit tests (the CLI canary at 52 s, the core argv test at 25 s, the api
    connector test at 21 s), plus core's per-file setup. Cut their real waits the way
    [e2e-harness-waits.md](e2e-harness-waits.md) does, and move what does not need a process or a
    browser down a level.
  - Try tsx/Node compile caching in CI only if a measurement says it helps.
- **Paid off when** the `unit-core` and `unit-api` jobs' p50 drop by ≥ 20 %.

### Phase 7. Two-step CI for agent PRs, then a merge queue (later, conditional)

- **What.**
  - Draft PRs run only the static and unit jobs; e2e runs when a PR is marked ready
    (`ready_for_review`) or on demand.
  - A merge queue (`merge_group`) comes only once phase 4 has rerun rates low. A queue multiplies
    flakes (Samsara).
- **Why later.** Phases 2–3 make the full run cheap enough that two steps may not pay. Measure runs
  per PR first.
- **Paid off when** full runs per merged PR fall from about 2 to about 1.2 without a rise in
  breakages on the daily run.

### Phase 8. Faster runners (dropped)

GitHub's larger runners and third-party runners cost money on a repository whose standard runners
are free, and the speed claims are vendors' own. **The owner dropped this phase on 2026-12-16:** the
budget has to be met on the free standard runners.

## 6. Decisions (owner, 2026-12-16)

1. **Phases.** All of 1 to 7, in the order 1, then 2 and 3, with 5 alongside, then 4, 6 and 7. Phase 8
   (paid runners) is dropped.
2. **Audit on PRs.** It blocks a PR only when the PR changes `package.json` or `pnpm-lock.yaml`;
   otherwise it reports without failing `test`. The daily run on `main` keeps it blocking.
3. **Quarantine.** None. Flaky tests are fixed at their cause (phase 4); a quarantine lane is
   reconsidered only if reruns stay above 2 in 100 runs.
4. **Fork PRs.** The regular contributor opens pull requests from branches in this repository
   instead of a fork, so CI starts without an approval. That is a repository setting the owner
   changes; nothing in the workflows changes for it.
5. **Budget.** The stretch figures are the target: time to green p50 ≤ 8 min and p95 ≤ 10 min, time
   to first red p50 ≤ 4 min (§4).
6. **The local flow** (2026-12-16) is part of this plan (§7). Phases L1 to L6 are chosen, and Sluice
   finishes a gate whose last waiter left (`last_subscriber_gone = "finish"`, user config).

## 7. The local flow: several agents verifying on one machine

The owner's complaint is that development with several agents on one machine has its own
bottleneck. Sluice already keeps the machine from collapsing, and the pain is the wait for
`verify`.

### 7.1 Diagnosis

The data comes from Sluice's own records (`~/.local/state/sluice/sluice.db`, the daemon log and the
job logs), read-only:

- 2026-12-16, 18:58 to 22:01;
- 88 jobs and 90 requests from 7 worktrees;
- one afternoon, so the figures diagnose but are not a statistical baseline;
- 16 threads and 22 GB on this machine.

| Gate | n | Duration p50 / p90 | Queue wait p50 / p90 / max | Cache hits |
|---|---|---|---|---|
| lint | 16 | 11 / 15 s | 0 / 0 / 0 s | 1 |
| typecheck | 13 | 29 / 33 s | 0 / 0 / 34 s | 1 |
| **test** | 16 | **388 / 442 s** | 0 / 182 / 385 s | 0 |
| ci-checks | 14 | 300 / 341 s | 0 / 0 / 6 s | 0 |
| e2e (mostly with prefixes) | 29 | 96 / 219 s | 0 / 134 / 223 s | 0 |

- **A `verify` without e2e took 374 s at p50, 620 s at p90 and 829 s at most** (n=17). `test` was
  the gate it waited on in 14 of the 17.
- **`test` runs the packages one after another.** `npm_config_workspace_concurrency=1` makes the
  sum about 383 s:

  | Package | Seconds |
  |---|---|
  | core | 128 |
  | api | 82 |
  | accounts | 61 |
  | mcp | 41 |
  | web | 36 |
  | fake-CLI | 25 |
  | the rest | under 10 |

- **97 % of `ci-checks` is the e2e runner's own tests** (`harness.test.mjs`, `shards.test.mjs`, p50
  293 s), whatever the change.
- **The queue waits on memory, not CPU.** Waits split 63 % memory and 37 % CPU pressure, and never
  on budget units. `test` asks for 6.7 GiB learned, so it waits whenever an e2e run and other gates
  hold memory. In 25 minutes with jobs queued, the CPU sat idle for 10.5.
- **The cache almost never hits:** 2 of 90 requests. Every `verify` brings a new tree, and every
  key covers the whole tree.
- **Waste:**

  | What | Runs | Gate seconds |
  |---|---|---|
  | `test` on trees whose change touched no package (docs, scripts, `.github`, `e2e/`) | 5 | 2157, 40 % of `test` |
  | The runner's tests when `e2e/` did not change | about 9 | about 2600 |
  | `test` on intermediate commits that were never pushed | 4 | about 1420 |
  | Gates cancelled when their last waiter left, asked for again 90 s later | 3 | 1917 |

  There were 16 runs of `test` for 9 pushes: agents ran `test` and `ci-checks` on every commit
  (14 of 17 `verify` calls), not once before the push.
- **This clone had no git hooks.** `core.hooksPath` was not set, so 3 of the day's 9 pushes reached
  CI with no Sluice pass at all, against the rule that nothing reaches CI untested. It is set now
  (L1).
- **Two findings for Sluice itself:**
  - `cpu_ms` reads 0 for every job of daemon 0.12.2, so learned weights fall to their floor;
  - an e2e run with prefixes is a new command each time, so it never inherits a learned weight.

  Tuning weights in `.sluice.toml` would change nothing until both are fixed.

### 7.2 Budget

| Metric | 2026-12-16 | Target |
|---|---|---|
| `verify` without e2e, p50 / p90 | 374 / 620 s | **≤ 150 / ≤ 300 s** |
| A commit's verify (lint, typecheck) | the full set | **≤ 60 s** |
| Runs of `test` per pushed tree | 16 / 9 = 1.8 | **≤ 1.2** |
| Cache hit rate of `test` gates | 0 % | **≥ 30 %** |
| Pushes with no Sluice pass | 3 of 9 | **0** |

### 7.3 Phases (all chosen, 2026-12-16)

| # | Phase | Effort | Measured by |
|---|---|---|---|
| L1 | **Hooks on in every clone** (`git config core.hooksPath .githooks`, already in [development.md](../development.md)). Done on this machine 2026-12-16. Next: a start-up check, so a clone without them is told. | minutes | requests with `via='hook'` > 0; every pushed tree has a `test` and `ci-checks` pass |
| L2 | **Commit light, push complete.** A commit verifies lint and typecheck; `test` and `ci-checks` run once, before the push, which the pre-push hook already enforces. CLAUDE.md, CONTRIBUTING and the `developer` and `qa` agents say so. | low | runs of `test` per pushed tree; `test` on trees never pushed → 0 |
| L3 | **The runner's tests become a gate of their own** that runs only when `e2e/`, `scripts/ci-checks.mjs` or the lockfile changes, built on `ci-checks.mjs --only` (#231). `ci-checks` falls from about 300 s to about 15 s. The trade-off the owner accepted: a change to how api or core boot no longer reruns them locally. CI's `static` job and any e2e spec still do. | low | cache hits of the new gate; runner-test failures in CI after a local pass → 0 |
| L4 | **`test` skips trees that change only documentation and tooling**, through `paths_ignore` (an exclusion list, so an unknown file still runs it). It ignores `.github`, `.claude`, `docs/` except what tests read (`docs/rest-api.md`, `docs/design-system/`), and the root's `*.md`. First, the test that reads a file under `docs/plans/` gets a fixture. | low | cache hits of `test`; unit failures in CI after a local hit → 0 |
| L5 | **`test` split into gates per package or part**, reusing `scripts/unit-tests.mjs` (#231): core 1/2 and 2/2, api, accounts, mcp, web (with ui, chat-ui and shared), and the rest. Each gate's `paths` is its package plus what it depends on, with a fixed test concurrency, so its memory and weight are real. From about 400 s in series to about 130–170 s, and a change to one package no longer reruns the others. The pre-push hook lists them all. Risk: hidden coupling between test files, as in phase 2. | medium | `verify` p50 and p90; memory wait of the `test-*` gates; flake rate |
| L6 | **Cache keys that cannot reuse a stale pass:** `key_files = ["node_modules/.modules.yaml"]` and `key_env = ["NODE_OPTIONS", "NODE_ENV"]` on every gate (`sluice doctor` warns about both). | minutes | `sluice doctor` clean |

**Not proposed: `pnpm --filter "...[origin/main]"` locally.** The verdict would depend on a ref that
is not in the cache key, so a pass could go stale. The graph also fans out: a change to accounts or
core reaches about 320 of the 383 s. L4 and L5 give the same saving with correct keys, and CI keeps
the full suite.

## Outcome

Built on 2026-12-16 and 17, one pull request per phase or fix, every one green on CI and up to date
with `main` when merged.

### What each phase built

| Phase | What landed | Pull requests |
|---|---|---|
| 1 · Measure | `scripts/ci-stats.mjs` and the weekly `CI figures` workflow ([ci-stats.md](../ci-stats.md)); with this Outcome, a job its own timeout killed counts as red | #232, and the pull request of this Outcome |
| 2 · Split `checks` | `static` and four unit jobs side by side, the core split by recorded time; `pnpm audit` blocks a PR only when it changes dependencies | #231 |
| 3 · Balance e2e | 6 shards from recorded per-spec timings, timings artifacts on every shard, a check that fails on a spec missing from the table, a refresh script | #233, #258 |
| 4 · Flakes at their root | 13 causes fixed at the source, 7 of them bugs in the product (an account's removal, the accounts file still being written at shutdown, a chat's last save lost after `stopAll`, a parked chat's first message lost at a restart, a transcript missed while a listing reads it, a joiner that never syncs with the owner, an eval sample retried in a tight loop); 18 fixed sleeps turned into waits, the base image off Docker Hub, a cold Chrome start given room, and a watchdog so a hung shard fails by name with its log | #234, #235, #237, #238, #240, #242, #246, #249, #253, #255, #256, #259, #261, #262, #263 |
| 5 · Docs-only path | a pull request that changes only documentation runs the checks that read it, in under a minute | #250 |
| 6 · Slow tests | the slowest unit tests cut at the cause (the CLI canary 58→19 s, an mcp test 30→1.5 s, a connector test 21→1 s…), V8's compile cache for test processes | #245 |
| 7 · Drafts and merge queue | drafts skip the e2e shards until marked ready; the `merge_group` trigger is in place, the queue itself is not switched on | #250 |
| L1–L6 · Local flow | hooks pointed at by `pnpm install`, commit light and push complete, the e2e runner's tests as their own gate, test gates that skip docs-only trees, `test` split per package, cache keys that cannot reuse a stale pass | #252 |

The flake ledger with every cause, reproduction and proof is
[ci-flaky-tests-2026-12.md](ci-flaky-tests-2026-12.md).

### Measured against the budget (§4)

Window: from #258's merge (2026-12-17 05:43 UTC) to 10:30 UTC: 10 runs of `ci.yml` started by hand
on `main` (one after another, since the concurrency group cancels a run on the same ref) and the 6
pull-request runs of that time, measured with `scripts/ci-stats.mjs`' own definitions. A run started
by hand runs everything, as a code pull request does. Before: §1.3 (2026-11-11 to 12-16).

| Metric | Before | After | n | Target | |
|---|---|---|---|---|---|
| Time to green with e2e, p50 | 17.0 min | **9.0 min** | 11 | ≤ 8 | missed by 1 min |
| Time to green with e2e, p95 | 21.6 min | **9.4 min** | 11 | ≤ 10 | met |
| Docs-only pull request, time to green, p50 | 17.3 min | **0.6 min** | 3 | ≤ 3 | met |
| Time to first red, p50 | 9.7 min | **3.2 min** | 2 | ≤ 4 | met, on two reds |
| Time to first red, p95 | 14.4 min | **25.1 min** | 2 | ≤ 9 | missed: the hung shard |
| First red from static checks | 0.5–17 min | about 0.5 min | | ≤ 2 | met |
| Runs red with no change of code | 9 in 100 | **2 in 10** started by hand | 10 | ≤ 2 in 100 | not shown yet (both causes fixed since) |
| Jobs started by a full run | 8 | 12 | 16 | ≤ 12 | met |
| Job-minutes per clean run with e2e | about 59 | 70.6 | 11 | ≤ 70 | at the limit |

- **The two red runs.** Run 49997361103 failed at 3.2 minutes on `collab-sync.test.ts`, a real bug
  in the collaboration service (a joiner left without the owner's address), fixed in #262. Run
  49989813113 hung in e2e shard 1 of 6 until the job's 20-minute limit; `ci-stats` now counts such a
  job as red (this Outcome's change to the script), so it is in the figures above at 25.1 minutes. Its cause was not found: no log
  survived and it did not come back in about 30 runs of the same split. #263 makes the next one stop
  at 16 minutes and name its phase, with the shard's log uploaded.
- **Why the median misses 8 minutes.** The critical path is the slowest e2e shard: about 465 s of
  specs plus about 70 s of checkout, install, build and CLI install. The unit jobs end by about
  6 minutes. Reaching 8 needs either a seventh shard (13 jobs, above the 12-job ceiling of §3) or
  about a minute less of per-shard setup (one build handed to the shards, a lighter install).

### Phase 6's target: the unit jobs

Phase 6 was to take 20 % off the p50 of `unit-core` and `unit-api`. It did not. Job wall time on CI,
successful runs, before #245 (2026-12-16 22:33 to 12-17 02:10 UTC) and after it (12-17 03:00 to
10:30 UTC):

| Job | Before | After | n | Change |
|---|---|---|---|---|
| `unit-core`, each part, p50 | 3.87 min | 3.63 min | 38 / 52 | −6 % |
| `unit-api`, p50 | 4.05 min | 4.83 min | 19 / 26 | +19 % |

- **Why.** The tests #245 cut were the slowest single tests, about 35 file-seconds of the core's
  roughly 1,120, and one long pole of the API. The rest of the time is spread over 318 core files and
  91 API files, each paying about 0.6 s of setup outside its tests, and the core's remaining slow
  tests wait on real resets of several seconds. The same day added tests to both packages (#256,
  #259, #261, #262), and a 4-vCPU runner varies a lot between runs (the API job ran 190 to 300 s on
  one tree). So the cuts are real per test (the CLI canary 58→19 s, an mcp test 30→1.5 s, a
  connector test 21→1 s) but do not move the jobs' median.
- **Next step.** Inject a clock into the account rotation, so the core's rotation and orchestrator
  tests stop waiting on real resets; then profile the API's slowest files the same way. Measure with
  the same two windows.

### The local flow (§7.2)

From Sluice's records on this machine (2026-12-16 18:58 to 2026-12-17 08:30), with several agents
and another session's orchestration verifying at once:

| Metric | Before | After | n | Target | |
|---|---|---|---|---|---|
| `verify` of a whole tree without e2e, p50 / p90 | 466 / 1,020 s | **430 / 657 s** | 26 / 23 | ≤ 150 / ≤ 300 s | missed |
| A commit's verify (lint, typecheck), p50 | the full set | about 45 s | 77 / 73 | ≤ 60 s | met |
| `ci-checks` gate, p50 | about 300 s | 19 s | 66 | | |
| Pushes with no Sluice pass | 3 of 9 | 0: the hooks refuse them | | 0 | met |

- **Why the whole-tree figure misses.** Almost every tree measured after #252 was a merge of `main`
  into a branch, which changes nearly every package and so reruns every test gate, `e2e-runner`
  (about 340 s) included. The gain of the split shows on small changes, where the untouched packages
  are cache hits, and those were rare in the window. Cache hits create no job rows, so this window
  cannot show their rate.
- **Next step.** Measure a week of ordinary commits before tuning further. The long poles are
  `e2e-runner` and the core's two parts (about 200 s each). Sluice's learned weights are wrong for
  every gate that goes through pnpm, because pnpm starts the work in a new process group
  ([josegarridodigio/sluice#12](https://github.com/josegarridodigio/sluice/issues/12)).

### Second round: closing the misses (2026-12-17, after v0.21.0)

The owner did not accept the misses above, so three more changes went in:

- **#274.** Each CI e2e job runs its shard as two parts side by side, with a server, a Chrome and a
  watchdog each. The job count stays at 12. A hang is now bounded by recorded times: a spec gets
  three times its recorded seconds (at least 60 s), a part gets 1.3 times its predicted seconds plus
  60 s (at most 420 s), and the step and job limits fall to 9 and 11 minutes.
- **#275.** Locally, `e2e-runner` spreads the harness tests over four processes, core and web run
  more files at a time, and the gates' weights are their measured CPU.
- **Sluice 0.13.0** fixed sluice#12, so the gates that go through pnpm are measured and weighed
  correctly.

The premise of "cut the ~70 s of shard setup" did not hold: measured over 48 shard jobs, the setup
before the e2e step was about 29 s, and the e2e step itself 466 s. The lever was running each
shard's specs two at a time.

**CI, measured the same way as above.** Window: from #274's merge (2026-12-17 14:37 UTC), 10 runs of
`ci.yml` started by hand on `main` one after another, plus the one pull-request run of that time.

| Metric | First round | Second round | n | Target | |
|---|---|---|---|---|---|
| Time to green with e2e, p50 | 9.0 min | **7.5 min** | 11 | ≤ 8 | met |
| Time to green with e2e, p95 | 9.4 min | **8.9 min** | 11 | ≤ 10 | met |
| e2e step per shard job, p50 | 466 s | **256 s** | 60 jobs | | |
| Last e2e shard's end from the first job's start, p50 | 8.90 min | **5.38 min** | 10 | | |
| Job-minutes per clean run with e2e, p50 | 70.6 | **51.5** | 11 | ≤ 70 | met |
| Red runs among those started by hand | 2 in 10 | **0 in 10** | 10 | | |
| Time to first red, p95 | 25.1 min | **no red run to measure**; bound 8.0 min | 0 | ≤ 9 | met by bound |

- **First red.** With no red run in the window, the figure is the bound #274 enforces, not a sample.
  - A hung e2e part fails by name within about 8.0 minutes of the run's first job in the worst case
    for the current timings table (7.7 at the median setup). A unit test in `e2e/shards.test.mjs`
    fails if the worst part plus the watchdog's margin goes over 435 s.
  - A failing unit test reports when its job ends, by about 5 minutes. A static check reports in
    under 2.
  - A job its own timeout kills is counted as red by `ci-stats` (#264), and a part the watchdog stops
    exits 1, so it is red too.
- **The critical path is now `static`**, ending at about 7.4 minutes: the image build (58 s), then
  the e2e runner's own tests (273 s). The e2e shards end at about 5.4.

**Local, a whole-tree `verify` of all eleven pre-push gates from cold.** Measured by #275 on one tree,
three times each, with a different trivial change in `scripts/ci-checks.mjs` so that every gate
reran:

| | Before #275 | After #275 | n | Target | |
|---|---|---|---|---|---|
| Wall time, p50 | 437 s | **262 s** | 3 | ≤ 150 s | missed |
| Wall time, highest of the three | 569 s | **275 s** | 3 | ≤ 300 s (p90) | met |
| `e2e-runner` | 360–391 s | 90–185 s | 3 | | |
| The core's parts | 134–262 s | 64–155 s | 3 | | |

- **Why 150 s is out of reach in this scope.** A cold tree costs about 3,400 CPU-seconds, which is
  at least 215 s on this machine's 16 threads even when it runs nothing else. Ordering the gates
  differently cannot beat that.
- **What a warm tree costs.** A merge from `main` that touched only release files verified in 30 s,
  with every test gate a cache hit.
- **Next step.** Cut CPU per test file, starting with the API, at about 10 CPU-seconds a file
  (importing its app costs only 1.3). Measure where it goes (server start, git, the fake CLI), then
  share one server per file and a git fixture, or run without isolation where no global state is
  touched. Expected: 300 to 600 CPU-seconds less, 20 to 40 s of wall time, for a few days of work and
  some flake risk.

### What stays open

- **Re-measure at 30 or more pull-request runs** with `node scripts/ci-stats.mjs --since 2026-12-17T05:43:26Z`,
  and replace the figures above. The samples here are small.
- **The cause of the hung shard** (run 49989813113). #263's watchdog will name it if it returns.
- **Seen once, not reproduced:** `collaborators.spec` (a join notice already resolved when the spec
  looked for it, in a local suite) and `parked.test.ts:367` (a CLI found in the job's cgroup, under
  heavy local load).
- **`e2e` and `e2e-runner` share `apps/web/dist`.** Both build into it, so verifying them at once in
  one worktree lets one rewrite the assets the other is serving. On 2026-12-17 that made
  `a11y-team.spec` fail on a CSS chunk it could not preload. Verify them one after the other, or give
  `e2e-runner` a scratch build directory as `ci-checks` already has.
- **For the owner:** switching on the merge queue in `main`'s protection; write access for the
  regular contributor instead of fork pull requests; re-indexing the new and changed documents in
  pando; Sluice's process-group accounting (sluice#12).
- **Targets still missed after the second round:** phase 6's −20 % on the unit jobs, and the
  whole-tree `verify` median locally (262 s against 150 s), each with its next step above. The CI
  budget is met: time to green 7.5 / 8.9 min, and first red bounded at 8.0 min.
- **First red measured on real red runs.** The second round's window had none, so the bound stands
  in for the sample until enough red runs exist.

## Related

[[ci-stats.md]] · [[development.md]] · [[plans/ci-flaky-tests-2026-12.md]] · [[decisions/local-verify-gates.md]] · [[decisions/ci-docs-path-and-drafts.md]] · [[decisions/ci-split-checks.md]] · [[decisions/e2e-two-parts-per-shard.md]] · [[plans/ci-e2e-shards.md]] · [[plans/ci-flaky-tests-2026-11-09.md]] ·
[[plans/e2e-flakes-under-load.md]] · [[plans/e2e-harness-waits.md]] ·
[[plans/ci-and-regression-open.md]] · [[decisions/e2e-through-sluice.md]] ·
[[decisions/e2e-on-github.md]]
