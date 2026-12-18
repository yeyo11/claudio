import type { FastifyRequest } from 'fastify';
import { escapeMentions } from '@claudio/core';

/**
 * Words a chat's own token sends into another chat (a message, a hint, a prompt) are an agent's,
 * not the person's, even on a route where that chat acts as the owner: their at signs are escaped,
 * so the CLI that reads them attaches no file a `@path` in them names
 * (docs/decisions/escape-at-mentions.md). A person's words pass as they were typed.
 */
export function agentWords<T extends string | undefined>(req: FastifyRequest, text: T): T {
  if (typeof text !== 'string' || !(typeof req.actor === 'string' && req.actor.startsWith('chat:'))) return text;
  return escapeMentions(text) as T;
}
