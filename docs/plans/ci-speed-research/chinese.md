# CI/CD speed and reliability in Chinese tech, 2024–2026

## Caveat on coverage
The search tool is US-only, so Chinese queries returned a thin sample. I opened and read every source below, except where a line says otherwise.

- **Big-company primary sources:** there are few recent ones on JS or monorepo CI. Most are older (ByteDance 2024, Meituan 2018, Tencent 2023, Alibaba Cloud 2021).
- **Recent material:** the 2025–2026 items are mostly practitioner posts that republish the same ideas. Some are individual contributors on vendor community sites, not company engineering teams.
- **Not verified:** I found no Trae or Tongyi Lingma team write-ups on CI load. The Anthropic CI story reached me only through a secondary summary (item 17).

## Findings

### A. Build acceleration and caching

1. **ByteDance Web Infra, "Rust 引领前端基建新潮流：字节跳动的深度应用实践"** (InfoQ, 2024-09-06, from a QCon Beijing 2024 talk)
   - URL: https://www.infoq.cn/article/V10gup6lMqU0oiGlRKYc
   - **Numbers:**
     - Internal teams report about 10x faster CI and local builds after moving to Rspack.
     - The aPass monorepo had a ~30 min key build, which made a check on every merge impractical. With an Rspack workflow it takes 1–2 min. The workflow emits a JSON build manifest that flags duplicate packages and size regressions.
     - External cases quoted: Discord 11 min to 3 min; a legacy monolith ~1 h to 9 min.
   - **Trade-offs:**
     - esbuild failed for web: heavy plugin use, weak HMR and chunk-splitting regressions.
     - Shipping compiled binaries makes debugging harder.
     - Rust has a learning curve.
     - The talk gave no cache hit rates.

2. **"前端 Monorepo 构建提速方法论：环境、任务、工具、产物四层拆解"** (Juejin, CinseYoung, 2026-12-08)
   - URL: https://juejin.cn/post/7716747648963051558
   - **Practice:** four layers.
     - Environment: persistent pnpm store, `--frozen-lockfile --prefer-offline`, persisted Nx cache directory.
     - Tasks: Nx content-addressed caching with tight `inputs` and real `outputs`.
     - Tooling: Rust bundlers.
     - Artifacts: chunk splitting.
   - **Numbers:** none for before and after. It measures cold, hot and incremental builds separately, and the team rolled the change back twice.
   - **Trade-offs:**
     - They dropped `affected`, because shallow clones break it, and use a full build plus cache.
     - A wrong `outputs` path gives silently missing artifacts on a cache restore.
     - A stale cache can hide misconfiguration.
     - Rust tooling is stricter and bit them (CSS minifier, barrel files, duplicate plugins).

3. **Tencent Cloud developer community, "如何挖掘 Bazel 的极致性能"** (author Sun Xiong, published 2023-07-25)
   - URL: https://cloud.tencent.com/developer/article/2310246
   - **Numbers:** CI without incremental builds typically speeds up by more than 70%, sometimes about 90%, with remote cache and remote execution. This is the author's own observation, with no absolute timings.
   - **Worked example of when caching hurts:** 500 ms action, 200 ms upload, 100 ms download and a 30% hit rate make the cache slower than running locally.
   - **Trade-offs:**
     - Remote execution needs a scheduler and worker cluster.
     - Persistent containers trade security for speed.
     - Clean CI containers force full rebuilds.

4. **Alibaba Cloud Yunxiao docs, "流水线中多种构建任务加速实践"**
   - URL: https://help.aliyun.com/zh/yunxiao/user-guide/accelerate-build-processes-for-package-management-tools
   - Undated.
   - **Practice:** build time is mostly dependency fetch plus compilation.
     - Cache `~/.npm` or `~/.yarn` via a custom pipeline cache and install with `--prefer-offline`.
     - Use mainland mirrors (npmmirror, goproxy.cn).
     - Copy overseas base images into a regional registry.
   - **Numbers:** none.
   - **Trade-off:** you maintain your own image copies, and `--prefer-offline` can serve stale packages.

