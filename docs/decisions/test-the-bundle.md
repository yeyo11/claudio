---
created_at: 2026-12-23T22:00:00Z
updated_at: 2026-12-23T22:00:00Z
tags:
    - decision
    - ci
    - bundle
    - desktop
    - harnesses
    - release
---
# Decision: the bundle is tested as it ships

Taken on 2026-12-23, in the hotfix for 0.24.0. The API's bundles (`apps/api/scripts/bundle.mjs`:
`server.mjs`, `api.mjs`, `mcp.mjs` and the rest) are checked and run on every pull request, on every
push from this machine, and in the desktop release before it is published, not only built.

## Why: 0.24.0

The installed 0.24.0 desktop app's Harnesses tab said *The harness engine (@yeyo11/harnessed) could
not be loaded: Cannot find module './impl/format'*. The engine depends on `jsonc-parser` 3.3.1, whose
`main` is a UMD build: its factory takes `require` as a parameter and calls `require('./impl/format')`
with it, which esbuild cannot follow. The bundle kept that call for run time, and beside
`/opt/Claudio/resources/server/server.mjs` there is no `./impl/format`. Every test ran on source, where
the file is there, so nothing failed before a person opened the tab. The owner's rule: no failures
like this in a stable release.

Behind that defect was a second one, hidden by the first. The engine reads its JSON Schemas from
`new URL('../../schema/<name>.schema.json', import.meta.url)`, two levels above its module. In a bundle
that is `<resources>/schema/`, which does not exist either. With `jsonc-parser` fixed alone, every
library read failed with `ENOENT … /schema/index.schema.json`.

## What changed

- **The fix** (`apps/api/scripts/bundle.mjs`). An `esm-of-umd` plugin resolves the packages listed in
  `ESM_OF_UMD` (`jsonc-parser` only) to their `module` field, the ES module build esbuild follows,
  from the copy the importer would get. `mainFields: ['module', 'main']` was compared and refused: it
  also swaps tsyringe's and two xterm addons' builds. An `inline-harnessed-schemas` plugin puts the
  engine's three schemas in its module's text, and fails the build when the engine stops reading
  them the way the plugin expects. Before and after, the bundles hold the same modules except
  `jsonc-parser`'s.
- **The guard** (`scripts/bundle-guard.mjs`). After every bundle, `bundle.mjs` parses each `.mjs`
  (espree) and fails, naming the file, the line, the call and the module it came from, on a call of
  `require` (or a renamed one: `require2`, `__require`) with a relative path; an `import()` of a
  relative path that is not in the directory; and `new URL(<relative>, import.meta.url)` whose file is
  not there, except the two source-tree fallbacks the code checks for first. Because it runs inside
  the bundle step, the image build, the desktop package, the server bundle and CI all get it. A text
  scan picks the candidates first, so a clean bundle is checked in about 0.1 s; a suspect one is
  parsed, about 5 s, so a path in a comment or a template's text is not taken for a call.
- **The smoke** (`scripts/bundle-smoke.mjs`). It copies the bundles into a scratch directory outside
  the checkout, starts `server.mjs` (or `api.mjs` with `--entry`) on loopback with a token, and calls
  what loads lazily: each lazy `import()` in `packages/core`, `packages/mcp` and `apps/api`.
  - The harness engine: a library built locally (`e2e/harness-library/library.mjs`), saved, browsed
    and read; a git repository imported, its harness view, a detected path and a plan.
  - The LAN certificate (`@peculiar/x509`): the LAN listener is bound to 127.0.0.1.
  - run_query's QuickJS sandbox: `mcp.mjs` over stdio.

  Any 5xx, an unexpected refusal, or a body or log line naming a module load error fails it. About
  2.5 s.

## Where it runs

| Where | What |
|---|---|
| every bundle (`pnpm --filter @claudio/api bundle`, the Dockerfile, `pnpm desktop:dist`) | the guard |
| CI's `static` job, every pull request | `ci-checks.mjs --only fast`: the `api-bundle` step (bundle and guard, into a scratch directory) and `bundle-smoke` |
| the `ci-checks` pre-push gate | the same two steps, about 4 s more on a gate that already builds the web app |
| the desktop release (`desktop.yml`, called by `release.yml`), before anything is attached | the smoke on `linux-unpacked/resources/server`, the server as the package ships it |
| `test-others` | `scripts/bundle-guard.test.mjs`, the guard on small hand-written bundles |

The image's server bundle (`server-bundle.yml`) is built by the same `bundle.mjs`, so the guard runs
there. The smoke does not: that workflow has no install. What it ships is what CI's smoke ran on the
same commit.

## Proof

On the 0.24.0 bundle, the guard failed with ten findings: four `require2("./impl/…")` calls and the
schema URL, in `api.mjs` and in `server.mjs`. The smoke failed seven checks, each `503 … Cannot find
module './impl/format'`. With only the `jsonc-parser` fix, the guard still flagged the schema URL, and
the smoke failed on `ENOENT … /schema/index.schema.json`. With both fixes, both pass.

## Left as they are

These were found by reading the bundles and are not defects today:

- `__dirname` in thread-stream and pino: used only for a pino transport, which Claudio never configures.
- `__dirname` in `@fastify/swagger`'s `readPackageJson`: inside a `try` that answers `{}`.
- `import("kerberos")` in proxy-agent-negotiate: optional, and caught.
- `__require("bufferutil")` and `__require("utf-8-validate")` in ws: optional, and caught.

The engine could read its schemas through a JSON import upstream (yeyo11/harnessed), which would
make the inlining plugin unnecessary.

## Related

[[decisions/local-verify-gates.md]] · [[decisions/ci-split-checks.md]] · [[harnesses.md]] · [[desktop.md]] ·
[[development.md]]
