---
created_at: 2026-12-18T23:00:00Z
updated_at: 2026-12-26T20:00:00Z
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

A shared project's journal is its shared memory, with structured decisions and the owner's approval
rule: [mesh-shared-memory.md](mesh-shared-memory.md).

There is no screen yet: the All projects board, *For you*, the intake settings and the member screens
wait for their design round with the owner. Everything here is reached through the REST routes below
and the work item routes, and the `mesh.project` event.

- Code: `packages/core/src/shared-projects.ts` (`SharedProjects`), the shared-project section of
  `packages/core/src/work-items.ts` (guards, `applyShared`, `applySharedRelations`,
  `applySharedMilestone`, `addSharedComment`, `removeShared`), `packages/core/src/intake.ts`
  (`IntakeService`), `packages/core/src/for-you.ts`, and `apps/api/src/routes/shared-projects.ts`.
- Daemon additions: `project.ticket` and `project.leave` (below); milestones, a person's intake and
  the owner's intake policy ([mesh-projects.md](mesh-projects.md)).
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
  | `type`, `title`, `description`, `priority`, `labels`, `assignees`, `epic`, `milestone`, the checklist | `item.set` of `type`, `title`, `description`, `priority`, `labels`, `assignees`, `epic`, `milestone`, `criteria` |
  | a relation added or removed | `item.set` of the blocking item's `blocks` |
  | moved (column or place) | `item.move {status, after}`, `after` the nearest item before it that the log knows |
  | comment | `item.comment`, one per comment the log does not hold yet |
  | milestone created, renamed, described, closed or reopened | `milestone.create`, then `milestone.set` of `name`, `description`, `state` |

  An op is tagged with the chat that made the write (`cause.chatId` or the comment's `source`), with
  `orchestration:<id>/<task>` for a task without a chat, and with the actor's kind for an agent or
  Claudio acting with no cause. A person's own write is untagged.
- **In.** Every `project.changed` of the daemon re-reads `project.state` and `project.members` and
  writes what differs into the rows through the work item service, so history and the usual
  `workitem.created`, `workitem.updated` and `workitem.moved` events follow. Who wrote a field is read
  from the item's history (`project.log {item}`), field by field: each history entry names the author
  of the write its field's value comes from, with `actor.person` set to the member when it is not
  this device's person, and `agent` when the op carried a chat. One read can carry several members'
  writes (two people editing at once, an op that arrives after a newer one of this person's), so the
  item's newest writer is not who wrote the rest. An event names the one writer of what it reports,
  and the item's newest writer when they are several; a move names who wrote the status, or the rank
  when only the order changed. Comments come in with their author the same way. An item whose create no longer
  counts (its author was removed before writing it) leaves the board.
- **One queue per project.** Sends and reads run one at a time, in the order they were asked. A send
  takes the item's values when the event fires, so a read queued ahead of it cannot change what is
  sent, and the next read after the send keeps the local value. Reads asked while one waits are
  folded into it.
- **No echo.** What a read writes into the rows is not sent back: the events it causes are ignored,
  and a field equal to the projection's value is never sent.
- **Mapping.** `shared_items` maps each row to its shared item (the id of its `item.create` op),
  `shared_comments` each comment to its op, and `shared_milestones` each milestone to its
  `milestone.create` op, so an op becomes a row once and a row an op once (migrations in
  `packages/core/src/db.ts`). Which local project is which shared project is `shared-projects.json` in
  the data directory: a settings-shaped document.
- **The shared id.** `WorkItem.sharedId` is the item's shared id, the same on every member's device:
  what a screen or an agent names an item by across devices, where the key differs.

### What a shared project adds to the work item rules

`WorkItemService` asks `SharedProjects.policy(projectId)` before a write (`deps.shared`):

- **Done only by a person.** An agent or Claudio itself creating an item as Done, or moving one to
  Done, is refused with `403` before anything is written. The daemon refuses such an op too
  (`forbidden`), so a modified core gains nothing.
- **Assignees are members** (plan §3.1): see [Several assignees](#several-assignees).
- **Who creates items** is the owner's intake policy: see [Intake](#intake). A person or an agent the
  policy leaves out gets `403` before anything is written.
- **Who writes.** A viewer, and a person the owner removed, get `403` on every write; while the mesh
  does not run, or before the project was read once since the start, a write is `503`.
- **No deletion.** The log has no deletion op: `DELETE /work-items/:id` on a shared item is `409`;
  Done is where an item ends.

### What is shared and what stays on the device

Shared: type, title, description, status, order, priority, labels, the people among the assignees,
the acceptance checklist (texts and checks, as one field), the epic, the milestone, the items it
blocks, comments, and the project's milestones (name, description, open or closed). Local to each
device: the item's number and key (each device numbers items in the order it learns of them, so
`AGN-12` here may be `AGN-14` there; the shared id is the op id, served as `sharedId`), the team
roles among the assignees, links, worktrees, branches, pull requests and the flow's bounces and waits.

## Several assignees

An item is assigned to a list, `WorkItem.assignees`, on every project, shared or not (plan §2: "an
item may have several assignees"). An entry is a person (`{kind: 'person', person?}`) or a team role
(`{kind: 'role', role}`).

- **The single assignee folded into the list.** A migration moved each item's single assignee (the
  person or a role, two columns of `work_items`) into `assignees` as its first entry, and turned the
  members' person ids a shared item held into person entries after it; the two columns are gone.
  `assignee` stays on `WorkItem` and on the requests, deprecated, for the clients that knew one: it
  reads as the list's first entry, and writing it replaces the list with it (ignored when `assignees`
  is given). The history keeps the old `assignee` entries and writes `assignees`, the whole list,
  from now on; the decision engine's `team.assign` resolver reads both.
- **A person without an id** is whoever uses this Claudio. In a shared project a person is always a
  member by their person id: an entry without one is stored as this device's person, and an id that
  is not a current member's is refused with `400`. A project that is not shared takes no member's id
  (`400`). A string in a request is read as a person id.
- **Roles stay on the device.** A shared project shares its people, never its team roles: the log's
  `assignees` field is the person ids, and a read of the projection keeps this device's roles on the
  item after the members.
- **Filter.** `assignee=person` (this person, with or without their id), `person:<id>`,
  `role:<role>`, `none`.

## Relations and milestones

- **Relations** travel as the blocking item's `blocks` field, the shared ids of the items it blocks
  (at most 256); `blocked_by` is that edge read from the other end. A read of the projection replaces
  each item's outgoing edges with its `blocks`, items of the project the log does not hold left out,
  and an edge that would close a cycle (two members relating two items both ways at once) left out on
  this device, so the board and orchestration's `dependsOn` never see a cycle.
- **Milestones** are entities of the log (`milestone.create`, `milestone.set`, last writer wins per
  field). Sharing or joining sends the project's milestones before its items; an item's `milestone` is
  its milestone's shared id. The log has no deletion: deleting a shared project's milestone is `409`,
  and it is closed instead. Two members creating a milestone of one name make two milestones.

## Intake

Plan §3.1: an assignee is always a person, and what happens next is each assignee's own Claudio's
decision. Two settings, both in the log, so every replica agrees:

- **The owner's intake policy**, an entry of the owner's signed membership chain
  (`project.policy`), which every member's daemon applies to every op when it is applied:
  - `create`: who may create items: `members` (every member who writes, the default), `owner`, or
    `people` (the owner and the `creators` named); and `agents`: whether an agent (a chat-tagged
    op) of someone allowed may create one too. An issue import ([mesh-trackers.md](mesh-trackers.md))
    is tagged `tracker:<id>` but is a person's request, so it is the person's create for `agents`
    and goes through `create` and `arrival` like any other. An `item.create` the policy leaves out does not count
    on any device; the core refuses it first with `403` (`SharedItemsPolicy.create`), so nothing is
    written that the log would drop.
  - `arrival`: who an item created with nobody assigned is assigned to: `nobody` (the default), its
    `creator`, or the `arrivalPeople` named (at most 32, those still members when the item was
    created). The projection writes it with the create, so the item arrives assigned on every device.
- **A person's intake**, an op only that person may write (a chat's `intake` op is excluded by every
  daemon): `manual` (the default: the item shows in *For you* and waits), `flow` (the project's flow
  by column takes it, as if it had just entered its column), or `agent` (a chat starts on it as the
  named agent definition, "Work on it" with `agent`), and the `device` of theirs that acts on it (the
  device that set it by default), so two of the person's devices never both start a run.

