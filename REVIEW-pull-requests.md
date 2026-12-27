# Splitting `fix/own-devices-and-worker-mesh` into stacked pull requests

Proposal only; nothing here has been cherry-picked or verified per pull request. The branch has 106
commits over `origin/main` (merge base `88a99dc5`). Drop out of a split: the 27 orchestration
merges, which carry no change of their own, and `0eccff70` with `ec1d048e`, which add this file and
take it out again. Every pull request is squash-merged, so the title below
is the commit `main` will get.

Two things cross every boundary and must be redone in each pull request rather than cherry-picked:

- the generated files: `apps/web/test/fixtures/{strings,class-names,module-graph}.json`,
  `apps/api/src/openapi/schemas.json` (`pnpm --filter @claudio/api openapi:schemas`),
  `apps/site/src/api/openapi.json`, `docs/status.md` counts, `scripts/unit-timings.json` and
  `e2e/timings.json`. Regenerate them on each pull request's tip; the "refresh the counts" commits
  (`4832a65e`, `1ddacf99`, `69a7af47`, `763b764a`, `27d5e667`, `f25279c4`, `1102488d`, `e49c08dd`,
  `0cb22ab3`, `cb4459c5`, `a614c6f0`, `d89ee115`) then vanish into the pull request whose change
  they count.
- three commits mix themes and must be split by path when cherry-picked: `73176220` (the
  orchestration-notices spec vs. the mesh-revocations spec and the fake daemon) and `f6ca40c2`
  (the "Not merged" phone summary vs. the owner's invite and join page), and `63c92310` (the
  same "open the app before localStorage" fix in both of `73176220`'s specs: each half follows its
  spec).

## Order

```
main
 ├─ 1 build(sluice)            gates first, nothing depends on the rest
 ├─ 2 test(...)                machine-independent tests, independent
 ├─ 3 fix(web) imports         independent
 ├─ 4 fix(orchestrator)        independent
 └─ 5 feat(mesh) own devices
     └─ 6 feat(orchestration) workers' mesh tools
         └─ 7 fix(mesh) limits off by default
             └─ 8a feat(mesh) My devices: daemon
                 └─ 8b feat(mesh) My devices: contract, core, routes, agent tools
                     └─ 8c feat(web) My devices: the tab and the card
```

1–4 can be reviewed and merged in any order; 5 → 8c are a stack and merge in that order.

## 1. `build(sluice): gate the mesh daemon and its real-daemon tests before a push`

- Commits: `81f08242` (the `mesh` and `mesh-daemon` gates in `.sluice.toml`, both in `[queue]`
  gates and in `.githooks/pre-push`; `scripts/unit-tests.mjs daemon`; CLAUDE.md, CONTRIBUTING.md,
  `docs/decisions/local-verify-gates.md`, `docs/development.md`, the developer and qa agents),
  `05ad4ff3` (the daemon tests' scratch directories under `/tmp`, without which `mesh` fails on a
  machine whose `TMPDIR` is long: a Unix socket path holds at most 107 bytes).
- Depends on: `main` only. `main` already has nine core/API test files that read
  `CLAUDIO_MESH_TEST_BIN`, so `unit-tests.mjs daemon` has work on `main` and its "no test file reads
  the variable" guard does not trip.
- Why first: every later pull request touches `crates/claudio-mesh` or the daemon tests, and should
  be pushed through the new gates. It changes `.sluice.toml`, which Sluice's merge queue judges with
  the target's configuration (`config_changed`): it must land on `main` before any train carries the
  others.
- Check: `cargo fmt --check` on `main`'s crate must pass for the `mesh` gate to be green there; if it
  does not, `cdd740c5` (now in 5) belongs here instead.

## 2. `test: the account tests and the unreachable spec no longer depend on the machine`

- Commits: `4e15e33d` (accounts tests unlink directory links as the store does), `360d8eff`
  (`unreachable.spec.mjs` waits for the calls already sent before the outage), `6ee3e871`
  (`paging-held.spec.mjs` clears the 250-entry resource timing buffer before each window of reads
  it checks; it failed on every run of this branch).
