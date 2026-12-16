# Research report: CI/CD speed and reliability, 2024–2026

I found 30+ sources, but the four languages are not evenly covered. The search tool was weak outside Japanese, and Medium and LinkedIn blocked fetches.

- **Japanese:** about 21 sources, most of them read in full.
- **French:** the main Doctolib material was read in full (a podcast and a customer case study). The other items are search snippets, because Medium returned 403 for the Doctolib Medium series, Qonto and Alan.
- **Spanish:** no engineering post from Cabify, Wallapop, Idealista, Jobandtalent, Lingokids, Factorial, MercadoLibre or Nubank surfaced. The Spanish material is Spanish-language retellings of Linear and Moab, plus Glovo.
- **German:** only Zalando's 2026 post turned up. I found nothing from Otto, HelloFresh, Delivery Hero, SAP, Personio, N26, Trivago, heise or Golem. Treat German as unanswered, not as "no practices exist".

Numbers come from the fetched pages unless I mark them "snippet", which means I only saw the search-result excerpt. Several sources say their own results come from one run or mix several changes.

---

## Japanese

**1. Rakus, "Gradle×GitHub Actionsで CI時間を約50%短縮 ジョブ分割の設計と落とし穴"**
- URL: https://speakerdeck.com/takatty/cutting-ci-time-by-50-percent-with-gradle-and-github-actions-job-splitting-design-and-pitfalls
- Date: 2026-05-29, talk at JJUG CCC 2026 Spring.
- Numbers:
  - Test jobs went from 20m50s to 10m40s with a 4-way matrix.
  - The gap between the longest and shortest shard fell from 215 s to about 15 s after re-balancing by measured runtime (about 50 s recently).
  - Lint went from 98 s to 43 s. Its checkout went from about 58 s to 3 s by using `fetch-depth` per job.
  - Dropping `needs: lint` removed about 43 s of serial waiting per run. Over 6 months, 1,856 runs had only 26 lint failures (1.4%).
- Trade-offs: an unbalanced split gives little gain. `git fetch --depth=1 origin main` creates no `origin/main` ref, so Spotless failed until they used a refspec. They also had to verify that the same tests still run after re-partitioning.

**2. Offers (overflow), "月$12を払うか、1700分を浮かすか - テストを実行時間ベースで分割し並列実行する話"**
- URL: https://zenn.dev/overflow_offers/articles/20231001-gh-parallel-rspec
- Date: 2023-10-10.
- Numbers:
  - RSpec went from 38 min to 16 min.
  - Billed time went from 40 to 60 min, which is about $12 a month more.
  - About 1,700 min of waiting saved per month (about 80 releases).
  - 5 parallel jobs on `develop`, 3 on other branches, split by timings stored as JUnit XML from `develop`.
- Trade-offs: GitHub rounds each job up to a whole minute, so they rejected a 30-way split (3–5 min) on cost grounds. Per-second billing would change that answer.

**3. dely (Kurashiru), "GitHub Actionsのmatrix strategyでCI実行時間を改善する"**
- URL: https://zenn.dev/dely_jp/articles/861d6f67bccbd3
- Date: 2025-07-01.
- Numbers:
  - About 30 min down to about half, using a 4-way matrix on AWS CodeBuild runners.
  - Each runner gets its own MySQL to avoid data collisions.
  - 4 images × 4 jobs means 16 Docker Hub pulls per run, against a limit of 100 per 6 h per IP, so they cache images in ECR.
- Trade-offs: sharding broke coverage-report merging and they left it unfixed. The ECR cache expires after 7 days.

**4. markuplint (D-Zero), "ジョブを細かく分けてGitHub Actionsのテストを効率化する"**
- URL: https://zenn.dev/yusukehirao/articles/gh-actions-split-jobs
- Date: 2023-05-05.
- Numbers:
  - Runs went from 10–15 min to 3–5 min with a warm cache, and under 10 min cold.
  - The test matrix grew from 4 to 6 OS and Node combinations.
  - 4 Jest `--shard` slices over 137 files and 1,133 tests.
