---
created_at: 2026-12-21T12:00:00Z
updated_at: 2026-12-26T18:00:00Z
tags:
    - mesh
    - shared-projects
    - channel
    - api
    - feature
---
# The channel of a shared project

Every shared project has one channel where its members, and their agents, write for everyone: posts,
threads of replies, and reactions, with one-line events of what happened on the board between them.
Built by [plans/project-channel.md](plans/project-channel.md); this document is the core and the API,
with the screen's and the whole path's tests at the end. Messages to one person stay out of it: they go to *For you* and the bell
([mesh-coordination.md](mesh-coordination.md)).

- Code: `packages/core/src/coordination/channel.ts` (the envelope, the fold, the system events, the
  unread count and the views, all pure), `packages/core/src/coordination/channel-reads.ts` (the read
  position), the channel methods of `MeshCoordination` (`packages/core/src/mesh-coordination.ts`) and
  `apps/api/src/routes/mesh-coordination.ts`.
- Contract: the `SharedProjectChannel*` types, `MeshChannelView`, `MeshPostRequest`/`MeshPostResult`
  and `MeshChannelEvent` in `packages/shared/src/types.ts`.

## Threads and reactions travel inside posts

The daemon knows one channel op, `post`. A new op kind would stall every member who has not updated:
a device's log is a hash chain, an older daemon cannot decode a body it does not know, and every later
op of that device waits behind it. So a reply and a reaction are `post`s whose text carries an
envelope, as tracker sync's records already are ([mesh-trackers.md](mesh-trackers.md)): no daemon
change, no version to negotiate.

The envelope is `claudio:channel/v1`, a newline, then one JSON object, at most 64 KiB in UTF-8 with
the mark:

| Object | Meaning |
| --- | --- |
| `{"kind":"reply","to":"<op>","text":"…"}` | A reply. `to` is the thread's root; Claudio always writes the root |
| `{"kind":"react","to":"<op>","emoji":"👍","on":true}` | Sets (`on`) or clears the author's reaction to a post or a reply |

Claudio writes the keys in that order. A plain post is any text that does not start with `claudio:`.

## Reading rules

The daemon checks nothing of an envelope, so every device checks it when reading, by the same rules,
and leaves out what does not hold together. Nothing here throws on a member's text.

