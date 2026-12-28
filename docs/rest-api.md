---
created_at: 2026-10-17T12:00:00Z
updated_at: 2026-12-28T12:00:00Z
tags:
    - rest-api
    - api
    - openapi
    - reference
    - convention
---
# REST API

Every route Claudio serves, one table row each, grouped by the OpenAPI tag it carries. This page is
the contract for the route list: **a route added or changed in `apps/api` gets its row here in the
same change**, and `apps/api/test/rest-api-doc.test.ts` fails when a route documented in
[`apps/api/src/openapi/routes.ts`](../apps/api/src/openapi/routes.ts) has no row, or a row names a
route that does not exist. Until 2026-10-17 these tables were the README's; why they moved is in
[decisions/rest-api-contract.md](decisions/rest-api-contract.md).

A row starts with the method (or several, separated by `/`) and the route without the `/api`
prefix, in backticks, with any query string after a `?`. One route per row: the test reads the
route cell literally.

The OpenAPI 3.1 document is at `/openapi.json`. Component schemas are generated from the shared TypeScript types
(`pnpm --filter @claudio/api openapi:schemas` after changing `packages/shared/src/types.ts`), route
docs live in [`apps/api/src/openapi/routes.ts`](../apps/api/src/openapi/routes.ts), and a test fails
when a route is added without documentation. No page of the app draws it
([decisions/no-api-reference-page.md](decisions/no-api-reference-page.md)).

All routes are under `/api` and speak JSON. A refusal is `{ "error": "…" }` with a 4xx status and a
message meant to be read. Anything that fails for a reason nobody planned for is
`500 { "error": "internal error" }` — the detail goes to the server log with the URL, never to the
caller. Two refusals come from the guard rather than from a route: `421` when the `Host` is one this
wrapper does not answer to, and `429` with `Retry-After` after repeated failed credentials (a request with none is only `401`).
Types live in [`packages/shared/src/types.ts`](../packages/shared/src/types.ts).

## System

| Method | Route | Description |
| --- | --- | --- |
| GET | `/health` | `{ ok, cli, loggedIn }` — the CLI and login state as the last authenticated read left it. It spawns nothing, so it is a liveness probe and not a login check |
| GET | `/ready` | Open, like `/health`: `200 { ready: true }` when the store is open, Claude Code is installed and an account is signed in, else `503 { ready: false, reason }` (`cli-missing`, `signed-out`, `sign-in-expired`, `starting`). Spawns nothing and says nothing else about the account; a readiness probe for a program, while `/health` stays the liveness one |
| GET | `/system?refresh=1` | CLI detection, auth status, paths, and the `profile` the server runs (`full`, or `headless` for the AI-backend image). Cached for 30 s, and a value just past that is served while the refresh runs; `?refresh=1` always takes a fresh reading. Callers arriving together share one detection |
| GET | `/system/cli-version` | Claude Code in use, the version the image pins and the newest published, as the last check left it (never reads the registry) |
| POST | `/system/cli-version/check` | Check the npm registry for a newer Claude Code now (also done once a day) |
| GET | `/system/release` | Claudio in use, the newest release, how this server was installed (`distribution`), as the last check left it (never asks GitHub) |
| POST | `/system/release/check` | Check GitHub for a newer Claudio release now (also done once a day) |
| POST | `/system/cli-version/install` | Owner only, in the Linux x64 container: install a newer Claude Code (`{ version? }`) from the npm registry's native package, checked against its integrity, into `/data/cli`; answers 202 and `install` follows it |
| DELETE | `/system/cli-version/install` | Owner only: go back to the image's Claude Code (removes `/data/cli/current`) |
| GET | `/system/server-update` | In-app updates of the payload, in the container or under the desktop app (`CLAUDIO_LAUNCHER=desktop`): why they are not offered, the base (`image` or `shell`) and its version, the running version, the desktop shell's facts, a download's state, `needsImage`, `needsShell`, the newest release's `offer` (`installable`, or `blocked` by `no-bundle`, `unverified`, `needs-image`, `needs-shell`, `failed-before`), the launcher's last rollback |
| POST | `/system/server-update/download` | Owner only, or the desktop shell's own credential under `CLAUDIO_LAUNCHER=desktop`: download the newest release's signed server bundle (`{ version? }`), checked before it is unpacked into `<dataDir>/app`; 202, `412 update.needs-image`, `412 update.needs-shell` |
| POST | `/system/server-update/apply` | Owner only, or the desktop shell: restart onto the downloaded bundle (`{ force?, whenIdle? }`); `409 update.live-work` with the live counts (chats, orchestrations, terminals) unless `force`; with parked processes on (`carriesWork` in the status) only open terminals refuse |
| DELETE | `/system/server-update/scheduled` | Owner only, or the desktop shell: call off a restart that waits for idleness |
| POST | `/system/server-update/revert` | Owner only, or the desktop shell: restart onto the base version, the image's or the desktop app's own (`{ force?, whenIdle? }`) |
| GET | `/system/desktop-update` | The desktop app's package update through `claudio-update.service`: `state` (`unavailable`, `needs-login`, `idle`, `installing`, `installed`, `up-to-date`, `failed`), the last run's `from`, `to`, `startedAt`, `endedAt`, the `installed` and `running` versions, `restartNeeded`, `reason.code`; chat tokens refused |
| POST | `/system/desktop-update` | Owner only, from any device, never the desktop shell's credential: start the update unit as the server's user (polkit); 202, `409 update.busy`, `412 update.unit-missing`, `403 update.needs-login` |
| POST | `/system/restart` | Owner only, from any device, never the desktop shell's credential: relaunch the desktop app (the server exits 76) (`{ whenIdle? }`); 202 `{ scheduled: now \| when-idle }`, `409 update.live-work` with the live counts unless `whenIdle`, `412 update.no-shell` |
| GET | `/system/storage` | In a Docker install, whether the Claude config dir, the data dir and the workspace sit on a persistent volume or would be lost when the container is replaced (`persistent`, `anonymous`, `container`, `temporary`); `atRisk` says whether any would |
| GET | `/system/load` | What the machine is doing now (load average, memory, PSI of CPU, memory and I/O) and whether it admits a new chat; read from `/proc`, Linux only |
| GET | `/system/processes` | What each live chat's process tree uses: processes, resident memory (MB) and CPU seconds so far; read from `/proc`, Linux only |
| GET | `/system/history` | The machine's stored readings, oldest first, one a minute for 7 days: `?since=&until=&limit=&bucket=<seconds>` folds a long range into a few hundred points |
| GET | `/overview` | Everything the dashboard needs in one call; `accounts` is the account view (`inUse` with its own reading, every account, `atLimit`, `nextReset`, the settings) and Claude's entry in `limits` is the reading of the account in use |
| GET | `/meta` | Open, on any host: `{ instanceId, version, apiVersion: { current, min }, capabilities }`. `instanceId` is made once and kept in `instance.json` in the data directory. Nothing about accounts, paths or hosts. Another of the person's devices reads it through the gateway before drawing this one's pages |

## Account credentials

