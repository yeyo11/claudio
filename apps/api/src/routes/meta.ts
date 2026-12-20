import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '@claudio/core';
import type { ServerMeta } from '@claudio/shared';

/**
 * Who this server is and which API it speaks, open like `/health` and on any host. The person's
 * other devices read it through the mesh gateway before drawing this one's pages, and refuse a
 * Claudio out of their version range (docs/devices-ui.md, docs/mesh-devices.md).
 */
export const metaRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  app.get('/meta', (): ServerMeta => core.identity.meta);
};
