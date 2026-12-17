---
created_at: 2026-12-17T00:10:00Z
updated_at: 2026-12-17T00:10:00Z
tags:
    - report
    - spike
    - mesh
    - iroh
    - rust
    - sync
---
# Mesh spike S1 (local): Rust daemon, signed op log, two devices

The loopback-only part of spike S1 of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md)
(§7.1, §7.2, §10, §11): a Rust daemon with an iroh 1.x endpoint, a person key that certifies two
devices, per-device logs of signed operations for one shared project, validation on apply, a
deterministic projection, and a JSON-RPC API on a Unix socket. Two (and, for the refusal cases, four)
daemon processes ran on one machine over `127.0.0.1`. Run on 2026-12-17. S1 across the owner's two
machines and different networks is still to do.

**Every number below was measured**, on this PC (12 cores, 30 GiB), while other agents were working:
the load average was between 4 and 9 during the runs, so times carry that noise.

## Setup

- **Code**: `~/spikes/claudio-mesh-s1`, outside the repository: `src/model.rs` (keys, certificates,
  ops, hybrid logical clock, fractional ranks), `src/store.rs` (logs, validation, projection),
  `src/net.rs` (iroh sync), `src/main.rs` (daemon, JSON-RPC, CLI), `scenario.py` (the driver),
  `summarise.py`. About 1,860 lines of Rust (tests included) and 300 of Python.
- **Toolchain and crates**: rustc 1.100.1; `iroh` 1.7.0 with `default-features = false` and
  `tls-ring` (no metrics, no port mapper); `tokio` 1.54.2; `serde_json` 1.0.157; `blake3` 1.8.9.
  Ed25519 is iroh's own `SecretKey`/`PublicKey` (ed25519-dalek 3 underneath), so a device key *is*
  its iroh endpoint id. 302 crates in the normal dependency tree.
- **Network rule held**: the endpoint is built from `presets::Minimal` (crypto provider only: relay
  disabled, no address lookup, so no n0 DNS or pkarr), with `clear_ip_transports()` and
  `bind_addr("127.0.0.1:0")`. `ss -uanp` during the run showed each daemon's only socket as
  `UNCONN 127.0.0.1:<port>`; the iroh builder otherwise binds `0.0.0.0` and `[::]`. Peers are dialled
  with `EndpointAddr::new(id).with_ip_addr(addr)`.
- **Rerun**: `cargo build --profile dist`, then
  `python3 -I scenario.py target/dist/claudio-mesh <run-dir> 3 > report.json`. Unit tests:
  `cargo test --release` (4 tests: ranks, signatures, order independence with refusals, tie on equal
  clocks), all passing. Reports of the runs are `report-dist.json` and `report-release.json` there.

## What was built

**Identity.** `person-new` makes an Ed25519 person key. `device-new` makes a device key and a
certificate `{person, person_name, device, device_name, issued_ms}` signed by the person key;
`--with-person-key` also copies the person key to the device (one that can enrol others and sign
membership). The scenario has Jose (desk with the person key, laptop without), Ana (one device) and
Mallory (one device, never a member).

