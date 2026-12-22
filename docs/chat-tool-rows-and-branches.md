---
created_at: 2026-10-16T14:00:00Z
updated_at: 2026-12-22T15:00:00Z
tags:
    - chat
    - transcript
    - tool-calls
    - media
    - subagents
    - background-tasks
    - design-system
    - claudio
---
# Tool rows that read as what happened, and what is running at a glance

Two things on the chat page. An opened tool call shows what it did (a diff, a file with line numbers,
a command and its output) instead of its input as JSON and its result as a wall of text. And a thin
strip above the composer says which subagents, background commands and workflows are running right
now, what each subagent is doing, and a card under the step that launched each one keeps the record.
The plan, with the design the owner settled before any code, is
[plans/tool-rows-and-live-branches.md](plans/tool-rows-and-live-branches.md); this is the feature as
built. The rules of the screens are in [design-system.md](design-system.md#tool-rows-and-live-branches).

## The one rule

Everything is read from what the Claude Code CLI already ships for programs:

- `tool_use_result` on the `user` events of its stream-json, and `toolUseResult` on the lines of its
  transcript file;
- the sidechain `assistant`/`user` events it streams with `parent_tool_use_id`;
- its `task_started`, `task_updated`, `task_progress`, `task_notification` and
  `background_tasks_changed` system events, folded by `packages/core/src/providers/claude-code/branches.ts`.

No second process, no scraping, no new flag.

## What a reader sees

**The folded row is unchanged**: the tool's icon, its name in mono, a hint, "failed" when it failed,
and the rail coloured by outcome. Only the opened body changed, and nothing opens by itself.

**The strip** is one line between the conversation and the composer, drawn only while a branch runs
or ended less than 5 s ago. Folded (the default), it reads like
`⠋ 2 agents · 1 background task    Explore · reading packages/core/src/chats.ts · 0:42   ⌄`:
the braille spinner, the count per kind (only kinds that are not zero), and the newest activity in
mono. Opened, one row per branch: its state, its kind as a badge, its description, the subagent's own
activity and its clock. A row is a button that opens the branch's panel. A branch a subagent launched
sits under it, indented. A finished row shows its icon and word ("done", "failed", "stopped") for 5 s
and leaves. On a phone the bar is 44 px and the list is a `Sheet` titled "En marcha" / "Running now".

**The cards** (`.chat-launch`) sit under the step whose call started a branch: `.is-agent`,
`.is-task`, `.is-workflow`. A running card carries the live rail; no card takes a gradient, the
workflow card included. A card stays after its branch ended, with its final word and duration: it is
the conversation's record. A subagent that is running reads its own activity in the strip, the
inspector's Branches card and the subagent panel's status line.

**What a subagent's card says of the agent.** Its secondary line reads `type · model · effort`, then
what it is doing and its clock. Only what the CLI reports for programs is shown, never a guess:

| Fact | Where it comes from | When it is missing |
| --- | --- | --- |
| Model | the model on the subagent's own assistant messages (its sidechain in the stream, its first reply in its own transcript on disk); until it has written one, the `model` its launching `Agent`/`Task` call named (`ChatSubagent.model`) | an agent that inherited the choice and has not replied yet shows no model, because "inherit" is not a model |
| Effort | the `effort` its launching call named (`ChatSubagent.effort`); the CLI reports none of its own for an agent | no word: an agent that was not given one runs on whatever the model's default is, which nothing reports |

The model is named the way the app names models elsewhere: the CLI's own name from its model list
("Sonnet"), matched on the alias, the id it resolves to or any id it was reported under (the
`default` row is not a name); a model the list does not name is drawn as the id it is, in mono. The
effort is the word of the effort picker ("Medium", "Medio"), with "Effort" read out before it. The
subagent's panel lists both in its facts. A workflow's own card shows neither: its agents report a
model in their progress, which its panel shows, and no effort.

On a card wide enough the facts are one line, and only two of its parts give way, in this order: what
the agent is doing, down to its floor (`--launch-doing-floor`, 12ch: the separator, the verb and a few
characters of its target), then the model, down to its own (none for a name; for a long unnamed id,
cut **in the middle** by `MiddleCut`, 10 mono characters: its last eight, the ellipsis and one of its
start). The type beside a model, the effort and the clock never give way (`flex: none`). The identity
is not a box of its own there (`.chat-launch-ident` is `display: contents`): the model and the activity
grow on the same line: the model from its floor (`flex: 1000 1 0`), the activity from its floor (its
`width`, inside `.chat-launch-tail`, the one item that holds the activity and the clock), each to its
text at most (`max-width: max-content`), the model with a thousand times the weight, so the room goes
to the model first and the activity is the part left short. A short activity leaves no empty room
behind it. Where even the two floors do not fit beside the parts that never give way, the line wraps
(`flex-wrap: wrap`) instead of clipping one, and it wraps before the tail: what the agent is stays on
the first line, what it is doing and the clock go to the second together, which starts with the
activity's separator. The clock is never alone on a line.

Two earlier layouts failed in ways this one rules out, and both were found by measuring: a share of the
shortfall split by flex weight cut the model by a fifth of a pixel while the activity still had room,
and left the activity at no width beside a long id; a cap on the identity as a whole (the line minus
the activity's floor and the clock's room) clipped the effort with no ellipsis between the wide and the
narrow layout. Without an activity (a finished agent, a task's command) the model, or a task's command
alone, is what gives way. The clock is a box of its own (`.chat-launch-clockbox`), and each separator
belongs to the part that follows it, so none is left at the end of a line. A sweep of the window from
300 to 1440 px in 20 px steps, with the detail panel open and closed and in both themes, holds all of
this for six cards (a short name, a long unnamed id, a long target, both, `general-purpose` with
"Extra high" and a long id, and a command).

Every part that can be cut carries its full text as a `title` while it is cut (`FullText`; the id's
start carries it for the id), which `ui-invariants` and `overflow` seed with a long id to hold
(invariant I3). Whether a part is cut is read from its unrounded widths (the span of its text's
rectangles against its box, text for screen readers only left out), not only from `scrollWidth` and
`clientWidth`, which are whole pixels and read a box 0.2 px short of its text as fitting while the
browser already draws the ellipsis.

A card narrower than 30 rem (a container query on the card, so the open side panel counts) gives the
state a row of its own, from under the mark to the card's edge, and makes the facts two lines: the
identity first, a box again, wrapping at its facts' edges with no separators (a long id stays on the
type's line, cut in the middle to the room left there), then the activity and the clock, whose target
is the part cut by an ellipsis. A card with no activity (a background command) keeps its clock on the
identity's line rather than on a line of its own.

## The lenses

`lensOf(name, input)` in `packages/chat-ui/src/lib/tool-lens.ts` picks the lens from the tool's name
(and, for an `Agent` call, from its `subagent_type`);
`components/ToolBody.tsx` draws it. Every lens has the same frame: one or two zones headed by a mono
section label ("Call" / "Result", or "Change"), and a `Raw` / `Readable` toggle that swaps to the JSON
of the input and the raw text of the result.

| Tool | Call zone | Result zone |
|---|---|---|
| `Bash` | the command as shell code; `timeout` and "in the background" as a note in the UI font | stdout as a terminal block; stderr under it as "Errors"; a warn tag "interrupted"; a backgrounded call reads "Launched in the background" |
| `Monitor` | the command (or the socket URL of `ws`) as `Bash`'s, with `timeout_ms` and "in the background" | "Launched in the background": its output comes back as task notices |
| `Read`, `NotebookRead` | none (the hint carries the path) | numbered, highlighted code from `startLine`, the `N\t` / `N→` prefixes stripped; 120 lines, then "Show all" |
| `Edit`, `MultiEdit`, `Write`, `NotebookEdit` | the unified diff the CLI recorded, through the app's diff slot (zone "Change") | the error text when the call failed |
| `Grep`, `Glob` | the pattern and the options that were set | files mode a list of relative paths, content mode the matching lines, count mode "N matches" |
| `WebFetch` | URL and prompt | the answer as Markdown, with status and bytes when the detail has them |
| `Agent` with `subagent_type: "web-fetch"` | the first URL of its task, and the task | the subagent's report as Markdown, without the CLI's bookkeeping; the row's hint is the host and its icon the globe |
| `ToolSearch` | none (the hint names the tools a `select:` asked for, or the keyword query) | "Loaded tools": each tool by name, from the `matches` the CLI recorded, else from the result's lines |
| `ReportFindings` | "Findings": per finding `file:line` in mono (relative to the chat), its category and verdict as muted words and its outcome as a tag ("fixed" in ok), the summary and, quieter, the failure scenario; the hint counts them | the raw toggle only |
| `PushNotification` | "Notification": the message, and "Claudio passes it on to you as a notification" | none: the CLI's answer about its own channels ("Remote Control inactive") is in Raw |
| `WebSearch` | the query | the answer as Markdown |
| `Agent`, `Task` | kind and model as tags, "in the background", the prompt behind a closed fold | the report as Markdown; a background one "Launched in the background" |
| `TodoWrite`, `Task*` planning tools | a checklist, one row per item with its status word | the raw toggle only |
| everything else, `mcp__*` included | the input as a field list, two levels deep | the text read for what it is: a JSON tree, Markdown, or preformatted text, capped at 6 000 characters |

Details that are not obvious from the table:

- Paths are shown relative to the chat's folder (`useRiskContext().cwd`).
- An `Edit` with no recorded patch (a transcript older than the CLI field) falls back to the generic
  lens rather than a diff guessed in the browser.
- A failed call keeps its Call zone and shows the error as the Result.
- A Read draws its own numbered code. Line numbers come from a CSS counter (`.call-lines`), so copying
  the text leaves them out.
- The diff slot (`slots.Diff` in `packages/chat-ui/src/lib/context.tsx`) is provided by
  `apps/web/src/components/changes/DiffSlot.tsx` over `DiffView`: unified, `trimEdges`, wrapped on a
  phone, held to 360 px with "Show all". The chat package never imports the comparator.
- The sentence "This tool result is internal metadata…" of an `Agent` result is never shown.
- A `ToolSearch` result is a list of `tool_reference` blocks; `normalizeMessage` reads each as its
  `tool_name`, so search, export and the row all say which tools were loaded. A transcript read before
  that said `[tool_reference]`, which the lens leaves out.
- The CLI tools of 2.1.334 these rows cover, and why, are in
  [plans/cli-tools-audit.md](plans/cli-tools-audit.md).

## Images and PDFs a tool gave back

A `Read` of a screenshot, a PDF, or the picture an MCP server answers with is shown in the result of
its row: a thumbnail per image, in the fixed box attachments have (240 × 180, so nothing moves when it
loads), and a chip with name and size per PDF. Either opens the viewer attachments use, which holds
**every image and PDF of the step**, an arrow away from each other. The text that came with them goes
under them, read as any other result's. This holds for every tool, whatever its lens: `ToolBody` draws
the lens's Call zone and then `MediaResult`. The name is the file's, when the call's input or the CLI's
detail names one; several in one call are numbered.

**What the CLI records** (checked with 2.1.353, on its stream and in its transcript):

| Call | Content of the `tool_result` |
|---|---|
| `Read` of an image | one `image` block, `source: { type: "base64", media_type, data }` |
| `Read` of a PDF | a line of text ("PDF file read: …") and one `document` block, `application/pdf` |
| `Read` of a PDF with `pages` | a line of text ("PDF pages extracted: …") and one `image/jpeg` block per page |
| An MCP tool | its own blocks in order, text and `image` mixed |

The CLI repeats the bytes in `toolUseResult`, which is not read for them. No separate meta line carries
a PDF in that version, nor in any transcript looked at (2.1.314 to 2.1.353).

**The transcript JSON never carries the bytes.** `normalizeMessage` gives the block
`media: [{ index, mediaType, sizeBytes }]` (`ToolResultMedia`), `index` being the item's place in the
result's content, and leaves the item out of `content`. `tool_reference` items are not media and still
read as the tool's name; an image given by URL has no bytes to serve and keeps its `[image]` tag.
`toolMediaSource` is the one reading of the block's shape, for what announces the media and for what
serves it. The Markdown export says them in words (`[image: image/png, 256 KB]`), search looks at the
text only, and Claudio's MCP server hands an agent the `media` list.

**The bytes** come from `GET /chats/:id/media/:toolUseId/:index`, with `?agent=` (and `&workflow=`) for
a subagent's transcript:

- `SessionStore.toolMedia` asks the index that pages the transcript (`EntryIndex.mediaRange`) which
  line holds the call's media, reads that line and decodes that item. A transcript is parsed once, when
  it is first opened, and from there only what it grew; an image never costs another pass over it.
- PNG, JPEG, GIF, WebP and PDF are served, inline, with `nosniff` and a private, immutable cache. The
  type is whatever the tool said, so anything else (an SVG can carry a script) is a `404`, and the row
  names it with "can't be shown here".
- It is read by whoever reads the chat. An `<img>` sends no header, so it takes `?token=`
  ([securing.md](securing.md)). Another of the person's devices reading it is in that device's audit.
- The stream announces a result before the CLI has written its line, so a chat with a live process is
  given up to 2 s to write it.

**On another device.** Through the gateway the route is the other device's own. From a copy of a device
that is off, `GET /me/device-copies/:device/chats/:id/media/:toolUseId/:index` reads the same item from
the copied transcript, which holds it whole, so nothing extra is copied. A PDF is fetched by the viewer
and framed as a blob, since the gateway answers with `Content-Security-Policy: sandbox`, under which
a browser's PDF viewer may refuse to run.

**When the bytes do not come** (a deleted transcript, a device that went off) the thumbnail's box says
"This image can't be loaded", and the viewer says so of a file.

Known gaps: the browser's own PDF toolbar names the blob, not the file (the viewer's bar and its
download carry the name); a relay refuses answers over 4 MiB, so a larger PDF is not shown while the other device is
reached through one; "Open in a new tab" on a PDF of another device meets the sandbox above, where the
download does not; an image on a chat of a provider other than Claude Code, whose store keeps no bytes, is
named and not shown.

## The rules of the strip

`packages/chat-ui/src/lib/chat-branches.ts` is a pure model (the unit tests are in
`packages/chat-ui/test/chat-branches.test.ts`):

- **Shown**: a branch that is running, or ended less than `BRANCH_GRACE_MS` (5 000 ms) ago, oldest
  first so rows do not jump.
- **Nesting**: a task a subagent launched sits under it; once that subagent has left, it stands alone.
- **The bar** counts the running agents, tasks and workflows and shows the newest subagent activity,
  else the newest branch's description and clock.
- **Matching a step's calls to its branches** (`branchesOfStep`): an `Agent` call by
  `detail.agentId`, or by its call id while the subagent still carries it; a background `Bash` by
  `detail.backgroundTaskId`, or by its command when only one task fits; a workflow by time. The
  description fallback is used only where no id was recorded.
- **Storage**: the fold is remembered under `claudio-chat-branches` in `localStorage` (`'open'` or
  `'closed'`, default closed). A phone's `Sheet` is not remembered. With nothing to show the strip is
  not in the DOM.
- **Screen readers**: the bar is `role="status"`, announced at most once every 5 s; the list is
  labelled "Running now".

## The protocol fields read

- `ToolResultDetail` (`packages/shared/src/types.ts`) rides on `tool_result.detail`. `toolResultDetail`
  in `packages/shared/src/normalize.ts` decides its kind from the **shape** of the CLI's object:
  `file` (Read), `patch` (Edit/Write, as unified text through `packages/shared/src/patch.ts`),
  `command` (stdout/stderr/interrupted/`backgroundTaskId`), `matches` (Grep/Glob), `fetch`,
  `agent` (`agentId`, background, model) and `data` for any other object under 8 000 characters. It
  is carried by `GET /chats/:id`, the `message` events, the subagent endpoint and the JSON export, and
  read in `partsOf` (`chat-steps.ts`) as `StepCall.result.detail`. The result text stays the record.
- `ToolResultMedia` rides on `tool_result.media`: see [Images and PDFs a tool gave back](#images-and-pdfs-a-tool-gave-back).
- `ChatSubagent.activity` and the `subagent.activity` event. Core keeps one `ChatActivityTracker`
  per running sidechain, keyed by the launching call's id (`live-chat.ts`, `chat-fold.ts`); a
  `tool_result` of the launching call or the agent's `task_notification` clears it. The publisher
  (`event-sources.ts`) emits at most one event per subagent per second and never repeats an unchanged
  activity. A subagent's activity comes from its calls only, since the stream drops its text deltas.
- On the web, `patchSubagentActivity` (`apps/web/src/lib/events.ts`) writes the activity into both
  chat-detail caches and the subagents lists, matching by call id or agent id, and refetches nothing.

## Whether it is still going on

One fact decides it: `Chat.alive`, true while a process holds the chat (an execution of Claudio's, or
a terminal's or another program's), computed in `chat-service.ts` from the same sources the branch
reader uses. A branch is running only in a chat that is alive.

- **Core settles what nothing holds.** `toChildren(facts, id, settleAt)` (`chat-branches.ts`) turns every
  `running` child of a chat that is not alive into `stopped` with an `endedAt` (the last execution's
  end, else the session's last write). A workflow's agent that never reported is clamped to its
  workflow's status. Every producer goes through it: the chat, the lists, and the subagent panel
  (`agentTranscript` takes its status from the same branch facts, so the panel and the strip agree).
- **The disk fold** counts a foreground `Agent` call's own result (`toolUseResult.status` is
  `completed`) as the agent's stop; a background launch (`async_launched`) is ended by its
  notification. A task stopped because its session ended gets the session's last write as `endedAt`,
  so clocks stop.
- **The stream** closes a foreground agent at the end of a turn (`endForeground`), as `trace()` closes
  open calls; a process that ends marks what it took down `stopped`, the word screens use.
- **A workflow** is running only with a matching active run on the stream (`mergeLiveWorkflows`).
- **A terminal session that lets go** writes no file, so `SessionsWatcher` also compares who holds
  which session every few seconds while someone follows the feed, and emits `sessions.changed`.
- **The client** asks `packages/chat-ui/src/lib/liveness.ts`: `chatAlive`, `branchLive`,
  `effectiveBranch` (a running branch of a chat nothing holds reads stopped), `workflowAgentLive`,
  `chatBusy` (for lists and the shell) and `openCallInTurn` (the call in flight, looking only after
  the last message a person sent). The strip, the cards and the polling intervals read through it.

## Resumed agents and runs

A background agent that finished can be resumed: the parent calls `SendMessage` with the agent's id
(the call's result says `resumedAgentId`), and the agent works again under the **same id**. The CLI
announces it with a new `task_started` whose `tool_use_id` is the `SendMessage` call's, not the
`Agent` call's, and ends it with a `task_notification` for the same task id. An agent is therefore
looked up by its id first and by its launching call second; the old order (call id only) recorded the
resume as a second agent that nothing could end, and the chat read "working" for ever.

- **One record, several runs.** `SubagentInfo.runs` / `ChatSubagent.runs` / `AgentTranscript.runs`
  (`ChatBranchRun`: `startedAt`, `endedAt`) list every stretch the agent worked, oldest first. A
  resume reopens the record (running, `endedAt: null`) and appends a run; an end closes only the open
  run, and a repeated notification does not move a finished end. `startedAt` stays the first launch.
- **The disk fold** reads the same thing: `toolUseResult.resumedAgentId` is a resume, every
  notification and a foreground agent's own result is a stop (`stopLog`), and `agentRuns` pairs them
  (a run whose notification was lost ends where the next begins). A transcript written after the last
  stop with no resume on record still reads as running, on a new run.
- **One clock** (`runsElapsedMs`, `packages/shared/src/branch-runs.ts`): while the agent runs, the
  current run's elapsed time; once it ended, the active time over all its runs. The wait between
  runs never counts. The strip, the cards, the chat side panel and the subagent panel all use it. The
  panel also shows the first start ("Started") and, when there is more than one, "N runs".
  A chat nothing holds closes the open run with the chat, so the clock stops.
- **One child per id.** `toChildren` keeps one record per agent id (the one that saw more runs, then
  the older), so a duplicate can never shadow the agent it repeats.
- **A notification may name several tasks.** After a session restart the CLI reports what the old
  process left behind in one block listing several `<task-id>` tags, among them
  `__orphan_summary__:shell`, which is a marker and not a task. Every real id is stopped by it.
- **An agent can be waiting on its own background work.** A background agent may end its turn while
  a background command it started (a Bash with `run_in_background` polling GitHub, say) still runs.
  The CLI then notifies the parent with `<status>completed</status>`, a summary `Agent "…" is
  waiting on its own background work` and a note that the agent "may resume on its own when that
  work completes or reports, and the same task-id notifies again if it does; the result below may be
  interim". When that work reports, the agent resumes under the same task id and notifies again;
  the last notification says `Agent "…" finished`.
  - **What the stream gives.** The `task_notification` system event carries `task_id`,
    `tool_use_id`, `status`, `summary`, `output_file` and `usage`; no field says "interim", and the
    recordings under `packages/core/test/fixtures/recordings` carry no `note`. The `note` exists in
    the `<task-notification>` text the parent's transcript keeps. So the case is recognised from
    words, in one place (`isWaitingOnBackground`, `packages/shared/src/branch-runs.ts`): the summary
    saying it is waiting on its own background work, or the note saying it stopped with work of its
    own still running. If the CLI changes those words, the agent reads as done again (the old
    behaviour), never as working. Nothing was captured of the event that starts the self-resume, so
    it is assumed to be a `task_started` for the same task id, as a `SendMessage` resume is.
  - **The `waiting` state.** `SubagentInfo.status` / `ChatSubagent.status` /
    `AgentTranscript.status` gain `waiting` (`ChatAgentStatus`; tasks and workflows do not have
    it). Its current run closes at the notification, so the clock stops, but `endedAt` stays null:
    it is not over. A `task_started` for the same id reopens it on a new run; a later `completed`
    notification that is not itself a waiting one ends it, and a stopped or failed one ends it as
    usual. A chat nothing holds settles it to `stopped`, as it does a running agent: its background
    work went with the process.
  - **Disk.** A `<task-notification>` that is a waiting one is a stop with `waiting` set. With no
    later write the agent reads `waiting` (`stopped` in a session nothing holds); an agent that
    wrote after the stop reads running, as before. A self-resume leaves no marker on disk, so a stop
    that follows a waiting stop begins a run at that previous stop (the wait counts in a run read
    from disk, which the live path does not know to avoid either).
  - **Where it shows.** The strip keeps the row (no grace period, no spinner, no clock ticking)
    with the word "Waiting" in the `idle` tone and a pause icon, the same state word and colour
    `common:status.waiting` has; nothing live moves. The header count line does not count it as
    working: it gets its own part, "1 agent waiting for its background task", and with nothing
    running the bar carries the pause icon instead of the spinner. The subagent panel says "Waiting
    for its background task; it resumes when that reports." under the facts. The open items of a
    chat count a waiting background agent as pending work, and no `subagent.ended` event is emitted
    for it.
- **Stopped is not failed.** `stopped` and `killed` map to the `stopped` state (warn); only `failed`
  is failed (bad).

## Copy

Strings are under `transcript.call.*` (the lenses) and `branches.*` (the strip and cards) in
`packages/chat-ui/src/locales/{en,es}/chat.json`. The transcript's old `launch.*` keys became
`branches.*`. `showAll`, `matches` and `items` take `_one` / `_other` forms.

## Steps on a timeline

The steps view ([chat-steps.md](chat-steps.md)) draws a step as a piece beside a one-line title in
place of today's step header, and opens onto the tool rows described here, unchanged. The strip's
braille spinner and the lead of each row of its opened list become the piece of the branch. The
setting "Agent's work" (List) brings back the transcript as this page describes it. The Activity tab
lists the turn's exact commands.

## Related

[[chat-steps.md]] · [[plans/tool-rows-and-live-branches.md]] · [[design-system.md]] · [[plans/chat-experience.md]] ·
[[context-control.md]] · [[chat-delivery.md]] · [[providers.md]] · [[status.md]]
