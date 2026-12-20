import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '@claudio/core';
import type { MyDevice } from '@claudio/shared';
import { meshErrors } from './me.ts';

/**
 * The person's devices as this one sees them (docs/mesh-devices.md): presence, the API range each
 * core serves forwarded requests with and whether this device's web can drive it. The person's
 * only, like `/me`; the gateway to each device is `routes/forward.ts`.
 */
export const myDeviceRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  meshErrors(app);
  app.get('/me/devices', (): Promise<MyDevice[]> => core.mesh.myDevices());
};
