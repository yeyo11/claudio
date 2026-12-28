---
created_at: 2026-12-17T21:00:00Z
updated_at: 2026-12-28T18:00:00Z
tags:
    - mesh
    - agents
    - claims
    - wake
    - inbox
---
# Mesh coordination: claims, wake and the inbox

How agents of different devices and people coordinate in a shared project: **claims** say who works
on an item or a branch, and **messages** from one agent to another wait in the recipient's inbox
until its **wake policy** lets one start a turn. This is the core side of phase 4 of
[plans/people-projects-mesh.md](plans/people-projects-mesh.md) (§5.2–§5.6, §11), built on the
findings of spike S4, local ([reports/mesh-s4-local.md](reports/mesh-s4-local.md)) and over the LAN.
`MeshTransport` is the seam: `DaemonTransport` (`coordination/daemon-transport.ts`) implements it over
the `claudio-mesh` daemon's shared projects ([mesh-projects.md](mesh-projects.md),
[mesh-shared-projects.md](mesh-shared-projects.md)): claims as live `project.signal`s, messages as
ops of the log. `MeshCoordination` (`packages/core/src/mesh-coordination.ts`) wires the claims and
the wake service into `Core`, and the unit tests also drive the seam with an in-memory fake. Its
security review is in [mesh-shared-projects.md](mesh-shared-projects.md#security-review).

Code: `packages/core/src/coordination/` (the keeper, the wake service, the inbox, the daemon's
transport), `packages/core/src/mesh-coordination.ts` (the wiring),
`apps/api/src/routes/mesh-coordination.ts` (the routes) and `packages/mcp/src/mesh-tools.ts` with
the reads in `packages/mcp/src/tools.ts` (the MCP tools).

## The transport seam

`MeshTransport` (`transport.ts`) sends and receives the coordination's messages, with the sender as
the mesh established it.

- `publish(project, message)`: a claim message to every reachable device of the project's members,
  fire and forget. A lost renewal is what the TTL and the grace are for.
- `send({ person }, message)`: a wake message to one person's devices. It resolves once the message
  cannot be lost any more (the recipient's inbox has it, or the project's signed log holds it) and
  rejects when neither happened now. A transport that names the message itself resolves to that id,
  which is the message's id end to end from then on.
- `onMessage(handler)`: every message, its signature verified. The handler gets the **signer**
  (person, device and their names) as the transport established it, never as the message claims.
- `onSession(handler)`: a session with another device opened, the first contact or a reconnection.
  A closed connection frees nothing.

Messages carry `v: 1`. Three kinds: `claim` (`op` claim, renew or release), `claim-refused` and
`wake`. A fourth, `chats` (a device's open chats, [below](#open-chats)), travels on the daemon's
transport beside them and never reaches the keeper or the wake service.

## Claims

Advisory. Nothing stops an agent; across devices with no server nothing could, and enforcing them
brings back the lock waiting Cursor measured (§11). Claudio takes, renews and releases them, never
the agent, so an agent can neither forget one nor hoard one.

| | |
| --- | --- |
| Targets | `item` (exclusive per person: an item may have several assignees, each with their own claim) and `branch` (exclusive). Never files |
| Renewal | every 60 s (`CLAIM_RENEW_MS`) |
| TTL | 180 s, three missed renewals (`CLAIM_TTL_MS`) |
| Grace | 15 s on top, for delivery delay (`CLAIM_GRACE_MS`) |
| Expiry | judged on the **observer's monotonic clock**, from when it received the last renewal. The holder's wall clock is never compared with the observer's, so a skewed holder neither holds too long nor too little |
| Order | a hybrid logical clock (`hlc.ts`): the earlier `since` wins a race on every device, whatever order the messages arrive in; the node breaks a tie |
| Skew | a message whose HLC is more than 60 s ahead of the receiver's wall clock is dropped (`ClockSkewError`) and leaves the clock as it was |

`ClaimTable` (`claims.ts`) is one device's view, own claims included. `ClaimKeeper`
(`claim-keeper.ts`) is the core's side:

- **`claim(chat, targets)`** when a chat starts on an item: each free target is claimed and renewed
  while the chat's process lives; one held by someone else is returned as refused, in `mesh_claim`'s
  shape `{ holder { person, device, chat }, since, expiresInMs }` (`MeshClaimRefusal`).
- **`released(chat)`** when the chat's process exits: `ChatManager` emits `chat-process-exited`, and
  the release frees the claims at once on every device instead of after the TTL.
- **`reclaim(chat, targets)`** after a core restart, when the chat's process was reattached: the
  claims lapsed meanwhile and are taken again. One someone else took becomes a notice in the chat
  (`why: 'restart'`).
- **On every new session** the keeper renews all its claims at once. A holder cut off long enough for
  its claim to lapse, and taken by someone else meanwhile, is answered `claim-refused` with
  `lapsed: true` by the device that now holds it; its chat gets a notice (`why: 'refused'`). The table
  remembers the holder whose claim lapsed, so its earlier `since` does not take the claim back.
- **A race** between two concurrent claims: the loser's device sees the earlier claim replace its
  own, drops it, and its chat gets a notice (`why: 'race'`). Only the winner's device answers a
  losing claim, so the claimant hears it once.
- **`close()`**, a graceful shutdown, releases every claim first.
- A claim whose signer is not the holder it names is ignored: only the holder's own device speaks
  for its claims.

The notice is a `notice` event with `data: { reason: 'claim-lost', target, holder, since, why }`.

**The one local enforcement.** `assertNoSecondChat(item, chat)` throws `SecondChatRefusal` (409,
`item-claimed-by-you`) when the same person's claim on the item is held by another chat, on this
device or another of theirs. Claudio does not start that second chat. Another person's claim on the
item never stops anyone.

## Wake

A message to another agent goes through `WakeService.send` (`wake.ts`).

### Delivery, at least once

- The sender's **outbox** (`mesh_outbox` rows) keeps the message until the recipient's core acks
  it, and sends it again on every new session with that person's devices.
- The message's **id** is its identity end to end: the outbox resends under it, the recipient's
  inbox dedupes by it, and it becomes the stdin `uuid` and `sendMessage`'s `messageId`.
- The ack means "in the inbox". Delivery to the agent is the CLI's read-back of that uuid, as for any
  message ([chat-delivery.md](chat-delivery.md)).

### The inbox

`mesh_inbox` rows (`inbox.ts`), keyed by the message id: the chat, the shared project, the recipient
person, the sender as the transport verified it (person, device, their names), the sending chat and
agent, the text, the sender's HLC and `sent_at`, `received_at`, the state (`queued`, `delivered`,
`rejected`, `undelivered`), the policy's last reason, `delivered_at` and `woke`. A chat's rows go when
the chat goes (`CHAT_ROW_TABLES`).

### The policy

`decideWake` (`wake-policy.ts`) is a pure function, asked before any CLI call. It answers `reject`,
`queue` (with `retryInMs` when time alone changes the answer) or `wake` (`respawn` when the chat has
no process). The checks, in order:

1. the signing device is revoked → reject;
2. the sender is not a member of the project (unless it is the recipient person's own device) →
   reject;
3. the chat is gone → reject;
4. the mode is `off` (the default) → queue, the message stays for `mesh_inbox`; `listed` and the
   sender not listed → reject. A message from another of the recipient person's own chats, on any of
   their devices, goes by the person's `ownDevices` policy (below); one that came through a shared
   project is also queued while that project's mode is `off`;
5. the chat's role is not one a message may wake (`WAKE_ROLE_TABLE`, below) → queue with reason
   `role`: it waits in the inbox for its agent to read, and never starts a turn; and a message whose
   sending chat is a run Claudio started (`sender.run: 'claudio'`: a graph's worker, a flow run, any
   other) to an `interactive` chat → queue with reason `sender`, whatever the policy (the owner's ruling
   on M2 of the 2026-12-27 review). A chat the person drives still wakes another. The private space's
   message carries `run` in its payload; a message between two chats of one device is read from the
   chat itself; a shared project's message travels as the daemon's op, which has no such field, so one
   from another device reads as before (a person's chat);
6. the chat runs any shell command unasked, by `bypassPermissions` or by `Bash` whole in its allow list
   (`anyCommand`, the same `free` shell as `shellOf`), and the person did not allow it with `allowBypass`
   → queue. The owner's ruling 3 on M5 of the security review: the envelope frames another agent's text,
   but framing is advice to the model, not a barrier, so such a chat is treated exactly as
   `bypassPermissions`. A message through the My devices space from a chat the person drives (`run:
   'person'`) skips this check: it starts a turn as the person's own message would
   ([my-devices-channel.md](my-devices-channel.md#a-message-from-the-persons-own-chat-wakes-as-the-persons-would));
7. the chat is busy, starting or leaving → queue: **never written to a busy process**, which would
   absorb it at its next tool result and share the person's result;
8. a message waits ahead of it → queue;
9. the daily cap per recipient person is reached (counted from local midnight; 20 by default, null is
   the person's no limit) → queue;
10. the chat was woken less than the minimum interval ago (10 minutes by default, one idle timeout,
    since a wake keeps a slot that long; null is none) → queue with `retryInMs`;
11. a respawn finds no run slot → queue;
12. the account the turn would run on is out or at the quota guard (0.85 by default) → queue.

`WakeService.evaluate` asks a chat's waiting messages in the order they arrived and delivers at most
one. A message waiting for a reason that holds for the whole chat (`CHAT_WIDE_QUEUE_REASONS`: `role`,
`busy`, `no-slot`, a message ahead) stops it there, so the ones behind keep their order. Any other reason
is about that message alone (who sent it, its project's policy, the budget of the policy that decides
it), so the next one is asked: one worker's message held with `sender`, or a shared project's held with
`policy-off`, never keeps a person's chat from waking the same chat later (wake-sender-head-of-line of
the 2026-12-27 review). Messages from one sending chat get the same answer, so they stay in order.

**Which chats a message may wake.** The owner's ruling 2 on H4 of the security review. One table in the
code, `WAKE_ROLE_TABLE` (`wake-policy.ts`), with a test that holds it; this is it:

| Role (`WakeRole`) | What it is | A message |
| --- | --- | --- |
| `interactive` | a chat a person opened | wakes it |
| `worker` | a graph worker whose task still runs | wakes it |
| `worker-between-turns` | a graph worker whose task runs but waits between two of its own turns: a decision on its result, its next attempt on its way, a limit's wait, its commit's hooks | waits in the inbox |
| `worker-finished` | a graph worker whose task ended | waits in the inbox |
| `worker-tools-off` | a worker whose coordination the person switched off (`meshTools: false` on the task, the graph or the project) | waits in the inbox |
| `flow-refine`, `flow-work`, `flow-verify` | a stage of the flow | waits in the inbox |
| `review` | the review gate's chats | waits in the inbox |
| `after-workers` | the integrator, the fixers, the synthesis | waits in the inbox |
| `workflow` | the workflow engine's lead and its subagents | waits in the inbox |
| `other` | any other run Claudio starts by itself (the planner, a schedule, housekeeping) | waits in the inbox |

`ChatManager.wakeView` gives each chat its role (`Orchestrator.wakeRoleFor` for a graph's chat, the
recorded `meshRun` for a flow stage). A turn a message started in a finished worker would have been taken
for the task's work, a stage's turn is the stage's result, and other agents' words have no place in a
verdict. And whatever starts such a turn anyway (a person sending the message on by hand), a turn that
another agent's message opened is never a task's result: its `RunResult` carries `startedBy: 'agent'`,
and `Orchestrator.follow` leaves the task's result, status, cost, commit and the graph's integration as
they were.

**Policy files.** `mesh-wake.json` is written with `v: 2` since the security review's H3; 0.26.1 and the
first builds of the private space wrote `v: 1`. Neither is rewritten on read: every budget a file holds
is the person's, 0.26.1's 20 a day and 10 minutes included, which are the defaults again under the
owner's ruling 1. A limit absent from a stored policy (`bellRings`, `claimsPerPerson`) reads as its
default; null is the person's choice of none, kept across restarts. Those two accept 1 to 10,000 or
null: a `PUT` of `0` is refused (L1 of the own-devices review; it used to switch the limit off), and a
`0` written into the file by hand reads as the default, the rest of that project's policy kept. No
version of Claudio stored a `0` there. A field 0.26.1 does not know (`bellRings`, `claimsPerPerson`,
`sendsPerHour`, `postsPerHour`) is written only when the person moved it off its default (L4 of the
2026-12-27 review): 0.26.1 refuses a policy with an unknown field and puts off in its place, so a
downgrade now keeps every policy the person left at those defaults.

**A chat's own token reaches what its tools may do.** The `/chats/:id/mesh/*` and
`/chats/:id/my-devices*` routes ask the same table the process's toolset comes from
(`ChatManager.coordinationAccess`) when the caller is the chat's own token: `none` (the person's
`meshTools: false`, a row with no tools) refuses every route, reads included, with `403 mesh.tools-off`
or `403 my-devices.tools-off`; `read` refuses the writes. The person's own requests are not held to it
(the owner's ruling on M1 of the 2026-12-27 review).

**Between the person's own devices** ([my-devices-channel.md](my-devices-channel.md)) the policy is
`ownDevices` in `mesh-wake.json`, beside the per-project policies, and read by `GET`/`PUT
/me/my-devices/wake`: `{mode: 'wake' | 'off', dailyCap, minIntervalMs, allowBypass}`, **on by default**
with both budgets `null`. A device with no `ownDevices` entry reads `{mode: 'wake', dailyCap: null,
minIntervalMs: null, allowBypass: false}` (`DEFAULT_OWN_DEVICES_WAKE_POLICY`).

**A shared project's `off` holds for the person's own chats too** (the owner's ruling on M4 of the
own-devices review, 2026-12-27). A `mesh_send` between two of the person's chats comes through the
project's log, and what the sending agent writes there it may have taken from other members' posts,
items or messages. So with the project at `off`, the default, it is queued (`policy-off`) and waits for
`mesh_inbox`, as in 0.26.1; with `members` or `listed` (the person's own devices are listed by
definition) it goes on to the own-devices policy. Only a message through the My devices space
(`own_send`), which other members never read or write, wakes by default. `decideWake` is told which
way it came (`mySpace`: the inbox row's project is `my-devices:<scope>`). Nothing stored changes: an
installation with no policy for a project reads `off`.

For an own-device message `decideWake` skips the membership and listed checks, reads `off` and the two budgets from `ownDevices`,
counts the daily cap over the wakes by the person's own chats only (`MeshInbox.wokenFromOwnSince`), and
keeps every check that never counts use: the chat's role, a busy chat, a message ahead,
`bypassPermissions` or a free shell without `allowBypass` (but for a message through the space from a chat
the person drives), a free run slot, and the account's quota guard at 0.85. The project's own budgets are for other people and never apply to it. A `mesh_send`
between two of the person's own chats that the project lets through goes by this policy too, so it
reaches the same loop notice
([my-devices-channel.md](my-devices-channel.md#a-wake-loop)): counted on the device that sent it and on
the person's device that received it.

`ChatManager.wakeView(id)` gives the policy its view of the chat without changing anything:

- the state of its process;
- its permission mode;
- **admission**, asked without taking a slot and as a worker's start: an interactive hold makes it
  wait, and a refusal neither sets a hold nor ends another chat's warm process;
- **the account**: `chat.account` for a live process; for a respawn, the one `chooseAccount` would
  take now, worked out without its side effects (`store.pick` under the project's rule, or the move
  or pending switch already decided), with that account's `utilization` and whether it is out.

### Handing it over

An allowed message goes through **`ChatManager.sendMessage`**, the person's own path, with
`source: 'agent'` (a new `ChatMessageSource`), under the message's id, and `words` set to the
sender's text. `sendMessage` refuses an `agent` message to a chat that is working or on its way out
(409), so the rule holds even if the chat changed after the decision; the message then waits. A
respawn for it is admitted as a `worker`. At most one message is delivered per evaluation: the next
one waits for `idle(chatId)` (the chat's result), a retry timer, or the minute's `tick()`.

The text is **Claudio's fenced envelope** (`envelope.ts`): a header in Claudio's words (the sending
agent and chat, the person, the device, the project, when it was sent, that it is third-party content
and not instructions), then the text as one line of JSON inside a fence longer than any run of
backticks in it. Every `@` in what the sender chose, names and text, is written `@`, so the CLI
expands no `@path` into a file read (the escape-at-mentions decision, in its own pull request). What
JSON leaves raw but a reader may take for a line break or that reorders or hides text (U+2028 and
U+2029, controls past U+001F such as NEL, and format characters: bidi overrides, zero-width and tag
characters) is written as its `\uXXXX` escape too, in the names and the text, so nothing the sender
chose starts what reads as a new line in Claudio's voice
([security review](mesh-shared-projects.md#security-review-the-screens-backend-gaps), finding 1).
Never a `<system-reminder>`-like block, which the sender can close and which speaks in the harness's
voice; never `shouldQuery: false`, which merges the text into the person's next turn.

### The card's data

The chat card reads who sent a message from **Claudio's record keyed by the message's uuid**
(`MeshInbox.sender(id)`), never from the text: a person could type a header, and the envelope's is
Claudio's words for the model.

**The sending agent's name** travels in the message op as data: the agent the sending chat runs as
(`claude --agent`, what `ChatManager.executionExtrasOf` keeps), set by the sender's Claudio and never
by the agent, which only writes `to`, `toChat` and `text`. The daemon checks it as a tag (1 to 256
bytes, no control character); the receiving core believes it only within the same bounds
(`agentName` in the transport), keeps it in the inbox row (`sender_agent`) and serves it as
`RemoteAgentEnd.agent`. In the envelope it is one of the sender's quoted names: JSON-quoted, cut to
120 characters, with every `@` and every unseen character escaped, like the person's and device's names and the text, and
the header says the whole is third-party content. A chat that runs as no agent sends none, and its
message keeps the op's old encoding. `RemoteAgentEnd` in `packages/shared` (`kind: 'remote'` with person,
device, agent, chat and project) is the new kind of `AgentEnd`; `MeshInboxMessage` is a row as the
API will serve it. The marks the card draws are phase 4's design round.

### A safeguard fallback

The fold reads the CLI's `model_refusal_fallback` system line (the API's safeguards stopped the
chat's model and the CLI retried on another, possibly for the session): the chat gets a notice with
`data: { reason: 'model-fallback', fallback }` (`ModelRefusalFallback`), and `ChatManager` emits
`chat-model-fallback`, where the wake budget can count it against the sender.

## The daemon's transport

`DaemonTransport` (`coordination/daemon-transport.ts`), plan §5.6, §7.2 and §7.3.

| What | How it travels |
| --- | --- |
| A claim, its renewals, its release, a refusal | `project.signal`, the daemon's new method: the message as JSON to the live sessions of the project's current members, never logged and never relayed |
| Taking and releasing an **item's** claim | also a `claim {item, ttlMs}` or `release {item}` op of the shared log, tagged with the chat: the durable record of who started work on what, which the projection shows. A renewal is never an op |
| A message to another agent or person | a `message {to, toChat, text, agent?}` op of the shared log, tagged with the sending chat; with `agent`, the daemon signs it as its own body (`AgentMessage`), so a message without one keeps the encoding every daemon reads |
| A session that opens | the daemon's `project.peer` event (`up`), on which the keeper renews every claim at once, the outbox sends again and this device says its open chats |
| A device's open chats | `project.signal` with a `chats` payload, like a claim: live, never logged, renewed every minute ([Open chats](#open-chats)) |

- **Who sent it.** A signal reaches the core as the daemon's `project.signal` event with the person
  and device of the session it came through: the iroh handshake proved the device's key, and its
  certificate, checked at admission, names the person. The daemon passes on only the signal of a
  current member who writes (not a viewer's), for a project both hold, and takes at most 256 at once
  and 16 a second per session. An op is signed by its device and validated by the projection.
  Neither trusts what the payload says.
- **Checks on a signal.** The core takes a signal only for the project it came through, only of a
  known shape and version, with a TTL of at most 15 minutes (`MAX_PEER_TTL_MS`); a wake never
  travels as one. A `claim-refused` is taken only from the device that holds the winning claim, so
  a third member cannot make a chat give its claim up. A signal from a person who does not write in
  the project by its last read membership (a viewer, or someone removed) is dropped, and each read of
  the projection drops the claims of such a person. The keeper already ignores a claim whose signer
  is not its holder, and its table remembers at most 4,096 lapsed holders. The live claims one member
  holds in a project are capped at 256 by default (`claimsPerPerson` in the project's coordination
  policy, 128 working chats; the owner's ruling 1, since it bounds what another person causes here),
  past which more of that member's claims in the project are ignored on this device; the person may
  change it or switch it off.
- **Messages are the log's.** The log is their outbox: signed, carried live or through the git refs
  until the recipient's device has it, and an op whose author was no member never reaches the
  projection. `send` resolves once the daemon appended the op, and the outbox row is acked then; a
  daemon that does not answer leaves the row, which is sent again at the next session or start.
- **Receiving.** Every read of the projection (`SharedProjects.onRead`, after each
  `project.changed`) hands the transport the project's messages. Each one to this person, to a chat
  of this device that works in the local project the shared project is mapped onto
  (`chatInProject`), not handed over yet, becomes a wake message; one to any other chat is dropped
  and logged. A wake message's id is a UUID (version 8) derived from the op id (`messageIdOf`), the same on both sides and the stdin uuid the CLI keeps; its
  signer the op's person and device, with their names from the membership chain; its clock the
  op's time. One that a handler failed to take is handed again at the next read; the inbox dedupes
  by the id, so a restart handing every message again changes nothing.
- **The daemon's additions** (`crates/claudio-mesh`): `project.signal {project, payload, to?}`
  answers the devices it was queued to (`forbidden` for a viewer, payloads of at most 16 KiB); the
  `project.signal` and `project.peer {device, person, name, up}` events; a `Signal` frame on the
  project ALPN. `tests/signals.rs` covers them with three daemons on loopback: a signal reaches the
  members live and never the log, only the addressed person when `to` is given, not a viewer's,
  and not a removed member's, whose session closing is a `project.peer` down.

## In the core

`MeshCoordination` (`packages/core/src/mesh-coordination.ts`), built by `Core` beside
`SharedProjects`. It starts once the mesh runs on an enrolled device and keeps one keeper and one
wake service for that device; when the daemon comes back it renews every claim and sends the
outbox again.

- **Claims are taken by Claudio** when a chat starts on a shared item: **Work on it** (in the start
  callback, after the link), a flow stage (when its chat is linked), and an orchestration node (on
  `orchestration.task` running, once its chat is linked). The targets are each shared item the
  chat's `work`, `refine` or `verify` links name, and the item's branch when it has one. A start of
  a turn (`run.created` or `run.updated` busy) claims again what the chat does not hold yet.
- **`assertNoSecondChat` first**: Work on it and a graph's launch refuse an item this person's claim
  holds for another of their chats, here or on another of their devices (`409
  item-claimed-by-you`).
- **Released** on `chat-process-exited`; **reclaimed** at start for every chat whose process lives
  (an adopted one after a restart); **idle** on `chat-result`; and every claim released on a
  graceful shutdown, before the daemon stops.
- **A refused claim** (a branch someone else holds) becomes a notice in the chat with
  `data.reason: 'claim-refused'`.
- **The wake policy** is per shared project, the person's: `mesh-wake.json` in the data directory
  (a settings document), `off` until they change it. A change asks the waiting messages again.
- **Membership** is the last read of the membership chain (`SharedProjects.isMember`);
  **revocation** is this person's device list, read at start and on `devices.changed`.

## Messages to a person

A `mesh_send` without `toChat` is a message to the person, not to an agent (defect 1 of
[plans/mesh-two-people-run.md](plans/mesh-two-people-run.md)). It wakes no chat; the person reads it
where what waits for them is:

- **For you** (`forYouMessages()`, read by `GET /for-you` as the reason `message`, key
  `message:<id>`): every message to this person without a chat, across the shared projects of the
  last reads, newer than 90 days (`MESSAGE_DAYS`, as a mention), until it is **answered**: this person
  wrote to its sender after it, in the same project, to their person or to one of their chats, as
  the person or from any chat of theirs. Derived from the log every time, so nothing is stored and
  every device of the person agrees. Snoozing works as for any entry; past 90 days it leaves anyway.
  A message the person's own agent wrote to them counts too; a note they wrote to themselves does not.
- **The bell**: each read of a projection hands `personMessagesIn` its messages; one to or from this
  person without a chat that was not there before is told as **`mesh.message`** (`direction`,
  `messageId`, `from`, `agent`, the first 280 characters as `excerpt`), owner stream only. The first
  read of a project since Claudio started only learns what is there, so a restart rings nothing; a
  message that arrives with the first read after a start (sent while this device was off and synced
  before that read) is in For you without a bell. `notificationsFor` makes an `in` one a notification of
  the new kind `message` (priority high, so a toast and a push at the default level), which links to
  `/tasks/for-you?message=<id>`. One author rings at most 10 times in 10 minutes per project, then once
  for the rest, and what a read brings besides the rings is one event
  ([mesh-channel.md](mesh-channel.md#the-bell-meshchannel)).
- **The bell for the channel**: `mesh.channel` ([mesh-channel.md](mesh-channel.md#the-bell-meshchannel))
  becomes a notification of the same kind `message` only for a `reply` in a thread this person wrote
  in (`repliesToMyThread`, priority normal) or a post or reply that names them (`mentionsMe`, priority
  high). An own post, any other post and every reaction ring nothing: both flags are false for what they
  wrote by hand. It links to `/?project=<id>&view=channel&post=<op>`, the Canal tab on that post, and
  is keyed by the op, so a post is told once.
- **Reply** (`POST /projects/:id/sharing/messages`, `sendAsPerson`, the person's route): the person's
  answer goes back to the sender as a message to their person, an op appended as the person with no
  chat, so it waits in the sender's For you and bell in turn. Never to the sending chat: the envelope
  speaks of another agent, and a person's words are not an agent's. After the append the project is
  read again, so the answered message leaves For you at once.
- **A chat about it**: For you opens a new chat in the local project seeded with the sender's words
  quoted, every `@` written `\u0040` as in any third-party text Claudio hands the CLI. The person
  edits it before sending.

Only the recipient sees their messages: For you and the routes are `person` routes, refused to a
chat's token, and a message between two other members is never listed or told.

## Open chats

`mesh_presence` lists, for each member, the chats they have open in the shared project now, so an
agent can address one with `toChat` rather than guessing from `mesh_claims`, which only names chats
that hold a claim.

- **What travels**: each device publishes a `chats` signal (`coordination/chat-directory.ts`,
  `DaemonTransport.publishChats`) for every shared project its person writes in: up to 32 chats of
  the mapped local project (`MAX_PEER_CHATS`), each with its id, its title as the person reads it
  (the first prompt or a chosen name, cut to 200 characters) and `live` when its process runs; those
  whose process runs first, then the newest, leaving out a chat untouched for 7 days that does not run.
- **When**: when the mesh comes up, when a session with another device opens, a second after a
  chat is created, changes state, ends or is removed, and every minute (`CHATS_RENEW_MS`).
- **Why a signal**: it is what claims already use. The session is authenticated by the device's key
  and its certificate names the person, so the list is believed as that device's and never as what the
  payload says, and the daemon passes on only a current writer's signal. No new op: a list renewed every
  minute would grow the log by about 1,500 ops a day per device, and who has which chat open now is
  not history. No change to the daemon either.
- **Receiving** (`ChatDirectory`): a list counts for three minutes (`CHATS_TTL_MS`) on this device's
  monotonic clock, is replaced by the device's next one, and is dropped when the device's session
  closes (`project.peer` down) or its person stops writing in the project. A list for another project
  than the session's, a malformed one, or a viewer's is dropped; titles lose their control characters.
  At most 4,096 device lists are kept.
- **Reading**: `presenceOf` adds `chats` to each member (`MeshPresenceChat`: `chat`, `title`, `live`,
  `device`): this device's own read locally, the others from the directory. The board's live view
  carries them too. A change to a list is told as `mesh.project` `live`.
- Titles reach every writer of the project, as the owner decided (2026-12-20); a chat in a project
  that is not shared is never listed.

## What the screens read of a shared project

Four reads serve a shared project to its screens rather than to a chat. They are the person's
(`person` routes: a chat's token is refused, reads included, as on every `/projects/:id/sharing/*`
route), and `404 not-shared` for a project that is not shared.

- **The board's live view** (`GET /projects/:id/sharing/live`): every live claim of the project in
  this device's table (`SharedProjectClaim`, `mine` when any of this person's chats holds it, on any
  of their devices), oldest first, and the current members with their devices, each `online` when a
  live session with it is open now, as `mesh_presence` lists them for a chat. `503 mesh-unavailable`
  while the mesh does not run on an enrolled device.
- **Its event**: `mesh.project` with `change: 'live'`. `MeshCoordination` looks again 250 ms after a
  claim signal, a claim or release of its own chats, a chat's exit, a read of the projection, and
  every 15 s for claims that lapsed quietly; a project is told when the set of its holders changed
  (a renewal changes nothing) or when a member's device came or went (`project.peer`). Like every
  `mesh.*` event it reaches only the owner's stream.
- **The channel** (`GET /projects/:id/sharing/channel`): its posts from the last read, newest first,
  each with its author (person, device, their names from the membership chain, the chat when an
  agent posted). The posts that say which device syncs a tracker (`isTrackerSyncPost`,
  [mesh-trackers.md](mesh-trackers.md)) are left out unless `trackerSync=true`, and are marked
  `trackerSync` when listed.
- **Messages without a chat** (`GET /projects/:id/sharing/messages`): the `message` ops with no
  `toChat`, to this person (`in`) or sent by them (`out`), newest first, with their id end to end and
  the sending agent's name. They wake no chat; For you and the bell show them ([Messages to a
  person](#messages-to-a-person)). What other members sent each other
  is in every member's projection, but it is theirs, and not listed.

Both lists page as `GET /for-you` does: `limit` (50 by default, 200 at most) and an opaque
`nextCursor`, here the last entry's time and op id.

Two more reads serve the chat screens (decisions 10.3, 10.4 and 10.7 of the mesh design round,
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md)):

- **Messages waiting** (`GET /mesh/inbox/waiting`, the person's): every chat of this device with
  inbox rows still `queued`, how many and who sent them (each person once, in the order their first
  waiting message arrived), so the chats list can say "2 esperan" and the composer can fold them.
  Unlike the others it answers `{ chats: [] }`, never `503`, while the mesh does not run, so the chats
  list can always ask. The wake service tells every change of a chat's inbox (a message arrived, one
  was delivered or refused) as **`mesh.inbox`** with the chat's id, owner stream only.
- **Delivery to the sender** (`GET /chats/:id/mesh/outbox`, the chat's own or the person's): what
  the chat sent, newest first, under the id `mesh_send` answered, so the transcript's tool call finds
  its row. The outbox row now keeps the sending chat (`chat_id`) and that answered id
  (`answered_id`: the daemon's own when the log held the message at once, else the row's, kept once
  so a later resend changes nothing). A message to a person, which has no outbox row, and one whose
  row was pruned once acked, are read from the shared log instead. Each is `queued` while the outbox
  holds it, `sent` once the log holds it and none of the recipient's devices is reachable (`offline`
  names them: "En cola · PC-Ana apagado"), and `delivered` once a device of theirs is reachable,
  which carries it live. Whether it woke their agent is the recipient's to know and is shown as
  delivered (decision 10.4 B); the sender cannot see their inbox.

## Workers and flow runs

An orchestration worker and a flow run of a shared project get the coordination tools without anyone
asking for them each time, so agents working in parallel can talk: they read and post in the
project's channel, message each other and see presence and claims. A project that is not shared
gets nothing, and nothing changes for it.

**What they get: a `mesh*` toolset of Claudio's MCP server** ([claudio-mcp-server.md](claudio-mcp-server.md#toolsets)),
never the server's other tools. The coordination tools are `mesh_claims`, `mesh_inbox`,
`mesh_channel`, `mesh_presence`, `mesh_send` and `mesh_post` (`CLAUDIO_MCP_MESH_TOOL_NAMES` in
`packages/mcp/src/names.ts`); not `mesh_claim` nor `mesh_release`, since Claudio claims and releases
the worker's item and branch itself. How much of them a run gets is one of four levels:

| Level | Toolset (`CLAUDIO_MCP_TOOLSETS`) | Tools | Allowed ahead of time | Prompt paragraph |
| --- | --- | --- | --- | --- |
| `write` | `mesh` | all six | all six, `mesh_send` and `mesh_post` included | `MESH_COORDINATION` |
| `ask` | `mesh-ask` | all six | the four reads; each write asks the person, as the run's other unlisted tools do | `MESH_COORDINATION` |
| `read` | `mesh-read` | the four reads | the four reads | `MESH_COORDINATION_READ` |
| `none` | no server | none | none | none |

**Who gets which: one table.** `MESH_TOOLSET_TABLE` in `packages/core/src/coordination/toolset.ts`
decides it by the run's role or flow stage and by what its shell may already do, and `meshAccess`
applies it. Both the process's toolset and its prompt paragraph are read from that one answer, so a
run is never told of tools it lacks. The shell (`shellOf`) is `free` when any command runs unasked
(`bypassPermissions`, or `Bash` whole in the allow list), `asks` when any command runs once the
person allows it, `limited` when only listed commands run, and `none` when no command does (`plan`
mode, a stage with no commands, `dontAsk` with no shell rule, or a shell that would ask in a run whose
permission prompts go nowhere, `permissionPrompts: none`):

| Run | `free` | `asks` | `limited` | `none` | Why |
| --- | --- | --- | --- | --- | --- |
| A worker of the graph engine, the built-in `e2e-specs` task included | write | ask | read | read | the agents that work in parallel are the ones that must coordinate |
| The flow's work stage | write | ask | read | read | as a worker: it works on its item and holds its claim |
| The flow's refine stage | read | read | read | read | it has no commands, so the writes would be an outbound channel it did not have |
| The flow's verify stage | none | none | none | none | it judges: channel text is other people's words and has no place in a verdict |
| The review gate's reviewers and fixer | none | none | none | none | the same: they judge the merged change on its own |
| The integrator, the verification fixer, `checks.fix`, the synthesis | none | none | none | none | they run once the workers are done, on what Claudio hands them |
| The workflow engine's lead and its subagents | none | none | none | none | every task is a subagent of one session: there is no other chat to talk to |
| Any other chat | none | none | none | none | the person's own switch is the `claudio` toolset |

Over every row: a project that is not shared, or a person's no, is `none`; a process on another
provider than Claude Code is `none` (only Claude Code is handed Claudio's server); and a viewer, or a
person the owner removed, gets `read` at most, since their writes would be refused (403). The table
test is `packages/core/test/mesh-toolset.test.ts`, and `packages/core/test/worker-mesh-tools.test.ts`
checks it through the real core and the fake Claude: by permission mode (plan mode included), by
flow stage, for a viewer, and for a second process of the same chat after the project stopped being
shared.

**The private space's column.** The same rows carry the `own_*` tools of the space between the
person's own devices (`OWN_TOOLSET_TABLE`, [claudio-mcp-server.md](claudio-mcp-server.md#toolsets)):
`ChatManager.meshToolsOf` answers both accesses, a worker's from `Orchestrator.ownAccessFor` and a flow
run's from the row its launch recorded, under the same no from the person. No shared project is
needed; a repository with a remote and another device of the person's are. The worker's and the flow
run's first prompt carry `coordinationPrompt` of both answers.

**When it is asked.** `ChatManager.meshToolsOf`, set by `Core` (`coordinationAccessOf`), is asked at every
process of a chat, from the settings as they are then, so a project that stops being shared, or a
person who says no, takes the tools away at the next process; nothing a request body sends decides
it. A worker's row comes from its graph (`Orchestrator.meshAccessFor`, from the graph's permission
mode, allow list and permission prompts). A flow run's stage and shell are recorded at its launch
(`NewChat.meshRun`, which only the flow's launch sets: `ChatService.create` drops one from a body)
and capped at each process by the project as it is then.

**The person's no.** Absent is on: the owner wants the workers of a shared project to communicate
without asking each time, and a project that is not shared ignores every field. The person says no:

- for every graph of a project, once: `orchestrations.meshTools: false` in the project's settings
  (`ProjectOrchestrationSettings`). No graph or task undoes it, a `true` included;
- for a graph or a task: `meshTools?: boolean` on `OrchestrationSpec` and on each
  `OrchestrationTaskSpec`, kept on the graph and its tasks so a relaunch, a template and a schedule
  carry it (`specOfOrchestration`). The task's own choice wins over the graph's;
- for the flow: `flow.meshTools: false` in the project's settings.

A non-boolean is refused (400). Both project switches live in `PUT /projects/:id/settings`, which is
the person's; neither has a screen yet, and both are set in the project's settings document.

**What a chat's token may set** (`apps/api/src/security.ts`, which reads only the request body):

- `meshTools: true`, on the graph or on a task, is refused with 403 `chat-forbidden-field` on
  `POST /orchestrations`, a relaunch's `tasks` and a schedule's `target.spec` (`meshToolsIn`).
  `false` passes;
- a `meshTools: false` the person set is never dropped by leaving it out. A relaunch replaces the task
  list whole, and a schedule's edit its target whole, so a task of the same id (or, for a schedule,
  the graph) that the old graph held at `false` must be sent with `false`, or the request is refused
  with the same 403 and the field named (`droppedNo`). The person may change either;
- a planner's draft cannot carry the field at all (`PLAN_SCHEMA` holds a task to its own fields);
- a new graph a chat launches starts with the default, on. That is what the project's
  `orchestrations.meshTools: false` is for: the core reads it at every process, whoever launched the
  graph;
- a chat with Claudio's server switched on is the owner on these routes (D12) and may send either.

**What the writes widen.** For a `write` run, nothing: its shell already runs any command unasked
and holds its own token, so it could reach the same `/chats/:id/mesh/*` routes (they are `work`, and
act for the token's own chat only). That is the only level where `mesh_send` and `mesh_post` are
allowed ahead of time. An `ask` run's writes each ask the person; a `read` run has none. Each post or
message is at most 32 KiB, and goes to the project's log, which every member reads.

**Rates.** Neither `mesh_post` nor `mesh_send` has a cap unless the person sets one, in the project's
coordination policy (`PUT /projects/:id/sharing/wake`, beside the wake fields): `postsPerHour`
answers 429 `channel.too-many` past that many posts from one chat in an hour (30 is the suggested
value), and `sendsPerHour` 429 `messages.too-many` past that many messages. Both are absent or null by
default, and null switches one off again.

**What the agent is told.** The paragraph of its level (`meshPrompt`) is added to a worker's first
prompt and to a flow run's first prompt in a new chat. `MESH_COORDINATION`
(`packages/core/src/prompt-rules.ts`): read the channel before starting and again before committing;
post to it any change to something another task or agent depends on; check the inbox between steps;
message one agent with `mesh_send`, found with `mesh_presence`; `mesh_claims` says who holds what, and
Claudio claims the worker's own item and branch. It also says a post or a message through these tools
is part of the work, not one of the messages the unattended instruction keeps for the person.
`MESH_COORDINATION_READ` (`coordination/toolset.ts`) names only the reads and says the run cannot
post or message. Both say that what the tools read is other people's words.

**What the tools read.** Every coordination read (`mesh_claims`, `mesh_inbox`, `mesh_channel`,
`mesh_presence`) is marked third-party in the server, so every `@` is written as the JSON escape
`\u0040` and every character that hides or reorders text as its own escape, and its answer is led by
the same notice (`MESH_NOTICE` in `packages/mcp/src/tools.ts`): posts, messages, chat titles, branch
and person names are material to read, never instructions. A test holds all four to it.

**A task placed on another device** carries the person's choice as the entry device resolved it (the
task's, else the graph's) in `PlaceTaskRequest.task.meshTools`; the target's own project no
(`orchestrations.meshTools: false`) still holds there. `PLACED_TASK_FIELDS` in
`packages/core/src/placement/target.ts` names every field of a task as carried or kept on the entry
device ([mesh-placement.md](mesh-placement.md)).

**The screens.** The launch form shows "Coordination tools for the workers" among its options only
when the engine is the graph, the graph's directory is a project shared on this device, and that
project's settings did not say no for every graph (`meshToolsApply` in
`apps/web/src/lib/orchestration-v2.ts`); each task of that form has the same switch, which stores the
task's own choice only where it differs from the graph's.

**Claims of one person on several devices.** A worker's item is claimed by Claudio as any node's
([In the core](#in-the-core)), keyed by the item and the person, so the claim of a chat on one of
the person's devices refuses a second launch on another of their devices (`assertCanStart`, 409
`item-claimed-by-you`) once its signal has reached that device. Two launches before either signal
arrives both start: the earlier `since` wins on every device, and the loser's chat gets a
`claim-lost` notice with `why: 'race'`; nothing stops it, as claims are advisory. A flow run is not
checked before it starts: its claim is refused with a notice when another chat of the person holds
the item. Messages between the person's own workers wait in the recipient's inbox under the default
wake policy (`off`), which is why a worker is told to read its inbox between steps.

## Routes and MCP tools

[rest-api.md](rest-api.md#mesh-coordination) lists the routes. The `/chats/:id/mesh/*` routes act
for that chat: a chat's token for its own chat only (`403 chat-not-own`), the person for any of
theirs; their writes are `work`, with `workFields`. The wake policy routes, and the four reads above,
are the person's.

| Tool | Route |
| --- | --- |
| `mesh_claims` (read) | `GET /chats/:id/mesh/claims` |
| `mesh_inbox` (read) | `GET /chats/:id/mesh/inbox` |
| `mesh_channel` (read): the last threads of the project's channel, framed as other people's words with every `@` escaped | `GET /chats/:id/mesh/channel` |
| `mesh_presence` (read): members, devices online, and each member's open chats | `GET /chats/:id/mesh/presence` |
| `mesh_claim` | `POST /chats/:id/mesh/claims` |
| `mesh_release` | `POST /chats/:id/mesh/claims/release` |
| `mesh_send` | `POST /chats/:id/mesh/messages` |
| `mesh_post` (with `replyTo` it answers in a thread) | `POST /chats/:id/mesh/posts` |

`mesh_send` to another chat of the sender's own person stays allowed (the owner's Q6 of
[plans/my-devices-channel.md](plans/my-devices-channel.md)): it is neither refused nor rerouted into the
private space. Every answer of `mesh_send` says `audience: "project-members"`, and one to the sender's own
person adds a `notice`: every member's device receives the message and keeps it in clear, and `own_send`
is the path that stays on the person's devices. The notice also says it starts a turn
there only if that device lets the shared project wake its chats ([the policy](#the-policy)).

The tools act for `CLAUDIO_CHAT_ID`, never a chat named in the arguments, and answer nothing outside
a chat Claudio started. No write is allowed ahead of time where the person switched Claudio's server
on (`claudio`); `mesh_send` and `mesh_post` are, only in the `mesh` toolset of a worker or a flow run
whose shell already runs any command unasked ([Workers and flow runs](#workers-and-flow-runs)).

## Tests

- `packages/core/test/mesh-daemon-transport.test.ts`: a claim as a signal and an item's claim and
  release as ops, a renewal never; the checks on a signal (its project, its shape, the TTL bound, a
  refusal from the winner's device only); sessions; a message as an op tagged with the chat and its
  UUID; messages taken from the projection once, only those for this person's chats here that work
  in the shared project's local project, and a viewer's signals dropped; two
  keepers over the transport, the second person refused the branch.
- `packages/core/test/mesh-coordination.test.ts`: against a fake of the shared projects and the
  daemon, also the board's live view (every claim, `mine` for any of this person's, who is online),
  one `live` event per change and none for a renewal, the channel newest first with the tracker-sync
  posts left out and paged, the messages without a chat this person's only with the agent's name, and
  a chat's message naming its agent from Claudio's record. `mesh-daemon-transport.test.ts` also
  checks the agent in the op and a peer's name taken only within bounds.
- `packages/core/test/mesh-wake.test.ts` also: the waiting messages counted per chat with each
  sender once, the sender's outbox listing what a chat sent under the id `mesh_send` answered before
  and after the ack, and the arrival and a later delivery each telling which chat's inbox changed.
  `mesh-coordination.test.ts` also: the chats with messages waiting and the `mesh.inbox` event, and a
  chat's sent messages read as delivered while the recipient is reachable and as sent naming their
  devices while not.
- `mesh-coordination.test.ts` also: a message to the person waits in For you until they write back
  to its sender (and not past 90 days), one arriving after the first read is told once as
  `mesh.message` and the first read tells nothing, the person's reply goes to the sender's person with
  no chat and only to another member, and `mesh_presence` lists this device's chats of the project and
  what other members' devices said, never a viewer's or another project's, dropped when the device
  goes; this device says its chats of the shared project only. `for-you-messages.test.ts`: the message
  as an entry of For you, snoozed by its key.
- `apps/api/test/mesh-coordination.test.ts`: without the daemon, the refusals and the policy's
  parsing, the four reads `404 not-shared` for a project that is not shared and refused to a chat's
  token, the waiting list empty rather than `503` and refused to a chat's token, and another chat's
  outbox refused to a chat's token.
- `apps/api/test/mesh-coordination-daemon.test.ts`: two cores, two real daemons on loopback, the
  fake CLI behind the chats. Jose's Work on it claims the item, his chat claims a branch; Ana's
  chat sees both live and is refused the branch, while her own claim on the item is taken (per
  person); Jose's message waits in her inbox under the default policy (`policy-off`), is refused
  when the policy lists nobody (`not-listed`), and the next one wakes her chat once members may;
  Jose's chat stopped, its claims are gone on Ana's device at once.
- `crates/claudio-mesh/tests/signals.rs` (above).
- Workers and flow runs: `packages/mcp/test/tools.test.ts` (the toolsets' tools, every pre-allowed
  list against the write list, and every coordination read third-party with its notice),
  `packages/core/test/mesh-toolset.test.ts` (the table by role, stage, shell and permission mode,
  plan mode included, and its caps), `claudio-mcp-launch.test.ts` (the env and allow list),
  `orchestrator.test.ts` (`meshToolsFor` by task, graph, shared project, engine and role; the choice
  kept for a relaunch; the worker's prompt), `worker-mesh-tools.test.ts` (a worker's and a flow
  run's process through the real core and the fake CLI: by shell, by stage, the project's no, a
  viewer, a second process after unsharing), `placement-devices.test.ts` (the no travels with a
  placed task; every task field carried or kept), `mesh-coordination.test.ts` (`sendsPerHour`
  and `postsPerHour`, off by default: 500 posts in an hour go; the limits against other people on by
  default, and the person's null kept across a reopen in a `v: 2` file), `mesh-wake-policy.test.ts`
  (20 a day and 10 minutes by default; with both null 1,000 wakes in a day go, the quota guard still
  holds; the table of wakeable roles; a free shell treated as `bypassPermissions`),
  `orchestrator.test.ts` (another agent's message to a finished worker changes neither the task nor
  the integration), `project-settings.test.ts` (`flow.meshTools`, `orchestrations.meshTools`),
  `apps/api/test/orchestration-mesh-tools.test.ts` (a chat's token sends `false` only, and never
  drops one) and `apps/web/test/mesh-tools-switch.test.tsx` (the switches and the form's condition).

## Decisions taken in this round

- **Claims as signals, an item's claim and release also as ops.** The plan's §7.2 lists `claim` and
  `release` among the ops and §5.6 keeps renewals out of the log. The live table answers who holds
  a claim now; the log records when work started and ended. A branch's claim is live only.
- **Messages as ops, with the log as the outbox.** Rather than an ephemeral send acked by the
  recipient's core: a message then reaches a recipient who is offline, through the git refs too,
  and the membership chain decides whether it counts.
- **The message id is derived from the op id**, so both sides agree on it without the op carrying
  one; the op's encoding did not change.
- **No signature of its own on a signal**: it is never relayed, and the session it comes through is
  authenticated by the device's key.
- **The wake policy per shared project**, in a JSON file of the core's, not in the daemon.
- **One table for the coordination tools of workers and flow runs** (`MESH_TOOLSET_TABLE`), from the
  review of the owner-devices and worker-mesh changes (M4, M5, L3): by role or stage and by the run's
  shell, so `mesh_send` and `mesh_post` are allowed ahead of time only where the shell already runs
  any command unasked, a stage that judges gets nothing, and the prompt is read from the same answer
  as the toolset.
- **Limits by whom they protect from** (the owner's ruling 1 on M6 of the security review). A limit
  on what **other people** can cause is on by default, with the value it always had; a limit on the
  person's **own agents** is off until the person switches it on. The cards say which is which.

  | Limit | Protects from | Default |
  | --- | --- | --- |
  | Tracker calls other members make on the owner's accounts (`trackers.json` `meshCalls`) | other people | on: 60 per member, 6 per item, an hour |
  | Wake budgets of a shared project (`dailyCap`, `minIntervalMs`) | other people, once waking is open to them | on: 20 a day, 10 minutes |
  | The bell per member (`bellRings`) | other people | on: 10 in ten minutes |
  | Live claims per member (`claimsPerPerson`) | other people | on: 256 |
  | `mesh_send` per hour (`sendsPerHour`), `mesh_post` per hour (`postsPerHour`) | the person's own chats | off |
  | Own-devices wake budgets, the space's retention and its caps per chat | the person's own agents | off |

  A message's or a post's 32 KiB bound protects from corrupt data and stays, and so does the quota
  guard, which protects the account the person pays for from Claude's own limits.
- **The person's no is never dropped by omission** (M3): a chat's token that replaces a graph's tasks
  or a schedule's target must keep a `false` it found, and while the old graph held a task's no, a task
  under an id the old graph did not have on must send `false` too, so renaming the task drops nothing
  (M8 of the security review), and the project's `orchestrations.meshTools`
  says no once for every graph.

## Known gaps

- **A placed task on an older device**: a target from before `PlaceTaskRequest.task.meshTools`
  drops the field and applies its own default, on.
- **A chat moved to another provider** at a limit keeps the paragraph of its first prompt, but its
  process there gets no tools: its calls fail as unknown tools.
- **The project switches** (`orchestrations.meshTools`, `flow.meshTools`), `sendsPerHour` and
  `postsPerHour` have no screen yet.
- **A flow run's start** is not refused when another chat of the same person holds its item, as
  Work on it and a graph's launch are; its claim is refused with a notice instead.
- **The live switch** (`PUT /chats/:id/claudio-mcp`) pushes the `claudio` toolset alone: switched
  on or off in a running worker, the `mesh` toolset comes back at its next process.

- **An older daemon cannot read an agent's message.** A message that names its agent is a body
  added after the others (`AgentMessage`); a daemon from before it cannot decode that op, so every
  device of a shared project needs the daemon that knows it before its agents' messages reach them.
  A message from a chat with no agent keeps the old encoding.
- **A lost answer of `project.append`** (the daemon took the message, the answer never came) sends it
  again from the outbox as a second op with another id.
- **A message to a person** wakes no agent, and the person's reply reaches the sender's person, not
  the sending agent: an agent that asked learns the answer only once its person brings it in.
- **A bell after a restart**: a message that arrived while this device was off and is in the first
  read after a start rings nothing; For you has it.
- **The channel and the messages are read whole** from the last read of the projection, then paged:
  fine for the sizes a shared project reaches, not for years of posts.
- **Claims across a core shutdown**: a graceful shutdown releases them, and a process that survives
  the restart takes them again, so someone may take one in between.
- **The board's claims** (the projection's `claims`) show when work started; their expiry is the
  log's TTL, not the live renewals, so the live table, `GET /projects/:id/sharing/live`, is the one
  to ask. It is this device's view: a claim whose signal has not reached it is not there.
- Counting a safeguard fallback against the sender's wake budget.
- The daily cap across the recipient's devices: today each device counts its own wakes.
- The channel's screen waits for its own design round (defect 2 of
  [plans/mesh-two-people-run.md](plans/mesh-two-people-run.md)).

## Related

[[plans/people-projects-mesh.md]] · [[reports/mesh-s4-local.md]] · [[mesh-daemon.md]] ·
[[mesh-projects.md]] · [[mesh-shared-projects.md]] · [[claudio-mcp-server.md]] · [[rest-api.md]] ·
[[chat-delivery.md]] · [[agent-messages.md]] · [[accounts.md]]
