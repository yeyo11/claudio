---
created_at: 2026-12-17T02:00:00Z
updated_at: 2026-12-17T02:00:00Z
tags:
    - report
    - spike
    - memory
    - search
    - fts5
    - tantivy
    - claude-code
---
# Memory search, spike S5: which tokenizer, and where the CLI keeps its memory

Spike S5 of the people-projects-mesh plan (§6.3 and §10). The question: does the tokenizer of the
memory index (`packages/core/src/memory-search/`, built by `m1-index`) need a stemmer, or Tantivy,
to find the entry that answers a question? The answer from 30 real questions: **no stemmer makes a
measurable difference, Tantivy is not worth a second index, and the lever that does matter is the
words of the query** (§2.4, §4). The second half records where Claude Code 2.1.327 keeps its
auto-memory and what it loads at the start of a session (§5), which contradicts one sentence of the
plan (§5.1).

Run on 2026-12-17, on the tree of commit `98ad1488` (`m1-index`). Everything measured ran in
throwaway programs outside the repository; nothing but this report is committed.

## 1. Method

### 1.1 The questions

30 questions, 15 English (`E01`–`E15`) and 15 Spanish (`S01`–`S15`), each written from a decision or a
plan under `docs/decisions/` and `docs/plans/`, and each with the document, or two, that answers it
(the *relevant* set; §3 lists them). They are phrased the way a person or an agent asks, not as the
document's title: "Why can't an agent compact its own chat from its token?" for
`decisions/chat-token-compact`. Spanish ones are written as a Spanish speaker writes about this
project, with its English loanwords (`token`, `shadow`, `run_query`, `OAuth`) as they are.

**The journal was not available.** The plan asks for the journal too, but on this machine
`journal_entries` has 0 rows (`~/.config/Claudio/data/wrapper.db`), and the records in `docs/` are
English by the repository's rule (decision `english-technical-language`). So the corpus holds no
Spanish text: **the Spanish questions measure the worst case, a Spanish question against English
entries**, not a Spanish person's own Spanish notes. What a Spanish stemmer does to Spanish *text*
is not measured here (§6).

### 1.2 The corpus

Three corpora, from the same files, built by a script that strips the front matter, takes the first
`# ` heading as the title and the rest as the body:

| Corpus | Entries | What an entry is | Why |
| --- | --- | --- | --- |
| **docs** (primary) | 126 | one whole document of `decisions/` and `plans/` | what the row asks for: "the document that should answer it" |
| **sections** | 1,302 | one `## ` section, titled `<document title> - <heading>` | closer to a real memory entry: a journal entry is at most 8,000 characters, a memory file is short |
| **all docs** | 238 | one whole document of all of `docs/` | more distractors, same relevant set |

A section counts as a hit for its document, and the ranked list is collapsed to documents (the first
rank of each document wins) before anything is scored.

### 1.3 The engines

All of them rank by BM25 with the title worth twice the body, as `MEMORY_COLUMN_WEIGHTS` does, and
turn the question into an OR of its words, as `matchExpression` does (the harness imports that
function from the repository, so the FTS5 runs use the shipped query code).

- **`fts5-unicode61`**: FTS5 with `tokenize = 'unicode61 remove_diacritics 2'`, `bm25(t, 2.0, 1.0, 0.0)`.
- **`fts5-porter`**: FTS5 with `tokenize = 'porter unicode61 remove_diacritics 2'`, the shipped one.
- **Tantivy 0.27.0**, in a throwaway Rust program, with the analysis chain simple tokenizer, long-word
  filter, lowercase, ASCII folding (the equivalent of `remove_diacritics`), then:
  - `tantivy-plain`: no stemmer (the control: the same tokenization as `fts5-unicode61`).
  - `tantivy-en`: the English stemmer. `tantivy-es`: the Spanish stemmer.
  - `tantivy-en+es`: both, in separate fields, the question analysed once by each; the scores add.
  - Per-field BM25, the title boosted ×2, the query an OR of `TermQuery`s.
