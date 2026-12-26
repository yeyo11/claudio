# Claudio

REST API, web UI and multi-agent orchestration around the Claude Code CLI. pnpm monorepo, Node >= 22.
[CONTRIBUTING.md](CONTRIBUTING.md) is the source of truth for the rules below; read it before
changing code.

## The one rule

Claudio reaches each agent **only through the interface its vendor ships for programs**: CLI
flags, the vendor's official SDK, a documented stream or RPC protocol, the files the CLI writes. No
terminal scraping, no undocumented HTTP endpoints, no second login of our own. Today the only
provider that runs is Claude Code, reached through its CLI. [docs/providers.md](docs/providers.md)
describes what a provider is.

## Layout

- `packages/shared` — types shared by every package (`src/types.ts` is the API contract)
- `packages/core` — the CLI driver: runs, sessions, accounts, orchestration, config, SQLite store
- `packages/accounts` — `@claudio/accounts`, several Claude accounts: one `CLAUDE_CONFIG_DIR` each,
  their sign-in, usage readings (`get_usage`) and the choice of account for a run
- `packages/mcp` — `@claudio/mcp`, Claudio's own MCP server, which a chat can switch on to read and
  drive Claudio through its REST API
- `packages/telemetry` — `@claudio/telemetry`, what may leave an installation: consent, the installation
  id, and the allow-list every event is rebuilt from
- `apps/api` — Fastify REST API; route docs in `src/openapi/routes.ts`
- `packages/ui` — `@claudio/ui`, the web's primitives: tokens and shared styles, controls, dialogs,
  toasts, icons, illustrations, formatters, Markdown and syntax highlighting
- `packages/chat-ui` — `@claudio/chat-ui`, the conversation: transcript, composer, permission
  prompts, chat hooks; it reaches the server only through a client the app hands it
- `apps/web` — React + Vite UI; depends on both packages (`apps/web` → `chat-ui` → `ui` → `shared`)
- `apps/desktop` — Electron shell for the Linux desktop app
- `apps/site` — the public website (static Next.js export, English and Spanish); [docs/site.md](docs/site.md)
- `e2e/` — headless Chrome over CDP, against an isolated wrapper

## Checks

```bash
pnpm typecheck
pnpm test
pnpm build
sluice run e2e -v -- <spec prefixes>   # the browser suite, through Sluice's queue; agents use `verify`
```

**The e2e suite runs on this machine only through Sluice.** Call the `verify` tool with
`gates: ["e2e"]` and the spec prefixes in `extra_args` (the `run-e2e` skill); it builds, runs two
shards when the machine's budget has room and caches the pass per tree. `pnpm e2e` refuses outside a
Sluice job or CI, because a few agents each booting servers and Chromes outside any queue froze the
host ([docs/decisions/e2e-through-sluice.md](docs/decisions/e2e-through-sluice.md)). CI runs the
whole suite on every pull request. `E2E_ALLOW_LOCAL=1` is the owner's, to watch one spec in a browser; an agent
never sets it, nor `SLUICE_JOB`.

