---
created_at: 2026-12-18T20:00:00Z
updated_at: 2026-12-25T18:00:00Z
tags:
    - mesh
    - orchestration
    - placement
    - git
    - feature
---
# Placing orchestration tasks on my devices

Plan §7.5 of [people, machines and shared projects](plans/people-projects-mesh.md), "Resources",
phase 2: a graph started on one of the person's devices may run a task on another of them, through
that device's core over the [device gateway](mesh-devices.md), never a raw port. The branch travels
through the project's own git remote. This page is the core, the API and the screens the owner chose
in the mesh design round (decisions 5.1–5.6, [below](#the-screens)).

## Off by default

`GET /me/placement` and `PUT /me/placement` read and change `placement.json` in the data directory,
`{ enabled }`, false by default. The one setting covers both sides: a device with it on places tasks
on the person's other devices and takes theirs; a device with it off does neither.

With it off, and no task of the graph pinned, the orchestrator asks nothing and runs every task here
exactly as before: `placeElsewhere` returns at once and the old path is the only one taken. A task
pinned to another device fails with `pinned to <device>: placement is off on this device…`.

`/me/placement` is under `/me`, so another device's forwarded request can neither read nor change
it (`403 forward.device-forbidden`, [mesh-devices.md](mesh-devices.md#the-gateway-target-side)).

Turning the setting off on a target refuses new tasks and probes (`409 placement.off`) at once. A
task it already runs goes on to its end: its status, its delivery and its stop still answer.

**Only the person places.** A graph launched by a chat's token, or by another device through the
gateway (`POST /orchestrations`, a relaunch or a template's launch), is marked `noPlacement`: no task
of it is placed automatically, and one that pins a `device` is refused (`403 placement.not-allowed`).
A graph another device placed here (`placedFrom`) is never placed again either, so a task moves one
hop at most.

**Per graph** (decision 5.1 C). `OrchestrationSpec.placement` is the launch form's switch: `here`
runs every unpinned task of the graph on this device whatever the setting; `devices` places them even
with the setting off here (`PlaceQuery.wanted`). Absent, the setting decides, as before. A pinned task
goes to its device either way. The choice is kept on the orchestration (`Orchestration.placement`), so
a relaunch, a template and a resume keep it; any other value is `400`. The setting stays what decides
whether this device *takes* other devices' tasks.

## Capacity

`MeshHost` runs `CapacityReporter` (`packages/core/src/mesh/capacity.ts`) while the daemon runs and
this device is enrolled. Every 5 s it sends `capacity.report` with the machine's CPUs, one-minute
load, memory, and the core's run slots (`maxConcurrentRuns`) and live chats. The daemon carries the
reading to the person's other devices with its heartbeat, and `presence.list` shows each one's latest
as `capacity` ([mesh-daemon.md](mesh-daemon.md#capacity)).

**What the daemon does not carry.** `capacity.report` has no field for which projects a device holds
a clone of, or whether its placement setting is on, and no other method or event says it. The crate
was not changed: the entry device asks those two things of the few devices worth asking, through the
gateway, with `GET /placement/probe?remote=<origin>`. The probe also answers a fresh capacity, which
replaces the heartbeat's for that decision. Should the daemon one day carry a project list, the probe
becomes a cache.

## The policy

`choosePlacement` (`packages/core/src/placement/policy.ts`) is a pure function of the candidates,
each with its presence, API fit, whether it serves, its capacity, whether it holds a clone and
whether it accepts tasks.

- **Headroom** is a score from 0 to 1: half the share of free run slots, three tenths the CPU
  headroom (`1 - load1 / cpus`), a fifth the available memory.
- **This device** is always a candidate and the fallback. It gets 0.15 on top of its headroom
  (`SELF_PREFERENCE`): moving a task costs a push, a fetch and a worktree on the other side.
- **Another device** is a candidate only when it is on, in the API range, serving forwarded requests,
  holds a clone of the project (a device without one is never a candidate), accepts tasks, has at
  least one free slot and 512 MiB of available memory. The best of them wins only when its headroom
  beats this device's score; ties go to the lower device id.
- **Who is asked.** `worthAsking` picks, before any request, the devices that could beat this one
  (or whose capacity was not reported yet), best first, at most three (`MAX_PROBES`). An idle entry
  asks nobody.
- **Public projects.** A project whose `origin` anyone can read without signing in is never placed
  unpinned: the base and the result are pushed there (below). Whether it is public is one anonymous
  `git ls-remote` over https with no credential helper, remembered for an hour; a local path, a
  `file:` URL or any failure reads as not public. A pin is the person's explicit choice and still
  places it.
- **Pinned.** A task's `device` (a new optional field of `OrchestrationTaskSpec`, the device's id or
  its name) goes to that device whatever its room: a full device takes it and it waits there for a
  place, as it would here. A pin that names this device runs here. A pin that cannot run there fails
  the task with the reason: `unknown-device`, `ambiguous-device` (two devices share the name: pin the
  id), `device-offline`, `version-mismatch`, `not-serving`, `not-accepting`, `no-clone`,
  `unreachable` (no answer to the probe), `no-remote` (the checkout has no `origin`),
  `mesh-unavailable`, `merge-pending` (merging its dependencies left conflicts, which a worker here
  resolves first) or `placement-off`. A pin needs the graph engine with a worktree per task and no
  `cwd` of its own; `create` refuses anything else.

Placement never touches a workflow graph, a graph without worktrees, a task with its own `cwd`, or
the built-in browser-specs task.

**The candidates, recorded.** A task placed on another device keeps, beside its one-line `reason`,
the devices the policy weighed (`OrchestrationTaskPlacement.candidates`, from `weighCandidates`):
the chosen one first, then this device, then the others by room, each with its room (`score`, 0 to 1,
null without a reading) and why it lost, as a code and a line. The codes are the pin's reasons a
device can have (`device-offline`, `version-mismatch`, `not-serving`, `unreachable`, `not-accepting`,
`no-clone`), plus `no-room` (no free slot or too little memory), `outscored` (it could, but had less
room than the winner, or than this device and so was not asked) and `not-asked` (more devices were
worth asking than the three placement asks). A pinned task weighs its device only. The record is
bounded: at most 16 devices (`MAX_PLACEMENT_CANDIDATES`), each reason at most 200 characters, so a
person with many devices does not grow the orchestration's file. A task that stays here records
nothing, as before, and a placement made before the field has none.

## Running a task on another device

```text
entry: prepare the worktree (dependencies merged) ── push HEAD → origin refs/claudio/placement/<id>/base
       POST /api/forward/<target>/api/placement/tasks ──────────► target: fetch the base into its clone
       GET  …/placement/tasks/<id> every 3 s ◄────────────────────         run it as a one-task orchestration
       POST …/placement/tasks/<id>/deliver ───────────────────────► push the branch → …/<id>/result
       fetch …/<id>/result, fast-forward the task's branch, drop both refs on origin
       the task completes and integrates as a local one
```

1. **The base.** The entry prepares the task's worktree as for a local task, its dependencies'
   branches merged in, and pushes its head to `refs/claudio/placement/<id>/base` on `origin`. The
   refs are outside `refs/heads`: a clone fetches none by default, a host's branch list and its CI
   never see them. Claudio pushes with the person's own git credentials, with no terminal prompt and
   no hook (a pre-push hook would run a repository's test gates for a ref no one reviews); no agent
   ever pushes, and the workers keep `PUSH_DENIED`.
2. **The target** (`PlacementTarget`, `POST /placement/tasks`) takes it only from a `device:<id>`
   actor, only with its own setting on. It looks for a project whose origin is the same repository
   (compared as host and path through `normalizeRemote`, whatever the scheme or credentials), fetches
   the base into it and checks it is the commit named. It then runs the task as an orchestration of
   its own (`Orchestrator.createPlaced`): one task, a worktree from that base, the entry graph's
   model, effort, permission mode, allowed tools and attempts, the task's limits, its choice of
   coordination tools (`meshTools`, the task's else the graph's, under the target's own project no),
   and a prompt made of the dependencies' results and the task's own. `PLACED_TASK_FIELDS` names
   every field of a task as carried or kept on the entry device (`dependsOn`, `cwd`, `workItemId`,
   `device`), typed so a new field fails the type check until someone decides. The request is held to a launch's own checks:
   limits are finite numbers above zero (`normalizeLimits`), the task goes through `cleanTask`, and
   the daily spend cap refuses it as it would a launch (`409 spend-cap`). The graph's guard override
   travels, but the target keeps only what tightens its own settings (`tighteningOnly`: a rule or
   the guard switched on, never off), so the task runs under the stricter of the two. The
   orchestration carries `placedFrom` (the entry device, named as the target's own device list names
   it, never as the request says), shows in the target's list, and delivers its branch instead of
   integrating one. The target chooses the directory, never the caller. A retried request with the
   same id answers the task already taken (`200`), and two at once make one graph; another device
   asking for that id is answered `404`.
   - **Bounds.** One device has at most 8 placed graphs running or waiting on a target and 200 kept
     there (`429 placement.too-many`); a target fetches two bases at once with 16 waiting, and
     answers `503 placement.busy` past that.
3. **Following it.** The entry reads `GET /placement/tasks/<id>` every 3 s and keeps the task's
   `placement` up to date: the device, why it was chosen, the remote orchestration and chat ids
   (open them through `/api/forward/<device>/api/…`: the chat's transcript is the task's log), its
   status there and when it last answered. The task's cost there counts in the graph's total here;
   the spend ledger is the target's.
4. **The result.** When the task completed there, the entry asks `POST …/deliver`. The target pushes
   the task's branch head to `refs/claudio/placement/<id>/result`; a worker that changed nothing
   left no branch, and the target answers `409 placement.no-result`, after which the task completes
   here at its base. The entry fetches it, checks it is the commit the target
   named, fast-forwards the task's branch in its own worktree, and drops both refs here and on the
   remote. From there the task is completed like a local one: its dependants merge its branch and
   the integration takes it in.
5. **Failure there.** A task that failed for good on the target fails here with `on <device>: …`, and
   the target's graph is stopped so that it does not wait for a decision nobody there makes; a
   retry here places it again. One stopped on the target is stopped here.

**Stopping** the graph here stops the task there (`POST …/stop`). A graph stopped while the target
was taking the task stops it as soon as the answer arrives. The stop is owed (`stopOwed`) until the
target acknowledges it: it is sent again every 30 s, including after a restart and while the device
is off, and given up only when the device no longer knows the task or is no longer the person's.

**The refs end with the task.** Every way a placement ends deletes both refs here and on the remote,
retried every 30 s until the remote has neither (`refsCleared`): delivered, failed or stopped there,
stopped here, lost, a start that failed after the push, and a task that came back to run here. A
later placement of the same task keeps the earlier one's debts (`previousPlacements`) until paid. The
target deletes its copy of the base once it delivered, stopped, or failed to take the task.

**A device that goes off mid-task.** The daemon's `device-offline`, `device-revoked`,
`no-such-device` or `not-enrolled`, a `404` from the target, or ten reads in a row with no answer
mark the task `interrupted`, its placement `lost`, with `<device> went off mid-task; retry it to run
it here`. It is never relaunched on its own (the device may come back with its work done), its
dependants are blocked and the graph waits for a person. `POST /orchestrations/:id/tasks/:taskId/retry`
runs it here, in its worktree, from the base.

**A restart of the entry** keeps a task running there as running, and `recover()` follows it again.
One that was being handed over when the restart came is `lost` and owes the target a stop, since
whether the target took it is not known; `recover()` also finishes every stop and ref deletion still
owed.

**What is audited.** On the entry, every decision that moves a task or names a device, every push of
a base and every deletion of refs on the remote is a row of the audit with actor `claudio`. On the
target every `/placement/*` write is audited as `device:<id>` by the API, and so is every read of a
task (`GET /placement/tasks/:id` is a sensitive read).

## The routes

| Route | Who | What |
| --- | --- | --- |
| `GET /me/placement` | person | `{ enabled }` |
| `PUT /me/placement` | person | `{ enabled }` |
| `GET /placement/probe?remote=` | another of my devices | `{ accepts, clone, capacity }` |
| `POST /placement/tasks` | another of my devices | takes a task; `201`, or `200` when taken already |
| `GET /placement/tasks/:id` | that device | the task's status here |
| `POST /placement/tasks/:id/deliver` | that device | pushes the result ref |
| `POST /placement/tasks/:id/stop` | that device | stops it |

Every `/placement/*` route refuses any actor but `device:<id>` (`403 placement.devices-only`), and a
task another device placed reads as `404 placement.not-found`. The codes are in
[rest-api.md](rest-api.md#people).

## Threat model

- **One hop.** A placed graph is never placed again, and a graph a chat's token or another device
  launched neither pins nor is placed. Without this, a device could reach a third through the second
  (A has B place a task on C, which the gateway's own one-hop rule refuses), and a chat could reach
  another device, which the gateway refuses to a chat's token.
- **Guards.** A placed task runs under the target's own guard settings plus whatever the graph's
  override tightens. A graph's loosening never travels: the person loosens a device's guards on that
  device.
- **Nothing else new reaches a device**: the person through a device could already create an
  orchestration on another through the gateway. Placement narrows that path: the target picks its
  own clone and a worktree in it, the entry names neither, the target's own setting must be on, and
  a device is bounded in what it may have running there.
- **What is published.** The base (the task's starting point: the commit the graph started from, with
  its dependencies' work merged in, which may hold commits never pushed anywhere) and the result (the
  task's work) are pushed to the project's `origin`. Whoever can read that repository can fetch them
  while the refs exist. **Deleting a ref does not withdraw what it pointed at**: a host keeps the
  objects, and GitHub, for one, serves a commit by its id long after no ref names it, until it
  collects garbage, which no one controls from here. So an unpinned task is never placed when
  `origin` is public, and pinning a task of a public project publishes its work.
- What the threat model of [mesh-devices.md](mesh-devices.md#threat-model) says of a compromised
  device holds unchanged.

## Tests

- `packages/core/test/placement-policy.test.ts`: the policy (staying while there is room, the device
  with most room, every way a device is not a candidate, the fallback, pins by name and id and every
  refusal, who is asked, headroom, the candidates recorded with why each lost and their bounds), the setting's file, and the target's refusals (only devices, off
  with 409, a request checked field by field, limits held to a launch's checks, no clone, another
  device's task unknown, the bounds per device, no result instead of the base); only tightening
  guards travel; a remote status checked against the task asked about; a placed task's read
  audited; a public project not placed unpinned, and every decision audited.
- `packages/core/test/placement-orchestrator.test.ts`: against a placer that records its calls, a
  placed graph and one a chat or another device launched are never placed and pin nothing; a device
  that could not take a task leaves it here, told to stop, its refs deleted; a hand-over a restart
  cut is told to stop, again after the device was off, and its refs deleted.
- `packages/core/test/placement-devices.test.ts`: two whole cores behind fake daemons that forward to
  each other, a local bare repository as the remote and a clone per device. A pinned task runs on B
  and its dependant on A builds on it, the integration holds both, the refs are gone from the remote;
  a stop on A stops B's graph and leaves no ref on the remote nor in B's clone; a graph's tightening
  guards reach B and its loosening does not; B names A from its own list, and another device asking
  for a task A's is being taken learns nothing; with placement off a task runs here and a pinned one fails saying so;
  an unknown device; B shut down mid-task leaves the task interrupted naming B, A deletes its refs,
  and a retry runs it on A.
- `apps/api/test/mesh-placement.test.ts`: the same through the routes and the gateway, both wrappers
  asking for the owner's token: the setting's routes, the owner's own token refused on
  `/placement/*`, a probe through the gateway and `/me/placement` refused to it, and a pinned task
  run on B whose audit names A for every write, its chat opened from A; a graph launched through
  the gateway, and one launched with a chat's token, refused a pin (`403 placement.not-allowed`)
  and never placed.

## The screens

Decided in the mesh design round (decisions 5.x of
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)); the look is in
[design-system.md](design-system.md), "Where a task runs, For you, and a shared project's decisions".
Code: `apps/web/src/components/Placement.tsx`, `OrchestrationBoard.tsx`, `TaskEditor.tsx`,
`pages/Orchestration.tsx`.

- **5.1 C, the switch in the launch form**: "Where the tasks run", Only here · On my devices, for a
  graph with a worktree per task, shown only on an enrolled device with another device; it starts
  from `GET /me/placement` and sends `placement` only when the person changes it.
- **5.2 A, the device only on tasks that left**: `PlacementMark` on the task's row and graph node
  while `placement` is set and not `returned`; a pinned one carries a lock.
- **5.3 B, the why**: a fold "Why PC-Rati" in the task's body, with the placement's state in a line
  and each candidate's outcome in words, from its code (`no-clone` "no clone of the repository",
  `outscored` "less room", with the room as a percentage); the server's English `reason` lines are not
  shown.
- **5.4 A, the pin**: "Run on" in the graph editor (launch form and relaunch panel): Automatic, This
  device, then each device with its mark; an off device is dimmed with "off" and cannot be picked,
  unless it is the pin already there.
- **5.5 A, a device that went off**: the interrupted row says "PC-Rati went off in the middle of the
  task." and its button, a plain one, is "Retry here" (`POST /orchestrations/:id/tasks/:taskId/retry`).
- **5.6 A, on the target**: the graph is in the normal list with "from PC-Yeyo" under its name.

There is no row for the device setting on Tú or in Settings: the owner chose the launch form's switch
(5.1 C) over both (5.1 A and B), so for now the setting that lets a device *take* tasks is changed
through `PUT /me/placement`. Tests: `apps/web/test/placement-board.test.tsx` (the board's states),
`packages/core/test/placement-orchestrator.test.ts` (the switch), e2e `mesh-placement.spec.mjs`.

## Not done yet

- **A link to the task's chat on the other device**: the gateway serves it, but the web has no route
  for another device's pages yet (decision 2.3, `/d/<id>/…`, is another branch's work).
- **A place for the device's own setting** in the interface (see above).
- **Events**: the entry reads the target every 3 s; following the target's event stream through the
  gateway would cut the delay and the requests.
- **Measured only on loopback**, with a local bare repository. A host's acceptance of
  `refs/claudio/*` pushes (GitHub, GitLab) is still to be checked against the real hosts.
- **Only `origin`**: a checkout whose project remote has another name is not placed.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-devices.md]] · [[mesh-daemon.md]] ·
[[reports/mesh-forwarding.md]] · [[orchestrations.md]] · [[rest-api.md]]
