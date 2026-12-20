---
created_at: 2026-12-18T21:30:00Z
updated_at: 2026-12-18T21:30:00Z
tags:
    - report
    - spike
    - mesh
    - memory
    - search
    - fts5
    - tantivy
    - claude-code
---
# Mesh spike S5: memory search over real memory, and rendering memory into another account

Spike S5 of [plans/people-projects-mesh.md](../plans/people-projects-mesh.md) (§6, §10), run again on
2026-12-18 over what the first run ([memory-search-s5.md](memory-search-s5.md), 2026-12-17) could not
reach: the journal, the work items and the CLI's auto-memory files on this machine, beside the
repository's decisions and plans. It answers two questions. Which FTS5 tokenizer should the memory
index use? **Keep the shipped `porter unicode61 remove_diacritics 2`**: plain `unicode61` and Porter
tie (one question each way out of 30), and a Spanish Snowball stemmer gains two questions, within
noise (§3). Where does the Claude Code CLI keep and load its auto-memory per `CLAUDE_CONFIG_DIR`, and
can Claudio render an entry into another account's memory? **Under each config dir, and yes**,
measured from the request the CLI sends (§4).

Everything ran outside the repository, in `~/spikes/claudio-mesh-s5` and a scratch `/tmp` directory.
The product code is unchanged.

## 1. Method

### 1.1 Data, read-only

- **Claudio's store**: the three files of `~/.config/Claudio/data/wrapper.db` (with its `-wal` and
  `-shm`) were copied into the spike's directory and opened from there; `PRAGMA integrity_check`
  returned `ok`. The live database was never opened.
- **The journal has 2 rows** (`journal_entries`, both in project `claudio`, 46 and 93 characters; one
  English, one Spanish). That is too few to measure anything on its own, so the corpus also takes what
  the product's index holds at the project and machine levels (`packages/core/src/memory-search/sources.ts`):
  the work items and the CLI's auto-memory files.
- **Work items**: 35 (3 projects), each as the product builds it: description, acceptance criteria and
  comments (56 comments, 94 criteria in all).
- **Auto-memory**: the 169 `*.md` files under `~/.claude/projects/*/memory/` (65 directories,
  `MEMORY.md` included, as the product indexes them), titled by their front matter's `description`.
  Plus the user-level `CLAUDE.md`.
- **Docs**: the 132 files of `docs/decisions/` and `docs/plans/` of this branch, front matter
  stripped, titled by their first heading.

| Corpus | Entries | What an entry is |
| --- | --- | --- |
| **whole** (primary) | 339 | one document, journal entry, work item or memory file, as the product indexes it |
| **sections** | 1,529 | the same, with every entry over 4,000 characters cut at its `## ` headings |

A section counts as a hit for its entry; the ranked list is collapsed to entries before scoring.

### 1.2 The questions

30 questions, 15 English (`E01`–`E15`) and 15 Spanish (`S01`–`S15`), each with the entry or entries
that answer it, written from what is actually in the corpus: 10 on docs, 2 on journal entries, 6 on
work items and 12 on auto-memory files. Questions on private entries are phrased the way the owner
would ask, without the entry's own words where possible; §5 gives only their ids. Three of the 30
target entries are written in Spanish (one journal entry and two memory files); the other 27 are
English, by the repository's rule and the owner's habit.

### 1.3 The engines

All rank by FTS5's `bm25(t, 2.0, 1.0)` (title twice the body, as `MEMORY_COLUMN_WEIGHTS` does), with
no recency or link boost.

- **`unicode61`**: `tokenize = 'unicode61 remove_diacritics 2'`.
- **`porter`**: `tokenize = 'porter unicode61 remove_diacritics 2'`, the shipped tokenizer.
- **`snowball-es`**: the Spanish Snowball stemmer, the algorithm Tantivy ships (through
  `rust-stemmers`), applied to the text before it is inserted into a `unicode61` table and to the
  query's words. Every word is stemmed, English ones too, as Tantivy's Spanish analyser would.
- **`porter+snowball-es`**: both tables, the scores of an entry added, as two fields with different
  analysers would be in Tantivy.

Two query modes: **`stop`**, the shipped query code (`matchExpression` of `memory-search/query.ts`,
imported by the harness, with its English and Spanish stop list), and **`raw`**, an OR of every word,
which is what the first run measured before the stop list shipped.

