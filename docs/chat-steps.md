---
created_at: 2026-12-22T15:00:00Z
updated_at: 2026-12-22T18:00:00Z
tags:
    - chat
    - transcript
    - tool-calls
    - design-system
    - webgl
    - claudio
---
# The agent's work as steps on a timeline

A chat turn shows what the agent did as **steps** on a vertical timeline, not as a list of tool-call
groups. Each step is a small piece beside a one-line title: "Reading `CHANGELOG.md`" while it runs,
"Read 9 files and 2 images · 1 min 40 s" once it is done. Only the live piece is lit and moves
("light means work"); finished pieces are matte graphite, and a failure keeps its red. A finished turn
folds into one line ("Changed 3 files · 7 steps, 7 min") that opens again. The plan, with the owner's
answers, is [plans/chat-3d-steps.md](plans/chat-3d-steps.md); this is the feature as built. The rules
of the screens are in [design-system.md](design-system.md#steps-on-a-timeline).

Nothing here changes what the API serves: steps are derived on the client from the entries the page
already holds, by a deterministic rule. There is no model call and no change in
`packages/shared/src/types.ts`.

## What a reader sees

- **Steps.** Seven kinds, each with its own piece: `understand`, `build`, `fix`, `test`, `help`,
  `wait`, `deliver`. A call joins the current step when it has the same kind (reading while building
  joins the build; `wait` never joins). A step on screen never splits or changes kind later: only the
  last one grows.
- **Titles.** One target is named in mono ("Ran `pnpm test`"); several are counted by noun ("Ran 4
  commands"). Facts follow: the duration, and "N calls failed" in the bad colour. The live step has a
  sub-line with the current call and a clock in the right column. Every word is in the locale files.
- **Narration.** Short prose between two steps (280 characters, one paragraph, no list, code, table or
  heading) is drawn as a muted line before the next step. Anything longer stays a normal message. The
  last prose of a turn is its answer and is never folded.
- **The fold.** A finished turn folds at once into `.turn-fold`: its last piece, an outcome title and
  "N steps, duration". The outcome is chosen by the first rule that applies: a failing check, files
  changed, a delivery, delegated agents, or "Looked into it". Failed and interrupted turns, turns with
  a guard block and turns whose start is on a page not read yet stay open. Search and `focus` into a
  folded turn open it first. The fold state is in memory only. A step that sent a message to another
  agent (`SendMessage`, the mesh's `mesh_send`) stays on screen in a folded turn, its card under it:
  like the answer, words written to someone are never folded away. A turn with nothing else to fold
  has no fold line.
- **Opening a step** shows today's tool rows unchanged: `CallRow`, `ToolBody`, diffs, media, cards.
- **Waiting.** A live step whose call has a pending permission prompt shows the `wait` piece in the
  warn colour and the title "Waiting for your permission". The prompt stays pinned under the
  transcript.
- **The bar above the composer** keeps its model and classes. The braille spinner of its folded form
  and the lead of each row of the opened list are now the piece of the branch, classified by its
  activity or command.
- **The Activity tab** of the inspector has a section, "This turn's commands": every call of the
  current turn under its step's title, with the exact command in mono, its outcome word and its time.

## The setting

Settings → General → Appearance → "Agent's work": **Steps** (the default) or **List**. List renders
today's transcript, from today's code. The choice is kept per browser in
`localStorage['claudio-chat-view']`, like theme and motion. See [settings.md](settings.md).

## How it is built

- `packages/chat-ui/src/lib/turn-steps.ts` is the pure model: kinds and their lexicons, grouping,
  turns, narration, fold rules, outcome titles as keys and counts, the bar's kind and the commands
  list. `stepRows` reuses unchanged rows by identity. A property test holds that the steps of any
  prefix of a transcript equal those of the whole, except for the last step.
- `packages/chat-ui` draws it (`StepsView.tsx`, `LiveBranches.tsx`, `Transcript.tsx`); `chat-view.ts`
  is the preference store; `apps/web` passes the view, the pending permissions (`waiting`) and the
  Activity section.
- The engine is `packages/ui/src/components/pieces/`: three's `WebGLRenderer` in a lazy chunk, one
  shared offscreen context per document, one piece drawn at a time and copied into its own 2D canvas.
  Finished pieces are drawn once into a bitmap cache; only live pieces get frames, at 30 fps and at
  most 4 at a time. The loop stops when nothing live is on screen, under reduced motion and in a
  hidden tab (the context is released after 60 s hidden). Context loss rebuilds the engine, and a
  watchdog turns the page static after a slow render.
- **Static pictures.** Every piece and state has a committed WebP in `pieces/assets/`, rendered by
  `scripts/render-pieces.mjs`. They show until the engine loads and wherever the policy says no 3D. A
  manifest hash of the `--piece-*` token values and of `engine.ts` fails a test when they go stale.
- **Policy.** `choosePieces` picks static or 3D: `claudio-chat-pieces` (`static` or `3d`) overrides
  everything; no WebGL2, jsdom, software GL, or at most 2 cores or 2 GB give static. Wayland Electron
  is 3D, because the soak in [reports/chat-steps-s0.md](reports/chat-steps-s0.md) found no effect on
  input or frames. The override is a support flag, not a setting.
- `ci-checks` fails when `three` is reachable from the entry without a dynamic import.

## Measured

[reports/chat-steps-perf.md](reports/chat-steps-perf.md) holds the numbers, from
`e2e/perf/chat-steps-perf.mjs` against `e2e/perf/chat-steps-budgets.json`: the engine chunk is
141.6 KB gzip (budget 158), nothing renders while idle or while scrolling a 334-step chat, and there
is one context per tab. Two plan numbers are slightly over: the entry grew 3.1 KB (plan 3) and a cold
engine start swings from 433 to 915 ms (plan 600). The budgets file allows 4.7 KB and 915 ms.

## Tests

Unit tests: the model (`turn-steps.test.ts`), the view and the preference (`steps-view.test.ts`,
`chat-view.test.ts`), the pieces (`packages/ui/test/pieces-*.test.ts*`) and the web's
(`chat-steps-*.test.tsx`). The browser specs `chat-steps` (static path) and `chat-steps-3d`
(SwiftShader) run through Sluice; the finished-turn specs open folds with `openTurns`
(`e2e/ui/turns.mjs`).

## Related

[[plans/chat-3d-steps.md]] · [[decisions/webgl-for-step-pieces.md]] · [[chat-tool-rows-and-branches.md]] ·
[[design-system.md]] · [[settings.md]] · [[reports/chat-steps-s0.md]] · [[reports/chat-steps-perf.md]] ·
[[status.md]]
