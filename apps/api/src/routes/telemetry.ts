import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { TelemetryEnvelopeError, type Core } from '@claudio/core';
import { TELEMETRY_MAX_ENVELOPE_BYTES } from '@claudio/shared';
import type { Guard } from '../security.ts';
import { EnvelopeLimit } from '../telemetry.ts';
import { fromChat } from './spend.ts';

/** This installation's consent, what it sent, and the one way out for a page's reports. */
export const telemetryRoutes: FastifyPluginAsync<{ core: Core; guard: Guard }> = async (app, { core, guard }) => {
  // An agent must not decide what leaves the person's machine, even with the guard off
  const person = (req: FastifyRequest): void => {
    if (fromChat(req)) throw Object.assign(new Error("a chat's token cannot change what this installation sends"), { statusCode: 403 });
  };

  app.get('/telemetry', () => core.telemetry.state());

  app.put<{ Body: unknown }>('/telemetry', (req) => {
    person(req);
    return core.telemetry.update(req.body);
  });

  app.post('/telemetry/install-id', (req) => {
    person(req);
    return core.telemetry.regenerateInstallId();
  });

  app.get('/telemetry/sent', () => core.telemetry.sent());

  app.post<{ Body: { name?: unknown } | null }>('/telemetry/usage', (req) => core.telemetry.countUsage(req.body?.name));

  const limit = new EnvelopeLimit();
  await app.register(async (tunnel) => {
    // The SDKs name the body's type as they please: `text/plain`, their own, or none at all
    tunnel.removeAllContentTypeParsers();
    tunnel.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    tunnel.post<{ Body: Buffer | undefined }>('/telemetry/envelope', { bodyLimit: TELEMETRY_MAX_ENVELOPE_BYTES }, async (req, reply) => {
      const wait = limit.take(guard.backoffKey(req));
      if (wait > 0) return reply.status(429).header('retry-after', String(wait)).send({ error: 'too many reports from this client', code: 'telemetry.rate-limited' });
      try {
        await core.telemetryReports.receive(req.body ?? Buffer.alloc(0));
      } catch (error) {
        if (!(error instanceof TelemetryEnvelopeError)) throw error;
        return reply.status(error.statusCode).send({ error: error.message, code: error.code });
      }
      return {};
    });
  });
};
