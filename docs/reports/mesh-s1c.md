---
created_at: 2026-12-17T06:15:00Z
updated_at: 2026-12-17T06:15:00Z
tags:
    - report
    - spike
    - mesh
    - accounts
    - plugins
    - mcp
---
# Spike S1c: my configuration follows me, across PC-Yeyo and PC-Rati

Spike S1c of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md) (§7.6, §7.6b, §10,
§12 answer 4): the person's profile was built from PC-Yeyo's default Claude account, read only, and
applied on PC-Rati into a scratch config dir with the mechanisms Claudio's reconcilers use. A second
scratch dir on PC-Yeyo then stood in for PC-Yeyo's default account, so that changes made with `claude`
in a terminal on either side, and a conflicting edit on both, could travel both ways. Run on
2026-12-17 over the LAN only (192.168.0.30 and 192.168.0.28).

**Every number below was measured.** Each figure comes from one run unless a range is given.
PC-Yeyo has 12 cores and PC-Rati 16; other agents were working on PC-Yeyo during the run.

## Setup

- **Code**: `~/spikes/claudio-mesh-s1c` on both PCs, outside the repository.
  `claudio-mesh-spike-s1c.py` (547 lines of Python, `cryptography` 46.0.5 for Ed25519) builds,
  signs, verifies, merges and applies the profile. `claudio-mesh-spike-round.sh` runs one sync round.
  `claudio-mesh-spike-mcp.py` is a loopback MCP server for the sign-in case, and `forge.py` makes the
  bad batches. Raw results are in `runs/` (`rounds.jsonl` and one JSON per step).
- **CLI**: Claude Code 2.1.334 on PC-Yeyo and 2.1.327 on PC-Rati. Python 3.14.4 on both.
- **Transport: rsync over the LAN, not iroh.** `~/spikes/claudio-mesh-s1-lan` appeared during this
  run, but only as an unbuilt copy of the local S1 prototype, and it has no channel for a document.
  The profile and every later batch are files carrying their own signatures, so the transport only
  moves bytes. Each push or pull is an `rsync` over ssh started from PC-Yeyo.
- **Where things were written.** PC-Yeyo's `~/.claude` and `~/.claude.json` were only read: the
  mtimes and sizes of `settings.json`, `installed_plugins.json` and `CLAUDE.md` were the same before
  and after. On PC-Rati the profile went to `~/spikes/claudio-mesh-s1c/target-config`, used as
  `CLAUDE_CONFIG_DIR`. PC-Rati's `~/.claude` and its Claudio account dirs were not written to.
- **Network rules held.** A `systemd-run --user --on-active=2h` stop for `claudio-mesh-spike` was
  scheduled on both PCs before anything started. The only listener was the test MCP server, on
  `127.0.0.1:47319` on PC-Rati. It ran as the user unit `s1c-mcp` under `timeout 2h` and was stopped
  at the end, along with both timers. The prototypes sent nothing to the internet. The vendor's CLI
  did: `claude plugin marketplace add` cloned the marketplaces from GitHub, which is the reconciler's
  own mechanism.

## What was built

**Identity.** A person key on PC-Yeyo. Each device makes its own Ed25519 key, and the person key signs
the device's certificate (`{person, device, name, issued_ms}`). PC-Rati generated its key there and
sent only the public half; PC-Yeyo signed the certificate and copied it back. This is enrolment in the
shape of §3.2. Three devices were used: `pc-yeyo` (the real config, used only as a source),
`pc-yeyo-scratch` and `pc-rati`.

**The profile is a set of items, one register each.** Each register is last-writer-wins on a hybrid
logical clock, with ties broken by device id:

| Item | Read from | Applied with |
| --- | --- | --- |
| `plugin/<id>`, or `plugin/dir:<repository key>` for the CLI's directory | `plugins/installed_plugins.json` (user scope) and `enabledPlugins` | The plugin reconciler's plan (`packages/accounts/src/plugins.ts`), with the same commands: `claude plugin marketplace add <source>`, `marketplace update anthropic-plugin-directory`, `plugin list --available --json` to find this device's id for a directory plugin, then `plugin install <id> --scope user`. What was installed is recorded in `.claudio-plugins.json`. |
| `marketplace/<name>` | `extraKnownMarketplaces` and `known_marketplaces.json` | `settings.extraKnownMarketplaces`, plus `marketplace add` when a plugin needs the marketplace |
| `settings/<key>` | `settings.json`, per top-level key | Merged per key. Login and credential helper keys stay per device. `env` names that look like secrets are withheld. |
| `mcp/<name>` | `mcpServers` of the state file (user scope) | `claude mcp add-json -s user` (with `remove` first for a change) |
| `file/<path>` | `CLAUDE.md`, `keybindings.json`, `agents/`, `commands/`, `rules/`, `output-styles/`, and the person's own `skills/`. Left out: the CLI's `skills/synced` (claude.ai skills) and dot dirs such as `.trash`. | Written as the files the CLI reads |
| `signin/<key>` (opt-in) | Only `mcpOAuth` entries of `.credentials.json` that have an access token and no refresh token | The S6 reconciler's rule: only the `mcpOAuth` value is replaced, through a 0600 temp file and a rename, and that server's line is dropped from `mcp-needs-auth-cache.json` |

**No echo.** Changes are found by a scan of the config dir. A real daemon would watch the files; this
spike scans after each edit and at the start of every apply. For each item, the node keeps the hash of
the value it last saw in the config dir. The scan emits an operation only when the current value
differs from that hash. After applying a winner, the node reads the dir back and records what is now
there. So its own writes, including the way the CLI normalises a definition (`add-json` adds `type`
and drops empty fields), are never read back as a new change. An apply starts with a scan, so a remote
winner never overwrites a local edit that no operation has recorded yet.

**Signed batches.** A batch is `{doc: {device, ops[]}, sig, cert}`, signed over canonical JSON. The
receiver checks four things: the certificate is signed by the person it trusts, the batch is signed by
that certificate's device, sequence numbers have no gap, and a sequence it has already seen is
skipped. Every round re-sends every batch, so "applied once" rests on that last check, not on the
transport.

## Results

### Enrolment: PC-Yeyo's profile applied on PC-Rati

**The profile has 39 items: 92,398 B as signed JSON, 31,411 B with `gzip -9`.**

| Part | Items | Bytes |
| --- | --- | --- |
| Files (`CLAUDE.md`, one agent, two user skills: 10 files) | 10 | 81,945 |
| Settings keys | 7 | 4,286 |
| Plugins | 13 | 2,663 |
| Marketplaces | 4 | 834 |
| User MCP servers | 5 | 1,195 |
| Signature and certificate | | 496 |

The batch contains no `accessToken`, `refreshToken`, `claudeAiOauth` or `Bearer` string (`grep -c`
returned 0). The one secret in a server definition, an `Authorization` header, went out as
`{"$withheld": <hash prefix>}`.

