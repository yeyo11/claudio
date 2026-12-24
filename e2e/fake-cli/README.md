# The fake `claude`

An executable named `claude` that speaks just enough of the Claude Code CLI to give the wrapper a
live process: the e2e sandbox has no login and must not spend tokens, and some features (the health
actions: cancel a command, send a hint, interrupt a turn) only exist while a process is working.
It calls no model and no network. Its own test: `node --test e2e/fake-cli/claude.test.mjs`.

## Using it

- **In a spec:** `export const fakeCli = true;`. `e2e/run.mjs` runs those specs after every other
  one, on a server restarted with `e2e/fake-cli` first on `PATH` and `CLAUDE_BIN` set to its
  `claude` (the API puts the login shell's `PATH` first, so `PATH` alone can find the real CLI), the
  sandbox's config directory and `CLAUDIO_HEALTH_INTERVAL_MS=500`. The spec's context gains
  `fakeCli: { bin, log, scripts }`, and `dirs.configDir` is always the sandbox's. `scripts` is the
  path `CLAUDIO_FAKE_CLI_SCRIPTS` names: write it to script a turn whose prompt the spec does not
  type, such as an assistant run's. Specs without the marker keep the real CLI.
- **Elsewhere** (a recorder, a demo instance): put this directory first on `PATH` of the wrapper, or
  set `CLAUDE_BIN` to `e2e/fake-cli/claude`. `scripts/record-media.mjs` (`pnpm media`) does the
  first, and plays its chats and workers from a scripts file.

## Environment

| Variable | Default | Effect |
| --- | --- | --- |
| `CLAUDIO_FAKE_CLI_LOG` | none | A file the fake appends JSON lines to (see below) |
| `CLAUDIO_FAKE_CLI_HEARTBEAT_MS` | `30000` (the CLI's own pace) | How often a running command sends `tool_progress`; `0` sends none. The sandbox sets `500` |
| `CLAUDIO_FAKE_CLI_ELAPSED_S` | `0` | Seconds added to every heartbeat's `elapsed_time_seconds` |
| `CLAUDIO_FAKE_CLI_TURN_COST_USD` | `0` | Added to `total_cost_usd` per turn. The total is the session's, as the CLI's is: a resume goes on from it and a fork starts from its parent's |
| `CLAUDIO_FAKE_CLI_SCRIPTS` | none | A JSON object `{ "<text>": "<script>" }`: a message containing one of the texts is played as its script instead (see below) |
| `CLAUDIO_FAKE_CLI_VERSION` | `2.1.1-fake` | The version it reports, for a recording that should not say "fake" in its footer |
| `CLAUDIO_FAKE_CLI_AUTH` | none | A JSON object merged into what `auth status` answers (`email`, `subscriptionType`…) |
| `CLAUDIO_FAKE_CLI_TRANSCRIPT` | none | `1` writes a transcript (see below); so does `"@transcript": true` in the scripts file, for a spec, which cannot set the server's environment |
| `CLAUDIO_FAKE_CLI_NO_HOOKS` | none | `1` never runs the `PreToolUse` hook of `--settings`: a guard that is not there, which Claudio's liveness check must notice |
| `CLAUDIO_FAKE_CLI_NO_ARM` | none | `1` never runs the `SessionStart` hook: a guard that cannot arm |
| `CLAUDIO_FAKE_CLI_NO_DESCRIPTION` | none | `1` leaves `description` out of every `Bash` call (`run:`, `ask:`, a sidechain's `run:`), as a call the model writes without one: a page names the command itself, not the fake's `Run <command>` |
| `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` | none | `1` with `--resume`: a turn starts by itself on `CLAUDE_CODE_RESUME_PROMPT` (else the CLI's default line), with nothing written to stdin, as the CLI continues a turn a restart cut. The fake keeps no record of cut turns, so it always continues one |

## Subcommands

| Invocation | Output |
| --- | --- |
| `--version`, `-v` | `2.1.1-fake (Claude Code)`, or `CLAUDIO_FAKE_CLI_VERSION` |
| `auth status [--json]` | `{"loggedIn":true,"authMethod":"fake","apiProvider":"firstParty"}` |
| `auth login` | prints `https://claude.ai/oauth/authorize?fake=1`, reads one line (the code) on stdin, writes `.credentials.json` with a refresh token into `CLAUDE_CONFIG_DIR` (else `~/.claude`) and exits 0; the code `bad` exits 1 |
| `agents [--json]` | `[]` |
| `mcp list` | `No MCP servers configured. …` |
| `plugin list --json`, `plugin marketplace list --json` | `[]` |
| anything else without `-p` | exit 1, `fake claude: … is not part of the fake` on stderr |

`get_usage` (a control request of a chat) answers the recorded refusal (a success with `rate_limits_available: false`, as the real CLI 2.1.302 does for a bad credential) when `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` is `invalid`, or the token starts with `fake-expired`. A token starting with `fake-held` is `fake-limited` whose `get_usage` also reads its five hours spent (reset in 4 h), so a wait on it is not resumed by a probe. A token starting with `fake-credits` answers its five hours spent and its usage credits on (3.20 of 40.00 USD this month): the `overage` state, with no turn.

**One account per config dir.** A file `fake-account.json` in `$CLAUDE_CONFIG_DIR` (`email`,
`organization`, `subscriptionType`, `fiveHour`, `sevenDay`, `sevenDayScoped`, `fiveHourResetsInHours`,
`sevenDayResetsInHours`, each optional) is the account of that dir: `auth status` (over
`CLAUDIO_FAKE_CLI_AUTH`), the `account` of `initialize`, and the plan and percentages of `get_usage`
answer it, so a recording with several accounts shows each as itself. A `fake-held` or
`fake-credits` token still reads its five hours spent.

## A chat: `-p --input-format stream-json --output-format stream-json`

Other flags are accepted and ignored, except `--session-id` / `--resume` (the `session_id` of every
event), `--model` (`sonnet` → `claude-sonnet-5`; a full name is kept), `--permission-mode` and
`--worktree <name>`: inside a git repository, as the CLI does, it adds a worktree at
`<repo>/.claude/worktrees/<name>` on a branch `worktree-<name>` (or reuses it) and works there, which
is the `cwd` of its `init`; outside one it says so on stderr and works in place.

With a transcript kept (below), `--resume <parent> --fork-session` starts the new session's file
with the parent's lines under the new id, as the CLI's fork does; the parent is read from this
folder's projects entry, where a continuation from another device stages it, and a `fork` line in
the log says whether it was found.

**On start:** `{"type":"system","subtype":"init", cwd, model, permissionMode, tools:["Agent","Bash"], mcp_servers:[], claude_code_version, capabilities:["interrupt_receipt_v1","ask_user_question_unanswered_v1"], …}`.
No transcript is written to the config directory, unless `CLAUDIO_FAKE_CLI_TRANSCRIPT=1` or the
scripts file has `"@transcript": true` (read when the process starts) and `CLAUDE_CONFIG_DIR` is set:
then it appends to `$CLAUDE_CONFIG_DIR/projects/<cwd with every non-alphanumeric as ->/<session>.jsonl`
what CLI 2.1 writes there: a `user` line per prompt a turn starts with, the `assistant` and
`tool_result` lines with the uuids it streamed, and `queue-operation` lines (`enqueue`, `dequeue`,
`remove` with `reason: "absorbed_mid_turn"`). A result line has the tool's `toolUseResult`. A subagent
writes to its own `<session>/subagents/agent-<agentId>.jsonl` (its prompt, then its sidechain, each
line with `isSidechain: true`, `agentId` and `parentToolUseID`), beside an `agent-<agentId>.meta.json`
(`agentType`, `description`, `toolUseId`, `requestShape: "background"` for a background one); its lines
never go into the session's file. A branch that ends leaves the `<task-notification>` the CLI queues
for the model, as a `queue-operation` `enqueue` line, which is what a reload reads its end from. A message read in the middle of a turn gets an
`attachment` line of type `queued_command` and no `user` line, as the real CLI records it
(docs/reports/chat-audit/repro.md).

**A message's id.** The `uuid` a stdin `user` line carries is the message's: its `user` line in the
transcript has it, and a message read mid-turn carries it as the attachment's `source_uuid` (and the
`remove` line's `commandUuid`). With `--replay-user-messages`, which the wrapper always passes, each
message is read back as `{"type":"user","isReplay":true,"uuid":…}` the moment a turn takes it: when
its turn starts, or right after the tool result it was absorbed at. That is how CLI 2.1.288 behaves
(docs/reports/chat-audit/server.md, "Confirmed on the CLI"). The log's `stdin` event carries the `uuid`.

**A user message** (`{"type":"user","message":{"content": string | blocks}}`) starts a turn when none
is running. When `CLAUDIO_FAKE_CLI_SCRIPTS` has a key the text contains, the script under that key is
read instead, so a page shows the prompt a person would have written (a worker's prompt is its task
inside the orchestrator's own words, hence "contains"). The text is read line by line:

- `run: <command>` — one Bash call per line, in order. Each emits an `assistant` event with a
  `tool_use` block (`name: "Bash"`, `input: { command, description }`), runs `sh -c <command>` as a
  direct child of the fake in its working directory (so the command's processes are a tree under
  the CLI's pid, as the wrapper expects), sends `tool_progress` every heartbeat (`tool_use_id`,
  `tool_name`, `elapsed_time_seconds`), and ends with a `user` event holding the `tool_result`:
  the output (or `Exit code N` / the signal), `is_error` when it did not exit 0.
- `say: <text>` — one assistant text block, in its place among the calls.
- `read: <path>` — one `Read` call (`input: { file_path }`, the path resolved against the working
  directory), held open for `CLAUDIO_FAKE_CLI_READ_MS` (default 400) and answered with the file's
  first 4000 characters, or `(file not found)`. It is what makes a page say "Reading <path>". A PNG,
  JPEG, GIF or WebP comes back as a base64 `image` block, and a PDF as a line of text and a `document`
  block, as CLI 2.1.353 answers them.
- `edit: <path>` — one `Edit` call (`input: { file_path, old_string, new_string, replace_all }`, the path
  absolute): the file is rewritten for real, a line `edited by the fake CLI` appended, and the call is
  answered with the CLI's `tool_use_result` (`filePath`, `oldString`, `newString`, `originalFile`,
  `structuredPatch`, `userModified`, `replaceAll`). A missing file fails the call. Held for `CLAUDIO_FAKE_CLI_READ_MS`.
- `write: <path> <text>` — one `Write` call (`input: { file_path, content }`): the file is written for
  real (parents created), `tool_use_result` is `{ type: "create" | "update", filePath, content,
  structuredPatch, originalFile }`.
- `skill: <name>` — one `Skill` call (`input: { skill }`), answered `Launching skill: <name>` with
  `tool_use_result: { success: true, commandName }`.
- `tool: <Name> <json>` — one call of a built-in tool the other steps do not play, its `input` the JSON,
  answered with the text and the `tool_use_result` the Agent SDK reference types for it:
  `ToolSearch` (`select:A,B`) with `tool_reference` blocks and `{ matches, query, total_deferred_tools }`,
  as CLI 2.1.334 answers; `PushNotification` with "Mobile push not sent (Remote Control inactive)." and
  `{ message, pushSent: false, localSent: false, disabledReason: "no_transport" }`; `ReportFindings` with
  "N findings reported." and `{ count, level, findings }`; `Monitor` with `{ taskId, timeoutMs }`;
  `EnterWorktree` (`name`) moves the session into a worktree as `--worktree` does and answers
  `{ worktreePath, worktreeBranch, message }`, and `ExitWorktree` moves it back and answers `{ action,
  originalCwd, worktreePath, message }`. Any other name is answered `ok`. Held for `CLAUDIO_FAKE_CLI_READ_MS`.
- `mcp: <server> <tool> <json>` — one MCP tool call (`name: "mcp__<server>__<tool>"`, `input` the JSON),
  as the CLI makes it: the server is the one the `--mcp-config` file names, started with its `command`,
  `args` and `env` (`${VAR}` expanded from the fake's own environment, as the CLI expands it, so Claudio's
  server gets the chat's id and token) and asked `initialize`, then `tools/call` over stdio; the text it
  answers is the call's result, `is_error` when it answered `isError`. A server the config does not name is
  a tool the CLI does not have (`No such tool available: <name>`), and a name missing from
  `--allowedTools` is denied (`Permission to use <name> was denied`). One server per call, closed after it.
  It is how a spec drives Claudio's own MCP tools from a chat (`e2e/fake-cli/mcp.test.mjs`).
- `agent: <description> | <sidechain script>` — one subagent: an `Agent` call (`input: { description,
  subagent_type: "Explore", prompt: "Look around" }`, plus `model` and `effort` when the description
  starts with `model=<m>` and `effort=<e>`, as a call that names them, and `type=<t>` in place of
  `Explore`; its own messages then report that
  model, an alias as the id it resolves to), a `system` `task_started` (`task_type:
  "local_agent"`, `task_id` the agent id, `tool_use_id` the call's, `is_backgrounded: false`), then its
  sidechain: each `;`-separated step (`read: <path>` or `run: <command>`, played as the main ones) is an
  `assistant` call and a `user` result with `parent_tool_use_id` the `Agent` call's id and
  `isSidechain: true`, then a closing text. A `hold: <path>` in the sidechain keeps the call before it
  open until `<path>` exists, so a page reads what the subagent is doing for as long as a spec needs.
  Then the `Agent` call's `tool_result` (`tool_use_result: { agentId, description, prompt,
  resolvedModel, status: "completed", content }`) and a `task_notification` (`status: "completed"`,
  `summary`). With `background: ` as the first word of the description the call answers at once
  (`status: "async_launched"`, `isAsync: true`; `is_backgrounded: true`), and the sidechain and the
  notification follow the next step of the turn, outliving it if they have to. A command in the
  sidechain cannot hold a `;`. Two more sidechain steps talk to the lead (docs/plans/agent-messages.md):
  `send: <text>` is the subagent's `SendMessage` to the lead (the call and its JSON result on the
  sidechain), and `report: <text>` hands its final report back (no call); both put the lead a `user` line
  with a top-level `origin` `{ kind: "peer", from, senderTaskId, name, body }` (a report adds `handback:
  true, handbackReportText`) and `isMeta: true`, its content the harness's `<agent-message from="…">`
  frame, on the stream and in the session file, as CLI 2.1.319 records them. `end: stopped` (or `failed`)
  ends the subagent there with that `task_notification` and no report; for a background agent, and a
  stopped one takes no message from the bridge.
- `message: <description or agent id> | <text>` — the lead's `SendMessage` to a subagent an earlier
  `agent:` step opened (finished or not): the call (`input: { to, message, summary, type: "message", … }`),
  a coordinator `queued_command` attachment with **no** `plugin` in the subagent's `agent-<id>.jsonl`, and
  the recorded result (`{"success":true,"message":"Message queued for delivery to …"}`). A name nobody has
  is a result that starts `Not sent:` with `is_error`. The subagent's file needs `"@transcript": true`.
- `background: <command>` — a `Bash` call with `run_in_background: true` (`description: "Run <command>"`),
  answered at once (`tool_use_result: { stdout: "", stderr: "", interrupted: false, backgroundTaskId }`),
  then a `task_started` (`task_type: "local_bash"`, `is_backgrounded: true`). The command runs for
  real beside the turn, as a child of the fake, and its end is a `task_notification` (`completed`, or
  `failed` when it did not exit 0), whether or not the turn is still running.
- `cron: in <seconds> | <prompt>` — a one-shot `CronCreate` (`input: { cron, prompt, recurring: false }`,
  the cron the minute it is due), answered as CLI 2.1.334 answers it (`tool_use_result: { id, humanSchedule,
  recurring, durable: false, nextFireAt }`, ids `c0ffee01`, `c0ffee02`…). Once it is due and the process is
  idle it fires as the recording does (`packages/core/test/fixtures/replay/scheduled-turns-stream.jsonl`): no
  `user` line on the stream, a new `init`, the reply `Fired: <prompt>` and a `result` with no `origin`; the
  session file gets an `isMeta` user line with the prompt. `cron: <five fields> | <prompt>` is a recurring
  job, answered without `nextFireAt` and never fired. With `CLAUDE_CODE_DISABLE_CRON=1` the call fails
  (`No such tool available`), as the CLI has no scheduler then. Jobs live in the process only.
- `crondelete: <id>` — a `CronDelete` (`tool_use_result: { id }`; an unknown id fails). A message carrying
  Claudio's cancel request (`call CronDelete with id \`<id>\``, docs/scheduled-turns.md) plays it with no
  script, then says `Cancelled <id>.`
- `monitor: <seconds> | <description> | <event>` — a `Monitor` call answered at once; that many seconds
  later, once idle, its event opens a turn as CLI 2.1.334 does: the session file gets the plain `user`
  line `<task-notification>…<event>EVENT</event>…` with `origin: { kind: "task-notification", producer:
  "session-task" }`, and the stream a new `init`, the reply `Saw: <event>` and a `result` with that `origin`.
- `json: <JSON on one line>` — the turn's `structured_output`, what `--json-schema` makes the CLI
  return beside its text: an assistant run's answer. A turn with a `json:` line and no `say:` ends
  with an empty `result` text.
- `stream: <JSON on one line>` — the same `structured_output`, streamed first as the CLI hands a
  `--json-schema` result over: a `StructuredOutput` tool call whose input arrives as
  `stream_event` / `input_json_delta` events. The first half goes out at once, the rest before the
  next step (so a `hold:` right after it keeps the file half-written).
- `type: <text>` — an assistant text block streamed as the CLI writes one with
  `--include-partial-messages`: a `content_block_start` of type `text`, then `text_delta` events,
  then the `assistant` event with the whole text. `\n` in the line is a line break, so a code block
  fits on one line. The first half goes out at once, the rest before the next step (so a `hold:`
  right after it keeps the answer half-written on the page).
- `FAKE-LIMIT` (a line of its own) — the account's usage limit: a `rate_limit_event` with status
  `rejected` and `resetsAt` an hour ahead, then a failed `result` with `api_error_status: 429`. It
  fails every time it is sent.
- `FAKE-LIMIT-ACCOUNT` (a line of its own) — the same limit, but only on the account whose
  `CLAUDE_CODE_OAUTH_TOKEN` starts with `fake-limited`; on any other account it is an ordinary prompt.
  It is how a spec sees a chat leave a limited account and replay on another.
- `FAKE-AUTH-EXPIRED-ACCOUNT` (a line of its own) — the recorded sign-in failure: an assistant line
  with `error: "authentication_failed"`, then an error `result` with `api_error_status: 401`
  ("Failed to authenticate: OAuth session expired and could not be refreshed"). Only on the account
  whose `CLAUDE_CODE_OAUTH_TOKEN` starts with `fake-expired`; on any other account it is an ordinary
  prompt. It is how a spec sees an account marked "Sign-in expired" and the chat replayed elsewhere.
- `hold: <path>` — waits until `<path>` (against the working directory) exists before the next step.
- `ask: <command>` — a Bash call the CLI asks permission for: the `tool_use`, then a `can_use_tool`
  control request; the turn waits for the `control_response`. Allowed, the call answers
  `Allowed: <command>` (the command is not run); denied, `Permission denied` with `is_error`. Then the
  turn reads what was said meanwhile, as after a command. An interrupt while it waits withdraws the
  question with a `control_cancel_request` and ends the turn. `ask: mcp__<server>__<tool> {json}` asks
  for that MCP tool instead, and `ask: AskUserQuestion {json}` asks the question that input holds; the
  log's `answered` line then carries the `updatedInput` it was allowed with (its `answers` and `annotations`).
- `elapsed: <seconds>` — sets the heartbeat offset for this process from now on: a command then
  reports it has run that long, which is how a spec makes `hung-command` fire at once.
- **What a result records beside it.** Every `tool_result` carries `tool_use_result` in the shape
  the real tool gives (plans/tool-rows-and-live-branches.md §2): a `Read` `{ type: "text", file:
  { filePath, content, numLines, startLine, totalLines } }`, a `Bash` `{ stdout, stderr, interrupted:
  false, isImage, noOutputExpected }`, and a call that failed (or a path not found) the error as a string.
- A turn with `run:` lines and no `say:` line starts with the text `Running N commands.` and ends
  with `All done.`; a turn with a `say:` line has only its own words, and its `result` is the last of
  them. One with neither answers `Heard: <its first line>`. Every turn ends with a `result` event
  (`subtype: "success"`, `is_error: false`, `num_turns: 1`, `total_cost_usd`, `result`).

**`/compact`** — a user message that starts with `/compact` (a button's, with its focus text and the
note instructions, or a typed one) is not a model turn. It plays `replay/compact-manual.jsonl`:
`system/status` `compacting`, `CLAUDIO_FAKE_CLI_COMPACT_MS` later (1500) the status that ends it
(`compact_result: success`), `system/compact_boundary` (`trigger: manual`, `pre_tokens`, the recorded
`post_tokens` 1655), the summary (the recording's, as a `user` line), the
`<local-command-stdout>Compacted </local-command-stdout>` line, and a `result`. With a transcript on,
the session file gets the boundary (camelCase, the same uuid), the summary with `isCompactSummary`, the
command and its output. A text with `FAKE-COMPACT-FAIL` fails as `replay/compact-failed.jsonl`: the
status with `compact_result: failed` and `compact_error`, a new `init`, the synthetic "Compaction
canceled." line, a `result`. `FAKE-COMPACT-SLOW` waits 30 s, for an `interrupt` to cut, which fails the
compaction the same way. A message sent meanwhile is answered after it, like any queued one.

`"@context": <tokens>` in the scripts file (read when the process starts) is what the assistant
lines' `usage.input_tokens` report, which is what the chat's meter reads from the transcript (10 by
default). A compaction brings it down to the recorded `post_tokens`.

**A `review.triage` question** (a prompt with lines `<thread id>: Who should take this review comment…`)
is answered with no script: the structured output marks the first thread `agent` and the others
`person`, so a spec turns the point on and sees the marks in the address dialog.

**An `issue.triage` question** (lines `<key>: Can an agent start on issue <key> …`) is answered the same way: the
structured output marks the issues `ready`, `needs-refining` and `not-for-agents` in the order asked, then
round again, so a spec turns the point on and sees all three marks in the import dialog.

**Hooks (`--settings`)** are run as the CLI does (recorded in `packages/core/test/fixtures/recordings/claude-hooks`):
the first command of `hooks.SessionStart` runs at the process's start, before `init` and before any message,
and the first command of `hooks.PreToolUse` runs for each `run:` step of the main agent, after the call is
announced, with the hook input on stdin (`sh -c`). With `--include-hook-events` each one streams a
`system`/`hook_started` and a `hook_response` (`hook_name`, `hook_event`, `stdout`, `stderr`, `exit_code`,
`outcome`). Only exit 2 blocks: the command never runs and its `tool_result` is an error reading
`PreToolUse:Bash hook error: [<hook command>]: <stderr>` (g0's F5); any other code lets it run. This is how
the real bundled `guard.mjs` runs in `e2e/specs/guard-hooks.spec.mjs`. Subagent steps and the other tools are
not hooked.

**A `lesson.mine` question** (a line `mine: Do these signals show…`) is answered `{"mine": true}` with no
script, so a chat a spec corrected goes on to the miner.

**A replayed case** (a prompt whose state holds `E2E-REPLAY:<id>=<value>,…`, as the cases
`e2e/specs/decision-proof.mjs` imports) is answered with exactly those answers (`true` and `false` as booleans, any other
value as a string), with no script. A replay puts each labelled state to the provider once, so a spec
makes the fake right or wrong, and acting or holding, case by case from the state it labels.

**The Supervisor's draft** (a prompt that starts `You are watching an AI coding agent`) is answered
`{"stuck":true,"hint":"E2E supervisor hint: look at what the command is waiting for."}`, or with the
scripts file's `"@supervisor-draft"` line, a `json: {"stuck":false,"hint":""}` for a worker that is not stuck.

**The lesson miner's prompt** (it starts `You review part of a chat between a person and a coding agent…`) is
answered with the scripts file's `"@lesson-miner"` entry, a `json: {"lessons":[…]}` line a spec writes
with the quote it typed; without the entry the answer is `{"lessons":[]}`. Whatever the miner returns still
goes through the validator, so a scripted lesson must pass it.

**A message that arrives during a turn** is logged at once, and answered at the turn's next step
(300 ms after a command ends) with one assistant text `Heard: <first line>` per message, before
the next `run:` command starts. What is still waiting when the turn ends starts a turn of its own.

**Control requests** (`{"type":"control_request","request_id","request":{subtype}}`) are answered
with a `control_response`:

- `interrupt` — the running command's tree gets SIGTERM, its `tool_result` is
  `The user interrupted this command.` (`is_error: true`), and the turn ends with a `result` of
  `subtype: "error_during_execution"`, `is_error: true`. The process stays up for the next message.
- `initialize` — `{ commands: [], models, account }`: the models of a Max account's `/model` (`default`,
  `opus`, `sonnet`, `haiku`; `default` resolves to the same model as `sonnet`), or the list under
  `"@models"` in the scripts file, read on every handshake. It is the only model list Claudio offers.
- `set_permission_mode` (also emits `system`/`status` with the mode) and `set_model` — success.
- `get_context_usage` (`detail`: `summary` or `full`, `full` when absent; anything else is the recorded
  error `get_context_usage: detail must be 'summary' or 'full'`) — the answer recorded in
  `packages/core/test/fixtures/recordings/claude/context-usage-<detail>.json`, read from there on
  each request, with 93 MCP tools on two servers (`alpha` 47, `beta` 46, all loaded) so the panel's
  warning shows. After a `/compact` the total is the boundary's `post_tokens`.
- `mcp_status` — `{ mcpServers }`: a local server `docs` (connected, two tools) and a connector
  `claude.ai Calendar` (scope `claudeai`, `needs-auth`), or the list in `CLAUDIO_FAKE_CLI_MCP` (JSON).
- `mcp_toggle` (`serverName`, `enabled`) — success, and the server reads `disabled` (or its old status
  again) in the next `mcp_status`, for this process only; an unknown name is an error.
- `mcp_set_servers` (`servers`: `{ <name>: <config> }`) — replaces the servers pushed before, as CLI
  2.1.302 does (`packages/core/test/fixtures/recordings/claude/mcp-set-servers.json`): answers
  `{ added, removed, errors }`, and the next `mcp_status` lists each pushed server with the scope
  `dynamic`, `connected` (no tools), or `failed` with its error when the config could not start (a
  stdio server without `command`, an http one without `url`, an unknown `type`). A pushed server is
  also one an `mcp:` step can call, its config taken as written (the CLI expands `${VAR}` in a file
  only). The log gets `mcp-set-servers` with the names and the env keys, never their values.
- anything else — `subtype: "error"`, never silence.

**stdin closing** ends a running turn (its command is killed, a `result` with `is_error: true` is
emitted) and exits 0. SIGTERM, SIGINT and SIGHUP kill the running command's tree and exit 0.

## The `claudio-bridge` mod

Claudio loads a mod into every chat that has the API (`--plugin-dir <dataDir>/claude-plugins/claudio-bridge`,
docs/agent-messages.md). The fake does what that mod does, from a loop of its own: when `--plugin-dir`
names a directory whose `.claude-plugin/plugin.json` is `claudio-bridge`, and `CLAUDIO_API_URL`,
`CLAUDIO_CHAT_ID` and `CLAUDIO_API_TOKEN` are set, it polls `GET /chats/:id/bridge/next`
with the chat's token, and for each message writes a coordinator `queued_command` attachment with
`origin: { kind: "coordinator", plugin: "claudio-bridge" }` into the subagent's `agent-<id>.jsonl`
(with `"@transcript": true`), then reports `POST /chats/:id/bridge/:messageId` with `{ isDelivered }`. An
agent id it does not know, or a subagent a `stop` ended, is `isDelivered: false` with the CLI's reason; a
finished subagent takes the message, as the real CLI resumes it. Two keys of the scripts file, read each
time, steer it: `"@bridge": false` stops the polling, giving up a poll held open within 100 ms (the page's `bridge-unavailable` follows 15 s later), and
`"@bridge-refuse": "<reason>"` answers every send with `isDelivered: false` and that reason (`not-read`).

## The log

With `CLAUDIO_FAKE_CLI_LOG` set, one JSON object per line, each with `at`, `pid` (the fake's) and
`event`:

| `event` | Fields |
| --- | --- |
| `started` | `argv`, `cwd` |
| `fork` | `from`, `found`, `lines` — `--resume <from> --fork-session` with a transcript kept: whether the parent's file was in this folder's projects entry, and how many of its lines the new file starts with |
| `stdin` | `text` — every user message, as it arrives |
| `turn` | `text`, `commands` |
| `command` | `toolUseId`, `command`, `commandPid` — logged before the `tool_use` is emitted |
| `command-ended` | `toolUseId`, `command`, `code`, `signal`, `interrupted` |
| `command-blocked` | `toolUseId`, `command` — a `run:` step the `PreToolUse` hook refused with exit 2; it never ran |
| `control` | `subtype` |
| `absorbed` | `texts` — messages read inside the running turn, at its next step |
| `asked` | `requestId`, `command` — an `ask:` step's permission request |
| `answered` | `requestId`, `allowed` |
| `mcp` | `toolUseId`, `server`, `tool` — an `mcp:` step's call |
| `mcp-ended` | `toolUseId`, `server`, `tool`, `isError` |
| `agent` | `toolUseId`, `agentId`, `description`, `background` — an `agent:` step's subagent |
| `agent-ended` | `toolUseId`, `agentId` |
| `peer` | `agentId`, `text`, `handback` — a subagent's `send:` or `report:` reached the lead |
| `send-message` | `to`, `text`, `found` — a `message:` step's `SendMessage` |
| `bridge-started` | — the mod's loop is polling |
| `bridge-send` | `agentId`, `text`, `isDelivered`, `reason?` — a message the mod took and what it answered |
| `background` | `toolUseId`, `taskId`, `command`, `commandPid` — a `background:` step's command |
| `background-ended` | `toolUseId`, `taskId`, `code`, `signal` |
| `cron` | `toolUseId`, `job`, `prompt`, `recurring`, `nextFireAt` (or `disabled: true`) — a `cron:` step |
| `cron-fired` | `job`, `prompt` |
| `cron-deleted` | `toolUseId`, `job`, `found` |
| `monitor` | `toolUseId`, `taskId`, `description` — a `monitor:` step |
| `monitor-event` | `taskId`, `event` |
| `result` | `error`, `turns` |
| `exit` | — |
