---
title: Work across several Claude accounts
description: Add several Claude accounts, read how much of each limit is used, and let a chat move to another account before or at a limit.
order: 50
updated: 2026-12-24
group: work
---

Claudio can run on more than one Claude account. Each account gets a configuration directory of its own (its own `CLAUDE_CONFIG_DIR`), and Claudio chooses one for every Claude Code process it starts. When an account nears its usage limit, new work starts on another; when a turn hits the limit, it goes on in the same chat on an account with room.

All of it is on the **Accounts** page, in the sidebar. Claudio signs in, reads usage and switches accounts only through what the Claude Code CLI ships for programs, and never reads a Claude account's credentials.

## What an account is

- **The default account** is the CLI's own login: `~/.claude`, or `CLAUDE_CONFIG_DIR` when it is set. It is listed first, cannot be removed, and shows once it has a credential.
- **Every account you add** lives in its own directory under Claudio's data folder. By default it is **Shared**: it uses the default account's settings, `CLAUDE.md`, agents, skills, commands and hooks. Its card's menu has **Use its own configuration…** to make it **Own**.
- **History is always shared**: a conversation can go on on another account.

## Add an account

1. Open **Accounts** and press **Add an account**.
2. Under **Kind**, pick **Claude account** (a subscription) or **API key**.
3. For a Claude account, **Alias** and **Email** are optional. Press **Sign in**.
4. Follow **Open this page and sign in**, then **Approve the access for Claude Code**. If the page shows a code because the browser could not open on its own, paste it in **Code** and press **Send code**.
5. For an API key, give it an **Alias** (required), paste the key in **API key** and press **Add account**. The key is never shown again.

Signing in as an account that is already there adds nothing; to add a different one, sign out of claude.ai in the browser first, or use another browser profile. An account whose session could not be refreshed reads **Sign-in expired** and offers **Sign in again**; it is out of rotation until you do.

## Read the usage

Each card draws a bar per usage window: **5 hours**, **7 days**, and **7 days · model** when the plan has a weekly limit for one model. Bars are neutral below 60 %, warn from 60 % and bad from 75 % or when exhausted. The card names the plan (**Max**, **Pro**, **Team**, **Enterprise**, **API key**) and where the reading came from: a run, the CLI, or the CLI's cache.

Every turn a chat runs brings a reading. An idle account is as fresh as its last read: press **Refresh**, or open **Accounts** when the last reading is over 10 minutes old, and Claudio asks the CLI (no prompt, no tokens). An API key has no usage limits to read. **Usage history**, lower on the page, charts each account over 24 hours, 7 days or 30 days.

## Switching before a limit

The **Switching accounts** card decides where new work goes:

- **Threshold** (90 % by default): from that share of its 5-hour or 7-day window, an account counts as at its limit and new work avoids it.
- **Next account**: **Least used** (the default) or **In order**, the order set in **The order accounts are taken in**.
- **Use this account**, on a card, makes it **Preferred**: new work starts there while it has room.
- **Hold out**, on a card, takes an account out of rotation until **Return to rotation**.

The choice is made when Claudio launches a CLI process: a new chat, an orchestration task, or a chat whose process had ended. A running process keeps its account.

## At a limit: the turn goes on elsewhere

With **Switch at a limit** on (the default), a turn that hits the limit moves to an account with room and goes on in the same chat. The session already holds your message, so it is not sent again; the transcript reads "At the usage limit, moved to" and the account.

When no account has room, the chat waits for the earliest reset and goes on by itself. The wait says when it resumes and offers **Stop waiting** and **Run now**; writing to the chat also ends it. Orchestration tasks always wait this way. With **Switch at a limit** off, a chat at its limit shows **Wait for the reset** and **Switch account** instead. Every move and wait is listed under **Switches and waits**.

A plan's **Usage credits** are spent only where you allow it per account on the same card (**Never**, the default, **As a last resort**, **Allowed**).

## Pin a chat to an account

In **New chat**, the **Account** field appears once you have two accounts. Leave it on **Automatic**, or pick one to pin the chat to it. A pinned chat stays on its account while that account can run; at a limit it moves like any other.

## Switch the account of a chat

1. In the composer, open **Add and options** (the "+" button) and choose **Account**.
2. Pick an account. One that cannot take the chat says why: **Exhausted until** a time, **Sign-in expired**, **Signed out**, **Disabled**, or "Doesn't offer" the chat's model.

An idle chat moves at once. A working chat moves **When this turn ends**, and **Cancel switch** undoes it until then; work running in the background also makes the switch wait. The transcript says "Switched to" the account. This does not pin an unpinned chat: the rotation can still move it at a limit.

## Models per account

Each account's model list comes from the CLI, read without spending tokens, so it is what that plan offers. The chat's model picker shows the list of the chat's own account. A chat moves only to an account that offers the model it asked for; a chat on `default` runs on any.

When no account with room offers a chat's model, the chat waits. The **Model fallbacks** card stores models you accept as substitutes, but in this version the account choice does not apply them: the chat still waits.

## Rules per project

A project can restrict which accounts work on it: its **Settings** tab, the **Accounts** card, **Add a rule**. There you set **Accounts allowed**, a **Preferred account**, a **Reserve** of headroom and **Stay within one configuration**. See [Projects and the board](/guides/projects-and-the-board/).

## What it does not do

- A running `claude` process is never moved to another account; the next launch is.
- Nothing polls an idle account's usage on a timer.

Spend in money is in [Spend, usage and the machine](/guides/spend-usage-and-machine/).
