// One scene per feature theme: what the camera does in the app, in either language. Selectors are
// classes, roles and test ids, never button text, because the same scene films the Spanish UI. A
// scene films only the app's own pages, driven the way a person would or through its REST API;
// nothing is drawn into a page.
import { setTimeout as sleep } from 'node:timers/promises';
import { nameTokenAccount } from './world.mjs';

const js = (value) => JSON.stringify(value);

const visible = (page, selector, timeout = 20_000) =>
  page.waitFor(`return [...document.querySelectorAll(${js(selector)})].some((e) => e.offsetParent !== null || getComputedStyle(e).position === 'fixed')`, { label: selector, timeout });
const has = (page, selector) => page.eval(`return !!document.querySelector(${js(selector)})`);
const bodyHas = (page, text) => page.eval(`return document.body.innerText.includes(${js(text)})`);

/** Fonts, lazy chunks and the event stream connected: no half-drawn page in frame */
async function settle(page) {
  await page.eval('await document.fonts.ready; return true;');
  await page.waitFor(`return !/Reconnecting|Reconectando/.test(document.body.innerText)`, { label: 'the event stream to connect', timeout: 15_000 }).catch(() => {});
  await sleep(500);
}

/** Opens a page and waits until it shows `selector`, settled, before the first frame */
async function open(page, path, selector) {
  await page.goto(path, 600);
  await visible(page, selector);
  await settle(page);
}

/** Clicks the first match of a selector inside the page, with no text to match: the same in every language */
async function tap(page, selector, wait = 400) {
  await page.waitFor(`const el = document.querySelector(${js(selector)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true;`, { label: `click ${selector}` });
  await sleep(wait);
}

/** Types a prompt a word at a time, a frame after each, as a person writes it */
async function typeWords(page, take, text) {
  for (const word of text.split(' ')) {
    await page.type(`${word} `);
    await take.frame();
  }
}

/** Scrolls whatever scrolls `selector` by `dy`, a few pixels a frame */
async function glide(page, take, selector, dy, steps = 8) {
  await page.eval(
    `const el = document.querySelector(${js(selector)}); let s = el; while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement;` +
      `window.__glide = s ?? document.scrollingElement; window.__glide.style.scrollBehavior = 'auto'; return true;`,
  );
  for (let i = 0; i < steps; i++) {
    await page.eval(`window.__glide.scrollTop += ${Math.round(dy / steps)}; return true;`);
    await take.frame();
  }
}

// ---------- the scenes ----------

/** A turn streaming with its steps, stopped by a permission prompt, answered, and going on. */
async function chats({ page, take, world }) {
  const C = world.copy;
  await open(page, `/chats/new?cwd=${encodeURIComponent(world.harbor)}`, '[data-composer-input]');
  await take.watch(900);
  await page.focus('[data-composer-input]');
  await typeWords(page, take, C.chatPrompt);
  await take.watch(500);
  await tap(page, 'main .new-start', 0);
  await take.until(() => has(page, '.permission .permission-actions .btn-primary'), 'the permission prompt', 40_000);
  await take.watch(1800);
  await tap(page, '.permission .permission-actions .btn-primary', 0);
  await take.until(() => bodyHas(page, C.chat.done.slice(-30)), 'the answer after the permission', 30_000);
  await take.watch(1600);
}

