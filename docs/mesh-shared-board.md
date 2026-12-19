---
created_at: 2026-12-20T02:00:00Z
updated_at: 2026-12-20T02:00:00Z
tags:
    - mesh
    - shared-projects
    - work-items
    - trackers
    - ui
    - design-system
    - feature
---
# A shared project's board, its Compartir settings and who syncs its trackers

Screens 6 and 11 of the mesh design round
([plans/mesh-screens-design-round.md](plans/mesh-screens-design-round.md)): the board of a project
shared with other people, the owner's intake policy and each person's own intake, and which member's
device syncs each external tracker. The owner's choices are in
[design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md) (6.1–6.8,
11.1–11.5); the backend is [mesh-shared-projects.md](mesh-shared-projects.md),
[mesh-coordination.md](mesh-coordination.md) and [mesh-trackers.md](mesh-trackers.md). The visual rules
are in [design-system.md](design-system.md) ("A shared project's board, its Compartir tab and who syncs
its trackers").

## Where the data comes from

Every call goes to this Claudio (`HUB_API`) through `apps/web/src/lib/api/sharing.ts`, the client of
every sharing route. Its queries are keyed under `'sharing'` and `mesh.project` marks the whole tree
stale (`apps/web/src/lib/events.ts`). Nothing is asked while the mesh does not run on an enrolled
device (`isEnrolled(useMeshStatus())`): a board of local projects costs nothing more than before.

`useSharedBoardData` (`apps/web/src/pages/tasks/board/shared.tsx`) reads `GET /shared-projects` once
per board and, for each shared project in the board's scope, `GET /projects/:id/sharing/live` (the
live claims and which members' devices are reachable). Both reach every card through a context.

## The board

- **Several assignees** (6.1 C): `SharedAssignees`, the first person's round `PersonMark` and "+n";
  every name in the tooltip and the accessible name. On a phone row it is a 44 px target. A role
  assignee stays a squircle, as before.
- **"compartido"** (6.3 C): `SharedMark`, quiet, on every card of a shared project, and a
  "Compartidos con otros" chip in the toolbar (`?shared=1`, `FILTER_PARAMS.shared` in
  `lib/work-items.ts`), applied by the client from the shared-project list.
- **Who works on it** (6.2 B, 6.8 A, and the board part of 10.5): `ClaimLines`, a second, smaller line
  under the live strip per other person holding a claim on the item: their mark, "Ana tiene la
  reserva", their presence as a word ("en línea" in ok, "sin conexión" quiet, the dot only agrees) and
  how long. The person's own claims are not repeated: the strip says them. Several chats of one person
  are one line.
- **The board's head** (`BoardPresence`) says the project is shared and who of the others is online.
- **Read only** (`SharedReadOnly`): a viewer, a removed member and a board whose mesh is off get one
  quiet line saying why.
- **The shared id** is never shown (6.7 A): only the local key.

## Settings → Compartir

A shared project's settings are two tabs, General (everything that was there) and Compartir
(`?pane=share`; `ProjectSettings.tsx`, `pages/home/sharing/`). Changing tab asks about unsaved edits,
as the General sections do. A local project's settings are as before, with no tabs.

- **Política de entrada** (6.4 A, `IntakePolicySection` in `Intake.tsx`): who creates items (los
  miembros, solo yo, algunas personas, with a chip per member), who an item arrives assigned to (nadie,
  quien la crea, algunas personas) and whether the members' agents create too.
  `PUT /projects/:id/sharing/intake/policy` is signed with the person key, so the shell's signature
  dialog follows. A member sees it disabled, with who changes it.
- **Mi entrada** (6.5 C): a mano, con el flujo, con un agente (then the agent, from the project's
  agent definitions, and the device of mine that acts). `PUT …/intake/mine`. The same fields are the
  dialog asked once right after joining (`MyIntakeDialog`, "Te has unido a claudio", Más tarde ·
  Guardar), which the join page opens ([mesh-members-screen.md](mesh-members-screen.md)). The agent
  intake runs with the device's default permission mode and says nothing about it (6.6).
- Under every choice of both sections a line says what it does ("Solo tú añades tareas: las nuevas de
  los demás no cuentan"). A project with no agents says so in place of the agent select.
- **Sincronización de trackers** (11.1 B, `ShareTab.tsx`): a row per tracker from
  `GET /projects/:id/sharing/trackers`: the person's and the device's marks and names and "desde hace
  3 h"; "Tú · este dispositivo"; or "Nadie lo sincroniza". An owner that went quiet gets a warn icon and
  "sin noticias desde hace 26 h" (11.3 A). When `rateLimited > 0` a warn line names whose account
  reached the call limit (11.5 B).

## Taking the sync over, and the issue chips

- **Only on a refusal** (11.2 B): an import refused with `409 not-sync-owner` shows, in the import
  dialog, "Este proyecto lo sincroniza Ana desde PC-Rati", what that means, and "Encargarme yo de la
  sincronización" (`SyncRefused.tsx`, `POST /projects/:id/sharing/trackers/owner`), with words for
  `sync-held` and `no-tracker`.
- **An issue chip of a shared item** (`SharedSyncMark` in `pages/tasks/item/Issues.tsx`): a link
  outside the syncing member's scope (`syncReason: forbidden`) is neutral, "sin sincronizar: fuera del
  alcance de Ana" (11.4 B); a call limit is warn, "límite de llamadas" (11.5 B).

## Backend added for these screens

`SharedTrackerSync.rateLimited` (`WorkItemService.rateLimitedIssues`, `packages/core/src/work-items.ts`):
the issues on the project's items whose last sync failed with `rate-limited`.

## Tests

- `apps/web/test/shared-board.test.tsx`: the assignee stack and its words, claims of others only,
  presence, the read-only reasons, the shared filter in the address, the intake policy's draft and
  request, the tracker rows (stale, nobody, me) and the rate line, and the two issue chips.
- `e2e/specs/mesh-shared-board.spec.mjs`, over two servers that are two persons and a phantom third
  ([mesh-fake-daemon.md](mesh-fake-daemon.md)): the stack and "+2", the shared mark, a phantom's claim
  and its presence going offline, All projects with the filter, the phone's 44 px target, the owner
  changing the policy (signature confirmed in the dialog), the member reading it and setting her own
  intake, and the tracker row on both.

## Known gaps

- The per-item intake outcome (waiting, started by the flow or an agent, failed) is not served on
  board payloads, so the card does not show it.
- The call budget's numbers (60 of 60 calls) are not served: the warn line says the limit was reached,
  not how much is left or when it resets.

## Related

[[mesh-shared-projects.md]] · [[mesh-coordination.md]] · [[mesh-trackers.md]] · [[mesh-members-screen.md]] · [[mesh-agent-card.md]] · [[mesh-fake-daemon.md]] · [[me-page.md]] · [[plans/mesh-screens-design-round.md]] · [[design-system.md]] · [[rest-api.md]]