5. **Meituan (Dianping mobile), "MCI：移动持续集成在大众点评的实践"** (2018-07-12; old but concrete)
   - URL: https://tech.meituan.com/2018/07/12/mci.html
   - **Numbers:**
     - iOS builds had grown from 20 min to over 60 min; binary integration cut compile time ~60%.
     - Android had grown from 5 min to 11 min; the same change cut compile time ~50%.
   - **Practice:** pin dependency versions to avoid recursive resolution, link prebuilt binaries, download in multiple threads, cache binaries on CI servers.
   - **Trade-offs:** you need a binary publishing step, and pinned versions mean components no longer upgrade on their own.

### B. Precise testing and test selection

6. **ByteDance Quality Lab, "字节跳动精准测试实践，SmartEye背后的设计逻辑"** (Volcengine developer community and InfoQ; no date shown)
   - URL: https://developer.volcengine.com/articles/7599493947916582938 (InfoQ copy: https://www.infoq.cn/article/uqnsuc3zm04ydwcjo132)
   - **Method:**
     - Per-case dynamic coverage feeds a code-to-case inverted index.
     - CodeGraph static call chains map an MR diff to impacted code.
     - An ML ranking model, plus a diversity factor, picks the cases to run.
   - **Numbers:** about 40% efficiency gain on a typical business line, while the article says defect interception stays at 100% of what the full suite finds. It recommends 1,000+ cases a day. No before/after figures.
   - **Trade-offs:** depends on call-chain accuracy and coverage history, and the diversity factor deliberately favours busy modules.

7. **Alibaba Cloud Yunxiao, "分布式精准测试与增量覆盖率测试提效实践"** (Alibaba DevOps Practice Guide 13, 2021-07-05)
   - URL: https://developer.aliyun.com/article/785072
   - **Numbers:**
     - A project with 10,000+ unit tests went from 4+ hours of CI to under 30 min with distributed execution.
     - A core product went from 3,700+ cases per CI run to only the affected ones. It ran about twice as fast, and the scope shrank to under 1/6.
   - **Practice:** a case-to-method baseline built by bytecode injection or AST. Incremental coverage (covered changed lines over changed lines) is a pipeline gate, in place of a global coverage target.
   - **Trade-offs:** needs a maintained baseline, new code with no linked tests is missed, and distributed runs need independent cases.

8. **Hogwarts Test Dev Academy on the Alibaba Cloud community, "精准化回归测试：大厂实践与技术落地解析"** (2025-08-27)
   - URL: https://developer.aliyun.com/article/1679193
   - **Numbers:**
     - Tencent: about 50% less test time.
     - Sogou: change-related tests are 30% of the suite, with about 60% better regression efficiency.
   - **Reliability:** it is a secondary roundup. Alibaba, JD and ByteDance get no figures.
   - **Trade-off:** selection can miss defects a full run would catch, and risk models depend on defect history.

9. **lijianfei.com, "如何让每天 300 轮 CI 提速 50%？Ekstazi 与 Google TestSage 精准测试顶会论文研读"** (2026-09-16; a Chinese reading of two papers, not a company)
   - URL: https://lijianfei.com/post/ekstazi-google-testsage-regression-test-selection-papers/
   - **Numbers:**
     - Ekstazi (file-level, checksum-based): 32% less build time on average, up to 54%.
     - Google TestSage: the pre-submit gate skips over 55% of tests and cuts compute core-hours by more than half.
   - **Trade-off:** method-level analysis can cost more than running everything. File-level checksums are cheap and give a real end-to-end gain.

### C. Flaky tests and stability