**Time.** Building the profile from the real config took 177 ms inside the script (0.28 s wall, 35.9
MiB peak RSS). Moving it with rsync took 0.35 s. The apply on PC-Rati, into an empty config dir, took
47.9 s wall (375 MiB peak RSS, the CLI's included):

| Step | Time |
| --- | --- |
| Verify the signature and merge 39 ops | 3.0 ms |
| Files, settings and 3 `mcp add-json` (323–368 ms each) | 1.03 s |
| Plugins: 16 CLI commands | 46.8 s |
| of which `marketplace add` for 3 GitHub marketplaces (one failed fast) | 10.5 s, 5.4 s, 4.0 s |
| of which 9 `plugin install` | 0.8 – 4.0 s each |

The applied config dir takes 51.9 MB on disk, nearly all of it the marketplace clones and plugin
caches.

**Outcome on PC-Rati.** Re-reading the dir afterwards gave the same 39 registers on both devices
(hash `3c0951360c7cfa99`). A scan right after the apply emitted 0 operations. `claude plugin list`
in the scratch dir showed 9 plugins, all enabled:

- **Installed**: every plugin the default had enabled, except one.
- **Version newer than the default's**: `sluice@sluice` 0.12.2 (the default runs 0.12.1) and
  `warp@claude-code-warp` 2.4.0 (2.2.0). The reconciler only ever brings a device up, so this counts
  as no drift.
- **Same plugin, another id**: the directory's `code-review` installed on PC-Rati as
  `code-review-anthropics@anthropic-plugin-directory`. It was matched through its repository key, as
  the reconciler does. A profile keyed by plugin id would have reinstalled it, or uninstalled it on
  the next device.
- **Not installed, and said so**: `base@yeyo11`. Its marketplace is a `directory` source,
  `/home/yeyo/Escritorio/agents`, which exists only on PC-Yeyo. The CLI answered "✘ Path does not
  exist" (391 ms). `infra@yeyo11`, `brand@yeyo11` and `stripe@…` are disabled on the default, so they
  were written as `false` in `enabledPlugins` and not installed.
- **MCP servers**: 3 of the 5 user servers were applied. One was held as `needs-secret` (the header
  above). One was held as `not-installed` (next section).

### A stdio MCP server whose command is missing on PC-Rati

PC-Yeyo's `stitch` server runs `/home/yeyo/.nvm/versions/node/v22.21.1/bin/node`. PC-Rati has Node
22.24.0 under nvm, so that path does not exist there, and neither does the script path in its `args`.
The applier checks the command before writing (`os.access` for an absolute path, `which` otherwise),
holds the server back and reports `not-installed:<command>`. The register keeps it, and every pass
tries it again.

Written as-is into another scratch dir on PC-Rati, the CLI shows the server as broken, with an error
the person cannot act on:

```
stitch:
  Status: ✘ Failed to connect
  Issue: ENOENT: no such file or directory, posix_spawn '/home/yeyo/.nvm/versions/node/v22.21.1/bin/node'
```

`claude mcp list` prints the same line for it. Checking only the command is not enough: here the
`args` also name a path that only exists on PC-Yeyo. A third case is the npx servers. They count as
installed only because the apply ran in a zsh login shell, where nvm's `npx` is on `PATH`. A daemon
started without that `PATH` would find no `npx`.

### A change made with `claude` in a terminal reaches the other side once

| Run | Change | Round 1 | Rounds after |
| --- | --- | --- | --- |
| PC-Yeyo → PC-Rati | `claude mcp add -s user s1c-terminal -- cat /dev/null` in the scratch dir | PC-Yeyo emitted 1 op; PC-Rati applied 1 (`add-json`) and emitted 0 | 4 rounds: 0 ops either way |
| PC-Rati → PC-Yeyo | `claude mcp add -s user s1c-from-rati …` in `target-config` | PC-Rati emitted 1; PC-Yeyo applied 1 and emitted 0 | 2 rounds: 0 ops |

After every round the two register hashes were equal. Over the whole run, `pc-yeyo-scratch` emitted 5
operations for 5 changes, and `pc-rati` emitted 3 for 3. Each operation was applied once on the other
side, although every round re-sent every batch.

**Round time, rsync transport** (rounds timed with the monotonic clock; see the clock note below):

| Step | Time |
| --- | --- |
| Whole round, nothing to apply | 1.48 – 1.67 s |
| Whole round, one op to apply | 1.49 – 2.41 s |
| Each push or pull | 260 – 300 ms, mostly the ssh connection |
| Scan of the scratch dir | 100 – 150 ms (2–8 ms inside the script; the rest is Python's start-up) |
| Apply of one changed MCP server | 337 ms `add-json`, or 865 ms `remove` plus `add-json` |

An apply with nothing to do still took about 340 ms on PC-Rati, because the spike retried
`marketplace add` for the missing directory marketplace on every pass. The real reconciler remembers
what it tried (`settled`) and would not.

### A conflicting edit on both sides

While apart, each side changed two items, and a scan ran right after each edit:

1. PC-Rati appended a line to `CLAUDE.md`.
2. PC-Yeyo re-added `s1c-terminal` with other arguments.
3. PC-Rati re-added `s1c-terminal` with arguments of its own.
4. PC-Yeyo appended a different line to `CLAUDE.md`.

Then one round ran. Each side applied 2 ops, kept 1 and dropped 1. The register hashes matched
(`d383f39a927f1648`), and 2 further rounds moved nothing. The later edit won each item: `s1c-terminal`
is PC-Rati's on both (checked with `claude mcp get`), and `CLAUDE.md` is PC-Yeyo's on both. The value
each side lost is in its `history.jsonl`, whole, with the device that overwrote it.

The price of last-writer-wins on a whole file is visible here: **PC-Rati's line in `CLAUDE.md` is gone
from both devices**, and only that history holds it.

### One non-rotating MCP sign-in

**There was none to copy in PC-Yeyo's default account.** Its `mcpOAuth` has 14 entries. 12 hold no
access token, and the 2 that do also hold a refresh token, so the copy rule leaves them alone.
Claudio's `account-sign-ins.json` knows no server as `stable`, and one as `rotating`. Only `mcpOAuth`
was parsed from that file, and only the field names and the presence of tokens were printed.
`claudeAiOauth` was not read.

So the path was tested with a synthetic sign-in instead:

1. A test MCP server ran on PC-Rati's loopback. It accepts one bearer token, which it knows only by its
   sha256.
2. Its definition (`s1c-signin`, `http://127.0.0.1:47319/mcp`) travelled first, on its own. PC-Rati's
   CLI then tried OAuth discovery and client registration and failed: "✘ Failed to connect … Dynamic
   Client Registration rejected (HTTP 401)".
3. A random token was written into the PC-Yeyo scratch dir's `.credentials.json`, under the key of the
   formula in `packages/accounts/src/mcp-oauth-key.ts` (`s1c-signin|ef16ca765e868a01`), with an
   expiry and no refresh token.
4. One round carried it (`signin` was turned on for both devices).
5. On PC-Rati, `claude mcp get s1c-signin` answered **"✔ Connected"**. The server logged `initialize`,
   `notifications/initialized` and `tools/list`, each with the expected bearer.
6. The CLI did not rewrite the copied file (same mtime afterwards), and two more rounds emitted 0 ops.

This shows that the key formula, read in 2.1.325, holds on 2.1.327, and that PC-Rati's CLI uses a
sign-in copied from another device without signing in there.

### Refusals

Two bad batches were handed to `pc-yeyo-scratch`: a real PC-Rati batch with one value changed, and a
well-formed batch from a device certified by another person key, carrying an MCP server that runs
`sh`. Both were refused, with "batch signature does not verify" and "certificate not signed by this
person". Nothing was stored.

### Clocks

- **Offset between the PCs.** PC-Rati read about +130 ms against PC-Yeyo (127, 129 and 144 ms). That
  was measured through `rati sh`, whose round trip was 268–302 ms, so the error is about as large as
  the offset.
- **PC-Yeyo's own clock jumped.** `/usr/bin/date` run as a fresh process read up to 888 ms *ahead* of
  the Python process that started it, in 23 of 200 reads. Once it was pinned to CPU 0, and a minute
  later it no longer happened. The clocksource is `tsc` on both machines. The first five rounds,
  timed with `date`, show negative steps, and their times are not used above.
- **What this means for the profile.** The hybrid clock never goes backwards, so the registers stayed
  correct. But "the later edit wins" between two devices can only be trusted to about a second. Two
  edits closer together than that can be ordered against real time.

## What was proved

- PC-Yeyo's profile could be built from the default account's own files with nothing written there.
  It is small: 92 KB signed, 31 KB gzipped, mostly the person's own files.
- The reconcilers' mechanisms work across machines, unchanged, with a register set standing in for the
  default dir:
  - the plugin plan and its commands;
  - matching directory plugins by repository key (a different id on PC-Rati);
  - `mcp add-json -s user`;
  - per-key settings;
  - the S6 sign-in copy, accepted by another machine's CLI at a different CLI version.
- Per-item last-writer-wins with a read-back record gives "once and only once": 8 terminal changes,
  8 operations, 8 applies, and quiet rounds after each.
- Concurrent edits converged on the same register hash, and each losing value was kept.
- A tampered batch, and a batch from someone else's device, were refused before anything was applied.
- Enrolling a device is dominated by the vendor's plugin installs: 46.8 s of 47.9 s, mostly clones
  from GitHub. Everything Claudio itself does took about 1 s.

## What failed or is weak

- **No iroh.** The S1-LAN prototype was not ready for this run, so the profile moved over rsync. Its
  signatures make the transport interchangeable, but the latency of a live push over iroh was not
  measured.
- **Device-specific values are common, not an edge case.** In a profile of 39 items, 3 did not apply
  as they were:
  - a marketplace that is a local directory;
  - a stdio command with an nvm-versioned path, plus path-bearing `args`;
  - `npx` servers that depend on the daemon's `PATH`.
- **Whole-file last-writer-wins loses text.** `CLAUDE.md` lost a line in the conflict case.
- **No real sign-in qualified for copying** in the owner's default account. The case only ran with a
  synthetic token.
- **The no-echo record has a window.** A terminal edit that lands between the applier's write and its
  read-back would be recorded as Claudio's own write and never sent. The window lasts as long as one
  CLI command (0.3–0.9 s per MCP change here). It did not happen in the run; it follows from the code.
- **A watcher cannot tell who changed a file.** An agent in a chat that edits `~/.claude/settings.json`
  (an allow rule, a hook, `skipDangerousModePermissionPrompt`) produces the same operation as the
  person in a terminal. The profile then carries it to every device. Hooks run commands, so a synced
  hook is code run on every device.
- **Secrets in server definitions.** The only credential in the owner's user MCP servers is a static
  header inside the definition itself, not in `mcpOAuth`. Withholding it leaves that server unusable
  on the new device until a secret is supplied.
- **PC-Yeyo's wall clock jumped** by up to 0.9 s between processes. This is a property of the machine,
  noted, not changed.

## What the plan should change

1. **§7.6, transport.** The profile is a stream of signed per-item operations (enrolment is the first
   batch), not a document. It travels in the person's own log, as the plan says, and the signature
   stays inside the batch, so the git-refs fallback and iroh carry the same bytes.
2. **§7.6, table: key plugins by what they are.** A directory plugin is keyed by its repository key,
   since its id differs between devices (`code-review` against `code-review-anthropics`). The
   version is not part of the item: the reconciler's "only bring up" rule decides it on each device.
3. **§7.6, "Platform-specific values".** Make per-device values the default treatment for anything
   holding an absolute path:
   - marketplaces with a `directory` or `file` source;
   - stdio `command` and `args`;
   - hook scripts.

   Before applying, check every path in the definition, not only the command, and check commands
   against the `PATH` the daemon will run with, not a login shell's. Show the result as "not on this
   device" with the missing path, which matches the plan's wording. The spike measured why: the CLI
   itself shows `ENOENT … posix_spawn` as a failure.
4. **§7.6, secrets.** User MCP server definitions can hold credentials (`headers`, secret-looking
   `env`). They travel with the value withheld, and the value joins the vault's opt-in secrets ("API
   keys and the vault's secrets" row), per server. Without it the server is listed as "needs its
   secret on this device".
5. **§7.6, "Rules that keep it sane".**
   - **No echo.** Name the mechanism: after each write, keep a per-item hash of what the CLI holds.
     Then re-read the item right after writing it, and if it differs from the intended value, emit an
     operation, which closes the window above.
   - **Text files merge, they do not overwrite.** `CLAUDE.md`, rules, agents and skills get a
     three-way merge against the last common value (the register holds it). Only a conflicting hunk
     falls back to last-writer-wins, with the losing text shown to the person, not only kept in the
     history.
6. **§7.6, permissions and hooks.** `permissions`, `hooks`, `skipDangerousModePermissionPrompt` and any
   setting that loosens a guard do not apply on another device without the person confirming them
   there. The alternative is to keep them per device by default. This is the §7.2 "Done by a person"
   rule applied to configuration: a watcher cannot tell an agent's edit from the person's.
7. **§7.6, sign-ins.** Keep the rows as written; the spike confirms the copy works across machines.
   Add that on the owner's machine no current sign-in qualifies (all hold refresh tokens), so in
   practice the row is about long-lived tokens. Most MCP sign-ins will be one sign-in per device,
   which enrolment should list.
8. **§7.6, enrolment.** Expect about 50 s per new device for the owner's 9 plugins, nearly all of it
   the vendor's clones. Show progress per plugin, and apply files, settings and MCP servers first:
   about 1 s, and usable before the plugins finish.
9. **§7.6b and §7.2, clocks.** Say that last-writer-wins between devices is only as good as their
   clocks. PC-Yeyo showed sub-second jumps. When two edits of one item from different devices fall
   within a couple of seconds of each other, treat them as a conflict to show the person, not a
   silent win.
10. **§10, S1c.** Mark it done over rsync. The iroh leg of the profile (push latency, catch-up after
    being offline) goes with S1b, which carries the same signed batches.

## Not covered here

- iroh as the transport.
- Encrypting the profile to the person's devices (age, §7.4). The batches were 0600 files moved over
  ssh.
- A file watcher (scans were explicit).
- The `runCanary` gate per CLI version before writing.
- Claudio's own settings documents.
- `keybindings.json`, `commands/`, `rules/` and `output-styles/`, which PC-Yeyo's default account does
  not have.
- Applying to a device's shared accounts after its default (the existing reconcilers' job).
- More than two live devices.

## Related

[[plans/people-projects-mesh.md]] · [[reports/mesh-s1-local.md]] · [[reports/mesh-s2-local.md]] ·
[[accounts.md]] · [[plans/account-configuration-and-project-rules.md]] ·
[[reports/account-config-spikes.md]] · [[cli-surfaces.md]]