### 1.4 Tantivy itself was not run

Tantivy needs a network install here: neither `tantivy` nor `rust-stemmers` is in the local cargo
registry (`~/.cargo/registry/cache`, 561 crates), and no pip or npm package on this machine ships a
Snowball stemmer. So the Spanish stemmer was written into the harness from the published Snowball
algorithm (snowballstem.org, checked by hand on `decisiones`/`decisión` → `decision`,
`actualiza`/`actualizaciones` → `actualiz`, `abandonar`/`abandonaron` → `abandon`), and run under FTS5's
BM25. This measures **Tantivy's stemmer, not Tantivy's ranking**: per-field length normalisation,
which the first run found to matter on long documents, is not in these numbers. Snowball's English
stemmer (Porter2) was not measured; FTS5's Porter stands in for it.

### 1.5 Metrics

recall@5 (a relevant entry among the first 5) and MRR@10 (1 / rank of the first relevant entry, 0
beyond the tenth). One question is 3.3 points of recall@5, so a difference of one or two questions is
noise; the count of questions on which two engines differ is given for that reason.

## 2. Results

### 2.1 Whole entries (339, the primary corpus)

| Engine | query | recall@5 | EN | ES | MRR@10 | EN | ES |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `unicode61` | stop | 0.733 (22/30) | 14/15 | 8/15 | 0.648 | 0.778 | 0.519 |
| `porter` (shipped) | stop | 0.733 (22/30) | 14/15 | 8/15 | 0.583 | 0.700 | 0.466 |
| `snowball-es` | stop | 0.800 (24/30) | 15/15 | 9/15 | 0.649 | 0.769 | 0.529 |
| `porter+snowball-es` | stop | 0.767 (23/30) | 14/15 | 9/15 | 0.642 | 0.789 | 0.496 |
| `unicode61` | raw | 0.667 (20/30) | 14/15 | 6/15 | 0.502 | 0.745 | 0.259 |
| `porter` | raw | 0.667 (20/30) | 14/15 | 6/15 | 0.472 | 0.700 | 0.243 |
| `snowball-es` | raw | 0.667 (20/30) | 15/15 | 5/15 | 0.506 | 0.736 | 0.277 |
| `porter+snowball-es` | raw | 0.667 (20/30) | 14/15 | 6/15 | 0.493 | 0.756 | 0.230 |

### 2.2 Sections (1,529)

| Engine | query | recall@5 | EN | ES | MRR@10 | EN | ES |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `unicode61` | stop | 0.733 (22/30) | 13/15 | 9/15 | 0.659 | 0.761 | 0.558 |
| `porter` (shipped) | stop | 0.733 (22/30) | 14/15 | 8/15 | 0.710 | 0.867 | 0.553 |
| `snowball-es` | stop | 0.800 (24/30) | 14/15 | 10/15 | 0.707 | 0.813 | 0.600 |
| `porter+snowball-es` | stop | 0.800 (24/30) | 14/15 | 10/15 | 0.750 | 0.900 | 0.600 |
| `unicode61` | raw | 0.633 (19/30) | 13/15 | 6/15 | 0.480 | 0.717 | 0.243 |
| `porter` | raw | 0.633 (19/30) | 14/15 | 5/15 | 0.535 | 0.833 | 0.237 |
| `snowball-es` | raw | 0.600 (18/30) | 13/15 | 5/15 | 0.520 | 0.767 | 0.274 |
| `porter+snowball-es` | raw | 0.633 (19/30) | 14/15 | 5/15 | 0.543 | 0.833 | 0.252 |

### 2.3 Questions on which two engines differ (in the top 5 for one and not the other)

| Corpus, query | `unicode61` vs `porter` | `unicode61` vs `snowball-es` | `porter` vs `snowball-es` |
| --- | --- | --- | --- |
| whole, stop | 1 vs 1 | 0 vs 2 | 0 vs 2 |
| whole, raw | 1 vs 1 | 2 vs 2 | 2 vs 2 |
| sections, stop | 1 vs 1 | 0 vs 2 | 0 vs 2 |
| sections, raw | 1 vs 1 | 2 vs 1 | 3 vs 2 |

## 3. What the numbers say, and the choice