- Technique: build once on Linux, save the build with `actions/cache` keyed on `github.sha` (`enableCrossOsArchive` lets Windows reuse it), and restore it in every matrix job. Install production-only dependencies before testing.
- Trade-offs: more cache keys to maintain, and Windows install stays the slowest part.

**5. SHE Inc. (hatsu38), "約9000個の自動テストの時間を50分->10分に短縮 Flakyテストを1%以下に抑えた話"**
- URL: https://speakerdeck.com/hatsu38/yue-9000ge-nozi-dong-tesutono-shi-jian-wo50fen-10fen-niduan-suo-flakytesutowo1-percent-yi-xia-niyi-etahua
- Date: 2024-10-25, Kaigi on Rails 2024.
- Numbers:
  - CI went from 50 min (54 in the body) to 10 min.
  - `sleep` calls went from 59 to 13.
  - `test-prof` `before_all` went from 1m24s to 40s, and `let_it_be` from 2m50s to 37s.
  - The Next.js build went from 10 min to about 5 min with `.next/cache`.
  - Flaky math: 30 flaky tests that each fail 5% of the time give only a 21.5% chance that the suite goes green.
- Technique: `parallel_tests` assigns the largest files first to the lightest group. Diagnosis used Playwright traces and video, plus an Allure report with a bot comment.
- Trade-offs: retries can hide flakiness, shared fixtures risk pollution, and `build_stubbed` skips the database.

**6. freee, "自動テスト速度改善 - 自動テストが品質のボトルネックとならないために"**
- URL: https://developers.freee.co.jp/entry/improving-ci-testing-for-next-quality
- Date: 2022-03-28.
- Numbers:
  - About 30 min down to about 10 min (stated as illustrative but taken from real measurements). The suite has about 20,000 examples on 16 RSpec containers.
  - Deleting one legacy suite saved 80 container-minutes, which is 5 min of wall-clock, for a -0.2% coverage change.
  - Load balance went from 33.8 min actual against 17.0 ideal, to 9.5 against 8.6.
  - A shared hook costing 100 ms per test costs about 2 min of wall-clock across 16 containers.
- Technique: skip backend or frontend jobs by changed files. They write skip conditions, not run conditions, so an unknown new file runs everything. A PR comment says which jobs were skipped. Failed jobs are re-run, not the whole pipeline.
- Trade-offs: an earlier skip bug caused a production incident in another repository. File-level splitting means one slow file caps the gain.

**7. freee, "権限管理基盤チームのCIの仕組みと課題"**
- URL: https://developers.freee.co.jp/entry/freee-qa-advent-calendar2024-day20
- Date: 2024-12-20.
- No numbers. API scenarios are selected by PR label matched to labels in `runn`, with a pre-seeded DB dump in S3 and a separate test environment per parallel job. A nightly regression run reports to Slack.
- Trade-offs: a stale dump is accepted. Most labels now mean "run everything".

**8. CyberAgent, "GitHub Actions × AWS CodeBuild でつくる広告配信タグのハイブリッド CI 基盤"**
- URL: https://developers.cyberagent.co.jp/blog/archives/66439/
- Date: 2026-10-26, from an intern.
- Numbers:
  - PR pipeline went from 1,132 s to 551 s (-51%). Cost per run went from $0.38 to $0.14.
  - E2E went from about 14 min to about 4 min with Mocha parallel mode at 4 workers.
  - Benchmark: 4 workers gave a 3.69× speedup at 92% efficiency. 6 workers gave 4.55× at 76% efficiency and about 12.6 GB RSS.
  - The diagnosis found 43 `waitForTimeout` calls and `retries(5)` in 29 places.
- Technique: the workflow runs on GitHub Actions, but only the E2E job runs on a CodeBuild-hosted runner.
- Trade-offs: parallelism hides fixed waits instead of removing them. The GitHub-hosted runner failed E2E (about 32 min, 17 failures), and the cause was never confirmed.

