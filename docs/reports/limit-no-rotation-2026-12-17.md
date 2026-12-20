---
created_at: 2026-12-18T09:00:00Z
updated_at: 2026-12-18T09:00:00Z
tags:
    - report
    - incident
    - accounts
    - rotation
    - rate-limit
    - restart
---
# Incident: a chat stayed at its weekly limit for 8 hours with three accounts free (2026-12-17)

The owner's desktop app (Claudio **0.21.2** from apt, restarted for that update at 20:44Z) had a
long-running person's chat, `77b79939-4de7-4265-ae31-f2f396fd1df9`, with background subagents. At
21:40Z the account it ran on, `default`, reached its seven-day limit. Rotation was on, and other
accounts had room. The chat did not move to another account. It also did not go on when an account
had room later. At 05:39Z the owner pressed Wait, and the chat went on within two seconds on
`acc-c9283279`. Owner's words: "the quota ran out, there were other free accounts and it did not
rotate; when the quota of one came back it did not start again automatically".

Both failures have **one root cause**, plus a second defect that made the first one final:

1. **The parked process reported its end before its CLI had ended.** It never learned the CLI's
   pid, so the chat read "not running" while its own CLI was still shutting down.
2. **The rotation took the resulting refusal as final.** It ended the wait `failed` 38 ms after
   opening it. Nothing ever looks at a failed wait again.

A setting the owner had off is **not** the cause: `rotateOnLimit` was on.

## The settings in effect

Taken from `accounts.json`, read only.

- `rotateOnLimit: true`, `strategy: order`, `preferred: acc-c9283279`,
  `order: [acc-0d90ca6f, acc-a6b913cd, acc-c9283279, default]`.
- Threshold 95 and hysteresis 5. No project rules (`policies: []`).
- The chat had no pin. It was on `default` because the owner moved it there at 08:14Z
  (`rotation_events` seq 353, reason `person`).

## Timeline

Every line below comes from the owner's store (`wrapper.db`) or logs. Times are UTC.

| Time | What happened | Evidence |
|---|---|---|
| 12-17 20:44:21 | The desktop quits for the 0.21.2 update and stops the server "and all its work". The chat's execution `6f518d23` ends `stopped` | `daemon.log`; `executions` |
| 20:45:20 | 0.21.2 starts, server pid 3468653. Parked processes are on, as in every desktop install (`apps/desktop/src/server-process.ts:96`) | `server.log`; `daemon.log` |
| 20:46:03 | Execution `ac35d566` starts on `default`, under a parked wrapper. Its CLI is pid 3473388 | `executions` |
| 21:40:18.479 | A stream reading of `default`: `seven_day` at 100 %, rejected, resets 2026-12-18T17:00Z | `usage_history`; `limits.json` (`rejected.window: seven_day`) |
| 21:40:18.572 | The execution ends `stopped`, `cause: rate-limit`, "You've hit your weekly limit · resets 6pm" | `executions.ac35d566` |
| 21:40:18.621 | A wait row is opened with `project_id` null. That is the fallback of `onLimitHit`'s `catch`: the move to another account had thrown | `provider_moves` `934a9bb4`, `at` |
| 21:40:18.659 | The same row closes `failed`: "its turn could not be resumed: session 77b79939… is still running in process 3473388, which this chat does not track" | `provider_moves` `934a9bb4`, `updated_at`, `reason` |
| 21:40 → 05:39 | Nothing. No rotation event and no open wait | `rotation_events` jumps from seq 353 (08:14Z) to 354 (05:39Z) |
| 18 05:39:46 | The owner clicks Wait. A wait is opened by `person`. The sweeper finds room on `acc-c9283279` and resumes 2 s later | `provider_moves` `5c7f05f1`; `rotation_events` 354 |

Room that existed at 21:40Z, from the latest readings before it in `usage_history`:

| Account | Five-hour window | Seven-day window | Reading taken |
|---|---|---|---|
| `acc-c9283279` | 5 % | 57 % | 20:45Z |
| `acc-a6b913cd` | 100 % on 12-14 (that window reset long before) | 70 % | 14:45Z |
| `acc-0d90ca6f` | 0 % at 08:41Z | 82 % | 14:45Z |

`acc-c9283279` alone could have taken the turn at once.

## Root cause 1: the parked process closed before its CLI

Since 0.19.0 the desktop runs each CLI under a small `sh` wrapper (`parked/wrapper.ts`), so the CLI
can outlive a server restart. The wrapper starts the CLI in the background and writes the CLI's pid
to a `pid` file.

