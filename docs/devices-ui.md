---
created_at: 2026-12-19T22:00:00Z
updated_at: 2026-12-20T20:00:00Z
tags:
    - mesh
    - devices
    - ui
    - design-system
    - updates
    - feature
---
# My devices in the web: the switcher, another device's pages, the lists across devices and Update all

The screens of sections 2, 3 and 4 of the mesh design round
([plans/mesh-screens-design-round.md](plans/mesh-screens-design-round.md)), on top of the gateway, the
aggregated views and Update all my devices of [mesh-devices.md](mesh-devices.md). The owner's choices
are in [design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md); the
design rules in [design-system.md](design-system.md#devices-across-the-shell-the-switcher-another-devices-pages-the-lists-and-update-all).

## The device switcher (2.1 A, 2.4 A, X5 B)

`DeviceSwitcher` (`apps/web/src/components/devices/DeviceSwitcher.tsx`) is the top bar's first crumb,
before Servers' and the project's, and so the phone's top bar too.

- It reads `GET /me` and `GET /me/devices` from this Claudio (the hub), whatever the page's scope.
- Its menu lists **every device**, this one first, then the ones that open, then the rest; each with
  its state as an icon and a word: "Este dispositivo", "En línea · 12 ms", "Apagado · visto hace 2 h",
  "Desfasado: no puede hablar con este", "Más nuevo: actualiza antes este dispositivo", "Encendido,
  pero Claudio no responde allí". Only this device and an online, serving device in range can be
  chosen (`switchState` in `apps/web/src/lib/devices-model.ts`); the others stay greyed.
- After them: **Actualizar todos mis dispositivos** with how many are out of range, and **Todos mis
  dispositivos** (Tú); with no other device, **Vincular un dispositivo**.
- While the mesh cannot run here it shows **disabled**, with the off glyph, and its menu says why and
  leads to Tú (X5 B). Before the device is enrolled it draws nothing. Inside a Servers remote
  (`/s/<id>`) it draws nothing either: that remote's person is not this one.
- On a phone the button keeps a 44 px target; it shows the mark alone on this device and the mark and
  name on another one, where it is what says which machine the page writes to.

## Another device's pages (2.2 A, 2.3 A, 2.5 A, 2.6 B)

- **The address** is `/d/<device id>/…`. `packages/ui/src/lib/server-scope.ts` reads it as the scope
  `d:<device id>` (a colon never appears in a Servers id), so everything derived from the scope follows
  as it does for Servers' `/s/<id>`: the API base `/api/forward/<id>/api` (every call, the event stream
  and the uploads go through the mesh gateway), the router's basename, the cache's key hash and the
  browser-storage keys. A device id must be lower-case hex; anything else is this device.
- **Switching** is a full load to the other address (`switchToDevice` in `apps/web/src/lib/server-scope.tsx`),
  on the same page when that device has it (a record page asks it within 2 s), else on its list,
  else on its Home, exactly as Servers' `routeOnServer` does. Back to this device is `null`.
- **The gate** (`DeviceScopeGate`) waits for the device list and the device's `/meta` before drawing
  its pages: a device no longer in the list, off, not serving, out of range, or one whose `/meta`
  fails gets one screen that says so in words, with "Volver a <este>" and "Todos mis dispositivos".
- **Where the page writes**: only the crumb names the device (2.2 A). The status bar adds its mark,
  name and "Volver a <este>"; the phone's More sheet the same card. A device that runs a newer Claudio
  raises Servers' skew notice, named after the device.
- **What a device may not use is not drawn there** (2.5 A): `isHubOnly(path, scope)` in
  `apps/web/src/lib/server-routes.ts` adds, for a device scope, Tú and the terminals, and Settings'
  access, hosts, remote access, guards, terminal and Claude's sign-in sections, the ones the target
  refuses to a device actor (`forward.device-forbidden`). Tú's address there leaves for this device.
  The terminal is not offered at all (2.6 B): `useTerminalAccess` is false, so neither the status bar
  item nor the More entry shows.

## The lists across devices (3.1 A – 3.5)

- **Chats and Orchestrations** gain a `Segmented` "Este dispositivo · Todos mis dispositivos" above the
  list (`useDevicesChoice`, `apps/web/src/components/devices/DevicesLists.tsx`), kept in the address
  as `?devices=all`. It shows on this device's own pages only, for an enrolled person with another
  device.
- **All my devices** reads `GET /me/devices/chats` or `/orchestrations`: one list mixed by time, each
  row with its device's mark and name (3.2 A). A row of this device opens inside the app; one of
  another device opens under its `/d/<id>/…` address.
- **Missing devices** (3.3 A): after what arrived, a line per device the view could not read: off with
  when it was seen, out of range (with Actualizar when updating this device helps), or the reason it
  did not answer, in words. While devices answer (up to 5 s each) one skeleton stands, never rows
  shifting in. There is no live event for these views: they refresh every 30 s and on Actualizar la
  lista.
