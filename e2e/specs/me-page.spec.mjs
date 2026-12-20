// The Me page, "You" (docs/me-page.md): the person and their devices over a fake mesh daemon
// (packages/core/test/fixtures/fake-mesh-daemon.mjs), which signs only what the person confirms here.
//
// On the main wrapper the mesh does not run (no daemon binary, no vault key): the sidebar shows the
// entry off with its reason and the page says why (decision X5 B). On the peer `mesh` the daemon runs:
// the person is created, the recovery file asked for at once and its signature confirmed; a new device
// is linked (a wrong code first, with the tries left), with what it takes as the approve dialog's second
// step, and its enrolment signature confirmed; it is revoked with a reason, which waits for the
// signature too; the revoked device is deleted from the list for good; and a rename whose signature
// the person refuses changes nothing.
import { fileURLToPath } from 'node:url';

const FAKE_DAEMON = fileURLToPath(new URL('../../packages/core/test/fixtures/fake-mesh-daemon.mjs', import.meta.url));
const NEW_DEVICE = 'Portátil';
const CODE = '481207';

export const peers = ['mesh'];
export const peerEnv = { mesh: { CLAUDIO_MESH_BIN: FAKE_DAEMON, CLAUDIO_SECRET_KEY: 'ab'.repeat(32) } };
export const timeout = 240_000;

const dialogKind = (page) => page.eval(`return document.querySelector('[data-testid=signature-dialog]')?.dataset.kind ?? null`);

/** The signature dialog the shell shows over the page: what it says, then the person's answer */
async function answerSignature(page, kind, approve = true) {
  await page.waitFor(`return document.querySelector('[data-testid=signature-dialog]')?.dataset.kind === ${JSON.stringify(kind)}`, { label: `the ${kind} signature to confirm`, timeout: 15_000 });
  const words = await page.text('[data-testid=signature-dialog]');
  await page.shot(`me-signature-${kind}`);
  await page.click(approve ? '[data-testid=signature-approve]' : '[data-testid=signature-deny]', undefined, 600);
  await page.waitFor(`return !document.querySelector('[data-testid=signature-dialog]')`, { label: `the ${kind} signature answered` });
  return words;
}

