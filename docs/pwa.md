---
created_at: 2026-10-17T12:00:00Z
updated_at: 2026-12-20T12:00:00Z
tags:
    - pwa
    - phone
    - push
    - notifications
---
# On a phone: the installable app and push

Claudio installs to a home screen as a progressive web app: the same bundle the API already serves,
with its own icon and no address bar. No app store, no native shell, nothing extra to build.

- **Android (Chrome, Edge)**: open Claudio and press **Install Claudio** in Settings → General → Install. The
  browser's own menu offers the same thing, as *Install app*.
- **iPhone and iPad (Safari)**: open Claudio, tap **Share**, then **Add to Home Screen**. iOS has no
  install API, so no button on a page can do it for you — Settings → General → Install says those two taps.
- **A desktop browser** installs it the same way, from the same tab.

Once installed it starts standalone and paints its own shell from the service worker's cache instead
of a white screen while the bundle downloads. Nothing about the client/server contract changes: the
same relative `/api` calls, the same `Authorization` header, the same two event streams. The worker
caches the shell only — it never answers a request under `/api`, `/docs` or `/openapi.json`, so
`GET /api/events` streams exactly as it does in a tab.

**Being told while the app is closed.** Settings → General → Notifications has an *Also push to this device*
switch. The browser subscribes with a VAPID key this server made for itself, and from then on a chat
that stops for a permission prompt puts a notification on the phone even with Claudio closed; tapping
it opens that prompt, not just the chat. The per-kind preferences and the interruption level above
the switch decide what is worth waking a device for, and the list below it shows every install registered, this one marked,
each with **Test** and **Remove**. While a device has Claudio open and in front, the server does
not push to it at all (a switch under the push one, on by default): the page reports it is looked at
every 15 s and the server skips that device for 30 s after the last report, so the same news never
arrives twice, on an iPhone either. Other devices still get it. A test push is always sent, and the
worker still shows whatever arrives on Apple's push service: iOS revokes a subscription whose pushes
show nothing ([push-while-open.md](push-while-open.md)).

Push needs a **secure origin**: `https://…` or `localhost`. On `http://192.168.1.10:8797` — how most
people run Claudio on a LAN — the browser has no service worker at all, so there is no push and no
cached shell; the Settings page says so and names the origin rather than showing a switch that does
nothing. [docs/deploy.md](deploy.md) has the TLS proxy that fixes it. On iPhone and iPad, a push
reaches an app on the Home Screen only, never a Safari tab: install first, then turn the switch on
from the app that starts.

**No domain or proxy?** With Tailscale on this machine and on the phone, Settings → Access & safety → Remote access
serves Claudio on your tailnet at `https://<machine>.<tailnet>.ts.net:8444`, an HTTPS origin with a
real certificate, and so push. Turn on authentication first: the tunnel refuses to open without it.
The tailnet needs MagicDNS and HTTPS certificates on, and the address stays the same while the
machine keeps its name. Only devices on your tailnet can reach it. See
[docs/tunnel.md](tunnel.md).

## When the server cannot be reached

A phone away from home without Tailscale, or a laptop with no network, used to get a half-blank app
with an error in every widget. Two things the app used to blur are now apart
([plans/remote-updates.md](plans/remote-updates.md), D9):

- **A new version.** The server answers, with another version or without an old chunk: the banner
  *Claudio was updated to X* with **Reload** ([updates.md](updates.md#after-an-update-stale-chunks)).
- **No answer at all.** A network error, not an HTTP status. A reload cannot fix it, so none is
  offered: a screen of its own (`Unreachable`, an `Empty` with the `offline` illustration) stands in
  for the whole shell. It is a **modal `<dialog>`** on `<body>`, in the browser's top layer, so it
  sits above any menu, sheet or dialog that was open when the server went, and the rest of the
  document is inert: no key or press gets past it and it cannot be closed (Escape and a phone's back
  gesture only reopen it). The shell stays **mounted** and is only hidden (`.shell-held`), so a draft
  in a composer, an open dialog's half-filled form and scroll positions are all still there when the
  server answers.

One failed call is only a suspicion. The page confirms it by probing `/api/health` (open, cheap,
8 s timeout); any HTTP answer, even an error status, proves the server is there, and only a probe
with no answer flips the screen on. The store is `apps/web/src/lib/reachability.ts`; the request
layer, the first auth check, the events feed and the lazy-chunk errors all feed it, and while it is
on, no widget, route or reload banner prints a network error of its own.

The words depend on the cause. With `navigator.onLine === false`: **No connection**, "This device has
no internet connection." Otherwise: **Can't reach Claudio**, "*address* isn't answering. If you're
away from home, turn on Tailscale or join your local network." (the address, `location.host`, in the
mono face). Below: "Retrying in N s" and **Retry now**. It retries by itself with a back-off from 2 s
doubling to 30 s, and at once on `online`, on focus and when the tab becomes visible. When the server
answers again the app goes on **without a reload**: queries are refetched and the events feed
reopens; if the version changed meanwhile, the update banner appears then. Before the app has
started, the boot guard's plain fallback says the same words when the network was the cause.
Another of the person's devices that does not answer through the gateway gets its own screen
([devices-ui.md](devices-ui.md)).

**Restarting.** When the person restarts Claudio from the Updates card
([updates.md](updates.md#the-desktop-app-package-the-update-unit-and-restart)), the server going
down is expected, so the same dialog reads **Restarting Claudio…** with the braille spinner and no
**Retry now**. `reachability.expectRestart()` is called once `POST /system/restart` answers 202
`scheduled: 'now'`; the page then asks the server every 2 s (`RESTART_POLL_MS`) and returns to the
app when it answers after having been down (an answer from the old process just after the 202 does
not end it). If nothing answers within 2 minutes (`RESTART_GRACE_MS`, a package upgrade restarts
slowly) it falls back to the ordinary "Can't reach Claudio" screen. A restart scheduled for when
nothing is running is not covered: it shows the plain screen when the server goes.
Specs: `apps/web/test/{reachability,unreachable-screen}.test.tsx` and `e2e/specs/unreachable.spec.mjs`.

How the screens adapt to a phone is in [phone-layout.md](phone-layout.md) and the design system;
what is worth a push, and the interruption levels, in [notifications.md](notifications.md). Until
2026-10-17 this page was the README's "On a phone".

## Related

[[notifications.md]] · [[push-while-open.md]] · [[phone-layout.md]] · [[tunnel.md]] · [[deploy.md]] · [[desktop.md]] · [[known-limitations.md]]
