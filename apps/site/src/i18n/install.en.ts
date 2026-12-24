import type { InstallCopy } from '../install/copy.ts';

/**
 * The install page's copy. Everything here is read from the repository's README and its deploy,
 * desktop, update and security guides; a sentence that the repository does not say is not here.
 */
export const installCopy: InstallCopy = {
  toc: 'On this page',
  need: {
    title: 'What you need first',
    items: [
      {
        title: 'The desktop app',
        text: 'Linux on x86_64: there is no arm64 build. Claude Code installed and signed in on the same machine. Claudio uses that login and your `~/.claude`, and never asks for a token.',
      },
      {
        title: 'From source',
        text: 'The same Claude Code, signed in and on your `PATH`, plus Node 22 or later and pnpm 10.',
      },
      {
        title: 'Docker, Compose and Kubernetes',
        text: 'Nothing on the host but Docker, or the cluster. The image carries Claude Code, pinned to the version Claudio was written for, with `gh` and `glab` beside it. You sign in to Claude from the app once it runs.',
      },
      {
        title: 'macOS and Windows',
        text: 'There is no macOS or Windows app. Docker is the way there: run the image and open Claudio in your browser.',
      },
    ],
    claudeCode: 'Claude Code is not installed yet? This is the installer’s own line for it. Run `claude` once afterwards to sign in.',
  },
  choose: {
    title: 'Where should it run?',
    items: [
      { way: 'script', label: 'On my Linux desktop', text: 'The desktop app, in one command. It uses your own Claude Code login.' },
      { way: 'docker', label: 'On a server, or on another operating system, with Docker', text: 'One container with everything inside. Compose and a TLS proxy are further down.' },
      { way: 'headless', label: 'Next to a project, as its API only', text: 'The headless image: no web app, a daily spend cap, one per project.' },
      { way: 'helm', label: 'On Kubernetes', text: 'The Helm chart in the repository.' },
      { way: 'source', label: 'To hack on it', text: 'A checkout with the API and the web app in watch mode.' },
    ],
  },
  rows: {
    runs: 'What it leaves running',
    open: 'How to open it',
    update: 'How to update it',
    remove: 'How to remove it',
    details: 'The whole story',
  },
  ways: {
    script: {
      title: 'The one-line script',
      intro:
        'It downloads the latest release and picks the format that suits your system: the AppImage under `~/.local`, where it needs no password, or the `.deb` through the signed apt repository on the Debian and Ubuntu hosts that restrict the AppImage’s sandbox, such as Ubuntu 24.04 and later. On a system that already has the package, a second run updates it instead of installing a second copy. The AppImage is checked against the release’s signed manifest before it is installed.',
      captions: {
        main: 'Install the latest release.',
        version: 'A release other than the latest, by its tag; replace `vX.Y.Z`. The script’s options go after `bash -s --`.',
        appimage: 'The AppImage, wherever this runs.',
        deb: 'The `.deb` through the apt repository, wherever this runs.',
      },
      runs: 'Nothing. The app starts when you open it, and it leaves a menu entry and a `claudio` command.',
      open: 'From the applications menu, or run `claudio`. The window starts its own server, which listens only on this machine.',
      update:
        'Settings → General → Updates, or Help → Check for updates… in the app. Most releases update Claudio itself without a password and without replacing the app. On the `.deb`, apt updates the app.',
      remove: 'The same script with `--uninstall` removes the AppImage, its menu entry and its link, and the package when the `.deb` was installed. Your data in `~/.config/Claudio` and `~/Claudio` stays.',
    },
    appimage: {
      title: 'The AppImage by hand',
      intro:
        'Every release carries a `Claudio-<version>-x86_64.AppImage` on its GitHub releases page. It mounts itself with FUSE, which needs `/dev/fuse` and `fusermount3`, present on current desktops; without FUSE, run it with `--appimage-extract-and-run`. Ubuntu 24.04 and later restrict unprivileged user namespaces, and Chromium’s sandbox cannot start inside an AppImage in a user folder there: take the `.deb`. Claudio never starts without the sandbox.',
      captions: { main: 'Make the file executable and run it.' },
      runs: 'Nothing: the file is the app.',
      open: 'Run the file again, or point a launcher at it.',
      update:
        'The app updates itself from Settings → General → Updates and replaces the file in place. A copy you downloaded under a versioned name is replaced by a file under the new version’s name, so a launcher or a shortcut has to be pointed at it.',
      remove: 'Delete the file. Your data in `~/.config/Claudio` and `~/Claudio` stays.',
    },
    deb: {
      title: 'The .deb by hand',
      intro:
        'For Debian and Ubuntu on amd64. It installs to `/opt/Claudio`, links `/usr/bin/claudio` and adds a launcher entry. The package also registers Claudio’s apt repository once, so apt keeps the app up to date from then on; set `CLAUDIO_APT_REPO=off` in `/etc/default/claudio`, or in the environment of the install, to skip that. apt may end with a note that the download was “performed unsandboxed as root”: it is harmless, and installing from `/tmp` avoids it.',
      captions: { main: 'Install the `.deb` you downloaded from the release.' },
      runs: 'Nothing: the package installs the app and a launcher.',
      open: 'From the applications menu, or run `claudio`.',
      update: 'apt installs new versions with the rest of the system’s updates. Claudio itself also updates from Settings → General → Updates, without a password.',
      remove: '`apt remove` removes the package and the apt source it registered; `apt purge` also removes `/etc/default/claudio`. Your data in `~/.config/Claudio` and `~/Claudio` stays.',
    },
    apt: {
      title: 'The signed apt repository',
      intro:
        'Add the repository yourself when you would rather see each step than run a script. It is signed, and its key is trusted for this repository only (`Signed-By`), never through `/etc/apt/trusted.gpg.d`. The same three steps are on the repository’s own page.',
      captions: {
        key: 'Fetch the key and print its fingerprint. It must be {fingerprint} (Ed25519).',
        source: 'Save this as `/etc/apt/sources.list.d/claudio.sources`.',
        install: 'Install.',
      },
      runs: 'Nothing.',
      open: 'From the applications menu, or run `claudio`.',
      update: 'From then on the system’s updater installs new versions of the desktop app with its other updates.',
      remove: 'This removes the apt source too.',
    },
    docker: {
      title: 'Docker',
      intro:
        'The image is `ghcr.io/yeyo11/claudio` for amd64, with `latest`, a tag per release and `edge` from `main`. It carries Claude Code, so no Claude variable is needed. Name all three volumes: a command that names fewer still starts, and replacing the container to update then starts again with empty ones.',
      captions: { main: 'Run the published image.' },
      runs: 'One container, restarted unless you stop it. The port is published on `127.0.0.1` only. A container that is not told how to authenticate makes an owner token on its first start.',
      open: 'Open `http://localhost:8797`, sign in with the owner token from `docker logs claudio`, then sign in to Claude in the setup assistant.',
      update:
        'The app can update itself in a container: Settings → General → Updates downloads a signed server bundle and restarts onto it, with no pull. A release that needs a newer image says so. By hand, pull the image and replace the container, then run the same command as above. Never add `-v` to `docker rm`: it removes the anonymous volumes too.',
      remove: 'Stop and remove the container. The three volumes keep your chats, settings and projects until you delete them yourself.',
    },
    compose: {
      title: 'Docker Compose',
      intro:
        'From a checkout of the repository. The compose file builds the image on your machine and publishes Claudio on `127.0.0.1:8797`; nothing in `.env` needs filling in to start. Set `COMPOSE_PROJECT_NAME` in `.env` before the first start, so the data follows the name and not the folder you ran it from. The `tls` profile adds Caddy on ports 80 and 443 in front of it, for reaching Claudio from another machine.',
      captions: {
        main: 'Clone it, copy the settings and start Claudio alone.',
        env: 'Before the `tls` profile, turn on authentication and name your host in `.env`. The proxy encrypts; it does not authenticate. Behind a proxy, a host that is not allowed answers every call with `421`.',
        tls: 'Start it with the proxy. A real name in `CLAUDIO_DOMAIN` gets a Let’s Encrypt certificate; left as `localhost`, Caddy makes one from its own authority, enough to try it.',
      },
      runs: 'Claudio, restarted unless you stop it. With the `tls` profile, Caddy too, with its certificates in a volume.',
      open: 'Open `http://localhost:8797`, or your domain over HTTPS with the `tls` profile. Unless you set a token in `.env`, the owner token is in `docker compose logs claudio`.',
      update: 'The app can update itself here too, from Settings → General → Updates. From the checkout:',
      remove:
        'Compose’s own down command removes the containers. The named volumes, `claudio_wrapper-data` and `claudio_claude-config` after the folder’s name, keep the data until you delete them, and your projects stay in the `workspace` folder beside the compose file.',
    },
    headless: {
      title: 'The headless image',
      intro:
        'For when Claudio is a project’s AI backend and not a person’s app. The same server answers only the API such a program calls: chats, `/v1`, workspaces, the sign-in and the probes. There is no web app, no terminal, no tunnel and no in-app update, and every chat is confined. Run one per project, each with its own volumes. It refuses to start without `CLAUDIO_DAILY_SPEND_CAP_USD`, and a chat that names no budget gets 1 USD.',
      captions: {
        compose: 'Add it to the project’s compose file, with a token of your own and the spend cap it requires. Replace `<version>` with a release.',
        login: 'Sign the Claude account in, once. It prints the page to open, reads the code without echoing it and waits until the sign-in ends.',
      },
      runs: 'The API on port 8797 of the `claudio` service. `GET /api/ready` answers `200` when it can take work, and `503` with the reason when it cannot. A chat idle for 30 days is deleted, with the CLI’s session file.',
      open: 'There is nothing to open. Your program calls `http://claudio:8797` with the token. `claudio status` says whether the server can take work.',
      update: 'The image is the version, and a new one is a new tag. Change the tag, then:',
      remove: 'Take the service down. The two volumes hold the Claude sign-in and the data; delete them to remove both.',
    },
    helm: {
      title: 'Helm',
      intro:
        'The chart in `deploy/helm/claudio` is a Deployment with one replica, a Service and one PersistentVolumeClaim for the data, the account setup and the workspace. Do not scale it: the SQLite store is shared by the API and the CLI processes it starts. There is no Ingress template. Bring your own, and put the host name it gives the pod in `CLAUDIO_ALLOWED_HOSTS` through the chart’s `env`.',
      captions: { main: 'From a checkout of the repository: make the key that seals the credentials, install the chart and read the owner token from the log.' },
      runs: 'One pod and its Service, on port 8797. `auth.mode` defaults to `auto`, so the first start makes the owner token.',
      open: 'Forward the Service to your machine, then open `http://localhost:8797`.',
      update: 'Raise `image.tag` to a release, not `latest`, and run `helm upgrade`. The claim keeps everything.',
      remove: '`helm uninstall` removes the release and keeps the claim, so the account setup and the transcripts stay until you delete it.',
    },
    source: {
      title: 'From source',
      intro: 'For hacking on Claudio. It needs Node 22 or later, pnpm 10 and a signed-in `claude` on your `PATH`. Authentication is off until you turn it on.',
      captions: { main: 'Clone it and start both servers in watch mode.' },
      runs: 'The API on port 8797 and the web app on port 5181, in that terminal, until you stop them.',
      open: 'Open `http://localhost:5181`.',
      update: 'Pull, then install what changed.',
      remove: 'Delete the checkout.',
    },
  },
  after: {
    title: 'After installing',
    signin: {
      title: 'Sign in to Claude',
      paragraphs: [
        'The first time you open Claudio, the setup assistant says whether Claude Code is found and signed in, and signs in what is missing. On the desktop and from source it uses the login you already have.',
        'In a container, choose Claude account: the assistant opens a link, you approve it and paste the code the page shows. It is the same `claude auth login` you would run on a machine of your own. A pay-per-use API key is the other choice there. On the headless image, `claudio login` does the same from a terminal.',
      ],
    },
    token: {
      title: 'The owner token of a container',
      paragraphs: [
        'A container with no authentication variable makes an owner token on its first start and prints it once in its log: `docker logs claudio`, `docker compose logs claudio` or `kubectl logs deploy/claudio`. It is also kept in `/data/first-run-token` until the first request it authenticates. Paste it on the sign-in screen.',
        'The desktop app and a source install start with authentication off. That is right while the port is bound to `127.0.0.1` and wrong for anything else: before you publish the port, turn on a token in Settings → Access & safety and put a proxy with TLS in front.',
      ],
    },
    phone: {
      title: 'From a phone',
      paragraphs: [
        'A phone installs Claudio as an app and receives push notifications only from a secure origin, `https://` or `localhost`. The way that needs no domain is Tailscale: with it on this machine and on the phone, Settings → Access & safety → Remote access serves Claudio on your tailnet at `https://<machine>.<tailnet>.ts.net:8444`, with a QR code. Turn on authentication first, because it refuses to open without it. Only devices on your tailnet reach it. A public name with TLS in front, as the Compose `tls` profile gives, works too.',
        'Claudio can also listen on the local network, in the same Remote access tab, with a self-signed certificate of its own. The phone warns about it, and there is no installable app and no push on that address.',
        'To install it, open Claudio on the phone. On Android, press Install Claudio in Settings → General → Install, or use the browser’s menu. On an iPhone or iPad, tap Share in Safari and then Add to Home Screen.',
      ],
    },
    next: {
      title: 'Where to go next',
      text: 'Start a new chat in a directory, then import it as a project to get its dashboard, its Tasks board and its team.',
      guides: 'The guides',
      api: 'The API reference',
    },
    docs: 'In the repository:',
  },
};
