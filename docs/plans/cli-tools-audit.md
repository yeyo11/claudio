---
created_at: 2026-12-14T22:47:27.786312213Z
updated_at: 2026-12-15T05:00:00Z
tags:
    - plan
    - cli
    - tools
    - one-rule
    - mcp
    - benchmark
    - proposed
---
# Plan: the CLI tools and capabilities Claudio's chats get but do not handle

An audit, from evidence, of what Claude Code 2.1.334 gives a chat Claudio starts (its built-in tools
and the `capabilities` of `system/init`) that Claudio does not handle, what each one does to a chat
today, and what Claudio should support, in which order. A second part measures whether a read-only
"code mode" tool in Claudio's own MCP server, `run_query`, would cut what the assistant spends.

Status: **proposed** (2026-12-14). Nothing in the product changes with this document; it adds unit
tests that pin the CLI facts below on captured fixtures, and a benchmark folder with the `run_query`
prototype. Branch: `docs/cli-tools-audit`.

## How this was measured

- **The real CLI, with Claudio's flags.** Each probe ran `claude -p --input-format stream-json
  --output-format stream-json --verbose --include-partial-messages --replay-user-messages
  --permission-mode default --allow-dangerously-skip-permissions --permission-prompts host
  --permission-prompt-tool stdio` (the flags of `packages/core/src/providers/claude-code/args.ts`),
  on Claude Code 2.1.334 (the newest published is 2.1.347; the machine's CLI was not upgraded),
  `--model haiku`, a scratch directory under `/tmp`, user settings left out
  (`--setting-sources=project,local`) and a small `--max-budget-usd`. A small driver answered every
  `can_use_tool` with allow and refused every other control request, as Claudio does
  (`ClaudeStream.controlRequest`), and logged every stdout line. Prompts were short and asked for the
  one tool. The probes cost **0.11 USD** in all.
- **The vendor's documentation**: the tools reference
  (https://code.claude.com/docs/en/tools-reference), the TypeScript Agent SDK reference
  (https://code.claude.com/docs/en/agent-sdk/typescript: tool input and output types, the
  `SDKMessageOrigin` of a turn, the documented `capabilities`), scheduled tasks
  (https://code.claude.com/docs/en/scheduled-tasks), artifacts and Code Mode.
- **Claudio's code** at `c32f9e061`: how a stream line is read (`providers/claude-code/stream.ts`),
  folded (`chat-fold.ts`, `live-chat.ts`), read back from the session file
  (`packages/shared/src/normalize.ts`) and drawn (`packages/chat-ui`: `tool-lens.ts`, `ToolBody.tsx`,
  `chat-notice.ts`).
- **Tests on captured fixtures**, where a claim could be pinned cheaply:
  `packages/core/test/cli-scheduled-turns.test.ts`, over `test/fixtures/replay/cron-fire.jsonl`,
  `monitor-event.jsonl` and `scheduled-turns-session.jsonl` (recorded by the probes, trimmed of
  deltas, thinking-token counts and the user's connector tools).

## What the CLI offers today

With those flags and no MCP server, `system/init` lists **29 built-in tools**: `Task AskUserQuestion
Bash CronCreate CronDelete CronList DesignSync Edit EnterPlanMode EnterWorktree ExitPlanMode
ExitWorktree ListAgents McpTaskCheck Monitor NotebookEdit PushNotification Read RemoteTrigger
ReportFindings ScheduleWakeup SendMessage SendToProject SendToProjectContext Skill TaskStop ToolSearch
WebSearch Write`. With any MCP server connected, four more appear: `ListMcpResourcesTool LSP
ReadMcpResourceDirTool ReadMcpResourceTool` (33, the list the brief started from).

Two facts change how every row below reads:

- **Built-in tools are deferred.** In every probe the model first called `ToolSearch`
  (`select:CronCreate,CronList`, `select:Monitor`, `select:TaskStop`…) and only then the tool. A
  `ToolSearch` result is a list of `tool_reference` blocks, which `normalizeMessage` turns into the
  text `[tool_reference]` once per tool (pinned in the test). The row says nothing useful.
- **Some turns start without a person's message.** A session cron, a `/loop` wakeup and a `Monitor`
  event each make the CLI open a turn on its own: `system/init`, the reply and a `result`, with no
  `user` line on the stream before them (pinned for a cron and a Monitor event). Claudio already
  copes with the turn itself: `chat-fold.ts` flips an idle chat to busy on an assistant message and
  counts the turn as opened by the agent (`turnOpenedByAgent`).

`init.capabilities` on 2.1.334 lists 24 values. Seven are documented, five in the SDK reference's
capability table and two in its notes: `interrupt_receipt_v1`, `interrupt_cancel_queued_v1`,
`ask_user_question_unanswered_v1`, `sdk_mcp_manifests`, `sdk_mcp_tools_list_changed`, then
`mcp_read_resource_v1` and `mcp_tool_ui_meta_v1` in the notes on `readMcpResource()` and
`McpServerStatus._meta`. Claudio acts on `interrupt_receipt_v1` only (`control.ts`).

## The tools, one by one

Verdicts: **works** (Claudio handles it, or nothing is needed), **generic, fine** (the generic tool
row reads well enough), **poor** (it works, but the row or the transcript misleads or says little),
**broken or lost** (work, a turn or an event is lost, or a request goes unanswered).

| Tool | What it does (documented) | Seen on the stream (probe) | In Claudio | Verdict |
|---|---|---|---|---|
| `CronCreate` / `CronList` / `CronDelete` | Schedules a prompt in the session on a 5-field cron, local time; one-shot or recurring (30-day expiry), up to 50; fires "between your turns", only while the CLI runs and is idle. `durable: true` asks for `.claude/scheduled_tasks.json` and may be refused. | Input `{cron, prompt, recurring}`; result text "Scheduled one-shot task 6509253c … Session-only (not written to disk, dies when Claude exits)"; structured output `{id, humanSchedule, recurring, durable, nextFireAt}` on the user line's `tool_use_result`. When it fired: a `command_lifecycle` line (`wakeup_source: "schedule_wakeup"`), then `init`, the reply, `result` with **no** `origin` and no `user_message_uuid`. In the session file the prompt is a `user` line with `isMeta: true`. | Rows render generically (the hint is the cron). Claudio ends an idle chat's process after `CLAUDIO_IDLE_TIMEOUT_MS` (10 min; up to 60 while viewed) and a one-turn chat (`keepAlive: false`) right after its result: a cron due later never fires, and nothing says so. When one fires, the reply appears with no visible cause, live or reloaded (`normalizeMessage` drops meta lines). | **broken or lost** (fires only inside the idle window); **poor** when it fires |
| `ScheduleWakeup` | Backs the self-paced `/loop`: one wakeup 60–3600 s out, `stop: true` ends the loop. Output `{scheduledFor, clampedDelaySeconds, wasClamped, stopped?, cancelledWakeups?}`. | The wakeup fired: `command_lifecycle` with `wakeup_source: "loop_wakeup"` and `scheduled_for`, then the `/loop` command line as a `user` line on the stream, then the turn. | Same process lifetime as crons: a wakeup more than 10 minutes out is lost with the process. When it fires, the `/loop` line renders as a command notice, as if the person had typed it again. | **broken or lost** past the idle window; **poor** |
| `Monitor` | Runs a command in the background and feeds each output line back as an event; 5 min default deadline, 30 max (10 in a `-p` run given its prompt as text). Permission rules as Bash. | `can_use_tool` for the command (answered); `task_started` (`task_type: local_bash`); each output line opened a turn of its own with no stream line before it, and its `result` carried `origin: {kind: "task-notification"}`; at the end `task_updated` + `task_notification`. In the session file each event is a `user` line with that origin and `<task-notification>…<event>tick 1</event>…`. | The task is tracked (`runsInBackground` keeps the process up while it runs), the reply renders. Live, the event that caused the reply is not shown; reloaded, `readNotices` turns it into a task notice that shows the summary ("Monitor event: …") but not the `<event>` line itself. No lens: the generic row shows `command`, `description`, `timeout_ms`. | **poor** |
| `TaskStop` | Stops a background task (or a teammate / named background agent) by id. | Input `{task_id}`; `task_updated` with `status: killed`, then `task_notification` `stopped`; result JSON `{message, task_id, task_type, command}`. | The task events fold as for any task; `sessions.ts` already reads a stopped task's TaskStop result. Generic row. | **generic, fine** |
| `EnterWorktree` / `ExitWorktree` | Creates (or enters) a git worktree under `.claude/worktrees/` and moves the session into it; exit with `keep` or `remove`. | The next turn's `init.cwd` is the worktree (`…/.claude/worktrees/probe`), and the original directory again after `ExitWorktree`; nothing on the stream says so within the turn. | `chat.workingDir` follows `init.cwd`, so from the next turn the activity tracker and project lookups use the worktree. Within the turn that entered it, edits land where Claudio is not looking, and the Worktrees list is refreshed only for chats started with `--worktree` (`worktreesChanged()` in `chat-fold.ts`). | **poor** (a turn late; the Worktrees view is not told) |
| `PushNotification` | Sends a desktop notification, or a phone push with Remote Control. Output `{message, pushSent?, localSent?, disabledReason?}`. | Result: "Mobile push not sent (Remote Control inactive)." | Nothing reaches the person. A Monitor event's own prompt tells the model to "send a PushNotification" when the person should act, so these calls will grow. | **broken or lost** (silent no-op) |
| `ReportFindings` | Reports code-review findings as a structured list (`file`, `line`, `summary`, `failure_scenario`, `category`, `verdict`, `outcome`), at most 32, "so Claude Code can render them". | Input as documented; result text "1 finding reported." | Generic row: the findings are a key tree two levels deep, then JSON. | **poor** |
| `ToolSearch` | Loads deferred tools. | Result is `tool_reference` blocks; `tool_use_result` `{matches, query}`. | The row reads `[tool_reference]` per tool (test). `health.ts` already counts it as bookkeeping. | **poor** |
| `RemoteTrigger` | Manages the account's cloud scheduled tasks (`/schedule`); create, update and run ask permission. | Not called: it reaches the owner's claude.ai account. | A call that needs permission becomes a `can_use_tool` prompt, which Claudio answers like any other; the row is generic. | **generic, fine** (not probed) |
| `McpTaskCheck` | Asks an MCP server once for the status of a background MCP task; results arrive as task notifications. | Description read through `ToolSearch` (no server with tasks was available). | Generic row; the task notification renders as any other. | **generic, fine** (not probed) |
| `ListMcpResourcesTool` / `ReadMcpResourceTool` / `ReadMcpResourceDirTool` | List and read resources of connected MCP servers (MCP Apps `ui://` pages are left out of the list). | Present only with an MCP server; not called. | Generic rows. | **generic, fine** |
| `LSP` | Language-server navigation and diagnostics, inactive until a code-intelligence plugin is installed. | Listed only with plugins loaded; not called. | Generic row. | **generic, fine** |
| `DesignSync` | Reads and writes claude.ai/design design-system projects, only from the `/design-sync` skill the person starts; its description says standalone Claude Design closes on 2026-12-14. | Description read through `ToolSearch`. | Writes go through `can_use_tool`. Bound to a claude.ai product Claudio does not show. | **generic, fine**; nothing to build |
| `SendToProject` / `SendToProjectContext` | Post a message to a claude.ai/code cloud Project; work only in the turn where the person ran `/send-to-project`, and need Remote Control on. | Descriptions read through `ToolSearch`. | Refused by the CLI anywhere else; Claudio never runs that command. | **generic, fine**; nothing to build |
| `AskUserQuestion` (capability `ask_user_question_unanswered_v1`) | The host may mark a skipped question `unanswered`. | Answered by the driver with `answers`. | Claudio's prompt has no "skip": every question must be answered or the whole call declined. | **works**; a skip would be new |

