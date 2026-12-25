---
created_at: 2026-12-23T22:30:00Z
updated_at: 2026-12-25T09:00:00Z
tags:
    - plan
    - site
    - landing
    - docs
    - i18n
    - design-system
    - built
---
# Plan: Claudio's public website

Status: **built, deployed and merged** (2026-12-24): pull requests #352, #356, #358, #359, #360 and #362 are in `main`.
The owner confirmed the design on a live preview on 2026-12-23, the [task graph](#task-graph) built
every page, and the site answers at <https://claudio.josegarrido.dev>. What is left is in the
[Outcome](#outcome). How the site works is [site.md](../site.md).

This document is the goal of the work: it is done when every item under [Done means](#done-means) is
verified with evidence.

## Decisions

Taken by the owner on 2026-12-23. Do not reopen them.

- **Stack.** A static Next.js site in the monorepo at `apps/site`, with React Three Fiber / three.js
  for 3D, reusing the Night Shift tokens and `@claudio/ui`. Dark by default, with a working light theme.
- **Languages.** English at the root and Spanish under `/es/`, following
  `apps/web/src/i18n/GLOSSARY.md`: locale-prefixed routes, `hreflang` with `x-default`, a language
  switcher, no forced redirect.
- **Address.** `claudio.josegarrido.dev` on Cloudflare Pages. The apt repository on GitHub Pages
  stays untouched.
- **Home.** A scroll-driven cinematic 3D experience whose first aim is that people install Claudio.
  The other pages are fast and sober.
- **Headline.** "Your fleet of Claude Code agents." / "Tu flota de agentes de Claude Code." It must
  never say one machine: Claudio works across a person's devices and across people.
- **What leads the message.** What other tools do not have: people and shared projects, agents of
  different people that write to each other, claim work and share a channel, a person's devices as
  one, harnesses, a team of agents working the board, and lessons from corrections.
- **No step pieces.** The graphite 3D pieces of the chat's steps are not used on the site: the owner
  finds them toy-like, unclear and dull. The 3D objects are the app's own windows.
- **Docs scope.** The API reference generated from the OpenAPI document, the OpenAI-compatible API,
  the full install, and about 15 essential guides. Plans and decisions stay on GitHub.
- **Best practices.** Curated guides on the site, and GitHub Discussions shown inside it.
- **Videos.** Automated recordings of the real app with invented data (an extension of
  `scripts/record-media.mjs`), in the dark theme, in both languages, reproducible by one command.
- **Where the work runs.** The build orchestration, the video recording and the 3D renders run on
  PC-Rati through its Claudio; the owner's main machine stays light. Disk is freed there after each
  merge.

## Design

Settled with the owner on the preview (`pnpm --filter @claudio/site preview`).

### References, and what was taken from each

| Reference | Taken |
| --- | --- |
| modal.com | One canvas of real-time 3D objects under a headline that is HTML |
| railway.com | The scroll as the spine of the story, a station per chapter |
| opencode.ai | The install block by surface with a copy button; a changelog with filters and counted groups |
| paradev.com | The tour right under the hero, in the app's own frame; media and the pull request number per release |
| raycast.com | The scene behind real text, frozen under reduced motion; a cover per release |
| conductor.build | The latest releases on the home page |
| ampcode.com | A year of releases as a histogram, for the changelog page |
| herdr.dev | Real screens of the product as the hero's matter, and the install one-liner in the closing block |

### The hero

`apps/site/src/scene/fleet.ts`. The app's windows stand on the devices they run on: two of the
reader's and one of a teammate's, plus a phone. The scroll plays three lines, which the page also
shows as text:

1. **One task in.** Close on one chat window.
2. **Many agents at work.** The camera pulls back; the other devices rise, their windows work, and
   marks of `--live` travel the links between devices. The phone is asked for permission, in `--warn`.
3. **One reviewed change out.** Every window folds into the Changes window, edged in `--ok`.

Rules that came out of the owner's review:

- A window at work is edged with the brand gradient (`--accent` to `--accent-2`), the app's energy
  border. `--live` is only what travels.
- The scene stands out of the page: lighter slabs, a light under each device, and a darker pool of
  night under the fleet.
- The headline and the install command are HTML, visible at both ends of the scroll; while the scene
  plays it takes the whole window.
- The windows show pictures of the app recorded with invented data. The final site swaps each for
  its recording's poster and, on a wide window, its video.
- The scene leans a little after the pointer. Under reduced motion it is drawn once, at rest, and
  the hero is not pinned. Without WebGL2, or with `saveData`, the page shows a poster.

### The page

Top bar (logo, sections, language, Install as the one gradient button) · hero · what sets Claudio
apart, as rows of a name and what it means · the tour, with one screen that stays in place while
the chapters scroll past it · install, with a tab per way · the latest releases, from
`CHANGELOG.md` · the closing block · the footer with the "not affiliated with Anthropic" line.

### Type

Geist, as in the app, with a display scale the app has no use for: `--fs-display`, `--fs-heading`,
`--fs-chapter`, `--fs-lead` (in `apps/site/src/styles/site.css`). They join `docs/design-system.md`
in this pull request.

## Risks found in prior art

Researched on 2026-12-23 in English, Spanish, Chinese, Russian and French sources.

| Risk | What the site does |
| --- | --- |
| A `<canvas>` is no LCP candidate and its text is not indexed | The headline, lead, command and story are server-rendered HTML; the scene is decoration with an `aria-label` |
| The 3D code on the critical path | `next/dynamic` without SSR, started after hydration; a poster with fixed size until the first frame |
| A permanent render loop drains a battery | The loop stops when the hero leaves the window and in a hidden tab; one frame under reduced motion; pixel ratio capped |
| Weak phones and software GL | `failIfMajorPerformanceCaveat`, `saveData` and a poster fallback |
| Shader and texture work on the first frame | Basic materials, no shadow maps, no environment map; pictures loaded lazily |
| Next's i18n routing does not work with a static export | Route groups: English at the root, `/es/` beside it, each with its own root layout and `lang` |
| hreflang sets that are not reciprocal, or that point at a missing page, are ignored | The `alternates` come from one helper and a test fails the build on a page missing in a language |
| Forced language redirects | None: a visible switcher of plain links |
| Looking machine-made: the blue-violet gradient as a background, eyebrows, fake live badges, three-card grids, inflated copy | The gradient only on Install and on working windows; no eyebrows; `--live` only on what moves in the scene; rows and one sticky screen instead of card grids; plain sentences |
| A page that advertises what the product dropped | The features are read from `docs/features.md` as it stands at 0.24.0; Servers, Collaborators and the in-app API page are out |
| A real address in a frame | Every recording uses the recorder's invented data; a test greps the frames' text sources for the owner's address |
| GitHub Pages already serves the apt repository | The site is on Cloudflare Pages; the apt workflow is not touched |

## Task graph

One orchestration on PC-Rati, a worktree per task, integrated into `feat/site`. Ownership is
disjoint: a task writes only its own paths.

| Task | After | Model | Owns | Builds |
| --- | --- | --- | --- | --- |
| `shell` | — | opus | `apps/site/src/{shell,seo,content}/`, `apps/site/app/` layouts and the pages' skeleton, `apps/site/test/`, `.sluice.toml`, `.github/workflows/ci.yml`, the root `package.json` | The shared layout for every page in both languages, the light theme and its switch, the Markdown pipeline for guides, sitemap, robots, Open Graph images, structured data, the 404, the hero's poster fallback, and the site's tests (links, key parity, hreflang, build) wired into CI and Sluice |
| `media` | — | opus | `scripts/site-media/`, `apps/site/public/media/`, `apps/site/src/media/manifest.json` | The recorder: one clip per feature (WebM and MP4, a poster, English and Spanish), from the isolated wrapper with the fake CLI and the fake mesh daemon, reproducible by one command |
| `api` | `shell` | opus | `apps/api/scripts/export-openapi.mjs`, `apps/site/src/api/`, `apps/site/app/**/api/` | The OpenAPI export CI runs, the reference with search and examples, and the OpenAI-compatible page with its limit |
| `changelog` | `shell` | sonnet | `apps/site/src/changelog/`, `apps/site/app/**/changelog/` | The changelog page: one entry per release, filters, the year's histogram, an RSS feed |
| `install` | `shell` | sonnet | `apps/site/src/install/`, `apps/site/app/**/install/` | The install page: every way the repository documents, checked against it by a test |
| `guides` | `shell` | opus | `apps/site/content/guides/`, `apps/site/src/guides/`, `apps/site/app/**/guides/`, `apps/site/app/**/best-practices/` | About fifteen guides in both languages, the best-practices page and GitHub Discussions shown inside it |
| `features` | `shell`, `media` | opus | `apps/site/src/home/`, `apps/site/src/scene/`, `apps/site/src/features/`, `apps/site/app/**/features/` | The features page with a video per theme, the home's tour and hero on the recordings, and pages for people and for harnesses |
| `docs` | all | sonnet | `docs/site.md`, `docs/design-system.md`, `docs/design-system/claudio-ds.css`, `docs/status.md` | The site's document (how to add a video, a guide and a language) and the display scale in the design system |

After the graph: the whole e2e suite and the push gates, `/ui-review` on every page, Lighthouse on
the deployment, the Cloudflare Pages project and its DNS record, and the pull request.

### The media manifest

What `media` writes and `features` reads, so the two can be built at once:

```json
{
  "clips": [
    {
      "id": "chats",
      "theme": "chats",
      "locale": "en",
      "webm": "/media/en/chats.webm",
      "mp4": "/media/en/chats.mp4",
      "poster": "/media/en/chats.webp",
      "width": 1280,
      "height": 800,
      "seconds": 14
    }
  ]
}
```

`id` is stable across languages. The themes are the feature themes of `docs/features.md`.

## Process

1. Done on 2026-12-23: the reference study, and the owner's confirmation of the design on a preview
   served on the LAN.
2. Done on 2026-12-23: this plan, with the settled design, the risks and the task graph. Next: launch
   the graph.
3. Build, verify, review, open the pull request and deploy.

## Done means

Each item needs evidence.

### Pages and content

- Both languages have: home, a features tour, install, API reference, OpenAI-compatible API, guides,
  best practices with Discussions, changelog, and a 404.
- Every feature theme of `docs/features.md` that still exists in 0.24.0 has its own section with a
  video recorded from the real app.
- Nothing removed from the product is advertised: Servers, Collaborators, the in-app API page.
- No real email, name or token appears in any frame.
- Install covers the one-line script, AppImage, `.deb`, the apt repository, Docker, Compose, the
  headless image, Helm and from source. Each command is copied from the repository, checked against
  it, and has a copy button.
- The API reference is generated from `/openapi.json` by a script that CI runs, so it cannot drift.
  It has search and examples.
- The wording about the OpenAI-compatible API keeps the limit `docs/openai-compatible-api.md` states:
  local use with the owner's own login.
- The changelog is generated from `CHANGELOG.md`, one entry per release with its date, and updates on
  a release without hand edits.

### 3D, performance and accessibility

- The 3D runs at 60 fps in Chrome on the owner's machine.
- It has a static fallback for no WebGL, small phones and reduced motion, and stops in a hidden tab.
- It never blocks the text: the content is readable and indexable without JavaScript.
- Lighthouse on the deployed home, phone profile: performance ≥ 90, accessibility ≥ 95, SEO 100.
- Contrast is ≥ 4.5:1 in both themes, and keyboard navigation works everywhere.

### Design system

- Colours, radii, fonts and motion come from the tokens. The gradient and cyan follow the design
  system's rules.
- `docs/design-system.md` gains the site's display type scale and any new variant, in the same pull
  request.
- `/ui-review` passes on every page at desktop and phone widths in both themes, with real
  screenshots, and its findings are fixed.

### SEO and checks

- Sitemap, robots, Open Graph images per language and structured data are present and valid.
- `typecheck`, `lint`, the unit tests, `ci-checks` and the whole e2e suite pass through Sluice's
  `verify`.
- The site has its own tests in CI: links, i18n key parity, build.

### Delivery

- A document under `docs/` describes the site and how to add a feature video, a guide and a language.
- The pull request is open with green CI.
- The site answers at `claudio.josegarrido.dev`. If DNS waits for the owner, it answers at the
  Cloudflare Pages preview address, with the exact DNS record needed written down.

## Outcome

Written on 2026-12-24. The eight tasks' branches were merged into one, a review of the built pages was
answered by a second graph (`polish` and `rerecord`), `main` (0.25.0) was merged in, and the result is
pull request #352, merged on 2026-12-24 and deployed to Cloudflare Pages. How the site works and how to change it is
[site.md](../site.md).

### After the graph

- **Integration.** The two tests that failed on the merge were fixed (the API's tag pages joined the
  route list and the sitemap; the changelog's history is left out of the removed-features rule).
- **Review.** An independent review looked at every page in both languages, at 1440 × 900 and
  390 × 844, in both themes: no horizontal overflow on any page, no text pair under 4.5:1 (the lowest
  measured, 4.97), focus visible on every stop, 270 internal links and every anchor resolving. Its
  thirteen findings were fixed by `polish`: the hero under reduced motion, a pause control on every
  recording, the gradient kept to Install, touch targets of 44 px, the Spanish terms brought to the
  app's glossary (with a test), the copy fallback, and smaller things.
- **Recordings.** `rerecord` recorded all 28 again: agents run real commands, the accounts and every
  address are invented on `example.com`, and each recording uses its own language's data.
- **The owner's review of the hero.** A recording drawn into the scene as a video texture came out as
  a green block on the owner's Chrome. The scene's windows now keep their posters; the recordings
  play as video in the tour and on the features page.
- **Deployment.** Cloudflare Pages project `claudio-site` (`claudio-site.pages.dev`), with the custom
  domain `claudio.josegarrido.dev` and a proxied `CNAME claudio → claudio-site.pages.dev` in the
  `josegarrido.dev` zone, both created through the API on 2026-12-24 (the record is declared in the infra
  repository's pull request 102, not yet applied). `.github/workflows/site.yml` deploys on a push to `main` once the
  repository has `CLOUDFLARE_API_TOKEN` (Cloudflare Pages: Edit, nothing else) and
  `CLOUDFLARE_ACCOUNT_ID`; until then it uploaded nothing, and the deployments up to #360 were made by hand.
- **Byte ranges.** Pages answered a `Range` request with the whole file. A worker bound to `/media/*`
  (`apps/site/public/_worker.js`, `_routes.json`) answers 206, checked on the deployment. Playback on
  a real iPhone was not checked.
- **Lighthouse.** The first run on the deployment gave performance 45: without a GPU the scene
  blocked the main thread, and the hero changed layout after hydration (CLS 0.96). A script in the
  page's head now decides before the first paint whether the scene may run (a real GPU, enough
  memory, no Save-Data) and the hero shows its poster otherwise. Measured after it, phone profile, on
  the home in both languages: performance 94, accessibility 100, best practices 100, SEO 100, CLS 0.
- **The shadow under a window** blinked on the owner's GPU: it lay exactly on its device's top face.
  It sits above it now, and each blended layer of the scene has a fixed draw order. The blink could not
  be reproduced to prove the fix: in that machine's Chrome with its GPU, run headless, the band under
  the window is the same in forty frames both on the build before the fix and on the deployment. The
  owner looked at it in his own browser on 2026-12-24 and reported that it no longer blinks.
- **GitHub Discussions** was switched on in the repository by the owner's decision, and the site
  links to it.

### What each task built

- **`shell`** (`7f80ad40`, `0f30e4a9`, `7eff504a`): the home page's prototype the owner approved, and
  the frame under every page: a root layout per language (route groups `(en)` and `(es)/es`), the top
  bar with the theme switch and a phone menu that is a native popover, the footer, one list of routes
  (`src/shell/routes.ts`), the Markdown pipeline for guides, SEO from one function (canonical,
  `hreflang` with `x-default`, Open Graph pictures per language, structured data, sitemap, robots), the
  404 in each language, and the site's tests over the built pages. It added the `site` job to `ci.yml`,
  the `test-site` gate to `.sluice.toml` and the site as a part of `scripts/unit-tests.mjs`.
- **`media`** (`1333e20b`): `pnpm media:site`, the recorder (`scripts/site-media/`): isolated wrappers
  with the fake CLI and the fake mesh daemons, an invented world (Maya, Northwind Labs, `harbor-api`,
  `lumen-web`), headless Chrome through `e2e/driver.mjs`, and per theme and language a WebM, an MP4
  and a poster, plus the manifest and the hero's posters. 14 themes are recorded, 28 clips in all,
  and every frame's text is checked for the machine's user, host and home before it is taken.
- **`api`** (`5d19eda9`, `eeff3f26`): `apps/api/scripts/export-openapi.mjs` (`pnpm --filter
  @claudio/api openapi:export <path>`, 599 operations, the same file on two runs), the committed
  `apps/site/src/api/openapi.json`, the reference at `/api/` with search and 39 tag pages in each
  language, and the OpenAI-compatible page with the limit first and its examples read from
  `docs/openai-compatible-api.md`.
- **`changelog`** (`c2b3839f`): a parser for `CHANGELOG.md`, the page with 38 releases, filters kept
  in the URL hash, the year's histogram, and an RSS feed in each language.
- **`install`** (`b660bbb2`): `/install/` with a chooser and nine ways, every command checked by a
  test against the file it was copied from.
- **`guides`** (`b9fa378f`, `1511d865`): fifteen guides in both languages in four groups, the index,
  the guide page with previous and next and an edit link, and the best-practices page with nine
  practices and GitHub Discussions fetched at build time when a token is there.
- **`features`** (`76fd9ae3`, `8d5be4dd`): `/features/` with a section and a recording for each
  theme, the pages for people and for harnesses, the home's tour and hero on the real recordings, and
  the `Clip` component. The scene's near window plays its recording on a wide window. Measured in
  Chrome on an Intel UHD at 1440 × 900: 60 fps at the start, middle and end of the scroll (median
  frame 16.7 ms), first paint and LCP at 208 ms.
- **`docs`**: [site.md](../site.md), the website section of [design-system.md](../design-system.md#the-website)
  with the scale mirrored in `design-system/claudio-ds.css`, the site's row in [status.md](../status.md),
  and a line each in `README.md` and `CLAUDE.md`.

### Done means, as it stands

| Item | State |
| --- | --- |
| Every page in both languages | Done: home, features (and people and harnesses), install, API and its 39 tags, OpenAI, guides, best practices, changelog and a 404 each, answering on the deployment |
| A section and a real recording per feature theme | Done: all 17 sections play a recording of the real app, in both languages (people and coordination share one). Two of them use the app's terminal, which refuses a browser an agent started: the terminal's own, and the API's, where a curl call to the instance's REST API answers 201 and the chat it started appears in the list. With the owner's leave both were recorded on 2026-12-24 as a systemd user job, outside the agent's process, the way the e2e suite runs |
| Nothing removed is advertised | Done, with a test; the changelog's history is exempt |
| No real address or name in any frame | Done: checked by the recorder before each frame, and by a site test |
| Install covers every way, each command checked | Done, with `install.test.ts`, and looked at on the deployment: the nine ways are its sections, and each of the page's 27 copy buttons copies its own block, in both languages at 1440 and at 390 wide (108 real clicks), with no sideways scroll |
| API reference cannot drift | Done: `api.test.ts` fails when the committed document differs from a fresh export, as it did when `main` added the telemetry settings |
| The OpenAI-compatible limit kept | Done, with a test |
| Changelog updates on a release with no edit | Done: read from `CHANGELOG.md` at build time; a release shows on the next deployment, which `site.yml` makes on the push that changes the file |
| 60 fps, fallbacks, a hidden tab | Measured on the deployment in Chrome on the owner's machine (Intel UHD 630), scrolling the hero by script: a median frame of 16.7 ms at the start, middle and end at 1440 × 900. Measured again in that machine's own Google Chrome 159 with its GPU (hardware WebGL, through `e2e/driver.mjs`): 300 frames in each five seconds of the scroll and none over 17 ms, at 1440 × 900 and at 1884 × 958, the size of the owner's window. As a phone (390 × 844 at 3×, touch, the CPU slowed four times): a median of 17.4 ms, 95 % of frames under 18.4 ms. With the hero out of view the scene makes no draw call, and none with the tab hidden (it made them until this was measured: the scene left a hidden tab to the browser, and now stops itself); the recordings pause in a hidden tab too. The fallback was measured on the deployment at 390 × 844 with the device reporting 2 GB of memory, with Save-Data on, and with WebGL2 withheld: in each the hero is flat from the first paint, with no canvas and no draw call, its poster loaded, the three lines of the story shown and no sideways scroll, where the same size with nothing withheld runs the scene. The reduced-motion path was looked at. On a real phone, the owner opened the home and the features page on 2026-12-24 and reported the scene fluid and the recordings playing; no frame time was measured on the device |
| Readable without JavaScript | Done, tested for the home |
| Lighthouse on the deployment | Done. Ten runs on the home, phone profile: performance 90 to 93 (a median of 91 in English and 92 in Spanish), accessibility, best practices and SEO 100 in every run, no layout shift. The largest paint is the hero's poster, which the page found late; with it preloaded where the scene does not run, ten runs on a preview gave 90 to 96 (medians 91 and 94) |
| Contrast and keyboard | Contrast: measured by the review in both themes, no text pair under 4.5:1. Keyboard: on the deployment, every page of the sitemap (130, both languages) was walked with real Tab presses at 1440 × 900, 20,162 stops in all: every stop is reached, shows its focus ring, is in the window and is not under the top bar. The twelve kinds of page were walked again at 390 × 844 in both languages (3,226 stops), with the same result. Operated by keys alone: the skip link, the install tabs (arrows, Home, End) and their Copy, the theme switch, the language link, the API search (`/`, arrows, Enter, Escape), an API fold, the changelog's filters and its table, a recording's pause (Space and Enter), a guide's contents and the install chooser, and the phone menu (Enter opens, Tab stays inside, Escape closes and gives the focus back). One thing to know: on a wide window the features page has one pause control, in the screen that stays in place, and it comes after the chapters' links in the order of the Tab key |
| `docs/design-system.md` has the scale and the new variants | Done |
| `/ui-review` on every page | Done on the deployment, after an independent review: thirteen pages in both languages at 320, 390, 768 and 1440, both themes. Its first pass found seven blocking points (sideways scroll on the install page on a phone, the Spanish top bar at 320, three axe errors, small code in the API examples, the copy button and the install tabs moving the layout), its second a copy button that copied another tab's command, and its third passed: SHIPPABLE, with axe at 0 violations and no target under 44 px on a phone |
| Sitemap, robots, Open Graph, structured data | Done, the API's tag pages included |
| `typecheck`, `lint`, unit tests, `ci-checks`, the whole e2e suite | Done through Sluice on the merged tree, and green in CI on the pull request |
| A document describes the site | [site.md](../site.md) |
| The pull request, and the site at its address | Pull request #352, merged, and #356, #358, #359 and #360 after it; <https://claudio.josegarrido.dev> |

### What is not done

1. **The owner's.** Applying the infra repository's pull request 102, which declares the `CNAME`
   record in OpenTofu with an import block and which he merged on 2026-12-24. The automatic
   deployment is in place since 2026-12-25: with the owner's leave a Cloudflare token limited to
   *Pages Write* on the account was created through the API and stored with the account id as the
   repository's secrets. The first real run of `site.yml` then failed, because
   `cloudflare/wrangler-action` installs wrangler with `pnpm add` at the root of the workspace, which
   pnpm refuses; the step runs `pnpm dlx wrangler` now (#362), and the push that merged it deployed.
2. **Measured only in emulation.** On a real phone the site was checked by the owner's eye, on
   2026-12-24: the scene fluid and the recordings playing. The numbers in this document come from
   Chrome with a phone's profile and from WebKit, Safari's engine, with an iPhone 15's profile
   (Playwright's build, in its container), not from a device.
3. **In the app, found by the recordings.** In Spanish the app prints "The turn stopped because the
   account reached its usage limit" in English.
4. **Housekeeping the first graph listed** and nobody has gone back to: the API document's version
   is ignored by the drift test because release-please bumps it. (The row "Your devices as one" now
   says a phone opens Claudio as a web app, as the documents do, and the unused `src/shell/stubs/`
   is gone.)
5. **The posters on `/features/`**, done since: the screen that stays in place fetches the poster of
   the chapter being read and of the ones next to it, not all of them at once.

### Documents found out of date

The `guides` task checked its facts against the code, and where a document and the code disagree the
code won. These documents say otherwise, and are not fixed here:

- `docs/securing.md`, `docs/tunnel.md` and `docs/pwa.md` describe the local network as plain HTTP;
  the code serves self-signed HTTPS on port 8791. In Docker, token authentication is already on at the
  first start.
- `docs/claudio-assistant.md` has old tool counts and says the assistant cannot delete anything; it
  can delete schedules and skip tasks.
- `docs/people.md`, `docs/mesh-shared-projects.md` and `docs/mesh-daemon.md` say screens and packaging
  are missing that now exist.
- **Run now** is refused once the daily spend cap is reached, whatever a comment in the code says.
  Parked processes are on in the `.deb`. A task pinned to a device does not always go there, as the UI
  says: it depends on that device's setting. Per-account model alternatives are saved and nothing
  applies them. There is no switch in the app for a device to accept tasks: it is
  `PUT /api/me/placement` with `{ "enabled": true }`.
- The app's own wording: the branch is `claudio-task/<key>`, not `task/<key>`; the label "Guardia" goes
  against the glossary; and "Arreglar los checks" and "Arreglar las comprobaciones fallidas" both exist.

## Rules

- Follow `CLAUDE.md` and `CONTRIBUTING.md`.
- No `Co-Authored-By` and no mention of AI in anything published.
- Merging into `main` is the owner's.
- When something is blocked on the owner, ask once and carry on with everything that does not depend
  on the answer.
- Report failures with their output. Never claim a check passed without having run it.

## Related

[[decisions/no-api-reference-page.md]] · [[design-system.md]] · [[features.md]] · [[rest-api.md]] ·
[[openai-compatible-api.md]] · [[deploy.md]] · [[chat-steps.md]] ·
[[decisions/webgl-for-step-pieces.md]] · [[site.md]]