/** A graph run by stages, verified on the merged branch, and pushed to its pull request. */
async function orchestrations({ page, take, world }) {
  const C = world.copy.graph;
  const tasks = Object.entries(C.tasks).map(([id, [name, prompt]]) => ({ id, name, prompt, ...(id === 'pagination' || id === 'filters' ? { dependsOn: ['schema'] } : id === 'docs' ? { dependsOn: ['pagination', 'filters'] } : {}) }));
  const orch = await world.api.post('/orchestrations', {
    name: C.name,
    objective: C.objective,
    cwd: world.harbor,
    worktree: true,
    concurrency: 2,
    maxAttempts: 1,
    synthesize: false,
    model: 'sonnet',
    permissionMode: 'acceptEdits',
    permissionPrompts: 'none',
    verification: { commands: ['node --test', 'node --check src/server.js'], install: null, fixer: true, maxAttempts: 1, maxCostUsd: 1.5, failGraph: true, timeoutMinutes: 5 },
    tasks,
  });
  await open(page, `/orchestration/${orch.id}`, 'main .stepper');
  const state = () => world.api.get(`/orchestrations/${orch.id}`);
  // The stages as they run: a frame every half second, each shown for less, so a minute plays in a few seconds
  const sparse = async (done, label, timeout) => {
    const end = Date.now() + timeout;
    for (;;) {
      await take.frame();
      if (await done().catch(() => false)) return;
      if (Date.now() > end) throw new Error(`timed out filming: ${label}`);
      await sleep(450);
    }
  };
  await sparse(async () => (await state()).verification?.status === 'passed', 'the checks on the merged branch to pass', 150_000);
  await settle(page);
  await take.watch(1200);
  // The push: the integration's own button, then the dialog's confirmation
  await tap(page, 'main button:has(svg.lucide-git-pull-request)', 300);
  await take.watch(700);
  if (await has(page, '[role=dialog] .btn-primary')) {
    await tap(page, '[role=dialog] .btn-primary', 0);
  }
  await take.until(async () => Boolean((await state()).integration?.pullRequestUrl ?? (await state()).pullRequest?.url), 'the pull request to open', 30_000);
  await take.watch(2200);
}

/** The review screen: Reading, the default, then the Step by step lens walked back. */
async function changes({ page, take, world }) {
  await open(page, `/chats/${world.changesChat}/changes?file=${encodeURIComponent('src/server.js')}&mode=reading`, '.changes-review .diff-row');
  await take.watch(2600);
  await tap(page, '.changes-review .changes-map a[href*="rate-limit.js"], .changes-review .changes-map [data-path*="rate-limit.js"]', 500).catch(() => {});
  await take.watch(1600);
  await page.eval(`const radios = document.querySelectorAll('.changes-lens [role=radio]'); radios[radios.length - 1].click(); return true;`);
  await visible(page, '.changes-review .edit-step');
  await take.watch(2200);
  for (let i = 0; i < 2; i++) {
    await page.press('ArrowLeft');
    await take.watch(1600);
  }
}

/** Usage per account, a turn that moves off a limited account, and a chat waiting for the reset. */
async function accounts({ page, take, world }) {
  const { api, copy: C } = world;
  await open(page, '/accounts', 'main svg[role=img]');
  await take.watch(2200);
  await glide(page, take, 'main svg[role=img]', 240, 6);
  // A chat pinned to the token account that is at its limit: the rotation moves it on
  const chat = await api.post('/chats', { prompt: C.rotationPrompt, cwd: world.harbor, account: world.ciBot.id, permissionPrompts: 'host' });
  await open(page, `/chats/${chat.id}`, 'main .transcript');
  await take.until(() => bodyHas(page, C.rotationReply.slice(0, 40)), 'the turn replayed on another account', 40_000);
  await take.watch(2200);
  // Every other account off, and one at its limit: the work waits for the reset
  const held = await api.post('/accounts/token', { kind: 'token', alias: 'nightly', secret: 'fake-held-nightly' });
  await nameTokenAccount(world.w, held, 'nightly', { reread: false });
  const all = await api.get('/accounts');
  const list = Array.isArray(all) ? all : (all.accounts ?? []);
  const others = list.filter((a) => a.id !== held.id && a.enabled !== false);
  for (const a of others) await api.patch(`/accounts/${a.id}`, { enabled: false }).catch(() => {});
  try {
    const waiting = await api.post('/chats', { prompt: C.waitPrompt, cwd: world.harbor, account: held.id, permissionPrompts: 'host' });
    await open(page, `/chats/${waiting.id}`, 'main .transcript');
    await take.until(() => has(page, 'main .wait-line'), 'the wait for the reset', 40_000);
    await take.watch(2600);
    for (const wait of (await api.get('/limits/waits?state=waiting')) ?? []) await api.post(`/limits/waits/${wait.id}/cancel`).catch(() => {});
  } finally {
    for (const a of others) await api.patch(`/accounts/${a.id}`, { enabled: true }).catch(() => {});
    await api.patch(`/accounts/${held.id}`, { enabled: false }).catch(() => {});
  }
}

