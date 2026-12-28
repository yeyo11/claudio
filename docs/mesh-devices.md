---
created_at: 2026-12-18T12:00:00Z
updated_at: 2026-12-28T12:00:00Z
tags:
    - mesh
    - remote-access
    - security
    - updates
    - feature
---
# My devices: the gateway, the views across them and Update all my devices

Plan §7.5 of [people, machines and shared projects](plans/people-projects-mesh.md), phase 2: any of
the person's devices that is on is an entry point to every other one that is on. The entry device's
core forwards a request over the two `claudio-mesh` daemons
([mesh-daemon.md](mesh-daemon.md#forwarding-between-my-devices)) to the other device's core, which
serves it as **the person, through device D** (the actor `device:<id>`). On top of the gateway, the
person sees the chats, orchestrations and waiting requests of every device at once, and updates them
all with one call. No address, pairing code, token or certificate is set up on either side: the
device list and the daemons' admission are the whole trust.

This page is the API and the core; the screens are [devices-ui.md](devices-ui.md).

## The routes

| Route | What |
| --- | --- |
| `GET /me/devices` | This device first, then the others: presence, `apiVersion`, `serves`, `fit` |
| `GET POST PUT PATCH DELETE /forward/:device/*` | The gateway: that device's `/api/*` |
| `GET /me/devices/chats` | The chats of every device that is on |
| `GET /me/devices/orchestrations` | Their orchestrations |
| `GET /me/devices/notifications` | What waits for the person on each: waiting chats and their requests |
| `GET /me/devices/update` | What Update all my devices would do, without doing it |
| `POST /me/devices/update` | Update all my devices |
| `GET PUT /me/devices/auto-update` | Keep my devices up to date: the setting, the next run and the last runs |

Every route is `person`: a chat's token is refused (`403 chat-forbidden`). The full list of codes is
in [rest-api.md](rest-api.md#people). While the mesh is not running they answer
`503 mesh-unavailable`, and `409 mesh-not-enrolled` on a device that is not enrolled.

## The device list

`GET /me/devices` (`MyDevice[]`) reads `presence.list` and puts this device first. For each other
device: `online`, `sinceMs`, `lastSeenMs`, `rttMs`, `apiVersion` (the range its core serves forwarded
requests with, as its daemon last heard it; null while it does not serve or is off), `serves`, and
`fit`, from `apiFit` ([the version range](#the-version-range)): `ok`, `device-too-old` (update that
device), `this-too-old` (update this one) or `unknown`. A device out of range is shown as such, never
opened. This device is `self`, `fit: ok`, and `serves` while its `ForwardServer` holds `forward.serve`
on the daemon that runs now.

## The version range

`API_VERSION` and `API_VERSION_MIN` are integers in `packages/shared/src/types.ts` (both 1). A core
answers its routes correctly for `min..current`, and `GET /api/meta` says that range; a web is built
for one `API_VERSION`. Bump `API_VERSION` on any change that breaks an older web talking to this API
through the gateway, and `API_VERSION_MIN` when old routes are dropped.

Outside the range a device is never half-used:

- **The gateway** refuses it before any route: the daemon answers `version-mismatch` and the entry
  says `409 forward.version-mismatch` with `update`, the side to update (`device` or `this`), from
  the range presence last heard (`apiFit` in `packages/core/src/mesh/forward.ts`).
- **The device list** marks it `device-too-old` or `this-too-old`, and the switcher greys it with the
  words for each ([devices-ui.md](devices-ui.md#the-device-switcher-21-a-24-a-x5-b)).
- **The web's gate** (`DeviceScopeGate`) reads the device's `/meta` before drawing its pages: a
  device out of range, or one whose `/meta` fails, gets one screen that says so, with the way back to
  this device.

Inside the range a device can still run a newer release than this one. The routes fit, but the
pages are always this device's own build, so what the newer release added to the UI does not show.
Two rules hold:

- **The reload offer reads only this device's hello.** `noticeServerVersion`
  (`apps/web/src/lib/reload.ts`) ignores the hello of another device's event stream: nothing a
  reload brings changes what this device serves.
- **The skew is said where it shows.** On another device's pages, a warn notice takes the reload
  banner's place when that device's `/meta` version is newer than the page's build, named after the
  device, with a way to update this one; it can be dismissed per device and version for the tab. The
  comparison is `isNewerVersion`, by numbers.

## The gateway, entry side

`/api/forward/<device>/api/…` is that device's `/api/…` (`apps/api/src/routes/forward.ts`, the rules
in `packages/core/src/mesh/gateway.ts`). It keeps every lesson of
the gateway of Servers, the feature it replaced ([decisions/remove-servers.md](decisions/remove-servers.md));
only the transport changed, from a paired token over HTTPS to the daemons' authenticated iroh stream.

- **Only the person, signed in.** The owner's token or OIDC identity (`403 forward.not-owner` for
  anyone else). Under auth mode `none` the gateway and the views refuse everyone with
  `403 forward.needs-auth`, as updates refuse with `update.needs-auth`: there every process of the
  machine is `local` (another user, a chat that dropped its token, a page's `<img>` on `localhost`),
  and the gateway would make each of them the owner of every other device. A forwarded request
  (`device:*`) is a second hop: `403 forward.one-hop`. `400 forward.self`
  names this device.
- **The path** must stay under `/api/` however it is decoded: decoded up to four times, every spelling
  checked for dot segments, `//`, backslashes, spaces and control characters; an encoded slash,
  backslash, dot or NUL is refused outright (`400 forward.path-refused`), as the daemons refuse it.
  **One hop:** never `/api/forward`, nor `/api/servers` or `/api/server-links`, the routes of the
  removed Servers that a device on an older Claudio, still in range, may serve (`403 forward.one-hop`).
- **Headers out** are an allowlist: `Accept`, `Accept-Language`, `Cache-Control`, `Content-Type`,
  `If-Match`, `If-Modified-Since`, `If-None-Match`, `Last-Event-ID` and `Range`. This device's
  `Authorization`, cookies, `Origin`, `X-Forwarded-*` and `Sec-Fetch-*` never reach even the daemon,
  and `?token=` (this device's credential for a stream) is taken off the query. The guard accepts
  `?token=` on the gateway only for the other device's own stream and download routes.
- **Headers back** are an allowlist too: no `Set-Cookie`, `Location`, CORS or HSTS. A content type a
  browser would run (HTML, SVG, a script), and an answer with no type at all, is sent as
  `application/octet-stream` with `Content-Disposition: attachment`, and every answer carries
  `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`.
- **Answers that would act on this origin.** The device's `401` is `502 forward.target-refused`, so
  this device's sign-in screen never shows for it. A redirect is `502 forward.redirect-refused`:
  followed by the browser, a `307` would carry a write to any path of this origin.
- **Bodies** stream through, counted and never held, up to the largest upload this API takes of its
  own and the daemons' 64 MiB (`413 forward.body-too-large`). Answers stream as the device writes them:
  no compression on the hop, and the device's request ends when the browser leaves.
- **The terminal's WebSocket**, and no other upgrade (`404 forward.not-a-socket`). A browser's socket
  carries no token, so the gateway opens it only for a ticket it saw the device mint through it
  (`POST /forward/<device>/api/terminals/:id/ticket`): bound to the device, the terminal, the actor and
  the page's origin, 30 s and one use, with the sign-in back-off on wrong tickets. Only a real upgrade
  spends a ticket: a plain `GET` that names one (`Upgrade: websocket`, with or without
  `Connection: upgrade`) is `400 forward.not-an-upgrade` and spends nothing. The socket is opened on
  the device first and the browser's accepted only then, so a refusal arrives as its status; one the
  browser's side never takes is closed on the device after 10 s.

**The daemons' refusals** each have a status and a code (`forwardFailure`):

| Reason | Answer |
| --- | --- |
| `device-offline` | `409 forward.device-offline`, at once: a device that is off is never waited on |
| `device-revoked` | `409 forward.device-revoked` |
| `not-serving` | `409 forward.not-serving`: its daemon runs but its core does not serve |
| `version-mismatch` | `409 forward.version-mismatch`, with `update: device` or `this` from the device's range |
| `not-enrolled` | `409 forward.not-enrolled` |
| `no-such-device` | `404 forward.no-such-device` |
| `bad-path` | `400 forward.path-refused` |
| `too-large` | `413 forward.body-too-large` |
| `busy` | `503 forward.busy` |
| `unavailable`, `disconnected` | `503 forward.mesh-unavailable` |
| `timeout` | `504 forward.timeout` |
| `target-failed` | `502 forward.target-failed` |
| `connection-lost` | `502 forward.connection-lost`, once a GET asked again also lost its connection |
| anything else | `502 forward.failed` |

A GET without a body whose answer is JSON is read whole on the entry, up to 8 MiB
(`WHOLE_PAGE_BYTES`), before the browser gets it: a connection to the device lost under its head or
inside its body is asked again once, and a second loss answers `502 forward.connection-lost` naming
the device. The browser gets the page or a refusal it can word, never half a page. A larger answer,
an event stream or a file streams on as it comes.

## The gateway, target side

The core serves forwarded requests through `ForwardServer` (`MeshHost.serveForwarded`), started
whenever the daemon runs and a handler is set, and again on every restart of the daemon. The API
hands it a handler (`apps/api/src/routes/forwarded.ts`) that **mounts each request into the same
Fastify app**, in-process with `inject`, streamed both ways (`payloadAsStream`), and a WebSocket with
`injectWS`. So this device's own guard, routes, authorisation and audit decide, exactly as for a
request of its own:

- **The actor is the daemon's claim.** The request carries a one-use claim (32 random bytes, held in
  memory for a minute at most) that only this process hands out; the guard takes it and sets
  `device:<id>`. A claim header from the network opens nothing and is dropped before any route sees
  it. No bearer token is involved, and none could be: the daemon holds no credential of the core's.
- **Not this machine.** The mounted request shows the peer `claudio-mesh` and a host of its own per
  device, `<first 32 hex>.<last 32 hex>.claudio-mesh.invalid` (`mountHost`): nothing that trusts loopback (the terminal's local rule, the desktop
  secret, a chat token's local check) mistakes it for a local process. Its `Origin` is its own host,
  so the terminal's ticket and its socket see one
  page, and a ticket one device was handed opens nothing for another. The terminal's gate then treats it as another device: with the default `remote: tunnel`, a
  device's terminal stays closed through the gateway unless the person allowed it there.
- **The audit** records the line with actor `device:<id>`, so every write says which device made it,
  and so does every read of what holds the person's work or credentials whole (`sensitiveRead`: a
  chat and its transcript, stream and export, project and eval exports, accounts, Claude's sign-in,
  uploads, memory, config files). What the entry device knew of its caller (the owner's token or an
  OIDC identity; under `none` the gateway refuses) does not travel: the daemons' request carries no
  field for it and their header allowlist drops anything else, so it waits on a protocol change.
- **Read-only mode** binds a device actor whole: every write is refused, read-only's own exceptions
  (turning it off, answering a prompt) included.
- **What a device actor may not do** (`deviceForbidden`), refused by the guard with
  `403 forward.device-forbidden`. The device actor is the person through a machine that could be
  stolen, so it never touches what outlives a revocation or widens who can get in:
  - any method on `/security/token` and `/security/allowed-hosts`;
  - writes to `/security/*` (the auth mode, read-only, the owner token), `/lan*` and `/tunnel*`
    (network exposure), `/terminal/settings` (the terminal's policy), `/settings/app`,
    `/settings/state` and `/settings/guards` (the allowed hosts, the default permission mode and the
    guards, or a reset of them), `/auth/credentials` and `/accounts/token` (Claude's credentials);
  - anything under `/me`, `/devices` and `/presence` but reading `GET /me`, `/me/profile`,
    `/me/settings`, `/devices` and `/presence`: creating or recovering the person, the recovery file,
    the signatures waiting for the person's confirmation and the confirmation itself,
    the daemon's settings, the profile's switches and guard confirmations, enrolment, renaming and
    revoking devices, and the views and updates below, which would fan out again;
  - a shared project's owner writes, each signed by the person key: sharing a project
    (`POST /projects/:id/sharing`), invites, members, the intake policy and the approval rule
    (`/projects/:id/sharing/invites*`, `/members/*`, `/intake/policy`, `/approval`). Leaving the
    project and this person's own intake sign nothing with the person key and stay open.

  Its event stream never carries a sign-in's URL or code (`login.updated` is redacted for it, as for
  a chat). These rules narrow what a device can do **through the gateway**. They are not a boundary
  against a compromised device: see [the threat model](#threat-model).
- **The body.** The daemons carry no `Content-Length` and Fastify reads no body without one, so a
  body with bytes is handed on chunked, and an empty one (a bodyless `POST`) not at all.

## The views across my devices

`GET /me/devices/chats`, `/orchestrations` and `/notifications` (`apps/api/src/routes/device-views.ts`,
`packages/core/src/mesh/device-views.ts`). **Three routes, not one with a kind:** each answers its own
typed list, so the OpenAPI document and the web client stay typed per view, and a view can take its
own query (`state` for chats).

- **Memory is bounded.** All of a view's answers together read at most 16 MiB
  (`VIEW_BUDGET_BYTES`); a list at most 8 MiB and one chat's requests at most 256 KiB, each read as it
  streams and given up past its cap (`forward.answer-too-large`); at most 4 requests in flight per
  device; and identical reads in flight at once (two tabs on the same view) share one request, given
  up only when every caller gave it up. This device's part is read the same way, and its in-process
  request ends when the view gives up.
- **Who is asked.** Every device of `GET /me/devices`, in parallel: this device in-process, as the
  caller, the others through the gateway, as the person through this device.
- **Each device gets a status**: `ok`; `off`, never asked nor waited on; `version-mismatch`, with
  `update`; or `error`, with the gateway's `code` (`forward.not-serving` for a device whose core does
  not serve, `forward.timeout`, the device's own refusal code).
- **The wait is bounded**: 5 s per device (`VIEW_TIMEOUT_MS`), after which the device is `error:
  forward.timeout` and its forwarded request is given up.
- **Each item is tagged with its device**: `{ device, chat }`, `{ device, orchestration }`.
- **A device that does not answer keeps its items.** For a device that is `off`, `version-mismatch`
  or `error`, the chats and orchestrations views fill its part from the rows this device pulled from it
  while it was on, each with `lastKnown: { seenAtMs, state, copy }` and served as stale (`alive:
  false`, `state: 'idle'`, what it was doing in `lastKnown.state`), so a `state` filter never
  matches one and its requests never reach the bell. A revoked device's rows are listed with status
  `revoked`. How those rows and the copies behind them are kept: [chats-across-devices.md](chats-across-devices.md).
- **Chats** are each device's `GET /chats?limit=` (with `state`), newest activity first across
  devices. **Orchestrations** are each device's `GET /orchestrations`, newest first. `limit` is 1–200,
  50 by default.
- **Notifications** are what a server holds of them: each device's chats waiting on the person
  (`GET /chats?state=waiting`, 20 at most) with their pending requests (`GET /chats/:id/permissions`),
  `{ device, chat, requests }`, oldest request first. The other notifications are made by each
  browser from its own event stream, so no server holds them and they cannot be gathered. The web
  turns these into notifications with `waitingDrafts` (`packages/shared/src/notifications.ts`), as its
  own list does.

## Update all my devices

`POST /me/devices/update` asks each device that is on, this one included, to update itself through
its **own** update routes ([updates.md](updates.md)), in parallel,
each within 20 s (`UPDATE_TIMEOUT_MS`):

1. `GET /api/meta`: a device that runs a **newer** Claudio than this one is left alone (`newer`).
2. **The server bundle** (`/system/server-update`), first because it carries work over the restart:
   a downloaded update (`ready`) is applied with `whenIdle`, so it restarts once nothing runs
   (`applying`); one under way is `in-progress`; no offer is `up-to-date`; an installable offer is
   downloaded (`started`; updating again once it is downloaded applies it). An offer blocked for
   another reason than a newer desktop app is `unsupported` with `update.<blocked>`.
3. **The desktop app's package** (`/system/desktop-update`, the apt unit), when the bundle needs a
   newer desktop app or the server does not update itself: `needs-login` is `refused`, `installing`
   is `in-progress`, an installed version waiting for the app's restart is `restart-needed` (the
   restart is the person's: it would end live work), otherwise the unit is started (`started`).
4. Neither: `unsupported`, with the server's `update.<unsupportedReason>` (`update.not-docker` for a
   source install).

Each device's own refusal comes back as `refused` with its code (`update.needs-auth` on a device
whose auth mode is `none`, `update.busy`…), so nothing is refused silently. Devices off are `off`, out
of range `version-mismatch`, unreachable `error`. The answer is `{ version, devices }`, `version`
being the one `newer` is judged against.

`GET /me/devices/update` is the same walk as a **plan**: every read is made exactly as the update
makes it, and each device's outcome is the one its `POST` would have produced (`applying`, `started`
with `via`, `version`, `target` and `message`), but nothing is posted. The web lists it in the
confirmation before the person starts the update. It predicts what the device's own routes would
accept; a device that then refuses the `POST` (`update.busy`…) still shows as `refused` in the real
run. Same refusals as the update (`403 forward.needs-auth`, `403 forward.one-hop`, the mesh errors).
In the code it is `updateDevices(..., { dryRun: true })`.

## Automatic updates

"Mantener mis dispositivos al día": `PUT /me/devices/auto-update` with `{ enabled }`, kept in
`device-auto-update.json` in the data directory (a setting, so a JSON file), off by default.
`GET` answers `{ settings, nextRunMs, runs }`. Both are person only, and a device actor is refused
both, the `GET` included, because `/api/me/*` is the person's own identity and keys
(`deviceForbidden`): a forwarded request cannot turn another device's updates on.

While it is on, this device runs Update all my devices on its own (`DeviceAutoUpdater`, started by
the API with the device routes and stopped on the app's close, so no timer outlives it):

- **Schedule.** A run every hour (`AUTO_UPDATE_INTERVAL_MS`), the first 10 minutes after the start
  or after switching it on (`AUTO_UPDATE_FIRST_DELAY_MS`), so the mesh has connected and the person
  can undo the switch. Hourly because a run that downloads a release (`started`) cannot apply it:
  the next run finds it ready and applies it. Turning it off cancels the timer, and `nextRunMs` is
  the timer's due time, null while off.
- **Never downgrades.** The run asks `updateDevices` with `noDowngrade`: whenever a target version is
  known and is not newer than the version the device runs, the device is left `up-to-date`; an
  equal or older release is never applied or downloaded.
- **Applies when idle.** Applying is always `whenIdle: true`, so a device restarts only when nothing
  runs there.
- **Who asks.** This device is asked in-process as `device:<this device's id>`, the person through
  this device, which the owner check accepts and the audit records; the others through the
  gateway, as the `POST` does.
- **Skipped.** A run that asks no device is recorded with `skipped` set: `mesh-unavailable` (the mesh
  is not running), `mesh-not-enrolled`, or `forward.needs-auth` (auth mode `none`, the gateway's
  rule), and `error` for anything else.
- **Records.** Each run is a row of `device_auto_update_runs` (`atMs`, `version`, `skipped`, the
  per-device answers as JSON), the newest 50 kept, trimmed on insert; the view lists the newest 20.
  A run also logs one summary line.

## Threat model

The owner's decision of 2026-12-19
([decisions/mesh-person-key-sealed.md](decisions/mesh-person-key-sealed.md)): the person key is
sealed at rest, and the daemon opens it only to sign what the person confirmed on that device.

- **A compromised device is the person on every device it can reach; revocation is the defence.** A
  device actor runs code on the target through what the person may do there: a chat in
  `bypassPermissions`, an MCP server's command, a hook. That code runs as the same operating-system
  user as the target's core.
- **What the daemon holds to.** It takes a request to sign with the person key only from the core's
  own process (its parent, checked by the socket's peer pid), and signs only after `signing.confirm`,
  which needs the capability the core handed it on its stdin at start and the wrap key the core's
  vault keeps. The keys leave it only through `identity.readKeys`, under the same capability; the
  `identity.keys` event any subscriber sees carries none. No iroh frame confirms anything. A process
  that reaches only the socket reads the device list and presence, and signs nothing.
- **What the core holds to** (security review of 2026-12-19). Asking for a signature (the recovery
  file, a device's enrolment, renaming or revocation, a shared project's owner writes) and listing,
  confirming or refusing one are refused to a device actor (`forward.device-forbidden`), to a chat's
  token in every auth mode, its label under `none` included (`chat-forbidden`), to a request from a
  chat's process or one it started (`from-agent`, the terminal's peer check), and, under `none`, to a
  process the peer check cannot identify (`needs-auth`). Each summary names what is signed, with the
  rule's values and the start of every person's id, and a confirmation answers one request: the daemon
  signs exactly the parameters it queued, checked again when confirmed.
- **The person still confirms.** A confirmation shows what would be signed in words and data (`GET
  /me/signatures`, `mesh.signature`); until its screen exists (design round), signatures are
  confirmed through the route.
- Revoking a device (`DELETE /devices/:id` on a device that holds the person key) closes its
  forwarding connections on every device that learns it, and the target checks the list again on
  every request ([mesh-daemon.md](mesh-daemon.md#forwarding-between-my-devices)). In a shared
  project it reaches every member's daemon of this version or later, which refuses the device and
  leaves out what it writes afterwards; a member's daemon of 0.26.1 still admits it
  ([mesh-projects.md](mesh-projects.md#replicated-device-revocations)).
- Under auth mode `none` on the entry device, nothing reaches another device through it
  (`forward.needs-auth`).
- **Copies of my other devices' chats.** Each device that keeps them pulls the transcripts of the
  others through this gateway, as `device:<id>` on routes no other actor may call, and keeps them as
  plain files only the person can read ([chats-across-devices.md](chats-across-devices.md)). A
  compromised device of mine could already read the others' chats through the gateway; copies add those
  of devices that are off, and each device that keeps them is one more place they can be stolen from.
  What another device serves is checked as hostile input (paths against a fixed pattern, ids as UUIDs,
  sizes and counts held to caps, every request under a deadline).
- An OIDC subject spelled like one of Claudio's own actors (`device:`, `server:`, `chat:`, `token:`,
  `local`, `desktop`…) is refused at sign-in, so no identity provider's user can pass for another
  device in the audit or the one-hop rule (`server:` stays on that list: an older version used it).

### What remains

The review's threat model was a stolen or compromised device of the person running arbitrary code,
as the person's operating-system user, on another device through the gateway or a chat. On Linux,
that code can still do the following, and no change inside Claudio stops it:

- **On a device that holds the person key, it takes the key, with no confirmation at all.** The
  sealed file opens with the wrap key, which is in the vault. The vault's key is within the same
  user's reach. On the desktop it sits in the core's environment (`CLAUDIO_SECRET_KEY`), and any
  process of the same user reads that from `/proc/<pid>/environ`, because Yama guards tracing, not
  that file. The keyring of an unlocked session also hands it to any process of the user. On a
  server it is `secret.key` beside the data, or again the environment. With that key,
  `secrets.json` gives `personWrapKey` and `person-key.json` opens. What limits the damage is the
  person's own practice: hold the person key on few devices (enrol the others without it), and
  revoke a lost device at once.
- **The confirmation is not a boundary against the same user on that device.**
  - The peer check recognises a chat's process by its ancestry and environment. A process that
    leaves both (`systemd-run --user`, a double fork under `env -i`) passes as the person.
  - Under `mode: none` such a process then asks for and confirms signatures as the person, since
    the API is open to every local process.
  - Under a token or OIDC it needs the person's credential, and it can read that from the browser's
    or the desktop app's storage.
  - A native confirmation prompt that the API cannot answer (the design round) would raise the bar,
    but on X11 the same user can send input to it too.
- **The capability is safe only with the parent-pid check.**
  - A chat cannot read the core's or the daemon's memory under Yama `ptrace_scope` 1.
  - A process of the same user can, however, open the daemon's stdin pipe through `/proc/<pid>/fd`
    (Yama does not guard that either). It can then race the daemon for the secret when the daemon
    starts, and it can force a start by killing the daemon, which the same user may do. The
    parent-pid check still refuses every confirmation and key read from any process but the core.
  - Under `ptrace_scope` 0, or as root, the core's memory and a key opened for a signature are
    reachable.
- **Names are what the request says.** An invitee's name and a new device's name are 1 to 64
  characters without control characters, and they may hold bidirectional marks. The confirmation
  screen must isolate them and show the ids.

What the sealing and the confirmation do protect: copies of the data (a backup, a disk, a file
sent by mistake); the daemon's and the core's memory between signatures; a process that reaches only
the daemon's socket; an agent that drives Claudio's API with its token or from its own process; and
another device through the gateway.

## Tests

- `packages/core/test/mesh-gateway.test.ts`: the path rules (every spelling under `/api/`, encoded
  slashes, dots and backslashes, one hop), the header allowlists both ways, an untyped answer made a
  download and every answer sandboxed, `?token=` taken off, every daemon refusal's status and code, a
  version mismatch naming the side, the device actor's deny list per route class (a shared project's
  owner writes included), the audited reads,
  and the device list.
- `packages/core/test/mesh-device-views.test.ts`: the views over a fake caller (devices asked in
  parallel, off and out-of-range devices never asked, a hanging device given up at its deadline, the
  items tagged and ordered) and Update all my devices through each route, a newer device left alone
  and a refusal passed on; the shared budget, four requests at most per device, the caps, and a read
  given up on abort.
- `apps/api/test/mesh-devices.test.ts`: two whole cores, each behind a fake daemon that forwards to
  the other's (`packages/core/test/mesh-fake-pair.ts`), both asking for the owner's token. A write
  through the gateway lands on B as `device:<A>` without B's token and its audit names A; B's own
  token on the entry is refused; the person's identity, devices and keys are refused on B; the path,
  one-hop and offline, not-serving and version-mismatch refusals; an event stream through the
  gateway; a terminal socket on B opened through the gateway with a ticket minted through it (and the
  ticket spent, and a plain GET naming an upgrade spending nothing); the views and the update across
  A, B, a device that is off and one out of range; the deny list and read-only through the gateway;
  the audited reads; the per-device mount origin; this device's part of a
  view capped and aborted; and, under auth `none`, the gateway and the views refused.
  `packages/core/test/security.test.ts` refuses an OIDC subject spelled like an actor.
- `packages/core/test/mesh-device-views.test.ts` also covers the dry run (it posts nothing and
  predicts each outcome the real run gives) and the no-downgrade rule.
- `packages/core/test/mesh-auto-update.test.ts`: the setting's file and its validation, a run on
  schedule while enabled, no timer when off or stopped, each skip reason recorded, the rows trimmed
  to 50.
- `apps/api/test/mesh-devices.test.ts` also covers the plan route (equal to what the `POST` then
  does), the setting routes (off by default, validation, the view's shape, on arms the first run, off
  cancels it), a chat's token refused on all three, and a device actor refused on all three.

## Not done yet

- **The screens** are built: the device switcher, another device's pages under `/d/<id>/…` through
  the gateway, the lists across devices, the bell's other devices and Update all with its automatic
  runs ([devices-ui.md](devices-ui.md)).
- **Shared projects** are joined and left by each device on its own: the owner's other devices with a
  ticket of the owner's own ([mesh-projects.md](mesh-projects.md#invites)); no device finds a project
  shared from another of the person's devices by itself. A revocation is replicated into each shared
  project the person is in ([mesh-projects.md](mesh-projects.md#replicated-device-revocations)).
- **Placement** of graph tasks on these devices is built on this gateway:
  [mesh-placement.md](mesh-placement.md).
- **Tuning**: the gateway is measured only on loopback through the fake and the real daemons'
  tests; a LAN and a relay are not ([reports/mesh-forwarding.md](reports/mesh-forwarding.md)).
- Servers, which this replaces, was removed on 2026-12-20 ([decisions/remove-servers.md](decisions/remove-servers.md)).

## Related

[[plans/people-projects-mesh.md]] · [[devices-ui.md]] · [[mesh-daemon.md]] · [[mesh-profile.md]] · [[decisions/remove-servers.md]] ·
[[reports/mesh-forwarding.md]] · [[mesh-placement.md]] · [[rest-api.md]] · [[security-model.md]] · [[updates.md]] · [[decisions/mesh-person-key-sealed.md]] · [[chats-across-devices.md]]
