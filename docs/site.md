---
created_at: 2026-12-24T12:00:00Z
updated_at: 2026-12-25T00:30:00Z
tags:
    - site
    - landing
    - docs
    - i18n
    - design-system
    - convention
---
# The public website

Claudio's public website, `apps/site`: the home page, the features, how to install it, the API
reference, the guides, best practices and the changelog, in English and Spanish. It is a static
site: everything is written to files when it is built, and nothing runs on a server when a page is
asked for. [plans/claudio-site.md](plans/claudio-site.md) holds the decisions, the design the owner
confirmed and the task graph that built it; this document is how it works and how to change it.

The site is not the app. It never talks to a running Claudio, and its API reference is the API's
OpenAPI document as of the commit it was built from. The app's own documents stay in `docs/`, on
GitHub: plans and decisions are not on the site.

## Where it is published

- **Address:** `https://claudio.josegarrido.dev` (`SITE_URL` in `apps/site/src/i18n/index.ts`), on
  Cloudflare Pages. The project's name and the DNS record are written in the plan's
  [Outcome](plans/claudio-site.md#outcome), not here, because they belong to the owner's account.
- **Not the apt repository.** The apt repository (`apt-repo.yml`) stays on GitHub Pages
  (`https://yeyo11.github.io/claudio/apt/`); the site links to it and never touches it.
- **What is served** is the folder `apps/site/out/`, which `next build` writes: one `index.html` per
  page (`trailingSlash: true`), the files of `public/`, `sitemap.xml`, `robots.txt`, the Open Graph
  pictures, the changelog's feeds and the API search index.

## Structure

### Routes

Every page exists in English at the root and in Spanish under `/es/`, at the same path.

| Path | What it is | Written by |
| --- | --- | --- |
| `/` | The home: the hero scene, what sets Claudio apart, the tour, install, the latest releases | `src/home/`, `src/scene/` |
| `/features/` | One section per feature theme, each with its recording | `src/features/` |
| `/features/people/`, `/features/harnesses/` | The two features told in depth | `src/features/` |
| `/install/` | Every way to install, copy buttons on every command | `src/install/` |
| `/api/`, `/api/<tag>/` | The API reference: an index with search, one page per tag | `src/api/` |
| `/api/openai/` | The OpenAI-compatible API, and the limit on its use | `src/api/` |
| `/guides/`, `/guides/<slug>/` | The guides, grouped, and each guide | `content/guides/`, `src/guides/` |
| `/best-practices/` | Nine practices, with GitHub Discussions beside them | `src/guides/` |
| `/changelog/`, `/changelog/feed.xml` | One entry per release, filters, the year's histogram, an RSS feed | `src/changelog/` |
| `/404.html`, `/es/404.html` | A missing address, in each language | `app/global-not-found.tsx`, `app/(es)/es/404/` |
| `/sitemap.xml`, `/robots.txt`, `/og/<language>.png` | Search engines and link previews | `app/` |

The list of pages is `src/shell/routes.ts`, once: the navigation, the sitemap, the metadata and the
tests all read it. A page that is not in it, or is missing in a language, fails the tests.

### Languages

Next's own i18n routing does not work with a static export, so each language is a route group with
a root layout of its own: `app/(en)/` for English and `app/(es)/es/` for Spanish, each wrapping its
pages in a `<Document locale>` (the `<html lang>`, the theme script, the fonts) and a `<Shell
locale>` (the skip link, the top bar, `<main>`, the footer). There is no redirect and no language
detection: the switcher is a plain link to the same page in the other language, and every page
names its translation with `hreflang`, plus `x-default`, from one helper (`alternates()` in
`src/i18n/index.ts`). A guide that exists in only one language names only that one.

The copy is in `src/i18n/`: `en.ts` and `es.ts` are the shell's dictionary (navigation, the home's
sections, the pages' titles and leads), and each area has a pair of its own (`api`, `changelog`,
`features`, `guides`, `home`, `install`), `<area>.en.ts` and `<area>.es.ts`, with the same keys. A
test compares them key by key, so a string added in one language and not in the other fails. The
Spanish follows `apps/web/src/i18n/GLOSSARY.md`: Spain, informal "tú", infinitive buttons, sentence
case. Commands, paths, field names and schema names are never translated.