/** A card moved into In progress by keyboard: the Developer takes it, QA verifies it, and it waits for a person. */
async function projectsBoard({ page, take, world }) {
  const item = world.movedItem;
  await open(page, `/tasks?project=${encodeURIComponent(world.projects['harbor-api'])}`, `[data-item-id="${item.id}"]`);
  await take.watch(1800);
  await page.focus(`[data-item-id="${item.id}"]`);
  await page.press(' ');
  await take.watch(500);
  await page.press('ArrowRight');
  await take.watch(500);
  await page.press(' ');
  const status = async () => (await world.api.get(`/work-items/${item.id}`)).status;
  await take.until(async () => (await status()) === 'in_progress' && (await has(page, `[data-item-id="${item.id}"] .workitem-strip`)), 'the Developer at work on the card', 30_000);
  await take.until(async () => (await status()) === 'in_review', 'the card to reach In review', 60_000);
  await take.until(async () => await has(page, `[data-item-id="${item.id}"] .workitem-approve`), 'QA to pass the card', 60_000);
  await take.watch(2200);
}

/** Maya's page and devices, the shared project's people, and its channel as teammates and an agent post. */
async function people({ page, take, world }) {
  const C = world.copy.people;
  const lumen = encodeURIComponent(world.projects['lumen-web']);
  const mp = world.meshProject;
  await open(page, '/me', '[data-testid=me-device]');
  await take.watch(2600);
  await open(page, `/?project=${lumen}&view=people`, '[data-testid=people-member]');
  await take.watch(2600);
  // One thread before the channel is opened, so it has a history; the rest arrives while it is open
  const root = world.lena.append(mp, [{ type: 'post', text: C.posts[0] }])[0].op;
  world.tomas.append(mp, [{ type: 'post', text: `claudio:channel/v1\n${JSON.stringify({ kind: 'reply', to: root, text: C.posts[1] })}` }]);
  await open(page, `/?project=${lumen}&view=channel`, '[data-testid=channel-message]');
  await take.watch(1800);
  const count = () => page.eval(`return document.querySelectorAll('[data-testid=channel-message]').length`);
  const before = await count();
  // Lena's agent says it finished, from one of her chats: an agent's post
  world.lena.post(mp, C.posts[2], 'chat-lena-tokens');
  await take.until(async () => (await count()) > before, "Lena's agent's post", 20_000);
  await take.watch(1400);
  await world.api.post(`/projects/${world.projects['lumen-web']}/sharing/channel`, { text: C.reply });
  await take.until(async () => (await count()) > before + 1, "Maya's reply", 20_000);
  await take.watch(1800);
}

/** Another of Maya's devices opened from this one, and a task of a graph placed on it. */
async function devices({ page, take, world }) {
  await open(page, '/chats', '.crow');
  await take.watch(1600);
  await page.focus('[data-testid=device-switcher]');
  await page.press('Enter');
  await visible(page, '[role=menuitemradio]');
  await take.watch(1200);
  await page.eval(`const item = [...document.querySelectorAll('[role=menuitemradio]')].find((e) => e.textContent.includes('gpu-box')); item.click(); return true;`);
  await take.until(() => page.eval(`return location.pathname.startsWith('/d/') && !!document.querySelector('.crow')`), "gpu-box's chats", 30_000);
  await settle(page);
  await take.watch(2400);
  // Back home, and a graph with one task pinned to gpu-box
  const { copy: C } = world;
  const orch = await world.api.post('/orchestrations', {
    name: C.devices.name,
    cwd: world.deskRepo,
    worktree: true,
    maxAttempts: 1,
    synthesize: false,
    permissionMode: 'acceptEdits',
    permissionPrompts: 'none',
    tasks: [{ id: 'thumbnails', name: world.placedName, prompt: world.placedPrompt, device: 'gpu-box' }],
  });
  await open(page, `/orchestration/${orch.id}`, 'main .stepper');
  await take.until(() => has(page, '.placement-mark'), 'the placement mark', 30_000);
  await page.eval(`document.querySelector('.placement-why')?.setAttribute('open', ''); document.querySelector('.placement-why summary, .placement-why button')?.click(); return true;`).catch(() => {});
  await take.watch(3000);
  await take.until(async () => {
    const task = (await world.api.get(`/orchestrations/${orch.id}`)).tasks?.[0];
    if (task?.status === 'failed') throw new Error(`the placed task failed: ${task.error ?? 'no reason given'}`);
    return task?.status === 'completed';
  }, 'the placed task to finish', 60_000);
  // The stepper moves on to the pull request: back to the stage, where the task says where it ran
  await take.watch(900);
  await tap(page, 'main .stepper button', 400);
  await take.watch(2200);
}

