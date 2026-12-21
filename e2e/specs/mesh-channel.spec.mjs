// The channel of a shared project (docs/mesh-channel.md), over two Claudios that are two persons
// sharing a project through the fake mesh daemon (docs/mesh-fake-daemon.md), and Rubén, a third person
// no Claudio runs for.
//
// 1. Ana posts; Yeyo's Canal tab counts it as unread, and opening the tab shows it under "New messages".
// 2. Yeyo replies in its thread from the side panel, the post says "1 reply", and Ana gets the bell for a
//    reply in a thread of hers; Yeyo reacts and the reaction reaches Ana's read.
// 3. An agent's post through `mesh_post` is signed "Ana's agent" with no person's rail, and the
//    People / Agents filter splits the stream.
// 4. A claim of Rubén's is one line of the stream, a system event nobody wrote.
// 5. On a phone a thread is the whole screen, with its way back.
// 6. A viewer reads and cannot write: the box says why, and the route refuses.
import { addPhantom, confirmSignatures, createPerson, invite, join as joinProject, meshPeerEnv, meshProjectOf, meshStore, phantom, repoPair, shareProject, until } from './mesh-shared.mjs';

const store = meshStore();
export const peers = ['yeyo', 'ana'];
export const peerEnv = { yeyo: meshPeerEnv(store), ana: meshPeerEnv(store) };
export const timeout = 360_000;

const POST = 'The schema is merged, can someone review it?';
const REPLY = 'I will review it after lunch.';
const AGENT = 'Migration finished on the staging copy.';
const LATE = 'One more thing for the thread.';

/** Runs `body` on the message whose text holds `text` (`el` is the message), answering its value */
const onMessage = (text, body) => `
  const el = [...document.querySelectorAll('[data-testid=channel-message]')].find((m) => m.innerText.includes(${JSON.stringify(text)}));
  if (!el) return null;
  ${body}`;

const messageText = (page, text) => page.eval(onMessage(text, `return el.innerText.replace(/\\s+/g, ' ').trim()`));

/** The action bar's button of a message is there for keyboards and focus, so a click goes straight to it */
const press = (page, text, label) => page.waitFor(onMessage(text, `const b = el.querySelector('[aria-label=${JSON.stringify(label)}]'); if (!b) return false; b.click(); return true`), { label: `"${label}" on the message` });

