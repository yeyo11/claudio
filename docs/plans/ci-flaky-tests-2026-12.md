---
created_at: 2026-12-16T19:30:00Z
updated_at: 2026-12-17T12:00:00Z
tags:
    - plan
    - ci
    - tests
    - flaky
    - e2e
---
# The CI's flaky unit tests (2026-12)

Status: **in review**. Phase 4 of the CI-speed plan, its unit-test half: every unit test that failed
on CI between November and December 2026 and passed on a rerun of the same commit, taken to its
cause. The owner's rules stand: no quarantine and no automatic retries, so a red run means red.

## Method

The house method of [the November round](ci-flaky-tests-2026-11-09.md) and of
[the e2e waits](e2e-harness-waits.md):

- Read the failure on CI first (`gh run view <id> --attempt <n> --log-failed`).
- Reproduce on `main` by forcing the trigger, then fix the cause, in the product when the race is the
  product's.
- Wait on a condition, never on time. Never a longer timeout or a looser assertion as the fix.
- Prove the fix: the reproduction that failed passes at least 20 times after, under load.

"Under load" here means one test file run 4 at a time pinned to one or two CPUs
(`taskset -c <cpu> node scripts/test-tmp.mjs tsx --test ... test/<file>.test.ts`). That is a
harsher share of CPU than CI's 4-vCPU runner with four packages testing at once.

## The candidates

