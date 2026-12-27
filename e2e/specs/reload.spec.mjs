// A page left open across a deploy: the server says in every `stream.hello` which version it runs,
// and a page built for another one offers a reload — and never takes it on its own, because a
// half-written message is worth more than being current.
//
// The harness has one server and one build, so a deploy is faked in the page instead: a script
// that runs before the app wraps `EventSource` and rewrites the version in the hello it hears.

const NEXT = '99.0.0';

// Every listener for `stream.hello` gets the same event with another version in it. Statics such
// as `EventSource.CLOSED`, which the feed reads, come with the subclass.
const FAKE_DEPLOY = `(() => {
  const Native = window.EventSource;
  window.EventSource = class extends Native {
    addEventListener(type, listener, options) {
      if (type !== 'stream.hello') return super.addEventListener(type, listener, options);
      return super.addEventListener(type, (event) => {
        const hello = JSON.parse(event.data);
        hello.version = ${JSON.stringify(NEXT)};
        listener.call(this, new MessageEvent(type, { data: JSON.stringify(hello), lastEventId: event.lastEventId }));
      }, options);
    }
  };
})();`;

const BANNER = '[data-testid=reload-banner]';

export default async ({ page, api, check }) => {
  // The build and the server come from the same release: nothing to offer
  const controller = new AbortController();
  const res = await fetch(`${api.baseUrl}/api/events`, { signal: controller.signal });
  const first = new TextDecoder().decode((await res.body.getReader().read()).value);
  controller.abort();
  const version = /"version":"([^"]+)"/.exec(first)?.[1];
  check(Boolean(version), `stream.hello names the server's version: ${first.slice(0, 200)}`);

  await page.goto('/', 1500);
  await page.waitFor(`return document.querySelector('main')?.innerText.trim().length > 10`, { label: 'home page' });
  const quiet = await page.eval(`return !document.querySelector(${JSON.stringify(BANNER)})`);
  check(quiet, 'a page built from the version the server runs offers no reload');

  const remove = await page.onNewDocument(FAKE_DEPLOY);
  try {
    await page.goto('/', 1500);
    const shown = await page.waitFor(`return (document.querySelector(${JSON.stringify(BANNER)})?.innerText ?? '').includes(${JSON.stringify(NEXT)})`, { label: 'the reload banner' });
    check(shown, 'a hello with another version shows the reload banner, naming the version');
    const role = await page.eval(`return document.querySelector(${JSON.stringify(BANNER)})?.getAttribute('role')`);
    check(role === 'status', `the banner is announced politely, without taking focus (${role})`);
    const violations = await page.axe({ include: BANNER });
    check(violations.length === 0, `the banner has accessibility violations: ${JSON.stringify(violations)}`);

    // Left alone, the page stays: whatever is in the composer survives
    await page.eval(`window.__claudioStay = true; return true`);
    await page.sleep(2500);
    const stayed = await page.eval(`return window.__claudioStay === true`);
    check(stayed, 'the page never reloads on its own');

    // Dismissed, it stays away for that version
    await page.click(`${BANNER} button[aria-label]`);
    const gone = await page.eval(`return !document.querySelector(${JSON.stringify(BANNER)})`);
    check(gone, 'the banner can be dismissed');

    // Pressed, it reloads (through the service worker when one controls the page)
    await page.goto('/', 1500);
    await page.waitFor(`return !!document.querySelector(${JSON.stringify(BANNER)})`, { label: 'the reload banner again' });
    await page.eval(`window.__claudioStay = true; return true`);
    await page.click(`${BANNER} .btn-primary`);
    const reloaded = await page.waitFor(`return window.__claudioStay === undefined && document.readyState === 'complete'`, { label: 'the page to reload' });
    check(reloaded, 'Reload reloads the page');
  } finally {
    await remove();
  }

  // ---- A lazy page whose file the deploy removed ----
  // The Usage chunk answering 404 is what a page built before a deploy meets: its import points at a
  // file the new build no longer has, and the server says so (a blocked request would be an aborted
  // one, which offers nothing; see the dashboard below). The route stands in with a page that says so and offers the
  // reload itself, instead of the app breaking; the banner steps aside while that page shows (one
  // Reload on the screen), and comes back on the next page, since the offer stands.
  await page.goto('/', 1500);
  // The block makes the console report the failed load; what came before it is checked here instead
  const earlier = page.takeErrors();
  check(earlier.length === 0, `console errors before the block:\n  ${earlier.join('\n  ')}`);
  const unblock = await page.answerUrls(['*/assets/Usage-*.js'], 404);
  try {
    await page.goto('/usage', 1500);
    const stale = await page.waitFor(`return (document.querySelector('main')?.innerText ?? '').includes('This page belongs to an older version of Claudio')`, { label: 'the stale page' });
    check(stale, 'a missing chunk renders the stale page instead of breaking');
    const reloads = await page.eval(`return { page: !!document.querySelector('main .btn-primary'), banner: !!document.querySelector(${JSON.stringify(BANNER)}) }`);
    check(reloads.page && !reloads.banner, `the stale page offers the one Reload and the banner steps aside (${JSON.stringify(reloads)})`);
    const shell = await page.eval(`return !!document.querySelector('.sidebar')`);
    check(shell, 'the rest of the app keeps working around the missing page');
    // Inside the app, not a new document: the offer the missing chunk raised is still in memory
    await page.click('.sidebar a.brand', undefined, 800);
    const banner = await page.waitFor(`return document.querySelector(${JSON.stringify(BANNER)})?.innerText ?? ''`, { label: 'the reload banner on the next page' });
    check(banner.includes('Claudio was updated.'), `the missing chunk's offer comes back as the banner on the next page: ${banner}`);
  } finally {
    await unblock();
  }
  page.takeErrors();

  // ---- Widget chunks that never arrive ----
  // What failed mesh-channel.spec.mjs once: the page navigated away while the dashboard was loading
  // its widgets, the browser aborted those imports, and each widget's error boundary caught one
  // "Failed to fetch dynamically imported module", which React logs. Vite also raised
  // `vite:preloadError` for each, which offered "Claudio was updated" though nothing was. Blocking
  // the widgets' files stands in for the abort: every widget cell says it could not be shown, the
  // console stays clean, and no reload is offered, since the files are still on the server.
  await page.goto('/', 0);
  const widgetFiles = ['*/assets/pulse-*.js', '*/assets/live-*.js', '*/assets/machine-*.js', '*/assets/forYou-*.js'];
  const unblockWidgets = await page.blockUrls(widgetFiles);
  try {
    page.takeErrors();
    await page.goto('/', 0);
    const failed = await page.waitFor(`return (document.querySelector('main')?.innerText ?? '').includes('widget could not be shown')`, { label: 'the widget cells that could not load' });
    check(failed, 'a widget whose code never arrived says so in its own cell');
    // Past the retry and the check of the file, so a wrong offer would have had time to show
    await page.sleep(1500);
    const banner = await page.eval(`return !!document.querySelector(${JSON.stringify(BANNER)})`);
    check(!banner, 'an aborted widget import does not offer a reload: its file is still there');
    const widgetErrors = page.takeErrors();
    check(widgetErrors.length === 0, `aborted widget imports reach the console:\n  ${widgetErrors.join('\n  ')}`);
  } finally {
    await unblockWidgets();
  }
  page.takeErrors();

  // ---- A warm-up that fails ----
  // The shell loads the Chats code ahead of a visit, once the browser is idle. That load can fail
  // for reasons that say nothing about the build: the service worker answering it may be stopped
  // with the request in flight (docs/plans/e2e-blank-page.md), which aborts it. Nobody is waiting
  // for that code yet, so its failure must not reach the console as an uncaught error (which failed
  // reviews.spec.mjs at random); a visit to Chats loads it again and handles a real failure itself.
  // Blocking the file stands in for the abort (of the file itself or, as the worker's is, of one of
  // the files it imports from the worker's shell).
  await page.goto('/', 0);
  const chats = await page.waitFor(
    `return performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname).find((p) => /^\\/assets\\/Chats-[\\w-]+\\.js$/.test(p)) ?? null`,
    { label: 'the shell warming the Chats code up' },
  );
  const unblockChats = await page.blockUrls([`*${chats}`]);
  try {
    await page.goto('/', 0);
    await page.waitFor(`return document.querySelector('main')?.innerText.trim().length > 10`, { label: 'home page with the Chats code blocked' });
    // Idle callbacks run in the order they were asked for, so once this one ran the shell's warm-up
    // has started; the same import, settled here, settles the shell's in the same task
    const settled = await page.eval(`return new Promise((resolve) => requestIdleCallback(() => import(${JSON.stringify(chats)}).then(() => 'loaded', () => 'failed').then(resolve), { timeout: 6000 }))`);
    check(settled === 'failed', `the blocked Chats code failed to load (${settled})`);
    const warmErrors = page.takeErrors();
    check(warmErrors.length === 0, `a failed warm-up reaches the console:\n  ${warmErrors.join('\n  ')}`);
  } finally {
    await unblockChats();
  }
  page.takeErrors();

  // ---- A page whose module graph never loads ----
  // What the CI's blank pages were: the worker went away with the entry's preloaded chunks in flight,
  // the browser aborted them, and the entry never ran (docs/plans/e2e-blank-page.md). A chunk of the
  // entry that fails to load stands in for it here. The boot guard reloads once and then, the chunk
  // still failing, says the app could not start, rather than reloading again or staying blank.
  await page.goto('/', 1500);
  const countDocuments = await page.onNewDocument(`sessionStorage.setItem('e2e-documents', String(Number(sessionStorage.getItem('e2e-documents') ?? 0) + 1))`);
  const unblockEntry = await page.blockUrls(['*/assets/api-*.js']);
  try {
    await page.eval(`sessionStorage.removeItem('e2e-documents'); sessionStorage.removeItem('claudio:boot-retry'); return true`);
    await page.goto('/', 0);
    const fallback = await page.waitFor(`return document.querySelector('#root .boot-failed')?.innerText ?? ''`, { label: 'the boot fallback' });
    check(fallback.includes('Claudio could not start') && fallback.includes('Reload'), `a page whose bundle never ran says so and offers a reload: ${fallback}`);
    check((await page.eval(`return document.querySelector('#root .boot-failed')?.getAttribute('role')`)) === 'alert', 'the fallback is announced');
    // Long enough for a third document to have started if the guard looped
    await page.sleep(1500);
    const documents = await page.eval(`return Number(sessionStorage.getItem('e2e-documents'))`);
    check(documents === 2, `the blank page reloaded itself once and then stopped (${documents} documents)`);
  } finally {
    await unblockEntry();
    await countDocuments();
  }
  await page.click('#root .boot-failed .btn-primary', undefined, 0);
  await page.waitFor(`return (document.querySelector('main')?.innerText.trim().length ?? 0) > 10`, { label: 'the app after Reload' });
  check((await page.eval(`return sessionStorage.getItem('claudio:boot-retry')`)) === null, 'a page that booted forgets the retry');
  page.takeErrors();
};