1. **Porter and plain `unicode61` tie**: one question each way in every corpus and mode. MRR moves
   both ways: `unicode61` is ahead on whole entries (0.648 against 0.583), Porter on sections (0.710
   against 0.659). On whole entries Porter loses `E15` (rank 5 against beyond 10) and wins `E14` (2
   against 7); both are English questions on memory files.
2. **The Spanish Snowball stemmer gains two questions** with the shipped query (`E15` and `S12`), and
   loses or gains as many without it. Two of 30 is at the edge of noise. Its gain on Spanish
   questions is the cognate effect the first run saw (it stems both sides, so a Spanish word and its
   English twin meet), not a translation: `S01`, `S03`, `S05` and `S08` stay unfound by every engine,
   because their key words (`borradores`, `modelos ... cuenta`, `motor de decisiones`, `espera`) have
   no English form in the answer that a stemmer could reach.
3. **Spanish questions over Spanish text work without a stemmer.** The three targets written in
   Spanish (`S06`, `S13`, `S14`) are at rank 1 for every engine in every mode. The worry behind §6.3's
   Tantivy fallback, that a person's own Spanish words go unstemmed, did not cost a single question
   here; it is the English-entry, Spanish-question case that fails, and only words close that gap.
4. **The stop list shipped after the first run is the largest effect again**: +2 to +3 questions in
   every engine, nearly all on Spanish questions (6 → 8 of 15 for `porter` on whole entries), and MRR
   up by 0.11 to 0.18.
5. **On real memory the index does better than on docs alone**: English questions reach 14 of 15 in
   the top 5 with every engine. Short, titled entries (memory files with a `description`, work items
   with a title) are the shape BM25 likes.

**Choice: keep `porter unicode61 remove_diacritics 2`.** No tokenizer separates from the others by
more than two questions out of 30, so nothing justifies rebuilding every user's index. Porter stays
because it is shipped, costs nothing and is ahead on entry-sized text (MRR on sections). The Spanish
stemmer is not adopted: two questions do not pay for pre-stemmed shadow columns (FTS5 has no Spanish
tokenizer, and `node:sqlite` cannot register a custom one) or for Tantivy's second index. The §6.3
fallback stays untriggered. What would change this: a corpus where Spanish-written entries are common
and Spanish questions miss them, which this machine does not have (3 of 339 entries).

## 4. The CLI's auto-memory per account, measured

CLI under test: `claude --version` prints **2.1.352 (Claude Code)**
(`~/.local/share/claude/versions/2.1.352`). The first run read the docs only; this one ran the CLI.

### 4.1 How it was measured

A scratch root (`mktemp -d /tmp/s5-cli.XXXXXX`) with a scratch `HOME`, two config dirs `acctA` and
`acctB`, and a scratch git repository with one worktree. Each file carries a marker word. The CLI ran
as `claude -p "say hi" --max-turns 1` with `env -i`, `HOME` and `CLAUDE_CONFIG_DIR` pointing at the
scratch, a dummy `ANTHROPIC_API_KEY`, and `ANTHROPIC_BASE_URL` pointing at a local capture server on
`127.0.0.1` that recorded each request body and answered 400. So no account, no login and no network
were used, and the request body shows exactly what the CLI loads at the start of a session. The real
`~/.claude` and `~/.config/Claudio/data` were not written to; the scratch `HOME` held only the file the
spike put there.

### 4.2 What it loads

| File (marker) | Loaded at start |
| --- | --- |
| `$CLAUDE_CONFIG_DIR/CLAUDE.md` | yes, as "user's private global instructions" |
| `$CLAUDE_CONFIG_DIR/rules/a.md` | yes, same label |
| `$HOME/.claude/CLAUDE.md`, with `CLAUDE_CONFIG_DIR` set | **no** |
| `$CLAUDE_CONFIG_DIR/projects/<key>/memory/MEMORY.md` | yes, in its own "Auto-memory" block, each line prefixed with `> ` |
| a topic file beside it (`prefers-tabs.md`) | **no**, only its index line in `MEMORY.md` |
| the worktree's own key `…/projects/<worktree key>/memory/MEMORY.md` | **no**: a session in the worktree loaded the repository's key |
| line 201 of `MEMORY.md` | **no**: the CLI loads 200 lines and appends a warning naming the line it cut at |
| `<!-- … -->` lines in `MEMORY.md` | stripped, and not counted against the 200 lines |

