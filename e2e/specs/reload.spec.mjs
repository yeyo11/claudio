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

/** Polls `probe` in the spec's own process until it is truthy */
async function until(probe, label, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Waits until the page's HEAD probes (`heads`, from `abortUrls`) have each had their answer, and a task after */
async function probesAnswered(page, heads, files) {
  await until(() => heads().length > 0, 'the page to ask the server whether the file is gone');
  const asked = heads().length;
  await page.waitFor(`return performance.getEntriesByType('resource').filter((e) => e.initiatorType === 'fetch' && ${files}.test(e.name)).length >= ${asked}`, { label: `the answers to the ${asked} HEAD probe(s)` });
  await page.eval(`return new Promise((resolve) => setTimeout(() => resolve(true), 0))`);
  return asked;
}

export default async ({ page, api, check, dirs }) => {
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

  // ---- A route whose import was aborted, and a panel whose code did not load ----
  // The web-and-tests review's M1 and M2: an aborted route import is no deploy, so the page says it did
  // not load, with the Reload, and never that it belongs to an older version; the bell's panel says it
  // did not load instead of opening onto nothing.
  await page.goto('/', 1500);
  page.takeErrors();
  const route = await page.abortUrls(['*/assets/Usage-*.js', '*/assets/NotificationPanel-*.js', '*/assets/Controls-*.js']);
  try {
    await page.goto('/usage', 1500);
    await page.waitFor(`return (document.querySelector('main')?.innerText ?? '').includes('This page did not load')`, { label: 'the page that did not load' });
    await probesAnswered(page, route.heads, String.raw`/\/assets\/Usage-/`);
    const words = await page.eval(`return document.querySelector('main')?.innerText ?? ''`);
    check(words.includes('Its code did not load. Reload to try again.') && !words.includes('older version') && !words.includes('was updated'), `an aborted route claims no update: ${words.slice(0, 300)}`);
    check(await page.eval(`return !!document.querySelector('main .btn-primary')`), 'and offers the Reload');
    await page.click('.bell', undefined, 600);
    const panel = await page.waitFor(`return document.querySelector('[data-testid=notif-panel-gone]')?.innerText ?? ''`, { label: "the bell's panel that did not load" });
    check(panel.includes('This panel did not load') && panel.includes('Reload'), `the bell's panel says so, with the Reload: ${panel}`);
    await page.press('Escape');
    await page.waitFor(`return !document.querySelector('[data-testid=notif-panel-gone]')`, { label: "the bell's failed panel closed" });
    check(await page.eval(`return document.activeElement?.classList.contains('bell') ?? false`), 'Escape hands focus back to the bell, as the working panel does');
    // A chat's composer options, a new document so their chunk was never loaded: a line says the
    // defaults apply. They open from the status line under a chat's composer (/chats/new has options of
    // its own, in its bundle)
    const chat = await api.post('/chats', { prompt: 'Read the README', cwd: dirs.workspaceDir });
    check(chat.status === 201, `a chat to open the options of: ${JSON.stringify(chat.body)}`);
    await page.goto(`/chats/${chat.body.id}`, 1500);
    await page.click('.composer-status', undefined, 600);
    const options = await page.waitFor(`return document.querySelector('[data-testid=options-gone]')?.innerText ?? ''`, { label: "the composer options' line" });
    check(options.includes('The chat options did not load, so the defaults apply.'), `the options that did not load say so: ${options}`);
  } finally {
    await route.lift();
  }
  page.takeErrors();

  // ---- Widget chunks that never arrive ----
  // What failed mesh-channel.spec.mjs once: the page navigated away while the dashboard was loading
  // its widgets, the browser aborted those imports, and each widget's error boundary caught one
  // "Failed to fetch dynamically imported module", which React logs. Vite also raised
  // `vite:preloadError` for each, which offered "Claudio was updated" though nothing was. The widgets'
  // imports fail here as aborted requests, while the page's HEAD asking whether each file is gone
  // reaches the server, which answers 200, as a real abort meets it: every widget cell says it could
  // not be shown and holds a Reload, the console stays clean, and no reload is offered.
  await page.goto('/', 0);
  const widgetFiles = ['*/assets/pulse-*.js', '*/assets/live-*.js', '*/assets/machine-*.js', '*/assets/forYou-*.js'];
  const widgets = await page.abortUrls(widgetFiles);
  try {
    page.takeErrors();
    await page.goto('/', 0);
    const failed = await page.waitFor(`return (document.querySelector('main')?.innerText ?? '').includes('widget could not be shown')`, { label: 'the widget cells that could not load' });
    check(failed, 'a widget whose code never arrived says so in its own cell');
    const cellReload = await page.eval(`return [...document.querySelectorAll('main .alert-bad')].some((a) => a.innerText.includes('Reload to try again') && [...a.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Reload'))`);
    check(cellReload, 'the cell that says "Reload to try again" holds the Reload button');
    // The negative is asserted once every probe the failures raised has had its answer, not after a
    // guessed pause: the HEADs the page sent, each finished (its resource entry), and a task after them
    const heads = await probesAnswered(page, widgets.heads, String.raw`/\/assets\/(pulse|live|machine|forYou)-/`);
    const banner = await page.eval(`return !!document.querySelector(${JSON.stringify(BANNER)})`);
    check(!banner, `an aborted widget import does not offer a reload: the server answered its file is there (${heads} probe(s))`);
    const widgetErrors = page.takeErrors();
    check(widgetErrors.length === 0, `aborted widget imports reach the console:\n  ${widgetErrors.join('\n  ')}`);
  } finally {
    await widgets.lift();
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
    // The fallback is drawn only once the guard decided not to reload this document, and it decides
    // once per document: with it on screen, a third document can no longer start, so no pause is needed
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
