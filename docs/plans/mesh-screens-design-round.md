---
created_at: 2026-12-19T12:00:00Z
updated_at: 2026-12-20T12:00:00Z
tags:
    - plan
    - mesh
    - people
    - design-system
    - ui
    - design-round
    - draft
---
# Plan: the design round for the mesh screens (preparation)

**Status: preparation, 2026-12-19.** Nothing here is designed and nothing is chosen. This document
gets the owner's design round for every screen the
[people, machines and shared projects plan](people-projects-mesh.md) still lacks (§3, §5.4, §7.5,
§7.6, §9, §13, §14 "Design before code") ready, so that the round is a short series of answers
rather than a long discovery. For each screen it says what the backend already serves, which states
the screen must survive, what Claudio already has to reuse, which real products to borrow from, and
the questions only the owner can answer.

The round follows the owner's rule: real references first, many questions, then the
`design-with-references` skill and `claudio-ui`, the owner's choices recorded in the mesh plan, and
`/ui-review` before a UI task is called done. Every answer below is still open.

## How to use this document

1. The owner reads the [cross-screen questions](#cross-screen-questions) first: they decide the
   vocabulary every screen shares (how a device, a person and an agent look).
2. Then one screen at a time, in the order of the mesh plan's phases (1 → 5). Each screen's questions
   are written as choices (A / B / C); "other" is always allowed.
3. The answers go into the mesh plan's Outcome and into each screen's own section of
   [design-system.md](../design-system.md) when it is built, in the same pull request as the screen.

**References were checked on 2026-12-19**: each URL below was loaded, and "what we saw" says what the
page itself shows. Most are vendor documentation rather than the live product (the products sit
behind sign-in), so the owner should open the live product where it matters. Two references the
brief suggested could not be checked and were replaced: Signal's linked-devices help page answers
`403` to automated clients, and Ubiquiti's UniFi update article answers `403` too.

## Constraints every screen inherits

These are not open; they come from [design-system.md](../design-system.md), the `claudio-ui` skill
(`.claude/skills/claudio-ui/`) and the mesh plan, and they narrow every choice below.

- **Night Shift tokens only**, dark first and light too, contrast ≥ 4.5:1 for text, four sizes
  (20 / 15 / 14 / 13) and two weights (450 / 600). Geist Mono only for literals (device ids, person
  ids, paths, remotes, hashes, branch names), never for names, badges, counts or times.
- **Status colours mean one thing each** and always come with a word or an icon: ok (done,
  connected, online), warn (near a limit, needs authorisation, stopped, interrupted: a device off
  mid-task, a version out of range), bad (failed, revoked, destructive), idle (waiting for the
  person). A device's identity colour is never a status hue (§5.4).
- **Only live things move.** Presence pings only for "online now". No spinner on anything that is
  not an agent working. One energy border per screen. At most two gradient surfaces per screen.
- **People are round, roles are squircles** (`.monogram` vs `RoleAvatar`), as on the board.
- **Phone:** top bar + page + tab bar (Home, Chats, Orchestrations, More), "⋯" menus as a `Sheet`,
  targets ≥ 44 px, inputs at 16 px, no always-visible checkboxes.
- **Illustrations** only for empty, error and system states, at most one per screen
  (`machines`, `offline`, `team`, `board`, `no-results`, `signed-out` exist already).
- **Copy** through i18n with `en`/`es` parity, Spanish from Spain per `apps/web/src/i18n/GLOSSARY.md`.
- **Mesh-wide states every screen must handle**, from [people.md](../people.md):
  - mesh `unavailable` with its reason (`no-binary`, `vault-unsealed`, `kept-dying`,
    `unsafe-socket-dir`): `GET /me` says so, every other route answers `503 mesh-unavailable`;
  - mesh `starting` (a restart or reconnection): also `503 mesh-unavailable`, briefly;
  - device not enrolled: `409 mesh-not-enrolled`;
  - a device without the person key: `409 mesh-no-person-key` on enrolment, renaming, revoking,
    recovery file and sharing;
  - auth mode `none` on the entry device: the gateway, the views and the update refuse with
    `403 forward.needs-auth`;
  - a chat's token is refused on every person route (`403 chat-forbidden`), so none of these screens
    is ever reachable from a chat.

## Cross-screen questions

Decide these first; every screen below assumes them.

- **X1. A device's mark.** §5.4 asks for "the device's monogram in its colour token". Servers already
  has one (`ServerMark`, `.server-mark`: a `.monogram` fed a hue, initials that follow the name, a
  colour picker on its edit dialog).
  - A: reuse `ServerMark` as is, renamed to a device mark; the person picks the colour on the Me page.
  - B: a device glyph by kind (laptop, desktop, server, phone browser) plus the name, no colour.
  - C: both: the kind's glyph inside the monogram tile, coloured by the device's hue.
- **X2. A person's mark.** A round `.monogram` today. Is another person told apart from me by:
  - A: the round monogram only (my own is the gradient one, as the active-account avatar);
  - B: the monogram plus a quiet word ("teammate") wherever their text reaches a transcript;
  - C: Slack Connect's way: a small corner badge on the avatar for "not me".
- **X3. The name of the place.** The plan says *Me*. The sidebar's groups are Work and Space.
  - A: a *Me* item in the Space group (beside Accounts and Settings);
  - B: under the account avatar in the status bar / More sheet, not in the sidebar;
  - C: a Settings group ("Me and my devices"), with the device switcher as the only shell element.
- **X4. Spanish vocabulary** for the glossary: device (*dispositivo* or *equipo*), enrol (*añadir*,
  *vincular* or *dar de alta*), revoke (*revocar* or *quitar*), person key (*clave personal*),
  recovery file (*archivo de recuperación*), shared project (*proyecto compartido*), claim (*reserva*,
  *lo tiene* …), intake (*entrada*, *cómo me llegan*). One word each, recorded in `GLOSSARY.md`.
- **X5. Where the mesh is off.** While `GET /me` reads `unavailable`, should mesh entries in the
  shell (switcher, Me, For you's shared reasons) be hidden (A), shown disabled with the reason (B),
  or shown only on the Me page with the reason and its remedy (C)?

---

## 1. The Me page

**Built** on 2026-12-19 with the owner's choices (1.1 A, 1.2 A, 1.3 A, 1.4 A, 1.5 A, 1.6 A with delete,
1.7 B, 1.8 A; 1.9 still open) and the cross-screen answers X1 C, X2 B, X3 A, X4, X5 B:
[me-page.md](../me-page.md).

**For:** who I am in the mesh, which machines are mine, adding and removing one, keeping the person
key safe, and what of my configuration follows me (phase 1, plan §3, §3.2, §7.6).

### What the backend serves

| Need | Route or event | Fields and states |
| --- | --- | --- |
| Who I am, whether the mesh runs | `GET /me` | `availability`, `unavailable.reason`, `identity` (person, device, names, whether this device holds the person key, `identity.qr` while an enrolment window is open), `keysMissing`, `loadError`. Never `503` |
| First device | `POST /me {personName, deviceName}` | `409 mesh-bad-state` when a person exists |
| My devices | `GET /devices`, `GET /me/devices` | signed list with `revoked`, `self`, `online`; `/me/devices` adds `sinceMs`, `lastSeenMs`, `rttMs`, `apiVersion`, `serves`, `fit` |
| Presence | `GET /presence`, `mesh.presence` | `online`, since, last seen, round trip, addresses; offline 3 s after the last frame |
| Add a device (on an enrolled device with the person key) | `POST /devices/enrol/open {ttlMs?}` → `{expiresMs}` (5 min, 10 max); `GET /devices/enrol/pending`; `POST /devices/enrol/approve {device, code, withPersonKey?, replaces?}`; `POST /devices/enrol/deny`; `POST /devices/enrol/close` | the request's id, name, address, expiry; the code is **typed** by the person, never shown here; `400 mesh-wrong-code`, the third refuses the request; `mesh.enrol` `requested` / `resolved` / `failed` |
| Join as a new device | `POST /devices/enrol/start {qr, deviceName}` → `{code, deviceId, target}` | the six-digit code to show; outcome as `mesh.enrol` `completed` or `failed` (`mesh-enrol-unreachable`, `mesh-enrol-failed`) |
| Rename, revoke | `PATCH /devices/:id {name}`, `DELETE /devices/:id?reason=` | revocation is final; `409 mesh-no-person-key` |
| Recovery file | `POST /me/recovery-file {passphrase}` (≥ 12 chars, Argon2id) | a JSON file to download, never kept |
| Recover | `POST /me/recover {file, passphrase, deviceName}` | `400 mesh-wrong-passphrase`, `mesh-bad-file` |
| Recovery by another device | approve with `withPersonKey` and `replaces: <lost device>` | enrols and revokes in one step |
| Profile switches | `GET /me/profile`, `PUT /me/profile/switches`, `POST /me/profile/apply`, `mesh.profile` | per item: kind, switch, `source`, `from` (device and when), overrides, `conflict`, `guard`, `confirmed`, `result` (`applied`, `unchanged`, `switched-off`, `not-installed`, `hook-missing`, `needs-confirmation`, `needs-secret`, `canary-failed`, `canary-pending`, `refused`, `failed`); this device's `switches` (`plugins`, `mcpServers`, `userFiles`, `settings`, `claudioSettings`, secrets one by one), `secrets`, `blocked` kinds, `lastApply.notApplied`. Never a value |
| Daemon settings | `GET` / `PUT /me/settings` | `binPath`, `relay` (`n0`, `off`, URLs), `bind`; no Settings row yet, so no Reset |
| Placement switch | `GET` / `PUT /me/placement` | see [screen 5](#5-the-placement-switch-and-where-a-graph-task-runs) |
| Events | `mesh.status`, `mesh.devices`, `mesh.presence`, `mesh.enrol`, `mesh.profile` | owner stream only |

### States it must handle

- **Empty:** no person yet: "Create me" (`POST /me`) or "I already have a Claudio" (join by QR or
  recover from a file). This is a system state: one illustration allowed.
- **Loading:** the status first (`GET /me` never fails), then the device list.
- **Mesh unavailable:** each reason in words with its remedy (no binary: install or point
  `binPath`; vault unsealed: set the vault key; kept dying; unsafe socket dir).
- **Offline device:** in the list as off with "last seen"; never waited on.
- **Version mismatch:** `fit` `device-too-old` / `this-too-old` / `unknown` on a row, with the way
  out (Update all, [screen 4](#4-update-all-my-devices)).
- **No person key here:** enrolling, renaming, revoking and the recovery file are not offered, and
  the page says which of my devices can do them.
- **Enrolment in progress:** the window's countdown, each waiting request, a wrong code (two tries
  left, then refused), expiry, a denied or failed enrolment; on the new device, the code shown large
  and the wait for `completed`.
- **Revoked device:** final; shown how (kept greyed in a "revoked" fold, or gone)?
- **Profile:** a kind blocked by the canary, items needing a secret or a guard confirmation, a
  `conflict` that lost, items not installed here.
- **Error:** every `mesh-*` code of [people.md](../people.md#errors) said in words.
- **Phone:** the list as cells, "⋯" as a `Sheet`, the code entry as six 16 px boxes, QR shown in a
  `Sheet`; the phone is usually the *browser* of a device, never a device itself (plan §7.5).

### Reuse

- `Servers.tsx` and `pages/servers/*`: `ServerRow` (tile, name, status word, facts, actions),
  `pairing.tsx` and `.server-code*` (a code in mono, large, 4 + 4, with its countdown), `LocalName`
  (this device's name card), `EditDialog`'s colour tiles, the `machines` illustration for the empty
  state. Servers is removed in phase 2, so its parts move rather than duplicate.
- `QrCode` and the LAN card's QR-in-a-`Sheet` pattern ([design-system.md](../design-system.md#on-the-local-network-the-first-card-of-remote-access)).
- The Settings row pattern (`PrefRow`, `Changed · Reset`) for the daemon settings and the profile
  switches; `Toggle`, `Collapsible` for "Advanced" (relay, bind, binary).
- The account configuration screens of [accounts.md](../accounts.md) for the profile's item list and
  its "not applied here, and why" lines; the guard confirmations follow `GuardControls`.
- References to open: `DesktopAjustes`, `DesktopAjustesSeguridad`, `DesktopConfiguracionAcceso`,
  `MobileAjustes`, `MobileMas`, `DSEstados`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| Tailscale, Machines page | https://tailscale.com/kb/1176/filter-devices/ | Filters on the Machines page by last seen (`lastseen:connected`, `lastseen:<5d`), version (`version:update-available`), OS, sharing and auto-update, ANDed between filters and kept in the URL as `q=` | A device list whose filters are presence and version, and a filter state that survives in the URL; the "last seen" wording for an off device |
| 1Password, Emergency Kit | https://support.1password.com/emergency-kit/ | A PDF offered at account creation and again under Manage Account → "Save Emergency Kit"; holds the sign-in address, email, Secret Key, a place to write the password and a setup QR; advice to print it and store it with the passport | How to ask for the recovery file at the right moment (right after the first device), and the words that tell the person where to keep it |
| 1Password, set up another device | https://support.1password.com/add-account/ | "Set up another device" from the name menu, a choice per platform, then "Connect account to this app?" to confirm on the new side | The entry point and the confirm step on the enrolled side, phrased as "is this you?" |
| GitHub, device flow | https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow | The device shows an 8-character code with a hyphen; the person types it at `github.com/login/device`, reviews and approves; the code expires in 15 minutes while the device polls | The exact shape of Claudio's flow (the code is shown on the new device and typed on the enrolled one): code grouping, the countdown, and the review before approve |

### Questions for the owner

1. **Page shape.** A: one page, sections Person · Devices · Configuration · Recovery. B: tabs (Devices,
   Configuration, Security). C: Devices as the page, the rest as Settings rows.
2. **Adding a device starts from** A: the enrolled device ("Add a device" opens the window and shows the
   QR) B: the new device ("Join my other Claudio" asks for the QR or a pasted payload) C: both, with the
   same dialog explaining the other side.
3. **The code entry**: A: six single-digit boxes (auto-advance) B: one field grouped 3 + 3 C: the waiting
   request's row expands with the field inline.
4. **`withPersonKey`**: A: a switch in the approve dialog, off by default, with "can add and remove
   devices" as its name B: two buttons ("Add as full device" / "Add without the key") C: decided by the
   device kind (headless never).
5. **Recovery file prompt**: A: right after creating the person, blocking until saved or skipped B: a warn
   line on the page until one exists ("No recovery file yet") C: only when there is one device holding
   the key.
6. **Revoked devices**: A: kept in a folded "Revoked" list with the date and reason B: gone from the list,
   only in the audit.
7. **Profile switches**: A: one row per kind with its count ("Plugins · 12 · 1 needs confirmation") and a
   detail per item B: every item listed flat with its result C: only problems listed ("3 not applied
   here"), the rest summarised.
8. **Enrolment questions (§7.6)**: A: a step of the approve dialog on the enrolled side B: the first screen
   on the new device after `completed` C: both (defaults chosen on approve, changeable on the new device).
9. **Daemon settings** (binary, relay, bind): A: an "Advanced" fold on Me B: Settings → Access & safety.

---

## 2. The device switcher and forwarded pages

**For:** from any of my devices that is on, open another one's pages through this one, and always
know which machine a page writes to (phase 2, plan §7.5, [mesh-devices.md](../mesh-devices.md)).

### What the backend serves

- `GET /me/devices`: this device first, then the others with `online`, `sinceMs`, `lastSeenMs`,
  `rttMs`, `apiVersion`, `serves`, `fit` (`ok`, `device-too-old`, `this-too-old`, `unknown`).
- The gateway `GET POST PUT PATCH DELETE /api/forward/<device>/api/…`, its event stream through it,
  and the terminal's WebSocket with a ticket minted through it. The web client needs a scope for
  `/api/forward/<device>/api`, as `createApi(base)` has for Servers (`lib/server-scope.tsx`).
- Refusals the switcher and the forwarded pages must word: `409 forward.device-offline` (at once,
  never waited on), `forward.device-revoked`, `forward.not-serving`, `forward.version-mismatch` (with
  `update: device | this`), `forward.not-enrolled`, `404 forward.no-such-device`, `503 forward.busy`,
  `forward.mesh-unavailable`, `504 forward.timeout`, `502 forward.target-failed`, `forward.failed`,
  `forward.target-refused`, `forward.redirect-refused`, `413 forward.body-too-large`,
  `403 forward.needs-auth` (auth mode `none` here), `403 forward.device-forbidden` (what a device actor
  may not do there: credentials, auth, read-only, network exposure, the terminal's policy, guards, the
  person's identity and devices).
- `mesh.presence` and `mesh.devices` keep the list live.

### States it must handle

- **One device only** (nothing to switch to): hide the switcher, or show it with "Add a device".
- **Loading:** the list arrives after the shell; the switcher must not shift the top bar.
- **Offline device:** listed as off with last seen, not openable; a page already open on it when it
  goes off (the in-page `Unreachable` with `remote` already exists for Servers).
- **Version mismatch:** listed, never opened, with which side to update.
- **Not serving:** its daemon runs, its core does not (a desktop app with no window? a headless box
  restarting).
- **Device-forbidden pages:** inside a forwarded scope, the pages the device actor may not use
  (Security, LAN, tunnel, terminal policy, guards, Me) must say why rather than fail.
- **Error, timeout, busy.**
- **Phone:** no status bar, so the top bar alone must say where the page writes; the switcher is a
  `Sheet`.

### Reuse

- `ServerSelector` (the first crumb before the project's, `MoreActions` menu, this server pinned plus
  the three used last), `.statusbar-server` (the remote named in the status bar with "Back to this
  server"), `.more-server` on the phone's More sheet, `ServerSkew` / `ServerSkewBanner` (a newer
  remote), `Unreachable` in its `remote` form ([design-system.md](../design-system.md#servers-in-the-shell-the-selector-the-status-bar-item-and-the-settings-switch)).
  All of this is Servers' shell, to be retargeted rather than rebuilt.
- `server-scope.tsx`'s `/s/<id>` URL scope, the base for a `/d/<device>` (or similar) scope.
- References to open: `Topbar.html`, `StatusBar.html`, `Sidebar.html`, `TabBar.html`, `MobileMas`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| AWS console, switch role | https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_switch-role-console.html | The person picks a display name and a colour for a role; while it is active they replace the user name in the navigation bar; "Switch back" returns; the last roles used are listed in the menu | The strongest "you are somewhere else now" cue: the other device's name and colour where my own identity sits, a one-click way back, and a short recent list |
| Vercel, team switcher | https://vercel.com/guides/how-do-i-select-a-team-on-vercel | The switcher sits at the top left of the navigation bar and lists the teams the person belongs to; a default team opens at sign-in; team URLs carry the team (`vercel.com/teams/<name>/…`) | The switcher as the first crumb, and the scope carried in the URL so a link to a page on PC-Rati opens PC-Rati |
| Tailscale, Machines filters | https://tailscale.com/kb/1176/filter-devices/ | Connected / last-seen and version filters on every machine | The per-device line in the switcher: presence word, last seen, version state |

### Questions for the owner

1. **Where the switcher lives.** A: the first crumb of the top bar, as Servers' selector B: the sidebar's
   brand area (one device per "workspace", Slack-style) C: the status bar's first item, opening a sheet.
2. **The "you are on PC-Rati" cue.** A: the device's mark and name in the crumb only B: AWS-style: the
   mark and colour replace my own identity in the top bar, plus a "Back to PC-Yeyo" link C: a thin band in
   the device's colour under the top bar on every forwarded page (one more surface, but unmissable on a
   phone).
3. **The URL.** A: `/d/<device-id>/…` B: `/d/<device-name>/…` (readable, but names can collide and change)
   C: a query (`?on=<id>`).
4. **Which devices are listed.** A: all, off ones greyed B: on ones only, with "N more off" C: recent three
   plus "All devices" (Servers' rule).
5. **Forbidden pages inside a forwarded scope.** A: hidden from the sidebar there B: shown with a lock and
   "only on PC-Rati itself" C: shown and failing with the reason.
6. **A forwarded terminal** (needs the person's allowance there, `remote: tunnel` by default): A: offered
   with the reason when closed B: not offered through the switcher at all.

---

## 3. The aggregated lists

**For:** see the chats, orchestrations and what waits for me on every device that is on, in one list,
without opening each device (phase 2, plan §7.5).

### What the backend serves

| Route | Answer |
| --- | --- |
| `GET /me/devices/chats?limit=&state=` | `{devices, items}`: each item `{device, chat}`, newest activity first across devices; `limit` 1–200, 50 by default |
| `GET /me/devices/orchestrations?limit=` | `{device, orchestration}` items, newest first |
| `GET /me/devices/notifications` | `{device, chat, requests}`: waiting chats (20 at most per device) with their pending permission requests, oldest first; the web turns them into notifications with `waitingDrafts` |

Each device carries a status: `ok`; `off` (never asked); `version-mismatch` with `update`; `error` with
the gateway's `code` (`forward.not-serving`, `forward.timeout` after 5 s per device, the device's own
refusal). A view reads at most 16 MiB. `403 forward.needs-auth` under auth mode `none`. Notifications a
browser makes from its own event stream are not gathered (no server holds them). There is no live event
for the aggregated views: the page refreshes on its own or on demand.

### States it must handle

- **Empty:** no other device; no chats anywhere.
- **Loading:** devices answer at different times (up to 5 s each): partial results as they arrive, or
  one answer?
- **Partial:** some devices `off`, `version-mismatch` or `error` while others are `ok`: the list must
  say what is missing.
- **Auth mode `none`:** the views refuse; say why and link to Access.
- **Opening an item** from another device goes through the switcher's scope ([screen 2](#2-the-device-switcher-and-forwarded-pages)).
- **Phone:** the Chats and Orchestrations tabs are the natural home; the device mark must fit a list
  row.

### Reuse

- `Chats.tsx` (`.crow`, the list toolbar and its filter chips, `.list-more` paging), `Orchestration.tsx`
  list rows and their segmented progress, `Notifications.tsx` / `NotificationPanel.tsx` and the bell,
  `waitingDrafts` in `packages/shared/src/notifications.ts`.
- `Empty` with `chats` / `orchestrations` / `no-results`.
- References to open: `DesktopChats`, `DesktopOrquestaciones`, `MobileChats`, `MobileOrquestaciones`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| GitHub, notifications inbox | https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox | Default filters Assigned, Participating, Review requested and @mentions; up to 15 custom filters; Save, Done (kept 3 months) and Unsubscribe; bulk triage | One inbox over many sources with saved filters, and triage verbs that clear an item; a filter per device would be the analogue of a filter per repository |
| Linear, Inbox | https://linear.app/docs/inbox | Notifications of subscribed issues; read/unread, delete, snooze, unsubscribe by keyboard; a Priority tab selected by default; opening one shows the issue in an Inbox view | A default "needs me" tab over "everything", and keyboard triage |
| Vercel, deployments | https://vercel.com/docs/deployments/managing-deployments | Deployments listed per project after choosing the team; filters by branch, date range, environment and status; redeploy and delete from the row's "…" | A list whose rows carry where they ran (environment ↔ device) as a filterable column rather than a heading |

### Questions for the owner

1. **Where the aggregated lists live.** A: the existing Chats and Orchestrations pages gain a scope
   control ("This device · All my devices") B: new "All my devices" pages C: only on Home, as widgets.
2. **Grouping.** A: one list mixed by time, each row with the device's mark B: grouped by device
   C: mixed, with a device filter chip per device.
3. **Partial results.** A: show what arrived, with a line per missing device ("PC-Rati is off ·
   last seen 2 h ago") B: wait for every device (≤ 5 s) and show once C: show as they arrive, rows
   shifting in.
4. **Notifications.** A: the bell gathers every device's waiting requests, each marked with its device
   B: the bell stays this device's, with a second count "3 on other devices" C: a separate "Waiting on my
   devices" panel.
5. **Answering a waiting request of another device** from the aggregated list: A: inline (approve here,
   through the gateway) B: opens that chat in the device's scope first.

---

## 4. Update all my devices

**For:** one action that brings every one of my devices to the same Claudio, so no device is left out of
range (phase 2, plan §7.5, [mesh-devices.md](../mesh-devices.md#update-all-my-devices)).

### What the backend serves

- `POST /me/devices/update` → `{version, devices}`: each device's `outcome`, `via`, `code`, `message`.
  Outcomes: `started` (downloading), `applying` (restarts once nothing runs, `whenIdle`), `in-progress`,
  `up-to-date`, `newer` (runs a newer Claudio than this one: left alone), `restart-needed` (the desktop
  package is installed and waits for the app's restart, which is the person's), `off`,
  `version-mismatch`, `unsupported` (`update.not-docker`, …), `refused` (`update.needs-auth`,
  `update.busy`, `update.needs-login` …), `error`. 20 s per device.
- The order inside a device is the server bundle first, then the desktop package when needed.
- `GET /me/devices` gives each device's version range and `fit` before and after.
- No progress event of its own: each device's own update routes and `system.release` exist on that
  device ([updates.md](../updates.md)).

### States it must handle

- **Nothing to update:** every device `up-to-date` or `newer`.
- **This device is the oldest:** the action must update this one too, or say "update this one first".
- **Running work:** `applying` waits for idle; the person should know that chats keep running.
- **Restart needed:** the desktop app on another machine waits for its own restart.
- **Off devices:** listed as not updated, with what happens when they come back (nothing automatic).
- **Refused / unsupported / error:** each with its reason in words.
- **Phone:** a full-width action and a stacked per-device result.

### Reuse

- The update banner and dialogs of [updates.md](../updates.md) (`ReloadOffer`, the release notes), the
  Servers row's "Newer than this Claudio" (`.server-row-newer`), `ServerSkewBanner`'s "Update this
  Claudio".
- Status words with `.tone-*`; no spinner unless something is being downloaded or applied (not an
  agent, so: braille spinner beside a verb only, as Servers' "Reconnecting").

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| Tailscale, update clients | https://tailscale.com/kb/1067/update | The Machines page's Version column: grey arrow for an update, red arrow for a security update, none when current; "Start update" from a machine's row, only when the device is online, auto-update is on and the admin has the role; an "Auto-update new devices" switch | The per-device version state as one icon in a column, and an update offered only when it can work, with the reason when it cannot |
| Tailscale, Machines filters | https://tailscale.com/kb/1176/filter-devices/ | `version:update-available` and `auto-update:enabled` filters | Filtering the device list to "needs an update" before acting |
| Home Assistant, update entity | https://www.home-assistant.io/integrations/update/ | Each updatable thing has "Update available" or "Up-to-date", the installed and latest versions, a release summary and link, and a skip that records the skipped version | Installed → latest on one line per device, the release summary beside it, and a per-device skip |

### Questions for the owner

1. **Where the action lives.** A: the device switcher's menu B: the Me page's device list header
   C: both, plus the existing update banner when a device is out of range.
2. **Confirmation.** A: a dialog listing what each device will do (download, apply when idle, needs a
   restart) before starting B: start at once and show the result list.
3. **Result.** A: a per-device result list that stays until dismissed B: a toast summary with "see
   details" C: inline on each device row of the Me page.
4. **Auto-update** (not built): A: out of scope for this round B: ask now whether a later "keep my
   devices updated" switch is wanted.

---

## 5. The placement switch, and where a graph task runs

**For:** let my orchestrations use my other devices' free capacity, and see for each task where it ran
and why (phase 2, [mesh-placement.md](../mesh-placement.md)).

### What the backend serves

- `GET` / `PUT /me/placement` `{enabled}`, off by default, per device; one setting covers placing and
  taking.
- On each task, `placement: OrchestrationTaskPlacement | null` (`packages/shared/src/types.ts`):
  `placementId`, `device`, `deviceName`, `pinned`, `reason` ("why this device, in a line"), `state`
  (`starting`, `running`, `delivering`, `delivered`, `failed`, `stopped`, `lost`, `returned`),
  `baseCommit`, `remoteOrchestrationId`, `remoteChatId` (open through the gateway: the remote chat's
  transcript is the task's log), `remoteStatus`, `resultCommit`, when it last answered, and
  `previousPlacements`.
- A pin: `device` on `OrchestrationTaskSpec` (id or name). Pin failures name their reason:
  `unknown-device`, `ambiguous-device`, `device-offline`, `version-mismatch`, `not-serving`,
  `not-accepting`, `no-clone`, `unreachable`, `no-remote`, `mesh-unavailable`, `merge-pending`,
  `placement-off`.
- `lost`: the task is `interrupted` with "`<device>` went off mid-task; retry it to run it here";
  `POST /orchestrations/:id/tasks/:taskId/retry` runs it here.
- On the target, a placed graph shows in its list with `placedFrom`.
- Not placed: a public `origin` unless pinned; graphs launched by a chat or another device
  (`noPlacement`); workflow graphs, graphs without worktrees, tasks with their own `cwd`, the browser
  specs task.
- Capacity (`presence.list`'s `capacity`: CPUs, load, memory, run slots, live chats) every 5 s.
- No events of the target are followed yet: the entry reads every 3 s.

### States it must handle

- **Off** (the default) and what turning it on means, on both sides.
- **Running here** (most tasks): nothing new should appear.
- **Running elsewhere:** device, why, live state, link to its chat there.
- **Lost:** warn, with the retry here.
- **Failed there / stopped there.**
- **Pinned and refused:** each pin reason in words.
- **Public repository:** never placed unless pinned; a pin publishes the work (the threat model's
  warning).
- **On the target:** a graph placed here from another device.
- **Phone:** the orchestration's task rows on a phone (`MobileOrquestacion`).

### Reuse

- `OrchestrationBoard.tsx`, `OrchestrationDetail.tsx`, the task row's ring spinner and live rail, the
  segmented progress, `TimingsPanel`, `RelaunchPanel` (retry), `WaitLine`, `TaskEditor` (where a pin
  would go), `GraphExtras`.
- The Settings row pattern for the switch; `MachineFigures` for capacity if shown.
- References to open: `DesktopOrquestacion`, `DesktopFlujo`, `MobileOrquestacion`, `DesktopTarea`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| Kubernetes, kube-scheduler | https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/ | Two steps: filtering drops nodes that cannot run the pod (the feasible ones remain), scoring ranks them and the best wins, ties at random; with no feasible node the pod stays pending | The two-part "why": which devices could not take it (and why) and why the chosen one beat this one; Claudio's `reason` line is the score's summary |
| HashiCorp Nomad, placement | https://developer.hashicorp.com/nomad/docs/concepts/scheduling/placement | Constraints are hard (placement fails), affinities soft; an unplaceable job gets a blocked evaluation that retries; `nomad eval status` shows placement failures | Pin = constraint (fails with its reason), automatic = preference; how to word a placement failure |
| Buildkite, agent targeting | https://buildkite.com/docs/agent/v3/cli-start#agent-targeting | Agents advertise tags; a step's `agents:` key lists the tags it needs and runs only on an agent with all of them | The pin in the graph editor as a small "run on" field, not a scheduler UI |
| GitHub Actions, self-hosted runners in a workflow | https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/use-in-a-workflow | `runs-on` labels route a job to runners carrying all of them; the repository lists its runners and labels under Actions → Runners | The same idea in a form the owner already knows from CI |

### Questions for the owner

1. **The switch's home.** A: a row on the Me page ("Share my devices' capacity") B: Settings → Runs &
   spend, beside the machine's figures C: in the orchestration launch form, per graph, with the device
   setting as its default.
2. **Where a task shows its device.** A: a device mark on the task row only when it left this device
   B: a "Where" column for every task C: only in the task's detail.
3. **The "why".** A: the `reason` line under the mark B: a popover with the candidates and why each lost
   (needs the backend to keep the candidates, which it does not today) C: only for a pinned or lost task.
4. **The pin.** A: a "Run on" `Select` in the task editor (Auto, this device, each device) B: not exposed
   in the UI for now (API only).
5. **Lost tasks.** A: the existing interrupted styling plus "PC-Rati went off" and Retry here B: a
   dedicated warn panel at the head of the orchestration.
6. **On the target**, a placed graph: A: in the normal Orchestrations list with "from PC-Yeyo"
   B: a separate filter "Placed here".

---

## 6. The All projects board for shared projects

**For:** the board across every project, where a shared project's items carry several assignees among
its members, and the owner's intake policy and my own intake are set (phase 3,
[mesh-shared-projects.md](../mesh-shared-projects.md)).

### What the backend serves

- The work item routes as today; a shared item adds `sharedId` (the same on every device; keys like
  `AGN-12` differ per device), `assignees` (persons by person id and local roles), shared relations
  and milestones, and history entries that name another member (`actor.person`) and their agent.
- Filters: `assignee=person`, `person:<id>`, `role:<role>`, `none`.
- Shared-project rules that the board must word: Done only by a person (`403` to an agent);
  `DELETE` of a shared item `409` (Done is where it ends); a viewer or a removed member `403` on every
  write; `503` while the mesh does not run or before the project was read once; an assignee who is not a
  member `400`.
- `GET /shared-projects`: each project's mesh id, name, owner, `role`, `remote`, `hash`, item count
  and members.
- Intake: `GET /projects/:id/sharing/intake` `{policy, mine, mayCreate}`;
  `PUT …/intake/policy {create: members | owner | people, creators?, agents?, arrival: nobody | creator | people, arrivalPeople?}`
  (owner only, `403 mesh-not-owner`); `PUT …/intake/mine {mode: manual | flow | agent, agent?, device?}`.
- Arrivals per item: `waiting` (with why: an agent assigned it), `flow`, `flow-off`, `agent`, `failed`
  (`agent-unknown` …), `elsewhere` (another of my devices acts), `skipped`.
- Claims on the board: the projection's `claims` record when work started; the live claims are served
  only per chat (`GET /chats/:id/mesh/claims`). **Gap:** no route serves a shared project's live claims
  or members' presence to the board; the design may need one.
- Events: `workitem.*`, `milestone.changed`, `mesh.project` (`shared`, `joined`, `left`, `members`,
  `board`, `trackers`).

### States it must handle

- **No shared project:** the board is today's.
- **Loading / mesh not running:** a shared project read-only with `503` on writes.
- **Viewer:** read-only board, and why.
- **Removed member:** my rows stay; writes refused.
- **Several assignees:** two, three, eight people on one card; two claims on one item (each assignee's
  agent).
- **Intake outcomes** on a card assigned to me: waiting for me, started by the flow, started by an agent,
  failed to start.
- **Done by an agent refused.**
- **Phone:** the board as sections (`wi-jump`), the card's assignee stack at 44 px targets.

### Reuse

- `pages/tasks/Board.tsx`, `List.tsx`, `WorkItem.tsx`, the card anatomy (`.workitem-card*`,
  `WorkItemStrip` led by its actor), `.workitem-project` on All projects, `RoleAvatar` vs `.monogram`,
  the filter chips, `Milestones.tsx`, the relation rows, `.history-entry` and `.comment` (an agent's
  comment carries the `›_` mark and its chat).
- `pages/team/Flow.tsx` for the `flow` intake, the agent definitions list for the `agent` intake.
- References to open: `DesktopTablero`, `DesktopTableroEquipo`, `DesktopTareasTodos`, `DesktopTarea`,
  `DSTablero`, `MobileTablero`, `MobileTableroFiltros`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| GitHub Projects | https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects | Table, board and roadmap views over issues and pull requests; assignees, milestones, labels and up to 50 custom fields; filter, sort, slice and group, and grouping by assignee lets you reassign by dragging | Group or slice the All projects board by assignee, and drag between people's groups to reassign |
| GitLab, multiple assignees | https://docs.gitlab.com/user/project/issues/multiple_assignees_for_issues/ | Several assignees chosen in the sidebar's Assignees dropdown, which stays open; `/assign` and `/unassign`; every assignee notified as a single one would be | The multi-select assignee picker that stays open, and the rule that assignees remove themselves when done |
| Linear, Triage | https://linear.app/docs/triage | An intake inbox per team for issues from integrations and outsiders; Accept, Decline, Duplicate and Snooze by keyboard; triage responsibility rotates among members; rules route or set properties | The owner's intake policy (who may create, who an item arrives assigned to) as a team-level setting with a visible effect, and "arrived, waiting for me" as its own place |

### Questions for the owner

1. **Several assignees on a card.** A: overlapping round monograms, up to three plus "+2" B: one line of
   first names C: the first assignee and a count.
2. **"Ana · her agent *backend* works on it"** (plan §3.1): A: in the card's strip, led by Ana's round
   monogram B: a second, smaller line under the strip C: only in the item's detail.
3. **Shared vs local projects on All projects.** A: a quiet "shared" mark on the project name of each card
   B: a filter "Shared with others" C: both.
4. **Intake policy (owner)** lives in A: the project's Settings tab, a "Sharing" section B: the members
   screen ([screen 8](#8-members-and-invites)).
5. **My intake** (`manual`, `flow`, `agent`, and which device acts) lives in A: the project's Settings,
   per project B: the For you page, per project C: asked once when I join, changeable in Settings.
6. **The `agent` intake runs another member's item with this device's default permission mode** (review
   finding, low): A: say so next to the choice B: require a permission mode for intake runs.
7. **Shared item ids.** Keys differ per device. A: show the local key only B: show the shared id in the
   item's detail (mono, copyable) for talking to teammates.
8. **The board's live claims and presence** need a project-level route. A: design for it now (the
   backend adds it) B: show only what the projection records (when work started).

---

## 7. For you

**For:** everything that waits for me, across every project, shared or not: assigned, a decision, a
review, a mention (phase 3).

### What the backend serves

- `GET /for-you?limit&cursor`: `{entries, total, nextCursor}`; each entry `{item, projectName, shared,
  reasons, at}`, newest first, 50 by default, 200 at most.
- Reasons: `assigned`; `decision` with a `WorkItemWaitReason` (an approval, a verdict after its bounces,
  a merge); `review` (in review with nothing working on it); `mention` (`commentId`, `by`, in the last 90
  days, by name).
- Read from the rows, so it needs no mesh. Known limits: mentions by name only; items of a project whose
  Board module is off and of a project I was removed from still show.
- No event of its own: the `workitem.*` events say when to read again.

### States it must handle

- **Empty:** nothing waits for me (a positive empty state).
- **Loading / paging:** `.list-more` rather than infinite scroll.
- **Several reasons on one item** (assigned and mentioned).
- **Shared vs local items** (`shared`).
- **Intake waiting** items (an agent assigned it, so it waits for me).
- **Phone:** a list of cells; the Home tab is the likely place.

### Reuse

- Home's widgets (`pages/dashboard/widgets`, the editable Home and its add-widget picker), the task
  list rows (`.list-row` variants), `.workitem-key`, `WorkItemStrip` states ("te espera"), the idle
  status for "waiting for the person", `Empty`.
- References to open: `DesktopInicioWidgetsNuevos`, `MobileInicio`, `DesktopTareasLista`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| Jira, For you page | https://support.atlassian.com/jira-software-cloud/docs/what-is-the-for-you-page/ | A "Recommended" feed with sections such as "Reply to mentions", "Approve waiting work" and "Review pull request", then Assigned to me, Starred, Worked on and Viewed | Sections named by the action I owe ("Approve", "Reply", "Review") rather than by reason codes; the same name, *For you* |
| Linear, My issues | https://linear.app/docs/my-issues | Tabs Assigned, Created, Subscribed and Activity; Assigned grouped by urgency, SLA, blockers, cycle and status, priority inside each group; grouping changeable in Display options | Grouping the list by what to do first, with a display menu to change it |
| GitHub, notification reasons | https://docs.github.com/en/subscriptions-and-notifications/concepts/about-notifications | Reasons such as assign, mention, team mention, subscribed and review requested; each row shows one reason, chosen by a fixed priority when several apply | One reason label per row with a fixed priority, the others behind it |

### Questions for the owner

1. **Where For you lives.** A: a Home widget (and the phone's Home) B: its own page in the Work group
   C: a tab of the Tasks page beside the board and the list.
2. **Grouping.** A: by reason (Decide · Review · Assigned · Mentioned) B: by project C: one list by time
   with reason chips.
3. **Several reasons.** A: one label by priority (GitHub) B: every reason as chips.
4. **Actions on the row.** A: open only B: the reason's own action inline ("Approve and move to Done",
   "Work on it") C: a snooze, as Linear's and GitHub's inboxes have (not built).
5. **Count in the shell.** A: a count on the nav item B: none (the bell already counts).

---

## 8. Members and invites

**For:** share a project with other people, invite them with a ticket, join from a ticket, change a
role, remove a member, leave (phase 3).

### What the backend serves

| Need | Route | Notes |
| --- | --- | --- |
| Share | `POST /projects/:id/sharing {remote?}` | needs a git remote (`upstream`, `origin`, the only one, or the one named) and the person key; `409 no-remote`, `already-shared`, `mesh-no-person-key`; sends every item as the first ops |
| State | `GET /projects/:id/sharing` | `{projectId, shared}`, null when not shared |
| Invite | `POST /projects/:id/sharing/invites {person, name, role?, ttlMs?}` | owner only; by **person id** (64 hex, from the invitee's own `GET /me`); answers a ticket for that person only, handed over out of band |
| Inspect a ticket | `POST /shared-projects/inspect {ticket}` | project, owner, invitee, role, remote, expiry, `forMe`, `joinedAs`, the local `checkouts` of the repository |
| Join | `POST /shared-projects/join {ticket, projectId?}` | `201 {shared, itemsShared}`; `409 no-checkout` (add the clone first), `ambiguous-checkout`, `not-a-checkout`, `already-shared`, `already-joined`, `not-invitee`, `ticket-expired`. **Joining shares the joiner's own items too** |
| Members | `GET /shared-projects` (members with `person`, `name`, `role` owner / member / viewer or null once removed, `addedAt`, `removedAt`, `devices`, `me`) | |
| Role, remove | `PATCH` / `DELETE /projects/:id/sharing/members/:person` | owner only |
| Leave | `DELETE /projects/:id/sharing` | per device; items stay local; `409 owner` for the owner; the person stays a member until the owner removes them |
| Events | `mesh.project` (`shared`, `joined`, `left`, `members`) | owner stream only |

Gaps: no pending-invite list (the ticket is not stored as an invite on the owner's side); no presence per
member outside a chat (`/chats/:id/mesh/presence`).

### States it must handle

- **Not shared** (a local project): the way in, and what sharing sends where (the remote's refs, always
  encrypted).
- **No remote / no person key** on this device.
- **Owner vs member vs viewer** views of the same screen.
- **Invite:** the person id is long and must be copied from the invitee: how they find it.
- **Join:** a ticket for someone else, expired, already joined, no checkout, several checkouts; the
  review finding asks the accept screen to show **which checkout and how many of its items will be
  shared** before joining.
- **Removed:** what a removed person sees (writes refused, their rows stay).
- **Leave:** per device only, and the owner cannot.
- **Phone:** a ticket is long text: copy and share sheet, or QR?

### Reuse

- `pages/team/Members.tsx` and `.member-card*` (but those are roles, squircles; people are round),
  `AddMember.tsx`'s dialog shape, `Dialog`, `Sheet`, `MoreActions` for a member's "⋯".
- Servers' pairing code display (`.server-code*`) and `QrCode` for a ticket.
- The project page's tabs (`.proj-tabs`): Sharing could be a tab or a Settings section.
- `Empty` with `team` for "only you here".
- References to open: `DesktopEquipo`, `DesktopEquipoVacio`, `DesktopMiembro`, `DesktopProyectoAjustes`,
  `MobileEquipo`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| Notion, sharing and permissions | https://www.notion.com/help/sharing-and-permissions | "Share" at the top of a page; invite by name or email; a permission dropdown per person (Full access, Can edit, Can comment, Can view) with Remove at its foot; hovering a level says where the access comes from; general access (only invited, workspace, anyone with the link) | A single Share popover that lists who has access with a role dropdown per person, Remove inside that dropdown |
| Tailscale, sharing a machine | https://tailscale.com/kb/1084/sharing | Email invites are single-use links; link invites single-use or reusable (up to 1,000), unused links expire after 30 days; revoke from the Share dialog; the dialog shows who accepted; shared machines are flagged in the list | The ticket as a link-like object with an expiry, a "revoke invite" action, and "accepted by" shown where it was made |
| GitHub, inviting collaborators | https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/inviting-collaborators-to-a-personal-repository | Settings → Collaborators → Add people, search by username or email, the invitee gets an email and gains access once they accept | Members as a Settings section of the repository (project), the simplest owner flow |

### Questions for the owner

1. **Where sharing lives.** A: a Share button in the project header opening a Notion-style popover
   B: a "People" tab of the project C: a section of the project's Settings.
2. **Finding a person id to invite.** A: the invitee copies "my person id" from their Me page and sends it
   B: a two-step: the invitee sends a "join request" code first, the owner turns it into a ticket
   C: both.
3. **Handing over the ticket.** A: copy as text B: QR in a `Sheet` C: both, plus the phone's share sheet.
4. **Join entry point.** A: "Join a shared project" on the Projects page B: paste anywhere (the command
   palette recognises a ticket) C: both.
5. **The accept screen** must show the checkout and the items that will be shared: A: a confirmation
   dialog with the count and a list B: a full page with the project's preview.
6. **Roles shown as** A: a `Select` per member (member / viewer) B: words only, changed in the "⋯".
7. **Removed members**: A: kept in a folded "Former members" list B: gone.

---

## 9. Shared project memory and decisions with approvals

**For:** a shared project's journal as the team's memory: structured decisions that bind once the owner's
approval rule is met, and that later decisions supersede (phase 3,
[mesh-shared-memory.md](../mesh-shared-memory.md)).

### What the backend serves

- `GET /projects/:id/journal?limit=&before=`: entries with `kind` (`decision`, `memory`, `note`,
  `closed`), `status` (`proposed`, `approved`, `superseded`), `approvals` (who and when),
  `approvalsNeeded`, `mayApprove`, `author_person` / teammate, and a decision's structure: `title`,
  `context`, `decided`, `rejected` (`{option, why}` up to 32), `items`, `chats`, `files`, `supersedes`,
  `supersededBy`.
- `POST /projects/:id/journal` with the structure; in a shared project it answers once the log holds it.
- `POST /journal/:entryId/approve`: `409 not-shared`, `not-proposed`, `not-sent`, `403 not-an-approver`.
- `GET /projects/:id/sharing/approval` `{rule, mayApprove, proposed}`; `PUT` `{approvers: members | owner |
  people, people?, required 1–16}` (owner only).
- Entries are immutable and never deleted (`409`); no rejection or withdrawal (a superseding decision
  replaces one); a rule that cannot be met leaves entries proposed for good.
- Agents never write to the log: their memory proposals stay on their device until a person approves
  them (`memory-proposals` routes).
- Memory search (`GET /memory/search`) marks `status` and `teammate`; superseded entries rank at a
  quarter.
- Events: `journal.changed` (`added`, `updated`, `removed`), `memory.proposal`.

### States it must handle

- **Empty journal.**
- **Proposed, waiting for me** (I may approve) vs **waiting for others** (I may not).
- **Approved**, **superseded** (still found, marked, ranked down).
- **A rule that cannot be met** (more `required` than approvers).
- **A teammate's entry** vs mine.
- **Viewer / removed** (no writes), mesh not running (`503` on writes).
- **A local project** (no approvals, decisions bind at once, same structure).
- **Phone:** the three Memory tabs exist (`MobileMemoria`, `MobileMemoriaDiario`, `MobileMemoriaCLI`).

### Reuse

- `pages/home/ProjectMemory.tsx`, `memory/Journal.tsx`, `memory/Proposals.tsx` (`.memory-proposal`:
  approve, edit, discard; the idle rail and "N esperan tu aprobación"), `ProjectDecisions.tsx`,
  `DecisionMark` (the "decided" mark), `.history-entry`.
- `DiffView` is not needed: entries are never edited.
- References to open: `DesktopMemoria`, `MobileMemoria`, `MobileMemoriaDecidido`, `MobileMemoriaDiario`,
  `DesktopTableroDecidido`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| MADR (Markdown Architectural Decision Records) | https://adr.github.io/madr/ | Title, Context and Problem Statement, optional Decision Drivers, Considered Options, Decision Outcome (with Consequences and Confirmation), optional Pros and Cons; status only as optional front matter, no "supersedes" section | The decision card's reading order maps one to one onto `title`, `context`, `rejected`, `decided`; Claudio adds the status and supersession MADR lacks |
| GitHub, required pull request reviews | https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches | A required number of approving reviews before merging, from people with write access or code owners; stale approvals can be dismissed; pending reviews block | "1 of 2 approvals" as the shape of a proposed decision, and the owner's rule as a protected-branch-like setting |
| Loomio, proposals | https://www.loomio.com/docs/en/user_manual/polls/proposals | People respond to a proposal with options and reasons, can change their response while it is open; when it closes an outcome is published; the whole discussion, votes and outcome form the record | A decision as a record of how it was reached, with each approver's name and time on it |

### Questions for the owner

1. **Decision display.** A: a card with the MADR sections, folded to title + decided B: a list row with
   a detail panel C: a timeline, superseded decisions linked to their replacements.
2. **Proposed decisions** show A: in the journal with an idle "waits for 1 more" and Approve inline
   B: in a separate "To approve" section at the top C: also in For you as a `decision` reason (needs the
   backend to add it).
3. **Superseded** entries: A: struck through with "replaced by …" B: folded away under the decision that
   replaced them C: shown dimmed in place.
4. **Writing a decision.** A: a structured form (title, context, decided, options rejected) B: free text
   with an optional "add structure" C: only from a chat (the agent drafts, a person approves).
5. **The approval rule** lives in A: the project's Settings → Sharing B: the Memory tab's header
   C: the members screen.
6. **No rejection exists.** A: keep it so (supersede to replace) B: ask the backend for a "withdraw" by
   the author.

---

## 10. The agent message card in a chat, and the claims indicator

**For:** read, at a glance, that a message came from another of my machines or from another person's
agent, and see who holds the item or branch a chat works on (phase 4, plan §5.4,
[mesh-coordination.md](../mesh-coordination.md)).

### What the backend serves

- The card's data: `RemoteAgentEnd` (`kind: 'remote'`, `person {id, name}`, `device {id, name}`,
  `agent` — **null today for messages over the log**, the op has no field —, `chat`, `project`), read
  from Claudio's record keyed by the message's uuid, never from the text.
- `GET /chats/:id/mesh/inbox`: `MeshInboxMessage` with `state` (`queued`, `delivered`, `rejected`,
  `undelivered`), the policy's last `reason` (`policy-off`, `not-listed`, busy, daily cap, minimum
  interval, quota guard, `bypassPermissions` …), `woke`, `delivered_at`.
- Sending: `POST /chats/:id/mesh/messages {to, toChat?, text}` → `{id, acked}`; the sender's outbox
  keeps it until acked. A message without `toChat` waits in the log and wakes nothing, and **no route
  lists such messages, nor the channel's posts** (gap).
- Claims: `GET /chats/:id/mesh/claims` (target item or branch, holder person / device / chat, `since`,
  `expiresInMs`, `mine`); `POST …/claims`, `…/claims/release`; notices in the chat with
  `data.reason` `claim-lost` (`why`: `restart`, `refused`, `race`) and `claim-refused`;
  `409 item-claimed-by-you` when a second chat of mine would start on an item I hold.
- Presence: `GET /chats/:id/mesh/presence` (members, roles, devices, `online`).
- Wake policy (per shared project, mine): `GET` / `PUT /projects/:id/sharing/wake` `{mode: off | members |
  listed, people, dailyCap (20), minIntervalMs (10 min), quotaGuard (0.85), allowBypass}`.
- `notice` with `reason: 'model-fallback'` when the CLI's safeguards switched model.

### States it must handle

- **Scope of the sender:** same session (today's card, unchanged), another of my machines, another
  person's agent; sent by me to another machine or person (the receiver's marks and the delivery
  state).
- **Delivery states:** queued (peer off, or waiting for the policy, with why), delivered, read,
  **woke its agent**, rejected, undelivered.
- **Unknown agent name** (`agent` null).
- **Claims:** free, mine, held by my other chat (refused to start), held by a teammate (advisory),
  lost after a restart, a race lost.
- **Wake policy off** (the default): messages wait; how the person learns there is something waiting.
- **Phone:** the card at 10 × 12 padding, the head wrapping, 44 px targets for the links.

### Reuse

- `AgentMessageCard`, `SystemRow`, `RelayRow` in `packages/chat-ui/src/components/AgentMessages.tsx`;
  `.agent-msg`, `.agent-msg-head`, `.agent-msg-note` ("a teammate's text read as data"),
  `.agent-msg-not-sent` ([design-system.md](../design-system.md#agent-messages-and-claudios-system-rows)).
- `.notice` rows for claim notices; `.chat-part-of` ("Trabaja en AGN-28 · En curso") as the natural
  place for a claim indicator; `Tag`.
- Rules from §5.4 that hold whatever is chosen: never colour alone, no new gradient or moving element,
  the receiver's machine or person is a link to its presence.
- References to open: `DesktopChatEnMarcha`, `DesktopChatLlamadas`, `DesktopChatTarea`, `MobileChat`,
  `MobileChatTarea`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| Slack Connect | https://slack.com/help/articles/115004151203-Slack-Connect-guide--work-with-external-organizations | External people's photos carry their organisation's Slack icon in the bottom-right corner; apps from another organisation show its icon by the name; a banner in the conversation says external organisations are present; such conversations group under External Connections | A corner mark on the avatar for "another person's", and a quiet banner when a chat contains teammates' messages |
| Figma, collaborating in a file | https://help.figma.com/hc/en-us/articles/360040322673-View-files-with-other-collaborators | Avatars in the toolbar show who is in the file; clicking one follows that person; while following, a border in that person's avatar colour surrounds the canvas, and a message says whom you follow | The claims indicator as avatars of who is on this item now, each a link to their presence, with colour always paired with a name |
| Slack, huddles | https://slack.com/help/articles/4402059015315-Use-huddles-in-Slack | A headphones icon next to a channel in the sidebar while a huddle runs there, on desktop and on the phone's Home | A single small glyph on a list row meaning "someone is working here now", without motion |
| Linear, agents | https://linear.app/docs/agents-in-linear | Agents are assigned like people from the assignee menu; delegated issues stay in the person's My issues; a Delegate filter; each agent has its own page of activity | An agent shown as acting for a person ("Ana's agent"), the person staying accountable |

### Questions for the owner

1. **Another machine of mine** (§5.4: the device mark before the sender's name): A: mark + "backend ·
   PC-Rati" exactly as the plan says B: the device name as a second line of the head C: only the mark,
   the name in a tooltip (fails "never colour alone" unless the mark has letters).
2. **Another person's agent's rail variant.** A: the violet rail dashed B: a double rail C: the rail in
   `--fg-3` plus the round avatar (the colour stays for "agents", the avatar says "not mine").
3. **Delivery state of a message I sent.** A: a word at the end of the head ("queued · PC-Ana is off")
   B: a small status line under the body C: only when not delivered.
4. **"Woke its agent".** A: an explicit word with an icon B: no difference from "delivered".
5. **Where the claims indicator sits.** A: in `.chat-part-of` under the chat's header ("AGN-12 · Ana's
   agent also on it") B: a chip in the composer's status row C: on the item card only (board), not in
   the chat.
6. **Wake policy screen.** A: per project in the project's Settings → Sharing B: in the chat's "⋯" for that
   project C: on the Me page, one list for all my shared projects.
7. **Messages that wait (policy off)**: A: a count on the chat row and a fold over the composer (as
   scheduled turns) B: a notification C: only through `mesh_inbox` (the agent reads them).

---

## 11. Tracker sync ownership in a shared project

**For:** in a shared project, see which member's device syncs each issue tracker, take it over when
allowed, and understand why my own import or sync is refused (phase 5,
[mesh-trackers.md](../mesh-trackers.md)).

### What the backend serves

- `GET /projects/:id/sharing/trackers` (`SharedTrackerSync`): this device's own `tracker` (configured and
  switched on, or null), and per tracker the owner's device and person with their names, `me`, `since`,
  `stale`.
- `POST /projects/:id/sharing/trackers/owner`: take the sync of this device's tracker (same scope and
  instance, or anywhere for the shared project's owner); `409 no-tracker`, `409 sync-held`.
- Import on a non-owner: `409 not-sync-owner`, naming the owner's person and device; with no owner and
  this device able, the import takes the sync first.
- Each issue on a shared item: `tracker`, `scope`, `key`, `url` (built from the owner's instance),
  `title`, `state`, `syncState`, `syncReason` (`forbidden` for a link outside the owner's scope,
  `rate-limited`, `closing-unchecked` …); at most 20 per item. **Sync again** from any device asks the
  owner.
- Handover rules the screen may need to explain: renewal every 8 h, stale after 24 h, or 30 min after an
  unanswered ask; a release before leaving; revoked or removed owners own nothing.
- Budget: 6 tracker calls per item and 60 per member an hour on the owner's account.
- Event: `mesh.project` with `change: 'trackers'`. The channel's tracker posts are hidden from channel
  screens (`isTrackerSyncPost`).

### States it must handle

- **Nobody syncs** (no member has the tracker configured).
- **I sync** / **a teammate syncs** (person and device named) / **stale owner**.
- **I could take it** (same scope) vs **I cannot** (`sync-held`) vs **I am the project owner** (always
  can).
- **My import refused** (`not-sync-owner`).
- **An issue chip** on a shared item: synced, failed with reason, rate-limited, forbidden (outside the
  owner's scope), closing unchecked.
- **Phone.**

### Reuse

- `pages/home/ProjectTracker.tsx` and `project-tracker.ts`, `ImportIssues.tsx`, the issue chip and
  key (`design-system.md` "Tracker issues: the import, the issue chip and the card's key"), "The
  project's tracker" section, `ProviderRow` / `HostRefused` for readiness.
- References to open: `DesktopProyectoTracker`, `DesktopProyectoTrackerEstados`, `DesktopImportarIssues`,
  `DesktopIntegracionesTrackers`, `MobileProyectoTracker`, `MobileProyectoTrackerEstados`.

### References

| Product | URL | What we saw | What to borrow |
| --- | --- | --- | --- |
| Linear, GitHub integration | https://linear.app/docs/github.md | A sync is added per repository and team; one-way or two-way, only one repository two-way at a time; members without a connected GitHub account cannot reply and are not mapped as assignees; synced issues carry a banner with the connection's status or error | One sync per tracker and project, a banner on the item with the sync's state, and "connect your own account" as the reason a member cannot act |
| Unito, the account a flow syncs with | https://guide.unito.io/how-do-you-change-the-tool-account-used-to-sync | Each flow relies on one tool account; changing it means connecting another account and picking it on the flow; without access the flow warns "no access"; a service account avoids synced comments looking like the flow creator's | Naming whose account writes to the tracker, and a clear "take over the sync" action that changes it |

### Questions for the owner

1. **Where it shows.** A: on the project's Tracker tab, one line "Synced by Jose · PC-Yeyo · since 3 h"
   B: in the shared project's Settings → Sharing C: only when something is refused (import, sync).
2. **Taking over.** A: a button on that line, enabled only when allowed, with why when not B: offered
   only on a refusal ("Take over the sync").
3. **Stale owner.** A: a warn word ("not heard from in 26 h") B: neutral, since another device takes over
   on its own.
4. **Issue chips on another member's item** outside the owner's scope (`forbidden`): A: the chip in bad
   with its reason B: neutral with "not synced: outside Jose's scope".
5. **Budget hits** (`rate-limited`): A: shown on the chip B: also as a line on the Tracker tab.

---

## What the round produces

For each screen, once the owner has answered:

- the choices, recorded in the mesh plan's Outcome;
- a static prototype in `docs/design-system/reference/` (dark and light screenshots) when the screen is
  new, following the existing `Desktop*` / `Mobile*` naming;
- the new classes and variants in `docs/design-system.md` and `claudio-ds.css`, in the pull request that
  builds the screen;
- backend gaps the choices need, as issues before the build: the board's live claims and presence per
  project ([screen 6](#6-the-all-projects-board-for-shared-projects)); a pending-invite list
  ([screen 8](#8-members-and-invites)); listing messages without a chat and the channel's posts
  ([screen 10](#10-the-agent-message-card-in-a-chat-and-the-claims-indicator)); the sending agent's name
  in a message op; placement candidates for a richer "why" ([screen 5](#5-the-placement-switch-and-where-a-graph-task-runs)).

## Related

[[plans/people-projects-mesh.md]] · [[people.md]] · [[mesh-profile.md]] · [[mesh-devices.md]] ·
[[mesh-placement.md]] · [[mesh-shared-projects.md]] · [[mesh-shared-memory.md]] ·
[[mesh-coordination.md]] · [[mesh-trackers.md]] · [[rest-api.md]] · [[design-system.md]] ·
[[decisions/remove-servers.md]] · [[plans/claudio-designer.md]]