- **The auto-memory directory is per config dir**: `<CLAUDE_CONFIG_DIR>/projects/<key>/memory/`,
  where `<key>` is the repository's path with every character that is not a letter or a digit turned
  into `-` (`/tmp/s5-cli.0goiEi/proj` → `-tmp-s5-cli-0goiEi-proj`), the rule `memoryKeyOf` uses. The
  first run inferred the config-dir base from the docs; it is now observed.
- **Memory follows the repository, not the working directory**: a session in a worktree reads the
  main checkout's key, confirming the first run's observation on 2.1.327.
- **With `CLAUDE_CONFIG_DIR` set, `~/.claude/CLAUDE.md` does not load** on 2.1.352, the behaviour the
  docs announce from 2.1.347. Claudio is not affected today: of the 3 account dirs in `accounts.json`,
  all link `CLAUDE.md` and `projects` to `~/.claude` (`packages/accounts/src/dirs.ts`). One directory
  under `accounts/` (`acc-79ffec12`) is in no account list and holds a real `projects/` with one
  transcript and no `memory/`: a leftover, not an account.

### 4.3 Rendering one account's entry into another's memory

`render.mjs` (in the spike's directory) took one user memory entry from `acctA` (its topic file and
its line in `MEMORY.md`) and rendered it into `acctB`'s directory for the same project key, whose
`MEMORY.md` already had 201 lines:

- the topic file is copied as it is (write to a temporary file, then rename);
- the index line goes into a block Claudio owns **at the top** of `MEMORY.md`, between
  `<!-- claudio:rendered start … -->` and `<!-- claudio:rendered end -->`; the person's or the CLI's
  own lines follow it untouched;
- a second run left the file unchanged (idempotent).

The next `acctB` session loaded the rendered line as the first line of its auto-memory, did not load
the topic file (as for any topic file), and cut the index at line 200 counting the CLI's own lines
only: the two comment lines were stripped and not counted. The cut fell on the account's own last
line instead of the rendered one.

## 5. The 30 questions

Rank of the first relevant entry; `-` is beyond 10. Questions on private entries are not reproduced;
memory files are identified by the first 8 hex digits of the SHA-1 of `<project key>/<file name>`,
journal entries and work items by the first 8 characters of their id.