**Nothing reaches CI untested: commit light, push complete.** Before a commit, `verify` with no gate
list runs `lint` and `typecheck`, what the pre-commit hook checks. Before a push, verify the pre-push
gates once, on the tree you push: the unit tests per package (`test-core-1`, `test-core-2`,
`test-api`, `test-accounts`, `test-mcp`, `test-web`, `test-others`), the mesh daemon's checks and
its real-daemon tests (`mesh`, `mesh-daemon`), the e2e runner's own tests (`e2e-runner`) and `ci-checks` (`scripts/ci-checks.mjs --only fast`, what CI's `static` job runs).
The pre-push hook runs the same list and refuses a push whose tree has no pass. Don't run them on every
commit: a commit nobody pushes doesn't need them, and a docs-only change is a cache hit for every test
gate ([docs/decisions/local-verify-gates.md](docs/decisions/local-verify-gates.md)). The hooks are
`.githooks/`; `pnpm install` points a clone at them. Before opening a pull request or pushing to one,
also run the whole e2e suite once: `verify` with `gates: ["e2e"]` and no `extra_args`. Spec prefixes
are for iterating; they miss what a change breaks elsewhere (PR #106).

After changing `packages/shared/src/types.ts`, regenerate the OpenAPI schemas (CI fails if they
drift): `pnpm --filter @claudio/api openapi:schemas`. Every new route needs a summary and a tag in
`apps/api/src/openapi/routes.ts`, and a row in `docs/rest-api.md` (a test checks both).

A chat started by Claudio has `CLAUDIO_API_URL` (and `CLAUDIO_CHAT_ID`) in its environment. Call
the API there, never on a guessed port, with `Authorization: Bearer $CLAUDIO_API_TOKEN` when that
is set: the desktop app and a dev server often run side by side, each with its own data, and an
orchestration launched on the other one does not show up in yours.

## Conventions

- TypeScript strict, no `any`, respect `noUncheckedIndexedAccess`.
- Comments explain why, not what.
- Everything technical is English (code, comments, docs, commits, prompts, agent files, and what
  agents record: journal, memory, acceptance criteria, QA notes), even when the work item or chat is
  Spanish; UI copy goes through i18n, and a person's own words stay as written.
- Settings-shaped documents go in JSON files; streams and accumulating records go in SQLite
  (`packages/core/src/db.ts`), as rows.
- UI controls come from `packages/ui/src/components/controls`, never native select/checkbox/range.
- Commits follow Conventional Commits: release-please builds `CHANGELOG.md` from them, so never
  edit the changelog by hand. Pull requests are squash-merged.
- Locally the wrapper uses the real `~/.claude`; set `CLAUDE_CONFIG_DIR` to experiment safely.

## Design system

Every UI change in `apps/web` (and the Electron shell's colours) follows the Night Shift design
system in [docs/design-system.md](docs/design-system.md). The reference is in
`docs/design-system/`: `claudio-ds.css`, and `reference/` with a static prototype and dark and
light screenshots of every screen. Before changing a screen, open its reference, and compare the
result against it before you finish.

The `claudio-ui` skill (`.claude/skills/claudio-ui/`) is the design judgement on top of it: load it
for any UI task. `/ui-audit`, `/ui-explore` and `/ui-review` launch its agents. Hooks lint every UI
file you edit (`scripts/design-lint.mjs`), run the fast invariants when `pnpm dev` is up, and ask for
`/ui-review` before you stop ([docs/plans/claudio-designer.md](docs/plans/claudio-designer.md)).

A change that breaks one of these rules is not done:

- **Tokens only.** Colours, radii, shadows, fonts, durations and easings come from
  `packages/ui/src/styles/tokens.css`. No hex, `rgb()`, pixel radius or millisecond value in any other
  stylesheet; the web test that guards this must pass. `#fff` on the brand gradient is the only
  exception.
- **Dark first, both themes.** Dark is the default theme, and every screen also works in
  `[data-theme='light']`. Contrast is ≥ 4.5:1 for text and ≥ 3:1 for large numbers, in both themes.
- **Type.** Geist for the UI on four sizes and two weights, from the tokens: `--fs-title` 20,
  `--fs-section` 15, `--fs-body` 14, `--fs-small` 13 (`--fs-input` 16 on phone fields), and
  `--fw-regular` 450, `--fw-strong` 600. Geist Mono only for literals the machine reads (ids, paths,
  model ids, commands, hashes, code), never for labels, badges, counts, times or money. Uppercase
  only on the sidebar's group headings. No weight change on hover or selection. Numbers are tabular
  and go through `packages/ui/src/lib/format.ts`; copy never carries the `%` sign.
- **The gradient is the brand, used sparingly.**
  - `--grad` goes on the one primary action of a zone, the FAB, the logo and the active-account
    avatar.
  - `.grad-border` and `.grad-text` go on what the screen is about.
  - At most two gradient surfaces per screen, and never as a page background (`--glow-top` is the
    only halo).
- **Only live things move.**
  - `--live` (cyan) and loops mean an agent is working now.
  - Use the braille spinner next to a verb, the ring spinner on task rows, dots and a shimmering
    "Pensando" while thinking, the live rail on live rows, and segmented bars for orchestration
    progress.
  - The energy border goes on **one** surface per screen: the working composer, or the running
    orchestration or stage.
- **Motion levels.** Every animation stops under `[data-motion='subtle']`, `[data-motion='off']`,
  `prefers-reduced-motion` and in a hidden tab. `motion.spec.mjs` stays green.
- **Status colours mean one thing each.**
  - ok: done or connected.
  - warn: near a limit, needs authorisation, stopped, or interrupted (a turn a restart cut, waiting to be resumed).
  - bad: failed, exhausted or destructive.
  - idle: waiting for the user.

  Always pair a status colour with a word or an icon. Usage bars are neutral below 60 %, warn from
  60 % and bad from 75 % or when exhausted.
- **Layout.**
  - Desktop: Sidebar (256) + [Top bar 52 · page · Status bar 30], with page padding 28 × 32.
  - Phone: top bar + page + a tab bar with four tabs (Home, Chats, Orchestrations, More), and New
    chat as a gradient FAB.
  - On a phone: touch targets ≥ 44 px, inputs at 16 px, "⋯" menus as a `Sheet`, and no
    always-visible checkboxes.
- **Illustrations.**
  - Empty, error and system states, New chat and Install use `Empty` with an illustration from
    `packages/ui/src/components/illustrations` (design system §4). Use at most one per screen, never
    next to live data, and never as filler on a page that has content. Dialogs, editors and panels
    beside other content keep the compact icon version.
  - Colour comes from the classes in `styles/illustrations.css`, never from hex in the SVG, and
    ids from `useId()`. Illustrations are `aria-hidden`: the title and text next to them carry the
    meaning.
  - Don't add a library or third-party art. A new illustration joins the set, and its reference
    SVG goes into `docs/design-system/illustrations/`, in the same PR.
- **Diffs.**
  - Changes are reviewed inside Claudio. Never link to the person's editor, never hand out a
    command to copy, and never add a diff library: a diff is drawn with `DiffView`
    (`apps/web/src/components/changes`) from the unified text the API serves (design system §5).
  - Only what changed carries colour: muted syntax (`--sx-*`, never green, red or cyan), dimmed
    context, one 3 px rail per changed line, and one mark per changed phrase. Reading is the
    default mode, and what was removed folds into a pill on the rail.
  - Where there is a transcript, a change carries its why: the step that made it and the sentence
    Claude wrote before it.
- **Restyle, don't duplicate.** Style the classes the app already has (the doc maps each design
  component to them) and the controls in `packages/ui/src/components/controls`. A new variant goes
  into `docs/design-system.md` and `claudio-ds.css` in the same PR. Keep the classes the e2e specs
  select.
- **Copy.** Every string goes through i18n with `en`/`es` parity. The `es` copy follows
  `apps/web/src/i18n/GLOSSARY.md`: Spanish from Spain, infinitive buttons, sentence case, and no
  `text-transform: capitalize` on sentences. A chat's title is its first prompt; its id is
  secondary, in mono.

## Knowledge

Write every feature and every decision as a document under `docs/` (plans in `docs/plans/`), in the
pull request that builds it, with the `write-knowledge-doc` skill (the owner's `base` plugin).
[docs/knowledge-base.md](docs/knowledge-base.md) has the format, the tools and the re-sync. One
rule of this repository overrides the skill: when you edit an existing document, change the file
and bump `updated_at`; a new document enters through `kb_add_document` once.

`docs/` is also a searchable knowledge base, and the source is indexed by symbol.

**Search it first.** When you are asked anything about this project — what it does, how it works,
where it stands, why something was decided, where something lives — the **first tool call of the
turn is `kb_search_documents`**, followed by `code_hybrid_search` when the answer is in the source
rather than in the docs. Not after a `git log`, not after opening the file that looks like the
answer: first. Reading files and running git is how you *verify* what the search returned, or what
you fall back to when it returned nothing.

Do not decide whether the question is "conceptual" enough to deserve a search — that judgment is
what gets skipped. Search unless one of these holds: the user named the exact file, you are looking
for a literal string or a known identifier (that is grep's job), or the turn is pure editing with no
question in it. A search that returns nothing costs one call.

`code_*` results are only as fresh as the last pass, so check the project's `indexing_status` is
`completed` and look at `last_indexed_at` before trusting them against recent commits.
