import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { ConfigRefusal } from '@claudio/shared';
import { acquireDataDirLock, Core, DataDirLockedError, dataDirFrom, headlessStartProblems, installProcessGuards, loadConfig, MCP_ENTRY_ENV, reportStartFailure, RESTART_EXIT_CODE, tapConsole, type LanRequestHandler, type LanUpgradeHandler } from '@claudio/core';
import { buildApp } from './app.ts';
import { deliberate } from './errors.ts';

export interface StartServerOptions {
  port?: number;
  host?: string;
  /** Built UI to serve; defaults to CLAUDIO_WEB_DIST or the monorepo's apps/web/dist */
  webDist?: string;
  /**
   * Whether a taken port is answered by binding one the system picks (default true, what the
   * desktop shell wants). Off, a taken port is the error it is: `pnpm dev` and a container have a
   * fixed address in front of them, and moving would leave that address pointing at something else.
   */
  portFallback?: boolean;
}

export interface RunningServer {
  /** Base URL with the real bound port (useful when listening on port 0) */
  url: string;
  port: number;
  /**
   * Stops the runs and closes the HTTP server. Parked CLI processes are let go for the next server to
   * adopt, unless `stopWork` asks for every one of them to stop too (the desktop's "Stop all work and quit")
   */
  close(options?: { stopWork?: boolean }): Promise<void>;
}

/**
 * Listens on `port`, and on whatever the operating system hands out when that one is taken.
 *
 * A port asked for by number is a preference and not a promise — the desktop shell remembers the
 * one it used last so the URL stays put between launches, and something else on the machine may
 * hold it today. Refusing to start over that would trade a moving address for no address at all,
 * which is the worse of the two. Port 0 already means "whatever is free", so it has nothing to
 * fall back to, and an error that is not a taken port is a real failure either way.
 */
export async function listenOn(app: FastifyInstance, port: number, host: string, fallback = true): Promise<void> {
  try {
    await app.listen({ port, host });
  } catch (err) {
    if (!fallback || port === 0 || (err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    app.log.warn(`port ${String(port)} is taken; listening on one the operating system picks instead`);
    await app.listen({ port: 0, host });
  }
}

/**
 * What the listener on the local network hands its traffic to: the app's own router, and the main
 * server's `upgrade` event, since `@fastify/websocket` listens for upgrades on `app.server` only
 * (the terminal's socket). Both run the guard, the host allowlist and the routes the main
 * listener runs; the socket is the LAN one, so `req.ip` is the device's (docs/plans/lan-access.md, D1).
 */
export function lanForwarders(app: FastifyInstance): { request: LanRequestHandler; upgrade: LanUpgradeHandler } {
  return {
    request: (req: IncomingMessage, res: ServerResponse) => app.routing(req, res),
    upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      app.server.emit('upgrade', req, socket, head);
    },
  };
}

/**
 * The port running CLIs hold in `CLAUDIO_API_URL` is taken by something else. It stays an
 * `EADDRINUSE` for the entrypoints that already tell a person what holds a port.
 */
export class AdoptedPortTakenError extends Error {
  readonly code = 'EADDRINUSE';
  constructor(port: number, cause: Error) {
    super(`port ${String(port)} is taken, and CLI processes that outlived the last server can reach the API only there: free it, or stop those chats`, { cause });
    this.name = 'AdoptedPortTakenError';
  }
}

/** What a person has to fix, not a fault: another server on the data directory or the port, or a setting refused */
export const refusedStart = (err: unknown): boolean => err instanceof DataDirLockedError || (err instanceof Error && (deliberate(err, 'start') || ['EADDRINUSE', 'EADDRNOTAVAIL', 'EACCES'].includes(String((err as NodeJS.ErrnoException).code))));

/** The one line a headless Claudio has instead of a screen with a notice (docs/plans/telemetry.md, Q2) */
const telemetryBanner = (usage: boolean): string =>
  `Claudio sends anonymous error reports${usage ? ' and usage counts' : ''} to fix defects (no prompts, code, paths or names). ` +
  'See https://github.com/yeyo11/claudio/blob/main/docs/telemetry.md. Turn it off with CLAUDIO_TELEMETRY=off or DO_NOT_TRACK=1.';

/** Creates the core, builds the app and listens. Shared by the CLI entrypoint and the desktop bundle. */
export async function startServer(opts: StartServerOptions = {}): Promise<RunningServer> {
  try {
    return await start(opts);
  } catch (err) {
    // The process ends next, so this is the only moment it can be told
    if (!refusedStart(err)) await reportStartFailure(err);
    throw err;
  }
}

/**
 * The configuration from the environment. What it refuses there (`CLAUDIO_LAN_PORT: '…' is not a
 * port`) is the person's to fix, and says so; anything else it throws is ours.
 */
function settings(): ReturnType<typeof loadConfig> {
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof Error && deliberate(err)) throw new ConfigRefusal(err.message, { cause: err });
    throw err;
  }
}

