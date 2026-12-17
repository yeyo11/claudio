---
created_at: 2026-12-17T02:30:00Z
updated_at: 2026-12-17T02:30:00Z
tags:
    - report
    - spike
    - mesh
    - git
    - encryption
---
# Spike S2 (local): per-device git refs with age encryption

The local half of spike S2 of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md)
(§7.3, §7.4, §10, §11): one machine, local bare repositories over `file://`, no forge. The GitHub and
GitLab half (a real remote, network latency, a member without push rights, what a forge keeps after a
force push) waits for the owner.

**Prototype:** `~/spikes/claudio-mesh-s2` (outside the repository), one Rust binary. Raw output of
every run is in `~/spikes/claudio-mesh-s2/results/`. **Versions:** rustc 1.100.1, git 2.53.0 (protocol
v2, the default), `age` 0.13.0, `ed25519-dalek` 3.0.0, `flate2` 1.1.11. Run on 2026-12-17 on the
owner's desktop (12 cores), one run at a time.

## What the prototype does

- **Setup.** A bare `origin.git` with 50 commits of code on `main` (16 KiB pack). Three devices
  (`dev-ana`, `dev-bea`, `dev-carl`), each a normal `git clone` of it, each of a different person.
  Four members: ana (owner), bea, carl and **dan**, who reads only and is removed halfway.
- **Ops.** 10,000 operations (90 % `item.set` on 300 items × 4 fields, 10 % `item.comment`), each
  signed with the device's Ed25519 key, carrying a Lamport clock and the membership epoch the writer
  knew. Projection: last-writer-wins per field on (clock, device), comments append-only.
- **Write.** A batch is JSON → deflate → `age` encrypted to every member's key → `git hash-object` →
  `git mktree` (one entry, `batch`) → `git commit-tree` with the previous batch as parent → `git
  update-ref refs/claudio/v1/<project>/<device>`. The commit message carries in clear the device,
  sequence range, epoch and recipient count; nothing about items.
- **Push.** `git push <url> refs/claudio/v1/<p>/<dev>:refs/claudio/v1/<p>/<dev>`: one writer per ref,
  so always a fast-forward. No remote is configured in the clone; URL and refspec are explicit.
- **Fetch.** `git fetch --no-tags --no-write-fetch-head <url>
  +refs/claudio/v1/<p>/*:refs/claudio-remote/v1/<p>/*`, then `rev-list old..new` per moved ref,
  decrypt, inflate, verify each signature, apply. Rounds: each device writes one batch and pushes,
  then each device fetches.
- **Removal.** At op 5,000 ana's device appends `member.remove dan` to its next batch and seals that
  batch and every later one to ana, bea and carl only. bea's and carl's devices drop dan when they
  apply that op.
- **Compaction.** Each device writes one **root** commit (`snapshot`) holding only its own ops that
  can still win (the newest own op per item and field) plus every append-only op, each with its
  original signature, sealed to the current members, and force-pushes its own ref. A reader that
  finds its old tip is no longer an ancestor reads the ref again from the new root; applying ops is
  idempotent, so nothing is reset.
- The binary isolates itself from the owner's git config (`GIT_CONFIG_GLOBAL=/dev/null`,
  `GIT_CONFIG_NOSYSTEM=1`), so no global hook or commit signing runs.

## Results

### Sync, 3 devices, 10,000 ops (X25519 recipients)

Batch size is the knob. Times are per call; "write" is everything from serialising to `update-ref`.

| Batch (ops) | Batches | Wall | write median / p95 | push median / p95 | fetch with changes median / p95 | read after fetch median / p95 | fetch, nothing changed median |
|---|---|---|---|---|---|---|---|
| 5 | 2,000 | 153.6 s | 8.6 / 14.4 ms | 19.6 / 33.1 ms | 20.9 / 34.8 ms | 19.4 / 32.9 ms | 10.6 ms |
| 25 | 400 | 26.9 s | 7.5 / 10.5 ms | 16.7 / 23.0 ms | 17.7 / 24.7 ms | 18.5 / 26.8 ms | 8.4 ms |
| 100 | 100 | 8.7 s | 8.3 / 13.4 ms | 17.1 / 26.9 ms | 17.7 / 26.7 ms | 25.7 / 38.5 ms | 8.1 ms |

A push and a fetch cost ~17–21 ms each on loopback **whatever the batch holds** (5 or 100 ops); the
cost is per git process, not per byte. All three devices converged to the same projection hash in
every run, 10,001 ops seen each (10,000 + the removal), 0 rejected.

### Sizes

