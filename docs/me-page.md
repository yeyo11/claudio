---
created_at: 2026-12-19T13:00:00Z
updated_at: 2026-12-19T23:30:00Z
tags:
    - mesh
    - people
    - devices
    - ui
    - design-system
    - feature
---
# The Me page ("Tú")

The screen of the person and their devices: who they are in the mesh, which Claudios are theirs,
linking and revoking one, the recovery file, what of their configuration follows them, and the
confirmation of every signature with the person key. It is the first screen of the mesh design
round ([plans/mesh-screens-design-round.md](plans/mesh-screens-design-round.md), section 1); the
owner's choices are in [design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)
and the backend it reads is [people.md](people.md), [mesh-profile.md](mesh-profile.md) and
[mesh-devices.md](mesh-devices.md).

## Where it lives

- **`/me`**, "Tú" in the sidebar's Space group, between Usage and Settings, and a "Tú" cell in the
  phone's More sheet with the number of devices ("3 dispositivos") (decision X3 A).
- **Mesh off** (decision X5 B): while `GET /me` reads `unavailable` (or `stopped`, the headless profile),
  the entry stays, quietened, with "no disponible", its icon and the reason in its tooltip and for the
  screen reader; the More cell says "No disponible". The page itself says why in words and what to do
  (install the full package, give the vault a key…), shows Vincular un dispositivo disabled, and offers
  **Volver a comprobar** where a new start can help (`no-binary`, `kept-dying`, `unsafe-socket-dir`:
  `PUT /me/settings {}` starts the daemon again).
- Every call goes to this Claudio (`HUB_API`), whatever the Servers scope: a remote's mesh is that
  remote's person (`apps/web/src/lib/api/me.ts`).

## One page with its sections (decision 1.1 A)

`apps/web/src/pages/Me.tsx` draws one screen per phase of the status (`mePhase` in
`apps/web/src/lib/me-model.ts`): loading, off, starting, keys missing, no person yet, enrolling (on the
new device), revoked, enrolled. An enrolled device shows two columns that become one below 760 px
(a container query), person first on a phone:

- **Dispositivos.** Each device: its mark (below), name, "Este dispositivo", its presence in a word
  (online with its round trip, off with "visto hace…", from `/me/devices`), a version gap in the warn
  tone ("Necesita actualizarse"), whether it holds the person key and when it was linked, and a "⋯"
  with Cambiar el nombre and Revocar (not on this device). Only a device holding the person key gets
  the "⋯" and Vincular un dispositivo. Devices waiting to join show at the top with Aprobar.
- **Update all my devices** sits in the list's header ("Actualizar todos"), its result card above the
  list, and "Mantener mis dispositivos al día" at its foot ([devices-ui.md](devices-ui.md)).
- **Revocados** (decision 1.6): a fold under the list with the date and the reason of each revoked
  device, and **Eliminar**, which deletes it from this device's list for good (below).
- **Lo que te sigue** (decision 1.7 B): every item of the profile, its name as the CLI calls it (mono),
  its kind and the device it came from, and its outcome here in a word with its tone; what needs the
  person (to confirm, needs a secret) comes first and is never folded; past six items the rest fold
  into "N más". No value is ever shown. A device without the profile key says so instead of asking.
- **Who the person is**: their round gradient mark, name and the start of their id (mono, the whole
  id in its tooltip), and whether this device holds the person key or which devices do.
- **Recuperación**: what the file is for and **Crear archivo de recuperación**.

## Linking a device

- **From the device that is already yours** (1.2 A): Vincular un dispositivo opens the enrolment
  window and shows `identity.qr` as a QR with its countdown and Copiar el código. Closing the dialog
  closes the window. The new device, in its own "Tú" with no person, chooses **Vincular a mi otro
  Claudio**, pastes the code and its name (`POST /devices/enrol/start`), and shows the six digits large
  while it waits.
