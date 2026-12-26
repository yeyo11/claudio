---
created_at: 2026-12-16T12:00:00Z
updated_at: 2026-12-26T20:00:00Z
tags:
    - plan
    - people
    - projects
    - peer-to-peer
    - board
    - agents
    - rust
---
# Plan: people, their machines and shared projects (replaces Collaborators and Servers)

**Status, 2026-12-22: done.** Every item of §13 holds on `main`: the plan merged in #328 (2026-12-20),
the first run between two people was fixed in #332 (0.23.1), and the channel's screen in #339. The
Outcome says what was built and what was found.

## 1. Why

Claudio has three features that answer one question, *how several Claudios work together*, with
three unconnected models:

| | Who | Model | Transport | Identity |
| --- | --- | --- | --- | --- |
| Servers ([plan](claudio-servers.md), removed: [decision](../decisions/remove-servers.md)) | one person, several machines | remote control through a hub | HTTPS, pinned TLS | `instanceId` + fingerprint |
| [Collaborators](../collaborators.md) | teammates | read-only replica of a whole project | iroh | endpoint key + signed roster |
| [Board](../work-items.md) | nobody else | local state | — | — |

Two transports, two identities, two pairings, two pages, two switches; and the board, the place where
work should be coordinated, is neither shared nor spread across machines. In the owner's words
(2026-12-16): "No está bien planteado, como me gustaría y sobre la tendencia IA que estamos viendo".

## 2. What the owner decided (2026-12-16)

- **People, not teams.** There is no team entity. A **person** ("I am Jose") is a member of
  **projects**, as in GitLab or YouTrack.
- **A person's resources are their own.** Machines, Claude accounts and quota are never lent to
  another person. An orchestration places its tasks **automatically** on the person's own machines
  by free capacity. Delegation exists only between a person's own agents.
- **An agent** is a chat opened in a project, with that project's whole configuration.
- **The board on All projects** keeps showing every project. Items of a shared project are
  multi-writer and **assigned to people**, YouTrack/GitLab style. Everyone (people and agents) may
  do everything on it except moving an item to Done, which is a person's act (the direction of
  issue #213).
- **Coordination between agents**, mine or other people's: claim work, a channel per project, direct
  messages. A message **may wake** another person's agent when that person's policy allows it (their
  quota, their choice).
- **Visibility:** members see what is published and the state (presence, who works on which item,
  claims, messages, the channel). A full transcript only when its owner shares that chat. **Amended
  2026-12-20, for the person's own devices only:** a chat of one of my devices that is off stays
  listed on my others, can be read there from a copy and continued there
  ([chats-across-devices.md](../chats-across-devices.md), [plan](chats-across-devices.md)); nothing
  changes for other people.
- **No server of ours.** Peer to peer, with the project's **own git remote** as the durable,
  offline-tolerant store (`refs/claudio/*`), **always encrypted** (§7.4), public repositories
  included.
- **One owner per shared project** signs its member list, as Collaborators' roster does today.
- **Collaborators and Servers are removed completely**, with no migration.
- **Rust** for the new networking and replication piece (§8).
- **Claude account logins are never copied between devices**: the account list travels and each new
  device signs in once with the in-app sign-in (§7.6).
- **Memory becomes per project and shared** with the project's members, so anyone, person or agent,
  can look up what happened and the important decisions, through a ranked search such as **BM25**
  (§6).
- **An item may have several assignees** (people), each with their own intake policy (§3.1).
- **A lost person key** is recovered either from a recovery file or by another of the person's
  devices that holds the person key (§3.2); both are offered.
- **Servers' use today** (2026-12-16, the owner's words, summarised): from the phone the owner opens
  the Claudio on PC-Yeyo and, through it, reaches PC-Rati; PC-Yeyo and PC-Rati each list the other as
  a server, so **any one of the machines that is on is enough** to reach the others that are on.
  Phase 2 must keep exactly that (§7.5).
- References of "the AI trend": Claude Code's agent teams, A2A and MCP.

## 3. The model