Control requests other than `can_use_tool` (hook callbacks, SDK MCP messages, elicitation) are
refused with an error, so the CLI is never left waiting; none arrived in the probes.

### Names Claudio still uses that the CLI no longer lists

| Name | Why it is absent | Where Claudio names it | What to do |
|---|---|---|---|
| `Grep`, `Glob` | Absent by default on macOS, Linux and WSL; `--tools`/`--allowedTools` naming either brings both back. | `tool-lens.ts` (search lens), `normalize.ts` (Grep/Glob result detail) | Keep: old transcripts and chats that name them. |
| `WebFetch` | Replaced by the `web-fetch` subagent for claude.ai accounts (2.1.287+): `init.agents` lists `web-fetch`, `tools` does not list `WebFetch`. | `tool-lens.ts` (fetch lens) | Keep; a fetch now arrives as an `Agent` call with `subagent_type: "web-fetch"`, which renders as a subagent. A small lens for it would read better. |
| `TodoWrite`, `TaskCreate`/`TaskUpdate`/`TaskList`/`TaskGet` | Provided by default only on Opus 4.7, Sonnet 4.6, Haiku 4.5 and earlier (2.1.268+). | `tool-lens.ts` (todo lens), `health.ts` | Keep for older models and old transcripts. |
| `TaskOutput` | Removed in 2.1.277. | `health.ts`, `openai/client-tools.ts` | Drop from live-only lists when next touched. |
| `KillShell`, `BashOutput` | Gone from the list (`TaskStop` and reading the output file replace them). | `chat-activity.ts`, `openai/client-tools.ts` | Same. |

