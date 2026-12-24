---
title: Run your first chat
description: Get through the first screen, pick the folder Claude Code works in and start a chat you can follow, answer and come back to.
order: 10
updated: 2026-12-24
group: start
---

This guide takes you from a fresh install to a working chat: the setup assistant Claudio shows on its
first start, the folder the chat runs in, the New chat page and the chat page you land on. If
Claudio is not installed yet, follow the [install page](/install/) first.

Claudio drives Claude Code through its own CLI, so a chat is a real Claude Code session: it reads
and writes files in the folder you give it.

## Before you start

You need Claude Code and a Claude account it can use.

- **The desktop app** runs the `claude` on your `PATH` as you, with the sign-in you already have in
  `~/.claude`. If `claude` works in your terminal, there is nothing more to do.
- **The Docker image** has the CLI inside it, and you sign in from the setup assistant.

The desktop app starts new chats in **Accept edits** mode: file edits go ahead, and anything else
that needs permission is sent to you. The Docker image starts them in **Skip permission checks**,
because the container is the boundary. The default lives in Settings → Runs & spend → Runs →
**Default permission mode**.

## The setup assistant

On the first start, Claudio shows a setup assistant instead of the app. Every step has **Skip**, and
the header has **Skip setup**.

1. **Access** ("Who can open Claudio"): **None** or **Token**. With None, anyone who reaches the port
   can use Claudio: fine on your own computer, not on a network.
2. **Agents** ("Sign in to your agents"): Claude Code with its state. If it is signed out, press
   **Sign in** and pick **Claude account** (open the link, approve, paste the code the page shows)
   or **API key**. An API key bills the API account it belongs to, not your subscription.
3. **Code and work items**: GitHub, GitLab and YouTrack, all optional.
4. **Done** ("Claudio is ready"): a summary of what you set up. Press **Start using Claudio**.

Once finished or skipped, the assistant never comes back. What it covers stays in Settings → Access
& safety, Settings → Claude Code and Settings → Connections.

## Choose a project folder

A chat runs in a folder, and that is where Claude Code reads and writes. You can import the folder
as a project, or point one chat at it.

**Import a project.** A project groups a folder's chats, worktrees and settings on one page. With
none yet, Home says **No project yet**; press **Import your first project**.

1. The Projects page lists the repositories where Claude Code has run the most, under "Start with
   the repositories you already work in". Press **Import** next to one, or **New project**.
2. In the wizard, choose **Local** and a **Directory**, or a **Git URL** to clone into the
   workspace. A local directory left empty creates a new folder in the workspace.
3. Pick a template. **Simple** is a name and a directory with no modules, enough for chats.
4. Press **Create project**.

Every chat that already ran under that folder, from Claudio or from a terminal, joins the project.
While a project is selected in the top bar, New chat starts in its folder.

**Or skip projects.** On New chat you can type any path as the **Working directory**. Left empty, the
chat runs in Claudio's own workspace folder.

## Start the chat

1. Press **New chat** in the top bar (on a phone, the gradient button in the tab bar).
2. Write what you want in the box. The suggestions under **To get started** fill it in for you.
   Drag or paste files onto the box to attach them, and type `/` first to pick a slash command or a
   skill.
3. Check the line under the box: it names the folder the chat runs in. The chips beside it (folder,
   model, permission mode) open the options: **Working directory**, **Model**, **Effort**,
   **Permission mode**, **Account** (with more than one account), **Append to system prompt** and the
   tools. Left alone, the defaults apply.
4. Press **Start**, or `Ctrl/⌘ Enter`. On this page Enter alone breaks the line.

One switch in the options matters: "Answer permission prompts, questions and plans from the panel".
It is on by default. Turned off, whatever would ask you is denied instead.

## What you see

Claudio opens the chat's page, titled with your first prompt.

- **The header**: the title, a pill with the state (**Working**, **Waiting for you**, **Idle**) and
  the ⋯ menu with **Export Markdown**, **Fork** and **Copy chat id**.
- **The transcript**: your message, then the agent's work as steps on a timeline, each one opening
  to its tool calls, and a line saying what the agent is doing right now.
- **A prompt for you.** When the agent needs a permission, asks a question or proposes a plan, the
  prompt appears under the transcript and the chat reads **Waiting for you**. The
  [chats guide](/guides/chats/#answer-a-permission-prompt) covers each kind.
- **The box** at the bottom, with chips for the model, the permission mode, the tool preset and
  MCP. While the agent works you can still write: the message waits for the current turn.
- **The inspector** at the right edge (on a narrow window, behind **Show details**), with
  **Summary**, **Activity**, **Changes** and **Environment**. Changes lists the files the chat
  touched and leads to [the review screen](/guides/reviewing-changes/).

The chat stays in the sidebar's **Live** section while it works, and in **Chats** afterwards. You
can close the tab: the chat keeps running on the server.

## When something is missing

- **"No agent found"** on Home: Claudio looks for Claude Code on your `PATH`. Install it and Claudio
  picks it up by itself.
- **Claude Code is signed out**: sign in from Settings → Claude Code, with the same panel.
- **No list after `/`**: the list comes from the last chat started in that folder, so a new folder
  shows none. A command typed in full still works.

## Where to go next

- [Chats](/guides/chats/): permissions, questions, plans, queued messages, resume and fork.
- [Reviewing changes](/guides/reviewing-changes/): what the chat changed, file by file.
- [Projects and the board](/guides/projects-and-the-board/): tasks, and chats started from them.
- [Accounts and limits](/guides/accounts-and-limits/): more than one Claude account.
