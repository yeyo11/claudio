---
created_at: 2026-12-17T22:00:00Z
updated_at: 2026-12-19T23:30:00Z
tags:
    - mesh
    - people
    - devices
    - api
    - security
    - feature
---
# People and devices

Phase 1 of the [people, machines and shared projects plan](plans/people-projects-mesh.md) (§3,
§3.2, §7.1): a **person** and their **devices**, served by Claudio's REST API over the
[`claudio-mesh` daemon](mesh-daemon.md). Its screen is the *Me* page, "Tú"
([me-page.md](me-page.md)). Everything here is reached through `/api/me`, `/api/devices` and `/api/presence`
([REST API](rest-api.md#people)) and the `mesh.*` events of `/api/events`.

## What a person is

- **A person** is a long-lived Ed25519 key with a display name. It is created once, on the first
  device (`POST /me`), and kept only by devices enrolled *with* it.
- **A device** is one Claudio install, with its own key, which the person key signs: "this machine
  is Jose's". The person's devices find and trust each other with nothing to paste.
- **The device list** is signed by the person key: every enrolment, rename and revocation is an
  entry of it, and every device holds a copy.
- **The keys.** The device and profile keys live in Claudio's vault (`secrets.json`, entry
  `claudio-mesh`), sealed with the vault's key, and are handed to the daemon at every start. The
  person key is sealed in the daemon's data directory under a wrap key only the vault keeps, and is
  opened only to sign what the person confirmed on this device ([Signatures with the person
  key](#signatures-with-the-person-key)). No route and no event carries a key.

## Running it

`Core` builds a `MeshHost` (`packages/core/src/mesh-host.ts`), which runs the daemon through the
`MeshService` of `packages/core/src/mesh/`. It starts with the core (subsystem `mesh`, off in the
headless profile) and stops in `Core.shutdown`, which closes the daemon's stdin, sends SIGTERM and
waits for it to exit.

- **The binary** is `binPath` in `mesh.json` (data directory), else `CLAUDIO_MESH_BIN`. A `binPath`
  that names nothing executable is not overruled by the environment.
- **The settings** (`GET` and `PUT /me/settings`): `binPath`, `relay` (`n0` by default, `off`, or
  relay URLs) and `bind` (`ip:port` addresses instead of every interface). A change is written to
  `mesh.json` and the daemon is started again; its keys come back from the vault. A key of a
  hand-edited file that a `PUT` would refuse falls back to its default.
- **Unavailable.** Without a binary, or with a vault that writes plain values (no
  `CLAUDIO_SECRET_KEY` and no key file), the mesh reads `unavailable` with its reason
  (`no-binary`, `vault-unsealed`; also `kept-dying` and `unsafe-socket-dir`) and nothing else of
  Claudio changes. `GET /me` says so; every other route answers `503 mesh-unavailable` without
  asking the daemon. The same answer comes while the mesh is `starting` (a restart or a reconnection
  under way).

## Enrolment

A new device joins by a six-digit code bound to both devices' ids (plan §7.6c):

1. On an enrolled device that holds the person key, the person starts "add a device":
   `POST /devices/enrol/open` opens a window of 5 minutes (10 at most). `GET /me` there carries
   `identity.qr`, the payload the new device reads.
2. On the new device, `POST /devices/enrol/start {qr, deviceName}` makes its key, dials the enrolled
   device and answers the `code` to show.
3. The enrolled device lists the request (`GET /devices/enrol/pending`, and `mesh.enrol` with
   `kind: requested`). It never shows the code: the person **types** it from the new device's screen
   into `POST /devices/enrol/approve {device, code}`, with `takes`, what the new device takes from
   the profile ([mesh-profile.md](mesh-profile.md#switches)). A wrong code answers `400 mesh-wrong-code`; the
   third refuses the request. A right one waits for the person's confirmation of the signature
   (below) and answers once the device was enrolled. `POST /devices/enrol/deny` refuses one request, and
   `POST /devices/enrol/close` closes the window and refuses those still waiting.
4. The new device receives its certificate and the device list: `mesh.enrol` with `kind: completed`
   on its stream, and `GET /me` reads `enrolled`.

`withPersonKey: true` hands the new device the person key too, so it can approve others and sign
recoveries; a headless box or a shared machine is enrolled without it.

## Revocation and renaming

- `DELETE /devices/:id?reason=` appends a signed revocation. It is final: every other device stops
  answering the revoked one at once, and a machine enrolled again gets a new id.
- `PATCH /devices/:id {name}` renames a device for every device.
- Both need a device that holds the person key (`409 mesh-no-person-key` otherwise), wait for the
  person's confirmation of the signature, and answer the device list.
- `POST /devices/:id/forget` deletes a revoked device from this device's lists for good (the Me page's
  Eliminar): the id is kept in `mesh_forgotten_devices` and every device list this device answers
  leaves it out. Nothing is signed and the revocation stays in the chain. `409 mesh-not-revoked` for a
  device still enrolled.

## Recovery

- **Another device that holds the person key** re-issues what is lost: approving a new device with
  `withPersonKey` and `replaces: <lost device id>` enrols it and revokes the lost one in one step.
- **The recovery file**, when no such device is left. `POST /me/recovery-file {passphrase}` answers
  the person key sealed with the passphrase (Argon2id, at least 12 characters) as a JSON file to
  download; nothing keeps a copy. On a device with no person, `POST /me/recover {file, passphrase,
  deviceName}` brings the person key back and enrols that device under it.
- Without either, the person starts again under a new key.

## Signatures with the person key

Whatever the person key signs waits for the person's confirmation **on this device**
([decisions/mesh-person-key-sealed.md](decisions/mesh-person-key-sealed.md)): the recovery file,
renaming and revoking a device, approving an enrolment, and a shared project's creation, invites,
membership and rules.

- The route that asked waits (90 s at most). Meanwhile `GET /me/signatures` lists what waits, each
  with its `kind`, `summary`, `data` and `expiresMs`, and `mesh.signature` (`kind: pending`) says it
  on the owner's stream.
- `POST /me/signatures/:id/approve` confirms it: the daemon opens the sealed person key with the
  vault's wrap key, signs, and drops the key; the route that waited answers as before.
  `POST /me/signatures/:id/deny` refuses it, and the route that waited answers
  `409 mesh-signature-denied`; unconfirmed, it answers `409 mesh-signature-expired`.
- Only this core confirms: it holds the capability the daemon was started with (on its stdin), and
  the daemon checks that confirmations come from its process. A chat's token and another of the
  person's devices (through the gateway, `device:*`) are refused on these routes.
- Asking for a signature and confirming one are the person's, never an agent's, in every auth mode
  (security review of 2026-12-19): on the routes that make a signature wait and on the three above, a
  chat's token is refused even under `mode: none`, where it only labels a request
  (`403 chat-forbidden`); a request from a chat's process or one it started is refused
  (`403 from-agent`, the terminal's peer check); and under `mode: none` a request whose process
  nobody can identify is refused (`403 needs-auth`). Another device's gateway is refused a shared
  project's owner writes as it is the person's identity and devices (`403 forward.device-forbidden`).
  This is defence in depth: what remains is in [mesh-devices.md](mesh-devices.md#threat-model).
- **The screen** is the shell's signature dialog ([me-page.md](me-page.md#signatures-with-the-person-key)): it says in words what will be signed, by kind, over any page.
- A device of before this change has its person key sealed at its first start, and the vault keeps
  the wrap key instead of the key.

## Presence

`GET /presence` lists the person's other devices: `online`, since when, when last seen, the round
trip and the addresses. A heartbeat every second; a device is offline 3 s after its last frame.
`mesh.presence` says when one comes online or goes offline.

## The person's profile

The configuration that follows the person between their devices (plugins, MCP servers, user files,
settings, Claudio's own settings, and sign-ins and vault secrets switched on one by one) is
[mesh-profile.md](mesh-profile.md). `GET /me/profile` shows it as it applies on this device, with
where each item came from and what was not applied here and why. `PUT /me/profile/switches` changes
this device's switches and guard confirmations, and `POST /me/profile/apply` applies it now; the
`mesh.profile` event says when it changed or was applied. No route carries a value.

## Shared projects

A project shared with other people, their invites, joining from a ticket, members and leaving are
[mesh-shared-projects.md](mesh-shared-projects.md), served under `/api/shared-projects` and
`/api/projects/:id/sharing` with the `mesh.project` event.

## Access and secrets

- **The person's only.** Every route here is class `person` in `apps/api/src/openapi/routes.ts`
  ([route access classes](decisions/route-access-classes.md)): a chat's token answers
  `403 chat-forbidden`, reads included.
- **Events.** `mesh.status`, `mesh.devices`, `mesh.presence`, `mesh.enrol`, `mesh.signature` and `mesh.profile` reach only a stream
  opened with an owner credential (or with authentication off). A device that is enrolling carries
  its code in its status, and a chat has no business with the person's devices.
- **Never logged.** Request bodies are not logged by the API, and the passphrase and the recovery
  file go from the route to the daemon and nowhere else. The daemon's refusals keep their message,
  which names what was wrong and never a secret; a fault of the daemon answers
  `502 the mesh daemon failed`.

## Errors

Every refusal of the daemon's carries `code: mesh-<reason>`:

| Status | Codes |
| --- | --- |
| 400 | `mesh-bad-request` (checked before the daemon), `mesh-bad-params`, `mesh-wrong-code`, `mesh-wrong-passphrase`, `mesh-bad-file` |
| 404 | `mesh-no-such-device`, `mesh-no-such-request`, `mesh-no-such-signature` |
| 409 | `mesh-bad-state`, `mesh-not-revoked`, `mesh-locked`, `mesh-state-mismatch`, `mesh-not-enrolled`, `mesh-no-person-key`, `mesh-device-offline`, `mesh-enrol-failed`, `mesh-wrong-wrap-key`, `mesh-signature-denied`, `mesh-signature-expired`, `mesh-signature-failed` |
| 429 | `mesh-too-many-pending` (8 signatures wait already) |
| 502 | `mesh-enrol-unreachable`, `mesh-no-capability` and `mesh-not-the-core` (the core and its daemon disagree on the capability), and any reason this list does not name |
| 503 | `mesh-unavailable` (not running, or the connection dropped), `mesh-bind-failed` |
| 504 | `mesh-timeout` |

The guard's own refusals on what signs with the person key come before the daemon: `403
chat-forbidden`, `403 from-agent`, `403 needs-auth` ([above](#signatures-with-the-person-key)).

## Tests

- `packages/core/test/mesh-core.test.ts`: no binary and an unsealed vault read `unavailable` with
  their reason and every call is refused; `mesh.json` read, written, validated and sanitised; the
  binary from the setting before the environment; the daemon's events as `mesh.*` events; a core
  that starts the mesh and stops it in its shutdown.
- `apps/api/test/me.test.ts`: without the binary, `GET /me` reads `no-binary` and every other route
  answers `503 mesh-unavailable`; a chat's token is refused on all of them; under `mode: none` a
  chat's label, a chat's process and a process nobody can identify are refused on every route that
  asks for or confirms a signature with the person key, and the person's own process passes; the `mesh.*` events
  reach only the owner's stream; every route is documented as `person`.
- `apps/api/test/me-mesh-daemon.test.ts`: three wrappers over the real daemon (built with `cargo
  build`, or `CLAUDIO_MESH_BIN`; skipped without cargo and in CI): a person created on A and its
  recovery file downloaded, B enrolled by the code typed on A (a wrong code first), renamed (a
  rename refused first) and revoked, every signature confirmed through `/me/signatures` while its
  route waits, and C recovered from the file (a wrong passphrase first).
- `apps/api/test/me.test.ts` and `mesh-devices.test.ts`: the signature routes refused to a chat's
  token and to another device through the gateway; `mesh.signature` only on the owner's stream.
- The profile's tests are listed in [mesh-profile.md](mesh-profile.md#tests-and-measurements).

## Known gaps

- The *Me* page ([me-page.md](me-page.md)) does not set `binPath`, `relay` and `bind` (question 1.9 of
  the design round is open), so there is no Settings row and no Reset for them; they are set through
  `PUT /me/settings`.
- The daemon is not built or packaged by CI yet (plan §14, S3): without `CLAUDIO_MESH_BIN` or a
  `binPath`, an install reads `unavailable: no-binary`.
- Forwarding between devices (phase 2) is not built. The person's profile (plan §7.6) runs once a
  device is enrolled and holds the profile key, and is served by `GET /me/profile`,
  `PUT /me/profile/switches` and `POST /me/profile/apply` ([mesh-profile.md](mesh-profile.md)); the
  *Me* page lists it with each item's outcome.

## Related

[[mesh-daemon.md]] · [[me-page.md]] · [[decisions/mesh-person-key-sealed.md]] · [[mesh-shared-projects.md]] · [[plans/people-projects-mesh.md]] · [[rest-api.md]] · [[security-model.md]] · [[decisions/route-access-classes.md]] · [[decisions/remove-collaborators.md]]