- **`+stop`**: the same engine with a stop list taken out of the question first (about 130 English and
  Spanish function words: `the`, `why`, `how`, `de`, `qué`, `cómo`, `por`, and so on, and one-letter
  tokens). It is an experiment on the query only; the index is untouched.

The stop list, lowercased and compared before accents are folded, was:

- English: `a an the and or of to in on at for from with without by is are was were be been it its this
  that these those why how what when where which who do does did can could should would not no as if
  than then so we our us you your i my me they their there here has have had will`
- Spanish: `el la los las un una unos unas de del al y o u en con sin por para como cómo qué que cual
  cuál cuando cuándo donde dónde quien quién es son era fue ser se su sus lo le les mi tu a pero más
  mas muy ya no sí si este esta estos estas ese esa eso aquí hay ha han`

The FTS5 runs have no recency or link boost, which belong to the product's ranking but not to the
question of which tokenizer finds the entry.

### 1.4 Metrics

- **recall@5**: the share of questions with a relevant document among the first 5 documents.
- **MRR@10**: the mean of 1 / (rank of the first relevant document), 0 beyond the tenth.
- One question is 3.3 points of recall@5 (6.7 within one language), so **differences of one or two
  questions are noise**. The count of questions in which two engines differ is given where it matters.

## 2. Results

### 2.1 Whole documents (126 entries, the primary corpus)

| Engine | recall@5 | EN | ES | MRR@10 |
| --- | --- | --- | --- | --- |
| `fts5-unicode61` | 0.367 (11/30) | 0.667 | 0.067 | 0.250 |
| `fts5-porter` | 0.367 (11/30) | 0.667 | 0.067 | 0.282 |
| `tantivy-plain` | 0.567 (17/30) | 0.867 | 0.267 | 0.475 |
| `tantivy-en` | 0.567 (17/30) | 0.867 | 0.267 | 0.492 |
| `tantivy-es` | 0.567 (17/30) | 0.867 | 0.267 | 0.520 |
| `tantivy-en+es` | 0.567 (17/30) | 0.867 | 0.267 | 0.502 |
| `fts5-unicode61+stop` | 0.533 (16/30) | 0.733 | 0.333 | 0.347 |
| `fts5-porter+stop` | 0.533 (16/30) | 0.800 | 0.267 | 0.359 |
| `tantivy-plain+stop` | 0.767 (23/30) | 0.867 | 0.667 | 0.694 |
| `tantivy-en+stop` | 0.800 (24/30) | 0.933 | 0.667 | 0.694 |
| `tantivy-es+stop` | 0.767 (23/30) | 0.867 | 0.667 | 0.722 |
| `tantivy-en+es+stop` | 0.767 (23/30) | 0.867 | 0.667 | 0.720 |

### 2.2 Sections (1,302 entries, closest to real memory entries)

| Engine | recall@5 | EN | ES | MRR@10 |
| --- | --- | --- | --- | --- |
| `fts5-unicode61` | 0.500 (15/30) | 0.933 | 0.067 | 0.385 |
| `fts5-porter` | 0.533 (16/30) | 1.000 | 0.067 | 0.375 |
| `tantivy-plain` | 0.567 (17/30) | 0.867 | 0.267 | 0.455 |
| `tantivy-en` | 0.567 (17/30) | 0.867 | 0.267 | 0.476 |
| `tantivy-es` | 0.633 (19/30) | 0.867 | 0.400 | 0.505 |
| `tantivy-en+es` | 0.567 (17/30) | 0.867 | 0.267 | 0.492 |
| `fts5-unicode61+stop` | 0.733 (22/30) | 0.933 | 0.533 | 0.556 |
| `fts5-porter+stop` | 0.700 (21/30) | 1.000 | 0.400 | 0.501 |
| `tantivy-plain+stop` | 0.733 (22/30) | 0.867 | 0.600 | 0.671 |
| `tantivy-en+stop` | 0.767 (23/30) | 0.933 | 0.600 | 0.668 |
| `tantivy-es+stop` | 0.767 (23/30) | 0.867 | 0.667 | 0.720 |
| `tantivy-en+es+stop` | 0.800 (24/30) | 0.933 | 0.667 | 0.691 |

