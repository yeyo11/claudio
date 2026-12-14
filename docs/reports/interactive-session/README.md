---
created_at: 2026-12-14T23:41:58.215579324Z
updated_at: 2026-12-14T23:41:58.215579324Z
tags:
    - spike
    - interactive-session
    - one-rule
    - claude-code
    - hooks
---
# Interactive session spike: code and results

The code and the summarised results of the spike behind
[decisions/interactive-session-mode.md](../../decisions/interactive-session-mode.md), run on
2026-12-14/15 against Claude Code 2.1.334 (one early run went out on 2.1.347, see the decision's
"Incidents"). The findings are in the decision; this folder keeps what they were measured with, so
they can be rerun. It is not part of the workspace and nothing in the product imports it.

- `spike/session.mjs`: an interactive `claude` in a PTY (the repo's `node-pty`), every hook event
  injected through `--settings` and forwarded to a Unix socket by `spike/hook.mjs`, the transcript
  JSONL tailed every 20 ms. Input is bracketed paste + Enter. The PTY output is drained and counted,
  never parsed; `SPIKE_SCREEN_DUMP` writes it to a file for the investigator only (to learn what a
  stuck start was showing), and no measurement reads it.
- `spike/run.mjs`: the scenarios (`input`, `conversation`, `interrupt`, `lifecycle`, `plan`,
  `features`, `codemode`, `endconv`, `firstprompt`, `modelswitch`).
- `spike/probe.mjs`: start, wait, stop; `SPIKE_PROBE_KEYS` stands for the person answering a
  one-time dialog by hand (used once, for Code Mode's consent).
- `spike/analyze.mjs`: transcript lag behind the hooks, per kind of fact, and the conversation
  rebuilt from the transcript alone.
- `results/`: the `*.result.json` of the scenarios and `analysis.txt` (the output of `analyze.mjs`
  over each run). The raw event logs are not kept: they hold the CLI's request blobs and the scratch
  account's identifiers.

Rerun, in a scratch directory and never in a real `CLAUDE_CONFIG_DIR`:

```bash
cd docs/reports/interactive-session/spike
SPIKE_ROOT=/tmp/is-spike SPIKE_CREDENTIALS=<a .credentials.json whose token is valid for hours> \
  SPIKE_ONBOARDED=1 node run.mjs input conversation interrupt
node analyze.mjs /tmp/is-spike/results/conversation.events.jsonl
```

Copy credentials only from a config dir whose access token is still valid for the length of the run:
an expired one is refreshed inside the scratch dir, which rotates the source's refresh token.

## Related

[[decisions/interactive-session-mode.md]] · [[cli-surfaces.md]] · [[providers.md]] · [[guards.md]]
