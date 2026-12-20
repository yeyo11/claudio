import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '@claudio/core';
import type { ForYouPage, ForYouSnooze, JoinSharedProjectResult, SharedProject, SharedProjectApproval, SharedProjectIntake, SharedProjectInvite, SharedProjectInvites, SharedProjectTicket, SharedProjectView, SnoozeForYouRequest } from '@claudio/shared';
import { meshErrors } from './me.ts';

/*
 * Shared projects (docs/mesh-shared-projects.md): sharing a project through the mesh, invites,
 * joining from a ticket, members and their roles, and leaving. The person's only: every route is
 * `person`, so a chat's token is refused, reads included. A shared project's items are edited through
 * the work item routes as any other project's.
 */
export const sharedProjectRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  meshErrors(app);
  const shared = core.sharedProjects;

  app.get('/shared-projects', (): Promise<SharedProject[]> => shared.list());

  app.post<{ Body: unknown }>('/shared-projects/inspect', (req): Promise<SharedProjectTicket> => shared.inspect(req.body));

  app.post<{ Body: unknown }>('/shared-projects/join', async (req, reply) => {
    const joined: JoinSharedProjectResult = await shared.join(req.body);
    return reply.status(201).send(joined);
  });

  app.get<{ Params: { id: string } }>('/projects/:id/sharing', (req): Promise<SharedProjectView> => shared.sharing(req.params.id));

  app.post<{ Params: { id: string }; Body: unknown }>('/projects/:id/sharing', async (req, reply) => {
    const project: SharedProject = await shared.share(req.params.id, req.body);
    return reply.status(201).send(project);
  });

  app.delete<{ Params: { id: string } }>('/projects/:id/sharing', (req): Promise<SharedProjectView> => shared.leave(req.params.id));

  app.post<{ Params: { id: string }; Body: unknown }>('/projects/:id/sharing/invites', async (req, reply) => {
    const invite: SharedProjectInvite = await shared.invite(req.params.id, req.body);
    return reply.status(201).send(invite);
  });

  // The owner's invites nobody redeemed yet, issued on this device, and taking one back
  app.get<{ Params: { id: string } }>('/projects/:id/sharing/invites', (req): Promise<SharedProjectInvites> => shared.invites(req.params.id));

  app.delete<{ Params: { id: string; person: string } }>(
    '/projects/:id/sharing/invites/:person',
    (req): Promise<SharedProject> => shared.revokeInvite(req.params.id, req.params.person),
  );

  app.patch<{ Params: { id: string; person: string }; Body: unknown }>(
    '/projects/:id/sharing/members/:person',
    (req): Promise<SharedProject> => shared.setRole(req.params.id, req.params.person, req.body),
  );

  app.delete<{ Params: { id: string; person: string } }>(
    '/projects/:id/sharing/members/:person',
    (req): Promise<SharedProject> => shared.removeMember(req.params.id, req.params.person),
  );

  // Intake (plan §3.1): the owner's policy for new items, and this person's own intake
  app.get<{ Params: { id: string } }>('/projects/:id/sharing/intake', (req): Promise<SharedProjectIntake> => shared.intake(req.params.id));

  app.put<{ Params: { id: string }; Body: unknown }>('/projects/:id/sharing/intake/policy', (req): Promise<SharedProjectIntake> => shared.setPolicy(req.params.id, req.body));

  app.put<{ Params: { id: string }; Body: unknown }>('/projects/:id/sharing/intake/mine', (req): Promise<SharedProjectIntake> => shared.setMyIntake(req.params.id, req.body));

  // Shared memory (docs/mesh-shared-memory.md): the owner's rule for who approves decisions
  app.get<{ Params: { id: string } }>('/projects/:id/sharing/approval', (req): Promise<SharedProjectApproval> => shared.approval(req.params.id));

  app.put<{ Params: { id: string }; Body: unknown }>('/projects/:id/sharing/approval', (req): Promise<SharedProjectApproval> => shared.setApproval(req.params.id, req.body));

  // For you: across every project, shared or not
  app.get<{ Querystring: { limit?: string; cursor?: string } }>('/for-you', (req): ForYouPage => core.forYou(req.query));

  // Hide an entry from this person until a time; the delete is the undo
  app.post<{ Body: SnoozeForYouRequest }>('/for-you/snooze', (req, reply): ForYouSnooze => {
    const { snooze, created } = core.snoozeForYou(req.body);
    void reply.status(created ? 201 : 200);
    return snooze;
  });

  app.delete<{ Params: { key: string } }>('/for-you/snooze/:key', (req, reply) => {
    core.unsnoozeForYou(req.params.key);
    return reply.status(204).send();
  });
};
