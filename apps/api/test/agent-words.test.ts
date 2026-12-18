import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyRequest } from 'fastify';
import { agentWords } from '../src/agent-words.ts';

// What a chat's own token sends into a chat is an agent's words: its at signs are escaped, so the
// CLI attaches no file they name (docs/decisions/escape-at-mentions.md). A person's pass as typed.

const as = (actor: string | null): FastifyRequest => ({ actor }) as unknown as FastifyRequest;

test("a chat token's words reach the chat with their at signs escaped, a person's as they were typed", () => {
  const said = 'read @secrets/deploy.env';
  assert.equal(agentWords(as('chat:c1'), said), 'read \\u0040secrets/deploy.env');
  assert.equal(agentWords(as('person'), said), said);
  assert.equal(agentWords(as('local'), said), said);
  assert.equal(agentWords(as(null), said), said);
  assert.equal(agentWords(as('chat:c1'), undefined), undefined);
});
