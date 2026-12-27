import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { DeviceAutoUpdater, DeviceAutoUpdateError, MeshError, devicesChats, devicesNotifications, devicesOrchestrations, readJsonAnswer, retryWhenLost, updateDevices, type Core, type DeviceAnswer, type DeviceCall, type DeviceCaller } from '@claudio/core';
import type { DeviceAutoUpdateView, MyDevice, MyDevicesChats, MyDevicesNotifications, MyDevicesOrchestrations, MyDevicesUpdate } from '@claudio/shared';
import { gatewayCallerRefusal } from './forward.ts';
import { askHere, type InProcessClaimStore } from './forwarded.ts';
import { meshErrors } from './me.ts';

/**
 * The person's devices seen together (docs/mesh-devices.md): the aggregated views and Update all my
 * devices. Every other device is asked through the
 * gateway, as the person through this device; this one is asked in-process, as the caller. A device
 * that does not answer lists what this device last knew of it, from its rows. Three
 * routes rather than one with a kind: each answers its own typed list, and the OpenAPI document and
 * the web client stay typed per view.
 */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function limitOf(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT;
}

/**
 * Identical reads in flight at once (two tabs opening the same view, the same chat asked twice) share
 * one request to the device. The shared request is given up only when every caller gave it up, and
 * each caller still has its own deadline.
 */
class Coalesced {
  private readonly flying = new Map<string, { answer: Promise<DeviceAnswer>; abort: AbortController; waiters: number }>();

