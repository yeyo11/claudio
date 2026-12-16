# CI speed and reliability in 2025–2026, with coding agents opening more PRs

I couldn't read every source in full. Where I only saw a search snippet or secondary coverage, the entry says so. Vendor numbers (Depot, Blacksmith, Launchable, Mergify, Trunk, CircleCI) are marketing claims, not independent measurements. Dates are publication dates. Several sources are from 2026, which is before today (2026-12-16).

## Confidence levels

- **Read in full:** GitHub (2020 CI and flaky posts), Uber (2022, 2024 and 2025), Shopify (2019, 2020 and 2021), Mercari, Atlassian (both), Pinterest/Slack via InfoQ, Anthropic, PostHog, Tinybird, TypeScript 7, Mergify.
- **Secondary or snippet only:**
  - Linear's own post (403): figures come from byteiota and zeli, so verify them at linear.app/now before quoting.
  - Plaid's own post (403): the 1.8 min figure comes from plushcap.
  - Ramp's merge-queue post (no content returned).
  - Meta's PFS post and Meta's predictive test selection paper: both from search snippets and the abstract.
  - DORA 2025: summaries only.
  - Google flaky-test numbers: search snippets.
  - The TUM rerun-cost paper: search snippet only.
- **Gaps:**
  - I found no credible head-to-head benchmark of `node:test` against Vitest. One page claims node:test is 40% faster but gives no method.
  - I found no authoritative source on reusing a browser or server across e2e specs, or on CDP-specific sharding.
  - I found no measured pnpm-store restore versus install timings.
  - I found no sources on Spotify, Discord, Dropbox, Figma, Canva, Stripe or Netflix CI.

## 1. Measuring CI and time budgets

