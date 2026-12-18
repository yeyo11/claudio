---
created_at: 2026-12-16T19:30:00Z
updated_at: 2026-12-17T20:30:00Z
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
| `packages/core/test/parked-holds.test.ts`, "an adopted chat's CLI keeps calling the API with its old token…" | 49978602172, 49971874584, 49862023737 | Test: it read the CLI's `/proc/<pid>/environ` while the CLI was still in its `execve`, when the file reads empty. | Fixed here, see below. |
| `packages/core/test/collab-sync.test.ts`, "three installs: sync of every kind…" (`timed out waiting for Cleo syncs Ana too`) | 49997361103 | Product, on the minimal preset: a joiner signed in by a relaying member kept no address for the owner, and the owner had none for it. | Fixed here, see below. |
| `chats: saving the chats failed: statement has been finalized` (logged, not a failure) | 49997361103 and others | Mostly tests closing the database before their chats' processes close. Once the product's: `stopAll()` resolved before the CLI it killed had closed. | `stopAll()` fixed here; the test noise left. |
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
restart, which is the ground of the watchdog race #223 fixed. It is taken below.

### Adopt: a shutdown dropped the prompt it had just written

- **Seen.** "a graph task whose worker was adopted goes on in the same attempt and is not run again"
  timed out waiting for the graph to end, once in a full test gate. Its neighbour "a turn that ended
  while no server was there is read from the replay…" fails the same way under load: it times out
  waiting for the result written with nobody reading.
- **Reproduced.** Alone, the test passed 12 of 12 under load, and so did runs with a delay forced
  before the shutdown, before the restore or before the recovery. What reproduced it was the whole file,
  four copies at a time pinned to two CPUs with two busy loops beside them. In two batches, 4 runs of
  10 and 4 of 8 failed, on one of the two tests or the other. In a third batch of 8, none did.
- **Looked at.** On a failure, the worker's `out.jsonl` was empty. Its `in.jsonl` recorded the
  prompt as written, the `turn` file was there, and there was no `exit.code`. `ps` showed the fake CLI
  alive for 20 s with no CPU time, waiting in `ep_poll`. It never read the prompt.
- **Cause.** A FIFO keeps its bytes only while a descriptor is open on it. The server opens the FIFO
  and writes the prompt at once, and the wrapper, a `sh` it has just spawned, opens its own end
  later. These tests shut the server down right after the turn starts. On a loaded machine the
  shutdown's `detach` closed the server's descriptor before the shell had run, and that descriptor was
  the only one. The kernel dropped the prompt with it. The wrapper then opened an empty FIFO, and
  the CLI waited for input that never came. The same holds outside the tests: a restart right after a
  chat starts loses its first message.
- **Fix.** On `detach`, `ParkedInput.mute` stops writing at once, as before, but closes the
  descriptor only once the wrapper holds its own. A pid file means the wrapper holds it, since the
  wrapper opens the FIFO before it starts the CLI and writes the pid after. A wrapper that is gone
  never will. The wait lasts at most 10 s. `ParkedProcess.released` resolves when the descriptor is
  closed, and `ChatManager.stopAll` waits for it, so a server that exits after its shutdown does not
  close the descriptor early through its own exit.
- **Proved.** A new test forces the trigger: "a prompt written just before the server lets go,
  while the wrapper has not opened its end of the input yet, still reaches the CLI". It starts the
  wrapper under a `sh` on `PATH` that sleeps for a second, checks the prompt is written and that there
  is no pid file yet, and lets go. Without the fix it timed out in 2 runs of 2 (the CLI never answers).
  With it, it passes. Under the load that reproduced the flake, the whole file then passed 24 of 24
  (all 15 tests each time), where 8 of the 18 runs of the first two batches had failed without it.

### Adopt: the second server read the row after the first had exited