## The capabilities

| Capability | Documented | What it means | In Claudio |
|---|---|---|---|
| `interrupt_receipt_v1` | yes | `interrupt` answers with the messages still queued | Used (`stillQueuedOf`) |
| `interrupt_cancel_queued_v1` | yes | `cancel_queued: true` on `interrupt` cancels the queued messages | Not used: Claudio cancels queued messages one by one (`cancel_async_message`), which is enough |
| `ask_user_question_unanswered_v1` | yes | A skipped question can be marked `unanswered` | Not used (no skip in the prompt) |
| `sdk_mcp_manifests`, `sdk_mcp_tools_list_changed` | yes | For in-process SDK MCP servers | Not applicable: Claudio's servers are stdio |
| `mcp_read_resource_v1`, `mcp_tool_ui_meta_v1` | yes (notes) | The host may read an MCP server's `ui://` resource, and `mcp_status` carries a tool's `_meta` (MCP Apps) | Not used; would mean drawing a server's HTML in a sandboxed frame |
| `interrupt_send_now_v1`, `interrupt_requeue_taken_v1`, `msg_lifecycle_v1`, `request_marker_lists_v1`, `lifecycle_wakeup_source_v1`, `lifecycle_idle_v1`, `ui_surface_v1`, `ui_pane_widget_v1`, `mcp_call_result_not_for_model_v1`, `mcp_call_soft_error_result_v1`, `mcp_call_check_permissions_v1`, `voice_call_talk_line_v1`, `withdrawn_files_note_v2`, `withdrawn_tools_v1`, `reload_plugins_refuse_if_busy_v1`, `get_usage_detached_v1`, `silent_resend_files_v1` | no | Not in the SDK reference. `msg_lifecycle_v1` and `lifecycle_wakeup_source_v1` match the `command_lifecycle` lines every probe printed (`queued`/`started`/`completed`, and `wakeup_source` on a cron or a wakeup) | Dropped, rightly: the one rule keeps Claudio off undocumented protocol |

