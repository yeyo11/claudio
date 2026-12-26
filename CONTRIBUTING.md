# Contributing to Claudio

Thanks for taking the time. This is a small project with a couple of strong opinions, and knowing
them up front saves everyone a round of review.

## The one rule

**Claudio reaches each agent only through the interface its vendor ships for programs**: CLI
flags, the vendor's official SDK, a documented stream or RPC protocol, the files the CLI writes. No
terminal scraping, no undocumented HTTP endpoints, no second login of our own. If a feature cannot
be expressed as a documented surface of the agent's own, it does not belong here yet. An agent that
only has an interactive terminal interface is not a provider. What a provider is, and how to add
one, is in [docs/providers.md](docs/providers.md). For Claude Code, the table in
[docs/cli-surfaces.md](docs/cli-surfaces.md) lists every surface currently in use.

This is what keeps the project honest: whatever an agent does, Claudio does, and nothing more.

**Code hosts follow the same rule.** GitHub is reached through `gh` and GitLab through `glab`, with
the session the person already has in each, and through their `api` subcommands, which call the
host's documented API. No REST client of Claudio's own, no token of Claudio's own for a code host,
and no agent ever pushes. Every call to `gh` or `glab` goes through `packages/core/src/hosts/exec.ts`
and nowhere else; an adapter builds the call and never runs it. glab's `config.yml` is read for
host names only, never a token. What a code host is, and how to add one, is in
[docs/code-hosts.md](docs/code-hosts.md).

**Issue trackers follow it too.** GitHub Issues and GitLab Issues are reached through the same
`gh` and `glab` and the same `hosts/exec.ts`, with the host's session. YouTrack is reached only
through JetBrains' `youtrack-app`; the YouTrack token Claudio keeps is passed in the child's
environment, never in argv. A tracker's adapter, fake and every argument or output shape come from
a recording of the real CLI committed under `packages/core/test/fixtures/recordings/`; a tracker
listed before its CLI is recorded is `unknown` with the reason `not-recorded`. Jira is not
supported. Issue text is a stranger's: stored as a quoted block, never as instructions.
What a tracker is, and how to add one, is in [docs/trackers.md](docs/trackers.md).