The account can be configured at runtime instead of (or on top of) the container environment.
The credential is kept in the secret vault (`secrets.json` in the data volume, mode 600, sealed when
there is a key; see [docs/setup.md](setup.md)), handed to every new `claude` process in its
environment and to no other, and never returned by any endpoint.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/auth` | Fresh auth status, including where the credential comes from and `inUse`: the account new work would start on (`id`, `label`, `kind`, `signInState`, `checkedAt`, its own `limit` and `plan`), the same as `overview.accounts.inUse`; null when none can take work |
| PUT | `/auth/credentials` | `{ oauthToken }` or `{ apiKey }` (exactly one). `oauthToken` is deprecated: the UI signs in with `POST /accounts/default/login` instead, but a script that sends it keeps working |
| DELETE | `/auth/credentials` | Remove the stored credential; falls back to the container environment |
| POST | `/auth/verify` | Sends a minimal real request (one short message, which counts against the plan) on the account in use and records `checkedAt`. `claude auth status` only reports what is configured, and `get_usage` cannot refuse a credential, so this is the check that proves a login or an OAuth token (an API key is checked for free by `POST /accounts/:id/refresh`) |

## Setup

The first setup, from the app: what is signed in and what is not, and the sign-ins that do the rest
through each tool's own documented surface. A key is write-only and never in argv, a log, an event
or an answer; every write, and reading a sign-in, is refused to a chat's token. See
[docs/setup.md](setup.md).

| Method | Route | Description |
| --- | --- | --- |
| GET | `/setup` | `{ seen, access, providers, hosts, youtrack, tailscale, methods, secrets }`: the auth mode, each enabled agent's readiness and whether a key is kept for it, each code host's CLI and the hosts it is signed in to, YouTrack, the Tailscale behind Remote access (offered, run by Claudio, its readiness and node name), the sign-in methods per tool, and whether the vault is sealed and its key sits beside the data |
| POST | `/setup/seen` | Record that the setup assistant was finished or skipped (`setupSeen` in `app-settings.json`); `409` when the environment sets it off |
| POST | `/setup/logins` | `{ tool, method: 'key' \| 'device', host?, secret?, variable? }`. A key goes on stdin to the CLI's own login (gh, glab), into a 0600 file named in `tailscale up --auth-key=file:` and removed after (Tailscale), or into the vault (Claude Code, YouTrack), and the answer comes once it ended. A device sign-in answers at once; `login.updated` carries the URL and the code (Tailscale's login URL has none), then the end, decided by the tool's readiness probe. Expires after 15 minutes. Tailscale only where Claudio runs its daemon (the image), `409` elsewhere |
| GET | `/setup/logins/:id` | One sign-in: state, URL and code, `error` code, readiness after it ended |
| DELETE | `/setup/logins/:id` | Cancel it; the command's process group is killed |
| DELETE | `/setup/credentials/:tool?host=` | Sign out: `gh`/`glab auth logout --hostname`, `claude auth logout` plus the vault, `tailscale logout` after the tunnel closes, or the vault alone |

## Security

Authentication is off by default (`mode: none`), which is what a local install on loopback wants.
With `token` every route needs `Authorization: Bearer …`; with `oidc` it needs a JWT the issuer's
JWKS validates (`aud` and `exp` are checked). `GET /api/health` stays open, `/openapi.json` does not, and
only the nine GETs a browser makes without headers — `/events`, `/chats/:id/stream`,
`/uploads/:id/content`, `/chats/:id/media/:toolUseId/:index`,
`/me/device-copies/:device/chats/:id/media/:toolUseId/:index`, `/chats/:id/export`, `/projects/:id/export`, `/eval-runs/:runId/export` and
`/projects/:id/lessons/export` — also accept the credential
as `?token=`. Only the SHA-256 of a token is stored; the token itself exists once, in the answer
that created it. Lost it? `CLAUDIO_AUTH_TOKEN` with `CLAUDIO_AUTH_TOKEN_RESET=1` replaces it on the
next start, audited with actor `env` (see [Securing it](securing.md)).

| Method | Route | Description |
| --- | --- | --- |
| GET | `/security/auth` | Mode, whether a token is set, the OIDC fields, read-only, `firstRunPending` (the container's first-run token is still unused) and `corsWildcardIgnored` (`CLAUDIO_CORS_ORIGIN='*'` is set but ignored because the mode is `none`). Never the token |
| POST | `/security/allowed-hosts/claim` | Adds the host the request was dialled on to the allowlist's file layer (the one Settings edits) and answers `{ host, allowedHosts }`. The one route exempt from the host check. Needs the owner's token: `403 host.needs-auth` under `none`, `403 host.not-owner` for the desktop credential or a chat's token, `400 host.invalid`, `405` in read-only mode, `401` (counted by the back-off) otherwise |
| PUT | `/security/auth` | `{ mode?, oidc?, readOnly? }`. A mode that would lock everyone out is refused; stays reachable in read-only mode, because it is the switch |
| POST | `/security/token` | Set or rotate the bearer token — `{ token? }`, generated when omitted. Returned once |
| DELETE | `/security/token` | Remove it; refused while the mode is `token` |
| GET | `/settings/guards` | Guard settings (`mode`, `automated`, `rules`, `protectConfigs`, `extraRoots`), whether the guard can run here and why not, and the rule list. A chat's token may read it |
| PUT | `/settings/guards` | Only the keys that change; `rules` merges over the stored ones. `integrity` is a rule like the others, and with every rule off no guard runs. Applies to the next process spawned, a running chat's next process included. `400` for an unknown key, a non-boolean, a bad mode, more than 200 globs, an absolute glob or one with `..`, or an `extraRoots` entry that is not an existing absolute directory (not `/`, the home folder or the data dir). `403` for a chat's token |
| GET | `/guard-events?chatId=&orchestrationId=&flowRunId=&projectId=&rule=&outcome=&before=&limit=` | What the guards did, newest first, with `next` as the `before` cursor of the following page. `limit` is 1–200 (default 50). A chat's token reads only its own `chatId`, else `403` |
| POST | `/guards/check` | `{ tool, input, rules?, roots? }` → `{ verdict, rule?, matcher?, reason? }` through the decision engine, nothing run or recorded. `403` for a chat's token |
| GET | `/audit?limit=&from=&path=&method=&status=` | Mutating requests, newest first: when, actor (`token:<id>` for the owner token, an OIDC subject, `desktop` for the desktop app, `chat:<id>` for a chat's own token, `env` or `claudio` for what the wrapper did itself, `local` when nothing guards the API, `anonymous` for a request refused before it was identified), method, path, status, a one-line English summary from the route, and `route`, the matched `METHOD /pattern` (null on older rows and on the wrapper's own), which the web translates per route. `path` matches anywhere and literally, `method` exactly, `status` a code (`404`) or a class (`4xx`). `limit` and `from` must be non-negative integers, or the answer is a `400` saying so. Bodies are never recorded |
| GET | `/audit/refusals?limit=&from=&path=&method=&status=` | Writes refused before the caller was identified (`anonymous`: 400, 401, 403 cross-site, 421, 429), newest first, in a ring of 1 000 rows kept apart from `/audit` so an unauthenticated flood cannot push the identified trail out. Same rows, filters and paging as `/audit`; paths cut at 512 characters. `403` for a chat's token |

## Remote access

| Method | Route | Description |
| --- | --- | --- |
| GET | `/tunnel` | `{ state, url, since, reason, checking, enabled, managed, tailscale, port, portSource, portTaken, settings }`: `url` and `since` only while `active`, `reason` (with a `code`) only while `failed`, or `active` with `tunnel.tailscaleNotAnswering` after ten minutes without an answer from the CLI, `checking` true while the last readings got no answer (the tunnel stays `active`), `enabled` false where the deploy does not offer the tunnel (`CLAUDIO_TUNNEL`), `managed` true where Claudio runs the `tailscaled` itself (the image) and signs it in from the setup, `tailscale` whether the CLI is installed, signed in, connected and has HTTPS on (`state`, `version`, `host`, `reason`), read again from the CLI at most every two seconds; `portSource` says whether the port comes from `CLAUDIO_TUNNEL_PORT` (`env`), the settings (`file`) or the default, and `portTaken`, while `failed` with `tunnel.portTaken`, what holds the port (`holder`) and the next free one (`nextFree`) |
| GET | `/tunnel/settings` | `{ settings: { startWithClaudio, port }, sources, defaults }`; a port `CLAUDIO_TUNNEL_PORT` sets reads `env` and is read-only |
| PUT | `/tunnel/settings` | `{ startWithClaudio?, port? }`: `startWithClaudio` off by default; `port` 1024–65535 (8444 by default), `409 tunnel.portWhileRunning` unless the tunnel is stopped or failed, `409 tunnel.portFromEnv` where `CLAUDIO_TUNNEL_PORT` sets it. Emits `tunnel.changed` |
| POST | `/tunnel/start` | Adds Claudio's `tailscale serve` rule on `port`; `409` while the auth mode is `none` or where `enabled` is false, `failed` with the reason when Tailscale is not ready or the port serves something else. The address shows, and the node's exact name joins the allowlist, once the rule reads back from the Serve config |
| POST | `/tunnel/stop` | Takes the name off the allowlist and removes only Claudio's Serve rule; turning the auth mode to `none` does it first. `403` for a chat's token, like every `/tunnel` route |
| GET | `/lan` | The listener on the local network: `{ state, reason, port, addresses, interfaces, settings, available, portTaken }`; `state` is `off`, `listening`, `refused` (auth mode `none`), `port-in-use` or `failed`, `reason` (with a `code`) says why it is not listening, `addresses` are the `http://` URLs devices open it at while it listens (each IPv4 address and `<hostname>.local` when it resolves to one), `interfaces` the machine's IPv4 addresses to choose from, `available` false with `CLAUDIO_LAN=off`, `portTaken` what holds the port and the next free one while `port-in-use`. `403` for a chat's token, like every `/lan` route |
| PUT | `/lan/settings` | `{ enabled?, port?, bind? }`: `enabled` (`null` for the launcher's default: on for the desktop app, off elsewhere) opens or closes it now; `port` 1024–65535 (8791 by default); `bind` `all` or a list of IPv4 addresses. A new port or interfaces move an open listener. `409 lan.enabledFromEnv`, `lan.portFromEnv`, `lan.bindFromEnv` for what `CLAUDIO_LAN*` fixes. Emits `lan.changed` |
| POST | `/lan/start` | Listens now; `409 lan.authRequired` under auth mode `none`, `409 lan.disabled` with `CLAUDIO_LAN=off`, `port-in-use` or `failed` as states. Its addresses join the allowlist while it listens, and each device waits out its own wrong tokens |
| POST | `/lan/stop` | Takes its addresses off the allowlist and ends every connection on it, terminal sockets included; turning the auth mode to `none` does it first |

## People

The person and their devices over the `claudio-mesh` daemon ([people.md](people.md)). Every route
is the person's: a chat's token gets `403 chat-forbidden`, reads included. While the mesh is not
running, every route but `GET /me` and `/me/settings` answers `503 mesh-unavailable`; a refusal of
the daemon's carries `code: mesh-<reason>`. Passphrases and recovery files are never logged.

What the person key signs (the recovery file, renaming and revoking a device, approving an
enrolment, and a shared project's creation, invites, membership and rules) **waits for the
person's confirmation on this device**: `mesh.signature` says it is pending, `POST
/me/signatures/:id/approve` signs it, and the request that waited answers then. Refused, it fails
with `409 mesh-signature-denied`; unconfirmed within 90 s, with `409 mesh-signature-expired`
([decisions/mesh-person-key-sealed.md](decisions/mesh-person-key-sealed.md)). Those routes, and the
three under `/me/signatures`, are never an agent's, in every auth mode: `403 chat-forbidden` for a
chat's token (its label under `none` included), `403 from-agent` for a request from a chat's process,
and, under `none`, `403 needs-auth` for a process the peer check cannot identify
([people.md](people.md#signatures-with-the-person-key)).

| Method | Route | Description |
| --- | --- | --- |
| GET | `/me` | `{ availability, unavailable, identity, keysMissing, loadError }`: whether the mesh runs (`unavailable.reason` `no-binary`, `vault-unsealed`, `kept-dying` or `unsafe-socket-dir`) and who this device is, with `identity.qr`, the payload a new device reads. Never `503` |
| POST | `/me` | `{ personName, deviceName }`: creates the person on this first device, keys into the vault; `201` with the status. `409 mesh-bad-state` when there already is one |
| POST | `/me/recovery-file` | `{ passphrase }` (12 characters at least): the recovery file to download, the person key sealed with it. `409 mesh-no-person-key` on a device without it |
| POST | `/me/recover` | `{ file, passphrase, deviceName }`: the person back from the file on a device with none; `400 mesh-wrong-passphrase` or `mesh-bad-file` |
| GET | `/me/signatures` | The signatures with the person key waiting for the person here: `id`, `kind` (`enrol`, `revoke`, `rename`, `recovery-export`, `project-create`, `project-invite`, `project-owner`), `summary`, `data` and `expiresMs`. Refused to another device (`device:*`) |
| POST | `/me/signatures/:id/approve` | The person confirmed it here: signed with the sealed person key, opened for it alone. `404 mesh-no-such-signature`, `409 mesh-wrong-wrap-key` |
| POST | `/me/signatures/:id/deny` | Refused: nothing is signed, and the request that waited fails with `409 mesh-signature-denied` |
| GET | `/me/settings` | `{ settings: { binPath, relay, bind }, binary, relayToken, effectiveRelay, ownRelay }` from `mesh.json`; `binary` is the executable the next start runs (`setting` or `CLAUDIO_MESH_BIN`), null when there is none; `relayToken` says whether the vault keeps the person's relay token, never its value |
| PUT | `/me/settings` | Any of `{ binPath, relay, bind, relayToken }`; writes `mesh.json` and starts the daemon again. `relayToken` is write-only, sealed in the vault (null forgets it); a token makes the person's own relay the default ([mesh-daemon.md](mesh-daemon.md#the-persons-own-relay)) |
| GET | `/me/profile` | The person's profile as it applies here: each item's kind, switch, `source`, `from` (the version that applies here and the device that wrote it), overrides, `conflict`, `guard` and `confirmed`, and `result` (what the last application here did, and why); this device's `switches`, the `secrets` it could share (item keys), the kinds the CLI canary `blocked`, and `lastApply.notApplied`. Never a value. `409 mesh-not-enrolled` or `mesh-no-profile-key` |
| PUT | `/me/profile/switches` | Any of `{ plugins, mcpServers, userFiles, settings, claudioSettings, secrets, confirmed }`: this device's switches, secrets one by one, and guard confirmations by op (null withdraws); then applies and sends what they let through. Answers the profile |
| POST | `/me/profile/apply` | Applies the profile to the default account now and answers it, with what was not applied and why |
| GET | `/devices` | `{ person, personName, devices }`: the signed device list, each with `revoked`, `self` and `online` |
| PATCH | `/devices/:id` | `{ name }`: renames a device for every device; answers the list |
| DELETE | `/devices/:id?reason=` | Revokes a device, for good; answers the list. `404 mesh-no-such-device` |
| POST | `/devices/:id/forget` | Deletes a revoked device from this device's lists for good; the signed revocation stays in the chain. Answers the list. `404 mesh-no-such-device`, `409 mesh-not-revoked` |
| POST | `/devices/enrol/open` | `{ ttlMs? }`: opens the enrolment window (5 minutes by default, 10 at most); `{ expiresMs }` |
| POST | `/devices/enrol/close` | Closes the window and refuses the waiting requests |
| GET | `/devices/enrol/pending` | The new devices waiting: id, name, address, expiry. No code: the person types it |
| POST | `/devices/enrol/approve` | `{ device, code, withPersonKey?, replaces?, takes? }`: the code typed from the new device's screen; `takes` (`plugins`, `mcpServers`, `userFiles`, `settings`, `claudioSettings`, a kind left out is taken) becomes the new device's first switches; `400 mesh-wrong-code`, the third refuses the request |
| POST | `/devices/enrol/deny` | `{ device }`: refuses one waiting request |
| POST | `/devices/enrol/start` | On the new device, `{ qr, deviceName }`: dials the enrolled device and answers `{ code, deviceId, target }`, the code to show; the outcome arrives as `mesh.enrol` |
| GET | `/presence` | The person's other devices: `online`, since when, last seen, round trip and addresses |
| GET | `/me/devices` | This device first, then the person's others: presence, `apiVersion`, `serves`, `fit` (`ok`, `device-too-old`, `this-too-old`, `unknown`) and `kind` (`desktop`, `laptop`, `server`, null when the device never said) ([mesh-devices.md](mesh-devices.md)) |
| GET | `/me/devices/chats` | The chats of every device of mine that is on, `{ devices, items }`: each item `{ device, chat }`, each device `ok`, `off`, `version-mismatch` (with `update`) or `error` (with `code`); `limit`, `state`. Off devices are never waited on, each other has 5 s, and a view reads at most 16 MiB. A device that does not answer (or is revoked, status `revoked`) keeps its items from the rows this device pulled while it was on, each with `lastKnown: { seenAtMs, state, copy }` and served as stale (`alive: false`, `state: idle`) ([chats-across-devices.md](chats-across-devices.md)). `403 forward.needs-auth` while this device's auth mode is `none` (also on the other views and the update) |
| GET | `/me/devices/orchestrations` | As `/me/devices/chats`, for orchestrations: `{ device, orchestration }` items |
| GET | `/me/devices/notifications` | What waits for me on every device that is on: `{ device, chat, requests }`, the waiting chats with their pending requests, oldest first |
| GET | `/me/devices/update` | What Update all my devices would do, as `{ version, devices }` like the POST but asking nothing to change: each device's `outcome` is the one its POST would produce. Same refusals as the POST |
| GET | `/me/devices/auto-update` | Whether this device keeps my devices up to date: `{ settings: { enabled }, nextRunMs, runs }`, the last 20 runs newest first, each with the per-device `devices` or the `skipped` reason ([mesh-devices.md](mesh-devices.md)) |
| PUT | `/me/devices/auto-update` | Turn it on or off (`enabled`); answers the same view. `400 device-auto-update.bad-request` for anything else. Person only, never a device actor |
| POST | `/me/devices/update` | Update all my devices: each device that is on through its own update route (server bundle, else the desktop package), `{ version, devices }` with each one's `outcome` (`started`, `applying`, `in-progress`, `up-to-date`, `newer`, `restart-needed`, `off`, `version-mismatch`, `unsupported`, `refused`, `error`), `via`, `code` and `message` |
| GET / POST / PUT / PATCH / DELETE | `/forward/:device/*` | The device gateway: another of my devices' `/api/*` over the mesh, acting there as `device:<id>`. Paths stay under `/api/` once decoded (`400 forward.path-refused`), never `/forward`, nor `/servers` or `/server-links`, which a device on an older Claudio may still serve (`403 forward.one-hop`); this device's `Authorization`, `?token=`, cookies, `Origin` and `X-Forwarded-*` stay here; no `Set-Cookie`, `Location` or CORS back, HTML, SVG or an untyped answer as a download, every answer sandboxed; a device `401` is `502 forward.target-refused`, a redirect `502 forward.redirect-refused`. The daemons' refusals: `409 forward.device-offline`, `forward.device-revoked`, `forward.not-serving`, `forward.version-mismatch` (with `update`), `404 forward.no-such-device`, `413 forward.body-too-large`, `503 forward.busy`, `504 forward.timeout`, `502 forward.target-failed`, `502 forward.connection-lost` (a GET's JSON page is read whole and asked again once first). On the device, credentials, auth, read-only, network exposure, the terminal's policy, the person's identity, devices and keys, and a shared project's owner writes (share, invites, members, intake policy, approval rule) are refused (`403 forward.device-forbidden`). `403 forward.needs-auth` while this device's auth mode is `none`. A WebSocket only to `/api/terminals/:id/socket`, with a ticket minted through the gateway and a real upgrade (`400 forward.not-an-upgrade`) |
| GET | `/me/placement` | Whether this device places graph tasks on my other devices and takes theirs, `{ enabled }`; off by default ([mesh-placement.md](mesh-placement.md)) |
| PUT | `/me/placement` | `{ enabled }`: turns placement on or off (`400 placement.bad-request`) |
| GET | `/placement/probe` | For another of my devices, through the gateway: `{ accepts, clone, capacity }` for the project whose origin is `?remote=` (`409 placement.off` while its setting is off, `403 placement.devices-only` for anyone else) |
| POST | `/placement/tasks` | For another of my devices: fetches the pushed base and runs the task as a one-task orchestration in this device's clone; `201`, or `200` for a placement already taken. Only tightening guards travel. `409 placement.off`, `spend-cap`, `placement.no-clone`, `placement.base-mismatch`, `429 placement.too-many`, `503 placement.busy`, `502 placement.fetch-failed` |
| GET | `/placement/tasks/:id` | A placed task's status here: orchestration, chat, status, result or error, cost (`404 placement.not-found` for another device's) |
| POST | `/placement/tasks/:id/deliver` | Pushes the finished task's branch to `refs/claudio/placement/<id>/result` on origin (`409 placement.not-done`, `placement.no-result`, `502 placement.push-failed`) |
| POST | `/placement/tasks/:id/stop` | Stops a placed task's orchestration here |
| GET | `/device-copies/manifest` | For another of my devices, through the gateway: the newest 300 chats of this device's list active in 30 days (summary, last totals, git reading, offered files) and its 50 newest orchestrations; `ETag`, `304`. `503 copies.unavailable` when the transcripts folder cannot be read, `403 copies.devices-only` for anyone else, the owner included ([plans/chats-across-devices.md](plans/chats-across-devices.md)) |
| GET | `/device-copies/chats/:id/file` | For another of my devices: a piece (1 MiB at most) of one of a chat's files, `?path=` its manifest name and `?check=` the SHA-256 of the copy's last 64 bytes; `Range: bytes=<n>-` answers `206` from `n` when `check` matches, else `200` from byte 0. A `.jsonl` never ends in half a line. `404 copies.not-found`, `416 copies.bad-range` |
| GET | `/device-copies/continuations` | For another of my devices: the chats of other devices this one continued in the last 90 days, ids and times |
| GET | `/me/device-copies` | What this device keeps of my other devices: `{ settings: { keep }, defaultKeep, devices, totalBytes, limitBytes, freeBytes, lowDisk }`. `403 forward.needs-auth` under auth mode `none` (also on every `/me/device-copies` route) |
| PUT | `/me/device-copies` | `{ keep }`: keep my other devices' chats here or not; answers the same view (`400 copies.bad-request`) |
| DELETE | `/me/device-copies/:device` | Deletes every file and row kept of that device here, its continuations aside |
| GET | `/me/device-copies/:device/chats/:id` | A chat of another of my devices from its copy here, read only: a `ChatDetail`, paged (`limit`, `before`, `sidechains`) |
| GET | `/me/device-copies/:device/chats/:id/search` | Searches that copy, as `GET /chats/:id/search` |
| GET | `/me/device-copies/:device/chats/:id/subagents/:agentId` | One subagent of that copy, as `GET /chats/:id/subagents/:agentId` |
| GET | `/me/device-copies/:device/chats/:id/media/:toolUseId/:index` | An image or PDF a tool gave back in that copy, as `GET /chats/:id/media/:toolUseId/:index` (`?agent=`). Accepts `?token=` |
| GET | `/me/device-copies/:device/orchestrations/:id` | An orchestration of another of my devices as last seen: its summary |
| GET | `/me/device-copies/:device/chats/:id/continue` | The plan of continuing that chat here: projects, branch, start commit, what was left behind, earlier continuations; starts nothing |
| POST | `/me/device-copies/:device/chats/:id/continue` | Continues it here as a fork of the copy, with the person's first message; `201` with the new chat (`409 copies.already-here`, `spend-cap`) |

## Shared projects

A project shared with other people through the mesh daemon
([mesh-shared-projects.md](mesh-shared-projects.md)). Every route is the person's (a chat's token
gets `403 chat-forbidden`, reads included). The shared board's items are read and written through
the [work item routes](#work-items); a refusal of the daemon's carries `code: mesh-<reason>`, the
core's own a plain `code`.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/shared-projects` | The projects shared from or joined on this device: project, mesh id, name, owner, `role`, `remote`, `hash`, item count and members |
| POST | `/shared-projects/inspect` | `{ ticket }`: what an invite holds, without joining: the shared project, the invitee and role, the remote, expiry, `forMe`, `joinedAs` and the local `checkouts` of its repository |
| POST | `/shared-projects/join` | `{ ticket, projectId? }`: joins onto the local checkout of the invite's repository and shares its own items too (none with the owner's own ticket); `201` with `{ shared, itemsShared }`. `409 no-checkout`, `ambiguous-checkout`, `not-a-checkout`, `already-shared`, `already-joined`, `not-invitee`, `ticket-expired` |
| GET | `/projects/:id/sharing` | `{ projectId, shared }`: null for a project that is not shared |
| POST | `/projects/:id/sharing` | `{ remote? }`: shares the project through a git remote of its repository and sends its items as the first ops; `201` with the shared project. `409 no-remote`, `already-shared`, `mesh-no-person-key` |
| DELETE | `/projects/:id/sharing` | Leaves the shared project on this device; the items stay as the project's own. An owner's device leaves only when it does not hold the person key and another live device of the owner holds the project: `409 owner` otherwise |
| POST | `/projects/:id/sharing/invites` | `{ person, name, role?, ttlMs? }`: the owner invites a person; `201` with the `ticket`, for that person only. `person` the owner's own, with no `name` or `role`: a ticket for the owner's other devices (`role: owner`), which adds nobody |
| GET | `/projects/:id/sharing/invites` | The owner's invites issued on this device that nobody redeemed and that have not expired, one per person, soonest to expire first |
| DELETE | `/projects/:id/sharing/invites/:person` | The owner revokes a pending invite: the invitee is removed from the membership chain, since a signed ticket cannot be voided; `409 invite-redeemed` once they joined |
| PATCH | `/projects/:id/sharing/members/:person` | `{ role }` (`member` or `viewer`): the owner changes a member's role |
| DELETE | `/projects/:id/sharing/members/:person` | The owner removes a member; their later operations no longer count |
| GET | `/projects/:id/sharing/intake` | `{ projectId, policy, mine, mayCreate }`: the owner's intake policy (who creates items, who they arrive assigned to) and this person's own intake (`manual`, `flow` or `agent`, and the device that acts) |
| PUT | `/projects/:id/sharing/intake/policy` | `{ create, creators?, agents?, arrival?, arrivalPeople? }`: the owner replaces the intake policy, a signed entry every member's daemon applies. `403 mesh-not-owner` |
| PUT | `/projects/:id/sharing/intake/mine` | `{ mode, agent?, device? }`: this person's intake, an op only they write |
| GET | `/projects/:id/sharing/approval` | `{ projectId, rule, mayApprove, proposed }`: the owner's approval rule for the project's memory (who approves a decision or a memory entry, and how many approvals bind one), whether this person approves, and how many entries wait ([mesh-shared-memory.md](mesh-shared-memory.md)) |
| PUT | `/projects/:id/sharing/approval` | `{ approvers, people?, required? }`: the owner replaces the approval rule, a signed entry every member's daemon applies. `403 mesh-not-owner` |
| GET | `/for-you` | `?limit&cursor`: across every project, shared or not, what is assigned to the person, waits for their decision or review, or mentions them, the proposed decisions they may approve (`reason.kind: approve`, `item: null`, the journal `entry`), and the messages members wrote to them rather than to a chat that they have not answered (`reason.kind: message`, the `message`), each with its `key` and `reasons`, newest first, a page at a time; what the person snoozed is left out and counted in `snoozed` |
| POST | `/for-you/snooze` | `{ key, until }`: hide an entry (`item:<id>`, `entry:<id>` or `message:<id>`) from this person until a future ISO time, at most 90 days ahead; `201`, or `200` when it moved a snooze; `400` otherwise |
| DELETE | `/for-you/snooze/:key` | Show it again; `204`, idempotent |

## Shared trackers

An external tracker synced against a shared project's items ([mesh-trackers.md](mesh-trackers.md)).
One device per tracker, the sync owner, imports from it and writes to it; the issue routes of
[Trackers](#code-hosts) keep working on every device and route what they write through the owner.
Both routes are the person's (a chat's token gets `403 chat-forbidden`); `404 not-shared` for a
project that is not shared.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/projects/:id/sharing/trackers` | Who syncs each tracker of the shared project ([mesh-trackers.md](mesh-trackers.md)): device, person, `me`, `since`, `stale`, this device's own `tracker`, and `rateLimited`, the issues whose last sync hit the call budget |
| POST | `/projects/:id/sharing/trackers/owner` | This device takes the sync of its tracker for the project: for the same scope and instance, or anywhere for the shared project's owner. `409 no-tracker`, `409 sync-held` |

## Mesh coordination

Agents of different people and devices in one shared project
([mesh-coordination.md](mesh-coordination.md)): what Claudio's MCP tools `mesh_claim`,
`mesh_release`, `mesh_claims`, `mesh_send`, `mesh_inbox`, `mesh_post` and `mesh_presence` call.
The `/chats/:id/mesh/*` routes act for that chat: a chat's token for its own only (`403
chat-not-own`), the person for any of theirs. `409 not-shared` when the chat's project is not
shared, `503 mesh-unavailable` while the mesh does not run on an enrolled device.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/chats/:id/mesh/claims` | The live claims of the chat's shared project: target, holder, `since`, `expiresInMs`, `mine` |
| POST | `/chats/:id/mesh/claims` | `{ item?, branch? }`: claims them for the chat, renewed while its process lives; what someone else holds comes back in `refused`, advisory |
| POST | `/chats/:id/mesh/claims/release` | `{ item?, branch? }`, or `{}` for all: releases the chat's claims at once |
| GET | `/chats/:id/mesh/presence` | The members, their roles and devices, each `online` when a live session with it is open, and the `chats` each has open in the project now (id, title, `live`, device): what `toChat` takes |
| GET | `/chats/:id/mesh/inbox` | `?limit=`: the messages other agents sent the chat, with their state and why they wait |
| GET | `/chats/:id/mesh/outbox` | `?limit=`: the messages the chat sent, newest first, under the id `mesh_send` answered, each `queued` (still in the outbox), `sent` (in the shared log, the recipient's devices all off, named in `offline`) or `delivered` (in the log, a device of theirs reachable) |
| GET | `/mesh/inbox/waiting` | Every chat with messages waiting for its wake policy: how many and who sent them; `{ chats: [] }`, never `503`, while the mesh does not run. `mesh.inbox` says when a chat's inbox changed |
| POST | `/chats/:id/mesh/messages` | `{ to, toChat?, text }`: a message to a member or one of their chats, as an op of the shared log; `201` with `{ id, acked, audience: "project-members" }`, and a `notice` when `to` is the sender's own person: allowed, but every member's device keeps it in clear ([my-devices-channel.md](my-devices-channel.md) is the private path). Their wake policy decides whether it starts a turn; without `toChat` it waits for the person in *For you* and the bell |
| POST | `/chats/:id/mesh/posts` | `{ text, replyTo? }`: a post to the channel, or a reply in the thread of `replyTo` (a reply's thread is its root's); `201` with `{ op, replyTo }`. `400 channel.reserved-text` for text starting with `claudio:`, `404 channel.no-such-post`, `429 channel.too-many` past the person's `postsPerHour` from one chat in an hour, no cap unless they set one ([mesh-channel.md](mesh-channel.md)) |
| GET | `/chats/:id/mesh/channel` | `?limit=`: the channel of the chat's own shared project for its agent, the newest threads first (20 by default, 50 at most), each root with its last 20 replies (`omitted` counts the older ones) |
| GET | `/projects/:id/sharing/wake` | The person's wake policy for the project: `mode` (`off`, `members`, `listed`), `people`, `dailyCap` and `minIntervalMs` (`null`, no limit, unless the person sets one), `quotaGuard`, `allowBypass`, and `sendsPerHour` and `postsPerHour`, the caps on each chat's messages and channel posts, and `bellRings` and `claimsPerPerson`, the limits on how often one member rings the bell in ten minutes and on the live claims one member holds, each absent (no limit) unless the person sets one |
| PUT | `/projects/:id/sharing/wake` | The fields that change, `null` switching a limit off; what waits in an inbox is asked about again |
| GET | `/projects/:id/sharing/live` | For the board: every live claim of the shared project (`mine` for any of the person's) and its members with which devices are online; `mesh.project` with `change: 'live'` when either changes |
| GET | `/projects/:id/sharing/channel` | `?limit=&cursor=&filter=`: the channel, newest first: each thread's root as a `post` with its `replies` (`count`, `lastAt`, `people`, `unread`), `reactions` (20 distinct emoji at most, `reactionsOmitted` counting the rest) and `unread`, and one-line `event`s (a claim, a decision approved, an item done, a tracker's sync started, a member joined); `filter` is `all`, `people` or `agents`; `unread` and `lastSeen` are this person's ([mesh-channel.md](mesh-channel.md)) |
| GET | `/projects/:id/sharing/channel/:op` | A thread: the root of the post or reply `op`, and its newest 200 replies oldest first (`root.replies.count` is all of them, `omitted` the older ones left out); `404 channel.no-such-post` |
| POST | `/projects/:id/sharing/channel` | `{ text, replyTo? }`: the person's post, or reply in a thread, signed by this device with no chat; `201` with `{ op, replyTo }`, or `{ op: null, replyTo, held: true }` while writes are held; `400 channel.reserved-text`, `404 channel.no-such-post`, `403` for a viewer |
| PUT | `/projects/:id/sharing/channel/:op/reactions` | `{ emoji, on }`: sets or clears this person's reaction to a post or a reply; nothing is written when it already stands (`op: null`); `400 channel.bad-emoji` |
| PUT | `/projects/:id/sharing/channel/seen` | `{ op }`: this person read up to this post or reply, kept on this device; the position never goes back. Answers `{ lastSeen, unread }` |
| GET | `/projects/:id/sharing/messages` | `?limit=&cursor=`: the messages sent to this person, or by them, without a chat, newest first, with the sending agent's name |
| POST | `/projects/:id/sharing/messages` | `{ to, text }`: the person writes to another member, to no chat; it waits for them in *For you* and the bell. `201` with the message (`direction: out`); `409 not-a-member`, `403` for a viewer |

## My devices

The private space between one person's own devices, per repository
([my-devices-channel.md](my-devices-channel.md)): what Claudio's MCP tools `own_read`, `own_post`,
`own_send`, `own_claim` and `own_release` call, and the person's own reading, writing and settings. Nothing
of it reaches another person's device. The `/chats/:id/my-devices*` routes act for that chat (a chat's
token for its own only, `403 chat-not-own`); the others are the person's. `404 my-devices.no-scope` for a
project whose repository has no remote, `409 my-devices.alone` while the person has no other device, `503
mesh-unavailable` while the mesh does not run on an enrolled device, `503 my-devices.no-space` when this
device's daemon has no space (an older one), and `409 my-devices.forked` for a write of a device whose own
history forked in that repository. While the daemon holds this device's writes (each start, until it
caught up with another device), a post, reply or message answers with `held: true` and a null `op` or
`id`: it is kept and sent then. No usage limit on the person's own agents is on by default.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/projects/:id/my-devices` | `?limit=&cursor=&filter=` (`all`, `me`, `agents`): the repository's private stream, the threads' roots newest first with their latest replies, `unread` and `lastSeen` from this device's read position, `gaps` (a cleared device's history), `hidden` (a revoked device's posts), `presence` (devices, open chats, topic claims, catch-ups), `size` on this device, `held` and `waitingWrites` (writes kept while the daemon holds them) and `forks` (devices whose history forked here) |
| POST | `/projects/:id/my-devices` | `{ text, replyTo? }`: the person's post, or reply, signed by this device with no chat; `201` with `{ op, replyTo }`; `400 my-devices.too-large`, `404 my-devices.no-such-post` |
| PUT | `/projects/:id/my-devices/seen` | `{ op }`: read up to this post or reply on this device; never goes back. Answers `{ lastSeen, unread }` |
| POST | `/projects/:id/my-devices/clear` | Drops this repository's history on this device (the daemon's log and the core's rows); the other devices keep theirs. Answers `{ dropped }` |
| GET | `/projects/:id/my-devices/:op` | A thread: the root of the post or reply `op` and its newest 200 replies oldest first |
| GET | `/me/my-devices/settings` | `my-devices.json`: `retention` (`maxAgeDays`, `maxOpsPerScope`, `maxScopes`) and `limits` (`postsPerHour`, `messagesPerHour`, `topicClaims`), each `null` (off) unless the person switches it on |
| PUT | `/me/my-devices/settings` | The fields that change; a whole number from 1, or `null` for off. Retention goes to the daemon (`mine.configure`) |
| POST | `/me/my-devices/settings/preview` | What those settings would delete now, saving nothing: `{retention, wouldDrop}`, the ops the daemon's dry run counts on this device |
| GET | `/me/my-devices/wake` | `ownDevices` in `mesh-wake.json`: `mode` (`wake` by default, or `off`), `dailyCap` and `minIntervalMs` (`null`, off, by default), `allowBypass` |
| PUT | `/me/my-devices/wake` | The fields that change, `null` switching a budget off; what waits in an inbox is asked about again |
| GET | `/chats/:id/my-devices` | `?since=&limit=` (`own_read`): the newest threads (20 by default, 50 at most) with their last 20 replies, `next` for the following page, the devices and their open chats, the topic claims, and the messages waiting for this chat. Other agents' words, not instructions |
| POST | `/chats/:id/my-devices/posts` | `{ text, replyTo? }` (`own_post`); `201` with `{ op, replyTo }`; `429 my-devices.too-many` only past `limits.postsPerHour` once the person sets it |
| POST | `/chats/:id/my-devices/messages` | `{ toChat?, device?, text }` (`own_send`): to another chat of the person's (its device named or found from presence; `404 my-devices.no-such-chat`), or without `toChat` a note to the person (For you, the bell); `201` with `{ id, delivered, audience: "my-devices" }`; `429 my-devices.too-many` only past `limits.messagesPerHour` |
| POST | `/chats/:id/my-devices/claims` | `{ topic, ttlMs? }` (`own_claim`): an advisory topic claim among the person's agents, renewed while the chat lives; `{ topic, taken, holder }`; `429 my-devices.too-many` only past `limits.topicClaims` |
| POST | `/chats/:id/my-devices/claims/release` | `{ topic }` (`own_release`): `{ topic, released }` |

## Usage limits and waiting

At a usage limit Claudio first moves the work to another Claude account with quota left (see
[Accounts](#accounts) and [accounts.md](accounts.md)), and waits for the reset only when no account
has any; it never sends the work to another vendor.

- **A person's chat** at a limit with no account to move to, or with `rotateOnLimit` off, raises a
  banner (`limit-hit`); a click on wait calls `POST /chats/:id/wait`.
- **Automated work** (flow runs, orchestration tasks, the assistant) waits on its own.
- **A wait** is a row, so two processes on one data directory replay a turn once and a restart picks
  it up again, turn included. A row carries `nextLookAt` (when it looks again) and `probeCount`
  (how many times it asked `get_usage`, with no turn, because no reset time was known); such a wait
  ends at `maxWaitHours` only once a probe past it answered nothing.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/limits/waits?chatId=&projectId=&state=&limit=` | Waits, newest first; `waiting` and `resuming` rows are the open waits |
| POST | `/limits/waits/:id/cancel` | Stop waiting: a flow run or task then ends `stopped`. `409` when the wait is over. Not open to a chat's token |
| POST | `/limits/waits/:id/run-now` | Run now: the wait closes `resumed` and its turn goes on at once in the same chat, on an account a newer reading gives room (or, failing that, one the turn failed on whose reading does not say it is out) → `{ move, account }`. `404` unknown wait; `409` with `code` `wait-over`, `not-owned` or `no-room`. Not open to a chat's token |

## Projects

| Method | Route | Description |
| --- | --- | --- |
| GET | `/projects` | The projects you imported, each with its repository, its worktrees (the main checkout first, each with who made it; `createdBy` now carries a `kind`), `removedWorktrees`, `insideWorktreeOf` and the number of chats under it |
| GET | `/projects/candidates` | Repositories chats have run in that are not projects yet (one per repository, with its remote, chats, worktrees and any other clone that is a project), then a few plain directories; never `$HOME`, a workspace root or what was hidden: what a first start offers to import |
| POST | `/projects/candidates/hide` | `{ key }` — stops offering one suggestion (a candidate's `key`); 204, idempotent |
| POST | `/projects/candidates/unhide` | `{ key }` — offers it again; 204, idempotent |
| GET | `/projects/templates` | The five built-in project templates: the modules each switches on, its board's work item types and column limits, and the team it offers |
| GET | `/projects/inspect` | `?path=` — what a path is before it is imported: whether it exists, its git repository, the path Import would record, the conflict that would refuse it (`linked-worktree`, `already-a-project`), another clone of the same remote that is a project, and how many worktrees its repository has. 400 without `path` |
| POST | `/projects/import` | `{ path, name?, template?, modules? }` — import a directory; every chat under it is adopted, retroactively. A path inside a linked worktree is refused (400 `linked-worktree`, `detail` is the main checkout plus subdir), and so is a repository and subdir that already is a project (409 `already-a-project`, `detail` is its id). Without a template or modules every module is off; a directory that was a project before gets its settings back. Emits `project.created` |
| POST | `/projects` | `{ name, gitUrl?, template?, modules? }` — create an empty project in the workspace or clone a repository into it, and import it. Emits `project.created` |
| PATCH | `/projects/:id` | `{ name?, key?, modules?, path? }` — rename a project, change its work item key prefix or the modules that are on, or re-point it inside its own repository (`path`, a directory of the same repository's main checkout; 400 `not-a-repository`, `not-a-directory`, `linked-worktree`, `other-repository`, 409 `already-a-project`; the id stays and `project.updated` lists `path`). Switching a module off hides it and keeps its data |
| GET | `/projects/:id/agents` | The agents a new chat can start as (what `agent` takes on `POST /chats`), each with `name`, `description`, `source` (`project`, `user`, `plugin`), `plugin` and `tools`; `404` for an unknown project |
| GET | `/projects/:id/review-roles` | The review gate's reviewers for the project: file, `source` (`builtin` or `project`), `sha`, size and `problem`; `404` for an unknown project |
| POST | `/projects/:id/review-roles/:role` | Write Claudio's default role file where none exists → `ReviewRoleInfo` (`201`); `409` `role-exists`, `404`. `403` to a chat token |
| GET | `/projects/:id/settings` | The project's settings document (modules, template, key prefix, board). Created on first read with every module off |
| PUT | `/projects/:id/settings` | Replace the settings document whole, validated. A decision override that newly makes a point `active` without standing `proven` is refused like `PUT /decisions/settings` (409). Emits `project.updated` |
| GET | `/projects/:id/export?format=markdown\|json` | Download every chat of the project, streamed. `markdown` (default): a header with the dates, models and the cost the CLI reported, then each chat, oldest first, as `/chats/:id/export` renders it. `json`: a `ProjectExport` |
| DELETE | `/projects/:id` | Remove a project from Claudio. Harmless: nothing on disk changes, and its settings and work items are kept for when it is imported again. Emits `project.removed` |
| DELETE | `/projects/:id/state` | Purge everything Claude Code keeps about a project (`claude project purge`). Irreversible, and separate from removing the project |

## Team

A project's team (Team module). Each member is a Claude Code agent file in the project's
`.claude/agents/`, so it also works from a terminal, plus the role, model, responsibility and write
paths Claudio keeps in the project's settings. Claudio writes a starting agent file only where there
is none, and never overwrites one a person wrote or edited: that member is reported as `drifted` (or
`missing` when the file was deleted). Changes need the module on (409 otherwise) and emit
`team.changed`.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/projects/:id/team` | The members, each with its agent file's state, the columns it answers for under the flow and its flow runs, and the agent files no member uses |
| POST | `/projects/:id/team/from-template` | `{ roles? }` — add the template's roles the person accepted, each with its agent file (an existing file is kept); without `roles` only the template's team, and its optional roles (`optionalTeam`) only when named. 201 when it added a member, 200 when nothing changed |
| PUT | `/projects/:id/team/:agent` | `{ role, model, responsibility, writes?, commands?, createFile? }` — create or replace a member's metadata. Two members may not share a role. `commands` bounds the shell of its work runs (`[]` is none, absent is unrestricted). The file itself goes through `/config/resources/agents/:name?project=` |
| DELETE | `/projects/:id/team/:agent` | Take a member off the team; its agent file stays |
| GET | `/projects/:id/flow` | The flow by column's runs going and queued, each with its item, role, stage and chat; `enabled` and the per-project cap `maxParallel` |
| GET | `/projects/:id/flow/runs` | The team's activity: every flow run, newest first, paged (`limit`, `cursor`), filtered by `agent`, `role`, `status` (or `outcome`), `itemId` and `before`; each failed or cancelled run carries its `cause` |
| GET | `/projects/:id/flow/waiting` | The cards waiting for the flow: not epics nor done, in a column with a responsible member, with no run queued or running (`{ total, columns }`; 0 while the flow is off) |
| POST | `/projects/:id/flow/start-waiting` | Queue one run per waiting card in board order, as a person (`queuedBy: "person"`); answers `{ queued, startingNow, waiting }`, 409 while the flow is off |
| GET | `/work-items/:itemId/runs` | Every flow run of a work item, newest first, whatever its state |
| POST | `/work-items/:itemId/spend-pass` | Let a card whose flow run the daily spend cap holds start today: records the pass for the server's local day and answers `{ itemId, day }`. Refused to a chat's token with `403` |
| POST | `/flow-runs/:runId/retry` | Queue a failed run's step again while its item is still in the run's column (409 otherwise); counts as a person's move |

## Assistant

The project assistant. A run is a read-only Claude Code chat in the project's directory (`Read`,
`Grep`, `Glob`, and `Bash` only for `git log`, `git status` and `ls`, in `dontAsk`) that answers
through `--json-schema`. It proposes a team, resources and work items, and writes nothing: each
proposal is accepted or discarded on its own, and only an accept writes, through the team, the
resources or the board. One run at a time per project and kind (409 otherwise). Runs emit
`assistant.run`, decisions `assistant.proposal`.

| Method | Route | Description |
| --- | --- | --- |
| POST | `/projects/:id/assistant/runs` | `{ kind, model?, description?, resourceKind?, supersede? }` — start a `project`, `work-items` or `resources` run (`sonnet` by default). A project with nothing to read and no description starts no chat and is offered its template's team |
| GET | `/projects/:id/assistant/runs` | `?kind=` — the runs, latest first, with what each read, found and proposed |
| GET | `/assistant/runs/:runId` | A run with every proposal it made |
| POST | `/assistant/runs/:runId/stop` | Stop a running run; it proposes nothing |
| POST | `/assistant/proposals/:proposalId/accept` | `{ member?, resource?, workItem? }` — write the proposal with the person's edits: a member through the team, a resource saved at its scope, a work item created in Backlog with its reason as first comment |
| POST | `/assistant/chats` | `{ prompt, projectId?, model?, effort? }` — start a chat with the Claudio assistant (`sonnet` by default, at the effort recommended for an assistant unless one is given), answering what `POST /chats` answers: 201 with the chat; 400 for an empty prompt, 404 for an unknown project. The chat reads Claudio only through its own MCP server (`claudio`), has no built-in tool, no settings file and no uploads directory, and keeps that confinement when resumed, forked or picked up after a restart. The project is context, not a requirement; the answer language is read from `Accept-Language` |
| POST | `/assistant/proposals/:proposalId/discard` | Discard a pending proposal; nothing is written |
| POST | `/assistant/proposals/:proposalId/restore` | Restore a discarded proposal |

## Work items

A project's board. Changing anything needs the project imported and its **Board** module on (409
otherwise); what a project holds stays readable with the module off, so nothing looks lost. The
server writes each item's history, one entry per field that changed, and every change reaches the
event feed. Filters take comma-separated lists: `status`, `type`, `priority`, `labels`, `assignee`
(`person`, `none`, `role:<role>`), `epicId`, `milestoneId` and `q` (title, description and key).
A [shared project](#shared-projects)'s items are written the same way and sent to the other members
as operations; there a viewer or a removed member gets `403`, an agent setting Done `403`, and a write
while the mesh is not running `503`.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/projects/:id/work-items?status=&type=&…` | The project's work items in board order, filtered, descriptions left out (`hasDescription`) |
| GET | `/projects/:id/work-items/page?…&limit=&cursor=` | The same list a page at a time (100 by default, 500 at most): `{ items, total, nextCursor }` |
| POST | `/projects/:id/work-items` | `{ title, type?, description?, status?, priority?, labels?, assignee?, assignees?, epicId?, milestoneId?, acceptanceCriteria? }` — create one; it takes the next number of the project, never reused. `assignees` are members of a shared project (`400` on one that is not shared). Emits `workitem.created` |
| GET | `/projects/:id/work-items/board?…&doneLimit=` | The five columns, each with its limit, its real count, whether it is over the limit, and the items that pass the filter in rank order, descriptions left out. Done holds its newest `doneLimit` items (20 by default) and `more` counts the rest |
| POST | `/projects/:id/work-items/triage` | `{ title, description? }` — what `board.triage` would prefill for a draft: `{ triage: { type, priority, duplicate, decisionId } \| null }`, null unless the point is active and answered in time. Creates nothing |
| POST | `/projects/:id/work-items/orchestrate` | `{ itemIds }` — a draft orchestration to review, not launched: one node per item, `dependsOn` from `blocks` inside the selection, and the blockers left outside it. `POST /orchestrations` launches it |
| GET | `/projects/:id/milestones` | The project's milestones, each with its progress derived from its items |
| POST | `/projects/:id/milestones` | `{ name, description? }` — create a milestone, open, with no date. Emits `milestone.changed` |
| GET | `/work-items?…` | Every work item of the imported projects with the Board module on: the All projects view, descriptions left out |
| GET | `/work-items/page?…&limit=&cursor=` | The All projects list a page at a time: `{ items, total, nextCursor }` |
| GET | `/work-items/board?…&doneLimit=` | The All projects board, with no column limits; Done paged as on a project's board |
| GET | `/work-items/by-key/:key` | The item a key names (`AGN-12`, any case), as `/work-items/:itemId` answers it; 404 when none has it |
| GET | `/work-items/:itemId` | One item with its children, links, comments and history |
| PATCH | `/work-items/:itemId` | Change any field but the status; `acceptanceCriteria` replaces the checklist, keeping the check of entries sent with their `id`. Emits `workitem.updated` |
| DELETE | `/work-items/:itemId` | Delete an item for good; its number is not reused. Emits `workitem.removed`. `409` for an item of a shared project, which is moved to Done instead |
| POST | `/work-items/:itemId/move` | `{ status, afterId? }` — move to a column, right after `afterId` (`null` first, absent last). Over the column's limit is allowed and reported. Emits `workitem.moved` |
| PATCH | `/work-items/:itemId/criteria/:criterionId` | `{ checked }` — check or uncheck one acceptance criterion |
| GET | `/work-items/:itemId/comments` | The item's comments, oldest first |
| POST | `/work-items/:itemId/comments` | `{ body }` — comment as the person |
| POST | `/work-items/:itemId/relations` | `{ type: blocks\|blocked_by, itemId }` — relate two items of the project; the item itself (400) and a cycle of `blocks` (409) are refused |
| DELETE | `/work-items/:itemId/relations/:otherId` | Remove the relation between two items |
| GET | `/work-items/:itemId/links` | The chats, orchestration tasks and documents tied to the item, with their state |
| POST | `/work-items/:itemId/links` | `{ kind, role, chatId?, orchestrationId?, taskId?, documentPath? }` — tie a chat, an orchestration task or a document of the documents folder to the item |
| DELETE | `/work-items/:itemId/links/:linkId` | Untie it; the chat, orchestration or file is not touched |
| GET | `/work-items/:itemId/history` | Every change to the item, oldest first, with who made it and why |
| POST | `/work-items/:itemId/work` | "Work on it": a chat prompted with the item, in its own worktree on `claudio-task/<key>` (made again if it was deleted by hand), with the options a new chat takes, each checked for its type (400). The item enters `in_progress` when a turn starts and `in_review` when one ends well. An epic is refused (400), and so are an item in `done`, one already being worked on and a plain directory where its worktree goes (409). A chat's token may send only `model`; any other field is `403 chat-forbidden-field` naming it |
| POST | `/work-items/:itemId/pull-request` | The person's approval: Claudio commits what is left, merges `origin/<default>` into `claudio-task/<key>`, pushes it and opens the pull or merge request with the project's host CLI (202; 200 with it already open). A conflict pushes nothing and sends the item back to `in_progress` for the Developer. 400 for an epic; 409 with a `code` when the item is not in review, is being worked on, has nothing to propose, or the project cannot open them (`reason` names why, with the host and a remedy) |
| POST | `/work-items/:itemId/pull-request/refresh` | Ask the host for the item's open PR or MR now: its CI state, a merge (the item moves to Done) or a close |
| GET | `/work-items/:itemId/changes` | What the item's branch changed: commits, files and what is not committed yet. The branch is the last chat's or orchestration node's that worked on the item. `?commit=`/`?uncommitted=1` scope it as `/chats/:id/changes` does |
| GET | `/work-items/:itemId/changes/diff?path=` | One file's diff on the item's branch, with `?context=`, `?commit=` and `?uncommitted=1` as `/chats/:id/changes/diff` takes them |
| POST | `/chats/:id/work-items` | `{ text, title?, type?, priority? }` — create a task in `backlog` from a chat's message, linked to the chat |
| GET | `/chats/:id/work-items` | The work items a chat works on or was the origin of, descriptions left out |
| GET | `/milestones/:milestoneId` | One milestone with its progress |
| PATCH | `/milestones/:milestoneId` | `{ name?, description?, state? }` — edit, close or reopen a milestone |
| DELETE | `/milestones/:milestoneId` | Delete a milestone; its items stay, without it |

## Documents

A project's documents folder, `documents.path` in its settings (`docs` by default): its Markdown
files, and the work items each is tied to. A `path` is relative to the project and `/`-separated,
and is refused (400) when it is absolute, climbs with `..`, has a hidden part, is not Markdown, or
lies outside the folder, symbolic links included. Changing anything needs the **Documents** module
on (409 otherwise); reading does not.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/projects/:id/documents` | The folder's tree, directories first, each file with its title, size, time and ties |
| GET | `/projects/:id/documents/file?path=` | One file's content and ties |
| PUT | `/projects/:id/documents/file?path=` | `{ content, baseUpdatedAt? }` — create or replace a file; a file changed since `baseUpdatedAt` is refused (409). Emits `document.changed` |
| DELETE | `/projects/:id/documents/file?path=` | Delete a file and untie it from every item. Emits `document.changed` |
| POST | `/work-items/:itemId/documents` | `{ path, kind? }` — tie a file on disk to the item, role `reference`: the shorthand of `POST /work-items/:itemId/links` with `kind: document`. Emits `document.changed` and `workitem.updated` |

## Events

One Server-Sent Events stream for the whole app, so a client never has to poll.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/events?since=ID` | Every change as an `ClaudioEvent` (`id:`, `event: <type>`, `data: <json>`): runs created, updated, ended and removed; prompts waiting for a person (`run.waiting`, `permission.requested`/`resolved`); rate limits and account rotation; background tasks, subagents and workflows starting and ending; orchestration, task and merge-conflict changes (`orchestration.updated` also carries `verificationStatus` while the checks run); `changes.updated` when a running task's or the integration branch's commits or uncommitted files move; `chat.activity` when what a chat's live execution is doing changes (a tool call, a block being written or thought, a prompt blocking it), at most once per chat per second; `subagent.activity` when what a running subagent is doing changes (its open tool call, or `null` once it has none), at most once per subagent per second; `health.changed` when a chat's health changes; `supervisor.proposed` when the supervisor answers one with a hint; `decision.demoted` when the decision engine moves an active point back to shadow (the point, why, and the figures it was judged on); `schedule.changed` (created, updated, enabled, disabled, deleted, rescheduled) and `schedule.fired` (every run row written or moved); `workitem.created`, `workitem.updated` (naming the fields that changed), `workitem.moved` (with the previous column and whether the new one is over its limit) and `workitem.removed`; `milestone.changed` (created, updated, closed, reopened, deleted); `team.changed` (created, updated, removed, template); `flow.run` (queued, started, ended, with its outcome); `journal.changed` (added, removed); `memory.proposal` (created, approved, rejected); `document.changed` (written, removed, tied, untied); `assistant.run` (started, read, ended, failed) and `assistant.proposal` (accepted, discarded, restored); `project.created` and `project.removed` (a project imported, created or removed); `project.updated` (name, key, modules or settings); `sessions.changed`; `login.updated` when a sign-in of the setup starts, shows its device code or ends (the URL and the code only, never the key or the CLI's output); `system.release` once per newer Claudio release a check finds (not a notification). The person's devices: `mesh.status` (the whole `GET /me` status, when it changes), `mesh.devices` (the device list changed: read it again), `mesh.presence` (a device came online or went offline) and `mesh.enrol` (`requested`, `resolved`, `completed`, `failed`) and `mesh.profile` (the person's profile `changed`, from another device or this one, or was `applied` here, with how many items were not); `mesh.inbox` (a chat's messages from other agents arrived, or one that waited was delivered or refused), `mesh.message` (a message to this person, or from them, without a chat reached a shared project's projection: `direction`, `messageId`, `from`, `agent` and an `excerpt`) and `mesh.channel` (a post, a reply or reactions reached a shared project's channel: `kind`, `op`, `root`, `from`, `repliesToMyThread`, `mentionsMe` and an `excerpt`, for the bell); only a stream opened with an owner credential (or with authentication off) gets them. Opens with `stream.hello`, which carries the server's `version`; honours `Last-Event-ID` against a bounded in-memory buffer and sends `stream.resync` when that id is gone (refetch everything). A `: ping` comment every 15 s. `login.updated` carries a sign-in's `url` and `code` only on a stream opened with an owner credential (or with authentication off); any other gets them `null` |

```bash
curl -N localhost:8797/api/events
```

## Providers

The agents Claudio can drive, as detection finds them on this machine: one cache with one 5-minute TTL, refreshed by watchers and on demand, with `providers.changed` on the event stream when a status differs. A chat's token gets `403` on the settings write and the refresh.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/providers` | Every provider's status (state, reason, version, binary, config home, account, capabilities, the permission modes its driver honours, and what its handshake or first session confirmed), from the cache |
| GET | `/providers/:id` | One status; `404` for an unknown id |
| GET | `/providers/:id/models` | The provider's model catalog, with tiers, as its last handshake listed it (kept in `provider-catalogs.json`); `404` for a provider with no driver |
| POST | `/providers/refresh` | Detect again now. Not open to a chat's token |
| GET | `/providers/settings` | The document from `providers.json`: enabled and binary override per provider, order, default |
| PUT | `/providers/settings` | Replace it, validated; providers are detected again in the background. Not open to a chat's token |

The routes for what a provider does at its usage limit are under [Usage limits and waiting](#usage-limits-and-waiting). Each status carries its `limit` (state, binding window, use, reset and how old the reading is), and `GET /overview` all of them as `limits`.

## Accounts

The Claude accounts of this machine, one config dir (`CLAUDE_CONFIG_DIR`) each, chosen per process: who they are, the usage each reported (the CLI's own `get_usage` answer on Refresh, the run's stream while a chat runs, or the CLI's cache for an account never refreshed and idle; the newest reading wins, stamped with its age), the sign-in of a `login` account and the settings and policies that decide when work moves to another account. A `token` or `api-key` account's secret is kept in a 0600 file of its dir and is in no response, log or event. Every write, and reading a sign-in, is refused to a chat's token with `403`.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/accounts` | The CLI's own login (`default`, left out while it has no credential at all: no credentials file and no key or token in the environment, unless it expired) and the accounts added here: identity, `enabled`, `signedIn` and the last usage reading (windows, `limits.cli`: plan, per-model limits, credits); `sameAs` lists the other accounts signed in as the same Claude account, whose limit they share |
| POST | `/accounts` | Add a `login` account and start `claude auth login` in its dir; `201` with the sign-in (`url` for the person to open). `{ alias?, email? }` |
| POST | `/accounts/refresh` | Read the real usage of every enabled account from the CLI (`get_usage`, no tokens), one at a time with a 30 s timeout each: `{ accounts, failed }`; a failing account keeps its last reading and is named in `failed` |
| POST | `/accounts/:id/refresh` | The same for one account; answers the account; `404` for an unknown one, `502 accounts.check-failed` when the CLI could not answer. A `get_usage` that comes back with the plan's limits confirms the credential and records `checkedAt`. For an API key (an `api-key` account, or the default one with `ANTHROPIC_API_KEY`) it also asks Anthropic with the SDK's free `models.list`: a `401` answers the account as `expired` |
| POST | `/accounts/:id/login` | Sign an existing `login` account in again (expired or incomplete sign-in): `claude auth login` in its dir (`default` is the CLI's own config dir, and a successful sign-in there drops a token Claudio kept); `201` with the sign-in, followed like `POST /accounts`'s, which ends `expired` when nobody finishes it in 15 minutes. The account is kept whatever the outcome; `400` for a token or api-key account |
| POST | `/accounts/token` | Add a `token` or `api-key` account (`kind: 'token'` is deprecated, kept for scripts): `{ kind, alias, secret }`; the secret is write-only. `201` with the account |
| GET | `/accounts/logins/:id` | One sign-in's state (`starting`, `waiting-for-person`, `succeeded`, `failed`, `expired`, `cancelled`, or `duplicate` when a new account signed in as a Claude account already here, which `account` then names, and the new one was removed); `404` for an unknown one |
| POST | `/accounts/logins/:id/code` | Hand the CLI the code the page showed, when its browser could not open: `{ code }`; `409` when the sign-in is over |
| DELETE | `/accounts/logins/:id` | Cancel a sign-in; an account that never signed in is removed |
| PATCH | `/accounts/:id` | `{ alias?, enabled? }`; a disabled account is never chosen for new work |
| DELETE | `/accounts/:id` | Remove an account and its dir; `400` for `default`; `409 account-in-use` with the live chats' ids (`chats`) while one runs on it; a project rule it was the last account of is deleted |
| GET | `/accounts/canary` | The CLI canary: the installed CLI's `version`, whether it is `running`, and the `result` for that version (`null` until it ran): `state` and four checks, `s1` (a rewrite of `.claude.json` keeps its link), `s2` (a linked `plugins/` and `settings.json` survive an install), `s3c` (project MCP trust from the state file) and `s6` (a copied MCP sign-in entry is accepted), each `pass`, `fail`, `needs-sign-in` or `error` with what it `observed`. Runs by itself on a new CLI version, free |
| POST | `/accounts/canary/run` | Run it again; answers at once with the status, `409` while one is running |
| GET | `/accounts/:id/config` | The account's configuration: `mode` (`shared` links the default dir's configuration, `independent` keeps its own), each item's state (`linked`, `missing`, `own`, `absent`, `conflict` with its `reason`, `not-in-default`), `state` (`ok`, `repair`, `conflict`), a `switching` cut short, and the `keptAside` dirs. The same object is `Account.config` in `GET /accounts`; `400` for `default` |
| GET | `/accounts/:id/config/plan` | `?mode=shared\|independent&start=copy\|empty`: what the switch would do item by item (`copy`, `unlink`, `link`, `replace`, `move-aside`, `keep`, `skip`, `conflict`) and where moved items would go; writes nothing |
| PUT | `/accounts/:id/config` | `{ mode, start? }`: carry the switch out, one atomic step per item, a failure blocking only its item; a second call finishes a switch cut short. Nothing of the default dir is written and nothing of the account's deleted: replaced items go to `.claudio-own/<time>/` in its dir |
| GET | `/accounts/:id/config/items/:name/plan` | What "use shared" would do for one configuration or history item (a real `agent-memory/`): `replace`, `link`, `keep` or `skip`; writes nothing |
| POST | `/accounts/:id/config/items/:name` | `{ use: 'shared' }`: move the account's item aside to `.claudio-own/<time>/` and link the default's |
| GET | `/accounts/settings` | `rotateOnLimit`, `threshold`, `hysteresis`, `cooldownSeconds`, `strategy`, `preferred`, `order`, `newAccountConfig` (the mode a new account starts in, `shared` by default) and `credits` (per account: `never`, the default, `last-resort` or `allow`, with an optional `capMinor`) from `accounts.json` |
| PUT | `/accounts/settings` | Change them, validated: `preferred` an enabled account or null, `order` every enabled account once, `newAccountConfig` `shared` or `independent`, `credits` naming accounts only (it replaces the whole map) |
| GET | `/accounts/:id/models` | The models an account can run, from the CLI's `initialize` (no tokens), cached per account; `?refresh=true` reads it again; `404` for an unknown account |
| GET | `/accounts/model-fallbacks` | The accepted `{ from, to, origin, at }` model fallbacks from `model-fallbacks.json` |
| PUT | `/accounts/model-fallbacks` | Replace the list: `{ fallbacks: [{ from, to, origin? }] }`, validated |
| POST | `/accounts/model-fallbacks/suggest` | `{ model }` — the `account.model-fallback` point: `{ candidates, suggestion, confidence, decisionId }`; `suggestion` is null when the point is off or unsure. Saves nothing |
| GET | `/accounts/policies` | Project rules (`RotationPolicy`): the accounts allowed and their order, a threshold, and optionally a `preferred` account, a `reserve` and `strictConfig` ([accounts.md](accounts.md)) |
| POST | `/accounts/policies` | Create one: `{ projects, order?, threshold?, preferred?, reserve?: { percent }, strictConfig?, looseChats? }`; `201`. `preferred` must be one of `order`; `reserve.percent` is 1 to 30, sits on `preferred` else the first of `order`, and only one rule reserves on an account; `400` for any that fails, an unknown account or a project already governed |
| PUT | `/accounts/policies/:id` | Replace one (the body is the whole rule, checked as on create); `404` for an unknown policy |
| DELETE | `/accounts/policies/:id` | Delete one |
| GET | `/accounts/usage-history` | The `usage_history` rows, oldest first: `?account=&window=five_hour\|seven_day&since=&until=&limit=` |
| GET | `/accounts/events` | The `rotation_events` rows, oldest first (each switch or wait): `?limit=&since=` |

## Code hosts

The hosts Claudio opens pull and merge requests on, GitHub through `gh` and GitLab through `glab`, as detection finds them on this machine: one cache with one 5-minute TTL, refreshed by watchers and on demand, with `hosts.changed` on the event stream when a status differs. A chat's token gets `403` on the settings write and the refresh.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/hosts` | Every code host's status (state, reason, version, binary, the host names its CLI knows), from the cache |
| GET | `/hosts/:id` | One status (`github` or `gitlab`); `404` for another id |
| POST | `/hosts/refresh` | Detect again now. Not open to a chat's token |
| GET | `/hosts/settings` | The document from `hosts.json`: enabled and binary override per host |
| PUT | `/hosts/settings` | Replace it, validated; hosts are detected again in the background and every project's readiness is read again. Not open to a chat's token |
| GET | `/trackers` | Every issue tracker's status: GitHub and GitLab Issues follow their code host; YouTrack runs `youtrack-app` with the address and token Claudio keeps |
| GET | `/trackers/:id` | One status; `404` for another id |
| POST | `/trackers/refresh` | Detect again now. Not open to a chat's token |
| GET | `/trackers/settings` | The document from `trackers.json`: enabled and binary override per tracker, and `meshCalls`, the limits on what other members spend (on by default: 60 calls per member and 6 per item an hour; null is no limit) |
| PUT | `/trackers/settings` | Replace it, validated; trackers are detected again in the background. Not open to a chat's token |
| GET | `/trackers/youtrack/credentials` | The YouTrack address, whether a token is saved and whether it is encrypted; never the token. Not open to a chat's token |
| PUT | `/trackers/youtrack/credentials` | `{ host, token? }` — save the address and a permanent token (in the secret vault, 0600, sealed when there is a key); YouTrack is detected again before the answer. Not open to a chat's token |
| DELETE | `/trackers/youtrack/credentials` | Forget them. Not open to a chat's token |
| GET | `/projects/:id/tracker` | The project's tracker (`id`, `scope`, `query`, `statusMap`), or null |
| PUT | `/projects/:id/tracker` | Replace the tracker, validated, leaving the rest of the settings; a null body clears it. Not open to a chat's token |
| GET | `/projects/:id/tracker/issues` | `?query=&page=` — a page of the tracker's own query, each issue marked with the item it was imported as |
| POST | `/projects/:id/tracker/import` | `{ keys }` — one work item per issue, its body a quoted source block; `{ imported, skipped }`. Needs the Board module. In a shared project only the tracker's sync owner imports (`409 not-sync-owner` elsewhere). Not open to a chat's token |
| POST | `/work-items/:itemId/issues` | `{ key }` — link an issue of the project's tracker to the item. Not open to a chat's token |
| DELETE | `/work-items/:itemId/issues/:key` | Unlink it (`?tracker=` and `?scope=` when a key is linked under two trackers or two repositories). Not open to a chat's token |
| POST | `/work-items/:itemId/issues/:key/sync` | One more write to the tracker for the item's column, never retried; the result is on the issue's `syncState`. Not open to a chat's token |
| GET | `/change-requests/:id` | One change request by the row id of a work item's or an orchestration's: kind, owner, host, `ref`, phase, CI rollup and the fix state |
| GET | `/change-requests/:id/checks` | The checks of the head commit (state, allowed failure, required, rerunnable, has a log), cached 30 s; `?refresh=1` reads the host now; `limitedUntil` while rate-limited |
| GET | `/change-requests/:id/checks/:checkId/log` | The tail of one check's log, cleaned and redacted, with its annotations; `noOutputYet` for a job that has printed nothing; `409 log-unavailable` for a check with no log |
| POST | `/change-requests/:id/checks/rerun` | Run the failed jobs, one job or everything again (`{ scope: 'failed' \| 'check' \| 'all', checkId? }`), then read the list again. Not open to a chat's token |
| POST | `/change-requests/:id/checks/cancel` | Cancel what is running, then read the list again. Not open to a chat's token |
| POST | `/change-requests/:id/checks/:checkId/run` | Play a GitLab manual job, then read the list again. Not open to a chat's token |
| POST | `/change-requests/:id/checks/fix` | Fix the failing checks: the item's Developer (or a chat in an orchestration's integration worktree) gets each failure's log tail → `{ started, prompt, worktree, pullRequest }`; `409` with a `code` when nothing can be fixed now. Not open to a chat's token |
| POST | `/change-requests/:id/push-fix` | Push a finished fix that waits for the person (a plain push, never forced); a failure keeps it waiting for a retry. Not open to a chat's token |
| GET | `/change-requests/:id/threads` | Review threads of the head commit with their comments, cached 30 s (`?refresh=1` reads the host now); outdated and resolved ones are marked |
| GET | `/change-requests/:id/review-drafts` | The person's draft review: notes on lines or general, kept as rows |
| POST | `/change-requests/:id/review-drafts` | Add a note (`path`, `side`, `line`, `startLine`, `body`, `suggestion`) → `201`. Not open to a chat's token |
| PUT | `/change-requests/:id/review-drafts/:draftId` | Change a note. Not open to a chat's token |
| DELETE | `/change-requests/:id/review-drafts/:draftId` | Delete a note. Not open to a chat's token |
| GET | `/change-requests/:id/review-posts` | The attempts to post a review, newest first, and what a partly posted one still has saved on the host, so a stopped review is known after a reload |
| POST | `/change-requests/:id/reviews` | Post the drafts as one review (`{ event: 'comment' \| 'approve', body, headSha? }`; approve is GitLab only; `headSha` is the head the person looked at, refused with `head-moved` when it moved); `409` with a `code`, and a `postId` for `review-partly-posted`. Not open to a chat's token |
| POST | `/change-requests/:id/reviews/:postId/publish-saved` | GitLab: publish the notes a partly posted review saved. Not open to a chat's token |
| POST | `/change-requests/:id/reviews/:postId/discard-saved` | GitLab: discard them (only the notes Claudio saved). Not open to a chat's token |
| POST | `/change-requests/:id/threads/:threadId/reply` | Reply to a thread (`{ body }`) → the thread as the host has it. Not open to a chat's token |
| POST | `/change-requests/:id/threads/:threadId/resolve` | Resolve a thread (idempotent). Not open to a chat's token |
| POST | `/change-requests/:id/threads/:threadId/unresolve` | Reopen a thread (idempotent). Not open to a chat's token |
| GET | `/change-requests/:id/approval` | Whether the viewer approved, approvals left, who approved; `canApprove` and `canRevoke` are GitLab only |
| POST | `/change-requests/:id/approval` | GitLab: approve on the head you looked at (`{ sha }`); `409 head-moved` if it moved. Not open to a chat's token |
| DELETE | `/change-requests/:id/approval` | GitLab: revoke the approval. Not open to a chat's token |
| GET | `/change-requests/:id/reviewers` | The requested reviewers, the review decision and the unresolved count |
| POST | `/change-requests/:id/reviewers` | Request reviewers (`{ add, remove? }`), then read back what the host says. Not open to a chat's token |
| POST | `/change-requests/:id/address` | Address review threads with an agent (`{ threadIds }`, all unresolved when empty) on the fix path of the checks; nothing is replied or resolved by Claudio → `{ started, prompt, worktree, pullRequest }`. Not open to a chat's token |
| GET | `/change-requests/:id/merge` | The merge state: allowed methods and the default, the branch box's default, `canMerge`, the first blocker and the others (code, the host's words, one action), the auto-merge state, `waitingForPipeline`, `autoMergeOff` (Claudio turned auto-merge off for a push or an update, until it is armed again), `canRebaseOnHost` with `rebaseOnHostWhy` and `headSha`; `?refresh=1` reads the host now |
| POST | `/change-requests/:id/merge` | Merge (`{ method, expectedHead, deleteBranch, subject?, body? }`) on the head the person saw → `{ state, merged, branchDeleted }`; `409 head-moved` merges nothing. The person's click: not open to a chat's token |
| POST | `/change-requests/:id/auto-merge` | Arm the host's auto-merge (`{ method, expectedHead }`) → the merge state. Not open to a chat's token |
| DELETE | `/change-requests/:id/auto-merge` | Turn auto-merge off, confirmed by a re-read → the merge state. Not open to a chat's token |
| POST | `/change-requests/:id/update-branch` | Update the branch from its base (Claudio's merge, or the host's rebase on a GitLab `ff` project) → `{ state, conflicts, via }`; the host's rebase is offered only for a clean checkout with nothing unpushed, and a rebase that conflicts falls back to Claudio's merge; `409 conflicts` names the paths and pushes nothing; `409 busy` while a chat or a run works in the checkout. Not open to a chat's token |
| POST | `/change-requests/:id/ready` | Mark ready for review or back to a draft (`{ ready }`) → the merge state. Not open to a chat's token |
| GET | `/projects/:id/code-host` | Whether the project can open pull and merge requests (the readiness, with its reason and remedy) and its parsed `origin`; `404` for an unknown project |

## Webhooks

Where GitHub and GitLab deliver for a hook Claudio registered (tag `Webhooks`). Unauthenticated by design and signature-checked: GitHub's `X-Hub-Signature-256`, or GitLab's `X-Gitlab-Token` plus its `webhook-signature` when it carries one, is verified over the raw body, in constant time, before anything is parsed. A delivery never changes a change request; it only moves the next read of the ones it names to now.

| Method | Route | Description |
| --- | --- | --- |
| POST | `/webhooks/github/:registrationId` | A GitHub delivery. `204` at once (a replayed delivery id or signed body too); `401` with no detail for an unknown registration or a bad signature; `429` past 60 verified deliveries a minute; `413` over 5 MiB |
| POST | `/webhooks/gitlab/:registrationId` | A GitLab delivery, checked by `X-Gitlab-Token` and, when present, `webhook-signature`; answers as above |
| GET | `/projects/:id/webhooks` | A project's registrations plus `available`, the `reason` when not (`no-public-url`; `no-remote`), the `publicUrl`, the `events` and `canRedeliver` (always `false`). The secret is never returned |
| POST | `/projects/:id/webhooks` | Register the repository's hook, on GitHub or GitLab (adopts an Claudio hook already there, never touches another) → `201` with the registration; `409` `no-public-url`, `no-remote`, `already-registered`; `403 hook-no-permission`; `502 hook-unreachable`. Not open to a chat's token |
| POST | `/projects/:id/webhooks/:registrationId/test` | Ping the hook (GitLab: a push test) and read the host's answer back → the registration; `502` when the host did not report an answered delivery. Not open to a chat's token |
| DELETE | `/projects/:id/webhooks/:registrationId` | Delete the hook on the host and its secret here → the registration, now `removed`. Not open to a chat's token |
| GET | `/projects/:id/docs` | The project's Claude Docs registry: id, link, title, `createdBy`, `status` (`unread`, `ok`, `unavailable`), `checkedAt`. Starts no session |
| POST | `/projects/:id/docs` | `{ url }` or `{ create: { title, body } }` → `201` with the entry; one confined `claude` session with the Docs connector opens or creates it. `409` when the connector is missing or not connected, or the document is already there. Not open to a chat's token |
| POST | `/projects/:id/docs/refresh` | Read every title again; one that no longer resolves is marked `unavailable`, not dropped. Not open to a chat's token |
| DELETE | `/projects/:id/docs/:docId` | Drop the entry (the document on claude.ai is never touched) → `204`. Not open to a chat's token |
| POST | `/projects/:id/docs/:docId/ask` | Open a chat in the project about the document → `201` with the chat. Not open to a chat's token |

## Evals

Instruction-compliance evals (Team module): a committed file in the project's
`.claude/claudio-evals/<name>.json` holds prompts and deterministic expectations about the tool calls,
the final text and the resulting files, and a run measures an agent file, skill, rule or `CLAUDE.md`
in up to three variants (`pinned` at a commit, `current` on disk, `proposed` as sent). Only a
person's click starts a run, and the start must repeat the cost ceiling the estimate showed
(`confirmMaxCostUsd`). A chat's token may read and cancel but is refused (403) on writing, consent,
starting, resuming, re-judging, drafting cases and deleting; Phase 2 answers 409 `evals-phase2-off` until `evalsPhase2` is on in the app settings; read-only mode refuses every write (405). Errors carry `code`.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/projects/:id/evals` | The eval files, each with its parse problems and the newest run of that eval. 404 project; 409 `team-off` |
| GET | `/projects/:id/evals/:name` | One file: definition, problems, SHA and whether this content has the person's consent. 400 name; 404 |
| PUT | `/projects/:id/evals/:name` | `{ definition, ifMatch }` — write the file after a strict parse; `ifMatch` is the SHA that was read (`null` for a new file). 400 with the field paths; 409 `changed-on-disk`; 413 over 256 KiB |
| DELETE | `/projects/:id/evals/:name` | Remove the file and its consent; the run history stays. 404; 409 `eval-running` |
| POST | `/projects/:id/evals/:name/estimate` | `EvalRunRequest` → `EvalEstimate` (samples, ceiling, typical cost, commands to consent to, warnings). Starts nothing. With the `ref` variant, `ref` names the branch, tag or SHA it runs on (400 `ref-required`, `ref-invalid`; 422 `ref-missing`). 422 `pin-missing`, `target-missing`, `not-git`, `no-commit`, `lanes-root-contaminated`, `user-scope-proposal` |
| POST | `/projects/:id/evals/:name/consent` | `{ sha }` — record consent for that content. 409 `changed-on-disk` when the SHA is not the file's now |
| POST | `/projects/:id/evals/:name/runs` | `EvalRunRequest` — start a run (201). 409 `eval-running`, `cost-not-confirmed`; 412 `consent-needed`; 422 as in estimate |
| GET | `/projects/:id/eval-head` | The checkout's repository state `{ git, sha, subject, uncommitted }`, for "Pin to HEAD" and the "Not committed" mark. 404 |
| GET | `/projects/:id/eval-runs` | History, newest first: `?eval=&before=&limit=` (≤ 50) → `{ runs, next }`. 404 |
| GET | `/eval-runs/:runId` | A run with its variants, samples and checks (calls left out). 404 |
| GET | `/eval-runs/:runId/samples/:sampleId` | A sample with its calls, checks and final text. 404 |
| GET | `/eval-runs/:runId/compare?base=&other=` | `EvalComparison` of two variants of the run (`current` and `proposed` by default), with `measurement`: success, cost, steps, turns and hook fires of both, "no measurable difference" under the noise ([evals.md](evals.md#measuring-a-harness)). 400 when a variant is not in the run; 404 |
| POST | `/eval-runs/:runId/cancel` | Cancel a live run; idempotent. 404 |
| POST | `/eval-runs/:runId/resume` | `{ confirmMaxCostUsd }` — re-queue the unscored samples of an `interrupted` or `capped` run under a new ceiling (spent plus what is left). 409 `not-resumable`, `cost-not-confirmed`, `eval-running`; 412 `consent-needed` |
| GET | `/eval-runs/:runId/gate` | Phase 2: the promotion gate of a run with `current` and `proposed` (`EvalGate`: `promotable`, `regressed` or `incomplete`). 404; 409 `evals-phase2-off` |
| POST | `/eval-runs/:runId/rejudge` | Phase 2: judge again the `unjudged` samples from their stored calls, without re-running them → `{ rejudged, unjudged }`. 409 `eval-running`, `evals-phase2-off` |
| POST | `/eval-runs/:runId/accept-judge` | Phase 2: `{ caseId, idx }` — accept a judge that disagreed with its calibration examples → the recomputed `EvalGate`. 400; 404; 409 `evals-phase2-off` |
| POST | `/projects/:id/evals/:name/draft-cases` | Phase 2: start an assistant run (`kind: evals`) that proposes up to five cases; `{ model?, effort? }` → `AssistantRun`. 404; 409 `evals-phase2-off`, `spend-cap` |
| DELETE | `/eval-runs/:runId` | Remove an ended run's rows. 404; 409 while it is live |
| GET | `/eval-runs/:runId/export?format=json\|markdown\|harness-report` | Download the run (`content-disposition: attachment`); accepts `?token=`. `harness-report` is the `report.json` a harness library commits (`EvalHarnessReport`), from a run with `pinned` and `ref`. 400 format, or a harness report of a run without both; 404 |

## Harnesses

Versioned packages, per stack, that write instructions, agents, skills, hooks, quality checks, CI
and a starter into a repository ([harnesses.md](harnesses.md)). The engine is `@yeyo11/harnessed`;
nothing is written into the person's checkout: an operation is planned in a worktree of `HEAD`,
shown as diffs with every executable item and its hash, and written only once each item is accepted
at the hash shown, as one commit on a new `harnessed/…` branch. Every write is refused to a chat's
token (403), because what a harness writes runs in every later session of that repository. Errors
carry `code`; 503 `engine-unavailable` while the engine cannot be loaded.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/harness-libraries` | The configured libraries (`harness-libraries.json`); the public library alone when there is none |
| PUT | `/harness-libraries` | `{ libraries: [{ url, waitDays? }] }` — replace the list. A new URL is fetched to learn its namespace. 400 `invalid` (a dash or `ext::` address, a URL twice, two libraries with one namespace, `public` claimed by another, `waitDays` outside 0-365); 502 `library-unreachable` |
| GET | `/harnesses?stack=&q=` | Every library's harnesses with their versions (`offered`, `waiting`, `revoked`); a library that cannot be read is listed with its `error` |
| GET | `/harnesses/:library/:name?version=` | One harness: description, parameters, checks, `permissions.json`, starter, README, eval report and the `npx` command. 404 |
| GET | `/harnesses/detect?path=` | `RepositoryHarnesses`: what `/projects/:id/harnesses` reads, for an absolute directory that is not a project yet (the wizard's import). `git: false` for a path that does not exist, is not a directory or is no repository. 400 `invalid` for a missing or relative `path` |
| GET | `/projects/:id/harnesses` | The lock's applications with the state of every claim, updates and revocations, and detection per workspace target. `git: false` outside a repository. 404 |
| POST | `/projects/:id/harnesses/plan` | `HarnessPlanRequest` → `HarnessPlan` (files with mode and diff, executable items with hash and `why`, what `declined` ids leave out, decisions, conflicts, `planHash`), held for an hour. 400 `invalid`; 409 `not-git`, `no-commit`, `refused` |
| POST | `/projects/:id/harnesses/execute` | `{ planHash, consents, resolutions?, declined? }` → the branch, its commit and diff stat; what was declined is left out. Consents are recorded as rows first. 400 `invalid` (an item both accepted and declined); 409 `plan-unknown`, `plan-changed`, `consent-missing` (an item with no answer), `busy` |
| POST | `/projects/new-from-starter` | `{ harness, version?, path, params?, consents?, planHash? }` → `stage: create` (accept the command), `review` (the command ran; accept the apply plan) or `done` (applied, first commit). 409 `refused` for a path that is not empty |

## Decisions

The decision engine: a decision point puts typed questions to a provider (the Claude CLI, or TypeSafe's Jev with its own key) and runs today's behaviour whenever the answer is missing or below its threshold. Every point is off by default. A point sends nothing until the owner consents to it after previewing its state, and consent names the providers it covers. A chat's token gets `403` on the settings, credentials and consent routes. `lesson.mine` gates the lesson miner ([docs/lessons.md](lessons.md)); it ships `off` like every other point.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/decisions/settings` | The global settings from `decisions.json`, with the promotion gate's numbers (`gate`) and each point's suggestion `floor`, `demoted` and `promotion`; the Jev key is never returned, only `keySet` and `keyHint`. `supervisor.autoSignals` lists the signal kinds the Supervisor may send a hint for on its own under Active (empty by default: it proposes and a person sends) |
| PUT | `/decisions/settings` | Replace them whole, validated; a `cli` without `supervisorMaxCostUsd` keeps the stored one, a body without `gate` the stored gate. Consent, `demoted` and `promotion` are kept as they were. The promotion gate: newly activating an act point (or a suggest point that starts a run) without standing `proven` is refused with 409 `decision-unproven`, and more than one unproven point at once with 409 `decision-bulk-activation`, each with the evidence it lacks; another suggest point is activated with a warning in `warnings`. Points already active stay as they are. Not open to a chat's token. A body without `supervisor` keeps the stored `autoSignals` (each must be a health signal kind) |
| PUT | `/decisions/credentials` | `{ key }` — save the Jev key (mode 600); the answer carries the general privacy notice. Not open to a chat's token |
| DELETE | `/decisions/credentials` | Remove the key; points on `jev` fall back to off-behaviour. Not open to a chat's token |
| POST | `/decisions/test` | `{ provider }` — one small fixed question: `{ ok, latencyMs, model, reason }`. Nothing is recorded |
| GET | `/decisions/points` | The catalogue with the settings in force, optionally for `?projectId=`, and per point its `standing` (`unproven`, `proven`, `failing`) and `decidedBy` (`live`, `replay` or null: live evidence decides once it has the gate's cases, a replay only before that, and one counts only for the provider the point runs on and, for Jev, its pinned model), `evidencePossible` (false when no outcome the app observes is ever `direct` for the point, so only a person's useful or not useful proves it), the gate's numbers in force, the live and replay readings, `demoted`, and in `effective` the suggestion `floor` and `limitedBy` (`cli`, `no-consent`, `unproven`, `failing`, `demoted`) |
| GET | `/decisions/points/:point/preview` | The exact state of the point's last request, or the fields it may carry, built locally and not sent |
| PUT | `/decisions/points/:point/consent` | `{ granted, stateVersion, providers }` — grant or withdraw consent for what was previewed (`409` when the state changed since). Not open to a chat's token |
| GET | `/decisions` | History, newest first, filtered by `point`, `projectId`, `subjectKind`, `subjectId`, `visible`, `provider`, `mode`, `status`, `since`, `until` and paged with `cursor` and `limit` |
| DELETE | `/decisions` | Delete the rows matching the same filter (every row when none) |
| GET | `/decisions/stats` | Per-point metrics over `?days=` (30) or `?since=`: outcomes split into `direct` and `proxy`, runs saved, caused and net, the answers against the code rule, and `evidence` (precision of the acting answer with its 90 % lower bound, the code rule's, calibration buckets, act rate) from `direct` outcomes only; totals for Jev cost and runs (`claudeRunsSaved` is a deprecated alias of `runsSaved`) |
| GET | `/decisions/:id` | One decision: state, questions, answers with probabilities, provider and outcome |
| POST | `/decisions/:id/feedback` | `{ feedback: "useful" \| "not_useful" }` — the person's word on it. It counts as a direct outcome for the promotion gate, so it is not open to a chat's token (`403`) |
| POST | `/decisions/:id/palette-action` | `{ commandId: string \| null }` — what the palette did with a `palette.intent` proposal: the row records `proposed`, `other` or `dismissed`; the first report wins. `404` unknown id, `400` another point's row or a malformed `commandId`. Not open to a chat's token |
| POST | `/decisions/notification-opened` | `{ key }` — the app was opened from the push with that key; sets `openedAt` on the newest `notification.urgency` row: `{ decisionId }`, null when none matches. Not open to a chat's token |
| DELETE | `/decisions/:id` | Delete one row |
| GET | `/decisions/labels` | The golden set, oldest first, optionally of `?point=`: stored states with their questions and whether the answer that acts was right, from a `direct` outcome or a person; kept past `historyDays` |
| POST | `/decisions/labels` | `{ decisionId, positive, note? }` — a person labels a history row, replacing an earlier label of it. `404` unknown row. Not open to a chat's token |
| DELETE | `/decisions/labels/:id` | Delete a label. Not open to a chat's token |
| POST | `/decisions/labels/import` | `{ labels: [{ point, state, questions, positive, note? }] }` — a set built outside, up to 500, validated whole; states are redacted on the way in: `{ imported }`. Not open to a chat's token |
| POST | `/decisions/labels/outcomes` | `{ point, days? }` — labels each answered row of the last `days` (30) whose outcome is `direct`; a person's label of the row is kept: `{ saved, keptPerson, unreadable }`. Not open to a chat's token |
| POST | `/decisions/replays` | `{ point, provider?, questions?, limit?, concurrency?, note? }` — puts the newest labelled states (100) to a provider again, under the point's questions or reworded ones, in the background. Needs the point's consent for that provider and state version (`409` otherwise); one per point at a time; ends after 30 minutes or 1 US$; writes no `decisions` row: `{ point, provider, cases, questionsHash }`. Not open to a chat's token |
| GET | `/decisions/replays` | The stored results, newest first, optionally of `?point=`: score against the labels, confusion table, unavailable count, `fallbackCases` (cases asked the label's own questions because their state could not rebuild the point's: such a run never counts for the gate), cost, consent; with `running` and `failed` |
| POST | `/decisions/palette` | `{ query, commands: [{ id, title }] }` — the `palette.intent` point: `{ commandId, confidence, decisionId }`, with `commandId` null when the point is off, unavailable or unsure |

## Push

Web Push over VAPID, signed and sent by this server: a chat that stops for a permission prompt reaches a phone whose app is closed. The keypair is made on first use and kept as `push.json` in the data directory (mode 600); the private half never leaves the server, and there is no third-party push account. What is worth a notification is decided by the same function the browser runs on the same event, so the in-page toast and the notification on a lock screen cannot disagree.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/push/key` | The VAPID public key to subscribe with, and whether push is configured at all |
| GET | `/push/subscriptions` | The registered installs. Endpoints are truncated: a full push endpoint URL is a capability to notify that install |
| POST | `/push/subscriptions` | Register or refresh one — body is the browser's `PushSubscription` JSON plus `kinds` (every kind when omitted), a `level` (`all`, `important`, `urgent` or `silent`; `important` when omitted), `skipWhileOpen` (default true; kept as it is when a re-registration omits it) and a `label` for the list. An endpoint already registered is refreshed, keeping its `createdAt`. The endpoint must be a public https host: an address of this machine or its network, `localhost` or a single-label name is `400`, and every address it resolves to is checked again when a push is sent |
| DELETE | `/push/subscriptions` | Unregister by `endpoint` (what a browser turning the switch off knows) or by `id` (what the list shows) |
| POST | `/push/presence` | `{ endpoint, present? }` — this install's page is open and in front (`present: false` when it leaves): while the mark is fresh (30 s, in memory) no push goes to it if its `skipWhileOpen` is on → `{ marked }`, false for an unknown endpoint. Not open to a chat's token |
| POST | `/push/test` | Send one test notification to an install by `endpoint` or `id`, or to every registered one. An endpoint the push service reports as gone (404/410) is deleted |

## Terminal

The person's own shell, in a project's directory or a chat's worktree. Off until it is turned on, and never for an agent: a chat's token is refused on every route below, reads included, and so is a request from a chat's process. With authentication off it opens only from this machine; from another device it needs the owner's token and, by default, the tunnel. Read-only mode refuses all of it. What is typed and printed is never recorded.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/terminal` | `{ enabled, available, reason, settings, sources, peerCheck, running }`; `reason` is one of `off`, `disabled-by-env`, `pty-missing`, `host-failed`, `needs-auth`, `remote-off`, `needs-tunnel`, `from-agent`. Answers while the feature is off. `405` in read-only mode, `403` to a chat's token |
| PUT | `/terminal/settings` | `{ enabled?, remote?, maxTerminals?, idleMinutes?, scrollbackLines?, replayLines?, shell?, loginShell? }`; turning it off closes every terminal. Emits `terminal.changed` |
| GET | `/terminal/history?limit=&offset=` | Sessions and the attempts that were refused, newest first: who, from where, when and how many bytes, never content |
| GET | `/terminals?project=&chat=` | The open terminals and those that ended in the last hour |
| POST | `/terminals` | `{ projectId, worktree? }`, `{ chatId }` or `{ workspace: true }` (the configured workspace, with no project), optional `cols` and `rows`: ids in, directory out. A chat outside any project opens in its own directory, confined to the workspace. `409 terminal.limit`, `400 terminal.no-project` (the chat's project is gone), `400 terminal.bad-cwd` (outside its project or the workspace). Emits `terminal.changed` |
| GET | `/terminals/:id` | One terminal |
| POST | `/terminals/:id/ticket` | `{ ticket, expiresAt }`: valid 30 seconds, one use, bound to the terminal and the `Origin` that asked |
| GET | `/terminals/:id/socket?ticket=` | The stream, as a WebSocket: binary frames carry the bytes, text frames the JSON control messages (`TerminalClientFrame`, `TerminalServerFrame`). The `Origin` must be the page's own |
| DELETE | `/terminals/:id` | Closes it: SIGHUP, SIGTERM, then SIGKILL after 3 seconds. Emits `terminal.changed` |

## Chats

A chat is one Claude Code conversation, and its id is the session id: however many times it is
resumed, and whoever started it, it is one chat. Each time Claudio has a `claude -p` process working
on it, that is an **execution** of the chat, with its own outcome, cost and turns. `state` says what
is happening (`working`, `waiting` for a person, `idle`) and `control` what can be done with the chat
now: `interactive` (Claudio has a live execution), `resumable` (nothing holds it), or `readOnly` with
the reason and the way forward (`fork`, or `hint` for a task an orchestration is still running).

**Health.** Every chat with a process of Claudio's, and every running orchestration task, carries a
`health` of `ok`, `warn` or `bad` (the UI words them ok, slow, stuck and looping) with the signals
behind it, each with a one-line reason and a suggested hint text. The signals are a `hung-command`
(a command past its usual time), a `repeat-stall` (the same kind of command hanging or failing again),
`no-progress` (busy with no commit or change), a `loop`, a `weakened-test` (an existing test edited
until it asserts less), `silence`, a `budget` close to its limit, and facts such as a failed last
execution or a nearly full context. "Longer than usual" is measured against the last runs of that
kind of command on this machine (`pnpm e2e`, `cargo test`…), with a fixed 3 minutes until there are
five; the rules prefer silence to a false alarm, so a changed expected value or a deleted test is not
"bent to pass". A change of health is a `health.changed` event and a notification. Every reason and
hint also carries a stable `reasonCode` / `hintCode` and the figures it was built from (`params`), so
a client can say the same sentence in another language instead of showing the server's English. To
step in without ending the turn, `POST /chats/:id/commands/:toolUseId/cancel` kills that one
command's process tree (found under the CLI's pid, never by matching a command line; Linux only),
and `POST /chats/:id/hint` sends a message the worker reads at its next step. With the supervisor
(the `supervisor.intervene` point) not off, a worker that turns `bad` also gets a proposed hint on `health.proposal`, to send, edit or
dismiss.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/chats?project=&loose=1&origin=&workers=0&state=&assistant=1&limit=&after=` | Chats, newest activity first, a page at a time: 200 unless `limit` says otherwise (1000 at most); `after` is the `<updatedAt>~<id>` of the previous page's last chat, which the `x-next-cursor` header also carries while there are more, and `x-total-count` says how many the filter matches. Workers of an orchestration and housekeeping chats are left out unless `origin` (comma-separated: `claudio`, `external`, `orchestration`, `internal`) asks for them; `workers=0` keeps an orchestration's synthesis but not its workers; `loose=1` lists those under no project; `assistant=1` keeps only the Claudio assistant's chats |
| GET | `/usage?from=&to=` | What the chats spent, per day, per project and per orchestration (`from`/`to` are days, `YYYY-MM-DD`, inclusive). Tokens come from the transcripts, per model; the cost is what the CLI reported, so it is `null` for chats started from a terminal and `chatsWithoutCost` says how many a total leaves out |
| GET | `/usage/series?bucket=&from=&to=` | Cost and tokens over time: one point per `day` (default) or `week` (Monday-based) of the range, empty ones included so a chart has no gaps. `costUsd` is the CLI's figure and `null` where none was reported; at most 1000 points |
| GET | `/usage/breakdown?from=&to=` | The same range cut by project and by model, most spent first. The cost per model is the CLI's own `modelUsage[model].costUSD`; nothing is priced from token counts |
| GET | `/spend` | Today's spend against the daily cap (`SpendState`): spent, cap, `share`, `level` (`off`, `ok`, `warn` from 60 %, `bad` from 75 %, `exhausted`), `blocked`, when it resets, results without a cost, the breakdowns by purpose and account kind, and what waits. Only the cost the CLI reports is summed. A chat's token may read it |
| POST | `/chats` | Start a chat. Body: `NewChatRequest` (`prompt` required; `cwd`, `model`, `permissionMode`, `effort`, `appendSystemPrompt`, `allowedTools`, `disallowedTools`, `toolPreset`, `mcp`, `jsonSchema`, `maxBudgetUsd`, `worktree`, `permissionPrompts`, `account`, `attachments`). `toolPreset` (an id from `GET /config/tool-presets`) becomes `--allowedTools` / `--disallowedTools`, and an explicit list wins over the preset's; `mcp: { servers: [...] }` starts the chat with only those servers (`--mcp-config` with `--strict-mcp-config`), an empty list with none. Naming neither tools nor a preset takes the default preset from `GET /config/tool-presets`, and `toolPreset: null` opts out into the CLI's own defaults. `workspaceId` (a workspace from `POST /workspaces`, instead of a `cwd`) makes it a confined API chat, as every chat is in the headless profile: `--restricted`, `--tools=` the declared rules only (a preset's when one is named, none otherwise), no settings file, no MCP server, `dontAsk`, no token for this API, the `declared-tools` guard, and `maxBudgetUsd` defaulting to `CLAUDIO_CHAT_BUDGET_USD`; its policy is fixed and shown as `policy` on the chat. Another `permissionMode`, `mcp`, `claudioMcp`, a bare `Bash` or `Bash(*)`, or a write tool in a workspace is a `400`. A `cwd` that does not exist is `400` with `code: cwd-missing` (it is never created), and a `cwd` that is, holds or sits inside a workspace folder is a `400` in headless (in the full profile only the workspaces root and what is inside it); an unknown workspace is `404 workspace-not-found`, an expired one `410 workspace-expired`. `agent` (a name from `GET /projects/:id/agents` for the chat's folder: a user, project or plugin agent) starts the chat as `claude --agent <name>`; an unknown name is `400` with `code: agent-unknown` and the valid names in `error`. The chat keeps the app's permission mode, tool approvals and MCP servers whatever the agent's frontmatter says: a user or project agent runs from a definition Claudio rewrites with its prompt, model and `tools`/`disallowedTools` only ([plans/start-chat-agent.md](plans/start-chat-agent.md)). A chat's token may send only `prompt`, `attachments`, `cwd`, `model`, `name`, `projectId` and `agent`; any other field is `403 chat-forbidden-field` naming it. A `model` the provider does not list (an option's value, the id it resolves to, either with `[1m]`, or `default`) is `400` with `code: model-unknown`, before anything starts. An `account` the rule of the chat's project does not allow is `409` with `code: account-not-allowed` (the same for resume and fork) |
| GET | `/chats/:id` | The chat with its branches, environment (what its own last process loaded, `source: chat`; the folder's last chat's, `source: folder`, for a chat none of whose processes started here) and `health` (`ok`, `warn` or `bad`, each signal with a one-line reason: a command running past 3 min, a working chat silent for 3 min, and facts of the chat such as a failed last execution, a full context or a failed branch), `tools` (the preset and MCP servers it was started with, `null` for a chat Claudio did not configure), and a window of its transcript: the newest 200 entries, or `?limit=` of them, with `from` and `total`; `?before=` the `from` of a page reads the one before it (`?sidechains=1` adds subagent messages) |
| GET | `/chats/:id/search?q=&sidechains=1` | Search the whole transcript, pages not loaded included: the matching entries' indices (the space of `from`/`total`) with a snippet each, case-insensitive; at most 500, the newest, with `truncated` |
| GET | `/chats/:id/changes` | What the chat changed on disk: for one in a git worktree its `summary` (branch, base, commits, files with `+/−`, uncommitted files, and `working`: every file that differs from the base in the working tree), and for any chat the `touched` files of its `Write`/`Edit`/`NotebookEdit` calls, read from the transcript. `?commit=<sha>` narrows the files to one commit of the branch (400 for any other), `?uncommitted=1` to the working tree against `HEAD` |
| GET | `/chats/:id/changes/diff?path=` | The unified diff of one file of a chat in a worktree against its base, uncommitted work included. `?context=` sets the unchanged lines around each change (0–500, or `full` for the whole file; `full: true` says it was honoured, never past 20 000 lines), and `?commit=`/`?uncommitted=1` scope it as the summary does |
| GET | `/chats/:id/changes/steps` | Every successful `Edit`, `MultiEdit`, `Write` and `NotebookEdit` of the chat's main transcript, oldest first, each with its unified patch, its `+/−`, the sentence Claude wrote before it (`intent`) and the transcript entry that holds it (`entryIndex`); a call still waiting for its result is the last step, `pending`, while the chat runs |
| GET | `/chats/:id/checklist` | The chat's own plan, from its `TaskCreate`/`TaskUpdate`/`TodoWrite` calls: `{ items[{ text, status }], updatedAt }` |
| GET | `/chats/:id/export?format=markdown\|json` | Download the whole transcript. `markdown` (default) is for reading: cost and models in a header, turns, each tool call folded with its result, subagents left out. `json` is every event, subagents included, nothing cut |
| GET | `/chats/:id/stream?since=SEQ` | Server-Sent Events, one `RunEvent` per message (honours `Last-Event-ID`). Includes ephemeral `partial` events with the text generated so far (token streaming); they are never replayed |
| POST | `/chats/:id/resume` | Body: `ResumeChatRequest` (`prompt`, same options as a new chat). Adds an execution to the same chat, which keeps its id. Decided on the server at this moment from the CLI's own session list and the process table: a chat born in a terminal that nothing holds is adopted and stays `external`; one a terminal holds, or that belongs to an orchestration, is refused with `409` and the reason. A resume that names no `mcp` writes the `--mcp-config` file again from the current definition of the same servers, so an edited URL or a rotated token is picked up. A confined API chat (`policy` set) is not resumed here (`409`); a `cwd` that is gone since is `400 cwd-missing`. A `model` the chat's provider does not list is `400` with `code: model-unknown`, before a process starts, as for a new chat. A chat's token may send only `prompt`, `attachments` and `model` (`403 chat-forbidden-field` otherwise) |
| POST | `/chats/:id/fork` | Body: `ForkChatRequest`. Continues in a copy: a new chat with the same history that records `derivedFrom` and leaves the original untouched. Allowed on any chat. The copy inherits the source's preset, tools and MCP servers unless the request picks others, so it cannot quietly gain what the source was denied. A `model` the source's provider does not list is `400` with `code: model-unknown`, before anything starts. A chat's token may send only `prompt`, `attachments` and `model` (`403 chat-forbidden-field` otherwise) |
| POST | `/chats/:id/account` | A person moves a chat to another account (`{accountId}` → `{chat, pending}`): at once when idle, after the turn when working; the current account cancels a pending switch. `404` unknown chat or account, `409` with `code` (`disabled`, `sign-in-expired`, `signed-out`, `exhausted`, `model-unavailable`, `same-account`, `not-allowed` for an account its project's rule does not list). `once: true` takes such an account for one turn instead, and the rule moves the chat back when it ends (reason `rule`). Not open to a chat's token |
| POST | `/chats/:id/wait` | A person chooses to wait for the reset: opens a wait (`ProviderMove`), `409` when the chat is not at a limit or is waiting already. Not open to a chat's token |
| POST | `/chats/:id/messages` | `{ text, attachments?, id? }` — another turn for a chat with a live execution (`409` otherwise: resume it). `attachments` are upload ids from `POST /uploads`; `id` is a UUID the client chooses, so a retry is written once. Answers the chat with `message`: its id and how it was taken (`written` into the running turn, `started`, `held` for the next process). The stream says when the agent takes it or when it is lost (`delivery` events), and the chat lists what still waits (`pending`). A text that starts with `/compact` is a compaction while the chat is idle, and refused to a chat's token (`403 chat-forbidden`) |
| POST | `/chats/:id/stop` | Stop what is working on it: the execution Claudio runs, or a background session the CLI holds (`claude stop`). The conversation is kept |
| POST | `/chats/:id/interrupt` | End the turn in progress and keep the process, which reads what waits for it; every foreground call of the turn (a subagent it waits on, a command) ends with it. `{ messageId? }` is "Send now": `409` once the agent has read that message, and nothing is interrupted. A message the agent's receipt no longer lists as queued is settled `undelivered` (`not-read`) |
| DELETE | `/chats/:id/messages/:messageId` | Withdraw a message the agent has not read (`cancel_async_message`, or dropped here while it waits for the next process): the stream says `undelivered` with `reason: cancelled`. `409 taken` once the agent has taken it, `404` for an id the chat was never sent. Not open to a chat's token |
| POST | `/chats/:id/hint` | `{ text }` — a nudge for a chat whose process is up, delivered as its next user message after any message sent before it; the signals of `health` carry a suggested text. The Supervisor's own hints are framed as automatic and listed with `source: supervisor` |
| POST | `/chats/:id/subagents/:agentId/messages` | `{ text }` → `{ id, state }` — the person's words straight to one subagent, carried by the chat's `claudio-bridge` mod; the lead does not see them ([agent-messages](agent-messages.md)). Listed in `pending` with `to: { agentId }`; the stream's `delivery` events carry the same `to`. `404` unknown subagent, `409` chat not live, `409 agent-stopped`. `{ text, via: 'lead' }` hands them to the lead instead, framed as a message it must pass on with `SendMessage` (the way left when the bridge cannot carry them; the lead sees them, and its transcript shows a system row "You → <subagent> · through the lead"); not refused for a run without the bridge. A chat's token may not write to its own chat's subagents (`403 chat-not-self`) |
| DELETE | `/chats/:id/subagents/:agentId/messages/:messageId` | Withdraw a message to a subagent the bridge has not taken (`undelivered`, `reason: cancelled`), or dismiss a lost one. `409 taken` once taken. Not open to a chat's token |
| GET | `/chats/:id/bridge/next?wait=` | The bridge mod's long poll, `wait` ≤ 25 s: `{ messages: [{ id, agentId, text }] }`, marked taken. Only the chat's own token, from this machine (`403 bridge.own-chat-only`) |
| POST | `/chats/:id/bridge/:messageId` | `{ isDelivered, reason? }` → `204`: what `$.session.send` answered. Ignored for a message not taken from this chat. Only the chat's own token, from this machine |
| POST | `/chats/:id/commands/:toolUseId/cancel` | Kill one shell command's process tree without ending the turn: the worker gets a failed result for that call and carries on. Optional `{ reason }`; Linux only |
| POST | `/chats/:id/scheduled/:jobId/cancel` | Cancel a turn the chat's agent scheduled (`scheduled[]`: a `CronCreate` job id, or `wakeup`). The agent is sent a message to call `CronDelete` (or `ScheduleWakeup` with `stop: true`), the CLI's only way; the fire reads `cancelling` until the tool's result removes it. `409` when the live process holds no such fire. Not open to a chat's token ([scheduled-turns](scheduled-turns.md)) |
| POST | `/chats/:id/commands/:toolUseId/background` | Send the foreground call the turn waits on (an `Agent`/`Task`, a command; `pending[].blockedBy`) to the background with `background_tasks`: it returns at once, the agent reads what waits, and the work goes on. `409 not-running` when the call is no foreground call of the turn under way |
| GET | `/settings/supervisor` | **Deprecated**: the Supervisor is the `supervisor.intervene` decision point; read `GET /decisions/settings`. Answers `{ enabled, model, autoSend, maxCostUsd }` derived from it: `enabled` is the point's mode not being `off`, `autoSend` its mode being `active`, `model` and `maxCostUsd` the engine's `cli.model` and `cli.supervisorMaxCostUsd` |
| PUT | `/settings/supervisor` | **Deprecated**: set the point's mode through `PUT /decisions/settings`. Maps `enabled` / `autoSend` onto the mode (off; shadow, which proposes hints for a person to send; active, which acts on its own for the signal kinds listed in `supervisor.autoSignals`, cancelling a hung command with the hint as the reason, proposes for the rest, and under Jev drafts nothing when the engine declines) and ignores `model` and `maxCostUsd`. When the point is not off, a worker whose health turns `bad` wakes the Supervisor once per occurrence of a signal: a confined housekeeping chat reads the signal and the steps of the agent that made the call, decides first whether it is stuck at all, and only then proposes a hint, on `health.proposal` and as `supervisor.proposed`. Refused to a chat's token (`403`) |
| POST | `/chats/:id/supervisor/:proposalId/send` | Send the supervisor's proposal through the hint route and mark it `sent`, with `sentBy: 'person'` (`409` once sent, dismissed or `not-stuck`, or with no live process) |
| POST | `/chats/:id/supervisor/:proposalId/dismiss` | Mark the proposal `dismissed`; nothing reaches the worker |
| PATCH | `/chats/:id` | `{ permissionMode?, model? }` — a live process switches at once; an ended one on its next execution. A confined API chat keeps its settings (`409`). A chat's token may change only `model` (`403 chat-forbidden-field` for `permissionMode`) |
| GET | `/chats/:id/mcp` | The live process's MCP servers, claude.ai connectors included (scope `claudeai`): `{ live, servers: [{ name, status, scope, tools, error }], claudio: { on, unavailable, error } }`, from the CLI's `mcp_status`; `claudio` is Claudio's own server for the chat. `live: false` without a process of ours |
| GET | `/chats/:id/context?detail=` | What fills the chat's window: `{ live, unreported, detail, observedAt, snapshot, breakdown }`, the breakdown from the CLI's `get_context_usage` (`detail=summary`, the default, or `full`, honoured only while the chat is idle). No process, or a CLI that does not answer, is a `200` with `live: false` or `unreported`, never an error. `404` unknown chat, `400` bad `detail` |
| POST | `/chats/:id/compact` | `{ focus?, structuredNote? }` — send `/compact` as a user turn (a paid call over the whole context). `202` with the compaction row; `400` bad body; `409` with a `code` (`busy`, `waiting`, `open`, `read-only`, `housekeeping`, `at-limit`, `run`, `unsupported`, `no-history`). Not open to a chat's token (`403 chat-forbidden`), nor is a `/compact` it types as a message, a resume or a fork |
| GET | `/chats/:id/compactions` | The compactions of the chat, Claudio's and the CLI's own, newest first, at most 50 |
| GET | `/chats/:id/notes` | The session notes of the chat, newest first, at most 50 |
| POST | `/chats/:id/notes` | `{ from: 'agent' }` asks the chat for a note (`202`, pending), `{ from: 'summary', entryUuid }` keeps a compaction summary (`201`, ready). `400` bad body or an entry that is not a summary of this chat; `409` with a `code` (a compaction refusal, or `saved`). Not open to a chat's token |
| DELETE | `/chats/:id/notes/:noteId` | Delete a note. `204`; `404` unknown chat or note. Not open to a chat's token |
| PUT | `/chats/:id/mcp/:name` | `{ enabled }` — switch one server on or off in the running process (the CLI's `mcp_toggle`); the CLI keeps the choice for the chat's folder. `400` without a live process |
| PUT | `/chats/:id/claudio-mcp` | `{ enabled }` — switch Claudio's own MCP server (all its tools, under the chat's permission mode) on or off in the running process (the CLI's `mcp_set_servers`), and keep the choice on the chat for its resumes, forks and respawns (`tools.claudioMcp`). Answers the servers as `GET /chats/:id/mcp` does; a refusal by the CLI is in `claudio.error`. `400` without a live process, in the assistant chat or off Claude Code; `409` when a server of the person's is named `claudio`; `503` when the API's address is unknown |
| DELETE | `/chats/:id` | Delete the transcript, its sidecar files and Claudio's record (`409` while something is running on it) |
| GET | `/chats/:id/logs` | A background session's recent terminal output (`claude logs`) |
| GET | `/chats/:id/permissions` | What the chat is waiting on: tool calls, questions (`AskUserQuestion`) and plans (`ExitPlanMode`). Only for chats started with `permissionPrompts: "host"` |
| POST | `/chats/:id/permissions/:requestId` | `{ behavior: "allow" \| "deny", message?, updatedInput?, updatedPermissions? }` — answer one. A question is answered by allowing it with `updatedInput.answers` (question → chosen labels); `updatedPermissions` takes the request's `suggestions` to remember them. The request must belong to this chat: one from another chat answers `404` with the same body as an id that never existed. Unanswered requests are denied after ten minutes. `403` for a chat's token, its own chat's prompts included |
| GET | `/chats/:id/subagents` | Subagents of the chat: branches of it, whose messages live in its transcript |
| GET | `/chats/:id/subagents/:agentId` | One subagent: prompt, outcome, token usage and full transcript (`?after=` to append) |
| GET | `/chats/:id/media/:toolUseId/:index` | An image or PDF a tool gave back: item `index` of the `media` of that call's result, from the transcript (`?agent=` for a subagent's, with `&workflow=` for a workflow's agent). PNG, JPEG, GIF, WebP and PDF inline, `404` for anything else. Accepts `?token=` |
| GET | `/chats/:id/tasks` | Commands the chat sent to the background, with `ownerId` for those a subagent launched |
| GET | `/chats/:id/tasks/:taskId/output` | What one of them printed: the last 64 KiB, or with `?offset=` only what came after that byte |
| GET | `/chats/:id/workflows` | Workflow runs (the Workflow tool) of the chat, with the progress of every agent they launched |
| GET | `/chats/:id/workflows/:workflowId/agents/:agentId` | The same as a subagent's, for an agent a workflow launched |
| GET | `/environments?cwd=` | What Claude actually loaded (tools, MCP status, agents, skills, plugins, commands, memory paths) per directory, from the latest chat started there |
| GET | `/tasks` | Commands sent to the background (monitors and remote agents too), each with the chat that sent it, from Claudio's chats and from terminal ones live or ended in the last day. The inbox sees a hung command wherever it is. Survives a restart |
| GET | `/subagents` | Subagents of every chat, foreground or background, each with its chat. Survives a restart |
| GET | `/workflows` | Workflow runs of every chat, each with its chat |
| GET | `/workflows/saved?cwd=` | Saved workflows in the project's `.claude/workflows/` and the user's |
| POST | `/workflows/saved/run` | `{ name, cwd?, args?, model? }` — start a chat that runs a saved workflow |

```bash
curl -X POST localhost:8797/api/chats -H 'content-type: application/json' \
  -d '{"prompt":"Summarize this repo","cwd":"/workspace/my-project","model":"sonnet"}'
curl -N localhost:8797/api/chats/<id>/stream
```

## OpenAI-compatible

OpenAI's Chat Completions, Responses and Models, so a client that speaks them uses Claudio by setting its base
URL to `http://127.0.0.1:8797/api/v1`. For local use with the owner's own login. Each request is a
real Claudio chat (origin `api`, hidden from the chat lists unless `?origin=api` asks for them). These
routes need a credential in every mode, `none` included: the owner's API token, or a chat's own from
this machine. Errors here are OpenAI's `{ "error": { "message", "type", "param", "code" } }`, not
Claudio's `{ "error": "…" }`; the daily spend cap is `429` with `Retry-After`. What the surface does,
its headers and its limits are in [openai-compatible-api.md](openai-compatible-api.md).

| Method | Route | Description |
| --- | --- | --- |
| GET | `/v1/models` | `{ object: "list", data: [{ id, object: "model", created, owned_by }] }`: the models of every provider that can run chats |
| GET | `/v1/models/:id` | One of them, by its value or a concrete id it stands for; `404 model_not_found` otherwise |
| POST | `/v1/chat/completions` | A turn, whole or as `data:` chunks ending in `data: [DONE]`; `response_format` `json_schema` / `json_object` answers the structured output as JSON content. Client `tools` end a turn with `finish_reason: "tool_calls"` and the next request's `tool` messages continue it. Headers in: `X-Claudio-Chat-Id`, `X-Claudio-Cwd`, `X-Claudio-Tool-Preset`; out: `X-Claudio-Chat-Id`, `X-Claudio-Cost-Usd` (a trailer when streamed), `X-Claudio-Ignored`, `X-Claudio-Resume: cold` |
| POST | `/v1/responses` | A Responses API turn, whole or as semantic events (`event:` lines, a rising `sequence_number`, from `response.created` to `response.completed` / `response.incomplete` / `response.failed`). `input` items, `instructions`, `text.format`, flat function `tools` with `function_call` / `function_call_output` items; `previous_response_id` continues a stored response's chat; `store` (default true) keeps it for 7 days. Hosted tools, `background` and `conversation` are `400 unsupported_parameter`. Same headers as `/v1/chat/completions` |
| GET | `/v1/responses/:id` | A stored response object; `404 not_found` when it was never stored, was deleted, expired or its chat is gone |
| DELETE | `/v1/responses/:id` | `{ id, object: "response.deleted", deleted: true }`: removes the stored response, not its chat |
| GET | `/v1/responses/:id/input_items` | The stored response's input items, `{ object: "list", data, first_id, last_id, has_more }`; `after`, `limit` (1 to 100) and `order` (`desc` by default) |
| POST / GET / DELETE | `/openai/client-tools/:id/mcp` | Not for clients: the stub MCP server a chat's own CLI process calls for the client's tools (JSON-RPC, plain JSON answers), accepting only that process's `CLAUDIO_API_TOKEN`. `GET` and `DELETE` answer `405` |

## Orchestration

An orchestration is a DAG of tasks; each task runs in its own Claude worker. Independent
tasks run in parallel (up to `concurrency`), results of dependencies are passed to dependent
tasks, and an optional final worker synthesizes a report.

A worker runs with nobody at the keyboard, so set how it gets permission: `permissionPrompts:
"host"` sends its prompts to the run page for you to answer, `allowedTools` pre-authorises tools.
With neither, anything that would prompt is denied. `worktree: true` gives every task its own git
worktree and branch through `claude --worktree`.

A worktree graph delivers one branch: when it finishes, every completed task's branch is merged, in
dependency order, into `claudio/<name>-<id>` from the commit the graph started on. A merge conflict
is handed to an integrator agent in that branch's worktree, and its result is checked rather than
trusted. Nothing is pushed until you ask for a pull request.

The same graph runs on one of two engines (`engine`). `graph`, the default, is the one above: a
process per task. `workflow` runs every task as a subagent of a single Claude Code session, through
a workflow script (Claude Code's Workflow tool) Claudio generates from the graph — the same prompts, dependencies,
concurrency and synthesis. It is cheaper, and a resume replays the tasks that had finished from the
CLI's cache, but every task works in the project directory, so it cannot take `worktree`. The
planner picks it only when no task changes the repository (analysis, review, research), and only
when the CLI has the Workflow tool; the draft shows why it chose either, and you can switch.

**Limits.** A task, or the whole graph as a default, takes `limits: { maxMinutes?, maxCostUsd? }`. The
cost limit goes to the CLI as `--max-budget-usd` (a retry gets only what is left, because the
CLI's ceiling is per process); the time limit is Claudio's own clock, which tells the worker to wrap
up at 80 % and ends the task with that reason at the limit. A workflow graph refuses limits rather
than ignoring them.

**Verification.** `verification: { commands, fixer, maxAttempts, maxCostUsd?, install?, failGraph?,
model?, timeoutMinutes? }` runs the checks once, on the integration branch, after the merge and
before the synthesis and the pull request, and needs `worktree: true` on the graph engine. Each
command runs alone under its timeout (default 20 min), and a hung one has its whole process tree
killed. With `fixer: true` a failing command goes to an agent whose rules Claudio writes: every long
command under `timeout`, existing assertions never loosened (a behaviour that changed on purpose is
stated as such), at most `maxAttempts` per command, and at most `maxCostUsd` over all of them —
passed to the CLI as `--max-budget-usd` with what is left after each attempt, because the CLI's
ceiling is per process. When the attempts or the money run out it stops and reports.

Unless `install` says otherwise, Claudio finds the nearest lockfile from the graph's directory up to
the integration worktree and installs before the checks (`pnpm-lock.yaml` → `pnpm install
--frozen-lockfile`, `package-lock.json` → `npm ci`, `yarn.lock` → `yarn install --frozen-lockfile`),
as its own row in the state; `install: null` disables it and a string replaces it. The outcome is on
the orchestration — `passed`, `fixed` (with the fixer's commits and what it spent) or `failed` (with
the report and the checks that never ran) — and shown before a pull request is offered. By default it
does not turn the graph itself `failed`, because the graph's status is about its tasks;
`failGraph: true` says the opposite, and the graph then ends `failed` with the checks as its error
and no pull request offered. Every worker's prompt also gets the split of checks: run the type check
and the unit tests, leave the browser suite to the verification, run long commands under `timeout`.
`POST /orchestrations/:id/verify` runs the checks by hand; with `verification.review` it also runs
the review gate once the checks pass, and `GET /orchestrations/:id/review` reads it.

**Revising a graph.** Any task of a finished graph on the graph engine can be **re-run**: it starts
over with everything that depends on it, each in a new chat and a worktree rebuilt from what it now
depends on, and the integration branch is rebuilt from the base. It is refused while the graph runs,
for a workflow, and once the branch went into a pull request (relaunch instead). **Relaunch** makes a
new orchestration from the spec the graph actually ran with, overridden by a partial spec and
optionally a new task list, and records `relaunchedFrom`; the original stays as it was.
**Templates** save a graph or a draft as a named, editable spec (`orchestration-templates.json`) that
launches on a new objective and directory and records `templateId`.

**What a worker really did.** A running task shows its branch and base, its commits, the files it
changed with `+/−`, its uncommitted work, its own checklist (the `TaskCreate` /
`TaskUpdate` / `TodoWrite` calls) and its health, measured from where its own branch was cut. The
integration branch has the same summary, and both open the review screen
(`/orchestration/:id/tasks/:taskId/changes`, `/orchestration/:id/changes`). Changes are announced by a `changes.updated` event, checked
every 3 s and only while a client listens.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/orchestrations` | List, each graph as a summary: task prompts and results, the synthesis and check output are left to `GET /orchestrations/:id` |
| POST | `/orchestrations` | Launch. Body: `OrchestrationSpec`; a task naming a `workItemId` is linked to that item, which follows its status. A chat's token may send only the graph's own fields (`name`, `plannerRunId`, `objective`, `engine`, `engineReason`, `cwd`, `model`, `effort`, `concurrency`, `synthesize`, `worktree`, `maxAttempts`, `limits`, `guards`, never weaker, and `tasks`); `permissionMode`, `allowedTools`, `permissionPrompts` and `verification` are the person's (`403 chat-forbidden-field`) |
| POST | `/orchestrations/plan/start` | `{ objective, cwd?, model?, maxTasks? }` → the planner chat (housekeeping), returned at once so it can be streamed at `/chats/:id/stream` |
| GET | `/orchestrations/plans` | Plans generated but not launched; each is kept when its planner finishes |
| GET | `/orchestrations/plans/:runId` | The draft `OrchestrationSpec` a planner chat produced (`:runId` is the planner chat's id) |
| POST | `/orchestrations/plan` | Same as `plan/start` but waits for the draft — holds the request open for minutes |
| GET | `/orchestrations/:id` | State of every task, results, cost; `stepWaits` while a step that is no task (integrator, synthesis, fixer, reviewer) waits for a usage limit to reset |
| GET | `/orchestrations/:id/timings` | Where the graph's time went, computed on read: phases, time after the last task, parallelism, the critical path with its waits, slot/limit/retry waits, every verification run and fixer attempt; `missing` names what an older graph did not record. `node scripts/orchestration-timings.mjs` prints it as Markdown tables against `CLAUDIO_API_URL` |
| POST | `/orchestrations/:id/spend-pass` | Let a graph run past today's spend cap: sets `spendPass` to the server's local day and answers the orchestration. Refused to a chat's token with `403` |
| POST | `/orchestrations/:id/stop` | Stop all workers |
| POST | `/orchestrations/:id/resume` | Also accepted on a graph `waiting` for a decision, unless a person is still working by hand in one of its tasks' chats (`409`). Run again every task that did not complete (each in its own chat, as a new execution), keeping the results of those that did. Optional body `{ worktree?, permissionPrompts?, allowedTools?, permissionMode?, limits?, maxAttempts? }` corrects the settings the graph failed with. `limits` as an object replaces the graph's default and leaves the ceilings individual tasks were given; as `null` it lifts every ceiling, those included, which is what a graph stopped by its own budget needs |
| POST | `/orchestrations/:id/tasks/:taskId/retry` | Run a task that failed for good, or was stopped, again, in its own chat and worktree, told what went wrong; the tasks blocked behind it go back to waiting for their turn |
| POST | `/orchestrations/:id/tasks/:taskId/retry-clean` | Start a failed or stopped task over: a new chat, its worktree rebuilt from the base commit |
| POST | `/orchestrations/:id/tasks/:taskId/rerun` | Run a task of a finished graph again with everything that depends on it, each in a new chat and worktree, then integrate and synthesise again; the integration branch is rebuilt from the base |
| POST | `/orchestrations/:id/tasks/:taskId/skip` | Give a failed, stopped or blocked task up, with every task that depends on it, so the graph can finish without them |
| POST | `/orchestrations/:id/tasks/:taskId/hint` | `{ text }` — a nudge for a worker whose task is still running; a finished task takes none (fork its chat) |
| POST | `/orchestrations/:id/tasks/:taskId/supervisor/:proposalId/send` | Send the supervisor's proposal for a worker through the task hint route and mark it `sent`, with `sentBy: 'person'`. What the supervisor cost is already on the graph's `costUsd` |
| POST | `/orchestrations/:id/tasks/:taskId/supervisor/:proposalId/dismiss` | Mark the proposal `dismissed` |
| POST | `/orchestrations/:id/relaunch` | `{ spec?, tasks? }` — the same graph with corrections (`spec` overrides settings, `tasks` replaces the list) as a new orchestration that records `relaunchedFrom`; the original is left as it was. Each node keeps its `workItemId`, checked as a launch checks it. A chat's token may send only `tasks` (`403 chat-forbidden-field` for `spec`) |
| GET | `/orchestrations/templates` | Saved graphs, by name (a JSON file in the data directory) |
| POST | `/orchestrations/templates` | `{ name, description?, spec? , fromOrchestration? }` — save a draft plan or an orchestration's graph as a template; its nodes' work items are left out |
| GET | `/orchestrations/templates/:templateId` | One template |
| PATCH | `/orchestrations/templates/:templateId` | `{ name?, description?, spec? }` |
| DELETE | `/orchestrations/templates/:templateId` | Delete a template; orchestrations launched from it are unaffected |
| POST | `/orchestrations/templates/:templateId/launch` | `{ objective?, cwd?, name?, model? }` — launch the template on a new objective and directory; recorded as `templateId` |
| GET | `/orchestrations/:id/tasks/:taskId/changes` | What a task changed: `{ branch, base, ahead, commits[], files[{ path, status, additions, deletions }], uncommitted[], working[] }`, measured from where its branch was cut, with `?commit=` and `?uncommitted=1` as for a chat. Announced by a `changes.updated` event while it runs |
| GET | `/orchestrations/:id/tasks/:taskId/changes/diff?path=` | The unified diff of one file of the task against its base, uncommitted work included, with `?context=`, `?commit=` and `?uncommitted=1` as for a chat |
| GET | `/orchestrations/:id/tasks/:taskId/changes/steps` | The task's edits step by step, read through its chat, as `/chats/:id/changes/steps` |
| GET | `/orchestrations/:id/tasks/:taskId/checklist` | The worker's own plan, from its `TaskCreate`/`TaskUpdate`/`TodoWrite` calls |
| GET | `/orchestrations/:id/integration/changes` | The same summary for the integration branch, against the graph's base commit, with the same scopes |
| GET | `/orchestrations/:id/integration/changes/diff?path=` | The unified diff of one file of the integration branch, with the same `?context=` and scopes |
| DELETE | `/orchestrations/:id` | Delete a graph that is not running, with its worktrees; refused while a worktree holds uncommitted work |
| POST | `/orchestrations/:id/integrate` | Merge the task branches into the integration branch again: after resolving by hand, or for a graph that predates integration |
| POST | `/orchestrations/:id/tasks/:taskId/accept-resolution` | A person accepts the integrator's resolution of a task left out because its merge kept none of its changes (`integration.droppedByResolution`); recorded with the merge commit, who and when, and integrated again. Holds while the same merge brings the task in. `404` unknown graph or task, `409` `resolution-not-acceptable` or `integration-running`. `403` to a chat token |
| POST | `/orchestrations/:id/verify` | `{ verification? }` — run the graph's checks (`verification.commands`, where an entry that is a list runs its commands in parallel, then a fixer if asked) on the integration branch, or again after it changed; outcome on `verification`: `passed`, `fixed` or `failed`. With `verification.review` the review gate runs after the checks pass; its bounds are validated (`400`). Returns at once. A chat's token runs the graph's own checks and may not replace them (`403 chat-forbidden-field` for `verification`) |
| GET | `/orchestrations/:id/review` | The review gate: `{ state, rounds, findings, totalFindings }`. `?round=` (default the latest), `?blocking=1`, `?limit=` (1–500, default 100), `?offset=`; `400` out of bounds, `404` for an unknown graph or one without a review. Open to a chat token |
| POST | `/orchestrations/:id/review/retry` | Run the review again on a head whose checks passed → the orchestration, at once; `409` with `code` `review-running`, `checks-not-passed`, `head-moved` or `review-not-acceptable` (no review). Open to a chat token |
| POST | `/orchestrations/:id/review/accept` | `{ reason }` — a person accepts a blocked gate, or an incomplete one after a retry also ended incomplete; bound to the head, voided by a new commit. `400` bad reason, `409` `review-not-acceptable`. `403` to a chat token |
| POST | `/orchestrations/:id/pull-request` | Check the project's readiness, push the integration branch and open a pull or merge request with the host CLI → `{ branch, url, detail, pullRequest }`; `409` with the reason when the project cannot open one or the branch has nothing to propose |
| GET | `/orchestrations/:id/workflow` | The graph as a workflow script → `{ path, script }` |
| POST | `/orchestrations/:id/workflow/save` | `{ name?, overwrite? }` — copy that script into the project's `.claude/workflows/` |
| POST | `/orchestrations/:id/worktrees/prune` | `{ force? }` — remove the graph's worktrees; branches are always kept |

```json
{
  "name": "audit",
  "objective": "Audit the project and propose fixes",
  "cwd": "/workspace/my-project",
  "concurrency": 3,
  "synthesize": true,
  "worktree": true,
  "permissionPrompts": "host",
  "tasks": [
    { "id": "deps", "name": "Dependencies", "prompt": "Review outdated dependencies…" },
    { "id": "tests", "name": "Tests", "prompt": "Assess test coverage…" },
    { "id": "plan", "name": "Fix plan", "prompt": "Write a prioritized fix plan.", "dependsOn": ["deps", "tests"] }
  ]
}
```

## Uploads

Files attached to a chat's first message (`NewChatRequest.attachments`) or to a later turn. The file is
the request body as is, not multipart. Images are capped at 5 MB, PDFs at 32 MB, anything else at
50 MB, and the files live in `uploads/` under the data directory.

| Method | Route | Description |
| --- | --- | --- |
| POST | `/uploads?name=` | Body: the raw file, `Content-Type: application/octet-stream` → `201` with the `Attachment` (`id`, `name`, `mediaType`, `kind`, `sizeBytes`…) |
| GET | `/uploads/:id` | The `Attachment` metadata |
| GET | `/uploads/:id/content` | The bytes. Images and PDFs are served inline, everything else as a download |

```bash
id=$(curl -s -X POST 'localhost:8797/api/uploads?name=diagram.png' \
  -H 'content-type: application/octet-stream' --data-binary @diagram.png | jq -r .id)
curl -X POST localhost:8797/api/chats -H 'content-type: application/json' \
  -d "{\"prompt\":\"Explain this diagram\",\"attachments\":[\"$id\"]}"
```

## Workspaces

Ephemeral copies of a source tree made from a `tar.gz` ([plans/headless-image.md](plans/headless-image.md),
D7), under `CLAUDIO_WORKSPACES_DIR` (`/workspaces` in the image). A chat names one by its id; its folder
is never returned. A workspace expires two hours after its last use (each chat started in it moves
that) and is removed once its chats have ended. Refusals carry a `code`.

| Method | Route | Description |
| --- | --- | --- |
| POST | `/workspaces` | `{ url }` as JSON (an `https` URL on a host of `CLAUDIO_WORKSPACE_HOSTS`, `codeload.github.com` by default; at most three redirects, each to an allowed host and a public address), or the archive as the body with `Content-Type: application/gzip` → `201` with the `CreatedWorkspace`: the `Workspace` (`id`, `source`, `host`, `bytes`, `files`, `expiresAt`…) and the links it left out (`skipped`, the first 100 with `path` and `kind`, and `skippedCount`). The URL is never logged or stored, only its host. Regular files and directories only: a symbolic or hard link is left out, never created; a device, a FIFO, an absolute path, a `..` or a `.git` folder is `400 workspace-bad-archive`, a link named that way too. Over 100 MB compressed, 500 MB extracted, 50 000 entries or 2 GB under the root: `413 workspace-too-large`; 60 s with no byte of the archive arriving, or 300 s in all: `408 workspace-timeout`; with 20 workspaces: `429 workspace-limit`; a host off the list: `400 workspace-host-not-allowed`; a private address: `400 workspace-address-blocked`; a failed download: `502 workspace-download-failed`. Nothing is left on disk after a refusal |
| GET | `/workspaces/:id` | The `Workspace`; `404 workspace-not-found` for an unknown id, `410 workspace-expired` for one that expired or was removed |
| DELETE | `/workspaces/:id` | Stops the chats running in it, then removes it → `204` (also when already removed); `409` while it is still being created |

```bash
curl -X POST localhost:8797/api/workspaces -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/gzip' --data-binary @repo.tar.gz
```

## Schedules

Recurring chats and orchestrations on a five-field cron expression (`minute hour day-of-month month
day-of-week`, with lists, ranges, steps, month and weekday names, and `@hourly`, `@daily`, `@weekly`,
`@monthly`, `@yearly`) read in an IANA time zone, the server's when none is given. The definitions
live in `schedules.json` in the data directory; the history is rows in `wrapper.db`. A slot is claimed
by a unique key, so it never fires twice, across restarts or across two processes on one data dir. A
slot that passed while Claudio was not running is **skipped, not run late**, and the history says so.
A scheduled chat refused a place to run (the run slots full, memory short) waits up to 30 minutes for
one without holding the scheduler: the tick hands the wait off and goes on judging the other
schedules' slots, and the waiting schedule counts as still running for its own `overlap` meanwhile.
A "run now" waits for its place before it answers.

**Overlap.** A slot that fires while the schedule's last run is still going (its chat `working` or
waiting on a person, its orchestration `running`) follows the schedule's `overlap`: `parallel`
starts it anyway (the default, and what every schedule did before there was a choice), `skip`
writes an `overlapped` run and starts nothing, `queue` writes a `queued` run that starts when the
previous one ends — one pending at most, a newer slot replacing it, and the run it becomes keeps
the slot it answers. The queued row is in the database, not in memory, so a restart does not lose
it and two processes on one data directory cannot both start it. Every change and every run row is
announced on the feed (`schedule.changed`, `schedule.fired`), so a list never has to poll.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/schedules` | Every schedule, with its `overlap` policy, `lastRunAt` and `nextRunAt` (null while disabled) |
| GET | `/schedules/preview?cron=&timezone=&count=` | What an expression will do: `valid`, the `error` naming the wrong field, a `description` in words and the next fires. Saves nothing |
| POST | `/schedules` | `{ name, cron, timezone?, target, enabled?, overlap? }` where `target` is `{ kind: 'chat', chat: NewChatRequest }` or `{ kind: 'orchestration', spec: OrchestrationSpec }`, and `overlap` is `parallel` (default), `skip` or `queue` → `201` |
| GET | `/schedules/:id` | One schedule |
| PATCH | `/schedules/:id` | Edit any field, `enabled` included. A new expression or zone, or switching it on, starts its clock afresh |
| DELETE | `/schedules/:id` | Deletes it and its history; what it already started is not touched |
| POST | `/schedules/:id/enable` | Switch on |
| POST | `/schedules/:id/disable` | Switch off |
| POST | `/schedules/:id/run` | Run now, even while disabled → `201` with the `ScheduleRun`; a target that fails to start is `status: 'failed'` with its `error` |
| GET | `/schedules/:id/runs?limit=` | History, newest first: `started` with the `chatId` or `orchestrationId` it produced, `failed` with its `error`, `skipped` for a slot that passed while Claudio was down, `overlapped` for one the policy did not take, and `queued` for one waiting on the run before it |

## Configuration (user and project scope)

Every `/config` route accepts `?project=<projectId>` (the `id` from `GET /projects`). Without it
the **user scope** is used (the Claude config dir); with it, that **project's** own files. Only
projects known to the wrapper are accepted, so the API cannot be pointed at arbitrary paths.
Claude Code precedence is local > project > user.

| Method | Route | Description |
| --- | --- | --- |
| GET / PUT | `/config/settings?project=&variant=shared\|local` | `settings.json`, or `settings.local.json` with `variant=local` (project only) — body `{ settings }`. Values in `env` are a placeholder on read, with the same round trip as MCP |
| GET / PUT | `/config/instructions?project=&variant=shared\|local` | `CLAUDE.md` / `CLAUDE.local.md` — body `{ content }` |
| GET | `/config/mcp?project=` | MCP servers tagged by scope. Project scope returns `local` + `project` (`.mcp.json`) + inherited `user` servers. Values in `env` and `headers` come back as a placeholder; sending it back unchanged on a write keeps the stored value |
| PUT | `/config/mcp/:name?project=` | Create or replace — body `{ config, scope? }`, e.g. `{"type":"http","url":"…"}` or `{"command":"npx","args":["-y","pkg"],"env":{}}` |
| DELETE | `/config/mcp/:name?project=&scope=` | Remove |
| GET | `/config/mcp/health?project=` | Real connection checks (`claude mcp list`); slow, call on demand |
| GET | `/config/resources/:kind?project=` | `kind` = `agents` \| `skills` \| `commands` \| `output-styles` \| `rules` \| `workflows` |
| GET | `/config/tool-presets` | `{ defaultPresetId, presets }`: named `--allowedTools` / `--disallowedTools` sets (`read-only`, `no-network`, `everything` ship as editable defaults) and the one a new chat takes when it picks no tools |
| PUT | `/config/tool-presets/default` | `{ defaultPresetId }` — the preset a new chat takes when it names neither `toolPreset` nor `allowedTools` (`toolPreset: null` opts out); `null` clears it |
| POST | `/config/tool-presets/restore` | Rewrite the three shipped presets as they ship; every other preset and the default are left alone |
| PUT / DELETE | `/config/tool-presets/:id` | Create, replace or delete a preset — body `{ name, description?, allowedTools, disallowedTools? }` |
| GET / PUT | `/settings/app` | Settings that change without a restart (`app-settings.json`): `{ allowedHosts, maxConcurrentRuns, defaultPermissionMode, setupSeen, dailySpendCapUsd, openaiToolCallTimeoutMinutes, telemetry, telemetryNoticeSeen, sources, allowedHostLayers }`, where each source is `env`, `file` or `default`. `allowedHosts` adds the hosts saved here to those of `CLAUDIO_ALLOWED_HOSTS`, and `allowedHostLayers` splits them into `env`, `file` and `runtime` (a running tunnel's host, read-only). The `PUT` body names only what changes; a setting the environment set is refused, except `allowedHosts`, which replaces the saved hosts; a pattern such as `*.com` is refused. `dailySpendCapUsd` is the daily spend cap in USD (above 0, up to 100000, `null` for none; `CLAUDIO_DAILY_SPEND_CAP_USD`): over it new automated work waits and a person's chat start answers `409 spend-cap` until they send `X-Claudio-Spend-Override: 1`; a chat's token cannot name it in a `PUT` (`403`). `openaiToolCallTimeoutMinutes` (1 to 1440, 10 by default; `CLAUDIO_OPENAI_TOOL_CALL_TIMEOUT_MINUTES`) is how long the OpenAI surface holds a client's tool call; `null` resets it to the default. `telemetry` (`off`, `errors` or `all`; `CLAUDIO_TELEMETRY`) and `telemetryNoticeSeen` (`CLAUDIO_TELEMETRY_NOTICE_SEEN`) are what `GET /telemetry` starts from; a chat's token cannot name them in a `PUT` (`403`). Emits `settings.changed` |
| GET | `/settings/state` | Where each settings row stands against its default: `{ settings: { [id]: { changed, source, default } } }`, keyed by the row's `data-setting` id (`runs.concurrent`, `lessons.miner-model`, `point-flow-bounce`, `guards.rule.push`, `accounts.threshold`…). `changed` means the store holds a value and it differs from the default; `source` is `env`, `stored` or `default`; `default` is this install's (the image's permission mode, the container's terminal `remote`). The browser's own settings are not here |
| DELETE | `/settings/state/:setting` | Reset one row: removes the stored value, so the default applies again (and a later default too), through the store's own write and its own event. A decision point keeps its consent. Answers the row's `{ changed, source, default }`. `404 setting-unknown`, `409 setting-from-env`, `403` for a chat's token on every id; `terminal.*` ids pass the terminal's own gate; a reset the store's rules refuse is a `400` |
| GET | `/settings/overrides` | The projects that override each global setting, `{ [id]: projectId[] }`, sorted by project name, only ids with one or more: `engine.who-answers`, `point-<id>`, `provider.limits` and `guards.rule.<rule>` (any flow stage). Project-only settings (`lessons`, `guards.chats`) are not counted |
| GET / PUT / DELETE | `/dashboard/layout?project=<id\|all>` | The layout of one Home, per project and one for All projects (`dashboard-layouts.json`): `{ project, layout }`, `layout` being `null` while the default applies. `PUT` takes the whole layout `{ version: 1, widgets: [{ id, type, size, config? }] }` in drawing order and answers 400 for an unknown or misplaced widget type, a size the type does not offer or a repeated id, 404 for an unknown project; `DELETE` resets it. A chat's token cannot write (403). Emits `dashboard.layout` |
| GET / PUT / DELETE | `/config/resources/:kind/:name?project=` | Markdown content (a script for `workflows`, whose `format` is `javascript`) — body `{ content }` |

## Telemetry

What this installation sends to the project's error tracker, and the one way out for it (design:
[plans/telemetry.md](plans/telemetry.md)). Changing anything is refused to a chat's token, and
another of your devices cannot reach these routes (`403 forward.device-forbidden`). The two intake
routes write no audit line.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/telemetry` | `{ level, source, forcedBy?, variable?, noticeSeen, installId, dsn, release, environment, tracesSampleRate }`. `forcedBy` is `do-not-track`, `ci`, `env` or `no-dsn`; `dsn` is null while the level is `off` |
| PUT | `/telemetry` | Body `{ level?, noticeSeen? }`. `409 telemetry.forced` for a level the environment holds. `off` drops what was waiting to be sent; leaving `all` deletes the usage counts |
| POST | `/telemetry/install-id` | A new random installation id; what was waiting is dropped |
| GET | `/telemetry/sent` | The last week of reports, at most 200, newest first, each with its state and its exact JSON |
| POST | `/telemetry/usage` | Body `{ name }` from a closed list; `{ counted }`, false below `all`. `400 telemetry.unknown-counter` |
| POST | `/telemetry/envelope` | A Sentry envelope, at most 200 KiB, from the web app, the MCP server or the desktop's shell and daemon (which may post it with their own credential under `CLAUDIO_LAUNCHER=desktop`), with any content type or none. It is rebuilt from the allow-list, held to this installation's caps and queued; `{}` also when nothing in it may be sent, or while the level is `off`. `400 telemetry.bad-envelope`, `403 telemetry.wrong-dsn` when its header does not name the DSN of `GET /telemetry`, `429 telemetry.rate-limited` with `Retry-After` past 30 a minute from one client |

## Config file explorer

Generic editor for everything else under a scope's Claude dir (`~/.claude` or
`<project>/.claude`): hook scripts, extra skill files, keybindings, memory… `root` is `user` or a
project id. Paths are confined to the root (symlinks included); CLI runtime state and secrets
(`.credentials.json`, `.claude.json`, transcripts, caches) are hidden and refused. Text files up to 1 MB.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/config/files/roots` | Available roots |
| GET | `/config/files/tree?root=` | Nested tree |
| GET | `/config/files/content?root=&path=` | Read a file |
| PUT | `/config/files/content` | Create or overwrite — body `{ root, path, content, executable? }` |
| DELETE | `/config/files/content?root=&path=` | Delete a file or directory |

## Memory

Claude Code's persistent memory is local: markdown files in
`<configDir>/projects/<projectId>/memory/`, one fact per file plus the `MEMORY.md` index that is
loaded into every session of that project.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/memory` | Imported projects with their memory file counts |
| GET | `/memory/:project` | Memory files of a project (index first), with parsed `description` and `type` |
| PUT | `/memory/:project/:name` | Create or overwrite `name.md` — body `{ content }` |
| DELETE | `/memory/:project/:name` | Delete a memory file |

### Memory search

A local keyword index (BM25 in SQLite FTS5) over memory of three levels: `project` (the journal, the
project's `CLAUDE.md` and `.claude/rules/`, work items with their criteria and comments), `user`
(`CLAUDE.md` and `rules/` of the default account's config dir) and `machine` (the CLI's auto-memory
files of every account). Each hit names its `level`, `kind` and a `ref` to read the whole entry.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/memory/search?q=&levels=&kinds=&limit=&itemId=` | Memory of every level that answers `q`, best first: BM25 with the title over the body, a small recency boost and a boost for entries linked to `itemId`; `levels` and `kinds` are comma-separated filters; `limit` 10 by default, 50 at most |
| GET | `/projects/:id/memory/search?q=&levels=&kinds=&limit=&itemId=` | The same, kept to the project's entries and its directory's auto-memory, plus the user's memory |
| GET | `/memory/entries/:ref` | One whole entry of a hit, by its `ref` (`journal:<id>`, `item:<id>`, `file:<hash>`); 404 once it is gone |

## Project journal and memory proposals

A project's journal is Claudio's record of decisions taken and items closed, handed to every flow run
(the newest entries, up to 16 KiB). Team members propose what the team should remember; nothing is
written to `CLAUDE.md`, the CLI's memory or the journal until a person approves it. Changes need the
project's Memory module on.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/projects/:id/journal?limit=&before=` | The journal, newest first, paged, with what a flow run is handed |
| POST | `/projects/:id/journal` | Write a decision or a note by hand — body `{ text, kind?, itemId?, documentPath? }`, and for a decision its structure `{ title?, context?, decided?, rejected?, items?, chats?, files?, supersedes? }`. In a shared project it joins the shared memory, and a decision waits as `proposed` until the approval rule's approvals are in ([mesh-shared-memory.md](mesh-shared-memory.md)) |
| POST | `/journal/:entryId/withdraw` | Withdraw a proposed decision or memory entry of a shared project, as any member with write access: answers the entry (`status: withdrawn`, `withdrawal`); `409 not-shared`, `409 not-proposed`, `403` for a viewer |
| POST | `/journal/:entryId/approve` | Approve a proposed decision or memory entry of a shared project, as an approver of its rule: answers the entry with its `status` and `approvals` |
| DELETE | `/journal/:entryId` | Delete a journal entry; `409` for an entry of a shared project's memory |
| GET | `/projects/:id/memory/proposals?status=` | The team's memory proposals, newest first, by status |
| POST | `/memory-proposals/:proposalId/approve` | Approve a proposal, optionally with edited `text` (and, for a `rule` target, another `file`), and write it to its target: `CLAUDE.md`, a memory file, the journal, or a path-scoped rule in `.claude/rules/<file>` (new, appended when its paths are the same, 409 when they differ); for a `journal` target, `decision` (`title`, `context`, `decided`, `rejected`, `supersedes`) writes it as the person's own decision instead of a memory entry (400 on any other target); a chat's token gets 403 |
| POST | `/memory-proposals/:proposalId/reject` | Reject a proposal, with an optional `reason`; nothing is written; a chat's token gets 403 |
| GET | `/projects/:id/lessons?status=` | A project's lessons (`active` by default, or `proposed`, `retired`, `rejected`, `superseded`, `all`) and what a run is handed now (`handed`) |
| GET | `/projects/:id/lessons/export` | Every lesson of the project, any status, as a JSON download (accepts `?token=`); nothing reads lessons back in |
| GET | `/projects/:id/lessons/jobs?limit=` | The project's lesson mining jobs, newest first (20 by default, 100 at most) |
| GET | `/lessons/global?status=` | Global lessons, with what a chat outside any project is handed |
| GET | `/lessons/settings` | The global lesson settings (`lessons.json`) |
| PUT | `/lessons/settings` | Change them, with a partial body; 400 names a field out of range; a chat's token gets 403 |
| GET | `/lessons/:lessonId` | One lesson, with its evidence |
| PATCH | `/lessons/:lessonId` | Edit its `trigger` and `action`, or pin it — body `{ trigger?, action?, pinned? }`; a chat's token gets 403 |
| POST | `/lessons/:lessonId/confirm` | Say it still holds; a chat's token gets 403 |
| POST | `/lessons/:lessonId/retire` | Stop handing it to runs; a chat's token gets 403 |
| POST | `/lessons/:lessonId/restore` | Hand a retired lesson again; a chat's token gets 403 |
| DELETE | `/lessons/:lessonId` | Delete a lesson that is not waiting for a decision; a chat's token gets 403 |
| POST | `/lessons/:lessonId/promote` | Make an active project lesson global; answers the global one; a chat's token gets 403 |
| POST | `/lessons/:lessonId/demote` | Move a global lesson back to its project — body `{ projectId? }`; a chat's token gets 403 |
| POST | `/lessons/:lessonId/instructions` | Propose the lesson for `CLAUDE.md` as an `instructions` proposal — body `{ section? }`; a chat's token gets 403 |
| POST | `/memory-proposals/:proposalId/preview` | The diff an `instructions` proposal would make to `CLAUDE.md`, with its sha256 to send back as `previewOf` on approve — body `{ text? }` |
| POST | `/chats/:id/lessons/mine` | Look for lessons in a chat now, 202 with the job; one run per chat per 10 minutes; a chat's token gets 403 |

## Plugins

Delegated to `claude plugin`; actions return the CLI output as `{ ok, output }` and can take a while.

| Method | Route | Description |
| --- | --- | --- |
| GET | `/plugins` | Installed plugins and configured marketplaces |
| GET | `/plugins/available?q=` | Search the marketplaces (max 100 results) |
| GET | `/plugins/details?plugin=` | Component inventory of a plugin |
| POST | `/plugins/install` | Install a plugin — body `{ plugin, scope? }` (`name@marketplace`) |
| POST | `/plugins/uninstall` | Uninstall a plugin — body `{ plugin, scope? }` (`name@marketplace`) |
| POST | `/plugins/enable` | Enable a plugin — body `{ plugin, scope? }` (`name@marketplace`) |
| POST | `/plugins/disable` | Disable a plugin — body `{ plugin, scope? }` (`name@marketplace`) |
| POST | `/plugins/marketplaces` | Add — body `{ source }` (GitHub `owner/repo`, URL or path) |
| POST | `/plugins/marketplaces/update` | Body `{ name? }` — all when omitted |
| DELETE | `/plugins/marketplaces/:name` | Remove |

## Connectors

The claude.ai connectors of the signed-in account, as the CLI reports them. A connector waiting for its sign-in is authorised with `POST /connectors/:id/authorise`, which returns the CLI's sign-in link for the person's browser; the answer also says what a person does by hand (`/mcp` in an interactive session, or claude.ai's connector settings).

| Method | Route | Description |
| --- | --- | --- |
| GET | `/connectors?refresh=` | The claude.ai connectors (Docs, Gmail, Calendar) as the CLI's `mcp_status` reports them (with their tool count; `claude mcp list` is the fallback), with prepared prompts, what a person must do to authorise one and what has no CLI surface (web artifacts, claude.ai memory). The authorisation steps, the link labels and the out-of-reach reasons carry a stable code and their params beside the English, so a client can translate them. Cached for a minute |
| POST | `/connectors/:id/authorise` | Starts the sign-in of a connector that needs it (`:id` as listed, e.g. `claude.ai Gmail`): a short-lived CLI process answers `mcp_authenticate` and the `{ authUrl, requiresUserAction, callbackExpected }` comes back for the person's browser; Claudio never fetches or logs the link. `404` unknown connector, `409` not waiting for authorisation, `502` the CLI could not start it. Not open to a chat's token |

## Related

[[decisions/rest-api-contract.md]] · [[api-wire.md]] · [[securing.md]] · [[configuration.md]] · [[accounts.md]] · [[setup.md]] · [[team-and-flow.md]] · [[work-items.md]] · [[projects.md]]
