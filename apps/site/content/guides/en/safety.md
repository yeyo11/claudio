---
title: Keep Claudio safe, and reach it from your phone
description: Set the guards on agent runs, choose who can open Claudio, use read-only mode and the audit log, and reach Claudio from a phone safely.
order: 150
updated: 2026-12-24
group: safe
---

Most of this guide lives in Settings, **Access & safety**: what stops an agent doing damage, who may open Claudio, and how to reach it from a phone without putting it on the internet.

## Guards on agent runs

Guards are fixed rules that check every tool call before it runs, in any permission mode, **Skip permission checks** included. No model decides: a blocked call gets a reason the agent can read.

| Rule | Blocks |
| --- | --- |
| **Integrity** | Writes to the guard itself and command lines it cannot read |
| **No skipping checks** | `--no-verify` and git config that turns hooks off |
| **No pushing** | `git push`, and `gh` or `glab` commands that create or merge |
| **No destructive commands** | Force pushes, `reset --hard` and recursive deletes outside the worktree |
| **No secrets in files** | Writing a token, key or password into a file |
| **Protect lint and CI configs** | Edits to existing lint, format and CI configs. Off by default |

Where they run:

- **On by default** for orchestration workers, fixers, the integration and the flow's stages: the **Orchestration workers and flow** switch.
- **Opt in** for your own chats, per project: the project's **Settings** tab, **Guards in this project's chats**.
- **Per orchestration**, the launch form's **Guards** row switches guards or single rules off for that graph only.

The **Guards** section also has **Observe only** (records without blocking, for a false positive), **Protected files**, **Try a command** (asks the guard about a call without running it) and **Recent blocks**. A change applies to the next process Claudio starts, not to a CLI already running. A guarded chat shows a **Guards** tag, and a block appears in its transcript as "Guard blocked".

Guards defend against mistakes; they are not a sandbox. Real isolation is the container, the user account and the worktree.

## Choose who can open Claudio

In **Access**, **Authentication mode** is one of three:

- **None**: anyone who reaches the port can use Claudio. This is the default for the desktop app and a source install, which listen on `127.0.0.1` only.
- **Token**: every request carries a bearer token.
- **OIDC**: every request carries a JWT from your identity provider, checked against the **Issuer** and **Audience** you give. Claudio only validates the JWT; it never signs anyone in.

The Docker image is different: a container started with no authentication variable makes an owner token on its first start and turns **Token** on. It prints the token once in `docker logs claudio` and keeps it in `/data/first-run-token` until it is first used.

To turn a token on:

1. In **Token**, press **Generate token**, or **Use my own token…** for one of at least 24 characters.
2. Copy it. Claudio keeps only a hash, so it is shown once.
3. Choose **Token**, press **Save access** and confirm **Turn it on**. This browser stays signed in.

**Rotate token** replaces it at once for everyone. After ten wrong credentials, an address waits from 1 second, doubling up to a minute. If you lose the token, restart the server with `CLAUDIO_AUTH_TOKEN` set to a new value and `CLAUDIO_AUTH_TOKEN_RESET=1`.

Claudio does not terminate TLS. Before you publish the port, put a TLS proxy in front and name its host in **Allowed hosts** (or `CLAUDIO_ALLOWED_HOSTS`): a request for any other name is refused.

## Read-only mode

**Read-only mode**, in **Access**, refuses every write until you switch it off. Answering a permission prompt still works, so a chat someone is watching can be unblocked. Use it to show Claudio without letting anyone change it. `CLAUDIO_READ_ONLY` sets it where Claudio is deployed.

## The audit log

**Audit log** lists every request that changed something, newest first: **When**, **Who**, **Request**, **Result** and **What it did**, in your language. **See the whole log** opens all of it, with filters by path, method and status (`404`, or a class such as `4xx`). Request bodies (prompts, secrets) are never recorded. Writes refused before the caller was known are kept apart under **Refused before identification**, so nobody can push real entries out by flooding the port.

## Reach Claudio from your phone

There are two ways in. Both need **Token** or **OIDC** on first: under **None**, neither opens.

### Through Tailscale

Use this for a phone: its HTTPS address lets the app install and push work.

1. Install Tailscale on this machine and on the phone, both signed in to the same tailnet, with MagicDNS and HTTPS certificates on.
2. Go to **Remote access** and press **Open tunnel**. The state moves from opening and checking to open.
3. Scan the QR code, or open the address, `https://<machine>.<tailnet>.ts.net:8444`, on the phone, and sign in with your token once.

**Open the tunnel when Claudio starts** is off by default. **Port on the tailnet name** changes 8444. Only devices on your tailnet reach the address. If Tailscale refuses the change, run `sudo tailscale set --operator=$USER` once.

### On the local network

The **On the local network** card's **Listen on the local network** switch serves Claudio at `https://<address>:8791` with a self-signed certificate. The desktop app listens there by default once a token or OIDC is on. A source install starts with it off; the Docker image keeps it off unless whoever runs it sets `CLAUDIO_LAN=on`. **Interfaces** is **All** by default, which includes a café's Wi-Fi: choose the addresses you mean. A phone's browser warns about the certificate (compare the **Certificate fingerprint** before accepting it) and offers no installable app and no notifications there.

### Install the app on the phone

Open Claudio through Tailscale, then Settings, **General**, **Install**: on Android, press **Install Claudio**; on an iPhone, tap Share and then Add to Home Screen in Safari. For notifications while the app is closed, turn on **Also push to this device** in **Notifications**; on an iPhone, do it from the installed app.

## Limits

- One credential for everyone who holds it: no per-person accounts or permissions.
- Push needs a secure origin: on a plain `http://` address there is no push and no cached shell.
- Through the tunnel, every failed sign-in shares one wait, so a guess from another tailnet device can make your phone wait. Code hosts cannot deliver webhooks there.

Linking your own devices is in [People and devices](/guides/people-and-devices/).
