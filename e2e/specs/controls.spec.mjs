// Themed controls from the keyboard: a Select inside a dialog owns Escape, the Combobox is driven
// with arrows and Enter, and the number stepper clamps to its range.
// The fake Claude is the one agent, so a New chat starts on Claude and its models
export const fakeCli = true;

const openListbox = `return !!document.querySelector('[role=listbox]')`;

export default async ({ page, api, check }) => {
  // Escape closes the open menu first, and only then the dialog around it
  await page.goto('/settings/claude-code/files', 1500);
  await page.click('button', 'New file', 800);
  await page.click('[role=dialog] .select-trigger', undefined, 500);
  await page.waitFor(openListbox, { label: 'template menu open inside the dialog' });
  await page.key('Escape');
  await page.waitFor(`return !(() => { ${openListbox} })()`, { label: 'Escape closes the select menu' });
  check(await page.eval(`return !!document.querySelector('[role=dialog]')`), 'the dialog stays open behind it');
  await page.key('Escape');
  await page.waitFor(`return !document.querySelector('[role=dialog]')`, { label: 'second Escape closes the dialog' });

  // Combobox: arrows walk the suggestions, Enter picks, typing filters, Escape closes
  await page.goto('/chats/new', 1200);
  await page.click('.composer-status', undefined, 400);
  await page.focus('input[aria-label="Model"]');
  await page.key('ArrowDown');
  await page.waitFor(openListbox, { label: 'model suggestions open' });
  // The list is the fake CLI's `initialize` (default, opus, sonnet, haiku); a "Loading models…" row stands in until it arrives
  await page.waitFor(`return document.querySelectorAll('[role=listbox] [role=option]').length > 0`, { label: "the CLI's models listed" });
  await page.key('ArrowDown');
  await page.key('ArrowDown');
  await page.key('Enter');
  check((await page.eval(`return document.querySelector('input[aria-label="Model"]').value`)) === 'opus', 'arrows + Enter pick the second suggestion');
  check(!(await page.eval(openListbox)), 'picking closes the list');
  await page.eval(`const i=document.querySelector('input[aria-label="Model"]');i.select();return true`);
  await page.type('son');
  // The list filters as the input changes: read it once it has
  const options = await page.waitFor(`const o = [...document.querySelectorAll('[role=listbox] [role=option]')].map(o=>o.textContent); return o.length === 1 ? o : null`, {
    label: 'typing filters the suggestions to one',
  });
  // An option reads as the alias or, once the CLI has named it, as its label ("Sonnet 5"): one option, and a Sonnet
  check(options.length === 1 && /^sonnet/i.test(options[0]), `typing filters the suggestions (got ${options.join(',')})`);
  await page.key('Escape');
  await page.waitFor(`return !(() => { ${openListbox} })()`, { label: 'Escape closes the suggestions' });
  check((await page.eval(`return document.querySelector('input[aria-label="Model"]').value`)) === 'son', 'free text is kept');

  // Number stepper clamps to its max
  await page.goto('/orchestration', 1200);
  await page.click('button', 'New orchestration', 600);
  const maxTasks = `return [...document.querySelectorAll('.field')].find(f=>f.textContent.startsWith('Max tasks')).querySelector('input').value`;
  const before = Number(await page.eval(maxTasks));
  await page.eval(`[...document.querySelectorAll('.field')].find(f=>f.textContent.startsWith('Max tasks')).querySelector('[aria-label=Increase]').click();return true`);
  await page.waitFor(`return Number((() => { ${maxTasks} })()) === ${Math.min(before + 1, 12)}`, { label: 'the + stepper increments' });
  for (let i = 0; i < 15; i++) await page.eval(`[...document.querySelectorAll('.field')].find(f=>f.textContent.startsWith('Max tasks')).querySelector('[aria-label=Increase]').click();return true`);
  // Held at 12 after 15 more presses: a press past the maximum would show 13 or more at once
  await page.waitFor(`return Number((() => { ${maxTasks} })()) === 12`, { label: 'the stepper stops at the maximum' });
};
