// A shared project's board, its Compartir tab and who syncs its tracker (docs/mesh-shared-board.md),
// over two Claudios that are two persons sharing one project through the fake mesh daemon
// (docs/mesh-fake-daemon.md), and a third person, Rubén, no Claudio runs for (a phantom).
//
// 1. Yeyo shares "claudio", invites Ana, who joins, and Rubén. An item assigned to the three shows the
//    first person's mark and "+2" (6.1 C), the quiet "shared" mark (6.3 C), and Rubén's claim as the
//    smaller second line under the strip with his presence, which follows him going offline (6.2 B,
//    6.8 A). The board's head says who is online.
// 2. All projects: only the shared project's cards carry the mark, and "Shared with others" leaves the
//    local project's card out. On a phone the assignee stack is a 44 px target.
// 3. Settings → Sharing: Yeyo, the owner, changes the intake policy (the signature confirmed in the
//    dialog); Ana reads it with who changes it and sets her own intake. Rubén says he syncs the GitHub
//    tracker, and both see him on its row (11.1 B).
import { addPhantom, createPerson, invite, itemOn, join, meshPeerEnv, meshProjectOf, meshStore, phantom, repoPair, shareProject, until } from './mesh-shared.mjs';

const store = meshStore();
export const peers = ['yeyo', 'ana'];
export const peerEnv = { yeyo: meshPeerEnv(store), ana: meshPeerEnv(store) };
export const timeout = 360_000;

const TITLE = 'Member presence on the board';
const LOCAL = 'A local note';

/** The signature dialog the shell shows over the page: confirmed as the person would */
async function confirmInPage(page, label) {
  await page.waitFor(`return !!document.querySelector('[data-testid=signature-dialog]')`, { label: `the signature for ${label}`, timeout: 15_000 });
  await page.click('[data-testid=signature-approve]', undefined, 600);
  await page.waitFor(`return !document.querySelector('[data-testid=signature-dialog]')`, { label: `the signature for ${label} answered` });
}

const cardText = (page, id) => page.eval(`return document.querySelector('[data-item-id="${id}"]')?.innerText ?? ''`);

