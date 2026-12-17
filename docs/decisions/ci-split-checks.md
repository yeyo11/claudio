---
created_at: 2026-12-16T22:00:00Z
updated_at: 2026-12-17T10:00:00Z
tags:
    - decision
    - ci
    - performance
    - testing
    - audit
---
# Decision: CI's `checks` job split into parallel jobs

Phase 2 of the CI-speed plan (`docs/plans/ci-speed.md`, decided by the owner on 2026-12-16). The
serial `checks` job of `.github/workflows/ci.yml` took 17.6 minutes at the median and set the time to
green on its own: the e2e shards finished before it. Its last step held the `docs/status.md` and
OpenAPI checks, so a deterministic mistake waited 17 minutes to be reported, and its first step,
`pnpm audit`, hid every other result in 15 of its 22 failures.

## What runs now

| Job | What | Why it is its own job |
|---|---|---|
| `changes` | decides the mode (`full`, or `docs` for a documentation-only pull request) and whether the e2e shards run (not on drafts) | see [[decisions/ci-docs-path-and-drafts.md]] |
| `static` | install, lint, typecheck, `ci-checks.mjs --only fast` (OpenAPI drift, `docs/status.md` counts, the unit-test split's table and its tests, the build), `pnpm audit`, the image build and smoke test (skipped on release-please pull requests), then `ci-checks.mjs --only runner-tests` (the e2e runner's own tests, over the build) | the fast deterministic failures report in about a minute; the audit, the image and the runner's tests come after, so they hide nothing |
| `unit-core (1/2)`, `unit-core (2/2)` | the core's test files, cut in two by recorded seconds | the core was a 10-minute window alone |
| `unit-api` | the API's tests | the second longest package |
| `unit-rest` | every other package of `pnpm test` and the fake CLI's tests | about as long as one core part |
| `e2e (k/6)` | the browser suite, from `e2e.yml` | six shards since the balance of #233 (four before) |
| `test` | the aggregate gate, the only required check | needs every job above and fails if any did not pass, or if a job was skipped that `changes` did not mean to skip |

`docker` joined `static` and `e2e / plan` is gone: `e2e.yml` takes its shards as a JSON list
(`'[1, 2, 3, 4]'`) and names each shard with `strategy.job-total`, so no job has to compute the
matrix. A full run starts 10 jobs plus `test`, against 8 plus `test` before; the plan's ceiling is
12 once phase 3 adds two shards.

## One list, no copied commands

- `scripts/ci-checks.mjs` stays the one list of checks. `--only <group|step>` runs a group (`fast`)
  or one step by its id (`runner-tests`); without it, every step runs. Since 2026-12-17 the local
  pre-push gates call it the same way: `ci-checks` runs `--only fast` and `e2e-runner` runs
  `--only runner-tests` ([local-verify-gates.md](local-verify-gates.md)).
- `scripts/unit-tests.mjs` derives the unit-test parts from the root `test` script, which is
  unchanged and still the whole suite in one command (`pnpm test`); the local `test-*` gates run the
  same script, cut finer (`accounts`, `mcp`, `web`, `others`). `core` and `api` are named, `rest` is every
  other package that script filters plus its tail (the fake CLI's tests). A package added to the root
  script is tested by CI with no change to the workflow.
- A split part takes the runner command from the package's own `test` script and puts its file list
  where the globs were, so `scripts/test-tmp.mjs` and the `tsx --test --test-timeout=240000
  --test-force-exit` flags are kept, never retyped.

## The core's split, and why it cannot go stale silently

- `scripts/unit-timings.json` records each core test file's seconds. The parts are cut greedy
  longest-first, by `splitSpecs` from `e2e/shards.mjs`, the same function as the e2e shards: same
  files and table, same parts, on every runner.
- `node scripts/unit-tests.mjs --check`, in the `fast` group, fails when a test file is missing from
  the table or the table lists a file that is gone. The e2e table went stale in five weeks because a
  missing spec only fell back to the median; here a new file stops the pre-push gate and `static`
  until its seconds are written.
- Each `unit-core` job runs with `scripts/test-timings-reporter.mjs` beside the spec reporter and
  uploads what each file took as the `unit-core-timings-<k>` artifact.
  `node scripts/unit-tests.mjs --record core <files>` rebuilds the table from them and refuses when a
  file was not measured, so a lost part cannot drop entries.
- A file's seconds are its wall time inside a part that runs three files at a time, imports
  included. They weigh files against each other; they are not CPU time.

## `pnpm audit` (owner, 2026-12-16)

- On a pull request it blocks only when the pull request changes a `package.json` (any) or
  `pnpm-lock.yaml`, which is when it can bring an advisory in. Otherwise a finding is a `::warning::`
  and a line in the job summary, and the job stays green.
- The daily run and a manual one block, so main carries an advisory for at most a day.
- No history to compare with blocks rather than lets through.

## Measured on its pull request (#231)

Two green runs of the split, against the old job's 17.6-minute median:

| Job | Run 49878557511 (runner's tests in `unit-rest`) | Run 49881738435 (as built) |
|---|---|---|
| `static` | 2.1 min | 5.9 min (lint, typecheck and the fast checks done at 69 s) |
| `unit-core (1/2)`, `(2/2)` | 3.3, 3.5 min (split by file count) | 4.2, 3.5 min (split by measured seconds) |
| `unit-api` | 4.0 min | 5.1 min |
| `unit-rest` | 8.8 min | 3.4 min |
| slowest e2e shard | 13.2 min | 12.9 min |
| run, wall | 13.5 min | 13.2 min |

- The non-e2e leg went from 17.6 to 5.9 minutes; the e2e shards (phase 3) are now the time to green.
- `harness.test.mjs` needs `apps/web/dist`: in the old job it ran after `pnpm build` by order alone.
  Moved to `unit-rest` without a build, it was still waiting on its 90-second limits after 6.7 minutes. It
  now runs last in `static`, which builds in its fast checks.
- The same core part took 3.3 minutes on one run and 4.2 on the next with nearly the same files:
  runner-to-runner variance is as large as the split's imbalance, so the table needs refreshing
  only when files move a lot, not on every run.

## Risks

- Two core parts change which files run side by side. A test that fails only after the split is a
  hidden coupling between files, to fix at its cause, not to rerun.
- Every job pays about half a minute of checkout and install; that is why the tiny steps stay
  batched in `static` rather than getting jobs of their own.

## Related

[[decisions/ci-docs-path-and-drafts.md]] · [[decisions/e2e-through-sluice.md]] · [[decisions/e2e-on-github.md]] · [[plans/ci-e2e-shards.md]] ·
[[development.md]]
