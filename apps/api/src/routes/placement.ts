import type { FastifyError, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { PlacementError, type Core } from '@claudio/core';
import { spendGate } from './spend.ts';
import type { ApiError, PlacedTaskDelivery, PlacedTaskStatus, PlacementProbe, PlacementSettings } from '@claudio/shared';

/**
 * Placing graph tasks on the person's other devices (docs/mesh-placement.md). `/me/placement` is the
 * person's setting, which a device actor may neither read nor change (`/me` is the person's own).
 * `/placement/*` is what another of the person's devices calls through the gateway to hand a task
 * here and follow it: only a `device:<id>` actor gets past the core's check, and each task is that
 * device's alone.
 */
export const placementRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  const { settings, target } = core.placement;

  app.setErrorHandler((err: FastifyError | Error, _req: FastifyRequest, reply: FastifyReply) => {
    if (!(err instanceof PlacementError)) throw err;
    const answer: ApiError & { code: string } = { error: err.message, code: err.code };
    return reply.status(err.statusCode).send(answer);
  });

  app.get('/me/placement', (): PlacementSettings => settings.get());

  app.put<{ Body: unknown }>('/me/placement', (req): Promise<PlacementSettings> => settings.update(req.body));

  app.get<{ Querystring: { remote?: string } }>('/placement/probe', (req): PlacementProbe => target.probe(req.actor, req.query.remote));

  // Over this device's daily cap a task is refused here as a launch of its own would be (`409 spend-cap`)
  app.post<{ Body: unknown }>('/placement/tasks', { preHandler: spendGate(core) }, async (req, reply) => {
    const { created, status } = await target.accept(req.actor, req.body);
    return reply.status(created ? 201 : 200).send(status satisfies PlacedTaskStatus);
  });

  app.get<{ Params: { id: string } }>('/placement/tasks/:id', (req): PlacedTaskStatus => target.status(req.actor, req.params.id));

  app.post<{ Params: { id: string } }>('/placement/tasks/:id/deliver', (req): Promise<PlacedTaskDelivery> => target.deliver(req.actor, req.params.id));

  app.post<{ Params: { id: string } }>('/placement/tasks/:id/stop', (req): Promise<PlacedTaskStatus> => target.stop(req.actor, req.params.id));
};
