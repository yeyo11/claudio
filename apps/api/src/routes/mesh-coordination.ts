import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { chatActor, type Core } from '@claudio/core';
import type {
  MeshClaimResult,
  MeshClaimsView,
  MeshInboxMessage,
  MeshInboxWaiting,
  MeshOutboxMessage,
  MeshPostResult,
  MeshPresenceView,
  MeshReleaseResult,
  MeshSendResult,
  MeshWakePolicy,
  SharedProjectLive,
  SharedProjectMessage,
  SharedProjectMessagesPage,
  SharedProjectPostsPage,
} from '@claudio/shared';
import { meshErrors } from './me.ts';

/*
 * Coordination in a shared project (docs/mesh-coordination.md, plan §5.2): what Claudio's MCP tools
 * `mesh_claim`, `mesh_release`, `mesh_claims`, `mesh_send`, `mesh_inbox`, `mesh_post` and
 * `mesh_presence` call, under the chat they act for. A chat's token acts for its own chat only; the
 * person may act for any of theirs. The wake policy, and a shared project's live claims, presence,
 * channel and messages without a chat (`/projects/:id/sharing/*`), are the person's: `person` routes,
 * so a chat's token is refused there, reads included.
 */

/** A chat's token speaks for its own chat, never for a sibling's claims or inbox */
function ownChat(req: FastifyRequest<{ Params: { id: string } }>): void {
  const actor = req.actor;
  if (typeof actor === 'string' && actor.startsWith('chat:') && actor !== chatActor(req.params.id)) {
    throw Object.assign(new Error("a chat's token acts for its own chat only: use this chat's id"), { statusCode: 403, reason: 'chat-not-own' });
  }
}

export const meshCoordinationRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  meshErrors(app);
  const mesh = core.meshCoordination;

  app.get<{ Params: { id: string } }>('/chats/:id/mesh/claims', (req): Promise<MeshClaimsView> => {
    ownChat(req);
    return mesh.claims(req.params.id);
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/chats/:id/mesh/claims', (req): Promise<MeshClaimResult> => {
    ownChat(req);
    return mesh.claim(req.params.id, req.body);
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/chats/:id/mesh/claims/release', (req): Promise<MeshReleaseResult> => {
    ownChat(req);
    return mesh.release(req.params.id, req.body);
  });

  app.get<{ Params: { id: string } }>('/chats/:id/mesh/presence', (req): Promise<MeshPresenceView> => {
    ownChat(req);
    return mesh.presence(req.params.id);
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/chats/:id/mesh/inbox', (req): Promise<MeshInboxMessage[]> => {
    ownChat(req);
    const limit = req.query.limit === undefined ? undefined : Number(req.query.limit);
    return mesh.inbox(req.params.id, limit !== undefined && Number.isFinite(limit) ? limit : undefined);
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/chats/:id/mesh/outbox', (req): Promise<MeshOutboxMessage[]> => {
    ownChat(req);
    const limit = req.query.limit === undefined ? undefined : Number(req.query.limit);
    return mesh.outbox(req.params.id, limit !== undefined && Number.isFinite(limit) ? limit : undefined);
  });

  // The person's, across their chats: never 503, so the chats list can always ask
  app.get('/mesh/inbox/waiting', (): MeshInboxWaiting => mesh.inboxWaiting());

  app.post<{ Params: { id: string }; Body: unknown }>('/chats/:id/mesh/messages', async (req, reply) => {
    ownChat(req);
    const sent: MeshSendResult = await mesh.send(req.params.id, req.body);
    return reply.status(201).send(sent);
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/chats/:id/mesh/posts', async (req, reply) => {
    ownChat(req);
    const posted: MeshPostResult = await mesh.post(req.params.id, req.body);
    return reply.status(201).send(posted);
  });

  app.get<{ Params: { id: string } }>('/projects/:id/sharing/wake', (req): MeshWakePolicy => mesh.wakePolicy(req.params.id));

  app.get<{ Params: { id: string } }>('/projects/:id/sharing/live', (req): Promise<SharedProjectLive> => mesh.live(req.params.id));

  app.get<{ Params: { id: string }; Querystring: { limit?: string; cursor?: string; trackerSync?: string } }>(
    '/projects/:id/sharing/channel',
    (req): Promise<SharedProjectPostsPage> => mesh.channel(req.params.id, req.query),
  );

  app.get<{ Params: { id: string }; Querystring: { limit?: string; cursor?: string } }>(
    '/projects/:id/sharing/messages',
    (req): Promise<SharedProjectMessagesPage> => mesh.messages(req.params.id, req.query),
  );

  // The person's own words to another member, which wait in *For you* and the bell: never a chat's
  app.post<{ Params: { id: string }; Body: unknown }>('/projects/:id/sharing/messages', async (req, reply) => {
    const sent: SharedProjectMessage = await mesh.sendAsPerson(req.params.id, req.body);
    return reply.status(201).send(sent);
  });

  app.put<{ Params: { id: string }; Body: unknown }>('/projects/:id/sharing/wake', (req): Promise<MeshWakePolicy> => mesh.setWakePolicy(req.params.id, req.body));
};