### 2.3 All of `docs/` (238 entries)

| Engine | recall@5 | MRR@10 | | Engine | recall@5 | MRR@10 |
| --- | --- | --- | --- | --- | --- | --- |
| `fts5-unicode61` | 0.300 (9/30) | 0.240 | | `fts5-unicode61+stop` | 0.433 (13/30) | 0.323 |
| `fts5-porter` | 0.333 (10/30) | 0.267 | | `fts5-porter+stop` | 0.433 (13/30) | 0.342 |
| `tantivy-plain` | 0.533 (16/30) | 0.455 | | `tantivy-plain+stop` | 0.767 (23/30) | 0.624 |
| `tantivy-en` | 0.533 (16/30) | 0.464 | | `tantivy-en+stop` | 0.733 (22/30) | 0.639 |
| `tantivy-es` | 0.567 (17/30) | 0.478 | | `tantivy-es+stop` | 0.767 (23/30) | 0.672 |
| `tantivy-en+es` | 0.567 (17/30) | 0.468 | | `tantivy-en+es+stop` | 0.767 (23/30) | 0.668 |

### 2.4 What the numbers say

1. **Porter against plain `unicode61` is a tie.** Questions where one finds a relevant document in
   the top 5 and the other does not:

   | | docs | sections | all docs |
   | --- | --- | --- | --- |
   | raw query | 3 vs 3 | 0 vs 1 | 1 vs 2 |
   | with stop list | 3 vs 3 | 2 vs 1 | 2 vs 2 |

   (`unicode61` only vs Porter only.) Porter lifts MRR by 0.03 on whole documents and lowers it by
   0.01 to 0.05 on sections. The plan's own example, `decided` against `decision`, did not decide
   any of the 30 questions.
2. **Stemmers do almost nothing in Tantivy either.** `tantivy-plain` against `tantivy-en` differ in
   0 vs 0 questions in every corpus, raw or with the stop list. The Spanish stemmer is the only one
   with a signal: against plain, 0 vs 0 on whole documents, 0 vs 2 on sections and 0 vs 1 on all of
   `docs/`, always on Spanish questions (it stems both sides, so a Spanish word and its English
   cognate meet). Two questions of 30 is at the edge of noise, and it needs Spanish questions against
   English entries to exist at all (§2.4.5).
3. **Tantivy is ahead on whole documents, and the gap closes on entry-sized text.** On whole
   documents it finds 17 against FTS5's 11 raw, and 23–24 against 16 with the stop list. On sections
   with the stop list it is 22–24 against FTS5's 21–22, which is within noise (the two differ in 2 vs 4
   questions between `fts5-porter+stop` and `tantivy-en+stop`). A likely cause of the document-level
   gap, not isolated here: SQLite's `bm25()` scores a word that is in more than half of the rows as
   zero (checked: in a table of 7 rows, a word in 4 of them scores `-0.000001`, one in 3 scores
   `-0.25`, one in 1 scores `-1.47`), and weighs the title against the length of the whole row, where
   Tantivy normalises each field by its own length.
4. **The query's own words are the biggest lever: +5, +5 and +3 questions.** Dropping the function
   words of the question moves `fts5-porter` from 11 to 16 of 30 (docs), from 16 to 21 (sections) and
   from 10 to 13 (all docs). Without it, a verbose question is an OR of `why`, `does`, `the`, `de`,
   `qué`, and the long, wordy documents that contain them most win. `matchExpression` ORs every word
   of at most 64; a handoff query is a whole work item, which is far wordier than these questions.
5. **Spanish questions over English entries work only through loanwords.** Raw, FTS5 finds 1 of 15;
   with the stop list 4 to 8 of 15 (`S01` is found through `scroll`, `S12` through `VPS`, `S13` through
   `run_query`). `S07`, `S09`, `S10` and `S14` are found by no engine on whole documents: their words
   (`ruta`, `tiempos`, `idioma`, `puerta`) have no English cognate for a stemmer to reach, and no
   stemmer translates.
