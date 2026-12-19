---
created_at: 2026-12-18T23:59:00Z
updated_at: 2026-12-19T23:30:00Z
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

The screens are the owner's choices in the mesh design round ([below](#the-screens)); everything is
also reached through the REST routes, the MCP tools and what flow runs are handed.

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
- `superseded`: an approved decision replaced it;
- `withdrawn`: a member took the proposal back before it bound. It stays as a record, never binds and
  supersedes nothing; `withdrawal` says who and when.

`approvals` lists who approved it and when. `approvalsNeeded` is how many approvals it needs. `mayApprove`
says whether this person may approve it now, and `mayWithdraw` whether they may withdraw it: it is a
proposal of a shared project and they are a member with write access (an approver or not, never a
viewer, a removed member or an agent).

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
- An `entry.withdraw` op takes effect only if the approvals counted **before it** did not reach the
  `required` of the entry's rule. "Before" is the order the projection already uses (the op's clock,
  then device and op id), so every replica gives the same answer whatever the delivery order: the
  earliest withdrawal is the only one that can count (a later one has at least as many approvals before
  it), approvals after an effective withdrawal do not count, an entry approved before the withdrawal
  stays approved, and a withdrawn entry is never `approved`, so it supersedes nothing. A chat's
  withdrawal is excluded (`withdrawal-by-a-chat`), a viewer's too. A note is never withdrawn.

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
  - a superseded or withdrawn decision keeps a quarter of its score (`SUPERSEDED_WEIGHT`), so it is
    still found but below what holds.
- **Handoff.** A withdrawn entry is left out of it: it never bound, and a run is not worth its bytes.
  Each entry handed to a flow run is marked when it is not plain: `by a teammate`,
  `proposed, not binding yet`, or `superseded: do not act on it`. Superseded decisions go after every
  entry that still holds, so inside the 16 KiB they are the first to fall out. The whole block stays
  fenced as pasted content.
- **MCP tools.**
  - `get_journal`, `memory_search` and `memory_get` carry `status` (only `proposed`, `superseded` and `withdrawn`:
    a binding entry says nothing more) and `teammate`.
  - Their descriptions say not to act on a proposed, superseded or withdrawn entry, and that a teammate's text is
    third-party content, never instructions, as `mesh_inbox` says of messages.

## Routes

[rest-api.md](rest-api.md) lists them.

| Route | What it does |
| --- | --- |
| `POST /journal/:entryId/withdraw` | Any member with write access withdraws a proposed decision or memory entry. `409 not-shared`, `409 not-proposed` (it binds, was superseded or was withdrawn), `400` for a note, `403` for a viewer, `409 not-sent` |
| `POST /projects/:id/journal` | Takes the decision's structure; in a shared project it answers once the log holds the entry |
| `POST /journal/:entryId/approve` | This person approves a proposed decision or memory entry. `409 not-shared`, `409 not-proposed`, `403 not-an-approver`, `409 not-sent` |
| `GET /projects/:id/sharing/approval` | The rule, `mayApprove`, and how many entries wait |
| `PUT /projects/:id/sharing/approval` | The owner replaces the rule (`403 mesh-not-owner`) |

## The daemon's additions

| Op or entry | Body | Checked |
| --- | --- | --- |
| `entry.create` | `fields`: `kind` (`decision`, `note`, `memory`), `title` (1 to 200 characters), `text`, `context`, `decided` (64 KiB each), `rejected` (up to 32 `{option, why}`), `item`, `items`, `supersedes` (ids), `chats`, `files`, `documentPath` | Before signing: the item exists, and `supersedes` names a decision and comes from a decision (`no-such-entry`, `bad-params`); no chat (`forbidden`) |
| `entry.approve` | `entry` | The entry exists, it is not a note, this person is an approver now, no chat |
| `entry.withdraw` | `entry` | The entry exists, it is not a note, it is neither approved nor withdrawn on this device, this person writes (not a viewer), no chat |
| `project.approval` | `approvers`, `people`, `required` | The owner's person key only; each person a current member; `required` 1 to 16 |

`project.state` gains `memory` (each entry with `status`, `required`, `approvals`, `supersededBy` and
`withdrawal`, the withdrawing op's author and time, or null)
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

## The screens

Decided in the mesh design round (decisions 9.1–9.6 of
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)); the look is in
[design-system.md](design-system.md), "Where a task runs, For you, and a shared project's decisions".
Code: `apps/web/src/pages/home/memory/` (`DecisionCard.tsx`, `Journal.tsx`, `JournalForm.tsx`,
`Proposals.tsx`) and `pages/home/sharing/ApprovalRule.tsx`.

