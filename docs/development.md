---
created_at: 2026-10-17T12:00:00Z
updated_at: 2026-12-26T12:00:00Z
tags:
    - development
    - e2e
    - monorepo
    - media
---
# Developing Claudio

Running it from a checkout, the browser suite, re-recording the README's media, and where each part
of the monorepo lives. The rules a change must follow are in [CONTRIBUTING.md](../CONTRIBUTING.md).
Until 2026-10-17 this page was the README's "Local development" and "Monorepo layout".

## Local development

Requires Node 22+, pnpm 10 and a logged-in `claude` CLI in your `PATH`.

```bash
pnpm install
pnpm dev          # API on :8797, UI on :5181 (proxies /api)
pnpm typecheck
pnpm test         # unit tests (shared, core, mcp, web, ui, chat-ui, desktop) + API integration (node:test)
sluice run e2e -v -- [specs]  # browser suite here, through Sluice's queue (see below); agents use `verify`
pnpm build && E2E_ALLOW_LOCAL=1 pnpm e2e <spec>  # outside the queue, only for a person watching one spec
                         # E2E_SPEC_TIMEOUT (180000 ms) and E2E_TIMEOUT (1500000 ms) bound a spec and the run
                         # a spec timed in e2e/timings.json gets E2E_SPEC_TIMEOUT_FACTOR (3) times it, at least
                         # E2E_SPEC_TIMEOUT_MIN (60000 ms), never above its own; 0 or `fixedTimeout` keeps its own
                         # E2E_TIMEOUT_FACTOR (off; CI 1.5) lowers the run's limit to that times its predicted
                         # seconds plus E2E_TIMEOUT_MARGIN (90000 ms) for the boots
                         # E2E_SERVER_START_TIMEOUT (120000 ms) bounds the wait for the API's /api/health
                         # a watchdog process stops a phase past its limit, an event loop stalled for
                         # E2E_STALL_TIMEOUT (120000 ms) or memory under E2E_MIN_FREE_MEMORY (0.05)
                         # for 20 s, by name (e2e/watchdog.mjs); E2E_WATCHDOG=off runs unwatched
                         # E2E_SHARDS=N runs N isolated shards side by side (default: cores/2, at most 4);
                         # E2E_SHARD=k/N runs only shard k, as each CI job does (split: e2e/timings.json);
                         # with E2E_SHARDS=M beside it, shard k runs as M parts side by side (CI: 2)
                         # E2E_TIMINGS=<file> writes each passed spec's seconds there (the parts' folded in)
E2E_ALLOW_LOCAL=1 E2E_LIVE=1 pnpm e2e chat # specs that talk to Claude (logged-in CLI, costs a few tokens)
pnpm media        # re-record docs/media (needs pnpm build first)
```

Locally the wrapper uses your real `~/.claude`. Point `CLAUDE_CONFIG_DIR` somewhere else to
experiment with config writes safely.

