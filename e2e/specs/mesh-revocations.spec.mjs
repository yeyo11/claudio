// Replicated device revocations in the browser (docs/mesh-shared-projects.md), over the fake mesh daemon
// (docs/mesh-fake-daemon.md): PC-Yeyo and PC-Rati are two devices of Yeyo, who owns "claudio"; Rubén
// (a phantom) is a member with two devices, one of which he revoked.
//
// 1. People on PC-Yeyo counts Rubén's usable devices with the revoked one apart: "1 device · 1 revoked and shut
//    out", in English and Spanish, dark and light, wide and on a phone; a member without one says nothing of it.
// 2. "Join my other devices" opens the owner's own invite, which says a revoked device is shut out by
//    every member on this version or newer; it creates a ticket for Yeyo's own devices.
// 3. That ticket opened on PC-Rati: the join page asks for no item count and says, under the own-devices
//    text, to revoke a lost device from another one (`join-own-revoke`), in both languages and themes,
//    wide and narrow.
import { addPhantom, createPerson, meshPeerEnv, meshStore, phantom, repoPair, shareProject, until } from './mesh-shared.mjs';

const store = meshStore();
export const peers = ['yeyo', 'rati'];
export const peerEnv = { yeyo: meshPeerEnv(store, { person: 'yeyo' }), rati: meshPeerEnv(store, { person: 'yeyo' }) };
export const timeout = 300_000;

const LOOKS = [
  ['en', 'dark', 1280],
  ['es', 'light', 1280],
  ['en', 'light', 390],
  ['es', 'dark', 390],
];

/** Answers the signature dialog the shell shows over the page, as the person would; its kind */
async function confirmInPage(page, label) {
  await page.waitFor(`return !!document.querySelector('[data-testid=signature-dialog]')`, { label: `the signature for ${label}`, timeout: 15_000 });
  const kind = await page.eval(`return document.querySelector('[data-testid=signature-dialog]').dataset.kind`);
  await page.click('[data-testid=signature-approve]', undefined, 600);
  await page.waitFor(`return !document.querySelector('[data-testid=signature-dialog]')`, { label: `the signature for ${label} answered` });
  return kind;
}

// localStorage belongs to the app's origin: a peer's tab starts on about:blank, so open the app first
const look = async (page, language, theme) => {
  if (await page.eval(`return location.protocol === 'about:'`)) await page.goto('/', 600);
  return page.eval(
    `${language === 'es' ? "localStorage.setItem('claudio-language', 'es')" : "localStorage.removeItem('claudio-language')"}; localStorage.setItem('claudio-theme', ${JSON.stringify(theme)}); return true`,
  );
};

async function scan(page, check, label) {
  await page.reduceMotion(true);
  const violations = await page.axe();
  check(violations.length === 0, `axe on ${label}: ${JSON.stringify(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })))}`);
  await page.reduceMotion(false);
}

