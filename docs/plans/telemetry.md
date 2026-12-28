---
created_at: 2026-12-23T22:00:00Z
updated_at: 2026-12-27T18:00:00Z
tags:
    - plan
    - study
    - telemetry
    - privacy
    - sentry
    - release
    - architecture
---
# Plan: telemetry for Claudio

**State: built (t0 to t10), not yet released.** The owner answered the open questions on 2026-12-23
([answers](#owners-answers-2026-12-23)). Spikes S1, S2 and S4 are done; the owner approved the four
changes they proposed (C1 to C4) the same day, and the sections below state them as settled
([results](#results-of-s1-s2-and-s4-2026-12-23)). What each task did, and what is still open, is in
the [Outcome](#outcome). The public notice is [telemetry.md](../telemetry.md). This plan is not in the
knowledge base yet.

**Why.** Release 0.24.0 shipped a harness engine that failed to load only in the bundled server
([[decisions/test-the-bundle.md]]). The owner learned of it from his own screen. Claudio is public,
self-hosted and used by other people, and today nothing tells the project that an installation is
failing.

## The owner's decisions (2026-12-23)

Recorded verbatim:

- **Consent:** on by default, with a clear notice on first run and a switch in Settings to turn it off, as VS Code, Next.js and Homebrew do.
- **Data:** errors and crashes; warn/error log lines around a failure, scrubbed; performance (sampled); anonymous usage (which screens and features are used, counted without identity).
- **Backend:** Sentry SaaS. The owner's org is `jose-garrido-dev` on sentry.io, and the Sentry CLI is installed and signed in on this machine. Source maps are uploaded per release.
- **Identity:** a random UUID per installation, generated on first run and stored in Claudio's data dir, with a way to regenerate it from Settings. No name or email.

This plan keeps all four. It proposes one change, to the default of **usage** only, for the legal
reason in [GDPR and ePrivacy](#gdpr-and-eprivacy) (question Q1).

## Prior art and pitfalls

| Project | What it does | What happened |
|---|---|---|
| **Audacity** (2021) | Muse Group's PR added opt-in telemetry (Google Analytics and Yandex Metrica) to GitHub builds. | Hundreds of objections even though it was opt-in; dropped within ten days. A new privacy policy two months later ("data for law enforcement", transfers to Russia) led to the Tenacity fork, whose stated goal was "no telemetry, crash reports". Habr and DTF covered it widely in Russian. The lesson: the trigger was third-party trackers and vague policy wording more than the opt-in switch. |
| **Go toolchain** (2023) | Russ Cox proposed *transparent telemetry*, on by default, aggregated counters, published data. | Hundreds of replies against it being on by default. Redesigned as **opt-in** (`go telemetry on`), accepted April 2023, shipped in Go 1.23. This is the closest precedent to "anonymous counters on by default", and it moved to opt-in. |
| **VS Code** | `telemetry.telemetryLevel`: `all` / `error` / `crash` / `off`. Crash, error and usage are separate levels. | VSCodium exists to remove it. The level split is the pattern worth copying: a person can keep error reports and drop usage. Extensions have their own telemetry outside the switch, a known complaint. |
| **Next.js** | Anonymous usage on by default, a notice printed on first run, `NEXT_TELEMETRY_DISABLED=1`, `next telemetry disable`, and `NEXT_TELEMETRY_DEBUG=1` to print what would be sent. | Tolerated: the notice and the debug printout are the reasons. |
| **Homebrew** | Analytics on by default with a first-run notice, `HOMEBREW_NO_ANALYTICS=1`, `brew analytics off`. Moved from Google Analytics to a self-hosted InfluxDB in the EU (4.1.0, 2023); stores no IP and no user token; 365-day retention; public aggregated data. | The 2016 introduction drew criticism; the 2023 move to EU hosting with no user id answered most of it. |
| **Home Assistant** | Analytics **opt-in** during onboarding, in levels (basic, integrations used, statistics); a random id; 60-day retention; only aggregated totals published at analytics.home-assistant.io. | Over 100 k installs opted in by 2021: opt-in with a good onboarding question still gives usable numbers. |
| **Grafana** | `reporting_enabled` (anonymous usage) on by default for the self-hosted server. | Accepted in a server context; operators turn it off in config. |
| **Zed** | Two switches: `diagnostics` (crashes) and `metrics` (usage), and a telemetry log a person can open from the command palette. | The 2026 backlash was about server-side collection in its Terms, not the client switches. The in-app log of what was sent is worth copying. |
| **GitHub CLI** (2026) | Added opt-out usage telemetry, honours `DO_NOT_TRACK` and its own variable; the environment wins over the config. | Recent precedent that a developer tool can ship opt-out usage, outside the EU. |
| **Warp** | Required sign-in and telemetry at launch; later made telemetry, crash reports included, optional, and added a network log; dropped the login in November 2024. | Mandatory telemetry was the complaint; the network log was part of the answer. |
| **Syncthing** (2019) | Crash reports (version, panic message, backtrace, no id) on by default; usage reporting opt-in. | Accepted. The same split this plan recommends. |
| **Element** | Analytics opt-in (self-hosted PostHog); crash reports through Sentry with consent. | No controversy. |
| **Joplin** (2.14) | `@sentry/electron` contacted sentry.io with a unique id **before** the person agreed. | A user complaint ("Need for Sentry.io in Joplin, without my consent?"); fixed in 2.14.13. The SDK must not open a connection before consent is resolved. |
| **Gatsby** | `GATSBY_TELEMETRY_DISABLED=1`; the endpoint was later shut down. | Listed for the env-var convention. |
| **Electron apps with `@sentry/electron`** | Crash and error reporting through Sentry, with native minidumps. | Minidumps are memory snapshots; they are the hardest part to scrub. See [the SDKs](#which-sdk-in-each-process). |

Pitfalls drawn from them:

1. **A third party in the path is what people object to most** (Audacity's Google/Yandex). Sentry is
   a processor, but a browser talking straight to `*.ingest.sentry.io` from a person's phone looks
   like a tracker. Every event leaves through Claudio's own server ([the tunnel](#one-egress-the-servers-tunnel)).
2. **Default-on usage counting is where projects retreat** (Go, Audacity). Error reports on by
   default are widely accepted (VS Code's `error` level, Homebrew, Next.js).
3. **Show exactly what is sent** (Next.js debug mode, Zed's log, Homebrew's `brew analytics state`).
4. **One environment variable, and `DO_NOT_TRACK`**: `DO_NOT_TRACK=1` (the "Console Do Not Track"
   proposal; its original site is gone, so do not link it) is honoured by Bun, Dagger, dbt, GitHub
   CLI, Netlify, Prisma, Unity and Grafana's MCP server, though most JS packages ignore it. Values
   differ (`1` vs `true`), so accept any non-empty value other than `0`/`false`. Most tools add a
   debug variable that prints events instead of sending them (`NEXT_TELEMETRY_DEBUG`); Claudio gets
   `CLAUDIO_TELEMETRY_DEBUG=1`, which writes each rebuilt event to the log and sends nothing.
5. **CI is not a person**: Claudio's e2e and smoke runs must never send anything, so `CI` (and the
   vendor variables `ci-info` knows) turns telemetry off. Next.js and Homebrew only *record* `isCI`;
   for a server that runs real work inside CI runners rarely, off is the safer default.
6. **Nothing on the wire before consent is resolved** (Joplin): the SDK is not even imported until
   the level is known. The first draft also waited for the notice; the owner chose otherwise (Q3).

## GDPR and ePrivacy

Two laws apply to software distributed from Spain to EU users.

- **ePrivacy Directive art. 5(3)** (in Spain, LSSI art. 22.2): storing information on, or reading it
  from, a person's device needs consent unless it is *strictly necessary* for a service the person
  explicitly asked for. The EDPB's Guidelines 2/2023 (final v2, October 2024) say the article is
  not limited to cookies: it covers any information an app makes the device send, which includes
  software telemetry and a stored installation UUID. Whether the result is anonymous does not
  matter for 5(3); the act of reading and sending does.
- **GDPR**: an installation UUID is pseudonymous, not anonymous, so it is personal data (Breyer,
  C-582/14, for identifiers that can be linked; SRB v EDPS, 2025, keeps pseudonymised data personal
  for whoever holds the link). The IP address Sentry sees on ingest is personal data too. The legal
  basis for error reports can be legitimate interest (art. 6(1)(f)): fixing defects in software the
  person runs, with minimal data, a notice and an easy objection (the switch).

**Plain answer.**

- **Error and crash reports on by default: defensible**, with a residual ePrivacy risk. The data is
  minimised, the purpose is keeping the software the person installed working (the closest thing to
  "strictly necessary" a client-side report gets), the notice is shown before anything is sent, and
  the switch is one click. This is what VS Code, Zed and Syncthing do, and no authority has acted
  against crash reporting of this kind. The residual risk is that a strict reading of 5(3) (EDPB
  §53, the DSK) wants consent even for crash reports; it is real but low for minimised reports.
  The installation id raises it a little: it is the one field that makes reports linkable over
  time. It stays, as decided, on error events only, never on usage, regenerable, and never
  combined with the IP (which Sentry is told not to store).
- **Usage analytics on by default: not defensible with confidence in the EU.** Counting which screens
  and features are used is not strictly necessary for the service, so ePrivacy wants consent no
  matter how anonymous the output is. The audience-measurement exemptions are narrow: the AEPD's
  guide on analytics (January 2024, under LSSI art. 22.2) and CNIL's both cover a *website or mobile
  app* measuring its own audience, with anonymous statistics only, daily or hourly aggregation, no
  reuse by the provider, an id that lives at most 13 months and an audited configuration. Desktop
  or self-hosted server software is not named; applying it there is by analogy and untested. The
  German DSK (OH Digitale Dienste, 2024) refuses any blanket exemption for measurement and says
  unique ids are "only in a few cases" strictly necessary. Go's toolchain, which faced the same
  question with aggregated counters, moved to opt-in. The EU's Digital Omnibus (November 2025)
  proposes consent-free aggregated measurement, but it is not law; do not design on it.

**Compliant variant (recommended): usage is opt-in, everything else stays as decided.** The
first-run notice asks once, with the usage switch off; errors, the log lines around them and the
sampled performance are on. When a person turns usage on, it is still counted the way the owner
decided, without identity: counters aggregated per day on the machine and sent once a day with no
installation id (see [usage counts](#usage-counts)). That keeps the decision "counted without
identity" and changes only who flips the switch (Q1).

Other obligations, whatever Q1's answer:

- A privacy notice ([telemetry.md](../telemetry.md), linked from the app) naming the controller (the project
  owner), the processor (Sentry, Functional Software Inc., under its DPA), the purposes, the data,
  retention (Sentry's default 30/90 days per plan) and how to object.
- Sentry's org in the **EU data region** (`de.sentry.io`) if possible, and "Prevent storing IP
  addresses" on every project, plus an Advanced Data Scrubbing rule removing `$user.geo.**`
  (Sentry still derives a location from the IP otherwise). The region (Frankfurt, `de.sentry.io`)
  is chosen when an org is created and cannot be changed; moving means a new org with new DSNs and
  no data migrated. DSN keys themselves are stored in the US either way. Spike S3 checks where
  `jose-garrido-dev` lives (Q4). Transfers rely on Sentry's DPA, SCCs and the EU-US Data Privacy
  Framework.
- No transfer of telemetry to anyone else, and no product analytics service besides Sentry.

## What never leaves a machine

Claudio holds Claude credentials, private code and transcripts. None of the following may appear
in any event, breadcrumb, span, log or attachment:

- prompts, transcripts, tool inputs and outputs, a model's answer, the CLI's stderr;
- file contents, diffs, commit messages, branch names, repository and project names, work item and
  chat titles, orchestration and agent names, document text;
- paths that are not inside Claudio's own install directory (they carry the home, the user name and
  repo names);
- tokens and secrets of any shape (Claudio's API token, `sk-ant-…`, OAuth tokens, `gh`/`glab`
  tokens, webhook secrets, the LAN certificate, mesh keys), cookies, `Authorization` headers;
- emails, account ids and names, the mesh `instanceId`, device ids and names, peer names;
- hostnames, IPs, URLs other than Claudio's own route templates, the environment, `argv`;
- SQL text, request and response bodies, query strings, memory dumps.

### An allow-list, not a deny-list

A deny-list filter on Sentry's event leaves every field nobody thought of. Instead, every event is
**rebuilt from nothing** by one function, `toTelemetryEvent(raw)`, which copies only these fields:

| Field | Rule |
|---|---|
| `release`, `environment` | From the build (see [release](#release-wiring)) |
| `tags.distribution` | `desktop` · `docker` · `docker-headless` · `source` |
| `tags.component` | `server` · `web` · `desktop-shell` · `desktop-daemon` · `mcp` |
| `tags.shell`, `tags.payload` | The two versions on the desktop, where a payload update can run a newer server in an older shell |
| `contexts.os`, `contexts.runtime` | OS name and major version, architecture, Node/Electron/browser name and major. No kernel string, no hostname (Sentry's Node SDK sets `server_name` to `os.hostname()` by default; it is dropped). |
| `user.id` | The installation id, on error events only, never on usage |
| `event_id`, `platform`, `level`, `timestamp` | What Sentry needs to read an event: 32 hex digits, `node` or `javascript`, an enum, a time of this century |
| `exception[].type` | An error class of Claudio's source or a built-in one, else `Error`: the name is a property anybody can set |
| `exception[].code` | Node's `E[A-Z0-9_]+`, or a Claudio error code from the shared registry (`ApiRequestError.code`, `terminal.<reason>`, `forward.<reason>`…), collected from the source with the templates, else absent. The caught error's code is also `tags.code`, because Sentry has no field for it to search |
| `exception[].value` | The message through the [scrubber](#the-message-scrubber) |
| `stacktrace.frames[]` | `filename` rewritten to `app:///<bundle>.mjs` when inside the install directory, `node:` for Node internals, `<external>` otherwise; `function` (identifier regex), `lineno`, `colno`, `in_app`. No `vars`, no `context_line` (Sentry fills context from the uploaded source maps, which are public code). |
| `debug_meta.images[]` | `type: 'sourcemap'`, `debug_id` (a UUID) and `code_file`, rewritten exactly like the frames' `filename`: debug IDs are how Sentry pairs a frame with its source map (C3) |
| `tags.route` | The Fastify route template (`GET /chats/:id`) or the React Router pattern, and only one that is in the source: a visited path has the same shape. Never a URL |
| `tags.area` | A closed enum (`chats`, `orchestrations`, `flow`, `harnesses`, `terminal`, `mesh`, `updates`, `accounts`…) |
| `tags.status` | HTTP status, when there is one |
| `tags.dom_conflict` | On a page's `NotFoundError` from `removeChild` or `insertBefore`, the shape React throws when something else replaced the nodes it owns: `translator` when Chrome's translator marked the page (a `translated-ltr`/`-rtl` class on `<html>`, or a `<font>` in it), else `unknown`. A tag and not a drop, because a bug of Claudio's can take the same shape (CLAUDIO-2) |
| `breadcrumbs[]` | At most 30: log lines from the ring buffer and navigations as route templates, each through the scrubber; `level`, `category` from an enum, `timestamp` |
| `sdk` | A constant: `{ name: 'claudio', version: '1', settings: { infer_ip: 'never' } }`. Without it Sentry's Relay fills a JavaScript event's `user.ip_address` from the connection it came over |
| `fingerprint` | Type + code + top in-app frame, computed and never copied. In a web chunk the frame is the file without its hash, because hashes and minified names change in every build |

Everything else (request, headers, cookies, extra, contexts not listed, modules, threads,
attachments, `server_name`, `sdk.integrations` detail) is absent because nothing copies it. Spans
follow the same rule: a transaction keeps its name (a route template), its trace and span ids, `op` from an allow-list
(`http.server`, `ui.load`, `ui.navigation`, `task`), status and timings; span `data` and
`description` are dropped.

### The message scrubber

The scrubber (`createScrubber`) is pure and shared by Node and the browser. It does not filter a text: it
matches the text against the **templates** of Claudio's own messages and prints the template's wording
(C1). Keeping known words instead leaves ordinary prompts readable, because prompts are made of
ordinary words ([S4](#s4-the-vocabulary-lets-prompts-through-templates-do-not)).

1. Take the first line, at most 300 characters once scrubbed.
2. Find the template with the most literal text that matches the whole line. Print its literal text and
   treat what each hole holds the same way, to four levels, so an `ENOENT…` inside a message of ours
   stays readable. A template needs two literal words, or three when it opens with a hole.
3. Where nothing matches, replace structure: URLs → `<url>`; emails → `<email>`; IPv4/IPv6 → `<ip>`;
   paths → `<path>`, except under Claudio's install directory, which becomes `app:///…`; UUIDs and hex
   runs of 8 or more → `<id>`; numbers of 4 or more digits, spaced or not → `<n>`; quoted text → `<str>`
   inside its quotes; anything shaped like a secret → `<secret>`; JSON fragments → `<json>`. **Every
   remaining word becomes `<w>`.**

What survives is text from public source, a placeholder, ASCII punctuation or a number of up to three
digits. The cost is unknown wording: a third party's message is reduced to `<w>`, and its type, code and
stack still locate it.

The templates are the string and template literals in errors, log calls and `message`/`reason`/`detail`/
`error` properties, with a hole for each `${…}`, plus Node's system errors and a short list for V8,
`fetch`, SQLite and the module loader. `packages/telemetry/scripts/source-facts.mjs` collects them, with the
error codes, error classes and routes, and `bundle.mjs` puts them in the bundle: the list is generated by the build
and **not checked in**, because every reworded message would change it, so it needs no drift check. A run from source has an
empty list and hides every word. The browser and the MCP server apply only step 3's structure and keep
the words: their events go to the person's own server, which applies the templates before it stores or
sends anything.

The log ring buffer (the "warn/error lines around a failure") keeps the last 50 `warn` and `error`
lines of the process in memory, already scrubbed, and attaches up to 30 to an error event as
breadcrumbs. Nothing is sent as a standalone log line, so Sentry Logs is not used for them.

### Where the guard runs

1. **In each process's transport** (C2): `rebuildEnvelope` rebuilds the envelope from its one event, so an
   attachment on a scope, a log, a session or a span sent on its own never reaches the wire. A
   `beforeSend` alone does not stop them: an attachment left although the event beside it had been
   rebuilt (S1). The SDK's hooks (`beforeSend`, `beforeSendTransaction`, `beforeBreadcrumb`) still
   run the rebuild, as the first of two passes. The SDK is also configured to collect nothing on its own:
   from JS SDK v11, `sendDefaultPii` is gone and an **unset `dataCollection` collects everything** (user
   and IP, cookies, headers, request and response bodies, query strings), so every init passes an
   explicit `dataCollection` with all of it off, and a unit test asserts the options object.
2. **At the server's one egress**, again: every envelope that arrives from the web, the MCP server or
   the desktop's spool is parsed and rebuilt with the same function before it is stored or sent. An
   old web bundle cached in a phone, or a bug in one process's hook, is caught here.
3. **At Sentry**, as a last net: server-side data scrubbing on, IP storage off, and Advanced Data
   Scrubbing rules for `<home>`-like paths and token prefixes.

A **canary corpus test** plants a home path, a user name, an email, an `sk-ant-` token, a repo name,
a hostname, an IP, a prompt sentence and a chat title into every field of an error event and of a
transaction, beside every object in them, and into the holes of every template, and asserts that
none survives, plus a property test with random strings around the canaries. It runs in `test-others`.

## The end-state design

### One package

A new package, `packages/telemetry` (`@claudio/telemetry`), depending on `@claudio/shared` at most:

- `consent.ts` — resolves the level from the layers (below), `DO_NOT_TRACK` and CI;
- `install-id.ts` — reads, creates and regenerates `<data>/telemetry.json`;
- `event.ts`, `envelope.ts`, `scrub.ts`, `frames.ts` — the allow-list (browser-safe);
- `source-facts.ts` — empty in the source, replaced in a bundle by what `scripts/source-facts.mjs` collects;
- `node.ts` — the Node adapter: lazy SDK init, the process-guard hook, the log ring buffer;
- `browser.ts` — the browser adapter for `apps/web`;
- subpath exports, so `apps/web` never pulls Node code.

`packages/core` and `apps/desktop` depend on it; `apps/web` imports `@claudio/telemetry/browser`.
The SDK packages are imported **lazily** (`import()`), only when telemetry is on, so an
installation that turned it off never loads them, and so the bundle smoke must exercise the import
([release](#release-wiring)).

### Consent and identity: where they live

Both are settings-shaped documents, so both are JSON files (CONTRIBUTING); nothing here is a stream
except the outbox and the counters.

- **The level** is a layered app setting in `app-settings.json`, beside `setupSeen`, with the usual
  environment layer that wins and shows read-only in the UI:
  - `telemetry: 'off' | 'errors' | 'all'` — `errors` is error and crash reports, the log lines
    around them and sampled performance; `all` adds usage counts. VS Code's levels, cut to what
    Claudio collects. Default `errors` (with Q1's recommendation; `all` if the owner keeps usage on
    by default).
  - `telemetryNoticeSeen: boolean`, default `false`, kept on the server like `setupSeen` so a phone,
    a second browser and the desktop do not each show the notice.
  - Environment: `CLAUDIO_TELEMETRY` (`off`/`errors`/`all`). `DO_NOT_TRACK` set to anything but
    `0`/`false` forces `off`. `CI` set (or the `ci-info` list: `GITHUB_ACTIONS`, `GITLAB_CI`,
    `BUILDKITE`…) forces `off`. Either shows in the UI as "Off, set by `DO_NOT_TRACK`".
  - No DSN built in (a source build, `pnpm dev`, a fork) means off, whatever the setting.
- **The installation id** is `<data>/telemetry.json`: `{ installId, createdAt }`, a random UUID made
  on the first start with telemetry on, written atomically like `instance.json`. It is **not**
  `instance.json`'s `instanceId`: that id is the server's identity to every paired device
  (`packages/core/src/meta.ts`), so reusing it would link telemetry to mesh identity and could never
  be regenerated without breaking pairings. Regenerating writes a new UUID and drops the outbox.
  An unreadable file is replaced (unlike `instance.json`, nothing depends on this id).
- **The outbox** is a SQLite table in `packages/core/src/db.ts`, with a migration:
  `telemetry_outbox(id, created_at, kind, payload, state, sent_at)`, `kind` in `error`, `transaction`,
  `usage`; `state` in `queued`, `sending`, `sent`, `dropped`. It is the send queue and also the ledger
  the "what we send" page reads. Pruned to 7 days and 200 rows. Two processes share a data directory
  (the desktop window and its daemon's server, or the API and the launcher), so the sender claims
  rows with a guarded update (`UPDATE … SET state = 'sending' WHERE id = ? AND state = 'queued'`),
  as `flow.ts` does for its claims.
- **Usage counters**: `usage_counts(day, name, count, PRIMARY KEY (day, name))`, incremented with an
  upsert; `name` from a closed enum in `packages/shared` (`USAGE_COUNTERS`: one per screen and per
  feature start, never a free string).

### Contract (`packages/shared/src/types.ts`)

- `AppSettingValues`: `telemetry: TelemetryLevel`, `telemetryNoticeSeen: boolean`; `APP_SETTING_ENV`
  gains `CLAUDIO_TELEMETRY` (`telemetryNoticeSeen` takes `CLAUDIO_TELEMETRY_NOTICE_SEEN`, for images
  that start pre-acknowledged).
- `TelemetryLevel`, `TelemetryState` (`GET /telemetry`: level and its source, `noticeSeen`,
  `installId`, the web's `dsn`, `release`, `environment`, sample rates, `forcedBy?: 'env' | 'do-not-track' | 'ci' | 'no-dsn'`),
  `TelemetryLedgerEntry` (`GET /telemetry/sent`), `USAGE_COUNTERS`.
- Routes (each with a summary and tag in `apps/api/src/openapi/routes.ts` and a row in
  `docs/rest-api.md`, then `pnpm --filter @claudio/api openapi:schemas`):
  - `GET /telemetry`, `PUT /telemetry` (level, `noticeSeen`);
  - `POST /telemetry/install-id` (regenerate);
  - `GET /telemetry/sent` (the ledger, newest first);
  - `POST /telemetry/envelope` (the tunnel, below);
  - `POST /telemetry/usage` (`{ name }` from `USAGE_COUNTERS`, counted only at level `all`).
- The forward gateway refuses `/api/telemetry/*` (`403 forward.device-forbidden`): a person's
  browser on device A must never use device B's egress or change B's consent.

### One egress: the server's tunnel

Every event from a browser (desktop window, LAN, phone, tunnel) goes to `POST /api/telemetry/envelope`
on the server that served the page, using the Sentry browser SDK's `tunnel` option with a relative
URL. Reasons:

- the CSP stays `connect-src 'self'` (`apps/api/src/app.ts`, `contentSecurityPolicy`);
- a phone never talks to a third party, and ad blockers do not drop the events;
- the browser does not need the installation id: the server stamps `user.id` when it rebuilds;
- the server re-applies the allow-list and the consent of *this* installation;
- one place holds the rate limits.

The route sits behind the normal guard (a signed-in person or the desktop's token), accepts only
`event` and `transaction` items, at most 200 KiB and 30 envelopes a minute per client, checks the
DSN in the envelope header against the web project's, and forwards with no client IP and no
`X-Forwarded-For`. Errors on the sign-in page, before a token exists, are kept in the page's memory
and sent after sign-in, or lost; an unauthenticated tunnel would be an open relay on the LAN.

### Which SDK in each process

| Process | SDK | How it reports |
|---|---|---|
| **API server** (`server.mjs`, `api.mjs`) | `@sentry/core` v11 with a small `fetch` transport (C4, [S1](#s1-sentrycore-11290-with-a-fetch-transport)), initialised lazily: a `ServerRuntimeClient` with a scope of its own and no global `init`, an explicit list of integrations (event filters, linked errors, dedupe), `dataCollection` all off, `traceLifecycle: 'static'`; no bundler plugin instrumentation. | `installProcessGuards` (`packages/core/src/launcher/process-guards.ts`) also hands the error to telemetry, so Sentry never installs its own `uncaughtException` handler and never changes the process's "goes on" behaviour. A Fastify `onError` hook reports 5xx with the route template. Performance: a manual span per request in `onRequest`/`onResponse` named by `routeOptions.url`, sampled (`tracesSampleRate` 0.02). v11's auto-instrumentation is a build-time transform through `@sentry/bundler-plugins`; it is not used, because it would record SQL, URLs and outgoing calls that the allow-list drops anyway, and error capture does not need it. No request sessions (each request would count as one); `processSessionIntegration` only if crash-free rates prove useful. |
| **Web** (`apps/web`, also the Electron renderer and phones) | `@sentry/react` with `tunnel: '/api/telemetry/envelope'`, browser tracing at 0.02 with React Router route names, no Replay, no console capture, no fetch breadcrumbs. | A root `ErrorBoundary` and `WidgetBoundary` report; `window.onerror` and `unhandledrejection` through the SDK. Config from `GET /telemetry`. |
| **Desktop shell** (Electron main) | `@sentry/core` in the main process, as the server, not `@sentry/electron`. | `render-process-gone` and `child-process-gone` (reason, exit code), the shell's own errors, and the server failing to start. `@sentry/electron` (v8, Electron 35+) is refused for now: its value is native minidumps, which are memory snapshots that can hold prompts and tokens; on Linux it does not catch native crashes of `child_process` children, which is how the server runs; its renderer half cannot serve the same web bundle on a phone; and it adds `LocalVariables` by default. |
| **Desktop daemon** | `@sentry/core`, as the shell. | It sees the server's exits and backoff; it reports "server exited N times" with the exit code and the scrubbed last log lines. |
| **MCP server** (`mcp.mjs`) | `@sentry/core` with its `fetch` transport pointed at `$CLAUDIO_API_URL/api/telemetry/envelope` and the bearer token; consent read from `GET /telemetry`. | Through the server, so it adds no egress. |
| **terminal-host**, **guard**, **launcher**, **cli** | None. | The guard runs per tool call and must stay fast; the others are supervised: the server's host client and the launcher record an abnormal exit (code, signal, scrubbed stderr tail) and the server reports it. A launcher that rolls back a payload that failed to boot writes a marker the surviving server reports on its next start. |
| **Mesh daemon** (Rust) | None in v1. | It is built `panic = "abort"`, stripped and size-optimised (`Cargo.toml`, `profile.dist`); the `sentry` crate would add an HTTP and TLS stack. Instead a panic hook writes one structured line (`claudio-mesh panic at <file>:<line>: <message>`, crate paths only) to stderr, and the supervisor (`packages/core/src/mesh/supervisor.ts`), which already reads stderr and exits, reports it. The `sentry` crate with `sentry-cli debug-files upload` stays a later option if panics need native stacks. |

**Before the notice is seen.** Reports are sent from the first start (Q3, answer b), so an
installation whose UI never opens is heard too. `telemetryNoticeSeen` only decides whether the notice
shows; there is no `held` state. Turning telemetry off drops what waits, ends the request under way and
forgets the log lines kept.

**Client-side caps**, so one broken install cannot spend the quota: the same fingerprint at most
once an hour per installation; at most 20 error events an hour and 100 a day; transactions at most
200 a day; the sender batches and backs off on 429 using Sentry's rate-limit headers. The caps are
counted in `telemetry_admitted`, a table of its own, because the ledger keeps 200 rows and a restart must
not reset them.

### Usage counts

Only at level `all`. The web posts `POST /telemetry/usage` on a screen view or a feature start with a
name from `USAGE_COUNTERS`; the server increments `usage_counts`. Once a day the sender sends the
previous days' rows as Sentry **Application Metrics** (`Sentry.metrics.count(name, value)`, GA
since May 2026, 5 GB included on every plan) with only `release`, `distribution` and the day as
attributes: **no installation id, no timestamp finer than the day**, and deletes the rows. Metrics
are trace-connected, so `beforeSendMetric` strips any trace link. Spike S3 checks that daily
counts with a value sum correctly in Sentry's explorer; the fallback is one Sentry log record per
day with the counters as numeric attributes. The old 2024 custom-metrics product is a different,
retired thing.

### The headless image

- `CLAUDIO_TELEMETRY` and `DO_NOT_TRACK` are the switches; both are documented in `docs/deploy.md`
  and in the image's `README` section.
- Default (Q2, recommended): `errors`, with a banner in the log at every start, Next.js-style:
  `Claudio sends anonymous error reports to fix defects (no prompts, code, paths or names). See
  https://…/docs/telemetry.md. Turn it off with CLAUDIO_TELEMETRY=off or DO_NOT_TRACK=1.`
- Usage stays off in the image unless `CLAUDIO_TELEMETRY=all`: there is no screen to ask on.
- The full (non-headless) image behaves as the desktop: the notice shows in its web UI.

### Collaborators and mesh peers

Each installation decides for itself. Nothing about another person reaches an event: the allow-list
has no field for a peer, a device, a shared project or a person, and the forward gateway refuses
the telemetry routes. An error on device B caused by a request forwarded from A is B's event under
B's consent, tagged only `forwarded: true`. Telemetry never travels over the mesh.

### Release wiring

- **Names.** `release` is `claudio@<version>` for tagged releases and `claudio@<version>+<sha>` for
  `edge` images; `environment` is `production`, `edge` or `development`. No `dist`: Sentry's debug
  IDs match each file to its map, so the three builds of one version (desktop, image, server bundle)
  need no further split.
- **The DSN** is public by design (Sentry's docs ship it in every browser bundle); it is set at build
  time from a repository *variable* (`CLAUDIO_TELEMETRY_DSN_*`) through esbuild's and Vite's
  `define`. A build without it has no telemetry. Three Sentry projects, so each has its own key and
  rate limit: `claudio-server` (server, daemon, shell, MCP), `claudio-web`, and later
  `claudio-mesh` if the Rust SDK comes. An operator may set `CLAUDIO_TELEMETRY_DSN` at run time to
  send to their own Sentry instead.
- **Abuse limits.** Sentry says a DSN is safe to publish because it only allows submitting events.
  Per-key rate limits and filtering by release are Business-plan features, so on Developer or Team
  the limits are Claudio's own: the client caps below, the tunnel's limits on every browser event,
  spike protection (Team), inbound filters (browser extensions, crawlers, IP ranges, message
  text), and key rotation in a release if a key is abused (the old key then rejects). "Allowed
  domains" is useless here: everything arrives from servers, LAN addresses and loopback.
- **Source maps.** After `apps/api/scripts/bundle.mjs` (esbuild, `sourcemap: true`) and the Vite
  build (`sourcemap: 'hidden'`), run the Sentry CLI's inject on the output, then its upload with
  `--release claudio@<version>`, then delete the `.map` files before packaging, signing the server
  bundle or building the image. Sentry CLI v4 renamed the binary to `sentry` (`sentry sourcemap
  inject`, `sentry sourcemap upload`); the workflow pins the CLI version and t8 checks the names
  against it. The CLI route is preferred over `@sentry/bundler-plugins` (`/esbuild`, `/vite`):
  it keeps `bundle.mjs` free of Sentry and works the same for both builds; the plugin's own
  telemetry would also have to be turned off. Inject runs **before** the bundle
  guard and the signature, so the signed and smoked bytes are the shipped bytes. A
  `SENTRY_AUTH_TOKEN` (org token, `project:releases` only) lives in the `release` environment.
  Spike S2 checks whether the image, desktop and server-bundle builds of one commit give identical
  bytes; if they do, one upload covers all three, otherwise each job uploads its own.
  Releases are created in the jobs that upload, and set-commits and finalize run in `publish`.
- **The bundle smoke** (`scripts/bundle-smoke.mjs`, PR #348) gains one check: it starts the copied
  `server.mjs` with `CLAUDIO_TELEMETRY=errors`, `CLAUDIO_TELEMETRY_NOTICE_SEEN=1` and a DSN pointing
  at a fake ingest it serves on loopback, triggers a test error, and asserts that one envelope
  arrives, rebuilt (no hostname, no path outside the install). That loads the lazy SDK import from
  the shipped bundle, which is exactly the 0.24.0 failure mode ([[decisions/test-the-bundle.md]]).
  Everywhere else `CI` turns telemetry off, so no test or e2e run sends anything. The smoke
  itself runs in CI, so it starts the server without the CI variables (`ciVariable` names them).

### "What we send"

- **`docs/telemetry.md`**, public: what is sent at each level, what never is, an example event of
  each kind in full JSON, the switches, retention, controller and processor, and how to ask for
  deletion (by installation id).
- **In the app**, Settings → General → *Diagnostics and usage* → *What we send* (a detail screen,
  `/settings/general/telemetry`): the installation id, the level and its source, and the ledger
  (`GET /telemetry/sent`): each event as it was sent, with its state (waiting, sent, dropped), expandable
  to its exact JSON. A "Send a test report" action fills the ledger with a test event so a person can
  inspect one before anything real happens.

### The notice and the Settings row (design, described only)

Following [[design-system.md]] and the `claudio-ui` skill; built and reviewed with `/ui-review`.

- **First run (new installs).** The setup assistant's first step carries a short paragraph under its
  intro: what is sent, what never is, a link *What we send*, and two `Switch` rows from
  `components/controls`: *Error reports* (on) and *Usage counts* (off, per Q1). Finishing or
  skipping the assistant sets `telemetryNoticeSeen`.
- **Existing installs** (the assistant never comes back): a one-time `.notice` card at the top of
  Home, `--info` tone with its icon, no illustration (it sits next to live data), no gradient (it is
  not the zone's primary action). Text, then *Turn off*, *What we send* and *Got it*. Any of the
  three sets `telemetryNoticeSeen`. On a phone the actions stack, each at least 44 px.
- **Settings → General**, a new section `privacy` after `updates` (`settingsGroups.ts`), titled
  *Diagnostics and usage*: two `PrefRow`s with `Switch` (*Error reports* — "Errors, the log lines
  around them and a sample of timings"; *Usage counts* — "Which screens and features are used,
  counted per day without your id"); the usage switch is disabled while error reports are off. A
  value set by the environment shows read-only with the variable's name, as other layered settings
  do. A row *Installation id* with the id in Geist Mono and *Regenerate* (a confirm dialog). A row
  linking to *What we send*.
- Copy through i18n with `en`/`es` parity and the glossary (*Informes de errores*, *Recuentos de
  uso*, *Qué enviamos*). No status colour for "on": it is not a state of health.

## Risks

| Risk | Mitigation |
|---|---|
| A leak of a prompt, path or token through an event | Rebuild by allow-list in the transport, scrubber that prints only Claudio's own templates, re-scrub at the egress, Sentry scrubbing, canary corpus test; no minidumps, no request data, no local variables. |
| Usage on by default challenged under ePrivacy, or a community backlash (Go, Audacity) | Usage opt-in (Q1), one daily aggregate without id, public `docs/telemetry.md`, in-app ledger. |
| The SDK does not load from the bundle (0.24.0 again, in the very tool meant to catch it) | Lazy import exercised by the bundle smoke against a fake ingest; S1 before anything else. |
| Sentry's handlers change process behaviour (exit on uncaught exception) | `defaultIntegrations: false`; errors reach Sentry through `installProcessGuards`. |
| Quota exhausted by one broken install or by a fork reusing the DSN | Client caps, per-key rate limits, spike protection, inbound filter on release, key rotation. |
| The free plan (5 k errors a month, one user, 30-day lookback) is too small | Team plan (29 USD a month, 26 billed yearly: 50 k errors, 5 M spans, 5 GB logs, unlimited users, 90-day lookback, spike protection and spend caps); Q4. |
| A Sentry SDK default that collects more than expected (v11's unset `dataCollection` collects everything) | Explicit options asserted by a unit test; the rebuild drops what the options miss; the bundle smoke's fake ingest asserts the shape of a real envelope. |
| The installation id makes error reports linkable (personal data) | Error events only, never usage; regenerable; IP and geo not stored at Sentry. |
| Two processes sending the same outbox rows | Guarded claim on `telemetry_outbox`; shell and daemon spool to the server when it answers. |
| A phone's cached old web bundle sends an old event shape | The server rebuilds every envelope; unknown shapes are dropped. |
| Sentry org in the US region | S3 checks; a new EU org if needed (Q4). |
| Startup time or bundle size | Lazy import only when on; S1 measures. |

## Spikes

- **S1 — the SDK in the bundle.** `@sentry/node` v11 (explicit integrations, `dataCollection` off,
  no bundler plugin) vs `@sentry/core` with a `fetch` transport: loads lazily from `server.mjs` under
  `ELECTRON_RUN_AS_NODE`, size added to the bundle, cold-start cost, no process handlers installed,
  the bundle guard stays clean, and the envelope a fake ingest receives has nothing beyond the
  allow-list. Pick one.
- **S2 — identical builds.** Build the server and web bundles in the desktop job, the image and the
  server-bundle job from one commit; compare bytes and the debug IDs the CLI's inject writes.
- **S3 — the Sentry org.** With the Sentry CLI: the org's region and plan, projects, inbound
  filters, spike protection; send one test metric count and one log record with numeric attributes
  and check that each can be summed per day.
- **S4 — the scrubber on real text.** Run `scrubMessage` over this machine's own server logs (locally,
  nothing sent) and measure: canaries that survive (must be zero) and how readable the remaining
  messages are; tune the vocabulary.

### Result of S3 (2026-12-23)

**S3 — the Sentry org (coordinator, 2026-12-23, with the Sentry CLI 4.9.0).**
- **The org.** `jose-garrido-dev` is in the EU region (`https://de.sentry.io`), was created on 2026-12-23 and is on the free Developer plan. Before this work its projects were `queconste` and `queconste-fetcher`. The coordinator created project `claudio` (id 4512653216120912) with these settings:
  - the scrubber and its defaults on;
  - IPs scrubbed;
  - minidumps not stored;
  - sensitive fields `prompt`, `transcript`, `token`, `authorization`, `cookie`, `email`, `path`, `cwd`, `home`;
  - no default alert rules.
- **Logs can be summed per day.** One log record was posted to the public DSN as an envelope item `log`, with `content_type application/vnd.sentry.items.log+json`, the string attribute `claudio.usage.feature` and the integer attribute `claudio.usage.count = 3`. Ingest answered 200. About 40 s later this query returned `sum = 3, count() = 1`:
  ```
  GET organizations/jose-garrido-dev/events/?dataset=logs&field=sum(tags[claudio.usage.count,number])&query=claudio.usage.feature:s3-spike
  ```
  `events-timeseries` with `interval=1d` serves the same sum per day. The ingestion delay reported was about 60 s.
- **The conclusion.** Opt-in usage counts are sent as log records with numeric attributes, one record per feature per day, and are summed in Discover/Explore with `sum(tags[<attr>,number])`. No separate metrics product is needed, which suits the free plan. The test record carries `sentry.release = s3-spike` and is harmless.

### Results of S1, S2 and S4 (2026-12-23)

Run on Linux x64 with Node 24.22.1 and the desktop's Electron 45.2.3. Nothing was sent to Sentry: a
fake ingest on loopback received the events. The spike code is not in the repository.

**The plan's design needed four changes.** The owner approved all four on 2026-12-23, and the sections
above state them.

| # | Change | Why |
|---|---|---|
| C1 | `scrubMessage` step 3 matches Claudio's own message **templates** instead of keeping vocabulary words | With the vocabulary, 9 of 10 ordinary prompt sentences stay readable (S4) |
| C2 | The rebuild runs in the **transport**, not only in `beforeSend` | An attachment on the scope reaches the wire although `beforeSend` rebuilt the event (S1) |
| C3 | Add `debug_meta.images[]` to the allow-list: `type: 'sourcemap'`, `debug_id` (a UUID) and `code_file`, rewritten exactly like the frames' `filename` | Debug IDs are how Sentry finds the source map; without this field stacks stay unmapped (S2) |
| C4 | The Node processes use `@sentry/core`, not `@sentry/node` | See S1 |

#### S1: `@sentry/core` 11.29.0 with a `fetch` transport

Both candidates load lazily from a copied `server.mjs`, under Node and under `ELECTRON_RUN_AS_NODE`,
and the bundle guard (from PR #348) reports nothing new for either.

| | `@sentry/node` | `@sentry/core` |
|---|---|---|
| Added to `server.mjs` (14.2 MB) | 1,224 kB, 276 kB gzip | 177 kB, 44 kB gzip |
| First load and init, median of 9 | 78 ms, 4.8 MB RSS | 8 ms, 0.1 MB RSS |
| Hostname in the event | Yes, unless `includeServerName: false` | No |
| `Module.prototype._compile` patched | Yes, unless `enableRuntimeChannelInjection: false` | No |
| Process listeners added | `beforeExit` (two; one with client reports off) | None |
| With `SENTRY_DEBUG` in the environment | Writes 9 lines to stdout, which `mcp.mjs` uses for JSON-RPC and `server.mjs` for `CLAUDIO_READY` | Ignored |

- **Shape to build:** a `ServerRuntimeClient` from `@sentry/core/server` with a `Scope` of its own,
  `createStackParser(nodeStackLineParser())`, the integrations `eventFilters`, `linkedErrors` and
  `dedupe`, `sendClientReports: false` and `traceLifecycle: 'static'`. No global `init`.
- **Import named exports.** `await import('@sentry/node')` defeats tree shaking (1,470 kB). Put the
  static imports in a module of our own and import that module lazily.
- **Lazy means not run, not absent.** esbuild inlines the SDK in the one file, so an installation with
  telemetry off still carries the 177 kB. The compile time did not measurably change.
- **`dataCollection`:** the query-string key is `urlQueryParams`. The SDK exports
  `ExhaustiveDataCollection`; use `satisfies ExhaustiveDataCollection` so a new category breaks the build.
- **Spans stream by default in v11.** They leave as `span` items, which skip `beforeSendTransaction` and
  which the tunnel refuses. `beforeSendSpan` cannot drop one: its type has no `null`. Set
  `traceLifecycle: 'static'` in the server and in the web. On the server, build the request's
  transaction by hand and pass it to `captureEvent`; that worked and needs no tracing code.
- **Raw events do carry paths and emails** (messages and `filename`), as expected: the rebuild is what
  removes them. After a rebuild the envelope holds only our fields plus `event_id` and `sent_at`.
- **Proxies:** `fetch` does not use `http_proxy` by default, and `@sentry/node`'s transport does. An
  installation behind a proxy may not report.
- **For the web (sizes minified, gzip):** `@sentry/react` with tracing 55 kB, errors only 31 kB, a bare
  `BrowserClient` 23 kB, the whole namespace 153 kB. In static mode the SDK names page loads after
  `location.pathname`, which holds ids, so the name must become the route pattern. This was read in the
  SDK's source, not run in a browser.

#### S2: the builds are not identical, so each job uploads its own maps

One commit was built twice: as the desktop job does (Node 22, whole workspace) and as the
Dockerfile's `build` stage does (Node 26, its `COPY` order, another path). The second ran outside
Docker because the disk had 3 GB free. The server-bundle job builds that same stage, so it was not
built separately.

| Output | Bytes | Debug IDs |
|---|---|---|
| Web, 601 scripts | Same code; the map of `Transcript-*.js` differs | 600 the same, 1 different |
| `server.mjs`, `api.mjs` | Different | Different |
| `mcp.mjs` | Different | Different |
| `cli`, `guard`, `launcher`, `terminal-host` | Same | Same |

- **`server.mjs` and `api.mjs`:** `debug` optionally requires `supports-color`. The desktop job finds it
  through `apps/desktop`'s dependencies and bundles it; the image build does not.
- **Those two and `mcp.mjs`:** `inlineQuickjsWasm` writes the build machine's absolute path into the bundle.
- **Both have a small fix in `bundle.mjs`:** `external: ['node-pty', 'supports-color']`, and a path-free
  module name (`quickjs-wasi/quickjs.wasm`) in the plugin. With them all seven files and their maps
  were byte-identical.
- **The web's one map changes on every build**, even on one tree: Rolldown writes random references into
  `sourcesContent`. One upload can therefore never cover every build.

For t8:

- Each job that builds also injects and uploads. In Docker, inject in the `build` stage, move the maps
  out, and export them through a `scratch` stage like `bundle-export`, so the token never enters the build.
- `sentry sourcemap inject <dir>` and `sentry sourcemap upload <org>/<project> <dir>` are the right names in
  CLI 4.9.0. Inject keeps `cli.mjs`'s shebang line first, and `cli.mjs --help` still ran.
- Use esbuild's `sourcemap: 'external'`, not `true`: the CLI still pairs the maps and no dangling
  `sourceMappingURL` ships. The maps weigh about 55 MB (API) and 35 MB (web).
- `scripts/bundle-guard.mjs` and `scripts/bundle-smoke.mjs` are only in PR #348
  (`fix/bundle-harness-engine`), which is not in this base. t8 needs it merged first.

#### S4: the vocabulary lets prompts through; templates do not

The corpus was every distinct warning, error and plain-text line in this machine's six logs (1.26 GB,
255 distinct texts, versions 0.8 to 0.22). It was read locally and none of it is recorded here.
Canaries (paths, user, email, tokens, repository, host, IPs, branch, title, prompt) were planted in each
text in eight positions, and also used to fill the holes of today's own error templates.

| | Vocabulary (the plan) | Templates |
|---|---|---|
| Canaries surviving in real lines (32,640 cases) | 1,513, all of them the prompt sentence | **0** |
| Canaries surviving in today's error messages | 912 of 4,100 | **0** of 4,100 |
| Ten ordinary prompt sentences | 9 readable, 87 % of words | 0 readable, no words |
| This machine's project, account, user and host names | None, but the product's own name | None, but the product's own name |
| Today's error messages that keep their own words | 96 % | 99.8 % |
| Lines in the old logs that stay readable | 89 % | 39 % |

A smaller vocabulary, from error and log literals only, still leaves 8 of the 10 prompts readable. Tuning it
does not help: prompts are made of ordinary words.

**The rule that works (C1).** A generator collects the string and template literals in `new …Error(…)`,
log calls and `message`/`reason`/`detail`/`error` properties, with each `${…}` as a hole. At run time:

1. Take the first line, at most 300 characters.
2. Find the template with the most literal text that matches. Print its literal text, and treat each
   hole the same way, to four levels, so a nested `ENOENT…` stays readable.
3. Where nothing matches, apply step 2 of the plan's scrubber (structure) and turn every remaining word
   into `<w>`.

Whatever survives is then text from public source, a placeholder, punctuation or a number of up to
three digits. A template needs two literal words, so no single common word becomes a pass.

- **The cost is unknown wording.** Third-party messages (electron-updater, for example) become `<w>`.
  Most of the 61 % above is that and lines whose wording has since changed. The stack, type and code still
  locate the error. t1 can add a short list of third-party templates.
- **Size and speed:** 2,297 templates, 108 kB, 30 kB gzip; about 0.6 ms a message. Match by plain string
  search, not by regular expressions built from text.
- **Runtime errors:** build Node's from `util.getSystemErrorMap()`, plus a short list for V8, `fetch` and SQLite.
- **The generator cannot use `typescript`:** 7.0.2 ships no JavaScript API. esbuild plus espree, both
  already here, read 1,315 files in 5 s.
- **Generate the list in the bundle step** rather than check it in: every reworded error would change
  the file. Runs from source have no DSN, so they do not need it.
- **The browser** can skip the 30 kB: it applies structure only and posts to the person's own server,
  which applies the templates before storing or sending.

## Tasks

| # | Task | Depends on | Model |
|---|---|---|---|
| t0 | Spikes S1–S4, results appended to this plan. **Built** | — | opus |
| t1 | `packages/telemetry`: consent resolver (layers, `DO_NOT_TRACK`, CI, no DSN), install id, `toTelemetryEvent`, `rebuildEnvelope`, the scrubber, the template generator in the bundle step, canary and property tests. **Built** | t0 | opus |
| t2 | Contract and storage: shared types, `AppSettingValues` and `APP_SETTING_ENV`, routes with OpenAPI summaries and tags, `docs/rest-api.md` rows, schema regeneration, migration for `telemetry_outbox` and `usage_counts`, forward gateway refusal. **Built** | t1 | sonnet |
| t3 | Server: lazy init, `installProcessGuards` hook, Fastify `onError` and route spans, log ring buffer, the tunnel, the outbox sender with claims, caps and backoff, held-until-notice, abnormal-exit reports from terminal-host, launcher and mesh supervisor, headless log banner. **Built**, without held-until-notice (Q3) | t2 | opus |
| t4 | Web: `@sentry/react` from `GET /telemetry`, root `ErrorBoundary` and `WidgetBoundary`, route-named navigation spans, usage counter calls. **Built** | t2 | sonnet |
| t5 | Desktop shell and daemon: `@sentry/core`, process-gone and failed-start reports, spool through the server. **Built** | t3 | sonnet |
| t6 | MCP server through the tunnel. **Built** | t3 | haiku |
| t7 | Mesh daemon panic hook (Rust) and the supervisor's report. **Built** | t3 | sonnet |
| t8 | Release wiring: DSN variables and `define`, inject, upload and delete maps in `desktop.yml`, `image.yml` and `server-bundle.yml`, release new and finalize in `release.yml`, the bundle smoke's fake-ingest check. **Built** | t3, t4 | sonnet |
| t9 | UI: first-run step, Home notice, Settings section, *What we send* detail, i18n `en`/`es`, `/ui-review`. **Built** | t2, t4 | sonnet |
| t10 | `docs/telemetry.md` (privacy notice and example events), `docs/deploy.md` variables, README line, and the decision record of the chosen defaults. **Built** | t3, t9 | sonnet |
| t11 | Sentry setup with the Sentry CLI: projects, inbound filters, spike protection, server-side scrubbing with the `$user.geo.**` rule, IP storage off, the release token in the `release` environment | S3, owner | haiku |

### What the server task settled (t3)

- **Where it lives.** `@claudio/telemetry/node` has the `Reporter` any Node process uses, and
  `@claudio/telemetry/sentry` is the only module that touches the SDK, loaded with `import()`.
  `packages/core/src/telemetry-reports.ts` is the server's side (its own reports and what the tunnel
  receives), `telemetry-sender.ts` the one way out, and `apps/api/src/telemetry.ts` the Fastify hooks.
- **What counts as a fault.** A 5xx is reported, except a 502, 503 or 504 that is an answer about something
  else (a device that is off). One that carries a `cause` is a fault: the harness engine of 0.24.0 answered
  a polite 503, so `HarnessError` now keeps the error that hid behind it.
- **A server that cannot start** has no outbox. It sends its report itself, once an hour at most, and leaves
  `telemetry-start-failure.json` in the data directory for the ledger of the next one that starts. What a
  person has to fix (the port or the data directory taken, a refused setting) is not reported.
- **A server that dies** under the launcher leaves `app/server-exit.json` with its version, exit code, when
  it died, how long it ran and the last 20 lines of its stderr, and the next one reports it as that version
  (CLAUDIO-1 had only the code, and the stack of the server that reported it). The launcher pipes the
  server's stderr and writes every chunk on to its own, so the container's log shows what it showed; a
  launcher that dies takes the container with it. A server that ends itself with 1 first writes its
  reason in the same file (`port-taken`, `refused:<code>`, `refused:deliberate`, `start-failed`,
  `pre-start`), which the launcher keeps when the pid is its child's. The report has a fixed stack in
  `launcher/main.ts`, the reason as a sentence of the message, and the lines stamped with the time of the
  death; the lines are scrubbed like any other.
- **A start that fails on a plain `Error`** is reported: at start only a refusal that declares itself
  (a status, a validation, or `ConfigRefusal`, which the refusals of a setting or of a file of the person's
  in the data directory throw) is a person's to fix. A bare `new Error` there is as
  likely a mistake of ours, which `deliberate` used to hide.
- **An unreadable `app-settings.json` means off**, because the choice in it may have been a "no".
- **`CLAUDIO_TELEMETRY_DEBUG=1`** prints each rebuilt event in the log and sends none.
- **Usage counts** leave as a `trace_metric` item with a random trace per count, as the protocol asks for one.
  Whether Sentry adds them up per day is S3's question and is not verified.
- **Location.** `infer_ip: 'never'` keeps the address out of the event, but Sentry may still derive
  `user.geo` from the connection, so the `$user.geo.**` rule of t11 is needed and not only a last net.

### What the desktop task settled (t5)

- **One way out.** The shell and the daemon never send. Each rebuilds its report, leaves it in
  `<dataDir>/telemetry-spool/` (one file per report, at most 50, 7 days) and posts it to the server's
  tunnel once one answers, with the desktop's own credential: the guard now lets that credential make
  this one write too, and only under `CLAUDIO_LAUNCHER=desktop`. The DSN is the one `GET /telemetry`
  names, so the desktop build needs none of its own.
- **A server that never starts** leaves the daemon's report waiting until one does (an update, the
  bundled payload). The server's own start-failure report covers the ones that get as far as running.
- **Consent without a server** is read from `app-settings.json` and the environment (`DO_NOT_TRACK`,
  CI, `CLAUDIO_TELEMETRY`); an unreadable file means off. A server that says off empties the spool.
- **What is reported.** The daemon: each unexpected exit (with how many in ten minutes) and each
  failed start, with the last 20 lines of stderr; not a taken port or a data directory in use. The
  shell: `render-process-gone` and `child-process-gone` except `clean-exit`, its own uncaught errors
  and rejections, and a start it could not make.
- **Wording.** The reports keep their words until the server, which holds the templates, rebuilds them.

### What the mesh task settled (t7)

- **The line** names the file from its crate (`claudio-mesh/src/daemon.rs`, `iroh-1.7.0/src/endpoint.rs`,
  `core/src/option.rs`), or `<external>` for any other, and keeps the message on one line of 300 characters.
- **The report** is `mesh.daemon-panic`, only when an abort (or exit code 101) ended the daemon. Its one
  stack frame is `app:///crates/<crate>/src/…rs`, so Sentry groups panics by their file; the standard
  library's and unnamed files are `<external>`. The message passes the scrubber as any other: a few of
  Rust's own panic messages are known to it, the rest keeps punctuation and hides the words.

### What the release task settled (t8)

- **Build values.** A release build reads `CLAUDIO_BUILD_TELEMETRY_DSN`, `_ENVIRONMENT` and `_SHA`, names
  of their own so a developer's run-time `CLAUDIO_TELEMETRY_DSN` is never baked in. The workflows take the
  repository variable `CLAUDIO_TELEMETRY_DSN`, else Claudio's project in `yeyo11/claudio` and nothing in a fork.
- **Maps.** `CLAUDIO_SOURCEMAPS=<dir>` makes the builds emit them, and `scripts/sentry-sourcemaps.mjs collect`
  injects the debug ids and moves the maps there, before anything is signed or packaged. The CLI is pinned
  to `sentry@4.9.0`.
- **The token** (`SENTRY_AUTH_TOKEN`, in the `release` environment) is only in jobs that build nothing: a
  `sourcemaps` job in `desktop.yml` and `image.yml`, and the server bundle's job, already in that
  environment. Without it each step prints a notice and succeeds, and none of them holds a release back.
- **`edge` images** carry the DSN and `claudio@<version>+<sha>` but upload no maps: their build cannot
  enter the `release` environment without an approval per push.
- **The Sentry release** is created, given its commits and finalized by one job of `release.yml` that
  starts with the release, not in `publish`, which would ask for a second approval.
- **The bundle smoke** checks a page's report through the tunnel, a fault of `mcp.mjs` and a start that
  fails, all against a fake ingest on loopback.

## Open questions for the owner

1. **Q1 — Usage counts by default.**
   (a) Opt-in, asked in the first-run notice with the switch off; errors stay on by default
   (recommended: the defensible reading of ePrivacy, and Go's path). (b) On by default, as decided,
   accepting the legal and reputational risk. (c) No usage counts in the first version.
2. **Q2 — The headless image's default.**
   (a) Error reports on, with a log banner at every start; usage only with `CLAUDIO_TELEMETRY=all`
   (recommended). (b) Off unless `CLAUDIO_TELEMETRY` is set. (c) The same as the desktop, usage
   included.
3. **Q3 — Sending before the notice was seen.**
   (a) Hold events until the notice was shown in some UI, then send the last 24 hours (recommended).
   (b) Send from the first start, as Next.js does.
4. **Q4 — Sentry plan and region.**
   (a) Team plan in the EU region, creating an EU org if `jose-garrido-dev` is in the US
   (recommended; the region cannot be changed later). (b) The free Developer plan with tight
   client caps, current org. (c) Team plan, current org whatever its region.

## Owner's answers (2026-12-23)

| # | Answer |
|---|---|
| Q1 | **(a)** Usage counts are opt-in, asked in the first-run notice with the switch off. Errors, the log lines around them and sampled performance stay on by default. |
| Q2 | **(a)** The headless image sends error reports by default and writes a log banner on every start. Usage is sent only with `CLAUDIO_TELEMETRY=all`. |
| Q3 | **(b)** Events are sent from the first start, as Next.js does. Install failures that keep the UI from opening are caught too. The notice still shows on first open, and turning telemetry off stops sending from then on. |
| Q4 | **(b)** The free Developer plan, in the current org `jose-garrido-dev`. It is already in the EU region (`https://de.sentry.io`, checked with the Sentry CLI on 2026-12-23) and was created on 2026-12-23. Its projects today are `queconste` and `queconste-fetcher`. The client must enforce tight caps, since per-key rate limits need the Business plan. Move to Team if 5,000 errors a month is not enough. |

## Sentry project (set up 2026-12-23)

The coordinator created the project with the Sentry CLI. It is project `claudio` (id
4512653216120912) in the org `jose-garrido-dev`, EU region, with the platform set to node and no
default alert rules. Server-side settings:
- the data scrubber and its defaults are on;
- IP addresses are scrubbed;
- crash reports (minidumps) are not stored;
- the sensitive fields are `prompt`, `transcript`, `token`, `authorization`, `cookie`, `email`,
  `path`, `cwd` and `home`.

The public DSN is
`https://858b967b4860f14beb4e11d26170e702@o4512653159956480.ingest.de.sentry.io/4512653216120912`.
A DSN is public by design: it is a write-only ingest key. The project is the only one for
every process, and the process is a tag on each event. S3's org facts (region, plan, projects) are
answered above and in the owner's answers. What S3 still has to check is whether a metric count
and a log record can each be summed per day.

## Outcome

Built on 2026-12-23 and 2026-12-24 by one orchestration, a branch per task. Nothing is released, and
nothing was sent to Sentry: every test posts to a fake ingest on loopback.

| Task | What it did |
|---|---|
| t0 | Spikes S1, S2 and S4 ([results](#results-of-s1-s2-and-s4-2026-12-23)) and the changes C1 to C4. The coordinator ran S3 ([result](#result-of-s3-2026-12-23)): daily usage counts add up in Sentry |
| t1 | `@claudio/telemetry`: consent resolver, installation id, the allow-list rebuild and envelope guard, the template scrubber and its generator in the bundle step, canary and property tests |
| t2 | The contract, the `/api/telemetry` routes, the layered settings `telemetry` and `telemetryNoticeSeen`, the `telemetry_outbox` and `usage_counts` tables, and the forward gateway's refusal |
| t3 | The server's reports, the tunnel, the one sender with claims, caps and backoff, abnormal exits and failed starts, the headless log line ([detail](#what-the-server-task-settled-t3)) |
| t4 | The page: `@sentry/react` loaded only when reports are on, everything posted to the server's own `/api`, error boundaries, navigations named by route pattern, usage counts at level `all` |
| t5 | The desktop shell and daemon, through a spool and the server ([detail](#what-the-desktop-task-settled-t5)) |
| t6 | The MCP server: it asks `GET /telemetry` before each report, rebuilds it and posts it to the tunnel with `component` and `area` `mcp` (a new area). No outbox: what cannot be sent is lost. At most 10 a minute, and only internal faults, not uncaught exceptions |
| t7 | The mesh daemon's panic line and the supervisor's report ([detail](#what-the-mesh-task-settled-t7)) |
| t8 | Build values, source maps, the Sentry release and the bundle smoke ([detail](#what-the-release-task-settled-t8)) |
| t9 | The first-run step, the Home notice, Settings → General → Diagnostics and usage, and *What we send*, in `en` and `es`; `/ui-review` ended shippable. The Home notice also has the usage switch, the first-run *What we send* opens a dialog, the section is hidden while viewing another device, and *Send a test report* uses the page's SDK with no new route |
| t10 | [telemetry.md](../telemetry.md) with an example of each kind of report, held to the rebuild by `packages/telemetry/test/docs.test.ts`; the variables and build arguments in [deploy.md](../deploy.md); the README; [decisions/telemetry-defaults.md](../decisions/telemetry-defaults.md) |

**Where the build departs from the design above**

- No `held` state: reports are sent from the first start (Q3).
- One Sentry project, `claudio`, with the process as a tag, not one per process.
- The web and the server build their timings by hand; neither runs the SDK's tracing.
- The Sentry release is created and finalized by a job of its own in `release.yml`, not in `publish`.
- `edge` images report but upload no source maps.
- Deletion requests go through a private report on GitHub, the project's one private channel.

**Done at Sentry by the coordinator (t11, with the Sentry CLI, 2026-12-23):**
- **Project:** `claudio` in the EU org.
- **Scrubbing:** the data scrubber and its defaults are on; IPs are scrubbed, and minidumps are not stored.
- **Advanced rule:** removes `$user.geo.**`, `$user.ip_address` and `$request.env.REMOTE_ADDR`.
- **Inbound filters:** browser extensions, web crawlers and filtered transactions.
- **Spike protection:** on (`quotas:spike-protection-disabled: false`).

**Open:** the owner adds `SENTRY_AUTH_TOKEN` to the `release` environment. Until then, releases skip the
source-map upload with a notice.

## Sources

- Audacity: [The Register, 2021-05-14](https://www.theregister.com/2021/05/14/audacity_telemetry/), [Hackaday, 2021-05-17](https://hackaday.com/2021/05/17/telemetry-debate-rocks-audacity-community-in-open-source-dustup), [It's FOSS on the fork](https://itsfoss.com/news/audacity-fiasco-fork/), [Habr 566316](https://habr.com/ru/post/566316), [Habr 567608](https://habr.com/ru/post/567608)
- Go: [golang/go#58894](https://github.com/golang/go/issues/58894), [Telemetry in Go 1.23 and beyond](https://go.dev/blog/gotelemetry), [The Register, 2023-05-17](https://www.theregister.com/2023/05/17/googles_go_data_collection/)
- VS Code: [Telemetry docs](https://code.visualstudio.com/docs/configure/telemetry); Zed: [Telemetry docs](https://zed.dev/docs/telemetry)
- Homebrew: [Anonymous Analytics](https://docs.brew.sh/Analytics), [4.1.0](https://brew.sh/2023/07/20/homebrew-4.1.0)
- Home Assistant: [Analytics integration](https://www.home-assistant.io/integrations/analytics/), [analytics.home-assistant.io](https://analytics.home-assistant.io/)
- GitHub CLI: [Opt-out usage telemetry](https://github.blog/changelog/2026-04-22-github-cli-opt-out-usage-telemetry), [cli telemetry](https://cli.github.com/telemetry); `DO_NOT_TRACK`: [Dagger](https://docs.dagger.io/1218/cli-telemetry), [dbt-core#5000](https://github.com/dbt-labs/dbt-core/pull/5000)
- EDPB: [Guidelines 2/2023 v2](https://edpb.europa.eu/system/files/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf); CNIL: [Solutions pour la mesure d'audience](https://www.cnil.fr/fr/cookies-solutions-pour-les-outils-de-mesure-daudience); AEPD: [Guía sobre cookies analíticas externas](https://www.aepd.es/guias/guia-cookies-analiticas-externas.pdf); DSK: [OH Digitale Dienste](https://datenschutzkonferenz-online.de/media/oh/OH_Digitale_Dienste.pdf); [EDPS v SRB, C-413/23 P](https://eur-lex.europa.eu/case/EN/C_413_23_P)
- Joplin: [forum thread](https://discourse.joplinapp.org/t/need-for-sentry-io-in-joplin-without-my-consent/36146); Warp: [telemetry now optional](https://warp.dev/blog/telemetry-now-optional-in-warp); Syncthing: [crash data poll](https://forum.syncthing.net/t/poll-the-sending-of-crash-data); Go: [telemetry opt-in](https://research.swtch.com/telemetry-opt-in)
- Sentry: [pricing](https://sentry.io/pricing/), [v10 to v11 migration](https://docs.sentry.io/platforms/javascript/guides/node/migration/v10-to-v11/), [tunneling](https://docs.sentry.io/platforms/javascript/configuration/tunneling/), [native crashes on Electron](https://docs.sentry.io/platforms/javascript/guides/electron/features/native-crash-reporting/), [server-side scrubbing](https://docs.sentry.io/security-legal-pii/scrubbing/server-side-scrubbing/), [data storage location](https://docs.sentry.io/organization/data-storage-location/), [DSN explainer](https://docs.sentry.io/concepts/key-terms/dsn-explainer/), [event stream and rate limits](https://docs.sentry.io/pricing/quotas/manage-event-stream-guide/), [metrics](https://docs.sentry.io/platforms/javascript/guides/node/metrics/), [CLI v4 migration](https://cli.sentry.dev/migrating-from-v3/)

Not verified in this study: the exact name of v11's `dataCollection` key for query strings, Sentry
CLI v4's exact subcommand spelling (t8 checks against the pinned version), whether spike protection
is on by default for new orgs, and the current region of the `jose-garrido-dev` org (S3).

## Related

[[decisions/test-the-bundle.md]] · [[desktop.md]] · [[deploy.md]] · [[design-system.md]] ·
[[plans/settings-ia.md]] · [[plans/headless-image.md]] · [[plans/survive-restarts.md]] ·
[[mesh-daemon.md]] · [[rest-api.md]] · [[knowledge-base.md]] · [[telemetry.md]] ·
[[decisions/telemetry-defaults.md]]
