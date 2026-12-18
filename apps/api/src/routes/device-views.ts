import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { devicesChats, devicesNotifications, devicesOrchestrations, updateDevices, type Core, type DeviceAnswer, type DeviceCall, type DeviceCaller } from '@claudio/core';
import type { MyDevice, MyDevicesChats, MyDevicesNotifications, MyDevicesOrchestrations, MyDevicesUpdate } from '@claudio/shared';
import { gatewayCallerRefusal } from './forward.ts';
import { askHere, type InProcessClaimStore } from './forwarded.ts';
import { meshErrors } from './me.ts';

/**
 * The person's devices seen together (docs/mesh-devices.md): the aggregated views and Update all my
 * devices. Every other device is asked through the
 * gateway, as the person through this device; this one is asked in-process, as the caller. Three
 * routes rather than one with a kind: each answers its own typed list, and the OpenAPI document and
 * the web client stay typed per view.
 */

/** The largest answer read whole from another device for a view: a page of chats is far below it */
const MAX_ANSWER = 16 * 1024 * 1024;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function limitOf(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT;
}

async function readJson(body: AsyncIterable<unknown> & { destroy(): unknown }): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const bytes = chunk as Buffer;
    size += bytes.length;
    if (size > MAX_ANSWER) {
      body.destroy();
      return { error: 'the answer is too large', code: 'forward.bad-answer' };
    }
    chunks.push(bytes);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

export const deviceViewRoutes: FastifyPluginAsync<{ core: Core; root: FastifyInstance; claims: InProcessClaimStore }> = async (app, { core, root, claims }) => {
  meshErrors(app);
  const mesh = core.mesh;

  /** Asks each device as the person who called: this one in-process, the others through the gateway */
  const callerFor = (req: FastifyRequest): DeviceCaller => {
    const actor = req.actor ?? 'local';
    return async (device: MyDevice, call: DeviceCall): Promise<DeviceAnswer> => {
      if (device.self) return askHere(root, claims, actor, call);
      const res = await mesh.forwardClient().request(device.device, {
        method: call.method,
        path: call.path,
        headers: { accept: 'application/json', ...(call.body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
        signal: call.signal,
      });
      return { status: res.status, body: await readJson(res.body) };
    };
  };

  /** A view or an update fans out: never for a device's forwarded request or a hub's token (one hop) */
  const refused = (req: FastifyRequest, reply: FastifyReply): FastifyReply | null => {
    const refusal = gatewayCallerRefusal(req.actor);
    return refusal ? reply.status(refusal.status).send({ error: refusal.error, code: refusal.code }) : null;
  };

  app.get<{ Querystring: { limit?: string; state?: string } }>('/me/devices/chats', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const state = req.query.state;
    if (state !== undefined && state !== 'working' && state !== 'waiting' && state !== 'idle') return reply.status(400).send({ error: 'state is working, waiting or idle', code: 'mesh-bad-request' });
    const answer: MyDevicesChats = await devicesChats(await mesh.myDevices(), callerFor(req), { limit: limitOf(req.query.limit), ...(state ? { state } : {}) });
    return answer;
  });

  app.get<{ Querystring: { limit?: string } }>('/me/devices/orchestrations', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const answer: MyDevicesOrchestrations = await devicesOrchestrations(await mesh.myDevices(), callerFor(req), { limit: limitOf(req.query.limit) });
    return answer;
  });

  app.get<{ Querystring: { limit?: string } }>('/me/devices/notifications', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const answer: MyDevicesNotifications = await devicesNotifications(await mesh.myDevices(), callerFor(req), { limit: limitOf(req.query.limit) });
    return answer;
  });

  app.post('/me/devices/update', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const version = core.identity.meta.version;
    const answer: MyDevicesUpdate = { version, devices: await updateDevices(await mesh.myDevices(), callerFor(req), { version }) };
    return answer;
  });
};
