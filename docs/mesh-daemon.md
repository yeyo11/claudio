---
created_at: 2026-12-17T08:00:00Z
updated_at: 2026-12-17T22:30:00Z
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
the person key, presence between the person's devices, and the person's profile (§7.6: the
configuration of their Claude accounts, as signed and sealed operations between their devices,
[mesh-profile.md](mesh-profile.md)). There are no shared projects yet: no project op log, git refs or
age encryption (phase 3).

The core talks to it only through JSON-RPC 2.0 on a Unix socket, through its client and supervisor
in `packages/core/src/mesh/` ([The core side](#the-core-side)). Nothing in `Core`, the routes, the
shared types or the web uses them yet. CI builds and checks it, and the .deb, the AppImage, the
image and the server bundle carry it ([Packaging and CI](#packaging-and-ci), spike S3).

- Code: `crates/claudio-mesh/` (its own `Cargo.toml` and `Cargo.lock`, edition 2024, no workspace
  at the repository root). `iroh` 1.7 with only `tls-ring`, `tokio`, `postcard`, `serde_json`,
  `blake3`, `argon2`, `chacha20poly1305`, and `subtle`, `zeroize` and `libc`, which iroh and the
  RustCrypto crates already pulled in; 367 crates in the lock file.
- Checks: `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` and `cargo test
  --locked` in that directory, which is what CI's `mesh` job runs.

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
- **The socket** must be in a directory of the daemon's user that no one else may write to; the
  daemon refuses to start otherwise ([The JSON-RPC API](#the-json-rpc-api)).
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

- every call that creates key material answers with `keys: {deviceKey, personKey, profileKey}`
  (hex), and the daemon also emits an `identity.keys` event whenever they change (an enrolment that
  hands over the person key, or another device handing over the profile key, for example);
- at each start the core calls `identity.load {deviceKey, personKey?, profileKey?}`. A device
  holding the person key derives the profile key itself (and emits `identity.keys` when the vault did
  not hand it the same one). Until then the state is
  `locked` and `identity.status` names the device id, so the core knows which vault entry to read.
  A key that does not match the stored state is refused (`state-mismatch`).

## Enrolment over iroh

On its own ALPN, `claudio-mesh/enrol/1`, answered only by an enrolled device that holds the person
key, and only while the person is adding a device on it:

1. The person starts "add a device" on the enrolled device. The core calls `devices.enrolOpen
   {ttlMs?}`, which opens the **enrolment window** for 5 minutes (at most 10) and answers its
   `expiresMs`, and shows the device's **QR payload** (`identity.status.qr`):
   `claudio-mesh:v1:<device id hex>;a=<ip:port>;…;r=<relay url>`, a string the UI will render.
2. The new device calls `devices.enrolStart {qr, deviceName}`. It makes its device key locally
   (returned in `keys`), dials the device the payload names and sends its name. Both sides compute
   the **six-digit code**: BLAKE3 of the two endpoint ids the handshake proved, in order, so a third
   party in the middle cannot show the same code. **Only the new device shows it.**
3. The approving device lists the request (`enrol.request` event, `devices.enrolPending`): the new
   device's id, name and address, and never the code.
4. The person **types the code the new device shows** on the approving device:
   `devices.enrolApprove {device, code}`. The daemon compares it in constant time with the code of
   that request; a wrong one is refused (`wrong-code`), and the third wrong one refuses the request.
   Only a match signs the certificate. `devices.enrolDeny {device}` refuses it. **The UI must ask
   the person to type the code from the new device's screen**; it has no code to show, and pressing
   a button is not enough.
5. The approving device appends the `enrol` entry, records the address the request came from, and
   hands back the certificate, its own certificate, the whole device list and, if asked
   (`withPersonKey: true`), the person key. The new device checks all of it, stores it and dials at
   once; the list and the address reach the person's other devices over their sessions.
6. When the person leaves "add a device", the core calls `devices.enrolClose`: the window closes
   and the requests still waiting are refused.

**Limits on the approving side**: no request outside the window (the connection is closed with code
1 and no byte, and the name never reaches a screen); 10 requests a minute overall, 3 a minute from
one source address and 3 a minute from one endpoint id (over a relay there is no address, so the id
is what is counted); one request per device and at most 4 pending, each dropped after 3 minutes or
when the new device leaves; two pending requests never share a code. A device without the person
key closes every enrolment connection without a byte.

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
  enrolment. Frames are a 4-byte length and postcard: at most 4 KiB from a peer that is not
  admitted yet (a hello, an enrolment request), 4 MiB after. The buffer grows with the bytes that
  arrive, never from the announced length alone.
- **Connections that have proved nothing**: at most 32 at once, from the handshake until their
  hello is admitted or their enrolment request read; past that, a new connection is refused before
  its handshake. The handshake has 5 s and the first frame 5 s more.
- **Admission before disclosure.** The dialler opens a control stream and shows its certificate
  first. The acceptor checks that it is for the key the handshake proved, that the person key signed
  it, that it is its own person's and that the device is not revoked; only then does it answer with
  its own certificate. Otherwise it closes with code 1 and no application byte; a frame slipped onto
  a second stream gets nothing either. A dialler only dials ids of its own device list, whose key
  the handshake proves. As spike S1 found, a refused peer still learns that a known id answers at an
  address.
- **The session** carries the device list (whole on admission, then each new entry), address hints
  (each device's own addresses and relay, and the book of the others'), and the heartbeat.
- **Bounded queues**: 256 frames queued for each peer. A peer that does not read what it is sent
  (a flood of pings whose pongs it never reads) fills its queue and is closed with code 7, instead of
  growing it. Frames read from a peer wait in a queue of 256 too, behind QUIC's flow control.
- **Device-list frames**: a merge looks at no more than 4,096 entries (what a list holds) and applies
  them parents first in one pass, so a chain sent newest first costs the same as one in order.
- **One connection per pair**: the connection dialled by the lower device id wins, and a newer one
  from the same dialler replaces the old (a restarted peer whose old connection is not dead yet).
- **Heartbeat**: a ping every 1 s each way; no frame for 3 s closes the session (code 3) and marks
  the device offline. The QUIC keep-alive is 1 s and the idle timeout 3.5 s.
- **Redial**: every known device without a session is dialled, with a backoff from 0.5 s to 8 s.
- **`device-offline` at once**: `presence.ping` to a device without a session answers the error
  immediately, never waits.

Close codes: 0 shutdown, 1 refused, 2 duplicate, 3 heartbeat lost, 4 revoked, 5 rate limited,
6 enrolled, 7 overloaded.

## The profile

The person's profile (plan §7.6) is the desired configuration of their Claude accounts, kept by the
daemon as operations in the person's own log and synced only between the person's devices.
[mesh-profile.md](mesh-profile.md) says what travels, what never does, the switches, the canary and
how the core collects and applies it; this is the daemon's part (`src/profile.rs`).

- **An op** sets or removes one item (`<kind>:<name>`, kinds `plugin`, `marketplace`, `mcp`, `file`,
  `settings`, `claudio`, `signin`, `secret`) in the shared scope or as an override for one device:
  `{v, device, seq, atMs, c, item, scope, base, origin, body, sig}`. `device` wrote and signed it
  (domain `claudio-mesh/profile-op`), `atMs` and `c` are a hybrid logical clock, `base` is the op of
  the item the writer had seen and `origin` is `claudio`, `terminal` or `applied`. Its id is the
  BLAKE3 hash of its encoding.
- **Sealed.** The value is JSON sealed with XChaCha20-Poly1305 under the **profile key**, with the
  author, item and scope as associated data. The key is `blake3::derive_key` of the person key; a
  device enrolled without the person key receives it from another device over their session
  (`ProfileKey` frame) and takes it only if it opens the ops it holds. It is never written: the
  vault keeps it with the other keys. `profile.json` (0600) holds the sealed ops, the switches and
  the clock.
- **Last writer wins** per item and scope on `(atMs, c, device)`. An op of another device on the same
  base as the winner, with another value, is the item's `conflict`. A device's effective value is its
  override when it has one, else the shared value.
- **Compaction.** Only the latest op per `(item, scope, author)` is kept (at most 16,384 ops, a value
  at most 1 MiB): the rule depends only on the set of ops, so two devices holding the same ops hold
  the same log. Ops of a revoked device are kept and left out of the projection.
- **Sync** rides the admitted device session. At its start each side sends a `ProfileSummary` (per
  author: the highest seq and a hash of its set of ops, and whether it holds the key); the other
  answers with every op of each author they disagree on, in `ProfileOps` frames of about 2 MiB, and
  with the key if the peer lacks it. New ops (written here or received) are forwarded at once to every
  other connected device. An op is refused when its author is not a device of the person's list, its
  signature fails, or its value does not open with the key.
- **Switches** are this device's and never travel: one per kind that travels (on by default) and one
  per secret item (off by default), plus the guard values the person confirmed here.

## The JSON-RPC API

One JSON object per line on the socket. Only the daemon's user reaches it: the daemon binds it only
in a directory of that user's that no one else may write to, sets it to mode 0600, and refuses every
connection whose peer credentials (`SO_PEERCRED`) are another user's, which also covers a client
that connected between the `bind` and the `chmod`. Application errors use code `-32000` with a
stable `data.reason`; bad parameters use `-32602` (`bad-params`).

| Method | Params | Result |
| --- | --- | --- |
| `identity.status` | — | `state` (`new`, `locked`, `unenrolled`, `enrolling`, `enrolled`, `revoked`), `deviceId`, `deviceName`, `person`, `personName`, `holdsPersonKey`, `holdsProfileKey`, `addrs`, `relay`, `qr`, `enrol {state, code?, target?, reason?}` |
| `identity.load` | `deviceKey`, `personKey?`, `profileKey?`, `deviceName?` | status |
| `identity.createPerson` | `personName`, `deviceName` | status + `keys` |
| `identity.recoverFromFile` | `file`, `passphrase`, `deviceName` | status + `keys` |
| `identity.exportRecoveryFile` | `passphrase` | `{file}` |
| `devices.list` | — | `{person, personName, devices: [{device, name, enrolledMs, holdsPersonKey, revoked, self, online}]}` |
| `devices.enrolStart` | `qr`, `deviceName` | `{code, deviceId, target, keys?}` |
| `devices.enrolOpen` | `ttlMs?` (5 min by default, 10 at most) | `{expiresMs}` |
| `devices.enrolClose` | — | `{}` |
| `devices.enrolPending` | — | `{requests: [{device, name, address, atMs, expiresMs}]}` |
| `devices.enrolApprove` | `device`, `code` (typed by the person), `withPersonKey?`, `replaces?` | `{device, name}` |
| `devices.enrolDeny` | `device` | `{}` |
| `devices.revoke` | `device`, `reason?` | `{}` |
| `devices.rename` | `device`, `name` | `{}` |
| `presence.list` | — | `{devices: [{device, name, online, sinceMs, lastSeenMs, rttMs, addrs}]}` |
| `presence.ping` | `device` | `{rttMs}` or `device-offline` |
| `profile.read` | — | `{items: [{item, kind, on, value, source, shared, overrides, conflict}], switches}`: `value` is the effective one here (`source` `shared` or `override`, null when removed); `shared`, each of `overrides` (with `forDevice`) and `conflict` are `{op, device, atMs, origin, removed, value, base}` |
| `profile.write` | `writes: [{item, value?, remove?, scope?: shared\|device, base?, origin?: claudio\|terminal\|applied}]` | `{written: [{item, op}], unchanged, refused: [{item, reason: switched-off\|too-large\|bad-item}]}`; a value equal to the current winner of its scope is `unchanged` |
| `profile.switches` | — | `{plugins, mcpServers, userFiles, settings, claudioSettings, secrets: {item: bool}, confirmed: {item: op}}` |
| `profile.setSwitches` | any of the five kinds, `secrets` (merged; secret items only) | the switches |
| `profile.confirm` | `item`, `op` (null withdraws) | the switches |
| `events.subscribe` | — | `{}`, then notifications on that connection |

Error reasons: `bad-params`, `bad-state`, `locked`, `state-mismatch`, `not-enrolled`,
`no-person-key`, `no-such-request`, `wrong-code`, `no-such-device`, `device-offline`,
`wrong-passphrase`, `bad-file`, `enrol-unreachable`, `enrol-failed`, `bind-failed`,
`no-profile-key` (the profile's methods before another device handed the profile key over).

Events (notifications whose method is the event's name): `identity.keys {deviceKey, personKey,
profileKey}`, `profile.changed {items, from}` (ops from another device, or a revocation, changed these
items here),
`identity.revoked`, `devices.changed`, `enrol.request {device, name, address, expiresMs}`,
`enrol.resolved {device, name, outcome}`, `enrol.completed {person, personName, device,
holdsPersonKey}`, `enrol.failed {reason}`, `presence.online {device, name}`,
`presence.offline {device, name, reason}`, `presence.refused {device, reason}`, and
`events.lagged {missed}` when a subscriber fell behind (re-read the lists).

`identity.keys` carries secrets: only the core may hold the socket. `devices.enrolStart`,
`devices.enrolOpen`, `devices.enrolClose`, `devices.enrolPending`, `devices.enrolDeny`,
`presence.ping` and the `replaces` option are this build's additions to the list the task named;
the core needs them to open and close "add a device", show a request, refuse one, check a device now
and replace a lost one.

## The core side

`packages/core/src/mesh/` runs the daemon and is the only code that talks to it. `Core.mesh`
(`packages/core/src/mesh-host.ts`) starts it as the `mesh` subsystem and stops it in
`Core.shutdown`; the person's routes over it are in [people.md](people.md).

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
- **Shapes are checked.** Every answer is checked against its method's shape and every event
  against its name's (`MESH_RESULT_GUARDS`, `parseMeshEvent` in `protocol.ts`) before it is handed
  on as its type. An answer of another shape fails the call with `bad-answer`; an event of another
  shape, or one the protocol does not name, is dropped. `notify` sends a request without an id.
- **Nothing for a socket of someone else's.** On every connection, before the first byte, the
  client checks that the socket file is a socket owned by this process's user (`lstat`); otherwise
  it drops the connection unused (`onRefusedSocket`) and dials again later. Node has no API for the
  peer's credentials; the directory the socket lives in (below) is what keeps another user from
  replacing it.

### The supervisor

- **The binary** is, in this order, the path a setting names (`binPath`, for the routes' task to
  wire), the one packaged with Claudio (`<bundle folder>/mesh/claudio-mesh`, then
  `<bundle folder>/../mesh/claudio-mesh`, then `<process.resourcesPath>/mesh/claudio-mesh`; see
  [Packaging and CI](#packaging-and-ci)), `CLAUDIO_MESH_BIN`, and `claudio-mesh` on the `PATH`. Each
  counts only when it is an executable file, so a stale setting falls through to the next. When none
  is, `start` answers `unavailable: no-binary` and nothing is spawned; the next `start` looks again,
  so a binary installed later is found. The packaged binary comes before the variable so that the
  daemon shipped with a core is the one that runs with it (`meshBinary`, `packagedMeshBinaries`;
  `packages/core/test/mesh-binary.test.ts`).
- **It runs** `claudio-mesh --socket <path> --data-dir <dir> --exit-with-stdin [args]` with only
  `PATH` and `HOME` from the server's environment. stdin stays open and unread, so a core that dies
  without a word takes the daemon with it. The daemon's stderr goes to the log, line by line.
- **The socket** is `<data dir>/mesh.sock`. When that path is longer than 100 bytes (a Unix socket
  path holds 104 to 108), it is `claudio-mesh-<hash>.sock` in `$XDG_RUNTIME_DIR` if that is a
  private directory of this user's, else `mesh.sock` in a directory of its own in the temp directory,
  under a random name, made 0700 at start and removed at stop. It is never a name in a shared
  directory that another user could work out and bind first. A socket directory that exists but is
  not this user's and private gives the mesh up as `unavailable: unsafe-socket-dir`.
- **Ready** means the socket answered `events.subscribe`. A daemon that has not within 10 s is
  killed and counts as dead.
- **Restarts**: a daemon that exits unasked is started again after 0.5 s, doubling to 30 s. Five
  restarts within a minute give it up as `unavailable: kept-dying` (the shape of the Collaborators
  host).
- **Stop**: stdin closed and SIGTERM, SIGKILL after 3 s, and `stop` waits for the exit. The daemon
  removes its socket.

### The service and the vault

The keys live in the vault (`secrets.json`, entry `claudio-mesh`: `deviceKey`, `personKey` and
`profileKey`, hex) and nowhere else:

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
| `enrolOpen(ttlMs?)` → `{expiresMs}`, `enrolClose()` | `devices.enrolOpen`, `devices.enrolClose` |
| `enrolPending()`, `enrolApprove(device, code, {withPersonKey?, replaces?})`, `enrolDeny(device)` | `devices.enrol*` |
| `revoke(device, reason?)`, `rename(device, name)` | `devices.revoke`, `devices.rename` |
| `presence()`, `ping(device)` | `presence.list`, `presence.ping` |

A call while the mesh is `stopped` or `unavailable` fails with reason `unavailable`.
`on(listener)` receives the daemon's events (all but `identity.keys`) and `{event: 'status'}` on
every change of the status.

### Tests

- `packages/core/test/mesh-client.test.ts`: the client against a fake socket server: results and
  error reasons, notifications, events split across writes, answers out of order, timeouts, a
  connection dropped and a server gone and back, answers and events of the wrong shape, and a
  socket of another user that is never written to.
- `packages/core/test/mesh-service.test.ts`: the supervisor and the service over a fake daemon (a
  Node script written at run time): no binary, an unsealed vault, keys sealed on disk and absent
  from results and events, a `SIGKILL`ed daemon restarted and handed its keys, a stop that ends the
  process and its socket, keys missing or refused, a daemon given up as `kept-dying`, and the
  socket of a data directory whose path is too long, in a private directory.
- `packages/core/test/mesh-binary.test.ts`: where the supervisor looks for the binary: the order of
  the setting, the packaged paths (the desktop's and the image's layouts), the variable and the
  `PATH`, and that a file that is not executable, or a directory, is none.
- `packages/core/test/mesh-daemon.test.ts`: the real daemon, built with `cargo build` when cargo is
  on the `PATH` (or taken from `CLAUDIO_MESH_BIN`), skipped otherwise. CI runs it: its `mesh-build`
  job builds the `dist` binary and the `unit-core` and `unit-api` jobs hand it over in `CLAUDIO_MESH_TEST_BIN`, which only the real-daemon tests read (`CLAUDIO_MESH_BIN` would reach every `Core` a test builds). With `CI`
  set (CI, and Sluice's gates) and no such variable it runs only when a local build left a binary,
  because a cold build outlasts the runner's per-file timeout. Three services on loopback
  with relays off: a person created on A and its recovery file exported, A's enrolment window
  opened, B enrolled by the code typed on A (a wrong code refused first), both online, B's core
  restarted and B back online from its vault, and C recovered from the file
  (after a wrong passphrase is refused). About 1.5 s with the daemon already built; a cold debug
  build took 3 min 42 s on PC-Yeyo.

## Tests and measurements

35 unit tests (certificates, the device list's convergence and refusals, the recovery file, the
code, the QR payload, the limiter, the state file, frames, the socket's directory, a revocation
racing a session, and nine of the profile's) and 12 integration tests that start real daemons on loopback with relays off and
drive them through the socket: enrolment of two devices, presence through stops, kills and
restarts, revocation with three devices, admission against another person's device and a stolen
certificate, recovery from the file, recovery by another device, the enrolment limits, the default
bind, and the four tests of the security review below. `tests/profile.rs` adds four more for the
profile ([mesh-profile.md](mesh-profile.md#tests-and-measurements)).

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
- **Test run**: the 12 integration tests take about 5.5 s in parallel.

## Security review

An independent review of phase 1 found seven issues, fixed on 2026-12-17. Each has a test that
fails without its fix (checked by reverting each fix and running its test).

| # | Finding | Fix | Test |
| --- | --- | --- | --- |
| 1 | Medium. `read_frame` set aside up to 4 MiB from the 4-byte length before any body arrived, on the device ALPN before admission, with no cap on concurrent connections, on every interface: 1,000 connections sending 4 bytes each held about 4 GB for 10 s. | Frames from a peer not admitted yet are capped at 4 KiB (`MAX_UNADMITTED_FRAME`), 4 MiB after; the buffer grows with the bytes that arrive. At most 32 connections (`MAX_UNADMITTED`) from the handshake to admission or to the enrolment request; past that, refused before the handshake. Handshake timeout 10 s → 5 s. | `wire::tests::a_length_over_the_cap_is_refused_before_any_body_and_a_short_body_fails`; `an_unadmitted_peer_gets_a_small_frame_and_a_bounded_number_of_connections` (a hello announcing 1 MiB is refused in well under a second; 40 silent connections, at most 32 held, and a new one taken once they leave) |
| 2 | Medium. A data directory over 100 characters put the socket at `/tmp/claudio-mesh-<sha256(dataDir)[:16]>.sock`, a predictable name in a shared directory: another user who bound it first stopped the daemon from starting, and the core's client still dialled it and sent `identity.load` with both keys. The socket's mode 0600 was set after `bind`. | The core puts the socket in `$XDG_RUNTIME_DIR` when private, else in a 0700 directory of its own with a random name, and gives up (`unsafe-socket-dir`) rather than use one that is not this user's. The client checks the socket file is this user's before writing a byte. The daemon refuses to bind in a directory others may write to, and refuses connections whose peer credentials are another user's, which closes the window between `bind` and `chmod`. | `rpc::tests::the_socket_is_made_only_in_a_private_directory`; mesh-client "a socket that another user owns is never written to"; mesh-service "a data directory too long for a socket path gets a private directory" |
| 3 | Low. A device revoked between its admission and the registration of its session kept a live session. | `register` checks the revocation again under the `peers` lock, which `after_new_entries` takes after appending a revocation: the session is refused there or closed there. `devices.list` and `presence.list` no longer hold `id` while taking `peers`, so the lock order is `peers` then `id` everywhere. | `daemon::tests::register_refuses_a_device_revoked_after_its_admission` |
| 4 | Low. Over a relay the address is unknown, so the per-address limit never applied; 10 requests a minute and 4 slots held 10 minutes let anyone who knew the device id keep the slots full, and requested names reached the UI at any time. | Requests are taken only inside the enrolment window the core opens (`devices.enrolOpen`, 5 minutes by default, 10 at most) and closes (`devices.enrolClose`, which also refuses the waiting ones); outside it the connection is closed without a byte and nothing reaches a screen. A slot lives 3 minutes, one per device, and requests are also limited to 3 a minute per endpoint id. | `enrol::tests::the_limiter_caps_each_endpoint_id_with_no_address`; `enrolment_needs_an_open_window_and_the_code_typed_from_the_new_device` |
| 5 | Low, design. The six-digit code is a 20-bit short authentication string, and `enrol.request` and `devices.enrolPending` exposed it on the approving side, where the person could confirm it by eye. | The approving side never returns the code. `devices.enrolApprove {device, code}` takes the code the person typed from the new device's screen and compares it in constant time (`subtle`); the third wrong code refuses the request. Two pending requests never share a code. **The UI must ask the person to type the code**, not show one to confirm. | `enrol::tests::a_typed_code_matches_only_the_exact_six_digits`; `two_devices_enrol_by_code_and_see_each_other`; `enrolment_needs_an_open_window_and_the_code_typed_from_the_new_device` |
| 6 | Low. The per-peer outgoing queue was unbounded (a peer that never reads grew it with pongs), and a device-list merge was O(n²) on a chain sent in reverse (about 30,000 entries fit a 4 MiB frame) under a std mutex. | 256 frames per peer; a full queue closes the peer with code 7. The reader's queue is bounded too. A merge looks at no more than 4,096 entries and applies them in one pass, parents first. | `a_peer_that_never_reads_is_closed_once_its_queue_is_full`; `devlist::tests::a_reversed_chain_merges_whole_and_an_oversized_frame_is_cut` |
| 7 | Low. `identity.load` with a certificate but no device list in the state file took the person key without checking it against the certificate. | The person key must be the certificate's person (`state-mismatch` otherwise). | `identity_load_checks_the_person_key_against_the_stored_certificate` |

Also from the review:

- **Shapes on the core side.** The client no longer casts the daemon's answers and events to their
  types: each is checked against its shape (`bad-answer` for an answer that does not match).
- **Plaintext wiped.** The recovery file's derived key, its plaintext and the person key's hex are
  held in `zeroize` buffers and wiped when dropped, on export and on recovery.

## Packaging and CI

Spike S3 of the plan ([reports/mesh-s3.md](reports/mesh-s3.md) has the measurements). The daemon is
built with the `dist` profile (fat LTO, one codegen unit, `panic = "abort"`, `opt-level = "s"`,
stripped): 5.7 MiB, 2.7 MiB gzipped, dynamically linked against glibc 2.34 at most (Debian 12 and
Ubuntu 22.04 run it) and nothing else of the system's. Rust is pinned in one place,
`.github/actions/mesh-rust/action.yml`, so CI, the release, the desktop build and the image's
Dockerfile compile with the same compiler.

**Where it ends up**

| Package | Where | Built by |
| --- | --- | --- |
| .deb and AppImage (linux x64) | `<resources>/mesh/claudio-mesh` (`/opt/Claudio/resources/mesh/` in the .deb) | `desktop.yml`: the `mesh` job (`mesh.yml`) builds it, `linux` downloads it and `pnpm desktop:dist` stages it (`CLAUDIO_MESH_BIN`) |
| Docker image | `/app/mesh/claudio-mesh`, root-owned and read-only; not in the headless image (a project's backend has no devices) | the Dockerfile's `mesh` stage (`rust:<pin>-bookworm`, `cargo build --profile dist`), beside the Node build |
| Server bundle (in-app update) | `mesh/claudio-mesh` in the tarball, so `<data dir>/app/<version>/mesh/` once unpacked, and in the manifest's `files` | the same `mesh` stage: the build stage copies the binary into `apps/api/dist/mesh` before the bundle is cut |
| Release assets | `claudio-mesh-<version>-linux-x64` and `-arm64` with a `.sha256`, attested | `mesh.yml`, on native runners for each architecture |

`apps/api/scripts/bundle.mjs` stages `apps/api/dist/mesh/claudio-mesh` from `CLAUDIO_MESH_BIN` or
the crate's own `target/dist/claudio-mesh`; from there electron-builder (`extraResources`), the
image and the server bundle copy it. A local build without a binary has no mesh, and the supervisor
says `no-binary`; `desktop.yml` refuses a package that has none. The core finds the binary beside
its own bundle, so an in-app update's daemon is the one that matches its core (the overlay's
`mesh/` comes first).

**CI** (`.github/workflows/ci.yml`)

- `mesh`: `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test
  --locked`, with the dependencies cached (`Swatinem/rust-cache`). A pass is also cached under a hash
  of the crate's files and the toolchain pin, so the same files are never checked twice.
- `mesh-build`: the `dist` binary, cached under the same kind of hash, uploaded as an artifact.
  The `unit-core` parts download it and run with `CLAUDIO_MESH_BIN` set, which runs
  `packages/core/test/mesh-daemon.test.ts` against the binary that ships.
- A pull request that does not touch `crates/claudio-mesh` (or the toolchain pin) restores both from
  the cache and compiles nothing. Caches are written by runs on the default branch only (the daily
  run, the release), which pull requests read.
- Both skip on the docs-only path, and the `test` gate requires them like the unit jobs.

**Cross-compiling**: linux arm64 is built on GitHub's native arm64 runner (`ubuntu-24.04-arm`), not
cross-compiled, so there is no cross toolchain to keep. The first CI run proves it; this machine has no arm64 linker, so the arm64
build is untested here. The binary built in the image is not byte-identical to the host's (5,996,664
bytes against 5,999,456): S1's identical build was between two machines with the same environment.

## Not done yet

- Wiring `MeshService` into `Core` (the setting for the binary's path, the start, the stop in the
  shutdown) and its routes; the *Me* page and the enrolment screens (they wait for their design
  round: "add a device" opens and closes the window, lists requests by name and asks the person to
  type the code from the new device's screen, [finding 5](#security-review)), and §7.6's profile
  questions at enrolment.
- macOS arm64: no workflow of this repository builds or packages for macOS, so the daemon is not
  built for it either (untried: nothing here has a macOS machine).
- A package for Linux arm64: the daemon is built for it on every release and attached to the
  release, but the app, the image and the server bundle are x64 only.
- The first CI run's numbers ([reports/mesh-s3.md](reports/mesh-s3.md#still-to-measure-on-the-first-ci-run)).
- Runs across networks: relays and NAT traversal are configured but only tested with relays off on
  loopback; a device on another network is reached only through the relay URL it announced.
- Cancelling a waiting `enrolStart` (it ends when the request expires or is denied).
- The profile: its wiring into `Core`, the routes and screens, three-way merge of text files and
  rotating the profile key after a revocation ([mesh-profile.md](mesh-profile.md#not-done-yet)).

## Related

[[plans/people-projects-mesh.md]] · [[mesh-profile.md]] · [[reports/mesh-s1-lan.md]] · [[reports/mesh-s1b.md]] ·
[[security-model.md]] · [[collaborators.md]]