- **Shopify, 2021-02-24** ([Faster Shopify CI](https://shopify.engineering/faster-shopify-ci)). The goal was p95 under 10 min for the core monolith, and they reached 18 min (from 45) without hitting it. They plotted time against execution count per CI command, which showed agent preparation at about 31% of CI time and dependency building at about 37%. Test stability went from 88% to 97%, and builds that skipped the full suite went from 45% to over 60%. Cloud cost was capped at +10%, so the speedup came from removing overhead rather than adding capacity.
- **Tinybird, 2023-02-17** ([Better CI pipeline with data](https://www.tinybird.co/blog/better-ci-pipeline-with-data)). The metrics were failure rate per run, time per job, failure rate per test, duration over time, and CPU, memory and network use correlated with failures.
  - Before: about 4 in 10 runs failed, and runs took over 12 min.
  - Fixes: running the slowest tests first saved about 1 min, and redistributing slow test classes saved about 1 min more.
  - Doubling infrastructure with one node per job type cut CI time about 60% and removed the random failures. Doubling the infrastructure without that isolation made failures worse.
  - They froze production deploys for a week to do it.
- **Atlassian, 2026-04-29** ([Merge queues](https://www.atlassian.com/blog/bitbucket/merge-queues-how-we-ship-faster-with-fewer-incidents)). Jira has 800+ developers and 300+ merges a day, and set its first merge SLO. Semantic-merge failures fell from 7–10% of failures to nearly zero, and build time went from 40 to 35 min. The target and the measured SLO result are not given.
- **Plaid, 2026-02-03** ([merge queue](https://plaid.com/blog/merge-queue), via search). Their target was median queue latency of 5 min. A third-party summary reports a final average of 1.8 min; I didn't confirm this against Plaid's text.
- **PostHog, 2026-07-28** ([10k PRs a month](https://posthog.com/blog/10k-prs-a-month.md)). They stream GitHub data into their own analytics to see which jobs cost, take and fail the most. They used 21.6M CI minutes in June 2026, and PR volume grew about 50% month over month.
- **DORA 2025** ([Google](https://blog.google/technology/developers/dora-report-2025/), summaries only). AI adoption now correlates with higher throughput but still with instability. Teams with fast feedback loops and loosely coupled systems benefit most.

Suggested metrics for you: time to first red signal, p50/p95 PR check time, runs per PR, rerun rate, and queue time.

## 2. Parallelism and sharding

- **Pinterest, reported 2025-12-19** ([InfoQ](https://www.infoq.com/news/2025/12/pinterest-ci-build-reduction)). Android e2e moved from package-based shards to sharding by historical runtime, assigned greedily with a min-heap. It falls back to round-robin when the timing data is unavailable.
  - Slowest shard: about 55% shorter.
  - Whole build: more than 36% faster, about 9 min saved.
  - The gap between fastest and slowest shards went from hundreds of seconds to a few dozen.
  - Trade-off: they now own the orchestration layer.
- **Linear, 2026-09-21** (secondary coverage; [byteiota](https://byteiota.com/ai-coding-broke-linears-ci-4-fixes-that-halved-wait-time/)).
  - Vitest shards went from 4 to 8, and the slowest shard dropped from 5.25 to 4.33 min. They did this only after cutting per-shard setup cost.
  - Seven small check jobs were merged into two, saving about 87,000 runner-minutes a month (11.8%).
  - `isolate: false` on safe test files cut total shard runtime from 32.8 to 22 min.
  - A cached `node_modules` restore (28 s) was replaced by a filtered install (7.5 s), because the lockfile changes constantly.
  - Average PR wait is about 5.5 min.
- **Uber, 2022-06-23** ([halved Go monorepo CI](https://www.uber.com/blog/how-we-halved-go-monorepo-ci-build-time)). Validating over 10,000 targets went from about 1 h to about 10 min with 50 shards, which is less than the ideal 1/50. Persistent containers cut changed-target calculation by about 60%. Fresh containers per shard improved tail latency but raised median time.
- **Playwright docs** ([sharding](https://playwright.dev/docs/test-sharding)) describe the blob reporter plus a merge job. The docs say nothing on timing-balanced sharding.
- **Nx** ([CI concepts](https://nx.dev/docs/concepts/ci-concepts/reduce-waste)) offers dynamic task packing across agents. The only numbers I found were a single personal benchmark: 87 min down to about 9 min on 15 VMs.

## 3. Caching and reuse

- **Mercari, 2026-02-17** ([Turborepo remote cache](https://engineering.mercari.com/en/blog/entry/20260216-turborepo-remote-cache-accelerating-ci-to-move-fast/)). On a large, well-modularised repo, Turbo task time fell about 50% and total job time about 30%. Their own monorepo gained almost nothing because builds were already fast. The self-hosted cache server takes about 10 s to start, which cancels the gain on short tasks.
- **Uber 2022** (above). Bazel remote cache brought p95 build time to a consistent under 40 min (it had swung between 40 and over 100). It depends on deterministic builds. It also removes redundant test runs between authoring and landing.
- **Shopify 2021** (above). Hashing the schema and migrations to skip `db:migrate`, plus a parallel asset step, took a job from 5 to about 3 min. Mounting most caches read-only and sharing them on the machine helped container start p95 (90 s to 25 s).
- **Slack** (via [InfoQ](https://www.infoq.com/news/2025/12/pinterest-ci-build-reduction), secondary). Skipping unneeded frontend builds and reusing prebuilt assets made e2e builds about 50% faster with less flakiness.
- **PostHog 2026**. A pre-migrated database schema took backend CI from about 23 to about 15 min.
- **Linear 2026** (above). Schema snapshots replaced full migration replays, taking that step from 12 s to 1–2 s.
- **pnpm on Actions:** `setup-node` with `cache: 'pnpm'` keys on the lockfile and caches the store, not `node_modules`. A known pitfall is installing pnpm via `pnpm/action-setup` in the wrong order, which leaves `setup-node` with no cache ([setup-node changelog](https://github.blog/changelog/2021-07-02-github-actions-setup-node-now-supports-dependency-caching/)). I found no measured numbers.
- **Caching keyed by commit tree.** I found no public company write-up of this. It is the idea behind Bazel's content-addressed results, and Sluice already does it locally.

## 4. Doing less

- **Shopify, 2020-06-11** ([fewer tests](https://shopify.engineering/spark-joy-by-running-fewer-tests)). A call-graph map from file to tests selects about 60% of tests overall, and about 40% of builds run under 20% of tests. Compute fell about 25% and recall was 99.94% (5 missed failures in 8,360 commits). Untraceable files, such as YAML and JSON, trigger the full suite, and the full suite still runs on every deploy.
- **Meta, 2018** ([Predictive Test Selection, arXiv 1810.05286](https://arxiv.org/pdf/1810.05286.pdf)). A classifier catches over 95% of test failures and over 99.9% of faulty changes, using fewer than a third of the tests that dependency-based selection would pick. Infrastructure cost for change-based testing halves.
- **Anthropic, 2026-09-14** ([test impact analysis](https://claude.com/blog/agentic-coding-is-straining-ci-heres-how-we-scaled-test-impact-analysis-at-anthropic)).
  - CI job volume rose 25x in 6 months, tests grew 10x, and Claude authors about 80% of code.
  - The selection service itself became the bottleneck: its listener lagged by tens of thousands of updates, and each quick patch bought less time than the last.
  - Restarts dropped results, so the selector later ran stale data and mostly picked tests that were already flaky.
  - Advice: agents make smaller PRs, so fewer tests per PR; give agents a specific set of valid tests to self-verify.
- **Launchable** ([use-cases](https://help.launchableinc.com/features/predictive-test-selection/use-cases-for-predictive-test-selection/), vendor). A typical gain is 40–80%, and teams often start at 20–30%. It is a dial between time saved and confidence, so some failures slip through.
- **PostHog 2026.** They are building AST analysis to skip tests a change can't affect. Path-based rules often can't prove containment. They describe the aim as a "Goldilocks zone" between skipping too much and too little.
- **Nx affected** (docs). Affected-only gives the most on the first CI run of a PR, and remote cache helps later runs. It helps most with many flat projects.
- **Bazel, for context.**
  - Airbnb needed a custom TypeScript rule for remote execution because the stock rule had too many inputs ([Medium](https://medium.com/airbnb-engineering/adopting-bazel-for-web-at-scale-a784b2dbe325)).
  - Aspect reported a 2022 benchmark: 8.4x faster with remote execution on a 10M-line TypeScript app ([Aspect](https://blog.aspect.build/typescript-with-rbe)).
  - Plaid reports -50% CI time with a co-managed remote cache for Go ([EngFlow](https://www.engflow.com/caseStudies/plaid)).
  - Bazel is a large migration, not a quick win for a repo your size.
- **GitHub, 2020-10-29** ([3x faster CI](https://blog.github.com/engineering/infrastructure/making-github-ci-workflow-3x-faster/)). Two slow integration jobs stopped being required to merge. A "deferred compliance" tool opens an issue on failure and starts a 72 h fix-or-revert timer.
  - PR wait went from 45 to 15 min.
  - Trade-off: a regression can merge and surface later, and a broken job can halt deploys.

## 5. Merge queues and batching

- **GitHub, 2024-03-06** ([merge queue](https://github.blog/engineering/how-github-uses-merge-queue-to-ship-hundreds-of-changes-every-day/)). It was tested on github.com across 30,000+ PRs and 4.5M CI runs before general availability.
- **Uber, 2025-06-23** ([Slashing CI costs](https://www.uber.com/blog/slashing-ci-costs-at-uber), plus [arXiv 2501.03440](https://arxiv.org/pdf/2501.03440v2)). They improved SubmitQueue's speculation across three monorepos over 21 weeks.
  - Builds per change: Go 3.39 to 1.85, iOS 4.93 to 2.57, Android 5.43 to 1.96.
  - CPU hours per week: -35% to -52%.
  - p95 wait: -32% to -45%.
  - Mechanism: small changes bypass large slow ones when all their speculative builds agree; build times are predicted to decide which builds to run.
  - Risk: deeper speculation trees from agent-driven commit rates make this costlier, and the authors say new schedulers will be needed.
- **Atlassian 2026** (above). Speculative validation of up to 14 concurrent branches. A failing PR is ejected, and the PRs behind it wait for the re-evaluation. The post doesn't spell out its trade-offs.
- **Plaid 2026.** A naive "build everything" queue spiked latency, and a focused build set fixed it. The baseline no-op queue overhead was about 40 s per merge.
- **Mergify, 2026-07-13** ([merge queues and AI agents](https://mergify.com/blog/merge-queues-and-ai-coding-agents), vendor). Single serial lanes break at agent volume. It proposes parallel speculative lanes, batching with bisection on failure, scope-aware queues for monorepos, and two-step CI (cheap checks on every push, expensive suite only in the queue). No measured results are given.
- **PostHog 2026.** Passing PRs increasingly break `main` when merged together, so they are adopting a queue.
- **Academic.** An ICSME 2025 paper on merge-pipeline throughput via PR prioritisation (arXiv 2508.08342; seen only in search results).

## 6. Flaky tests

- **GitHub, 2020-12-16** ([Reducing flaky builds by 18x](https://blog.github.com/engineering/engineering-principles/reducing-flaky-builds-by-18x/)).
  - Before: about 1 in 11 commits (roughly 9%) had a red build from flakiness. After: about 1 in 200 (under 0.5%).
  - Failed tests are retried in the same process, with time shifted, and on another host. A pass on retry marks the failure as flaky. This catches about 90% of flaky failures, up from 25%.
  - They score impact and assign issues, focusing on the top 0.4% of tests.
  - Trade-off: low-impact flakes are tolerated, and about 10% still escape detection.
- **Atlassian, 2025-12-08** ([Flakinator](https://www.atlassian.com/blog/atlassian-engineering/taming-test-flakiness-how-we-built-a-scalable-tool-to-detect-and-manage-flaky-tests)).
  - Flaky tests caused up to 21% of master build failures in the Jira frontend and about 15% of Jira backend failures (150,000+ developer hours a year).
  - Detection combines retries with a Bayesian score from 0 to 1. Quarantined tests still run in branch builds and scheduled jobs.
  - Last quarter it recovered 22,000+ builds across 7,000 unique flaky tests, at 350M test runs a day.
- **Uber, 2024-06-04** ([flaky tests overhaul](https://www.uber.com/gb/en/blog/flaky-tests-overhaul/)). About 0.17% of Go tests and 0.29% of Java tests were flagged. Tests move through a state machine (new, stable, unstable, disabled, deleted). Critical tests keep running, and other flaky tests run non-blocking. One Jira ticket covers a group of tests. Skipping reduces coverage and can leave fixes unverified.
- **Shopify, 2019-01-08** ([test retries](https://shopify.engineering/unreasonable-effectiveness-test-retries-android-monorepo-case-study)). The model: with 99.95% per-test pass rate, a 20-pipeline suite passes about 35% of the time without retries and 99.95% with one retry per failing test. Android pass rate went from 31% to almost 90%, and iOS from 67% to 97%. It is older evidence, and retries can hide problems, so tests that pass only on retry are flagged as warnings.
- **Meta, 2020** ([Probabilistic flakiness](https://engineering.fb.com/2020/12/10/developer-tools/probabilistic-flakiness/)). It scores how flaky a test is rather than a yes/no (seen via snippet only).
- **Google** ([2016](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html), [2017](https://testing.googleblog.com/2017/04/where-do-our-flaky-tests-come-from.html)). Almost 16% of tests showed some flakiness. Large tests were flaky 14% of the time, versus 0.5% for small ones. This is the best published argument for flakiness growing with test size, which matters for your CDP suite.
- **TUM industrial study** ([thesis PDF](https://mediatum.ub.tum.de/doc/1730194/1730194.pdf), snippet only). Automatic reruns cost about 0.63% of executions (about $3 a month), while at least 2.5% of developer time goes to flaky tests. Reruns are cheap compared with human time.
- **PostHog 2026.** Quarantined tests still run and report but cannot fail CI.
- **Buildkite and Trunk** ([Buildkite docs](https://buildkite.com/docs/test-engine/reduce-flaky-tests), [Trunk](https://trunk.io/blog/trunk-flaky-tests-is-out-of-beta)). Vendor quarantine tools with no controlled before/after data.

## 7. Agent-specific practices

- **Anthropic 2026** (above). The most relevant and best-grounded source on agent-driven CI load.
- **Linear 2026.** Agents write about 2,000 tests a week, and the suite nearly quadrupled in 2026.
- **PostHog 2026.** Agent loops keep PRs rebased on trunk and make CI pass before human review.
- **Copilot cloud agent** ([approval settings](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/configuring-agent-settings), [changelog 2026-03-13](https://github.blog/changelog/2026-03-13-optionally-skip-approval-for-copilot-coding-agent-actions-workflows/)). Workflows don't run on agent pushes until a person with write access approves them. Admins can switch that off. The default is a spend and security gate: it keeps untrusted-code workflows and Actions minutes in check.
- **CircleCI** ([2026-03-18](https://circleci.com/blog/test-hooks-ai-development), [2026-05-29](https://circleci.com/blog/chunk-sidecar-agent-hooks/), vendor). Pre-commit and pre-push hooks that run the same checks CI runs mean CI stops re-running what the agent should have caught locally. They advise running the fast, changed-files subset in the hook and never using `--no-verify`.
- **Continue docs** ([run checks locally](https://docs.continue.dev/checks/running-locally)). An AGENTS.md rule tells the agent to run the checks and fix failures before requesting review.
- **Mergify** (above). Its test classification can tell an agent whether a failure is its own.
- **Skipping CI per agent iteration.** I found no company writing that it stopped per-push CI. The practices are local gates before push, cancelling superseded runs, approval gates, and cheap checks per push with the heavy suite only in the queue. [CircleCI's Oct 2025 post](https://circleci.com/blog/ai-delivery-bottleneck) warns that teams under pressure skip tests or batch bigger PRs.

## 8. Runner hardware (vendor claims)

- **Depot**
  - [2024](https://depot.dev/blog/comparing-github-actions-and-depot-runners-for-2x-faster-builds): 2x faster at half the cost on a Next.js build job. With caching still 57% faster.
  - [Ultra runners](https://depot.dev/blog/introducing-github-actions-ultra-runners): up to 3x.
  - [Fibonacci benchmark](https://depot.dev/blog/the-fibonacci-benchmark): 123.8 s against 142.2 s for GitHub, a much smaller gap.
- **Blacksmith.** It claims up to 3x for Node.js builds and cites an independent RunsOn single-thread score of 4484. It says Clerk cut costs 70%. See [blacksmith.sh](https://blacksmith.sh).
- **Linear:** a 34% average speedup from moving to third-party runners (secondary coverage; provider not named).
- **GitHub pricing** ([2025-12-16](https://github.blog/changelog/2025-12-16-coming-soon-simpler-pricing-and-a-better-experience-for-github-actions/), [2026-01-01](https://github.blog/changelog/2026-01-01-reduced-pricing-for-github-hosted-runners-usage/)). Hosted rates were cut by up to 39%. A $0.002 per minute charge on self-hosted runners was announced and then postponed.
- **Pitfall.** Shopify's and Tinybird's evidence is that resource contention and cold container starts can dominate, so runner choice alone may not fix flakiness.

## 9. Node and TypeScript specifics

- **TypeScript 7 (native), 2026-07-08** ([announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)). Full builds are 7.7x to 11.9x faster (vscode 125.7 s to 10.6 s, sentry 139.8 s to 15.7 s, playwright 12.8 s to 1.47 s).
  - `--checkers 8` raises that to 10.6x–16.7x.
  - `--builders N` controls parallel project-reference builds, and multiplies with `--checkers`. Both are marked experimental.
  - It ships with no API, so typescript-eslint needs TypeScript 6 alongside.
  - Breaking defaults: `strict` on, `types` defaults to `[]`, and `baseUrl` and node10 resolution are errors.
  - Linear reports type-check time -73% after switching.
- **Incremental `tsc`.** An n8n PR showed a package going from 60 s to 9 s with a warm `.tsbuildinfo` cache, and no gain with a cold one ([n8n #3876](https://github.com/n8n-io/n8n/issues/3876)). It matters only if you persist the build info between runs.
- **Test runners.** No credible node:test versus Vitest benchmark (see Gaps). Linear's Vitest result suggests module isolation and per-shard setup cost matter more than the runner.
- **Browser and e2e reuse.** I found no authoritative public source. Pinterest and Linear support sharding by recorded timing and keeping per-shard startup small.

## Ten techniques ranked by effort to impact for your setup

These rankings are my inference from the sources, not measured on your repo.

1. **Split the serial `checks` job into parallel jobs.** `audit`, OpenAPI drift, typecheck, unit tests, build and the runner's own tests are independent. The job would then take as long as the slowest piece. Linear's lesson applies both ways: keep tiny checks batched, and split heavy ones. Effort is low, and it is probably the biggest win.
2. **Take `pnpm audit` out of the PR critical path.** Run it as a scheduled or advisory job. It depends on a registry, so it fails for reasons unrelated to the PR.
3. **Time-aware e2e shards, with cheap per-shard setup.** Assign specs greedily from recorded durations (Pinterest: slowest shard -55%). Use 4 shards only if per-shard startup stays small (Linear), and fall back to round-robin when no data exists.
4. **Pre-push verification by the agent, and fewer CI runs per iteration.** You already have the pre-push hook and Sluice. Add `concurrency` with `cancel-in-progress` for superseded pushes, and consider running the heavy e2e suite only when the PR is ready or in a queue (Mergify's two-step CI).
5. **Retry-and-flag, with quarantine that still runs.** Rerun a failed e2e spec on another process (GitHub caught about 90% of flaky failures this way), and mark a pass-on-retry as a warning (Shopify). Keep quarantined tests running non-blocking (PostHog, Atlassian), and record the flake rate per spec.
6. **Instrument first.** Export per-job duration, failure rate per spec, rerun rate and queue time (Shopify, Tinybird, PostHog). You can't tell which fix paid off without it.
7. **Cache build output, not just the pnpm store.** Cache the pnpm store and `.tsbuildinfo` keyed on lockfile and tree. Compare restore time against a plain install, since Linear found a filtered install beat their `node_modules` cache. Add Turborepo remote cache only if package-level hit rates justify it (Mercari saw about 30% on one repo and nothing on another).
8. **Path-based skipping.** Skip e2e and build for docs-only changes. Add affected-only unit tests later; Shopify's measured 99.94% recall took a call-graph system, so start with simple path rules.
9. **Try TypeScript 7 (`tsgo`) for typecheck.** It is the largest single typecheck speedup in the sources (7.7x–11.9x full builds; Linear reported -73% on type-check time). Run it beside TS 6 for typescript-eslint, and watch the new defaults and the experimental flags.
10. **Merge queue or batched validation, once PR volume warrants it.** Run the full e2e suite only in the queue, as the CLAUDE.md "nothing reaches CI untested" rule already intends. Do it when agents start breaking `main` through combined merges (PostHog) or p95 queue time exceeds the budget. Runner upgrades (Depot or Blacksmith) belong last, since the speedup claims are vendor-reported and the gap can be small.

## Known pitfalls

- **Retries can hide real problems** (Shopify) and add compute. Cap them and flag pass-on-retry.
- **Quarantine without ownership turns into a graveyard** (Uber's Jira grouping, Atlassian's deadlines). Quarantined tests that stop running lose their signal.
- **The infrastructure you add to speed CI can become the bottleneck** (Anthropic's test-selection service, Mercari's 10 s cache cold start).
- **More machines can increase flakiness** through resource contention (Tinybird). Isolate resources first.
- **Splitting too fine** adds per-shard setup that cancels the gain (Linear, Uber's duplicated shared builds).
- **Test selection misses failures** on untraceable files and stale mappings, so keep a periodic full run (Shopify).
- **Speculative merge queues cost more compute as depth grows** (Uber).
- **Hooks can be bypassed** with `--no-verify`, so CI or the queue must stay the final authority.
- **Larger or more integrated tests are flakier** (Google 14% for large tests). Keep logic-heavy checks in unit tests and let e2e cover only what needs a browser.
- **TypeScript 7 changes defaults and drops the API**, so budget migration work before you rely on the speedup.
