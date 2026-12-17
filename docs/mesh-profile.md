---
created_at: 2026-12-17T22:00:00Z
updated_at: 2026-12-17T22:00:00Z
tags:
    - mesh
    - accounts
    - configuration
    - security
    - feature
---
# The person's profile: my configuration follows me

Plan §7.6 of [people, machines and shared projects](plans/people-projects-mesh.md), phase 1: the
plugins, MCP servers, user files, settings and Claudio's own settings of a person's Claude accounts
travel between that person's devices, as far as the vendor allows. On one machine Claudio already
keeps several accounts in line with the **default account** as the source
([accounts.md](accounts.md)); across devices the source becomes the **person's profile**, and each
device applies it to its default account with the same reconcilers, which carry it on to its shared
accounts as before. No new way of touching the CLI.

Built in two halves, both backend only (no route, no screen yet):

- the daemon, `crates/claudio-mesh/src/profile.rs`: the profile as signed, sealed operations,
  synced only between the person's enrolled devices ([mesh-daemon.md](mesh-daemon.md#the-profile));
- the core library, `packages/core/src/mesh/profile*.ts`: collect the default account's state,
  apply a received profile to it, and watch its files. It is not wired into `Core`; the task that
  adds the `/me` routes does that.

## What travels

An **item** is `<kind>:<name>`; the daemon checks the kind, the name (1 to 512 bytes, no control
character) and the size (1 MiB of JSON), and never reads the value.

| Item | Value | Read from (collect) | Applied with | Switch | Canary |
| --- | --- | --- | --- | --- | --- |
| `plugin:<id@market>` | `{version, enabled, key?}` | `plugins/installed_plugins.json`, `settings.json` `enabledPlugins` | `claude plugin install/update/uninstall --scope user`, `enabledPlugins` per key | `plugins` | `s2` |
| `marketplace:<name>` | `{source}` | `known_marketplaces.json`, `extraKnownMarketplaces` | `claude plugin marketplace add/update` | `plugins` | `s2` |
| `mcp:<name>` | the user-scope definition | the state file's `mcpServers` | `claude mcp add-json --scope user`, `claude mcp remove --scope user` | `mcpServers` | `s1`, `s3c` |
| `file:<path>` | `{text}`, or `{files}` for `skills/<name>` | `CLAUDE.md`, `keybindings.json`, `rules/`, `agents/`, `commands/`, `output-styles/`, `skills/` | written as the files the CLI reads, through links | `userFiles` | `s2` |
| `settings:<key>` | the key's value | `settings.json`, per top-level key | merged per key | `settings` | `s2` |
| `claudio:<doc>` | the document | `accounts` (no credential), `tool-presets`, `guards`, `decisions`, `app-settings`, through an interface the wiring supplies | the same interface | `claudioSettings` | none |
| `signin:<mcpOAuth key>` | the `mcpOAuth` entry | `.credentials.json`, only what the S6 rules let be copied | `withMcpOAuth`, mode 0600, only over an absent, emptied or older entry | one per item, off | `s6` |
| `secret:<name>` | the secret | the vault, through an interface the wiring supplies | the same interface | one per item, off | none |

Plugins use the plugin reconciler's own planner (`planPlugins`, `argsOf`) with a desired state built
from the profile; a plugin is uninstalled only when its item was removed and it is installed here.
A marketplace removed elsewhere is not removed here: that would uninstall what this device runs from
it.

## What never travels

- **Claude account logins** (`claudeAiOauth`) and the state file's account data. Copying an OAuth
  login between machines is a second login of ours in all but name, and a rotating refresh token used
  from two devices signs both out. The account *list* travels (`claudio:accounts`, without
  credentials); the new device signs in to each with the in-app sign-in.
- **MCP sign-ins that rotate their refresh token**, and any entry the S6 rules would not copy between
  two accounts of one machine: a sign-in once per device.
- **Secret values inside definitions.** `headers` values, and `env` values whose name looks secret
  (`token`, `key`, `secret`, `password`, `auth`, `credential`, `cookie`), in MCP servers and in
  `settings:env`, travel as `{"$withheld": true}`. On apply a withheld field takes this device's own
  value; without one the item is reported `needs-secret` and not written.
- Usage history, transcripts, the CLI's caches and its state file as a whole.

## Switches

