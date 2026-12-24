import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { LOCALES } from '../src/i18n/index.ts';
import { routePath } from '../src/shell/routes.ts';
import { ensureBuilt, filesUnder, htmlPages, readOut, SITE, tags } from './helpers.ts';

before(ensureBuilt);

const stylesheets = () => filesUnder(join(SITE, 'src')).filter((f) => f.endsWith('.css'));

/** Each rule of a stylesheet as its selector and its body, comments left out */
function rules(css: string): { selector: string; body: string }[] {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: (m[1] ?? '').trim(), body: m[2] ?? '' }));
}

test('the brand gradient is only on the primary button, which is only ever Install', () => {
  const problems: string[] = [];
  for (const file of stylesheets()) {
    for (const { selector, body } of rules(readFileSync(join(SITE, 'src', file), 'utf8'))) {
      if (/var\(--grad(?:-border|-text)?\)/.test(body) && selector !== '.btn-primary') problems.push(`${file}: ${selector}`);
    }
  }
  for (const file of htmlPages()) {
    for (const a of tags(readOut(file), 'a')) {
      if (!/\bbtn-primary\b/.test(a.class ?? '')) continue;
      const install = a.href === '#install' || LOCALES.some((l) => a.href === routePath('install', l));
      if (!install) problems.push(`${file}: a gradient button to ${a.href}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('a selected or current item is marked by colour, never by a heavier weight', () => {
  const problems: string[] = [];
  for (const file of stylesheets()) {
    for (const { selector, body } of rules(readFileSync(join(SITE, 'src', file), 'utf8'))) {
      if (/aria-(?:current|selected|pressed)/.test(selector) && /font-weight/.test(body)) problems.push(`${file}: ${selector}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('a page title names Claudio once, and every page has both favicons', () => {
  assert.ok(existsSync(join(SITE, 'public', 'favicon.ico')) && existsSync(join(SITE, 'public', 'favicon.svg')));
  const problems: string[] = [];
  for (const file of htmlPages()) {
    const html = readOut(file);
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';
    if ((title.match(/Claudio/g) ?? []).length !== 1) problems.push(`${file}: "${title}"`);
    const icons = tags(html, 'link').filter((l) => l.rel === 'icon').map((l) => l.href);
    if (!icons.includes('/favicon.ico') || !icons.includes('/favicon.svg')) problems.push(`${file}: icons ${icons.join(', ')}`);
  }
  assert.deepEqual(problems, []);
});

test('the phone menu is a named dialog', () => {
  for (const locale of LOCALES) {
    const file = locale === 'en' ? 'index.html' : `${locale}/index.html`;
    const sheet = tags(readOut(file), 'div').find((d) => d.id === 'site-menu');
    assert.ok(sheet, `${file}: no menu`);
    assert.equal(sheet.role, 'dialog');
    assert.ok(sheet['aria-label']?.trim());
  }
});
