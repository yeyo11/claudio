---
created_at: 2026-12-17T23:30:00Z
updated_at: 2026-12-20T12:00:00Z
tags:
    - report
    - mesh
    - iroh
    - forwarding
    - performance
---
# Forwarding between my devices: what it costs

Phase 2 of the [people, machines and shared projects plan](../plans/people-projects-mesh.md) (§7.5)
built forwarding between a person's devices into `claudio-mesh`. The design is in
[mesh-daemon.md](../mesh-daemon.md#forwarding-between-my-devices). This report gives what it measured
on 2026-12-17, and what it did not measure.

## How it was measured

- **Where.** PC-Yeyo (16 threads, load average 4.6–5.7 from other agents), two daemons on loopback
  with relays off: the debug build of `cargo test`, not the `dist` profile that ships.
- **What.** `crates/claudio-mesh/tests/forward.rs`, `cargo test --test forward -- --nocapture
  --test-threads=1`, three runs. Each core is played by the test over its daemon's socket, the way
  `packages/core/src/mesh/forward.ts` does it.
- **The baseline.** The same 18-byte page asked of a local HTTP/1.1 server on loopback, over one
  kept-alive TCP connection. That is the network hop of a direct request; it leaves out the work a
  Node core does for a page, which a forwarded request pays on the target too.
- **What is in a forwarded page.** A new Unix connection to the entry daemon, `forward.open`, one QUIC
  stream on the kept forwarding connection, the target daemon's checks, a Unix connection the target
  core opens for `forward.accept`, and the answer's way back.

## Results

| What | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- |
| Direct local HTTP page, p50 / p90 (300 requests) | 0.011 / 0.012 ms | 0.011 / 0.015 ms | 0.014 / 0.015 ms |
| **Forwarded page, p50 / p90** (300 requests) | **0.397 / 0.504 ms** | **0.414 / 0.470 ms** | **0.475 / 0.907 ms** |
| First forwarded page, dialling the forwarding connection | 3.67 ms | 3.67 ms | 3.77 ms |
| 8 MiB up and echoed back | 52.7 ms | 29.5 ms | 36.5 ms |
| Event stream, open to first event | 0.65 ms | 0.66 ms | 1.25 ms |
| WebSocket echo, p50 (100 messages) | 0.072 ms | 0.071 ms | 0.071 ms |
| `device-offline` answered while the target is off | 0.31 ms | 0.19 ms | 0.13 ms |
| A forwarded stream ended after its target was `SIGKILL`ed | 3,515 ms | 3,488 ms | 3,514 ms |
| A restarted target answering a forwarded page, from its restart | 31.0 ms | 30.1 ms | 30.9 ms |
| A revoked device's forwarded stream ended, from the revocation | 8.3 ms | 6.0 ms | 6.5 ms |
| A capacity report seen on the other device | 1,004 ms | 997 ms | 997 ms |

- **Forwarding adds about 0.4 ms at the median** on one machine, against a direct kept-alive
  request. Spike S1b measured +0.35 to +0.49 ms across the LAN with its release build
  ([mesh-s1b.md](mesh-s1b.md#forwarded-requests-added-latency)), so the cost is the two daemons' hops,
  not the network.
- **The first request pays the forwarding connection's handshake and admission**, about 3.7 ms;
  every later one reuses it.
- **8 MiB both ways in 30–53 ms** is 300–560 MiB/s through four relays (core to daemon, daemon to
  daemon, and back). Frames are up to 1 MiB, 16 of them queued per direction, and QUIC's windows are
  iroh's defaults; S1b's burst slowdown came from 32-chunk channels of small frames.
- **A target that is off is answered at once** (0.13–0.31 ms) and never waited on. A killed target
  ends its streams when the heartbeat gives it up (3 s without a frame, checked every second), and a
  graceful stop ends them in milliseconds.
- **The WebSocket echo** is a QUIC round trip and two Unix socket writes each way, 0.07 ms.
- **Capacity** rides the next heartbeat, so it reaches the other devices within a second.

## What was not measured

- **The core's own path.** `packages/core/test/mesh-forward-daemon.test.ts` measures a forwarded
  page through `ForwardClient` and `ForwardServer` against a direct Node HTTP request. It could not
  run in this session: Sluice's core test gates failed before any test, because tsx's IPC pipe path
  under the session's long `TMPDIR` is too long for a Unix socket (`listen EINVAL`). Its numbers belong
  here once it has run.
- **A LAN, a relay and two networks.** Only loopback here; S1b measured the LAN with its prototype.
  The relay path is still unmeasured.
- **The release build.** These are debug builds; S1b's release build was a little faster per hop.
- **A Node core on both ends**, with Fastify's own routing and authorisation in the path: the routes
  that mount `ForwardServer` are not built yet.

## Related

[[mesh-daemon.md]] · [[reports/mesh-s1b.md]] · [[plans/people-projects-mesh.md]] · [[decisions/remove-servers.md]]
