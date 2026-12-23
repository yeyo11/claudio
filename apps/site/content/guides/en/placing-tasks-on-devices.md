---
title: Place tasks on your devices
description: Let an orchestration run some of its tasks on your other linked devices, pin a task to one, and follow it or bring it back when a device goes off.
order: 100
updated: 2026-12-24
group: with-others
---

An orchestration started on one of your devices can run some of its tasks on another of yours: the desktop that sits idle while your laptop is busy, for example. Claudio picks the device with the most room, hands the task over through the mesh, and brings the result back to the task's branch here, where the graph goes on as if the task had run locally.

Placement is off by default, and it only moves tasks between devices of the same person. Other people's devices never run your tasks.

## What you need

- Two or more [linked devices](/guides/people-and-devices/#link-another-device-with-the-six-digit-code), on and in each other's version range.
- The same repository added as a project on each device, with an `origin` remote. The branch travels through `origin`; a project whose remote has another name is not placed.
- The **Graph** engine with **Give each task its own git worktree and branch** on. Workflow graphs, graphs without worktrees and tasks with a working directory of their own always run here.
- **The receiving device must take tasks.** Each device has one placement setting, off by default, that decides both whether it places tasks and whether it takes them. There is no switch for it in the app yet: on the device that should take tasks, send `PUT /api/me/placement` with `{ "enabled": true }` to its own API, signed in as yourself (see the [API reference](/api/)). Another device cannot change it for you, and neither can a chat.

## Choose where a graph's tasks run

1. Open **New orchestration**, choose **Graph** as the **Engine** and turn on **Give each task its own git worktree and branch**.
2. Under **Where the tasks run**, choose **Only here** or **On my devices**. The choice starts from this device's setting and is kept for the graph, so a relaunch, a template and a resume use it too.
3. Launch the graph.

**Where the tasks run** only shows on a device that is linked and has at least one other device.

## How Claudio picks a device

For each task, Claudio weighs this device against your others. A device is a candidate only when it is on, serving, in the same version range, holds a clone of the repository, takes tasks, and has a free run slot and 512 MiB of memory free. Its room is a score from free run slots, CPU headroom and free memory. This device gets a head start, because moving a task costs a push, a fetch and a new worktree, so a task leaves only when another device has clearly more room. Claudio asks at most three devices.

A project whose `origin` anyone can read without signing in is never placed on its own: the task's starting point and its result are pushed there (see below). Only a pin sends such a task to another device.

## Pin a task to a device

In the task editor, **Run on** offers **Automatic**, **This device** and each of your devices; a device that is off shows "off" and cannot be picked. A pin is a condition: if that device cannot take the task, the task fails and says why, and it never goes to another device. A full device takes a pinned task and it waits there for a free slot.

A pin needs placement on for the graph: this device's setting on, or **On my devices** chosen in the launch form. With **Only here** and the setting off, a pinned task fails saying placement is off.

## Follow a task on another device

A task that left shows the device's mark on its row and node, with "Runs on" or, for a pin, "Pinned to" and a lock. In the task's body, the fold **Why** followed by the device's name says where the task stands ("Running on …", "Finished on …; bringing its result here.") and how each device fared: "Chosen", "less room", "no clone of the repository", "no free slot", "off", "takes no tasks".

The task's chat runs on the other device. Open it with the device switcher: there, the orchestration is in the normal list with "from" and this device's name. The task's cost counts in the graph's total here, and in the spend of the device that ran it. Stopping the graph here stops the task there.

## When a device goes off

If the device goes off, is revoked or stops answering mid-task, the task becomes interrupted: "Interrupted · … went off in the middle of the task." Claudio never relaunches it on its own, because the device may come back with its work done, and the tasks that depend on it wait. **Retry here** runs it on this device, in its worktree, from the same starting point.

A task that fails for good on the other device fails here too, with the device's name in its reason. Retrying it places it again.

## What travels through your git remote

Claudio pushes the task's starting point (the commit the graph started from, with its dependencies' work merged in) to `refs/claudio/placement/<id>/base` on `origin`, and the other device pushes its result to `refs/claudio/placement/<id>/result`. Both refs are deleted when the task ends. They are not branches, so a normal clone, a branch list and CI do not see them. Claudio pushes with your own git credentials and runs no hooks; agents never push.

Deleting a ref does not withdraw what it pointed at: a host can keep serving a commit by its id for a long time. That is why an unpinned task of a public project stays here, and why pinning one publishes its work, unpushed commits included.

Other limits:

- A placed task runs under the receiving device's guards plus whatever the graph tightens; a graph never loosens another device's guards.
- A graph launched by a chat, or from another device, is never placed and cannot pin.
- One device can have at most 8 placed graphs running or waiting on another.
- The receiving device's daily spend cap applies.
- Placement has been tested between devices on one machine with a local repository, not yet against GitHub or GitLab.

More on graphs, worktrees and the review gate is in [orchestrations](/guides/orchestrations/).
