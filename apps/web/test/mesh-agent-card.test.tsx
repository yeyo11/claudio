// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { MeshClaimView, MeshInboxMessage, MeshWakePolicy, RemoteAgentEnd, SharedProject } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AgentMessageCard, isTeammate, MeshScope, type AgentEnd, type MeshDirectory } from '@claudio/chat-ui/components/AgentMessages';
import { deliveryWords, meshSentOf, readMeshEnvelope, type MeshSentView } from '@claudio/chat-ui/lib/mesh-messages';
import { readAgentEntry } from '@claudio/chat-ui/lib/agent-messages';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { meshEnvelope } from '../../../packages/core/src/coordination/envelope';
import i18n, { setLanguage } from '../src/i18n';
import { ApiRequestError } from '../src/api';
import { ClaimChip, claimsOnChat, PartOfClaim, waitingNames, WaitingList, type ChatMesh } from '../src/pages/chat/MeshParts';
import { budgetValue, memberLimit, retryWake, SUGGESTED_BELL_RINGS, SUGGESTED_CLAIMS_PER_PERSON, SUGGESTED_DAILY_CAP, SUGGESTED_INTERVAL_MINUTES, wakeBudgets, wakeErrorWords, WakeRow, wakeSummary } from '../src/pages/me/WakeCard';
import { sharingApi, sharingKeys } from '../src/lib/api/sharing';

// The agent message card across devices and people, the claims a chat shows and the wake rule in words
// (docs/mesh-agent-card.md). The round trips are e2e/specs/mesh-agent-messages.spec.mjs.

(globalThis as { React?: typeof React }).React = React;

const ME = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const end = (person: string, name: string, device: string, agent: string | null): RemoteAgentEnd => ({ kind: 'remote', person: { id: person, name }, device: { id: 'd'.repeat(64), name: device }, agent, chat: 'c', project: 'm' });
const directory: MeshDirectory = { me: ME, received: () => null, sent: () => null, deviceKind: () => 'server' };

const textOf = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');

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
  assert.deepEqual(claimsOnChat([onItem('i9', 'AGN-9')], items), []);
  assert.deepEqual(claimsOnChat([onItem('i12', 'AGN-12')], []), []);
  assert.deepEqual(claimsOnChat([branch], items), [branch]);
  const item = onItem('i12', 'AGN-12');
  assert.deepEqual(claimsOnChat([branch, item], items), [item]);
});

test('the chip says who holds the item, or that another chat of mine does', () => {
  setLanguage('es');
  const chip = (c: MeshClaimView) => {
    const mesh: ChatMesh = { on: true, me: ME, directory, claims: [c], waiting: [] };
    return renderToStaticMarkup(<ClaimChip mesh={mesh} items={[{ id: 'i12', branch: null }]} />);
  };
  assert.match(textOf(chip(onItem('i12', 'AGN-12'))), /Ana tiene la reserva de AGN-12/);
  assert.match(textOf(chip(claim({ kind: 'item', sharedId: 's', itemId: 'i12', key: 'AGN-12' }, ME))), /Otro chat tuyo tiene la reserva de AGN-12/);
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
  // No daily cap, the default: the rule names who, and no limit
  assert.equal(wakeSummary(t, policy({ mode: 'members', dailyCap: null }), names), 'Los miembros');
  assert.equal(wakeSummary(t, policy({ mode: 'listed', people: ['c'], dailyCap: null }), names), 'Rubén');
});

test('a stored wake budget of null is off, and switching it on fills the suggestion; off saves null', () => {
  const budgets = wakeBudgets({ dailyCap: null, minIntervalMs: null });
  assert.deepEqual(budgets, { dailyCap: { on: false, value: SUGGESTED_DAILY_CAP }, minutes: { on: false, value: SUGGESTED_INTERVAL_MINUTES } });
  assert.equal(budgetValue(budgets.dailyCap, SUGGESTED_DAILY_CAP), null, 'off saves null');
  assert.equal(budgetValue({ ...budgets.dailyCap, on: true }, SUGGESTED_DAILY_CAP), 20, 'switched on, the suggested value');
  assert.equal(budgetValue({ on: true, value: undefined }, SUGGESTED_INTERVAL_MINUTES), 10, 'an emptied field saves the suggestion');
  assert.deepEqual(wakeBudgets({ dailyCap: 5, minIntervalMs: 120_000 }), { dailyCap: { on: true, value: 5 }, minutes: { on: true, value: 2 } });
  for (const lang of ['en', 'es'] as const) assert.ok(i18n.getFixedT(lang, 'me')('wake.limitsNote').length > 10, `the rule in words, ${lang}`);
});