| Id | Question | Relevant | whole u61 | whole porter | whole es | whole porter+es | sect u61 | sect porter | sect es | whole porter raw |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E01 | Why does each e2e shard run its specs in two parts? | `decisions/e2e-two-parts-per-shard` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E02 | What happened to the feature that let teammates read a project's data peer to peer? | `decisions/remove-collaborators`, `plans/collaborators` | 3 | 3 | 3 | 3 | 2 | 1 | 2 | 3 |
| E03 | How does the desktop app update its payload without a full package install? | `decisions/shell-payload-updates` | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| E04 | Which gates does the local verify run before a push? | `decisions/local-verify-gates`, `plans/verify-faster` | 1 | 1 | 1 | 1 | 1 | 2 | 1 | 1 |
| E05 | How do I type an at sign in the composer without starting a mention? | `decisions/escape-at-mentions` | 1 | 1 | 1 | 1 | 6 | 1 | 5 | 1 |
| E06 | (private: journal entry) | journal `491bb7d6`, item `8d56e867`, `plans/start-chat-agent` | 1 | 3 | 1 | 1 | 1 | 1 | 1 | 3 |
| E07 | (private: work item) | item `747ee9dd` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E08 | (private: work item) | item `c9890f08` | 1 | 2 | 1 | 1 | 1 | 1 | 1 | 2 |
| E09 | (private: work item) | item `55988860` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E10 | (private: auto-memory file) | memory `46838f6a` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E11 | (private: auto-memory file) | memory `5b085e08` | 2 | 1 | 2 | 1 | 1 | 1 | 1 | 1 |
| E12 | (private: auto-memory file) | memory `43a69028` | 1 | 3 | 2 | 3 | 1 | 1 | 1 | 3 |
| E13 | (private: auto-memory file) | memory `80a58e87` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E14 | (private: auto-memory file) | memory `ba9b8485` | 7 | 2 | 2 | 2 | 4 | 1 | 1 | 2 |
| E15 | (private: auto-memory file) | memory `0e3f65aa` | 5 | - | 5 | 6 | - | - | - | - |
| S01 | ¿Por qué CI se salta los cambios que solo tocan la documentación y los borradores? | `decisions/ci-docs-path-and-drafts` | - | - | - | - | - | - | - | - |
| S02 | ¿Cómo cambia un chat de cuenta a mitad de conversación? | `plans/chat-account-switch` | 1 | 4 | 1 | 2 | 1 | 1 | 1 | - |
| S03 | ¿Qué modelos puede usar cada cuenta? | `plans/models-per-account` | - | - | - | - | - | - | - | - |
| S04 | ¿Cómo se ven las cabeceras en el móvil en el resto de pantallas? | `plans/phone-headers-rest-of-app`, `plans/mobile` | - | - | - | - | - | - | 3 | - |
| S05 | ¿Qué decide el motor de decisiones cuando una herramienta pide permiso? | `decisions/decision-engine`, `plans/decision-engine`, `plans/decision-engine-v2` | - | - | - | - | - | - | - | - |
| S06 | (private: journal entry, Spanish text) | journal `66b50ff8`, item `2f87291c` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| S07 | (private: work item) | item `25596b08` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 4 |
| S08 | (private: work item) | item `74c4213d` | - | - | - | - | - | - | - | - |
| S09 | (private: work item) | item `8759a202` | 1 | 1 | 3 | 1 | 1 | 1 | 2 | - |
| S10 | (private: auto-memory file) | memory `52d47aaf` | 2 | 2 | 2 | 2 | 1 | 1 | 1 | 5 |
| S11 | (private: auto-memory file) | memory `bcd68fe0` | 9 | 10 | 10 | 10 | 6 | 6 | 6 | - |
| S12 | (private: auto-memory file) | memory `46b7c556`, memory `ab751bdd` | 6 | 7 | 1 | 3 | 5 | 8 | 1 | - |
| S13 | (private: auto-memory file, Spanish text) | memory `b6e36401` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| S14 | (private: auto-memory file, Spanish text) | memory `84537eea` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| S15 | (private: auto-memory file) | memory `31d1f755` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 5 |

## 6. Decisions for the plan

Recorded in [plans/people-projects-mesh.md](../plans/people-projects-mesh.md) §6.0, §6.3 and §10:

1. **Tokenizer**: `porter unicode61 remove_diacritics 2` stays (`MEMORY_TOKENIZER` unchanged). Tantivy
   and a Spanish stemmer are not adopted; re-measure only when Spanish-written entries become common.
2. **Auto-memory is per config dir**, `<CLAUDE_CONFIG_DIR>/projects/<repository key>/memory/`. The
   accounts Claudio makes share one directory through the `projects` link, so on one device "one user
   memory whatever account runs" already holds; rendering matters across devices and for a config
   dir made by hand.
3. **Delivery of user memory into the CLI's files**: a topic file per entry, and its pointer in a
   Claudio-owned block at the top of `MEMORY.md`, fenced by HTML comments (stripped by the CLI and not
   counted against its 200 lines); the rest of the file stays the person's and the CLI's. Claudio
   keeps the block short, since every line it adds pushes one of the CLI's own lines past the cut.
4. **User-level instructions with `CLAUDE_CONFIG_DIR` set** come from that dir only, never from
   `~/.claude`; delivery writes them there, as the accounts' links already make it.

## 7. What this does not show

- **Tantivy's ranking** (per-field BM25) was not run; only its Spanish stemmer, re-implemented.
- **30 questions, one author**, who read the entries first; absolute numbers are generous, the
  comparison between engines is fair.
- **Little Spanish text**: 3 of 339 entries. The question of a Spanish stemmer over a Spanish journal
  stays open until such a journal exists.
- **Topic files read on demand** were not observed: no turn ran, so whether the model opens
  `prefers-tabs.md` from its index line is the docs' claim, not a measurement.
- **Rendering between two devices**: this rendered between two config dirs on one machine; the copy
  across devices is the mesh's job (§7.6), and the CLI writing to a rendered topic file between two
  renders was not tested.

## Related

[[plans/people-projects-mesh.md]] · [[reports/memory-search-s5.md]] · [[memory-search.md]] ·
[[accounts.md]] · [[decisions/project-identity-common-dir.md]]