**9. DeNA, "プッツンした人間が AI にダメ出しし続けたら flaky テストが全滅した"**
- URL: https://engineering.dena.com/blog/2026/03/flaky-test-elimination-with-ai/
- Date: 2026-03-17.
- Numbers:
  - E2E failed above 20% on some days.
  - CI went from over 20 min to the low 7-minute range (their goal was 5 min, which they missed).
  - `time.Sleep` calls went from 84 to 3, across 127 files changed, using 4 sessions and 70+ subagents.
- Technique: Claude Code wrote all the code. Sleeps became health-check polling, date-dependent tests got a fixed clock, and a Redis race was removed by changing the data layout. A "don't defer root fixes" rule was kept in persistent memory.
- Trade-offs: splitting the work into small PRs often meant deferring the real fix. The agent favoured its first solution and called errors "unrelated" without checking. Old-format data had to be handled during deployment.

**10. Sansan, "フレーキーテストをCIで検知・アラートさせる仕組みを作った話（JUnit, Vitest）"**
- URL: https://buildersbox.corp-sansan.com/entry/2025/01/07/164549
- Date: 2025-01-07.
- Technique: a failed test is retried once. A "failed once, passed on retry" result becomes a PR comment warning. JUnit uses `test-retry-gradle-plugin`. Vitest's reports hide retries, so they added an `afterEach` hook that appends to a JSONL file.
- Trade-offs: the Vitest hook depends on internals, and the retry lets the build pass.

**11. LayerX, "Self-Maintainable CI ── Go testの失敗をClaudeで自動修復する仕組み"**
- URL: https://tech.layerx.co.jp/entry/self-maintainable-go-test-ci
- Date: 2026-04-02.
- Technique:
  - Move `-race` out of PR CI and onto pushes to `main` (the Go docs put race overhead at 5–10× memory and 2–20× time).
  - Tests call `flakytest.Mark()` with a tracking issue URL, and `testwrapper` retries them up to 3 times.
  - On failures, trimmed logs go to Claude. CODEOWNERS finds the owning team, and a Draft PR proposes the fix. Nothing merges automatically.
- Trade-offs: races and flakes surface only after merge. Retried known flakes stay silent, so they can go unexamined. The article reports no measured results.

**12. SmartHR QA, "自動テストのコストと向き合ってみた"**
- URL: https://speakerdeck.com/qa/zi-dong-tesutonokosutotoxiang-kihe-tutemita
- Date: 2025-10-07.
- Numbers: CI and E2E success went from about 70% to 95%+, and CircleCI credit use was roughly halved.
- Technique:
  - Keep E2E to critical user journeys and push validation checks down to unit and integration tests.
  - Run E2E after merge, not on every branch push.
  - Use CircleCI dynamic config so E2E, frontend and backend tests run only when their own paths change.

**13. Mercari, "Turborepo Remote Cache: Accelerating CI to 'Move Fast'"**
- URL: https://engineering.mercari.com/en/blog/entry/20260216-turborepo-remote-cache-accelerating-ci-to-move-fast/
- Date: 2026-02-17 (written March 2025).
- Numbers:
  - Turbo tasks dropped about 50% and total PR job time about 30% on a large, well-modularised repo.
  - The cache server has about 10 s of cold start, and egress costs $0.08/GiB.
- Technique: runners are ephemeral and self-hosted, so the local cache is lost between runs. The cache server runs inside the job (a custom action starts it, or it runs as a Docker sidecar) with Workload Identity. A GKE service was rejected for cross-region latency and egress cost, and Cloud Run for compute cost.
- Trade-offs: a monolithic app with few internal packages saw no gain, the cold start can cancel the gain on short tasks, and the cache-in-an-action design is unconventional.

**14. Mercari Hallo, "ハロ Web フロントエンドの1年間の改善と学び"**
- URL: https://engineering.mercari.com/blog/entry/20251205-mercari-hallo-frontend-improvements/
- Date: 2025-12-05.
- Numbers: Playwright integration tests in 4 shards take about 10 min. There are no before and after figures.
- Technique: pnpm catalog, `minimumReleaseAge` of 1 week for new packages, and Claude Code Action for self-review before human review.

