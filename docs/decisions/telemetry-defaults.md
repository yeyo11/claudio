---
created_at: 2026-12-24T12:00:00Z
updated_at: 2026-12-24T12:00:00Z
tags:
    - decision
    - telemetry
    - privacy
    - release
---
# Decision: error reports on by default, usage counts opt-in

Taken by the owner on 2026-12-23, when the [telemetry plan](../plans/telemetry.md) was settled. The
public notice is [telemetry.md](../telemetry.md).

## Why

0.24.0 shipped a harness engine that did not load in the bundled server
([test-the-bundle.md](test-the-bundle.md)), and the owner learned of it from their own screen.
Claudio is self-hosted and public, and nothing told the project that an installation was failing.

## What was decided

| Question | Decision |
|---|---|
| Default level | `errors`: error and crash reports, the log lines around them, sampled timings. On, with a notice on first run and a switch |
| Usage counts | Opt-in, asked in the first-run notice with the switch off. Aggregated per day, sent without the installation id |
| Headless image | Same default (`errors`), with a log line at every start, since it has no screen. Usage only with `CLAUDIO_TELEMETRY=all` |
| Before the notice is seen | Send from the first start, so an install that never opens its UI is heard |
| Backend | Sentry, free Developer plan, the owner's existing org in the EU region, one project (`claudio`) with the process as a tag |
| Identity | A random UUID per installation, regenerable, on error reports only |
| Off switches | The setting, `CLAUDIO_TELEMETRY`, `DO_NOT_TRACK` and CI. An unreadable settings file means off |

## What was rejected, and why

- **Usage counts on by default.** Counting which features are used is not strictly necessary for the
  service, so ePrivacy asks for consent however anonymous the output is; the Go toolchain moved to
  opt-in over the same question.
- **Holding reports until the notice is seen.** A broken install may never reach a screen.
- **A browser talking to Sentry.** A third party in the page is what people object to most; every
  report goes through the person's own server, which also keeps the CSP at `connect-src 'self'`.
- **A deny-list scrubber.** It keeps every field nobody thought of. Events are rebuilt from an
  allow-list, and messages are matched against Claudio's own templates: keeping "known words" left
  9 of 10 ordinary prompt sentences readable.
- **Native minidumps** (`@sentry/electron`, the Rust SDK). They are memory snapshots that can hold
  prompts and tokens.
- **The Team plan.** Move to it if 5,000 errors a month is not enough; per-key rate limits need the
  Business plan, so the caps are Claudio's own.

## Consequences

- A third party's error message reaches Sentry as `<w>` words; its class, code and stack locate it.
- A fork or a source run sends nothing: the DSN is set at build time.
- A new field or process needs a change to the allow-list in `packages/telemetry/src/event.ts`, its
  canary tests and [telemetry.md](../telemetry.md) in the same pull request.

## Related

[[plans/telemetry.md]] · [[telemetry.md]] · [[decisions/test-the-bundle.md]] · [[deploy.md]]
