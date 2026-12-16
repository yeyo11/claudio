# CI/CD speed and reliability in the Russian-speaking tech community, 2024–2026

All sources below were fetched and read. Titles are given in the original Russian with an English gloss. Where a page showed no year, I inferred it from the Habr article ID sequence and marked it "(inferred)".

**What I could not find:**
- No Heisenbug, HighLoad++ or DevOpsConf 2024–26 talk pages, and no Telegram write-ups. The one conference item is a 2017 Heisenbug talk, via its Habr text version.
- No Yandex article on `ya make` test selection or flaky handling.
- Nothing from Ozon beyond the Android build article, and nothing from Kaspersky, Positive Technologies, Wildberries, Lamoda or Kontur.
- Test selection (impact analysis) is almost all Android/Gradle, not JS.

## 1. Build caching, remote execution and monorepos

**1. Яндекс, "DistBuild: сборка и тестирование в монорепозитории"**
- URL: https://habr.com/ru/post/565568. Date: 2021-07-10. Author: Konstantin Kardamanov.
- Numbers: about 7,000 changes per day, about 95% build cache hit rate, and cache entries turning over in about 2 h at p95. Statistical correction of test resource requests saves up to about 20% of cluster compute at peak.
- Practices:
  - Builds run as an immutable graph, then execute.
  - Consecutive revisions are built in order to keep the cache warm.
  - A hierarchical fair-share scheduler splits capacity between pools.
  - Developers run small, medium, then full test sets before review, and the full set runs again pre-merge.
- Trade-offs:
  - A 1-point drop in hit rate visibly raises load.
  - Under-requested resources cause timeouts, so such nodes are flagged and rerun with the original requests.
  - Fair-share scheduling avoids starvation but slows each build when the cluster is busy.
- Note: older than your window, but it is the only Arcadia-scale source I found, and it does not describe changed-file test selection.

**2. Авито (AvitoTech), "Эволюция CI в команде мобильной разработки" (Evolution of CI in a mobile team)**
- URL: https://habr.com/ru/post/447608. Date: 2019-04-11. Speaker: Nikolai Nesterov.
- Numbers:
  - PR wait fell from about 45 to about 15 min.
  - Gradle remote cache miss rate fell from about 65% to about 20%.
  - The remote cache took about 3 h to set up, while impact-aware instrumentation tests took about 8 weeks.
- Practices:
  - Premerge: merge `develop` into the PR branch before checks.
  - A Bitbucket plugin blocks the merge if `develop` moved, then reruns the checks.
  - Slow checks such as Lint run nightly.
  - Instrumentation tests run only for changed modules and their dependents.
- Trade-offs:
  - Rebuilding every open PR on each `develop` update would cost about 55 runs for 10 PRs, so it was rejected.
  - A small race window remains, which in practice hit once in two years.
  - Nightly-only checks weaken developers' motivation to fix what they find.
- Note: old, but it is the closest thing to a merge-queue pattern from Avito.

**3. Авито, "Как мониторить здоровье вашей Gradle-сборки" (How to monitor the health of your Gradle build)**
- URL: https://habr.com/ru/articles/766764. Date: 2023-10-12. Author: Sergey Boishtyan, Speed team.
- Context: about 1,000 modules, 75 Android developers, about 100,000 tasks per build, about 16k unit tests, 3k instrumentation tests and 600 e2e tests.
- Numbers:
  - About 80% of roughly 1M tasks per day come from the cache.
  - Build stability: 267 stable and 10 unstable builds, under 4% flaky.
  - 90% of successful builds finish within 1h10.
  - Test tuning (`maxParallel`, `forkEvery`) saved 700 s.
- Practices:
  - Agree an SLA (for example PR build at most 40 min).
  - Dashboards on the four golden signals (latency, traffic, errors, saturation).
  - Track the critical path rather than just slow tasks.
  - A rotating on-call engineer for CI, with retrospectives.
