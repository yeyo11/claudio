import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Core } from '@claudio/core';
import { TELEMETRY_MAX_ENVELOPE_BYTES } from '@claudio/shared';
import { fromChat } from './spend.ts';

/** What the Sentry SDKs post a report as, when they name a type at all */
const ENVELOPE_TYPE = 'application/x-sentry-envelope';

/** This installation's consent, what it sent, and the one way out for a page's reports. */
export const telemetryRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  // An agent must not decide what leaves the person's machine, even with the guard off
  const person = (req: FastifyRequest): void => {
    if (fromChat(req)) throw Object.assign(new Error("a chat's token cannot change what this installation sends"), { statusCode: 403 });
  };

  app.addContentTypeParser(ENVELOPE_TYPE, { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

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

  // Nothing is forwarded or kept yet: the report is taken and dropped, so a page that sends one is
  // not left retrying
  app.post('/telemetry/envelope', { bodyLimit: TELEMETRY_MAX_ENVELOPE_BYTES }, () => ({}));
};
