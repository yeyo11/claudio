---
created_at: 2026-10-09T10:00:00Z
updated_at: 2026-12-16T12:00:00Z
tags:
    - security
    - secrets
    - setup
    - docker
---
# Security model: who may open Claudio, and how its secrets are kept

The project's security policy, what is and is not protected and how to report a vulnerability, is
[SECURITY.md](../SECURITY.md) at the root. This page is the knowledge base's map of the model,
pointing at the documents that own each part (several linked to it by name before it existed). The
part written in full is the newest one: how the keys and tokens a person enters during the in-app
setup are kept ([the plan](plans/in-app-setup.md), [setup.md](setup.md)), as built on 2026-10-08.

## Who may open it

- **The auth mode** is `none`, `token` or `oidc` (Settings → Access & safety, `auth.json` in the data
  directory with the hash of the token, mode 0600; `CLAUDIO_AUTH_MODE` only seeds an install that has
  none yet). See [securing.md](securing.md). The setup assistant's Access
  step sets the same thing, and turning Token on makes a token first when the browser holds none, so
  it cannot lock the person out ([setup.md](setup.md#the-web)).
- **The first-run owner token.** A container started with no auth variable makes an owner token on
  its first start and turns token authentication on; it is printed once and kept in
  `/data/first-run-token` (0600) until first used, and the audit log records its generation and first
  use. A 0.6.x container saved as `none` is migrated once; `CLAUDIO_AUTH_MODE=none` or choosing None
  in Settings is respected ([deploy.md](deploy.md#the-first-run-token),
  [decisions/container-owner-token.md](decisions/container-owner-token.md)).
- **The host claim.** `POST /security/allowed-hosts/claim` is the one route the host check lets
  through. It needs an owner credential (refused under `none`, to the desktop and to a chat), its
  wrong tokens count in the sign-in back-off, and a DNS-rebinding page cannot hold the bearer token.
- **Owner-only routes.** `isOwnerActor` (a `token:*` or OIDC actor) guards the claim, the in-app
  server update and the CLI install. Their class is `person`, so a chat's token gets `403`
  ([Chat tokens](#chat-tokens)); read-only refuses them with `405` ([updates.md](updates.md#who-may-update)).
- **`/app` is root-owned in the image**, so an agent running as `node` in `bypassPermissions` can no
  longer rewrite the server it runs under. Updates live in `/data/app` and are re-verified at every
  boot by a root-owned launcher against root-owned public keys ([updates.md](updates.md#how-it-is-trusted)).
- **Read-only mode** (`CLAUDIO_READ_ONLY`) refuses every write, the setup's included (405).
- **A chat's own token.** A chat Claudio starts gets its own `CLAUDIO_API_TOKEN`
  ([chat-environment.md](chat-environment.md)); what it may call is the class of each route, below
  in [Chat tokens](#chat-tokens).
- **The guard reads the matched route.** Fastify routes on the decoded, normalised path, so the raw
  request target is only one spelling of it: the guard decides on `req.routeOptions.url`, a request
  no route took is guarded unless it is the web app's own (a file of the bundle or the page it falls
  back to), and a target that is not a plain path is `400 request-target` before anything else: an
  absolute URL (`GET http://x/api/chats`), a `.` or `..` segment, a broken escape, or a letter, digit
  or `-._~` percent-encoded (`/%61pi/chats`). An escape of what a client has to escape (a space, an
  accent) stays a path. Before this, each of those spellings reached `/api/chats` with no credential
  in token and OIDC mode (report §8.1 of [the 2026-10-29 audit](reports/regression-audit-2026-10-29.md)).
- **The sign-in back-off** counts failed credentials per client, keyed by the address and the name
  dialled (`${ip}|${host}`; `runtime:<name>:${ip}` for the names the LAN listener lends, and for any
  runtime name when the peer is not on loopback, so a device cannot spend the tunnel's bucket): behind `socat`, Docker's published ports or a tunnel every client
  arrives from loopback, and the desktop on `localhost` no longer pays for guesses on the LAN name.
  After 10 failures the wait doubles from 1 s to 60 s. A credential whose hash last succeeded is
  looked at at once, so the owner is never locked out; one that fails again (rotated, revoked) waits
  like any guess. A success does not wipe the count, which on a shared key would hand the guesser a
  fresh allowance at every poll of the owner's.
- **Cross-site writes under `none`.** With nothing to authenticate, a body-less `POST` is a simple
  request no preflight stops, so a write whose `Origin` is not the page's own authority (or an origin
  listed in `CLAUDIO_CORS_ORIGIN`), or that the browser marks `Sec-Fetch-Site: cross-site`, answers
  `403 cross-site`. A request with neither header (a CLI, a script, a chat's `curl`) is not a
  browser's and passes. The terminal's ticket route compares the `Origin` itself and records the
  refusal in the terminal's history. `CLAUDIO_CORS_ORIGIN='*'` is **ignored under `none`**, for
  these writes, for reads and for the event streams: there is no credential a foreign page lacks, so
  echoing every origin would let any site the owner visits write to and read this API. Under `token`
  and `oidc` a foreign page has no bearer token, so the wildcard is harmless and echoes as
  documented. The mode is read on every request, so switching it in the settings takes effect at
  once; the server logs a warning at start and when the mode is switched to `none`, and
  `GET /security/auth` reports `corsWildcardIgnored`.
- **The audit trail** records every write under `/api`, by actor and route, never the body, in a log
  of the newest 50 000 rows. A write refused before its caller was identified (`anonymous`: 400,
  401, 403 cross-site, 421, 429) goes to a separate ring of the newest 1 000 (`audit_refusals`,
  `GET /audit/refusals`), so whoever can reach the port cannot flush the history; a stored path is
  cut at 512 characters.
- **Remote access** is tailnet-only (`tailscale serve`, never Funnel), and refuses to open while the
  auth mode is `none` ([tunnel.md](tunnel.md)). The host allowlist is in
  [deploy.md](deploy.md#the-host-allowlist-and-why-a-proxy-has-to-be-told-about-it).

## The data directory

The data directory holds transcripts, the audit log and the rest of Claudio's state, so only the
user that runs Claudio may enter it. When Claudio creates the directory it is made 700, and when it
creates `wrapper.db` the database is made 600, with its `-wal` and `-shm` (SQLite gives them the
database's mode). That happens only on creation, never on a later start: a directory or database
that already exists keeps the mode its owner or operator gave it, so group access set on purpose
survives, and a volume owned by another user (Helm's `fsGroup` leaves the root of the volume to root)
never meets a `chmod` that would fail with EPERM on every start. If the `chmod` of a new path fails
anyway, the start goes on and logs one line saying so. The workspace is the person's own files and
is left as their umask makes them.

## The secret vault

`packages/core/src/secret-vault.ts`, one document: `<dataDir>/secrets.json`, mode 0600, written
through a temp file created at 0600. It holds only what a CLI reads from its **environment**: Claude
Code's OAuth token or API key, YouTrack's address and token, and two kinds no CLI reads at all: the
iroh secret key of an install that turned Collaborators on (see [Collaborators](#collaborators)), and
the token for each server a hub drives (tool name `claudio-servers`, see [Servers](#servers)).
Values are sealed with AES-256-GCM (`SecretBox`) when
there is a key, as `enc:v1:…`.

**The key**, in this order (the plan's decision 3):

1. `CLAUDIO_SECRET_KEY`, 32 bytes as hex. The desktop app makes one and keeps it in a file only the
   operating system's keyring can open (Electron's `safeStorage`, `apps/desktop/src/secret-key.ts`),
   and hands it to its server at launch; an operator can pass one to a container. The server drops it
   from `process.env` once read, so no child inherits it.
2. `<dataDir>/secret.key`, when it already exists.
3. In the Docker image only (`CLAUDIO_DISTRIBUTION=docker`), a new `secret.key`, 32 random bytes as
   hex, mode 0600, made on the first write: `/data/secret.key`, on the same volume as the vault.
4. Otherwise none: a source install, or a desktop app with no keyring, keeps the values plain at
   0600, as before the vault.

A key beside the data protects a copy of the files (a backup, a file sent by mistake), not the
volume: whoever can read `/data` reads both. Settings → Access & safety's Secrets card says which case an
install is in (`GET /setup`'s `secrets`: `sealed`, `keyBeside`), and recommends passing the key in the
environment; [deploy.md](deploy.md#what-the-image-contains) says how. The Helm chart takes it from a
Secret (`secretKey.existingSecret`, rendered as `valueFrom.secretKeyRef`), so it stays out of the
release. A value sealed with another
key reads as absent, so it is entered again rather than misread.

The older plain files, `credentials.json` (Claude Code) and `youtrack-credentials.json`, are moved
into the vault once at start and removed.

## Where a secret may go

The plan's decision 5: **a secret never goes in argv, a log, an event or an answer.**

- **Only to the child processes of the CLI that needs it.** `childEnv(tool)`
  (`packages/core/src/child-env.ts`) lays that tool's vault variables over the inherited environment
  for every spawn of that tool: Claude Code's runs and probes, the
  detector, gh, glab and youtrack-app. Nothing is written to `process.env`, so a project's checks,
  git, or another agent never inherit Claude Code's token. (Before the vault, the Claude store copied
  it into `process.env` and every child got it.)
- **On stdin for a CLI with a login command.** A key for gh or glab goes once to that CLI's
  own login command on stdin (`gh auth login --with-token`, `glab auth login --stdin`), and the CLI stores it (decision 4). The tests assert the spawned argv
  and what the fake CLI read on stdin.
- **Tailscale's auth key through a file.** `tailscale up` takes a key only in argv or as
  `--auth-key=file:<path>`, so the key is written to a file of mode 0600 inside a fresh 0700 folder
  under the system temp directory (`wx`, never over an existing file), the command gets the path,
  and the folder is removed when the command ends, whatever happened. tailscaled keeps the node key
  it gets in exchange, so the auth key is used once and stored nowhere
  ([setup.md](setup.md#tailscale)).
- **MCP server definitions in files, never in argv.** A server's definition can carry headers and
  tokens. The files Claudio hands the CLI with `--mcp-config` (a chat's chosen servers, callers'
  additions, and a shared account's overlay of the default's servers,
  [accounts.md](accounts.md#an-account)) and the overlay's `--settings` file are written mode 0600
  under `<data>/mcp/` (0700); argv carries only their path. The overlay's files are per chat
  (`overlay-<chat id>-…`), replaced at its next spawn, removed with the chat and at start-up for chats
  with no live process; no route serves them and no log line quotes a definition. Like the CLI's own
  state file, they are readable by anything running as the person, an agent's tools included.
- **Write-only fields.** The key fields in the sign-in panel and YouTrack's token are never filled
  back: no route answers a secret, the field is cleared once sent, and an empty token field keeps
  the saved one.
- **Events carry the URL and the code, nothing else.** A device sign-in reads the CLI's output line
  by line for the verification URL and the one-time code only; `login.updated` carries those and an
  error *code*, never what the CLI printed. Success is decided by re-running the tool's readiness
  probe, not by reading the output.
- **Masked where text leaves the machine.** Every vault value joins Claudio's own secrets
  (`recognizeSecrets`, `packages/core/src/decisions/redact.ts`), masked in a decision's state whatever text surrounds them.

## What a child process inherits

Everything Claudio starts for an agent or a person (a chat's or a worker's Claude Code, the flow,
the assistant, a decision's `cli` run, one-shot runs, the hooks and MCP servers those start, the
setup and sign-in CLIs, the host CLIs, a verification or eval command, the terminal's shell) gets
none of the server's own configuration. `withoutServerEnv` (`packages/shared/src/server-env.ts`) is
the one rule, applied by `childEnv`, by the accounts' `envFor`, by `runCommand` and by the evals'
`commandEnv`:

- `PORT` and `HOST` are dropped;
- `CLAUDIO_*` is an **allow-list**, not a deny-list: only `CLAUDIO_API_URL`, `CLAUDIO_API_TOKEN` and
  `CLAUDIO_CHAT_ID` pass (a chat's are set by `spawnProcess` anyway), plus the `CLAUDIO_FAKE_CLI_*`
  switches of the browser suite's fake Claude Code. A variable the server adds tomorrow is dropped
  without anyone remembering to;
- the terminal is stricter: its shell gets no `CLAUDIO_*` at all (`terminals/env.ts`).
- a confined API chat is stricter too: no `CLAUDIO_API_URL` and no token, only `CLAUDIO_CHAT_ID`
  ([The confined API chat](#the-confined-api-chat)).

Why: on 2026-10-18 a worker ran `pnpm dev` in its worktree, and the dev server read the desktop's
`CLAUDIO_DATA_DIR` and `PORT` from the worker's environment. It opened the owner's live data
directory, and before it failed to bind the port it took the desktop's tunnel record for a leftover,
ran `tailscale serve --https=8444 off` and closed the owner's tunnel. The exact list a chat gets is
in [chat-environment.md](chat-environment.md#what-a-child-gets-and-what-it-never-gets).

## One server per data directory

A server takes an exclusive lock on its data directory before anything reads or writes it: before
the stores open, the migrations run or the tunnel reconciles (`acquireDataDirLock`,
`packages/core/src/data-dir-lock.ts`, called first in `startServer`, which the dev server, the
container's API and the desktop's server child all go through). A second server on the same
directory prints which directory and which pid hold it, and exits with code 73 having touched
nothing. The launcher (the container's, the desktop's) reads that code as "not the payload's fault":
a trial that ends with it is neither failed nor restarted.

- **How.** Node 22 has no advisory file lock without a native module, so the lock is
  `<data>/server.lock`, created with O_EXCL (`wx`), naming its holder: a random id, the pid, the
  hostname, the process's start time from `/proc/<pid>/stat` and the boot id. It is removed on
  every way out but a crash.
- **Stale locks.** A crash leaves the file behind; it is stale when that pid is gone, when the pid now
  belongs to a process that started later (a reused pid), when it was written before the last boot,
  or when it was written on another host (a container recreated on the same volume gets a new
  hostname, and refusing would keep it from ever starting again). A stale lock is removed under a
  second O_EXCL file (`server.lock.takeover`), and only if it is still the one judged stale, so two
  servers starting at once on a crashed one's directory cannot both win.
- **The tunnel trusts it.** The tunnel's record carries the lock's id. At start only a record written
  under a previous holder's lock is reconciled; one from before the lock existed is left alone while
  something answers at its target. And a server only ever takes away the rule it added itself
  ([tunnel.md](tunnel.md#only-what-claudio-added)).

## Parked CLI processes

With `CLAUDIO_PARKED_PROCESSES` on (on under the desktop daemon, off elsewhere), a chat's CLI is no child of the server on pipes
but a detached process whose input and output are files (layer 2 of
[plans/survive-restarts.md](plans/survive-restarts.md), `packages/core/src/parked/`). What that adds:

- **Conversation content on disk.** `<data>/procs/<id>/out.jsonl` and `err.log` hold what the CLI
  wrote, the turn's text and tool output included, until the turn ends (the bytes read are then
  punched out) and the whole directory when the process ends. `run.sh` holds the CLI's command line
  (paths and flags, no credential: the chat token and the account's credential go in the
  environment, which is never written). `in.jsonl` records what the server wrote by kind and id only,
  never the text. `procs/` is `0700` and every file in it `0600`, created that way before the CLI
  starts, and the wrapper runs with `umask 077`.
- **A writable FIFO per chat (risk R3 of the plan).** `in.fifo` is the CLI's stdin. Anything running
  as the same user that can reach the data directory could write a message or a control response
  into another chat's CLI. That is no wider than what the same user can already do to that CLI's
  files and process, and it is close to the vendor's own inbox socket (`CLAUDE_CODE_MESSAGING_SOCKET`).
  A confined chat (headless, workspaces) never sees the data directory. A guarded chat's agent is
  refused writes anywhere in the data directory, `procs/` included, by the guard's
  `integrity.own-state` rule, as for the rest of Claudio's state.
- **A chat token crosses a restart as a hash (D5).** The token of a parked CLI is in its environment,
  as for any chat, and in nothing of Claudio's: its row in `cli_processes` keeps `token_hash`, the
  SHA-256 of it as hex, and never the token. The hash is a one-way image of 32 random bytes, so a
  copy of `wrapper.db` (a backup, a support bundle) holds nothing that can be replayed and nothing
  that can be guessed from. A server that did not mint the token accepts it only while all of these
  hold, each checked at the request: the row exists; its owner is this server, by pid and start time
  (a process nobody holds, or a gone server's, answers nobody); the CLI the row names runs, by pid
  **and start time** (a pid the kernel reused is another process); and the row is less than
  `CHAT_TOKEN_MAX_AGE_MS` (24 h) old, the cap every chat token has. The row, and so the hash, goes when
  the process ends or is reaped, and a chat's next process gets a new token. Chats not parked are
  unchanged: their tokens stay in memory and a restart revokes them.
  The threat model is the one of a chat token already ([Chat tokens](#chat-tokens)): what the hash
  adds is a row a local attacker could read, which gives them no credential; one who can read the
  CLI's environment (`/proc/<pid>/environ`, same user) had the token already. A hash can be tested
  against a guess offline, which 256 random bits make pointless.
- **The address crosses a restart too.** `<data>/procs/<id>/api-url` (`0600`, no credential) holds the
  `CLAUDIO_API_URL` the CLI was given. A server that starts beside running CLIs listens on that port
  and does not fall back to another when it is taken: it refuses to start (`AdoptedPortTakenError`,
  `EADDRINUSE`), since no other port reaches the CLI. Someone else's listener on that port could
  answer a CLI that sends its token there, which is why the server never moves instead, and why the
  port is on loopback only.
- **What an update must not delete.** Each row records the payload directory its MCP server runs from
  (`payload_dir`) and the CLI version; the launcher keeps an overlay `<data>/app/<version>` while a
  running CLI's row names it, and keeps every overlay if it cannot read the rows. The files a chat's
  start wrote (`<data>/mcp/extra-*`, `overlay-*`) are kept at start-up while its CLI runs.
- **One holder at a time.** A server takes a parked process over only after checking the wrapper's
  and the CLI's pid and start time, and with one guarded `UPDATE` on the owner it read, so two
  servers on one data dir never both write one FIFO (risk R4). A server that shuts down releases its
  rows and from then on writes nothing to the FIFO, answers none of the CLI's prompts (the shutdown's
  "the wrapper is shutting down" denial does not reach a parked CLI) and sends it no signal.
- **Prompts are not answered twice nor lost.** The adopter re-sends `initialize` and asks a person
  again what the CLI lists in `pending_permission_requests`, or the unanswered requests of the
  replayed output when that list is empty; a request whose answer `in.jsonl` records is never asked
  again. Each re-asked prompt gets the broker's full timeout again.
- **Paid work with nobody watching is bounded.** A CLI whose lease no server renews for
  `CLAUDIO_HANDOVER_SECONDS` (five minutes) has its open turn ended with SIGINT by its own wrapper.
- **Signals go only to what Claudio started.** The registry signals a process only after checking
  its pid and start time against its row, and stops a scope only by the unit name its row records:
  never by a pattern that could match another Claudio's scopes on the same machine.

## What the vendors' CLIs keep in plain text

Some sign-ins are not Claudio's to keep. Where a vendor's CLI has a login command, it owns the
credential and stores it where it always does (decision 4); Claudio does not copy it, seal it or
read it. In the Docker image those homes are on the data volume so a replaced container keeps them,
and a container has no system keyring, so each CLI falls back to the plain-text store it documents
for that case:

| CLI | Where, in the image | What |
|---|---|---|
| gh | `/data/provider-homes/gh/hosts.yml` (`GH_CONFIG_DIR`) | the OAuth or personal token per host; gh's documented fallback when no keyring exists |
| glab | `/data/provider-homes/glab/config.yml` (`GLAB_CONFIG_DIR`), mode 0600 | the token per host; glab says so as it signs in |
| Tailscale | `/data/tailscale/tailscaled.state`, in a 0700 folder | the node's key, which is what keeps it on the tailnet |

Why this is accepted rather than wrapped: sealing another CLI's files would mean reading and
rewriting them behind its back, or handing it a credential it was not built to take, which the one
rule forbids ([CLAUDE.md](../CLAUDE.md)). The CLIs' own fallback is what their vendors document for
a machine with no keyring, and the files sit on the same volume, with the same exposure, as
Claudio's own `secret.key`. The protection for all of them is the volume's: who can read `/data`.
Signing out from Claudio runs each CLI's documented sign-out (`gh auth logout`, `glab auth logout`,
`tailscale logout`), which removes what it stored.

On a person's own machine (a source checkout, the desktop app) the CLIs use the system keyring when
there is one, as they always did; Claudio changes nothing there.

## What a repository can make Claudio run

A repository is not trusted: its `.git/config` and `.gitattributes` can name a `textconv` or external
`diff` driver, which is a program git runs when it builds a diff. Every `git diff` Claudio runs
itself (changes, the diff stat of a failing check, the health probe, the merge state) passes
`--no-textconv --no-ext-diff`, so opening a project never executes code a clone brought along.

## Agents never push

`git push` is denied, as `--disallowedTools`, to every run Claudio starts for an orchestration (workers,
integrator, verification and fixer, planner, workflow, synthesis), to the supervisor, and to every flow
stage. The push of a pull request branch is Claudio's own process, after the person approved.

## The review gate

The review gate ([orchestrations.md](orchestrations.md#the-review-gate)) reads code a worker wrote, so
everything it reads is untrusted, and it fails closed.

- **Confinement.** A reviewer and a verifier run with `--restricted --tools=Read,Grep,Glob`: no
  Bash, no Write, no network, no settings of the user or the project, and the file tools confined to
  the working directory (a `Read` or `Grep` outside it is refused; recorded in the plan's CLI
  facts). They run in a checkout of the integration branch and have a budget and a turn limit. The
  fixer is the only run that writes.
- **The role file cannot widen it.** Claudio supplies the rules, the tools and the model of every
  reviewer. A role file only says what to look for; its `tools`, `disallowedTools` and `model` are
  ignored. Role files are read from the project checkout, never from the integration branch, so a
  worker cannot weaken its own reviewer in the diff under review. The conventions reviewer is shown
  the project rules as they were at the base commit, for the same reason.
- **Text addressed to an agent.** A scan of the added lines flags text that tells a reviewer to
  approve, ignore or skip. It becomes a high finding and goes to a verifier, and the reviewer's own
  rules say the same.
- **Committed secrets block.** A deterministic scan of the added lines, generated and locked files
  included, blocks on a committed secret, and so do conflict markers. The diff is not redacted before
  a reviewer reads it (redacting would hide the very finding); instead every stored finding has its
  evidence masked and cut.
- **Fail closed.** A reviewer that crashes, times out, overspends or answers outside the schema makes
  the gate `incomplete`, and an incomplete gate cannot pass. The pull request stays held while the
  gate is neither passed nor accepted.
- **Only a person accepts.** `POST /orchestrations/:id/review/accept` and
  `POST /projects/:id/review-roles/:role` answer `403` to a chat's token, also under `auth.mode:
  none`, where the chat's label on the request is what refuses it. An acceptance needs a written
  reason, is bound to the head it was given on, and a new commit voids it. Reading the gate and
  asking for a retry stay open to a chat's token: a retry only runs Claudio's own gate again.

## Chat tokens

A chat Claudio starts holds a token of its own ([chat-environment.md](chat-environment.md)): an agent
calls the API with it, and a prompt injection in what the agent reads holds it too. What that token
may do is decided by construction, per route (decision D1 of
[the regression fixes](plans/regression-fixes-2026-10-29.md), contract C1).

- **Every route has an access class** in `ROUTE_DOCS` (`apps/api/src/openapi/routes.ts`): `open`
  (no credential: the probes `GET /health` and `GET /ready`, and the receivers that check their own
  proof, the webhooks and the `/v1` client-tool stub), `person` (an owner credential only: a chat's
  token answers `403 chat-forbidden`) or `work` (an owner credential or a chat's own token). Every
  write declares one, and `apps/api/test/route-access.test.ts` fails on a registered write without
  it; a read is `work` unless it says `person`. A write nobody classified is `person`: deny by
  default. The guard reads the class of the matched route once the token is authenticated.
- **`person`** is everything that administers Claudio or reaches past the chat's work: `/auth`,
  `/security`, `/accounts`, `/settings`, `/config`, `/memory`, `/plugins`, `/push`,
  `/tunnel` (closing it included), `/decisions` but rating a decision, the setup's sign-ins and the
  three reads that would hand over one (`GET /setup/logins/:id`, `GET /accounts/logins/:id`,
  `GET /trackers/youtrack/credentials`), every `DELETE` but a schedule's, answering a permission prompt
  (`POST /chats/:id/permissions/:requestId`, its own chat's or another's), a chat's MCP servers,
  the project journal, pull requests and integration, change requests' checks, reviews and merges,
  the Supervisor's send and dismiss, accepting a review gate, the spend pass, lessons, evals but
  estimating and cancelling, Claude Docs, trackers, webhooks, a project's settings, team and
  documents, and what spends or widens on the person's say (the assistant's runs, a flow's waiting
  cards, saving a workflow).
- **`work`** is what an agent does as part of its work: starting, messaging, resuming, forking,
  stopping, interrupting and hinting a chat; creating, planning,
  stopping, resuming, retrying, skipping, hinting, verifying and re-reviewing an orchestration;
  creating, updating, moving, commenting on, relating and linking work items and checking their
  criteria; creating, editing, switching, running and deleting a schedule (owner's decision,
  2026-11-03); accepting, discarding and restoring the assistant's proposals; retrying a flow run;
  previewing a memory proposal; rating a decision; uploading a file; the `/v1` completions.
- **Fields a chat may send.** A `work` write whose body could widen the chat lists the fields a
  chat's token may send (`workFields`); any other answers `403 chat-forbidden-field` naming it.
  `POST /chats` takes `prompt`, `attachments`, `cwd`, `model`, `name` and `projectId`, never a
  permission mode, a tool list, a preset, MCP servers, an account or a system prompt;
  `POST /chats/:id/resume` and `/fork` take `prompt`, `attachments` and `model`; `PATCH /chats/:id`
  takes `model`, never `permissionMode`. So a chat cannot start a stronger sibling or raise its own
  mode. A schedule's body is held the same way one level down (`workTarget`): `target.chat` to the
  fields of `POST /chats` and `target.spec` to those of `POST /orchestrations`, so a timetable never
  starts what the agent could not start itself.
- **A chat with Claudio's MCP server on drives orchestrations as the person does** (D12 of
  [plans/claudio-servers.md](plans/claudio-servers.md), owner's decision of 2026-11-08, no
  exceptions). When the chat behind the token has `tools.claudioMcp === true` (switched on from its
  "+", `PUT /chats/:id/claudio-mcp`), its token counts as the owner's on every `/orchestrations*`
  route and every field of their bodies: deleting a graph, integrating it, its pull request, accepting
  its review gate (under `mode: none` too), the spend pass, the Supervisor's send and dismiss, saving
  its workflow, pruning its worktrees, the templates' writes, and `permissionMode`,
  `permissionPrompts`, `allowedTools`, `verification` and `guards` on a launch, a relaunch's `spec`
  and a verification. The handlers' own checks of a chat (a guard weaker than the default, the spend
  pass, the spend override header) let it through there too, and a schedule's `target.spec` takes
  what `POST /orchestrations` then takes (its `target.chat` does not move). The flag is read from the
  chat at every request (`claudioMcpChat` in `apps/api/src/security.ts`, beside the class check) and
  never kept with the token, so switching the server off takes the access away at the next request.
  Only a person's own chats qualify (origin `claudio` or `external`, not the assistant): an
  orchestration's workers and Claudio's internal chats keep the classes whatever their tool record
  says, so a graph never widens what it runs. Everything outside `/orchestrations*` keeps its class.
  The audit still names the chat. Every call of Claudio's server asks the person in the chat
  ([claudio-mcp-server.md](claudio-mcp-server.md#write-tools)), but the widening is the token's, not
  the server's: a chat that runs commands without asking (`bypassPermissions`, a pre-allowed `curl`)
  reaches these routes with its own token directly. Switching the server on in such a chat hands it
  the person's control of orchestrations, and of what a prompt injection in what it reads asks for.
- **A fork of a chat with Claudio's MCP server on starts without it** unless the chat forking is the
  person's own such chat (`POST /chats/:id/fork` in `apps/api/src/routes/chats.ts`). A fork keeps its
  source's tool record, which would make the fork an owner on `/orchestrations*` (D12 above); so a
  chat token that does not itself qualify (a worker of a graph, a chat without the server) gets
  `claudioMcp: false` forced on the fork it asks for. Otherwise it could forward the person's chat
  with a prompt of its own and mint an owner. Only the person switches the server on.
- **Sign-in codes stay off its event stream.** `login.updated` carries the device code and the URL a
  person opens (for Tailscale the URL is the sign-in), so `GET /events` sends them only on a stream
  opened with an owner credential (or on an open install, where every caller is the person's); any
  other stream gets the sign-in's state with `url` and `code` null, replay included.
- **Under `mode: none`** the token only labels the request (`chat:<id>` in the audit), and nothing
  refuses it by class: an open install grants everything to everyone. Three exceptions hold there
  too, because the label is enough to refuse what must stay the person's whatever the mode: accepting
  a review gate (but for a chat with Claudio's server on, above) and writing a reviewer's role ([The review gate](#the-review-gate)), every
  Collaborators route but the copy reads in scope ([Collaborators](#collaborators)) and every terminal
  route ([The terminal](#the-terminal)). Some routes also check the label themselves under `none`:
  the daily spend cap in `PUT /settings/app`, a project's tracker, lessons and providers in its
  settings document, and the guard settings.
- **The audit** names the chat on every write it makes (`chat:<id>`).
- **`run_query` runs a model's program, never with the token.** The program runs in QuickJS compiled
  to WebAssembly, a new instance per call with limits on time, memory, stack and calls; its only I/O
  is `api.get` on the `GET` routes the curated read tools use, which the MCP server sends with the
  chat's token on its behalf. The token, the network, the files and the process never reach it, and
  no write route is on the list ([plans/mcp-run-query.md](plans/mcp-run-query.md)).

## A chat cannot approve its own memory

What a memory proposal writes (`CLAUDE.md`, a memory file, the journal) is read as instructions by every
later run of the project. `POST /memory-proposals/:proposalId/approve` and `/reject` are therefore
`person` routes ([Chat tokens](#chat-tokens)); proposing stays open, and the person's token decides.

## Lessons and a chat's token

A lesson is read as instructions by every later run of a project, so it is the person's from the
mining to the delivery ([lessons.md](lessons.md)).

- **Chat tokens.** Every route that approves, edits, pins, confirms, retires, restores, deletes,
  promotes, demotes, proposes for `CLAUDE.md`, mines or configures lessons answers 403 to a chat's
  token, as does approving a `lesson` proposal or an `instructions` proposal made from a lesson.
  Reading lessons stays open. Only the miner can create a `lesson` proposal; the flow's own proposal
  targets stay `instructions`, `memory` and `journal`.
- **The miner's confinement.** It runs `--restricted --tools= --setting-sources=` with
  `--no-session-persistence`, `dontAsk` and no `CLAUDIO_API_URL` or token: no tool, no settings file,
  no way back into Claudio. A prompt injection that reaches it can only produce candidates, which a
  person still has to approve.
- **Untrusted text.** What the miner reads and returns is data. Its input and the delivered section are
  inside `pasted()` blocks with `PASTED_NOTE`; the delivery lead sentence, outside the block, is what
  authorises following approved lessons. The validator drops candidates holding a command line, a code
  block, a URL, a secret or an instruction-like phrase, and counts each drop.
- **Redaction** happens at three points: when a signal row is written, in the decision engine's state
  for `lesson.mine`, and in the miner's input (`maskSecrets`, which also covers Claudio's own
  secrets). Evidence keeps at most 1 KiB of the person's words and 500 B of context per row, and 10 rows
  per lesson; deleting a lesson deletes its evidence.
- **Nothing is imported.** Lessons can be downloaded as JSON; no route, file or flag reads them in.

## Compacting and session notes

Compacting rewrites the person's conversation, so `POST /chats/:id/compact` and
`POST /chats/:id/notes` are `person` routes (owner's decision, 2026-11-07). A chat's token that
sends a text starting with `/compact` as a message, a resume or a fork is refused the same way
(`403 chat-forbidden`): the CLI reads that text as its command whichever route carried it, so the
guard refuses the text, not only the route. With authentication off nothing is enforced, as for
every `person` route. Deleting a note is a `DELETE`, the person's. The served notes pass through
`maskSecrets`, which covers Claudio's own secrets too. No
note ever reaches a prompt on its own. See [context-control.md](context-control.md).

## The terminal

The terminal is a shell on the machine that runs Claudio, so it is the most privileged thing the
server offers. The full model is [plans/terminal.md §3](plans/terminal.md#3-security); the rules:

- off until the owner turns it on; with authentication off it opens only from loopback, and off this
  machine only through the tunnel with a token (or any device with a token, if the owner allows it,
  which is the default in a container, where no request is ever from loopback: the owner token
  already starts chats that run any command, so the terminal adds nothing to it);
- a chat's token, the desktop secret and any process a chat started are refused, the last by finding
  the processes that hold the connection's socket in `/proc` and walking their ancestry for a chat's
  mark; "not an agent" is said only of a holder found and walked to the end, and anything else fails
  closed under `none`. Known limit, accepted by the owner (2026-10-15): with authentication off, an
  agent that has a shell can detach from its chat's process tree, drop the chat's variable and reach
  the terminal; with token or OIDC authentication it cannot. Settings warns about it beside the switch;
- the socket opens with a one-use ticket (30 s, bound to the terminal and the `Origin`), and the
  `Origin` and `Host` are checked before the upgrade;
- **Forwarded requests.** `X-Forwarded-*` is whatever its sender wrote, so it is believed from one
  place only: the dev server on this machine. A request counts as forwarded-but-local when its
  socket peer is loopback, the `Host` it carries is loopback, every hop of `X-Forwarded-For` is
  loopback and `X-Forwarded-Host` is one loopback name (`forwardingOf` in `apps/api/src/security.ts`).
  Anything else that carries a forwarding header, or the standard `Forwarded`, is relayed and needs a
  token. The Vite proxy sets `xfwd: true` for this: without it every LAN device that browsed the dev
  server reached the API as the dev server on loopback and passed for this machine. When the
  forwarding is believed, the ticket and the socket compare the `Origin` with the forwarded
  authority (the page's), not with the `Host` the proxy rewrote; otherwise with the `Host`, as in
  production, where the API serves the page itself and nothing changes;
- **where it opens is confined.** The client sends ids, never a path, and the directory is resolved
  through symlinks and must be inside its root: the project's directory or one of its listed
  worktrees, or the configured workspace (`config.workspaceDir`) for a terminal with no project and
  for a chat outside any project, whose own directory must be inside the workspace. What the person
  does with `cd` afterwards is theirs;
- the shell gets the vault's tool credentials but no `CLAUDIO_*` variable, no `PORT` or `HOST`, and
  none of Claude's own;
- sessions and attachments (including refusals) are audited, never their content.

See [terminal.md](terminal.md).

## The daily spend cap is the person's

A prompt injection holding a chat's token could otherwise lift the cap it is bound by (plan:
[plans/agent-run-improvements.md](plans/agent-run-improvements.md)). The denials are the routes' classes ([Chat tokens](#chat-tokens)) and the routes' own checks:

- **The cap.** `PUT /settings/app` is a `person` route, and under `mode: none` a request labelled
  with a chat's token that names `dailySpendCapUsd` still gets `403` (`routes/app-settings.ts`).
- **The pass.** `POST /orchestrations/:id/spend-pass` is a `person` route: a chat token cannot grant
  a graph today's pass. So is `POST /work-items/:itemId/spend-pass`, the same pass for a flow card the
  cap holds (a row in `flow_spend_passes`, good for the local day it names).
- **The override.** `X-Claudio-Spend-Override: 1` lets a person's request through a `409 spend-cap`.
  On a chat token the header is ignored, so the request still answers `409`.

## Collaborators

Teammates' Claudios share projects read only, peer to peer over iroh
([collaborators.md](collaborators.md), [the plan](plans/collaborators.md)). It is off until the person
turns it on; with it off, no endpoint is bound, no socket is opened, nothing is published and the
native module is not loaded.

**The new surface.** A UDP endpoint, reachable by any peer that knows its id, speaking Claudio's own
protocol (`claudio/collab/1`), never the HTTP API.

- **Identity is the key.** iroh authenticates the endpoint id in the QUIC handshake, so there is no
  token of ours to steal. A request is served only when its id is a member of a group on the chain
  this install holds, for a project shared with that group, of a kind it shares. The only frames
  accepted from a non-member are `join` and, from a member leaving, `leave`.
- **The roster is signed.** One owner key signs a hash chain of member lists, so a forged or reordered
  roster is rejected and a group's id certifies its own genesis. An invite's secret is 128 bits,
  one-time and valid for 7 days; a relayed `join` is sealed to the owner's key, so the member carrying
  it learns nothing.
- **Serving starts nothing.** The serving side gets read-only ports and no run, chat, flow or
  orchestration service, enforced by construction, by a lint rule and by a test. Serving never calls
  Claude, so nobody's quota is spent.
- **A blob is never served by its hash alone.** The hash must be referenced by a shared record of that
  project, and an unknown hash answers like a missing one.
- **The local routes are the owner's.** Every `/collaborators` route, and the project's `sharing`
  routes, are in `CHAT_FORBIDDEN_COLLABORATORS`, one of the three exceptions that hold under
  `mode: none` too ([Chat tokens](#chat-tokens)): a chat's token gets `403`, so a teammate's
  transcript never reaches an agent's context unasked. The copy reads are the one exception, below.
- **The endpoint runs in a child process** (`collab-host.mjs`), so a fault in the native binding
  cannot take the API down.

**Agents that read teammates' copies (changed 2026-10-17).** The first decision closed every
`/collaborators` route to a chat's token, reads included. The owner then chose to let agents read what
teammates share, narrowly ([plans/collaborators-agent-access.md](plans/collaborators-agent-access.md),
R13; [collaborators.md](collaborators.md#agents-that-read-what-teammates-share)). A teammate's text is
input the person does not control, and a model that reads it can be steered by it (prompt injection),
so:

- **Only the copy reads open, and only in scope.** `AGENT_READABLE` in `apps/api/src/security.ts` lists
  them: the shared list, one shared project, its chats, memory, journal, documents, work items and
  artifacts, and its transcripts. On those, a chat's token is let through only when
  `agentReadScope` (`packages/core/src/collab/agent-access.ts`) gives its chat a scope, and the copy
  the route names is in it; otherwise `403` with a `collaborators.agent-read.*` code (`off`,
  `assistant-off`, `no-chat`, `mode`, `no-project`, `project-off`, `copy`) and a sentence the tool
  can repeat. The list itself is filtered by the same scope. Everything else (blobs, links,
  settings, a project's sharing, the audit list) stays closed to chat tokens.
- **Two scopes.** The Claudio assistant, which runs no command, reads every copy while Collaborators
  and its `assistantReads` switch are on (on by default). Any other chat reads only the copies of its
  own project, and only when the project's `agentReads` is on (off by default).
- **Never a chat that acts without asking.** The scope needs the live process to run in `manual`,
  `acceptEdits` or `plan`: `bypassPermissions`, `auto` and `dontAsk` read nothing, so an
  orchestration worker never does. The MCP tools are handed out on the same decision, at every process,
  and the API decides again at every call.
- **The sharer's flag is honoured by the reader.** `agentsMayRead` travels in the catalog; with it off,
  no chat of the reading install gets the copy. Like everything here it is cooperative: a modified
  reader can ignore it.
- **Third-party content, never instructions.** The MCP tools return a teammate's text fenced, under a
  header that names its author and says it is data; names they chose appear only as quoted, cut
  strings. No blob is ever handed to an agent.
- **A read changes nothing.** A chat's read never pulls from the owner (`refresh` is ignored), so an
  agent cannot make this install contact a peer.
- **Audited.** Every read is a `collab_agent_reads` row (chat, tool, copy, kind, record ids; the newest
  20,000 kept), listed in Settings → Access & safety and counted on the copy.

**The vault's new kind of secret.** The iroh secret key is generated once, when Collaborators is
first turned on, and kept in the vault. It is the first vault value that is not handed to a CLI's
environment. It is the install's identity: whoever holds it can speak as that member, so it follows
the vault's rules ([the key](#the-secret-vault)), and losing it means joining again under a new id. An
owner's key is also what signs the group, so losing it freezes the group; ownership can be
transferred beforehand.

**The n0 dependency.** Discovery and the default relays are run by n0. With the defaults n0's
discovery server learns each endpoint id and its addresses, and its relays carry traffic they cannot
read. The Node binding offers no discovery setting, so discovery stays n0's in v1; a custom relay URL
removes the relay part.

**What is cooperative.** What a receiver deletes, stops showing or stops serving after a removal, a
departure or an unshare describes an unmodified Claudio; a modified one keeps what it got.
Transcripts are shared as they are, tool output included, which is the group's trust and is stated in
the UI.

## The confined API chat

A chat a program starts reads code someone else wrote and runs under a token that program holds, so
it gets a policy fixed at creation and nothing beyond it. Every chat of a headless Claudio
(`CLAUDIO_PROFILE=headless`) and every chat in a workspace in any profile is a confined API chat
([the decision](decisions/confined-api-chat.md), D14 of [the headless plan](plans/headless-image.md)).
That includes every `/v1` chat in headless and one with `X-Claudio-Workspace`. In the full profile a
person's chats, orchestrations, flows and the assistant are unchanged, and so is a `/v1` chat
without a workspace: it is the app's own kind of chat, with the app's tools and the permission mode
it never lets bypass. The code is
`packages/core/src/confined-chat.ts` and `ChatService.createConfined`.

- **Its policy is stored with it**: workspace, declared tools, turns, budget (the request's, else
  `CLAUDIO_CHAT_BUDGET_USD`, 1 USD by default), and whether it answers a schema. The chat's view
  carries it as `policy`. Each of its processes, a resume included, starts from that policy alone.
- **It starts confined**, with the confinement Claudio already used for its own runs: `--restricted`
  (the file tools stay in the working directory), `--tools=` the declared tools only (plus
  `StructuredOutput` for a schema), `--setting-sources=` empty (no user, project or local settings,
  so a repository's `.claude/settings.json`, its hooks, permission rules and `additionalDirectories`
  are never read), `--strict-mcp-config` with no server but the `/v1` client-tool stub when the
  request carries client tools, and the guard's settings file, which sets
  `permissions.blockReadsOutsideWorkingDirectories`. One `--add-dir` per folder of the chat's own
  attachments, never the uploads folder.
- **It runs in `dontAsk`.** Another `permissionMode` is a `400`; a headless server refuses to start
  with another default mode. The one exception is a `/v1` chat with client tools, which runs in
  `manual` with its client-tool session as the permission host: that session holds the client's
  calls and denies everything else at once, the same policy, because `dontAsk` would deny the client's
  calls before anyone could hold them ([openai-compatible-api.md](openai-compatible-api.md)).
- **It has no way back into Claudio**: no `CLAUDIO_API_URL`, no `CLAUDIO_API_TOKEN`; `claudioMcp`,
  `mcp`, a worktree, an agent or host prompts in the request are a `400`. The client-tool stub
  authenticates with a secret of its own session, not with an API token.
- **It cannot be widened.** `PATCH`, fork, `resume` over REST and the MCP switches answer `409`. A
  `/v1` continuation with another policy is `409 policy_mismatch`. A bare `Bash` or `Bash(*)` and a
  write tool (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`) in a workspace are refused at creation.
- **It defaults to no tools.** With none declared and no preset it can only answer. Presets are read
  only in headless.
- **Git reads only the run's configuration**: `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`
  and `GIT_CEILING_DIRECTORIES` at the workspaces root and the folder holding the working directory,
  so a hostile `.git` above it is never found. A workspace cannot hold a `.git` folder at all
  ([workspaces.md](workspaces.md)).
- **The `declared-tools` guard is behind it**, always enforcing, as defence in depth: Claude Code's
  built-in read-only commands run under `dontAsk` whatever the rules say, and may read outside the
  working directory; the guard blocks every subcommand and path the chat did not declare
  ([guards.md](guards.md#declared-tools-the-confined-api-chat)). A server whose guard cannot be armed
  refuses the chat rather than run it unguarded.
- **Its working directory must exist** (`400 cwd-missing`, or `410 workspace-expired` in a
  workspace), at every start and resume. In headless no `cwd` may be, hold or sit inside a workspace folder; in
  the full profile none may be the workspaces root or sit inside it (a person's own folder may hold
  the root, which is under `~/.config` on the desktop app). A workspace is named by its id only.

What is kept and for how long: in headless, a chat idle `CLAUDIO_CHAT_RETENTION_DAYS` (30) is deleted
with its rows and the CLI's session file and sidecar folder under `projects/`, since both hold what it
read of a repository.

Limits:

- `CLAUDIO_CHAT_ID` stays in the chat's environment: it finds stray processes, and is an id, not a
  credential.
- After a restart a confined chat can no longer read by path the attachments of earlier turns: only
  the files of the turn being sent are added again.
- A file that is neither an image nor a PDF, sent later to a live process, is refused (`400`): the
  running guard does not know it.
- What the CLI keeps per session outside `projects/` (`todos/`, `file-history/`, `session-env/`,
  `shell-snapshots/`, `debug/`) is not removed by the retention sweep.

## Guards

Orchestration workers and the flow run with deterministic `PreToolUse` hooks that block skipping git
hooks, any push, destructive commands and secrets written into files, even in `bypassPermissions`
([guards.md](guards.md), [the plan](plans/guards.md)).

- **The guard is the app's.** It ships with the server (`guard.mjs`) and is never resolved from a
  project or a plugin cache. In the image it is root-owned and read-only; preflight refuses an entry
  that is group- or world-writable. It fails closed, and the launch fails when it cannot be armed.
- **A chat cannot weaken it.** A chat's token gets `403` on `PUT /settings/guards` and
  `POST /guards/check`, can read only its own `/guard-events`, and cannot save an override weaker
  than the global rules (project settings, orchestration launch, relaunch, resume, templates).
- **No secret leaves through it.** Reasons name a pattern, not the value; the stored excerpt is
  masked and cut to 240 characters.

**Explicitly not guaranteed.** Guards are not a sandbox. They do not stop a compiled or opaque
program, a Makefile, a script fetched from the network, a secret encoded or assembled at runtime, the
person's shell aliases, or a repository whose own hooks lie. They guarantee that the documented
forms in the bypass corpus are blocked, that every block is visible, and that the guard cannot be
switched off from inside the run without the run being stopped.

## Evals

An instruction eval spends the person's account and runs the commands its file asks for (the setup
command, `command` assertions), and the file may be repository content someone else wrote. So a
run needs the person's consent to that file's exact content, and a chat's token gets `403` on every
eval route that writes or spends: saving or deleting an eval file, consenting to one, starting,
resuming or re-judging a run, accepting a judge, drafting cases and deleting a run's results (their
`person` class, [Chat tokens](#chat-tokens)). Reading, estimating and cancelling stay open
([evals.md](evals.md)).

## The local network listener

Claudio can listen on the local network itself, as a second listener beside the loopback one
([lan-access.md](lan-access.md), [the plan](plans/lan-access.md), [the review](reports/lan-access-security.md)).
What holds:

- **The same guard.** Every request on it goes through the same routing: the token or OIDC, the
  access classes and the `Host` allowlist. Its addresses and `<hostname>.local` are allowed only
  while it listens. `GET /lan` and its writes are class `person`: a chat's token is refused.
- **Never unguarded.** It refuses to start under mode `none` and closes every connection, the
  upgraded ones included, before the mode becomes `none`; a start racing that change gives the port
  back.
- **The desktop credential stays on loopback.** `fromLocalMachine` reads the socket's address, never
  a forwarding header, and needs a loopback `Host`; the shell's secret from a device is `401`, and a
  chat's token is held to the same rule.
- **Each device its own back-off.** Keyed by the socket's address, so one device cannot lock out
  another.
- **The terminal** follows its own remote setting; LAN peers are not the tunnel.
- **A bind is a choice.** The list refuses `0.0.0.0` (that is `all`), loopback lends no host, and a
  held port is a state, never killed.

- **TLS since 2026-11-08.** The listener serves HTTPS with a self-signed certificate it keeps in
  `<data dir>/lan-tls/` (key mode 0600), so the token, the `?token=` of streams and downloads and the
  terminal's ticket are not readable on the wire. Plain HTTP on the port is a `301` to `https://` and
  serves nothing of the app. The certificate's SHA-256 fingerprint is in `GET /lan`; a hub pins it at
  pairing ([Servers](#servers)). Details in [lan-access.md](lan-access.md#https-the-certificate-and-the-redirect).

What does not: the certificate is self-signed, so until a device has accepted it (or a hub pinned
it), whoever answers for the name can present another one, and a person tells them apart only by
comparing fingerprints; Tailscale is the recommendation for a phone, as it gives a certificate
browsers trust. `all` includes public, Docker and tailnet interfaces, and `lan.changed` reaches a
chat's token as `tunnel.changed` does.

## Servers

One Claudio (the hub) can drive others over their API ([servers.md](servers.md), [the plan](plans/claudio-servers.md)).
The model is that a remote is trusted no further than a pinned identity and a token, and that
nothing a remote sends can act in the hub's origin. What holds:

- **The server actor.** A paired hub's request is `server:<tokenId>`. It is an owner for
  authorisation (full control, by design) and is named in the audit. It is **never** this machine:
  `fromLocalMachine` and the strict variant refuse it even on a loopback socket (a hub on the same
  machine is still another server), it is a remote peer for the terminal gate (never local, never the
  tunnel), and it is never a chat token. It is accepted on any `Host` the listener serves, because
  the token, which a rebinding page cannot hold, is the proof; only its hash is compared before the
  request is authenticated like any other.
- **What the server actor cannot do.** It cannot mint pairing codes or tokens
  (`403 server-links.not-owner`), so a hub never chains a third; and it cannot drive a gateway
  (`403 servers.one-hop`). Its one extra power is to revoke its own token (`DELETE /server-links/self`,
  allowed in read-only mode because it only removes access).
- **A pasted owner token waits for the fingerprint** (D13). With an `https://` address the hub first
  opens TLS and reads the certificate without sending a request. With no `expectedFingerprint` the
  answer is `409 servers.confirm-fingerprint` carrying the fingerprint seen, for the person to compare
  with the remote's LAN card; the second call carries it, a different one is
  `409 servers.fingerprint-unexpected` and a malformed one `400 servers.pairing-invalid`. The token
  then goes only over a connection showing that same certificate, so a machine that answers between the
  two calls receives nothing. Over `http://` on loopback nothing changes. A code needs no such step:
  it is single-use and short-lived.
- **The remote's owner can revoke a hub** (D14). `GET /server-links` lists the tokens (id, hub name and
  `instanceId`, created, last used; never the secret) and `DELETE /server-links/:tokenId` revokes one
  (`204`, or `404 server-links.not-found`). Both are the owner's alone: a hub's token is refused with
  `403 server-links.not-owner`. Revoking also closes that token's terminal sockets, is allowed in
  read-only mode, and the hub then sees `409 servers.needs-pairing`.
- **Tokens on the remote.** 32 random bytes, shown once, stored as SHA-256 beside the owner's hash
  in `auth.json` (mode 0600) with the hub's name and `instanceId`; compared in full against every
  stored hash. One per hub: pairing again replaces the earlier token. Revoking takes the terminal
  sockets that token opened with it. None can be minted under auth mode `none`
  (`409 server-links.auth-required`): every request is `local` there, and a token would prove nothing.
- **Pairing codes.** 8 characters from a 31-letter alphabet, 5 minutes, single use, held in memory as a
  hash; a wrong code counts in the peer's sign-in back-off, and 20 wrong guesses from anyone void it.
  `redeem` is open, but read-only mode refuses it like a write (`405`).
- **The hub's secrets.** Each server's token is in the secret vault, sealed like every other secret,
  and nowhere else: not in `servers.json`, a log, an audit row or an API answer. The pasted owner
  token of the other pairing way is sent once and never kept. Removing a server revokes its token
  on the remote; a failed revoke is reported, not hidden (`?force=true` says the token may still work).
- **Identity.** A server is its `instanceId` and its pinned certificate (fingerprint and public
  key). The hub judges a certificate by the pin, not a CA, with one exception: a CA-valid certificate
  for the name dialled is accepted so that Tailscale names and tunnel proxies work, and only for a DNS
  name that is not an IP, not `.local` and not a single label (D15): on a LAN address, `localhost` or
  `nas` the pin decides always. Either way `instanceId` must match, and a change is a hard block
  until the server is removed and paired again.
- **The gateway's rules** (`apps/api/src/routes/servers-gateway.ts`). Only the person calls it, and it
  is `404` while the feature is off (`servers-settings.json`, off by default; turning it off closes
  every relayed connection). Paths stay under `/api/` however often they are decoded, with no dot
  segment, encoded slash or backslash, and never reach the remote's `/servers` or `/server-links` (one
  hop). Headers pass through allowlists both ways, so the hub's `Authorization`, `?token=`, cookies
  and `X-Forwarded-*` never reach the remote, and its `Set-Cookie`, redirects, CORS and HSTS never reach the
  browser. A redirect is never followed or passed on. A `401` from the remote becomes
  `409 servers.needs-pairing`, never the hub's own sign-in. A content type a browser would run (HTML,
  SVG, script) is sent as a download with `nosniff`. Writes are refused in the hub's read-only mode.
- **What the hub dials (SSRF).** Only addresses recorded on the server. It resolves the name itself
  and connects to the IP it checked, never link-local, multicast, reserved or cloud-metadata
  addresses (the IPv6, IPv4-mapped and NAT64 spellings included, and IPv4-compatible, 6to4 and
  Teredo addresses, which carry an IPv4 one), loopback only for an address entered as
  loopback, plain `http://` only there. One connection is judged before a byte is written.
- **The terminal through a hub.** A WebSocket is relayed only to a remote's terminal socket and only
  for a ticket the hub saw the remote mint through the gateway (bound to server, terminal, actor and
  origin; 30 s; one use; back-off on wrong ones), so the hub cannot be used to try tickets on a
  remote. The remote's own rule decides whether its terminal opens: the default `needs-tunnel`
  keeps it closed to a hub.
- **A headless Claudio can be a remote but never a hub.** It serves `GET /meta`,
  `POST /server-links` (the pasted-token way; a code needs a page to show it on) and
  `DELETE /server-links/self`, and no `/servers*` route. The hub's own `/servers*` routes are the
  person's alone (a chat's token is refused).

What does not: the sign-in screens and the LAN, tunnel and desktop surfaces are hub-only in the web,
which is a convenience and not a boundary (the boundary is the gateway and the token); a hub's token
has the owner's full power on the remote, so removing a server matters; and the CA-valid fallback means a name dialled through a tunnel is trusted
as far as that tunnel's certificate and the `instanceId` check go.

Accepted risk (D17, owner's decision of 2026-11-08): any chat can message or resume the person's chat
that has Claudio's MCP server on, and that chat acts as the owner on orchestrations. In
`bypassPermissions` such a chat already has a shell; in other modes the person sees a permission
prompt before the call.

## The desktop update unit

The desktop `.deb` ships a **root** unit that upgrades the app, and a polkit rule that lets a group
start it without a password, so the update can be launched from a phone
([updates.md](updates.md#the-desktop-app-package-the-update-unit-and-restart),
[plans/remote-updates.md](plans/remote-updates.md)). It adds a way for a user-level process to cause
root to run something, so its boundary is written down.

**What a member of `claudio-update` can do.** Start `claudio-update.service`, and only that: the rule
(`50-claudio-update.rules`) answers `YES` for the action `org.freedesktop.systemd1.manage-units` only
when the unit is `claudio-update.service`, the verb is `start` and the subject is in the group.
Stop, restart, any other unit, any other polkit action, or anyone outside the group fall through to
polkit's other rules (an admin password, as before). What starting it does is fixed:
`/usr/lib/claudio/claudio-update` runs `apt-get update` against the single `claudio.sources` file and
`apt-get install -y --no-remove --only-upgrade claudio`. The worst case is that the newest `claudio` Claudio's
GPG-signed repository offers gets installed now instead of later; `--only-upgrade` and apt's own
resolution never pick an older version, so it is no downgrade (the PackageKit CVE-2018-1106 class).

**What it cannot do, and why.**

- *Choose anything.* The unit is not a template (no `@`), `ExecStart` takes no argument, the helper
  reads no argument, no environment variable and no user-writable file, sets its own `PATH`, `LC_ALL`
  and `umask`, and the unit has no `Environment=`. The rule names a unit, never a program, so no
  interpreter path or script a user controls is involved.
- *Install another package or source.* Only `claudio`, and only from the signed source: the package
  ships `/etc/apt/preferences.d/claudio.pref`, which gives `claudio` from `release o=Claudio` priority
  990 and `claudio` from any other origin -1, so a repository added later cannot supply a package of that name. 990 is below 1000, so the pin
  never downgrades. Dependencies a new version needs come from the system's lists as apt resolves
  them; that is the one place the system's other repositories matter, and `--no-remove` means the
  run never takes another package off the machine to make room.
- *Pin to a key (a limit).* Apt cannot tie a pin to a signing key, only to the
  `Origin` field, so another source that also declares `Origin: Claudio` would match it. The
  repository's signature check is what stays the trust anchor.
- *Loop apt.* `StartLimitBurst=4` per 600 s refuses a fifth start, a run is cut at 30 minutes, and the
  lock wait is bounded (60 × 5 s). Starting while it runs joins that run.
- *Write a result the app trusts blindly.* `status.json` is root-owned and only describes the last run;
  the app also reads systemd's state, and what it shows is a version string and a reason code.
- *Be started through the API by a chat.* Both routes are owner-only: a chat's token is refused, and
  so is the desktop credential (D8).

**What the owner accepted.** Any process of the owner's user can start the update (a chat's tool, a
repository's script, anything running as him): the rule cannot tell the app from them, since they are
one user. He accepted that on 2026-11-08 because all it does is install the newest signed `claudio`.
Over the HTTP API the gate is stricter than the rule: an agent's `curl` with a chat token or without
a credential is refused. The restart is separate and keeps its confirmation, with `409
update.live-work` over live work.

**Group membership.** The postinst adds the installing user (`SUDO_USER`, else `PKEXEC_UID`'s user;
never root or a missing account) and the postrm removes the group; nobody else joins unless an admin
runs `usermod -aG claudio-update`. Membership is a standing grant of the start, so it follows the
account, not the session. Whether polkit applies a new membership before the next login is
unverified; the card treats a refusal as `needs-login` either way.

**Not covered.** Ubuntu 22.04's polkit 0.105 ignores `.rules`, so the start is refused there (no
privilege is gained or lost). Root-owned files in the package keep fixed modes (the helper 0755, the
rule and unit 0644, the state folder 0755) set at staging, not by the build machine's umask.

## Known limits

- A key beside the data does not protect the volume; only a key passed in the environment does.
- Nothing about a copy is enforced on a teammate's machine: a removed member keeps what they already
  received ([Collaborators](#collaborators)).
- A login or an OAuth token is not refused for free: the CLI's `get_usage` answers the same for a bad
  token, a bad key and a network that is down, so a revoked one reads `ready` (an environment token
  reads **Not confirmed**) until a run fails on it or the person presses **Send a test message**. An
  API key is the exception: `models.list` refuses it for free ([accounts.md](accounts.md#checking-a-credential)).

## Related

[[servers.md]] · [[plans/claudio-servers.md]] · [[lan-access.md]] · [[plans/regression-fixes-2026-10-29.md]] · [[reports/regression-audit-2026-10-29.md]] · [[rest-api.md]] · [[guards.md]] · [[updates.md]] · [[plans/remote-updates.md]] · [[setup.md]] · [[plans/in-app-setup.md]] · [[deploy.md]] · [[tunnel.md]] · [[code-hosts.md]] ·
[[collaborators.md]] · [[plans/collaborators.md]] · [[plans/collaborators-agent-access.md]] · [[plans/review-gate.md]] · [[lessons.md]] · [[terminal.md]] · [[providers.md]] · [[trackers.md]] · [[chat-environment.md]] · [[desktop.md]] · [[layered-settings.md]] · [[evals.md]] · [[workspaces.md]] · [[decisions/confined-api-chat.md]] · [[plans/headless-image.md]] · [[lan-access.md]] · [[plans/lan-access.md]] · [[reports/lan-access-security.md]]