- Trade-offs:
  - Gradle Enterprise was unavailable in Russia and a black box, so they built their own plugins.
  - On-call takes about 50% of the engineer's time.
  - The SLA is subjective.

**4. Ozon Tech, "Как мы ускоряли Android-сборку «селлера»" (How we sped up the Seller Android build)**
- URL: https://habr.com/ru/articles/894364. Date: 2025-03-28. Author: Evgeny Nikolaev.
- Context: about 200 modules, about 40 merge requests per day.
- Numbers:
  - Build cache gave up to 80% on clean builds and about 50% on incremental ones, and the configuration cache about 10%. Together they cut 85–90%.
  - The structural work (pure-Kotlin API modules, KSP instead of kapt, about 100 modules) gave about 19% overall.
  - Removing over 400 unused dependencies gave less than 10 s.
- Trade-offs:
  - An in-house plugin was incompatible with the configuration cache.
  - The KSP migration carried risk.
  - Benchmarks are noisy under machine load.
- Lesson: caches are the big win, and refactoring pays back far less.

**5. KTS, "Как yarn v3 и философия Zero Installs помогли ускорить CI/CD в 3 раза" (How yarn v3 and Zero Installs cut CI/CD 3x)**
- URL: https://habr.com/ru/companies/kts/articles/735104/. Date: 2023-05-15. Author: Fedor Bilichenko.
- Numbers:
  - With changed dependencies: 16–18 min → 13–15 min with BuildKit cache mounts and the webpack cache, then → 4–6 min with Zero-Installs.
  - With unchanged dependencies: 4–6 min → 2–4 min.
  - The roughly 1 GB dependency base image was eliminated.
- Trade-offs:
  - A repository carrying about 200 MB of zipped dependencies, which needs Git LFS.
  - TypeScript needs `pnpify`.
  - The migration needed `packageExtensions` for undeclared dependencies.
- Relevance: the nearest JS-monorepo, dependency-install example. It is Yarn PnP rather than pnpm.

**6. Bimeister, "Как ускорить сборку Docker-образов в GitLab: стратегии кэширования с Docker Buildx"**
- URL: https://habr.com/ru/articles/854064. Date: 2024-10-28.
- Numbers: a first build takes about 3 min, and a rebuild from the registry cache takes about 6 s. GC limits are 35 GB for specific cache types and 60 GB overall.
- Practices:
  - A registry cache shared across runners.
  - Cache disabled for release and tag builds.
  - A per-job temporary builder.
- Trade-off: stale layers can hide updates, and code changes still rebuild the compile stage.

**7. 2ГИС, "Как Василий ускорял сборку тестов" (How Vasily sped up test builds)**
- URL: https://habr.com/ru/post/712396. Date: 2023-01-24.
- Numbers:
  - About 7.5 min of per-pipeline image overhead (about 5 h 15 min per day for 14 people) became 5–10 s when dependencies are unchanged.
  - A pip cache gave 2–3.5 min but made the image about 30% larger.
- Practice: tag a base image with a hash of `requirements.txt` plus the Dockerfile, rebuild it only when those files change, and mount the test code as a volume.
- Trade-off: only helps interpreted languages, and the time is unchanged when dependencies change.

**8. Docker Swarm as a build cluster, "Как мы ускорили CI в 2 раза с помощью Docker Swarm и здравого смысла"**
- URL: https://habr.com/en/articles/964306. Date: 2025-11-11. Author: Sergey Natalenko (employer not named).
- Context: about 220 Python packages and about 70 images, on Azure TFS.
- Numbers: full image build 90–100 min → 40–50 min, and about 2 h saved per PR. Integration tests (60–90 min) did not change, so the whole pipeline fell from about 190 to about 140 min. The "2x" applies only to the build stage.
- Practices: `git diff` plus the dependency graph to pick which images to rebuild, and a dispatcher that sends large builds (above about 40 images) to the cluster and runs small ones locally.
- Trade-off: added infrastructure to maintain.

## 2. Test selection and impact analysis