Each device has its own switches (`profile.switches`, `profile.setSwitches`), one per row of the
plan's table that travels: `plugins`, `mcpServers`, `userFiles`, `settings` and `claudioSettings`,
all on by default, and **secrets listed one by one**, each off until the person switches it on on
that device. A kind switched off is neither applied on the device nor written from it (`profile.write`
refuses it with `switched-off`). The switches live in the daemon's data directory and never travel:
enrolment asks them, the *Me* page will change them.

**Guards are confirmed per device.** A setting that runs a command or loosens a guard
(`permissions`, `hooks`, `disableAllHooks`, `skipDangerousModePermissionPrompt`, `defaultMode`,
`apiKeyHelper`, `statusLine`, `enableAllProjectMcpServers`, the MCP allow and deny lists,
`additionalDirectories`, … the list is `GUARD_SETTINGS`) is applied only when the person confirmed
that exact op on this device (`profile.confirm {item, op}`); otherwise it is reported
`needs-confirmation`. A file watcher cannot tell an agent's edit from the person's, so a guard an
agent loosened on one device must not spread on its own.

## Last writer wins, per item

- Every operation is signed by the device that wrote it and carries a hybrid logical clock; per item
  and scope the latest `(atMs, counter, device id)` wins, and its device is recorded (`shared.device`).
- Each op names the op the writer had seen (`base`). Two writes on the same base by different devices
  that disagree are concurrent: the loser is kept and shown as the item's `conflict`, not dropped. A
  later write that saw the winner settles it.
- **Platform-specific values** (plan §7.6c: a stdio server's `command` and `args`, a marketplace with
  a local path, `settings:hooks`, `settings:statusLine`) changed on a device while a shared value
  exists become that device's **override** (`scope: 'device'`): the profile holds the shared part and
  each device's own. A removal in a device's scope clears its override.
- A stdio server whose command is not found (an absolute path missing, or a bare name not on the
  `PATH`) is reported `not-installed` with the missing path, not added. A hook whose script (an
  absolute or `~/` path) is missing is left out and reported `hook-missing`; the other hooks apply.

## No ping-pong

A change made in a terminal `claude` outside Claudio is picked up by `ProfileWatcher`, which watches
the default account's `settings.json`, `CLAUDE.md`, `keybindings.json`, `.credentials.json`, the
item directories, `plugins/` and the state file (debounced, 1 s). Three guards keep an applied change
from being read back as a new one:

1. **The ledger.** For each item the applier keeps the hash of the value this device last knew it
   held: what it applied and read back, or what it saw and sent. Only an item whose value moved away
   from that hash is sent, with origin `terminal` and the op it had seen as `base`.
2. **What the CLI normalised.** When the read-back right after an apply differs from what was written
   (the CLI stored it its own way), it is sent once with origin `applied`, and then rests.
3. **The daemon's own guard.** A write equal to the current winner of its scope makes no op
   (`unchanged`), whoever sends it.

A removal is sent only for an item the ledger had as present here, so a server never installed on
this device (its command was missing) is not read as removed. Without a ledger file at start, the
profile wins over a local value that differs; with one, an edit made while Claudio was down is sent.

## The canary

Every kind of write waits for the CLI canary of the version in use, as `runCanary` does for the
accounts ([accounts.md](accounts.md)): plugins, files and settings need `s2`, MCP servers `s1` and
`s3c`, sign-ins `s6`. A `fail` stops that kind (`canary-failed`, with the check), and a missing result
or a check that did not pass stops it too (`canary-pending`); the report says so and nothing throws.
Claudio's own documents and the vault's secrets touch no CLI file and need none.

## Sealed and signed

- **The profile key** is BLAKE3's `derive_key` of the person key, so every device holding the person
  key derives the same one. A device enrolled without it receives it from another device over their
  admitted session, and only takes it if it opens the values it already holds. Like the device and
  person keys it never touches the disk: it is in `identity.keys` and `identity.load`, and the
  service keeps it in the sealed vault entry `claudio-mesh`.
- **Every value is sealed** with XChaCha20-Poly1305 under the profile key, with the author, item and
  scope as associated data, so a value cannot be moved to another item. `profile.json` in the
  daemon's data directory holds only sealed ops, the switches and the clock; a test scans the data
  directories for the values and the key.
- **Signed by the writing device**, over the canonical postcard encoding with its own domain
  (`claudio-mesh/profile-op`). An op whose author is not a device of the person's list, whose
  signature fails, or whose value does not open, is refused.
- **Only between the person's devices**, over the device connection that admission already limits to
  certificates of the same person; the profile frames are sent only after the hello is admitted.
