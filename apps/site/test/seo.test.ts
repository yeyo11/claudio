import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { LOCALES, SITE_URL } from '../src/i18n/index.ts';
import { NOT_FOUND_PATHS } from '../src/shell/routes.ts';
import { ensureBuilt, htmlPages, OUT, pathOf, readOut, tags } from './helpers.ts';

before(ensureBuilt);

const notFoundFiles = Object.values(NOT_FOUND_PATHS).map((p) => p.slice(1));
const pages = () => htmlPages().filter((f) => !notFoundFiles.includes(f));
const meta = (html: string, key: string) => tags(html, 'meta').find((m) => m.property === key || m.name === key)?.content;

/** The structured data of a page, parsed */
const jsonLd = (html: string): Record<string, unknown>[] =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1] ?? '{}') as Record<string, unknown>);

test('each language has its Open Graph picture, 1200 by 630', () => {
  for (const locale of LOCALES) {
    const png = readFileSync(join(OUT, 'og', `${locale}.png`));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', `og/${locale}.png is no PNG`);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630], `og/${locale}.png`);
  }
});

test('every page has its title, description and the Open Graph and Twitter cards with its language’s picture', () => {
  const problems: string[] = [];
  for (const file of pages()) {
    const html = readOut(file);
    const locale = file.startsWith('es/') ? 'es' : 'en';
    for (const key of ['description', 'og:title', 'og:description', 'og:url', 'og:locale', 'og:image', 'twitter:title', 'twitter:image']) {
      if (!meta(html, key)) problems.push(`${file}: no ${key}`);
    }
    if (meta(html, 'og:image') !== `${SITE_URL}/og/${locale}.png`) problems.push(`${file}: og:image is ${meta(html, 'og:image')}`);
    if (meta(html, 'twitter:card') !== 'summary_large_image') problems.push(`${file}: twitter:card is ${meta(html, 'twitter:card')}`);
    if (meta(html, 'og:url') !== `${SITE_URL}${pathOf(file)}`) problems.push(`${file}: og:url is ${meta(html, 'og:url')}`);
  }
  assert.deepEqual(problems, []);
});

test('the home describes Claudio as a SoftwareApplication', () => {
  for (const file of ['index.html', 'es/index.html']) {
    const [app] = jsonLd(readOut(file)).filter((d) => d['@type'] === 'SoftwareApplication');
    assert.ok(app, `${file} has no SoftwareApplication`);
    assert.equal(app.name, 'Claudio');
    assert.equal(app.url, `${SITE_URL}${pathOf(file)}`);
    assert.ok(app.description && app.offers && app.operatingSystem);
  }
});

test('every inner page has breadcrumbs that end at itself and start at its home', () => {
  const problems: string[] = [];
  for (const file of pages().filter((f) => f !== 'index.html' && f !== 'es/index.html')) {
    const [crumbs] = jsonLd(readOut(file)).filter((d) => d['@type'] === 'BreadcrumbList');
    const items = (crumbs?.itemListElement ?? []) as { position: number; item: string; name: string }[];
    if (items.length < 2) {
      problems.push(`${file}: no breadcrumbs`);
      continue;
    }
    const home = `${SITE_URL}${file.startsWith('es/') ? '/es/' : '/'}`;
    if (items[0]?.item !== home) problems.push(`${file}: breadcrumbs start at ${items[0]?.item}`);
    if (items.at(-1)?.item !== `${SITE_URL}${pathOf(file)}`) problems.push(`${file}: breadcrumbs end at ${items.at(-1)?.item}`);
    if (items.some((c, i) => c.position !== i + 1 || !c.name)) problems.push(`${file}: breadcrumb positions or names`);
  }
  assert.deepEqual(problems, []);
});

test('the 404 pages stay out of the index', () => {
  for (const file of notFoundFiles) assert.match(meta(readOut(file), 'robots') ?? '', /noindex/, file);
});
