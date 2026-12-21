// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ChatMcpServers, LiveMcpServer } from '@claudio/shared';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { recipientName } from '@claudio/chat-ui/lib/mesh-messages';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { lastKnownServers, serversOn } from '../../../packages/chat-ui/src/composer/ServersPanel.tsx';
import { setLanguage } from '../src/i18n';
import { AgentsSwitch } from '../src/pages/home/sharing/Intake';
import { ProposeSwitch } from '../src/pages/projects/wizard-parts';
import { creatableBoards } from '../src/pages/tasks/NewTask';

// The small defects of the first two-person run (docs/plans/mesh-two-people-run.md, 7 to 11).

(globalThis as { React?: typeof React }).React = React;

const here = dirname(fileURLToPath(import.meta.url));

test('7: a sent message names its recipient from the project member until the outbox row exists', () => {
  const member = (person: string) => (person === 'ana-id' ? 'Ana' : null);
  assert.equal(recipientName(null, 'ana-id', member), 'Ana', 'pending: the directory of members answers');
  assert.equal(recipientName({ to: { person: 'ana-id', name: 'Ana R.' } }, 'ana-id', member), 'Ana R.', 'the outbox row wins once it exists');
  assert.equal(recipientName(null, 'someone', member), null, 'a stranger stays "a member"');
  assert.equal(recipientName(null, 'ana-id', undefined), null, 'no directory of members');
  assert.equal(recipientName(null, '', member), null);
});

const connector = { name: 'claude.ai Gmail', label: 'Gmail', kind: 'connector', status: 'connected', scope: 'claudeai', tools: [], error: null } as unknown as LiveMcpServer;

test('8: a read the busy CLI could not answer keeps the last list and never counts "0 on"', () => {
  const answered: ChatMcpServers = { live: true, servers: [connector], claudio: { on: false, unavailable: null, error: null } };
  const busy: ChatMcpServers = { live: false, servers: [], claudio: { on: true, unavailable: null, error: null } };
  assert.equal(serversOn(busy), null, 'not known while the agent works');
  const kept = lastKnownServers(busy, answered);
  assert.equal(kept.live, true);
  assert.deepEqual(kept.servers, [connector]);
  assert.equal(kept.claudio?.on, true, "Claudio's own row is the fresh one");
  assert.deepEqual(serversOn(kept), { on: 2, total: 2 });
  assert.equal(lastKnownServers(busy, undefined), busy, 'nothing known before: the read as it is');
  assert.equal(lastKnownServers(answered, undefined), answered);
});

test('9: the context panel rounds the token count it animates', () => {
  const side = readFileSync(join(here, '../src/pages/chat/Side.tsx'), 'utf8');
  const used = /<AnimatedNumber[^>]*value=\{context\.used\}[^>]*\/>/.exec(side)?.[0] ?? '';
  assert.ok(used, 'the tokens in use are an AnimatedNumber');
  assert.ok(!used.includes('format='), 'AnimatedNumber rounds by default; formatNumber alone shows 38.210,872');
});

test('10: the members-agents switch and the wizard’s propose switch have an accessible name', () => {
  setLanguage('es');
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <AgentsSwitch create="members" checked onChange={() => undefined} />
    </TooltipProvider>,
  );
  assert.match(html, /aria-label="Los agentes de los miembros también pueden crear"/);
  const theirs = renderToStaticMarkup(
    <TooltipProvider>
      <AgentsSwitch create="people" checked={false} onChange={() => undefined} />
    </TooltipProvider>,
  );
  assert.match(theirs, /aria-label="Los agentes de quienes pueden crear también pueden"/);
  const propose = renderToStaticMarkup(
    <TooltipProvider>
      <ProposeSwitch draft={{ propose: true } as never} set={() => undefined} />
    </TooltipProvider>,
  );
  assert.match(propose, /role="switch"[^>]*aria-label="[^"]+"/);
});

test('11: a project whose intake policy forbids creating is left out of the new-task choices', () => {
  const boards = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(creatableBoards(boards, new Set(['b'])), [{ id: 'a' }, { id: 'c' }]);
  assert.deepEqual(creatableBoards(boards, new Set()), boards);
});
