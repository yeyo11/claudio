---
created_at: 2026-12-18T12:00:00Z
updated_at: 2026-12-18T18:00:00Z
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
- the **deterministic projection** of both into items, the channel and messages;
- **invites** as signed tickets;
- the JSON-RPC methods the core calls, and an event when a projection changes;
- **sync**: durable through one git ref per device, sealed with age to the members' devices, and
  live over iroh between members' online devices ([below](#sync-git-refs-and-iroh)).

The core, the routes and the screens do not use it yet.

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
    sync.json                   0600  the sync layer's state (below): this device's, not replicated
    git/                        0700  the daemon's own bare repository for the project's refs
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
| `project.sync` | `project` | one round of the git refs now, after any round running: `{project, refs, batches, unreadable, bad, ops, entries, refused, pushed, rerooted, sealedTo, tip, hash}`; `no-remote`, `bad-remote`, `git-failed` |
| `project.syncStatus` | `project` | `{project, remote, live: [{device, person, name, sinceMs, dialledUs}], git: {tip, sealedTo, known, last}}`; `last` is the last round since the daemon started, `{atMs, ok, report}` |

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
   blobs come out of one `git cat-file --batch`, not one process per batch (plan §7.6b).
3. Open each blob with this device's identity. One not sealed to this device counts as
   `unreadable`; one that does not open or decode counts as `bad`.
4. Take every ref's entries and ops in **one** `project_ingest`, entries first, so an op that needs
   an entry from another ref waits for it inside the call. Learn the rosters.
5. Write this device's batch, sealed to the audience, and push it:
   - **on top** of its last commit, with the ops since its last push, when the audience is the same
     or smaller;
   - **a new root** holding its whole log, force-pushed, when the audience **gained** a device (a
     new member, or a member's new device), so the newcomer reads the history too. Also on the
     first round, and when the local repository and `sync.json` disagree;
   - nothing, when there is no new op, entry or roster.
6. A push that the remote rejects as not a fast-forward means the remote holds another history of
   this device's ref (its data was restored from an older copy, say). The round read what the
   remote held in step 2, so the device starts its ref over and force-pushes. Each ref has one
   writer, so this never overwrites another device's work.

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
- **Rate limit.** A peer whose ops make this device check a run op by op (`fallback`) more than 3
  times in a minute is closed (code 5), and is neither dialled nor admitted for a minute.
- **Liveness** is QUIC's. The endpoint's keep-alive and idle timeout, which the heartbeat settings
  set (1 s and 3.5 s), close the session of a peer that went away.

### Measured

Debug build, loopback, PC-Yeyo, three runs of `tests/sync.rs` with `--nocapture`:

| What | Time |
| --- | --- |
| A round of the refs (fetch, read, write, push), 2 or 3 devices, a few ops | 18–75 ms, one run of 814 ms; 7 ms when nothing moved and nothing is new |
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
  - `the_background_round_pushes_a_local_write`, and `no-remote`.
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
- **Ops that wait between rounds** (for an entry that no ref has yet) wait in memory. A restart
  drops them, and their ref is not read again until it moves.
- **A member without push rights** reads the refs, and its round then fails at the push
  (`git-failed`). Its own ops travel live only (plan §7.3).
- **Another person's device revocations** are not replicated in the project yet. Their revoked
  devices stay in the audience, and are admitted live while their person is a member.
- **A sealed blob is read whole into memory**, up to 256 MiB, so a member with push rights can make
  every reader do that.
- **Roster addresses are hints** that a member gives. The handshake checks the key, not the address.
- **Each of a person's devices joins** a project with its own `project.join`.

## Tests of the data layer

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

- The sync's [limits](#limits), compaction first.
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
