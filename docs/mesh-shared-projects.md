---
created_at: 2026-12-18T23:00:00Z
updated_at: 2026-12-18T23:30:00Z
tags:
    - mesh
    - shared-projects
    - work-items
    - api
    - feature
---
# Shared projects in Core

Phase 3 of the [people, machines and shared projects plan](plans/people-projects-mesh.md) (§3, §3.1,
§7.2–§7.4) on the core's side: a Claudio project shared with other people through the
`claudio-mesh` daemon's shared projects ([mesh-projects.md](mesh-projects.md)). The daemon holds the
signed op log, the membership chain and the sync; the core shares a project, invites, joins from a
ticket, lists members, leaves, and keeps the project's board equal to the projection of the log.

There is no screen yet: the All projects board, *For you* and the member screens wait for their
design round with the owner. Everything here is reached through the REST routes below and the work
item routes, and the `mesh.project` event.

- Code: `packages/core/src/shared-projects.ts` (`SharedProjects`), the shared-project section of
  `packages/core/src/work-items.ts` (guards, `applyShared`, `addSharedComment`, `removeShared`), and
  `apps/api/src/routes/shared-projects.ts`.
- Daemon additions: `project.ticket` and `project.leave` (below).
- Not touched: a project that is not shared. It has no row in the mapping tables, no guard applies
  to it, and nothing of it reaches the daemon.

## The board is the projection, kept in the rows

A shared project's items stay rows of `work_items`, so the board, the filters, links, the flow,
orchestration and every reader of items keep working unchanged. The rows are a copy of the
projection, kept equal both ways:

