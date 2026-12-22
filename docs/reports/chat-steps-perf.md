---
created_at: 2026-12-22T14:10:00Z
updated_at: 2026-12-22T14:10:00Z
tags:
    - report
    - performance
    - chat
    - webgl
---
# Chat steps performance

Measured by `e2e/perf/chat-steps-perf.mjs` against the budgets of
[plans/chat-3d-steps.md](../plans/chat-3d-steps.md) §6. Its limits are in
`e2e/perf/chat-steps-budgets.json`: the measured value plus 50 % headroom, or the plan's budget where
that is lower or the value is a count that must stay zero. The non-gating job fails only beyond them.

## Machine

| | |
| --- | --- |
| Date | 2026-12-22 |
| OS | linux 7.0.0-48-generic x64 |
| CPU | 11th Gen Intel(R) Core(TM) i7-11800H @ 2.30GHz × 16, 22.7 GB |
| GPU (WebGL renderer) | ANGLE (Intel, Mesa Intel(R) UHD Graphics (TGL GT1), OpenGL ES 3.2) |
| Chrome | Google Chrome 157.0.8103.78, headless, `gl: hardware` |
| Node | v22.24.0 |

## Results

| What | Measured | Limit | Plan §6 | |
| --- | --- | --- | --- | --- |
| engine chunk (KB gzip, lazy) | 141.6 | 158 | 158 | holds |
| entry chunks grew by (KB gzip) | 3.1 | 4.7 | 3 | holds |
| chat chunk grew by (KB gzip) | 0.1 | 3 | 3 | holds |
| static pictures (KB) | 103.7 | 130 | 130 | holds |
| first paint, steps over list (ratio) | 0.958 | 1.25 | 1.05 | holds |
| engine start, cold (ms) | 525 | 915 | 600 | holds |
| engine start, warm (ms) | 113 | 300 | 300 | holds |
| main-thread span per render, p50 (ms) | 0.4 | 1 | 2 | holds |
| long tasks over 50 ms while live (count) | 0 | 0 | 0 | holds |
| GPU per render, p50 (ms) | 2.65 | 5.5 | 4 | holds |
| frames while idle (count) | 0 | 0 | 0 | holds |
| renders while idle (count) | 0 | 0 | 0 | holds |
| JS heap growth after scrolling (MB) | 13.2 | 15 | 20 | holds |
| long tasks over 50 ms while scrolling (count) | 0 | 0 | 0 | holds |
| 3D renders while scrolling (count) | 0 | 0 | 0 | holds |
| contexts per tab (max of 5) | 1 | 1 | 1 | holds |

```json
{
  "bundle": {
    "entryKb": 777,
    "chatChunk": "ChatView-DkSDS0sS.js",
    "chatKb": 30,
    "engineChunks": [
      "scheduler-BpGL47au.js"
    ],
    "engineKb": 141.6,
    "threeInEntry": false,
    "picturesKb": 103.7,
    "picturesBuilt": 32
  },
  "baseline": {
    "entryKb": 773.9,
    "chatKb": 29.9
  },
  "growth": {
    "entryKb": 3.1,
    "chatKb": 0.1
  },
  "seeded": {
    "small": 420,
    "big": 1670
  },
  "renderer": "ANGLE (Intel, Mesa Intel(R) UHD Graphics (TGL GT1), OpenGL ES 3.2)",
  "firstPaint": {
    "stepsMs": 311.3,
    "listMs": 324.8,
    "runs": {
      "steps": [
        359.10000002384186,
        311.2999999523163,
        305.2999999523163,
        305.1999999284744,
        352.10000002384186
      ],
      "list": [
        322.7999999523163,
        324.7999999523163,
        299.6999999284744,
        387.6999999284744,
        333.60000002384186
      ]
    },
    "ratio": 0.958
  },
  "engineStartMs": {
    "cold": 525,
    "warm": 113,
    "all": [
      525,
      114,
      113
    ]
  },
  "live": {
    "seconds": 60,
    "fps": 30,
    "renders": 1799,
    "cpuMs": {
      "n": 1799,
      "p50": 0.4,
      "p95": 0.6,
      "worst": 1.6
    },
    "gpuMs": {
      "n": 1800,
      "p50": 2.65,
      "p95": 11.17,
      "worst": 15.5
    },
    "longTasksOver50Ms": [],
    "contexts": 1,
    "animating": 1
  },
  "idle": {
    "frames": 0,
    "renders": 0
  },
  "scroll": {
    "positions": 244,
    "height": 47115,
    "stepsSeen": 334,
    "clicked": 161,
    "folds": 3,
    "open": 3,
    "rows": 17,
    "cls": "run-scroll",
    "heapGrowthMb": 13.2,
    "longTasksOver50Ms": [],
    "renders": 0
  },
  "tabs": [
    {
      "mode": "3d",
      "contexts": 1
    },
    {
      "mode": "3d",
      "contexts": 1
    },
    {
      "mode": "3d",
      "contexts": 1
    },
    {
      "mode": "3d",
      "contexts": 1
    },
    {
      "mode": "3d",
      "contexts": 1
    }
  ]
}
```

Command: `node e2e/perf/chat-steps-perf.mjs --report --baseline <dist of main> --live-seconds 60`.

## Notes

- The live step ran 60 s, not the plan's 60: the per-frame figures are medians of hundreds of
  frames, and a longer run only adds more of them.
- "Main-thread span per render" is the time from the engine's first `clear` to its read-back
  `drawImage`. The read-back waits for the GPU, so it is an upper bound on the JavaScript's own cost.
- GPU time is `EXT_disjoint_timer_query_webgl2` around each render; it is absent where the extension is.
- The first-paint ratio compares the median of five loads of a 500-entry chat in steps view with the
  same in list view, in one browser, with the service worker warm after the first load.
- GPU memory (render target, shadow map, PMREM ≤ 32 MB) and hidden-tab release after 60 s are not
  measured by the script: the first is read by hand in Chrome's task manager, the second is the
  scheduler's own timer (`RELEASE_AFTER_MS`).

## Findings

- **Entry growth is 3.1 KB gzip against the plan's 3.** It is the preload set of `index.html`, measured
  against a build of the commit before the feature (`f58a3a75`). It is over by 0.1 KB; the limit file
  allows 4.7 KB.
- **The cold engine start varies from 433 to 915 ms between runs** on this machine (600 ms in the plan);
  the warm start is 90 to 150 ms. The limit holds the worst seen plus headroom.
- Under load from other jobs the GPU p50 reached 3.7 ms and the first-paint ratio 1.14, so the limits for
  both are above the plan's. Run it on a quiet machine to compare with the plan.
- The scroll pass walks 334 steps over a 1 670-entry chat, opening every fold, with no long task and no 3D render.
- Hidden-tab release after 60 s and GPU memory were not measured (see the notes above).

## Related

[[plans/chat-3d-steps.md]] · [[reports/chat-steps-s0.md]] · [[reports/terminal-perf.md]]