- **The bell** (3.4 A) gathers `GET /me/devices/notifications` beside this device's own notifications:
  the other devices' waiting requests, each with its device, chat, tool and the literal it asks about
  (whole, never clamped: it is what Permitir lets run),
  under "En tus otros dispositivos", and they count in the bell's badge. This device's part is left
  out: its own event stream made those already.
- **Answering** (3.5, both): Permitir and Denegar post the decision through this device's gateway
  (`POST /forward/<device>/api/chats/:id/permissions/:request`); "Abrir en <device>" opens that chat
  under the device's address. A question or a plan (`requiresUserInteraction`) offers only the way to
  the chat.

## Update all my devices (4.1 C – 4.4 B)

- **Where**: the switcher's menu, the header of Tú's device list ("Actualizar todos", with another
  device only), and a warn notice under the top bar when a device's version cannot talk to this one
  (`VersionNotice`). The notice offers Update all only when this device is the old one: a device too
  old for this one cannot be reached through the gateway, so the notice says to update it there. It
  can be put away per device and range.
- **The confirmation** (4.2 A) reads `GET /me/devices/update`, which asks each device what it would do
  and changes nothing, and lists each device with that sentence (descarga y lo aplica al quedar libre;
  instala el paquete del escritorio y luego hay que reiniciar la app; ya está al día; apagado; no se
  puede: no es una instalación Docker…) and its versions. The rows are drawn from the device list at
  once, in the same order, and fill in when the plan arrives, so nothing moves. The start names how
  many devices it changes ("Actualizar 2 dispositivos"); when none would, the dialog says why and
  offers only Cerrar.
- **The result** (4.3 A) is a card on Tú, one row per device, that stays until Cerrar. It is kept in
  the tab's session storage, so starting from another device's pages lands on Tú with a full load and
  finds it. A download started by the update applies only when the update is asked again once it is
  downloaded (mesh-devices.md): while the card is on screen it asks the plan every 5 s, for 10 minutes
  at most, and asks for the update once more when that device would apply, so the person does not
  click twice.