### The shell

- **Top bar** (`src/shell/TopBar.tsx`): the logo, the sections, the language links, the theme
  switch, and Install as the one gradient button. Under 60 rem the sections fold into a sheet that
  is a native popover, so it needs no script.
- **Page** (`src/shell/Page.tsx`): an inner page's H1, its lead and its breadcrumbs (JSON-LD), at
  one measure. The fast, sober pages start here.
- **Theme** (`src/shell/theme.ts`): dark is the default; a stored choice (dark, light or system)
  is applied by an inline script before the first paint.
- **SEO** (`src/seo/`): the metadata of every page from one function, the Open Graph picture of each
  language drawn at build time, and the structured data (a `SoftwareApplication` on the home,
  breadcrumbs on the rest).

### The content pipeline

A guide is a Markdown file, `apps/site/content/guides/<language>/<slug>.md`, with a front matter of
flat `key: value` lines (`src/content/frontmatter.ts`). It is read at build time, parsed with
`@tanstack/markdown`, and its code blocks are coloured at build time in the muted syntax palette
(`src/content/highlight.ts`), so a guide ships no highlighter to the browser. Its headings become its
contents list. The same pipeline reads nothing else: the rest of the pages are components.

## What stays in step with the repository

Nothing below is edited by hand to follow the product. Each part is read from the repository at build
time, or committed with a test that fails when it drifts.

| Part | Source | How it stays in step | The test that says so |
| --- | --- | --- | --- |
| API reference | The API's OpenAPI 3.1 document | `apps/api/scripts/export-openapi.mjs` writes it without starting a server; the copy is committed at `apps/site/src/api/openapi.json`, and every page, the search index (`/api/search.json`) and the tag list are built from it | `api.test.ts`: the committed document equals a fresh export (its version number apart, which release-please bumps), and every route is on its tag page |
| OpenAI-compatible page | `docs/openai-compatible-api.md` | The five examples are read from its "Using it" section at build time and shown word for word; the limit, local use with your own login, comes first | `api.test.ts` |
| Changelog | `CHANGELOG.md` | Parsed at build time (`src/changelog/parse.ts`); the home's three latest releases read the same file. release-please writes the file, so a release shows on the next build with no edit | `changelog.test.ts` |
| Install commands | `README.md`, `scripts/install.sh`, `docs/deploy.md`, `docs/desktop.md`, `docker-compose.yml`, the Helm notes | Each command is in `src/install/ways.ts` with the files it was copied from | `install.test.ts`: every command is in one of its sources, the apt fingerprint is the installer's, the script's options are the script's |
| Recordings | The real app, with invented data | `scripts/site-media/` records them; the manifest the site reads is `apps/site/src/media/manifest.json` | `features.test.ts`: each theme has a clip in both languages or says why not, and the files are in `public/`; `scripts/site-media/site-media.test.mjs`: every bullet of `docs/features.md` belongs to a theme |
| Community | GitHub Discussions | One GraphQL query at build time, only when `GITHUB_TOKEN` is set; the browser never calls GitHub. Without a token, with Discussions off or on any error, the page shows links to Discussions and Issues | `guides.test.ts` |

Two things follow from "read at build time". A release or a change to the API reaches the site when
the site is next built and deployed, not before. And a check that fails is the site telling you it
drifted: regenerate it, do not loosen the test.

Every link to GitHub Discussions (the top bar's menu, the footer, the home's closing block and best
practices) follows one build-time fact, `discussionsOn()` in `apps/site/src/guides/discussions.ts`:
it is on when the build read the repository's discussions with `GITHUB_TOKEN`, and off when
Discussions is switched off or the build cannot tell (no token, a failed request). Off, those links go
to Issues instead ("Ask in an issue" / "Preguntar en un issue"), so the site never points at a page
that answers 404. A build without a token can force them on with `SITE_DISCUSSIONS=on`, once
Discussions is switched on in the repository.

To refresh the API document after a route changes:

