// The lists across devices, the bell's other devices and Update all my devices (docs/devices-ui.md,
// decisions 3.1–3.5 and 4.1–4.4), on PC-Yeyo and PC-Rati over the fake forwarding daemons
// (devices-shared.mjs), with Portátil off.
//
// Chats offers "This device · All my devices" (3.1 A): every device's chats mixed by time, each with
// its device (3.2 A), and a line for Portátil, which is off (3.3 A); Orchestrations the same. A
// permission PC-Rati's chat waits for reaches PC-Yeyo's bell with its device (3.4 A), and Allow answers
// it there through the gateway (3.5). Update all asks each device first and says what each would do
// (4.2 A); with a release on offer (the answers stubbed, since the sandbox has none) the result keeps a
// row per device until Close (4.3 A). "Keep my devices up to date" (4.4 B) is switched on and off.
import { writeFileSync } from 'node:fs';
import { DEVICES, bothServing, devicesPeerEnv, signIn, until } from './devices-shared.mjs';

export const peers = ['yeyo', 'rati'];
export const peerEnv = devicesPeerEnv();
export const timeout = 300_000;

export default async ({ check, peers: { yeyo, rati } }) => {
  await bothServing(yeyo);
  writeFileSync(yeyo.fakeCli.scripts, JSON.stringify({ 'YEYO-HELLO': 'say: Hello from PC-Yeyo.' }));
  writeFileSync(rati.fakeCli.scripts, JSON.stringify({ 'RATI-ASK': 'ask: echo from-rati\nsay: PC-Rati is done.' }));
  const mine = await yeyo.api.post('/chats', { prompt: 'YEYO-HELLO', cwd: yeyo.dirs.workspaceDir });
  const theirs = await rati.api.post('/chats', { prompt: 'RATI-ASK', cwd: rati.dirs.workspaceDir, permissionPrompts: 'host' });
  check(mine.status === 201 && theirs.status === 201, `a chat on each device (${mine.status}, ${theirs.status})`);
  await until(async () => (await rati.api.get(`/chats/${theirs.body.id}/permissions`)).body?.length > 0, 'PC-Rati’s chat waiting on its permission');

  const graph = await rati.api.post('/orchestrations', { name: 'e2e-rati-graph', objective: 'one task', cwd: rati.dirs.workspaceDir, maxAttempts: 1, worktree: false, synthesize: false, tasks: [{ id: 'survey', name: 'Survey', prompt: 'Survey the code' }] });
  check(graph.status === 201, `an orchestration on PC-Rati (${graph.status})`);

  const tab = yeyo.page;
  await signIn(tab, yeyo.env.CLAUDIO_AUTH_TOKEN, '/chats');

  // ---------- the chats of every device, mixed, with what is missing (3.1–3.3) ----------
  await tab.waitFor(`return !!document.querySelector('.devices-choice')`, { label: 'the This device · All my devices control' });
  await tab.click('.devices-choice [role=radio]', 'All my devices', 1500);
  await tab.waitFor(`return document.querySelectorAll('[data-testid=devices-chat]').length >= 2`, { label: 'the chats of both devices', timeout: 20_000 });
  check(await tab.eval(`return new URLSearchParams(location.search).get('devices') === 'all'`), 'the choice is in the address');
  const rows = await tab.eval(`return [...document.querySelectorAll('[data-testid=devices-chat]')].map((r) => ({ device: r.dataset.device, id: r.dataset.id, href: r.querySelector('a')?.getAttribute('href') }))`);
  const ratiRow = rows.find((r) => r.id === theirs.body.id);
  check(rows.some((r) => r.id === mine.body.id && r.device === DEVICES.yeyo.device && r.href === `/chats/${mine.body.id}`), `PC-Yeyo’s chat opens here (${JSON.stringify(rows)})`);
  check(ratiRow?.device === DEVICES.rati.device && ratiRow.href === `/d/${DEVICES.rati.device}/chats/${theirs.body.id}`, `PC-Rati’s chat opens under its address (${JSON.stringify(ratiRow)})`);
  const missing = await tab.eval(`return [...document.querySelectorAll('[data-testid=devices-missing-line]')].map((l) => ({ device: l.dataset.device, status: l.dataset.status, text: l.innerText }))`);
  check(missing.length === 1 && missing[0].device === DEVICES.off.device && missing[0].status === 'off' && missing[0].text.includes('Portátil is off'), `a line says Portátil is off (${JSON.stringify(missing)})`);
  await tab.shot('devices-all-chats');

  await tab.goto('/orchestration?devices=all', 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=devices-orchestrations]')`, { label: 'the orchestrations of every device' });
  check((await tab.text('[data-testid=devices-orchestrations]')).includes('Portátil is off'), 'Orchestrations says which device is missing too');
  const orch = await tab.eval(`const r = document.querySelector('[data-testid=devices-orchestration]'); if (!r) return null; const title = r.querySelector('.drow-title').getBoundingClientRect(); const badge = r.querySelector('.badge').getBoundingClientRect(); return { device: r.dataset.device, href: r.querySelector('a').getAttribute('href'), apart: badge.top >= title.bottom || badge.left >= title.right || badge.right <= title.left }`);
  check(orch?.device === DEVICES.rati.device && orch.href === `/d/${DEVICES.rati.device}/orchestration/${graph.body.id}` && orch.apart, `PC-Rati’s orchestration, under its address, its state clear of its name (${JSON.stringify(orch)})`);
  await tab.shot('devices-all-orchestrations');

  // ---------- the bell gathers PC-Rati's request, and Allow answers it there (3.4, 3.5) ----------
  await tab.goto('/', 1200);
  await tab.waitFor(`return !!document.querySelector('.bell .bell-badge')`, { label: 'the bell counting PC-Rati’s request', timeout: 45_000 });
  await tab.click('.bell', undefined, 800);
  await tab.waitFor(`return !!document.querySelector('[data-testid=other-waiting]')`, { label: 'PC-Rati’s request in the bell' });
  const item = await tab.eval(`const i = document.querySelector('[data-testid=other-waiting]'); return { device: i.dataset.device, text: i.innerText, open: i.querySelector('[data-testid=other-waiting-open]')?.getAttribute('href') }`);
  check(item.device === DEVICES.rati.device && item.text.includes('PC-Rati asks for permission for Bash') && item.text.includes('echo from-rati'), `the request names its device, tool and command (${item.text.replaceAll('\n', ' | ')})`);
  check(item.open === `/d/${DEVICES.rati.device}/chats/${theirs.body.id}`, `Open on PC-Rati leads to that chat there (${item.open})`);
  check(item.text.includes('Open on PC-Rati'), 'and says so');
  await tab.shot('devices-bell');
  await tab.click('[data-testid=other-waiting-allow]', undefined, 800);
  await until(async () => (await rati.api.get(`/chats/${theirs.body.id}/permissions`)).body?.length === 0, 'the permission answered on PC-Rati');
  await tab.waitFor(`return !document.querySelector('[data-testid=other-waiting]')`, { label: 'the answered request leaves the bell', timeout: 20_000 });
  await tab.press('Escape');

  // ---------- Update all: what each device would do (4.1 C, 4.2 A) ----------
  await tab.goto('/me', 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=update-all-open]')`, { label: 'Update all in the device list’s header' });
  await tab.click('[data-testid=update-all-open]', undefined, 800);
  await tab.waitFor(`return document.querySelectorAll('[data-testid=update-device]').length === 3`, { label: 'what each device would do', timeout: 30_000 });
  const plan = await tab.eval(`return [...document.querySelectorAll('[data-testid=update-device]')].map((r) => ({ device: r.dataset.device, outcome: r.dataset.outcome, text: r.innerText }))`);
  const offPlan = plan.find((p) => p.device === DEVICES.off.device);
  check(offPlan?.outcome === 'off' && offPlan.text.includes('Off: not updated'), `the off device will not be updated, in words (${JSON.stringify(offPlan)})`);
  check(plan.every((p) => p.text.trim().split('\n').length >= 2), 'every device says what it would do');
  const nothing = await tab.eval(`return !document.querySelector('[data-testid=update-start]') && !!document.querySelector('[data-testid=update-nothing]')`);
  const acting = plan.some((p) => p.outcome === 'started' || p.outcome === 'applying');
  check(acting || nothing, 'with nothing to update, the dialog offers only Close and says why');
  await tab.shot('devices-update-plan');
  await tab.press('Escape');

  // ---------- with a release on offer: the dialog and the result card (4.2 A, 4.3 A) ----------
  const devices = [
    { device: DEVICES.yeyo.device, name: 'PC-Yeyo', self: true, outcome: 'started', via: 'server-bundle', version: '0.24.0', target: '0.25.0', update: null, code: null, message: null },
    { device: DEVICES.rati.device, name: 'PC-Rati', self: false, outcome: 'restart-needed', via: 'desktop-package', version: '0.24.0', target: '0.25.0', update: null, code: null, message: null },
    { device: DEVICES.off.device, name: 'Portátil', self: false, outcome: 'off', via: null, version: null, target: null, update: null, code: null, message: null },
  ];
  const stub = (posted) =>
    `window.__updates = 0;
     const real = window.fetch.bind(window);
     const body = ${JSON.stringify({ version: '0.24.0', devices })};
     const result = ${JSON.stringify({ version: '0.24.0', devices: devices.map((d) => (d.device === DEVICES.yeyo.device ? { ...d, outcome: posted } : d)) })};
     window.fetch = (input, init) => {
       const url = String(input instanceof Request ? input.url : input);
       if (/\\/api\\/me\\/devices\\/update$/.test(url)) {
         if (init?.method === 'POST') window.__updates += 1;
         return Promise.resolve(new Response(JSON.stringify(init?.method === 'POST' ? result : body), { status: 200, headers: { 'content-type': 'application/json' } }));
       }
       return real(input, init);
     };
     return true`;
  await tab.eval(stub('started'));
  await tab.click('[data-testid=update-all-open]', undefined, 800);
  await tab.waitFor(`return document.querySelector('[data-testid=update-start]')?.disabled === false`, { label: 'the start, now that a device would update' });
  const dialog = await tab.text('[data-testid=update-dialog]');
  check(dialog.includes('Downloads 0.25.0 and applies it once nothing is running'), `PC-Yeyo will download and apply when idle (${dialog.replaceAll('\n', ' | ')})`);
  check((await tab.text('[role=dialog] h2')).includes('Update all to Claudio 0.25.0'), 'the dialog names the version');
  check((await tab.text('[data-testid=update-start]')).includes('Update 1 device'), 'the start names how many devices it changes');
  await tab.shot('devices-update-dialog');
  await tab.click('[data-testid=update-start]', undefined, 1200);
  await tab.waitFor(`return !!document.querySelector('[data-testid=update-result]')`, { label: 'the result card' });
  check((await tab.eval('return window.__updates')) === 1, 'the update was asked once');
  const result = await tab.eval(`return [...document.querySelectorAll('[data-testid=update-result] [data-testid=update-device]')].map((r) => ({ device: r.dataset.device, outcome: r.dataset.outcome, text: r.innerText }))`);
  check(result.length === 3, `one row per device (${JSON.stringify(result)})`);
  check(result.find((r) => r.device === DEVICES.rati.device)?.text.includes('Restart the app on PC-Rati'), 'PC-Rati waits for its app’s restart, in words');
  check(result.find((r) => r.device === DEVICES.off.device)?.text.includes('Off: not updated'), 'Portátil was not updated');
  await tab.shot('devices-update-result');
  // The card stays until Close, across pages of this device
  await tab.goto('/chats', 1000);
  await tab.goto('/me', 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=update-result]')`, { label: 'the result still there' });
  await tab.click('[data-testid=update-result-close]', undefined, 500);
  check(!(await tab.eval(`return !!document.querySelector('[data-testid=update-result]')`)), 'Close takes it away');

  // ---------- Keep my devices up to date (4.4 B) ----------
  await tab.goto('/me', 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=auto-update] [role=switch]:not([disabled])')`, { label: 'the automatic updates row' });
  check((await tab.text('[data-testid=auto-update]')).includes('Keep my devices up to date'), 'the row is named');
  check((await yeyo.api.get('/me/devices/auto-update')).body?.settings?.enabled === false, 'off by default');
  await tab.click('[data-testid=auto-update] [role=switch]', undefined, 800);
  await until(async () => (await yeyo.api.get('/me/devices/auto-update')).body?.settings?.enabled === true, 'the setting on');
  await tab.waitFor(`return (document.querySelector('[data-testid=auto-update-line]')?.innerText ?? '').includes('Next check')`, { label: 'when it next checks' });
  await tab.shot('devices-auto-update');
  await tab.click('[data-testid=auto-update] [role=switch]', undefined, 800);
  await until(async () => (await yeyo.api.get('/me/devices/auto-update')).body?.settings?.enabled === false, 'the setting off again');
};
