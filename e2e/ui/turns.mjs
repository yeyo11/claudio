// The chat's steps view folds a finished turn into one line (docs/plans/chat-3d-steps.md §1.4), so a
// spec that reads a step of a finished turn opens its fold first. A chat still on its turn, a failed
// turn and an interrupted one are open already, and for them this does nothing.

/**
 * Opens every folded turn in the list and waits until none is left. A turn that opens can bring
 * another fold into the virtualised window, so it loops until a pass finds nothing to press.
 */
export async function openTurns(page, { timeout = 10_000 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const pressed = await page.eval(`
      const folds = [...document.querySelectorAll('.turn-fold[aria-expanded=false]')];
      folds.forEach((b) => b.click());
      return folds.length;`);
    if (pressed === 0) return;
    await page.waitFor(`return document.querySelectorAll('.turn-fold[aria-expanded=false]').length === 0 || document.querySelectorAll('.turn-fold[aria-expanded=false]').length < ${pressed}`, {
      timeout: Math.max(1000, end - Date.now()),
      label: 'the folded turns to open',
    });
    if (Date.now() > end) throw new Error('a turn would not stay open');
  }
}

/** The steps of the chat as a spec reads them: kind, state and title, in order */
export function readSteps(page) {
  return page.eval(`return [...document.querySelectorAll('.transcript .msg-step[data-step-kind]')].map((s) => ({
    kind: s.dataset.stepKind,
    state: s.dataset.stepState,
    title: s.querySelector('.step-title')?.textContent.trim() ?? '',
    facts: s.querySelector('.step-facts')?.textContent.trim() ?? '',
  }))`);
}

/**
 * `page.waitFor` that opens any folded turn on each poll: for what sits inside a turn that ended
 * while the spec was not looking, so no fixed place in the spec is right to open it.
 */
export function waitInTurns(page, body, options) {
  return page.waitFor(`document.querySelectorAll('.turn-fold[aria-expanded=false]').forEach((b) => b.click());${body}`, options);
}
