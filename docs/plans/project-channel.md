---
created_at: 2026-12-21T07:30:00Z
updated_at: 2026-12-21T07:30:00Z
tags:
    - plan
    - mesh
    - shared-projects
    - channel
    - ui
---
# Plan: the channel of a shared project

**Status, 2026-12-21: being built.** Channel posts (`mesh_post`) reach every member's device and nobody
can read them: no screen shows them, and no agent tool lists them. Found as defect 2 of
[mesh-two-people-run.md](mesh-two-people-run.md); the owner designed the screen on 2026-12-20.

## The design, decided by the owner

Previews: `docs/design-system/mesh-previews/channel.html`; choices C1 to C5 in
[decisions.md](../design-system/mesh-previews/decisions.md).

- A **Canal** tab of a shared project, beside Personas, where people read and write.
- One stream, a segmented filter **Todo · Personas · Agentes**, day separators, posts grouped by author,
  a "Mensajes nuevos" marker, one-line system events between posts.
- **Threads** in a side panel (full screen on a phone, with a back arrow); **reactions** with native
  emoji and a short picker; a floating bar on hover, a `Sheet` on a phone's long press.
- An agent's post has no rail: its mark and "Agente de Ana". The person signs with their own name.
- Messages to one person stay out of the channel (For you and the bell).

## Decision: threads and reactions travel inside posts, not as new ops

