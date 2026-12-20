// Several Claude accounts (docs/accounts.md) end to end, against the fake CLI of e2e/fake-cli: two
// token accounts, a chat started on the one at its limit (`FAKE-LIMIT-ACCOUNT`), and the replay of its
// turn on another account, with the switch recorded. A token starting with `fake-expired` fails to
// authenticate (`FAKE-AUTH-EXPIRED-ACCOUNT`): a chat on it moves to the account with room, the
// account reads "Sign-in expired" on the Accounts page, and an orchestration task started on it runs
// on the other one. A token starting with `fake-credits` has its plan spent and its usage credits on:
// the card reads "Using credits", and the person sets what Claudio may spend of them.
//
// The fake CLI answers every account as signed in; only a token starting with `fake-limited` is out
// of room, and one starting with `fake-expired` is out of sign-in.
// The spec removes the accounts it added and puts the settings back.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const fakeCli = true;
export const timeout = 120_000;


export default async ({ page, api, check, dirs }) => {
  const settings = (await api.get('/accounts/settings')).body;
  const added = [];
  const chats = [];
  const orchestrations = [];
  let chatId = null;
  try {
    const list = await api.get('/accounts');
    // A fresh sandbox has no credentials file, so the implicit default account is not an account yet
    check(list.status === 200 && !list.body.some((a) => a.id === 'default'), `GET /accounts leaves out a default account that has no credential (${list.status})`);

    // The CLI canary runs by itself on a CLI version it has not seen; against the fake CLI its checks
    // may well fail, so only the shape is held here
    const canary = await api.get('/accounts/canary');
    check(canary.status === 200 && typeof canary.body.running === 'boolean' && 'version' in canary.body && 'result' in canary.body, `GET /accounts/canary answers its status (${canary.status})`);

    const limited = await api.post('/accounts/token', { kind: 'token', alias: 'e2e-limited', secret: 'fake-limited-e2e' });
    check(limited.status === 201 && limited.body.alias === 'e2e-limited', `a token account is added (${limited.status})`);
    added.push(limited.body.id);
    const room = await api.post('/accounts/token', { kind: 'token', alias: 'e2e-room', secret: 'fake-room-e2e' });
    check(room.status === 201, `a second token account is added (${room.status})`);
    added.push(room.body.id);
    check(!JSON.stringify([limited.body, room.body]).includes('fake-'), 'no answer carries a secret');

    check((await api.post('/accounts/token', { kind: 'token', secret: 'fake-no-alias' })).status >= 400, 'a token account needs an alias');
    check((await api.del('/accounts/default')).status >= 400, 'the default account cannot be removed');

    // ---------- a Claude-account sign-in, relayed (the fake `claude auth login`) ----------
    const started = await api.post('/accounts', { alias: 'e2e-login' });
    check(started.status === 201 && started.body.accountId, `a login account starts its sign-in (${started.status})`);
    added.push(started.body.accountId);
    let login = started.body;
    for (let i = 0; i < 40 && !login.url; i++) {
      await sleep(250);
      login = (await api.get(`/accounts/logins/${started.body.id}`)).body;
    }
    check(typeof login.url === 'string' && login.url.includes('oauth/authorize'), 'the sign-in shows the link the CLI printed');
    const sent = await api.post(`/accounts/logins/${started.body.id}/code`, { code: 'e2e-code' });
    check(sent.status === 200 || sent.status === 201, `the pasted code is accepted (${sent.status})`);
    for (let i = 0; i < 40 && login.state !== 'succeeded'; i++) {
      await sleep(250);
      login = (await api.get(`/accounts/logins/${started.body.id}`)).body;
    }
    check(login.state === 'succeeded', `the sign-in succeeds (${login.state})`);
    const afterLogin = (await api.get('/accounts')).body;
    check(afterLogin.some((a) => a.id === started.body.accountId && a.kind === 'login' && a.signedIn), 'the login account is listed, signed in');
    check(!afterLogin.some((a) => a.id === 'default'), 'the default account stays out while it has no credential');
    // Out again, so the rotation below runs between the token accounts alone
    check((await api.del(`/accounts/${started.body.accountId}`)).status < 300, 'the login account is removed');
    added.pop();

    const saved = await api.put('/accounts/settings', { ...settings, rotateOnLimit: true });
    check(saved.status === 200 && saved.body.rotateOnLimit === true, 'rotation on a limit is on');

    const created = await api.post('/chats', { prompt: 'FAKE-LIMIT-ACCOUNT', account: limited.body.id });
    check(created.status === 201, `the chat starts on the limited account (${created.status})`);
    chatId = created.body.id;

    let chat = null;
    for (let i = 0; i < 80; i++) {
      chat = (await api.get(`/chats/${chatId}`)).body?.chat ?? null;
      if ((chat.executions ?? []).some((e) => e.account && e.account !== limited.body.id)) break;
      await sleep(250);
    }
    const accounts = (chat.executions ?? []).map((e) => e.account);
    check(accounts[0] === limited.body.id, `the first process ran on the limited account (${accounts.join(', ')})`);
    check(accounts.some((a) => a && a !== limited.body.id), `the turn was replayed on another account, in the same chat (${accounts.join(', ')})`);

    // The session holds the message already: the chat goes on with Claudio's sentence, not with the message again
    let said = [];
    for (let i = 0; i < 40 && !said.some((t) => t.includes('it now runs on another account')); i++) {
      if (i > 0) await sleep(250);
      said = ((await api.get(`/chats/${chatId}`)).body?.entries ?? []).filter((e) => e.role === 'user').map((e) => JSON.stringify(e.blocks));
    }
    check(said.some((t) => t.includes('it now runs on another account')), `the moved chat is told what happened (${said.join(' | ')})`);
    check(said.filter((t) => t.includes('FAKE-LIMIT-ACCOUNT')).length === 1, 'and the message is in the chat once');

    const events = await api.get('/accounts/events');
    check(events.status === 200 && events.body.some((e) => e.event === 'switch' && e.from === limited.body.id), 'the switch is recorded in the rotation events');

    // ---------- an expired sign-in ----------
    const expired = await api.post('/accounts/token', { kind: 'token', alias: 'e2e-expired', secret: 'fake-expired-e2e' });
    check(expired.status === 201, `a token account that cannot sign in is added (${expired.status})`);
    added.push(expired.body.id);
    const signedChat = await api.post('/chats', { prompt: 'FAKE-AUTH-EXPIRED-ACCOUNT', account: expired.body.id });
    check(signedChat.status === 201, `the chat starts on the expired account (${signedChat.status})`);
    chats.push(signedChat.body.id);
    let moved = null;
    for (let i = 0; i < 80; i++) {
      moved = (await api.get(`/chats/${signedChat.body.id}`)).body?.chat ?? null;
      if ((moved?.executions ?? []).some((e) => e.account && e.account !== expired.body.id)) break;
      await sleep(250);
    }
    const movedTo = (moved?.executions ?? []).map((e) => e.account);
    check(movedTo[0] === expired.body.id, `the first process ran on the expired account (${movedTo.join(', ')})`);
    check(movedTo.some((a) => a && a !== expired.body.id), `a sign-in failure moved the turn to another account, in the same chat (${movedTo.join(', ')})`);
    const after = (await api.get('/accounts')).body.find((a) => a.id === expired.body.id);
    check(after?.signInState === 'expired' && after.signedIn === false, `the expired account reads signed out (${after?.signInState})`);
    const authEvents = (await api.get('/accounts/events')).body;
    check(authEvents.some((e) => e.event === 'switch' && e.from === expired.body.id && e.reason === 'auth'), 'the switch is recorded with the reason auth');

    await page.goto('/accounts', 1500);
    await page.waitFor(`return document.body.innerText.toLowerCase().includes('sign-in expired')`, { label: 'the expired sign-in on the Accounts page' });
    check(await page.eval(`return [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Sign in again')) || document.body.innerText.toLowerCase().includes('sign in again')`), 'the page offers to sign in again');

    // ---------- the preferred account and the page's own fixes (C4, assistant-everything §6) ----------
    // Hold out is the card's button only: no card's menu offers it a second time
    check(
      await page.eval(`return [...document.querySelectorAll('.account-card')].every((c) => [...c.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? '').startsWith('Hold out')).length <= 1)`),
      'each card offers Hold out once',
    );
    await page.click('.account-card button', 'Use this account', 800);
    let prefSettings = null;
    for (let i = 0; i < 20; i++) {
      prefSettings = (await api.get('/accounts/settings')).body;
      if (prefSettings.preferred) break;
      await sleep(250);
    }
    check(typeof prefSettings?.preferred === 'string' && added.includes(prefSettings.preferred), `Use this account sets the preferred account (${prefSettings?.preferred})`);
    await page.waitFor(`return [...document.querySelectorAll('.account-card .badge-text')].some((b) => b.textContent === 'Preferred')`, { label: 'the Preferred tag on the chosen card' });
    const view = (await api.get('/overview')).body?.accounts;
    check(view?.settings?.preferred === prefSettings?.preferred, 'the overview serves the same preference in its account view');

    // Switching at the limit off: the fields that only apply to a switch are read-only
    await api.put('/accounts/settings', { rotateOnLimit: false });
    await page.waitFor(`return document.querySelector('.rotation-card .slider')?.getAttribute('aria-disabled') === 'true'`, { label: 'the threshold is read-only while switching is off' });
    check(await page.eval(`return document.body.innerText.includes('Applies when switching at the limit is on')`), 'the fields say when they apply');
    await api.put('/accounts/settings', { rotateOnLimit: true });

    // ---------- usage credits (t7 of docs/plans/limit-resume-and-credits.md) ----------
    // `fake-credits` answers `get_usage` with its five hours spent and its credits on: the `overage`
    // state, read with no turn. Its credits are never spent until the person says so on this page
    const paying = await api.post('/accounts/token', { kind: 'token', alias: 'e2e-credits', secret: 'fake-credits-e2e' });
    check(paying.status === 201, `an account with usage credits is added (${paying.status})`);
    added.push(paying.body.id);
    const read = await api.post(`/accounts/${paying.body.id}/refresh`);
    check(read.status === 200, `its usage is read (${read.status})`);
    const overage = (await api.get('/accounts')).body.find((a) => a.id === paying.body.id);
    check(overage?.limits?.state === 'exhausted' && overage.limits.creditsCover === true, `its spent plan is covered by its credits (${JSON.stringify(overage?.limits ?? null).slice(0, 300)})`);
    check(!(await api.get('/accounts/settings')).body.credits?.[paying.body.id], 'its credits are never spent by default');
    await page.goto('/accounts', 1500);
    await page.waitFor(`return [...document.querySelectorAll('.account-card')].some((c) => c.innerText.includes('e2e-credits') && c.innerText.includes('Using credits') && c.innerText.includes('Claudio never spends them'))`, { label: 'the card says the account is on credits, and that Claudio never spends them' });
    await page.select(`button[aria-label="Usage credits of e2e-credits"]`, 'As a last resort');
    await page.fill('input[aria-label="Monthly cap on the credits of e2e-credits"]', '10');
    await page.waitFor(`return document.querySelector('.rotation-card')?.innerText.includes('up to $10.00 a month')`, { label: 'the cap says what it means before it is saved' });
    await page.click('.rotation-card button[type=submit]', 'Save', 800);
    let creditsSaved = null;
    for (let i = 0; i < 20; i++) {
      creditsSaved = (await api.get('/accounts/settings')).body.credits?.[paying.body.id] ?? null;
      if (creditsSaved) break;
      await sleep(250);
    }
    check(creditsSaved?.use === 'last-resort' && creditsSaved?.capMinor === 1000, `the credits setting is saved per account, its cap in minor units (${JSON.stringify(creditsSaved)})`);
    await page.waitFor(`return [...document.querySelectorAll('.account-card')].some((c) => c.innerText.includes('e2e-credits') && c.innerText.includes('Claudio spends them as a last resort'))`, { label: 'the card says what Claudio may do with the credits' });
    await api.put('/accounts/settings', { credits: {} });

        // ---------- an orchestration task after it ----------
    // The expired mark keeps the account out of the choice, so the task's chat runs on another one.
    // The retry after an account ran out is guarded in core (orchestration-retry-account.test.ts):
    // a task cannot be made to fail on one account here
    const workspace = join(dirs.workspaceDir, 'e2e-accounts');
    mkdirSync(workspace, { recursive: true });
    const orch = await api.post('/orchestrations', {
      name: 'e2e-accounts-expired',
      objective: 'a task whose account cannot sign in',
      cwd: workspace,
      maxAttempts: 1,
      worktree: false,
      synthesize: false,
      tasks: [{ id: 'work', name: 'Work', prompt: 'FAKE-AUTH-EXPIRED-ACCOUNT\nsay: done' }],
    });
    check(orch.status === 201, `the orchestration is created (${orch.status})`);
    orchestrations.push(orch.body.id);
    let task = null;
    for (let i = 0; i < 80; i++) {
      task = (await api.get(`/orchestrations/${orch.body.id}`)).body?.tasks?.find((t) => t.id === 'work') ?? null;
      if (task?.status === 'done' || task?.status === 'completed' || task?.status === 'failed') break;
      await sleep(400);
    }
    check(task && task.status !== 'failed', `the task did not fail on the expired account (${task?.status}: ${JSON.stringify(task).slice(0, 1500)})`);
  } finally {
    for (const id of chats) {
      await api.post(`/chats/${id}/stop`).catch(() => {});
      for (let i = 0; i < 40; i++) {
        if ((await api.del(`/chats/${id}`).catch(() => ({ status: 0 }))).status === 200) break;
        await sleep(250);
      }
    }
    for (const id of orchestrations) {
      await api.post(`/orchestrations/${id}/stop`).catch(() => {});
      await api.del(`/orchestrations/${id}`).catch(() => {});
    }
    if (chatId) {
      await api.post(`/chats/${chatId}/stop`).catch(() => {});
      for (let i = 0; i < 40; i++) {
        if ((await api.del(`/chats/${chatId}`).catch(() => ({ status: 0 }))).status === 200) break;
        await sleep(250);
      }
    }
    for (const id of added) await api.del(`/accounts/${id}`).catch(() => {});
    await api.put('/accounts/settings', settings).catch(() => {});
  }
};
