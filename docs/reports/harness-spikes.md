---
created_at: 2026-12-22T15:00:00Z
updated_at: 2026-12-22T15:00:00Z
tags:
    - report
    - spike
    - harnesses
    - claude-code
    - monorepo
    - instructions
---
# Harness spikes S2 and S3: how Claude Code loads a monorepo's `.claude/`, and whether `/doctor prompt-audit` runs headless

Spikes S2 and S3 of [plans/harnesses.md](../plans/harnesses.md) (§14; §3.2 and §5 lean on S2, §1.4 on
S3), run on 2026-12-22 against the installed CLI, **Claude Code 2.1.353** (`claude --version`). They
answer two questions.

- **S2.** Which parts of a package's `.claude/` and which `CLAUDE.md`/`AGENTS.md` files does the CLI
  load in a pnpm-style monorepo, started at the root or inside a package? The plan's reading was
  right for `CLAUDE.md`, rules and settings, and **wrong for skills, agents and commands**, and it
  missed that **a root `CLAUDE.md`'s `@AGENTS.md` is not resolved from a session started in a
  package** (§3).
- **S3.** Can `/doctor prompt-audit` run under `-p`? **Yes**: it runs, reads the project, proposes a
  diff without applying it, and returns Markdown in `result`. It is not structured (§4).

Everything ran in `/tmp/harness-spikes/` (scratch, deleted afterwards) with `--model haiku`; no
product code and no credential was touched. The whole report cost about 0.15 USD.

## 1. Method

- **Fixture**, a git repository shaped like a pnpm monorepo: `pnpm-workspace.yaml` (`apps/*`), and
  `apps/web`, `apps/api`, `apps/lib`, each with a `package.json` and `src/index.ts`. The root has
  `CLAUDE.md` (`@AGENTS.md` plus a marker), `AGENTS.md`, `.claude/rules/always.md` (no `paths:`),
  `.claude/rules/web-only.md` (`paths: apps/web/**`), one skill, one agent and one command, and
  `.claude/settings.json` (an `env` key and a `PostToolUse` hook on `Edit|Write`). `apps/web` and
  `apps/api` repeat that with their own `CLAUDE.md` (`@AGENTS.md`), `AGENTS.md`, skill, agent,
  command, a rule with `paths: src/**` and a `settings.json`; `apps/lib` has an `AGENTS.md` only.
  Every file carries a unique marker (`ROOT-AGENTS-MARK-A1`, `WEB-PKGRULE-MARK-R2`, …).
- **Evidence** comes from three places: the `system/init` event of `--output-format stream-json`
  (the lists `skills`, `agents`, `slash_commands` the session starts with); what the model says it
  holds in its context (markers, and the `Contents of <path>` headers of the instruction files),
  asked with no tools or after a `Read`; and what the tools and hooks really did (`tool_result`s,
  and a hook script that appends its stdin to a log).
- **Command**, the same for every run (`<dir>` is the repository root or `apps/web`):

```bash
cd /tmp/harness-spikes/mono/<dir>
claude -p --model haiku --output-format stream-json --verbose \
  --permission-mode acceptEdits --allowedTools "Bash(printenv:*)" "Read" "Skill" \
  --setting-sources project,local --debug-file /tmp/harness-spikes/<run>.debug \
  "<prompt>" < /dev/null
```

- **Account.** A fresh `CLAUDE_CONFIG_DIR` has no login (`Not logged in · Please run /login`), so the
  runs kept the session's own config dir and login (never copied or printed), and
  `--setting-sources project,local` kept user settings out. The user-level `CLAUDE.md` still loads
  (it is memory, not a setting), so the model's lists are filtered to the markers and to paths
  outside `/home`. About 20 `claude -p` runs in all.

## 2. Evidence

