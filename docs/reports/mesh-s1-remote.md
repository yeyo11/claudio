---
created_at: 2026-12-19T09:50:00Z
updated_at: 2026-12-19T09:50:00Z
tags:
    - report
    - spike
    - mesh
    - iroh
    - relay
    - rust
---
# Mesh spike S1/S1b off the LAN: PC-Yeyo and PC-Rati through n0's public relays

The part of spikes S1 and S1b of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md)
(§7.1, §7.5, §7.6c, §10) that the LAN runs left open: two devices that cannot reach each other
directly and talk through **n0's public relays**. It also covers what happens when a direct path
appears, and a restart on either side.

The runs used the daemon as built on `alpha/people-mesh` at `50143b4fe`, not a prototype. That is
`crates/claudio-mesh` ([mesh-daemon.md](../mesh-daemon.md)), iroh 1.7.0, built with `--profile dist`
on each machine. They ran on 2026-12-19 between 10:00 and 10:15 CET.

**Every number below was measured.** S2's remote runs against GitHub and GitLab were going on PC-Yeyo
during part of this, so the host was not idle. The scripts and raw JSON are outside the repository,
in `~/spikes/claudio-mesh-remote/`: `bin/s1.py`, `bin/s1load.py`, `bin/agent.py`, `bin/meshlib.py`
and `results/s1-*.json`.

## Setup

