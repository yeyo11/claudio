// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import type { MenuGroup } from '@claudio/ui/components/controls/Menu';
import type { MyDevice, MyDeviceListStatus, MyDeviceUpdate, MyDevicesUpdate } from '@claudio/shared';
import { setActiveServer } from '@claudio/ui/lib/server-scope';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import i18n from '../src/i18n';
import { switcherEntries } from '../src/components/devices/DeviceSwitcher';
import { AllDevicesChats, MissingDevices } from '../src/components/devices/DevicesLists';
import { codeWords } from '../src/components/devices/UpdateAll';
import {
  deviceGone,
  actingCount,
  compareVersions,
  deviceHref,
  hasOtherDevices,
  missingDevices,
  outcomeKey,
  outcomeTone,
  outOfRange,
  switcherOrder,
  switchState,
  updateOrder,
  updateTarget,
} from '../src/lib/devices-model';
import { devicesKeys } from '../src/lib/api/devices';
import { isHubOnly, mapRoute } from '../src/lib/server-routes';

// The device switcher, the lists across devices and Update all my devices (docs/devices-ui.md): which
// device opens and which is greyed, the menu, the addresses of another device and what is not drawn
// there, the missing-device lines and the outcome words. The round trips are e2e/specs/devices-*.spec.mjs.

afterEach(() => setActiveServer(null));

const SELF = 'a'.repeat(64);
const RATI = 'b'.repeat(64);
const OFF = 'c'.repeat(64);
const OLD = 'd'.repeat(64);

const device = (id: string, name: string, extra: Partial<MyDevice> = {}): MyDevice => ({
  device: id,
  name,
  self: false,
  online: true,
  sinceMs: 1,
  lastSeenMs: Date.now(),
  rttMs: 12,
  apiVersion: { current: 1, min: 1 },
  kind: null,
  serves: true,
  fit: 'ok',
  ...extra,
});

const DEVICES: MyDevice[] = [
  device(OFF, 'Portátil', { online: false, serves: false, apiVersion: null, fit: 'unknown', lastSeenMs: Date.now() - 2 * 3600_000 }),
  device(RATI, 'PC-Rati'),
  device(OLD, 'PC-Oficina', { fit: 'device-too-old' }),
  device(SELF, 'PC-Yeyo', { self: true }),
];

const t = i18n.getFixedT('en', 'devices');

test('only this device and an online device in range can be opened; off and out-of-range ones are listed, greyed', () => {
  assert.deepEqual(
    DEVICES.map((d) => [d.name, switchState(d)]),
    [
      ['Portátil', 'off'],
      ['PC-Rati', 'open'],
      ['PC-Oficina', 'device-too-old'],
      ['PC-Yeyo', 'self'],
    ],
  );
  assert.equal(switchState(device(RATI, 'PC-Rati', { serves: false, fit: 'unknown' })), 'not-serving');
  assert.deepEqual(
    switcherOrder(DEVICES).map((d) => d.name),
    ['PC-Yeyo', 'PC-Rati', 'PC-Oficina', 'Portátil'],
  );
});

test('the switcher lists every device, offers Update all with the number out of range, and greys what cannot open', () => {
  const picked: Array<string | null> = [];
  const entries = switcherEntries(DEVICES, null, t, { switchTo: (d) => picked.push(d), go: () => {}, updateAll: () => {} });
  const group = entries[0] as MenuGroup;
  assert.equal(group.radio?.value, SELF);
  assert.deepEqual(
    group.items.map((item) => [item.text, item.disabled === true]),
    [
      ['PC-Yeyo', false],
      ['PC-Rati', false],
      ['PC-Oficina', true],
      ['Portátil', true],
    ],
  );
  assert.match(renderToStaticMarkup(<>{group.items[3]?.meta}</>), /Off · seen/);
  group.radio?.onChange(RATI);
  group.radio?.onChange(SELF);
  assert.deepEqual(picked, [RATI], 'choosing the device in use again does nothing');
  const ids = entries.map((entry) => entry.id);
  assert.deepEqual(ids, ['devices', 'sep', 'update-all', 'all']);
  // Inside PC-Rati's scope, choosing this device again goes back with null
  const left: Array<string | null> = [];
  const inside = switcherEntries(DEVICES, RATI, t, { switchTo: (d) => left.push(d), go: () => {}, updateAll: () => {} });
  (inside[0] as MenuGroup).radio?.onChange(SELF);
  assert.deepEqual(left, [null]);
});

