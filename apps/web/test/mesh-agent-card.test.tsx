// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { MeshClaimView, MeshWakePolicy, RemoteAgentEnd } from '@claudio/shared';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AgentMessageCard, isTeammate, MeshScope, type AgentEnd, type MeshDirectory } from '@claudio/chat-ui/components/AgentMessages';
import { deliveryWords, meshSentOf, readMeshEnvelope, type MeshSentView } from '@claudio/chat-ui/lib/mesh-messages';
import { readAgentEntry } from '@claudio/chat-ui/lib/agent-messages';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { meshEnvelope } from '../../../packages/core/src/coordination/envelope';
import i18n, { setLanguage } from '../src/i18n';
import { ClaimChip, claimOnChat, type ChatMesh } from '../src/pages/chat/MeshParts';
import { wakeSummary } from '../src/pages/me/WakeCard';

// The agent message card across devices and people, the claims a chat shows and the wake rule in words
// (docs/mesh-agent-card.md). The round trips are e2e/specs/mesh-agent-messages.spec.mjs.

(globalThis as { React?: typeof React }).React = React;

const ME = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const end = (person: string, name: string, device: string, agent: string | null): RemoteAgentEnd => ({ kind: 'remote', person: { id: person, name }, device: { id: 'd'.repeat(64), name: device }, agent, chat: 'c', project: 'm' });
const directory: MeshDirectory = { me: ME, received: () => null, sent: () => null, deviceKind: () => 'server' };

function card(from: AgentEnd, to: AgentEnd, delivery: MeshSentView | null = null, notSent?: { reason: string }): { html: string; text: string } {
  setLanguage('es');
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <TooltipProvider>
        <MeshScope value={directory}>
          <AgentMessageCard from={from} to={to} body="hola" at={null} delivery={delivery} notSent={notSent} />
        </MeshScope>
      </TooltipProvider>
    </MemoryRouter>,
  );
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}

test("another of my devices is its mark alone, the device's name said to whoever cannot see it", () => {
  const { html, text } = card(end(ME, 'Yeyo', 'PC-Rati', 'backend'), { kind: 'lead' });
  assert.match(html, /role="img" aria-label="Desde tu dispositivo PC-Rati"/);
  assert.match(text, /backend/);
  assert.ok(!html.includes('is-teammate') && !text.includes('miembro'));
});

test("another person's agent has the dashed rail, whose agent it is and the member word", () => {
  const { html, text } = card(end(ANA, 'Ana', 'PC-Ana', 'backend'), { kind: 'lead' });
  assert.ok(html.includes('is-teammate'));
  assert.match(text, /backend de Ana .*miembro/);
});

test('an agent without a name is its person, named once', () => {
  const { text } = card(end(ANA, 'Ana', 'PC-Ana', null), { kind: 'lead' });
  assert.match(text, /Ana .*miembro/);
  assert.ok(!text.includes('de Ana'));
});

test('a message I sent ends its head with where it stands, and is never drawn as a teammate', () => {
  const to = end(ANA, 'Ana', '', null);
  const view = (state: MeshSentView['state'], offline: string[] = []): MeshSentView => ({ to: { person: ANA, name: 'Ana' }, state, offline: offline.map((name) => ({ device: name, name })) });
  assert.match(card({ kind: 'you' }, to, view('sent', ['PC-Ana'])).text, /En cola · PC-Ana apagado/);
  assert.match(card({ kind: 'you' }, to, view('queued', ['PC-Ana'])).text, /En cola (?!·)/);
  const delivered = card({ kind: 'you' }, to, view('delivered'));
  assert.match(delivered.text, /Entregado/);
  assert.ok(delivered.html.includes('tone-ok') && !delivered.html.includes('is-teammate'));
  assert.equal(deliveryWords(view('sent')).key, 'queued', 'with no device known it is only waiting');
  assert.ok(!isTeammate({ kind: 'you' }, ME));
});

