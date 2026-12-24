---
title: Ask the assistant, and let a chat drive Claudio
description: Ask Claudio's assistant how your work is going, approve each change it makes, and switch Claudio's MCP server on in any chat to read and drive Claudio.
order: 120
updated: 2026-12-24
group: work
---

The Claudio assistant is a chat that knows Claudio. It answers questions such as "how is HARBOR-12 going?" or "how much did I spend today?" by reading Claudio itself, and it can change things, but only when you allow each change.

It does this through Claudio's own MCP server, named `claudio`. You can switch that server on in any other Claude Code chat as well, so an agent working in harbor-api can look up its board or start an orchestration without leaving the conversation.

## Ask the assistant

1. Open **Assistant** in the sidebar, under **Home**. On a phone it is the first row of **More**. The command palette has it too.
2. Write a question in the box, or pick one of the four starters under **To get started**: **State of the board**, **Orchestrations**, **Flow and team** or **Usage and limits**. A starter only fills the box.
3. If a project is selected, the box says "With harbor-api as context". Press the × beside it to ask about everything instead.
4. The model and effort chips open the chat's options. The model is `sonnet` unless you change it.
5. Press **Send**. The conversation opens as a chat.

The greeting is drawn by Claudio and costs nothing. The chat itself is an ordinary Claude Code chat: it is listed in Chats by its first question, counted in Usage, and you can come back to it. Under the starters, **Recent** lists the latest conversations, and **See all** opens Chats filtered to them.

## What it reads, and what it asks you first

Reading needs no permission. The assistant can look up your projects, boards and work items with their criteria and history, milestones, orchestrations and their plans and templates, chats and their transcripts, the team and its flow runs, the journal, documents, memory, usage, accounts and schedules.

Every change is a permission prompt in the chat that shows the tool and its exact input. You press **Allow** or **Deny**. There is no "always allow": the next change asks again. A denial, or a prompt nobody answers, leaves everything as it was. The changes it can propose are:

- create, edit, move and comment on work items, and tick their acceptance criteria;
- plan, launch, stop, resume, verify and relaunch orchestrations, and retry, skip or send a hint to one of their tasks;
- start, message, stop, resume and fork chats;
- create, change, run and delete schedules;
- accept or discard the project assistant's proposals.

What it cannot do, whatever you answer:

- move a card to Done, which is always your click;
- change settings, accounts, permissions or security;
- start a chat or an orchestration with anything wider than the app's defaults: no permission mode, tool list or guard settings of its own;
- stop, interrupt or message its own chat;
- run commands, read files on disk or browse the web. It has no built-in tools, only Claudio's.

A work item it changes records the assistant as an agent in its history, not you.

## The project assistant is something else

A project's header has its own **Assistant** button, which opens the **Project assistant**. That one reads one project's files, read only, and proposes a team, resources and first tasks. You **Accept** or **Discard** each proposal on its own, and nothing is written before you accept. [Projects and the board](/guides/projects-and-the-board/) covers it.

## Switch Claudio's server on in any chat

In a chat that is already running:

1. Open the composer's **+** menu.
2. Find the **Claudio** row ("Edits projects, tasks, chats and orchestrations") and switch it on.

When you start a new chat, resume one or fork one, the same choice is the **Claudio's server** switch in its options. The choice is kept for the chat's later processes.

Once it is on, the chat has all of Claudio's tools:

- **Reads** are allowed ahead of time, so they never ask.
- **Changes** follow the chat's permission mode, like any other MCP tool. In **Ask**, each one is a permission prompt. With **Skip permission checks** they apply without asking, and the row says so under the switch. This is intended: a chat already holds its own token for Claudio's API, and the server gives it no reach that token lacks.
- **Your own orchestration actions** become available in such a chat, and only there: delete an orchestration, integrate its task branches again, push its branch and open a pull request, accept a blocked or incomplete review, let it run past today's spend cap, send or dismiss the Supervisor's proposal for a worker, remove its worktrees, save its workflow, and create, change or delete orchestration templates. The API refuses them to the assistant, to workers and to every chat that does not have the switch on.

The switch is not offered in the assistant's own chat, which already has the server, nor when you start a chat from a work item; that chat can switch it on once it runs. If you already have an MCP server called `claudio` of your own, the row says so and leaves yours alone.

The server only talks to the Claudio that started the chat, at the address in `CLAUDIO_API_URL`, with the chat's own token. Every change it makes is a row in the [audit log](/guides/safety/#the-audit-log), like any other write.

## Limits

- The assistant answers from what Claudio's API returns. A very large answer is cut to fit, and the assistant is told how to ask for the next page.
- Nothing it changes is allowed ahead of time, so a long series of changes means a long series of prompts.
- With **Skip permission checks** on a chat that has the server switched on, that chat can launch, stop and delete orchestrations without asking. Use **Ask** in a chat you are not watching.

For the chat controls these steps rely on, such as permission modes and the composer, see [Chats](/guides/chats/).
