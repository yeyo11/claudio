// For you (docs/for-you-screen.md; decisions 7.1–7.5 of docs/design-system/mesh-previews/decisions.md):
// what waits for the person across every project, as a tab of Tasks with its count, and as a widget on
// Home. Two items of a project that is not shared wait: one in review with nothing working on it, one
// waiting for an approval. The tab groups them by reason (the default), by project and by time; a row
// says one reason and offers its action and "Snooze"; snoozing hides it with Undo in the toast, and the
// count drops. On a phone the rows keep 44 px targets.
import { seedProject } from './memory-seed.mjs';

export default async ({ page, api, check, dirs }) => {
  const project = await seedProject({ api, check, dirs }, 'e2e-for-you');
  const pid = project.id;
  const item = async (title, status) => {
    const made = await api.post(`/projects/${pid}/work-items`, { title, type: 'task', status: 'todo' });
    check(made.status === 201, `${title} was created (${made.status})`);
    if (status !== 'todo') {
      const moved = await api.post(`/work-items/${made.body.id}/move`, { status });
      check(moved.status === 200, `${title} moved to ${status} (${moved.status} ${JSON.stringify(moved.body)})`);
    }
    return made.body;
  };
  const rows = () => page.eval(`return [...document.querySelectorAll('.for-you-row')].map((r) => r.querySelector('.for-you-title')?.textContent ?? '')`);
  /** The list once the click has reached the server, or as it stands after 10 s for the check to say */
  const settled = async (done) => {
    for (let tries = 0; ; tries++) {
      const list = (await api.get('/for-you')).body;
      if (done(list) || tries === 50) return list;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  try {
    const review = await item('Review the date parser', 'in_review');
    const forYou = (await api.get('/for-you')).body;
    const entry = forYou.entries.find((e) => e.item?.id === review.id);
    check(entry?.reasons.some((r) => r.kind === 'review') && entry.key === `item:${review.id}`, `the item in review waits for the person (${JSON.stringify(entry?.reasons)})`);

    // ---------- the tab of Tasks, with its count (7.1 C, 7.5 A) ----------
    await page.goto('/tasks', 1500);
    await page.waitFor(`return [...document.querySelectorAll('.workitem-views [role=radio]')].some((b) => b.textContent.startsWith('For you'))`, { label: 'the For you view' });
    // The tab is drawn before the list answers: its count comes with the answer
    const count = await page.waitFor(`return [...document.querySelectorAll('.workitem-views [role=radio]')].find((b) => b.textContent.startsWith('For you'))?.querySelector('.segment-count')?.textContent`, { label: 'the count on the For you view' });
    check(count !== null && Number(count) >= 1, `the view carries the count (${count})`);
    await page.click('.workitem-views [role=radio]', 'For you', 1000);
    await page.waitFor(`return location.pathname === '/tasks/for-you' && document.querySelectorAll('.for-you-row').length >= 1`, { label: 'the For you list' });
    check((await rows()).includes('Review the date parser'), 'the item in review is listed');

    // Grouped by reason by default: the heading is the action owed
    const headings = await page.eval(`return [...document.querySelectorAll('.for-you-group-label')].map((h) => h.textContent)`);
    check(headings.some((h) => h.startsWith('Review')), `grouped by the action owed (${JSON.stringify(headings)})`);
    const tagOf = () => page.eval(`return [...document.querySelectorAll('.for-you-row')].find((r) => r.textContent.includes('Review the date parser'))?.querySelector('.for-you-reason')?.textContent ?? null`);
    check((await tagOf()) === null, 'under a group named by the reason, the row does not repeat it');
    await page.shot('for-you-by-reason');

    // By project, where the row says its reason, then by time: one list with no heading
    await page.click('.for-you-grouping [role=radio]', 'Project', 500);
    await page.waitFor(`return [...document.querySelectorAll('.for-you-group-label')].some((h) => h.textContent.includes('e2e-for-you'))`, { label: 'grouped by project' });
    const tag = await tagOf();
    check(tag === 'Review', `one reason labels the row (${tag})`);
    check(new URLSearchParams(await page.eval('return location.search')).get('group') === 'project', 'the grouping is in the address');
    await page.click('.for-you-grouping [role=radio]', 'Time', 500);
    await page.waitFor(`return document.querySelectorAll('.for-you-group-label').length === 0 && document.querySelectorAll('.for-you-row').length >= 1`, { label: 'one list by time' });

    // ---------- snooze, and undo (7.4) ----------
    const before = (await api.get('/for-you')).body.total;
    await page.realClick('.for-you-row .for-you-snooze', 400);
    await page.waitFor(`return !!document.querySelector('[role=menu]')`, { label: 'the snooze menu' });
    await page.click('[role=menu] [role=menuitem]', 'Until tomorrow', 800);
    const snoozed = await settled((list) => list.snoozed >= 1);
    check(snoozed.total === before - 1 && snoozed.snoozed >= 1, `the row is snoozed (${before} → ${snoozed.total}, ${snoozed.snoozed} snoozed)`);
    await page.waitFor(`return !!document.querySelector('.toast-action')`, { label: 'Undo in the toast' });
    await page.click('.toast-action', 'Undo', 800);
    const back = await settled((list) => list.snoozed === 0);
    check(back.total === before && back.snoozed === 0, `Undo brings it back (${back.total}, ${back.snoozed} snoozed)`);

    // ---------- Home: the widget (7.1 A) ----------
    await page.goto(`/?project=${pid}`, 1500);
    await page.waitFor(`return !!document.querySelector('.for-you-widget .for-you-row')`, { label: 'the For you widget on Home' });
    check((await page.text('.for-you-widget')).includes('Review the date parser'), 'the widget lists what waits in this project');

    // ---------- a phone: 44 px targets ----------
    await page.viewport(390, 844);
    await page.goto('/tasks/for-you', 1500);
    await page.waitFor(`return document.querySelectorAll('.for-you-row').length >= 1`, { label: 'the list on a phone' });
    const small = await page.eval(
      `return [...document.querySelectorAll('.for-you-row a.for-you-open, .for-you-row .btn')].filter((el) => el.offsetParent && el.getBoundingClientRect().height < 44).map((el) => el.textContent.trim())`,
    );
    check(small.length === 0, `phone targets are at least 44 px (${JSON.stringify(small)})`);
    await page.shot('for-you-phone');
  } finally {
    await page.viewport(1440, 900);
    await api.del(`/projects/${pid}`).catch(() => {});
  }
};