- **Seen.** "two servers starting at once never both adopt one process" failed once on CI with
  `adopted, adopted` (run 49971874584, `unit-core (1/2)`, PR #258, which changes only
  `e2e/timings.json`). It was the first CI run after #256. It failed in no other of the last 60 CI
  runs. The `ERR_IPC_CHANNEL_CLOSED` in the same log comes from the terminal host of a
  `terminals-lifetime` test, whose test passed. It is not part of this failure.
- **A regression from #256?** No. #256 changed only what happens when a server lets go of its
  processes. In this test the parent lets go after `parked.cli()` has read the `pid` file, so `mute`
  finds the wrapper holding the FIFO and closes at once, as before. The two children only adopt. The
  race has been in the test since it was written in #157.
- **Cause.** The test's, not the product's. Each child is a server that busy-waits to a common
  instant, reads the row, calls `adopt` and exits at once. A child scheduled late, past the moment the
  other had adopted *and exited*, read a row whose owner was a dead process. Taking a process over
  from a dead owner is what adoption is for, so it adopted too. That is two adoptions one after the
  other, not two at once. The guarded `take` was never crossed: when both children read the row
  together, one answers `taken` or `held`.
- **Reproduced.** A delay of 300 ms forced in the second child, between the common instant and its
  read, failed the test 2 of 2 with the CI's own `adopted, adopted`. A diagnostic line showed the late
  child reading `owner` = the first child's pid, about 300 ms after that child had exited. Unforced,
  24 runs of the test under load (4 copies pinned to two CPUs, two busy loops) passed. The children
  reached the read up to 17 ms late, and a child took about 10 ms from its answer to its exit. CI's
  window was the same, only wider.
- **Fix.** Each child answers and then stays up until the parent closes its stdin. The parent does
  that once both have answered, so a late reader always finds a live owner. The product is
  unchanged, since the property this test guards held all along.
- **Proved.** With the forced delay kept, the test passed 3 of 3 alone and 20 of 20 under load. In
  every run one child answered `adopted` and the late one `held`. With the delay taken out, the whole
  file passed 20 of 20 under load (all 15 tests each time).

### Parked holds: the CLI's environment read in the middle of its exec

- **Seen.** "an adopted chat's CLI keeps calling the API with its old token…"
  (`packages/core/test/parked-holds.test.ts`) failed at its first assertion,
  `token.startsWith(CHAT_TOKEN_PREFIX)`, in `unit-core (1/2)` of runs 49978602172, 49971874584 and
  49862023737, and passed on other runs of the same trees. The test reads the token the way the CLI
  holds it, from `/proc/<cli pid>/environ`. The read did not throw, so the file was there and its
  content had no `CLAUDIO_API_TOKEN=agc_…` in it.
- **Not a neighbour.** Each test file runs in its own process. The test has its own `tempConfig()`
  data dir, and the CLI's environment is built in `ChatManager` from the server's, with any inherited
  `CLAUDIO_API_TOKEN` deleted and a freshly minted one set. Nothing another test does reaches it.
- **Cause.** The test's. The wrapper writes the CLI's `pid` file right after its fork, before the
  CLI's program runs, and `parked.cli()` accepts that pid as soon as its parent is the wrapper. The
  fixture CLI starts through `#!/usr/bin/env node`, so the pid goes through two `execve`s. While the
  kernel replaces a process's image, `/proc/<pid>/environ` reads **empty**: the new memory map is in
  place before its environment bounds are set. A probe (a background job started by `sh` and read in
  a loop from the moment its pid is written) saw this in every run: about 1 ms after the fork, after
  reads that held the token, with `/proc/<pid>/exe` already `node`. That window lasts microseconds
  when the CPU is free. On a loaded runner the exec can be preempted inside it, and the test's single
  read landed there.
- **The product is right.** It never reads the token back from the process. A token is checked
  against the hash in the process's row, bound to the pid and the start time. Neither changes across
  an exec. `claudioChildren()` (`processes.ts`) also reads `environ`, as a snapshot. A process caught
  mid-exec is left out of that one listing, which errs on the safe side.