**15. Mercari Shops, "Shops Monorepo Five Years Later: A Tale of Bazel and Cursor"**
- URL: https://engineering.mercari.com/en/blog/entry/20251202-shops-monorepo-five-years-later-a-tale-of-bazel-and-cursor
- Date: 2025-12-03.
- Numbers: microservice build success was below 50%, and 20+ of 120+ GitHub tasks never ran. The rewrite was one 757-file PR over about 3 months. No timings are given.
- Lesson: a build system nobody owns decays, and rewriting from scratch beat patching the old one.

**16. KDDI Agile Development Center (@yuk046), "その依存キャッシュ、CI を遅くしていませんか？ pnpm で測ったら「キャッシュなし」が最速だった"**
- URL: https://qiita.com/yuk046/items/d6357c96ccf0ccaec5fa
- Date: 2026-12-15. Very relevant to a pnpm monorepo.
- Numbers (self-hosted EC2 runner, about 1,800 packages, 2.2 GB `node_modules`):

  | Strategy | Cache hit | Cache miss |
  |---|---|---|
  | No cache | 51 s | 51 s |
  | Traditional cache | 67 s | 208 s |
  | pnpm store only | 59 s | 219 s |

  - The hit rate in CI history was 54%.
  - Cache upload ran at about 10.7 MB/s against about 40–44 MB/s for download.
- Reasoning: restore is sequential (download, then extract), while a fresh install overlaps fetching and extraction. A cache also skips pnpm's install-time provenance checks.
- Rule of thumb: a cache pays off only when restore beats a clean install, the hit rate is high, and the skipped work is on the critical path. The author says some explanations are estimates.

**17. Zenn team, "ZennのE2Eテスト基盤をリプレイスしました"**
- URL: https://zenn.dev/team_zenn/articles/zenn-e2e-replace-to-playwright
- Date: 2024-01-31.
- Numbers: CI went from 6–8 min to 2–3 min, with 8 workers on an 8-core larger runner and about 50–60 tests. `node_modules` restore takes about 10 s against about 90 s for `yarn install`.
- Technique: seed data through APIs, not the UI, and run the Next.js dev server instead of a production build. Retries are 2 in CI, with trace and video on first retry.
- Trade-offs: the dev-mode server is not what ships, and they did not use sharding.

**18. Qiita @gerrard15, "Playwrightを6並列にしても6分台。GitHub Actionsの待ち時間を約3分に縮めた話"**
- URL: https://qiita.com/gerrard15/items/aa584d7780810752e367
- Date: 2026-11-30.
- Numbers: wall-clock went from 6m44s (1 job, 6 workers) to 5m06s (4 shards waiting on `checks`) to 3m12s (`checks` and the shards started together).
- Technique: 4 shards with one worker each. They removed `needs: checks` and used the Playwright Docker image (Chromium install had taken 25 s to 2m17s). `fail-fast: true` is on.
- Caveat: a single run, with several changes mixed together.

**19. atama plus, "コードレビューのボトルネックを\"する側\"と\"される側\"の両面から解消する"**
- URL: https://zenn.dev/atamaplus/articles/resolve-review-bottleneck
- Date: 2026-05-12. This is the agent-volume source.
- Numbers (about 10 developers using Claude Code, Codex and Devin):

  | Month | Merged PRs | Median lead time |
  |---|---|---|
  | 2025-11 | 201 | 14.2 h |
  | 2026-03 | 535 | 4.3 h |

  That is about 2.7× the merged PRs and about one-third the lead time. The author flags a pre-launch rush as a confounder.
- Technique: size labels by Claude Haiku in GitHub Actions, auto-approval only for XS and S PRs rated green, daily reviewer assignment, and a post-merge sweep by Devin three times a week. They did not adopt auto-merge.
- Trade-offs: reviews by the model that wrote the code tend to be lenient, and approval cannot be undone through the API.