| Batch | Plain JSON | Deflated | Sealed (age) | age overhead per batch | Remote before `git gc` (loose) | Remote after `git gc` (pack) |
|---|---|---|---|---|---|---|
| 5 | 2,838 KiB | 1,289 KiB | 2,343 KiB | 539 B | 24,000 KiB | 2,994 KiB |
| 25 | 2,836 KiB | 1,074 KiB | 1,285 KiB | 539 B | 4,800 KiB | 1,431 KiB |
| 100 | 2,836 KiB | 1,015 KiB | 1,069 KiB | 547 B | 2,000 KiB | 1,117 KiB |
| 25, **pq** | 2,836 KiB | 1,074 KiB | 3,283 KiB | 5,655 B | 7,208 KiB | 3,140 KiB |

(The remote's pack includes the 16 KiB of code.) Every push under 100 objects is unpacked **loose**
on the remote (`receive.unpackLimit`), 3 objects per batch, so the bare repo grows 8× before its next
gc at batch 5. Ciphertext does not delta-compress, so git's pack does little beyond what deflate did
before sealing: the pack is 0.96–1.28× the sealed bytes.

- **Ref count:** 3 on the remote (one per device of the project), unchanged by 10,000 ops and by
  compaction. `git gc` keeps all three (moved into `packed-refs`) and everything they reach.

### What a plain clone and a plain fetch see

- `git clone <url>`: **0** `refs/claudio/*` refs, 3 refs in all (`main`, `origin/main`,
  `origin/HEAD`), 132 KiB `.git`, 13–22 ms. The op log never reaches a code clone.
- `git fetch origin` in that clone, nothing new: 8–9 ms, 23 packet lines / 410 B from the server;
  still 0 claudio refs afterwards.
- `git clone --mirror` **does** take the 3 claudio refs (and their objects): backups, mirrors and
  anything that clones with `--mirror` carry the encrypted log.
- Ref sprawl: with **30,000** extra refs of 10,000 other projects on the remote, a one-project
  claudio fetch with nothing new took 9.4 ms (packed refs) / 12.2 ms (loose), and a plain `git fetch`
  8.9 / 7.9 ms, both still 21–23 packet lines: protocol v2's `ref-prefix` keeps other refs out of the
  answer. A client forced to **protocol v0** gets the full advertisement: 30,007 lines / 2,220,545 B
  and 133 ms (packed) / 420 ms (loose) per no-op fetch; with 3,000 extra refs, 222,545 B and 20 / 48 ms.

### Joining device (bea's second device, a fresh clone and a first claudio fetch)

| Batch | Before compaction: fetch / replay of 10,001 ops | git process spawns | age open | inflate+JSON | verify+apply | After compaction: fetch / replay |
|---|---|---|---|---|---|---|
| 5 | 101 ms / 10,810 ms | 9,250 ms | 696 ms | 88 ms | 770 ms | 37 ms / 307 ms (4,242 ops) |
| 25 | 33 ms / 2,003 ms | 1,311 ms | 95 ms | 33 ms | 561 ms | 26 ms / 252 ms (4,264 ops) |
| 25, pq | 80 ms / 2,424 ms | 1,527 ms | 206 ms | 39 ms | 649 ms | 32 ms / 235 ms (4,264 ops) |
| 100 | 26 ms / 960 ms | 363 ms | 25 ms | 27 ms | 542 ms | 44 ms / 263 ms (4,264 ops) |

The replay spawns `ls-tree` and `cat-file` once per batch; those spawns are 38–86 % of the replay.
Ed25519 verification of 10,001 ops is ~0.55 s.

### Compaction

- 10,000 ops → **4,242–4,264** kept (per device ~3,330 → ~1,420), projection hash **unchanged** on all
  three devices and on a device that joined after compaction.
- Write + force push of a snapshot: 23–44 ms + 23–61 ms per device (medians; the high ends are the
  batch-5 run). The others' fetch of the
  force-pushed refs: 35–82 ms; re-reading the snapshot: 165–203 ms.
- Remote after compaction and `git gc --prune=now`: **434–449 KiB** pack (from 1,117–3,140 KiB),
  every old batch commit gone (0/49, 0/199, 0/998 left). Before the gc all of them were still in the
  remote's object store: compaction alone frees nothing.
- A device's own clone after its own `git gc --prune=now`: the same, 0 old commits left (`update-ref`
  outside `refs/heads` writes no reflog).

### Re-keying after removing dan

