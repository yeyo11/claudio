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

## Related

[[plans/people-projects-mesh.md]] · [[mesh-projects.md]] · [[mesh-daemon.md]] · [[people.md]] ·
[[work-items.md]] · [[rest-api.md]] · [[mesh-coordination.md]]
