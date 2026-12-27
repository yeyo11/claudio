---
created_at: 2026-12-18T12:00:00Z
updated_at: 2026-12-27T22:00:00Z
tags:
    - mesh
    - peer-to-peer
    - rust
    - security
    - git
    - encryption
    - feature
---
# Shared projects in the mesh daemon (phase 3: the data layer and its sync)

Phase 3 of the [people, machines and shared projects plan](plans/people-projects-mesh.md) (§3, §7.2,
§7.6b, §7.6c "Op log") gives `claudio-mesh` ([mesh-daemon.md](mesh-daemon.md)) shared projects:

- a **membership chain** signed by the owner;
- one **signed op log per device and project**;
- the **deterministic projection** of both into items, milestones, the channel, messages,
  each person's intake and the project's memory entries with their status;
- the owner's **intake policy** (plan §3.1): who creates items and whom a new item is assigned to,
  enforced where ops are applied;
- the owner's **approval rule** (plan §6.2): who approves a decision or a memory entry, and how many
  approvals bind one ([mesh-shared-memory.md](mesh-shared-memory.md));
- **invites** as signed tickets;
- the JSON-RPC methods the core calls, and an event when a projection changes;
- **sync**: durable through one git ref per device, sealed with age to the members' devices, and
  live over iroh between members' online devices ([below](#sync-git-refs-and-iroh)).

The core uses it for shared projects and their boards ([mesh-shared-projects.md](mesh-shared-projects.md)); the screens wait for their design round.

- Code: `crates/claudio-mesh/src/project/`:
  - `op.rs`: an op, its encoding, signature and run check;
  - `members.rs`: the chain, roles, forks and tickets;
  - `projection.rs`: the projection and its validation;
  - `hlc.rs`: the hybrid logical clock;
  - `rank.rs`: the core's fractional ranks, ported;
  - `store.rs`: the files on disk;
  - `mod.rs`: a project, ingesting, local writes and the RPC;
  - `sync.rs`: what both kinds of sync share: members' devices, the audience, `sync.json`;
  - `refs.rs`: a round of the git refs, and the sealed batch;
  - `git.rs`: the git CLI as the daemon runs it;
  - `seal.rs`: age with X25519 recipients derived from device ids;
  - `live.rs`: the project ALPN, its sessions and its frames.
- The daemon registers it in `src/daemon.rs` (`project.*` methods, `project.changed`,
  `Daemon::project_ingest` for the sync layer, the project ALPN, the dial and refs loops). Types for
  the core: `packages/core/src/mesh/protocol.ts`.
- New crates: `age` 0.13 (its `legacy` feature, for X25519) and `bech32`, which age's key strings
  need. `blake3`, `postcard`, `serde` and iroh's Ed25519 keys were already there.

## The membership chain

