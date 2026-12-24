// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AppSettingValues, SettingsState, TelemetryLedgerEntry, TelemetryState } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { keys } from '../src/api';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { SetupTelemetry } from '../src/components/telemetry/SetupTelemetry';
import { TelemetryNotice } from '../src/components/telemetry/TelemetryNotice';
import i18n, { setLanguage } from '../src/i18n';
import { levelFor, noticeDue, setupAsks, TELEMETRY_KEY } from '../src/lib/api/telemetry';
import { isHubOnlySection } from '../src/lib/server-routes';
import { reportSubject } from '../src/lib/telemetry-report';
import { PrivacySection } from '../src/pages/config/PrivacySection';
import { sectionsOf } from '../src/pages/config/settingsGroups';
import { SETTINGS_INDEX } from '../src/pages/config/settingsIndex';
import { TelemetryDetail } from '../src/pages/config/TelemetryDetail';

// The notice, the setup assistant's card, Settings → General → Diagnostics and usage and What we
// send (docs/plans/telemetry.md): usage is off until a person turns it on, a level the machine
// decided is held and says why, and the ledger shows each report as the server stored it.

const STATE: TelemetryState = {
  level: 'errors',
  source: 'default',
  noticeSeen: false,
  installId: '2b0d7b3e-1c2a-4f5e-9a10-3f6f0c6f9e21',
  dsn: 'https://abc@o1.ingest.example.invalid/1',
  release: 'claudio@0.24.0',
  environment: 'production',
  tracesSampleRate: 0.02,
};
const forced = (patch: Partial<TelemetryState>): TelemetryState => ({ ...STATE, source: 'env', ...patch });
const DO_NOT_TRACK = forced({ level: 'off', forcedBy: 'do-not-track', variable: 'DO_NOT_TRACK', dsn: null, installId: null });
const UNBUILT: TelemetryState = { ...STATE, level: 'off', forcedBy: 'no-dsn', dsn: null, installId: null };