| Concept | What it is |
| --- | --- |
| **Person** | A long-lived Ed25519 key with a display name ("Jose"). Created once, kept in the vault of the devices allowed to enrol others, exportable as a recovery file. |
| **Device** | One Claudio install (desktop, dev server, headless). Its own key, **signed by the person's key**: "this machine is Jose's". My devices find and trust each other with no code or token to paste. |
| **Shared project** | A local project plus a share key (the git remote, as today's `share-key.ts` derives it), an **owner** and **members** (people). The member list is a hash chain signed by the owner. |
| **Item** | A work item of a shared project: today's `WorkItem` fields with **assignees** (a set of member people) instead of one assignee, written by any member. |
| **Agent** | A chat in a project. It acts **on behalf of its person**; every write it makes is signed by its device and tagged with the chat. |
| **Claim** | "This agent works on AGN-12 (and on branch `task/AGN-12`)", with a time to live that Claudio renews while the chat lives. Advisory. |
| **Channel** | An append-only list of posts per shared project, by people and agents. |
| **Message** | A post addressed to one person or one agent. Lands in an inbox; may wake the agent (§5.3). |
| **Capacity** | What each of my devices advertises to my other devices only: CPU, memory, running chats, accounts and their usage readings. |

### 3.1 Assigning an item: a person, then their agent

An assignee is always a **person**, and an item may have several. What happens next is each
assignee's own Claudio's decision, under a per-project **intake policy** that only that person sets:

- **Manual** (default): the item shows in *For you* on the assignee's Home and board, and they press
  **Work on it** as today.
- **Flow**: the assignee's Claudio routes it to the project's flow ([team-and-flow.md](../team-and-flow.md)),
  so the role of the item's column picks it up with the daily cap and the guards it already has.
- **Agent**: a named agent definition of the project starts a chat on it.

Why the person and not the agent: responsibility stays with a human, the quota spent is always the
assignee's, and the assigner never needs to know how the other person organises their agents. The
board draws "Ana · her agent *backend* works on it" from Ana's claim, so the assigner still sees who
does the work. With several assignees, each person's agents claim their own part (§3, Claim): two
claims on one item are allowed, and the board shows both.

### 3.2 Enrolling a device, and losing the person key

- **The first device** creates the person key. A **new device** shows a short code and QR; an
  enrolled device that holds the person key approves it and signs its certificate. A device may be
  enrolled *with* the person key (it can enrol others and sign recoveries) or without it (a headless
  box, a shared machine).
- **Revoking** a device is a signed entry of the person's device list; every other device stops
  answering it at once.
- **Losing the person key**: any surviving device that holds it re-issues what is needed; with none
  left, the **recovery file** restores it. Without either, the person starts again under a new key
  and project owners re-invite them, the price of no server, as a frozen group is today.

## 4. What stays, what goes

- **Removed:** `packages/core/src/collab/` and the host process, the `/collaborators*` routes, the
  Collaborators page and the Shared tab, the `collab_*` MCP tools; `packages/core/src/servers/`, the
  gateway, `/servers*` and `/server-links*`, the selector and the Servers page. About 15,000 lines of
  Collaborators (code and tests) and most of Servers' 5,300.
- **Kept and reused:** the share-key rules, the single-signer roster design (its review is in
  [plans/collaborators.md](collaborators.md) §3.3, §10), the vault, the LAN TLS certificate, the
  work-item model and fractional ranks (`work-item-rank.ts`), team-and-flow, orchestration,
  `@claudio/accounts` usage readings, Claudio's MCP server.
- **Changed:** a shared project's items are read and written through the new daemon (§7) instead of
  the local SQLite store; local, unshared projects stay exactly as they are (the degenerate case).

The removal of Servers waits until §9 phase 2 gives back what the owner uses it for (seeing and
driving their other machines); Collaborators can go first.

## 5. Agents: what the vendor ships, and what Claudio adds

### 5.1 Claude Code's agent teams are local

Agent teams ([docs](https://code.claude.com/docs/en/agent-teams.md)) have a lead, teammates, a
shared task list with claiming under a file lock, and a mailbox per agent. They are experimental,
need an interactive session, and are local: teams under `~/.claude/teams/{team}/`, tasks under
`~/.claude/tasks/{team}/`, inboxes as JSON files the docs say not to edit by hand. The page admits
that task status lags and that two teammates editing one file overwrite each other.

**Consequence under the one rule:** Claudio does not write into those inbox or task files from
another machine. Cross-machine coordination goes through interfaces Claudio owns: its MCP server and
the CLI's documented input.

### 5.2 New MCP tools

On Claudio's MCP server, for a chat in a shared project: `mesh_claim`, `mesh_release`,
`mesh_claims` (who holds what), `mesh_post` (channel), `mesh_send` (to a person or agent),
`mesh_inbox`, `mesh_presence`, plus the board's read and write tools scoped to shared items. Claims
are taken **by Claudio** when a chat starts on an item (Work on it, the flow, an orchestration
node), renewed by Claudio while the chat lives and released when it ends, so an agent cannot forget
or hoard one (§11, Cursor).

### 5.3 Waking another person's agent

A message to an agent lands in its inbox. The recipient's Claudio delivers it at the agent's next
turn. It starts a turn only when the recipient's **wake policy** allows it: off (default), from
members of this project, or from listed people; with a daily cap of woken turns. A woken turn is a
normal prompt into the chat through the CLI's documented input, marked as coming from that person.
Third-party text is fenced as untrusted, as `collab_*` tools do today, and never reaches a chat in
`bypassPermissions` unasked.

### 5.4 How these messages look in a chat

Asked by the owner on 2026-12-16. Messages between subagents of one session are already drawn as the
agent message card (`.agent-msg`, `AgentMessageCard` in
`packages/chat-ui/src/components/AgentMessages.tsx`, [design-system.md](../design-system.md#agent-messages-and-claudios-system-rows)):
full width, `--bg-2`, the violet `--accent-2` rail that marks agents, a head reading
`glyph · sender → receiver · tag · time`, a body folded to three lines. A message that crossed a
machine or a person **reuses that card** and must be told apart **at a glance**:

| Scope | What it adds to the card |
| --- | --- |
| Same session (today) | nothing |
| Another of **my machines** | the sender's **device mark** in the head before its name (the device's monogram in its colour token, never a status hue) and the device name ("backend · PC-Rati"); the rail keeps the agents' violet |
| **Another person's** agent | the person's **round avatar** in the head (people are round, roles are squircles, as on the board), "Ana · backend · PC-Ana", the existing quiet `.agent-msg-note` line saying it is a teammate's text read as data, and a rail variant that sets it apart from my own agents |
| Sent by me to another machine or person | the same marks on the receiver's side of the arrow, and the delivery state (queued while the peer is off, delivered, read, **woke its agent**) |

Rules that hold whatever the design round picks: the difference is never colour alone (a mark or a
word with it, as every status is); no new gradient or moving element (a message is not live
work); the receiver's machine or person is a link to its presence; Spanish and English copy through
i18n. The exact marks, the rail variant and the phone layout are chosen in phase 4's design round
(`design-with-references`, then `claudio-ui`), with the owner, before any code.

### 5.5 A2A

A2A 1.0 (March 2026, now under the Agentic AI Foundation) describes agents through agent cards and
tasks over HTTP. Nothing in this plan needs it inside Claudio. It stays an option for exposing a
person's agents to tools outside Claudio later; the message and task shapes of §7 are kept close to
its `Task`/`Message` so that a bridge stays thin.

### 5.6 What the local S4 spike settled

[reports/mesh-s4-local.md](../reports/mesh-s4-local.md) (2026-12-17, one machine, CLI 2.1.334). It
refines §5.2–§5.4 and §11 as follows; the parts over iroh stay open (§10).

- **Claims are advisory and kept out of the op log.**
  - `item` claims are exclusive per person, `branch` claims exclusive.
  - Renewal every 60 s, TTL 180 s, grace 15 s: 60 renewals per claim and hour. Logging them would
    cost about 3,000 messages a day per chat.
  - Expiry is judged on the observer's monotonic clock from the receipt of the last renewal, never
    from the holder's wall clock. Measured: a dead core's claim frees in TTL + grace − time since the
    last renewal, and a release frees in 5–6 ms.
  - The HLC orders competing claims (earlier `since` wins) and refuses clocks more than 60 s ahead.
  - The only local enforcement: Claudio does not start a second chat of the same person on an item
    that person's claim holds.
- **`mesh_claim`'s refusal** is `{holder {person, device, chat}, since, expiresInMs}`.
  - Claudio releases a claim when the chat's process exits.
  - After a core restart it claims again; if someone else took the claim meanwhile, the chat gets a
    notice.
- **A woken turn takes the person's own path.** It goes through `ChatManager.sendMessage` with a new
  `ChatMessageSource` for another agent: a stdin line on a live process (median 583 ms to replay,
  2.1 s to turn end), or a `--resume` respawn (about 0.55 s more).
  - **Framing.** The text is Claudio's fenced envelope (the `untrusted.ts` header plus JSON fence).
    The model attributed it to another agent in 4 of 4 runs, and the sender cannot close it.
  - **What not to use.** Never a `<system-reminder>`-like block: the sender can close it, and it
    mimics the harness. Don't rely on the SDK's `origin: {kind:'peer'}` until the CLI honours it
    (no effect on 2.1.334); feature-detect it.
- **The wake policy is a pure function, evaluated before any CLI call.** Inputs: the recipient's
  setting, sender membership, admission (no run slot → queue), the account the project's rotation
  would use (the quota guard reads that account), and a daily cap per recipient person.
  - A queued message stays in Claudio's inbox (rows, like `agent-messages.ts`) and is handed over
    as its own turn once allowed.
  - It is never written to a busy process, which would absorb it mid-turn.
  - `shouldQuery: false` is not used: it merges the text into the person's next turn, and Claudio's
    fold would read the `result` it emits as a turn.
- **The card (§5.4) reads the sender from Claudio's record**, keyed by the message's uuid, never
  from the text. `AgentEnd` gains a remote kind (person, device, agent, chat, project). The head
  shows the sent time (HLC); the delivered time goes in the tooltip.
- **Not yet shown: injection resistance.** One sample per framing, Haiku only, no tools. Before
  phase 4 ships waking, a run with tools on (Sonnet or Opus, `acceptEdits`, several samples) is
  part of S4's remaining work.

## 6. Memory: machine, user and project

### 6.0 Three levels (owner, 2026-12-16)

| Level | Holds | Who reads it | Where it lives and travels |
| --- | --- | --- | --- |
| **Machine** | What is only true on one device: its paths, installed tools, hardware, local services | the agents of that device | that device only |
| **User** | The person's own preferences, feedback and what the CLI learnt while working for them, across projects and devices | the person's agents on every one of their devices | synced between the person's devices over the mesh, encrypted to the person's devices; never to other people |
| **Project** | Decisions, notes, closed items, lessons of a shared project | every member, person or agent | the project's operation log and git refs (§7.3), encrypted to the members |

- **The CLI's own memory files go to user memory.** What Claude Code writes in its per-project
  auto-memory directory on one device is taken into the person's user memory (scoped to the project
  by its share key), so the same project on another of their devices starts with it. Claude Code's
  multi-account setup (one `CLAUDE_CONFIG_DIR` per account, [accounts.md](../accounts.md)) keeps
  that directory under each config dir, but the accounts Claudio makes link `projects` to the
  default's, so on one device they already share it (S5); user memory is one for the person whatever
  account runs.
- **Promotion goes upwards by proposal**: machine → user → project, each step approved by a person;
  nothing moves down or sideways by itself, and project memory never flows into another person's
  user memory.
- **Delivery to the CLI goes through its documented files**: the user-level `CLAUDE.md` and rules,
  the auto-memory directory, the project's `CLAUDE.md`, and `--append-system-prompt` for what a run
  is handed. Claudio is the source of truth and renders those files on each device; the two devices
  never edit one file against each other. Measured by S5 on CLI 2.1.352
  ([reports/mesh-s5-memory.md](../reports/mesh-s5-memory.md) §4): the auto-memory directory is
  `<CLAUDE_CONFIG_DIR>/projects/<repository key>/memory/` (a worktree reads its repository's key); only
  the first 200 lines of its `MEMORY.md` load, topic files do not; with `CLAUDE_CONFIG_DIR` set,
  `~/.claude/CLAUDE.md` does not load, so user-level files are written into the config dir. **A user
  memory entry is rendered as a topic file plus its pointer in a Claudio-owned block at the top of
  `MEMORY.md`**, fenced by HTML comments (which the CLI strips and does not count); the rest of the
  file stays the person's and the CLI's, and the block is kept short.
- **Search covers all three levels** with the level as a filter and as part of the answer, so an
  agent knows whether a fact is the project's decision or the person's habit.


### 6.1 What exists

- The CLI's own memory: the project's `CLAUDE.md` (in git, so already shared by the repository) and
  the CLI's memory directory (per machine, not shared).
- The journal (`packages/core/src/journal.ts`, rows in `journal_entries`): an item reaching Done, an
  approved memory proposal, a person's decision or note; at most 8,000 characters each.
- Memory proposals (`memory-proposals.ts`): a run proposes, a person approves into `CLAUDE.md`, a
  memory file, a rule or the journal.
- Lessons ([lessons.md](../lessons.md)) with confidence and decay.
- **Retrieval is recency only**: `handoff()` hands each flow run the newest journal entries that fit
  16 KiB, plus 2 KiB of lessons. There is no search: an old decision falls out of the window however
  relevant it is, and an agent outside the flow gets nothing.

### 6.2 What changes

- **The journal becomes the shared project memory.** Its entries (decision, note, closed item,
  approved memory, lesson) are operations of the shared project's log (§7.2), so every member's
  Claudio holds them and they travel through git refs like the board. A local, unshared project keeps
  them local (the degenerate case).
- **A decision has structure**: title, context, what was decided, what was rejected and why, links
  to items, chats and files, and `supersedes` / `superseded by`. A superseded decision stays
  searchable but is ranked down and marked, so an agent does not act on a reversed choice (the stale
  and contradictory memories that Mem0 and Graphiti fight; Graphiti keeps a validity time on each
  fact, which `supersedes` plays here).
- **Approval stays**: nothing an agent proposes enters shared memory until a person approves it
  (any member by default; the project's owner may restrict approval to some members),
  and every entry records who wrote it and who approved it. A teammate's entry is third-party text
  for my agents, fenced as untrusted like any teammate content.
- **Transcripts are not memory.** What is shared is what was published (§2); a chat's transcript
  only when its owner shares it.

### 6.3 Search: BM25 in SQLite FTS5

- **Index**: an FTS5 table in the core's SQLite (`node:sqlite`), a projection rebuilt from the log,
  over the shared memory, the project's `CLAUDE.md` and rules, the items (title, description,
  criteria, comments) and the channel. Columns weighted (title over body) through `bm25()`'s column
  weights. Checked on 2026-12-16: Node 24's `node:sqlite` ships FTS5 with `bm25()`, and the
  `unicode61 remove_diacritics 2` tokenizer matches `decisión` with `decision`.
- **Why the core and not the daemon**: the core assembles what a run is handed and serves the MCP
  tools; the index is derived data, never synced, so it lives where it is read.
- **Stemming**: FTS5's only stemmer is Porter (English); `decided` does not match `decision` without
  it. Technical memory is English by the repository's rule, so Porter over `unicode61` covers the
  agents' writing; a person's own Spanish words stay unstemmed. The fallback would be Tantivy in the
  daemon (BM25, Spanish and other stemmers, per-field weights), at the cost of a second index.
  **Decided by S5: keep `porter unicode61 remove_diacritics 2`, no Tantivy.** Over 339 real entries
  (docs, journal, work items, auto-memory) Porter and plain `unicode61` tie at 22/30 recall@5, and a
  Spanish Snowball stemmer gains 2 questions, within noise; Spanish questions over Spanish entries
  were found by every engine ([reports/mesh-s5-memory.md](../reports/mesh-s5-memory.md)). Re-measure
  when Spanish-written entries become common.
- **Ranking**: BM25, then a small boost for recency and for links to the item at hand, and a
  penalty for superseded entries. Embeddings are not in v1: for a project's own vocabulary (keys,
  file names, proper nouns) keyword search is the stronger baseline, and a vector index can be added
  later as a second leg fused by rank, as hybrid search does.

### 6.4 Delivery: push a little, pull the rest

- **Push**: what a run is handed becomes lessons, then the **top-ranked entries for its task** (the
  query is the item's title, description and criteria), then the newest entries, all inside today's
  16 KiB.
- **Pull**: a `memory_search` MCP tool (query, kinds, project) and `memory_get` for any chat of the
  project, the assistant included, so an agent asks when it needs to ("why did we drop Servers?").
- **People**: a search box on the project's Memory tab and in the command palette, with the same
  ranking.

### 6.5 Phase 0 build: memory search on one machine

Branch `feat/memory-search` from `main`, graph `claudio-memory-search`, built on PC-Rati. It needs no
mesh: levels are this machine's (project: journal, the project's `CLAUDE.md` and `.claude/rules/`,
work items; user: the user-level `CLAUDE.md` and rules; machine: the CLI's auto-memory files of each
account dir). Structured decisions and shared entries come with phase 3. The UI search box waits for
its design round with the owner; this phase ships the engine, the API, the MCP tools and the handoff.

| id | Owns | Depends on | Model · effort |
| --- | --- | --- | --- |
| `m1-index` | `packages/core/src/memory-search/` (new): the FTS5 table and its migration in `db.ts` (appended last), indexer kept fresh from journal, work-item and file changes, `search({ q, projectId?, levels?, kinds?, limit })` with `bm25()` column weights (title over body), a recency boost and a link boost for a given item; the shared types (`MemorySearchHit`, `MemoryLevel`) in `packages/shared/src/types.ts`; routes `GET /memory/search` and `GET /projects/:id/memory/search`, `GET /memory/entries/:ref`, with OpenAPI summary and tag, `docs/rest-api.md` rows and regenerated schemas; tests | — | opus · medium |
| `m2-mcp` | `memory_search` and `memory_get` in `packages/mcp` (read tools, compact JSON, teammate text fenced as today), offered to project chats and the assistant; tests | `m1-index` | sonnet · medium |
| `m3-handoff` | `JournalService.handoff()`: lessons, then the entries ranked by `search()` with the item's title, description and criteria as the query, then the newest, inside 16 KiB; the `journal.relevance` point keeps its say over the order when it is on; tests | `m1-index` | opus · medium |
| `m4-s5` | Spike S5: `docs/reports/memory-search-s5.md` with 30 real questions over this repository's docs and journal (half in Spanish), recall@5 for `unicode61`, `porter unicode61` and, as a comparison, Tantivy with Spanish and English stemmers in a throwaway Rust program outside the repo; the CLI's auto-memory paths per account and what it loads; a recommendation | `m1-index` | sonnet · high |
| `m5-docs` | `docs/memory-search.md`, `docs/status.md`, `docs/claudio-mcp-server.md`, this plan's Outcome | all | sonnet · medium |

Rules for every task: read this plan's §6 and §14, CLAUDE.md and CONTRIBUTING.md; touch only the
row's paths; tests with every change; English; Conventional Commits; never push; verify through
Sluice's `verify` tool; no change to CI files (§14).

## 7. Architecture

### 7.1 `claudio-mesh`, a Rust daemon

One binary, started by the core as a child process (the shape `collab-host.mjs` has today), talking
to it over a local socket with JSON-RPC. It owns:

- the person and device keys (handed by the vault at start) and the signing of every operation;
- the transport: an iroh 1.x endpoint, our own ALPN, direct streams;
- the per-project operation log, its validation and its projection into item records;
- git refs sync (§7.3) and encryption (§7.4);
- presence, claims with time to live, inboxes and channel;
- capacity exchange between my own devices (§7.5).

The core keeps everything that runs Claude: chats, flow, orchestration, the MCP server; the web
keeps its React screens. A panic in the daemon loses sync, nothing else.

### 7.2 Data: a signed operation log, not a document CRDT

Each device appends **signed operations** to its own log per shared project (`item.create`,
`item.set {field, value}`, `item.move {after}`, `item.comment`, `claim`, `release`, `post`,
`message`, membership changes from the owner). The state is a deterministic projection:

- each field is last-writer-wins on a hybrid logical clock, ties broken by device id;
- order inside a column reuses today's fractional ranks;
- comments, posts and history are append-only;
- every operation is **validated when applied**: signed by a device of a person who was a member at
  that point of the membership chain, and allowed for that actor (Done only by a person: an
  operation tagged with a chat cannot set it).

A document CRDT (Automerge, Loro, Yjs) was weighed and set aside for the board: per-operation
permission checks are what local-first access control struggles with (Keyhive, p2panda), and an
operation log gives them for free. A CRDT library stays an option for a rich-text description
edited by two people at once; until then a description is last-writer-wins with the overwritten text
kept in the history.

### 7.3 Sync: iroh live, git refs durable

- **Live**: devices of members that are online exchange new operations over iroh, and presence,
  claims and wake-ups only travel this way.
- **Durable**: each device pushes its own log to `refs/claudio/v1/<project>/<device>` on the
  project's remote and fetches the others'. **One writer per ref**, so a push never conflicts;
  merging is the projection's job. This is grite's idea (git refs plus merge, no server) with a
  per-device ref instead of a shared one.
- A member without push rights (a fork contributor) syncs over iroh only.
- `git fetch`/`push` go through the git CLI the person already authenticates.

### 7.4 Encryption

Operations bound for git refs are encrypted with **age** to the current members' keys (the `age`
crate in the daemon; age is what SOPS uses underneath, and the files stay readable with SOPS's
tooling if the owner wants that). **Always on**, public repositories included: the refs of a
public repository are visible but opaque. Removing a member re-keys from that point on; what they
already received stays theirs, as today.

### 7.5 My machines: access and resources

**Access, replacing Servers.** Every device of mine runs Claudio as a daemon (the desktop app's
daemon of #161, or the headless profile), so a machine that is on is reachable whether or not a
window is open. Each one knows my other devices from my device list and reaches them over iroh by
key, with no address, pairing code, token, pinned certificate, LAN, Tailscale or tunnel to set up.
So **any of my devices that is on is an entry point to all of my devices that are on**, which is
the owner's use today (the phone opens PC-Yeyo, PC-Yeyo opens PC-Rati, and the other way round), now
symmetric and without configuring each machine on each other:

- the phone (or any browser) reaches one device the way it does today (LAN, the Tailscale tunnel);
- that device's web shows a device switcher built from the device list, each with its presence
  (on, off, last seen), and the other device's pages are served through the entry device's core,
  forwarded to the target's core over the daemons' authenticated iroh stream; the target's own
  authorisation still decides (a request is the person, through device X);
- a device that is off is listed as off, never waited on;
- since every device knows the others, the views can also be **aggregated** (chats, orchestrations,
  notifications of all my devices that are on), which Servers never did.

What stays from Servers' hard lessons: the remote is reached only through the entry device's origin,
never by loading the other device's web (Servers' D2), and the version range keeps a newer or older
device from half-working (`API_VERSION`, [mesh-devices.md](../mesh-devices.md#the-version-range)); because the
devices are all the person's, the switcher can also offer **Update all my devices**, which removes
the skew L-11 came from.

**Resources.** My devices, and only mine, exchange capacity readings over iroh. The orchestrator asks the daemon for
a placement and runs a task on another of my devices through that device's core, over the daemon's
authenticated channel, never a raw port. The branch travels through the git remote: the task's
worktree is made on the target device from the pushed base and its result pushed back. A device that
lacks the project's clone is not a candidate.

### 7.6 My configuration follows me

Asked by the owner on 2026-12-16: plugins, MCP servers, credentials and the other settings of their
Claude accounts are synced between their devices, as far as the vendor allows, and **asked when a new
device is enrolled**.

**Builds on what exists.** On one machine Claudio already keeps several accounts' configuration in
line ([accounts.md](../accounts.md),
[plans/account-configuration-and-project-rules.md](account-configuration-and-project-rules.md)):
links for files the CLI only reads, plugins reconciled with `claude plugin` commands, user MCP
servers through the `--mcp-config` overlay, and MCP sign-ins copied by the S6 reconciler. Every one
of them takes the **default account** as its source. Across devices the source becomes the
**person's profile**: the desired state, kept as operations in the person's own log, synced to their
devices only and encrypted to them. Each device applies it to its default account with those same
reconcilers, which then carry it to its shared accounts as today. No new way of touching the CLI.

| What | Travels | How it is applied on a device |
| --- | --- | --- |
| Plugins, marketplaces, enabled plugins | yes | `claude plugin marketplace add`, `plugin install/update/uninstall --scope user` (the plugin reconciler) |
| User MCP servers | yes | `claude mcp add -s user` and the overlay; a stdio server whose command is not found here is listed as "not installed on this device", not broken |
| User `CLAUDE.md`, rules, agents, skills, commands, output styles, `keybindings.json` | yes | written as the files the CLI reads |
| `settings.json` (permissions, env without secrets, hooks) | yes, per key | merged per key; a hook whose script path does not exist here is reported, not run |
| Claudio's own settings (rotation rules, presets, guards, decision points) | yes | Claudio's own JSON documents |
| MCP sign-ins with no refresh token, or seen not to rotate | yes, opt-in | the S6 reconciler's copy rules, now with a device as the source |
| MCP sign-ins that rotate their refresh token | **no** | a sign-in once per device: two devices refreshing one grant would revoke it for every one (S6) |
| API keys and the vault's secrets (code hosts, trackers) | yes, opt-in per secret | the vault on each device, encrypted to the person's devices |
| **Claude account logins** (`claudeAiOauth`) | **no** | the account *list* travels (names, labels, rules), and the new device asks to sign in to each one with the in-app sign-in; copying an OAuth login between machines is a second login of ours in all but name, and a rotating refresh token used from two devices signs both out |
| Usage history, the CLI's caches and state file | no | per device |
| Transcripts | **to my own devices only**, not in the profile | pulled by each of my devices from the others through the gateway and kept as plain files only the person can read, so a chat of a device that is off can be read and continued elsewhere ([chats-across-devices.md](../chats-across-devices.md)); to other people only by the person's explicit share (§2) |

**Enrolment asks**, one switch per row above that travels (all on by default except secrets, which
are listed one by one), and can be changed later per device on the *Me* page. A headless box or a
shared machine can take the plugins and settings without any secret.

**Rules that keep it sane.**

- **Per-item last writer wins**, with the device that made each change recorded; a change made in a
  terminal `claude` outside Claudio is picked up by watching the default account's files and becomes
  an operation, tagged so its application on the other devices is never read back as a new change
  (no ping-pong).
- **Platform-specific values** (paths, binaries, macOS and Linux) are kept per device when they
  differ; the profile holds the shared part and each device's override.
- **A canary per CLI version**, as `runCanary` does for the accounts, before any reconciler writes
  on a device; a failing check stops that kind of write and says so.
- **What the vendor does not allow is not synced**: anything the CLI keeps in an undocumented place
  stays out unless a canary guards its format, as `mcpOAuth` is guarded today.

### 7.6b What the local spikes changed (2026-12-17)

Spikes S1 and S2 ran on one machine over loopback ([mesh-s1-local.md](../reports/mesh-s1-local.md),
[mesh-s2-local.md](../reports/mesh-s2-local.md)). Two device daemons edited one card apart and
converged to the same projection hash 2.6 ms after reconnecting; every invalid operation was refused;
three devices wrote 10,000 operations through per-device refs, converged, and a plain clone saw none
of the refs. Taken into the design, by the orchestrator, from their recommendations:

- **Encoding and verification (§7.2).** Operations are signed over a canonical binary encoding with a
  version byte (postcard); JSON only for the RPC and display. Catch-up verifies the hash chain of a
  batch and the signature at its head (ed25519 batch verification); live operations keep one each.
- **Claims and presence are not log operations (§7.2, §7.3).** They are signed ephemeral messages over
  iroh; only `item.set assignees` is durable. Renewals every few minutes would otherwise grow the log
  and the refs for ever.
- **Removal decides "after" by heads.** The owner's removal entry records the heads of the removed
  person's devices it had seen; a later operation of theirs is accepted only with a clock before the
  removal, and this last window trusts the member's clock (said, not hidden). A late removal rebuilds
  the projection. Each writer fetches the owner's ref before sealing a batch (a ~9 ms no-op fetch), so
  no batch is sealed to a removed member after the removal is public.
- **Membership is written from one device at a time**, the one holding the person key that is online;
  if two forks still happen, the lower entry hash wins and the loser's dependents are re-validated.
- **Done by a person** covers every operation that can write a status (`item.set status`, `item.move`,
  `item.create`); an agent cannot write membership. Rank ties break by item id.
- **The daemon** keeps the log on disk with an index (its own SQLite file) and loads only the
  projection; binds the addresses settings give it (iroh binds every interface otherwise); admits
  before disclosing (the dialler shows its certificate first). Device certificates and revocations
  are replicated project state and travel in the refs too.
- **Git refs (§7.3).** Pushes are batched and debounced per project (live sync is iroh's job: per-op
  pushes cost 154 s for 10,000 operations against 8.7 s in batches of 100); reads go through a git
  library (gitoxide) or one long-lived `git cat-file --batch`, not a process per batch; compaction
  writes a per-device root of the operations that can still win, keeps their signatures, replaces the
  device's own ref, and runs after every member removal; ref paths use opaque ids and sequence ranges
  live inside the ciphertext; fetches use an explicit URL and refspec with `--no-write-fetch-head`,
  never a `remote.*.fetch` entry in the person's clone. A `git clone --mirror` or a backup does copy
  the refs: their content stays opaque.

Left to the owner: §12, questions 1 and 2.

### 7.6c What the LAN spikes changed (2026-12-17)

These runs used the owner's two PCs on one LAN, with relays off:
[reports/mesh-s1-lan.md](../reports/mesh-s1-lan.md),
[reports/mesh-s1b.md](../reports/mesh-s1b.md) and
[reports/mesh-s1c.md](../reports/mesh-s1c.md). They confirm the design. They also set the
following, which overrides earlier sections where the two disagree.

**Op log (§7.2)**

- **An authentic op made after its author's removal is kept and excluded, never dropped.** Every
  device keeps it in the log and leaves it out of the projection, so heads converge whatever order
  the removal and the op arrive in. Compaction may drop such ops later.
- **Verification is one hash chain plus one signature per run**: 3.8 µs per op, against 57 µs to
  check every signature. A run that fails falls back to checking each op, and the daemon
  rate-limits peers that make it do so.
- **Edits close in time are a conflict.** Last-writer-wins between devices is only as good as their
  clocks, and PC-Yeyo's jumped by up to 0.9 s. When two devices edit the same item within about 2 s,
  the person is shown a conflict instead of a silent winner.

**Connections and presence (§7.1, §7.5)**

- **One connection per pair of devices.** The connection dialled by the lower device id wins, and a
  newer connection from the same dialler replaces an old one.
- **Presence uses an explicit heartbeat**, not iroh's defaults, which took 33 s to notice a killed
  peer. The settings: a heartbeat every 1 s, offline after 3 s without a frame, and a QUIC idle
  timeout just above that.
  - Measured with these settings: a graceful stop is seen in 4 ms, a killed device in 3.3–3.8 s,
    and a restarted daemon is back in 12–53 ms.
  - A device that is off is answered `device-offline` at once, never waited on.
- **What a refused peer still learns.** It completes the QUIC handshake, so it learns that a known
  endpoint id answers at an address. It learns no certificate, name, head or op. Admission is
  re-checked when membership changes, and a removed person's sessions are closed.

**Enrolment (§3.2)**

- A device is enrolled over iroh with a six-digit code bound to both endpoint ids.
  - The person must confirm that the code matches on both screens, not only press *Approve*.
  - The QR code carries the new device's id and address.
  - The enrolling device rate-limits requests and caps how many can be pending.
- The approving device records the new device's address, and the device list carries it to the
  person's other devices.

**Access through my devices (§7.5)**

- **A forwarded request is "person P through device D".**
  - It reaches the target core as a `device:<id>` actor, which the core's authorisation and audit
    know, like `server:<tokenId>` today.
  - It arrives over the daemon's local socket, never as a bearer token. In the spike, the daemon
    held the owner's token, worth the whole account.
  - On the entry device, the forwarding listener is a route of the core, behind the core's own
    sign-in, not an open port of the daemon.
- **Cost on a LAN.** Forwarding over the daemons' connection costs about 0.4 ms at the median over a
  direct, already open HTTPS connection, and saves about 8 ms over one that has to set up TLS. An
  event stream adds 0.3 ms per chunk.
  - Bursts are about twice as slow (5,000 events: 249–325 ms against 110–148 ms). The phase 2 build
    needs to tune the stream window and batch chunks into fewer frames.
- **Streams.** A forwarded stream ends when its device goes away, and the client resumes it with
  `Last-Event-ID`, which passes through intact. A restart of the target core, as opposed to its
  daemon, sends `stream.resync`.

**My configuration (§7.6)**

- **The profile is a stream of signed per-item operations**, and enrolment is its first batch. It
  is 92 KB signed (31 KB gzipped) for the owner's 39 items.
- **Enrolment takes about 50 s**, almost all of it the vendor's plugin installs. Files, settings and
  MCP servers apply first, in about 1 s; then each plugin shows its own progress.
- **Values with a path are per device by default.** That covers marketplaces with a `directory` or
  `file` source, stdio `command` and `args`, and hook scripts.
  - Every path is checked against the `PATH` the daemon runs with. One that does not exist shows as
    "not on this device", with the missing path.
  - A directory plugin is keyed by its repository key, because its id differs between devices.
- **Secrets inside server definitions** (`headers`, `env` values that look secret) travel with the
  value withheld. The value joins the vault's opt-in secrets; until then the server shows "needs its
  secret on this device".
- **Text files merge three-way** against the last common value: `CLAUDE.md`, rules, agents and
  skills. Only a conflicting hunk falls back to last-writer-wins, and the losing text is shown to
  the person.
- **No echo.** After each write, the applier keeps a per-item hash of what the CLI holds, re-reads
  the item, and emits an operation if the result differs from what it wrote.
- **Guards stay on each device.** `permissions`, `hooks`, `skipDangerousModePermissionPrompt` and
  any setting that loosens a guard do not apply on another device until the person confirms them
  there. A file watcher cannot tell an agent's edit from the person's.
- **Sign-ins.** The S6 copy works across machines and CLI versions, but none of the owner's current
  sign-ins qualify (all hold refresh tokens). Most MCP sign-ins will be one per device, and
  enrolment lists them.

**Packaging (§10, S3)**

- Plan for 5.8 MB per architecture, 2.8 MB gzipped. The release build was byte-identical on the two
  machines.

### 7.6d What the remote spikes changed (2026-12-19)

These runs used the daemon itself, against GitHub and GitLab
([reports/mesh-s2-remote.md](../reports/mesh-s2-remote.md)) and between the two PCs through n0's
public relays ([reports/mesh-s1-remote.md](../reports/mesh-s1-remote.md)). They confirm the design,
and they force the following decisions. Where these disagree with earlier sections, these win.

**Git refs (§7.3, §7.4)**

- **A round costs two connection set-ups, not bytes.** Measured round times:

  | Transport | Round with ops | No-op round |
  | --- | --- | --- |
  | HTTPS (GitHub, GitLab) | 2.4–2.6 s | 0.76–1.0 s |
  | SSH to GitHub | 4.5 s | 2.0 s |

  A batch of 1,000 ops costs what one op costs. The 60 s period and 2 s debounce stay.
- **Neither host shows or protects these refs.**
  - Branch lists, tags, activity and CI ignore `refs/claudio/*` and `refs/claudio/placement/*`:
    0 runs and 0 pipelines from about 400 pushes.
  - GitLab's protections do not reach these refs either. A protected `*` left them writable by any
    member with push rights.
  - So a device re-pushes its own ref when it finds it missing or behind on the remote, not only at
    its next write.
- **A sealed batch stays under 32 MiB, and a re-root is split into several commits.**
  - Both hosts refuse a blob over 100 MiB, after the whole upload; GitHub also warns above 50 MB.
  - A refused push (`pre-receive hook declined`) is reported as `push-refused`. It is never taken for
    a non-fast-forward, which today re-roots and force-pushes again.
- **Compaction removes nothing from a forge.**
  - Both hosts serve an unreachable commit by id, even after every ref is deleted.
  - The guarantee after a removal is the re-keying alone: a removed member cannot open what is sealed
    after their removal.

**Relays (§7.1, §7.5, §7.6c, §12 answer 1)**

- **n0's public relays are a fallback, not the product's path.**
  - They carried about 120 KiB/s per device pair, both directions together, at 73 ms round trip.
    A 40 KiB page took 0.3 s, a 200 KiB page 1.7 s.
  - n0 documents them as rate-limited and for development only.
  - Production uses a relay the owner chooses. The owner chose a self-hosted `iroh-relay` gated by
    an access token (§12 question 6, answered 2026-12-19).
- **Presence on a relay path tolerates queueing.**
  - A forwarded transfer of 1 MiB or more starved the heartbeat for up to 9 s, so the 3 s window
    closed the session and cut the transfer.
  - On a relay path, any frame received from the device counts as a sign of life, and the offline
    window is at least 15 s.
- **Forwarding over a relay is paced.**
  - Bodies stay below the path's rate, so control frames still pass.
  - The person is told that the device is reached through a relay before a large answer.
  - A body over a few MiB is refused or deferred.
- **When a direct path exists, iroh takes it** within 160 ms of the connection coming up. Restarts
  recover in about 0.3 s through the relay. A restarted entry daemon needs 1.4–2.4 s, because a
  cold start waits about 3 s for its home relay.

**Built (2026-12-19)** on `fix/mesh-refs-and-relay`: the 32 MiB cap with split commits,
`push-refused`, self-repair of a missing or rewound ref, presence on any data with a 15 s window on
a relay path, paced forwarding with `too-large-for-relay` and `via`/`slow` for the core, and one
write per `project.append` ([mesh-projects.md](../mesh-projects.md#git-refs-73),
[mesh-daemon.md](../mesh-daemon.md#transport-and-presence)). The relay's rate stays 64 KiB/s by
default through n0's relays; through the owner's own relay it is 4 MiB/s (§12 question 6).

## 8. Language

| Option | For | Against |
| --- | --- | --- |
| **Rust daemon** (chosen) | iroh, age, ed25519, git (gix) and every CRDT and local-first auth library of the field are Rust-native; one static binary; the boundary already exists as a child process | a second toolchain in CI and in every package (.deb, AppImage, Docker, macOS arm64) |
| Go | easy static binaries; any-sync (Anytype) is the closest production system | iroh for Go is not official; poorer CRDT and auth libraries; more to rewrite |
| TypeScript | no new toolchain | keeps depending on `@number0/iroh` bindings (the `Buffer` issue is still open on 1.2.0), and the host is already out of process |
| Python | — | packaging into Electron and .deb, and no serious P2P stack |

The UI (React) and the core (Node) are not rewritten: the agents' runtime is the Claude Code CLI,
and nothing in this feature needs their rewrite.

## 9. Phases

0. **Spikes** (§10). No product code.
   - **Memory search, local.** §6.3 and §6.4 over today's journal, `CLAUDE.md` and items: it needs
     none of the mesh, so it can ship while the spikes run, and the shared memory of phase 3 only
     adds where entries come from.
1. **Person and devices.** Person key, device certificates, *Me* page ("I am Jose, these are my
   machines"), devices that find each other, and the person's profile with the enrolment questions
   (§7.6). Collaborators removed.
2. **My machines.** Every device as a daemon, presence and capacity, the device switcher and
   forwarding over iroh (§7.5), aggregated views, Update all my devices, placement of orchestration
   tasks. Servers is removed once the owner has used phase 2 from the phone to PC-Yeyo to PC-Rati,
   with one of them off.
3. **Shared projects and the board.** Membership chain, invites, the operation log, git refs and
   encryption, the All projects board with assignees among members, *For you*, intake policies, and
   the journal as shared project memory with structured decisions (§6.2).
4. **Coordination.** Claims on items and branches, channel, messages, wake policy, the MCP tools.
5. **Bridges.** External trackers sync against shared items; A2A only if asked.

Each phase is an orchestration with its own design round for the screens
(`design-with-references`, `claudio-ui`).

## 10. Spikes, before any decision is final

- **S1, daemon and two machines.** Rust daemon with iroh 1.x on the owner's two machines across
  different networks: device certificates, the op log, 2 writers moving the same card offline then
  reconnecting; check convergence and that an invalid op is refused. Measure binary size, memory and
  time to sync 10,000 operations.
  The LAN half is done ([reports/mesh-s1-lan.md](../reports/mesh-s1-lan.md)). The relay half is done
  with the daemon ([reports/mesh-s1-remote.md](../reports/mesh-s1-remote.md)): n0's public relays,
  the upgrade to a direct path, restarts (§7.6d). Still open: hole punching across two real
  networks, IPv6, more than two devices, a self-hosted relay, and the log on disk with an index.
- **S2, git refs.** Per-device refs on a scratch repository on GitHub and GitLab: push/fetch cost,
  ref count growth, age encryption, a member without push rights.
  Done: locally ([reports/mesh-s2-local.md](../reports/mesh-s2-local.md)) and with the daemon against
  both hosts ([reports/mesh-s2-remote.md](../reports/mesh-s2-remote.md), §7.6d). Still open: a member
  without push rights (a second account), and GitHub rulesets (they need GitHub Pro).
- **S3, packaging.** Cross-compile for linux x64/arm64 and macOS arm64 in CI; ship in the .deb,
  AppImage, Docker image and Electron; measure CI time added.
- **S1c, my configuration.** Enrol PC-Rati with the profile of PC-Yeyo: plugins, user MCP servers,
  user files and one non-rotating MCP sign-in applied through the existing reconcilers; a stdio
  server missing on the target; a change made in a terminal `claude` on one device reaching the other
  once and only once.
  Done over rsync ([reports/mesh-s1c.md](../reports/mesh-s1c.md)). Still open: the profile's push
  over iroh, and more than two live devices.
- **S1b, my devices.** On PC-Yeyo and PC-Rati: enrol a device, forward a page and an event stream
  from one core to the other over iroh, PC-Rati off then on again; measure the added latency against
  today's HTTPS gateway.
  The LAN half is done ([reports/mesh-s1b.md](../reports/mesh-s1b.md)), and so are runs through a
  relay, request bodies included ([reports/mesh-s1-remote.md](../reports/mesh-s1-remote.md)). Still
  open: the comparison against today's gateway with the owner's credential, the terminal socket, and
  a restart of the target core.
- **S4, wake and claims.** A claim renewed by the core, a message that wakes a chat through the CLI's
  documented input, with the policy refusing and allowing. The local part is done (§5.6). Still
  open:
  - the same over iroh between the two machines: delivery latency, loss, and a holder cut off by a
    partition;
  - an injection run with tools on;
  - writing to a busy CLI;
  - how the `--resume` respawn interacts with run slots and account rotation.
- **S5, memory search.** Index this repository's own `docs/` decisions and plans and the journal of
  the owner's projects in FTS5; write 30 real questions (half in Spanish) with the entry that should
  answer each; measure recall@5 with `unicode61` alone, with Porter, and with Tantivy's stemmers.
  Choose the tokenizer from the numbers.
  Also check, against the CLI in use, where its auto memory lives per account and what it loads, and
  render a user memory entry from one device into the other's memory files.
  Done ([reports/mesh-s5-memory.md](../reports/mesh-s5-memory.md), after
  [memory-search-s5.md](../reports/memory-search-s5.md)): the tokenizer stays (§6.3), and the CLI's
  paths, loading and a rendering between two config dirs are measured (§6.0). Tantivy itself was not
  run (a network install); its Spanish stemmer was. Still open: rendering across two devices, which
  is the mesh's copy (§7.6).

## 11. Risks, from prior art

- **Locks that agents hold** collapse throughput (Cursor, 20 agents down to the work of 1–3) →
  Claudio takes, renews and releases claims; they expire; they cover items and branches, not files;
  one worktree per item stays the isolation.
- **Agents coordinate badly by messages** (CooperBench, 2026) → structure first (assignee, claims,
  worktrees), messages as a complement.
- **Access control without a server** is an open research area (Keyhive, Kleppmann's PaPoC 2025
  keynote) → single signer, per-operation validation; rules between one person's own devices stay
  cooperative and are said to be.
- **Concurrent revocation**: an operation signed just before a member's removal arrives after it →
  validate against the chain position the op names, refuse ops after removal.
- **Tool growth**: Beads grew heavy (Dolt, leases, HTTP API); git-bug struggles to keep maintainers →
  keep the op set small and versioned (`v1` in the ref path).
- **iroh**: the core is 1.0 and wire-stable; iroh-gossip and iroh-docs are 0.x and gossip will break
  its protocol before 1.0 → use only core iroh.
- **CRDT libraries' maturity**: Loro's 1.13.9 changelog fixes a movable-tree divergence → not on the
  critical path (§7.2).
- **Ref sprawl** on big repositories → one ref per device and project, compacted snapshots.
- **Stale and contradictory memory** is where agent-memory systems score worst (MEME, 2026) →
  `supersedes` on decisions, approval by a person, lessons' decay.
- **Vocabulary mismatch** in BM25 (a Spanish question, an English entry) → agents query in English,
  S5 measures it, embeddings or Tantivy stemmers as the measured fallback.
- **Memory as an injection path**: a teammate's approved entry reaches my agents → fenced as
  untrusted, never handed to `bypassPermissions` chats unasked.

## 12. Open questions

Answered on 2026-12-16 and moved into §2 and §6.0: key recovery (both ways), several assignees,
encryption always on, the use of Servers phase 2 must keep, approval of project memory (any member by
default, and the owner may restrict it to some members), and the three memory levels.

Answered on 2026-12-17 (owner):

1. **The daemon's network default: LAN from the first start.** iroh binds to every interface, with
   direct connections on the LAN and n0's relays for devices elsewhere. Admission comes before
   disclosure: a peer that is not an enrolled device or a member learns nothing.
2. **The age recipient type: X25519**, what SOPS reads today, about 200 B per member per batch.
   Post-quantum recipients (`mlkem768x25519`, about 1.3 KiB per member per batch) get a dated review
   once SOPS supports them. Switching later means re-keying a whole project.
3. **Merging: the owner approves each pull request of this plan**, green CI or not.
4. **Spikes across the two PCs: allowed on the LAN only** (S1, S1b and S1c, the last applying the
   owner's Claude configuration to PC-Rati through the reconcilers, never copying logins). No
   firewall or router change; an automatic shutdown is scheduled before each one starts.
5. **S2 remote runs on both forges**: a private scratch repository on GitHub and one on GitLab.

Answered on 2026-12-19 (owner), from [reports/mesh-s1-remote.md](../reports/mesh-s1-remote.md):

6. **Which relay carries devices off the LAN? A self-hosted `iroh-relay`**, at
   `https://relay.josegarrido.dev` on the owner's server, limited to 8 MiB/s per client and gated by
   a shared access token. n0's public relays (about 120 KiB/s, for development only, §7.6d) stay the
   default for a device without a token; n0's Shared Relays (19 USD a month, 5 MB/s) were not
   chosen.
   - The daemon takes the token from `--relay-token-file`, never logs it, sends it only to relays
     named by URL, and paces forwarding through them at 4 MiB/s (64 KiB/s through n0's).
   - The person sets it on the *Me* page's *Advanced* fold (decision 1.9 A). It is sealed in the
     vault, write-only through the API, and refused to chats and to other devices.
   - Built on `feat/mesh-relay-token`
     ([mesh-daemon.md](../mesh-daemon.md#the-persons-own-relay)).

## 13. Definition of done

The plan is complete when every item below holds **on `main`**, after the integration branch
`alpha/people-mesh` has been merged into it, each checked against the running app and not only the
tests:

1. Phase 0: memory search (FTS5 `bm25()`, the three levels with their filter, `memory_search` /
   `memory_get`, handoff by relevance inside 16 KiB) merged; spike reports S1, S1b, S1c, S2, S3, S4
   and S5 written under `docs/reports/` with their numbers, and every decision they forced recorded
   in this plan.
2. Phase 1: person key, device enrolment by code/QR with the §7.6 questions, revocation, recovery
   file and recovery by another device, the *Me* page, the person's profile applied through the
   existing reconcilers; Collaborators' code, routes, pages, MCP tools, docs and specs removed.
3. Phase 2: every device as a daemon, the device switcher, pages and event streams forwarded over
   iroh, aggregated views, Update all my devices, automatic placement of orchestration tasks; the
   owner has gone phone → PC-Yeyo → PC-Rati with one PC off; the chats of a device that is off stay
   listed (dimmed, "off · seen 2 h ago"), read only from their copy, and continued on another device
   with what was left behind said first and the original marked
   ([plans/chats-across-devices.md](chats-across-devices.md)); Servers' code, routes, pages, docs and
   specs removed.
4. Phase 3: shared projects (owner-signed members, invites), the operation log with per-operation
   validation, git refs always encrypted, several assignees, intake policies, *For you*, the All
   projects board, project memory shared with structured decisions and approval rules.
5. Phase 4: claims taken and renewed by Claudio, the project channel, direct messages, the wake
   policy, the `mesh_*` MCP tools.
6. Phase 5: external trackers synced against shared items.
7. The `claudio-mesh` Rust daemon builds and ships in CI for linux x64/arm64 and macOS arm64, in the
   .deb, AppImage, Docker image and Electron.
8. Docs: `docs/people.md` (or the names the build settles) for each feature, `docs/status.md`,
   `docs/rest-api.md`, `docs/cli-surfaces.md`, the design system for every new screen, this plan's
   Outcome; every doc added to the knowledge base after its merge.
9. Nothing open: no pull request of this plan left unmerged, `main`'s CI green after the last merge,
   every worktree and branch of this plan removed.

## 14. How it is delivered

- **Order**: §9's phases, one pull request per phase at least (a phase may split), each from a fresh
  branch of `main`. Phase 0's memory search and the spikes run in parallel.
- **Two machines.** Orchestrations and chats run on this machine and on PC-Rati, through each
  Claudio's own API (the owner's authorisation, 2026-12-16), to work in parallel. **Both machines run
  Sluice and the toolchains** (PC-Rati: Node 22.24, pnpm, Sluice 0.12.2, Rust 1.100, set up on
  2026-12-16), so a branch is verified on the machine that built it; checks are spread across both,
  never all on one (the owner's rule).
- **One orchestrator.** The agent running this plan's goal is the brain of the operation (the
  owner's words, 2026-12-16): it designs every task graph, chooses where each runs, launches and
  watches the orchestrations on both machines, integrates their branches and cleans up after them.
- **Parallel without collisions.**
  - Before launching, each orchestration gets an **ownership list** (packages, directories, files)
    recorded in this plan's Outcome; two orchestrations running at once never own the same path, and
    shared contracts (`packages/shared/src/types.ts`, OpenAPI schemas, i18n catalogs, `docs/status.md`)
    are owned by one task at a time or changed in a short serial step between waves.
  - **The integration branch is `alpha/people-mesh`** (owner, 2026-12-17: the work takes weeks and
    must not break production). Every pull request of this plan targets it, never `main`.
  - Every orchestration starts from current `alpha/people-mesh` on a branch of its own and is
    rebased onto it before its pull request. Pull requests merge one at a time, the next rebased on
    the result.
  - `main` is merged into `alpha/people-mesh` regularly, through a pull request, so the drift stays
    small and fixes on `main` reach the plan's work.
  - At the end, one pull request merges `alpha/people-mesh` into `main`, with the owner's approval.
  - Work is placed by load: each machine's `sluice status` (budget, memory, running gates) and free
    disk decide where the next orchestration and its gates go; never two heavy builds on one machine
    while gates run there.
- **The CI-speed work on PC-Rati comes first where it overlaps.** A chat on PC-Rati
  (`21048cb2`, from [plans/ci-speed.md](ci-speed.md) and its research) is speeding up CI and the
  local development flow (#230–#233, #239, #242 so far). It is watched until it has finished
  completely (its chat idle with nothing pending, its pull requests merged or closed); then this
  plan's branches are rebased onto `main` and adopt its flow (gates, shards, local checks) before
  their next pull request. Until then no task of this plan edits `.github/workflows/`, `e2e/`'s
  runner, `scripts/ci-checks.mjs` or `.sluice.toml`.
- **Free space as work lands.** Disk is checked before each launch on both machines (PC-Rati was at
  91 % on 2026-12-16). As soon as a branch is integrated or merged, its worktrees are removed with
  `git worktree remove`, its local and remote branches deleted, and its build outputs (Rust `target/`,
  `node_modules` of removed worktrees, e2e artifacts) dropped; `git worktree prune` and a check that
  nothing unmerged is lost run before any removal. A worktree with unmerged or uncommitted work is
  never removed.
- **Design before code** for every screen: `design-with-references`, then `claudio-ui`, the owner's
  choice recorded here, `/ui-review` before a UI task is called done.
- **Built through Claudio's orchestrations**, with the orchestrating agent choosing each task's model
  by its demands (opus for security, networking, crypto and architecture; sonnet for specified UI,
  refactors and prose; haiku only for mechanical work), effort medium by default, high where security
  decides; never the fable model.
- **Checks**: everything through Sluice's `verify`; before every push of a pull request, the whole
  e2e suite once (`gates: ["e2e"]`, no `extra_args`); CI watched with fail-fast and red checks fixed
  at their cause, never rerun until green.
- **Merging**: a pull request into `alpha/people-mesh` is merged (squash) by the coordinator once its
  CI is green (owner, 2026-12-17 afternoon: asking for each one was a bottleneck); only the final
  alpha→`main` pull request waits for the owner. A pull request that merges `main` into alpha uses a
  merge commit, so the next one does not replay the same conflicts. Never a push to `main` or to
  `alpha/people-mesh`, and never a merge-train approval.
- **The owner is asked** before anything that touches the network of their machines (PC-Yeyo,
  PC-Rati), before any decision this plan leaves to them, and whenever a spike's numbers contradict
  this plan.
- **Commits and PRs** follow Conventional Commits, English, with no co-author line and no mention of
  Claude or AI.
- **Progress** is kept in this plan's Outcome section, phase by phase, so a new session picks up
  where the last one stopped.

## 15. Sources

Checked 2026-12-16: [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams.md) ·
[Cursor, self-driving codebases](https://cursor.com/fr/blog/self-driving-codebases) ·
[CooperBench](https://arxiv.org/html/2601.13295v1) ·
[Before the Pull Request (grite)](https://arxiv.org/html/2606.19616) ·
[grite](https://github.com/neul-labs/grite) · [Beads](https://github.com/steveyegge/beads) ·
[Thoughtworks Radar, Beads](https://www.thoughtworks.com/en-cl/radar/tools/beads) ·
[mcp_agent_mail](https://github.com/Dicklesworthstone/mcp_agent_mail) ·
[Keyhive](https://www.inkandswitch.com/keyhive/notebook/01/) ·
[Kleppmann, PaPoC 2025](https://martin.kleppmann.com/2025/03/31/papoc-keynote-byzantine.html) ·
[p2panda](https://github.com/p2panda/p2panda) · [any-sync](https://github.com/anyproto/any-sync) ·
[iroh 1.0](https://iroh.computer/blog/v1) ·
[iroh-gossip road to 1.0](https://www.iroh.computer/blog/iroh-gossip-road-to-1-0) ·
[Loro](https://github.com/loro-dev/loro) · [y-octo](https://github.com/y-crdt/y-octo) ·
[A2A](https://github.com/a2aproject/A2A) · [SQLite FTS5](https://sqlite.org/fts5.html) ·
[Turso, beyond FTS5 (Tantivy)](https://turso.tech/blog/beyond-fts5) ·
[MEME, evolving memory evaluation](https://arxiv.org/pdf/2605.12477) ·
[mem0, memory retrieval strategies](https://mem0.ai/library/context-engineering/memory-retrieval-strategies-for-ai-agents) · [Habr, CRDT conflicts](https://habr.com/en/articles/946722) ·
[davidloor.com, agents overwriting each other](https://davidloor.com/es/blog/how-to-keep-multiple-coding-agents-from-overwriting-each-other).

## Outcome

Progress, newest last. Each entry: date, what landed or started, where it runs, what it owns.

- **2026-12-16.** Plan written and agreed with the owner; the owner set the goal that runs it to the
  end. PC-Rati set up for checks (Node 22.24, pnpm, Sluice 0.12.2, Rust 1.100); the `rati` helper
  reaches it without prompts. The CI-speed chat `21048cb2` on PC-Rati is still working (#233, #239,
  #242 open): until it finishes, no task here touches CI files (§14).
- **2026-12-17.** Plan PR #248 opened (all gates and the whole e2e suite passed locally). Freed
  disk here by removing the worktrees of merged PRs #164, #165 and #172 and regenerable build caches
  (96 % → 93 %). Launched:
  - PC-Rati: graph `claudio-memory-search` (`1de8962a`), phase 0 memory search per §6.5, on
    `feat/memory-search` (worktree `~/Escritorio/repos/projects/claudio-memsearch`). Owns
    `packages/core/src/memory-search/`, `db.ts` (last migration), `journal.ts` handoff,
    `packages/mcp`, memory types and routes, `docs/memory-search.md`, `docs/reports/memory-search-s5.md`.
  - This PC: graph `claudio-mesh-spikes-local` (`894ce4e4`), the loopback-only parts of S1 and S2,
    prototypes under `~/spikes/`, reports on `docs/mesh-spikes`. Owns `docs/reports/mesh-s1-local.md`
    and `docs/reports/mesh-s2-local.md` only.
  - Waiting on the owner: S1/S1b across the two PCs (network), S2 against GitHub/GitLab, merge rights.
- **2026-12-17.** Local S1 and S2 completed (`894ce4e4`, 6.88 USD): reports merged into this branch,
  their recommendations taken into §7.6b, two questions added to §12. Spike worktrees removed.
- **2026-12-17.** Phase 0 graph `1de8962a` on PC-Rati completed (m1–m5). Its integration became
  `feat/memory-search`, rebased onto main without conflicts; `scripts/unit-timings.json` gained the
  two new core test files. Main now carries the CI-speed flow (#246, #250, #252, split `test-*`
  gates, docs-only short path); this branch merged main and pushes through the branch's own
  `.githooks` (`core.hooksPath` points at the main checkout, whose hooks predate #252). The CI-speed
  chat still has #245 open, so the §14 freeze on CI files stays.
- **2026-12-17.** `feat/memory-search` passed every Sluice gate and the whole e2e suite on PC-Rati
  (after regenerating the web module-graph fixture and `docs/status.md` counts in a rebase); PR #257
  opened, waiting for the owner's merge. S5's follow-ups (a stop list in `memory-search/query.ts`,
  "query in English" in the `memory_search` tool) go in a small PR after #257 merges. Launched here:
  graph `claudio-mesh-spike-s4-local` (`2f811539`), the local part of S4 (wake policy, waking an idle
  chat through the CLI's documented input, claim renewal and expiry). Owns
  `docs/reports/mesh-s4-local.md` only, on `docs/mesh-s4`. CI-speed chat: #245, #250, #253 merged,
  #255 open and an agent still working, so the freeze stays.
- **2026-12-17.** PR #257's CI failed once on an exact float comparison in a new test (`unit-core`);
  fixed with a tolerance and pushed, all e2e shards green. PC-Rati's phase 0 task worktrees removed
  (91 %, 34 GB free). Local S4 done (`2f811539`, 4.18 USD). Its report was merged here and its
  findings written into §5.6 and §10. The S4 worktrees were removed.
- **2026-12-17.** S5 follow-ups built on PC-Rati (`161fe211`, 0.53 USD) on
  `feat/memory-search-stoplist`: a stop list in `query.ts`, and the `memory_search` tool asking for
  English keywords. The owner answered §12 and set the rules for merging and spikes:
  - **No merge to `main` during the plan.** Every pull request now targets the integration branch
    `alpha/people-mesh`, created from `main`; #248 and #257 were retargeted. CI runs on pull requests
    to any base.
  - **Each pull request needs the owner's approval.**
  - **LAN spikes between the two PCs are allowed.**
  - **S2 remote runs on GitHub and GitLab.**
  - **Age recipients use X25519.**
  - **The daemon binds the LAN from its first start.**
- **2026-12-17.** LAN spikes `81201449` (S1-lan, S1b, S1c; Opus, 18.28 USD) ran between PC-Yeyo
  and PC-Rati. UDP was checked to pass both ways with `ufw` untouched. They used ports 47300–47320,
  with relays off and a 2 h automatic shutdown on both machines. No process or timer was left behind.
  - Reports merged here; their findings are in §7.6c and the §10 statuses.
  - The shutdown pattern `pkill -f claudio-mesh-spike` also matched the orchestration's own agents.
    The task narrowed it to the spike's binary; later prompts name the binary path.
  - `feat/memory-search-stoplist` passed every gate and the whole e2e suite on PC-Rati. It is open
    as PR #260, stacked on #257.
  - Waiting on the owner:
    - approval of #248, #257 and #260 into `alpha/people-mesh`;
    - creating the S2 scratch repositories (`yeyo11/claudio-mesh-scratch` on GitHub and GitLab),
      which asks for permission in the terminal;
    - S1b's gateway comparison, which needs the owner's credential;
    - leaving the LAN (relays, two networks) for the rest of S1 and S1b.
- **2026-12-17.** Phase 1, the parts with no UI, launched on `alpha/people-mesh`. Two graphs run
  side by side and own disjoint paths:
  - **This PC, `ab61ca38` (`claudio-mesh-phase1-daemon`), branch `feat/mesh-daemon`.**
    - Builds the Rust daemon: identity, device certificates and their signed list, enrolment by
      code over iroh, revocation, recovery file and recovery by another device, presence, and the
      JSON-RPC socket.
    - Then builds the core's client and supervisor for it.
    - Owns `crates/claudio-mesh/`, `packages/core/src/mesh/`, `packages/core/test/mesh-*`,
      `docs/mesh-daemon.md`, and the `.gitignore` and unit-timings entries for those.
    - Its CI wiring waits for the CI freeze to lift (S3).
  - **PC-Rati, `e0939b82` (`claudio-remove-collaborators`), branch `refactor/remove-collaborators`.**
    - Removes Collaborators per §4.
    - Owns everything Collaborators touched, plus `packages/core/src/index.ts`,
      `packages/shared/src/types.ts`, the OpenAPI schemas, i18n, `docs/status.md`,
      `docs/rest-api.md` and the web's navigation.
  - The *Me* page and the enrolment screens wait for their design round with the owner.
  - The CI-speed chat is still measuring runs (idle between them), so the freeze stays.
- **2026-12-17.** Merged into `alpha/people-mesh` with the owner's approval: #248 (the plan), #257
  (memory search) and #260 (the stop list); their worktrees and branches were removed.
  - **Phase 1 daemon** (`ab61ca38`, 11.3 USD). An independent security review found no critical
    issue, two medium (pre-admission frame reservation; a predictable socket path in `/tmp` that
    could hand the keys to another local user) and five low ones. All are fixed with tests
    (`3328c299`), and the review is recorded in `docs/mesh-daemon.md`. PR #271.
  - **Collaborators removed** (`e0939b82`, 16.07 USD, about 23,600 lines). The motion check moved
    to the not-found page, and the runner's peers tests now probe pages that remain. PR #265.
    `e2e/run.mjs` still sets two unused `CLAUDIO_COLLAB_*` variables, to drop once the CI freeze
    lifts.
  - **Rubén (`rubenfgr`) joins** (owner, 2026-12-17). He has write access, and the coordinator's
    review is enough to merge his pull requests. Coordination runs through GitHub: the `mesh`
    label, a milestone per phase, issue #266 (how we work, pinned), #267 (his first package: the
    core wiring and the `/me` and `/devices` routes, after #265 and #271), #268 (the design round
    for the *Me* page) and #269 (the coordinator's phase 1 work). A ruleset now protects `main`
    and `alpha/people-mesh`: pull request with one approval, the `test` check green, no
    force-push or deletion, and admins can bypass.
  - **The S2 scratch repositories still wait for the owner to create them**: the permission
    prompt times out before the owner sees it.
- **2026-12-17, afternoon.** The owner lets the coordinator merge into `alpha/people-mesh` without
  asking for each pull request (only alpha→main goes to the owner), and asks that no machine and
  nobody stays idle: a package Rubén has not started is taken by whoever is free, and he gets
  another.
  - **Merged into alpha:** #265 (Collaborators removed), #271 (the daemon; its real-daemon test is
    skipped in CI until S3 feeds it a binary), #272 (this Outcome), #276 (`main` merged in, with the
    CI-speed work of 0.21.0, so the CI freeze is over) and #277 (the runner's own tests skip ports
    another program holds). Worktrees and branches of each were removed on both machines.
  - **#267 taken by the coordinator** (Rubén had not accepted the invitation yet) and built on
    PC-Yeyo: PR #281, the core wiring and the person's routes. Rubén's first issue is #278 (the
    runner's `CLAUDIO_COLLAB_*` leftovers); the *Me* page (#268) follows its design round.
  - **Running on PC-Rati:** S3 packaging (orchestration `a483ee6a`, Sonnet) and the person's
    profile of §7.6 (`c4cb0712`, Opus).
  - **S4 over the LAN done** ([reports/mesh-s4-lan.md](../reports/mesh-s4-lan.md)): sub-millisecond
    delivery, no loss once an outbox keeps messages until acked, claims freed at TTL + grace after a
    cut. With Claudio's envelope, 14 of 14 injection samples with tools on did nothing. One finding
    outside the mesh: the CLI expands `@path` in text written to a chat's stdin, envelope or not,
    attaching files without a tool call. Since agent messages and other third-party text reach
    chats today, the fix went to `main` first (#284: every `@` in text that is not the person's own
    is written as `\u0040`, [decisions/escape-at-mentions.md](../decisions/escape-at-mentions.md)),
    released as 0.21.2 before this report was published (owner's choice).
  - **Also merged:** #281 (the core wiring and the person's routes, #267), #283 (the person's
    profile), #282 (S3: the daemon built, tested and shipped in CI and every package; the real-daemon
    tests run in CI through `CLAUDIO_MESH_TEST_BIN`, which only they read).
  - **Running:** the profile wired into Core with its routes (PC-Rati), forwarding between my devices
    over iroh, phase 2's backend (PC-Rati), and phase 4's core side: claims, the wake policy and the
    inbox (PC-Yeyo).
- **2026-12-18.**
  - **Forwarding (`feat/mesh-forwarding`) and the profile in Core (`feat/mesh-profile-core`) pass
    every gate and the whole e2e suite on PC-Rati**, after three fixes: the forwarding test's fake
    daemons left sockets open, so the file never exited (it hung for 240 s); the profile's two new
    write routes lacked their audit strings, and the module graph and strings snapshot were stale.
    Both branches are pushed. Their pull requests open after the `main` sync below, so their CI
    runs with the second CI-speed round.
  - **`main` (0.21.2) into alpha**, branch `chore/sync-main-into-alpha`: alpha forked before the
    second CI-speed round, so its pull requests took 8–12 min against 7–8 on `main` (`static` 10 min
    against 6.5, each e2e shard 7–8 against 4–5), and it lacked the `@` escaping of #284.
  - **Phase 3's data layer launched on PC-Rati**: orchestration `28771bdd`
    (`claudio-mesh-phase3-oplog`, Opus, effort high), branch `feat/mesh-oplog` stacked on
    forwarding. Three tasks in a row: the signed op log, projection and membership chain; git refs
    with age and live sync over iroh; an independent security review and the gates. It owns
    `crates/claudio-mesh/**`, the new method types in `packages/core/src/mesh/protocol.ts` and
    `docs/mesh-projects.md`.
  - **Merged into alpha:**
    - #286, `main` 0.21.2 merged in with a merge commit (the next sync replays nothing).
    - #287, the image and its smoke test moved out of `static`, whose build of the mesh daemon had
      made it the run's critical path: `static` fell from 9.8 to 6 minutes, and no job now runs
      past about 6.
    - #289, forwarding. While it was in CI, a race in enrolment showed up: a refusal from the other
      device (no window open, rate limited) could beat the request being written and surface as an
      error of `devices.enrolStart` instead of `enrol.failed`, failing two crate tests about once
      in three. It now always arrives as `enrol.failed`.
    - #291, the profile wired into Core with its routes.
    - #290, phase 4's core side: claims, the wake policy, and the inbox and outbox with no
      transport yet (docs/mesh-coordination.md).
    - The worktrees and branches of each were removed on both machines. `feat/mesh-forwarding`
      stays on the remote until phase 3 merges, since phase 3 is stacked on it.
  - **Phase 3's data layer (`28771bdd`) finished.**
    - Merging alpha into it, the crate's own checks found three things no Sluice gate runs: a
      formatting diff, a clippy error, and a test that read git's English message on a machine
      whose git speaks Spanish. All three are fixed, and git now runs in the C locale.
    - Its review task left hardening commits but no record of the review, so an independent review
      (`1116f4a1`, Opus) runs on PC-Rati before the pull request.
- **2026-12-18, afternoon.**
  - **Merged into alpha:**
    - #292, spike S4's report and this Outcome.
    - #293, phase 3's data layer in the daemon. An independent review (`1116f4a1`) fixed one high
      finding (a removed member could keep writing with a clock set back) and five medium ones.
    - #294, phase 2's device gateway, the views across my devices and Update all my devices
      (docs/mesh-devices.md). Its review found three high findings. Two are fixed: with
      authentication off, any local process became an owner of the other devices; and a device
      actor could mint credentials that outlived its revocation. The third waits for the owner and
      is documented in the doc's "Threat model": code a device runs on another reaches that
      device's daemon, and so the person key.
    - #296, placement of orchestration tasks on my devices, off by default
      (docs/mesh-placement.md). Its review found two high findings, both fixed: a placed task could
      be placed again, and a chat could reach another device without the graph's guards.
  - **Running on PC-Rati:** `d42f9f91`, shared projects in Core and phase 4's transport over them,
    then its own security review.
  - **Waiting on the owner:**
    - the person key's threat model (recommended: the daemon decrypts it only to sign, with
      confirmation on that device);
    - the design rounds for every screen: the Me page, the device switcher, the aggregated lists,
      the placement switch, the board, For you, members and the agent message card;
    - the S2 scratch repositories;
    - leaving the LAN for S1 and S1b;
    - the final alpha→`main` pull request.
  - **Outside this plan:** PR #288 to `main`, account rotation at a limit, waits on one owner
    decision (whether graph steps that wait for a limit are relaunched after a restart). The
    chat running this plan saw the bug #288 fixes several times: after an account switch or a
    restart, the person's last message was sent again instead of a plain continue.
  - **Intermittent tests seen:**
    - `parked.test.ts` (a CLI's scope; the watchdog under load);
    - an OpenAI slot-eviction test;
    - the `unreachable` e2e spec.
- **2026-12-19.**
  - **Merged into alpha:**
    - #298, shared projects in Core, and phase 4's transport over them.
    - #299, the daemon built for macOS arm64, and for every architecture on pull requests that
      change it.
    - #300, spike S5 over real memory: the tokenizer stays.
    - #301, phase 5's tracker bridge: external trackers synced against shared projects' items. Its
      review found one high and five medium findings, all fixed.
    - #302, the rest of phase 3: several assignees, shared relations and milestones, intake policies,
      *For you*, and shared project memory with decisions and approval rules. Its review is
      recorded with it.
  - **Docs:** `docs/cli-surfaces.md` now lists the `mesh_*` tools, the `claudio-mesh` flags and
    `CLAUDIO_MESH_BIN`, `CLAUDIO_MESH_TEST_BIN`, `CLAUDIO_MESH_SEEDS` and the placement setting
    (§13 item 8), on `chore/mesh-tidy`.
  - **Waiting on the owner:**
    - the person key's threat model (recommended: the daemon decrypts it only to sign, with
      confirmation on that device);
    - the design rounds for every screen;
    - the S2 scratch repositories;
    - leaving the LAN for S1 and S1b;
    - the owner's run phone → PC-Yeyo → PC-Rati with one PC off, then removing Servers;
    - the final alpha→`main` pull request;
    - adding every new doc to the knowledge base after that merge (§13 item 8).
  - **Intermittent tests seen:**
    - `parked.test.ts`, the watchdog test and the scope tests: open, under load; #256 fixed a
      different race (a parked CLI's input at shutdown).
    - `chat-scheduled` e2e: fixed on `chore/mesh-tidy`; it read the first schedule row of the
      transcript, which a CI run found to be the recurring job's, not the one just fired. It now
      selects the row by its prompt.
    - `unreachable` e2e: open.
    - `flow.test.ts` under load: open.
  - **The person key's threat model, decided by the owner** (2026-12-19): the daemon never holds the
    person key in the clear, opens it only to sign, and every signature needs the person's
    confirmation on that device. Built on `feat/mesh-person-key-confirm`
    ([decisions/mesh-person-key-sealed.md](../decisions/mesh-person-key-sealed.md)): the key sealed in
    the daemon's data directory under a wrap key the vault keeps; pending signatures confirmed only
    through a capability the core hands the daemon on stdin, from the core's own process;
    `GET /me/signatures` and `POST /me/signatures/:id/approve|deny`; existing devices sealed at their
    first start. Its security review, gates and e2e follow; the confirmation screen waits for the
    design round.
- **2026-12-19, later.** The owner authorised S2 remote and leaving the LAN for S1 and S1b. Both ran
  with the daemon on branch `spike/mesh-s2-s1-remote`:
  - S2 ran against `yeyo11/claudio-mesh-scratch` on GitHub and GitLab;
  - S1 ran between the two PCs through n0's public relays.

  Reports: [reports/mesh-s2-remote.md](../reports/mesh-s2-remote.md) and
  [reports/mesh-s1-remote.md](../reports/mesh-s1-remote.md), with their decisions in §7.6d and
  question 6 in §12.
  - The scratch repositories' claudio refs were deleted. Their `main` with the CI probes stays, for
    the owner to delete.
  - Both machines' automatic-shutdown timers were removed, and no spike process was left.
- **2026-12-19 and 20, the screens.**
  - **The design round is finished.** The owner answered every question; the choices are in
    [design-system/mesh-previews/decisions.md](../design-system/mesh-previews/decisions.md).
  - **Merged into alpha:**
    - #306 and #308, the remote spikes and the ref, presence and relay fixes they asked for.
    - #307, the person key sealed at rest, with every signature confirmed on the device.
    - #309, the Tú page, with the device and person marks and the signature dialog.
    - #311, a device's kind, and the approver's choice of what a new device takes.
    - #312, the person's own relay with its access token.
    - #313, the daemon pinned into every artifact, and the intermittent parked and flow tests fixed.
    - #315, the device switcher, other devices' pages, lists across devices, Update all my devices and
      its schedule.
    - #318, where a task runs, *For you*, and a shared project's decisions. Its UI review found three
      blockers, fixed and reviewed again.
    - #319, the shared board, the Personas and Compartir tabs, agent messages and claims in chats, and
      tracker sync. Its UI review found eight blockers and then three, all fixed. The approval rule had
      been built twice; the Personas tab's stays. It also closes #278, the last of Collaborators.
    Every screen of the plan is in alpha. The reviews used fixtures for other devices and people.
  - **Intermittent tests fixed at their cause:** the signals test counted the log before both
    certificates had crossed; a refused dial may end empty before it closes; two daemon tests removed
    their directories before stopping the daemons; the accounts links test and the `for-you` and
    `health-actions` specs read too early or counted another process. Open: the relay presence test
    failed once in 25 runs under load and never in 196 more; #320 makes it say why (found since, below).
  - **Servers' removal is built and waits** in #320, a draft: every gate and the whole e2e suite pass.
    What a person loses with it is in that pull request, for the owner to decide.
  - **`main` merged into alpha** up to #317 and 0.21.3 (#288, #314, #316, #317). `main`'s migration goes
    before alpha's own, so an install of 0.21.3 or later upgrades in order.
  - **Servers goes:** the owner agreed to what is lost with it, once the run below has gone well.
- **2026-12-20, the owner's run between two real laptops.** With alpha on PC-Yeyo and PC-Rati, each with
  data of its own: linked by code, a chat started on PC-Rati and seen from PC-Yeyo, PC-Rati off and on
  again with no new link. It found five things, all in alpha:
  - #324: no splash on the web or the installed app (it replayed on every move between devices, about
    4 s); one screen when a device goes off with its pages open, instead of an error per panel; each
    device's own glyph everywhere; an empty list that no longer speaks for a device that did not answer.
  - #325: the owner did not want the chats of an off device to vanish. They stay listed, can be read, and
    continue on another device as a copy ([chats-across-devices.md](chats-across-devices.md)). This amends
    §2 and §7.6 for the person's own devices. A security review's fourteen findings were fixed first.
  - Asked for next, after this plan: searching inside every chat from the list and the assistant.
  - **`main` merged into alpha** up to 0.22.0 and #322, in #326.
  - **Two more intermittent tests fixed at their cause**, both in the test and not in the product. The
    relay presence test closed the daemon's stdin before killing it, which the daemon takes as a graceful
    stop: when its goodbye beat the signal, the device went offline in 1 ms instead of by the heartbeat
    (#320). The tracker sync test read the second device before it had heard who owns the sync (#326).
  - **"Continue here" tried on the two real PCs**, at phone size, over Tailscale, by the coordinator at the
    owner's request, with PC-Rati off: its chats listed as off, read from the copy, and the dialog said
    what stayed behind (1 unpushed commit, 1 uncommitted file), which was exact. The copy remembered the
    conversation and worked in a worktree of its own. PC-Rati back on, its chat said it had gone on on
    PC-Yeyo, with a link, and its commit and file were untouched. One defect found and fixed: the copy
    took the CLI's generated name as its title instead of the first prompt.
  - **Servers is removed**: #320 merged after that run.
  - **The relay is left for later** (owner): the feature is built, its deployment is planned in the infra
    repository, and nothing in §13 needs it.
- **2026-12-20 and 21, on `main`.**
  - **#328 merged `alpha/people-mesh` into `main`**, with the owner's approval, and 0.23.0 was published.
    `main`'s whole CI passed on it. The integration branch and the plan's other branches and worktrees
    were removed on both machines.
  - **The first run between two people on two machines** (Jose on PC-Yeyo, Ana on PC-Rati) found eleven
    defects ([mesh-two-people-run.md](mesh-two-people-run.md)). #332 fixed ten and shipped in 0.23.1, with
    `main`'s whole CI green after it. The eleventh: channel posts reached every member and no screen
    showed them, so item 5 of §13 did not hold.
  - **The channel's screen** is built in #339 ([project-channel.md](project-channel.md)): a Canal tab with
    threads, reactions, mentions and what is unread, and `mesh_channel` for agents. Its security and
    design reviews are answered, and its gates, the whole browser suite and CI pass.
  - **#339 merged on 2026-12-22**, after a run between two people on two machines with the released
    0.23.1 daemon (Jose on PC-Yeyo, Ana on PC-Rati, each an instance with its own data): a post signed
    and unread on the other device in about 0.5 s, a reply, a reaction set and cleared, what was read,
    reserved text and a word as a reaction refused, three posts written while Ana's device was off and
    read once it was back (2 s), 230 replies in a thread (the newest 200 served, 31 left out), and a
    viewer refused. The signatures to share and invite were made by the coordinator, on these test
    identities only, with the owner's leave: the API refuses a signature from an agent's process.
  - **Done:** `main`'s whole CI green after the merge, the branches and worktrees of the plan and of the
    channel removed on both machines, the new documents in the knowledge base. Later, and outside §13:
    the relay's deployment, the search inside every chat, and deleting the private
    `claudio-mesh-scratch` repositories.
- **2026-12-25.** A run with one person's three devices, each with its own clone, found that only the
  device that shared a project could ever hold it: `project.invite` refused the owner's own person.
  The owner's other devices now join with a ticket of the owner's own, which adds no entry and only
  the owner's certified devices redeem, and they hold their board back and take the shared items
  instead of doubling them ([mesh-projects.md](../mesh-projects.md#invites),
  [mesh-shared-projects.md](../mesh-shared-projects.md#sharing-inviting-joining-leaving)).
- **2026-12-25, review of the owner's devices.** An independent review found that the owner's other
  devices could not leave, that writes to old rows before the owner's board arrived doubled them, that
  pairing had no author or time limit and overwrote local work, and that the docs claimed a revoked
  owner's device was shut out for everyone. Fixed: writes wait until the board arrives and pairing
  runs once, on the owner's items from before joining, with the newer copy winning; an owner's device
  without the person key leaves while another of the owner's holds the project. The revocation gap is
  stated where the owner hands out the ticket, and its fix is designed below, not built.

## Replicated device revocations

**Status, 2026-12-26: built, as designed below, on the owner's approval.** What was built and how it
was tested is [mesh-projects.md, Replicated device revocations](../mesh-projects.md#replicated-device-revocations).
Three choices the design left open were taken while building it:

- **A device's cut across several records** (each of the person's devices that learns the
  revocation publishes its own): the largest head and the latest clock any record gives it, so what
  counts depends on the set of records held, never on their order. Per publisher the larger record
  is kept (a longer list, then a later clock, then the signature).
- **The record carries the publisher's certificate**, checked against the list, so a member checks
  a record that reaches it before the publisher's certificate op does.
- **The person's devices write the person's ref** in the new namespace (force-pushed, one commit);
  a device writes it again when the remote lacks a record of its own, so two devices of the person
  that publish at once converge. The capability is `revocations: 1` in the project hello, and
  `CLAUDIO_MESH_NO_REVOCATIONS` starts a daemon that stands in for 0.26.1 in the tests.

Work item 6's first half (the People tab marks a member's revoked devices) is built; the owner's
screen does not say yet which members run an older version (the second question below).

### The gap

A person revokes a device in their own device list (`Change::Revoke`, signed by the person key). Only
that person's devices hold the list, so only they enforce it:

- `shared()` in `crates/claudio-mesh/src/project/live.rs` checks revocation only for a peer of the
  daemon's own person. Ana's daemon admits a revoked device of Jose's live.
- The projection's `verdict()` (`project/projection.rs`) and `project_ingest_from` (`daemon.rs`)
  never look at revocations, so the device's ops count on Ana's device, and on Jose's own devices
  when Ana relays them.
- `Sync::audience` (`project/sync.rs`) drops only the daemon's own person's revoked devices, so Ana
  keeps sealing git batches to the revoked one.
- For a member the remedy is removing the person. The owner cannot be removed, so a lost owner's
  device keeps the owner's role on every other member's board: it writes and creates items (under an
  owner-only policy too) and approves decisions and memory entries. It cannot sign membership, the
  policy or the approval rule, which need the person key.

This is older than the owner's own ticket, but that ticket makes several owner devices the normal case.

### What the fix must do

Every member's daemon learns a person's revocation, verifies it against that person's key alone, and
enforces it: refuses the device's live sessions, stops counting its ops written after the revocation,
and leaves it out of the audience it seals to.

### Format

1. **The proof is the person's own list entry.** A revocation is already a `Revoke` entry of the
   person's device list, chained and signed by the person key, and the person id is that key. A
   member verifies the entries from the list's genesis to the revocation with the person id alone;
   nothing new is signed by the person key. A list holds a handful of entries (one per enrolment,
   rename and revocation), so the whole list travels.
2. **The cut is per project, by heads, as a removal's.** The device that publishes the revocation
   into a project adds the revoked device's last seq it held there, signed with its own device key
   (its certificate is in the project, so members know it is the person's). An op of the revoked
   device past that head is kept and excluded, as a removed member's is (plan §7.6b); one at or
   below it still counts. A device the publisher never saw in the project gets the removal's
   window: at most 1,024 ops with a clock before the revocation's.
3. **It travels beside the log, not in it.** A new op type would be an op that 0.26.1 daemons cannot
   decode: they would refuse it, and every later op of the device that wrote it waits for it on their
   side for ever. Instead:
   - in the refs, one sealed blob per revoked person under a namespace older daemons never fetch
     (`refs/claudio/v1r/<project>/<person>`, opaque ids as the device refs), sealed to the audience
     without the revoked devices;
   - live, a new control frame, sent only to a peer that announced it reads it in the session's
     hello. An older daemon closes the session on a control frame it cannot decode
     (`daemon.rs`, the reader ends on the first decode error), so it is never sent one.
4. **Stored per project**, beside the replica's meta, and read again at start; a later list (more
   revocations) replaces an earlier one when it extends it.

### Compatibility with 0.26.1

- A 0.26.1 daemon reads the log and the device refs as today and never sees the new namespace or the
  new frame: nothing it holds stops decoding.
- It keeps today's behaviour: it admits the revoked device and counts its ops. The fix protects the
  members whose daemon has it, so the owner's screen should say which members still run an older
  version (the session hello already carries the version).
- A newer daemon's projection differs from an older one's once a revocation excludes ops: the board
  `hash` is equal only between daemons that enforce the same revocations. Mixed versions are a
  transition, and the docs say so.

### Work items

1. Daemon: the revocation record (the person's list, the per-project head, the publisher's
   signature), its verification, and its storage per project.
2. Daemon: publish on every new revocation (`daemon.rs`, where new list entries reach the person's
   other devices) into each project where the person is a member, through the refs and the live
   frame, and fetch the new namespace in each refs round.
3. Daemon: the hello capability for the frame; never send it to a peer without it.
4. Projection: exclude a revoked device's ops past its head, and rebuild when a revocation arrives
   late, as a late removal does.
5. Live and audience: `shared()` and `Sync::audience` refuse every member's revoked devices, not only
   the daemon's own person's.
6. Core and screens: the People tab marks a member's revoked devices; the invite dialog's caveat and
   the docs' Limits change to what still holds (members on older versions).
7. Docs: [mesh-projects.md](../mesh-projects.md), [mesh-shared-projects.md](../mesh-shared-projects.md)
   and [mesh-devices.md](../mesh-devices.md).

### Tests

- The review's check: owner devices A and B and member Ana; revoke B on A; Ana's daemon refuses B's
  live session, excludes B's ops past the head, and seals no batch to B. It fails today.
- The same for a member's device (Carl's), and for a relayed op of the revoked device that reaches
  the owner's own devices through Ana.
- A revocation whose list is not signed by the person's key, or names a device of another person, is
  ignored.
- A revocation that arrives after the device's ops rebuilds the projection, equal on every daemon
  that holds it.
- A daemon that does not announce the capability gets no new frame and keeps syncing; a 0.26.1 refs
  round over a remote that holds the new namespace succeeds.
- The revoked device's own daemon sees itself revoked and writes nothing more.

### What the owner decides

- Build this, with the work items above, or keep the limit as accepted (it is stated today where
  the owner's own ticket is created).
- Whether a member's daemon that cannot enforce revocations (an older version) is shown on the
  owner's screen, and whether the owner may require a minimum version per project.

## Related

[[collaborators.md]] · [[plans/collaborators.md]] · [[decisions/remove-servers.md]] · [[plans/claudio-servers.md]] ·
[[work-items.md]] · [[team-and-flow.md]] · [[claudio-mcp-server.md]] · [[accounts.md]] ·
[[security-model.md]] · [[lessons.md]]