```bash
pnpm --filter @claudio/api openapi:export apps/site/src/api/openapi.json
```

## How to add a feature video

A feature video is one clip (WebM and MP4, plus a poster) per language, recorded from the real app
against the recorder's invented world: Maya of Northwind Labs, her repositories `harbor-api`,
`lumen-web` and `atlas-docs`, and her teammates. Never record a real account, address or path.

1. **Name the theme.** Add an entry to `THEMES` in `scripts/site-media/themes.mjs`: its `id`, the
   `world` it is filmed in (`main`, or `devices` for two machines), its `viewport`, the bold titles
   of the `docs/features.md` bullets it stands for, and the documents it rests on. Every bullet of
   `docs/features.md` must belong to exactly one theme, or be listed in `NOT_FILMED` with the
   reason; the recorder's test fails otherwise.
2. **Write the scene.** In `scripts/site-media/scenes.mjs`, add a function that drives the app the
   way a person would, and register it in `SCENES` under the same id. Select by class, role or test
   id and never by button text, because the same scene films the Spanish app too.
3. **Type the id.** Add it to `ClipId` in `apps/site/src/media/manifest.ts`.
4. **Give it a section.** In `apps/site/src/features/themes.ts`, add the section's anchor to
   `THEME_IDS` (in the order the page tells them) and the clip to `THEME_CLIPS`. If the theme has
   no screen to film, add it to `THEMES_WITHOUT_CLIP` with the reason instead.
5. **Write the words**, in both `apps/site/src/i18n/features.en.ts` and `features.es.ts`: the
   section's `themes.<id>` (name, title, text, points) and `clips.<clip id>`, a sentence saying
   what the recording shows, which is its alternative text.
6. **Record it, from your own shell.** A scene that opens the app's terminal (`terminal`, and
   `from-code`, which calls the API from it) needs that: the terminal refuses a browser an agent
   started. The other scenes record from anywhere:

   ```bash
   pnpm build
   pnpm media:site <theme id>             # both languages
   pnpm media:site --locale es <theme id> # only one
   ```

   It writes `apps/site/public/media/<language>/<id>.{webm,mp4,webp}` and merges the clip into
   `apps/site/src/media/manifest.json`. Three frames of each clip are left in
   `/tmp/claudio-site-media-check`: look at them before committing, for a real name, a half-drawn
   page or a spinner that never stopped. `pnpm media:site --hero` rebuilds the hero's posters from the
   recorded ones. Without arguments it records every theme.
7. **Check and commit:**

   ```bash
   node --test scripts/site-media/site-media.test.mjs
   pnpm --filter @claudio/site build
   pnpm --filter @claudio/site test
   ```

   Commit the new files under `apps/site/public/media/` and the manifest together with the copy.

## How to add a guide

1. **Pick the slug and the group.** The file name is the address: lowercase words joined by hyphens
   (`/guides/<slug>/`). The groups, in the order the index shows them, are `start`, `work`,
   `with-others` and `safe`.
2. **Write the English guide** at `apps/site/content/guides/en/<slug>.md`:

   ```markdown
   ---
   title: Work in a chat
   description: One sentence, which is also the page's meta description.
   order: 20
   updated: 2026-12-24
   group: work
   ---

   The guide, in Markdown…
   ```

   `title`, `description`, `order`, `updated` (a day, `YYYY-MM-DD`) and `group` are all required.
   `order` places it among the others of its group. Between 500 and 1,100 words. Link another guide
   as an absolute path that ends in a slash, with the language's own prefix (`/guides/<slug>/` in
   English, `/es/guides/<slug>/` in Spanish), and any other page of the site the same way. Outside links are `https://`.
3. **Write the Spanish guide** at `apps/site/content/guides/es/<slug>.md`, with the same slug,
   `group` and `order`. The labels come from the app's Spanish (`apps/web/src/i18n/GLOSSARY.md`).
4. **State only what the code does.** When a document and the code disagree, the code wins. Name
   no feature the product removed, and use only the invented people and projects of the recorder.
