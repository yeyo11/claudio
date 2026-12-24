---
title: Run chats and orchestrations on a schedule
description: Start a chat or an orchestration on a timetable, decide what happens when runs overlap, and know which runs are skipped and why.
order: 130
updated: 2026-12-24
group: work
---

A schedule starts a chat or an orchestration on a timetable: every weekday at 09:00, every Monday, every 15 minutes. Claudio keeps a history of every slot, with what it started or why it started nothing.

This guide also covers the other kind of scheduled work: turns that the agent in a chat schedules for itself, which live inside that chat's Claude Code process.

## Create a schedule

1. Open **Schedules** in the sidebar and press **New schedule**. With no schedule yet, the page offers **Templates** to start from: **Every morning**, **Every Monday**, **Every 15 min**.
2. Give it a **Name**.
3. Under **When**, pick a **Repeat**: **Every few minutes**, **Every hour**, **Every day**, **Every weekday**, **Every week**, **Every month**, or **Custom expression**, and fill in the hour and minute it asks for.
4. Leave **Time zone** on **The server’s time zone**, or pick another.
5. Choose **If the last run is still going** (see below).
6. Under **What to start**, pick **A chat** and write its **Prompt**, or **An orchestration** with its **Objective** and **Tasks**. **From an existing orchestration** fills the tasks from a graph that already ran. Set the **Working directory**, the **Model** and the **Permission mode**.
7. Press **Create schedule**.

A schedule can also be created, changed or run by the Claudio assistant, through Claudio's MCP tools; see [the guide on the assistant and MCP](/guides/assistant-and-mcp/).

## Read the timetable

The **Cron expression** is built from the fields above it; choose **Custom expression** to write its five fields yourself (minute, hour, day of month, month, day of week). Below it, Claudio says the expression back in words, in the page's language: `0 9 * * 1-5` reads "At 09:00, on Monday to Friday". It also lists the next times it will fire, read in the chosen zone. An invalid expression says "This is not a valid cron expression".

With **Every month**, a month without the chosen day is skipped.

## If the last run is still going

A slot can come due while the run it started last time is still working. You choose what happens:

- **Start anyway** (the default): each slot starts its own run.
- **Skip**: the slot starts nothing and is recorded as **Overlapped**.
- **Queue**: the slot waits and starts when the last run ends. At most one waits; a newer slot takes its place.

The schedule's card shows **Skips overlaps** or **Queues overlaps** when you chose one of the last two.

## Nobody approves permissions

Nobody is at the keyboard when a schedule fires, so a scheduled run is denied any permission its mode does not already allow. The default mode is **Accept edits**: edits go ahead and other tools that need approval are denied. With **Ask**, almost every tool is denied and the form warns you. Pick the mode the task needs, knowing that anything it allows runs unattended.

## Run history and Run now

Each card shows the timetable in words, **Next run** with its date, and **Last run**. Its switch turns the schedule on and off; while it is off the card says **Paused: it will not fire until it is turned on**. Turning it back on starts the clock afresh: the hours it was off are not counted as missed slots.

**Run history** lists each slot with its **Result**: **Started**, **Overlapped**, **Queued**, **Skipped** or **Failed**, with the reason when it did not start, and a link to **Open the chat** or **Open the orchestration**. **Run now** starts the schedule at once, whatever the timetable says, and appears as **Run by hand**. Deleting a schedule removes its history and keeps the chats and orchestrations it started.

## When Claudio is not running

Schedules fire from Claudio's own server. If it is not running when a slot comes due (the machine is off or asleep, or Claudio was quit), that slot is recorded as **Skipped** when Claudio comes back, and nothing is started late. A long outage is one row.

On the desktop app, closing the window leaves the server and the tray running, so schedules go on firing. Quitting stops the server, except while chats or orchestrations are live and you choose **Keep working in the background**; the server then stops two minutes after the last live work ends. An enabled schedule does not count as live work.

## Limits, spend and project rules

- **Usage limits.** A scheduled chat that hits its account's limit moves to another account or waits for the reset, like any chat, while **Switch at a limit** is on. See [Accounts and limits](/guides/accounts-and-limits/).
- **Daily spend cap.** Once today's spend reaches the cap, each slot is skipped with that reason, and **Run now** is refused until midnight or until you raise the cap. See [Spend, usage and the machine](/guides/spend-usage-and-machine/#set-a-daily-spend-cap).
- **Project rules.** When no account the project's rule allows has room, the slot is skipped and recorded; the next slot is judged afresh.
- **A full machine.** A scheduled chat refused a place (every run slot taken, or memory short) waits for one for up to 30 minutes, then its slot is recorded as **Failed**.

## Turns a chat schedules for itself

The agent in a chat can schedule its own later turns with Claude Code's `CronCreate` tool, or the next turn of a `/loop`. Claude Code keeps those jobs inside the chat's process, and they fire only while that process runs. Claudio shows them in a strip above the composer, **Scheduled turns**, with each prompt, whether it runs **Once**, is **Recurring** or is a **Loop wakeup**, and the next time.

- Claudio keeps the chat's process running for them for up to 24 hours after you last wrote to the chat (`CLAUDIO_SCHEDULED_KEEP_MS`). Writing to the chat extends it. A turn set later is marked **After the keep-alive limit: may not run**.
- **Cancel** asks the agent to delete the job, which costs a short turn.
- The transcript marks each **Scheduled task fired** or **Scheduled task dropped**.
- Orchestration workers and flow runs start with `CLAUDE_CODE_DISABLE_CRON=1`, so they cannot schedule turns.

For anything further out than a day, use a schedule on the **Schedules** page: it starts a new chat on its timetable and leaves no process waiting.
