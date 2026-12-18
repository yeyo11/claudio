---
created_at: 2026-12-19T01:00:00Z
updated_at: 2026-12-19T01:00:00Z
tags:
    - mesh
    - shared-projects
    - trackers
    - work-items
    - api
    - feature
---
# External trackers on shared projects

Phase 5 of the [people, machines and shared projects plan](plans/people-projects-mesh.md) (§9,
§13 item 6): the issue trackers Claudio already syncs a project with ([trackers.md](trackers.md):
GitHub Issues, GitLab Issues, YouTrack) work on a [shared project](mesh-shared-projects.md), whose
items are the projection of the members' op log. A2A stays out of scope (the plan's "only if asked").

There is no screen yet. Everything is reached through the tracker routes as before and the two
routes below.

- Code: `packages/core/src/trackers/mesh-sync.ts` (the rules, pure functions over the projection),
  `packages/core/src/trackers/mesh-bridge.ts` (`MeshTrackerSync`, which keeps them on a device), the
  `shared` route of `TrackerSyncService` and the `importer` door of `TrackerImportService`, and
  `apps/api/src/routes/mesh-trackers.ts`.
- Not touched: a project that is not shared. `route()` answers null for it and `importer()` resolves
  at once, so its import, link, sync and merge run exactly as before.

## One sync owner per shared project and tracker

Each tracker of a shared project is synced by one device: a device of a member (owner or member, not
a viewer) that has that tracker configured for its checkout of the project and switched on in
`trackers.json`. Only that device imports from the tracker and writes to it, so two members never
double-sync, and its credentials are the only ones used.

- **The record is an op.** A device takes the sync with a post of the project's channel whose text is
  `claudio:tracker-sync/v1` on the first line and `{"tracker":"youtrack","action":"own"}` after it;
  `release` gives it up. The device and the person are the post's author, which the daemon took from
  the signed op, never from the text. The plan's op set has no project settings op, and a post is
  the op every member already accepts from every other: nothing in the daemon changes.
- **Who it is.** Over the channel in the projection's order, the newest record per tracker names the
  owner (`syncOwners`). A record counts only when a person made it (a post tagged with a chat is an
  agent's, never the device's say) and while its person writes in the project.
- **Handover.**
  - *Leaves*: a device leaving the shared project posts `release` first (`beforeLeave`).
  - *Revoked*: a device the person's own device list shows revoked owns nothing; the person's other
    device takes over. Other members learn it from the stale threshold below or from that takeover.
  - *Removed*: a member removed, or made a viewer, owns nothing from the next read on.
  - *Off*: the owner says it again every 8 hours while it runs (`OWNER_RENEW_MS`). A record older than
    24 hours (`OWNER_STALE_MS`) is stale and names nobody.
  - *Taking*: after each read of the projection and every 10 minutes, a configured device that sees no
    owner (or a stale one) waits a random 0–3 s, reads again and posts `own` if still nobody holds it.
    Two devices that post at once both write a record; the newer wins on every device, and the other
    stops writing from its next read.
  - *By hand*: `POST /projects/:id/sharing/trackers/owner` takes the sync onto this device whoever
    held it.
  - A device whose tracker is no longer configured, or another one, posts `release` for what it held.
- **Channel screens** leave these posts out: `isTrackerSyncPost(text)` tells them.

## Imports become ops

- Only the owner imports (`POST /projects/:id/tracker/import`). On another device the import answers
  `409 not-sync-owner`, naming the owner's person and device. When nobody owns the sync and this device
  could, the import takes it first and goes on.
- The imported item is a local create, as today, and reaches the log through the shared projects'
  usual path as `item.create`. That op is **tagged `tracker:<id>`** (`tagOf`), and so is the `item.set`
  of its issue that follows. On other devices an op with that tag is written into the rows as
  Claudio's own act (`system`, with the member's `person`), not an agent's.
