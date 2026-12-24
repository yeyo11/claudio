import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { apiTags } from '../src/api/spec.ts';
import { apiCopy } from '../src/api/copy.ts';
import { dictionary, LOCALES, localePath } from '../src/i18n/index.ts';
import { WAYS } from '../src/install/ways.ts';
import { capitalise } from '../src/lib/capitalise.ts';
import { ensureBuilt, filesUnder, htmlPages, readOut, SITE, tags, visibleText } from './helpers.ts';

/**
 * What the UI review of the deployed site found, each held by a check of the CSS or the built HTML:
 * a phone that scrolled sideways, a layout that moved on a click, names a screen reader heard twice,
 * literals the CSS rewrote.
 */

before(ensureBuilt);

const css = (file: string) => readFileSync(join(SITE, 'src', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The body of every `@media <query> {…}` block of a stylesheet, braces matched */
function mediaBlocks(text: string, query: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(`@media ${query}`, from);
    if (at < 0) return out;
    const open = text.indexOf('{', at);
    let depth = 0;
    let end = open;
    for (; end < text.length; end++) {
      if (text[end] === '{') depth++;
      else if (text[end] === '}' && --depth === 0) break;
    }
    out.push(text.slice(open + 1, end));
    from = end;
  }
}

/** The declarations a selector gets in a block of rules: every rule whose selector list names it */
function declared(block: string, selector: string): string {
  return [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => (m[1] ?? '').split(',').map((s) => s.trim()).includes(selector))
    .map((m) => m[2] ?? '')
    .join(';');
}

const site = css('styles/site.css');
const narrow = mediaBlocks(site, '(max-width: 60rem)').join('\n');
const phone = mediaBlocks(site, '(max-width: 40rem)').join('\n');

test('under 60rem a literal in a sentence may break anywhere, on every page', () => {
  for (const selector of [':not(pre) > code', '.prose :not(pre) > code']) {
    const body = declared(narrow, selector);
    assert.match(body, /white-space:\s*normal/, `${selector} keeps nowrap on a phone`);
    assert.match(body, /overflow-wrap:\s*anywhere/, `${selector} cannot break on a phone`);
  }
});

test('under 40rem the top bar closes its gaps, so logo, Install and the menu fit 320 px', () => {
  assert.match(declared(phone, '.nav'), /gap:\s*0\.75rem/);
  assert.match(declared(phone, '.nav-end'), /gap:\s*0\.5rem/);
});

test('a footer link is 44 px wide at least on a phone, and 24 px high on a desktop', () => {
  assert.match(declared(narrow, '.footer-nav a'), /min-width:\s*2\.75rem/);
  const wide = site.replace(/@media[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  for (const selector of ['.footer-nav a', '.footer-licence', '.install-more a']) assert.match(declared(wide, selector), /min-height:\s*1\.5rem/, selector);
  assert.match(declared(wide, '.toc a'), /padding-block:\s*0\.125rem/);
});

test('the copy button stacks its labels in one cell, so saying "Copied" never changes its width', () => {
  assert.match(declared(site, '.copy-stack'), /display:\s*inline-grid/);
  assert.match(declared(site, '.copy-stack > span'), /grid-area:\s*1 \/ 1/);
  for (const locale of LOCALES) {
    const t = dictionary(locale).hero;
    const html = readOut(locale === 'en' ? 'index.html' : `${locale}/index.html`);
    const stacks = [...html.matchAll(/<span class="copy-label copy-stack"[^>]*>([\s\S]*?)<\/span><\/span>/g)];
    assert.ok(stacks.length >= 5, `${locale}: ${stacks.length} copy buttons with stacked labels`);
    for (const stack of stacks) assert.match(stack[1] ?? '', new RegExp(`${t.copy}[\\s\\S]*${t.copied}`));
  }
});

test("the home's install block draws every way's panel in one cell and keeps its commands reachable", () => {
  assert.match(declared(site, '.terminal-panel'), /grid-area:\s*1 \/ 1/);
  assert.match(declared(site, '.terminal-panel'), /visibility:\s*hidden/);
  for (const locale of LOCALES) {
    const t = dictionary(locale).install;
    const html = readOut(locale === 'en' ? 'index.html' : `${locale}/index.html`);
    const panels = tags(html, 'div').filter((d) => d.class === 'terminal-panel');
    assert.equal(panels.length, t.tabs.length, `${locale}: one panel per tab`);
    assert.equal(panels.filter((p) => 'data-active' in p).length, 1);
    const pres = tags(html, 'pre').filter((p) => p.role === 'group');
    assert.equal(pres.length, t.tabs.length);
    for (const pre of pres) {
      assert.ok(pre.tabindex === '0' || pre.tabindex === '-1', `${locale}: a command block is not focusable`);
      assert.ok(pre['aria-label']?.startsWith(t.commandLabel), `${locale}: a command block has no name`);
    }
    assert.equal(pres.filter((p) => p.tabindex === '0').length, 1);
  }
});

test('a code block is the same size on every page: the API pages do not shrink it again', () => {
  assert.match(declared(css('api/api.css'), '.api-page pre code'), /font-size:\s*inherit/);
});

test('a row of fields and its cells may break, and the routes column never grows past the window', () => {
  const api = css('api/api.css');
  for (const selector of ['.api-fields > li', '.api-fields > li > *', '.api-fields > li > p:first-child > *']) {
    assert.match(declared(api, selector), /min-width:\s*0/, selector);
    assert.match(declared(api, selector), /overflow-wrap:\s*anywhere/, selector);
  }
  // an open fold's widest line once pushed a tag's page 35 px past a 320 px window
  for (const selector of ['.api-ops', '.api-schemas', '.api-folds', '.api-schema']) assert.match(declared(api, selector), /grid-template-columns:\s*minmax\(0, 1fr\)/, selector);
  assert.match(declared(api, '.api-aside'), /scrollbar-gutter:\s*stable/);
});

test("an API tag's page names its section list apart from the top bar's, and reads its descriptions whole", () => {
  const tag = apiTags()[0];
  assert.ok(tag);
  for (const locale of LOCALES) {
    const html = readOut(`${localePath(locale, `/api/${tag.slug}/`).slice(1)}index.html`);
    // the phone menu repeats the footer's name, but it is a closed popover, out of the page's landmarks
    const names = tags(html, 'nav').map((n) => n['aria-label']);
    const top = dictionary(locale).shell.sections;
    const own = apiCopy(locale).tag.sectionsNav;
    assert.notEqual(own, top);
    assert.equal(names.filter((n) => n === top).length, 1, `${locale}: the top bar's name is used twice`);
    assert.equal(names.filter((n) => n === own).length, 1);
  }
  // the index cuts each summary at two lines; the tag's own page leads with all of it
  for (const each of apiTags()) {
    if (!each.description) continue;
    const lead = /<div class="page-lead api-lead"[^>]*>([\s\S]*?)<\/div>/.exec(readOut(`api/${each.slug}/index.html`))?.[1] ?? '';
    // compared without blanks: the markup's tags become spaces in the page's text
    const words = (text: string) => text.replace(/[`\s]/g, '');
    assert.equal(words(visibleText(lead)), words(each.description.replace(/\n{2,}/g, ' ')), `${each.slug}: the lead is not the whole description`);
  }
});

test('no response description shows raw backticks', () => {
  const problems: string[] = [];
  for (const file of htmlPages().filter((f) => /^(?:es\/)?api\/[^/]+\/index\.html$/.test(f))) {
    for (const m of readOut(file).matchAll(/<code class="?api-status"?>[^<]*<\/code> <span lang="?en"?>([\s\S]*?)<\/span>/g)) if ((m[1] ?? '').includes('`')) problems.push(`${file}: ${m[1]}`);
  }
  assert.deepEqual(problems, []);
});

test("the changelog's groups are headings, not landmarks named alike in every release", () => {
  for (const file of ['changelog/index.html', 'es/changelog/index.html']) {
    const groups = tags(readOut(file), 'section').filter((s) => s.class === 'cl-group');
    assert.ok(groups.length > 20);
    assert.deepEqual(groups.filter((g) => g['aria-label'] || g['aria-labelledby']), []);
  }
});

test('a changelog entry is capitalised when the site is built, and a literal it starts with is left alone', () => {
  assert.equal(capitalise('add a pause control'), 'Add a pause control');
  assert.equal(capitalise('/v1 streams keep going'), '/v1 streams keep going');
  assert.equal(capitalise('run_query returns rows'), 'run_query returns rows');
  assert.equal(capitalise('`claudio` starts'), '`claudio` starts');
  assert.equal(capitalise('useFoo is gone'), 'useFoo is gone');
  assert.equal(capitalise('e2e specs run in shards'), 'e2e specs run in shards');
  assert.equal(capitalise('package.json carries it'), 'package.json carries it');
  assert.equal(capitalise('Already capital'), 'Already capital');
});

test("no stylesheet of the site rewrites a text's case", () => {
  const problems = filesUnder(join(SITE, 'src'))
    .filter((f) => f.endsWith('.css'))
    .flatMap((f) => [...css(f).matchAll(/([^{}]+)\{[^{}]*text-transform:\s*(?:uppercase|capitalize)[^{}]*\}/g)].map((m) => `${f}: ${(m[1] ?? '').trim()}`));
  assert.deepEqual(problems, []);
});

test('no link or button carries a title instead of an accessible name', () => {
  const problems: string[] = [];
  for (const file of htmlPages()) {
    const html = readOut(file);
    for (const tag of ['a', 'button']) for (const el of tags(html, tag)) if ('title' in el) problems.push(`${file}: <${tag}> titled "${el.title}"`);
  }
  assert.deepEqual(problems.slice(0, 10), []);
});

test('the copy writes a share in words, never with a percent sign', () => {
  for (const file of ['best-practices/index.html', 'es/best-practices/index.html']) assert.doesNotMatch(visibleText(readOut(file)), /\d\s?%/, file);
});

test("every variant of the install script shows its option on a line short enough to be read", () => {
  const script = WAYS.find((way) => way.id === 'script');
  assert.ok(script);
  for (const block of [...script.install, ...(script.remove ?? [])]) {
    const option = /--(?:version|appimage|deb|uninstall)\b/.exec(block.code)?.[0];
    if (!option) continue;
    const line = block.code.split('\n').find((l) => l.includes(option)) ?? '';
    assert.ok(line.length <= 48, `${block.id}: "${line}" is too long to show ${option}`);
    // a continued command is still one command: every line but the last ends with a backslash
    for (const l of block.code.split('\n').slice(0, -1)) assert.match(l, /\\$/, `${block.id}: a line break that is not a continuation`);
  }
});

test('without the scene the hero marks no line of its story, and its light poster keeps a hairline', () => {
  assert.match(declared(site, ":root:not([data-hero='scene']) .hero .hero-story li::before"), /transform:\s*scaleY\(0\)/);
  assert.doesNotMatch(site, /\[data-theme='light'\][^{]*\.hero-poster[^{]*\{[^}]*swatch-dark-bg/);
});

// scripts/design-lint.mjs reads the app's stylesheets, not the site's: its type-scale rule, held here
test("every font size of the site's stylesheets is a step of a scale, inherited, or an inline literal's ratio", () => {
  const problems = filesUnder(join(SITE, 'src'))
    .filter((f) => f.endsWith('.css'))
    .flatMap((f) => [...css(f).matchAll(/font-size:\s*([^;}]+)/g)].map((m) => ({ f, value: (m[1] ?? '').trim() })))
    .filter(({ value }) => !/^var\(--fs-[a-z]+\)$|^inherit$|^100%$|^0\.\d+em$/.test(value))
    .map(({ f, value }) => `${f}: font-size: ${value}`);
  assert.deepEqual(problems, []);
});

test('a stacked label is hidden by opacity, and a hidden install panel cannot be clicked', () => {
  // `visibility: visible` on a child shows through a hidden ancestor and takes its clicks: that made
  // the last install panel's Copy button answer for every tab
  const idle = declared(site, '.copy-stack > span');
  assert.match(idle, /opacity:\s*0/);
  assert.doesNotMatch(idle, /visibility/);
  assert.doesNotMatch(declared(site, '.copy-stack > [data-on]'), /visibility/);
  for (const locale of LOCALES) {
    const html = readOut(locale === 'en' ? 'index.html' : `${locale}/index.html`);
    const panels = [...html.matchAll(/<div class="terminal-panel"[^>]*>/g)].map((m) => m[0]);
    assert.ok(panels.length >= 2, `${locale}: ${panels.length} install panels`);
    const open = panels.filter((p) => !/\sinert(=|\s|>)/.test(p));
    assert.equal(open.length, 1, `${locale}: ${open.length} install panels can be clicked, one is shown`);
  }
});

test('the head script asks for the hero poster where the scene does not run, on the home only', () => {
  for (const locale of LOCALES) {
    const html = readOut(locale === 'en' ? 'index.html' : `${locale}/index.html`);
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '').find((x) => x.includes("dataset.hero='scene'"));
    assert.ok(script, `${locale}: the home has no script that decides the scene`);
    // the path test comes before the WebGL probe: an inner page creates no context
    assert.ok(script.indexOf('location.pathname') < script.indexOf('getContext'), `${locale}: the probe runs before the page is known to be the home`);
    assert.match(script, /rel='preload'/);
    assert.match(script, /\/media\/hero-poster-/);
    assert.match(script, /fetchPriority='high'/);
    for (const theme of ['dark', 'light']) assert.ok(html.includes(`/media/hero-poster-${theme}.webp`), `${locale}: no ${theme} poster in the page`);
  }
});
