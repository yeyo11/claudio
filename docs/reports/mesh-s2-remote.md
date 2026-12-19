---
created_at: 2026-12-19T09:45:00Z
updated_at: 2026-12-19T09:45:00Z
tags:
    - report
    - spike
    - mesh
    - git
    - encryption
---
# Spike S2 (remote): the daemon's git-refs sync against GitHub and GitLab

The remote half of spike S2 of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md)
(§7.3, §7.4, §10). The local half ([mesh-s2-local.md](mesh-s2-local.md)) ran a prototype against bare
repositories on loopback. This half runs **the daemon's own sync**, `crates/claudio-mesh` as built on
`alpha/people-mesh` at `50143b4fe` ([mesh-projects.md](../mesh-projects.md#git-refs-73)), against two
private scratch repositories that the owner created for it:

- `git@github.com:yeyo11/claudio-mesh-scratch.git`, over SSH and over HTTPS;
- `https://gitlab.com/yeyo11/claudio-mesh-scratch.git`, over HTTPS. The owner's GitLab account has
  no SSH key, so GitLab was reached through `glab auth git-credential`. That helper was set in the
  daemon's environment (`GIT_CONFIG_COUNT`), and no git configuration of the owner's was changed.

Run on 2026-12-19 between 09:57 and 10:31 CET from PC-Yeyo, on the owner's home connection. A
GitHub push measured an uplink of about 4–4.6 MiB/s.

**Every number below was measured.** The prototype scripts and raw JSON are outside the repository,
in `~/spikes/claudio-mesh-remote/` (`bin/s2.py`, `bin/s2extra.py`, `results/s2-*.json`).

## Setup

- **Binary.** `cargo build --profile dist` of the crate, copied to
  `~/spikes/claudio-mesh-remote/bin/claudio-mesh-remote`. The daemons ran from that exact path.
- **Daemons.** Three daemons on this machine, each with its own data directory and person: Jose
  (owner), Ana and Bea. They ran with `--bind 127.0.0.1:4730x --relay off --git-sync-ms off`, and only
  one was up at a time, so no live session carried anything and every op travelled through the refs.
  Each round is one `project.sync` over the JSON-RPC socket, as the core calls it, and each was timed
  around that call.
- **The owner's git.** The daemons ran git with the owner's own configuration, as the product does:
  SSH keys, the `gh` credential helper for `https://github.com`, plus the `glab` helper given in the
  environment.
- **The repositories.** Each started empty. A `main` branch was pushed with 20 small files, a GitHub
  workflow and a `.gitlab-ci.yml` that record every push (`on: push, create, delete`; a GitLab job
  with `rules: when: always`). That push started one run on each host, and that run is the baseline.
- **Runs.** One whole scenario per host and transport:
  - the project created and two members invited, each device joining and syncing in turn, then
    rounds until the three projection hashes matched;
  - 20 rounds with one new op each, and 20 rounds with nothing new;
  - 1,000 ops in one batch (100 `item.create` and 900 `item.set`), pushed by Jose and read by Ana;
  - 1,000 ops in 100 batches of 10, pushed in 100 rounds and read by Bea in one round;
  - the final convergence check.

  Each run made at least 127 pushes of `refs/claudio/v1/*`. `bin/s2.py` was first run against a
  local bare repository, as the baseline.

## Results

### Latency of a round

Medians, with p95 in brackets, in ms. A round is fetch, read, write and push. A no-op round is one
fetch with nothing new.

| Host, transport | Round with new ops | No-op round | `git ls-remote` | First root push |
| --- | --- | --- | --- | --- |
| Local bare repository (baseline) | 43 (47) | 14 (15) | 5 | 63 |
| GitHub, SSH | **4,509 (4,614)** | **2,008 (2,066)** | 1,970 | 4,593 |
| GitHub, HTTPS | **2,605 (2,763)** | **757 (812)** | 757 | 2,284 |
| GitLab, HTTPS | **2,373 (2,616)** | **1,003 (1,097)** | 945 | 2,684 |

- **Connection set-up is the cost, not bytes.** A round with ops makes two git connections, the
  fetch and the push. A round of 10 ops costs what a round of 1 op does: medians of 4,429, 2,326 and
  2,482 ms over 100 rounds. A push of 1,000 ops costs about the same too: 4,982, 2,585 and 2,844 ms.
- **SSH to GitHub costs about 1.6 s per connection from this machine**: `ssh -T git@github.com`
  took 1.57–1.61 s. Over HTTPS, with `gh`'s credential helper, the same no-op round takes 0.76 s.
  Which transport a project uses is the URL the person gave it.
- **Convergence.** Each host took two passes of the three devices (six rounds) for all three to show
  the same projection hash. The first pass re-rooted every ref, because each device learned the
  others' devices; the second moved nothing new. This is the same as on loopback.

### 1,000 ops

| Host | Sealed batch of 1,000 ops | Push round | Reader's round (21 batches, 1,020 ops) | Reader's round (121 batches, 2,020 ops) |
| --- | --- | --- | --- | --- |
| Local | 296 KiB | 74 ms | 114 ms | 312 ms |
| GitHub, SSH | 296 KiB | 4,982 ms | 2,844 ms | 2,700 ms |
| GitHub, HTTPS | 296 KiB | 2,585 ms | 1,524 ms | 1,629 ms |
| GitLab, HTTPS | 296 KiB | 2,844 ms | 1,575 ms | 1,590 ms |

- A ref of 122 commits reads in one fetch and one `cat-file --batch`. On a real host, a reader of
  121 batches waits no longer than a reader of 21.
- **Outside S2's scope, flagged:** `project.append` of those 1,000 ops took 3.4–5.2 s in the daemon
  (two calls, 100 and 900 ops), about 3.5–5 ms per op. That is the store and projection, not git.

### What the hosts accept

| Operation on `refs/claudio/v1/<p>/<d>` and `refs/claudio/placement/<id>/{base,result}` | GitHub | GitLab |
| --- | --- | --- |
| Create, fast-forward, force-push a new root, delete | accepted | accepted |
| Fetch with an explicit refspec | accepted | accepted |
| A blob of 60 MiB | accepted, with the warning `File batch is 60.00 MB; this is larger than GitHub's recommended maximum file size of 50.00 MB` (15.1 s) | accepted (11.7 s) |
| A blob of 101 MiB | **refused**: `File batch is 101.00 MB; this exceeds GitHub's file size limit of 100.00 MB`, `pre-receive hook declined` (22.4 s spent uploading first) | **refused** by the free tier's push limit, `pre-receive hook declined`, with a pointer to `free_push_limit` (18.1 s spent uploading first) |
| Protected branches and tags matching `*`, with push and create set to *No one* | not tested: rulesets and branch protection need GitHub Pro on a private repository (`403 Upgrade to GitHub Pro`) | **no effect on `refs/claudio/*`**: create, fast-forward, force push and delete all went through, while `refs/heads/spike-branch` and `refs/tags/spike-tag` were refused |

GitLab's protections were removed afterwards, which leaves `main` with its default protection.

### Hidden from branches and CI

| Where | GitHub | GitLab |
| --- | --- | --- |
| Branch list (`/branches` API) | `main` only | `main` only |
| Tags | none | none |
| CI | **0 runs** beyond the baseline, after about 265 pushes of claudio refs, 9 placement pushes and deletes, and 2 size pushes | **0 pipelines** beyond the baseline, after about 145 such pushes |
| Activity and events | only `branch_creation refs/heads/main` in `/activity` | only the push of `main` in `/events` |
| A plain `git clone` and `git fetch` | 0 claudio refs | 0 claudio refs |
| `git clone --mirror` | all claudio refs and their objects | all claudio refs and their objects |
| `git ls-remote` | lists them | lists them |
| REST API | `git/matching-refs/claudio` lists them to anyone with read access | — |

GitLab briefly showed a `refs/pipelines/<id>` ref in `ls-remote` after the push of `main`. It is
GitLab's own, and it was gone later.

### Placement refs

Placement refs are what the core's `placement/git.ts` pushes. The same git calls were run three times
per host from two clones: push `base`, fetch it in the other clone, push `result`, fetch it back, and
delete both in one push.

| Step | GitHub, SSH | GitLab, HTTPS |
| --- | --- | --- |
| Push `base` | 2,287–2,341 ms | 1,354–1,741 ms |
| Fetch `base` | 2,121–2,150 ms | 1,239–1,589 ms |
| Push `result` | 2,342–2,380 ms | 1,558–1,612 ms |
| Fetch `result` | 2,100–2,151 ms | 1,309–1,428 ms |
| Delete both | 2,270–2,488 ms | 1,429–1,726 ms |

In every run the fetched `base` was the pushed commit, nothing showed under `refs/heads`, and
nothing was left after the delete.

### What the host keeps

- **A commit that no ref reaches still comes back by id.** This held on both hosts in four cases:
  - Jose's first root, after he force-pushed a new root;
  - a deleted placement `result`;
  - Jose's first root again, after **every** `refs/claudio/*` ref of the repository was deleted.
- A forge does not run gc on our schedule, and it serves an unreachable commit to anyone with read
  access who knows the commit id.

### Opaque on the host

Every commit that the claudio refs reach was read back from a `--mirror` clone, the way anyone with
read access can read it:

- **124 blobs per run** (248 in the GitHub HTTPS run, which also saw the SSH run's refs). Every one
  starts with `age-encryption.org/v1`.
- The payload has 7.7–8.0 bits of entropy per byte (median 7.9).
- **Every commit has the same metadata**: `claudio <claudio@mesh.invalid>` as author and committer,
  date 0, message `claudio`.
- **No plaintext in the payloads.** The search looked for the item titles' marker, the people's names,
  the project id, the device ids and the person ids.
  - The search had two hits, `Bea` on GitHub and `Ana` on GitLab. Both fell inside the base64 of an
    age recipient stanza in the header, `...xBeaVkEZ...` and `...RAnaOfCUY...`. These are chance
    matches of three-letter strings, not leaks.
- **Ref names are opaque**: `refs/claudio/v1/<32 hex>/<32 hex>`. Neither part contains the project
  id or a device id.

## What was proved

- The daemon's sync works unchanged against GitHub and GitLab. Three devices that are never up at the
  same time converge through per-device refs, with the same number of passes as on loopback. 1,000
  ops in one batch, and 1,000 ops in 100 batches, read back in one round.
- **A round costs about 2.4–2.6 s with ops and 0.76–1.0 s without, over HTTPS.** Over SSH to GitHub
  it costs 4.5 s and 2.0 s. The cost is two connection set-ups per round, whatever the batch holds.
  The daemon's 60 s background period and 2 s debounce suit these numbers.
- Neither host shows `refs/claudio/*` or `refs/claudio/placement/*` in branch lists, tags, activity
  or a plain clone. Neither starts CI for them, with a workflow and a pipeline that record every push.
  Both accept create, fast-forward, force push and delete on them.
- The blobs on the host are opaque age files, and the commits carry no time, name or count.

## What failed or surprised

- **Both hosts refuse a blob over 100 MiB** with `pre-receive hook declined`, after the whole upload.
  GitHub also warns above 50 MB.
  - The daemon reads a `!` line from `git push --porcelain` as a non-fast-forward. It then starts its
    ref over and force-pushes again, and the second push is refused too.
  - Nothing bounds the size of a batch today. A re-root writes the device's **whole log** into one
    blob, and 1,000 ops seal to 296 KiB, so about 330,000 ops would reach 100 MiB.
- **A host's protections do not reach these refs.** On GitLab, protecting every branch and tag left
  `refs/claudio/*` writable by anyone with push rights. On GitHub, protections need Pro on a private
  repository.
  - A member with push rights can therefore delete or rewind another device's ref. They cannot forge
    its content, because signatures and the hash chain hold.
  - Readers keep what they already read. A device whose ref was deleted pushes it again only at its
    next write, and a joining device cannot read that history until then.
- **Unreachable commits stay on the host and are served by id**, even after every ref is gone.
  Compaction's force push therefore removes nothing from GitHub or GitLab. This does not weaken the
  re-keying of §7.4: a removed member can open only what was sealed to them, which they could have
  fetched anyway. The local half's "after a remote gc" does not apply to forges.
- **SSH to GitHub is slow from this machine**: 1.6 s to set up, against 0.7 s for HTTPS.
- **GitLab over SSH was not tested.** The account has no SSH key, and adding one would have changed
  the owner's account.

## Not measured

- A member without push rights. Only the owner's account was available on each host. A second
  account, or a read-only deploy key, would cover it.
- GitHub rulesets, which need GitHub Pro.
- Host-side `git gc` timing, which neither host exposes.

## What the plan should change

1. **§7.3: cap a sealed batch at 32 MiB, and split a re-root into several commits under that cap.**
   That stays below GitHub's 50 MB warning and both hosts' 100 MiB refusal. Readers already read a ref
   commit by commit, so they need no change.
2. **§7.3: tell a refused push from a non-fast-forward.** A `pre-receive hook declined` (size, a
   host's rule) is reported as `push-refused` with the host's message. The daemon neither re-roots
   nor retries until the next write.
3. **§7.3: a device re-pushes its own ref when it finds the ref missing or behind on the remote**,
   not only at its next write. Host protections do not cover these refs, so the daemon has to repair
   them itself.
4. **§7.4: compaction does not remove data from a forge.** Unreachable commits stay fetchable by id.
   The guarantee is the one of the re-keying: a removed member cannot open what was sealed after
   their removal.
5. **§10 and phase 3: recommend HTTPS remotes**, or say that SSH to GitHub doubles a round's cost
   (4.5 s against 2.6 s). The daemon uses the URL the project was given, as it should.

## Cleanup

- Every `refs/claudio/*` ref was deleted from both repositories (6 on GitHub, 3 on GitLab), and
  `git ls-remote` then showed only `HEAD` and `refs/heads/main`.
- GitLab's two spike protections were removed.
- The repositories are left in place with their `main` (the seed commit, the workflow and the
  pipeline), for the owner to delete. Unreachable spike objects stay on both hosts until they are
  deleted, as measured above.

## Related

[[plans/people-projects-mesh.md]] · [[reports/mesh-s2-local.md]] · [[mesh-projects.md]] ·
[[mesh-placement.md]] · [[reports/mesh-s1-remote.md]]
