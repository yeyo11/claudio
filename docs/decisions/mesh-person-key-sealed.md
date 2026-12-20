---
created_at: 2026-12-19T12:00:00Z
updated_at: 2026-12-19T20:00:00Z
tags:
    - decision
    - mesh
    - security
    - keys
    - people
---
# Decision: the person key is sealed at rest and signs only what the person confirms on that device

Decided by the owner on 2026-12-19, answering the question the device gateway's review left open
(PR #294, [mesh-devices.md](../mesh-devices.md#threat-model)): code a device runs on another reaches
that device's daemon socket, and through it the person key.

## The decision

**The daemon never holds the person key in the clear. It decrypts it only to sign, and every such
signature needs a confirmation made on that device by the person.** That covers everything the
person key signs: enrolling a device (its certificate and the list entry), revoking or renaming one,
the recovery file (which carries the key), and a shared project's owner entries (creating it, an
invite and its ticket, removing a member or changing a role, the project's policy and approval
rule).

## What was built

### At rest: a sealed file and a wrap key in the vault

- `person-key.json` in the daemon's data directory holds the person key sealed with
  XChaCha20-Poly1305 under a random 256-bit **wrap key**. The header (format, version, person,
  device, cipher) is the associated data: a file copied to another device or edited does not open
  (`crates/claudio-mesh/src/personkey.rs`).
- The daemon **does not keep the wrap key**. It hands a new one to the core once (`identity.readKeys`),
  and the core keeps it in its vault (`secrets.json`, entry `claudio-mesh`, `personWrapKey`), sealed
  there with the vault's key: Electron's `safeStorage`, so the operating system's keyring, on the
  desktop; `CLAUDIO_SECRET_KEY` or `secret.key` on a server and in the Docker image (the headless
  profile). The mesh still refuses to run with a vault that writes plain values.
- The two halves live apart: a copy of the daemon's data directory, or of the vault, alone opens
  nothing.

### In use: a pending signature, confirmed through a capability only the core holds

- A method that would sign checks its request, then queues it as **pending** with what would be
  signed in words (`summary`) and as data (`data`, by `kind`), emits `signing.pending`, and waits.
  Nothing is signed meanwhile. At most 8 wait at once (`too-many-pending`); each expires after 90 s
  (`--signature-ttl-ms`), or sooner when the enrolment request it belongs to expires, and is then
  refused (`signature-expired`); the person may refuse it (`signature-denied`). A refused or expired
  enrolment refuses the request itself too.
- **The capability**: 32 random bytes the core makes at every start of the daemon and writes as the
  first line of the daemon's **stdin** (`--confirm-key-stdin`), a pipe only the core holds. It is
  never in an argument, the environment, a file or a log, so no child process of the core (a chat,
  an MCP server, a hook) inherits it, and `ps` does not show it.
- **The core's pid**: the daemon takes the pid of its parent at start; every connection's peer pid
  comes from `SO_PEERCRED` (`LOCAL_PEEREPID` on macOS). A request to sign, a confirmation and a read
  of the keys are refused from any other process (`not-the-core`, `no-capability`), whatever proof
  it carries. A pid the kernel does not report is refused too.
- `signing.confirm {id, decision, proof, wrapKey?}`: `proof` is HMAC-SHA256 under the capability of
  `claudio-mesh/confirm\0<id>\0<decision>`, so a proof answers one request and one decision; the
  secret itself never crosses the socket. Approving carries the wrap key from the vault: the daemon
  opens the sealed key, hands it to the request that waited, which signs and drops it (the key is
  zeroized on drop). A wrong wrap key leaves the request waiting (`wrong-wrap-key`).
- `identity.readKeys {seq, proof}` is the only way keys leave the daemon, with a proof over a number
  larger than any used before. The `identity.keys` event carries no key any more: any process that
  reaches the socket may subscribe to events (before this change, the event handed the person key to
  every subscriber on an enrolment).
- **In the core**, `GET /me/signatures`, `POST /me/signatures/:id/approve` and
  `POST /me/signatures/:id/deny` are the person's (`access: person`): a chat's token is refused
  (`chat-forbidden`), and so is another of the person's devices through the gateway (`device:*`,
  `forward.device-forbidden`). `mesh.signature` says when one waits and how it ended, on the owner's
  stream only. The route that asked waits, then answers as before.
- Never over iroh: no frame of any ALPN confirms anything, and a request forwarded from another
  device reaches the core as `device:*`, never the daemon's socket.

### Migration and recovery

- A device of before this change has the person key in its vault, in the clear for the daemon. At its
  first start the core hands it over once more (`identity.load {personKey}`); the daemon seals it
  under a new wrap key, the core reads that wrap key and **drops the clear key from the vault**. If
  the vault write is lost, the clear key is still there and the next start seals again.
