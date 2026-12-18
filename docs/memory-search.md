---
created_at: 2026-12-17T03:00:00Z
updated_at: 2026-12-18T23:59:00Z
tags:
    - memory
    - search
    - fts5
    - mcp
    - journal
    - claudio
---
# Memory search

A local keyword search over what Claudio and the Claude Code CLI remember on this machine, so an agent
(or a person, through the API) can ask "did we decide this before?" instead of relying on the newest
journal entries alone. It is phase 0 of the people-projects mesh: it needs no network and no other
device, and it is the engine the later phases extend. The code is in `packages/core/src/memory-search/`;
the measurements behind its tokenizer are in [reports/memory-search-s5.md](reports/memory-search-s5.md).

## What it indexes

One FTS5 table (`memory_index`) in the core's SQLite, a projection of other data and never a source of
truth: it can be dropped and rebuilt at any time. Each entry has a **level**, a **kind** and a `ref`.

| Level | Kind | Where it comes from | `ref` |
| --- | --- | --- | --- |
| `project` | `journal` | the project's `journal_entries` rows | `journal:<id>` |
| `project` | `item` | a work item: title, description, criteria and comments | `item:<id>` |
| `project` | `instructions` | the project's `CLAUDE.md`, `CLAUDE.local.md` and `.claude/CLAUDE.md` | `file:<hash>` |
| `project` | `rule` | the project's `.claude/rules/**/*.md` | `file:<hash>` |
| `user` | `instructions`, `rule` | the user-level `CLAUDE.md` and `rules/` of the default account's config dir | `file:<hash>` |
| `machine` | `memory` | the CLI's auto-memory files, `<configDir>/projects/<key>/memory/*.md`, of every account | `file:<hash>` |

- **The title** of a journal entry is its first line; of a file, its front matter's `description`, else
  its first heading, else its name; of an item, its title. It is clipped at 160 characters.
- **A large file** is indexed by its first 256 KiB.
- **The machine level is a mapping, not a promise of the mesh.** An auto-memory directory belongs to a
  project by the CLI's key (the project's path with everything that is not a letter or digit turned
  into `-`); one that matches no imported project is still indexed, with no project.