// The owner's ruling 1 (M6 of the security review): the limits on what other members may cause are on by
// default; absent from a stored policy, the default (on) stands; the person's null is off
test("the bell's limit and the claims cap per member are on when absent, off when the person said null", () => {
  assert.deepEqual(memberLimit(undefined, SUGGESTED_BELL_RINGS), { on: true, value: 10 });
  assert.deepEqual(memberLimit(null, SUGGESTED_CLAIMS_PER_PERSON), { on: false, value: 256 });
  assert.equal(budgetValue(memberLimit(null, SUGGESTED_BELL_RINGS), SUGGESTED_BELL_RINGS), null, 'off saves null');
  assert.equal(budgetValue(memberLimit(undefined, SUGGESTED_BELL_RINGS), SUGGESTED_BELL_RINGS), 10);
  assert.deepEqual(memberLimit(4, SUGGESTED_BELL_RINGS), { on: true, value: 4 });
  for (const lang of ['en', 'es'] as const) {
    const t = i18n.getFixedT(lang, 'me');
    for (const key of ['wake.othersTitle', 'wake.bellRings', 'wake.bellRingsHint', 'wake.bellRingsLabel', 'wake.claimsPerPerson', 'wake.claimsPerPersonHint'] as const) assert.notEqual(t(key), key, `${key}, ${lang}`);
  }
  // The card says whom these limits protect from, and that they start on
  assert.match(i18n.getFixedT('en', 'me')('wake.limitsNote'), /other people's agents.*on by default/);
  assert.match(i18n.getFixedT('es', 'me')('wake.limitsNote'), /agentes de otras personas.*activos de forma predeterminada/);
});

// ---------- long names, several holders and the waiting messages (the UI review's B6, B7, X2 B) ----------

const LUIS = 'e'.repeat(64);
const LONG_NAME = 'Luis Alberto Fernández de la Vega';
const LONG_DEVICE = 'Servidor de casa en el trastero';

test('the composer chip marks the names as what gives way and the key as what stays', () => {
  setLanguage('es');
  const long = { ...onItem('i12', 'AGN-12'), holder: { person: LUIS, device: 'd', chat: 'c3', personName: LONG_NAME } };
  const mesh: ChatMesh = { on: true, me: ME, directory, claims: [long], waiting: [] };
  const html = renderToStaticMarkup(<ClaimChip mesh={mesh} items={[{ id: 'i12', branch: null }]} />);
  assert.match(html, new RegExp(`<span class="chat-claim-who">${LONG_NAME}</span> tiene la reserva de <span class="chat-claim-key">AGN-12</span>`));
  assert.match(html, /title="Luis Alberto Fernández de la Vega tiene la reserva de AGN-12 · /, 'the whole sentence, untagged, in its title');
});

test('two people holding one item are both named, as the board names them, with a mark each', () => {
  setLanguage('es');
  const ana = onItem('i12', 'AGN-12');
  const luis = { ...ana, holder: { person: LUIS, device: 'd', chat: 'c3', personName: 'Luis' } };
  const anaAgain = { ...ana, holder: { ...ana.holder, chat: 'c4' } };
  const items = [{ id: 'i12', branch: null }];
  assert.equal(claimsOnChat([ana, luis, onItem('i9', 'AGN-9')], items).length, 2);
  const mesh: ChatMesh = { on: true, me: ME, directory, claims: [ana, luis, anaAgain], waiting: [] };
  const chip = renderToStaticMarkup(<ClaimChip mesh={mesh} items={items} />);
  assert.match(textOf(chip), /Ana y Luis tienen la reserva de AGN-12/);
  assert.equal(chip.match(/person-mark/g)?.length, 2, 'one mark per person, however many of their chats hold it');
  assert.match(textOf(renderToStaticMarkup(<PartOfClaim mesh={mesh} itemId="i12" />)), /Ana y Luis tienen la reserva/);
});

test("a long recipient and a delivery word stay inside the card: the word is cut with its whole text in a title", () => {
  const to = end(LUIS, LONG_NAME, '', null);
  const view: MeshSentView = { to: { person: LUIS, name: LONG_NAME }, state: 'sent', offline: [{ device: 'd', name: LONG_DEVICE }] };
  const { html } = card({ kind: 'you' }, to, view);
  assert.match(html, /<span class="agent-msg-delivery" data-testid="agent-msg-delivery" data-state="sent" title="En cola · Servidor de casa en el trastero apagado">/);
  assert.match(html, /<span class="agent-msg-delivery-text">En cola · Servidor de casa en el trastero apagado<\/span>/);
  assert.ok(!/agent-msg-name is-short" title="Luis/.test(html), 'a real name gives way, as no single word does');
});

test("a person's mark in a message card is the round person mark, never a device's square", () => {
  const { html } = card(end(ANA, 'Ana', 'PC-Ana', 'backend'), { kind: 'lead' });
  assert.match(html, /class="[^"]*person-mark[^"]*agent-msg-mark/);
});

const waitingFrom = (person: string, name: string, device: string, text: string): MeshInboxMessage => ({
  id: `m-${person[0]}-${text.length}`,
  chatId: 'c',
  from: { ...end(person, name, device, null), device: { id: person, name: device } },
  text,
  state: 'queued',
  reason: null,
  sentAt: '2026-12-19T10:00:00Z',
  receivedAt: '2026-12-19T10:00:00Z',
  deliveredAt: null,
  woke: false,
});

test("the waiting bar names another of my devices by the device, never me", () => {
  const messages = [waitingFrom(ME, 'Yeyo', LONG_DEVICE, 'hola'), waitingFrom(ANA, 'Ana', 'PC-Ana', 'hola'), waitingFrom(ANA, 'Ana', 'PC-Ana', 'otra')];
  assert.equal(waitingNames(messages, ME), `${LONG_DEVICE}, Ana`);
});

test('a waiting message is cut at two lines over the composer and whole in the sheet', () => {
  setLanguage('es');
  const words = 'una frase larga '.repeat(40);
  const mesh: ChatMesh = { on: true, me: ME, directory, claims: [], waiting: [waitingFrom(LUIS, LONG_NAME, 'PC', words)] };
  const list = (clamp: boolean) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <WaitingList messages={mesh.waiting} mesh={mesh} clamp={clamp} />
      </MemoryRouter>,
    );
  assert.match(list(true), /class="chat-waiting-text is-clamped"/);
  const sheet = list(false);
  assert.match(sheet, /class="chat-waiting-text">/);
  assert.ok(sheet.includes(words.trim()), 'every word is there');
  assert.match(sheet, /chat-waiting-from.*<span class="member-word">/, 'the member word sits inside the sender, beside the name');
});

test("a refused save of the wake rule speaks the person's language, never the server's English", () => {
  setLanguage('es');
  const t = i18n.getFixedT('es', 'me');
  const tSharing = i18n.getFixedT('es', 'sharing');
  assert.equal(wakeErrorWords(t, tSharing, new ApiRequestError('project is not shared', 409, undefined, 'not-shared')), tSharing('errors.not-shared'));
  assert.equal(wakeErrorWords(t, tSharing, new ApiRequestError('wake policy store exploded', 500)), 'Algo ha fallado. Vuelve a intentarlo en un momento.');
  assert.equal(wakeErrorWords(t, tSharing, new TypeError('Failed to fetch')), 'Algo ha fallado. Vuelve a intentarlo en un momento.');
});

// A wake rule that fails to load says why and offers a retry, never an endless disabled "Cargando…"
// (WCAG 2.5.3: the button's accessible name holds the words it shows)
const SHARED: SharedProject = {
  projectId: 'p1',
  meshProject: 'm1',
  name: 'claudio',
  owner: ANA,
  ownerName: 'Ana',
  role: 'member',
  remote: null,
  hash: 'h',
  items: 0,
  members: [],
  since: '2026-12-01T00:00:00.000Z',
};
const RULE: MeshWakePolicy = { mode: 'members', people: [], dailyCap: 20, minIntervalMs: 600_000, quotaGuard: 0.85, allowBypass: false };

const wakeRow = (client: QueryClient) =>
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ul>
        <WakeRow shared={SHARED} />
      </ul>
    </QueryClientProvider>,
  );

/** The trigger's accessible name and the words it shows */
function trigger(html: string): { name: string; shown: string; disabled: boolean } | null {
  const tag = html.match(/<button[^>]*data-testid="me-wake-open"[^>]*>([\s\S]*?)<\/button>/);
  if (!tag) return null;
  const open = tag[0].slice(0, tag[0].indexOf('>') + 1);
  return { name: open.match(/aria-label="([^"]*)"/)?.[1] ?? '', shown: textOf(tag[1] ?? '').trim(), disabled: / disabled=""/.test(open) };
}

test('the wake trigger names itself with the words it shows, loading or loaded', async (t) => {
  setLanguage('es');
  const loading = trigger(wakeRow(new QueryClient()));
  assert.ok(loading, 'the trigger is there while the rule loads');
  assert.equal(loading.shown, 'Cargando…');
  assert.ok(loading.name.includes(loading.shown), `"${loading.name}" holds "${loading.shown}"`);
  const client = new QueryClient();
  t.mock.method(sharingApi, 'wake', async () => RULE);
  await client.fetchQuery({ queryKey: sharingKeys.wake(SHARED.projectId), queryFn: () => sharingApi.wake(SHARED.projectId) });
  const loaded = trigger(wakeRow(client));
  assert.ok(loaded);
  assert.equal(loaded.shown, 'Los miembros · 20 al día');
  assert.ok(loaded.name.startsWith(loaded.shown), `"${loaded.name}" starts with "${loaded.shown}"`);
  assert.ok(loaded.name.includes(SHARED.name), 'and says which project it changes');
  assert.equal(loaded.disabled, false);
});

test('a wake rule that fails to load says why and retries, instead of loading for ever', async (t) => {
  setLanguage('es');
  // A static render is a fresh mount, which would read again; the row in the app is already mounted when its read fails
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
  t.mock.method(sharingApi, 'wake', async () => {
    throw new ApiRequestError('mesh daemon unreachable', 503, undefined, 'mesh-unavailable');
  });
  await client
    .fetchQuery({ queryKey: sharingKeys.wake(SHARED.projectId), queryFn: () => sharingApi.wake(SHARED.projectId), retry: false })
    .catch(() => undefined);
  const failed = wakeRow(client);
  assert.equal(trigger(failed), null, 'no disabled trigger stuck on "Cargando…"');
  assert.doesNotMatch(failed, /Cargando/);
  assert.match(failed, /data-testid="me-wake-error"/);
  const text = textOf(failed);
  assert.ok(text.includes('No se ha podido cargar la regla'), text);
  assert.ok(text.includes(i18n.getFixedT('es', 'sharing')('errors.mesh-unavailable')), 'the reason, in the person\'s words');
  assert.doesNotMatch(text, /unreachable/, "never the server's English");
  const retry = failed.match(/<button[^>]*data-testid="me-wake-retry"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(retry, 'a retry button');
  assert.equal(textOf(retry[1] ?? '').trim(), 'Reintentar');
  assert.match(retry[0], /aria-label="Reintentar[^"]*claudio"/, 'its name starts with what it shows and names the project');
  // A failure the sharing routes do not name still says why in the person's words: no answer at all
  // (the client's status 0), or a server that answered with a failure
  t.mock.method(sharingApi, 'wake', async () => {
    throw new ApiRequestError('Network error', 0, 'Failed to fetch');
  });
  await retryWake(client, SHARED.projectId);
  assert.ok(textOf(wakeRow(client)).includes('No se ha podido cargar la regla. No hay conexión con el servidor.'), textOf(wakeRow(client)));
  assert.doesNotMatch(wakeRow(client), /Failed to fetch/);
  t.mock.method(sharingApi, 'wake', async () => {
    throw new ApiRequestError('wake policy store exploded', 500);
  });
  await retryWake(client, SHARED.projectId);
  assert.ok(textOf(wakeRow(client)).includes('El servidor ha fallado al leerla.'));
  assert.doesNotMatch(wakeRow(client), /exploded/);
  // The retry reads the rule again, and the row shows it
  t.mock.method(sharingApi, 'wake', async () => RULE);
  await retryWake(client, SHARED.projectId);
  const back = wakeRow(client);
  assert.doesNotMatch(back, /me-wake-error/);
  const loaded = trigger(back);
  assert.ok(loaded);
  assert.equal(loaded.shown, 'Los miembros · 20 al día');
  assert.equal(loaded.disabled, false);
});