| Batch | Written before the removal, dan opens | Written after, dan opens | of which ana / bea / carl |
|---|---|---|---|
| 5 | 1,002 / 1,002 | 2 / 998 | 0 / 1 / 1 |
| 25 | 201 / 201 | 2 / 199 | 0 / 1 / 1 |
| 100 | 51 / 51 | 2 / 49 | 0 / 1 / 1 |

The owner's device stops sealing to dan at once. Every other writer seals **one more batch** to dan:
the one it writes before it has fetched the removal. A fresh fetch by dan after compaction and gc
opens **0 / 3** snapshots; what dan fetched before stays dan's, as §7.4 says.

## What was proved

- Per-device refs under `refs/claudio/v1/<project>/<device>` with one writer each work through the
  plain git CLI: every push is a fast-forward, 3 devices × 10,000 ops converge, and the ref count
  stays at one per device.
- A plain `git clone` and `git fetch` never see the refs; a no-op claudio fetch costs ~8–11 ms on
  loopback and stays flat up to 30,000 foreign refs under protocol v2.
- `age` with several recipients and re-keying from the removal on works; compaction into a signed
  snapshot preserves the projection exactly and, after a remote gc, takes the removed member's access
  to the history on the remote away.

## What failed or surprised

- **X25519 is deprecated in `age` 0.13.0** (released 2026-12-01): `x25519::Identity::generate` and
  X25519 encryption sit behind the `legacy` feature, "default-enabled in this release, but expect these
  to be disabled by default in a future release". The post-quantum recipient (`age::pq`,
  `mlkem768x25519`) works the same way in the prototype but costs **~1.3 KiB per recipient per batch**
  (5,655 B for 4 recipients against 539 B): 2.6× the sealed bytes at batch 25. `age` also refuses to
  mix recipient types in one file, so a project cannot move members to pq one by one.
- **The removal leaks one batch per other writer.** Re-keying happens when each writer learns of the
  removal, not when the owner makes it.
- **The remote keeps everything until it runs gc**, and compaction's force push only makes the old
  chain unreachable. On a local bare repo gc is ours to run; on a forge it is not (to check in the
  remote half).
- **Small batches are expensive.** At 5 ops a batch the 10,000 ops took 154 s and the remote grew to
  24 MB of loose objects before gc; the per-call cost is the git process, so a batch of 100 costs what
  a batch of 5 costs.
- Not measured here: network latency, a forge's limits on force-pushing or on custom refs, a member
  without push rights, and the auto-gc that `receive.autogc` would start past 6,700 loose objects
  (no run reached it).

## What the plan should change

1. **§7.4: name the age recipient type.** Either the pq recipient (`mlkem768x25519`) from the start,
   accepting ~1.3 KiB per member per batch, or X25519 with a dated decision on the `legacy` feature.
   A project's members must all be on the same type, so switching later is a re-key of the whole
   project. Check whether SOPS's tooling reads pq recipients before keeping the "readable with SOPS"
   claim (not checked here).
2. **§7.3: the daemon batches and debounces pushes** (for example: at most one push per project
   every few seconds, or every N ops), since live sync is iroh's job; per-op pushes are ruled out by the
   numbers.
3. **§7.1: read the log without a process per batch**: a long-lived `git cat-file --batch` or a git
   library in the daemon (gitoxide). Spawns were 38–86 % of a joining device's replay.
4. **§7.3: compaction is designed as measured here**: a per-device root commit of the own ops that can
   still win plus the append-only ones, original signatures kept, force-pushed to the device's own ref;
   readers detect a non-ancestor tip and re-read. Write it in the plan, with the rule that compaction
   follows every member removal.
5. **§11, concurrent revocation: add the encryption side.** Each other writer seals one batch to the
   removed member before it learns of the removal. Either accept it and say so, or make a writer fetch
   the owner's ref before sealing (one more ~9 ms no-op fetch per batch).
6. **§7.4: say what stays readable after a removal on a forge.** The removed member keeps what they
   fetched, and the forge may keep the unreachable old batches until its own gc. The remote half of S2
   should measure that on GitHub and GitLab.
7. **§7.4: list what is in clear**: the ref name (project and device ids), commit times, sequence
   ranges, epoch and recipient count tell a reader of a public repository how much each device writes
   and when. Use opaque ids in the ref path and move the sequence range inside the ciphertext if that
   matters.
8. **§7.3: say that `git clone --mirror` copies the refs.** The content stays opaque, but a mirror or a
   backup of the repository carries the log.
9. Use an explicit URL and refspec with `--no-write-fetch-head`, and never add a `remote.*.fetch`
   refspec to the person's clone, so their own `git fetch` stays as it was.

## Related

[[plans/people-projects-mesh.md]]