/** The catalogue, one harness, and its review: what changes, each item that runs answered, then the branch. */
async function harnesses({ page, take, world }) {
  const project = world.projects['harbor-api'];
  await open(page, '/harnesses', 'main .harness-card');
  await take.watch(2200);
  await page.eval(`const card = [...document.querySelectorAll('main .harness-card')].find((e) => e.textContent.includes('node-service')); (card.querySelector('a') ?? card).click(); return true;`);
  await page.waitFor(`return location.pathname.startsWith('/harnesses/')`, { label: 'the harness page' });
  await settle(page);
  await take.watch(2200);
  const harness = encodeURIComponent('northwind/node-service');
  await open(page, `/projects/${project}/harnesses/review?project=${project}&op=apply&harness=${harness}&target=.`, '.harness-review .h-steps');
  await take.until(() => page.eval(`return !document.querySelector('.h-review-state') && !!document.querySelector('.h-review-body')`), 'the plan of the harness', 60_000);
  await take.watch(1800);
  const step = async (n) => {
    await page.eval(`document.querySelectorAll('.harness-review .h-step')[${n - 1}].click(); return true;`);
    await page.waitFor(`return document.querySelector('.harness-review')?.dataset.step === '${n}'`, { label: `step ${n}` });
    await take.watch(900);
  };
  await step(2);
  // Each item that runs is answered on its own: nothing is accepted for the person
  const items = await page.eval(`return document.querySelectorAll('.x-item').length`);
  for (let i = 0; i < items; i++) {
    await page.eval(`document.querySelectorAll('.x-item')[${i}].querySelector('.h-choices button').click(); return true;`);
    await take.watch(900);
  }
  await step(3);
  await take.until(() => page.eval(`const b = document.querySelector('.h-confirm-actions .btn-primary'); return !!b && !b.disabled`), 'the branch button', 20_000);
  await tap(page, '.h-confirm-actions .btn-primary', 0);
  await take.until(() => has(page, '.h-done'), 'the branch created', 60_000);
  await take.watch(2000);
}

/** The Claudio assistant reads the board through Claudio's tools, answers, and asks before it adds a card. */
async function assistant({ page, take, world }) {
  const C = world.copy;
  await open(page, '/assistant', '[data-composer-input]');
  await take.watch(1400);
  await page.focus('[data-composer-input]');
  await typeWords(page, take, C.assistantPrompt);
  await take.watch(400);
  await tap(page, 'main .new-start', 0);
  await take.until(() => has(page, 'li.permission .permission-actions .btn-primary'), 'the permission to create the card', 40_000);
  await take.watch(2200);
  await tap(page, 'li.permission .permission-actions .btn-primary', 0);
  await take.watch(2000);
}

/** The schedules with a run history, then a new one written from the form. */
async function schedules({ page, take, world }) {
  const C = world.copy.schedule;
  // The list follows the project in scope, and the schedules are harbor-api's
  await page.goto(`/?project=${encodeURIComponent(world.projects['harbor-api'])}`, 300);
  await open(page, '/schedules', '.schedule-card');
  await take.watch(1800);
  await tap(page, '.schedule-card .collapsible-trigger', 300);
  await take.watch(2200);
  await open(page, '/schedules/new', '.schedule-form');
  await take.watch(900);
  await page.focus('.schedule-form input[type=text], .schedule-form input:not([type])');
  await typeWords(page, take, C.name);
  await tap(page, '.schedule-form .select-trigger', 300);
  await take.frame();
  // The second timetable of the list: every weekday
  await page.eval(`const options = document.querySelectorAll('[role=listbox] [role=option]'); (options[1] ?? options[0]).click(); return true;`);
  await sleep(300);
  await take.watch(1200);
  await page.focus('.schedule-form textarea');
  await typeWords(page, take, C.prompt);
  await take.watch(1800);
}