## What Claudio should support, in order

1. **Stop losing scheduled work** (`CronCreate`, `ScheduleWakeup`). Everything needed is documented:
   the tools' inputs and their structured outputs (`nextFireAt`, `scheduledFor`, `stopped`,
   `CronDelete`'s `id`). Keep, per chat, the pending crons and wakeups those results announce. Then:
   - Treat a pending fire inside the viewed-idle limit as background work: the process stays up for
     it, as `runsInBackground` does for tasks.
   - Show the pending schedule on the chat (next fire, prompt, a way to cancel by asking), and say so
     when ending a process drops one, instead of losing it silently.
   - Start one-turn chats (`keepAlive: false`: orchestration workers, flow runs) with
     `CLAUDE_CODE_DISABLE_CRON=1`, the documented switch, so a worker never promises a later check
     that cannot come.
   - Longer schedules belong to Claudio's own Schedules, which already start chats on a cron; a chat
     that asks for one could be offered that instead. When Claudio's schedules send a prompt, start
     the process with `CLAUDE_CODE_HOST_SCHEDULED_RUN=1` and send it with `origin: {kind:
     "task-notification", subkind: "scheduled-trigger", fireReason: "scheduled"}`, the documented way
     to "declare a scheduled run", so the model frames it as a scheduled task, not as live input.
