---
created_at: 2026-12-20T02:00:00Z
updated_at: 2026-12-20T02:00:00Z
tags:
    - mesh
    - shared-projects
    - people
    - ui
    - design-system
    - feature
---
# Members and invites of a shared project

Screen 8 of the mesh design round, with the approval rule of screen 9 (decision 9.5 C)
([plans/mesh-screens-design-round.md](plans/mesh-screens-design-round.md)): sharing a project,
inviting a person, joining from an invite, roles, removing and leaving. The owner's choices are 8.1–8.7
and 9.5 in [design-system/mesh-previews/decisions.md](design-system/mesh-previews/decisions.md); the
backend is [mesh-shared-projects.md](mesh-shared-projects.md) and
[mesh-shared-memory.md](mesh-shared-memory.md).

## The Personas tab (8.1 B)

A project tab, "Personas" (`people` in `pages/dashboard/views.ts`, `pages/home/people/People.tsx`),
on every project, since a local project is where sharing starts.

- **Mesh off or starting** (X5 B): `Empty` with the `team` illustration, the reason in words, and
  Compartir este proyecto disabled. **No person yet**: a link to Tú.
- **A local project**: what sharing does and where its tasks travel (encrypted in the git refs of its
  remote), and **Compartir este proyecto** (`POST /projects/:id/sharing`, signed with the person key; the
  shell's signature dialog follows). Disabled, with why, on a device without the person key.
- **A shared project**: the people (round `PersonMark`, "(tú)", the owner's role in words, "Desde el
  12 dic · 2 dispositivos"), the owner's pending invites with **Retirar**
  (`DELETE …/invites/:person`), **Invitar** (owner only), where the board travels, and **Salir del
  proyecto** for anyone but the owner (`DELETE /projects/:id/sharing`, this device only).
- **Roles** (8.6 A): the owner gets a role select per member, Miembro · Lector, with **Quitar del
  proyecto** at its foot in the danger style and a confirmation (`PATCH` / `DELETE
  …/members/:person`). Everyone else reads the role as a word. A viewer and a removed member are told
  why they change nothing.
- **Former members** (8.7 B) disappear from the list (`listedMembers` in `pages/sharing/codes.ts`).

## Inviting (8.2 C, 8.3 C)

The invite dialog (`InviteDialog.tsx`) has two tabs: **Pegar su petición** and **Pegar su id de
persona** (64 hex and a name), and a role select. The request code is the web's own, no route:
`claudio-request:v1:` and the base64url of `{person, name}` (`encodeRequest` / `decodeRequest`); the
invitee copies it from the join page ("Pedir unirme"), and the whole person id can also be copied from
the person card on Tú. The answer is the ticket for that person alone, as **Texto** or **QR** (`QrCode`),
with **Copiar** and, where the browser has a share sheet, **Compartir…**. "Solo sirve a Ana. Caduca en 7
días."

## Joining (8.4 C, 8.5 B)

- **Entries**: "Unirse a un proyecto compartido" on Projects (an icon on the phone header), and pasting
  an invite into the ⌘K palette (`components/palette-invite.ts`), which reads it
  (`POST /shared-projects/inspect`) and offers "Unirse a claudio" with whom it is from.
- **The page** (`/projects/join?ticket=…`, `pages/sharing/JoinPage.tsx`): without a ticket, where one is
  pasted and where the request code is made. With one: the project, the owner, the role and the
  expiry; the checkout it maps onto (a select when several); the figures; and a warn box with the
  person's own items that joining shares, listed. Every refusal is in words: for someone else,
  expired, already joined, no checkout (add the clone first), several, not a checkout. After joining,
  **Mi entrada** is asked once (`MyIntakeDialog`, [mesh-shared-board.md](mesh-shared-board.md)) and the
  board opens.
- An invite is recognised by the daemon's prefix `claudio-invite:1:` (`ticketIn`).

## The approval rule (9.5 C)

"Aprobación de decisiones" on the same tab (`ApprovalRule.tsx`): who approves (los miembros, solo yo,
algunas personas, with a switch per member) and how many approvals make an entry binding, 1 to 16,
with how many can approve. A rule nobody could meet is warned about before it is saved. The owner saves
it (`PUT /projects/:id/sharing/approval`, signed); everyone else reads it as a sentence and whether
they approve. How many entries wait is said in the idle colour.

## Words

Strings are in the `sharing` namespace (`apps/web/src/i18n/locales/*/sharing.json`); every refusal
code is worded in `sharingErrorWords`.

## Tests

- `apps/web/test/mesh-members.test.tsx`: the request code's round trip and what it refuses, an invite
  found in pasted text, who is listed and who approves, what the owner, a member, a viewer and a removed
  member see, the unmeetable rule, the local and mesh-off ways in, the ticket's problems, and words for
  every refusal in both languages.
- `e2e/specs/mesh-members.spec.mjs`, over two servers that are two persons
  ([mesh-fake-daemon.md](mesh-fake-daemon.md)): the mesh-off tab; sharing from the tab; the request code
  pasted into the invite dialog, the ticket as text and QR; the palette naming the project; the join
  page with the checkout and her item; the intake dialog; a role change read on the other side; the
  approval rule; an invite by id taken back; the phone list; removing a member.

## Known gaps

- The ticket is not stored on the owner's side, so a pending invite cannot show its ticket again: a new
  invite makes a new one.
- Presence per member is not shown on this tab; the board's head shows who is online.

## Related

[[mesh-shared-projects.md]] · [[mesh-shared-memory.md]] · [[mesh-shared-board.md]] · [[me-page.md]] · [[mesh-fake-daemon.md]] · [[plans/mesh-screens-design-round.md]] · [[design-system.md]] · [[rest-api.md]]