`ParkedProcess` reads that file **once**, in `listen()`, right after spawning the wrapper. That is
almost always before the wrapper has written it. It never reads the file again, because `cli()`
caches only a hit. The row on the owner's machine proves it: the live process of this chat has
`cli_pid = NULL` in `cli_processes`, while its `pid` file holds 2208839.

What happens at a limit:

1. `limitReached` calls `stop()`, which sends SIGTERM to the process tree, descendants first, then
   the wrapper.
2. `sh` dies at once. The CLI takes seconds to wind down: MCP servers, background subagents.
3. `wrapperExited` would wait up to 30 s for the CLI, but only for a CLI it knows. By now
   `cli()` can no longer find it: the CLI has been reparented, and `cli()` required the wrapper as
   its parent.
4. So the process emits `close` at once. The chat finalizes and announces `limit-hit` while pid
   3473388 still runs `--resume 77b79939…`.

The rotation then:

1. chose an account with room;
2. called `replayLastTurn`;
3. was refused by `spawnProcess`'s guard against a second process on one session.

The non-parked path (`ChildProcess`) is not affected. There `close` follows the CLI's own exit.
That is why the tests never saw this: only the desktop turns parking on, and the parked tests read
the pid themselves (`cliOf` polls `parked.cli()`), which hid the race.

## Root cause 2: a refusal that passes by itself ended the wait for good

`isTransientRefusal` covered only a full run slot, short memory and a place kept for a person. The
session guard threw a plain `ChatRefusal`. Two things followed:

- **The move.** `onLimitHit` → `moveToAccount` → `replayLastTurn` threw. The `catch` opened a
  fallback wait, "handling the limit failed".
- **The wait.** The account readings had just changed, so `accountsChanged` swept every wait at once.
  `goOnIfRoom` found `acc-c9283279` with room, and `resume` threw the same refusal. Because it was
  not transient, `replayClaimed` ended the row `failed` and told the chat "send it again".

A failed wait is final by design: no sweeper pass, reading or reset looks at it again. That is
failure (b): when an account had room again, nothing was left that could notice.

## What the fix does

The details are in [the plan](../plans/limit-authority.md) and
[the decision](../decisions/limit-refusals-that-pass.md).

- `ParkedProcess` learns the CLI's pid from the first line the CLI writes. When the wrapper is gone,
  it also accepts the CLI that the `pid` file names if that CLI started after the wrapper. So `close`
  waits for the CLI.
- The session guard throws `SessionHeldRefusal` (409, code `session-held`), and `isTransientRefusal`
  includes it. A wait whose resume meets it keeps its claim and tries again a claim later (2 min).
  The move at the limit opens a wait that says why it waits ("another account has room, but the turn
  cannot start yet").
- At start-up, the rotation also opens the wait of a chat the restart left at its limit before
  anything decided about it.

The tests that reproduce both failures:

- `parked.test.ts`: "a parked process closes only once its CLI is gone…" and "a parked chat stopped
  while its CLI winds down…".
- `accounts-rotation.test.ts`: "a person's chat whose move is refused while its last process still
  holds the session waits…".

## The duplicate-account question

The question was whether `default` and `acc-a6b913cd` are one Claude account, which would make them
one quota counted twice. **They are not.** The CLI's login for `default` is `~/.claude.json` and
`~/.claude/.credentials.json`: `me@josegarrido.dev`, accountUuid `437c87a1…`, Max. `acc-a6b913cd` is
`yeyo@inmoseo.net`, accountUuid `f69846e1…`, Team. Their readings differ because their quotas
differ.

- **The mix-up came from a leftover file.** `~/.claude/.claude.json`, last written 2026-10-16, still
  names `yeyo@inmoseo.net`. The CLI reads it only when `CLAUDE_CONFIG_DIR` is set to `~/.claude`.
  `envFor` never sets it so, and Claudio reads `~/.claude.json` for the stock dir
  (`usage.ts:cliConfigPath`). The file is stale, and nothing uses it.
- **Duplicate detection.** It shipped in #254 (merged 2026-12-17, in 0.21.x, `twins.ts`). It keys on
  `claudeAiOauth.accountUuid` and the organisation, read first from `.credentials.json`. All four
  accounts have distinct keys, so no twins were found.
- **`acc-79ffec12`.** It is a directory with no `accounts.json` entry. The server logs it at boot as
  "belongs to no account; left in place". It is no account, so `choose` never sees it.

Nothing about accounts contributed to this incident.

## Related

[[plans/limit-authority.md]] · [[decisions/limit-refusals-that-pass.md]] · [[decisions/parked-cli-processes.md]] · [[plans/limit-resume-and-credits.md]] · [[plans/survive-restarts.md]] · [[accounts.md]] · [[reports/credits-never-leak-2026-11-16.md]]