| Run | Started in | Prompt, in short | Observed |
| --- | --- | --- | --- |
| a | root | no file read; markers | `ROOT-CLAUDE-MARK-K1`, `ROOT-AGENTS-MARK-A1` (the import resolved), `RULE-ALWAYS-MARK-R0`. No `web`/`api` marker, no `web-only` rule. `SPIKE_ROOT=root-settings` set |
| b | root | read, then edit `apps/web/src/index.ts` | adds `WEB-CLAUDE-MARK-K2`, `WEB-AGENTS-MARK-A2`, `WEB-PKGRULE-MARK-R2` (rule `paths: src/**` matched **relative to the package**) and `RULE-WEB-MARK-R1` (the root rule `apps/web/**`). Hooks: `root-hook` and the guarded `root-guarded-web` fired; `web-pkg-hook` did not |
| c | root | read, then edit `apps/api/src/index.ts` | adds `API-CLAUDE-MARK-K2`, `API-AGENTS-MARK-A2`, `API-PKGRULE-MARK-R2`; nothing of web. `root-hook` fired, the web-guarded one did not |
| k | root | read `apps/lib/src/x.ts` (the package has an `AGENTS.md` and no `CLAUDE.md`) | `LIB-AGENTS-MARK-A3` absent |
| d | `apps/web` | no file read; markers and env | `ROOT-CLAUDE-MARK-K1`, `RULE-ALWAYS-MARK-R0`, `WEB-CLAUDE-MARK-K2`, `WEB-AGENTS-MARK-A2`; **`ROOT-AGENTS-MARK-A1` absent**. `printenv SPIKE_PKG` = `web-settings`, `SPIKE_ROOT` empty |
| e | `apps/web` | read and edit `src/index.ts` | adds `RULE-WEB-MARK-R1` and `WEB-PKGRULE-MARK-R2`. Hooks: only `web-pkg-hook` fired, **not** `root-hook` |
| f, h, i, j | `apps/web` | list the `Contents of <path>` headers; is `ROOT-AGENTS-MARK-A1` there? | Headers: root `CLAUDE.md`, root `.claude/rules/always.md`, `apps/web/CLAUDE.md`, `apps/web/AGENTS.md`. **Root `AGENTS.md` absent** in all four variants: `@AGENTS.md` (f), `@./AGENTS.md` (h), an extra `@../../AGENTS.md` in the package's own `CLAUDE.md` (i), and `--add-dir <root>` (j) |
| g | root | same list | root `CLAUDE.md`, root `AGENTS.md`, `always.md`; the answer names the `AGENTS.md` header |
| l | root | read `apps/web/src/index.ts`, then call the `Skill` tool with `web-skill` | `Launching skill: web-skill` |
| m | root | the same call, no read first (control) | `Unknown skill: web-skill` |

The `init` event lists, per start directory (other entries, such as the plugins' and built-ins', left
out):

| Started in | `skills` | `agents` | `slash_commands` |
| --- | --- | --- | --- |
| root | `root-skill` | `root-agent` | `root-skill`, `root-cmd` |
| `apps/web` | `web-skill`, `root-skill` | `web-agent`, `root-agent` | `web-skill`, `root-skill`, `web-cmd`, `root-cmd` |

A hook's stdin (PostToolUse, `Edit`) carries `cwd`, `hook_event_name`, `tool_name` and
`tool_input.file_path` (absolute), so a guard on the path works.

## 3. S2 findings

1. **`CLAUDE.md` and `AGENTS.md` through `@AGENTS.md`: at the start directory, yes.** The root
   `CLAUDE.md` pulls in the root `AGENTS.md`; a package's `CLAUDE.md` pulls in its own `AGENTS.md`
   when the session starts there or touches a file there.
2. **Nested `CLAUDE.md`, its imports and `.claude/rules` load on demand.** They are absent at
   session start and appear once a file under the package is read or edited, for both the root's
   `paths:` rule (`apps/web/**`) and the package's (`src/**`, matched relative to the package's
   own directory).
3. **A session started inside a package loads its ancestors' `CLAUDE.md` and unscoped rules, but not
   the `@AGENTS.md` imported by the ancestors.** The root `CLAUDE.md` text is there; the root
   `AGENTS.md` it imports is not (runs d, e, f). A relative form (`@./AGENTS.md`), an up-level import
   from the package's `CLAUDE.md` (`@../../AGENTS.md`) and `--add-dir <root>` did not change it. The
   cause was not isolated (an import that leaves the start directory is the suspect); the effect is
   what the adapter has to live with.
4. **An `AGENTS.md` with no `CLAUDE.md` beside it is not loaded** (run k), even after a file of the
   package is read. The import is the only road in.
