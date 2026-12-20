// What a chat's agent scheduled, and why a turn started when nobody wrote (docs/scheduled-turns.md),
// against the fake CLI: one turn schedules a one-shot job due in a few seconds and a recurring one.
// The strip over the composer counts both; the one-shot fires while the page watches, and its row
// ("Scheduled task fired") appears live before the answer it started; Cancel on the recurring one
// sends the agent the request, the agent deletes it with CronDelete and the strip goes. A Monitor's
// event then opens a turn of its own, drawn as "Monitor event". A reload keeps the rows.
//
// The fake's `cron:`, `crondelete:` and `monitor:` steps (e2e/fake-cli/README.md) play what CLI
// 2.1.334 streams and writes.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

export const fakeCli = true;
export const timeout = 120_000;

const KEY = 'SCHEDULED-TURNS';
const MONITOR = 'SCHEDULED-MONITOR';
// Half an hour away whenever the spec runs. The fake lists a recurring job and never fires it, so one
// that came due meanwhile (`*/30` at 10:29:55) would be taken as what started the one-shot's turn
const RECURRING = `${(new Date().getMinutes() + 30) % 60} * * * *`;

export default async ({ page, api, check, dirs, fakeCli: fake }) => {
  const savedScripts = existsSync(fake.scripts) ? readFileSync(fake.scripts, 'utf8') : null;
  writeFileSync(
    fake.scripts,
    JSON.stringify({
      '@transcript': true,
      [KEY]: ['cron: in 8 | Say exactly: tick', `cron: ${RECURRING} | check the deploy`, 'say: Both are scheduled.'].join('\n'),
      [MONITOR]: ['monitor: 2 | Tick counter | tick 1', 'say: Watching.'].join('\n'),
    }),
  );
  let chatId = null;

  const strip = () =>
    page.eval(`
      const strip = document.querySelector('.chat-scheduled');
      return {
        shown: !!strip,
        count: strip?.querySelector('.chat-branches-count')?.textContent.trim() ?? '',
        rows: [...document.querySelectorAll('.chat-scheduled-row')].map((r) => ({
          job: r.dataset.job,
          prompt: r.querySelector('.chat-scheduled-prompt')?.textContent.trim() ?? '',
          mono: r.querySelector('.chat-scheduled-facts .mono')?.textContent.trim() ?? '',
          state: r.querySelector('.chat-scheduled-cancel')?.dataset.state ?? '',
        })),
      };`);

  try {
    await page.viewport(1440, 900);
    await page.goto('/', 800);
    const res = await api.post('/chats', { prompt: `${KEY}: remind me in a moment`, cwd: dirs.workspaceDir });
    check(res.status === 201, `the chat started (${res.status} ${JSON.stringify(res.body)})`);
    chatId = res.body.id;
    await page.goto(`/chats/${chatId}`, 1200);
    await page.waitFor(`return !!document.querySelector('.composer [data-composer-input]')`, { label: 'the chat page' });

    // ---- the strip counts what is pending, folded to a line ----
    await page.waitFor(`return document.querySelector('.chat-scheduled .chat-branches-count')?.textContent.trim() === '2 scheduled turns'`, {
      label: 'the strip counts two scheduled turns',
      timeout: 15_000,
    });
    await page.click('.chat-scheduled .chat-branches-bar');
    await page.waitFor(`return document.querySelectorAll('.chat-scheduled-row').length === 2`, { label: 'the list opens with a row per job' });
    let seen = await strip();
    const recurring = seen.rows.find((r) => r.prompt === 'check the deploy');
    check(recurring?.mono === RECURRING, `the recurring job shows its cron as a literal (${JSON.stringify(seen.rows)})`);
    check(!!(await page.eval(`return document.querySelector('.chat-scheduled-rule')?.textContent.includes('until')`)), 'the list says until when Claudio keeps the chat for them');

    // ---- the one-shot fires: its row appears live, before the answer it started ----
    // The row of the job just fired, found by its prompt: an earlier step's schedule row (the
    // recurring "check the deploy") can sit above it in the transcript.
    const FIRED = `[...document.querySelectorAll('.transcript .notice.is-schedule[data-schedule="fired"]')].find((n) => n.querySelector('.notice-detail')?.textContent.trim() === 'Say exactly: tick')`;
    await page.waitFor(`return !!(${FIRED})`, {
      label: 'the fired row for the one-shot appears without a reload',
      timeout: 30_000,
    });
    const ORDER = `
      const fired = ${FIRED};
      const nodes = [...document.querySelectorAll('.transcript .notice.is-schedule, .transcript .msg')];
      const row = nodes.indexOf(fired);
      const reply = nodes.findIndex((n) => n.textContent.includes('Fired: Say exactly: tick'));
      const o = { row, reply, label: fired?.querySelector('.notice-label')?.textContent.trim(), detail: fired?.querySelector('.notice-detail')?.textContent.trim() };`;
    const order = await page.eval(`${ORDER} return o;`);
    check(order.label === 'Scheduled task fired' && order.detail === 'Say exactly: tick', `the row names the cause and the prompt (${JSON.stringify(order)})`);
    await page.waitFor(`return [...document.querySelectorAll('.transcript .msg')].some((n) => n.textContent.includes('Fired: Say exactly: tick'))`, { label: 'the answer the fire started' });
    await page.waitFor(`${ORDER} return o.row >= 0 && o.reply >= 0 && o.row < o.reply;`, { label: 'the fired row sits before the answer', timeout: 15_000 });
    await page.waitFor(`return document.querySelector('.chat-scheduled .chat-branches-count')?.textContent.trim() === '1 scheduled turn'`, { label: 'the fired one leaves the strip' });

    // ---- cancel: the agent is asked, deletes the job, and the strip goes ----
    await page.click('.chat-scheduled-row[data-job="c0ffee02"] .chat-scheduled-cancel');
    await page.waitFor(`return !document.querySelector('.chat-scheduled')`, { label: 'the strip leaves once the job is deleted', timeout: 20_000 });
    await page.waitFor(`return [...document.querySelectorAll('.transcript .sys-msg')].some((n) => n.textContent.includes('You cancelled a scheduled task') && n.textContent.includes('check the deploy'))`, {
      label: "the cancel request reads as the person's row, by its prompt",
    });
    const log = readFileSync(fake.log, 'utf8');
    check(log.includes('"event":"cron-deleted"') && log.includes('"job":"c0ffee02"'), 'the agent deleted the job with CronDelete');

    // ---- a Monitor's event opens a turn, drawn as what started it ----
    const sent = await api.post(`/chats/${chatId}/messages`, { text: `${MONITOR}: watch the counter` });
    check(sent.status < 300, `the monitor message went (${sent.status})`);
    await page.waitFor(`return [...document.querySelectorAll('.transcript .notice.is-monitor')].some((n) => n.querySelector('.notice-detail')?.textContent.trim() === 'tick 1')`, {
      label: "the Monitor's event appears without a reload",
      timeout: 30_000,
    });
    check((await page.eval(`return document.querySelector('.transcript .notice.is-monitor .notice-label')?.textContent.trim()`)) === 'Monitor event', 'the row says Monitor event');

    // ---- a reload keeps both rows ----
    await page.goto(`/chats/${chatId}`, 1500);
    await page.waitFor(`return !!document.querySelector('.transcript .notice.is-schedule[data-schedule="fired"]') && !!document.querySelector('.transcript .notice.is-monitor')`, {
      label: 'both rows after a reload',
    });
    seen = await strip();
    check(!seen.shown, 'nothing is pending after a reload, so there is no strip');
  } finally {
    if (chatId) {
      await api.post(`/chats/${chatId}/stop`).catch(() => {});
      for (let i = 0; i < 40; i++) {
        if ((await api.del(`/chats/${chatId}`).catch(() => ({ status: 0 }))).status === 200) break;
        await page.sleep(250);
      }
    }
    if (savedScripts === null) rmSync(fake.scripts, { force: true });
    else writeFileSync(fake.scripts, savedScripts);
  }
};