**9. Циан, "Как ускорить проверку приложения с помощью Impact-анализа. Часть 1: статические анализаторы"**
- URL: https://habr.com/ru/articles/861922. Date: 2024-11-29. Author: Denis Konopelkin.
- Context: 632 modules, 1.4M lines of Kotlin, 13.8k unit tests and 650 UI tests. Averages were 20 min for unit tests, 2 min for static analysis and 40 min for mock UI tests.
- Numbers: detekt went from about 2 min (86 s of it project configuration) to about 9 s, a 10–13x speedup, saving about 6 h of team time per month.
- Practice: call the detekt CLI directly on the changed `.kt` files, skipping Gradle configuration.
- Trade-offs: a custom baseline-merge script to maintain, and issues caused by changes in other files can slip through until a full run.

**10. Циан, "…Impact-анализ. Часть 2: Unit-тесты"**
- URL: https://habr.com/ru/post/958558. Date: 2025-10-31.
- Numbers: median unit-test time roughly halved, with about 110 PRs per month, saving about 22 h of waiting per month.
- Practice: map `git diff` to modules, then build the dependency graph by parsing `build.gradle.kts` (not Gradle's configuration phase), and run tests for changed and transitively affected modules.
- Trade-offs: needs a standardised structure, and a change to a widely used module (`:ui-kit`) triggers everything.
- Relevance: the same idea as `turbo --filter=...[origin/main]` or `pnpm --filter ...[origin/main]`.

**11. Т-Банк, "Как прогнать все UI-тесты на мерж-реквесте и не состариться"**
- URL: https://habr.com/ru/post/725080. Date: 2023-03-28. Author: Hukumister.
- Context: about 5,000 UI tests and 6,500 unit tests, with a full UI run taking over 6 h (the article is inconsistent and also cites 4 h).
- Numbers: UI time on merge requests fell to about 30 min, with a median of about 100 tests per run, about 50 times fewer than the full run.
- Practice: per-test coverage collected nightly (JaCoCo, stored in S3, named by Allure ID), then changed lines (`git diff --unified=0`) matched against that coverage to pick tests.
- Trade-offs:
  - They rejected module-level selection because it ran too much.
  - They rejected ML-based selection because it needs labelled data and maintenance staff.
  - Coverage is only refreshed once a day, and core changes still trigger nearly everything.
- Note: this is the strongest per-test selection source. Its per-test coverage idea would be the e2e analogue for your headless-Chrome suite.

**12. Lerna and Bamboo, "Масштабирование CI/CD монорепозитория"**
- URL: https://habr.com/ru/post/511614. Date: 2020-07-19. Author: Alexander Alexandrov (company not named).
- Numbers: pipeline about 1 h (and growing) → target of 30 min, and stability about 70% → 90%. The article gives no exact after-figures. `node_modules` shrank about 3x by focusing the workspace on one app.
- Practices: `lerna changed` to decide what to rebuild, retagging the previous image when nothing changed, and per-app pipelines.
- Trade-offs: a custom script rewrites the root `package.json` workspaces in CI, and reuse depends on change detection being accurate.

## 3. Flaky tests, quarantine and sharding

**13. hh.ru, "Как улучшить прогоны автотестов при помощи карантина" (How to improve autotest runs with quarantine)**
- URL: https://habr.com/ru/companies/hh/articles/923964. Date: 2025-07-02. Author: Andrey (iBljad).
- Context: about 2,300 test classes per run, with several dozen releases per day.
- Numbers: no absolute figures. The author shows charts of a higher share of green runs and of stabilisation tasks closing as fast as they open.
- The three quarantine modes:
  - Manual.
  - Semi-automatic: when fewer than N tests fail on a release rerun, each is rerun K times on a reference stand, and the ones that keep failing are quarantined until the next day.
  - Automatic: a daily pandas bot looks at the 7-day median pass rate with retries excluded. Below 70% it creates a task and quarantines the test. Between 85% and 95% it creates a task only.
- Safeguards:
  - SLAs per priority, with quarantine as the last step when the top-priority SLA is missed.
  - A never-quarantine list for critical tests.
  - Errors from known mass incidents are excluded from the statistics.
  - Removal from quarantine is never automatic.
  - A test removed from quarantine cannot be re-added the same day.
- Trade-offs: quarantined tests can let bugs through, and exclusion lists need upkeep.

**14. 2ГИС blog (Отелло), "Эволюция работы с flaky-тестами в Отелло"**
- URL: https://habr.com/ru/articles/995782. Date: 27 February (2026, inferred).
- Context: about 2,000 front-end e2e tests that run on every push, with daily releases.
- Numbers: none for flaky rates. The thresholds are a test counts as slow above 30 s, and a quarantined test returns after N consecutive passes on master (N is not given).
- Steps:
  - CI retries.
  - A Vedro plugin alerting on every master retry to Mattermost.
  - Alerts for slow passing tests.
  - A separate non-blocking quarantine job.
  - Alert-based exit criteria, with time-in-quarantine tracked as a metric.
  - A weekly QA on-duty rotation.
- Trade-offs:
  - Silent retries hid problems and overwrote results in TestOps.
  - Quarantine reduces real coverage when tests sit there for months.
  - Alerts become spam without an owner.
  - The team's own conclusion: "we have not defeated flaky tests forever, but stopped fighting them chaotically."

**15. Андрей Солнцев (Codeborne), "Flaky tests" (Heisenbug 2017 Moscow talk, text version)**
- URL: https://habr.com/post/416757. Date: 2018-08-16.
- Numbers: Google reports about 1.5% flaky tests, the author's project about 0.1%, and the author notes industry guesses of up to 30%. At 1,000 tests and 0.1%, about one build in ten is red. One Chrome hang reproduced about every 80 iterations and took about 2 years to fix. A clock-skew bug (about 3 s) came from two time-sync services running at once.
- Practices:
  - Smart waits that retry until a timeout, instead of fixed sleeps.
  - A fixed window size.
  - Reset data before every test, and fake external services.
  - Keep video, logs and screenshots of previous builds.
  - Never run parallel browsers on one display.
  - Developers help write tests.
  - Do not rerun failures without investigating.
- Trade-offs: some "flaky" tests are real bugs (a security issue, a button hidden by a progress bar). The fixed window size hides layout bugs at other sizes, and some investigations cost days or years.
- Note: it is a 2017 talk, but it is the canonical Heisenbug-style position.

**16. Звук, "Способы стабилизации автотестов на backend: опыт сервиса Звук"**
- URL: https://habr.com/ru/articles/951658. Date: 2025-09-29. Author: Nadezhda Burtelova.
- Context: over 15k tests without parameterisation and over 39k with it, run every morning on a nightly-deployed environment.
- Rules:
  - A flaky test is one that needs about 3 reruns to trust.
  - A scenario is worth automating if it passes in at least half of its reruns.
  - Split one flaky test into three stable ones.
  - Isolate test data.
  - Check status codes in helpers so they fail loudly.
  - Run tests with deliberately wrong data to prove they can fail.
- Trade-off: serialising tests removes interference but lengthens the run.

**17. TestOps / Allure, "Работа с flaky-тестами в Allure 3"**
- URL: https://habr.com/ru/articles/988980. Date: 26 January (2026, inferred). Author: Mikhail Lankin.
- Definition used: failed at least once in the last 5 runs, passed at least once afterwards, and is Failed or Broken in the current run. Retries via `--rerun 3`, history in a `.jsonl` file, random test order to expose hidden dependencies.
- Trade-offs: retries hide instability, `xfail` quarantine defers the problem, and detection depends on history being kept.

**18. Анти-флаккинес (Habr user playwright_no_hero), "Вы всё сделали правильно. Тест всё равно упал"**
- URL: https://habr.com/ru/articles/1019950. Date: 6 April (2026, inferred).
- Practices:
  - Replace `waitForTimeout(5000)` with `expect.poll` or `expect.toPass`, and wait for a concrete element or API response rather than `networkidle`.
  - Send idempotency keys on POST requests so network retries do not duplicate records.
  - Mock in three layers: `page.route`, WireMock, and Pact contract tests.
  - Clean test data with TTLs.
- Trade-off: mocks drift from the real services (the "lying mock" problem), and polling adds load.

**19. Selectel, "Делаем простые отчеты в CI с помощью GitLab Pages для Playwright"**
- URL: https://habr.com/ru/articles/765012. Date: 2023-10-03. Author: Alexander Alekseev.
- Context: runs had grown past 30 min, and a shared runner had 5 vCPU and 8 GB, enough for 4–5 workers.
- Practices:
  - `--shard=$CI_NODE_INDEX/$CI_NODE_TOTAL` over 5 jobs with 3 workers each.
  - Blob reports merged by Playwright's `merge-reports` in a final stage with `needs`.
  - Pin the Playwright image version.
  - Notify a chat from the test-report API.
- Trade-off: Playwright splits shards by test count, not duration, so shards finish at different times.

**20. VK (OK), "Быстрее, чище, стабильнее: как мы ускорили iOS UI-тесты в 2,5 раза"**
- URL: https://habr.com/ru/companies/vk/articles/961616/. Date: 2025-10-30. Author: Maria Rogova.
- Numbers: the pipeline went from 85 min (700 KIF tests: 10 min build plus 70 min run) to 33 min for 700 KIF plus 600 XCUI tests, with about 97% stability. The Mac mini fleet doubled from 6 to 12.
- Savings:
  - Cached app builds skip a build step of about 20 min.
  - Removing a duplicate build saved about 5 min.
  - A separate build machine saved about 17 min.
  - Longest-test-first ordering saved about 4 min.
  - Reusing simulators avoids a boot of about 1.5 min each.
  - Fixed waits replaced by condition waits.
- Trade-offs: doubling the fleet gave 70 → 50 min, not the expected 40, and more simulators hurt stability. Selective runs exist, but impact analysis is only planned.

## 4. Runners and infrastructure

**21. TourmalineCore, "GitHub self-hosted runners in Docker: running several isolated runners on one host (Part 1)"**
- URL: https://habr.com/ru/articles/1047640/. Date: 16 June (2026, inferred).
- Context: a 3-person team used the organisation's 2,000 free Actions minutes in the first week of the month.
- Numbers: native arm64/amd64 builds instead of QEMU emulation took a Strapi image from 18 → 4 min and a Next.js image from 13 → 2 min. The hardware was a Threadripper PRO 3975W plus an M2 Mac mini.
- Practices: runners registered at the organisation level with labels, replicas with CPU/memory limits, Docker-in-Docker per runner, and a cleanup step.
- Trade-offs: sharing one Docker daemon made parallel e2e runs collide on cluster names. Docker-in-Docker needs `privileged`, which they accept only for private repos with a trusted group. Self-hosted runners keep state between jobs, so disk fills up. Ephemeral runners are deferred to Part 2.

**22. OTUS, "Монорепозитории на GitLab: rules:changes, условные include и «тонкое» клонирование"**
- URL: https://habr.com/ru/articles/941040. Date: 2025-09-03.
- Practices: shallow clone with `GIT_DEPTH` 10–20, `--no-tags`, sparse checkout, `rules:changes` with `compare_to`, and child pipelines generated from the list of changed components.
- Trade-offs: `rules:changes` behaves differently in merge-request and branch pipelines, and `GIT_DEPTH` 1 breaks job retries.
- Note: the GitLab equivalents of `paths:` filters and `fetch-depth` on GitHub Actions.

**23. State of DevOps Russia 2025 (Express 42 / Flant)**
- URL: https://vc.ru/services/2310809-sostoyanie-devops-v-rossii-2025. Date: 2025-10-31.
- Numbers: 71.3% of respondents use ML/AI tools, mostly for code generation (65.2%) and error analysis (45.2%). 45% run work in parallel in CI/CD. 54.1% report higher individual efficiency.
- Use: community-level context only, with no CI timing data.

## 5. Handling more PRs, including from AI agents

**24. Cloudflare, "Оркестрация AI Code Review в промышленном масштабе" (Habr translation)**
- URL: https://habr.com/ru/articles/1049330/. Date: 18 June (2026, inferred). This is a translation of a non-Russian source, kept because the Russian community is discussing it.
- Numbers:
  - 5,169 repos, 131k review runs over 48k MRs in the first month.
  - Median review time 3 min 39 s.
  - Average cost $1.19 per review.
  - An 85.7% prompt cache hit rate.
  - The "break glass" override was used on 0.6% of MRs.
- Practices:
  - Up to seven specialised reviewers plus a coordinator that deduplicates findings.
  - Risk tiers (trivial, lite, full) that scale the agents and model with diff size.
  - Lock files, vendored and generated code are filtered out first.
  - Only critical findings block a merge.
  - A kill switch and circuit breakers.
- Trade-offs: weak on architectural intent and concurrency bugs, and noise is traded against recall.

**25. Content AI, "Как мы за 3 дня сделали ИИ-ревьюера кода и что поняли через месяц"**
- URL: https://habr.com/ru/articles/1045272/. Date: 11 June (2026, inferred).
- Numbers: about 5 min per run, roughly 1 comment in 5 off-target (subjective, no metrics kept), and cost rose from about 5,000 RUB to about 15,000 RUB per month as use grew.
- Practices:
  - A separate CI step per PR, mandatory but non-blocking.
  - Structured JSON output with four severity levels.
  - Full changed files as the cost/quality compromise.
  - A swappable model, and a scoped service user.
  - Deterministic checks left to scripts.
- Trade-offs: re-runs produce duplicates, so they plan incremental review. They could not show a measurable quality gain.

**26. Сбер × Хабр, "AI-ревью, или Как я чуть не уволил сам себя"**
- URL: https://habr.com/p/1089532/. Date: 2 October (2026, inferred). Author: Nikolai (mnv), CTO.
- Numbers: the first version, which sent a diff to a model, had about 30% false positives and saved about 20% of review time. The agent-based version claims about 80% less review time, over 100 tasks, and runs of 10–20 min.
- Practices:
  - Review a whole task across all the repos it touches, using a CLI agent (Codex, Claude Code) that can open files.
  - "2 of 3" quorum: an AI approval needs one human approval, and an AI rejection needs two. The AI has no veto.
  - A different default model from the one that wrote the code.
  - Secrets isolated in a second pipeline.
  - The agent reads `CLAUDE.md`, `AGENTS.md` and `ARCHITECTURE.md`.
- Trade-offs: GitLab only, token cost, and it depends on branch-naming conventions.

**27. Fix Price, "Как мы автоматизировали код-ревью благодаря связке Aider + LLM"**
- URL: https://habr.com/ru/articles/963658. Date: 2025-11-06. Author: Konstantin Repin.
- Setup: local rather than CI, read-only, with Aider's history reused on reruns. No internal metrics.
- Models: DeepSeek, Claude and Gemini were chosen for context size. Qwen 3 Coder was dropped for run-to-run variance.

**28. Нетология, "Как ревьюить сгенерированный ИИ код"**
- URL: https://habr.com/ru/articles/1045600/. Date: 18 June 2026 (inferred).
- Cited numbers: Faros AI found heavy-AI teams merged 98% more PRs but review time rose 91%. Stripe agents open over 1,000 PRs per week. Models invent package names in 5–22% of cases.
- Practices: spec files for agents, an AI pass first and then humans for logic and security, and chunking diffs to about 6–7k lines.
- It does not discuss CI itself.

## What is distinctive in this community's approach

1. **Process rigour on flaky tests.** The Russian write-ups treat flaky tests as a managed process: statistical criteria (hh.ru's 7-day median thresholds), SLAs that escalate priority until quarantine, an exclusion list for critical tests, and no automatic exit from quarantine. 2ГИС/Отелло add weekly on-duty QA rotation and alerts on every master retry. Solntsev (Heisenbug) and Звук insist that a flaky test is first an unproven hypothesis about a real bug, and say silent retries and `xfail` hide it. Retries are called a last resort.
2. **Per-test selection over module selection.** Т-Банк built it from per-test coverage, and Циан and Авито use module-graph impact analysis. The motive is that unselective runs reach hours, so they invest in custom tooling. They avoid vendor products: Boishtyan notes Gradle Enterprise was unavailable in Russia and Avito wrote its own metrics plugins. In-house is the default.
3. **Mobile and Gradle dominate**, so JS/TS monorepo detail is thin. The reusable parts are the principles.
4. **Self-hosted hardware is common**, partly from cost and sanctions and partly because GitHub minute quotas ran out (TourmalineCore). Native-arch runners beat emulation by 4–6x.
5. **AI review is cautious.** It is non-blocking, structured, cost-tracked and quorum-gated (Content AI, Сбер, Cloudflare translation). Nobody published real numbers for agent-driven CI load.
6. **Measurement before and after** appears everywhere: Avito's SLA and critical-path dashboards, VK's per-step minutes, Ozon's Gradle Profiler runs.

## Five ideas for a small pnpm TypeScript monorepo on GitHub Actions

1. **Split the 20-minute serial `checks` job and run only the affected packages.**
   - Basis: Циан (about 2 min → 9 s on static analysis, unit tests roughly halved), Lerna/Bamboo, and the Docker Swarm article (`git diff` plus dependency graph).
   - Do: run `pnpm --filter "...[origin/main]"` or `turbo --affected` for lint, typecheck and unit tests, and run the independent checks as parallel jobs.
   - Cost: a change to `packages/shared` still fans out to everything, so keep the full run on main and in the merge queue.

2. **Cache aggressively and measure the hit rate.**
   - Basis: Ozon (build cache about 50–80%), Avito (miss rate 65% → 20%), Yandex (95% hit rate) and KTS (dependency install eliminated).
   - Do: cache the pnpm store keyed on the lockfile, enable a remote task cache (Turborepo/Nx, or a self-hosted one), cache Playwright/Chrome binaries, and use shallow `fetch-depth` where history is not needed.
   - Cost: cache poisoning and staleness need a periodic cold run.

3. **Balance e2e shards by recorded duration, and order the longest first.**
   - Basis: Selectel (even-by-count shards finish at uneven times) and VK (longest-first saved about 4 min).
   - Do: store per-spec durations from CI and assign specs greedily to the four shards, then watch the spread between the fastest and slowest shard.
   - Cost: a small script plus a timing artifact to keep fresh.

4. **Adopt an explicit flaky policy instead of silent retries.**
   - Basis: hh.ru, 2ГИС, Allure, Solntsev.
   - Do: record every failure-then-pass as an event and compute a 7-day pass rate per spec. Move specs below a threshold (hh.ru's 70%) to a non-blocking quarantine job with an owner, a deadline and manual exit only. Keep a never-quarantine list for critical specs, and alert on every retry on main. Allow at most 1–2 CI retries for e2e, with a trace on the first retry.
   - Cost: quarantined specs lose coverage, so track time-in-quarantine as a metric.

5. **Put a merge queue in front of main, and treat agent PRs as a load class.**
   - Basis: Avito's re-validate-before-merge plugin, Shopify's queue (batches of 8, CI on 3 PRs at a time, a failure counts only after repeated consecutive failures), and the Netology article citing Faros AI.
   - Do: use GitHub's merge queue and run the full suite (including the 4-way e2e) only there, with cheaper affected-only checks on the PR. Add a `concurrency` group with `cancel-in-progress` for PR pushes.
   - AI review: if you add it, copy the non-blocking, structured-output, filter-lock-files, risk-tier pattern (Content AI, Cloudflare), with cost tracked per run.
   - Cost: queue throughput is limited by serial CI time, so fix ideas 1–3 first.
