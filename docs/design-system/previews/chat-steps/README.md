# Chat steps prototype

The owner's approved prototype of the chat's steps on a timeline
([plans/chat-3d-steps.md](../../../plans/chat-3d-steps.md)). It is kept as the **source of the look**,
not as something to run or to take screenshots from.

| File | What it is |
|---|---|
| `pieces.js` | the three.js engine: seven pieces (`entender`, `construir`, `arreglar`, `probando`, `ayuda`, `esperar`, `entregar`), their materials and lights, and `init`, `theme` and `draw` |
| `chat.template.html` | the page: a chat with a timeline, a bar of background work, the composer and the inspector's Activity tab. It is a template, so it does not run as it is |

## What the template needs to run

A throwaway build filled five placeholders and wrote one self-contained page. The build is not
committed. To run the page again, make a copy and replace each placeholder:

| Placeholder | What goes in it |
|---|---|
| `{{FONT}}` | the base64 of `reference/assets/fonts/geist-latin-wght-normal.woff2` |
| `{{MONO}}` | the base64 of `reference/assets/fonts/geist-mono-latin-wght-normal.woff2` |
| `{{LOGO}}` | the brand mark's SVG (`BRAND` in `reference/tools/common.py`) |
| `{{IMG1}}` to `{{IMG4}}` | four image data URIs or paths, shown as the evidence of the first, third and fifth steps (any screenshots) |
| `{{ENGINE}}` | `pieces.js` bundled with its two imports (`three/webgpu` and `three/addons/geometries/RoundedBoxGeometry.js`, `three@0.188.0`) into one classic script that ends with `window.PZ = { init, theme, draw, info }` |

The page loads `PZ` from the first `<script type="module">` and drives it from the second, so
`{{ENGINE}}` has to run first. The bundle can come from `esbuild --bundle --format=iife` or from a
Vite library build. The page needs a browser with WebGL2 (it falls back to it when WebGPU is not
there) and, in headless Chrome, the flags S0 measured:
`--enable-gpu --ignore-gpu-blocklist --use-angle=gl`. Without them there is no WebGL at all
([reports/chat-steps-s0.md](../../../reports/chat-steps-s0.md) §4).

## Do not take screenshots from this page

The prototype draws with `WebGPURenderer` (its WebGL2 fallback on this machine). That renderer
updates a light's uniforms once per node frame, and the frame only advances in its own animation
loop, so every piece drawn after the first in one frame keeps the first piece's spill light: a wait
piece can glow blue and a finished piece stay lit ([reports/chat-steps-s0.md](../../../reports/chat-steps-s0.md)
§2.3). The product, and the reference screens, use three's `WebGLRenderer`, which draws each piece
with its own light.

## How the reference screens got their pieces

`reference/tools/steps.py` writes the five reference screens, and they show the images in
`reference/assets/pieces/<kind>-<state>-<theme>.webp` (136 × 136 px, 15 pictures per theme). They
were drawn from a port of `pieces.js`, made in a scratch folder:

1. `three@0.188.0` installed there, and `pieces.js` copied with four edits: `import … from 'three'`,
   `new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })` with no
   `await init()`, `PCFShadowMap` (r188 removed `PCFSoftShadowMap` and prints a warning), and the
   colours of the light and the two statuses taken from the tokens of the theme
   (`--piece-light`, `--bad`, `--warn`).
2. A page that calls `init(dark)` and then `theme(dark)`, and for each of the 15 kinds and states
   calls `draw(canvas, state)` twice on a 136 px canvas, each piece on its own call (never several
   in one frame). A state is `{ k, t: 1.7, p, done, ok, bad, dt: 0, a: 0 }`: live is `p = 0.55` and
   `done = 0`, finished is `p = 1` and `done = 1`, with `ok = 1` (or `bad = 1` for a failed check).
3. Headless Chrome with `--enable-gpu --ignore-gpu-blocklist --use-angle=gl`, on the hardware GPU.
   The canvases came back as PNG and were saved as WebP (quality 88).

When the engine lands in `packages/ui` (T3), `scripts/render-pieces.mjs` draws the app's own images
the same way, from the product's engine. The reference's images stay a record of the approved
look, and a change to the tokens or the engine means drawing both again.

## Related

[[plans/chat-3d-steps.md]] · [[reports/chat-steps-s0.md]] · [[design-system.md]]