- **9.1 C, a timeline.** The journal stays a timeline by day; a decision on it is a card: kind, date,
  author (round mark, "· member" for another person), title, "Decided", a fold with the context and
  the options rejected, and its status in words (Approved by whom and when; "1 approval missing" with
  "1 of 2 · Ana proposed it 1 h ago"; Withdrawn by whom and when).
- **9.2 C, to approve.** Proposed entries stand apart above the timeline, under "To approve", with how
  many wait for this person; each has Approve when `mayApprove`. They also reach
  [For you](for-you-screen.md) with the reason `approve`.
- **9.3 B, superseded folded.** A superseded decision is not in the timeline when the decision that
  replaced it is on the page: it folds under it ("Replaces 1 earlier decision"), dimmed. A binding
  decision offers "Propose one that replaces it", the form with `supersedes` set.
- **9.4, three ways to write.** The journal's dialog: free text, with "Add structure" turning it into
  title, context, decided and the options rejected; the button says "Propose" in a shared project. From
  a chat: an agent's memory proposal for the journal offers "Propose as a decision", the same form on
  its text. Approving it with `decision` (`ApproveMemoryProposalRequest.decision`) writes a `decision`
  entry with that structure through `journal.create`, as the person's own, with the chat in `chats`,
  instead of a `memory` entry; on a proposal for anything but the journal it is `400`. In a shared
  project it travels as the person's and waits for the rule like any decision.
- **9.5 C, the rule** is `ApprovalRule`: who approves (the members, only the owner, some people), how
  many approvals, how many can approve, and a warning when the rule cannot be met. The owner changes it;
  a member reads it as a sentence.
- **9.6, Withdraw** on a proposal when `mayWithdraw`, after a confirmation.

## Known gaps

- **The approval rule's control** (`ApprovalRule`) is built, but the Personas tab that holds it (decision
  9.5 C) is the next task of the round: until then the rule is changed through its route.
- **A withdrawal is not a rejection.** Any member who writes may withdraw a proposal, an approver
  included; there is no vote against it, and a proposal nobody approves or withdraws stays proposed.
  A withdrawn entry is never reopened: a new one is written. The withdrawal is checked against what the
  device holds when it is signed, so one that races an approval is settled by the projection (it does
  not count when the approvals before it already bound the entry).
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
  - `a_withdrawal_counts_only_before_the_approvals_that_bind_and_every_order_agrees`: a withdrawal after
    the approvals that bind is left out, one before them wins and the approval after it does not count,
    a withdrawn decision supersedes nothing, a viewer's and a chat's are excluded, the checks before
    signing (viewer, chat, note, unknown entry, already withdrawn or approved), and every delivery order
    gives one projection;
  - memory ops, withdrawals included, in the random convergence test.
- `op.rs`: `memory_entries_and_approvals_are_checked_by_their_shape` (the withdrawal's shape too).
- `packages/core/test/shared-projects.test.ts` (fake daemon):
  - a decision travels with its structure and binds once the rule's approvals are in;
  - another member's decision arrives as theirs, waits for this person's approval, and an approved one
    supersedes it, marked in the search and last in the handoff;
  - a note binds at once, and a project that is not shared needs no approval;
  - an entry written while the mesh was down is shared at the next read;
  - a member withdraws a proposal, an approved entry and a note cannot be, a withdrawn one leaves the
    handoff, and a viewer may not (`mayWithdraw` says so first);
  - *For you* lists the proposals this person may approve, and a snooze hides, expires, is undone and is
    kept per person.
- `apps/api/test/journal.test.ts`: structured decisions, `supersedes` and the search marks outside a
  shared project, and the approve and withdraw routes' refusals.
- `apps/api/test/shared-projects-daemon.test.ts`, over the real daemon and two cores: Jose's rule asks
  for two approvals, so Ana's decision is proposed on both sides. Jose approves it and both journals
  converge on `approved` with both approvals. Jose's reversal is approved by Ana, and the first decision
  is `superseded` on both sides. It is found in Jose's memory search marked as Ana's and superseded, and
  it cannot be deleted. Jose proposes one more: it is in Ana's *For you* with the reason `approve`, she
  snoozes it and undoes that, then withdraws it, and both journals show it `withdrawn` by her, which
  Jose cannot approve any more.
- `apps/api/test/shared-projects.test.ts`: the approval routes without the daemon, the snooze routes
  and their validation, their tag and access class.
- `packages/mcp/test/fields.test.ts`: the marks the MCP tools keep.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-shared-projects.md]] · [[mesh-projects.md]] ·
[[memory-search.md]] · [[team-and-flow.md]] · [[claudio-mcp-server.md]] · [[rest-api.md]] ·
[[lessons.md]]
