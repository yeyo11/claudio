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
//    A mark under People leaves the agents' posts unread, and a post written under Agents shows.
// 5. A reply is said on its thread's link until the thread is opened, and a draft stays in its thread.
// 6. The floating bar covers no text of its message, and every project tab fits a 1280 px window (and
//    the wider ones a laptop has).
// 7. On a phone a thread is the whole screen, and its way back returns to its message and the draft;
//    a finger has a "⋯" on each message.
// 8. A viewer reads and cannot write: the box says why, and the route refuses.
import { addPhantom, confirmSignatures, createPerson, invite, join as joinProject, meshPeerEnv, meshProjectOf, meshStore, phantom, repoPair, shareProject, until } from './mesh-shared.mjs';

const store = meshStore();
export const peers = ['yeyo', 'ana'];
export const peerEnv = { yeyo: meshPeerEnv(store), ana: meshPeerEnv(store) };
export const timeout = 360_000;

const POST = 'The schema is merged, can someone review it?';
const REPLY = 'I will review it after lunch.';
const AGENT = 'Migration finished on the staging copy.';
const LONG = 'The migration, step by step.';
const LATE = 'One more thing for the thread.';
const HIDDEN = 'Backfill of the old rows is done.';
const PERSON = 'Thanks, reading it now.';
const FOLDED = 'And it is short.';
const MINE = 'Written under the Agents filter.';
const NEWS = 'Look at the second migration too.';
const DRAFT = 'A draft I have not sent';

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
  const foot = await his.eval(`const main = document.querySelector('#main').getBoundingClientRect(); const box = document.querySelector('.ch-foot').getBoundingClientRect(); return Math.round(main.bottom - box.bottom)`);
  check(foot >= 0 && foot <= 40, `with one message the box is at the bottom of the screen (${foot} px above it)`);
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
  // The notification leads to the reply itself, in its thread
  await herPage.click('.notif-panel .notif-item', 'Yeyo replied in a thread of yours', 500);
  await herPage.waitFor(`return [...document.querySelectorAll('[data-testid=channel-thread] [data-testid=channel-message]')].some((m) => m.innerText.includes(${JSON.stringify(REPLY)}))`, { label: 'the reply the bell leads to', timeout: 30_000 });
  const address = await herPage.eval(`return location.search`);
  check(address.includes(`thread=${root}`) && !address.includes('post='), `the address keeps the thread only (${address})`);
  await herPage.goto(`/?project=${hers}`, 500);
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

  // Seen is one place in the log: what People shows must not mark the agent's post it hides
  const unreadOf = async () => (await yeyo.api.get(`/projects/${pid}/sharing/channel`)).body?.unread;
  await until(async () => (await unreadOf()) === 0, 'nothing unread before the filters', 30_000);
  await his.click('[role=radio]', 'People', 400);
  await ana.api.post(`/chats/${herChat.id}/mesh/posts`, { text: HIDDEN });
  await ana.api.post(`/projects/${hers}/sharing/channel`, { text: PERSON });
  await ana.api.post(`/projects/${hers}/sharing/channel`, { text: FOLDED });
  await his.waitFor(onMessage(FOLDED, 'return true'), { label: "Ana's posts under People", timeout: 30_000 });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  check((await unreadOf()) === 3, `a filter marks nothing as seen (${await unreadOf()} unread)`);
  await his.click('[role=radio]', 'Agents', 400);
  await his.fill('[data-testid=channel-input]', MINE);
  await his.click('[data-testid=channel-send]', undefined, 300);
  await his.waitFor(onMessage(MINE, 'return true'), { label: 'his post, back under All', timeout: 30_000 });
  check(await his.eval(`return document.querySelector('[role=radio][aria-checked=true]')?.innerText.trim() === 'All'`), 'posting under Agents goes back to All');
  check((await his.eval(`return document.querySelector('[data-testid=channel-input]').value`)) === '', 'and the box is empty again');
  await until(async () => (await unreadOf()) === 0, 'All marks what it shows', 30_000);

  // A thread longer than its panel opens at the reply that is new, clear of the box, and says which it is
  const long = (await ana.api.post(`/projects/${hers}/sharing/channel`, { text: LONG })).body.op;
  for (let n = 1; n <= 24; n++) await ana.api.post(`/projects/${hers}/sharing/channel`, { text: `Step ${n} is done.`, replyTo: long });
  const openLong = onMessage(LONG, `const link = el.querySelector('[data-testid=channel-thread-link]'); if (!link || !link.innerText.includes('new')) return false; link.click(); return true`);
  await his.waitFor(onMessage(LONG, `return el.querySelector('[data-testid=channel-thread-link]')?.innerText.includes('24 replies') ?? false`), { label: 'the long thread', timeout: 30_000 });
  await his.eval(onMessage(LONG, `el.querySelector('[data-testid=channel-thread-link]').click()`));
  await his.waitFor(`return document.querySelector('[data-testid=channel-thread]')?.innerText.includes('Step 24 is done.') ?? false`, { label: 'its replies' });
  await until(async () => (await unreadOf()) === 0, 'the long thread read', 30_000);
  await his.eval(`document.querySelector('[data-testid=channel-thread] [aria-label="Close the thread"]')?.click()`);
  await ana.api.post(`/projects/${hers}/sharing/channel`, { text: 'Step 25 is done.', replyTo: long });
  await his.waitFor(openLong, { label: 'its new reply on the link', timeout: 30_000 });
  await his.waitFor(`const reply = [...document.querySelectorAll('[data-testid=channel-thread] [data-testid=channel-message]')].at(-1)?.getBoundingClientRect(); const box = document.querySelector('[data-testid=channel-thread] .ch-panel-foot')?.getBoundingClientRect(); return !!document.querySelector('[data-testid=channel-thread-new]') && reply.top > 0 && reply.bottom <= box.top`, { label: 'the thread at its new reply, above the box' });
  await his.shot('mesh-channel-long-thread');
  await his.eval(`document.querySelector('[data-testid=channel-thread] [aria-label="Close the thread"]')?.click()`);

  // ---------- 4. a system event ----------
  const item = (await yeyo.api.post(`/projects/${pid}/work-items`, { title: 'Review the date parser', status: 'in_progress' })).body;
  const shared = await until(async () => (await yeyo.api.get(`/work-items/${item.id}`)).body?.sharedId ?? null, 'the item on the shared log', 30_000);
  ruben.claim(meshProject, shared);
  await his.waitFor(`return [...document.querySelectorAll('[data-testid=channel-event][data-kind=claim]')].some((e) => e.innerText.includes('Rubén'))`, { label: "Rubén's claim as a line of the stream", timeout: 30_000 });
  check(await his.eval(`return !document.querySelector('[data-testid=channel-event] [data-testid=channel-thread-link]')`), 'an event is not repliable');
  await his.shot('mesh-channel-event');

  // ---------- 5. an unread reply, and a draft per thread ----------
  await ana.api.post(`/projects/${hers}/sharing/channel`, { text: NEWS, replyTo: root });
  await his.waitFor(onMessage(POST, `return el.querySelector('[data-testid=channel-thread-link]')?.innerText.includes('1 new') ?? false`), { label: "the link says a reply is new", timeout: 30_000 });
  await his.shot('mesh-channel-new-reply');
  await his.eval(onMessage(POST, `el.querySelector('[data-testid=channel-thread-link]').click()`));
  await his.waitFor(`return document.querySelector('[data-testid=channel-thread]')?.innerText.includes(${JSON.stringify(NEWS)}) ?? false`, { label: 'the thread with the new reply' });
  await his.waitFor(onMessage(POST, `return !el.querySelector('[data-testid=channel-thread-link]').innerText.includes('new')`), { label: 'opened, it is no longer new', timeout: 30_000 });
  await his.fill('[data-testid=channel-reply-input]', DRAFT);
  await press(his, PERSON, 'Reply in thread');
  await his.waitFor(`return document.querySelector('[data-testid=channel-thread]')?.innerText.includes(${JSON.stringify(PERSON)}) ?? false`, { label: "the other post's thread" });
  await his.waitFor(`return document.querySelector('[data-testid=channel-reply-input]')?.value === ''`, { label: "its own box, without the other thread's draft" });
  await his.eval(onMessage(POST, `el.querySelector('[data-testid=channel-thread-link]').click()`));
  await his.waitFor(`return document.querySelector('[data-testid=channel-reply-input]')?.value === ${JSON.stringify(DRAFT)}`, { label: 'the draft where it was written' });

  // ---------- 6. the floating bar, the tabs at 1280 px, the light theme ----------
  /** The bar shown by focus, against the message's text and its neighbours': own words uncovered, no gap to cross */
  const bar = (page, text) => page.eval(onMessage(text, `
    el.scrollIntoView({ block: 'center' });
    el.querySelector('.ch-actions button').focus();
    const words = document.createRange(); words.selectNodeContents(el.querySelector('.ch-text'));
    const b = el.querySelector('.ch-actions').getBoundingClientRect(), w = words.getBoundingClientRect(), row = el.getBoundingClientRect();
    const last = el.querySelector('.ch-actions button:last-child').getBoundingClientRect();
    const hit = document.elementFromPoint(last.left + last.width / 2, last.top + last.height / 2);
    return { height: b.height, covers: Math.round(b.bottom - w.top), gap: Math.round(row.top - b.bottom), hit: !!hit && el.querySelector('.ch-actions').contains(hit) };`));
  for (const text of [POST, PERSON, FOLDED]) {
    const b = await bar(his, text);
    check(b.covers <= 2 && b.gap <= 0 && b.hit, `the bar covers no text of "${text}", touches it and takes its own clicks (${JSON.stringify(b)})`);
  }
  await his.shot('mesh-channel-bar-folded');
  const inPanel = await his.eval(`
    const el = document.querySelector('[data-testid=channel-thread] [data-testid=channel-message]');
    el.querySelector('.ch-actions button').focus();
    const b = el.querySelector('.ch-actions').getBoundingClientRect(), p = document.querySelector('.ch-panel-body').getBoundingClientRect(), t = el.querySelector('.ch-text').getBoundingClientRect();
    return { cut: Math.round(p.top - b.top), covers: Math.round(b.bottom - t.top) }`);
  check(inPanel.cut <= 0 && inPanel.covers <= 2, `the first message of a thread shows its bar whole (${JSON.stringify(inPanel)})`);
  await his.eval(`localStorage.setItem('claudio-language', 'es'); localStorage.setItem('claudio-theme', 'light'); return true`);
  for (const [width, height] of [[1600, 900], [1536, 864], [1440, 900], [1280, 800]]) {
    await his.viewport(width, height);
    await his.goto(`/?project=${pid}&view=channel`, 1000);
    await his.waitFor(onMessage(POST, 'return true'), { label: `the stream in Spanish, light, at ${width} px`, timeout: 30_000 });
    // The box sticks over the end of the stream: opened there, the last line is above it. Waited
    // for, not read once: the box's height is measured by an observer after the first paint and the
    // stream re-places its end when it lands, which on a loaded runner came after the message did
    const lastLine = `return Math.round(document.querySelector('.ch-foot').getBoundingClientRect().top - document.querySelector('.ch-stream > :nth-last-child(2)').getBoundingClientRect().bottom)`;
    const settled = await his.waitFor(`const gap = (() => { ${lastLine} })(); return gap >= 0 ? { gap } : null`, { label: `the last line of the stream above the box at ${width} px`, timeout: 5_000 }).catch(() => null);
    const last = settled ? settled.gap : await his.eval(lastLine);
    check(last >= 0, `the last line of the stream is not under the box (${last} px)`);
    await his.shot(`mesh-channel-${width}-light-es`);
    // Every tab that carries a figure (Resumen, Personas and Ajustes never do) with two digits
    const strip = await his.eval(`
      const tabs = document.querySelector('.project-tabs .tabs');
      for (const tab of tabs.querySelectorAll('.tab')) {
        if (/(summary|people|settings)$/.test(tab.id)) continue;
        const count = tab.querySelector('.count') ?? tab.appendChild(Object.assign(document.createElement('span'), { className: 'count' }));
        count.textContent = '12';
      }
      // The shot below shows the strip, which a long stream scrolls out of a 1280 px window
      tabs.scrollIntoView({ block: 'nearest' });
      return { tabs: tabs.querySelectorAll('.tab').length, needs: tabs.scrollWidth, ends: Math.round(tabs.lastElementChild.getBoundingClientRect().right - tabs.getBoundingClientRect().left), has: tabs.clientWidth }`);
    console.log(`project tabs at ${width} px`, JSON.stringify(strip));
    check(strip.needs <= strip.has, `every tab fits at ${width} px in Spanish with every count (${JSON.stringify(strip)})`);
    await his.shot(`mesh-channel-${width}-tabs`);
  }
  await his.eval(`localStorage.removeItem('claudio-language'); localStorage.setItem('claudio-theme', 'dark'); return true`);

  // ---------- 7. a phone: the thread is the whole screen ----------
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

  // A stream longer than the screen: the way back is to the message left, not to the end, with the draft
  for (let n = 1; n <= 14; n += 1) await yeyo.api.post(`/projects/${pid}/sharing/channel`, { text: `Note ${n} of a long day.` });
  await his.waitFor(onMessage('Note 14 of', 'return true'), { label: 'a long stream', timeout: 30_000 });
  await his.fill('[data-testid=channel-input]', DRAFT);
  await his.shot('mesh-channel-phone-stream');
  await his.eval(onMessage(POST, `el.querySelector('[data-testid=channel-thread-link]').click()`));
  await his.waitFor(`return !!document.querySelector('.ch-thread-screen [data-testid=channel-message]')`, { label: 'the thread, from the stream' });
  await his.click('[data-testid=channel-thread] .phone-head-back', undefined, 600);
  const back = await his.eval(onMessage(POST, `const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: window.innerHeight, focus: el.contains(document.activeElement), draft: document.querySelector('[data-testid=channel-input]').value }`));
  check(back && back.top >= 0 && back.bottom <= back.height && back.focus, `back from the thread, its message is in view with the focus (${JSON.stringify(back)})`);
  check(back.draft === DRAFT, 'and the draft of the channel is still in its box');

  // A finger: every message's "⋯" opens the sheet a long press opens, its emoji at 44 px
  await his.emulateTouch(true);
  await his.goto(`/?project=${pid}&view=channel`, 1000);
  await his.waitFor(`return !!document.querySelector('[data-testid=channel-message] .ch-more')`, { label: 'the "⋯" of a message', timeout: 30_000 });
  await his.waitFor(`return getComputedStyle(document.querySelector('.tab-panel')).opacity === '1'`, { label: 'the tab faded in' });
  await his.shot('mesh-channel-phone-touch');
  await his.click('.ch-more', undefined, 600);
  await his.click('.ch-sheet-picker [aria-label="More reactions"]', undefined, 300);
  const smallest = await his.eval(`return Math.min(...[...document.querySelectorAll('.ch-sheet-picker .ch-quick')].map((b) => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height)))`);
  check(smallest >= 43.5, `the sheet's emoji keep a finger's size (${smallest})`);
  await his.shot('mesh-channel-phone-sheet');
  await his.key('Escape');
  await his.emulateTouch(false);
  await his.viewport(1440, 900);

  // ---------- 8. a viewer reads, and cannot write ----------
  const changed = await confirmSignatures(yeyo, () => yeyo.api.request('PATCH', `/projects/${pid}/sharing/members/${her.person}`, { role: 'viewer' }));
  check(changed.status < 300, `Yeyo makes Ana a viewer (${changed.status} ${JSON.stringify(changed.body)})`);
  await herPage.goto(`/?project=${hers}&view=channel`, 1000);
  await herPage.waitFor(`return !!document.querySelector('[data-testid=channel-readonly]')`, { label: 'the line that says why there is no box', timeout: 60_000 });
  check(await herPage.eval(`return !document.querySelector('[data-testid=channel-input]')`), 'a viewer has no box to write in');
  check((await herPage.text('[data-testid=channel-readonly]')).includes('your role in this project is Viewer'), 'and the line names her role as the People tab does');
  check(await herPage.eval(onMessage(POST, 'return true')), 'she still reads the channel');
  const refused = await until(async () => {
    const r = await ana.api.post(`/projects/${hers}/sharing/channel`, { text: 'Can I still write?' });
    return r.status >= 400 ? r : null;
  }, 'the daemon refusing a viewer', 30_000);
  check(refused.status >= 400, `a viewer's post is refused (${refused.status})`);
  await herPage.shot('mesh-channel-viewer');
};
