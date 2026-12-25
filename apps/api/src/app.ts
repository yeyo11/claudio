import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import compress from '@fastify/compress';
import cors from '@fastify/cors';
import etag from '@fastify/etag';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import type { Core } from '@claudio/core';
import { deliberate } from './errors.ts';
import { enforceHeadless, headlessNotFound } from './headless.ts';
import { allowedOrigin, warnWildcardIgnored } from './origins.ts';
import { registerOpenApi } from './openapi/plugin.ts';
import { RequestLog, reported } from './request-log.ts';
import { keepLogLines, registerTelemetry } from './telemetry.ts';
import { registerSecurity } from './security.ts';
import { assetName, findPreviousAsset, namesFile, previousAssetDirs, requestPath } from './web-assets.ts';
import { chatRoutes } from './routes/chats.ts';
import { openAiRoutes } from './routes/openai.ts';
import { ClientToolRegistry, openAiStubRoutes } from './routes/openai-tools.ts';
import { configRoutes } from './routes/config.ts';
import { connectorRoutes } from './routes/connectors.ts';
import { appSettingsRoutes } from './routes/app-settings.ts';
import { telemetryRoutes } from './routes/telemetry.ts';
import { settingsStateRoutes } from './routes/settings-state.ts';
import { spendRoutes } from './routes/spend.ts';
import { dashboardLayoutRoutes } from './routes/dashboard-layout.ts';
import { tunnelRoutes } from './routes/tunnel.ts';
import { meRoutes } from './routes/me.ts';
import { sharedProjectRoutes } from './routes/shared-projects.ts';
import { meshCoordinationRoutes } from './routes/mesh-coordination.ts';
import { meshTrackerRoutes } from './routes/mesh-trackers.ts';
import { deviceRoutes } from './routes/devices.ts';
import { lanRoutes } from './routes/lan.ts';
import { metaRoutes } from './routes/meta.ts';
import { eventRoutes } from './routes/events.ts';
import { flowRoutes } from './routes/flow.ts';
import { journalRoutes } from './routes/journal.ts';
import { lessonRoutes } from './routes/lessons.ts';
import { memoryRoutes } from './routes/memory.ts';
import { orchestrationRoutes } from './routes/orchestrations.ts';
import { pluginRoutes } from './routes/plugins.ts';
import { projectRoutes } from './routes/projects.ts';
import { pushRoutes } from './routes/push.ts';
import { securityRoutes } from './routes/security.ts';
import { forwardRoutes } from './routes/forward.ts';
import { InProcessClaimStore, serveForwardedRequests } from './routes/forwarded.ts';
import { guardRoutes } from './routes/guards.ts';
import { myDeviceRoutes, myDevicesChannelRoutes } from './routes/my-devices.ts';
import { deviceViewRoutes } from './routes/device-views.ts';
import { placementRoutes } from './routes/placement.ts';
import { deviceCopyRoutes } from './routes/device-copies.ts';
import { scheduleRoutes } from './routes/schedules.ts';
import { supervisorRoutes } from './routes/supervisor.ts';
import { decisionRoutes } from './routes/decisions.ts';
import { providerRoutes } from './routes/providers.ts';
import { accountRoutes } from './routes/accounts.ts';
import { changeRequestRoutes } from './routes/change-requests.ts';
import { hostRoutes } from './routes/hosts.ts';
import { setupRoutes } from './routes/setup.ts';
import { trackerRoutes } from './routes/trackers.ts';
import { systemRoutes } from './routes/system.ts';
import { serverUpdateRoutes } from './routes/server-update.ts';
import { teamRoutes } from './routes/team.ts';
import { evalRoutes } from './routes/evals.ts';
import { harnessRoutes } from './routes/harnesses.ts';
import { toolPresetRoutes } from './routes/tool-presets.ts';
import { uploadRoutes } from './routes/uploads.ts';
import { workspaceRoutes } from './routes/workspaces.ts';
import { workItemRoutes } from './routes/work-items.ts';
import { projectDocsRoutes } from './routes/project-docs.ts';
import { documentRoutes } from './routes/documents.ts';
import { assistantRoutes } from './routes/assistant.ts';
import { webhookRoutes } from './routes/webhooks.ts';
import { terminalRoutes } from './routes/terminals.ts';
import { SOCKET_OPTIONS } from './terminal-socket.ts';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * What the UI bundle is allowed to load and who is allowed to frame it.
 *
 * The panel keeps its bearer token in `localStorage`, so an XSS anywhere — here or in a
 * dependency we did not write — would be a token theft. Everything the bundle needs is
 * same-origin, which makes the policy cheap: the one inline script `index.html` carries (the
 * theme stamp, which has to run before first paint) is allowed by the hash of what is actually on
 * disk, so an injected script has nothing to hide behind.
 *
 * `style-src` keeps `'unsafe-inline'`: Vite's build has no nonce to hand out, and the way in from
 * there is a defacement, not the token — `img-src` and `font-src` already deny CSS the
 * off-origin fetch it would need to send anything anywhere.
 */
