// The members of a shared project (docs/mesh-members-screen.md), over two Claudios that are two
// persons, Yeyo and Ana, through the fake mesh daemon (docs/mesh-fake-daemon.md).
//
// 1. On the main wrapper the mesh does not run: the project's People tab shows Share disabled with why.
// 2. Yeyo shares "claudio" from its People tab, the signature confirmed in the shell's dialog.
// 3. Ana copies her request code on the join page; Yeyo pastes it in the invite dialog and gets a ticket
//    for her alone, as text and as a QR. The invite shows as pending.
// 4. Opened by Yeyo, who is in the project already, the join page says so and joins nothing. Ana pastes it into the palette, which
//    names the project; the join page says which checkout and which of her items are shared; she joins
//    and is asked how tasks should reach her.
// 5. Yeyo makes Ana a viewer from her role select, sees a rule nobody could meet warned about, saves one
//    that can be met, takes back an invite made by person id, and removes Ana, who leaves the list.
import { createPerson, meshPeerEnv, meshStore, phantom, repoPair, until } from './mesh-shared.mjs';

const store = meshStore();
export const peers = ['yeyo', 'ana'];
export const peerEnv = { yeyo: meshPeerEnv(store), ana: meshPeerEnv(store) };
export const timeout = 360_000;

const HERS = 'A note of my own';

/** Answers the signature dialog the shell shows over the page, as the person would; its kind */
async function confirmInPage(page, label) {
  await page.waitFor(`return !!document.querySelector('[data-testid=signature-dialog]')`, { label: `the signature for ${label}`, timeout: 15_000 });
  const kind = await page.eval(`return document.querySelector('[data-testid=signature-dialog]').dataset.kind`);
  await page.click('[data-testid=signature-approve]', undefined, 600);
  await page.waitFor(`return !document.querySelector('[data-testid=signature-dialog]')`, { label: `the signature for ${label} answered` });
  return kind;
}

const memberText = (page, person) => page.eval(`return document.querySelector('[data-testid=people-member][data-person="${person}"]')?.innerText ?? ''`);

/** Opens a member's role select and picks an entry */
async function pickRole(page, person, entry) {
  await page.focus(`[data-testid=people-member][data-person="${person}"] [data-testid=people-role]`);
  await page.press('Enter');
  await page.waitFor(`return [...document.querySelectorAll('[role^=menuitem]')].some((i) => i.textContent.includes(${JSON.stringify(entry)}))`, { label: 'the role menu' });
  await page.click('[role^=menuitem]', entry, 400);
}

