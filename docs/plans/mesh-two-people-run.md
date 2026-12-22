---
created_at: 2026-12-20T22:30:00Z
updated_at: 2026-12-21T18:00:00Z
tags:
    - plan
    - mesh
    - shared-projects
    - fixes
    - qa
---
# Plan: what the first run between two people found (0.23.1)

**Status, 2026-12-21: fixed, in pull request #332.** On 2026-12-20, after 0.23.0 was published, the shared projects
of [people-projects-mesh.md](people-projects-mesh.md) were tried for the first time between two people
on two real machines: Jose on PC-Yeyo and Ana on PC-Rati, each a Claudio 0.23.0 instance of its own
with its own data, reached over Tailscale, driven through the web UI. §13 of that plan asks for every
item to be checked against the running app, and until then only one person with two devices had been.

## What worked

Creating each person; sharing a project (signed); Ana's join request, Jose's signed invite and Ana
joining; the shared board (a task Jose created and assigned to Ana reached her board in about 3 s);
For you; claims ("Ana tiene la reserva" on Jose's board once Ana's agent started); the wake policy;
an agent message from Ana's agent to Jose's chat (`mesh_send` with `toChat`), which woke Jose's chat
in about 7 s; a channel post reaching Jose's device; a decision approved by two people; the intake
policy refusing Ana's item; a GitHub issue imported by Jose reaching Ana's board, with Jose's device
holding the tracker sync.

## What it found

| # | Severity | Defect | Where (found 2026-12-20) |
|---|---|---|---|
| 1 | High | A `mesh_send` to a person with no `toChat` reaches their device (`GET /projects/:id/sharing/messages`) and no screen shows it; the sending agent cannot learn the recipient's chats (`mesh_presence` gives devices only; `mesh_claims` only claim holders) | `packages/core/src/for-you.ts`, `packages/shared/src/notifications.ts`, `packages/core/src/mesh-coordination.ts` (`presenceOf`), `packages/mcp/src/mesh-tools.ts` |
| 2 | High | Channel posts reach every member and no screen shows them | designed on 2026-12-20; **built** on 2026-12-21 as the Canal tab ([project-channel.md](project-channel.md), [mesh-channel.md](../mesh-channel.md)); the run between two people on the two PCs is left before its release |
| 3 | Medium | The person shows as their Claude account's email local part ("yeyochico", "Y", Ana's "me") instead of their person name, in the assignee menu, avatars, the task panel and the journal | `apps/web/src/pages/tasks/item/hooks.ts` (`usePersonName`), `people.tsx`, `model.ts` |
| 4 | Medium | The approval rule can be saved and signed with more required approvals than people who may approve; the UI only warns | `apps/web/src/pages/home/people/ApprovalRule.tsx`, `packages/core/src/shared-projects.ts` (`setApproval`), the daemon's `approval_of` |
| 5 | Medium | English text in the Spanish UI: the signature dialog's summaries (from the daemon), and the header of an imported issue's quoted body | `apps/web/src/components/SignatureHost.tsx`, `crates/claudio-mesh/src/daemon.rs` (`project_signature`), `packages/core/src/trackers/import.ts`, `apps/web/src/pages/tasks/item/Description.tsx` |
| 6 | Low | The owner shows "0 devices" in Personas: the creating device never writes its certificate into the project | `crates/claudio-mesh/src/project/mod.rs` (`create`, `members_json`) |
| 7 | Low | A pending `mesh_send` card reads "Un miembro" until the outbox row exists | `packages/chat-ui/src/components/Transcript.tsx`, `AgentMessages.tsx`, `apps/web/src/pages/chat/MeshParts.tsx` |
| 8 | Low | The composer's MCP count read "0 of 1" with a claude.ai connector active, while the CLI was busy | `packages/chat-ui/src/composer/ServersPanel.tsx`, `packages/core/src/chats.ts` (`mcpServers`) |
| 9 | Low | The context panel showed a fractional token count ("38.210,872") while animating | `apps/web/src/pages/chat/Side.tsx` |
| 10 | Low | The switch "Los agentes de los miembros también pueden crear" has no accessible name | `apps/web/src/pages/home/sharing/Intake.tsx` |
| 11 | Low | A member whose intake policy forbids creating items can fill the new-task dialog and is refused only on submit | `apps/web/src/pages/tasks/NewTask.tsx` (`mayCreate` from `useSharingIntake`) |