**One bounded exception: typed decision services.** Claudio may call an optional outside service
that only answers small typed questions (a choice, a score, a yes/no) for its decision engine.
Today there is exactly one, TypeSafe's Jev. It is allowed only while all of this holds: it is off
by default and used with the owner's own key; it never replaces or reaches Claude Code (it writes
no text or code, runs no agent and makes no call to Anthropic); it receives only the state a
decision point declares, which can hold text or code and is listed per point in
[docs/decision-engine.md](docs/decision-engine.md#what-leaves-the-machine), after the owner has
consented to that point having seen a preview of it;
and Claudio works in full with the `cli` provider alone, which asks the same questions through the
Claude Code CLI (`--json-schema`). See
[docs/decisions/decision-engine.md](docs/decisions/decision-engine.md).

## Getting set up

You need Node >= 22, pnpm, and the Claude Code CLI on your `PATH`.

```bash
pnpm install
pnpm dev          # API on :8797, Vite on :5181
```

If `:8797` is taken, the API stops and says so instead of moving: Vite proxies `/api` there, and
another Claudio on that port (a worktree's dev server, the desktop app) would answer the new UI
with old routes. Stop what holds it, or run with `PORT=<free>` and `VITE_API_TARGET=http://127.0.0.1:<free>`.

The API serves the built UI too, so `pnpm build && pnpm start` gives you the production shape on
`:8797` alone.

For the Linux desktop app in `apps/desktop`, `pnpm desktop:dev` builds the UI and the API bundle and
opens Electron, and `pnpm desktop:dist` produces the AppImage and `.deb` in `apps/desktop/release/`.
See [docs/desktop.md](docs/desktop.md).

A dev server and the desktop app often run at the same time, each with its own data. A chat reaches
the wrapper that runs it through `CLAUDIO_API_URL` in its environment, never through a port it
assumes ([docs/chat-environment.md](docs/chat-environment.md)).

## Before you open a pull request

```bash
pnpm typecheck    # every package
pnpm test         # each package's unit tests + API integration (Fastify inject)
pnpm build
sluice run e2e -v -- [spec prefixes]   # the browser suite, through Sluice's queue
```

The browser suite (headless Chrome over CDP, against an isolated instance) **runs on your machine only
through [Sluice](docs/development.md#checks-through-sluice)**: `pnpm e2e` refuses to start outside a
Sluice job or CI. The `e2e` gate builds the web, runs the specs you name (all of them with none) on two
shards once the machine's budget has room, and caches the pass per git tree; an agent calls Sluice's
`verify` tool with `gates: ["e2e"]` and the prefixes in `extra_args`. CI runs the whole suite on every
pull request (`.github/workflows/e2e.yml`, six shards). The `run-e2e` skill has the steps, and
[docs/decisions/e2e-through-sluice.md](docs/decisions/e2e-through-sluice.md) the reasons.
`E2E_ALLOW_LOCAL=1` runs it here outside the queue, for a person watching one spec; agents never set it.

**Commit light, push complete.** The git hooks in `.githooks/` (`pnpm install` sets
`core.hooksPath` to them in a clone that has none) check each commit and each push through Sluice:

- a commit runs `lint` and `typecheck`, what `verify` runs with no gate list;
- a push runs every pre-push gate side by side: the unit tests per package (`test-core-1`,
  `test-core-2`, `test-api`, `test-accounts`, `test-mcp`, `test-web`, `test-others`), the mesh
  daemon's rustfmt, clippy and tests (`mesh`) and the tests that start it (`mesh-daemon`), the e2e
  runner's own tests (`e2e-runner`) and `ci-checks` (`scripts/ci-checks.mjs --only fast`).

Verify the pre-push gates once, before you push, not on every commit. Each test gate covers only
what its tests read, so a change to one package reruns its gates and a docs-only change reruns none
([docs/decisions/local-verify-gates.md](docs/decisions/local-verify-gates.md)). `pnpm test` is
still the whole suite in one command.

CI runs the same checks, plus a Docker image build, as parallel jobs: `static` (lint, typecheck,
the fast `ci-checks` steps, the audit, the image and the e2e runner's own tests), the unit tests in
`unit-core (1/2)`, `unit-core (2/2)`, `unit-api` and `unit-rest`, and the six `e2e (k/6)` shards of
`e2e.yml`, with a `test` job that passes when they all did
([docs/decisions/ci-split-checks.md](docs/decisions/ci-split-checks.md)). `pnpm audit` fails a pull
request only when it changes a `package.json` or `pnpm-lock.yaml`; the daily run fails on any
advisory. What runs depends on the pull request
([docs/decisions/ci-docs-path-and-drafts.md](docs/decisions/ci-docs-path-and-drafts.md)):

- **Only documentation** (`docs/`, the top-level `*.md`, Markdown under `.github/` or `.claude/`, any
  `README.md`): only the `docs/status.md` counts and the unit tests that read `docs/` run, in
  `static`; everything else is skipped. A test that reads `docs/` must be listed in `DOC_TESTS` of
  `scripts/unit-tests.mjs`, and the `ci-checks` gate fails until it is.
- **A draft**: everything but the e2e shards. Marking it ready runs the full set. To run the e2e
  shards on a draft before then, run CI on its branch: `gh workflow run ci.yml --ref <branch>`.
- **Anything else**, the merge queue, the daily run and a manual run: everything.

CI also regenerates the OpenAPI component schemas and fails if they differ from what you committed,
so if you touched a shared type:

```bash
pnpm --filter @claudio/api openapi:schemas
```

Every route must carry a summary and a tag in `apps/api/src/openapi/routes.ts`, and a row in
[docs/rest-api.md](docs/rest-api.md) — a test enforces each (`apps/api/test/api.test.ts` and
`apps/api/test/rest-api-doc.test.ts`). The README links to that page and lists no routes itself.

Each package's `test` script runs through `scripts/test-tmp.mjs`, which points `TMPDIR` at a
directory of the run's own and removes it when the run ends, however it ends. Create scratch dirs
with `mkdtempSync(join(tmpdir(), …))`, never under a hard-coded `/tmp`, and they are cleaned even
when a test forgets to. Before it, verifications left about 21,000 dirs (9.6 GB) in `/tmp` in three
hours and filled the tmpfs mid-run (2026-10-15). A command run outside `pnpm test` (a single file
with `npx tsx --test`) is not wrapped: prefix it with `node scripts/test-tmp.mjs` from the repo root.

A feature or a decision that is worth remembering is worth a document: write it under `docs/`
(plans in `docs/plans/`) in the same pull request that builds it. Where the project stands today is
[docs/status.md](docs/status.md), and how the documents are indexed for semantic search is
[docs/knowledge-base.md](docs/knowledge-base.md).

Read them the same way: any question about this project starts with a `kb_search_documents` over
`docs/`, before `git log` and before opening the file that looks like the answer. Documents nobody
searches are documents nobody wrote.

## House style

- **TypeScript, strict, no `any`.** `noUncheckedIndexedAccess` is on; respect it rather than
  casting around it.
- **English for everything technical; the person's language for what a person reads.** Code,
  comments, docs, commit messages, the prompts Claudio sends to an agent, schemas, agent files, and
  what agents record (the journal, memory entries, acceptance criteria, criteria notes, QA comments)
  are English, even when the work item or the chat is in Spanish: the flow, the agent files and the
  assistant say so in one shared sentence, `RECORDS_IN_ENGLISH` (`packages/core/src/team.ts`). UI
  copy goes through i18n with en/es parity, and a person's own words (a work item, a comment, a chat
  title) stay as they wrote them. See
  [the decision](docs/decisions/english-technical-language.md).
- **Comments explain why, not what.** If a line needs a comment to say what it does, rewrite the
  line. The ones worth writing are the ones that record a constraint you discovered the hard way.
- **Shared types live in `packages/shared`** and are the single source of truth: the API schemas
  and the web client are both generated from or typed against them.
- **Persistence:** a settings-shaped document belongs in a JSON file; anything that is a stream
  (events, history, records that accumulate) belongs in the SQLite store in `packages/core/src/db.ts`.
  Rows, not blobs — two processes share one data dir.
- **UI work follows the Night Shift design system** in [docs/design-system.md](docs/design-system.md):
  open the screen's reference in `docs/design-system/reference/` first, and go through its checklist
  before you finish. The `claudio-ui` skill in `.claude/skills/` carries the design judgement on
  top of it (a manifesto whose rules each forbid something, the anti-patterns found in this app, the
  invariants, a review rubric), and `/ui-audit`, `/ui-explore` and `/ui-review` launch its agents
  ([plans/claudio-designer.md](docs/plans/claudio-designer.md)).
- **The voice of the UI:** four sizes (`--fs-title` 20, `--fs-section` 15, `--fs-body` 14,
  `--fs-small` 13) and two weights (`--fw-regular` 450, `--fw-strong` 600) from `tokens.css`; mono
  only for literals the machine reads (ids, paths, model ids, commands, hashes, code); uppercase only
  on the sidebar's group headings; no weight change on hover or selection; every percentage, amount
  and count through `packages/ui/src/lib/format.ts`, with no `%` in the copy. `scripts/design-lint.mjs`
  holds these rules: a hook runs it on every file Claude edits, and `apps/web/test/design-voice.test.ts`
  runs it over the tree. A line that breaks one on purpose says why with `design-lint-ok: <reason>`.
- **A UI change is reviewed before it is done.** Claude Code's Stop hook asks for `/ui-review <route>`
  once when a session edited UI files and no review ran; `node scripts/ui-check.mjs --route <route>`
  takes the screenshots and runs the invariants against `pnpm dev`, and Sluice's `e2e` gate with `ui-invariants`
  runs them over the main screens with long content.
- **UI controls come from `packages/ui/src/components/controls`** (Select, Combobox, Checkbox,
  Switch, Slider, NumberInput, Tooltip, Collapsible, Menu, Sheet), not from native `<select>`, `<datalist>`,
  checkbox/range/number inputs, `<details>` or `title=` on interactive elements: the native ones
  render with the operating system's look and ignore the theme. Plain text inputs and textareas
  stay native. Use a Switch for a setting that turns something on or off and a Checkbox for filters
  and multi-choice lists. In e2e specs, `page.select(trigger, optionText)` drives a Select.
  Pages import from the `controls` barrel; modules loaded on first paint (App, Dialog…)
  import the file they need, or the barrel pulls the lazy form controls into the initial bundle.
- **Styles live one file per area** under `apps/web/src/styles/` and `packages/ui/src/styles/` (tokens, base, shell, primitives,
  lists, transcript, chat, orchestration, dashboard…), imported in cascade order by `styles.css`. A
  rule goes in the file that defines its selector, with its responsive and reduced-motion variants
  next to it. `--live` (cyan) means "an agent is doing this right now" and the brand orange means
  "you can press this"; never swap them. Decorative motion follows the motion level
  (`packages/ui/src/lib/motion.ts`): at `subtle` nothing loops, at `off` nothing moves.
- **Lazy routes go through `lazyPage()`** (`apps/web/src/components/ReloadOffer.tsx`), never a bare
  `React.lazy`: a page that outlived a deploy asks for a chunk the new build no longer has, and
  `lazyPage()` turns that into the reload offer instead of a broken route. An e2e spec that needs a
  script in every page it loads uses `page.onNewDocument(source)`, and one that needs a file to fail
  to load uses `page.blockUrls(patterns)`; either way it calls the function returned before it
  finishes, so the next spec starts clean.
- **Accessibility is checked, not asserted.** `e2e/specs/a11y-*.spec.mjs` run axe-core over every
  page in both themes and at phone width, over the overlays that open above them, and walks the
  keyboard; a violation fails the build. Status is never colour alone (words and an icon: reuse
  `StatusBadge` and `Tag`), every control is reachable and operable from the keyboard with a visible
  focus ring, icon-only buttons carry an `aria-label`, `aria-label` goes only on elements whose role
  can be named, and text uses the colour tokens, which pass 4.5:1 on every surface in both themes.
  Use `Tabs` with a `TabPanel`, never a hand-written `role="tablist"`.
- **Tests carry their reasoning.** Name a test after the behaviour it protects, not the function
  it calls.

## Layout

| Path | What it is |
| --- | --- |
| `packages/shared` | Types shared by every other package |
| `packages/core` | The CLI driver: runs, sessions, accounts, orchestration, config, storage |
| `packages/accounts` | `@claudio/accounts`: the Claude accounts, their usage readings and the `claudio-accounts` CLI |
| `packages/mcp` | Claudio's own MCP server, through which the assistant and confined chats read and change Claudio |
| `packages/telemetry` | `@claudio/telemetry`: whether an error report may leave the installation, and the allow-list every event is rebuilt from |
| `apps/api` | Fastify REST API and the OpenAPI document |
| `packages/ui` | `@claudio/ui`: the web's primitives (tokens, controls, dialogs, toasts, icons, illustrations, formatters, Markdown, highlighting) |
| `packages/chat-ui` | `@claudio/chat-ui`: the conversation (transcript, composer, permission prompts, chat hooks) |
| `apps/web` | React UI, built on the two packages above |
| `apps/desktop` | Electron shell and packaging for the Linux desktop app |
| `e2e/` | Browser suite driven over the Chrome DevTools Protocol |
| `docker/` | The single image |

## The repository's media

The GIFs and screenshots in `docs/media/` (the README's, the social preview) are recorded, not
captured by hand: `pnpm build && pnpm media` runs `scripts/record-media.mjs`. It boots an isolated
wrapper like `e2e/run.mjs` does (temporary config, workspace and data directories, the fake CLI of
`e2e/fake-cli`), seeds invented data (three accounts, three projects, chats, schedules, an
orchestration, and two teammates that are more wrappers on loopback, joined to a group), and drives
headless Chrome over CDP. No real account, token, path or model is involved, and nothing is written
outside the temporary directory but `docs/media/` (or `MEDIA_OUT`).

```bash
pnpm media                 # every file below
pnpm media stills          # also: tour, clips (chat-streaming and orchestration), social
MEDIA_OUT=/tmp/m pnpm media stills   # somewhere else than docs/media
MEDIA_KEEP=1 pnpm media    # keep the sandbox (/tmp/claudio-demo) and the tour's frames to inspect
```

| File | What it is |
|---|---|
| `tour.gif`, `chat-streaming.gif`, `orchestration.gif` | 800 px wide, under 3 MB each, dark theme; only live things move |
| `home.png`, `chat.png`, `changes.png`, `orchestration.png`, `accounts.png`, `schedules.png` | 1280 × 800, dark |
| `chat-mobile.png` | 390 × 844, the phone layout |
| `home-light.png` | the one light-theme still |
| `social-preview.png` | 1280 × 640, built by Chrome from an HTML page the script writes out of `tokens.css`, the logo and `home.png` (so run `stills` first) |

`board*.png` and `work-item.png` are not made by the script. Run it from outside a chat's process
tree, like the e2e suite (`setsid -f`); it kills what it started, by PID and process group, on every
way out. The sandbox directory must not exist when it starts.

## Commits and pull requests

Commit subjects follow [Conventional Commits](https://www.conventionalcommits.org), because they
drive the release: `feat:` bumps the minor version, `fix:` the patch, and `feat!:` (or a
`BREAKING CHANGE:` footer) the major — until 1.0, where a breaking change bumps the minor
(`bump-minor-pre-major`). Anything else — `docs:`, `refactor:`, `test:`, `chore:`,
`build:`, `perf:` — ships without a version bump.

```
feat: answer permission prompts from the UI
fix: stop counting pre-warmed spare processes as live sessions
docs: explain the rotation policy in the accounts section
```

Below the subject, write for whoever bisects into it in a year: what changed and why, not which
files you touched. Keep one concern per pull request, and say in the description how you verified
it — the output of the command counts for more than a claim that it works.

## How a release happens

You do not tag anything by hand. [release-please](https://github.com/googleapis/release-please)
reads the commits on `main` and keeps a pull request open with the next version's changelog and
every version number already bumped: the root `package.json`, the ten of the packages and apps,
and the image tag in the Helm chart's `values.yaml`. The running version is read
from `packages/core/package.json`, so no source file carries it.

Merging that pull request tags the commit and creates the GitHub release as a draft, builds the
image as `X.Y.Z`, `X.Y`, `X` and `latest`, attaches the Linux AppImage and
`.deb` to the draft, adds a Contributors section that @-mentions every human author of the commits since
the previous release (GitHub credits only the accounts the notes mention), and only then publishes it. Releases are immutable once published, so nothing
can be attached afterwards: if a step fails, the draft stays unpublished until it is fixed and the
workflow is re-run for that tag. Between releases, every push to `main` publishes `edge`. Images
are amd64 only.
