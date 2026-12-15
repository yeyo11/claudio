---
created_at: 2026-12-15T06:21:08.404064625Z
updated_at: 2026-12-15T06:21:08.404064625Z
tags:
    - chats
    - cli
    - scheduling
    - transcript
    - one-rule
---
# Scheduled turns: what a chat's agent scheduled, and why a turn started

A chat's agent can schedule work for later in its own CLI process: `CronCreate` (a cron job,
one-shot or recurring), `ScheduleWakeup` (the next turn of a self-paced `/loop`). Claude Code keeps
those jobs in the process alone, and "tasks only fire while Claude Code is running and idle"
([scheduled tasks, limitations](https://code.claude.com/docs/en/scheduled-tasks#limitations)). Until
this change Claudio ended an idle chat's process on its timeout and the job died without a word; when
one did fire, the transcript showed an answer nobody asked for. Built on 2026-12-15 from items 1 and 2
of [plans/cli-tools-audit.md](plans/cli-tools-audit.md).

## What Claudio reads

Only what the CLI documents, per the one rule:

- The tools' inputs and their structured outputs, which reach Claudio as `tool_use_result` on the
  stream (agent-sdk TypeScript reference, "Tool Output Types"): `CronCreateOutput { id, recurring,
  nextFireAt?, maxAgeMs? }`, `CronDeleteOutput { id }`, `CronListOutput { jobs }`,
  `ScheduleWakeupOutput { scheduledFor, stopped? }`. A CLI that answers `CronCreate` without the
  structured output still names the id in its text ("Scheduled one-shot task baea83e3"), which is read
  as a fallback.
- A result's `origin` (`SDKMessageOrigin`): `task-notification` for a Monitor or background event,
  absent for a cron fire.
- Two environment variables: `CLAUDE_CODE_DISABLE_CRON` and `CLAUDE_CODE_HOST_SCHEDULED_RUN`.

Recorded with CLI 2.1.334 in `packages/core/test/fixtures/replay/scheduled-turns-stream.jsonl` and
`scheduled-turns-session.jsonl`. A fire writes no `user` line on the stream: a new `init`, the
reply and a result. Its prompt is an `isMeta` line of the session file, which Claudio does not show.
The undocumented `command_lifecycle` line and the session file's `promptSource`, `wakeupSource` and
`turnOrigin` fields are not read.

## The pending list (`packages/core/src/scheduled-fires.ts`)

`ScheduledFires` is per process: `wire()` starts a new one with each process, because a new process
starts with no jobs of its own. It folds every main-agent entry. A scheduling call is remembered until
its result says what the CLI did:

- `CronCreate` adds a job (recurring unless the call said `recurring: false`). A recurring job ends
  after `maxAgeMs`, 30 days when the output does not say.
- `CronDelete` removes one. `CronList` replaces the cron jobs with the CLI's list; the loop's pending
  wakeup appears there as a one-shot task with the same prompt, so it is skipped.
- `ScheduleWakeup` sets the one pending wakeup, and `stop: true` (or `stopped`) removes it.
- A failed call changes nothing. A subagent's calls are its own session's business and are left out.

**Matching a fire.** When the lead opens a turn with no message of anyone's (`turnOpenedByAgent`),
the soonest job due by now plus two minutes is taken as the cause. The CLI may run a one-shot task
on :00 or :30 up to 90 s early. A recurring job moves to its next cron match; a one-shot is
removed. A one-shot more than 35 minutes past its time is forgotten. A recurring job may run up to
30 minutes late, which those 35 minutes also cover. The stream does not say which job fired, so a
cron and a wakeup due at the same moment are told apart by order only.

## Keeping the process alive

A chat's process is kept up for what is pending, **up to `CLAUDIO_SCHEDULED_KEEP_MS` (24 hours by
default) after the person last wrote to the chat**, or after the process started.

- It holds while any pending job recurs, has no known time, or is due before that limit. A one-shot
  set after the limit does not hold the process: a reminder a week out never keeps a CLI up for a week.
- Holding blocks both the idle end (`goIdle`) and the eviction of the slot (`evictable`), as work in
  the background does.
- Past the limit the process ends on its idle timeout as before. Every job still pending is written
  down as `dropped`, and its row says so where it would have fired.
- The page shows the limit: the list ends with "Claudio keeps this chat running for these turns until
  <time>. Writing to the chat extends it", and a one-shot set after the limit is marked warn, "After
  the keep-alive limit: may not run".

Longer schedules belong to Claudio's own Schedules, which start a chat on a cron with no process left
waiting.

## A restart of Claudio

- **With pipes** (the default), the server's processes stop with it. Their jobs die, and each one is
  recorded as `dropped` when the process closes. A `--resume` restores `CronCreate` jobs
  ([scheduled-tasks](https://code.claude.com/docs/en/scheduled-tasks)), not loops or wakeups. Claudio
  does not see restored jobs until the agent lists them (`CronList`) or schedules again.
- **With parked processes** ([plans/survive-restarts.md](plans/survive-restarts.md)), the CLI outlives
  the server and keeps its jobs. The new server adopts the process with an empty list, so the strip is
  empty and nothing holds the process for them until the agent's next `CronList`. A fire still opens
  a turn, which reads as any turn the agent opened.

## The page

- **The strip over the composer** (`apps/web/src/pages/chat/ScheduledTurns.tsx`) shows "2 scheduled
  turns · <prompt> · next: 14:05", folded to a line like the running branches above it. On a phone it
  opens as a sheet.
  - Each row has the prompt and how it repeats (Once, Recurring with the cron in words and the cron
    as a literal, or Loop wakeup), the next time, and Cancel.
  - It is not live: no cyan, no spinner, no motion, since nothing runs until a job fires.
- **The list reaches the page** on the chat's own stream: a notice with `data: { reason: 'scheduled',
  fires }` whenever it changes. The chat summary also carries `scheduled` (`ChatScheduledFire[]`)
  while the process lives.
- **Rows in the transcript.** A fire or a drop is a row of `chat_schedule_events` (SQLite), served as
  `ChatDetail.scheduleEvents` and pushed live as a notice `{ reason: 'schedule', event }`. The page
  places each row by its time, like the relays of `toAgents`. A fired row is dated 1 ms before the
  answer it started, so it sits above that answer.
  - "Scheduled task fired · <prompt>" or "Loop wakeup fired · <prompt>", with an alarm clock icon.
  - "Scheduled task dropped · <prompt>" in warn, with an alarm clock icon struck through.
- **A Monitor's event.** Its `<task-notification>` line in the session file carries `<event>`. That
  notice reads "Monitor event · <event text>", with the monitor's description behind the fold. It
  arrives with the transcript read back after the turn.
- **Tool rows.** A `CronCreate` row is named by its prompt, and a `ScheduleWakeup` row by its reason.

## Cancel: asking the agent

`POST /chats/:id/scheduled/:jobId/cancel` (`access: person`) marks the job `cancelling` and writes the
agent a message of Claudio's (`scheduleCancelText`). For a job it says: "A person cancelled the
scheduled task `<id>` in Claudio. Delete it now: call CronDelete with id `<id>`…". For a wakeup it
asks for `ScheduleWakeup` with `stop: true`. The job leaves the list when the tool's result says it
is gone. The transcript shows the request as the person's row, "You cancelled a scheduled task ·
<prompt>".

This is the honest mechanism, and the one the CLI documents: "ask Claude to cancel it"
([manage scheduled tasks](https://code.claude.com/docs/en/scheduled-tasks#manage-session-scoped-scheduled-tasks)).
Claude Code has no control request that deletes a job. Ending the process would not cancel it either,
since a resume restores the job. The cost is a short turn; if the chat is busy, the request waits in
its queue like any message.

## The environment

- **One-turn chats** (`keepAlive: false`: orchestration workers, flow runs) start with
  `CLAUDE_CODE_DISABLE_CRON=1`. Their input closes after one turn, so a worker must not promise a
  later check that cannot come.
- **Claudio's own Schedules** (`purpose: 'schedule'`) start their process with
  `CLAUDE_CODE_HOST_SCHEDULED_RUN=1`. The schedule's prompt, the first message of a new chat, is sent
  with `origin: { kind: 'task-notification', subkind: 'scheduled-trigger', fireReason: 'scheduled' }`.
  That is the documented way to "declare a scheduled run", so the model frames it as a scheduled task
  and not as live input.
  - The CLI ignores it when `CLAUDECODE` or `CLAUDE_CODE_CHILD_SESSION` is set.
  - Every other launch deletes an inherited `CLAUDE_CODE_HOST_SCHEDULED_RUN`.
  - `scheduleEnv` in `packages/core/src/providers/claude-code/args.ts` sets both variables, for a
    fresh start and a resume alike.

## Tests

- `packages/core/test/scheduled-turns.test.ts` covers the tracker, on the recorded stream and on
  synthetic calls. It also covers the keep-alive rule through the queue fake (`CRON <ms>`): kept, then
  fired, then the idle end; dropped past the limit. And the environment and the origin.
- `packages/chat-ui/test/scheduled-turns.test.ts` covers the notices, the rows' placement, the
  Monitor notice, the cancel row and the tool hints.
- `e2e/specs/chat-scheduled.spec.mjs` runs against the fake CLI's `cron:`, `crondelete:` and
  `monitor:` steps (`e2e/fake-cli/README.md`). It covers the strip, the fired row live, cancel, the
  Monitor event live, and a reload.

## Open

- A wakeup's `/loop` line, which the CLI prints as the turn's command, still reads as a command
  notice.
- Jobs restored by `--resume`, or held by an adopted parked process, stay unknown until the agent
  lists them.
- `PushNotification` and the other items of the plan are not built.

## Related

[[plans/cli-tools-audit]] · [[plans/survive-restarts]] · [[cli-surfaces]] · [[chat-delivery]] ·
[[rest-api]] · [[agent-messages]]