- **Out.** A local write to a shared item (the person's through the API, an agent's through its chat
  token, Claudio's own on a chat's behalf) is committed to the rows as today and announced as a
  `workitem.*` event. `SharedProjects` hears the event and sends the matching ops through
  `project.append`:

  | Local change | Op |
  | --- | --- |
  | created | `item.create` with every shared field |
  | `type`, `title`, `description`, `priority`, `labels`, `assignees`, `epic`, the checklist | `item.set` of `type`, `title`, `description`, `priority`, `labels`, `assignees`, `epic`, `criteria` |
  | moved (column or place) | `item.move {status, after}`, `after` the nearest item before it that the log knows |
  | comment | `item.comment`, one per comment the log does not hold yet |

  An op is tagged with the chat that made the write (`cause.chatId` or the comment's `source`), with
  `orchestration:<id>/<task>` for a task without a chat, and with the actor's kind for an agent or
  Claudio acting with no cause. A person's own write is untagged.
- **In.** Every `project.changed` of the daemon re-reads `project.state` and `project.members` and
  writes what differs into the rows through the work item service, so history and the usual
  `workitem.created`, `workitem.updated` and `workitem.moved` events follow. Who wrote a field is read
  from the item's history (`project.log {item}`): the history entry names the actor, with
  `actor.person` set to the member when it is not this device's person, and `agent` when the op
  carried a chat. Comments come in with their author the same way. An item whose create no longer
  counts (its author was removed before writing it) leaves the board.
- **One queue per project.** Sends and reads run one at a time, in the order they were asked. A send
  takes the item's values when the event fires, so a read queued ahead of it cannot change what is
  sent, and the next read after the send keeps the local value. Reads asked while one waits are
  folded into it.
- **No echo.** What a read writes into the rows is not sent back: the events it causes are ignored,
  and a field equal to the projection's value is never sent.
- **Mapping.** `shared_items` maps each row to its shared item (the id of its `item.create` op), and
  `shared_comments` each comment to its op, so an op becomes a row once and a row an op once
  (migration in `packages/core/src/db.ts`). Which local project is which shared project is
  `shared-projects.json` in the data directory: a settings-shaped document.

### What a shared project adds to the work item rules

`WorkItemService` asks `SharedProjects.policy(projectId)` before a write (`deps.shared`):

- **Done only by a person.** An agent or Claudio itself creating an item as Done, or moving one to
  Done, is refused with `403` before anything is written. The daemon refuses such an op too
  (`forbidden`), so a modified core gains nothing.
- **Assignees are members** (plan §3.1). `assignees` is a list of person ids on `WorkItem`,
  `CreateWorkItemRequest` and `UpdateWorkItemRequest`; one who is not a current member is refused
  with `400`. A project that is not shared takes none (`400`), and its items carry none. The single
  `assignee` (the person or a team role) stays local to each device.
- **Who writes.** A viewer, and a person the owner removed, get `403` on every write; while the mesh
  does not run, or before the project was read once since the start, a write is `503`.
- **No deletion.** The log has no deletion op: `DELETE /work-items/:id` on a shared item is `409`;
  Done is where an item ends.

### What is shared and what stays on the device

Shared: type, title, description, status, order, priority, labels, assignees, the acceptance
checklist (texts and checks, as one field), the epic and comments. Local to each device: the item's
number and key (each device numbers items in the order it learns of them, so `AGN-12` here may be
`AGN-14` there; the shared id is the op id), the single `assignee`, milestones, relations, links,
worktrees, branches, pull requests and the flow's bounces and waits.

## Sharing, inviting, joining, leaving

- **Share** (`POST /projects/:id/sharing`). The project must be in a git repository with a remote:
  `upstream`, then `origin`, then the only one, or the one named. The daemon creates the shared
  project with that remote (`project.create`, which needs the person key), and every item of the
  project is sent as its first ops, in board order, then the epics, then the comments.
- **Invite** (`POST /projects/:id/sharing/invites`). The owner names the person by their person id,
  which their own `GET /me` shows, and a name and role. The answer is the daemon's ticket, for that
  person only, which the owner hands over out of band.
- **Join** (`POST /shared-projects/join`). The core reads the ticket first (`project.ticket`), so it
  can refuse before anything is stored:
  - the ticket is someone else's (`not-invitee`) or expired (`ticket-expired`);
  - the shared project is joined here already (`already-joined`);
  - no local project is a checkout of the ticket's remote (`no-checkout`: add the clone first), or
    several are and none was named (`ambiguous-checkout`), or the one named is not (`not-a-checkout`),
    or it is shared already (`already-shared`).

  A checkout is a project one of whose remotes names the same repository: the same host and path as
  `share-key.ts` derives them (case-insensitive on GitHub and the like, SSH aliases resolved), or the
  same local path for a remote on this machine. The daemon then joins with the checkout's own URL of
  the remote, so its refs are pushed with the credentials the person's clone uses. The local
  project's own items are sent to the shared board as well (`itemsShared`), and the shared items are
  written into its rows. `POST /shared-projects/inspect` answers the same reading without joining,
  with the checkouts found.
- **Members** (`PATCH` and `DELETE /projects/:id/sharing/members/:person`). The owner changes a
  role or removes a member, as entries of the membership chain (`member.role`, `member.remove`).
- **Leave** (`DELETE /projects/:id/sharing`). This device forgets the shared project: the daemon
  drops its replica and its refs' repository (`project.leave`), the mapping rows go, and the local
  project keeps its items as they are, its own again. The membership chain is the owner's to sign,
  so the person stays a member until the owner removes them, and their ticket could join again. The
  owner does not leave (`409 owner`).

## The daemon's two new methods

| Method | Params | Result |
| --- | --- | --- |
| `project.ticket` | `ticket` | `{project, name, owner, ownerName, invitee, inviteeName, role, remote, issuedMs, expiresMs, expired, forMe, joined}`: the ticket checked as `project.join` checks it (signature, chain, role), nothing stored. Answers while the device is locked, with `forMe` null |
| `project.leave` | `project` | `{project}`: removes the replica and its files after any refs round of it, forgets its sync state and re-checks every live session. `forbidden` for the owner |

Both are in `crates/claudio-mesh/src/project/mod.rs` and `src/daemon.rs`, with
`an_invite_is_read_before_joining_and_a_member_leaves_on_this_device` in `tests/projects.rs`.

## Routes

[rest-api.md](rest-api.md#shared-projects) lists them. Every route is class `person` (a chat's token
gets `403 chat-forbidden`, reads included), and `mesh.project` (`shared`, `joined`, `left`,
`members`, `board`) reaches only the owner's event stream. A refusal of the daemon's carries
`code: mesh-<reason>` (`mesh-not-owner` 403, `mesh-forbidden` 403, `mesh-not-a-member` 409,
`mesh-bad-ticket` 400, `mesh-no-such-project` 404 among them); the core's own refusals carry a plain
`code` (`not-shared`, `no-remote`, `no-checkout`…).

## Decisions taken in this round

- **The rows stay, as a copy of the projection,** rather than serving a shared board straight from
  `project.state`. Every reader of items (the board, filters, the flow, orchestration, links, MCP
  tools) keeps working, and the plan's "local, unshared projects stay exactly as they are" holds
  without a second code path.
- **Local writes go to the rows first and then out as ops,** heard from the `workitem.*` events,
  rather than routing every write through the daemon first. Claudio's own writes (an item moved when
  its chat starts, by the flow, by an orchestration) are shared by the same path; the guards refuse
  what the daemon would refuse before anything is written.
- **Joining shares the joiner's own items too,** rather than refusing a project that has items or
  keeping them out of the shared board, so a project is either shared whole or not at all.
