---
title: Work in a chat
description: Follow a chat's steps, answer its permissions, questions and plans, write while it works, interrupt it, and resume or fork it later.
order: 20
updated: 2026-12-24
group: work
---

A chat is one Claude Code session that Claudio runs for you. This guide covers its page: reading
the agent's work, answering what it asks, steering it mid-turn, and picking it up again later. To
start your first one, see [Run your first chat](/guides/getting-started/).

Whatever the agent asks also shows in the bell's notifications and on Home's **In progress**
widget.

## Follow the work as steps

The transcript groups the agent's tool calls into steps on a timeline. A step names what it does
while it runs ("Reading `CHANGELOG.md`") and what it did once done ("Read 9 files and 2 images ·
1 min 40 s"). Only the live step moves; a failure stays red. Open a step to see its calls: an `Edit`
shows its diff, a `Read` the numbered file, a `Bash` call its command and output.

- A finished turn folds into one line, such as "Changed 3 files · 7 steps, 7 min". Click it to open
  it again. The agent's answer is never folded.
- A bar above the box lists the subagents, background commands and workflows running now; each
  row opens its panel.
- The inspector's **Activity** tab lists this turn's commands with their outcome and time.

If you prefer one row per tool call, set Settings → General → Appearance → **Agent's work** to
**List**. **Steps** is the default, and the choice is kept per browser.

## Answer a permission prompt

When a tool call needs your permission, its step reads "Waiting for your permission" and the prompt
appears under the transcript, with the exact command or path it wants to use:

- **Allow** lets this one call through.
- **Allow and …** appears when the CLI proposes something to remember with it, and names it:
  "always allow" a rule, "switch to" a permission mode, or allow a directory.
- **Deny** refuses it. Write the reason in "Why not? (sent to the model when denying)" first: the
  model reads it and can try another way.

A prompt nobody answers is denied after ten minutes. A plain tool permission can also be answered
with **Allow** or **Deny** from the notifications panel, without opening the chat.

## Answer a question

When the agent calls `AskUserQuestion`, the panel reads "Claude Code is asking". It can hold several
questions, one at a time:

1. Pick an option, or several where it says "pick any". **Other answer…** takes your own words.
2. Move with **Next** and **Previous**, or **Skip question**.
3. Press **Answer** when you are done.

**Decline** refuses the whole set, with an optional reason the model reads.

## Review a plan

In the **Plan** permission mode the agent proposes before it acts. The prompt reads "Plan ready for
review" and shows the plan.

- **Approve** lets it start.
- **Approve and accept edits** lets it start and edit files without asking for the rest of the
  session.
- **Keep planning** sends it back. Write what should change in the field next to it; the model reads
  it.

## Write while the agent works

You do not have to wait for a turn to end. While the agent works, the box says "Queue a message…".
Send it, and the message becomes a card above the box ("Waiting for this turn to end"). The agent
reads it at its next step, or when the turn ends.

From the card you can:

- **Send now**: end the current turn so the agent reads what waits now.
- **Take it back to the box**, before the agent reads it, to edit it.
- **Send to background and deliver**, when the message waits behind a subagent or a command that
  holds the turn: that work keeps running in the background and the agent reads your message now.
  **Interrupt the turn** is the other way, and ends that work.

If a message is lost (the process stopped before reading it), the card says so, and **Put it back
in the box** returns it to you. What you type stays as a draft in this browser for seven days, and the up
arrow in an empty box brings back your last messages.

## Interrupt or stop

- **Interrupt** sits next to **Send** while the agent works. It ends the turn and keeps the chat
  open for your next message. Escape in an empty box does the same.
- **Stop**, in the ⋯ menu, ends the process the chat runs in. Anything sent and not yet read goes
  with it. The chat can still be resumed afterwards.

## Change the model or the permission mode

The chips under the box (model, mode, tool preset, MCP) open "How this chat runs".

1. Pick a mode under **Permissions**: **Ask**, **Accept edits**, **Plan**, **Automatic**, **Do not
   ask** or **Skip permission checks**.
2. Type a model under **Model** and press **Set**.

Both apply to the running process at once. The tool preset is fixed when the chat
starts; a resume can change it. The "+" menu next to the box (**Add and options**) attaches files,
lists **Commands and skills**, and with two or more accounts moves the chat to another
**Account** ([accounts and limits](/guides/accounts-and-limits/)).

## Resume a chat

The **Chats** page lists every conversation on the machine, the ones started in a terminal
included. A chat nothing holds is resumable: the box reads "Message to resume the chat…" and the
button **Resume**. Sending starts a new execution of the same session, with its whole history. Before
you send, the chips ("Resume with") let you pick another model, permission mode, tool preset or MCP
selection for it.

If Claudio restarted while the chat was working, a banner says so, and **Resume** goes on where the
turn stopped.

A chat that is open in a terminal is read-only here: two processes must not write the same
conversation. Its banner offers **Continue in a copy**, which is a fork. The chat of an
orchestration task that is running takes hints from the orchestration's page instead
([orchestrations](/guides/orchestrations/)).

## Fork a chat

A fork is a new chat with this one's whole history; the original stays as it is, and the copy records
where it came from.

1. Open the ⋯ menu and press **Fork**.
2. Write the first message of the copy. Its chips ("Fork with") set the model, mode and tools.
3. Press **Fork**.

The copy keeps its source's tools unless you change them.
