// Messages between agents of different people in a chat, and who holds what it works on
// (docs/mesh-agent-card.md), over two Claudios that are two persons sharing a project through the fake
// mesh daemon (docs/mesh-fake-daemon.md), and Rubén, a third person no Claudio runs for.
//
// 1. Under the default wake rule (nobody) two messages wait in Yeyo's chat: the chats list says how
//    many, and a fold over the composer says from whom, and lists them.
// 2. Rubén's chat claims the item the chat works on: "Works on" and the composer's chip name him, and a
//    claim on an item of the project the chat does not work on is not shown.
// 3. On You, a wake rule that fails to load says why and retries (axe in both themes); then Yeyo lets
//    the members wake his agents: a message is delivered, and the transcript shows it as a card with the
//    dashed rail, the sender's mark, their agent and the member word.
// 4. A message Yeyo's chat sent says where it stands at the end of its head: queued with the device that
//    is off, then delivered once it is on.
// 5. An agent writes to Yeyo the person, not to a chat: the bell tells him and For you lists it with
//    its sender; Reply sends his answer back to Rubén as a message to the person, and it leaves For you.
//    Yeyo's chat sees which chats Ana has open, so an agent can address one with `toChat`.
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
const TO_PERSON = 'Yeyo, the parser is yours after lunch.';
const REPLY = 'Thanks, I will take it at three.';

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
  // A rule that fails to load says why and offers a retry, never an endless disabled "Loading…"; the
  // card in that state passes axe in both themes, and the retry brings the rule back
  const lift = await tab.blockUrls(['*/sharing/wake*']);
  for (const theme of ['dark', 'light']) {
    await tab.eval(`localStorage.setItem('claudio-theme', ${JSON.stringify(theme)}); return true`);
    await tab.goto('/me', 1500);
    await tab.waitFor(`return !!document.querySelector('[data-testid=me-wake-error]')`, { label: `the failed rule (${theme})` });
    check(await tab.eval(`return document.documentElement.dataset.theme === ${JSON.stringify(theme)}`), `the ${theme} theme is on`);
    const failed = await tab.text('[data-testid=me-wake-row]');
    check(failed.includes('The rule could not be loaded') && failed.includes('There is no connection to the server.'), `the row says what failed and why (${failed})`);
    check(await tab.eval(`return !document.querySelector('[data-testid=me-wake-open]')`), 'no trigger waits for ever in its place');
    const violations = await tab.axe({ include: '[data-testid=me-wake]' });
    check(violations.length === 0, `axe finds nothing on the failed card in ${theme} (${violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`).join('; ')})`);
    await tab.shot(`mesh-wake-failed-${theme}`);
  }
  await tab.eval(`localStorage.removeItem('claudio-theme'); return true`);
  await lift();
  const retryName = await tab.eval(`return document.querySelector('[data-testid=me-wake-retry]').getAttribute('aria-label')`);
  check(retryName.startsWith('Retry'), `the retry's name starts with what it shows (${retryName})`);
  await tab.click('[data-testid=me-wake-retry]', undefined, 600);
  await tab.waitFor(`return !!document.querySelector('[data-testid=me-wake-open]:not([disabled])')`, { label: 'the rule read again' });
  const named = await tab.eval(`const b = document.querySelector('[data-testid=me-wake-open]'); return { name: b.getAttribute('aria-label'), shown: b.innerText.trim() }`);
  check(named.name.startsWith(named.shown), `the trigger's name starts with the words it shows (${named.name} / ${named.shown})`);
  check(await tab.eval(`return document.activeElement?.dataset.testid === 'me-wake-open'`), 'the rule read again hands focus to its trigger, never to the page');
  await tab.goto('/me', 1500);
  await tab.waitFor(`return !!document.querySelector('[data-testid=me-wake-open]:not([disabled])')`, { label: 'the wake row' });
  check((await tab.text('[data-testid=me-wake-row]')).includes('Nobody'), 'nobody wakes them by default');
  await tab.click('[data-testid=me-wake-open]', undefined, 400);
  await tab.click('[data-testid=me-wake-editor] [role=radio]', 'The members', 300);
  // The budgets guard the person's account from other people's agents, so they are on by default (ruling 1)
  check(await tab.eval(`return ['me-wake-daily-cap', 'me-wake-interval'].every((r) => document.querySelector('[data-testid=' + r + '] [role=switch]').getAttribute('aria-checked') === 'true')`), 'the daily cap and the interval are on by default');
  // A switch inside a form carries a hidden checkbox of Radix's own: the number field is what carries the budget
  check(
    await tab.eval(`return [...document.querySelectorAll('[data-testid=me-wake-daily-cap] input:not([type=checkbox]), [data-testid=me-wake-interval] input:not([type=checkbox])')].map((i) => i.value).join(',') === '20,10'`),
    'the budgets show their defaults, 20 a day and 10 minutes',
  );
  await tab.shot('mesh-wake-editor');
  await tab.click('[data-testid=me-wake-save]', undefined, 600);
  await tab.waitFor(`return document.querySelector('[data-testid=me-wake-row]').innerText.trim().endsWith('The members · 20 a day')`, { label: 'the row says the new rule, with its daily cap' });
  const kept = (await yeyo.api.get(`/projects/${pid}/sharing/wake`)).body;
  check(kept.mode === 'members' && kept.dailyCap === 20, `the rule is kept, with its daily cap (${JSON.stringify(kept)})`);
  // The oldest waiting message goes in first; the others wait for its turn to end, one turn at a time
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

  // ---------- 5. a message to the person, in For you and the bell ----------
  await tab.goto('/tasks/for-you', 1500);
  const op = ruben.message(meshProject, { person: me.person }, TO_PERSON, { agent: 'backend' });
  check(op, 'Rubén writes to Yeyo, to no chat');
  await until(async () => (await yeyo.api.get('/for-you')).body?.entries?.some((e) => e.message?.text === TO_PERSON), 'the message in For you', 30_000);
  await tab.waitFor(`return [...document.querySelectorAll('.for-you-row')].some((r) => r.innerText.includes(${JSON.stringify(TO_PERSON)}))`, { label: 'the row of the message', timeout: 30_000 });
  const row = await tab.eval(`const r = [...document.querySelectorAll('.for-you-row')].find((n) => n.innerText.includes(${JSON.stringify(TO_PERSON)})); return r.innerText.replace(/\\s+/g, ' ')`);
  check(row.includes("Rubén's agent backend wrote to you"), `the row names who wrote, as the bell does (${row})`);
  // The bell keeps it, and a message someone waits on breaks in as a toast with its own Reply
  await tab.waitFor(`return document.body.innerText.includes("Rubén's agent backend wrote to you")`, { label: 'the notification of the message', timeout: 30_000 });
  check(await tab.eval(`return (document.querySelector('.bell')?.getAttribute('aria-label') ?? '').includes('unread')`), 'the bell counts it');
  await tab.shot('mesh-for-you-message');
  await tab.click('.for-you-row .for-you-action', 'Reply', 600);
  await tab.waitFor(`return !!document.querySelector('.for-you-message-text')`, { label: 'the message opened with its reply' });
  check((await tab.text('.for-you-message-text')).includes(TO_PERSON), "the dialog shows the sender's words");
  check((await tab.text('.for-you-message-meta')).includes('backend'), "and their agent's name");
  await tab.fill('.for-you-message textarea', REPLY);
  await tab.shot('mesh-for-you-reply');
  await tab.click('button.btn-primary', 'Send reply', 800);
  const back = await until(async () => (await yeyo.api.get(`/projects/${pid}/sharing/messages`)).body?.messages?.find((m) => m.direction === 'out' && m.text === REPLY) ?? null, 'the reply in the log', 30_000);
  check(back.to.person === ruben.person && back.by.chat === null, 'the reply goes to Rubén the person, from no chat');
  await tab.waitFor(`return ![...document.querySelectorAll('.for-you-row')].some((r) => r.innerText.includes(${JSON.stringify(TO_PERSON)}))`, { label: 'the answered message leaves For you', timeout: 30_000 });

  // ---------- 5b. whose chats an agent may address ----------
  const presence = await until(async () => {
    const view = (await yeyo.api.get(`/chats/${chat.id}/mesh/presence`)).body;
    return view?.members?.find((m) => m.person === her.person)?.chats?.some((c) => c.chat === herChat.id) ? view : null;
  }, "Ana's open chat in Yeyo's presence", 60_000);
  const anaChats = presence.members.find((m) => m.person === her.person).chats;
  check(anaChats.find((c) => c.chat === herChat.id)?.title.includes('Merge the schema'), `her chat is listed with its title (${JSON.stringify(anaChats)})`);
  check(presence.members.find((m) => m.self)?.chats.some((c) => c.chat === chat.id), "Yeyo's own chat is listed for him");
};
