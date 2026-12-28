---
created_at: 2026-09-25T16:27:30.6668753Z
updated_at: 2026-12-27T20:00:00Z
tags:
    - design-system
    - web
    - ui
    - convention
    - branding
---
# Claudio design system: Night Shift (v2)

The reference for every screen of the web UI, the PWA and the Electron shell. The redesign that
brings the app to it is planned in [plans/redesign-night-shift.md](plans/redesign-night-shift.md).

| What | Where |
|---|---|
| Reference stylesheet (tokens and every component class, as designed) | [`design-system/claudio-ds.css`](design-system/claudio-ds.css) |
| Static prototypes of every screen (open `index.html`) | [`design-system/reference/`](design-system/reference/index.html) |
| Screenshots, dark and light, 1440 px desktop and 390 px phone | [`design-system/reference/screenshots/`](design-system/reference/screenshots) |
| The 18 illustrations as standalone SVG, and Claudio's two marks | [`design-system/illustrations/`](design-system/illustrations) |
| The diff comparator: its rules, modes, pieces and states (§5) | `DSComparador` and the **Changes** section of the reference |
| The tokens the app actually uses | `packages/ui/src/styles/tokens.css` |
| The public website's type scale, rules and components | [The website](#the-website), and [site.md](site.md) |
| Claudio's brand kit: logo, icons, palette, and the scripts that build them | [`design-system/claudio-brand-kit/`](design-system/claudio-brand-kit/README.md) |

**Claudio's colours** (2026-10-15, [plans/claudio-rebrand.md](plans/claudio-rebrand.md)). Night
Shift was drawn for Claudio, in terracotta and rose on warm neutrals. Claudio keeps every rule of
it and changes the palette to the brand kit's: navy surfaces, the blue → violet gradient, the
brand cyan as `--live`, and Claudio's mark. The values below are Claudio's.

The app reached this design in the `night-shift` orchestration. Where the implementation settled a
detail differently from what is written below, the [Landed](#landed) section at the end says so,
and it wins.

The prototypes use Spanish copy because they were designed on the `es` locale. The app keeps every
string in i18n: `en` is the source and `es` follows `apps/web/src/i18n/GLOSSARY.md`.

**Where the code lives.** The design system is implemented in two workspace packages and the app.
`packages/ui` (`@claudio/ui`) holds the tokens, the shared stylesheets, the controls, dialogs,
toasts, icons, illustrations, motion, formatters, Markdown and syntax highlighting.
`packages/chat-ui` (`@claudio/chat-ui`) holds the conversation. `apps/web` holds the screens, the
other components and `styles.css`, the one manifest of the cascade. Paths in this document name
the package when a file is in one (see [plans/web-packages.md](plans/web-packages.md)).

## Idea

The base is navy neutrals (Deep Space, `#0b1020`) and IDE density. On top of it sits what makes
the app recognisable:

- the brand's blue → violet **gradient** on what matters,
- the **energy border** that turns on whatever is alive,
- the terminal's **braille spinner**, the **live rail** that breathes, and cyan reserved for live
  work.

Things that are not working stand still.

**Dark is the default theme.** A new install starts dark. "System" and "Light" are still offered
in Settings → General → Appearance, and every screen must work in both themes.

---

## 1. Tokens

These live in `packages/ui/src/styles/tokens.css`. Dark sits on `:root` / `[data-theme='dark']`; light
sits on `[data-theme='light']`, and under `prefers-color-scheme: light` only when the preference is
"System".

### Surfaces and text

| v2 token (alias) | v1 name kept | Dark | Light | Use |
|---|---|---|---|---|
| `--bg` | `--bg` | `#0b1020` | `#f7f8fc` | page |
| `--bg-1` | `--bg-sunken` | `#0e1427` | `#eef1f8` | sidebar, panels, status bar, callouts |
| `--bg-2` | `--bg-elev` | `#121a30` | `#ffffff` | cards, menus, inputs |
| `--bg-3` | `--bg-hover` | `#17233d` | `#e8ecf5` | hover, secondary buttons, code |
| `--bg-4` | new | `#1f2d4d` | `#dae0ee` | selected, bar tracks |
| `--line` | `--border` | white 7 % | navy ink 8 % | hairlines |
| `--line-2` | `--border-strong` | white 12 % | ink 14 % | control borders |
| `--line-3` | new | white 20 % | ink 24 % | hover borders |
| `--fg` | `--text` | `#f4f7ff` | `#0b1020` | primary text |
| `--fg-2` | `--text-muted` | `#a7b1c9` | `#4a5470` | secondary text |
| `--fg-3` | `--text-faint` | `#8b96b1` | `#5d6783` | tertiary text and labels, still ≥ 4.5:1 on `--bg-2` |
| `--selected-fill` | new (`var(--text)`) | `#f4f7ff` | `#0b1020` | the chosen chip (`.chip-on`) and the chosen pill of the list toolbar's phone strip |
| `--on-selected` | new (`var(--bg)`) | `#0b1020` | `#f7f8fc` | everything on `--selected-fill`: 17.7:1 dark, 17.8:1 light |
| `--selection-bg` / `--selection-fg` | new | `#2c4a8f` / `#f4f7ff` | `#c4d4f8` / `#0b1020` | selected text (`::selection`), opaque so it reads on any surface: 7.9:1 dark, 12.7:1 light |

**A chosen state filled with the text colour (2026-10-20).** It paints `--selected-fill` and its text
`--on-selected`, always together, and nothing inside it keeps a foreground token of its own: counts
inherit, the board's type and priority marks take `currentColor`, the × of a facet chip is
`--on-selected`. A hover rule never reaches the chosen state (`.segment:not(.segment-on, :disabled):hover`):
a tapped pill stays `:hover` on a touch screen, and the base hover's `--text` on a `--text` fill read
white on white in the Chats state tabs on a phone. `apps/web/test/selected-fill.test.ts` holds this.
Selected text is opaque (`--selection-bg`, `--selection-fg`) rather than a tint of the accent: a
tint kept the surface's own text colour, so text on a light fill was selected white on white.

Keep both names during the migration: the v1 names hold the values, and the v2 names are
`var()` aliases of them. There are 10 000 lines of CSS written against the v1 names, and renaming
them is not part of the redesign.

### Brand

| Token | Value | Use |
|---|---|---|
| `--grad` (alias of `--gradient-accent`) | `linear-gradient(135deg, #1f5fe8, #3d57e0 55%, #6a4bd6)` | primary button, FAB, active-account avatar. White text on it passes 4.5:1 (5.4–5.9) |
| `--grad-border` | accent 75 % → violet 35 % → line | `.grad-border`: the surface the screen is about |
| `--grad-text` | `#7da4ff → #b9a4ff` (dark), `#1d58db → #6d28d9` (light) | hero numbers, one word of a heading |
| `--glow-top` | radial accent 16 % from the top | the halo behind hero headers and featured cards |
| `--accent` | `#6e9bff` (dark), `#1d58db` (light) | links, focus ring, active indicators |
| `--accent-2nd` | `#a78bfa` (dark), `#6d28d9` (light) | the second stop of the brand gradient, the energy border. Only ever inside a gradient or beside `--accent`: solid violet is `--idle` |
| `--logo-blue`, `--logo-violet`, `--logo-spark` | `#246bfd`, `#a78bfa`, `#00e5ff` (the spark is `#246bfd` in light) | Claudio's mark (`BrandMark`, `.logo-mark`), which stands on the page with no tile. The spark and Claudio, the assistant's mascot (§4), are the one static cyan in the app; `ClaudioGlyph` is never cyan unless its slot is live |

`--accent-2` is the tag and project tone, the same violet as `--idle`, as it was in Claudio. The
gradient's second stop is `--accent-2nd` (it was `--accent-rose`; renamed when the rose became a
violet). The brand blue `#246bfd` itself only appears in the mark: as text it reads 4.1:1 on
`--bg`, so `--accent` is a lighter blue in dark and a darker one in light.

**The logo is the one static cyan.** Its spark is the brand cyan, the same as `--live`; everywhere
else cyan still means an agent is working now. In light the spark is blue, since cyan reads 1.3:1
on white.

### Status (reserved)

| Token | Dark | Light | Means |
|---|---|---|---|
| `--live` | `#00e5ff` | `#0b6680` | an agent is working **now**. Never an action colour. The brand cyan |
| `--ok` | `#4ade9a` | `#166534` | done, connected, healthy |
| `--warn` | `#f0b95c` | `#854d0e` | near a limit, needs authorisation, stopped; a turn a restart cut (*interrupted*), which waits for a person to resume it |
| `--bad` | `#f87b7f` | `#b91c1c` | failed, exhausted, destructive |
| `--idle` | `#a78bfa` | `#6d28d9` | waiting for the user |
| `--info` | `var(--accent)` | `var(--accent)` | neutral notices. An alias: beside a blue accent, a second blue only adds noise |

Every status token has a `-soft` background at 9–13 %. Status colour always comes with a word or an
icon.

### Step pieces

The materials of the 3D pieces drawn beside each step of a chat turn ([Steps on a
timeline](#steps-on-a-timeline), [plans/chat-3d-steps.md](plans/chat-3d-steps.md) §4). They are
declared in `tokens.css` in the dark block, the light block and the `prefers-color-scheme` twin, which
carry the same values (`test/piece-tokens.test.ts`). The engine reads them with `getComputedStyle` and
rebuilds its materials when `data-theme` changes. The static images are baked from these values, and
a hash of them (T3's manifest) fails when the images are stale.

| Token | Dark | Light | What it colours |
|---|---|---|---|
| `--piece-body` | `#434851` | `#b7bdc8` | the main material, graphite |
| `--piece-face` | `#646a75` | `#e4e7ed` | raised faces |
| `--piece-base` | `#24272e` | `#8b92a0` | bases |
| `--piece-glass` | `#525d74` | `#a9b2c4` | translucent shelves |
| `--piece-inlay` | `#7b828f` | `#8a919e` | a resting inlay |
| `--piece-mark` | `#dfe4ec` | `#4a5160` | the neutral "done" tick and ring |
| `--piece-light` | `#5f92ff` | `#2f62d9` | the work light: a blue lamp inside the piece, lit only while its step is live |
| `--piece-fail` | `var(--bad)` | `var(--bad)` | a failed check's mark: a failure is a status |
| `--piece-wait` | `var(--warn)` | `var(--warn)` | the doors of a step waiting for permission: a wait is a status |

- **The light is not `--live`.** The live meaning is carried by light plus motion, and the text verb
  beside the piece stays in `--live`. The lamp is a *material* inside a physical shape, not a status
  mark, and the owner rejected cyan on the timeline: blue under a clearcoat reads as a work lamp,
  cyan reads as neon on graphite (Q1, 2026-12-22). In light the lamp is the darker `#2f62d9`, so it
  holds against the pale graphite.
- **No token for the room's light.** The environment panels, the key and the fill lights are
  achromatic intensities, written as numbers in the engine (`new Color(1, 1, 1).multiplyScalar(n)`),
  never as hex.
- The wait doors in the light theme read as a deep amber-brown (`--warn` is `#854d0e` there): the
  status colour wins over a brighter orange, so a wait is the same thing everywhere.

### Shape, type, motion

- Radii: `--radius-xs 4` · `--radius-sm 6` · `--radius 8` (controls) · `--radius-lg 12` ·
  `--radius-xl 16` (cards) · pill 999.
- Spacing is in multiples of 4. Page padding is 28 × 32; card padding is 18; gaps are 8, 12, 16 or 22.
- Control height: `--control-h 36` for fields, selects, comboboxes, buttons, segmented groups and
  the list search, and `--control-h-sm 30` for small buttons and icon buttons in dense places. Under
  `(pointer: coarse)` both are 44, the touch target. A small button inside a row of controls
  (`.list-toolbar-row`, `.filter-bar`, `.toolbar`, `.search-box`) takes `--control-h`, so nothing
  in a row stands out of line. Set heights with these tokens, never with a padding and a font size.
- Fonts: `--sans` Geist and `--mono` Geist Mono, from `@fontsource-variable/geist` and
  `@fontsource-variable/geist-mono`. They replace Inter and JetBrains Mono.
- Type: four sizes and two weights, the voice of
  [plans/claudio-designer.md](plans/claudio-designer.md) (2026-10-17), which replaces the earlier
  scale (display 34, h1 24, h2 15, body 14, small 13, xs 12, and the 11 px mono uppercase label).

  | Token | Use | Size / line | Weight |
  |---|---|---|---|
  | `--fs-title` / `--lh-title` | screen title, the one big number of a tile | 20 / 28 | `--fw-strong` |
  | `--fs-section` / `--lh-section` | section title, card title | 15 / 22 | `--fw-strong` |
  | `--fs-body` / `--lh-body` | labels, values, body text, controls | 14 / 20 | `--fw-regular` |
  | `--fs-small` / `--lh-small` | consequences, hints, metadata, badges, literals in mono | 13 / 18 | `--fw-regular` |
  | `--fs-input` | every input, select and textarea on a phone (iOS zooms below 16) | 16 | |

  `--fw-regular` is 450 and `--fw-strong` is 600 (Geist is variable); there is no other size and no
  700. `--tracking-title` (-0.01em) may go on titles; `--tracking-caps` (0.06em) goes with the caps
  level only. Numbers use `tabular-nums`, and are formatted through `Intl` (see §6).
- **Mono is for literals the machine reads**: ids, paths and file names, model ids, commands and
  flags, hashes, branch names, environment variables, code, diffs, logs and keyboard keys. Section
  labels, badges, status words, counts, times, dates, durations, money, percentages and column heads
  are sans.
- **Caps with tracking, one level only**: the sidebar's group headings (`.nav-group-label`,
  `.live-section-head`) and their phone twin on the More page (`.more-group-head`), in `--fs-small`,
  `--tracking-caps`, `--fg-3`. A former mono uppercase section label is now sans, `--fs-small`,
  `--fw-strong`, `--fg-2`, in sentence case.
- **Weight never changes on hover or selection**; a state is said with fill and colour.
- Durations: `--dur-fast 120`, `--dur-base 200`, `--dur-slow 360`, `--spin-cycle 800`,
  `--pulse-cycle 1800`, `--energy-cycle 3600`. Easing is `--ease-out` to enter and `--ease-spring`
  to pop in.
- The only hard-coded colours outside `tokens.css` are `#fff` for text on `--grad`, the Electron
  splash and error page, which cannot read CSS variables, and the two `theme-color` metas in
  `apps/web/index.html`.

### Tokens the project ecosystem added

The fixes of the ecosystem's prototypes (the audit in
[plans/project-ecosystem-audit.md](plans/project-ecosystem-audit.md)) took the last raw values out of
sections 15 to 17 of `claudio-ds.css`. The app gains these when orchestration 2 builds the screens.

| Token | Value | Use |
|---|---|---|
| `--on-accent` | `var(--bg)` | what sits on a solid accent fill: the knob of a checked switch, the tick of a checkbox, the dot of a radio. The app's `controls.css` already draws them this way. `#fff` stays only on the gradient |
| `--hue-base`, `--hue-fill`, `--hue-ink`, `--hue-mark` | worked out from `--hue` on `.proj.monogram`, `.wi-epic` and `.role-av` | a project's, an epic's or a role's own colour: the tint, the letters and the diamond mark. They sit on the element that carries `--hue`, because a custom property resolves where it is declared. No rule writes `hsl()` itself |
| `--sel-bg`, `--sel-mark` | `var(--bg-3)`, a 2 px accent inset | the one selected-row look, for every list, tree and master column (`.list-row.sel`, `.wi-row.sel`, `.wi-mrow.sel`, `.tree-row.on`, `.doc-row.sel`, `.res-item.sel`). A chosen card or tile takes the accent ring instead |
| `--touch` | `44px` | the smallest target on a phone. Segmented controls, chips, buttons, the column jump, steppers, fields and the part-of row get it as `min-height` from the stylesheet, which wins over any inline height |

**Validated in the design review.** The four additions stay, with these measured values:

| Check | Dark | Light |
|---|---|---|
| `--on-accent` (the knob of a checked switch) on `--accent` | 7.95:1 | 5.71:1 |
| The letters of a `--hue` monogram, role or epic (`--hue-ink` on `--hue-fill`), worst of the nine hues in use on any surface | 7.91:1 | 5.24:1 |
| `--live` text on a card's live strip | 9.24:1 | 6.09:1 |
| `--live` text on `--live-soft` over `--bg-1` (the live chip, a `.b-live` badge in a panel) | 8.64:1 | 5.04:1 with `#0b6680`, 4.19:1 with the app's `#0e7490` |

**Light `--live` is `#0b6680` everywhere, not only on the board.** The old `#0e7490` failed on the
soft tint the strips, the live chip and the running rows sit on. The app's `tokens.css` already
carries `#0b6680` on this branch (it came in with the merge of `main`), so the stylesheet and the
app agree; keep it, and don't bring the old value back in a board-only override.

### Reference stylesheet names vs app names

`claudio-ds.css` was written for the design canvas, so a few of its names differ from the app's.
Translate them as follows. Where the stylesheet gives a value, it is right; where it gives a name,
use the app's.

| In `claudio-ds.css` | In the app |
|---|---|
| `--r-xs`, `--r-sm`, `--r`, `--r-lg`, `--r-xl` | `--radius-xs` … `--radius-xl` |
| `--dur` | `--dur-base` |
| `--accent-2` (the gradient's second stop) | `--accent-2nd` (`--accent-2` is the violet tag tone) |
| `--glow` (radial halo) | `--glow-top` (`--glow` stays the v1 accent tint) |
| `.app`, `[data-theme]` on any element | `:root`, `:root[data-theme]` |

---

## 2. Components

The reference stylesheet names each component with a short class (`.btn`, `.chip`). The app
already has its own class for almost all of them. **Restyle the app's class; don't add the
reference's class next to it.** The e2e specs select several of the app's classes.

| Reference class | App class(es) to restyle | Rule |
|---|---|---|
| `.btn`, `-primary`, `-ghost`, `-danger`, `-sm`, `-icon` | `.btn`, `.btn-primary`, `.btn-danger`, `.btn-small`, `.icon-btn`, `.link-btn`, `.split-btn` | one primary per zone. Destructive actions are danger and ask for confirmation |
| `.kbd` | `.palette-kbd` | keyboard hints |
| `.field`, `.select` | `.field`, `.select-trigger`, `.search-box`, `.list-toolbar-search` | focus shows the accent border and a 3 px `--accent-soft` ring |
| `.chip`, `.on` | `.chip`, `.chip-on`, `.filter-chip`, `.chip-toggle` | filters, and the model/permission pickers under the composer. A `.filter-chip` (a filter in force) and the Reset `.link-btn` beside it in `.list-toolbar-chips` are at least 24 px tall on a desktop and 44 px on a coarse pointer (2026-10-20). The list toolbar's filters button keeps a space between "Filters" and its count, so its name ("Filters, 1 active") contains the words it shows (WCAG 2.5.3) |
| `.badge`, `.b-live`, `.b-ok`, `.b-warn`, `.b-bad`, `.b-idle`, `.b-accent`, `.b-grad` | `.badge`, `.badge-active`, `.badge-ok`, `.badge-warn`, `.badge-bad`, `.badge-idle`, `.badge-info`, `.badge-project` | state labels: sans, `--fs-small`, sentence case, a word or icon with the colour |
| `.dot`, `.dot-ping` | `.dot`, `StatusDot` (components/motion) | the ping is only for live presence |
| `.count-pill` | `.nav-count`, `.count`, `.tabbar-badge` | nav counters. Live counts in `--live` |
| `.seg` | the segmented controls and status filters in `components/ui` and `.list-toolbar-chips` | 2–5 mutually exclusive options |
| `.tabs`, `.tab.on` | `Tabs` in `components/ui` | a gradient underline on the active tab |
| `.nav-item.on` | `.nav-link`, `.nav-pill` | a gradient indicator on the left |
| `.card`, `.grad-border`, `.energy`, `.rail-live`, `.glow-top` | `.card`, `.widget`, `.live-energy`, `.live-rail` | the surface for anything grouped |
| `.kpi` | `.usage-tile`, `.usage-hero` (Usage on a phone), the widget headline figures | big-number tiles. A phone shows one figure, not a row of tiles |
| `.bar`, `.segbar`, `.ring` | `.meter-*`, `.gauge*`, `.progress`, `.ring*`, `.ctx-bar`, `.slice-*`, `.board-task-fill` | see the thresholds below |
| `.list-row`, `.sel` | `.crow`, `.list-row`, `.master-item`, `.now-row`, `.widget-row`, `.account-row`, `.rotation-cell`, `.settings-cell` | clickable rows. The selected row gets an accent inset. A cell that opens a screen of its own ends in a chevron |
| `.menu`, `.menu-item`, `.danger` | `.menu`, `.menu-item` (controls.css) | desktop overflow menus. `PointerMenu` (components/controls/Menu) is the same panel opened at the pointer by a right click (`.menu-anchor` is its empty fixed anchor); a phone and a long press (touch) never get it: the `⋯` (a `Sheet` on a phone) stands in. On a phone, use `Sheet`: `MoreActions` (components/controls) is the `⋯` that is a menu on a desktop and a `.sheet-actions` column of buttons on a phone. A `Combobox` with no suggestions yet shows one `.combobox-status` row instead, never an option: the braille spinner and "Loading models…", or a `--bad` icon, the words and a `.link-btn` Retry. Its popup is the listbox (WAI-ARIA APG editable combobox): the wrapper Radix renders is `role="presentation"` with no tabindex, never an unnamed dialog (2026-10-20) |
| `.tooltip` · `.toast` · `.callout` | `Tooltip`, `.toast*`, `.alert*` | the toast drains a gradient bar. A `Tooltip` opens on hover and on keyboard focus only: a focus that follows Tab, an arrow, Home/End or PageUp/PageDown within a second, on a `:focus-visible` trigger. Focus the app places (a dialog autofocusing its first control, or giving focus back to its opener after Escape, Enter or a click) never opens one, so none is left open with nobody looking (2026-10-20) |
| `.spin-braille` · `.spin-ring` · `.spin-dots` · `.shimmer` · `.skeleton` · `.caret` | `Spinner`, `.ticker*`, `.skeleton`, `.caret` | see §3 |
| `.empty-state` + `Illustration` | `Empty` (`packages/ui/src/components/ui.tsx`), and the new `packages/ui/src/components/illustrations/` | see §4 |
| `.avatar` (initials) | `.monogram` | a soft tint of the name's hue with letters in that hue; the gradient only on the active one |
| `.fab` | `.fab` (components/shell/Fab.tsx), the round "+" alone on every page, named by `aria-label` | a page's own button for the same action carries `.page-action-fab` and hides wherever the FAB shows |
| `.dv`, `.dv-row`, `.dv-ghost`, `.dv-seam`, `.dv-fold`, `.dv-map` | new: `.diff`, `.diff-row`, `.diff-fold-pill`, `.diff-seam`, `.diff-gap`, `.diff-rail` (`components/changes/`) | see §5 |
| `.fp`, `.fmap`, `.frow`, `.edit-step`, `.scrub`, `.why` | new: `.changes-print`, `.changes-map`, `.changes-file`, `.edit-step`, `.edit-scrub`, `.changes-why` | see §5 |
| `.call-row`, `.call-head`, `.call-body`, `.call-zone`, `.call-label`, `.call-meta`, `.call-term`, `.call-stderr`, `.call-files`, `.call-fields`, `.call-tree`, `.call-diff`, `.call-checklist`, `.call-more`, `.call-raw` | `.call-row`, `.fold-call`, `.call-body` (kept), new: the same names in `packages/chat-ui/src/styles/transcript.css` | an opened tool call reads as what happened: see [Tool rows and live branches](#tool-rows-and-live-branches) |
| `.chat-branches`, `-bar`, `-count`, `-now`, `-list`, `.chat-branch-row`, `-kind`, `-desc`, `-act`, `-time`, `.is-nested`, `.chat-launch`, `-mark`, `-what`, `-name`, `-state`, `-status`, `-facts`, `-open` | new: the same names in `packages/chat-ui/src/styles/chat.css` (`.chat-launch` kept, generalised) | what the chat delegates, folded over the composer and as a card under its step: see [Tool rows and live branches](#tool-rows-and-live-branches) |
| `.chat-scheduled` (on `.chat-branches`), `-row`, `-main`, `-prompt`, `-facts`, `-late`, `-cancel`, `-rule`, `-list`, `-sheet`; `.notice.is-schedule`, `.is-schedule-dropped` (a Monitor's event is a plain `.notice`, `.is-monitor`, with no rule of its own) | new, in `packages/chat-ui/src/styles/chat.css` and `transcript.css` | the turns the agent scheduled, folded over the composer with a Cancel per row, and the transcript's row for a fired or dropped one and for a Monitor's event. Not live: no cyan and no motion; warn only for a dropped turn or one past the keep-alive limit ([scheduled-turns.md](scheduled-turns.md)) |

These keep their behaviour and take the new styling: the controls in
`packages/ui/src/components/controls`, and the primitives in `packages/ui/src/components/ui.tsx` and
`motion.tsx` beside it. Never use native selects, checkboxes or ranges. The prototypes only use
them as mockups.

**Usage thresholds.** A bar or ring for context, limits or quota is neutral below 60 %, turns warn
from 60 % and turns bad from 75 % or when exhausted.
The context bar of the breakdown carries the CLI's auto-compaction point as a tick (`.bar-mark`, see "Context control"); the bar itself still follows these thresholds.

### The shell

Desktop is the sidebar (256 px) next to a column that holds the top bar (52 px), the page and the
status bar (30 px).

- **Sidebar**
  - Brand, then the command palette trigger ("Buscar o ejecutar… ⌘K").
  - Two labelled nav groups:
    - Work: Home, Assistant, Chats, Tasks, Orchestrations, Schedules.
    - Space: Projects, Harnesses ("Arneses"), Accounts, Usage, You, Settings. Connectors live in
      Settings → Connections. On a phone, More lists Harnesses between Projects and Accounts too.
  - "Live": the running and waiting chats and orchestrations, with braille spinners and segmented
    progress.
  - The API reference link.
  - The icon-rail mode is kept.
- **Top bar.** Project scope and crumb, the live chip ("N agentes trabajando"), the bell, and the
  "New chat" split button.
- **Status bar.** It is always visible on desktop and shows:
  - the connection dot and the active account,
  - the 5 h and 7 d bars,
  - the number of agents running,
  - today's spend,
  - one dot per enabled provider, at the right end (planned, [plans/multi-provider.md](plans/multi-provider.md)):
    the dot in the status colour, the provider's name and its version, and a word when it is not
    ready ("sin sesión"). Ready is `ok`, signed out or degraded `warn`, and nothing detected a neutral
    `idle` dot. Its tooltip gives the state, the version against the tested range, and the remedy; a
    click opens Settings → Claude Code. While the first check runs, the braille spinner and "Comprobando
    agentes…". Prototype: `StatusBar.html`.

  It takes over the sidebar footer's job, and `e2e/specs/events.spec.mjs` now reads the connection
  from `.statusbar-conn`.

The phone is the top bar, the page and a tab bar.

- **Tab bar.** Four tabs: Home, Chats, Orchestrations (with a live counter) and More.
- **New chat** moves to a gradient FAB: the same round icon on every page that has one ([phone-layout.md](phone-layout.md)).
  It sits 16 px above the tab bar (the prototype's 100 px is measured from the bottom of the
  frame) and respects safe areas. On Orchestrations it starts a new orchestration instead.
- **More.** A sheet that opens with the account and limits card, then the rest of the navigation
  and the connection.
- **Detail screens** (chat, new chat, orchestration detail) hide the tab bar and put the composer
  or the main action at the bottom.

### The splash

The desktop app opens on the brand intro once, when opening it is what starts Claudio. The design and
its timings are in [plans/splash-eat-the-code.md](plans/splash-eat-the-code.md).

- **What it is.** A four-second performance on the brand lockup, built from `packages/ui/src/splash`. It
  holds the finished lockup until the server is ready, then fades into the app.
- **Colours.** The brand kit's literal values, always on Deep Space.
- **Motion.** Under `prefers-reduced-motion` it is the still lockup. It pauses in a hidden window.
- **Where it does not play** (the owner, 2026-12-20: there it is only a wait).
  - The web and the installed PWA: they open straight on the app, on the page's own background.
  - A window opened while Claudio already runs, and a server that starts again after an update.

### Projects, board and work items

The project ecosystem ([plans/project-ecosystem.md](plans/project-ecosystem.md)) is drawn in
section 15 of `claudio-ds.css` and on the `Desktop*`/`Mobile*` screens whose names start with
`NuevoProyecto`, `Proyecto`, `Tablero`, `Tarea`, `TareasLista`, `TareasTodos`, `NuevaTarea`,
`Hitos` and `ChatTarea` (the phone also draws the wizard's steps one by one, `TableroSeleccion`,
`TableroFiltros`, `TareaActividad` and `TareaCambios`). `DSTablero` is the spec page of the board: the
card's anatomy, the eight states of the strip, the column states and the colour rules. The app has
none of these classes yet: orchestration 2 builds them, and the right-hand column is the name each
one should take there. The reference classes start with `wi-` because `.board` and `.board-task`
already belong to the orchestration board.

| Reference class | App class or component | Rule |
|---|---|---|
| `.switch`, `.switch-lg`, `.checkbox`, `.radio` | `Toggle` in `components/controls` (`.switch`, `.checkbox`) | drawn so prototypes stop mocking native inputs. Checked is `--accent` (it was the rose; a solid violet would read as idle), and what sits on it is `--on-accent` |
| `.btn[aria-pressed="true"]` | the pressed state of a toggle button | a view filter or "Seleccionar" while selection mode is on: the chosen segment's fill (`--bg-4`), never the accent or the gradient |
| `.scrim`, `.dialog`, `.dialog-head`, `-body`, `-foot` | `.dialog*` (overlays.css) | New task is a dialog on a desktop and a full screen on a phone |
| `.form-row`, `.form-hint`, `.field-area` | `.field` and the form rows of the editors | section label above the control (sans, `--fs-small`, `--fw-strong`, `--fg-2`, sentence case), hint under it |
| `.module-card` (`.on`), `.module-ico`, `.module-note` | new `.module-card` | one module, its switch, and what switching it off means ("oculto · 14 documentos conservados"). Off hides, never deletes |
| `.tpl-card` (`.on`), `.tpl-mods`, `.tpl-mod` | new `.template-card` | a radio card. The chosen one takes the accent ring, never the gradient: the wizard's gradient is its primary action |
| `.steps`, `.step` (`.on`, `.done`) | `Stepper` | a neutral stepper; nothing in a wizard is live or failed |
| `.proj-head`, `.proj-tabs` | the project page header and `Tabs` | a tab exists only while its module is on. On a phone the tabs become a card of cells |
| `DesktopProyectosSugerencias`, `MobileProyectosSugerencias` (`.candidate-row`, `.candidate-actions`, `.candidate-clone`, `.candidate-others`) | `Candidates` on the Projects page | **a project is a git repository** ([plans/projects-as-repositories.md](plans/projects-as-repositories.md)). Suggestions are one row per repository: the name, its remote in mono (scheme, `user@` and `.git` dropped; the path when there is none), a tabular line "312 chats en 14 worktrees · última vez hace 2 h", "Importar" and a ghost `EyeOff` "Ocultar sugerencia". Another clone of the same remote is one neutral line with the `Copy` icon, no status colour. The directories that are not repositories fold under "Otros directorios · 3". Hiding removes the row and the toast offers "Deshacer". On a phone the rows stack, "Importar" is full width at 44 px and "Ocultar" sits in a "⋯" sheet |
| `DesktopProyectoWorktrees`, `MobileProyectoWorktrees` (`.worktree-row`, `.is-main`, `.worktree-chats`, `.worktree-removed`) | `ProjectWorktrees` | the repository's checkouts: the main one first with a neutral "Principal" badge and no "Nuevo chat aquí" (the header has New chat), then the linked worktrees by last activity. Branch in mono, or a neutral "HEAD separado" badge; the path in mono; who made it as one link (orchestration task, work item, chat; none for one made by hand); "5 chats · hace 2 h" leading to that worktree's chats; a neutral `Lock` "Bloqueado" badge. "Locked", "detached" and "removed" are facts, not problems: none takes a status colour. A footer line links to the chats of removed worktrees |
| `DesktopProyectoApuntar`, `MobileProyectoApuntar` (`.repoint-callout`, `.callout`, `.callout-warn`) | `ProjectRepoint` on Resumen and Ajustes | a project whose path lies inside a linked worktree: a neutral `.callout` with the `GitBranch` icon and one `.btn-small` action, "Apuntar al repositorio principal", never the gradient (the header's primary keeps it). A confirm dialog names both paths in mono; a refusal stays in the dialog as a `.callout-warn` with what to do. On a phone the callout spans the width and its button is 44 px, and the confirm is a bottom `Sheet` (`.repoint-sheet-foot`) with full-width 44 px buttons |
| `.wi-board`, `.wi-col` (`.over`), `.wi-col-head`, `.wi-col-count`, `.wi-col-limit`, `.wi-col-slot` | new `.workitem-board`, `.workitem-col*` | five fixed columns. A column's name is never cut: in a narrow column what follows it in the head wraps onto a second line. The count leaves epics out. Over its limit a column takes a 2 px warn hairline on top and one line of warn text, "Sobre el límite: 4 de 3", with no box around it; the move is never blocked. The head carries the role that answers for the column (`.role-av.sm`, the person's monogram on Hecho). The board fills the page and a long column scrolls on its own, so no card sits under the status bar or the selection bar (`.page.selecting` keeps room for the bar) |
| `.wi-col-more`, `.wi-card.skeleton-card` | new `.workitem-col-more` | Hecho shows its newest cards and "Mostrar 9 más" at its foot; the button loads the next page in place, and two skeleton cards hold the page's place while it arrives. The same for any column that pages |
| `.list-more` | new `.list-more` | the foot of a paged list (the task list, the Team activity): "Mostrar 50 más" and, beside it, "quedan 112". No infinite scroll: the person asks for the next page |
| `.wi-status` (`.s-done`) | new `WorkItemStatusIcon` | a column is told by shape; only done is coloured (ok) and it is always named |
| `.wi-card` (`.done`, `.sel`, `.rail-live`), `.wi-card-top`, `-more`, `-title`, `-ctx`, `-foot`, `.wi-fact`, `.wi-card-epic` | new `.workitem-card*` | a card is read in five rows: what it is (type, key, priority; under a coarse pointer, and never while selecting, the row ends in the card's "⋯" with its moves, `-more`: a 44 × 44 target overlapping the row's margins so the row keeps its height, its focus ring drawn inside it), the title, where it belongs (`-ctx`), its facts (`-foot`: bounces, criteria, blockers, comments, then the assignee) and the strip. A card at rest is still and has no strip. The title and the context wrap, never cut. A done card keeps only its first two rows. Selection mode gives the chosen cards the accent ring and a checked box, and never shows a box on a phone. The live line that sat inside the card (`.wi-card-live`) is gone: the strip replaces it |
| `.wi-card-ctx`, `.wi-epic.bare`, `.wi-tag` | new `.workitem-context` | one quiet line: the epic by name with its hue only on the diamond, then the labels as `#tags` in mono. No pills: a board of one epic with a pill on every card was the loudest thing on screen. `.wi-label` stays for filters and the detail page |
| `.wi-crit` (`.full`) | new `.workitem-criteria` | a 28 × 4 bar and "2/5"; complete is the one ok on a card |
| `.wi-strip` (`.live`, `.wait`, `.fail`, neutral), `.actor-orch`, `.detail`, `.verb` | new `WorkItemStrip` (`.workitem-strip`) | **what happens to the card now, at its foot, led by who does it.** One strip per card, never two. Live: the actor (a role's squircle, the person's round monogram or the orchestration glyph), the braille spinner, the stage verb, the running clock and, on its own line, the detail in mono; the card takes `.rail-live`. Waiting for the person: an idle "te espera" and why, with "Aprobar y pasar a Hecho" when QA passed it. Failed: the actor, an ✕ and "Falló al refinar · ninguna cuenta tenía cupo". Neutral: queued ("En cola: la refinará cuando quede sitio") or QA's last words when it sent the card back; a card sent back that also waits for a place keeps QA's words, and its queued run shows in Team activity. When the strip's actor is the assignee, the foot does not repeat it |
| `.wi-strip.warn`, `.pr-num`, `.pr-link`, `.no-pr`, `.pr-ci` | `WorkItemStrip` states `pr-*` (`.workitem-strip.is-warn`, `.workitem-strip-num`, `.workitem-strip-link`, `.pr-not-ready`, `CiBadge`) | **the card's pull request** (docs/plans/work-item-pull-requests.md). "Preparando la PR" neutral and still: Claudio prepares it, no agent works on it, so no spinner and no `--live`. "Conflicto con main · 2 archivos" in warn. "Aprobada · su PR se abrirá cuando pase la verificación" neutral. "PR #123 · esperando fusión" in idle, the number in mono and tabular, then the CI badge with its word (CI superada ok, CI pendiente neutral with no loop, CI fallida bad) and an icon link to GitHub (`target="_blank" rel="noreferrer"`, 44 px on a phone) that never opens the card. "PR #123 cerrada sin fusionar" in idle and "No se ha podido abrir la PR · motivo" in bad, both with the approval again. In a ready project the approval reads "Aprobar y abrir PR"; otherwise it stays "Aprobar y pasar a Hecho", and a warn line above it says why, "Sin PR: gh no ha iniciado sesión", with gh's own line as its title. A Done card still draws no strip |
| `.pr-remedy`, `.pr-not-ready` | `NotReadyNote`'s remedy and the item page's readiness note (docs/plans/code-hosts.md, reason codes) | **why a project offers no PR or MR, and what to do.** On a card the warn `.no-pr` line reads "Sin MR: glab no ha iniciado sesión en git.inmoseo.net" and the remedy sits under it as one link in `--accent`, underlined, 44 px high on a phone. On the item's page `.pr-not-ready` says it in a sentence with a warn icon and the host's own first line in mono under it, then the same link. The noun follows the host: "MR" and `!12` on GitLab, "PR" and `#12` on GitHub, "PR ni MR" when no host is known. A remedy is a link or a Claudio action (Ajustes → Conexiones), never a command to copy, and `not-git` has none. The reasons and their links are in `reference/DSIntegraciones.html` |
| `.wi-checkout` | new `.workitem-checkout-note` | the project's checkout behind `origin/<default>`: one quiet warn line under the board's toolbar, "La copia de trabajo va 3 commits por detrás de origin/main: tiene cambios sin commit", naming why Claudio did not bring it forward. Never a command to copy |
| `.wi-proj` | new `.workitem-project` | on Tasks with All projects selected, each card names its project at the head of its context row, and no column shows a limit (each project has its own) |
| `.wi-key` (`.boxed`) | new `.workitem-key` | `AGN-12` in mono, tabular |
| `.wi-type` | new `WorkItemTypeIcon` | epic, story, task and bug by shape, all neutral |
| `.wi-prio` (`.p-low`, `.p-medium`, `.p-high`, `.p-urgent`) | new `PriorityMark` | priority is not a status: three neutral bars, and urgent the only mark with a colour, the accent. Always with its word in `aria-label` |
| `.wi-epic`, `.wi-label`, `.wi-assignee` (`.none`) | new `.workitem-epic`, `.workitem-label`, `.monogram` | the epic is neutral, with its own `--hue` only on the diamond, so a board of one epic does not turn the brand's colour |
| `.select-bar` | new `.selection-bar` | floats over the board while cards are chosen; holds "Orquestar" |
| `.wi-group`, `.wi-row`, `.wi-row-title` | `.list-row` variants | the list view, grouped by column. On a phone the title wraps instead of being cut |
| `.wi-jump`, `.wi-mrow` | `.seg` variant, `.list-row` variant | the phone board: columns are sections of one list, and the jump control shows each column's glyph and count, the chosen one with its name (below a 330 px jump, its name goes to screen readers only: the section heading under it says it) |
| `button.wi-mrow[aria-pressed]` (`.sel`) | `.list-row` variant | selection on a phone: the whole row is a pressed button with the selected-row look and says "Elegida" in words. An epic cannot be chosen and says why ("las épicas no se orquestan"). No checkbox |
| `.ms-bar` (`.done`, `.doing`), `.ms-name`, `.ms-legend` | `ProgressBar` variant | done in ok, the ones in flight in a neutral tone, the rest as track. No dates anywhere |
| `.prop-row` | the chat inspector's rows | the work item's properties |
| `.ac-row` (`.on`), `.ac-by` | new `.criterion-row` | each criterion checked on its own, with who checked it (the person or an agent's chat). **The one place a check mark is always visible, a phone included**: the whole row is the control (`label` or `button role="checkbox"`, at least 44 px on a phone) and the box only shows its state |
| `.rel-row`, `.rel-kind` | new `.relation-row` | `blocks` and `blocked by` only |
| `.link-row` (`.rail-live`), `.link-ico` | new `.work-link-row` | a chat or orchestration task that worked on the item, the role it played, and its state as a badge with its word |
| `.diff-file`, `.diffstat`, `.path.wrap` | the Changes tab of the chat | what changed in the item's worktree. The diffstat has no status colours. In a narrow column the path wraps (`.path.wrap`) instead of losing its file name |
| `.pr-row`, `.pr-num`, `.pr-branch` | new `.item-pr` (`PullRequestRow`) | the item's pull request under its Changes: "PR #123" in mono and tabular, `task/agn-7 → main` in mono, and its state in a badge with its word (the CI badge while open, "fusionada" ok, "cerrada sin fusionar" neutral). The whole row is a plain link to GitHub; on a phone it is 44 px high. Its panel above (`.item-wait.item-pr-wait`) explains waiting for the merge (idle), a conflict with its paths in mono (warn), and a failure with its reason in words and git's or gh's line in mono (bad), with "Aprobar y abrir PR" again. Before any PR exists it is no panel but one quiet line (`.item-wait.is-quiet.item-pr-wait`), since the head already says "Te espera" and carries "Mover a Hecho": the offer beside "Aprobar y abrir PR" or "Abrir PR", or "Sin PR: gh no ha iniciado sesión" in warn (`.pr-not-ready`, gh's line as its title), as on the card |
| `.activity`, `.hist`, `.hist-ico`, `.cause` | new `.history-entry` | automatic history interleaved with comments; an automatic move names its cause |
| `.comment` (`.agent`), `.comment-body`, `.agent-mark` | new `.comment` | the person's comment carries their monogram; an agent's carries the `›_` mark and the chat it came from |
| `.part-of` with a `.wi-key` | `.chat-part-of` | a chat that works on an item names it under its header: "Trabaja en AGN-28 *title* · En curso". On a phone the row is the link itself (`a.part-of`), 52 px high |
| `.cell.stacked` | `.settings-cell` variant | a phone cell whose content stacks in lines (a relation, a changed file, a flow row, a journal entry), so nothing in it is cut |
| `.stack`, `.m-foot` | layout helpers | a column whose cards keep their height; a phone detail's bottom action bar |

The sidebar gains **Tareas** between Chats and Orchestrations, with the open count of the selected
project. On a phone it lives in the More sheet, and the board, the list and the milestones share a
three-way segmented control under the title. A new task on a phone is the gradient FAB.

### Team, flow, memory and documents

The Team, Memory and Documents modules of the ecosystem are drawn in section 16 of
`claudio-ds.css` and on the `Desktop*`/`Mobile*` screens named `Equipo`, `EquipoVacio`,
`Miembro`, `Flujo`, `EquipoActividad`, `ChatFlujo` (a failed run's chat), `Memoria`, `Documentos`,
`DocumentoEditar`, `Documento` (phone only) and `TableroEquipo` (the board while a team works it). The phone draws Memory's three tabs as
`Memoria`, `MemoriaDiario` and `MemoriaCLI`. Orchestration 3 builds them; the right-hand column
is the name each class should take in the app.

| Reference class | App class or component | Rule |
|---|---|---|
| `.role-av` (`.xs`, `.sm`, `.lg`) | new `RoleAvatar` (`.role-avatar`) | a role is a neutral squircle with its initials in mono; a person stays a round `.monogram`, so a board never mixes them up. The role's `--hue` is only on the corner diamond, as on the epic label. `.xs` (18 px) leads a card's strip and a filter chip |
| `.model-tag` (`.opus`) | new `.model-tag` | the model of a role, neutral: a model is a choice, not a state |
| `.model-pick` (`.resolved`) | new `ModelPicker` (`.model-picker`) | where a role's model is chosen (Flow, a member, the assistant's proposal): the alias as a `.model-tag`, then the model it resolves to today, "[sonnet] Sonnet 5", then the chevron. The alias is what the agent file stores |
| `.effort-pick` (`.effort-level`, `.effort-costly`), `.effort-tag` | new `EffortPicker` and `EffortTag` (`apps/web/src/components`) | where a run's effort is chosen, wherever a model is: the shared `Select` with levels in mono. Unset reads "medium · recommended" with the reason in a tooltip; `xhigh` and `max` carry a warn "costly" word (never colour alone). Disabled with a tooltip where the provider has no effort or the workflow engine takes the orchestration's. `.effort-tag` is the level a run used, a `.model-tag` beside its model |
| `.run-day`, `.run-row` (`.rail-live`), `.run-main`, `.run-title`, `.run-side`, `.run-now`, `.run-sum` | new `.flow-run*` (`components/team/`) | one flow run: the member's squircle, "QA · verificación" (the stage by what it does: refinado in Backlog, comprobación in Por hacer, where the Product Owner only checks the item is ready, implementación, verificación), the outcome as a badge with its word, the item, and what it did or is doing; on the right when it ended, how long it took and what it cost. Outcomes keep one meaning each: en marcha (live), pasó (ok), fallida (bad); devuelta, en cola and cancelada are neutral because none is a fault. On a phone the whole row is the target and opens the run's chat |
| `.run-why` | new `.flow-run-why` | why a run failed, under it: the reason in Spanish in bold, what it left behind, the run's own `error` in mono, "Ver el chat" and "Reintentar" |
| `.run-fail` (`.acts`) | new `.flow-run-failed` | the same failure as a banner at the head of the run's chat and nowhere else on that page: what failed, what did not move, the error, and "Reintentar la verificación". Once a later run of the same stage exists, the retry gives way to what that run did ("Reintentada hoy: pasó hace 12 min") and a link to its chat. The same holds for "Reintentar" in `.run-why` |
| `.scope` (`.deny`) | the chips of `StringListEditor` | a path a role may write; `.deny` is one it may never write, dashed and struck through |
| `.member-card`, `.member-head`, `-name`, `-file`, `-desc`, `-facts`, `-now` | new `.member-card*` | one role: its agent file under `.claude/agents/`, its model, the columns it answers for, where it writes, and what it does now. A member at work carries `.rail-live` and the braille spinner next to its verb; at rest it says its last work, still |
| `.flow-strip`, `.flow-node` (`.person`), `.flow-back`, `.flow-back-note` | new `.flow-strip` | the five columns in order with the role that acts in each, and the way back from In review to In progress. Neutral: the flow is configuration |
| `.flow-row`, `.flow-col`, `.flow-role` (`.fixed`), `.flow-does` | new `.flow-row`; the role is a `Select` | the responsible role of a column, what it does there and when it moves the card on. The row for Done is the person's, dashed and locked: agents never move a card to Done |
| `.stepper` | `NumberInput` (components/controls) | the flow's limits: bounces (3) and runs at once (`flow.maxParallel`, 2). 44 px buttons on a phone. The cost per run (`flow.maxCostUsd`) is a field whose placeholder reads "Sin límite", which is the default |
| `.bounce` | new `.bounce` | on a card: "rebote 1 de 3", neutral. The item that used its last bounce waits for the person and says so with an idle badge ("te espera") |
| `.proposal`, `-text`, `-meta`, `-to`, `-actions` | new `.memory-proposal` | a memory entry a role proposed: where it will be written, the text, who proposed it and from which work item. The idle rail and the card's "N esperan tu aprobación" badge say it waits for the person. Approve, edit or discard each one; nothing is written before |
| `.tree`, `.tree-row` (`.on`), `.tree-size` | `.tree-row`, `.tree-row-on`, `.tree-size` (editors.css) | the documents folder and the CLI's memory directory. On a phone, folders and files are 48 px cells |
| `.code-edit`, `.code-bar` around `.code-ed` | `CodeEditor` (`.code-edit` is `.code-editor`) and `.editor-meta` | the existing editor framed with its path bar; its lines are the one editor body, `.code-ed` (below). Unsaved changes are the app's warn `Tag` with its word, "cambios sin guardar" (`shared.unsaved`), next to the zone's Save. An agent file or a document is edited there, never in a new editor |
| `.doc-view` | `Markdown` (`.md`) | a document rendered at reading width |
| `.doc-origin` | new `.doc-origin` | a generated document names the role, the work item and the chat it came from |
| `.doc-row` (`.sel`), `.doc-kind` | `.list-row` variant | a document tied to a work item: its kind (SPEC, ADR, DOC), title, key and author role |

The tab strip of a project carries **Documentos** between Equipo and Memoria, as the plan orders
the tabs. The Memory tab counts the proposals waiting, in idle. On the board, each column's head
shows the role that answers for it (the person's monogram on Done), a card's assignee can be a
role, and a card a role works carries a strip led by the role's squircle and its stage verb.
A card that QA passed waits in In review with an idle "te espera" and a plain "Aprobar y pasar a
Hecho": the move to Done is always the person's.

Team has three views in its segmented control: **Miembros, Flujo and Actividad**. Actividad
(`EquipoActividad`, the "Ver todo" of the team's activity card) lists every flow run of the
project, newest first, grouped by day with the running and queued ones under "Ahora", filtered by
member (chips) and outcome (Todas, En marcha, Fallidas, Devueltas), and paged with `.list-more`. A
side column sums today by member and repeats the flow's limits with a link to edit them. A failed
run opens its own chat (`ChatFlujo`), which says why at its head. The member card of a role whose
last run failed says so in its "now" line, in bad with its word.

The empty team uses the **`team`** illustration (`illustrations/team.svg`): the three roles of the
flow in order (refinar, implementar, verificar), the Product Owner arriving with the gradient
border and the other two as dashed places.

### Assistant, suggestions and resources with AI

The project assistant, "Suggest tasks" and the resources with AI (decisions 35 to 38 of
[plans/project-ecosystem.md](plans/project-ecosystem.md)) are drawn in section 17 of
`claudio-ds.css` and on the screens `Asistente`, `AsistentePropuestas`, `SugerirTareas`,
`Recursos`, `RecursoPropuesta` and `RecursoCrearIA`, desktop and phone, plus `AsistenteVacio` (a
project with nothing to read: no run, no cost, the template's roles offered one by one) and
`SugerirTareasEnCurso` (a suggestion while it runs). The phone draws the Team and Resources
proposals as `AsistenteEquipo` and `AsistenteRecursos`. Orchestration 4 built them: the shared
parts are `components/assistant/run.tsx` with `styles/suggestion.css`, and the screens are described
in [assistant.md](assistant.md#the-screens).

Every suggestion is a CLI chat run with `--json-schema`, so **a run always shows its model, its
time, its cost and the chat it ran in** (`.ai-facts`). The same cost also counts in Usage and in the
status bar's "today", like any chat. A run in progress is live: the braille spinner next to its
verb, the energy border on its one surface, and the caret of the text it writes. A finished run and
every proposal it left stand still, and a section that waits for the reading is a dashed, still
slot.

| Reference class | App class or component | Rule |
|---|---|---|
| `.ai-mark` (`.sm`) | new `AssistantMark` | Claudio's glyph on a neutral tile. Cyan only inside a live run; never the gradient |
| `.ai-run` (`.live` + `.energy`, `.done`), `.ai-run-head`, `-title`, `-now` | new `.suggestion-run` | the run's header. Live: the verb with the braille spinner, the elapsed time and "Detener", and it takes the screen's energy border. Done: one still line with what it produced |
| `.ai-facts` (`.cost`) | new `.suggestion-facts` | model · time · cost · chat link (the model id in mono, the rest sans). The cost is the one fact in `--fg-2`; while running it reads "0,03 US$ hasta ahora" |
| `.ai-steps`, `.ai-step` (`.now`, `.todo`), `.ai-found` | new `.suggestion-steps` | what the assistant read, one line per source with a count; the one being read has the braille spinner. What it found are neutral `.wi-label` tags |
| `.sug-wait` | `.wi-col-slot` variant | a section waiting for the reading: dashed and still, with "en espera" in words |
| `.sug-row` (`.accepted`, `.discarded`), `.sug-main`, `.sug-title`, `.sug-meta`, `.sug-reason`, `.sug-acts`, `.sug-done`, `.sug-like` | new `.suggestion-row` | one proposal and its reason, quoted under it. Accepted says what it became (`creada · PAG-1`, `guardada`); discarded is struck through with "Deshacer". A proposal like an existing item says "Parecida a AGN-45" and starts unselected |
| `.sug-card`, `.sug-pick[aria-pressed]` | `.suggestion-row` on a phone | a phone never shows checkboxes: each proposal has an "Incluir" / "Incluida" button, 44 px, with the accent ring when included |
| `.code-ed` (`.cur`), `.ln`, `.tx`, `.tk-*` | `CodeEditor` (`.code-editor`, CodeMirror) | the one editor body of every prototype, bare or inside `.code-edit`. One row per line so a wrapped line keeps its number, as CodeMirror's `lineWrapping`; syntax neutral. `.cur` is the line holding the person's cursor |
| `.editor-meta` | `.editor-meta` of `ResourcesTab` | a proposal opened in the editor names the path it will be written to and carries the warn badge "aún sin guardar" (the app's `resources.notSavedYet`); a file that exists says "cambios sin guardar" (`shared.unsaved`) instead |
| `.res-item` (`.sel`) | `.master-item`, `.master-item-on` | the resources tab's master list, with the proposals on top under their own label |

Where the gradient goes: on the assistant's finished screen, "Ir al proyecto" and the first-tasks
card; in "Suggest tasks", only "Crear las seleccionadas"; on the resources tab, the proposals card;
in the editor, "Crear agente". The live screens (`Asistente`, `RecursoCrearIA`) hold the one energy
border on the run, and their primary action stays disabled until the run ends.

### Rules shared by the ecosystem screens

The three sets above were drawn by three tasks in parallel. These rules hold across all of them, and
the index (`reference/index.html`) lists every screen under its module: projects, board and work
items; team, flow, memory and documents; assistant, suggestions and resources with AI.

- **One tab strip.** A project page has eight tabs, in the plan's order: Resumen, Tablero, Equipo,
  Documentos, Memoria, Recursos, Worktrees, Ajustes. Worktrees is not a module and is always there:
  the app already has it, and the drafts had dropped it. Counts are neutral `.count`s (13 open
  items, 5 members, 23 documents, 12 resources, 15 worktrees), except Memoria, which counts the
  proposals waiting for the person in idle ("3 esperan tu aprobación"). A module's tab exists only
  while the module is on: Ajustes draws the strip without Documentos because that screen shows the
  module switched off. On a phone the same tabs are the cells of the project card, with the same
  figures, under an "Asistente del proyecto" row.
- **A role is always a `.role-av`, and its model a `.model-tag`**, wherever it appears: the team,
  the board, the flow, the memory proposals, and the team the assistant proposes. Proposals never
  borrow the project `.monogram`. A role keeps its hue on every screen (Product Owner 300,
  Arquitecto 215, Desarrollador 90, QA 330, Redactor técnico 45; Investigador 250 and Revisor 275
  in the app); a role the assistant invents takes one that is free, and never a status hue (red,
  green or cyan, which say bad, ok and live): the prototype's "Seguridad de pagos" at 160 reads as
  ok, so the app gives such a role one of 240, 262, 288, 315, 65 or 105.
- **Models.** A role's model is the alias its agent file stores (`opus`, `sonnet`). Where a control
  picks it, it is a `.model-pick`: the tag, then the model it resolves to today ("[sonnet] Sonnet 5").
  A tag alone, with no resolved name, is for reading (a member card, a list). A run's `.ai-facts`
  names the resolved model, since that is what the CLI reported.
- **One editor.** Every file shown for editing (an agent file, a resource, a document, a memory
  file) is `.code-ed`, framed by `.code-edit` when it has its own path bar. Unsaved is the warn
  badge with its word: "cambios sin guardar" for a file that exists, "aún sin guardar" for one the
  assistant proposed.
- **Gradients.** The top bar's "Nuevo chat" split button is shell and is not counted. On top of it a
  screen has at most two gradient surfaces: the zone's primary action and one `.grad-border` card
  (its `.grad-text` figure is part of the same surface). The project header's "Nueva tarea" is the
  gradient only on Resumen; on a tab with a primary of its own it is plain.
- **Copy.** Buttons are infinitive and short enough for half a phone's width ("Pedir propuesta",
  "Añadir miembro"). The same figure reads the same everywhere: 23 documents, a journal of 86
  entries, 3 proposals waiting. Outcomes use the glossary's words ("completada", "interrumpida",
  "Crear un fork"; for a flow run "en marcha", "en cola", "pasó", "devuelta", "fallida",
  "cancelada"), and the copy never names a colour: it says "el color de aviso". A run's `error`
  arrives in English from the core; the screen leads with the reason in Spanish, mapped from its
  cause (budget, rate limit with no account left, a stopped chat, a restart, an unreadable result),
  and shows the raw text under it in mono.
- **One data set.** Every prototype of `claude-wrapper` draws the same 25 work items and 2 epics.
  **Epics are not counted** (`countsInColumn` in `work-items.md`): 13 open and 12 done, with the
  columns adding up to it (Backlog 4, Por hacer 3 plus an epic, En curso 4 over its limit of 3 plus
  an epic, En revisión 2, Hecho 12, of which the board shows 3 and "Mostrar 9 más"), and milestones
  v0.20 (7 of 15), v0.21 (0 of 3), two closed ones (3 and 2) and 4 open items without one. The list
  says "11 de 25" with its filter on. `pagos-api` is the empty project and shows no counts. With All
  projects selected, Tasks adds `google-docs-mcp` for 16 open items. The drafts counted the epics
  (15 open, En curso 5 of 3); every figure is corrected. The project's epics are its two epic items,
  Ecosistema de proyectos (AGN-12, 3 of 11) and Asistente de proyecto (AGN-47, just created, "sin
  tareas todavía"); the drafts' "Móvil" and "Coste y uso" had no item and are labels now. The
  prototypes show two moments of the same day: with yeyo working AGN-28 in a chat (Tablero, Lista,
  Hitos, the chat of a task) and with the flow on (the team screens, Tarea, the runs), where the
  Developer implements AGN-28, QA verifies AGN-29 and has passed AGN-26, and two runs wait.
- **Breadcrumb.** Every project tab reads `Proyectos / <project> / <tab>` in the top bar, and a
  page inside a tab adds its own part (`Equipo / Flujo`, `Equipo / Actividad`, `Equipo / <role>`,
  `Recursos / <name>`).
  Tasks reads `Tareas` on the board, the list and the milestones (the segmented control says which
  view), and `Tareas / <key>` on a work item.
- **Titles.** A page title is `.t-h1`, `--fs-title`, on both sizes. A full-screen form on a phone
  ("Cancelar · Nueva tarea") keeps its header at the same `--fs-title`.
- **No bulk accept.** Suggested work items, team members and resources are accepted one by one
  (decision 36 of the plan): there is no "Aceptar todas". Discarding says "Descartar" in words.
- **Nothing that carries the meaning is cut**, and nothing sits under the FAB, the selection bar or
  a toolbar: titles, epics, flow descriptions and module notes wrap; a phone list ends above the
  FAB.

### Decisions of the ecosystem design review

The design pass on `feat/project-ecosystem` settled the ten questions the drafts left open. Each
answer is drawn in the reference; the change note for development is
[design-system/ecosystem-review.md](design-system/ecosystem-review.md).

1. **Card and column.** The card is read in five rows (what, title, where, facts, strip) and its
   state lives in the strip at its foot, never in the middle. A column over its limit is quiet: a
   2 px warn hairline and one line of warn text, with no tinted box and no warn border on the cards.
2. **A role at work vs "Trabajar en ella".** The shape of the strip's first mark says who acts
   before the words do: a role's squircle with its stage verb (Refinando, Implementando,
   Verificando), the person's round monogram with the chat's verb (Ejecutando), or the
   orchestration glyph with "nodo 3 de 9". Refine and verify are live like work (gap 1).
3. **The project assistant.** A ghost "Asistente" with Claudio's glyph in the project header, before
   "Nuevo chat aquí"; also in the command palette. On a phone, an "Asistente del proyecto" row in
   the project card, above the sections.
4. **Phone detail headers.** A screen pushed from another has a back arrow, its title and a "⋯"
   that opens a sheet; there is no app top bar on a phone. A modal flow (new task, the wizard,
   editing a document) has "Cancelar" or "Cerrar" instead of a back arrow.
5. **Sidebar on project tabs.** Proyectos is highlighted on every project tab; Tareas only on the
   board, the list and the milestones reached from it. The phone tab bar highlights Más.
6. **Paging.** Hecho shows its newest cards and "Mostrar N más", which loads the next page in place
   with two skeleton cards while it arrives. A long list ends in `.list-more` ("Mostrar 50 más ·
   quedan 112"; Team activity pages by 50). No "y N más" text that cannot be clicked, no infinite
   scroll.
7. **Team activity.** A third Team view, Actividad, drawn as `EquipoActividad` (gap 6).
8. **Failed runs.** Everywhere a run shows, a failure is bad with its word and its reason: the
   card's strip ("Falló al refinar · ninguna cuenta tenía cupo"), a link row on the item that opens
   the run's chat, the member's comment in the item's activity, the member card on Team, a row in
   Team activity, and a banner at the head of the run's chat (`ChatFlujo`) with the retry. The item
   never moves on a failure.
9. **Tokens and illustrations.** `--on-accent`, the hue tokens, `--sel-*` and `--touch` stay, with
   the measurements in §1; light `--live` stays `#0b6680`, as the app already has it. `board.svg`
   now draws the five fixed columns (the draft had three) and `team.svg` the flow's three roles;
   both drop the "+" disc, which read as a button that did nothing.
10. **Details.** A model is picked with `.model-pick`: "[sonnet] Sonnet 5". Time: a running clock
    in `m:ss` ("4:12", "0:41"), a finished duration in words ("3 min 40 s", "11 min"), a past moment
    as a relative time ("12 min") or, before today, the hour ("17:44"). A project's monogram is the
    first letter of its first two words (`claude-wrapper` → CW, `pagos-api` → PA); a one-word name
    takes its first two letters (`notas` → NO).

---

### Decisions: the "decided" mark, the project override and the Usage line

Drawn for the [decision engine](plans/decision-engine.md) (task `p2` of D0) and waiting for the
owner's validation. Nothing here is live, so nothing takes `--live`, a gradient, the energy border
or motion. The rules are under "Decisions" in [claudio-ds.css](design-system/claudio-ds.css).

- **The mark (`.decided`).** A button whose face (`.decided-face`) is a 20 px label in sans:
  "decidido · 0,93", or "sugerido" when the confidence is `null` (the CLI). It carries no status
  colour, since a decision is not a status: `--fg-2` on a `--line-2` hairline, `--fg` when hovered or
  open. It shows only where a decision changed something a person sees, never in shadow and never
  for an invisible act. Its `aria-label` says who decided and what, and ends in "Ver la respuesta".
  - Where it sits: with where the card belongs (the context line) on a board card, since the top
    row is full at a card's width; in the top row of a phone row; in the byline (`.proposal-meta`)
    of a memory proposal.
  - On a phone the button is the 44 px target, with negative margins so the row keeps its height.
- **Its answer (`.decided-pop`, `.decided-sheet`).** A 340 px popover on a desktop, the content of a
  bottom `Sheet` on a phone. In order: the title and the point id in mono, the question, the answer
  (14 px, 500), the probabilities as neutral bars (`.decided-odd`, the chosen one in `--fg`, Jev only),
  then provider, mode, cost and outcome (`.decided-meta`), and "¿Te ha servido?" with "Útil" and
  "No útil" (`aria-pressed`) and a link to the history. The CLI says "— (el CLI no la da)" for the
  confidence.
- **Project override (`.decision-row`, `.decision-group`, `.threshold`, `.decision-card`).** In
  Ajustes of the project, a card under the two columns: the provider (`Heredar · Jev` /
  `Claude Code CLI` / `Jev`), then the points of scope P grouped by area, each group folding.
  - A row: point and id, kind ("Actúa" / "Sugiere"), a mode `Segmented` (Apagado / Sombra / Activo),
    the threshold (act points only, "—" otherwise) and its state.
  - A row that inherits shows the global value dimmed (`.is-inherited`) and says "Heredado". A row
    that was changed shows the control at full strength, "global: sombra" and a ghost
    "Usar la global". "Activo" is disabled, with its reason, for an act point on the CLI.
  - The threshold is the app's `Slider` drawn quiet (`--fg-3` range, no gradient): a dozen sliders
    with a gradient each would break the budget of two gradient surfaces per screen.
  - On a phone the override is its own screen, reached from a cell in Ajustes: a card per point, the
    mode full width at 44 px under its name.
- **Usage line (`.usage-decisions`).** One quiet line under the four figures, "Decisiones · Jev
  0,38 US$ · 37 ejecuciones de Claude ahorradas", over the page's window. It is hidden when no
  decision was recorded in it. On a phone the title leads a line and the link to the history is
  left out.

- **Bulk mode (`.dp-bulk`, `.dp-bulk-list`).** A variant of the Decision points card added at the
  owner's request (2026-09-30). One small "Cambiar modo" button under the card's intro (all points)
  and one on every group head open a menu, Apagado / Sombra / Activo (`MoreActions` with a text
  trigger: a dropdown on a desktop, a sheet of 44 px buttons on a phone). A quiet line below says
  how many were set, were already there or stayed at Sombra (an act point on the CLI cannot be
  active), and to save. When points need consent, one dialog (a `Sheet` on a phone) lists each with
  its name, id, target mode and size, its exact state folded in a `Collapsible`, and one primary
  "Consentir todos y aplicar". No new colour, gradient or motion.

Reference screens: `DesktopProyectoAjustes`, `MobileProyectoAjustes`, `MobileProyectoAjustesDecisiones`,
`DesktopTablero` and `MobileTablero` (marks closed), `DesktopTableroDecidido` and
`MobileTableroDecidido` (answer open, Jev), `DesktopMemoria` (answer open, CLI), `MobileMemoria` and
`MobileMemoriaDecidido`, `DesktopUso` and `MobileUso`. The pieces are generated by
`reference/tools/decision_parts.py`. The other surfaces of the plan's table (item detail, new item,
assistant proposals, orchestration, chat hint, review) reuse the same mark and answer and are not
drawn again.

### Fixing failing checks: the fix panel, its check list and the attempts

Drawn for [code hosts](plans/code-hosts.md) (task `k-p3` of phase 2, P0) and waiting for the owner's
validation before phase 2 builds it. Three screens carry it: `DSChecks` (the rules, the board card, the
item page, the dialog and the decision point, each with its phone counterpart),
`DesktopAjustesDecisionesChecks` and `MobileAjustesDecisionesChecks`, generated by
`reference/tools/checks.py`.

- **The card's strip** says how far the fix is. Developer or QA at work: the live strip (role
  squircle, braille spinner, time, and a mono detail line with `MR !12`, the attempt and who started
  it). Waiting for the person: the idle strip, a `te espera` badge and a neutral "Subir el arreglo".
  Attempts spent: the `warn` strip, "Sin intentos" with its word. A fixing card sits in En curso, one
  awaiting verification or a push in En revisión.
- **The fix panel (`.fix-panel`)** is the item page's zone under the PR row. It borrows `.rail-live` and
  the live wash while the Developer or QA works, and the idle wash while it waits. Its head holds the
  verb (braille only while live), what it means for the person, and the attempts
  (`.fix-attempts` with a neutral `.segbar.attempts`: used segments `--fg-3`, never a status
  colour). Under it, `.fix-checks`: one `.fix-check` per check it received (mono name, `b-bad`
  "fallido", duration in mono), and after the Developer's run a `.verdict` line per check: "Arreglado"
  in ok, or "Sin cambios" when the branch did not cause it.
- **One primary per zone.** "Arreglar N checks" (in the dialog) and "Subir el arreglo" (on the page)
  are the gradient of their zone and never visible together. Neutral on the board card.
- **Who started it decides who pushes.** A fix the person asks for pushes by itself once QA passes
  it (the click was the approval) and moving the card in between drops that; one `checks.fix`
  started always waits for "Subir el arreglo". The panel says which, in plain words.
- **The dialog** (a `Dialog`, a `Sheet` on a phone) lists the checks the Developer receives, the one
  allowed to fail marked `b-warn` "puede fallar" and left out, what the click means, and the attempts
  used. No checkboxes: the checks are not chosen one by one. Past the limit it says the limit stops
  the decision, not the person.
- **`checks.fix` in Settings → Decisions** is an ordinary acting point, per project and off by default,
  in a group of its own (Alojamiento del código) between Revisión and Avisos: 23 points, 10 groups.
  Two `.dp-note` lines carry the question it asks and what else must hold (attempts per commit,
  room in the flow, the cost limit), with a link to the project's settings, where the attempts live.

### Brand marks: the official logo of a program

Every program Claudio names wears **its own official mark**: the code hosts (GitHub, GitLab), the
issue trackers (a tracker on a host wears the host's mark; YouTrack its own) and the agent (Claude
Code). A name with no mark keeps its monogram.

- **The art is the brand's own file**, never redrawn: Simple Icons (CC0) for GitHub, GitLab
  and Claude; JetBrains'
  brand resources for YouTrack. `packages/ui/src/components/brand-art.ts` holds the paths and says
  where each came from. A brand's mark is its trademark, used to name the program.
- **A light tile in both themes** (`--brand-tile`, a hairline border, `--radius-sm`), and the mark
  in the brand's colour (`--brand-<id>` in `tokens.css`, the one place a brand's hex lives). The
  tile does not follow the theme: a mark reads as the brand draws it, and GitHub's black or
  YouTrack's gradient would not hold on a dark surface.
- **Where**: the code host and tracker rows of Integrations, the project's host line and tracker
  choice, the import dialog's head, the provider rows and the chat badges (`.prov-mark` keeps its
  class, and the mark sits at 20 px there). Beside its label the mark is decoration (`aria-hidden`);
  alone it is an image named by the label.
- **Component**: `BrandMark` (one mark) and `ProgramMark` (the mark, or the monogram when there is
  none). The reference prototypes under `docs/design-system/reference/` were drawn with monograms and
  are not redrawn for this; the app is the reference for the marks.

### Providers: readiness rows, first run, order and binary

Drawn for [multiple agent providers](plans/multi-provider.md) (task `p1` of P0) and waiting for the
owner's validation before P2 builds it. Nothing here is live: no energy border, no loop, and the
only gradients are the ones a screen already had. The rules are under "Providers" in
[claudio-ds.css](design-system/claudio-ds.css).

- **A row (`.prov-row`).** Handle (`.prov-grip`, desktop only), the provider's `.monogram` (a hue that
  is never red, green or cyan; brand logos are third-party art, so none is drawn), its identity
  (`.prov-id`: name, account, then version and path in mono; `.prov-meta.is-prose` where that line is
  a sentence, such as Tailscale's node, with only the literal in `.mono`, wrapping and never cut),
  the state (`.prov-state`: a badge and the reason in plain words under it), the actions
  (`.prov-actions`) and an enable switch. First run uses `.compact`: no handle, no switch, since the
  person is only reading.
- **A state is a status colour with its word**, one each, and the same word everywhere:

  | State | Badge | Word | The one action | Also offered |
  |---|---|---|---|---|
  | `ready` | `b-ok` | Listo | none | |
  | `degraded` | `b-warn` | Con avisos | Actualizar | Seguir así |
  | `signed-out` | `b-warn` | Sin sesión | Iniciar sesión | |
  | `incompatible` | `b-bad` | Incompatible | Elegir binario | Ver instalación |
  | `used-before` | `b-idle` | Usado antes | Elegir binario | Instalar |
  | `not-installed` | plain `.badge` | No instalado | Instalar | |
  | `unknown` | `b-idle` | Sin comprobar | Reintentar | |

  A provider the person switched off says "Desactivado" in the plain badge and is not checked. A
  check that is running is the plain badge with a braille spinner next to "Comprobando"; the rows
  still waiting are `.skeleton` bars.
- **Actions are neutral buttons.** A row never carries the gradient: the page's one primary is
  "Continuar con Claude Code" on first run, and Settings has none. Sign in, Install, Update and
  See install open the vendor's page and carry the external-link icon; in phase 1 only Claude Code's
  sign-in stays inside Claudio.
- **Default and order.** On a desktop, a "Proveedor predeterminado" select on top of the list
  ("Automático" is the first ready one) and the order by dragging `.prov-grip`; the row being
  dragged is `.lifted` and the drop point a 2 px accent line (`.prov-drop`). On a phone one cell,
  "Predeterminado y orden", opens a `Sheet`: a radio for each provider (a 44 px button around
  `.prov-radio`) and up/down buttons, no handle.
- **Binary override.** On a desktop, "Elegir binario" opens a panel under the row (`.prov-bin`, the row
  gets `.open`): a mono path, "Buscar…", "Comprobar y guardar" and "Usar el del PATH". Claudio reads
  the version before saving. On a phone tapping a row opens its `Sheet` with the switch, the same
  field at 16 px and the one primary, "Comprobar y guardar".
- **First run (`.prov-first`).** A full page with no shell, 760 px wide: brand, title at the display
  size, the providers grouped by state (Listos, Sin sesión, Usados antes, Sin instalar), a note that
  Claudio watches the folders, "Volver a comprobar", "Omitir por ahora" and the primary. Gradients:
  the logo and the primary. On a phone the groups become one card and the actions are pinned in
  `.m-foot`.
- **Nothing found** is an `Empty` with the set's `install` illustration (`il-lg` on a desktop, `il-sm`
  on a phone), never a dead end: the primary opens the install page of the first choice and a row
  of chips links to the others.
- **Copy.** "Comprobar" is the check; the glossary's "Actualizar" for Refresh stays for the button
  that re-detects ("Volver a comprobar") only where it says so, and "Actualizar" on a row means the
  provider's own version.

Reference screens: `DesktopProveedores`, `DesktopProveedoresEstados`, `MobileProveedores`,
`MobileProveedoresEstados`,
`DesktopPrimerArranque`, `DesktopPrimerArranqueBuscando`, `DesktopPrimerArranqueVacio` and the three
`MobilePrimerArranque*`. They are generated by `reference/tools/providers.py`, which still draws the multi-provider list
(order, default, several rows) until the screens are redrawn for Claude alone; the web shows one
Claude card.

The setup assistant replaces this first run (see [Setup](#setup-the-assistant-the-sign-in-panel-and-the-secrets-line));
its checking and nothing-found states still draw the Agents step before any sign-in.

### Telemetry: consent and what is sent

Styles in `apps/web/src/styles/telemetry.css` ([plans/telemetry.md](plans/telemetry.md)). Nothing
here is live.

- **A switch with what it sends (`.telemetry-switch`).** The control stays on the first line; its name
  and a muted sentence stack beside it. A switch that cannot be turned on says why in that sentence.
  While a save is on its way a change is ignored, never disabled, so the keyboard keeps its place.
- **The one-time notice on Home (`.telemetry-notice`).** An `.alert-info` with a title, the sentence,
  the usage switch and three answers: quiet, quiet and the plain one that keeps things as they are.
  On a phone they stack, that one first. No gradient.
- **The setup assistant's card (`.telemetry-ask`).** Both switches, and a link button that opens what
  is sent in a dialog, which opens on its heading.
- **Sent reports (`.telemetry-report`).** One row per report under a hairline: when, its kind and
  subject (the subject in mono, wrapped, never cut), and a state badge; only **Sent** is `ok`. It
  opens to the JSON. Narrow rows put the subject under the time.

### Claude Code on the chat page, and its limit block

Claudio drives one agent, so no chat says which agent it runs on: the badge, the provider chip and
the "continued in another provider" divider of Claudio are gone
([plans/claude-only-fork.md](plans/claude-only-fork.md)). Nothing here is live.

- **The limit block (`.prov-limit`).** Inside Claude Code's card (`.prov-state`), under the reason:
  the label "Límite", a state badge, and the age of the reading with where it came from. Then a row
  per window (`.lim-row`): the window (`5 h`, `7 d`, in sans), a usage `.bar`, the percentage and the
  reset time. Bars follow the usage rule: neutral below 60 %, `warn` from 60 %, `bad` from 75 % or on
  the exhausted window.
  - States, each a word with its colour: **Cerca del límite** (`b-warn`), **Límite alcanzado**
    (`b-bad`), **Sin lectura** (`b-idle`, with a sentence instead of bars). With headroom there is no
    badge. An unknown reading is never drawn as good.
- **Cost.** Claude Code reports cost, so the cost block always has a number.

### The CLI canary line on Accounts

One `.card.canary-line` under the account cards, shown only while an account exists: the heading
"Checks for shared accounts" (an `h2` at `--fs-section`, like the other cards) with the CLI version, a
state, the age of the result and **Check again** (**Check now** before the first result;
`.btn-small`, `aria-busy` while it runs so keyboard focus stays on it; absent under "needs a signed-in
account", which only signing in changes). The state is a badge with a word and an icon, never colour alone: **Passed**
(`badge-ok`), **Failed** (`badge-bad`), and **Needs a signed-in account** or **Could not run**
(`badge-warn`: the canary could not say). While a run goes the braille spinner and "Checking…"
replace the badge, in a status region that stays mounted so the outcome is read out. Under the line,
only the checks that did not pass, each a neutral name and a sentence in the person's language ("Project trust: needs a signed-in account"); what the server
observed is English text and stays in the API and the log. The list stays while a run goes on, so
nothing below it moves. It only reports: a failure changes nothing about how accounts work, and the
copy says so (`.canary-row`, `.canary-state`, `.canary-result`, `.canary-detail`, `.canary-check`).

### The same Claude account on two cards

When two accounts are signed in as one Claude account (`Account.sameAs`, [accounts.md](accounts.md)),
the added card carries a warn `Tag` with the `Users` icon and the word "Same account" (the CLI's own
login, which already has the most tags, carries only the notice), and each card has under the head
the notice `.account-notice.is-warn` (the expired-sign-in notice's shape, with a `--warn` rail on
`--warn-soft`: nothing broke, the person tidies up) naming the twins and saying they share one limit.
An added card, never the CLI's own login, offers "Remove duplicate" in its foot, the usual removal
with its confirmation; a twin offers no "Use this account", since preferring one of them changes nothing. A new sign-in that turns out to be an account already here ends in the
sign-in panel's `.signin-result.warn`, with the `Users` icon and the account it is.

### An account's configuration, and a project's account rule

The owner's T9 decisions of [plans/account-configuration-and-project-rules.md](plans/account-configuration-and-project-rules.md)
(2026-11-15). Nothing here is live: no loop, no `--live`.

- **On each account card** (not the default account, which is the source of the shared configuration
  and has no mode), between the meters and the foot: `.account-config`, one line with the label
  "Configuration", the mode in words (**Shared** or **Own**) and a state `Tag` with its word: **In
  sync** (`ok`), **Needs repair** (`warn`), **Conflict** (`bad`). Only problems are listed under it
  (`.account-config-items`): an item in conflict (`.account-config-item.is-conflict`, a 3 px `--bad`
  rail) is its name in mono and two sentences, what this account holds ("This account: its own
  folder") and what the shared one is ("Shared: the history every account uses"), with **Use shared**
  beside them (under them in a card narrower than 340 px). Items waiting for their link, or a switch
  left half-way, are one sentence and one **Repair** at the end of the line. No diff, no item list
  when all is well.
- **Use shared** asks first, with a confirmation that names, in mono inside the sentence, where the
  account's own copy is kept (`.claudio-own/<time>`, from the item's plan route) and says nothing is
  deleted.
- **The mode switch** lives in the card's `⋯` (a `Sheet` on a phone): "Use its own configuration…" or
  "Use the shared configuration…". Its dialog reads the plan route before anything changes: a
  sentence for the mode, **Start from** (`Segmented`: "A copy of the shared one", chosen, or "Empty")
  for a switch to own, then the plan by group (`.config-plan`: copied, linked, kept aside with the
  place in mono, left as they are), names in mono, and "Chat history and agent memory stay shared in
  both modes". History items are never listed unless the switch moves one aside.
- **Where new accounts start** is a field of the accounts settings card (`.rotation-field-wide`, two
  columns so its label stays on one line beside its Changed · Reset slot): `Segmented` Shared · Own,
  with the consequence under it.
- **A reserved account** says so under its meters (`.account-reserve`): "Keeps headroom for
  claudio while it has work".
- **A project's rule** is a `Card` titled "Accounts" in the project's settings, after Lessons, shown
  only with two accounts or more. With no rule: one sentence and **Add a rule**. With one, `PrefRow`s
  saved at each change: **Accounts allowed** (a `Switch` per account; the last one cannot be turned
  off), **Preferred account** (`Select`, "None: your preferred account" first), **Reserve** (a
  `Switch`, then a `NumberInput` 1–30 with the word "points"; the consequence is the threshold it
  gives other projects, through `formatPercent`), and **Stay within one configuration** only while an
  account has its own configuration. A rule that also governs other projects says so above the rows;
  **Remove the rule** sits in the card's head. Controls that are not whole blocks keep to 360 px. On a
  phone, buttons and switch rows are 44 px tall.
- **Plugins of a shared account** that are not the default's: one line under the configuration
  state (`.account-config-plugins`), a `TriangleAlert` and the lead "Plugins differ from the
  default:" in `--warn`, then each `plugin@marketplace` id in mono with "is missing" or "is at another
  version" in `--fg-2`. Warn, never bad: Claudio is bringing them in line. Nothing for an own
  account, or when both lists are empty.
- **MCP sign-ins of a shared account** that need a person: the same line and classes under the
  plugins line, lead "MCP sign-ins differ from the default:" in `--warn`, then each reason's server
  names in one mono span with its sentence in `--fg-2` (once per account, signed in only on this
  account, not copied yet). Warn, never bad; nothing for an own account or when every list is empty.
- **The Add-account dialog** asks, only while a rule lists its accounts, with a bare `Switch` (never
  inside a `Field`, whose label would make a tap on the hint flip it) "Allow it on the projects with
  a rule", off by default, and one muted line under it saying what the current side does
  (`.add-account-rules`).
- The plugins line ends by saying what happens next: "Claudio brings them in line by itself."
- **The chat transcript**: a person's switch to an account of another configuration group reads
  "Switched to work, which has its own configuration" (or "…, which uses the shared configuration");
  the rotation's own move at a limit reads "At the usage limit, moved to work", with the same
  clause. A rule that left no account with room is a `.notice.is-no-room` line, the hourglass and the
  word "Usage limit" in `--warn`: "No account allowed on Shipcast has room until 17:00. Wait for the
  reset, or use another account once." The project is named, never its id.
- **Why this account**: the composer's Account entry carries the choice's basis as its second line
  ("The project's preferred account"), and the chat's own row in the account list the same, with a
  pin the rule ignores named ("The chat is pinned to work, which the project's rule does not allow:
  the pin is ignored").
- **A wait the rule caused**: the `WaitLine`'s reason names the project ("No account allowed on
  Shipcast has room. It goes on by itself when one of them resets.").
- **A chat a restart cut** is not "Stuck": its header's health badge reads **Interrupted** in `warn`
  (`Zap`), the same word, tone and icon as the side panel's outcome badge, beside the warn Resume
  notice; a failed last execution reads **Failed** in `bad` (`TriangleAlert`), as its outcome does.
  Interrupted moved from `bad` to `warn` in the status table on the owner's word (2026-11-15).

### Queued messages over the composer

A message sent while the agent works is a card over the composer (`.chat-queued`) from the moment
the server takes it until the stream says the agent read it ([chat-delivery.md](chat-delivery.md)):
dashed and quiet, one row per message (`.chat-queued-item`, an hourglass and two lines of its text,
the whole of it in a tooltip, or "2 archivos"), in the order they will be read. Quiet comes from the
dashed border, the see-through ground and the muted text, never from `opacity`: a faded card takes
its text under 4.5:1 in the light theme. Nothing here is live: the card waits, and the energy border
stays with the working composer under it.

- **Waiting.** The foot says how many wait ("1 mensaje espera al turno en curso") and offers
  **Enviar ahora**, a neutral `.btn-small`, for the oldest message still in the agent's queue. It goes
  away the moment the agent reads it; the server refuses it after that, and nothing shows. Each
  waiting row has **Retirarlo al cuadro** (an `.icon-btn` with the undo arrow), which takes the
  message back from the agent and puts its words and files back in the box.
- **Held behind a foreground call** (the server lists the message with `blockedBy`: a subagent the
  turn waits on, or a command): ending the turn would end that work too, so the foot names it
  ("Espera a que acabe el agente «…». Interrumpir el turno detiene ese agente") and offers two
  neutral `.btn-small` side by side in `.chat-queued-actions`: **Pasar a segundo plano y entregar**
  first, then **Interrumpir el turno**. They wrap under the sentence on a narrow column.
- **Held** for the process that replaces one on its way out: the same row, and the foot says so
  ("1 mensaje espera a que Claude Code vuelva a arrancar"), with no button.
- **Lost** (`.chat-queued-item.is-lost`): the row's icon is the warn triangle in `--warn`, with
  **Devolverlo al cuadro** (an `.icon-btn`), which puts the words and the files back in the box. The
  foot says why in one sentence. When every row is lost the card itself turns warn (`.chat-queued.is-lost`).
- **A notice** (`.chat-queued-item.is-notice`): a message Claudio or its Supervisor wrote to the
  agent, never the person's. The row leads with who it is from (`.chat-queued-from`, "Pista del
  Supervisor:", "Nota de Claudio:", in `--text`), carries the info icon instead of the hourglass, and
  has only **Descartar** (an `.icon-btn` with ✕), which withdraws it before the agent reads it. A
  notice never gets **Enviar ahora**: that is the person's alone.

### The box and its "+" menu

The message box is an editor (`.composer-editor` holding `.composer-input`, a ProseMirror
contenteditable; [chat-composer.md](chat-composer.md)), drawn exactly where the textarea was: no
border of its own, the composer's card is the field. It grows with the text up to
`min(25dvh, 320px)` and then scrolls; the placeholder is `--text-faint` on the empty first line.
16 px on touch screens, as every input.

- **The "+"** (`.composer-plus`, an `.icon-btn`, 36 px; 44 px on touch) takes the paperclip's place
  at the start of the row. It opens the composer's popover (a `Sheet` on a phone), titled
  "Añadir al mensaje".
- **Menu items** (`.composer-menu-item`): an icon and a word, 36 px rows, `--bg-hover` on hover.
  "Adjuntar archivos", and "Comandos y skills" when the CLI reported any.
- **Servers and connectors** (`.composer-menu-section`, a `.section-label` heading over a hairline):
  one row per server (`.composer-server`, at least 44 px): a plug icon for a server and a cloud for a
  connector, the name in 13 px semibold, then a meta line with the status as a `.tag` (`ok` connected,
  `warn` needs-auth, `bad` failed, `muted` pending and disabled; said in words, "Conectado", "Necesita autorización"),
  "conector" for a connector and the tool count. A connector waiting for its authorisation
  adds the link "Cómo autorizarlo" in `--accent` (`.composer-server-link`), a target of 24 px on a
  desktop and 44 px on a coarse pointer. It wraps to a line of its own and its box grows upward over
  the tag line above it (the tag is not a control), so the row keeps its height (2026-10-20). The row ends with a `Switch`. A server switched off
  dims its name and icon to `--text-faint` (`.composer-server.is-off`). One sentence in `.small.muted`
  under the list says the switch also applies to new chats in the folder.
- **Claudio's own server** (`.composer-servers-claudio`) comes first in the Servers panel, apart from
  the CLI's list by a hairline, wherever the chat offers it (never the assistant's chat, never another
  agent's): `BrandMark` at 16 px, "Claudio" in `--fs-body` `--fw-strong`
  (`.composer-servers-claudio-name`), a one-line summary in `.small.muted`, then the status line
  (`.composer-servers-claudio-status`): the tool count and a sentence-case `.tag` ("Conectado" ok,
  "Conectando" muted with the braille spinner, "Falló" bad). The status line keeps a badge's height
  while the switch is off, so switching it on shifts nothing. Under the row, only when the chat runs
  with permission checks off, a `--warn` line with `TriangleAlert` (`.composer-servers-claudio-warn`).
  Every summary of the panel (the "+" menu's Servers row, the status line's MCP chip and the options
  popover) counts Claudio's row as one switch, on when it is on, so they never disagree with the panel.
- **The options popover's link rows.** The live chat's popover shows the preset and the MCP servers as
  `.link-btn` rows ("Sin preset · Ver reglas ›", "2 de 3 activos ›") that open the inspector's
  Environment tab and the Servers panel; each is at least 24 px tall on a desktop and 44 px on a
  coarse pointer. Closing the panel opened this way gives focus back to the status line's button.
- Nothing in the menu moves: it is configuration, not something running.

### The streaming answer, the composer's place, and one composer everywhere

Three rules the owner's R16 ([requests.md](requests.md)) settled, for every chat and every screen
that starts one:

- **A streaming answer is painted at full colour.** The block Claude is writing
  (`.msg-streaming` › `.streaming-text`) uses the same colours as the stored message it becomes:
  prose, inline code and code blocks keep ≥ 4.5:1 in both themes from the first character. The only
  muted, moving part is the live mark, the caret after the last block (`.streaming-text >
  :last-child::after`, hidden after a code block); it stops with every other loop under the motion
  levels. No fade, opacity or `color-mix` of the text while it arrives: the fade of the newest words
  (CHAT-9) is removed, since at any fraction of its colour the faintest text fails 4.5:1.
- **The composer sits right under the last message.** Nothing after the conversation in
  `.run-scroll` reserves height: no spacer to pin the question at the top of the view, no
  `min-height` on the live tail. A send follows the end of the conversation. CHAT-14's turn spacer is
  removed for this.
- **One composer.** Every box that sends a prompt to Claude is the `@claudio/chat-ui` composer:
  a chat's `Composer`, and `StartComposer` for a screen with no chat yet (the Claudio assistant's
  entry). Both draw the same `ComposerBox`: the card, the editor, the send button, the line of chips
  (`.composer-foot`) and the keys hint. A screen hides only what it cannot use (the entry hides the
  "+", the stop button, the queue and the permission chip) and never restyles the rest; its own
  chips go first in the line, and model and effort sit behind the chips, in the options popover (a
  `Sheet` on a phone). `StartComposer` never takes the energy border, since nothing runs yet.

### Context control: the breakdown, the compact confirmation and the divider

Three variants and one line of rule; the plan is [plans/context-control.md](plans/context-control.md).
None of them moves, and none is a status.

- **The inspector's context section** keeps its ring and its figures and gains one quiet line under
  them ("Compactado hace 3 min · 142k → 18k", `--fs-small`, `--text-muted`) and two `.btn.btn-small`:
  **Desglose** and **Compactar ahora**. Compact now is neutral and **never the gradient**: it is a paid
  turn and not what the screen is about. A button that cannot be used keeps `aria-disabled` (so its
  reason, on a `Tooltip` and in `aria-description`, can be read) and dims; while a compaction runs it
  reads "Compactando…" with the braille spinner. The confirmation's and the panel's own button is
  `.btn.btn-strong`: the neutral button with a stronger border and weight, never `.btn-primary`.
- **`.ctx-breakdown`** is the panel's layout: a `Dialog` (720 px) on a desktop, a `Sheet` on a phone,
  one column of sections separated by 18 px.
  - *Head*: the model id in mono, "N de M tokens" in sans and tabular, then the share as a usage bar
    (`.meter-track` + `.meter-fill`: neutral below 60 %, warn from 60 %, bad from 75 % or over the
    window, where the bar is full and the words "N tokens por encima" say how far). The fill does not
    animate on a refetch.
  - *Categories*: a captioned table, name (translated by `key`, else the CLI's name in mono), tokens
    and share (`<1 %` for what is there but small). Free space and the compaction reserve come last
    and muted; `deferred` rows sit in their own group "Fuera de la ventana", outside every sum.
  - *MCP*: warnings first, each a `.tag` `warn` with the triangle and a word ("Muchas herramientas
    MCP (93)"); then one row per server, most tokens first, with the same `Switch` and cache key as
    the composer's `+` menu (`.ctx-server`, at least 44 px). Twelve rows show; the rest fold.
  - *Memory files, agents, skills, commands, messages*: small `.kv` lists; a path is cut in the
    middle in mono, whole in its title and the copy button's label.
  - *Foot*: "Contado con estimación" and **Contar con exactitud** (disabled while the chat works, with
    the reason), and the one **Compactar ahora**.
- **`.bar-mark`** is a threshold tick on a usage bar: a 2 px line in `--text`, `aria-hidden`, positioned
  by `left` inside a `position: relative` wrapper (`.ctx-bar`), with the same fact in words beside it
  ("Claude Code compacta solo al 92 %"; "La compactación automática está desactivada" when the CLI says
  so). **The breakdown's bar carries it whenever the CLI reports its auto-compaction point**, so the person
  sees where the CLI will compact even though the bar itself follows the 60 % / 75 % thresholds.
- **The compact confirmation** (`.compact-form`): a paragraph that says the turn is paid and about how
  big the context is, **Qué conservar (opcional)** (a native `textarea`, 16 px on touch, a tabular counter
  "0 / 500", the placeholder an example), **Guardar el resumen como nota de sesión** (a `Switch`,
  on), then **Cancelar** and **Compactar** (`.btn-strong`). A refusal stays in the dialog as an
  `ErrorBox`; success closes it and a toast says "Compactando…".
- **`.compaction-divider`** is the transcript's line for a compaction: a hairline across the column
  with its sentence centred in `--fs-small`, `--text-muted` ("Compactado · a mano · 142k → 18k tokens
  · 14:02"; "automático" for the CLI's own; "142k →" alone when the CLI gave no figure after). It is
  `role="separator"` with the whole line as its `aria-label`, takes no status colour and never moves;
  narrow, the sentence wraps to a second line. Under it a `Collapsible` "Ver el resumen con el que
  sigue la conversación" holds the summary as Markdown and **Guardar como nota** (`.btn.btn-small`,
  hidden once it is a note). It is never a message: no avatar, no message menu. A failed compaction is
  the existing notice row in `bad` with its icon and the words "No se ha podido compactar".
- **Session notes** (`.insp-notes`, in the inspector's Summary tab) are `Collapsible` rows: the date
  and where the note came from in mono, its first line, then the Markdown, **Copiar**, **Añadir al
  diario** (only with a project) and **Eliminar** in a `⋯`. A pending note shows the ring spinner and
  "Escribiendo la nota…"; a failed one the `bad` tag. Empty is one `.small.muted` sentence and no
  illustration: the section sits beside content.

### The chat at a limit

The banner (`.lim`) sits above the composer of a chat whose limit was reached. A warn panel: the warn
icon, the title ("Claude Code ha llegado a su límite de 5 horas"; the window is named in words,
"semanal" for the weekly one), the reset time in sans ("Se restablece a las 14:05 · en 2 h 10 min", or "No
se sabe cuándo se restablece · última lectura hace 12 min"), and the one action, **Esperar al
reinicio**, which holds the chat until the reset (`POST /chats/:id/wait`). While it waits the banner
says so and offers **Dejar de esperar**, neutral. Nothing moves to another agent. The page's one
primary stays the composer's. Reference screens: `DesktopChatEspera` and its
`MobileChat…` twins.

### Tool rows and live branches

Drawn on 2026-10-16 for [plans/tool-rows-and-live-branches.md](plans/tool-rows-and-live-branches.md)
(§3 there is the full specification). Reference screens: `DesktopChatLlamadas`, `DesktopChatLlamadasMas`,
`MobileChatLlamadas`, `MobileChatLlamadasMas` (opened tool rows) and `DesktopChatEnMarcha`,
`MobileChatEnMarcha`, `MobileChatEnMarchaLista` (what is running), generated by `reference/tools/live.py`;
the classes are the last section of `claudio-ds.css`.

- **An opened tool call is a lens, not a JSON dump.** The folded line stays as it is (icon, tool name,
  hint, "ha fallado" when it failed, the outcome rail). Opened, `.call-body` holds one or two zones
  headed by a section label in sans (`--fs-small`, `--fw-strong`; `.call-label`: "Llamada", "Resultado", or "Cambio" for an edit),
  and a quiet `.call-raw` ("En bruto") at the end that swaps the lens for the raw input and text. A
  `Bash` shows its command as shell code, its stdout as a terminal block (`.call-term`) and its stderr
  as its own block, headed "Errores" in `--bad` (`.call-stderr`) only when the call failed and
  "Salida de error" in neutral colours (`.call-stderr-neutral`) otherwise; the CLI's "Shell cwd was
  reset" notice is not stderr but a muted `.call-note` line under the output ("La shell volvió a
  {{path}}": the sentence in sans, only the path in mono, cut in the middle, its full text in a
  `Tooltip` that wraps it inside the bubble), and the output never repeats the stderr tail; a `Read` shows the file as code from its start
  line; an `Edit` or `Write` shows the unified diff the CLI recorded, through the comparator (§5);
  `Grep` and `Glob` a list of paths (`.call-files`); `WebFetch` and `WebSearch` the answer as Markdown;
  an `Agent` its kind, model and "en segundo plano" as badges, its prompt behind a fold, and its
  report or, for a background one, "Lanzado en segundo plano" with the branch card; a planning tool
  its checklist. Every MCP tool and anything unknown takes the generic lens: the input as a field list
  (`.call-fields`) and the result read for what it is (a JSON tree `.call-tree`, Markdown, or plain
  text). Long bodies are capped and offer "Mostrar las N líneas" (`.call-more`).
- **Images and PDFs a tool gave back** are drawn in the result with the attachments' own pieces: the
  thumbnail box (`.attachment-thumb`, 240 × 180, taken before the image loads) and the file chip, both
  opening the viewer with the whole step's set. An image that will not load says so in the same box
  (`.attachment-thumb.is-missing`, muted). Nothing opens by itself: they are inside the opened row
  ([Tool rows](chat-tool-rows-and-branches.md#images-and-pdfs-a-tool-gave-back)).
- **The strip** (`.chat-branches`) sits between the conversation and the composer, only while a
  subagent, a background command or a workflow runs (or ended under 5 s ago). Folded by default and
  remembered (`claudio-chat-branches` in `localStorage`): one line (`.chat-branches-bar`, 32 px; 44 px
  on a phone), the braille spinner, the count ("2 agentes · 1 tarea en segundo plano") and the newest
  activity in mono with its verb in `--live`. Opened, a list of rows (`.chat-branch-row`, 28 px) with
  the state (spinner, or the word "terminado" / "ha fallado" / "detenido" with its icon and colour),
  the kind as a badge, the description, the subagent's own activity line and its clock; a branch
  a subagent launched is nested under it (`.is-nested`). The whole row opens the branch's panel. On a
  phone the list is a `Sheet` titled "En marcha" with 48 px rows. Neutral surface (`--bg-2`, a
  hairline), no gradient, no energy: the composer keeps the screen's energy border.
- **A branch card** (`.chat-launch`, generalised from the workflow card: `.is-agent`, `.is-task`,
  `.is-workflow`) sits under the step whose call started it, matched by the agent id or the task id
  the CLI recorded: an icon mark, the description, a state line (spinner or the final word, then
  `type · model · effort` for a subagent, the command for a task, what it is doing, the clock) and
  "Abrir". The model is the CLI's name for it in sans, or its id in mono where the list has no name;
  the effort is the effort picker's word; each is left out when nothing reported it. Narrower than
  30 rem the line is two ([Tool rows and live branches](chat-tool-rows-and-branches.md)): what the
  agent is, then what it is doing and the clock. A long model id is cut in the middle (`MiddleCut`,
  full text in its title), the effort and the clock never give way, and no separator ends a line. Running, it carries the live rail; it never takes a
  gradient, the workflow card included. It stays once the branch ended: it is the record.
- **A subagent's own line.** Core keeps an activity tracker per running sidechain, so a subagent reads
  "leyendo `packages/core/src/chats.ts`" in the strip, in its card, in the inspector's Branches card
  and in its panel.
- Motion: the braille spinner only, still under `subtle`/`off`. Status colour always beside a word.
  Text contrast in both themes checked with `tools/check.mjs` on the seven screens (0 findings).

### Steps on a timeline

Drawn on 2026-12-22 for [plans/chat-3d-steps.md](plans/chat-3d-steps.md) (§1 to §4 there are the
full specification). Reference screens: `DesktopChatPasos` (a live turn), `DesktopChatPasosAbierto`
(an opened step, a failed check and a permission wait), `DesktopChatPasosHecho` (folded turns and the
Activity tab's commands), `MobileChatPasos` and `MobileChatPasosBarra`, generated by
`reference/tools/steps.py`. The classes are section 24 of `claudio-ds.css`. The pieces in the
screens are images drawn by a port of the prototype's engine to three's `WebGLRenderer` on a
hardware GPU, not by the prototype page, whose WebGPU build lit some pieces with another piece's
light ([reports/chat-steps-s0.md](reports/chat-steps-s0.md) §2.3). The prototype itself stays as
the source in `previews/chat-steps/` (with a README).

- **A step is a small piece beside a one-line title.** The agent's work is a vertical timeline: each
  step is `article.msg.msg-step[data-step-kind][data-step-state]`, with `.step-piece` (the picture,
  `aria-hidden`), `.step-title`, `.step-facts` and, for the live step, `.step-clock` and a sub-line
  (`.step-live`: the verb in `--live`, the target in mono). The hairline is the row's own
  `::before` in `--line-3`, so it runs on across virtualised rows, and it never grows with progress.
  The seven kinds are `understand`, `build`, `fix`, `test`, `help`, `wait` and `deliver`.
- **Opening a step shows today's tool rows.** The trigger is still the `Collapsible`'s
  `.collapsible-trigger[data-state]`, the body still `.step-parts` holding the same `.call-row`s,
  diffs and media. Only the title changed: the piece, the title, the facts and the clock replace the
  icon and the tool badges. The live step is closed and shows its sub-line; a step blocked by a guard
  opens by itself.
- **A finished turn folds into one line** (`.turn-fold`, a button with `aria-expanded`): the piece
  of its last step, an outcome title ("Cambiados 3 archivos") and "· N pasos, duración". Failed and
  interrupted turns never fold. A short prose line between two steps is drawn muted before the next
  one (`.step-say`); long prose and the turn's answer never fold.
- **Titles.** `--fs-body`. The live step's title is `--fg` at `--fw-strong`; a finished one is
  `--fg-2` at regular weight, and the weight never changes with the pointer or the selection. Facts
  and the clock are `--fs-small` and tabular. Mono only on the literal target (a file, a command, an
  agent's name).
- **A failure says so in words.** A failed check reads "Ha fallado una comprobación" with "2 de 5
  fallan" in `--bad`; a call that failed inside a step that did not reads "N llamadas han fallado".
  Only a check has a red picture. An interrupted step reads "Interrumpido" in `--warn` and keeps a
  graphite piece, because only a failure keeps colour.
- **The bar over the composer** keeps its model and classes. The braille spinner of the folded bar
  becomes the piece of the newest live branch, and each row of the opened list leads with its
  branch's piece (28 px; 36 and 40 px on a phone). A finished row shows a still piece for its 5 s of
  grace.
- **The Activity tab's "Comandos de este turno"** (`.act-turn`): every call of the current turn
  under its step's title, the exact command in mono, uncut and wrapping, its outcome word and its
  time. It is where the exact commands live; the timeline never prints them.
- **Light means work.** A piece is lit only while its step is live: the light is `--piece-light`,
  the live verb beside it is `--live`. Finished pieces are matte graphite, a failure keeps its red and a
  wait keeps its amber. At most four pieces move at once: the live step and up to three in the bar.
  The live step carries neither the energy border nor `.live-rail`: its light already says it, and
  the energy border stays on the working composer.
- **Motion.** One transition only: a step entering rises 8 px with its opacity (`--dur-slow`,
  `--ease-out`, no overshoot), and a piece's scale eases between finished (62 %) and live (80 %).
  The engine's own smoothing is exponential. Under `[data-motion='subtle']`, `[data-motion='off']`,
  reduced motion and in a hidden tab no piece animates: a lit, still frame is drawn instead.
- **Phone.** The gutter is 60 px and the piece box 62 px, the trigger is at least 44 px high, titles
  cut with an ellipsis and keep their full text in a `title`, the bar is the existing 44 px bar and
  its list a `Sheet`, and the Activity list sits in the inspector's `Sheet`.
- **Accessibility.** Every canvas and image is `aria-hidden` with no `alt`; the title, facts and
  clock are the trigger's accessible name; the live step announces its title once through one polite
  `role="status"` per page. Contrast of the five screens, both themes, checked with `tools/check.mjs`:
  0 findings.
- **Illustrations with baked colour are the exception to "colour from classes" (§4).** The static
  images behind the pieces carry their colour in the pixels, so a hash of the `--piece-*` values and
  of the engine's source guards them against going stale.

### Agent messages and Claudio's system rows

Drawn for [plans/agent-messages.md](plans/agent-messages.md) ("Design"). No reference screen of its
own: it sits in the transcript of `DesktopChatEnMarcha` and `DesktopChatLlamadas`, and in the
subagent drawer. The classes are in `packages/chat-ui/src/styles/transcript.css` and in the "Agent
messages" section of `claudio-ds.css`; the components are `AgentMessageCard`, `SystemRow` and
`RelayRow` in `packages/chat-ui/src/components/AgentMessages.tsx`.

- **The agent message card** (`.agent-msg`): a message one agent sent another, never a bubble. Full
  width of the message column, `--bg-2`, a hairline, `--radius-lg`, padding 10 × 14 (10 × 12 on a
  phone), and the violet `--accent-2` rail of `.msg-sidechain`, the colour that marks agents. Nothing
  on it moves. The head (`.agent-msg-head`, `--fs-small`) reads `glyph · sender → receiver · tag ·
  time`: the agent glyph and the arrow in `--text-faint`, each name (`.agent-msg-name`) in
  `--fw-strong`, cut with an ellipsis; a subagent another view is about is a `.link-btn` that opens
  it (a 44 px target on a phone), the lead ("Principal"), the person ("Tú") and the subagent the
  view is about stay text. A hand-back carries `Tag tone="info"` "Informe final"; a `SendMessage`
  that did not go out says "No entregado" in `--bad` with its icon (`.agent-msg-not-sent`) and the
  CLI's reason under the body (`.agent-msg-reason`). A marker Claude Code put at the head of the words (an empty tag such as `<artifact-content-authored-by-others/>` with its sentence, or a `[harness: …]` line) is never shown raw: it becomes one quiet line under the head (`.agent-msg-note`, an `Info` icon in `--info` and `--fs-small` muted text) saying what it means, "Reenvía contenido escrito por otras personas, como datos.". The same line sits above a tool's result that carried the marker (the output itself stays verbatim), and the one-line summary of a result and an `Agent` report never show the marker. The time is right, tabular. The body
  (`.agent-msg-body`) is Markdown, folded to three lines (`.is-clamped`, no gradient mask) with
  "Ver todo" / "Ver menos" (`.agent-msg-more`) below when it is longer. The same card shows what an
  agent received (its own row in the transcript, `.msg-agent`) and what the lead sent (under the step
  that made it, as a branch card is); the step row keeps the lens `→ <receiver> · <summary>`, and a
  `ListAgents` row reads "Agentes disponibles (n)".
- **The system row** (`.sys-msg`): what Claudio or its Supervisor wrote, outside the bubbles, in the
  `.notice` rhythm: `padding: 6px 0`, a top hairline, `--fs-small`, one line of `ClaudioGlyph` in
  `--info`, the label (`.sys-msg-label`, `--fw-strong` `--text-muted`: "Claudio · automático",
  "Supervisor", "Cancelaste un comando", "Claudio canceló un comando"), the words without the English
  prefix (`.sys-msg-words`, first line, ellipsis) and the time right in `--text-faint`. With more than
  one line, and always for a hint, the line is a fold (`.sys-msg-fold`) holding "Lo que recibió el
  agente" and the exact text, prefix included, in the body font (`.sys-msg-text`, `pre-wrap`). No
  status colour: it informs. In the lead's transcript a message the person wrote to a subagent is a
  `RelayRow` ("Tú → E2: <first line>", `.sys-msg-relay`), which never folds: the name is a button.
- **The subagent composer** (`.agent-composer`): the footer of a subagent's drawer, outside
  `.detail-scroll`, for a subagent only (a workflow agent stays read only). `--bg-1`, a top hairline,
  padding 12 × 16. It holds the queued cards of that subagent's messages (`QueuedCards`, filtered by
  `to.agentId`; the chat's own queue leaves them out), the chat's box (`ComposerBox`, with the same
  send button and Enter / Shift+Enter, without the "+" menu and the status chips) and one note line
  (`.agent-composer-note`, `--fs-small` `--text-faint`) under it. The note is the state: "Llega
  directamente a este subagente; el agente principal no lo ve" while it runs, "Ha terminado: tu mensaje
  lo reanudará" when it ended, and the box is disabled with "Lo paraste tú, así que no se puede
  reanudar" or "El chat no está en marcha". A message the bridge could not carry stays as a lost card
  that says "Claudio no ha podido hablar con este chat" and offers "Enviar a través del principal" (a
  hint to the lead) and "Descartar". It never takes the energy border: the chat's composer may have it
  on the same screen. On a phone the drawer fills the screen, the box input is 16 px and the card's buttons
  are 44 px high; a lost card's buttons move under its words, which are shown in full.
- **The person's hint**: the `.msg-user` bubble without its prefix, with `Tag tone="info"` "Pista"
  in its head. A bubble's head is said to screen readers only; `.msg-head.is-shown` draws it when it
  carries the tag, or the "Tú → E2" route (`.agent-msg-route`) of a message the person wrote straight
  to a subagent, drawn in that subagent's transcript.

### Integrations: the code hosts' CLIs

Drawn for [code hosts](plans/code-hosts.md) (task `p1` of P0) and waiting for the owner's validation
before P2 builds it. Connections is a settings group of its own (its Code hosts section), and it
reuses the provider pieces: `.prov-row.compact`, `.prov-cell`, `.prov-bin`, the badges and the
`Empty`. The only new rule is `.host-known`.

- **A row** is one CLI: the host's `.monogram` (GitHub `GH`, GitLab `GL`; no brand art), its name
  with `PR #12` or `MR !12` in mono (the noun and number follow the host, here and everywhere),
  `gh 2.92.0 · path` in mono, the state and, under it, the reason in plain words.
- **The hosts a CLI knows (`.host-known`)** sit under the reason: a `t-label`, then one line per host
  with its name in mono and the account, or a `b-warn` "Sin sesión" badge when the CLI has none.
- **A state is a status colour with its word**, and the one action of each is neutral:

  | State | Badge | Word | The one action | Also offered |
  |---|---|---|---|---|
  | `ready` | `b-ok` | Listo | none | |
  | `degraded` (version untested) | `b-warn` | Con avisos | Elegir binario | |
  | `signed-out` | `b-warn` | Sin sesión | Cómo iniciar sesión ↗ | |
  | `incompatible` | `b-bad` | Incompatible | Actualizar ↗ | Elegir binario |
  | `not-installed` | plain `.badge` | No instalado | Ver instalación ↗ | Elegir binario |
  | `unknown` | `b-idle` | Sin comprobar | Reintentar | |
  | checking | plain `.badge` with the braille spinner | Comprobando | none | |

  Sign-in, Install and Update open the vendor's page (external-link icon); a remedy is never a
  command to copy. The checking rows show `.skeleton` bars until their turn.
- **Binary override.** "Elegir binario" opens the `.prov-bin` panel under the row on a desktop and a
  `Sheet` on a phone (the field at 16 px, "Comprobar y guardar" as the one primary). Claudio reads the
  version before saving and refuses one below the CLI's minimum.
- **Nothing installed** is an `Empty` with the set's `cli-missing` illustration (`il-warn`), the
  screen's only one and with no rows next to it: the primary opens the install page of `gh`, and
  chips link to `glab` and to the binary override.
- **Gradients.** The list card carries `.grad-border` (it is what the screen is about); the phone's
  Sheet and the empty state each add their one primary. Nothing here is live except the checking
  spinner.

Reference screens: `DesktopIntegraciones` (GitHub ready with `github.com` and an enterprise host,
GitLab degraded with its binary override open), `DesktopIntegracionesEstados` (incompatible, signed
out on a self-managed host, not installed, unknown and checking), `DesktopIntegracionesVacio`,
`MobileIntegraciones`, `MobileIntegracionesEstados`, `MobileIntegracionesSinInstalar`,
`MobileIntegracionesVacio` and `MobileIntegracionesBinario`. They are generated by
`reference/tools/hosts.py`.

### Integrations: the issue trackers

Drawn for [code hosts](plans/code-hosts.md) (task `t-p1` of phase 5 P0) and waiting for the owner's
validation. It is a second card on the same Settings → Connections page, under the hosts' card, and
it adds no CSS: `.prov-row.compact`, `.prov-cell`, `.prov-bin`, the badges and `.monogram` do all of it.

- **Three rows** (GitHub Issues, GitLab Issues, YouTrack), each with its `.monogram` (`GH`,
  `GL`, `YT`; a hue that is never red, green or cyan, no brand art), its name with an example
  key in mono (`#12`, `PROJ-12`), the CLI it goes through in mono, the state and the reason.
  The card carries `.grad-border` (it is what the screen is about); the hosts' card above it does not.
- **GitHub Issues and GitLab Issues** reuse their host's CLI and readiness, so their state is the
  host's said in the tracker's words, with the same words and badges as the hosts' table. Their one
  action is the host table's: "Elegir binario" is always allowed (ghost when the row is ready), and
  the other states add Cómo iniciar sesión ↗, Actualizar ↗, Ver instalación ↗ or Reintentar. The
  override panel is `.prov-bin`, and its field is empty by default: empty means "the same program as
  the host".
- **A tracker listed before its CLI is recorded** has the plain badge "Aún no disponible" (no
  status colour: there is nothing to colour), an honest sentence, `unknown · not-recorded` in mono
  (on a desktop; the phone drops it) and **no action**. None is listed today.
- **YouTrack** (built 2026-10-07, [trackers.md](trackers.md#youtrack)) has a CLI of its own and the
  access Claudio keeps, so its state is its own: "Sin sesión" (warn) with "Indica a Claudio la
  dirección…" while nothing is saved or the token is refused, "Listo" naming the instance and the
  account once the instance answers. Its remedy is **Conectar**, which opens the access form under
  the row in the same `.prov-bin` panel as the binary override (on a phone, a `Sheet`): the address
  and the permanent token as mono fields, each with its hint, the token a password field that never
  shows the saved value ("Guardado · déjalo vacío para conservarlo"), a line that says whether it is
  kept encrypted or in a 0600 file, "Comprobar y guardar" (the panel's one button, primary only in
  the Sheet), Cancelar and "Olvidar acceso" (`.btn-danger`: it removes something). Once ready the
  same button reads "Cambiar acceso", ghost, before "Elegir binario". No new class.
- **Phone.** The trackers' section as `.prov-cell`s, the override as a `Sheet` with its field at 16 px
  and "Comprobar y guardar" as its one primary; every target is 44 px.
- **Gradients and motion.** One gradient surface per screen (the card's border; the Sheet's primary
  replaces nothing, the card behind it is the other). Nothing is live except the checking spinner.

Reference screens: `DesktopIntegracionesTrackers` (both hosts ready above GitHub Issues and GitLab
Issues ready, YouTrack not available, as drawn before YouTrack was built), `DesktopIntegracionesTrackersEstados` (incompatible
with its override open, signed out, not installed, unknown and checking), `MobileIntegracionesTrackers`,
`MobileIntegracionesTrackersEstados`, `MobileIntegracionesTrackersSinInstalar` and
`MobileIntegracionesTrackersBinario`. They are generated by `reference/tools/trackers.py`.

### Integrations: webhooks

Drawn for [code hosts](plans/code-hosts.md) (task `w-p1` of phase 6 P0) and waiting for the owner's
validation. It is a card on the Settings → Connections page, under the trackers', one row per project
that has a host. The rows are the providers' (`.prov-row.compact`, `.prov-cell`); three small rules are
new, in `claudio-ds.css`: `.hook-origin` (the strip under the card's head), `.hook-facts` (mono
`label · value` lines under a reason) and `.hook-events` (the list of events in the register dialog).

- **The strip (`.hook-origin`)** says where the hosts deliver: the public address in mono with an
  `ok` "Abierta" badge. With no public address it turns into a warn strip that says why (the tunnel
  only reaches the tailnet), with no button, since there is nothing to open; no row offers Register
  while it is there.
- **A row** is a project: the host's `.monogram`, the project's name with `PR #12` or `MR !12` in
  mono, the repository, the state with its word, a reason in plain words and the facts: the last
  delivery, the host's last response, where a stale hook points, and the pacer's cadence ("lectura ·
  cada 15 min" with a healthy hook, "cada 2 min" without). Every button is neutral.

  | State | Badge | Word | Buttons |
  |---|---|---|---|
  | active | `b-ok` | Activo | Probar · Quitar |
  | failing (the host's last answer was an error) | `b-bad` | Con fallos | Probar · Quitar |
  | stale (it points to an old address) | `b-warn` | Dirección antigua | Apuntar a la dirección actual · Quitar |
  | off | plain `.badge` | Apagado | Registrar… |
  | not available yet (GitLab) | plain `.badge` | Aún no disponible | none |
  | registering (a call to the host is in flight) | plain `.badge` with the braille spinner | Registrando | none |

  An active hook Claudio re-pointed by itself says so in its facts ("apuntado de nuevo · por Claudio ·
  hace 4 min"). With no public address a hook that had one is stale and offers only Quitar, and an off
  row offers nothing.
- **GitLab** has the same row, states and buttons as GitHub: its registration, test, removal and
  re-pointing are recorded (`w0`), so the screen needs nothing of its own. The dialog lists GitLab's four
  events (`merge_requests_events`, `pipeline_events`, `note_events`, `issues_events`) in place of the nine.
- **No redelivery on GitHub.** It needs a scope Claudio does not ask for, so the screen has no button
  for it and never offers a command to copy.
- **The register dialog** lists the address (read-only, with copy), the nine events in mono with what
  each means, and a note on the secret: Claudio generates it, it is shown to nobody, and an existing
  hook with this address is adopted. On a phone it is a `Sheet`, the events as a plain list (no
  checkboxes: they are not chosen), the address wrapped, the copy button 44 px and "Registrar webhook"
  the one primary.
- **A refusal and a removal.** When GitHub refuses the registration (a 404, which is how it answers a
  token without admin rights) the dialog stays open with a `callout-warn` on top saying why, and its
  primary reads "Volver a intentarlo". "Quitar" asks first, in a small dialog (a `Sheet` on a phone)
  whose action is `btn-danger`, the only red in the flow.
- **Gradients and motion.** One gradient surface per screen: the card's border, or the dialog's
  primary while it is open (the card drops its border then). Nothing here is live: a webhook is not a
  running agent.

Reference screens: `DesktopIntegracionesWebhooks` (active, off and GitLab not available),
`DesktopIntegracionesWebhooksRegistrar`, `…SinPermiso`, `…Quitar`, `DesktopIntegracionesWebhooksEstados` (failing, stale and
re-pointed), `DesktopIntegracionesWebhooksSinDireccion`, and on a phone `MobileIntegracionesWebhooks`,
`…Registrar`, `…SinPermiso`, `…Quitar`, `…Estados`, `…Reapuntado` and `…SinDireccion`. They are generated by
`reference/tools/webhooks.py`.

### Host line: where a project's code lives

Drawn for [code hosts](plans/code-hosts.md) (task `p2` of P0) and waiting for the owner's validation
before phase 2 builds it. Nothing here is live: no energy border, no loop, no gradient.

- **One line (`.host-line`), in the project's settings.** The host's `.monogram` (GH, GL; a hue that
  is never red, green or cyan, and no brand logo, which is third-party art), then `hostname/path` in
  mono (`.host-path`, the hostname in the text colour and the path a step lighter), and under it the
  CLI with its version and the account in mono. A host no CLI knows has the `git` icon in a neutral
  square, because there is no host to give a monogram to. The readiness word is a badge to the right.
- **Detected, never chosen.** The host comes from the `origin` remote, so there is no picker and no
  field: the card's header says so, and a hint names what a change request is called there: PR and
  `#12` on GitHub, MR and `!12` on GitLab.
- **The readiness word.** `b-ok` "Listo" when the CLI is signed in on that host; `b-warn` "Sin sesión"
  for `cli-signed-out` and `b-warn` "No disponible" for `unsupported-host`. A word always, never a
  colour alone. The plain reason sits under the row (`.host-line-why`) with **one** action, a link
  or a Claudio action and never a command to copy: "Ir a Integraciones" for an unsupported host,
  "Ver cómo iniciar sesión" (the sign-in docs) for a signed-out CLI. A ready line has no action.
- **Phone.** `.host-line.stacked`: the reason and the action stack under the row, the action is a
  44 px button, and the card is a section called "Repositorio" between General and Modules.

Reference screens: `DesktopProyectoAjustes`, `MobileProyectoAjustes` and the states sheet
`DSIntegraciones` (GitHub ready; self-managed GitLab ready; unsupported host; CLI signed out, each
beside its phone counterpart). Generated by `reference/tools/projects.py` and `hosts.py`.

### The project's tracker

Drawn for [code hosts](plans/code-hosts.md) (task `t-p2` of phase 5 P0) and waiting for the owner's
validation before P2 builds it. Nothing here is live: no energy border, no loop; the page's one
gradient is its Save.

- **A card "Incidencias" in the project's settings**, under the host line, with the choice, the scope,
  the query and the status mapping. It is optional: "Ninguno" is a choice, and the first one a project has.
- **The choice (`.trk-opts`, `.trk-opt`)** is a radio row per tracker: monogram (GH, GL, JI, YT; a hue
  that is never red, green or cyan), name, the readiness badge and one plain line. Only a ready
  tracker can be picked; the others stay in the list with their reason in words, `aria-disabled`, so
  the person sees what exists. GitHub Issues and GitLab Issues reuse the host's CLI and need the
  project's host to be theirs ("No disponible" otherwise). YouTrack works on any project once its
  access is saved, and says so in its own words when it is not. A tracker whose CLI is not recorded would be
  `b-idle` "Sin comprobar" with the reason `not-recorded`, with no action. A saved choice
  that is not ready stays marked and says so with a `.callout-warn` and one action, "Ir a Integraciones".
- **Scope and query** are mono fields. Scope is the repository (the host's own by default), or
  YouTrack's project short name (`PROJ`); the query is the tracker's own search, in GitHub's syntax,
  as free text for GitLab, or in YouTrack's query language.
- **YouTrack's mapping** is a mono text field per column instead of the select, since each project
  names its own States; the placeholders are the names a new YouTrack project has, and the hint says
  every column writes and is read back.
- **The mapping (`.trk-map`)** is one select (`.select` with a chevron, `.trk-sel`) per board column,
  Claudio's side first. GitHub and GitLab have no statuses between open and closed, so In progress and
  In review are disabled "Sin cambios" with the reason beside them, and Done offers one real choice:
  close the issue ("Cerrar como completada" on GitHub, "Cerrar la incidencia" on GitLab, which takes no
  reason). The hint says the change request closes the issue with its closing word, and Claudio only closes
  it afterwards when the base is not the default branch. PR and `#12` on GitHub, MR and `!12` on GitLab.
- **Phone.** The choice is a 64 px cell that opens a Sheet with the same rows; fields are 44 px at 16 px,
  each select is full width with its note under it, and Save is the footer's gradient button.

Reference screens: `DesktopProyectoTracker`, `DesktopProyectoTrackerEstados` (GitLab ready, no tracker,
saved tracker not ready, a tracker saved without a recording), `MobileProyectoTracker`,
`MobileProyectoTrackerElegir`, `MobileProyectoTrackerEstados` and `MobileProyectoTrackerEstados2`.
Generated by `reference/tools/trackers.py` (`t_p2`).

### Checks of a change request

Drawn for [code hosts](plans/code-hosts.md) (task `k-p1` of phase 2 P0) and waiting for the owner's
validation before P2 builds it. The orchestration's checks and the fix states are drawn by `k-p2` and
`k-p3` and join this section.

- **The section** sits under the PR or MR block of the item page: an `h2` "Comprobaciones", the counts
  in mono under it ("2 fallidas · 4 superadas"), and its actions on the right. **Arreglar las
  comprobaciones fallidas** is the zone's one gradient (`.btn-primary`; the page's "Trabajar en ella"
  is the other, so two gradient surfaces); **Repetir las fallidas** and **Cancelar** are neutral and
  appear only when a check failed or is running. A "⋯" holds "Repetir todas" and "Abrir en {host}".
- **Groups** (`.check-group-head`, a button that folds): Fallidas, En marcha, Superadas, Omitidas.
  A failure the pipeline allows (`allow_failure`) is a warning, not a failure: it sits with the
  failures as GitLab lists it, with the `b-warn` word "fallo permitido", and the group count says
  "2 · 1 permitida". A manual job is `b-idle` "manual" (it waits for the person) under Omitidas.
- **A row** (`.check-row`) has two buttons: the main one opens the log, and `.check-more` ("⋯") opens
  the row's menu. Inside the main button: a mark, the name with its stage (GitLab) or workflow
  (GitHub) in mono, the status as a word, and the duration in sans with tabular numbers. Status
  colours: ok "superada", bad "fallida", warn "fallo permitido", idle "manual", neutral "en cola" and
  "omitida". Only a running row is live: the ring spinner, `.rail-live` and `b-live` "en marcha".
- **Menu of a row**: "Repetir esta comprobación" (GitLab manual job: "Ejecutar esta comprobación")
  and "Abrir en {host}". A commit status or another service's check cannot be re-run from Claudio:
  the item is disabled and a line under it says why (`check-not-rerunnable`).
- **The log tail** (`.check-log`): a panel under the list on a desktop and a `Sheet` on a phone. Above
  it, what the host says: GitHub's annotations as a level word (`error` bad, `aviso` warn, `nota`
  neutral) with `path:line` in mono, or GitLab's `failure_reason` and a sentence. Then the tail:
  monospace, dimmed, one line number per line, gaps as "⋯ N líneas omitidas". **No line is coloured
  green or red**; a line an annotation or error marker points to is only brighter, on a neutral fill.
  The foot says the size and that secrets are hidden. The Sheet's one action opens the job on the host.
- **States**: none (`.check-quiet`, "sin CI", no illustration because the page has content), all
  passing, running (Cancelar; nothing to fix), failing with an allowed failure, log unavailable
  (`.pr-not-ready`, the host's line in mono and "Abrir en {host}"), rate-limited (a `callout-warn` with
  the `rate-limited` text and the time, the last list kept with "Lista leída a las 10:42" and every
  action disabled).
- **Phone**: each row is two lines (name, then word, stage and time), 44 px tall, with a 44 px "⋯";
  actions stack as 44 px buttons; the log and the row menu are Sheets.

Reference screens: `DesktopTareaChecks` (GitLab, failing with an allowed failure, the log open and a
row menu), `MobileTareaChecks`, `MobileTareaChecksRegistro` (the log Sheet), `MobileTareaChecksMenu`
(the row's Sheet), and the states sheets `DesktopTareaChecksEstados` and `MobileTareaChecksEstados`
(GitHub: none, passing, running, rate-limited, log unavailable, annotations and another service's
check). Generated by `reference/tools/checks.py`.

### Review block of a change request

Drawn for [code hosts](plans/code-hosts.md) (task `r-p2` of phase 3 P0) and waiting for the owner's
validation before P2 builds it. The threads in the diff (`r-p1`) and Address with an agent (`r-p3`)
join this section. New classes `.rv-*`; badges, `.seg`, `.dialog`, `.sheet` and `.callout` are the
existing ones.

- **The block** sits under the PR or MR panel of the item page: an `h2` "Revisión" with `MR !12 ·
  abierta por @user` in mono, then `.rv-card` with one row per fact (`.rv-row`: a `t-label`, the value,
  the actions on the right) and the person's draft review under it.
- **Rows.** *Decisión*: a badge with its word (`aprobada` ok, `falta aprobación` and `revisión
  necesaria` idle, `cambios pedidos` warn) and the host's count. *Revisores*: one `.rv-person` per
  reviewer (a neutral monogram, never the gradient avatar, the name in mono and a badge: `aprobó`,
  `pidió cambios`, `comentó`, `pendiente`) and "Pedir revisión". *Hilos*: `2 sin resolver` (warn) or
  `todo resuelto` (ok), the resolved count in mono, "Ver en los cambios" and **Atender con un agente**
  (neutral: it opens the dialog of `r-p3`). *Tu aprobación* only on GitLab once approved, with
  "Revocar mi aprobación".
- **The draft review** (`.rv-draft`) is the person's own work in progress: "Tu revisión", a `borrador`
  badge, the counts, and one `.rv-note` per note (path and line in mono, a `sugerencia` badge, its
  text). Its one gradient action is **Enviar revisión**; "Descartar" is a ghost. With the page's
  "Trabajar en ella" that makes two gradient surfaces. With no notes it says how to start one.
- **Host rules.** GitLab offers Comentar and Comentar y aprobar (a `.seg` in the submit dialog); the
  approval is for the head commit shown. GitHub offers Comentar only: approving and asking for
  changes are a link, "Abrir en GitHub" (owner decision 1 of the plan). On one's own PR or MR the
  option is not offered and a `callout` says why, in the words of `own-change-request`; requesting
  reviewers stays.
- **States.** Sending: the button is disabled with the ring and "Enviando", the only live thing.
  `review-partly-posted`: a `callout-warn`, each note marked `guardado` (ok) or `falló` (bad) and the
  choice **Publicar los guardados** (gradient) or **Descartar los guardados**. `pending-review-exists`
  (GitHub): a `callout-warn`, "Abrir en GitHub", and Enviar disabled.
- **The submit dialog** (a `Dialog`, a `Sheet` on a phone): how it is sent, an optional summary, the
  notes that go with it, Cancelar and the gradient Enviar revisión.
- **Phone.** Rows stack (label, value, actions as 44 px buttons), the draft's buttons stack with the
  primary last, and the submit form is a Sheet. No checkboxes.

Reference screens: `DesktopTareaRevision` (GitLab, draft ready), `DesktopTareaRevisionEnvio` (the
dialog), `MobileTareaRevision`, `MobileTareaRevisionEnvio` (the Sheet), and the states sheets
`DesktopTareaRevisionEstados` and `MobileTareaRevisionEstados` (GitHub draft, changes requested, own
PR, a review waiting on GitHub; GitLab sending, partly posted, own MR, approved). Generated by
`reference/tools/reviews.py`.

---

### Merge block of a change request

Drawn for [code hosts](plans/code-hosts.md) (task `m-p1` of phase 4 P0) and waiting for the owner's
validation before P2 builds it. New classes `.mg-*`; the card and its rows are `.rv-card` and
`.rv-row` of the review block, and `.seg`, `.field`, `.checkbox`, badges and `.callout` are the
existing ones. The orchestration's merge (`m-p3`) and the blocked states (`m-p2`) join this section.

- **The block** sits under the review block on the item page and replaces the PR or MR panel: an
  `h2` "Fusión" with `PR #12 · task/agn-26 → main · a81d3f0` in mono (the head the person is
  looking at, the one the head guard sends), a status badge on the right, then one `.rv-card` of
  rows and a footer (`.mg-foot`: a note on the left, the actions on the right).
- **Rows.** *Método*: on GitHub a `.seg` with one button per method the repository allows (Squash,
  Fusión, Rebase) and a line saying what the selected one does; on GitLab the project fixes it, so a
  badge and "Lo fija GitLab para este proyecto", and *Squash* is a checkbox (`.mg-check` around the
  app's `.checkbox`; ticked and dimmed when the project requires it). *Mensaje*: only for a
  squash, a mono subject field and an optional body, prefilled the way the host would. *Rama*: the
  box to delete the remote branch, ticked by the repository's own default, with the note that the
  local branch stays. *Aviso* when a check that is not required failed (`b-warn` with its word).
- **The one action.** **Fusionar** is the gradient only when nothing else leads the page. With a
  draft review, **Enviar revisión** is the zone's gradient and **Fusionar** is a plain button, so the
  page keeps its two gradient surfaces (that and "Trabajar en ella"). When required checks are
  pending, Fusionar is not offered and **Activar fusión automática** takes its place as the action.
- **Armed auto-merge.** `activada` (idle badge), who, when and the method in mono, **Desactivar**
  (plain), what it waits for, and the note that Claudio turns it off before it pushes to the branch
  and says so. No gradient, no motion: it waits on the host, not on an agent.
- **GitLab waiting for the pipeline** is live: the braille spinner stands next to the verb ("Esperando
  a la pipeline", `b-live` badge) and Fusionar stays off until the head's pipeline has finished. While
  the pipeline runs, arming is the action. The ring spinner is only on **Fusionando**, the request in
  flight.
- **Head moved.** A `callout-warn` that nothing was merged, the commit seen and the commit now, **Ver
  los cambios**, Fusionar off and **Volver a leer** as the action.
- **Phone.** Rows stack, the segmented control fills the width, the checkbox row is a 44 px label,
  inputs are 16 px, and the footer stacks with the action first. The checkbox is a form field, never
  a list selection.

Reference screens: `DesktopTareaFusion` and `MobileTareaFusion` (GitHub, squash, no draft: Fusionar
leads), `DesktopTareaFusionBorrador` and `MobileTareaFusionBorrador` (with a draft: Enviar revisión
leads), and the states sheets `DesktopTareaFusionEstados` and `MobileTareaFusionEstados` (GitHub with
a warning, auto-merge offered and armed; GitLab waiting for the pipeline, pipeline running, armed,
squash required; head moved, merging, merged). Generated by `reference/tools/merge.py`.

---

### Review threads in the diff

Drawn for [code hosts](plans/code-hosts.md) (task `r-p1` of phase 3 P0) by `reference/tools/reviews.py`
and waiting for the owner's validation before P2 builds it. The review block of the item page and
the Address with an agent dialog are drawn by `r-p2` and `r-p3` and join this section. Classes
`.rt-*` and `.dv-note-pill`, `.dv-add`, `.dv-review` in §18 of `claudio-ds.css`; nothing is added to
the comparator's own rows: **a thread is a card under its line**, never a new kind of diff.

- **An open thread (`.rt`)** sits under the new-side line it is about, indented to the code. Head:
  the `b-idle` word **sin resolver** (it waits for the person), `path:line` in mono and the comment
  count. Each comment is a 24 px monogram (a hue that is never a status hue; the agent is the
  `agent-mark`), the author, the time and the body in sans, with `code` as small chips.
  Foot: a "Responder…" field and **Resolver** (a phone has two 44 px buttons, **Responder** and
  **Resolver**, and Responder opens the same Sheet as a new note). Replying and resolving act at
  once; they are not part of the draft review.
- **A suggestion** is drawn inside its comment (`.rt-sugg`) as the two lines it is: the line it
  replaces with the removed rail and `--diff-del-bg`, the proposed one with the added rail and
  `--diff-add-bg`, in the muted `--sx-*` syntax. Claudio does not apply suggestions: they feed the
  agent through Address with an agent.
- **A line with a thread** has its number at full strength and, in Reading, a pill at the right
  (`.dv-note-pill`, comment icon and count; violet while a thread is open, neutral otherwise). The
  gutter's "+" (`.dv-add`, accent on `--accent-soft`) appears on the line under the pointer and
  opens the composer. The pill is not drawn on a phone: the card under the line says it.
- **Folds.** A resolved thread folds by default into one row (`.rt-fold`: "Hilo resuelto · marta ·
  2 comentarios" and **Mostrar**); opened, it keeps the `b-ok` word **resuelto** with a check and
  its foot offers **Reabrir**. An outdated thread (its commit is not the head) has no line to
  stand under: it folds at the top of its file ("1 hilo desactualizado"), and opened it shows the
  neutral word **desactualizado**, the comment's own hunk with its original line (`.rt-hunk`, the
  commented line carries the added rail only) and the way it came to be outdated. It can still be
  answered and resolved.
- **The note composer** is inline on a desktop (`.rt.compose`, the `--accent` ring of a focused
  field, never the energy border) and a `Sheet` on a phone with the quoted line above the field.
  **Sugerir un cambio** is a toggle (`aria-pressed`) that adds a mono field with the line to edit.
  Its one action, **Añadir a la revisión**, is the screen's one gradient (`.btn-primary`); Cancelar
  is a ghost. The hint says the note is only visible to the person until the review is sent.
- **A note in the draft** (`.rt.draft`) is the same card with a dashed border, the `b-idle` word
  **borrador**, "solo la ves tú", and **Editar** and **Eliminar**. A posted thread is solid.
- **Reading keeps context readable** in these screens (`.dv-review`: context at 85 % instead of
  58 %, numbers at full strength), because a thread is read against the code around it, and the
  dimmer Reading fails 4.5:1 for keywords and numbers. `check.mjs` passes both themes.
- **The file map** shows a comment icon and the number of threads on a file; the file header has a
  chip "3 hilos · 1 sin resolver". The review's header carries "Tu borrador · 1 nota" and **Abrir
  PR #12 en GitHub** (MR !12 and GitLab by host). No threads are live: no spinner, no `--live`.

Reference screens: `DesktopRevisionHilos` (GitHub: an open thread with a suggestion and a reply,
the resolved and outdated folds, a draft note), `DesktopRevisionHilosNota` (the composer with the
suggestion on), `DesktopRevisionHilosPlegados` (an outdated and a resolved thread opened), and the
phone's `MobileRevisionHilos` (GitLab), `MobileRevisionHilosNota` (the Sheet) and
`MobileRevisionHilosPlegados`.

- **A finding (`.rt.finding`)** is the review gate's card under the line it is about
  ([plans/review-gate.md](plans/review-gate.md), task `v8a`): the same `.rt` card, with no new kind
  of diff row and no reply field, because a finding is Claudio's record, not a conversation. Head:
  the severity word with its colour (`.rt-sev`: critical and high `.bad`, medium `.warn`, low
  neutral, always a word, the warning icon on bad and warn), the dimension chips (`.rt-dim`),
  `path:line` in mono and the verdict word on the right (`.rt-verdict`; neutral, `.warn` for
  "sin certeza" and "sin verificar"). Body (`.rt-finding-body`): the title (`.rt-title`), "Qué
  falla", "Evidencia" in `.rt-evidence` and "Sugerencia", each a `.rt-fact`; the verifier's reason
  is the foot (`.rt-verifier`). A refuted finding (`.rt.finding.refuted`) is dimmed. Finding text is
  the English record and is never translated; the labels are chrome. The line's pill
  (`.dv-note-pill`) carries the warning icon and the count, and a finding of an earlier round folds
  with `.rt-fold` as "desactualizado". File-level findings sit at the top of the file; the file map
  and the header show a count. Nothing is live.

Reference screens: `DesktopRevisionHallazgos` and `MobileRevisionHallazgos` (the pill is not drawn
on a phone).

### Review gate on the verification card

Drawn by `reviews.py` (`r_gate()`, task `v8a`). The review is a section (`.rg`) inside the
verification card, not a new step (D2 of the plan). Classes `.rg-*` and `.rt-*` in §18 of
`claudio-ds.css`.

- **Head (`.rg-head`).** The gate status as a word plus colour (`.badge`: pendiente, superada ok,
  bloqueada bad, incompleta warn, aceptada warn, omitida neutral); while it runs, the braille
  spinner beside the verb (`.rg-verb`: Preparando, Revisando, Verificando, Corrigiendo), and the
  round and cost of budget in mono on the right (`.facts`).
- **Reason (`.rg-reason`, `.warn`, `.bad`).** One sentence when blocked, incomplete or accepted;
  an acceptance quotes the person's reason and names the head it binds to. A usage-limit wait is a
  warn line with the reset time in mono. A pass with no findings is one ok line (`.rg-quiet`).
- **Runs (`.rg-run`).** Dimension, chunk `i/n`, model, state word, cost, a link to the run's chat.
  Only the running row is live (`.spin-ring`, `.rail-live`). The step's bar is the segmented bar
  (`.segbar`), one cell per run of the round: ok, live, bad.
- **Findings (`.rg-group`, `.rg-group-head`, `.rg-group-body`).** Bloqueantes (open), Informativos,
  Refutados, Fuera del diff and Sin revisar (`.rg-skipped`: path and why) fold. Inside, the cards
  are `.rt.finding`.
- **Actions (`.rg-foot`).** Retry is the zone's one gradient (`.btn-primary`) when incomplete;
  accept anyway and verify again are plain buttons. Accepting an incomplete gate is offered after a
  retry also ended incomplete (disabled with its hint before). Accept opens a `Dialog` (a `Sheet`
  on a phone) with the required reason, a warn callout and `.btn-primary` as the dialog's confirm.
- **Energy border.** `.rg.energy` only while reviewers run; it is then the screen's one such
  surface. Every animation stops under `data-motion` subtle and off.
- **Phone.** Rows stack (name and state, then cost and the 44 px link), actions are full width,
  the dialog is a Sheet.

Reference screens: `DesktopOrquestacionRevision` (running), `DesktopOrquestacionRevisionBloqueada`,
`DesktopOrquestacionRevisionAceptar`, `DesktopOrquestacionRevisionEstados` (pending, each running
sub-phase, waiting for a limit, passed, passed with advisories, blocked, each incomplete reason,
accepted, skipped, fixing round 2 of 3, stopped), and the phone's `MobileOrquestacionRevision`,
`…Bloqueada`, `…Aceptar` and `…Estados` (two sheets: `…Estados`, `…Estados2`).

---

### Orchestration checks: the change request's CI and the fix that waits

Drawn for [code hosts](plans/code-hosts.md), phase 2 (task `k-p2` of P0), by `reference/tools/checks.py`:
`DesktopOrquestacionChecks`, `…ChecksSubir` and the phone pair. New classes `.ochk-*`; the MR row is
`.pr-row`, the badges, `.sheet` and `.grad-border` are the existing ones.

- **A check row (`.ochk-row`)** is one button that opens the log, plus a "⋯" menu: state badge with
  its word (`fallido` bad, `fallo permitido` warn, `en curso` live, `superado` ok, `omitido`
  neutral), the name in mono, the stage and the duration in sans and tabular. Only the
  running row carries `--live` and the ring spinner. Rows group as Fallan / Fallo permitido / En curso;
  Superados and Omitidos fold. On a phone a row is two lines (name and time, then badge and stage),
  44 px high.
- **The log tail (`.ochk-log`)** is a panel beside the list on a desktop and a `Sheet` on a phone.
  Above it, the reason the job failed (`.ochk-why`: GitLab's `failure_reason` and exit code; GitHub
  shows its annotations there). The tail is mono, dimmed (`--fg-3`), never syntax-coloured: the
  error marker lines only take `--fg` on a `--bg-3` stripe with a `--line-3` rail. A note says how
  much of the log is shown and that secrets are hidden.
- **The zone's one gradient action** is **Arreglar los checks** (`btn-primary`). Re-run failed and
  Cancel stay neutral. A line under the actions says the fix is committed on the integration branch
  and that nothing is pushed until **Subir el arreglo**.
- **Push the fix (`.ochk-fix`)**: an orchestration's fix always waits for the person, so the
  screen's one gradient action becomes **Subir el arreglo** and Arreglar disappears. The panel
  takes `.grad-border` (it is what the screen is about) with an idle `te espera` badge; it lists the
  commit, the files, and each check with its cause as a word (`corregido` ok, `sin tocar` neutral)
  and a sentence of why. The checks list below stays on the head the failures were seen on
  (`commit a81d3f0`) until the push.

### Merge blockers: why Merge is not offered

Drawn for [code hosts](plans/code-hosts.md), phase 4 (task `m-p2` of P0), by `reference/tools/merge.py`:
`DSFusion`. New classes `.mb-*`; the badge, the buttons and the ring spinner are the existing ones.

- **One notice (`.mb-note`)** per blocker: the tone's icon, a badge with its word, the Claudio code in
  mono, the sentence in `--fg`, the host's own field and value in mono (`.mb-detail`) and the remedy
  (`.mb-acts`). Tones: `bad` for `conflicts` and `checks-failing`; `warn` for a rule or a missing
  piece; `idle` (`borrador`) for what waits for the person; `live` (`calculando`, `en marcha`) only
  while the host is working, the one tone that moves; neutral for `not-open`; `ok` for a merge that
  can go ahead.
- **The remedy** is a neutral button that acts in Claudio, or an external link to the host. Never the
  gradient, never a command, and never a way round a rule. A blocker with no remedy (`not-yet`)
  shows none.
- **The first blocker that applies is the notice**; the others are `.mb-others`, one line each with
  their code. **Merge** stays on screen, disabled, and takes the gradient only when nothing blocks.
- **Corrections from the recordings.** `calculando` is drawn only for a real `CHECKING`; GitLab's
  `unchecked` is a quiet note with Merge enabled, and an `unchecked` with a `FAILED` check is the
  ordinary blocker it maps to. `ci_must_pass` with no pipeline keeps Merge disabled. `head-moved`
  disables Merge until **Actualizar** shows the new head. A conflict in a GitLab `ff` project reads
  `behind`, with **Rebasar en GitLab**.

### Freshness of a change request: the line in the PR or MR panel

Drawn for [code hosts](plans/code-hosts.md), phase 6 (task `w-p2` of P0), by
`reference/tools/webhooks_fresh.py`: `DSWebhooks`, `DesktopTareaFrescura`, `MobileTareaFrescura`. One new
class family, `.fresh` (`.fresh-state`, `.fresh-text`, `.fresh-why`, `.fresh-t`); the badges, the braille
spinner and `.btn-ghost` are the existing ones.

- **It is the last row of the item's panel** (`.item-pr-wait`), under "Cuando se fusione…", on a
  desktop and on a phone, and appears only while the PR or MR is open. A state badge with its word (or
  the spinner), then one sentence, then **Actualizar** (an icon button of 44 px on a phone).
- **In words, with tabular numbers.** `Comprobada hace 40 s · la próxima, en 2 min`; with a
  healthy webhook `Al instante` (ok) and `Por webhook · último aviso hace 12 s`, and the safety-net read
  as the second line. The text is renewed; nothing counts down with an animation.
- **`Al instante` needs a healthy webhook** (a delivery or a successful ping in the last 30 min), and is
  ok, never cyan: no agent is working. A registered hook that falls silent says `Webhook sin avisos`
  (warn) and links to Integrations → Webhooks while the line reads at the normal pace.
- **Warn** is also `Sin respuesta` (the read failed: from when the data is, and when the retry is) and
  `En pausa` (the host limits reads: until when). **The braille spinner** is only the read in flight,
  next to the verb, with Actualizar disabled. A plain read has no badge.
- **Actualizar** sets the next read to now, also during a pause: it is the person's action.
- **GitLab** shows the same line from the pacer alone: its webhook is not available yet, so it never
  says `Al instante`, and Integrations says "aún no disponible" instead of offering an action.

### Address with an agent: the thread list, the triage marks and the "Atendido en" follow-up

Drawn for [code hosts](plans/code-hosts.md), phase 3 (task `r-p3` of P0), by `reference/tools/reviews.py`:
`DSRevision`. New classes `.addr-*` (under "Address with an agent" in `claudio-ds.css`); the dialog is
`.dialog` (a `.sheet` on a phone), the marks are the existing `.badge` and `.decided-face`, and the follow-up
is `.fix-panel.wait` with the phase 2 fix path (`fix_state`, the same push rule).

- **The thread list (`.addr-list`, `.addr-thread`)** lists the unresolved threads of the item's PR or MR.
  A row: the path and new-side line in mono, the triage mark, `desactualizado` (neutral, with the commit the
  comment was made on) when the thread is outdated, the first comment as a quote (`.addr-quote`, two lines),
  and the author and comment count. Resolved threads are not listed; one line says how many were left out.
  A desktop row is a `<label>` with the app's `.checkbox`; a phone has no checkboxes, so the whole row is a
  pressed button (`aria-pressed`, the selected-row look, 44 px) that says `Elegido` or `Elegir` in words.
- **The triage marks** are `review.triage`'s answer per thread: `agente` (`b-accent`, a concrete change the
  Developer can make), `persona` (`b-idle`: a question, a design decision or a disagreement, the ones that
  wait for a person) and `sin acción` (neutral). A suggestion is not a status, so only the agent's mark takes
  the accent. A mark **only preselects**: the `agente` threads arrive chosen, a click changes any of them and
  nothing is sent or done because of a mark. The list head says `sugerido · review.triage` (`.decided-face`)
  and offers "Elegir solo los del agente". With the point off the head says `sin triaje`, nothing is chosen, a
  `callout-warn` says why and the primary reads "Elige un hilo" (disabled) until one is.
- **Untrusted comments.** A `.callout` in the dialog says the comments were written by other people and the
  Developer weighs them as requests, not orders, and reports which it addressed and which not, with why. A
  second one repeats the push rule: a person's click pushes after QA, moving the card first withdraws that,
  and nothing is replied to or resolved on the host.
- **One primary per zone.** "Atender N comentarios" is the dialog's gradient; after the push it is "Responder y
  resolver N hilos" in the follow-up. They are never on screen together.
- **While it runs** the item page's panel is the live `.fix-panel` (braille, time, rail in cyan) over the
  chosen threads without checkboxes; waiting for the person afterwards is idle (`te esperan`), never moving.
- **The follow-up (`.addr-done`)** lists, per thread, `atendido` (ok) or `sin atender` (neutral) with the
  Developer's sentence of why, and the state it reached on the host: `respondido`, `resuelto` (ok, each with its
  word). A thread still open offers "Responder «Atendido en a8f3c21»" (the text that will be posted is shown
  under the list) and "Resolver"; one the Developer left alone offers a link to the thread on the host. A
  resolved thread folds its quote. Claudio never replies or resolves by itself.
- **Hosts.** The noun and number follow the host (`PR #12`, `MR !12`); the thread semantics are the same.

### A wait, and the limit in the status bar

New classes `.wait-line` and `.statusbar .lim`. Nothing here is live: waiting does not move.

- **A wait (`.wait-line`).** A warn-tinted strip with the clock where a running task shows its
  command: "Esperando a Claude Code · vuelve a las 14:05", and why in one line (a limit, or no reset
  time with its cap). No spinner, no rail, no energy border; the badge says "esperando". The task
  keeps its parallel slot. "Dejar de esperar" is quiet.
- **A workflow's wait.** A workflow graph's one lead runs every task, so its limit wait is said once,
  above the steps (`WorkflowWaitNotice`): the same `.wait-line`, with the reset hour, one sentence
  saying the run resumes from its cache, and "Dejar de esperar" in the line's `action` slot
  (`.wait-line-go`, styled as `.spend-wait-go`). The tasks keep their "esperando" badge and a
  `.task-box.is-warn` line, without a strip or button of their own.
- **One wait line, everywhere** (t9 of [plans/limit-resume-and-credits.md](plans/limit-resume-and-credits.md)).
  The chat's waiting banner is no longer a `.lim` panel of its own: it is the same `.wait-line` with
  the variant `.is-banner` (roomier: padding 14 × 16, `--radius-lg`, a semibold title, the actions
  dropping under the words on a phone as 44 px targets). The words are one set: "Esperando a Claude
  Code · se reanuda a las 14:05 (en 1 h)", "· continuando ahora" while the turn is sent, or "· no se sabe
  cuándo se restablece · próxima comprobación: 17:15" when no reset is known, then the account where the page
  knows it. Stop waiting and Run now (`WaitActions`) sit in `.wait-line-go`. The review gate's card
  holds it as `.rg > .wait-line`. Warn and still: a probe is never drawn as live.
- **Home's open waits** (`.wait-list`, in "In progress"). The inbox row (`.inbox-row`) with the warn
  clock, the title and its kind, the same words in the detail (`.wait-row-detail`, which wraps rather
  than ellipsing: the hour is what the row is for), and a plain Open. Nothing when no wait is open.
- **A workflow that did not finish.** `WorkflowEndedNotice` at the top of the page: an `.alert-bad`
  "El workflow no ha terminado" (or `.alert-warn` "El workflow se ha detenido") with the server's
  reason and that resuming goes on from the cache. The checks' notice is never shown for a workflow graph.
- **Status bar (`.lim`).** One dot for Claude Code with its limit: a neutral bar below 60 %, warn with
  "límite" and the percentage from 60 %, bad with "límite agotado" and when it returns. No limit
  reading, no bar. The title gives the window, the reset and the reading's age.
- **Gradients.** The orchestration page's Coste card has no `.grad-border`, so the energy border and
  the shell's primary stay within the budget of two.

Reference screens: `DesktopOrquestacion`, `MobileOrquestacion` and `StatusBar`.

### The daily spend cap

New classes `.statusbar .spend`, `.usage-cap` and `.spend-dialog`; the wait lines reuse `.wait-line`.
Nothing here moves, and no new gradient surface is added.

- **Status bar (`.spend`).** Beside the limit dots, only with a cap set: a neutral bar and the share
  below 60 %, warn with "cerca del tope" from 60 %, bad with the percentage from 75 %, and bad with
  "tope alcanzado · vuelve a las 00:00" once reached. The tooltip gives spent, cap, unreported
  results and the server's time zone. With no reading nothing is drawn.
- **Usage page (`.usage-cap`).** One quiet line, like the decisions' line: "Tope diario", the figure,
  the same bar and words, what was spent past the cap, and the note that on a subscription the figure
  is the API price. It is where a phone sees the cap.
- **A wait (`.wait-line`).** A queued board card says "Esperando al tope diario · vuelve a las 00:00".
  The orchestration page says "N tareas esperan al tope diario · vuelven a las 00:00" with a quiet
  "Seguir hoy de todos modos", which asks first.
- **The question (`SpendCapDialog`).** A `Dialog` on a desktop and a `Sheet` on a phone: the figure,
  "Enviar igualmente" as the zone's one primary, "Cancelar" and "Cambiar el tope". The choice is
  remembered per chat and local day in `sessionStorage`.

### Risk, fixer verdicts, plateau, optional roles and rule targets

Built for [plans/agent-run-improvements.md](plans/agent-run-improvements.md). Everything here is
static: nothing moves, no gradient is added, and each status colour keeps its one meaning and is
always paired with a word. Their rules are in `claudio-ds.css`, in the section "Agent-run
improvements".

- **Risk tag (`.risk-tag`, `.edit-step-risk`).** In the transcript, on a call's row and in Step by
  step (the row and the `Why` header). A reading aid that never blocks. High is `bad` with a shield
  icon and the word of its first factor ("Irreversible", "Rewrites history", "Leaves this machine",
  "Outside the working directory"…); medium is a muted tag with the same kind of word; low draws
  nothing. The tooltip gives "High risk: …" with every factor. The tag keeps its size and the call's
  hint is the part that gives way. It is not a tab stop: the row is. In the Step by step scrubber a
  high-risk dot gets `data-risk='high'` and a 2 px `--bad` ring, and its label ends "High risk".
- **Permission prompt (`.permission-risk`).** One line under the prompt's head and above the input:
  the tag and, beside it, the reason as text. It wraps on a narrow screen. The buttons are unchanged,
  and the prompt's primary stays where it was.
- **Daily cap in the status bar (`.statusbar .spend`).** The limit dots' grammar. See
  [the daily spend cap](#the-daily-spend-cap): neutral below 60 %, `warn` with "cerca del tope" from
  60 %, `bad` from 75 % and once reached ("tope alcanzado · vuelve a las 00:00"). It is a link to
  Settings → Runs & spend (`/settings/runs#spend-cap`), and nothing is drawn without a cap.
- **Spend wait copy (`.wait-line`).** The existing warn strip with the clock, with these lines: on a
  queued card "Esperando al tope diario · vuelve a las 00:00"; on the orchestration page "N tareas
  esperan al tope diario · vuelven a las 00:00" with a quiet "Seguir hoy de todos modos"
  (`.spend-wait-go`, at the end of the line). It says `warn` in words, not in colour alone.
- **`SpendCapDialog` (`.spend-dialog`).** A `Dialog` on a desktop, a `Sheet` on a phone (buttons fill
  the width, ≥ 44 px). The figure in mono (`.spend-dialog-amounts`: spent and cap), why it asks, and
  "Cambiar el tope". The zone's one primary is the confirming button ("Enviar igualmente" or
  "Seguir hoy de todos modos"); "Cancelar" is quiet. It has no gradient of its own beyond that
  primary.
- **Verification card, fixer rows and stop tag (`.vfix-rows`, `.vfix-row`).** Under each fixer
  attempt, one row per `[FIXED] path:line: note`: the location in mono, the note in `--fg-2`, folded
  past 8 rows with a count. When the fixer's loop stopped, a `warn` "Detenido" tag carries the
  reason in words: "the same error after three attempts", "more errors than before", "needs a design
  decision". A stop is `warn`, not `bad`: a person decides next. On a phone the path takes its own
  line and the note goes below it.
- **Fix panel, verdicts and locations (`.fix-verdicts`, `.fix-verdict`).** In the item page's fix
  panel, one row per check of the newest fix: its name in mono, the Developer's call ("Arreglado",
  "Sin cambios", "Detenido" in `warn`) and why, and under it the `path:line` locations in mono
  (`.fix-verdict-locations`). A list of verdicts, not live: no spinner or rail.
- **Plateau text.** No new class. A card that waited for a person because two rounds in a row did not
  improve says "Sin mejora en dos rondas" in the board strip's `warn` slot (where "Devuelta N veces"
  was) and in the run history's cause. In `observe` mode (the default) the card bounces as before and
  only an item comment records the plateau. In Team, the Flow's limits list has one row with a
  switch, "Parar si dos rondas no mejoran": on is `stop`, off is `observe`.
- **Optional roles (`.team-more-roles`, `.more-role`).** A "Más roles" menu beside the template's
  team button, a `Sheet` on a phone where it takes its own row. Each item is the role's name and
  under it, in `--fg-3`, what it answers for. The member list shows a muted "solo lectura" tag on a
  role whose agent file allows only tools that read, with a tooltip saying so.
- **Lessons (`.lessons`, `.lesson-row`, `.lesson-main`, `.lesson-key`, `.lesson-text`, `.lesson-when`,
  `.lesson-facts`, `.lesson-conf`, `.lesson-evidence*`, `.lesson-quote`, `.lesson-edit`,
  `.lesson-proposal`, `.lesson-badges`, `.lessons-foot`, `.lessons-mining`, `.lesson-jobs`,
  `.lesson-job`).** The Memory tab's Lessons card (`DesktopMemoria`, `MobileMemoria*`), beside the CLI
  card, and the same rows in Settings → Instructions & memory → Lessons. A row is the key `L-12` in mono, "Cuando …:" in
  `--fg-2` then the action, the confidence in tabular sans, and tags that always carry a word: `ok`
  "entregada", `warn` "desvaneciéndose", neutral "fijada". Evidence opens inline as quotes in the
  person's words with the context in mono. Nothing in it is live: no `--live`, no gradient, no spinner;
  a mining job says "en cola", "en curso" or "hecha" in neutral words (`warn` for a daily cap or rate
  limit, `bad` for failed). On a phone the row's `⋯` is a `Sheet` of 44 px rows, and fields are 16 px.
  A lesson proposal in the Proposals card shows the sentence, at most two quotes, and `warn` badges
  ("Contradice a L-3", "Choca con CLAUDE.md").
- **CLAUDE.md diff (`.instr-diff`, `-head`, `-section`, `-view`, `-foot`, `.instr-diff-sheet`).** Approving
  an `instructions` proposal opens a `Dialog` (a full-height `Sheet` on a phone) with the `DiffView` of
  the preview in Reading mode, the path in mono, "bytes after", a section field for a lesson's
  proposal, Cancel and Approve (enabled once the diff loaded). Only what changed carries colour.
- **Project lessons (`.project-lessons`, `.project-lessons-cell`).** Three switches under Memory in a
  project's settings: chats, workers, global lessons.
- **Rule target line (`.memory-proposal-to`).** The memory card's "→ destino" line for a proposal of
  kind rule reads `Regla · .claude/rules/<file> · <paths>` in mono, folded past three paths. When
  the name is taken by a rule with other paths, `.memory-proposal-taken` says so in `warn` and in
  words, beside an inline rename field and "Aprobar con este nombre".

### Merging an orchestration, and the board card's auto-merge line

Drawn for [code hosts](plans/code-hosts.md), phase 4 (task `m-p3` of P0), by `reference/tools/merge.py`:
`DesktopOrquestacionFusion`, `MobileOrquestacionFusion`, `DesktopTableroFusion` and `MobileTableroFusion`.
New classes `.omrg-*` and `.pr-auto`; everything else is an existing control (`.seg`, `.checkbox`, `.field`,
`.pr-row`, `.btn-primary`).

- **The merge block (`Fusionar`)** sits in the orchestration's "Su merge request" card, under the MR row,
  once the MR is open: the method as a `.seg` radio group (Squash, Merge commit, Rebase, only those the
  repository allows, the first allowed preselected), the branch box as a `.checkbox` with the integration
  branch's name in mono, and the squash message as two `.field`s (subject, body). A line says which commit
  is merged (`a81d3f0`, the head the person sees) and that a moved head merges nothing.
- **The one gradient action** is **Fusionar MR !14** (`btn-primary`; on a phone, the foot). Merging is the
  person's click on this page, never a run's. The state line above the form (`CI superada · sin
  conflictos con main · …`) is mono and neutral; the MR row's badges keep their words.
- **After the merge.** What is specific to an orchestration is said under the form: the orchestration is
  marked merged and its worktrees are removed; the local branch stays.
- **The board card's auto-merge line (`.pr-auto`)** is a second line of the PR or MR strip, under the
  number, the verb, the CI badge and the link: a neutral `fusión automática` badge with the clock icon, and
  "se fusiona sola al pasar la CI · squash". It is a waiting state, not a live one: no `--live`, no spinner,
  no motion. On a phone the strip drops the 22 px host link (the item page has it).

### Tracker issues: the import, the issue chip and the card's key

Drawn for [code hosts](plans/code-hosts.md), phase 5 (task `t-p3` of P0), by `reference/tools/trackers_import.py`:
`DesktopImportarIssues`, `MobileImportarIssues`, `MobileImportarIssuesLista`, `DesktopTareaIssues`,
`MobileTareaIssues`, the states sheets `DesktopTareaIssuesEstados` and `MobileTareaIssuesEstados`, and
`DesktopTableroIssues` / `MobileTableroIssues`. Drawn with GitHub Issues and GitLab Issues; YouTrack uses the same
screens with its own keys (`PROJ-12`) and its State as the issue's state. New classes `.iss-*` (under "Tracker issues" in `claudio-ds.css`); the list is
the thread list of "Address with an agent" and the item panel is `.fix-panel`.

- **Import** is a `.dialog` opened from "Importar issues" on the board (a `.sheet` on a phone, whose board header
  has an icon button). The query field is prefilled with the scope and open issues (`is:open` on GitHub; GitLab
  searches text); a hint says what the tracker's query accepts. Each result: the bug icon when it will import as a
  bug, `#41` in mono, the `issue.triage` mark, the title, author, age and labels.
- **The marks** are `lista` (`b-accent`), `por refinar` (`b-idle`) and `no es para agentes` (neutral): a suggestion,
  not a status, so nothing is chosen because of one. The head says `sugerido · issue.triage` and offers "Elegir las
  listas". An issue already imported shows `ya importada` and its item's key, has no checkbox and cannot be chosen.
- **Selection on a phone is a mode**: before it, rows are plain text and the foot offers "Seleccionar issues";
  in it, each row is a pressed button that says `Elegido` or `Elegir` (44 px), never a checkbox.
- **One gradient action**: "Importar N issues" (disabled as "Elige un issue" with none chosen). Issue text is
  untrusted: a `.callout` says it is imported as a quoted source and read as data.
- **The issue chip (`.iss-chip`)** under the item's title: the key, the sync state as a dot and a word
  (`pendiente` idle, `sincronizada` ok, `falló` bad, `sincronizando` with the braille spinner, `cerrada fuera` with
  no colour) and a link to the tracker (44 px on a phone). The panel under it lists each issue with its state, why,
  and, when it failed, the reason code in mono, **Sincronizar de nuevo** (neutral) and a documentation link.
- **The card's key (`.iss-fact`)** is `#31` with the issue icon in the facts line, `+1` for more; a done card whose
  sync failed carries a `wi-strip fail` with `Falló` and the reason.

### The graph's shape, in the launch form and the graph editor

Built for [CW-16](plans/graph-shape.md) and [the orchestrations guide](orchestrations.md). Under the
task list of the launch form, the relaunch panel and the graph editor, one quiet line says how many
stages the graph runs in and names its longest chain; nothing on it is live or coloured.

- **`.graph-shape`** holds it, a `stack-tight`. **`.graph-shape-line`** is a `form-hint` with the
  count in tabular figures ("4 stages in series"), then ` · ` and **`.graph-shape-chain`**:
  the task ids of the longest chain in mono, joined by `→`, as a `role="group"` named "Longest chain
  of dependencies" so a screen reader reads it as one thing. Each id is a **`.graph-shape-id`** that wraps anywhere rather
  than widen the form on a phone.
- **Over four stages** a `.alert.alert-info` **`.graph-shape-note`** says the longest chain sets how
  long the orchestration takes, and how to shorten it (fold a types-only task into the first
  implementation task; make docs depend on the implementation, not on the review). It is advice, not a status: info, no
  action, and it does not animate in (`animation: none`).
- A graph of one stage says "1 stage, all in parallel" and names no chain.

### The Claudio assistant: the entry, the greeting and the host prompt of a write

Drawn for the umbrella CW-30 ([plans/claudio-assistant.md](plans/claudio-assistant.md): CW-18, the entry and its
confined chat, then CW-17, the write tools), by `reference/tools/assistant_entry.py`, in `DesktopAsistenteClaudio`,
`DesktopAsistenteClaudioChat`, `MobileAsistenteClaudio`, `MobileAsistenteClaudioChat` and `MobileAsistenteClaudioMas`. The
decisions the drawing takes (criterion 1 of CW-18, candidate 1 of the spec):

- **Where it lives.** A sidebar item "Asistente" with Claudio's glyph, in the first group under Inicio (route
  `/assistant`), and on a phone the same item as the first row of Más. The tab bar keeps its four tabs and Más is the one
  lit while the screen is open. The palette's "Asistente de Claudio" action is always present and is not drawn. The assistant's mark is Claudio. In
  the nav, the palette and on the Más row it is `ClaudioGlyph`, in the slot's own colour. It is never the gradient, so the
  entry costs no gradient slot on any screen. `.nav-item.on` keeps the shell's own rail.
- **The entry screen is content, with its mascot.** At the top, centred, is the `claudio` illustration (`md`, `sm`
  on a phone): Claudio, the logo's prompt block, peeking out of the C. It is always there, in every state of the page,
  because it is the assistant's face, not an empty state. Under it come the greeting ("Hola, soy Claudio", `--fs-title`)
  and one line saying what the assistant does. Then come the composer (New chat's `StartComposer`, unchanged, see "The
  streaming answer, the composer's place, and one composer everywhere"): the same card, editor, chips and keys line,
  without the "+", the stop and the permission chip; model and effort show as chips that open the chat's options popover.
  Then "Para empezar" with the starters, and "Recientes". Recientes lists up to five of the assistant's own chats (three
  on a phone), each with its title, its state as a word and the time, and **Ver todas** opens Chats filtered to them. The
  page shows no live figures: what is running is on Home and in the status bar. A recent row never moves. There is no
  spinner, ticker or rail, only the word in its status colour. The gradient is on the composer's hairline, on Enviar, and
  on the drawing's C, which is the drawing's own element (§4). There is no halo and no `.grad-text`. The composer is
  **not** energy-bordered: nothing runs yet. Once the first turn runs it is the chat's working composer and takes the
  screen's one energy border, as on any chat.
- **Starters** are buttons that fill the composer, never send. Each shows what it is about and the sentence it fills in
  guillemets. The ones that write carry `.badge.b-warn` "pide permiso" (warn means needs authorisation, and says it in
  words). On a phone three starters show, one column, 44 px at least.
- **The context** is a chip in the composer's row, "Con <project> como contexto" with an × to clear it (a 44 px target on a phone,
  where the label ends in an ellipsis to leave room for the × and the model chip). With no project the chip is absent.
- **The chat** of an assistant (`DesktopAsistenteClaudioChat`) starts with the greeting as its first message, dimmed
  (`.as-greeting`), then the person's first prompt, which is the chat's title, never the greeting. Tool lines say what was read in
  the person's words ("Tablero de AGN", "AGN-12"), never an identifier of the wire. While a write waits for permission nothing
  moves: the badge says "necesita tu permiso" in `--warn`, the braille spinner and the energy border are off, and the one
  gradient surface is **Permitir**; the send button is disabled.
- **The host prompt of a write** (`.permission`) is the app's existing `.permission`, `-head`, `-input` and `-actions`, drawn here
  for the first time. A write tool is titled in the person's words ("Crear tarea en AGN", not the tool's name), with the plug icon
  that `icons.tsx` gives to `mcp__` tools; under it what the write carries, said in sentences ("Inicia: un chat"), so in the UI's
  face and wrapped (`.permission-input.is-prose`; the raw input of any other tool stays a mono `.permission-input`, keys dimmed
  with `.k`), one line saying what happens on each answer (`.permission-note`), **Permitir** (primary) and **Denegar**
  (`btn-danger`) and the reason field. A schedule's write adds the server's preview under it (`.permission-preview`: the
  expression in words and the next fires, on the schedule's clock and naming its zone when it is not the browser's); while that
  is read, the answers keep their room but are hidden (`.permission-actions.is-waiting`), so they appear once, where they stay.
  There is no "allow and always": a write has no suggestions to offer. On a phone the buttons are 44 px, side by side, and the
  reason field takes the next row with the short placeholder "¿Por qué no? (opcional)" because the app's sentence does not fit a
  phone's input; the build can keep the app's string if it truncates acceptably.

| Reference class | App class or component | Rule |
|---|---|---|
| `.as-hello`, `.as-hello-sub` | new, on `/assistant` | the greeting block, centred: the `claudio` illustration, the title and the line; no live figures |
| `.as-starters`, `.as-starter` (`-body`, `-title`, `-ask`) | new, the entry's suggestion chips | a two-column grid on desktop and one column on a phone; the button fills the composer. A `.badge.b-warn` on the right when it writes |
| `.as-recents-section` (`.as-recents-head`, `.as-recents-all`) | new, last on `/assistant` | "Recientes" and the link **Ver todas** (`--fs-small`, `--accent`, a 44 px target on a phone); absent while loading and with no chats |
| `.as-recent` (`-title`, `-meta`, `-word` with `.is-live`, `.is-idle`, `.is-bad`, `-time`) | new, a row of Recientes | a `Link` to the chat, 40 px (56 on a phone, two lines: the title, then "word · time"); the word in its status colour, idle said to a screen reader only; the time tabular and faint; hover is `--bg-hover`; nothing moves |
| `.as-recents-error` | new | one `--fg-3` line and a `btn-ghost btn-sm` **Reintentar**; no `ErrorBox`, no illustration |
| `.as-context` (`.x`) | `.chip` with a clear button | "Con <project> como contexto", first in the composer's `.composer-foot`; × is a 44 px target on a phone |
| the entry's composer | `StartComposer` of `@claudio/chat-ui` (`.composer`, `.composer-editor`, `.composer-foot`) | the chat's composer, not a box of its own: no "+", stop or permission chip, no energy border; model and effort behind the chips |
| `.as-greeting` | the first message of an assistant chat | `ClaudioMascot` at 24 px and one dimmed line; the same at the top of a reopened assistant chat |
| `.cell > .ai-mark` | the Más row | `ClaudioGlyph` on the tile at the size of the other rows' `.proj` |
| `.permission` (`-head`, `-input` with `.k`, `-note`, `-actions`, `-reason`) | `.permission`, `.permission-head`, `.permission-input`, `.permission-actions`, `.permission-reason` of `PermissionPrompts` | warn-tinted card, never gradient; the title is the readable name of the tool, the mono block is the input, Permitir is the screen's primary |
| `.permission-input.is-prose`, `.permission-preview`, `.permission-actions.is-waiting` | the same, for a write of the assistant | a write's detail in sans, wrapped (`pre-line`); a schedule's preview lines as one block; the answers hidden, not removed, until the preview settled (at most 5 s) |

### The editable Home: edit mode, the add-widget picker and the Documents and Flow widgets

Drawn for CW-34 (a Home kept per project, with Documents and Flow widgets) by `reference/tools/home_edit.py`, in
`DesktopInicioEditar`, `DesktopInicioAnadirWidget`, `DesktopInicioWidgetsNuevos` and `MobileInicioEditar`. `Main` and
`MobileInicio` stay as the All projects Home. The decisions the drawing takes:

- **Entry and exit.** The page head gains a quiet **Editar inicio** button (pencil, no gradient) beside "Nueva
  orquestación"; the phone gets it in the "⋯" Sheet of the head. In edit mode the head says "Editando el inicio de
  <project>" and swaps its buttons for **Añadir widget**, **Restablecer** and **Listo**. Listo is the zone's primary action
  but wears `.edit-done` (accent on `--accent-soft`), not the gradient: the logo and the top bar's New chat already are the
  screen's two gradient surfaces. The hero loses its `.grad-text` while editing for the same reason.
- **The head in the app** (`.home-editbar`: eyebrow, title, the sentence, then the three buttons). On All projects
  it takes the hero's place, as drawn: the page's `h1` in `.text-display` with the hero's halo. A project's Home keeps
  the project's own header and tabs above it (they are how the page is reached and the mode belongs to Resumen), so
  there the same head heads the tab: an `h2` at `--fs-title`. Restablecer is a quiet button with its arrow, disabled while the
  Home is still the default (there is nothing to reset). On a phone the head is the project's name as eyebrow,
  "Editar inicio" and Listo as a tall button; the assistant row and the tab cells step aside, and the FAB goes.
- **Each change saves at once.** There is no Save and no Cancel; Listo only leaves the mode. **Restablecer** returns this
  project's Home to the default layout and answers with a toast, "Inicio restablecido", with **Deshacer**; it never asks
  first, so reset costs one tap and is reversible. The stored layout is the project's own: another project is untouched.
- **A widget in edit mode** (`.widget-edit`) keeps its content (same text, same contrast) and changes its frame: a dashed
  `--line-3` border, and its head becomes `.widget-editbar` with the **handle** (`.widget-handle`, a grip, 32 px on
  desktop), the name, the **sizes** (`.widget-sizes`, a `.seg` of S, M, L and Todo, only the sizes the type allows, so
  Cifras and Límites show one) and **Quitar** (an ×, `--bad` on hover; no confirmation, the picker brings it back). The
  live energy border and rail of En marcha are off while editing: editing is not a live thing, and the spinners that are
  live keep spinning. The handle is a button: a pointer drags it, and the keyboard lifts it with Space, moves it with the
  arrow keys, drops it with Space and cancels with Escape, announcing each step in an `aria-live` region.
- **Carrying a widget.** The lifted one is `.widget-lifted` (accent border, `--shadow-pop`) and the place it will land is
  `.widget-slot` (dashed accent on `--accent-soft`, the words "Suéltalo aquí"). The accent marks a position, never the brand.
  Nothing animates: the slot appears where the pointer is and the neighbours do not glide.
- **Añadir widget** appears twice on desktop: in the head, and as a dashed `.widget-add` tile after the last widget. Both open
  the same picker, a dialog (`.dialog`, 640 px) on desktop and a Sheet on a phone. The picker lists only the types that
  fit the scope (a project's Home never offers Proyectos) and are **not on the page yet**: each type appears once, so the
  rest are shown as check chips under "Ya están en tu inicio" on desktop. A row is the type's icon in `.pick-ico`, its name,
  the `nuevo` badge on Documentos and Flujo, one sentence, the sizes it allows, and **Añadir**. A widget is added
  at the end of its area, at its default size, and the picker stays open so several can be added; Cancelar closes it.
  On a phone a row is the icon, the name and a 44 px Añadir; the description and sizes stay on desktop.
- **Phone edit mode** (`MobileInicioEditar`) is a list, not the page: one `.move-row` per widget with **Subir**, **Bajar**
  and **Quitar** as 44 × 44 px buttons (the first Subir and the last Bajar are disabled, in words through their
  `aria-label`), so no control needs a drag. There is no size control because a phone stacks every widget; the line under
  the title says so. Listo sits in the head as a `btn-lg`; **Añadir widget** and **Restablecer** close the list. The tab
  bar stays; the FAB goes.
- **The Documents widget** (`w_docs`: `.doc-row`) is a card headed with the docs icon, "Documentos", the document count in
  a `.count-pill` and "Ver todos". Each row is the file name in mono, its folder and its author in sans below
  ("docs/specs · Arquitecto"), the kind as a plain `.badge` (SPEC, ADR, DOC) and the age; it opens the document. The foot
  line (`.widget-foot`) says how many documents there are and how many are tied to tasks. Sizes M, L and Todo; an empty
  project uses the card's compact empty line, never an illustration (design system §4: a widget beside content).
- **The Flow widget** (`w_flow`: `.flow-row`) is headed with the flow icon, "Flujo", `.badge.b-ok` "activado" and "Ver el
  flujo"; with the flow off it says "desactivado" in `.badge` and keeps its rows. It lists what the flow is doing, in this
  order: runs in progress (`.rail-live` and the ring spinner, the key and title, the role and verb, the clock), cards
  that wait for the person (`.dot-idle`, "Hecho · espera tu aprobación", `.badge.b-idle` "te espera") and cards QA sent back
  (`.dot-warn`, "rebote 1 de 3", `.badge.b-warn` "devuelta"). The foot line gives the concurrency and the queue. Status
  colours keep their meaning and always come with a word.
- **Gradient count** (the status bar's thin usage bars are the shell and are not counted): Editar 2 (logo, New chat), Añadir
  widget 2, Widgets nuevos 2, phone 0. None of the new surfaces is a gradient and the energy border stays on the one
  working widget of the screen that is not editing.

| Reference class | App class or component | Rule |
|---|---|---|
| `.home-grid` (`.w-s`, `.w-m`, `.w-l`, `.w-full`) | the dashboard's 12-column grid | s = 4, m = 6, l = 8 and full = 12 columns, as `SIZE_SPANS`; a phone stacks them |
| `.widget`, `.widget-body`, `.widget-foot` | `WidgetCard` | the card of every widget: head, rows, an optional foot line (sans; literals in it in mono) |
| `.widget-edit`, `.widget-editbar` | new, edit mode of `WidgetCard` | the dashed frame and the head that holds the handle, sizes and Quitar |
| `.widget-edit-note` | new | in edit mode, the line a widget shows when its project has the modules it reads off (Documents, Team, Board) instead of an empty frame |
| `.widget-handle`, `.widget-sizes`, `.widget-remove` | `IconButton`, `Segmented`, `IconButton` | the sizes use the app's `Segmented`; every control has an `aria-label` that names the widget |
| `.widget-lifted`, `.widget-slot` | new | the widget in hand and its landing place; no motion |
| `.widget-add` | new, the end of the grid | a dashed tile that opens the picker |
| `.edit-done` | `Button` with a variant | Listo: accent on `--accent-soft`, not the gradient |
| `.pick-list`, `.pick-row` (`.pick-ico`, `.pick-text`, `.pick-name`, `.pick-desc`, `.pick-sizes`, `.pick-have`) | the picker's body in `Dialog` and `Sheet` | one row per type not yet on the page; rows are 64 px at least on a phone |
| `.move-row` | new, the phone's edit list | icon, name and three 44 px buttons |
| the strip of Cifras in edit mode | `.kpi-strip` inside `.widget-edit-body` | one row of three plain cells (no tile borders, no gradient hairline); the top row aligns to the start so Límites keeps its own height |
| `.doc-row`, `.flow-row` in a widget | scoped as `.widget .doc-row`, `.widget .flow-row` | the Documents and Team pages use the same names for their own rows; the widget's rule is scoped so theirs never reaches the card |
| `.doc-row`, `.doc-name` | the Documents widget's rows | mono name, folder and author, kind badge, age |
| `.flow-row` (`.flow-what`) | the Flow widget's rows | live, waiting and returned, in that order |

### Setup: the assistant, the sign-in panel and the secrets line

Drawn for [the in-app setup](plans/in-app-setup.md) (step 4, "Design") by `reference/tools/setup.py`, before the web
builds it (step 5). It reads the API of [setup.md](setup.md): `GET /setup`, the sign-in sessions (`LoginSession`,
`LoginState`, `LoginErrorCode`), the methods per tool (`SetupToolMethods`) and `SecretStorageStatus`. The styles are under
"Setup" in [claudio-ds.css](design-system/claudio-ds.css).

**Screens.**

| Screen | What it shows |
|---|---|
| `DesktopConfiguracionAcceso`, `MobileConfiguracionAcceso` | Step 1: the auth mode (Ninguno / Token) and the token shown once, with Copiar; on a desktop the secrets line too |
| `DesktopConfiguracionAgentesClave`, `MobileConfiguracionAgentesClave` | Step 2: Claude Code's sign-in panel, waiting for the person to approve a Claude account (`claude auth login`, relayed) |
| `MobileConfiguracionAgentes` | Step 2 on a phone with no Sheet open: a Sign in button per cell |
| `DesktopConfiguracionIntegraciones`, `MobileConfiguracionIntegraciones`, `MobileConfiguracionIntegracionesClave` | Step 3: GitHub ready, GitLab's key panel with its host, YouTrack's Conectar |
| `DesktopConfiguracionListo`, `MobileConfiguracionListo` | Step 4: the summary, with step 3 skipped |
| `DesktopAjustesSeguridad`, `MobileAjustesSeguridad` | Settings → Access & safety with the new Secretos card |

**The assistant** replaces the first run (`DesktopPrimerArranque*`, which stays as the drawing of the Agents step's
checking and nothing-found states) while `GET /setup` says `seen: false`. It is a full-height frame with no shell
(`.setup-page`, [the container plan](plans/container-polish.md) D7) with the wizard's `.steps` on top: Acceso → Agentes →
Código y tareas → Listo. The first-run Providers page keeps its own 760 px column (`.prov-first`).

- **The frame** is a grid of three rows, `100dvh` tall: the head (`.setup-head`: the brand line and the step bar), the
  body (`.setup-body`, the only part that scrolls) and the foot (`.setup-foot-bar`, on `--bg` with the hairline above it).
  Continue is never below the fold, and the `--glow-top` halo stays on the page. Head, body and foot share one centred
  track (`.setup-track`): 880 px, and 1180 px from a 1180 px window.
- **Wide** (1180 px and up): the body is two columns, `minmax(260px, 320px)` and the rest, with a 48 px gap. The left
  one (`.setup-aside`, sticky) holds the step's title and its explanation (44 characters per line at most); the right one
  holds the step's cards, 820 px at most. The step bar spans both. Below 1180 px the explanation sits above the cards, in
  one column. On a short screen (760 px of height or less) the head's padding drops to 16 px and the explanation clamps
  to three lines with a quiet **Más** to expand it.
- **A provider's row is laid out by the width of its card** (`.setup-list`, a container query at 640 px). Wide: the mark,
  then one column with three lines (the name with its state `Tag` right after it, the reason in `--fs-small`, and the
  version with the binary path), and the actions at the end, top-aligned. The reason of a ready row names the account
  ("Sesión iniciada como …"), so the row has no account line of its own. Narrow: the actions go on their own line under
  the text. The path is a literal the person may need to read, so it wraps and is never cut with an ellipsis.

- **The foot (`.setup-foot`, inside `.setup-foot-bar`)**: Volver (ghost, not on step 1), the step's count ("1 de 5 listo"), Omitir (ghost), and
  Continuar, the one primary. Listo has Volver and "Empezar a usar Claudio". A step the person skipped is `.step.skipped`:
  a dotted bar and "omitido" under its name, no status colour. On a phone the bar keeps only the bars
  (`.steps-bare`, the names stay for screen readers) and the header says "2 de 4 · Agentes"; the foot is `.m-foot` with
  Continuar full width and Volver and Omitir under it.
- **Gradient surfaces**: the logo and Continuar, two. Nothing else carries the gradient: no `.grad-border` on the
  cards, and every button inside a panel is neutral. On a phone the Sheet's own action may be primary (as YouTrack's access
  Sheet does), since the page's Continuar sits under the scrim. Claude Code's sign-in Sheet is the exception: its
  **Iniciar sesión** and **Guardar y comprobar** stay neutral, as on a desktop: it is one panel wherever it opens
  ([the container-polish plan](plans/container-polish.md), "The Claude sign-in panel").
- **Rows** are the providers' `.prov-row.compact` on a desktop and `.prov-cell` on a phone, for agents, `gh`, `glab` and
  YouTrack alike (their monograms from `providers.py`, `hosts.py`, `trackers.py`). The badges and words are the
  providers' table. A row that is not signed in offers **Iniciar sesión** (neutral, no external-link icon: it stays in
  Claudio); a ready row offers **Cerrar sesión** (ghost). Where signing out only forgets the key Claudio keeps
  it is offered only while one is kept, and its confirmation says so.
- **Listo** is the one screen with an illustration: the set's `welcome` (`il-md` beside the title on a desktop, `il-sm`
  on a phone), next to a summary and no live data. Each line (`.setup-sum-row`) has the tool, its account or why not, a
  badge (Listo `ok`, Sin sesión `warn`, or the plain "Omitido": skipping is not a state to colour) and where to change it,
  as a link in mono ("Ajustes → Claude Code"), 44 px high on a phone.

**The sign-in panel** opens under the row (`.prov-bin.signin`, the row gets `.open`) on a desktop, and as a `Sheet` on a
phone with the same pieces. One open at a time. It is the same panel in Settings → Claude Code and Settings →
Integrations, so nothing is assistant-only.

- **Methods.** A tool with both (`device` and a key: gh, glab) heads the panel with the `Segmented`
  control of `packages/ui/src/components/ui.tsx`, "Código / Clave", code first. A tool with one shows no choice. A tool
  whose key may go in several variables (`variables`) chooses with a second Segmented; the field's label is the variable's name when it is a variable.
  Claude Code heads its panel with its own **Cuenta de Claude | Clave de API**, the account first and no third way
  (`ClaudeSignIn`; the OAuth token is no longer offered anywhere).
- **Key**: a write-only field (`type="password"`, mono, never prefilled), the vendor's page to make one as a link with
  the external-link icon, a hint that says where it goes (`env`: "Se guarda cifrada y solo la reciben los procesos de
  …"; `stdin`: "… lo guarda en su configuración; Claudio no se queda con una copia"), then **Guardar y comprobar** and
  Cancelar. `gh` and `glab` add the host field (`defaultHost` prefilled); YouTrack keeps its access form.
- **Claude Code's account.** The CLI's own `claude auth login`, relayed as Cuentas does (open a link, approve, paste the
  code if the page shows one), into the `default` account, so the `claude` a person runs in the terminal works too. Idle,
  the panel is one sentence ("Inicia sesión con la cuenta de Claude que usas en Claude Code. Claudio abre el inicio de
  sesión y lo transmite; Claude Code guarda las credenciales y Claudio nunca las lee.") and the neutral **Iniciar sesión**
  button. Waiting is `.signin-device.is-link` (the link cut with an ellipsis and **Copiar enlace**, the code field with
  **Enviar código**, the braille spinner beside "Esperando a que apruebes", "caduca en 14:12"). A link nobody opened is
  `warn` with the clock ("El enlace para iniciar sesión ha caducado." **Pedir otro enlace**); a failed one is `bad`
  ("No se ha podido iniciar sesión." **Reintentar**). When the deployment sets `CLAUDE_CODE_OAUTH_TOKEN` or
  `ANTHROPIC_API_KEY`, a `warn` note (`.alert.alert-warn`) says the CLI uses it before any sign-in made here; when
  Claudio keeps a token from the old panel, another says that signing in replaces it, and when it keeps an API key,
  one says that signing in removes it ("Al iniciar sesión se quita la clave de API guardada en Claudio."). **Clave de API** is the key form
  with `ANTHROPIC_API_KEY` only and **Guardar y comprobar**.
- **Device code, starting**: the braille spinner next to "Pidiendo un código a …" and Cancelar. No energy yet.
- **Device code, waiting** (`waiting-for-person`): the box `.signin-device`, two numbered lines (open the URL, a
  `.signin-url` link in mono; type the code), the code in `.signin-code` (Geist Mono, `--fs-title`, tabular: it is a literal the person types) with **Copiar**
  (`CopyButton`, 44 px on a phone), and under a hairline the braille spinner, "Esperando a que lo apruebes" and the time
  left ("caduca en 14:12", from `expiresAt`). The box carries `.energy`: it is the screen's one live surface,
  and nothing else on the screen moves. Cancelar (ghost) under it.
- **Succeeded**: the panel closes and the row turns `ok` ("Listo"), its reason "Sesión iniciada como …". No toast is
  needed in the assistant; the row is the answer (Settings shows a toast, since its row does not change place).
- **Failed** (`.signin-result`, `role="alert"`): the sentence and the API's code under it in mono, then the action.
  `bad` for `cli-refused`, `not-signed-in`, `no-code` (its action is "Usar una clave"), `cli-missing` ("Ver instalación"
  ↗), `spawn-failed` and `timeout`; the others retry. `expired` is `warn` with the clock icon: nothing broke, the code
  only ran out, and the action is "Pedir otro código". `cancelled` says nothing: the panel closes and the row keeps its
  state. The copy of each is `FAIL` in `setup.py`.

**Tailscale** (added 2026-10-08, [setup.md](setup.md#tailscale)) reuses these pieces, with no new class but
`.tunnel-node` (the node's name with Cerrar sesión beside it, in Settings → Acceso remoto):

- **In the assistant** it is one `.prov-row.compact` (a `.prov-cell` on a phone) in its own `.card.prov-list` under the
  Access card, with the monogram "TA" (no brand art is added), the state as the tunnel tab's word in a `Tag`, and a
  sentence. Iniciar sesión and Cerrar sesión only where Claudio runs the daemon (the Docker image); elsewhere the row
  only says how the machine's Tailscale stands. Listo lists it, pointing at "Ajustes → Acceso y seguridad → Acceso remoto".
- **The panel** heads with "Enlace / Clave": Tailscale's sign-in is a link with no code, so it is named for what the
  person gets. A waiting link is the same `.signin-device` box with `.energy`, its two lines (open the link; sign in and
  connect this machine, with no code to type), the `.signin-url` link and **Copiar** in the code's place, and the same
  waiting line. The key is a write-only field with the `tskey-auth-…` placeholder and the admin console's link.
- **A long link (a Claude account's sign-in, Cuentas → Añadir una cuenta)** stacks the box in one column with
  `.signin-device.is-link`: the two lines, then the authorize link on one line cut with an ellipsis
  (`.signin-url-text`; the whole URL is its `href`, its `title` and what **Copiar** copies), then the code
  field and **Enviar código** at full width. In the two-column box the link's auto-sized column took the whole width
  and left the lines and the code field a word per line.
- **In Settings → Acceso remoto** a signed-out managed node shows the tunnel tab's warn alert with **Iniciar sesión en
  Tailscale** (the card's one primary) and Volver a comprobar; pressing it opens the panel inside the card (`.signin-card-body`,
  with Cancelar). It never asks for a link before the person presses it. No command is ever shown for the managed daemon.
- Not drawn in `reference/`: these screens reuse the drawn Access step, panel and tunnel card; a reference for them is
  left for the next pass of `setup.py`.

**Settings → Access & safety** gains a **Secretos** card first, from `SecretStorageStatus`: a `b-ok` "cifrados" badge and one
sentence on where secrets go and who receives them. With `keyBeside`, a `.callout-warn` "La clave está junto a los
datos" names the key's path, says it protects a copy of the files and not the volume, and recommends passing
`CLAUDIO_SECRET_KEY` in the environment, with a link to how. With no key (`sealed: false`) the badge is `b-warn` "sin
cifrar" and the callout says values are kept plain at 0600. The Access and Token cards follow, as the app has them.

**Decisions.**

- **The OAuth token leaves the UI.** Claude Code's vendor ships a sign-in a program can relay (`claude auth login`), so
  the panel offers it first and the API key second, and never `claude setup-token` ([the decision](plans/container-polish.md)
  D1). A token already in the environment or kept by Claudio keeps working; the panel only says which wins.
- **Expired is warn, failed is bad.** The status colours keep one meaning each: a code that ran out needs the person
  again (warn), a CLI that refused or broke failed (bad).
- **The panel's Save is neutral on a desktop.** With the logo and Continuar the screen already has its two gradient
  surfaces.

**In the app** (built in step 5; `apps/web/src/components/setup/`, `styles/setup.css`). Two reference names collide with
the app's: `.signin` and `.signin-head` are the sign-in screen's, and `.steps` / `.step` the stepper's. So the panel under a
row is `.prov-bin.signin-panel` with `.signin-panel-head`, and the step bar is `.setup-steps` / `.setup-step` with the marks
`.is-done`, `.is-current`, `.is-skipped` and `.is-pending` (`.setup-steps-bare` on a phone). The energy border is the app's
`.live-energy`; the token shown once in the Access step is `.token-once` (a neutral box, since nothing went wrong); the
Copy beside a code or a token is `CopyButton` with `shown`, a neutral button that reads "Copiar". The other classes keep
the reference's names (`.signin-device`, `.signin-steps`, `.signin-url`, `.signin-code`, `.signin-wait`, `.signin-result`,
`.setup-foot`, `.setup-sum-row`, `.setup-where`). The frame is `.setup-head`, `.setup-body`, `.setup-grid`, `.setup-aside`, `.setup-track` and `.setup-foot-bar`. Quiet actions (Volver, Omitir, Cerrar sesión, Cancelar) are the providers'
`.btn.prov-quiet`. Two additions the reference does not draw: "Omitir la configuración" in the assistant's header on a
desktop, which finishes it at once (`POST /setup/seen`), and, under a code host's row in Settings → Connections, a quiet
Iniciar sesión or Cerrar sesión at the end of each known host's line.

**Copy.** Steps: Acceso, Agentes, Código y tareas, Listo. Buttons: Volver, Omitir, Continuar, Iniciar sesión, Cerrar
sesión, Guardar y comprobar, Cancelar, Copiar, Reintentar, Pedir otro código, Usar una clave, Conectar, Empezar a usar
Claudio. Methods: Código, Clave. Waiting: "Esperando a que lo apruebes", "caduca en m:ss". Skipped: "omitido" on the
step, "Omitido" on a summary line. The `en` source follows the same structure ("Back", "Skip", "Continue", "Sign in",
"Code", "Key", "Waiting for you to approve").

### Guards: the Settings card and its locked rule

Settings → Access & safety → Guards (`GuardsCard`, `/settings/access#guards`) is the Guards section, after Secrets and before
Terminal. A `Card` with the status `Tag` (shield icon and a word: ok "activas", warn "observando", bad "no disponibles") and,
under the intro, one `.guard-status` line in the same colour. Then, in this order: the `Switch` of the automated runs, the
rule list, the `Switch` of "Solo observar" with a warn hint, the protected-files textarea (only while `protect-configs` is
on, with "Restaurar valores predeterminados"), "Probar un comando" and "Bloqueos recientes". There is no illustration: the
card sits beside other content.

- `.guard-rules` is one bordered list; each `.guard-rule` holds a `Switch` with the rule's name, its id in mono on the right,
  and a one-line description under it.
- **The locked rule** (`.guard-rule.is-locked`, `integrity`): a lock icon, the name and a neutral `Tag` "Siempre activa"
  instead of a `Switch`. It is a word, so a screen reader announces it without a control.
- "Probar un comando" is a `Select` (Bash, Write, Edit), a mono input at 16 px on a phone and the primary "Probar". Its
  `.guard-result` is an `aria-live="polite"` region: ok `Tag` "Pasa", or warn `Tag` "Se bloquearía" with the rule in mono and
  the reason.
- `.guard-event` rows (time in tabular sans, rule, outcome `Tag`, excerpt, link to the chat) wrap on a phone and never
  scroll sideways. A block is warn; `missing`, `unarmed` and `error` are bad; `observed` and `allowed-once` are neutral.
- Nothing moves: a block is not a live state.

### Audit log

Settings → Access & safety → Audit log (`AuditTable` in `pages/config/security/AuditCard.tsx`): the latest writes on the
group's screen and every write, filtered and paged, on its detail (`/settings/access/audit`). One `.audit-log` container
holds the same entries twice, and its container query displays one of them, so only one is in the accessibility tree
([plans/settings-reset-and-polish.md](plans/settings-reset-and-polish.md), D5).

- **What it did** is worded in the reader's language: the row's `route` (`PUT /chats/:id/claudio-mcp`) is a key of the
  `auditRoutes` namespace, generated from the route docs (`pnpm --filter @claudio/api audit:strings`). A row with no route,
  or a route this build does not know, shows the English summary the server stored.
- **Who** is a word in sans when it is one (`local` "Local access", `desktop` "Desktop app", `env` "Environment", `claudio`,
  `anonymous` "Anonymous"); a token id, a chat id or an OIDC subject stays a literal in mono, cut by an ellipsis with its
  full text as the title. `ActorName` (`pages/config/security/ActorName.tsx`) words it, and the terminal's history uses
  the same helper, so the two never disagree.
- **The request** is the method in mono and `--fg-2`, never bold, on its own line, then the path in mono under it, cut
  **in the middle** (`middleEllipsis` in `packages/ui/src/lib/format.ts`) so the end that tells two routes apart stays.
  A cut path takes focus and shows the whole path in a `Tooltip`, for a keyboard as for a pointer.
- **The result** is the status code and its word in a `Tag`: ok done, warn not allowed / read-only / rejected, bad failed.
- **At 560 px of the card and wider**, `.audit-table` has `table-layout: fixed` and fits the settings column with no
  sideways scroll at 1280: When about 11ch (the date and the time break onto two lines), Who 12ch, Request 22 %, Result 13ch
  (a long outcome wraps inside its tag), and What takes the rest and wraps. Every cell clips what it holds. Its `.table-wrap.is-paged` drops the shared 72vh cap: the pager keeps it short.
- **Below 560 px**, `ul.audit-rows` > `li.audit-row`, the `.guard-event` pattern with a `--line` hairline between rows and no
  card: time · who, with the result closing the line; what it did in sans; the method and the path folded by `shortPath(path,
  40)` in mono, `--fs-small`, `--fg-3`. A folded path is a `.audit-row-path` button (`aria-expanded`, the whole line, at
  `--touch` height) that shows the full path in place, wrapping anywhere.
- Nothing moves.

### Terminal: the person's own shell

The terminal ([plans/terminal.md](plans/terminal.md), §4) is the person's own shell, not an agent working. The
reference is `DesktopTerminal.html` (tabs, header with status and search, the screen; today the
status bar's panel holds them) and `MobileTerminal.html` (the full-screen route with its key bar), dark and light, drawn by
`reference/tools/terminal.py`. The rules:

- **Surface.** A `.term` frame on `--bg-1` with `--radius-lg` and a hairline `--line`, a 40 px header on `--bg-2`.
  No gradient, no `.grad-border`, no energy border and no `--live`: those mean an agent is working, and a shell
  is not. The one gradient of the page is the primary action, "Nueva terminal".
- **Palette.** `--term-bg` (the `--bg-1` surface), `--term-fg`, `--term-cursor`, `--term-selection` and
  `--term-ansi-0` … `--term-ansi-15`, in both themes, in `tokens.css` and `claudio-ds.css`. The 16 colours are
  muted to sit with `--sx-*`; each reads at ≥ 4.5:1 on `--term-bg` except black and bright black, which
  programs paint behind text (`packages/ui/test/term-tokens.test.ts` checks it in both themes). They are
  **content** colours: no status, badge, chip or other chrome uses them, and none equals `--ok`, `--warn`,
  `--bad`, `--live` or `--idle`. The app builds xterm's theme from these tokens and re-reads them on a theme
  switch; no hex in any stylesheet or component.
- **Type.** Geist Mono (the terminal is code), 13 px on a desktop and 12 px on a phone (the person's own setting, outside the scale), line height 1.2, ligatures off. The view
  waits for the font before it opens xterm, or the cell width is measured on the fallback font.
- **Status.** Always a word and an icon, in `.term-status` and in the tab: *Conectado* (ok), *Reconectando*
  (warn, no loop), *Terminó (0)* (neutral), *Terminó con 1* (bad), *Cerrado por inactividad* (warn).
- **Motion.** The cursor is a steady block; it blinks only at motion `full` with the tab visible, and under
  `subtle`, `off`, `prefers-reduced-motion` or a hidden tab it does not.
- **Tabs.** `.term-tab` (sans, 36 px) on a `.term-tabs` rail; the open one sits on `--bg-2` and joins the frame (the rail's line is an inset shadow, so the strip never overflows or shows a scrollbar; it scrolls along only when tabs overflow).
  A tab shows its close button only when open.
- **Full screen and window.** Two `icon-btn`s in `.term-head`, before the `⋯`, on a desktop and only for a
  running terminal: `Maximize2` / `Minimize2` (`aria-pressed`) and `ExternalLink`. `.term:fullscreen` drops
  the border and the radius. A terminal open in a window of its own shows `.term.term-detached` in the
  panel: the `ExternalLink` icon, "En otra ventana", one line of text and a quiet `.btn-small`
  ("Traer aquí"); its tab says the same in `.term-status.neutral`. The window itself is `.term-window`,
  the frame on `--bg` with 8 px around it and no app shell.
- **Phone.** A full-screen route, no tab bar: a back button, the terminal's title (mono), the status and a `⋯`
  `Sheet`. The key bar (`.term-keys`, `.term-key`) holds Esc, Tab, ⇧Tab, Ctrl and Alt (sticky: `.on`), the
  arrows, `|` `~` `/` `-` and ^C ^D ^L ^R; every key is ≥ 44 px, the bar scrolls sideways and sits above the
  keyboard. The terminal's own text stays at its own size (outside the scale), but its hidden input is 16 px so iOS does not zoom.
- **Panel above the status bar.** The terminal lives in the status bar. A **Terminal item** (`.statusbar-btn`: the
  `SquareTerminal` icon and the number of running shells, tabular) sits beside the usage and the
  account; it is a button with an accessible name ("Terminal: 2 en marcha") and `aria-expanded`, in `--fg-3`
  and `--fg` while the panel is open. It never moves or lights up: a shell is not an agent working. Clicking it
  and `Ctrl+\`` toggle `.term-dock.term-bar-panel`, a labelled region docked
  above the status bar on **every page**: `--bg-1`, a hairline `--line` on top, a `.term-dock-handle` resize bar
  (drag or arrow keys; height and open state are remembered per browser), the tabs (one per terminal, named
  after its project or folder, with its status word), a **"+"** (`.term-plus`, an `icon-btn`) and a hide
  button, then the open terminal in its frame. "+" opens a shell in the project chosen in the top bar; with
  All projects it is a `Menu` of projects (a `Sheet` on a phone). Esc hides the panel unless the focus is in
  xterm, a menu, a dialog or the search field. The panel has no gradient: the page keeps its own. A phone has
  no status bar and no panel: More → Terminals is a list of rows (`.term-list`, `.term-row`, 44 px tall) with
  "Nueva terminal", and a row opens the terminal full screen. The panel is the only desktop entry point: no page,
  project button, palette command or chat header button opens a terminal.
- **History on a phone.** In Settings, the history is a four-column table from 560 px of the card's own width (a
  container query on `.term-history`, not the viewport's) and wrapping rows below it: `ul.term-history-rows` >
  `li.term-history-row`, the `.guard-event` pattern, never a sideways scroll at 390 or 320. A row has three
  lines: the time (tabular sans), "·" and the actor; the directory in mono through `shortPath(cwd, 40)` as a
  44 px `.term-history-cwd` button (`aria-expanded`) that shows the whole path in place; and the end reason with
  the refusal `Tag` (warn). Only one of the two is displayed, so only one is in the accessibility tree. The actor is
  worded as in the audit log (`ActorName`: `local` "Local access", `desktop`, `env`, `claudio`, `anonymous`, in
  sans); any other actor is an id, in mono. The directory button's `aria-label` is the path it shows and "Show the
  full path" / "Hide the full path".
- **Context menu.** A right click on a terminal screen opens a `PointerMenu` at the pointer with
  Copy (disabled, with its reason "Select some text first", when nothing is selected), Paste and
  Search, the shortcuts in mono (`Ctrl+Shift+C`, `Ctrl+Shift+V`, `Ctrl+Shift+F`). The three entries are
  `terminalEntries()` (`components/terminal/terminal-entries.ts`), the same list that heads the `⋯`
  menu, so the two cannot drift. Shift + right click leaves the browser's own menu. The panel stays
  inside the terminal's frame, closes on `Escape` and gives the keyboard back to the terminal. A copy
  from it shows the `notices.copied` toast, as the `⋯` does, and so does `Ctrl+Shift+C`. On a shell
  that has ended, its last screen keeps Copy and Search, and Paste is off with "The shell has ended";
  with no screen left (it ended before the page opened) all three are off with that reason. A
  phone or touch screen has no context menu: a long press selects and the `⋯` sheet copies.
- **Paste sheet.** Where the page cannot read the clipboard (no `navigator.clipboard` over plain HTTP,
  or the browser refused), Paste opens `PasteSheet` (`components/terminal/PasteSheet.tsx`): a bottom
  `Sheet` on a phone and a 480 px `Dialog` on a desktop, titled "Paste into the terminal", with one
  `.term-paste` textarea (shell input, so in mono; 16 px on touch, autofocused), a `muted small`
  helper line that describes it ("Press and hold the box, then choose Paste" on touch) and the footer
  Cancel · **Send to terminal** (the zone's primary action, off while the field is empty). The text
  goes through the same clean, chunk and 1 MiB cap as any paste; over the cap the sheet stays open with
  the text. A refusal still says so in a toast, which names no key. A terminal in full screen leaves
  it before the sheet opens, since the sheet is drawn outside the frame.
- **Closing the last terminal.** The dock hides when its last terminal is closed (by the person, once
  the server accepted, or the server's `closed`) and, when the keyboard was on the dock, gives it back to
  what had it before the dock opened; a keyboard elsewhere on the page stays where it is. A terminal of any project keeps it open, a shell that ended by itself keeps its tab,
  and an empty first load still shows the empty state until its first shell opens.
- **Bounded height.** Every host of a terminal is bounded (`flex: 1 1 0; min-height: 0; overflow: hidden` down the
  chain) and `.term-screen > .xterm` is out of the host's flow, so the rows can never size their own host; the
  fit follows the host's box only.
- **Notes.** What limits the terminal (this machine only, the tunnel and a token from another device) is a
  `.term-note` line in `--warn` with an icon, never an illustration: the page has content.
- **Copy.** "Terminal" is feminine in Spanish ("la terminal"); buttons in the infinitive ("Nueva terminal",
  "Cerrar terminal"); sentence case.

### Guards: the row, the rules sheet, the header tag and the "N blocked" chip

Built for [guards](plans/guards.md). A block is not a live state, so nothing here moves; warn and
bad always sit beside a word and the shield icon.

- **`.guard-row`** is a graph's or a flow stage's row: a `Switch` with a visible label, a "Rules"
  button, a `.field-hint` and, when the guard or a rule that is on in Settings is off for this
  graph, a `.alert.alert-warn` line ("Workers will run without …", the rule ids in mono). It edits an
  override of the global settings, so what is left alone follows Settings.
- **`.guard-rules`** is the rules `Sheet` (a bottom sheet on a phone): one **`.guard-rule`** per
  rule with a `Switch`, the name, a one-line description and the id in mono; `integrity` is first
  and switches like the others (there is no locked row since D6 of
  [the regression fixes](plans/regression-fixes-2026-10-29.md)).
- **`.guard-tag`** is the chat header's `.badge`, a button: neutral "Guards" when armed, warn
  "Observe", bad "Guards not running". A press opens a `Sheet` with **`.guard-rules-list`**.
- **`.chip.guard`** is the warn chip of a task or a flow run, "N blocked" in tabular figures, a link
  to the chat at its first guard notice. It shows only when the count is above 0. Warn fill
  (`--warn-soft`), text in `--fg`, the shield in `--warn`.
- **`notice.is-guard`** is the transcript strip, warn; `.is-bad` when the guard did not run.

### On the local network: the first card of Remote access

Settings → Access & safety → Remote access opens with the card **En la red local** (`LanPanel` in
`RemoteAccessTab.tsx`, [plans/lan-access.md](plans/lan-access.md)), above the Tailscale card. It is
built like the tunnel's and adds `.lan-head`, `.lan-addresses`, `.lan-address`, `.lan-address-url`,
`.lan-address-actions`, `.lan-qr`, `.lan-bind-head`, `.lan-interfaces` and `.lan-interface`
(`claudio-ds.css`, `editors.css`). Not drawn in `reference/`: it reuses the drawn card, `Tag`, alert,
`Switch` and `Segmented`, with the layout of the plan's Design section.

- **The head** is the title, then the switch, the state in a `Tag` with its word, and the
  `Changed · Reset` slot of `lan.enabled`, at the end of the line (stacked under the title on a
  phone). The port and the interfaces each carry their own slot on their own line.
- **Five states, a word each:** Escuchando (ok), Apagado (idle), **Necesita un método de acceso** (warn;
  mode `none`, the switch disabled and an alert that links to Acceso, as the tunnel's does), **Puerto
  ocupado** (bad; "Otro programa ocupa el puerto N", what holds it in mono, the port field takes focus,
  and **Usar el siguiente puerto libre** is the same small button as the tunnel's) and Fallido (bad; the
  system's error in mono, with Intentar de nuevo). Where the deploy turns it off the card is the
  tunnel's "turned off" alert with the variable.
- **The addresses** are a list, not a surface: each URL in mono with Copiar and **QR**, no gradient and
  no energy border (the tunnel's address is the one that takes `.grad-border`, so a screen with both
  keeps within two gradient surfaces). One QR is open at a time, always in a
  `Sheet` (a side panel on a desktop, a bottom sheet on a phone), so opening it shifts nothing on the card. `QrCode` is the same dark-on-light SVG in both themes.
- **Interfaces** are `Segmented` (Todas / Elegir…), and with Elegir… one `Switch` chip per address
  (mono address, interface name beside it). The last one switched on cannot be turned off; it keeps its full contrast, and the hint says why.
- **The plain HTTP notice** is a warn alert, always on screen while the card listens, fails or is
  waiting on a port; never behind a click, and never shown while the card is off or refused (nothing
  travels then). It names Tailscale as the way for a phone.
- **Phone:** the card stacks, URLs wrap (`overflow-wrap: anywhere`), and every target (Copiar, QR,
  the segments, the interface switches, the port steppers) is at least 44 px.

### Another device in the status bar and the More sheet

Not drawn in `reference/`: it restyles the status bar and the More sheet. On another device's pages
the status bar's first item names that device (`.statusbar-server`: mark and name, cut with a
`title`), followed by the way back to this one; the phone's More sheet shows the same as a
`.more-connection.more-server` card (`CurrentDevice`, `apps/web/src/components/devices/CurrentDevice.tsx`).
The names say "server" because Servers, the feature that drew them first, was removed after the
device pages took them over ([decisions/remove-servers.md](decisions/remove-servers.md)).

### Devices and people: the marks, and the Me page

Decided in the mesh design round ([design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md));
the page is [me-page.md](me-page.md). No reference screen of its own beyond the round's previews; it
restyles what exists. Classes: `.device-mark`, `.monogram-glyph`, `.person-mark` (`.is-me`),
`.member-word`, `.nav-link.is-unavailable`, `.nav-off`, `.more-cell-off`, `.me-*` and `.sign-*`
(`primitives.css`, `shell.css`, `me.css`, `claudio-ds.css`).

- **A device's mark** (X1 C) is `DeviceMark`: the project `.monogram` tile with the device's kind
  glyph in the letters' place (`.monogram-glyph`), tinted by the device's hue (`markHue(id)`, one of
  `MARK_HUES`, never a status hue). It never stands alone:
  the name is always beside it. A revoked device's mark is dimmed (`.is-revoked`).
- **A person's mark** (X2 B) is `PersonMark`, a round monogram (`.person-mark`); the person using
  Claudio here is on the gradient (`.is-me`), which counts as one of the screen's two gradient
  surfaces. Where another person's text reaches a transcript their name is followed by the quiet
  `MemberWord`, "· miembro" (`--fg-3`, small, regular), never a badge. Lists of people do not use it.
- **A section off** (X5 B): while the mesh cannot run here, "Tú" stays in the sidebar quietened
  (`.nav-link.is-unavailable`) with "no disponible" and its icon (`.nav-off`, hidden in the icon rail),
  the reason in its tooltip and for the screen reader; the More cell says "No disponible"
  (`.more-cell-off`). It stays a link, because the page says why and what to do.
- **The page** has two gradient surfaces: Vincular un dispositivo and the person's own mark. Status
  words are `.me-word` with a `.tone-*` (icon, word and colour). Nothing moves but countdown digits.
  Two columns become one below 760 px of the page (a container query), the person first.
- **The code** is six boxes of one digit (`.me-code-boxes`, `.me-code-box`): 44 px targets, 16 px text,
  a wider gap after the third.
- **The confirmation of a signature** (`SignatureHost`, over any page) is a `Dialog` titled "Confirmar
  con tu clave personal": what will be signed in sentences (`.sign-words`, the names in the strong
  weight), the key line (`.sign-key`), the countdown, Rechazar and a confirm button named after the
  act (Revocar in the danger style).

### Devices across the shell: the switcher, another device's pages, the lists and Update all

Decided in the mesh design round (sections 2–4 of
[plans/mesh-screens-design-round.md](plans/mesh-screens-design-round.md), choices in
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)); the feature is
[devices-ui.md](devices-ui.md). It restyles the project selector, `.crow` rows, the bell and the Tú
cards. Classes: `.device-switcher`, `.device-item`, `.device-state`, `.devices-choice`, `.drow-*`,
`.notif-devices`, `.notif-device-item`, `.update-*` (`devices.css`, `claudio-ds.css`).

- **The switcher** (2.1 A) is the crumb's first root, before the project's: the project
  selector's button with the device's mark and name (`.device-switcher`). Its menu lists every device
  (2.4 A), this one first; each item's second line is a `.device-state` (icon and word in its tone:
  ok on, warn out of range, quiet off). Off and out-of-range devices stay listed, greyed and not
  choosable (`.device-item.is-off`). After them: "Actualizar todos mis dispositivos" with the number
  out of range, and "Todos mis dispositivos" (Tú), or "Vincular un dispositivo" while there is no
  other device. On a phone it sits in the top bar: its mark only on this device, mark and name on
  another one.
- **Mesh off** (X5 B): the crumb stays, quiet, with the off glyph (`.device-switcher.is-unavailable`);
  its menu says why and leads to Tú.
- **Another device's pages** (2.2 A, 2.3 A) live under `/d/<device id>/…`. Only the crumb says where
  the page writes; the status bar adds the device and "Volver a <este>" (`.statusbar-server`, reused),
  the More sheet the same card (`.more-server`). No band, no other colour. What a device may not use
  there (Tú, the terminal, Settings' access, hosts, remote access, guards, terminal and Claude's
  sign-in) is not drawn (2.5 A, 2.6 B). An off or out-of-range device's address is the `Unreachable`
  remote screen or an `Empty` with `install`, with the way back.
- **Lists across devices** (3.1 A): a `Segmented` "Este dispositivo · Todos mis dispositivos" above
  Chats and Orchestrations (`.devices-choice`). The list is one card of `.drow` rows mixed by time
  (3.2 A): state mark, title and project, the device (mark and name; the mark alone below 560 px of
  the list, a container query), and the time. Under the rows, one `.drow-missing-line` per device the
  view could not read (3.3 A), its name strong, the reason in words, "Actualizar" only when updating
  this device helps. No spinner while devices answer: one skeleton, never rows shifting in.
- **The bell** (3.4 A) shows "En tus otros dispositivos" first (`.notif-devices`): each request with
  its device's mark, chat, tool and the literal it asks about (mono), Denegar and Permitir through this
  device, and "Abrir en <device>" (3.5). It carries the warn rail on the panel's own surface, and the
  literal is shown whole, never clamped: it is what Permitir lets run.
- **Update all** (4.1 C) is in the switcher's menu, in the header of Tú's device list (a small
  button), and in a warn notice under the top bar when a device cannot talk to this one (the notice
  offers it only when updating this device helps). The confirmation (4.2 A) is a `Dialog` with one
  `.update-device` row per device: mark, name, what it will do as a `.tone-*` sentence with its icon,
  and the versions. The start button names how many devices it changes and keeps its width. The
  result (4.3 A) is a card on Tú with the same rows and Cerrar; only a download moves (braille
  spinner beside "Descargando").
- **"Mantener mis dispositivos al día"** (4.4 B) is a settings row at the foot of the device list
  (`.update-auto`): name, one line of consequence, the last run and the next one, and a `Switch`.

### Chats of a device that is off: the rows, the copy, Continue here and the original

Decided in the preview round of [plans/chats-across-devices.md](plans/chats-across-devices.md#the-screens-as-the-owner-chose-them-2026-12-20)
(1 A, 2 B, 3 C, 4 A); the feature is [devices-ui.md](devices-ui.md#chats-of-a-device-that-is-off). It
restyles `.drow` rows, the chat page's header and composer place, `Dialog`/`Sheet` and the Tú cards.
Classes: `.drow.is-stale`, `.drow-cover`, `.drow-inline-link`, `.drow-reach`, `.drow-stale-device`,
`.drow-word`, `.copy-*`, `.continue-*`, `.continued-*`, `.crow-continued`, `.copies-*` (`devices.css`,
`claudio-ds.css`). Nothing here is an agent working: no `--live`, no loop, no energy border.

- **Rows of an off device** (1 A) keep their place by time in "Todos mis dispositivos". They are quiet
  by token, never by opacity: the title in `--fg-2`, the rest in `--fg-3` (both 4.5:1 in either theme).
  The power glyph stands where the state dot was (`Ban` for a revoked device), and the device column
  says "Apagado · visto hace 2 h", "Sin respuesta · visto hace 5 min" or "Revocado" under the name,
  wrapping rather than cutting its time; a list with such rows widens that column to 200 px. Below
  560 px of the list the device's words move to a third line of the row (`.drow-stale-device`).
  The second line says, in this order: "Ya se continuó en PC-Yeyo hace 1 h · Abrir" (the link sits
  above the row's own, `.drow-inline-link`), "Sin copia en este dispositivo" (the row then opens
  nothing and does not light up), "Estaba trabajando" / "Te esperaba" with the pause glyph, or the
  project. An orchestration that was running says "Estaba en marcha" in words; its segmented bar counts
  what was running with what is left, so it carries no cyan. The title is the row's link
  (`.drow-cover`, its box covering the row). A device whose rows are listed gets no line under the list:
  it would say it twice.
- **The copy's page** (2 B) is the chat page with nothing that writes: no composer, Changes, logs, task
  output, menu or Stop; absent, not disabled. The header carries the project, the branch in mono and
  a `.copy-chip` "Copia de PC-Rati" with the device's mark. The composer's place holds `.copy-bar`:
  the eye glyph, "Solo lectura. Llega hasta las 14:32." and, when behind, a warn line "Falta el final:
  …" with its icon; then "Continuar aquí", the zone's one gradient. When the device is back the bar
  leads with "PC-Rati ya está en línea · Abrir el chat" and the page does not jump. On a phone the
  button takes the whole width under the text (44 px) and the tab bar steps aside, as on a chat. Search
  and subagents are the local chat's (a subagent opens in a drawer `Dialog`).
- **Continue here** (3 C) is a `Dialog` of 520 px, a bottom `Sheet` on a phone with the buttons stacked,
  Continuar aquí first. First what was left (`.continue-lost`): warn with its icon, "Quedó atrás." and the
  files in a `Collapsible` fold; ok with its icon, "Nada que perder. Todo estaba subido a las 14:32.";
  or quiet, "Sin datos." Never "nothing" without the time of a reading. A device that was working adds
  "si PC-Rati solo está suspendido, seguirá al despertar". Then `.continue-line`s: already continued
  (with Abrir), the repository missing (warn, "Elegir otro proyecto · Importarlo"), a fetch that failed,
  a start from the default branch, an older CLI. Then one sentence of where it opens (`.continue-where`)
  with "Cambiar", which unfolds two `Select`s (project, place) and a folder field; the first message
  (required); and one line "Modo: Preguntar · Opus · la primera respuesta relee ≈ 84.000 tokens, sin
  caché". A plan the server blocks shows why in words and offers only Cerrar. The dialog is anchored
  at the top, so a fold or Cambiar that opens grows it downwards; its links are 24 px targets (44 px on
  a phone), as is "Abrir" on a row.
- **The original** (4 A), once its device knows: `.continued-notice` over the chat, quiet, "Continuado
  en PC-Yeyo hace 2 h. Este chat sigue aquí, sin bloquear." and "Abrir en PC-Yeyo"; continued twice,
  "Continuado 2 veces en PC-Yeyo · hace 2 h y hace 20 min. Cada una en su rama." and "Ver las 2" (a menu).
  While its turn goes on it turns warn, "Sigue trabajando aquí." with Detener. An action is never cut:
  a long device name wraps inside its button, and the sentence gives way to the buttons. In the chats list the row says
  "Continuado en PC-Yeyo hace 2 h" in `--fg-3` with the same glyph (`.crow-continued`), never a badge.
- **Tú** gains "Chats de mis otros dispositivos" (`.copies-card`): the switch row (`.update-auto`'s
  layout) with its consequence, which changes with the switch, and "Espacio de las copias: 340,0 MB
  de 1,0 GB"; "Queda poco espacio: no se copian más chats" in warn with its icon; and one `.copies-device`
  row per device (mark, name, "40 de 42 chats copiados · 340,0 MB · actualizado hace 2 h") with
  Eliminar, which asks first. The caps are constants: said, never set.
- **The continuation's first message** draws the note Claudio adds for the agent as a plain `.fold`
  (`.fold-continued`, `transcript.css`) under the person's words, closed: "Continuado desde PC-Rati: lo
  que Claudio le dijo al agente" with the arrow glyph, its lines kept as written (`pre-wrap`). It is
  not a new look: the trigger is the muted line every fold has.

### Where a task runs, For you, and a shared project's decisions

Decided in the mesh design round (decisions 5.x, 7.x and 9.x of
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)); the features are
[mesh-placement.md](mesh-placement.md), [for-you-screen.md](for-you-screen.md) and
[mesh-shared-memory.md](mesh-shared-memory.md). They restyle what exists; classes in `mesh-projects.css`
and `claudio-ds.css`. Nothing here is an agent working: no `--live`, no loop, no energy border.

- **Where a task runs** (5.2 A). A task that left this device carries `PlacementMark` on its row and
  its graph node: the device's `DeviceMark` at 18 px and its name (`.placement-mark`), with a lock when
  it is pinned. A task that runs here shows nothing new. Its "Por qué PC-Rati" (5.3 B) is a `.fold`
  in the task's body listing the candidates (`.placement-candidate`): the chosen one first, in `ok`
  with its icon and its room, the others with why they lost in words. A device that went off (5.5 A)
  is the board's interrupted row (warn, `Zap`), "PC-Rati se apagó a mitad de la tarea." and
  "Reintentar aquí" as a plain button: several lost tasks would otherwise put the gradient on each. A graph placed here says "desde PC-Yeyo" under its
  name in the list (`.placement-from`, 5.6 A).
- **The placement switch** (5.1 C) is a `Segmented` in the launch form, "Solo aquí · En mis
  dispositivos", shown only for a graph with a worktree per task on a device with somewhere else to
  go. The pin (5.4 A) is a `Select`, "Ejecutar en": Automático, Este dispositivo, then each device
  with its mark, the ones that are off dimmed with "apagado".
- **For you** (7.x) is a view of Tasks and a Home widget. A row (`.for-you-row`) is the item's key
  (mono), title, project ("compartido" with its link icon when shared) and time; one reason by
  priority as an idle badge (`.for-you-reason`: Aprobar decisión › Decidir › Revisar › Te menciona ›
  Asignada) and "+n" for the others (7.3 A); then the reason's action and "Posponer" (a `Menu`, a
  `Sheet` on a phone). Groups (`.for-you-group-label`) are named by the action owed, by project, or
  none (by time). The view carries its count as a `.segment-count`. Below 560 px of the list the reason's
  action and Posponer fold into one trailing `⋯` sheet (44 px), so a row stays about 70 px tall. The widget draws nothing while nothing waits.
- **A decision** (9.1 C) is `DecisionCard` (`.decision-card`). On the journal's timeline it is compact
  (`.is-compact`): kind badge, time and author (as the journal's other entries mark them; "· miembro"
  after another person), the title, its status, and one fold "Ver lo decidido y el porqué" with
  Decidido, Contexto and the options rejected. The phone's journal is the same timeline, a rail with a
  dot per entry (`.journal-cards.is-timeline`). Under "Para aprobar" the card shows "Decidido" open, and
  its fold is "Ver el contexto y las descartadas". The status is a word with an icon: Aprobada (ok, with who
  and when), "Falta 1 aprobación" (idle badge, `.decision-missing`) with "1 de 2 · Ana la propuso hace
  1 h", or Retirada (neutral). Proposals stand apart above the timeline under "Para aprobar"
  (`.journal-to-approve`, 9.2 C). A replaced decision folds under its replacement ("Sustituye a 1
  decisión anterior", `.decision-replaced`, dimmed, never struck through, 9.3 B). On a phone the card
  is the journal card itself, with no second frame. Aprobar is a plain button, never the gradient: a
  list of proposals would otherwise carry several.
- **Writing a decision** (9.4) is the journal's dialog, anchored at the top so it grows downwards:
  free text, and "Añadir estructura" (which hands the focus to the title) turns it into
  Título, Contexto, Decidido and "Opciones descartadas" (an option and why per line, "Añadir otra").
  Its button says "Proponer" in a shared project. A chat's draft for the journal offers "Proponer como
  decisión", which opens the same form on it.
- **The approval rule** (9.5 C) is `ApprovalRuleCard` (`.people-rule`), on the Personas tab: a
  `Segmented` (Los miembros · Solo yo · Algunas personas), a switch per person, a `NumberInput` for
  "Aprobaciones necesarias" with how many can approve, a warn line when the rule cannot be met, and Guardar:
  each change is a signed entry.
  A member who is not the owner reads it as one sentence.

### A shared project's board, its Compartir tab and who syncs its trackers

Decided in the mesh design round (decisions 6.1–6.8 and 11.1–11.5 in
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)); the screens are
[mesh-shared-board.md](mesh-shared-board.md). They restyle the board's card and the settings' cards;
classes in `shared-work.css` and `claudio-ds.css`: `.shared-mark`, `.shared-assignees`,
`.shared-claims` / `.shared-claim`, `.shared-presence-word`, `.shared-board-presence`,
`.shared-readonly`, `.shared-filter`, `.shared-section`, `.shared-field`, `.shared-tracker-row`,
`.shared-tracker-stale`, `.shared-rate-line`, `.shared-sync-refused`, `.shared-policy-read`, `.workitem-static`,
`.workitem-assignee-marks` / `.workitem-assignee-names`, and the chip tones
`.iss-sync.is-neutral` / `.is-warn`.

- **Several assignees** (6.1 C): the first person's round `PersonMark` and "+n" in `--fg-2`
  (`.shared-assignees`); every name in the tooltip and the accessible name ("Asignada a ti, Ana y
  Rubén"). On a phone row the stack is a 44 px target. Roles stay squircles. The item page, which has
  the room, names every assignee instead: all their marks overlapped (`.workitem-assignee-marks`) and
  every name after them (`.workitem-assignee-names`), "Ana, Rubén y tú"; its picker checks each of
  them, and a pick adds or takes off one person, never the others.
- **Another person on an item** (X2 B): a member's comment and history line carry their name and
  the quiet `MemberWord` ("Ana · miembro"), a criterion they checked their round mark; never "tú". With
  the mesh off an id nobody names reads "Un miembro", still not the reader.
- **"compartido"** (6.3 C): a link glyph and the word, `--fg-3`, small, beside the project on every card
  of a shared project (`.shared-mark`), never a badge. "Compartidos con otros" is a toggle `.chip`
  (`aria-pressed`) after the facet chips on All projects; on a phone it sits under the search.
- **Who else works on it** (6.2 B, 6.8 A): a second, smaller line under the live strip
  (`.shared-claim`): the holder's round mark, "Ana tiene la reserva", the presence word and how long; a
  narrow column wraps it, and who holds the item is never cut. Presence is a word with a still dot (`.shared-presence-word`, ok when online, `--fg-3`
  otherwise): nothing on the board moves for a person, only for an agent working. The person's own
  claims are not repeated: the live strip says them.
- **The board's head** of a shared project names who of the others is online (`.shared-board-presence`:
  "compartido", up to four round marks, dimmed while offline, and "Ana en línea").
- **Read only** (`.shared-readonly`): a viewer, a removed member and a board whose mesh is off get one
  quiet line saying why, above the columns; never an alert, since nothing failed. Every control the
  server would refuse is hidden, not disabled (New task, a column's "+", the FAB, Select, Suggest,
  Import, dragging and the move menu); on the item page the line sits under the head, and each field
  shows its value as words (`.workitem-static`) with no pencil, picker, comment box or delete.
- **Settings → Compartir** (6.4 A, 6.5 C, 11.1 B): a shared project's settings are two tabs, General
  (as before) and Compartir. Under each choice a line in `--fg-2` says what it does
  (`.shared-consequence`), and in a tab narrower than 480 px the choices stack as 44 px rows. Compartir holds three `.card.shared-section`s: Política de entrada
  (segmented controls and a switch for the owner; everyone else, and the owner on a device without the
  person key, reads it as one sentence, "Crean tareas los miembros, y una nueva llega asignada a quien
  la crea.", with who sets it under it, `.shared-policy-read`, never disabled controls that read as
  their own; "Algunas personas" with nobody chosen keeps Guardar disabled and says why), Mi entrada (A mano · Con el flujo · Con un agente, then the agent and the device that
  acts, side by side until the tab is narrower than 520 px), and Sincronización de trackers. "Algunas
  personas" opens a row of pressed chips with each member's mark. The agent intake says nothing of the
  permission mode (6.6). Mi entrada is also the dialog asked right after joining ("Te has unido a
  claudio", Más tarde · Guardar).
- **Who syncs a tracker** (11.1 B, 11.3 A): one 44 px row per tracker (`.shared-tracker-row`): the
  tracker, a sync glyph, the person's mark and name, the device's mark and name, "desde hace 3 h"; "Tú ·
  este dispositivo"; or "Nadie lo sincroniza". An owner gone quiet is a warn icon and "sin noticias
  desde hace 26 h" (`.shared-tracker-stale`), in hours.
- **Taking the sync over** (11.2 B) is offered only where an import was refused: a `.callout` in the
  import dialog, "Este proyecto lo sincroniza Ana desde PC-Rati", what that means, and "Encargarme yo de
  la sincronización".
- **An issue chip of a shared item** (11.4 B, 11.5 B): a link outside the syncing member's scope is
  neutral, `--fg-2` and no dot, "sin sincronizar: fuera del alcance de Ana" ("fuera de tu alcance" when
  the reader syncs it; the Issues panel says the same, never "falló") (`.iss-sync.is-neutral`); a
  call limit is warn with its dot, "límite de llamadas" (`.iss-sync.is-warn`), and the Compartir tab
  adds a warn line naming whose account reached it (`.shared-rate-line`).

### Members and invites: the Personas tab, the invite dialog and joining

Decided in the mesh design round (8.1–8.7 and 9.5 in
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)); the screens are
[mesh-members-screen.md](mesh-members-screen.md). Classes in `apps/web/src/styles/sharing.css` and
`claudio-ds.css`: `.people-page`, `.people-list` / `.people-row`, `.people-role-trigger`,
`.people-problem`, `.people-rule*`, `.people-stable-label`, `.people-invite*`, `.people-ticket*`, `.join-*`.

- **The Personas tab** (8.1 B): the people in one card of rows split by a hairline
  (`.people-row`, 56 px, 44 on a phone): the round `PersonMark` (the person's own on the gradient), the
  name in `--fw-strong` with "(tú)" quiet, the facts in `--fs-small` muted, and the role at the end.
  "Invitar" is the zone's one primary. Nothing on it moves.
- **Roles** (8.6 A): the owner's role select is the controls' `.select-trigger` sized to its word
  (`.select-trigger.people-role-trigger`), its menu Miembro · Lector and "Quitar del proyecto" in the
  danger style at its foot. Everyone else reads the role as a word. Former members are not listed (8.7 B).
- **A refusal or a warning** (`.people-problem`) is words with their tone (`.tone-warn`, `.tone-bad`)
  in space reserved under the control (`.is-empty`), never a toast for a field.
- **The approval rule** (9.5 C, `.people-rule`): a card under the people with a segmented "Quién aprueba"
  and the approvals needed as a compact `NumberInput`; a rule nobody could meet is a warn line before it
  is saved; what waits for approvals is a word in `--idle`. Everyone else, and the owner on a device
  without the person key, reads it as a sentence that names the approvers and agrees with them ("Aprueba
  Ana; con 1 aprobación una decisión obliga.", "Apruebas tú"). Its Save keeps one width while it saves
  (`.people-stable-label`).
- **The invite dialog** (8.2 C, 8.3 C): two tabs, "Pegar su petición" and "Pegar su id de persona"; the
  code and the id are literals, in mono, 16 px on a phone. The ticket is a sunken mono block
  (`.people-ticket-text`, every character visible, selectable at once) or a QR on white, with "Copiar"
  and, where the browser has one, "Compartir…".
- **Joining** (8.4 C, 8.5 B): a page of its own (`.join-page`, at most 680 wide): the project, whom it
  is from, the checkout (a path, mono), two figures in `--fs-title` tabular, the person's items that will
  be shared in an `alert-warn` and listed with their keys, and Cancelar · Unirme. On Projects, "Unirse a
  un proyecto compartido" is a plain button beside the primary New project.

### The channel of a shared project: the Canal tab

Decided in the channel's design round (C1–C5 in
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md), previews in
`mesh-previews/channel.html`); the contract is [mesh-channel.md](mesh-channel.md), the plan
[plans/project-channel.md](plans/project-channel.md). Classes in `apps/web/src/styles/channel.css` and
`claudio-ds.css`: `.ch-layout`, `.ch-day`, `.ch-new`, `.ch-msg` (`.cont`), `.ch-agent-mark`, `.ch-mention`,
`.ch-sys*`, `.ch-react*`, `.ch-thread`, `.ch-actions`, `.ch-quick` / `.ch-picker*`, `.ch-composer*`,
`.ch-panel*`, `.ch-sheet*`, and `.ch-phone` for the phone's variants.

- **The tab** (C1): Canal, beside Personas, only for a shared project, with the unread posts and replies of
  others as an idle count (said in words to a screen reader). One stream, oldest at the top: a hairline
  separator per day ("Hoy", "Ayer", a date), "Mensajes nuevos" in the accent above the oldest unread post
  (read once when the tab opens, so marking posts as seen does not move it), and a segmented
  Todo · Personas · Agentes. Older entries load with "Ver mensajes anteriores" at the top.
- **A message** (`.ch-msg`): the 28 px mark, the name in `--fw-strong`, "· miembro" for another person
  (`MemberWord`), the relative time at the end in tabular figures. The next posts of one author within five
  minutes fold into the first (`.cont`). The person signs with their own name (C3), on a plain round mark:
  the gradient `PersonMark` would be one surface per post. An agent's post has its square mark with a
  sparkle glyph in its person's hue and "Agente de Ana", **no rail** (C2); its chat is a link only when it
  is this person's own chat on this device.
- **Text** is a member's words: Markdown through the app's renderer (`Markdown` with an `inline` pass),
  which never interprets HTML and draws an image as a link, so nothing loads by itself. Mentions of members
  are `.ch-mention` (accent on `--accent-soft`), the project's task keys the board's `.workitem-key.boxed`;
  neither is marked inside code or a link.
- **Events** (`.ch-sys`): one line with an icon in `--fg-3` (decision and done in `--ok`, always beside
  their words), the actor in `--fg`, the item's key boxed, the time at the end. Never replied to.
- **Reactions** (C4): native emoji in pills (`.ch-react .pill`), the person's own on the accent
  (`aria-pressed`), each named by who reacted. The short picker is 👍 ✅ 👀 🎉 and "+" for a dozen more.
  A viewer sees the pills as words, not buttons.
- **The floating bar** (`.ch-actions`): react, reply in thread and "⋯" (Copiar texto), shown on hover and
  while focus is inside the message, so Tab reaches it. It straddles the message's top edge, over its head
  and never its text; a folded post has no head, so there it stands above the row, touching it.
  "3 respuestas · 1 nueva · última hace 2 min" opens the thread; "1 nueva" (`.ch-thread-new`, in
  `--fw-strong`) shows only while a reply is unread.
- **The thread** (C5): a side panel beside the stream on a desktop (`.ch-layout.has-thread`, 400 wide,
  sticky), the root on top and the replies oldest first, with its own box; on a phone the whole screen with
  a back arrow to Canal. The address carries it (`?view=channel&thread=<op>`).
- **The box** (`.ch-composer`): a chat's composer without the energy border, since a draft is a person's.
  `@` lists the members (arrows, Enter or Tab, Escape), the emoji button inserts from the same picker, Enter
  sends. It holds the bottom of the screen however few messages there are (the stream takes what is left,
  and its messages end just above), on the stream and on a phone's thread. Under it, "Lo que escribas aquí lo ve todo el proyecto". A viewer or a removed member gets one
  line saying why there is no box.
- **The project's tabs** (`.project-tabs`): the strip closes its gap to 12 px below 1240 px of its own
  width and drops its icons below 1100 px. With ten tabs or more the icons go below 1240 px. With eleven
  (a shared git project, Arneses included) each step comes earlier, where the one before stops fitting
  in Spanish with a two-digit count on every tab: the gap below 1340 px, the icons below 1240 px, and
  below 1040 px the words at `--fs-small`, as every other tab strip, with a 10 px gap. So every tab
  and its count show in a desktop window from about 1270 px up (1280, 1440, 1536, 1600…); nothing hides
  behind a menu, a narrower window scrolls the strip, and a phone has the tab cells instead.
- **Empty**: `Empty` with the `chats` illustration; a filter with nothing is one muted line.
- **A phone** (`.ch-phone`): the filter spans the width, 44 px targets, the box at 16 px with "@" and send
  at its sides. On a touch screen (a coarse pointer, whatever the width) there is no hover bar: each
  message has its "⋯" (`.ch-more`, 44 px, in a column of its own), which opens, as a long press does, a `Sheet` with the quick reactions, "Responder en hilo" and
  "Copiar texto".
- Nothing here moves: no `--live`, no loop, no energy border. Seen is marked only for what is on screen
  (half a row in view, the tab visible), never before.

### My devices: the private space between one person's devices

Built from plan §6.3 ([plans/my-devices-channel.md](plans/my-devices-channel.md)); the contract is
[my-devices-channel.md](my-devices-channel.md). The plan's design round (W4a) did not run, so the tab
reuses the Canal tab's language and adds no new visual idea; screenshots of every state, both themes,
are in `mesh-previews/my-devices-*.png` for the owner's review. Classes in
`apps/web/src/styles/my-devices.css`, `me.css` and `claudio-ds.css`: `.md-private`, `.md-strip`,
`.md-device*`, `.md-chat*`, `.md-claim*`, `.md-catchup`, `.md-state`, and on Tú `.me-md-*`.

- **The tab**: Mis dispositivos (`LockKeyhole`), after Canal when the project is shared and in its place
  when it is not, for a git project on an enrolled device whose person has another device. Its figure is
  the unread posts and replies of the person's agents, an idle count like Canal's.
- **The head**: a lock and "Solo lo ven tus dispositivos" in `--fg-2`, no status colour and no gradient;
  the segmented Todo · Yo · Agentes and the tab's "⋯" at the end.
- **The strip** (`.md-strip`): one hairline card above the stream. Each device with its `DeviceMark`
  (20 px), its name in `--fw-strong` and "· este dispositivo", then its chats in this repository, the
  working one first: the ring spinner only on a chat whose turn runs now, a still dot on the others, the
  title (a link only for a chat of this device), and its task, item or branch (the branch in mono). A
  device that cannot take part comes last with why: off in `--fg-2`, an older Claudio in `--warn` with an
  icon. The topic claims under a hairline, each a tag icon, the topic in mono and who holds it. A
  catch-up is a line of tabular figures, still.
- **The stream** is the Canal tab's: `.ch-day`, `.ch-new`, `.ch-msg` with `.cont`, the thread link and the
  side panel. The person's own hand is their round mark and name with "en PC-Yeyo" muted; an agent's post
  has the square sparkle mark and "Agente en PC-Rati". No reactions (plan Q14). A revoked device's posts
  and a cleared device's history are one `.ch-sys` line each (`EyeOff`, `Eraser`).
- **Per post**, the hover bar holds reply and "⋯" (Copiar texto, and Publicar en el canal del proyecto
  in a shared project); a touch screen gets the `Sheet` as Canal does.
- **The tab's "⋯"**: Dejar de despertar / Despertar con los mensajes, this repository's size here (a
  disabled item that only informs), and Borrar el historial…, destructive, behind a confirmation that
  says how many ops and bytes it drops here and that the other devices keep their copy.
- **Empty and unavailable**: `Empty` with `chats` for an empty space, `projects` for a repository with
  no remote, `machines` (and "Ir a Tú") for a person with one device, and `machines` for a device whose
  Claudio is too old to have the space (`no-space`: "Claudio necesita actualizarse en este dispositivo").
- **Held writes and forks** (`.md-state`, under the catch-up lines of the strip): a line of `--fg` text at
  `--fs-small` with its status icon in the tone's `--dot`. A fork is `.tone-bad` with `CircleAlert` and
  comes first ("El historial de PC-Rati se bifurcó…", `role="alert"`); writes held until this device
  caught up are `.tone-warn` with `Hourglass` and the count that waits (`role="status"`). Shown only while
  they hold, never as decoration.
- **Settings on Tú** (`MyDevicesCard`, beside "Who wakes my agents"): three fieldsets, Despertar,
  Historial and Agentes, each row the wake card's `.me-wake-row`: a `Switch` that reveals a `NumberInput`
  when on, filled with the suggestion. The rule "Tus propios agentes no tienen límite salvo que actives uno" is a
  plain sentence in `--fg`. "Guardar todo" is said while no retention is on; turning one on asks first,
  with the count the daemon's dry run gave ("Se borran ahora en este dispositivo 1.234 publicaciones…"),
  and saves at once, asking nothing, when that count is zero.
- Nothing here moves but the ring spinner of a working chat: no energy border, no `--live` text.
- **Reviewed** (2026-12-26, `/ui-review`): the tab, the Tú card and the Shared projects card pass I1–I11
  and axe at 320 to 1280 in both themes, on `mesh-dev`'s fake daemon. The held and fork notices were
  reviewed on a substituted page answer, since the fake daemon never holds writes or forks.

### Messages across devices and people, claims and waiting messages in a chat

Decided in the mesh design round (10.1–10.7); the screens are [mesh-agent-card.md](mesh-agent-card.md).
They restyle the agent message card and the scheduled turns' fold; classes in
`packages/chat-ui/src/styles/transcript.css`, `chat.css`, `chats.css`, `apps/web/src/styles/me.css` and
`claudio-ds.css`.

- **Another of my devices** (10.1 C): its `DeviceMark` leads the head instead of the agent glyph
  (`.agent-msg-mark`, focusable, the device's name in its tooltip and accessible name), then the agent.
- **Another person's agent** (10.2 A): the same violet rail, dashed (`.agent-msg.is-teammate`): the
  colour still says "an agent", the dash "not mine". Their round mark, the agent, "de Ana"
  (`.agent-msg-of`, muted) and `MemberWord`.
- **Where a sent message stands** (10.3 A, 10.4 B): the last word of the head before the time
  (`.agent-msg-delivery`), an icon and a word: "En cola · PC-Ana apagado" muted, "Entregado" in `--ok`.
- **Someone else's claim** (10.5): advisory, so never a status colour. At the end of "Trabaja en"
  (`.chat-part-of-claim`) and as a chip in the composer's status row (`.composer-claim`, a pill with a
  hairline, which keeps its width while the other chips give way): their mark and "Ana tiene la
  reserva de AGN-12".
- **Messages that wait** (10.7 A): the scheduled turns' fold over the composer (`.chat-branches.chat-waiting`)
  with an idle icon, how many and from whom, and "Ver" in the accent; its rows (`.chat-waiting-row`) show
  each sender's mark, name, time and two lines of text. On the chat row, `.crow-waiting`: an icon and "2
  esperan" on `--idle-soft`.
- **Who wakes my agents** (10.6 C): on Tú, a card of rows (`.me-wake-item`): the project and a select
  trigger that says the rule ("Los miembros · 20 al día") and opens its editor, a `Dialog` (a `Sheet` on
  a phone) with a segmented control, two `NumberInput`s and two switches. The trigger's accessible name
  starts with the words it shows ("Los miembros · 20 al día. Cambiar en claudio"; WCAG 2.5.3), and it is
  disabled only while the rule is read. A rule that fails to load puts `.me-wake-error` in the trigger's
  place: one `--fg-3` line with what failed and why ("No se ha podido cargar la regla. No hay conexión
  con el servidor.") and a `.btn.btn-small` **Reintentar** beside it, the `.as-recents-error` pattern;
  never a spinner that waits for ever. The row stays while the retry reads again (the button `aria-busy`,
  keeping focus), and a rule that comes back hands focus to the trigger.

## 3. Live states and motion

| Situation | Pattern |
|---|---|
| Agent running a tool | braille spinner, a live verb ("Ejecutando"), the mono detail and the elapsed time as a running clock (`m:ss`) |
| A role working on a work item | the card's live strip: the role's squircle, the braille spinner, the stage verb, the clock, and the detail on its own line |
| Agent thinking, no tool | three bouncing dots and a shimmering "Pensando" |
| Task row in progress | ring spinner, plus the live rail on the row |
| A step of the agent's work, live | its piece, lit by `--piece-light` and animated, beside a title and a clock, with the verb in `--live` and the target on a sub-line. No energy border and no live rail on the step |
| Progress of an orchestration | segmented bar, one segment per task: ok, bad, live (partial fill), empty = pending |
| The one surface that matters now | **energy border**, one per screen: the composer of a working chat while the agent runs tools, and not while its answer is being written (the text is the live surface then), or the running orchestration or stage |
| Something is live somewhere | a pinging dot in the top bar chip or on the project row |

**A piece is lit only while its step is live.** The light inside it is `--piece-light` (a blue, never
`--live`) and the live verb beside it is `--live`: light plus motion say "working now", and the text
says it again. Finished pieces are graphite and still. At most four pieces move at once, and a 3D
frame is drawn only while one is live ([Steps on a timeline](#steps-on-a-timeline)).

Every loop respects the motion setting:

- **`[data-motion='subtle']`:** transitions only. No loops, no energy, no ping, no shimmer, and the
  braille glyph holds still.
- **`[data-motion='off']`** and **`prefers-reduced-motion`:** nothing animates. The stylesheet stops
  what CSS moves; the `motion` library animates from script, so `lib/motion.ts` tells it to jump to
  the end of every animation (`MotionGlobalConfig.skipAnimations`) while the level is `off`.
- **Background tab:** no loop (`data-hidden`): each animation gets one pass at most, never a pause,
  so an entrance that starts invisible still ends visible.

`e2e/specs/motion.spec.mjs` checks this.

---

## 4. Illustrations

Claudio has its own set of 18 SVG illustrations, drawn in the interface's language: hairline
strokes, nodes and graphs, terminal windows, and the brand gradient on one element. `board` and
`team` are drawn for the project ecosystem and are not in the app yet. There is no library
dependency and no third-party licence. The reference is `design-system/illustrations/*.svg` (each
file carries its styles, with dark fallbacks, so it previews on its own). The catalogue is on the
reference's `DSIlustraciones`, and the pattern in use is on `DSEstados`.

| Name | Use | Tone |
|---|---|---|
| `welcome` | New chat hero, first run, a compact Home when nothing is running | accent |
| `claudio` | the Claudio assistant's entry (`/assistant`), always. Claudio, the logo's prompt block, peeks out of the C, with the spark above its head and a prompt card at the mouth. It is the one illustration with the logo's own gradient (`f-logo`) and its spark colour (`f-spark`) | accent |
| `chats` | empty chat list, empty transcript | accent |
| `orchestrations` | empty orchestration list, no templates | accent |
| `schedules` | no schedules, a schedule that never fired | accent |
| `projects` | no projects, a project without worktrees | accent |
| `board` | a project's board without work items, the task list without items. The five fixed columns and the first card floating into Por hacer with the project's key | accent |
| `machines` | the Me page before this device has a person (create it, join one, or recover). Two machines joined by a line with an eye on it; the link flows, and the gradient is on one element | accent |
| `team` | a project whose Team module is on but has no members yet. The flow's three roles in order, the first arriving | accent |
| `evals` | a project's Team → Evals list without evals. A prompt card (the one gradient element, floating) over three tool-call rows: two ticks and one failed | accent |
| `no-results` | search or filters without matches, an empty usage range | accent |
| `not-found` | 404, a chat or orchestration that no longer exists | accent |
| `install` | Settings → General → Install, turning push on | accent |
| `cli-missing` | the CLI is not detected | warn |
| `signed-out` | the CLI is not logged in, or the wrapper asks for a credential (sign-in screen) | warn |
| `connector` | a connector needs authorisation, push is blocked | warn |
| `offline` | the API is unreachable | bad |
| `quota` | every account is exhausted (reserved: the app has no such state yet) | bad |

**How they are built in the app**

- One React component per illustration under `packages/ui/src/components/illustrations/`, plus an
  `<Illustration name size tone />` entry point.
- **Colour comes only from classes.** SVG presentation attributes don't resolve `var()`, so the
  classes (`.c1`, `.ln-grad`, `.f-tone` …) live in `styles/illustrations.css` and use tokens. The
  standalone SVGs' fallbacks are for previewing only; they never go into the app.
- The gradient, pattern and mask ids go through `useId()`. Several illustrations can share a page,
  and duplicated ids break silently.
- Sizes: `sm` 160 × 107 (phone, cards), `md` 240 × 160, `lg` 300 × 200 (full-page empty states).
- Tone: `tone="warn" | "bad" | "live"` sets `--il-tone`.
- `f-logo` paints with the logo's gradient (`--il-logo`, `--logo-blue` → `--logo-violet` in the
  kit's direction, a def of every instance), and `f-spark` with `--logo-spark`. Only a drawing
  derived from the logo uses them. `.cut` (a 3-unit `--bg` stroke) and `f-eye` paint with the
  page's `--bg`, so such a drawing stands on a page background, never on a raised card.
- Motion: `float` (4 px), `blink` (caret), `dash` (flowing links), `pulse` (the live node),
  `look` (the eyes' blink, 6 s) and `orbit` (24–36 s). Everything stops under
  `data-motion='subtle' | 'off'` and `prefers-reduced-motion`.
- Always `aria-hidden`: the title and text next to it say everything.

**The pattern.** An `Empty` with an illustration is:

1. the illustration,
2. a title,
3. one or two sentences on what happened and why,
4. the action that fixes it (primary), plus at most one secondary.

It goes inside a card when it takes the place of a list, and full page when there is nothing else
to show.

`Empty` takes `heading` when its title is the only heading of a page drawn with no shell around it
(the root route's render-error page, which replaces React Router's developer page): the title is then
the page's `h1` and not a `strong`. That page uses the compact icon version, not an illustration (the
not-found drawing reads as a 404 for a crash), sets its own browser tab title, and gives its two
buttons the phone's touch height under 767 px, because the shell's touch rule does not reach it.

Rules:

- At most one per screen.
- Never next to live data, and never decorative filler on a page that has content, **except the
  assistant's entry**. There the `claudio` drawing is the assistant's identity and is shown always.
  That page keeps the rule's intent: it shows no live figures, and the state words of its recents
  stand still.
- **An illustration's one gradient element is part of the drawing** (New chat's `welcome`, the
  assistant's C). It does not count as one of the screen's two gradient surfaces (§2, "Gradients").
  It takes a halo only where the screen has no other gradient surface, so `claudio` never has one.

**Claudio's marks.** One character, two drawings, both derived from the logo's prompt block.
`ClaudioMascot` (`illustrations/claudio-mark.svg`, 24 × 24, `packages/ui/src/components/icons.tsx`)
is the colour mark: the block, its eyes looking up and the spark, in `--logo-spark` with the eyes in
`--bg`. It reads from 20 px and is used where the assistant speaks (the first message of its chat).
`ClaudioGlyph` (`illustrations/claudio-glyph.svg`, 16 × 16) is the one-colour glyph, with the eyes cut
out, in `currentColor`: it takes the colour of its icon slot (nav items, palette entries, menu items,
buttons and the run tile, at 14 and 16 px), so a live run's tile still turns it `--live`. It is typed
as a `LucideIcon`, so slots that take one accept it, and it ignores `strokeWidth`.

The one exception is the page that could not start (`apps/web/boot-guard.js`): its bundle never
loaded, so neither React nor the illustrations exist. The guard writes the compact `Empty` by hand
(`.state.state-empty`, `role="alert"`): a title, one sentence, and Reload as the primary, in the
language the app would have used, with the words read from `shell.json` at build time.

Code that would not load says so in its own place, in words, and speaks of an update only while the
reload offer is up (its file answered 404): a route's page (`StalePage`, "This page did not load", the
compact `Empty` with Reload as the primary), a widget's cell (its `ErrorBox` with the Reload in
`.alert-action`, `.callout-action` in `claudio-ds.css`, at the row's end and its own height), the bell's and the detail panel's place (`ChunkGone`), and the composer's options (one muted
line, `OptionsGone`). Inside a piece that failed, `ReloadButton` is `quiet` (`btn btn-small`, no
gradient): several cells may fail at once, and the banner already holds the primary.

---

## 5. Diff comparator

Changes are reviewed inside Claudio. Nothing links to an editor or hands out a command to copy:
the comparator draws the unified diff the API already serves. The reference is `DSComparador`, the
`DiffView` component and the screens of the reference's **Changes** section; the classes are §18
of `claudio-ds.css`.

**Four rules**

1. **Only what changed carries colour.** Syntax is muted (`--sx-*`) and never uses green, red or
   cyan. Context lines are dimmed in Reading. The changed words of a line are one mark that spans
   their syntax runs, not a mark per token: a 2 px line under them in `--diff-add` or `--diff-del`,
   never a fill behind the text, which took the syntax on it under 4.5:1 (2026-11-11). Line numbers
   are `--fg-3` unfaded, for the same reason.
2. **What was removed folds away.** In Reading the file reads as it is now. A pill on the rail of
   the first new line of a block (`−2`) opens the removed lines in place; when nothing replaced
   them, the pill sits on a dashed seam between the lines they were between.
3. **One line, one rail.** A 3 px rail in `--diff-add` or `--diff-del` marks a changed line, and its
   number takes the same colour. A whole row is tinted, very lightly (`--diff-*-bg`), only in Unified
   and Side by side. A removed line's text is never faded on top of its tint: faded to 0.78, its syntax fell
   under 4.5:1 in the light theme (2026-11-11).
4. **Every change carries its why.** Where there is a transcript, the file header shows the intent
   of the latest step that touched the file, and each step shows the sentence Claude wrote just
   before the edit. One click reaches that place in the conversation.

**Modes**

| Mode | Draws | When |
|---|---|---|
| Reading (default) | the new file, rails, pills for what was removed, context dimmed | reading an agent's work top to bottom |
| Unified | old and new interleaved, both line numbers, a sign column | the familiar view; Step by step uses it for each patch |
| Side by side | matched lines face to face, the shorter side's padding hatched | from 1100 px of diff; the file list folds into a rail |

Removed and added lines are paired by similarity (over 0.45), not by position, so a line that moved
down a row still faces its old self. A phone offers Reading and Unified, and wraps long lines at 19
px rows instead of scrolling sideways.

**Pieces**

- **Rows** are 20 px, mono 12.5 px, line numbers tabular in a 54 px column (46 px in Unified, 40 px
  per side in Side by side).
- **Gaps** between hunks are one row: "21 unchanged lines · in `aheadCount()`" (the function comes
  from git's hunk header) and a ghost "Show". Opening one asks for the whole file once
  (`context=full`) unless it is over 5 000 lines.
- **Change fingerprint**: a 6 px strip, one segment per file as wide as its churn, split into added
  and removed; the current file ringed, the seen ones at 18 %. It is also navigation. A segment is
  never under 4 px: past what the strip's width holds, the smallest files share one neutral
  segment at the end (`.fp > i.rest`), which opens the first of them and is ringed when the
  current file is among them.
- **Block rail**: 14 px at the right of the diff, the file to scale, a mark per block (added,
  removed, or both halves), the viewport as a box, the current block ringed.
- **File map**: the tree by directory; a row is a status letter (M, A, D, R, B for binary), the
  name, the counts, a hollow dot when not committed yet, a check when seen, and the live rail with
  the braille spinner on the file the agent is editing right now. The selected row takes the
  gradient indicator, like the sidebar.
- **Steps**: a vertical line of dots, the selected one in the gradient, the pending one live; the
  intent clamped to two lines. A scrubber of dots sits under the header.
- **Keyboard**: `j`/`k` blocks, `n`/`p` files, `v` seen and next, `m` mode, `o` open the block's
  removed lines, `[` the file map, `/` filter, `←`/`→` steps. None fires while typing in a field.

**Tokens**

| Token | Use |
|---|---|
| `--diff-add`, `--diff-del` | rails, line numbers, signs, pills (they are `--ok` and `--bad`) |
| `--diff-add-bg`, `--diff-del-bg` | row tints in Unified and Side by side; removed lines opened in Reading |
| `--sx-kw`, `--sx-str`, `--sx-num`, `--sx-type`, `--sx-fn`, `--sx-com` | muted syntax, for code inside the comparator and the editor (`CodeEditor`, whose keys, punctuation and headings are the greys of `.code-ed .tk-*`) |

**States.** No worktree: Result is disabled with its reason and the screen opens on Step by step.
Nothing changed yet: compact `Empty`, no illustration (it sits next to the conversation). Binary:
said, not drawn. Over 5 000 lines: blocks only. Added: all rail. Deleted: one pill with its line
count, and no Side by side. Renamed without changes: "only renamed".

**Where it lives.** One screen for a chat, a task and the integration branch
(`/chats/:id/changes`, `/orchestration/:id/tasks/:taskId/changes`, `/orchestration/:id/changes`);
everywhere else, the compact summary opens it. The screen has no energy border: the live rail on
the file being edited is its only moving part.

---

## 6. Content rules

- Every string goes through i18n with `en` and `es` parity. The `es` copy follows `GLOSSARY.md`:
  - Spanish from Spain, with infinitive buttons ("Guardar", "Reanudar").
  - Sentence case everywhere. Never apply `text-transform: capitalize` to sentences: it is why the
    accounts page reads "Se Reinicia En".
- A chat's title is its first prompt. Its id and model id are secondary, in mono; the message count is
  secondary too, but a count is not a literal, so it is sans.
- The voice ([plans/claudio-designer.md](plans/claudio-designer.md)):
  - Mono is for literals the machine reads (ids, paths, model ids, commands, hashes, branch names,
    environment variables, code, diffs, logs, keyboard keys), and for nothing else: not section
    labels, badges, status words, counts, times, dates, durations, money, percentages or column heads.
  - Caps with tracking are one level only: the sidebar group headings and the More page's group heads.
    Every other section label is sentence case.
  - Four sizes (`--fs-title`, `--fs-section`, `--fs-body`, `--fs-small`, plus `--fs-input` on phone
    fields) and two weights (`--fw-regular`, `--fw-strong`). Weight never changes on hover or selection.
  - Numbers go through `Intl` (`formatPercent`, `formatNumber`, `formatCost` in
    `packages/ui/src/lib/format.ts`); copy never carries the `%` sign or a currency symbol.
- Money is `1.145,86 US$` in `es` and `$1,145.86` in `en`, with tabular numbers, in sans. Durations read
  `20:32` or `4 h 49 min`. Relative times are short.
- Text cut by an ellipsis or a clamp carries its full text (invariant I3). A non-interactive label
  renders as `FullText` (`packages/ui/src/components/FullText.tsx`, the hook `useFullTextTitle` in
  `lib/full-text.ts`): it keeps the element and class it is given and sets `title` only while the text
  is really cut, measured again on resize, on each render and once the fonts are in. Cut means its
  unrounded content width (a range over it) passes its box, not only `scrollWidth > clientWidth`: those
  are whole pixels and miss a box a fraction of a pixel short of its text, whose ellipsis is drawn all
  the same. A literal cut in the middle (a model id) is `MiddleCut` (`.middle-cut`, `.is-split` once it
  is long enough to split, never under ten characters then): its start takes the ellipsis and the
  title, its last eight characters stay. Cut text read only to a screen reader (`.sr-only`) is left out
  of the measure. A label made of
  parts (the chat header's subtitle) passes `full`. Inside a link or a button, the label span is the
  `FullText`, never the control. The phone tab bar's labels are never cut: a tab is at least as wide as
  its label (`minmax(min-content, 1fr)`), so at 320 px "Orchestrations" takes its width and the short
  tabs share the rest.
- A scroller reserves its scrollbar's room (`scrollbar-gutter: stable`, invariant I6): `.main`,
  `.settings-nav` and `.chat-inspector-body` do. A page that turns `.main`'s scrolling off (the chat,
  the review, a work item, the terminal) sets it back to `auto`, or `stable` would keep an empty strip.
- A field drawn inside a bordered wrapper (`.list-toolbar-search`, `.number-input`) shows its focus
  ring on the wrapper's `:focus-within`, and the field itself has none (invariant I11 counts the ring
  on the nearest ancestors when focus is what drew it).
- An empty state offers a next step: templates, examples or a primary action. A large empty block
  never sits above live data.
- Don't invent data. When the CLI doesn't report something, say so ("sin coste", "sin datos").

### Truncation and scroll

Nothing is wider than the pane it sits in. The owner's report of 2026-11-10 (a step card's risk tag
running past the card, the steps pane scrolling sideways because of it, diff lines cut with no way to
read them) is the case these rules exist for ([plans/agent-messages.md](plans/agent-messages.md),
"Overflow across the app").

1. **Fix the cause where it lives.** The fix goes in the shared primitive or the page's layout class
   (`packages/ui`'s `Tag` and `.badge`, `DiffView`'s line area, a list's row class), not in a one-off
   override on one screen.
2. **Single-line text truncates.** A label, a path, a tag or a title shortens with an ellipsis inside
   its container and carries its full text in `title` (`FullText`; `Tag` does it for its word). Every
   flex or grid child that holds text has `min-width: 0`; a bare text node in a flex row cannot take
   an ellipsis, so it gets its own box (`.ellipsis`).
3. **A state's word stays whole beside a title.** `.badge` keeps its automatic minimum width, so in a
   row with a long title the title gives way. A tag that is alone on its line may shrink to its card
   (`min-width: 0` on that badge) and then ends in an ellipsis. A tag that would crowd a path out of a
   narrow row moves to a line of its own (the risk tag in the steps list).
   The chat's detail panel is the case in point: an orchestration chat's origin chip (`OriginBadge`)
   carries the orchestration's name and the task's, which a person wrote, so its label sits in
   `.badge-text` and ends in an ellipsis; before, it widened the drawer's body to several times its
   width and the panel scrolled sideways. `overflow.spec.mjs` opens the panel over a long worktree,
   nine-digit token counts and that chip.
4. **Code and diffs keep their lines.** They scroll sideways inside their own block, with a scrollbar
   that shows on hover and focus. `.diff` outside a phone's wrap is one grid column
   `minmax(max-content, 1fr)`: every row is as wide as the widest line, so tints, rails, numbers and
   word marks stay on their line while it scrolls (in virtual rows, past 400, each row is as wide as
   its own line and never narrower than the block), and what is not code (notes, gap rows, review
   threads) stays at the block's width with `position: sticky; left: 0` and `100cqw`. A block that
   scrolls is a stop of its own (`tabindex="0"`, `role="region"`, labelled "Changes to {path}"), so
   the keyboard reaches the end of a long line. Side by side keeps each half in its column and cuts
   the line there: one long line would otherwise widen both halves and push the "after" side away.
   A phone wraps the code instead (`.diff-wrap`).

   Tool output follows the same rule, with no exception and on a phone too: a `Read` (`.code.call-lines`),
   a command's output (`.call-term`, `.call-stderr`) and any `pre.code` keep their lines
   (`white-space: pre`) and scroll inside their block. The numbers of a read file stay on the left because the
   text column is as wide as its longest line. Only prose wraps (rule 6). A phone does not turn them
   back into wrapping text (an earlier phone override did and is gone).
5. **The page and the panes never scroll sideways.** A pane that scrolls vertically (`overflow-y:
   auto`, which turns `overflow-x` to `auto` too) shows a horizontal scrollbar the moment a child is
   wider than it; that scrollbar is the bug, not the fix.
6. **Prose wraps.** Transcript bubbles, cards and dialogs break long unbroken tokens (paths, URLs,
   ids, keys) with `overflow-wrap: anywhere`.
7. **Fixed widths fit the longest copy.** A fixed column holds its longest value in either language
   (the Chats list's time column holds "hace 59 min"); otherwise it is fluid.

The guard is `e2e/specs/overflow.spec.mjs`, with the scan in `e2e/ui/overflow.mjs`: the screens of
the report and those listed with it, with long data and the Spanish copy, at 1280 × 720,
1906 × 1045 and 390 × 844 in both themes. A block wide on purpose (code, a diff, a table, a strip of
tabs or segments) is left out; anything else that should scroll sideways is marked `data-scroll-x`.

---

## 7. Checklist for every UI change

1. The diff has no raw colours, radii or durations: all go through tokens. The web test that
   guards this passes.
2. The screen works in dark, light, `motion=subtle` and `motion=off`.
3. At most one energy border and at most two gradient surfaces per screen, and one primary action
   per zone.
4. Status colour is paired with a word or icon, and the usage thresholds are 60 % and 75 %.
5. On a 390 px phone: touch targets are ≥ 44 px, inputs use 16 px text, and nothing scrolls
   sideways.
6. Icon-only buttons have an `aria-label`, interactive elements are real `<button>` or `<a>`, focus
   is visible, and the `a11y-*.spec.mjs` specs stay green. A control's name holds the words it
   shows (Label in Name): an `aria-label` starts with or contains them, or the control drops it and
   says the rest in a `.sr-only` span ([decisions/label-in-name.md](decisions/label-in-name.md)).
7. An empty, error or install state uses `Empty` with the matching illustration (§4), and uses at
   most one illustration per screen.
8. A new variant or illustration is added to this document and to `claudio-ds.css` in the same PR.
9. A diff is drawn with `DiffView` and follows the four rules of §5: nothing links to an editor.
10. The voice of §6 holds: mono only on literals, caps with tracking only on the sidebar and More
    group headings, only the four sizes and two weights, no weight change on hover or selection, and
    numbers formatted through `Intl`. `node scripts/design-lint.mjs` and
    `apps/web/test/design-voice.test.ts` enforce it; both must pass.

## The website

The public website (`apps/site`, described in [site.md](site.md)) is a Night Shift surface: it reads
the app's `tokens.css`, dark first with a working light theme, Geist, and every rule of the sections
above. What it adds is a type scale for a page that is read at large sizes and not operated, a few
rules the owner set when reviewing it, and the components below. The scale is mirrored in
`design-system/claudio-ds.css` and defined in `apps/site/src/styles/site.css`; the app's `tokens.css`
does not carry it, because no screen of the app uses it. `apps/site/test/css.test.ts` fails on a hex
colour (but `#fff` on the gradient), an `rgb()`, a pixel radius or a millisecond value in any of the
site's stylesheets other than the scale's own definitions.

### The display scale

| Property | Value | Use |
|---|---|---|
| `--fs-display` | `clamp(2.5rem, 1.2rem + 4.2vw, 4.75rem)`, 40 to 76 px | the home's headline, once per page, in `--fw-strong`, line height 1.02, tracking `--track-display` |
| `--fs-heading` | `clamp(1.875rem, 1.3rem + 1.9vw, 2.75rem)`, 30 to 44 px | a section's title and an inner page's H1, tracking `--track-heading` |
| `--fs-chapter` | `clamp(1.375rem, 1.1rem + 0.9vw, 1.75rem)`, 22 to 28 px | a chapter's title, the name in a row, a release's version, a tag's title on the API reference |
| `--fs-lead` | `1.125rem`, 18 px | the sentence under a title, the meaning in a row |
| `--fs-read` | `1rem`, 16 px, line height `--lh-read` (1.6) | long reading: a guide, the install page |
| `--track-display`, `--track-heading` | `-0.038em`, `-0.028em` | the two largest steps; the bigger the text, the tighter it sits |

Titles at `--fs-chapter` take `-0.02em` and the hero's story lines `-0.015em`, written where they are
used. The app's own sizes carry everything that is not a title or reading text: navigation, buttons
and fields at `--fs-section`, small print at `--fs-small`. Two weights still (`--fw-regular`,
`--fw-strong`), no weight change on hover or on the current page, no uppercase, no eyebrow above a
heading, and numbers tabular. Geist Mono is for what a machine reads: a command, a path, a version, a
route and its fields, a model id.

The page's measures are `--gutter` (`clamp(1.25rem, 4.4vw, 4rem)`), `--nav-height` (4 rem), `--page`
(96 rem) and `--measure` (34 rem, the width of a paragraph).

### The owner's rules

Taken in the review of the home's prototype on 2026-12-23 ([plans/claudio-site.md](plans/claudio-site.md#design)).

- **The gradient is the Install button and the scene's working windows, nothing else.** `--grad`
  fills the Install button (the top bar and the hero). In the hero's scene a window
  at work is edged with the brand gradient, `--accent` to `--accent-2`, which is the app's energy
  border. The home's install terminal has a plain `--border-strong` hairline, like every other block.
  Never a page background, never a button that is not Install; `--glow-top` is the one halo.
  `apps/site/test/design.test.ts` fails on `--grad` anywhere but `.btn-primary`, and on a gradient
  button that does not lead to Install.
- **`--live` is only what travels.** In the scene, the marks that run along the links between devices
  are `--live`, and nothing else is: a window at work is gradient, the Changes window it folds into is
  edged in `--ok`, and the phone asking for permission is edged in `--warn`, as are the marks that
  travel to it, the colour of something that waits for the person. On the light theme's pale floor a
  see-through mark blends into slate, so there the marks are drawn opaque, in the token's own colour,
  and grow in and out instead of fading. A label, a badge or a decoration is never `--live`, and no
  page shows a "live" badge for what is not running.
- **No step pieces.** The graphite 3D pieces of the chat's steps ([chat-steps.md](chat-steps.md),
  [decisions/webgl-for-step-pieces.md](decisions/webgl-for-step-pieces.md)) belong to the app and
  are not used on the site: the owner found them toy-like and unclear there. The 3D objects of the
  site are the app's own windows, drawn with stills of its recordings. They never play a video: a
  recording drawn as a video texture came out as a green block on the owner's Chrome, so the
  recordings play in the tour and on the features page, and the scene keeps its stills.
- **The scene stands out of the page.** Lighter slabs under the devices, a light under each one, and
  a darker pool of night under the fleet, so the windows do not melt into the page. In the light
  theme the pool is a shade and the labels take `--text`, so it reads as a shadow and not as a
  stain. The scene reads its colours from the tokens and is rebuilt when the theme changes.
- **Still when asked to be.** Under `prefers-reduced-motion` the scene is drawn once at rest and the
  hero is not pinned; on a phone the scene has a box of its own under the copy, its window in the top
  of the box and only the floor below it fading into the page. The loop stops when the hero leaves
  the window and in a hidden tab.
- **Flat where there is no real GPU.** A script in the page's head decides before the first paint
  whether the scene may run: WebGL2 on a real GPU (not SwiftShader or llvmpipe), 4 GB of memory or
  more, and no Save-Data. Otherwise the hero is flat, which is also what a reader without JavaScript
  gets: the copy and the whole story, no line of it marked, and a poster of the fleet at a fixed
  size, beside the copy on a wide window and under it on a narrow one. The poster has a light picture
  of its own for the light theme, in a hairline, not the dark bezel the recordings take.
- **Nothing moves under the reader's hand.** A control that changes what it says keeps its size (the
  copy button's labels share one cell), and a block with tabs is as tall as its tallest tab. Under
  40 rem the top bar closes its gaps so the logo, Install and the menu fit 320 px in either
  language, and under 60 rem a literal in a sentence may break anywhere: no page scrolls sideways at
  320, 390 or 768 px.
- **Rows, not cards.** A list of things that differ in name and meaning is rows with hairlines; the
  site has no grid of three cards, no decorative numbering, no emoji and no arrow appended to a link.

### Components the site adds

| Class | Where | Rule |
|---|---|---|
| `.nav` | the top bar of every page | fixed, `--nav-height` high, `--bg-glass` with a blur and a hairline `--border` under it. The logo (a dark and a light file), the sections in `--fs-section` and `--text-muted` (`--text` on hover and on the current page), the language as plain links (`.lang`), the theme as three pressable buttons (`.switch`), and Install, a `.btn.btn-primary.btn-small`, the one gradient button. Under 60 rem the sections fold into `.sheet`, a native popover, and under 40 rem the language moves into it; every target is 44 px |
| `.apart-list`, `.apart-item` | what sets Claudio apart | a `dl` of rows: the name (`dt`, `--fs-chapter`, `--fw-strong`, a link to its section) on 4 parts and what it means (`dd`, `--fs-lead`, `--text-muted`, at most 40 rem) on 7, a hairline between rows. No icon, no number, no card. One column under 60 rem |
| `.tour-body`, `.tour-chapters`, `.chapter`, `.tour-stage`, `.screen` | the home's tour and the features pages | the sticky screen: chapters at least 78 vh tall scroll past one `.screen` that stays at the window's middle and plays the recording of the chapter being read. The one being read has a 2 px `--accent` rail and its text in `--text-muted`; the others sit in `--text-faint`. `.screen` keeps the recording's 1280 × 800 shape, `--radius-xl`, `--shadow-lg` and `--border-strong`, with no gradient. A chapter told without a recording hides the screen (`data-empty`) rather than showing an empty frame. Under 60 rem the screen is hidden and each chapter carries its own (`.chapter-screen`) |
| `.terminal`, `.terminal-tabs`, `.terminal-panel`, `.terminal-body` | the home's install block | the install command by way, in tabs: the selected tab has a 2 px `--accent` underline and `--text`, the others `--text-muted`. Every way's panel is drawn in one grid cell and only the chosen one is visible, so the block keeps the tallest way's height. The body is mono, because a command is a literal; it scrolls sideways, so it takes the keyboard focus and is named for its way, and it has a copy button (`.copy`). The border is a plain `--border-strong` hairline, no gradient |
| `.copy`, `.copy-stack` | every command and code block | a quiet button that says "Copy", then "Copied" in `--ok` for a moment. Both labels share one grid cell, so the button is as wide as the longer one in either state and the command beside it never moves; a failure says so in `--bad`. What it copies is in its `aria-label`, and a hidden live region says what happened |
| `.clip`, `.clip-poster`, `.clip-video`, `.clip-play`, `.clip-alt` | every recording | a poster `<img>` under a muted, looping, inline `<video preload="none">` with a WebM and an MP4 source. It plays only while visible and while the tab is; under reduced motion or `saveData` it stays on the poster, with a 44 px play button labelled for the recording. `.clip-alt` says in words what it shows, for a screen reader only. A phone's recording (`data-shape='tall'`) is contained, not cropped |
| `.release`, `.cl-*`, `.hist-*` | the home's latest releases and the changelog | a release is a row: its version in mono and its date on the left, its groups with counts and its entries on the right, each entry linking to its pull request. A group is a heading, not a landmark. An entry is capitalised when the site is built, and one that starts with code, a path or an identifier is left as written; no CSS changes a text's case. A scope is a mono tag in a column wide enough for the longest one. The year's histogram is neutral (`--text-faint` bars, a tick per release): it informs, nothing in it is working now. "Breaking" is a neutral tag (`--bg-hover`, a `--line-3` edge, `--text`): a release that changes something is not a warning about the page. Filters are `.switch` buttons with counts, kept in the URL hash |
| `.api-op`, `.api-op-line`, `.api-method`, `.api-search` | the API reference | a route is a row, not a card: the method in a hairline label (`.api-method`, `--radius-xs`, `--text-muted`, never a status colour) and the path in mono lead it, then its summary, parameters and a curl example; request and response bodies fold until opened. The search box above the tag list takes "/" and the arrow keys and filters a static index in the page. A tag's page lists its routes and the other sections beside them, that list named apart from the top bar's ("API sections"), and leads with the tag's whole description, which the index cuts at two lines |
| `.install-choose`, `.install-way`, `.install-row` | the install page | a chooser of five questions that link to a way's section, and each way as a section of copyable blocks and rows of a fact and its value (what it leaves running, how to open, update and remove it). A command longer than its block is continued with a trailing backslash where that keeps what tells it apart in view (the script's options start a line of their own). No gradient and nothing that moves |
| `.prose`, `.code`, `.callout`, `.guide`, `.guide-pager`, `.practice` | guides, best practices | a guide is a `.prose` column at `--measure` with its contents list beside it on wide windows. A code block is coloured at build time in the muted `--sx-*` palette, at `--fs-small` on every page (the API pages included). An inline literal stays on one line on a wide window and may break anywhere under 60 rem. A callout is a note on `--bg-sunken` with a `--border-strong` edge and no status colour. A link is a target of 24 px at least on a desktop and 44 px on a phone |

## Landed

> **Landed** with the `claudio-designer` tooling (2026-10-17), the typographic voice of
> [plans/claudio-designer.md](plans/claudio-designer.md): four sizes and two weights, mono only for
> literals, caps with tracking on the sidebar and More group headings alone, no weight change on
> hover or selection, and numbers through `Intl`. It replaces the type scale and the mono and
> uppercase section labels written in this document; where an older note below still says "mono
> uppercase", "11 px" or "34 px" for something that is not a literal, this entry wins.
> `scripts/design-lint.mjs` and `apps/web/test/design-voice.test.ts` enforce it.

> **Landed** in the `night-shift` orchestration (2026-09-25), in full. The notes below are where the
> app settled something this document did not say, or said differently. The before/after pairs are
> in [`media/night-shift/`](media/night-shift/README.md).

**Tokens and theme**

- The v1 names hold the values and the v2 names are aliases, as planned. Besides the tokens in §1,
  `tokens.css` gained `--il-*` durations for the illustrations' loops and fixed `--swatch-*`
  colours for the theme thumbnails in Settings → General → Appearance, which show their own theme whichever
  one is on.
- The theme preference is always stamped on `<html data-theme>`, `system` included. Light tokens
  follow the OS only under `[data-theme='system']`. The pre-paint script in `index.html` resolves
  the same way, and a test runs it against every stored value.
- The browser's `theme-color` follows the stored theme, not the OS: under `system` the two metas go
  back to their media queries.
- `test/design-tokens.test.ts` fails on any hex, `rgb()`/`hsl()`, pixel radius or millisecond
  duration outside `tokens.css`, `#fff` on the gradient excepted.
- `.monogram` works out its colours per element from `--hue`, in `tokens.css`: a 14 % tint and
  letters mixed with `--text`, which keeps 4.5:1 in both themes from one rule.

**Components**

- `Empty` without an illustration is the compact version, restyled as a neutral tile (no violet
  halo). With `illustration`, it renders the §4 pattern under `.state-illustrated`.
- `ProgressBar` has a `segments` variant (one cell per task: ok, bad, live partly filled, empty).
  Past 32 tasks a cell would be thinner than the gap, so it falls back to drawing by share.
- `Stepper` has a `pipeline` form: a row of bars with the state in words under each label, which
  turns into chips when the box is narrow.
- There is one segmented bar, `ProgressBar variant="segments"` (`.progress-segbar`, in
  `primitives.css`), and Home, the sidebar's Live rows, a workflow started from a chat and the
  orchestration screens all draw it. `cells` passes the cells in an order of their own (one per
  agent, or Home's done-first order), `size="sm"` is the 4 px bar, `maxCells` lowers the point
  where it draws by share (12 in the sidebar), and `decorative` hides it from a screen reader where
  its numbers are already written beside it.
- Every bar that counts items by status is one `ProgressBar`; what each variant draws, and why the
  rest stay apart:
  - `.progress` / `.progress-seg` (`variant="bar"`): the share bar, one run per status. It also
    draws a workflow card's agents (`size="sm"`; it was a separate `.wf-progress` fill).
  - `.progress-segbar` / `.progress-segbar-cell` (`variant="segments"`): a cell per item.
    `.orch-timings-swatch` borrows the cell only as a legend swatch.
  - `.progress-blocks` / `.progress-cell` (`variant="blocks"`): the same thing in mono glyphs, for
    a row where no bar fits.
  - `.board-col-progress` and `.chat-part-of-progress` are not bars of their own: they are the
    layout (flex basis, hidden on a phone) that a screen hands to `ProgressBar` as `className`.
  - `.meter-track` / `.meter-fill` stay separate on purpose: they draw one quantity against a
    limit (usage, context, a probability) in a single fill whose tone is ok, warn or bad by
    threshold, not a count split by status.
- A chat that is a task of an orchestration opens with a context row, `.chat-part-of` (`.part-of`
  in `claudio-ds.css`): "Part of orchestration *name* · stage N of M", with the graph's
  `ProgressBar variant="segments"` at its end. The row is neutral: it is context, not the live
  surface, so it takes no gradient and no energy; the segments carry the only live colour. The
  name is the link and its box covers the row, so the whole line is the touch target. A chat that
  works for the graph without a task reads its role instead of a stage: "· integration",
  "· verification" or "· synthesis" (`ChatOrchestration.role`).
- Settings → Access & safety → Remote access offers nothing about the tunnel until Tailscale is ready. Not installed is
  `Empty` with the `cli-missing` illustration and the install link as the one primary action; every
  other way it is not ready (too old, service down, signed out, not connected, no HTTPS) is an
  `alert-warn` with the server's reason, the command to run or the admin page to open, and "Check
  again", with no illustration.
- The orchestration page ends with **"Where the time went"** (`.orch-timings`, `.timings` in
  `claudio-ds.css`), a card with a `Collapsible` whose trigger is the `--fs-small` label and at
  least 44 px tall. It is closed while the graph runs and open once it has ended. It is history, not
  a live surface: no gradient, no energy border, no motion. Its phase bar is the one segmented bar,
  `ProgressBar variant="segments"` with `cells`, cut by each phase's share (at least one cell each)
  in two **neutral** tones that alternate from phase to phase (`is-skipped`, and `is-pending`
  restyled to `--text-muted` inside `.orch-timings-bar`, since the bar's empty tone is too faint to
  read as time spent); the legend's swatches (`.orch-timings-swatch`) are the same cells. Durations are tabular
  figures in sans. Status colours appear only on waits and failed checks, always as a `Tag` with its word:
  a slot or a limit wait is warn ("waiting for a slot", "waiting on a limit"), a retry wait is idle,
  and a failed run of a check (`.orch-timings-run.is-failed`) carries a bad "failed". On a phone the
  figures, the critical path links and the checks stack at full width, and the bar keeps it.
- Settings → Access & safety → Remote access draws a tunnel's open address as `.tunnel-address` (`.tunnel-address` and
  `.qr` in `claudio-ds.css`): the URL in mono with copy, beside a QR code drawn in-house
  (`components/QrCode.tsx`). The block takes `.grad-border` while the tunnel is open, because it is
  what the screen is about; the start button is the gradient action only while there is no address.
  The QR code is dark on light in both themes (`--qr-ink`, `--qr-paper`), since not every camera
  reads an inverted one.
- Badges are sans, sentence case, so specs that read a badge's word match it as written.

**Shell**

- Desktop groups the nav as **Work** and **Space**, with **Live** under them. Under 900 px the
  palette trigger moves into the top bar as an icon.
- The status bar and Home read the 5 h and 7 d windows the same way: the accounts' readings first
  (the stream's `rate_limit_event`, else the CLI's cache, see [accounts.md](accounts.md)), then the
  CLI's last rate-limit event. Both come from
  one shared hook (`useUsageNow`), so nothing is fetched twice.
- The FAB shows on Home, Chats and Projects (New chat), Orchestrations (New orchestration) and
  Tasks (New task), always the icon alone, and nowhere else (`fabFor`); it hides while the page
  scrolls down and steps aside where the page offers the same action (`FabStandIn`). A page header's
  button for the same action takes `.page-action-fab`.
- The More sheet opens on the account and limits card, then the sections, a **Start** group (Run
  workflow, New orchestration), the API reference and the connection.
- Each section of the More sheet says its figure (`.more-cell-note`, sans, tabular): the projects, the
  accounts, the schedules and today's cost. A problem replaces the count with a badge and its word:
  exhausted accounts in bad ("2 agotadas"), connectors waiting for authorisation in warn ("1
  pendiente"). The figures come from the queries the pages use (`useMoreNotes`), and the lists only
  the sheet needs (accounts, schedules, connectors) are read while it is open.
- The project scope lives in the top bar on every page and every screen, a phone included: the
  chip MobileChats drew beside the Chats title, and `pageHoldsScope`, are gone
  ([persistent-filters.md](persistent-filters.md)). A page has exactly one `.project-selector`.

**Screens**

- **Home** draws its widgets in three areas (`top`, `main`, `side`). Two new widget types sit in
  `top`: `kpis` (agents running, waiting, today's spend) and `limits` (the 5 h ring with the weekly
  share, the account card at the bottom on a phone). "In progress" folds the orchestrations into the
  live widget and holds the page's one energy border while anything runs.
- **Settings** has eight groups and a search (General, Claude Code, Connections, Instructions &
  memory, Extensions, Decisions, Runs & spend, Access & safety): a vertical nav on desktop that is
  still one ARIA tablist, and on a phone a list of cells that opens a group, then a detail, each as
  its own screen. Addresses are `/settings/<group>/<detail>`; the `?tab=` ids redirect. See
  [Settings: groups, rows, details and search](#settings-groups-rows-details-and-search).
- **Chats** folds each row into a phone card with a container query on the list, not the window.
  On touch, checkboxes appear only after a long press.
- **Usage** picks its metric with the KPI tiles themselves (pressed buttons, the chosen one
  `grad-border`), next to a busiest-day tile.
- **Schedules** offers three templates on its empty state. They open the editor preset through a
  new `?cron=` parameter.
- **Sign-in**: the field's label is the sans section label (`--fs-small`, `--fw-strong`, `--fg-2`), as on `DesktopAcceso`. The app
  asks the guard once (`GET /api/security/auth`) before it draws anything, so a guarded wrapper
  opens on the sign-in screen instead of flashing the shell's skeleton first; past 1.5 s without
  an answer the shell draws anyway.
- **Chat**: the inspector drawer is 344 px wide, not the reference's 320, so the English tab
  labels ("Environment" the longest) fit beside the collapse button without being cut.
- **Orchestrations** open their templates from a secondary "Templates (n)" button in the page
  header, as the reference draws it, not from a tab. It keeps `?tab=templates` and reads as pressed
  while the templates are shown.
- **Orchestration detail**: on a desktop the header scrolls with the page, because its figures moved
  into the KPI tiles and the reference does not pin it. On a phone the header (back, name, state,
  `⋯`) sticks, as the phone reference keeps it above the scrolling body, and its `⋯` opens a
  `Sheet`. The pipeline says its states in its own lowercase words after the count ("1/1 ·
  hecha", "pendiente"), passed to `Stepper` as `stateLabels`; other steppers keep the shared
  words. On a phone every task but the one with the energy border is a one-line card (name, where
  it stands, time and cost), and its box, prompt and actions open under its chevron.
- Primary actions: when a list is empty, its empty state holds the one gradient button, and the
  header's button for the same action goes plain.

**Copy**

- Cost reads "sin coste" / "no cost" everywhere the CLI reported none, Home included.
- A running filter reads "En marcha" / "Running", never "En directo".
- The three words drawn in Spanish inside the illustrations go through i18n.

**Still open**

- The API's schedule `description` stays English; the web says the timetable itself in the UI
  language from the shared parser (see [schedule words](schedule-words.md)).

- The observability "stuck" badge stays bad (red): stuck is a problem, not a warning.
- `quota` is still reserved: the app has no "every account exhausted" state yet.

### Settings: groups, rows, details and search

The shape of Settings after the [settings IA plan](plans/settings-ia.md); what a person finds where
is in [settings.md](settings.md).

- **Two levels of navigation, at most:** the sidebar and the settings nav. Inside a group there are
  sections on one screen, never chips or sub-tabs. The nav (`nav.settings-nav`, one `role=tablist`
  of `.settings-nav-item`, with the dirty dot `.tab-dirty`) holds the search field and the eight
  groups, with no group headings: uppercase belongs to the sidebar alone. ↑ ↓ Home End move across
  the groups and `/` focuses the search.
- **A group's screen** is its title (`--fs-title`) and its sections. A section heading is
  `--fs-section`, `--fw-strong`, sans, and is the anchor `#<section>` scrolls to and focuses.
  Sections are 32 px apart and rows 12 px apart: space, not cards with borders (AP11). Each section
  saves on its own; Decisions has one save bar.
- **A row** is [the setting row](#the-setting-row-settings): tier, a consequence line of at most 60
  characters, label and control on one baseline. A changed dot and a Reset per row are not built
  (`PrefRow` draws neither; the plan's Outcome leaves them open for the owner). Every row carries `data-setting`, the id the search registry names.
- **A detail** is a screen of its own, reached from a row whose control is a chevron and a count
  ("Skills · 12 · 3 from plugins"; 44 px tall on a phone). It starts with a back link to its group
  (`← Extensions`, sans, `--fg-2`) and its title; on a desktop the nav stays beside it. An editor or
  a long list is a detail, not a section. A detail owns its filters, the group screen has none.
- **Phone:** list → group → detail, each a screen with `PhoneHeader` and its back button
  (`.settings-cells`, `.settings-cell`). The list starts with the search field (16 px), the theme
  `Segmented`, then one card of eight cells. Never a sheet inside a sheet.
- **Search** results replace the groups (the cells on a phone): the group in `--fg-3` above each
  label, at most 12, ↑ ↓ to move, Enter to open, Escape to clear, a line announced when nothing
  matches. Opening a result scrolls to the row, focuses its control and fills the row with `--bg-2`
  that fades over `--dur-slow`; the fill does not animate under the reduced motion levels.
  Results are 44 px tall on a phone.
- **Decisions** shows evidence, not a form: Who answers is the primary control (the Jev key and the
  model hint revealed with `grid-template-rows`), the cap per decision carries its cost per day, and
  each decision point is an evidence row (mode, decisions, agreement, disagreements linking to
  History). The Supervisor is one of those rows; it has no screen. The threshold shows only under
  Jev.

### The setting row (Settings)

A setting on a group's screen (`PrefRow` in `apps/web/src/pages/config/PrefRow.tsx`) follows the
anatomy of `settings-patterns.md`. It replaces the bordered Appearance rows, and General and
Claude Code are built from it ([settings IA plan](plans/settings-ia.md) §6.0).

| Class | What it is |
|---|---|
| `.pref-rows` | the rows of one section: a 12 px gap, no border between them (AP11), and the container the rows measure |
| `.pref-row` | label and consequence (`.pref-row-text`, `.pref-row-title`, `.pref-row-hint` in `--fg-2`, at most 60 characters) beside the control (`.pref-row-control`), on one baseline; below 560 px of its container the label stacks over the control |
| `.pref-row.is-stacked` | a row whose control is a block (a list, a form, the sign-in panel): the label over it at every width, the control at full width |
| `.pref-actions` | a line of buttons in the control column, with the answer they bring, wrapping on a phone |
| `.reserved-label` (`ReservedLabel`) | a busy button's states ("Check for updates" → "Checking…") in one grid cell, so the button keeps the width of the longest (AP10) |
| `.settings-detail-body`, `.settings-detail-tools` | a detail screen's content (Behaviour, Files) without a card: the detail's header names it |
| `.pref-row-change` (`SettingChange`) | the `[● Changed · Reset]` slot of a row: a 6 px `--fg-3` dot (a change is not a status, so never ok, warn or bad), "Changed" in `--fg-2` at `--fs-small`, "·", and the `link-btn small` Reset, on one line that never wraps inside itself (`white-space: nowrap`). On a desktop it sits **inline on the row's head line** (the end of the label's line, or of the control's line), so it adds no height; its column keeps its width while nothing is changed (`.pref-row-change-line.is-hidden`, `visibility: hidden`, `aria-hidden`), so nothing shifts sideways when it appears. On a phone (≤ 900 px or a coarse pointer) nothing is reserved: the slot takes no room until the value differs from the default (`data-shown="false"` is visually hidden, its live region still in the tree), and then a line of its own under the consequence, left aligned |
| `.setting-change-row` | a row that carries the slot: a grid on a desktop whose first line (the row's first child, or the first line of the `.field` or `.settings-row` it holds) shares the top line with the slot's `max-content` column, everything under it at full width; a flex column on a phone. A decision point (`.dp-point`) places the slot in its own grid, between the name and the modes |
| `.pref-row-change-reset` | Reset: a 24 px target on a desktop (its padding given back by a negative margin, so the head line does not grow), `--touch` on a phone. Its tooltip reads "Default: {value}" and its `aria-label` names the row and the default |
| `.pref-row-change-error` | a failed Reset: the server's message in `--bad` with its icon, in the slot; the value stays |
| `.pref-row-overridden` | "Overridden in N projects", appended to the consequence line after "·": `--fg-3`, a link to the first project's settings, the names in a tooltip. A fact about a whole section (the provider's limits) sits on the section's head line instead (`.settings-section-head`) |
| `.settings-section-head` | a section's title and one fact about the whole section on the same line, wrapping under it on a narrow screen |
| `.prov-bare` | Claude Code → Provider: the one provider row on the screen, not in a card, its padding hanging outside the column so its mark lines up with the section heading |

A row whose value has a default carries a `SettingChange` (`PrefRow`'s `change` prop, or placed by
the screen where the row is a field, a switch or a decision point, inside a `.setting-change-row`).
On a phone the slot's line appears with the person's own edit, a shift within 500 ms of their input
that layout-shift scoring does not count. A Reset does not take it away: the line goes when the
server answers, which on a phone over the LAN or the tunnel is long after the tap, so it keeps its
room hidden (`.pref-row-change[data-held]`) until the person's next change, and so do the row and
each of its parts (`[data-change-held]`, the heights they had at the tap), so what depends on the
value (a decision point's consent line) leaves room instead of moving what follows it; a field a Reset closes (the spend cap's amount) keeps its room
(`.settings-reveal.is-held`) until their next toggle. A server setting reads its state
from `GET /settings/state` and resets through `DELETE /settings/state/:setting`; Appearance and
Notifications reset the browser's own keys with the same slot. After Reset the control shows the
default, the slot hides, focus moves to the row's control and a polite live region says "Restored to
the default"; there is no toast. A value the environment sets keeps its `EnvNote` and gets no Reset.
A row the person builds item by item, an identity, a credential or a log has no Reset.

Every row carries the `data-setting` id that `settingsIndex.ts` names, so a search result lands on
it. A signed-out account is `warn` everywhere (it needs authorisation), in the Sign-in section and
on the Provider row alike.

### The diff comparator (§5)

> **Landed** in the `changes-review` orchestration (2026-09-28), as
> [plans/changes-review.md](plans/changes-review.md) planned it. The notes below are where the app
> settled a detail of §5 differently or said something §5 did not. The before/after pairs of its
> consistency pass are in [`media/changes-review/`](media/changes-review/README.md).

**Where the code is**

- `lib/diff.ts` (parse, pair, fold, the rows of each mode) and `lib/word-diff.ts` (the token LCS)
  are pure and unit-tested against the reference's sample diffs. `components/changes/` holds
  `DiffView`, `BlockRail`, `Fingerprint`, `FileMap`, `FileReview`, `Intent` and the review's rules
  (`review-model.ts`); Step by step is `components/changes/steps/`, its rules in `steps-model.ts`.
- `styles/diff.css` is the comparator (§18 of `claudio-ds.css`, after the project ecosystem's §15 to §17; its step list is `.edit-steps`/`.edit-step` there, because the wizard's stepper is `.steps`/`.step`); the review screen's own styles
  sit beside its components (`changes.css`, `steps/steps.css`) and every rule is scoped under
  `.changes-review`, because the compact summary reuses some of the class names (`.changes-file`)
  and the review's stylesheet stays loaded once the page has been visited.
- The comparator's strings live in the `components:diff` namespace, the screen's in `changes`.

**The comparator**

- Operators stay in the foreground: the GitHub themes paint them as keywords, the reference does
  not. A language only shiki knows stays plain inside a diff (`highlightRoles` returns `null`).
- Side by side is offered neither for a deleted file nor for an added one: with one side empty it
  only doubles the width. Both fall back to Unified, as a narrow window does.
- A file with no text to compare (binary, too large, only renamed) drops the mode switch and the
  block counter.
- A patch shown on its own (a step's) starts at its change: `DiffView` takes `trimEdges`, which
  drops the gaps before the first hunk and after the last and keeps the ones between hunks.
- Past 400 rows the rows are virtualised and measure from a box of their own. The block rail merges
  the blocks that land on the same stretch of it into one tick and keeps the viewport box in its
  own state, so a 20 000-line diff scrolls at 17–33 ms a frame and is never asked for with
  `context=full` (`changes-large.spec.mjs`).
- **Contrast.** The diff's dimmed context and its line numbers sit under 4.5:1 by design (rule 1:
  only what changed carries colour). The review's chrome (header, file map, file header) is held to
  the full contrast rule; axe scans the diff itself without `color-contrast`. Everything else on the
  screen follows the global rule.
- The fingerprint's segments draw 6 px but take a 24 px hit area in the header, which axe's
  target-size rule asks for.

**The review screen**

- `?scope=` (a commit's sha, or `uncommitted`) joins the deep links of §5, so a scope survives a
  reload and can be shared.
- "Seen" is keyed by the file's status and counts (so the map can tell before a diff is read) and
  by the hash of its diff once read; a browser keeps the seen files of the last 60 sources.
- The why line and Step by step's heading quote the intent through one `Intent` component: what
  Claude put between backticks is drawn as code, in the language's quotes («» in `es`, “” in `en`).
  The why line says the step's time as hours and minutes and is hidden when the source has no
  steps; on a phone it follows the sentence.
- The file map's legend draws the braille spinner's resting glyph beside "Claude is editing": only
  the row of the file being edited moves.

**Everywhere else**

- **Review the changes** takes the gradient only in the chat's inspector, where it is the zone's
  one action. The task panel and the integration card draw it as a plain button: an orchestration's
  page already spends its gradient on relaunching and the pull request.
- A chat outside a repository lists, in its summary, the files its steps wrote, and opens the
  review on Step by step.
- The transcript's edit chips share the folded step's line, as `DesktopChatCambios` draws them; an
  opened step takes the row and pushes them under it.
- "See it in the conversation" opens `/chats/:id?at=<entryIndex>`: the chat drops `?at=` from the
  address and marks the entry for a
  moment in the accent, where a search hit takes the warning colour.

**Fixed after landing** (2026-09-28, `fix/changes-review-polish`)

- The fingerprint measures its strip and folds the smallest files into one neutral segment once
  the 4 px minimum per file stops fitting: with 87 files it was 520 px wide inside the 308 px
  inspector, and 904 px on a phone for an integration branch, and the panel scrolled sideways.
- The compact summary's file rows bleed only into the panel's left padding: bleeding right as well
  made every summary 8 px wider than its panel.
- The Result / Step by step switch is the app's `Segmented` control, so it takes the arrow keys and
  the tab order like every other one; a lens out of reach is dimmed and says why.

### The ecosystem design review

> **Landed** in orchestration 7 of the [project ecosystem](plans/project-ecosystem.md)
> (`ecosystem-design`, 2026-09-28). Screen by screen, what the app applied and left is at the end of
> [the review's note](design-system/ecosystem-review.md#applied-in-development).

Where §2 planned an app name and the app settled on another:

- `.model-pick` is `ModelPicker` with the reference's own `.model-pick` class, not `.model-picker`.
- `.run-fail`, the failed run's banner at the head of its chat, is `.chat-run-failed` in
  `chat.css`, since the chat page draws it; `.flow-run-failed` does not exist.
- `.flow-run*` lives in `pages/team/` (`runs.tsx`) and `team.css`, not in `components/team/`.
- The skeleton cards are `.workitem-card.is-skeleton`, and the task list's foot is
  `.workitem-list-more`; Team activity's foot is `.list-more`.
- `.m-head` is `PhoneHeader` (`.phone-head*`, `components/shell/`). Which routes it heads is one
  table, `PHONE_HEADER_ROUTES` in `phone-header.ts`: every phone detail screen, the tab roots keeping
  the top bar ([phone-headers-rest-of-app.md](plans/phone-headers-rest-of-app.md)). A page built on
  `PageHeader` heads itself on a phone through its `phone` prop; the chat (`.chat-head`) and the
  review of changes (`.changes-head`) keep their own headers, with 44 px targets on a phone.
- `.sheet-action-reason`: under a `MoreActions` sheet, a disabled entry's reason written out (a
  finger has no hover to read a title by); `.sheet-action-gap` keeps an unchecked toggle's label in
  line with a checked one's. A download entry stays a real link in the sheet.
- `.phone-head-sub .badge`: a state under a phone head's title (the orchestration's) is the line
  itself, in its tone and with its icon, not a boxed badge. `.orch-phone-head` names the
  orchestration at 16 px, as MobileOrquestacion does.
- Time follows decision 10 with the owner's rule for past moments: a relative time everywhere, and
  the bare hour ("17:44") only inside a list grouped by day, such as Team activity.

Variants the app drew where the reference had no class, mirrored in §19 of
[claudio-ds.css](design-system/claudio-ds.css) under the app's names:

- `.phone-head.is-modal`: a modal flow's header (new task, the wizard, editing a document), its
  title centred at 17 px between "Cancelar" or "Cerrar" and what the flow creates.
- `.model-pick-sheet` / `.model-pick-option`: `ModelPicker` on a phone opens a sheet of 48 px
  options, the current model checked (`.model-pick-check`), instead of a popover.
- `.chat-back`, `.chat-more` (CW-8): the chat's own header on a phone, which keeps its rows instead
  of `PhoneHeader`: the way back to Chats and the "⋯" that opens the chat's actions as a `Sheet`
  (`MoreActions`), both 44 px.
- `.work-link-retried`, `.work-link-acts` / `.work-link-retry` (CW-20): under a failed run's reason
  on the item's link, what its retry did ("Reintentada: pasó hace 10 min", the outcome in its own
  status word and colour) or, while the run can still be queued again, a small neutral "Reintentar"
  raised above the row's open-the-chat overlay; 44 px on a phone.
- `.workitem-strip-verb.is-quote` (CW-20): QA's words on a sent-back card, clamped to three lines;
  the whole text is on the item.
- `.flow-limit-cost`: the cost limit of a flow run in the Límites card, a field with its currency
  inside; full width, 44 px and a 16 px input on a phone.
- `.board-flow-row`: the phone board's flow state under the views, the whole row a link to the
  flow, at 13 px so "2 a la vez, 1 en cola" is not cut on a 390 px phone.
- `.project-assistant-row`: decision 3's "Asistente del proyecto" row, a card above the project's
  sections on a phone.
- `.workitem-msection-over`: a phone board section over its limit, one line of warn text at the
  end of its head (decision 1 on a phone).
- `.comment-run-chat`: a failed run's comment in the item's activity links to the run's chat; on a
  phone it is a 44 px target of its own under the sentence.
- `.flow-log-sheet` / `.flow-log-sheet-option`: Team activity's view picker as a sheet on a phone.
- `.flow-waiting` (`.flow-waiting-list`, `.flow-waiting-row`, `.flow-waiting-col`,
  `.flow-waiting-role`, `.flow-waiting-count`, `.flow-waiting-sheet`): the Flow screen's prompt after
  a save switched the flow on while cards wait in columns with a responsible member
  ([spec](plans/flow-start-waiting.md)). One row per column with its status icon, the role's squircle
  and the count in mono; "Ponerlas en marcha" is the one primary button, "Solo las nuevas" the other.
  Neutral and still: nothing is live until the person starts them. A `Dialog` on a desktop, a bottom
  `Sheet` on a phone with both actions 44 px tall, the primary first.
- `.chat-run-failed-quiet`: the failed run banner's secondary action, a ghost button; a phone hides
  it, since the item row above the banner already opens the item.
- `.doc-origin-phone`: a phone document's byline (MobileDocumento), one touch-sized link to the task
  with a chevron, no chat and no time; the desktop keeps the key and chat links.
- `PhoneViewHead` (`.project-phone-head`, no rules of its own): a project tab opened as its own
  screen on a phone is headed by the tab's name and the project, with the folder it reads when it
  reads one (`docs/`, `.claude/`). Its "⋯" always leads to the assistant; on Ajustes and Recursos,
  where the reference draws no "⋯", it holds "Asistente" alone, since Ajustes has its own Save and
  Recursos its "+" in the toolbar.

### Tool rows and live branches, as built

> **Landed** in the `claudio-live-branches` orchestration (2026-10-16). The feature is described in
> [chat-tool-rows-and-branches.md](chat-tool-rows-and-branches.md). Where the app differs from the
> reference and §2 above:

- `.call-lines`: a Read's numbered code. The numbers come from a CSS counter, so copying leaves them
  out; the reference draws `CodeBlock`, which has no line numbers.
- `.tool-hint-aside`: the muted mono path after a Grep pattern in the folded hint.
- `.tool-hint.is-label`: a hint made of words, not a literal (`SendMessage`'s `→ receiver · summary`,
  `ListAgents`' count), drawn in the UI font.
- `.call-diff.is-all`: the diff once "Show all" lifted its 360 px cap.
- `.call-checklist .word`: the status word beside a checklist item's icon, so a status is never colour
  alone.
- `.chat-branches.is-phone` and `.chat-branches-sheet`: the reference draws the phone as
  `.m-screen .chat-branches`; the app draws the bar at 44 px and the list in a `Sheet` with 48 px rows.
- `.chat-branch-icon.is-*`: the state icon of a finished row (`is-completed`, `is-failed`, `is-stopped`), beside its word.
- `.chat-launch` keeps the name of the workflow card; its `.is-agent`, `.is-task` and `.is-workflow`
  variants lose the old `grad-border`, and its look is restated in `chat.css`.
- Paths inside a lens are relative to the chat's folder.
- An `Edit` with no recorded patch uses the generic lens, not a diff.
- `.call-findings` (2026-12-15, [plans/cli-tools-audit.md](plans/cli-tools-audit.md)): a review's
  `ReportFindings`, one item per finding. `.call-finding-where` holds `file:line` in mono, the
  category and verdict as muted words (`.call-finding-kind`), and the outcome as the one `Tag` (only
  "fixed" carries a status colour, ok, with its word); `.call-finding-summary` in `--text`, `.call-finding-scenario` in `--text-muted`. No border:
  space separates the findings.
- `.question-skip`: "Skip question" in the question prompt's footer, a plain small button next to the
  question navigation, before the spacer, so it stays with the question it skips on a phone. Skipping
  never sends: Answer does. The header counts skipped questions apart ("1 of 2 answered · 1 skipped"). A skipped question's tab shows the skip icon (muted) and the word "skipped" to a screen
  reader, and the question line adds "· skipped"; no status colour, since a skip is neither done nor a
  failure.

### Harnesses: the project's tab and the apply review

> **Landed** with C2 of [plans/harnesses.md](plans/harnesses.md) (2026-12-23), from the approved
> references `DesktopHarness`, `DesktopHarnessReview` and their `Mobile` twins. The library, its detail
> and the starter in the wizard are C3 and C4's. The classes are in the "Harnesses" block of
> `claudio-ds.css` and in `apps/web/src/styles/harness.css`, with the same names.

**The Harness tab** (`?view=harness`, `pages/home/harness/ProjectHarness.tsx`) exists for a project that
is a git repository, between Recursos and Worktrees, with no module behind it. Its header has no
actions (the tab only reads: every action leads to the review), and its count is the updates waiting,
drawn in **idle** like Memoria's proposals, with the words in the tooltip and the accessible name.

- **The tree.** `.h-tree` holds one `.h-node` per target: the repository's root, then each workspace
  package by path, each with a twist (`.h-twist`), its path in mono, the package name and what
  detection found there. A target starts open when something there needs a look (a harness not up to
  date, or one that fits) and folded to one line (`.h-sum`: the first harness and its state) when not.
  Under it `.h-kids` hangs a 1 px guide, and holds `.h-app` rows (a harness applied), `.h-rec` rows
  (dashed: a harness that fits and is not applied, with the facts that matched) or a quiet "Sin arnés".
- **A row's state is a badge with its word**, never a colour alone: **ok** up to date, **idle** an update
  waits for the person (`CircleArrowUp`, "1.5.0 disponible"), **warn** local changes, **bad** revoked.
  A row of an update waiting is selected (`.sel`, the selected fill and mark) and open: the versions,
  when it was published and since when it is offered. Local changes open from "Ver cambios" and say
  that the team's edit stays and the next update merges it.
- **What a row says in mono** is only literal: the harness id, the path, the package name. The library
  is "pública · revisado" or "privada"; there is no "applied on" date because the lock keeps none.
- **Beside the tree** (`.h-aside`, plain sections, no cards): the libraries with public or private, and
  the record, `harnessed.lock.json`.
- **A phone** is MobileHarness's flat list, from the same markup: below 620 px (its own box's width, a
  container query) the page's header says "tienda · 4 arneses · 1 actualización" with "+" leading to the
  library, each target is a plain heading, every target is open, each harness is a card with its action
  full width inside it (44 px) and its offer or changes under a hairline, and the aside is left out.

**The review** (`/projects/:id/harnesses/review`, `HarnessReview.tsx`) is a page of its own in three steps
(`.h-steps`: a 3 px bar over each label, the done ones in `--fg-3`, the current one in `--fg`; the step is
in the address, `?step=`). It reuses the changes review's frame (`.changes-review`: header, map, pane), so
the diff is `DiffView` in Reading with what was removed folded in the pill on the rail.

1. **What changes.** The files by directory with a status letter, a mode badge (`.h-mode`, dashed: whole
   file, section, extends, first time only, keys) and the counts; a bolt marks a file that runs. The
   note under a file's head says what its mode means *for this file*. What the plan cannot decide alone
   (`.h-answers`) comes first: a **conflict** has *Keep mine / Take the harness's / Edit* (a group of
   buttons, one pressed; Edit opens the merged text), a file **already there** has *Keep mine /
   Replace / Adopt* with its default pressed. Each answer plans again, and an answered row stays where
   it is with its answer pressed (a row that moved would shift the page under the next tap); pressing
   another answer changes it.
2. **What runs and what it touches.** One `.x-item` per executable thing of the plan, grouped by where it
   acts (`.x-group`: on your machine and in chats, in CI, dependencies and package.json scripts), with
   the exact text (`.x-cmd`, wrapped, never cut), why the harness says it is there (`.x-why`), its hash
   and **two answers of its own**, *Accept* and *Leave out* (the review's answer buttons, `.h-choices`,
   as the conflicts have). **Neither is pressed beforehand and there is no "accept all"**: silence is
   never consent, nor a decline. Leaving an item out plans again without it; the item stays in its
   place, quieter (`.x-item.is-declined`), with what leaves with it under its text (`.x-with`: the script
   only a declined hook runs, the hook entry that runs a declined script). What the lock already holds
   at this hash is listed without a question, and what was left out before at the same text is listed
   as "left out before" without one. Consent is an answer to one hash: if the plan moves, the item asks
   again. (The starter's review in the New project wizard keeps the switch: it can only accept.)
3. **Branch and confirm.** The branch Claudio will create and the commit's first line as literals, what goes
   into the branch, **what is left out** (`.h-left-out`: each declined item with what goes with it,
   made again with every answer), what still waits for an answer, and **Create branch**, the one
   gradient on the screen. It is off while a conflict or a step that cannot be written is open, while an
   item that runs has no answer, and while the plan is being made again with the latest one. When the
   branch exists the page says so, with its commit and what the scripts did.

In the Harness tab a declined item is never a local change: the row's facts say how many were left out
(`.h-declined-count`) and its detail lists them (`.h-declined`), each with what went with it
(`.h-declined-with`).

The branch name and the commit message are shown, not edited: Claudio takes a free name when it creates
the branch. The mockup's "Open pull request" and "Merge into main…" are not there yet: no route opens a
change request for a branch that is not a task's.

### The skew notice and the LAN card's fingerprint

> **Landed** with Servers (2026-11-09, removed on 2026-12-20: [decisions/remove-servers.md](decisions/remove-servers.md));
> both stayed for the device pages and the LAN card.

- **A device on a newer Claudio** says so on its pages with `ServerSkewBanner`
  (`apps/web/src/components/ServerSkew.tsx`), the reload banner's classes with `alert-warn` and one
  link, **Update this Claudio**. It is never shown with the version offer of the reload banner, which
  ignores another device's hello. `.reload-banner` wraps, so a long sentence takes its own line on a
  phone with the actions under it ([mesh-devices.md](mesh-devices.md#the-version-range)).
- The LAN card says the listener is HTTPS with a self-signed certificate and shows its fingerprint in
  mono, in groups of four, with a copy button (`.lan-fingerprint*`).

### The machine: the Home widget and the Machine page, as built

> **Landed** with the machine widget and its history (#38, 2026-10-18). The feature is described in
> [resource-control.md](resource-control.md), the design in
> [plans/resource-control.md](plans/resource-control.md#design-of-the-machine-widget-option-a). Its
> rules are in `claudio-ds.css`, in the section "The machine". Where the app differs from the plan:
> counts and figures are sans with tabular numbers, not mono, because the typographic voice above
> (mono only for literals) supersedes the older line of the plan.

- **The widget** (`machine`, `MachineWidget` in `pages/dashboard/widgets/machine.tsx`) answers
  whether the machine can take another chat. It is a `card kpi` (`.machine-card`) in the top area of
  both Homes, size s only; from 600 px of the dashboard's container it is a row of its own under the
  figures, and on a phone it keeps its labels where the other tiles drop theirs.
- **Four readings** (`MachineFigures`, the same component on the widget and the page):
  `.machine-figures` is two cells across, four from 600 px, and they wrap rather than truncate. Each
  `.machine-cell` is a `kpi-label`, a `.machine-figure` (`--fs-section`, `--fw-strong`, tabular) and
  a line under it:
  - **Memory**: the available MB, a `.meter-track` in the usage colours (neutral below 60 %, warn from
    60 %, bad from 75 % used) and "of N MB".
  - **Pressure**: the memory PSI figure and a `Tag` with its word: ok "Low" below 10, warn "Rising"
    up to the admission limit, bad "High" from it.
  - **New chats**: a `Tag`, ok "Admits chats" or bad "No new chats", with the figure that refused
    under it.
  - **Chats**: their count and their resident memory.
- **States.** Loading is the card's `Skeleton`; a machine without `/proc` says it exposes no figures,
  in `--fg-2`, with no bar, colour or word; a figure the kernel does not give reads as a dash.
- **Nothing moves.** The machine is not a live agent: no `--live`, no spinner, no live rail, no
  energy border, and no gradient surface is added.
- **The page** (`MachinePage`, Settings → Runs & spend → Machine, `/settings/runs/machine`) is a
  detail of its group: "Now" with the same four readings; "History" with a `Segmented` of 1 hour,
  6 hours, 24 hours and 7 days over three charts (`.machine-charts`, each a `.machine-chart-block` headed by a
  `.machine-chart-title` in sentence case); and the live chats as a `.table.machine-table`, the first
  prompt over its id in muted mono (`.machine-chat`) and the figures right-aligned and tabular. With
  no stored reading, the history is the compact `Empty` with an icon, no illustration (it sits
  beside other content).
- **The charts** (`MachineChart`) reuse the usage-history chart: SVG with no library, `.usage-chart`,
  `.usage-chart-grid`, `.usage-chart-axis` and `.usage-series-*`, never a status colour. Memory in
  use; the three pressures (memory, CPU, I/O), told apart by dash as well as colour, with a legend;
  the load. The admission limit and the core count are a neutral `.usage-chart-threshold` with its
  label. Each chart's `<desc>` gives the latest and the peak, and a note says each point is the worst
  of its span.

| Class | Where | Rule |
|---|---|---|
| `.machine-card`, `.machine-title` | the widget | a `card kpi`, title in `--fw-strong` |
| `.machine-figures`, `.machine-cell`, `.machine-figure` | `MachineFigures` | 2 then 4 columns by container; figures wrap, never truncate |
| `.machine-cell .meter-track` | Memory | the shared meter, stretched to the cell, in the usage colours |
| `.machine-charts`, `.machine-chart-block`, `.machine-chart-title` | `MachinePage` | charts 20 px apart; heading `--fs-small`, `--fw-strong`, `--fg-2` |
| `.machine-table`, `.machine-chat` | `MachinePage` | numbers right-aligned without wrapping; the chat's title at most 36ch |

### Harnesses: the library, one harness and the libraries setting

References: `DesktopHarnesses`, `DesktopHarnessDetail`, `MobileHarnesses`, `MobileHarnessDetail`
(approved in the design round of [plans/harnesses.md](plans/harnesses.md)). The Spanish name is
"Arneses" (a sidebar entry under Espacio, and in More on a phone). The mockup's classes (`.lib-*`,
`.trust`, `.hd-*`, `.risk*`, `.metric`, `.mbar*`, `.brings`, `.vers`, `.cmd-box`) are in
`claudio-ds.css`; the app draws them as `.harness-*` (`apps/web/src/styles/harness-library.css`),
on the app's tokens and with container queries instead of the mockup's fixed widths.

| Class | Where | Rule |
|---|---|---|
| `.harness-grid`, `.harness-card` | the library | 3 columns, 2 under 900 px of the page, 1 under 560 px; the card is a link and the only box, border `--line` and `--line-3` on hover (no lift, nothing moves) |
| `.harness-card-name`, `.harness-ver` | a card | the name in mono (it is an id), the version `--fs-small`, tabular, `--fg-2` |
| `.harness-card-foot` | a card | trust, then "measured" and the wait or "no version yet", then the first two stacks at the end; `·` between facts is drawn, not typed |
| `.harness-trust.is-reviewed` | card and detail | a shield in `--ok` beside "Reviewed" (the public library takes a harness by pull request); a private library's harness is "Private" with a people icon and no colour: nobody reviewed it for the person |
| `.harness-chip`, `.harness-chip-value` | the filters | a pill that names the facet and shows the chosen value (`--fg-3` while "All"), opening a `Menu` radio group; the Library facet appears only with two libraries or more; on a phone the search takes the row and the pills scroll sideways |
| `.harness-risk`, `.harness-risk-row` | the detail | "What it runs and what it touches" comes **before** what it brings: one row per kind the harness declares (hooks, scripts, create, CI, dependencies, package scripts, settings, allow, network), two columns while there is room, the count in `--fw-strong`, every literal in mono exactly as written; the last row says nothing is accepted by default |
| `.harness-metric`, `.harness-bars`, `.harness-bar` | measured quality | two bars per measure on one scale, "With the harness" in `--accent` and "Without" in `--fg-3`, the numbers at the end of each bar, and the difference in words under `.harness-verdict`; a difference under the noise reads "No measurable difference", never a win, and a report with no noise estimate claims nothing |
| `.harness-cmd` | the detail | the `npx @yeyo11/harnessed apply …` command with its Copy button: a documented exception to "never hand out a command" (a rule about diffs), because it is how a harness is used without Claudio |
| `.harness-aside`, `.harness-mrow` | the detail | the metadata column (300 px): rows by a hairline, then Trust and Versions as plain sections; a version that waits says "offered in N days" with a clock, a revoked one says why, in `--bad`, with an icon |
| `.alert-warn` with a clock (`WaitingNotice`) | detail, review, wizard | while the version shown still waits: "Waiting." and the date it is available from. "Apply to a project" becomes "Use this version now", a plain `.btn` that opens the review with the version named; the Harness tab's recommendation says the date beside the version (`.h-waiting`, clock and words, `--warn`) |
| `.harness-apply-bar` | the detail, phone | "Apply to a project" (`.btn-primary`, the page's one gradient surface) sticks to the foot of the screen |
| `.harness-libs`, `.harness-lib`, `.harness-add` | Settings → Extensions → Harnesses | one row per library: its name (with "Public" on the public one), its address in mono, its namespace and the days a new version waits as a stepper that keeps its width; only a library of the person's own has Remove; adding is one field and one button, the refusal in reserved space under the field |
| `.resource-item-harness` | the project's Resources list | under the description of a file a harness wrote: "From `public/react-vite` 1.2.0 · your edits merge into its next update" |

Departures from the mockups, because the contract has no data for them: the card has no preview of
the files it adds (the index and the detail carry no file list), the detail has no Files switch (it
switches between "What it brings" and the README), the author and licence rows are "Maintainers"
and nothing, and "Reviewed by whom, when" is a sentence about the library instead. "Create
project" joins "Apply to a project" with the starter flow of the new-project wizard.

### Harnesses: a project from a starter

Reference: `DesktopHarnessNewProject` (the mockup of the wizard's step; the review that follows is the
apply review's, drawn in two steps). The step is an extra section between Origin and Template, and a
step of its own on a phone, only where the wizard makes the directory; the Spanish word is "Arnés".

| Class | Where | Rule |
|---|---|---|
| `.wizard-harness` | the step | one column, 12 px apart: the chosen harness, the picker when none is chosen or "Change" is pressed, its answers, the command, the checks |
| `.wizard-harness-chosen`, `.wizard-harness-main`, `.wizard-harness-line` | the chosen harness | an icon tile, the name in mono (it is an id), the version and the trust mark on one line, the summary under it in `--fg-3`, and "Change" at the end; no box around it, as in the mockup |
| `.wizard-harness-list`, `.wizard-harness-option` | the picker | a radio group of cards, 260 px minimum, one column on a phone; the chosen one takes the accent ring like a template does, never the gradient, because the gradient is Create project |
| `.wizard-harness-params` | the harness's own questions | one control per parameter by its type (a `Select` for an enum, `Switch`, `NumberInput`, a text field); an answer equal to the default is not sent |
| `.wizard-harness-checks` | the step | "Checks it sets up" as plain mono commands and one muted line: Claudio only offers them, from the Harness tab |
| `.wizard-harness-fits` | the summary | on an imported repository: the harnesses that fit, in mono, with a line saying to apply them from the Harnesses tab once the project exists |
| `.wizard-harness-slot` | the step | the command's room while the name is missing or the command is being worked out: a dashed box as tall as the command's card, so the card arriving moves nothing |
| `.wizard-starter-confirm`, `.wizard-starter-note` | the review | the one primary action ("Create project") at the end of the runs step, its reasons for waiting under it, and a line saying the folder stays if the person leaves |
| `.h-checks-use` | the Harness tab's aside | "Use to verify" under the list of checks: a small button, not primary; it opens a new orchestration with the commands in its verification |

The starter's command is the apply review's executable item (`.x-item`) with its switch, nothing
preselected: Create project is disabled until it is on, and the text under the button says why. The
review of the plan after it has no third step (there is no branch to name), so the one primary action
sits at the end of "What runs". The summary's "Harness" row shows the one chosen; for an import it
becomes "Harnesses" with the ones detection says fit.

## Related

[[plans/redesign-night-shift.md]] · [[plans/chat-3d-steps.md]] · [[plans/changes-review.md]] · [[plans/ui-redesign.md]] · [[plans/mobile.md]] · [[plans/terminal.md]] · [[plans/claudio-designer]] · [[plans/settings-ia.md]] · [[settings.md]] · [[desktop.md]] · [[resource-control.md]] · [[site.md]] · [[plans/claudio-site.md]]
