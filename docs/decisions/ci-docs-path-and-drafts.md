---
created_at: 2026-12-16T23:00:00Z
updated_at: 2026-12-16T23:00:00Z
tags:
    - decision
    - ci
    - performance
    - testing
    - docs
---
# Decision: a short CI path for docs-only pull requests, drafts without e2e, a merge queue made ready

Phases 5 and 7 of the CI-speed plan (`docs/plans/ci-speed.md`, decided by the owner on 2026-12-16),
built on the split jobs of [[decisions/ci-split-checks.md]] and the six e2e shards of PR #233.

- Before this change, a documentation-only pull request skipped only the e2e shards. Every other
  job still ran, so it took as long to go green as a code change: 17.3 minutes at the median before
  the split.
- A draft ran the whole suite on every push, though nobody can merge it.

## What runs, by case

`changes` decides two outputs, `mode` and `e2e`, and the other jobs skip on them.

| Case | `static` | `unit-core` ×2, `unit-api`, `unit-rest` | e2e ×6 | Jobs, besides `test` |
|---|---|---|---|---|
| A pull request that changes code, ready for review | everything | run | run | 12 |
| Only documentation | the `docs` steps only | skipped | skipped | 2 |
| A draft that changes code | everything | run | skipped | 6 |
| Marking a draft ready (`ready_for_review`) | everything | run | run | 12 |
| A release-please pull request | everything but the image | run | skipped (as before) | 6 |
| `merge_group`, the daily run, a manual run | everything | run | run | 12 |

- `changes` writes the case, what runs and what is skipped to the run summary.
- `test` adds a line to the summary on the docs path and on a draft.

## The docs-only path (phase 5)

- **It is a skip rule.** The path is taken only when every changed file is known documentation:
  - anything under `docs/`;
  - the top-level `*.md` files;
  - Markdown under `.github/` and `.claude/`;
  - any `README.md`.

  Any other file, or no file list at all, runs everything.
  - Other Markdown is not on the list, because code may read it: the recordings' `NOTES.md` sit
    among test fixtures, and `apps/web/src/i18n/GLOSSARY.md` sits in the source.
  - Before this change, the e2e skip took `*.md` anywhere. It is now narrower.
- **What runs.** Only what a docs-only change can break, in `static` after install:
  - `node scripts/ci-checks.mjs --only docs`: the `docs/status.md` counts. They are the only step
    of `ci-checks.mjs` that reads `docs/`.
  - `node scripts/unit-tests.mjs docs`: the unit test files that read `docs/`, each with its
    package's own runner command. There are four today:
    - `apps/api/test/rest-api-doc.test.ts` reads `docs/rest-api.md`;
    - `apps/desktop/test/pages.test.ts` reads an illustration in `docs/design-system/`;
    - `apps/desktop/test/splash.test.ts` reads the brand kit and the splash preview;
    - `packages/core/test/chat-notes.test.ts` reads `docs/plans/context-control.md`.
- **What is skipped, and why it cannot break:**
  - Lint: ESLint ignores `docs/**` and lints no Markdown.
  - Typecheck, OpenAPI drift and the build: none of them reads documentation.
  - The unit-test split's table and the e2e timings: they list test files, and the change touches
    none.
  - `pnpm audit`: the change touches no `package.json` and not the lockfile, so on a pull request
    the audit would only warn.
  - The image and the e2e runner's tests: no code changed.
  - The other unit tests and the e2e shards: no code changed. No test or non-test code reads
    repository Markdown outside `docs/`.
- **The list cannot go stale in silence.**
  - `DOC_TESTS` in `scripts/unit-tests.mjs` lists the test files that read `docs/`.
  - `unit-tests.mjs --check` greps every tracked test file for a read of the repository's docs. It
    looks for a `new URL('../…/docs/…', import.meta.url)`, or a `ROOT`/`REPO` path joined to `docs`
    or to a top-level `*.md`.
  - The check fails when a reader is not listed, or when a listed file is gone or no longer reads
    `docs/`.
  - It runs in the `fast` group, so both the pre-push gate and the full path run it.
  - It is a pattern match, not a proof. A test that reads docs some other way escapes it, and the
    daily full run on main is the net for that (risk 7 of the plan).
- **The cost elsewhere.**
  - `static` and the unit jobs now wait on `changes`, about 10 s, so they can skip.
  - The unit jobs finish minutes before the e2e shards, so the wait does not move the time to green.
  - It does delay the first red from lint or typecheck by those seconds.

## Drafts and the merge queue (phase 7)

- **Drafts.**
  - `pull_request` now runs on `opened`, `synchronize`, `reopened` and `ready_for_review`.
  - A draft runs `static` and the unit jobs, and skips the e2e shards.
  - Marking it ready starts a full run on the same commit. The concurrency group
    (`ci-refs/pull/<n>/merge`) cancels any draft run still going.
- **What `test` says on a draft.** It passes without e2e, with a notice and a line in the summary
  saying so.
  - That green is not the one that merges anything: a draft cannot be merged.
  - The run that marking it ready starts reports a new `test` on the same commit, which is the one
    branch protection reads.
  - Failing `test` on drafts was rejected: it would show every draft as broken.
  - Skipping `test` was rejected too: a skipped required check counts as passing.
- **e2e on a draft, on demand.** `gh workflow run ci.yml --ref <branch>` (or Actions → CI → Run
  workflow) runs everything on the branch head.
  - The run reports on the same commit, so the pull request shows it.
  - It tests the branch as it is, not its merge into main.
  - On a manual run the audit blocks on any advisory, as it always has.
  - A label was rejected: listening to `labeled` would start a run for every label a bot adds, and
    release-please labels its own pull requests.
- **Merge queue.**
  - The workflow listens to `merge_group` and runs the full set there, e2e included.
  - The audit treats a queue entry like its pull request: the diff to the entry's first parent is
    the pull request's own, so the audit blocks only when that diff touches dependencies.
  - Each entry's ref (`refs/heads/gh-readonly-queue/main/pr-<n>-<sha>`) is unique, so the
    `ci-${{ github.ref }}` concurrency group never cancels one entry for another, nor the pull
    request's own run.
  - A release-please pull request that goes through the queue runs the full set: the queue's ref
    does not name its branch.

### Switching the merge queue on (the owner's decision, not made here)

1. Settings → Rules (or Branches) → the rule for `main` → **Require merge queue**.
   - Merge method: squash, as today.
   - Build concurrency: start low, since each entry is a 12-job run and the plan caps a run at 12.
   - Leave **only merge non-failing pull requests** on.
2. Keep `test` as the required status check. In a queue run, `test` is the check that the queue
   waits on.
3. The plan says a queue multiplies flakes, so switch it on only once phase 4 has the rerun rate low.

Nothing in this change enables the queue or touches branch protection.

## Measured

Filled in from the pull request's own runs (probe).

## Related

[[plans/ci-speed.md]] · [[decisions/ci-split-checks.md]] · [[development.md]] ·
[[decisions/e2e-on-github.md]]
