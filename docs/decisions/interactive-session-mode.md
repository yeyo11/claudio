---
created_at: 2026-12-14T23:43:07.594831788Z
updated_at: 2026-12-14T23:43:07.594831788Z
tags:
    - decision
    - one-rule
    - interactive-session
    - claude-code
    - hooks
    - providers
    - spike
---
# Decision: an "interactive session" chat mode, driven by hooks and a paste

**Status: proposed (spike done, owner to decide).** Measured on 2026-12-14/15 against Claude Code
2.1.334 on Linux, haiku 5.5 for most runs and sonnet 5.5 where a feature needed it, in a scratch
`CLAUDE_CONFIG_DIR`. The code and results are in
[reports/interactive-session/](../reports/interactive-session/README.md).

## The question

`claude -p` lacks things the interactive CLI has: the Artifact tool (off by default in `-p`),
Code Mode's `REPL` tool (interactive terminal only), `EndConversation` as a session lock, and
`SendUserFile` (only with a Remote Control client). Could Claudio run an interactive `claude` in a
PTY, type the person's prompt into it, and learn everything else through structured channels, with
zero bytes of the screen read? The owner would amend the one rule only narrowly: *Claudio may type
the person's prompt into an interactive session's PTY (bracketed paste + Enter); it never reads or
parses the screen.*

**Answer: mostly yes, but that wording is not enough.** Reading is fully replaceable by hooks plus
the transcript. Writing needs a little more than "the prompt": one extra Enter, and the person's own
keystrokes for one-time dialogs. And the mode loses things `-p` gives today: a live spend figure, a
budget cap, a hard interrupt and the control protocol.

## How it was measured

One command hook for every event (`--settings` file, as [guards](../guards.md) already do) forwards
the event JSON to a Unix socket and prints the driver's answer as the hook's output. A tailer reads the
session transcript (`transcript_path` from `SessionStart`) every 20 ms. The PTY output is drained and
counted (it must be read, or the child blocks once the kernel buffer fills) and never parsed. A
diagnostic dump of the raw bytes was used by the investigator only, to learn what a stuck start was
showing; every number below comes from hooks and the transcript. About 40 processes were started; the
spend was 0.63 USD by the CLI's own `cost-state` lines over the 26 transcripts that held turns.

## 1. Rebuilding the conversation and its state without the screen

**Conversation: complete.** User turns, assistant text, tool calls with input, tool results, the
AskUserQuestion answers and the plan of ExitPlanMode were all rebuilt from the transcript's `user` and
`assistant` lines, matched to the hooks by `tool_use_id` (`analyze.mjs`). Thinking blocks are
present with their signature but **empty text** (`"thinking": ""`).

**Transcript lag behind the hook for the same fact** (ms, driver receive time vs tailer time):

| Fact | n | min | p50 | p90 | max |
|---|---|---|---|---|---|
| Prompt (UserPromptSubmit → `user` line) | 43 | 110 | 126 | 506 | 958 |
| Tool call (PreToolUse → `tool_use`) | 19 | −44 | 99 | 1475 | 5208 |
| Tool result (PostToolUse → `tool_result`) | 18 | 55 | 210 | 1117 | 1721 |
| Final text (Stop → `assistant` text) | 42 | −76 | 60 | 79 | 97 |

Seven runs pooled (conversation, input, interrupt, codemode, artifact, plan, resume); per-run figures
are in `results/analysis.txt`. A negative value is a line written before its hook arrived.

The 5.2 s outlier is Code Mode: the calls a `REPL` script makes are written to the transcript only
when the script ends, while their PreToolUse/PostToolUse hooks arrive live.

**State: derivable from hooks**, with two holes on 2.1.334:

| State | Signal |
|---|---|
| started | `SessionStart` (not "ready for input": see question 2) |
| busy | `UserPromptSubmit` … `Stop` / `StopFailure` |
| waiting for the person | between `PermissionRequest` (or PreToolUse of AskUserQuestion/ExitPlanMode) and the hook's answer: Claudio holds the hook, so it knows exactly |
| idle | `Stop`; `Notification idle_prompt` 60 s later |
| ended | `SessionEnd` (reason `other` on SIGTERM/SIGINT), process exit |
| **interrupted** | no `Stop` fires. The `Interrupt` hook exists only from 2.1.335; on 2.1.334 the turn end shows only as the transcript's `system/turn_duration` line or a `[Request interrupted …]` user line |
| **ended by Claude** | `EndConversation` fires no PreToolUse and no Stop; the transcript gets an `ended-by-model` line and the tool result `Claude has ended this chat.` |

