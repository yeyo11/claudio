---
created_at: 2026-12-17T06:10:00Z
updated_at: 2026-12-20T12:00:00Z
tags:
    - report
    - spike
    - mesh
    - iroh
    - rust
    - servers
---
# Mesh spike S1b: my devices, forwarding over iroh

Spike S1b of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md) (§3.2, §7.5, §10,
§12 answer 4), run across the owner's two machines over the LAN, the only network the owner allowed
on 2026-12-17. It starts from the S1 LAN prototype ([mesh-s1-lan.md](mesh-s1-lan.md)): its keys,
device certificates and endpoint setup, without the operation log. Covered here: enrolling a device
over iroh, forwarding HTTP requests and an event stream from one Claudio core to the other through
the two daemons, and PC-Rati's daemon going off and coming back. Run on 2026-12-17 between 06:39
and 06:58 CET.

**Every number below was measured.** PC-Rati's load average was 0.15–2.8 during the runs, and
PC-Yeyo's 2.7–4.9, because other agents were working on it.

## Setup

- **Machines.** PC-Yeyo, 192.168.0.30, and PC-Rati, 192.168.0.28, as in
  [mesh-s1-lan.md](mesh-s1-lan.md#setup). Both machines ran Claudio 0.20.0 (API version 1). PC-Rati's
  core listens on loopback (`127.0.0.1:39227`) and on its LAN access port (`0.0.0.0:8791`, HTTPS
  with the `lan-tls` certificate).
- **Code.** `~/spikes/claudio-mesh-s1b` on both machines, outside the repository:
  - `src/model.rs` holds the keys and device certificates, taken from S1-lan.
  - `src/main.rs` is the daemon: enrolment, admission, heartbeat and presence, one connection per
    pair, the `probe` command, and 4 unit tests.
  - `src/http.rs` holds the forwarded requests and the local listener.
  - `claudio-mesh-spike-bench.py` is the latency and SSE client; `-summary.py` and `-restart.sh`
    are the restart driver and the summaries.
  - About 1,330 lines of Rust and 260 of Python and shell. The raw output of every run is in
    `results/` on PC-Yeyo.
- **Crates.** `iroh` 1.7.0 (`default-features = false`, `tls-ring`), `hyper` 1.13.1 and
  `hyper-util` 0.1.22 (HTTP/1.1 server on loopback, pooled client to the core), `tokio` 1.54.2,
  `postcard` 1.2.0, `ed25519-dalek` 3.0.0, `blake3` 1.8.9; 303 crates in the normal tree.
- **Built on each machine** with `cargo build --profile dist`, the S1-lan profile. `cargo test
  --release` ran 4 tests on both machines, and all passed:
  - admission: only certificates of my own person, for the key the handshake proved; it refuses an
    unenrolled device, a missing certificate, another key's certificate, another person's
    certificate and a tampered one;
  - the enrolment code is bound to both ids and their order;
  - the forwarded-path refusals;
  - the frame encoding.
- **Network rules held.** Each endpoint was built from `presets::Minimal` (no relay, no address
  lookup), with `clear_ip_transports()` and `bind_addr(<LAN ip>:47311)`. The local HTTP listener
  was bound to `127.0.0.1:47312`; the third key's probe used `192.168.0.30:47313`. `ss` showed
  exactly one UDP socket per daemon on the LAN address, and the listener on loopback only. Peers
  were dialled by id plus a direct address. No firewall, route, DNS or other system setting was
  touched, and nothing was blocked.
- **Shutdown.** An automatic shutdown (`s1b-autostop`, 2 h) was scheduled on both machines before
  the first listener started. Its pattern was `pkill -f
  'target/dist/claudio-mesh-spike|claudio-mesh-spike-bench'`, following S1-lan's finding that the
  bare `claudio-mesh-spike` matches the orchestration's own agents. Every unit and timer was stopped
  at the end: 0 processes, units or sockets on 4731x on either machine.
- **Daemons** ran as transient user units under `timeout 2h`. PC-Rati was reached only through the
  `rati` helper and `scp`/`rsync`.
- **Credentials.** Each daemon calls only its own core, with a credential read on its own machine.
  PC-Rati's daemon read `~/Escritorio/claudio-token.txt` there, and that token never left PC-Rati.
  PC-Yeyo's daemon took this chat's `CLAUDIO_API_TOKEN` from the environment of its unit.

### Identities

| Who | Where | How it was made |
| --- | --- | --- |
| Jose, person key | PC-Yeyo, `run/yeyo/person.json` | `person-new` |
| Device *PC-Yeyo* | PC-Yeyo, `192.168.0.30:47311` | key made there, certificate self-signed with the person key it holds (`self-enrol`) |
| Device *PC-Rati* | PC-Rati, `192.168.0.28:47311` | key made **on PC-Rati** (`device-keygen`); certificate signed by PC-Yeyo over the enrol ALPN after approval. No private key crossed the network, and no file was copied by hand |
| Mallory, another person, and her device | PC-Yeyo, `192.168.0.30:47313` | a valid certificate signed by her own person key, for the admission test |

## What was built

- **Two ALPNs on one endpoint.**
  - `claudio-mesh/enrol/0` is answered only by a device that holds the person key.
  - `claudio-mesh/device/0` is device to device. The dialler opens a control stream and shows its
    certificate first. The acceptor checks that the certificate is for the key the QUIC handshake
    proved, verifies it, and checks that it is signed by its own person. Only then does it answer
    with its own certificate. Otherwise it closes with code 1 and sends no application byte.
- **Enrolment.** The new device dials an enrolled device of the person, at an id and address that a
  QR code would carry, and sends its name. Both sides show the same six digits: BLAKE3 of the two
  endpoint ids the handshake proved, in order. When the person approves the code on the enrolled
  device (`POST /mesh/enrol/approve?code=`), that device signs the new certificate with the person
  key. It records the new device and its address in its device list, and hands back the certificate
  and its own over the same connection. The new device checks both, stores its certificate and dials
  at once.
- **Presence.**
  - The control stream carries a `Ping`/`Pong` every second, both ways, which gives the round trip
    and the clock offset.
  - A peer with no frame for 3 s is closed (code 3) and marked offline. The QUIC idle timeout is set
    to 3.5 s and the keep-alive to 1 s, instead of iroh's defaults, which took 33 s in S1-lan.
  - A graceful stop closes the endpoint, so peers see the close at once.
  - Each daemon redials every known device it has no connection to, every 500 ms.
- **One connection per pair.** When two connections to the same device exist, the one dialled by
  the lower device id is kept. A newer connection from the same dialler replaces the old one: a
  restarted peer whose old connection is not dead yet. This was recommendation 5 of S1-lan.
- **Forwarding.**
  - `GET http://127.0.0.1:47312/d/<device>/api/...` on the local daemon opens one bidirectional QUIC
    stream on the device connection and sends `Req {method, path, headers}`.
  - The target daemon checks the path with the gateway's rules. It refuses anything that is not
    `GET`, anything outside `/api/`, dot segments, `//`, backslashes, control characters, encoded
    slash, dot or NUL, and any path under `/api/servers` or `/api/server-links` (one hop).
  - The target then sends the request to its own core on loopback, with its own credential and an
    allowlist of request headers (`Accept`, `Last-Event-ID`). It answers `Head {status,
    content-type, cache-control, upstream time}`, then `Chunk {wall µs, bytes}` frames as the core
    writes them, then `End`.
  - The requester pipes the chunks to its HTTP client as they come. A device that is not connected
    is answered `503 device-offline` at once. When the local client leaves, the requester stops the
    stream; the target's next write fails and drops the request to the core.
- **What was not built.** Request bodies (`POST`/`PUT`), the terminal WebSocket, `API_VERSION`
  checks, revocation, and an actor in the core for "the person, through device X" (see what failed).

## Results

### Enrolling PC-Rati

| Step | What happened |
| --- | --- |
| PC-Rati starts with a fresh key and no certificate, and dials PC-Yeyo's device ALPN | refused, close code 1. PC-Rati sent 6 B (a `Hello` with no certificate) and received 0 application bytes. PC-Yeyo logged `refused: no certificate` |
| `GET /d/PC-Rati/api/meta` on PC-Yeyo before enrolment | `503 {"error":"device-offline"}` |
| PC-Rati dials the enrol ALPN | PC-Rati shows code **793357**, and PC-Yeyo lists a pending request from `41e70ec1…` named *PC-Rati* with the same code |
| The person approves 793357 on PC-Yeyo | PC-Yeyo signed the certificate in **79 µs** and recorded PC-Rati at `192.168.0.28:47311` (the address of the enrolling connection) |
| PC-Rati receives its certificate | it verified the certificate and its issuer, stored it, and dialled: QUIC connect 2.9 ms, admitted 3.9 ms, first session up **4.1 ms** after the certificate arrived |
| PC-Yeyo sees PC-Rati | online **4.0 ms** after the approval, on PC-Yeyo's clock |

### Admission: a third key learns nothing

Mallory's device dialled the device ALPN with her valid certificate, signed by her own person. She
dialled PC-Yeyo on the same machine, and PC-Rati across the LAN.

- The QUIC handshake completed: 2.99 ms and 2.90 ms.
- Both daemons closed the connection with code 1 after reading her 167 B `Hello`, logging `refused:
  certificate signed by another person`.
- Mallory received no application byte.
- A forwarded request she opened on a second stream, without waiting for an answer to her `Hello`,
  got nothing either: `closed by peer: refused (code 1)`.

### Forwarded requests: added latency

**The baseline.** Servers' HTTPS gateway was the reference §10 names. PC-Rati is paired on this hub
as `pc-rati` (`https://192.168.0.28:8791`, `servers.enabled` true), but the gateway is open only to
the person. This chat's token got `403 chat-forbidden` on `GET /servers` and on
`GET /servers/2b57bfed0850/api/meta`. The gateway was therefore **not measured**. PC-Rati's
address and pinned fingerprint were read from the hub's `servers.json` on disk, and no Servers
setting was changed.

The baseline is the gateway's network hop instead: a direct HTTPS request from PC-Yeyo to the same
address. It checks the certificate against the fingerprint the hub pinned (`CC:90:D6:…:CA:49`). The
gateway itself adds the hub's own Node hop on top of this. Unauthenticated `/api/meta` can be read
directly. `/api/chats` needs PC-Rati's token, which may not leave that machine, so it is compared
with the same request on PC-Rati's loopback.

The client was Python's `http.client`, with one persistent connection, 300 requests per row and
round, 10 ms apart.

| Route, PC-Yeyo → PC-Rati | Path | p50 (ms) | p90 (ms) | mean (ms) |
| --- | --- | --- | --- | --- |
| `/api/meta` (159 B) | direct LAN HTTPS, kept alive, ×2 | 0.903 / 0.790 | 1.047 / 0.978 | 0.900 / 0.796 |
| `/api/meta` | direct LAN HTTPS, **new TLS connection per request** (×100) | 8.977 | 10.889 | 9.348 |
| `/api/meta` | **through the two daemons over iroh**, ×2 | 1.351 / 1.277 | 1.592 / 1.501 | 1.350 / 1.333 |
| `/api/meta` | on PC-Rati, loopback, with its token, ×2 | 0.472 / 0.594 | 0.620 / 0.632 | 0.435 / 0.578 |
| `/api/chats?limit=20` (38,003 B, 12 chats) | **through the two daemons**, ×2 | 2.156 / 2.173 | 2.484 / 2.383 | 2.110 / 2.152 |
| `/api/chats?limit=20` | on PC-Rati, loopback, with its token, ×2 | 1.108 / 1.111 | 1.160 / 1.169 | 1.115 / 1.133 |
| `/api/chats?limit=20` | direct LAN HTTPS without a credential (`401`, 50 B), ×2 | 0.775 / 0.723 | 1.016 / 0.985 | 0.783 / 0.721 |

| Route, PC-Rati → PC-Yeyo (×300) | p50 (ms) | p90 (ms) | mean (ms) |
| --- | --- | --- | --- |
| `/api/meta`, direct LAN HTTPS, kept alive | 0.616 | 0.781 | 0.782 |
| `/api/meta`, through the two daemons | 0.969 | 1.183 | 1.166 |

- **Added latency against a direct HTTPS call on a kept-alive connection: +0.45 to +0.49 ms at the
  median** (PC-Yeyo → PC-Rati), and +0.35 ms the other way.
- **Against a call that opens its TLS connection: 7.6 ms less.** The iroh connection is always up,
  while a new TLS connection to the LAN port costs about 8 ms.
- **Inside a forwarded `/api/meta`**, the target's request to its core took a median of
  0.458 / 0.419 ms to its headers. From opening the stream to the `Head` frame took 1.016 /
  0.968 ms on the requester.
- **The 38 KB page** costs 1.05–1.06 ms more forwarded than on PC-Rati's loopback, against 0.68–0.88
  ms for the 159 B one.
- **Heartbeat round trip** on the control stream: 0.36–0.78 ms (the last 20 samples), and the clock
  offset was 0.1–0.2 ms.
- **Outliers.** The worst was one 22.0 ms request in 600 forwarded `/api/meta`; the direct path's
  worst was 22.8 ms, one in 300, PC-Rati → PC-Yeyo.
- **A device that is off** was answered `503 device-offline` in a median of 0.249 ms (50 requests,
  max 0.377).

### Forwarded event stream

PC-Rati was idle during the runs: its `/api/events` carried `stream.hello` on open and the `: ping`
comment every 15 s, nothing else. A 90 s subscription on both sides saw 1 event and 6 comments each.
The stream delay was therefore measured three ways.

- **Per chunk, daemon to daemon.** The time from PC-Rati's daemon reading a chunk from its core to
  PC-Yeyo's daemon reading it off the stream, corrected by the heartbeat's clock offset. On the idle
  stream (80 chunks: hellos and pings): **median 0.295 ms**, min 0.240, max 0.330.
- **Open to `stream.hello`**, on one clock, 40 opens each. Through the daemons, from PC-Yeyo:
  **median 3.12 ms** (2.54–3.87). Directly on PC-Rati's loopback: **1.38 ms** (1.25–1.68). The
  difference covers the local TCP connection to the daemon, a new QUIC stream, and the target's
  request to its core.
- **A burst.** One chat's stream (`/chats/21048cb2…/stream`, replaying 5,000 events and 4,795,070 B
  of data), 3 runs each:

  | | Open → first event | Open → last event |
  | --- | --- | --- |
  | Through the daemons, from PC-Yeyo | 19.6 – 25.1 ms | 249 – 325 ms |
  | On PC-Rati's loopback | 18.2 – 22.0 ms | 110 – 148 ms |

  During the burst the per-chunk delay rose to a median of 11.2 ms (p90 13.8, max 14.9, 73 chunks):
  queueing behind the 32-chunk channel and QUIC's stream window, while the Python client on the
  slower PC-Yeyo parsed 5,000 events. The client's share was not separated out.