export default async ({ page, api, check, peers: { yeyo, ana } }) => {
  // ---------- 1. the mesh off: the tab says why, Share stays disabled ----------
  const local = (await api.get('/projects')).body[0];
  if (local) {
    await page.goto(`/?project=${local.id}&view=people`, 1500);
    await page.waitFor(`return !!document.querySelector('[data-testid=people-off]')`, { label: 'the People tab with the mesh off' });
    check(await page.eval(`return document.querySelector('[data-testid=people-share]')?.disabled === true`), 'Share shows, disabled, while the mesh is off');
  }

  const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
  const her = await createPerson(ana, 'Ana', 'PC-Ana');
  const projects = await repoPair(store, { yeyo, ana }, 'claudio');
  const pid = projects.yeyo.id;
  await ana.api.post(`/projects/${projects.ana.id}/work-items`, { title: HERS });
  const his = yeyo.page;
  const hers = ana.page;

  // ---------- 2. sharing from the tab ----------
  await his.viewport(1440, 900);
  await his.goto(`/?project=${pid}&view=people`, 1500);
  await his.waitFor(`return !!document.querySelector('[data-testid=people-local]')`, { label: 'the way in of a local project' });
  // Before confirming, the person is told what sharing writes to the remote
  check((await his.text('[data-testid=people-share-notice]')).includes('git remote'), 'the share step offers what it writes to the remote');
  await his.shot('mesh-share-notice');
  await his.click('[data-testid=people-share-notice] .collapsible-trigger', undefined, 300);
  await his.waitFor(`return !!document.querySelector('[data-testid=people-share-more]')?.offsetParent && document.querySelector('[data-testid=people-share-more]').innerText.includes('refs/claudio/v1/')`, { label: 'what sharing writes, opened' });
  await his.shot('mesh-share-notice-open');
  await his.click('[data-testid=people-share]', undefined, 300);
  check((await confirmInPage(his, 'sharing')) === 'project-create', 'sharing waits for the person key');
  await his.waitFor(`return !!document.querySelector('[data-testid=people-shared]')`, { label: 'the member list' });
  check((await memberText(his, me.person)).includes('Owner'), 'Yeyo is listed as the owner');

  // ---------- 3. the request code, the invite, the ticket ----------
  await hers.goto('/projects/join', 1500);
  await hers.waitFor(`return !!document.querySelector('[data-testid=join-request-code]')`, { label: "Ana's request code" });
  const request = (await hers.text('[data-testid=join-request-code]')).trim();
  check(request.startsWith('claudio-request:v1:'), `the request is a code (${request.slice(0, 30)})`);
  await hers.shot('mesh-join-request');

  await his.goto(`/?project=${pid}&view=people`, 1500);
  await his.click('[data-testid=people-invite]', undefined, 400);
  await his.fill('[data-testid=invite-request]', 'not a code');
  await his.waitFor(`return document.querySelector('[role=dialog]').innerText.includes('not a Claudio request code')`, { label: 'a text that is no code said so' });
  await his.fill('[data-testid=invite-request]', request);
  await his.waitFor(`return document.querySelector('[data-testid=invite-request-who]')?.innerText.includes('Ana') ?? false`, { label: 'the code names Ana' });
  await his.click('[data-testid=invite-submit]', undefined, 300);
  check((await confirmInPage(his, 'the invite')) === 'project-invite', 'the invite waits for the person key');
  await his.waitFor(`return !!document.querySelector('[data-testid=invite-ticket-text]')`, { label: 'the ticket' });
  const ticket = (await his.text('[data-testid=invite-ticket-text]')).trim();
  check(ticket.startsWith('claudio-invite:1:'), 'the ticket as text');
  check((await his.text('[data-testid=invite-ticket]')).includes('Only Ana can use it'), 'the ticket says whose it is');
  await his.shot('mesh-invite-text');
  await his.click('[data-testid=invite-ticket] [role=tab]', 'QR', 400);
  await his.waitFor(`return !!document.querySelector('[data-testid=invite-ticket] .qr')`, { label: 'the ticket as a QR' });
  await his.shot('mesh-invite-qr');
  await his.click('[data-testid=invite-done]');
  await his.waitFor(`return document.querySelector('[data-testid=people-invited]')?.innerText.includes('Ana') ?? false`, { label: 'the pending invite' });

  // ---------- 4. the palette, the join page, my intake ----------
  await his.goto(`/projects/join?ticket=${encodeURIComponent(ticket)}`, 1500);
  await his.waitFor(`return document.querySelector('[data-testid=join-preview]')?.dataset.problem === 'joined'`, { label: 'the owner is in the project already' });

  await hers.goto('/', 1500);
  // On a loaded machine the shell may not listen yet when the page first answers: press until it opens
  await until(async () => {
    if (await hers.eval(`return !!document.querySelector('[role=dialog][aria-label="Command palette"]')`)) return true;
    await hers.key('k', 2);
    // Ctrl K toggles: give it time to open before it could be pressed again
    await hers.sleep(1500);
    return hers.eval(`return !!document.querySelector('[role=dialog][aria-label="Command palette"]')`);
  }, 'the palette', 30_000);
  await hers.type(ticket);
  await hers.waitFor(`return document.querySelector('.palette-option-title')?.textContent === 'Join claudio'`, { label: 'the palette recognises the invite' });
  await hers.shot('mesh-palette-invite');
  await hers.key('Enter');
  await hers.waitFor(`return location.pathname === '/projects/join' && !!document.querySelector('[data-testid=join-shares]')`, { label: 'the join page, with what is shared' });
  const preview = await hers.text('[data-testid=join-preview]');
  check(preview.includes(HERS) && preview.includes('Yeyo') && preview.includes(projects.ana.path), `the page names the owner, the checkout and her item (${preview.replaceAll('\n', ' | ')})`);
  await hers.shot('mesh-join-page');
  await hers.click('[data-testid=join-submit]', undefined, 600);
  await hers.waitFor(`return !!document.querySelector('[data-testid=shared-intake-dialog]')`, { label: 'how tasks should reach her, asked once' });
  await hers.shot('mesh-join-intake');
  await hers.click('[data-testid=shared-intake-later]', undefined, 600);
  await hers.waitFor(`return new URLSearchParams(location.search).get('view') === 'board' && document.body.innerText.includes(${JSON.stringify(HERS)})`, { label: "the project's board" });

  // ---------- 5. a role, the approval rule, taking an invite back, removing ----------
  await his.goto(`/?project=${pid}&view=people`, 1500);
  await his.waitFor(`return !!document.querySelector('[data-testid=people-member][data-person="${her.person}"]')`, { label: 'Ana in the list' });
  check(await his.eval(`return !document.querySelector('[data-testid=people-invited]')`), 'her invite is no longer pending');
  const row = await his.eval(`const r = document.querySelector('[data-testid=people-member][data-person="${her.person}"]').getBoundingClientRect(); const s = document.querySelector('[data-testid=people-member][data-person="${her.person}"] [data-testid=people-role]').getBoundingClientRect(); return { row: r.width, select: s.width, inside: s.right <= r.right + 1 }`);
  check(row.inside && row.select < row.row / 2, `the role select sits at the row's end (${JSON.stringify(row)})`);
  await his.shot('mesh-people');
  await pickRole(his, her.person, 'Viewer');
  check((await confirmInPage(his, 'the role')) === 'project-owner', 'a role waits for the person key');
  await his.waitFor(`return document.querySelector('[data-testid=people-member][data-person="${her.person}"]').innerText.includes('Viewer')`, { label: 'Ana as a viewer' });
  await hers.goto(`/?project=${projects.ana.id}&view=people`, 1500);
  await hers.waitFor(`return !!document.querySelector('[data-testid=people-viewer]')`, { label: 'Ana reads that she is a viewer', timeout: 30_000 });
  check(!(await hers.eval(`return !!document.querySelector('[data-testid=people-invite], [data-testid=people-role], [data-testid=people-rule-save]')`)), 'a viewer is offered nothing to change');

  await his.goto(`/?project=${pid}&view=people`, 1500);
  await his.waitFor(`return !!document.querySelector('[data-testid=people-rule-save]')`, { label: 'the approval rule' });
  // Ana is a viewer now, so only Yeyo approves: the approvals needed stop at one, and none can be added
  check(
    await his.eval(`const plus = document.querySelector('[data-testid=people-rule] .number-step:last-child'); return plus.disabled && document.querySelector('[data-testid=people-rule] input').max === '1'`),
    'the approvals needed stop at the people who may approve',
  );
  await his.shot('mesh-people-rule');
  await his.click('[data-testid=people-rule] [role=radio]', 'Only me', 300);
  await his.click('[data-testid=people-rule-save]', undefined, 300);
  await confirmInPage(his, 'the approval rule');
  await until(async () => (await yeyo.api.get(`/projects/${pid}/sharing/approval`)).body?.rule?.approvers === 'owner', 'the rule saved');

  const ruben = phantom(store, 'Rubén', 'PC-Rubén');
  await his.click('[data-testid=people-invite]', undefined, 400);
  await his.click('[role=dialog] [role=tab]', 'person id', 300);
  await his.fill('[data-testid=invite-person]', ruben.person);
  await his.fill('[data-testid=invite-name]', 'Rubén');
  await his.click('[data-testid=invite-submit]', undefined, 300);
  await confirmInPage(his, 'the invite by id');
  await his.waitFor(`return !!document.querySelector('[data-testid=invite-done]')`, { label: "Rubén's ticket" });
  await his.click('[data-testid=invite-done]');
  await his.waitFor(`return document.querySelector('[data-testid=people-invited]')?.innerText.includes('Rubén') ?? false`, { label: "Rubén's pending invite" });
  await his.click('[data-testid=people-invite-revoke]', undefined, 300);
  await confirmInPage(his, 'taking the invite back');
  await his.waitFor(`return !document.querySelector('[data-testid=people-invited]')`, { label: 'the invite gone' });

  await his.viewport(390, 844);
  await his.goto(`/?project=${pid}&view=people`, 1500);
  await his.waitFor(`return !!document.querySelector('[data-testid=people-role]')`, { label: 'the phone list' });
  check(await his.eval(`return document.documentElement.scrollWidth <= innerWidth`), 'the phone list fits its width');
  await his.shot('mesh-people-phone');
  await his.viewport(1440, 900);
  await pickRole(his, her.person, 'Remove');
  await his.click('[role=dialog] button, [role=alertdialog] button', 'Remove', 300);
  await confirmInPage(his, 'the removal');
  await his.waitFor(`return !document.querySelector('[data-testid=people-member][data-person="${her.person}"]')`, { label: 'Ana no longer listed' });
};
