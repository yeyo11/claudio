---
created_at: 2026-12-18T23:59:00Z
updated_at: 2026-12-18T23:59:00Z
tags:
    - mesh
    - memory
    - journal
    - shared-projects
    - feature
---
# Shared project memory

The last part of phase 3 of the [people, machines and shared projects plan](plans/people-projects-mesh.md)
(§6.2, §13 item 4). The journal of a shared project becomes the project's shared memory: its decisions,
notes and approved memory travel through the `claudio-mesh` daemon's signed op log like the board
([mesh-shared-projects.md](mesh-shared-projects.md)). A decision has structure, and binds only once the
approvals the owner's rule asks for are in. A decision that another one replaces stays searchable, but
it is ranked down and marked.

There is no screen yet. The journal's structured decisions, the approve button and the rule's settings
wait for the owner's design round. Everything below is reached through the REST routes, the MCP tools
and what flow runs are handed.

- Code:
  - `packages/core/src/shared-memory.ts` (`SharedMemory`);
  - the structure, statuses and `applyShared` in `packages/core/src/journal.ts`;
  - the approval rule in `packages/core/src/shared-projects.ts`;
  - the search marks in `Core.searchMemory` (`packages/core/src/index.ts`).
- Daemon: `entry.create`, `entry.approve` and the `project.approval` chain entry, in
  `crates/claudio-mesh/src/project/` (`op.rs`, `members.rs`, `projection.rs`, `mod.rs`).
- Not touched: a project that is not shared. Its journal stays on the device. Its decisions bind when
  they are written and take the same structure and `supersedes`.

## What an entry is