**20. Zenn @dtakamiya, "PRが3倍になったのにリリースが増えない — AI時代のボトルネック移動と処方箋"**
- URL: https://zenn.dev/miyan/articles/ai-driven-dev-org-speed-illusion-2026
- Date: 2026-04-10.
- It is an opinion piece that cites Faros AI (PRs +98%, review time +91%, PR size +154%), DORA 2024, and the METR trial (developers 19% slower while feeling 20% faster).
- Prescription: cap work in progress at about team size × 1.5. The vendor figures are unreliable, and the 74% wait share is the author's unshown measurement.

**21. Secondary Japanese items (snippet-level only)**
- Money Forward, CircleCI parallelism with Jest, 5m22s down to 1m43s (-69%), and not 1/8 because of skew and setup (2022): https://moneyforward-dev.jp/entry/2022/10/19/improve-web-performance-for-camid/
- Mercari: Android parallel runs from 9 h to about 30 min, and iOS snapshot jobs from 17 to 8 min: https://engineering.mercari.com/en/blog/entry/20211210-merpay-android-test-automation/ and https://engineering.mercari.com/blog/entry/20201220-ios-snapshot-testing/
- Cookpad: a move to CodeBuild made the Android build about 3× slower because the Gradle cache was lost, then about 1.5× with an S3 cache (2020): https://techlife.cookpad.com/entry/2020/01/30/100000
- LayerX, flaky DB migration tests fixed by giving each service its own database: https://tech.layerx.co.jp/entry/2025/03/07/141527
- A Zenn piece on cutting CI to 5 minutes has assumed, not measured, numbers, so ignore it: https://zenn.dev/gaku1234/articles/github-actions-build-time-5min

---

## French

**22. Doctolib, "Optimizing Rails Tests at Doctolib Scale" (On Rails podcast, Florent Beaurain)**
- URL: https://podcast.rubyonrails.org/2462975/episodes/17891804-florent-beaurain-optimizing-rails-tests-at-doctolib-scale
- Date: 2025-10-07.
- Numbers:
  - 84,000+ tests per commit, up from about 5,000 eight years ago.
  - Over 130 CPU-hours per full run, about 315 servers at peak, and a pipeline of 40–45 min.
  - Unit-test time was about 30% DB resets and about 50% factories. One engine went from about 7 min to under 1 min.
  - About 20,000 E2E tests, whose count is now capped. Roughly 70–75% of flakiness comes from React front-end races.
- Technique:
  - Run only the tests affected by a diff.
  - Use transactions instead of table truncation.
  - Fall back to Rails fixtures with `factory_fixtures`.
  - Modularise the monolith with Packwerk.
  - Score flakiness, auto-skip tests that fail twice in a row, and use Capybara Lockstep to sync with the front end.
  - The migration to the new test framework took about 3 months.
- Trade-offs: the rewrite lost some performance for compatibility. Packwerk's strict modules are a "chimera" in practice. E2E flakiness and cost are why they cap E2E growth.

**23. Doctolib, "Doctolib accélère la productivité des développeurs grâce à Claude Code"**
- URL: https://claude.com/customers/doctolib (French version at https://claude.com/fr/customers/doctolib)
- Date: covers Jan–Sep 2026. This is a vendor case study.
- Numbers: 47% more PRs per engineer, change lead time down 25%, and remote agents open 10% of all PRs. The page gives no CI duration.
- Technique: headless agents run in GitHub Actions, and a multi-agent risk assessment decides how much review each change needs.

**24. Doctolib, the Medium series on flaky tests (snippet-level, Medium returned 403)**
- URLs: https://medium.com/doctolib/hunting-flaky-tests-at-doctolib-6686944ab426, https://medium.com/doctolib/continuous-improvement-of-our-flaky-hunting-process-189528a1f540, https://medium.com/doctolib/elements-in-motion-4d7c9f264b8, https://medium.com/doctolib/flaky-tests-caused-by-a-production-bug-fix-the-flakiness-not-the-bug-99cc319681c1
- Detection: retry each failed test and send a Sentry event if a retry passes.
- Cause: animations and elements in motion account for about 25–30% of flakiness.
- Process: an early version had no dedicated time to fix flakes, so they piled up. The 2019 post argues that a flaky CI is critical whatever the underlying bug is.