5. **Skills load on demand; agents and commands do not.**
   - At the root, `init` lists the root's skill, agent and command only. Once a file under
     `apps/web` was read, the `Skill` tool ran `web-skill`; without the read it answered
     `Unknown skill` (runs l and m). The model also reported `web-agent` and `web-cmd` in no list
     after that read.
   - Started in `apps/web`, the session lists the package's and the root's skills, agents and
     commands: `.claude/` folders of the start directory and of its ancestors are read at start.
   - So a package's agents and commands are available only in a session started in that package. A
     session at the root never sees them.
6. **Project settings are read only from the start directory.** From `apps/web`, `SPIKE_PKG` was set,
   `SPIKE_ROOT` was not, and the root's hook did not fire (run e); from the root, the package's
   settings and hook were ignored (run b). The plan's lifting of a package hook into the root
   `settings.json` is needed and works: a guarded root hook ran for the `apps/web` edit and stayed
   quiet for `apps/api`, using `tool_input.file_path`. The matching consequence: a session started in
   a package does not run the root's hooks at all, guarded or not.

### What changes in the plan

| Plan text | Reality | Fix |
| --- | --- | --- |
| §3.2, "a subdirectory's `CLAUDE.md`, rules and skills load on demand" | `CLAUDE.md`, rules and skills do; **agents and commands do not** (only from a session started in that package) | §3.2 and §5 say so; the S2 row is marked answered |
| §5, `claude-code` Instructions row: `CLAUDE.md` holding `@AGENTS.md` | Works at the directory a session starts in; **an `AGENTS.md` without a `CLAUDE.md` is never read**, and a root import is not followed from a session started in a package | The adapter writes a `CLAUDE.md` with `@AGENTS.md` for every target that has an `AGENTS.md`; a package part meant to be read from a package session repeats what it needs in its own files |
| §3.2, hooks of a package part go to the root settings | Confirmed, with the new consequence of item 6 | Added to §3.2 |

## 4. S3 findings

- **Commands.** `claude --help` lists no audit command; `claude doctor --help` is the installation
  check only ("Reads settings files in the current directory without a trust prompt"), with no
  option. `/doctor` is also a skill, and `prompt-audit` is its argument:

```bash
cd <repo> && claude -p --model haiku --setting-sources project,local \
  --output-format json "/doctor prompt-audit" < /dev/null
```

- **It runs under `-p`**, exit 0, `subtype: success`, no prompt for anything. On the monorepo fixture
  it answered "no findings" (and listed 7 instruction files, 5 rules, 3 commands, 3 agents and 3
  skills it had read). On a seeded repository (`CLAUDE.md` with two opposite language rules, a
  missing `docs/` path, a retired pinned model and `CRITICAL: YOU MUST ALWAYS …`) it found all four
  and said the contradiction and the pressure wording were findings, in 13 turns for **0.10 USD**
  on haiku.
- **It proposes and does not apply.** It printed a diff and said "Not applied, since the request did
  not ask for edits"; `git status` was clean after.
- **The result is prose, not a schema.** `result` is Markdown: a scope-and-assumptions block, "Top
  findings", a table (`# | Location | Evidence | Pattern | Why obsolete | Confidence | Action`,
  action one of `flag`, `remove`, `rewrite`), diff hunks, and two fixed disclaimers. Parsing the
  table is possible but is a scrape of a format the CLI does not promise, and the one rule asks for
  a documented interface. `--json-schema` was not tried.
- **It reaches for what `-p` denies.** It tried `~/.claude` (user memory, rules), ancestors'
  `CLAUDE.md` outside the repository, and `git log`; `permission_denials` listed six calls and the
  report says what it could not audit. An audit of a harness's output is therefore a project-only
  audit unless the caller allows those reads.
- **Verdict.** Usable as the optional check §1.4 imagines, as a **report shown to a person** (the
  Markdown `result`, plus its cost) and not as a gate: no exit code or field says "findings
  present". A gate would need the table parsed or a prompt written by Claudio on the instruction
  evals' surface.

## 5. Reproducing

The fixture is plain files; every line of §1 is there to rebuild it. Markers are unique per file.
`stream-json` needs `--verbose` under `-p`. `--debug-file` did not log which memory files load, so
the model's `Contents of <path>` list was the evidence for instruction files.

## Related

[[plans/harnesses.md]] · [[plans/instruction-evals.md]] · [[reports/instruction-evals-e0.md]] ·
[[cli-surfaces.md]]
