import type { FastifyError, FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { MeshError, type Core } from '@claudio/core';
import type { ApiError, MeshProfileView, MeshSettingsView, MeshSignatureRequest, MeshStatus } from '@claudio/shared';

/**
 * The status and code each of the daemon's refusals answers with (docs/people.md, "Errors"). Every
 * code is `mesh-<reason>`; a mesh that is not running is `503 mesh-unavailable`, whatever the
 * client saw of it (never started, given up, or its connection just dropped).
 */
const MESH_STATUS: Record<string, number> = {
  unavailable: 503,
  disconnected: 503,
  'bind-failed': 503,
  timeout: 504,
  'bad-params': 400,
  'wrong-code': 400,
  'wrong-passphrase': 400,
  'bad-file': 400,
  'no-such-device': 404,
  'no-such-request': 404,
  // Deleting a device from the list: only a revoked one (docs/me-page.md)
  'not-revoked': 409,
  'bad-state': 409,
  locked: 409,
  'state-mismatch': 409,
  'not-enrolled': 409,
  'no-person-key': 409,
  'no-profile-key': 409,
  'device-offline': 409,
  'enrol-failed': 409,
  'enrol-unreachable': 502,
  // Signatures with the person key (docs/decisions/mesh-person-key-sealed.md)
  'no-such-signature': 404,
  'wrong-wrap-key': 409,
  'signature-denied': 409,
  'signature-expired': 409,
  'signature-failed': 409,
  'too-many-pending': 429,
  // The core and its daemon disagree on the capability: a fault, never the caller's
  'no-capability': 502,
  'not-the-core': 502,
  // Shared projects (docs/mesh-shared-projects.md)
  'no-such-project': 404,
  'no-such-item': 404,
  'no-such-entry': 404,
  'not-owner': 403,
  forbidden: 403,
  'not-a-member': 409,
  'bad-ticket': 400,
  'bad-remote': 400,
  'ticket-expired': 409,
  'not-invitee': 409,
  'no-remote': 409,
  'git-failed': 502,
};

/** A reason the client gave because the connection is gone, which the person reads as "not running" */
const AS_UNAVAILABLE: ReadonlySet<string> = new Set(['unavailable', 'disconnected']);

/**
 * Answers a `MeshError` itself, with its status and code; anything else goes on to the app's handler.
 * The daemon's message names what was wrong with a request, never a passphrase or a file, so a refusal
 * keeps it; a fault of the daemon (an answer of the wrong shape, an unknown error) does not.
 */
/**
 * A chat's own token reaches what its process's coordination tools may do, and nothing more (M1 of the
 * 2026-12-27 review, the owner's ruling): `none` in the table, or the person's `meshTools: false`, refuses
 * the routes, reads included; `read` refuses the writes. The person's own requests are not held to it.
 */
export function chatMayCoordinate(core: Core, req: FastifyRequest<{ Params: { id: string } }>, area: 'mesh' | 'own', doing: 'read' | 'write'): void {
  const actor = req.actor;
  if (typeof actor !== 'string' || !actor.startsWith('chat:')) return;
  const access = core.runtime.coordinationAccess(req.params.id)[area];
  if (access === 'write' || access === 'ask' || (doing === 'read' && access === 'read')) return;
  const where = area === 'own' ? 'your own devices' : 'the shared project';
  throw Object.assign(new Error(`this chat has no ${doing === 'read' && access === 'none' ? '' : 'write '}access to ${where}: its coordination tools are off`), {
    statusCode: 403,
    reason: area === 'own' ? 'my-devices.tools-off' : 'mesh.tools-off',
  });
}

export function meshErrors(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) => {
    if (!(err instanceof MeshError)) throw err;
    const known = MESH_STATUS[err.reason];
    const status = known ?? 502;
    const code = AS_UNAVAILABLE.has(err.reason) ? 'mesh-unavailable' : `mesh-${err.reason}`;
    if (known === undefined) req.log.warn({ reason: err.reason, url: req.routeOptions.url }, 'the mesh daemon failed a call');
    const answer: ApiError & { code: string } = { error: known === undefined ? 'the mesh daemon failed' : err.message, code };
    return reply.status(status).send(answer);
  });
}

/**
 * The person: who this device is, creating the person on the first device, the recovery file and
 * recovery from it (docs/people.md). The person's only: every route is `person`, so a chat's token
 * is refused, reads included. Bodies are never logged, and the passphrase and the file go to the
 * daemon and nowhere else.
 */
export const meRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  meshErrors(app);
  const mesh = core.mesh;

  // Never `503`: whether the mesh runs, and why not, is what this answers
  app.get('/me', (): Promise<MeshStatus> => mesh.me());

  app.post<{ Body: unknown }>('/me', async (req, reply) => {
    await mesh.createPerson(req.body);
    return reply.status(201).send(mesh.status satisfies MeshStatus);
  });

  // A download: the file is the person's to keep, sealed with the passphrase; nothing keeps a copy
  app.post<{ Body: unknown }>('/me/recovery-file', async (req, reply) => {
    const file = await mesh.exportRecoveryFile(req.body);
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', 'attachment; filename="claudio-recovery.json"')
      .header('cache-control', 'no-store')
      .send(file);
  });

  app.post<{ Body: unknown }>('/me/recover', async (req) => {
    await mesh.recover(req.body);
    return mesh.status satisfies MeshStatus;
  });

  // Signatures with the person key: what waits for the person's confirmation on this device, and
  // the confirmation itself. The person's, here: a chat's token and another device's gateway
  // (`device:*`, docs/mesh-devices.md) are refused, and only this core holds the daemon's capability
  app.get('/me/signatures', (): Promise<MeshSignatureRequest[]> => mesh.signatures());
  app.post<{ Params: { id: string } }>('/me/signatures/:id/approve', async (req) => {
    await mesh.approveSignature(req.params.id);
    return { ok: true } as const;
  });
  app.post<{ Params: { id: string } }>('/me/signatures/:id/deny', async (req) => {
    await mesh.denySignature(req.params.id);
    return { ok: true } as const;
  });

  app.get('/me/settings', (): MeshSettingsView => mesh.settingsView());
  app.put<{ Body: unknown }>('/me/settings', (req): Promise<MeshSettingsView> => mesh.updateSettings(req.body));

  // The person's profile (docs/mesh-profile.md): items, where they came from and what happened here, never a value
  app.get('/me/profile', (): Promise<MeshProfileView> => mesh.profileView());
  app.put<{ Body: unknown }>('/me/profile/switches', (req): Promise<MeshProfileView> => mesh.updateProfileSwitches(req.body));
  app.post('/me/profile/apply', (): Promise<MeshProfileView> => mesh.applyProfile());
};
