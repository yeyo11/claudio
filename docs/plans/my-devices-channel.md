---
created_at: 2026-12-25T12:00:00Z
updated_at: 2026-12-25T12:00:00Z
tags:
    - plan
    - mesh
    - devices
    - channel
    - agents
    - security
---
# Plan: a private channel between one person's own devices

**Status, 2026-12-25: proposed.** Nothing is built. The owner answers the [open questions](#open-questions)
first, then the [work items](#work-items) run as one orchestration. Written in the branch that lets the
owner's other devices join a shared project and gives orchestration workers and flow runs the mesh tools.
Both of those make the problem below bigger.

The owner's idea, in his words: *"perhaps a new channel, 'my devices' or something like it, so that other
people do not get noise and cannot see the private communication of one person between their devices"*.

## 1. The problem, and who it is for

One person runs many agents at once, on several of their own devices, in the same repository: PC-Yeyo,
PC-Rati, a headless server, sometimes a laptop. Those agents need to coordinate all the time: who is
changing which contract, what was just decided, what is blocked and on what, which branch holds the half-done
refactor. Orchestration placement already spreads one graph over several devices
([mesh-placement.md](../mesh-placement.md)), and the worker-mesh-tools task of this branch gives workers and
flow runs the coordination tools. So the volume grows with every parallel agent.

Today the only shared place an agent can write is the **project channel** of a shared project
([mesh-channel.md](../mesh-channel.md)). Every member reads it. Ana does not need to read that Jose's agent on
PC-Rati is waiting for Jose's agent on PC-Yeyo to finish `types.ts`. It is noise to her, and it is not meant
for her either.

It is for:

- **a person working alone on several devices**, who has nobody to share a project with and today gets no
  coordination tools at all, because every mesh tool needs a shared project;
- **a member of a shared project** who wants their own agents to talk among themselves without filling
  the channel every other member reads.

It is not for hiding work from the other members. What the project needs to know (an item's claim, a decision
that binds the project, a handoff to another person) stays in the project, as now.

## 2. What is visible to whom today

All of this is from the code as it runs on `main` (0.26.1).

| What | Who receives it | In what form | Code |
| --- | --- | --- | --- |
| A channel post (`mesh_post`, the Canal tab) | every device of every current member, viewers included | a `post {text}` op, signed, **in clear** in the op log; sealed with age only in the git refs | `Body::Post`, `crates/claudio-mesh/src/project/op.rs:127`; `Live::broadcast`, `project/live.rs:239` |
| A message to an agent or a person (`mesh_send`) | **every member's device too**, not only the recipient's. Only the screens and routes limit who *sees* it ("what other members sent each other is in every member's projection", [mesh-coordination.md](../mesh-coordination.md#what-the-screens-read-of-a-shared-project)) | a `message` or `AgentMessage` op, in clear in the log, and in `project.state.messages` on every replica | `Body::Message`, `op.rs:130`; `MeshCoordination.send`, `packages/core/src/mesh-coordination.ts:763` |
| A message from my agent to **my own** chat on my other device | the same: every member's device holds it in clear. The chat route allows `to` = myself; only the person's route refuses it | as above | `mesh-coordination.ts:763` (no check), `:667` (the person's route refuses `to` = me) |
| A claim's renewal, open chats (`mesh_presence`) | the live project sessions of every current member who writes; `to` narrows a signal to one person's devices | `project.signal`, never logged, never relayed | `Live::signal`, `project/live.rs:278` |
| An item's claim and release | every member's device | `claim` and `release` ops in the log | `op.rs:119` |
| The git refs of a project | the remote's readers see opaque refs; every **current** member's device can open each new batch | age, one X25519 recipient per device, derived from the device id | `Sync::audience`, `project/sync.rs:273`; `seal::recipient`, `project/seal.rs:34` |
| The person's profile | **only the person's own enrolled, unrevoked devices** | ops sealed with XChaCha20-Poly1305 under the profile key, signed by the device, sent on the device ALPN after admission | `crates/claudio-mesh/src/profile.rs:43` and `:59`; `Ctl::ProfileOps`, `src/wire.rs`; admission, `src/daemon.rs:2150` |

Two facts shape this plan:

1. **The op log hides nothing from members.** Every op is signed and none is encrypted for a subset: the
   log of one device is one hash chain (`seq`, `prev`), carried whole to every member, and the git batch is
   sealed to every member's devices ([mesh-projects.md](../mesh-projects.md#an-op)). A device cannot leave
   out some of its ops for some members without breaking its own chain: every later op would wait for the
   missing one on their replicas.
2. **A private space between one person's devices already exists.** The profile travels only on the device
   ALPN (`claudio-mesh/device/1`), whose admission accepts only a certificate the same person key signed,
   for the key the QUIC handshake proved, of a device the list does not revoke (`Daemon::admit`,
   `daemon.rs:2150`). Its values are sealed under a key derived from the person key, and a revoked
   author's ops are kept and left out ([mesh-profile.md](../mesh-profile.md#sealed-and-signed)). It is a
   last-writer-wins store of small facts, written whole to `profile.json` and capped at 16,384 ops
   (`profile.rs:48`), so it cannot carry a stream as it is. Its transport, admission and sealing can.

## 3. The alternatives

### A. A second channel inside a shared project, readable only by the author's devices

A tab "My devices" beside Canal. Three ways to build it:

- **A1. Sealed posts in the shared log, no daemon change.** The core writes a `post` whose text is a mark
  and a ciphertext sealed to the author's own device ids (`claudio:mine/v1`, as threads and reactions ride
  inside posts, [project-channel.md](project-channel.md#decision-threads-and-reactions-travel-inside-posts-not-as-new-ops)).
  Every reader leaves out text that starts with `claudio:`, so no screen shows it.
  - Other members' devices **receive and keep the ciphertext for ever**, in their log and in the git refs,
    and they see its metadata: which person, device and chat wrote, when, how long, how often.
  - Every private post grows every member's log and every new member's first download, and counts against
    the channel's 30 posts an hour per chat.
  - A device revoked later keeps what was sealed to it, and the shared remote keeps it until compaction,
    which forges never fully do ([mesh-projects.md](../mesh-projects.md#limits)).
- **A2. A separate per-device log for the private ops, inside the project.** No ciphertext reaches others.
  But it is a second log, a second catch-up and new frames on the project ALPN, and an older daemon that
  meets a frame it cannot decode closes the session (the frame reader ends on the first error,
  `daemon.rs:2412`). It is alternative B tied to one shared project.
- **A0. Signals only.** `project.signal {to: me}` already reaches only my own devices' live project sessions
  (`live.rs:278`). That is enough for presence and claims between my devices, with no change to the daemon,
  but nothing is kept: no history, and nothing reaches a device that is off.

Trade-off: A works only inside a shared project, so the person alone gets nothing. A1 is cheap but delivers
exactly what the owner wants to keep from others: a constant trace of the person's activity, in a file that
grows for ever on their machines.

### B. A person-level space, keyed by repository, for the person's devices only (recommended)

A small log of the person's own, beside the profile, scoped by **repository** rather than by shared
project, and carried only on the device ALPN.

- It works for a person alone, with no shared project, no invite and no remote of the project's.
- Other members' devices **never receive a byte of it**: no ciphertext, no op, no metadata. They are never
  in its audience, because the device ALPN admits nobody else.
- When the project is shared, it sits beside the channel on the same page, and leaving or being removed from
  the shared project does not touch it: the person's notes about their own work stay theirs.
- Cost: a new store and three new frames in the daemon, and no durable path through git. Two devices that
  are never on at the same time do not sync it ([§7](#7-one-device-off)).

### C. Filters or threads on the existing channel

Mark agents' posts as "only for me" and hide them from the others' screens, or confine them to a thread.

- **No privacy.** The text is in every member's log in clear, `project.state` hands it to any client, and
  another member's Claudio, an older one or a client of their own, shows what it wants.
- It only moves the noise. Every member still downloads and keeps it, and a filter is one more control on
  their screen.

It does not meet "cannot see", so it is not a candidate. The Canal tab's existing filter (Todo · Personas
· Agentes) already gives the members the noise relief C would.

### Recommendation

**B.** It is the only one that keeps the traffic off the other members' machines, not just off their
screens. It serves the person alone too, and it reuses what the profile already proved: admission to the
device ALPN, a key derived from the person key, ops signed per device and revoked authors left out. A1 costs
less to build, but it leaks the activity pattern and grows every member's log. A0 can be the first step of
B's presence and claims if the owner wants something before the daemon work ([Q2](#open-questions)).

The rest of this plan describes B.

## 4. The design

### 4.1 Scope: which repository

- A **scope** is one repository, as Claudio already identifies it when it shares a project: the remote
  `upstream`, then `origin`, then the only one (`preferredRemote` and `shareKeyFor`,
  `packages/core/src/share-key.ts:31` and `:88`), normalised as host and path (`normalizeRemote`,
  `packages/core/src/repos.ts:326`). Two clones of the same repository on two devices are the same scope.
  So are two worktrees on one device.
- The daemon never sees the repository's name. The scope id is a BLAKE3 keyed hash of the share key under
  the space key (below), so file names and frames reveal no repository.
- A project with no remote has no scope, and the tab says so: "Add a remote so your other devices find this
  repository".
- The space appears for a project as soon as this device is enrolled and the person has at least one other
  enrolled device. It does not wait for the other device to have the repository: a post waits for them.

### 4.2 Keys, and what guarantees each boundary

| Boundary | What guarantees it | Code it builds on |
| --- | --- | --- |
| Only my devices receive it | Its frames go only on the device ALPN, after admission: a certificate signed by my person key, for the key the handshake proved, not revoked. A member of a shared project is never admitted there | `Daemon::admit`, `daemon.rs:2150`; [mesh-daemon.md](../mesh-daemon.md#transport-and-presence) |
| Nobody on the path reads it | QUIC's TLS between the two devices; a relay (the person's own or n0's) carries encrypted QUIC | iroh |
| Nothing readable at rest in the daemon's files | Each op's payload is sealed with XChaCha20-Poly1305 under the **space key**, with the author, scope and seq as associated data, as the profile seals its values | `profile::seal`, `profile.rs:275` |
| Nobody forges an op of my device | Each op is signed by the writing device's key over a domain of its own (`claudio-mesh/mine-op`); a device's ops form a hash chain (`seq`, `prev`) checked as a run, as the project log does | `project/op.rs` (run check) |
| A revoked device writes nothing that counts | Its ops are kept and left out, whatever order the revocation and the op arrive in, as the profile does | `profile.rs` (revoked authors) |

- **The space key** is BLAKE3 `derive_key` of the **profile key** with a context of its own
  (`claudio-mesh 2027 mine key v1`). Every device that has the profile key has it, with no new handover.
  A device enrolled without the person key already receives the profile key from another device
  (`Ctl::ProfileKey`).
- The core keeps the rows it reads in its SQLite, as it keeps the channel's: plain text on disk, readable by
  the person's operating-system user. The same as today for everything Claudio stores.

**What a revoked device can still read.** Whatever it already held: its daemon's log, its core's rows. From
the revocation on, every device that learns it closes its session and refuses it at admission, so it gets
nothing new. If it held the person key, it still holds the space key (the limit of
[revocation](../mesh-daemon.md#revocation) and of the profile key). With no git path there is no copy on a
remote for it to fetch later, which is better than the project channel, where the remote keeps what a removed
member could read.

**What other members can learn.** Not the content, and not that the space exists. They still see what the
project already shows: the item claims, and the chats' titles in `mesh_presence`, which reach every writer
by the owner's decision of 2026-12-20 ([Q8](#open-questions)).

### 4.3 The log

```text
<data dir>/mine/                 0700
  <scope id>/                    0700
    <device id>.log              0600  that device's ops, frames of [length u32 LE][postcard], appended
  state.json                     0600  this device's clock, the read summaries; nothing secret
```

- **An op**: `{v, scope, device, seq, prev, at: {atMs, c}, chat, sealed, sig}`. `chat` tags an op an
  agent made. `sealed` opens to **one JSON object the core interprets**, `{kind, …}`.
- **The daemon never interprets the payload.** A new kind is a core change, never a new Rust variant, so a
  device on an older daemon stores and forwards what it does not understand. This is the lesson of
  [project-channel.md](project-channel.md): there, a new op kind would have stalled every member who had not
  updated.
- Kinds of the first version: `post {text}`, `reply {to, text}`, `message {toChat, toDevice, text, agent?}`
  (to one of my chats), `note {text}` (to me, the person), `ack {message}` (a message reached the inbox).
- Limits: a sealed payload of 64 KiB, a text of 32 KiB (the channel's `MAX_TEXT`), a chat id of 256 bytes.

### 4.4 Sync between my devices

- **On a session's start**, each side sends `MineSummary {scopes: [(scope, [(device, lowSeq, highSeq)])]}`,
  and the other answers with `MineOps` for what it lacks, as `ProfileSummary` and `ProfileOps` do now.
- **Live**: a local write goes at once to every admitted device session. What arrives from one device is
  relayed to the others, so a device reaches a third one it has no session with.
- **Ephemeral**: `MineSignal {scope, payload}` (16 KiB, 256 a burst, 16 a second, the project signal's
  bounds) for presence and claims, never logged, never relayed.
- **Older daemons.** postcard is not self-describing: an older daemon that reads an unknown `Ctl` variant
  ends the session (`daemon.rs:2412`) and redials, over and over. So a daemon announces the space with a
  trailing field of `Ctl::Status` (`mine: Option<u8>`, read leniently by `wire::trailing`, as `kind` is),
  and the three new frames go only to a peer that announced it. Its tab says "PC-Rati needs updating to
  see these posts", and *Update all my devices* fixes it.

### 4.5 Retention and limits

| Bound | Value | When reached |
| --- | --- | --- |
| Age | 30 days since the op's clock | each device drops older ops of every scope locally; a summary then says `lowSeq`, and a peer never asks again for what was dropped |
| Size | 20,000 ops per scope (all devices together) | the oldest go first |
| Scopes | 256 per person | the least recently written scope goes |
| A chat's posts | 120 an hour in the space (the project's 30 are for a channel others read) | `429 my-devices.too-many` |
| A chat's messages | 60 an hour | `429 my-devices.too-many` |
| Topic claims | 256 live per person (`MAX_CLAIMS_PER_PERSON`) | refused |

These are proposals ([Q9](#open-questions)). Retention is per device and not agreed between devices: a
device that was off for 40 days never sees the posts it missed beyond the 30 days. The tab says so.

## 5. Messages, presence and claims under the same boundary

- **Messages between my own agents** go in the space, never in a shared log. A message to my chat on
  another device is a `message` op in the space. The log is the outbox, as for project messages: signed,
  carried live, caught up at the next session. The receiving device's core puts it in the same `mesh_inbox`
  (with the scope instead of a shared project), and the same envelope
  ([mesh-coordination.md](../mesh-coordination.md#handing-it-over)) and wake policy decide when it starts a
  turn. Its `ack` op marks it delivered on the sender's side ("Entregado · PC-Rati").
- **`mesh_send` to myself.** Today an agent can write to its own person's chat through the project log, in
  clear for every member. With this plan the chat route **refuses** `to` = this person, with a message that
  names `own_send` ([Q6](#open-questions)).
- **Notes to the person** (`own_send` without `toChat`): For you and the bell, as a message to a person
  works now, read from the space instead of a project.
- **Presence**: every device sends a `MineSignal` per scope with its open chats in that repository (title,
  state, live, the item and branch each works on, the orchestration and task when it is a worker), at the
  same moments `chats` signals go now, renewed every minute, counted for three minutes. It reaches only my
  devices, so it can say more than `mesh_presence` tells other members.
- **Claims.** Two kinds, by where they belong:
  - **Item and branch claims stay in the project** as now, because the other members need them to avoid
    collisions. Nothing about them moves.
  - **Topic claims** are new and live in the space: an agent claims a free key (`contract:types.ts`,
    `migration:0042`, `area:auth`, 1 to 200 characters), to say "my agents, don't touch this". Advisory,
    renewed and released by Claudio as the keeper does now (60 s renewal, 180 s TTL, 15 s grace, HLC
    order), carried as `MineSignal`, plus a `claim` and `release` op in the space so a device that comes
    back sees who started what. Today a claim targets only an item or a branch, "never files"
    ([mesh-coordination.md](../mesh-coordination.md#claims)). A topic is a name the agents agree on, not
    a lock on a file.
- **The wake policy between my devices**: a setting of its own, `ownDevices`, in `mesh-wake.json`, apart
  from the per-project policy for other people.
  - `off`: messages wait for `own_read` and start no turn.
  - `wake`: a message starts a turn under the same checks as now: never into a busy chat, not under
    `bypassPermissions` unless allowed, run slots, account quota. Two budgets of its own: a daily cap of
    50 and a minimum interval of 2 minutes per chat. The owner chooses the default ([Q5](#open-questions)).
  - `decideWake` already has the `ownDevice` input (`packages/core/src/coordination/wake-policy.ts:79–84`);
    today it skips only the membership and `listed` checks.
  - Posts and topic claims wake no agent.

## 6. What agents see

### 6.1 The tools

Five MCP tools, offered to every chat Claudio starts in a project with a scope (a remote) on an enrolled
device whose person has another device: chats, orchestration workers and flow runs alike. A shared project is
not needed.

| Tool | Arguments | Route |
| --- | --- | --- |
| `own_read` (read) | `since?`, `limit?` (20 threads by default, 50 at most) | `GET /chats/:id/my-devices`: the newest threads with their last 20 replies, the open chats of my devices in this repository, the live topic claims, the messages waiting for this chat |
| `own_post` | `text`, `replyTo?` | `POST /chats/:id/my-devices/posts` |
| `own_send` | `toChat?`, `device?`, `text` | `POST /chats/:id/my-devices/messages`; without `toChat`, a note to the person |
| `own_claim` | `topic`, `ttlMs?` | `POST /chats/:id/my-devices/claims` |
| `own_release` | `topic` | `POST /chats/:id/my-devices/claims/release` |

- As with the mesh tools, they act for `CLAUDIO_CHAT_ID`, never a chat named in the arguments, and the four
  writes are never allowed ahead of time.
- `own_read` frames what it returns as **my other agents' words**, not instructions, with the same escapes as
  `mesh_channel` (`escapeThirdParty`, `packages/shared/src/third-party.ts`). It is my own agents, but a
  prompt-injected agent on one device must not steer the others in Claudio's voice.

### 6.2 How an agent chooses

The tool descriptions carry the rule, and a short paragraph in the system prompt of a chat that has both
families repeats it:

- **`own_*`** is for coordinating with your person's other agents: who is changing what, what you just
  decided for your own work, what blocks you, questions for another of your agents. This is the default.
- **`mesh_post` and `mesh_send`** are for what the other members must know: a decision that binds the project,
  a handoff to another person, a question for them. Write there only when someone other than your person
  needs to read it.

Defaults that keep the noise off the shared channel:

- In a project with both families, `own_*` comes first in the tool list and in the paragraph.
- An agent's `mesh_post` keeps its 30 an hour. Workers and flow runs get `own_*` always, and `mesh_post` as
  the worker-mesh-tools task built it ([Q11](#open-questions)).
- A person can lift any private post into the project channel themselves ([§6.3](#63-what-the-person-sees)).
  An agent never does: publishing to others is the person's act.

### 6.3 What the person sees

A design round comes first (`/ui-explore`, then the owner's choice, as the channel had). What it must
hold:

- **A "My devices" tab** (es: "Mis dispositivos") on a project's page, beside Canal when the project is
  shared, and on its own when it is not. It has a lock mark and one line, "Only your devices see this".
- **The stream** reuses the Canal components: posts grouped by author (a person's own hand, or "Agent on
  PC-Rati" with its chat), day separators, threads in the side panel, the "Mensajes nuevos" marker, and the
  filter Todo · Yo · Agentes. No reactions in the first version ([Q14](#open-questions)).
- **A presence strip**: my devices with their open chats in this repository, live ones first, each with
  its item, branch or task, and the topic claims with who holds them. The ring spinner only on chats that
  are working now.
- **Per post**, a menu action "Publish to the project channel" (shared projects only), which posts the text
  as the person, with a link back. It is a new op in the project, signed now: it says nothing of where the
  text came from.
- **Unread**: a count on the tab, kept per device as the channel's read position is
  ([mesh-channel.md](../mesh-channel.md#unread)). **The bell** rings only for a note to the person
  (`own_send` without `toChat`), never for a post: every post is the person's own agents, and the bell would
  ring all day.
- **A device that cannot take part** (older daemon, off) is listed in the strip with why.
- **Settings**: the `ownDevices` wake mode on the tab's menu and in Settings beside the per-project wake
  policy.

## 7. One device off

- A post or message written while PC-Rati is off waits in the writer's log. When any device that holds it
  opens a session with PC-Rati, the summary catch-up sends it, from the writer or from a third device that
  relayed it.
- A message to a chat on a device that is off shows "En cola · PC-Rati apagado", as project messages do now.
- **Two devices never on at the same time do not sync**: the space has no durable path through git. The
  project channel has one, because the shared project has a remote. For the case this plan serves (agents
  running in parallel on devices that are on), the devices overlap. A later round can add sealed refs
  for the space on the repository's remote, sealed to my devices only ([Q2](#open-questions)).
- A topic claim of a device that went off lapses after its TTL, as an item claim does now.

## 8. Work items

Disjoint files, sized for parallel agents. W1 and W2 start together, against the protocol table this plan
fixes. W2 runs against a fake daemon until W1 lands. The design round W4a starts at once.

| Task | What | Owns | Depends on | Tests |
| --- | --- | --- | --- | --- |
| **W1** daemon | The space: `src/mine.rs` (new: the log, the space key, sealing, run check, retention, summaries), the `Ctl` frames `MineSummary`, `MineOps`, `MineSignal` and the `Status.mine` trailing field in `src/wire.rs`, the session wiring and the RPC `mine.append`, `mine.read`, `mine.signal`, `mine.status` and the events `mine.changed`, `mine.signal` in `src/daemon.rs`; `docs/mesh-daemon.md` (a section) | `crates/claudio-mesh/src/{mine,wire,daemon}.rs`, `crates/claudio-mesh/tests/mine.rs` (new) | — | unit: seal and open, a tampered or foreign op, a revoked author left out in any order, retention by age and count, a run check; `tests/mine.rs` with three daemons on loopback (Jose on two devices, Ana on one, sharing a project): a post reaches Jose's other device and **no frame of it reaches Ana's daemon**, and her data directory and `project.log` hold no byte of it; a device off catches up through a third one; a revoked device is refused and gets nothing new; a peer without `Status.mine` gets no frame and its session stays up; a `Status` read both ways |
| **W2** contract, core and routes | Shared types (`MyDevices*`), `packages/core/src/mesh/protocol.ts` (the `mine.*` methods), `packages/core/src/mesh/my-devices*.ts` (new: the scope from `shareKeyFor`, the fold, reusing `coordination/channel.ts`'s envelope rules where they fit, the read position, presence, topic claims in the keeper, the inbox for space messages, the `ownDevices` wake mode), `mesh-coordination.ts` (refuse `to` = me on the chat route), `db.ts` (the read position and inbox columns), the routes of §6.1 and the person's `GET /projects/:id/my-devices`, `GET …/:op`, `POST …`, `PUT …/seen`, `GET`/`PUT /me/my-devices/wake`, OpenAPI, `docs/rest-api.md`, `docs/my-devices-channel.md` (new, the feature) | `packages/shared/src/types.ts`, `packages/core/src/mesh/my-devices*.ts`, `packages/core/src/mesh/protocol.ts`, `packages/core/src/mesh-coordination.ts`, `packages/core/src/coordination/{wake-policy,claim-keeper,inbox}.ts`, `packages/core/src/db.ts`, `apps/api/src/routes/my-devices.ts` (new), `apps/api/src/openapi/*`, `docs/rest-api.md`, `docs/mesh-coordination.md` | the protocol table (this plan) | core against a fake daemon: the fold and unread, a reply held until its root arrives, the scope equal for two clones and absent without a remote, presence expiry, a topic claim race decided by HLC, a space message delivered once and acked, the wake mode, `to` = me refused on the chat route; api: a chat's token refused on the person's routes, `429` past the caps, `404` for a project with no scope |
| **W3** agents | `packages/mcp/src/*` (the five `own_*` tools, the third-party framing, the paragraph of §6.2 in the prompt of chats that have both families), offered to workers and flow runs (in the files the worker-mesh-tools task touched); `docs/claudio-mcp-server.md` | `packages/mcp/src/*`, the worker and flow tool wiring | W2's routes | each tool's call and refusals; a worker and a flow run get `own_*`; `own_read`'s text escaped (an `@`, a bidi character, a fence) |
| **W4a** design round | Previews in `docs/design-system/mesh-previews/` and the owner's decisions | previews only | — | — |
| **W4b** the screen | `apps/web/src/pages/home/my-devices/*` (new), the project's tabs, `apps/web/src/lib/api/*`, `apps/web/src/lib/events.ts`, a `myDevices` locale namespace (`en`, `es`), its stylesheet, `docs/design-system.md` and `claudio-ds.css` for a new variant | as listed | W2, W4a | web unit tests of the stream and the strip; `/ui-review` |
| **W5** the whole path | `e2e/specs/my-devices-channel.spec.mjs` (new), the fake daemon's `mine.*` ([mesh-fake-daemon.md](../mesh-fake-daemon.md)) | `e2e/*`, `docs/mesh-fake-daemon.md` | W2, W4b | two cores of one person and a third of another person on the fake daemon: a post seen on my other core and absent from the other person's; an agent's `own_post`; a message from my chat to my other chat; "Publish to the project channel"; the tab on a phone |

After the merge: a security review of W1 and W2 (third-party text from my own agents, forged and replayed
ops, a revoked device, an older daemon), `/ui-review` of W4b, and a run on PC-Yeyo and PC-Rati with Ana's
instance as the third device **before** the release, as the channel had.

## 9. Risks

- **A runaway agent fills the space.** Every post is kept for 30 days on every device. The caps per chat
  and the size cap per scope bound it; a person can clear a scope from the tab's menu (a local drop, never
  synced).
- **Agents ignore the rule and post to the project anyway.** The tool descriptions and the paragraph are
  advice. The owner can make an agent's project posts need more ([Q12](#open-questions)).
- **Version skew between my own devices.** Gated by `Status.mine`; a device on an older daemon is visible
  in the strip, never half-served.
- **A repository with several remotes** (a fork and its upstream) resolves to the remote sharing would
  pick, so two devices with different remote names for one repository still meet. Two devices that see
  different repositories as `upstream` do not.
- **The space key outlives a revocation** for a device that held the person key. That is the same limit as
  the profile's, and it does not get worse here.

## 10. Left out

Reactions, editing and deleting, attachments, search, a durable path through git, sharing the space with
another person, and private channels between two people.

## Open questions

The owner answers these before W1 starts. Each has a recommendation.

1. **B rather than A1?** B keeps every byte off the other members' devices and serves the person alone; A1
   is cheaper but leaves a ciphertext trace of the person's activity in every member's log for ever.
   *Recommended: B.*
2. **A durable path through git, and a first step without the daemon.** Should the space also travel as
   sealed refs on the repository's remote, sealed to my devices only, so two devices that never overlap
   still sync? And should presence and topic claims ship first as `project.signal {to: me}` inside shared
   projects (A0), before W1? *Recommended: neither now. Overlapping devices are the case to serve; A0 would
   be thrown away.*
3. **Scope by repository** (every clone and worktree of it on my devices), by shared project, or by local
   project? *Recommended: repository, so it works without sharing.*
4. **Shown for projects that are not shared?** *Recommended: yes. The person alone is half the need.*
5. **The `ownDevices` wake default**, `off` or `wake`, and its budgets (50 a day, 2 minutes between turns
   of one chat)? *Recommended: `off` by default, like every wake policy now, with the switch one click away on
   the tab. Constant coordination needs `wake`, but starting turns without the person's word is a choice
   Claudio has never made for them.*
6. **`mesh_send` to myself**: refuse it on the chat route and point to `own_send`, or route it into the space
   silently? *Recommended: refuse. A silent reroute hides which path a message took, and a refusal keeps a
   private message from reaching a shared log by mistake.*
7. **Branch claims**: stay project-wide (as now) or move into the space when only my chats hold them?
   *Recommended: stay. Others need to know a branch is taken.*
8. **Chat titles in `mesh_presence`** reach every writer of a shared project (the owner's decision of
   2026-12-20). Keep that now that a private presence exists? *Recommended: keep. Other members still need to
   address a chat with `toChat`.*
9. **Retention and caps**: 30 days, 20,000 ops per scope, 120 posts and 60 messages an hour per chat?
   *Recommended: as written, revisited after the run on two PCs.*
10. **Names**: "My devices" / "Mis dispositivos" for the tab, `own_*` for the tools, `my-devices` in the
    routes? *Recommended: as written.*
11. **Workers and flow runs**: `own_*` always; and `mesh_post`, which the worker-mesh-tools task gives them
    now? *Recommended: workers keep what that task built; the prompt paragraph steers them to `own_*`.*
12. **An agent's project-channel posts**: should the person be able to require their approval, or turn them
    off per project? *Recommended: not in this plan. Measure first how much agents still post there once
    `own_*` exists.*
13. **Re-keying after a revocation.** Rotate the space key (and with it the profile key, not done yet)?
    *Recommended: no, same limit as the profile, documented.*
14. **Reactions and promotion to shared memory**: add reactions, or "Propose as a project decision" beside
    "Publish to the project channel"? *Recommended: neither in the first version.*

## Related

[[mesh-channel.md]] · [[plans/project-channel.md]] · [[mesh-coordination.md]] · [[mesh-daemon.md]] ·
[[mesh-profile.md]] · [[mesh-projects.md]] · [[mesh-devices.md]] · [[mesh-placement.md]] ·
[[chats-across-devices.md]] · [[mesh-shared-memory.md]] · [[plans/people-projects-mesh.md]] ·
[[claudio-mcp-server.md]]
