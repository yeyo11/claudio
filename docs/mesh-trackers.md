---
created_at: 2026-12-19T01:00:00Z
updated_at: 2026-12-26T22:00:00Z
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
  `claudio:tracker-sync/v1` on the first line and, after it,
  `{"tracker":"youtrack","action":"own","scope":"PROJ","host":"https://yt.example","manual":false}`;
  `release` gives it up. `scope` is what the owner syncs (checked against the tracker's grammar),
  `host` where the tracker lives (YouTrack's address, the code host's origin), and `manual` says a
  person took it by hand. The device and the person are the post's author, which the daemon took
  from the signed op, never from the text. The plan's op set has no project settings op, and a post
  is the op every member already accepts from every other: nothing in the daemon changes.
- **Who it is.** Over the channel in the projection's order (`syncOwners`). A record counts only when
  a person made it (a post tagged with a chat is an agent's, never the device's say), from a device
  not known revoked, while its person writes in the project. While a tracker is held (its last
  counted record is within the stale threshold of the next one):
  - an `own` counts from the holding device, from the **shared project's owner**, or for the **same
    scope and instance** (a handover between devices that sync the same thing). Another member cannot
    take the sync away for another scope or instance;
  - a `release` counts only from the holding device or the shared project's owner.

  A device posts `own` only when its record would count (`wouldCount`), so an ignored take is not
  posted again and again.
- **Handover.**
  - *Leaves*: a device leaving the shared project posts `release` first (`beforeLeave`).
  - *Revoked*: a device the person's own device list shows revoked owns nothing; the person's other
    device takes over. Other members learn it from the stale threshold below or from that takeover.
  - *Removed*: a member removed, or made a viewer, owns nothing from the next read on.
  - *Off*: the owner says it again every 8 hours while it runs (`OWNER_RENEW_MS`). A record older than
    24 hours (`OWNER_STALE_MS`) is stale and names nobody.
  - *Unresponsive*: an owner that leaves an ask about its tracker unanswered for 30 minutes
    (`ASK_TIMEOUT_MS`, counted from the later of the ask and the owner's last record) is stale too,
    for a device of the same scope and instance: an owner that claims the sync and syncs nothing does
    not keep it.
  - *Taking*: after each read of the projection and every 10 minutes, a configured device that sees no
    owner (or a stale one) waits a random 0–3 s, reads again and posts `own` if still nobody holds it.
    Two devices that post at once both write a record; the newer wins on every device, and the other
    stops writing from its next read.
  - *By hand*: `POST /projects/:id/sharing/trackers/owner` takes the sync onto this device for the
    same scope and instance, or anywhere when the person is the shared project's owner (`409
    sync-held` otherwise). Every change of who syncs is a `mesh.project` event (`change: 'trackers'`)
    on every device that reads it, the shared project owner's included.
  - A device whose tracker is no longer configured, or another one, posts `release` for what it held.
- **Channel screens** leave these posts out: `isTrackerSyncPost(text)` tells them.

## Imports become ops

- Only the owner imports (`POST /projects/:id/tracker/import`). On another device the import answers
  `409 not-sync-owner`, naming the owner's person and device. When nobody owns the sync and this device
  could, the import takes it first and goes on. Keys are checked before any of this: a malformed
  request is `400` and takes nothing.
- The imported item is a local create, as today, and reaches the log through the shared projects'
  usual path as `item.create`. That op is **tagged `tracker:<id>`** (`tagOf`), and so is the `item.set`
  of its issue that follows. On other devices an op with that tag is written into the rows as
  Claudio's own act (`system`, with the member's `person`) only when its author is the tracker's
  current sync owner (`trackerAuthor`); anyone else's is an agent's.
- **The owner's intake policy** ([mesh-shared-projects.md](mesh-shared-projects.md#intake)) judges an
  import as the importing person's own create: the import route is a person's (a chat's token is
  refused), so the `tracker:` tag is attribution, not an agent. The daemon leaves that tag out of the
  `agents` rule (`op::by_agent`), and the core checks the import as a person's create first. So an
  import counts where agents may not create, is refused where the policy leaves its person out (the
  sync owner who may not create cannot import), and arrives assigned as the policy says, to every
  person named. On the other devices it is Claudio's act (`system`), so an `agent` or `flow` intake
  takes it as it takes a person's assignment.
- What the owner later learns from the tracker (each sync's outcome) is an `item.set` of the issue's
  field, tagged the same way.

## The issue is a shared field of the item

Each issue linked to a shared item is one field of it, named `ext` and 16 hexadecimal digits of the
SHA-256 of `tracker`, `scope` (lower case) and `key`, so two links never overwrite each other and an
item can carry several. Its value:

| Key | |
| --- | --- |
| `tracker`, `scope`, `key` | Which issue: the scope is the repository or the YouTrack project it came from |
| `externalId`, `url` | The tracker's own id and the issue's address. A reader never takes the address: it builds it from the tracker, scope and key on the instance the owner's record names (`issueUrl`) |
| `title` | The issue's title when it was linked (untrusted text, as on any device) |
| `state`, `syncState`, `syncReason` | What the owner's last sync found and how it ended |

`null` is an issue that was unlinked. A device writes the links it makes or removes (`linkIssue`,
`unlinkIssue`, and an import), and the owner the outcome of each sync; every device writes what the
others set into its own `work_item_issues` rows, so the chips, the import's "already imported" marks
and the closing words of a change request work on every device. A value is another member's, so it
is checked when read: a field named after another issue, a scope the tracker could not have (GitHub
`owner/repo`, a GitLab group path, a YouTrack short name), a key outside its scope (a YouTrack key is
`<SHORT>-<n>` of the scope's own project, as the adapter reaches `/api/issues/<key>` whatever the
scope says), a key that could read as a flag, or a reason no sync gives is left out. At most 20 issues
of an item are read, and `linkIssue` refuses a 21st (`409`). A link that never recorded its repository
(`scope` null) stays on its device. A link an agent made carries its chat (or orchestration task) as
the op's tag.

The local rows' `syncedAt` is the time this device learnt the outcome: it is not shared, so the
owner's next write is not re-sent by every reader.

## Members' edits reach the tracker through the owner only

`TrackerSyncService` asks `route(projectId)`: `here` is whether this device owns the sync of the
project's tracker.

- **A move** to a mapped column on any device travels as an `item.move`. On the owner it is applied to
  the rows with a `workitem.moved` event, which the sync hears as it hears a local move: one write.
  On every other device the sync does nothing.
- **A merge** on another device is handed to the owner in the item's `trackerask` field (`{id,
  column: 'done', merge: {host, number}, atMs}`). The owner never takes the asker's word for it: it
  reads the change request from the host with its own access (`PullRequestService.mergeOnHost`), and
  closes only when the host says it merged, with what the host says it closed. A request the host
  says is not merged closes nothing; one it cannot read reads `closing-unchecked` on the issue, and
  **Sync again** decides. The asking device still works out `closedUnlinked` for its own row.
- **Sync again** on another device: the same field, naming the issue and the item's column.
- The owner does an ask once the item reads Done (a merge's move may arrive after its ask), with
  today's `merged` or `syncAgain`, and answers it in its own field, `trackerack<tracker>` (letters and
  digits of the tracker id), with the ask's id, tagged as the tracker's. An answer counts only when
  the log shows it was written, so tagged, by a device that owned the sync: a member's own write of it
  does not cancel the ask. A newer owner does what the old one left unanswered, and nothing twice.
  Only the newest ask of an item is kept: each asks for "the item's state now".
- **Scope.** The owner reads and writes only issues of the scope it configured itself, as the adapter
  reaches them (a YouTrack key of the scope's own project). A member can share a link to anything,
  but the owner's credentials are not lent to it: such a link is neither read nor written, and reads
  `failed` with `forbidden` on its chip. Since every write is preceded by a read of the issue in the
  owner's own scope, a link the owner did not make is verified by the tracker before it is written.
- **Budget: on by default.** By the owner's ruling 1 on the security review (2026-12-26), a limit on
  what other people can cause is on by default, and this one bounds what another member spends of the
  owner's tracker accounts. Two limits, in Settings → Connections → Trackers → Shared projects
  (`meshCalls` in `trackers.json`, `GET`/`PUT /trackers/settings`; `DEFAULT_MESH_CALLS`): tracker calls
  per item in an hour (6) and per member in an hour (60). A file of 0.26.1, with no `meshCalls`, reads
  both; the owner may change either, or switch it off with null, which is kept. They count a move (a column that flaps between In progress and In
  review) and an ask alike. Over a limit, the issue reads `failed` with `rate-limited`. One pass does at
  most 10 asks either way: that bounds one pass's work, not use. Every such write, and every refusal, is
  a log line naming the member who asked (`tracker sync audit: …`).

  **What switching them off risks.** With no limit, nothing of Claudio's stops a member whose column
  flaps, or whose device asks again and again, from making the owner's device call GitHub, GitLab or
  YouTrack for every move. Those services have rate limits of their own (GitHub's REST API allows an
  authenticated account a fixed number of requests an hour; GitLab and a YouTrack server set theirs),
  and they count against the **owner's** account, for every use of that account, not only the sync:
  once a member's flood reaches the service's limit, the owner's own `gh`/`glab` commands, imports and
  syncs, in every project, are refused by the service until its window resets, and a service may
  treat sustained bursts as abuse. Switching the limits on keeps a member's share of the owner's
  allowance bounded.

## Change requests of a shared project

Other members write a shared item's title, description and criteria, so a change request carries
them like an issue's text: every closing word's reference is put in backticks (`neutralizeClosing`)
and every `@mention` too (`neutralizeMentions`), whether or not the item links an issue. Its Linked
issue section names only links of the project's tracker scope here (`onlyScope`): a member's link to
another repository or YouTrack project is never written as `Closes`.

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
| GET | `/projects/:id/sharing/trackers` | `SharedTrackerSync`: this device's own `tracker` (configured and switched on, or null), per tracker the owner's device and person with their names, `me`, `since` and `stale`, and `rateLimited`: the issues on the project's items whose last sync failed with `rate-limited`, so the Tracker tab can say the owner's call budget ran out (decision 11.5 B) |
| POST | `/projects/:id/sharing/trackers/owner` | Takes the sync of this device's tracker: same scope and instance, or anywhere for the shared project's owner. `409 no-tracker`, `409 sync-held` |

Both are class `person` (a chat's token gets `403 chat-forbidden`, the read included), tag
`Shared trackers`, `404 not-shared` for a project that is not shared, and `mesh-<reason>` for the
daemon's refusals. [rest-api.md](rest-api.md#shared-trackers) lists them.

## Hooks added to the shared projects

Small additive options of `SharedProjects` (`packages/core/src/shared-projects.ts`), nothing else of
it changed:

- `tagOf(event)`: the tag of an item's create when no chat made it (an import's `tracker:<id>`).
- `trackerAuthor(meshProject, author)`: whether an op tagged `tracker:` came from that tracker's
  current sync owner; `actorOf` writes such an op as `system`, any other as `agent`.
- `beforeLeave(projectId, meshProject)`: awaited before a device leaves; a failure does not stop the
  leave.

## Start-up and reads

- Until the bridge is built, the tracker sync treats every project listed in `shared-projects.json`
  as shared and synced elsewhere (`NOT_READY_ROUTE`): nothing is written from this device for it, and
  nothing is asked.
- The bridge reads a shared project's projection itself, since a read the shared projects made may
  predate this device's last append, but once per change of the log (the daemon's `project.changed`
  and its own appends): every look of a pass, a route and the takeover share it.

## Known gaps

- **Moves made while nobody owns the sync** (between a release and the next takeover, or while the
  owner is off) are not written when an owner comes back or takes over: today's rule is one write per
  event, and those events happened elsewhere. **Sync again** on any device writes them.
- **A takeover race** can let two devices write once each for an event that lands in the seconds both
  believe they own the sync. Writes are a set of a status (or a close), so the second finds it done
  and records `synced`.
- **A malicious member** can still disturb who syncs within the rules: take a sync nobody holds for a
  scope of their choosing and answer asks without doing them. Nothing they do reaches another
  scope with the owner's credentials, and the shared project's owner can always take the sync back
  (their record always counts) or remove the member.
- **The audit is a log line**, not a table: who asked for each write is in the core's log.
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

## Security review

An independent review of this phase found one high, five medium and six low issues, fixed on
2026-12-19. Each fix has a test, named below. They were checked by reverting every fix at once
(keeping the new names) and running the core's tests: each finding's tests failed, except two that
test additions the revert left in place (the scope grammar, and an unresponsive owner going stale),
which the finding's other test covers.

| # | Finding | Fix | Test |
| --- | --- | --- | --- |
| H1 | High. The scope check compared only the scope field, but the YouTrack adapter reaches `/api/issues/<key>`: a field with `scope: "PRJ", key: "SECRET-5"` made the owner read and write an issue of another YouTrack project and leaked its state back. | `keyInScope`: a YouTrack key must be of the scope's own project. Enforced when a field or an ask is read (`readExternals`, `readAsk`), when a link is sent (`externalOf`) and again in `syncIssue` before any call: such a link is `forbidden`, neither read nor written. | `mesh-trackers.test.ts` "H1: …"; `mesh-trackers-bridge.test.ts` "H1, M2: a member's link to an issue outside the owner's scope is never read nor written…" |
| M1 | Medium. Any member could release the sync, or take it for any scope. | Records carry `scope` and `host`. A `release` counts only from the holder or the shared project's owner; while held, an `own` counts only from the holder, the shared project's owner, or for the same scope and instance. An owner that leaves an ask unanswered 30 minutes is stale for a device of the same scope. | "M1: a member cannot release, nor point at another scope…"; "M1: a forged owner that answers no ask loses the sync…"; bridge "L2, M1: …" |
| M2 | Medium. The owner acted on links and merges another member asserted. | Every write is preceded by a read in the owner's own scope (H1), so a link is verified by the tracker before it is written. A merge is confirmed with the host (`mergeOnHost`), and what it closed is the host's word, not the asker's. | bridge "H1, M2: …"; "M2: a merge asked of the owner closes nothing until the host confirms…" |
| M3 | Medium. `linkedIssueLines` wrote `Closes <scope>#<key>` for any scope a member shared, and a shared item's text reached a change request with closing words and mentions intact when it linked no issue (pre-existing). | Scopes are checked against each tracker's grammar (`validScope`). A shared project's change request names only links of the project's tracker scope (`onlyScope`), and its title, description and criteria pass `neutralizeClosing` and `neutralizeMentions`. | "M3: a scope must be one the tracker could have"; "M3: a shared project's change request names only links of its own scope…" |
| M4 | Medium. Other members could exhaust the owner's account: asks and flapping columns had no bound. | `RateBudget`: 6 calls per item and 60 per member an hour, for moves and asks; 10 asks a pass. | "M4: a budget takes so many per key…"; bridge "M4: a member's flapping column…" |
| M5 | Medium. Issue fields per item were unbounded, and a conflicting link was logged at every pass. | 20 issues per item when read and in `linkIssue`; a link that cannot be written is logged once. | "M5: an item carries at most twenty issues…"; bridge "L6: …" (the 21st `linkIssue`) |
| L1 | Low. Any member's op tagged `tracker:` was written as `system`. | Only the tracker's current sync owner's (`trackerAuthor`). | bridge "L1: an op another member tags as the tracker's is an agent's…" |
| L2 | Low. A manual takeover recorded neither scope nor instance and told nobody. | The record carries both and `manual`; a change of owner is a `mesh.project` event `trackers` on every device. | bridge "L2, M1: …" |
| L3 | Low. A malformed import could take the sync before its keys were checked. | `importer` runs after the keys validate. | bridge "L3: a malformed import is refused before…" |
| L4 | Low. A link's address was the member's word. | Readers build it from tracker, scope and key on the owner's recorded instance (`issueUrl`). | "L4: a link's address is built from…"; bridge "H1, M2: …" |
| L5 | Low. No record of who asked for a write; an agent's link carried no tag; a member's answer could cancel others' asks. | An audit log line per write and refusal names the member; an agent's link carries its chat; an answer counts only when written, tagged, by a device that owned the sync. | bridge "M4: …" (audit lines); "L5: a member's own answer to an ask does not cancel it…" |
| L6 | Low. Before the bridge existed a shared project synced as a local one, and each pass doubled the reads of the projection. | `NOT_READY_ROUTE` for projects in `shared-projects.json` until the bridge runs; one read per change of the log. | bridge "L6: before the bridge runs, a project shared on this device writes nothing…" |

## Related

[[plans/people-projects-mesh.md]] · [[mesh-shared-projects.md]] · [[trackers.md]] ·
[[mesh-coordination.md]] · [[mesh-projects.md]] · [[rest-api.md]] · [[work-items.md]]