2. **Say why the agent started a turn.** A turn that opens without a person's message gets a line of
   its own in the transcript: "Scheduled task", "Loop wakeup" or "Background event", with the prompt
   when Claudio knows it (from the `CronCreate` or `ScheduleWakeup` input that scheduled it, matched by
   `nextFireAt`/`scheduledFor`), and the result's documented `origin` once it arrives. Show a Monitor
   event's `<event>` text in its notice, live and reloaded. Read the `/loop` line a wakeup prints as
   the wakeup, not as the person's command.
3. **Cheap rows.** `ToolSearch`: "Loaded CronCreate, CronList" from the references' `tool_name`.
   `Monitor`: the bash lens (description, command). `ReportFindings`: a findings list (file:line,
   summary, failure scenario, category). The `web-fetch` subagent: the fetch lens on its URL.
4. **`PushNotification` reaches the person.** Read the call's documented input and raise Claudio's
   own notification (in-app, push while open, the desktop's), with the chat as its target. The CLI's
   own result stays as it is.
5. **Follow a worktree the agent entered.** On an `EnterWorktree`/`ExitWorktree` result, refresh the
   Worktrees list and point the chat's working directory at the `worktreePath` the documented output
   gives, without waiting for the next `init`.
6. **A skip on questions**: a "Skip" on `AskUserQuestion` that answers with `unanswered` when the
   capability is advertised.

Later, or not at all: MCP Apps (`mcp_tool_ui_meta_v1` and `readMcpResource`) is the one large piece,
a sandboxed frame for a server's own HTML, worth a plan of its own when a server Claudio users run
ships one. `RemoteTrigger`, `DesignSync` and `SendToProject` belong to claude.ai products; their
permission prompts already reach the person.

## What the one rule rules out

- **Artifacts.** The `Artifact` tool is off "when you run Claude Code with `-p` from your own
  terminal or scripts" and in the Agent SDK (https://code.claude.com/docs/en/artifacts,
  requirements), with no documented way to turn it on there. Claudio runs every chat under `-p`; a
  chat cannot publish one.
