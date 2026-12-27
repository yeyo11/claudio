import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { chatActor, type Core } from '@claudio/core';
import type {
  MyDevice,
  MyDevicesChatView,
  MyDevicesClaimResult,
  MyDevicesCleared,
  MyDevicesPage,
  MyDevicesPosted,
  MyDevicesReleaseResult,
  MyDevicesSeen,
  MyDevicesSent,
  MyDevicesSettings,
  MyDevicesSettingsPreview,
  MyDevicesThread,
  OwnDevicesWakePolicy,
} from '@claudio/shared';
import { chatMayCoordinate, meshErrors } from './me.ts';

/**
 * The person's devices as this one sees them (docs/mesh-devices.md): presence, the API range each
 * core serves forwarded requests with and whether this device's web can drive it. The person's
 * only, like `/me`; the gateway to each device is `routes/forward.ts`.
 */
export const myDeviceRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  meshErrors(app);
  app.get('/me/devices', (): Promise<MyDevice[]> => core.mesh.myDevices());
};

/** A chat's token speaks for its own chat, never for a sibling's */
function ownChat(req: FastifyRequest<{ Params: { id: string } }>): void {
  const actor = req.actor;
  if (typeof actor === 'string' && actor.startsWith('chat:') && actor !== chatActor(req.params.id)) {
    throw Object.assign(new Error("a chat's token acts for its own chat only: use this chat's id"), { statusCode: 403, reason: 'chat-not-own' });
  }
}

/**
 * The private space between the person's own devices (docs/my-devices-channel.md). What the `own_*` tools
 * call, under the chat they act for (`/chats/:id/my-devices*`), and the person's own reading and writing of
 * a repository's stream, its settings and its wake policy (`person` routes: a chat's token is refused there,
 * reads included).
 */
export const myDevicesChannelRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  meshErrors(app);
  const space = core.myDevices;

  app.get<{ Params: { id: string }; Querystring: { limit?: string; cursor?: string; filter?: string } }>('/projects/:id/my-devices', (req): Promise<MyDevicesPage> => space.page(req.params.id, req.query));

  app.post<{ Params: { id: string }; Body: unknown }>('/projects/:id/my-devices', async (req, reply) => {
    const posted: MyDevicesPosted = await space.postAsPerson(req.params.id, req.body);
    return reply.status(201).send(posted);
  });

  app.put<{ Params: { id: string }; Body: unknown }>('/projects/:id/my-devices/seen', (req): Promise<MyDevicesSeen> => space.seen(req.params.id, req.body));

  app.post<{ Params: { id: string } }>('/projects/:id/my-devices/clear', (req): Promise<MyDevicesCleared> => space.clear(req.params.id));

  app.get<{ Params: { id: string; op: string } }>('/projects/:id/my-devices/:op', (req): Promise<MyDevicesThread> => space.threadOf(req.params.id, req.params.op));

  app.get('/me/my-devices/settings', (): MyDevicesSettings => space.getSettings());

  app.put<{ Body: unknown }>('/me/my-devices/settings', (req): Promise<MyDevicesSettings> => space.setSettings(req.body));

  app.post<{ Body: unknown }>('/me/my-devices/settings/preview', (req): Promise<MyDevicesSettingsPreview> => space.previewSettings(req.body));

  app.get('/me/my-devices/wake', (): OwnDevicesWakePolicy => core.meshCoordination.ownDevicesPolicy());

  app.put<{ Body: unknown }>('/me/my-devices/wake', (req): Promise<OwnDevicesWakePolicy> => core.meshCoordination.setOwnDevicesPolicy(req.body));

  app.get<{ Params: { id: string }; Querystring: { since?: string; limit?: string } }>('/chats/:id/my-devices', (req): Promise<MyDevicesChatView> => {
    ownChat(req);
    chatMayCoordinate(core, req, 'own', 'read');
    return space.chatView(req.params.id, req.query);
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/chats/:id/my-devices/posts', async (req, reply) => {
    ownChat(req);
    chatMayCoordinate(core, req, 'own', 'write');
    const posted: MyDevicesPosted = await space.chatPost(req.params.id, req.body);
    return reply.status(201).send(posted);
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/chats/:id/my-devices/messages', async (req, reply) => {
    ownChat(req);
    chatMayCoordinate(core, req, 'own', 'write');
    const sent: MyDevicesSent = await space.chatSend(req.params.id, req.body);
    return reply.status(201).send(sent);
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/chats/:id/my-devices/claims', (req): Promise<MyDevicesClaimResult> => {
    ownChat(req);
    chatMayCoordinate(core, req, 'own', 'write');
    return space.chatClaim(req.params.id, req.body);
  });

  app.post<{ Params: { id: string }; Body: unknown }>('/chats/:id/my-devices/claims/release', (req): Promise<MyDevicesReleaseResult> => {
    ownChat(req);
    chatMayCoordinate(core, req, 'own', 'write');
    return space.chatRelease(req.params.id, req.body);
  });
};
