---
created_at: 2026-12-17T12:00:00Z
updated_at: 2026-12-20T21:00:00Z
tags:
    - decision
    - security
    - prompts
    - untrusted-input
    - cli
---
# Decision: at signs in third-party text reach the CLI escaped

Claudio hands the Claude Code CLI text that the person did not type: CI logs, review comments,
issues, the results of other runs, the Supervisor's hints, messages one chat's agent sends another.
It already frames that text as data (`pasted()` blocks, JSON inside tags, a note that says it is
material, not orders). The framing speaks to the model. It does not speak to the CLI, which reads a
user message before the model does and treats `@path` in it as a file mention, wherever it sits in
the message. So the framing is hardened at the character level too: in text that is not the
person's own, every `@` is written as the JSON escape `\u0040`.

## Why this escape

- **The CLI finds nothing to act on.** It looks for the character itself; `\u0040` holds none.
- **Readers lose nothing.** JSON readers, models included, read `\u0040` as `@`, and an escaped
  value parses back to the same value. Measured on the CLI: a mention written this way was not
  attached, and the model still named the path correctly.
- **One helper, one rule.** `packages/core/src/prompt-data.ts` holds it: `escapeMentions(text)`,
  `jsonForPrompt(value, space?)` (JSON with every `@` escaped) and `unescapeMentions(text)` for the
  one value Claudio reads back out of a prompt it built (an orchestration's objective, from the
  planner's prompt). A deny rule on `Read` would also stop it, but only for the paths it names, and
  it is the project's to write, not Claudio's.

## What is escaped

- **Every `pasted()` block** (`prompt-rules.ts`), so everything Claudio marks as material:
  descriptions and criteria of work items, an imported issue's text, QA's rejection, task names and
  results, objectives as nodes, the integrator, the synthesis and the reviewers read them, diffs and
  claims in review prompts, verification output and earlier attempts, the journal and lessons, the
  Supervisor's steps, a decision's state, the assistant's brief. `PASTED_NOTE` tells the model that
  `\u0040` inside the tags is `@`, and to write `@` when it quotes it. The journal and lessons count
  the escaped bytes against their caps. A workflow script's own `paste()` escapes the same way.
- **JSON blocks outside `pasted()`**: the `<check-log>` of failing checks and the
  `<review-comment>` threads of a change request (`flow.ts`), through `jsonForPrompt`.
- **Third-party words on lines of the prompt itself**: a work item's title and its epic's on the
  first lines of "Work on it" and of a node (`work-links.ts`, `orchestrator.ts`), a flow run's title
  line (`flowTitle`), a review finding's title (`reviewFixerPrompt`), a health signal's reason and
  detail in the Supervisor's question, and a Claude Docs document's title in "Ask Claude about this
  document".
- **Messages nobody typed, into a live chat**: a hint, a message to a subagent or a relay whose
  source is the Supervisor or Claudio (`chat-service.ts`, `orchestrator.ts`); the Supervisor's hint
  even when a person presses Send, since the words are still the model's (`supervisor.ts`); a
  subagent's name in a relay; the command and an automatic reason in a cancel notice.
- **Words a chat's own token sends**: the prompt of `POST /chats`, `/chats/:id/resume` and
  `/chats/:id/fork`, and the text of `/chats/:id/messages`, `/chats/:id/hint`,
  `/chats/:id/subagents/:agentId/messages` and `/orchestrations/:id/tasks/:taskId/hint`, when the
  caller is a chat (`apps/api/src/agent-words.ts`). These are an agent's words even where that chat
  acts as the owner.

The stored words of a hint or a message stay as they were written, so the page shows them unchanged;
only the text the CLI reads is escaped.

## What is not

- **The person's own messages**: the composer, New chat, a hint, a message to a subagent or a cancel
  reason a person typed, and a run of a saved workflow with its args. Their mentions are a feature.
- **System prompts** (`--append-system-prompt`) and **tool results**, including Claudio MCP's fenced
  results of a teammate's copy: the mention reading was measured on user messages, which is where
  Claudio writes third-party text into a chat. The material a system prompt carries (the journal)
  is a `pasted()` block, escaped anyway.
- **An orchestration task's own prompt**: it is the node's instruction, written or approved by the
  person in the graph.
- **An eval case's prompt**: it stands for a person's message on purpose.
- **`/v1` requests**: their messages are the calling program's own, and their history keys the
  conversation, so escaping them would split it.
- **Approved memory proposals written into `CLAUDE.md`**: a person reads and approves each text, and
  an import there is theirs to keep.
- **Paths git reports** (merge conflicts), which name files of the project itself.

## Tests

`packages/core/test/mention-escape.test.ts` covers the helper and holds each prompt builder to "no
raw `@` from third-party input survives", plus a workflow script's `paste()` and the hints and
relays of `ChatService`. `supervisor.test.ts` covers the three ways a Supervisor hint goes,
`work-links.test.ts` an item's text and title lines, and `apps/api/test/agent-words.test.ts` a
chat token's words.

## Related

[[prompts.md]] · [[agent-messages.md]] · [[security-model.md]]
