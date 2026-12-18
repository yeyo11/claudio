---
created_at: 2026-12-18T12:00:00Z
updated_at: 2026-12-18T12:00:00Z
tags:
    - mesh
    - peer-to-peer
    - rust
    - security
    - feature
---
# Shared projects in the mesh daemon (phase 3: the data layer)

Phase 3 of the [people, machines and shared projects plan](plans/people-projects-mesh.md) (§3, §7.2,
§7.6b, §7.6c "Op log") gives `claudio-mesh` ([mesh-daemon.md](mesh-daemon.md)) shared projects:

- a **membership chain** signed by the owner;
- one **signed op log per device and project**;
- the **deterministic projection** of both into items, the channel and messages;
- **invites** as signed tickets;
- the JSON-RPC methods the core calls, and an event when a projection changes.

This document covers the data layer only. Moving ops between devices (live over iroh, durable in
git refs sealed with age) is built on it next. The core, the routes and the screens do not use it yet.

- Code: `crates/claudio-mesh/src/project/`:
  - `op.rs`: an op, its encoding, signature and run check;
  - `members.rs`: the chain, roles, forks and tickets;
  - `projection.rs`: the projection and its validation;
  - `hlc.rs`: the hybrid logical clock;
  - `rank.rs`: the core's fractional ranks, ported;
  - `store.rs`: the files on disk;
  - `mod.rs`: a project, ingesting, local writes and the RPC.
- The daemon registers it in `src/daemon.rs` (`project.*` methods, `project.changed`,
  `Daemon::project_ingest` for the sync layer). Types for the core: `packages/core/src/mesh/protocol.ts`.
- No new crate: `blake3`, `postcard`, `serde` and iroh's Ed25519 keys were already there.

## The membership chain

| Entry | Fields | Who |
| --- | --- | --- |
| `genesis` | `name`, `ownerName`, a random nonce | the owner, once; **the project's id is the genesis entry's id** |
| `member.add` | `person`, `name`, `role` (`member` or `viewer`) | the owner (`project.invite`) |
| `member.remove` | `person`, `heads`: each of the person's devices and the last seq of it the owner had seen | the owner (`project.append`) |
| `member.role` | `person`, `role` | the owner (`project.append`, or an invite with another role) |

- **One signer.** Every entry is signed by the owner's **person key**. Only a device holding it
  writes the chain, and never an op tagged with a chat. The owner's own membership never changes, and
  there is one owner.
- **A chain, settled by hash.** Each entry names the entry before it (`prev`). Two devices of the
  owner appending at once fork it. At each fork the child with the **lower entry id** wins (plan
  §7.6b), and the canonical chain is followed from the genesis. Entries of a losing branch are kept,
  so every device holds the same set and the same canonical chain whatever order they arrived in. An
  op that names an entry of a losing branch is validated at that branch's last canonical ancestor.
- An entry whose parent is not held yet waits (up to 1,024), and a chain holds at most 4,096 entries.
- **Roles.**
  - `owner` and `member` write items, comments, claims, posts and messages.
  - `viewer` reads only.

## An op

`{v, project, person, device, seq, prev, at: {atMs, c}, members, chat, body, sig}`, postcard behind a
version byte and a domain (`claudio-mesh/project-op`), JSON only on the RPC.

| Body | What it does |
| --- | --- |
| `device {cert}` | The first op of every device's log, and only there: its certificate, so any member checks the device is its person's without that person's device list |
| `item.create {fields, rank}` | A new item; its id is this op's id |
| `item.set {item, field, value}` | One field. Values are JSON (as text in the encoding); `status` must be a `WorkItemStatus`, `assignees` a list of person ids; `rank` is not set, it is moved |
| `item.move {item, after, rank, status?}` | `after` is the item it was dropped after; `rank` is what the writer worked out, and is what counts |
| `item.comment {item, text}` | Appended to the item |
| `claim {item, branch?, ttlMs}`, `release {item}` | Who works on an item, per device and chat |
| `post {text}` | The channel |
| `message {to, toChat?, text}` | To a person, or to one of their agents |

