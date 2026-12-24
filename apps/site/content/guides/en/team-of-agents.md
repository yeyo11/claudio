---
title: A team of agents on the board
description: Give a project a team of Claude Code agents and switch on the flow by column, so cards are refined, implemented and verified while you approve.
order: 70
updated: 2026-12-24
group: work
---

A project with its Team module on has a team of agents, each with a role: Product Owner, Architect,
Developer, QA and others. With the **flow by column** on, a card that enters a column starts the run of
the role that answers for it: the Product Owner refines it, the Developer implements it, QA verifies it.
Agents move cards, but only you move one to Done, and nothing an agent learns is written down until you
approve it.

The flow needs the **Team** and **Board** modules on, in the project's **Settings** tab; the board is
described in [Projects and the board](/guides/projects-and-the-board/).

## Set up the team

Open the project's **Team** tab. An empty team offers three ways in:

- **Use the template's**: the roles of the project's template. Professional software brings Product
  Owner, Architect, Developer and QA; Research or documentation brings Researcher, Technical writer and
  Reviewer.
- **Ask for a proposal**: the project assistant reads it and proposes a team.
- **Add member**: a role, its model and its agent file.

Each member is an agent file in `.claude/agents/` plus its role, model, **Responsibility**, the paths
it **May write in** and its **Shell commands**. The file is yours: Claudio writes one only where there
is none, and a file you edited is never overwritten (the member says "file edited"). **More roles**
adds the template's optional ones, such as the Silent failure hunter.

Accepting the template's team also gives each column its role, with the flow left off.

## Turn the flow on

1. In the **Team** tab, switch to **Flow**.
2. Under **Who answers for each column**, check the role of each column.
3. Turn **Automatic flow** on and press **Save the flow**.
4. If cards already wait in columns with a responsible role, Claudio asks. **Start them** queues one
   run per card, in board order; **Only new ones** starts nothing for them.

Switching the flow, the Team module or the Board module off cancels the queue and stops what is
running.

## What happens in each column

| Column | Who acts | What it does | When it ends well |
| --- | --- | --- | --- |
| **Backlog** | Product Owner | Completes the description and the acceptance criteria | Moves it to **To do** |
| **To do** | Product Owner | Checks that nothing blocks it | Stays: you move it or orchestrate it |
| **In progress** | Developer | Implements in the item's worktree, on `claudio-task/<key>` | Moves it to **In review** |
| **In review** | QA | Checks each criterion against the worktree | Waits for your approval |
| **Done** | You | Nobody else moves a card here | |

A run starts when a card enters a column: your move, a new card, or the flow's own move to the next
role. A move made by a chat or orchestration working on the card starts nothing, and epics are never
run on.

The Architect answers for no column: it is consulted from a chat. A card shows the role at work with
its step: Refining, Checking, Implementing, Verifying.

## What is automatic and what needs you

Automatic:

- starting the run of a column's role, up to the runs-at-once limit; the rest wait in order;
- the moves in the table above;
- sending a card back: when QA finds a criterion unmet, the card returns to **In progress** with QA's
  comment, and the Developer's same chat resumes. The card shows "bounce 1 of 3".

Needs you:

- turning the flow on, and starting the cards that were already waiting;
- every move to **Done**: **Approve and move to Done**, or **Approve and open PR** in a project whose
  code host is ready, which pushes the branch and opens the pull request. Its merge moves the card to
  Done;
- a card out of bounces, which waits for you with **Approve and move to Done** and **Back to In
  progress**;
- a criterion no run can meet, such as opening a pull request, which QA marks for you to check;
- retrying a failed run with **Retry**;
- every memory proposal.

A move you make always wins: it starts a new round, clears what the card waited for and resets its
bounces. No run may `git push`; the only push is Claudio's own, after your approval.

## Limits and spending

The flow starts paid runs on its own, so its **Limits** card holds three settings:

- **Bounces at most**: 3 when the team came from the template, up to 20.
- **Runs at once** in the project: 2 by default, 1 to 10.
- **Cost per run**: empty by default, which means no limit. A run that reaches it is stopped by the
  CLI and fails, saying so on its card.

**Two rounds without improvement** watches a card that QA sends back with the same criteria unmet
twice: **Observe** (the default) only notes it, **Stop** makes it wait for you, **Off** does nothing.

## Memory, the journal and lessons

Members have no memory of their own. A run may propose an entry for `CLAUDE.md`, the CLI's memory or the
project journal, and it waits under **Proposals** in the **Memory** tab until you approve, edit or
discard it. The journal records items reaching Done and the decisions you add, and every run is handed
its newest entries.

Lessons come from your corrections ("no, use pnpm"). Looking for them is off by default: turn on the
decision point **Look for lessons in your corrections** in Settings → **Decisions** → **Decision
points**, or use **Look for lessons** in a chat's menu. Each lesson waits in the Memory tab, and once
you approve it later runs of the project are handed it.

## Failed runs and restarts

A failed run moves nothing. Its card says why in your words (it reached the cost limit, no account had
quota left, its chat was stopped) and offers **Retry** while the card is still in that column. The
**Activity** section of the Team tab lists every run, with filters for running, failed and sent back.

A run that a restart cut off goes on in its own chat, at most twice. One that hits a usage limit
moves to an account with room, or waits for the reset.
