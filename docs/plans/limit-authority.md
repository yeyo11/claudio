---
created_at: 2026-12-18T09:00:00Z
updated_at: 2026-12-19T19:00:00Z
tags:
    - plan
    - study
    - accounts
    - rotation
    - rate-limit
    - restart
    - architecture
---
# One authority for usage limits: why the fixes kept missing, the map, and the end state

On 2026-12-17 the owner lost a night: a chat sat at its weekly limit with three accounts free, and
did not go on when they had room ([incident report](../reports/limit-no-rotation-2026-12-17.md)). It
was not the first fix in this area. This study:

- explains why each earlier fix missed the owner's case;
- maps every path where a run meets a limit;
- defines the end state as a short list of invariants, with a test matrix;
- records what this change builds and what stays open.

## 1. History: what each attempt assumed

| When | Change | What it assumed | Why the owner's case survived it |
|---|---|---|---|
| 0.1.0 (2026-10-16) | `cb9035e74` run on an account, move at a limit, then wait; `6597a03` a sign-in failure moves like a limit | The limit is seen when the process ends, and the replay starts a new process at once | The replay's start was never expected to be refused |
| 0.2.1 | #21 (R10, R11): a wait goes on with the first account that has room; Run now | A wait that exists will find the room | The owner's wait existed for 38 ms |
| 0.12.0 | #72, regression audit §2: `roomFor` reads only the accounts the chat can go on with | A wrong account choice was the defect | The choice was right (`acc-c9283279`); the start failed |
| 0.18.0 | #124 (D1): a person's chat waits and resumes by itself | `rotateOnLimit` on means the chat will go on | True only while the wait is open |
| 0.18.0 | #128: a chat at its limit survives a restart, and a refused resume leaves it as it was | Only a full runtime refuses a resume (`RunSlotRefusal`) | The session guard's refusal was not one of them |
| 0.18.0 | #136 (t8): one sweeper, rows as the only state, probes, the turn kept in the row | A row is restart-proof; a failed row is a real failure | It ended `failed` for a refusal that passes |
| 0.18.0 | #143: an early reset is noticed by `get_usage` probes | Readings were stale | Readings were fresh: `acc-c9283279` read 5 %/57 % |
| 0.19.0 | #156/#157: parked CLI processes, on by default in the desktop | `close` means the CLI is gone, as it does for a child on pipes | `ParkedProcess` closed with the wrapper when it had not learned the CLI's pid, which was nearly always |
| 0.19.1 | #164: credits stopped outside the lead's turn; a rejection the CLI goes past is no limit | The stop is what matters | The stop is what started the race below |
| 0.21.x | #254: twins (two dirs signed in as one account) count as one | The rotation moved onto a spent twin | No twins exist on the owner's machine |

The pattern: every fix proved its path **with child processes on pipes**, where `close` follows the
CLI's exit. Since 0.19.0 the desktop runs **parked** processes, where `close` followed only the
wrapper. Since 0.18.0 the rotation trusted that every refusal except three is final. Each fix was
right for its own path; no test crossed the seam between the process layer and the rotation.

## 2. The map

The agent that drove the map read every path below in the code. File and line references are in
the incident's working notes; the table keeps what decides behaviour.

**Detection, for every path.**

- A result with `api_error_status` 429 (limit) or 401 (sign-in). The text of the error is never
  parsed.
- A stream `rate_limit_event` with `status: rejected`, unless its overage fields say credits took
  over.
- The credits check (`checkCredits`) against the account's setting.
- A workflow journal's 429/401 (`limitReached`).

**Readings** come from three sources:

- the stream, only while something runs on the account;
- the CLI's usage cache, read every 5 min;
- `get_usage`, asked on Refresh, by wait probes (5/15/30/60 min without a reset, 15/30/60 with one)
  and by the credits probe.

A reading older than its window's reset folds to `unknown`, which `choose` may use.

**The decision** is `choose`, in `@claudio/accounts`, applied in this order:

1. the pin;
2. the preferred account, with hysteresis;
3. staying put under the threshold;
4. the strategy pool;
5. over the threshold but not out;
6. credits as a last resort;
7. else `waitUntil`, the earliest reset.

Its three callers are `chooseNext` (with `failedOn`), `roomFor` (`failedOn` less what a newer
reading cleared) and `chooseAccount` at spawn. "Near" (≥ 60 %) is display only; "exhausted" (≥ 100 %
or a rejection) takes an account out; the threshold (95 for the owner) only ranks.

