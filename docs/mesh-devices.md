---
created_at: 2026-12-18T12:00:00Z
updated_at: 2026-12-18T12:00:00Z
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

This page is the API and the core. The device switcher and its screens wait for their design round
with the owner.

## The routes

| Route | What |
| --- | --- |
| `GET /me/devices` | This device first, then the others: presence, `apiVersion`, `serves`, `fit` |
| `GET POST PUT PATCH DELETE /forward/:device/*` | The gateway: that device's `/api/*` |
| `GET /me/devices/chats` | The chats of every device that is on |
| `GET /me/devices/orchestrations` | Their orchestrations |
| `GET /me/devices/notifications` | What waits for the person on each: waiting chats and their requests |
| `POST /me/devices/update` | Update all my devices |

Every route is `person`: a chat's token is refused (`403 chat-forbidden`). The full list of codes is
in [rest-api.md](rest-api.md#people). While the mesh is not running they answer
`503 mesh-unavailable`, and `409 mesh-not-enrolled` on a device that is not enrolled.

## The device list

`GET /me/devices` (`MyDevice[]`) reads `presence.list` and puts this device first. For each other
device: `online`, `sinceMs`, `lastSeenMs`, `rttMs`, `apiVersion` (the range its core serves forwarded
requests with, as its daemon last heard it; null while it does not serve or is off), `serves`, and
`fit`, from `apiFit` ([servers.md](servers.md#the-version-range)): `ok`, `device-too-old` (update that
device), `this-too-old` (update this one) or `unknown`. A device out of range is shown as such, never
opened. This device is `self`, `fit: ok`, and `serves` while its `ForwardServer` holds `forward.serve`
on the daemon that runs now.

## The gateway, entry side

`/api/forward/<device>/api/…` is that device's `/api/…` (`apps/api/src/routes/forward.ts`, the rules
in `packages/core/src/mesh/gateway.ts`). It keeps every lesson of
[Servers' gateway](servers.md#the-gateway); only the transport changed, from a paired token over
HTTPS to the daemons' authenticated iroh stream.

- **Only the person.** The owner's token or OIDC identity, or the open actor under auth mode `none`
  (`403 forward.not-owner` for anyone else). A forwarded request (`device:*`) or a paired hub
  (`server:*`) is a second hop: `403 forward.one-hop`. `400 forward.self` names this device.
- **The path** must stay under `/api/` however it is decoded: decoded up to four times, every spelling
  checked for dot segments, `//`, backslashes, spaces and control characters; an encoded slash,
  backslash, dot or NUL is refused outright (`400 forward.path-refused`), as the daemons refuse it.
  **One hop:** never `/api/forward`, `/api/servers` or `/api/server-links` (`403 forward.one-hop`).
- **Headers out** are an allowlist: `Accept`, `Accept-Language`, `Cache-Control`, `Content-Type`,
  `If-Match`, `If-Modified-Since`, `If-None-Match`, `Last-Event-ID` and `Range`. This device's
  `Authorization`, cookies, `Origin`, `X-Forwarded-*` and `Sec-Fetch-*` never reach even the daemon,
  and `?token=` (this device's credential for a stream) is taken off the query. The guard accepts
  `?token=` on the gateway only for the other device's own stream and download routes.
- **Headers back** are an allowlist too: no `Set-Cookie`, `Location`, CORS or HSTS. A content type a
  browser would run (HTML, SVG, a script) is sent as `application/octet-stream` with
  `Content-Disposition: attachment`, and every answer carries `X-Content-Type-Options: nosniff`.
- **Answers that would act on this origin.** The device's `401` is `502 forward.target-refused`, so
  this device's sign-in screen never shows for it. A redirect is `502 forward.redirect-refused`:
  followed by the browser, a `307` would carry a write to any path of this origin.
- **Bodies** stream through, counted and never held, up to the largest upload this API takes of its
  own and the daemons' 64 MiB (`413 forward.body-too-large`). Answers stream as the device writes them:
  no compression on the hop, and the device's request ends when the browser leaves.
- **The terminal's WebSocket**, and no other upgrade (`404 forward.not-a-socket`). A browser's socket
  carries no token, so the gateway opens it only for a ticket it saw the device mint through it
  (`POST /forward/<device>/api/terminals/:id/ticket`): bound to the device, the terminal, the actor and
  the page's origin, 30 s and one use, with the sign-in back-off on wrong tickets. The socket is opened
  on the device first and the browser's accepted only then, so a refusal arrives as its status.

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
| anything else | `502 forward.failed` |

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
- **Not this machine.** The mounted request shows the peer `claudio-mesh` and the host
  `claudio-mesh.invalid`: nothing that trusts loopback (the terminal's local rule, the desktop
  secret, a chat token's local check) mistakes it for a local process. Its `Origin` is its own host,
  as Servers' gateway shows a remote its own origin, so the terminal's ticket and its socket see one
  page. The terminal's gate then treats it as another device: with the default `remote: tunnel`, a
  device's terminal stays closed through the gateway unless the person allowed it there.
- **The audit** records the line with actor `device:<id>`, so every write says which device made it.
- **Read-only mode** refuses its writes as it refuses any write.
- **What a device may never do** (`deviceForbidden`), refused by the guard with
  `403 forward.device-forbidden`: anything under `/api/me`, `/api/devices` and `/api/presence` but
  reading `GET /me`, `/me/profile`, `/me/settings`, `/devices` and `/presence`. That covers creating or
  recovering the person, exporting the recovery file (the person key), the daemon's settings, the
  profile's switches and guard confirmations, enrolment, renaming and revoking devices, and the views
  and updates below, which would fan out again. A stolen device could otherwise enrol another, revoke
  the person's devices or export the person key from any of them.
- **The body.** The daemons carry no `Content-Length` and Fastify reads no body without one, so a
  body with bytes is handed on chunked, and an empty one (a bodyless `POST`) not at all.

## The views across my devices

`GET /me/devices/chats`, `/orchestrations` and `/notifications` (`apps/api/src/routes/device-views.ts`,
`packages/core/src/mesh/device-views.ts`). **Three routes, not one with a kind:** each answers its own
typed list, so the OpenAPI document and the web client stay typed per view, and a view can take its
own query (`state` for chats).

- **Who is asked.** Every device of `GET /me/devices`, in parallel: this device in-process, as the
  caller, the others through the gateway, as the person through this device.
- **Each device gets a status**: `ok`; `off`, never asked nor waited on; `version-mismatch`, with
  `update`; or `error`, with the gateway's `code` (`forward.not-serving` for a device whose core does
  not serve, `forward.timeout`, the device's own refusal code).
- **The wait is bounded**: 5 s per device (`VIEW_TIMEOUT_MS`), after which the device is `error:
  forward.timeout` and its forwarded request is given up.
- **Each item is tagged with its device**: `{ device, chat }`, `{ device, orchestration }`.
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
its **own** update routes ([updates.md](updates.md), [servers.md](servers.md#the-ui)), in parallel,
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

## Tests

- `packages/core/test/mesh-gateway.test.ts`: the path rules (every spelling under `/api/`, encoded
  slashes, dots and backslashes, one hop), the header allowlists both ways, `?token=` taken off, every
  daemon refusal's status and code, a version mismatch naming the side, what a device may never
  reach, and the device list.
- `packages/core/test/mesh-device-views.test.ts`: the views over a fake caller (devices asked in
  parallel, off and out-of-range devices never asked, a hanging device given up at its deadline, the
  items tagged and ordered) and Update all my devices through each route, a newer device left alone
  and a refusal passed on.
- `apps/api/test/mesh-devices.test.ts`: two whole cores, each behind a fake daemon that forwards to
  the other's (`packages/core/test/mesh-fake-pair.ts`), both asking for the owner's token. A write
  through the gateway lands on B as `device:<A>` without B's token and its audit names A; B's own
  token on the entry is refused; the person's identity, devices and keys are refused on B; the path,
  one-hop and offline, not-serving and version-mismatch refusals; an event stream through the
  gateway; a terminal socket on B opened through the gateway with a ticket minted through it (and the
  ticket spent); the views and the update across A, B, a device that is off and one out of range.

## Not done yet

- **The screens**: the device switcher (each device with its presence and fit, the other device's
  pages served through this one's gateway under a scope like Servers' `/s/<id>`), the aggregated
  lists and Update all my devices wait for their design round with the owner. The web client needs a
  scope for `/api/forward/<device>/api`, as `createApi(base)` has for Servers.
- **Placement**: capacity is reported by the daemon but nothing places a run by it yet, and
  `CapacityReporter` is not wired into `Core`.
- **Tuning**: the gateway is measured only on loopback through the fake and the real daemons'
  tests; a LAN and a relay are not ([reports/mesh-forwarding.md](reports/mesh-forwarding.md)).
- Servers is removed once the owner has used this from the phone to PC-Yeyo to PC-Rati, with one of
  them off (plan §9, phase 2).

## Related

[[plans/people-projects-mesh.md]] · [[mesh-daemon.md]] · [[mesh-profile.md]] · [[servers.md]] ·
[[reports/mesh-forwarding.md]] · [[rest-api.md]] · [[security-model.md]] · [[updates.md]]