- Depends on: `main`.

## 3. `fix(web): a chunk that would not load is no uncaught error, and no false reload offer`

- Commits: `08f4adeb`, `0cff1f9c`, `78f13369`.
- Depends on: `main` (touches `App.tsx`, `main.tsx`, `ReloadOffer`, `RouteError`, `CodeEditor`,
  `WidgetBoundary`, `Transcript.tsx`, `reload.spec.mjs`; no mesh code).

## 4. `fix(orchestrator): tell the truth about a task's status`

- Commits: `9c16fc0c`, `15e1f785`, `aee0c631`, `b5216081`, the orchestration half of `f6ca40c2`
  (the phone's "Not merged" summary), and from `73176220` `e2e/specs/orchestration-notices.spec.mjs`
  with its `e2e/timings.json` line, and that spec's half of `63c92310`.
- Depends on: `main`. Rebase 6 on it if both land: both touch `Orchestration*.tsx` and the
  orchestration locales.

## 5. `feat(mesh): let the owner's other devices join a shared project, and replicate revocations`

- Commits: `2090a1f9`, `023fd55b`, `cdd740c5`, `73d5000f`, the sharing half of `f6ca40c2` (invite
  dialog, join page), and from `73176220` the mesh-revocations spec, `phantom.revoke()` in
  `e2e/specs/mesh-shared.mjs`, the fake daemon's changes, `packages/core/test/fake-mesh-shared-revocations.test.ts`
  and `docs/mesh-fake-daemon.md`, and that spec's half of `63c92310`.
- Depends on: 1 (its Rust and real-daemon tests should pass `mesh` and `mesh-daemon`).

## 6. `feat(orchestration): give workers and flow runs a shared project's coordination tools`

- Commits: `94d92553`, `ac1335f6`, `4832a65e`.
- Depends on: 5 (same mesh routes and `security.ts`); rebase over 4 for the orchestration screen.

## 7. `fix(mesh): no usage limit on the person's own agents by default`

- Commits: `79f72eb9`, `1ddacf99`, `5f1c99bf`, `339f761f`, `dff8302b`, `098869c7`, and the wake
  budgets half of `73d1ccdf`.
- Depends on: 6. Carries the owner's standing rule (no limit on by default for the person's own
  agents; limits on what other people can cause stay on).

## 8. My devices, in three

The private space between one person's devices. One pull request would be over a hundred files;
three keep each reviewable on its own layer.

### 8a. `feat(mesh): the My devices space in the daemon`

- Commits: `425f132a`, `1ebd419f`, the daemon half of `5f669677` (`crates/claudio-mesh/**`), and the
  plan: `cf1d5584`, `0118a86b`.
- Depends on: 7 (and 1 for its gates).

### 8b. `feat(mesh): the My devices space's contract, core, routes and agent tools`

- Commits: `fe3b3684`, `b192eae5` (retitle on squash: its subject "W3: the own_* tools for agents"
  breaks Conventional Commits; the squash title above fixes it), `0395dc71`, the core/API/fake half
  of `5f669677`, `685f2fed`, `6cccd11b`, `ff5d7426`, `2077f2ae`, `a9b64702`, `dcd36112`,
  `60c93673`, and the My devices half of `73d1ccdf`.
- Depends on: 8a. `6cccd11b` needs 6 (the workers' toolsets).

### 8c. `feat(web): the My devices tab and its settings card`

- Commits: `58af246a`, `009fbcd4`, `d9d5edc2`, `0caee8d6`, `46283ee3`, `27caace1`, `5ace6d93`,
  `093a1252`, `9ed825f1`, `e6190c97`, `0cb22ab3`.
- Depends on: 8b.

## Left over

- `16870a2a` `fix(web): a project page's crumbs give way only at the project's name` touches only
  `TopBar.tsx` and `shell.css`: it can ride in 8c (where it was found) or go alone on `main`.
- The e2e suite has to pass on each pull request's tip before it is opened (CLAUDE.md); CI runs it
  on every pull request anyway. Spec files that belong to a later pull request must not be in an
  earlier one, or that one's suite fails.