| Path | Who decides at the limit | What holds the waiting run | What wakes it | Survives a restart |
|---|---|---|---|---|
| (a) A person's chat | `ProviderRotation.onLimitHit`: move if `rotateOnLimit`, else banner | `provider_moves` row (`chat`) | Sweeper (30 s, `next_look_at`), any account change, probes, the reset + 5 s | Yes: `recover()` takes rows over; **now also** opens the wait of a chat left at its limit with no decision |
| (b) Background work after the answer | Credits stop only; no move, no wait | — | The next message chooses again | Nothing to resume |
| (c) Orchestration tasks, graph steps | `onLimitHit` (automated: always) | Row (`task`); steps via `awaitReviewRun` | As (a) | Tasks yes; a step that only waited is started again at start-up and waits there (O2) |
| (d) Flow runs | `onLimitHit` | Row (`flow_run`); the run stays `running` | As (a) | Yes (`flow.recover` skips held runs) |
| (e) Workflows | `onLimitHit`; resumes from the run's cache | Row (`task` `<orch>:lead`) | As (a) | Yes; a journal refusal after a restart is a limit too (O3) |
| (f) Schedules | Before start: skip if no allowed account has room; after: as (a) | As (a) | As (a) | As (a) |
| (g) Assistant runs | `onLimitHit` | Row (`assistant_run`) | As (a) | Yes |
| (h) Housekeeping (`internal`) | Nobody: it ends, its owner reruns | — | Owner's own schedule | n/a |
| (i) `/v1` API | Nobody: 429 with `Retry-After` | — | The client | n/a |
| (j) A restart mid-wait | — | The row | First sweeper pass | Yes |
| (j) A restart between the limit and its wait | Was nobody; **now** `recover()` | Row opened at start-up | As (a) | Yes |
| (k) Instruction evals | The runner; a sample is rerun from scratch | The run's row (`waiting`, `resets_at`) | Re-armed from the readings: reset + 5 s, else 5 min | Yes: the next start takes the row over (O4) |

**Where a wait ends for good:**

- the chat is gone;
- `limit-wait-expired`, which happens only with no reset known, after `maxWaitHours` and a probe past
  it;
- a resume refused by a **non-transient** error;
- transient refusals that last `maxWaitHours`;
- a person's Stop, or the person writing to the chat;
- each owner's `waitEnded` (flow, orchestrator, assistant).

## 3. The end state

There is one authority: `ProviderRotation`, with `choose` beneath it. Every path that has a session
to resume hands its limit to `onLimitHit`; its owner only follows the wait row. That structure
already exists. The defects sat in what the authority *trusted*. The end state is therefore a set of
invariants the authority keeps for every path, each guarded by a test.

- **I1. A process has ended only when its CLI has.**
  - `close`, `alive` and the chat's status mean the CLI process, on pipes or parked. A parked process
    learns its CLI from the first line the CLI writes. It also accepts the CLI the wrapper's `pid`
    file names when that CLI started after the wrapper, which covers a CLI orphaned by its wrapper.
- **I2. A refusal that passes by itself never ends a wait.**
  - The transient class is now: a full run slot, short memory, a place kept for a person, and a
    session another process is still letting go of (`SessionHeldRefusal`).
  - A wait that meets one keeps its claim as back-off, says why once, and looks again. Only
    `maxWaitHours` of continuous refusals ends it.
  - The move at the limit, when refused this way, opens a wait with a short first look, worded as
    "another account has room, but the turn cannot start yet". It never says "handling failed".
- **I3. Every limit gets one decision, and a restart cannot lose it.**
  - At start-up, a chat restored at its limit gets a decision if nothing (no wait, no move) was
    decided since its last execution began. The decision runs `onLimitHit`, without announcing the
    limit again.
  - A chat whose wait ended, for any reason, keeps that end: a person's Stop is never overridden.
- **I4. A wait is visible and says why.**
  - The row carries the reason, the reset and the next look, and the wait line draws them.
  - These states have their own words: waiting for a reset, waiting for a sign-in, blocked from
    starting, the rule that left no room.
- **I5. The decision reads the accounts, never the account the chat ran on last.**
  - This was already kept by `roomFor` and `chooseNext`.
  - Twins count as one (#254).
  - A directory with no entry is no account.

### What others do, and the pitfalls kept out

- **Retry classifiers.** The AWS SDKs and Google's API clients split retryable errors (throttling,
  transient, timeouts) from final ones, and retry the first class with capped back-off. Their known
  pitfall is the one this incident hit: an error that the classifier treats as final although it
  passes by itself. They also guard against the reverse, retrying a final error forever. Claudio's
  class stays an allow-list, and each new member needs a reason it passes (the process ends within
  seconds; SIGKILL follows SIGTERM after 5 s).
