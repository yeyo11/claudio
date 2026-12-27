---
created_at: 2026-12-20T02:00:00Z
updated_at: 2026-12-27T12:00:00Z
tags:
    - mesh
    - e2e
    - testing
    - shared-projects
    - my-devices
    - dev
---
# The fake mesh daemon's shared projects

How the e2e suite and a local pair of Claudios test the screens of shared projects without the real
`claudio-mesh` daemon. The fake stands in for the daemon over its socket protocol
([mesh-daemon.md](mesh-daemon.md)): `packages/core/test/fixtures/fake-mesh-daemon.mjs`, already used by
the Me page's spec for one person on one device ([me-page.md](me-page.md)), now also answers the
`project.*` methods (`fake-mesh-shared.mjs` beside it). What is tested is the cores and the pages, not
the daemon's cryptography or its git transport.

## One store, several persons

Every fake of one test reads and writes one directory, `FAKE_MESH_SHARED`. Because the core hands its
daemon nothing of its environment but `PATH` and `HOME`, the directory travels in a launcher script
inside the store (`launcherOf(dir)`), which is what a Claudio gets as `CLAUDIO_MESH_BIN`. Without the
variable a fake keeps a store of its own, so a person alone can still share.

The store holds the shared projects (the membership chain, the devices that hold each, its op log),
the tickets the owners signed, every device with a heartbeat (online while it beats, every 3 s), the
live signals of `project.signal`, and the claims a phantom holds.

- `project.list`, `create`, `invite`, `ticket`, `join`, `leave`, `append`, `state`, `members`,
  `log`, `sync`, `syncStatus` and `signal` answer in the shapes `packages/core/src/mesh/protocol.ts`
  validates. Writes the real daemon signs with the person key (create, invite, roles, removal, the
  intake policy, the approval rule) wait for the person's confirmation, as `signing.list` lists them.
- A change made by another fake is seen within a poll (about 150 ms) and told as `project.changed`; a
  member's device coming or going as `project.peer`; a signal addressed to this device as
  `project.signal`.
- Tickets read as the daemon's: `claudio-invite:1:<hex>`.

## What it approximates

