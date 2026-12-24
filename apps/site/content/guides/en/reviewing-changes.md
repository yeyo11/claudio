---
title: Review the changes
description: Read what a chat, an orchestration task or an integration branch changed, file by file or edit by edit, with the reason each change was made.
order: 40
updated: 2026-12-24
group: work
---

Claudio has one screen for reviewing what an agent changed, inside the app: no editor to open, no
command to copy. It reads a chat, one task of an orchestration, the integration branch that merges
an orchestration's tasks, or the branch of a task on the board.

Only what changed carries colour: syntax stays muted, unchanged lines are dimmed, and each changed
line gets one thin rail.

## Open the review screen

Other screens show a compact summary (the totals, the branch, one line per file with `+/−`, the
latest edit and its reason). Press **Review the changes** there.

- **A chat**: the inspector's **Changes** tab.
- **An orchestration task**: the task's work panel on the orchestration page.
- **The integration branch**: the card "What the integration branch changes" on the orchestration
  page.
- **A task on the board**: the changes on its branch, on the task's page.

While the agent still works, the screen says "updates by itself" and follows new edits.

## Result and Step by step

The screen has two lenses, under "What to see".

- **Result** is the net change against the branch's base, file by file. It needs a branch to
  compare: a chat in a worktree of its own (such as one started with **Work on it** from a task), an
  orchestration task with its own worktree, a task's branch or the integration branch.
- **Step by step**, for a chat or an orchestration task, replays every edit the agent made (`Edit`,
  `Write` and the like), oldest first, each with its patch. It reads them from the transcript, so it
  works outside git too.

A chat that works outside a git worktree opens on Step by step, and the screen says why Result is
not offered. The edits of a chat's subagents are not listed in Step by step.

## Choose which work

On Result, the menu under the title ("Which work") narrows what you compare:

- **All the work**: everything since the base, the default.
- **Commits**: one commit of the branch.
- **Not committed yet**: what is on disk, uncommitted.

The header shows the branch, its base, the counts and a change fingerprint, one segment per file.

## Reading, Unified or Side by side

Each file is drawn in one of three modes. Press `m` to cycle them.

- **Reading**, the default: the file as it is now. New lines carry the rail, and what was removed
  folds into a pill such as `−2` on the rail. Click the pill, or press `o`, to open it in place.
- **Unified**: before and after interleaved, with both line numbers.
- **Side by side**: before and after face to face. It needs about 1,100 pixels of room for the
  diff, and is not offered for a file that was only added or only deleted, nor on a phone. Below
  that it falls back to Unified.

The mode is remembered in this browser. A diff over 5,000 lines is shown as blocks only.

## Move through the files

The file map on the left lists the changed files by directory, with their status and `+/−`, and
marks what is not committed yet and what Claude Code is editing now.

- **Seen** marks a file as reviewed, and the map counts how many you have seen. Seen is kept in this
  browser only; a file that changes again becomes unseen.
- The block rail beside the diff draws the file to scale, with a mark per change block.

| Key | What it does |
| --- | --- |
| `j` / `k` | Next or previous block |
| `n` / `p` | Next or previous file |
| `v` | Mark as seen and go to the next |
| `m` | Change the mode |
| `o` | Open or fold what the block removed |
| `[` | Show or hide the file list |
| `/` | Filter the files |
| `←` / `→` | Previous or next step, on Step by step |

## The why next to each change

- On Result, a file a chat or task edited has "Why this file changed": what the agent wrote before
  the latest step that touched it, with **See the steps**. When that does not explain the change, the
  line says so.
- On Step by step, each edit shows "What Claude Code wrote just before this edit", and **See it in
  the conversation** opens the chat at that point. **Show the steps of** filters by file, and **See
  how it ended up** jumps to that file on Result.
- A risky step carries **High risk** or **Medium risk** with its reasons, such as **Irreversible**
  or **Outside the working directory**.

In the chat, the files a step edited appear under it as chips that open that step here.

## Comments from the pull request

When the integration branch or a task's branch has an open pull request (or merge request), its
review threads from GitHub or GitLab appear next to their lines. You can **Reply**, **Resolve** or
**Reopen** each thread. Resolved threads are folded; those left on an older commit read outdated.

On a task's branch you can also write your own review:

1. Press a line: its button reads **Add a note on line N**.
2. Write the note, or press **Suggest a change** to propose replacement lines, then press **Add to
   the review**. Only you see it until you submit.
3. On the task's page, the **Your review** block gathers every note. Press **Submit review**, and
   pick **Comment** or, on GitLab, **Comment and approve**.

Requesting changes is not offered; on GitHub, approving is done on GitHub (**Open on GitHub**).
**Address with an agent**, on the task's page, hands unresolved threads to an agent.

On the integration branch of a graph with the review gate on, the map counts each file's findings.

## What you can do from here

The screen does not stage, revert or commit. It offers:

- **Copy the patch** of the whole scope; per file, **Copy the path** or **Copy this file's diff**.
- Go back to the chat, the task or the orchestration to ask for a fix, interrupt, or send a hint
  ([chats](/guides/chats/), [orchestrations](/guides/orchestrations/)).

The address keeps the file, the mode, the scope and the step, so a link opens the same view.
