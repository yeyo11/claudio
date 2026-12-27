// My devices, the private space between one person's own devices (docs/my-devices-channel.md), the
// whole path: three Claudios on the fake mesh daemon (docs/mesh-fake-daemon.md#my-devices). PC-Yeyo and
// PC-Rati are two devices of Yeyo; PC-Ana is Ana's, who shares the repository's project with Yeyo and has
// a second device of her own, so her space exists too.
//
// 1. Yeyo writes in the tab on PC-Yeyo: PC-Rati's tab shows the post, "on PC-Yeyo", under "Only your
//    devices see this", and its strip lists PC-Yeyo taking part.
// 2. Ana's space of the same repository has none of it, and nothing on her device holds its text, nor
//    does the shared project's log.
// 3. An agent's `own_post` on PC-Yeyo reaches PC-Rati signed as the agent on PC-Yeyo.
// 4. With no setting changed, a message from Yeyo's chat to his chat on PC-Rati (`own_send`, addressed by
//    the presence PC-Rati gave) wakes that chat: a turn starts there with the message.
// 5. "Publish to the project channel" asks first, in a dialog that names every member of the project and
//    quotes the post: Cancel sends nothing; Publish posts the text to the shared project, where Ana reads it.
// 6. The settings card on You: every limit is off, the waking is on, and the copy states the rule.
// 7. The tab on a phone: no sideways scroll, and a finger's "⋯" opens a sheet, with no Publish in a
//    project that is not shared; a thread opened from the sheet and closed comes back to its post.
// 8. A thread closed with Escape or its button gives focus back to its post's row.
// 9. The tab, its thread panel, the Publish dialog and the settings card in English and Spanish, dark and
//    light, 1280 and 390 px: axe at full contrast, no sideways scroll, and the Spanish words.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { mineHolds } from '../../packages/core/test/fixtures/fake-mesh-mine.mjs';
import { createPerson, invite, join as joinProject, meshPeerEnv, meshStore, ownPhantomDevice, repoPair, shareProject, until } from './mesh-shared.mjs';

const store = meshStore();
export const peers = ['yeyo', 'rati', 'ana'];
export const peerEnv = { yeyo: meshPeerEnv(store, { person: 'yeyo' }), rati: meshPeerEnv(store, { person: 'yeyo' }), ana: meshPeerEnv(store) };
export const timeout = 360_000;

const POST = 'Parser refactor: I take the lexer, leave it to me today.';
const AGENT = 'The lexer tests pass on this branch.';
const MESSAGE = 'Rebase on the lexer branch before you push the tests.';
/** A remote with a host: a scope is the repository's share key, and a local path names none */
const UPSTREAM = 'https://git.example.test/yeyo/claudio.git';

/** Runs `body` on the post whose text holds `text` (`el` is the post), answering its value */
const onPost = (text, body) => `
  const el = [...document.querySelectorAll('[data-testid=my-devices-post]')].find((m) => m.innerText.includes(${JSON.stringify(text)}));
  if (!el) return null;
  ${body}`;

/** Whether any file under `dir` holds `text`, the database's included */
function holds(dir, text) {
  const needle = Buffer.from(text);
  const walk = (at) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      const st = statSync(path, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory() ? walk(path) : st.isFile() && readFileSync(path).includes(needle)) return true;
    }
    return false;
  };
  return walk(dir);
}

const LOOKS = [
  ['en', 'dark', 1280],
  ['es', 'light', 1280],
  ['en', 'light', 390],
  ['es', 'dark', 390],
];

// localStorage belongs to the app's origin: a peer's tab starts on about:blank, so open the app first
const look = async (page, language, theme) => {
  if (await page.eval(`return location.protocol === 'about:'`)) await page.goto('/', 600);
  return page.eval(
    `${language === 'es' ? "localStorage.setItem('claudio-language', 'es')" : "localStorage.removeItem('claudio-language')"}; localStorage.setItem('claudio-theme', ${JSON.stringify(theme)}); return true`,
  );
};

