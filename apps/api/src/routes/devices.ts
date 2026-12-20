import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '@claudio/core';
import type { MeshDeviceList, MeshEnrolRequest, MeshEnrolStarted, MeshEnrolWindow, MeshPresence } from '@claudio/shared';
import { meshErrors } from './me.ts';

const OK = { ok: true } as const;

/**
 * The person's devices: the signed list, renaming and revoking one, enrolling a new one by the code
 * it shows, and presence (docs/people.md). The person's only, like `/me`. Every route answers
 * `503 mesh-unavailable` while the mesh is not running, without asking the daemon.
 */
export const deviceRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  meshErrors(app);
  const mesh = core.mesh;

  app.get('/devices', (): Promise<MeshDeviceList> => mesh.devices());
  app.patch<{ Params: { id: string }; Body: unknown }>('/devices/:id', (req): Promise<MeshDeviceList> => mesh.renameDevice(req.params.id, req.body));
  // Final: a revoked device is never admitted again, and enrolling the machine anew gives it a new id
  app.delete<{ Params: { id: string }; Querystring: { reason?: string } }>('/devices/:id', (req): Promise<MeshDeviceList> => mesh.revokeDevice(req.params.id, req.query.reason));
  // A revoked device deleted from this device's lists; its signed revocation stays in the chain
  app.post<{ Params: { id: string } }>('/devices/:id/forget', (req): Promise<MeshDeviceList> => mesh.forgetDevice(req.params.id));

  // ---- On the enrolled device that approves
  app.post<{ Body: unknown }>('/devices/enrol/open', (req): Promise<MeshEnrolWindow> => mesh.enrolOpen(req.body));
  app.post('/devices/enrol/close', async () => {
    await mesh.enrolClose();
    return OK;
  });
  app.get('/devices/enrol/pending', (): Promise<MeshEnrolRequest[]> => mesh.enrolPending());
  app.post<{ Body: unknown }>('/devices/enrol/approve', (req): Promise<{ device: string; name: string }> => mesh.enrolApprove(req.body));
  app.post<{ Body: unknown }>('/devices/enrol/deny', async (req) => {
    await mesh.enrolDeny(req.body);
    return OK;
  });

  // ---- On the new device
  app.post<{ Body: unknown }>('/devices/enrol/start', (req): Promise<MeshEnrolStarted> => mesh.enrolStart(req.body));

  app.get('/presence', (): Promise<MeshPresence[]> => mesh.presence());
};
