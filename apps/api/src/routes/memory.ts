import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '@claudio/core';

/** Claude Code's per-project file memory (<configDir>/projects/<directory>/memory/*.md), addressed by project id. */
export const memoryRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  app.get('/memory', () => core.memoryOverview());

  // Memory search (docs/plans/people-projects-mesh.md §6.3): static segments, so they win over `/memory/:project`
  type SearchQuery = { q?: string; levels?: string | string[]; kinds?: string | string[]; limit?: string; itemId?: string };
  app.get<{ Querystring: SearchQuery }>('/memory/search', (req) => core.searchMemory(req.query));

  app.get<{ Params: { id: string }; Querystring: SearchQuery }>('/projects/:id/memory/search', (req) => core.searchMemory(req.query, req.params.id));

  app.get<{ Params: { ref: string } }>('/memory/entries/:ref', (req) => core.memoryEntry(req.params.ref));

  app.get<{ Params: { project: string } }>('/memory/:project', async (req) =>
    core.memoryFiles(req.params.project),
  );

  app.put<{ Params: { project: string; name: string }; Body: { content?: unknown } }>('/memory/:project/:name', async (req) =>
    core.saveMemory(req.params.project, req.params.name, req.body?.content),
  );

  app.delete<{ Params: { project: string; name: string } }>('/memory/:project/:name', async (req) => {
    await core.removeMemory(req.params.project, req.params.name);
    return { ok: true };
  });
};