**What `-p`'s stream-json gives that this does not:**

- **Streaming.** No token deltas. The `MessageDisplay` hook gives line batches while a message streams
  (a 6-batch reply: first batch 0.83 s before the transcript line); a short reply is one batch.
  Display waits for that hook, so it must stay fast.
- **Cost.** No `result` message per turn. The transcript's `cost-state` line (cumulative
  `totalCostUSD`, `modelUsage`) was written **only when the process exited**. Usage tokens are on
  every `assistant` line, but Claudio prices nothing from tokens ([cli-surfaces](../cli-surfaces.md)).
  So the daily spend cap can count an interactive chat only when its process ends.
- **Limits.** `--max-budget-usd`, `--max-turns` and `--json-schema` are print-mode only.
  `rate_limit_event` does not exist here; `StopFailure` with `error: rate_limit` reports a turn that
  already died, and `Notification quota_auto_resume_*` the CLI's own waiting.
- **Control protocol.** No `initialize`, `get_context_usage`, `mcp_set_servers`,
  `apply_flag_settings` or interrupt request. `get_usage` and the model list keep coming from the
  short-lived `-p` processes Claudio already runs per account.
- **Queued prompts.** A prompt sent while busy fires `UserPromptSubmit` at once, then is absorbed
  mid-turn: the transcript has `queue-operation` `enqueue` / `remove` (`absorbed_mid_turn`) lines and
  **no `user` line** for it.

