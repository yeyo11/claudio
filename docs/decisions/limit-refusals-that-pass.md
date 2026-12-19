---
created_at: 2026-12-18T09:00:00Z
updated_at: 2026-12-19T19:00:00Z
tags:
    - decision
    - accounts
    - rotation
    - rate-limit
    - restart
---
# Decision: a refusal that passes by itself never ends a wait, and a process ends with its CLI

Taken on 2026-12-18, with decisions 7 and 8 by the owner on 2026-12-19, after [the incident of 2026-12-17](../reports/limit-no-rotation-2026-12-17.md),
as part of [the limit authority plan](../plans/limit-authority.md). Decisions 1 to 6 are engineering
decisions that change no product behaviour the owner chose. Decision 7 changes what a person sees
after a restart, and decision 8 what a chat is sent when it goes on: both are the owner's.

## Context

A person's chat reached its weekly limit with rotation on and three accounts free. It did not move,
and it did not go on later. The cause was a chain:

1. The parked process said it had closed while its CLI was still shutting down.
2. The replay on another account was refused as a second process on the session.
3. That refusal was not in the transient class, so the wait ended `failed` 38 ms after it opened.
   Nothing looks at a failed wait again.

## Decisions

1. **A chat's process has ended only when its CLI has.**
   - `ParkedProcess` learns the CLI's pid from the first line the CLI writes, not only once at spawn.
   - When the wrapper is already gone, it accepts the CLI that the wrapper's `pid` file names, if that
     CLI started after the wrapper.
   - Its `close` waits for that CLI as it already did for a known one (up to 30 s; the chat's stop
     sends SIGKILL after 5 s).
2. **`SessionHeldRefusal` is transient.**
   - What it is: the guard against two processes on one session now throws a typed refusal (409,
     code `session-held`), which `isTransientRefusal` includes.
   - Who now waits on it: every caller that already waits on a full slot or short memory. That is the
     rotation's hold-off (claim as back-off, `maxWaitHours` as the bound), the admission queue,
     flows, orchestrator starts and schedules.
   - Why: a person's own message refused by it still gets the 409 it got before.
3. **The move at the limit, refused this way, waits with its reason.**
   - It opens a wait that says another account has room but the turn cannot start yet, and looks
     again a claim (2 min) later at the latest.
   - It is never "handling the limit failed".
4. **A restart cannot lose a limit's decision.**
   - At start-up, the rotation runs the limit path for each chat restored at its limit that has no
     wait or move recorded since its last execution began. It does not announce the limit again.
   - A wait that ended, for any reason (a person's Stop included), is that limit's decision and is
     left alone.

5. **A turn none of our messages opened is a turn at a limit.**
   - Which turns: the agent's own turn, an adopted process's open turn, or a continued cut turn
     (`unwrittenTurn`).
   - What happens at a limit: it is announced and decided like any other.
   - What goes on: the session, with the nudge, never our last message, which an earlier turn
     answered.
6. **An eval run's wait is its row.**
   - A run `waiting` with nothing in flight is not ended by a graceful stop.
   - The next start takes it over, with the checks a resume makes and the ceiling the person
     confirmed.

7. **A graph step that was only waiting at a limit starts again after a restart.** Decided by the
   owner on 2026-12-19.
   - Which steps: an integration, a verification or its fixer, a review gate, or a synthesis whose
     chat had an open wait when the server stopped.
   - What happens at start-up: the step is started again through the person's own entry, and it
     waits or moves at the limit like any step.
   - Every other step a restart cut keeps today's end and its button.

8. **A message the session holds is never sent again after a limit.** Decided by the owner on
   2026-12-19.
   - The report: each time a chat out of quota went on, its last message was sent again. The chat
     showed it twice, and the agent read it as a new request and answered it twice, about ten times
     in one long chat.
   - What goes instead: one short message of Claudio's, in English, that says what happened and what
     to do. `LIMIT_MOVED_TEXT` is for another account, `LIMIT_RESET_TEXT` for a limit that has reset
     and `SIGN_IN_CONTINUE_TEXT` for an expired sign-in, which the rotation handles as a limit. The
     page draws it as Claudio's notice.
   - Where: "Run now", the automatic resume, and the move at a limit, before and after a restart.
   - The evidence that the session holds a message, either one:
     - the CLI read it back (`isReplay`, under the id it was sent with);
     - the session's transcript has it: a `user` line with that `uuid`, or a message read mid-turn
       with that `source_uuid`. The transcript is looked at once the old process has closed.
   - What the CLI records: with CLI 2.1.353 against a local server that answers only 429, a turn
     refused at its first request has its `user` line written and is read back before the refusal. A
     message queued behind it is then taken as the next turn, refused and recorded the same way. So
     the text also asks for any message not answered yet.
   - A message with no such evidence never reached the agent. It is sent as it was, once, under its
     own id.
   - What waited behind the cut turn goes after Claudio's message, once each and in order.
   - What keeps its exact prompt: a turn held to a JSON schema, a workflow's lead (`replay`) and an
     eval sample, which is run again from scratch.

## Alternatives rejected

- **Make every unknown error transient.** A missing working directory or a model the CLI refuses
  would be retried for `maxWaitHours` with nothing to fix it. The class stays an allow-list, each
  member with the reason it passes.
- **Kill whatever holds the session before a replay.** The holder may be a person's terminal or
  another Claudio on the same data directory. Waiting for it is safe; killing it is not.
- **Put eval waits in `provider_moves`.** The rotation never replays a sample (it is run again from
  scratch), so a move row would carry nothing the runner needs; the run's own row already holds the
  state and the reset.
- **Reopen failed waits at start-up.** A failed wait may be the right end (the chat's folder is
  gone). Restarting is no reason to retry it. Decision 4 covers only limits that never had a
  decision.

- **Send the message again with a note that it is a repeat.** The chat still shows it twice, and the
  agent still has two copies of one request in its context.
- **Decide by time whether the CLI took the message.** A slow start and a lost message look the same
  to a clock.

## Consequences

- With parking on (every desktop install), a chat's status reads stopped a little later after a
  stop: when its CLI has really exited, at most 5 s on a CLI that ignores SIGTERM.
- Orchestration and flow starts that met a session held by a stray process used to fail at once.
  They now retry until their own deadlines.
- Tests: the matrix in [the plan](../plans/limit-authority.md#4-test-matrix).

## Related

[[reports/limit-no-rotation-2026-12-17.md]] · [[plans/limit-authority.md]] · [[decisions/parked-cli-processes.md]] · [[plans/limit-resume-and-credits.md]] · [[accounts.md]]
