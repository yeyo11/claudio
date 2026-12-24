---
title: Run an orchestration
description: Split an objective into tasks, run them as parallel agents in worktrees of their own, check the merged branch and open one pull request.
order: 30
updated: 2026-12-24
group: work
---

An orchestration is a graph of tasks, each run by its own Claude Code worker. Tasks on different
branches of the graph run side by side; a task that depends on another starts from its result. At the
end Claudio merges the task branches into one, can check and review that branch, and offers a pull
request for it.

Open **Orchestrations** in the sidebar and press **New orchestration**.

## Plan the graph

The form has two creation modes. **Auto-plan** has a planner agent split your objective into tasks you
edit before launching. **Manual** is for writing the tasks yourself.

1. Write the **Objective**, for example "Add rate limiting to the login route of harbor-api".
2. Pick the **Working directory** (a project, or the wrapper's workspace when left empty) and,
   optionally, a **Model**.
3. Set **Max tasks** (5 by default, up to 12) and press **Generate plan**. The planner is a chat of its
   own: **watch the agent** opens it.
4. When the plan is ready its tasks fill the form. **Re-plan** asks again.

Plans are kept: the ones already generated are listed with **Load**, so a plan lost to a closed tab
is not paid for twice.

### Edit the plan

Each task has an **Id**, a **Name**, a **Model**, a **Prompt** and **Depends on**. **Add task** adds
one and **Remove task** drops it. Under the list a line such as "3 stages in series · core → web →
docs" names the longest chain of dependencies, which sets how long the task phase lasts. Above four
stages a neutral note suggests how to shorten it; it never blocks the launch. The longer advice is in
[Writing an orchestration graph](https://github.com/yeyo11/claudio/blob/main/docs/orchestrations.md).

Then check **Concurrency** (3 agents in parallel by default) and **Attempts per task** (2 by default;
then you decide). Permission mode, engine, synthesis, worktrees, tools, limits and verification are
under **Advanced options**.
**Launch N tasks** starts the graph, and **Save as template** keeps it to run again on another
objective.

## Stages and the engine

The **Graph** engine runs every task as its own Claude Code process. The **Workflow** engine runs
every task as a subagent of one session: cheaper, but every task works in the project directory with
no worktree, so it suits tasks that read, analyse or review.

On the graph's page, **Steps** follows it as its stages, then integration, verification, synthesis and
the pull request; **Graph** shows a board by stage. A task's name opens its chat beside the page, and
**Send a hint** adds one line to what a worker is doing, without stopping it.

## One worktree per task

**Give each task its own git worktree and branch** is on by default with the graph engine. Workers
then never write over each other, nor over the checkout Claudio runs from. The working directory must
be a git repository.

When every task has finished, the task branches are merged into one integration branch,
`claudio/<name>-<id>`; conflicts go to an integrator agent. Afterwards **Remove worktrees** deletes the
directories and keeps every branch.

## Verification and the fixer

**Verify the integration branch** is off by default, and the form shows it only with the graph engine
and worktrees on. Workers run the type check and unit tests; the slow checks run once here, on the
merged branch.

1. Under **Checks**, write one command per line; they run in order. A line that starts with `& ` runs
   at the same time as the line above.
2. **Install step** is **Detected from the lockfile** by default (pnpm, npm or yarn). The other choices
   are **A command of my own** and **None**.
3. **Launch an agent to fix what fails** is on, with 2 **Fixer attempts** per failing command. You can
   set the **Fixer model** and a **Fixer cost limit (USD)**.
4. **Fail the graph when the checks fail** is off, so failed checks are only reported. On, the graph
   ends as failed and no pull request is offered.

## The review gate

**Review the merged branch before it can pass** sits inside verification and is off by default. After
the checks pass, reviewers read the integration branch's diff for correctness (always), tests,
security (**Auto**, **Always** or **Off**) and conventions. A separate verifier checks every critical
or high finding. Only a high or critical finding that is confirmed or uncertain blocks; the rest is
advisory.

A blocking review goes to a fixer, then the checks and the review run again, up to 2 **Fix rounds**.
The **Review budget (USD)** is 5 for the whole gate and the **Budget per run (USD)** is 1; reviewers run
on your account.

A review that has not passed holds the pull request. The verification card offers **Retry the
review**, or **Accept anyway** with a written reason, which a new commit voids. A review that could not
finish is accepted only after a retry that also ends incomplete.

## The pull request at the end

When the integration is merged and the checks have finished, the integration card offers **Push &
open PR** (**MR** on GitLab). Claudio pushes the branch to origin and opens the request through the
`gh` or `glab` CLI signed in on that machine, on your click and never on an agent's. The **Code host** section of the
project's **Settings** tab says whether it is ready.

Claudio then follows it: its CI checks, **Fix failing checks** (nothing is pushed until you press
**Push the fix**) and a merge card where you pick the method and merge. To read the diff first, see
[Review changes](/guides/reviewing-changes/).

## When a task fails, or Claudio restarts

A task that uses up its attempts leaves the graph waiting for you. Its card offers **Retry** (one
more execution of the same chat, told what went wrong), **Retry clean** (a new chat in a new worktree
from the base commit) and **Skip branch** (it and everything that depends on it are given up).

A restart does not stop a graph: interrupted tasks go on in their own chats once Claudio is back, and
a workflow resumes from its cache. A graph that was already integrating or writing its synthesis waits
for **Resume**. A finished graph can **Re-run** one task with everything that depends on it, or
**Edit and relaunch** as a new orchestration.

A graph can also start from the board: see
[Projects and the board](/guides/projects-and-the-board/#from-the-board-to-an-orchestration).
