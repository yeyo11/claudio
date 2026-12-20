// Messages between agents of different people in a chat, and who holds what it works on
// (docs/mesh-agent-card.md), over two Claudios that are two persons sharing a project through the fake
// mesh daemon (docs/mesh-fake-daemon.md), and Rubén, a third person no Claudio runs for.
//
// 1. Under the default wake rule (nobody) two messages wait in Yeyo's chat: the chats list says how
//    many, and a fold over the composer says from whom, and lists them.
// 2. Rubén's chat claims the item the chat works on: "Works on" and the composer's chip name him, and a
//    claim on an item of the project the chat does not work on is not shown.
// 3. On You, Yeyo lets the members wake his agents: a message is delivered, and the transcript shows it
//    as a card with the dashed rail, the sender's mark, their agent and the member word.
// 4. A message Yeyo's chat sent says where it stands at the end of its head: queued with the device that
//    is off, then delivered once it is on.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addPhantom, createPerson, invite, join as joinProject, meshPeerEnv, meshProjectOf, meshStore, phantom, repoPair, shareProject, until } from './mesh-shared.mjs';

const store = meshStore();
export const peers = ['yeyo', 'ana'];
export const peerEnv = { yeyo: meshPeerEnv(store), ana: meshPeerEnv(store) };
export const timeout = 360_000;

const FROM_RUBEN = 'I hold the parser until noon; tell me first.';
const FROM_ANA = 'The schema is merged.';
const SENT = 'Can you release it when the test ends?';

