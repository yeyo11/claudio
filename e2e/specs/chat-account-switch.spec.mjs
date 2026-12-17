// Switching a chat's account on demand (docs/plans/chat-account-switch.md), against the fake CLI: the
// Account submenu of the composer's "+" menu, a switch while the chat is idle (the next message runs
// on the other account, read from the execution through the API), a switch while it works (queued,
// applied when the turn ends), and an exhausted account shown disabled with its reason.
//
// A chat started on the account at its limit (`FAKE-LIMIT-ACCOUNT`) leaves it for another one and
// leaves it exhausted, which is how the spec gets an exhausted row. `SW-WORK` holds a turn open until
// its file exists. A signed-in `default` account is what makes the menu list three accounts: the
// spec writes the credentials file that makes it one (a fresh sandbox has none, and the account is
// left out of the list until it does) and removes it again. The spec removes the accounts it added
// and puts the settings and scripts back.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const fakeCli = true;
export const timeout = 180_000;


export default async ({ page, api, check, dirs, fakeCli: fake }) => {
  const savedScripts = existsSync(fake.scripts) ? readFileSync(fake.scripts, 'utf8') : null;
  writeFileSync(fake.scripts, JSON.stringify({ 'SW-WORK': 'run: true\nhold: sw-work.hold\nsay: Done.' }));
  const credentials = join(dirs.configDir, '.credentials.json');
  const wroteCredentials = !existsSync(credentials);
  if (wroteCredentials) {
    mkdirSync(dirs.configDir, { recursive: true });
    writeFileSync(credentials, JSON.stringify({ claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: Date.now() + 8 * 3_600_000, scopes: ['user:inference'], subscriptionType: 'max' } }), { mode: 0o600 });
  }
  const settings = (await api.get('/accounts/settings')).body;
  const added = [];
  const chats = [];

  const until = async (condition, label, ms = 20_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const value = await condition();
      if (value) return value;
      if (Date.now() > end) throw new Error(`timed out waiting for: ${label}`);
      await sleep(200);
    }
  };
  const detail = async (id) => (await api.get(`/chats/${id}`)).body?.chat;
  const lastAccount = async (id) => ((await detail(id))?.executions ?? []).at(-1)?.account ?? null;
  // The "+" is a menu; its Account item opens a submenu of radio items (a picker beyond six accounts)
  const openMenu = async (id) => {
    await page.goto(`/chats/${id}`, 1200);
    await page.waitFor(`return !!document.querySelector('main .composer-plus')`, { label: 'the "+" button' });
    // Opened the way a keyboard does: Radix opens a menu on pointerdown, never on a synthetic click,
    // and a submenu on the right arrow
    await page.focus('main .composer-plus');
    await page.press('Enter');
    await page.waitFor(`return [...document.querySelectorAll('[role=menu] [role=menuitem]')].some((i) => i.innerText.startsWith('Account'))`, { label: 'the Account item' });
    await page.eval(`[...document.querySelectorAll('[role=menu] [role=menuitem]')].find((i) => i.innerText.startsWith('Account'))?.focus(); return true`);
    await page.press('ArrowRight');
    await page.waitFor(`return document.querySelectorAll('[role=menuitemradio]').length >= 3`, { label: 'the accounts in the submenu' });
  };
  const ROW = '[role=menuitemradio]';
  const rows = () =>
    page.eval(`return [...document.querySelectorAll('${ROW}')].map((r) => ({ text: r.innerText.replace(/\\s+/g, ' ').trim(), off: r.getAttribute('aria-disabled') === 'true', current: r.getAttribute('aria-checked') === 'true' }))`);
  // A disabled item stays focusable and inert: clicking it must change nothing
  const clickAt = (index) => page.eval(`document.querySelectorAll('${ROW}')[${index}]?.click(); return true`);
  const clickRow = (name) =>
    page.eval(`const b = [...document.querySelectorAll('${ROW}')].find((x) => x.innerText.includes(${JSON.stringify(name)})); b?.click(); return !!b`);

  try {
    const limited = await api.post('/accounts/token', { kind: 'token', alias: 'e2e-sw-limited', secret: 'fake-limited-sw' });
    added.push(limited.body.id);
    const room = await api.post('/accounts/token', { kind: 'token', alias: 'e2e-sw-room', secret: 'fake-room-sw' });
    added.push(room.body.id);
    check(limited.status === 201 && room.status === 201, 'two token accounts are added');
    await api.put('/accounts/settings', { ...settings, rotateOnLimit: true });

    // A chat that leaves the limited account: it ends on another one, and the limited one is out
    const first = await api.post('/chats', { prompt: 'FAKE-LIMIT-ACCOUNT', account: limited.body.id, cwd: dirs.workspaceDir });
    check(first.status === 201, `the chat starts on the limited account (${first.status})`);
    chats.push(first.body.id);
    await until(async () => {
      const chat = await detail(first.body.id);
      return chat?.state === 'idle' && chat.account && chat.account !== limited.body.id;
    }, 'the chat to leave the limited account');
    const start = (await detail(first.body.id)).account;
    await openMenu(first.body.id);
    const listed = await rows();
    check(listed.length >= 3, `the menu lists the accounts (${listed.length})`);
    const out = listed.find((r) => r.text.includes('e2e-sw-limited'));
    check(out?.off === true && /exhausted/i.test(out.text), `the exhausted account is disabled, with its reason (${out?.text})`);
    check(listed.filter((r) => r.current).length === 1, 'the chat\'s own account is the one checked radio');
    await page.shot('chat-account-switch-menu');
    await clickRow('e2e-sw-limited');
    // A wait for something not to happen: no condition can end it early, so it gives the thing the time it would take
    await sleep(500);
    check((await detail(first.body.id)).account === start, 'choosing the exhausted account changes nothing');

    // Idle: it moves at once, and the next message runs on it
    const pick = listed.findIndex((r) => !r.off && !r.current);
    check(pick >= 0, 'an account can be chosen');
    await clickAt(pick);
    await until(async () => {
      const chat = await detail(first.body.id);
      return chat?.account && chat.account !== start && chat.account !== limited.body.id;
    }, 'the chat to move to the chosen account');
    const moved = (await detail(first.body.id)).account;
    const sent = await api.post(`/chats/${first.body.id}/resume`, { prompt: 'after the switch' });
    check(sent.status < 300, `the next message is sent (${sent.status} ${JSON.stringify(sent.body)})`);
    await until(async () => (await lastAccount(first.body.id)) === moved, 'the next execution to run on the chosen account');
    check(true, 'the next message ran on the chosen account');

    // Working: queued, applied when the turn ends
    const work = await api.post('/chats', { prompt: 'SW-WORK', cwd: dirs.workspaceDir, account: moved });
    check(work.status === 201, `a chat that works starts (${work.status})`);
    chats.push(work.body.id);
    await until(async () => (await detail(work.body.id))?.state === 'working', 'the chat to be working');
    await openMenu(work.body.id);
    const now = await rows();
    const next = now.findIndex((r) => !r.off && !r.current);
    check(next >= 0, 'another account can be chosen while the chat works');
    await clickAt(next);
    const pending = await until(async () => (await detail(work.body.id))?.pendingAccount, 'the switch to be pending');
    check((await detail(work.body.id)).account === moved, 'a working chat keeps its account until the turn ends');
    // The menu closed on the choice; reopened, the Account item says where the chat is going and offers to cancel it
    await openMenu(work.body.id);
    await page.waitFor(`return [...document.querySelectorAll('[role=menuitem]')].some((i) => /when this turn ends/i.test(i.innerText) && /cancel switch/i.test(i.innerText))`, { label: 'the Cancel switch item' });
    check(true, 'the menu says the switch waits for the turn to end, and offers to cancel it');
    await page.key('Escape');
    writeFileSync(join(dirs.workspaceDir, 'sw-work.hold'), '');
    await until(async () => {
      const chat = await detail(work.body.id);
      return chat?.state === 'idle' && chat.account === pending && !chat.pendingAccount;
    }, 'the switch to apply after the turn');
    check(true, 'the switch was applied after the turn');

    const events = await api.get('/accounts/events');
    check(events.status === 200 && events.body.some((e) => e.event === 'switch' && e.reason === 'person'), 'the switch is recorded as the person\'s');
  } finally {
    writeFileSync(join(dirs.workspaceDir, 'sw-work.hold'), '');
    for (const id of chats) {
      await api.post(`/chats/${id}/stop`).catch(() => {});
      for (let i = 0; i < 40; i++) {
        if ((await api.del(`/chats/${id}`).catch(() => ({ status: 0 }))).status === 200) break;
        await sleep(250);
      }
    }
    for (const id of added) await api.del(`/accounts/${id}`).catch(() => {});
    await api.put('/accounts/settings', settings).catch(() => {});
    writeFileSync(fake.scripts, savedScripts ?? '{}');
    if (wroteCredentials) rmSync(credentials, { force: true });
  }
};