**25. Doctolib, "Scaling our CI to 14k+ E2E Browser Tests" and "Switching to Heroku CI" (snippet-level)**
- URLs: https://medium.com/doctolib/scaling-our-ci-to-14k-e2e-browser-tests-fa2ae2282978, https://medium.com/doctolib/switching-to-heroku-ci-67298aee7790
- Each E2E run is one Kubernetes job with parallelism up to 832, workers pull from RabbitMQ, and the E2E tests were 80% of CI duration.
- Heroku CI (2019) limits a build to 16 parallel dynos, and the 4-minute setup phase is billed 16 times.

**26. Theodo, "Comment diviser par 2 votre temps de CI grâce à ces simples astuces" (snippet-level)**
- URL: https://www.welcometothejungle.com/cs/companies/theodo/featured/comment-diviser-par-2-votre-temps-de-ci-grace-a-ces-simples-astuces-b34b807d
- Date: about April 2025. The page itself loaded only a generic site shell, so I have only the search snippet.
- Numbers: integration tests took 51 min of one ticket's 2.5-hour window. Removing the coverage job and running SonarQube in parallel with the tests saved 7 min.
- Trade-off: coverage on the SonarQube dashboard fell to 0% in CI.

**27. Qonto, "Avoid becoming the team that can't release" (snippet-level)**
- URL: https://medium.com/qonto-way/avoid-becoming-the-team-that-cant-release-4ad9998ee6c9
- Date: 2023-07, a 60-engineer web team.
- Going from 2 to 10 test jobs created runner queues of up to an hour. They responded by tracking pipeline duration, queueing and unexpected failures with alerts, aiming for zero test failures on `master`.

**28. Alan, "From Gut Feeling to AI assisted: How We Automated Flaky Test Investigation" (snippet-level)**
- URL: https://medium.com/alan/from-gut-feeling-to-ai-assisted-how-we-automated-flaky-test-investigation-4c3ccb274f65
- Date: about a year old.
- Technique: `pytest-randomly` with logged seeds so a CI failure can be replayed locally, plus a CLI and an AI-assisted workflow that tries to reproduce a failure and propose a fix.

I found nothing from BlaBlaCar (only an old QA post), Back Market, Criteo (only an older retry-3-times anecdote), Datadog FR, Malt or OVHcloud.

---

## Spanish

**29. Moab, "Subminute CI", via Ecosistema Startup, "Moab, el ERP que bajó su CI a menos de 1 minuto"**
- Spanish retelling: https://ecosistemastartup.com/?p=137919 (2026-12-02). The original is engineering.moab.com/posts/subminute-ci, which I did not fetch.
- Numbers: median CI under 1 min on a monorepo with millions of lines. The first pytest-xdist attempt timed out after 3 h.
- Technique:
  - Initialise the app once, freeze it, then fork it per vCPU.
  - Distribute tests by historical runtime, and within a runner by longest processing time.
  - Tests without history are assigned by hash.
  - Run checks as separate jobs so nothing serialises.
  - Keep a persistent volume with a git mirror and Docker images, and restore the dev DB from an S3 snapshot.
  - Skip migrations and Semgrep unless the diff needs them.
  - Two 16-vCPU machines boot faster than one 32-vCPU machine.
- Trade-off: they deliberately do not use diff-based test selection, because it is a financial system where the speed gain did not justify the risk.

**30. Linear, "AI coding has made CI a bottleneck, so we reworked ours to keep up", via Ecosistema Startup, "Linear bajó el CI de 6 a 5 minutos con tests cuadruplicados"**
- Spanish retelling: https://ecosistemastartup.com/?p=109979 (2026-09-21). The original is linear.app/now/ci-bottleneck-reworked, which I did not fetch.
- Numbers:
  - Tests grew about 4× (about 2,000 new tests a week) while PR wait fell from 6+ min to about 5 min.
  - Third-party runners gave a 34% average speedup, and `tsgo` cut typecheck 73%.
  - Shallow fetch took one job from 94 s to 20 s. Slowest shard went from 300–379 s to 195 s, with shards going from 4 to 8.
  - Merging seven short checks into two concurrent jobs saved about 87,000 runner-minutes a month (11.8% of CI usage).