5. **Optionally**, make it the source of a best practice: practices are in
   `apps/site/src/i18n/guides.en.ts` and `guides.es.ts`, each pointing at a guide and at the
   repository documents it comes from; the page's test checks that both exist.
6. **Check:**

   ```bash
   pnpm --filter @claudio/site build
   pnpm --filter @claudio/site test
   ```

   The tests check that both languages have the guide with the same slug, group and order, that the
   previous and next links walk the whole list once, the word count, and that no link points at a
   missing guide, section or page. The index, the sitemap and the hreflang pick the guide up with
   no other edit. Every guide ends with a link to its own file in GitHub's editor.

## How to add a language

The site is written for two languages and says so in a few places. A third is a task, not a switch;
this is the whole list, and `grep -rn "'es'" apps/site/src apps/site/app apps/site/test` finds the
places that name Spanish.

1. **Decide its address and its glossary.** The language goes under its own prefix, like `/es/`.
   Write its glossary first, as `apps/web/src/i18n/GLOSSARY.md` is for Spanish, and add the language
   to the app if the recordings are to show it.
2. **Register it** in `apps/site/src/i18n/index.ts`: `LOCALES`, `LANGUAGE_NAMES`, `OG_LOCALES` and
   the `dictionaries` record. TypeScript then points at every `Record<Locale, …>` that lacks it.
3. **Translate the copy.** `src/i18n/<language>.ts` (the dictionary, typed as `Dictionary`) and a
   `<area>.<language>.ts` for `api`, `changelog`, `features`, `guides`, `home` and `install`, each
   with the keys of the English file. Import them in the places that choose by language:
   `src/api/copy.ts`, `src/changelog/text.ts`, `src/features/copy.ts`, `src/guides/copy.ts`,
   `src/install/InstallPage.tsx` and `src/home/Tour.tsx`. The date and number formatting
   (`intlLocale` in `src/guides/copy.ts` and `src/changelog/format.ts`, and the date in
   `src/home/Home.tsx`) must name the language's own locale: today they fall back to English.
4. **Add the pages.** Copy `app/(es)/` to `app/(<language>)/`, rename its inner folder to the
   language's prefix and change the locale in every file; the pages are one line each, so this is
   mechanical. Add `app/og/<language>.png/route.tsx` for the Open Graph picture.
5. **Add its 404.** `app/(<language>)/<language>/404/page.tsx`, and the language in
   `NOT_FOUND_LOCALES` of `src/lib/after-build.mjs`, which moves the page to
   `out/<language>/404.html` so Cloudflare Pages serves it for any missing address under the prefix.
6. **Translate the guides.** All of them, under `apps/site/content/guides/<language>/`, with the
   same slugs, groups and order. A language with fewer guides fails the route test.
7. **Record its clips.** Add the language to `LOCALES` in `scripts/site-media/themes.mjs` and run
   `pnpm media:site --locale <language>` from your own shell. The clips are never shared between
   languages, because the app's text is in the frame.
8. **Extend the tests that name two languages.** `test/i18n.test.ts` looks for the `.es.ts` twin of
   each `.en.ts`, `test/install.test.ts` loops over English and Spanish, and `test/seo.test.ts` and
   `test/content.test.ts` tell the languages apart by the `es/` prefix. The sitemap, the hreflang
   sets and the language links come from `LOCALES` and need nothing.
9. **Check** with `pnpm --filter @claudio/site build` and `pnpm --filter @claudio/site test`.

## Build, test and deploy

```bash
pnpm --filter @claudio/site dev        # next dev
pnpm --filter @claudio/site build      # next build, then src/lib/after-build.mjs → apps/site/out/
pnpm --filter @claudio/site preview    # builds and serves out/ on port 4321, on the LAN
pnpm --filter @claudio/site test       # the site's tests, over the built out/
```

`build` runs `next build` and then `src/lib/after-build.mjs`, which puts the Spanish 404 at
`out/es/404.html` (Next writes it as `out/es/404/index.html`, and Cloudflare Pages answers a missing
address with the nearest `404.html` up its path).