10. **Hogwarts Test Dev Academy on the Alibaba Cloud community, "Flaky 测试别急着删：给它建一条自动隔离（quarantine）流水线"** (2026-09-15)
    - URL: http://developer.aliyun.com/article/1763677
    - **Setting:** about 400 e-commerce API and e2e cases on GitHub Actions, with 3–5 random failures a day.
    - **Practice:**
      - Probe a test by running it 10 times on a fixed commit, with no retries and no random order. All failures means BROKEN (it blocks). Mixed results with a failure rate of 20% or more means quarantine.
      - Only probe tests that failed non-deterministically in the last 7 days.
      - State machine: WATCH, then QUARANTINE (a separate daily pipeline, `continue-on-error`), then RETURN after 5 straight green days. After 14 days in quarantine it escalates to an auto-opened issue with an owner.
      - A test that fails within 3 days of returning goes back to quarantine.
      - The main pipeline never auto-retries, so red always means a real failure.
      - Quarantine alerts go to a daily digest only.
    - **Trade-offs:** an extra pipeline, a state ledger, and about 10 reruns per probed case. The author marks the thresholds as estimates. Quote: "隔离不是缓刑，是转诊".

11. **Tencent Cloud community, "持续集成中自动化测试频繁误报怎么办"** (2025-09-17, pseudonymous column)
    - URL: https://cloud.tencent.com/developer/article/2568666
    - **Practice:** three layers.
      - Prevention: stable locators, explicit waits, per-test data isolation, mocking third parties.
      - Detection: classify failures as environment, script or defect, retry only recoverable errors, mark environment failures "unstable" instead of blocking.
      - Feedback: a known false-positive pattern base, reviewed weekly.
    - **Numbers:** an anonymous e-commerce case claims false positives fell from 40% to 3% and CI blockage dropped 80%. There is no methodology, so treat it as unverified. The targets (false positives under 5%, triage under 10 min) are goals, not results.

12. **Juejin, "AI for Testing 提效实战·执行自动化（三）：把 AI 接进 CI"** (2026-10-15)
    - URL: https://juejin.cn/post/7696450345805283343
    - **Practice:**
      - A GitHub Actions `ai-triage` job runs only on failure and posts a PR comment classifying each failure as defect, flaky, environment or script. It is non-blocking and has a fallback.
      - A rules layer comes first and the LLM second.
      - Flaky evidence comes from rerun history and pass rate. A safety rule stops a UI regression being written off as flaky when a locator changed.
      - Flaky tests go to a quarantine lane with a 14-day fix window.
      - Autonomy levels: L1 read-only, L2 reversible tagging and quarantine, L3 code edits off by default.
    - **Numbers:** setup takes about 30 min. The cited reference project reports ~90.7% accuracy on 150 labelled failures, but that is its own data.
    - **Trade-offs:** CI logs may hold business data (use an internal model), fork PRs have no secrets, and model JSON can be invalid.

13. **Alibaba Cloud community, "质量与效率并重，测试左移助力块存储技术研发"** (2022-08-19)
    - URL: https://developer.aliyun.com/article/1488714
    - The page body did not load, so I rely on the search snippet only.
    - **Claim:** among 10,000+ gate cases, 3 cases at a 90% pass rate drop the overall pass rate to about 72%. It argues flaky cases should run more often than stable ones and rank below production bugs but above new features.

### D. Merge queues, sharding and runners

14. **Linear's CI rebuild, "AI写代码暴增4倍测试集：Linear重构CI流水线将单测试机时缩短50%"** (ic.work, 2026-09-22; Chinese retelling of Linear's post)
    - URL: https://www.ic.work/article/linear-reworks-ci-bottleneck-for-ai-agents
    - **Numbers:**
      - The test suite grew almost 4x.
      - PR wait went from over 6 min to just over 5 min.
      - Machine time per test run fell about 50%.
      - Median type-check time fell 73% after replacing tsc with tsgo.
      - Lint: API module -68%, whole repo -55%.
      - Gate job median load fell from 26 s to 8 s.
      - Moving off hosted runners cut average task time 34% (up to 52% for TS compilation).
    - **Practice:** third-party runners with faster cores and a custom cache network, Oxlint, blobless sparse clones, and sharding by historical timing.
    - **Trade-offs:**
      - Disabling process isolation to reuse module caches costs test isolation.
      - A larger suite does not validate AI-written code.
      - Agents iterate in small steps and so hit central CI hard. The article suggests local sandboxes.

