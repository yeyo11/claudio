---
created_at: 2026-12-25T21:00:00Z
updated_at: 2026-12-28T18:00:00Z
tags:
    - mesh
    - devices
    - channel
    - agents
    - api
    - feature
---
# My devices: a private space between one person's own devices

One person runs agents on several of their own devices in the same repository. Those agents coordinate
here, in a space only that person's devices receive: posts and replies, messages between the person's
own chats, notes to the person, presence and topic claims. No other member of a shared project receives
a byte of it: no ciphertext, no op and no metadata. It works for a project that is not shared too.

This is W2 of [plans/my-devices-channel.md](plans/my-devices-channel.md), the contract, the core and the
routes. The daemon's side (W1) is described in [mesh-daemon.md](mesh-daemon.md); the agents' tools (W3)
in [claudio-mcp-server.md](claudio-mcp-server.md).

- Code: `packages/core/src/mesh/my-devices-space.ts` (the service), `my-devices-store.ts` (the rows),
  `my-devices-claims.ts` (topic claims), `my-devices-settings.ts` (`my-devices.json`), and
  `apps/api/src/routes/my-devices.ts` (`myDevicesChannelRoutes`).
- Contract: the `MyDevices*` types, `OwnDevicesWakePolicy` and `MeshMyDevicesEvent` in
  `packages/shared/src/types.ts`; the `mine.*` methods and events in `packages/core/src/mesh/protocol.ts`.

## The rule: no limit is on by default

The space is the person's own agents talking to each other, so, by the owner's ruling 1, no usage limit
is active by default here: the limits on what *other people* can cause (tracker calls, the bell, claims
per member, wake budgets once waking is open to members) are on by default, and they live in the shared
projects' settings ([mesh-coordination.md](mesh-coordination.md#decisions-taken-in-this-round)). Every
limit below is a setting the person switches on, filled with a suggested value when they do. A stored `null` means off. Only the bounds on one item or one frame stay,
because they protect against corrupt or hostile data and never count use.

| What | Kind | Default | Suggested when switched on |
| --- | --- | --- | --- |
| Text of a post, reply, message or note | bound | 32 KiB | — |
| An op's payload | bound | 64 KiB | — |
| A chat id; a topic | bound | 256 bytes; 1 to 200 characters | — |
| A presence signal | bound | 16 KiB, more signals past it | — |
| `retention.maxAgeDays` | setting | `null` | 30 |
| `retention.maxOpsPerScope` | setting | `null` | 20,000 |
| `retention.maxScopes` | setting | `null` | 256 |
| `limits.postsPerHour` (per chat) | setting | `null` | 120 |
| `limits.messagesPerHour` (per chat) | setting | `null` | 60 |
| `limits.topicClaims` (live, this device knows of) | setting | `null` | 256 |
| `ownDevices.dailyCap` | setting | `null` | 50 |
| `ownDevices.minIntervalMs` | setting | `null` | 2 minutes |