export default async ({ check, peers: { yeyo, rati } }) => {
  const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
  const meToo = await createPerson(rati, 'Yeyo', 'PC-Rati');
  check(me.person === meToo.person && me.device !== meToo.device, 'PC-Yeyo and PC-Rati are two devices of one person');
  const projects = await repoPair(store, { yeyo, rati }, 'claudio');
  const pid = projects.yeyo.id;
  await shareProject(yeyo, pid);

  // Rubén joins from two devices, then revokes the one he lost
  const ruben = phantom(store, 'Rubén', 'PC-Rubén');
  const lost = phantom(store, 'Rubén', 'Portátil de Rubén');
  check(ruben.person === lost.person && ruben.device !== lost.device, "the phantom's two devices are one person's");
  const meshProject = await addPhantom(yeyo, pid, ruben);
  lost.join(meshProject);
  lost.revoke();
  await until(async () => {
    const shared = (await yeyo.api.get(`/projects/${pid}/sharing`)).body?.shared;
    const row = shared?.members?.find((m) => m.person === ruben.person);
    return row?.devices?.length === 2 && row.devices.filter((d) => d.revoked).length === 1;
  }, "Rubén's revoked device in the members", 30_000);

  // ---------- 1. the count of revoked devices in People ----------
  const his = yeyo.page;
  const rubenRow = `[data-testid=people-member][data-person="${ruben.person}"] .people-facts`;
  const ownerRow = `[data-testid=people-member][data-person="${me.person}"] .people-facts`;
  for (const [language, theme, width] of LOOKS) {
    const label = `${language} ${theme} ${width}px`;
    await his.viewport(width, 860);
    await look(his, language, theme);
    await his.goto(`/?project=${pid}&view=people`, 1500);
    await his.waitFor(`return !!document.querySelector(${JSON.stringify(rubenRow)})`, { label: `Rubén's row (${label})` });
    const facts = await his.text(rubenRow);
    check(
      language === 'es' ? facts.includes('1 dispositivo · 1 revocado y excluido') : facts.includes('1 device · 1 revoked and shut out'),
      `${label}: Rubén's row counts his revoked device beside his devices (${facts})`,
    );
    const mine = await his.text(ownerRow);
    check(!/revoked|revocad/.test(mine), `${label}: a member without a revoked device says nothing of it (${mine})`);
    if (width < 600) check(await his.eval('return document.documentElement.scrollWidth <= innerWidth'), `${label}: the list fits a phone`);
    if (label === 'en dark 1280px') {
      await scan(his, check, 'People with a revoked device');
      await his.shot('revocations-people');
    }
  }
  await his.viewport(1280, 860);
  await look(his, 'en', 'dark');

  // ---------- 2. the owner's own invite ----------
  await his.goto(`/?project=${pid}&view=people`, 1500);
  await his.click('[data-testid=people-own-devices]', undefined, 400);
  await his.waitFor(`return !!document.querySelector('[data-testid=invite-own-revoked]')`, { label: 'the own-devices invite' });
  check((await his.text('[data-testid=invite-own-revoked]')).includes('is shut out by every member'), 'the own invite says a revoked device is shut out');
  await scan(his, check, 'the own-devices invite');
  await his.shot('revocations-own-invite');
  await his.click('[data-testid=invite-submit]', undefined, 300);
  check((await confirmInPage(his, 'the own invite')) === 'project-invite', "the owner's own invite waits for the person key");
  await his.waitFor(`return !!document.querySelector('[data-testid=invite-ticket-text]')`, { label: 'the own ticket' });
  const ticket = (await his.text('[data-testid=invite-ticket-text]')).trim();
  check(ticket.startsWith('claudio-invite:1:'), 'the own ticket as text');
  await his.click('[data-testid=invite-done]');
  const owner = (await yeyo.api.get(`/projects/${pid}/sharing`)).body?.shared?.members?.find((m) => m.person === me.person);
  check(owner?.role === 'owner', `the own ticket left Yeyo the owner (${owner?.role})`);

  // ---------- 3. the join page of that ticket, on PC-Rati ----------
  const other = rati.page;
  for (const [language, theme, width] of LOOKS) {
    const label = `${language} ${theme} ${width}px`;
    await other.viewport(width, 860);
    await look(other, language, theme);
    await other.goto(`/projects/join?ticket=${encodeURIComponent(ticket)}`, 1500);
    await other.waitFor(`return !!document.querySelector('[data-testid=join-own-revoke]')`, { label: `the own join page (${label})` });
    const revoke = await other.text('[data-testid=join-own-revoke]');
    check(
      language === 'es' ? revoke.includes('Si pierdes este dispositivo, revócalo desde otro') : revoke.includes('If you lose this device, revoke it from another one'),
      `${label}: the join page says to revoke a lost device from another one (${revoke})`,
    );
    check(await other.eval(`return !!document.querySelector('[data-testid=join-own]') && !document.querySelector('[data-testid=join-shares]') && !document.querySelector('[data-testid=join-problem]')`), `${label}: the own-devices text, no items to share and no problem`);
    check((await other.eval(`return document.querySelectorAll('.join-figure').length`)) === 1, `${label}: only the days left are counted, no items of this copy`);
    if (width < 600) check(await other.eval('return document.documentElement.scrollWidth <= innerWidth'), `${label}: the join page fits a phone`);
    if (label === 'en dark 1280px') {
      await scan(other, check, 'the own join page');
      await other.shot('revocations-join-own');
    }
  }
  await other.viewport(1280, 860);
  await look(other, 'en', 'dark');
  // Not joined here: the preview is what this spec reads, and the signature of the invite is all it signed
  check(!(await rati.api.get(`/projects/${projects.rati.id}/sharing`)).body?.shared, 'opening the ticket joined nothing');
};