- **Code Mode.** Its `REPL` tool needs "an interactive `claude` session in a terminal"
  (https://code.claude.com/docs/en/code-mode). Checked here: with
  `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` and `--model claude-sonnet-5-5` (a supported model), `-p`
  lists no `REPL`. Driving an interactive session would mean a terminal, which the one rule forbids.
  The owner's benchmark found the same on 2.1.330.
- **The undocumented capabilities and `command_lifecycle`.** They would tell a cron turn from a
  Monitor turn on the stream (`wakeup_source`) and give a turn's lifecycle, but nothing documents
  them; Claudio keeps to `origin`, the tools' outputs and the session file.

## Part B: a read-only `run_query` tool in Claudio's MCP server

The question: would the assistant spend less if Claudio's MCP server offered, beside its read tools,
one tool that runs a short script the model writes, calling the API's read routes, so that only the
script's return value enters the context? The method is the owner's
[mcp-code-mode-bench](https://github.com/yeyo11/mcp-code-mode-bench) (mode D, `claude -p` with
stream-json; tokens summed over every model a run used; requests counted by distinct message id).

**Set-up** (`scripts/bench/run-query/`, not wired into the product):

- **Classic**: Claudio's MCP server exactly as Claudio launches it for the assistant
  (`claudioMcpSync` in `packages/core/src/claudio-mcp.ts`): the desktop's bundled
  `/opt/Claudio/resources/server/mcp.mjs` run by the Electron binary as Node, `--strict-mcp-config`,
  `--tools=` (no built-in tool, so no tool search: every MCP tool is loaded), `--setting-sources=`,
  `--permission-mode dontAsk`, and only the 25 read tools in `--allowedTools`. No write could run.
- **run_query**: the same, plus a second stdio server with one tool, `run_query({code})`
  (`server.mjs`). The script runs in **QuickJS compiled to WebAssembly** (`quickjs-emscripten` 0.32,
  never `node:vm`), in a fresh runtime per call with a 64 MiB memory limit and a 60 s interrupt
  deadline. Its only I/O is `await api.get(path, query)`, which allows the 32 GET routes the read
  tools use (one plain segment per `:param`, no query in the path) and sends the chat's token; at
  most 60 calls per script, the return value cut at 20,000 characters. `server.test.mjs` checks the
  allow list, that `fetch`/`require`/`process`/timers do not exist inside, and that an endless loop is
  stopped.
- **Tasks**, against the owner's live Claudio (read only), each prompt ending with a JSON block that
  `bench.mjs` grades against the API read just before and just after the run:
  - **T1**, one call: "How many chats are working right now?"
  - **T2**, chained: every orchestration created in the last 14 days, which of their tasks failed
    and why (78 orchestrations, a 630 KB list; two failed tasks).
  - **T3**, wide: every project with the board module, items per column (14 projects).
- Sonnet (`sonnet`, which ran `claude-sonnet-5-5`), 3 repetitions per cell, interleaved, with a
  fixed working directory per mode so the prompt cache stays warm as a chat's would. No assistant
  system prompt in either mode.

**Results** (median, min–max in `scripts/bench/run-query/results/results.md`, every run a line of
`results/raw.jsonl`, without the answers, which name the owner's projects):

| Task | Mode | Correct | Cost | Requests | Cache write | Cache read | Output | Wall time | Calls |
|---|---|---|---|---|---|---|---|---|---|
| T1 one call | classic | 3/3 | $0.012 | 2 | 0.9k | 75.6k | 127 | 4 s | `list_chats` |
| | run_query | 3/3 | $0.012 | 2 | 0.9k | 77.1k | 122 | 5 s | `list_chats` (run_query unused) |
| T2 chained | classic | 3/3 | **$0.151** | 4 | 29.5k | 185.3k | 1,486 | 18 s | `list_orchestrations`, `get_orchestration` ×2, sometimes `list_chats` |
| | run_query | 3/3 | **$0.034** | 2 | 5.1k | 77.3k | 701 | 8 s | one `run_query` |
| T3 wide | classic | 2/3 | **$0.070** | 3 | 8.7k | 118.3k | 2,290 | 20 s | `list_projects`, `get_board` ×14 |
| | run_query | 3/3 (see below) | **$0.036** | 3 | 4.7k | 126.9k | 718 | 11 s | `run_query` ×1–2 |

Uncached input was 4–8 tokens in every run: with a warm cache, the money is in cache writes (each
tool result written into the prompt) and output.

What the numbers say:

- **Chained reads are run_query's case.** T2 costs about **4.4× less** (−77 %), half the requests
  and less than half the time: the 630 KB orchestration list and the two orchestrations stay in the
  script, and the model writes half the output. This is the shape of "for each X, why Y".
- **Wide reads gain about half.** T3 is **−49 %** and 45 % faster, for the same reason at a
  smaller scale (14 boards).
- **One call gains nothing and costs a little.** For T1 the model kept the plain `list_chats`, so
  the only effect is the tool's definition, about 1.5k more cached tokens on every request of every
  chat that has the server.
- **The raw API is less forgiving than the curated tools.** T3's runs through `run_query` all
  read each column's `count`, which leaves epics out (4 on the owner's board), while the classic
  `get_board` rows list every item; both readings are graded right (`bench.mjs` says so, and the
  three runs were re-graded after the fact, marked `regraded` in the raw file), but the two answers
  differ. A script sees the API's fields without the meaning the tools' renderers give them, so the
  tool's description has to carry that meaning (the shared types' doc comments), or it will answer
  confidently from the wrong field. The one classic failure (T3, rep 2) left out projects with empty
  boards.