The tests are in `apps/site/test/` and read the built pages, not the source: links and anchors
resolve, every page has one H1 in its language, the hreflang sets are reciprocal, the sitemap lists
exactly the built pages, the dictionaries have the same keys, no stylesheet writes a colour, radius
or duration of its own, no page advertises what the product removed, and no real address is in any
file. When `out/` is missing or older than its sources, a test run builds it first.

- **Locally**, run lint and typecheck before a commit and the site's gate before a push, through
  Sluice's `verify` tool: `test-site` builds the site and runs its tests, and a change that leaves
  `apps/site` alone does not rerun it. The site's own tests are not in the other test gates.
- **In CI**, the `site` job of `ci.yml` builds the site, runs `node scripts/unit-tests.mjs site` and
  keeps `apps/site/out` as the `site-out` artifact for seven days. It runs on every pull request that
  changes code, not on a documentation-only one.
- **Deploying** is Cloudflare Pages, project `claudio-site`, served at `claudio.josegarrido.dev` (a
  proxied `CNAME claudio → claudio-site.pages.dev`). `.github/workflows/site.yml` builds the site and
  uploads `apps/site/out` on a push to `main` that changes the site or what its pages are generated
  from (`CHANGELOG.md`, the README, `docs/openai-compatible-api.md`, `docs/deploy.md`,
  `scripts/install.sh`), and by hand from the Actions tab. It needs two secrets of the repository,
  `CLOUDFLARE_API_TOKEN` (a token with *Cloudflare Pages: Edit* and nothing else) and
  `CLOUDFLARE_ACCOUNT_ID`; without them it says so and uploads nothing. The build reads the
  repository's discussions with the job's own token. By hand, with those two in the environment:
  `pnpm --filter @claudio/site build`, then
  `wrangler pages deploy apps/site/out --project-name claudio-site --branch main`. Merging into
  `main` is the owner's.
- **What Pages reads from `apps/site/public/`.** `_headers` sets the caching (a year for Next's hashed
  files, a day for recordings and stills). `_worker.js`, bound by `_routes.json` to `/media/*` only,
  answers byte ranges: Pages serves a `Range` request whole, and Safari does not play a video served
  that way. It is the one piece of code that runs at request time, and it does nothing but cut the
  file Pages holds. `404.html` and `es/404.html` are the page a missing address gets, in its language.
- **The scene and a machine without a GPU.** A script in the page's head (`HERO_SCRIPT`,
  `src/Document.tsx`) sets `data-hero="scene"` before the first paint when WebGL2 runs on a real GPU,
  the device has 4 GB or more and Save-Data is off. Without it the hero is flat and shows its poster,
  beside the copy on a wide window, and the same script asks for that poster at once (a preload, in
  the reader's theme), because it is the largest thing on that screen. The script runs on the home
  only: no other page creates a WebGL context to ask. That is what Lighthouse measures, and why the layout does not
  shift after hydration.

## Rules the site keeps

- Colours, radii, shadows, fonts, durations and easings come from `packages/ui/src/styles/tokens.css`,
  and the site's own scale is in [design-system.md](design-system.md#the-website). `css.test.ts`
  fails on a hex colour (but `#fff` on the brand gradient), an `rgb()`, a pixel radius or a
  millisecond value anywhere else.
- Dark first, and every page works in the light theme. Contrast is at least 4.5:1 in both.
- Every page works at 320, 390 and 768 px without scrolling sideways, with touch targets of at least
  44 px (24 px on a desktop), shows its keyboard focus, and stops its motion under
  `prefers-reduced-motion`. Nothing moves when it is used: the copy button keeps its width and the
  home's install block its height. `review.test.ts` holds what the UI review of the deployed site
  found, in the CSS and the built HTML.
- The text of every page is in the HTML: the hero's scene is decoration with a label, and the page
  reads and indexes without JavaScript.
- The site advertises only what exists at the version it was built from. When a document and the
  code disagree, the code wins.

## Related

[[plans/claudio-site.md]] · [[design-system.md]] · [[features.md]] · [[rest-api.md]] ·
[[openai-compatible-api.md]] · [[deploy.md]] · [[development.md]] · [[knowledge-base.md]] ·
[[status.md]]