- **"Mantener mis dispositivos al día"** (4.4 B) is a row at the foot of the device list: a `Switch`
  over `PUT /me/devices/auto-update`, with when it last ran and what it did (or why it did not) and
  when the next run is due. The setting and its scheduled run are described in
  [mesh-devices.md](mesh-devices.md#automatic-updates).

## Chats of a device that is off

The screens of [plans/chats-across-devices.md](plans/chats-across-devices.md) (choices 1 A, 2 B, 3 C, 4 A),
over the routes of [rest-api.md](rest-api.md) (`/me/device-copies/*`, and `lastKnown` on the views).
The design rules are in [design-system.md](design-system.md#chats-of-a-device-that-is-off-the-rows-the-copy-continue-here-and-the-original).

- **The lists** (1 A). An item with `lastKnown` is drawn by `StaleChatRow` or `StaleOrchestrationRow`
  (`DevicesLists.tsx`): quiet, the power glyph, the device's reach under its name ("Apagado · visto
  hace 2 h", "Sin respuesta · …", "Revocado"), and a second line chosen by `staleLine`
  (`apps/web/src/lib/copies-model.ts`): where it was continued, no copy here, what it was doing, or the
  project. A chat opens its copy at `/device-copies/<device>/chats/<id>`, **of this device**; one whose
  copy is `none`, `too-large`, `evicted` or `excluded` opens nothing. An orchestration opens its board
  as last seen at `/device-copies/<device>/orchestrations/<id>`, read only, its tasks' chats not linked.
  `unlistedMissing` keeps the line under the list only for a device with no rows in it, so "off" is
  not said twice; the summary counts such a device with those that answered.
- **The copy's page** (2 B, `pages/DeviceCopyChat.tsx`). The transcript comes through
  `useStaticTranscript` (`@claudio/chat-ui/lib/chats`): the same pages and reading back as a local chat,
  under its own keys (`['device-copy', device, id]`, never `['chat', id]`, so this device's events never
  touch it) and never read again by itself. `Transcript` gets `readOnly`; search goes to the copy's
  search route; a subagent opens in a drawer read from the copy's subagent route. The bar in the
  composer's place reads the copy's state and `upTo` from the chats view, and offers the live chat once
  the device is back and serving (`switchState` is `open`). Under another device's scope the address
  leaves for this device (`ToThisDeviceHere`); `isHubOnly` lists `/device-copies` for a device scope.
- **Continue here** (3 C, `components/devices/ContinueHere.tsx`) reads `GET …/continue` on every
  opening and starts nothing; the start is `POST …/continue` with the first message, the project, the
  place and the folder. It counts as a new chat for the daily spending cap (`spendScope` answers
  `new-chat`), so the cap's dialog asks as for any start. On success the new chat opens and the views
  are read again. A plan with `blocked` shows why and has no start button.
- **The original** (4 A, `pages/chat/ContinuedNotice.tsx`): `ContinuedNotice` over a chat whose
  `continuedOn` is not empty, with Detener (the chat's own Stop) while `chatBusy`; `ContinuedWord` in the
  chats list. The continuation opens inside the app when it is this device's, else under its `/d/<id>`
  address. A continuation's facts (`derivedFrom.device`) link to the copy, which offers the live chat.
- **Tú** (`pages/me/CopiesCard.tsx`): the `keep` switch (`PUT /me/device-copies`), the space against the
  cap (`formatStorage`, GB from 1 GiB), the low-disk line, and per device what is kept, with Eliminar
  (`DELETE /me/device-copies/:device`) after a confirmation.
- **Words.** Strings are under `devices:copies.*`. Every code these routes answer (`copies.*`,
  `forward.needs-auth`, `forward.device-forbidden`, `chat-forbidden`, `spend-cap`) is said in words
  (`copyCode`, `useCopyErrorWords`); anything else gets the action's own sentence, never the server's
  English. `501 copies.not-built` is one more failure.
- **The continuation's first message.** The note Claudio adds for the agent (`<continued-from-device>`)
  is drawn folded under the person's words, "Continued from PC-Rati: what Claudio told the agent"
  (`splitContinued`, `packages/chat-ui/src/lib/continued-note.ts`), as the attached files are drawn
  apart from them; copying the message takes the person's words only.
- **Tests**: `apps/web/test/device-copies-ui.test.tsx` draws every state in both languages;
  `e2e/specs/devices-off-chats.spec.mjs` runs the whole path in a browser (below).

## Words

Strings are in the `devices` namespace (`apps/web/src/i18n/locales/*/devices.json`); every gateway and
update code a device can answer is said in words (`codes.*`, `knownCode` in `devices-model.ts`), the
server's message otherwise. The vocabulary is in [GLOSSARY.md](../apps/web/src/i18n/GLOSSARY.md).

## Tests

- `apps/web/test/devices-ui.test.tsx`: which device opens and which is greyed, the switcher's menu with
  and without another device, the `/d/<id>` addresses and what is not drawn there, the missing-device
  lines, the outcome words in both languages, Update all's count and target.
- `packages/ui/test/server-scope.test.ts`: the `/d/<id>` scope, its API base, basename and keys, and
  the addresses that stay on this device.
- `e2e/specs/devices-switcher.spec.mjs`: the switcher off on a wrapper without the mesh; two peers of
  one person over the forwarding fake daemons (`e2e/specs/devices-shared.mjs`,
  `packages/core/test/fixtures/fake-mesh-pair-daemon.cjs`) and a third device off: every device listed,
  PC-Rati's chats and transcript through the gateway under its address, the status bar's way back,
  the forbidden sections and the terminal absent, an off device's screen, and the phone's top bar.
- `e2e/specs/devices-lists.spec.mjs`: all my devices' chats with the off device's line, the
  orchestrations' view, PC-Rati's permission in PC-Yeyo's bell answered through the gateway, Update
  all's confirmation with every device's sentence and (with the answers stubbed, since the sandbox
  offers no release) its result card until Close, and the automatic updates switch.
- `e2e/specs/devices-off-chats.spec.mjs`: PC-Rati's chat in a clone with an unpushed commit and an
  uncommitted file, copied to PC-Yeyo byte for byte (0600 in a 0700 folder); PC-Rati stopped, the chat
  listed off and read only from its copy with no composer; Continue here saying what was left behind and
  opening a fork in a new worktree of the same branch, from what was pushed, whose transcript holds the
  copied conversation and whose note is folded; the list saying it was continued; the sheet and its
  44 px targets at 390 px; PC-Rati back, its chat's notice naming PC-Yeyo, and the copy offering the
  live chat. It needs 5 GiB free where the sandbox lives (the copies' floor), and says so when not.

## A device that goes off while its pages are open

`DeviceScopeGate` reads the device list every 5 s while it is mounted, and a read that the gateway
refuses because the device is not there (`deviceGone`) asks at once (`main.tsx`). Its pages give way to
the one screen that says it is off, with the way back, and return by themselves when it answers; what
was refused meanwhile is asked again. The lists across devices do not say "none on any" while a device
has not answered.

## Known gaps

- **A device too old for this one** cannot be updated from here: the gateway refuses it before any
  route. The notice and the confirmation say to update it on itself.
- **A device's kind** comes from its own core, through `GET /me/devices`: `MyDeviceMark` draws it in the
  switcher, the lists, the bell, the status bar and Update all, as Tú's list does.
- **The lists** read the views once per refresh; a row moves only on the next read.
- "Novedades de <versión>" in the confirmation (the preview's link) is not drawn: the release notes of
  another device's target are not known here.

## Related

[[mesh-devices.md]] · [[me-page.md]] · [[servers.md]] · [[updates.md]] · [[plans/mesh-screens-design-round.md]] · [[plans/people-projects-mesh.md]] · [[design-system.md]] · [[rest-api.md]] · [[chats-across-devices.md]]