**Operations.** Each device appends to its own log per project. An op carries `project`, `device`,
`seq` (from 1), `prev` (hash of the device's previous op, so a log is a hash chain), `hlc`
(`{ms, c}`), `member_pos` (the last membership-chain position its author knew), `actor`
(`person`, or `agent` with a chat id), `body`, and the device's signature over a domain-separated
JSON encoding. Bodies: `item.create`, `item.set {field, value}`, `item.move {status, rank}` (ranks are
a port of `packages/core/src/work-item-rank.ts`), `item.comment`, `claim {item, chat, ttl_ms}`,
`release`, and `member {entry}`.

**Membership chain.** Entries `{pos, prev, action: genesis | add | remove, person, hlc}` signed by
the owner's **person** key (not the device key) and carried inside a device op. Genesis names the
owner; each later entry must chain to the previous one's hash and verify against the owner.

**Validation on apply**, the same path for a local op and a peer's:

| Check | When it fails |
| --- | --- |
| a certificate for the device, signed by a person | refused, not stored |
| the op's signature | refused, not stored (unsigned and tampered alike) |
| `seq`/`prev` continue the device's chain | gap: held as pending; different op at a taken `seq`: refused as equivocation |
| `member_pos` exists in the chain | held as pending until the entry arrives |
| the author's person is a member at `member_pos` | refused |
| no removal of the author later in the chain with `removal.hlc <= op.hlc` | refused; if the op was stored before the removal arrived, the projection is rebuilt and the op left out |
| an `agent` actor does not set `status` to `done` (through `item.set`, `item.move` or `item.create`) and does not change membership | refused |

**Projection.** Per item, each field is a last-writer-wins register ordered by `(hlc, device id)`;
`item.move` writes `status` and `rank` with one stamp; comments are a map keyed by
`(hlc, device, seq)`; claims are registers per `device/chat` holding `expires_ms = hlc.ms + ttl`,
filtered against the reader's clock only when viewed. Every merge commutes, so the state does not
depend on arrival order. The projection's hash is BLAKE3 over its JSON (sorted maps). The view orders
a column by `(rank, item id)`.

**Sync.** One iroh connection, ALPN `claudio-mesh/s1/0`, one bidirectional stream, frames of a u32
length and JSON. Each side sends `Hello {project, certs, heads}`, then `Ops` batches of up to 1,000
with what the other lacks (membership entries first) and the certificates of their devices, then
keeps pushing new ops as they are stored. Ops received from a peer advance what we assume it holds,
so nothing echoes back. A peer whose person is not a member is refused at `Hello`, before any op
goes out. Each daemon also forwards ops of third devices (Ana's ops reached Jose's laptop through
the desk).

**Persistence.** Each stored op is appended to `store/logs/<device>.jsonl`, certificates to
`store/certs.jsonl`; on start the daemon replays them.

**JSON-RPC 2.0 on a Unix socket**, one JSON object per line: `status`, `heads`, `hash`, `state`
(view, hash, refusals), `project.init`, `member.add`, `member.remove`, `item.create`, `item.set`,
`item.move` (`after` an item id or the top), `item.comment`, `claim`, `release`, `peer.connect`
(`id`, `addr`), `peer.disconnect`, `ops.ingest` (ops and certificates handed in as a peer would),
`op.forge` (sign without validating or storing: the "rogue device" the refusal cases need),
`bench.fill`, `shutdown`. Any write takes an optional `actor`.

## Results

### Two devices edit the same card offline, then converge

Desk and laptop synced the project (two cards), disconnected, and both edited card one: the desk set
the title, commented, moved it to *In progress* and took a claim as agent `chat-desk-1`; the laptop
set another title, set priority, commented, moved it to *In review*, and moved card two. While apart
the two projection hashes differed. After `peer.connect` they held the same heads 2.6 ms (release)
and 3.1 ms (dist) later, with equal hashes and equal views: the laptop's later title and move won,
the desk's claim and both comments survived, priority came from the laptop.

A daemon stopped and started again replayed its 17 ops from its logs and reported the same hash.

### Invalid operations

All refused, on the receiving device and, where the author's own daemon is honest, already there:

| Case | How it was made | Result |
| --- | --- | --- |
| Unsigned | a real op of the desk with `sig` emptied, handed to the laptop | `bad signature: unsigned` |
| Tampered | the same op with its comment text changed | `bad signature: signature does not verify` |
| Non-member, forged op | Mallory's device, valid certificate from her own person key, `member_pos` 0 | `not a member at chain position 0` |
| Non-member, live | Mallory's daemon dials the laptop | session ended at `Hello`: `peer's person is not a member of the project`; 0 ops sent to her |
| Agent sets Done | `item.set status=done` and `item.move status=done` as `agent` on the desk | refused locally: `an agent (chat chat-desk-1) cannot set an item to done` |
| Agent sets Done, forged | the same op signed by the desk without validation, handed to the laptop | refused with the same reason |
| Person sets Done | `item.set status=done` as `person` | applied |
| After removal | Ana, offline, edits card two; Jose removes her; Ana then edits card one | both devices refuse the second op (`made after the author's removal at chain position 2`) and keep the first |

The removal case was run in the order that breaks naive validation: Ana reached the laptop first,
before the laptop had heard of her removal, and the laptop stored and showed her late edit. When the
desk then connected, the removal arrived, the laptop rebuilt its projection and excluded that op
(`excluded: 1`), and both hashes matched. A unit test covers the same three arrival orders.

### Measurements

Two profiles: `release` (opt-level 3, stripped, no LTO) and `dist` (fat LTO, one codegen unit,
`panic = "abort"`, opt-level `s`, stripped), the size a shipped daemon would have. Sizes are of the
final build, which includes the `micro` timing subcommand.

| | dist | release |
| --- | --- | --- |
| Binary | 5,836,360 B (5.6 MiB) | 14,396,824 B (13.7 MiB) |
| Binary, `gzip -9` | 2,760,072 B (2.6 MiB) | 5,752,606 B (5.5 MiB) |
| RSS idle, just started | 9.7 – 9.9 MiB | 14.1 – 14.5 MiB |
| RSS after the whole scenario (≈ 20 ops) | 10.7 – 10.8 MiB | 16.3 MiB |
| RSS of the writer after appending 10,000 ops | 18.9 – 19.6 MiB | 24.4 – 24.9 MiB |
| RSS of the receiver after syncing 10,000 ops | 24.1 – 24.2 MiB | 29.0 – 30.0 MiB |
| Peak RSS (VmHWM), one way | 24.3 – 25.4 MiB | 29.5 – 30.1 MiB |
| Peak RSS, 10,000 each way | 36.9 / 34.3 MiB | 38.9 / 40.3 MiB |

**Time to sync 10,000 ops**, three runs each on fresh daemons: the desk appends 10,000 ops while
apart (mostly `item.set` on 50 items, plus comments and moves), then dials the laptop. "Driver" is
from the `peer.connect` call to both daemons holding the same heads with nothing pending, polled
every 2 ms; "in daemon" is from the connection being up to holding every op the peer announced.

| | dist | release |
| --- | --- | --- |
| Driver, one way | 0.79 / 0.88 / 0.96 s | 0.74 / 0.75 / 0.94 s |
| In daemon, one way | 787 / 874 / 954 ms | 737 / 746 / 938 ms |
| of which validating and applying | 719 / 803 / 885 ms | 673 / 680 / 855 ms |
| 10,000 each way at once (20,000 exchanged) | 1.50 s | 1.32 s |
| QUIC connect on loopback | 3.1 – 3.7 ms | 2.9 – 4.1 ms |
| Bytes on the wire, 10,000 ops | 5.57 MB (≈ 557 B/op) | same |
| Log on disk, 10,000 ops (JSONL) | 5,561,460 B | same |
| Appending 10,000 local ops (sign, validate, write) | 1.12 – 1.23 s | 0.98 – 1.04 s |

Both projection hashes were equal at the end of every run.

**Where validation time goes** (`claudio-mesh micro`, 10,000 ops, µs per op, dist / release):
Ed25519 verify alone 57.7–59.6 / 52.9; the whole `Op::verify` (clone, JSON encoding, verify)
67.1–70.1 / 59.0; JSON decode 1.7 / 1.4; signing bytes 1.6 / 1.0; op hash 2.5–2.6 / 1.7. Signature
checks are 70 – 85 % of a sync's time in the daemon; JSON and hashing are small.

## What was proved

- iroh 1.7 runs with no n0 service at all (no relay, no discovery) on chosen sockets, dialled by
  id plus a direct address, with the device key as the endpoint identity: the TLS handshake already
  proves which device is on the other end, and its certificate says whose it is.
- A signed per-device op log with a person-signed device certificate and an owner-signed membership
  chain gives every permission check the plan asks for, at apply time, with no server.
- Per-field LWW on an HLC with the device id as tie-break converges, offline edits included, and the
  projection hash is the same whatever the arrival order (three orders in a unit test, two live).
- The shape of §7.1 holds: one small binary, a JSON-RPC socket a core can drive, about 10 MiB idle.
- 10,000 ops sync in under a second on loopback; 20,000 both ways in 1.3–1.5 s.

## What failed or is weak

Nothing blocked the spike. What the run exposed:

- **Signature checks dominate.** At 53–60 µs per verify, catching up costs 0.55–0.6 s of CPU per 10,000 ops
  on this machine, before the network matters.
- **Memory grows with the log** by about 1.5 KiB per op held (24.1 MiB with 10,000 against 9.7 idle),
  because the spike keeps every op in memory as JSON-shaped structs with hex strings.
- **JSON as the signed encoding** works only because both sides run the same serde code; another
  implementation, or a field added in a later version, would break every signature.
- **The removal cutoff trusts the removed member's clock.** An op is "after the removal" when its
  HLC is at or past the removal entry's. A removed member who never synced can stamp new ops with an
  older time and they are accepted.
- **A membership fork is decided by arrival.** Two devices holding the owner's person key that append
  a membership entry at the same position concurrently: each device keeps the first it sees and
  refuses the other, so devices can disagree. Not run live; it follows from the code.
- **Certificates leak before admission.** The acceptor sends its `Hello`, with every certificate it
  holds (person keys, device names), before it has checked the dialler's membership.
- **Equal ranks.** Two devices appending to the same column while apart compute the same rank; the
  item id breaks the tie alike everywhere, but today's single SQLite writer never produced that case.
- **Session refusal is coarse.** A member's device revoked mid-session keeps its session until it
  reconnects; device revocation was not built.

## What the plan should change

1. **§7.2: sign a canonical binary encoding** with a version byte (postcard or a fixed layout), not
   JSON. Keep JSON only for the RPC and for display.
2. **§7.2: verify per range during catch-up.** The `prev` hash chain already binds a device's ops,
   so a peer catching up can check the hash chain of a batch and one signature at its head (or use
   ed25519 batch verification); live single ops keep a signature each. Measure it in S1 proper.
3. **§7.2 and §11: state how a removal decides "after"**, and that a late-arriving removal rebuilds
   the projection, as built here. Recommended: the removal entry also records the heads of the
   removed person's devices the owner had seen; ops past those heads are accepted only with an HLC
   before the removal, and the plan says plainly that this last window trusts the member's clock.
4. **§3 and §7.2: membership changes come from one device at a time** (the one that holds the
   person key and is online), or the plan gives a fork rule (for example the lower entry hash wins
   and the loser's dependents are re-validated). Today the plan is silent.
5. **§7.2 against §7.3: decide where claims live.** §7.2 lists `claim`/`release` as log operations,
   §7.3 says claims travel only over iroh. As log ops, every renewal (each chat, every few minutes)
   grows the log and the git refs forever. Recommended: claims and presence as signed ephemeral
   messages over iroh, not log ops, with only a durable `item.set assignees` in the log.
6. **§7.1: the daemon keeps the log on disk with an index** (its own SQLite file, or the append-only
   files with an offset index), not in memory, and loads only the projection.
7. **§7.3: admission before disclosure.** The dialler sends its certificate first; the acceptor
   checks membership, then answers with its own `Hello`. Device certificates (and their revocations)
   are replicated state of the project, the way they travelled here, and need a place in the git refs
   of S2.
8. **§7.2: Done by a person only covers every op that can write a status**: `item.set status`,
   `item.move` and `item.create`. An agent cannot write membership either.
9. **§7.2: ranks** state that ties are broken by item id.
10. **§7.1: bind explicitly.** iroh's builder binds `0.0.0.0` and `[::]` unless told otherwise; the
    daemon should take its bind addresses from settings, and the LAN default should be a decision.
11. **§10 S3**: the size to plan for is 5.6 MiB (2.6 MiB gzipped) per architecture with fat LTO and
    `opt-level = "s"`; the default release profile is 2.5 times that.

## Not covered here

Two machines on different networks, NAT traversal and any relay (S1 proper, S1b); git refs and age
encryption (S2, its own report); posts, messages and the channel; a description's overwritten text
kept in history; device revocation; capacity exchange; the vault handing keys to the daemon; push
notifications from the daemon to the core over the socket (the core would need a subscription);
automatic reconnection; more than two live peers at once.

## Related

[[plans/people-projects-mesh.md]] · [[collaborators.md]] · [[plans/collaborators.md]] ·
[[work-items.md]] · [[security-model.md]]