async function start(opts: StartServerOptions): Promise<RunningServer> {
  const host = opts.host ?? '127.0.0.1';
  // Before anything reads or writes the data directory: a second server on it (one an agent started
  // with this one's CLAUDIO_DATA_DIR in its environment) stops here, with DataDirLockedError
  const lock = acquireDataDirLock(dataDirFrom());
  let core: Core;
  try {
    core = new Core(settings());
  } catch (err) {
    lock.release();
    throw err;
  }
  // A headless Claudio serves programs that hold its token, and refuses to start where that would be
  // unsafe or unbounded (docs/plans/headless-image.md, D4); checked once the guard has read its mode
  if (core.profile === 'headless') {
    const problems = headlessStartProblems({
      authMode: core.security.mode,
      host,
      defaultPermissionMode: core.appSettings.defaultPermissionMode,
      envSpendCapUsd: core.config.dailySpendCapUsd,
    });
    if (problems.length > 0) {
      await core.shutdown();
      lock.release();
      throw new ConfigRefusal(`a headless Claudio does not start: ${problems.join('; ')}`);
    }
  }
  // Read into the guard by now. Every chat, command and check the server starts inherits
  // `process.env`, and the desktop app's secret is not theirs to hold, nor to write to a transcript
  delete process.env.CLAUDIO_DESKTOP_TOKEN;
  delete process.env.CLAUDIO_SECRET_KEY;
  // The owner's token too: a deployment that seeds it here (Docker, Compose, Helm) would otherwise
  // hand it to every chat, which could then do anything the owner can. `config.authEnv` has it now
  delete process.env.CLAUDIO_AUTH_TOKEN;
  let app: Awaited<ReturnType<typeof buildApp>>;
  try {
    app = await buildApp(core, { webDist: opts.webDist });
  } catch (err) {
    lock.release();
    throw err;
  }
  // One chat's or one request's fault is never the server's: logged, and every other chat goes on
  // (2026-10-25: an account removed under a live chat took the whole server down)
  const uninstallGuards = installProcessGuards((line, err) => {
    app.log.error({ err }, line);
    core.telemetryReports.error(err, { area: 'server' });
  });
  // The core writes its warnings with `console`, and they are the lines around a failure
  const untapConsole = tapConsole((level, line) => core.telemetryReports.log(level, line));
  const releaseGuards = (): void => {
    untapConsole();
    uninstallGuards();
  };
  core.startSubsystem('telemetry', () => core.telemetryReports.start());
  if (core.profile === 'headless' && core.telemetryReports.enabled) app.log.info(telemetryBanner(core.telemetry.consent().level === 'all'));
  for (const stray of core.runtime.strays()) {
    app.log.warn(
      `chat ${stray.chatId}: CLI process ${stray.pid} from a previous wrapper is still working on it; ` +
        'it will not be resumed beside that process until it exits or the chat is stopped',
    );
  }

  core.startSubsystem('cliVersionWatch', () => core.cliVersion.startDaily());
  core.startSubsystem('releaseWatch', () => core.release.startDaily());

  const system = await core.system();
  // Installing or signing in in a terminal shows up on its own; the first full detection runs beside start-up
  core.startSubsystem('providersWatch', () => void core.providers.refresh().then(() => core.providers.startWatching()).catch(() => undefined));
  core.startSubsystem('codeHostsWatch', () => void core.hosts.refresh().then(() => core.hosts.startWatching()).catch(() => undefined));
  if (!system.cli.installed) app.log.error(`Claude Code CLI not detected: ${system.cli.error}`);
  // A headless Claudio has no Settings screen: its sign-in is the `claudio login` command (D3)
  else if (!system.auth.loggedIn && core.profile === 'headless') app.log.warn('Claude Code is installed but no account is signed in: run `claudio login` (docker compose exec claudio claudio login).');
  else if (!system.auth.loggedIn) app.log.warn('Claude Code is installed but no account is signed in: open Claudio and sign in under Settings → Claude Code, or set ANTHROPIC_API_KEY.');
  else app.log.info(`Claude Code ${system.cli.version} ready (auth: ${system.auth.tokenSource}, plan: ${system.auth.subscriptionType ?? 'n/a'})`);

  try {
    // CLIs that outlived the last server carry its address in their environment: this one answers
    // there or does not start, since no other port reaches them (docs/plans/survive-restarts.md, t5)
    const held = core.runtime.parked.apiPort();
    const wanted = opts.port ?? 8797;
    if (held !== null && held !== wanted) app.log.warn(`CLI processes from before the restart reach the API on port ${String(held)}; listening there instead of on ${String(wanted)}`);
    await listenOn(app, held ?? wanted, host, held === null ? (opts.portFallback ?? true) : false).catch((err: NodeJS.ErrnoException) => {
      if (held !== null && err.code === 'EADDRINUSE') throw new AdoptedPortTakenError(held, err);
      throw err;
    });
  } catch (err) {
    const ended = core.shutdown();
    await app.close();
    await ended;
    lock.release();
    releaseGuards();
    throw err;
  }

  // Someone who opens the port is told what they just published: this API runs arbitrary commands
  if ((host === '0.0.0.0' || host === '::') && core.security.mode === 'none') {
    app.log.warn(
      `bound to ${host}: this API runs commands on the machine it is on, and nothing is asking for a credential. ` +
        'Whoever reaches the port owns the machine. Set a token (CLAUDIO_AUTH_TOKEN, or the security panel), or bind HOST=127.0.0.1.',
    );
  }

  const { port } = app.server.address() as AddressInfo;
  // A wildcard bind is reachable through loopback; advertise that instead of 0.0.0.0 / ::
  const urlHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  const url = `http://${urlHost}:${port}`;
  core.runtime.apiUrl = `${url}/api`;
  // In a bundle (the container, the desktop app) mcp.mjs sits beside this file; from source it does
  // not, and the core starts the server through tsx instead
  const bundledMcp = fileURLToPath(new URL('./mcp.mjs', import.meta.url));
  if (!process.env[MCP_ENTRY_ENV] && existsSync(bundledMcp)) process.env[MCP_ENTRY_ENV] = bundledMcp;
  // The guard program sits beside it the same way. The name is the one guards/command.ts exports as
  // GUARD_ENTRY_ENV; it is repeated here because that module is not part of this task's base
  const bundledGuard = fileURLToPath(new URL('./guard.mjs', import.meta.url));
  if (!process.env.CLAUDIO_GUARD_ENTRY && existsSync(bundledGuard)) process.env.CLAUDIO_GUARD_ENTRY = bundledGuard;
  // The port it bound to, which is not always the one it asked for; this also opens the tunnel
  // when "start with Claudio" is on
  core.startSubsystem('tunnel', () => core.tunnel.attach(port, urlHost, lock.id));
  // The second listener, on the local network: its servers are created here and closed by
  // `core.shutdown()`, and one that cannot open is a state of its own, never the server's failure
  core.startSubsystem('lan', () => {
    const { request, upgrade } = lanForwarders(app);
    core.lan.attach(request, upgrade);
  });
  let closing: Promise<void> | undefined;
  const close = (options?: { stopWork?: boolean }) => {
    // Only before the first close: one already under way has decided what its chats do
    if (options?.stopWork && !closing) core.runtime.stopWorkAtShutdown();
    closing ??= (async () => {
      const ended = core.shutdown();
      await app.close();
      // The process exits next, and a probe still running would outlive it and keep writing the
      // config home it was started with
      await ended;
      lock.release();
      releaseGuards();
    })();
    return closing;
  };
  // An in-app update ends this process the way SIGTERM does, with the code that has the launcher start it again
  core.serverUpdates.onRestart = async () => {
    await close();
    process.exit(RESTART_EXIT_CODE);
  };
  // A restart of the desktop app (docs/plans/remote-updates.md, D4): the same close, then the code the shell relaunches on
  core.desktopUpdates.onRelaunch = async (code) => {
    await close();
    process.exit(code);
  };
  return { url, port, close };
}
