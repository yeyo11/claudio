---
title: Set up a repository with a harness
description: Browse harness libraries, review a harness item by item before it writes, apply it to a project on a new branch, or start a project from a starter.
order: 110
updated: 2026-12-24
group: work
---

A harness is a versioned package, made for one stack, that writes into a repository what helps an agent work well there: instructions, rules, agents, skills, commands, hooks, checks, CI workflows and, for some, a starter that creates the project from zero. It lives in git, where your team and any tool can see it.

Before anything happens, Claudio shows every file a harness writes and everything it makes run, asks about each executable item on its own, and writes to a new branch. Your working copy is never touched.

## Where harnesses come from

Open **Harnesses** in the sidebar (on a phone, in **More**). Every harness of every configured library is a card, and you can narrow the list by text, **Stack** and **Library**.

A fresh install reads one library, the public one at `https://github.com/yeyo11/harnessed-library`. A harness there carries the **Reviewed** mark: it entered by pull request, and its CI checked its permissions, looked for hidden text and measured its quality. A harness from a library you added is marked **Private**, and nobody reviewed it for you.

To add your own library, for example the one Northwind Labs keeps for its stacks:

1. Go to Settings, **Extensions**, **Harnesses**.
2. Write the repository in **Git address** and press **Add library**. Claudio fetches it with your own git and keeps no credential; an address it cannot read is refused next to the field.
3. Set how many days a new version waits before it is offered. The default is 7 days, and a library can be set from 0 to 365. Lower it only for a library you own: the wait gives a bad release time to be found.

The public library cannot be removed. Removing another one leaves what you applied from it in your repositories.

## Read a harness before you use it

A harness's page shows, in this order:

- **What it runs and what it touches**: hooks, scripts, CI workflows, dependencies and tool settings, from its `permissions.json`.
- **Measured quality**: the same tasks run with and without the harness. A difference within the noise reads as "No measurable difference".
- **What it brings** (its **Checks**, **Parameters** and **Starter**) or its **README**.
- The command to apply it outside Claudio, with **Copy the command**, and its **Versions**.

From here, **Apply to a project** opens the project's **Harnesses** tab, and **Create a project** (only for a harness with a starter) opens the new project wizard on it.

## Apply a harness to a project

The project has to be a git repository with at least one commit, because the harness goes to a new branch.

1. Open the project and its **Harnesses** tab. It lists the repository root and, in a monorepo, each package of the workspace. A harness that fits says **Fits** and why.
2. Press **Apply here** (or **Apply at the root**). The review opens in three steps.
3. **What changes**: every file with its diff, and what part of it the harness owns (**whole file**, **section**, **extends**, **first time only** or **keys**). If a file is already there or you edited it, answer under **Needs your answer**: **Keep mine**, **Take the harness's**, **Edit**, **Replace** or **Adopt**.
4. **What runs and what it touches**: each executable item on its own, with its exact text and its sha256. Nothing comes accepted or left out: answer **Accept** or **Leave out** for each one. Leaving one out also leaves out what only exists for it, listed under it, and Claudio works out the plan again.
5. **Branch and confirm**: the branch it starts from, the commit message, what goes in and what is left out. Press **Create branch**, which waits until every item has an answer.

**Branch created** confirms one commit on a new branch named `harnessed/…`; your working copy is unchanged. Merge it or open a pull request for it as for any branch.

Read the text of each hook before you accept it: Claude Code runs a hook in every session, and Claudio's chats and orchestrations do not ask for trust in the folder. A script that runs on apply runs once, in a temporary worktree, with no credentials and a time limit, and its output shows before you confirm.

A plan is kept for an hour. If it expires, the server restarts or the repository moves while you read, Claudio works out a new plan and you review it again. Only one harness operation writes in a project at a time.

## Keep a harness up to date

Each harness on the **Harnesses** tab shows its state: **Up to date**, the new version's number followed by **available**, **Local changes** or **Revoked**.

- **Review update** goes through the same three steps. Your edits are merged with the new version; if they clash on the same line, the review asks you before writing anything.
- **View changes** shows what you changed by hand since it was applied.
- **Remove…** also goes through the review and also writes to a branch.

An item you left out is not a local change. An update leaves it out again without asking, and asks again only when its text changes. The record of what was applied is `harnessed.lock.json` at the repository root: each harness branch writes it, so do not edit it by hand.

## Start a project from a starter

1. Press **New project** and go to the **Harness** step.
2. Choose **With a harness** and pick one under **Harness to start from**. Name the project: the wizard shows the exact command the starter would run in that folder.
3. Accept the command on its own switch. **Create project** waits for it.
4. Press **Create project**. The starter runs, then a review shows what the harness writes and what runs. Here every item must be accepted.
5. Confirm. Claudio writes the harness, makes the first commit and imports the project.

If you leave after the starter ran, its folder stays; nothing else was written.

## Use its checks to verify the agents' work

A harness's checks are commands it sets up, such as `pnpm lint` or `pnpm typecheck`. The **Harnesses** tab lists them under **Checks they set up**. **Use to verify** opens a new orchestration with them filled in as its verification; nothing is verified until you launch it. [Orchestrations](/guides/orchestrations/) explains what verification does.