function contentSecurityPolicy(indexHtml: string): string {
  const inlineScripts = [...indexHtml.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  const hashes = inlineScripts.map((match) => `'sha256-${createHash('sha256').update(match[1] ?? '', 'utf8').digest('base64')}'`);
  return [
    "default-src 'self'",
    ["script-src 'self'", ...hashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    // Attachments are served from here; a preview before the upload lands is a blob, an icon a data URI
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    // The media viewer draws a PDF from the bytes it fetched (`MediaViewer`), which is a blob of ours
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** `frame-ancestors` is the one browsers honour; `X-Frame-Options` is for whatever does not. */
function uiHeaders(webDist: string): Record<string, string> {
  const index = join(webDist, 'index.html');
  return {
    'Content-Security-Policy': contentSecurityPolicy(existsSync(index) ? readFileSync(index, 'utf8') : ''),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  };
}

/**
 * A URL as the logs may keep it. A socket's ticket and the streams' `?token=` are credentials, and
 * Fastify logs `req.url`: a line that kept them would hand them to whoever reads the log.
 */
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:ticket|token)=)[^&#]*/g, '$1[redacted]');
}

export interface AppOptions {
  logLevel?: string;
  /** Where the log lines go instead of stdout: for tests that read what the server says */
  logStream?: { write(line: string): void };
  /** Built UI to serve; skipped when the directory does not exist */
  webDist?: string;
  /** For tests that look into the OpenAI surface's client-tool sessions; one of its own when absent */
  clientTools?: ClientToolRegistry;
  /** For tests that enumerate the routes: sees each one as its plugin registered it, before the profile does */
  onRoute?: (route: RouteOptions) => void;
}

export async function buildApp(core: Core, options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: options.logLevel ?? process.env.LOG_LEVEL ?? 'info',
      ...(options.logStream ? { stream: options.logStream } : {}),
      serializers: {
        // Fastify's own shape, with the credentials in the URL taken out
        req: (req) => ({ method: req.method, url: redactUrl(req.url), host: req.host, remoteAddress: req.ip, remotePort: req.socket?.remotePort }),
      },
      hooks: keepLogLines(core),
    },
    logController: new RequestLog(),
    // The event stream is a hijacked, never-ending response: without this a browser tab left open
    // keeps close() waiting until the orchestrator SIGKILLs the process
    forceCloseConnections: true,
  });

  if (options.onRoute) app.addHook('onRoute', options.onRoute);
  // Before any route: a headless Claudio serves the routes of docs/plans/headless-image.md (D1) only,
  // and every other one is hidden where it is registered, so no plugin needs to know the profile
  const headless = core.profile === 'headless';
  if (headless) {
    enforceHeadless(app);
    headlessNotFound(app);
  }

  // The UI never needs CORS: in dev it goes through the Vite proxy and in production it is served
  // from this same origin. Enable it only for external browser clients, and from the same list
  // the hijacked streams read, so there is one answer to who may read this API.
  if (process.env.CLAUDIO_CORS_ORIGIN) {
    await app.register(cors, { origin: (origin, cb) => cb(null, allowedOrigin(origin, core.security.mode) !== null) });
  }

  // Before any plugin, so its routes and their own error handlers are covered too
  registerTelemetry(app, core);

  // Core throws plain Errors for bad input / missing things; map them to 4xx instead of 500.
  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const refusal = deliberate(err);
    // A refusal's status is its type's (`statusCode`: `NotFoundError` is 404), never its wording
    const status = err.statusCode ?? (refusal ? 400 : 500);
    // A bug here is ours to find: a 400 nobody logs is a server fault blamed on the caller
    if (!refusal || status >= 500) {
      app.log.error({ err, url: redactUrl(req.url) }, 'request failed');
      reported.add(req);
    }
    // A server fault's message stays inside unless it was written for the person (`expose`)
    const exposed = (err as { expose?: unknown }).expose === true;
    // A refusal a client acts on by its kind (why no pull request can be opened) names it as a code
    const reason = refusal && status < 500 ? (err as { reason?: unknown }).reason : undefined;
    // A review that was only partly posted names its post, which the person publishes or discards
    const postId = refusal && status < 500 ? (err as { postId?: unknown }).postId : undefined;
    void reply.status(status).send({
      error: status >= 500 && !exposed ? 'internal error' : err.message,
      ...(typeof reason === 'string' ? { code: reason } : {}),
      ...(typeof postId === 'string' ? { postId } : {}),
      // The first line the tracker's CLI answered with (redacted in core), shown under Claudio's sentence
      ...(refusal && status < 500 && typeof (err as { detail?: unknown }).detail === 'string' ? { detail: String((err as { detail?: unknown }).detail) } : {}),
    });
  });

  // Core has no logger of its own, and a push that cannot be delivered is a log line rather than
  // an exception thrown into the event path. This is where that line goes.
  core.push.log = (line) => app.log.warn({ scope: 'push' }, line);

  // First of all the hooks: a refused upgrade must not leave its socket open. Once a request has
  // asked to upgrade, Node stops tracking its socket, so `forceCloseConnections` never reaches one
  // that got an HTTP answer (401, 403, 405, 421…) and `close()` would wait for it for ever.
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers.upgrade === undefined) return;
    reply.raw.once('finish', () => req.raw.socket.destroy());
  });

  // Before every route: the guard must also cover the OpenAPI document
  // Requests mounted in-process (another device's, and an aggregated view's own part) carry their actor in a one-use claim
  const inProcess = new InProcessClaimStore();
  const guard = registerSecurity(app, core, inProcess);
  warnWildcardIgnored(app.log, core.security.mode);

  // The terminal's byte stream. Registered before the routes so each socket route is seen as one;
  // the sockets are closed with the server, whether or not their peer answers the handshake.
  // Headless opens no terminal, so it has no sockets at all
  if (!headless) {
    await app.register(websocket, {
      options: SOCKET_OPTIONS,
      preClose(done) {
        for (const client of this.websocketServer.clients) client.terminate();
        done();
      },
    });
  }

  // The lists are JSON whose keys repeat on every row, so they shrink to a fifth or less; that is
  // what a phone behind the tunnel feels. The event streams are hijacked replies, which no hook
  // sees, so they stay uncompressed and flush each event as it is written. The tag is computed on
  // the JSON before it is compressed, and is weak because the bytes sent depend on the encoding
  await app.register(etag, { weak: true });
  await app.register(compress);

  // The panel sends the person's language with every request: the chats Claudio starts on its own
  // later, with no request behind them (the flow's runs), are titled in it. After the guard, so only
  // an allowed caller sets it
  app.addHook('onRequest', async (req) => core.noteLanguage(req.headers['accept-language']));

  await registerOpenApi(app, (await core.system()).version);

  await app.register(
    async (api) => {
      // Every answer here is someone's own data and changes at any moment: a browser may keep a
      // copy, but asks with its tag each time, and an unchanged list comes back as an empty 304
      api.addHook('onSend', async (req, reply, payload) => {
        if (req.method === 'GET' && !reply.hasHeader('cache-control')) void reply.header('cache-control', 'private, no-cache');
        return payload;
      });
      await api.register(systemRoutes, { core });
      await api.register(serverUpdateRoutes, { core });
      await api.register(securityRoutes, { core });
      await api.register(guardRoutes, { core });
      await api.register(projectRoutes, { core });
      await api.register(workItemRoutes, { core });
      await api.register(teamRoutes, { core });
      await api.register(evalRoutes, { core });
      await api.register(harnessRoutes, { core });
      await api.register(flowRoutes, { core });
      await api.register(documentRoutes, { core });
      await api.register(projectDocsRoutes, { core });
      await api.register(assistantRoutes, { core });
      await api.register(chatRoutes, { core });
      await api.register(eventRoutes, { core });
      await api.register(orchestrationRoutes, { core });
      await api.register(configRoutes, { core });
      await api.register(toolPresetRoutes, { core });
      await api.register(appSettingsRoutes, { core });
      await api.register(telemetryRoutes, { core, guard });
      await api.register(settingsStateRoutes, { core });
      await api.register(spendRoutes, { core });
      await api.register(dashboardLayoutRoutes, { core });
      await api.register(tunnelRoutes, { core });
      await api.register(lanRoutes, { core });
      // The person and their devices, over the mesh daemon (docs/people.md)
      await api.register(meRoutes, { core });
      await api.register(deviceRoutes, { core });
      // Projects shared with other people through the mesh (docs/mesh-shared-projects.md)
      await api.register(sharedProjectRoutes, { core });
      // Claims, messages between agents and the wake policy in shared projects (docs/mesh-coordination.md)
      await api.register(meshCoordinationRoutes, { core });
      // The private space between the person's own devices (docs/my-devices-channel.md)
      await api.register(myDevicesChannelRoutes, { core });
      await api.register(meshTrackerRoutes, { core });
      // My devices together, and the gateway to them over the mesh (docs/mesh-devices.md); headless runs no mesh routes
      if (!headless) {
        await api.register(myDeviceRoutes, { core });
        await api.register(deviceViewRoutes, { core, root: app, claims: inProcess });
        await api.register(forwardRoutes, { core, guard });
        await api.register(placementRoutes, { core });
        // The chats of my devices that are off: served to the others, kept and continued here (docs/plans/chats-across-devices.md)
        await api.register(deviceCopyRoutes, { core });
      }
      await api.register(metaRoutes, { core });
      await api.register(pluginRoutes, { core });
      await api.register(connectorRoutes, { core });
      await api.register(memoryRoutes, { core });
      await api.register(journalRoutes, { core });
      await api.register(lessonRoutes, { core });
      await api.register(uploadRoutes, { core });
      await api.register(workspaceRoutes, { core });
      await api.register(scheduleRoutes, { core });
      await api.register(supervisorRoutes, { core });
      await api.register(decisionRoutes, { core });
      await api.register(providerRoutes, { core });
      await api.register(accountRoutes, { core });
      await api.register(hostRoutes, { core });
      await api.register(trackerRoutes, { core });
      await api.register(setupRoutes, { core });
      await api.register(changeRequestRoutes, { core });
      await api.register(pushRoutes, { core });
      await api.register(webhookRoutes, { core });
      await api.register(terminalRoutes, { core, guard });
      // Its own context: OpenAI's error shape, its 404 and its hooks stay under /api/v1
      // The client-tool sessions: the /v1 routes drive them, the stub server the CLI calls reads them
      const clientTools = options.clientTools ?? new ClientToolRegistry();
      await api.register(openAiRoutes, { core, prefix: '/v1', clientTools });
      await api.register(openAiStubRoutes, { core, registry: clientTools });
    },
    { prefix: '/api' },
  );

  // The person's other devices reach this one's routes as `device:<id>`
  if (!headless) serveForwardedRequests(app, core, inProcess);

  // In production the API also serves the built UI (single container, single port).
  // Headless has no web UI, whatever folder the environment names
  const webDist = resolve(options.webDist ?? process.env.CLAUDIO_WEB_DIST ?? resolve(here, '../../web/dist'));
  if (!headless && existsSync(webDist)) {
    const headers = Object.entries(uiHeaders(webDist));
    await app.register(fastifyStatic, {
      root: webDist,
      setHeaders: (reply) => {
        for (const [name, value] of headers) void reply.header(name, value);
      },
    });
    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith('/api')) return reply.status(404).send({ error: 'route not found' });
      const path = requestPath(req.url);
      if (path !== null && namesFile(path)) {
        // A page from before an update asks for its own hashed files: the builds kept next to this
        // one still have them. Any other missing file is a 404, never the shell: a script answered
        // with index.html is what Safari reports as "'text/html' is not a valid JavaScript MIME type"
        const name = assetName(path);
        const dir = name === null ? null : await findPreviousAsset(await previousAssetDirs(core.config.dataDir, webDist), name);
        if (name !== null && dir !== null) return reply.sendFile(name, dir, { maxAge: '1y', immutable: true });
        return reply.status(404).type('text/plain; charset=utf-8').send('Not found');
      }
      return reply.sendFile('index.html');
    });
  }
  return app;
}
