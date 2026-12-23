import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '@claudio/core';

/**
 * Harnesses (docs/harnesses.md): the libraries setting, the library's browsing, a project's Harness
 * tab, and plan → consent → execute. Every write is of the `person` class in `ROUTE_DOCS`, so a
 * chat's token never changes the libraries, plans an operation, writes a branch or starts a project:
 * what a harness writes runs in every later session of that repository.
 */
export const harnessRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  const who = (actor: string | null | undefined): string => actor ?? 'local';

  app.get('/harness-libraries', async () => ({ libraries: await core.harnesses.listLibraries() }));

  app.put<{ Body: unknown }>('/harness-libraries', async (req) => ({ libraries: await core.harnesses.replaceLibraries(req.body ?? {}) }));

  app.get<{ Querystring: { stack?: string; q?: string } }>('/harnesses', (req) =>
    core.harnesses.catalog({ ...(req.query.stack ? { stack: req.query.stack } : {}), ...(req.query.q ? { q: req.query.q } : {}) }),
  );

  // Registered beside the catalogue's own routes: `detect` has one segment, `:library/:name` two, so neither shadows the other
  app.get<{ Querystring: { path?: string } }>('/harnesses/detect', (req) => core.harnesses.detectPath(req.query.path));

  app.get<{ Params: { library: string; name: string }; Querystring: { version?: string } }>('/harnesses/:library/:name', (req) =>
    core.harnesses.detail(req.params.library, req.params.name, req.query.version || undefined),
  );

  app.get<{ Params: { id: string } }>('/projects/:id/harnesses', (req) => core.harnesses.project(req.params.id));

  app.post<{ Params: { id: string }; Body: unknown }>('/projects/:id/harnesses/plan', (req) => core.harnesses.plan(req.params.id, req.body ?? {}));

  app.post<{ Params: { id: string }; Body: unknown }>('/projects/:id/harnesses/execute', (req) => core.harnesses.execute(req.params.id, req.body ?? {}, who(req.actor)));

  app.post<{ Body: unknown }>('/projects/new-from-starter', (req) => core.harnesses.newFromStarter(req.body ?? {}, who(req.actor)));
};