export default async ({ page, api, check, peers: { mesh } }) => {
  // ---------- the mesh off here: the entry shows it, the page says why ----------
  const off = (await api.get('/me')).body;
  check(off.availability === 'unavailable', `the main wrapper runs no mesh (${off.availability})`);
  await page.goto('/me', 1500);
  await page.waitFor(`return !!document.querySelector('[data-testid=me-off]')`, { label: 'the mesh-off note' });
  const note = await page.text('[data-testid=me-off]');
  check(note.includes('Your devices are not available'), `the page says the devices are not available (${note.replaceAll('\n', ' | ')})`);
  check(await page.eval(`return document.querySelector('[data-testid=me-link-open-off]')?.disabled === true`), 'Link a device shows, disabled');
  const entry = await page.eval(`const a = [...document.querySelectorAll('#sidebar a.nav-link')].find((l) => l.getAttribute('href') === '/me'); return a ? { off: a.classList.contains('is-unavailable'), text: a.textContent } : null`);
  check(entry?.off === true && entry.text.includes('unavailable'), `the sidebar's You entry is shown off, with its word (${JSON.stringify(entry)})`);
  await page.shot('me-off');

  // ---------- a person on the peer, and the recovery file right after ----------
  const tab = mesh.page;
  await tab.goto('/me', 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=me-create]')`, { label: 'the start state' });
  await tab.click('[data-testid=me-create]');
  await tab.fill('[data-testid=me-create-person]', 'Yeyo');
  await tab.fill('[data-testid=me-create-device]', 'PC-Yeyo');
  await tab.click('[data-testid=me-create-submit]', undefined, 800);
  await tab.waitFor(`return !!document.querySelector('[data-testid=me-recovery-dialog]')`, { label: 'the recovery file asked for right after creating the person' });
  await tab.fill('[data-testid=me-recovery-passphrase]', 'correct horse battery staple');
  await tab.click('[data-testid=me-recovery-download]', undefined, 300);
  const recovery = await answerSignature(tab, 'recovery-export');
  check(recovery.includes('recovery file'), `the signature says the key goes into a recovery file (${recovery.replaceAll('\n', ' | ')})`);
  await tab.waitFor(`return !document.querySelector('[data-testid=me-recovery-dialog]')`, { label: 'the recovery dialog closed once the file was made' });
  check((await mesh.api.get('/me')).body.identity?.state === 'enrolled', 'the person exists on the peer');
  await tab.shot('me-enrolled');

  // ---------- linking a device: the QR, a wrong code, then the right one ----------
  await tab.click('[data-testid=me-link-open]', undefined, 300);
  await tab.waitFor(`return document.querySelector('[data-testid=me-approve]')?.dataset.step === '1'`, { label: 'the new device asking, as step 1', timeout: 15_000 });
  check((await tab.text('[role=dialog]')).includes(`${NEW_DEVICE} wants to be linked`), 'the dialog names the device that asks');
  const box = await tab.eval(`const b = document.querySelector('[data-testid=me-code-0]'); const s = getComputedStyle(b); return { w: b.offsetWidth, size: s.fontSize }`);
  check(box.w >= 44 && box.size === '16px', `the code boxes are 44 px targets with 16 px text (${JSON.stringify(box)})`);
  await tab.fill('[data-testid=me-code-0]', '111111');
  await tab.click('[data-testid=me-approve-next]');
  check((await tab.text('[role=dialog]')).includes('Plugins and MCP servers'), 'step 2 says what the new device takes');
  await tab.click('[data-testid=me-approve-submit]', undefined, 800);
  await tab.waitFor(`return document.querySelector('[data-testid=me-approve-problem]')?.innerText.includes('2 tries left') ?? false`, { label: 'the wrong code, with the tries left' });
  check(await tab.eval(`return document.querySelector('[data-testid=me-approve]')?.dataset.step === '1'`), 'a wrong code brings step 1 back');
  await tab.fill('[data-testid=me-code-0]', CODE);
  await tab.click('[data-testid=me-approve-next]');
  // What it takes is chosen here (decision 1.8 A): the tools switched off for the new device
  await tab.click('[data-testid=me-take-tools] [role=switch]');
  check(await tab.eval(`return document.querySelector('[data-testid=me-take-tools] [role=switch]')?.getAttribute('aria-checked') === 'false'`), 'step 2 switches the tools off for the new device');
  await tab.shot('me-approve-step-2');
  await tab.click('[data-testid=me-approve-submit]', undefined, 300);
  const enrol = await answerSignature(tab, 'enrol');
  check(enrol.includes(`Link ${NEW_DEVICE} as one of your devices`) && enrol.includes('Without your personal key'), `the enrolment signature says what it signs (${enrol.replaceAll('\n', ' | ')})`);
  await tab.waitFor(`return [...document.querySelectorAll('[data-testid=me-device]')].some((r) => r.innerText.includes(${JSON.stringify(NEW_DEVICE)}))`, { label: 'the new device in the list' });
  const linked = (await mesh.api.get('/devices')).body.devices.find((d) => d.name === NEW_DEVICE);
  check(linked && !linked.revoked && !linked.holdsPersonKey, 'the device is enrolled, without the person key (the switch was off)');
  await tab.waitFor(`return !!document.querySelector('[data-testid=me-device][data-device="${linked.device}"] .lucide-laptop')`, { label: 'the new device drawn as the laptop it says it is' });

  // ---------- revoking it: a reason, and the signature ----------
  await tab.focus(`[data-testid=me-device][data-device="${linked.device}"] button[aria-label^="More actions"]`);
  await tab.press('Enter');
  await tab.waitFor(`return [...document.querySelectorAll('[role=menuitem], [role=dialog] .sheet-actions button')].some((i) => i.textContent.includes('Revoke'))`, { label: 'the row menu' });
  await tab.click('[role=menuitem], [role=dialog] .sheet-actions button', 'Revoke', 500);
  await tab.fill('[data-testid=me-revoke-reason]', 'lost on a train');
  await tab.click('[data-testid=me-revoke-submit]', undefined, 300);
  const revoke = await answerSignature(tab, 'revoke');
  check(revoke.includes(`Revoke ${NEW_DEVICE}`) && revoke.includes('lost on a train') && revoke.includes('cannot be undone'), `the revocation says what it signs and why (${revoke.replaceAll('\n', ' | ')})`);
  await tab.waitFor(`return !!document.querySelector('[data-testid=me-revoked-fold]')`, { label: 'the Revoked fold' });
  check((await tab.text('[data-testid=me-revoked-fold]')).includes('Revoked · 1'), 'the fold counts the revoked device');

  // ---------- deleting the revoked device from the list ----------
  await tab.click('[data-testid=me-revoked-fold]', undefined, 400);
  await tab.waitFor(`return !!document.querySelector('[data-testid=me-revoked]')`, { label: 'the revoked row' });
  check((await tab.text('[data-testid=me-revoked]')).includes('lost on a train'), 'the revoked row keeps its reason');
  await tab.shot('me-revoked');
  await tab.click('[data-testid=me-forget]', undefined, 400);
  await tab.click('[role=dialog] button', 'Delete', 800);
  await tab.waitFor(`return !document.querySelector('[data-testid=me-revoked-fold]')`, { label: 'the revoked device gone, and its fold with it' });
  check(!(await mesh.api.get('/devices')).body.devices.some((d) => d.device === linked.device), 'the device list no longer has it');
  check((await mesh.api.post(`/devices/${linked.device}/forget`)).status === 404, 'deleting it again is refused: it is gone');

  // ---------- a refused signature changes nothing ----------
  const self = (await mesh.api.get('/devices')).body.devices.find((d) => d.self);
  await tab.focus(`[data-testid=me-device][data-device="${self.device}"] button[aria-label^="More actions"]`);
  await tab.press('Enter');
  await tab.click('[role=menuitem], [role=dialog] .sheet-actions button', 'Rename', 500);
  await tab.fill('[data-testid=me-rename-name]', 'Desk');
  await tab.click('[data-testid=me-rename-submit]', undefined, 300);
  check((await answerSignature(tab, 'rename', false)).includes('Rename PC-Yeyo to Desk'), 'the rename says the names it signs');
  await tab.waitFor(`return (document.querySelector('[role=dialog]')?.innerText ?? '').includes('You refused the signature')`, { label: 'the refusal, in words' });
  check((await mesh.api.get('/devices')).body.devices.find((d) => d.self)?.name === 'PC-Yeyo', 'the name did not change');
  check((await dialogKind(tab)) === null, 'no signature waits any more');
};