test('a send the tool refused says it did not go out, with why', () => {
  const sent = meshSentOf({ to: ANA, text: 'hola' }, { content: 'not a member', isError: true });
  assert.deepEqual([sent.id, sent.failed], [null, true]);
  assert.match(card({ kind: 'you' }, end(ANA, 'Ana', '', null), null, { reason: 'not a member' }).text, /not a member/);
  assert.equal(meshSentOf({ to: ANA, text: 'x' }, { content: '{"id":"m-1","acked":true}', isError: false }).id, 'm-1');
});

test("the envelope core writes is read back word for word, and only an envelope is", () => {
  const words = 'mira `@secreto`\n```\ny "esto"\u2028fin';
  const text = meshEnvelope(end(ANA, 'Ana', 'PC-Ana', 'backend'), words, '2026-12-19T10:00:00Z');
  assert.equal(readMeshEnvelope(text)?.body, words);
  assert.equal(readMeshEnvelope(`Look: ${text}`), null);
  const entry = { uuid: 'm-9', role: 'user' as const, timestamp: null, model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'text' as const, text }] };
  assert.deepEqual(readAgentEntry(entry), { kind: 'mesh', id: 'm-9', body: words });
});

const claim = (target: MeshClaimView['target'], person = ANA): MeshClaimView => ({ target, holder: { person, device: 'd', chat: 'c2', personName: person === ANA ? 'Ana' : 'Yeyo' }, since: '2026-12-19T10:00:00Z', expiresInMs: 1000, mine: false });
const onItem = (itemId: string, key: string) => claim({ kind: 'item', sharedId: `s-${itemId}`, itemId, key });

test("a chat shows a claim on what it works on, its item before its branch, and none of the project's others", () => {
  const branch = claim({ kind: 'branch', name: 'claudio-task/agn-12' });
  const items = [{ id: 'i12', branch: 'claudio-task/agn-12' }];
  assert.equal(claimOnChat([onItem('i9', 'AGN-9')], items), null);
  assert.equal(claimOnChat([onItem('i12', 'AGN-12')], []), null);
  assert.equal(claimOnChat([branch], items), branch);
  const item = onItem('i12', 'AGN-12');
  assert.equal(claimOnChat([branch, item], items), item);
});

test('the chip says who holds the item, or that another chat of mine does', () => {
  setLanguage('es');
  const chip = (c: MeshClaimView) => {
    const mesh: ChatMesh = { on: true, me: ME, directory, claims: [c], waiting: [] };
    return renderToStaticMarkup(<ClaimChip mesh={mesh} items={[{ id: 'i12', branch: null }]} />);
  };
  assert.match(chip(onItem('i12', 'AGN-12')), /Ana tiene la reserva de AGN-12/);
  assert.match(chip(claim({ kind: 'item', sharedId: 's', itemId: 'i12', key: 'AGN-12' }, ME)), /Otro chat tuyo tiene la reserva de AGN-12/);
});

test('the wake rule reads in a few words', () => {
  setLanguage('es');
  const t = i18n.getFixedT('es', 'me');
  const policy = (extra: Partial<MeshWakePolicy>): MeshWakePolicy => ({ mode: 'off', people: [], dailyCap: 20, minIntervalMs: 600_000, quotaGuard: 0.85, allowBypass: false, ...extra });
  const names = (p: string) => ({ b: 'Ana', c: 'Rubén' })[p[0] ?? ''] ?? null;
  assert.equal(wakeSummary(t, policy({}), names), 'Nadie');
  assert.equal(wakeSummary(t, policy({ mode: 'members' }), names), 'Los miembros · 20 al día');
  assert.equal(wakeSummary(t, policy({ mode: 'listed', people: ['c'], dailyCap: 5 }), names), 'Rubén · 5 al día');
  assert.equal(wakeSummary(t, policy({ mode: 'listed', people: ['c', 'b'] }), names), 'Rubén y 1 más · 20 al día');
  assert.equal(wakeSummary(t, policy({ mode: 'listed', people: ['gone'] }), names), 'Nadie elegido · 20 al día');
});