test('with this device alone the switcher offers to link one instead of Update all', () => {
  const entries = switcherEntries([device(SELF, 'PC-Yeyo', { self: true })], null, t, { switchTo: () => {}, go: () => {}, updateAll: () => {} });
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ['devices', 'sep', 'link'],
  );
  assert.equal(hasOtherDevices([device(SELF, 'PC-Yeyo', { self: true })]), false);
});

test('another device lives under /d/<id>, and its forbidden pages and sections are not drawn there', () => {
  assert.equal(deviceHref({ device: RATI, self: false }, '/chats/c1'), `/d/${RATI}/chats/c1`);
  assert.equal(deviceHref({ device: SELF, self: true }, '/chats/c1'), '/chats/c1');
  const scope = `d:${RATI}`;
  for (const path of ['/me', '/terminals', '/servers', '/settings/access#guards', '/settings/access#terminal', '/settings/access#hosts', '/settings/access#remote', '/settings/claude-code#sign-in']) {
    assert.equal(isHubOnly(path, scope), true, path);
  }
  for (const path of ['/chats', '/settings/access#secrets', '/settings/general#appearance']) assert.equal(isHubOnly(path, scope), false, path);
  // A Servers remote keeps its own, narrower rule
  assert.equal(isHubOnly('/me', 'srv_1'), false);
  assert.equal(isHubOnly('/settings/access#guards', 'srv_1'), false);
  assert.equal(mapRoute('/me', scope), '/');
  assert.equal(mapRoute('/chats/c1', scope), '/chats');
});

test('the version notice names the devices that cannot talk to this one', () => {
  assert.deepEqual(
    outOfRange(DEVICES).map((d) => d.name),
    ['PC-Oficina'],
  );
});

test('each device a view could not read gets a line: off with when it was seen, out of range with Update when this device is the old one', () => {
  const status = (id: string, name: string, extra: Partial<MyDeviceListStatus>): MyDeviceListStatus => ({ device: id, name, self: false, status: 'ok', update: null, error: null, tookMs: 10, ...extra });
  const views = [
    status(SELF, 'PC-Yeyo', { self: true }),
    status(OFF, 'Portátil', { status: 'off', tookMs: null }),
    status(OLD, 'PC-Oficina', { status: 'version-mismatch', update: 'this' }),
    status(RATI, 'PC-Rati', { status: 'error', error: { code: 'forward.timeout', message: 'timed out' } }),
  ];
  assert.deepEqual(
    missingDevices(views).map((d) => d.name),
    ['Portátil', 'PC-Oficina', 'PC-Rati'],
  );
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <MemoryRouter>
          <MissingDevices devices={views} lastSeen={new Map([[OFF, Date.now() - 2 * 3600_000]])} />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  assert.match(html, /Portátil<\/span> is off · seen 2h ago/);
  assert.match(html, /PC-Oficina<\/span> runs a newer Claudio: update this device/);
  assert.match(html, /PC-Rati<\/span> did not answer: it took too long/);
  assert.equal((html.match(/>Update</g) ?? []).length, 1, 'Update only where updating this device helps');
});

const update = (id: string, name: string, extra: Partial<MyDeviceUpdate>): MyDeviceUpdate => ({ device: id, name, self: false, outcome: 'up-to-date', via: null, version: '0.24.0', target: null, update: null, code: null, message: null, ...extra });

