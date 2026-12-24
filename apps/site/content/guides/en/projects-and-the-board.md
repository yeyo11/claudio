---
title: Projects and the board
description: Make a directory a project, switch on its board, and follow its work items through five columns as chats and orchestrations work on them.
order: 60
updated: 2026-12-24
group: work
---

A project is a directory Claudio knows, usually a git repository: its chats, worktrees and cost are
grouped under it. With its Board module on, it also gets a board of work items, the tasks the project
needs done, in five fixed columns. Chats and orchestrations that work on an item move it along, and
you keep the last word.

## Create or import a project

1. Open **Projects** and press **New project**.
2. Say where the project comes from: a local directory, a **Git URL** to clone, or no directory at
   all, which creates a new one in the workspace.
3. Choose a template. **Simple** is a name and a directory with no modules; **Professional software**
   turns every module on with a team of four roles; **Library or package**, **Research or
   documentation** and **Custom** sit in between.
4. Check the modules the template preselected, and the **Key prefix** in the summary. For harbor-api
   it is `HA`, so tasks are called `HA-1`, `HA-2`…
5. Press **Create project**. **Propose team, resources and tasks** is on for every template but Simple:
   the project assistant reads the project and proposes a team and first tasks, which you accept one by
   one. Nothing is written until you do.

On a first start, the Projects page offers the directories that already hold the most chats, each
opening the same wizard. A directory imported before modules existed has every module off.

## Modules

A project has four modules: **Board**, **Team**, **Documents** and **Shared memory**. Turn them on or
off in the project's **Settings** tab, under **Modules**. Switching one off hides it and keeps its
data; switching it on again brings everything back. **Board**, **Team**, **Documents** and **Memory**
are tabs of the project page that exist only while their module is on. The team is the subject of
[A team of agents](/guides/team-of-agents/).

## The board and its columns

Open **Tasks** in the sidebar, or the **Board** tab of a project. The columns are **Backlog**, **To
do**, **In progress**, **In review** and **Done**. They are fixed, and so are the types (**Epic**,
**Story**, **Task**, **Bug**) and the priorities (**Low**, **Medium**, **High**, **Urgent**). There
are no dates, estimates or sprints.

A column can have a limit, set in the project's **Settings** tab under **Board limits**. A move over
it still succeeds; the column says "Over the limit: 4 of 3" in the warn colour. Epics never count
towards a limit. **Done** shows its newest cards and ends in **Show N more**.

To move a card, drag it. From the keyboard, Space picks it up, the arrows carry it, Space drops it and
Escape puts it back. A card opens its item in a panel beside the board; **Open as a page** gives it a
page of its own.

### Work items

Press **New task** (or `N`, or a column's `+`) and give it a type, title, description, column,
priority, assignee, epic, milestone, labels and acceptance criteria. Relations (**Blocks**, **Blocked
by**) are added once the item exists. An item's page also lists the chats and orchestrations that
worked on it, the changes on its branch with **Review the changes**, and its activity and comments.

Other ways to make items:

- **Create a task from this message** in a chat message's menu puts the message in **Backlog**.
- **Suggest tasks** on the board has the project assistant read the project and propose items, each
  with its reason; only the ones you include are created in **Backlog**.
- **Import issues** brings issues from GitHub Issues, GitLab Issues or YouTrack, once the project's
  **Settings** tab names a tracker under **Issues**.

## Filters and views

The toolbar has a search (`/` focuses it) and a chip per filter: **Type**, **Priority**, **Label**,
**Assignee**, **Epic** and **Milestone**, plus **Project** when the top bar's project selector is on
All projects. A chip that is on carries an ✕ to take it off, and a board that matches nothing offers
**Clear the filters**.

Filters stay in the address, so a filtered board can be linked, and in the browser, per project: the
board you come back to is filtered as you left it. Each project, and All projects, keeps its own set.

The switch beside the toolbar changes the view:

- **Board**, the columns;
- **List**, the items grouped by column, one row each;
- **Milestones**, the milestones with their progress, open and closed, without dates.

With All projects selected every card names its project, and no column shows a limit.

## Work on an item

**Work on it** on an item's page opens the options of a new chat and starts a chat on the item, in its
own worktree on branch `claudio-task/<key>`. An epic and an item in **Done** cannot be worked on, and
while a chat works on the item the action becomes **Open its chat**.

The item then moves by itself: to **In progress** when a turn of its chat starts, to **In review**
when a turn ends well. Those moves follow three rules: they only go forward, they never take an item
out of **Done**, and a move you made since the turn began wins over them.

**Move to Done** is your approval; no agent moves an item there. In a project whose code host is ready
(`gh` or `glab` signed in), an item in **In review** can **Open PR** instead: Claudio commits what is
left, merges the default branch into the item's branch, pushes it and opens the pull request. When it
is merged, the item moves to **Done** on its own.

## From the board to an orchestration

1. Press **Select** and choose the items. Epics, done items and items of another project cannot be
   chosen, and each says why.
2. Press **Orchestrate**. The orchestration form opens with one node per item, and a node waits for
   the node of any item that blocks it.
3. A blocker you left out of the selection shows as a warning before launch, since the graph cannot
   wait for it. Launch as in [Run an orchestration](/guides/orchestrations/#plan-the-graph).

While a node runs, its card carries the live rail and says what the agent is doing.
