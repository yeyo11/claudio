// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '../src/i18n';
import { en, es } from '../src/i18n/resources';
import { ChunkGone, OptionsGone, StalePage } from '../src/components/ReloadOffer';
import { reachability } from '../src/lib/reachability';
import { dismissReloadOffer, noticeChunkFailure } from '../src/lib/reload';
import { WidgetFailure, WidgetGone } from '../src/pages/dashboard/WidgetBoundary';

// What the app draws in place of code that would not load: words, never an update it cannot vouch
// for, and the way out (the web-and-tests review's M1 and M2, and the owner's Reload in a widget's cell).

async function inLanguage<T>(language: 'en' | 'es', run: () => T): Promise<T> {
  const before = i18n.language;
  await i18n.changeLanguage(language);
  try {
    return run();
  } finally {
    await i18n.changeLanguage(before);
  }
}

const LANGUAGES = [
  ['en', en],
  ['es', es],
] as const;

async function raiseOffer(t: { mock: { method: (o: object, m: string, f: () => Promise<Response>) => unknown } }) {
  reachability.reset();
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await noticeChunkFailure(new TypeError('Failed to fetch dynamically imported module: http://claudio.invalid/assets/route-Aa11.js'));
}

// M1: an aborted route import, a stopped service worker or WebKit's nameless message is no update
test('a route that did not load claims an update only while the 404 probe raised the offer, in both languages', async (t) => {
  for (const [language, words] of LANGUAGES) {
    const plain = await inLanguage(language, () => renderToStaticMarkup(<StalePage />));
    assert.ok(plain.includes(words.shell.reload.pageFailed), `${language}: the neutral title`);
    assert.ok(plain.includes(words.shell.reload.chunkFailedHint), `${language}: the did-not-load hint`);
    assert.ok(!plain.includes(words.shell.reload.stalePage) && !plain.includes(words.shell.reload.stalePageHint), `${language}: no update claimed`);
    assert.ok(plain.includes(`</svg>${words.shell.reload.action}</button>`), `${language}: the reload is still the way out`);
  }
  await raiseOffer(t);
  const gone = await inLanguage('en', () => renderToStaticMarkup(<StalePage />));
  assert.ok(gone.includes(en.shell.reload.stalePage) && gone.includes(en.shell.reload.stalePageHint), 'a file the server says is gone is an update');
  dismissReloadOffer();
});

// The owner's ask: a widget's cell that says "Reload to try again" holds the Reload itself
test('a widget cell whose code did not load holds the Reload button, quiet, and an ordinary failure does not', async () => {
  for (const [language, words] of LANGUAGES) {
    for (const html of [
      await inLanguage(language, () => renderToStaticMarkup(<WidgetGone title="Usage" />)),
      await inLanguage(language, () => renderToStaticMarkup(<WidgetFailure title="Usage" error={new TypeError('Importing a module script failed.')} />)),
    ]) {
      assert.ok(html.includes(words.shell.reload.chunkFailedHint), `${language}: the hint`);
      assert.ok(html.includes(`</svg>${words.shell.reload.action}</button>`), `${language}: the Reload button in the cell`);
      assert.ok(!html.includes('btn-primary'), `${language}: not the gradient: several cells may fail at once, and the banner holds the primary`);
    }
  }
  const bug = await inLanguage('en', () => renderToStaticMarkup(<WidgetFailure title="Usage" error={new Error('boom')} />));
  assert.ok(!bug.includes('</button>'), 'a widget bug is not fixed by a reload');
});

// M2: a panel or an option that would not load says so in its place, with the way out
test('a panel and the composer options that did not load say so, in both languages', async () => {
  for (const [language, words] of LANGUAGES) {
    const panel = await inLanguage(language, () => renderToStaticMarkup(<ChunkGone />));
    assert.ok(panel.includes(words.shell.reload.panelFailed) && panel.includes(words.shell.reload.chunkFailedHint) && panel.includes(`</svg>${words.shell.reload.action}</button>`), `${language}: the panel`);
    const options = await inLanguage(language, () => renderToStaticMarkup(<OptionsGone />));
    assert.ok(options.includes(words.shell.reload.optionsFailed), `${language}: the options' line`);
    assert.ok(options.includes('role="status"'));
  }
});

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
function sources(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(rel);
    return /\.tsx?$/.test(entry.name) ? [rel] : [];
  });
}

test('no lazy piece of the app falls back to nothing: the bell, the detail panel and the options each say why', () => {
  const offenders = sources('apps/web/src').filter((file) => /lazyChunk\([^;]*,\s*Nothing\s*\)/.test(readFileSync(path.join(ROOT, file), 'utf8')));
  assert.deepEqual(offenders, []);
});