- **`project.ticket`** lets the core refuse a join with a clear reason before the daemon stores
  anything, and lets a screen show the invite before the person accepts it.
- **Numbers and keys stay per device.** Two devices creating items at once would collide on a shared
  number.

## Known gaps

- No screen: the All projects board, *For you*, intake policies and the member screens wait for
  their design round.
- **Keys differ between devices** (above). The shared id is not served on `WorkItem` yet.
- **A send the daemon refuses** (a comment over 64 KiB of UTF-8, a description over 256 KiB) is
  logged, and the rows read back from the projection: the local edit is undone.
- **A write while the daemon is restarting** that the daemon never took stays local until the rows
  are read again, which undoes it.
- **Leaving is per device**: each of a person's devices leaves on its own, as each joins on its own.
- **Removal reaches the removed person** only if their daemon hears the owner's entry; until then
  their own board still lets them write, and their ops are kept and excluded everywhere else.
- **Relations, milestones and the single assignee** are not shared.
- **History of a write made on another device** names the member who wrote the newest of the fields
  that changed, once per read, not one author per field.
- Phase 4's coordination (claims, messages, the channel, wake) runs over these projects:
  [mesh-coordination.md](mesh-coordination.md). It reads each projection through
  `SharedProjects.onRead`, and maps items with `sharedItemOf` and `localItemOfShared`.

## Tests

- `packages/core/test/shared-projects.test.ts`, against an in-memory fake of the daemon's project
  methods: sharing sends the items as the first ops in board order (with epics and comments) and a
  project that is not shared keeps its rules; a local edit becomes an op, tagged with the chat when
  an agent made it, and only a person sets Done; other members' ops update the rows with the usual
  events, recorded as theirs, and are not sent back; a viewer, a removed person and a stopped mesh
  cannot write; joining maps onto the checkout of the same repository or says why not, and leaving
  keeps the items; the owner does not leave.
- `packages/core/test/shared-projects-daemon.test.ts`, over the real daemon (built by cargo, or
  `CLAUDIO_MESH_TEST_BIN`; skipped without either): a project shared with a local bare repository as
  its remote, the projection equal to the rows, edits and a move sent, Done refused to an agent by
  the core and by the daemon, an invite read on the owner's side.
- `apps/api/test/shared-projects.test.ts`: without the daemon, what answers and what is `503`, the
  core's refusals first, a chat's token refused everywhere, the event owner-only, every route
  documented with its tag and class.
- `apps/api/test/shared-projects-daemon.test.ts`: two wrappers, two people, two checkouts of one
  bare repository. Jose shares and invites, Ana inspects and joins, both edit the same item at once
  through the work item routes and the two boards converge (one title, Ana's priority and move,
  Jose's comment, one hash), Ana's new item with her as assignee reaches Jose, Ana leaves and keeps
  her items, and Jose removes her.

## Security review

An independent, adversarial review of shared projects in Core and phase 4's transport over them
(everything this round added to `alpha/people-mesh`) found two medium and four low issues, fixed on
2026-12-18. Each fix has a test that fails without it: the core's were checked by reverting the
fixes and running the core's tests (`mesh-coordination.test.ts` failed its three tests, nothing
else changed); the daemon's limiter has its unit test.

