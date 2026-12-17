---
created_at: 2026-12-17T08:00:00Z
updated_at: 2026-12-17T12:00:00Z
tags:
    - mesh
    - peer-to-peer
    - iroh
    - rust
    - security
    - feature
---
# claudio-mesh, the mesh daemon (phase 1: a person and their devices)

`claudio-mesh` is the Rust daemon of the
[people, machines and shared projects plan](plans/people-projects-mesh.md) (§7.1). Phase 1 gives it a
person's identity and devices: an Ed25519 person key, a key per device, device certificates, a
signed device list (enrol, rename, revoke), enrolment of a new device by code over iroh, recovery of
the person key, and presence between the person's devices. There are no shared projects yet: no op
log, git refs or age encryption (phase 3).

The core talks to it only through JSON-RPC 2.0 on a Unix socket, through its client and supervisor
in `packages/core/src/mesh/` ([The core side](#the-core-side)). Nothing in `Core`, the routes, the
shared types or the web uses them yet. It is not built by CI or packaged yet: that waits for the CI
freeze to lift (plan §14, spike S3).

- Code: `crates/claudio-mesh/` (its own `Cargo.toml` and `Cargo.lock`, edition 2024, no workspace
  at the repository root). `iroh` 1.7 with only `tls-ring`, `tokio`, `postcard`, `serde_json`,
  `blake3`, `argon2`, `chacha20poly1305`; 367 crates in the lock file.
- Checks: `cargo test` and `cargo clippy --all-targets -- -D warnings` in that directory.

## Running it

```text
claudio-mesh --socket <path> --data-dir <dir>
  [--bind <ip:port>]...       bind these addresses instead of every interface
  [--port <port>]             the UDP port on every interface (default: last one, else any)
  [--relay n0|off|<url,...>]  relays for devices on other networks (default: n0)
  [--heartbeat-ms <ms>]       default 1000
  [--offline-ms <ms>]         default 3000
  [--exit-with-stdin]         stop when stdin closes (the parent is gone)
```

- **Every interface from the first start** (the owner's answer to §12 question 1). Without
  `--bind`, the endpoint binds `0.0.0.0` and `[::]` (IPv6 optional) on one port. The port is kept in
  the state file and bound again at the next start, so the addresses other devices hold stay good;
  if it is taken, any free port is used.
- **Relays.** `n0` (the default) uses n0's public relays for devices that are not on the same
  network; `off` disables them; a comma-separated list sets custom relays. Tests run with `off` on
  loopback.
- **No address lookup.** The daemon does not publish to n0's DNS (pkarr). Devices find each other
  through the addresses and relay URL each one announces to the others (below).
- `SIGTERM` or `SIGINT` stops it gracefully: every peer sees the close at once. The socket file is
  removed on exit and a stale one is replaced at start.

## Identity

| Object | What it is |
| --- | --- |
| Person key | Ed25519. Created by `identity.createPerson` on the first device. Held only by devices enrolled *with* it. |
| Device key | Ed25519, made on the device itself; it is also the iroh endpoint key, so the QUIC handshake proves it. |
| Device certificate | `{v, person, device, deviceName, issuedMs, sig}`, signed by the person key. |
| Device list | Entries signed by the person key: `person {name}`, `enrol {cert, holdsPersonKey}`, `rename {device, name}`, `revoke {device, reason}`. |

Every signature covers a version byte, a domain string (`claudio-mesh/device-cert`,
`claudio-mesh/device-list-entry`, …) and the postcard encoding of the signed fields, so a signature
made for one kind of object cannot be replayed as another.

### The device list is an append-only chain with an order-free state

Each entry names the heads it saw (`prev`) and is identified by the BLAKE3 hash of its encoding, so
the entries form a hash-linked chain that only grows. Two devices holding the person key may append
at the same time; the chain then has two heads until the next entry joins them. The state is a
function of the **set** of entries, never of the order they arrived in, so every device holding the
same entries shows the same list:

- a device is enrolled by an `enrol` entry carrying its certificate;
- a rename is last-writer-wins on `(atMs, entry hash)`;
- **a revocation is final**: no later entry brings the device back, and a device revoked before its
  enrolment arrived stays revoked.

An entry is accepted only if the person key signed it, its certificate (if any) is the person's, and
its parents are known; a list holds at most 4,096 entries. The plan's fork rule for membership
("the lower entry hash wins", §7.6b) is not needed here: none of these changes conflict in a way
that the set union cannot settle.

### Keys never touch the disk

The daemon writes `state.json` in `--data-dir` (mode 0600 in a 0700 directory): the device id, its
certificate, the device list, the address book and the port. **No secret key is ever written**; a
test scans the data directory for them. The core's vault keeps the keys:

- every call that creates key material answers with `keys: {deviceKey, personKey}` (hex), and the
  daemon also emits an `identity.keys` event whenever they change (an enrolment that hands over the
  person key, for example);
- at each start the core calls `identity.load {deviceKey, personKey?}`. Until then the state is
  `locked` and `identity.status` names the device id, so the core knows which vault entry to read.
  A key that does not match the stored state is refused (`state-mismatch`).

## Enrolment over iroh

On its own ALPN, `claudio-mesh/enrol/1`, answered only by an enrolled device that holds the person
key:

1. The enrolled device shows its **QR payload** (`identity.status.qr`):
   `claudio-mesh:v1:<device id hex>;a=<ip:port>;…;r=<relay url>`, a string the UI will render.
2. The new device calls `devices.enrolStart {qr, deviceName}`. It makes its device key locally
   (returned in `keys`), dials the device the payload names and sends its name. Both sides compute
   the **six-digit code**: BLAKE3 of the two endpoint ids the handshake proved, in order, so a third
   party in the middle cannot show the same code.
3. The approving device lists the request (`enrol.request` event, `devices.enrolPending`).
4. The person **types or confirms the code the new device shows** on the approving device:
   `devices.enrolApprove {code}`. A code that matches no request is refused (`no-such-request`);
   pressing a button is not enough. Only then is the certificate signed. `devices.enrolDeny` refuses
   it.
5. The approving device appends the `enrol` entry, records the address the request came from, and
   hands back the certificate, its own certificate, the whole device list and, if asked
   (`withPersonKey: true`), the person key. The new device checks all of it, stores it and dials at
   once; the list and the address reach the person's other devices over their sessions.

**Limits on the approving side**: 10 requests a minute overall, 3 a minute from one source address,
at most 4 pending, each dropped after 10 minutes or when the new device leaves. A device without the
person key closes every enrolment connection without a byte.

**Where the QR code points.** The new device reads the enrolled device's code and dials it, the
direction spike S1b tested. Plan §7.6c says the code carries the *new* device's id and address; any
device's status carries its own `qr`, so a reverse flow (the approving device dials the new one)
can be added without changing the format, but it is not built.

## Revocation

`devices.revoke {device, reason?}` on a device holding the person key appends a `revoke` entry and
sends it to every connected device. Each device that learns it:

- closes its live session with the revoked device at once (close code 4) and marks it offline;
- refuses it from then on at admission, whatever certificate it shows;
- leaves it out of `presence.list` and stops dialling it.

The revoked device receives the entry before its session closes, so its own state becomes
`revoked` (`identity.revoked` event) and it stops dialling. A device that comes back with an old
state that does not know it was revoked is refused by every device that does (`presence.refused`
event). A device does not revoke itself.

**Limit:** a revoked device that held the person key still holds it and could sign. Revocation
protects against a lost device without the person key; a lost person key means a new person (plan
§3.2), as before.

## Recovery

**(a) The recovery file.** `identity.exportRecoveryFile {passphrase}` returns a JSON document; the
core lets the person save it. `identity.recoverFromFile {file, passphrase, deviceName}` on a new
device restores the person key, the device list and the address book of export time, makes a new
device key and issues the device its certificate. Opening a file takes about 0.2 s.

- **Argon2id** (RFC 9106's second recommended option: 64 MiB, 3 passes, one lane) derives the key
  from the passphrase and a random 16-byte salt; **XChaCha20-Poly1305** with a random 24-byte nonce
  seals the person key, the device list and the address book.
- The header (format, person id and name, KDF parameters, salt, cipher) is the AEAD's associated
  data: a header edited by hand makes opening fail. It stays readable, so a person sees whose key a
  file holds without the passphrase.
- A passphrase has at least 12 characters. A file that asks for more than 1 GiB, 16 passes or 8
  lanes is refused before any work.
- **Why not age's scrypt recipient.** age is the plan's choice for encrypting operations to the
  members' X25519 keys (§7.4, §12 question 2), not for passwords. Its scrypt stanza fixes r = 8 and
  p = 1 and its readers cap the work factor, while Argon2id lets us set the memory cost, the
  dimension that hurts GPU and ASIC guessing. Two small RustCrypto crates do it; the age crate would
  bring in more than the daemon otherwise carries until phase 3.

**(b) Another device that holds the person key.** Enrolment with `withPersonKey: true` hands the
person key to the new device over the enrol connection, after the person confirmed the code.
`replaces: <device id>` revokes a lost device in the same step: its replacement is signed and the
lost one revoked by one approval. The test enrols B with the person key, loses A, enrols C through B
replacing A, and has C enrol D.

## Transport and presence

- **ALPNs**: `claudio-mesh/device/1` between a person's devices and `claudio-mesh/enrol/1` for
  enrolment. Frames are a 4-byte length and postcard, at most 4 MiB.
- **Admission before disclosure.** The dialler opens a control stream and shows its certificate
  first. The acceptor checks that it is for the key the handshake proved, that the person key signed
  it, that it is its own person's and that the device is not revoked; only then does it answer with
  its own certificate. Otherwise it closes with code 1 and no application byte; a frame slipped onto
  a second stream gets nothing either. A dialler only dials ids of its own device list, whose key
  the handshake proves. As spike S1 found, a refused peer still learns that a known id answers at an
  address.
- **The session** carries the device list (whole on admission, then each new entry), address hints
  (each device's own addresses and relay, and the book of the others'), and the heartbeat.
- **One connection per pair**: the connection dialled by the lower device id wins, and a newer one
  from the same dialler replaces the old (a restarted peer whose old connection is not dead yet).
- **Heartbeat**: a ping every 1 s each way; no frame for 3 s closes the session (code 3) and marks
  the device offline. The QUIC keep-alive is 1 s and the idle timeout 3.5 s.
- **Redial**: every known device without a session is dialled, with a backoff from 0.5 s to 8 s.
- **`device-offline` at once**: `presence.ping` to a device without a session answers the error
  immediately, never waits.

Close codes: 0 shutdown, 1 refused, 2 duplicate, 3 heartbeat lost, 4 revoked, 5 rate limited,
6 enrolled.

## The JSON-RPC API

One JSON object per line on the socket (mode 0600). Application errors use code `-32000` with a
stable `data.reason`; bad parameters use `-32602` (`bad-params`).

| Method | Params | Result |
| --- | --- | --- |
| `identity.status` | — | `state` (`new`, `locked`, `unenrolled`, `enrolling`, `enrolled`, `revoked`), `deviceId`, `deviceName`, `person`, `personName`, `holdsPersonKey`, `addrs`, `relay`, `qr`, `enrol {state, code?, target?, reason?}` |
| `identity.load` | `deviceKey`, `personKey?`, `deviceName?` | status |
| `identity.createPerson` | `personName`, `deviceName` | status + `keys` |
| `identity.recoverFromFile` | `file`, `passphrase`, `deviceName` | status + `keys` |
| `identity.exportRecoveryFile` | `passphrase` | `{file}` |
| `devices.list` | — | `{person, personName, devices: [{device, name, enrolledMs, holdsPersonKey, revoked, self, online}]}` |
| `devices.enrolStart` | `qr`, `deviceName` | `{code, deviceId, target, keys?}` |
| `devices.enrolPending` | — | `{requests: [{code, device, name, address, atMs, expiresMs}]}` |
| `devices.enrolApprove` | `code`, `withPersonKey?`, `replaces?` | `{device, name}` |
| `devices.enrolDeny` | `code` | `{}` |
| `devices.revoke` | `device`, `reason?` | `{}` |
| `devices.rename` | `device`, `name` | `{}` |
| `presence.list` | — | `{devices: [{device, name, online, sinceMs, lastSeenMs, rttMs, addrs}]}` |
| `presence.ping` | `device` | `{rttMs}` or `device-offline` |
| `events.subscribe` | — | `{}`, then notifications on that connection |

Error reasons: `bad-params`, `bad-state`, `locked`, `state-mismatch`, `not-enrolled`,
`no-person-key`, `no-such-request`, `no-such-device`, `device-offline`, `wrong-passphrase`,
`bad-file`, `enrol-unreachable`, `enrol-failed`, `bind-failed`.

Events (notifications whose method is the event's name): `identity.keys {deviceKey, personKey}`,
`identity.revoked`, `devices.changed`, `enrol.request {code, device, name, address, expiresMs}`,
`enrol.resolved {code, device, name, outcome}`, `enrol.completed {person, personName, device,
holdsPersonKey}`, `enrol.failed {reason}`, `presence.online {device, name}`,
`presence.offline {device, name, reason}`, `presence.refused {device, reason}`, and
`events.lagged {missed}` when a subscriber fell behind (re-read the lists).

`identity.keys` carries secrets: only the core may hold the socket. `devices.enrolStart`,
`devices.enrolPending`, `devices.enrolDeny`, `presence.ping` and the `replaces` option are this
build's additions to the list the task named; the core needs them to show a request, refuse one,
check a device now and replace a lost one.

## The core side

`packages/core/src/mesh/` runs the daemon and is the only code that talks to it. It is not wired
into `Core` yet: the task that adds the routes builds a `MeshService`, starts it and stops it in
`Core.shutdown`.

| File | What it holds |
| --- | --- |
| `protocol.ts` | The methods, results, events and error reasons above, as types; `MeshError {reason, code}` |
| `client.ts` | `MeshRpcClient`: one connection for calls and events, redialled with a backoff |
| `supervisor.ts` | `MeshSupervisor`: finds the binary, runs it, restarts it, stops it |
| `service.ts` | `MeshService`: the vault, the state the routes read, and the calls they make |

### The client

- One JSON object per line. Every connection sends `events.subscribe` first and counts as connected
  only once it answered, so no event of a connection is missed between a call and its subscription.
- Calls carry numeric ids; answers may come in any order. A call fails with a `MeshError` whose
  `reason` is the daemon's `data.reason` (`bad-params` for `-32602`, `rpc` for any other error
  without a reason), `timeout` after 30 s, or `disconnected` at once when no connection is up or when
  it drops with the call in flight. Nothing is queued for a later connection: the caller sees the
  daemon is not there.
- While started, a dropped connection is dialled again: 50 ms doubling to 2 s. A daemon restarted
  on the same socket is picked up the same way.
- Events the protocol does not name are dropped; `notify` sends a request without an id.

### The supervisor

- **The binary** is the path a setting names (`binPath`, for the routes' task to wire) or
  `CLAUDIO_MESH_BIN`. When neither names an executable file, `start` answers `unavailable:
  no-binary` and nothing is spawned; the next `start` looks again, so a binary installed later is
  found.
- **It runs** `claudio-mesh --socket <path> --data-dir <dir> --exit-with-stdin [args]` with only
  `PATH` and `HOME` from the server's environment. stdin stays open and unread, so a core that dies
  without a word takes the daemon with it. The socket is `<data dir>/mesh.sock`, or
  `claudio-mesh-<hash>.sock` in the temp directory when that path is longer than 100 bytes (a Unix
  socket path holds 104 to 108). The daemon's stderr goes to the log, line by line.
- **Ready** means the socket answered `events.subscribe`. A daemon that has not within 10 s is
  killed and counts as dead.
- **Restarts**: a daemon that exits unasked is started again after 0.5 s, doubling to 30 s. Five
  restarts within a minute give it up as `unavailable: kept-dying` (the shape of the Collaborators
  host).
- **Stop**: stdin closed and SIGTERM, SIGKILL after 3 s, and `stop` waits for the exit. The daemon
  removes its socket.

### The service and the vault

The keys live in the vault (`secrets.json`, entry `claudio-mesh`: `deviceKey` and `personKey`,
hex) and nowhere else:

- **Only a sealed vault.** When the vault writes plain values (an install without
  `CLAUDIO_SECRET_KEY` or a key file), `start` answers `unavailable: vault-unsealed` and starts
  nothing: the keys would sit on disk in clear. The desktop app and the Docker image have a key.
- **Saved before the answer.** `createPerson`, `recoverFromFile` and `enrolStart` write the `keys`
  of their result to the vault before they return, and an `identity.keys` event (an enrolment that
  handed over the person key) is written as it arrives. The daemon always reports both keys, so the
  entry is replaced whole; writes are chained, and an unchanged pair is not written again.
- **Never passed on.** Results reach callers without `keys`, and `identity.keys` is not among the
  events the service emits.
- **Handed back at every connection.** The service reads `identity.status`; when the state is
  `locked` (or `new` while the vault holds keys: the daemon's state file was lost), it calls
  `identity.load` with the vault's keys and the host name as the device name. Only then does the
  mesh read `running`, so no call races the load. A `locked` daemon whose keys the vault lacks, or
  refused them (`state-mismatch`), reads `keysMissing` with the refusal in `loadError`: the device
  can only be recovered or start over.

`MeshService.status` is `{availability, unavailable, identity, keysMissing, loadError}`, where
`availability` is `stopped`, `starting` (also while a restart or a redial runs), `running` or
`unavailable`, and `identity` the last `identity.status`. The service re-reads it after
`identity.revoked`, `enrol.completed`, `enrol.failed` and `devices.changed`.

| Method | Daemon call |
| --- | --- |
| `start()`, `stop()`, `ready(timeoutMs)`, `on(listener)` | — |
| `identity()` | `identity.status` |
| `createPerson(personName, deviceName)` | `identity.createPerson` |
| `exportRecoveryFile(passphrase)` → the file's text | `identity.exportRecoveryFile` |
| `recoverFromFile(file, passphrase, deviceName)` | `identity.recoverFromFile` |
| `devices()` | `devices.list` |
| `enrolStart(qr, deviceName)` → `{code, deviceId, target}` | `devices.enrolStart` |
| `enrolPending()`, `enrolApprove(code, {withPersonKey?, replaces?})`, `enrolDeny(code)` | `devices.enrol*` |
| `revoke(device, reason?)`, `rename(device, name)` | `devices.revoke`, `devices.rename` |
| `presence()`, `ping(device)` | `presence.list`, `presence.ping` |

A call while the mesh is `stopped` or `unavailable` fails with reason `unavailable`.
`on(listener)` receives the daemon's events (all but `identity.keys`) and `{event: 'status'}` on
every change of the status.

### Tests

- `packages/core/test/mesh-client.test.ts`: the client against a fake socket server: results and
  error reasons, notifications, events split across writes, answers out of order, timeouts, and a
  connection dropped and a server gone and back.
- `packages/core/test/mesh-service.test.ts`: the supervisor and the service over a fake daemon (a
  Node script written at run time): no binary, an unsealed vault, keys sealed on disk and absent
  from results and events, a `SIGKILL`ed daemon restarted and handed its keys, a stop that ends the
  process and its socket, keys missing or refused, and a daemon given up as `kept-dying`.
- `packages/core/test/mesh-daemon.test.ts`: the real daemon, built with `cargo build` when cargo is
  on the `PATH` (or taken from `CLAUDIO_MESH_BIN`), skipped otherwise. Three services on loopback
  with relays off: a person created on A and its recovery file exported, B enrolled by the code,
  both online, B's core restarted and B back online from its vault, and C recovered from the file
  (after a wrong passphrase is refused). About 1.5 s with the daemon already built; a cold debug
  build took 3 min 42 s on PC-Yeyo.

## Tests and measurements

20 unit tests (certificates, the device list's convergence and refusals, the recovery file, the
code, the QR payload, the limiter, the state file, frames) and 8 integration tests that start real
daemons on loopback with relays off and drive them through the socket: enrolment of two devices,
presence through stops, kills and restarts, revocation with three devices, admission against
another person's device and a stolen certificate, recovery from the file, recovery by another
device, the enrolment limits, and the default bind.

Measured on 2026-12-17 on PC-Yeyo (debug build, loopback, `cargo test -- --test-threads=1`):

| What | Time |
| --- | --- |
| Enrolment, from `enrolStart` to the certificate stored (the approval is immediate in the test) | 35 ms |
| First session after the certificate arrived | 4.4 ms |
| Three devices fully connected, from the third's `enrolStart` (B and C learn each other through A) | 87 ms |
| A graceful stop seen by the peer | 1.4–1.8 ms |
| A killed daemon seen offline | 3.0–3.3 s |
| `device-offline` answered | 0.2 ms |
| A restarted daemon back online, from `identity.load` | 31–43 ms |
| A revoked device's session closed, on the signer / on a third device | 0.9 ms / 1.7 ms |
| Recovery file export / open (Argon2id 64 MiB, dependencies optimised) | 0.20 s / 0.21–0.28 s |
| A device recovered from the file reaching another device | 0.24 s after the call |

- **Binary**: 5,962,128 bytes (5.7 MiB) stripped with the `dist` profile (fat LTO, one codegen
  unit, `panic = "abort"`, `opt-level = "s"`), 2,827,533 bytes gzipped, on linux x86-64. The plan's
  budget was 5.8 MB per architecture (§7.6c).
- **Build**: `cargo build --profile dist` from a warm registry took 2 min 25 s.
- **Memory**: 20.4 MiB resident for a debug daemon with one session; the release figure is not
  measured yet.
- **Test run**: the 8 integration tests take about 5.3 s in parallel and 15.5 s one at a time.

## Not done yet

- Wiring `MeshService` into `Core` (the setting for the binary's path, the start, the stop in the
  shutdown) and its routes; the *Me* page and the enrolment screens (they wait for their design
  round), and §7.6's profile questions at enrolment.
- CI and packaging (S3): cross-compiling and shipping the binary in the .deb, AppImage, Docker
  image and Electron.
- Runs across networks: relays and NAT traversal are configured but only tested with relays off on
  loopback; a device on another network is reached only through the relay URL it announced.
- Cancelling a waiting `enrolStart` (it ends when the request expires or is denied).

## Related

[[plans/people-projects-mesh.md]] · [[reports/mesh-s1-lan.md]] · [[reports/mesh-s1b.md]] ·
[[security-model.md]] · [[collaborators.md]]
