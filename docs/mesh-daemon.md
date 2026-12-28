---
created_at: 2026-12-17T08:00:00Z
updated_at: 2026-12-28T12:00:00Z
tags:
    - mesh
    - peer-to-peer
    - iroh
    - rust
    - security
    - feature
---
# claudio-mesh, the mesh daemon (phases 1 and 2: a person and their devices)

`claudio-mesh` is the Rust daemon of the
[people, machines and shared projects plan](plans/people-projects-mesh.md) (§7.1). Phase 1 gives it a
person's identity and devices: an Ed25519 person key, a key per device, device certificates, a
signed device list (enrol, rename, revoke), enrolment of a new device by code over iroh, recovery of
the person key, presence between the person's devices, and the person's profile (§7.6: the
configuration of their Claude accounts, as signed and sealed operations between their devices,
[mesh-profile.md](mesh-profile.md)). Phase 2 adds forwarding between the person's devices: a
request, an event stream or a WebSocket from one device's core to another's, and the capacity and
API range each core reports, carried with the heartbeat ([Forwarding between my
devices](#forwarding-between-my-devices)). There are no shared projects yet: no project op log, git
refs or age encryption (phase 3).

The core talks to it only through JSON-RPC 2.0 on a Unix socket, through its client and supervisor
in `packages/core/src/mesh/` ([The core side](#the-core-side)). Nothing in `Core`, the routes, the
shared types or the web uses them yet. It is not built by CI or packaged yet: that waits for the CI
freeze to lift (plan §14, spike S3).

- Code: `crates/claudio-mesh/` (its own `Cargo.toml` and `Cargo.lock`, edition 2024, no workspace
  at the repository root). `iroh` 1.7 with only `tls-ring`, `tokio`, `postcard`, `serde_json`,
  `blake3`, `argon2`, `chacha20poly1305`, and `subtle`, `zeroize` and `libc`, which iroh and the
  RustCrypto crates already pulled in; 367 crates in the lock file.
- Checks: `cargo test` and `cargo clippy --all-targets -- -D warnings` in that directory.

## Running it

```text
claudio-mesh --socket <path> --data-dir <dir>
  [--bind <ip:port>]...       bind these addresses instead of every interface
  [--port <port>]             the UDP port on every interface (default: last one, else any)
  [--relay n0|off|<url,...>]  relays for devices on other networks (default: n0, or the
                              person's own relay with --relay-token-file)
  [--relay-token-file <path>] the access token of the person's own relay, read once at start
  [--heartbeat-ms <ms>]       default 1000
  [--offline-ms <ms>]         default 3000
  [--forward-max-body <bytes>] the largest request body forwarded (default 64 MiB)
  [--relay-forward-rate <bytes/s>] forwarded bodies on a relay path are paced to this
                              (default 65536 through n0's relays, 4194304 through a relay
                              named by URL; 0: not paced)
  [--relay-max-body <bytes>]  the largest body forwarded on a relay path (default 4 MiB)
  [--assume-relayed]          treat every path as a relay path (to try the relay rules on a LAN)
  [--git-sync-ms <ms>|off]    how often shared projects' git refs sync (default 60000)
  [--exit-with-stdin]         stop when stdin closes (the parent is gone)
  [--confirm-key-stdin]       read the confirmation capability as stdin's first line
  [--signature-ttl-ms <ms>]   how long a signature waits for confirmation (default 90000)
```

- **Every interface from the first start** (the owner's answer to §12 question 1). Without
  `--bind`, the endpoint binds `0.0.0.0` and `[::]` (IPv6 optional) on one port. The port is kept in
  the state file and bound again at the next start, so the addresses other devices hold stay good;
  if it is taken, any free port is used.
- **The socket** must be in a directory of the daemon's user that no one else may write to; the
  daemon refuses to start otherwise ([The JSON-RPC API](#the-json-rpc-api)).
- **Relays.** `n0` (the default) uses n0's public relays for devices that are not on the same
  network; `off` disables them; a comma-separated list sets custom relays. Tests run with `off` on
  loopback. With an access token, the default is the person's own relay
  ([The person's own relay](#the-persons-own-relay)).
- **No address lookup.** The daemon does not publish to n0's DNS (pkarr). Devices find each other
  through the addresses and relay URL each one announces to the others (below).
- **The capability.** With `--confirm-key-stdin` the daemon reads 64 hex characters from the first
  line of its stdin before anything else, and takes its parent's pid: together they are what lets the
  core, and nothing else, confirm a signature with the person key and read the keys
  ([Signatures with the person key](#signatures-with-the-person-key)). Without it, nothing is ever
  signed with the person key.
- `SIGTERM` or `SIGINT` stops it gracefully: every peer sees the close at once. The socket file is
  removed on exit and a stale one is replaced at start.

### The person's own relay

The owner chose a self-hosted `iroh-relay` at `https://relay.josegarrido.dev`, on the owner's
server, gated by a shared access token (plan §12 question 6). n0's public relays stay the default
without a token, so nothing changes for a device that has none.

- **The token** comes from `--relay-token-file <path>`, read once at start, trimmed, and checked to
  be one word of printable ASCII (4 KiB at most). A missing, unreadable, empty or malformed file
  stops the start with an error that names the file and the fault, never the content. The token is
  never logged (its `Debug` is redacted), never an argument or a variable, so no child process (git)
  sees it, and its memory is wiped on drop. iroh sends it as `Authorization: Bearer` on the relay's
  WebSocket upgrade (`RelayMap::with_auth_token`, iroh 1.7).
- **Only to the person's relays.** Without `--relay`, a token makes the relay
  `https://relay.josegarrido.dev`; a relay named by URL gets the token too. With `--relay n0` or
  `--relay off` a token is refused at start: it never goes to n0's relays.
- **The pace.** Through a relay named by URL, forwarded bodies are paced to 4 MiB/s by default
  (`relay::OWN_RELAY_RATE`): the owner's relay allows 8 MiB/s per client, and half of it leaves room
  for the session's frames and the other direction. n0's public relays keep 64 KiB/s.
  `--relay-forward-rate` still wins over either.
- **The core's side.** The person sets the token on the *Me* page's *Advanced* fold (`PUT
  /api/me/settings` with `relayToken`, the person's only: a chat and another device are refused).
  It is sealed in the vault (`claudio-mesh-relay`), never in `mesh.json`, and no route answers it:
  `GET /api/me/settings` says only `relayToken: true`, with the `effectiveRelay`. At each start the
  supervisor writes it to `<data dir>/relay-token` (0600, in the daemon's 0700 directory), passes
  `--relay-token-file`, and removes the file once the daemon answers on its socket (the daemon read it
  before opening the socket), when it exits, and at stop. It is handed over only when the relay the
  daemon runs with is named by URL.

## Identity

| Object | What it is |
| --- | --- |
| Person key | Ed25519. Created by `identity.createPerson` on the first device. Held only by devices enrolled *with* it, sealed (`person-key.json`), and opened only to sign what the person confirmed on that device. |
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

### Keys at rest

The daemon writes `state.json` in `--data-dir` (mode 0600 in a 0700 directory): the device id, its
certificate, the device list, the address book and the port. **No secret key is ever written in the
clear**; a test scans the data directory for them. The person key is the one secret the daemon keeps
on disk, sealed; the core's vault keeps the rest
([decisions/mesh-person-key-sealed.md](decisions/mesh-person-key-sealed.md)):

- **The person key** is sealed in `person-key.json` (0600) with XChaCha20-Poly1305 under a random
  256-bit wrap key; the header (format, version, person, device, cipher) is the associated data, so
  a copy on another device or an edited file does not open. The daemon does not keep the wrap key:
  it holds a new one only until the core read it, and gets it back only with a confirmation.
- **The vault** keeps the device key, the profile key and the person key's wrap key. Whenever they
  change (a person created or recovered, a device key made for an enrolment, the person key handed
  over at an enrolment and sealed, the profile key handed over by another device) the daemon emits
  `identity.keys {}`, which carries none, and the core reads them with `identity.readKeys` and its
  capability.
- At each start the core calls `identity.load {deviceKey, profileKey?}`. Until then the state is
  `locked` and `identity.status` names the device id, so the core knows which vault entry to read. A
  key that does not match the stored state is refused (`state-mismatch`), and so is a sealed person
  key of another device or person.
- **Migration.** A vault of before the sealing kept the person key itself: `identity.load` with
  `personKey` seals it under a new wrap key (and derives the profile key from it), and the core
  replaces the clear key with the wrap key. A clear key handed over again later (the vault missed
  the wrap key) is sealed again under another one.

### Signatures with the person key

Everything the person key signs waits for the person's confirmation on this device: enrolling a
device (`devices.enrolApprove`, once the code matched), revoking or renaming one, exporting the
recovery file, and a shared project's owner entries (`project.create`, `project.invite`, and
`project.append` with `member.remove`, `member.role`, `project.policy` or `project.approval`).

1. The method checks its request, then queues it as **pending** and emits `signing.pending {id,
   kind, summary, data, atMs, expiresMs}`: what would be signed in English words and as data (by
   kind: `enrol`, `revoke`, `rename`, `recovery-export`, `project-create`, `project-invite`,
   `project-owner`; a `project-invite` for the owner's own person reads "Let your other devices join
   …, as its owner", with `role: owner`). `signing.list` lists what waits. The method's call does not answer yet.
2. The core confirms with `signing.confirm {id, decision: approve, proof, wrapKey}`, or refuses
   with `decision: deny`. Only then is the key opened, used for that one request and dropped
   (zeroized); the method then answers as before. `signing.resolved {id, kind, outcome}` says
   `approved`, `denied` or `expired`.
3. A request nobody confirmed within 90 s (`--signature-ttl-ms`; an enrolment's own expiry when
   sooner) is refused with `signature-expired`; a refused one with `signature-denied`. A refused or
   expired enrolment refuses the enrolment request too. At most 8 wait at once
   (`too-many-pending`).

**Who confirms.** Only the core that started the daemon:

- **The capability** is 32 random bytes the core makes at every start and writes as the first line
  of the daemon's stdin, a pipe only it holds: never an argument, the environment, a file or a log,
  so no child of the core inherits it. A proof is HMAC-SHA256 under it of
  `claudio-mesh/confirm\0<id>\0<decision>` (or `claudio-mesh/read-keys\0<seq>`, with `seq` larger
  than any used before), so the secret never crosses the socket and a proof answers one request and
  one decision.
- **The peer's pid.** Every connection's peer pid (`SO_PEERCRED`, `LOCAL_PEEREPID` on macOS) goes
  with its requests. A request to sign, a confirmation and `identity.readKeys` are refused unless it
  is the daemon's parent's (`not-the-core`, `no-capability`), whatever proof they carry.
- **Never over iroh, never forwarded.** No frame of any ALPN confirms anything, and a request
  forwarded from another device reaches the core as `device:*`, whose gateway refuses the person's
  confirmation routes.

The core's side is `MeshService.signatures`, `approveSignature` and `denySignature`, served by
`GET /me/signatures` and `POST /me/signatures/:id/approve|deny` ([people.md](people.md)) with the
`mesh.signature` event.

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
   A match queues the certificate's signature, which waits for the person's confirmation on this
   device ([Signatures with the person key](#signatures-with-the-person-key)); only then is it signed. `devices.enrolDeny {device}` refuses it. **The UI must ask
   the person to type the code from the new device's screen**; it has no code to show, and pressing
   a button is not enough.
5. The approving device appends the `enrol` entry, records the address the request came from, and
   hands back the certificate, its own certificate, the whole device list, if asked
   (`withPersonKey: true`) the person key, and what the person chose the new device takes from the
   profile (`takes`, the five kinds' switches, decision 1.8 A). The new device checks all of it, seals the person key at
   once under a wrap key of its own, saves `takes` as its profile switches, stores it and dials at once; the list and the address reach the person's other devices over their sessions.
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

`devices.revoke {device, reason?}` on a device holding the person key appends a `revoke` entry,
once the person confirmed it there, and sends it to every connected device. Each device that learns it:

- closes its live session with the revoked device at once (close code 4) and marks it offline;
- refuses it from then on at admission, whatever certificate it shows;
- leaves it out of `presence.list` and stops dialling it.

The revoked device receives the entry before its session closes, so its own state becomes
`revoked` (`identity.revoked` event) and it stops dialling. A device that comes back with an old
state that does not know it was revoked is refused by every device that does (`presence.refused`
event). A device does not revoke itself.

**Limit:** a revoked device that held the person key still holds it, sealed, and could sign with a
confirmation of its own core. Revocation
protects against a lost device without the person key; a lost person key means a new person (plan
§3.2), as before.

**Shared projects:** the revocation is replicated into every shared project the person is a member
of: each of the person's devices publishes a record (the person's signed list, the revoked device's
last seq it held there, signed by the publishing device), and every member's daemon of this version
or later refuses the revoked device's live sessions, leaves out its ops past that head and seals
nothing more to it ([mesh-projects.md](mesh-projects.md#replicated-device-revocations)). A member's
daemon of 0.26.1 does not, until it updates.

**Limit:** a revoked device also keeps the space key of the "My devices" space (every device that
received the profile key derives it), so it can open any sealed op it later obtains, such as a copy
of another device's disk.

## Recovery

**(a) The recovery file.** `identity.exportRecoveryFile {passphrase}` returns a JSON document once
the person confirmed it on this device (the file carries the person key); the core lets the person
save it. `identity.recoverFromFile {file, passphrase, deviceName}` on a new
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

- **ALPNs**: `claudio-mesh/device/1` between a person's devices, `claudio-mesh/enrol/1` for
  enrolment and `claudio-mesh/forward/1` for forwarded requests
  ([below](#forwarding-between-my-devices)). Frames are a 4-byte length and postcard: at most 4 KiB from a peer that is not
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
  (each device's own addresses and relay, and the book of the others'), the heartbeat, and each
  device's status (`Status {api, capacity, kind}`: at the session's start, then with the next heartbeat
  after each change).
- **A device's kind** (`desktop`, `laptop`, `server`) is what its core detected and said with
  `presence.setKind`; `presence.list` shows each device's, and the state file keeps the last one heard
  per device (`kinds`), so a device that is off keeps its mark. It rides the status rather than the
  certificate: a certificate is the person key's signature over a fixed encoding, issued by another
  device, so a field added to it would break every older daemon's check of every new certificate, and
  a machine's kind can change (the same machine run headless, or `CLAUDIO_DEVICE_KIND`) without a new
  signature. The status is only the person's own devices', which is who draws the mark.
- **Fields added to a frame after a release** go last, read leniently (`wire::trailing`): postcard
  is not self-describing, an older daemon reads the frame and ignores the bytes after what it knows,
  and a frame of an older daemon, or a value this build does not know (a kind added later), reads as
  absent instead of failing the frame and closing the session. `Status.kind` and
  `Enrol::Approved.takes` are the two; a test reads each both ways.
- **Bounded queues**: 256 frames queued for each peer. A peer that does not read what it is sent
  (a flood of pings whose pongs it never reads) fills its queue and is closed with code 7, instead of
  growing it. Frames read from a peer wait in a queue of 256 too, behind QUIC's flow control.
- **Device-list frames**: a merge looks at no more than 4,096 entries (what a list holds) and applies
  them parents first in one pass, so a chain sent newest first costs the same as one in order.
- **One connection per pair**: the connection dialled by the lower device id wins, and a newer one
  from the same dialler replaces the old (a restarted peer whose old connection is not dead yet).
  Two devices that dial each other at once each keep the lower id's connection, and one side may see
  its own closed as a duplicate (code 2) before the winner is registered there. That side does not
  take the device offline: it waits up to 3 s (`REJOIN_GRACE`) for the connection that won, says
  nothing to the core when it comes, and only then counts the device offline. Going offline closes
  the forwarding connection with every request on it, so on 0.27.0 that instant cut forwarded
  answers mid-body (a 67 KB page, "the forwarded body broke off"). A forwarding connection is likewise
  never replaced while it lives: a request that dialled one at the same time as another uses the one
  pooled and closes its own.
- **Heartbeat**: a ping every 1 s each way; a device silent for 3 s closes the session (code 3) and
  is marked offline. **Any data from the device is a sign of life**, not only a session frame: a
  datagram on the device connection or on a forwarding connection with it, in either direction
  (plan §7.6d). The QUIC keep-alive is 1 s.
- **On a relay path the offline window is 15 s** (or `--offline-ms` when longer). Spike S1 remote
  measured a forwarded transfer over n0's public relays holding the session's frames back for up to
  9 s, so the 3 s window closed the session and cut the transfer with it. A path counts as a relay
  path when the connection's selected path goes through a relay (`--assume-relayed` makes every path
  one). With relays on, the QUIC idle timeout is 15.5 s, so QUIC never closes what the heartbeat
  still keeps; with `--relay off` it stays 3.5 s. A killed device on a direct path is still seen in
  about 3.5 s. Project live sessions with members' devices rely on QUIC's idle timeout, so with
  relays on they notice a killed peer after 15.5 s.
- **`presence.list`** says how each online device is reached: `via: "relay"` or `"direct"`
  (`null` while it is off).
- **Redial**: every known device without a session is dialled, with a backoff from 0.5 s to 8 s.
- **`device-offline` at once**: `presence.ping` to a device without a session answers the error
  immediately, never waits.

Close codes: 0 shutdown, 1 refused, 2 duplicate, 3 heartbeat lost, 4 revoked, 5 rate limited,
6 enrolled, 7 overloaded.

## Forwarding between my devices

Plan §7.5: any of the person's devices that is on is an entry point to the others. The entry
device's core sends a request to another device, that device's core serves it, and the answer
streams back through the two daemons (`src/forward.rs`; the core's side is `forward.ts`,
[below](#forwarding-the-cores-side)). Only the person's own enrolled devices take part; the daemon
listens on no port of its own and no credential travels.

```text
entry core --socket--> entry daemon ==forward/1==> target daemon --socket--> target core
           forward.open             one QUIC stream               forward.serve, forward.accept
```

- **Admission, as on the device ALPN.** The dialler opens a control stream and shows its
  certificate first; the acceptor answers with its own only once the certificate is its own
  person's, for the key the handshake proved, and the device is not revoked. Otherwise the
  connection is closed with code 1 and no application byte, and a request slipped onto a second
  stream gets nothing either. A revocation closes the revoked device's forwarding connections (code
  4) on every device that learns it, the target checks the list again on every request, and a
  revoked device's own daemon forwards nothing.
- **One forwarding connection per device**, dialled on the first request and kept; a device that
  goes offline has it dropped, and the next request dials again (once more when a kept connection
  turns out dead).
- **One QUIC stream per request**, carrying tunnel frames, `[kind: u8][length: u32 BE][payload]`.
  The cores' sockets carry the same frames, so each daemon relays them as they are once it checked
  them.

  | Kind | Payload | Where |
  | --- | --- | --- |
  | 1 `REQ` | `{kind: http or ws, method, path, headers, apiVersion}` | entry to target, first on the stream |
  | 2 `HEAD` | `{status, headers}` | the answer's head; `101` opens a WebSocket |
  | 3 `DATA` | bytes, at most 1 MiB | a piece of a body, both ways |
  | 4 `END` | — | the end of a body |
  | 5 `ERROR` | `{reason, message}` | ends the answer, anywhere |
  | 6 `WS_TEXT`, 7 `WS_BINARY` | one message, at most 1 MiB | both ways, after a `101` |
  | 8 `WS_CLOSE` | `{code, reason}` | both ways; the tunnel ends once both sides closed (2 s of grace) |

  A JSON frame holds at most 64 KiB, and a frame's buffer grows with the bytes that arrive, never from
  its announced length.
- **What is forwarded**, the gateway's rules from spike S1b. Methods `GET`, `HEAD`, `POST`, `PUT`,
  `PATCH` and `DELETE` (a WebSocket opens with `GET`). Paths under `/api/` with no dot segment, empty
  segment, backslash, control character, space, fragment, or encoded slash, backslash, dot or NUL.
  **One hop only**: nothing under `/api/servers`, `/api/server-links` or `/api/forward`, where the
  forwarding routes belong. The entry daemon refuses the rest with `bad-path`, and the target again.
- **Headers pass an allowlist.** To the target's core: `accept`, `accept-language`,
  `cache-control`, `content-type`, `if-match`, `if-modified-since`, `if-none-match`,
  `last-event-id`, `range` and `sec-websocket-protocol`. Back to the entry core: `accept-ranges`,
  `cache-control`, `content-disposition`, `content-language`, `content-range`, `content-type`, `etag`,
  `last-modified`, `location`, `retry-after`, `sec-websocket-protocol`, `vary` and
  `x-accel-buffering`. No `authorization`, cookie, `set-cookie`, origin, host or length travels, and a
  value with a line break or NUL is dropped.
- **Bodies.** A request body holds at most 64 MiB (`--forward-max-body`): over it, the entry daemon
  answers `too-large` and resets the stream, and the target's daemon checks the same limit. Answers
  have no limit, so an event stream runs as long as both sides want. Each side reads only as fast as
  the other writes: 16 frames are queued, then QUIC's flow control holds.
- **Over a relay path** (plan §7.6d, spike S1 remote: n0's public relays carried about 120 KiB/s
  per pair of devices, both ways together). Each daemon checks its own end of the forwarding
  connection when a request starts:
  - **Paced.** What a daemon sends to the device is paced to `--relay-forward-rate` (64 KiB/s by
    default, half the measured rate; 0 turns it off), shared by every stream to that device. A body
    piece goes out in pieces of 16 KiB, each waiting its turn, so the device's session frames are
    never queued behind a megabyte. Through a relay named by URL (the person's own) the default
    is 4 MiB/s ([The person's own relay](#the-persons-own-relay)).
  - **Large bodies refused.** A body over `--relay-max-body` (4 MiB by default, never above
    `--forward-max-body`) is refused with `too-large-for-relay`: a request body by both daemons, an
    answer by the target's daemon before the head when its `content-length` says so, else once it
    gets there. An event stream (`text/event-stream`) and a WebSocket are never cut. The gateway
    answers `413 forward.too-large-for-relay`.
  - **The core is told.** `forward.open` answers `{device, name, via, slow}`: `via` is `relay` or
    `direct`, `slow` true through a relay. `forward.accept` carries `via` too. The core's
    `ForwardResponse` keeps both, and `GET /api/me/devices` carries each online device's `via`, so
    the person sees that a device is reached through a relay before asking it for a large answer.
- **Leaving.** The entry core closing its socket before the answer's end (a browser that went away)
  resets the stream, and the target's daemon closes its core's socket at once: an event stream does
  not wait for its next write to find out. A connection to the device lost mid-answer (closed,
  timed out, reset) ends it with `connection-lost`; any other break on the device's side with
  `forward-failed`, and a target core that leaves before its answer's end with `target-failed`. The
  entry core asks a GET or HEAD without a body once more on `connection-lost` before its head, and
  reads a page of JSON whole first so a loss inside its body is asked again too (`retryWhenLost`).

### Who asks: the claim

A forwarded request reaches the target's core as **the person, through device D**, the actor
`device:<id>` (plan §7.6c):

- The target daemon puts the claim in its answer to `forward.accept`: `from: {person, device,
  deviceName}`, the device the QUIC handshake proved and admission checked, with its name from the
  device list.
- **The core knows the claim comes from its own daemon** because it arrives on the daemon's Unix
  socket. Only this user reaches that socket (the private directory, mode 0600 and `SO_PEERCRED`,
  [The JSON-RPC API](#the-json-rpc-api)), and the core dialled it itself after checking the file is a
  socket of this user's. The claim never arrives over HTTP, so nothing from the network can carry it.
- **No header can pass for it.** The allowlist drops every other request header on the target
  daemon, so an `x-claudio-device` or an `authorization` from the entry side never reaches the core.
  The routes take the actor from the claim, never from a header.
- The daemon holds no credential of the core's. The spike's daemon held the owner's token, which was
  worth the whole account.

### The version range

The core announces the range it answers, `{current: API_VERSION, min: API_VERSION_MIN}`
([mesh-devices.md](mesh-devices.md#the-version-range)), with `forward.serve`. The daemon sends it to the
person's other devices with its status, and `presence.list` shows it as each device's `apiVersion`
(null while its core does not serve). `forward.open` carries the `apiVersion` the entry's web speaks:

- the entry daemon refuses it at once (`version-mismatch`, the message naming the side to update)
  when the device's range, as last heard, does not hold it;
- the target's daemon checks it again against its own core's range, which is the one that counts.

A device out of range is reported (`apiFit` in the core reads `presence.list`), never half-used.

### Capacity

Plan §7.5, "Resources". The core sends `capacity.report {cpus, load1, memTotalBytes,
memAvailableBytes, runSlots, runsActive}`, which the daemon checks (at least one CPU, a finite load,
available memory at most the total), stamps with `atMs`, and sends with the next heartbeat.
`presence.list` shows each online device's latest reading as `capacity`, with `runSlotsFree`. Only
admitted device sessions carry it, so only the person's own devices see it. `MeshHost` reports it
while the daemon runs enrolled, and placement reads it ([mesh-placement.md](mesh-placement.md)); the
reading carries no project list, so placement asks for that through the gateway.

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

## The "My devices" space

A log of the person's own, beside the profile, keyed by repository and carried only between the
person's own devices: the space behind the "My devices" tab and the `own_*` tools
([plans/my-devices-channel.md](plans/my-devices-channel.md), work item W1). Other people's devices
never receive a byte of it: no op, no ciphertext, no metadata. This is the daemon's part
(`src/mine.rs`, the frames in `src/wire.rs`, the wiring in `src/daemon.rs`). Its socket methods follow the
plan's protocol table ([plans/my-devices-channel.md §4.6](plans/my-devices-channel.md#46-the-socket-protocol-between-the-core-and-the-daemon)),
which the core's guards and the fake daemon follow too. The core gives the
payloads their meaning.

- **Who takes part.** Its frames go only on the device ALPN, after admission: a certificate of the
  same person, for the key the handshake proved, not revoked. A member of a shared project is never
  admitted there, and the project ALPN carries none of it.
- **A scope** is one repository: the BLAKE3 keyed hash, under the space key, of the share key the
  core computes for it (its normalised remote, `shareKeyFor`). Every clone and worktree of the
  repository on the person's devices is the same scope, and neither a file name nor a frame names a
  repository. Each method takes either `scope` (64 hex digits) or `shareKey`, which the daemon hashes
  and never keeps; `mine.status {shareKey}` answers the scope id.
- **The space key** is `blake3::derive_key("claudio-mesh 2027 mine key v1", profile key)`: every
  device that holds the profile key has it, with no new handover. It is never written. It seals the
  payloads; scope ids are hashed under a key of their own, `blake3::derive_key("claudio-mesh 2027
  mine scope v1", space key)`, so sealing and naming never share a key.
- **An op** is `{v, scope, device, seq, prev, atMs, c, chat, sealed, sig}`. `device` wrote it and
  signed it over `claudio-mesh/mine-op`; `seq` and `prev` (the hash of the author's op of seq − 1 in
  that scope) make one chain per author and scope; `atMs` and `c` are a hybrid logical clock; `chat`
  tags an op an agent made. `sealed` is XChaCha20-Poly1305 under the space key, with the author,
  scope and seq as associated data, and opens to **one JSON object the core interprets**
  (`{kind, …}`: `post`, `reply`, `message`, `note`, `ack`, `claim`, `release` in the first version).
  The daemon never reads it, so a new kind is a core change and an older daemon stores and forwards
  what it does not understand.
- **On disk** (`<data dir>/mine/`, 0700; files 0600): per scope, one `<device>.log` per author
  (frames of `[length u32 LE][postcard]`, appended and synced before the call returns, so an op of
  this device is on disk before it leaves it) and its `<device>.idx` (the author's head, floor and
  gaps, and the offset of every 1,024th op, so "from seq N" is a seek). `state.json` keeps the clock,
  each author's head and floor per scope, the forks found, and the retention in force. No key and no
  plaintext. The space runs on a thread of its own, so no lock is held and no runtime worker waits
  while a file is read or written. On start every log is checked again from its first byte, not only
  past what its `.idx` covers: each frame must read, follow the chain, and the signature of the last
  op of each run (before a gap, and at the end) must verify, which through the chain vouches for
  every op before it. What does not check out is cut off at the first op that fails; an `.idx` that
  differs from what the log holds is written again; a temporary file a crash left mid-rewrite is
  removed, its log whole. No author's head falls below the one `state.json` keeps: what a cut took
  becomes a gap, which `mine.read` reports, so this device never signs a seq it may already have sent.
- **A write that fails** (a full disk, a failed sync) is cut back off the log at once, so the log
  never holds bytes memory does not know, the op takes no seq and the call fails with `bad-state`.
  When even the cut fails, that log takes no more writes (its own ops or a peer's) until the daemon
  starts again and its scan cuts what was left. `mine.read` never moves a cursor past a frame it
  could not read: it stops before it, and the next start cuts the damage and reports it as a gap.
- **Head and floor.** For each author the head is the highest seq held or ever held (and its hash),
  the floor the lowest still held. Clearing or retention drops ops and keeps the head, so a summary
  never asks again for what was dropped and the author's next op chains to that head.
- **The run check and the anchor.** An op is taken when it is well formed, its signature verifies,
  its author is a device of the person's list, its payload opens (when the key is here), and it
  follows the author's head (`seq = head + 1`, `prev` = the head's hash). An op further on is not
  taken, and what lies between is asked for. A device whose head is below a peer's floor
  (`head < floor − 1`) takes the first op that peer serves as an anchor, on its signature, and checks
  the chain from there; the read reports the gap ("older posts were cleared").
- **Clocks.** An op whose clock is more than 10 minutes ahead of this device's wall clock is refused
  (it is taken once the time comes and it is offered again), and an op's clock more than 60 s ahead
  is never taken on as this device's own: the project log's two bounds (`MAX_FUTURE_MS`,
  `hlc::MAX_DRIFT_MS`). One device with a wrong clock does not drag the others into the future.
- **A restored device holds its writes** (the owner's ruling on the review's M1). A device restored
  from a backup, or a data directory copied to a second machine, would sign a second op at a seq
  its chain already used. So every start holds `mine.append` (`held`, and `mine.status` says
  `held: true`) until this run has caught up with another device of the person: that device's
  summary came whole, and every op of this device's own chain it named above this device's head was
  taken. The ops a restored device lost come back that way, and it goes on from them. A device that
  had no other device of the person when it started (a first device, or one not enrolled yet) is not
  held, nor one whose other devices were all revoked. `mine.held {held: false}` says when writes go.
  The core holds a write until then.
- **Forks are found and reported, never resolved.** Two ops one author signed at the same seq (the
  hold did not apply, or a copied directory ran beside its original) are found when an op arrives
  at a seq held here with another hash, when an op names another op than the head as its `prev`,
  or when a peer's summary gives another hash for a head this device holds (the daemon then asks for
  that op, and its signature proves the fork). Each scope in `mine.status` lists them as `forks:
  [{device, seq, here, there, atMs}]` (the first found per author, kept across restarts), and the
  other op is never taken. A device that finds a fork of its own chain writes no more in that scope
  (`forked`): enrolling it again as a new device starts a new chain.
- **A revoked device's ops** are kept, summarised, served and relayed like any other, and left out of
  `mine.read` (`hidden: [{device, ops}]`) and of `mine.changed`, whatever order the revocation and the
  op arrived in, as the profile does. Every device thus ends with the same ops and shows the same
  stream. A revoked device is refused at admission, and a device that learns of a revocation closes
  its session at once.
- **Sync.** A daemon announces the space with `Ctl::Status.mine` (a trailing field, read as
  `trailing`), and the four frames go only to a peer that announced it: a daemon of before would end
  the session on a variant it cannot decode. Once a peer announced it:
  - each side sends `MineSummary {scopes: [(scope, [(device, floor, head, head hash)])], last}`, at
    most 256 scopes a frame, the last one marked (a single empty frame when it holds nothing), so the
    other knows when it has heard it all;
  - for each author whose head there is above its own, a device asks `MineWant {scope, device,
    after}` (eight at a time per peer); the peer answers `MineOps {scope, device, ops, more: Some(_)}`
    with at most 512 ops and about 3 MiB, and the asker asks again from its new head while `more`. A
    slow device is never flooded, and a dropped session resumes from the asker's own head;
  - **back-pressure:** a session reads on at once, so the frames a peer sends wait for the space's
    thread behind a gate instead of an open queue: at most 12 `MineOps` of one peer (and 32 of all
    peers together) and 16 `MineWant`s of one peer (64 together) wait at a time. A `MineOps` past it
    is dropped and what it carried is asked for again by a want; a `MineWant` past it is dropped (an
    honest peer keeps eight in flight). A peer's catch-ups are capped at 32,768 `(scope, author)`
    pairs. A device of mine that floods costs this daemon at most those frames' memory;
  - a new op goes at once to every peer that announced the space as `MineOps {more: None}`, and what
    is new on a device goes on to its other peers, so a device reaches a third one it has no session
    with. A new op that does not follow the head is dropped and fetched by a want;
  - `MineSignal {scope, payload}` carries the core's ephemeral messages (presence, topic claims): at
    most 16 KiB, through the project signal's token bucket (a burst of 256, 16 a second per session),
    never logged and never relayed.
- **Bounds, always on** (they bound one item or one frame, never use): a sealed payload of 64 KiB, a
  chat id of 256 bytes, 512 ops and about 3 MiB per `MineOps`, 256 scopes per `MineSummary`, about
  4 MiB of ops per `mine.read` answer (always at least one op, with `more`), so a page of long posts
  stays far under the core's 8 MiB line, the signal's 16 KiB and bucket. The text bound (32 KiB) and the topic's shape are the core's, which
  reads the payload.
- **Retention, off by default.** Nothing is dropped unless the core sets it with `mine.configure`:
  `retention: {maxAgeDays, maxOpsPerScope, maxScopes}`, each a positive integer or null for off. When
  on: ops older than N days go; past N ops per scope (all authors together) the oldest go; past N
  scopes the least recently written goes whole. It is applied when set and every 10 minutes after,
  per device, and `dryRun: true` says how many ops it would drop now. A rewrite goes to a temporary
  file renamed over the log, so a crash leaves one or the other.
- **Version skew.** The space's frames are at version 2 (the summary's head hash and `last`); a daemon
  speaks the space only with a peer that announced at least its own version, so a build of version
  1 (never released) is treated as one without the space. A daemon started with
  `CLAUDIO_MESH_NO_SPACE` set stands in for one of before the space in tests: it neither announces
  nor reads it, and counts the space frames it receives (`mine.status` → `framesReceived`).

## The JSON-RPC API

One JSON object per line on the socket. Only the daemon's user reaches it: the daemon binds it only
in a directory of that user's that no one else may write to, sets it to mode 0600, and refuses every
connection whose peer credentials (`SO_PEERCRED`) are another user's, which also covers a client
that connected between the `bind` and the `chmod`. Application errors use code `-32000` with a
stable `data.reason`; bad parameters use `-32602` (`bad-params`).

| Method | Params | Result |
| --- | --- | --- |
| `identity.status` | — | `state` (`new`, `locked`, `unenrolled`, `enrolling`, `enrolled`, `revoked`), `deviceId`, `deviceName`, `person`, `personName`, `holdsPersonKey`, `holdsProfileKey`, `addrs`, `relay`, `qr`, `enrol {state, code?, target?, reason?}` |
| `identity.load` | `deviceKey`, `profileKey?`, `deviceName?`; `personKey?` only from a vault of before the sealing, which seals it | status |
| `identity.readKeys` | `seq`, `proof` (the capability's; the core's process only) | `{deviceKey, personWrapKey, profileKey, holdsPersonKey}`; `personWrapKey` once, after it was made |
| `identity.createPerson` | `personName`, `deviceName` | status |
| `identity.recoverFromFile` | `file`, `passphrase`, `deviceName` | status |
| `identity.exportRecoveryFile` | `passphrase` | `{file}`, once the person confirmed it |
| `signing.list` | — | `{requests: [{id, kind, summary, data, atMs, expiresMs}]}` |
| `signing.confirm` | `id`, `decision` (`approve` or `deny`), `proof` (the capability's; the core's process only), `wrapKey` to approve | `{}` once signed, or the signing's error |
| `devices.list` | — | `{person, personName, devices: [{device, name, enrolledMs, holdsPersonKey, revoked, self, online}]}` |
| `devices.enrolStart` | `qr`, `deviceName` | `{code, deviceId, target}` |
| `devices.enrolOpen` | `ttlMs?` (5 min by default, 10 at most) | `{expiresMs}` |
| `devices.enrolClose` | — | `{}` |
| `devices.enrolPending` | — | `{requests: [{device, name, address, atMs, expiresMs}]}` |
| `devices.enrolApprove` | `device`, `code` (typed by the person), `withPersonKey?`, `replaces?`, `takes?` (`{plugins, mcpServers, userFiles, settings, claudioSettings}`, all five: the new device's first switches) | `{device, name}`, once the person confirmed it |
| `devices.enrolDeny` | `device` | `{}` |
| `devices.revoke` | `device`, `reason?` | `{}`, once the person confirmed it |
| `devices.rename` | `device`, `name` | `{}`, once the person confirmed it |
| `presence.list` | — | `{devices: [{device, name, online, sinceMs, lastSeenMs, rttMs, addrs, apiVersion, capacity, via, kind, mine}]}`; `apiVersion` and `capacity` are null while the device is off or its core has not said, `kind` (`desktop`, `laptop`, `server`) is the last one it said, null when it never did; `mine` is the space version the live session announced (`Status.mine`), null while the device is off or announced none |
| `presence.setKind` | `kind` (`desktop`, `laptop` or `server`) | `{}`; this device's kind, sent with its status. Kept in memory: the core says it each time the daemon runs enrolled |
| `presence.ping` | `device` | `{rttMs}` or `device-offline` |
| `profile.read` | — | `{items: [{item, kind, on, value, source, shared, overrides, conflict}], switches}`: `value` is the effective one here (`source` `shared` or `override`, null when removed); `shared`, each of `overrides` (with `forDevice`) and `conflict` are `{op, device, atMs, origin, removed, value, base}` |
| `profile.write` | `writes: [{item, value?, remove?, scope?: shared\|device, base?, origin?: claudio\|terminal\|applied}]` | `{written: [{item, op}], unchanged, refused: [{item, reason: switched-off\|too-large\|bad-item}]}`; a value equal to the current winner of its scope is `unchanged` |
| `profile.switches` | — | `{plugins, mcpServers, userFiles, settings, claudioSettings, secrets: {item: bool}, confirmed: {item: op}}` |
| `profile.setSwitches` | any of the five kinds, `secrets` (merged; secret items only) | the switches |
| `profile.confirm` | `item`, `op` (null withdraws) | the switches |
| `mine.append` | `scope` or `shareKey`, `chat?`, `payload` (one JSON object, at most 64 KiB; anything else is `bad-params`) | the op as `mine.read` hands it, `{scope, device, seq, op, at: {atMs, c}, chat, payload}`, once it is on disk and sent to the devices that have the space; `held` until this run caught up with another device of the person, `forked` in a scope where this device's own chain forked |
| `mine.read` | `scope` or `shareKey`, `after?` (`{device: seq}`, the core's cursor), `limit?` (500 by default, brought into 1 to 2,048) | `{scope, ops: [{scope, device, seq, op, at: {atMs, c}, chat, payload}], cursor, floors, more, gaps: [{device, from, to}], hidden: [{device, ops}], unreadable}`: ops in clock order; `cursor` is the next call's `after`; `floors` is each author's lowest seq held here; `gaps` are seqs this device no longer or never held that the cursor passed; a page stops at about 4 MiB of ops (always at least one) with `more`, and the cursor never passes a frame that did not read |
| `mine.signal` | `scope` or `shareKey`, `payload` (at most 16 KiB), `to?` (one device) | `{scope, devices}`: the devices it was sent to |
| `mine.status` | `scope?` or `shareKey?` | `{enabled, held, version, holdsKey, scope?, scopes: [{scope, ops, bytes, lastWriteMs, authors: [{device, floor, head, ops}], catchingUp: [{device, author, have, of}], forks: [{device, seq, here, there, atMs}]}], retention, peers: [{device, name, online, space}], framesReceived}`; `held` says this device holds its writes until it has caught up with another of the person's devices; `forks` lists, per author, the first seq at which it signed two ops; a scope named (by id, or by share key hashed under the space key) lists only that scope and answers it as `scope`, which is how the core learns a repository's scope id; in `catchingUp`, `device` is the device pulled from and `author` whose ops; a daemon without the space answers the same shape with `enabled: false`, `version: null` and nothing in it |
| `mine.configure` | `retention: {maxAgeDays?, maxOpsPerScope?, maxScopes?}` (null for off), `dryRun?` | `{dropped, retention}`, or `{wouldDrop, retention}` with `dryRun` |
| `mine.clear` | `scope` or `shareKey` | `{scope, dropped}`: this device's copy goes, each author's head stays |
| `capacity.report` | `cpus`, `load1`, `memTotalBytes`, `memAvailableBytes`, `runSlots`, `runsActive` | `{}` |
| `forward.serve` | `apiVersion: {current, min}` | `{}`, then a `forward.incoming {id}` notification on that connection for each forwarded request; the core serves until the connection closes, and a newer call replaces an older one |
| `forward.accept` | `id` | the first request of a connection of its own: `{from: {person, device, deviceName}, kind, method, path, headers}`, then tunnel frames (the request's body or messages in, the answer out). A request not taken within 5 s is refused `not-serving` |
| `forward.open` | `device`, `kind` (`http` or `ws`), `method`, `path`, `headers?`, `apiVersion?` | the first request of a connection of its own: `{device, name}`, then tunnel frames (the body or messages out, the answer in) |
| `events.subscribe` | — | `{}`, then notifications on that connection |

Error reasons: `bad-params`, `bad-state`, `locked`, `state-mismatch`, `not-enrolled`,
`no-person-key`, `no-such-request`, `wrong-code`, `no-such-device`, `device-offline`,
`wrong-passphrase`, `bad-file`, `enrol-unreachable`, `enrol-failed`, `bind-failed`,
`no-profile-key` (the profile's and the space's methods before another device handed the profile key
over). The space adds `no-space` (a daemon without it), `revoked`, `too-large`, `held` (writes held
until this run caught up with another device) and `forked` (this device's own chain forked in that
scope).
Signatures add `not-the-core` (a request to sign from another process than the core's),
`no-capability` (a confirmation or a key read without the capability's proof, or from another
process), `no-such-signature`, `wrong-wrap-key`, `signature-denied`, `signature-expired`,
`signature-failed` and `too-many-pending`.
Forwarding adds `device-revoked`, `bad-path` and `version-mismatch`, refused before any stream, and,
as an `ERROR` frame inside the tunnel, `not-serving` (the device's core does not serve), `busy` (64
requests already wait for it), `too-large`, `refused`, `bad-frame`, `forward-failed` and
`target-failed`.

Events (notifications whose method is the event's name): `identity.keys {}` (the keys changed: read
them with `identity.readKeys`), `signing.pending {id, kind, summary, data, atMs, expiresMs}`,
`signing.resolved {id, kind, outcome}`, `profile.changed {items, from}` (ops from another device, or a revocation, changed these
items here), `mine.changed {scope, devices, from}` (ops of these authors are new in the scope, or a
clear, a retention or a revocation changed it: read from the cursor again), `mine.held {held:
false, from}` (this run caught up with `from`: writes to the space go), `mine.signal {scope,
device, deviceName, payload}`,
`identity.revoked`, `devices.changed`, `enrol.request {device, name, address, expiresMs}`,
`enrol.resolved {device, name, outcome}`, `enrol.completed {person, personName, device,
holdsPersonKey}`, `enrol.failed {reason}`, `presence.online {device, name}`,
`presence.offline {device, name, reason}`, `presence.refused {device, reason}`, and
`events.lagged {missed}` when a subscriber fell behind (re-read the lists).

No event carries a key: any process of this user that reaches the socket may subscribe. `devices.enrolStart`,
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
| `supervisor.ts` | `MeshSupervisor`: finds the binary, runs it, probes it, restarts it, stops it |
| `service.ts` | `MeshService`: the vault, the state the routes read, and the calls they make |
| `forward-frames.ts` | The tunnel frames: kinds, encoding, `FrameDecoder` |
| `forward.ts` | `ForwardClient` (the entry side), `ForwardServer` and `ForwardInboundHandler` (the target side), `deviceActor`, `apiFit` |
| `capacity.ts` | `readCapacity` and `CapacityReporter`: this machine's reading for `capacity.report` |

### The client

- One JSON object per line. Every connection sends `events.subscribe` first and counts as connected
  only once it answered, so no event of a connection is missed between a call and its subscription.
- Calls carry numeric ids; answers may come in any order. A call fails with a `MeshError` whose
  `reason` is the daemon's `data.reason` (`bad-params` for `-32602`, `rpc` for any other error
  without a reason), `timeout` after 30 s, or `disconnected` at once when no connection is up or when
  it drops with the call in flight. Nothing is queued for a later connection: the caller sees the
  daemon is not there. While the supervisor knows the daemon is not answering (`setUnresponsive`,
  from the first missed liveness probe until an answer or a new connection), a call fails at once
  with `unavailable`, which the routes answer as `503 mesh-unavailable`, instead of waiting 30 s;
  the calls already in flight keep their own timeouts.
- **`probe(timeoutMs)`** sends `core.liveness` (`LIVENESS_METHOD`), a method no daemon knows on
  purpose: the daemon answers an unknown method with `-32601` from a task of its own, with no lock,
  no file and no network, so the answer measures only whether its runtime still runs. Any answer,
  an error included, is `answered`; none in time is `timeout`, a connection that is not up
  `disconnected`. Before a probe counts as `timeout` the answer gets one more turn of the core's
  event loop (`setImmediate`), so a core that was itself busy past the timeout does not blame the
  daemon for an answer already waiting on its socket. The name must never start with `project.`,
  which the daemon hands to the shared projects' code, and the daemon must keep answering a method
  it does not know without taking a lock.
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

- **The binary** is the path a setting names (`binPath`, for the routes' task to wire) or
  `CLAUDIO_MESH_BIN`. When neither names an executable file, `start` answers `unavailable:
  no-binary` and nothing is spawned; the next `start` looks again, so a binary installed later is
  found.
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
- **Liveness**: while a connection is up, the daemon is probed (`probe` above) 10 s after the last
  probe settled, each probe waiting 5 s (`livenessIntervalMs`, `livenessTimeoutMs`,
  `livenessFailures`; the tests set them in milliseconds). Each miss is logged; the first makes calls
  fail at once, and an answer clears that and the count. The third miss in a row logs why, closes
  the connection (the calls in flight fail with `disconnected`, the mesh reads `starting`), kills the
  daemon with SIGKILL and lets its exit go through the restarts above. Just before the kill, on
  Linux, its threads are counted from `/proc/<pid>/task/*/stat` and `wchan` (`meshThreads`: on a
  CPU, waiting on a futex, in disk wait, other); the count is logged and goes on the death
  (`threads`, and a last line of `output`), so the report of a kill says what held the runtime.
  Such kills are also counted on their own: at least 35 s pass between two, so the five restarts a
  minute never see them, and a daemon that froze at every start was killed every 46 s for hours
  without the person seeing why (CLAUDIO-3; the freeze reproduced was a large first refs round that
  decoded and took its ops in on a runtime worker, under one lock, see mesh-projects.md). Three
  kills within 15 minutes give it up as `kept-dying`, about 2.5 minutes after the first freeze; a daemon that then answered every probe
  for 10 minutes has its earlier kills forgotten, so a rare freeze is still restarted each time
  (`UNRESPONSIVE_DEATHS`, `UNRESPONSIVE_WINDOW_MS`, `ANSWERED_RESET_MS`). Why these numbers: a healthy daemon
  answers the probe in well under a millisecond, since it only needs one of its runtime's workers
  free, so 5 s is thousands of times that; three misses in a row, the first and the last sent 30 s
  apart, mean no answer at all for at least 35 s, which one slow fsync, a swap storm or a moment of
  load on a slow machine does not reach. A frozen daemon is restarted 35 to 45 s after it froze,
  and calls stop waiting within 15 s. A process stuck in the kernel (an `fsync` in uninterruptible
  sleep) dies only once that call returns: until then calls keep failing at once and the mesh reads
  `starting`. This came from a desktop where every `GET /api/me/devices` answered `504` after 30 s,
  again and again, while the daemon's two runtime workers were parked writing its state under a lock.
- **Stop**: stdin closed and SIGTERM, SIGKILL after 3 s, and `stop` waits for the exit. The daemon
  removes its socket.
- **The relay's token**, when one is to be sent, goes in `<data dir>/relay-token` (0600), written
  just before each start and removed once the daemon answers, when it exits and at stop
  ([The person's own relay](#the-persons-own-relay)).

### The service and the vault

The keys live in the vault (`secrets.json`, entry `claudio-mesh`: `deviceKey`, `profileKey` and
`personWrapKey`, hex), and the person key, sealed under the wrap key, in the daemon's data directory:

- **Only a sealed vault.** When the vault writes plain values (an install without
  `CLAUDIO_SECRET_KEY` or a key file), `start` answers `unavailable: vault-unsealed` and starts
  nothing: the keys would sit on disk in clear. The desktop app and the Docker image have a key.
- **The capability.** The supervisor makes 32 random bytes at every start of the daemon, runs it
  with `--confirm-key-stdin` and writes them as stdin's first line; the service makes its proofs
  with them (`node:crypto`'s HMAC-SHA256). They are never logged or passed on.
- **Saved before the answer.** `createPerson`, `recoverFromFile` and `enrolStart` read the keys
  (`identity.readKeys`) and write them to the vault before they return, and an `identity.keys` event
  is answered the same way. A wrap key comes once, so one already kept stays while the daemon holds
  the person key; writes are chained, and an unchanged entry is not written again.
- **Never passed on.** No result carries a key, and `identity.keys` is not among the events the
  service emits.
- **Handed back at every connection.** The service reads `identity.status`; when the state is
  `locked` (or `new` while the vault holds keys: the daemon's state file was lost), it calls
  `identity.load` with the device and profile keys and the host name as the device name, and the
  person key only from a vault of before the sealing, then reads the keys back: the clear person key
  is dropped from the vault once a wrap key replaces it.
- **Signatures.** `signatures()`, `approveSignature(id)` (with the wrap key from the vault) and
  `denySignature(id)`; the calls that sign (`exportRecoveryFile`, `enrolApprove`, `revoke`,
  `rename`, and the shared projects' `project`) wait up to 120 s for the person's confirmation. Only then does the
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
| `enrolPending()`, `enrolApprove(device, code, {withPersonKey?, replaces?, takes?})`, `enrolDeny(device)` | `devices.enrol*` |
| `signatures()`, `approveSignature(id)`, `denySignature(id)` | `signing.list`, `signing.confirm` |
| `revoke(device, reason?)`, `rename(device, name)` | `devices.revoke`, `devices.rename` |
| `presence()`, `ping(device)`, `setKind(kind)` | `presence.list`, `presence.ping`, `presence.setKind` |
| `reportCapacity(reading)` | `capacity.report` |
| `socketPath` | — (forwarding opens connections of its own on it) |

A call while the mesh is `stopped` or `unavailable` fails with reason `unavailable`.
`on(listener)` receives the daemon's events (all but `identity.keys`) and `{event: 'status'}` on
every change of the status.

### Forwarding, the core's side

Nothing mounts it yet: the routes, `MeshHost` and `Core`'s wiring belong to another round.

- **`ForwardClient({socketPath})`** is the entry side.
  - `request(device, {method, path, headers, body, signal})` resolves with the answer's `{status,
    headers, body}` once its head arrives. The body is a `Readable` that holds the tunnel back while
    it is not read; destroying it, or aborting the signal, gives the request up on both devices.
  - `socket(device, {path, headers})` resolves with a `ForwardSocket` (`send`, `close`,
    `onMessage`, `onClose`) once the device's core answers `101`, and rejects with `not-upgraded`
    otherwise.
  - Every refusal is a `MeshError` with the daemon's reason. Each request opens a connection of its
    own to the daemon's socket, after the same ownership check as the client's.
- **`ForwardServer({socketPath, handler})`** is the target side. It calls `forward.serve` on every
  connection, so a restarted daemon is served again, and takes each `forward.incoming` with
  `forward.accept`. The handler gets a `ForwardInboundRequest` (`from`, `actor: device:<id>`, `kind`,
  `method`, `path`, the allowlisted `headers`, and the body as a `Readable`) with:
  - a `ForwardReply` (`head`, `write` resolving under backpressure, `end`, `fail`, `closed`,
    `onClose`), or
  - for a WebSocket, a `ForwardUpgrade` (`accept` returning a `ForwardSocket`, or `refuse(status)`).

  A handler that throws before its head answers `target-failed`. Without a `socket` handler a
  WebSocket is refused with 404.
- **`apiFit(range, speaks = API_VERSION)`** is `ok`, `device-too-old`, `this-too-old` or `unknown`,
  so the switcher can show a device out of range instead of opening it.
- **`CapacityReporter({report, runs})`** reports `readCapacity` every 5 s, and on `reportNow()`.

### Tests

- `packages/core/test/mesh-forward.test.ts`: the tunnel frames whole and split; the version range
  and the actor; a capacity reading; and `ForwardClient` and `ForwardServer` against a fake daemon:
  a refusal, an error frame, a body both ways and a streamed one, an answer broken off, an asker that
  leaves and an aborted request, a WebSocket and one not upgraded, a served request with its claim,
  and a WebSocket message that arrives before the accept.
- `packages/core/test/mesh-forward-daemon.test.ts`: two real daemons through `MeshService`. The
  binary comes from `CLAUDIO_MESH_TEST_BIN`, then `CLAUDIO_MESH_BIN`, else `cargo build`, else a local
  build newer than the crate's sources; in CI only a given or fresh local binary runs it. It covers a
  page, the claim and the headers that reach the target, a page measured against a direct local HTTP
  request, 16 MiB both ways, an event stream, a WebSocket echo, the target's core restarted
  (`device-offline` while it is off), and the target revoked (its stream ends and it is refused both
  ways).
- `packages/core/test/mesh-client.test.ts`: the client against a fake socket server: results and
  error reasons, notifications, events split across writes, answers out of order, timeouts, a
  connection dropped and a server gone and back, answers and events of the wrong shape, and a
  socket of another user that is never written to.
- `packages/core/test/mesh-service.test.ts`: the supervisor and the service over a fake daemon (a
  Node script written at run time): no binary, an unsealed vault, keys sealed on disk and absent
  from results and events, a `SIGKILL`ed daemon restarted and handed its keys, a stop that ends the
  process and its socket, keys missing or refused, a daemon given up as `kept-dying`, the
  socket of a data directory whose path is too long, in a private directory, and liveness: a daemon
  frozen with `SIGSTOP` whose calls fail at once with `unavailable` after the first missed probe and
  which is killed and started again after the last, one paused and resumed twice that keeps running
  with its misses counted from zero each time, and a probe answered while the core's own loop was
  busy past its timeout that counts as answered; a daemon that connects and never answers the
  probe, at production's proportions (the cycle outlasting the crash window), given up as
  `kept-dying` after three kills with no fourth start and its threads on each death, one that
  answered long enough between kills restarted again, and the thread count read from a fake
  `/proc`.
- `packages/core/test/mesh-daemon.test.ts`: the real daemon, built with `cargo build` when cargo is
  on the `PATH` (or taken from `CLAUDIO_MESH_BIN`), skipped otherwise. With `CI` set (CI, and
  Sluice's gates) it runs only when `CLAUDIO_MESH_BIN` is set or a local build left a binary,
  because a cold build outlasts the runner's per-file timeout; S3 adds
  the Rust job that builds the binary and runs it there. Three services on loopback
  with relays off: a person created on A and its recovery file exported, A's enrolment window
  opened, B enrolled by the code typed on A (a wrong code refused first), both online, B's core
  restarted and B back online from its vault, and C recovered from the file
  (after a wrong passphrase is refused). About 1.5 s with the daemon already built; a cold debug
  build took 3 min 42 s on PC-Yeyo.

## Tests and measurements

`tests/signing.rs` adds five integration tests for the person key's signatures: two daemons, where
enrolling a device waits for the confirmation and signs nothing before it; a confirmation without
the capability refused (a wrong proof, another secret, a wrong wrap key) and a refused one signing
nothing; a daemon started by `sh`, so that the test is not its parent, refusing to sign, confirm or
hand over the keys even to the right secret; an expired request; and a person key in the clear
sealed at the first start, with the recovery file still working. The daemon's unit tests
(`daemon::tests`) check that nothing is signed before the core's confirmation, a denied or expired
signature, the pending cap and the key reads; `personkey.rs` and `signing.rs` test the sealed file
and the proofs. The integration harness confirms every signature from the test process unless a
test turns that off.

`tests/forward.rs` adds six integration tests for forwarding:

- a page, the claim, a large body, an event stream and a WebSocket;
- the version range and the capacity;
- a revoked device refused, with a stream it had open ended and its key refused at admission;
- a target killed and restarted;
- over a relay path (`--assume-relayed`): `presence.list` and `forward.open` say `relay`, 240 KiB
  paced at 1 MiB/s takes about 240 ms, and bodies over the relay's limit are refused with
  `too-large-for-relay` (an answer with a length before its head, one without when it gets there,
  a request body), while an event stream and a smaller body pass;
- on a relay path, a device stopped (`SIGSTOP`) for 5 s stays online, with no `presence.offline`.

The daemon's unit tests check that any data counts as a sign of life and that a relay path's
window is 15 s (`Liveness`).

`tests/mine.rs` adds six integration tests for the "My devices" space, with real daemons on
loopback:

- Jose on two devices and Ana on one, sharing a project with a live session: a post reaches Jose's
  other device (about 5 ms on loopback), in the shapes of the plan's protocol table (`at` nested, the
  payload one JSON object, text refused, `floors`, `version`, `catchingUp` per scope, and `presence.list`
  saying `mine: 1` for the device that announced the space), a reply comes back and a signal arrives; Ana's daemon
  receives no space frame, and no file under her data directory (her project log included) holds the
  text, the scope id, a slice of the sealed op or its hash; Jose's own disks hold no plaintext;
- a device off while 1,500 ops are written catches up from a third device, with the writer off, in
  pages, and finishes after that third device's session is dropped mid catch-up (in the run recorded
  here it held 812 of 1,800 when the session was killed; the drop's moment depends on timing);
- a revoked device is refused and gets nothing new; a device unaware of the revocation takes its op
  and relays it, and the device that knows keeps it and leaves it out; once the revocation reaches the
  relay, it closes the session and leaves the op out too;
- a daemon without the space (`CLAUDIO_MESH_NO_SPACE`) gets no frame of it and keeps its session, and its
  `mine.status` has the shape of one with the space, empty;
- a device whose `mine/` is restored from a backup while its other device is off says `held: true`
  and refuses `mine.append` with `held`; once the other device is back it takes the two ops it lost,
  `mine.held` fires, it writes op 4 on that chain and neither device reports a fork;
- 300 posts of 32 KiB come back from `mine.read` (asked 512 at a time) in pages under 6 MiB a line.

`apps/api/test/my-devices-daemon.test.ts` runs the same space through real cores over these daemons, and
runs every `mine.*` call against the fake daemon too, failing when the two answer different fields or
types ([mesh-fake-daemon.md](mesh-fake-daemon.md#my-devices)).

`mine.rs`'s unit tests check sealing and opening, a tampered or foreign op, a revoked author left
out in either order, the run check, the anchor above a floor, a clear that keeps the head, retention
by age, by count and by scope each off by default (10,000 ops older than 30 days stay with no
`mine.configure`), an atomic rewrite, the `.idx` rebuilt when missing or bad, a forged op cut on
load, 300 scopes in two summary frames and a catch-up in pages of 512. The security review of
2026-12-26 added: a read page of 300 long posts cut at about 4 MiB; an injected short write and an
injected failed sync that leave the log as it was and take no seq; a log whose cut fails refusing
further writes until it opens again; a head that never falls below `state.json`'s after a lost tail;
a garbled frame inside what the `.idx` covers that stops the cursor and is cut at start as a gap; a
restored device's second op reported as a fork on both sides and across a restart; an op from 2099
refused and a clock never dragged forward; the scope key apart from the sealing key; and the gate's
bounds. A daemon test holds the space's thread and floods one device's `MineOps`: at most 12 jobs
wait, and another device still gets through. `wire.rs` checks that a
`Status` with the space and one without it are read both ways.

`forward.rs` and `capacity.rs` have unit tests of their own. The timings are in
[reports/mesh-forwarding.md](reports/mesh-forwarding.md).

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

What builds where. Every build uses the `dist` profile and the one toolchain pin of
`.github/actions/mesh-rust`, through `.github/actions/mesh-binary`, which caches the binary under a hash of
the crate's sources.

| Target | Runner | Built by | Where it goes |
| --- | --- | --- | --- |
| linux x64 | `ubuntu-latest` | `mesh.yml`, and `ci.yml`'s `mesh-build` for the tests | the .deb and the AppImage, a release asset |
| linux arm64 | `ubuntu-24.04-arm` | `mesh.yml` | a release asset |
| macOS arm64 (`aarch64-apple-darwin`) | `macos-latest` (Apple silicon) | `mesh.yml` | a release asset |
| any, in the image | the Dockerfile's `mesh` stage | `image.yml` | `/app/mesh` |

The release assets are `claudio-mesh-<version>-<os>-<arch>` (`linux-x64`, `linux-arm64`, `darwin-arm64`)
and a `.sha256` of each, attested and attached to the draft release; the run keeps the binary as the
artifact `claudio-mesh-<os>-<arch>`, in a tarball that keeps the execute bit. A macOS build that fails
fails `desktop.yml`'s `mesh` job, so a release stops before `publish`.

The macOS binary is a release asset only: it is not signed or notarised, and nothing packages for macOS.
The crate needs no `cfg` for it. The socket's peer check uses tokio's `peer_cred`, which is `SO_PEERCRED`
on Linux and `getpeereid` on macOS, `geteuid` comes from `libc`, and the rest is POSIX. The core finds the
binary by the name `claudio-mesh` on every platform (`packages/core/src/mesh/supervisor.ts`: the setting,
the packaged folders, `CLAUDIO_MESH_BIN`, the `PATH`), so a downloaded `darwin-arm64` asset is renamed to
that name, or pointed at by the setting or the variable. The macOS build was not run: no macOS machine and
no `aarch64-apple-darwin` target were available when it was written.

Where each artifact carries it, all of it found by `packagedMeshBinaries` without a setting:

| Artifact | Path | Put there by |
| --- | --- | --- |
| Docker image | `/app/mesh/claudio-mesh`, next to the bundle in `/app` | the Dockerfile's `mesh` stage, copied after the bundle step (which clears `dist/mesh`) |
| Server bundle (in-app update) | `mesh/claudio-mesh` in the tarball, `<version>/mesh` once unpacked | the bundle is cut from `apps/api/dist`, which holds the image's copy; the manifest hashes it and the execute bit survives `tar` |
| Electron, .deb and AppImage | `<resources>/mesh/claudio-mesh` (`/opt/Claudio/resources/mesh` in the .deb), beside `<resources>/server` | `electron-builder.yml`'s `extraResources`, from `apps/api/dist/mesh`, which the bundle script stages from `CLAUDIO_MESH_BIN` |

`desktop.yml` refuses a package without it (`test -x` on the unpacked tree, `dpkg-deb -c` for the .deb's
mode) and `apps/api/test/packaging.test.ts` pins the whole chain: the staging, the image's stage and its
copy order, the Rust version shared by the image and CI, the desktop entry and the workflow's checks. A
local `pnpm --filter @claudio/api bundle` with `CLAUDIO_MESH_BIN` set to an executable stages
`dist/mesh/claudio-mesh` with mode 0755 (run once to confirm; the Rust build itself and `docker build`
were not run for this check). The image and the desktop packages are x64 only (the image is amd64 only, the
AppImage and .deb have an `x64` target), so the linux arm64 and macOS arm64 binaries are release assets
and nothing packages them.

## Not done yet

- Wiring `MeshService` into `Core` (the setting for the binary's path, the start, the stop in the
  shutdown) and its routes; the *Me* page and the enrolment screens (they wait for their design
  round: "add a device" opens and closes the window, lists requests by name and asks the person to
  type the code from the new device's screen, [finding 5](#security-review)), and §7.6's profile
  questions at enrolment.
- Runs across networks: relays and NAT traversal are configured but only tested with relays off on
  loopback; a device on another network is reached only through the relay URL it announced.
- Cancelling a waiting `enrolStart` (it ends when the request expires or is denied).
- For forwarding:
  - the routes, the device switcher, and `MeshHost` and `Core`'s wiring (mounting `ForwardServer`'s
    handler on the routes with the `device:<id>` actor, and `CapacityReporter`'s run slots);
  - aggregated views, and placing runs by capacity;
  - forwarding across networks through a relay, which is configured but measured only on loopback
    ([reports/mesh-forwarding.md](reports/mesh-forwarding.md)).
- The profile: its wiring into `Core`, the routes and screens, three-way merge of text files and
  rotating the profile key after a revocation ([mesh-profile.md](mesh-profile.md#not-done-yet)).

## Related

[[plans/people-projects-mesh.md]] · [[mesh-profile.md]] · [[reports/mesh-s1-lan.md]] · [[reports/mesh-s1b.md]] · [[reports/mesh-forwarding.md]] · [[mesh-devices.md]] ·
[[security-model.md]] · [[decisions/mesh-person-key-sealed.md]]
