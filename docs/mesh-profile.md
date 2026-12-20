---
created_at: 2026-12-17T22:00:00Z
updated_at: 2026-12-20T20:00:00Z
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

Built in three parts, all backend (no screen yet):

- the daemon, `crates/claudio-mesh/src/profile.rs`: the profile as signed, sealed operations,
  synced only between the person's enrolled devices ([mesh-daemon.md](mesh-daemon.md#the-profile));
- the core library, `packages/core/src/mesh/profile*.ts`: collect the default account's state,
  apply a received profile to it, and watch its files;
- the wiring into `Core` and the person's routes `GET /me/profile`, `PUT /me/profile/switches` and
  `POST /me/profile/apply`, with the `mesh.profile` event ([Wiring into Core](#wiring-into-core),
  [Routes and events](#routes-and-events)).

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
| `claudio:<doc>` | the document | `accounts` (rotation rules), `tool-presets`, `guards`, `decisions`, through their stores (`profile-documents.ts`) | the same stores | `claudioSettings` | none |
| `signin:<mcpOAuth key>` | the `mcpOAuth` entry | `.credentials.json`, only what the S6 rules let be copied | `withMcpOAuth`, mode 0600, only over an absent, emptied or older entry | one per item, off | `s6` |
| `secret:<name>` | the entry's variables | the vault: `claude-code` (`ANTHROPIC_API_KEY` only) and `youtrack` | the vault | one per item, off | none |

Plugins use the plugin reconciler's own planner (`planPlugins`, `argsOf`) with a desired state built
from the profile; a plugin is uninstalled only when its item was removed and it is installed here.
A marketplace removed elsewhere is not removed here: that would uninstall what this device runs from
it.

**Claudio's own documents** (`profile-documents.ts`) are read from and written through the store that
owns each, so a received document is checked, chained and announced (`guards.changed`, …) as the
person's edit in Settings would be, and a value the store refuses fails that item with the store's
words. Each is listed only once the person stored something in it:

- `accounts`: the rotation rules of `accounts.json` that name no account (`rotateOnLimit`,
  `threshold`, `hysteresis`, `cooldownSeconds`, `strategy`, `newAccountConfig`). Account ids differ
  between devices, so `preferred`, `order`, `credits` and the rotation policies stay; a rule the
  document no longer holds is reset to its default.
- `tool-presets`: the presets (sorted by id) and the default preset. The shipped list alone, with no
  `tool-presets.json` yet, is not sent.
- `guards`: `guards.json` as stored; `update` takes it, and the keys it no longer holds are reset.
- `decisions`: the decision settings without the key's status (`jev`) and without each point's
  consent and the engine's marks (`demoted`, `promotion`), which are this device's. It is saved through
  the engine (`DecisionEngine.saveSettings`), so this device's promotion gate judges every point the
  document makes active here.
- `app-settings.json` does not travel: its hosts and concurrency are the machine's, and a default
  permission mode loosened on one device must not spread on its own.

**The vault's secrets** travel per entry: `secret:claude-code` carries only `ANTHROPIC_API_KEY`, and
`secret:youtrack` its host and token. Never the mesh's own keys, the paired servers' tokens or
`CLAUDE_CODE_OAUTH_TOKEN` (an account login). A device that signs in to Claude Code with such a token
refuses a received API key (`failed`), since the CLI would pick between the two.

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
- Usage history, the CLI's caches and its state file as a whole.
- **Transcripts, in the profile.** They do reach my other devices, by another path: each device pulls
  the chats of the others through the gateway and keeps them as copies, so a chat of a device that is
  off can be read and continued elsewhere ([chats-across-devices.md](chats-across-devices.md)). The
  profile's log is for small facts with several writers; a transcript has one writer and grows to tens
  of megabytes.

## Switches

Each device has its own switches (`profile.switches`, `profile.setSwitches`), one per row of the
plan's table that travels: `plugins`, `mcpServers`, `userFiles`, `settings` and `claudioSettings`,
all on by default, and **secrets listed one by one**, each off until the person switches it on on
that device. A kind switched off is neither applied on the device nor written from it (`profile.write`
refuses it with `switched-off`). The switches live in the daemon's data directory and never travel:
`PUT /me/profile/switches` changes them, from the *Me* page.

**A new device's first switches** are the approver's choice (decision 1.8 A): step 2 of approving it
on the *Me* page sends `takes` with `POST /devices/enrol/approve`, the daemon hands the five kinds to
the new device in its enrolment answer, and the new device saves them as its switches before its core
starts the profile, so nothing switched off is applied there even once. A kind left out of `takes` is
on; secrets stay off, switched on one by one on the new device. An approval from an older daemon
carries none, and the defaults apply.

**Guards are confirmed per device.** A setting that runs a command or loosens a guard
(`permissions`, `hooks`, `disableAllHooks`, `skipDangerousModePermissionPrompt`, `defaultMode`,
`apiKeyHelper`, `statusLine`, `enableAllProjectMcpServers`, the MCP allow and deny lists,
`additionalDirectories`, … the list is `GUARD_SETTINGS`) is applied only when the person confirmed
that exact op on this device (`profile.confirm {item, op}`, `confirmed` in
`PUT /me/profile/switches`); otherwise it is reported `needs-confirmation`. A file watcher cannot tell an agent's edit from the person's, so a guard an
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
item directories, `plugins/` and the state file (debounced, 1 s). In the core it also watches the
files of Claudio's own documents (`accounts.json`, `tool-presets.json`, `guards.json`,
`decisions.json`), so an edit in Settings is sent as an edit in a terminal is. Three guards keep an
applied change from being read back as a new one:

1. **The ledger.** For each item the applier keeps the hash of the value this device last knew it
   held: what it applied and read back, or what it saw and sent. Only an item whose value moved away
   from that hash is sent, with origin `terminal` and the op it had seen as `base`.
2. **What the CLI normalised.** When the read-back right after an apply differs from what was written
   (the CLI stored it its own way), it is sent once with origin `applied`, and then rests.
3. **The daemon's own guard.** A write equal to the current winner of its scope makes no op
   (`unchanged`), whoever sends it.

A removal is sent only for an item the ledger had as present here, so a server never installed on
this device (its command was missing) is not read as removed. Without a ledger file at start
(`ProfileLedger.persisted` stays false until a file was read), the profile wins over a local value
that differs; with one, an edit made while Claudio was down is sent. The core keeps the ledger in
`mesh-profile-ledger.json` in the data directory: hashes only, never a value.

## The canary

Every kind of write waits for the CLI canary of the version in use, as `runCanary` does for the
accounts ([accounts.md](accounts.md)): plugins, files and settings need `s2`, MCP servers `s1` and
`s3c`, sign-ins `s6`. A `fail` stops that kind (`canary-failed`, with the check), and a missing result
or a check that did not pass stops it too (`canary-pending`); the report says so and nothing throws.
Claudio's own documents and the vault's secrets touch no CLI file and need none. The core reads the
stored result of `CliCanaryWatch` for the CLI version in use; each kind it stops is logged once per
check and version, and `GET /me/profile` lists the kind under `blocked` and each item held back under
`lastApply.notApplied`.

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

`packages/core/src/mesh/profile.ts` re-exports six files:

| File | What it holds |
| --- | --- |
| `profile-items.ts` | item keys, the switch of each kind, value hashing (`valueHash`), withheld secrets (`withholdServer`, `withholdEnv`, `restoreWithheld`), `GUARD_SETTINGS`, `holdsPath` |
| `profile-collect.ts` | `collectProfile(sources)`: the default account's items; `ClaudioDocuments` and `ProfileSecrets`, the interfaces the wiring supplies; `CLAUDIO_DOCUMENTS` |
| `profile-apply.ts` | `applyProfile(profile, opts)` → a result per item (`applied`, `unchanged`, `switched-off`, `not-installed`, `hook-missing`, `needs-confirmation`, `needs-secret`, `canary-failed`, `canary-pending`, `refused`, `failed`) with a detail; `cliExec` (closed stdin, a timeout, no credential in the environment); `ProfileLedger`; `fileTarget`, which confines a received file to the user files the CLI reads |
| `profile-watch.ts` | `ProfileWatcher`: `start`, `close`, `idle`, `publish` (local changes to the daemon) and `apply` (the profile to the account, then what the CLI normalised back); `alsoWatch` adds files, `published` is told what a pass sent |
| `profile-documents.ts` | `claudioDocuments(stores)` and `profileSecrets(vault)`: the `ClaudioDocuments` and `ProfileSecrets` the core supplies; `ACCOUNT_RULES`, `TRAVELLING_SECRETS` |
| `profile-host.ts` | `ProfileHost`: the watcher's lifecycle, the applications, the view the routes serve and the `mesh.profile` events |

`MeshService` gains `profile()`, `writeProfile(writes)`, `profileSwitches()`,
`setProfileSwitches(patch)` and `confirmProfile(item, op)`.

## Wiring into Core

`Core` hands `MeshHost` a `ProfileWiring` (`meshProfileWiring` in `packages/core/src/index.ts`):

- the default account's config dir and state file (`~/.claude.json` for the stock `~/.claude`, as
  `envFor` reads it);
- `cliExec` with the configured `claude`, whose children end with the core;
- the canary's stored result and the rotation the sign-in reconciler learned;
- the four documents through their stores, the vault, and the documents' files to watch.

`MeshHost` runs a `ProfileHost` with it:

- **Start.** On every status of the service: while the daemon runs, this device is `enrolled` and it
  holds the profile key, the host attaches to the service with this device's id, applies the profile
  at once and starts the watcher; otherwise it stops it. An enrolment that completes re-reads the
  identity, so the profile is applied right after it.
- **The key arriving later.** A device enrolled without the person key receives the profile key from
  another device after the enrolment. A `profile.changed` that arrives while the profile does not run
  re-reads the identity, which then starts it.
- **`profile.changed`.** Said on the stream (`mesh.profile`, `changed`, with the items and the device
  they came from), then applied.
- **Stop.** `MeshHost.stop` (in `Core.shutdown`) and a settings change close the watcher and wait for
  a pass under way before the daemon stops.

## Routes and events

The routes are the person's only (class `person`: a chat's token gets `403`), and they never carry a
value ([REST API](rest-api.md#people)):

- `GET /me/profile` serves each item with:
  - its kind, this device's switch and `source`;
  - `from`: the version that applies here, with its op, the device that wrote it and that device's
    name, when, and `origin`;
  - the devices that keep an override, and a `conflict` that lost;
  - `guard` and `confirmed`;
  - `result`: what the last application here did, and why.

  Beside the items it serves this device's `switches`, the `secrets` it could share (item keys of its
  sign-ins and vault secrets) and the kinds the canary `blocked`. It also serves
  `lastApply.notApplied`, which leaves out switched-off items: switching them off was the person's
  choice.
- `PUT /me/profile/switches` takes `plugins`, `mcpServers`, `userFiles`, `settings`,
  `claudioSettings`, `secrets` (one by one) and `confirmed` (a guard's item to the confirmed op, or
  null). The profile is applied first, so the read-back records every item and a kind switched on
  does not send this device's older value over the profile's. A pass then sends what the switches
  let through.
- `POST /me/profile/apply`: applies now and answers the view.
- Errors: `409 mesh-not-enrolled` on a device that is not enrolled, `409 mesh-no-profile-key` before
  it received the key, `503 mesh-unavailable` while the mesh is not running.

`mesh.profile` says the profile `changed` (from another device or this one) or was `applied` here,
with the items written and how many were not applied. Like every `mesh.*` event, it reaches only a
stream opened with an owner credential.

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
- `packages/core/test/mesh-profile-host.test.ts`: `ProfileHost` over a daemon in memory. It applies
  when attached and on `profile.changed` and says so as `mesh.profile`; a failing canary is reported
  in the view, the stream and the log; secrets and guard confirmations switch per device; the view
  carries no value; and it checks the switches a route takes.
- `packages/core/test/mesh-profile-documents.test.ts`: the four documents from one core to another
  through their stores, removals back to the defaults, refusals, and the vault secrets that may travel.
- `apps/api/test/me-profile-daemon.test.ts`: two wrappers over the real daemon
  (`CLAUDIO_MESH_TEST_BIN`, then `CLAUDIO_MESH_BIN`, then the crate's debug build; skipped in CI
  without one). It checks that:
  - a tool preset saved on A is applied on B and not sent back;
  - a CLAUDE.md is held back on B by the canary, and the view reports it;
  - a vault secret travels only once both devices switched it on, and no answer or event carries its
    value.

  `apps/api/test/me.test.ts` covers the routes without a daemon.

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

- The account *list* (names, labels) does not travel yet, only the rotation rules. Neither do the
  rotation policies (they name projects and accounts) nor `providers.json`'s `rotation.onLimit`.
- A received vault secret does not make the provider or tracker detection look again; the next
  detection sees it.
- **Three-way merge of text files** (§7.6c): text items are last writer wins, and the losing text is
  shown through the `conflict` field.
- Rotating the profile key after a revocation.

## Related

[[plans/people-projects-mesh.md]] · [[mesh-daemon.md]] · [[accounts.md]] ·
[[plans/account-configuration-and-project-rules.md]] · [[cli-surfaces.md]] ·
[[chats-across-devices.md]]