15. **OpenAI Hub, "AI 编程为何让 CI 成为新瓶颈：Linear 重做持续集成系统"** (2026-09-22)
    - URL: https://www.openai-hub.com/news/2118/
    - **Advice:**
      - Optimise queue wait before execution time.
      - Return fast checks first.
      - Shard by history.
      - Keep separate dependency, build and test-result caches with real-input keys.
      - Run affected tests per PR and the full suite at merge or on a schedule.
      - Track P50/P95, queue wait, cache hit rate, retry rate and cost per change.
    - **Warning:** smaller teams should first fix fast feedback, flaky tests and cache hits. Its illustrative example: 10 shards cut 20 min to 2 min, but one 8-min shard pins the pipeline at 8.

16. **xirong/my-git, "merge-queue-practices.md"** (a Chinese GitHub notes repo, undated)
    - URL: https://github.com/xirong/my-git/blob/master/10-company-practices/merge-queue-practices.md
    - **Warning:** despite the folder name, it covers no Chinese company. It only summarises GitHub, Buildkite and Mergify.
    - **Practice:** the queue tests the post-merge combination (A+B+C), and CI must also trigger on `merge_group`.
    - **Rollout order:** branch protection, stable required-check names, `merge_group` support, a pilot, then measure queue time, failure rate and cost.
    - **Trade-offs:** flaky tests cause repeated queue failures, slow CI makes backlogs worse, and you need an emergency bypass path.
    - **Gap:** I found no Chinese company write-up on a merge queue.

### E. AI-generated change volume

