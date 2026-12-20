---
created_at: 2026-12-17T12:00:00Z
updated_at: 2026-12-20T12:00:00Z
tags:
    - decision
    - collaborators
    - removal
---
# Decision: Collaborators is removed, with no migration

Taken by the owner on 2026-12-16, as phase 1 of the plan for people, their machines and shared
projects (`plans/people-projects-mesh.md`, §4 "Removed" and §13 item 2). Built on 2026-12-17.

## Context

Collaborators (merged in #7 on 2026-10-17, agents' reads in #13) let teammates' Claudios share
projects read only, peer to peer over iroh: a signed roster per group, a share key per project, a
copy of each shared project synced into SQLite, a Collaborators page, a Shared tab in the project,
the `collab_*` tools of Claudio's MCP server and an audit of what agents read. Servers did the same
kind of job for one person's machines, with its own transport, identity and pairing. The new plan
replaces both with one daemon, one identity per person and device, and shared projects whose items
are written through it. Keeping Collaborators alive beside it would mean two transports, two
identities and two pages for the same people, so the owner chose to remove it first, completely,
and with no migration of what it held: the copies were read-only replicas their owners still have.

## What went

- `packages/core/src/collab/` (service, sync client and server, wire format, roster, invites, names,
  readers, agent access, settings, the groups store) and its host process (`collab/host/*`, the
  `collab-host.mjs` bundle), with the `@number0/iroh` dependency and its staging in the API bundle,
  the Docker image and the Linux packages, and its hashes in the update inputs
  (`apps/api/scripts/server-bundle.mjs`).
- The `CollabStore` rows. A new migration drops the `collab_*` tables, rows and all
  (`COLLAB_REMOVED_SCHEMA_VERSION` in `packages/core/src/db.ts`); the migrations that created them
  stay, since a migration is never edited.
- Every `/collaborators*` route, `GET`/`PUT /projects/:id/sharing`, the chat-token rules for them
  and the agent-read gate in `apps/api/src/security.ts`, their docs in
  `apps/api/src/openapi/routes.ts` and `docs/rest-api.md`, and their shared types and events
  (`collaborators.*`) in `packages/shared/src/types.ts`.
- The `collab` toolset of Claudio's MCP server (the seven `collab_*` reads and the fence for
  third-party text), the assistant's "What teammates share" guide, and the reads of teammates'
  copies a project's chat was offered. A chat now gets Claudio's server only when the person
  switches it on (`chatMcpSync`, `chatMcpLaunch`).
- The settings `collaborators.relay` and `collaborators.assistant-reads`, the project settings'
  `sharing` part, the `collaborators` notification kind and its join-request notification.
- The Collaborators page, the project's Shared tab and Sharing section, the Agent reads section of
  Settings, the teammate-read lens of the transcript, their styles, i18n keys (en and es) and tests,
  and the e2e specs `collaborators*.spec.mjs`.
- `docs/collaborators.md`. `docs/plans/collaborators.md` and `docs/plans/collaborators-agent-access.md`
  stay as history, tagged `superseded`.

## What moved

- **The share-key rules** (`packages/core/src/share-key.ts`, from `collab/share-key.ts`, with its
  test): how a project's key is derived from its preferred remote. Shared projects in the new plan
  match across devices the same way, so the rules are kept, unused for now.
- **`uploadIdsIn`** moved into `packages/core/src/chat-uploads.ts`, its only user: which uploads a
  chat's messages name, for the `chat_uploads` rows every chat keeps.
- **The illustration** `collaborators` is now `machines`: the Servers page still shows it.

Kept where they were, because they never belonged to Collaborators: the vault, the LAN listener's
TLS certificate, Claudio's MCP server and its toolset switch (`CLAUDIO_MCP_TOOLSETS`, now `claudio`
only). The single-signer roster design lives on only in `plans/collaborators.md` (§3.3, §10).

## Older data

- A project settings document an older version wrote with a `sharing` part still loads; the part is
  ignored on read and written back untouched by an update (`project-settings.test.ts`).
- `<dataDir>/collaborators/` (settings, groups, pending leaves) is no longer read; it is left on
  disk, not deleted.
- A push subscription that asked for the `collaborators` kind loses it on read, as any unknown kind.
- The endpoint key in the vault is left where it is; nothing reads it.

## Not changed here

The e2e runner's own files are frozen while CI is being reworked: `e2e/run.mjs` still starts peers
with `CLAUDIO_COLLAB_*` variables nothing reads, and `e2e/harness.test.mjs` still probes
`/collaborators` in its peers test, which now answers 404. They go when the runner is unfrozen.

## Related

[[plans/collaborators.md]] · [[plans/collaborators-agent-access.md]] · [[status.md]] · [[rest-api.md]] ·
[[claudio-mcp-server.md]] · [[security-model.md]] · [[decisions/remove-servers.md]]
