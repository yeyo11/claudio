// The device switcher and another device's pages (docs/devices-ui.md, decisions 2.1–2.6 and X5).
//
// On the main wrapper the mesh does not run: the switcher shows, disabled, and says why (X5 B). On the
// peers, PC-Yeyo and PC-Rati are two devices of one person over the fake forwarding daemons
// (devices-shared.mjs), with Portátil in the list and off. From PC-Yeyo the switcher lists all three,
// the off one greyed (2.4 A); choosing PC-Rati opens its pages under `/d/<id>/…` (2.3 A) through the
// gateway, named in the crumb by its mark and name (2.2 A), with the way back in the status bar; the
// pages a device may not use there are not drawn (2.5 A) and the terminal is not offered (2.6 B). An
// off device's address says it is off; on a phone the switcher is the bar's first element.
import { writeFileSync } from 'node:fs';
import { DEVICES, bothServing, devicesPeerEnv, openSwitcher, signIn } from './devices-shared.mjs';

export const peers = ['yeyo', 'rati'];
export const peerEnv = devicesPeerEnv();
export const timeout = 300_000;

const RATI_CHAT = 'RATI-HELLO';

export default async ({ page, check, peers: { yeyo, rati } }) => {
  // ---------- the mesh off here: the switcher is shown disabled, with the reason ----------
  await page.goto('/', 1200);
  await page.waitFor(`return document.querySelector('[data-testid=device-switcher]')?.dataset.state === 'off'`, { label: 'the switcher shown off' });
  await openSwitcher(page);
  const offMenu = await page.eval(`return document.querySelector('[role=menu], [role=dialog]')?.innerText ?? ''`);
  check(offMenu.includes('Your devices are not available') && offMenu.includes('See in “You”'), `the switcher says why and leads to You (${offMenu.replaceAll('\n', ' | ')})`);
  await page.shot('devices-switcher-off');
  await page.press('Escape');

  // ---------- two devices of one person, a chat on PC-Rati ----------
  await bothServing(yeyo);
  writeFileSync(rati.fakeCli.scripts, JSON.stringify({ [RATI_CHAT]: 'say: Hello from PC-Rati.' }));
  const created = await rati.api.post('/chats', { prompt: RATI_CHAT, cwd: rati.dirs.workspaceDir });
  check(created.status === 201, `a chat starts on PC-Rati (${created.status})`);
  const chatId = created.body.id;

  const tab = yeyo.page;
  await signIn(tab, yeyo.env.CLAUDIO_AUTH_TOKEN, '/chats');
  await tab.waitFor(`return document.querySelector('[data-testid=device-switcher]')?.dataset.device === ${JSON.stringify(DEVICES.yeyo.device)}`, { label: 'the switcher naming PC-Yeyo' });

  // ---------- every device, the off one greyed (2.4 A) ----------
  await openSwitcher(tab);
  const items = await tab.eval(`return [...document.querySelectorAll('[data-testid=device-item]')].map((i) => ({ device: i.dataset.device, state: i.dataset.state, text: i.closest('[role=menuitemradio], button')?.innerText ?? i.innerText }))`);
  const state = (d) => items.find((i) => i.device === d.device)?.state;
  check(items.length === 3, `the switcher lists all three devices (${JSON.stringify(items)})`);
  check(state(DEVICES.yeyo) === 'self' && state(DEVICES.rati) === 'open' && state(DEVICES.off) === 'off', `this one, one to open and one off (${JSON.stringify(items)})`);
  check((items.find((i) => i.device === DEVICES.off.device)?.text ?? '').includes('Off'), 'the off device says it is off in words');
  const menuText = await tab.eval(`return document.querySelector('[role=menu], [role=dialog]')?.innerText ?? ''`);
  check(menuText.includes('Update all my devices') && menuText.includes('All my devices'), `the menu offers Update all and the way to You (${menuText.replaceAll('\n', ' | ')})`);
  await tab.shot('devices-switcher-menu');

  // ---------- PC-Rati's pages through this one (2.2 A, 2.3 A) ----------
  await tab.click('[role=menuitemradio], [role=dialog] [role=radio], [role=dialog] button', 'PC-Rati', 1500);
  await tab.waitFor(`return location.pathname === ${JSON.stringify(`/d/${DEVICES.rati.device}/chats`)}`, { label: 'the address of PC-Rati’s chats', timeout: 20_000 });
  await tab.waitFor(`return document.querySelector('[data-testid=device-switcher]')?.dataset.device === ${JSON.stringify(DEVICES.rati.device)}`, { label: 'the crumb naming PC-Rati' });
  const crumb = await tab.text('[data-testid=device-switcher]');
  check(crumb.includes('PC-Rati'), `the crumb names the device (${crumb})`);
  await tab.waitFor(`return [...document.querySelectorAll('.crow')].some((r) => r.dataset.id === ${JSON.stringify(chatId)})`, { label: 'PC-Rati’s chat in the list, read through the gateway', timeout: 20_000 });
  const bar = await tab.text('[data-testid=statusbar-device]');
  check(bar.includes('PC-Rati'), `the status bar names PC-Rati (${bar})`);
  check((await tab.text('[data-testid=statusbar-device-back]')).includes('Back to PC-Yeyo'), 'and the way back to PC-Yeyo');
  await tab.shot('devices-forwarded-chats');

  // A record of PC-Rati opens there, and what it wrote is read through the gateway
  await tab.click(`.crow[data-id="${chatId}"] .crow-link`, undefined, 1500);
  await tab.waitFor(`return document.querySelector('.transcript')?.innerText.includes('Hello from PC-Rati.') ?? false`, { label: 'PC-Rati’s transcript', timeout: 20_000 });
  check(await tab.eval(`return location.pathname === ${JSON.stringify(`/d/${DEVICES.rati.device}/chats/${chatId}`)}`), 'the chat lives under PC-Rati’s address');

  // ---------- what a device may not use there is not drawn (2.5 A, 2.6 B) ----------
  const nav = await tab.eval(`return [...document.querySelectorAll('#sidebar a.nav-link')].map((a) => a.getAttribute('href'))`);
  check(!nav.some((href) => href.endsWith('/me')), `no You in PC-Rati’s sidebar (${nav.join(', ')})`);
  check(!(await tab.eval(`return !!document.getElementById('terminal-bar-toggle')`)), 'no terminal offered on PC-Rati');
  await tab.goto(`/d/${DEVICES.rati.device}/settings/access`, 2000);
  await tab.waitFor(`return !!document.getElementById('secrets')`, { label: 'PC-Rati’s Access settings' });
  const sections = await tab.eval(`return ['access', 'hosts', 'remote', 'servers', 'guards', 'terminal', 'secrets', 'audit'].filter((id) => document.getElementById(id))`);
  check(!['access', 'hosts', 'remote', 'guards', 'terminal'].some((id) => sections.includes(id)) && sections.includes('secrets'), `only what a device may use is drawn (${sections.join(', ')})`);
  await tab.shot('devices-forwarded-settings');

  // ---------- back to PC-Yeyo, from the status bar ----------
  await tab.goto(`/d/${DEVICES.rati.device}/chats`, 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=statusbar-device-back]')`, { label: 'the way back' });
  await tab.click('[data-testid=statusbar-device-back]', undefined, 1500);
  await tab.waitFor(`return location.pathname === '/chats' && document.querySelector('[data-testid=device-switcher]')?.dataset.device === ${JSON.stringify(DEVICES.yeyo.device)}`, { label: 'PC-Yeyo’s chats again' });

  // ---------- an off device's address says so ----------
  await tab.goto(`/d/${DEVICES.off.device}/chats`, 1500);
  await tab.waitFor(`return document.querySelector('[data-testid=device-gate-reason]')?.dataset.state === 'off'`, { label: 'the off device’s screen' });
  check((await tab.text('[data-testid=unreachable]')).includes('Portátil is off'), 'it names the device and says it is off');
  await tab.shot('devices-gate-off');

  // ---------- on a phone the switcher is the bar's first element (2.1 A) ----------
  await tab.viewport(390, 844);
  await tab.goto(`/d/${DEVICES.rati.device}/chats`, 2000);
  await tab.waitFor(`return document.querySelector('[data-testid=device-switcher]')?.dataset.device === ${JSON.stringify(DEVICES.rati.device)}`, { label: 'the switcher on a phone' });
  const phone = await tab.eval(`const b = document.querySelector('[data-testid=device-switcher]').getBoundingClientRect(); return { h: b.height, visible: b.width > 0, name: document.querySelector('.device-switcher-name')?.offsetWidth ?? 0 }`);
  check(phone.visible && phone.h >= 44 && phone.name > 0, `the switcher is a 44 px target with the device's name (${JSON.stringify(phone)})`);
  await tab.shot('devices-forwarded-phone');
  await tab.viewport(320, 700);
  const small = await tab.eval(`const n = document.querySelector('.device-switcher-name'); return { room: n.clientWidth, needs: n.scrollWidth, page: document.documentElement.scrollWidth }`);
  check(small.room >= small.needs && small.page <= 320, `at 320 px the device's name is still whole, and the bar fits (${JSON.stringify(small)})`);
  await tab.viewport(1440, 900);
};