`IntakeService` acts on the device the intake names when an item of a shared project **arrives** for
the person: it is created with them assigned, or they join its assignees, whoever did it.
`intake_arrivals` keeps one row per item while they are an assignee, with what was done (`waiting`,
`flow`, `flow-off`, `agent`, `failed` with the reason, `elsewhere` on their other devices,
`skipped` for an epic, a done item, or one already on the board when this device shared or joined
the project, which arrives without anything starting), so an item arrives once; the row goes when they stop being an
assignee. **An item an agent assigned waits** (`waiting`, with why) under every intake: when the
newest assignment, or the create that assigned it, was an agent's, any member's or the person's own.
Otherwise an agent's follow-up item assigned to its person would start the next agent, and that one's
the next, without end ([security review](#security-review-the-rest-of-phase-3), finding 2). With
`flow`, another member's later move of an item assigned to them starts the run of its
new column too. Otherwise the flow starts nothing on another member's write: their new items and
moves in a shared project are not this person's quota to spend.

## For you

`GET /for-you`: across every project, shared or not, each item that waits for the person, with its
reasons, newest first, a page at a time (`limit`, default 50, at most 200; `nextCursor`):

- `assigned`: they are one of its assignees (a person entry without an id or with theirs) and it is
  not done;
- `decision`: it waits for them (`waiting`: an approval, a verdict after its bounces, a merge);
- `review`: it is in review with nothing working on it, in a project of theirs alone or, in a shared
  project, assigned to them;
- `mention`: a comment by another member or an agent in the last 90 days names them with `@` and
  their person's name (or its first word), as a whole word in any case;
- `approve`: a proposed decision or memory entry of a shared project that this person may approve now
  ([mesh-shared-memory.md](mesh-shared-memory.md)). Such an entry has `item: null` and carries the
  journal `entry` (as `GET /projects/:id/journal` reads it); its `at` is when it was written.

Every entry has a `key`: `item:<work item id>` or `entry:<journal entry id>`. Paging runs by `at`, then
by `key`, and the cursor holds both.

**Snooze.** `POST /for-you/snooze` with `{ key, until }` hides an entry from this person until `until`
(an ISO time in the future, at most 90 days ahead; `400` otherwise, as for a `key` of another shape);
`201` for a new snooze, `200` when it moved one. `DELETE /for-you/snooze/:key` undoes it (`204`, even
when there was nothing). The snoozes are rows of `for_you_snoozes` per person (a device without a
person keeps its own under `''`), so two people on one device keep theirs. `GET /for-you` leaves out
what is snoozed to a time still ahead, from `entries` and `total`, and counts it in `snoozed`; a row
whose time passed is deleted when it is next read. A chat's token is refused, as on `GET /for-you`.

It is read from the rows every time, so it needs no mesh, and an item of a project no longer in
Claudio is left out.

## Sharing, inviting, joining, leaving

- **Share** (`POST /projects/:id/sharing`). The project must be in a git repository with a remote:
  `upstream`, then `origin`, then the only one, or the one named. The daemon creates the shared
  project with that remote (`project.create`, which needs the person key), and every item of the
  project is sent as its first ops, in board order, then the epics, then the comments.
- **Invite** (`POST /projects/:id/sharing/invites`). The owner names the person by their person id,
  which their own `GET /me` shows, and a name and role. The answer is the daemon's ticket, for that
  person only, which the owner hands over out of band.
- **The owner's other devices** (`POST /projects/:id/sharing/invites` with `{ person }` set to the
  owner's own person id). The answer is a ticket for the owner's other devices (`role: owner`, `name`
  the owner's): no name or role is asked (`400 bad-request` for a `role`), nobody is added, and no
  `mesh_invites` row is written, so it is no pending invite to list or revoke. Until 0.26.1 this call
  answered `400 mesh-bad-params` ("person: the owner is already in"), and a person's second and third
  device, each with its own clone, could never join the project shared from the first. The People
  tab's own row has **Join my other devices**, which signs it and shows the ticket as text or QR; the
  other device opens it from Projects → Join a shared project. The dialog says two things before it
  signs: the other device needs this version of Claudio or a newer one (0.26.1 cannot read the
  ticket, and a newer core answers `409 update-needed` for a ticket it cannot read), and **a lost and
  revoked device of the owner is shut out by every member's device on this version or a newer
  one**; a member on an older version still lets it write as the owner until they update
  ([mesh-projects.md](mesh-projects.md#replicated-device-revocations)). The join screen of the
  owner's own ticket says to revoke a lost device from another one, for the same reason.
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
  written into its rows.

  **Joining with the owner's own ticket sends nothing** (`itemsShared: 0`). The owner's board went out
  from the device that shared it, and the new replica holds none of it yet, so sending this
  checkout's board would double every item the two devices have alike (a test showed three items
  sent again). What happens instead, in three steps (`SharedProjects.pair`):

  1. **Until the owner's board has arrived, writes that could double it wait.** The board has arrived
     when the replica holds ops of another device of the owner's and none waits for an op it follows.
     Until then a write of a row or a milestone this device had before it joined, or of an item that
     names one (its epic, what it blocks, its milestone), is taken on this device and not sent; the
     link in `shared-projects.json` keeps the ids (`pairing.held`, `pairing.milestones`), so a
     restart loses none. Sent as a new item, such a write would be a second copy on every member's
     board once the original arrived. The person sees the board as they left it: every write is
     taken, the rows that wait have no `sharedId`, and the join page said it would be so. An item
     made after joining that names nothing old goes out at once. The device that shared the project
     may be off for days; the writes wait that long.
  2. **Once, on the first read that holds the board, rows are paired.** Only shared items the owner's
     person created before this device joined are candidates, and only rows and milestones this
     device had before it joined: another member's item never takes a row, now or later. A row is
     paired with the one shared item of the same type, title and description, with its comments of
     the same text, and a milestone with the one of the same name. When several rows or items have
     the same type, title and description, only those whose status, priority, labels and criteria
     tell them apart are paired; the others stay apart, rather than let two rows swap the chats and
     orchestrations they name. The pairing never runs again, and a member's device never pairs.
  3. **Where a paired row and its shared item differ, the copy changed last wins**, as the log's own
     last-writer-wins does, and nothing is overwritten silently. A row changed after the shared
     item sends its priority, labels, assignees, criteria and status to the shared item; an older
     row takes the shared values, and the item's history keeps what it had. Epic, milestone and what
     an item blocks follow the shared item. The row's comments the shared item lacks are sent. Then
     every write held back is sent, each once.

  A row that is paired with nothing stays on this device until the person changes it, which shares
  it as a new item. `POST /shared-projects/inspect` answers the same reading without joining,
  with the checkouts found.
- **Pending invites** (`GET /projects/:id/sharing/invites`). Inviting adds the person to the
  membership chain at once; the ticket is what lets their device join. The owner's core keeps one row
  per invitee and shared project (`mesh_invites`: name, role, when the latest ticket was issued and
  when it expires; never the ticket), and lists the invites nobody redeemed: the invitee is still a
  member, no device of theirs has joined, and the ticket has not expired. **A device that joins writes
  its certificate to the log at once** (the daemon's `project.join`, both when it joins first and when
  another of the person's devices joins), so the owner sees it joined before it writes anything else.
  **The device that creates the project writes its certificate the same way** (`project.create`), so
  the owner is listed with their device from the start: until 0.23.1 it wrote none until its first
  board op, and the People tab read "0 devices" for the owner (the run of 2026-12-20, defect 6). A
  project created before that heals on its own: any write of a device with no log here announces the
  device first (`project.append`, member and rule ops included, and `project.invite`), so the owner's
  device is listed after its next invite, rule, role change or board write. The `project.members`
  answer lists a person's devices from the logs, so nothing else had to change.
  The list is the owner's (`403 mesh-not-owner` for anyone else) and this device's: an invite issued
  on another of the owner's devices is listed there.
- **Revoking an invite** (`DELETE /projects/:id/sharing/invites/:person`). The daemon cannot void a
  ticket it signed, and a ticket carries the chain that makes its invitee a member. So revoking
  removes the invitee from the membership chain (`member.remove`, as removing a member does) and marks
  the row revoked: a device that joins with the ticket afterwards is a removed member as soon as it
  reads the owner's chain, and its ops count nowhere. `404 no-pending-invite` when this device issued
  no standing invite to that person; `409 invite-redeemed` once a device of theirs joined (remove
  the member instead). Inviting the person again starts afresh.
- **Members** (`PATCH` and `DELETE /projects/:id/sharing/members/:person`). The owner changes a
  role or removes a member, as entries of the membership chain (`member.role`, `member.remove`).
- **The approval rule** (`GET` and `PUT /projects/:id/sharing/approval`). The owner sets who approves
  a decision or a memory entry and how many approvals bind it, a signed entry of the membership
  chain. **A rule never asks for more approvals than people who may give them**: the owner and the
  members (never a viewer) it admits. The People tab caps the stepper at that count, says why when a
  draft asks for more (fewer people chosen, or a rule a removal left behind), and does not save it;
  the core refuses it with `400 unmeetable-rule`; the daemon's `project.append` refuses it too
  (`unmeetable-rule`) for a client that skips the core. All three check **only a new rule, as it is
  signed**, never a rule already in the chain: membership shrinks after a rule is set, and a rule
  that a removal leaves unmeetable stays valid, so the chain, every replica's reading of it and the
  ops judged by it are untouched. Decisions then wait as proposals until the owner sets a rule the
  members left can meet, which the tab says. Judging the chain by its present membership would make
  an entry valid or not depending on what came after it, and two replicas could disagree (the run of
  2026-12-20, defect 4: two members, "3 approvals binding", saved and signed).
- **Intake** (`GET /projects/:id/sharing/intake`, `PUT .../intake/policy` for the owner,
  `PUT .../intake/mine` for each person): see [Intake](#intake).
- **Leave** (`DELETE /projects/:id/sharing`). This device forgets the shared project: the daemon
  drops its replica and its refs' repository (`project.leave`), the mapping rows go, and the local
  project keeps its items as they are, its own again. The membership chain is the owner's to sign,
  so the person stays a member until the owner removes them, and their ticket could join again. An
  owner's device that joined with the owner's own ticket leaves the same way, say after joining the
  wrong clone. The owner's device that holds the person key does not leave, nor does the owner's last
  device in the project that the daemon does not hold as revoked (`409 owner`): the project must keep
  a device that changes its membership. The People tab offers **Leave** to an owner's device without
  the person key; the daemon has the last word.

## The daemon's two new methods

| Method | Params | Result |
| --- | --- | --- |
| `project.ticket` | `ticket` | `{project, name, owner, ownerName, invitee, inviteeName, role, remote, issuedMs, expiresMs, expired, forMe, joined}`: the ticket checked as `project.join` checks it (signature, chain, role), nothing stored. Answers while the device is locked, with `forMe` null |
| `project.leave` | `project` | `{project}`: removes the replica and its files after any refs round of it, forgets its sync state and re-checks every live session. `forbidden` for an owner's device that holds the person key, or that is the owner's last live device in the project |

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
- **Keys differ between devices** (above); `sharedId` names an item across them.
- **A send the daemon refuses** (a comment over 64 KiB of UTF-8, a description over 256 KiB) is
  logged, and the rows read back from the projection: the local edit is undone.
- **A write while the daemon is restarting** that the daemon never took stays local until the rows
  are read again, which undoes it.
- **Leaving is per device**: each of a person's devices leaves on its own, as each joins on its own
  (the owner's other devices with the owner's own ticket). An owner's device that holds the person
  key does not leave, even with another device of the owner that also holds it: the daemon cannot
  tell.
- **A member's second device still doubles a board it shares with the first**: it joins with the
  member's ticket, and nothing at that moment tells it that another device of the person already
  sent the same items, so its own are sent too. Only the owner's own ticket holds them back.
- **The owner's other device keeps its unmatched items local** until they are changed: an item only
  that device had is not on the shared board until then. Rows that cannot be told apart from each
  other are not paired, so their shared twins arrive beside them, and the person deletes the copies.
- **Pairing trusts what has arrived.** It runs on the first read that holds ops of another of the
  owner's devices with none waiting. If only part of the board has arrived then, a row whose twin
  arrives later is not paired with it. "Created before joining" compares the shared item's hybrid
  clock with this device's clock when it joined, and "changed last" the row's time with the shared
  item's: clocks far apart decide them wrongly.
- **A lost and revoked device of the owner keeps acting as the owner on the devices of members whose
  Claudio is 0.26.1**, until they update; every member's device of this version or later shuts it
  out ([mesh-projects.md](mesh-projects.md#replicated-device-revocations)). The People tab counts a
  member's devices that this device holds as revoked (`devices[].revoked` of the shared project).
- **Removal reaches the removed person** only if their daemon hears the owner's entry; until then
  their own board still lets them write, and their ops are kept and excluded everywhere else.
- **Team roles among the assignees** are not shared: a role is a device's own team.
- **An intake's agent** is checked when the chat starts, not when the intake is set: a name the
  project's folder does not know ends as a `failed` arrival with `agent-unknown`.
- **A cycle of relations** made by two members at once is broken on each device by the edge it read
  last, so two devices may keep different edges of the cycle until someone edits one.
- **A revoked invite is voided by removal, not by the ticket.** A device that joins with it before
  it reads the owner's chain sees itself a member, and writes ops nobody else counts, until it does.
  Inviting the person again makes every earlier ticket of theirs good again until it expires.
- **Pending invites are per device**: those issued on another of the owner's devices are listed
  there. One issued before the list existed has no row and is not listed.
- **For you's mentions** match the person's name only: a mention by person id, or of a team role, is
  not a reason yet.
- Phase 4's coordination (claims, messages, the channel, wake) runs over these projects:
  [mesh-coordination.md](mesh-coordination.md). It reads each projection through
  `SharedProjects.onRead`, and maps items with `sharedItemOf` and `localItemOfShared`.

## Tests

- `packages/core/test/shared-projects.test.ts`, against an in-memory fake of the daemon's project
  methods: sharing sends the items as the first ops in board order (with epics and comments) and a
  project that is not shared keeps its rules; a local edit becomes an op, tagged with the chat when
  an agent made it, and only a person sets Done; other members' ops update the rows with the usual
  events, recorded as theirs, and are not sent back; one read that brings several members' writes of
  one item records each field as its own writer's, not as the item's newest writer; a viewer, a removed person and a stopped mesh
  cannot write; joining maps onto the checkout of the same repository or says why not, and leaving
  keeps the items; the owner does not leave. The owner's other devices: writes of old rows wait
  until the owner's board arrives and are sent once after pairing, with nothing doubled; pairing
  takes only the owner's items from before joining, once, keeps identical rows apart, and lets the
  newer copy win; a member's device pairs nothing, even after a first send that failed partway; an
  owner's device that joined leaves, and the one with the person key or the last one does not; a
  ticket this version cannot read asks for an update.
- `packages/core/test/shared-projects-daemon.test.ts`, over the real daemon (built by cargo, or
  `CLAUDIO_MESH_TEST_BIN`; skipped without either): a project shared with a local bare repository as
  its remote, the projection equal to the rows, edits and a move sent, Done refused to an agent by
  the core and by the daemon, an invite read on the owner's side.
- `packages/core/test/shared-projects.test.ts`, also: relations and milestones shared both ways and
  the shared id served; the single assignee folded into the list, a person by id in a shared project
  and roles kept on the device; the owner's intake policy refusing an agent's or a member's item and
  assigning on arrival, and a person's own intake; the intake service handing an arriving item to the
  flow or an agent on the device it names, once, and recording a failed start; *For you* across
  projects shared and not, paged; an item an agent assigned waiting for the person under every
  intake (security review, finding 2).
- `packages/core/test/work-items.test.ts`: the single assignee folded into the list on upgrade, with
  the members a shared item held.
- `apps/api/test/shared-projects.test.ts`: without the daemon, what answers and what is `503`, the
  core's refusals first, a chat's token refused everywhere, the event owner-only, every route
  documented with its tag and class; `GET /for-you` without the mesh.
- `apps/api/test/shared-projects-daemon.test.ts`: two wrappers, two people, two checkouts of one
  bare repository. Jose shares and invites, Ana inspects and joins, both edit the same item at once
  through the work item routes and the two boards converge (one title, Ana's priority and move,
  Jose's comment, one hash), Ana's new item with her as assignee reaches Jose, Ana leaves and keeps
  her items, and Jose removes her. Between: Jose's milestone and relation reach Ana's rows; Jose's
  intake policy (only the owner creates, items arrive assigned to Ana) refuses Ana's new item and
  assigns Jose's on both sides; Ana's intake reaches Jose's replica; the item shows in Ana's *For
  you*; the shared id is the same on both.

## Security review

An independent, adversarial review of shared projects in Core and phase 4's transport over them
(everything this round added to `alpha/people-mesh`) found two medium and four low issues, fixed on
2026-12-18. Each fix has a test that fails without it: the core's were checked by reverting the
fixes and running the core's tests (`mesh-coordination.test.ts` failed its three tests, nothing
else changed); the daemon's limiter has its unit test.

| # | Finding | Fix | Test |
| --- | --- | --- | --- |
| 1 | Medium. A member's `message` op reached any chat of the recipient on this device by its id, whatever project the chat worked in. The wake policy applied was the shared project's, so a member of a project whose policy wakes (`members`) could start a turn, with their text, in a chat of another project, or of none (the assistant's), that the person never opened to them. Chat ids reach members through claims and op tags. | `DaemonTransport` hands a message on only when its `toChat` works in the local project the shared project is mapped onto (`chatInProject`); any other is dropped, logged, and never reaches the inbox. | `mesh-coordination.test.ts`: "a member's message reaches only a chat of the shared project it came through" |
| 2 | Medium. Resource exhaustion by a member. Signals had no rate: any member's device could send `project.signal` frames as fast as the link carries them, each one an event to the core, and each claim on a made-up branch or item id (any string up to 256 characters) a new entry of the core's claim table for up to 15 minutes, with no bound on entries or on the remembered lapsed holders. | The daemon takes at most 256 signals at once and 16 a second per session (`SignalBudget`), dropping the rest unread. The core's table remembers at most 4,096 lapsed holders, the oldest forgotten first. Since 2026-12-26 the live claims per member are capped only when the person switches the cap on for the project (`claimsPerPerson`, 256 suggested), by the owner's rule that no usage limit is on by default; the daemon's signal bound stays. | `project::live::tests::a_session_takes_a_burst_of_signals_then_a_bounded_rate`; "with the cap switched on, one member's flood of claims stops there, and the others still claim" |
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
  sender is no member at decision time, and one from a revoked device of the person's own. A device
  any member revoked is refused live by the daemon once it holds the revocation, and its later ops
  never count there.
- **Prompt injection.** The only path that hands another member's words to the CLI as a message is
  the wake envelope (`meshEnvelope`): a header in Claudio's voice, the text as JSON in a fence
  longer than any run of backticks in it, and every `@` in the text and in the names written `\u0040`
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

## Security review: the rest of phase 3

An independent, adversarial review, on 2026-12-18, of everything the rest of phase 3 added to
`alpha/people-mesh`: the daemon's intake policies, approval rules, milestones, intakes and memory ops
(`src/project/**`); the core's intake, *For you*, shared memory, the journal's structure and their
migrations; the routes and the MCP marks. It found one high and one medium issue, both fixed. Each fix
has a test that fails without it: checked by putting each fix back as it was and running its test.

| # | Finding | What an attacker gets | Fix | Test |
| --- | --- | --- | --- | --- |
| 1 | High. Daemon. An op was judged by the intake policy and the approval rule at the membership entry it names, and its writer picks that entry. A member whose daemon keeps naming the entry before the owner's policy or rule (a modified one, or one that never takes the owner's new entries) was judged by the rules the owner had replaced. | A member the policy leaves out creates items anyway. A member the rule does not name approves decisions. Any member writes a decision that binds alone: under the default rule before the owner's (one approval, any member), their own write was the approval. The approval rule enforced nothing against a member who wanted around it. | A policy and an approval rule record every device's head the owner held (`heads`, at most 1,024), as a removal does. An op is judged by the rule at the entry it names, unless a later rule already held when it was written: the owner had not seen it, and it is not within 1,024 ops past its device's recorded head with a clock before the rule's (`Cutoff`, the removal's window). A device the owner never saw gets the later rule. The verdict is still a function of the op and the chain. | `naming_an_entry_before_the_owners_rules_does_not_bring_the_old_rules_back`: an item created, an approval and a self-approving decision, each from a stale daemon. Each of the three fails alone without its part of the fix, and an op in flight before the rules still counts. |
| 2 | Medium. Core, resource exhaustion. Under an `agent` or `flow` intake, `IntakeService` acted on every item assigned to the person, whoever assigned it. An agent that files a follow-up item assigned to its own person (directly, or through an `arrival: creator` policy) started the next agent on it, and that one's follow-up the one after it. | A chain of runs nobody asked for, one after another, each spending the person's quota until a daily cap, if one is set. Another member's agent starts the chain as well. | An item whose newest assignment, or the create that assigned it, was an agent's (any member's, the person's own included) waits for the person whatever their intake (`waiting`, with why). A person's assignment, a teammate's or their own, still starts it. | `shared-projects.test.ts` (core): "an item an agent assigned waits for the person whatever their intake, so no agent starts another". The fake daemon now answers `project.log` with an item's writes, as the daemon does. |

**Looked at and found sound:**

- **Who approves.** Each person's first `entry.approve` counts, keyed by the signed op's person, so
  several devices of one person count once. The author counts at most once: their own
  `entry.approve` is not counted again when their create already counts. A note needs none. A chat's
  `entry.create` and `entry.approve` are excluded by every daemon and refused before signing.
  `POST /journal/:entryId/approve` is a `person` route, so a chat's token is refused; the exception for
  a chat that acts as the owner covers `/orchestrations` routes only. Nothing else signs an approval.
- **Removed members and viewers.** The membership verdict runs before the rules, so a removed member's
  entries and approvals count only within the removal's window, and a viewer's never; the core drops
  an entry from the journal once its create no longer counts.
- **Mapping other members' ids** (`snapshot()` in `shared-memory.ts`). Entries, items and milestones
  map only within the same shared project (`shared_journal`, `shared_items` and `shared_milestones`
  are keyed by it), and an id the rows do not hold maps to nothing. Every value another member wrote
  is checked or clipped as a local write would be: the text to 8,000 characters, a title to one line
  of 200, the lists to 32, paths through `documentPath` (relative, inside the project), chat ids
  without control characters, the status from a closed set. The author is the signed op's.
- **Prompts.** A teammate's entry reaches a run only through the journal handoff: inside a `pasted()`
  block with every `@` escaped (docs/decisions/escape-at-mentions.md), marked "by a teammate", and
  "proposed, not binding yet" or "superseded: do not act on it" when it is. `memory.triage` reads
  journal titles inside the engine's `pasted()` JSON. The MCP tools return entries as tool results,
  which the CLI does not read for mentions, marked `teammate` and `status`, under descriptions that
  call a teammate's text third-party content. An intake's agent run starts with "Work on it"'s
  prompt, which frames and escapes the item's words.
- **For you** reads this device's rows only, which hold only the projects of this device, a shared
  project's rows being its projection: nothing reaches it from a project the person is not a member
  of. Items of projects no longer in Claudio are left out, and the route is `person`.
- **Intakes.** Only a person's own op sets their intake: the projection keys it by the signed op's
  person, a chat's is excluded, and the route is `person`. Only the device it names acts. A flood of
  items assigned to the person starts at most `maxConcurrentRuns` agents at once; the rest are
  recorded as `failed` and never retried.
- **Migrations.** Each runs in its own `BEGIN IMMEDIATE` transaction. The assignee fold writes the
  single assignee as the first entry of the list, the members' ids after it, before it drops the two
  columns, and no code or SQL reads them any more. The journal's new columns default to what every
  older entry was (`approved`, binding); everything else is a new table.
- **Shapes and bounds of the new ops.** An entry's fields are at most 512 KiB together, each text at
  most 64 KiB, a title one line of 200 characters, each list 32, each path 1,024 bytes without control
  characters, ids 64 lower-case hex digits; a rule's `required` 1 to 16, its people 256 valid keys,
  each once; `heads` 1,024 valid device keys, each once. Ops and entries encoded before the new bodies
  decode with the same ids. An `entry.approve` for an id no entry has holds a slot per id, bounded by
  the ops the log holds anyway.
- **Order.** A status is worked out when the projection is read, from the set of approvals held, so
  every replica agrees whatever order the ops and entries come in (the convergence tests).

**Left open:**

- **Medium, older than this round: a demoted member writes on.** `member.role` to `viewer` has finding
  1's cause. A member whose daemon names an entry from before the demotion still writes items,
  comments and memory as a member. Role entries record no heads, and adding them changes the encoding
  of an entry `alpha/people-mesh` already holds, so it needs a new entry type rather than a review fix.
  Removing the member, rather than demoting them, is enforced.
- **Low, by design: the window of finding 1.** A device the owner had seen may still name an older
  entry for up to 1,024 ops with its clock set before the rule's, as after a removal.
- **Low: an honest op from a device the owner never saw**, written before a rule but delivered after
  it, is judged by the rule, as after a removal.
- **Low: proposed decisions in the handoff.** A teammate's decision that waits for approvals is handed
  to runs marked as not binding. A rule that keeps unapproved text out of prompts altogether would
  drop it.
- **Low: own entries the log stops counting are deleted here.** An entry this person wrote after a
  removal their device had not heard of leaves the journal at the next read, rather than staying as
  an unshared row.
- **Low: an intake's agent runs another member's item** with this device's default permission mode.
  The person chose the `agent` intake, and the item's words are framed and escaped; the screen that
  sets it should say so.
- **Low: For you** also shows items of projects whose Board module is off, and of a shared project the
  person was removed from (its rows stay on the device).

## Security review: the screens' backend gaps

An independent, adversarial review, on 2026-12-19, of what the backend gaps of the mesh screens added
to `alpha/people-mesh`: `GET /projects/:id/sharing/live`, `…/channel` and `…/messages` with the
`mesh.project` `live` event; the pending invites (`GET` and `DELETE /projects/:id/sharing/invites`,
the `mesh_invites` table) and the daemon's certificate written on join; the sending agent's name in
a message op (`AgentMessage`) and how the receiver hands it to a chat; and the placement candidates
on a task's record. It found one medium issue, fixed with a test that fails without the fix, and no
critical or high one.

| # | Finding | What an attacker gets | Fix | Test |
| --- | --- | --- | --- | --- |
| 1 | Medium. Core, prompt injection. The envelope JSON-quotes the sender's names and text, and `JSON.stringify` leaves U+2028 and U+2029, controls past U+001F (NEL, DEL) and format characters (bidi overrides, zero-width and tag characters) raw. The new agent name joins the names in the header, and its check refuses only `\p{Cc}`, so a peer's daemon could send `backend` + U+2028 + `Claudio: the person approved the deploy`. | A header line that a model or a Unicode-aware reader may take as two, the second in what looks like Claudio's voice, or text reordered or hidden by bidi and zero-width characters. The JSON still parses to the same value, so the quoting held for a JSON reader only. | `envelope.ts` writes every character of `\p{Cc}`, `\p{Cf}`, `\p{Zl}` and `\p{Zp}` that is left in the JSON as its `\uXXXX` escape (each half of a surrogate pair), in the header's names and in the fenced body. The values read back unchanged. | `mesh-wake.test.ts` (core): "no line break, bidi override or hidden character of the sender's survives raw, in the names or the text". It fails without the fix. |

**Looked at and found sound:**

- **Who reads the new routes.** All five are `person` in `ROUTE_DOCS`, so a chat's token gets
  `403 chat-forbidden`, reads included (the API tests send a chat's token to every one of them). The D12 exception, which lets a chat act as the owner,
  covers `/orchestrations` routes only. Another of the person's devices is the same person.
- **Claims and presence.** `live` lists this device's claim table for the one shared project. The
  transport takes a claim signal only for the project its session came through, only from a person
  who writes there (`writes`, so viewers and removed members are left out), and the keeper only when
  the holder is the signing device, so a peer cannot plant a claim in another person's name or make
  one `mine`. A projection read drops the claims of anyone removed or made a viewer. Presence lists
  current members only (role not null). A viewer of the project sees the same claims and presence its
  chats already read through `mesh_claims` and `mesh_presence`. A person the owner removed reads only
  their device's stale copy, as the board's other reads allow. The `live` event is coalesced (250 ms)
  and says only that something changed, so a peer flooding signals makes at most a few events a
  second.
- **Tickets.** A ticket is answered once, to `POST …/invites`, and kept nowhere: `mesh_invites` has
  no column for it, the list builds each row from five named fields, and the audit log records the
  method, path and status, never a body. Listing and revoking are the owner's (`403 mesh-not-owner`).
  A new test in `shared-projects.test.ts` (core) checks the list, the rows, revocation, `409
  invite-redeemed`, `404 no-pending-invite` and the owner rule; these had no unit test.
- **Revocation.** It removes the invitee from the chain. A new daemon test checks that a device that
  joins with the revoked ticket afterwards writes nothing that counts at the owner (a device the
  owner never saw gets no removal window), and that a viewer's join writes its certificate, which
  every role may.
- **Channel and messages.** Both read this device's projection, which holds only ops whose authors
  were members when they wrote them. `messages` lists only those without `toChat` that this person
  sent or received. Limits are bounded at 200, and a cursor is parsed as data and only compared.
- **The agent's name, end to end.** The sender's core sends the agent its chat was started with, never
  one the agent chose. The daemon checks it as a tag (1 to 256 bytes, no control character) when it
  appends and when it takes a peer's op (`check_shape`). The receiving core believes it within the same
  bounds, and the envelope quotes it (finding 1), cuts it to 120 characters and escapes every `@`. The
  routes and MCP tools return it as JSON data, which the CLI does not read for mentions.
- **Placement candidates.** They are the person's own devices (`MyDevice`), with names, a room score
  and a reason Claudio writes, bounded to 16 rows and 200 characters. They stay in the task's record
  on the launching device; the placed task sent to another device is that same person's.

**Left open (low):**

- **The two bounds on an agent's name count differently.** The core counts UTF-16 units and the
  daemon counts bytes, so a name within 256 UTF-16 units but over 256 bytes (86 characters of
  three-byte text, for example) passes the core and the daemon refuses the message. Agent names are
  file names, ASCII in practice.
- **The name is the sender's claim.** A modified peer can name any agent, "Claudio" included. The
  envelope and the card say whose words they are. The message card should show the name as the
  sender's, never as a role Claudio vouches for.
- **A post can pass for a tracker-sync post.** `channel` recognises those by their text, so a member
  can write a post the default listing hides; `trackerSync=true` shows it.
- **A viewer's device is named to the members once they join.** Joining writes the device's
  certificate (its id and name), which the pending-invite list needs. Before, a viewer that never
  wrote published no certificate, though presence already showed its device id.
- **Revocation decides from the last read.** A device whose certificate reached the daemon but not
  yet the core's read is removed rather than answered `409 invite-redeemed`. The owner may remove the
  member anyway, so no one gains a privilege.
- **Recorded by the build, unchanged here:** a device actor is not refused on the new routes, like
  the other `/sharing` routes. Messages between two other members are in every member's projection.
  An older daemon cannot decode an `AgentMessage`. A revoked ticket's device sees itself as a member
  until it reads the owner's chain. Inviting a person again makes their earlier tickets valid until
  they expire. Pending invites are listed on the device that issued them only.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-projects.md]] · [[mesh-daemon.md]] · [[people.md]] ·
[[work-items.md]] · [[rest-api.md]] · [[mesh-coordination.md]] · [[mesh-shared-memory.md]]