- **What the definitions cost.** Every request of an assistant chat already reads about 75k cached
  tokens, much of it the definitions of the server's 58 tools (25 reads, 33 writes), loaded whole
  because `--tools=` leaves out `ToolSearch`. That is a separate cost worth its own look;
  `run_query` does not change it. It was looked at the next day: see
  [Deferring the assistant's MCP tools](#deferring-the-assistants-mcp-tools-measured-2026-12-15).

## Deferring the assistant's MCP tools (measured 2026-12-15)

The question: should a confined chat that loads MCP servers (the assistant above all) list
`ToolSearch` in its `--tools`, so the CLI defers the servers' tools and loads each definition on
demand, as it does in any chat whose built-in tools are not narrowed? **No, not today: it costs
more.** The assistant keeps `--tools=`.

What was checked first, on CLI 2.1.334 with this tree's MCP server (70 tools: 25 reads, 33 writes, 12
owner writes):

- With `--tools=ToolSearch` and the server, `init.tools` lists `ToolSearch` and the 70 MCP tools, and
  the model has to call `ToolSearch` before any of them. The call needs no `--allowedTools` rule under
  the assistant's `default` mode with prompts going nowhere.
- It does not widen a confined chat: asked for `select:Bash,Read,Write,WebSearch,…`, it returned only
  the MCP tool in the query. It loads definitions of tools the session already has, nothing else.
- With `--tools=ToolSearch` and no MCP server, the model is offered no tool at all.