| # | Finding | Fix | Test |
| --- | --- | --- | --- |
| 1 | Medium. A member's `message` op reached any chat of the recipient on this device by its id, whatever project the chat worked in. The wake policy applied was the shared project's, so a member of a project whose policy wakes (`members`) could start a turn, with their text, in a chat of another project, or of none (the assistant's), that the person never opened to them. Chat ids reach members through claims and op tags. | `DaemonTransport` hands a message on only when its `toChat` works in the local project the shared project is mapped onto (`chatInProject`); any other is dropped, logged, and never reaches the inbox. | `mesh-coordination.test.ts`: "a member's message reaches only a chat of the shared project it came through" |
| 2 | Medium. Resource exhaustion by a member. Signals had no rate: any member's device could send `project.signal` frames as fast as the link carries them, each one an event to the core, and each claim on a made-up branch or item id (any string up to 256 characters) a new entry of the core's claim table for up to 15 minutes, with no bound on entries or on the remembered lapsed holders. | The daemon takes at most 256 signals at once and 16 a second per session (`SignalBudget`), dropping the rest unread. The core's table holds at most 256 live claims per person (`MAX_CLAIMS_PER_PERSON`: 128 working chats) and remembers at most 4,096 lapsed holders, the oldest forgotten first. | `project::live::tests::a_session_takes_a_burst_of_signals_then_a_bounded_rate`; "one member's flood of claims stops at the bound, and the others still claim" |
| 3 | Low. A viewer's claims were heard. `project.signal` refuses a viewer on the sending side only; a viewer's modified daemon could send `Signal` frames, and every receiver took them, so a viewer could hold branches and refuse others' claims. | The receiving daemon hears a signal only from a member who writes; the core drops one whose sender does not write by the last read membership (`writes`). | "a viewer's claim is not heard, and a removed member's claims go at the next read" |
| 4 | Low. A removed member's claims outlived the removal. Their session closes and no new signal of theirs is heard, but what the core's table held stayed until each claim lapsed, up to 15 minutes. | Each read of the projection keeps only the claims of people who write in the project now (`ClaimTable.retain`). | the same test |
| 5 | Low. The `/chats/:id/mesh/*` routes refused a chat's token acting for another chat with `chat-forbidden`, the guard's code for a person route, so the route access test read four work routes as refused by the guard, and a client could not tell "not your class" from "not your chat". | The route's own refusal is `403 chat-not-own`. | `shared-projects.test.ts` (api): "a chat's token acts in the mesh for its own chat only, with a code of its own"; `route-access.test.ts` |
| 6 | Low, the tests' own. The assistant's confinement test looked for write tool names as substrings of `--allowedTools`, and the read tool `mesh_claims` contains the write tool `mesh_claim`: the test failed on a confined chat. | Whole names are compared. | `claudio-assistant-chat.test.ts` |

What held, checked and left as it is:

- **Forged claims and refusals.** Who sent a signal is the daemon's (the session's handshake and the
  device certificate), never the payload's: the claim keeper takes a claim only from the device it
  names as holder, and the transport a refusal only from the device holding the winning claim.
  Message ops are signed by their device, and their sender in the inbox is the op's author.
- **Replay.** A message's id end to end is derived from its op id, and the inbox keeps one row per id,
  so a resent or re-read op reaches the agent once. A claim's HLC is held to the skew bound.
- **Removed members and revoked devices.** The daemon closes a removed member's sessions and hears no
  frame of theirs; their later ops never count; the wake policy rejects a queued message whose
  sender is no member at decision time, and one from a revoked device of the person's own.
- **Prompt injection.** The only path that hands another member's words to the CLI as a message is
  the wake envelope (`meshEnvelope`): a header in Claudio's voice, the text as JSON in a fence
  longer than any run of backticks in it, and every `@` in the text and in the names written `@`
  (docs/decisions/escape-at-mentions.md). Other members' titles, descriptions, checklists and
  comments become rows and reach prompts through the paths that already frame and escape them.
  Notices (a claim lost or refused) go to the page, never to the CLI. `mesh_inbox` returns the text
  as a tool result, which the CLI does not read for mentions, under a description that calls it
  third-party content.
- **Invites.** The core refuses a ticket that is someone else's or expired before the daemon stores
  anything, and the daemon checks the invitee against its own person again. A ticket joins once per
  device (`already-joined`); joining again after leaving, while the owner has not removed the person,
  is by design.
- **Which checkout.** A join maps only onto a project with a remote that names the same repository
  (same host and path, or the same local path); several are refused until one is named. The ticket's
  remote reaches `ssh -G` only after `--`, and never when it starts with `-`. The joiner's own URL,
  credentials included, stays in their daemon.
- **Path traversal.** Every shared project id is checked as 64 hexadecimal digits: by the daemon
  (`id_param`) before any path is built, and by the core when it reads `shared-projects.json`. Local
  project ids are looked up, never joined into a path.
- **Done.** The work item guard refuses Done to an agent or to Claudio itself on every path that
  writes a status (create and move), and the daemon refuses a chat-tagged op that sets it, on the
  sender's side and in every projection.

Left for later, low:

- **An ancient `since`.** A member's core chooses its claims' `since`, and the earlier claim wins a
  race. A modified core could win every race for a branch (an item's claim is per person, so only
  branches matter). Claims are advisory; a bound needs the claim's first sighting recorded.
- **Joining shares the joiner's items.** By design (above), but the owner chooses the remote, and so
  which of the joiner's projects is matched. The screen that accepts an invite must show the
  checkout and how many of its items will be shared before the person joins.
- **Another member's comments and moves read as the person's.** Comments from other members' agents
  are `agent` comments, so the flow's last-rejection lookup may quote one of them (framed and escaped,
  as any comment); another member's move counts as a person's for `personMovedSince`. Both carry
  `person`, for a filter once the flow knows shared projects.
- **Messages to the person** (`mesh_send` without `toChat`) and posts are kept by the log as any op:
  their volume is bounded by what the owner tolerates before removing the member.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-projects.md]] · [[mesh-daemon.md]] · [[people.md]] ·
[[work-items.md]] · [[rest-api.md]] · [[mesh-coordination.md]]
