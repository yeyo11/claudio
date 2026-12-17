---
created_at: 2026-12-17T05:35:00Z
updated_at: 2026-12-17T05:35:00Z
tags:
    - report
    - spike
    - mesh
    - iroh
    - rust
    - sync
---
# Mesh spike S1 (LAN): the daemon on PC-Yeyo and PC-Rati

Spike S1 of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md) (§7.1, §7.2, §7.6b,
§10, §12 answer 4) run across the owner's two machines over the LAN, the only network the owner
allowed on 2026-12-17. It starts from the loopback prototype of
[mesh-s1-local.md](mesh-s1-local.md) and applies that report's cheap recommendations: a postcard
encoding with a version byte, batch verification on catch-up, admission before disclosure, and an
explicit bind address. Run on 2026-12-17 between 06:12 and 06:26 CET.

**Every number below was measured.** Other agents were working on both machines: PC-Rati's load
average was 34 a few minutes before the runs and 0.8–5 during them; PC-Yeyo's was 2.3–3.7.

## Setup

- **Machines.** PC-Yeyo, 192.168.0.30: Intel i7-9750H, 12 threads, 30 GiB. PC-Rati, 192.168.0.28:
  Intel i7-11800H, 16 threads, 22 GiB. Both Linux 7.0.0-48, rustc 1.100.1.
- **Code.** `~/spikes/claudio-mesh-s1-lan` on both machines, outside the repository: `src/model.rs`
  (keys, certificates, ops, HLC, ranks, signature checks), `src/store.rs` (logs, validation,
  projection), `src/net.rs` (iroh sessions), `src/main.rs` (daemon, JSON-RPC, CLI),
  `claudio-mesh-spike-drive.py` (the driver, on PC-Yeyo), `claudio-mesh-spike-summary.py`. About
  2,420 lines of Rust and 535 of Python. Raw output of every run is in `results/` on PC-Yeyo.
- **Crates.** `iroh` 1.7.0 (`default-features = false`, `tls-ring`), `tokio` 1.54.2, `postcard`
  1.2.0, `ed25519-dalek` 3.0.0 (`batch`), `blake3` 1.8.9; 307 crates in the normal tree.
- **Built on each machine** with `cargo build --profile dist` (fat LTO, one codegen unit,
  `panic = "abort"`, `opt-level = "s"`, stripped). Unit tests: `cargo test --release`, 5 tests
  (ranks; signatures and the postcard/JSON round trip; the three signature-check modes against
  tampered and unsigned ops; arrival-order independence with refusals; ties on equal clocks), passing
  on both machines.
- **Daemons** ran as transient user units (`systemd-run --user … timeout 2h claudio-mesh-spike
  daemon …`). PC-Rati was reached only through the `rati` helper: one `rati sh` per command and one
  long-lived `rati sh '… rpc-bridge <socket>'` per remote daemon, which pipes JSON-RPC lines to its
  Unix socket.
- **Network rules held.** Each endpoint was built from `presets::Minimal` (no relay, no address
  lookup, so no n0 DNS or pkarr) with `clear_ip_transports()` and `bind_addr(<LAN ip>:<port>)`.
  `ss -uanp` during the run showed exactly one UDP socket per daemon: `UNCONN 192.168.0.30:47301`
  and `:47302` on PC-Yeyo, `192.168.0.28:47301` and `:47302` on PC-Rati. Peers were dialled by id
  plus a direct address. No firewall, route, DNS or other system setting was touched; nothing was
  blocked. An automatic shutdown was scheduled on both machines before the first listener started,
  and every unit and timer was stopped at the end (0 processes and 0 sockets on 4730x left on
  either machine).

### Identities

| Who | Where | How it was made |
| --- | --- | --- |
| Jose, person key | PC-Yeyo | `person-new` |
| Jose's device *PC-Yeyo* | PC-Yeyo, port 47301 | device key and certificate made there; holds the person key |
| Jose's device *PC-Rati* | PC-Rati, port 47301 | key made **on PC-Rati** (`device-keygen`), only its public key went to PC-Yeyo, which signed the certificate (`cert-issue`) and copied the certificate back: no private key crossed the network |
| Ana, another person, and her device | PC-Rati, port 47302 | made on PC-Rati; started with `--trust <Jose>`, what an invitation would hand over |
| Mallory, never a member, and her device | PC-Yeyo, port 47302 | the third key for the admission test |

