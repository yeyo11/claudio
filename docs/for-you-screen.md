---
created_at: 2026-12-19T23:30:00Z
updated_at: 2026-12-20T23:30:00Z
tags:
    - mesh
    - for-you
    - web
    - feature
---
# For you: the screen

What waits for the person across every project, shared or not: what is assigned to them, what waits
for their decision or review, what mentions them, and the proposed decisions of shared projects they
may approve, and the messages members wrote to them rather than to a chat. The backend is `GET /for-you` ([mesh-shared-projects.md](mesh-shared-projects.md),
"For you"); this page is the screen the owner chose in the mesh design round (decisions 7.1–7.5 and
9.2 C of [design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)).

## Where it lives (7.1 A + C, 7.5 A)

- **A view of Tasks**, `/tasks/for-you` (`apps/web/src/pages/tasks/ForYou.tsx`), beside Board, List
  and Milestones in the view switch, which carries the count (`total`) as a `.segment-count`.
- **A Home widget**, `forYou` (`pages/dashboard/widgets/forYou.tsx`), in the default layouts of both
  Homes at the head of the wide column, under the stat tiles and above "In progress" (it is among the
  first things seen). On a project's Home it lists that project's entries only. It draws
  nothing while nothing waits, so a Home with nothing owed looks as before, and the phone's Home shows
  it the same way. The Tasks view says the positive empty state ("Nothing waits for you").

## A row (7.3 A, 7.4)

The item's key, title, project (with "shared" for a shared one) and time; one reason, by a fixed
priority (approve a decision › decide › message › review › mention › assigned), as an idle badge on the meta line, and "+n" for
the others with all of them in its tooltip (GitHub's notification reasons). The row opens the item, or
the project's journal for a decision. Then:

- **The reason's action.** Approving a decision is done inline (`POST /journal/:entryId/approve`).
  The others are verbs that open where the act is done: Decide, Review, Reply.
- **On a phone** the reason's action and Snooze fold into one trailing `⋯` sheet, so a row keeps the
  height of its text (about 70 px) and its target is 44 px.
- **Snooze** (a `Menu`, a `Sheet` on a phone): until tomorrow at 9:00, until next Monday at 9:00, or
  for a week, in the person's own time. `POST /for-you/snooze {key, until}`; the toast offers Undo
  (`DELETE /for-you/snooze/:key`). Snoozes are the person's, kept on this device; `GET /for-you` leaves
  snoozed entries out and counts them in `snoozed`, which the page's subtitle and its empty state say.

## Grouping (7.2)

A `Segmented` switch: by reason (the default, groups named by the action owed, in priority order), by
project (in the order of each project's newest entry, "shared" beside a shared one), or by time (one
list with no heading). The choice is `?group=` in the address. "Show more" raises the read's limit by
50 (up to 200) rather than paging, so the groups stay whole.

## The new reason (9.2 C)

`approve`: a proposed decision or memory entry of a shared project that this person may approve.
Such an entry has `key: entry:<id>`, `item: null` and the `JournalEntry` in `entry`. Every other
entry is a work item, `key: item:<id>`.

## Messages (defect 1 of the run between two people)

`message`: a member, or an agent of theirs, wrote to the person rather than to a chat
([mesh-coordination.md](mesh-coordination.md#messages-to-a-person)). The entry has
`key: message:<id>`, `item: null`, `entry: null` and the `SharedProjectMessage` in `message`; every
entry now carries its `projectId`. The row's title is the message's first line and its badge
"Ana wrote to you"; it opens `/tasks/for-you?message=<id>`, where `MessageDialog`
(`for-you/MessageDialog.tsx`, a `Sheet` on a phone) shows:

- the sender's words as written, apart on a rail, with their agent's name when an agent wrote it;
- **Send reply** (the primary action): `POST /projects/:id/sharing/messages` to the sender's person,
  to the same server For you reads; the row leaves at once;
- **Open a chat about it**: a new chat in the project's directory, its first prompt "Ana wrote to me
  in Board:" and her words quoted with every `@` escaped, which the person edits before sending.

The bell's notification of a new message (kind `message`, "Ana wrote to you" or "Ana's agent backend
wrote to you", its first 280 characters as the body) and its toast's Reply link to the same address,
and so does the Home widget's row. `mesh.message` refreshes For you.

## Files and tests

- `apps/web/src/pages/tasks/for-you/model.ts` (priority, groups, snooze times),
  `for-you/ForYouList.tsx` (rows and groups), `lib/api/mesh-projects.ts` (the reads, keyed under
  `mesh-projects`, refreshed by `workitem.*` and `journal.changed`).
- `apps/web/test/mesh-project-screens.test.ts`, `apps/web/test/notifications-text.test.ts`; e2e
  `e2e/specs/for-you.spec.mjs`, and step 5 of `e2e/specs/mesh-agent-messages.spec.mjs` (a message
  to the person in the bell and For you, answered with Reply).

## Related

[[mesh-shared-projects.md]] · [[mesh-coordination.md]] · [[mesh-shared-memory.md]] · [[plans/mesh-screens-design-round.md]] · [[design-system.md]]
