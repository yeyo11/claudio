---
created_at: 2026-12-17T21:00:00Z
updated_at: 2026-12-18T23:30:00Z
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
the `claudio-mesh` daemon's shared projects (claims as live `project.signal`s, messages as ops of
the log), `MeshCoordination` (`packages/core/src/mesh-coordination.ts`) wires it into the core, and
the tests also drive it with an in-memory fake. Its security review is in
[mesh-shared-projects.md](mesh-shared-projects.md#security-review).

Code: `packages/core/src/coordination/`.

## The transport seam

`MeshTransport` (`transport.ts`) sends and receives **signed ephemeral messages**. None goes into the
project's operation log: a chat renewing two claims sends about 3,000 messages a day.

- `publish(project, message)`: a claim message to every reachable device of the project's members,
  fire and forget. A lost renewal is what the TTL and the grace are for.
- `send({ person }, message)`: a wake message to one person's devices. It resolves once the
  recipient's core has it in its inbox (the receiving handler returned) and rejects when none of
  their devices took it now.
- `onMessage(handler)`: every message, its signature verified. The handler gets the **signer**
  (person, device and their names) as the transport established it, never as the message claims.
- `onSession(handler)`: a session with another device opened, the first contact or a reconnection.
  A closed connection frees nothing.

Messages carry `v: 1`. Three kinds: `claim` (`op` claim, renew or release), `claim-refused` and
`wake`.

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
   sender not listed → reject;
5. the chat is in `bypassPermissions` and the person did not allow it → queue;
6. the chat is busy, starting or leaving → queue: **never written to a busy process**, which would
   absorb it at its next tool result and share the person's result;
7. a message waits ahead of it → queue;
8. the daily cap per recipient person is reached (20 by default, counted from local midnight) →
   queue;
9. the chat was woken less than the minimum interval ago (10 min by default, one idle timeout,
   since a wake keeps a slot that long) → queue with `retryInMs`;
10. a respawn finds no run slot → queue;
11. the account the turn would run on is out or at the quota guard (0.85 by default) → queue.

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
expands no `@path` into a file read (the escape-at-mentions decision, in its own pull request).
Never a `<system-reminder>`-like block, which the sender can close and which speaks in the harness's
voice; never `shouldQuery: false`, which merges the text into the person's next turn.

### The card's data

The chat card reads who sent a message from **Claudio's record keyed by the message's uuid**
(`MeshInbox.sender(id)`), never from the text: a person could type a header, and the envelope's is
Claudio's words for the model. `RemoteAgentEnd` in `packages/shared` (`kind: 'remote'` with person,
device, agent, chat and project) is the new kind of `AgentEnd`; `MeshInboxMessage` is a row as the
API will serve it. The marks the card draws are phase 4's design round.

### A safeguard fallback

The fold reads the CLI's `model_refusal_fallback` system line (the API's safeguards stopped the
chat's model and the CLI retried on another, possibly for the session): the chat gets a notice with
`data: { reason: 'model-fallback', fallback }` (`ModelRefusalFallback`), and `ChatManager` emits
`chat-model-fallback`, where the wake budget can count it against the sender.

## What waits for the transport

- The daemon's implementation of `MeshTransport`: signing and verifying, the signer's names, sessions,
  and acking a wake message when the handler returns.
- Wiring in `Core`: a `ClaimKeeper` and a `WakeService` once a device is enrolled and a project is
  shared; claiming on **Work on it**, the flow and orchestration nodes with `assertNoSecondChat`
  first; `released` on `chat-process-exited`; `reclaim` on reattach after a restart; `idle` on
  `chat-result`; the policy from the person's settings; membership and revocation from the chain.
- The MCP tools (`mesh_claim`, `mesh_release`, `mesh_claims`, `mesh_send`, `mesh_inbox`), their
  REST routes, and the card's UI.
- Counting a safeguard fallback against the sender's wake budget.
- The daily cap across the recipient's devices: today each device counts its own wakes.

## Related

[[plans/people-projects-mesh.md]] · [[reports/mesh-s4-local.md]] · [[mesh-daemon.md]] ·
[[chat-delivery.md]] · [[agent-messages.md]] · [[accounts.md]]