17. **Sina, "Claude包揽80%代码，CI系统如何扛住？"** (https://k.sina.com.cn/article_7880068204_1d5b04c6c06801homm.html; a sibling piece: https://sina.cn/detail/nishrau8195637)
    - **Unverified:** the page returned "article no longer exists". The search snippet claims Anthropic said Claude writes 80% of its code, CI jobs grew 25x in six months, and three emergency patches failed before a rebuild.
    - Do not rely on those numbers without the original.

18. **Juejin, "代码量涨 30% 软件却没多：AI 编程提效的验收瓶颈怎么破"** (2026-10-24)
    - URL: https://juejin.cn/post/7699871906405728298
    - **Claim:** AI raised code output about 30%, but delivery barely moved (the figure is second-hand). The bottleneck is acceptance.
    - **Recommended gates:**
      - Focused senior review on core paths.
      - Independent CI checks rather than trusting the agent's "tests pass" (coverage thresholds, static analysis, contract tests on critical paths).
      - Senior engineers arbitrate which AI changes merge.
    - **Trade-offs (my inference):** review becomes a single point of delay, and coverage gates can give false confidence on exception branches.

19. **CK Huang, "凌晨2点，我的PR被AI秒批了：从手搓脚本到企业级多Agent协作架构实践"** (2026-07-15; Alibaba Cloud LoongSuite team using AgentTeams)
    - URL: https://www.ckhuang.com/2026-07-15-agentteams-github-manager-practice/
    - **Practice:** an agent runs PR review, CI fixes and issue triage around the clock, driven by five cron jobs and 11 skills.
    - **Failure modes:**
      - Rubber-stamping: it approved PRs after checking only file names and CI status. The fix was an SOP requiring line-level diff review.
      - Silent timeouts reported as success. Check business outcomes, not exit codes.
      - It re-processed its own comments, so filter by its own identity.
    - **Numbers:** almost none. Contributors lose interest after about 48 h without a real response.

20. **DEV Community (Chinese), "AI 生成的 PR 越来越多，如何用自动化门禁挡住不靠谱的提交"**
    - URL: https://dev.to/lvyafei2026coder/ai-sheng-cheng-de-pr-yue-lai-yue-duo-ru-he-yong-zi-dong-hua-men-jin-dang-zhu-bu-kao-pu-de-ti-jiao-524j
    - Only its search summary was read, not the full page.
    - **Practice:** do not trust an agent saying "tested". Enforce full unit tests, lint and a coverage baseline in CI, and auto-label and return failures.
    - **Staged rollout of agent autonomy** (from the search summary of related posts): observe first, then allow fixes, then pre-production checks, then limited auto-merge for low-risk PRs.

## What is distinctive in the Chinese practice

- **Precise testing (精准测试) is a mainstream topic.**
  - It is a named discipline with its own platforms (SmartEye, Yunxiao's baseline).
  - It combines dynamic coverage, static call graphs and, at ByteDance, an ML ranker, whereas the usual Western advice is `affected` plus cache.
  - Incremental coverage (changed lines covered) is a standard CI gate in place of a global percentage.
- **Parallelism is first brute-forced.** Distributed or sharded execution comes before selection (4 h down to 30 min), and scale is bought with compute, often internal clusters or in-house tools (Rspack, yadcc, Bazel clusters).
- **Network realities shape the advice.** Mirrors (npmmirror), regional image copies and `--prefer-offline` appear in the docs themselves. Overseas fetch latency is a first-class CI cost.
- **Flaky governance is a process and state ledger more than a tool.** Examples are an expiry date on each quarantine, an owner, an escalation, and a test of whether a failure is a probability or a certainty. Retries are tolerated only if tagged.
- **Build-tool replacement as the speed lever.** Rust (Rspack, Oxlint, tsgo) is the main lever for front-end speed, more than a better cache.
- **Merge queues are not in my results.** I found no Chinese company writing about them. Gates (MR checks plus coverage) and "AI claims done, CI must independently verify" dominate the AI-era discussion.

## Five ideas for a small pnpm TypeScript monorepo on GitHub Actions

1. **Split the 20-minute serial checks job.** Run type-check, lint, unit tests and build as parallel jobs. Move the type-check and lint to faster tools (tsgo and Oxlint gave Linear 73% and 55–68% cuts). Put the fast failures first. This is the cheapest big win for your 18/30 min median/p95.
2. **Shard by historical timing, not by count.** For your 4-way e2e, rebalance from recorded per-spec durations. One slow shard pins the pipeline (Linear, Playwright sharding posts). Check how uneven your four shards are first.
3. **Quarantine with expiry instead of retrying.**
   - Add a probe (rerun N times on a fixed commit) and a separate non-blocking daily lane.
   - Give each quarantined test an owner and a 14-day escalation to a ticket.
   - The main pipeline never auto-retries, so red means real. Tag any retry-then-pass as flaky and track it.
4. **Cache by real inputs.**
   - Cache the pnpm store (not `node_modules`) with `--frozen-lockfile --prefer-offline`.
   - Cache build outputs with turbo or Nx content hashing. Declare `inputs` narrowly and check `outputs` paths.
   - Verify a cache restore by deleting the outputs.
   - Keep the full-build-plus-cache approach if shallow clones break `affected`.
5. **Be selective, then be strict.**
   - Run affected-only tests per PR using file-level, hash-based selection. It is cheap to compute, unlike method-level analysis.
   - Keep the full suite (including e2e) at merge or on a schedule.
   - Gate on incremental coverage and independent CI checks, never on an agent's own claim. Use `merge_group` or a merge queue only once flakiness is low, since flaky tests multiply queue failures.

Optional: measure first. Track P50/P95, queue wait, cache hit rate and retry rate per run, as Linear and the OpenAI Hub piece suggest.

Nothing in the repository was edited.