- **Accounts share it.** An account Claudio creates links its `projects/` to `~/.claude/projects`, so
  each real directory is read once ([spike S5](reports/memory-search-s5.md#5-the-clis-auto-memory-and-what-it-loads)).
- **Not indexed:** chat transcripts (they are not memory), and the other people's shared copies.

### Kept fresh

An entry carries a *stamp* (a journal entry's time, an item's `updated_at` with a summary of its
criteria and comments, a file's mtime and size). A pass compares stamps and re-reads only what changed.
It runs on start, on the board's and journal's events, and when a watch fires on a directory that holds
memory (each watched on its own, never recursively, 300 ms debounce). Files in a directory nothing
watches are rechecked on a search at most every minute. The index records its tokenizer in
`memory_index_meta`; a different version drops and rebuilds it on start.

## Ranking

1. **BM25** from FTS5's `bm25()` with the title worth twice the body (`MEMORY_COLUMN_WEIGHTS`). The
   query drops English and Spanish function words (`QUERY_STOP_WORDS`; `no`, `not`, `can`, `will` and
   `es` stay, they are content here; a query made only of function words keeps them), then each word is
   quoted and joined with `OR`, at most 64 distinct words and 4,000 characters, so nothing a person
   types is read as FTS5 syntax and the entries with more of the rarer words win.
2. **A recency boost** of up to +25 % that halves every 30 days.
3. **A link boost** of ×1.5 for entries tied to the work item the caller names (`itemId`).

The best `max(50, limit × 5)` by BM25 are reordered by the boosts, then cut to `limit` (10 by default,
50 at most). Tokenizer: `porter unicode61 remove_diacritics 2` ([below](#the-tokenizer-and-spike-s5)).

## Routes

Documented in [rest-api.md](rest-api.md#memory-search):

| Route | What it does |
| --- | --- |
| `GET /memory/search?q=&levels=&kinds=&limit=&itemId=` | Every level that answers `q` |
| `GET /projects/:id/memory/search` | The same, for the project's entries and its directory's auto-memory, plus the user's |
| `GET /memory/entries/:ref` | One whole entry; 404 once it is gone |

A hit carries `ref`, `level`, `kind`, `projectId`, `title`, `label`, a `snippet`, `path`, `itemId`,
`updatedAt` and its `score`. A `levels` or `kinds` value the server does not know is a 400.

## MCP tools

[Claudio's MCP server](claudio-mcp-server.md) has two read tools over those routes, offered to the
chats of a project and to the assistant like the other reads:

- **`memory_search`**: `query`, and optionally `project`, `levels`, `kinds` and `limit`. Hits come back
  as compact JSON without `score`.
- **`memory_get`**: one entry whole, by the `ref` of a hit; `text` replaces `snippet`.

The text is the project's own and the machine's, not a teammate's, so it is not fenced the way the
`collab_*` tools' text is.

## The handoff

A flow run that works a work item is handed, inside `JOURNAL_HANDOFF_BYTES` (16 KiB), in this order
([team-and-flow.md](team-and-flow.md#the-journal)):

1. the project's **lessons** ([lessons.md](lessons.md)), as before;
2. the **journal entries that best match the item**: `search()` over journal entries of this project,
   with the item's title, description and criteria as the query (cut between words at 4,000
   characters), 50 hits at most, the item's own entries boosted;
3. the **newest entries** not already given.

A hit scoring 0.001 or less is dropped: FTS5 does not ignore common words, and "the" matches every
English entry with a BM25 of almost zero. An entry the index still holds but the journal no longer does
is skipped. Nothing is cut in the middle: the list stops at the first entry that does not fit whole.

- **`journal.relevance`**, when active, gets the first 40 of that list and reorders them as before; ties
  and uncertainty keep the search order.
- **Without a work item** (`handoff(projectId)`, the journal page, a loose chat), or when the search
  finds nothing, has no searchable word or fails, the handoff is newest first, as it always was.
- The header says "the ones that match this work first, then the newest" only when the search ordered it.

## The tokenizer and spike S5

Spike S5 ran 30 real questions (15 English, 15 Spanish) over `docs/decisions` and `docs/plans`, three
ways cut (126 whole documents, 1,302 sections, all 238 documents of `docs/`), against FTS5 with and
without Porter and Tantivy 0.27 with English and Spanish stemmers. recall@5 out of 30:

| Corpus | `unicode61` | `porter unicode61` | Tantivy, best stemmer |
| --- | --- | --- | --- |
| whole documents | 11 | 11 | 17 |
| sections | 15 | 16 | 19 |
| all of `docs/` | 9 | 10 | 17 |

- **Porter against plain `unicode61` is a tie**, so the shipped `porter unicode61 remove_diacritics 2`
  stays; changing `MEMORY_TOKENIZER` is one line and `MEMORY_INDEX_VERSION` rebuilds the index.
- **Tantivy is not added.** Its stemmers gained 0 questions in English and at most 2 in Spanish, and on
  entry-sized text it is within 2 or 3 questions of FTS5 once stop words are dropped. A second index
  and a daemon dependency are not worth that.
- **The query is the lever.** Taking English and Spanish function words out of the question moved FTS5
  by +5, +5 and +3 questions, with no index change. **It is built**: without it `matchExpression` ORed
  every word, and a wordy query was carried by the long entries that contain "the" most. The stop list
  is in `query.ts`; the handoff, whose query is a whole item, gains most from it. The index is
  unchanged, so `MEMORY_INDEX_VERSION` stays.
- **Ask in English.** The `memory_search` MCP tool says so in its description. Entries are English by the repository's rule; a Spanish question finds them only
  through loanwords (`scroll`, `VPS`, `run_query`): 1 of 15 raw, 4 to 8 of 15 with a stop list.
- **Limits of the numbers**: the journal was empty on the machine, so a Spanish stemmer on Spanish notes
  is unmeasured; the questions were written by someone who had read the documents, so absolute figures
  are generous; recency and link boosts were not measured.

The same report records where the CLI keeps its auto-memory (`<CLAUDE_CONFIG_DIR>/projects/<key>/memory/`,
the key's directory of the repository, not of a worktree) and what it loads at the start (the first 200
lines or 25 KB of `MEMORY.md`; topic files on demand).

## What is not here yet

- A search box in the web UI and the command palette; it waits for its design round.
- Promotion proposal by proposal between levels: a later phase of the plan. Structured decisions
  with `supersedes` and a shared project's memory are built ([mesh-shared-memory.md](mesh-shared-memory.md)):
  a shared entry is indexed as the project's own, and the core marks each journal hit with its
  `status` and `teammate`, a superseded decision keeping a quarter of its score.
- Embeddings. Keyword search is the baseline for a project's own vocabulary; a vector leg can be fused
  by rank later.

## Related

[[reports/memory-search-s5.md]] · [[claudio-mcp-server.md]] · [[rest-api.md]] · [[team-and-flow.md]] ·
[[lessons.md]] · [[projects.md]] · [[knowledge-base.md]] · [[mesh-shared-memory.md]]
