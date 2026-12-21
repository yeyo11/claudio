import type { FastifyError, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { CopiesError, isCopyDevice, type Core } from '@claudio/core';
import type { AgentTranscript, ApiError, ChatDetail, ChatSummary, DeviceContinuation, DeviceContinuePlan, DeviceCopiesView, OrchestrationSummary, TranscriptSearchResult } from '@claudio/shared';
import { sendToolMedia } from '../inline-media.ts';
import { gatewayCallerRefusal } from './forward.ts';
import { spendGate } from './spend.ts';

/**
 * The chats of my devices that are off (docs/plans/chats-across-devices.md). `/device-copies/*` is
 * what another of my devices pulls from this one through the gateway: only a `device:<id>` actor gets
 * past the core's check, the owner's own token included. `/me/device-copies/*` is the person's, on this
 * device: what it keeps of the others, read and continued here. Those refuse a chat's token (`/me` is
 * the person's), a forwarded request (one hop) and every caller under auth mode `none`, as the views
 * do: otherwise turning authentication off would open another device's chats to every process here.
 */

type Params = { device: string; id: string };

function countOf(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new CopiesError(400, 'copies.bad-request', `${name} must be a whole number`);
  return n;
}

export const deviceCopyRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  const copies = core.copies;

  app.setErrorHandler((err: FastifyError | Error, _req: FastifyRequest, reply: FastifyReply) => {
    if (!(err instanceof CopiesError)) throw err;
    const answer: ApiError & { code: string } = { error: err.message, code: err.code };
    return reply.status(err.statusCode).send(answer);
  });

  app.addHook('onReady', () => copies.start());
  // No timer outlives the app
  app.addHook('onClose', () => copies.stop());

  /** The person's routes on this device: never a device's forwarded request, a hub's token, or anyone under `none` */
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.routeOptions.url?.startsWith('/api/me/')) return;
    const refusal = gatewayCallerRefusal(req.actor, core.security.mode);
    if (refusal) return reply.status(refusal.status).send({ error: refusal.error, code: refusal.code });
    const device = (req.params as Partial<Params> | undefined)?.device;
    if (device !== undefined && !isCopyDevice(device)) return reply.status(404).send({ error: 'no copies are kept of that device', code: 'copies.no-device' });
    return undefined;
  });

  // ---------- served to my other devices ----------

  app.get('/device-copies/manifest', async (req, reply) => {
    const ifNoneMatch = req.headers['if-none-match'];
    const answer = await copies.source.manifest(req.actor, Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : ifNoneMatch);
    void reply.header('etag', answer.etag).header('cache-control', 'no-cache');
    if (answer.status === 304) return reply.status(304).send();
    return answer.body;
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string; check?: string } }>('/device-copies/chats/:id/file', async (req, reply) => {
    const range = req.headers.range;
    const piece = await copies.source.piece(req.actor, req.params.id, req.query.path ?? '', { check: req.query.check, range: Array.isArray(range) ? range[0] : range });
    void reply
      .status(piece.status)
      .header('content-type', 'application/octet-stream')
      .header('cache-control', 'no-store')
      .header('content-range', piece.end > piece.start ? `bytes ${String(piece.start)}-${String(piece.end - 1)}/${String(piece.total)}` : `bytes */${String(piece.total)}`);
    return reply.send(piece.bytes);
  });

  app.get('/device-copies/continuations', (req): DeviceContinuation[] => copies.source.continuations(req.actor));

  // ---------- the person's, on this device ----------

  app.get('/me/device-copies', (): Promise<DeviceCopiesView> => copies.view());

  app.put<{ Body: unknown }>('/me/device-copies', async (req): Promise<DeviceCopiesView> => {
    await copies.settings.update(req.body);
    return copies.view();
  });

  app.delete<{ Params: { device: string } }>('/me/device-copies/:device', async (req) => {
    await copies.forget(req.params.device);
    return { ok: true };
  });

  app.get<{ Params: Params; Querystring: { limit?: string; before?: string; sidechains?: string } }>('/me/device-copies/:device/chats/:id', (req): Promise<ChatDetail> => {
    const limit = countOf(req.query.limit, 'limit');
    const before = countOf(req.query.before, 'before');
    return copies.reader.chat(req.params.device, req.params.id, { includeSidechains: req.query.sidechains === '1', ...(limit !== undefined ? { limit } : {}), ...(before !== undefined ? { before } : {}) });
  });

  app.get<{ Params: Params; Querystring: { q?: string; sidechains?: string } }>('/me/device-copies/:device/chats/:id/search', (req): Promise<TranscriptSearchResult> =>
    copies.reader.search(req.params.device, req.params.id, req.query.q ?? '', { includeSidechains: req.query.sidechains === '1' }),
  );

  app.get<{ Params: Params & { agentId: string }; Querystring: { after?: string } }>('/me/device-copies/:device/chats/:id/subagents/:agentId', (req): Promise<AgentTranscript> => {
    const after = countOf(req.query.after, 'after');
    return copies.reader.subagent(req.params.device, req.params.id, req.params.agentId, after !== undefined ? { after } : {});
  });

  app.get<{ Params: Params & { toolUseId: string; index: string }; Querystring: { agent?: string } }>('/me/device-copies/:device/chats/:id/media/:toolUseId/:index', async (req, reply) => {
    const { device, id, toolUseId } = req.params;
    const index = countOf(req.params.index, 'index') ?? 0;
    const media = await copies.reader.toolMedia(device, id, toolUseId, index, req.query.agent ? { agentId: req.query.agent } : {});
    return sendToolMedia(reply, media, `${toolUseId}-${index}`);
  });

  app.get<{ Params: Params }>('/me/device-copies/:device/orchestrations/:id', (req): OrchestrationSummary => copies.reader.orchestration(req.params.device, req.params.id));

  app.get<{ Params: Params }>('/me/device-copies/:device/chats/:id/continue', (req): Promise<DeviceContinuePlan> => copies.continuer.plan(req.params.device, req.params.id));

  // Over this device's daily cap it is refused as any start here is (`409 spend-cap`)
  app.post<{ Params: Params; Body: unknown }>('/me/device-copies/:device/chats/:id/continue', { preHandler: spendGate(core) }, async (req, reply) => {
    const chat: ChatSummary = await copies.continuer.start(req.params.device, req.params.id, req.body);
    return reply.status(201).send(chat);
  });
};