- **`seq` and `prev`.** Each device numbers its ops 1, 2, 3… and `prev` is the id of its op before,
  so a device's log is a hash chain.
- **The id** is the BLAKE3 hash of the whole encoding, signature included. **The signature** covers
  everything but itself, `prev` included.
- **`members`** is the head of the membership chain the writer knew.
- **`chat`** tags an op an agent made: it acts for its person with an agent's rights.
- **`at`** is a hybrid logical clock. It never goes back, and it moves past every clock seen. A peer's
  clock more than 60 s ahead of ours is not taken on, but its op still is.
- **Limits:** a value of 256 KiB, a text of 64 KiB, 32 fields in one create, 32 assignees, a chat id
  or branch of 256 bytes, a claim of 24 h.

### Verification: one hash chain and one signature per run

Plan §7.6c measured 3.8 µs an op this way against 57 µs for a signature each.

- A run (consecutive ops of one device) is accepted when each op's `prev` is the id of the op
  before it and **the run's last op's signature** verifies. That one signature covers the whole chain
  behind it.
- When the chain breaks or the head's signature fails, the run **falls back to the ops one by one**.
  It keeps the longest prefix that ends in an op whose own signature verifies, and refuses the op
  after it. The ingest report says so (`fallback`), so the sync layer can rate-limit the peer.
- A live op, alone, is a run of one: one signature.
- Measured with `a_run_of_ten_thousand_ops_checks_by_its_head`: 10,000 ops of one device taken by a
  fresh in-memory replica (shape, ids, chain, head signature and projection) in **89 ms** in a
  release build (8.9 µs an op) and 304 ms in a debug one. A bad head signature costs one more
  verification.

### What enters the log

An op from anywhere (a peer, a ref, the disk) is taken when all of these hold:

- it is well formed and of this project;
- its device's earlier ops are held;
- its first op carries a certificate signed by the op's person;
- **some `member.add` entry held names its person** (or the person owns the project);
- its run checks out.

Otherwise it **waits** (an earlier op or the person's `add` is missing, bounded at 8,192 ops) or is
**refused** (bad shape, another project, a forged certificate, a signature or chain that fails, a
second op at a seq already held). A stranger's ops therefore never enter the log, however many are
sent.

## The projection

The projection depends only on the set of ops held and on the membership chain, never on the order
they came in.

- **Validation when applied** (`projection::verdict`). An op counts only if:
  - its person was a member at the membership entry it names, with a role that writes;
  - if a removal of that person follows that entry, the op is within the heads the removal recorded,
    or its clock is before the removal's (plan §7.6b: this last window trusts the member's clock);
  - if it carries a chat, it does not set Done: `item.set status done`, an `item.move` to `done`, or
    an `item.create` with that status.
- **Kept and excluded, never dropped.** An authentic op that fails is kept in the log and in the
  heads, and left out of the projection (`excluded`, with a reason: `not-a-member`,
  `after-removal`, `viewer`, `done-by-a-chat`). An op that names a membership entry not held yet is
  `waiting` until it arrives. Any new membership entry rebuilds the projection from every op.
- **Fields** are last-writer-wins on `(at, device id, op id)`, and every write is kept as the item's
  history.
- **Conflicts.** Two writes of one field by different devices within **2 s** with different values
  show the loser beside the winner (`conflicts`, plan §7.6c: clocks drifted by up to 0.9 s).
- **Order** is the `rank` field; ties break by item id. Ranks follow
  `packages/core/src/work-item-rank.ts`, ported to Rust with its tests' values.
- **Comments, posts and messages** are append-only, ordered by clock.
- **Claims** are last-writer-wins per item, device and chat between `claim` and `release`. Their
  expiry is shown, not applied, so the projection does not depend on when it is read. Renewals are
  not log ops (plan §7.6b): they travel as ephemeral messages, which phase 4 builds.
- The projection's **hash** (BLAKE3 of its JSON) is equal on two devices exactly when they show the
  same.