The transcript's other line types (`queue-operation`, `ended-by-model`, `cost-state`,
`turn_duration`, `api-request-*`, …) are files the CLI writes, which the rule already allows, but
like the state-file keys in [cli-surfaces](../cli-surfaces.md#the-state-file-keys-the-overlay-reads)
they are **not documented**.

## 2. Input: bracketed paste + Enter

| Case | Result |
|---|---|
| 20 two-line prompts of growing length | 20/20 delivered, `prompt` byte-identical; Enter → UserPromptSubmit 230–445 ms |
| 2 KB, 20 KB, 5-line prompts | delivered whole, but wrapped as `<pasted_content id="…">` |
| quotes, backticks, `$`, backslashes, Unicode, emoji, JSON, `<tag>` | exact, except **tab became four spaces** |
| CRLF | delivered as LF |
| leading `#`, `@file` | delivered as typed |
| leading `!` | **no turn**: the TUI's shell mode ran it as a command |
| leading `/unknown` | **no turn** |
| C0 controls | dropped; an **ESC eats the next character** (Alt+key) unless stripped first |
| prompt pasted while busy | queued and delivered (see above) |
| first prompt pasted the moment `SessionStart` arrives | **lost twice in about 25 fresh starts** (both on sonnet or behind a start notice): the text stayed in the input. Haiku 10/10, sonnet 3/4 in the dedicated run. Writing only `\r` again after 8 s with no UserPromptSubmit recovered it (1/1); Enter on an empty input sends nothing, so the retry cannot duplicate |

Consequences:

- **Delivery is confirmed by `UserPromptSubmit`**, whose `prompt` must equal what was sent (after the
  wrapping is removed). Never block in that hook: a blocked prompt goes back into the input box, and
  the next paste is appended to it (run 1, `results/run1-input-blocked.result.json`).
- **Pasted marking changes meaning.** Over three lines or 800 characters, the person's own prompt
  reaches Claude "marked as text you pasted from somewhere else rather than typed"
  ([terminal-config](https://code.claude.com/docs/en/terminal-config#how-claude-treats-pasted-text)).
  No setting turns it off.
- Claudio must strip ESC and C0 controls, turn CRLF into LF, refuse or escape a leading `!`, and send a
  leading `/` only on purpose (slash commands are a feature of the mode).

**Start-up dialogs, without the screen:**

| Dialog | How to avoid it |
|---|---|
| Workspace trust | `projects["<path>"].hasTrustDialogAccepted: true` in the state file, **documented** ("trust it by hand", [permissions](https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust)) |
| Onboarding (theme, security notes) in a fresh config dir | `IS_DEMO=1` (documented) skips it **but turns Code Mode off**; `hasCompletedOnboarding` is undocumented. A person's real account dir has finished onboarding already |
| Chrome extension "use my browser?" | `--no-chrome` |
| Settings warning (an unknown hook event, e.g. `Interrupt` on 2.1.334) | write only events the running version knows |
| Code Mode consent ("No, start without it" is the default, so a pasted Enter answers **No**) | asked once per config dir and stored under the undocumented `codeModeCaveatsAcceptedV1`: the person answers it |
| bypassPermissions confirmation | `skipDangerousModePermissionPrompt` (documented, `--settings` allowed) |

## 3. Permissions and questions

Everything the spike met was answered from hooks, with no keystroke:

- `PermissionRequest` → `decision.behavior: allow | deny` (Bash, Write, the artifacts MCP tool, the
  inner Bash calls of a Code Mode script). `deny` with `interrupt: true` ended the turn.
- `AskUserQuestion` → PreToolUse `allow` + `updatedInput` with `answers`: the tool result was "Your
  questions have been answered: … = Blue".
- `ExitPlanMode` → PreToolUse `allow` + `updatedInput`: "User has approved your plan", and the session
  left plan mode (a `PostModelSwitch` fired with it).

Documented cases a hook **cannot** answer, so a menu would wait for a keystroke: MCP tools marked
`anthropic/requiresUserInteraction`; a sandboxed command's network request (no PermissionRequest, only
a `permission_prompt` Notification after about 6 s); held cross-session messages; and
`quota_auto_resume_stale`, which waits for Enter. MCP elicitations have an `Elicitation` hook (not
tested). A `Notification` of type `permission_prompt` or `elicitation_dialog` is the alarm that a menu
nobody answered is on screen.

A hook that loses Claudio (server restart, socket gone) prints nothing, and the CLI then **falls back
to the TUI menu**. The production hook must fail closed: deny, never silence.

## 4. Interactive-only features

| Feature | Result | What Claudio sees |
|---|---|---|
| Artifact (haiku, Max account) | published | `Artifact` (`quickstart`) then `mcp__claude-artifacts__guide` and `mcp__claude-artifacts__publish_version`, whose PermissionRequest the hook allowed; the PostToolUse `tool_response` and the transcript `tool_result` carry `"url":"https://claude.ai/artifact/…"`, enough to show a link card |
| Code Mode (haiku, `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`) | ran after the one-time consent | PreToolUse `REPL` with `tool_input.code`; one PreToolUse/PermissionRequest/PostToolUse per inner call, ids `repl_…`; the transcript writes the inner calls when the script ends, with empty result text (the hook's `tool_response` has it) |
| EndConversation (sonnet; needs the families the tool reference names) | ended after Claude's own confirmation step | no PreToolUse, no Stop; transcript `ended-by-model` and `Claude has ended this chat.`; a later prompt fires UserPromptSubmit and gets `system/informational` "Claude ended this conversation…" |
| SendUserFile | not available | needs a Remote Control client or a cloud session |

Artifacts are documented as "off by default … when you run Claude Code with `-p`", and no setting
turns them on (`enableArtifact` can only turn them off). Code Mode is documented for "an interactive
`claude` session in a terminal". So both really need this mode.

## 5. Lifecycle

- **Stop without keys.** A hook answering `continue: false` (plus `deny` on PreToolUse) ended the turn
  at the next hook boundary (PostToolBatch), 350 ms after the first tool's PostToolUse, with the
  session still usable.
  It cannot cut a running tool or a model reply in flight; only Esc does that. **SIGINT from outside
  ends the process** (exit 0, `SessionEnd` reason `other`), busy or idle; SIGTERM does too (exit 143).
  So: soft stop by hook, hard stop by signal plus `--resume`.
- **Resume.** A new process with `--resume <id> --model sonnet` reloaded the history and answered on
  sonnet. A background task the dead process started was reported stopped.
- **Model and effort.** `/model sonnet` pasted as a prompt switched the model and fired
  `PreModelSwitch` / `PostModelSwitch` (one of three tries missed the Post within 20 s). `/effort low`
  fires no hook. **Both save the value as the account's default for new sessions** in its
  `settings.json`: on a shared account that changes the person's other chats. Restarting with
  `--resume --model/--effort` has no such side effect.
- **Upgrades.** An interactive session runs the CLI's auto-updater: the first spike run **moved the
  global `~/.local/bin/claude` from 2.1.334 to 2.1.347**. `DISABLE_AUTOUPDATER=1` is required. What
  depends on the TUI is the paste (bracketed paste, Enter submits, `!` and `/` prefixes, the
  wrapping), the start-up dialogs and the queue; the rest is the hooks contract and the transcript,
  whose extra line types are undocumented.

## 6. Account terms

- [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance): "OAuth authentication
  is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise
  subscription plans and is designed to support ordinary use of Claude Code and other native
  Anthropic applications." And: "Anthropic does not permit third-party developers to offer Claude.ai
  login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan
  credentials on behalf of their users." It does not "prevent an end user from signing in to the
  unmodified Claude Code binary with their own Claude subscription, including where a platform hosts
  Claude Code". "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual
  usage of Claude Code and the Agent SDK."
- [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (effective 2025-10-08), section 3:
  you may not, "Except when you are accessing our Services via an Anthropic API Key or where we
  otherwise explicitly permit it, … access the Services through automated or non-human means, whether
  through a bot, script, or otherwise."

Uncertainty: Claudio already drives `-p` on the person's own subscription, through the person's own
sign-in, on their machine, and the docs describe `-p` and hooks as the vendor's programmatic
surfaces. Typing into the interactive TUI is not described as a programmatic surface anywhere, and
"automated or non-human means" is broad. Each prompt is still the person's own, one per message they
write, which is the strongest argument for "ordinary, individual usage". This needs the owner's
reading, not ours; automatic prompts in this mode (the flow, orchestrations) would be the weakest
case and should stay out of it.

## Rejected alternatives for input

- **Cross-session inbox socket** (documented, `CLAUDE_CODE_MESSAGING_SOCKET`): structured, but a
  message arrives as "from another session, not from you", cannot run commands or approve anything,
  and its line format is not documented. Not the person's turn.
- **Channels** (`notifications/claude/channel`): a documented MCP push into a live session, but a
  research preview behind an allowlist; a custom channel needs `--dangerously-load-development-channels`,
  which asks for confirmation in the TUI, and arrives as a `<channel>` tag. Worth re-reading when it
  leaves preview: it would replace the paste.
- **Remote Control**: Anthropic's relay, not something Claudio can drive.

## Proposed amendment to the one rule

The owner's sentence is not enough: the spike needs the Enter retry, and some dialogs need a person.
Proposed text for **CLAUDE.md**, after "no second login of our own.":

> One exception, for the interactive-session chat mode only: Claudio may write the person's own
> message into an interactive Claude Code session's terminal, as one bracketed paste followed by
> Enter (and Enter alone again when the CLI's `UserPromptSubmit` hook has not confirmed it). It never
> reads, parses or matches the terminal's output; everything it knows about the session comes from
> hooks and the files the CLI writes. Dialogs and menus are answered by the person, in the session's
> own terminal, never by Claudio. No automation (flow, orchestration, schedules) types into a
> session. [docs/decisions/interactive-session-mode.md](docs/decisions/interactive-session-mode.md)

For **CONTRIBUTING.md**, the same paragraph after the first one of "The one rule", plus one change:
"An agent that only has an interactive terminal interface is not a provider" stays true (the mode is
a second driver of a provider that has a program interface), and a new row in
[cli-surfaces](../cli-surfaces.md): *Interactive session (opt-in chat mode)* → "`claude` in a PTY with
`--settings` hooks, `--session-id`/`--resume`, `--model`, `--permission-mode`, `--no-chrome`,
`DISABLE_AUTOUPDATER=1`; the person's message as bracketed paste + Enter; state from hooks; history
from the transcript".

## Architecture sketch

- **A second driver of the Claude Code provider, chosen per chat**: `providers/claude-code/` keeps
  `stream-json`; a new `providers/claude-code/interactive/` holds the PTY driver. The contract starts
  in `packages/shared/src/types.ts`: a `ChatMode = 'stream' | 'interactive'` on the chat create
  request and the chat summary, and a capabilities object the UI reads to hide what the mode lacks
  (budget cap, structured output, context breakdown, live cost). Then
  `pnpm --filter @claudio/api openapi:schemas`.
- **PTY in the terminal host** (`packages/core/src/terminals/host/`), which already owns PTYs and keeps
  them away from `child_process`. The host drains the output into its headless screen so **the
  person** can open the session's real terminal in the terminal panel, the place for one-time dialogs
  and Esc; core code never reads that screen. Writes from core are limited to "paste message" and
  "Enter".
- **Hook bridge**: one content-addressed `--settings` file per CLI version (as guards), a small hook
  binary that talks to the server over a Unix socket in the data dir, waits for the answer
  (PermissionRequest, AskUserQuestion, ExitPlanMode go to Claudio's existing permission and question
  UI) and **denies when the socket is gone**. Hook events become chat events.
- **Transcript tailer** reusing the transcript parsing Claudio has for history, extended with
  `queue-operation`, `ended-by-model` and `cost-state`.
- **Persistence**: the hook events and derived states are an accumulating stream, so rows in SQLite
  (`packages/core/src/db.ts`, with a migration); the chat's mode is a column of the chat's row.
- **Spend**: the chat counts toward the daily cap only from `cost-state` at process end; while such a
  chat runs, the cap cannot stop it mid-way, and the UI must say so. No interactive chats in the flow,
  orchestrations or the OpenAI-compatible API.
- **Stop**: soft stop through the hook answer `continue: false`; hard stop by SIGTERM and a resume.
  From 2.1.335 the `Interrupt` hook reports both.

## Risks

1. Terms: automation of an interactive session on a subscription login is not explicitly permitted.
2. The paste is a TUI detail with no contract: prefixes, wrapping, queue and the start race can
   change in any release, and nothing can detect it without reading the screen except the
   UserPromptSubmit check (which does detect it: a mismatch or a timeout is a hard failure to show).
3. Undocumented transcript lines and state keys (`ended-by-model`, `queue-operation`, `cost-state`,
   `codeModeCaveatsAcceptedV1`, `hasCompletedOnboarding`).
4. Spend control is weaker: no budget per run, cost known at exit only.
5. A dead hook bridge turns into an unanswered menu unless the hook fails closed.
6. `/model` and `/effort` typed in the session rewrite the account's defaults.
7. Code Mode is experimental and "may change or be removed in any release".

## Recommendation

**Conditional go**, for a narrow, opt-in mode of the person's own chats, after the owner (a) accepts
the amendment above, including the Enter retry and "dialogs belong to the person", and (b) reads the
terms question as acceptable for one-prompt-per-message use. **No-go** for any automated use (flow,
orchestrations, schedules, the `/v1` API).

Next steps:

1. Owner decision on the amendment wording and the terms reading.
2. Re-measure on 2.1.335+ (the `Interrupt` hook) and record the CLI version the mode requires.
3. A second spike inside Claudio's terminal host: the hook bridge with fail-closed denial, the
   person answering Code Mode's consent in the terminal panel, a server restart while a
   PermissionRequest is pending.
4. Then a plan in `docs/plans/` with the shared types change, the driver, the UI capabilities and
   the cli-surfaces row.

## Incidents during the spike

- The first run, before `DISABLE_AUTOUPDATER=1`, auto-updated the machine's CLI to 2.1.347. The
  `~/.local/bin/claude` link was set back to 2.1.334; the 2.1.347 binary is still in
  `~/.local/share/claude/versions/`.
- One run copied `~/.claude/.credentials.json`, whose token had expired three days earlier; the CLI
  refreshed it inside the scratch dir, so the default account's refresh token may have been rotated
  and `~/.claude` may need a new sign-in (Accounts → sign in again). The other runs used an account
  whose token was valid for hours. The scratch dir was deleted at the end.
- The spike ran under a Claude Code session, whose `CLAUDE_CODE_CHILD_SESSION` marker turns transcript
  saving off in the child; the driver strips inherited `CLAUDE*` variables. Claudio's own driver does
  not strip that marker today, which matters if Claudio is ever started from inside a Claude session.

## Related

[[cli-surfaces.md]] · [[providers.md]] · [[guards.md]] · [[terminal.md]] ·
[[plans/survive-restarts.md]] · [[reports/interactive-session/README.md]] ·
[[decisions/get-usage-control-request.md]]
