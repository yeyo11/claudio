// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import type {
  ChatContinuedOn,
  ChatSummary,
  DeviceContinuePlan,
  DeviceCopiesView,
  MyDevice,
  MyDeviceChat,
  MyDeviceListStatus,
  MyDeviceOrchestration,
  OrchestrationSummary,
} from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { setActiveServer } from '@claudio/ui/lib/server-scope';
import i18n, { setLanguage } from '../src/i18n';
import en from '../src/i18n/locales/en/devices.json';
import es from '../src/i18n/locales/es/devices.json';
import { AllDevicesChats, AllDevicesOrchestrations } from '../src/components/devices/DevicesLists';
import { BlockedPlan, LeftBehind, PlanForm } from '../src/components/devices/ContinueHere';
import { CopyBar } from '../src/pages/DeviceCopyChat';
import { StaleBoard } from '../src/pages/DeviceCopyOrchestration';
import { ContinuedNotice, ContinuedWord } from '../src/pages/chat/ContinuedNotice';
import { CopiesBody } from '../src/pages/me/CopiesCard';
import { devicesKeys } from '../src/lib/api/devices';
import { meKeys } from '../src/lib/api/me';
import { copyChatPath, copyCode, copyCodeKey, leftBehindKind, staleLine, unlistedMissing } from '../src/lib/copies-model';
import { isHubOnly } from '../src/lib/server-routes';
import { spendScope } from '../src/lib/spend-cap';

// The screens for the chats and orchestrations of a device that is off (docs/plans/chats-across-devices.md,
// "The screens, as the owner chose them"): every state of the rows (1 A), the copy's bar (2 B), Continue
// here (3 C), the original's notice and list word (4 A) and the Tú switch, in English and in Spanish.

afterEach(async () => {
  setActiveServer(null);
  setLanguage('en');
  await i18n.changeLanguage('en');
});

const SELF = 'a'.repeat(64);
const RATI = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const HOUR = 3600_000;

const myDevice = (id: string, name: string, extra: Partial<MyDevice> = {}): MyDevice => ({
  device: id,
  name,
  self: false,
  online: true,
  sinceMs: 1,
  lastSeenMs: Date.now(),
  rttMs: 12,
  apiVersion: { current: 1, min: 1 },
  kind: 'laptop',
  serves: true,
  fit: 'ok',
  ...extra,
});

const DEVICES: MyDevice[] = [myDevice(SELF, 'PC-Yeyo', { self: true }), myDevice(RATI, 'PC-Rati', { online: false, serves: false, apiVersion: null, fit: 'unknown', lastSeenMs: Date.now() - 2 * HOUR })];

const status = (device: string, name: string, extra: Partial<MyDeviceListStatus> = {}): MyDeviceListStatus => ({
  device,
  name,
  self: false,
  status: 'ok',
  update: null,
  error: null,
  tookMs: 3,
  ...extra,
});

const chat = (id: string, title: string, extra: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    id,
    title,
    firstPrompt: title,
    provider: 'claude-code',
    providerSessionId: null,
    project: { id: 'p1', name: 'claudio' },
    cwd: '/home/me/claudio',
    worktree: null,
    origin: 'claudio',
    orchestration: null,
    derivedFrom: null,
    state: 'idle',
    alive: false,
    execution: null,
    executions: [],
    activity: null,
    pending: [],
    control: { mode: 'resumable' },
    updatedAt: new Date(Date.now() - HOUR).toISOString(),
    ...extra,
  }) as unknown as ChatSummary;

const stale = (c: ChatSummary, state: ChatSummary['state'], copy: 'whole' | 'behind' | 'none' | 'too-large' | 'evicted' | 'excluded' = 'whole'): MyDeviceChat => ({
  device: RATI,
  chat: c,
  lastKnown: { seenAtMs: Date.now() - 2 * HOUR, state, copy: { state: copy, upTo: new Date(Date.now() - 2 * HOUR).toISOString() } },
});