The retention and limits are in `my-devices.json` in the core's data directory, per device: `GET`/`PUT
/me/my-devices/settings`. The core hands the retention to the daemon with `mine.configure`, and applies it
to its own rows. Before the person confirms switching retention on, `POST /me/my-devices/settings/preview`
takes the same body and answers `{retention, wouldDrop}`: how many ops this device would delete now, every
repository together, counted by the daemon's `mine.configure` dry run. Nothing is saved or deleted. The
Tú page's My devices card asks it before its confirmation dialog, which opens with that count ("1,234
posts, replies and messages are deleted on this device now", or "Nothing is deleted…"); when the preview
fails the dialog still says what goes, without a number. A limit switched on answers `429 my-devices.too-many` to the chat that reaches it, and the
message names the setting. The hourly caps count the chat's ops in the space's own log over the last hour,
so a restart does not reset them.

## Scope: a repository

A scope is one repository, identified the way sharing identifies it: `shareKeyFor` (`upstream`, then
`origin`, then the only remote, normalised as host and path). Two clones of one repository on two devices,
and two worktrees on one device, are the same scope. A project whose repository has no remote has no scope:
its routes answer `404 my-devices.no-scope`, "Add a remote so your other devices find this repository".
A daemon without the space (one older than the space) answers `mine.status` with `enabled: false` and
names no scope: the routes then answer `503 my-devices.no-space` ("update Claudio on this device"), not
"add a remote", and the `own_*` tools are not offered until a status says the daemon has the space (L2
of the security review).

A project's scope is trusted for a minute; then its share key is read again, so a project whose remote
changed moves to the new repository's space within that (L3).

The scope id is a keyed hash of the share key under the space key, which only the daemon holds. The core
asks for it with `mine.status {shareKey}`, which answers it as `scope`. The daemon keeps no key it was
given, and no file or frame of the space names a repository.

The space appears once this device is enrolled and the person has another device that is not revoked:
before that the routes answer `409 my-devices.alone`.

## The protocol the core speaks

The daemon (W1) keeps each scope's log, sealed under the space key and signed per device, and carries it
only on the device ALPN. The plan's protocol table is the contract between the core and the daemon
([plans/my-devices-channel.md §4.6](plans/my-devices-channel.md#46-the-socket-protocol-between-the-core-and-the-daemon)).
The core's guards (`MESH_RESULT_GUARDS` in `protocol.ts`), the daemon and the fake daemon all follow it:

| Method | What |
| --- | --- |
| `mine.append {scope, payload, chat?}` | appends one op of this device's; `payload` is one JSON object, never text; answers the op |
| `mine.read {scope, after?, limit?}` | the ops above `after` (the last page's `cursor`), at most `limit` (500, brought into 1 to 2,048): `{scope, ops, cursor, floors, more, gaps, hidden, unreadable}` |
| `mine.signal {scope, payload, to?}` | an ephemeral message to the person's other devices that announced the space: `{scope, devices}` |
| `mine.status {scope? \| shareKey?}` | `{enabled, held, version, holdsKey, scope?, scopes: [{scope, bytes, ops, lastWriteMs, authors: [{device, floor, head, ops}], catchingUp: [{device, author, have, of}], forks: [{device, seq, here, there, atMs}]}], retention, peers, framesReceived}` |
| `mine.configure {retention, dryRun?}` | the retention in force here, each value `null` unless switched on: `{retention, dropped}`, or `{retention, wouldDrop}` with `dryRun` |
| `mine.clear {scope}` | drops the scope's ops here, keeping each author's head: `{scope, dropped}` |

Events: `mine.changed {scope, devices, from}` when new ops were stored, `mine.signal {scope, device,
deviceName, payload}` from another device, and `mine.held {held: false, from}` when this run caught up
with another device and its writes go. `mine.append` answers the errors `held` (this run has not caught up
yet) and `forked` (this device's own chain forked in that scope). A `mine.read` page stops at about 4 MiB
of ops as well as at `limit`, always past one, with `more`, so a page may bring fewer than the core asked
for and the core goes on while `more` says so. The space speaks version 2 since the security review. An op reaches the core as `{scope, device, seq, op, at: {atMs,
c}, chat, payload}`, verified and opened, with a revoked author left out. The core moves its cursor to the
page's `cursor`, so it never asks again for what the daemon does not hold. `MeshPresence.mine` is the
version of the space a device's daemon announced on the live session; null for one that is off or does
not take part, which the strip shows as needing an update while it is on.

The daemon never reads `payload`: it is one JSON object of the core's, `{v: 1, kind, …}`. A new kind is a
core change; a kind this version does not know is stored and skipped.

| Kind | Fields | What it does |
| --- | --- | --- |
| `post` | `text, agent?` | a thread's root |
| `reply` | `to, text, agent?` | a reply in the thread of `to` (always a root) |
| `message` | `toChat, toDevice, text, agent?, run?` | to one of the person's chats; `run` is who drives the sending chat (`person`, or `claudio` for a run Claudio started), and a `claudio` message never wakes an interactive chat: it waits in its inbox (M2 of the 2026-12-27 review) |
| `note` | `text, agent?` | to the person: For you and the bell |
| `ack` | `message` | the device named in a `message` put it in the chat's inbox |
| `claim`, `release` | `topic` | who started what, for a device that comes back |

## In the core

`MyDevicesSpace` starts once the mesh runs on an enrolled device.

- **The fold.** The core reads each scope from a cursor per author (`my_devices_authors`) into rows
  (`my_devices_ops`), a page of 512 at a time, at every `mine.changed`, at start for every scope it or the
  daemon holds, and before a read. It never loads a whole log. The cursor stays when the rows are cleared,
  so nothing is read twice.
- **The stream.** The threads' roots, newest first; a reply is held, not shown and not counted, until its
  root arrives. A revoked device's posts are left out, and `hidden` counts them for one line in their
  place. `gaps` names each author whose history here starts above its first op, where the stream shows
  "Older posts were cleared on PC-Yeyo".
- **Unread.** The posts and replies of the person's agents after this device's read position
  (`my_devices_reads`); the person's own hand is never unread. The first look puts the position where the
  stream ends, and it never goes back.
- **Messages.** A `message` op is the outbox. The device it names puts it in `mesh_inbox` once, under
  `messageIdOf(op)`, with the scope in the row's `scope` column, only for a chat of the same repository;
  it acks it with an `ack` op, once, and the wake service decides the turn under `ownDevices`. The
  sender's answer says `delivered` once the ack is read. A message without `device` goes to the device
  whose last signal listed the chat.
- **What `own_send` answers.** The ack is the receiving core's op, so it cannot be on the sending device
  when the message is written; 0.27.0 read it right then and answered `delivered: false` for messages the
  other chat received within seconds. The call now waits for the ack while the receiving device is online,
  up to 8 seconds (`ACK_WAIT_MS`; two real daemons on one host answer in about 60 ms), woken by the fold
  that reads it. Without it the answer is `delivered: false, queued: true`, at once for a device that is
  off. `own_read` lists the chat's last 20 messages as `sent`, each `held` (kept while this device holds
  its writes), `queued` (in the space, no ack by the device it names) or `delivered`, so the agent learns
  later what the answer could not say. Only an ack by the device the message names counts. Nothing on the
  wire changed: a 0.27.0 peer acks as before, and its own `own_send` keeps its old answer.
- **Delivery is retried from the rows** (M3 of the security review). The ack is what says a message
  reached the inbox, so every stored message to this device that it has not acked
  (`MyDevicesStore.unacked`) is delivered again: after every read of the space, at start, when the daemon
  lets writes go, and every minute. A scope that could not be read (the daemon or git did not answer) is
  "try again", never "not this repository"; a core that stopped between keeping the row and the inbox
  delivers it at the next pass. The inbox keeps each message once, so a second pass only acks.
- **Held writes** (the owner's ruling 4). Every start of the daemon holds this device's writes to the
  space until it has caught up with another of the person's devices, so a device restored from a backup,
  or a copied data directory, never signs again a seq it already signed. The core keeps what is written
  meanwhile in `my_devices_held`, in order, answers the post or message with `held: true` (and a null op
  or id), and sends it all at `mine.held`, or at the next minute; an ack is not kept, the next delivery
  pass writes it. A first device, or one with no other device in the list at start, is not held. The tab
  says "This device holds what it writes here until it catches up…", with how many writes wait.
- **Forks.** A fork that happens anyway is found by the daemon (a different hash at a held seq, a `prev`
  that does not match, or a summary's head hash) and listed in `mine.status` per scope. The page carries
  it as `forks: [{device, deviceName, seq, at}]` and the tab names the device, never silently. A device
  whose own chain forked writes no more in that scope: `mine.append` answers `forked` and the core
  `409 my-devices.forked`, telling the person to enrol it again as a new device.
- **Notes** to the person reach *For you* (`notesForYou`, for 90 days, under a local project of their
  repository) and ring the bell as `mesh.message`.
- **Presence.** Each device sends one `mine.signal` per repository with all its open chats there (title,
  live, working, item, branch) and its topic claims, at every change of its chats and every minute; more
  than one only past the signal's 16 KiB. What another device said counts for three minutes from its last
  signal, on this device's own clock. The person's strip lists every chat a device said; a chat's read
  (`own_read`) lists every device of the person before the threads, each with only its chats that run now
  and the rest counted as `closedChats`, cut on reading so a peer on 0.27.0 is read the same way. The MCP
  answer's cut never shortens that list of devices: tested with three machines, one device's 49 to 77
  closed chats of old orchestrations used to push the other devices out of the answer.
- **Topic claims** (`TopicClaims`): a free key the agents agree on, exclusive per repository. Advisory,
  renewed in every signal while the chat's process lives (180 s TTL by default, 15 s grace), released at
  once when it exits, and a race won by the earlier hybrid clock on every device; the loser's chat gets a
  notice. A claim and a release are also ops in the log.
- **Events.** `mesh.my-devices {projectId, scope, change}` (`posts`, `presence`, `claims`, `cleared`) for
  the screens, owner's stream only like every `mesh.*` event; `mesh.inbox` for a message in a chat's inbox.

## Waking between my devices

`ownDevices` in `mesh-wake.json` is on by default: `{mode: 'wake', dailyCap: null, minIntervalMs: null,
allowBypass: false}`. See [mesh-coordination.md](mesh-coordination.md#the-policy) for how `decideWake` takes
it. This default is the space's (`own_send`): a `mesh_send` between the person's own chats comes through a
shared project and wakes only when that project's wake mode is not `off`, its default. With no budget, a wake loop between two of the person's agents is bounded by the chat being idle, the
run slots and the quota guard; `mode: 'off'` stops it. The quota guard does nothing while the account's
use is unknown.

Only interactive chats and workers whose task still runs are woken (the owner's ruling 2,
`WAKE_ROLE_TABLE`, quoted in [mesh-coordination.md](mesh-coordination.md#the-policy)): to a finished
task's chat, a flow stage, or a chat that reviews or judges, a message waits in the inbox. A turn another
agent's message started never becomes a task's result. A chat that runs any shell command unasked
(`bypassPermissions`, or `Bash` whole in its allow list) is woken only when the person allows it with
`allowBypass` (the owner's ruling 3), **except by a message from a chat the person drives, through this
space**, which wakes it with no switch.

### A message from the person's own chat wakes as the person's would

Decided on 2026-12-28 from the owner's test of 0.27.0 with three machines. `own_send` from his
interactive chat on one device reached his interactive chat on another, and stayed in its inbox (`queued`)
until he told that chat to call `own_read`. The inbox row said why: reason `bypass`, sender `run: person`.
Every chat of his runs in `bypassPermissions`, and `allowBypass` is `false` by default, with no switch for
it on the My devices card, so no `own_send` between his chats could ever start a turn.

The owner's standing rules settle the default:

- no usage limit is on by default for the person's own agents (ruling 9 of the plan);
- what a run Claudio started sends never wakes an interactive chat (M2 of the 2026-12-27 review).

A message from one of the person's own interactive chats to another is neither. Its sender is the
person's own agent, writing through a space no one else reads or writes, so it starts a turn when the
receiving chat is idle, as the person's own message would. `decideWake` skips the `bypass` check when the
message came through the space (`mySpace`) and its sending chat is one the person drives (`run:
'person'`, which the sending device's core writes into the signed op, never the agent). Everything else
holds: the role table, a busy chat, the run slots, the quota guard, `mode: 'off'` and the person's
budgets.

`allowBypass` still decides, `false` by default:

- a message from a run Claudio started (`run: 'claudio'`) to a worker that runs any command unasked;
- a message whose sender did not say who drives it;
- a `mesh_send` between the person's own chats through a shared project, whose log carries other
  members' text (the owner's ruling on M4).

Peers on 0.27.0 already write `run` into every `own_send`, so the receiving device's update is enough.

On the Tú page's My devices card the two budgets apply only while waking is on. Switched off there,
their rows are hidden but keep their room until the card is left (`wakeRows` in
`apps/web/src/pages/me/MyDevicesCard.tsx`): shrinking the card would move the switch the person just
pressed from under the pointer at the foot of a scrolled page. A card drawn with waking already off
shows no rows and leaves no room.

### A wake loop

Decided by the owner on 2026-12-26: a loop is **told, never cut**. When two chats of the person's own
devices wake each other back and forth repeatedly, the person gets one notice naming the two chats, with
a **Stop waking** action (`PUT /me/my-devices/wake` with `mode: 'off'`). Nothing is paused, refused or
delayed because of it.

- **What counts.** `WakeLoopDetector` (`packages/core/src/coordination/wake-loop.ts`) watches, per pair of
  chats, the messages between them that wake one: on each device, what its chats send to another of the
  person's chats (`own_send` with `toChat`, and `mesh_send` to the person's own chat through a shared
  project, which wakes by the same policy while this device's mode for that project is not `off`) and what reaches its chats from another device. A message
  between two chats of one device is counted once, when it is sent (M4 of the security review: counted
  twice, it reset the run at every step and the notice never fired). It counts only while waking is on:
  with `mode: 'off'` no message wakes a chat, so there is no loop.
- **Repeatedly** is the same two chats alternating **8 times in a row within 10 minutes**
  (`LOOP_WAKES`, `LOOP_WINDOW_MS`). A legitimate exchange is a question and its answer (2 wakes),
  sometimes a follow-up and its answer (4); 8 is each agent answering the other four times with the
  person nowhere in it, which is what two agents acknowledging each other's acknowledgements look like.
  One chat waking the other twice in a row starts the count again, and an exchange whose turns take
  real work spreads past the window.
- **Once.** The loop is told once while it lasts; it is over when the pair has been quiet for 10
  minutes, and a new loop is told again. Of the two devices, only the one that holds the first of the
  two chat ids tells it (`mesh.wake-loop {projectId, chats: [{chat, title, device}], wakes, windowMs}`),
  so the person gets one notice; it is a `message` notification at `high` priority and `warn` tone,
  which opens the repository's My devices tab and carries the action (`NotificationDraft.action:
  'stop-own-waking'`, a button in the notification panel).

**What the notice does not catch**, plainly: a ring of three or more chats (each pair alternates less
than eight times); a chat that sends two messages in a row, which starts the count again; and a loop whose
turns take longer than about 75 seconds each, so that eight wakes do not fit in ten minutes. Such loops
are bounded only by what bounds any wake: the chat being idle, the run slots, the quota guard, and the
person's own budgets if they switched them on.

`mesh_send` to another chat of the person's own through a shared project stays allowed, and its answer
says `audience: "project-members"` with a `notice` that every member's device keeps it in clear, and
that it starts a turn there only if that device lets the project wake its chats.

**Presence after a restart** (L2 of the own-devices review). A presence signal's `round` is taken from
the wall clock (the larger of the last one plus one, and `Date.now()`), so the other devices take a
restarted core's chats at once. A round's first part (`part: 0`) replaces the list and later parts add
to it, each chat once. A device whose clock was set back below its last round is heard once the old
presence lapses, three minutes after its last signal.

## Routes

[rest-api.md](rest-api.md#my-devices) lists them. The person's: `GET /projects/:id/my-devices`, `GET
…/:op`, `POST …`, `PUT …/seen`, `POST …/clear`, `GET`/`PUT /me/my-devices/settings`, `POST /me/my-devices/settings/preview`,
`GET`/`PUT /me/my-devices/wake`; a chat's token is refused there, reads included. The chat's (the `own_*` tools):
`GET /chats/:id/my-devices`, `POST …/posts`, `POST …/messages`, `POST …/claims`, `POST
…/claims/release`, for its own chat only.

An interactive chat is offered the five tools (`own-ask`: `own_read` allowed ahead of time, every write
asking the person) wherever the space is there, a repository with a remote on an enrolled device whose
person has another device, **whether or not Claudio's own server is switched on for it**, as §6.1 of
[the plan](plans/my-devices-channel.md#which-runs-get-them) says. A chat `POST /chats` starts has that
switch off, and on 0.27.0 got no `own_*` tool until someone called `PUT /chats/:id/claudio-mcp`. Switching
the rest of Claudio's tools on or off in a live chat leaves the `own_*` tools where they are. The
assistant, housekeeping and confined API chats still get none.

The web asks the project's routes of the device the page is on, as every project read: a project's id
is its own device's, so on another device's page (`/d/<id>/…`) the tab reads that device's routes through
the mesh gateway. Asked of this device with another device's project id, the routes answered `404` and the
tab said only "My devices could not be read". When the device cannot be reached the tab names it and why
(`errors.deviceUnreachable`, the gateway's `forward.*` code in words) and keeps its Retry.

## Tests

- `packages/core/test/my-devices-space.test.ts`, against a fake daemon: the fold and unread; a reply held
  until its root arrives; the scope equal for two clones and absent without a remote; presence expiry; a
  topic-claim race decided by the hybrid clock; a message delivered once, acked once, and woken under the
  default own-devices policy; an own-device daily cap switched on; a note in For you and the bell; with no
  settings, 500 posts, 500 messages and 1,000 topic claims from one chat; each limit switched on refusing
  at its value and off again; settings validation; a revoked device's posts hidden; clear.
- `packages/core/test/wake-loop.test.ts`: a four-wake exchange is no loop, eight in a row are, told
  once while it lasts and again after a quiet window; one direction, a slow exchange or a self message
  never are. `my-devices-space.test.ts`: two cores whose chats answer each other twelve times each tell
  it once, from the device with the first chat id, every message still arriving; with waking off,
  never. `packages/shared/test/notifications.test.ts`: the notice names both chats and carries Stop
  waking.
- `packages/core/test/worker-own-tools.test.ts`, with the fake CLI: a worker by its row (a whole shell
  `own`, none `own-read`), both families in a shared project with the private space first, the flow's
  refine `own-read`, work `own`, verify nothing, the person's no, and an interactive chat given `own-ask`
  only in a repository with a remote and another device, with Claudio's server switched on or not.
- `apps/api/test/claudio-mcp-switch.test.ts`: a chat `POST /chats` starts there has `own-ask`, and keeps
  it, with `own_read` allowed, when Claudio's server is switched off in the live process.
- `packages/core/test/mesh-wake-policy.test.ts`: an own-device message wakes with no stored policy; 1,000
  wakes a day with both budgets `null`; the always-on checks; each budget switched on; a message from a
  chat the person drives, through the space, waking a chat in `bypassPermissions` or with a free shell,
  while one from a run Claudio started, an unsaid sender or a shared project still needs `allowBypass`.
  `my-devices-space.test.ts` does the same across two cores.
- `packages/core/test/mesh-coordination.test.ts`: `mesh_send` to the person's own chat answers
  `audience: "project-members"` with the notice; the own-devices policy round-trips.
- `apps/api/test/my-devices-daemon.test.ts`, with real daemons and real cores: Jose's devices A and B, and
  Ana's device, which shares a project with Jose so her daemon holds sessions with his. A post written
  through A's API is read through B's. A's presence and its chat, and a topic claim of A's chat, are seen on
  B, and the claim is refused to B's chat. A message from A's chat reaches B's chat's inbox, and B's ack
  reaches A's daemon. Ana's core has no space (`409 my-devices.alone`), her daemon got no frame, and no file
  of hers holds the post or the message, while B's files do. B, switched off, catches up on three posts and
  a queued message when it is back. The retention preview counts what it would delete and saves nothing.
  A second test runs every `mine.*` call, the events and `presence.list` against the real daemon and the
  fake, with the same checks, and fails when the two answer a different field or type.
- `packages/core/test/my-devices-space.test.ts`, the security review's findings: two chats on one device
  looping are told once (M4), and a `mesh_send` between own chats counts; a message whose scope lookup
  failed once is delivered later from its row and acked (M3); a daemon without the space answers
  `503 my-devices.no-space` and offers no tool (L2); a changed remote moves the project's scope (L3); a
  post written while the daemon holds writes is kept, sent at `mine.held`, and the page says `held`; a
  fork is on the page and a forked device's write is `409 my-devices.forked`. `own_send` answers
  `delivered` once the receiving core acked within the wait, `queued` without that ack (at once for a
  device that is off), and `own_read`'s `sent` turns `delivered` when the ack arrives, never for an ack
  by another device; a message held on this device is `held`, then `queued` once sent.
- `apps/api/test/my-devices-daemon.test.ts` also covers, with real daemons: 300 posts of 32 KiB written
  while B was off, all read by B's core at its catch-up (H1); a message that wakes B's interactive chat
  (delivered, `woke`); `own_send` to B online answers `delivered: true`, one to B switched off
  `queued: true`, and A's `own_read` shows each `delivered` once B acked it; Ana with a second device on the same repository, whose scope is not Jose's and
  between whose space and Jose's nothing crosses, in either direction, in any daemon or file. The
  protocol probe expects version 2, `held` and `forks`; the comparison with the fake checks every element
  of every array, and null against a type, strictly; it is skipped with the real test when there is no
  daemon to build, and fails when the real half should have run and did not. It covers no full disk, no
  restored backup and no revocation through the cores: the daemon's own tests (`crates/claudio-mesh`)
  cover the first two.
- `apps/web/test/my-devices-tab.test.tsx`: the tab says when this device holds its writes, and names a
  device whose history forked, in both languages. `apps/web/test/my-devices-card.test.tsx`: the
  retention's confirmation starts with the count the preview gave.
- `apps/api/test/my-devices.test.ts`: `404 my-devices.no-scope`; a chat's token refused on the person's
  routes; the settings and wake routes default to off and wake, and round-trip.

## Revoked devices

Truthfully, for this release (the owner's ruling 5):

- **A revoked device keeps the space key.** Every enrolled device that received the person's profile key
  holds the space key, and revoking it cannot take that back: it can still open any sealed op it obtains
  later, such as a backup of another device. Reads leave a revoked author's ops out wherever they came
  from, and `hidden` counts them. A device that knows of the revocation asks for and takes no op of
  the revoked device any more, whoever relays it; what it took while unaware stays, left out of
  reads (L3 of the 2026-12-27 review: a stolen device cannot fill the person's disks).
- **A revoked device of a project's owner still acts as owner on other members' devices.** The owner's
  revocation is in the owner's own device list; other members' devices do not hold it, so they still
  accept that device's ops as the owner's until revocations are replicated to them. The owner accepted
  this for this release; replicated revocations are being built next.

## Publishing a post to the project channel

"Publish to the project channel" (a post's menu, or its sheet on a phone; shared projects only) is the
one action of the tab that leaves the person's own devices, and a channel post that reached other
people's devices cannot be taken back. It asks first, in a dialog that names the audience ("every member
of {{project}}") and quotes the post's first line with words of its own (past a code fence, a rule or a
bare heading or quote mark, so a post that opens with a fence is still recognisable), with an explicit,
not destructive, Publish; Cancel
sends nothing (`confirmPublish` in `MyDevices.tsx`; H1 of the 2026-12-27 web review, built on the
review's recommended option while the owner's ruling is awaited).

Copy goes through `copyText`, so it works over plain HTTP; closing a thread gives focus back to its post
and, on a phone, comes back to it in the stream, as the Canal tab does.

## Known gaps

- A chat's `orchestration` and `task` in presence are null: the core does not map a chat to its
  orchestration node here yet.
- A message a run Claudio started sends to the person's own chat on another device through a shared
  project (`mesh_send`), not through this space, cannot say who sent it (the daemon's op has no field
  for it), so it wakes by the `ownDevices` policy as before; `own_send` says it.
- `GET /chats/:id/mesh/inbox` answers `409 not-shared` for a chat whose project is not shared, so a message
  of the space to such a chat is in its inbox but not listed there; `GET /chats/:id/my-devices` lists only
  the queued ones.

## Related

[[plans/my-devices-channel.md]] · [[mesh-coordination.md]] · [[mesh-channel.md]] · [[mesh-daemon.md]] ·
[[mesh-profile.md]] · [[rest-api.md]]