- The recovery file is unchanged (Argon2id and XChaCha20-Poly1305 under the person's passphrase);
  exporting it is now a confirmed signature, since the file carries the key. Recovering from a file,
  creating a person and enrolling with the person key handed over seal the key at once.

## Why this scheme

- **Why the vault, not a passphrase per signature.** A passphrase typed at each signature protects
  best at rest but is heavy for a person who enrols or revokes from a phone through the API, and the
  owner's decision asks for a confirmation on the device, not a secret. The vault is already where
  every other mesh key lives, and it works on both profiles: the keyring on the desktop, a key in the
  environment on a server. A passphrase could be added later as a second wrap of the same file.
- **Why not the OS keyring from the daemon.** A Rust keyring client (Secret Service over D-Bus,
  Keychain) is a large dependency, has no keyring on a headless server or in a container, and the
  desktop already reaches the keyring through `safeStorage`.
- **Why the wrap key is not kept by the daemon.** Then a confirmation is the only moment the daemon
  can open the key; a daemon bug that leaks memory or answers the wrong caller has nothing to give.
- **Why stdin and the parent's pid, not a token in the environment.** Children inherit the
  environment (a chat runs as a child of the core), and argv is public. A pipe only the parent holds,
  read once, is not inherited and not visible; the pid check stops a process that learnt the secret
  some other way. HMAC-SHA256 is in Node's `crypto` and in two RustCrypto crates the daemon's lock
  file already had (`hmac`, `sha2`), so no new crate was added.

## What it does not protect against (trade-offs)

- **Code with the person's operating-system user and ptrace rights.** Under Yama `ptrace_scope` 1
  (Ubuntu's default) a process may trace only its descendants: a chat, a child of the core, can trace
  neither the core nor the daemon, so it reads neither the capability nor an opened key. With
  `ptrace_scope` 0, or as root, it can. Recorded, not fixed: Claudio does not change the kernel's
  setting.
- **The same user reading files.** On a server the vault's key sits beside the vault (`secret.key`)
  or in the environment, and the daemon's data directory is readable by the same user: who reads both
  has the person key, as before. On the desktop the vault's key is in the core's environment
  (`CLAUDIO_SECRET_KEY`), which the same user reads in `/proc/<pid>/environ` (Yama guards tracing,
  not that file), and the keyring hands it to the same user on an unlocked session. The sealing
  protects copies (a backup, a disk, a file sent by mistake) and keeps the key out of the daemon's and
  the core's memory; the confirmation protects against what only reaches the socket or drives the API.
- **A person who confirms without reading.** A process that reaches the socket cannot even queue a
  request (`not-the-core`); one that drives the core's routes with the person's own credential can,
  so the confirmation screen must show what is signed: it does, in words by kind
  ([me-page.md](../me-page.md#signatures-with-the-person-key)).

## Security review (2026-12-19)

An adversarial review of this change, with the threat model "a stolen or compromised device of the
person running arbitrary code as the person's operating-system user on another device, through the
gateway or a chat", found and fixed:

- **Under `mode: none` a chat confirmed its own signatures.** The guard lets every local process in
  under `none`, and a chat's token only labels a request there, so a chat could export the recovery
  file under a passphrase it chose and confirm it, or approve its own device's enrolment with the
  person key. The routes that ask for a signature and the three under `/me/signatures` now refuse a
  chat's token in every mode, a request from a chat's process (the terminal's peer check,
  `from-agent`), and, under `none`, a process the check cannot identify (`needs-auth`)
  (`apps/api/src/security.ts`, `PERSON_KEY_ROUTES`; `apps/api/test/me.test.ts`).
- **A stolen device could make a shared project's owner signature wait on another device**, a
  confirmation prompt the person there never asked for. The gateway now refuses a device actor the
  owner writes (share, invites, members, intake policy, approval rule) as it refuses the person's
  identity and devices (`deviceForbidden`; `packages/core/test/mesh-gateway.test.ts`).
- **A summary hid what an owner entry sets.** "Change who creates items" read the same for every
  member and for one named person, and an invite named the invitee only by the name the request
  gave. Summaries now carry the rule's values and the start of every person's id
  (`an_owner_signature_says_what_it_sets_and_whom` in `crates/claudio-mesh/src/daemon.rs`).

Checked and found to hold: a proof answers one request and one decision, and one `readKeys` number;
a confirmation signs exactly the parameters the daemon queued, checked again; the daemon refuses
every confirmation and key read from a process other than its parent, so a capability raced off the
stdin pipe (`/proc/<pid>/fd`, which Yama does not guard) is useless; a chat cannot read the core's or
the daemon's memory under `ptrace_scope` 1. What remains, plainly, is in
[mesh-devices.md](../mesh-devices.md#what-remains): on a device that holds the person key, code
running as the person's user takes it.
- **The confirmation screen** is the shell's signature dialog of the Me page
  ([me-page.md](../me-page.md#signatures-with-the-person-key)).

## Files

`crates/claudio-mesh/src/personkey.rs`, `signing.rs`, `daemon.rs` (`confirmation`, `signing_confirm`,
`read_keys`), `rpc.rs` (the peer pid), `main.rs` (`--confirm-key-stdin`, `--signature-ttl-ms`);
`packages/core/src/mesh/supervisor.ts` (the capability on stdin), `service.ts` (proofs, keys,
migration), `mesh-host.ts`; `apps/api/src/routes/me.ts`. Tests: `crates/claudio-mesh/tests/signing.rs`
and the daemon's unit tests, `packages/core/test/mesh-service.test.ts`, `mesh-daemon.test.ts`,
`apps/api/test/me.test.ts`, `mesh-devices.test.ts`, `me-mesh-daemon.test.ts`.

## Related

[[mesh-daemon.md]] · [[mesh-devices.md]] · [[people.md]] · [[mesh-projects.md]] · [[security-model.md]] · [[plans/people-projects-mesh.md]]