- Technique: a filtered pnpm install (16–18 s) beat restoring the `node_modules` cache (28 s), so they dropped that cache. Postgres is baked into a base image. `isolate: false` is opt-in per project for Vitest. A composite action replaces `actions/checkout` with retries.
- Trade-offs: vendor dependence, shared module state between tests, and more custom actions to maintain.

**31. Glovo, "Optimize Android Development: Top Techniques to Reduce Gradle Build Time" (snippet-level)**
- URL: https://medium.com/glovo-engineering/accelerate-your-android-development-top-techniques-to-reduce-gradle-build-time-part-i-of-ii-4f35aa4a1a17
- About three years old, and in English.
- PR checks went from about 1 h to about 15 min. A remote cache cut CI build time by about half.

I found no Mercadona Tech post beyond the one you already read, and nothing from Cabify, Wallapop, Idealista, Jobandtalent, Lingokids, Factorial, MercadoLibre or Nubank.

---

## German

**32. Zalando, "Client-Side Load Balancing at a Million Requests Per Second" (CI part)**
- URL: https://engineering.zalando.com/posts/2026/06/client-side-load-balancing.html
- Date: 2026-06-23, in English.
- Numbers: build caching cut build time from 21 to 12 min. Median deployment went from 289 to 128 min. Over 40 manual traffic steps collapsed into one CI/CD step.
- Technique: manual approval gates were replaced by a staged region rollout (test, eu-0, eu-1, eu-2), where the small regions act as the alarm buffer.
- Trade-off: it relies on automated alarms, and the team needed time to trust the new pipeline.

**33. Otto, "Process automation and continuous delivery at otto.de" (2015, old)**
- URL: https://www.otto.de/jobs/en/technology/techblog/blogpost/process-automation-and-continuous-delivery-at-otto.de_2015-11-24.php
- It is only a pyramid-shape principle: run many fast JavaScript unit tests first so fewer Selenium tests are needed at the end. It is not a 2024–2026 source.

No German-language article on CI acceleration, flaky tests or build caches surfaced, and nothing from heise or Golem. Searching those sites by hand is worth a try.

---

## Cross-community sources worth knowing (English, outside the four languages)

- Anthropic, "Agentic coding is straining CI. Here's how we scaled test impact analysis at Anthropic": https://claude.com/fr/blog/agentic-coding-is-straining-ci-heres-how-we-scaled-test-impact-analysis-at-anthropic
  - Date: 2026-09-14.
  - CI jobs grew 25× in six months.
  - The test-selection service's fixes lasted 29 days, then under a day, until a redesign around a journal with per-test history.
  - Lesson: plan for 10–25× load and design the CI backend for it.
- Samsara: a merge queue makes flakiness worse, because one failure restarts every run behind it, so they fixed flakiness first: https://www.samsara.com/ca/blog/improving-ci-cd-with-a-focus-on-developer-velocity

---

## The 5 most applicable ideas per community

### Japanese
1. **Split by measured runtime, not by file count.** Offers stores `develop`'s JUnit timings. Rakus got its shard gap from 215 s to about 15 s, and Doctolib sorts largest-first. Re-measure the spread after each re-split.
2. **Take `needs:` edges off the critical path.** Rakus removed lint-before-test after finding lint failed in only 1.4% of runs. Linear merged seven short checks into two jobs. gerrard15 went from 5m06s to 3m12s by starting E2E at the same time as `checks`. This addresses your 20-minute serial job directly.
3. **Measure the cache against no cache.** KDDI found no cache was fastest for pnpm (51 s against 67 s on a hit and 208 s on a miss). Linear also dropped its `node_modules` cache.
4. **Use skip-by-path with a safe default.** freee writes skip conditions, so unknown files run everything, and it comments on the PR what was skipped. SmartHR moved E2E to after merge and path-scoped it.
5. **Count `sleep` and `waitForTimeout` as the flake root cause.** DeNA went from 84 to 3 and CI from over 20 to the low 7-minute range. CyberAgent found 43 fixed waits plus `retries(5)` in 29 places. Add Sansan-style retry-passed warnings so retries surface flakes instead of hiding them.