/** Tokens and cost over the last month, per project and model, and the daily cap. */
async function usageSpend({ page, take, world }) {
  await world.api.put('/settings/app', { dailySpendCapUsd: 20 }).catch(() => {});
  await open(page, '/usage', 'main svg[role=img]');
  await take.watch(1800);
  await page.eval(`const r = document.querySelectorAll('main [role=radio]'); (r[1] ?? r[0]).click(); return true;`);
  await sleep(400);
  await take.watch(1800);
  await page.eval(`const tiles = document.querySelectorAll('main button.usage-tile[aria-pressed]'); const off = [...tiles].find((t) => t.getAttribute('aria-pressed') === 'false'); off?.click(); return true;`);
  await sleep(400);
  await take.watch(1600);
  await glide(page, take, 'main svg[role=img]', 360, 8);
  await take.watch(1200);
  await open(page, '/settings/runs', '.settings-nav');
  await take.watch(2200);
}

/** A guard stops a push in a chat, the blocks it keeps, and the audit log of every write. */
async function safety({ page, take, world }) {
  const C = world.copy;
  const chat = await world.api.post('/chats', { prompt: C.safetyPrompt, cwd: world.atlas, permissionPrompts: 'host', permissionMode: 'acceptEdits' });
  await open(page, `/chats/${chat.id}`, 'main .transcript');
  await take.until(() => has(page, '.transcript .notice.is-guard'), 'the guard blocking the push', 40_000);
  await take.watch(2400);
  await open(page, '/settings/access#guards', '#guards');
  await page.eval(`document.querySelector('#guards')?.scrollIntoView({ block: 'start' }); return true;`);
  await take.watch(2400);
  await open(page, '/settings/access/audit', '.table-wrap table');
  await take.watch(2600);
}

/** The terminal in the status bar, in the project's folder. */
async function terminal({ page, take, world }) {
  await page.goto(`/?project=${encodeURIComponent(world.projects['harbor-api'])}`, 600);
  // The terminal refuses a browser an agent's process started (terminal-gate.ts, "from-agent"): say so
  const status = await page.eval(`return fetch('/api/terminal').then((r) => r.json()).catch(() => null)`);
  if (status?.reason === 'from-agent' || status?.available === false) {
    throw new Error(`the terminal is not available to this recorder (${status.reason ?? 'unavailable'}): it refuses a browser started from an agent's process. Record this theme from your own shell: \`pnpm media:site terminal\``);
  }
  await visible(page, '#terminal-bar-toggle');
  await settle(page);
  await take.watch(1000);
  await tap(page, '#terminal-bar-toggle', 300);
  const refused = await page
    .waitFor(`return document.querySelector('.term .xterm-rows')?.innerText.trim() ? 'ok' : (document.querySelector('[data-reason=from-agent], .term-refused') ? 'refused' : false)`, { label: 'the terminal', timeout: 20_000 })
    .catch(() => 'refused');
  if (refused !== 'ok') throw new Error('the terminal did not open: it refuses a browser started from an agent\'s process (terminal-gate.ts, "from-agent"). Record this theme from your own shell: `pnpm media:site terminal`');
  await take.watch(800);
  await page.focus('.term .xterm-helper-textarea');
  for (const command of world.copy.terminal) {
    for (const ch of command) {
      await page.type(ch);
      if (ch === ' ') await take.frame();
    }
    await take.frame();
    await page.key('Enter');
    await take.watch(2200);
  }
}

/**
 * The API, from the person's own shell: a curl call to this Claudio's REST API starts a chat, and the
 * chat shows in the list above the terminal. The call is written as the site's reference writes every
 * example, with `$CLAUDIO_API_URL` and `$CLAUDIO_API_TOKEN`; the shell has both before the film
 * starts, as a person's shell has them from its profile, so the token itself is never in a frame.
 */