| Entry | Fields | Who |
| --- | --- | --- |
| `genesis` | `name`, `ownerName`, a random nonce | the owner, once; **the project's id is the genesis entry's id** |
| `member.add` | `person`, `name`, `role` (`member` or `viewer`) | the owner (`project.invite`) |
| `member.remove` | `person`, `heads`: each of the person's devices and the last seq of it the owner had seen | the owner (`project.append`) |
| `member.role` | `person`, `role` | the owner (`project.append`, or an invite with another role) |
| `project.policy` | `create`, `creators`, `agents`, `arrival`, `arrivalPeople`: the [intake policy](#the-intake-policy); `heads`: every device's last seq the owner held (at most 1,024) | the owner (`project.append`) |
| `project.approval` | `approvers` (`members`, `owner` or `people`), `people`, `required` (1 to 16): the [approval rule](mesh-shared-memory.md#status-and-approval); `heads` as a policy's | the owner (`project.append`) |

- **One signer.** Every entry is signed by the owner's **person key**. Only a device holding it
  writes the chain, and never an op tagged with a chat. The owner's own membership never changes, and
  there is one owner. Every entry, the genesis (`project.create`) and an invite's ticket wait for the
  owner's confirmation on that device before the person key signs them
  ([decisions/mesh-person-key-sealed.md](decisions/mesh-person-key-sealed.md)): the request is
  checked, queued as a pending signature (`project-create`, `project-invite`, `project-owner`), and
  run again with the key, checked again, once confirmed.
- **A chain, settled by hash.** Each entry names the entry before it (`prev`). Two devices of the
  owner appending at once fork it. At each fork the child with the **lower entry id** wins (plan
  §7.6b), and the canonical chain is followed from the genesis. Entries of a losing branch are kept,
  so every device holds the same set and the same canonical chain whatever order they arrived in. An
  op that names an entry of a losing branch is validated at that branch's last canonical ancestor.
- An entry whose parent is not held yet waits (up to 1,024), and a chain holds at most 4,096 entries.
- One merge (one peer's frame, one ref's batches) stops checking signatures after 16 refused
  entries; the rest of what it was given is refused unchecked, and the sender gets a strike.
- **Roles.**
  - `owner` and `member` write items, comments, claims, posts and messages.
  - `viewer` reads only.

### The intake policy

Plan §3.1. The owner decides who creates items in the project and whom a new item is assigned to; the
policy is an entry of the chain, so every replica judges an op by the same policy.

**Which policy judges an op.** The policy at the entry the op names, unless a later policy already
held when the op was written. A policy records the heads the owner held when signing it, as a removal
does: an op naming an older entry was written before the policy if the owner had seen it, or if it is
at most 1,024 ops past its device's recorded head with a clock before the policy's (in flight). Any
other op is judged by the later policy. Without this, a member who names an entry from before the
owner's policy would be judged by the policy the owner had replaced ([security
review](mesh-shared-projects.md#security-review-the-rest-of-phase-3), finding 1). The approval rule
is looked up the same way.

| Field | Values | Default |
| --- | --- | --- |
| `create` | `members` (whoever writes), `owner`, `people` (the owner and `creators`) | `members` |
| `creators` | person ids, 1 to 256, each once; only with `create: people` | `[]` |
| `agents` | whether an op tagged with a chat may create an item; a `tracker:<id>` tag is an issue import, its person's create, and does not count as an agent's | `true` |
| `arrival` | `nobody`, `creator` (the item's author), `people` (`arrivalPeople`) | `nobody` |
| `arrivalPeople` | person ids, 1 to 32, each once; only with `arrival: people` | `[]` |

- **A project without a policy entry** has the default, which is what every project did before.
- **Enforced when applied.** An `item.create` that the policy at its entry refuses is kept and
  excluded on every replica: `intake-agents` (a chat's op while `agents` is false) or
  `intake-closed` (its person may not create). `project.append` refuses it before signing
  (`forbidden`, with who may create items), but an op signed anyway, by an old or hostile daemon, is
  excluded all the same.
- **Assignment on arrival.** An effective `item.create` with no `assignees` field, or `[]`, is given
  the assignees the policy at its entry names: `[creator]`, or those of `arrivalPeople` who are
  members there (any role), in the policy's order. The projection writes them as a write of the
  create itself, with its clock and its author, so an item is assigned alike everywhere and shows
  the assignment in its history; a later `item.set assignees` wins over it as over any write. A
  person named in a policy and removed later is not given the items created after the removal.
- **Only the owner's person key** writes it, never with a chat (`not-owner`, `forbidden`), and every
  person it names must be a member when it is set (`not-a-member`).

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
| `message {to, toChat?, text, agent}` | The same, naming the sending chat's agent (data the receiver shows and quotes, 1 to 256 bytes, no control character). A body of its own (`AgentMessage`), added after the others, so a message without an agent keeps the encoding older daemons read; its JSON `type` is `message` too, and every message's JSON carries `agent` (null without one) |
| `milestone.create {fields}` | A new milestone; its id is this op's id |
| `milestone.set {milestone, field, value}` | One field of a milestone |
| `intake {mode, agent?, device?}` | The writer's own intake (plan §3.1): `manual`, `flow` or `agent`, the agent definition when `agent`, and the device it runs on |
| `entry.create {fields}` | A memory entry (plan §6.2): a `decision`, `note` or `memory`; its id is this op's id; never edited ([mesh-shared-memory.md](mesh-shared-memory.md)) |
| `entry.approve {entry}` | The writer approves a decision or a memory entry |

- **`seq` and `prev`.** Each device numbers its ops 1, 2, 3… and `prev` is the id of its op before,
  so a device's log is a hash chain.
- **The id** is the BLAKE3 hash of the whole encoding, signature included. **The signature** covers
  everything but itself, `prev` included.
- **`members`** is the head of the membership chain the writer knew.
- **`chat`** tags an op an agent made: it acts for its person with an agent's rights.
- **Bodies are numbered by their place** in the encoding, so a new one goes after the last.
  `an_op_encoded_before_the_new_bodies_decodes_with_the_same_id` and
  `an_entry_encoded_before_policies_decodes_with_the_same_id` decode bytes written before the
  milestone, intake and policy bodies were added, and find the same ids.
- **`at`** is a hybrid logical clock. It never goes back, and it moves past every clock seen. A peer's
  clock more than 60 s ahead of ours is not taken on, but its op still is.
- **Limits:** a value of 256 KiB, a text of 64 KiB, 32 fields in one create, 32 assignees, a chat id
  or branch of 256 bytes, a claim of 24 h.

**Fields the daemon checks.** Every other field is any JSON value.

| Of | Field | Value |
| --- | --- | --- |
| an item | `status` | a `WorkItemStatus` |
| an item | `assignees` | person ids, at most 32 |
| an item | `blocks` | the ids of the items it blocks, 64 lower-case hex digits each, at most 256 |
| an item | `milestone` | a milestone id, or `null` |
| a milestone | `name` | a string of 1 to 200 characters, no control characters |
| a milestone | `state` | `open` or `closed` |
| a milestone | `description` | a string |

The daemon checks the ids' shape, not that the items or milestones exist: an op may name one whose
create has not arrived yet.

An `intake`'s `agent` has 1 to 256 bytes without control characters, and is given exactly when the
mode is `agent`; its `device` is a device id.

### Verification: one hash chain and one signature per run

Plan §7.6c measured 3.8 µs an op this way against 57 µs for a signature each.

- A run (consecutive ops of one device) is accepted when each op's `prev` is the id of the op
  before it and **the run's last op's signature** verifies. That one signature covers the whole chain
  behind it.
- When the chain breaks or the head's signature fails, the run **falls back to the ops one at a
  time**. It keeps the longest prefix that ends in an op whose own signature verifies, and refuses
  the op after it. The ops a device signed come first in a linked run and forgeries after, so a
  binary search finds that prefix in about log2(n) checks (13 for a slice of 4,096 ops), not one
  check per op. The ingest report says so (`fallback`), so the sync layer can rate-limit the peer.
- A live op, alone, is a run of one: one signature.
- This device's own ops in one `project.append` are one run: chained as each joins, and checked by
  the head's signature when the call ends ([On disk](#on-disk)).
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

Otherwise it **waits** (an earlier op or the person's `add` is missing, bounded at 8,192 ops and
64 MiB) or is **refused** (bad shape, another project, a forged certificate, a signature or chain
that fails, a second op at a seq already held). A stranger's ops therefore never enter the log,
however many are sent.

- An op that extends its device's log in order (each delivery is sorted by device and seq first)
  joins in the same call and takes no room in the waiting room. Ops that can never join (a gap
  never filled, a stranger's) fill the room only for other ops that wait.
- A stranger's first op waits without its certificate being checked; a forged certificate of a
  person some `add` names is refused and counts as a `fallback`.

## The projection

The projection depends only on the set of ops held and on the membership chain, never on the order
they came in.

- **Validation when applied** (`projection::verdict`). An op counts only if:
  - its person was a member at the membership entry it names, with a role that writes;
  - if a removal of that person follows that entry, the op is within the heads the removal recorded,
    or, on a device those heads name, at most 1,024 ops past its head with a clock before the
    removal's (plan §7.6b: this last window trusts the member's clock, so it is bounded; a device
    the owner had not seen gets none, see the [security review](#security-review));
  - if it carries a chat, it does not set Done (`item.set status done`, an `item.move` to `done`, or
    an `item.create` with that status) nor an intake, nor writes or approves a memory entry;
  - an `item.create` is allowed by the [intake policy](#the-intake-policy) at that entry, and an
    `entry.approve` comes from an approver of the approval rule there;
  - if its person revoked its device and this device holds that revocation, the op is within the
    head the revocation records, whatever its clock: a revoked device gets no window
    ([Replicated device revocations](#replicated-device-revocations)).
- **Kept and excluded, never dropped.** An authentic op that fails is kept in the log and in the
  heads, and left out of the projection (`excluded`, with a reason: `not-a-member`,
  `after-removal`, `after-revocation`, `viewer`, `done-by-a-chat`, `intake-by-a-chat`, `intake-agents`,
  `intake-closed`, `memory-by-a-chat`, `approval-by-a-chat`, `not-an-approver`). An op that names a membership entry not held yet is
  `waiting` until it arrives. Any new membership entry rebuilds the projection from every op.
- **Fields** are last-writer-wins on `(at, device id, op id)`, and every write is kept as the item's
  history.
- **Conflicts.** Two writes of one field by different devices within **2 s** with different values
  show the loser beside the winner (`conflicts`, plan §7.6c: clocks drifted by up to 0.9 s).
- **Milestones** are last-writer-wins per field on the same key as items; one shows once its
  `milestone.create` counts.
- **Intakes** are last-writer-wins per person, on the same key: the last one any of the person's
  devices set.
- **Assignment on arrival** follows the [intake policy](#the-intake-policy).
- **Memory entries** are never edited. One is `approved` once as many approvers as the rule at its
  entry asks for approved it (its author counting when they are one), `proposed` until then, and
  `superseded` once an approved decision names it in `supersedes`; a note binds at once. All of it is
  worked out when read, from the set of approvals held.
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
- milestones created and set, and intakes, among the random writes;
- a policy that assigns new items to Carl and Ana, set before Carl's removal, so items created after
  it drop him;
- an agent's op that sets Done, and one that sets its person's intake, signed past the local check.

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
    revocations.json            0600  members' device revocations held (records, checked again at start)
    ops/                        0700
      <device id>.log           0600  that device's ops, appended in seq order
    sync.json                   0600  the sync layer's state (below): this device's, not replicated
    git/                        0700  the daemon's own bare repository for the project's refs
```

- Log files are frames of `[length u32 LE][postcard]`, appended once per batch with `fsync`.
- **`project.append` writes once per call** (plan §7.6d). Spike S2 measured 1,000 ops (two calls,
  100 and 900) at 3.4–5.2 s inside the daemon: each op was taken on its own, with its own write and
  `fsync`, and its own signature check. Now each request still joins the log and the projection at
  once, so the next request in the call is checked against it, but this device's run is checked by
  its chain as it grows and by its head's signature once at the end, and every op of the call is
  written in one append per device file. A run that does not check out at the end (a bug, never a
  peer) is not written, and the project is read back from its files. `a_thousand_ops_append_fast`
  bounds the two calls at 1 s on a real disk in a debug build: 1.52 s before the change, 0.20 s
  after on PC-Yeyo's NVMe.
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
   - the project's git remote, without the user info of a URL (`https://<token>@host/…` is handed
     on as `https://host/…`; an SSH URL keeps its user name): those credentials are the owner's;
   - the owner's devices with their last addresses, for the sync layer to dial;
   - when it was issued, and when it expires: 7 days by default, 30 at most.

**The owner's own ticket.** `person` set to the owner's own person id, with no `role`, answers a ticket
for the owner's other devices: its invitee is the owner and its role `owner`. It appends no entry and
changes no role (the owner is in from the genesis, so `entry` is null), and a `role` with it is
`bad-params`. It is signed, expires (7 days by default, the owner's ruling of 2026-12-27) and is
checked on joining exactly as a member's ticket. It carries only the device that issued it to dial,
never the addresses of the owner's other devices (a member's ticket names them all): it is shown as a
QR on a screen and cannot be taken back, and the joining device reaches the owner's other devices on
its own device sessions. A device of the owner with its own clone joins with it as a member's second
device joins with the member's ticket. Until 0.26.1 `project.invite` refused the
owner's own person (`person: the owner is already in`), so the owner's other devices had no way in.

`project.join {ticket, remote?}` on any device of the invitee checks:

- the owner's signature;
- every entry of the chain;
- that the chain gives the invitee the ticket's role;
- that the invitee is this person (`not-invitee`);
- the expiry (`ticket-expired`).

It then stores the project and writes the device's certificate (its `device` op) at once, so the
members see the device joined before it writes anything else, and the device can write at once: the
owner's devices take its ops, since they hold the invitee's `add` they wrote. Another device of a
person already in writes its certificate the same way when it joins. **A ticket admits only its invitee**, so a
leaked ticket lets no one else in: for the owner's own ticket, only a device whose certificate the
owner's person key signed, since `project.join` compares the invitee with this device's person and
the device's first op, its certificate, is refused everywhere if another key signed it. A device the
person revoked joins nothing (`not-enrolled`: the daemon gives the project methods no identity for a
revoked device that knows it is revoked), whatever ticket it holds. **What shuts out a revoked device
of the owner is every member's daemon that replicates revocations**: the person's devices publish
the revocation into the project, and each member's daemon of this version or later refuses the
device's live sessions, leaves out what it wrote after the revocation's head, and seals nothing more
to it ([Replicated device revocations](#replicated-device-revocations)). A member's daemon of 0.26.1
does not: it admits the device live, counts its ops with the owner's role and seals git batches to
it ([Limits](#limits)). A device that has not heard of its revocation, or a modified daemon, can
still join with the owner's ticket; what it writes then counts only on those older daemons. The invitee's
person id reaches the owner out of band (the core shows it); how is the next round's.

## The JSON-RPC API

Additions to [mesh-daemon.md's table](mesh-daemon.md#the-json-rpc-api). Reads answer while the
device is locked; writes need it enrolled (`locked`, `not-enrolled` otherwise).

| Method | Params | Result |
| --- | --- | --- |
| `project.list` | — | `{projects: [summary]}`, a summary being `{project, name, owner, ownerName, role, remote, ops, hash}` |
| `project.create` | `name`, `remote?` | summary; needs the person key (`no-person-key`) |
| `project.invite` | `project`, `person`, `name`, `role?` (`member`, `viewer`), `ttlMs?` | `{ticket, expiresMs, entry}`; the owner only (`not-owner`). `person` the owner's own, with no `role`: a ticket for the owner's other devices, `entry` null |
| `project.join` | `ticket`, `remote?` | summary; `bad-ticket`, `not-invitee`, `ticket-expired` |
| `project.ticket` | `ticket` | `{project, name, owner, ownerName, invitee, inviteeName, role, remote, issuedMs, expiresMs, expired, forMe, joined}`: checked as `project.join` checks it, nothing stored; `bad-ticket` |
| `project.leave` | `project` | `{project}`: this device forgets the project (its files, its refs' repository, its sync state) after any round of it, and every live session is checked again. An owner's device leaves only when it does not hold the person key and another device of the owner that this device's person list does not hold as revoked is in the project (its ops are here, or it issued the ticket this device joined with); `forbidden` otherwise |
| `project.append` | `project`, `ops: [{type, …}]`, `chat?` | `{ops: [{type, op?, item?, entry?}], hash}` |
| `project.state` | `project` | `{project, name, owner, role, members, policy, approval, heads, hash, items, channel, messages, milestones, intake, memory, counts}`, below |
| `project.members` | `project` | `{project, owner, head, members: [{person, name, role, addedMs, removedMs, devices: [{device, name, seq, revoked}]}], entries, offChain}`; `revoked`: the member revoked that device and this daemon enforces it |
| `project.log` | `project`, `device?`, `item?`, `afterSeq?`, `limit?` (500, at most 10,000) | `{project, ops: [op with status and reason], more, heads, history}`; `history` is the item's writes when `item` is named |
| `project.sync` | `project` | one round of the git refs now, after any round running: `{project, refs, batches, unreadable, bad, ops, entries, refused, pushed, rerooted, sealedTo, revocations, revocationsRefused, revocationsPushed, revocationsUnread, tip, hash}`; `no-remote`, `bad-remote`, `git-failed` |
| `project.syncStatus` | `project` | `{project, remote, live: [{device, person, name, sinceMs, dialledUs}], git: {tip, sealedTo, known, last}}`; `last` is the last round since the daemon started, `{atMs, ok, report}` |
| `project.signal` | `project`, `payload` (at most 16 KiB), `to?` (a person) | `{devices}`: an ephemeral message of the core's (phase 4's claims) to the live sessions of the project's current members, or of one person's; never logged, never relayed. `forbidden` for a viewer, `not-a-member` once removed ([mesh-coordination.md](mesh-coordination.md)) |

**`project.state`'s additions:**

- `policy`: the [intake policy](#the-intake-policy) at the head, the default when the owner set
  none: `{create, creators, agents, arrival, arrivalPeople}`.
- `milestones`: `[{id, fields, createdBy: {person, device, chat}, createdMs, updatedMs}]`, the
  milestones whose create counts, in the order they were created.
- `intake`: `{<person id>: {mode, agent, device, atMs, op}}`, each person's last intake, sorted by
  person.
- `approval`: the approval rule at the head, `{approvers, people, required}`, the default
  `{members, [], 1}` until the owner sets one.
- `memory`: `[{id, fields, createdBy, createdMs, status, required, approvals: [{person, device, atMs,
  op}], supersededBy}]`, the entries whose create counts, in the order they were written.

**`project.append` requests:**

- `item.create {fields}`: placed at the end of its status column;
- `item.set {item, field, value}`;
- `item.move {item, after?, status?}`: the daemon works the rank out from `after`;
- `item.comment {item, text}`;
- `claim {item, branch?, ttlMs?}`: 15 minutes by default;
- `release {item}`;
- `post {text}`;
- `message {to, toChat?, text, agent?}`: with `agent`, the `AgentMessage` body;
- `member.remove {person}` and `member.role {person, role}`: the owner's person key, no chat;
- `milestone.create {fields}`: answers `{type, op, milestone}`, the milestone's id being the op's;
- `milestone.set {milestone, field, value}`: `no-such-milestone` for a milestone not created here;
  answers `{type, op, milestone}`;
- `intake {mode, agent?, device?}`: the person's own, never with a chat (`forbidden`); `device`
  is this device when not given. Answers `{type, op}`;
- `project.policy {create, creators?, agents?, arrival?, arrivalPeople?}`: `agents` is `true` and
  `arrival` `nobody` when not given. The owner's person key, no chat; each person named a member now
  (`not-a-member`); `creators` only with `create: people` and `arrivalPeople` only with
  `arrival: people` (`bad-params`; an empty list counts as none). Answers `{type, entry}`.
- `entry.create {fields}`: a `kind` is required; `item` and `items` must exist (`no-such-item`),
  `supersedes` must name a decision and only a decision supersedes (`no-such-entry`, `bad-params`);
  never with a chat (`forbidden`). Answers `{type, op, entry}`;
- `entry.approve {entry}`: the entry must exist (`no-such-entry`) and not be a note (`bad-params`),
  and the approval rule at the head must name this person (`forbidden`); never with a chat. Answers
  `{type, op, entry}`;
- `project.approval {approvers, people?, required?}`: the owner's person key, no chat; each person
  named a member now; `required` 1 to 16, 1 when not given. Answers `{type, entry}`.

Every request is checked before any is signed, so a batch with one bad request writes nothing. The
checks: the shapes, that the items named exist (`no-such-item`), that the person is a member
(`not-a-member`), that a viewer writes nothing, that a chat never sets Done, an intake, the policy nor
membership (`forbidden`), and that the policy at the head lets this person, or their agent, create
items (`forbidden`). A device's first op in a project is its `device` op, added by itself.

**Events of phase 4:** `project.signal {project, person, personName, device, deviceName, payload}`, a
member's signal with its sender as the live session established it, and `project.peer {device,
person, name, up}` when a session with a member's device opens or closes
([mesh-coordination.md](mesh-coordination.md)).

**Event:** `project.changed {project, hash, items, rebuilt}`. It fires when a local write, or ops or
entries taken from elsewhere, changed a project. `rebuilt` is set when a membership change re-read
every op, and `items` then lists only the items the new ops touched. The core's shared projects
re-read the projection on it and write it into the board's rows
([mesh-shared-projects.md](mesh-shared-projects.md)).

**What the sync layer uses:** `Daemon::project_ingest(project, entries, ops)`, which takes entries
then ops, stores them and emits the event; and `Project::heads`, `missing_for(heads)`, `entries()`,
`devices()`, `ops_of(device)` and `ingest(…).fallback`. A local write's `Changed` carries its new ops
and entries, which the sync layer passes on live before it marks the project for a push.

## Sync: git refs and iroh

Plan §7.3, §7.4, §7.6b and §7.6c, and the S2 spike ([reports/mesh-s2-local.md](reports/mesh-s2-local.md)).
Both ways end in `Daemon::project_ingest`, which checks every op and entry as if it came from
anyone. A ref or a peer carries data; it vouches for nothing.

### Who reads: the audience

A batch bound for git is sealed to the project's **audience**: this device, and every device it
knows of every person who is a member now, viewers included. A device is known from:

- the certificate in the first op of its log here;
- the **rosters** that batches and live sessions carry. Each roster entry is a device certificate
  (signed by its person) with the device's last addresses. It is taken only when the certificate
  checks out and its person is a current member;
- the invite: the owner's devices that the ticket names, which the owner signed;
- this person's own device list, without its revoked devices.

A device whose person revoked it, by a record the project holds, is left out whichever way it is
known ([Replicated device revocations](#replicated-device-revocations)).

`sync.json` keeps the devices learned (at most 1,024 per project) and the refs' state below. It
holds nothing secret.

### Encryption (§7.4)

- **age, X25519, one recipient per device.** A device's X25519 key is its Ed25519 device key in
  Montgomery form (`seal.rs`), the conversion libsodium and age's own `ssh-ed25519` recipients use.
  - The recipient follows from the **device id alone**. A writer can seal to a device it has only
    seen named in a certificate or an invite.
  - No new key is made, stored or handed out, and a device without the person key reads like any
    other.
  - Using one key pair for both Ed25519 and X25519 is analysed in eprint 2021/509, which
    `ed25519-dalek` cites for this use.
- **Why per device and not per person.** A key per person would have to reach every device of the
  person, which the person key does not do by design (§3.2), and be published to the other members.
  A device key already does both.
- **The deprecation.** `age` 0.13 deprecates X25519 behind its `legacy` feature. X25519 is the
  owner's choice (plan §12, question 2), and `seal.rs` allows the deprecation and says why.
- A small-order device key is refused as a recipient, so it cannot make every seal fail.
- **Cost:** about 100 bytes per recipient, plus a stanza of random length that age adds to some
  files ("grease").
- **Removal re-keys from that point on.** The next batch after a member's removal is sealed without
  their devices; what they already fetched stays theirs. A round fetches before it writes, so a
  writer seals after it has read the latest removal on the remote (plan §7.6b).

### Git refs (§7.3)

- **One ref per device**, `refs/claudio/v1/<project>/<device>`, written by that device only.
  - Both parts are **opaque**: BLAKE3 keyed hashes (`derive_key`), of the project id and of the
    project and device ids, 32 hex digits each.
  - A reader of the remote who is not a member learns neither id, nor that one device writes to two
    projects.
- **A commit per batch.** Its tree holds one blob, `batch`: the sealed bytes of
  `{v, project, device, root, afterSeq, ops, entries, roster}`, a magic line then postcard.
  - `entries` is every membership entry the writer holds, sent when they changed since its last
    batch.
  - `roster` is the audience, with certificates and addresses.
- **Nothing in clear.** Every commit has the same author and committer (`claudio`,
  `claudio@mesh.invalid`), the same date (the epoch) and the same message (`claudio`). The remote
  shows how many batches a device wrote, not when. Sequence ranges live inside the ciphertext.
- **The daemon's own repository.** Each project has a bare repository under `projects/<id>/git`.
  - The daemon fetches into it and pushes from it with an explicit URL and refspec,
    `--no-write-fetch-head` and `--prune`.
  - The person's clones and their `remote.*` configuration are never touched.
  - A plain `git clone` or `git fetch` of the remote sees no `refs/claudio/*`. A `clone --mirror` or
    a backup copies them, opaque.
- **The person's git, with their configuration.** Their credential helpers, SSH keys and
  `insteadOf` rules apply. What could run a remote's or a repository's code is switched off on every
  call:
  - hooks: `core.hooksPath=/dev/null` and `--no-verify`;
  - the `ext::` transport: `protocol.ext.allow=never`, and a remote starting with `ext::` or `-` is
    refused;
  - signing: `commit.gpgSign=false`;
  - prompts: `GIT_TERMINAL_PROMPT=0`, since a daemon has no terminal;
  - automatic gc: `gc.auto=0`.

  A fetch or a push that takes over 120 s is given up.

**A round** (`refs.rs`):

1. Fetch `+refs/claudio/v1/<p>/*` into `refs/claudio-remote/v1/<p>/*` of the daemon's repository.
2. For every ref that moved since it was read last, list the new commits (`rev-list old..new`). When
   the old tip is no longer an ancestor (its writer started the ref over), list all of them. Their
   blobs come out of one `git cat-file --batch`, not one process per batch (plan §7.6b). A round
   reads at most 512 MiB of blobs, a blob at most 256 MiB; refs that could not be settled last
   round are read after the others.
3. Open each blob with this device's identity. One not sealed to this device counts as
   `unreadable`; one that does not open or decode counts as `bad`. This runs on a blocking thread
   (`spawn_blocking`), never on a runtime worker.
4. Take every ref's entries and ops in **one** `project_ingest`, entries first (each ref's entries
   merged apart), so an op that needs an entry from another ref waits for it inside the call. The
   call runs on a blocking thread too, and takes the projects' lock once for the entries and once
   per slice of ops (the `MAX_PENDING / 2` slices `Project::ingest` takes anyway), letting it go
   between two. Learn
   the rosters. A ref counts as read once every op it carried is held; one whose ops still wait is
   read again, at most three rounds in a row (`rereads` in `sync.json`), then counts as read: what
   waits stays in memory, and the ref is read again when it moves.
5. Write this device's batches, sealed to the audience, and push them:
   - **on top** of its last commit, with the ops since its last push, when the audience is the same
     or smaller;
   - **a new root** holding its whole log, force-pushed, when the audience **gained** a device (a
     new member, or a member's new device), so the newcomer reads the history too. Also on the
     first round;
   - nothing, when there is no new op, entry or roster.

   **A sealed batch stays within 32 MiB** (`MAX_BATCH`, plan §7.6d): spike S2 saw GitHub warn
   above 50 MB and both GitHub and GitLab refuse a blob over 100 MiB, after the whole upload. What a
   push carries is split into as many commits as it takes (`refs::split`): the first carries the
   entries and the roster (and is the root), the others ops only, each with its `afterSeq`. Readers
   already read a ref commit by commit. An op that alone would not fit (it cannot: a value is at
   most 256 KiB) fails the round with `batch-too-large`.
6. A push that the remote rejects as **not a fast-forward** (git's own `[rejected]`) means the
   remote holds another history of this device's ref (its data was restored from an older copy,
   say). The round read what the remote held in step 2, so the device starts its ref over and
   force-pushes. Each ref has one writer, so this never overwrites another device's work.
7. **A push the host refuses** for a reason of its own (`[remote rejected]`, `[remote failure]`:
   a size limit, a rule, `pre-receive hook declined`) is never taken for another history. Spike S2
   found the daemon starting its ref over and force-pushing again, refused again, every round. The
   round now fails with `push-refused` and the host's own words (its `remote:` lines and the reason,
   at most 600 bytes). The refusal is kept in `sync.json` with a key of what the push carried, and
   shows in `project.syncStatus` (`git.refused`). The same push is not tried again: later rounds
   answer `push-refused` at once, until something new is written. A failed push of any kind puts
   the local ref back where the last push that went through left it, so the next round adds to what
   the remote holds instead of starting the ref over.
8. **Self-repair.** When there is nothing new to push, the device compares the remote's copy of
   its own ref (just fetched) with its last push. Missing, or an ancestor of it (rewound), it is
   pushed again at once (`repaired: true` in the round's report), not at the device's next write.
   Spike S2 found that hosts protect none of these refs: on GitLab a protected `*` left them
   writable, and on GitHub protections need Pro. A member with push rights can delete or rewind
   another device's ref (never forge it: signatures and the hash chain hold), and until the repair
   a device that joins later could not read that history. A ref **ahead** of this device's state is
   another history, which the next write's push meets as in step 6.

**When.** `project.sync` runs one round now. In the background (`--git-sync-ms`, 60 s by default,
`off` for none) the daemon runs a round for each project with a remote:

- when it starts;
- every period after that;
- 2 s after a local write or a membership change.

One round runs at a time per project. A failed round shows in `project.syncStatus` and on stderr;
the next round pushes its local write.

**How an offline device catches up**, as `a_device_offline_catches_up_through_the_refs` runs it with
only one daemon up at a time:

1. Jose writes and pushes, sealed to his device.
2. Ana joins from the ticket and writes. She cannot open Jose's batch. She pushes, sealed to her
   device and to Jose's, which the ticket named.
3. Jose reads her batch, learns her device and starts his ref over for her.
4. Ana reads Jose's ref from its new root. Both end on the same projection hash.

### If you find these refs in GitLab or GitHub

For a teammate or a repository admin who sees `refs/claudio/v1/…` on the remote and wonders what
wrote them.

- **What they are.** Someone on your team shares this project's board with Claudio, and Claudio
  carries the board's items through the repository's own remote: one ref per device, each a short
  chain of encrypted commits. They are not branches, so no branch list, merge request or default
  clone shows them; `git clone --mirror` and backups copy them.
- **What they reveal.** Nothing readable. Ref names are opaque hashes, and every commit has the
  same author (`claudio`), the same date (the epoch) and the same message. Only the devices of the
  project's members can open the content.
- **Safe to keep.** They do not touch your code, history or CI, and cost little space. Leave them.
- **How to remove them.** List them with `git ls-remote origin 'refs/claudio/*'`, then delete one
  with `git push origin --delete refs/claudio/v1/<project>/<device>`. A protected-ref rule on the
  remote can refuse it: allow the deletion for that pattern, or ask its admin.
- **They come back while the project is shared.** Claudio on each member's device pushes its ref
  again on its next round. To stop that, the owner has to unshare the project. Unsharing stops new
  pushes and does not delete what is already there: delete the refs as above afterwards.

### Live over iroh (§7.3, §7.6c)

`live.rs`, on the daemon's one endpoint, ALPN `claudio-mesh/project/1`.

- **Admission before disclosure.** The dialler shows its certificate first. The acceptor answers
  with its own only once the certificate checks out:
  - it is for the key the handshake proved, and it verifies;
  - its person is a current member of a project that this device's person is a member of too;
  - for a device of this same person, it is not revoked.

  Otherwise the dialler gets a close and no application byte. The dialler checks the acceptor's
  certificate the same way.
- **Catching up.** When a session starts, each side sends, per shared project, a summary (each
  device's last seq, the membership chain's head and size) and its roster. The other side answers
  with the ops the summary lacks (`missing_for`), and the whole chain when the heads or sizes differ.
- **Live.** A local write, and whatever new arrives from a peer or a ref, goes to every session
  whose person is a member now, except the one it came from. So a device relays to members who are
  not connected to the writer. Ops travel in frames of about 1 MiB.
- **Membership changes re-check admission.** Every new membership entry, local or received,
  re-checks every session.
  - A person who is no longer a member of any project shared with this device is closed (code 4,
    `removed`).
  - From the change on, nothing of the project they left is sent to them.
  - A revocation in this person's device list re-checks too.
  - A removed member's daemon may never hear of its removal: it keeps dialling and is refused each
    time.
- **Dialling.** Every second the daemon dials the known devices of the members of each project its
  person is a member of, at their roster or invite addresses, unless a session or a dial exists.
  - A failed dial backs off from 0.5 s to 8 s.
  - One connection per pair: the one dialled by the lower device id wins, as between a person's own
    devices.
- **Rate limit.** A peer whose frames cost checks that fail (`fallback`: a run checked op by op, a
  forged certificate, a refused membership entry) more than 3 times in a minute is closed (code 5),
  and is neither dialled nor admitted for a minute.
- **Liveness** is QUIC's. The endpoint's keep-alive and idle timeout, which the heartbeat settings
  set (1 s and 3.5 s), close the session of a peer that went away.

### Replicated device revocations

Built 2026-12-26, as the plan designs it
([plan](plans/people-projects-mesh.md#replicated-device-revocations)), in `project/revocation.rs`.
A person revokes a device in their own device list (`devices.revoke`); every member's daemon of a
shared project the person is in learns it, checks it against the person's key alone, and enforces it.

- **The record.** A device of the person publishes, into each shared project where the person is a
  member, one record: the person's whole device list (every entry chained and signed by the person
  key, whose public half is the person id), the publisher's clock in the project, per revoked device
  the publisher witnessed a head (below), and the publisher's certificate. The publisher signs the
  record with its device key. Nothing new is signed by the person key.
- **Which head a device publishes** (`Project::my_revocation`; the owner's ruling on mesh-1 and
  mesh-2 of the final review, 2026-12-27). For each device the list revokes:
  1. the head the project already cuts it at, when some record held gives one: never above it, so a
     record published again when the list grows never reopens what was shut, and never below it;
  2. otherwise the publisher's own count of that device's log, only as a **witness**: an entry
     enrolling the publisher precedes the one revoking the device in the list (the list's own order,
     never a clock), the publisher joined the project before the revocation (`joinedMs` against the
     revocation entry's time), and it has **caught up** with the project since it joined or its
     daemon started: it held every op a live peer's summary announced, or its refs round read every
     device ref to its tip (a project it created counts as caught up);
  3. otherwise no head: a machine just joined, or one behind, erases nothing.

  A device publishes again when its list grows or when it can now give a head its record lacked
  (it caught up since).
- **Checked by every member** with the person id alone: every entry of the list, the publisher's
  certificate (the person's, in the list, not revoked by it), the publisher's signature, and that each
  head names a device the list revokes. The publisher is also judged against the longest list held
  for the person (every kept record's entries merged): a revoked device can always show an older
  prefix of its person's list in which it is not revoked yet, so a record whose publisher that list
  revokes is refused, and one taken before the longer list arrived is dropped then. A record of
  someone the project's chain does not name is not kept. A refused record is logged; one a live peer
  sent costs it a strike.
- **Enforced.** For a device its person revoked, by a record held for the project:
  - **live**: its sessions are refused for that project and closed when the record arrives (code 4),
    its frames there are not heard, and nothing is sent or relayed to it;
  - **ops**: one past the head is kept and excluded (`after-revocation`), whatever its clock; one at
    or below it still counts. There is no window for writes in flight, as a removal has: a device is
    revoked because it was lost, and a window that trusts its clock would be the thief's quota (the
    owner's ruling of 2026-12-27). A device no record gives a head (no witness has published yet) is
    revoked, so refused live and sealed nothing, but nothing of it is cut until a witness's record
    arrives. The op of a revoked device that names its certificate (`device`) still counts, so the
    log stays whole;
  - **sealing**: the audience leaves it out, so the next batch and the next roster are sealed
    without it, and the dial loop stops dialling it.
- **The earliest view cuts; order does not matter.** Per person and publisher the larger record is
  kept (a longer list, then a later clock, then the signature); across publishers a device's head is
  the smallest any record gives it, so a later, wider view (a device of the person that took more of
  the lost one's writes before it heard) never reopens what an earlier one shut (the owner's ruling of
  2026-12-27). The price: honest writes of the lost device that the first witness had not seen yet
  are left out. A record that arrives after the ops it excludes works the projection out again, so
  every daemon that holds the same records shows the same board. Each of the person's devices that
  learns the revocation publishes its own record, and publishes again when its list grows, or when
  it joins a project later (the dial loop's tick looks every second, cheaply).
- **Live**: a new frame, `Revocations {project, records}`, one record per frame, sent when a session
  opens and when records new here arrive, only to a peer whose hello announced it reads them: the
  project hello carries `revocations: 1`, read as a trailing field, so a daemon of 0.26.1 reads the
  hello as its own and announces nothing.
- **Refs**: one ref per person whose revocations they are, `refs/claudio/v1r/<project>/<person>` with
  opaque ids as the device refs, a single commit holding one blob (`claudio-mesh/revocations\n` and
  the records) sealed to the audience, which already leaves the revoked devices out. The person's
  devices write it, force-pushed, when the remote lacks a record of theirs this device holds or when
  the blob this device pushed was sealed to another audience. Every member reads it at each round,
  before the device refs, so the ops read in the same round are judged under it. Anyone who can push
  to the remote decides what the namespace holds, so a reader reads only the ref of a person the
  project names, leaves a blob over 4 MiB unread (`MAX_REVOCATIONS_BLOB`; an honest one is a few
  KiB), reads at most 16 MiB of them a round, counted against the round's 512 MiB, remembers the tip
  it read last per ref (`revocationsRead` in the sync state) and does not read, open or check it
  again, and checks the records before it takes the projects' lock. `project.sync` reports the refs
  left unread as `revocationsUnread`. A 0.26.1 daemon fetches `refs/claudio/v1/<project>/*` only and
  never sees it.
- **Stored** per project in `revocations.json` (0600), beside `meta.json`, and checked again at
  start before the ops are loaded.
- **What 0.26.1 still does.** A member's daemon of 0.26.1 keeps today's behaviour: it admits the
  revoked device, counts its ops, seals to it, and relays its ops to the others, whose daemons leave
  them out. Its sessions and refs rounds keep working. Its board `hash` differs from a newer daemon's
  once a revocation excludes an op: boards are equal only between daemons that enforce the same
  revocations. Mixed versions are a transition; the member updates to be protected.
- **Tests** (`tests/revocations.rs`, real daemons, loopback, relays off; Jose on A and B, Ana a
  member):
  - `a_member_refuses_a_revoked_owner_device_and_its_later_ops_and_seals_nothing_more_to_it`: B is
    off when A revokes it; Ana holds the revocation live within the second; B comes back unaware and
    is refused by Ana every time; B's new item, read from B's ref, is kept and excluded on Ana and on
    A, B's earlier item counts; Ana's next batch is sealed to two devices and B cannot open it; A's
    and Ana's boards are equal; all of it holds across Ana's restart. Run with every daemon as
    0.26.1 (`CLAUDIO_MESH_NO_REVOCATIONS=1`), it fails: Ana never learns of it;
  - `a_member_who_learns_of_the_revocation_late_leaves_out_what_it_counted`: Ana is off at the
    revocation and A off afterwards; B writes and Ana counts it live; when A comes back, Ana leaves
    B's item out, closes B's session and her board equals A's;
  - `a_forged_revocation_is_refused`: a record whose list another key signed under Jose's person id,
    and a record of a stranger's list naming A, pushed into the namespace sealed to Ana: both
    refused, A keeps counting; a ref of a person the project does not name and a 4 MiB blob under
    Ana's are not read, and the next round checks nothing again;
  - `a_revoked_device_with_its_clock_set_back_gets_no_window`: A's clock runs ten minutes ahead of
    B's when it revokes B (a thief setting B's clock back); B's op a little after its last honest one
    by its own clock is left out on Ana's board;
  - `the_earliest_head_cuts_and_a_later_publisher_never_reopens_it`: Jose's home server C, off at
    the revocation, takes B's later item live, then publishes its own record (with the wider head
    when the list reaches it before A's record); on Ana's board A's smaller head cuts, and C's board
    agrees;
  - `a_device_that_joined_after_the_revocation_cuts_nothing_of_the_history` (mesh-2): Jose enrols a
    new machine after revoking B and joins it to the project with empty logs; its record gives B no
    head of its own, B's earlier item still counts on Ana's board and on the new machine's, and both
    boards are equal;
  - `a_republish_after_the_list_grows_never_reopens_what_was_shut` (mesh-1): a daemon of 0.26.1
    admits the revoked B and relays its new item to A and Ana, who leave it out; Jose then enrols a
    new device, A's list grows and A publishes again, still with the head that cut; the item stays
    out on both boards and the 0.26.1 daemon's sessions stay up;
  - `a_daemon_of_0_26_1_keeps_syncing_without_the_protection`: Carl's daemon stands in for 0.26.1;
    it keeps its sessions and its refs round, admits B and counts B's item, and relays it to Ana, who
    leaves it out.
  - Unit tests: `revocation.rs` (the cut with no window, six kinds of forgery, a revoked publisher
    with an older prefix of the list, the smallest head in either order, the same cuts in any order,
    a record without a head that revokes and cuts nothing, the blob), `live.rs` (a 0.26.1 hello and
    the new one read both ways), `devlist.rs` (a revocation follows an enrolment only when it saw
    it), `project/tests.rs` (a republish after the list grows never raises the head; a device joined
    after the revocation, with empty or partial logs, never cuts the history; only a witness that
    caught up gives its own count; catching up with a peer's summary).

### Measured

Debug build, loopback, PC-Yeyo, three runs of `tests/sync.rs` with `--nocapture`:

| What | Time |
| --- | --- |
| A round of the refs (fetch, read, write, push), 2 or 3 devices, a few ops | 18–75 ms, one run of 814 ms; 7 ms when nothing moved and nothing is new |
| A first round reading 200,000 small ops (release build; `a_large_refs_round_leaves_the_daemon_answering`) | about 12 s; the slowest answer to `core.liveness` meanwhile 150–240 ms. Before, decoding (2 s) and the ingest under one lock (4 s) held the whole runtime, and the probe waited 5.2–6.4 s, 24.8 s in a debug build: the core's limit is 5 s, three times in a row (CLAUDIO-3) |
| A write on one daemon to the `project.changed` event on another, live | 6.5–43 ms |
| `project.join` to a live session with the owner | 54–1,040 ms: the next tick of the 1 s dial loop |
| `member.remove` to the removed member's session closed | 3–53 ms |
| A write to the first background push | 58–88 ms (the first round runs at once) |

### Tests of the sync

- **Unit tests:**
  - `seal.rs`: a device opens what is sealed to its id and no other does, a broken file is an error,
    and the size stays bounded;
  - `refs.rs`: opaque ref names, and a batch's round trip;
  - `live.rs`: the strikes and the ban.
- **`tests/sync.rs`**, real daemons against a local bare repository, relays off:
  - `a_device_offline_catches_up_through_the_refs`: two daemons, up one at a time, as above. Then
    the remote holds two refs with opaque names, a plain clone sees none, every commit carries the
    fixed metadata, and the daemon's repository and `sync.json` are 0700 and 0600;
  - `three_members_sync_live_and_a_removed_member_reads_nothing_new`:
    - three people, with live sessions from the invites;
    - a write reaching the others, relayed by the owner, and every ref sealed to three devices;
    - then Bea removed: her session is closed at once and her redials are refused;
    - the next write reaches Ana only, and the owner's next batch is sealed to two devices, on top
      of his ref;
    - Bea's round fetches the new batches and opens none of them, and what she had stays;
  - `the_background_round_pushes_a_local_write`, and `no-remote`;
  - `a_ref_whose_ops_never_join_is_not_read_every_round`: a ref pushed by someone else, sealed to
    the reader, of a stranger's ops, is read three rounds and then left alone;
  - `a_push_the_host_refuses_is_reported_and_not_retried`: a remote with `receive.maxInputSize`
    refuses the push; the round fails with `push-refused`, the local ref is not started over, the
    next round answers the same without pushing, and a new write once the rule is lifted pushes;
  - `a_device_pushes_its_ref_again_when_it_is_missing_or_behind`: the ref deleted, then rewound on
    the remote, and put back by the next round with nothing new written;
  - `a_log_over_32_mib_is_written_as_several_commits_and_read_back_whole`: 150 values of 240 KB
    (about 36 MB) pushed as several commits of at most 32 MiB, on the first push and again when the
    ref starts over for a new member, who reads it whole.
- **Unit tests** of the same: `refs.rs` splits a log over the cap and checks each sealed batch
  against it; `git.rs` classifies `git push --porcelain` (GitHub's refusal of a 101 MB blob as
  spike S2 recorded it is `Refused`, a non-fast-forward is `Rejected`).
- The test daemons run git with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`, so the
  machine's own git configuration stays out.

### Decisions taken in this round

- **Recipients per device, derived from the device id** (above), rather than one age key per person.
- **The daemon's own bare repository per project**, rather than the person's clone. There is nothing
  to find or configure in a clone, and the plan's "never a `remote.*.fetch` entry" holds trivially.
- **A new root when the audience grows**, rather than re-sealing for each newcomer in a side file.
  It is the mechanism compaction will use, without dropping any op yet.
- **No deflate before sealing.** The S2 spike deflated batches of JSON. Postcard is compact already,
  and the daemon gains no compression crate.
- **No new event.** The core's event switch is exhaustive and is not part of this change. A
  background round's outcome is in `project.syncStatus`, and new ops already fire `project.changed`.

### Limits

- **No compaction yet** (plan §7.6b). A ref keeps every batch, and the remote keeps what a removed
  member could read until compaction and the remote's gc run. A new root costs the device's whole
  log, once for each device that joins the audience.
- **Ops that wait between rounds** (for an entry that no ref has yet) wait in memory. Their ref is
  read again for at most three rounds; after that, or after a restart that drops them, it is not
  read again until it moves.
- **A member without push rights** reads the refs, and its round then fails at the push
  (`push-refused` when the host says so, `git-failed` when git cannot reach it). Its own ops travel
  live only (plan §7.3).
- **Compaction removes nothing from a forge** (spike S2): both hosts serve an unreachable commit by
  id. After a removal the guarantee is the re-keying alone.
- **A revoked device is shut out only by daemons that replicate revocations** (this version and
  later, [Replicated device revocations](#replicated-device-revocations)). A member whose daemon is
  0.26.1 still admits a revoked device live, counts its ops (a lost owner's device keeps the owner's
  role there: it writes items, creates them under an owner-only intake policy, approves decisions and
  memory entries) and seals batches to it, until that member updates. The owner's screen does not say
  yet which members run an older version.
- **A revoked device's honest writes that a publisher had not seen are left out**: the cut is the
  smallest head any of the person's records gives it, with no window. Writes the lost device made
  just before it was lost, and that reached none of the publishing devices, do not count.
- **A device revoked before the revocation reaches a member** writes on there until it does: the
  revocation travels live from a device of the person that is online, or through the refs at the
  member's next round.
- **A sealed blob is read whole into memory**, up to 256 MiB, so a member with push rights can make
  every reader do that.
- **Roster addresses are hints** that a member gives. The handshake checks the key, not the address.
- **Each of a person's devices joins** a project with its own `project.join`: a member's devices
  with the member's ticket, the owner's other devices with the owner's own ticket. Nothing finds the
  project for a device by itself: the person hands each device a ticket.

## Tests of the data layer

- **Unit tests**, in `src/project/`:
  - the clock and the ranks, against values worked out from the core's;
  - an op's shape, round trip, and run check with its fallback;
  - the chain's adds, roles and removals, refusals, and a fork settled the same in any order;
  - tickets: forged, cut short, or with the wrong role;
  - convergence under any delivery order;
  - the removal's heads and clock rule;
  - local writes checked before signing, and Done refused to an agent by every route;
  - milestones last-writer-wins per field in any delivery order, and an intake per person, an
    agent's left out;
  - the policy excluding `item.create` on every replica (owner only, named people, no agents), with
    ops signed past the local check;
  - assignment on arrival by creator and by named people, the same in any order, dropping a removed
    person, and not applied when the create named assignees;
  - the policy, intake and milestone requests refused before signing;
  - memory entries approved and superseded alike on every replica, an agent's entry and approval and
    a non-approver's approval left out, and the memory requests refused before signing;
  - a policy along the chain, its checks, and an invite that carries it;
  - an op and an entry encoded before the new bodies, decoded with the same ids;
  - moves and close-edit conflicts with history;
  - strangers and forged certificates kept out;
  - disk load, torn tail and forged op;
  - an invite joined only by its person, converging both ways;
  - 10,000 ops checked by their head;
  - the [security review](#security-review)'s tests, below.
- **`tests/projects.rs`**, through the real daemons' sockets:
  - create, invite, a join refused to another person and to a bad ticket, then joined;
  - appends with the change event, and an agent refused Done;
  - claims, state and log;
  - the files' modes and no secret in them;
  - Ana's log file carried to the owner the way a ref would, then the owner restarted: both show
    the same hash and heads;
  - a removal, and the errors;
  - `naming_an_entry_before_the_owners_rules_does_not_bring_the_old_rules_back`: a policy and an
    approval rule hold for an op written after them, whatever entry it names;
  - over a live session, the owner's policy (only the owner creates, new items are the owner's): the
    member's create refused, the owner's item assigned on both sides with one hash, the member's
    intake and milestone shown to the owner, and the owner's change to it shown to the member.
- Measured on PC-Yeyo through the socket (debug build): `project.create` 0.6 ms, a two-op
  `project.append` 1.2 ms.

## Security review

Two passes, on 2026-12-18, of the layer above (`src/project/**` and the `project.*` methods in
`src/daemon.rs`).

**The first pass** (commit `f6d09e83`, "Security review and gates") recorded nothing at the time.
What it fixed:

- **git transports.** `GIT_ALLOW_PROTOCOL=file:git:http:https:ssh`: a `<helper>::` remote from an
  invite (`fd::`, `ext::`) would have run a `git-remote-<helper>`. A remote starting with `-` or
  `ext::` was already refused.
- **Blobs read by size.** A `cat-file --batch-check` first; a blob over 256 MiB is skipped unread,
  and a round reads at most 512 MiB in all. Before, one commit of a few GiB was read whole.
- **age headers.** At most 4,096 recipient stanzas in 512 KiB, checked before age parses the
  header; each stanza costs this device a Diffie-Hellman.
- **The waiting room by bytes** (64 MiB as well as 8,192 ops), and a forged op that took a seq first
  no longer keeps the real one out.
- **Ops from the future.** An op more than 10 minutes ahead of this device's clock is not taken yet:
  it would otherwise win every last-writer-wins field it touches, for good.
- **`item.create` of at most 512 KiB** of fields together: 32 values of 256 KiB made an 8 MiB op,
  past a live frame, which broke the session on every catch-up.
- **A ref counts as read once its ops are held**, so an op that waited was not lost to the refs.

**The second pass** is an independent, adversarial review of the whole layer. Each finding below has
a test that fails without its fix: checked by putting each fix back as it was and running its test.

| # | Finding | What an attacker gets | Fix | Test |
| --- | --- | --- | --- | --- |
| 1 | High. A removed member's ops past the removal's heads counted whenever their clock was before the removal's, with no other bound. The clock is the writer's own. | A removed member keeps writing for ever: the counter of a clock held 1 ms before the removal grows without end, and every new device their person key certifies starts fresh. Items, comments, posts, messages and claims all count, as theirs, after the owner removed them. | Past its head, an op counts only on a device the removal's heads name, at most 1,024 ops past that head (`MAX_PAST_HEADS`), and with a clock before the removal's. A device the owner had not seen gets no window. The verdict is still a function of the op and the chain, so every replica agrees. | `a_removed_member_cannot_write_on_with_a_clock_set_back` |
| 2 | Medium. Every op went through the waiting room, and a full room refused every op, in order or not. Ops that never join (a gap never filled, a stranger's) stay there until a restart, and need no signature to get in. | Any member over iroh, or anyone who can push a ref sealed to a device (its id is enough), stops every new op from entering the project on that device, its own writes included, until the daemon restarts. | Each delivery is sorted by device and seq. An op that extends its device's log in order goes in whatever the room holds, since the same call drains it. The cap applies only to ops that really wait. | `ops_that_never_join_do_not_keep_the_others_out` |
| 3 | Medium. A run whose head failed was checked from its end backwards, one signature per op until one verified. | Ops chained to a device's held head with signatures that fail cost no key (ids are public). 4,096 of them cost 4,096 checks under the projects' lock. Over the refs there is no strike, and the ref was read again every round. | The fallback is a binary search: a device's own ops come first in a linked run and forgeries after, so the longest authentic prefix is found in about log2(n) checks (`RunCheck::checked`). | `op::tests::a_run_of_forgeries_costs_a_few_signature_checks` (4,000 forgeries: 4,000 checks before, at most 14 now) |
| 4 | Medium. Membership entries and device certificates that failed their signature cost a check each, with no strike. Every drain also checked the certificate of every stranger's device in the waiting room again. | One 4 MiB frame holds over 20,000 forged entries: about a second of signature checks under the projects' lock, per frame, without end. That stalls every `project.*` call and every other session. | A merge stops checking after 16 refused entries (`MAX_BAD_ENTRIES`), and a refs round merges each ref's entries apart, so one writer's forgeries cost no one else's entries. Refused entries and forged certificates set `fallback`, which strikes a live peer. A device whose person no `add` names waits without its certificate being checked. | `members::tests::a_flood_of_forged_entries_costs_a_few_signature_checks`; `ops_of_a_stranger_or_a_forged_certificate_never_enter_the_log` (the strike) |
| 5 | Medium. A ref whose ops could not all be held was read again every round, for ever, and in name order within the round's 512 MiB budget. | Anyone who can push makes every member's daemon fetch, open, decode and check the same blobs every minute, without end, with a ref whose ops never join. Named to sort first, such refs take the round's budget, and the other refs are never read. | A ref is read again at most three rounds in a row (`MAX_REREADS`), then counts as read; what waits stays in memory. Refs that failed to settle are read after the others (`rereads` in `sync.json`). | `a_ref_whose_ops_never_join_is_not_read_every_round` |
| 6 | Medium. `project.invite` put the owner's remote in the ticket as given. | A remote with a token in it (`https://<token>@github.com/…`, a common setup) handed the owner's credential to every invitee, and to anyone who saw the ticket, which travels in clear. | The ticket carries the remote without the URL's user info; an SSH URL keeps its user name. The owner's device keeps the remote as given. | `a_ticket_never_carries_the_credentials_of_the_owners_remote`, `a_remote_is_shared_without_its_user_info` |

**Looked at and found sound:**

- **Forged, replayed or reordered ops.** Every op is signed over its project, device, seq and
  `prev`. A replay is a duplicate, a second op at a held seq is refused, and the chain fixes the
  order. The fast path and its fallback keep exactly the prefix a valid signature covers.
- **Forks of the membership chain** need the owner's person key; a non-owner's entry fails its
  signature.
- **Who may redeem a ticket.** The ticket is not what admits anyone. Admission, live and in the
  audience, follows the chain, and the `add` is in the chain from the moment of the invite. A
  stranger who redeems a leaked ticket with a modified daemon is still refused live and reads
  nothing sealed.
- **Path traversal.** Project and device ids are 64 lower-case hex digits wherever they reach a path
  (`Disk::open`, `append_ops`, the RPC's `id_param`, `refs::round`). A live frame for a project not
  held here is dropped before any state is looked up. Ref names from the remote are only git
  arguments, under `refs/`.
- **git arguments.** URLs are checked (not `-…`, not `ext::`), refspecs are built from opaque hex,
  and commit ids come from git itself. Hooks, signing, prompts and automatic gc are off on every
  call.
- **Key material.** No key reaches the disk. The age identity is derived in memory from the device
  key, in `Zeroizing` buffers. Errors and logs carry 8-character id prefixes, never a key.
- **Re-keying.** A removed member's devices leave the audience at once. The next batch goes on top,
  sealed without them, and a round fetches before it writes.

**Low, accepted:**

- **Another person's device revocations are replicated** since 2026-12-26
  ([Replicated device revocations](#replicated-device-revocations)): a member's daemon of this
  version refuses a stolen device of another member, leaves out its ops past the revocation's head
  and seals nothing more to it. A member's daemon of 0.26.1 does not, until it updates.
- **A removed member who keeps push rights on the remote** writes on to their ref. Their ops are
  kept and excluded (plan §7.6c), so they cost disk until compaction. Revoking push rights on the
  forge is part of removing someone.
- **Within the bound of finding 1**, a removed member's device the owner had seen still gets up to
  1,024 ops with a clock before the removal's: the window the plan keeps for writes in flight. An
  honest member's writes on a device the owner never saw, made just before the removal, no longer
  count: kept and excluded.
- **A full waiting room** still turns away ops that really wait, such as one delivered before the
  op it follows. They are offered again: by the next catch-up live, and by the refs, which read
  their ref again.
- **The owner's own ticket cannot be taken back** before it expires: no member entry stands behind
  it to remove, and a list of withdrawn tickets would have to reach every device that redeems one, a
  mechanism of its own for a ticket that grants nothing by itself. It admits only devices the owner's
  person key certified (the issuing device's admission checks the certificate's signature), so
  revoking a device is what takes a ticket away from it. A ticket seen by someone else discloses the
  project's name, its members' names and person ids, the remote without credentials, and the issuing
  device's addresses, for seven days. Revoking a device shuts it
  out of the owner's devices and of every member's daemon of this version or later; a member's daemon
  of 0.26.1 still admits it and counts its ops as the owner's ([Limits](#limits)).
- **A Claudio of 0.26.1 cannot read the owner's own ticket**: its core knows the roles `member` and
  `viewer` only, so inspecting or joining fails with "a value of the wrong shape". The invite dialog
  says the other device needs this version or a newer one, and a newer core that meets a ticket it
  cannot read answers `409 update-needed` instead.
- **A ticket in clear** shows its chain (members' names and person ids), the remote and the owner's
  devices with their addresses. It is meant to be sent privately, like a link. Its expiry only
  gates `project.join`; the membership it grants is withdrawn with `member.remove`.
- **A ticket's remote** may be a local path or `file://`, so the owner decides where the invitee's
  daemon pushes. git's `safe.directory` refuses a repository another user owns, and the push writes
  one opaque ref.
- **A fetch is not bounded** by the daemon. Anyone with push rights can make every member's daemon
  fetch what they push; the forge's own limits apply.
- **A summary asks for the whole log.** A member can make a peer send everything it holds with each
  `Summary` frame. The peer's queue closes a reader that does not keep up, and a member reads all of
  it anyway.
- **Rosters.** A member can fill the 1,024 devices `sync.json` learns from rosters with certificates
  of their own. Devices with ops in the log are still in the audience, since that list is not
  capped. The dial loop then sends handshakes to the addresses those rosters name, which are hints.
- **git's errors** reach stderr and `project.syncStatus`, and may echo a remote URL with credentials
  that the person put in it themselves. They stay on this machine.

**A third pass**, on the rest of phase 3 (intake policies, approval rules, the memory ops), is
recorded with the core's: [mesh-shared-projects.md](mesh-shared-projects.md#security-review-the-rest-of-phase-3).
Its finding 1 is this layer's: policies and approval rules record heads, as removals do.

## Not done yet

- The sync's [limits](#limits), compaction first.
- **Which members run a daemon that does not enforce revocations** (0.26.1) is not shown on the
  owner's screen, and a project cannot require a minimum version: the owner decides both.
- **Compaction**, which may later drop ops kept and excluded.
- **A device that restarts from an old backup** would sign a second op at a seq already held. Peers
  keep the first one they saw and refuse the other, so such a device must not write until it caught
  up.
- *For you* and the All projects board are the core's. The claims' ephemeral renewals travel as
  `project.signal` ([mesh-coordination.md](mesh-coordination.md)).
- **Acting on an intake** (routing an assigned item to the flow, or starting the named agent) is the
  assignee's own Claudio's, in the core; the daemon only carries the intake.
  The core's wiring and routes are [mesh-shared-projects.md](mesh-shared-projects.md).

## Related

[[plans/people-projects-mesh.md]] · [[mesh-daemon.md]] · [[mesh-profile.md]] · [[mesh-shared-projects.md]] ·
[[reports/mesh-s2-local.md]] · [[reports/mesh-s1-lan.md]] · [[reports/mesh-s4-local.md]] · [[decisions/mesh-person-key-sealed.md]]
