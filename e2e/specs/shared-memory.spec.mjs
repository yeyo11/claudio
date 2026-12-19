// A project's decisions in the journal (docs/mesh-shared-memory.md; decisions 9.1 C, 9.3 B and 9.4 of
// docs/design-system/mesh-previews/decisions.md), on a project that is not shared, where a decision
// binds when it is written: a decision written with "Add structure" reads on the timeline (title,
// status, a fold with what was decided, the context and the options rejected); "Replace it with another" writes a
// decision that supersedes it, and the old one folds under the new one; a chat's draft for the journal
// is proposed as a decision. Approving and withdrawing need a shared project, which needs the real
// daemon's op log: the core's tests drive them (packages/core/test/shared-projects.test.ts).
import { seedProject } from './memory-seed.mjs';

export default async ({ page, api, check, dirs }) => {
  const project = await seedProject({ api, check, dirs }, 'e2e-shared-memory');
  const pid = project.id;
  const journal = async () => (await api.get(`/projects/${pid}/journal`)).body.entries;
  try {
    await page.goto(`/?project=${pid}&view=memory`, 1500);
    await page.waitFor(`return !!document.querySelector('.memory-intro .btn')`, { label: 'the Memory tab' });

    // ---------- a decision with its structure (9.4: free text, then "Add structure") ----------
    await page.click('.memory-intro .btn', 'Add to the journal', 500);
    await page.fill('.dialog textarea', 'The glyph of its kind inside the monogram');
    await page.click('.dialog .journal-form-structure', 'Add structure', 300);
    check((await page.eval(`return document.querySelectorAll('.dialog .journal-form textarea')[1]?.value ?? null`)) === 'The glyph of its kind inside the monogram', 'the free text carries over to Decided');
    await page.fill('.dialog .journal-form input', 'Device marks carry their kind');
    await page.fill('.dialog .journal-form textarea', 'Two PCs looked alike with initials alone');
    await page.click('.dialog .journal-form-add-option', 'Add another', 200);
    await page.fill('.dialog .journal-form-option input', 'Colour only');
    await page.shot('memory-decision-form');
    await page.click('.dialog-foot .btn-primary', 'Add', 800);
    let entries = [];
    for (let i = 0; i < 30 && !entries.some((e) => e.decision?.title === 'Device marks carry their kind'); i++) {
      await page.sleep(200);
      entries = await journal();
    }
    const first = entries.find((e) => e.decision?.title === 'Device marks carry their kind');
    check(first?.status === 'approved' && first.decision.rejected[0]?.option === 'Colour only' && first.decision.context.startsWith('Two PCs'), `the decision has its structure (${JSON.stringify(first?.decision)})`);

    // On the timeline (9.1 C): the title and its status, with what was decided, the context and the
    // options rejected in its fold
    await page.waitFor(`return [...document.querySelectorAll('.journal-list .decision-card-title')].some((h) => h.textContent === 'Device marks carry their kind')`, { label: 'the decision on the timeline' });
    await page.click('.journal-list .decision-more button', 'See what was decided and why', 300);
    const fold = await page.text('.journal-list .decision-more');
    check(fold.includes('The glyph of its kind inside the monogram') && fold.includes('Two PCs') && fold.includes('Colour only'), `the fold says what was decided, why and what was rejected (${fold.replaceAll('\n', ' | ')})`);

    // ---------- one that replaces it: the old one folds under the new one (9.3 B) ----------
    // In a project that is not shared it binds at once, so the action says replace, not propose
    await page.click('.journal-list .decision-supersede', 'Replace it with another', 500);
    check((await page.text('[role=dialog]')).includes('Replaces “Device marks carry their kind”, which stays'), 'the form names the decision it replaces');
    await page.fill('.dialog textarea', 'Device marks carry their kind and their hue');
    await page.click('.dialog-foot .btn-primary', 'Add', 800);
    for (let i = 0; i < 30; i++) {
      entries = await journal();
      if (entries.find((e) => e.id === first.id)?.status === 'superseded') break;
      await page.sleep(200);
    }
    check(entries.find((e) => e.id === first.id)?.status === 'superseded', 'the first decision is superseded');
    await page.waitFor(`return !!document.querySelector('.journal-list .decision-replaced')`, { label: 'the replaced decision folded under the new one' });
    const titles = await page.eval(`return [...document.querySelectorAll('.journal-list > .journal-day .journal-entry > .decision-card .decision-card-title')].map((h) => h.textContent)`);
    check(!titles.includes('Device marks carry their kind'), `the old decision is not in the timeline itself (${JSON.stringify(titles)})`);
    check((await page.text('.journal-list .decision-replaced')).includes('Replaces 1 earlier decision'), 'the fold says how many it replaces');
    await page.shot('memory-decision-replaced');

    // ---------- a phone: the decision as a journal card, 44 px actions ----------
    await page.viewport(390, 844);
    await page.goto(`/?project=${pid}&view=memory&section=journal`, 1500);
    await page.waitFor(`return document.querySelectorAll('.journal-card.is-decision').length >= 1`, { label: 'the decision cards on a phone' });
    const small = await page.eval(`return [...document.querySelectorAll('.journal-card .decision-actions .btn')].filter((el) => el.offsetParent && el.getBoundingClientRect().height < 44).map((el) => el.textContent.trim())`);
    check(small.length === 0, `phone targets are at least 44 px (${JSON.stringify(small)})`);
    await page.shot('memory-decision-phone');
  } finally {
    await page.viewport(1440, 900);
    await api.del(`/projects/${pid}`).catch(() => {});
  }
};
