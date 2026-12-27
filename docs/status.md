---
created_at: 2026-09-24T13:36:20.210175264Z
updated_at: 2026-12-26T22:00:00Z
tags:
    - status
    - project-state
    - docs
    - claudio
---
# Where the project stands

A snapshot of Claudio as it is today, for whoever — or whatever — picks it up next. The
[README](../README.md) says what it does and how to run it, the [ROADMAP](../ROADMAP.md) lists what
was built and what was refused; this page says where the work is, what is still open, and how a
change gets in. It names pull requests, never Claudio's version numbers: which release carried each
pull request is in [CHANGELOG.md](../CHANGELOG.md), so a release never leaves this page behind.

## Today

| | |
| --- | --- |
| Version | The root `package.json`'s; release-please keeps it the same across all eleven `package.json` files, and [CHANGELOG.md](../CHANGELOG.md) says what each release carried |
| Released | On GitHub (`yeyo11/claudio`: `.deb`, AppImage, `ghcr.io/yeyo11/claudio`), from release-please's release pull requests. Claudio forks Agentry 0.37.1, drives Claude Code only, and is a product of its own (`@claudio/*`, `CLAUDIO_*`, `~/.config/Claudio`, ports 8797, 5181, 8809 and 8444); see [plans/claude-only-fork.md](plans/claude-only-fork.md) |
| Runtime | Node >= 22, pnpm workspace |
| Source | 2,415 tracked `.ts`/`.tsx` files (1,620 at Agentry 0.37.0, before the fork); the API contract is 14,514 lines of `packages/shared/src/types.ts` |
| REST | 58 route files, documented as OpenAPI 3.1 at `/openapi.json` |
| Tests | 873 unit and integration test files, plus 124 browser specs under `e2e/specs/` |
| Website | `apps/site`, the public website in English and Spanish: home, features with recordings of the real app, install, the API reference, guides, best practices and the changelog, a static export meant for Cloudflare Pages at `claudio.josegarrido.dev`. Built, not yet deployed; see [site.md](site.md) and [plans/claudio-site.md](plans/claudio-site.md#outcome) |
| CI | `ci.yml` (side by side: `static`, with lint, typecheck, OpenAPI drift, `docs/status.md` counts, build, advisories, the image smoke test and the e2e runner's own tests; the unit tests in `unit-core (1/2)`, `unit-core (2/2)`, `unit-api` and `unit-rest`; `site`, which builds the website and tests its pages; the e2e suite on six `e2e (k/6)` shards, called from `e2e.yml` and skipped on docs-only pull requests; the `test` gate), `e2e.yml` (the shards), `desktop.yml`, `image.yml`, `release.yml` |

The shape: `packages/shared` holds the types every other package imports,
`packages/core` drives the agent CLIs and owns the store, `packages/mcp` is Claudio's own MCP
server, `packages/telemetry` decides what an error report may carry, `apps/api` serves Fastify over
the core, `packages/ui` and `packages/chat-ui` hold the web's
primitives and the conversation, `apps/web` is the React UI, and `apps/desktop` wraps it in Electron
for Linux. See
[Monorepo layout](development.md#monorepo-layout).

The UI follows the **Night Shift** design system ([design-system.md](design-system.md)): near-black
neutrals and Geist, dark by default, a status bar on desktop, and four tabs and a FAB on a phone.
The tokens live in `packages/ui/src/styles/tokens.css`, and a web test fails on any colour, radius or
duration written anywhere else.

## What is built

The ROADMAP's [Done](../ROADMAP.md#done) section lists 33 areas and is the accurate inventory. The
spine of it: chats and projects modelled as Claudio's own objects over the CLI's stream-json;
orchestration with a task DAG, parallel workers and a verification phase on the integration branch;
observability that reconstructs what an agent did from git and the transcript; several accounts
rotated before they run out; schedules; configuration and MCP servers per scope; tool presets per
chat; authentication as none, bearer token or OIDC; a progressive web app with push for phones; a
Linux desktop app; a Docker image with a Kubernetes manifest; and remote access through
`tailscale serve` on the person's tailnet over settings that change at runtime ([tunnel.md](tunnel.md),
[layered-settings.md](layered-settings.md)).

Changes are reviewed inside Claudio: one screen for a chat, a task and the integration branch,
drawn by a diff comparator of its own in Reading, Unified and Side by side, with a Step by step lens
that replays every edit of the transcript with the sentence Claude wrote before it. The editor
integration (links, the copied diff command, Settings → Editor and `/settings/editor`) is gone. See
[the plan's Outcome](plans/changes-review.md#outcome) and design system
[§5](design-system.md#5-diff-comparator).

The newest piece is the **project ecosystem**, merged into `main` in #118 on 2026-09-28, server side and screens: its board,
its team and its assistant. Projects are created in a wizard from a template, and switch modules on
and off in their settings ([projects.md](projects.md)). The Board module gives them a Tasks board, a list,
milestones and work items that chats and orchestrations work on and move
([work-items.md](work-items.md)). The Team module gives them a team of agents, each a CLI agent
file, and a flow by column in which a card entering a column starts its role's run. Shared memory
adds a journal and memory proposals the person approves, and Documents the repository's documents
folder with documents tied to tasks ([team-and-flow.md](team-and-flow.md)). The **project
assistant** reads a project through a read-only CLI chat and proposes a team, resources and first
tasks. You accept or discard each proposal on its own, and only an accept writes anything. It runs
after the wizard, from the Team screen, from the project header's "Asistente" on every tab and the
palette, from the board ("Sugerir tareas") and from the Resources tab ("Sugerir", "Crear con IA")
([assistant.md](assistant.md)).

The **decision engine** was merged into `main` in #141 on 2026-09-30.
It gives the small judgments Claudio makes (refine or not, retry or not, which journal entries an
agent reads, a hint for a stuck worker) one home: three typed questions, two providers (the Claude
Code CLI by default, TypeSafe's Jev with the owner's own key), a mode per point (`off`, `shadow`,
`active`) and a Decisions tab in Settings. The catalogue has 29 points, and they ship `off` as the
product's default; nothing is sent anywhere until the owner consents to a point. See [decision-engine.md](decision-engine.md).

The decision engine's second plan, merged in #122 on 2026-11-13, made a point earn
its place ([plans/decision-engine-v2.md](plans/decision-engine-v2.md)). Every row records what the
code rule would have done, every resolver says whether its outcome is direct or a proxy, and a point
has a standing (unproven, proven, failing) that gates `active`: an act point, or a suggestion that
starts a run, cannot be switched on without proof, a point is held out at random while it acts,
and the engine sends it back to shadow, and says so, when its evidence goes. A golden set of labelled
states, a replay harness and a script test a question before it ships; a run sent back to its chat has
its effect recorded and its rules in code; the Supervisor decides first whether a worker is stuck;
the cost of a resumed session is billed by what its own turns cost; and the docs say what each point
sends, field by field. The browser specs for it have not run.

**Collaborators** were merged into `main` in #7 on 2026-10-17: teammates' Claudios share projects
read only, peer to peer over iroh, with the follow-ups of R12 and the denied-join fix of R14
([collaborators.md](collaborators.md)). Agents can read what teammates share since #13: the global
assistant always, a project's chats when the project opts in, never in `bypassPermissions`, within
the sharer's flag and with an audit ([plans/collaborators-agent-access.md](plans/collaborators-agent-access.md)).
The workflow orchestration engine follows its journal live and waits or rotates at a usage limit
since #10 ([plans/workflow-engine-limits.md](plans/workflow-engine-limits.md)); a page whose service
worker is stopped mid-boot reloads once instead of staying blank since #12
([plans/e2e-blank-page.md](plans/e2e-blank-page.md)).

On 2026-10-17 the repository got its **front door** (#19): a short README, the long sections moved
into pages of their own ([features.md](features.md), [rest-api.md](rest-api.md),
[configuration.md](configuration.md), [securing.md](securing.md), [cli-surfaces.md](cli-surfaces.md),
[ui.md](ui.md), [pwa.md](pwa.md), [development.md](development.md),
[known-limitations.md](known-limitations.md)), the REST contract checked against
[rest-api.md](rest-api.md) by a test ([decisions/rest-api-contract.md](decisions/rest-api-contract.md)),
and media recorded from a seeded sandbox by `pnpm media`, the 1280×640 social preview included. The
same day a **limit wait** started going on with the first account that gets room, and a stopped task
got its way back (retry, start over, skip, resume a waiting graph, run now; #21, R10 and R11), and a
Core's shutdown came to end and await what it started: timers during boot (#18) and the `gh`/`glab`
probes (#20). The tests that failed only on a loaded machine were fixed at their causes in #16,
#18, #20, #22–#25 ([plans/e2e-flakes-under-load.md](plans/e2e-flakes-under-load.md) for the browser
ones; each pull request records what its flake was).

Since then, on 2026-10-17 and 18: the browser suite moved to GitHub and never runs on this machine
again (#29; [decisions/e2e-on-github.md](decisions/e2e-on-github.md)), on shards
balanced by their timings (#30); since 2026-10-24 it runs here again, through Sluice's `e2e` gate
([decisions/e2e-through-sluice.md](decisions/e2e-through-sluice.md)). The **Claudio designer** came in with #26
([plans/claudio-designer.md](plans/claudio-designer.md)). Refresh reads an account's real quota from
the CLI's `get_usage` (#31, [accounts.md](accounts.md)). The process isolation study was written up
and parked (#32, [plans/process-isolation.md](plans/process-isolation.md)). Settings were reorganised
into eight groups with search, Decisions became a screen of evidence and the Supervisor a decision
point (#34, [settings.md](settings.md)). An execution that died at a usage limit keeps its
cause when a replay stops it (#36). The **Machine widget** and its page, async `git` on
request paths, the figures history and priority for people's chats landed in #38
([resource-control.md](resource-control.md)), and dialogs, sheets and drawers hold up on a phone and in
the desktop app since #40. Every full load, on the desktop, the web and the PWA, opens on the
"Eat the code" splash since #42
([plans/splash-eat-the-code.md](plans/splash-eat-the-code.md)).

On 2026-10-19 the owner's report was answered by six independent changes, each its own pull
request ([plans/owner-report-fixes.md](plans/owner-report-fixes.md)): the shell's cwd notice is a note
and red means a failed call; the CLI's `initialize` list is the only model list
([accounts.md](accounts.md#models)); the status bar tells signed out, the limit and could-not-check
apart; a chat's options show the live MCP state; the Shared tab stays while there is shared data
([collaborators.md](collaborators.md)); and Claudio's MCP server is a switch in the "+" of any live
chat ([claudio-mcp-server.md](claudio-mcp-server.md#on-demand-in-any-chat)).

From 2026-11-07 to 2026-11-11:

- **Servers** (#99, #105), since removed: one Claudio, the hub, drove others through a gateway. It
  was off by default until the person's devices over the mesh replaced it
  ([decisions/remove-servers.md](decisions/remove-servers.md); the record of what was built is
  [plans/claudio-servers.md](plans/claudio-servers.md)).
- **Remote, passwordless updates** (#100): the desktop updates through a systemd unit and a polkit rule
  instead of a password prompt, a Restart action and a restarting screen, kept asset builds against
  stale chunks, and an unreachable-server screen ([updates.md](updates.md),
  [plans/remote-updates.md](plans/remote-updates.md)).
- **The CI's flaky tests** were fixed at their causes, two real races in the orchestrator among them,
  inside #105 ([plans/ci-flaky-tests-2026-11-09.md](plans/ci-flaky-tests-2026-11-09.md)), after a
  duplicate case in the eval matchers and the update helper's times under uutils (#104).
- **Starting a chat as an agent** (#96, CLD-3): `start_chat` and `POST /chats` take an agent by name
  without widening the chat's permissions ([plans/start-chat-agent.md](plans/start-chat-agent.md)).
  A narrowed session no longer flips Claude Code to degraded (#98).
- **Agent messages** (#106, #108, #110, #111, #113, #114, #116): a program writes to one running
  subagent through a bridge mod Claudio loads, the subagent drawer has a composer, and a message
  between agents or from Claudio is drawn as a card or a system row of its own, never as raw tags
  ([agent-messages.md](agent-messages.md), [plans/agent-messages.md](plans/agent-messages.md)). The
  pull requests after #106 fixed what it left: the busy-lead shape (#108), the Servers version skew
  (#110), the relay and Supervisor labels, scrolling tool output and the UI debt (#111), the diff
  text's contrast (#113), Claude Code's markers in a message (#114) and the transcript rows' overflow
  (#116).

**Telemetry** (built, not yet released): a release build reports its errors, the log lines around them
and a sample of timings to Sentry, rebuilt from an allow-list and sent by the person's own server
alone; usage counts are opt-in ([telemetry.md](telemetry.md),
[plan and Outcome](plans/telemetry.md#outcome)).

## What is open

- **Collaborators, waiting on iroh.** The owner ran it between real machines on 2026-10-17 (three
  installs, and two machines on different networks) and it works. Both binding defects were already
  reported upstream (#276, open; #277, fixed but not released); `@number0/iroh` stays pinned at 1.1.0
  until a release answers them ([reports/iroh-upstream-issues.md](reports/iroh-upstream-issues.md)).
- **`main`'s CI and the regression's open checklist.** Merged in #88 on 2026-11-07
  ([plans/ci-and-regression-open.md](plans/ci-and-regression-open.md#outcome)): the checklist of the
  [2026-10-29 regression](plans/regression-fixes-2026-10-29.md#open) is ticked item by item, and the
  cause of the red `terminal.spec` since #84 is fixed and written in [terminal.md](terminal.md);
  `main`'s CI is green again (on 0.14.2, 2026-11-08). What stays open: the four `terminal*` specs are
  refused to agents on this machine (`403 terminal.from-agent`), so they first run in the pull
  request's CI. Dependabot #87 was closed and its updates landed in #90.
- **The headless image.** The review findings of its integration branch are merged (#94). The owner's
  two headless Claudios run `0.12.0-headless` (pinned in the infra repository); moving them to a newer
  tag is a change there.
- **Remote updates, what the follow-up left**
  ([plans/remote-updates.md](plans/remote-updates.md#follow-up-after-the-owners-review-2026-11-09)).
  Nothing of it was run on a real machine (no `.deb` built, no `roundtrip.sh`); Ubuntu 22.04's polkit
  0.105 ignores `.rules`, apt 3.x is untested, apt cannot tie a pin to a signing key, a bare "Load
  failed" from an `import()` in Safari is not detected, and a restart scheduled for when idle shows the
  plain unreachable screen. No e2e covers the restarting state.
- **Two cards of the board.** CLD-4 (`terminal.spec.mjs` fails on CI, on `main` as well; in review) and
  CLD-5 (the `workflow-limits` R10 test is flaky on a loaded runner; in the backlog).
- **My devices, on its branch** ([plans/my-devices-channel.md](plans/my-devices-channel.md)). The
  daemon, the core and the fake daemon speak one `mine.*` protocol, proven with real daemons and cores
  (`apps/api/test/my-devices-daemon.test.ts`); the `own_*` tools reach workers, flow runs and chats by
  the coordination table, and two chats waking each other are told to the person once, never cut. Not
  run between two real machines, nor through a relay; the whole browser suite runs once on the merged
  branch.
- **The server-side approval of writes and the handoff** of
  [plans/assistant-everything.md](plans/assistant-everything.md) (D1–D6, D9, D19–D21) are not built;
  the rest of that plan landed in #72 and #77. They wait for a design round of their own
  ([decisions/mcp-writes-under-bypass.md](decisions/mcp-writes-under-bypass.md)).
- **Two proposals nobody has scheduled:** [plans/agent-test-guards.md](plans/agent-test-guards.md)
  (2026-10-16) and [plans/voice-actions.md](plans/voice-actions.md) (2026-09-28). Nothing of either is
  built; building or dropping them is the owner's call.
- **The terminal menu and paste sheet (#84),** released with the dock close, the schedule tools in
  the MCP and the `/v1` client tools; the owner's check of the paste sheet on a real iOS and Android
  keyboard is open ([plans/terminal-menu-schedules-v1-tools.md](plans/terminal-menu-schedules-v1-tools.md)).
- **The local network listener's choices.** `all` listens on every IPv4 interface, the Docker bridge
  and `tailscale0` included (F4), and on the desktop it opens by itself once a token is on; whether to
  narrow it is the owner's, in the plan's [Outcome](plans/lan-access.md#outcome).
- **Releases.** release-please keeps the next release pull request open for the
  owner. The open items of each built plan are in its Outcome section.
- **The owner's requests.** None is open: R6 (a full redesign with Stitch) and R8 (WebMCP) were
  dropped on 2026-10-17, and everything else is built and closed in [requests.md](requests.md).
- **The decision engine after its second plan.** Nothing has earned `active` yet: 27 of the 29 points
  have a resolver (`review.triage` and `issue.triage` have none), most resolve few rows a month, and
  `run.continuation` does not beat the phrase list on the owner's labelled rows, so it cannot be
  promoted. What stays open is in the plan's [Outcome](plans/decision-engine-v2.md#open): the feedback
  surfaces (a tap on a continuation, a hint or a flag; a "label ten" queue), the floor and the gate's
  warnings on a project's rows, the points that pass no baseline, cost baselines for sessions born outside Claudio, and the whole verification of the build
  (the test, `ci-checks` and e2e gates and a QA pass, owed before the pull request). The first plan's
  Outcome is [here](plans/decision-engine.md#outcome).
- **The project ecosystem** was merged into `main` in #118 and is no longer open as a whole; see the
  plan's [Outcome](plans/project-ecosystem.md#the-ecosystem-as-a-whole) and the Known gaps of
  [work-items.md](work-items.md#known-gaps), [team-and-flow.md](team-and-flow.md#known-gaps) and
  [assistant.md](assistant.md#known-gaps) for what stays open per area.
- **The editable dashboard is closed** (CW-34, #224): Home is editable, kept per project, with Documents
  and Flows widgets, and checked against its reference screens in both themes, desktop and phone;
  see [dashboard.md](dashboard.md).
- **What Night Shift left for later** is closed (CW-35, #222): the cron sentence is said in the UI language
  ([schedule-words.md](schedule-words.md)), the look-alike bars are `ProgressBar` (each remaining bar
  class is mapped in the [design system](design-system.md)), and the unused meter style is gone. See
  the plan's [Outcome](plans/redesign-night-shift.md#outcome).
- **Known limitations** are catalogued in [known-limitations.md](known-limitations.md),
  and what was considered and refused is under [Decided against, for now](../ROADMAP.md#decided-against-for-now).
  Neither is a backlog: they are decisions, with the reasons attached.

## The plans, and where each stands

| Plan | Status |
| --- | --- |
| [`plans/agents-redesign.md`](plans/agents-redesign.md) | Landed — chats, projects and Claudio's own model (#60) |
| [`plans/agent-observability.md`](plans/agent-observability.md) | Landed, in full |
| [`plans/ui-redesign.md`](plans/ui-redesign.md) | Done, every task delivered |
| [`plans/mobile.md`](plans/mobile.md) | Shipped — all five tasks, see [Outcome](plans/mobile.md#outcome) |
| [`plans/roadmap-completion.md`](plans/roadmap-completion.md) | Verified — see [Verification](plans/roadmap-completion.md#verification-2026-10-07) (2026-10-07, 0.33.1, with the full `pnpm e2e` run; `paging.spec.mjs` open as CW-32) |
| [`plans/post-roadmap.md`](plans/post-roadmap.md) | Verified — see [Verification](plans/post-roadmap.md#verification-2026-10-07) (2026-10-07, 0.33.1, with the full `pnpm e2e` run; `paging.spec.mjs` open as CW-32) |
| [`plans/terminal.md`](plans/terminal.md) | Built and verified (2026-10-16): core, API, web, packaging, the t8 security audit (T8-1 accepted by the owner with a warning in Settings, T8-2 and T8-3 fixed), `docker build`, `pnpm desktop:dist` and the full `pnpm e2e` run. The terminal lives in the status bar only (owner, 2026-10-15), detaches into its own window and goes full screen. Feature: [terminal.md](terminal.md) |
| [`plans/collaborators.md`](plans/collaborators.md) | Merged in #7 (stages C1 to C5) and #13 (agents read what teammates share), 2026-10-17; run by the owner between real machines the same day. The iroh binding defects are upstream (#276, #277). See [Outcome](plans/collaborators.md#outcome). Feature: [collaborators.md](collaborators.md) |
| [`plans/resource-control.md`](plans/resource-control.md) | Merged in #38 (2026-10-18): the Machine widget on the overview and its page, less `/proc` per request, async `git` on request paths, figures history, and the fair queue; see its [Outcome](plans/resource-control.md#outcome). Feature: [resource-control.md](resource-control.md) |
| [`plans/spanish-copy.md`](plans/spanish-copy.md) | Landed (#94) — see [Outcome](plans/spanish-copy.md#outcome) |
| [`plans/app-updates.md`](plans/app-updates.md) | Landed (#95) — see [Outcome](plans/app-updates.md#outcome) |
| [`plans/telemetry.md`](plans/telemetry.md) | Built on its branch, not yet released; the Sentry-side setup and one spike are open — see [Outcome](plans/telemetry.md#outcome) |
| [`plans/redesign-night-shift.md`](plans/redesign-night-shift.md) | Landed (#101) — see [Outcome](plans/redesign-night-shift.md#outcome) |
| [`plans/tunnel.md`](plans/tunnel.md) | Landed (#110) through localhost.run; moved to Tailscale (`tailscale serve`, tailnet-only) on 2026-10-06 — see [The move to Tailscale](plans/tunnel.md#the-move-to-tailscale-2026-10-06) and [tunnel.md](tunnel.md) |
| [`plans/changes-review.md`](plans/changes-review.md) | Landed (#115) — see [Outcome](plans/changes-review.md#outcome) |
| [`plans/project-ecosystem.md`](plans/project-ecosystem.md) | Landed (#118) — see [Outcome](plans/project-ecosystem.md#outcome) |
| [`plans/decision-engine.md`](plans/decision-engine.md) | Landed (#141): the engine, both providers, 22 points at the time (29 now; all ship off) and the Decisions tab. See [Outcome](plans/decision-engine.md#outcome) and [decision-engine.md](decision-engine.md). The owner's 18 decisions are in [`decisions/decision-engine.md`](decisions/decision-engine.md) |
| [`plans/decision-engine-v2.md`](plans/decision-engine-v2.md) | Landed (#122, 2026-11-13): evidence on every row (baseline, direct or proxy outcomes, net runs), the promotion gate with standing, holdout, demotion and suggestion floor, golden set and replays, the continuation's rules and effects, the Supervisor's structured draft and per-call clock, and the cost of a resumed session. The build's verification is still owed. See [Outcome](plans/decision-engine-v2.md#outcome) and [decision-engine.md](decision-engine.md) |
| [`plans/orchestration-speed.md`](plans/orchestration-speed.md) | Built (epic CW-11): where a graph's time goes is recorded and shown (CW-13, #210); the shorter verification (CW-14); cheaper worker checks and the `e2e-specs` task (CW-15, #213); shorter chains with planner guidance and the longest-chain hint (CW-16, #205). Workstream B (CW-4) was superseded by phase 4 of multiple providers, see [`plans/limit-resume.md`](plans/limit-resume.md#what-replaced-it) |
| [`plans/agent-wire-format.md`](plans/agent-wire-format.md) | Landed (#221, CW-33, 2026-10-08): the MCP list tools answer only the fields a model needs, as compact JSON (`packages/mcp/src/fields.ts`). TOON was measured with a CLI bench (`scripts/wire-format-bench.mjs`), saved at most 4 % and cost more on three of four tools, and is not adopted; ZON rejected. The UI ↔ API side is built, see [api-wire.md](api-wire.md). See [Outcome](plans/agent-wire-format.md#outcome) and [claudio-mcp-server.md](claudio-mcp-server.md) |
| [`plans/claudio-assistant.md`](plans/claudio-assistant.md) | Landed (#216, 2026-10-07, umbrella CW-30): the global entry and confined chat (CW-18) and nine write tools, each confirmed by the person (CW-17), on the MCP server (CW-6) and the chat token (CW-10). See [`claudio-assistant.md`](claudio-assistant.md) and [Outcome](plans/claudio-assistant.md#outcome) |
| [`plans/flow-start-and-chat-token.md`](plans/flow-start-and-chat-token.md) | Built: part 1, starting the waiting cards when the flow is switched on (CW-9, `POST /projects/:id/flow/start-waiting`); part 2, a chat Claudio starts gets its own `CLAUDIO_API_TOKEN` (CW-10) |
| [`plans/multi-provider.md`](plans/multi-provider.md) | **Claudio history: Claudio drives Claude Code only, see [`plans/claude-only-fork.md`](plans/claude-only-fork.md).** Phase 1 landed (#150): five provider manifests (Claude Code, Codex, Gemini, Copilot, OpenCode), readiness detection, `/providers` routes, the first-run Providers step, Settings → Claude Code and the status bar dots; the one rule generalised. Phase 2 landed (#155): Claude Code behind the driver interface on its CLI (no Agent SDK, decision 2), `ToolPolicy`, the neutral `RunEvent`, the `provider` column and the conformance suite. Phase 3 landed (#167): the Codex driver on `codex app-server`, one ACP driver for Copilot, Gemini and OpenCode, OpenCode's SQLite transcripts and the provider on the chat page; recordings that need a signed-in account are the owner's. Phase 4 landed: a limit per provider shown in readiness, Settings and the status bar; handoff, restart or wait at a limit, each a new chat linked both ways; the `provider.on-limit`, `provider.pick` and `provider.model-map` decision points; automated work that picks its provider and carries its policy (with no policy it stays on Claude Code); claude-swap and the Accounts page retired. See [Outcome of phase 4](plans/multi-provider.md#outcome-of-phase-4), [Phase 4](plans/multi-provider.md#phase-4-rotation-between-providers), [Outcome of phase 3](plans/multi-provider.md#outcome-of-phase-3), [Outcome of phase 1](plans/multi-provider.md#outcome-of-phase-1) and [`providers.md`](providers.md) |
| [`plans/code-hosts.md`](plans/code-hosts.md) | Phases 1–4 built (2026-10-01/02): hosts and readiness, `gh` and `glab` adapters at parity, Settings → Connections, neutral PR/MR copy (#159); CI checks with logs, re-run, cancel, manual jobs, **Fix failing checks** and the `checks.fix` point; reviews: threads in the diff, a draft review sent as one, approvals, reviewers and **Address with an agent** with the `review.triage` point (see [Outcome of phase 3](plans/code-hosts.md#outcome-of-phase-3-2026-10-01)); merging: **Merge** with the methods the repository allows, a head guard, **Auto-merge**, the blocked states with their remedies, **Update from base**, the GitLab pipeline guard and an audit of every merge click (see [Outcome of phase 4](plans/code-hosts.md#outcome-of-phase-4-2026-10-02)); phase 5, first step (2026-10-02, see [Outcome of phase 5](plans/code-hosts.md#outcome-of-phase-5-step-1-2026-10-02)): GitHub Issues and GitLab Issues as trackers (import into work items, issue keys and closing words in change requests, status sync, the `issue.triage` point; reference in [`trackers.md`](trackers.md)); phase 5, second step (2026-10-07, see [Outcome](plans/code-hosts.md#outcome-of-phase-5-step-2-youtrack-2026-10-07)): YouTrack through `youtrack-app`, recorded on an instance of our own, with its address and token kept by Claudio ([`trackers.md`](trackers.md#youtrack)); phase 6, first step (2026-10-02, see [Outcome of phase 6](plans/code-hosts.md#outcome-of-phase-6-step-1-2026-10-02)): the pacer for both hosts, GitHub and GitLab webhook receivers (signature checked over the raw body, a delivery only brings a read forward) and hook registration, test, removal and re-pointing on a new tunnel address for GitHub and, with the signing token, GitLab (reference in [`code-hosts.md`](code-hosts.md#events-and-paced-polling)). GitHub (`gh` ≥ 2.92.0) and GitLab (`glab` ≥ 1.120.0) as code hosts, complete — PRs/MRs, CI checks and fixing them, reviews, merging from Claudio — and GitHub/GitLab issues and YouTrack (`youtrack-app`) as work items (Jira dropped on 2026-10-07); polling with optional webhooks. Six phases, each a task graph of orchestrations (prototypes, core, web); one execution layer for every CLI call; an action matrix of 138 GitHub/GitLab cells (110 recorded, 11 doc-only, 17 done outside the CLI) plus 12 YouTrack cells recorded before phase 5; the owner's four decisions settled |
| [`plans/assistant-mascot.md`](plans/assistant-mascot.md) | Shipped in #51: Claudio, the mascot drawn from the logo, on `/assistant` with "Recientes" (`GET /chats?assistant=1`, Chats' "From the assistant" chip) and no live figures, its glyph in place of the sparkle wherever the assistant appears, and the reference screens regenerated. See [Outcome](plans/assistant-mascot.md#outcome) and [`claudio-assistant.md`](claudio-assistant.md) |
| [`plans/claudio-mcp-server.md`](plans/claudio-mcp-server.md) | Built (2026-10-01): Claudio's own MCP server, `@claudio/mcp`, with 15 read-only tools over the REST API, handed to a chat through `--mcp-config` with the confinement, and packaged as `apps/api/dist/mcp.mjs` and in the desktop app. The write tools (CW-17) and the global assistant chat (CW-18) were built later, see [`claudio-assistant.md`](claudio-assistant.md). See [`claudio-mcp-server.md`](claudio-mcp-server.md) |
| [`plans/web-packages.md`](plans/web-packages.md) | Landed (#156): the web UI split into `@claudio/ui` (primitives, tokens, controls, renderers) and `@claudio/chat-ui` (the conversation, behind an injected client), with guard tests on the dependency direction and vendor names |
| [`plans/in-app-setup.md`](plans/in-app-setup.md) | Landed (#228, released in v0.37.0, 2026-10-09). A fresh Claudio, the Docker image above all, is set up from the browser: the setup assistant, a key or a device code for every agent, gh and glab, YouTrack, and the image's own Tailscale; secrets sealed in one vault and handed only to the CLI that reads them. Copilot signs in through its environment and gh (decision 7). See [Outcome](plans/in-app-setup.md#outcome), [setup.md](setup.md) and [security-model.md](security-model.md) |
| [`plans/chat-experience.md`](plans/chat-experience.md) | Built (2026-10-15); CHAT-19 (reading typography) closed by the owner on 2026-10-16, kept at 14px / 1.65 |
| [`plans/claude-only-fork.md`](plans/claude-only-fork.md) | Built (2026-10-15): stages S (strip), A (`@claudio/accounts`) and R (rename) |
| [`plans/models-per-account.md`](plans/models-per-account.md) | Built (2026-10-15): the model list per account from `initialize`, and the `account.model-fallback` point (ships off) |
| [`plans/owner-report-fixes.md`](plans/owner-report-fixes.md) | Built (2026-10-19): the six changes, each its own pull request; the browser suite and `/ui-review` run on the merged branch, see its [Outcome](plans/owner-report-fixes.md#outcome) |
| [`plans/container-polish.md`](plans/container-polish.md) | Landed in #46 (2026-10-19), released in 0.7.0: in-app Claude sign-in (paste-code `auth login`, no OAuth token; `get_usage` only confirms, a key is checked free with `models.list`, an environment OAuth token reads **Not confirmed**), the `default` account only when it exists, a first-run owner token and the terminal default `any` in a container, the 421 page and claim, in-app updates inside the container (launcher, signed overlay, CLI install), the setup assistant's layout and the image's pins; its updates were extended to the desktop in [phase 2](plans/unified-updates.md). See [Outcome](plans/container-polish.md#outcome), [updates.md](updates.md) and the decisions [claude-sign-in-paste-code](decisions/claude-sign-in-paste-code.md), [container-owner-token](decisions/container-owner-token.md), [container-in-app-updates](decisions/container-in-app-updates.md) |
| [`plans/sdk-driver-improvements.md`](plans/sdk-driver-improvements.md) | Built (2026-10-15): D1–D3 and point 9, connectors parts A and B (`POST /connectors/:id/authorise`) |
| [`plans/project-docs.md`](plans/project-docs.md) | Built (2026-10-15) |
| [`plans/context-control.md`](plans/context-control.md) | Built (2026-10-16): the context breakdown panel, **Compact now**, compactions as dividers, session notes and the `context.compact` point (ships `off`). See [context-control.md](context-control.md) and the plan's [Outcome](plans/context-control.md#outcome) |
| [`plans/agent-run-improvements.md`](plans/agent-run-improvements.md) | Built (2026-10-16), ECC ideas 6–10 and 12–15: pattern grounding, the graph's objective and retrieval rounds, fixer stop rules and plateau detection, a risk score on tool calls, optional template roles, the delegation contract, the daily spend cap and path-scoped rules. Verified on the merged branch by the integrator; see its [Outcome](plans/agent-run-improvements.md#outcome) |
| [`plans/tool-rows-and-live-branches.md`](plans/tool-rows-and-live-branches.md) | Built (2026-10-16): opened tool calls read as what happened (lenses fed by the CLI's `tool_use_result`), a folded strip above the composer with every running subagent, background command and workflow and a line per subagent, and branch cards under the launching step. See [chat-tool-rows-and-branches.md](chat-tool-rows-and-branches.md) and the plan's [Outcome](plans/tool-rows-and-live-branches.md#outcome) |
| [`plans/chat-3d-steps.md`](plans/chat-3d-steps.md) | Built (2026-12-22): the agent's work as steps on a timeline, each a small piece (three's `WebGLRenderer`, lazy, with committed static pictures) beside a one-line title, finished turns folded, "Agent's work" in Settings → Appearance (Steps or List) and "This turn's commands" in the Activity tab. Its browser specs have not been run as a whole suite. See [chat-steps.md](chat-steps.md), [decisions/webgl-for-step-pieces.md](decisions/webgl-for-step-pieces.md) and the plan's [Outcome](plans/chat-3d-steps.md#outcome) |
| [`plans/review-gate.md`](plans/review-gate.md) | Built (2026-10-16): the opt-in review gate inside verification (`verification.review`): reviewers per dimension under `--restricted`, a verifier, a fixer loop, the deterministic scans, the person-only **Accept anyway**, five routes, the card, the findings in the integration diff and the `review.depth` point (ships `off`). See [orchestrations.md](orchestrations.md#the-review-gate) and the plan's [Outcome](plans/review-gate.md#outcome) |
| [`plans/guards.md`](plans/guards.md) | Built (2026-10-16): deterministic `PreToolUse` guards through `--settings` for orchestration workers, the flow and opted-in chats, the bundled read-only `guard.mjs`, the events store, health signals, Settings → Access & safety → Guards and the transcript notice. Known: 120 bypasses recorded as `todo` rows by the audit. See [guards.md](guards.md), [reports/guards-audit.md](reports/guards-audit.md) and the plan's [Outcome](plans/guards.md#outcome) |
| [`plans/settings-ia.md`](plans/settings-ia.md) | Merged in #34 (2026-10-18), verified on GitHub: Settings in eight groups with search at `/settings/<group>/<detail>` (the `?tab=` addresses redirect), Connectors folded into Connections, Decisions as evidence without chips, and the Supervisor folded into the `supervisor.intervene` point (`GET/PUT /settings/supervisor` deprecated). See [Outcome](plans/settings-ia.md#outcome) and [settings.md](settings.md) |
| [`plans/settings-reset-and-polish.md`](plans/settings-reset-and-polish.md) | Landed in #55 (2026-10-24), released in 0.9.0; see the plan's [Outcome](plans/settings-reset-and-polish.md#outcome): Changed and Reset on every settings row with a default (`GET /settings/state`, `DELETE /settings/state/:setting`), "Overridden in N projects" (`GET /settings/overrides`), consent from a point's own row, the audit log with a `route` column and translated per route (`pnpm --filter @claudio/api audit:strings`), the audit and the terminal history as rows on a phone, focus back to the bell, every `font:` shorthand with its weight, model ids in mono, and the owner's answers on the process isolation study. See [settings.md](settings.md#changed-reset-and-overridden) |
| [`plans/claudio-designer.md`](plans/claudio-designer.md) | Merged in #26 (2026-10-17): the `claudio-ui` skill, its review, audit and exploration agents, the machine-checked invariants and the hooks that lint every UI edit, and the typographic voice it brings to Night Shift. See [§4](plans/claudio-designer.md#4-as-built) |
| [`plans/workflow-engine-limits.md`](plans/workflow-engine-limits.md) | Merged in #10 (2026-10-17): the workflow engine follows its journal live, holds or rotates at a usage limit, and never stays running unwatched. See its [Outcome](plans/workflow-engine-limits.md#outcome) |
| [`plans/splash-eat-the-code.md`](plans/splash-eat-the-code.md) | Merged in #42 (2026-10-18): the four-second brand intro on every full load of the desktop window, the web page and the installed PWA. Design: [design-system.md](design-system.md) and [desktop.md](desktop.md) |
| [`plans/lessons.md`](plans/lessons.md) | Built (2026-10-16): lessons mined from corrections, approved by a person with their evidence, delivered to chats and workers, decayed and promoted to `CLAUDE.md` through the diff dialog; the `lesson.mine` decision point. See [lessons.md](lessons.md) and the plan's [Outcome](plans/lessons.md#outcome) |
| [`plans/instruction-evals.md`](plans/instruction-evals.md) | Built (2026-10-16), phases 1 and 2: eval files for agent files, skills, rules and `CLAUDE.md`, runs of `current` against `proposed`, pressure levels, pass@k and intervals, the judged expectation and the promotion gate behind `evalsPhase2`. See [evals.md](evals.md) and the plan's [Outcome](plans/instruction-evals.md#outcome) |
| [`plans/rotation-auth-fixes.md`](plans/rotation-auth-fixes.md) | Built (2026-10-16): an expired sign-in (`api_error_status: 401`) marks the account's `signInState` with `authFailedAt`, rotates the chat with reason `auth`, and a retry chooses the account again; the Accounts page and the status bar say Sign-in expired. See the plan's [Outcome](plans/rotation-auth-fixes.md#outcome) |
| [`plans/chat-account-switch.md`](plans/chat-account-switch.md) | Built (2026-10-16): a person switches a chat's account from the composer, queued or immediate, refused with 409 `sign-in-expired` for an account whose sign-in expired; the transcript shows "Switched to". See the plan's [Outcome](plans/chat-account-switch.md#outcome) |
| [`plans/unified-updates.md`](plans/unified-updates.md) | Landed in #46 (2026-10-19, phase 2), released in 0.7.0: one update mechanism for the desktop, the container and Helm. A release is a **shell** (Electron, the launcher machine, the guard, the keys; changed only by a package) and a signed **payload** (the server bundle) that installs in-app on both hosts with no password and restarts only the server; `minShell` beside `minImage`, key ids in `.sig` files and a signed desktop manifest; the app never escalates (no `pkexec`): the `.deb` registers a signed apt repository on GitHub Pages and a `.deb` without it gets one checked command to copy; `install.sh` takes the AppImage only where Chromium's sandbox runs without root; the Updates card has two zones and offers only what can install; a free `models.list` check for API keys and **Not confirmed** for an environment OAuth token; the tunnel survives a slow Tailscale CLI; tests leave nothing in tmp. See [Outcome](plans/unified-updates.md#outcome), [updates.md](updates.md), [desktop.md](desktop.md#updating) and the decisions [shell-payload-updates](decisions/shell-payload-updates.md) and [apt-repository](decisions/apt-repository.md) |
| [`plans/projects-as-repositories.md`](plans/projects-as-repositories.md) | Built (2026-10-19, see [the Outcome](plans/projects-as-repositories.md#outcome); the browser review and the e2e specs still run on the merged branch): a project is a git repository (`commonDir` + subdir) and its worktrees are its children; placement read from git's files and the CLI's `worktree-state`, remembered in `repo_places` so removed worktrees stay history; suggestions grouped by repository with `$HOME`, workspace roots and folders of repositories excluded; a project imported inside a worktree can be re-pointed at the main repository (`PATCH /projects/:id` `path`) |
| [`plans/headless-image.md`](plans/headless-image.md) | Built (2026-10-29, orchestration `f354f179`), released (#71, 0.12.0; the review's minor findings in #94): the `headless` image target (648 MB, over the 500 MB goal) and `CLAUDIO_PROFILE=headless`, serving only chats, `/v1`, models, [workspaces](workspaces.md) and the sign-in; every headless chat and every workspace chat (any profile) is a confined API chat ([decision](decisions/confined-api-chat.md)) behind the `declared-tools` guard, while the full profile's other chats, `/v1` included, are unchanged; `/v1` policy headers in the key, typed `422` run errors and `usage.cost_usd`; `/api/ready`; a missing `cwd` refused in every profile; a required spend cap; chat retention; `claudio login` / `status`. The checks with the real CLI and the container measures are the owner's; see [Outcome](plans/headless-image.md#outcome) |
| [`plans/assistant-everything.md`](plans/assistant-everything.md) | Partly built: D10–D13 in #77 ([lan-access.md](lan-access.md)), D7 and D14–D18 in #72; the server-side approval of writes (D1–D6, D9) and the handoff (D19–D21) wait for a design round, see [decisions/mcp-writes-under-bypass.md](decisions/mcp-writes-under-bypass.md) |
| [`plans/lan-access.md`](plans/lan-access.md) | Built (2026-10-30, one orchestration), released (#77): Claudio listens on the local network itself, a second listener on port 8791 with the guard, the host allowlist and a back-off bucket per device, refused under auth mode `none`, on by default in the desktop app only, with the **On the local network** card in Remote access and `CLAUDIO_LAN*`. The security review fixed three findings and left six. See [lan-access.md](lan-access.md), [reports/lan-access-security.md](reports/lan-access-security.md) and the plan's [Outcome](plans/lan-access.md#outcome) |
| [`plans/ci-and-regression-open.md`](plans/ci-and-regression-open.md) | Merged in #88 (2026-11-07, orchestration `bee431cc`): `main`'s red `terminal.spec` explained and fixed, and every item of the regression's open checklist closed or decided, with three decisions ([`still-queued`](decisions/still-queued.md), [`chat-token-compact`](decisions/chat-token-compact.md), [`mcp-writes-under-bypass`](decisions/mcp-writes-under-bypass.md)). See its [Outcome](plans/ci-and-regression-open.md#outcome) |
| [`plans/terminal-menu-schedules-v1-tools.md`](plans/terminal-menu-schedules-v1-tools.md) | Landed (#84): the terminal's context menu and the phone paste sheet, the dock close, the schedule tools in the MCP and the `/v1` client tools named like Claude Code's |
| [`plans/start-chat-agent.md`](plans/start-chat-agent.md) | Landed (#96, CLD-3): a chat starts as an agent by name, without widening its permissions |
| [`plans/remote-updates.md`](plans/remote-updates.md) | Landed (#100): remote, passwordless desktop updates, kept asset builds against stale chunks and the unreachable-server screen; nothing of it was run on a real machine, see its [Outcome](plans/remote-updates.md#6-outcome) |
| [`plans/claudio-servers.md`](plans/claudio-servers.md) | Landed (#99, the engine; #105, the UI and the gaps) and removed on 2026-12-20, replaced by the devices over the mesh: [decisions/remove-servers.md](decisions/remove-servers.md) |
| [`plans/ci-flaky-tests-2026-11-09.md`](plans/ci-flaky-tests-2026-11-09.md) | Landed with #105: the CI's flaky tests fixed at their causes, two real orchestrator races among them |
| [`plans/agent-messages.md`](plans/agent-messages.md) | Landed (#106), with the follow-ups #108, #110, #111, #113, #114 and #116: messages between agents, a composer for subagents and Claudio's own messages as notes. See [Outcome](plans/agent-messages.md#outcome) |
| [`plans/claudio-site.md`](plans/claudio-site.md) | Built (2026-12-24), not deployed: the public website in `apps/site`, every page in English and Spanish, with a recording of the real app per feature, the API reference generated from the OpenAPI export, the changelog read from `CHANGELOG.md` and install commands checked against the repository. Two of its tests fail on the merge, and the Cloudflare Pages project and its DNS record wait for the owner. See [site.md](site.md) and the plan's [Outcome](plans/claudio-site.md#outcome) |
| [`plans/my-devices-channel.md`](plans/my-devices-channel.md) | Built on its branch (2026-12-25, W1–W5), not merged: the daemon, the core and the fake speak one `mine.*` protocol, the `own_*` tools are wired into workers, flow runs and chats, and the independent security review's must-fix findings are closed with the owner's rulings (see the plan's status). A private space between one person's own devices, keyed by repository and carried only on the device ALPN, so their agents coordinate without the project channel every member reads. The owner's decisions: wake between one's own devices on by default, no usage limit active by default on the person's own agents (each cap and retention is a setting to switch on) while the limits on what other people can cause stay on, `mesh_send` to one's own chat through the project allowed; work items W1–W5 |

A plan is the source of truth for the orchestration that executes it: where a task prompt and the
plan disagree, the plan wins.

## How it is checked

```bash
pnpm typecheck
pnpm test
pnpm build
sluice run e2e -v -- [specs]   # the browser suite, through Sluice's queue
```

From 2026-10-17 to 2026-10-24 the browser suite ran only on GitHub ([decisions/e2e-on-github.md](decisions/e2e-on-github.md));
since then it runs here as Sluice's `e2e` gate ([decisions/e2e-through-sluice.md](decisions/e2e-through-sluice.md)).
Every pull request runs it on six shards (four until 2026-12-16) (`pnpm e2e:remote` was removed on 2026-11-07). The local runs below are from before 2026-10-17.

Last run on 2026-10-07 by the final verification of the two roadmap plans
([the checks](plans/roadmap-completion.md#the-checks-2026-10-07)), on `main` at `a0d6f2967`
(0.33.1), on a machine shared with other orchestrations (load average 16 to 109 on 12 cores, and a
`/tmp` that went from 46 % to 80 % full):

- `pnpm typecheck`: passes.
- `pnpm test`: 4,074 tests pass across the eight packages (core 2,463, web 1,236 of 1,238, api 272,
  desktop 52, shared 32, mcp 12, chat-ui 4, ui 3). Two web timing tests (`highlight.test.ts`,
  `robustness.test.ts`) missed their budget at a load near 109 and pass alone at a load near 18.
- `pnpm build`: passes. The OpenAPI schemas regenerate with no drift (596 schemas).
- `node --test e2e/harness.test.mjs`: 14 of 14 pass, the whole file in one run.
- `pnpm e2e` (`E2E_PORT=8899`, four shards): of 71 spec files, 45 passed, `chat.spec.mjs` was
  skipped (it needs `E2E_LIVE=1`), 14 failed and 11 were not run after `merge.spec.mjs` passed its
  600 s limit. Run alone one at a time, 21 of those 25 pass. `security`, `shell` and `tasks-review`
  read the page a fixed pause after loading it; they now wait for what they check, and pass. Only
  `paging.spec.mjs` ("no long tasks while typing") still fails alone, at every load tried down to
  22: **CW-32**. CI ran all four shards green the same day.

The full suite's previous run on `main` was at `cc08204e` (0.23.0, the ecosystem of #118 plus its
release), on 2026-09-28, on a machine with a load average near 50. Kept as history:

- `pnpm typecheck`: passes.
- `pnpm test`: passes, 1,898 tests across the five packages (core 810, web 849, api 166, desktop 42,
  shared 31), none failing.
- `pnpm build && pnpm e2e`: the build passes; **the e2e run fails.** Of the 55 specs, 47 passed,
  `chat.spec.mjs` was skipped (it needs `E2E_LIVE=1`), 6 failed, and the run hit its 1,500 s limit
  before `tasks-links.spec.mjs` (`a11y.spec.mjs` alone took 540 s). Each failing spec re-run on its
  own with `node e2e/run.mjs <spec>`:
  - `orchestration-v2.spec.mjs` (searching finds the graph by name), `team.spec.mjs` (the
    template's four roles with their models) and `tasks-item.spec.mjs` (Cancel closes it) pass
    alone, and so does `tasks-links.spec.mjs`;
  - `home.spec.mjs` (the figures are a strip under the hero) fails alone too;
  - `paging.spec.mjs` (no long tasks while typing) fails alone too, with long tasks of 55–72 ms
    that the load on the machine may explain. Since CW-32 the check compares the 30 keystroke
    windows with 30 interleaved idle windows and fails when keystrokes add more than 5; it skips,
    saying so, when 10 idle windows stall. At a load near 6 (it never dropped below 2) it passed
    6 of 6 with no long task, but under synthetic load the idle windows stayed clean while typing
    still met long tasks, so a loaded run can still fail
    ([paging-long-tasks](plans/paging-long-tasks.md#measurements-2026-10-07));
  - `shell.spec.mjs` fails alone too, on "and on the project's tabs" (in the full run it failed
    earlier, on "Settings opens on Appearance"). Since CW-31 its phone checks wait for the layout
    they measure instead of reading it once after a pause, and it passed 10 runs in a row alone.
    The 500 on `POST /schedules` it once met did not come back in 20 runs or under 200 concurrent
    creates, and no fault was found in the code; the spec now prints the answer and deletes the
    schedule by name too, so one saved before a failure cannot reach `schedules.spec`.

The older run on `main` (`d6269c4`), with three specs that failed in the full suite and passed alone,
is in [Before launching](plans/redesign-night-shift.md#before-launching). The browser suite runs headless Chrome over CDP against an isolated
wrapper, with a time limit per spec and per run so it cannot hang, split into shards that run side by
side (`E2E_SHARDS`, [plans/verify-faster.md](plans/verify-faster.md#what-1-built)). CI runs all of it on
every pull request, the e2e suite as six parallel shards, which it skips when a pull request changes
only documentation ([plans/ci-e2e-shards.md](plans/ci-e2e-shards.md#what-was-built)), and additionally fails
on a high-severity advisory in the dependency tree or on OpenAPI schemas that have drifted from the
shared types — after changing `packages/shared/src/types.ts`, run
`pnpm --filter @claudio/api openapi:schemas`.

## How a change gets in

Branch off `main`, one pull request per piece of work, squash-merged. Commits follow Conventional
Commits because release-please builds `CHANGELOG.md` and the version bump from them, which is why
the changelog is never edited by hand. A new route needs a summary and a tag in
`apps/api/src/openapi/routes.ts` and a row in [rest-api.md](rest-api.md), which a test checks.
[CONTRIBUTING.md](../CONTRIBUTING.md) is the source of truth for all of it.

Locally the wrapper uses the real `~/.claude`; set `CLAUDE_CONFIG_DIR` to experiment safely. Git
work that changes the checkout belongs in a worktree, because the dev servers run from the main one
and a restart kills the runs in flight.

## Where the knowledge is kept

In this folder, and indexed for semantic search — see [the knowledge base](knowledge-base.md). Every
new feature and every decision is written down there as it happens, which is what makes this page
possible to keep honest.

## Related

[[guards.md]] · [[context-control.md]] · [[chat-tool-rows-and-branches.md]] · [[chat-steps.md]] · [[decisions/webgl-for-step-pieces.md]] · [[knowledge-base.md]] · [[deploy.md]] · [[desktop.md]] · [[plans/roadmap-completion.md]] ·
[[plans/post-roadmap.md]] · [[plans/ui-redesign.md]] · [[plans/agent-observability.md]] ·
[[plans/agents-redesign.md]] · [[plans/mobile.md]] · [[plans/spanish-copy.md]] ·
[[plans/app-updates.md]] · [[plans/verify-roadmap-plans.md]] · [[plans/redesign-night-shift.md]] · [[plans/changes-review.md]] ·
[[plans/tunnel.md]] · [[design-system.md]] · [[plans/project-ecosystem.md]] ·
[[plans/project-ecosystem-audit.md]] · [[projects.md]] · [[work-items.md]] · [[team-and-flow.md]] · [[assistant.md]] ·
[[decision-engine.md]] · [[plans/decision-engine.md]] · [[plans/decision-engine-v2.md]] · [[decisions/decision-engine.md]] · [[plans/orchestration-speed.md]] · [[plans/claudio-assistant.md]] · [[claudio-assistant.md]] ·
[[decisions/english-technical-language.md]] · [[plans/flow-start-and-chat-token.md]] · [[plans/web-packages.md]] · [[api-wire.md]] · [[plans/agent-wire-format.md]] · [[plans/multi-provider.md]] · [[providers.md]] · [[plans/in-app-setup.md]] · [[setup.md]] · [[security-model.md]] · [[lan-access.md]] · [[plans/lan-access.md]] · [[terminal.md]] · [[collaborators.md]] · [[plans/assistant-everything.md]]
