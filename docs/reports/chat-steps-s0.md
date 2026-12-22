---
created_at: 2026-12-22T10:30:00Z
updated_at: 2026-12-22T10:30:00Z
tags:
    - report
    - spike
    - chat
    - webgl
    - wayland
    - electron
    - performance
---
# Chat steps spike S0: WebGLRenderer against WebGPURenderer, and the Wayland soak

Spike S0 of [plans/chat-3d-steps.md](../plans/chat-3d-steps.md) (§8.1, §8.2), run on 2026-12-22 on
the owner's desktop. It answers three questions.

1. **Does the prototype's engine keep its look on three's classic `WebGLRenderer`, and what does that
   save?** Yes. The two renderers differ on at most 1.96 % of a piece's pixels, and on none that
   shows at the product's size. The lazy chunk drops from 239.4 KB to 143.7 KB gzip, and the first
   frame from 746 ms to 534 ms (§2). The comparison also found that the prototype's
   `WebGPURenderer` page lit some pieces with another piece's light (§2.3).
2. **Does a live piece disturb input or frames in Electron on the owner's Wayland session?** No. Over
   10 minutes, key-to-frame latency, frame stalls and the GPU process did not move beyond the noise of
   the same page without the piece (§3). **Verdict for Wayland Electron: allow.** By the owner's
   answer to Q3, Wayland Electron animates like everything else.
3. **What does software GL get?** No context or a software renderer string, in every case tried, so the
   policy can always choose static. With `--disable-gpu` (the e2e Chrome) and on Mesa's llvmpipe,
   Chrome 159 creates no WebGL2 context. SwiftShader always names itself (`SwiftShader driver`). A
   context lost through `WEBGL_lose_context` comes back by itself. **After a real GPU-process crash,
   three's own restore draws nothing**, and rebuilding the engine takes 129 ms (§4).

Everything ran outside the product, in a scratch folder under `/tmp`, deleted at the end. No product
code changed. The only files committed are this report and three contact sheets (about 125 KB) in
[chat-steps-s0/](chat-steps-s0/).

## 1. Machine and method

### 1.1 The machine

| | |
| --- | --- |
| CPU | Intel Core i7-9750H, 12 threads, 30 GB RAM |
| GPUs | Intel UHD Graphics 630 (CFL GT2, `8086:3e9b`), Mesa 26.2.4, and NVIDIA GTX 1650 Mobile (`10de:1f91`), driver 595.112 |
| Session | Ubuntu, GNOME Shell 50.1, Wayland, kernel 7.0.0-48 |
| Chrome | 159.0.8154.58, native Wayland (`--ozone-platform=wayland`) |
| Electron | 45.2.3 (Chromium 156.0.8078.80), native Wayland, the desktop app built from this branch |
| three.js | r188 (`three@0.188.0`), the prototype's version |

Every browser here drew on the **Intel** GPU: `ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL
GT2), OpenGL ES 3.2)`, `gl=egl-angle,angle=opengl`, render node `/dev/dri/renderD128`. The NVIDIA
GPU was never used. The owner's installed Claudio runs with the same switches
(`--ozone-platform=wayland --render-node-override=/dev/dri/renderD128`).

### 1.2 The port

`pieces.js` was ported line for line to TypeScript (`strict`, `noUncheckedIndexedAccess`, no `any`)
on `import … from 'three'`. Only three things changed:

- the renderer is `new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })`,
  with no `await init()`;
- the shadow map type is `PCFShadowMap`, not `PCFSoftShadowMap`. Both renderers of r188 print
  "PCFSoftShadowMap has been removed. Using PCFShadowMap instead", so the prototype already drew
  `PCFShadowMap` with `radius = 6`;
- the glow materials' `set` helper became a small object (`{ m, set }`) instead of a property added to
  a `MeshBasicMaterial`.

The TypeScript compiler passed the port with the repository's settings (`tsc --noEmit`, scratch
`tsconfig.json` with `strict` and `noUncheckedIndexedAccess`).

### 1.3 Commands

