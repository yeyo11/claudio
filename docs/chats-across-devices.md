---
created_at: 2026-12-20T20:00:00Z
updated_at: 2026-12-20T20:00:00Z
tags:
    - mesh
    - devices
    - chats
    - security
    - feature
---
# My chats when one of my devices is off

When one of **my own** devices is off, its chats and orchestrations do not vanish from "All my
devices" on the others. A chat stays listed, dimmed, with its last known state ("Off · seen 2 h ago");
it opens read only from a copy this device keeps; and **Continue here** makes a new chat on this device
from that copy, with the whole conversation as its context, after saying what was left behind on the
device that is off. Once that device comes back, its chat says where it was continued.

This is for one person's devices only. Another person sees a transcript only when its owner shares
that chat, and Claude account logins never travel. The design, the owner's decisions and the spikes are
in [plans/chats-across-devices.md](plans/chats-across-devices.md); the screens are described in
[devices-ui.md](devices-ui.md#chats-of-a-device-that-is-off).

**Words.** The *origin* is the device a chat lives on. A *copy* is what another of my devices keeps of
it. A *continuation* is the new chat made from a copy.

## How it works

Every device pulls from every other one, over the gateway between my devices
([mesh-devices.md](mesh-devices.md)); no device writes on another, and the daemon is not involved
beyond forwarding. While the mesh is enrolled and running, a `CopyPuller`
(`packages/core/src/copies/puller.ts`) visits each device that is on, every 15 s (every 5 min when the
connection goes through a relay), the first round 2 s after start:

1. `GET /device-copies/manifest`, with `If-None-Match`: an idle device costs one small `304`. The
   manifest lists the origin's chats and orchestrations with their summaries, sizes and git readings;
   its rows replace this device's rows for that device in one transaction.
2. For each chat whose files moved, newest first, one file at a time: `GET
   /device-copies/chats/:id/file` with `Range: bytes=<size here>-` and `check`, the SHA-256 of the last
   64 bytes held. A match appends what is new (`206`); a mismatch means the file was rewritten, and it
   is read again from byte 0 (`200`) into a `.part` renamed over the copy once whole. A transcript is
   served only up to its last newline, so a copy never ends in half a line, and a copy is never written
   past the size its manifest offered.
3. `GET /device-copies/continuations`: the chats of other devices that device continued, so the origin
   (and any third device) learns of a continuation at its next round after coming back.

While a device answers, the lists across devices use its live answer as before. When it does not
(`off`, `version-mismatch`, `error`, or `revoked`), they use the rows: each item carries `lastKnown: {
seenAtMs, state, copy }` and is served as stale (`alive: false`, `state: 'idle'`, what it was doing in
`lastKnown.state`), so it never matches a `working` or `waiting` filter and its requests never reach
the bell. `copy.state` is `whole`, `behind` (the device went off before the end was copied), `none`,
`too-large`, `evicted` or `excluded`, with `upTo`, the time the copy reaches.

**What can be lost** is what a chat wrote in its last 15 s before the device went off (5 min over a
relay). The copy's page says up to when it goes, and "The end is missing" when it is behind.

## The switch

One setting, `<data>/device-copies.json`, `{ "keep": boolean }`: **Keep my other devices' chats here**,
on the Tú page (`PUT /me/device-copies`). With no file, a desktop or a laptop keeps them and a server
does not. Off, the lists still work (they weigh about 1 MB a device) but nothing is copied, read or
continued here (`copies.off`). The Tú card also shows the space the copies take against the cap, the
low-disk line, and per device what is kept, with **Delete** (`DELETE /me/device-copies/:device`).

Everything else is a constant, said on screen and never set.

## The caps

| Bound | Value | When it is reached |
| --- | --- | --- |
| Listed | The origin's 300 newest chats of its own list active in the last 30 days, and its 50 newest orchestrations | Older ones are not in the manifest |
| Age | 30 days since the chat's last activity | Its files and row go |
| One chat | 128 MiB; a main transcript larger than that is not copied at all | `too-large`, still listed |
| All copies | 1 GiB, shared fairly between devices | A device past its share loses the files of its least recently active chats; their rows stay, `evicted` |
| Free disk | under 5 GiB where the copies live | Nothing more is copied, the Tú page says so; the lists go on |

A device that lies about its sizes or times can only push out its own chats, never another device's:
each device's share is counted apart, and the manifest's times are clamped to the moment of the pull.

## What travels, and what never does

**Travels**, to my own devices only:

- the summary of each listed chat and orchestration (what the origin's own list shows), with the
  chat's last reported totals, so a continuation's first turn is billed only itself;
- of each Claude Code chat (not the assistant's and not a confined chat, which are listed as
  `excluded`: what they may do is fixed by the device that started them), the main transcript first,
  then its `subagents/` and `tool-results/` files, then its attached uploads, until the chat's cap;
- a git reading of each folder with chats active in the last 24 h: the remote without credentials, the
  subpath, branch and head, the newest pushed ancestor, the count of unpushed commits, and the count and
  first 50 paths of changed files, with the time it was read.

**Never travels**: housekeeping chats, `/v1` API chats and orchestration workers (not in the manifest
at all); the environment, `.env` files, the vault and any secret Claudio keeps; Claude account logins;
the origin's permission mode, tools, MCP servers and guards; the uncommitted or unpushed code itself.
A secret a tool printed *inside* a transcript travels as it is: masking it would change the context.

A chat deleted on its origin is hidden here at the next manifest and its files go a day later. A device
that was revoked deletes every copy it keeps of the others when it hears of it; the others keep a
revoked device's copies, readable and continuable, for 30 days or until the person deletes the device
on Tú.

## Continuing here, and the code left behind

`GET /me/device-copies/:device/chats/:id/continue` answers the plan and starts nothing but a fetch;
`POST` starts it (`201` with the new chat). The dialog shows, in this order:

1. **What was left behind**, from the origin's last git reading and with its time: "1 unpushed commit
   and 1 uncommitted file stayed on PC-Rati (as of 14:32). They will not be here.", the files in a fold;
   "Everything was pushed as of 14:32."; or "It is not known…" when there is no reading. It never says
   nothing was left without the time of a reading: an edit made just before closing the lid can be
   missing.
2. **Where it opens.** This device's projects that are clones of the same repository (by normalized
   remote) and hold the chat's subpath. The branch is fetched from the remote (30 s, no prompt, no hook);
   a new worktree under `.claude/worktrees/` starts at the remote branch's tip when it holds the pushed
   head, else at the pushed head, else at the default branch, said as a warning. It takes the same
   branch name when no local branch has it and it is not the default branch, so the work can go to the
   same pull request; otherwise `<branch>-continued-<4 characters>`. The other choices are the project's
   working copy as it is, or any folder. Claudio never clones, moves a branch, stashes or pushes.
3. **The first message**, required, and the mode, the model and the tokens the first answer reads
   again, with no prompt cache.

Then the copied transcript is staged in this device's CLI projects folder under its own id, the CLI is
started with `--resume <source> --fork-session --session-id <new>` in the chosen folder, and the staged
file is removed once the CLI has made its own copy (or the start failed; a crash is cleaned at the next
boot). The new chat runs as a new chat here would: this device's account rotation, permission mode,
tools, MCP servers, guards and daily spend cap. Its first message carries a block Claudio adds for the
agent, in English, drawn folded in the transcript:

```text
<continued-from-device>
This conversation was started on another machine (PC-Rati) and goes on here, on PC-Yeyo.
Its working directory was /home/me/app; it is now /home/me/app/.claude/worktrees/feat-login.
Absolute paths, running processes, background tasks and temporary files of the other machine do not exist here.
This checkout starts at 1a2b3c4 of feat/login.
Left behind there as of 2026-12-20T14:32:00.000Z: 1 unpushed commit and 1 changed file (README.md).
Do not assume those changes exist: check before building on them.
</continued-from-device>
```

The new chat's `derivedFrom.device` names the origin. The origin's chat gains `continuedOn` (device,
name, chat, time) once it pulls this device's continuations, and shows a notice with a link; it is not
locked. Two devices continuing one chat make two forks on two branches, both listed on the original:
histories are never merged, that is git's job. A laptop that was only suspended wakes with its CLI
still running and that turn goes on; the notice turns warn and offers Stop. A turn its shutdown cut is
not resumed by itself when the chat was continued elsewhere: at boot the core waits up to 10 s for the
other devices' continuations before resuming cut turns.

## Files on disk, and who can read them

| What | Where | Mode |
| --- | --- | --- |
| The setting | `<data>/device-copies.json` | written atomically |
| Copied transcripts and sidecars | `<data>/device-copies/<device>/projects/copy/<chat>.jsonl`, `…/copy/<chat>/subagents/…`, `…/copy/<chat>/tool-results/…` | folders 0700, files 0600 |
| Copied uploads | `<data>/device-copies/<device>/uploads/<id>/payload…`, `meta.json` | the same |
| Rows: lists, pulls, continuations, file versions | `device_chats`, `device_orchestrations`, `device_pulls`, `device_continuations`, `device_copy_files` in `wrapper.db` | the database's 0600 |
| A staged transcript, while a continuation starts | `<CLAUDE_CONFIG_DIR>/projects/<folder slug>/<source chat>.jsonl` | 0600, removed once the CLI has its own copy |

The copies are plain files, private to the user, exactly as the CLI keeps the originals; they are not
in `~/.claude/projects`, so they never pass for local chats in Claudio's list, in usage or in the
CLI's own `/resume`. **Each device that keeps copies is one more place where my conversations can be
stolen from**; disk encryption is what protects a stolen machine. No route gives the copies to a chat's
token, but an agent running commands as the person's user can read the files, as it can read every
local transcript. Only another of my devices (`device:<id>` through the gateway) may call
`/device-copies/*`; `/me/device-copies/*` refuses a chat's token, a forwarded request and everyone
under auth mode `none`. The full reasoning is in
[security-model.md](security-model.md#copies-of-my-other-devices-chats).

## Troubleshooting

| What you see | Why, and what to do |
| --- | --- |
| A device that is off has no rows, only "PC-Rati is off" under the list | It was never pulled: it went off before this device kept copies, or runs a Claudio too old to serve `/device-copies` (`404`). Its rows appear once it has been on alongside this one |
| "No copy on this device" on a row | The switch is off here, the chat is excluded (assistant, confined), too large, or was evicted by the 1 GiB cap. Tú shows what each device's copies take |
| "Low disk space: no more chats are copied" | Under 5 GiB free where the data directory lives. Existing copies stay readable; free space and copying resumes at the next round |
| "The end is missing" on a copy | The device went off before the last bytes were pulled. It can still be continued, from what is here |
| The lists or the copies answer `forward.needs-auth` | Auth mode is `none` on this device: nothing is pulled or served until authentication is on |
| Tú shows an error for a device | The last round's error (`GET /me/device-copies`, `devices[].error`): a timeout, a refusal, a malformed manifest. Each device is pulled on its own; the others go on |
| "This device does not have the repository" | No project here is a clone of the chat's remote. Choose another project or a folder, or import the repository first |
| "The branch could not be brought from its remote" | The fetch failed (no network, no credentials): it starts from what is here, said in the dialog |
| The start fails with the CLI's words | The CLI refused the copied session; the staged file is removed and the copy stays readable. A newer CLI on the origin is warned about in the dialog |
| The original still works while its continuation runs | Expected when it was only suspended, or on another network: both may run. The original's notice offers Stop |

The browser spec `e2e/specs/devices-off-chats.spec.mjs` runs the whole path on two peers; it needs
5 GiB free where the e2e sandbox lives, the copies' own floor, and stops with that message otherwise.

## Related

[[plans/chats-across-devices.md]] · [[devices-ui.md]] · [[mesh-devices.md]] · [[mesh-daemon.md]] ·
[[mesh-profile.md]] · [[security-model.md]] · [[rest-api.md]] · [[plans/people-projects-mesh.md]] ·
[[transcript-listing.md]] · [[plans/survive-restarts.md]]
