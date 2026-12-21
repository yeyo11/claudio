// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { MeshDevice, MeshIdentity, MeshProfileItemView, MeshProfileOutcome, MeshProfileView, MeshSettingsView, MeshSignatureRequest, MeshStatus, MyDevice } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { DeviceMark, MARK_HUES, markHue, MemberWord, PersonMark } from '@claudio/ui/components/marks';
import { SignatureWords } from '../src/components/SignatureHost';
import i18n from '../src/i18n';
import { meKeys } from '../src/lib/api/me';
import { cleanDigits, fitOf, keyHolders, kindOf, meshOff, mePhase, presenceOf, profileCut, sortProfile, splitDevices, takesByDefault, takesOf } from '../src/lib/me-model';
import { MeView } from '../src/pages/Me';
import { AdvancedFields } from '../src/pages/me/AdvancedFold';
import { CodeBoxes } from '../src/pages/me/CodeBoxes';
import { ProfileCard } from '../src/pages/me/ProfileCard';

// The Me page (docs/me-page.md): which screen each mesh status draws, the device list with its
// revoked fold, the profile's outcomes, the signature's words, and the marks of devices and people.
// The round trips (linking, revoking, deleting, confirming) are e2e/specs/me-page.spec.mjs.

const SELF = 'a'.repeat(64);
const LAPTOP = 'b'.repeat(64);
const TABLET = 'c'.repeat(64);
const PERSON = 'd'.repeat(64);

const identity = (extra: Partial<MeshIdentity> = {}): MeshIdentity => ({
  state: 'enrolled',
  deviceId: SELF,
  deviceName: 'PC-Yeyo',
  person: PERSON,
  personName: 'Yeyo',
  holdsPersonKey: true,
  holdsProfileKey: true,
  addrs: [],
  relay: null,
  qr: null,
  enrol: { state: 'idle' },
  ...extra,
});

const status = (extra: Partial<MeshStatus> = {}): MeshStatus => ({ availability: 'running', unavailable: null, identity: identity(), keysMissing: false, loadError: null, ...extra });

const device = (id: string, name: string, extra: Partial<MeshDevice> = {}): MeshDevice => ({ device: id, name, enrolledMs: Date.UTC(2026, 11, 1), holdsPersonKey: false, revoked: null, self: false, online: false, ...extra });

const DEVICES: MeshDevice[] = [
  device(LAPTOP, 'Portátil', { online: true }),
  device(SELF, 'PC-Yeyo', { self: true, online: true, holdsPersonKey: true }),
  device(TABLET, 'Tablet vieja', { revoked: { atMs: Date.UTC(2026, 11, 3), reason: 'la perdí en el tren' } }),
];

const item = (key: string, outcome: MeshProfileOutcome, extra: Partial<MeshProfileItemView> = {}): MeshProfileItemView => ({
  item: key,
  kind: key.slice(0, key.indexOf(':')),
  on: true,
  source: 'shared',
  from: { op: 'op', device: SELF, deviceName: 'PC-Yeyo', atMs: 1, origin: 'claudio', removed: false },
  overrides: [],
  conflict: null,
  guard: false,
  confirmed: false,
  result: { item: key, outcome, detail: null },
  ...extra,
});

