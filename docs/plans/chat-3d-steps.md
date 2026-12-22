---
created_at: 2026-12-22T12:00:00Z
updated_at: 2026-12-22T20:00:00Z
tags:
    - plan
    - chat
    - transcript
    - tool-calls
    - design-system
    - webgl
---
# Plan: the agent's work as illustrated steps on a timeline

**Status, 2026-12-22: built (Wave B), pending the integrator's checks.** The owner approved the prototype on 2026-12-22 as a first
version to ship and iterate on. Spike S0 ran the same day
([reports/chat-steps-s0.md](../reports/chat-steps-s0.md)). It confirmed `WebGLRenderer` and allowed 3D
on Wayland Electron, and its numbers are in §3 and §6. §10 has the owner's answers. The Outcome says what each task did and what differed.

A chat turn stops showing the agent's work as a list of tool-call groups. It shows it as **steps** on
a vertical timeline. Each step is a small 3D piece beside a one-line title:

- live: "Reading CHANGELOG.md", with a sub-line saying what the current call does and a clock in the
  right column;
- done: "Read 9 files and 2 images · 1 min 40 s".

Only the live piece is lit and moving ("light means work"). Finished pieces are matte graphite, and a
failure keeps its red. A finished turn folds into one line ("Changed 3 files · 7 steps, 7 min") that
opens again. Subagents and background tasks get one piece each in the bar above the composer. The
exact commands are listed in the Activity panel. Opening a step shows today's tool rows unchanged.

The prototype's sources are in `docs/design-system/previews/chat-steps/`:

- `pieces.js` is the three.js engine.
- `chat.template.html` is the page. Its `{{FONT}}`, `{{IMG*}}`, `{{LOGO}}` and `{{ENGINE}}`
  placeholders were filled by a throwaway build that is not committed, so the template does not run
  as it is.

## The owner's design rules (settled by looking, 2026-12-21 and 2026-12-22)

- No background behind the pieces. Small pieces. Hairline connectors. No cyan ticks on the line.
- Professional and sober, "as if a design studio made it": nothing cartoonish, and no decoration
  that carries no information.
- **Light means work.** Only the live piece is lit and animated. Finished pieces are neutral
  graphite. Only a failure keeps its colour.
- Fluid motion, with no overshoot.
- Exact commands belong in the Activity panel, not in the timeline.

## Decisions

Each decision is argued in the section named.

| # | Decision | § |
|---|---|---|
| D1 | Steps come from the calls by a pure, deterministic rule in `packages/chat-ui`. Titles and counts are i18n text built from the calls. There is never a model call and never a server change | 1 |
| D2 | A step opens onto today's `CallRow`s, `ToolBody`, diffs, media and cards, inside the same `.msg-step` / `.collapsible-trigger` / `.step-parts` / `.call-row` DOM. The classic list stays as a setting | 2, 5 |
| D3 | The engine lives in `packages/ui/src/components/pieces/`, in a lazy chunk. It draws with `three`'s **`WebGLRenderer` (WebGL2)**, not `three/webgpu`: S0 measured the same look, 95.7 KB gzip less and a first frame 30 % sooner. There is one shared offscreen context per document | 3 |
| D4 | Every piece and state also exists as a committed static image. The static image is what renders until the engine loads, and wherever the policy says no 3D | 3 |
| D5 | Piece colours are `--piece-*` tokens read at runtime. The work light is `--piece-light`, a blue, **not** `--live`. The live meaning is carried by light plus motion, and the text verb stays in `--live` | 4 |
| D6 | The setting is Settings → General → Appearance → "Agent's work": **Steps** (default) or **List**. It is stored per browser, like theme and motion | 5 |
| D7 | WebGL is allowed here as a recorded, narrow exception. "No WebGL" (2026-11-08) still holds for graphs, charts and data views. The terminal's Linux rule is not copied: S0's soak allowed 3D on Wayland Electron | 5 |
| D8 | Budgets: a lazy engine chunk of 158 KB gzip or less (S0: 143.7 KB), 3 KB gzip or less added to the chat's entry, at most 4 animated pieces at 30 fps, and a 3D render only while a piece is live. A non-gating perf script measures them | 6 |
| D9 | GPUIX (React on GPUI, native) is not used. It has no 3D and would replace the whole web UI. It belongs to the GPUI / leave-Electron question | 7.2 |

---

## 1. From tool calls to steps

### 1.1 What exists

`transcriptRows` (`packages/chat-ui/src/lib/chat-steps.ts`) already folds each maximal run of
step-only entries (`tool_use`, `tool_result`, `thinking`) into one `step` row. A run ends at text, at
a change of sidechain, or at a compaction. `StepView` (`Transcript.tsx`) draws that row as a
collapsible "N tools · 42 s" with `Read ×3` badges, and `CallRow` draws one row per call.

The new model keeps `transcriptRows` exactly as it is, because the classic list renders it. It adds
a second pure pass, `stepRows(rows, ctx)`, in a new `packages/chat-ui/src/lib/turn-steps.ts`. This
pass splits runs into steps, gives each step a kind and an outcome, and groups rows into turns.

### 1.2 Kinds

Seven kinds. The code names are English. The prototype's names are in brackets.

| Kind | Piece | Calls it takes |
|---|---|---|
| `understand` | stacked sheets (`entender`) | `Read`, `NotebookRead`, `Grep`, `Glob`, `LS`, `WebFetch`, `WebSearch`, `ToolSearch`, `Skill`, `TodoWrite` and the planning tools, `ListAgents`/`ListPeers`. Also a `Bash`/`Monitor` whose command is read-only (see below), an `mcp__*` tool with no write verb, and the protocol kinds `read`, `search`, `fetch`, `think` |
| `build` | blocks rising (`construir`) | `Edit`, `MultiEdit`, `Write`, `NotebookEdit`. Also the protocol kinds `fileChange`, `edit`, `delete`, `move` and `execute`, any other `Bash`/`commandExecution`, and an `mcp__*` tool whose name has a write verb (`create`, `update`, `write`, `delete`, `send`, `post`, `set`, `add`, `remove`, `move`) |
| `fix` | the lifted tile (`arreglar`) | a `build` step that starts after a failed `test` step of the same turn, with no passing `test` step between them |
| `test` | the dial, ok or fail (`probando`) | a command matching the check lexicon: `test`, `spec`, `vitest`, `jest`, `pytest`, `go test`, `cargo test`, `playwright`, `e2e`, `typecheck`, `tsc`, `lint`, `eslint`, `check`, `verify`. Also an `mcp__*` tool whose last segment is `verify`, `test` or `check` |
| `help` | the hub with four satellites (`ayuda`) | `Agent`, `Task`, `SendMessage`, a workflow launch, the mesh send/wake tools |
| `wait` | the two doors, `--warn` light (`esperar`) | `AskUserQuestion` and `ExitPlanMode`. As a **state** (not a kind), it also covers any live step whose call has a pending permission prompt |
| `deliver` | the lid closing (`entregar`) | `git commit`, `git push`, `gh pr create`, `glab mr create`, `PushNotification`, and a `cp`/`mv` whose destination is outside the chat's folder |

**Read-only commands** are those whose first word (after `cd … &&`, `env`, `time`) is in a fixed list:
`cat`, `head`, `tail`, `less`, `ls`, `tree`, `find`, `grep`, `rg`, `wc`, `stat`, `file`, `du`, `df`,
`pwd`, `which`, `echo`, `jq`, `sed -n`, and `git` with `log`, `show`, `diff`, `status`, `blame`,
`branch` or `rev-parse`. A command that only asks a program what it is or what it would do also
reads: `--version`, `-V` or `--help` as its one argument, or `--dry-run` anywhere (`node --version`,
`sluice init --dry-run`). A dry run never delivers.

