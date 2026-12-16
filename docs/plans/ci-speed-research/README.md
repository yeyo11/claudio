# CI speed: handoff brief

This folder is a handoff, not a knowledge-base document. It holds everything gathered so far for
the CI-speed work, so a session on another machine can take it over without the original chat.
Fold what you need into `docs/plans/ci-speed.md` and delete this folder in the same pull request.

## The goal

The owner wants Claudio's CI to be fast and trustworthy again now that agents open most pull
requests. Every PR waits on CI, and a red run must mean a real failure. Deliver, in this order:

1. **A plan, `docs/plans/ci-speed.md`**, written in the knowledge-base format
   ([docs/knowledge-base.md](../../knowledge-base.md): front matter, tags, a Related list of wiki
   links). It holds:
   - the diagnosis, with our own measured numbers (see "Our CI today" and `measurement.md`);
   - what the industry does, per community, with sources (the reports in this folder);
   - the risks and known pitfalls;
   - a time budget: a target for p50 and p95 PR check time, and for time to first red signal;
   - phases ranked by impact and effort, each with how we will measure that it paid off.
2. **Stop and hand the plan to the owner for a decision.** Open it as a draft pull request and
   report back. Do not build any phase until the owner picks which ones.
3. Then build the chosen phases, one pull request per phase unless they are trivially small.

## Our CI today (measured 2026-12-16 over the last 100 `ci.yml` runs; details in `measurement.md`)

- **The critical path is `checks`, not e2e.** `checks` takes 17.6 min median (p95 21.7 min), serial:
  install, `pnpm audit`, lint 7 s, typecheck 41 s, `pnpm test` 751 s, `ci:checks` 229 s (of which
  226 s is the e2e runner's own tests, `shards.test.mjs` and `harness.test.mjs`).
- **`pnpm test`:** core 605 s and api 372 s dominate; 745 test files, about 2170 CPU-s on 4 vCPU.
- **e2e:** 4 shards, already split longest-first by `e2e/shards.mjs` from `e2e/timings.json`, but the
  table is stale (13 specs missing, several drifted over 40 %), so shard 2 takes 861 s against about
  605 s for the others. The largest spec (`merge.spec.mjs`, 168 s) is the balancing floor.
- **Wall time to green:** about 17.5 min median, 21.5 min p90 per attempt; about 59 job-minutes per
  clean run, 117 per merged PR (1.96 runs per PR).
- **Reliability:** `checks` failed 21 % of the time, and 15 of those 22 failures were `pnpm audit`,
  which runs first and hides lint, typecheck and tests (it also kept the daily run on `main` red).
  e2e shards failed 2.9 %. Flaky candidates: `search.spec`, `workflow-watchdog.test.ts`,
  `apps/api/test/accounts.test.ts`, `db.test.ts` ("database is locked"),
  `live-chat-guards.test.ts`, `accounts-config.spec`, `merge.spec` (axe contrast on a toast).
- **Docs-only PRs** skip e2e but still pay the full `checks` and `docker`.
- **Queueing** was only a problem on 2026-12-14, a burst of fork-PR runs (54 min max wait).
- The measuring agent's estimate: splitting `checks`, regenerating timings and 5–6 shards would
  bring time to green from about 17.5 to 9–11 min.

## What the research says (one line each; details and sources in the reports)

- **Split the serial job** into parallel jobs, and drop `needs:` edges that only serialise (Rakus:
  lint failed in 1.4 % of runs, so tests no longer wait on it; starting e2e beside `checks` took
  one team from 5 to 3 min). Keep tiny checks batched (Linear merged 7 small jobs into 2).
- **Shard e2e by recorded duration**, longest first, with round-robin when there is no data
  (Pinterest: slowest shard -55 %; Rakus: shard spread 215 s to 15 s). Cut per-shard setup before
  adding shards (Linear: 4 to 8 shards only after setup went from 110–140 s to 67–73 s).
  More workers per machine stops paying off (CyberAgent: 92 % efficiency at 4, 76 % at 6).
- **Measure caches against no cache.** For pnpm a clean install can beat a cache restore (KDDI,
  2026-12-15: 51 s with no cache, 67 s on a hit, 208 s on a miss; Linear also dropped its
  `node_modules` cache for a filtered install).
- **Flaky tests are a process, not retries.**
  - Main never retries silently: every retry on `main` alerts (2GIS).
  - A pass-on-retry becomes a visible warning on the PR (Sansan, Shopify).
  - Detection: rerun a suspect 10× on one commit; per-spec 7-day pass rate (hh.ru: below 70 %
    quarantine plus an owner and a task; 85–95 % task only).
  - Quarantined specs keep running in a non-blocking job, exit is manual, a never-quarantine list
    protects critical specs, and time in quarantine is a metric.
  - Root causes are mostly fixed waits and front-end races: DeNA removed 81 of 84 sleeps with
    agents and CI fell from 20+ to about 7 min; Doctolib attributes 70–75 % of flakes to front-end
    races. Count `sleep`/`waitForTimeout` in `e2e/` first.
  - Google: large tests are flaky 14 % of the time against 0.5 % for small ones, so push logic
    checks down to unit tests and keep e2e for what needs a browser.
- **Do less, safely.** Skip by path with *skip* conditions, so an unknown file runs everything, and
  say on the PR what was skipped (freee). Affected-only unit tests via
  `pnpm --filter "...[origin/main]"` (Cian halved unit-test time). Keep the full suite on `main`.
  Test-selection services become bottlenecks and go stale (Anthropic); Moab refuses diff selection
  on risk grounds. Decide per area.
- **Two-step CI for agent PRs:** cheap checks per push, heavy suite when the PR is ready or in a
  merge queue (Mergify, SmartHR). Add `concurrency` with `cancel-in-progress` for superseded
  pushes. A merge queue amplifies flakiness, so fix flakes first (Samsara).
- **Toolchain:** TypeScript 7 native (`tsgo`) is 7.7–11.9× on full builds and Linear saw -73 % on
  typecheck, but it ships no API (typescript-eslint needs TS 6 beside it) and changes defaults.
  Oxlint: -55 to -68 % on lint (Linear).
- **Measure first and after**: p50/p95 PR check time, time to first red, runs per PR, rerun rate,
  per-spec failure rate and duration (Shopify, Tinybird, Avito).

Reports: [mercadona.md](mercadona.md) (the article the owner shared), [english.md](english.md),
[chinese.md](chinese.md), [russian.md](russian.md), [fr-es-de-ja.md](fr-es-de-ja.md).

## Rules for this work

- Read `CLAUDE.md` and `CONTRIBUTING.md` first. Everything technical is in English.
- Commits follow Conventional Commits. **Never add a `Co-Authored-By` line, and never mention
  Claude, Claude Code or AI** in commits, pull requests, issues or comments. Pass this rule on to
  any agent you start.
- Never force-push. Never push to `main`; work on branches and open pull requests against `main`.
- This machine has no Sluice. Run typecheck and unit tests with `pnpm` directly here; the e2e suite
  is verified by CI on the pull request (do not set `E2E_ALLOW_LOCAL` or `SLUICE_JOB`).
- The disk has about 13 GB free. Install Node 22 and pnpm in your user (for example with `nvm` and
  `corepack`), and clean `node_modules` caches you do not need.
- Changes to `.github/workflows/` are only proven by a CI run: push the branch and read the run.
- Choose each agent's model by the task's difficulty (opus for design, sonnet for routine edits,
  haiku for mechanical work).
