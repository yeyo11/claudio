import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { listGuides } from '../src/content/guides.ts';
import { apiTagPaths } from '../src/api/spec.ts';
import { LOCALES, localePath, SITE_URL } from '../src/i18n/index.ts';
import { NOT_FOUND_PATHS, ROUTES, routePath } from '../src/shell/routes.ts';
import { ensureBuilt, fileOf, htmlPages, internal, pathOf, readOut, tags } from './helpers.ts';

before(ensureBuilt);

/** Every address the site should have, in every language */
function expectedPaths(): string[] {
  const paths: string[] = [];
  for (const r of ROUTES) {
    for (const locale of LOCALES) {
      if (r.key === 'guide') for (const g of listGuides(locale)) paths.push(routePath('guide', locale, g.slug));
      else paths.push(r.paths[locale]);
    }
  }
  // one page per tag of the OpenAPI document, which is where the reference's routes live
  for (const locale of LOCALES) for (const path of apiTagPaths()) paths.push(localePath(locale, path));
  return paths;
}

const notFoundFiles = Object.values(NOT_FOUND_PATHS).map((p) => p.slice(1));

test('every route is built in every language', () => {
  const missing = expectedPaths().filter((p) => !fileOf(p));
  assert.deepEqual(missing, []);
});

test('every guide is written in every language, under the same address', () => {
  const [first, ...others] = LOCALES.map((l) => listGuides(l).map((g) => g.slug));
  assert.ok(first && first.length > 0, 'no guide at all: the Markdown pipeline is untested');
  for (const slugs of others) assert.deepEqual(slugs.sort(), [...first].sort());
});

test('each language has its 404 page, and no page is built that src/shell/routes.ts does not list', () => {
  for (const file of notFoundFiles) assert.ok(fileOf(`/${file}`), `${file} is missing`);
  const expected = new Set(expectedPaths());
  const orphans = htmlPages()
    .filter((f) => !notFoundFiles.includes(f))
    .map(pathOf)
    .filter((p) => !expected.has(p));
  assert.deepEqual(orphans, [], 'pages out/ has that routes.ts does not list (add them there, so they are linked, indexed and checked)');
});

test('every page names its canonical address and the same page in every language, and each set is reciprocal', () => {
  const problems: string[] = [];
  for (const file of htmlPages().filter((f) => !notFoundFiles.includes(f))) {
    const html = readOut(file);
    const self = `${SITE_URL}${pathOf(file)}`;
    const links = tags(html, 'link');
    const canonical = links.find((l) => l.rel === 'canonical')?.href;
    if (canonical !== self) problems.push(`${file}: canonical is ${canonical}, not ${self}`);
    const alternates = links.filter((l) => l.rel === 'alternate' && l.hreflang);
    const set = new Map(alternates.map((l) => [l.hreflang ?? '', l.href ?? '']));
    if (!set.has('x-default')) problems.push(`${file}: no x-default`);
    const lang = /<html[^>]*\slang="([^"]+)"/.exec(html)?.[1] ?? '';
    if (set.get(lang) !== self) problems.push(`${file}: its own language (${lang}) is not listed as itself`);
    for (const [hreflang, href] of set) {
      const path = internal(href);
      const target = path ? fileOf(path) : undefined;
      if (!target) {
        problems.push(`${file}: hreflang ${hreflang} points at ${href}, which is not built`);
        continue;
      }
      const back = new Map(
        tags(readOut(target), 'link')
          .filter((l) => l.rel === 'alternate' && l.hreflang)
          .map((l) => [l.hreflang ?? '', l.href ?? '']),
      );
      if (JSON.stringify([...back].sort()) !== JSON.stringify([...set].sort())) problems.push(`${file}: ${target} does not list the same languages back`);
    }
  }
  assert.deepEqual(problems, []);
});

test('the sitemap lists every page in every language with its alternates, and only built pages', () => {
  const xml = readOut('sitemap.xml');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] ?? '');
  const expected = expectedPaths().map((p) => `${SITE_URL}${p}`);
  assert.deepEqual([...locs].sort(), [...expected].sort());
  for (const loc of locs) assert.ok(fileOf(internal(loc) ?? ''), `${loc} is in the sitemap but not built`);
  const blocks = xml.split('<url>').slice(1);
  for (const block of blocks) {
    const langs = [...block.matchAll(/hreflang="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(langs.includes('x-default'), `a sitemap entry lacks x-default: ${block.slice(0, 120)}`);
    for (const l of LOCALES) assert.ok(langs.includes(l), `a sitemap entry lacks ${l}: ${block.slice(0, 120)}`);
  }
});

test('robots.txt lets everything be indexed and points at the sitemap', () => {
  const robots = readOut('robots.txt');
  assert.match(robots, /Allow: \//);
  assert.match(robots, new RegExp(`Sitemap: ${SITE_URL}/sitemap.xml`));
});