**Shell writes** (added 2026-12-22, after the owner's trial). A command writes the files of the chat's
folder that its text names as written:

- a redirection `>` or `>>` to a path (`&>` too), which covers a here-document into a file
  (`cat > hola.ts <<'E' … E`);
- `tee` (`-a` appends);
- `cp` or `mv` into the folder (out of it, it delivers);
- `sed -i` on its file operands;
- `touch`.

`cd` inside the command is followed, and `mkdir` decides nothing: the files written after it are what
count. The parse is conservative, and a write is not counted when:

- its path has a variable, a glob or `~`, or comes after a `cd` the text cannot settle;
- it lands in a scratch folder (`/tmp`, `/var/tmp`, `/dev`);
- it lands outside the chat's folder.

`>` writes a file whole, while `>>`, `sed -i` and `touch` change one in place (`touch` may only stamp
a file that was there). A redirection still keeps a command from reading, wherever it goes.

**A command that writes and checks** (`cat > a.test.ts <<E … E; node --test`) is a `test` call, by
its main effect: its exit status is the check's, so its step's state, the turn's last check and the
`fix` that may follow all read it. A call has one kind and one row, so it is never split into two
steps. The files it wrote stay on the call (`StepCallInfo.writes`), and the title and the turn's
outcome count them. A command that writes and checks nothing is a `build` call. Its title counts
the files it wrote, not "1 command". `callWrites` and `commandWrites` hold the rule, with
`wroteFiles` for what a finished call did write: a failed tool wrote nothing, and a failed command
wrote its files only when it is a check, since the failure is then the check's.

The lexicons are exported constants with unit tests. They live in the step module, so another
provider's tool names extend them in one place. `boundaries.test.ts` keeps vendor names out of
`packages/chat-ui`, so a vendor's MCP tool is matched by its last segment, never by its prefix.

### 1.3 Grouping

Steps are built left to right with **no lookahead**. A step that is on screen therefore never splits
or changes kind later. Only the last step grows.

1. Every boundary `transcriptRows` already has still splits steps: text, a sidechain change, a
   compaction, a person's message, a notice.
2. A call joins the current step when it has the same kind. Two exceptions join a different kind:
   - an `understand` call joins a current `build`, `fix` or `test` step, because reading while
     building, or reading a log after a test, is part of that work;
   - a `wait` call never joins anything.
3. Any other change of kind starts a new step.
4. Thinking blocks belong to the step they sit in, and show inside it when it is opened. A run made
   only of thinking stays a `ThinkingFold` row with no piece, as it is today.
5. A guard-blocked call (`readGuardResult`) stays in its step. The step opens by itself, as today.
6. A result whose call is on a page not read yet (`LoneResult`) stays a plain row with no piece.

The **property test** that holds rule 1 to 3: for every prefix of a recorded transcript, the steps of
the prefix equal the steps of the whole, except that the last step of the prefix may be shorter.

### 1.4 Turns, narration and the fold

- **A turn** is a maximal run of rows the agent wrote: steps, thinking and its own prose. It ends at
  anything else: a person's message, a hint, a relay, a scheduled turn, another agent's message, a
  notice, or a compaction divider.
- **Narration.** Prose between two steps that is short is drawn in the timeline as a muted line
  before the next step, with no avatar and no author line. Short means 280 characters or less, one
  paragraph, and no list, code, table or heading. It is still the `EntryView` of that entry, marked
  `continued`. Anything longer splits the timeline into two segments, and the prose stays a normal
  message. Hiding substantive prose under a fold is the defect reported against Claude Code's desktop
  app (Risks).
- **The answer.** The last prose entry of a turn is its answer. It is never folded.
- **The fold.** A finished turn folds into one summary row (`.turn-fold`). The row holds:
  - the piece of its last step, drawn still;
  - an outcome title;
  - "· N steps, duration".

  The fold is a list-level operation: the step rows of a folded turn are left out of the list
  `VirtualList` renders, and opening the fold puts them back. Each step stays one row of the
  virtualised list, so a turn of 300 steps costs what 300 rows cost today, and only while it is open.
- **The outcome title** says what the turn achieved, never its first or smallest step. It is chosen
  deterministically, by the first rule that applies (revised 2026-12-22, after the owner's trial):
  1. the last `test` step failed → "Ended with a failing check";
  2. files were written (unique paths a call of any step wrote, a check that wrote its test
     included, §1.2 "Shell writes"):
     - "Created N files" when every one was written whole and nothing earlier on the page read or
       wrote it;
     - "Changed N files" otherwise, and always when the page starts after the transcript does;
  3. a `deliver` step ran → its title ("Committed", "Opened a pull request");
  4. a `fix` step ran with no file to count → "Fixed what failed";
  5. the last check passed → "Checks pass";
  6. only `help` steps ran → "Delegated to N agents";
  7. otherwise → "Looked into N sources", or the last step's own title when there is nothing to count.

  Rules 2 to 4 add "· checks pass" when the turn's last check passed. The owner's trial reads
  "Ha creado 2 archivos · las comprobaciones pasan · 3 pasos, 12 s" ("Created 2 files · checks pass ·
  3 steps, 12s"). "Created" is said only on that evidence, because a shell `>` cannot tell a new file
  from an overwritten one.
- **Turns that stay open by default:**
  - a turn whose last test failed, or that was interrupted;
  - a turn with a guard block;
  - a turn whose start is on a page not read yet. It has no summary, because its count would be a
    guess.

  The fold state is kept per turn key, in memory for the page, and not persisted.
- **Search.** A search hit or `focus` that points into a folded turn opens the turn first.
  `rowOf` already maps an entry to its row, and the steps pass maps that row to its turn.

### 1.5 Titles, counts and the live sub-line

Titles are i18n keys of the form `steps.<kind>.<state>` (`live`, `done`, `failed`, `interrupted`).
They take one object, built from the calls:

- **One target**, named as the existing `toolHint` names it, in a mono span because it is a literal:
  "Reading `CHANGELOG.md`", "Ran `pnpm test`", "Asked `qa`".
- **Several targets**, counted by noun and joined with `Intl.ListFormat`, with i18next plurals:
  "Read 9 files and 2 images", "Ran 4 commands", "Searched 3 times".
  - The nouns are files, images, PDFs (from `ToolResultMedia`), searches, pages, commands, agents
    and checks.
  - A `test` step says "Checks pass" or "A check failed" and counts its runs ("3 runs"). The number
    of tests inside a run is not parsed, because that would be a guess. A finished check that wrote
    files first names them before its result: "Wrote 2 files · a check failed", "Wrote `hola.ts` ·
    checks pass" ("Edited …" when a file was changed in place).
  - A `build` step whose files were all written whole says "Wrote" ("Wrote 2 files", "Ha escrito 2
    archivos"); one that edited in place says "Edited". Files written through the shell are counted
    as files, named relative to the chat's folder.
- **Facts after the title**: the duration through `formatDuration`, plus "N calls failed" in `--bad`
  with its word when a call failed but the step did not.

The **live sub-line** is the current call through the strings the strip already uses
(`activityVerb`, `activityTarget`): "reading `packages/core/src/chats.ts`". The verb is in `--live`
and the target is in mono. The **clock** in the right column is `useClockTick`'s single page clock.

Every word comes from the locale files. Spanish follows `GLOSSARY.md`: "paso" / "pasos"; "Leyendo",
"Ha leído", "No ha podido leer"; sentence case.

### 1.6 The cases

| Case | What the steps do |
|---|---|
| Subagent (`Agent`/`Task`) | A `help` step. Its branch card (`BranchCard`) stays under the step, visible, as the record. The subagent's own transcript (`DetailPanel`) is drawn with the same steps view, as one sidechain turn |
| Background command | The call returns at once, so its step is done. The task's piece lives in the bar (§1.7) |
| Workflow | A `help` step, with its card under it, as today |
| Permission wait | The live step shows the `wait` state: the doors piece lit in `--warn`, and the title "Waiting for your permission". The prompt itself stays where it is (`PermissionPrompts`, pinned under the transcript). The chat page passes the pending `toolUseId`s (from the query `PermissionPrompts` already reads) as a new `waiting` prop of `Transcript` |
| Error in a call | It stays in its step. The step fails only if it is a `test` step whose last run failed, or if its own last call failed |
| Guard block | The step opens by itself, and the guard's strip is inside it, as today |
| Compaction | `CompactionDivider` stays a full-width row. It ends a turn segment, and each segment folds on its own |
| Interrupted turn | Calls with no result in a chat that is not working are settled (`settled`). The last step reads `steps.<kind>.interrupted`, shown as the word "Interrupted" in `--warn`. Its piece is still graphite, because only a failure keeps colour. The CLI's interrupt notice row is unchanged |
| Resumed turn (`RestartCut`, continue) | What runs after the resume is a new turn, because the resume prompt or notice ends the earlier one |
| History paging | Steps of a turn whose start is on the page before have no fold and no summary (§1.4). "Load earlier" is unchanged. `evictRuns` is untouched |
| Very long turn | One row per step in `VirtualList`. Finished pieces come from a bitmap cache (§3.4). One clock per page. `stepRows` reuses unchanged rows by identity, as `transcriptRows` does, so streaming does not redraw old steps |
| Another device's chat, read from a copy | `DeviceCopyChat` passes `readOnly`. Steps derive from the copied entries in the same way. Nothing is live there (`alive` is false), so the last open step reads interrupted. Media comes from the copy's route, as it does today |
| Another provider | The protocol tool kinds (`commandExecution`, `fileChange`, …) map in the table of §1.2. An unknown tool is `understand` if its name has no write verb, and `build` otherwise |

### 1.7 The bar above the composer

`LiveBranches` keeps its model (`chat-branches.ts`), its classes (`.chat-branches*`), its
`localStorage` fold and its phone `Sheet`. Two things change:

- The braille spinner in the folded bar becomes the piece of the newest live branch.
- Each row of the opened list leads with its branch's piece.

A subagent's kind comes from its current `activity`, classified by §1.2 (`developer` editing →
`build`, `qa` running checks → `test`). A background command's kind comes from its command, and a
workflow is `help`. Finished rows show a still piece for their 5 s of grace. Waiting agents show the
`wait` piece unlit, because the `idle` word already carries the meaning.

### 1.8 The Activity panel

The Activity tab of the inspector (`apps/web/src/pages/chat/Inspector.tsx`,
`components/observe/Activity.tsx`) gets a new section, "This turn's commands". It lists every call of
the current turn under its step's title:

- the exact command, path, URL or query, in mono, uncut and wrapping;
- the call's outcome word;
- its time.

It is derived on the client from the entries the page already holds. That is where "the exact
commands go to the Activity panel" lands. Each opened step still shows the same commands inside its
tool rows.

**No contract change.** Nothing in this plan changes what the API serves. `packages/shared/src/types.ts`
and the OpenAPI schemas are untouched, and so are core and the API.

---

## 2. Opening a step: nothing existing is lost

- A step row is still `article.msg.msg-step`, and its title is a `Collapsible` from
  `packages/ui/src/components/controls`. The trigger is still `.collapsible-trigger` with
  `data-state`, and the body is still `.step-parts` holding the same `PartView` / `CallRow` /
  `ToolBody` / `StepMedia`. Diffs (`slots.Diff`), media and the viewer, risk tags, guard strips,
  `EditChips`, `BranchCard`s and `SentMessages` are reused as they are.
- **Only the title of the collapsible changes.** Today it holds the step icon, `.step-count` and
  `.step-tools` badges. It becomes:
  - `.step-piece`: the canvas or image, `aria-hidden`;
  - `.step-title`;
  - `.step-facts`;
  - `.step-clock` (a `<time>`);
  - `.step-live`, for the live sub-line.

  The timeline's hairline is a pseudo-element of each row (`.msg-step::before`), drawn in
  `--line-3`, so it runs on across virtualised rows.
- **Default open state.** Today the current step is open. In the steps view the live step is closed
  and shows its sub-line, and the person can open it at any time. A blocked step opens by itself, as
  today.
- **New elements:**
  - `.turn-fold`, a `<button aria-expanded aria-controls>` row;
  - `.step-say`, for narration;
  - `data-step-kind` and `data-step-state` on `.msg-step`, which the specs and `/ui-review` read.
- **The classic list** (setting "List") renders today's DOM exactly, from today's code path.
  `StepView` is kept, not rewritten.

**Specs that change.** A finished turn is folded, so every spec that reads a step of a finished turn
first opens its fold. A helper, `openTurns(page)`, clicks every `.turn-fold[aria-expanded=false]`.

| Spec | Change |
|---|---|
| `chat-page.spec.mjs` | It reads `.step-tools .badge`. Assert `.step-title` / `.step-facts` and `data-step-kind` instead. Call `openTurns` before the call-row checks |
| `chat-cli-tools.spec.mjs`, `guard-hooks.spec.mjs`, `overflow.spec.mjs`, `agent-messages.spec.mjs`, `chat-scheduled.spec.mjs`, `devices-off-chats.spec.mjs`, `evals.spec.mjs` | Call `openTurns` before reading `.msg-step`. The selectors after it stay |
| `chat-live-branches.spec.mjs` | Cards and bar classes stay. Add an assertion that each bar row has a `.step-piece` with `aria-hidden` |
| `a11y-core.spec.mjs` | Add the chat page in steps view: a folded turn, an opened turn and the live step, in both themes and at phone width |
| `motion.spec.mjs` | Add the chat: under `subtle`, `off`, reduced motion and a hidden tab, `[data-piece-animating=true]` count is 0 and the canvases redraw no frame |
| New `chat-steps.spec.mjs` | Covers grouping, titles, fold and reopen, focus into a folded turn, the `wait` state, an interrupted turn, the setting's switch to List and back, and the Activity list. It runs with the static path (no GPU) |
| New `chat-steps-3d.spec.mjs` | Covers the 3D path under SwiftShader. Chrome starts with `--use-angle=swiftshader-webgl --enable-unsafe-swiftshader` only for this spec, through a driver option, and `claudio-chat-pieces=3d` overrides the policy. It checks the engine loads, the live piece animates and stops under `subtle`, and a forced `WEBGL_lose_context` turns every piece static with no error and no blank piece. On SwiftShader the first frame takes about 3 s and frames come at 15 fps (S0), and the `3d` override keeps the watchdog from turning the page static during the engine's start |

---

## 3. The engine: where, when, and what instead

### 3.1 Where

- **`packages/ui/src/components/pieces/`** holds the drawing:
  - `engine.ts`, the scene, materials and lights ported from `pieces.js`;
  - `scheduler.ts`, one frame loop and one visibility observer;
  - `policy.ts`;
  - `tokens.ts`, which reads the `--piece-*` tokens;
  - `StepPiece.tsx`, the component: `kind`, `state` (`live`, `ok`, `bad`, `wait`, `still`), `size`;
  - `assets/`.

  It is a primitive of the same family as the illustrations, and `apps/web`, the board or an
  orchestration could use it later.
- **`packages/chat-ui`** holds the meaning: `lib/turn-steps.ts`, the steps view and the bar. It
  imports `StepPiece` like any other `@claudio/ui` component, so the dependency order
  (`web → chat-ui → ui`) holds.
- `three` becomes a dependency of `packages/ui` only.

### 3.2 Renderer: `three`'s `WebGLRenderer`, not `three/webgpu`

The prototype uses `WebGPURenderer`, which falls back to WebGL2. The product uses the classic
renderer, for four reasons:

1. **WebGPU is rare where the owner works.** On Linux, Chrome enables it only for Intel Gen12+
   (Chrome 144) and recent NVIDIA drivers on Wayland (147–148). Electron needs `enable-unsafe-webgpu`
   and Vulkan switches. On the owner's desktop `requestAdapter()` returns `null` in Chrome 159 and in
   Electron 45, so the prototype ran its WebGL2 fallback (S0).
2. **The first frame is slower.** S0 measured the first frame, from `import()` to the first piece
   drawn on the UHD 630, at 746 ms for the WebGPU build against 534 ms for `WebGLRenderer` (fresh
   profile). With a warm shader cache it was about 450 against 280 ms.
3. **The bundle is larger.** As a Vite lazy chunk, `three/webgpu` and the pieces are 239.4 KB gzip,
   and `three` with `WebGLRenderer` is 143.7 KB: 95.7 KB less (S0).
4. **Nothing is lost.** Everything the pieces use exists in `WebGLRenderer`:
   `MeshPhysicalMaterial` with clearcoat, `PMREMGenerator`, PCF shadows (`PCFSoftShadowMap` is
   removed in r188, and both renderers draw `PCFShadowMap` with `radius`), `NeutralToneMapping`,
   `RoundedBoxGeometry`.
5. **Each piece gets its own light.** `WebGPURenderer` updates light uniforms once per node frame,
   and its frame id only advances in its own animation loop. Pieces drawn in one frame after the
   first keep the first one's spill light: in the prototype, a wait piece could glow blue and a
   finished piece stay lit. `WebGLRenderer` uploads them on every `render()`.

S0 rendered every piece and state with both renderers side by side, each in its own frame. They
differ on at most 1.96 % of a piece's pixels, and nothing shows at the product's size, so the
approved look is kept. The contact sheets are in `docs/reports/chat-steps-s0/`.

### 3.3 Loading

- `StepPiece` renders a static image (§3.5) at once, at its final size, so layout never moves.
- The engine chunk is imported with `import()` only when four things hold:
  - the steps view is on;
  - the policy allows 3D;
  - a piece is live or a finished piece is on screen;
  - the browser is idle (`requestIdleCallback`, with a 1.5 s timeout).

  The chat's first paint, its first transcript rows and the composer never wait for it.
- When the engine is ready, each mounted piece swaps its image for its canvas in the same box. A
  finished piece's 3D bitmap and its static image show the same picture, so the swap is not noticed.
- The `three` code is never in the entry chunk. `ci-checks` gets a guard on the built manifest: no
  chunk reachable from `index.html` without a dynamic import contains `three`.

### 3.4 Drawing

The prototype's principle is kept: **one** renderer on an offscreen canvas of 352 × 352 px draws one
piece at a time. Each piece is copied into its own small 2D canvas with progressive halving, so
scrolling stays the page's. There is never one WebGL context per piece (Chrome loses the oldest past
16).

What changes from the prototype:

- **Finished pieces are drawn once per (kind, state, theme, size, dpr)** into an `ImageBitmap`
  cache of at most 48 entries, then blitted. Scrolling a long transcript renders nothing in 3D.
- **Only live pieces get frames**, at **30 fps**, and **at most 4** at a time. Live pieces are the
  live step plus up to 3 in the bar. A fifth live piece shows its still, lit pose.
- **On-screen is tracked by `IntersectionObserver`**, not by `getBoundingClientRect` on every frame
  as the prototype does.
- **The loop stops** when no live piece is on screen, under `[data-motion='subtle'|'off']` or reduced
  motion (one still, lit frame is drawn), and in a hidden tab. After 60 s hidden, the engine disposes
  its context (`WEBGL_lose_context.loseContext()`), so several windows do not keep GPU memory. It
  starts again on the next live piece.
- **Context loss** (`webglcontextlost`): every piece falls back to its static image, and one restore
  is tried. The restore **rebuilds the engine**: it disposes the old renderer and builds a new
  renderer, scene, materials and PMREM (129 ms in S0). After a real GPU-process crash, three's own
  restore drew nothing (S0, §4.2). Two losses within 10 minutes keep the page static for the session.
- **A watchdog** turns the page static for the session if a single render takes longer than 250 ms,
  or if a long task over 200 ms is traced to the engine three times. It writes a console warning that
  names the reason. It does not count the engine's start (init and the first draw). That start is one
  long task of about 250 ms warm and 500 ms cold on the UHD 630, and 2.3 to 3 s on SwiftShader (S0).
- **A covered window.** On GNOME Wayland a window that another covers gets no frames, while
  `visibilityState` stays `visible` (S0). The loop idles there by itself, and the 60 s release does
  not fire, which is acceptable.

### 3.5 The static images

- `scripts/render-pieces.mjs` runs the engine in Chrome with a hardware GPU, through the e2e driver's
  CDP client. It writes `packages/ui/src/components/pieces/assets/<kind>-<state>-<theme>.webp` at
  136 × 136 px, which is twice the 68 px box. The live state is drawn as the still, lit pose.
- There are 15 pictures per theme: `understand`, `build`, `fix`, `help` and `deliver` with `live` and
  `done`; `test` with `live`, `ok` and `bad`; `wait` with `live` and `done`. That is 30 files, about
  120 KB in all. Each one is fetched only when a piece of that kind and state is shown (Vite asset
  URLs).
- **Drift guard.** The script writes `assets/manifest.json`, which records:
  - the hash of the `--piece-*` token values it read in each theme;
  - the hash of `engine.ts`.

  A unit test recomputes both from `tokens.css` and the source, and fails when the images are stale.
  Raster art with baked colour is the exception to "colour from classes" (design system §4), and the
  hash is what keeps it honest. It is recorded in the decision (§5).

### 3.6 The policy

`choosePieces(env)` is a pure function with unit tests:

| Condition | Result |
|---|---|
| `localStorage['claudio-chat-pieces']` is `static` or `3d` | that, always (e2e and support) |
| no WebGL2 context, or jsdom | static |
| `WEBGL_debug_renderer_info` names a software GL (`swiftshader`, `llvmpipe`, `softpipe`, `virgl`, `software`), the terminal's `SOFTWARE_GL` list | static |
| `navigator.hardwareConcurrency` ≤ 2 or `navigator.deviceMemory` ≤ 2 | static |
| Electron on a Wayland session | 3D, as everywhere: S0's soak passed on the owner's desktop (§5, D7). The preload's `sessionType` (T4) is not read by the policy. It stays so a regression can turn Wayland static in one line |
| `[data-motion='off']` or reduced motion | 3D allowed, but drawn still (one frame, no loop) |
| otherwise | 3D |

Phones follow the same table. A phone's live piece costs one 30 fps loop for the length of a step,
and its finished pieces are bitmaps.

In tests:

- **jsdom** always takes the static path. Unit tests assert `data-piece-mode="static"` and never
  load the engine.
- **The e2e Chrome** runs `--disable-gpu`, which has no WebGL, so every spec but
  `chat-steps-3d.spec.mjs` covers the static path.

---

## 4. The design system

- **Tokens.** These are new in `packages/ui/src/styles/tokens.css`, in both themes:

  | Token | Dark (from the prototype) | Light | What it colours |
  |---|---|---|---|
  | `--piece-body` | graphite `#434851` | `#b7bdc8` | main material |
  | `--piece-face` | `#646a75` | `#e4e7ed` | raised faces |
  | `--piece-base` | `#24272e` | `#8b92a0` | bases |
  | `--piece-glass` | `#525d74` | `#a9b2c4` | translucent shelves |
  | `--piece-inlay` | `#7b828f` | `#8a919e` | resting inlays |
  | `--piece-mark` | `#dfe4ec` | `#4a5160` | the neutral "done" tick |
  | `--piece-light` | `#5f92ff` | a darker blue picked by T2 | the work light |

  - **`--piece-fail` is `var(--bad)`** and **`--piece-wait` is `var(--warn)`**. The prototype's
    `#ec4a55` and `#ffa726` move to the status tokens, because a failure and a wait for permission
    are statuses and have to read as the same thing everywhere.
  - **No new token for light.** The environment panels, key light and fill lights are achromatic
    intensities. They are written as numbers in `engine.ts` (`new Color(1, 1, 1).multiplyScalar(n)`),
    not hex, so `design-lint` and the token guard pass without an exemption.
  - `tokens.ts` reads the values with `getComputedStyle`, as `terminal-theme.ts` does, and listens
    for `data-theme` changes to rebuild the materials.
- **`--piece-light` and `--live`.** The design system says cyan means "an agent is working now". The
  live step still says it in cyan, in its verb and its clock.
  - The light inside the piece is a **material**, not a status mark, and the owner rejected cyan on
    the timeline. Blue under a physical material reads as a work lamp. Cyan reads as neon on
    graphite.
  - The rule added to §3 is: "a piece is lit only while its step is live; the light is
    `--piece-light`; the live verb beside it is `--live`". It is **Q1** for the owner to confirm.
- **Only live things move.** One animated piece per live step and at most 3 in the bar. Finished
  pieces never move.
  - A step entering the timeline is a transition (an 8 px rise with opacity), allowed under
    `subtle`.
  - The timeline's hairline never animates its length. The prototype grows it with progress, which
    is decoration.
  - The **energy border** stays on the working composer, as the one energy surface. The live step
    gets neither the energy border nor `.live-rail`: its light already says it.
- **Easing.** `--ease-out` everywhere. The prototype's springy curves become the token, since the
  owner asked for no overshoot. The engine's own smoothing is exponential, so it never overshoots.
- **Motion levels.** These are §3.4's stops, checked by `motion.spec.mjs` (§2).
- **Phone.** The timeline's gutter is 60 px and the piece box 62 px, as in the prototype's phone
  mode. The step's trigger is at least 44 px high. Titles cut with an ellipsis and keep their full
  text in a `title` (invariant I3). The bar is the existing 44 px bar and `Sheet`. The Activity list
  is in the inspector's phone `Sheet`.
- **Type and voice.** Titles are `--fs-body` with `--fw-strong` for the live step only, and
  `--fg-2` once finished. The prototype dims finished titles by colour, not weight, and so does the
  product, because weight never changes on state. Facts and the clock are `--fs-small` and
  `tabular-nums`. Mono is used only on the literal target.
- **Contrast.** Text is held by the tokens, as everywhere. The pieces are `aria-hidden`
  illustrations and carry no text. A failure always says so in words: "A check failed", or
  "N calls failed".
- **Accessibility.**
  - Every canvas and image is `aria-hidden` and has no `alt`.
  - The title, facts and clock are the step trigger's accessible name.
  - The live step announces its title once when it starts, through one polite `role="status"` per
    page, never every call (the strip's 5 s rule).
  - Steps and the turn fold are real `<button>`s: Tab reaches them, and Enter and Space toggle them.
  - Focus is visible. Label in Name holds.
- **Documents and references.**
  - `docs/design-system.md` gets a section, "Steps on a timeline", next to "Tool rows and live
    branches", plus the §1 token rows and the §3 rule above.
  - `claudio-ds.css` gets the classes of §2.
  - `docs/design-system/reference/` gets these screens: `DesktopChatPasos`,
    `DesktopChatPasosAbierto`, `DesktopChatPasosHecho`, `MobileChatPasos` and
    `MobileChatPasosBarra`. They come from a new `reference/tools/steps.py`, with dark and light
    screenshots taken on a machine with a GPU. The prototype in `previews/chat-steps/` stays as the
    source.

---

## 5. The setting, and the decision about WebGL

### 5.1 The setting

- It is a row in **Settings → General → Appearance**, under Motion. Its title is "Agent's work", and
  its control is a segmented choice, **Steps** or **List**, with the default Steps ("Trabajo del
  agente": "Pasos" / "Lista").
- The hint states the consequence: "Steps draws each step as a small piece on a timeline; List shows
  every tool call as a row."
- It is stored per browser in `localStorage['claudio-chat-view']`, stamped before the first paint,
  and read with `useSyncExternalStore`. This is the same mechanism as `lib/motion.ts`. Like theme and
  motion, it is a person's view of their screen, not a property of their account.
- The module is `packages/chat-ui/src/lib/chat-view.ts`. The settings search registers it as
  `appearance.chatView`, with the same reset to default as its neighbours.
- The renderer override (`claudio-chat-pieces`) is not a setting. It is a support and test flag, like
  the terminal's `claudio-terminal-renderer`. A person with a bad GPU is protected by the policy and
  the watchdog, and can always pick List.

### 5.2 Decision: WebGL for the step pieces, as a narrow exception

**Context.** On 2026-11-08 the owner chose no WebGL for Claudio's graphs and charts. The task graph
became React Flow with dagre, the documents graph a hybrid of Canvas2D and DOM, and the charts uPlot.
That choice is in the session memory and was never written to `docs/`. It came from a benchmark:

- SVG was the fastest for DAGs of 10 to 300 nodes;
- sigma ran at about 0.6 FPS on software GL;
- no library recovered from a lost context;
- the e2e Chrome has no GPU.

The terminal (`docs/plans/terminal.md`) keeps WebGL off on Linux, because under Wayland xterm's
WebGL addon wedged input.

**Why this case is different:**

1. **What is drawn.** The pieces are illustrations with physical materials. No SVG or 2D drawing gives
   the clearcoat, shadow and lighting the owner approved. The graphs were data with a fast DOM
   equivalent.
2. **Recovery is ours.** We own the single context, and every piece has a static picture that looks
   the same. A lost context shows that picture, not a blank. A graph library could not do this.
3. **Software GL never runs it.** The policy sends software GL to the static images. The graphs'
   0.6 FPS case cannot happen.
4. **The cost is small and bounded.** A 3D render happens only for a live piece, at most 4 at 30 fps,
   and finished pieces are bitmaps. The terminal drew a whole screen of glyphs on every write.
5. **The canvas is not in the page.** The WebGL canvas is offscreen and never composited or focused.
   The terminal's WebGL canvas was the input surface. Whether this is enough under Wayland in
   Electron was an empirical question. **S0 answered it** with a 10-minute soak on the owner's
   desktop, in Electron and Chrome. A live piece at 30 fps left key latency, frame stalls and the GPU
   process as they were without it, so Electron on Wayland animates (Q3 needed no fallback).
6. **Tests.** The e2e suite covers the static path everywhere. One spec covers the 3D path under
   SwiftShader.

**The rule recorded** (T8 writes it as `docs/decisions/webgl-for-step-pieces.md`, and adds the graphs
choice of 2026-11-08 to it so the two read as one policy):

- WebGL stays out of data views: graphs, charts, tables, and the terminal on Linux.
- WebGL is allowed for an illustration only when all of these hold:
  - there is one shared context per document;
  - a committed static picture exists for every state;
  - it renders on demand, only while something is live;
  - software GL is excluded;
  - the illustration is `aria-hidden`;
  - it is lazy and outside the entry chunk;
  - a setting or the policy can turn it off.
- WebGPU is not used until it is enabled by default on Linux Chrome for the common GPUs and in
  Electron without switches.

---

## 6. Performance budgets

| What | Budget | How it is measured |
|---|---|---|
| Engine chunk (`three` plus pieces) | ≤ 158 KB gzip, lazy (S0: 143.7 KB plus 10 %) | the `vite build` manifest, read by the perf script |
| Entry and chat chunks | ≤ +3 KB gzip against `main` (the steps model and the view) | the same manifest, before and after |
| Static images | ≤ 130 KB in all, each fetched on use | the `assets/` size, checked by the token-hash test |
| Chat first paint | no change beyond noise (±5 %) against List view | the perf script: a cold load of a 500-entry chat, 5 runs, median |
| Engine ready | ≤ 300 ms from chunk loaded to the first piece drawn with a warm shader cache, ≤ 600 ms cold, on this PC (S0: about 250 and 500 ms). It is one long task, run when the browser is idle | `performance.mark` in the engine |
| Main-thread cost while live | ≤ 2 ms per frame per live piece (S0: 0.4 ms p50, 1.9 ms worst), no long task > 50 ms after the engine's start | `PerformanceObserver('longtask')` and the engine's own timings, during a 60 s live turn |
| GPU time while live | ≤ 4 ms p50 per frame per live piece on this PC's UHD 630 (S0: 1.9 to 4.0 ms) | `EXT_disjoint_timer_query_webgl2` around each draw, in the perf script |
| Idle | 0 frames and 0 renders when nothing is live | a counter the engine exposes to the perf script |
| GPU memory | one context per document. Render target, shadow map and PMREM ≤ 32 MB | `WEBGL_debug` and the Chrome task manager, by hand, recorded once |
| JS heap | ≤ +20 MB after scrolling a 2 000-entry, 300-step chat end to end twice | `performance.memory` in the perf script |
| Long transcript scroll | no long task > 50 ms while scrolling the same chat; no 3D render during the scroll | the longtask observer, plus the render counter |
| Many chats open | 5 chat tabs or windows: one context each, and contexts of tabs hidden > 60 s released | the perf script opens 5 tabs and reads each engine's state |

`e2e/perf/chat-steps-perf.mjs` is run by hand and in a non-gating CI job, like
`terminal-perf.mjs`. It writes `docs/reports/chat-steps-perf.md` with the machine, the GPU, the
versions and the date. Its budgets live in `e2e/perf/chat-steps-budgets.json`. T7 replaces the
first-guess numbers with measured values plus 50 % headroom, and the job fails only on a regression
beyond them.

---

## 7. Risks and prior art

### 7.1 How others show an agent's steps (checked 2026-12-22)

| Product | What it does | What we take |
|---|---|---|
| Cursor (agent window) | It folds reads, searches and fetches into one deterministic row, "Explored N tools", and finished work under "Worked for …". It has three densities. Users complained when details were hidden ("not being able to see what the agent is doing is making me nervous") | Deterministic titles, the fold of finished work, and the List setting as the escape |
| Claude Code CLI and desktop | Count-only lines ("Read 3 files") since about 2.1.20, which drew strong objections when file names disappeared. An open report says the desktop folds the prose written between tool calls | The single target is named in the title. Substantive prose is never folded (§1.4) |
| Qwen Code (Alibaba) | A fast model writes a 30-character past-tense label per tool batch, at about $0.001 and 1 s per batch | Rejected: no extra model call, no cost, no latency, nothing to translate |
| Kimi Code CLI | Folds consecutive calls and thinking into summary lines | Same as ours |
| GitHub Copilot coding agent | Session log with similar calls grouped, diffs one click away, subagents as collapsible entries with a live summary and elapsed time, raw Actions logs as the last layer | Subagents in the bar with their live line and clock, and raw commands one layer down (Activity) |
| Devin | One Progress timeline. Each update opens onto the exact shell commands. Earlier steps can be scrubbed | The raw layer behind each step. Scrubbing is left out (§9) |
| Perplexity Pro Search | The plan shown step by step, each step expandable to its queries | The expand-to-detail model |
| ChatGPT agent (now ChatGPT Work) | On-screen narration of what it does, with an inset of steps and screenshots | The live sub-line, and media inside the step |
| Manus | "Manus's computer" side panel, a visible to-do list, step replay | The Activity panel as the computer's log |
| Mistral Le Chat (Deep Research, Work mode) | An editable plan before it starts, then progress with the tool calls and intermediate outputs | Left out: Claude Code owns its plan |
| assistant-ui and Vercel AI Elements (how v0-style apps are built), Stream | Reasoning and tool calls in one accordion, collapsed by default. "Thought for 12 s". A title, outcome and duration per tool | The title, facts and clock line |
| Replit Agent, Doubao, DeepSeek, GigaChat, Alice, Windsurf | No primary source on how their UI groups steps was found. Replit moved to checkpoints with rollback | — |

**No product found draws a 3D or illustrated piece per step.** That is the novelty, and the risk: it
has to read as information (kind and state at a glance), never as ornament. That is why §1.2 keeps to
seven kinds and why a piece's light only ever means "live".

### 7.2 GPUIX, considered and not used (owner's request, 2026-12-22)

[GPUIX](https://gpuix.dev/) ([source](https://github.com/remorses/gpuix)) is a React renderer for
Zed's GPUI. It paints a whole native desktop app through Metal, DirectX or Vulkan ("No Electron. No
web view."). It is Apache-2.0, has about 3.1k stars, and is pre-1.0 ("Breaking changes can land
before v1").

**Decision: not used for this version.** The reasons:

- **It cannot draw the pieces.** It is 2D UI only: there are no meshes, materials, lights or
  shadows, `canvas` is "planned", and `motion.div` animates only width, height, position, opacity
  and border radius. The approved pieces need physical materials and lighting.
- **It does not fit the stack.** In a browser it needs a Wasm build of about 19 MB, nightly Rust and
  COOP/COEP isolation, and it has no AccessKit, so the web UI and the PWA would lose screen readers.
  Electron is not supported.
- **The scope is the whole app.** Adopting it means replacing the entire web UI (`apps/web`,
  `packages/ui`, `packages/chat-ui`), not adding a chat feature.

Its native approach is the question of the earlier GPUI / leave-Electron study (2026-11-13). That
study measured memory (PSS) and checked GPUI's status, and was delivered in a chat with no document
in `docs/`. GPUIX belongs to that question, which stays open with the owner, not to this plan.
Nothing here depends on Electron in a way that would make that move harder: the engine is plain
WebGL2 in a lazy web chunk, with static pictures behind it.

### 7.3 Rendering risks

| Risk | What holds it |
|---|---|
| Too many contexts: Chrome loses the oldest past 16 per renderer process (8 on Android) | One context per document, released after 60 s hidden |
| No WebGL at all: Chrome 139+ removed the automatic SwiftShader fallback on Linux, and context creation fails | The static path is the default until the engine proves it can run. The policy reads the failure as "static" |
| Software GL (llvmpipe, SwiftShader, virgl) | Excluded by the policy, as in the terminal. S0: Chrome 159 gives Mesa's llvmpipe no context, and SwiftShader always names itself |
| Wayland in Electron: frozen frames in fullscreen (KDE), system freezes on AMD, NVIDIA GPU-process crashes, hangs on GNOME launch (Electron #37531, #38430), and the terminal's wedged input | Offscreen canvas only. S0's 10-minute soak on the owner's GNOME Wayland desktop found no effect on input, frames or the GPU process. The watchdog turns the page static, and `sessionType` can turn Wayland static in one line |
| WebGPU behind flags on Linux and in Electron | Not used (D3) |
| `WebGPURenderer` first frame slower in fallback (S0: 746 against 534 ms) | Not used (D3) |
| Readback cost of `drawImage` from a WebGL canvas (15–30 ms per frame in Firefox on large canvases, worse on a software path) | A small 352 px target. Only live pieces read back, at 30 fps, at most 4. Software GL is excluded. Firefox is not a target, though it gets the same policy |
| Power drawn by a continuous `requestAnimationFrame` | On-demand loop, only while a piece is live and visible, at 30 fps, stopped hidden. `powerPreference: 'low-power'` |
| GPU blocklists | Chrome's blocklist ends in "no WebGL2" or a software renderer, and both are static |
| Static images out of date with the tokens or the engine | The manifest hash test (§3.5) |
| The look drifts from the approved prototype in the port | S0's side-by-side and T2's reference screenshots, which the owner sees in `/ui-review` |
| Folded turns hide something a person needed | The answer and long prose never fold. Failed and interrupted turns stay open. Search opens folds. The List setting is there |
| Classification is wrong for a tool nobody listed | Unknown tools default to `understand` or `build` by verb, never to `test` or `deliver`. Titles name the tool's target, so a wrong kind still says what happened |

### 7.4 Sources

Checked 2026-12-22:

- **Cursor:** [hidden tool details](https://forum.cursor.com/t/new-version-hides-agent-tool-call-details-in-defiance-of-setting/165292),
  [changelog 3.4](https://www.cursor.com/changelog/3-4)
- **Claude Code:** [collapsed reads](https://claudeissues.com/issue/22458-collapsed-read-search-summaries-no-longer-show-file-names-or-patterns),
  [prose folded on the desktop](https://claudeissues.com/issue/90425-desktop-app-collapses-assistant-text-written-between-tool-calls-substantive-answ)
- **Qwen Code:** [tool-use summaries](https://qwenlm.github.io/qwen-code-docs/en/users/features/tool-use-summaries/)
- **Kimi CLI:** [changelog](https://raw.githubusercontent.com/MoonshotAI/kimi-cli/main/CHANGELOG.md)
- **GitHub Copilot:** [session logs](https://docs.github.com/en/copilot/using-github-copilot/coding-agent/using-the-copilot-coding-agent-logs),
  [the Agents tab](https://github.blog/changelog/2026-01-26-introducing-the-agents-tab-in-your-repository)
- **Devin:** [session tools](https://docs.devin.ai/work-with-devin/devin-session-tools)
- **Perplexity:** [Pro Search](https://langchain.com/breakoutagents/perplexity)
- **OpenAI:** [ChatGPT agent](https://openai.com/index/introducing-chatgpt-agent/)
- **Manus:** [MIT AI Agent Index](https://aiagentindex.mit.edu/2025/manus)
- **Mistral Le Chat:** [Deep Research](https://help.mistral.ai/en/articles/365990-what-is-deep-research-and-how-do-i-use-it-in-le-chat),
  [Work mode](https://docs.mistral.ai/le-chat/conversation/work-mode)
- **UI kits:** [assistant-ui chain of thought](https://www.assistant-ui.com/docs/guides/chain-of-thought)
- **GPUIX:** [gpuix.dev](https://gpuix.dev/)
- **WebGL contexts and SwiftShader:** [the context limit](https://groups.google.com/a/chromium.org/g/graphics-dev/c/fmNedEEAYpA),
  [the SwiftShader fallback removed](https://groups.google.com/a/chromium.org/g/blink-dev/c/yhFguWS_3pM)
- **WebGPU on Linux:** [Chrome 144](https://developer.chrome.com/blog/new-in-webgpu-144),
  [Chrome 147–148](https://developer.chrome.com/blog/new-in-webgpu-147-148.md)
- **three.js:** [the `WebGPURenderer` first frame](https://discourse.threejs.org/t/webgpurenderer-2x-slower-cpu-and-5-10x-slower-first-frame-than-webglrenderer-on-many-mesh-scenes-r183-same-on-both-backends/91904),
  [rendering on demand](https://threejs.org/manual/en/rendering-on-demand.html)
- **Electron on Wayland:** [hang on GNOME](https://forums.developer.nvidia.com/t/chromium-electron-applications-hang-on-launch-on-gnome-wayland/276978),
  [frames stop in fullscreen (KDE)](https://bugs.kde.org/show_bug.cgi?id=499426)
- **Readback:** [`transferToImageBitmap` in Firefox](https://bugzilla.mozilla.org/show_bug.cgi?id=1864882)

---

## 8. The work, for a Claudio orchestration

One orchestration, **`chat-3d-steps`**, on a branch from current `main`, opened as one pull request.
T1 runs on PC-Rati, in parallel with S0, and is merged into the branch before T5. Everything that
needs a GPU or the owner's Wayland desktop runs on this PC.

### 8.1 Tasks

Paths are owned by exactly one task. The shared catalogs are each owned by one task: `chat-ui`
locales by T5, `apps/web/src/i18n/**` by T6, `pnpm-lock.yaml` by T3, `tokens.css` by T2 and
`docs/status.md` by T8.

| Id | Task | Depends on | Owns | Machine · model |
|---|---|---|---|---|
| **S0** | **Spike, no product code.** Port `pieces.js` to TypeScript on `three`'s `WebGLRenderer` in a scratch page. Render every kind and state with `WebGPURenderer` and `WebGLRenderer` side by side, as PNGs, and record a pixel diff. Measure the chunk size of both builds, the first frame and the ms per frame. Run a **10-minute soak in the Electron app on the owner's Wayland session**: a live piece animating while typing in the composer, scrolling and switching windows. Record input latency, frame stalls and GPU-process restarts. Repeat in Chrome on the same desktop. Check that software GL gets no context or a software renderer string. Record context loss and restore. Write the findings into `docs/reports/chat-steps-s0.md`. A finding that contradicts this plan becomes a correction here first | — | `docs/reports/chat-steps-s0.md`, scratch files under `/tmp` | this PC · opus |
| **T1** | **The steps model.** Write `turn-steps.ts` covering §1.2 to §1.6: kinds and lexicons, grouping, turns, narration, fold rules, outcome titles as structured data (keys and counts, not strings), the bar's kind from an activity, the commands list of a turn, and `stepRows` with row reuse. Tests use the fake CLI's recordings and the core fixtures (read only) | — | `packages/chat-ui/src/lib/turn-steps.ts`, `packages/chat-ui/test/turn-steps.test.ts`, `packages/chat-ui/test/fixtures/turn-steps/**` | PC-Rati · opus |
| **T2** | **Tokens and the design system.** Add the `--piece-*` tokens in both themes, with `--piece-light`'s light-theme value. Add the §4 rows and rule to `design-system.md` and the classes to `claudio-ds.css`. Write `reference/tools/steps.py` with the five reference screens and their dark and light screenshots (with a GPU). Add a README in `previews/chat-steps/` that says what the template needs to run | S0 | `packages/ui/src/styles/tokens.css`, `packages/ui/test/piece-tokens.test.ts`, `docs/design-system.md`, `docs/design-system/claudio-ds.css`, `docs/design-system/reference/**` (new files and `index.html`), `docs/design-system/previews/chat-steps/**` | this PC · sonnet |
| **T3** | **The engine.** Write `components/pieces/**` (engine, scheduler, policy, tokens reader, `StepPiece`), the `three` dependency and the package export, `scripts/render-pieces.mjs`, the 30 WebP files and the manifest, the `ci-checks` guard that keeps `three` out of the entry, and the unit tests: policy table, token reader, manifest hash, and jsdom static path | S0, T2 | `packages/ui/src/components/pieces/**`, `packages/ui/package.json`, `pnpm-lock.yaml`, `packages/ui/test/pieces-*.test.ts(x)`, `scripts/render-pieces.mjs`, `scripts/ci-checks.mjs` (the one guard) | this PC · opus |
| **T4** | **The desktop's session type.** The preload exposes `sessionType` (`wayland` or `x11`, from `XDG_SESSION_TYPE` and the ozone platform, which `app.commandLine.getSwitchValue('ozone-platform')` reads even without a switch), with a test. Since S0 the policy does not read it; it is the one-line switch should Wayland regress | — | `apps/desktop/src/preload.ts`, `apps/desktop/test/preload-session.test.ts` | PC-Rati · haiku |
| **T5** | **The steps view.** In `Transcript.tsx`: the `view` and `waiting` props, `stepRows` in place of `transcriptRows` for the steps view, focus that opens a fold, and `StepView` kept for List. Add `components/StepsView.tsx` (step row, turn fold, narration line, live sub-line) and the bar's pieces in `LiveBranches.tsx`. Write `lib/chat-view.ts` (the preference store), the styles, the en/es `chat.json` strings for steps, and the component tests | T1, T3 | `packages/chat-ui/src/components/Transcript.tsx`, `packages/chat-ui/src/components/StepsView.tsx`, `packages/chat-ui/src/components/LiveBranches.tsx`, `packages/chat-ui/src/lib/chat-view.ts`, `packages/chat-ui/src/styles/transcript.css`, `packages/chat-ui/src/styles/chat.css`, `packages/chat-ui/src/locales/{en,es}/chat.json`, `packages/chat-ui/package.json` (exports only), `packages/chat-ui/test/steps-view.test.ts`, `packages/chat-ui/test/chat-view.test.ts` | this PC · opus |
| **T6** | **The app.** In `ChatView.tsx`: the setting and the `waiting` set from the permissions query. Also `DeviceCopyChat.tsx` and `DetailPanel.tsx` (they pass the view). Add the Appearance row and its search entry, and the Activity tab's "This turn's commands" section. Add the en/es web strings and the `GLOSSARY.md` lines ("paso", "Trabajo del agente"), and the web tests | T5, T4 | `apps/web/src/pages/ChatView.tsx`, `apps/web/src/pages/DeviceCopyChat.tsx`, `apps/web/src/components/DetailPanel.tsx`, `apps/web/src/pages/config/AppearanceTab.tsx`, the settings search registry file, `apps/web/src/pages/chat/Inspector.tsx`, `apps/web/src/components/observe/Activity.tsx`, `apps/web/src/i18n/**`, `apps/web/test/chat-steps-*.test.tsx` | PC-Rati · sonnet |
| **T7** | **e2e and performance.** Add the driver's `gl: 'swiftshader'` option and the `openTurns` helper. Write the two new specs, change the specs of §2, and add the chat cases to `a11y-core` and `motion`. Write the perf script, its budgets and its report | T6 | `e2e/driver.mjs` (the option only), `e2e/ui/turns.mjs` (new), `e2e/specs/chat-steps*.spec.mjs`, the specs listed in §2, `e2e/perf/chat-steps-perf.mjs`, `e2e/perf/chat-steps-budgets.json`, `docs/reports/chat-steps-perf.md` | this PC for the 3D spec and perf, the rest on PC-Rati · sonnet |
| **T8** | **Docs.** Write the feature doc `docs/chat-steps.md`, a section and link in `docs/chat-tool-rows-and-branches.md`, the decision `docs/decisions/webgl-for-step-pieces.md` (§5.2, with the 2026-11-08 graphs choice in it), the Appearance row in `docs/settings.md`, `docs/status.md`, and this plan's Outcome | T7 | those files | PC-Rati · sonnet |

Order:

1. S0, T1 and T4 in parallel.
2. T2.
3. T3.
4. T5. T1 must be merged into the branch first.
5. T6.
6. T7.
7. T8.
8. The integrator's checks.

### 8.2 Acceptance criteria, for QA

- **S0**
  - The report holds, for each kind and state, both renderers' PNGs and the pixel difference.
  - It records the chunk sizes, first frame and ms per frame on both renderers.
  - It records the soak's input latency (p50, p95, worst) with and without a live piece, frame
    stalls and GPU-process restarts, in Electron and in Chrome on Wayland.
  - Each number comes with the command that produced it.
  - Its verdict on Wayland is one of "allow" or "static", with the reason.
- **T1**
  - Unit tests cover every row of §1.2 and §1.6.
  - The prefix property (§1.3) holds over every recording in the fixtures.
  - The same input gives deep-equal output, and unchanged rows are returned by identity.
  - The module imports no React and no i18n.
- **T2**
  - Every `--piece-*` token exists in dark, in light and in the `prefers-color-scheme` block.
  - The token guard and `design-voice` tests pass.
  - The five reference screens exist with dark and light screenshots.
  - `design-system.md` has the section, the token rows and the §3 rule.
- **T3**
  - In jsdom, `StepPiece` renders an `<img aria-hidden>` with `data-piece-mode="static"` and loads no
    `three`.
  - The policy table of §3.6 is a test.
  - The manifest test fails when a `--piece-*` value or `engine.ts` changes without re-rendering.
  - `ci-checks` fails if `three` reaches the entry.
  - There is no hex literal in `pieces/**`.
  - Exactly one `WebGLRenderingContext` exists per document, asserted in the 3D spec.
- **T4**
  - The preload test sets `XDG_SESSION_TYPE` to `wayland` and to `x11` and reads both back.
- **T5**
  - In List view, the DOM of a step is byte-for-byte today's (a snapshot of `StepView`).
  - In steps view, a step has `.msg-step[data-step-kind][data-step-state]`, a trigger with title,
    facts and clock, and opens onto the same `.call-row`s.
  - A finished turn renders one `.turn-fold`, and opening it restores the steps.
  - `focus` into a folded turn opens it.
  - Every string is in en and es.
  - `design-lint` passes.
- **T6**
  - The Appearance row switches the view live, survives a reload and resets to Steps.
  - The settings search finds it.
  - The Activity tab lists the current turn's calls, exact and in mono, under their steps' titles.
  - A pending permission shows the `wait` state on the live step.
- **T7**
  - Every spec of §2 passes on the static path.
  - `chat-steps-3d.spec.mjs` passes under SwiftShader, including the motion stops and context loss.
  - The perf report exists with measured numbers, and the budgets file holds them plus headroom.
- **T8**
  - The docs exist with front matter and Related links.
  - The decision states the rule of §5.2.
  - `docs/status.md` names the feature.
  - The Outcome lists what differed from this plan.

### 8.3 Checks

- **Each task:** before each commit, `verify` with no gate list (lint and typecheck). Before handing
  over, the unit gate of its package: `test-web` for `packages/ui`, `packages/chat-ui` and
  `apps/web`; `test-others` for `apps/desktop`; `ci-checks` for T3's guard. T7 runs its specs with
  `verify`, `gates: ["e2e"]` and the spec prefixes in `extra_args`.
- **The integrator:**
  - all pre-push gates on the final tree, then the **whole e2e suite once** (`gates: ["e2e"]`, no
    `extra_args`);
  - `/ui-review` of the chat page: desktop and phone, dark and light, motion `full`, `subtle` and
    `off`, steps view and List, a live turn, a finished turn and a failed turn;
  - the perf script on this PC;
  - the owner looks at the result on the desktop app before the merge.
- **Commits and the pull request** follow Conventional Commits, in English, with no co-author line
  and no mention of a generation tool. The pull request is squash-merged.

---

## 9. Left out of this first version

- Branch cards (`BranchCard`) and agent message cards redrawn as pieces. They keep today's look under
  their step.
- Pieces anywhere other than the chat and its bar: the board, orchestrations, Home.
- A per-step summary paragraph. The prototype's detail lines were written by hand, and a
  deterministic version would need a model call, which §1 rules out. An opened step shows its
  narration line and its tool rows.
- An evidence strip (thumbnails, a file chip) on the step's own line. Media stays inside the tool
  rows and the viewer.
- Scrubbing or replaying a turn step by step (Devin), and editing a plan before it runs (Le Chat).
- The WebGPU backend, and pieces drawn in a worker on an `OffscreenCanvas`.
- Per-MCP-server or per-skill pieces, custom pieces, and any sound.
- A density setting beyond Steps and List (Cursor's three).
- Persisting which turns a person opened.

## 10. The owner's answers (2026-12-22)

- **Q1. The work light:** the prototype's blue (`--piece-light`); cyan `--live` stays on the live verb.
- **Q2. When a finished turn folds:** at once when it ends; failed or interrupted turns never fold.
- **Q3. If the Wayland soak fails:** ship with the static pictures on Wayland Electron, and keep that
  case as the first follow-up.

## Definition of done

1. Everything in §8.2 holds on `main`, checked against the running app and the desktop app, not only
   the tests.
2. The steps view is the default on a new install. List renders today's transcript unchanged.
3. The budgets of §6 hold, as measured in `docs/reports/chat-steps-perf.md`.
4. The whole e2e suite is green on the pull request, and `/ui-review` has no blocking finding.
5. The docs of T8 are merged and added to the knowledge base, and this plan's Outcome is written.
6. Nothing is left open: no branch or worktree of this plan is left, and `main`'s CI is green after
   the merge.

## Outcome

- 2026-12-22: plan written, and the owner answered §10. The prototype's sources were committed under
  `docs/design-system/previews/chat-steps/`.
- 2026-12-22: S0 ran ([reports/chat-steps-s0.md](../reports/chat-steps-s0.md)). `WebGLRenderer` is
  confirmed, and Wayland Electron animates. Corrected from its numbers:
  - D3, D7, D8 and §3.2: the measured first frame, chunk and backend, PCF shadows, and the WebGPU
    build's shared light;
  - §3.4: a restore rebuilds the engine, the watchdog skips the engine's start, and a covered window
    idles;
  - §3.6, §5.2 and T4: Wayland Electron is 3D;
  - §6: the chunk, engine-ready and GPU-time budgets;
  - the 3D spec's expectations on SwiftShader, and §7.3.
- 2026-12-22: Wave B built (T2, T3, T5, T6, T7, T8). The feature is in
  [chat-steps.md](../chat-steps.md), the rule in
  [decisions/webgl-for-step-pieces.md](../decisions/webgl-for-step-pieces.md), and the numbers in
  [reports/chat-steps-perf.md](../reports/chat-steps-perf.md). What each task did:
  - **T2** added the `--piece-*` tokens in both themes, the "Steps on a timeline" section and rule in
    `design-system.md`, the classes in `claudio-ds.css`, the reference screens and the prototype's
    README.
  - **T3** wrote the engine, the policy, the token reader and `StepPiece` in `packages/ui`, the 30 static
    WebPs and manifest, `scripts/render-pieces.mjs` and the `ci-checks` guard that keeps `three` out of
    the entry.
  - **T5** wrote the steps view, the fold, narration, the bar's pieces and `chat-view.ts`, with the en/es
    strings.
  - **T6** wired the app: the setting and its search entry, the `waiting` set, `DeviceCopyChat`,
    `DetailPanel` and "This turn's commands" in the Activity tab.
  - **T7** wrote `chat-steps` and `chat-steps-3d`, `openTurns`, the a11y and motion cases, the perf
    script, its budgets and its report.
  - **T8** wrote the feature doc, the decision, the settings row and the status entry.
- **What differed from the plan:**
  - Entry chunks grew 3.1 KB gzip against the 3 KB budget, and a cold engine start swings between 433
    and 915 ms against 600. The budgets file holds measured values plus headroom (4.7 KB, 915 ms); GPU
    p50 is 2.2 to 3.7 ms against 4 depending on load, with 5.5 allowed.
  - Hidden-tab release after 60 s and GPU memory were not measured; the live run was 60 s.
  - T7 added `GL_FLAGS.hardware` to the driver, beyond `swiftshader`, for the perf script.
  - T7 changed `ChatView.tsx` (T6's file): a chat held by a permission prompt is not busy, so the live
    step read "interrupted" instead of "waiting". `stepCurrent` now also counts pending permissions.
  - The size baseline is a build of `f58a3a75`, because `main` differs from the branch by more than
    this feature.
  - The List switch was tested through the Settings page, not live on a chat page.
  - `chat-scheduled` and `evals` read no steps, so they were left alone.
  - `e2e-runner` passes only with `TMPDIR=/var/tmp`: with the default temp path Chrome aborts on
    "Socket path too long".
  - The whole e2e suite has not been run on the branch; the integrator runs it once.
- 2026-12-22: the owner tried the steps view on a real chat, a TDD turn that wrote its test and its
  code through shell here-documents. It read "Ha ejecutado 2 comandos", and the fold read "Ha
  consultado 1 fuente · 4 pasos, 12 s". Two fixes followed, and the transcript is now a fixture
  (`packages/chat-ui/test/fixtures/turn-steps/shell-writes-tdd.json`):
  - **Shell writes** (§1.2): what a command writes is parsed from its text and counted as files.
    Version, help and dry-run commands read.
  - **The fold title** (§1.4): it follows a precedence of achievement, with created against changed
    files and "· checks pass".
  - **What differed:** a command that writes and runs a check stays one `test` step, by its main
    effect, and its title names the files first. That made the trial three steps, not four: the
    reading calls now join the skill's step.

## Related

[[chat-tool-rows-and-branches.md]] · [[plans/tool-rows-and-live-branches.md]] ·
[[plans/chat-experience.md]] · [[plans/terminal.md]] · [[terminal.md]] · [[design-system.md]] ·
[[phone-layout.md]] · [[transcript-listing.md]] · [[chats-across-devices.md]] · [[settings.md]] ·
[[decisions/webgl-for-step-pieces.md]] · [[reports/chat-steps-s0.md]] · [[chat-steps.md]] · [[status.md]]
