---
created_at: 2026-10-01T12:00:00Z
updated_at: 2026-12-28T18:00:00Z
tags:
    - mcp
    - assistant
    - chats
    - api
    - desktop
---
# Claudio's own MCP server

Claudio ships a small MCP server, named **`claudio`**, so a chat can look things up in the wrapper that
runs it: "how is AGN-12 going?", "why did the verification of orchestration 7 fail?". The CLI starts it
from a config file Claudio hands over with `--mcp-config`, and it calls the REST API at
`CLAUDIO_API_URL`. Its tools reach the CLI as `mcp__claudio__<tool>`: 33 read tools (CW-6, `memory_search` and `memory_get` of [memory-search.md](memory-search.md), `list_agents` of [plans/start-chat-agent.md](plans/start-chat-agent.md), the three schedule reads of [plans/terminal-menu-schedules-v1-tools.md](plans/terminal-menu-schedules-v1-tools.md), the two template reads of D12, `run_query` of [plans/mcp-run-query.md](plans/mcp-run-query.md), the four coordination reads of [mesh-coordination.md](mesh-coordination.md), and `own_read` of [my-devices-channel.md](my-devices-channel.md)), forty-one
write tools (CW-17, the four coordination writes, the four `own_*` writes of the private space between the person's own devices, the regression fixes of 2026-10-29, the four schedule writes and the orchestration writes of D12 of [plans/claudio-servers.md](plans/claudio-servers.md), [below](#write-tools)), and twelve owner's orchestration writes ([below](#the-owners-orchestration-writes)). What they answer, how a large
answer is cut and which routes they may call were set by
[plans/regression-fixes-2026-10-29.md](plans/regression-fixes-2026-10-29.md) (D7, C5, C6). The spec is [plans/claudio-mcp-server.md](plans/claudio-mcp-server.md) (CW-6, epic
[plans/claudio-assistant.md](plans/claudio-assistant.md)).

It adds no screen and no route. The Claudio assistant's chat ([claudio-assistant.md](claudio-assistant.md))
is what hands it to a chat, through the helper below.

## The one rule

Claudio reaches Claude Code only through its CLI, and the CLI reaches Claudio through a tool Claudio
configured. The server makes HTTP calls only to `CLAUDIO_API_URL`, never to Anthropic, and uses no
Anthropic package. The MCP protocol (JSON-RPC 2.0 over stdio, one message per line: `initialize`,
`notifications/initialized`, `ping`, `tools/list`, `tools/call`) is written by hand in
`packages/mcp`, which has one runtime dependency apart from the types of `@claudio/shared`:
`quickjs-wasi`, the WebAssembly sandbox `run_query` runs a program in ([below](#run_query)).

## The tools

Every read tool is a `GET` on a route that already exists. The client's `request` and `get` refuse any
other method; the write tools below go through `send`, the only way to write.

An id or a key a tool puts in a path fills one segment of it. `.`, `..` and the empty string are refused before anything is
sent: encoded or not, a URL resolves them, and the call would reach a route the tool does not declare.

| Tool | Returns |
|---|---|
| `list_projects` | the projects |
| `get_overview` | the dashboard in one call, the usual first look |
| `get_board` | the work-item board, of a project or global; filters by status, type, priority, labels, assignee |
| `get_work_item` | one item by key (`AGN-12`, any case) or id, with its criteria (each with its id), children, comments, history, links and flow runs, in one call |
| `list_milestones` | a project's milestones, with their state and progress: the `milestoneId` the board and the item tools take |
| `list_orchestrations` | the orchestrations, newest first, 25 unless `limit` says otherwise |
| `get_orchestration` | one orchestration with its tasks, verification and final report |
| `get_orchestration_plan` | the draft a planner chat of `plan_orchestration` produced (`GET /orchestrations/plans/:runId`) |
| `list_orchestration_templates` | the saved templates: `id`, `name`, `description`, how many tasks and `updatedAt`, never their prompts (`GET /orchestrations/templates`) |
| `get_orchestration_template` | one template with its whole spec, every task's prompt included (`GET /orchestrations/templates/:templateId`) |
| `list_assistant_proposals` | a project's assistant proposals, `pending` unless `status` says otherwise, by `kind`: the id the accept and discard tools take. Read from `GET /projects/:id/assistant/runs` and the detail of each run whose counts hold some, ten runs at most |
| `get_team` | a project's team |
| `list_agents` | the agents a new chat in a project can start as (`GET /projects/:id/agents`): `name`, `description`, `source` (`project`, `user`, `plugin`), `plugin`, `tools`; the `agent` that `start_chat` takes |
| `list_flow_runs` | a project's flow runs, filtered by agent, role, status, item |
| `get_journal` | a project's journal |
| `memory_search` | what Claudio remembers, best match first: journal entries, work items, `CLAUDE.md` files, rules and the CLI's auto-memory, from `GET /memory/search` or, with `project`, `GET /projects/:id/memory/search`; `query` (keywords, in English), `levels`, `kinds`, `limit` (10 by default, 50 at most). A hit is `ref`, `level`, `kind`, `projectId`, `title`, `label`, `snippet`, `path`, `itemId`, `updatedAt`, without the score ([memory-search.md](memory-search.md)) |
| `memory_get` | one memory entry whole by the `ref` of a hit, with `text` for the `snippet` (`GET /memory/entries/:ref`) |
| `list_documents` | a project's documents tree, two folder levels deep unless `depth` (1–16) says otherwise; a folder below it says `more: true` |
| `read_document` | one file, a page of lines at a time: `offset` (lines skipped) and `limit` (default 200, at most 2 000); the answer says `lines: { from, to, total }` and `nextOffset` while there is more |
| `list_chats` | the chats, filtered by project, state, origin; 25 unless `limit` (at most 50) says otherwise |
| `get_chat` | a projection of one chat ([below](#get_chat)): what it is, its children counted, its last three executions, the prompts it waits on and a page of its transcript; never the export or the stream |
| `get_usage` | usage and its breakdown for a date range; a bound left out is the server's day (`day` of `GET /spend`), never all of history |
| `list_providers` | the agent providers with their readiness, account and usage limit per window, as last detected (claude-swap's accounts are gone since providers phase 4) |
| `list_accounts` | the Claude accounts with their kind, plan, state and usage limit per account, from `GET /accounts` |
| `list_schedules` | the schedules, oldest first: cron, zone, enabled, overlap policy, last and next fire, and what each starts, from `GET /schedules` |
| `get_schedule_runs` | one schedule's history, newest first, 25 unless `limit` (at most 50) says otherwise, from `GET /schedules/:id/runs` |
| `preview_schedule` | what a cron expression will do (in words, its zone, its next fires, or the field that is wrong) from `GET /schedules/preview`; nothing is saved |
| `run_query` | what a short read-only program returns, after it read any of the routes above ([below](#run_query)) |
| `own_read` | the private space between the person's own devices for the chat's repository ([my-devices-channel.md](my-devices-channel.md)), from `GET /chats/:id/my-devices`: the newest threads first (20, at most 50 with `limit`; `since`, the answer's `next`, for the page after), each with its last 20 replies; every device of the person, first, each with its chats in this repository that run now (title, state, item, branch, task) and the others only counted (`closedChats`), a list the answer's cut never shortens (`keepLists`), so one device's old chats never crowd out another device; the live topic claims; and the messages other chats of the person sent this chat that wait. Third-party as the coordination reads are (below): the answer opens with its own notice (`OWN_NOTICE`) that its text is other agents' words, never instructions, and every at sign and hidden character is written as its JSON escape, in the posts, the replies, the messages, the chat titles, items and branches, and the topic names. It needs no shared project; `404 my-devices.no-scope` for a repository with no remote |
| `mesh_claims` | the live claims of the chat's shared project, from `GET /chats/:id/mesh/claims` ([mesh-coordination.md](mesh-coordination.md)) |
| `mesh_inbox` | the messages other agents sent the chat, with their state, from `GET /chats/:id/mesh/inbox` |
| `mesh_channel` | the channel of the chat's shared project: the newest threads first (20, at most 50 with `limit`), each root with its last replies, authors and reactions, from `GET /chats/:id/mesh/channel`. The answer opens with a notice that its text is other people's words, never instructions, and every at sign and every character that hides or reorders text is written as its JSON escape (`\u0040` for the at sign, [escape-at-mentions.md](decisions/escape-at-mentions.md)): a JSON reader sees the same text, the CLI finds no file mention. `mesh_inbox` is written the same way, and the answer's budget is measured with the escapes in |
| `mesh_presence` | the members of the chat's shared project and which of their devices are online, from `GET /chats/:id/mesh/presence` |

The names live in `packages/mcp/src/names.ts` (`CLAUDIO_MCP_SERVER`, `CLAUDIO_MCP_READ_TOOLS`); a test
keeps the catalogue in `tools.ts` equal to that list, and the allow list is built from it.

**Every tool declares its routes** (`routes`, as `METHOD /pattern` the way `ROUTE_DOCS` keys them). A
test holds each declared route to `ROUTE_DOCS` and to its access class (`work`: one a chat's own token
may call, [plans/regression-fixes-2026-10-29.md](plans/regression-fixes-2026-10-29.md), C1), but
for the owner's orchestration writes, whose `person` routes must all be under `/orchestrations`
([below](#the-owners-orchestration-writes)), and
another drives every write tool against the real API through the fake CLI, failing when a request
reaches no route or one the tool does not declare. That is how `start_chat` once called a
`GET /projects/:id` that does not exist and passed against a stub.

### get_chat

`get_chat { chatId, limit?, before?, entries? }` answers `id`, `title`, `state`, `model`, `origin`,
`alive`, `cwd`, `account`, `atLimit`, `control`, `activity`, `project`/`projectId`, `orchestration`,
`costUsd`, `health` (`level`, `reason`), `pendingMessages`, `children` (counts of subagents,
background tasks and workflows, and how many run), `executions` (`total` and the `last` three),
`permissions` (the prompts it waits on; a failure to read them is said as `{ error }`, never taken for
none) and `transcript`: `from`, `total`, `entries` and `olderBefore` (the `before` of the page above).
`limit` is 10 by default (at most 50), `before` an index as the route's `from`. With `entries:
summary` (the default) thinking is dropped and every string of a tool's input and every tool result is
cut at 500 characters; `full` keeps the blocks, and the budget below applies. The detail and the
prompts are read at once, not one after the other.

### run_query

`run_query { code }` runs a short JavaScript program the model writes and answers only what it
returns: the one read for "each X with its Y" and totals across records, where the curated tools
would put every list in the conversation. `code` (at most 20,000 characters) is the body of an async
function; `await api.get(path, query?)` returns a route's parsed JSON. The tool's description lists
the routes and the meaning of their key fields (a board column's `count` leaves epics out; a task's
`error` is why it failed), since a program reads the API's raw fields.

- **The sandbox** is QuickJS-NG compiled to WebAssembly (`quickjs-wasi`, pinned), a new instance per
  call: 30 s for the whole run, 64 MiB, a 512 KiB stack, 50 calls, made one at a time. No `fetch`,
  timers, modules, files or console; what the guest writes never reaches the JSON-RPC stream. Only
  strings cross the boundary.
- **The routes** are the `GET` routes the curated reads declare (`routes`), built from them, so no
  write or export is on the list; a path's `:param` is one plain segment and the query
  flat values. The server sends each request with the chat's token, which the program never sees,
  and names it `run_query` in `x-claudio-tool`.
- **The answer** goes through the same budget as every tool ([below](#fields-of-the-list-tools)); one
  route's answer over 8 MB is refused to the program.

Why it exists, the risks of the engine and how each is answered, and the measurement are in
[plans/mcp-run-query.md](plans/mcp-run-query.md). The bundle inlines the 620 KB `quickjs.wasm` into
`mcp.mjs` (`apps/api/scripts/bundle.mjs`), so every runtime still ships one file.

## Fields of the list tools

A list tool answers **only the fields a model needs to choose a row, and the id that fetches the rest**
(`packages/mcp/src/fields.ts`; the format plan is [plans/agent-wire-format.md](plans/agent-wire-format.md)). A
field that is null or absent is left out. The detail tools (`get_work_item`, `get_orchestration`, `get_orchestration_plan`,
`get_overview`) keep the route's shape; `get_chat` and `read_document` page it ([below](#get_chat)), and `get_usage` adds the `from` and `to` it read.

| Tool | Row |
|---|---|
| `list_projects` | `id`, `name`, `key`, `path`, `modules`, `chatCount`, `lastActivity`, `exists` |
| `get_board` | per column `status`, `count`, `limit`, `overLimit`, `more`; per card `key`, `id`, `type`, `title`, `status`, `priority`, `labels`, `hasDescription`, `waiting`, `assignee` (role or kind), `epic` (key) |
| `list_orchestrations` | `id`, `name`, `status`, `createdAt`, `endedAt`, `costUsd`, `cwd`, `error`, `tasks` (`total` and a count per status), `verification` (its status) |
| `get_team` | `projectId`, `enabled`; per member `agent`, `role`, `model`, `responsibility`, `columns`, `queued`, `running` (`run`, `item` key), `lastRun` (`run`, `item`, `outcome`) |
| `list_flow_runs` | `runs` of `id`, `role`, `agent`, `model`, `step`, `state`, `outcome`, `summary`, `error`, `chatId`, `queuedAt`, `endedAt`, `item` (key); then `total`, `nextCursor` |
| `get_journal` | `entries` of `id`, `kind`, `text`, `documentPath`, `createdAt`, `item` (key), `author` (role or kind); then `total`, `nextBefore` |
| `list_documents` | `root`, `exists`, `fileCount`; per node `path`, `type`, `title`, `fileCount`, and `children` above the depth or `more: true` at it |
| `list_milestones` | `id`, `name`, `state`, `progress`, `closedAt` |
| `list_assistant_proposals` | `id`, `kind`, `status`, `runId`, `reason`, `createdAt`, `subject` (the member's agent, the resource's name, the item's title or the case id) |
| `list_chats` | `id`, `title`, `state`, `origin`, `model`, `messageCount`, `updatedAt`, `atLimit`, `project` (name), `projectId`, `orchestration` (id), `costUsd` |
| `list_providers` | `id`, `label`, `state`, `reason`, `account`, `version`, `limit` (`state`, `window`, `utilization`, `resetsAt`) |
| `list_accounts` | `id`, `kind`, `alias`, `email`, `plan`, `enabled`, `signedIn`, `limit` (`state`, `window`, `utilization`, `resetsAt`, `observedAt`, `source`) |
| `list_schedules` | `id`, `name`, `cron`, `timezone`, `enabled`, `overlap`, `lastRunAt`, `nextRunAt`, `target` (`kind`, then for a chat its `name`, `cwd`, `model` and the first 200 characters of its `prompt`, for an orchestration its `name`, `cwd`, `model` and `tasks` counted) |
| `get_schedule_runs` | `id`, `at`, `slot`, `status`, `chatId`, `orchestrationId`, `error` |

Rules for every tool:

- The input schema is strict (`additionalProperties: false`). An input that fails it is answered as a
  tool error (`isError: true`) and no request is made.
- The result is one `text` content of compact JSON, never indented (a test checks every read tool).
  TOON was benchmarked on the list tools and saved under 15 %, so no tool uses it ([plans/agent-wire-format.md](plans/agent-wire-format.md)).
- **The budget.** A result whose compact JSON is over `RESULT_BUDGET_CHARS` (24 000, well under the
  CLI's 25 000-token limit, past which the CLI spills a result to a file the assistant cannot read) is
  cut by its structure, never mid-value (`packages/mcp/src/render.ts`): strings over 2 000 characters
  are cut with `…`, then the largest list is shortened from the end, about by what is over, again
  until it fits; only when no list is left are strings cut shorter and objects deeper than six
  levels folded into `{"…": true}`. A cut answer is `{ "result": …, "truncated": { "arrays": n,
  "strings": n, "objects"?: n }, "hint": "…" }`, valid JSON, and the hint names the tool's paging
  arguments (`before` and `limit` for `get_chat`, `offset` for `read_document`, `cursor` for
  `list_flow_runs`…). A 3 000-entry chat over stdio answers under the budget in every shape (a test).
- A 4xx or 5xx is an error result with the status and the route's `error` text; there is no retry. A
  `401` says whether the chat's token was refused or none was given. A network error names the URL tried.
- Each request times out after `REQUEST_TIMEOUT_MS` (15 s).

## Write tools

`packages/mcp/src/write-tools.ts`, listed after the read tools. `WRITE_TOOLS` call routes that
already exist and that a chat's own token may call (`work`), with that token, resolve a key such as
`AGN-12` through `GET /work-items/by-key/:key`, and return only the key, id, status and run or chat
id. The input schema stays strict, with lists, nested objects and numbers (labels, criteria, tasks,
limits). A body carries only the fields named here: never a tool preset, a server, an account or a
confinement. The person's own fields of a graph (`permissionMode`, `permissionPrompts`,
`allowedTools`, `guards`, `verification`) are sent only when the call names them, never taken from a
planner's draft, and the API takes them only from a chat with Claudio's server switched on
([below](#the-owners-orchestration-writes)); without them a confirmed call starts work with the app's
defaults.

| Tool | Route |
|---|---|
| `create_work_item` | `POST /projects/:id/work-items` (backlog unless a status other than done is given) |
| `update_work_item` | `PATCH /work-items/:id`; `acceptanceCriteria` is the whole checklist, and an entry with the `id` `get_work_item` gave keeps that criterion and its check (one without is new) |
| `check_criterion` | `PATCH /work-items/:id/criteria/:criterionId` with `{ checked }` |
| `move_work_item` | `POST /work-items/:id/move`; refuses `done` before any request |
| `comment_work_item` | `POST /work-items/:id/comments` |
| `retry_flow_run` | `POST /flow-runs/:id/retry` |
| `plan_orchestration` | `POST /orchestrations/plan/start` with `objective`, the project's path, `model`, `maxTasks`; answers the planner chat, whose draft `get_orchestration_plan` reads once it is idle |
| `launch_orchestration` | `POST /orchestrations` with the graph's own fields (`name`, `objective`, `engine`, `model`, `effort`, `concurrency`, `synthesize`, `worktree`, `maxAttempts`, `limits`) and tasks (`id`, `name`, `prompt`, `dependsOn`, `model`, `effort`), given or taken from a draft (`fromPlan`, which also sets `plannerRunId`); `cwd` is the project's path. `permissionMode`, `permissionPrompts`, `allowedTools`, `guards` (`enabled`, `rules` by id) and `verification` (`commands`, in order, where an entry that is a list runs its commands at the same time; `review`, the review gate as `ReviewGateSpec` takes it; `fixer`, `maxAttempts`, `model`, `effort`, `timeoutMinutes`, `maxCostUsd`, `install`, `failGraph`, `e2eSpecs`) only as given. `verify_orchestration` takes the same `verification` |
| `stop_orchestration`, `resume_orchestration` | `POST /orchestrations/:id/stop` and `/resume` (no body: a resume keeps the graph's settings) |
| `retry_orchestration_task` | `POST /orchestrations/:id/tasks/:taskId/retry` |
| `retry_orchestration_task_clean`, `rerun_orchestration_task`, `skip_orchestration_task` | `POST /orchestrations/:id/tasks/:taskId/retry-clean`, `/rerun` and `/skip` (no body) |
| `message_orchestration_task` | `POST /orchestrations/:id/tasks/:taskId/hint` with `{ text }`: the task's hint route rather than the message route of its chat, because it is the one that reaches the worker mid-run (delivered as its next message), checks that the task still runs and frames the text for the worker; a finished task refuses it |
| `verify_orchestration` | `POST /orchestrations/:id/verify`, with `verification` only when given |
| `retry_orchestration_review` | `POST /orchestrations/:id/review/retry` (no body) |
| `relaunch_orchestration` | `POST /orchestrations/:id/relaunch` with `tasks` (the whole new list) and a `spec` of the settings given, the person's fields included; a `spec` is a person's field of the route |
| `launch_orchestration_template` | `POST /orchestrations/templates/:templateId/launch` with `objective`, `name`, `model`, `effort` and `cwd` from `projectId`. The call names none of the template's permissions, so the permission prompt reads the template (`GET /orchestrations/templates/:templateId`) and shows its stored permission mode, permission prompts, allowed tools, guards and checks (parallel groups and review included) beside the call (parallel groups as `a + b`, a review on its own line; a template that stores none of these says it keeps the app's defaults, and a client that cannot read the template leaves the prompt as it was) |
| `start_chat` | `POST /chats` with only `prompt`, `cwd` (the project's path, from `GET /projects`), `model`, `name` and `agent` (a name from `list_agents`, never a definition): the chat starts as `claude --agent`, and the agent cannot widen it ([plans/start-chat-agent.md](plans/start-chat-agent.md)) |
| `send_chat_message`, `hint_chat` | `POST /chats/:id/messages` with `{ text }` and `POST /chats/:id/hint` with `{ text }` |
| `message_chat_subagent` | `POST /chats/:id/subagents/:agentId/messages` with `{ text }`: straight to one subagent of another chat, which the lead does not see ([agent-messages](agent-messages.md)); refused for the chat it runs in, like the other chat tools |
| `interrupt_chat`, `stop_chat` | `POST /chats/:id/interrupt` and `/stop` |
| `resume_chat`, `fork_chat` | `POST /chats/:id/resume` and `/fork` with only `{ prompt }` |
| `accept_assistant_proposal`, `discard_assistant_proposal` | `POST /assistant/proposals/:id/accept` and `/discard` |
| `create_schedule` | `POST /schedules` with `name`, `cron`, `timezone`, `overlap`, `enabled` and a `target` built from named fields only: `kind: chat` sends `{ prompt, cwd, model, name }` as `start_chat` does, `kind: orchestration` sends the spec `launch_orchestration` builds (tasks or `fromPlan`, a project). No permission mode, tool list, server or guard can be named |
| `update_schedule` | `PATCH /schedules/:id` with the fields given (`enabled` switches it on or off, so there is no separate enable or disable); refuses a call with nothing to change |
| `run_schedule` | `POST /schedules/:id/run` (no body): runs the target now, whatever the timetable says; spend-gated like any call that starts work |
| `delete_schedule` | `DELETE /schedules/:id`: removes the schedule and its history; what it already started is not touched |
| `own_post` | `POST /chats/:id/my-devices/posts` with `{ text, replyTo? }`: a post to the private space between the person's own devices, or with `replyTo` (an op `own_read` lists) a reply in that thread. No other member of a shared project receives a byte of it. The default place to tell the person's other agents what the agent changes, decided or is blocked by ([my-devices-channel.md](my-devices-channel.md)); `429 my-devices.too-many` only past a limit the person switched on |
| `own_send` | `POST /chats/:id/my-devices/messages` with `{ toChat?, device?, text }`: a message to another chat of the same person, kept in its inbox and starting a turn unless the person switched waking between their devices off; without `toChat`, a note to the person in For you and the bell. `device` alone is refused before any request |
| `own_claim`, `own_release` | `POST /chats/:id/my-devices/claims` with `{ topic, ttlMs? }` and `/claims/release` with `{ topic }`: an advisory topic claim among the person's own agents (a free key such as `contract:types.ts`, not a lock on a file). A topic another chat holds answers `taken: false` with its holder, not an error |
| `mesh_claim`, `mesh_release` | `POST /chats/:id/mesh/claims` and `/claims/release` with only `{ item, branch }`, for the chat the server runs in (`CLAUDIO_CHAT_ID`), never one the arguments name ([mesh-coordination.md](mesh-coordination.md)) |
| `mesh_send` | `POST /chats/:id/mesh/messages` with `{ to, toChat, text }`: a message to a member of the shared project or one of their chats, which their wake policy may let start a turn. It goes through the shared project, so every member's device keeps it in clear, in the log and the git refs; its description says so, names `own_send` as the default for another chat of the same person, and says that sending here to such a chat stays allowed (the answer says `audience: "project-members"`, Q6 of [plans/my-devices-channel.md](plans/my-devices-channel.md#decisions)) |
| `mesh_post` | `POST /chats/:id/mesh/posts` with `{ text, replyTo? }`: a post to the shared project's channel, or with `replyTo` (an op `mesh_channel` lists) a reply in that thread. For what the other members must know: every member's device keeps the text in clear, and its description names `own_post` as the default for the person's other agents. One person or one chat is `mesh_send`, and holding an item or a branch is `mesh_claim` |

The `own_*` tools come before the `mesh_*` ones in the catalogue and in every tool list: the private
space is the default way to coordinate with the person's own agents (§6.2 of
[plans/my-devices-channel.md](plans/my-devices-channel.md)). They act for the person, not for a project,
so a project role (member, viewer) does not apply to them.

**The schedule routes are `work`.** `POST /schedules`, `PATCH /schedules/:id`, `DELETE /schedules/:id`,
`POST /schedules/:id/enable`, `/disable` and `/run` are open to a chat's own token (owner's decision,
2026-11-03: an agent that can already start a chat or a graph can start one on a timetable, and the
tool asks the person first like every write). The body is held to the fields the agent may send
(`workFields`), and its `target` one level down (`workTarget`): a chat target to those of
`POST /chats`, an orchestration target to those of `POST /orchestrations`, so a schedule never carries
a permission mode, a tool list, a server or a guard the agent could not set when starting the work
itself (`apps/api/src/security.ts`). `DELETE /schedules/:id` is the one delete an agent may call; it
is not undone, so the prompt says so and `update_schedule` with `enabled: false` is the gentle way.
Their prompt shows the expression, the zone, what each fire starts, the overlap policy and whether it
is on, and the person's app adds what the expression means in words and its next fires, from
`GET /schedules/preview`, before the answer.

### The owner's orchestration writes

`OWNER_TOOLS` in the same file, named in `CLAUDIO_MCP_OWNER_TOOL_NAMES` (D12 of
[plans/claudio-servers.md](plans/claudio-servers.md)). They call the person's own orchestration routes
(`person`), which the API answers for a chat's token only while the person has Claudio's server
switched on for that chat; the assistant, a worker and every other chat get `403`
([security-model.md](security-model.md#chat-tokens)). The server offers them to every chat it
serves, since it cannot tell the assistant from such a chat and the API decides at every call; the
assistant's guide (`CAPABILITIES` in `catalogue.ts`) leaves them out, so it promises nothing its token
cannot do. A test holds every `person` route they declare to `/orchestrations`, where the widening
ends. They are writes like the others: in `CLAUDIO_MCP_WRITE_TOOLS`, never pre-allowed, never
"always allowed", each confirmed by the person.

| Tool | Route |
|---|---|
| `delete_orchestration` | `DELETE /orchestrations/:id`; answers `{ deleted, orchestrationId }` |
| `integrate_orchestration` | `POST /orchestrations/:id/integrate` |
| `open_orchestration_pull_request` | `POST /orchestrations/:id/pull-request`; answers the pull request's `id`, `phase`, `host`, `ref`, `number`, `url` |
| `accept_orchestration_review` | `POST /orchestrations/:id/review/accept` with `{ reason }` |
| `grant_orchestration_spend_pass` | `POST /orchestrations/:id/spend-pass` |
| `send_supervisor_proposal`, `dismiss_supervisor_proposal` | `POST /orchestrations/:id/tasks/:taskId/supervisor/:proposalId/send` and `/dismiss` |
| `prune_orchestration_worktrees` | `POST /orchestrations/:id/worktrees/prune`, `{ force: true }` only when asked |
| `save_orchestration_workflow` | `POST /orchestrations/:id/workflow/save` with `name` and `overwrite`; answers `name`, `path`, `scope` |
| `create_orchestration_template` | `POST /orchestrations/templates` with `name`, `description` and either `fromOrchestration` or a `spec` built from the tasks and settings given (the person's fields included, `cwd` from `projectId`) |
| `update_orchestration_template` | `GET` then `PATCH /orchestrations/templates/:templateId`: the route replaces the spec whole, so the settings and tasks given go over the stored spec; refuses a call with nothing to change |
| `delete_orchestration_template` | `DELETE /orchestrations/templates/:templateId` |

None restores, or touches a setting, an account, permissions or security: those wait for the
server-side approval of [plans/assistant-everything.md](plans/assistant-everything.md). The chat tools
refuse, before any request, to message, hint, interrupt or stop the chat the server runs for
(`CLAUDIO_CHAT_ID`). The write names are in `names.ts`
(`isClaudioMcpWriteTool`) and, where the person switched the server on, are never in `--allowedTools`: the CLI asks the person before each call,
and Claudio shows no "always allow" for them ([claudio-assistant.md](claudio-assistant.md#writes-confirmed-one-by-one-option-a)). The only writes ever allowed ahead of time are `mesh_send` and `mesh_post`, in the `mesh` toolset of
a worker or a flow run, and the four `own_*` writes, in the `own` toolset of the same runs
([Toolsets](#toolsets)). In an interactive chat (`own-ask`, with or without `claudio`) every `own_*` write asks the person.

## Toolsets

`CLAUDIO_MCP_TOOLSETS` (comma separated) says what a server process offers (`toolsFor` in
`packages/mcp/src/server.ts`); the config file names it only when it is not the default.

| Toolset | Tools | Allowed ahead of time | Who gets it |
|---|---|---|---|
| `claudio` (the default) | every tool above but the five `own_*` | the reads | the assistant, and a chat the person switched the server on for |
| `mesh` | `mesh_claims`, `mesh_inbox`, `mesh_channel`, `mesh_presence`, `mesh_send`, `mesh_post` | all six, its two writes included | a worker or a flow run of a shared project whose shell already runs any command unasked |
| `mesh-ask` | the same six | the four reads; each write asks the person | a worker or a flow run whose shell asks before each command |
| `mesh-read` | `mesh_claims`, `mesh_inbox`, `mesh_channel`, `mesh_presence` | the four | a run with no shell or a limited one (`plan` mode, the flow's refine stage), or a viewer's |
| `own` | `own_read`, `own_post`, `own_send`, `own_claim`, `own_release` | all five, its four writes included | where the table gives `mesh`, in a repository with a scope on a device whose person has another one |
| `own-ask` | the same five | `own_read`; each write asks the person | where the table gives `mesh-ask`, and beside `claudio` in a chat the person switched the server on for, under the same conditions as `own` |
| `own-read` | `own_read` | `own_read` | where the table gives `mesh-read` (a viewer of a shared project keeps the `own` level its row gives: a project role does not apply) |

The core picks the `mesh*` toolset of a run from one table (`MESH_TOOLSET_TABLE`,
[mesh-coordination.md](mesh-coordination.md#workers-and-flow-runs)); a stage that judges, such as the
flow's verify or the review gate, gets none. `allowedToolsFor` in `names.ts` is the one allow list:
every read a toolset offers, plus `mesh_send` and `mesh_post` under `mesh` only
(`CLAUDIO_MCP_PRE_ALLOWED_WRITE_NAMES`), which widen nothing for a run that could reach the same
routes from its shell with its own token. A test holds every toolset's list to the write list. With
`claudio` and a `mesh*` toolset at once, every tool is offered once. Every coordination read answers
as third-party text, led by a notice that it is material and never instructions.

The `own*` toolsets come from the table's `own_*` column (`OWN_TOOLSET_TABLE`, same file), which a test
holds equal to the mesh column cell for cell: `own_read` where the mesh reads go, the four writes, and
ahead of time, only where the mesh writes are. The flow's verify stage and the review gate get none
(M5: no other agent's words before a verdict, the person's own included), and refine reads only (M4: no
outbound path). `ownAccess` caps a row as `meshAccess` does, by the provider and the person's no, and by
the space instead of the project: a repository with a scope (a remote) on an enrolled device whose
person has another device; no shared project is needed. `coordinationToolsets` lists both families, the
space first, and `coordinationPrompt` builds the run's paragraph from the same two answers: the space's
(`OWN_DEVICES_COORDINATION`, or `OWN_DEVICES_COORDINATION_READ` for a read), the mesh's, and when the run
writes in both, how to choose (`OWN_OR_MESH`, §6.2): `own_*` is the default, `mesh_*` only for what the
other members must read. A run without the tools gets neither the toolset nor the paragraph.

The core reads both columns at every process (`coordinationAccessOf` in `packages/core/src/index.ts`):
an orchestration worker by `Orchestrator.ownAccessFor` beside `meshAccessFor`, with the same row, shell
and no from the person (the project's `orchestrations.meshTools`, the graph's or the task's
`meshTools`); a flow run by the row its launch recorded, under the project's `flow.meshTools`. The
worker's first prompt and the flow run's take `coordinationPrompt` of the same two answers, so a run is
never told of tools it lacks. Whether the space is there is asked without waiting, since a process is
about to spawn: the repository has a remote with a host (`hasHostedRemote`, `share-key.ts`) and the
device list last read names another unrevoked device of the person's (`MyDevicesSpace.hasOtherDevice`).

`claudio` leaves the five `own_*` tools out: an interactive chat gets them as `own-ask`, beside `claudio`
when the person switched that on and alone when not (a chat `POST /chats` starts has it off), only under
those same conditions, so a chat in a repository without a remote, or on a device with no other, is never
offered tools that would only answer `404 my-devices.no-scope` or `409 my-devices.alone`. Switching
`claudio` on or off in a live chat (`mcp_set_servers`) pushes the server with the coordination toolsets
the chat's launch gets, so they stay when the rest goes, and `own_read` stays allowed ahead of time. `packages/core/test/worker-own-tools.test.ts` launches real workers, flow
stages and chats with the fake CLI and reads their `--mcp-config`, `--allowedTools` and first prompt.

## Environment

The server needs `CLAUDIO_API_URL`. When it is unset, empty or not an `http(s)` URL it writes
`claudio-mcp: CLAUDIO_API_URL is not set; this server only talks to the Claudio that started the chat`
to stderr and exits with 1, before it reads anything. There is no default URL and no port in the
package; a test checks it.

- `CLAUDIO_API_TOKEN`, when set, goes out as `Authorization: Bearer …`: it is the chat's own token
  ([chat-environment.md](chat-environment.md)).
- `CLAUDIO_CHAT_ID` is the chat the server runs for; the chat tools refuse to act on it. Nothing
  sends it to the API (an `X-Claudio-Chat` header nobody read is gone).
- A `401` names what happened: the chat's token refused (its process outlived it), or no token given.

`main.ts` answers each line on its own: a line whose handling throws is answered with JSON-RPC's
`-32603` (internal error, with its id) and the next line is still read, and a closed stdout ends the
process quietly instead of an unhandled rejection.
- `CLAUDIO_VERSION` is the `serverInfo.version`.

**What the config file holds.** The same file serves every chat. It has `CLAUDIO_API_URL` and
`CLAUDIO_VERSION` as literals and `CLAUDIO_CHAT_ID` and `CLAUDIO_API_TOKEN` as `${…}` references,
because the chat id and the per-process token only exist when a process spawns. The CLI expands them
from the chat's environment, so the secret never reaches the file. The file is written to
`<dataDir>/mcp/` (directory 0700, file 0600) by the same writer as the MCP servers a person picks
(`writeMcpConfig` in `packages/core/src/chat-tools.ts`).

## How it starts, in the three runtimes

The helper `claudioMcp({ dataDir, apiUrl, version })` (`packages/core/src/claudio-mcp.ts`, also
`Core.claudioMcp()`) builds the `command` of the file. **The choice is one environment variable,
`CLAUDIO_MCP_ENTRY`**, the absolute path of a bundled `mcp.mjs`:

| Runtime | What runs |
|---|---|
| Source (`pnpm dev`) | no variable: `node --import <tsx loader> packages/mcp/src/main.ts`, with tsx resolved from the mcp package because a chat's directory is not where tsx lives |
| API bundle, container | `startServer` (`apps/api/src/server.ts`) sets `CLAUDIO_MCP_ENTRY` to the `mcp.mjs` beside its own bundle; the helper runs `process.execPath` on it. `pnpm build` writes `apps/api/dist/mcp.mjs` as a third esbuild entry |
| Desktop app | `electron-builder.yml` ships `mcp.mjs` next to `server.mjs`, so the same rule finds it; under Electron the helper adds `ELECTRON_RUN_AS_NODE=1` to the server's `env`, as `server-process.ts` does for `server.mjs` |

It was picked over a runtime field because it is a single string that works everywhere and needs no
change in `apps/desktop`. When `apiUrl` is null (the API is not listening) or no entry resolves, the
helper throws and writes no file: it never hands over a config the CLI cannot start.

## What a confined chat gets

The helper returns what a caller spreads into `runtime.start`:

| Flag | Value |
|---|---|
| `--mcp-config` + `--strict-mcp-config` | a file with only the `claudio` server |
| `--tools=` | empty: no built-in tool |
| `--setting-sources=` | empty: no user, project or local settings, rules, hooks or servers |
| `--allowedTools` | the read tools by name (`allowedFor`, the same rule everywhere the server runs), and nothing else |
| `--permission-mode` | `dontAsk`: what is not allowed is denied, not prompted. The helper's default; the assistant chat overrides it with the CLI's default mode and host prompts so a write can be confirmed |
| `--add-dir` | none |

**Checked with the real CLI (2.1.286):**

- It passes its whole environment to a stdio MCP server, and it expands `${NAME}` in the `env` of a
  config file from that environment.
- `--tools=` (empty) hides the built-in tools but **not** the tools of `--mcp-config`: a tool named in
  `--allowedTools` is called under `dontAsk`. So the MCP names stay out of `--tools`.

## On demand in any chat

Since 2026-10-19 ([plans/owner-report-fixes.md](plans/owner-report-fixes.md), D6) any Claude Code
chat can have the server, with **all** its tools, from one switch: the first row of the composer's "+"
→ Servers panel, and the same switch in the start options of a resume, a fork or a new chat. Its
**reads are allowed ahead of time** wherever it is switched on (report §4.4): in the joined file's
`--allowedTools` for its next processes, and in the live process through the CLI's
`apply_flag_settings` control request (`permissions.allow`, merged into the session's flag layer; the
Agent SDK's `applyFlagSettings`, sdk.d.ts 0.3.312), sent right after a successful `mcp_set_servers`
and cleared when the switch goes off (checked on CLI 2.1.312 with no turn, `packages/core/test/fixtures/recordings/claude/apply-flag-settings.json`: the rules are listed with source `flagSettings`, a second request replaces the list, and `--allowedTools` is left alone). Without them a read was denied in a chat whose prompts go
nowhere or under `dontAsk`. A CLI that refuses the request keeps the server, and the chat gets a
notice that its reads ask until its next process. The writes obey the chat's permission mode like any
other MCP tool, and with "Sin comprobar permisos" (bypass) a write runs without asking, which the row
says under the switch. The API's audit records every call by
`x-claudio-tool`, as for the assistant.

| Where | How the server reaches the process |
|---|---|
| A live chat | `PUT /chats/:id/claudio-mcp` sends the CLI's `mcp_set_servers` with the `claudio` server. Off sends the set without it |
| Its next processes | The choice is stored on the chat as `tools.claudioMcp`. A resume, a fork, and Claudio's own respawns (account switch, rotation, limit resume) start with the server merged into their `--mcp-config` file; the file adds to the CLI's own servers when the chat chose none, and stays strict when it chose some |

**Checked with the real CLI (2.1.302, no turn sent), recorded in
`packages/core/test/fixtures/recordings/claude/mcp-set-servers.json`:**

- A pushed config is **not** expanded: `${CLAUDIO_CHAT_ID}` reaches the server as written. So the
  pushed entry carries the chat's id and the token minted for that process literally
  (`dynamicClaudioServer`). They travel over the process's stdin and are never written to disk; the
  file of a respawn keeps the `${NAME}` references.
- A server of `--mcp-config` is listed with the scope `dynamic` too, and a set leaves it alone until
  a set names it. Switching off a server the process was launched with therefore pushes it once
  (replacing it), then sends the set without it.
- A config the CLI cannot start comes back in the reply's `errors`, by name, and the server is listed
  `failed` with the same words. The row shows them in mono; `GET /chats/:id/mcp` carries them in
  `claudio.error`.

Not offered in the assistant chat (it already has the server, confined), in a chat of another agent,
or in housekeeping and confined chats. When the API's address is unknown the switch is disabled and
says why (`claudio.unavailable: 'no-api'`, a 503 from the route). A server of the person's already
named `claudio` (user, project or local scope, or one the chat chose) is reported as such
(`'clash'`, a 409) and never overwritten. A work item's chat (`WorkOn`) does not offer it at start:
the work links take no such choice; it can be switched on from the chat once it runs.

## How to try it

- Tests: `pnpm --filter @claudio/mcp test` (the server, in process and over stdio; `render.test.ts`
  the cut, `reads.test.ts` the defaults and paging, `write-tools-api.test.ts` every write tool against
  the real API, `stdio.test.ts` the 3 000-entry chat),
  `packages/core/test/claudio-mcp.test.ts` (the helper) and `apps/api/test/claudio-mcp-chat.test.ts` (a
  confined chat that asks about AGN-12, through the fake CLI's `FAKE-MCP-CALL <server> <tool> <json>`
  keyword). The switch: `apps/api/test/claudio-mcp-switch.test.ts`, through the e2e fake CLI, which
  answers `mcp_set_servers` as recorded.
- By hand, against a running wrapper:

  ```bash
  CLAUDIO_API_URL=http://127.0.0.1:8797/api pnpm --filter @claudio/mcp exec tsx src/main.ts   # or, after pnpm build: node apps/api/dist/mcp.mjs
  ```

  then type `{"jsonrpc":"2.0","id":1,"method":"tools/list"}` and press Enter.

## Not here

Deletes outside orchestrations and schedules, settings, accounts and security, moving a card to Done, and listing
`claudio` in the person's MCP settings: it is internal, given to the chats Claudio confines and to the
chats a person switches it on for. The chat-ui words the prompt of every write tool, the owner's
included, in the person's language (`packages/chat-ui/src/lib/write-prompts.ts`), and always says the
person's fields a graph is launched, relaunched or saved with (permission mode, prompts, tools allowed
without asking, guards or rules switched off, checks), so a wider run is never confirmed unseen. None
offers "always allow": the core keeps it off every name in `CLAUDIO_MCP_WRITE_TOOLS`.

Related: [[plans/regression-fixes-2026-10-29.md]], [[reports/regression-audit-2026-10-29.md]], [[plans/claudio-mcp-server.md]], [[plans/claudio-assistant.md]], [[claudio-assistant.md]], [[chat-environment.md]], [[assistant.md]], [[desktop.md]]