function render(children: ReactNode, state: TelemetryState, { sent = [] as TelemetryLedgerEntry[], path = '/', changed = false } = {}) {
  const client = new QueryClient();
  client.setQueryData(TELEMETRY_KEY, state);
  client.setQueryData([...TELEMETRY_KEY, 'sent'], sent);
  const row = { changed, source: changed ? ('stored' as const) : ('default' as const) };
  client.setQueryData<SettingsState>(keys.settingsState, { settings: { 'privacy.errors': { ...row, default: true }, 'privacy.usage': { ...row, default: false } } });
  client.setQueryData(keys.appSettings, { telemetry: state.level } as unknown as AppSettingValues);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <ToastProvider>
            <ConfirmProvider>{children}</ConfirmProvider>
          </ToastProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
/** Each switch in the order drawn, as [on, held] */
const switches = (html: string): [boolean, boolean][] =>
  [...html.matchAll(/<button[^>]*role="switch"[^>]*>/g)].map(([tag]) => [tag.includes('aria-checked="true"'), tag.includes('disabled=""')]);

const speak = async (language: 'en' | 'es') => {
  setLanguage(language);
  await i18n.changeLanguage(language);
};

test.beforeEach(() => speak('en'));
test.after(() => speak('en'));

test('the two switches are one level, and usage is never counted without error reports', () => {
  assert.equal(levelFor(true, false), 'errors');
  assert.equal(levelFor(true, true), 'all');
  assert.equal(levelFor(false, true), 'off');
});

test('a notice is owed only while something is sent that nobody was told about', () => {
  assert.equal(noticeDue(STATE), true);
  assert.equal(noticeDue({ ...STATE, noticeSeen: true }), false);
  for (const quiet of [{ ...STATE, level: 'off' as const }, DO_NOT_TRACK, UNBUILT]) assert.equal(noticeDue(quiet), false);
});

test('the setup assistant asks where there is something to decide or to be told', () => {
  assert.equal(setupAsks(STATE), true);
  // Its own switch turned reports off: the card stays to turn them back on
  assert.equal(setupAsks({ ...STATE, level: 'off', source: 'file' }), true);
  assert.equal(setupAsks(forced({ forcedBy: 'env', variable: 'CLAUDIO_TELEMETRY' })), true);
  assert.equal(setupAsks(forced({ level: 'off', forcedBy: 'env', variable: 'CLAUDIO_TELEMETRY' })), false);
  for (const quiet of [DO_NOT_TRACK, UNBUILT, { ...STATE, noticeSeen: true }]) assert.equal(setupAsks(quiet), false);
});

test("the setup assistant's card has error reports on and usage counts off", () => {
  const html = render(<SetupTelemetry state={STATE} />, STATE);
  assert.deepEqual(switches(html), [
    [true, false],
    [false, false],
  ]);
  assert.match(text(html), /Never prompts, code, paths or names\./);
  assert.match(text(html), /What we send/);
  assert.match(text(html), /Change these later in Settings → General/);
});

test("Home's notice asks about usage with the switch off and offers the three answers", () => {
  const html = render(<TelemetryNotice />, STATE);
  assert.deepEqual(switches(html), [[false, false]]);
  assert.match(html, /data-action="telemetry-off"/);
  assert.match(html, /data-action="telemetry-what"[^>]*href="\/settings\/general\/telemetry"/);
  assert.match(html, /data-action="telemetry-seen"/);
});

test("Home's notice is not drawn once seen, or with nothing being sent", () => {
  for (const quiet of [{ ...STATE, noticeSeen: true }, { ...STATE, level: 'off' as const }, DO_NOT_TRACK, UNBUILT]) {
    assert.ok(!render(<TelemetryNotice />, quiet).includes('telemetry-notice'));
  }
});

test('a level a deploy fixed is told, held, and not offered to turn off', () => {
  const html = render(<TelemetryNotice />, forced({ level: 'all', forcedBy: 'env', variable: 'CLAUDIO_TELEMETRY' }));
  assert.deepEqual(switches(html), [[true, true]]);
  assert.ok(!html.includes('data-action="telemetry-off"'));
  assert.match(text(html), /Set by CLAUDIO_TELEMETRY where Claudio runs\./);
});

test('Settings draws the two switches, the id and the way to what was sent', () => {
  const html = render(<PrivacySection />, STATE);
  assert.deepEqual(switches(html), [
    [true, false],
    [false, false],
  ]);
  for (const setting of ['privacy.errors', 'privacy.usage', 'privacy.install-id']) assert.ok(html.includes(`data-setting="${setting}"`), setting);
  assert.match(html, /class="mono telemetry-install-id">2b0d7b3e-/);
  assert.match(html, /href="\/settings\/general\/telemetry"/);
  assert.match(text(html), /Regenerate/);
});

test('with error reports off, usage counts cannot be turned on, and a changed row offers Reset', () => {
  const html = render(<PrivacySection />, { ...STATE, level: 'off', source: 'file', dsn: null }, { changed: true });
  assert.deepEqual(switches(html), [
    [false, false],
    [false, true],
  ]);
  assert.match(html, /data-shown="true"/);
  assert.match(text(html), /Turn on error reports to count usage/);
});

test('a level the machine holds is read-only and names why, with no Reset', () => {
  for (const [state, why] of [
    [DO_NOT_TRACK, /Off: DO_NOT_TRACK is set where Claudio runs\./],
    [UNBUILT, /this build has no address to send reports to/],
    [forced({ level: 'off', forcedBy: 'ci', variable: 'CI', dsn: null }), /Off in CI: CI is set/],
  ] as const) {
    const html = render(<PrivacySection />, state, { changed: true });
    assert.deepEqual(switches(html), [
      [false, true],
      [false, true],
    ]);
    assert.match(text(html), why);
    assert.ok(!html.includes('pref-row-change'), 'no Reset on a held row');
  }
});

test('General carries the section between Updates and Install, and search finds its rows', () => {
  assert.deepEqual(sectionsOf('general'), ['appearance', 'notifications', 'updates', 'privacy', 'install']);
  for (const row of ['errors', 'usage', 'install-id', 'sent']) assert.ok(SETTINGS_INDEX.some((entry) => entry.id === `privacy.${row}`), row);
});

test("another device's Settings do not show what it sends", () => {
  assert.equal(isHubOnlySection('privacy', 'device:abc'), true);
  assert.equal(isHubOnlySection('updates', 'device:abc'), false);
});

const report = (patch: Partial<TelemetryLedgerEntry>): TelemetryLedgerEntry => ({
  id: 1,
  createdAt: '2026-12-24T10:00:00.000Z',
  kind: 'error',
  state: 'sent',
  sentAt: '2026-12-24T10:00:01.000Z',
  event: { exception: { values: [{ type: 'TypeError', value: '<w>' }] } },
  ...patch,
});

test('a report is named by its error class or its route', () => {
  assert.equal(reportSubject(report({}).event), 'TypeError');
  assert.equal(reportSubject({ type: 'transaction', transaction: 'GET /chats/:id' }), 'GET /chats/:id');
  assert.equal(reportSubject(null), '');
  assert.equal(reportSubject({ message: 'nothing to name' }), '');
});

test('What we send lists each report with its state, and the level with its source', () => {
  const sent = [report({}), report({ id: 2, kind: 'transaction', state: 'queued', sentAt: null, event: { transaction: '/chats/:id' } }), report({ id: 3, state: 'dropped', event: null })];
  const html = render(<TelemetryDetail />, STATE, { sent });
  const read = text(html);
  assert.equal([...html.matchAll(/class="telemetry-report"/g)].length, 3);
  for (const words of ['TypeError', '/chats/:id', 'Sent', 'Waiting', 'Not sent', 'The default', 'What can be sent', 'What is never sent', 'Send a test report']) assert.ok(read.includes(words), words);
  // Only a report that left is done; a waiting or dropped one claims no health
  assert.equal([...html.matchAll(/badge-ok/g)].length, 1);
  assert.match(html, /data-action="telemetry-test"(?![^>]*disabled)/);
});

test('with reports off by choice the test is held; where nobody can turn them on it is not offered', () => {
  const chosen = render(<TelemetryDetail />, { ...STATE, level: 'off', source: 'file', dsn: null });
  assert.match(chosen, /data-action="telemetry-test"[^>]*disabled=""/);
  assert.match(text(chosen), /Nothing yet/);
  for (const state of [UNBUILT, DO_NOT_TRACK]) assert.doesNotMatch(render(<TelemetryDetail />, state), /telemetry-test/);
});

test('the Spanish copy', async () => {
  await speak('es');
  const read = text(render(<TelemetryNotice />, STATE) + render(<PrivacySection />, STATE));
  for (const words of ['Claudio envía informes de errores', 'Recuentos de uso', 'Qué enviamos', 'Entendido', 'Desactivar los informes', 'Id de instalación']) assert.ok(read.includes(words), words);
});
