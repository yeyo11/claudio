---
created_at: 2026-12-25T21:00:00Z
updated_at: 2026-12-25T21:00:00Z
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

No usage limit is active by default. Every limit below is a setting the person switches on, filled with
a suggested value when they do. A stored `null` means off. Only the bounds on one item or one frame stay,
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
to its own rows. A limit switched on answers `429 my-devices.too-many` to the chat that reaches it, and the
message names the setting. The hourly caps count the chat's ops in the space's own log over the last hour,
so a restart does not reset them.

## Scope: a repository

A scope is one repository, identified the way sharing identifies it: `shareKeyFor` (`upstream`, then
`origin`, then the only remote, normalised as host and path). Two clones of one repository on two devices,
and two worktrees on one device, are the same scope. A project whose repository has no remote has no scope:
its routes answer `404 my-devices.no-scope`, "Add a remote so your other devices find this repository".

The scope id is a keyed hash of the share key under the space key, which only the daemon holds. The core
asks for it with `mine.scope {keys}`; the daemon keeps no key it was given, and no file or frame of the
space names a repository.

The space appears once this device is enrolled and the person has another device that is not revoked:
before that the routes answer `409 my-devices.alone`.

## The protocol the core speaks

The daemon (W1) keeps each scope's log, sealed under the space key and signed per device, and carries it
only on the device ALPN. The core sees these methods:

| Method | What |
| --- | --- |
| `mine.scope {keys}` | `{scopes: [{key, scope}]}`: the scope id of each share key |
| `mine.append {scope, payload, chat?}` | appends one op of this device's; answers the op |
| `mine.read {scope, after?, limit?}` | the ops above `after` (author → highest seq held), at most `limit` (512): `{ops, more, floors}` |
| `mine.signal {scope, payload}` | an ephemeral message to the person's other devices that announced the space |
| `mine.status {scope?}` | `{version, scopes: [{scope, bytes, ops, authors, catchingUp}], retention}` |
| `mine.configure {retention}` | the retention in force here, each value `null` unless switched on |
| `mine.clear {scope}` | drops the scope's ops here, keeping each author's head: `{dropped}` |

Events: `mine.changed {scope, devices}` when new ops were stored, and `mine.signal {scope, device,
deviceName, payload}` from another device. An op reaches the core as `{scope, device, seq, op, at: {atMs,
c}, chat, payload}`, verified and opened, with a revoked author left out. `MeshPresence.mine` is the
version of the space a device's daemon announced; null for one that does not take part.

The daemon never reads `payload`: it is one JSON object of the core's, `{v: 1, kind, …}`. A new kind is a
core change; a kind this version does not know is stored and skipped.

| Kind | Fields | What it does |
| --- | --- | --- |
| `post` | `text, agent?` | a thread's root |
| `reply` | `to, text, agent?` | a reply in the thread of `to` (always a root) |
| `message` | `toChat, toDevice, text, agent?` | to one of the person's chats |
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
- **Notes** to the person reach *For you* (`notesForYou`, for 90 days, under a local project of their
  repository) and ring the bell as `mesh.message`.
- **Presence.** Each device sends one `mine.signal` per repository with all its open chats there (title,
  live, working, item, branch) and its topic claims, at every change of its chats and every minute; more
  than one only past the signal's 16 KiB. What another device said counts for three minutes from its last
  signal, on this device's own clock.
- **Topic claims** (`TopicClaims`): a free key the agents agree on, exclusive per repository. Advisory,
  renewed in every signal while the chat's process lives (180 s TTL by default, 15 s grace), released at
  once when it exits, and a race won by the earlier hybrid clock on every device; the loser's chat gets a
  notice. A claim and a release are also ops in the log.
- **Events.** `mesh.my-devices {projectId, scope, change}` (`posts`, `presence`, `claims`, `cleared`) for
  the screens, owner's stream only like every `mesh.*` event; `mesh.inbox` for a message in a chat's inbox.

## Waking between my devices

`ownDevices` in `mesh-wake.json` is on by default: `{mode: 'wake', dailyCap: null, minIntervalMs: null,
allowBypass: false}`. See [mesh-coordination.md](mesh-coordination.md#the-policy) for how `decideWake` takes
it. With no budget, a wake loop between two of the person's agents is bounded by the chat being idle, the
run slots and the quota guard; `mode: 'off'` stops it.

`mesh_send` to another chat of the person's own through a shared project stays allowed, and its answer
says `audience: "project-members"` with a `notice` that every member's device keeps it in clear.

## Routes

[rest-api.md](rest-api.md#my-devices) lists them. The person's: `GET /projects/:id/my-devices`, `GET
…/:op`, `POST …`, `PUT …/seen`, `POST …/clear`, `GET`/`PUT /me/my-devices/settings`, `GET`/`PUT
/me/my-devices/wake`; a chat's token is refused there, reads included. The chat's (the `own_*` tools):
`GET /chats/:id/my-devices`, `POST …/posts`, `POST …/messages`, `POST …/claims`, `POST
…/claims/release`, for its own chat only.

## Tests

- `packages/core/test/my-devices-space.test.ts`, against a fake daemon: the fold and unread; a reply held
  until its root arrives; the scope equal for two clones and absent without a remote; presence expiry; a
  topic-claim race decided by the hybrid clock; a message delivered once, acked once, and woken under the
  default own-devices policy; an own-device daily cap switched on; a note in For you and the bell; with no
  settings, 500 posts, 500 messages and 1,000 topic claims from one chat; each limit switched on refusing
  at its value and off again; settings validation; a revoked device's posts hidden; clear.
- `packages/core/test/mesh-wake-policy.test.ts`: an own-device message wakes with no stored policy; 1,000
  wakes a day with both budgets `null`; the always-on checks; each budget switched on.
- `packages/core/test/mesh-coordination.test.ts`: `mesh_send` to the person's own chat answers
  `audience: "project-members"` with the notice; the own-devices policy round-trips.
- `apps/api/test/my-devices.test.ts`: `404 my-devices.no-scope`; a chat's token refused on the person's
  routes; the settings and wake routes default to off and wake, and round-trip.

## Known gaps

- A chat's `orchestration` and `task` in presence are null: the core does not map a chat to its
  orchestration node here yet.
- The envelope of a message delivered as a turn names the space as the project `my-devices:<scope>`.
- The whole path with real daemons waits for W1; W5 adds `mine.*` to the fake daemon for the browser test.

## Related

[[plans/my-devices-channel.md]] · [[mesh-coordination.md]] · [[mesh-channel.md]] · [[mesh-daemon.md]] ·
[[mesh-profile.md]] · [[rest-api.md]]