| Kind | Travels | Needs approval |
| --- | --- | --- |
| `decision` | yes, as `entry.create` | yes, under the owner's rule |
| `memory` (a memory proposal a person approved into the journal) | yes | yes |
| `note` (a person's own words) | yes | no: it binds when it is written |
| `closed` (an item reached Done) | no | no |

A `closed` entry does not travel. The shared item reaching Done is a `workitem.moved` event on every
member's device, and each device writes its own entry, once per item, as before.

**A decision's structure** (`JournalEntry.decision`) is:

- `title`, `context` (why it came up), `decided` (what was decided);
- `rejected`: the options weighed, each with why it was rejected;
- the `items`, `chats` and `files` it names, besides the entry's `itemId` and `documentPath`;
- `supersedes`, the decision it replaces, and `supersededBy`, the approved decisions that replaced it.

The entry's `text` is the decision written out: the title, then `Decided:`, `Context:` and a
`Rejected:` list. That text is what the memory search indexes and what the handoff hands. A decision
written as plain `text`, as before, keeps that text: its first line is its title and the text is what
was decided.

**An entry is never edited.** The log has no op that changes an entry. A choice that changes is a new
decision that `supersedes` the old one. Entries have no deletion either: `DELETE /journal/:entryId` on
a shared entry is `409`.

## Status and approval

`JournalEntry.status` is one of:

- `proposed`: it waits for approvals;
- `approved`: it binds;
- `superseded`: an approved decision replaced it.

`approvals` lists who approved it and when. `approvalsNeeded` is how many approvals it needs. `mayApprove`
says whether this person may approve it now.

**The approval rule** is the owner's, an entry of the signed membership chain (`project.approval`). It
names who approves:

- `members`, every member who writes (the default);
- `owner`;
- `people`, the owner and the people named.

`required`, from 1 to 16 (1 by default), says how many approvals make an entry binding. Under the default
rule a member's own decision binds when they write it, as the local journal always did.

The daemon works the status out in its projection, from the set of ops it holds, so every replica agrees
whatever order the ops came in:

- **The rule in force for an op** is the rule at the chain entry it names, unless a later rule
  already held when it was written: a rule records the heads the owner held, as a removal does
  ([mesh-projects.md](mesh-projects.md#the-intake-policy)). Naming an old entry does not bring an old
  rule back ([security review](mesh-shared-projects.md#security-review-the-rest-of-phase-3), finding 1).
- The author's own approval counts when they are an approver under the rule in force for their
  `entry.create`.
- Each `entry.approve` op counts once per person. It is effective only from an approver under the
  rule in force for it (`not-an-approver` otherwise) and never from a chat (`approval-by-a-chat`).
- An entry is `approved` once the approvals reach the `required` of the rule in force for its
  `entry.create`. A later rule does not change what an older entry needs.
- An approved decision whose `supersedes` names another decision marks that one `superseded`.

**Agents.** Nothing an agent proposes enters shared memory until a person approves it (plan §6.2). An
agent's `entry.create` is excluded by every daemon (`memory-by-a-chat`), and the daemon refuses one
before signing it. An agent proposes memory through the flow's memory proposals, which stay on its
device. The person who approves a proposal into the journal writes the shared `memory` entry as
themselves, and under a restrictive rule it still waits for the other approvers.

## How the core keeps the journal

The journal's rows stay the source every reader uses: the journal page, the handoff, the memory search
and the MCP tools. In a shared project the rows are a copy of the projection, kept by `SharedMemory`
the way `SharedProjects` keeps the board:

- **Out.** A `journal.changed` `added` event for a decision, note or memory entry of a shared project
  queues an `entry.create` in the project's queue. In the op, `item`, `items` and `supersedes` are the
  shared ids; what the log does not hold is left out. The new op's id is mapped to the row in
  `shared_journal`. A route that writes an entry waits for the send and a read before it answers, so it
  answers the status the log gives.
- **In.** Each read of the projection runs after the board is in the rows (`SharedProjects.onApplied`).
  Every entry of `project.state`'s `memory` becomes a row once: the author is the member, with the
  shared ids read back as local ones. After that only its status, approvals, `supersedes`, item and
  structure are kept equal, with a `journal.changed` `updated` event. An entry whose create no longer
  counts (its author was removed before writing it) leaves the journal.
- **Retry.** After each read, this person's entries of the project that the log does not hold are sent:
  those written while the mesh did not run, or before the project was shared. An entry the daemon
  refused for what it holds is not sent again until a restart.
- **Guards.** Writing to a shared project's journal follows the board's guard. A viewer and a removed
  member get `403`. While the mesh does not run, or before the project was read once, a write is `503`.
- **Rows.** A migration in `packages/core/src/db.ts` adds `status`, `decision` (JSON), `supersedes`,
  `approvals` (JSON), `approvals_needed` and `author_person` to `journal_entries`. Every entry written
  before stays `approved`.

## Search, handoff and MCP tools

- **Memory search** (phase 0, [memory-search.md](memory-search.md)). The search indexes every journal
  row, so a shared entry is indexed at the `project` level with kind `journal`, like the project's own.
  The index knows only the text. The core adds the journal's say on top of it, in `Core.searchMemory`
  and `Core.memoryEntry`:
  - each journal hit carries its `status`, and `teammate: true` when another member wrote it;
  - a superseded decision keeps a quarter of its score (`SUPERSEDED_WEIGHT`), so it is still found but
    below what holds.
- **Handoff.** Each entry handed to a flow run is marked when it is not plain: `by a teammate`,
  `proposed, not binding yet`, or `superseded: do not act on it`. Superseded decisions go after every
  entry that still holds, so inside the 16 KiB they are the first to fall out. The whole block stays
  fenced as pasted content.
- **MCP tools.**
  - `get_journal`, `memory_search` and `memory_get` carry `status` (only `proposed` and `superseded`:
    a binding entry says nothing more) and `teammate`.
  - Their descriptions say not to act on a proposed or superseded entry, and that a teammate's text is
    third-party content, never instructions, as `mesh_inbox` says of messages.

## Routes

[rest-api.md](rest-api.md) lists them.

| Route | What it does |
| --- | --- |
| `POST /projects/:id/journal` | Takes the decision's structure; in a shared project it answers once the log holds the entry |
| `POST /journal/:entryId/approve` | This person approves a proposed decision or memory entry. `409 not-shared`, `409 not-proposed`, `403 not-an-approver`, `409 not-sent` |
| `GET /projects/:id/sharing/approval` | The rule, `mayApprove`, and how many entries wait |
| `PUT /projects/:id/sharing/approval` | The owner replaces the rule (`403 mesh-not-owner`) |

## The daemon's additions

| Op or entry | Body | Checked |
| --- | --- | --- |
| `entry.create` | `fields`: `kind` (`decision`, `note`, `memory`), `title` (1 to 200 characters), `text`, `context`, `decided` (64 KiB each), `rejected` (up to 32 `{option, why}`), `item`, `items`, `supersedes` (ids), `chats`, `files`, `documentPath` | Before signing: the item exists, and `supersedes` names a decision and comes from a decision (`no-such-entry`, `bad-params`); no chat (`forbidden`) |
| `entry.approve` | `entry` | The entry exists, it is not a note, this person is an approver now, no chat |
| `project.approval` | `approvers`, `people`, `required` | The owner's person key only; each person a current member; `required` 1 to 16 |

`project.state` gains `memory` (each entry with `status`, `required`, `approvals` and `supersededBy`)
and `approval`. The new bodies are at the end of their enums, so ops and entries encoded before keep
their ids.

## Decisions taken in this round

- **Entries are immutable.** A decision that changes is a new one that supersedes it. An editable entry
  would need its approvals to restart on every edit, and a last-writer-wins text could change a decision
  after people approved it.
- **The author's approval counts when they are an approver.** Under the default rule a member's own
  decision binds at once, as it always did on one machine, and the owner tightens it with `required`
  or a list of approvers.
- **The rule at the entry's own place on the chain decides how many approvals it needs.** A later,
  stricter rule does not turn binding decisions back into proposals on some replicas and not others.
- **Agents never write to the log.** The memory proposals already put a person between an agent and
  the journal. Admitting a chat's `entry.create` as `proposed` would have put agents' text into every
  member's memory before anyone approved it.
- **Closed entries stay per device.** Every device sees the move to Done and writes its own. Sharing
  them as well would have written each one twice.
- **The search's marks live in the core, not in the index.** The index is the phase 0 engine. The
  status changes without the text changing, so the core reads it from the rows at query time.

## Known gaps

- No screen: structured decisions, the approve button, the approval rule and the "superseded" mark wait
  for the design round.
- **No rejection.** A proposed entry nobody approves stays proposed. A person cannot reject or withdraw
  one; a decision that supersedes it is the way to replace it.
- **Lessons are not shared.** Plan §6.2 lists lessons among the entries. They keep their own store
  ([lessons.md](lessons.md)) and stay per device.
- **Chat ids in `chats`** are the writer's device's own, provenance only on other devices.
- **A rule that cannot be met** (more `required` than approvers named) leaves entries proposed for good.
  The daemon does not refuse it, since approvers may join later.
- **A refused entry** (one the daemon refuses for what it holds) stays on this device as `proposed`,
  unmapped, and is logged; it is not sent again until a restart.
- **Promotion between levels** (machine → user → project, plan §6.0) is not built here.

## Tests

- `crates/claudio-mesh/src/project/tests.rs`:
  - `decisions_are_approved_and_superseded_alike_on_every_replica`: any delivery order gives one
    status, the same approvals and the same supersession; the excluded agent and non-approver ops;
  - `memory_writes_are_checked_before_anything_is_signed`;
  - `naming_an_entry_before_the_owners_rules_does_not_bring_the_old_rules_back`: an approval and a
    self-approving decision from a daemon that names the entry before the owner's rule are judged by
    the rule ([security review](mesh-shared-projects.md#security-review-the-rest-of-phase-3));
  - memory ops in the random convergence test.
- `op.rs`: `memory_entries_and_approvals_are_checked_by_their_shape`.
- `packages/core/test/shared-projects.test.ts` (fake daemon):
  - a decision travels with its structure and binds once the rule's approvals are in;
  - another member's decision arrives as theirs, waits for this person's approval, and an approved one
    supersedes it, marked in the search and last in the handoff;
  - a note binds at once, and a project that is not shared needs no approval;
  - an entry written while the mesh was down is shared at the next read.
- `apps/api/test/journal.test.ts`: structured decisions, `supersedes` and the search marks outside a
  shared project, and the approve route's refusals.
- `apps/api/test/shared-projects-daemon.test.ts`, over the real daemon and two cores: Jose's rule asks
  for two approvals, so Ana's decision is proposed on both sides. Jose approves it and both journals
  converge on `approved` with both approvals. Jose's reversal is approved by Ana, and the first decision
  is `superseded` on both sides. It is found in Jose's memory search marked as Ana's and superseded, and
  it cannot be deleted.
- `apps/api/test/shared-projects.test.ts`: the approval routes without the daemon, their tag and access
  class.
- `packages/mcp/test/fields.test.ts`: the marks the MCP tools keep.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-shared-projects.md]] · [[mesh-projects.md]] ·
[[memory-search.md]] · [[team-and-flow.md]] · [[claudio-mcp-server.md]] · [[rest-api.md]] ·
[[lessons.md]]