test('Update all counts the devices it changes, names the version they go to and words every outcome', () => {
  const plan: MyDevicesUpdate = {
    version: '0.24.0',
    devices: [
      update(OFF, 'Portátil', { outcome: 'off', version: null }),
      update(RATI, 'PC-Rati', { outcome: 'started', via: 'desktop-package' }),
      update(SELF, 'PC-Yeyo', { self: true, outcome: 'started', via: 'server-bundle', target: '0.25.0' }),
      update(OLD, 'PC-Oficina', { outcome: 'unsupported', code: 'update.not-docker' }),
    ],
  };
  assert.equal(actingCount(plan), 2);
  assert.equal(updateTarget(plan), '0.25.0');
  assert.deepEqual(
    updateOrder(plan.devices).map((d) => d.name),
    ['PC-Yeyo', 'PC-Rati', 'PC-Oficina', 'Portátil'],
  );
  assert.equal(outcomeKey(plan.devices[1] as MyDeviceUpdate), 'started-package');
  assert.equal(outcomeKey(plan.devices[2] as MyDeviceUpdate), 'started-bundle');
  assert.equal(outcomeKey(update(OLD, 'x', { outcome: 'version-mismatch', update: 'this' })), 'mismatch-this');
  assert.equal(outcomeTone('restart-needed'), 'warn');
  assert.equal(outcomeTone('unsupported'), 'bad');
  assert.equal(outcomeTone('up-to-date'), 'ok');
  assert.equal(codeWords(t, 'update.not-docker', null), 'not a Docker install');
  assert.equal(codeWords(t, 'update.something-new', 'the server says so'), 'the server says so');
  assert.equal(codeWords(t, null, null), 'no reason given');
});

test('versions compare by their numbers, not as text', () => {
  assert.ok(compareVersions('0.25.0', '0.9.3') > 0);
  assert.ok(compareVersions('1.0.0', '1.0.0') === 0);
  assert.ok(compareVersions('0.24.1', '0.24.10') < 0);
});

test('every outcome has its words in both languages, for the dialog and for the result', () => {
  const keys = ['started-bundle', 'started-package', 'applying', 'in-progress', 'up-to-date', 'newer', 'restart-needed', 'off', 'mismatch-this', 'mismatch-device', 'unsupported', 'refused', 'error'];
  for (const lang of ['en', 'es']) {
    const tt = i18n.getFixedT(lang, 'devices');
    for (const kind of ['plan', 'outcome']) for (const key of keys) assert.ok(i18n.exists(`devices:update.${kind}.${key}`, { lng: lang }), `${lang} ${kind}.${key}`);
    assert.notEqual(tt('switcher.updateAll'), 'switcher.updateAll');
  }
});

test('a refusal that says the device is not there is told apart from one that says no', () => {
  assert.equal(deviceGone({ code: 'forward.device-offline' }), true);
  assert.equal(deviceGone({ code: 'forward.not-serving' }), true);
  for (const error of [{ code: 'forward.device-forbidden' }, { code: 'forward.busy' }, new Error('x'), null]) assert.equal(deviceGone(error), false);
});

test('with a device that did not answer, an empty list does not claim there is nothing on any of them', () => {
  const client = new QueryClient();
  const status = (id: string, name: string, extra: Partial<MyDeviceListStatus>): MyDeviceListStatus => ({ device: id, name, self: false, status: 'ok', update: null, error: null, tookMs: 10, ...extra });
  const draw = (devices: MyDeviceListStatus[]) => {
    client.setQueryData(devicesKeys.chats, { items: [], devices });
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <MemoryRouter>
            <AllDevicesChats />
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    );
  };
  const self = status(SELF, 'PC-Yeyo', { self: true });
  assert.match(draw([self]), /No chats on any of your devices/);
  const some = draw([self, status(OFF, 'Portátil', { status: 'off', tookMs: null })]);
  assert.match(some, /No chats on the devices that answered/);
  assert.doesNotMatch(some, /on any of your devices/);
});