6. **Smaller entries help the plain engine.** FTS5 raw goes from 11 to 15–16 questions when the
   documents are cut into sections (the case the product is in: a journal entry is at most 8,000
   characters, a memory file is short), because a long document no longer wins on word count.

## 3. The 30 questions

Rank of the first relevant document in the primary corpus (whole documents); `-` is beyond 10.
`u61` and `porter` are FTS5, raw; `u61+s` and `porter+s` with the stop list; `tv-en` and `tv-es`
are Tantivy raw; `tv-en+s` is Tantivy with the stop list.

| Id | Question | Relevant document | u61 | porter | u61+s | porter+s | tv-en | tv-es | tv-en+s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E01 | Why can't an agent compact its own chat from its token? | `decisions/chat-token-compact` | 5 | 7 | 2 | 2 | 6 | - | 4 |
| E02 | Why do we host a signed package repository instead of asking for a password on every Debian package update? | `decisions/apt-repository`, `plans/unified-updates` | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E03 | Where does the real plan quota and credit balance of an account come from? | `decisions/get-usage-control-request` | 7 | 3 | 7 | 3 | 1 | 1 | 1 |
| E04 | Why did the browser test suite move from GitHub-only back to running on this machine? | `decisions/e2e-through-sluice`, `decisions/e2e-on-github` | - | 2 | - | 2 | 1 | 1 | 1 |
| E05 | Which messages are still queued after an interrupt, and when do we trust that list? | `decisions/still-queued` | 2 | 9 | 2 | 5 | 1 | 1 | 1 |
| E06 | Why does the Docker image create an owner token on first start? | `decisions/container-owner-token` | - | - | - | - | 1 | 1 | 1 |
| E07 | Why is Jira not supported? | `decisions/no-jira`, `plans/code-hosts` | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E08 | A control's accessible name must contain the words it shows: what is the rule? | `decisions/label-in-name` | 3 | 5 | 3 | 5 | 1 | 1 | 1 |
| E09 | How do we identify a project that has several git worktrees? | `decisions/project-identity-common-dir`, `plans/projects-as-repositories` | - | - | 5 | - | 1 | 1 | 1 |
| E10 | Does an MCP write tool run without a prompt when permissions are bypassed? | `decisions/mcp-writes-under-bypass` | - | 1 | - | 1 | 1 | 1 | 1 |
| E11 | Why was the serial checks job in CI split, and what did its 17 minute median consist of? | `decisions/ci-split-checks`, `plans/ci-speed` | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E12 | What can a chat started by another program through the API not do? | `decisions/confined-api-chat`, `plans/headless-image` | 2 | 2 | 2 | 2 | 1 | 1 | 1 |
| E13 | Why was the owner locked out of the desktop app after turning token mode on? | `decisions/requests-without-credential` | 3 | 6 | 3 | 6 | - | - | - |
| E14 | Can Claude Code's interactive mode give us the Artifact tool in headless runs? | `decisions/interactive-session-mode` | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| E15 | Which fields of the stream can the credits work rely on? | `decisions/credits-in-the-stream`, `plans/limit-resume-and-credits` | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| S01 | ¿Por qué el scroll del chat vuelve solo al final cuando subo sin querer? | `decisions/stray-scroll-back-to-end` | - | - | 8 | - | - | - | 1 |
| S02 | ¿Cómo se actualiza Claudio dentro del contenedor sin ejecutar docker pull a mano? | `decisions/container-in-app-updates`, `plans/unified-updates` | 2 | 2 | 2 | 2 | 3 | 2 | 3 |
| S03 | ¿Por qué siguen todos los puntos del motor de decisiones en modo shadow? | `decisions/jev-shadow-review-first-day` | - | - | 8 | - | 9 | 9 | 2 |
| S04 | ¿Cómo se inicia sesión en Claude con el código pegado y qué pasó con el token OAuth? | `decisions/claude-sign-in-paste-code` | - | - | 9 | 9 | 2 | 3 | 1 |
| S05 | ¿Qué pasa cuando se agota la cuota de una cuenta pero le quedan créditos? | `plans/limit-resume-and-credits`, `decisions/credits-in-the-stream` | - | - | - | - | - | - | - |
| S06 | ¿Dónde está la lista de rutas de la API REST y qué test comprueba que esté completa? | `decisions/rest-api-contract` | - | - | - | - | 5 | 1 | 1 |
| S07 | ¿Cómo declara cada ruta quién puede llamarla? | `decisions/route-access-classes` | - | - | - | - | - | - | - |
| S08 | ¿Por qué los componentes de OpenAPI se sirven tal cual se generan? | `decisions/openapi-components-verbatim` | - | - | 1 | 1 | 8 | 6 | 1 |
| S09 | ¿Cómo se calculan los tiempos de una orquestación cuando se leen? | `decisions/orchestration-timings-on-read` | - | - | - | - | - | - | - |
| S10 | ¿Por qué el idioma de lo técnico es el inglés aunque el chat esté en español? | `decisions/english-technical-language`, `plans/english-records-rule` | - | - | - | - | - | - | - |
| S11 | ¿Cómo sobreviven los procesos de la CLI a un reinicio del servidor? | `decisions/parked-cli-processes`, `plans/survive-restarts` | - | - | 5 | 6 | - | - | 1 |
| S12 | ¿Cómo se abre un túnel para entrar a Claudio desde el móvil sin dominio ni VPS? | `plans/tunnel` | - | - | 3 | 3 | - | - | 2 |
| S13 | ¿Qué es run_query y por qué solo puede leer? | `plans/mcp-run-query` | - | - | - | - | 3 | 2 | 1 |
| S14 | ¿Qué hace la puerta de revisión que falla cerrada? | `plans/review-gate` | - | - | - | - | - | - | - |
| S15 | ¿Cómo se reescribió el copy en español para que no parezca traducido? | `plans/spanish-copy` | - | - | 2 | 4 | - | - | 4 |