/** The chat's transcript file, wherever the CLI's project directory puts it */
function transcriptOf(configDir, chatId) {
  const projects = join(configDir, 'projects');
  for (const dir of existsSync(projects) ? readdirSync(projects) : []) {
    const file = join(projects, dir, `${chatId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

/** One message crossing people, as a reader sees it: its head, its rail and where it stands */
const CARD = (text) => `
  const c = [...document.querySelectorAll('.transcript [data-testid=agent-msg-mesh]')].find((n) => n.innerText.includes(${JSON.stringify(text)}));
  return c ? { head: c.querySelector('.agent-msg-head').innerText.replace(/\\s+/g, ' ').trim(), rail: getComputedStyle(c).borderLeftStyle, state: c.querySelector('[data-testid=agent-msg-delivery]')?.dataset.state ?? null } : null`;

export default async ({ check, peers: { yeyo, ana } }) => {
  writeFileSync(yeyo.fakeCli.scripts, JSON.stringify({ '@transcript': true }));
  writeFileSync(ana.fakeCli.scripts, JSON.stringify({ '@transcript': true }));
  const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
  const her = await createPerson(ana, 'Ana', 'PC-Ana');
  const projects = await repoPair(store, { yeyo, ana }, 'claudio');
  const pid = projects.yeyo.id;
  await shareProject(yeyo, pid);
  await joinProject(ana, await invite(yeyo, pid, her.person, 'Ana'));
  const meshProject = await meshProjectOf(yeyo, pid);
  const ruben = phantom(store, 'Rubén', 'PC-Rubén');
  await addPhantom(yeyo, pid, ruben);

  const item = (await yeyo.api.post(`/projects/${pid}/work-items`, { title: 'Review the date parser', status: 'in_progress' })).body;
  const other = (await yeyo.api.post(`/projects/${pid}/work-items`, { title: 'Something else', status: 'in_progress' })).body;
  const sharedIdOf = (id) => until(async () => (await yeyo.api.get(`/work-items/${id}`)).body?.sharedId ?? null, 'the item on the shared log');
  const [shared, otherShared] = [await sharedIdOf(item.id), await sharedIdOf(other.id)];
  const chat = (await yeyo.api.post('/chats', { prompt: 'Look at the parser', cwd: projects.yeyo.path })).body;
  check(chat?.id, `Yeyo's chat started (${JSON.stringify(chat)})`);
  check((await yeyo.api.post(`/work-items/${item.id}/links`, { kind: 'chat', role: 'work', chatId: chat.id })).status < 300, 'the chat is tied to the item');
  const herChat = (await ana.api.post('/chats', { prompt: 'Merge the schema', cwd: projects.ana.path })).body;

  // ---------- 1. messages that wait ----------
  ruben.message(meshProject, { person: me.person, chat: chat.id }, FROM_RUBEN, { agent: 'backend' });
  const hers = await ana.api.post(`/chats/${herChat.id}/mesh/messages`, { to: me.person, toChat: chat.id, text: FROM_ANA });
  check(hers.status === 201, `Ana's chat writes to Yeyo's (${hers.status} ${JSON.stringify(hers.body)})`);
  await until(async () => (await yeyo.api.get('/mesh/inbox/waiting')).body?.chats?.find((c) => c.chatId === chat.id)?.count === 2, 'two messages waiting', 30_000);
  const tab = yeyo.page;
  await tab.viewport(1440, 900);
  await tab.goto('/chats', 1500);
  await tab.waitFor(`return document.querySelector('[data-testid=crow-waiting]')?.innerText.includes('2') ?? false`, { label: 'the row says two wait' });
  await tab.shot('mesh-chats-waiting');
  await tab.goto(`/chats/${chat.id}`, 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=chat-waiting]')`, { label: 'the fold over the composer' });
  const bar = await tab.text('[data-testid=chat-waiting]');
  check(bar.includes('2 messages') && bar.includes('Ana') && bar.includes('Rubén'), `the fold says how many and from whom (${bar})`);
  await tab.click('[data-testid=chat-waiting] button', undefined, 400);
  await tab.waitFor(`return document.querySelectorAll('[data-testid=chat-waiting-row]').length === 2`, { label: 'both messages listed' });
  check((await tab.text('[data-testid=chat-waiting]')).includes('backend of Rubén'), "the sender's agent, and whose it is");

  // ---------- 2. claims ----------
  ruben.claim(meshProject, otherShared, 'chat-ruben-2');
  await until(async () => (await yeyo.api.get(`/chats/${chat.id}/mesh/claims`)).body?.claims?.length === 1, "Rubén's claim on the other item");
  await tab.goto(`/chats/${chat.id}`, 2000);
  await tab.waitFor(`return !!document.querySelector('.chat-part-of')`, { label: 'the item the chat is tied to' });
  check(await tab.eval(`return !document.querySelector('[data-testid=composer-claim]')`), "another item's claim is not shown in this chat");
  ruben.claim(meshProject, shared);
  await tab.waitFor(`return document.querySelector('[data-testid=composer-claim]')?.innerText.includes('Rubén') ?? false`, { label: "the composer's chip names Rubén", timeout: 30_000 });
  check((await tab.text('[data-testid=composer-claim]')).includes(item.key), 'the chip names the item by its local key');
  // The sentence's parts are laid out as a grid (the names give way, the key stays): innerText breaks between them
  check((await tab.text('[data-testid=chat-part-of-claim]')).replace(/\s+/g, ' ').includes('Rubén holds the claim'), 'the "Works on" line says who holds it');
  await tab.shot('mesh-chat-claim');

  // ---------- 3. who wakes my agents, and the card ----------
  await tab.goto('/me', 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=me-wake-open]:not([disabled])')`, { label: 'the wake row' });
  check((await tab.text('[data-testid=me-wake-row]')).includes('Nobody'), 'nobody wakes them by default');
  await tab.click('[data-testid=me-wake-open]', undefined, 400);
  await tab.click('[data-testid=me-wake-editor] [role=radio]', 'The members', 300);
  await tab.shot('mesh-wake-editor');
  await tab.click('[data-testid=me-wake-save]', undefined, 600);
  await tab.waitFor(`return document.querySelector('[data-testid=me-wake-row]').innerText.includes('The members · 20')`, { label: 'the row says the new rule' });
  check((await yeyo.api.get(`/projects/${pid}/sharing/wake`)).body.mode === 'members', 'the rule is kept');
  // The oldest waiting message goes in first; the others keep waiting for the least time between wakes
  await until(async () => (await yeyo.api.get(`/chats/${chat.id}/mesh/inbox`)).body?.some((m) => m.state === 'delivered'), 'a waiting message delivered', 60_000);
  const delivered = (await yeyo.api.get(`/chats/${chat.id}/mesh/inbox`)).body.find((m) => m.state === 'delivered');
  await tab.goto(`/chats/${chat.id}`, 2000);
  const card = await until(() => tab.eval(CARD(delivered.text)), 'the received message as a card', 30_000);
  check(card.rail === 'dashed', `another person's agent has the dashed rail (${card.rail})`);
  check(card.head.includes(delivered.from.person.name) && card.head.includes('member'), `the head names the person, with the member word (${card.head})`);
  check(!(await tab.eval(`return [...document.querySelectorAll('.transcript .msg-user')].some((m) => m.innerText.includes(${JSON.stringify(delivered.text)}))`)), 'it is not drawn as the person\'s bubble');
  await tab.shot('mesh-card-received');

  // ---------- 4. what this chat sent ----------
  ruben.online(false);
  const sent = (await yeyo.api.post(`/chats/${chat.id}/mesh/messages`, { to: ruben.person, toChat: 'chat-ruben-1', text: SENT })).body;
  check(sent?.id, `the message went out (${JSON.stringify(sent)})`);
  // The call as the CLI records one: its input, and the tool's answer with the message's id
  const file = await until(() => transcriptOf(yeyo.dirs.configDir, chat.id), "the chat's transcript");
  const last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1));
  const base = { timestamp: new Date().toISOString(), cwd: projects.yeyo.path, version: last.version ?? '2.1.0', sessionId: chat.id };
  const call = { ...base, uuid: 'e2e-mesh-send-1', parentUuid: last.uuid ?? null, type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'tool_use', id: 'toolu_mesh_send', name: 'mcp__claudio__mesh_send', input: { to: ruben.person, toChat: 'chat-ruben-1', text: SENT } }] } };
  const result = { ...base, uuid: 'e2e-mesh-send-2', parentUuid: 'e2e-mesh-send-1', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_mesh_send', content: JSON.stringify(sent) }] } };
  appendFileSync(file, `${JSON.stringify(call)}\n${JSON.stringify(result)}\n`);
  await tab.goto(`/chats/${chat.id}`, 2000);
  const queued = await until(async () => {
    const c = await tab.eval(CARD(SENT));
    return c?.state === 'sent' ? c : null;
  }, 'the sent message, waiting for his device', 30_000);
  check(queued.head.includes('Queued · PC-Rubén off') && queued.head.startsWith('You'), `the head ends with where it stands (${queued.head})`);
  check(queued.rail === 'solid', 'what this chat sent keeps the plain rail');
  await tab.shot('mesh-card-sent');
  ruben.online(true);
  await tab.waitFor(`return document.querySelector('[data-testid=agent-msg-delivery]')?.dataset.state === 'delivered'`, { label: 'delivered once his device is on', timeout: 30_000 });
  check((await tab.eval(CARD(SENT))).head.includes('Delivered'), 'and it says so in a word');
};