async function api({ page, take, world }) {
  await open(page, `/chats?project=${encodeURIComponent(world.projects['harbor-api'])}`, '.crow');
  const status = await page.eval(`return fetch('/api/terminal').then((r) => r.json()).catch(() => null)`);
  if (status?.reason === 'from-agent' || status?.available === false) {
    throw new Error(`the terminal is not available to this recorder (${status.reason ?? 'unavailable'}): it refuses a browser started from an agent's process. Record this theme from your own shell: \`pnpm media:site from-code\``);
  }
  await visible(page, '#terminal-bar-toggle');
  await tap(page, '#terminal-bar-toggle', 300);
  const rows = `(document.querySelector('.term .xterm-rows')?.innerText ?? '')`;
  await page.waitFor(`return ${rows}.trim() ? 'ok' : false`, { label: 'the terminal', timeout: 20_000 });
  await page.focus('.term .xterm-helper-textarea');
  // Not filmed: no frame is taken until the screen is clear again
  const setup = `CLAUDIO_API_URL=${world.url.replace('127.0.0.1', 'localhost')}/api CLAUDIO_API_TOKEN=${world.token}; clear`;
  for (const ch of setup) await page.type(ch);
  await page.key('Enter');
  await page.waitFor(`return !${rows}.includes('CLAUDIO_API') && /\\$\\s*$/.test(${rows}.trim()) ? 'ok' : false`, { label: 'a clear terminal', timeout: 10_000 });
  await settle(page);
  await take.watch(1000);
  // the shell is in the project's folder, so $PWD is the chat's working directory
  const command = `curl -s -o /dev/null -w '%{http_code}\\n' "$CLAUDIO_API_URL/chats" -H "Authorization: Bearer $CLAUDIO_API_TOKEN" -H 'content-type: application/json' -d '{"prompt":"${world.copy.apiPrompt}","cwd":"'$PWD'"}'`;
  for (const ch of command) {
    await page.type(ch);
    if (ch === ' ') await take.frame();
  }
  await take.watch(500);
  await page.key('Enter');
  await take.until(() => page.eval(`return /(^|\\n)201\\s*(\\n|$)/.test(${rows})`), 'the API answering 201', 20_000);
  await take.until(() => page.eval(`return [...document.querySelectorAll('.crow')].some((r) => r.innerText.includes(${js(world.copy.apiPrompt)}))`), 'the chat in the list', 20_000);
  await take.watch(2600);
}

/**
 * A chat followed on a phone while it runs the suite, then a message written with a thumb. No
 * permission prompt: a chat waiting for one says "Slow" in its header, which is not what it is.
 */
async function phone({ page, take, world }) {
  const C = world.copy;
  const chat = await world.api.post('/chats', { prompt: C.phonePrompt, cwd: world.harbor, permissionPrompts: 'host', permissionMode: 'acceptEdits' });
  await open(page, `/chats/${chat.id}`, 'main .composer');
  await take.until(() => bodyHas(page, C.phone.done.slice(-25)), 'the answer after the suite', 40_000);
  await take.watch(1400);
  await page.focus('[data-composer-input]');
  await typeWords(page, take, C.phone.followUp);
  await take.watch(400);
  await tap(page, '.composer-send', 0);
  await take.until(() => bodyHas(page, C.phone.tagged.slice(-20)), 'the tag', 30_000);
  await take.watch(2000);
}

/** Settings: a search that lands on its setting, then the groups. */
async function settings({ page, take, world }) {
  await open(page, '/settings/general', '.settings-nav');
  await take.watch(1600);
  await page.key('/');
  await sleep(200);
  for (const ch of world.copy.settingsSearch) {
    await page.type(ch);
    await take.frame();
  }
  await take.until(() => has(page, '.settings-results [role=option]'), 'the search results', 10_000);
  await take.watch(1000);
  await page.key('Enter');
  await take.until(() => has(page, '.is-found'), 'the setting found', 10_000);
  await take.watch(2200);
  for (const index of [2, 4]) {
    await page.eval(`document.querySelectorAll('.settings-nav [role=tab]')[${index}]?.click(); return true;`);
    await sleep(500);
    await take.watch(1800);
  }
}

export const SCENES = {
  chats,
  orchestrations,
  changes,
  accounts,
  'projects-board': projectsBoard,
  people,
  devices,
  harnesses,
  assistant,
  schedules,
  'usage-spend': usageSpend,
  safety,
  terminal,
  'from-code': api,
  phone,
  settings,
};
