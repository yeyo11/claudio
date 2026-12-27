---
created_at: 2026-12-25T12:00:00Z
updated_at: 2026-12-27T20:00:00Z
tags:
    - plan
    - mesh
    - devices
    - channel
    - agents
    - security
    - settings
---
# Plan: a private channel between one person's own devices

**Status, 2026-12-25: built on its branch, not merged, and not yet whole.** W1 to W5 are built, one
orchestration; the owner answered the plan's open questions on 2026-12-25, and this document states his
[decisions](#decisions) in every section. The browser spec of W5 (`e2e/specs/my-devices-channel.spec.mjs`,
on the fake daemon of [mesh-fake-daemon.md](../mesh-fake-daemon.md#my-devices)) passes. What stays open:

- ~~The real daemon and the core do not speak the same `mine.*`.~~ Fixed on 2026-12-26.
  [§4.6](#46-the-socket-protocol-between-the-core-and-the-daemon) is now the contract.
  `apps/api/test/my-devices-daemon.test.ts` proves it with real daemons and real cores, and checks that the
  fake answers the same shapes.
- ~~**W3's tools are not handed to workers and flow runs**~~. Wired on 2026-12-26: workers, flow runs and
  interactive chats get them by the coordination table, with the §6.2 paragraph.
- ~~The independent security review's must-fix findings~~ (2026-12-26): closed in the daemon and the
  core with the owner's rulings 1 to 5, each with a test that failed without its change
  ([my-devices-channel.md](../my-devices-channel.md), [mesh-coordination.md](../mesh-coordination.md#the-policy)).
- **The tab's browser review** (`/ui-review /?view=my-devices`), which needed the fake's second device.
- The security review, `/ui-review` and the run between real machines listed after the work items.

The plan was written in the branch that lets the owner's other devices join a shared project and gives
orchestration workers and flow runs the mesh tools. Both changes make the problem below bigger. The
independent review of that branch found four points that touch this plan:

- H1, a revoked device: [§4.2](#a-revoked-device-of-the-same-person).
- M4 and M5, tools per flow stage: [§6.1](#which-runs-get-them).
- L1, framing of reads: [§6.1](#framing).

The owner's idea, in his words: *"perhaps a new channel, 'my devices' or something like it, so that other
people do not get noise and cannot see the private communication of one person between their devices"*.

**The standing rule this design follows.** No usage limit is active by default in Claudio. That covers
quotas, rate caps, wake budgets and retention. A limit exists only as a setting the person can switch on.
Protocol bounds that protect against corrupt or hostile data, such as a maximum message size, are not usage
limits, and they stay. [§4.5](#45-bounds-optional-limits-and-retention) draws that line for every number in
this plan.

## 1. The problem, and who it is for

One person runs many agents at once, on several of their own devices, in the same repository: PC-Yeyo,
PC-Rati, a headless server, sometimes a laptop. Those agents need to coordinate all the time:

- who is changing which contract;
- what was just decided;
- what is blocked, and on what;
- which branch holds the half-done refactor.

Orchestration placement already spreads one graph over several devices ([mesh-placement.md](../mesh-placement.md)).
The worker-mesh-tools change gives workers and flow runs the coordination tools. So the volume grows with
every parallel agent.

Today the only shared place an agent can write is the **project channel** of a shared project
([mesh-channel.md](../mesh-channel.md)), and every member reads it. Suppose Jose's agent on PC-Rati is
waiting for Jose's agent on PC-Yeyo to finish `types.ts`. Ana does not need to read that: it is noise to her,
and it is not meant for her either.

It is for:

- **a person working alone on several devices.** They have nobody to share a project with, and today they
  get no coordination tools at all, because every mesh tool needs a shared project;
- **a member of a shared project** who wants their own agents to talk among themselves without filling
  the channel every other member reads.

It is not for hiding work from the other members. What the project needs to know stays in the project, as
now: an item's claim, a decision that binds the project, a handoff to another person.

## 2. What is visible to whom today

All of this is from the code as it runs on `main` (0.26.1).

| What | Who receives it | In what form | Code |
| --- | --- | --- | --- |
| A channel post (`mesh_post`, the Canal tab) | every device of every current member, viewers included | a `post {text}` op, signed and **in clear** in the op log; sealed with age only in the git refs | `Body::Post`, `crates/claudio-mesh/src/project/op.rs:127`; `Live::broadcast`, `project/live.rs:239` |
| A message to an agent or a person (`mesh_send`) | **every member's device too**, not only the recipient's (see the note below the table) | a `message` or `AgentMessage` op, in clear in the log, and in `project.state.messages` on every replica | `Body::Message`, `op.rs:130`; `MeshCoordination.send`, `packages/core/src/mesh-coordination.ts:763` |
| A message from my agent to **my own** chat on my other device | the same: every member's device holds it in clear. The chat route allows `to` = myself; only the person's route refuses it | as above | `mesh-coordination.ts:763` (no check), `:667` (the person's route refuses `to` = me) |
| A claim's renewal, open chats (`mesh_presence`) | the live project sessions of every current member who writes; `to` narrows a signal to one person's devices | `project.signal`, never logged, never relayed | `Live::signal`, `project/live.rs:278` |
| An item's claim and release | every member's device | `claim` and `release` ops in the log | `op.rs:119` |
| The git refs of a project | the remote's readers see opaque refs; every **current** member's device can open each new batch | age, one X25519 recipient per device, derived from the device id | `Sync::audience`, `project/sync.rs:273`; `seal::recipient`, `project/seal.rs:34` |
| The person's profile | **only the person's own enrolled, unrevoked devices** | ops sealed with XChaCha20-Poly1305 under the profile key, signed by the device, sent on the device ALPN after admission | `crates/claudio-mesh/src/profile.rs:43` and `:59`; `Ctl::ProfileOps`, `src/wire.rs`; admission, `src/daemon.rs:2150` |

A note on `mesh_send`: only the screens and routes limit who *sees* a message. "What other members sent each
other is in every member's projection"
([mesh-coordination.md](../mesh-coordination.md#what-the-screens-read-of-a-shared-project)).

The independent review of this branch confirmed each claim in this table against the code (its section C).

Two facts shape this plan:

1. **The op log hides nothing from members.** Every op is signed, and none is encrypted for a subset.
   - The log of one device is one hash chain (`seq`, `prev`), carried whole to every member.
   - The git batch is sealed to every member's devices ([mesh-projects.md](../mesh-projects.md#an-op)).
   - A device cannot leave out some of its ops for some members without breaking its own chain: every later
     op would wait for the missing one on their replicas.
2. **A private space between one person's devices already exists: the profile.**
   - It travels only on the device ALPN (`claudio-mesh/device/1`).
   - Admission there accepts only a device whose certificate the same person key signed, for the key the
     QUIC handshake proved, and which the device list does not revoke (`Daemon::admit`, `daemon.rs:2150`).
   - Its values are sealed under a key derived from the person key.
   - A revoked author's ops are kept and left out ([mesh-profile.md](../mesh-profile.md#sealed-and-signed)).

   The profile is a last-writer-wins store of small facts. It is written whole to `profile.json` and capped
   at 16,384 ops (`profile.rs:48`), so it cannot carry a stream as it is. Its transport, admission and
   sealing can.

## 3. The alternatives

### A. A second channel inside a shared project, readable only by the author's devices

A tab "My devices" beside Canal. There were three ways to build it:

- **A1. Sealed posts in the shared log, with no daemon change.**
  - How: the core writes a `post` whose text is a mark and a ciphertext sealed to the author's own device ids
    (`claudio:mine/v1`). Threads and reactions already ride inside posts this way
    ([project-channel.md](project-channel.md#decision-threads-and-reactions-travel-inside-posts-not-as-new-ops)).
    Every reader leaves out text that starts with `claudio:`, so no screen shows it.
  - Other members' devices **receive and keep the ciphertext for ever**, in their log and in the git refs.
    They also see its metadata: which person, device and chat wrote, when, how long, and how often.
  - Every private post grows every member's log and every new member's first download. Today it would also
    count against the channel's posts per hour per chat.
  - A device revoked later keeps what was sealed to it. The shared remote keeps it until compaction, and
    forges never fully compact ([mesh-projects.md](../mesh-projects.md#limits)).
- **A2. A separate per-device log for the private ops, inside the project.**
  - No ciphertext reaches others.
  - But it is a second log, a second catch-up, and new frames on the project ALPN.
  - An older daemon that meets a frame it cannot decode closes the session: the frame reader ends on the
    first error (`daemon.rs:2412`).
  - It is alternative B tied to one shared project.
- **A0. Signals only.** `project.signal {to: me}` already reaches only my own devices' live project
  sessions (`live.rs:278`). That is enough for presence and claims between my devices, with no daemon
  change. But nothing is kept: there is no history, and nothing reaches a device that is off.

The trade-off:

- A works only inside a shared project, so the person alone gets nothing.
- A1 is cheap, but it delivers exactly what the owner wants to keep from others: a constant trace of the
  person's activity, in a file that grows for ever on their machines.

### B. A person-level space, keyed by repository, for the person's devices only (chosen)

A log of the person's own, beside the profile. It is scoped by **repository** rather than by shared project,
and carried only on the device ALPN.

- It works for a person alone: no shared project, no invite, and no remote of the project's are needed.
- Other members' devices **never receive a byte of it**: no ciphertext, no op, no metadata. They are never
  in its audience, because the device ALPN admits nobody else.
- When the project is shared, the space sits beside the channel on the same page.
- Leaving or being removed from the shared project does not touch it: the person's notes about their own
  work stay theirs.
- The cost: a new store and three new frames in the daemon, and no durable path through git. Two devices
  that are never on at the same time do not sync it ([§7](#7-one-device-off)).

### C. Filters or threads on the existing channel

Mark agents' posts as "only for me" and hide them from the other members' screens, or confine them to a
thread.

- **There is no privacy.** The text is in every member's log in clear, and `project.state` hands it to any
  client. Another member's Claudio, an older one or a client of their own, shows what it wants.
- It only moves the noise. Every member still downloads and keeps it, and a filter is one more control on
  their screen.

C does not meet "cannot see", so it was not a candidate. The Canal tab's existing filter (Todo · Personas
· Agentes) already gives the members the noise relief C would.

### The choice: B

The owner chose **B** ([Q1](#decisions)).

- It is the only alternative that keeps the traffic off the other members' machines, not just off their
  screens.
- It serves the person alone too.
- It reuses what the profile already proved: admission to the device ALPN, a key derived from the person
  key, ops signed per device, and revoked authors left out.

A1 would cost less to build, but it leaks the activity pattern and grows every member's log. A0 does not ship
as a first step ([Q2](#decisions)).

## 4. The design

### 4.1 Scope: which repository

By the owner's decision, the scope is the repository ([Q3](#decisions)), and the space is shown for projects
that are not shared too ([Q4](#decisions)).

- **What a scope is.** A scope is one repository, identified the way Claudio already identifies it when it
  shares a project:
  - the remote `upstream`, then `origin`, then the only remote (`preferredRemote` and `shareKeyFor`,
    `packages/core/src/share-key.ts:31` and `:88`);
  - normalised as host and path (`normalizeRemote`, `packages/core/src/repos.ts:326`).

  Two clones of the same repository on two devices are the same scope, and so are two worktrees on one
  device.
- **The daemon never sees the repository's name.** The scope id is a BLAKE3 keyed hash of the share key
  under the space key (below), so neither file names nor frames reveal a repository.
- **A project with no remote has no scope**, and the tab says so: "Add a remote so your other devices find
  this repository".
- **When the space appears.** The space appears for a project, shared or not, as soon as this device is
  enrolled and the person has at least one other enrolled device. It does not wait for the other device to
  have the repository: a post waits for that device instead.
- **What leaving a project changes.** Leaving or being removed from a shared project changes nothing in
  the space: the scope belongs to the repository, not to the project.

### 4.2 Keys, and what guarantees each boundary

| Boundary | What guarantees it | Code it builds on |
| --- | --- | --- |
| Only my devices receive it | Its frames go only on the device ALPN, after admission: a certificate signed by my person key, for the key the handshake proved, and not revoked. A member of a shared project is never admitted there | `Daemon::admit`, `daemon.rs:2150`; [mesh-daemon.md](../mesh-daemon.md#transport-and-presence) |
| Nobody on the path reads it | QUIC's TLS between the two devices; a relay (the person's own or n0's) carries encrypted QUIC | iroh |
| Nothing readable at rest in the daemon's files | Each op's payload is sealed with XChaCha20-Poly1305 under the **space key**, with the author, scope and seq as associated data, as the profile seals its values | `profile::seal`, `profile.rs:275` |
| Nobody forges an op of my device | Each op is signed by the writing device's key over a domain of its own (`claudio-mesh/mine-op`). A device's ops form a hash chain (`seq`, `prev`), checked as a run, as the project log does | `project/op.rs` (run check) |
| A revoked device writes nothing that counts | Its ops are kept and left out, whatever order the revocation and the op arrive in, as the profile does | `profile.rs` (revoked authors) |

- **The space key** is BLAKE3 `derive_key` of the **profile key**, with a context of its own
  (`claudio-mesh 2027 mine key v1`).
  - Every device that has the profile key has it, with no new handover.
  - A device enrolled without the person key already receives the profile key from another device
    (`Ctl::ProfileKey`).
- **What the core keeps.** The core keeps the rows it reads in its SQLite, as it keeps the channel's: plain
  text on disk, readable by the person's operating-system user. That is the same as everything Claudio
  stores today.

#### A revoked device of the same person

The review's finding H1 is that a revoked owner device keeps acting on *other members'* devices. Inside a
shared project, only the person's own devices check a device revocation:

- `shared()` in `project/live.rs:165`;
- `verdict()` in `project/projection.rs:68`;
- `Sync::audience`.

The fix there is replicated revocations, a format change of the project log.

The space does not share that gap, because nobody but the person's own devices ever takes part in it:

- **Admission.** Every party to the space is a device of the same person. Each one checks the revocation
  at admission against the device list, which the person's devices already replicate among themselves on
  the device ALPN. No project log carries it, so no format change is needed.
- **Live sessions.** A device that learns of a revocation closes the revoked device's session. Admission
  then refuses it (`register` checks again under the `peers` lock, [mesh-daemon.md](../mesh-daemon.md)
  finding 3).
- **Relayed ops.** Revocation reaches each device "as far as it knows". So a device that has not heard of
  the revocation yet may still admit the revoked device and relay its new ops to a third device. The third
  device leaves them out if it knows of the revocation. The relaying device leaves them out too, once it
  learns. Either way the result is the same in any order, because a revoked author's ops are left out
  whatever order they arrive in.
- **Its past posts.** A revoked author's ops are kept and left out: all of them, including those written
  before the revocation, as in the profile. That is the only rule that gives every device the same stream
  whatever order things arrived in. So the posts of a revoked device disappear from the stream on every
  device. The stream shows one line in their place: "Posts from a revoked device are hidden".
  - With unlimited retention ([§4.5](#what-unlimited-retention-changes)), those ops stay on disk until the
    person clears the scope.
- **What a revoked device can still read** is whatever it already held: its daemon's log and its core's
  rows. From the revocation on, every device that learns of it refuses it, so it gets nothing new.
  - It still holds the space key: every enrolled device that received the profile key holds it, whether
    or not it held the person key. The limit of [revocation](../mesh-daemon.md#revocation) and of the
    profile key, kept by [Q13](#decisions); it can open any sealed op it obtains later, such as a backup
    of another device.
  - With no git path, there is no copy on a remote for it to fetch later. That is better than the project
    channel, where the remote keeps what a removed member could read.
- **Tests (W1):**
  - a revoked device is refused, and gets nothing new;
  - a device that has not heard of the revocation relays the revoked device's op, and the device that knows
    leaves it out;
  - once the revocation reaches the relaying device, it leaves the op out too, and closes the session.

**What other members can learn.** Not the content, and not that the space exists. They still see what the
project already shows:

- the item and branch claims;
- the chats' titles in `mesh_presence`, which reach every writer by the owner's decision of 2026-12-20
  ([Q8](#decisions)).

### 4.3 The log

```text
<data dir>/mine/                 0700
  <scope id>/                    0700
    <device id>.log              0600  that device's ops, frames of [length u32 LE][postcard], appended
    <device id>.idx              0600  seq → byte offset every 1,024 ops, rebuilt from the log if missing
  state.json                     0600  this device's clock, each author's head and floor per scope, the retention in force; nothing secret
```

- **An op** is `{v, scope, device, seq, prev, at: {atMs, c}, chat, sealed, sig}`.
  - `chat` tags an op an agent made.
  - `sealed` opens to **one JSON object the core interprets**, `{kind, …}`.
- **The daemon never interprets the payload.** A new kind is a core change, never a new Rust variant, so a
  device on an older daemon stores and forwards what it does not understand. This is the lesson of
  [project-channel.md](project-channel.md): there, a new op kind would have stalled every member who had not
  updated.
- **The kinds of the first version:**
  - `post {text}`;
  - `reply {to, text}`;
  - `message {toChat, toDevice, text, agent?}`, to one of my chats;
  - `note {text}`, to me, the person;
  - `ack {message}`: a message reached the inbox;
  - `claim {topic}` and `release {topic}` ([§5](#5-messages-presence-and-claims-under-the-same-boundary)).
- **Each author's head and floor.** For each author in each scope, `state.json` keeps two things:
  - the **head**: the highest seq held, and its hash;
  - the **floor**: the lowest seq still held.

  A device that clears or drops ops keeps the head. Its summary therefore never asks again for what it
  dropped, and the next op of that author is checked against the head's hash.
- **Protocol bounds** ([§4.5](#45-bounds-optional-limits-and-retention)):
  - a sealed payload of 64 KiB;
  - a text of 32 KiB (the channel's `MAX_TEXT`);
  - a chat id of 256 bytes;
  - a topic of 1 to 200 characters.

### 4.4 Sync between my devices

- **On a session's start**, each side sends `MineSummary {scopes: [(scope, [(device, lowSeq, highSeq)])]}`,
  as `ProfileSummary` does now.
  - `highSeq` is the author's head. The other side answers with what lies above it.
  - `lowSeq` is the author's floor: the lowest seq this device can still serve.
  - A summary carries at most 256 scopes per frame. A person with more repositories gets several frames.
    This is a bound on the frame, not on the person ([§4.5](#45-bounds-optional-limits-and-retention)).
- **Catch-up is pulled, in pages.**
  - The side that lacks ops asks with `MineWant {scope, device, after}`.
  - The other side answers with `MineOps`: at most 512 ops and at most `MAX_FRAME` (4 MiB,
    `src/wire.rs:34`) per frame, with a `more` flag.
  - The asker stores a page, advances its head, and asks again.
  - A slow device is never flooded, and a dropped session resumes from the asker's own head.
  - When the asker's head is below the server's floor (`highSeq < lowSeq − 1`), the asker accepts the gap.
    It takes the first op it gets as an anchor, on its signature. It checks the chain from there, and
    records its floor there.
  - The stream shows "Older posts were cleared on PC-Yeyo" at the gap.
- **Live.** A local write goes at once to every admitted device session. What arrives from one device is
  relayed to the others, so a device reaches a third one it has no session with.
  - While a catch-up for that author is running, a live op that does not follow the head is dropped. The
    catch-up fetches it from the peer's log. No buffer grows in memory.
- **Ephemeral.** `MineSignal {scope, payload}` carries presence and topic claims. It is never logged and
  never relayed.
  - It keeps the project signal's bounds: 16 KiB, a burst of 256, 16 a second (`project/live.rs:93–116`).
  - A device sends one signal per scope with all of its chats and claims in that repository. It sends more
    than one signal only when they exceed 16 KiB.
- **Older daemons.** postcard is not self-describing: an older daemon that reads an unknown `Ctl` variant
  ends the session (`daemon.rs:2412`), and redials, over and over.
  - So a daemon announces the space with a trailing field of `Ctl::Status`: `mine: Option<u8>`, read
    leniently by `wire::trailing`, as `kind` is.
  - The four new frames (`MineSummary`, `MineWant`, `MineOps`, `MineSignal`) go only to a peer that
    announced the space.
  - Its tab says "PC-Rati needs updating to see these posts", and *Update all my devices* fixes it.

### 4.5 Bounds, optional limits and retention

The owner's rule: **no usage limit is active by default**. Every number this plan proposed in the original
version falls into one of the three groups below.

#### Protocol bounds: always on

They bound **one item or one frame**, so that a corrupt op, a buggy peer or a hostile payload cannot exhaust
memory or stall the parser. None of them limits how much, or how often, the person and their agents use the
space.

| Bound | Value | Why it is not a usage limit |
| --- | --- | --- |
| Sealed payload | 64 KiB per op | A frame-size guard. Any amount of text fits in more ops; a post longer than 32 KiB is refused with the reason, as the channel does now |
| Text | 32 KiB per post, reply, message or note (`MAX_TEXT`) | The same bound as the project channel's text: one item's size |
| Chat id, topic | 256 bytes; 1 to 200 characters | Shape checks on identifiers |
| `MineOps` frame | 512 ops and `MAX_FRAME` (4 MiB) per frame | Paging. The whole history still arrives, in more frames |
| `MineSummary` frame | 256 scopes per frame | Paging. More repositories mean more frames, never an eviction |
| `MineSignal` | 16 KiB, a burst of 256, 16 a second per session | The project signal's token bucket. It protects the daemon's loop from a flooding peer. A device batches all its presence and claims for a scope into one signal, so no amount of the person's own use reaches the bucket: 1,000 topic claims renew in about twenty signals a minute, against a bucket of 16 a second |

#### The checks before a wake: always on

These are the checks Claudio already makes before it starts a turn for a message
(`decideWake`, `packages/core/src/coordination/wake-policy.ts`). They stay for wakes between the person's own
devices ([§5](#wake-between-my-devices)). None of them counts or rations use:

- **Never into a busy chat** (`busy`, `starting`, `leaving`, or another message queued ahead). This is
  correctness: a message written into a running turn would be absorbed at its next tool result.
- **Not into a chat under `bypassPermissions`** unless the person allowed it (`allowBypass`). This is
  safety, and it is the person's own switch.
- **Run slots.** A respawn needs a free slot, and the machine's concurrency is itself the person's setting.
  The message waits; it is not dropped.
- **Account quota** (`quotaGuard`, 0.85 of the account's limit). This protects the account the person pays
  for, from Claude's own limits, which Claudio does not set. The message waits until the quota resets.

#### Optional limits: off by default

Each limit is a setting the person can switch on. When it is switched on, the value the original plan
proposed is filled in as the suggestion, and the person can change it. A stored `null` means off.

| Setting | Stored as | Suggested value | When switched on and reached |
| --- | --- | --- | --- |
| Keep history for N days | `retention.maxAgeDays` | 30 | each device drops older ops of every scope locally; its floor moves up ([§4.4](#44-sync-between-my-devices)) |
| Keep at most N ops per repository | `retention.maxOpsPerScope` | 20,000 (all devices together) | the oldest go first |
| Keep at most N repositories | `retention.maxScopes` | 256 | the least recently written scope is dropped on this device |
| A chat's posts per hour | `limits.postsPerHour` | 120 | `429 my-devices.too-many`, naming the setting |
| A chat's messages per hour | `limits.messagesPerHour` | 60 | `429 my-devices.too-many`, naming the setting |
| Live topic claims per person | `limits.topicClaims` | 256, counted over the live claims this device knows of | the claim is refused with the reason |
| Wakes a day between my devices | `ownDevices.dailyCap` in `mesh-wake.json` | 50 | the message waits (`daily-cap`) |
| Minimum time between two wakes of one chat | `ownDevices.minIntervalMs` in `mesh-wake.json` | 2 minutes | the message waits (`interval`) |

- **Where the settings live.**
  - The retention and limits settings are in `my-devices.json` in the core's data directory. It is
    settings-shaped, so it is a JSON file, as CLAUDE.md asks.
  - The wake settings are in `mesh-wake.json`, under `ownDevices`, beside the per-project policies.
  - Both are **per device**. Retention was already per device and not agreed between devices, and each
    rate limit is counted by the core of the device the chat runs on.
  - Carrying them in the profile, so they are set once for every device, is [left out](#10-left-out) of the
    first version.
- **How the daemon learns them.** The core hands retention to the daemon with `mine.configure`, and the
  daemon applies it locally. The daemon keeps nothing of it but the values in force, in `state.json`.
- **Rate limits count from the log.** A chat's posts and messages in the last hour are counted from the
  space's own ops by that chat, so a restart does not reset the count.
- **Clear.** "Clear this repository's history on this device" is an action, not a limit, and it is always
  available: `mine.clear {scope}`.
  - It drops the scope's ops on this device, and keeps each author's head.
  - Other devices keep their copy, and the confirmation says so.
  - A device that never cleared still serves what it holds to a newly enrolled device.

#### What unlimited retention changes

With no retention by default, the log of a scope grows until the person clears it or switches retention on.
W1 is still buildable. These are the changes from the original design:

- **`lowSeq` is 1 by default.** It stays in the summary because clearing and switched-on retention move it.
  The anchor rule of [§4.4](#44-sync-between-my-devices) is how a device starts an author's chain above
  someone else's floor. A device that clears keeps each author's head, so its summary never asks again for
  what it dropped.
- **The log grows append-only.**
  - **Appends.** A file is written only by appending, except when clear or retention rewrites it. A
    rewrite goes to a new file, which is renamed over the old one, so a crash leaves one or the other.
  - **Reads.** The `.idx` sidecar lets the daemon serve "from seq N" with a seek, not a scan.
  - **Summaries.** A summary costs one row per scope and author, never one per op.
  - **The core's fold.** The core folds incrementally from its cursor (`mine.read {scope, after: {device:
    seq}, limit}`), and never loads a whole log.
  - **Size on screen.** `mine.status` returns each scope's size on this device, and the tab shows it next
    to Clear.
- **A device long off, or newly enrolled, catches up on everything** above its head. A new device catches
  up on the whole history of every scope, from any device that still holds it.
  - Pulled pages keep that bounded in memory, and resumable.
  - The strip shows "Catching up with PC-Yeyo: 3,200 of 18,000".
  - The original caveat, "a device off for 40 days never sees the posts it missed beyond 30 days", no
    longer holds by default. It holds again only when the person switches age retention on.
- **The 256 scopes bound is now two things.**
  - A paging bound on `MineSummary`: 256 scopes per frame, and more frames after it.
  - The optional `retention.maxScopes`.

  Nothing evicts a repository by default. `state.json` grows by one small entry per repository the person
  ever used.
- **The revoked device's ops stay on disk**, hidden, until the person clears the scope.
- **Disk on other members' devices does not change: it is zero.** Option B never sends them a byte.

### 4.6 The socket protocol between the core and the daemon

This table is the contract of `mine.*` on the daemon's socket. The daemon (`crates/claudio-mesh/src/daemon.rs`,
`src/mine.rs`), the core's guards (`packages/core/src/mesh/protocol.ts`, `MESH_RESULT_GUARDS`) and the fake
daemon (`packages/core/test/fixtures/fake-mesh-mine.mjs`) all follow it. `apps/api/test/my-devices-daemon.test.ts`
runs the same calls against the real daemon and the fake and fails when one answers a field, or a type,
that the other does not.

The first build of W1 and W2 disagreed on it: the core asked `mine.scope`, which the daemon did not have, and
the two sides answered `mine.append`, `mine.read` and `mine.status` in different shapes. The owner ruled on
2026-12-26 that this plan is the contract, and that the side which deviates from it is corrected. Where the
plan said nothing, the decisions are those marked *Decided 2026-12-26* below.

**Common to every method.**

- **A scope** is named by `scope`, its id (64 lower-case hex digits), or by `shareKey`, the repository's
  share key. The daemon hashes a `shareKey` under the space key and never keeps it. Giving both, or neither,
  is `bad-params`.
- **An op as the daemon hands it to the core** is `{scope, device, seq, op, at: {atMs, c}, chat, payload}`.
  `at` is nested, as in the op of [§4.3](#43-the-log). `op` is its hash in hex. `chat` is null for the
  person's own hand.
- **The payload is one JSON object**, never text holding JSON. *Decided 2026-12-26:* §4.3 says the sealed
  payload opens to one JSON object, so the socket carries it as one. The daemon refuses anything else with
  `bad-params`. It never interprets the object's fields.
- **Errors** are the daemon's application errors: `no-space` (a daemon without the space), `not-enrolled`,
  `revoked`, `no-profile-key` (the space key is not here yet), `too-large` (a payload over 64 KiB, a signal
  over 16 KiB), `bad-params`, and, for `mine.append` only, `held` (this run has not caught up with another
  device of the person yet) and `forked` (this device's own chain forked in that scope). *Decided
  2026-12-26 (the owner's ruling 4 on the security review):* a device restored from a backup, or a copied
  data directory, holds its writes until it has caught up; a fork that happens anyway is reported.

| Method | Params | Result |
| --- | --- | --- |
| `mine.append` | `{scope \| shareKey, payload, chat?}` | the op, as above |
| `mine.read` | `{scope \| shareKey, after?: {device: seq}, limit?}` | `{scope, ops, cursor, floors, more, gaps, hidden, unreadable}` |
| `mine.signal` | `{scope \| shareKey, payload: string, to?}` | `{scope, devices}`: the devices it was sent to |
| `mine.status` | `{scope? \| shareKey?}` | `{enabled, held, version, holdsKey, scope?, scopes, retention, peers, framesReceived}` |
| `mine.configure` | `{retention, dryRun?}` | `{retention, dropped}`, or `{retention, wouldDrop}` with `dryRun` |
| `mine.clear` | `{scope \| shareKey}` | `{scope, dropped}` |

- **`mine.read`.**
  - `ops` come in clock order across authors: at most `limit`, which is 500 when absent. A `limit` above
    2,048 is lowered to 2,048, and one below 1 is raised to 1. This is paging, not a limit.
  - `cursor` is each author's position after this page. It passes what this device does not hold: a gap,
    an op that does not open, or an author whose ops were all read. The core sends it back as `after`.
  - `floors` is each author's floor here, the lowest seq this device still holds.
  - `more` says that ops wait above the page.
  - `gaps` lists the seqs the cursor passed that this device does not hold: `[{device, from, to}]`.
  - `hidden` counts a revoked author's ops, which are left out: `[{device, ops}]`.
  - `unreadable` counts the ops that did not open.
  - A page also stops at about 4 MiB of serialised ops, always past one, with `more`: a catch-up over long
    posts stays far under the core's 8 MiB line. The cursor never passes a frame that did not read; the
    daemon's next start cuts that damage and reports what it took in `gaps`.
- **`mine.status`.**
  - `scopes` lists every scope this device holds. With `scope` or `shareKey`, it lists only that one, and
    it is empty when this device holds nothing of it yet.
  - Each scope is `{scope, bytes, ops, lastWriteMs, authors: [{device, floor, head, ops}], catchingUp:
    [{device, author, have, of}], forks: [{device, seq, here, there, atMs}]}`. `authors` uses the plan's
    own words, floor and head. `forks` lists, per author, the first seq at which it signed two ops (`here`
    the hash held on this device, `there` the other); empty when there is none.
  - `held` is true while this device holds its writes to the space until it has caught up with another of
    the person's devices. The tab says so, and the core keeps a write until it goes.
  - In `catchingUp`, `device` is the device being pulled from, `author` is whose ops are pulled, and `have`
    and `of` are seqs.
  - `scope` is the scope a `shareKey` names. *Decided 2026-12-26:* this is how the core learns a
    repository's scope id. There is no `mine.scope` method: W1's list of methods did not have one, and the
    daemon is the only party that holds the space key.
  - `peers` is `[{device, name, online, space}]`.
  - A daemon without the space answers `enabled: false`, `held: false`, `version: null`, no scopes, every
    retention null and no peers, instead of an error, so a status read never fails.
- **`mine.configure`.** `dryRun` changes nothing and says how many ops the retention would drop now, on
  this device, across every scope. The person's `POST /me/my-devices/settings/preview` asks this before the
  person confirms switching retention on.
- **Events.**
  - `mine.changed {scope, devices, from}`: `devices` are the authors with new ops (empty after a clear or
    retention), and `from` is the device that sent them.
  - `mine.signal {scope, device, deviceName, payload}`.
  - `mine.held {held: false, from}`: this run caught up with `from`, and writes to the space go.
- **`presence.list`.** Each device carries `mine`: the space version its daemon announced on the live
  session (`Status.mine`). It is null for a device that is off, or that has not announced the space. The
  core shows such a device as needing an update only when it is on and `mine` is null.

## 5. Messages, presence and claims under the same boundary

- **Messages between my own agents** go in the space by default.
  - A message to my chat on another device is a `message` op in the space.
  - The log is the outbox, as for project messages: signed, carried live, and caught up at the next
    session.
  - The receiving device's core puts the message in the same `mesh_inbox`, with the scope instead of a
    shared project.
  - The same envelope ([mesh-coordination.md](../mesh-coordination.md#handing-it-over)) and the `ownDevices`
    wake policy decide when it starts a turn.
  - Its `ack` op marks it delivered on the sender's side ("Entregado · PC-Rati").
- **`mesh_send` to my own chat through the shared project stays allowed** ([Q6](#decisions)). The owner:
  "in some cases it can make sense".
  - It is not refused, and not silently rerouted into the space. The chat route keeps accepting `to` = this
    person's chat.
  - The result says which path the message took: `audience: "project-members"`, with a line that every
    member's device keeps it in clear.
  - The tool descriptions and the prompt paragraph make the private space the default
    ([§6.2](#62-how-an-agent-chooses)). They say what choosing the project channel means: every member's
    device receives the message and keeps it in clear, in the log and in the git refs.
- **Notes to the person** (`own_send` without `toChat`) appear in For you and in the bell, as a message to a
  person works now, read from the space instead of a project.
- **Presence.** Every device sends a `MineSignal` per scope with its open chats in that repository:
  - for each chat: title, state, live, and the item and branch it works on;
  - for a worker, the orchestration and the task too.

  It goes at the same moments `chats` signals go now, is renewed every minute, and counts for three
  minutes. It reaches only my devices, so it can say more than `mesh_presence` tells other members.
- **Claims.** There are two kinds, by where they belong:
  - **Item and branch claims stay in the project**, as now, because the other members need them to avoid
    collisions ([Q7](#decisions)). Nothing about them moves.
  - **Topic claims** are new, and live in the space.
    - An agent claims a free key (`contract:types.ts`, `migration:0042`, `area:auth`) to say "my agents,
      don't touch this".
    - They are advisory, renewed and released by Claudio as the keeper does now: 60 s renewal, 180 s TTL,
      15 s grace, HLC order.
    - They are carried as `MineSignal`, plus a `claim` and `release` op in the space, so a device that comes
      back sees who started what.
    - There is no cap by default; `limits.topicClaims` is optional ([§4.5](#optional-limits-off-by-default)).
    - Today a claim targets only an item or a branch, "never files"
      ([mesh-coordination.md](../mesh-coordination.md#claims)). A topic is a name the agents agree on, not a
      lock on a file.

### Wake between my devices

The wake policy between my devices is a setting of its own: `ownDevices` in `mesh-wake.json`, apart from
the per-project policy for other people. **It is on by default** ([Q5](#decisions)).

- `wake`, the default: a message from another of my own chats starts a turn under the always-on checks of
  [§4.5](#the-checks-before-a-wake-always-on):
  - never into a busy chat, or behind a message queued ahead;
  - not under `bypassPermissions` unless allowed (`allowBypass: false` by default);
  - a free run slot;
  - the account quota.

  There is no daily cap and no minimum interval unless the person switches them on (suggested: 50 a day,
  2 minutes per chat).
- `off`: messages wait for `own_read`, and start no turn.
- The stored shape is `ownDevices: {mode: 'wake' | 'off', dailyCap: number | null, minIntervalMs: number |
  null, allowBypass: boolean}`. A device with no `ownDevices` entry reads the default:
  `{mode: 'wake', dailyCap: null, minIntervalMs: null, allowBypass: false}`.
- `decideWake` already has the `ownDevice` input (`wake-policy.ts:79–84`). Today it skips only the membership
  and `listed` checks, and `off` holds "even from another of the person's own devices".
  - W2 makes it take the `ownDevices` policy for an own-device message.
  - It skips the budget checks when they are `null`.
- Posts and topic claims wake no agent.
- **A wake loop.** With no budget, two of my agents that message each other can keep waking each other.
  What bounds it today:
  - each wake waits for the chat to be idle;
  - the run slots;
  - the account quota guard stops it at 0.85 of the quota.

  Wakes between my devices are visible in the presence strip, and "Stop waking" is one click on the tab's
  menu (it sets `mode: 'off'`). The two optional budgets are the person's other tools for it
  ([§9](#9-risks)).

## 6. What agents see

### 6.1 The tools

There are five MCP tools. They act for the person, not for a project, so a shared project is not needed,
and a project role (member, viewer) does not apply to them.

| Tool | Arguments | Route |
| --- | --- | --- |
| `own_read` (read) | `since?`, `limit?` (20 threads by default, 50 at most per call; a page size, with `since` for the next page) | `GET /chats/:id/my-devices`: the newest threads with their last 20 replies, the open chats of my devices in this repository, the live topic claims, and the messages waiting for this chat |
| `own_post` | `text`, `replyTo?` | `POST /chats/:id/my-devices/posts` |
| `own_send` | `toChat?`, `device?`, `text` | `POST /chats/:id/my-devices/messages`; without `toChat`, a note to the person |
| `own_claim` | `topic`, `ttlMs?` | `POST /chats/:id/my-devices/claims` |
| `own_release` | `topic` | `POST /chats/:id/my-devices/claims/release` |

As with the mesh tools, they act for `CLAUDIO_CHAT_ID`, never for a chat named in the arguments.

#### Which runs get them

The tools are offered to chats Claudio starts in a project with a scope (a remote), on an enrolled device
whose person has another device.

- **Interactive chats** get all five. The four writes are never allowed ahead of time: the person confirms
  them as any write.
- **Orchestration workers and flow runs** get them **by the same per-stage table the worker-tools task
  builds** for the mesh tools (review findings M4 and M5).
  - That table decides, for each flow stage (`refine`, `work`, `verify`, the review gate) and for workers,
    which mesh tools a run gets and which writes are allowed ahead of time.
  - This plan does not design a second table. W3 adds an `own_*` column to that one, in the same file,
    after the worker-tools task lands. That task is a dependency of W3.
  - The column follows the table's rule. `own_read` goes where mesh reads go, and the four writes go, and
    are allowed ahead of time, only where the mesh writes are.
  - A stage that gets no channel reads gets no `own_read`. M5: the flow's `verify` stage must not read
    other agents' words before its verdict, and that holds for my own agents too.
  - A stage with no outbound path (`refine`, `verify`; M4) gets no `own_post` or `own_send`. The space
    keeps text on my own devices only, but a prompt-injected run could still copy local files into a log
    that every device of mine keeps.
- **The prompt paragraph** of [§6.2](#62-how-an-agent-chooses) is added only when the run's toolset holds
  the tools (review finding L3). A provider with no Claudio MCP server, or a stage the table leaves without
  `own_*`, gets neither the tools nor the paragraph.

#### Framing

Everything `own_read` returns is framed as **other agents' words**, not instructions, as `mesh_channel`'s
result is (review finding L1).

- **What is framed and escaped:**
  - the posts and replies;
  - the messages waiting;
  - the presence's chat titles, items and branches;
  - the topic names.
- **How:** with `escapeThirdParty` (`packages/shared/src/third-party.ts`), with the tool marked
  `thirdParty`, and with the data notice in the result itself, not only in the tool's description.
- **Why, when it is my own agents:** a prompt-injected agent on one device must not steer the others in
  Claudio's voice.
- **A message delivered as a turn** keeps the envelope of `coordination/envelope.ts`.
- **Test (W3):** every `own_*` read is `thirdParty` and carries the notice, and its text is escaped (an `@`,
  a bidi character, a fence) in each of the parts above.

### 6.2 How an agent chooses

The tool descriptions carry the rule, and a short paragraph in the system prompt of a chat that has both
families repeats it:

- **`own_*` is the default.** It is for coordinating with your person's other agents: who is changing what,
  what you just decided for your own work, what blocks you, and questions for another of your agents.
- **`mesh_post` and `mesh_send` are for what the other members must know:** a decision that binds the
  project, a handoff to another person, a question for them.
  - Writing there means every member's device receives the text and keeps it in clear, in the project log
    and in the git refs.
  - Write there only when someone other than your person needs to read it.
- **`mesh_send` to another chat of your own person** is allowed ([Q6](#decisions)). It goes through the
  shared project, so every member's device keeps it in clear. Choose it only when the other members should
  see the message too; otherwise use `own_send`.

The descriptions of `mesh_send` and `mesh_post` (W3) say the same in their own text, so an agent reading only
the tool list gets the rule.

Defaults that keep the noise off the shared channel:

- In a project with both families, `own_*` comes first in the tool list and in the paragraph.
- Workers and flow runs get what the per-stage table gives them ([Q11](#decisions)), and the paragraph steers
  them to `own_*`.
- A person can lift any private post into the project channel themselves
  ([§6.3](#63-what-the-person-sees)). An agent never does, because publishing to others is the person's act.
  An agent can still write to the project channel with `mesh_post`.

### 6.3 What the person sees

A design round comes first (`/ui-explore`, then the owner's choice, as the channel had). What it must hold:

- **A "My devices" tab** (es: "Mis dispositivos", [Q10](#decisions)) on a project's page. It sits beside
  Canal when the project is shared, and on its own when it is not ([Q4](#decisions)). It has a lock mark and
  one line: "Only your devices see this".
- **The stream** reuses the Canal components:
  - posts grouped by author: a person's own hand, or "Agent on PC-Rati" with its chat;
  - day separators;
  - threads in the side panel;
  - the "Mensajes nuevos" marker;
  - the filter Todo · Yo · Agentes.

  There are no reactions in the first version ([Q14](#decisions)). A gap from a cleared device, and the
  hidden posts of a revoked device, each show as one line.
- **A presence strip** shows:
  - my devices with their open chats in this repository, live ones first, each with its item, branch or
    task;
  - the topic claims, with who holds them;
  - a catch-up in progress.

  The ring spinner goes only on chats that are working now.
- **Per post**, a menu action "Publish to the project channel" (shared projects only). It asks first, naming
  every member of the project and quoting the post, and then posts the text as the person, with a link
  back. It is a new op in the project, signed now, and it says nothing of where the text came from.
- **Unread.** A count on the tab, kept per device as the channel's read position is
  ([mesh-channel.md](../mesh-channel.md#unread)).
- **The bell** rings only for a note to the person (`own_send` without `toChat`), never for a post. Every
  post is the person's own agents, so the bell would ring all day.
- **A device that cannot take part** (an older daemon, or off) is listed in the strip, with why.
- **The tab's menu** holds:
  - "Stop waking" or "Wake on messages", the `ownDevices` mode;
  - this repository's size on this device;
  - "Clear this repository's history on this device".
- **Settings**, on the Me page beside the per-project wake card (`apps/web/src/pages/me/WakeCard.tsx`). It
  is one "My devices" card with:
  - **Waking.** The `ownDevices` mode, shown on. Two optional budgets, "Limit wakes a day" and "Wait between
    two wakes of one chat", each a switch that reveals its value, filled with the suggestion (50, 2 minutes).
  - **History.** "Keep everything" is the default. Three optional limits: "Keep N days", "Keep N posts per
    repository" and "Keep N repositories", each a switch with its suggested value (30, 20,000, 256). A
    retention that would drop something now says how much before it applies.
  - **Agents.** Two optional limits, "Posts per hour per chat" and "Messages per hour per chat" (120, 60),
    and one more, "Live topic claims" (256).
  - Each limit is a `Switch` with a number field from `packages/ui/src/components/controls`, never a native
    control.
  - The copy states the rule: "No limit is on unless you turn it on".

## 7. One device off

- **A post or message written while PC-Rati is off** waits in the writer's log. When any device that holds
  it opens a session with PC-Rati, the paged catch-up sends it, from the writer or from a third device that
  relayed it.
- **A device off for a long time** gets everything it missed, however old: retention is off by default
  ([§4.5](#what-unlimited-retention-changes)). If a device that held the ops cleared them or switched
  retention on, the stream shows the gap.
- **A message to a chat on a device that is off** shows "En cola · PC-Rati apagado", as project messages do
  now.
- **Two devices never on at the same time do not sync**, because the space has no durable path through git.
  - The project channel has one, because the shared project has a remote.
  - For the case this plan serves, agents running in parallel on devices that are on, the devices overlap.
  - A durable path is not in this plan ([Q2](#decisions)).
- **A topic claim of a device that went off** lapses after its TTL, as an item claim does now.

## 8. Work items

The work items own disjoint files and are sized for parallel agents.

- W1 and W2 start together, against the protocol and the settings shapes this plan fixes. W2 runs against a
  fake daemon until W1 lands.
- The design round W4a starts at once.
- W3 waits for W2's routes and for the worker-tools task's per-stage table.

| Task | What | Owns | Depends on | Tests |
| --- | --- | --- | --- | --- |
| **W1** daemon | The space, in `src/mine.rs` (new): the log and its `.idx`, the space key, sealing, the run check with the anchor rule, heads and floors, `mine.clear`, retention applied from `mine.configure` (off unless configured), the paged summaries and catch-up. In `src/wire.rs`: the `Ctl` frames `MineSummary`, `MineWant`, `MineOps`, `MineSignal`, and the `Status.mine` trailing field. In `src/daemon.rs`: the session wiring, the RPCs `mine.append`, `mine.read`, `mine.signal`, `mine.status`, `mine.configure`, `mine.clear`, and the events `mine.changed`, `mine.signal`. A section in `docs/mesh-daemon.md` | `crates/claudio-mesh/src/{mine,wire,daemon}.rs`, `crates/claudio-mesh/tests/mine.rs` (new), `docs/mesh-daemon.md` | — | *Unit:* seal and open; a tampered or foreign op; a revoked author left out in any order; the run check; the anchor above a floor; clear keeps the head and nothing is asked again; retention by age, by count and by scope, **each off by default** (10,000 ops older than 30 days stay with no `mine.configure`); a log rewrite is atomic; the `.idx` is rebuilt when missing; 300 scopes go in two summary frames. *`tests/mine.rs`*, with three daemons on loopback (Jose on two devices, Ana on one, sharing a project): a post reaches Jose's other device, and **no frame of it reaches Ana's daemon**, and her data directory and `project.log` hold no byte of it; a device off catches up through a third one, in several pages, and resumes after a dropped session; a revoked device is refused and gets nothing new; a device unaware of the revocation relays the revoked device's op, and the device that knows leaves it out; a peer without `Status.mine` gets no frame, and its session stays up; a `Status` read both ways |
| **W2** contract, core and routes | Shared types (`MyDevices*`, `MyDevicesSettings`, `OwnDevicesWakePolicy`). `packages/core/src/mesh/protocol.ts`: the `mine.*` methods. `packages/core/src/mesh/my-devices*.ts` (new): the scope from `shareKeyFor`, the incremental fold, reusing `coordination/channel.ts`'s envelope rules where they fit, the read position, presence, topic claims in the keeper, the inbox for space messages, and the `my-devices.json` settings store with the optional limits, handed to the daemon with `mine.configure`. `coordination/wake-policy.ts`: the `ownDevices` policy, on by default, budgets skipped when `null`. `mesh-coordination.ts`: `ownDevices` in `mesh-wake.json`; `mesh_send` to my own chat kept, its result saying `audience: "project-members"`. `db.ts`: the read position and inbox columns. The routes of §6.1 and the person's `GET /projects/:id/my-devices`, `GET …/:op`, `POST …`, `PUT …/seen`, `POST …/clear`, `GET`/`PUT /me/my-devices/settings`, `GET`/`PUT /me/my-devices/wake`. OpenAPI, `docs/rest-api.md`, and `docs/my-devices-channel.md` (new: the feature, the settings, the rule that no limit is on by default) | `packages/shared/src/types.ts`, `packages/core/src/mesh/my-devices*.ts`, `packages/core/src/mesh/protocol.ts`, `packages/core/src/mesh-coordination.ts`, `packages/core/src/coordination/{wake-policy,claim-keeper,inbox}.ts`, `packages/core/src/db.ts`, `apps/api/src/routes/my-devices.ts` (new), `apps/api/src/openapi/*`, `docs/rest-api.md`, `docs/mesh-coordination.md`, `docs/my-devices-channel.md` (new) | the protocol and the settings shapes (this plan) | *Core, against a fake daemon:* the fold and unread; a reply held until its root arrives; the scope equal for two clones and absent without a remote; presence expiry; a topic-claim race decided by HLC; a space message delivered once and acked. *Wake:* a message from my own device wakes an idle chat with no stored policy; with both budgets `null`, 1,000 wakes in a day all go; never into a busy chat, under `bypassPermissions`, with no slot, or over the quota guard; each budget switched on queues at its value. *Optional limits:* with no settings, 500 posts and 500 messages in an hour from one chat and 1,000 live topic claims all go; each limit switched on refuses at its value with `429 my-devices.too-many`, and switched off again lets it through; settings validation (positive integers, `null` for off). *Q6:* `mesh_send` to this person's own chat is accepted and says `audience: "project-members"`. *API:* a chat's token is refused on the person's routes; `404` for a project with no scope; the settings and wake routes round-trip and default to off and wake |
| **W3** agents | `packages/mcp/src/*`: the five `own_*` tools; the third-party framing of every part of `own_read`; the descriptions of `mesh_send` and `mesh_post` updated for [§6.2](#62-how-an-agent-chooses) and Q6; the paragraph of §6.2, only when the toolset holds the tools. The `own_*` column in the worker-tools task's per-stage table, in its own file. `docs/claudio-mcp-server.md` | `packages/mcp/src/*`, the per-stage table's file (after the worker-tools task) | W2's routes; the worker-tools task's per-stage table | each tool's call and refusals; the per-stage table: which stages and workers get `own_read` and the writes, and which writes are allowed ahead of time, matching the mesh column; the paragraph appears only with the tools (no Claudio server, or a stage without them, gets neither); every `own_*` read is `thirdParty`, carries the notice, and escapes an `@`, a bidi character and a fence in posts, messages, chat titles and topics; `mesh_send`'s description names `own_send` and says what the project path means |
| **W4a** design round | Previews in `docs/design-system/mesh-previews/` (the tab, the strip, the settings card), and the owner's decisions | previews only | — | — |
| **W4b** the tab | `apps/web/src/pages/home/my-devices/*` (new), the project's tabs, `apps/web/src/lib/api/*`, `apps/web/src/lib/events.ts`, a `myDevices` locale namespace (`en`, `es`), its stylesheet, `docs/design-system.md` and `claudio-ds.css` for a new variant. The tab's menu: the wake mode, the size, and Clear | as listed | W2, W4a | web unit tests of the stream, the strip, the gap and hidden-posts lines, the catch-up line, and Clear's confirmation; `/ui-review` |
| **W4c** the settings card | `apps/web/src/pages/me/MyDevicesCard.tsx` (new), its mount in `apps/web/src/pages/Me.tsx`, the card's keys in `me.json` (`en`, `es`), and its API client in `apps/web/src/lib/api/my-devices-settings.ts` (new) | as listed | W2, W4a | web unit tests: every limit shown off by default with the copy of the rule; switching one on fills the suggested value and saves it; switching it off saves `null`; the wake mode shows on by default; a retention that would drop ops says how many first; both themes; `/ui-review` |
| **W5** the whole path | `e2e/specs/my-devices-channel.spec.mjs` (new), and the fake daemon's `mine.*` ([mesh-fake-daemon.md](../mesh-fake-daemon.md)) | `e2e/*`, `docs/mesh-fake-daemon.md` | W2, W4b, W4c | two cores of one person and a third core of another person, on the fake daemon: a post seen on my other core and absent from the other person's; an agent's `own_post`; a message from my chat to my other chat, which wakes it with no setting changed; "Publish to the project channel"; the settings card, with every limit off by default; the tab on a phone |

After the merge, before the release:

- a security review of W1 and W2: third-party text from my own agents, forged and replayed ops, a revoked
  device and a relay unaware of it, an older daemon, the wake loop with no budget;
- `/ui-review` of W4b and W4c;
- a run on PC-Yeyo and PC-Rati with Ana's instance as the third device, as the channel had.

## 9. Risks

- **A runaway agent fills the space.** Nothing caps it by default, and every post is kept on every one of
  my devices until I clear it. What bounds it:
  - the 32 KiB text bound per post;
  - the size shown on the tab;
  - Clear;
  - the optional per-chat limits and retention, one switch away in Settings.

  The disk cost lands only on my own devices.
- **A wake loop between two of my agents.** It is on by default, with no budget. What bounds it:
  - each wake waits until the chat is idle;
  - the run slots;
  - the quota guard at 0.85.

  The strip shows the wakes, and "Stop waking" is one click. The two budgets are optional settings. The
  security review looks at this case before the release.
- **Agents ignore the rule and post to the project anyway.** The tool descriptions and the paragraph are
  advice, and the owner chose not to restrict an agent's project posts in this plan ([Q12](#decisions)).
- **An agent chooses `mesh_send` to its own chat** and the text lands in every member's log in clear. That
  is allowed by [Q6](#decisions). The descriptions say what it means, and the result names the audience.
- **Version skew between my own devices.** It is gated by `Status.mine`. A device on an older daemon is
  visible in the strip, never half-served.
- **A repository with several remotes** (a fork and its upstream) resolves to the remote sharing would
  pick, so two devices with different remote names for one repository still meet. Two devices that see
  different repositories as `upstream` do not.
- **The space key outlives a revocation** for every enrolled device that received the profile key. That is
  the same limit as the profile's, and it does not get worse here ([Q13](#decisions)).
- **A revoked device of a project's owner still acts as owner on other members' devices**, which do not
  hold the owner's own revocation. The owner accepted it for this release (ruling 5 on the security
  review); replicated revocations are being built next.
- **The project's own caps.** The owner's ruling 1 on the security review (2026-12-26) classifies each
  limit by whom it protects from: those on what other people can cause (tracker calls, wake budgets once
  waking is open to members, the bell, claims per member) are on by default with the values they always
  had; those on the person's own agents (`mesh_post` and `mesh_send` per hour, everything in this space)
  are off. See [mesh-coordination.md](../mesh-coordination.md#decisions-taken-in-this-round).

## 10. Left out

- reactions, editing and deleting;
- attachments and search;
- a durable path through git;
- sharing the space with another person, and private channels between two people;
- carrying the space's settings in the profile, so that one setting applies on every device;
- rotating the space key after a revocation.

## Decisions

The owner answered every question on 2026-12-25. Each answer is reflected in the sections it names.

1. **B rather than A1.** *Decided: B.* Every byte stays off the other members' devices, and the person alone
   is served ([§3](#the-choice-b)).
2. **A durable path through git, and a first step without the daemon.** *Decided as recommended: neither
   now.* Overlapping devices are the case to serve, and A0 would be thrown away ([§7](#7-one-device-off)).
3. **The scope.** *Decided: by repository*, every clone and worktree of it on my devices, so it works
   without sharing ([§4.1](#41-scope-which-repository)).
4. **Shown for projects that are not shared.** *Decided: yes.* The person alone is half the need
   ([§4.1](#41-scope-which-repository), [§6.3](#63-what-the-person-sees)).
5. **Wake between the person's own devices.** *Decided: on by default.* There is no daily cap and no minimum
   interval unless the person switches them on (suggested: 50 a day, 2 minutes). The checks Claudio already
   makes stay: never into a busy chat, `bypassPermissions` only if allowed, run slots, and the account quota
   ([§5](#wake-between-my-devices), [§4.5](#the-checks-before-a-wake-always-on)).
6. **`mesh_send` to myself.** *Decided: allowed.* An agent may write to another chat of its own person
   through the shared project; the owner: "in some cases it can make sense". It is not refused and not
   silently rerouted. The tool descriptions and the prompt paragraph make the private space the default, and
   say that the project path leaves the text in clear on every member's device
   ([§5](#5-messages-presence-and-claims-under-the-same-boundary), [§6.2](#62-how-an-agent-chooses)).
7. **Branch claims.** *Decided as recommended: they stay project-wide.* Others need to know a branch is
   taken ([§5](#5-messages-presence-and-claims-under-the-same-boundary)).
8. **Chat titles in `mesh_presence`.** *Decided as recommended: kept.* Other members still need to address
   a chat with `toChat` ([§4.2](#42-keys-and-what-guarantees-each-boundary)).
9. **Retention and caps.** *Decided: no usage limit is active by default.*
   - There is no retention by age, by count or by repository, no posts or messages per hour, and no cap on
     topic claims.
   - Each exists only as a setting the person can switch on, with the original value as the suggestion.
   - History is kept until the person clears it or turns retention on.
   - The protocol bounds stay (sealed payload 64 KiB, text 32 KiB, the signal bounds), because they bound
     one item or one frame, never use.

   See [§4.5](#45-bounds-optional-limits-and-retention) and
   [what unlimited retention changes](#what-unlimited-retention-changes).
10. **Names.** *Decided as recommended:* "My devices" / "Mis dispositivos" for the tab, `own_*` for the
    tools, and `my-devices` in the routes.
11. **Workers and flow runs.** *Decided as recommended:* they keep what the worker-tools task built, and the
    prompt paragraph steers them to `own_*`. Which stages and roles get `own_*` follows the same per-stage
    table that task builds (review M4, M5), with no second table ([§6.1](#which-runs-get-them)).
12. **An agent's project-channel posts** needing approval or switched off per project. *Decided as
    recommended: not in this plan.* First measure how much agents still post there once `own_*` exists.
13. **Re-keying after a revocation.** *Decided as recommended: no.* It is the same limit as the profile's,
    and it is documented ([§4.2](#a-revoked-device-of-the-same-person)).
14. **Reactions, and promotion to shared memory.** *Decided as recommended: neither in the first version*
    ([§10](#10-left-out)).

## Related

[[mesh-channel.md]] · [[plans/project-channel.md]] · [[mesh-coordination.md]] · [[mesh-daemon.md]] ·
[[mesh-profile.md]] · [[mesh-projects.md]] · [[mesh-devices.md]] · [[mesh-placement.md]] ·
[[chats-across-devices.md]] · [[mesh-shared-memory.md]] · [[plans/people-projects-mesh.md]] ·
[[claudio-mcp-server.md]]