The design round assumed new op kinds in the daemon. They would break members who have not updated: a
device's log is a hash chain in postcard, an older daemon cannot decode a body it does not know, and
**every later op of that device waits behind it** ([mesh-coordination.md](../mesh-coordination.md#known-gaps)).
One reaction would stop the board of everybody still on 0.23.

So the channel does what tracker sync already does ([mesh-trackers.md](../mesh-trackers.md)): a `post`
whose text starts with a mark. No daemon change, no version to negotiate, and 0.23 has no screen that
could show the raw text.

- **Lost by it:** the daemon does not check a reply's or a reaction's shape. Core does when reading, and
  leaves out what is malformed. The author stays what the daemon verified, never what the text says.
- **Prior art.** Matrix models both as events that relate to another one (`m.thread`, `m.annotation`)
  and kept a fallback for clients that do not know threads; a reaction to a reply is a grandchild of
  the root, which its first API forgot; readers must cope with invalid relations. Secure Scuttlebutt
  is append-only: changes are more messages. Tencent IM stores reactions apart from the message, so two
  people reacting never conflict.

### The envelope

`claudio:channel/v1`, a newline, then one JSON object of at most 64 KiB in all:

| Object | Meaning |
| --- | --- |
| `{"kind":"reply","to":"<op>","text":"…"}` | A reply. `to` is always the thread's root: replying to a reply names its root |
| `{"kind":"react","to":"<op>","emoji":"👍","on":true}` | Sets or clears the author's reaction. `to` is a post or a reply |

A post without the mark is a plain post, as today. Rules when reading, the same on every device:

- `to` that is not in the log yet: the reply or reaction is held back until its target arrives, never
  shown as a root. A reply to a reply (only a foreign client writes it) is attached to that reply's root.
- A reaction is one per (person, target, emoji); the last by clock and op id wins. The person's devices
  count as one. A reaction from an agent (a post tagged with a chat) is ignored.
- `emoji` is one emoji grapheme, at most 32 bytes. An unknown `kind`, extra shape or bad JSON is left out.
- Text that a person or an agent writes and that starts with `claudio:` is refused (`400
  channel.reserved-text`): nobody writes an envelope by hand.
- Who may write is the daemon's rule for `post`: owner and members, not viewers.

### System events

Derived from the projection, never written: a claim taken, a decision approved (with who), an item moved
to Done, a device that starts syncing a tracker, a member who joined. Not stored, not repliable. At most
one line for a claim renewed by the same chat.

### Unread

What this person has seen is kept per project on each device (a row: the last op seen and when), as
Claudio's own state: not in the log, since a read position is nobody else's business. Two devices may
disagree on it; said in the document. The first open of a channel marks nothing as new.

- The tab shows how many posts and replies by others are unread; system events and reactions never count.
- **The bell** rings only for a reply in a thread this person wrote in and for a mention, by the same
  mention rule the comments of a work item already use. Other posts only move the count.
- The first read of a project after a start rings nothing, as for person messages.

## API

| Method | Route | What |
| --- | --- | --- |
| GET | `/projects/:id/sharing/channel` | The stream, newest first, paged: `entries` of `post` (with `replies: {count, lastAt, people}`, `reactions`) and `event`; `filter=all\|people\|agents`; `unread` and `lastSeen`. The `trackerSync` query and today's `posts` go: nothing ships that reads them |
| GET | `/projects/:id/sharing/channel/:op` | A thread: the root and its replies, oldest first |
| POST | `/projects/:id/sharing/channel` | The person writes: `{ text, replyTo? }` |
| PUT | `/projects/:id/sharing/channel/:op/reactions` | `{ emoji, on }` |
| PUT | `/projects/:id/sharing/channel/seen` | `{ op }`: read up to here; never goes back |
| GET | `/chats/:id/mesh/channel` | For the chat's agent: the last posts and threads |

The person's routes refuse a chat's token. `mesh_post` gains `replyTo`; a new read tool `mesh_channel`
lets an agent read the channel, its text framed as other people's words with every `@` escaped
([escape-at-mentions.md](../decisions/escape-at-mentions.md)). Posting wakes no agent, as today.

## Tasks

Disjoint files. K1 first; K2 and K3 side by side; K4 last.

| Task | What | Owns | Model |
| --- | --- | --- | --- |
| K1 | Contract, core and routes | `packages/shared/src/types.ts`, `packages/core/src/coordination/channel*.ts` (new), `packages/core/src/mesh-coordination.ts`, `packages/core/src/db.ts`, `packages/core/src/index.ts`, `apps/api/src/routes/{mesh-coordination,shared-projects}.ts`, `apps/api/src/openapi/*`, `apps/api/scripts/generate-schemas.ts`, `docs/rest-api.md`, `docs/mesh-channel.md` (new), their tests | opus |
| K2 | The screen | `apps/web/src/pages/home/channel/*` (new), the project's tabs, `apps/web/src/lib/api/sharing.ts`, `apps/web/src/lib/events.ts`, a `channel` locale namespace, its stylesheet, `docs/design-system.md`, `docs/design-system/claudio-ds.css` | opus |
| K3 | Agents and the bell | `packages/mcp/src/*`, `packages/shared/src/notifications.ts`, `apps/web/src/lib/notifications*.ts`, `docs/claudio-mcp-server.md`, `docs/mesh-coordination.md` | sonnet |
| K4 | The whole path | `e2e/specs/mesh-channel.spec.mjs` (new), the fake daemon where the spec needs it, `docs/mesh-fake-daemon.md`, this plan's Outcome | sonnet |

After the merge: a security review of K1 (third-party text, forged envelopes, growth), `/ui-review` of
K2, and a run between two people on the two PCs **before** the release, not after.

## Risks

- **A chatty agent.** Every post and reaction is an op for ever. A chat posts at most 30 times an hour
  (`429 channel.too-many`); reactions are the person's only.
- **Size.** The whole projection is read and folded; paging happens after. Fine for the sizes a project
  reaches; measured in K1 with 5,000 posts and 20,000 reactions (under 100 ms).
- **Clocks.** The order is the log's hybrid clock, so a late post can appear above what was read. Unread
  counts by op, not by time.

## Left out

Editing and deleting (the log is append-only: a later decision), attachments, typing indicators, who has
read a post, several channels per project, and search (part of the search inside chats).

## Outcome

- 2026-12-21: plan written; K1 to K4 launched as an orchestration on PC-Rati.

## Related

[[mesh-coordination.md]] · [[mesh-projects.md]] · [[mesh-trackers.md]] · [[plans/mesh-two-people-run.md]] ·
[[plans/people-projects-mesh.md]] · [[for-you-screen.md]] · [[design-system.md]] · [[claudio-mcp-server.md]]
