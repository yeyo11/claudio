---
created_at: 2026-12-20T12:00:00Z
updated_at: 2026-12-20T12:00:00Z
tags:
    - decision
    - servers
    - removal
---
# Decision: Servers is removed, with no migration

Taken by the owner on 2026-12-16, as part of phase 2 of the plan for people, their machines and
shared projects (`plans/people-projects-mesh.md`, §4 "Removed", §7.5, §9 phase 2 and §13 item 3:
"Servers' code, routes, pages, docs and specs removed"). Built on 2026-12-20.

## Context

Servers (the engine in #99, the UI in #105, both on 2026-11-09) let one Claudio, the hub, drive the
person's other Claudios: each paired by a one-time code or a pasted owner token, reached by its
addresses over HTTPS with a pinned certificate, and relayed through the hub's gateway under
`/s/<id>/…`. It was off by default. The plan replaces it with the person's devices over the mesh:
every device runs Claudio as a daemon, knows the others from the device list and reaches them over
iroh by key, with no address, pairing code, token or pinned certificate to set up
([mesh-devices.md](../mesh-devices.md), [devices-ui.md](../devices-ui.md)). The device switcher,
the `/d/<id>/…` pages, `/me/devices` and the forward gateway give back what the owner used Servers
for, so keeping it beside them would mean two transports, two identities and two switchers for the
same machines. §9 asked that Servers go only once the device pages gave that back.

## What went

- `packages/core/src/servers/` (addresses, the registry of `servers.json`, the remote client, the
  service and the pinned-TLS transport) and `packages/core/src/security/server-links.ts` (the
  pairing codes), with their tests.
- The tokens paired hubs held, `serverTokens` in `auth.json`, and the `server:<tokenId>` actor with
  every rule that named it: the host check's exception for a hub's credential, the "never this
  machine" rules of the desktop secret, the chat token and the terminal, and the hub refusal in the
  device gateway's one-hop rule.
- Every `/servers*` and `/server-links*` route, the hub gateway (`apps/api/src/routes/servers-gateway.ts`)
  with its `?token=` and terminal-socket exceptions in the guard, the read-only exceptions for giving
  a hub's token back, the headless profile's pairing routes, the OpenAPI tag `Servers` and its
  schemas, and the rows of [rest-api.md](../rest-api.md).
- The shared types of pairing, the server list, its health and its test, and the `server-links` and
  `gateway` capabilities of `GET /meta`.
- The web's Servers page and its dialogs, the server selector in the top bar, the Servers card in
  Settings → Access & safety, the `/s/<id>` scope, the `serversPage` strings (en and es),
  `styles/servers.css`, and their tests.
- The e2e specs `servers*.mjs` and their helper, with their rows in `e2e/timings.json` and
  `scripts/unit-timings.json`.
- `docs/servers.md`. `docs/plans/claudio-servers.md` stays as history, tagged `superseded`.

## What moved

- **`GET /meta`** moved to `apps/api/src/routes/meta.ts`, under the tag `System`: the device pages
  read it through the gateway before drawing another device.
- **`gatewayBodyLimit`**, the largest body relayed, moved into `apps/api/src/routes/forward.ts`, its
  only user now.
- **The version range** is described in [mesh-devices.md](../mesh-devices.md#the-version-range).

## What stays, because Devices uses it

- `ServerIdentity`, `instance.json` and `GET /meta`, and the API range (`API_VERSION`,
  `API_VERSION_MIN`), unchanged.
- `packages/ui/src/lib/server-scope.ts` with the `/d/<id>` scope and `HUB_API`;
  `apps/web/src/lib/server-routes.ts` (`isHubOnly`, `routeOnServer`); `server-keys.ts`; the
  `Unreachable` screen; the skew checks; the status bar's and the More sheet's card of the device the
  page writes to. Their names say "server" and stay: renaming them would only move code.
- The mesh gateway's one-hop rule still refuses `/api/servers` and `/api/server-links`, and so does
  the daemon: a device on an older Claudio, still in range, may serve them.
- An OIDC subject spelled `server:…` is still refused at sign-in, with the other actor names.

## Older data

- `<dataDir>/servers.json`, `<dataDir>/servers-settings.json` and the vault's `claudio-servers`
  entries are no longer read; they are left on disk, not deleted, as Collaborators' files were.
- A hub's token stored in `auth.json` is dropped on read, so it opens nothing, and leaves the disk on
  the next write of the file.
- Servers kept no SQLite tables, so no migration was added.
- An address under `/s/<id>/…` (a bookmark, an old tab) is now an unknown page.

## What a person loses

Devices give back seeing and driving the person's other machines, but not all of what Servers did.
These are for the owner to weigh; none is planned yet.

- **A Claudio that is not one of my enrolled devices.** Servers paired any guarded Claudio by a code
  or a pasted token: a machine of someone else's who handed over a token, or one the person never
  enrolled. Devices reach only the devices of the person's own device list, signed by their person
  key.
- **A headless Claudio.** Servers could drive the headless profile (it served `/meta` and the
  pasted-token pairing for that). The headless profile runs no mesh routes and serves no forwarded
  request (`apps/api/src/app.ts`), so it cannot be a device to drive from another Claudio's web.
- **A machine without the mesh daemon.** Servers needed only HTTPS between the two Claudios. Devices
  need `claudio-mesh` running on both ends, and it ships for Linux x64 and arm64 and macOS arm64
  only (plan §13 item 7). A machine where the daemon cannot run is listed as off or unavailable.
- **Settings of the other machine.** Inside a remote, Servers hid only the hub's own door (the
  access and the remote-access sections). A device refuses more to a device actor
  (`forward.device-forbidden`): allowed hosts, guards, the terminal's policy, Claude's sign-in and
  credentials, auth, read-only and network exposure, and the person's page. Those can now be
  changed only on the machine itself.
- **The other machine's terminals.** Servers relayed a remote's terminal socket when the remote's
  terminal rule let the hub in. The device pages do not offer the terminal at all (decision 2.6 B in
  [devices-ui.md](../devices-ui.md)), though the gateway could relay the socket.
- **A name, colour and monogram chosen per machine**, and this Claudio's own name in its selector.
  A device has the name in the device list (renamed from Tú) and a hue derived from its id.
- **The connection test** (identity, an authenticated read, the event stream and the terminal
  socket, each with its latency). A device shows its presence and latency in the switcher instead.
- **Addresses under `/s/<id>/…`.** Bookmarks and open tabs on them land on an unknown page; nothing
  redirects them to the device's `/d/<id>/…` address, since a server id names no device.

## Related

[[plans/claudio-servers.md]] · [[plans/people-projects-mesh.md]] · [[mesh-devices.md]] · [[devices-ui.md]] ·
[[decisions/remove-collaborators.md]] · [[rest-api.md]] · [[security-model.md]]
