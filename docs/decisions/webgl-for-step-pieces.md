---
created_at: 2026-12-22T15:00:00Z
updated_at: 2026-12-22T15:00:00Z
tags:
    - decision
    - webgl
    - design-system
    - performance
    - chat
---
# Decision: WebGL for the chat's step pieces, as a narrow exception

Taken by the owner on 2026-12-22, with the choice of 2026-11-08 it qualifies. Both read as one policy.

## The rule

- **WebGL stays out of data views**: graphs, charts, tables, and the terminal on Linux.
- **WebGL is allowed for an illustration** only when all of these hold:
  - there is one shared context per document;
  - a committed static picture exists for every state;
  - it renders on demand, only while something is live;
  - software GL is excluded;
  - the illustration is `aria-hidden`;
  - it is lazy and outside the entry chunk;
  - a setting or the policy can turn it off.
- **WebGPU is not used** until it is enabled by default on Linux Chrome for the common GPUs and in
  Electron without switches.

## Context

On 2026-11-08 the owner chose no WebGL for Claudio's graphs and charts. The task graph became React
Flow with dagre, the documents graph a hybrid of Canvas2D and DOM, and the charts uPlot. It came from a
benchmark: SVG was the fastest for DAGs of 10 to 300 nodes, sigma ran at about 0.6 FPS on software GL,
no library recovered from a lost context, and the e2e Chrome has no GPU. The terminal
([terminal.md](../terminal.md)) keeps WebGL off on Linux because under Wayland xterm's WebGL addon
wedged input.

## Why the step pieces are different

1. **What is drawn.** The pieces are illustrations with physical materials; no SVG or 2D drawing
   gives the clearcoat, shadow and lighting the owner approved. The graphs were data with a fast DOM
   equivalent.
2. **Recovery is ours.** We own the single context and every piece has a static picture that looks the
   same, so a lost context shows that picture, not a blank.
3. **Software GL never runs it.** The policy sends it to the static pictures.
4. **The cost is small and bounded.** A 3D render happens only for a live piece, at most 4 at 30 fps;
   finished pieces are bitmaps.
5. **The canvas is not in the page.** It is offscreen, never composited or focused. A 10-minute soak
   on the owner's Wayland desktop, in Electron and Chrome, left input latency, frames and the GPU
   process as they were ([reports/chat-steps-s0.md](../reports/chat-steps-s0.md)), so Wayland
   Electron animates.
6. **Tests.** The e2e suite covers the static path; one spec covers the 3D path under SwiftShader.

## Consequences

- `three` is a dependency of `packages/ui` only, in a lazy chunk. `ci-checks` fails when it reaches the
  entry.
- Raster art with baked colour is an exception to "colour from classes"; a manifest hash of the
  `--piece-*` values and the engine keeps it honest.
- `three`'s `WebGLRenderer` is used, not `three/webgpu`: the same look, 95.7 KB gzip less and a first
  frame 30 % sooner.
- Settings → Appearance → "Agent's work" can switch to List, which draws no pieces.

## Related

[[chat-steps.md]] · [[plans/chat-3d-steps.md]] · [[terminal.md]] · [[design-system.md]] ·
[[reports/chat-steps-s0.md]]
