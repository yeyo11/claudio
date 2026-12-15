---
created_at: 2026-12-15T15:00:00Z
updated_at: 2026-12-15T15:00:00Z
tags:
    - plan
    - mcp
    - assistant
    - sandbox
    - benchmark
    - security
---
# Plan: `run_query`, a read-only script tool in Claudio's MCP server

`run_query` lets a chat that has Claudio's MCP server answer a question across many records with one
call: the model writes a short JavaScript program, the server runs it in a sandbox where its only
I/O is the API's read routes, and only what the program returns enters the conversation. The
[CLI tools audit](cli-tools-audit.md#part-b-a-read-only-run_query-tool-in-claudios-mcp-server)
measured a prototype: about 4.4× cheaper on a chained question, half on a wide one, nothing on a
single call. This plan builds it in `packages/mcp` and measures it again with the assistant's real
prompt and flags, the audit's condition before it is turned on by default.

Status: **built**, on by default (2026-12-15). Branch: `feat/mcp-run-query`.

## What the model sees

One tool, `run_query({ code })`. `code` is the body of an async function (at most 20,000
characters): it calls `await api.get(path, query)` and `return`s a JSON value. The description says
which routes exist and what their key fields mean, compactly, because a script reads the API's raw
fields without the renderers the curated tools put on them: the audit's runs read a board column's
`count`, which leaves epics out, as the number of items it shows.

## The sandbox

**The engine: QuickJS-NG compiled to WebAssembly, through `quickjs-wasi` 3.7.1** (vercel-labs, MIT,
no dependencies, 1.5 MB unpacked, the 620 KB `quickjs.wasm` inlined into the `mcp.mjs` bundle so no
runtime ships a file more). Never `node:vm`, which is not a security boundary.

Options weighed (npm and GitHub, 2026-12-15):

| Package | Latest | Engine | Why not / why |
|---|---|---|---|
| `quickjs-emscripten` (+ `-core`, `@jitl/*` variants) | 0.32.0, 2026-02-16 | bellard 2025-09-13, quickjs-ng 0.12.1 | No release in ten months; the bundled quickjs-ng is older than ten published advisories (below); `setMemoryLimit` caps single allocations, not the total (issue #271); OOM paths with a use-after-free (#285) and an abort on dispose (#269); asyncify allows one suspension per module (#258). The audit's prototype used it |
| `@sebastianwessel/quickjs` | 3.1.0 | through quickjs-emscripten 0.32 | Inherits all of the above, plus `memfs` and a rate limiter we do not need |
| **`quickjs-wasi`** | 3.8.0 on npm (2026-12-14); **3.7.1 pinned** | quickjs-ng 0.18.0 | Maintained (releases every few weeks), one WASM instance per VM, a memory limit on the runtime's total that the guest cannot catch, `maxStackSize`, an interrupt handler, host promises bridged with `newPromise`. 3.7.1 (2026-11-30) is the newest release older than a week; 3.8 adds stepping APIs only |

**Risks found, and what answers each** (sources: the quickjs-ng security advisories
https://github.com/quickjs-ng/quickjs/security/advisories, NVD CVE-2026-0821, CVE-2026-1144,
CVE-2026-1145, CVE-2026-3979, CVE-2025-62490/62491; quickjs-emscripten issues #211, #219, #255, #258,
#269, #271, #285, #286; quickjs-wasi's changelog; Lehmann et al., "Everything Old is New Again:
Binary Security of WebAssembly", USENIX Security 2020; and two write-ups in other languages: ALGO
ARTIS on Zenn (Japanese, 2026-05, https://zenn.dev/algoartis/articles/secure-code-execution-with-quickjs-emscripten)
on running untrusted code with quickjs-emscripten, and a Juejin post (Chinese, 2025-11,
https://juejin.cn/post/7575104251865858058) that turns the `ArrayBuffer.transfer` use-after-free of
GHSA-52gx-967m-hxp3 into arbitrary read and write and, natively, a shell):

- **A memory-safety bug in the engine.** QuickJS has had use-after-free and out-of-bounds bugs that
  reach arbitrary read and write (the Juejin post builds one end to end). Inside WebAssembly that
  power stays within the instance's linear memory: no native code, no host memory. So: **a new
  WASM instance per call**, created and disposed by the tool, holding nothing secret (no token, no
  other chat's data, no previous call); the host never runs guest code nor trusts a guest pointer.
  The pinned engine (quickjs-ng 0.18.0) carries every fix of the published advisories.
- **Memory exhaustion.** A 64 MiB `memoryLimit` on the runtime (the guest cannot catch the
  `out of memory`), each API answer handed to the guest capped at 8 MB of JSON, and the instance
  dropped after the call whatever happened. The WASM memory the instance grew is freed with it.
- **CPU: endless loops and regular expressions that backtrack forever.** The interrupt handler runs
  on bytecode and on the regex engine's backtracking (`lre_check_timeout`), and stops the program at
  its deadline. A long native call (a `join` of a huge array) is not interrupted, which the memory
  limit bounds.
- **A wait that never ends.** An interrupt does not stop a guest waiting on a host promise, so the
  host races the whole run against the same deadline and disposes the instance when it passes; a
  request still in flight is ignored when it lands (the client's own 15 s timeout also ends it).
- **Deep recursion**: `maxStackSize` of 512 KiB (the most the build allows); a stack overflow is an error of the program.
- **Flooding the API**: at most 50 `api.get` calls per run; the host sends them one at a time, in
  the order the program made them, however many it awaits together.
- **Data crossing the boundary.** Only strings cross: the guest's `api.get` sends the path and the
  query as JSON text and receives the answer as JSON text, which its own `JSON.parse` reads; the
  return value is `JSON.stringify`'d inside the guest and parsed by the host. No host object or
  function reaches the guest but the one function, so no prototype of the host can be reached, and
  a guest `toJSON` or getter runs inside the guest, under its limits.
- **Writing to the MCP stream.** The WASI shim writes the guest's stdout to the process's stdout,
  which for this server is the JSON-RPC stream to the CLI. Every `fd_write` is overridden to
  swallow the bytes.
- **Reaching more than the reads.** The allow list is built from the read tools' own declared
  `GET` routes (`TOOLS[].routes`), so it cannot list a write: no `POST`, `PATCH` or `DELETE` path
  exists inside, and the client's `get` sends only `GET`. A path must match a route with each
  `:param` one plain segment (`[A-Za-z0-9._~-]`, no `..`), carry no query string or fragment, and
  the query is flat strings, numbers and booleans. The collab reads and `GET /chats/:id/export` are
  not on the list. The API's own scope checks still apply: the chat's token is what the request
  carries, so a script reads only what the chat's curated tools could.
- **The token.** It lives in the host's client only; the guest never sees it, and an API error the
  guest receives is the status and the API's message, never a header.
- **`pnpm audit` does not see engine CVEs**: it tracks the npm package, not the C engine compiled
  into it. The pinned version is named here and in the PR; a bump checks quickjs-ng's advisories.

## Measured before it was turned on

The audit's condition: the shipped tool, the assistant's real guide and flags, the audit's tasks and
one more realistic multi-step question, 3 repetitions on Sonnet. Run with
`scripts/bench/run-query/bench.mjs --condition assistant --server tree --mode classic,shipped` (this
tree's server; `classic` takes `run_query` out with `--disallowedTools` and drops its line from the
guide). T1, T2 and T3 are the audit's; **T5** asks, for every project with a board, which items are in
progress and how many chats work on it now (one list of projects, a board each, the working chats).
Medians, with the first run of each cell, which writes the prompt cache, in the ranges
(`scripts/bench/run-query/results/run-query-shipped.{md,jsonl}`):

| Task | Mode | Correct | Cost | Requests | Cache write | Cache read | Output | Wall time |
|---|---|---|---|---|---|---|---|---|
| T1 one call | classic | 3/3 | **$0.011** | 2 | 0.2k | 81.9k | 145 | 7 s |
| | run_query | 3/3 | **$0.010** | 2 | 0.1k | 84.3k | 115 | 4 s |
| T2 chained | classic | 3/3 | **$0.172** | 4 | 31.5k | 206.4k | 1,646 | 22 s |
| | run_query | 3/3 | **$0.034** | 2 | 4.4k | 84.4k | 797 | 11 s |
| T3 wide | classic | 2/3 | **$0.080** | 3 | 10.6k | 124.9k | 2,485 | 21 s |
| | run_query | 3/3 | **$0.029** | 3 | 2.3k | 128.5k | 699 | 13 s |
| T5 multi-step | classic | 3/3 | **$0.069** | 4 | 7.3k | 168.2k | 2,334 | 23 s |
| | run_query | 3/3 | **$0.018** | 2 | 0.0k | 85.0k | 744 | 13 s |

- **It wins where the audit said, and more**: −80 % on T2, −64 % on T3, −74 % on T5, about half the
  wall time, every answer right (one classic T3 run was wrong).
- **A single call does not get worse**: $0.010 against $0.011. Its definition adds about 2.4k
  tokens to what every request reads from the cache.
- **The description matters.** With a first wording that listed `/overview`'s counts, every T1 run
  called `get_overview` (a large answer) instead of `list_chats` and cost $0.056, five times more.
  Describing `/overview` as the large dashboard fixed it; all the `run_query` rows above are with the
  final wording.

So it ships **on**, as one more read: allowed ahead of time wherever the reads are
(`CLAUDIO_MCP_READ_TOOL_NAMES`), listed in the assistant's guide from the catalogue. Spend: about
2.2 USD.

## How it is built

- `packages/mcp/src/sandbox.ts`: one function, `runSandboxed(code, api, limits)`, that creates the
  instance, injects `api.get`, runs the program and returns its JSON value or an error.
- `packages/mcp/src/run-query.ts`: the tool (name, description, schema, the allow list from
  `TOOLS`), rendered like every tool by `render.ts`.
- `packages/mcp/src/quickjs-wasm.ts`: the WASM bytes. From source it reads
  `quickjs-wasi/quickjs.wasm` from the package; the API's bundle replaces the module with the bytes
  themselves (esbuild's `binary` loader), so `mcp.mjs` stays one file in the desktop app, the image
  and an update overlay.

## Related

[[plans/cli-tools-audit.md]] · [[claudio-mcp-server.md]] · [[claudio-assistant.md]] ·
[[security-model.md]]