export default async ({ check, peers: { yeyo, ana } }) => {
  // ---------- two persons, one project shared between them, and a phantom third ----------
  const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
  const her = await createPerson(ana, 'Ana', 'PC-Ana');
  const projects = await repoPair(store, { yeyo, ana }, 'claudio');
  const notes = await repoPair(store, { yeyo }, 'notas');
  const pid = projects.yeyo.id;
  await shareProject(yeyo, pid);
  await join(ana, await invite(yeyo, pid, her.person, 'Ana'));
  const meshProject = await meshProjectOf(yeyo, pid);
  check(Boolean(meshProject), 'the project is shared');
  const ruben = phantom(store, 'Rubén', 'PC-Rubén');
  await addPhantom(yeyo, pid, ruben);

  const created = (await yeyo.api.post(`/projects/${pid}/work-items`, { title: TITLE, status: 'in_progress', assignees: [{ kind: 'person' }, her.person, ruben.person] })).body;
  check(created?.id, `the shared item is created (${JSON.stringify(created)})`);
  await yeyo.api.post(`/projects/${notes.yeyo.id}/work-items`, { title: LOCAL, status: 'in_progress' });
  const sharedId = await until(async () => (await yeyo.api.get(`/work-items/${created.id}`)).body?.sharedId ?? null, 'the item on the shared log');
  await itemOn(ana, projects.ana.id, TITLE);
  ruben.claim(meshProject, sharedId);
  await until(async () => (await yeyo.api.get(`/projects/${pid}/sharing/live`)).body?.claims?.some((c) => c.holder.person === ruben.person), "Rubén's claim on Yeyo's device");

  // ---------- 1. the project's board ----------
  const tab = yeyo.page;
  await tab.viewport(1440, 900);
  await tab.goto(`/tasks?project=${pid}`, 1500);
  await tab.waitFor(`return !!document.querySelector('[data-item-id="${created.id}"] [data-testid=shared-assignees]')`, { label: 'the assignee stack on the card' });
  const stack = await tab.eval(`const s = document.querySelector('[data-item-id="${created.id}"] [data-testid=shared-assignees]'); return { label: s.getAttribute('aria-label'), text: s.innerText }`);
  check(stack.text.includes('+2') && stack.label.includes('Ana') && stack.label.includes('Rubén'), `the first person and "+2", everyone named (${JSON.stringify(stack)})`);
  check((await cardText(tab, created.id)).includes('shared'), 'the card carries the shared mark');
  await tab.waitFor(`return (document.querySelector('[data-item-id="${created.id}"] [data-testid=shared-claims]')?.innerText ?? '').includes('Rubén holds the claim')`, { label: "Rubén's claim under the strip" });
  check((await tab.text(`[data-item-id="${created.id}"] [data-testid=shared-claims]`)).includes('online'), 'his presence beside his claim');
  check((await tab.text('[data-testid=shared-board-presence]')).includes('online'), "the board's head says who is online");
  await tab.shot('mesh-board-claim');
  ruben.online(false);
  await tab.waitFor(`return (document.querySelector('[data-item-id="${created.id}"] [data-testid=shared-claims]')?.innerText ?? '').includes('offline')`, { label: 'Rubén offline', timeout: 30_000 });

  // ---------- 2. All projects: the mark, the filter, and the phone ----------
  await tab.goto('/tasks?project=all', 1500);
  await tab.waitFor(`return [...document.querySelectorAll('[data-item-id]')].some((c) => c.innerText.includes(${JSON.stringify(LOCAL)}))`, { label: 'the local card on All projects' });
  const localMarked = await tab.eval(`return [...document.querySelectorAll('[data-item-id]')].find((c) => c.innerText.includes(${JSON.stringify(LOCAL)}))?.querySelector('.shared-mark') !== null`);
  check(!localMarked, "a local project's card has no shared mark");
  await tab.click('[data-testid=shared-filter]', undefined, 800);
  await tab.waitFor(`return ![...document.querySelectorAll('[data-item-id]')].some((c) => c.innerText.includes(${JSON.stringify(LOCAL)}))`, { label: 'the local card filtered out' });
  check(await tab.eval(`return !!document.querySelector('[data-item-id="${created.id}"]')`), 'the shared card stays');
  check(await tab.eval(`return document.querySelector('[data-testid=shared-filter]')?.getAttribute('aria-pressed') === 'true'`), 'the filter chip is pressed');
  await tab.shot('mesh-board-all-shared');

  await tab.viewport(390, 844);
  await tab.goto(`/tasks?project=${pid}`, 1500);
  await tab.waitFor(`return !!document.querySelector('[data-item-id="${created.id}"] [data-testid=shared-assignees]')`, { label: 'the phone row' });
  const target = await tab.eval(`const r = document.querySelector('[data-item-id="${created.id}"] [data-testid=shared-assignees]').getBoundingClientRect(); return { w: r.width, h: r.height }`);
  check(target.w >= 44 && target.h >= 44, `the assignee stack is a 44 px target on a phone (${JSON.stringify(target)})`);
  await tab.shot('mesh-board-phone');
  await tab.viewport(1440, 900);

  // ---------- 3. Settings → Sharing ----------
  await tab.goto(`/?project=${pid}&view=settings&pane=share`, 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=shared-policy] [role=radiogroup]')`, { label: "the owner's intake policy" });
  await tab.click('[data-testid=shared-policy] [role=radio]', 'Only me', 300);
  await tab.click('[data-testid=shared-policy-save]', undefined, 300);
  await confirmInPage(tab, 'the intake policy');
  await until(async () => (await yeyo.api.get(`/projects/${pid}/sharing/intake`)).body?.policy?.create === 'owner', 'the policy saved as "only the owner"');

  ruben.ownTracker(meshProject, { tracker: 'github-issues', scope: 'acme/claudio' });
  await tab.goto(`/?project=${pid}&view=settings&pane=share`, 1500);
  await tab.waitFor(`return (document.querySelector('[data-testid=shared-tracker-row]')?.innerText ?? '').includes('Rubén')`, { label: 'Rubén on the tracker row', timeout: 30_000 });
  check((await tab.text('[data-testid=shared-tracker-row]')).includes('PC-Rubén'), "the row names his device");
  await tab.shot('mesh-share-tab-owner');

  const page = ana.page;
  await page.viewport(1440, 900);
  await page.goto(`/?project=${projects.ana.id}&view=settings&pane=share`, 1500);
  await page.waitFor(`return (document.querySelector('[data-testid=shared-policy]')?.innerText ?? '').includes('Only Yeyo')`, { label: "Ana reads the owner's policy" });
  check(await page.eval(`return !!document.querySelector('[data-testid=shared-policy-read]') && !document.querySelector('[data-testid=shared-policy] [role=radio], [data-testid=shared-policy-save]')`), "a member reads the owner's policy as a sentence, with no control of their own");
  await page.click('[data-testid=shared-intake-mine-section] [role=radio]', 'With the flow', 300);
  await page.click('[data-testid=shared-intake-mine-save]', undefined, 800);
  await until(async () => (await ana.api.get(`/projects/${projects.ana.id}/sharing/intake`)).body?.mine?.mode === 'flow', "Ana's intake saved as the flow");
  await page.waitFor(`return (document.querySelector('[data-testid=shared-tracker-row]')?.innerText ?? '').includes('Rubén')`, { label: "Rubén on Ana's tracker row", timeout: 30_000 });
  await page.shot('mesh-share-tab-member');
  check(me.person !== her.person, 'two persons');
};
