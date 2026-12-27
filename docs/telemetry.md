---
created_at: 2026-12-24T12:00:00Z
updated_at: 2026-12-27T18:00:00Z
tags:
    - telemetry
    - privacy
    - sentry
---
# Telemetry: what Claudio sends, and how to stop it

This is Claudio's privacy notice for the data a release build sends about itself. In short: when
something fails, Claudio sends an error report to the project, so that it can be fixed. It never
contains prompts, code, paths or names. Counting which features are used is **off until you turn it
on**. A build from source sends nothing.

The design and the reasons for it are in [plans/telemetry.md](plans/telemetry.md) and
[decisions/telemetry-defaults.md](decisions/telemetry-defaults.md).

## Who receives it

- **Controller:** the maintainer of the Claudio project
  ([github.com/yeyo11/claudio](https://github.com/yeyo11/claudio)).
- **Processor:** Sentry (Functional Software, Inc.), under its Data Processing Addendum. The project
  is in Sentry's **EU region** (`de.sentry.io`). Transfers outside the EU rely on Sentry's DPA,
  its standard contractual clauses and the EU-US Data Privacy Framework.
- **Nobody else.** There is no other analytics or crash service, and the data is not sold or shared.

## Why, and on what basis

| What | Purpose | Legal basis (GDPR art. 6(1)) |
|---|---|---|
| Error and crash reports, the log lines around them, sampled timings | Finding and fixing defects in the software you run | (f), legitimate interest, with this notice and a switch |
| Usage counts | Knowing which screens and features are used | (a), your consent: off until you turn it on |

## The levels

| Level | Sends |
|---|---|
| `off` | Nothing. No installation id is created |
| `errors` (default) | Error and crash reports, the warning and error log lines before them, and the timing of about 2 in 100 requests and screen loads |
| `all` | The same, plus usage counts |

Reports are sent from the first start, including from an installation whose screen never opens: a
failed install is what most needs reporting. The app shows this notice the first time you open it.

## What is in a report

A report is not filtered. It is **rebuilt from an allow-list**: each field below is read, checked and
copied into an empty object, so anything not listed is absent.

- The release (`claudio@<version>`), the environment (`production`, `edge` or `development`), how it is
  installed (`desktop`, `docker`, `docker-headless`, `source`) and which process reported
  (`server`, `web`, `desktop-shell`, `desktop-daemon`, `mcp`).
- The operating system's name, major version and architecture, and the runtime's name and major
  version (Node, Electron or the browser).
- The error's class, its code, and its message **as far as it is Claudio's own wording**. The server
  matches a message against the messages written in Claudio's source and prints that wording; a value
  inside it becomes its kind (`<path>`, `<email>`, `<ip>`, `<id>`, `<str>`, `<secret>`…) and every
  word Claudio did not write becomes `<w>`.
- The stack: files inside Claudio's own folder as `app:///…`, Node's own modules as `node:…`, anything
  else as `<external>`, with function names, line and column. No local variables, no source lines.
- The route as its template (`GET /api/chats/:id`), never an address, and a product area (`chats`,
  `terminal`, `harnesses`…).
- On a page error that a browser translator or an extension usually causes, whether the page had been
  translated: a yes or no, never the language or the words.
- Up to 30 of the last warning and error log lines and, from a screen, the route patterns you
  navigated through. The lines go through the same rules as the message.
- A **random installation id**, on error reports only. It is not your name, your email or any id of
  your devices or your Claude account.

Processes report when: a request fails with a server error; the server, a page, the desktop shell or
the MCP server hits an unhandled error; the server, the desktop's server, the terminal host or the
mesh daemon ends when nobody asked it to (a mesh daemon's panic with its source file and line, and
one killed for not answering with how many of its threads were running, waiting on a futex or in
disk wait; a server under the container's launcher with the reason it gave, when it ended, how long it
ran and the last lines of its error output, which go through the same rules as the message); a
server cannot start; or an update is rolled back.

## What is never sent

- Prompts, transcripts, tool inputs and outputs, answers, the CLI's stderr.
- File contents, diffs, commit messages, branch, repository and project names, the titles of chats,
  work items and orchestrations, document text.
- Paths outside Claudio's own install folder, so no home directory or user name.
- Tokens and secrets of any kind, cookies, headers.
- Emails, account names or ids, device and peer names.
- Host names, IP addresses, URLs other than route templates, environment variables, command-line
  arguments.
- SQL, request and response bodies, query strings, memory dumps (no minidumps), screen recordings.

## Examples

These are what the rebuild produces from a real failure's shape. A test keeps them that way.

### An error report

```json
{
  "event_id": "6f0d2c1b9a8e4f7d8c3b2a1908172635",
  "platform": "node",
  "timestamp": 1798070400.512,
  "release": "claudio@0.25.0",
  "environment": "production",
  "tags": {
    "distribution": "desktop",
    "component": "server",
    "shell": "0.25.0",
    "payload": "0.25.0",
    "route": "GET /api/harnesses",
    "area": "harnesses",
    "status": 503,
    "code": "engine-unavailable"
  },
  "sdk": { "name": "claudio", "version": "1", "settings": { "infer_ip": "never" } },
  "level": "error",
  "contexts": {
    "os": { "name": "Linux", "version": "7", "arch": "x64" },
    "runtime": { "name": "Electron", "version": "45" }
  },
  "user": { "id": "3f1c9a52-7d4e-4b8a-9c21-5e0d6a7b8c90" },
  "exception": {
    "values": [
      {
        "type": "Error",
        "code": "MODULE_NOT_FOUND",
        "value": "Cannot find module '<path>'",
        "stacktrace": {
          "frames": [
            { "filename": "node:internal/modules/cjs/loader", "function": "Module._resolveFilename", "lineno": 1401, "colno": 15, "in_app": false }
          ]
        }
      },
      {
        "type": "HarnessError",
        "code": "engine-unavailable",
        "value": "The harness engine (@yeyo11/harnessed) could not be loaded: Cannot find module '<path>'",
        "stacktrace": {
          "frames": [{ "filename": "app:///server.mjs", "function": "Harnesses.engine", "lineno": 48211, "colno": 13, "in_app": true }]
        }
      }
    ]
  },
  "breadcrumbs": [{ "category": "log", "message": "<w> <path> <w> <email>", "level": "warning", "timestamp": 1798070398 }],
  "fingerprint": ["HarnessError", "engine-unavailable", "app:///server.mjs:Harnesses.engine"],
  "debug_meta": {
    "images": [{ "type": "sourcemap", "debug_id": "8a1f3c2e-5b4d-4a6f-9e7c-1d2b3a4c5d6e", "code_file": "app:///server.mjs" }]
  }
}
```

`debug_meta` lets Sentry match the stack with the source maps of the release, which are built from
this public repository.

### A timing

```json
{
  "event_id": "0c9b8a7d6e5f4a3b2c1d0e9f8a7b6c5d",
  "platform": "node",
  "timestamp": 1798070400.042,
  "release": "claudio@0.25.0",
  "environment": "production",
  "tags": {
    "distribution": "desktop",
    "component": "server",
    "shell": "0.25.0",
    "payload": "0.25.0",
    "route": "GET /api/chats/:id",
    "area": "chats",
    "status": 200
  },
  "sdk": { "name": "claudio", "version": "1", "settings": { "infer_ip": "never" } },
  "type": "transaction",
  "transaction": "GET /api/chats/:id",
  "transaction_info": { "source": "route" },
  "start_timestamp": 1798070400,
  "contexts": {
    "os": { "name": "Linux", "version": "7", "arch": "x64" },
    "runtime": { "name": "Electron", "version": "45" },
    "trace": { "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736", "span_id": "00f067aa0ba902b7", "op": "http.server", "status": "ok" }
  },
  "spans": []
}
```

### Usage counts (only at level `all`)

One report a day with the counts of the days that have ended (days are UTC). It has **no
installation id** and no time finer than the day. A counter's name comes from a fixed list of
screens and feature starts, so it cannot carry a title or a path.

```json
{
  "version": 2,
  "ingest_settings": { "infer_ip": "never", "infer_user_agent": "never" },
  "items": [
    {
      "timestamp": 1797984000,
      "trace_id": "4ca08a9d92b87e4685744ba3be2b30bc",
      "name": "screen.chats",
      "type": "counter",
      "value": 12,
      "attributes": {
        "day": { "value": "2026-12-23", "type": "string" },
        "sentry.release": { "value": "claudio@0.25.0", "type": "string" },
        "distribution": { "value": "desktop", "type": "string" }
      }
    }
  ]
}
```

The `trace_id` is random for each count, so no two can be linked through it.

## How reports leave your machine

Only your Claudio server talks to Sentry. A browser, a phone, the desktop window and the MCP server
post their reports to that server (`POST /api/telemetry/envelope`), which checks your level again,
rebuilds each report from the allow-list and forwards it without your client's address. The one
exception is a server that cannot start, which sends its own report. Telemetry never travels between
your devices or to other people's, and another device cannot read or change your choice.

As any server does, Sentry sees the IP address of the machine that connects to it. The project is set
not to store IP addresses, and reports ask Sentry not to infer one. Sentry can still derive an
approximate location from the connection, so the project has an advanced scrubbing rule that removes
`$user.geo.**`, `$user.ip_address` and `$request.env.REMOTE_ADDR` from every event it stores.

## See what is sent

- **In the app:** Settings → General → Diagnostics and usage → *What we send* shows your
  installation id, your level and where it comes from, and the reports of the last 7 days, each as it
  left or waits to leave. *Send a test report* lets you inspect one.
- **In the log:** `CLAUDIO_TELEMETRY_DEBUG=1` prints each rebuilt report and sends none.

## Turn it off

Any of these stops it:

- **In the app:** Settings → General → Diagnostics and usage, or *Turn off* on the first notice.
- **`CLAUDIO_TELEMETRY=off`** (or `errors`, or `all`) in the server's environment. It wins over the
  setting, and the app shows it read-only.
- **`DO_NOT_TRACK=1`** (any value but `0` or `false`).
- **CI:** telemetry is off when `CI` or a known CI vendor's variable is set.
- **A build from source** (`pnpm dev`, a fork without a DSN of its own) sends nothing.

Turning it off drops what was waiting to be sent and forgets the log lines kept in memory. Turning
usage off deletes the counts not yet sent.

To send reports to a Sentry of your own instead, set `CLAUDIO_TELEMETRY_DSN`.

## Limits

One installation cannot flood the project: the same error is sent at most once an hour, at most 20
errors an hour and 100 a day, and at most 200 timings a day.

## Retention and deletion

- **At Sentry:** kept for the plan's retention period (30 days on the plan in use), then deleted.
- **On your machine,** all in Claudio's data directory: the send queue and the list of what was sent
  (7 days, at most 200 reports); reports of the desktop app waiting for a server, in
  `telemetry-spool/` (7 days, at most 50); `telemetry.json` with the installation id; and, after a
  failed start or a crash, `telemetry-start-failure.json` or `app/server-exit.json` until the next
  start reads it.
- **The installation id** can be regenerated in Settings at any time. Reports sent after that are not
  linked to earlier ones, and what was waiting is not sent.
- **To have your reports deleted,** or to exercise any other right over them, write to the project
  through a [private report on GitHub](https://github.com/yeyo11/claudio/security/advisories/new)
  and give your installation id. Usage counts carry no id and cannot be told apart. You can also
  complain to your data protection authority (in Spain, the AEPD).

## Related

[[plans/telemetry.md]] · [[decisions/telemetry-defaults.md]] · [[deploy.md]] · [[configuration.md]] ·
[[securing.md]]
