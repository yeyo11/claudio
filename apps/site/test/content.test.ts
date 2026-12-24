import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { INSTALL_COMMANDS } from '../src/lib/install.ts';
import { ensureBuilt, filesUnder, htmlPages, OUT, readOut, tags, visibleText } from './helpers.ts';

before(ensureBuilt);

test('no page advertises what the product removed', () => {
  // Servers and Collaborators were features until they were removed (docs/features.md at 0.24.0)
  // The changelog is history: it says, rightly, that a release removed them
  const found = htmlPages()
    .filter((file) => !/(^|\/)changelog\//.test(file))
    .flatMap((file) => [...visibleText(readOut(file)).matchAll(/\b(Servers|Collaborators)\b/g)].map((m) => `${file}: ${m[1]}`));
  assert.deepEqual(found, []);
});

test("no file of the site carries a real person's address", () => {
  const text = filesUnder(OUT).filter((f) => /\.(html|txt|xml|js|json|css|svg)$/.test(f));
  const found = text.flatMap((file) => [...readOut(file).matchAll(/[\w.+-]+@(?:inmoseo\.net|gmail\.com)/gi)].map((m) => `${file}: ${m[0]}`));
  assert.deepEqual(found, []);
});

test('the home reads without JavaScript: its headline and the install command are in the HTML', () => {
  for (const file of ['index.html', 'es/index.html']) {
    const html = readOut(file);
    assert.match(html, /<h1\b[^>]*>[^<]+<\/h1>/, `${file} has no H1 with text`);
    assert.ok(visibleText(html).includes(INSTALL_COMMANDS.script ?? '-'), `${file} lacks the install command as text`);
  }
});

test('every page has exactly one H1, the language of its address and a title', () => {
  const problems: string[] = [];
  for (const file of htmlPages()) {
    const html = readOut(file);
    const h1s = html.match(/<h1\b/g)?.length ?? 0;
    if (h1s !== 1) problems.push(`${file}: ${h1s} H1`);
    const lang = /<html[^>]*\slang="([^"]+)"/.exec(html)?.[1];
    const expected = file.startsWith('es/') ? 'es' : 'en';
    if (lang !== expected) problems.push(`${file}: lang="${lang}", expected ${expected}`);
    if (!/<title>[^<]+<\/title>/.test(html)) problems.push(`${file}: no title`);
  }
  assert.deepEqual(problems, []);
});

test('the theme is applied before the first paint, and dark is the default', () => {
  for (const file of ['index.html', 'es/guides/index.html', '404.html']) {
    const html = readOut(file);
    assert.match(html, /<html[^>]*data-theme="dark"/, `${file} does not default to dark`);
    const head = html.slice(0, html.indexOf('<body'));
    assert.match(head, /localStorage\.getItem\("claudio-site-theme"\)/, `${file} has no theme script in its head`);
  }
});

test('every page links to its other language with a plain link', () => {
  for (const file of htmlPages()) {
    const langs = tags(readOut(file), 'a')
      .filter((a) => a.hreflang)
      .map((a) => a.hreflang);
    assert.ok(langs.includes('en') && langs.includes('es'), `${file} has no language links`);
  }
});