- **`Last-Event-ID` passes through and is honoured.** Through the daemons, `Last-Event-ID: 4990`
  replayed 2,917 events (4991–7907) instead of 5,000.

### PC-Rati's daemon off, then on again

`claudio-mesh-spike-restart.sh` kept two streams open on PC-Yeyo through its daemon: `/api/events`,
and the chat stream above. Both were read by a client that reconnects every 250 ms with
`Last-Event-ID`, the way an EventSource does. The script then did the following on PC-Rati:

1. a graceful stop (`systemctl stop`, SIGTERM);
2. a start 10 s later;
3. a `SIGKILL` 15 s after that;
4. a start 10 s later.

Each step was marked with PC-Rati's wall clock, which is corrected by the measured offset (+0.19 ms).
There were three runs. In run 1 the first restart did not happen: the stopped unit was left
*failed* (exit 143, `timeout`'s), and the script then did a `reset-failed` before every start. Every
cell below is a run.

| Step | Seen on PC-Yeyo | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- | --- |
| Graceful stop | PC-Rati offline | 3.91 ms | 4.14 ms | 4.36 ms |
| | both forwarded streams ended | 4.06 ms | 4.26 ms | 4.57 ms |
| | requests while off | 40 × `503`, answered at once | 40 × `503` | 40 × `503` |
| Start | PC-Rati online, from the start command | (not started) | 34.58 ms | 39.06 ms |
| | `/api/events` reopened, `stream.hello` received | | 278.3 ms | 271.1 ms |
| | chat stream reopened with `Last-Event-ID: 7907` | | 278.7 ms, 0 events replayed | 270.9 ms, 0 replayed |
| `SIGKILL` | PC-Rati offline (`heartbeat lost`) | (not running) | **3,263 ms** | **3,792 ms** |
| | requests while off | 41 × `503` | 25 × `503` | 25 × `503` |
| Start | PC-Rati online | 34.95 ms | 33.07 ms | 29.19 ms |
| | `stream.hello` received | 85.2 ms | 53.9 ms | 56.5 ms |
| | chat stream reopened | 85.7 ms, 0 replayed | 61.3 ms, 0 replayed | 56.2 ms, 0 replayed |

- **The chat stream across all three runs:** exactly the 5,000 events of the first replay, with 0
  duplicate ids and 0 replayed on any of the 5 resumes.
- **From the daemon's own process start** (its log, 5 starts):
  - endpoint bound at 8.1–8.4 ms;
  - QUIC connection to PC-Yeyo 2.6–3.2 ms;
  - admitted 3.3–4.2 ms after dialling;
  - online at 11.8–12.9 ms.

  The other ~20 ms of "online from the start command" is `systemd-run` launching the unit.
- **Reopening the streams** took 54–278 ms after the start. That is the client's own back-off: it
  was waiting out its 250 ms retry after a `503`. A browser's EventSource would wait the `retry:
  3000` the core sends.
- **The kill.** It was detected 3.26–3.79 s after the kill, by the heartbeat (3 s without a frame,
  checked on each 1 s tick), against 33 s with iroh's defaults in S1-lan. A graceful stop took 4 ms.
- **Redials while PC-Rati was off** timed out after 5 s each (16 in all). After each start PC-Rati
  dialled first. Five times, PC-Yeyo's redial in flight connected just after PC-Rati's and was closed
  with code 2 `duplicate`, so one connection per pair remained every time.

### Size and memory

- **Binary.** 5,798,512 B (2,754,913 B with `gzip -9`). The builds on the two machines were
  byte-identical (SHA-256 `f4c27b21…`). It is 41 KB smaller than S1-lan's, which carried the
  operation log: hyper's HTTP/1.1 server and client cost less than the store did.
- **RSS.**
  - PC-Yeyo's daemon: 14.8 MiB (VmHWM 14.8 MiB) after every run above, having relayed about 38,000
    stream events and 1,300 requests.
  - PC-Rati's daemon: 10.4 MiB, one minute after its last restart.

## What was proved

- **A device enrols over iroh with nothing copied by hand.** The new device's key is made where it
  lives. Both screens show one six-digit code bound to the two ids, and one approval on a device that
  holds the person key signs the certificate in 79 µs. The new device is online 4 ms later. Before
  approval it is refused with zero application bytes, and its requests answer `device-offline`.
- **A page of one core is served through another's daemon over an admitted iroh connection.** One
  stream per request, the target's own credential and path rules, and no listener of the core on the
  LAN involved. On this LAN that costs **+0.35 to +0.49 ms at the median** against a direct HTTPS
  call on a kept-alive connection, and saves 7.6 ms against one that opens its TLS connection.
- **An event stream is forwarded as the core writes it.** The daemon-to-daemon hop adds 0.30 ms per
  chunk when idle, opening adds 1.7 ms against the target's loopback, and `Last-Event-ID` passes
  through.
- **Presence works with explicit settings.** A graceful stop is seen in **4 ms**, a killed daemon in
  **3.3–3.8 s** (S1-lan: 33 s), and a device that is off is answered `503` in 0.25 ms, never waited
  on. A restarted daemon is online 12–13 ms after its process starts, and the streams resume with
  `Last-Event-ID` with no loss and no duplicate.
- **One connection per pair**, with the lower dialler id winning, held through every restart.
- **A key of another person** completes the handshake but gets no application byte, not even on a
  second stream opened before admission.

## What failed or is weak

- **The Servers gateway could not be measured.** It is open only to the person, and this agent holds
  a chat token (`403 chat-forbidden`). The comparison is against the gateway's network hop (direct
  HTTPS to the pinned address), which is a lower bound for the gateway. Measuring the gateway itself
  needs the owner's credential, or a run from the owner's browser.
- **The forwarded request acts as whatever credential the target daemon holds.**
  - On PC-Rati that was the owner's token, so anything that reaches PC-Yeyo's loopback listener
    could read PC-Rati as its owner.
  - The listener had no authentication of its own: in the spike, any local process could use it.
  - The plan's "the target's own authorisation still decides (a request is the person, through
    device X)" needs an actor in the core for it, and a channel from daemon to core that is not a
    bearer token.
- **A burst is twice as slow forwarded:** 5,000 events took 249–325 ms against 110–148 ms locally,
  and the per-chunk delay grew to 11 ms. This was not tuned: the channel holds 32 chunks, QUIC's
  stream window was left at its default, and each chunk is a separate frame. The Python client's
  share on the slower machine was not separated out.
- **The first restart failed in run 1.** It was an orchestration slip, not a daemon fault: a
  transient unit stopped under `timeout` stays *failed* (exit 143) and must be reset before its name
  can be used again. A shipped daemon run by the core has no such unit.
- **Who can ask to be enrolled.** Anyone who can reach the enrol ALPN can create a pending request:
  the spike has no rate limit and no cap on pending requests. The code protects only a person who
  compares it on both screens, and it is 6 digits (about 20 bits).
- **A refused dialler still completes the QUIC handshake**, so it learns that the endpoint id it
  dialled answers at that address. This is unchanged from S1-lan.
- **Clocks.** Per-chunk delays rest on a clock offset estimated from round trips (0.1–0.2 ms here).
  On a slower or asymmetric link the error grows with the round trip.
- **Not covered:**
  - request bodies, uploads and the terminal WebSocket;
  - `API_VERSION` skew between devices;
  - revocation of a device;
  - more than two devices, and the phone as a browser entry point;
  - two machines on different networks, NAT traversal and relays (not allowed in these runs), and
    IPv6;
  - a restart of the target's **core** (only its daemon restarted): there the core's in-memory
    buffer is gone, and the stream should get `stream.resync`.

## What the plan should change

1. **§7.5, Access: write down the actor.**
   - A forwarded request must reach the target core as "person P through device D", a `device:<id>`
     actor that the core's authorisation and audit know (as `server:<tokenId>` is today).
   - It should come over the daemon's local socket, never with the owner's bearer token. Today the
     daemon would hold a credential worth the whole account.
   - The entry device's side must sit behind the entry core's own sign-in: the forwarding listener
     is the core's route, not a port of the daemon.
2. **§7.5, Access: record the cost.** On a LAN, forwarding over the daemons' connection costs about
   0.4 ms at the median over a direct kept-alive HTTPS call, and saves about 8 ms of TLS setup over a
   cold one. "Served through the entry device's core" is therefore not a latency concern on a LAN;
   the relay path still is, and is unmeasured.
3. **§7.5, presence: write the numbers.**
   - Heartbeat every 1 s on the device connection, offline after 3 s without a frame, and a QUIC idle
     timeout just above that with keep-alive at the heartbeat.
   - A graceful stop is seen in milliseconds and a lost device in 3–4 s.
   - A device that is off is answered at once (`device-offline`), never waited on.
4. **§7.5, streams.** The forwarded stream ends when the device goes, and resuming is the client's
   job with `Last-Event-ID`, which passes through intact. Say what the entry core does in between:
   - either let the browser reconnect, at the `retry: 3000` the core already sends;
   - or hold the browser's stream open and re-subscribe itself when the device is back, so a restart
     of the other daemon is invisible.

   Either way, the target core's own restart still ends in `stream.resync`.
5. **§7.5, bursts.** Size the per-request channel and QUIC's stream window for replays, and
   consider coalescing small chunks into one frame. A 5,000-event replay took twice as long as on
   loopback.
6. **§3.2, enrolling.**
   - The enrol ALPN with a six-digit code bound to both endpoint ids works. The QR code must carry
     the enrolled device's id and an address (with relays off, nothing else finds it).
   - Add a rate limit and a cap on pending requests on the enrolling device.
   - Show the code on both screens and require the person to confirm it, not just to press
     *Approve*.
   - The approving device records the new device's address from the enrolling connection, and the
     device list should carry it to the person's other devices.
7. **§7.1, connections.** Adopt S1-lan's recommendation 5 as built here: keep the connection dialled
   by the lower device id, and let a newer connection from the same dialler replace an old one that
   is not dead yet. This was exercised across 5 restarts.
8. **§10, S1b.** The LAN half is done (this report). Three things remain:
   - the gateway comparison with the owner's credential;
   - request bodies and the terminal socket;
   - a target core restart, and the same runs across networks through a relay, which need the
     owner's permission to leave the LAN.

## Related

[[plans/people-projects-mesh.md]] · [[reports/mesh-s1-lan.md]] · [[reports/mesh-s1-local.md]] ·
[[decisions/remove-servers.md]] · [[security-model.md]]
