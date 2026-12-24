---
title: People, devices and shared projects
description: Link your Claudio installs into one set of devices, share a project's board with other people, and manage its members and invites.
order: 80
updated: 2026-12-24
group: with-others
---

Each Claudio install is a device. Create yourself on one, link the others, and they recognise each other with nothing to paste: you open one device's pages from another, list the chats of all of them, and your Claude Code configuration follows you. From there you can share a project's board with other people, each working from their own clone and their own Claudio.

This runs on `claudio-mesh`, a program that ships with Claudio. Linking and sharing are signed with your **personal key**, and every signature waits for you to confirm it on screen.

## Before you start

The desktop `.deb` and AppImage and the Docker image carry `claudio-mesh`; a source install needs it built and named with `CLAUDIO_MESH_BIN`, and a vault key in `CLAUDIO_SECRET_KEY`. Linux arm64 and macOS arm64 binaries are release assets only; nothing packages them. When something is missing, **You** in the sidebar reads **unavailable** and its page says why, with **Check again** where a restart helps.

## Create yourself on the first device

1. Open **You** and choose **Create me here**.
2. Fill in **Your name** and **This device's name**, then **Create**.
3. In **Save your recovery file**, type a passphrase of at least 12 characters, choose **Download the file** and confirm with **Create the file**.

Claudio keeps no copy of `claudio-recovery.json`. If you lose every device, it is the only way back: **Recover from a file** on a new install.

## Link another device with the six-digit code

1. On a device that holds your personal key, open **You** and choose **Link a device**. The dialog shows a QR code, **Copy the code** and a countdown.
2. On the new device, open **You**, choose **Link to my other Claudio**, fill in **This device's name** and **Code from your other Claudio**, and choose **Link**. It shows six digits.
3. On the first device the request appears. Choose **Approve** and type the six digits. Three wrong codes refuse the request.
4. **Can link and revoke devices** is off by default. Turn it on only if this device should get your personal key.
5. **Next** shows what the new device takes: the tools switch (plugins and MCP definitions) and **Claude Code's and Claudio's settings**, both on. **Secrets** are switched on one by one, later, on the new device.
6. **Approve**, then **Link** in **Confirm with your personal key**. An unconfirmed signature expires after 90 seconds and changes nothing.

A device's "⋯" has **Rename** and **Revoke**. Revoking is final; linking that machine again makes a new device.

## Your devices as one

- **The device switcher**, the top bar's first crumb, lists every device with its state. Picking one loads its pages here; the status bar offers **Back to** this device.
- **Chats** and **Orchestrations** have **This device · All my devices**. With **Keep my other devices’ chats here** on (the default on a desktop or a laptop), a chat of a device that is off opens as a read-only copy, and **Continue here** carries it on as a new chat.
- **The bell** gathers permission requests under **On your other devices**, with **Allow** and **Deny**.
- **Update all my devices** says what each device would do before it starts. **Keep my devices up to date** runs it hourly; it is off by default and never installs an older version.
- **What follows you to** this device lists your plugins, MCP definitions, user files and settings. Claude account sign-ins never travel.

> Reaching another device needs authentication on this Claudio. Under **Authentication mode** **None** (Settings → **Access & safety**), its pages, the lists, the bell and the copies are refused: "this Claudio asks for no sign-in: protect it with a token".

## Share a project with other people

The project must be a git repository with a remote (`upstream`, else `origin`, else the only one), on a device that holds your personal key.

1. Open the project's **People** tab and choose **Share this project**. Confirm with **Sign**.
2. Maya, created on her own **You** page, sends you a way to name her: the code from **Copy the request** (in **Projects** → **Join a shared project**), or her person id from **Copy your person id**.
3. Choose **Invite**, then **Paste their request** or **Paste their person id**. Set **Name** and **Role**: **Member** reads and writes the board, **Viewer** reads only. **Create the invite** and confirm with **Sign**.
4. Hand it over as **Text** or **QR**. It works for Maya only and expires in 7 days.
5. Maya adds her clone in **Projects**, pastes the invite in **Join a shared project** and chooses **Open the invite**. She picks **Your copy of the repository**, sees which of her items will be shared, and chooses **Join**.
6. Claudio asks how tasks should reach her: **By hand**, **With the flow** or **With an agent**. **Later** leaves it for Settings → **Sharing**.

## Members, roles and leaving

The owner's **People** tab lists each member with their devices, pending invites with **Withdraw**, and a role select per member with **Remove from the project**. A removed member keeps their items; nothing they change counts any more.

Anyone else has **Leave the project**. Leaving is per device: the items stay here as this project's own, and you stay a member on your other devices until the owner removes you. The owner cannot leave.

The project's Settings → **Sharing** holds the owner's **Intake policy** and your own **My intake**.

## What travels between people

| Travels to every member | Stays on your device |
| --- | --- |
| Type, title, description, status, order | The item's number and key |
| Priority, labels, the people assigned, acceptance criteria | Team roles among the assignees |
| Epic, milestone, blocking relations, comments | Links, worktrees, branches, pull requests |
| Journal decisions and notes, the channel, claims | Your chats and their transcripts |

The board travels encrypted in git refs under `refs/claudio/v1/` on the remote, which a normal clone does not fetch, and live between devices that are on. Only a person moves an item to Done, and shared items are never deleted. How agents work together on top of this is in [agents that coordinate](/guides/agents-that-coordinate/).