Not a defect: moving an item linked to a GitHub issue to Done does not close the issue; by design the
merge of the pull request that cites it does ([trackers.md](../trackers.md#status-sync)).

## The owner's decisions (2026-12-20)

- **Defect 1:** a message to a person without a chat goes to **For you and the notification bell**,
  with a way to answer it or open a chat about it; and `mesh_presence` tells the agent which chats the
  recipient has open in that project, so it can address one.
- **Defect 2:** the channel's screen is **designed first**, with real references, before anything is built.
- **The channel's design (later on 2026-12-20).** It serves equally to follow what happens, to talk
  between people and to watch agents coordinate. A **Canal** tab of the project, beside Personas, where
  people read and write. One stream with a segmented filter **Todo · Personas · Agentes**; **threads**
  in a side panel as in Slack; **reactions**. Messages to one person stay out of it (For you and the
  bell only). References and what is taken from each: Slack (stream grouped by author with day
  separators, the thread panel, "3 replies · last 2 min ago", reaction pills), Discord (the floating
  action bar on hover, a sheet on a phone, the "New messages" marker), Linear's project activity (the
  sobriety, task keys as linked chips, the compact filter), GitHub's pull request timeline (one-line
  system events between messages: a claim taken, a decision approved, a tracker sync). Previews first,
  with the run's real data, in both themes and on a phone. The channel ships **after** 0.23.1, as its own plan; it first assumed new op kinds in the daemon's signed
  log for threads and reactions, and the plan dropped them for envelopes inside `post` (see the plan).
- Fix everything else in one 0.23.1, through orchestrations on both PCs, then repeat this run with Jose
  and Ana before publishing. The two test instances stay up on Tailscale until then.

## Tasks

Disjoint files; each runs the checks of its packages and the whole e2e suite before it is done.

| Task | Defects | Owns | Model | Runs on |
|---|---|---|---|---|
| A | 1 | `packages/core/src/for-you.ts`, `packages/core/src/mesh-coordination.ts`, `packages/core/src/coordination/*`, `packages/shared/src/types.ts`, `packages/shared/src/notifications.ts`, `packages/mcp/src/*`, `apps/web/src/lib/notifications*.ts`, the For you list, `apps/api/src/routes/mesh-coordination.ts`, `apps/api/src/routes/shared-projects.ts`, OpenAPI, `docs/rest-api.md`, `docs/mesh-coordination.md` | opus | PC-Yeyo |
| B | 3 | `apps/web/src/pages/tasks/item/{hooks,people,model,fields}.ts(x)` and what reads them | sonnet | PC-Yeyo |
| C | 4, 6 | `crates/claudio-mesh/src/project/*`, `packages/core/src/shared-projects.ts`, `apps/web/src/pages/home/people/*` | opus | PC-Rati |
| D | 5 | `apps/web/src/components/SignatureHost.tsx`, its locale namespace, `apps/web/src/pages/tasks/item/Description.tsx`, `packages/core/src/trackers/{import,links}.ts` | sonnet | PC-Rati |
| E | 7–11 | `packages/chat-ui/src/components/{Transcript,AgentMessages}.tsx`, `packages/chat-ui/src/composer/ServersPanel.tsx`, `apps/web/src/pages/chat/{MeshParts,Side}.tsx`, `apps/web/src/pages/home/sharing/Intake.tsx`, `apps/web/src/pages/tasks/NewTask.tsx`, `sharedWork` locale | sonnet | PC-Rati |

Shared generated files (the web strings and module-graph fixtures, `docs/status.md`) are regenerated
once, when the branches are merged.

## Outcome

- 2026-12-20: the run above; this plan written; tasks A–E launched.
- 2026-12-21: A and B ran as the coordinator's own agents on PC-Yeyo, C–E as an orchestration on PC-Rati;
  merged into this branch with every gate and the whole e2e suite green. The For you screen's UI review
  was shippable on its second round.
- 2026-12-21, the run repeated on this branch (both instances updated, the daemon from this pull
  request's CI): the owner listed with his device; the approval stepper capped at the people who may
  approve, with the reason; signature summaries and the imported issue's header in Spanish; "Tú" and
  "Ana" instead of account names; Ana's agent read Jose's open chats from `mesh_presence`, sent him a
  message without a chat, which reached his For you and bell; his reply reached Ana's For you. One
  more defect found and fixed: the Spanish signature sentences did not agree with "solo tú" and
  translated "binding" literally; they now name who and how many without a verb to agree.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-coordination.md]] · [[mesh-shared-projects.md]] ·
[[mesh-trackers.md]] · [[people.md]] · [[for-you-screen.md]] · [[trackers.md]]