- **Reproduced.** Unforced, the test passed 10 of 10 on one CPU with four busy loops. By the time
  `start()` returns, the exec is usually over. Forced: the CLI was started through a shim that sleeps
  100 ms and then `exec`s the fixture, the CLI's pid was taken the moment it was forked, and the
  test's read was repeated for 400 ms with the same assertion on each read. The test failed 5 of 5,
  each time on a read with no token.
- **Fix.** Before it reads the environment, the test waits until the CLI has written to its output.
  A line there means the process runs its own program, past every exec. The assertion is unchanged.
- **Proved.** The same forced reproduction, with the wait added, passed 25 of 25 on one CPU with four
  busy loops. The whole file passed 20 of 20 on two CPUs with four busy loops (all 11 tests each
  time).

### Collaborators: a joiner signed in through a relay could not find the owner again

- **Seen.** "three installs: sync of every kind, live, a relayed join…"
  (`packages/core/test/collab-sync.test.ts`) failed in `unit-core (2/2)` of run 49997361103 with
  `timed out waiting for Cleo syncs Ana too`, after 37.5 s. The rest of the test takes about 8 s, so
  the runner was not slow: one wait never ended.
- **Cause.** The product's, on the minimal preset (no relay, no discovery), which the tests and the
  e2e harness use. There an install dials a peer only by a ticket it was told (a `hello` carries one)
  or over a connection already open (`reachable` in `service.ts`). Cleo joins while Ana, the owner,
  is offline. Ben holds her request, Ana comes back and accepts it. Cleo's pass over her waiting
  joins asks Ana (by the invite's ticket) and Ben for the chain. When the chain that signs her in
  came from Ben while no connection to Ana was open, Cleo held no address for Ana: her runs failed
  with `no address is known for the peer`, retried with backoff, for ever. Ana could not dial Cleo
  either, as she had never heard from her. The invite in Cleo's hands carried Ana's ticket all along,
  and it was dropped with the pending join.
- **What closed the connection.** A trace of the failing run showed it: Cleo's first dial to Ana,
  made while Ana was offline, completed when Ana came back on the same port. In the same
  millisecond, a request that had waited on that dial for longer than the test's `idleMs` (3 s)
  gave up and called `stalled`, which closes every connection to the peer, the new one included. In
  production `idleMs` (30 s) is longer than the dial's own timeout (20 s), so this window is the
  test's, but any dropped connection at that moment leaves the same dead end.
- **Reproduced.** Unforced, on all 16 CPUs, 4 copies at a time: 1 failure in 16 runs, with the CI's
  exact message, and in 6 of the 16 Cleo logged `no address` for Ana at least once (she recovered
  only because a connection happened to be open). Pinning to 1 or 2 CPUs did not reproduce it: the
  timing needs a fast machine, as on CI. Forced (a temporary line that closed Cleo's connection to Ana
  when a relayed join completed): 3 of 4 runs failed with the same message.
- **Fix.** `packages/core/src/collab/service.ts`: when a join completes, the joiner keeps the tickets
  its invite carries (the owner's, and those of the members it names) as where to dial them, unless a
  `hello` already told it one. Cleo then dials Ana herself, and her `hello` gives Ana her ticket.
- **Proof.** A new test with an in-process network, "a member signed in through a relay while her way
  to the owner was down reaches the owner by the invite, without discovery"
  (`collab-join-answer.test.ts`), cuts the way between Cleo and Ana before Ana accepts. It failed 2 of
  2 before the fix and passes after. The forced reproduction passed 12 of 12 with the fix.
  `collab-sync.test.ts` passed 36 of 36 after it (24 on all CPUs, 4 at a time, and 12 pinned to 2
  CPUs, 4 at a time), and no run logged `no address` for Ana.

### Chats: "statement has been finalized" in the unit logs

- **Seen.** The same shard logged `chats: saving the chats failed: statement has been finalized` 39
  times, after tests of many files. It is `ChatManager.persist` writing a chat after the database it
  writes to was closed.
- **Mostly the tests'.** Most tests end with `runs.stopAll()` without awaiting it, then `db.close()`.
  A chat writes how it ended when its process closes, which happens after that. The write fails,
  `persist` keeps the chat dirty and logs it, and nothing else is affected. In production
  `Core.shutdown()` awaits `stopAll()` before it closes the database.
- **And once the product's.** "stopping every chat waits for their processes…"
  (`chat-retire.test.ts`) awaits `stopAll()` and still logged it. `stopAll()` sends SIGKILL to a CLI
  that ignored SIGTERM for the whole grace period, then resolved without waiting for it to close. So
  in `Core.shutdown()` the chat's last write came after `db.close()`, and was lost.
- **Fix.** `stopAll()` now waits for the processes it killed to close, bounded by the same grace
  period. The test checks that the killed process has closed (its `process-closed` event, which
  comes right before the write) when `stopAll()` resolves. It failed 3 of 3 before and passed 3 of 3
  after, and the message is gone from its run.
- **Left as it is.** Making every test await `stopAll()` was tried: it touched about 45 files and
  still left 21 of the messages in core, from tests that close the store under other services. They
  are noise, not failures. The tests were not changed.

## The browser half

The e2e specs and CI steps that failed on CI and passed on a rerun of the same commit, read the same
way. "Under load" for a browser spec means its tab slowed 6 times (Chrome's CPU throttling, the
driver's `E2E_CPU_THROTTLE`, set for the reproduction only), with the copies of the spec running two
shards at once through Sluice's `e2e` gate.

| Candidate | Seen on CI | Cause | Where it stands |
| --- | --- | --- | --- |
| `e2e/specs/search.spec.mjs`, "the API finds every hit, loaded or not" | 49820131752, 49633751490 (shard 1/4) | Product race in `SessionStore.findFile`, below. The API answered 404 for a transcript just written. | Fixed in this change. |
| `e2e/specs/accounts-config.spec.mjs`, a click on a listbox option timed out | 49264259500 (shard 4/4), a branch without 28237812 and #223 | The Preferred account Select was clicked while disabled by the save of the switch before it: the API had stored the rule, the page had not heard back yet. | Fixed on `main` by 28237812 (the spec waits for the card) and #223 (`select()` waits for an enabled trigger). Proved here, below. |
| `e2e/specs/merge.spec.mjs`, axe colour contrast on `.toast-title` | 49264387675 (shard 1/4), a branch without #223 | A toast scanned while it faded in (its opacity animates even under reduced motion). The colours themselves pass: `--text` on `--bg-hover` is about 14:1 in dark and 16:1 in light. | Fixed by #223 (`axe()` waits for every toast to be fully shown). Nothing to change. |
| Claude CLI install, `curl` exit 35 | 49264457032 (shard 4/4), a branch without #223 | A TLS handshake cut short while downloading `install.sh`. That download had no retry. | Fixed by #223 (`--retry 5 --retry-all-errors`). The downloads inside the pinned `install.sh` still have no retry; see "Left open". |
| `docker` job, `429 Too Many Requests` from `auth.docker.io` | 49905138566 and other runs of 2026-12-16 | Docker Hub's anonymous limit on the runners' shared IPs. | Fixed in #242: the base image comes from `public.ecr.aws/docker/library/node`, with the same digest. |
| `e2e/specs/motion.spec.mjs`, "the terminal draws its cursor at off" | Not on CI: this round's own whole-suite run (Sluice job `1797458280506-1089444-327d6e`) | The spec found the cursor drawn and read it again in a second look. Right after the panel opens, xterm can leave the cursor out of the next render. | Fixed in #246: the cursor and its blink are read in the wait that finds it. Its terminal step alone, under a 6x throttle, failed 10 of 12 before and passed 10 of 10 after. |
| `e2e/harness.test.mjs`, "a spec that hangs trips its limit…" ("Chrome did not expose a debugging port in 30 s") | 49932856183 (`static`, the runner's own tests) | The job's first Chrome start, cold after `docker build`, beside the smoke-test container: Chrome had a fixed 30 s where the API has 120 s while it lives. | Fixed in this change, below. |
| Shard `e2e (1/6)` ran until GitHub killed the job at 20 min, with no log and no artifact | 49989813113 (workflow_dispatch on `main`, 1e7bcc5b) | Not found: no trace survived. What was ruled out, and why the next one will name itself, below. | Made loud in this change: a watchdog process, a run limit under the job's, a log uploaded from every shard. |

No e2e spec failed on CI after #223 landed (2026-12-14 15:38) except `search.spec`, by a scan of every
failed or rerun CI run since then.

### Search: a transcript the watcher had just reported answered 404

While the transcript watcher runs and the listing has looked at every file once ("trusted"),
`findFile` skips the disk for a session the listing does not know. It looks only at what the watcher
reported since. Two windows broke that:

- A listing takes the reports and clears them before it reads the files. A read of one chat during
  that look found neither a report nor a listed entry.
- Node's recursive watch names a new directory first, and the files already in it only after it has
  walked the directory. A transcript written into a new project directory was unknown until the walk
  ended. Claude Code makes that directory with a new project's first chat. `search.spec` makes it
  and searches at once.

- **Reproduction.** On `main`, a temporary spec that opened the app first (the event stream starts
  the watcher, and the chat list makes the listing trusted, as an earlier spec does on a CI shard),
  then ran `search.spec`. A temporary delay of 3 s on every event the watcher names inside a
  directory stood in for the walk. It failed as on CI: `404 chat not found`.
- **Fix.** `packages/core/src/sessions.ts`: what a look took from the reports stays visible
  (`takenFiles`, `takenDirs`) until the look ends. `findFile` also tries `<dir>/<session>.jsonl` in
  every project directory reported or taken. A session nobody wrote is still answered without a look
  at the disk. `search.spec`'s check now says the status and what came back.
- **Proof.** The same forced order passed with the fix. Without the delay, 12 copies of the
  reproduction and `search.spec` passed 13 of 13 in one gate. Two new tests in
  `transcript-listing.test.ts` cover the two windows.

### Accounts-config: proved, not changed

With the two waits of `main` taken out (cardIdle and `select()`'s wait for an enabled trigger), 6
copies of the spec under a 6x throttle failed 6 of 6, and then 5 of 6, each with CI's "timed out
waiting for: click [role=listbox] [role=option]". With the waits, 10 copies passed 10 of 10, and 6
more passed 6 of 6 earlier. The copies cleared the project's folder between runs, because a project
name cannot be created twice in one sandbox.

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

### A shard that hung silently

Run 49989813113, job `e2e / e2e (1/6)` (154090552120), on 1e7bcc5b. Every step up to "Install
Claude Code" passed by 06:12:06Z. The step "End-to-end (headless Chrome), shard 1 of 6" ran until
GitHub killed the job at its 20 minutes (06:31:36Z): about 1,170 s where that shard takes 450 to
470 s. The job was marked done at 06:36:36Z, 5 minutes later, which is GitHub's cancel timeout: the
step's processes did not end on the cancellation's signals either. Its five sibling shards passed,
and the same split (#258's timings) passed on every other run of the day, about 30 shard-1 runs since
00:17Z. A scan of every e2e job since 2026-12-10 (420 jobs) finds no other shard over 863 s.

Nothing of it survived. The job log is gone (`BlobNotFound`), the screenshots upload ran only
`if: failure()` and the timings upload only `if: ${{ !cancelled() }}`, and a timeout counts as a
cancellation, so neither ran. The steps after it show no start at all.

- **Why nothing fired.** The runner's limits were all timers of the process that hung, and the one
  for the whole run, `E2E_TIMEOUT` (25 min), sat above the job's `timeout-minutes: 20`, so it could
  never fire first. The per-spec limit cannot explain it either: the longest limits of that shard
  (`merge` and `ui-overlays`, 600 s; `a11y-projects`, 300 s) put a spec that ran out its limit at
  about 900 to 1,050 s into the step, and then the runner stops. So the hang sat outside every spec
  timer, or kept the runner's event loop from running its timers, or starved the machine.
- **What was checked and ruled out.**
  - Every await of `e2e/run.mjs` outside a spec's `within()`: the API's start and restart (bounded,
    120 s, each probe 5 s), the tab's reset and a failure's screenshots (each DevTools call 60 s),
    stopping a server (synchronous, at most about 5 s). Not bounded: Chrome's own HTTP endpoints
    (`/json` at launch, up to 60 tries with no timeout each; `/json/new` and `/json/close` for a
    peer's tab) and the DevTools socket's opening, which waits for an `open` or an `error` that a
    stuck handshake never sends. Each is now bounded (10 s a request, 15 s of tries, 60 s for the
    socket). None of them shows a way to fail on CI, but each could hang without a timer.
  - The 19 specs: no loop without an end (`eventually`, the specs' own `until`, `waitFor` all check
    their deadline on each turn), no `timeout` export longer than 600 s. The synchronous calls are
    bounded: `merge`'s `DatabaseSync` with `busy_timeout = 15000`, and `git` through `spawnSync` /
    `execFileSync` on local repositories, with stdin closed.
  - Something holding the step's pipe (`pnpm e2e | tee`) after the runner exits: the runner starts
    its servers and Chrome with their own stdout ignored and stderr piped to itself, never to the
    step's pipe, so none of them can keep `tee` waiting.
  - Reproduction, on 1e7bcc5b through Sluice's `e2e` gate, each run on a tree of its own so none was
    a cache hit: the 19 specs of that shard passed 4 of 4 (19 of 19 each, 234 to 495 s with the
    build); its five fakeCli specs alone, behind the restart, passed 3 of 3 (213 to 223 s); with every
    tab throttled 4 times (`E2E_CPU_THROTTLE`'s default set to 4 in a scratch commit), 16 specs passed,
    `a11y-projects` in 143 s and `ui-overlays` in 113 s, before the job was cancelled at 605 s with
    `merge` running because the session that queued it ended (a SIGTERM from the queue, not a hang).
    No spec ran near its limit and no phase stalled.
  - CI's history: the same split passed about 30 times on 2026-12-17 alone, so the hang is rare and
    may be the runner's (a VM that stalls takes its log with it, and the steps after the hung one
    never started), but nothing proves that either.
- **What happens now.** The shard is watched from a second process, and every limit sits under the
  job's, so the next hang fails with its name, a list of the processes, and an artifact:
  - `e2e/watchdog.mjs` runs `e2e/run.mjs` as its child. The runner writes each phase it enters
    (server start, Chrome launch, server restart, each spec, teardown) to the log as
    `- HH:MM:SS +Ns <phase>: started (limit N s)` and to a pipe of the watchdog's (fd 3,
    synchronously), with the process groups it starts, the directories it removes, and a beat every
    second. The watchdog stops the run when a phase outlives its limit by 30 s, when the beat stops
    for 120 s (`E2E_STALL_TIMEOUT`: a synchronous call that never returns), when the machine has had
    less than 5 % of its memory available for 20 s (`E2E_MIN_FREE_MEMORY`), or when the run is 30 s
    past `E2E_TIMEOUT` and did not stop itself. It prints why, with the phase and how long it ran,
    then every process of the run with its state, what it waits in (`wchan`) and its memory, and the
    machine's five largest processes. It sends SIGTERM, then SIGKILL after 10 s, stops every group
    the runner reported and removes its directories, and exits 1. Every two minutes it also logs the
    phase, the free memory and the load.
  - The runner's own run-limit message names the phase it was in.
  - `e2e.yml` sets `E2E_TIMEOUT` to 16 min, the step's `timeout-minutes` to 18 and the job's stays
    20, so the run's own limit, then the watchdog, then the step's limit each come before GitHub's
    kill of the job, and the uploads have 2 min. The log (`e2e-shots/e2e.log`, in
    `e2e-screenshots-<k>`) and the timings are uploaded `if: always()`, from every shard.
- **Proof.** `e2e/watchdog.test.mjs` tests the decisions on a clock passed in, and `supervise` against
  stand-in runners: one blocked in `Atomics.wait` (stopped in about 3 s with a 1.5 s stall limit,
  its group stopped and its directory removed), one in a phase nobody bounds while its loop turns,
  one on a machine short of memory, and one that exits on its own and keeps its code.
  `e2e/harness.test.mjs` has the real runner meet a spec that blocks its event loop for good: it
  fails naming `spec probe.spec.mjs`, with no Chrome, server or sandbox left. The whole suite passed
  through the watchdog (Sluice job `1797491265410-1089444-74ba42`, 112 of 112).

### Left open

- **The cause of the shard that hung (49989813113).** Not reproduced and not found. The next one
  stops with its phase named, the processes of the run listed and `e2e.log` uploaded: read that
  first (`gh run download <id> -n e2e-screenshots-<k>`). Since #274 it stops within about 7.7 min of
  the run's start rather than 16, because a run's limit follows its predicted seconds and a spec's
  its recorded time ([decisions/e2e-two-parts-per-shard.md](../decisions/e2e-two-parts-per-shard.md)).
- **`chats.spec`, under two parts a shard (#274).** It wrote three transcripts and read `/chats` at
  once, but the listing trusts the transcripts watcher, which on the loaded runner had not reported
  them yet. The spec now waits for them, up to 10 s.
- **`reviews.spec`, a merge request's approval, under two parts a shard (#274, run 50051854373).**
  The spec read the review block once "Reading the review" was gone, but the GitLab approval is a
  query of its own (`apps/web/src/pages/tasks/item/Review.tsx`), and on the loaded runner it had not
  answered yet: the block had the threads and no "Your approval" row. The spec now waits for that
  row before it reads the block.
- **`live-monitor.test.ts`, the refusal's doubling wait, in `unit-rest` (#274, run 50059536121).**
  The first gap between two reads of the overview was 88 ms where the spell is 100 ms. The feed and
  the overview start together and the first refusal of either opens the quiet spell, so the
  overview's first read can reach the server after the feed's refusal began it. The app is right;
  the test now counts the first spell from the first request of the two.
- **`terminals-lifetime.test.ts`, reapStrays, locally (#274).** It recorded its rows under a fixed
  "dead" server pid, 4,000,000; on a busy host with `pid_max` 4,194,304 that pid was alive, owned the
  rows, and nothing was reaped. The test now takes the first pid from there that nothing holds.

- **The installer's own downloads.** `install.sh` (pinned by checksum) fetches the manifest and the
  binary with a bare `curl -fsSL`, with no retry. A TLS blip there would still fail a shard. It has not
  happened on CI. If it does, retry the whole install step (a loop of up to 3 runs of
  `bash /tmp/claude-install.sh`), since the script cannot be edited.

## Related

[[plans/ci-flaky-tests-2026-11-09.md]] · [[decisions/e2e-two-parts-per-shard.md]] · [[collaborators.md]] · [[plans/e2e-harness-waits.md]] · [[plans/e2e-flakes-under-load.md]] · [[accounts.md]]