// Each peer's browser also holds its first page, and this tab falls behind it again as it goes: a
// tab behind gets frames only now and then, so its screenshot took seconds and, on a phone's width,
// never came. Brought to the front right before, it comes at once
async function shot(page, name) {
  await page.bringToFront();
  await page.shot(name);
}

async function scan(page, check, label) {
  await page.reduceMotion(true);
  const violations = await page.axe();
  check(violations.length === 0, `axe on ${label}: ${JSON.stringify(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })))}`);
  await page.reduceMotion(false);
}

/** Marks the post's control named `label` (in the hover bar or its "⋯") as `data-e2e=<mark>`, for a real click */
const markOnPost = (text, label, mark) =>
  onPost(text, `const b = el.querySelector('[aria-label="' + ${JSON.stringify(label)} + '"]'); if (!b) return false; document.querySelectorAll('[data-e2e=${mark}]').forEach((n) => n.removeAttribute('data-e2e')); b.setAttribute('data-e2e', '${mark}'); return true`);

/** Whether focus is inside the row of the post whose text holds `text` */
const focusOnPost = (text) => onPost(text, 'return el.contains(document.activeElement) && document.activeElement !== document.body');

const cliLog = (file) => {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

export default async ({ check, peers: { yeyo, rati, ana } }) => {
  const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
  const meToo = await createPerson(rati, 'Yeyo', 'PC-Rati');
  check(me.person === meToo.person && me.device !== meToo.device, 'PC-Yeyo and PC-Rati are two devices of one person');
  const her = await createPerson(ana, 'Ana', 'PC-Ana');
  const projects = await repoPair(store, { yeyo, rati, ana }, 'claudio');
  const pid = projects.yeyo.id;
  const ratiPid = projects.rati.id;
  const hers = projects.ana.id;
  for (const project of Object.values(projects)) execFileSync('git', ['remote', 'add', 'upstream', UPSTREAM], { cwd: project.path, stdio: 'pipe' });
  await shareProject(yeyo, pid);
  await joinProject(ana, await invite(yeyo, pid, her.person, 'Ana'));
  ownPhantomDevice(store, { person: her.person, personName: 'Ana' }, 'Portátil de Ana');

  // The space appears once each device knows another of its person's
  for (const [peer, project] of [
    [yeyo, pid],
    [rati, ratiPid],
    [ana, hers],
  ]) {
    await until(async () => {
      const res = await peer.api.get(`/projects/${project}/my-devices`);
      if (res.status === 200) return true;
      throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
    }, `the space of the repository on ${peer.name}`, 30_000);
  }

  // A chat on each of Yeyo's devices, in the repository; PC-Rati's ends its first turn and waits
  const chatA = (await yeyo.api.post('/chats', { prompt: 'Refactor the parser', cwd: projects.yeyo.path })).body;
  check(chatA?.id, `a chat on PC-Yeyo (${JSON.stringify(chatA)})`);
  const chatB = (await rati.api.post('/chats', { prompt: 'Write the parser tests', cwd: projects.rati.path })).body;
  check(chatB?.id, `a chat on PC-Rati (${JSON.stringify(chatB)})`);
  await until(() => cliLog(rati.fakeCli.log).some((l) => l.event === 'result'), "the first turn of PC-Rati's chat ended", 60_000);

  // ---------- 1. the person's post, on the other device ----------
  const his = await yeyo.openTab();
  const other = await rati.openTab();
  await his.emulateFocus();
  await his.viewport(1440, 900);
  await his.goto(`/?project=${pid}&view=my-devices`, 1500);
  await his.waitFor(`return document.querySelector('[data-testid=my-devices-private]')?.innerText.includes('Only your devices see this') ?? false`, { label: 'the tab says who sees it', timeout: 30_000 });
  await his.fill('[data-testid=my-devices-input]', POST);
  await his.click('[data-testid=my-devices-send]', undefined, 600);
  await his.waitFor(onPost(POST, 'return true'), { label: 'the post in the stream it was written in', timeout: 30_000 });
  await until(async () => (await rati.api.get(`/projects/${ratiPid}/my-devices`)).body?.threads?.some((t) => t.post.text === POST), 'the post on PC-Rati', 30_000);
  await other.viewport(1440, 900);
  await other.goto(`/?project=${ratiPid}&view=my-devices`, 1500);
  await other.waitFor(onPost(POST, 'return true'), { label: "Yeyo's post on PC-Rati's tab", timeout: 30_000 });
  const head = await other.eval(onPost(POST, `return el.querySelector('.ch-head')?.innerText.replace(/\\s+/g, ' ') ?? ''`));
  check(head.includes('on PC-Yeyo'), `the post says the device it was written on (${head})`);
  check(!(await other.eval(onPost(POST, `return el.classList.contains('agent')`))), "the person's own hand is not drawn as an agent");
  await other.waitFor(`return [...document.querySelectorAll('[data-testid=my-devices-device]')].some((d) => d.innerText.includes('PC-Yeyo') && d.dataset.takesPart === 'yes')`, {
    label: 'the strip lists PC-Yeyo taking part',
    timeout: 30_000,
  });
  await shot(other, 'my-devices-other-device');

  // ---------- 2. nothing of it on the other person's side ----------
  const herPage = (await ana.api.get(`/projects/${hers}/my-devices`)).body;
  check(Array.isArray(herPage?.threads) && herPage.threads.length === 0, `Ana's space of the same repository holds no post (${JSON.stringify(herPage?.threads)})`);
  check(herPage.scope !== (await yeyo.api.get(`/projects/${pid}/my-devices`)).body.scope, "and it is another space: her person's, not Yeyo's");
  check(mineHolds(store.dir, POST), "the fake daemon carried the post, in Yeyo's space");
  check(!holds(ana.dirs.dataDir, POST), "no file of Ana's Claudio holds the post's text");
  check(!holds(join(store.dir, 'projects'), POST), "nor does the shared project's log");

  // ---------- 3. an agent's post ----------
  const agentPost = await yeyo.api.post(`/chats/${chatA.id}/my-devices/posts`, { text: AGENT });
  check(agentPost.status === 201 || agentPost.status === 200, `the agent posts with own_post (${agentPost.status} ${JSON.stringify(agentPost.body)})`);
  await other.waitFor(onPost(AGENT, 'return true'), { label: "the agent's post on PC-Rati", timeout: 30_000 });
  const agentHead = await other.eval(onPost(AGENT, `return el.querySelector('.ch-head')?.innerText.replace(/\\s+/g, ' ') ?? ''`));
  check(agentHead.includes('PC-Yeyo') && (await other.eval(onPost(AGENT, `return el.classList.contains('agent')`))), `it is signed as the agent on PC-Yeyo (${agentHead})`);
  check(!holds(ana.dirs.dataDir, AGENT), "and Ana's Claudio holds none of it either");

  // ---------- 4. a message between my chats wakes the other one, with no setting changed ----------
  const wake = (await rati.api.get('/me/my-devices/wake')).body;
  check(wake?.mode === 'wake' && wake.dailyCap === null && wake.minIntervalMs === null, `the waking between my devices is on, with no budget (${JSON.stringify(wake)})`);
  await until(async () => (await yeyo.api.get(`/chats/${chatA.id}/my-devices`)).body?.presence?.devices?.some((d) => d.device === meToo.device && d.chats.some((c) => c.chat === chatB.id)), "PC-Rati's open chat in the presence PC-Yeyo's chat reads", 60_000);
  const turnsBefore = cliLog(rati.fakeCli.log).filter((l) => l.event === 'result').length;
  const sent = await yeyo.api.post(`/chats/${chatA.id}/my-devices/messages`, { toChat: chatB.id, text: MESSAGE });
  check((sent.status === 201 || sent.status === 200) && sent.body?.audience === 'my-devices', `own_send goes through the space (${sent.status} ${JSON.stringify(sent.body)})`);
  await until(() => cliLog(rati.fakeCli.log).some((l) => (l.event === 'stdin' || l.event === 'turn') && typeof l.text === 'string' && l.text.includes(MESSAGE)), "a turn on PC-Rati's chat with the message", 60_000);
  await until(() => cliLog(rati.fakeCli.log).filter((l) => l.event === 'result').length > turnsBefore, 'the woken turn ends', 60_000);

  // ---------- 5. publish a private post to the project channel, asked first ----------
  const openPublish = async () => {
    await his.waitFor(markOnPost(POST, 'More actions', 'post-more'), { label: "the post's menu" });
    await his.realClick('[data-e2e=post-more]', 400);
    await his.click('[role=menuitem]', 'Publish to the project channel', 600);
    await his.waitFor(`return [...document.querySelectorAll('[role=dialog]')].some((d) => d.innerText.includes('Publish to the claudio channel?'))`, { label: 'the Publish dialog' });
  };
  await openPublish();
  const asked = await his.eval(`return [...document.querySelectorAll('[role=dialog]')].find((d) => d.innerText.includes('Publish to the claudio channel?'))?.innerText ?? ''`);
  check(asked.includes('every member of claudio') && asked.includes(POST), `the dialog names the audience and quotes the post (${asked})`);
  await shot(his, 'my-devices-publish-dialog');
  await his.click('[role=dialog] .btn', 'Cancel', 600);
  await his.waitFor(`return ![...document.querySelectorAll('[role=dialog]')].some((d) => d.innerText.includes('Publish to the claudio channel?'))`, { label: 'the dialog closed on Cancel' });
  check(!JSON.stringify((await ana.api.get(`/projects/${hers}/sharing/channel`)).body ?? {}).includes(POST), 'Cancel sent nothing to the channel');
  check(!JSON.stringify((await yeyo.api.get(`/projects/${pid}/sharing/channel`)).body ?? {}).includes(POST), "not even to Yeyo's own copy of it");
  await openPublish();
  await his.click('[role=dialog] .btn-primary', 'Publish', 600);
  const published = await until(async () => {
    const channel = (await ana.api.get(`/projects/${hers}/sharing/channel`)).body;
    return JSON.stringify(channel ?? {}).includes(POST) ? channel : null;
  }, "the published post in Ana's channel", 30_000);
  check(JSON.stringify(published).includes(me.person), 'it is posted as Yeyo');
  await shot(his, 'my-devices-published');

  // ---------- 8. a thread closed gives focus back to its post ----------
  await his.goto(`/?project=${pid}&view=my-devices`, 1500);
  for (const close of ['escape', 'button']) {
    await his.waitFor(markOnPost(AGENT, 'Reply in thread', 'post-reply'), { label: `the agent post's Reply (${close})`, timeout: 30_000 });
    await his.realClick('[data-e2e=post-reply]', 600);
    await his.waitFor(`return !!document.querySelector('[data-testid=my-devices-thread] [aria-label="Close the thread"]')`, { label: `the thread panel (${close})` });
    if (close === 'escape') {
      await his.eval(`document.querySelector('[data-testid=my-devices-thread] [aria-label="Close the thread"]').focus(); return true`);
      await his.press('Escape');
    } else await his.realClick('[data-testid=my-devices-thread] [aria-label="Close the thread"]', 400);
    await his.waitFor(`return !document.querySelector('[data-testid=my-devices-thread]')`, { label: `the panel closed (${close})` });
    await his.waitFor(focusOnPost(AGENT), { label: `focus back on the post's row after ${close}` });
  }

  // ---------- 6. the settings card, every limit off ----------
  await his.goto('/me', 1500);
  await his.waitFor(`return !!document.querySelector('[data-testid=me-my-devices] [data-testid=me-my-devices-claims]')`, { label: 'the My devices card', timeout: 30_000 });
  check((await his.text('[data-testid=me-my-devices-rule]')).includes('Your own agents have no limit unless you turn one on'), 'the card states the rule');
  check(await his.eval(`return document.querySelector('[data-testid=me-my-devices-wake-mode]')?.dataset.on === 'true'`), 'the waking is on by default');
  const rows = ['daily-cap', 'interval', 'max-age', 'max-ops', 'max-scopes', 'posts', 'messages', 'claims'];
  const states = await his.eval(
    `return ${JSON.stringify(rows)}.map((r) => { const row = document.querySelector('[data-testid=me-my-devices-' + r + ']'); return row ? [r, row.dataset.on ?? null, row.querySelector('[role=switch]')?.getAttribute('aria-checked') ?? null] : [r, 'missing', null]; })`,
  );
  check(
    states.every(([, on, checked]) => on === null && checked === 'false'),
    `every limit is shown off (${JSON.stringify(states)})`,
  );
  check(await his.text('[data-testid=me-my-devices-everything]').then((t) => t.startsWith('Keep everything')), 'the history keeps everything');
  const settings = (await yeyo.api.get('/me/my-devices/settings')).body;
  const stored = [...Object.values(settings?.retention ?? { missing: 1 }), ...Object.values(settings?.limits ?? { missing: 1 })];
  check(stored.length > 0 && stored.every((v) => v === null), `and none is stored (${JSON.stringify(settings)})`);
  await shot(his, 'my-devices-settings');

  // ---------- 7. the tab on a phone ----------
  await other.viewport(390, 844);
  await other.emulateTouch(true);
  await other.goto(`/?project=${ratiPid}&view=my-devices`, 1500);
  await other.waitFor(onPost(AGENT, 'return true'), { label: 'the stream on a phone', timeout: 30_000 });
  check(await other.eval(`return document.documentElement.scrollWidth <= innerWidth`), 'no sideways scroll on a phone');
  await other.waitFor(onPost(POST, `return !!el.querySelector('.ch-more')`), { label: 'a "⋯" on the post for a finger' });
  await other.eval(onPost(POST, `el.querySelector('.ch-more').click(); return true`));
  await other.waitFor(`return [...document.querySelectorAll('.ch-sheet-item')].some((b) => b.innerText.includes('Copy text'))`, { label: "the post's sheet" });
  check(!(await other.eval(`return [...document.querySelectorAll('.ch-sheet-item')].some((b) => b.innerText.includes('Publish'))`)), 'no Publish in a project that is not shared');
  await shot(other, 'my-devices-phone-sheet');
  // A thread opened from the sheet replaces the stream; its back arrow comes back to the post, focused
  await other.click('.ch-sheet-item', 'Reply in thread', 600);
  await other.waitFor(`return !!document.querySelector('[data-testid=my-devices-thread]') && !document.querySelector('[data-testid=my-devices-stream]')`, { label: 'the thread in the stream\'s place' });
  await other.tap('[data-testid=my-devices-thread] .phone-head-back', 600);
  await other.waitFor(focusOnPost(POST), { label: 'back on the post, focused, after the phone\'s thread' });
  check(
    await other.eval(onPost(POST, 'const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight')),
    'the stream came back where the post is, not at its top',
  );
  await other.emulateTouch(false);

  // ---------- 9. every look of the tab, its thread, the dialog and the card ----------
  for (const [language, theme, width] of LOOKS) {
    const label = `${language} ${theme} ${width}px`;
    const es = language === 'es';
    await his.viewport(width, 860);
    await look(his, language, theme);
    await his.goto(`/?project=${pid}&view=my-devices`, 1500);
    await his.waitFor(onPost(AGENT, 'return true'), { label: `the tab (${label})`, timeout: 30_000 });
    const privateLine = await his.text('[data-testid=my-devices-private]');
    check(privateLine.includes(es ? 'Solo lo ven tus dispositivos' : 'Only your devices see this'), `${label}: the lock line (${privateLine})`);
    check(await his.eval('return document.documentElement.scrollWidth <= innerWidth'), `${label}: no sideways scroll`);
    await scan(his, check, `the My devices tab (${label})`);
    await shot(his, `my-devices-tab-${language}-${theme}-${width}`);

    // The thread: the side panel on a desktop, the whole screen on a phone
    if (width < 600) {
      await his.emulateTouch(true);
      await his.goto(`/?project=${pid}&view=my-devices`, 1500);
      await his.waitFor(onPost(AGENT, `return !!el.querySelector('.ch-more')`), { label: `the "⋯" (${label})`, timeout: 30_000 });
      await his.eval(onPost(AGENT, `el.querySelector('.ch-more').click(); return true`));
      await his.click('.ch-sheet-item', es ? 'Responder en hilo' : 'Reply in thread', 600);
    } else {
      await his.waitFor(markOnPost(AGENT, es ? 'Responder en hilo' : 'Reply in thread', 'post-reply'), { label: `the Reply (${label})` });
      await his.realClick('[data-e2e=post-reply]', 600);
    }
    await his.waitFor(`return !!document.querySelector('[data-testid=my-devices-thread]')`, { label: `the thread (${label})` });
    check(await his.eval('return document.documentElement.scrollWidth <= innerWidth'), `${label}: the thread fits`);
    await scan(his, check, `the thread (${label})`);
    await shot(his, `my-devices-thread-${language}-${theme}-${width}`);

    // The Publish dialog, asked and left unanswered
    await his.goto(`/?project=${pid}&view=my-devices`, 1500);
    await his.waitFor(onPost(POST, 'return true'), { label: `the post (${label})`, timeout: 30_000 });
    if (width < 600) {
      await his.eval(onPost(POST, `el.querySelector('.ch-more').click(); return true`));
      await his.click('.ch-sheet-item', es ? 'Publicar en el canal del proyecto' : 'Publish to the project channel', 600);
    } else {
      await his.waitFor(markOnPost(POST, es ? 'Más acciones' : 'More actions', 'post-more'), { label: `the post's menu (${label})` });
      await his.realClick('[data-e2e=post-more]', 400);
      await his.click('[role=menuitem]', es ? 'Publicar en el canal del proyecto' : 'Publish to the project channel', 600);
    }
    const title = es ? '¿Publicar en el canal de claudio?' : 'Publish to the claudio channel?';
    await his.waitFor(`return [...document.querySelectorAll('[role=dialog]')].some((d) => d.innerText.includes(${JSON.stringify(title)}))`, { label: `the Publish dialog (${label})` });
    const dialog = await his.eval(`return [...document.querySelectorAll('[role=dialog]')].find((d) => d.innerText.includes(${JSON.stringify(title)}))?.innerText ?? ''`);
    check(dialog.includes(es ? 'todos los miembros de claudio' : 'every member of claudio'), `${label}: the dialog names the audience (${dialog})`);
    // Opened from the phone's sheet too, the dialog holds the focus: the sheet closes first, so it traps nothing
    await his.waitFor(`return [...document.querySelectorAll('[role=dialog]')].some((d) => d.innerText.includes(${JSON.stringify(title)}) && d.contains(document.activeElement))`, { label: `focus inside the Publish dialog (${label})` });
    await scan(his, check, `the Publish dialog (${label})`);
    await shot(his, `my-devices-publish-${language}-${theme}-${width}`);
    await his.press('Escape');
    if (width < 600) await his.emulateTouch(false);

    // The settings card on You
    await his.goto('/me', 1500);
    await his.waitFor(`return !!document.querySelector('[data-testid=me-my-devices] [data-testid=me-my-devices-claims]')`, { label: `the My devices card (${label})`, timeout: 30_000 });
    const rule = await his.text('[data-testid=me-my-devices-rule]');
    check(rule.includes(es ? 'Tus propios agentes no tienen límite salvo que actives uno' : 'Your own agents have no limit unless you turn one on'), `${label}: the card's rule in its language (${rule})`);
    check(await his.eval('return document.documentElement.scrollWidth <= innerWidth'), `${label}: the card fits`);
    await scan(his, check, `the My devices card (${label})`);
    await shot(his, `my-devices-card-${language}-${theme}-${width}`);
  }
  await his.viewport(1440, 900);
  await look(his, 'en', 'dark');
};