- **A revoked device's ops** are kept and left out of the projection, so every device shows the same
  profile whatever order the revocation and the op arrived in. A revoked device still holds the
  profile key, as it still holds the person key if it had it (the limit of [revocation](mesh-daemon.md#revocation)).

## The core API

`packages/core/src/mesh/profile.ts` re-exports four files:

| File | What it holds |
| --- | --- |
| `profile-items.ts` | item keys, the switch of each kind, value hashing (`valueHash`), withheld secrets (`withholdServer`, `withholdEnv`, `restoreWithheld`), `GUARD_SETTINGS`, `holdsPath` |
| `profile-collect.ts` | `collectProfile(sources)`: the default account's items; `ClaudioDocuments` and `ProfileSecrets`, the interfaces the wiring supplies; `CLAUDIO_DOCUMENTS` |
| `profile-apply.ts` | `applyProfile(profile, opts)` → a result per item (`applied`, `unchanged`, `switched-off`, `not-installed`, `hook-missing`, `needs-confirmation`, `needs-secret`, `canary-failed`, `canary-pending`, `refused`, `failed`) with a detail; `cliExec` (closed stdin, a timeout, no credential in the environment); `ProfileLedger`; `fileTarget`, which confines a received file to the user files the CLI reads |
| `profile-watch.ts` | `ProfileWatcher`: `start`, `close`, `publish` (local changes to the daemon) and `apply` (the profile to the account, then what the CLI normalised back) |

`MeshService` gains `profile()`, `writeProfile(writes)`, `profileSwitches()`,
`setProfileSwitches(patch)` and `confirmProfile(item, op)`. The wiring calls `watcher.apply()` on a
`profile.changed` event and after enrolment, and `watcher.start()` once the mesh runs.

## Tests and measurements

- `crates/claudio-mesh/src/profile.rs`: 9 unit tests (the key and sealing, tampered and foreign ops,
  last writer wins and convergence in any order with the loser shown, overrides, switches, the
  no-echo guard, revoked authors, a key handed over, the catch-up).
- `crates/claudio-mesh/tests/profile.rs`: 4 tests with real daemons on loopback, relays off: the
  profile reaching the other device with nothing in either data directory holding a value or the key,
  writes made apart converging with the loser shown on both, switches, overrides and confirmations per
  device, and a device not enrolled.
- `packages/core/test/mesh-profile.test.ts` and `mesh-profile-watch.test.ts`: collect and apply per
  kind against a fake `claude` and temp config dirs, switches, secrets off, guards, a missing hook
  script and stdio command, path traversal refused, the canary per kind, the watcher and no ping-pong.
- `packages/core/test/mesh-profile-daemon.test.ts`: two real daemons under `MeshService`, a terminal
  change on A applied to B's account and never sent back, and B's change back to A. Skipped in CI
  unless `CLAUDIO_MESH_BIN` is set, like `mesh-daemon.test.ts`.

Measured on PC-Yeyo on 2026-12-17 (debug build, loopback): a write reaching the other device's
`profile.changed` in 3 ms (27 ms with the other tests running at once); two devices that both wrote
apart converged 0.28 s after one restarted, the restart included.

## Open questions

1. **macOS sign-ins.** There the CLI keeps credentials in the Keychain, not in `.credentials.json`,
   so sign-ins are neither collected nor written on a Mac.
2. **Does `claude mcp add-json` normalise a definition** (adding `type: "stdio"`, for example)? The
   applier copes either way (the read-back goes back once as `applied`; for a path value that becomes
   the device's override), but which it is has not been checked on the real CLI.
3. **The guard list** comes from the settings keys known today, not from a check of the current CLI's
   settings reference.
4. A marketplace source with a relative path is treated as not on this device; whether the CLI ever
   records one is not known.
5. A hook whose script path uses `$CLAUDE_PROJECT_DIR`, or is neither absolute nor under `~/`, is not
   checked for existence.
6. A plugin switched off elsewhere and not installed here is not installed, following the plugin
   reconciler's rule of installing only enabled plugins.

## Not done yet

- Wiring into `Core` (the watcher's start and stop, `apply` on `profile.changed`, the
  `ClaudioDocuments` and `ProfileSecrets` implementations), the routes and the *Me* page with the
  enrolment questions.
- **Three-way merge of text files** (§7.6c): text items are last writer wins, and the losing text is
  shown through the `conflict` field.
- Rotating the profile key after a revocation.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-daemon.md]] · [[accounts.md]] ·
[[plans/account-configuration-and-project-rules.md]] · [[cli-surfaces.md]]
