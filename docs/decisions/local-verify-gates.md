---
created_at: 2026-12-17T10:00:00Z
updated_at: 2026-12-17T10:00:00Z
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
  `ci-checks.mjs --only runner-tests`. Its `paths` are `e2e/`, `scripts/ci-checks.mjs`, the fake it
  wires in, and the root's manifests and lockfile. `ci-checks` is `--only fast`, about 15 s.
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

  | Gate | Runs | Files at once (= weight) |
  |---|---|---|
  | `test-core-1`, `test-core-2` | the core, split by `scripts/unit-timings.json` as CI splits it | 4 each |
  | `test-api` | api | 6 |
  | `test-accounts` | accounts | 2 |
  | `test-mcp` | mcp | 2 |
  | `test-web` | web, ui, chat-ui, shared, one after another | 4 |
  | `test-others` | what is left of `pnpm test` (the desktop today), then its tail: the fake CLI's and the root scripts' tests | 2 |

  Each gate's `paths_ignore` also leaves out the packages its tests neither import nor read, checked
  file by file:
  - the core, api and mcp gates leave out ui, chat-ui, desktop, and `apps/web` except
    `src/i18n` and `public` (the core reads the server strings' locales and the service worker);
  - accounts also leaves out the sources of core, mcp and api (its isolation test scans their
    test files, never their sources);
  - the web gate leaves out api, mcp, accounts and desktop, but not the core (web tests read core
    sources and fixtures).

  `--concurrency` fixes how many files a gate runs at once, and its weight matches, so Sluice's
  budget holds what the gates really use. Four packages at once, each running a file per core, once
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

## Related

[[plans/ci-speed.md]] · [[development.md]] · [[decisions/ci-split-checks.md]] ·
[[decisions/e2e-through-sluice.md]] · [[ci-stats.md]]
