---
created_at: 2026-12-23T12:00:00Z
updated_at: 2026-12-24T12:00:00Z
tags:
    - harnesses
    - harnessed
    - api
    - security
---
# Harnesses

A **harness** is a versioned package, per stack, that writes into a repository (or one package of a
monorepo) what makes AI-assisted work there good: instructions, rules, agents, skills, commands,
hooks, quality checks, CI workflows and a starter. The format, the engine and the library are
designed in [plans/harnesses.md](plans/harnesses.md); this document is what Claudio builds on them.

The engine is its own open-source project, `@yeyo11/harnessed` (Apache-2.0,
`github.com/yeyo11/harnessed`). Claudio imports it as a library, never as a shell-out, and adds the
libraries setting, browsing, the Harness tab, the review with per-item consent, starters in the
new-project wizard and measuring.

## The dependency

Until the engine is published on npm, `packages/core` depends on it as a git dependency pinned to
a commit (`github:yeyo11/harnessed#5d442e4…`, the one that lets a person decline an item). Its
`prepare` script builds `dist/` on
install, which pnpm runs only for a package it is allowed to build: `@yeyo11/harnessed` is listed in
`onlyBuiltDependencies` of `pnpm-workspace.yaml`. After `pnpm install` the package's types are
there and `pnpm --filter @claudio/core exec harnessed --help` runs its CLI.

Once the owner sets up Trusted Publishing, the dependency moves to `@yeyo11/harnessed` from npm,
pinned to an exact version, and the `onlyBuiltDependencies` entry goes.

## How Claudio reaches the engine

`packages/core/src/harnesses/`:

| File | What it holds |
| --- | --- |
| `engine.ts` | The port: what the service asks of an engine, in the contract's shapes. A test hands in its own |
| `harnessed.ts` | The adapter over `@yeyo11/harnessed`, imported on first use, so Core starts even if it cannot load (503 `engine-unavailable`, tried again on the next request) |
| `service.ts` | `HarnessService` (`core.harnesses`): libraries, catalogue, a project's overview, plan, execute, new from a starter |
| `libraries.ts` | `harness-libraries.json` in the data dir: the configured libraries, a settings-shaped document |
| `consents.ts` | The `harness_consents` rows: who accepted or declined which item hash, for which plan, when |
| `git.ts` | The worktrees, diffs and commits, with the repository's hooks, fsmonitor and diff drivers off |
| `requests.ts` | The checks of every request body |