- What the owner later learns from the tracker (each sync's outcome) is an `item.set` of the issue's
  field, tagged the same way.

## The issue is a shared field of the item

Each issue linked to a shared item is one field of it, named `ext` and 16 hexadecimal digits of the
SHA-256 of `tracker`, `scope` (lower case) and `key`, so two links never overwrite each other and an
item can carry several. Its value:

| Key | |
| --- | --- |
| `tracker`, `scope`, `key` | Which issue: the scope is the repository or the YouTrack project it came from |
| `externalId`, `url` | The tracker's own id and the issue's address |
| `title` | The issue's title when it was linked (untrusted text, as on any device) |
| `state`, `syncState`, `syncReason` | What the owner's last sync found and how it ended |

`null` is an issue that was unlinked. A device writes the links it makes or removes (`linkIssue`,
`unlinkIssue`, and an import), and the owner the outcome of each sync; every device writes what the
others set into its own `work_item_issues` rows, so the chips, the import's "already imported" marks
and the closing words of a change request work on every device. A value is another member's, so it
is checked when read: a field named after another issue, an address that is not http or https, a key
that could read as a flag or a reason no sync gives is left out. A link that never recorded its
repository (`scope` null) stays on its device.

The local rows' `syncedAt` is the time this device learnt the outcome: it is not shared, so the
owner's next write is not re-sent by every reader.

## Members' edits reach the tracker through the owner only

`TrackerSyncService` asks `route(projectId)`: `here` is whether this device owns the sync of the
project's tracker.

- **A move** to a mapped column on any device travels as an `item.move`. On the owner it is applied to
  the rows with a `workitem.moved` event, which the sync hears as it hears a local move: one write.
  On every other device the sync does nothing.
- **A merge** on another device: that device reads what the host says the change request closed, as
  today, and hands it to the owner in the item's `trackerask` field (`{id, column: 'done', merge:
  {host, closed}}`). It still works out `closedUnlinked` for its own change request row.
- **Sync again** on another device: the same field, naming the issue and the item's column.
- The owner does an ask once the item reads Done (a merge's move may arrive after its ask), with
  today's `merged` or `syncAgain`, and answers it in its own field, `trackerack<tracker>` (letters and
  digits of the tracker id), with the ask's id. A newer owner does what the old one left unanswered,
  and nothing twice. Only the newest ask of an item is kept: each asks for "the item's state now".
- **Scope.** The owner writes only to issues of the scope it configured itself. A member can share a
  link to any repository, but the owner's credentials are not lent to it: such a link is not written
  and reads `failed` with `forbidden` on its chip.

## Conflicts

Resolved as today's sync resolves them, and the rule holds over ops, so no decision record was
needed:

- The tracker never overwrites an item after the import; an item's column is told to the tracker,
  once per event, never retried, and a failure shows on the issue (`syncState`, `syncReason`) with
  **Sync again** as the only second attempt, now from any device.
- Two members editing the same field of the item meet the log's last-writer-wins, as any field.
- Two devices linking the same issue to two items at once: each issue field belongs to one item, and
  the unique index of `work_item_issues` keeps the first link a device learns of; the other item shows
  no chip there. A person unlinks one.

## Routes

| Method | Route | |
| --- | --- | --- |
| GET | `/projects/:id/sharing/trackers` | `SharedTrackerSync`: this device's own `tracker` (configured and switched on, or null), and per tracker the owner's device and person with their names, `me`, `since` and `stale` |
| POST | `/projects/:id/sharing/trackers/owner` | Takes the sync of this device's tracker. `409 no-tracker` |

Both are class `person` (a chat's token gets `403 chat-forbidden`, the read included), tag
`Shared trackers`, `404 not-shared` for a project that is not shared, and `mesh-<reason>` for the
daemon's refusals. [rest-api.md](rest-api.md#shared-trackers) lists them.

## Hooks added to the shared projects

Three small additive options of `SharedProjects` (`packages/core/src/shared-projects.ts`), nothing
else of it changed:

- `tagOf(event)`: the tag of an item's create when no chat made it (an import's `tracker:<id>`).
- `beforeLeave(projectId, meshProject)`: awaited before a device leaves; a failure does not stop the
  leave.
- In `actorOf`, an op tagged `tracker:` is written as `system` rather than `agent`.

## Known gaps

- **Moves made while nobody owns the sync** (between a release and the next takeover, or while the
  owner is off) are not written when an owner comes back or takes over: today's rule is one write per
  event, and those events happened elsewhere. **Sync again** on any device writes them.
- **A takeover race** can let two devices write once each for an event that lands in the seconds both
  believe they own the sync. Writes are a set of a status (or a close), so the second finds it done
  and records `synced`.
- **Renewals accumulate** in the channel: three posts a day per tracker while its owner runs.
- **Revocation of another person's device** is learnt only when that person's own device takes over
  or the record goes stale.
- **The title of a link** is the one it had when linked: a later edit in the tracker is not followed,
  as today.
- No screen: the owner, the takeover and the asks wait for the shared board's design round.

## Tests

- `packages/core/test/mesh-trackers.test.ts`: the owner from the channel (newest record of a member
  who writes; an agent's, a viewer's, a removed member's and a revoked device's record name nobody; a
  release; the stale threshold), when a device takes, renews or releases, the record's format, the
  tag, the issue field (named per issue, checked when read), and the ask.
- `packages/core/test/mesh-trackers-bridge.test.ts`: two devices of two people over an in-memory log
  and one fake YouTrack. Jose's configured device takes the sync, Ana's cannot import, Jose's import
  is two ops tagged as the tracker's and reaches Ana with its id and address, Ana's move is written
  once with Jose's credentials and its outcome comes back to her, her merge is asked of Jose and done
  once, and when Jose's device stays quiet past the threshold Ana's takes over and imports. Leaving
  releases the sync and the other device takes it at once; a project that is not shared is not routed.
- `apps/api/test/mesh-trackers-daemon.test.ts`: two cores on loopback over the real daemon and the e2e
  suite's fake `youtrack-app`. Jose's device takes the sync, Ana joins with YouTrack configured and it
  stays Jose's, Ana's import is `409 not-sync-owner`, Jose imports, Ana sees the item with its issue,
  and Ana's move writes YouTrack once, by Jose's device, with the outcome on Ana's issue.
- `apps/api/test/mesh-trackers.test.ts`: the routes without the daemon, a chat's token refused, both
  documented with their tag and class.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-shared-projects.md]] · [[trackers.md]] ·
[[mesh-coordination.md]] · [[mesh-projects.md]] · [[rest-api.md]] · [[work-items.md]]
