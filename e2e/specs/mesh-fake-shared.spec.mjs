// The fake mesh daemon's shared projects, end to end through two cores (docs/mesh-fake-daemon.md):
// two peers are two persons, Yeyo and Ana, each on a Claudio of their own over one fake store. Yeyo
// shares a project (the signature confirmed), invites Ana by her person id, and her Claudio joins on
// its own checkout of the same repository. An item Yeyo creates, assigned to both, reaches Ana's
// board and her page; one she creates reaches his. A phantom third person, Rubén, is invited and
// joins; his chat's claim on the item and his device's presence reach the board's live view, and
// his device going off is seen too. The helpers other specs use are e2e/specs/mesh-shared.mjs.
import { addPhantom, createPerson, invite, itemOn, join, meshPeerEnv, meshStore, phantom, repoPair, shareProject, until } from './mesh-shared.mjs';

const store = meshStore();
export const peers = ['yeyo', 'ana'];
export const peerEnv = { yeyo: meshPeerEnv(store), ana: meshPeerEnv(store) };
export const timeout = 180_000;

export default async ({ check, peers: { yeyo, ana } }) => {
  const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
  const her = await createPerson(ana, 'Ana', 'PC-Ana');
  check(me.person !== her.person, 'two peers are two persons');

  // ---------- sharing, inviting by person id, joining on her own checkout ----------
  const projects = await repoPair(store, { yeyo, ana }, 'claudio');
  const shared = await shareProject(yeyo, projects.yeyo.id);
  check(shared.role === 'owner' && shared.members.length === 1, `Yeyo owns the shared project alone at first (${JSON.stringify({ role: shared.role, members: shared.members.length })})`);
  const ticket = await invite(yeyo, projects.yeyo.id, her.person, 'Ana');
  check(ticket.startsWith('claudio-invite:1:'), `the ticket reads as the daemon's (${ticket.slice(0, 24)}…)`);
  const inspected = (await ana.api.post('/shared-projects/inspect', { ticket })).body;
  check(inspected.forMe === true && inspected.checkouts.length === 1 && inspected.checkouts[0].projectId === projects.ana.id, `Ana's Claudio finds her checkout (${JSON.stringify(inspected.checkouts)})`);
  check((await yeyo.api.post('/shared-projects/inspect', { ticket })).body.forMe === false, "the ticket is not Yeyo's");
  const joined = await join(ana, ticket);
  check(joined.shared.role === 'member' && joined.shared.meshProject === shared.meshProject, 'Ana joins the same shared project as a member');
  await until(async () => (await yeyo.api.get(`/projects/${projects.yeyo.id}/sharing`)).body.shared?.members.some((m) => m.person === her.person && m.devices.length === 1), "Ana's device in Yeyo's member list");

  // ---------- the board, both ways ----------
  const created = await yeyo.api.post(`/projects/${projects.yeyo.id}/work-items`, { title: 'Presence on the board', assignees: [{ kind: 'person', person: me.person }, { kind: 'person', person: her.person }] });
  check(created.status === 201, `Yeyo creates an item (${created.status})`);
  // The create answers before the shared log holds the item: its shared id is read once it does
  const sharedId = await until(async () => (await yeyo.api.get(`/work-items/${created.body.id}`)).body?.sharedId ?? null, 'the item on the shared log');
  const theirs = await itemOn(ana, projects.ana.id, 'Presence on the board');
  check(theirs.assignees.length === 2 && theirs.sharedId === sharedId, `the item reaches Ana with both assignees and the same shared id (${JSON.stringify(theirs.assignees)})`);
  await ana.api.post(`/projects/${projects.ana.id}/work-items`, { title: 'Ana writes back' });
  await itemOn(yeyo, projects.yeyo.id, 'Ana writes back');
  const tab = ana.page;
  await tab.goto(`/?project=${projects.ana.id}&view=board`, 1500);
  await tab.waitFor(`return document.body.innerText.includes('Presence on the board')`, { label: "the item on Ana's board" });

  // ---------- a phantom teammate: presence and a live claim ----------
  const ruben = phantom(store, 'Rubén', 'PC-Rubén');
  await addPhantom(yeyo, projects.yeyo.id, ruben);
  ruben.claim(shared.meshProject, sharedId);
  const live = await until(async () => {
    const view = (await yeyo.api.get(`/projects/${projects.yeyo.id}/sharing/live`)).body;
    return view?.claims?.some((c) => c.holder.person === ruben.person) ? view : null;
  }, "Rubén's claim in Yeyo's live view");
  const claim = live.claims.find((c) => c.holder.person === ruben.person);
  check(claim.holder.personName === 'Rubén' && claim.target.kind === 'item' && claim.target.itemId === created.body.id && !claim.mine, `the claim names Rubén and the item (${JSON.stringify(claim)})`);
  const online = (person) => live.members.find((m) => m.person === person)?.devices.some((d) => d.online);
  check(online(ruben.person) && online(her.person), `Rubén's and Ana's devices are online (${JSON.stringify(live.members.map((m) => [m.name, m.devices.map((d) => d.online)]))})`);
  ruben.online(false);
  await until(async () => {
    const view = (await yeyo.api.get(`/projects/${projects.yeyo.id}/sharing/live`)).body;
    return view?.members.find((m) => m.person === ruben.person)?.devices.every((d) => !d.online);
  }, "Rubén's device off in the live view");
  ruben.release(shared.meshProject, sharedId);
  await until(async () => !(await yeyo.api.get(`/projects/${projects.yeyo.id}/sharing/live`)).body?.claims?.some((c) => c.holder.person === ruben.person), "Rubén's claim released");
};
