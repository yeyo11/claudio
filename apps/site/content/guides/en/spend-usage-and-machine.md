---
title: Watch spend, usage and the machine
description: Read what your chats cost, cap the day's spend, limit what a run may spend, and see whether the machine can take another chat.
order: 140
updated: 2026-12-24
group: safe
---

Claudio keeps three kinds of figures: what the work cost in money, how much of each Claude account's usage limit is spent, and what the machine running Claudio has left. This guide says where each one is, which caps you can set, and what Claudio does when one is reached.

Every cost is the one the Claude Code CLI reports for each execution. On a subscription account it is what the same use would cost on the API, not what you pay.

## Where the figures are

- **Home**: the **Today's spend** and **5 h limit** tiles, and the **Limits**, **Today's usage** and **Machine** widgets.
- **The status bar**: "today" with the day's cost, the account new chats start on with its limit, and, once you set a daily cap, **daily cap** with the share spent.
- **Usage**, in the sidebar: cost over time.
- **Accounts**, in the sidebar: each account's usage windows. See [Accounts and limits](/guides/accounts-and-limits/#read-the-usage).

## The Usage page

1. Open **Usage** in the sidebar.
2. Pick a **Range**: **7 days**, **30 days** (the default), **90 days**, **All time**, or **Custom** with **From** and **To**.
3. Read the **Cost**, **Tokens** and **Chats** tiles, and the **Busiest day** or **Busiest week**.
4. Under the chart, **What to show** switches between cost, tokens and chats, and **Group by** between **Day** and **Week**. **View table** shows the figures as a table.
5. **By project** and **By model** split the spend.

A cost is counted on the day its execution ended, in the server's time zone, and weeks start on Monday. A chat started from a terminal reports tokens only, so it adds to the tokens and never to the cost: a cost the CLI never reported is missing, not zero. Costs recorded before 2026-11-13 are overstated for resumed sessions.

## Set a daily spend cap

The cap is off by default.

1. Open **Settings**, then **Runs & spend**, then the **Daily spend cap** section.
2. Turn on **Limit daily spend**.
3. Enter the **Cap per day, in USD** and press **Save**.

The cap decides whether new work may start; it never stops work that is running. Once today's spend reaches it:

- Automatic work waits for the next day, which starts at midnight in the server's time zone: orchestration tasks, flow runs and schedule slots.
- A chat you start or write to asks first, in **The daily spend cap was reached**. **Send anyway** goes on, and you are not asked again about that chat today. A waiting orchestration offers **Go on today anyway**.
- Work that was already running may end above the cap; the overshoot is shown as over the cap.

A notification comes at 75 % of the cap and another when it is reached. The environment variable `CLAUDIO_DAILY_SPEND_CAP_USD` sets the cap instead of Settings, and a headless Claudio needs it.

## Cost limits on a run

- **Orchestrations**: each task has a **Time limit (minutes)** and a **Cost limit (USD)**, and **Default limits for every task** sets them for the whole graph. The cost limit is passed to the CLI as `--max-budget-usd`, so the CLI itself ends the run. See [Orchestrations](/guides/orchestrations/).
- **A task with no time limit** gets 180 minutes (`CLAUDIO_TASK_MAX_MINUTES`; `0` turns this off).
- **Chats**: the New chat form has no budget field. A chat started through the [REST API](/api/) can carry `maxBudgetUsd`.

## What the machine can take

Claudio starts one Claude Code process per chat, and each may start builds, test runners or browsers. Before a chat starts, Claudio reads the machine's memory and refuses the chat when:

- available memory is below 2048 MB (`CLAUDIO_ADMIT_MEMORY_FLOOR_MB`), or
- memory pressure is at or above 20 % (`CLAUDIO_ADMIT_MEMORY_PRESSURE`).

A busy CPU never refuses a chat. An orchestration task that is refused waits for the memory instead of failing, and when a person's chat is refused, tasks give way for the next 20 seconds so the freed place goes to that person.

The **Machine** widget on Home shows **Memory** free over the total, **Memory pressure** as **Low**, **Rising** or **High**, **New chats** as **Admits chats** or **No new chats** with the figure that refused, and the chats running with their resident memory.

The number of chats at once is the other limit: **Settings**, **Runs & spend**, section **Runs**, field **Runs at once** (8 by default, from 1 to 64). Past it, a new chat is refused and orchestration workers wait for a place.

What an agent starts inside its chat is not capped: the memory check acts before a chat starts, not while it runs. Stopping a chat ends the processes it started too.

## The machine over time

Open **Settings**, then **Runs & spend**, then **Machine**. **Now** shows the current reading. **History** draws **Memory in use**, **Pressure** (memory, CPU and disk, with the line where no chat starts) and **Load, 1 minute** against the core count, over a **Range** of **1 hour**, **6 hours**, **24 hours** or **7 days**. **Chats by memory** lists each live chat with its processes, memory and CPU time.

The server reads the machine once a minute and keeps a week; each point shows the worst minute of its span. A machine without `/proc` keeps no readings and admits chats as if nothing were short.

## Work that outlives a restart

With parked processes, each chat's Claude Code process runs detached from Claudio's server. A restart or an update of the server leaves it running, and the next start takes it back, so a turn in flight finishes in the same process. Parked processes are on in the desktop app's `.deb` and off elsewhere (the container, the AppImage, a source install); `CLAUDIO_PARKED_PROCESSES=on` turns them on.

Without them, a restart stops the chats' processes, and a chat cut in the middle of a turn goes on in a new execution once Claudio is back. A taken-back chat counts against **Runs at once** and the memory check like any running chat. In the desktop app, quitting with **Stop all work and quit** stops every chat for good, parked or not. For how a chat continues after a restart, see [Chats](/guides/chats/).