const continuedOn = (n: number): ChatContinuedOn[] =>
  Array.from({ length: n }, (_, i) => ({ device: SELF, name: 'PC-Yeyo', chatId: `new-${i}`, at: new Date(Date.now() - (n - i) * HOUR).toISOString() }));

const ITEMS: MyDeviceChat[] = [
  { device: SELF, chat: chat('live-1', 'Add the pagination test', { state: 'working', alive: true, execution: { id: 'e' } as unknown as ChatSummary['execution'] }) },
  stale(chat('rati-1', 'Move the login to passkeys'), 'working'),
  stale(chat('rati-2', 'Why notifications do not arrive', { continuedOn: continuedOn(1) }), 'idle'),
  stale(chat('rati-3', 'Prepare the release'), 'idle'),
  stale(chat('rati-4', 'Explore the database schema'), 'idle', 'none'),
  stale(chat('rati-5', 'Review the parser'), 'waiting'),
];

const providers = (client: QueryClient, children: ReactNode) => (
  <QueryClientProvider client={client}>
    <TooltipProvider>
      <MemoryRouter>{children}</MemoryRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

const withDevices = (): QueryClient => {
  const client = new QueryClient();
  client.setQueryData(meKeys.myDevices, DEVICES);
  return client;
};

const inLanguage = async (lang: 'en' | 'es') => {
  setLanguage(lang);
  await i18n.changeLanguage(lang);
};

/** The markup of one `<li>` row, found by its chat id */
const rowOf = (html: string, id: string): string => {
  const at = html.indexOf(`data-id="${id}"`);
  assert.ok(at >= 0, `row ${id} is drawn`);
  const start = html.lastIndexOf('<li', at);
  return html.slice(start, html.indexOf('</li>', at) + 5);
};

test('an off device’s chats stay in their place by time, quiet, each with its last state, in both languages', async () => {
  const draw = () => {
    const client = withDevices();
    client.setQueryData(devicesKeys.chats, { devices: [status(SELF, 'PC-Yeyo', { self: true }), status(RATI, 'PC-Rati', { status: 'off', tookMs: null, lastSeenMs: Date.now() - 2 * HOUR })], items: ITEMS });
    return renderToStaticMarkup(providers(client, <AllDevicesChats />));
  };
  await inLanguage('en');
  const html = draw();
  const working = rowOf(html, 'rati-1');
  assert.match(working, /class="drow is-stale"/);
  assert.match(working, /Was working/);
  assert.match(working, /Off · seen 2h ago/);
  // Nothing live on a stale row: no spinner, no live rail, no "now"
  assert.doesNotMatch(working, /spinner|live-rail|is-live/);
  assert.match(working, /lucide-power/, 'the power glyph stands where the state dot was');
  assert.match(working, new RegExp(`href="${copyChatPath(RATI, 'rati-1')}"`), 'it opens the copy on this device');
  assert.match(rowOf(html, 'rati-5'), /Was waiting for you/);
  const continued = rowOf(html, 'rati-2');
  assert.match(continued, /Already continued on PC-Yeyo/);
  assert.match(continued, /href="\/chats\/new-0"[^>]*>Open</, 'the continuation here opens inside the app');
  const none = rowOf(html, 'rati-4');
  assert.match(none, /No copy on this device/);
  assert.doesNotMatch(none, /<a /, 'a row with nothing to open opens nothing');
  assert.match(rowOf(html, 'rati-3'), /claudio/, 'an idle chat keeps its project');
  // The live row is untouched
  assert.match(rowOf(html, 'live-1'), /live-rail/);
  // PC-Rati says it is off on its rows: the line under the list does not say it again
  assert.doesNotMatch(html, /data-testid="devices-missing-line"/);
  assert.match(html, /6 chats on 2 devices/);

  await inLanguage('es');
  const es = draw();
  assert.match(rowOf(es, 'rati-1'), /Estaba trabajando/);
  assert.match(rowOf(es, 'rati-1'), /Apagado · visto hace 2 h/);
  assert.match(rowOf(es, 'rati-5'), /Te esperaba/);
  assert.match(rowOf(es, 'rati-2'), /Ya se continuó en PC-Yeyo/);
  assert.match(rowOf(es, 'rati-4'), /Sin copia en este dispositivo/);
});

test('a device that does not answer or was revoked says so under its name; one with no rows keeps its line under the list', async () => {
  await inLanguage('en');
  const client = withDevices();
  client.setQueryData(devicesKeys.chats, {
    devices: [status(SELF, 'PC-Yeyo', { self: true }), status(RATI, 'PC-Rati', { status: 'error', error: { code: 'forward.timeout', message: 'x' } }), status(OTHER, 'Old laptop', { status: 'revoked', tookMs: null })],
    items: [stale(chat('rati-1', 'Move the login'), 'idle')],
  });
  const html = renderToStaticMarkup(providers(client, <AllDevicesChats />));
  assert.match(rowOf(html, 'rati-1'), /Not answering · seen/);
  assert.match(html, /Old laptop<\/span> is revoked/);
  assert.doesNotMatch(html, /PC-Rati<\/span> did not answer/);
  const revoked = renderToStaticMarkup(
    providers(
      (() => {
        const c = withDevices();
        c.setQueryData(devicesKeys.chats, { devices: [status(SELF, 'PC-Yeyo', { self: true }), status(OTHER, 'Old laptop', { status: 'revoked', tookMs: null })], items: [{ ...stale(chat('o-1', 'Lost work'), 'idle'), device: OTHER }] });
        return c;
      })(),
      <AllDevicesChats />,
    ),
  );
  assert.match(rowOf(revoked, 'o-1'), /Revoked/);
});

const orchestration = (status: OrchestrationSummary['status']): OrchestrationSummary =>
  ({
    id: 'o1',
    name: 'Ship the passkeys',
    objective: 'Passkeys everywhere',
    status,
    createdAt: new Date(Date.now() - 3 * HOUR).toISOString(),
    tasks: [
      { id: 't1', name: 'Write the routes', status: 'completed', dependsOn: [], costUsd: 0.5 },
      { id: 't2', name: 'Write the screens', status: 'running', dependsOn: ['t1'], costUsd: 0 },
    ],
  }) as unknown as OrchestrationSummary;

test('an off device’s orchestration opens its last known board; what was running is said in words, with no spinner', async () => {
  for (const lang of ['en', 'es'] as const) {
    await inLanguage(lang);
    const client = withDevices();
    const item: MyDeviceOrchestration = { device: RATI, orchestration: orchestration('running'), lastKnown: { seenAtMs: Date.now() - HOUR, state: 'running', copy: { state: 'whole', upTo: null } } };
    client.setQueryData(devicesKeys.orchestrations, { devices: [status(SELF, 'PC-Yeyo', { self: true }), status(RATI, 'PC-Rati', { status: 'off', tookMs: null })], items: [item] });
    const html = renderToStaticMarkup(providers(client, <AllDevicesOrchestrations />));
    assert.match(html, /href="\/device-copies\/b+\/orchestrations\/o1"/);
    assert.match(html, lang === 'en' ? /Was running/ : /Estaba en marcha/);
    assert.doesNotMatch(html, /class="spinner|live-rail/);
    const board = renderToStaticMarkup(providers(withDevices(), <StaleBoard orch={orchestration('running')} />));
    assert.match(board, /Write the screens/);
    assert.match(board, lang === 'en' ? /Was running/ : /Estaba en marcha/);
    assert.doesNotMatch(board, /class="spinner|<a /, 'nothing moves and no task chat opens');
  }
});

test('the copy’s bar: read only up to when, the missing end, the device back, and Continue here', async () => {
  const upTo = new Date();
  upTo.setHours(14, 32, 0, 0);
  for (const lang of ['en', 'es'] as const) {
    await inLanguage(lang);
    const whole = renderToStaticMarkup(<CopyBar name="PC-Rati" status={{ state: 'whole', upTo: upTo.toISOString() }} online={false} liveHref="/d/b/chats/x" onContinue={() => undefined} />);
    assert.match(whole, lang === 'en' ? /Read only\.[^]*It goes up to 14:32\./ : /Solo lectura\.[^]*Llega hasta las 14:32\./);
    assert.match(whole, lang === 'en' ? /Continue here/ : /Continuar aquí/);
    assert.doesNotMatch(whole, /copy-behind/);
    const behind = renderToStaticMarkup(<CopyBar name="PC-Rati" status={{ state: 'behind', upTo: upTo.toISOString() }} online={false} liveHref="/d/b/chats/x" onContinue={() => undefined} />);
    assert.match(behind, lang === 'en' ? /The end is missing:<\/strong> PC-Rati went off before it was copied\./ : /Falta el final:<\/strong> PC-Rati se apagó antes de copiarlo\./);
    const back = renderToStaticMarkup(<CopyBar name="PC-Rati" status={{ state: 'whole', upTo: upTo.toISOString() }} online liveHref="/d/b/chats/x" onContinue={() => undefined} />);
    assert.match(back, lang === 'en' ? /PC-Rati is online again[^]*href="\/d\/b\/chats\/x"[^>]*>Open the chat/ : /PC-Rati ya está en línea[^]*>Abrir el chat/);
    const unknown = renderToStaticMarkup(<CopyBar name="PC-Rati" status={null} online={false} liveHref="/x" onContinue={() => undefined} />);
    assert.match(unknown, lang === 'en' ? /How far it goes is not known/ : /No se sabe hasta dónde llega/);
  }
});

const AT = (() => {
  const d = new Date();
  d.setHours(14, 32, 0, 0);
  return d.getTime();
})();

const plan = (extra: Partial<DeviceContinuePlan> = {}): DeviceContinuePlan => ({
  device: { id: RATI, name: 'PC-Rati' },
  chatId: 'rati-1',
  title: 'Move the login to passkeys',
  here: 'PC-Yeyo',
  projects: [{ id: 'p1', name: 'claudio', path: '/home/me/code/claudio' }],
  projectId: 'p1',
  branch: 'feat/login',
  fetch: { ok: true, error: null },
  startCommit: '1a2b3c4',
  startFrom: 'remote-branch',
  place: 'worktree',
  newBranch: 'feat/login',
  leftBehind: { known: true, atMs: AT, unpushed: 2, changed: 3, paths: ['src/auth/passkey.ts', 'src/auth/session.test.ts', 'src/auth/types.ts'] },
  earlier: [],
  permissionMode: 'manual',
  model: 'claude-opus-5-5',
  effort: null,
  contextTokens: 84000,
  wasWorking: true,
  cliNewer: false,
  blocked: null,
  ...extra,
});

const form = (p: DeviceContinuePlan) => renderToStaticMarkup(providers(withDevices(), <PlanForm plan={p} formId="f" onSubmit={() => undefined} error={null} />));

test('Continue here says first what stayed behind, then where it opens, the first message and what it runs with', async () => {
  await inLanguage('en');
  const html = form(plan());
  assert.match(html, /data-kind="left"/);
  assert.match(html, /Left behind\.<\/strong> 2 unpushed commits and 3 uncommitted files stayed on PC-Rati \(as of 14:32\)\. They will not be here\./);
  assert.match(html, /See the 3 files/);
  assert.match(html, /It was working: if PC-Rati is only asleep, it goes on when it wakes\./);
  assert.match(html, /It opens in a <strong>new worktree<\/strong> of claudio, from <span class="mono">feat\/login<\/span>\./);
  assert.match(html, /The same repository as on PC-Rati/);
  assert.match(html, />Change</);
  assert.match(html, /First message/);
  assert.match(html, /Mode: <strong>Ask<\/strong>[^]*84,000 tokens again, with no cache\./);
  // The left block comes before the sentence of where
  assert.ok(html.indexOf('continue-left') < html.indexOf('continue-where'));

  await inLanguage('es');
  const es = form(plan());
  assert.match(es, /Quedó atrás\.<\/strong> En PC-Rati quedaron 2 commits sin subir y 3 archivos sin confirmar \(a las 14:32\)\. Aquí no estarán\./);
  assert.match(es, /Ver los 3 archivos/);
  assert.match(es, /Se abrirá en un <strong>worktree nuevo<\/strong> de claudio, desde <span class="mono">feat\/login<\/span>\./);
  assert.match(es, /Modo: <strong>Preguntar<\/strong>[^]*relee ≈ 84\.000 tokens, sin caché\./);
});

test('Continue here: nothing to lose, no data, already continued, the repository missing, a failed fetch and an older CLI', async () => {
  for (const lang of ['en', 'es'] as const) {
    await inLanguage(lang);
    const nothing = form(plan({ wasWorking: false, leftBehind: { known: true, atMs: AT, unpushed: 0, changed: 0, paths: [] } }));
    assert.match(nothing, /data-kind="nothing"/);
    assert.match(nothing, lang === 'en' ? /Nothing to lose\.<\/strong> Everything was pushed as of 14:32\./ : /Nada que perder\.<\/strong> Todo estaba subido a las 14:32\./);
    assert.doesNotMatch(nothing, /asleep|suspendido/);
    const unknown = form(plan({ leftBehind: { known: false, atMs: null, unpushed: 0, changed: 0, paths: [] } }));
    assert.match(unknown, /data-kind="unknown"/);
    assert.match(unknown, lang === 'en' ? /No data\.<\/strong> It is not known whether unpushed code stayed on PC-Rati\./ : /Sin datos\.<\/strong> No se sabe si quedó código sin subir en PC-Rati\./);
    const earlier = form(plan({ earlier: [{ byDevice: SELF, chatId: 'new-0', sourceDevice: RATI, sourceChat: 'rati-1', at: new Date(Date.now() - HOUR).toISOString(), name: 'PC-Yeyo', here: true }] }));
    assert.match(earlier, lang === 'en' ? /Already continued here 1h ago/ : /Ya se continuó aquí hace 1 h/);
    assert.match(earlier, /href="\/chats\/new-0"/);
    const missing = form(plan({ projects: [], projectId: null, place: 'folder' }));
    assert.match(missing, lang === 'en' ? /The repository is missing\.<\/strong> This device does not have it\.[^]*Choose another project[^]*Import it/ : /Falta el repositorio\.<\/strong> Este dispositivo no lo tiene\.[^]*Elegir otro proyecto[^]*Importarlo/);
    const fetch = form(plan({ fetch: { ok: false, error: 'fatal: could not read Username' } }));
    assert.match(fetch, lang === 'en' ? /The branch could not be brought from its remote/ : /No se ha podido traer la rama/);
    assert.doesNotMatch(fetch, /could not read Username/, 'git’s own words never reach the screen');
    const fromDefault = form(plan({ startFrom: 'default-branch' }));
    assert.match(fromDefault, lang === 'en' ? /feat\/login was not found here or on its remote/ : /feat\/login no está aquí ni en su remoto/);
    const cli = form(plan({ cliNewer: true }));
    assert.match(cli, lang === 'en' ? /PC-Rati runs a newer Claude Code/ : /PC-Rati usa un Claude Code más nuevo/);
  }
});

test('a plan that cannot start says why in words and offers no start; failure codes never show the server’s English', async () => {
  for (const lang of ['en', 'es'] as const) {
    await inLanguage(lang);
    const html = renderToStaticMarkup(providers(withDevices(), <BlockedPlan plan={plan({ blocked: { code: 'copies.off', message: 'keep is off on this device' } })} />));
    assert.match(html, lang === 'en' ? /It cannot be continued now: keeping copies is off on this device/ : /Ahora no se puede continuar: guardar copias está desactivado en este dispositivo/);
    assert.doesNotMatch(html, /keep is off on this device/);
    assert.doesNotMatch(html, /continue-start/);
  }
  // Every code these routes answer has words in both languages
  const codes = ['copies.not-built', 'copies.not-found', 'copies.no-device', 'copies.unavailable', 'copies.bad-request', 'copies.already-here', 'copies.off', 'copies.not-copied', 'copies.devices-only', 'copies.bad-path', 'copies.bad-range', 'forward.needs-auth', 'forward.device-forbidden', 'chat-forbidden', 'spend-cap'];
  for (const code of codes) {
    const known = copyCode({ code });
    assert.ok(known, `${code} is worded`);
    const key = copyCodeKey(known);
    const enWords = (en.copies.codes as Record<string, string>)[key];
    const esWords = (es.copies.codes as Record<string, string>)[key];
    assert.ok(enWords && esWords && enWords !== esWords, `${code} has en and es words`);
  }
  assert.equal(copyCode({ code: 'something.else' }), null);
  assert.equal(copyCode(new Error('boom')), null);
});

test('the original once its device knows: the notice, continued twice, and Stop while its turn goes on', async () => {
  const draw = (c: ChatSummary) => renderToStaticMarkup(providers(withDevices(), <ContinuedNotice chat={c} stop={{ run: () => undefined, pending: false }} />));
  await inLanguage('en');
  const once = draw(chat('rati-1', 'Move the login', { continuedOn: continuedOn(1) }));
  assert.match(once, /Continued on PC-Yeyo 1h ago\./);
  assert.match(once, /This chat stays here, not locked\./);
  assert.match(once, /Open on PC-Yeyo/);
  assert.doesNotMatch(once, /continued-stop/);
  const twice = draw(chat('rati-1', 'Move the login', { continuedOn: continuedOn(2) }));
  assert.match(twice, /Continued 2 times on PC-Yeyo/);
  assert.match(twice, /Each one on its own branch\./);
  assert.match(twice, /See the 2/);
  const working = draw(chat('rati-1', 'Move the login', { continuedOn: continuedOn(1), state: 'working', alive: true }));
  assert.match(working, /is-working/);
  assert.match(working, /Still working here\.[^]*two would be doing the same\./);
  assert.match(working, /data-testid="continued-stop"[^>]*>[^]*Stop/);

  await inLanguage('es');
  assert.match(draw(chat('rati-1', 'Move the login', { continuedOn: continuedOn(1) })), /Continuado en PC-Yeyo hace 1 h\.[^]*Este chat sigue aquí, sin bloquear\.[^]*Abrir en PC-Yeyo/);
  assert.match(draw(chat('rati-1', 'x', { continuedOn: continuedOn(2) })), /Continuado 2 veces en PC-Yeyo[^]*Cada una en su rama\.[^]*Ver las 2/);
  assert.match(draw(chat('rati-1', 'x', { continuedOn: continuedOn(1), state: 'working', alive: true })), /Sigue trabajando aquí\.[^]*Detener/);
  // The list's word
  const word = renderToStaticMarkup(providers(withDevices(), <ContinuedWord chat={{ continuedOn: continuedOn(2) }} />));
  assert.match(word, /Continuado 2 veces/);
  assert.equal(renderToStaticMarkup(providers(withDevices(), <ContinuedWord chat={{}} />)), '');
});

const view = (extra: Partial<DeviceCopiesView> = {}): DeviceCopiesView => ({
  settings: { keep: true },
  defaultKeep: true,
  devices: [{ device: RATI, name: 'PC-Rati', chats: 42, copied: 40, orchestrations: 3, bytes: 340 * 1024 * 1024, pulledAt: new Date(Date.now() - 60_000).toISOString(), error: null }],
  totalBytes: 340 * 1024 * 1024,
  limitBytes: 1024 * 1024 * 1024,
  freeBytes: 10 * 1024 * 1024 * 1024,
  lowDisk: false,
  ...extra,
});

test('Tú: the switch to keep copies here, what they take against their cap, the low disk and each device’s Delete', async () => {
  const draw = (v: DeviceCopiesView) => renderToStaticMarkup(providers(withDevices(), <CopiesBody view={v} toggling={false} onToggle={() => undefined} onErase={() => undefined} />));
  await inLanguage('en');
  const on = draw(view());
  assert.match(on, /Keep my other devices’ chats here/);
  assert.match(on, /plain files only you can read/);
  assert.match(on, /340\.0 MB of 1\.0 GB/);
  assert.match(on, /40 of 42 chats copied/);
  assert.match(on, /aria-label="Delete the copies of PC-Rati"/);
  assert.doesNotMatch(on, /copies-low-disk/);
  const off = draw(view({ settings: { keep: false }, lowDisk: true, devices: [{ ...view().devices[0]!, error: 'ENOSPC: no space left' }] }));
  assert.match(off, /Off: the lists still say what each device had/);
  assert.match(off, /Low disk space: no more chats are copied/);
  assert.match(off, /The last copy did not finish/);
  assert.doesNotMatch(off, /ENOSPC/);
  await inLanguage('es');
  const es = draw(view({ lowDisk: true }));
  assert.match(es, /Guardar aquí los chats de mis otros dispositivos/);
  assert.match(es, /340,0 MB de 1,0 GB/);
  assert.match(es, /Queda poco espacio: no se copian más chats/);
  assert.match(es, /40 de 42 chats copiados/);
});

test('the pure decisions: the row’s second line, the lines under a list, what was left, the addresses and the cap', () => {
  assert.deepEqual(staleLine(stale(chat('x', 'x'), 'working')), { kind: 'was-working' });
  assert.deepEqual(staleLine(stale(chat('x', 'x'), 'waiting')), { kind: 'was-waiting' });
  assert.deepEqual(staleLine(stale(chat('x', 'x'), 'working', 'evicted')), { kind: 'no-copy' });
  assert.deepEqual(staleLine(stale(chat('x', 'x'), 'idle', 'behind')), { kind: 'place' });
  assert.equal(staleLine(stale(chat('x', 'x', { continuedOn: continuedOn(2) }), 'working', 'none')).kind, 'continued', 'where it went beats the rest');
  const devices = [status(SELF, 'PC-Yeyo', { self: true }), status(RATI, 'PC-Rati', { status: 'off' }), status(OTHER, 'Other', { status: 'off' })];
  assert.deepEqual(
    unlistedMissing(devices, [stale(chat('x', 'x'), 'idle')]).map((d) => d.device),
    [OTHER],
  );
  assert.equal(leftBehindKind(plan()), 'left');
  assert.equal(leftBehindKind(plan({ leftBehind: { known: true, atMs: AT, unpushed: 0, changed: 0, paths: [] } })), 'nothing');
  assert.equal(leftBehindKind(plan({ leftBehind: { known: true, atMs: null, unpushed: 0, changed: 0, paths: [] } })), 'unknown', 'never "nothing" without the time of a reading');
  // The copies are read on this device, never through another device's scope
  assert.equal(isHubOnly('/device-copies/b/chats/x', `d:${RATI}`), true);
  assert.equal(isHubOnly('/device-copies/b/chats/x'), false);
  // Continuing starts a chat here, so the daily cap asks as for a new one
  assert.equal(spendScope('POST', `/me/device-copies/${RATI}/chats/x/continue`), 'new-chat');
  assert.equal(spendScope('GET', `/me/device-copies/${RATI}/chats/x/continue`), null);
});