- **Machines.** PC-Yeyo (192.168.0.30) and PC-Rati (192.168.0.28), as in
  [mesh-s1-lan.md](mesh-s1-lan.md#setup). They sit behind the same home router.
- **PC-Rati** was reached only through the `rati` helper. `rati sh 'python3 …/agent.py'` ran a small
  agent there, which started PC-Rati's daemon and played its core over the daemon's socket, driven
  over the helper's stdin and stdout. The crate was copied there with `rsync` and built with cargo.
  No Claudio token was read or moved, because the target core is the agent's own fake core.
- **Off the LAN without touching the network.** Each daemon bound only loopback: `--bind
  127.0.0.1:47301` on PC-Yeyo and `--bind 127.0.0.1:47302` on PC-Rati, with `--relay n0`.
  - Each machine's direct address is then a loopback address that the other machine cannot reach.
    The two ports differ, so a dial to the other's address finds nothing on the dialler's own
    loopback.
  - The relay connection is the endpoint's own TCP/WebSocket connection to the relay. It is the only
    path between the two machines, as for two devices on different networks behind NATs that defeat
    hole punching.
  - `ss` showed each daemon with one TCP connection to `91.99.237.97:443` (n0's `euc1-1` relay) and
    nothing else on the network.
- **Upgrade run.** Both daemons were then restarted on their LAN addresses (`192.168.0.30:47303`,
  `192.168.0.28:47304`). The other device was still known only by its old loopback address and its
  relay, so the first connection went through the relay. iroh could then find the direct path through
  its own address exchange. This measures iroh's upgrade on one LAN, **not** hole punching across two
  real NATs.
- **The target core** was a fake core on PC-Rati, serving forwarded requests through `forward.serve`
  and `forward.accept` with the frames that `packages/core/src/mesh/forward.ts` uses:
  - `/api/meta`, 27 B;
  - `/api/page?kb=40` and `?kb=200`, HTML;
  - `/api/events?n=1000`, a burst of 1,000 SSE events;
  - `/api/blob?mb=N`, random bytes;
  - `/api/echo`, which returns a POST body.

  PC-Yeyo's side opened each request with `forward.open`, as the entry core does.
- **Rules held.**
  - Only the spike's processes ran, on ports 47301–47304 for S1 and 47305–47310 for S2's local
    daemons.
  - No firewall, route, DNS or VPN setting was touched on either machine.
  - Before anything started, each machine got a `systemd-run --user --on-active=2h` timer
    (`mesh-remote-autostop`). It ran `bin/autostop.sh`, which kills only command lines starting with
    `~/spikes/claudio-mesh-remote/bin/claudio-mesh-remote` or `python3
    ~/spikes/claudio-mesh-remote/bin/`.
  - At the end both timers were stopped. `pgrep` found no spike process on either machine, `ss`
    found nothing on 47300–47320, and `systemctl --user` listed no `mesh-remote` unit or timer.
  - PC-Rati's build directory (723 MB) was removed.

## Results

### Relay set-up and enrolment over the relay

| What | Time |
| --- | --- |
| First start until the daemon reports a home relay (`identity.status.relay`) | **3.0 s** (3,004 and 3,032 ms in two runs) |
| Home relay chosen by both machines | `https://euc1-1.relay.n0.iroh.link./` |
| `devices.enrolStart` on PC-Rati: dial PC-Yeyo through the relay and send the request | 221–227 ms |
| Approval on PC-Yeyo → `enrol.completed` on PC-Rati | 50–55 ms |
| Approval → PC-Rati online on PC-Yeyo | 177–195 ms |
| `presence.ping` round trip over the relay (50 pings) | median **73.1 ms**, p95 80.2, max 86.8 |

- The enrolment request carried no address (`address: null`), as
  [mesh-daemon.md](../mesh-daemon.md#enrolment-over-iroh) says for a relay. Its rate limits then
  count by endpoint id.
- Both machines are in Spain, and the relay is in Germany. Each round trip crosses the relay twice.

### Forwarding a page over the relay

Each request was run on its own, PC-Yeyo → PC-Rati. Times are from `forward.open` to the head and to
`END`:

| Request | n | Head, median (p95) | Whole answer, median (p95) |
| --- | --- | --- | --- |
| First `/api/meta` (dials the forward connection) | 1 | — | 237 ms |
| `/api/meta`, 27 B | 50 | 74.4 (77.4) ms | 74.5 (77.6) ms |
| 40 KiB page | 50 | 75.3 (100.1) ms | **300.6 (400.9) ms** |
| 200 KiB page | 12 | 75.2 (99.0) ms | **1,699.6 (1,702.0) ms** |
| 1,000 SSE events, 24 KiB, as a burst | 5 | 80.7 ms | 293.8 ms |

On the direct path, after the upgrade, the same requests took:

| Request | Head, median | Whole answer, median (p95) |
| --- | --- | --- |
| First `/api/meta` | — | 5.5 ms |
| `/api/meta` | 0.67 ms | 0.70 (0.86) ms |
| 40 KiB page | 0.67 ms | 1.20 (1.30) ms |
| 200 KiB page | 0.85 ms | 2.93 (3.13) ms |
| 1,000 SSE events | 0.72 ms | 3.99 ms |

- **One round trip costs 74 ms on the relay**, against 0.7 ms on the LAN, and a page then pays for
  its bytes at the relay's rate.

### Throughput: the public relay's limit

| Transfer | Over n0's relay | Direct, same LAN |
| --- | --- | --- |
| Download 1 MiB | 0.12 MiB/s (8.6 s), or the session dropped | 64–76 MiB/s |
| Download 2, 4, 8 and 16 MiB | **0.117–0.12 MiB/s** when it finished; 16 MiB took 135 s | 85–105 MiB/s (16 MiB in 152–155 ms) |
| 1 MiB uploaded then echoed back | 0.058 MiB/s each way (2 MiB in 17.2 s) | 71–90 MiB/s both ways (4 MiB) |

- **About 120 KiB/s, or 1 Mbit/s, shared by both directions.**
  - That is 35 times below this connection's measured uplink: S2 pushed 60 MiB to GitHub at 4 MiB/s.
  - The rate is the same for every size, so it is a rate limit, not congestion.
- n0's documentation confirms the cause:
  - public relays are "rate-limited to prevent abuse", with "no SLA or uptime guarantee", and are
    "suitable for development and hobby use only"
    ([docs.iroh.computer, public relays](https://docs.iroh.computer/iroh-services/relays/public.md));
  - for production, n0 offers paid *Shared Relays* with "a 5 MB/s rate limit"
    ([shared relays](https://docs.iroh.computer/iroh-services/relays/shared.md)), or a dedicated or
    self-hosted `iroh-relay`;
  - the open-source relay server sets no per-client limit by default (`Limits::client_rx` is `None`).

### A transfer over the relay takes presence down

With the daemon's defaults (a heartbeat every 1 s, offline after 3 s, QUIC idle timeout 3.5 s), a
forwarded download of 1 MiB or more over the relay usually killed the session:

- **1 MiB**: 2 of 3 attempts failed. One answer broke off (`forward-failed: connection lost`), and
  PC-Rati went offline with `heartbeat lost: nothing for 3816 ms`.
- **2, 4, 8 and 16 MiB**: 9 of 12 attempts failed, through the same break, then `device-offline`
  until the session came back. The three that finished (2, 8 and 16 MiB) are in the table above.
- **The cause is queueing behind the transfer.** The heartbeat runs on the device connection, a
  different QUIC connection from the forward. The relay carries both over the same rate-limited
  client stream, so the heartbeat waits behind the data.
  - The run was repeated with `--offline-ms 30000` (`bin/s1load.py`), with `presence.ping` every
    250 ms during the transfer.
  - Every transfer completed then: 2 MiB in 17.1 s, 4 MiB in 33.8 s, 1 MiB echoed in 17.2 s.
  - The pings grew as the transfer filled the queue:

    | Transfer | Ping during the transfer (ms) |
    | --- | --- |
    | 2 MiB download | 83, 151, 749, 1,649, 3,550, **7,349** |
    | 4 MiB download | 73, 525, 6,552, 8,847, **8,947**, 7,551 |
    | 1 MiB echoed | 73, 73, 254, 1,055, 2,245, 3,649, **6,051** |

### Upgrade to a direct path

After the restart on the LAN addresses:

- **PC-Rati was online on PC-Yeyo 295 ms after its identity was loaded**, through the relay. The
  first ping took 56.5 ms.
- **The second ping, 158 ms after the session came up, took 0.78 ms**: the path was direct.
- Over the next 30 s the median was 0.53 ms (max 3.4 ms), and the presence list carried PC-Rati's
  LAN address `192.168.0.28:47304`.
- The relay's TCP connection stayed open beside the direct path, as iroh keeps it.

### Recovery when one side restarts

These are PC-Yeyo's events, on PC-Yeyo's clock. "Back" runs from the restart command to
`presence.online`. "First forward" is the first `/api/meta` that succeeded after that, with the fake
core serving again.

| Over the relay (3 runs each) | Offline seen | Back | First forward |
| --- | --- | --- | --- |
| PC-Rati stopped gracefully, then started | 48–109 ms (`closed by peer: 0`) | 287–296 ms | 231–257 ms |
| PC-Rati killed (`SIGKILL`), then started | **3,360–3,762 ms** (`heartbeat lost`) | 283–304 ms | 250–282 ms |
| PC-Yeyo (the entry) restarted | — | **1,421–2,355 ms** | — |

| Direct (3 runs each) | Offline seen | Back | First forward |
| --- | --- | --- | --- |
| PC-Rati stopped gracefully, then started | 12–15 ms | 41–44 ms | 12–18 ms |
| PC-Rati killed, then started | 3,022–3,993 ms (`heartbeat lost` or `timed out`) | 43–46 ms | 6–17 ms |
| PC-Yeyo restarted | — | 120–144 ms, once 2,112 ms | — |

- Over the relay, a restarted entry daemon is back in 1.4–2.4 s, against about 0.3 s when the other
  side restarts. That is the time the restarted daemon needs to reach its home relay: 3.0 s on a
  cold start, as above.
- A killed device is seen in 3.4–3.8 s over the relay, the same as on the LAN. The heartbeat
  settings of §7.6c hold on a relay path when it is idle.

### Memory

After the relay suite, resident memory was 16.9 MiB for PC-Yeyo's daemon and 21.3 MiB for
PC-Rati's.

## What was proved

- **Two devices with no direct path work through n0's public relays**, with no change to the
  daemon:
  - enrolment by code: the request in about 220 ms, online 180–195 ms after the approval;
  - presence and its heartbeat;
  - forwarded requests and event streams;
  - recovery from a graceful stop, a kill and a restart on either side.
- **A small request over the relay costs one round trip, 74 ms** (n0's `euc1` relay from Spain).
  Restarts recover in about 0.3 s, and the entry's own restart in 1.4–2.4 s.
- **When a direct path exists, iroh takes it within 160 ms** of the connection coming up. Forwarding
  is then as fast as on the LAN runs: 0.7 ms for a small request, 85–105 MiB/s for a large one.

## What failed or surprised

- **n0's public relays carry about 120 KiB/s per device pair, both directions together.** A 40 KiB
  page takes 0.3 s, a 200 KiB page 1.7 s, and 16 MiB more than two minutes. The documentation says
  these relays are for development.
- **A transfer of 1 MiB or more over the relay starves the heartbeat.** Control frames waited up to
  9 s behind it, so the daemon closed the session after 3 s, which also cut the transfer. With a
  30 s offline window the transfer finished, and presence answered seconds late.
- **The first start waits about 3 s for a home relay**, and a restarted entry daemon 1.4–2.4 s.
  Devices on the same LAN do not wait for it.
- **Not measured:**
  - hole punching between two real networks: no second network was available without a network
    change;
  - IPv6: neither machine has a global IPv6 address, only Tailscale's ULA, which a loopback bind
    excludes;
  - more than two devices;
  - the owner's real core, credential and terminal socket.

## What the plan should change

1. **§7.1, §12 answer 1: n0's public relays are not the production path.** They are a fallback for
   presence, enrolment and op sync, which are small. They are not for forwarding pages or files.
   The owner chooses between two options; the daemon's `--relay <url,…>` already takes either:
   - a self-hosted `iroh-relay` on a server of the owner's, with no per-client limit by default;
   - n0's paid Shared Relays, at 5 MB/s.
2. **§7.6c presence: a relay path needs its own liveness rule.** Any frame received on any
   connection of the device counts as a sign of life. The offline window on a relay path is longer
   than 3 s. The numbers suggest 15 s or more, while a transfer runs.
3. **§7.5 forwarding: pace forwarded bodies on a relay path.**
   - Keep the forward's share of the path below the measured rate, so that control frames still pass.
   - Tell the person that the device is reached "through a relay, slow" before a large answer.
   - A body over a few MiB on a relay path is refused or deferred, rather than sent for minutes.
4. **§10 S1/S1b: what remains** is hole punching across two real networks, IPv6, and more than two
   devices. The same daemon should be run against a self-hosted relay once one exists.

## Related

[[plans/people-projects-mesh.md]] · [[reports/mesh-s1-lan.md]] · [[reports/mesh-s1b.md]] ·
[[reports/mesh-s1c.md]] · [[mesh-daemon.md]] · [[reports/mesh-s2-remote.md]]