The scratch folder held a CDP driver (`cdp.mjs`, Node 24's `WebSocket`), the port, a harness page
served on `127.0.0.1:47391`, and the scripts below. The `Command` column of each table names the
script that produced it.

| Script | What it does |
| --- | --- |
| `render.mjs <label> <chrome flags>` | Loads each build three times in a fresh profile (first frame), renders the 15 pictures of plan §3.5 in both themes at 352 px, each in its own animation frame, and diffs them with `pixelmatch` (threshold 0.1) |
| `perf.mjs <label> <chrome flags>` | 300 frames of each kind live at the product's 136 px canvas, with and without a forced readback (`getImageData`) |
| `gputime.mjs <chrome flags>` | GPU time of each live piece's render through `EXT_disjoint_timer_query_webgl2`, 120 frames |
| `first.mjs <chrome flags>` | First frame with a cold profile, then twice with the same profile (warm shader cache), with and without `renderer.compileAsync` |
| `soak.mjs electron\|chrome` | The soak (§3) |
| `soft.mjs` | Software GL, context loss and a GPU-process crash (§4) |
| Vite build | `vite build` (Vite 8.3.8, the repository's) of a page whose button does `import('./entry-gl.ts')` or `import('./entry-gpu.js')`, one build each; gzip at level 6 |

The renderer runs used headless Chrome on the hardware GPU:
`--headless=new --enable-gpu --ignore-gpu-blocklist --use-angle=gl`. Without these flags headless
Chrome has no WebGL at all (§4).

## 2. WebGLRenderer against WebGPURenderer

### 2.1 Which backend the prototype really used

`WebGPURenderer` ran its **WebGL2 fallback** everywhere on this machine. `navigator.gpu` exists, but
`requestAdapter()` returns `null` in headless Chrome, in Chrome on the Wayland desktop and in
Electron 45 (a hidden window loaded from `file://`, a secure context). The UHD 630 is Gen 9.5, below
Chrome's Linux allowlist (Gen 12+), and Chrome does not pick the NVIDIA GPU. The comparison is
therefore "the node system on WebGL2" against "the classic renderer on WebGL2", which is also what
the owner saw when approving the prototype.

### 2.2 Pixel difference, per piece and state

Both builds drew every picture with each state in its own animation frame (the reason is §2.3).
"Pixels differing" is the share of the piece's covered pixels (alpha > 8 in either picture) that
`pixelmatch` flags at threshold 0.1. "Mean delta" is the mean absolute difference per RGBA channel
over those pixels, out of 255. Command: `render.mjs headless-gl`.

| Piece and state | Dark: pixels differing (%) | Dark: mean delta | Light: pixels differing (%) | Light: mean delta |
| --- | ---: | ---: | ---: | ---: |
| understand live | 0.61 | 1.77 | 0.58 | 1.53 |
| understand done | 1.96 | 3.54 | 0.30 | 0.89 |
| build live | 0.00 | 0.54 | 0.08 | 0.99 |
| build done | 0.43 | 0.89 | 0.10 | 0.36 |
| fix live | 0.07 | 0.60 | 0.05 | 0.95 |
| fix done | 0.12 | 0.38 | 0.00 | 0.27 |
| help live | 0.00 | 1.08 | 0.11 | 2.04 |
| help done | 0.00 | 2.07 | 0.00 | 1.10 |
| deliver live | 0.30 | 1.10 | 0.16 | 1.52 |
| deliver done | 0.60 | 0.63 | 0.12 | 0.30 |
| test live | 0.12 | 0.66 | 0.34 | 0.88 |
| test ok | 0.12 | 1.62 | 0.34 | 2.18 |
| test bad | 0.15 | 0.85 | 0.30 | 1.58 |
| wait live | 0.03 | 0.95 | 0.11 | 1.37 |
| wait done | 1.67 | 1.51 | 0.03 | 1.14 |

The largest differences are the dark `understand done`, whose top sheet's lines are a little brighter
in the WebGPU build, and the ring of `test ok`, a little whiter. Neither shows at 96 px. The contact
sheets hold both renderers' pictures of every state, WebGPU build on top and WebGL port below:

- [chat-steps-s0/renderers-dark.png](chat-steps-s0/renderers-dark.png)
- [chat-steps-s0/renderers-light.png](chat-steps-s0/renderers-light.png)

**There is no visible difference to raise with the owner.** The port keeps the approved look.

### 2.3 The prototype lit pieces with another piece's light

The first run drew all 30 pictures in one task, as the prototype's page draws every dirty piece in
one `requestAnimationFrame`. The WebGPU build then differed by up to **35 %** of a piece's pixels. Its
wait piece glowed blue instead of amber, and finished pieces kept the blue spill light. The sheet is
[chat-steps-s0/webgpu-same-frame-dark.png](chat-steps-s0/webgpu-same-frame-dark.png).

The cause is in three r188. A light's uniforms (`AnalyticLightNode`, `updateType = FRAME`) update
once per node frame. `NodeFrame.frameId` only advances in `WebGPURenderer`'s own animation loop
(`Animation.js`), not on `render()`. So every piece drawn after the first one in a frame keeps the
first piece's spill light: its colour, intensity and position. The classic `WebGLRenderer` uploads
light uniforms on every `render()` and draws each piece with its own light. Drawn in separate frames,
the two builds agree (§2.2).

This means the prototype page the owner approved showed some pieces with a borrowed light, depending
on which piece was drawn first in the frame. The port draws what the code says: amber doors for
`wait`, graphite finished pieces. That matches the owner's rule "light means work", and needs no
decision, but the owner should know why a finished piece in the product can look a little calmer than
the same piece did in the prototype.

### 2.4 Chunk size

`three` r188 plus the pieces, minified by the repository's Vite 8.3.8 as a lazy chunk:

| Build | Raw | gzip | Command |
| --- | ---: | ---: | --- |
| `three/webgpu` + `WebGPURenderer` (the prototype) | 868,980 B | **239.4 KB** | Vite build of `entry-gpu.js` |
| `three` + `WebGLRenderer` (the port) | 575,338 B | **143.7 KB** | Vite build of `entry-gl.ts` |
| Saving | 293,642 B | **95.7 KB** | |

The plan's "about 274 KB" for the prototype is the esbuild single-file bundle (274.1 KB gzip, the
port 147.6 KB). Vite's tree-shaking takes another 35 KB off the WebGPU build and 4 KB off the port.
The port is 47 KB under the plan's 190 KB budget.

### 2.5 First frame

From `import()` of the chunk to the first piece copied into its 2D canvas, in a fresh profile, three
runs each. "Import" is the chunk's evaluation, "init" the renderer, scene and PMREM environment, and
"first draw" the first `draw()`, which compiles the shaders. Command: `render.mjs headless-gl`.

| Build | Runs (ms) | Median | Import | Init | First draw |
| --- | --- | ---: | ---: | ---: | ---: |
| WebGPU build (WebGL2 fallback) | 746, 720, 771 | **746** | 79 | 211 | 466 |
| WebGL port | 515, 545, 534 | **534** | 35 | 172 | 327 |

With a warm GPU shader cache (the same profile, launched again: `first.mjs`) the port takes 269 and
288 ms, and the WebGPU build 467 and 437 ms. A cold cache in that script gave 612 and 828 ms.

**Both are a single long task.** The port's start shows as one long task of 594 ms cold and 250 to
266 ms warm (`PerformanceObserver('longtask')`). `renderer.compileAsync()` (parallel shader compile)
does not remove it. It moves about 60 to 200 ms into an awaited step, but `init` and the first draw
remain long tasks of 93 to 212 ms, because PMREM, geometry uploads and the shadow programs stay
synchronous. The plan's "engine ready ≤ 150 ms" does not hold on this machine. §6 gives the new
numbers.

### 2.6 Cost per frame

One live piece of each kind, 300 frames, at the product's 136 px canvas. Command: `perf.mjs headless`.

| Kind | Port: main thread p50 / p95 (ms) | WebGPU build: main thread p50 / p95 (ms) | Port: GPU time p50 / p95 (ms) |
| --- | --- | --- | --- |
| understand | 0.6 / 1.1 | 0.9 / 1.4 | 4.0 / 4.9 |
| build | 0.3 / 0.5 | 0.6 / 0.8 | 2.9 / 4.4 |
| fix | 0.4 / 0.6 | 0.6 / 0.8 | 2.7 / 3.2 |
| test | 0.4 / 0.6 | 0.7 / 0.9 | 2.8 / 4.8 |
| help | 0.6 / 0.7 | 0.8 / 0.9 | 1.9 / 2.1 |
| wait | 0.4 / 0.5 | 0.6 / 0.9 | 2.7 / 5.7 |
| deliver | 0.4 / 0.5 | 0.6 / 0.8 | 2.3 / 2.7 |

- **Main thread** is the `draw()` call: scene update, `render()` and the copy into the 2D canvas,
  which takes 0.1 ms. The port is under the plan's 2 ms on every kind. In the soak, at 30 fps for 10
  minutes, it was 0.4 ms p50, 0.7 ms p95 and 1.6 ms worst (§3).
- **GPU time** (`gputime.mjs`, timer query around `draw()`) is the real cost on the integrated GPU:
  about 3 ms a frame per piece. At the plan's ceiling of 4 live pieces at 30 fps, that is about
  360 ms of GPU time per second, a third of the UHD 630. One live piece, the usual case, is about
  9 %. This is why §6 now carries a GPU-time budget.
- With a forced readback (`getImageData` after each draw) a frame took 3.7 to 8.0 ms on the port and
  6.4 to 8.5 ms on the WebGPU build. The product never reads pixels back, so this is the GPU
  round trip, not a cost the page pays.

### 2.7 Verdict on the renderer

**`WebGLRenderer` (D3) is confirmed.** It keeps the look, saves 95.7 KB gzip, starts about 30 %
sooner, costs less per frame, and draws each piece with its own light. WebGPU is unavailable on this
machine in Chrome and Electron, so it could only have run its fallback.

## 3. The soak

### 3.1 What ran

- **Electron:** the desktop app built from this branch (`pnpm --filter @claudio/web build`,
  `--filter @claudio/api bundle`, `--filter @claudio/desktop build`), started with
  `electron apps/desktop --dev --no-sandbox --inspect=0 --remote-debugging-port=0`. Its environment
  was isolated: `HOME`, `XDG_CONFIG_HOME`, `CLAUDIO_WORKSPACE_DIR` and `CLAUDE_CONFIG_DIR` under the
  scratch folder, `PORT=47392` and `CLAUDIO_LAN=off`. The owner's Claudio, its data, `~/.claude` and
  ports 8787, 8791 and 8797 were never touched. The daemon ran as its own unit
  (`claudio-daemon-341580ebb6cc.service`).
- **Chrome:** Chrome 159 in its own profile, headed on the same Wayland session, on the same isolated
  server. The server was started directly (`node apps/api/dist/server.mjs` with the same environment),
  because the desktop daemon stops 135 s after its last window closes.
- **The page:** the app's New chat page (`/chats/new`) after skipping the setup wizard, with the real
  composer (the ProseMirror editor) focused. A fixed panel was injected beside it, standing in for
  the steps timeline:
  - one live piece of 68 px (136 px canvas) animated at 30 fps through the single offscreen
    `WebGLRenderer` context. It cycled through the seven kinds every 30 s;
  - a scroller of 300 finished pieces, each drawn once into its own 2D canvas.
- **The load,** driven over CDP:
  - a key every 120 to 180 ms into the composer (`Input.dispatchKeyEvent`): 40 characters typed, then
    erased one Backspace at a time, at the same pace;
  - a wheel scroll every 1.5 s, two of three over the pieces' scroller and one over the page;
  - a window focus switch every 30 s. In Electron the main process was reached through its inspector:
    a second `BrowserWindow` was focused, then the app's window, 3 s later. In Chrome a second window
    of 360 × 240 px was activated, then the soak page brought back to the front.
- **Two phases in one window:** 3 minutes with no live piece (the baseline), then 10 minutes with the
  live piece animating.

### 3.2 What was measured

- **Key to next frame.** From the `keydown` event's `timeStamp` to a `MessageChannel` message posted
  in the next `requestAnimationFrame`. That is the main-thread latency of a key until its frame is
  produced.
- **Event Timing.** `PerformanceObserver('event')` durations of `keydown` (≥ 16 ms, 8 ms
  granularity). This is the browser's own key-to-presented-frame latency, the basis of INP.
- **Frame stalls.** Gaps between consecutive `requestAnimationFrame` callbacks over 50, 100 and 250 ms,
  while the page was visible.
- **Long tasks,** engine draw time, `webglcontextlost` and `webglcontextrestored` events.
- **GPU-process restarts.** The GPU process's pid, sampled every 5 s from the process tree. In Electron
  also `app.on('child-process-gone')`.
- **CPU share** of each process type over each phase (`ps -o cputimes`).
- **CDP dispatch acknowledgement,** the time `Input.dispatchKeyEvent` took to return.

### 3.3 Electron on Wayland

Command: `BASE_S=180 LIVE_S=600 node soak.mjs electron`.

| | No live piece (3 min) | Live piece (10 min) |
| --- | ---: | ---: |
| Keys | 1,042 | 3,482 |
| Key to next frame, p50 / p95 / worst (ms) | 13.3 / 20.8 / 110.3 | 13.9 / 21.1 / 124.9 |
| Event Timing `keydown`, p50 / p95 / worst (ms) | 120 / 136 / 240 | 120 / 136 / 232 |
| Frames | 10,592 | 35,342 |
| Frame gap p50 / p95 / worst (ms) | 16.7 / 16.8 / 133.4 | 16.7 / 16.8 / 133.3 |
| Stalls > 50 ms (per minute) | 37 (12.3) | 131 (13.1) |
| Stalls > 100 ms (per minute) | 8 (2.7) | 33 (3.3) |
| Stalls > 250 ms | 0 | 0 |
| Long tasks | 0 | 0 |
| Live frames drawn | — | 17,746 (29.6 fps) |
| Engine draw, p50 / p95 / worst (ms) | — | 0.4 / 0.7 / 1.6 |
| Context losses | 0 | 0 |
| GPU process | one pid throughout | the same pid |
| `child-process-gone` | none | none |
| CPU: GPU process / renderer / browser (%) | 10.0 / 18.9 / 2.8 | 12.5 / 21.2 / 3.2 |
| CDP key acknowledgement p50 / p95 / worst (ms) | 2.7 / 3.8 / 27.7 | 2.6 / 3.9 / 28.1 |

With the piece, every row stays within the noise of the same page without it:

- key-to-frame latency rose 0.6 ms at p50 and 0.3 ms at p95;
- the worst key was 14.6 ms slower, over 3.3 times as many keys;
- stalls over 100 ms went from 2.7 to 3.3 a minute, with none over 250 ms in either phase;
- the live piece held 29.6 fps for 10 minutes;
- the GPU process used 2.5 points more of a core, and the renderer 2.3 points more.

Event Timing puts a key's presented frame at 120 ms p50 in both phases, against 13 to 14 ms for the
main thread's next frame. Chrome on the same desktop reports 104 to 120 ms (§3.4). That gap is the
Wayland presentation path of both browsers, not the piece. It may be worth a look on its own, outside
this plan.

### 3.4 Chrome on Wayland

Command: `BASE_S=180 LIVE_S=600 node soak.mjs chrome`.

| | No live piece (3 min) | Live piece (10 min) |
| --- | ---: | ---: |
| Keys | 1,043 | 3,448 |
| Key to next frame, p50 / p95 / worst (ms) | 14.8 / 23.9 / 145.9 | 14.8 / 22.3 / 137.0 |
| Event Timing `keydown`, p50 / p95 / worst (ms) | 104 / 128 / 224 | 120 / 136 / 232 |
| Frames | 10,523 | 35,333 |
| Frame gap p50 / p95 / worst (ms) | 16.7 / 16.8 / 150.1 | 16.7 / 16.8 / 150.2 |
| Stalls > 50 ms (per minute) | 50 (16.7) | 129 (12.9) |
| Stalls > 100 ms (per minute) | 15 (5.0) | 31 (3.1) |
| Stalls > 250 ms | 0 | 0 |
| Long tasks | 0 | 0 |
| Live frames drawn | — | 17,754 (29.6 fps) |
| Engine draw, p50 / p95 / worst (ms) | — | 0.4 / 0.7 / 1.9 |
| Context losses | 0 | 0 |
| GPU process | one pid throughout | the same pid |
| Input dispatches unanswered after 5 s | 0 | 0 |
| CPU: GPU process / renderer / browser (%) | 15.5 / 20.5 / 5.0 | 17.8 / 23.8 / 3.7 |
| CDP key acknowledgement p50 / p95 / worst (ms) | 2.8 / 4.1 / 28.0 | 2.8 / 4.4 / 32.6 |

The result is the same as Electron's. Stalls were rarer with the piece than without it, so they come
from the page and the desktop, not from the engine. Event Timing's p50 moved one 8 ms bucket, and its
p95 and worst moved by the same step.

### 3.5 What the soak did not cover

- **Input came through CDP, not the Wayland seat.** No injection tool exists on this GNOME session
  (`ydotool`, `wtype` and `xdotool` are absent, and GNOME has no virtual-keyboard protocol). CDP
  events enter at the browser process and follow the real path from there: renderer, compositor, GPU
  process and the Wayland surface. A GPU process or a compositor frame that blocks shows as a stall,
  a late key or an unanswered dispatch, and none of those appeared. What it cannot see is a stall
  inside the compositor's own input handling, before Chromium, so a person's typing on the owner's
  desktop is still the last check. The owner's look at the desktop app before the merge (plan §8.3)
  covers it.
- **Window switching was mostly refused by GNOME.** In Electron, `BrowserWindow.focus()` on the
  second window took focus once, in the baseline: one `blur` on the page, and 98 % of the 1 s
  samples focused. GNOME's focus-stealing prevention refused the 22 later requests, so the page kept
  focus for the whole live phase. In Chrome, `Target.activateTarget` never took focus from the page.
  The soak therefore switched windows once, not every 30 s.
- **A covered window gets no frames.** A first Chrome run opened the second window at full size, and
  it covered the soak window. GNOME then stopped sending that window frame callbacks:
  `requestAnimationFrame` ran 0 times in 3 s while `document.visibilityState` stayed `visible`. The
  live piece's loop stopped by itself, and CDP input waited for a frame that never came. That run was
  discarded, and the run above used a 360 × 240 second window. A still earlier Chrome run was
  discarded too: the desktop daemon had stopped 1.5 minutes into it (§3.1).
- **The NVIDIA GPU was not exercised.** Neither Chrome nor Electron used it.

## 4. Software GL, context loss and a GPU crash

### 4.1 Which configurations get a context

Each line is a fresh headless Chrome 159 (Electron 45 where named), with the WebGL2 renderer string
read through `WEBGL_debug_renderer_info` and matched against the terminal's `SOFTWARE_GL`
(`/swiftshader|llvmpipe|softpipe|virgl|software/i`). Command: `soft.mjs`, and a hidden-window Electron
probe for the Electron lines.

| Configuration | WebGL2 | Renderer string | Policy |
| --- | --- | --- | --- |
| Headless, no flags | none | — | static (no context) |
| Headless `--disable-gpu` (the e2e Chrome) | none | — | static (no context) |
| Headless `--use-angle=gl`, `LIBGL_ALWAYS_SOFTWARE=1` (Mesa llvmpipe) | none | — | static (no context) |
| Headless `--use-angle=swiftshader --enable-unsafe-swiftshader` | yes | `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)` | static (software) |
| Headless `--use-angle=swiftshader-webgl --enable-unsafe-swiftshader` (the plan's 3D-spec flags) | yes | the same | static (software) |
| Headless `--use-angle=swiftshader`, no `--enable-unsafe-swiftshader` | yes | the same | static (software) |
| Headless `--enable-gpu --ignore-gpu-blocklist --use-angle=gl` | yes | `ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL ES 3.2)` | 3D |
| Electron 45, no switches (Wayland) | yes | the Intel string above | 3D |
| Electron 45 `--disable-gpu` | none | — | static (no context) |
| Electron 45 `--use-angle=swiftshader --enable-unsafe-swiftshader` | yes | the SwiftShader string above | static (software) |

Software GL never reaches the 3D path. llvmpipe is refused by Chrome's own blocklist before the policy
sees it.

**On SwiftShader the engine runs, slowly.** This is what `chat-steps-3d.spec.mjs` will run on:

- the first frame takes 2.5 to 3.1 s, of which the first draw is 2.3 to 3.0 s;
- frames come every 66.7 ms (15 fps);
- a frame with its readback takes 72 to 80 ms p50.

### 4.2 Context loss and restore

**Simulated** with `WEBGL_lose_context`, on the hardware GPU (`soft.mjs`, `ctxTest()` in the
harness):

- `loseContext()` fired `webglcontextlost`, and three called `preventDefault` on it;
- a `draw()` during the loss threw nothing and copied a blank picture: 0 covered pixels, against
  36,889 before;
- `restoreContext()` fired `webglcontextrestored` 12 ms later;
- the first draw after it took 18 ms and gave back the same picture: the same 36,889 covered pixels,
  of which `pixelmatch` flags 320 (0.9 %).

**A real GPU-process crash**, in Electron 45 on Wayland: a hidden window drew a piece while a second
hidden window loaded `chrome://gpucrash`.

- `child-process-gone` reported `GPU`, `crashed`, 123 to 125 ms after the load in three runs, and a
  new GPU process came up under a new pid.
- The page saw `webglcontextlost`, then `webglcontextrestored` about 1,000 ms later. `draw()` threw
  nothing, and a WebGL2 context could still be created.
- **After the restore, three's renderer drew nothing usable.** The 2D copy stayed blank (0 covered
  pixels), even into a fresh canvas. `isContextLost()` was false, `getError()` 0, and the GL canvas's
  centre pixel was an opaque dark blue (15, 25, 39, 255): the renderer's state no longer matched the
  scene.
- **Rebuilding the engine fixed it:** a new `WebGLRenderer`, scene, materials and PMREM in 129 ms,
  and the same 36,889 covered pixels as before the crash.

In headless Chrome, `chrome://gpucrash` opened from CDP did not crash the GPU process (no loss event,
the same renderer).

So the plan's "one restore is tried" has to mean **rebuild**: dispose the old renderer and build a
new engine, not trust three's restore (§6).

## 5. Verdict on Wayland Electron

**Allow.** For 10 minutes at 30 fps on the owner's Wayland session, the live piece left input
latency, frame stalls and the GPU process as they were without it, in the Electron app and in Chrome.
In Electron, key-to-frame latency went from 13.3 to 13.9 ms at p50 and from 20.8 to 21.1 ms at p95.
There was no stall over 250 ms, no long task, no context loss and no GPU-process restart.

The wedged input the terminal saw under Wayland does not reproduce. The difference is the one plan
§5.2 (point 5) expected: the WebGL canvas is offscreen, never composited and never focused, and only
2D canvases reach the page. The limits of §3.5 remain: input entered through CDP, and windows were
switched once.

By the owner's answer to Q3, a failed soak would have shipped static pictures on Wayland Electron.
The soak did not fail, so Electron on Wayland follows the same policy as every other platform: 3D
when the GPU is hardware, static otherwise. The watchdog of plan §3.4 stays as the guard. The plan's
§3.6 row is corrected (§6).

## 6. Changes to the plan

Made in [plans/chat-3d-steps.md](../plans/chat-3d-steps.md), with a line in its Outcome:

- **Status:** S0 is done, and this report is linked.
- **Decisions D3, D7, D8:** D3 cites the measurements. D7 records that S0 allowed Wayland Electron. D8's
  chunk budget becomes 158 KB gzip.
- **§3.2, the renderer:**
  - reason 1 records that `requestAdapter()` is `null` here in Chrome 159 and Electron 45;
  - reason 2 has the measured first frames (534 against 746 ms cold, and about 280 against 450 ms
    warm) instead of the forum benchmark;
  - reason 3 has the measured chunks (143.7 against 239.4 KB gzip);
  - reason 4 says PCF shadows: `PCFSoftShadowMap` is gone from r188;
  - a fifth reason records the WebGPU build's per-frame light uniforms (§2.3);
  - the side-by-side found no visible difference.
- **§3.4, drawing:**
  - "one restore is tried" now means rebuilding the engine;
  - the watchdog's 250 ms single-render limit does not count the engine's start (init and the first
    draw), which takes 327 ms cold on this GPU and 2.3 to 3.0 s on SwiftShader;
  - a covered window on GNOME Wayland gets no frames, so the loop stops there without a
    `visibilitychange`.
- **§3.6, the policy:** the Wayland Electron row reads 3D. `sessionType` (T4) is no longer read by
  the policy, and stays so a regression can turn Wayland static in one line.
- **§5.2:** point 5 records the answer.
- **§6, the budgets:**
  - the engine chunk is 158 KB gzip (143.7 KB measured, plus 10 %);
  - engine ready is 300 ms with a warm shader cache and 600 ms cold, on this PC, as one long task, and
    the "no long task" row counts from after it;
  - a new row: GPU time per live piece of 4 ms p50 or less on this PC.
- **§2, the 3D spec:** it must expect a first frame of about 3 s and 15 fps on SwiftShader, and its
  `3d` override must keep the watchdog from turning the page static during the engine's start.
- **§7.3, the risks:** the Wayland row has S0's result. The software GL row records that Chrome 159
  gives llvmpipe no context. The `WebGPURenderer` row has the measured first frame.

## 7. What T2 and T3 must know

**T2 (tokens and references):**

- The approved look is kept by the port. Take the reference screenshots from the port, not from the
  prototype page. The prototype lit some pieces with a borrowed light (§2.3), so a reference taken
  from it would show the wait piece blue.
- Headless Chrome has no WebGL without `--enable-gpu --ignore-gpu-blocklist --use-angle=gl`. With
  them it draws on the Intel GPU here, which is what the static images and the references need.

**T3 (the engine):**

- Port from the scratch port's shape: `PCFShadowMap`, glow materials as `{ m, set }`, and no `any`.
  It passed `strict` with `noUncheckedIndexedAccess`.
- **Rebuild on restore.** On `webglcontextrestored`, dispose the old renderer (`dispose()`, then
  `forceContextLoss()`) and build a new engine. Show the static images while it runs. three's own
  restore drew nothing after a real GPU crash (§4.2).
- **The start is one long task.** `init` plus the first draw take about 250 ms warm and 500 ms cold
  on the UHD 630, and `compileAsync` does not split it. Run it in `requestIdleCallback`, as planned,
  and keep it out of the watchdog's 250 ms limit, which a cold first draw (327 ms) or SwiftShader
  (2.3 to 3 s) would trip. Under the `3d` override, the watchdog should not turn the page static
  during the start.
- **GPU time, not main-thread time, is the cost:** about 3 ms a frame per live piece on the UHD 630,
  against 0.4 ms on the main thread. The cap of 4 live pieces at 30 fps is a third of this GPU.
  Consider drawing the bar's pieces at a lower rate if the perf script shows the GPU busy.
- **Draw each piece with its own light.** `WebGLRenderer` does this. Never batch pieces through a
  renderer that updates uniforms per frame.
- **On a covered Wayland window `requestAnimationFrame` stops** while `visibilityState` stays
  `visible`. The 60 s hidden release will not fire there, and the loop simply idles. That is acceptable.
- Electron exposes the ozone platform without a switch (`app.commandLine.getSwitchValue('ozone-platform')`
  read `wayland` here). T4 can take it from there if it keeps `sessionType`.

**T7 (specs and perf):**

- `--use-angle=swiftshader-webgl --enable-unsafe-swiftshader` works in Chrome 159, and plain
  `--use-angle=swiftshader` does too.
- Expect about 3 s to the first frame, and 15 fps.

## Related

[[plans/chat-3d-steps.md]] · [[plans/terminal.md]] · [[terminal.md]] ·
[[reports/desktop-reopen-garbled.md]] · [[design-system.md]]
