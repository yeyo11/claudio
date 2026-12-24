import { LogController, type FastifyReply, type FastifyRequest } from 'fastify';

/** A request slower than this is worth a line; the UI's polls answer in milliseconds */
export const SLOW_REQUEST_MS = 1000;

/** Requests whose failure the error handler has already written, with its cause */
export const reported = new WeakSet<FastifyRequest>();

/** Statuses that refuse the caller: a misconfigured client or a probe, which nothing else records */
const REFUSED = new Set([401, 403, 429]);

/**
 * Fastify keeps whether a reply was hijacked behind a private symbol, so `incomingRequest`, which runs
 * before any hook or handler, wraps `hijack` to note it here.
 */
const hijacked = new WeakSet<FastifyReply>();

/**
 * A stream stays open for as long as its reader does (the event stream, a chat's stream, a streamed
 * `/v1` completion): its elapsed time is how long someone watched, never a slow answer.
 */
export function isStream(reply: FastifyReply): boolean {
  if (hijacked.has(reply)) return true;
  const type = reply.getHeader('content-type');
  return typeof type === 'string' && type.startsWith('text/event-stream');
}

const verbose = (request: FastifyRequest) => request.log.level === 'debug' || request.log.level === 'trace';

/**
 * Fastify writes two lines per request, and Claudio is polled all day (the bridge mod asks every
 * second per run, the UI several routes): the log grew by tens of MB a day and said nothing. At the
 * default level only what a person would look for is written: a request that failed on our side,
 * one refused (401, 403, 429: its method, redacted path, status and client address, never the
 * credential), or one that took long. Errors keep their own lines. `LOG_LEVEL=debug` brings every request back.
 *
 * Not `disableRequestLogging`, which also silences the error lines.
 */
export class RequestLog extends LogController {
  override incomingRequest(request: FastifyRequest, reply: FastifyReply): void {
    const hijack = reply.hijack.bind(reply);
    reply.hijack = () => {
      hijacked.add(reply);
      return hijack();
    };
    if (verbose(request)) super.incomingRequest(request, reply);
  }

  override requestCompleted(error: Error | null | undefined, request: FastifyRequest, reply: FastifyReply): void {
    if (verbose(request)) return super.requestCompleted(error, request, reply);
    // The incoming line is not there to say which request this was, so these carry it
    const line = { req: request, res: reply, responseTime: reply.elapsedTime };
    if (error) reply.log.error({ ...line, err: error }, 'request errored');
    else if (reply.statusCode >= 500) {
      if (!reported.has(request)) reply.log.error(line, 'request failed');
    }
    else if (REFUSED.has(reply.statusCode)) reply.log.warn(line, 'request refused');
    else if (reply.elapsedTime > SLOW_REQUEST_MS && !isStream(reply)) reply.log.warn(line, 'slow request');
  }
}
