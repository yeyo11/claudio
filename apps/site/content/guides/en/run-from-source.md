---
title: Run Claudio from source
description: Clone the repository, install it with pnpm and start the API and the web UI on your machine.
order: 90
updated: 2026-12-24
---

Running from source is the way to try a change to Claudio itself, or to use it on a system the
desktop app does not ship for. The other ways to install it are on the [install page](/install/).

## What you need

- Node 22 or later
- pnpm 10
- Claude Code, signed in, as `claude` on your `PATH`

## Clone and start

```bash
git clone https://github.com/yeyo11/claudio && cd claudio
pnpm install
pnpm dev          # API on :8797, UI on :5181
```

The API listens on port 8797 and the web UI on 5181. Open the UI in a browser on the same machine.

## Before you open the port to others

A source install has authentication off until you turn it on. That is right for a port bound to
`127.0.0.1` and wrong for anything else: with `mode: none`, anyone who reaches the port can start a
chat on your account and read every transcript on the machine. Use a token or OIDC, and put a
TLS-terminating proxy in front, before you publish the port.