### Convergence, tested

`any_delivery_order_converges_to_the_same_projection_and_heads` runs a world of six devices:

- the owner on two devices with the person key, Ana on two, Bea as a viewer, and Carl, removed
  halfway while he keeps writing on his own replica;
- 120 random writes, each device on its own replica, with pairs of devices meeting now and then;
- on even seeds, the owner's second device changes a role without having heard of the removal, which
  forks the chain;
- an agent's op that sets Done, signed past the local check.

Every op and entry is then delivered to fresh replicas in random orders, in random batches, with
duplicates, ops before the entries they need as often as after. Every replica ends with the same
projection hash, the same heads and the same membership head as every other, and as the original
replicas once every pair has met.

- The test runs 12 seeds; `CLAUDIO_MESH_SEEDS=400` runs more. 400 passed in 19 s in a release build.
- The first run of the test found a real bug, now fixed. An op that waited for an entry of a losing
  fork branch was not counted when that entry arrived, because the canonical chain had not changed.

## On disk

```text
<data dir>/projects/            0700
  <project id>/                 0700
    meta.json                   0600  remote, peers from the invite, the clock: this device's, not replicated
    members.log                 0600  membership entries, appended
    ops/                        0700
      <device id>.log           0600  that device's ops, appended in seq order
```

- Log files are frames of `[length u32 LE][postcard]`, appended once per batch with `fsync`.
- **Loading replays each device's file through the same checks** as a peer's ops: one chain and one
  signature per file. A torn last frame is cut off. An op edited by hand fails its run, and it and
  everything after it leave the file.
- No secret is written. The test scans the files for the device and person keys, and checks the
  modes.
- **Not SQLite.** Plan §7.6b says "the log on disk with an index (its own SQLite file)". Append-only
  files per device do what this phase needs (append, replay by run, nothing to update in place)
  without a SQLite dependency in the daemon. The index is in memory, rebuilt at load (10,000 ops in
  under 0.1 s in release). Revisit when compaction or logs far larger than memory need random access.

## Invites

`project.invite {project, person, name, role?, ttlMs?}` on a device of the owner holding the person key:

1. It appends `member.add` (or `member.role` when the person is in with another role, nothing when
   the role is the same).
2. It answers a **ticket**, `claudio-invite:1:<hex>`, signed by the owner's person key. The ticket
   carries:
   - the canonical chain, which holds the invitee's `add`;
   - the invitee and the role;
   - the project's git remote;
   - the owner's devices with their last addresses, for the sync layer to dial;
   - when it was issued, and when it expires: 7 days by default, 30 at most.

`project.join {ticket, remote?}` on any device of the invitee checks:

- the owner's signature;
- every entry of the chain;
- that the chain gives the invitee the ticket's role;
- that the invitee is this person (`not-invitee`);
- the expiry (`ticket-expired`).

It then stores the project, and the device can write at once: the owner's devices take its ops,
since they hold the invitee's `add` they wrote. **A ticket admits only its invitee**, so a
leaked ticket lets no one else in. The invitee's person id reaches the owner out of band (the core
shows it); how is the next round's.

## The JSON-RPC API