The engine plans and writes; Claudio decides where. Every write goes into a directory Claudio made
(a worktree, or the new project's directory) with the engine's `--here`, so the branch and the
commit are Claudio's.

### Plan, consent, execute

1. **Plan** (`POST /projects/:id/harnesses/plan`): a detached worktree of `HEAD` under
   `<data>/harness-lanes/`, the engine's plan computed there, the worktree removed. Each file's
   unified diff is computed with `git diff --no-index` over the two sides, so a directory that is not
   a repository yet (a starter's) diffs the same. The plan is held in memory for an hour, keyed by
   project and `planHash`, with the `HEAD` it was made at and the ids the person declined.
   A request with `declined` ids is planned by the engine without them (below), so the plan the
   person reads, its files, its items and its hash, is what will be written.
2. **Execute** (`POST /projects/:id/harnesses/execute`) refuses, before anything is written: an
   unknown or expired plan (`plan-unknown`), a `HEAD` that moved, other answers or other declined
   ids (`plan-changed`), an item both accepted and declined (`invalid`), an executable item neither
   accepted at the hash shown nor declined (`consent-missing`: silence is never consent), another
   operation writing in the project (`busy`). The consents are recorded as rows first, whatever
   happens next; a declined item is a row with `accepted = 0`.
3. A worktree of `HEAD` on a new branch `harnessed/<op>-<name>-<short sha>` (a free name) is made;
   the engine plans again there, refuses if its hash is not the one shown (`plan-changed`), checks
   the consent against what it is about to write, writes and runs the consented scripts. Claudio
   checks what the scripts wrote beyond the plan (the engine skips that check with `--here`): a write
   the engine never makes stops the commit, other executable content is listed as `unreviewed`.
4. One commit with the engine's message, hooks off; the worktree goes and the branch stays. A
   failure deletes the branch.

The person then merges the branch or opens a change request through the project's code host.

### Declined items

Each executable item gets one of two answers in the review, accept or leave out, and neither is given
beforehand. The engine (since `5d442e4`) takes the declined ids as `PlanOptions.declined` and
`Consent.declined`, and plans in rounds: what a declined item writes is left out of the claims, with
what only exists for it (a declined hook takes the script only it runs, `only-for`; a declined
script takes the hook entry that runs it), until the plan holds no declined item. The lock records
each decline with the hash of what was declined (`declined: [{ id, hash, onlyFor? }]`), so `status`
never reports it as drift and an update leaves it out again without asking
(`declined-earlier`) until its content changes.

What Claudio adds:

- **The contract.** `HarnessPlanRequest.declined` and `HarnessExecuteRequest.declined` carry the ids;
  `HarnessPlan.declined` lists what is left out, each with its `reason` (`declined`,
  `declined-earlier`, `only-for`, `with`) and the item it went `because` of; `HarnessApplication.declined`
  is the lock's record, for the Harness tab.
- **What a declined script takes with it.** The engine names the script a declined hook takes
  (`only-for`) but not the hook entry a declined script takes. When there are declines, the service
  also plans without any (read only, in the same worktree) and lists what that plan holds and the
  declined one does not as `with`, tied to the declined script its text names (or to the one declined
  item, when there is only one). `leftOutWith()` in `service.ts`.
- **The review.** Answering "leave out" plans again with the id; step 1 shows the files that will be
  written, step 2 keeps the declined item in its place with its answer and what leaves with it, step 3
  lists what is left out per declined item. Create branch waits while the plan is being made again,
  and while any item has no answer.
- **The tab.** A declined item is not a local change: the row says how many were left out and its
  detail lists them, each with what went with it.

A starter's review in the New project wizard still asks for every item to be accepted: its plan is
made by `createProject` over what `create` wrote, and planning it again with declined ids would need
a route of its own.

### A project from a starter

`POST /projects/new-from-starter` answers in stages, so nothing runs that was not shown:

- `create`: the starter's `create` command filled for the path, with its hash. Nothing has run.
- `review`: called with that item accepted, the command ran (in a directory beside the path, moved
  there after) and the apply over what it made is planned and shown like any plan; no harness file
  is written yet.
- `done`: called with that plan's hash and its items accepted, the harness is written there, then
  `git init` and the first commit (a starter that made its own repository keeps it, as
  `harnessed new` does). The wizard imports the project afterwards (`POST /projects/import`).

### Where Claudio keeps what

| What | Where |
| --- | --- |
| Configured libraries (URL, namespace, name, wait) | `harness-libraries.json` in the data dir; without one, the public library alone |
| Fetched libraries and rendered bases | `<data>/harnessed/cache/`, disposable |
| Worktrees of plans and writes | `<data>/harness-lanes/`, removed after each operation |
| Applications | `harnessed.lock.json` in the repository: Claudio reads it, never copies it |
| Consents | SQLite `harness_consents` |
| Held plans | Memory, an hour; a restart forgets them and the person reviews again |

## Departures from the plan

- **A refused item stopped the whole operation** until the engine could leave items out (C1, at
  `e2807b1`). Since `5d442e4` a declined item is left out and the rest is written (see "Declined
  items"); `409 consent-missing` now means an item with no answer at all.
- **The design round's switch is two answers.** The approved review has one switch per item, off
  meaning "not written". With the engine, silence is not a decline: an item neither accepted nor
  declined stops the operation. So each item has *Accept* and *Leave out* (the review's own answer
  buttons, `Choices`), neither pressed beforehand.
- **Plans are held in memory**, not as rows: they are short-lived and derived, and execute recomputes
  them anyway.
- **The CLI canary's check** that a written rule and hook load (plan §11) is not added: the canary's
  checks live in `@claudio/accounts` and are free by construction (no account, no turn), and a load
  check needs a turn. The CLI version the adapter's files were checked against is recorded in
  [cli-surfaces.md](cli-surfaces.md) ("Harness files").
- **Scripts run through the engine's own runner** (argv, a timeout that stops the process group, an
  allowlisted environment without credentials) rather than a runner of Claudio's: the allowlist is
  stricter than `childEnv`, which keeps the person's environment minus the server's.

## The library page and the libraries setting

`apps/web/src/pages/harnesses/` (screens in [design-system.md](design-system.md#harnesses-the-library-one-harness-and-the-libraries-setting)):

- **Arneses** (`/harnesses`, a sidebar entry under Espacio and a cell of More on a phone): every
  harness of every configured library as a card, filtered by text, stack and library in the
  address. A library that could not be read is named with the reason; the others still show.
- **One harness** (`/harnesses/:namespace/:name?version=`): what it runs and touches first, from
  `permissions.json`; then the measured quality (two arms, the difference in words), what it brings
  (checks, parameters, starter) or the README, the `npx` command with Copy, and the versions with
  their wait. "Apply to a project" leads to the project's Harness tab (`?view=harness`).
- **Settings → Extensions → Harnesses**: the configured libraries with the days a new version waits
  in each, and adding one by its git address. The public library cannot be removed. A new address
  is fetched by the server to learn its namespace, so an unreadable one is refused there, next to the
  field.
- **Resources** marks a file an application owns ("From `public/react-vite` 1.2.0"), read from the
  lock through `GET /projects/:id/harnesses`; a project that is not a repository, or a lock that
  cannot be read, leaves the files unmarked.

**Before a project exists.** The New project wizard recommends harnesses for a directory it is about
to import through `GET /harnesses/detect?path=`, which reads what `GET /projects/:id/harnesses` reads
for an absolute path. A path that does not exist, is not a directory or is no repository answers
`git: false` (the wizard asks while the person types, and none of those is a fault); a relative or
missing `path` is 400 `invalid`. A template carries `suggestsHarnesses` (`software` and `library`):
the wizard's summary and the empty Harness tab show the recommendations, and the template itself
never writes a file (D12 of [the plan](plans/harnesses.md)).

The measured-quality section reads `HarnessDetail.evalReport` as `{ tasks, samples, model,
measuredAt, version, metrics: [{ id, with, without, of?, noise? }] }` with `id` one of `resolved`
(of `of` tasks), `checks` (0 to 1), `cost` (USD per task) and `steps`. `noise` is what two runs of
one arm differ by: a difference within it is "no measurable difference", and a metric with no
`noise` claims nothing either way. A report with no metric it can draw reads as "attached, but
cannot be drawn yet". The measuring ([evals.md](evals.md)) writes the report in this shape.

### While a version waits

A library offers a new version only after its wait (7 days by default). The wait delays **applying**
a version by itself; it never hides a harness. While no version of a harness is offered:

- the catalogue lists it with `latest: null` and its versions as `waiting`, and the card says so;
- `GET /harnesses/:library/:name` and the tab's recommendations read the newest waiting version
  (naming it is how the engine allows it), so the page shows what it runs like any other;
- the page, the review, the wizard and the recommendation say from when it is available, and the
  action is **Use this version now**, never the primary one: it opens the review with the version
  named, and nothing is written without the same per-item consent. A plan that names no version is
  still refused by the engine;
- the wizard's picker lists offered harnesses only, so a new project takes a waiting starter only
  through the library page's "Create a project", which names the version.

## A new project from a harness, and the checks it offers

- **In the wizard** (`apps/web/src/pages/projects/`, [projects.md](projects.md#the-wizard-projectsnew)):
  a step "With a harness" shows the starter's command for the folder the project would get, with a
  switch of its own; Create project waits for it. The command is asked of the server without any
  consent first (`POST /projects/new-from-starter` answers the `create` stage and runs nothing), so
  what the person accepts is the exact text and hash the server will run. Pressing Create runs it
  and opens `StarterReview`, which reuses the apply review's file list, diff and item switches in
  two steps (what it writes, what runs) with no branch; confirming there writes the harness, makes
  the first commit and imports the directory.
- **From the library's detail**: "Create a project" (only for a harness with a `starter`) opens
  `/projects/new?harness=<id>&version=<v>`, and the wizard starts on that harness.
- **Checks as verification.** A harness's `checks` are commands it sets up (`pnpm lint`,
  `pnpm typecheck`). The Harness tab lists those of the applied harnesses (read from each harness's
  page at the version applied, because the lock holds no commands) and "Use to verify" opens a new
  orchestration with them already in its verification (`/orchestration?new=1&verify=…`, one
  `verify` per command). Nothing is stored and nothing is verified until the person launches that
  form: it is the confirmation. The wizard names the checks of a chosen harness and says the same.

## Tested end to end

`e2e/specs/harnesses.spec.mjs` walks the path in a browser against an isolated server:

1. A library is configured by its path (`PUT /harness-libraries`, wait 0 days; the public library is
   left out of the list so nothing is fetched from a network) and its harness is a card.
2. The Harness tab recommends the harness with the engine's evidence; the review lists its files, asks
   for the two executable items one by one (nothing preselected, Create branch off until both are
   accepted) and makes a branch. The checkout stays on `main`, at its commit, with no change.
3. After the person merges, an update that meets a line the team edited merges: the branch holds the
   harness's new rule and the team's own, and the lock moves on the branch only.
4. An update that meets an edit on the same line is a conflict: the server refuses to execute it,
   the review keeps Create branch off, no branch is made and the lock is byte for byte what it was;
   answering "Take the harness's" plans again and then the branch is made.
5. In a second repository the person leaves the hook out: the plan is made again without it and
   without its script, step 3 lists both as left out, and the branch holds the guide and the
   instructions but neither the script nor `.claude/settings.json`; the lock records the decline,
   and after the merge the tab reads the harness up to date with "2 items left out", not local
   changes.

The library is built by `e2e/harness-library/library.mjs` as a real git repository (tags
`guard@<version>`, `CODEOWNERS`, an `index.json` made by the engine's own `library index`), so the
spec exercises the engine's fetch, index, merge and lock, not a fake of them.

## The API

The routes, their codes and the `person` class of every write are in
[rest-api.md](rest-api.md#harnesses); the security rules in
[security-model.md](security-model.md#harnesses).

## Related

[[plans/harnesses.md]] · [[rest-api.md]] · [[security-model.md]] · [[cli-surfaces.md]] ·
[[reports/harness-spikes.md]] · [[evals.md]] · [[projects.md]]