- **The code** (1.3 A) is typed in six boxes of one digit, 44 px targets with 16 px text, that advance
  on their own; Backspace goes back, a paste or a phone's one-time-code fill takes all six. A wrong code
  brings step 1 back with the tries left ("Te quedan 2 intentos"); the third refuses the request.
- **The person key** (1.4 A): a switch "Puede vincular y revocar dispositivos", off by default, sends
  `withPersonKey`.
- **What it takes** (1.8 A) is step 2 of the approve dialog: a switch for plugins and MCP servers
  (with how many this device has) and one for Claude Code's and Claudio's settings, both on by
  default, and secrets, which are switched on one by one on the new device. Approve sends the choice as
  `takes` (`plugins` and `mcpServers` from the first switch, `userFiles`, `settings` and
  `claudioSettings` from the second; `takesOf` in `apps/web/src/lib/me-model.ts`); the daemon hands it
  to the new device with its certificate, and it becomes that device's first switches
  ([mesh-profile.md](mesh-profile.md#switches)). The person changes them later on the new device's "Tú".

## Revoking and deleting

- Revocar asks for an optional reason, kept in the signed entry ("la perdí en el tren"), says it is
  final, and waits for the signature.
- **Eliminar** a revoked device: `POST /devices/:id/forget` (`apps/api/src/routes/devices.ts`,
  `MeshHost.forgetDevice` in `packages/core/src/mesh-host.ts`). Only a revoked device (`409
  mesh-not-revoked` otherwise; `404 mesh-no-such-device` for an id the list does not hold or one
  already deleted). The id goes into `mesh_forgotten_devices` (SQLite, `packages/core/src/db.ts`), and
  every device list this device answers (`GET /devices`, and the lists rename and revoke answer)
  leaves it out. Nothing is signed: the signed revocation stays in the person's chain, so every device
  keeps refusing it, and a machine linked again comes back under a new id. It is local to this device:
  another device keeps showing it in its own fold until it is deleted there.

## Signatures with the person key

Whatever the person key signs waits for the person here
([decisions/mesh-person-key-sealed.md](decisions/mesh-person-key-sealed.md)). `SignatureHost`
(`apps/web/src/components/SignatureHost.tsx`) sits in the shell, over any page, because a shared
project's invite waits as an enrolment does: while this device is enrolled and holds the key it reads
`GET /me/signatures` (refreshed by `mesh.signature`) and shows the oldest one waiting in a dialog
titled "Confirmar con tu clave personal".

- It says **in words what will be signed**, from the request's `data` by kind: link a device (with or
  without the key, and the one it replaces), revoke one (final, with its reason), rename (from and to),
  the recovery file (whoever has it and the passphrase can be you), a shared project's creation and
  invites. A kind this build does not know shows the daemon's summary as written, quoted.
- The confirm button names the act (Vincular, Revocar in the danger style, Cambiar el nombre, Crear el
  archivo, Firmar); Rechazar and closing the dialog deny it; the countdown is the request's own 90 s.
- The dialog that asked (approve, revoke, rename, recovery file) shows "Esperando tu confirmación…" on
  its button meanwhile, and a refusal in words ("Has rechazado la firma: no ha cambiado nada").

## The recovery file (decision 1.5 A)

Right after the person is created, the page asks once for the recovery file: "Guarda tu archivo de
recuperación", a passphrase of 12 characters at least, **Ahora no** and **Descargar el archivo**. The
export is a signature too, so the signature dialog follows; the file is downloaded as
`claudio-recovery.json` and never kept. The Recovery card asks again at any time. Recovering from a
file is offered on a device with no person ("Recuperar con un archivo").

## Marks

In `packages/ui/src/components/marks.tsx`, restyling `Monogram` (which gained a `glyph`):

- **`DeviceMark`** (X1 C): the device's kind glyph inside the monogram tile, tinted by the device's hue
  (`markHue(id)`, one of `MARK_HUES`, never a status hue; Servers' colour tokens are the same palette).
  The glyph replaces the initials, so the name always goes beside it. `revoked` dims it. Every row
  takes its kind from `GET /me/devices` (`kind`, `kindOf` in `me-model.ts`), this device's included:
  `desktop`, `laptop` or `server` as each device's core detected it (below); a device that never said
  (an older Claudio) and a revoked one are drawn as the generic screen.
- **A device's kind** is detected by its own core (`detectDeviceKind`,
  `packages/core/src/mesh/device-kind.ts`): `CLAUDIO_DEVICE_KIND` (`desktop`, `laptop`, `server`)
  first; else the headless profile is a server, a Linux machine with a battery
  (`/sys/class/power_supply/*/type`) a laptop, the desktop app or any machine with a display a desktop,
  and a Linux machine with neither a server. It is said to the daemon (`presence.setKind`) and travels
  with the device's presence status ([mesh-daemon.md](mesh-daemon.md#transport-and-presence)).
- **`PersonMark`** (X2 B): a round monogram in the person's hue; `me` puts it on the brand gradient, one
  of the screen's two gradient surfaces. **`MemberWord`** is the quiet "· miembro" that follows another
  person's name where their text reaches a transcript; it is built here and used by the shared-project
  screens.

## Words

The Spanish vocabulary (X4) is in [apps/web/src/i18n/GLOSSARY.md](../apps/web/src/i18n/GLOSSARY.md):
dispositivo, vincular, revocar, clave personal, archivo de recuperación, proyecto compartido, reserva,
entrada, and "Tú". Strings are in the `me` namespace (`apps/web/src/i18n/locales/*/me.json`); every
`mesh-*` refusal is said in words (`apps/web/src/pages/me/words.ts`).

## Tests

- `apps/web/test/me-page.test.tsx`: the screen of each status, the mesh-off reasons and when Check
  again is offered, the device list with its fold, a device without the key, presence and version gap,
  every device's kind from `/me/devices`, the profile's order and fold, step 2's switches as the five
  kinds, the code boxes, the words of each signature kind, and the marks.
- `packages/core/test/mesh-device-kind.test.ts`: the detection, the battery, `takes` checked and
  filled in, and over the fake daemon the approval carrying it and `GET /me/devices` with a kind for
  every device.
- `packages/core/test/mesh-forget-device.test.ts`: a device still enrolled is refused, a revoked one is
  deleted from every list and kept as a row, an unknown id is refused.
- `apps/api/test/me.test.ts`: the new route answers `503 mesh-unavailable` without a daemon, refuses a
  chat's token, and is documented as `person`.
- `e2e/specs/me-page.spec.mjs`, over the fake daemon `packages/core/test/fixtures/fake-mesh-daemon.mjs`
  (a peer with `CLAUDIO_MESH_BIN` and a vault key): the mesh-off state on the main wrapper; on the peer,
  creating the person and the recovery file with its signature, linking a device (a wrong code, then
  the right one, step 2 with the tools switched off, the enrolment signature, the new device drawn as a
  laptop), revoking it with a reason, deleting it from the
  list, and a rename whose signature is refused.

## Known gaps

- **Avanzado** (decision 1.9 A) is a fold at the end of the page with the relay and the access token
  of the person's own relay ([mesh-daemon.md](mesh-daemon.md#the-persons-own-relay)). The token is
  write-only: the field stays empty, says it is kept, and "Forget token" removes it. The binary path
  and the bind addresses are not on the page; `PUT /me/settings` still sets them.
- Whether a recovery file exists is not known (nothing keeps it), so the page never says "no recovery
  file yet".
- Deleting a revoked device is local to the device it was deleted on.

## Related

[[people.md]] · [[mesh-profile.md]] · [[mesh-devices.md]] · [[devices-ui.md]] · [[decisions/mesh-person-key-sealed.md]] · [[mesh-shared-projects.md]] · [[plans/mesh-screens-design-round.md]] · [[plans/people-projects-mesh.md]] · [[design-system.md]] · [[rest-api.md]]