How it was measured: `scripts/bench/run-query/bench.mjs` with `--condition assistant` (the
assistant's real guide from `claudioAssistantPrompt`, `--restricted`, `--permission-mode default`,
`--permission-prompts none`, `--strict-mcp-config`, `--setting-sources=`, the read tools in
`--allowedTools`) and `--server tree` (this tree's `packages/mcp` through `tsx`), modes `classic`
(`--tools=`) and `toolsearch` (`--tools=ToolSearch`), Sonnet (`claude-sonnet-5-5`), 3 repetitions
per cell, interleaved. T1 and T2 are Part B's; **T4** is one session of three questions fed over
stdin, as a chat of Claudio's is (the projects with a board, the running orchestrations, then T1).
Medians (min–max and every run in `scripts/bench/run-query/results/tool-search.md` and
`tool-search.jsonl`):

| Task | Mode | Correct | Cost | Requests | Cache write | Cache write / request | Cache read | Output |
|---|---|---|---|---|---|---|---|---|
| T1 one call | `--tools=` | 3/3 | **$0.011** | 2 | 0.4k | 0.2k | 81.9k | 146 |
| | `--tools=ToolSearch` | 3/3 | **$0.036** | 3 | 7.6k | 2.5k | 24.6k | 291 |
| T1, guide not cached | `--tools=` | 3/3 | **$0.032** | 2 | 5.6k | 2.8k | 76.7k | 146 |
| | `--tools=ToolSearch` | 3/3 | **$0.065** | 3 | 15.0k | 5.0k | 17.8k | 279 |
| T2 chained | `--tools=` | 3/3 | **$0.165** | 5 | 29.7k | 5.9k | 282.5k | 1,750 |
| | `--tools=ToolSearch` | 1/3 | **$0.181** | 6 | 38.1k | 5.1k | 123.2k | 1,786 |
| T4 three questions | `--tools=` | 3/3 | **$0.037** | 6 | 0.7k | 0.1k | 282.9k | 575 |
| | `--tools=ToolSearch` | 3/3 | **$0.064** | 8 | 12.6k | 1.8k | 95.4k | 830 |

What the numbers say:

- **The 75k are cache reads, not writes.** The tool definitions sit at the head of the prompt, the
  same for every assistant chat, so they are written once and read by every request after, at a
  tenth of the input price. Only the first request on an empty cache writes them: 41k written for
  `--tools=` against 14k with `ToolSearch` (one run each, the probe before the bench). A line that
  changes the guide leaves them cached too (the "guide not cached" rows still read 77k).
- **Deferring trades cheap reads for writes and round trips.** It cuts what each request reads by
  about 70 % (82k to 25k on T1), but every conversation then writes the definitions it loads (7.6k
  on T1, 12.6k on T4), spends a request on `ToolSearch`, and the model reached for `get_overview`
  in every run besides. The result is **2–3× the cost on a one-call question** and **1.7× on a
  three-question chat**; a chained question is about even ($0.165 against $0.181, ranges
  overlapping). Two of the three deferred T2 runs answered wrong (classic: none).
- **What would change the answer**: many more requests per conversation than T4's eight (each
  saves about 57k reads), a context window that fills up (the deferred chat carries 57k fewer
  tokens), or a cache that is cold most of the time. None is the assistant's case today; revisit
  when the server's tools grow much further, or when Claude Code can keep chosen tools loaded under
  `ToolSearch` per tool rather than per server (`alwaysLoad`, which the `/v1` client-tools stub uses
  for the whole server).

Spend for this measurement: **about 2.3 USD** (1.87 USD in the recorded runs; the rest probes and
runs discarded because a new working directory did not empty the cache).

Spend for this part: **about 1.6 USD** (0.93 USD in the recorded runs; the rest a first attempt
whose working directory changed per run, a Haiku smoke test, and runs the account's five-hour limit
cut, none recorded).

**Recommendation.** Add `run_query` to Claudio's MCP server as one more **read** tool, after the
first two items of the plan above: it pays where the assistant answers questions across many
records ("why did these fail", "summarise every board"), which is what it is asked, and costs about
1.5k cached tokens elsewhere. Build it as the prototype does: QuickJS in WebAssembly in the MCP
server's own process, a fresh runtime per call, the GET routes of the read tools as the allow list,
the chat's own token (so the API's scope checks stay the guard), limits on calls, time, memory and
result size. Two conditions: its description names each route's fields and their meaning from the
shared types, not only the paths; and the bench is run again on the shipped tool, with the
assistant's system prompt, before it is turned on by default. Writes stay out of it: each write is
a separate tool the person confirms.

## Related

[[providers.md]] · [[cli-surfaces.md]] · [[claudio-mcp-server.md]] · [[claudio-assistant.md]] ·
[[chat-tool-rows-and-branches.md]] · [[plans/tool-rows-and-live-branches.md]] ·
[[plans/survive-restarts.md]] · [[agent-messages.md]] · [[notifications.md]] · [[known-limitations.md]]