## What changed from the local prototype

- **Encoding.** Every signature covers `0x01 ‖ domain ‖ 0x00 ‖ postcard(fields)`. Keys, hashes and
  signatures are hex in memory and in JSON, raw bytes in postcard (a serde `with` module that looks at
  `is_human_readable`). Frames on the wire and the logs on disk are postcard. An op is 257 B in
  postcard against 543 B in JSON.
- **Signature checks on catch-up**, three modes chosen per daemon (`MESH_VERIFY`):
  `each` (one Ed25519 verification per op), `batch` (`ed25519_dalek::verify_batch` over a frame of up
  to 1,000) and `chain` (per device in the frame: each op's `prev` equals the BLAKE3 hash of the op
  before it, and only the last op's signature is verified, since it commits to every op below it).
  An op a batch check does not prove is verified alone, so a bad op still gets its precise reason.
  `chain` is the default.
- **Admission before disclosure.** The dialler's `Hello` carries only its own certificate. The
  acceptor checks that the certificate is for the key the QUIC handshake proved, signed by its person,
  and that the person is admitted (a member, or before any chain only our own person or a trusted
  one), and only then sends its own `Hello` with every certificate and its heads. A refused dialler
  gets a connection close with code 1 and no application byte, and nothing of it is stored.
- **Sessions re-check admission** after every batch that may carry a membership change, and every
  session of a person no longer admitted is closed, whichever peer brought the removal.
- **Ack and Ping frames.** The receiver answers each batch with its heads, so the sender times "the
  peer holds everything" on its own clock; `Ping`/`Pong` measure the round trip on the same stream
  and the clock offset.
- **Redial.** A daemon started with `--peer id@ip:port` dials every 250 ms a peer it has no
  connection to; `link.block` (whole daemon or one peer) cuts the link inside the process (closes the
  sessions, refuses incoming, stops redialling), which is how "offline" was made.
- **Replay from disk skips signatures** (the ops were verified before they were written).

## Results

### Two devices edit the same card apart, then converge

Both Jose devices and Ana's synced the project (genesis, Ana added, two cards). PC-Yeyo's daemon
cut its link in-process; then PC-Yeyo set card one's title, commented, moved it to *In progress* and
took a claim as agent `chat-yeyo-1`, while PC-Rati set another title, set priority *high*,
commented, moved card one to *In review* and card two to *In progress*. The two projection hashes
differed (`86925a88…` against `29f0d5b3…`).

After the link was unblocked the three daemons held the same heads and the same hash
(`4683be1b…`) **0.213 s** later (0.226 s in the first run), as seen by the driver. Almost all of it
is the 250 ms redial tick: inside the session, PC-Yeyo held everything 0.79 ms after the connection
was up and PC-Rati 0.95 ms after, exchanging 4 and 5 ops (1,370 and 1,886 bytes). The views were
equal: PC-Rati's later title and move won, both comments and the claim survived, priority came from
PC-Rati.

### Invalid operations, refused on the remote side

PC-Yeyo sent each op to PC-Rati over the live iroh session as a raw frame (`peer.send_raw`), with no
local validation:

| Case | How it was made | PC-Rati's answer |
| --- | --- | --- |
| Unsigned | a real op of PC-Yeyo with its signature emptied | `bad signature: unsigned` |
| Tampered | an op signed, then its comment text changed | `bad signature: signature does not verify` |
| Agent sets Done | `item.set status=done` signed as agent `chat-yeyo-1` | `an agent (chat chat-yeyo-1) cannot set an item to done` |
| Agent moves to Done | `item.move status=done` signed as the agent | the same |
| Non-member | Mallory's op with her valid certificate (signed by her own person key), forwarded by PC-Yeyo | `not a member at chain position 0` |
| Agent sets Done, locally | `item.set status=done` as the agent on PC-Yeyo's own daemon | refused by its own daemon, nothing stored or sent |

Both projection hashes stayed equal after the refusals.

### Admission before disclosure: a third key learns nothing

Mallory's daemon dialled both Jose devices. The QUIC handshake completed (3.2 ms each), then both
acceptors closed the connection with code 1 after reading her `Hello`. On Mallory's side: both
sessions `admitted: false`, **0 bytes received**, 0 ops stored, and the only certificate she knew
was her own. On the Jose devices: 190 bytes received (her certificate and empty heads), 0 sent,
`refused: peer's person is not a member of the project`.

### Removal, in the order that breaks naive validation

Ana cut her link and set card two's title (before her removal). PC-Rati and PC-Yeyo cut the link to
each other. Jose removed Ana on PC-Yeyo (removal HLC `…924664`); 1.5 s later Ana set card one's
title (HLC `…926164`, the clocks of the two machines were 0.2–0.3 ms apart). Ana reconnected to
PC-Rati, which did not know of the removal yet: it stored both ops and **showed her late title**.
When the PC-Rati–PC-Yeyo link came back, the removal reached PC-Rati, which rebuilt its projection
and excluded the late op (`excluded: 1`); PC-Yeyo received Ana's ops through PC-Rati and refused the
late one. Both converged in 11 ms to the same hash, card one's title back to *Title from PC-Rati*,
card two keeping Ana's earlier title. Ana's session was closed at once, and every redial after that
was refused with 0 bytes received.

**The first run of this case failed** (it timed out waiting for convergence), and that is a finding:
PC-Rati kept the late op in its log (stored, then excluded) while PC-Yeyo refused it and did not
store it, so the two devices' heads for Ana's device never matched, and every new session would
resend the op to be refused again. The fix, in the second run: an op that is authentic but made after
its author's removal is **stored and excluded** on every device, not dropped, so heads converge
whatever the arrival order. A unit test now checks equal heads for all three orders.

### Measurements

**Binary.** 5,840,032 B (5.6 MiB), 2,765,494 B with `gzip -9`. The builds on the two machines were
byte-identical (SHA-256 `e74df830…`).

**Memory (RSS from `/proc/self/status`).**

| | PC-Yeyo | PC-Rati |
| --- | --- | --- |
| Idle, just started, empty store (7 starts each) | 9.7 – 9.9 MiB | 9.5 – 9.7 MiB |
| After the functional scenario (≈ 30 ops) | 10.8 MiB | 10.8 MiB |
| Holding 2,000 – 3,100 ops, after the restart runs | 13.7 MiB | 14.3 MiB |
| Receiver right after syncing 10,000 ops | 31.1 – 32.0 MiB (it held 20,001) | 20.7 – 22.3 MiB |
| Peak (VmHWM), holding 40,001 ops after "both at once" | 51.3 – 53.5 MiB | 49.1 – 51.1 MiB |

About 1.05 KiB of RSS per op held (the local prototype took 1.5 KiB with JSON-shaped structs).

**LAN round trip.** Ping/Pong on the iroh stream, 50 samples: min 0.23 ms, median 0.47 ms, p90
0.69 ms, max 0.71 ms (a second run: min 0.25, median 0.65, max 0.74). ICMP for reference, 20
samples: min/avg/max 0.124/0.305/0.483 ms. QUIC connect (handshake included) to the other machine:
2.4 – 3.8 ms over the 14 timed connects of the benchmarks. Clock offset (PC-Rati minus PC-Yeyo): median −0.23 ms and −0.31 ms.

**Time to sync 10,000 ops.** Fresh daemons per run; the writer appends 10,000 ops while apart
(`item.set` on 50 items, comments, moves), then dials. "Receiver" is from the connection being up to
holding every op announced; "sender (ack)" is the same on the sender's clock, from the receiver's
`Ack`; "driver" is from the `peer.connect` call to the receiver's heads matching, polled.

| Mode | Direction | Driver | Receiver | of which signature check | Sender (ack) |
| --- | --- | --- | --- | --- | --- |
| chain ×3 | PC-Yeyo → PC-Rati | 120.8 / 112.2 / 120.2 ms | 120.2 / 111.4 / 119.1 ms | 29.7 / 28.2 / 27.1 ms | 120.6 / 111.8 / 120.0 ms |
| chain ×3 | PC-Rati → PC-Yeyo | 137.9 / 177.6 / 162.7 ms | 137.6 / 177.1 / 162.3 ms | 38.9 / 51.8 / 51.2 ms | 138.6 / 177.7 / 162.8 ms |
| chain ×3 | both at once (20,000 exchanged) | 200.8 / 233.2 / 201.2 ms | | | |
| batch ×2 | PC-Yeyo → PC-Rati | 312.5 / 315.8 ms | 311.7 / 314.7 ms | 217.3 / 220.5 ms | |
| batch ×2 | PC-Rati → PC-Yeyo | 519.5 / 456.1 ms | 518.7 / 455.4 ms | 374.7 / 337.7 ms | |
| batch ×2 | both at once | 738.8 / 531.6 ms | | | |
| each ×2 | PC-Yeyo → PC-Rati | 463.6 / 462.8 ms | 461.9 / 460.9 ms | (inside ingest: 430.4 / 430.5 ms) | |
| each ×2 | PC-Rati → PC-Yeyo | 729.3 / 809.0 ms | 728.8 / 808.6 ms | (inside ingest: 692.6 / 771.3 ms) | |
| each ×2 | both at once | 725.9 / 1,170.7 ms | | | |

Every run ended with equal heads and equal projection hashes on both machines. On the wire:
2,525,803 B for 10,000 ops (252.6 B per op; the local JSON prototype sent 557 B). On disk: 10,264,283
B for 40,001 ops (256.6 B per op; JSONL was 556). Appending 10,000 local ops (sign, validate, write):
1,065 – 1,219 ms on PC-Yeyo, 639 – 664 ms on PC-Rati. PC-Yeyo is the slower receiver in every
mode; it is the older CPU and had other agents running.

**Where the time goes** (`claudio-mesh-spike micro`, 10,000 ops, µs per op, PC-Yeyo / PC-Rati):
one Ed25519 verification per op (`Op::verify`) 57.0 / 42.1; `verify_batch` in frames of 1,000
27.5 / 20.6; the hash chain plus one head signature 3.83 / 2.49; postcard decode 0.95 / 0.48;
signing bytes 1.37 / 0.81; op hash 2.87 / 1.77. The chain check is 15–17 times cheaper than one
verification each; dalek's batch verification only twice.

**Reconnect after a daemon restart.** Two Jose devices redialling each other (`--peer`), 2,000–3,100
ops in the store; the victim is stopped, the survivor writes 100 ops, the victim starts again.
Times are from the victim's process start, on its own clock:

| Victim | Stop | Store loaded | Endpoint bound | Session up | Holds the 100 new ops |
| --- | --- | --- | --- | --- | --- |
| PC-Rati ×3 | graceful | 7.6 – 8.2 ms | 8.3 – 8.4 ms | 19.8 ms; 84 and 128 ms in the two runs where the survivor's dial won | 22.4 ms; by 84.5 and 128.0 ms in the other two |
| PC-Rati ×3 | `kill -9` | 8.6 – 9.4 ms | 8.2 – 8.4 ms | 19.9 – 20.6 ms | 22.2 – 23.2 ms |
| PC-Yeyo ×3 | graceful | 16.5 – 17.9 ms | 25.6 – 27.8 ms | 46.4 – 49.6 ms | 49.9 – 52.8 ms |
| PC-Yeyo ×3 | `kill -9` | 16.7 – 18.6 ms | 24.0 – 26.3 ms | 44.4 – 48.1 ms | 48.1 – 50.9 ms |

All twelve converged to equal hashes. After a graceful stop the survivor's session ended before the
victim's unit had finished stopping (the close frame). After a `kill -9` that is **not** followed by
a restart, the survivor kept the dead connection for **33.6 s and 33.4 s** (`connection lost: timed
out`), with iroh's default transport settings; a redial to the dead port then waits for the 5 s
connect timeout. A restarted peer does not wait for that: it dials at start and the new session
coexists with the dead one until it times out.

## What was proved

- The daemon runs on two real machines with no n0 service: one UDP socket on the LAN address each,
  dialled by id plus address, the device key as the endpoint identity. A device enrolled across the
  network needs only its public key to travel.
- Two devices editing one card apart converge to the same projection, and the catch-up after
  reconnecting takes under 1 ms inside the session on this LAN.
- Every invalid op (unsigned, tampered, non-member, agent setting Done, after removal) is refused on
  the receiving machine, over the wire, with the reason.
- Admission before disclosure works: a key whose person is not admitted gets a close and zero
  application bytes; a removed member's live session is closed when the removal arrives, and her
  redials are refused the same way.
- 10,000 ops cross the LAN in 0.11 – 0.18 s with the chain check (0.46 – 0.81 s checking every
  signature), 20,000 both ways in 0.20 – 0.23 s; postcard halves the bytes on the wire and on disk.
- A restarted daemon is back in sync 22 – 53 ms after its process starts.
- About 10 MiB idle, about 1 KiB per op held, 5.6 MiB binary, reproducible across the two machines.

## What failed or is weak

- **Heads diverged after a late removal** (first run, fixed in the prototype, see above): refusing
  and dropping an authentic late op leaves devices with different heads for ever and makes every
  session resend it.
- **A refused dialler still completes the QUIC handshake**, so it learns that the endpoint id it
  dialled is alive at that address. It learns no certificate, name, head or op.
- **A peer killed without a goodbye looks alive for about 33 s.** Presence (§7.5, "a device that is
  off is listed as off") cannot rely on the connection closing.
- **Duplicate connections.** When both devices dial at once, two sessions coexist (the survivor
  counted up to 10 sessions over the twelve restarts). Harmless here (ops deduplicate), wasteful at
  scale.
- **The chain check's trust.** It proves a run of ops from one signature and the BLAKE3 links; a
  single bad op in a run sends the whole run to per-op verification (tested), which an attacker can
  use to make a peer do the slow path.
- **The removal window still trusts the removed member's clock** (unchanged from the local spike);
  it held here only because the two clocks were 0.3 ms apart.
- **Not covered**: different networks, NAT traversal and relays (not allowed in these runs), IPv6,
  more than two machines at once, device revocation, the log on disk with an index (the prototype
  still loads every op into memory), and git refs (S2).
- **The shutdown pattern of the orchestration.** `pkill -f claudio-mesh-spike`, as given, also
  matches the command line of the agents of this orchestration (`claudio-mesh-spikes-lan`), so the
  automatic shutdown would have killed the agent running the spike. The timer was replaced, with the
  same deadline, by `pkill -f target/dist/claudio-mesh-spike`, which matches only the spike's binary.

## What the plan should change

1. **§7.2 and §7.6b, removal.** An op that is authentic but made after its author's removal is kept
   in the log and excluded from the projection on every device, never dropped, so heads converge
   whatever the order the removal and the op arrive in. Compaction (§7.6b) may later drop them.
2. **§7.2 and §7.6b, catch-up verification.** Choose the hash chain plus one signature per run (3.8
   µs per op against 57 here); ed25519 batch verification is only twice as fast. A run that fails
   falls back to one verification per op, and the daemon should rate-limit peers that cause it.
3. **§7.6b, admission.** Say what a refused peer still learns: that a known endpoint id answers at
   an address. If that matters, refuse at the handshake any id that is not a known device of an
   admitted person (the device list and members' devices are replicated state), at the cost of an
   invitation step for a device nobody has seen yet. Re-check admission when membership changes and
   close the sessions of a removed person, as built here.
4. **§7.5, presence.** Set an explicit heartbeat or idle timeout for presence instead of iroh's
   defaults, which took 33 s to notice a killed peer; a device marked "off" should take seconds.
5. **§7.1, connections.** One connection per pair of devices: when both dial at once, keep the one
   dialled by the lower device id.
6. **§10, S1.** The LAN half is done (this report). Two machines on different networks, NAT
   traversal and the relay remain, and need the owner's permission to leave the LAN.
7. **§10, S3.** Plan for 5.8 MB per architecture (2.8 MB gzipped); the `dist` build was
   byte-identical on two machines, a good sign for reproducible packaging.
8. **§10, S1b** can count on a 0.5 ms round trip on the daemons' stream on this LAN and a session
   back 20 – 50 ms after a daemon restarts.

## Related

[[plans/people-projects-mesh.md]] · [[reports/mesh-s1-local.md]] · [[reports/mesh-s2-local.md]] ·
[[security-model.md]]