export default async ({ check, peers: { yeyo, ana } }) => {
  const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
  const her = await createPerson(ana, 'Ana', 'PC-Ana');
  const projects = await repoPair(store, { yeyo, ana }, 'claudio');
  const pid = projects.yeyo.id;
  const hers = projects.ana.id;
  await shareProject(yeyo, pid);
  await joinProject(ana, await invite(yeyo, pid, her.person, 'Ana'));
  const meshProject = await meshProjectOf(yeyo, pid);
  const ruben = phantom(store, 'Rubén', 'PC-Rubén');
  await addPhantom(yeyo, pid, ruben);
  const herChat = (await ana.api.post('/chats', { prompt: 'Merge the schema', cwd: projects.ana.path })).body;
  check(herChat?.id, `Ana's chat started (${JSON.stringify(herChat)})`);

  // The first look at a channel marks nothing as new: both read it before anyone writes
  await until(async () => (await yeyo.api.get(`/projects/${pid}/sharing/channel`)).status === 200, "Yeyo's first read of the channel", 30_000);
  await until(async () => (await ana.api.get(`/projects/${hers}/sharing/channel`)).status === 200, "Ana's first read of the channel", 30_000);

  // ---------- 1. a post, unread, and the tab ----------
  // A tab each: a peer's `page` is the run's one tab, and the two of them look at the same time
  const his = await yeyo.openTab();
  const herPage = await ana.openTab();
  // Only a tab in view marks what it shows as seen, and the browser has just one in front
  await his.emulateFocus();
  await herPage.emulateFocus();
  await his.viewport(1440, 900);
  await his.goto(`/?project=${pid}`, 1500);
  await herPage.viewport(1440, 900);
  await herPage.goto(`/?project=${hers}`, 1500);
  const posted = await ana.api.post(`/projects/${hers}/sharing/channel`, { text: POST });
  check(posted.status === 201 || posted.status === 200, `Ana writes to the channel (${posted.status} ${JSON.stringify(posted.body)})`);
  const root = posted.body.op;
  await his.waitFor(`return document.querySelector('.count-idle[aria-label*="unread"]')?.innerText.trim() === '1'`, { label: 'the Canal tab counts one unread post', timeout: 30_000 });
  await his.goto(`/?project=${pid}&view=channel`, 1000);
  await his.waitFor(`return !!document.querySelector('[data-testid=channel-message]')`, { label: 'the stream', timeout: 30_000 });
  check((await messageText(his, POST))?.includes('Ana'), "the post is signed with Ana's own name");
  check(await his.eval(`return !!document.querySelector('[data-testid=channel-new]')`), 'the "New messages" marker stands over what Yeyo has not read');
  await his.waitFor(`return !document.querySelector('.count-idle[aria-label*="unread"]')`, { label: 'the count goes once the post is on screen', timeout: 30_000 }).catch(async (error) => {
    throw new Error(`${error.message}\n${JSON.stringify({ visibility: await his.eval('return document.visibilityState'), channel: (await yeyo.api.get(`/projects/${pid}/sharing/channel`)).body })}`);
  });
  await his.shot('mesh-channel-stream');

  // ---------- 2. a reply in the thread, the bell, a reaction ----------
  await press(his, POST, 'Reply in thread');
  await his.waitFor(`return !!document.querySelector('[data-testid=channel-thread] [data-testid=channel-reply-input]')`, { label: 'the thread panel with its box' });
  check((await his.eval(`return location.search`)).includes(`thread=${root}`), 'the address carries the open thread');
  await his.fill('[data-testid=channel-reply-input]', REPLY);
  await his.click('[data-testid=channel-reply-send]', undefined, 300);
  await until(async () => (await yeyo.api.get(`/projects/${pid}/sharing/channel/${root}`)).body?.replies?.some((r) => r.text === REPLY) ?? false, "the reply in Yeyo's thread", 30_000);
  await until(async () => (await ana.api.get(`/projects/${hers}/sharing/channel/${root}`)).body?.replies?.some((r) => r.text === REPLY) ?? false, "the reply on Ana's device", 30_000);
  // A reply goes to the bell without a toast (only a mention breaks in), so the panel is where it is read
  await herPage.waitFor(`return (document.querySelector('.bell')?.getAttribute('aria-label') ?? '').includes('unread')`, { label: 'the bell counts the reply', timeout: 30_000 });
  await herPage.click('.bell', undefined, 300);
  await herPage.waitFor(`return document.querySelector('.notif-panel')?.innerText.includes('Yeyo replied in a thread of yours') ?? false`, { label: 'the bell tells Ana of the reply' });
  await herPage.key('Escape');
  await his.shot('mesh-channel-thread');
  // Ana's post was in no thread of his, and the reply is his own
  check(!(await his.eval(`return (document.querySelector('.bell')?.getAttribute('aria-label') ?? '').includes('unread')`)), 'neither her post nor his own reply rings his bell');

  await press(his, POST, 'Add a reaction');
  await his.click('.ch-quick', '👍', 400);
  const withReaction = await until(async () => (await ana.api.get(`/projects/${hers}/sharing/channel/${root}`)).body?.root?.reactions?.find((r) => r.emoji === '👍') ?? null, "Yeyo's reaction on Ana's device", 30_000);
  check(withReaction.count === 1 && withReaction.people[0]?.person === me.person, `one reaction, by Yeyo (${JSON.stringify(withReaction)})`);
  await his.waitFor(`return !!document.querySelector('[data-testid=channel-stream] .ch-react.mine')`, { label: 'his own reaction is drawn as his' });
  await his.eval(`document.querySelector('[data-testid=channel-thread] [aria-label="Close the thread"]')?.click()`);
  await his.waitFor(`return !document.querySelector('[data-testid=channel-thread]')`, { label: 'the panel closes' });
  await his.waitFor(`return document.querySelector('[data-testid=channel-thread-link]')?.innerText.includes('1 reply') ?? false`, { label: 'the post says it has one reply' });

  // ---------- 3. an agent's post, and the filter ----------
  const agentPost = await ana.api.post(`/chats/${herChat.id}/mesh/posts`, { text: AGENT });
  check(agentPost.status === 201 || agentPost.status === 200, `Ana's agent posts with mesh_post (${agentPost.status} ${JSON.stringify(agentPost.body)})`);
  await his.waitFor(onMessage(AGENT, 'return true'), { label: "the agent's post", timeout: 30_000 });
  const agentLine = await messageText(his, AGENT);
  check(agentLine.includes("Ana's agent"), `the agent's post is signed "Ana's agent" (${agentLine})`);
  check(await his.eval(onMessage(AGENT, `return el.classList.contains('agent') && getComputedStyle(el).borderLeftWidth === '0px'`)), 'it has no rail: the agent is not a person');
  await his.shot('mesh-channel-agent');
  await his.click('[role=radio]', 'Agents', 400);
  await his.waitFor(onMessage(AGENT, 'return true'), { label: 'the agent post under Agents' });
  check(!(await his.eval(onMessage(POST, 'return true'))), 'a person\'s post is not shown under Agents');
  await his.click('[role=radio]', 'People', 400);
  await his.waitFor(onMessage(POST, 'return true'), { label: "Ana's post under People" });
  check(!(await his.eval(onMessage(AGENT, 'return true'))), "an agent's post is not shown under People");
  await his.click('[role=radio]', 'All', 400);

  // ---------- 4. a system event ----------
  const item = (await yeyo.api.post(`/projects/${pid}/work-items`, { title: 'Review the date parser', status: 'in_progress' })).body;
  const shared = await until(async () => (await yeyo.api.get(`/work-items/${item.id}`)).body?.sharedId ?? null, 'the item on the shared log', 30_000);
  ruben.claim(meshProject, shared);
  await his.waitFor(`return [...document.querySelectorAll('[data-testid=channel-event][data-kind=claim]')].some((e) => e.innerText.includes('Rubén'))`, { label: "Rubén's claim as a line of the stream", timeout: 30_000 });
  check(await his.eval(`return !document.querySelector('[data-testid=channel-event] [data-testid=channel-thread-link]')`), 'an event is not repliable');
  await his.shot('mesh-channel-event');

  // ---------- 5. a phone: the thread is the whole screen ----------
  await his.viewport(390, 844);
  await his.goto(`/?project=${pid}&view=channel&thread=${root}`, 1000);
  await his.waitFor(`return !!document.querySelector('[data-testid=channel-thread].ch-thread-screen')`, { label: 'the thread as a screen of its own', timeout: 30_000 });
  // The page keeps its side padding, as every phone screen does; the stream is not behind it
  const fills = await his.eval(`const r = document.querySelector('[data-testid=channel-thread]').getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(window.innerWidth - r.right), stream: !!document.querySelector('[data-testid=channel-stream]') }`);
  // The right side may also hold the scrollbar
  check(fills.left <= 20 && fills.right <= 36 && !fills.stream, `the thread is the whole screen of the phone (${JSON.stringify(fills)})`);
  check((await his.text('[data-testid=channel-thread]')).includes(REPLY), 'and holds the reply');
  await his.fill('[data-testid=channel-reply-input]', LATE);
  await his.click('[data-testid=channel-reply-send]', undefined, 300);
  await until(async () => (await ana.api.get(`/projects/${hers}/sharing/channel/${root}`)).body?.replies?.some((r) => r.text === LATE) ?? false, 'a reply written from the phone', 30_000);
  await his.shot('mesh-channel-phone-thread');
  await his.click('[data-testid=channel-thread] .phone-head-back', undefined, 400);
  await his.waitFor(`return !document.querySelector('[data-testid=channel-thread]') && !!document.querySelector('[data-testid=channel-stream]')`, { label: 'the back arrow returns to the stream' });
  await his.viewport(1440, 900);

  // ---------- 6. a viewer reads, and cannot write ----------
  const changed = await confirmSignatures(yeyo, () => yeyo.api.request('PATCH', `/projects/${pid}/sharing/members/${her.person}`, { role: 'viewer' }));
  check(changed.status < 300, `Yeyo makes Ana a viewer (${changed.status} ${JSON.stringify(changed.body)})`);
  await herPage.goto(`/?project=${hers}&view=channel`, 1000);
  await herPage.waitFor(`return !!document.querySelector('[data-testid=channel-readonly]')`, { label: 'the line that says why there is no box', timeout: 60_000 });
  check(await herPage.eval(`return !document.querySelector('[data-testid=channel-input]')`), 'a viewer has no box to write in');
  check((await herPage.text('[data-testid=channel-readonly]')).includes('Reader') || (await herPage.text('[data-testid=channel-readonly]')).includes('read'), 'and the line says she may read');
  check(await herPage.eval(onMessage(POST, 'return true')), 'she still reads the channel');
  const refused = await until(async () => {
    const r = await ana.api.post(`/projects/${hers}/sharing/channel`, { text: 'Can I still write?' });
    return r.status >= 400 ? r : null;
  }, 'the daemon refusing a viewer', 30_000);
  check(refused.status >= 400, `a viewer's post is refused (${refused.status})`);
  await herPage.shot('mesh-channel-viewer');
};