### French
1. **Auto-skip a test that fails twice in a row, with a flakiness score** (Doctolib). Also pin a retry-passed event to a tracker, as Doctolib's Sentry signal does.
2. **Run only tests affected by the diff, and cap E2E growth.** Doctolib keeps its E2E count flat at about 20,000. It is the one source that reports what share of flakiness comes from front-end races (70–75%), which is where a headless-Chrome suite is likely to hurt.
3. **Fix the dominant flake class, not individual flakes.** Moving or animating elements were 25–30% of Doctolib's flakiness, and a lockstep helper that syncs with front-end state beats sleeps.
4. **Hide non-gating jobs behind the tests** (Theodo: SonarQube in parallel, coverage job removed, 7 min saved). Plan for the coverage-dashboard trade-off.
5. **Randomise test order with a logged seed** (Alan's `pytest-randomly`). In Node, `node:test` has no direct equivalent that I confirmed, so this one may need a custom runner.

### Spanish
1. **Freeze the initialised app and fork it per vCPU** (Moab). Warm-start the app once, then fork workers.
2. **Prefer two small runners to one large one** (Moab: faster boot).
3. **Shave per-shard setup** (Linear: filtered pnpm install, Postgres in a base image, shallow fetch, skip checkout where no working tree is needed). Setup per shard fell from 110–140 s to 67–73 s.
4. **Shard count follows the critical path.** Linear went from 4 to 8 shards and cut the slowest shard from 300–379 s to 195 s. Your E2E suite is already sharded 4 ways, so check whether it is the longest job.
5. **Plan for volume.** Moab keeps its median CI under a minute while adding tests. Anthropic's finding of 25× CI jobs argues for the same thing.

### German
The German pool is too thin to rank five. The few transferable points:
1. Build caching on a pipeline cut 21 to 12 min (Zalando).
2. Remove manual gates and replace them with staged rollout and alarms.
3. Take any German-language advice from Otto's 2015 pyramid principle (fast unit tests first), with the caveat that it is old.
4. Samsara's lesson, in English, that a merge queue amplifies flakiness, so fix flakes first.
5. Search heise, inovex and codecentric by hand, because my search tool did not index them.

---

## Distinctive compared with common English advice

- **Cost-aware sharding with a hard stop.** Offers worked out that per-minute rounding makes a 30-way split not worth it. CyberAgent measured parallel efficiency (92% at 4 workers, 76% at 6) and stopped at 4. English advice usually just says "add shards".
- **Anti-cache evidence.** KDDI and Linear both show a cache can be slower than a clean install, and KDDI notes the cache also skips pnpm's supply-chain checks.
- **Skip conditions, not run conditions** (freee), with a PR comment listing what was skipped.
- **Hybrid CI.** CyberAgent keeps GitHub Actions as the orchestrator and sends only the heavy E2E job to a pay-per-use CodeBuild runner.
- **AI as flake remover, with a human gate.** DeNA used agents to remove nearly all sleeps. LayerX moves `-race` to `main` pushes and opens Draft PRs that a person reviews.
- **Move E2E off the per-push path** (SmartHR), instead of making it faster.
- **Review is the agent-era bottleneck, not CI.** atama plus (2.7× PRs, one-third the lead time) and the Faros-cited figures point at review. Only Anthropic and Linear put CI itself under strain, and they redesigned test selection and shard setup for 10–25× load.
- **Deliberate no to test selection** (Moab), on risk grounds, while Doctolib embraces it. The choice depends on how much a missed regression costs.

## Gaps
- No Spanish, French or German source gave a clean merge-queue measurement.
- Numbers from the sources marked snippet-level are unverified.
- Linear and Moab are retold in Spanish, so the Spanish-language coverage is thinner than the count suggests.