No signatures over ops and no git refs (a project's log is a file); the last writer wins by append
order; an op of a removed member or a viewer is excluded by its time against the chain's; a rank is a
fixed-width number. The projection follows the core's own in-memory fake
(`packages/core/test/shared-projects.test.ts`): Done refused to a chat, the intake policy's create and
arrival, a memory entry's status from its approvals and the rule, `supersededBy`.

## The helpers specs use

`e2e/specs/mesh-shared.mjs` (a helper, not a spec): `meshStore()` (made on first use, removed when the
runner exits), `meshPeerEnv(store)` for each peer's `peerEnv`, `createPerson`, `repoPair` (a bare
repository and a clone imported as a project on each peer, so joining finds each one's checkout),
`shareProject`, `invite`, `join` (the person-key signatures confirmed through `/me/signatures`),
`meshProjectOf`, `itemOn`, `until`, and **`phantom(store, name, device)`**: a third person no Claudio
runs for, whose device goes online or off and who creates and sets items, claims and releases them,
messages a person or one of their chats as an agent, posts, says they sync a tracker, proposes and
approves decisions, written straight into the store, and who revokes a device of theirs (`revoke()`), which
`project.members` then marks `revoked` among their devices, as the real daemon does once the revocation record
reached it. A second phantom of the same name is another device of the same person. `addPhantom` invites them
and joins their device. An invite named with the owner's own person is the owner's ticket for their other
devices: it gives the role `owner` and adds nobody to the chain.

Specs on it: `mesh-fake-shared` (the fake itself through two cores), `mesh-shared-board`,
`mesh-members`, `mesh-agent-messages`, `mesh-channel`, `my-devices-channel` and `mesh-revocations` ([mesh-shared-board.md](mesh-shared-board.md),
[mesh-members-screen.md](mesh-members-screen.md), [mesh-agent-card.md](mesh-agent-card.md),
[mesh-channel.md](mesh-channel.md)). The channel needs nothing of the fake beyond `project.append`: a
reply and a reaction are `post` ops whose text carries the envelope, so the fake stores them as it stores
any post, and the channel's fold reads them back. The spec reads and writes the channel through each
person's own API, uses `phantom.claim` for a system event, and makes Ana a viewer by `PATCH
/projects/:id/sharing/members/:person` with the signature confirmed (`confirmSignatures`).

## My devices

The private space between one person's own devices ([my-devices-channel.md](my-devices-channel.md))
is `fake-mesh-mine.mjs`, beside the fake. It answers `mine.append`, `read`, `signal`, `status`,
`configure` and `clear` in the shapes of the plan's protocol table
([plans/my-devices-channel.md §4.6](plans/my-devices-channel.md#46-the-socket-protocol-between-the-core-and-the-daemon)):
the real daemon answers the same shapes, and `packages/core/src/mesh/protocol.ts` validates them. It tells
the core `mine.changed {scope, devices, from}` (for its own writes too, as the daemon does), `mine.signal`,
`devices.changed` and `presence.online` / `offline`.

- **Two Claudios of one person.** A launcher made with a person label (`launcherOf(dir, { person })`,
  `meshPeerEnv(store, { person })`) sets `FAKE_MESH_PERSON`. The first of those fakes to create the
  person makes it (`persons/<label>.json` in the store); the others take the same person when their
  Claudio creates it with the same name. Each lists the others, by their heartbeat in the store, in
  `devices.list` and in `presence.list`, with `mine: 1` while they are online, which is how the core knows
  they take part. A store device written with `mine: null` plays one with an older daemon.
- **Another device no Claudio runs.** `ownPhantomDevice(store, { person, personName }, name)` writes
  one, online, so a person alone on their Claudio still has a space (the spec gives Ana one).
- **The log.** `mine/<scope>/<device>.jsonl`, one op per line, `{scope, device, seq, op, at, chat,
  payload}`, the payload one JSON object. A scope is a hash of the person and the share key, which
  `mine.status {shareKey}` answers as `scope`, so two persons with clones of one repository have two
  spaces, and a fake refuses a scope one of its person's devices did not write in (`no-such-scope`). A read
  is every author's ops above the cursor, in clock order, with `cursor`, `floors`, `more` and the `gaps` a
  clear left; `hidden` is empty and `unreadable` 0.
- **Signals** go through the store's `signals/`, marked `mine:<scope>` and addressed to the person;
  only the fakes of that person read them.
- **What it approximates.** No sealing, signatures, anchor rule or revocation; no catch-up between
  devices, since they share the files (`catchingUp` is always empty); retention is kept and a dry run
  counts what it would drop as the daemon plans it, but it is not applied (`dropped: 0`); a clear is this
  device's floors, in its own state file; `framesReceived` is 0.

`mineHolds(dir, text)` says whether any op of the store holds a text. The spec
`my-devices-channel` uses it to check that the fake carried the post, and then that nothing on the
other person's Claudio holds it.

**How it is kept honest.** `apps/api/test/my-devices-daemon.test.ts` runs the same `mine.*` calls, the
events and the `presence.list` entry on two Claudios over the real daemon and on two over this fake, with
the same checks on each answer. Then it compares the answers' shapes, key by key and type by type, and
fails on a field one side has and the other lacks. Until 2026-12-26 the fake spoke the core's version of
the protocol, which the real daemon did not, and a green browser spec hid that the space did not work.

## A pair for UI work

`node scripts/mesh-dev.mjs [--yeyo 8807] [--ana 8808] [--web 5191]` starts two Claudios on fresh
temporary directories (never the owner's data or `~/.claude`; `claude` is the e2e fake), "Yeyo" with a
Vite web on 5191 and "Ana", and seeds them: both persons, a project "claudio" from one repository,
shared and joined, Rubén as a phantom, items assigned to one, two and three people, a live claim of
Ana's, Rubén offline, a message from Ana's agent waiting in a chat of Yeyo's, a decision waiting for
Yeyo's approval and Rubén syncing the GitLab tracker. Screenshots and the UI invariants:
`node scripts/ui-check.mjs --base http://localhost:5191 --route <route>`. The person-key routes refuse a
process an agent started, so the seed writes the shared project into the store and each Claudio's
`shared-projects.json` while the servers are down, then starts them again.

## Related

[[mesh-daemon.md]] · [[mesh-shared-projects.md]] · [[me-page.md]] · [[mesh-shared-board.md]] · [[mesh-members-screen.md]] · [[mesh-agent-card.md]] · [[mesh-channel.md]] · [[my-devices-channel.md]] · [[plans/my-devices-channel.md]] · [[decisions/e2e-through-sluice.md]]