  get(key: string, signal: AbortSignal, ask: (signal: AbortSignal) => Promise<DeviceAnswer>): Promise<DeviceAnswer> {
    let entry = this.flying.get(key);
    if (!entry) {
      const abort = new AbortController();
      const created = { answer: ask(abort.signal), abort, waiters: 0 };
      entry = created;
      this.flying.set(key, created);
      const done = (): void => {
        if (this.flying.get(key) === created) this.flying.delete(key);
      };
      created.answer.then(done, done);
    }
    const shared = entry;
    shared.waiters += 1;
    return new Promise<DeviceAnswer>((resolve, reject) => {
      const leave = (): void => {
        shared.waiters -= 1;
        if (shared.waiters === 0) shared.abort.abort();
        reject(new MeshError('aborted', 'the view gave the request up'));
      };
      if (signal.aborted) return leave();
      signal.addEventListener('abort', leave, { once: true });
      shared.answer.then(
        (answer) => {
          signal.removeEventListener('abort', leave);
          resolve(answer);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', leave);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }
}

export const deviceViewRoutes: FastifyPluginAsync<{ core: Core; root: FastifyInstance; claims: InProcessClaimStore }> = async (app, { core, root, claims }) => {
  meshErrors(app);
  const mesh = core.mesh;

  const coalesced = new Coalesced();

  /** Asks each device as `actor`, the person: this one in-process, the others through the gateway */
  const callerAs = (actor: string): DeviceCaller => {
    const fetch = async (device: MyDevice, call: DeviceCall, signal: AbortSignal): Promise<DeviceAnswer> => {
      if (device.self) return askHere(root, claims, actor, { ...call, signal });
      // A read whose connection to the device was lost on the way, head or body, is asked once more
      return retryWhenLost({ method: call.method, body: call.body, signal }, async () => {
        const res = await mesh.forwardClient().request(device.device, {
          method: call.method,
          path: call.path,
          headers: { accept: 'application/json', ...(call.body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
          signal,
          retry: false,
        });
        const read = await readJsonAnswer(res.body, call.maxBytes, signal);
        return { status: res.status, ...read };
      });
    };
    return (device, call) => {
      if (call.method !== 'GET') return fetch(device, call, call.signal);
      return coalesced.get([actor, device.device, call.path, String(call.maxBytes)].join('\u0000'), call.signal, (signal) => fetch(device, call, signal));
    };
  };

  const callerFor = (req: FastifyRequest): DeviceCaller => callerAs(req.actor ?? 'local');

  /**
   * What this device last knew of the others (docs/plans/chats-across-devices.md, D1, D3): its rows,
   * and the revoked devices among those the rows hold, which presence no longer lists. A device the
   * person deleted from the list is in neither, and its copies are on their way out.
   */
  const lastKnownFor = async (listed: MyDevice[]): Promise<{ store: typeof core.copies.store; revoked: Array<{ device: string; name: string }> }> => {
    const store = core.copies.store;
    const here = new Set(listed.map((d) => d.device));
    const unlisted = store.devices().filter((device) => !here.has(device));
    if (unlisted.length === 0) return { store, revoked: [] };
    const signed = await mesh.devices().catch(() => null);
    const revoked = unlisted.flatMap((device) => {
      const found = signed?.devices.find((d) => d.device === device);
      return found?.revoked ? [{ device, name: found.name || (store.pull(device)?.name ?? device.slice(0, 12)) }] : [];
    });
    return { store, revoked };
  };

  /**
   * The scheduled run is the person through this device, as a forwarded request would be: the
   * target's guard accepts `device:<id>` as the owner and its audit names the device. It asks this
   * device in-process, so that is the id it signs as; before the mesh runs the run is skipped anyway.
   */
  const updater = new DeviceAutoUpdater({
    settings: core.deviceAutoUpdate.settings,
    runs: core.deviceAutoUpdate.runs,
    devices: () => mesh.myDevices(),
    caller: () => callerAs(`device:${mesh.status.identity?.deviceId ?? ''}`),
    authMode: () => core.security.mode,
    version: core.identity.meta.version,
    log: (line) => console.warn(line),
  });
  app.addHook('onReady', () => updater.start());
  // No timer outlives the app
  app.addHook('onClose', () => updater.stop());

  /** A view or an update fans out: never for a device's forwarded request or a hub's token (one hop) */
  const refused = (req: FastifyRequest, reply: FastifyReply): FastifyReply | null => {
    const refusal = gatewayCallerRefusal(req.actor, core.security.mode);
    return refusal ? reply.status(refusal.status).send({ error: refusal.error, code: refusal.code }) : null;
  };

  app.get<{ Querystring: { limit?: string; state?: string } }>('/me/devices/chats', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const state = req.query.state;
    if (state !== undefined && state !== 'working' && state !== 'waiting' && state !== 'idle') return reply.status(400).send({ error: 'state is working, waiting or idle', code: 'mesh-bad-request' });
    const devices = await mesh.myDevices();
    const answer: MyDevicesChats = await devicesChats(devices, callerFor(req), { limit: limitOf(req.query.limit), ...(state ? { state } : {}), lastKnown: await lastKnownFor(devices) });
    return answer;
  });

  app.get<{ Querystring: { limit?: string } }>('/me/devices/orchestrations', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const devices = await mesh.myDevices();
    const answer: MyDevicesOrchestrations = await devicesOrchestrations(devices, callerFor(req), { limit: limitOf(req.query.limit), lastKnown: await lastKnownFor(devices) });
    return answer;
  });

  app.get<{ Querystring: { limit?: string } }>('/me/devices/notifications', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const answer: MyDevicesNotifications = await devicesNotifications(await mesh.myDevices(), callerFor(req), { limit: limitOf(req.query.limit) });
    return answer;
  });

  /** What Update all my devices would do now, asking nothing to change */
  app.get('/me/devices/update', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const version = core.identity.meta.version;
    const answer: MyDevicesUpdate = { version, devices: await updateDevices(await mesh.myDevices(), callerFor(req), { version, dryRun: true }) };
    return answer;
  });

  const autoUpdateView = (): DeviceAutoUpdateView => updater.view();

  app.get('/me/devices/auto-update', (): DeviceAutoUpdateView => autoUpdateView());

  app.put<{ Body: unknown }>('/me/devices/auto-update', async (req, reply): Promise<DeviceAutoUpdateView | FastifyReply> => {
    try {
      await core.deviceAutoUpdate.settings.update(req.body);
    } catch (error) {
      if (!(error instanceof DeviceAutoUpdateError)) throw error;
      return reply.status(error.statusCode).send({ error: error.message, code: error.code });
    }
    updater.refresh();
    return autoUpdateView();
  });

  app.post('/me/devices/update', async (req, reply) => {
    if (refused(req, reply)) return reply;
    const version = core.identity.meta.version;
    const answer: MyDevicesUpdate = { version, devices: await updateDevices(await mesh.myDevices(), callerFor(req), { version }) };
    return answer;
  });
};
