---
created_at: 2026-12-17T10:00:00Z
updated_at: 2026-12-27T20:00:00Z
tags:
    - decision
    - sluice
    - testing
    - performance
    - agents
    - ci
---
# Decision: the local verify gates, split per package and scoped to what they read

Phases L1 to L6 of [the CI-speed plan's local flow](../plans/ci-speed.md), built on 2026-12-17. On
one machine several agents verify through [Sluice](../development.md#checks-through-sluice), and
the wait for `verify` was the bottleneck. A `verify` without e2e took 374 s at p50 and 620 s at p90
(2026-12-16), and the cache answered 2 of 90 requests.

## What changed

- **Hooks in every clone (L1).** `pnpm install` runs the root `prepare` script,
  `scripts/git-hooks.mjs`. It sets `core.hooksPath` to `.githooks` when the clone has none, like
  husky. It does nothing in CI or outside a git checkout, so the Docker image still installs from
  its copied manifests. A `core.hooksPath` set to anything else (`sluice hooks on`, a hook manager)
  is left alone and only reported. On 2026-12-16, 3 of one clone's 9 pushes reached CI with no
  Sluice pass, because the clone had no hooks.

  The path must stay relative. On 2026-12-17 this branch's own push was refused, because the clone
  had `core.hooksPath` as an absolute path to the main checkout's `.githooks`. Every worktree then
  ran the main checkout's pre-push hook, which still asked for the old `test` gate. A relative
  `.githooks` is resolved in each worktree, so each one runs the hooks that match its own
  `.sluice.toml`, before and after a change to the gates. The script reports an absolute path to our
  hooks with the command that fixes it, and doesn't rewrite a value the clone chose.
- **Commit light, push complete (L2).** A commit verifies `lint` and `typecheck`, what `verify`
  runs with no gate list. The pre-push gates run once, on the tree that is pushed: the pre-push hook
  runs them side by side and refuses a push whose tree has no pass. CLAUDE.md, CONTRIBUTING.md and
  the `developer` and `qa` agents say so. Agents used to run `test` and `ci-checks` on every commit:
  16 runs of `test` for 9 pushes.
- **The runner's tests are a gate of their own (L3).** `e2e-runner` is `pnpm build`, then
  `scripts/runner-tests.mjs --jobs 4` (see [A whole tree](#a-whole-tree-the-long-pole-and-the-weights)).
  Its `paths` are `e2e/`, `scripts/ci-checks.mjs`, the runner-tests scripts and their timings, the
  fake it wires in, and the root's manifests and lockfile. `ci-checks` is `--only fast`, about 15 s.
- **Docs-only trees skip the tests (L4).** Every `test-*` gate has a `paths_ignore`. It is an
  exclusion list, so a file nobody thought of still reruns the gate. It leaves out `.github`,
  `.claude`, `.githooks`, the root's `*.md`, and `docs/` except what tests read:
  - `docs/rest-api.md`, read by the api gate's routes table test;
  - `docs/design-system/`, read by the desktop's splash and offline page tests.

  The core's test of the session-note text read `docs/plans/context-control.md`. That text is now a
  fixture (`packages/core/test/fixtures/session-note-instructions.txt`), so a plan can change
  without running the tests.
- **`test` split per package (L5).** `scripts/unit-tests.mjs`, the script CI's unit jobs call,
  gained local parts. `pnpm test` is still the whole suite in one command, and CI's `rest` is
  unchanged.

  | Gate | Runs | Files at once | Weight |
  |---|---|---|---|
  | `test-core-1`, `test-core-2` | the core, split by `scripts/unit-timings.json` as CI splits it | 8 each | 6 each |
  | `test-api` | api | 6 | 7 |
  | `test-accounts` | accounts | 2 | 2 |
  | `test-mcp` | mcp | 2 | 2 |
  | `test-web` | web, ui, chat-ui, shared, one after another | 6 | 4 |
  | `test-others` | what is left of `pnpm test` (the desktop today), then its tail: the fake CLI's and the root scripts' tests | 2 | 1 |

  The columns are as of the whole-tree pass below; at L5 each weight equalled its concurrency
  (core 4, api 6, web 4).

  Each gate's `paths_ignore` also leaves out the packages its tests neither import nor read, checked
  file by file:
  - the core, api and mcp gates leave out ui, chat-ui, desktop, and `apps/web` except
    `src/i18n` and `public` (the core reads the server strings' locales and the service worker);
  - accounts also leaves out the sources of core, mcp and api (its isolation test scans their
    test files, never their sources);
  - the web gate leaves out api, mcp, accounts and desktop, but not the core (web tests read core
    sources and fixtures).

  `--concurrency` fixes how many files a gate runs at once, and the weight is what those files were
  measured to use, so Sluice's budget holds what the gates really use. Four packages at once, each running a file per core, once
  pushed the load past 30 on 12 threads and failed timing tests.
- **Keys that cannot reuse a stale pass (L6).** Every gate keys on `node_modules/.modules.yaml`,
  `NODE_OPTIONS` and `NODE_ENV`. `sluice doctor` is clean for the repository.

## What keeps it whole

- `node scripts/unit-tests.mjs --check`, in the `fast` group that `ci-checks` and CI's `static` job
  run, fails when:
  - no gate runs a part of the suite;
  - the core's parts are not each run once;
  - `.githooks/pre-push` and the pre-push gates differ;
  - `[queue] gates` leaves a pre-push gate out, so a merge train would skip it.
- Merge trains list every gate but `e2e` in `[queue] gates`. Sluice adds the pre-push gates on its
  own.
- CI runs the whole suite on every pull request, whatever a local cache said.

## Trade-offs the owner accepted

- **The runner's tests boot the real server from source,** from apps/api and packages/core.
  `e2e-runner` is not scoped to them, so a change to how the server boots no longer reruns those
  tests here. CI's `static` job runs them on every pull request, and so does any e2e spec. A gate
  that reran five minutes of runner tests for every change was 97 % of `ci-checks`.
- **A scope that is too small passes stale.** The exclusion lists came from reading what each
  package's tests open (`../` paths and repository-root joins). A test that starts reading a
  directory its gate leaves out must take that directory out of the list. CI is the backstop.
- **The api gate reruns on a change to any `docs/*.md`.** Sluice's patterns have no negation, and
  `docs/rest-api.md` sits beside the other pages. Changes under `docs/plans`, `docs/decisions` and
  the other folders skip it.

## Built alongside

- The `ci-checks` gate builds with `--scratch-build`, into a directory of its own. It runs beside
  `e2e-runner`, whose runner serves `apps/web/dist` for minutes, and Vite empties its outDir before
  writing. CI's `static` job builds as before: its runner tests serve that build.
- `e2e` and `e2e-runner` both build into `apps/web/dist`, so don't verify them together on one
  worktree ([e2e-through-sluice.md](e2e-through-sluice.md)).

## Measured (2026-12-17, on a machine shared with other agents)

A gate's time below is its run, without the queue. The old layout's runs are those of `origin/main`
(0d89c1b3), in Sluice's logs.

| | Before: `test` + `ci-checks` | After: 9 pre-push gates |
|---|---|---|
| Longest gate | `test` 446.5 s | `e2e-runner` 242.2 s; longest test gate `test-core-2` 160.0 s |
| Unit tests | 446.5 s in series | core 147.5 + 160.0, api 102.2, web 103.9, accounts 69.3, mcp 46.1, others 35.9 s, side by side |
| CI checks | 324.5 s (318.2 s of it the runner's tests) | `ci-checks` 14.0 s, `e2e-runner` 242.2 s |
| Same tree again | cache hit | cache hit, all 11 gates in 0.8 s |
| A docs-only change on top (this record) | `test` and `ci-checks` rerun | the 7 test gates and `e2e-runner` hit; `lint` 10.8 s, `typecheck` 41.1 s and `ci-checks` 8.7 s rerun |

The first run of the new gates queued behind other worktrees' jobs on the old layout: up to 17
minutes of queue for 102 s of work. The waits are on memory and budget, and the old `test` gate
asks for 7 GiB. The new gates' memory is learned per gate, so a fair p50 and p90 of `verify` comes
from a few days of Sluice's records once every worktree has the new layout. The plan's targets
are 150 and 300 s.

## A whole tree: the long pole and the weights

Built on 2026-12-17, after L1 to L6. The local target of [the plan](../plans/ci-speed.md) is a
`verify` of every gate but `e2e` at p50 ≤ 150 s and p90 ≤ 300 s. A tree that changes every package
(a merge of `main`, most of the measured verifies) took 430 s at p50 and 657 s at p90.

### Where the time went

Measured on one tree whose only change was a comment in `scripts/ci-checks.mjs`, which every gate's
scope includes, so all 11 ran cold. Sluice daemon 0.13.0: its records count the CPU of gates that
go through pnpm, which earlier daemons read as about 0 (josegarridodigio/sluice#12).

| Gate | Run (s), 3 runs | Queue (s) | CPU used (cores) |
|---|---|---|---|
| `e2e-runner` | 360-391 | 6-177 | 1.4 |
| `test-core-1`, `test-core-2` | 134-262 | 0-128 | 3.3-3.4 |
| `test-api` | 99-155 | 69-261 | 6.8 |
| `test-web` | 76-120 | 0-360 | 4.3 |
| the other six | 8-70 each | 0-234 | 0.8-3.4 |

- **The critical gate was `e2e-runner`, and it was latency, not work.** About 360 of its seconds
  are `e2e/harness.test.mjs`. Its twenty-odd tests each boot the real runner, a server and a Chrome,
  and wait for a limit, a signal or a hang. node:test runs one file's tests one after another, so they
  never overlapped, at 1.4 cores.
- **The core's parts waited on themselves.** At 4 files at once a part used 3.4 cores for 200 s or
  more.
- **The queue waited on the budget**, almost never on memory: the gates' weights added up to 28 on a
  budget of 16. Small gates filled the gaps, and a large one such as `test-api` (weight 6) or
  `test-web` waited for two minutes or more.
- **The machine's CPU is the floor.** A cold tree costs about 3,300-4,200 CPU-seconds across the 11
  gates, the api and core tests three quarters of it (an api test file is about 10 CPU-seconds).
  On 16 threads that is 210-265 s even when the machine is ours alone. A p50 of 150 s for an
  every-package tree cannot be reached by arranging the gates; only less work reaches it.

### What changed

- **`scripts/runner-tests.mjs`** runs the runner's tests. Without arguments it runs every file in
  one `node --test`, as CI's `static` job does (`ci-checks.mjs --only runner-tests` calls it). With
  `--jobs 4`, the local gate:
  - it lists the harness's test names without running them, through `scripts/test-names.mjs`, which
    swaps `node:test` for a stand-in that only records names. node:test has no listing mode;
  - it splits the names longest first over 4 processes, using
    `scripts/runner-test-timings.json`. That is the e2e shards' split (`splitSpecs`), applied to test
    names. A test the table lacks weighs the median;
  - each process runs the file with `--test-name-pattern` set to its exact names, and gets ports of
    its own (`E2E_HARNESS_PORT`). The other three test files run beside them;
  - a process whose output has no result for one of its names fails the gate, so a name the
    pattern missed can't pass in silence.

  The gate fell from 360-391 s to 90-185 s.
- **More files at once in the core and web gates:** core 4 → 8, web 4 → 6. api stays at 6.
- **Weights are the measured CPU, not the concurrency.** On a quiet machine:
  - a core or web file uses 0.7-0.9 of a core, and an api file 1.1-1.4;
  - lint uses 1.1-1.3 cores, typecheck 3.2-3.8, and `e2e-runner` 4.4-5.5.

  The new weights are lint 1, typecheck 4, core 6 each, api 7, web 4, accounts 2, mcp 2, others 1,
  `e2e-runner` 5 and `ci-checks` 2. The weights of a busy day read lower only because the gates were
  starved. Lower weights would let the queue start more gates than the CPU can serve; the load
  past 30 that failed timing tests at L5 is what that looks like.

### Measured

`wall_ms` of the `verify` result, all 11 gates. Each run had a new trivial change in
`scripts/ci-checks.mjs`.

| | n | `wall_ms` | p50 | What else ran |
|---|---|---|---|---|
| Before | 3 | 392,225 · 568,817 · 436,992 | 437 s | another worktree's `e2e` (weight 8) through the second and third |
| After | 3 | 275,469 · 261,707 · 260,677 | 262 s | another worktree's `e2e` for the first 131 s of the first; the third waited on CPU pressure (load 17-25) |

- An intermediate layout ran once at 357,571 ms, beside another worktree's `e2e`. It had core and
  api at 8 files at once with weights 4 and 6.
- In the quiet run, the critical path was a core part that queued for the budget for 197 s, then
  ran for 64 s. Our own gates used about 3,440 CPU-seconds, so the floor on 16 threads was 215 s.
- The gates' runs fell: `e2e-runner` 360-391 → 129-185 s, the core parts 134-262 → 64-155 s, and
  api and web about the same. The remaining wall time is the queue sharing out the CPU.

### Next step

The cold whole-tree target needs about a third less CPU, which no gate layout gives. The next step
is to cut the CPU of the api and core test files, starting with the api's, which cost about 10
CPU-seconds a file:

1. Profile them first: CPU per file (`--cpu-prof` or the per-file timings reporter extended with
   `process.cpuUsage`) shows whether the cost is tsx, the server's start, or the fake CLI and git
   processes the tests spawn. Importing the api's `app.ts` under tsx costs about 1.3 CPU-seconds,
   so tsx itself is at most about 120 of the api's 900 CPU-seconds.
2. Then cut at the cause. That could be one server per file instead of one per test, a shared git
   fixture instead of a fresh repository, or `--test-isolation=none` for the files that keep no
   global state.

Expected saving: 300-600 CPU-seconds, worth 20-40 s of a cold tree's wall time, at a cost of a few
days and the same flake risk as phase 2. Short of that, the target holds for what a push usually
is: a branch that changes one or two packages reruns only their gates, and a cache hit covers the
rest.

## The mesh daemon's gates (2026-12-26)

The Rust daemon (`crates/claudio-mesh`) had no gate: CI's `mesh` job ran its rustfmt, clippy and
tests, and a push from here reached CI without them. The tests of the core and the API that start the
real daemon take its binary from `CLAUDIO_MESH_TEST_BIN` and skip without one under `CI=1`, which
every test gate sets, so they never ran here either. Under `CI=1` they skip unless the binary is handed
over, whatever the worktree holds: a fallback to the debug build `mesh-daemon` leaves made `test-core-*`
and `test-api` run them or not depending on that untracked file, and cache the pass either way (M6 of
the 2026-12-27 web-and-tests review). `scripts/unit-tests.mjs --check` refuses a file that reads the
variable without `if (process.env.CI) return { skip: ... }`. Two pre-push gates close both:

| Gate | Runs | Scope | Weight |
|---|---|---|---|
| `mesh` | `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked`, in the crate | `paths = ["crates/claudio-mesh"]`: only a change to the crate | 6 |
| `mesh-daemon` | `cargo build --locked` (debug), then `node scripts/unit-tests.mjs daemon --concurrency 2`: the test files of core and api that read `CLAUDIO_MESH_TEST_BIN`, with it pointing at that build | `test-api`'s exclusion list: docs and UI changes skip it | 6 |

- Pre-push, like the other test gates, so a commit never waits for a Rust build. `CARGO_BUILD_JOBS=6`
  holds cargo to the weight; cargo takes every core by default.
- Both build into the worktree's `crates/claudio-mesh/target`, so the second build is incremental
  and the two serialize on cargo's lock when the hook starts them side by side. A worktree that is
  done can delete its `target` to give the disk back.
- `daemon` passes the variable to those files only. Every other test must not find a binary, as in
  CI (`.github/workflows/ci.yml`, `mesh-build`). It fails when no file reads the variable, so a
  rename cannot leave the gate passing on nothing.
- The keys add `cargo --version` and `rustc --version`. CI pins the toolchain
  (`.github/actions/mesh-rust`); here it is whatever rustup has.
- The crate's tests keep their scratch directories, and the daemons' sockets in them, under `/tmp`
  rather than `TMPDIR`: a Unix socket's path holds at most 107 bytes, and an agent session's TMPDIR
  made the longest of them 108 (`tests/common/mod.rs`, checked by a test in `tests/forward.rs`).

Measured on 2026-12-26 on a warm target: `mesh` 130 s (207 tests), `mesh-daemon` 106 s (4 core and 8
API tests, none skipped).

## Related

[[plans/ci-speed.md]] · [[development.md]] · [[decisions/ci-split-checks.md]] ·
[[decisions/e2e-through-sluice.md]] · [[ci-stats.md]]