function wrap(children: ReactNode, seed: (client: QueryClient) => void = () => {}) {
  const client = new QueryClient();
  seed(client);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <ToastProvider>
            <ConfirmProvider>{children}</ConfirmProvider>
          </ToastProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test.beforeEach(async () => {
  await i18n.changeLanguage('es');
});

test('each mesh status draws its own screen: off with its reason, starting, no person, enrolling, revoked and enrolled', () => {
  assert.equal(mePhase(undefined), 'loading');
  assert.equal(mePhase(status({ availability: 'unavailable', unavailable: { reason: 'no-binary', message: 'no binary' }, identity: null })), 'off');
  assert.equal(mePhase(status({ availability: 'stopped', identity: null })), 'off');
  assert.equal(mePhase(status({ availability: 'starting', identity: null })), 'starting');
  assert.equal(mePhase(status({ keysMissing: true })), 'keys-missing');
  assert.equal(mePhase(status({ identity: identity({ state: 'new', person: null }) })), 'new');
  assert.equal(mePhase(status({ identity: identity({ state: 'enrolling' }) })), 'enrolling');
  assert.equal(mePhase(status({ identity: identity({ state: 'revoked' }) })), 'revoked');
  assert.equal(mePhase(status()), 'enrolled');
  assert.equal(meshOff(status()), null);
  assert.equal(meshOff(status({ availability: 'unavailable', unavailable: { reason: 'vault-unsealed', message: '' } })), 'vault-unsealed');
});

test('with the mesh off the page says why and what to do, in words, and offers to check again only where that can help', () => {
  const html = wrap(<MeView status={status({ availability: 'unavailable', unavailable: { reason: 'no-binary', message: 'no mesh daemon binary' }, identity: null })} />);
  assert.match(text(html), /Tus dispositivos no están disponibles/);
  assert.match(text(html), /no tiene el programa claudio-mesh/);
  assert.match(html, /data-testid="me-check-again"/);
  const unsealed = wrap(<MeView status={status({ availability: 'unavailable', unavailable: { reason: 'vault-unsealed', message: '' }, identity: null })} />);
  assert.doesNotMatch(unsealed, /me-check-again/, 'a vault without a key needs a restart, not another try');
});

test('without a person the page offers to create one, to link to another Claudio or to recover, with one illustration', () => {
  const html = wrap(<MeView status={status({ identity: identity({ state: 'new', person: null, personName: null, holdsPersonKey: false }) })} />);
  for (const id of ['me-create', 'me-join', 'me-recover']) assert.match(html, new RegExp(`data-testid="${id}"`));
  assert.equal((html.match(/state-illustrated/g) ?? []).length, 1, 'a system state: one illustration');
});

test('on the new device the code to type on the other one is shown large, in two groups of three', () => {
  const html = wrap(<MeView status={status({ identity: identity({ state: 'enrolling', enrol: { state: 'waiting', code: '481207', target: SELF } }) })} />);
  assert.match(html, /data-testid="me-enrolling"/);
  assert.match(html, /<span>481<\/span><span>207<\/span>/);
});

test('an enrolled device lists its devices, this one first, and folds the revoked ones with their date and reason', () => {
  const html = wrap(<MeView status={status()} />, (client) => {
    client.setQueryData(meKeys.devices, { person: PERSON, personName: 'Yeyo', devices: DEVICES });
    client.setQueryData(meKeys.myDevices, [] as MyDevice[]);
    client.setQueryData(meKeys.pending, []);
  });
  const rows = [...html.matchAll(/data-testid="me-device" data-device="([0-9a-f]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rows, [SELF, LAPTOP]);
  assert.match(text(html), /Revocados · 1/);
  assert.match(html, /data-testid="me-link-open"/, 'a device with the person key links others');
  assert.match(text(html), /Este dispositivo tiene tu clave personal/);
  const { revoked } = splitDevices(DEVICES);
  assert.deepEqual(revoked.map((d) => d.name), ['Tablet vieja']);
});

test('a device without the person key offers no linking and says which devices hold it', () => {
  const html = wrap(<MeView status={status({ identity: identity({ holdsPersonKey: false }) })} />, (client) => {
    client.setQueryData(meKeys.devices, { person: PERSON, personName: 'Yeyo', devices: [device(SELF, 'PC-Yeyo', { self: true }), device(LAPTOP, 'Portátil', { holdsPersonKey: true })] });
  });
  assert.doesNotMatch(html, /data-testid="me-link-open"/);
  assert.match(text(html), /Tu clave personal está en Portátil/);
  assert.deepEqual(keyHolders(DEVICES), []);
});

test('presence and the version gap come from /me/devices, never guessed: on with its round trip, off with when it was seen', () => {
  const mine: MyDevice[] = [{ device: LAPTOP, name: 'Portátil', self: false, online: false, sinceMs: null, lastSeenMs: 5, rttMs: null, apiVersion: null, serves: false, fit: 'device-too-old', kind: 'laptop' }];
  assert.deepEqual(presenceOf(DEVICES[0] as MeshDevice, mine), { kind: 'offline', lastSeenMs: 5 });
  assert.deepEqual(presenceOf(DEVICES[1] as MeshDevice, mine), { kind: 'self' });
  assert.equal(fitOf(DEVICES[0] as MeshDevice, mine), 'device-too-old');
  assert.equal(fitOf(DEVICES[0] as MeshDevice, undefined), null);
});

test('every device is drawn by the kind it said in /me/devices, this one included; one that never said is the generic screen', () => {
  const at = (device: string, kind: MyDevice['kind'], self = false): MyDevice => ({ device, name: '', self, online: true, sinceMs: null, lastSeenMs: null, rttMs: null, apiVersion: null, serves: false, fit: 'unknown', kind });
  const mine = [at(SELF, 'server', true), at(LAPTOP, 'laptop')];
  assert.equal(kindOf(device(SELF, 'PC-Yeyo', { self: true }), mine), 'server');
  assert.equal(kindOf(device(LAPTOP, 'Portátil'), mine), 'laptop');
  assert.equal(kindOf(device(LAPTOP, 'Portátil'), [at(LAPTOP, null)]), 'unknown');
  assert.equal(kindOf(device(LAPTOP, 'Portátil'), undefined), 'unknown');
  const html = wrap(<MeView status={status()} />, (client) => {
    client.setQueryData(meKeys.devices, { person: PERSON, personName: 'Yeyo', devices: [device(SELF, 'PC-Yeyo', { self: true }), device(LAPTOP, 'Portátil')] });
    client.setQueryData(meKeys.myDevices, mine);
  });
  assert.match(html, /lucide-server/, 'this device as the server it said it is');
  assert.match(html, /lucide-laptop/, 'the other as the laptop it said it is');
});

test('step 2 of approving hands over the two switches as the five kinds the new device takes', () => {
  assert.deepEqual(takesOf({ tools: true, settings: true }), { plugins: true, mcpServers: true, userFiles: true, settings: true, claudioSettings: true });
  assert.deepEqual(takesOf({ tools: false, settings: true }), { plugins: false, mcpServers: false, userFiles: true, settings: true, claudioSettings: true });
  assert.deepEqual(takesOf({ tools: true, settings: false }), { plugins: true, mcpServers: true, userFiles: false, settings: false, claudioSettings: false });
});

test('what follows the person lists each item with its outcome, what needs them first, and folds a long list', () => {
  const items = [item('plugin:superpowers', 'applied'), item('mcp:pando', 'needs-confirmation'), item('mcp:context7', 'needs-secret'), item('plugin:sluice', 'not-installed'), item('file:CLAUDE.md', 'unchanged')];
  const sorted = sortProfile(items).map((i) => i.item);
  assert.deepEqual(sorted.slice(0, 2), ['mcp:context7', 'mcp:pando']);
  const view: MeshProfileView = { items, switches: { plugins: true, mcpServers: true, userFiles: true, settings: true, claudioSettings: true, secrets: {}, confirmed: {} }, secrets: [], blocked: [], lastApply: null };
  const html = wrap(<ProfileCard profile={view} error={null} thisDevice="PC-Rati" />);
  assert.match(text(html), /Lo que te sigue a PC-Rati/);
  assert.match(text(html), /superpowers Plugin · de PC-Yeyo Aplicado/);
  assert.match(text(html), /Por confirmar/);
  assert.match(text(html), /Necesita un secreto/);
  assert.match(html, /<code class="mono me-item-name"/, 'an item is named as the CLI names it');
  const many = Array.from({ length: 10 }, (_, i) => item(`plugin:p${i}`, 'applied'));
  assert.equal(profileCut(many), 6);
  assert.equal(profileCut(Array.from({ length: 8 }, (_, i) => item(`plugin:p${i}`, 'failed'))), 8, 'what needs the person is never folded');
  assert.deepEqual(takesByDefault(items), { tools: 4, settings: 1, secrets: 0 });
});

test('the six code boxes keep digits only, 16 px boxes that a paste fills at once', () => {
  assert.equal(cleanDigits('481 207'), '481207');
  assert.equal(cleanDigits('48a1-20799'), '481207');
  const html = renderToStaticMarkup(<CodeBoxes value="481" onChange={() => {}} label="Código" />);
  assert.equal((html.match(/<input/g) ?? []).length, 6);
  assert.match(html, /inputMode="numeric"|inputmode="numeric"/);
  assert.match(html, /aria-label="Cifra 1 de 6"/);
});

test('a signature says in words what will be signed, by kind, never only the daemon\'s summary', () => {
  const request = (kind: string, data: Record<string, unknown>): MeshSignatureRequest => ({ id: 'e'.repeat(32), kind, summary: 'English summary', data, atMs: 0, expiresMs: 90_000 });
  const enrol = text(renderToStaticMarkup(<SignatureWords request={request('enrol', { device: LAPTOP, name: 'Portátil', withPersonKey: true, replaces: null, replacesName: null })} />));
  assert.match(enrol, /Vincular Portátil como uno de tus dispositivos/);
  assert.match(enrol, /Recibe también tu clave personal/);
  assert.doesNotMatch(enrol, /English summary/);
  const revoke = text(renderToStaticMarkup(<SignatureWords request={request('revoke', { device: LAPTOP, name: 'Portátil', reason: 'robado' })} />));
  assert.match(revoke, /Revocar Portátil/);
  assert.match(revoke, /No se puede deshacer/);
  assert.match(revoke, /Motivo: «robado»/);
  const recovery = text(renderToStaticMarkup(<SignatureWords request={request('recovery-export', {})} />));
  assert.match(recovery, /archivo de recuperación/);
  const unknown = text(renderToStaticMarkup(<SignatureWords request={request('something-new', {})} />));
  assert.match(unknown, /English summary/, 'a kind this build does not know shows the daemon\'s words');
});

test('a shared project\'s changes are worded from the request\'s data in the person\'s language (5a)', () => {
  const request = (ops: unknown[]): MeshSignatureRequest => ({ id: 'e'.repeat(32), kind: 'project-owner', summary: 'In “scratch”: English summary', data: { project: 'scratch', projectName: 'scratch', ops }, atMs: 0, expiresMs: 90_000 });
  const approval = text(renderToStaticMarkup(<SignatureWords request={request([{ type: 'project.approval', approvers: 'members', required: 3 }])} />));
  assert.match(approval, /Quién aprueba la memoria compartida: todos los miembros\. Hacen falta 3 aprobaciones/);
  assert.doesNotMatch(approval, /English summary|approval/);
  const policy = text(renderToStaticMarkup(<SignatureWords request={request([{ type: 'project.policy', create: 'owner', agents: true, arrival: 'nobody' }])} />));
  assert.match(policy, /Quién crea tareas: solo tú \(también los agentes\)\. Las tareas asignadas van a nadie/);
  const unknownOp = text(renderToStaticMarkup(<SignatureWords request={request([{ type: 'project.approval', approvers: 'members', required: 1 }, { type: 'something.new' }])} />));
  assert.match(unknownOp, /English summary/, 'an op this build does not know shows the daemon\'s words');
});

test('a device is its kind\'s glyph in the monogram tile, tinted by a hue that is never a status hue; a person is round', () => {
  const html = renderToStaticMarkup(<DeviceMark device={LAPTOP} name="Portátil" kind="laptop" />);
  assert.match(html, /class="monogram monogram-glyph device-mark"/);
  assert.match(html, /<svg/);
  assert.doesNotMatch(html, />PO</, 'the glyph takes the letters\' place');
  assert.ok((Object.values(MARK_HUES) as number[]).includes(markHue(LAPTOP)));
  assert.equal(markHue(LAPTOP), markHue(LAPTOP), 'the same device has the same hue on every screen');
  assert.match(renderToStaticMarkup(<DeviceMark device={TABLET} name="Tablet" revoked />), /is-revoked/);
  const me = renderToStaticMarkup(<PersonMark person={PERSON} name="Yeyo" me />);
  assert.match(me, /person-mark is-me/);
  assert.match(me, />Y</);
  assert.match(renderToStaticMarkup(<MemberWord />), /class="member-word">miembro</);
});

test('Avanzado folds the relay and its token; a kept token is never shown, only said to be kept, and can be forgotten', () => {
  const own = 'https://relay.josegarrido.dev';
  const view = (extra: Partial<MeshSettingsView> = {}): MeshSettingsView => ({ settings: { binPath: null, relay: null, bind: [] }, binary: null, relayToken: false, effectiveRelay: 'n0', ownRelay: own, ...extra });
  const page = wrap(<MeView status={status()} />, (client) => client.setQueryData(meKeys.devices, { devices: DEVICES }));
  assert.match(page, /data-testid="me-advanced"/);
  assert.match(text(page), /Avanzado/);

  const none = wrap(<AdvancedFields />, (client) => client.setQueryData(meKeys.settings, view()));
  assert.match(text(none), /En uso: n0/);
  assert.match(none, /type="password"/);
  assert.doesNotMatch(none, /data-testid="me-relay-forget"/, 'nothing to forget');
  assert.match(text(none), /Solo para un relé propio/);

  const kept = wrap(<AdvancedFields />, (client) => client.setQueryData(meKeys.settings, view({ relayToken: true, effectiveRelay: own })));
  assert.match(text(kept), new RegExp(`En uso: ${own.replace(/[.]/g, '\\.')}`));
  assert.match(kept, new RegExp(`placeholder="${own}"`), 'the default relay is the person\'s own');
  assert.match(kept, /data-testid="me-relay-token"[^>]*value=""|value=""[^>]*data-testid="me-relay-token"/, 'the field is empty');
  assert.match(kept, /data-testid="me-relay-forget"/);
  assert.match(text(kept), /Guardado y cifrado/);

  // A vault without a key refuses the token: the field is not offered, and the row says why
  const blocked = wrap(<AdvancedFields />, (client) => {
    client.setQueryData(meKeys.settings, view());
    client.setQueryData(meKeys.status, status({ availability: 'unavailable', unavailable: { reason: 'vault-unsealed', message: '' }, identity: null }));
  });
  assert.doesNotMatch(blocked, /data-testid="me-relay-token"/);
  assert.match(text(blocked), /CLAUDIO_SECRET_KEY/);
});