- **Router fallbacks with cooldowns.** LiteLLM's router, OpenRouter's fallbacks, and the
  multi-account switchers for Claude Code (`claude-swap`, which Claudio retired, and ccflare-style
  proxies) put a deployment or key in cooldown on 429 and try the next. Their pitfalls:
  - Treating two keys of one subscription as two quotas. That is Claudio's twins.
  - Cooling down on a stale reading.
  - Retrying a request that is not idempotent on another key, so it runs twice.

  Claudio's version of the last one is the session guard: the replay must never run beside the old
  process. The guard is right; only its classification was wrong.
- **Thundering herd at the reset.** Every waiter going at the same second. The sweeper resumes one
  wait per pass under its claim, and the admission queue spaces starts, so a reset does not start
  everything at once.
- **Timers that die with the process.** A `setTimeout` as the only record of a wait. Claudio's waits
  are rows; an eval run waits in its own row since O4, and its timer is re-armed from the row at start-up.

## 4. Test matrix

| # | Case | Test | Before this change |
|---|---|---|---|
| M1 | A parked CLI outlives its killed wrapper; `close` waits for it although nobody asked its pid | `parked.test.ts` "a parked process closes only once its CLI is gone…" | Fails: `close` came while the CLI ran |
| M1b | A parked chat stopped while its CLI winds down is written to again at once | `parked.test.ts` "a parked chat stopped while its CLI winds down…" | Fails: `session … is still running in process …` |
| M2 | The owner's case: the move at the limit and the wait's resume are refused while the session is held; the chat waits, says why, and goes on with the account that has room | `accounts-rotation.test.ts` "a person's chat whose move is refused while its last process still holds the session…" | Fails: the wait ends `failed`, "send it again" |
| M3 | A restart between the limit and its decision: the wait opens at start-up and goes on | `limit-restart.test.ts` "a chat a restart left at its limit before anything decided…" | Fails: no row, the chat sits at its limit |
| M4 | A restart after a person stopped the wait: nothing reopens it | `limit-restart.test.ts` "…after its wait ended is left as that wait decided" | Passes (guards I3's limit) |
| G1 | A full runtime refusal keeps the wait and goes on | `rotation.test.ts` (existing, unchanged) | Passes |
| G2 | Transient refusals for longer than `maxWaitHours` end the wait `failed` | `rotation.test.ts` (existing, unchanged) | Passes |
| G3 | A limit with a second account moves at once; with none, automated work waits | `accounts-rotation.test.ts` (existing, unchanged) | Passes |
| G4 | `rotateOnLimit` off leaves a person's chat with its banner, also after a restart | `accounts-rotation.test.ts`, `rotation-person-wait.test.ts` (existing); M3 opens no wait when the setting is off (`announce=false` returns before the notice) | Passes |
| G5 | A chat at its limit survives a restart and Wait resumes it | `limit-restart.test.ts` (existing, unchanged) | Passes |
| O1 | A turn continued after a restart dies at its limit: it is announced, and goes on with the nudge, never with the first prompt | `restart-resume.test.ts` "a turn continued after a restart that dies at its limit is announced…" | Fails: no `limit-hit` |
| O3 | A workflow's journal refusal for a turn none of our messages opened is a limit | `restart-resume.test.ts` "a refusal a workflow's journal reports for a turn that continues after a restart…" | Fails: `limitReached` answers false |
| O4 | An eval run waiting for a reset outlives a graceful restart and completes after the reset | `instruction-runner.test.ts` "a run waiting for a reset outlives a restart…" | Fails: the run ends `interrupted` at the stop |
| O2 | An integrator waiting at a limit when the server stops is started again by the next start, and goes on (waiting again while the account is still out) | `orchestration-limit-steps.test.ts` "a step waiting at a limit when the server stops is started again…" | Fails: the integration stays `failed`, "interrupted by a restart" |

No existing test changed. The "before" column was checked, not inferred: with the new tests run
against `origin/main`'s source, M1, M1b, M2 and M3 fail. M2 fails with the owner's reason word for
word: the wait ends `failed`, "its turn could not be resumed: session … is still running in process
…, which this chat does not track". The same check was made for the second round: run against the
source of the first round, O1, O3 and O4 fail (no `limit-hit`; `limitReached` false; the eval run
`ended` at the stop). O2's test, run against `origin/main`'s orchestrator, fails with the
integration left `failed` after the restart.

## 5. What this change builds

- `ParkedProcess.cli()` learns the CLI on each stdout line until known. When the wrapper is gone, it
  accepts the CLI named by the `pid` file that started after the wrapper (`packages/core/src/parked/process.ts`).
- `SessionHeldRefusal` (409, `session-held`) is thrown by `spawnProcess`, and `isTransientRefusal`
  includes it (`chat-errors.ts`, `chats.ts`). Every caller that already waits on a transient refusal
  now waits on this one too: the rotation, the admission queue, flows, orchestrator starts,
  schedules.
- `ProviderRotation`:
  - a transient refusal of the move at the limit opens a wait with a reason and a first look a claim
    away;
  - the hold-off notice names the account that has room;
  - `recover()` decides the limits a restart left undecided (`missedLimits`).
- The fake CLI's `FAKE_CLAUDE_TERM_LINGER_MS` makes SIGTERM take time, as the real CLI's shutdown
  does.

## 6. The second round: O1 to O5

The first round of this change left five items open. All five are closed in the same pull request;
O2 after the owner's decision of 2026-12-19.

- **O1. A limit in an adopted parked process, or in a turn continued after a restart, is announced.**
  - Cause: `maybeLimit` needed `lastUserTurn`, which only a message this server wrote sets.
  - Fix: `LiveChat.unwrittenTurn` marks a turn none of our messages opened. That covers:
    - the agent opening a turn by itself;
    - an adopted process on an open turn;
    - a continued cut turn.

    `maybeLimit`, `limitComing` and `limitReached` take such a turn as a turn (`hasTurn`).
  - Replay: `replayLastTurn` sends it on with the nudge (`LIMIT_CONTINUE_TEXT`, since 2026-12-19 `LIMIT_MOVED_TEXT` or `LIMIT_RESET_TEXT`), on the account the
    move chose. It never re-sends our last message, which an earlier turn already answered. Since decision 8 of
    [the decision](../decisions/limit-refusals-that-pass.md) no turn's message is sent again when the
    session holds it. That also
    closes the background-rejection hazard the map found.
  - `limitTurnOf` keeps no turn for such a wait. A chat restored at its limit with no turn kept at all
    goes on with the nudge on the chosen account too. Before, a move had nothing to send and fell back
    to a wait.
- **O2. A graph step that was only waiting at a limit starts again after a restart.** Decided by
  the owner on 2026-12-19: option (a).
  - A step does not survive a restart by design. `load` ends a running integration, verification,
    review gate or synthesis, and the person starts it again. Its old wait cannot be re-armed: it
    would replay a turn nobody awaits.
  - The options were:
    - **(a)** a step held at a limit when the server stopped is started again at start-up, and waits
      or moves like a task;
    - **(b)** today's behaviour.

    The owner chose (a).
  - Built:
    - `closeStepWaits` still closes the old wait, now answering which step each wait was.
    - `recover` starts that step again through the person's own entry, `relaunchWaitingStep`:
      `retryIntegration`, `verify` for the verification and its fixer, `retryReview` for the review
      gate, and the synthesis again.
    - The new step chat meets the limit like any step: it moves to an account with room, or waits
      until one has room.
    - A step that was working, or that a person stopped, keeps today's end and its button. So does a
      relaunch that the graph's state refuses; the log says why.
- **O3. A workflow's journal refusal after a restart is a limit.** Same cause and fix as O1. The
  orchestrator's call to `limitReached` for a lead on a turn none of our messages opened (an adopted
  lead) used to return false. It now marks the chat at its limit, and the rotation decides as for any
  turn.
- **O4. An eval run waiting for a reset outlives a restart.**
  - The run's own row is the wait: `eval_runs.state = 'waiting'`, with `resets_at`.
  - A graceful stop no longer ends such a run `interrupted` when nothing of it is in flight.
  - At start-up, `load` takes the row over (`takeOverWait`). It runs the same checks as a resume
    (repo, consent, stored variants) and keeps the ceiling the person confirmed. The pump then
    re-arms the wait from the accounts' readings.
  - A run that cannot be taken over ends `interrupted`, as before.
  - Evals keep their own row rather than a `provider_moves` row on purpose: a sample is never
    replayed, only run again from scratch, so the rotation leaves it to its runner.
- **O5.** The header comment of `rotation.ts` said a `/v1` chat "is moved, never held"; the code does
  neither, which is the intended behaviour (#133). The comment is corrected.

## Related

[[reports/limit-no-rotation-2026-12-17.md]] · [[decisions/limit-refusals-that-pass.md]] · [[plans/limit-resume-and-credits.md]] · [[plans/survive-restarts.md]] · [[decisions/parked-cli-processes.md]] · [[accounts.md]] · [[plans/limit-resume.md]] · [[plans/rotation-auth-fixes.md]] · [[plans/workflow-engine-limits.md]]