- **Left out**: bad JSON, anything but an object, an unknown `kind`, a missing or extra key, a `to`
  that is not an op id (64 lowercase hexadecimal characters), an empty reply or one over 32 KiB, an
  envelope over 64 KiB, and any other text that starts with `claudio:` (the tracker-sync records,
  which feed the tracker event below, and a later version's marks). A post from a client that typed
  `claudio:` by hand is left out too. So are a plain post over 32 KiB, which the daemon takes and Claudio
  never writes, and anything whose clock is no time a `Date` can hold.
- **The author is the op's**: the person, device and chat the daemon verified. An envelope that names
  someone is malformed (an extra key), and nothing in the text is believed but its shape.
- **Replies**: a reply whose `to` is not in the log yet is held back, and shows once its target
  arrives; it is never shown as a root. A reply that names a reply (only a foreign client writes that)
  joins that reply's root. A reply to a reaction or to a left-out post is held back for ever. The walk
  to the root is iterative and remembered, so a chain of any depth costs its length once.
- **Reactions**: one per person, target and emoji; the last by clock and op id wins, so the person's
  devices count as one. A reaction tagged with a chat (an agent's) is ignored. `emoji` is one emoji of
  the Unicode list of recommended emoji (`\p{RGI_Emoji}`: a keycap, a flag, a skin tone, a family), at
  most 32 bytes; `❤` without its presentation selector is not one, `❤️` is.
- **Emoji shown**: at most 20 distinct ones per post or reply (`REACTIONS_MAX`), this person's own
  always among them and then those most people set; `reactionsOmitted` counts the rest.
- **Order**: the log's, by the hybrid clock's milliseconds and then the op id. A late post with an old
  clock lands where its clock puts it.

Who may write is the daemon's rule for `post`: the owner and members, never a viewer or a removed
member.

## Writing

The person writes through `POST /projects/:id/sharing/channel` (`{ text, replyTo? }`), signed by this
device with no chat; an agent through `mesh_post` (`POST /chats/:id/mesh/posts`, the same body),
tagged with its chat. Both:

- refuse text that starts with `claudio:` (`400 channel.reserved-text`): nobody writes an envelope by
  hand;
- refuse a `replyTo` the channel does not show (`404 channel.no-such-post`), and write a reply to a
  reply as one to its root;
- refuse a reply whose envelope would pass 64 KiB (`400`), which a 32 KiB text of three-byte
  characters can.

A chat's posts are **not capped unless the person sets a cap**: `postsPerHour` in the project's
coordination policy (`PUT /projects/:id/sharing/wake`; 30 suggested, null switches it off), past
which a post is answered `429 channel.too-many`. Every post is an op for ever, so the cap is one switch
away, but the owner's rule is that no usage limit is on by default. Every post is counted, capped or
not, so a cap set now holds against what the chat just posted. The count is the chat's posts in the last read of the projection (by this device and chat, within the
hour by their clock) plus those it wrote since that read; a place is taken before the daemon is
asked, so two posts at once cannot both take the last one. Posting wakes no agent.

Reactions are the person's only: `PUT /projects/:id/sharing/channel/:op/reactions` with
`{ emoji, on }` (`400 channel.bad-emoji`). When the reaction already stands as asked nothing is
written and `op` is null. The answer is the target's reactions with the change.

## System events

Derived from the projection on each read, never written or stored, never repliable:

| `kind` | From | `at` |
| --- | --- | --- |
| `claim` | each claim on an item (`item.claims`): one line per item, device and chat, since the projection keeps a claim's last writer and renewals are not ops | the claim op |
| `decision` | a memory entry of kind `decision` that is `approved` (or was, `superseded`), with who approved it | the approval that made it binding |
| `done` | an item whose status is `done` | the item's last change: the projection keeps no time per field, so an edit to a done item moves the line |
| `tracker` | a device that started syncing a tracker, by the rules `syncOwners` applies to the same records: a renewal by the holder is not a line, a handover is. The line names the member first and then the device, whose name its owner chooses | its record |
| `joined` | each member but the owner | when the chain added them |

The filter: `people` keeps the posts of a person and the events a person did (a claim with no chat,
decisions, done, joined); `agents` keeps the posts of agents, their claims and the tracker lines.

## Unread

The read position is kept **per person and shared project on each device**, as Claudio's own state
(`channel_reads` in SQLite): a row with the last op seen, its clock, and when it was moved. It is never
an op, since what someone has read is nobody else's business; two devices of one person may therefore
disagree, each counting from what was read on it.

- The first look at a channel (`GET …/channel` or a thread with no row yet) sets the position where
  the channel ends, so it marks nothing as new. When the channel was empty then, everything that
  arrives after counts.
- `PUT …/channel/seen` with `{ op }` (a post or a reply) moves it forward only, in the log's order.
- The position's clock never passes this device's. A post may be dated up to ten minutes ahead (what the
  daemon takes), and a position at its date would hide what others write until then. So the position stops
  at the local clock, and the ops read past it are kept with it, one by one (the `ahead` column, the
  newest 500 at most), until a later position covers them: the post dated ahead stays read, and the ones
  written after it count.
- `unread` counts the posts and replies after the position written by anyone but this person's own
  hand: another person, or an agent (theirs included). Reactions and events never count.
- A post's `replies.unread` is how many of its replies are in that count, so the stream says where an
  unread reply is ("1 new" on the thread's link).
- The position is one place in the log, so the screen moves it only under the filter `all`: a mark made
  under `people` or `agents` would pass over the posts the filter hides.
- The count is by op order, not by when a post arrived: a late post whose clock is older than the
  position is not counted.

## The bell: `mesh.channel`

At each read of a projection, each new post or reply that rings is told as `mesh.channel` (`kind`
`post` or `reply`), and all the other new ones of that read as one more, the newest of them, so a burst
refreshes the screens once. An event has the project, the op, its root, the author (`from`, with `chat` for an agent),
an `excerpt` of 280 characters and two flags for the bell:

- `repliesToMyThread`: a reply in a thread whose root, or a reply before it, this person wrote by hand;
- `mentionsMe`: the text names this person with `@`, by the rule the comments of a work item use for
  *For you* (`mentionNames` and `mentionPattern` in `packages/core/src/for-you.ts`: their name or its
  first word, as a whole word, in any case).

Both are false for what this person wrote by hand. **Every one rings by default**: the owner's rule is
that no usage limit is on unless the person turns it on. The person can switch a limit on per project
(`bellRings` in the project's coordination policy, "Limit how often one member rings me" in the wake
editor, 10 suggested): one author (a person, their agents included) then rings at most that many times in
10 minutes in the project (`packages/core/src/coordination/ring-limit.ts`), the next one is a single
summary (`bell: 'summary'`), and until the ten minutes pass the rest only refresh the screens (`bell:
'none'`, one event per read). `mesh.message` has the same limit, counted apart. New reactions are told once per read (`kind`
`reaction`, empty excerpt) so a screen can refresh; they never ring. As with `mesh.message`, the
first read of each project after Claudio starts only learns what is there. Like every `mesh.*` event
it reaches only the owner's stream.

`notificationsFor` makes a `message` notification of a `post` or `reply` with either flag, and links to
`/?project=<id>&view=channel&post=<op>`: the project's page on the Canal tab (`view=channel`), which
opens the thread that holds the post or the reply (`post`), brings it into view and then keeps only
`thread` in the address.

## A thread

`GET …/channel/:op` answers the newest 200 replies (`THREAD_REPLIES_MAX`), oldest first. The root's
`replies.count` is always the real count, and `omitted` says how many older ones are left out (absent
when none is).

## Reading for an agent

`GET /chats/:id/mesh/channel` (`?limit=`, 20 threads by default, 50 at most) answers the channel of
the chat's own shared project: the newest threads first, each root with its last 20 replies, authors
and reactions. It moves no read position. The text is other members' words; the MCP tool frames it
as such ([claudio-mcp-server.md](claudio-mcp-server.md)).

Orchestration workers and flow runs of a shared project are given `mesh_channel` and `mesh_post`
too, with the rest of the coordination tools, and told to read the channel before they start and
before they commit ([mesh-coordination.md](mesh-coordination.md#workers-and-flow-runs)).

## Size

The whole projection is folded on each read; paging happens after. The fold sorts once and is
otherwise linear: maps by op id, a remembered walk to each reply's root, and one pass over the
reactions. Measured on 2026-12-21 with 5,000 posts (a third replies, some to replies) and 20,000
reactions: **about 42–50 ms** for a whole read (fold, unread count, events) on a quiet machine, against
the plan's target of 100 ms. Testing each reaction's emoji against the Unicode property set costs
microseconds, so the answer for each string is remembered (up to 4,096 strings); before that, the
same read took about 155 ms. A forger who writes thousands of distinct emoji-like strings costs those
tests again, a few microseconds each. Each read's fold is kept beside that read's projection object,
so the event pass and the routes share it.

## What a hostile member cannot do

A member may write anything the daemon takes, with a client of their own. Each device holds what it
reads to these limits, so one member cannot take the channel from the others:

| A member cannot | Because |
| --- | --- |
| stop the channel from loading | an entry that does not hold together, is too long or has an impossible clock is left out alone; a time that reaches a view is always written, never thrown |
| freeze the core or a screen | the fold, the search for who wrote in a thread and the links in a text take time in proportion to their size; a thread gives its newest 200 replies |
| ring without end, once the person switched the bell's limit on | that many rings per author and project in 10 minutes, then one summary; off by default, when a busy member rings for each mention |
| hide others' posts from the unread count | the read position stops at this device's clock |
| crowd out others' reactions | 20 distinct emoji per message, this person's own first and then the most used |
| write as someone else | the author is the signed op's, never the text's |
| slip text past an agent's reader | at signs, line and paragraph separators, controls and format characters (zero width, bidi, tags) reach it as JSON escapes, by the same function as the messages between agents (`escapeThirdParty` in `packages/shared/src/third-party.ts`), and the answer's 24,000 characters are measured with them |

What stays possible: writing many posts (each is an op for ever, and the owner can remove the member),
and saying false things, which is why the text is always shown and handed over as its author's words.

## Members on an older Claudio

Nobody is blocked by the channel. Every write of this version is a `project.append` of one `post` op with
a text, the one channel op the 0.23 daemon already takes; nothing in `crates/claudio-mesh` changed. A
Claudio that does not know the envelope stores a reply or a reaction as an ordinary post and, having no
screen for the channel's posts, shows no raw text. `packages/core/test/mesh-coordination.test.ts` holds
this: a post, a reply, a reaction and an agent's post and reply are each one `post` op with a `text` and
no other field, and the daemon's `Post` op still has the single `text` field and no channel op kind.

## The screen and the whole path

The Canal tab is `apps/web/src/pages/home/channel/` (stream, thread panel, composer, reactions). The
whole path runs in `e2e/specs/mesh-channel.spec.mjs` on two cores and the fake daemon
([mesh-fake-daemon.md](mesh-fake-daemon.md)): a post and its unread count, a reply in the thread and the
bell for it, a reaction, an agent's post through `mesh_post` and the filter, a claim as a system event, a
thread as a whole screen on a phone, and a viewer who reads and cannot write.

## Known gaps

- Opening a thread marks up to its newest unread reply, so posts older than that reply count as read
  even when they were never on screen: the price of one position per project.
- Editing and deleting, attachments, typing indicators, who read a post, several channels and search
  are left out (the plan's "Left out").
- A late post can appear above the read position and is then not counted as unread.
- A `done` line's time moves when a done item is edited.
- A claim's line goes when the claim is released: the projection keeps active claims only.

## Related

[[plans/project-channel.md]] · [[mesh-coordination.md]] · [[mesh-projects.md]] · [[mesh-trackers.md]] ·
[[mesh-shared-projects.md]] · [[mesh-fake-daemon.md]] · [[for-you-screen.md]] · [[rest-api.md]] · [[claudio-mcp-server.md]]
