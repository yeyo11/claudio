import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '@claudio/core';
import type { SharedTrackerSync } from '@claudio/shared';
import { meshErrors } from './me.ts';

/*
 * A shared project's trackers (docs/mesh-trackers.md): which device syncs each one, and taking the
 * sync onto this device. The person's only: both routes are `person`, so a chat's token is refused,
 * the read included.
 */
export const meshTrackerRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  meshErrors(app);

  app.get<{ Params: { id: string } }>('/projects/:id/sharing/trackers', (req): Promise<SharedTrackerSync> => core.meshTrackers.view(req.params.id));

  app.post<{ Params: { id: string } }>('/projects/:id/sharing/trackers/owner', (req): Promise<SharedTrackerSync> => core.meshTrackers.takeOver(req.params.id));
};
