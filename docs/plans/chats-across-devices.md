---
created_at: 2026-12-20T08:38:27Z
updated_at: 2026-12-20T17:00:00Z
tags:
    - plan
    - mesh
    - devices
    - chats
    - security
    - persistence
---
# Plan: my chats when one of my devices is off

**Status, 2026-12-20: built.** All five tasks are merged (#325): the server side
(reviewed for security), the screens, and the browser spec of the whole path. What it does now is
described in [chats-across-devices.md](../chats-across-devices.md); this plan stays as the record. What
is left: the owner's run on the two PCs (task 5's last line) and spike 6. The departures from the
plan are [listed](#departures-found-while-building). The owner's answers are
[below](#the-owners-answers-2026-12-20).

## What the owner decided (2026-12-20)

After running two laptops over the mesh: when one of **my own devices** is off, its chats and
orchestrations must not vanish from "All my devices", and I must be able to carry on elsewhere. All
three steps ship before the [mesh plan](people-projects-mesh.md) closes:

1. They stay listed, dimmed, with their last known state and "off · seen 2 h ago".
2. A chat of an off device can be read here, read only.
3. **Continue here** opens a copy (a fork) of the chat on this device with its whole context, says
   before starting what was left behind, and marks the original as continued here.

This amends §2 and §7.6 of the mesh plan ("transcripts: no, per device") **for the person's own
devices only**. Nothing changes for other people: a teammate sees a transcript only when its owner
shares that chat. Claude account logins still never travel.

**Vocabulary.** The *origin* is the device a chat lives on. A *copy* is what another of my devices
keeps of it. A *continuation* is the new chat made from a copy.

## What is known

**Spiked (2026-12-20).** A session JSONL written by CLI 2.1.327 on PC-Rati, put under
`<CLAUDE_CONFIG_DIR>/projects/<slug of another cwd>/` on PC-Yeyo, was resumed by CLI 2.1.353 with
`claude -p --resume <id> --fork-session` from that cwd: full context, a new session id, the original
file unchanged. Not tested: subagent files, attachments, a newer CLI's file read by an older one, very
long sessions, compaction ([spikes](#remaining-spikes)).

**Read in the code.**

| Fact | Where | What it gives this design |
| --- | --- | --- |
| A device that is off is skipped: status `off`, no items | `gather`, `packages/core/src/mesh/device-views.ts` | Step 1 is filling that gap from rows |
| `SessionStore` reads only under `config.projectsDir` | `packages/core/src/sessions.ts` | A second store over another root reads copies with the same code |
| It goes on from a byte offset when the last 64 bytes before it still match | `goesOn`, `fingerprint` | The same rule makes the replication incremental |
| `ChatManager.fork` takes a source it does not know, with the folder to run in, and imposes the new id (`--resume A --fork-session --session-id B`) | `packages/core/src/chats.ts`, `providers/claude-code/args.ts` | Continuing is today's fork plus a file put in place |
| The CLI's totals are cumulative, and a fork starts from its parent's | `session-totals.ts` | The origin's last totals must travel, or the first turn here is billed the whole chat |
| `/api/me/*` is refused to a device actor; `/placement/*` takes only `device:<id>` | `deviceForbidden`, `placement/target.ts` | Both access classes this needs exist |
| `Range`, `If-None-Match` and `ETag`, `Content-Range` pass the daemons' header allowlists | [mesh-daemon.md](../mesh-daemon.md#forwarding-between-my-devices) | No change to the Rust daemon |
| A relay refuses an answer over 4 MiB, at 64 KiB/s on n0's relays | same | Pieces of 1 MiB, small manifests |
| A person's turn cut less than an hour ago goes on by itself at the next start | `restart-resume.ts` | The origin could redo what I continued elsewhere ([below](#the-origin-comes-back)) |

**Measured on PC-Yeyo** (514 transcripts, orchestration workers included): 1.35 GB of main transcripts
(median 1.9 MB, p95 5.4 MB, largest 98 MB) and 1.74 GB of subagent files (the largest chat takes 930 MB
with them). Its disk was 96 % full, 10 GB free. So caps and a free-space floor are part of the design.

## The design in one picture

```text
origin (on)                                         this device
  GET /device-copies/manifest       <--- pull ---   rows: device_chats, device_orchestrations
  GET /device-copies/chats/:id/file <--- pull ---   files: <data>/device-copies/<device>/projects/copy/
  GET /device-copies/continuations  <--- pull ---   rows: device_continuations

origin (off)
  All my devices ......... from the rows
  Reading ................ a SessionStore over the copied files
  Continue here .......... copy -> the CLI's projects folder -> ChatManager.fork -> a row
```

**Everything is a pull, by each device from each other, over the gateway that exists.** No device
writes on another, and the daemon is not touched.

## Decisions

### D1. The last known lists are SQLite rows, filled by the same pull

One row per chat and per orchestration, with the summary the origin's own list serves. While a
device answers, the views use its live answer as today; when it does not (`off`, `version-mismatch`
or `error`), they use the rows.

| Rejected | Why |
| --- | --- |
| Saving what `GET /me/devices/chats` last saw | It would hold a list only if somebody had that screen open before the device went off |
| A JSON file per device | These are records that accumulate and change one by one: rows, by the project's rule |
| Asking a third device for its copy | A second hop, refused by the gateway's one-hop rule, and that device may be off too |

A stale chat never claims to be live. The server serves it with `alive: false`, no execution, no
activity and `state: 'idle'`, and puts what it was doing in `lastKnown.state`. A `state=working` or
`waiting` filter therefore never matches it, and its waiting requests never reach the bell.

### D2. Replication: pull, by byte offset, over the gateway

Each device runs a `CopyPuller` while the mesh is enrolled and running. Per online device in the API
range, every **15 s** (every 5 min when `via` is `relay`):

1. `GET /device-copies/manifest` with `If-None-Match`. `304` ends the round; an idle device costs one
   small request.
2. The rows are replaced by the manifest's in one transaction.
3. For each chat whose size or time moved, newest first and one file at a time:
   `GET /device-copies/chats/:id/file?path=&check=` with `Range: bytes=<size here>-`, at most 1 MiB
   per answer. `check` is the SHA-256 of the last 64 bytes held. It matches: `206`, and the bytes are
   appended. It does not (the file was rewritten): `200` from byte 0, written beside and renamed over.

A `.jsonl` is served only up to its last newline, so a copy never ends in half a line. The offset is
the local file's size, and a round cut anywhere resumes by itself. A copy is never written past the
size its manifest offered: what the chat wrote since is the next manifest's, so a chat being written is
never mistaken for a rewritten one. What each file was completed against (the origin's size and mtime)
is kept in `device_copy_files`: when the manifest offers another version, the origin is asked again
whatever the copy's size, so a transcript rewritten shorter or with the same size is fetched again
(as far as `check`, the last 64 bytes, can tell), and a `.part` of another version is thrown away,
never renamed over the copy.

| Rejected | Why |
| --- | --- |
| Push from the origin | Needs a write route that lets one device put files on another, an outbox and retries per device. A pull needs none, and the reader knows what it lacks |
| The daemon's signed log (as the profile, 1 MiB per item) | Made for small facts with several writers. A transcript has one writer, grows to 98 MB and would be sealed, signed and stored twice; and the crate would change |
| Git refs | Conversation text on a forge, which never forgets an object (§7.6d) |
| Copying on shutdown | A laptop that is closed, crashes or runs out of battery gets no shutdown |
| Whole files each time | A working chat of 5 MB would move 20 MB a minute |
| Following the origin's event stream | Less delay, but a stream per device to keep alive and recover. 15 s is enough; revisit if it is not |

**What can be lost** is what the chat wrote in its last 15 s (5 min over a relay), and the screen says
up to when the copy goes.

### D3. Which chats, which files, how long

**Listed**: what the origin's own chat list shows (origins `claudio` and `external`), the 300 newest
with activity in the last 30 days; and its 50 newest orchestrations of the same period. Each summary
carries its last execution only, so a manifest stays near 1 MB, under the relay's 4 MiB.

**Copied**: of those, every Claude Code chat except the assistant's and the confined ones.

| Never in the manifest | Why |
| --- | --- |
| Housekeeping (`internal`) | Not the person's, and keeps no transcript |
| `/v1` (`api`) chats | They belong to an API client, which cannot follow them to another device |
| Orchestration workers | Not in the list today, and most of the gigabytes. Their graph's row says how each ended |

The assistant's and confined chats are listed, with `copy.state: 'excluded'`: what they may do is
fixed by the device that started them.

**Files of a chat**: the main transcript; then `subagents/` and `tool-results/`, then its attached
uploads, until the chat reaches its cap. The main transcript goes first because it alone is the context.

| Bound | Value | When reached |
| --- | --- | --- |
| Age | 30 days since the chat's last activity | Files and row deleted |
| One chat | 128 MiB; a main transcript over it is not copied at all | `copy.state: 'too-large'`, still listed |
| All copies | 1 GiB, shared fairly between devices | A device past its part loses the files of its own least recently active chats; their rows stay, `evicted` |
| Free disk | under 5 GiB | Nothing more is copied and the Tú page says so; lists go on |

**The shares.** Each device gets an equal part of the cap, and what one does not need goes to those that
need more. A chat weighs the bytes its copy holds here; a listed chat weighs at least what it would
need whole, and only inside its own device's part. A device that lies about its sizes or its times can
therefore only push out its own chats, never another device's. The manifest's times are clamped to the
moment of the pull, so a date in 9999 neither ranks first nor escapes the 30 days.

These are constants, not settings. The one setting is `device-copies.json`, `{ "keep": boolean }`: keep
copies of my other devices' chats here. Its default is question 1. Off, the lists still work (they
weigh about 1 MB), and nothing can be read or continued.

**Deletion on the origin.** The manifest is the truth: a chat that is not in it is hidden here at once
and its files and row go a day later. No tombstones are needed. The day is for a transcripts folder
that is briefly missing (an unmounted disk, another `CLAUDE_CONFIG_DIR`); besides, an origin that
cannot read its folder answers `503`, never an empty manifest. A chat deleted while this device is
off goes at its next pull. The CLI's own clean-up and a headless image's retention reach the copies the
same way.

**A revoked device**, two sides:

- *The device that was revoked*, on `identity.revoked`, deletes every copy it keeps of the others. A
  stolen machine kept offline never hears of it: that is the limit.
- *The others* keep its copies, since a lost laptop is exactly when I need them. `presence.list` leaves
  it out, so the views add it from the rows with status `revoked`. The copies go by age, or at once when
  the person deletes the device from the Tú page (`mesh_forgotten_devices`). See question 4.

### D4. At rest: plain files, private to the user

`<data>/device-copies/<device>/` is 0700 and its files 0600, exactly as the CLI keeps the originals.

| Rejected | Why |
| --- | --- |
| Sealing the files | The reader works by byte offset over plain files, so sealing means a second reader or a decrypted temporary. The key would sit in the same user's reach ([mesh-devices.md](../mesh-devices.md#what-remains)), and this device's own transcripts lie in the clear next to it. Disk encryption is what protects a stolen machine. Question 3 |
| `~/.claude/projects` as the home of copies | They would pass for local chats in Claudio's list, in usage and in the CLI's own `/resume`, and the CLI's clean-up would delete them |

The cost is plain: **each device that keeps copies is one more place where my conversations can be
stolen from**, with whatever secrets the tools printed in them. The security model says so.

### D5. Reading: the same transcript code over another root

`CopyReader` holds one `SessionStore` per device with `projectsDir` set to
`<data>/device-copies/<device>/projects`, created on first use. Pages, search and subagents are then
the code a local chat uses. The `Chat` around them comes from the stored summary plus the subagents
read with `live: false`, with `control.mode: 'readOnly'`.

In the web the page is `/device-copies/<device>/chats/<id>` **of this device**, which hands
`@claudio/chat-ui` a client whose chat calls go to the copy's routes; the package already reaches the
server only through the client it is given. It has the transcript, search and subagents. It has no
composer, no Changes, no logs and no task output: those live on the origin's disk.

Rejected: serving copies under `/d/<device>/…`. That address means "the device itself" and writes to it;
a page that looked the same and silently was a copy would mislead.

When the device comes back while a copy is open, a line offers the live chat. The page does not jump.

### D6. Continuing: today's fork, with the file put in place first

`POST /me/device-copies/:device/chats/:id/continue`:

1. **Place.** Choose the folder ([D7](#d7-the-project-the-branch-and-what-was-left-behind)).
2. **Stage.** Copy the main transcript and its sidecars into the CLI's
   `projects/<slug of the folder>/`, under its own id. A file with that name already there is never
   overwritten: `409 copies.already-here`.
3. **Fork.** `ChatManager.fork(sourceId, …)` with this device's folder, the origin's title and model,
   and the origin's last reported totals. The CLI gets `--resume <source> --fork-session
   --session-id <new>`.
4. **Record.** The `device_continuations` row, written before step 2 as `staging`, becomes `started`.
5. **Clear.** The staged files are removed once the CLI confirmed the copy (where `forkFrom` is cleared
   today), or when the start fails. At boot a `staging` row clears what a crash left.

While staged, the source id is in a `hidden` set of the main `SessionStore`, so it never shows as a
local chat.

| Rejected | Why |
| --- | --- |
| Rewriting the session id in the file and resuming it as ours | Writing the CLI's own format by hand |
| Resuming the same id here | Two devices would hold one session with two histories, and the original could not be told from the copy |
| A separate `CLAUDE_CONFIG_DIR` for it | No sign-in, no plugins, no MCP servers |
| A summary or handoff note in a new chat | Not the whole context, which is the decision |

**What the new chat runs with**

| | |
| --- | --- |
| Account | Chosen here by this device's rotation. Account ids differ between devices |
| Permission mode, tools, MCP servers | Those of a **new chat here**. The origin's mode never travels: a device's loosened guard stays on it, as with the profile (§7.6c). The dialog shows the mode |
| Model, effort | The origin's when this account offers the model, else the default; changeable in the dialog |
| Guards, daily spend cap | This device's, as for any start (`spendGate`) |
| Uploads | Images and PDFs are inside the transcript. Other files are imported into this device's `UploadStore` and their new paths given in the note below |
| Environment, `.env` files, secrets, the vault | **Nothing.** Only files of the list in D3 travel, and the origin's environment is in none of them |

Two things are said, not solved. A transcript may contain a secret a tool printed, and it travels as it
is: masking it would change the context. And the first turn reads the whole conversation again, with no
prompt cache: the dialog shows how many tokens that is, from the summary's `context.used`.

**The first message** is the person's, required, with a block Claudio adds in English, drawn folded as
the attached-files block is:

```text
<continued-from-device>
This conversation was started on another machine (PC-Rati) and goes on here, on PC-Yeyo.
Its working directory was /home/me/app; it is now /home/me/code/app/.claude/worktrees/….
Absolute paths, running processes, background tasks and temporary files of the other machine do not exist here.
This checkout starts at 1a2b3c4 of feat/login. Left behind there: 2 unpushed commits and 3 changed files (src/a.ts, …).
Do not assume those changes exist: check before building on them.
</continued-from-device>
```

### D7. The project, the branch and what was left behind

**The origin records it while it is on.** For each distinct working folder of the manifest's chats
active in the last 24 h (10 folders at most, each at most once a minute, 5 s per git call), the manifest
carries `git`:

| Field | From |
| --- | --- |
| `remote`, `subpath` | `originUrl` without credentials; the project's place inside the repository |
| `branch`, `head` | the checkout |
| `pushedHead` | the newest ancestor of `head` that a remote-tracking ref holds |
| `unpushed` | `git rev-list --count HEAD --not --remotes` |
| `changed`, `paths` | `git status --porcelain -z`: the count, and the first 50 paths |
| `atMs` | when it was read |

After 24 h without activity the last reading stays, with its time. It is a reading and not a watch: an
edit made by hand just before closing the lid can be missing, so the screen always says "as of 14:32",
and "not known" when there is none. It never says "nothing was left behind" without that time.

**Here**, `GET …/continue` answers the plan and starts nothing:

1. **Project.** The projects whose `origin` is the same repository (`normalizeRemote`, as placement)
   and that hold `subpath`. One is chosen; several are offered. With none, the person picks another
   project or folder, or imports the repository first with the flow that exists. Claudio never clones on
   its own.
2. **Branch.** `git fetch` of that one branch from `origin` (30 s, no prompt, no hook, the branch name
   checked with `check-ref-format` and the ids as hexadecimal). If `head` came with it, the commits
   were pushed after the last reading, and they are not counted as left behind.
3. **Start commit**: the remote branch's tip when it contains `pushedHead`; else `pushedHead`; else the
   default branch, said as a warning.
4. **Place**: by default a new worktree under `.claude/worktrees/`. It takes the **same branch name** when
   no local branch has it and it is not the default branch, so that the work can be pushed to the same
   pull request; otherwise `<branch>-continued-<4 characters>`. The other choice is the project's checkout as it
   is: nothing is checked out there, and what differs is said. A chat with no repository gets a folder the
   person picks.

Nobody's branch is moved, nothing is stashed, and no agent or route pushes. With the fetch failing (no
network, no credentials), the dialog says so and starts from what is here.

Rejected for now: carrying the uncommitted work itself, as a `git bundle` through the gateway. It would
leave nothing behind, but it moves untracked files that may be secrets and needs its own
apply-and-conflict screen. `git` in the manifest is where it would be added.

### D8. The mark on the original, and several continuations

Each device serves `GET /device-copies/continuations`: the chats of other devices it continued in the
last 90 days (ids and times, no text). Every device pulls it from every other one each round, whatever
its `keep` setting and even under auth mode `none`. A row always takes its `by_device` from the actor
that answered, never from the body.

So the origin learns it at its first round after coming back, a third device learns it too, and nothing
has to be delivered or retried. Rejected: a `POST` to the origin with an outbox, which needs
both at once.

`ChatSummary` gains `continuedOn?: { device, name, chatId, at }[]`. The origin's chat shows a notice
with a link to the new chat under `/d/<device>/…`; **it is not locked**. The new chat's
`derivedFrom` gains `device?: { id, name }`, and its link opens the copy, or the live chat when the
device is on.

**Two devices continuing one chat** make two forks on two branches. Both are listed on the original.
Histories are never merged: that is git's job, through the branches. The dialog says when the chat was
already continued and offers to open that chat first.

### The origin comes back

Its core may be about to continue by itself the turn its shutdown cut (under an hour,
`continueCutTurns`). Two agents would then do the same work. So on a device that is enrolled with other
devices, `restartResume` waits until each of them has answered with its continuations, asking again as they
connect (none is connected yet when the server starts), **10 s at most**, and its existing `held` check also answers true for a chat continued elsewhere. That
chat then offers Resume, like an old cut. With no answer in 10 s it goes on as today.

A laptop that was only **suspended** wakes with its CLI still running, and that turn goes on. Claudio does
not stop it: the notice appears within a round, and the person has Stop. The dialog warns of this when
the chat was working when last seen.

## API

Types in `packages/shared/src/types.ts`:

- new: `DeviceCopyManifest`, `DeviceCopyChat` (`summary`, `reported`, `git`, `files`),
  `DeviceCopyFile`, `DeviceCopyGit`, `DeviceContinuation`, `DeviceContinuePlan`,
  `ContinueDeviceChatRequest`, `DeviceCopiesView`, `UpdateDeviceCopiesRequest`;
- `MyDeviceChat` and `MyDeviceOrchestration` gain `lastKnown?: { seenAtMs, state, copy }`, absent on a
  live item; `copy` is `{ state, upTo }` with `whole`, `behind`, `none`, `too-large`, `evicted` or
  `excluded`;
- `MyDeviceReach` gains `revoked`; `ChatFork` gains `device?`; `ChatSummary` gains `continuedOn?`.

All fields are optional or additive, so `API_VERSION` stays. A device too old to have
`/device-copies` answers 404: it has no last known list, and its line in "All my devices" is today's.

**Served to my other devices.** Class `person`, and the handler takes only a `device:<id>` actor
(`403 copies.devices-only` for anyone else, the owner included), as `/placement/*`:

| Route | Answers |
| --- | --- |
| `GET /device-copies/manifest` | The lists, sizes and git readings; `ETag`, `304` |
| `GET /device-copies/chats/:id/file?path=&check=` | A piece of one file; `path` is one of the manifest's, never a path of the disk |
| `GET /device-copies/continuations` | What this device continued of others' chats |

**The person's, on this device.** Class `person`, under `/me`, so a chat's token gets
`403 chat-forbidden` and another device `403 forward.device-forbidden`. They also use
`gatewayCallerRefusal`, as the views do: under auth mode `none` they answer `403 forward.needs-auth`,
and neither lists nor chats are pulled. Otherwise turning authentication off would open another device's chats
to every process of the machine.

| Route | Does |
| --- | --- |
| `GET /me/devices/chats`, `/me/devices/orchestrations` | As today, plus the last known items |
| `GET /me/device-copies/:device/chats/:id` | A `ChatDetail`, paged (`limit`, `before`) |
| `GET …/chats/:id/search`, `GET …/chats/:id/subagents/:agentId` | As a local chat's |
| `GET /me/device-copies/:device/orchestrations/:id` | The last known `OrchestrationSummary` |
| `GET …/chats/:id/continue` | The plan: projects, branch, start commit, what was left, earlier continuations |
| `POST …/chats/:id/continue` | Starts it (`spendGate`); `201` with the new chat |
| `GET`, `PUT /me/device-copies` | The setting, what each device's copies take, the last round and its error |
| `DELETE /me/device-copies/:device` | Deletes that device's copies here |

Each gets its summary, tag and class in `routes.ts` and its row in `rest-api.md`.

**Audit.** On this device, every write, as today. On the origin, one row the first time a device takes
any piece of a chat, whatever the file or the offset it asks from, as `device:<id>`; once per device and
chat while the origin's process runs. A row per piece or per round would bury the audit under four lines a minute.

**A chat's token and the files.** No route gives another device's copies to a chat. An agent that runs
commands as the person's user can still read the files, as it can read every local transcript today; no
file mode changes that. The security model records it as the same known limit.

## Database

One migration, the last of `MIGRATIONS` when it lands:

```sql
CREATE TABLE device_chats (
  device      TEXT NOT NULL,
  chat_id     TEXT NOT NULL,
  entry       TEXT NOT NULL,          -- DeviceCopyChat as JSON, read whole
  updated_at  TEXT NOT NULL,          -- the chat's last activity: order and age
  seen_at     TEXT NOT NULL,          -- the last manifest that held it
  missing_at  TEXT,                   -- the first complete manifest that did not
  copy_state  TEXT NOT NULL,
  copied_to   TEXT,                   -- when the copy last caught up
  bytes       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device, chat_id)
);
CREATE INDEX device_chats_recent ON device_chats (updated_at DESC);
CREATE TABLE device_orchestrations (
  device TEXT NOT NULL, orchestration_id TEXT NOT NULL,
  summary TEXT NOT NULL, created_at TEXT NOT NULL, seen_at TEXT NOT NULL, missing_at TEXT,
  PRIMARY KEY (device, orchestration_id)
);
CREATE TABLE device_pulls (
  device TEXT PRIMARY KEY, name TEXT NOT NULL, etag TEXT, pulled_at TEXT, error TEXT
);
CREATE TABLE device_continuations (
  by_device TEXT NOT NULL, chat_id TEXT NOT NULL,          -- the new chat, and where it is
  source_device TEXT NOT NULL, source_chat TEXT NOT NULL,
  state TEXT NOT NULL,                                      -- staging, started
  staged_path TEXT, staged_ino INTEGER, staged_size INTEGER, -- the file the staging made
  at TEXT NOT NULL,
  PRIMARY KEY (by_device, chat_id)
);
CREATE INDEX device_continuations_source ON device_continuations (source_device, source_chat);
CREATE TABLE device_copy_files (
  device TEXT NOT NULL, path TEXT NOT NULL,
  done_size INTEGER, done_mtime INTEGER,                    -- the version the copy was completed against
  part_size INTEGER, part_mtime INTEGER,                    -- the version its `.part` is of
  PRIMARY KEY (device, path)
);
```

`device_pulls` keeps the name because a revoked device is in no list any more. Progress per file is the
file's size; `device_copy_files` only says which version of the origin's file that size belongs to.
Deleting a device's copies deletes its rows in all but `device_continuations`. A device keeps at most
300 missing chat rows and 50 missing orchestration rows, the newest: one that names new chats every
round does not fill the table. At boot a `staging` row removes its file only when that file still has
the inode and size the staging recorded: a crash between the row and the copy never removes a file
that was there before.

## The screens, in words

Restyles of what exists: `.drow` rows, the transcript page, `Dialog`, the Tú page's rows. The owner's
rule stands: a short preview round before the build, choices recorded, `/ui-review` before done.

| State | es | en |
| --- | --- | --- |
| Row of an off device (dimmed, off glyph, no live mark) | Apagado · visto hace 2 h | Off · seen 2 h ago |
| Its last state, when it was not idle | Estaba trabajando · Te esperaba | Was working · Was waiting for you |
| Device that does not answer, or out of range | Sin respuesta · visto hace 5 min | Not answering · seen 5 min ago |
| Lost device | Revocado | Revoked |
| Row with nothing to open | Sin copia en este dispositivo | No copy on this device |
| Copy's notice | Copia de PC-Rati, solo lectura. Llega hasta las 14:32. | Copy from PC-Rati, read only. It goes up to 14:32. |
| Copy that is behind | Falta el final: PC-Rati se apagó antes de copiarlo. | The end is missing: PC-Rati went off before it was copied. |
| The device came back | PC-Rati ya está en línea · Abrir el chat | PC-Rati is online again · Open the chat |
| Action, primary | Continuar aquí | Continue here |
| Dialog title | Continuar en PC-Yeyo | Continue on PC-Yeyo |
| Left behind | En PC-Rati quedaron 2 commits sin subir y 3 archivos sin confirmar (a las 14:32). Aquí no estarán. | 2 unpushed commits and 3 uncommitted files stayed on PC-Rati (as of 14:32). They will not be here. |
| Nothing known | No se sabe si quedó código sin subir en PC-Rati. | It is not known whether unpushed code stayed on PC-Rati. |
| Nothing left | Todo estaba subido a las 14:32. | Everything was pushed as of 14:32. |
| It was working | Estaba trabajando: si PC-Rati solo está suspendido, seguirá al despertar. | It was working: if PC-Rati is only asleep, it goes on when it wakes. |
| Place | Nuevo worktree desde feat/login · La copia de trabajo, como está | New worktree from feat/login · The working copy as it is |
| No project here | Este dispositivo no tiene el repositorio. Elegir otro proyecto · Importarlo | This device does not have the repository. Choose another project · Import it |
| Already continued | Ya se continuó en PC-Yeyo hace 1 h · Abrir | Already continued on PC-Yeyo 1 h ago · Open |
| Original, once back | Continuado en PC-Yeyo hace 2 h · Abrir | Continued on PC-Yeyo 2 h ago · Open |
| Tú page, switch | Guardar aquí los chats de mis otros dispositivos | Keep my other devices' chats here |
| Low disk | Queda poco espacio: no se copian más chats | Low disk space: no more chats are copied |

- The dimming keeps text at 4.5:1 in both themes: a quieter token, never opacity.
- Off is quiet, not warn: nothing is wrong. What was left behind is warn, with its icon.
- Nothing moves on a stale row: no spinner, no live rail, no cyan.
- An orchestration opens its board as last seen, with the off notice. Its tasks' chats do not open.
- On a phone the dialog is a `Sheet`, and the notice's action sits under its text.

## Failure modes

| What happens | What the person gets |
| --- | --- |
| The device goes off in the middle of a pull | A copy up to its last whole line, marked as behind; it can be continued |
| It was never pulled (off since before this shipped) | Today's line under the list, with no rows |
| The origin is on but unreachable (another network) | The same as off. "Continue here" works, and both may run: the dialog's warning covers it |
| The origin's clock is wrong | Times come from the origin's files and may look odd; order suffers, data does not |
| The transcript was rewritten (an edit by the CLI) | `check` fails and the file is read whole again |
| The CLI here is older than the file's | Unknown until spike 3. Until then the dialog warns when the origin's `cliVersion` is newer |
| The CLI refuses the copied session | The start fails with the CLI's words, staged files are removed, the copy stays readable |
| Claudio crashes while staging | At boot the `staging` row removes the files |
| The account here has no room | As any start: it waits or is refused, and the copy is untouched |
| The disk fills | Copying stops at the floor, and existing copies stay |
| The same repository twice here | Both are offered |
| The branch is checked out here already | A new branch name; nobody's checkout moves |
| The origin chat went on after the copy (it was asleep) | Both exist; the original shows the notice |
| A compromised device of mine | It can read the others' chats through the gateway today; copies add those of devices that are off. A path it serves is matched against a fixed pattern with no dot segments and never follows a link, ids are checked as UUIDs, and sizes are held to the caps. What it sends is bounded too ([below](#another-device-is-hostile-input)) |
| An origin that freezes, or drips its answer | That device's turn ends at its deadline; the other devices, the housekeeping and a revocation never wait for it |

## Another device is hostile input

A security review of the built copies (2026-12-20) found how one device could harm another's copies or
this device; each is fixed with a test. The rules they settled:

- **A manifest is held to what an origin lists**: 300 chats, 50 orchestrations, 2 000 files a chat; every
  string at most 8 KiB, the git reading's fields to their own lengths; times clamped to the pull. A chat
  summary must have the shape the reader and the lists read (the fields they dereference, with their
  types), or the entry is dropped; what is missing gets its empty value.
- **Each device is pulled on its own.** A round only starts the devices' turns. Every request has a
  deadline (60 s, head and body), a turn has a budget (3 min), a piece that brings nothing new or a
  second start from byte 0 ends that file's turn. On `identity.revoked` what runs is stopped, then the
  copies go; `DELETE /me/device-copies/:device` stops that device's turn and waits for it before deleting.
- **The sweep counts what is held**, shares the cap fairly, removes the files of a chat that became
  excluded or too large (whatever `keep` says), files that left a chat's entry, and files and folders no
  row stands for. It leaves alone a device whose turn is in flight; that turn clears its own room.
- **Continue** marks the chat before it awaits anything, so two at once never both start; undoes the
  worktree and its branch on any failure after they were made; and never reads another device's subpath,
  error text or upload metadata with a regex or a read that grows with it.
- **git readings** run with `core.fsmonitor=false`, as continuing does: a reading never starts a command
  the repository names.

## What amends the mesh plan and the other documents

Done by the last task, in the same pull request (2026-12-20), with the reference page
[chats-across-devices.md](../chats-across-devices.md):

- [people-projects-mesh.md](people-projects-mesh.md): §2 "Visibility", the last row of §7.6's table, and
  §13 item 3, which gains the three steps;
- [mesh-profile.md](../mesh-profile.md) "What never travels": transcripts do, by this path, not in the profile;
- [mesh-devices.md](../mesh-devices.md), [devices-ui.md](../devices-ui.md), [security-model.md](../security-model.md)
  (copies at rest, the limit on agents' file access), [rest-api.md](../rest-api.md), the design system and the glossary.

## Left out

- Carrying uncommitted or unpushed code (D7).
- Relaunching an off device's orchestration here, and its workers' transcripts (question 2).
- Copies of other people's chats: never by this path.
- Searching across the copies, or giving them to the memory search.
- Answering a permission or sending a message to a device that is off.

## The owner's answers (2026-12-20)

1. **Which devices keep copies:** desktops and laptops by default, servers not, with the switch on Tú.
2. **An orchestration of an off device:** its board as last known, nothing else.
3. **At rest:** plain files only the person can read.
4. **A revoked device:** its chats stay, readable and continuable, for 30 days or until it is deleted.

## The screens, as the owner chose them (2026-12-20)

From a preview with two or three options each.

1. **The list: 1 A.** Rows of an off device stay in their place by time, in the quiet text tone (never by
   opacity), with the power icon instead of the state dot and "Off · seen 2 h ago" under the device. A
   chat that was working says "Was working"; one already continued says where and links to it; one with
   no copy here says so. No live colour, nothing moves.
2. **Reading: 2 B.** The place of the composer holds a bar: it is a copy, up to what time, and "Continue
   here"; a "Copy of PC-Rati" chip in the header. When the device is back the bar says so and opens it there.
3. **Continue here: 3 C.** What was left behind first (warn, the files in a fold) or "Nothing to lose"
   (ok); then one sentence with where it opens and "Change"; the first message; the mode, the model and
   the tokens the first answer reads again. Also: no data, already continued, the repository is missing.
   A sheet on a phone.
4. **The original: 4 A.** A notice over the chat and the word in the list, with "Stop" when the device was
   only asleep and its turn goes on. Continued twice is said as such.

## Spikes run (2026-12-20)

With `--model haiku` and throwaway folders, between CLI 2.1.353 (PC-Yeyo) and 2.1.327 (PC-Rati).

- **1, self-contained.** A fork answers about the first message after its source is deleted, also when
  the source goes 1.5 s after the start. Staged files are removed when the first result arrives.
- **2, sidecars.** With the main file alone, the fork quotes the finished subagent's result. Sidecars are
  not staged. Resuming that subagent from the fork was not tried.
- **3, an older CLI.** 2.1.327 forks a file written by 2.1.353 and has its context.
- **5, cut in the middle.** A file that ends on a `tool_use` forks, and the agent says what was left half done.
- **4, long and compacted.** Against a local stand-in for the model, with no request to the vendor: a 98 MB
  conversation compacted six times loads in under 1 s, and the CLI sends only what follows its last
  compaction, so a copy costs no more context than the original. The fork's own file starts at that
  compaction; what came before stays readable in the original. Neither `get_context_usage` nor the time to
  a real first token was compared.

## Departures found while building

- **The note was not drawn folded.** D6 draws the `<continued-from-device>` block folded, as the
  attached files are; the screens left it in the person's words. The browser spec found it, and task 5
  fixed it in `@claudio/chat-ui` (`splitContinued`, a plain `.fold` titled "Continued from PC-Rati:
  what Claudio told the agent"), outside the files its row owns.
- **The fake CLI forks like the CLI.** With a transcript kept, `--resume <id> --fork-session` now starts
  the new file with the parent's lines, read from the folder where a continuation stages them, and logs
  whether it found them. Without it no browser spec could see that the continuation has the copied
  context.
- **The spec switches `keep` on itself.** The fake daemon reports no device kind (`presence.setKind` is
  not one of its methods), so the default cannot be relied on; the spec sets the person's switch through
  `PUT /me/device-copies` when it is off.
- **The free-disk floor reaches the tests.** Under 5 GiB free nothing is copied, by design, and the e2e
  sandbox lives in `TMPDIR`: on a machine whose `/tmp` is a small tmpfs the spec cannot pass. It stops
  at once with that reason instead of timing out; it was run with `TMPDIR=/var/tmp`.

## Remaining spikes

Spikes 1 to 5 are above.

6. **Cost of the pull.** On the two PCs, one chat working for 10 minutes: bytes, CPU and the manifest's
   time on the origin with 300 chats; the same through the owner's relay. Pass: under 1 % of a core when idle.

## Tasks

Five at most, files disjoint. 1 first; 2 and 3 side by side; 4 from the contract of 1; 5 last.

| | Task | Owns | Model | Verified by |
| --- | --- | --- | --- | --- |
| 1 | **Contract and origin.** Types, migration, setting, rows, every route registered, manifest, file pieces, git readings, wiring in `Core`. The puller, reader, continue and continuations as typed stubs | `packages/shared/src/types.ts`, `packages/core/src/db.ts`, `packages/core/src/index.ts`, `packages/core/src/copies/{index,settings,store,source,git-facts}.ts`, `apps/api/src/routes/device-copies.ts`, `apps/api/src/app.ts`, `apps/api/src/openapi/*`, `docs/rest-api.md`, their tests | opus | `verify` (types, unit, OpenAPI drift). Tests: only a device actor reads; a path outside the pattern refused; `206` and `200` by `check`; never half a line; excluded chats absent; git readings on a real repository (dirty, unpushed, never pushed, detached) |
| 2 | **Pull, lists and reading.** The puller, caps, deletion, revocation, last known items, the reader | `packages/core/src/copies/{puller,reader,housekeeping}.ts`, `packages/core/src/mesh/device-views.ts`, `apps/api/src/routes/device-views.ts`, their tests | opus | Two cores over the fake daemon pair: B off, its chats listed and read from A; offset, rewrite, cut round, eviction, deletion after a day, low disk, revoked on both sides; a chat's token and a device actor refused; nothing pulled under `none` |
| 3 | **Continue.** The plan, the worktree, staging, the fork, the note, continuations, the wait at restart | `packages/core/src/copies/{continue,continuations}.ts`, `packages/core/src/{chats,chat-service,sessions,live-chat,chat-records,restart-resume}.ts`, their tests | opus | With the fake CLI and two clones of a bare repository: start commits, branch names, left behind, totals (the first turn is billed only itself), default mode instead of the origin's, staged files gone after success, failure and crash; a cut turn not resumed when continued; then one real run on the two PCs |
| 4 | **Screens.** Previews for the owner, then rows, copy page, dialog, notices, the Tú switch | `apps/web/`, `packages/ui/`, `packages/chat-ui/`, `docs/design-system.md`, `docs/design-system/` | sonnet | Web tests for every state in both languages; invariants; `/ui-review` in both themes and on a phone |
| 5 | **Whole path and documents.** The browser spec and the documents above (built: `e2e/specs/devices-off-chats.spec.mjs`, [chats-across-devices.md](../chats-across-devices.md)) | `e2e/`, `docs/` except what 1 and 4 own | sonnet | `verify` with `gates: ["e2e"]`, whole suite. Then the owner's run: PC-Rati off with an unpushed commit; listed, read and continued on PC-Yeyo; PC-Rati back, its chat marked |

Task 3 is the one to review for security (paths from another device, git arguments, modes) before its
merge. The wait at restart is wired by task 1 in `index.ts` as a promise that task 3 fills.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-devices.md]] · [[devices-ui.md]] · [[mesh-daemon.md]] ·
[[mesh-profile.md]] · [[mesh-placement.md]] · [[security-model.md]] · [[chat-environment.md]] ·
[[plans/survive-restarts.md]] · [[transcript-listing.md]] · [[rest-api.md]] · [[chats-across-devices.md]]