**A second Claudio needs its own data directory and port.** One server holds a data directory at a
time ([security-model.md](security-model.md#one-server-per-data-directory)): a second one started on
the same `CLAUDIO_DATA_DIR` prints which pid holds it and exits with code 73 before it reads
anything. A dev server beside the desktop app, or in a second worktree, is started with both of its
own:

```bash
CLAUDIO_DATA_DIR=$PWD/data PORT=8798 VITE_API_TARGET=http://127.0.0.1:8798 pnpm dev
```

A chat Claudio started no longer hands its `CLAUDIO_DATA_DIR`, `PORT` or any other server variable to
what it runs ([chat-environment.md](chat-environment.md#what-a-child-gets-and-what-it-never-gets)),
so `pnpm dev` from an agent's worktree falls back to the checkout's own `data/` and `:8797`. A shell
that exported them itself still passes them on: unset them, or set both.

**The terminal cannot be tried through a dev server an agent started.** Behind `pnpm dev` the API's
client is Vite's proxy, a loopback process; the terminal's peer check looks at that process, finds an
agent among its ancestors and answers `from-agent`, whatever browser is on the other end. To show a
person the terminal from a branch an agent serves, serve the built web from the API itself, so the
person's browser is the peer: `pnpm --filter @claudio/web build`, then start the API with
`CLAUDIO_WEB_DIST=<checkout>/apps/web/dist`, its own `CLAUDIO_DATA_DIR` and `PORT`, and, on the LAN,
`HOST=0.0.0.0`, a token and `CLAUDIO_ALLOWED_HOSTS` ([terminal.md](terminal.md)).

**The browser suite runs here only through Sluice.** `pnpm e2e` refuses to start outside a Sluice job
(`SLUICE_JOB`) or CI unless `E2E_ALLOW_LOCAL=1` is set, and agents never set it: each run boots a
server and a Chrome per shard as if it had the machine to itself, and a few agents doing that at once,
outside any queue, froze the host ([decisions/e2e-through-sluice.md](decisions/e2e-through-sluice.md)).
The `e2e` gate (`pnpm run e2e:gate`: `pnpm build`, then the runner on two shards, with failure
screenshots in `e2e-shots/`) waits for the machine's budget like any other job, and a pass is cached
per tree; spec prefixes go after `--` (`sluice run e2e -v -- config palette`) or in `verify`'s
`extra_args`. It has no hook: run it when a change needs it. CI runs the whole suite on every pull request
that is ready for review and changes more than documentation; a draft gets it when it is marked
ready, or on demand with `gh workflow run ci.yml --ref <branch>`
([decisions/ci-docs-path-and-drafts.md](decisions/ci-docs-path-and-drafts.md))
(`.github/workflows/e2e.yml`, six shards, with each failed shard's `e2e.log` and screenshots as an
artifact, and every shard's timings as another). How fast and how reliable CI is comes from `node scripts/ci-stats.mjs` and the weekly
`CI figures` workflow ([ci-stats.md](ci-stats.md)). The live specs (`E2E_LIVE=1`) need a logged-in
CLI, so they are the one part that can only run here, by a person.

The browser suite boots its own wrapper with temporary config, workspace and data directories (on
port 8809 when it runs as one shard; each parallel shard gets its own port, sandbox and Chrome), seeds whatever each spec needs and drives headless Chrome over the DevTools
protocol (no Playwright, no dependencies). A spec and the whole run each have a time limit, and Chrome
and the wrapper are closed on every way out (a pass, a failure, a timeout, `SIGINT`, `SIGTERM`, a crash),
by the pid the harness itself started. It covers every page in both themes and at phone
width, the config editors and their save/delete flows, the unsaved-changes guard, the command
palette and the chats list. The health actions need a live CLI process, so the specs that ask for it
(`export const fakeCli = true`) run last, behind one restart of the server, against the fake `claude`
in `e2e/fake-cli` — an executable that speaks just enough stream-json to hang a command, take a hint
and be interrupted; every other spec keeps the real CLI. `E2E_LIVE=1 pnpm e2e chat` additionally
holds a real conversation with Claude (streamed reply, follow-up turn, stop) using your login.

### Keeping the shard timings fresh

CI cuts the suite into six shards, longest spec first into the lightest shard, by the seconds in
`e2e/timings.json` (`e2e/shards.mjs`), and each job cuts its shard again into two parts that run side
by side, each with its own sandbox, server and Chrome
([decisions/e2e-two-parts-per-shard.md](decisions/e2e-two-parts-per-shard.md)). The split is only as good as that table. By 2026-12-16 it had
gone five weeks without a refresh: thirteen specs were missing and one was `0.0`, so each weighed the
median (13.6 s), and one shard ran about four minutes longer than the others. Three things keep it true
now:

- **Every CI shard records what it measured.** The runner writes each passed spec's seconds to
  `E2E_TIMINGS` (`e2e-timings/timings-<k>.json`), and the shard uploads it as the
  `e2e-timings-<k>` artifact on every run, green or red, kept 30 days.
- **`ci-checks` fails on a stale table.** `node e2e/timings-update.mjs --check` (no network) fails
  when a spec file has no positive timing, or when the table names a spec that no longer exists.
  A renamed or deleted spec just drops out on the next refresh. A new spec needs a measure:
  - run the refresh with `--run <run id>` once your pull request's shards have run it (the e2e
    jobs do not wait for `checks`);
  - or pass a local run's output, such as the Sluice `e2e` gate's log, with `--log <file>`;
  - or write an estimate in seconds by hand until the next refresh.
- **Each shard says when a spec drifts.** A step after the specs prints a notice, never a failure,
  for each spec that ran at more than twice its table value and more than 20 s over it.

To refresh the table, run `node e2e/timings-update.mjs` with a signed-in `gh`:

- With no option, it reads the latest 10 green `ci.yml` runs that ran the e2e shards.
- `--runs N` reads more or fewer runs, `--run <id>` reads given runs, and `--log <file>` reads saved
  runner output. `--dry-run` prints the table instead of writing it.

It reads each run's timing artifacts, or the shard logs of runs from before them (the runner's
`✓ <spec> (<seconds>s)` lines), and takes each spec's median. A spec it saw no sample of keeps its
old value: `chat.spec.mjs` is live-only and never runs in CI. Refresh the table when the drift
notices pile up, or when the shards' `pnpm e2e` steps spread more than a minute apart, and commit it
in a `ci:` or `test:` pull request of its own.

On 2026-12-16 the table was rebuilt from ten green runs. The suite is about 2,660 spec-seconds, and
six shards predict 443 to 444 s each. The longest spec, `merge.spec.mjs` at about 166 s, is well under
that, so no spec had to be split to balance them. Before the specs, a shard spends about 25 s on
checkout, install, build and the Claude CLI; the CLI's download is 5 to 7 s of that, too little to
be worth a cache.

**A spec that needs a decision point to really act** cannot just switch it to `active`: since the
promotion gate, `PUT /decisions/settings` refuses an act point (or `lesson.mine`) that has not proven
itself ([decision-engine.md](decision-engine.md#standing-and-the-promotion-gate)). The helper
`e2e/specs/decision-proof.mjs` earns the standing the way a person would, through the API the product
ships: `earnStanding` consents to the point for the CLI, imports enough labelled states to clear the
gate (`POST /decisions/labels/import`, each carrying an `E2E-REPLAY:<id>=<value>` marker the fake CLI
answers from), starts a replay on the CLI provider and waits for the stored result the gate reads;
`activate` then sets the point `active`, and `forgetProof` deletes the labels again (the stored
replay stays, so the point stays proven for the rest of the sandbox). It is for fake-CLI specs
only (`export const fakeCli = true`): a replay asks the CLI once per case, and the real one would
spend tokens. The fake CLI also answers the Supervisor's structured draft (`{ stuck, hint }`).

`pnpm media` re-records the README's GIFs, stills and the social preview through the same fake CLI
and one headless Chrome; what it seeds, its targets and its limits are in CONTRIBUTING's
[The repository's media](../CONTRIBUTING.md#the-repositorys-media). The board's stills
(`board.png`, `board-mobile.png` and `work-item.png`) are not part of it yet: they were captured the
same way, with a one-off script against the same kind of sandbox.

## Checks through Sluice

The repository's checks run through [Sluice](https://github.com/josegarridodigio/sluice), the verification
queue and cache the agents on a machine share (`.sluice.toml`, 0.11.0 or later for `key_env`). The
hooks in `.githooks/` run the gates: commit light, push complete.

| When | Gates | What they run |
|---|---|---|
| each commit | `lint`, `typecheck` | what `verify` runs with no gate list |
| each push | `test-core-1`, `test-core-2` | the core's test files, split in two by `scripts/unit-timings.json` |
| | `test-api`, `test-accounts`, `test-mcp` | one package each |
| | `test-web` | web, ui, chat-ui and shared |
| | `test-others` | every other package of `pnpm test` (the desktop today), then its tail: the fake CLI's tests and the root scripts' tests |
| | `mesh` | the mesh daemon (`crates/claudio-mesh`): `cargo fmt --check`, clippy with warnings as errors and `cargo test`, as CI's `mesh` job; only when the crate changes |
| | `mesh-daemon` | a debug build of the daemon, then the core's and the API's tests that start it (`scripts/unit-tests.mjs daemon`: the files that read `CLAUDIO_MESH_TEST_BIN`, which skip without it in `test-core-*` and `test-api`) |
| | `e2e-runner` | `pnpm build`, then the e2e runner's own tests, the harness's split by name over four processes (`scripts/runner-tests.mjs --jobs 4`) |
| | `ci-checks` | `scripts/ci-checks.mjs --only fast`: the OpenAPI drift, the `docs/status.md` counts, the unit split and its coverage of these gates, the e2e timings table, the build, and the API bundle: built into a scratch directory, checked for files it reaches for and does not ship, and started to call what it loads lazily ([decisions/test-the-bundle.md](decisions/test-the-bundle.md)) |
| on demand | `e2e` | the browser suite ([decisions/e2e-through-sluice.md](decisions/e2e-through-sluice.md)) |

The `test-*` gates run `scripts/unit-tests.mjs`, the script CI's unit jobs call, with a fixed number of
test files at once; each gate's weight is the CPU that many files were measured to use. Each skips a tree whose change only touches files
its tests never read: documentation, `.github`, `.claude`, and the packages it neither imports nor
reads. A docs-only commit is a cache hit for every test gate. `e2e-runner` runs only when `e2e/`,
the scripts that run it or the root's manifests change. CI still runs everything on every pull request
([decisions/local-verify-gates.md](decisions/local-verify-gates.md)). `pnpm test` stays the whole
suite in one command.

The pre-push hook runs the pre-push gates side by side and refuses a push whose tree has no pass.
An agent's hook does not wait for a gate: it exits 3, and the agent verifies those gates and pushes
again. So verify them once, on the tree you push, and only `lint` and `typecheck` on each commit
before that. `node scripts/unit-tests.mjs --check` fails when a part of the suite, the hook or
`[queue] gates` leaves a gate out. `ci-checks` and CI's `static` job share one list of checks
(`scripts/ci-checks.mjs`), because CI's old `checks` job came to fail on checks only it ran (PR #106).
CI runs `pnpm test` in parts through the same script
([decisions/ci-split-checks.md](decisions/ci-split-checks.md)). A pull request that changes only
documentation runs just the `docs` group of `ci-checks.mjs` (the `docs/status.md` counts) and
`node scripts/unit-tests.mjs docs`, the test files that read `docs/`, listed in its `DOC_TESTS`;
`unit-tests.mjs --check` fails when a test reads `docs/` and is missing from that list
([decisions/ci-docs-path-and-drafts.md](decisions/ci-docs-path-and-drafts.md)).

`pnpm install` points a clone at the hooks (`core.hooksPath=.githooks`) when it has none.
`scripts/git-hooks.mjs`, the root `prepare` script, does nothing in CI, outside a git checkout, or
when the clone already chose its hooks, and only reports a `core.hooksPath` set to something else.
Keep the path relative. Git resolves a relative `.githooks` in each worktree, so a worktree runs the
hooks that match its own `.sluice.toml`. An absolute path makes every worktree run the main
checkout's hooks, which can ask for gates a branch doesn't have; the script says so and prints the
command. A
clone with no hooks pushed three of its nine pushes on 2026-12-16 with no Sluice pass at all. A
tree that already passed is answered from the cache, so several agents verifying the same commit
run it once. Without `sluice` on the `PATH` the hooks do nothing. An agent verifies with Sluice's
`verify` tool instead of running the commands itself.
Before a pull request is opened, and before each push to one, the whole suite runs once through that
gate, with no spec prefixes. A change in how every run starts broke a spec no prefix of the change
named (PR #106, `orchestration-v2`), and the cache makes a second run of the same tree free.

## Monorepo layout

```
packages/shared   Types and the message normalizer shared by every package (the API contract)
packages/core     CLI communication: detection, auth, chat manager, transcript store,
                  orchestrator, rotation between accounts, config managers, the SQLite store
packages/accounts @claudio/accounts: the Claude accounts, their usage and the claudio-accounts CLI
packages/telemetry @claudio/telemetry: consent, the installation id and the allow-list every error
                  report is rebuilt from
packages/mcp      Claudio's own MCP server, which the assistant and confined chats reach it through
packages/ui       @claudio/ui: tokens, controls, dialogs, toasts, icons, illustrations, Markdown
packages/chat-ui  @claudio/chat-ui: the transcript, the composer, permission prompts, chat hooks
apps/api          Fastify REST API + SSE; serves the built UI in production
apps/web          React + Vite UI
apps/desktop      Electron shell: runs the API as a child process, packaged as AppImage and .deb
e2e/              Browser suite (headless Chrome over CDP, no dependencies)
scripts/          The installer, and record-media.mjs behind `pnpm media`
docker/           Dockerfile and the healthcheck
deploy/           Caddyfile for the `tls` compose profile, and the Helm chart
docs/             The knowledge base: guides, references, decisions and plans
```

Packages export TypeScript sources directly and the API runs through `tsx`, so development needs
no build step except for the UI. The image is built: it ships one compiled JavaScript file
(`/app/api.mjs`) and the built UI (`/app/web`), with no source tree, no `node_modules` and no
transpiler.

## Related

[[knowledge-base.md]] · [[status.md]] · [[desktop.md]] · [[deploy.md]] · [[plans/ci-e2e-shards.md]] · [[plans/web-packages.md]] · [[rest-api.md]]