Two things the table shows. The English questions that fail everywhere (`E13`) are failures of
vocabulary, not of the tokenizer: the decision says "locked him out" and "token mode" in the middle of
a long story, and the question's other words are common across the corpus. And Tantivy's raw wins
over FTS5 on the English questions (`E03`, `E05`, `E06`, `E08`, `E09`) are the long-document
effect of §2.4.3: Tantivy ranks the short decision first where FTS5 puts it second to ninth, or
beyond the tenth.

## 4. Recommendation

**Keep `porter unicode61 remove_diacritics 2`. Do not add Tantivy. Change the query, not the
tokenizer.**

1. **Tokenizer: keep the shipped constant.** The numbers do not separate Porter from plain
   `unicode61` (§2.4.1: 3 against 3, 0 against 1, 1 against 2 questions out of 30), so nothing
   justifies changing a rebuild-the-index constant on this evidence. Porter stays because it is
   already built, costs nothing, and handles the English inflections that the plan expected agents'
   English to need; it is also one line to change if a Spanish journal later says otherwise
   (`MEMORY_TOKENIZER`, and `MEMORY_INDEX_VERSION` rebuilds the index).
2. **Tantivy: no.** Its English stemmer gained no question and its Spanish one two at most (§2.4.2).
   Its advantage on whole documents comes
   from how it ranks, and on entry-sized text it is within two or three questions of FTS5 with a stop
   list (§2.2). That is not worth a second index, a daemon dependency and the sync between them. The
   fallback in the plan (§6.3) is not triggered. Revisit it only if a real Spanish journal shows a
   gap that a query change cannot close.
3. **Query: drop English and Spanish function words before the OR** (a follow-up for the owner of
   `memory-search/query.ts`, `m1-index`, and for `m3-handoff`, whose query is a whole work item). It
   is the largest effect measured: +5, +5 and +3 questions out of 30, with no index change. The stop
   list used here is in §1.3; it should be a small constant in `query.ts`, not a dependency, and
   tested with a Spanish and an English question. It is a first cut: some of its words (`no`, `can`,
   `will`) are content in other contexts, so a real list wants its own check.