| Candidate | Seen on CI | Cause | Where it stands |
| --- | --- | --- | --- |
| `packages/core/test/workflow-watchdog.test.ts`, "a workflow whose end only its record tells…" | 3 runs (43604489399, 49264416340, 49264605378), all before #223 | Product race: the start-up recovery followed afresh a graph launched before it ran, which moved the time the record must postdate past an end already written. | Fixed by #223 (2026-12-14). Proved here, see below. |
| `packages/core/test/db.test.ts`, "two processes upgrading an old database…" | 49264605378, before #223 | SQLite's lock is not fair: the upgrading process takes it back between two migrations, so the waiter must outlast the whole chain, and 5 s of `busy_timeout` did not on a loaded runner. | Fixed by #223 (migrations wait up to 60 s for another process's upgrade). Proved here. |
| `apps/api/test/accounts.test.ts`, "the API serves the configuration mode…" (`undefined` vs `'shared'`) | 49264425779, before #223 | A reload during `add()` dropped the account just added. | Fixed by #223. |
| `apps/api/test/accounts.test.ts`, "PATCH renames and disables, and DELETE removes…" (500) | 49610626817, after #223 | Product race in `AccountStore.remove`, below. The 500 was the DELETE's, not the PATCH's. | Fixed in #234. |
| `apps/api/test/accounts.test.ts`, "refreshing reads the CLI itself…" (ENOENT on an account's `secret`) | 43761065257 | The same race: a removal whose `rm` failed had already deleted the secret and kept the record, a ghost the next refresh read. | Fixed with the one above, in #234. |
| `packages/core/test/chat-delivery.test.ts`, S-10 (ENOTEMPTY removing the data dir) | 49862023737 | Product: `Core.shutdown()` resolved with a save of `accounts.json` still under way. | Fixed in #235. |
| `packages/core/test/live-chat-guards.test.ts`, "holds the first message until the guard has armed" | 49834109805 | Test: it polled for a state that lives only while the process does. | Fixed in #237. |
| `packages/core/test/limit-holds.test.ts`, "a wait for a reset days away sleeps…" | 43694514861 | The test compared the next look with now instead of with the last look. | Fixed by #144 (2026-11-15), the day of the run, which did not have it yet. |

### Accounts: the removal raced every listing

`AccountStore.remove` deleted the account's directory first and dropped its record after. Every
listing reconciles the links of each listed account (`ref`, through `keyOf`, for every account, and
`reconcileAccountDir` makes the directory too). So a listing that ran while `rm` walked the
directory (another request, or the debounced `accounts.changed` the PATCH just before had fired) put
the directory and its links back, and `rm` failed with ENOTEMPTY. When that happened, the record
stayed behind a half-removed directory with no secret.

- **Reproduction.** Remove an account while another caller lists the accounts on every turn of the
  event loop: 200 of 200 removals failed with ENOTEMPTY. The api file under load (one CPU, four at
  a time) failed 1 run in about 80 with the CI's exact failure.
- **Fix.** `packages/accounts/src/store.ts`: the record goes first and is saved in the same tick, so
  no listing reconciles it and no reload reads it back. Then the links and the directory go. A
  directory that cannot be removed is left as an orphan, which start-up already names.
- **Proof.** A new store test ("an account removed while others list the accounts goes whole") fails
  on `main` and passes with the fix. `apps/api/test/accounts.test.ts` passed 40 of 40 runs under the
  same load after the fix.

### Shutdown: a write of the accounts file outlived it

A listing records the links it made with a save nobody awaits, and a chat's exit lists the accounts.
`Core.shutdown()` waited for the chats, the database and the probes, but not for that save. So
`accounts.json`, and its temp file beside it, could be written into the data dir after the server
had stopped. S-10 removes that dir as soon as the shutdown resolves.

- **Reproduction.** A probe that ran S-10's steps and compared the data dir right after the shutdown
  with the same dir 3 s later saw `accounts.json` change in 3 of 5 runs. The new test (below)
  failed 8 of 8 runs on `main`. S-10 itself did not fail locally in 16 runs under load: its window
  is the instant the temp file exists.
- **Fix.** `AccountStore.settled()` resolves once every write started so far has landed. The
  shutdown waits for it after the chats have ended, bounded by `SHUTDOWN_GRACE_MS` like its other
  waits.
- **Proof.** The probe then saw no write in 5 of 5 runs. "shutting the core down waits for the
  accounts file writes it started…" (`core-shutdown.test.ts`) passed 20 of 20 under load, and S-10
  passed 20 of 20.

### Guards: the test sampled a passing state

The guard state `armed` is shown only while the chat's process is alive (`LiveChat.guards`). With
`keepAlive: false`, arming, the one turn and the exit can all fall between two polls of the test's
10 ms loop. The poll then never saw `armed` and waited out its 15 s, though the guard had armed and
the message had gone out after it. Test 1 of the same file took 661 ms in that run, so the runner was
not slow: a late timer was enough.

- **Reproduction.** Poll every 200 ms instead of 10 ms: 3 of 3 runs fail with "timed out waiting for
  the guard to arm".
- **Fix.** The test records the guard state at every event of the chat and checks it read `armed`
  when the person's message went out, which is what the test is about. Nothing polls.
- **Proof.** 20 of 20 under load. A mutant that sends the message without waiting for the guard
  fails it.

### The two fixes of #223, proved

- **Watchdog.** The test #223 added ("a graph launched before the start-up recovery ran keeps its
  watcher…") forces the trigger: it calls `recover()` after the workflow wrote its record. With
  #223's change to `orchestrator.ts` reverted it times out every time; with it, the whole file
  passed 20 of 20 under load. CPU load alone did not reproduce the original failure in 8 runs with
  the bug present: the trigger is the order of two events, not their speed.
- **Database.** Forced with a 200 ms busy wait in each pending migration (a temporary knob, not
  committed), which stands in for a slow runner. Without #223's wait, the second process failed with
  "database is locked" at `BEGIN IMMEDIATE` in 2 of 2 runs, as on CI. With it, 20 of 20 passed under
  load. The 60 s bound is the upgrade's own wait, sized for a chain of migrations rather than for one
  write. It is not a test's timeout made longer.

## The browser half

### The runner's first Chrome start, cold after the image build

Run 49932856183, job `static`, step "The e2e runner's own tests": "a spec that hangs trips its limit
and leaves no browser or server behind" failed with "the spec never started: … Chrome did not expose
a debugging port in 30 s". Chrome printed only dbus noise, which every headless start on the runner
prints. It was the job's first Chrome start, right after `docker build` and the image smoke test,
with the smoke-test container still running. The API's boot before it took about 30 s, where it
usually takes a few. Every later Chrome start of the same step was fast and the step's other 20
tests passed.

- **Cause.** The waits did not match. The runner gave the API 120 s to start while the process lived
  ([e2e waits](e2e-harness-waits.md)), but gave Chrome a fixed 30 s, though a cold runner slows both
  the same way. The harness test had its own fixed 120 s for the spec to start, shorter than the
  runner's two limits together. Nothing recorded how long Chrome took, so a slow start went unseen
  until it failed.
- **Fix.**
  - `e2e/driver.mjs`: `waitForDebuggingPort` gives Chrome the API's margin, 120 s
    (`E2E_CHROME_START_TIMEOUT`), while Chrome lives. It fails at once, with Chrome's exit code and
    output, when Chrome exits or cannot be spawned.
  - `e2e/run.mjs` logs `- Chrome answered on its debugging port in N s` on every run, so a start
    that creeps toward its limit shows in the CI logs before it fails one.
  - `e2e/harness.test.mjs` waits for the spec to start until the runner exits (reported at once),
    within 300 s, which outlasts both of the runner's own limits.
  - `ci.yml`'s `static` job removes the smoke-test container (`docker rm -f`, `if: always()`)
    before the runner tests, so they no longer share the runner with an idle Claudio.
- **Proof.** Three new tests drive the wait with a stand-in Chrome. A slow one that keeps printing
  dbus noise and exposes its port after 2 s, by the stderr line or by the file, is waited for. One
  that exits is reported in about 0.4 s with its code and output, under a 120 s limit. A live,
  silent one fails at its limit, naming the limit and the knob. The cold start itself was not
  reproduced locally: it needs a cold page cache, which takes root to force. The new log line is
  there to measure it on CI.

## Seen once and not taken here

The scan of every rerun or failed CI run since 2026-11-01 found three more unit failures. Only runs
whose logs GitHub still serves were read. Each was seen once or on one day, and none is part of
this round:

- `apps/api`, "a message to an evicted chat inside its exit window is served by its replacement…"
  (43849666476).
- `packages/core`, "a dropped transfer goes on with Range from where the partial file ends…"
  (43661647814).
- `packages/mcp`, "without a usable CLAUDIO_API_URL it exits with 1…" (43592518137 and 43574898578,
  the same day, on `main`).

One more failed in this round's own verification, not on CI. `packages/core/test/adopt.test.ts`, "a
graph task whose worker was adopted goes on in the same attempt and is not run again", timed out
waiting for the graph to end in one full test gate (Sluice job `1797450350519-1089444-f300b8`, the
tree of #237, which does not touch it). It passed when the gate ran again, and passed 12 of 12 runs
alone under load. It is the next candidate. Its graph ends only through a worker adopted after a
restart, which is the ground of the watchdog race #223 fixed.

## Related

[[plans/ci-flaky-tests-2026-11-09.md]] · [[plans/e2e-harness-waits.md]] · [[plans/e2e-flakes-under-load.md]] · [[accounts.md]]