Additions to [mesh-daemon.md's table](mesh-daemon.md#the-json-rpc-api). Reads answer while the
device is locked; writes need it enrolled (`locked`, `not-enrolled` otherwise).

| Method | Params | Result |
| --- | --- | --- |
| `project.list` | — | `{projects: [summary]}`, a summary being `{project, name, owner, ownerName, role, remote, ops, hash}` |
| `project.create` | `name`, `remote?` | summary; needs the person key (`no-person-key`) |
| `project.invite` | `project`, `person`, `name`, `role?` (`member`, `viewer`), `ttlMs?` | `{ticket, expiresMs, entry}`; the owner only (`not-owner`) |
| `project.join` | `ticket`, `remote?` | summary; `bad-ticket`, `not-invitee`, `ticket-expired` |
| `project.append` | `project`, `ops: [{type, …}]`, `chat?` | `{ops: [{type, op?, item?, entry?}], hash}` |
| `project.state` | `project` | `{project, name, owner, role, members, heads, hash, items, channel, messages, counts}` |
| `project.members` | `project` | `{project, owner, head, members: [{person, name, role, addedMs, removedMs, devices}], entries, offChain}` |
| `project.log` | `project`, `device?`, `item?`, `afterSeq?`, `limit?` (500, at most 10,000) | `{project, ops: [op with status and reason], more, heads, history}`; `history` is the item's writes when `item` is named |

**`project.append` requests:**

- `item.create {fields}`: placed at the end of its status column;
- `item.set {item, field, value}`;
- `item.move {item, after?, status?}`: the daemon works the rank out from `after`;
- `item.comment {item, text}`;
- `claim {item, branch?, ttlMs?}`: 15 minutes by default;
- `release {item}`;
- `post {text}`;
- `message {to, toChat?, text}`;
- `member.remove {person}` and `member.role {person, role}`: the owner's person key, no chat.

Every request is checked before any is signed, so a batch with one bad request writes nothing. The
checks: the shapes, that the items named exist (`no-such-item`), that the person is a member
(`not-a-member`), that a viewer writes nothing, and that a chat never sets Done nor writes membership
(`forbidden`). A device's first op in a project is its `device` op, added by itself.

**Event:** `project.changed {project, hash, items, rebuilt}`. It fires when a local write, or ops or
entries taken from elsewhere, changed a project. `rebuilt` is set when a membership change re-read
every op, and `items` then lists only the items the new ops touched. The core maps it to nothing yet
(`mesh-host.ts`).

**For the sync layer:**

- `Daemon::project_ingest(project, entries, ops)` takes entries then ops, stores them and emits the
  event;
- `Project::heads`, `missing_for(heads)`, `entries()` and `ingest(…).fallback` are what a catch-up
  needs.

## Tests

- **Unit tests**, in `src/project/`:
  - the clock and the ranks, against values worked out from the core's;
  - an op's shape, round trip, and run check with its fallback;
  - the chain's adds, roles and removals, refusals, and a fork settled the same in any order;
  - tickets: forged, cut short, or with the wrong role;
  - convergence under any delivery order;
  - the removal's heads and clock rule;
  - local writes checked before signing, and Done refused to an agent by every route;
  - moves and close-edit conflicts with history;
  - strangers and forged certificates kept out;
  - disk load, torn tail and forged op;
  - an invite joined only by its person, converging both ways;
  - 10,000 ops checked by their head.
- **`tests/projects.rs`**, two tests through the real daemons' sockets:
  - create, invite, a join refused to another person and to a bad ticket, then joined;
  - appends with the change event, and an agent refused Done;
  - claims, state and log;
  - the files' modes and no secret in them;
  - Ana's log file carried to the owner the way a ref would, then the owner restarted: both show
    the same hash and heads;
  - a removal, and the errors.
- Measured on PC-Yeyo through the socket (debug build): `project.create` 0.6 ms, a two-op
  `project.append` 1.2 ms.

## Not done yet

- **Sync**: live over iroh and durable through git refs with age, admission of members' devices, and
  the rate limit on peers that force the fallback. Membership changes should also re-check admission.
- **Device revocations** of another person's device are not replicated in the project yet (plan
  §7.6b): a revoked device's later ops still count while its person is a member.
- **Compaction**, which may later drop ops kept and excluded.
- **A device that restarts from an old backup** would sign a second op at a seq already held. Peers
  keep the first one they saw and refuse the other, so such a device must not write until it caught
  up.
- The core's wiring, the routes, *For you*, the All projects board and intake policies; the claims'
  ephemeral renewals (phase 4).

## Related

[[plans/people-projects-mesh.md]] · [[mesh-daemon.md]] · [[mesh-profile.md]] ·
[[reports/mesh-s2-local.md]] · [[reports/mesh-s1-lan.md]] · [[reports/mesh-s4-local.md]]