4. **Tell agents to ask in English.** The entries are English by rule, and a Spanish question finds
   them only through loanwords (§2.4.5). The `memory_search` tool description (`m2-mcp`) should say
   that the query is keywords in English. This costs nothing and covers the case the stemmers cannot.
5. **Keep entries small.** The index is better on entry-sized text than on whole documents (§2.4.6).
   `m1-index` makes one entry of each memory file and rule, and these can run long; splitting a file
   longer than a few thousand characters at its headings is worth trying against real files, which
   this spike did not measure.

## 5. The CLI's auto-memory, and what it loads

CLI in use: `claude --version` prints **2.1.327 (Claude Code)**, installed in
`~/.local/share/claude/versions/2.1.327`. Source: [Claude Code memory](https://code.claude.com/docs/en/memory),
read on 2026-12-17. The page carries no date; it mentions behaviour up to v2.1.347, so some of it is
newer than the CLI in use, and the binary of 2.1.327 does contain the names the page uses
(`autoMemoryDirectory`, `autoMemoryEnabled`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`,
`CLAUDE_CODE_PROJECT_DIR_NAME`). **No turn was run to measure the load limits**; the limits below are
the page's.

### 5.1 Where it lives

- The page: "Each project gets its own memory directory at `~/.claude/projects/<project>/memory/`";
  `<project>` "is derived from the git repository", so "all worktrees and subdirectories within the
  same git repository share one auto memory directory". Files are machine-local: "not shared across
  machines or cloud environments".
- Observed on this machine: the key is the absolute path with every character that is not a letter
  or a digit turned into `-` (`/home/yeyo/Escritorio/repos/projects/claudio` is
  `-home-yeyo-Escritorio-repos-projects-claudio`), the same rule as `memoryKeyOf` in
  `memory-search/sources.ts`. Eight project keys under `~/.claude/projects/` have a `memory/`
  directory. This spike's own session ran in a worktree: its transcript is in its own key
  (`…-claudio--claude-worktrees-1de8962a-m4-s5`), which has no `memory/`, and the memory it was handed
  came from the repository's directory (`…-claudio/memory`). Transcripts follow the working
  directory; memory follows the repository.
- **Per `CLAUDE_CONFIG_DIR`:** the page does not say that the variable moves the auto-memory
  directory. It says `CLAUDE_CODE_PROJECT_DIR_NAME`, set beside `CLAUDE_CONFIG_DIR`, replaces
  `<project>` under `<config dir>/projects/` (v2.1.234 or later), which reads as the config directory
  being the base. That is an inference from the page, not a stated rule, and it was not run.
- Moving it: `autoMemoryDirectory` in `settings.json` (absolute or `~/…`, any settings scope;
  honoured from a project's settings only under the same workspace-trust rule as hooks).
  Switching off: `autoMemoryEnabled: false`, or `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`; on by default in
  local sessions; `/memory` toggles it and opens the folder.

**What Claudio's accounts do to it, against the plan.** The plan (§6.0) says the multi-account setup
"splits that directory per account today". For accounts Claudio makes, it does not.
`packages/accounts/src/dirs.ts` lists `projects` among `HISTORY_ITEMS`, "always linked, whatever the
mode", and both account directories on this machine have `projects -> /home/yeyo/.claude/projects`.
So **every Claudio-managed account reads and writes the same auto-memory directory**, and a chat that
changes account keeps its memory. The split holds only for a `CLAUDE_CONFIG_DIR` made by hand, or one
whose `projects/` is a real directory. The user-level files are different: `CLAUDE.md`, `rules`,
`settings.json` and `skills` are `CONFIG_ITEMS`, linked according to the account's configuration mode
(both accounts here link `CLAUDE.md` and `settings.json`; neither has a `rules/` directory, because
`~/.claude` has none).

### 5.2 What it loads at the start of a session

From the page:

| What | Where | Loaded |
| --- | --- | --- |
| `MEMORY.md` of the auto-memory directory | `…/memory/MEMORY.md` | at start: "the first 200 lines or 25KB … whichever comes first"; the rest is dropped on the next load |
| Topic files of that directory | `…/memory/*.md` | **not** at start; Claude reads them on demand with its file tools, so the index line is what makes it read one |
| User `CLAUDE.md` | `~/.claude/CLAUDE.md`, or `CLAUDE.md` in `CLAUDE_CONFIG_DIR` | at start |
| User rules | `~/.claude/rules/`, or `$CLAUDE_CONFIG_DIR/rules/` | at start (without `paths` frontmatter) |
| Project `CLAUDE.md` | `./CLAUDE.md` or `./.claude/CLAUDE.md`, and the same in each parent directory up to (not including) the root | at start, concatenated from the highest directory down; `CLAUDE.local.md` after `CLAUDE.md` |
| Project rules | `.claude/rules/**/*.md` | at start without `paths`; with `paths` frontmatter, when Claude reads, writes or edits a matching file |
| `CLAUDE.md` of a subdirectory | below the working directory | on demand, once Claude touches a file there |
| Managed policy | `/etc/claude-code/CLAUDE.md` on Linux | at start, before the others |

Also: `@path` imports to four hops; a `CLAUDE.md` over 4 MiB is skipped; files over 200 lines "may
reduce adherence"; project-root `CLAUDE.md` is re-read from disk after `/compact`.

**One caveat for a delivery that writes the user-level files** (§6.0): the page says that with
`CLAUDE_CONFIG_DIR` set, "instruction files in `~/.claude` can stop loading in v2.1.347 or later",
and gives `@~/.claude/CLAUDE.md` in `$CLAUDE_CONFIG_DIR/CLAUDE.md` as the fix. The CLI in use (2.1.327)
is older, and Claudio's accounts link the file rather than import it, so nothing breaks today; but the
behaviour is a reason to check the user-level `CLAUDE.md` of an account after each CLI update across
that version.

### 5.3 What it means for the plan

- **Delivery of a user memory entry to a device's auto-memory (§6.0)**: write the entry as a topic
  file, and add its one-line pointer to `MEMORY.md` within the first 200 lines or 25 KB, or the CLI
  never learns it exists. Claudio is then the author of those lines and must keep the index inside
  the limit itself.
- **The index (`m1-index`) reads `memory/*.md` of one real directory** once, because the accounts'
  `projects/` is the same one. That holds for the accounts Claudio makes; for a hand-made config
  directory it reads each, as built.
- **A worktree's project** has its memory in the repository's directory, not its own key. The index
  associates a memory directory with `encodeProjectId(path)` of a project; a project that is a
  worktree must be resolved to its repository's common directory (decision
  `project-identity-common-dir`) to find it. Worth a test in `m1-index`'s area.

## 6. What this does not show

- **30 questions, one author.** The questions were written by the agent that read the documents, so
  they lean on the documents' own vocabulary more than an unprepared person would. The same set was
  used for every engine, so the comparison is fair, but absolute numbers are generous.
- **No Spanish text.** The journal is empty and the records are English. Whether a Spanish stemmer
  helps a Spanish person's own notes is untested; the evidence here is only that on English entries
  it does nothing. If Spanish entries become common (the person's own words in work items and
  comments are indexed), run this again over them.
- **Documents, not memory.** The corpus is `docs/`, which is longer and more structured than the
  journal and memory files the index holds. The sections corpus is the nearest stand-in.
- **FTS5 without the product's boosts**, and Tantivy at its default BM25 parameters. The IDF and
  length-normalisation explanation of §2.4.3 is a hypothesis; only the zero score of a common word is
  measured.
- **Not done from the row's wider spike text (§10):** rendering a user memory entry from one device
  into the other's memory files needs two devices and the delivery design of phase 3.

## Related

[[accounts.md]] · [[reports/account-config-spikes.md]] · [[decisions/project-identity-common-dir.md]] ·
[[decisions/english-technical-language.md]] · [[lessons.md]]
