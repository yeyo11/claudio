---
created_at: 2026-12-20T02:00:00Z
updated_at: 2026-12-27T12:00:00Z
tags:
    - mesh
    - agents
    - chat
    - claims
    - wake
    - ui
    - design-system
    - feature
---
# Messages between agents across devices and people, and the claims in a chat

Screen 10 of the mesh design round
([plans/mesh-screens-design-round.md](plans/mesh-screens-design-round.md)): reading at a glance that a
message came from another of my devices or from another person's agent, where a message my chat sent
stands, who holds what the chat works on, what waits for my wake rule, and who may wake my agents. The
owner's choices are 10.1–10.7 in
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md); the backend is
[mesh-coordination.md](mesh-coordination.md).

## Who sent it is Claudio's record, never the text

A received message reaches the transcript as a user line in Claudio's envelope, under the message's
id. `readAgentEntry` (`packages/chat-ui/src/lib/agent-messages.ts`) recognises the envelope
(`readMeshEnvelope`, `lib/mesh-messages.ts`) and the line becomes an agent message card, never the
person's bubble. Who sent it comes from the chat's inbox (`GET /chats/:id/mesh/inbox`), matched by the
line's id; until that answers, the card says "Otro agente". A message this chat sent is its
`mcp__claudio__mesh_send` call, matched to the chat's outbox (`GET /chats/:id/mesh/outbox`) by the id
the tool answered. The page hands both records to the chat package through `MeshScope`
(`apps/web/src/pages/chat/MeshParts.tsx`); the package reads nothing from the server itself.

## The card

- **Another of my devices** (10.1 C): only the `DeviceMark` before the agent's name; the device's name
  in a tooltip and in the mark's accessible name ("Desde tu dispositivo PC-Rati").
- **Another person's agent** (10.2 A, X2 B): the agents' violet rail, dashed (`.agent-msg.is-teammate`),
  their round mark, the agent, "de Ana" and the quiet "· miembro"; with no agent name, the person alone.
- **What I sent** (10.3 A, 10.4 B): "Tú → (A) Ana" and, at the end of the head, where it stands:
  "En cola" while the outbox holds it, "En cola · PC-Ana apagado" while the log holds it and none of
  their devices is reachable, "Entregado" in ok once one is. Waking their agent is shown as delivered.
  A send the tool refused shows "No enviado" with why, as a `SendMessage` does.

## Claims in the chat (10.5)

From `GET /chats/:id/mesh/claims`, the claims someone else holds (`mine` false) on what the chat works
on: one of its items, else one of their branches (`claimOnChat`); the project's other claims are the
board's to show.

- At the end of the "Trabaja en" line: "· (A) Ana tiene la reserva".
- A chip in the composer's status row: "(A) Ana tiene la reserva de AGN-12"; another chat of the
  person's own: "Otro chat tuyo tiene la reserva de AGN-12".
- On the board card: [mesh-shared-board.md](mesh-shared-board.md).

Claims are advisory, so none of these carries a status colour.

## Messages that wait (10.7 A)

Under the default wake rule (nobody) messages wait in the chat's inbox.

- **The chats list**: "2 esperan" in the idle tone with its icon on the row (`GET /mesh/inbox/waiting`,
  refreshed by `mesh.inbox`).
- **Over the composer**: a fold like the scheduled turns', "2 mensajes esperan · Ana, Rubén · Ver",
  listing each with its sender's mark and the time, and a link to change who wakes my agents; a sheet
  on a phone.

## Who wakes my agents (10.6 C)

On Tú, "Quién despierta a mis agentes" (`pages/me/WakeCard.tsx`): a row per shared project with its
rule in a few words ("Nadie", "Los miembros", "Rubén · 5 al día" once a daily cap is on), opening an
editor (a `Dialog`, a `Sheet` on a phone): who (nadie, los miembros, algunas personas), the quota guard,
whether a chat in `bypassPermissions` may be woken, and two budgets, wakes a day and the least minutes
between two. Each budget is a `Switch`, off by default under the owner's rule that no usage limit is on
unless the person turns it on (the card says so); switched on, it fills the suggested value (20 a day,
10 minutes) in a number field, and switched off it saves `null`.
`GET` / `PUT /projects/:id/sharing/wake`. The card is absent while the person shares no project.

A row whose rule fails to load says so in the trigger's place, with why in the person's words (a
refusal the sharing routes name, else "the server failed to read it" or "no connection to the server")
and a **Reintentar** that reads it again; before this, the trigger stayed disabled on "Cargando…" for
ever. The trigger's accessible name starts with the words it shows and then names the project, so a
voice user who says what they see reaches it (WCAG 2.5.3 Label in Name).

## Backend added for these screens

`GET /mesh/inbox/waiting` and the `mesh.inbox` event, and `GET /chats/:id/mesh/outbox` (the outbox
keeps the sending chat and the id `mesh_send` answered): [mesh-coordination.md](mesh-coordination.md).

## Tests

- `apps/web/test/mesh-agent-card.test.tsx`: the card of another device, of another person's agent and
  of one without a name, the delivery words, a refused send, the envelope read back word for word, which
  claim a chat shows, the chip's words, the wake rule's summary, the trigger's accessible name, and a
  rule that fails to load (why, and a retry that brings it back).
- `packages/core/test/mesh-wake.test.ts` and `mesh-coordination.test.ts`, `apps/api/test/mesh-coordination.test.ts`:
  the routes.
- `e2e/specs/mesh-agent-messages.spec.mjs`, over two servers that are two persons and a phantom third
  ([mesh-fake-daemon.md](mesh-fake-daemon.md)): two messages waiting on the row and in the fold, a claim
  on another item not shown and one on the chat's item in both places, the wake rule changed on Tú and a
  message delivered as a card with the dashed rail and the member word, and a sent message queued with
  the device off, then delivered.

## Known gaps

- A message to a person without a chat is listed by `GET /projects/:id/sharing/messages` but no
  screen shows it yet.
- The claim notices (`claim-lost`, `claim-refused`) are still the notice rows Claudio writes, in
  English.

## Related

[[mesh-coordination.md]] · [[mesh-shared-projects.md]] · [[mesh-shared-board.md]] · [[me-page.md]] · [[plans/agent-messages.md]] · [[mesh-fake-daemon.md]] · [[plans/mesh-screens-design-round.md]] · [[design-system.md]]
