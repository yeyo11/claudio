import assert from 'node:assert/strict';
import type { InlineNode } from '@tanstack/markdown';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { listGuides, readGuide } from '../src/content/guides.ts';
import { inlineText } from '../src/content/markdown.ts';
import { catalog, editUrl, GROUPS, neighbours } from '../src/guides/catalog.ts';
import { fetchDiscussions } from '../src/guides/discussions.ts';
import { guides as en } from '../src/i18n/guides.en.ts';
import { guides as es } from '../src/i18n/guides.es.ts';
import { LOCALES, type Locale, localePath, REPO_URL } from '../src/i18n/index.ts';
import { ROUTES, routePath } from '../src/shell/routes.ts';
import { attrValues, ensureBuilt, fileOf, htmlPages, readOut, SITE, visibleText } from './helpers.ts';

const ROOT = join(SITE, '..', '..');

// ── The set of guides ──

test('every guide exists in both languages, with the same slug, group and place in the order', () => {
  const shape = (locale: Locale) => catalog(locale).map((g) => `${g.group}/${g.order}/${g.slug}`);
  assert.ok(catalog('en').length >= 12, `only ${catalog('en').length} guides`);
  assert.deepEqual(shape('es'), shape('en'));
});

test('every group of the index has a guide, and the reading order follows the groups', () => {
  const groups = catalog('en').map((g) => g.group);
  assert.deepEqual([...new Set(groups)], [...GROUPS]);
});

test('previous and next walk the whole reading order, once each', () => {
  for (const locale of LOCALES) {
    const all = catalog(locale);
    const first = all[0];
    assert.ok(first);
    const seen = [first.slug];
    let at = neighbours(locale, first.slug);
    assert.equal(at.previous, undefined);
    while (at.next) {
      assert.equal(at.next.slug, all[seen.length]?.slug);
      assert.equal(neighbours(locale, at.next.slug).previous?.slug, seen.at(-1));
      seen.push(at.next.slug);
      at = neighbours(locale, at.next.slug);
    }
    assert.deepEqual(seen, all.map((g) => g.slug));
  }
});

/** The words a reader reads: the body without its code blocks */
const words = (locale: Locale, slug: string) => {
  const { doc } = readGuide(locale, slug);
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== 'object' || node === null) return;
    const n = node as Record<string, unknown>;
    if (n.type === 'code') return;
    if ((n.type === 'text' || n.type === 'inlineCode') && typeof n.value === 'string') out.push(n.value);
    for (const value of Object.values(n)) if (typeof value === 'object') walk(value);
  };
  walk(doc.children);
  return out.join(' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
};

test('each guide is between 500 and 1,100 words', () => {
  const off = LOCALES.flatMap((locale) =>
    listGuides(locale)
      .map((g) => ({ g, n: words(locale, g.slug) }))
      .filter(({ n }) => n < 500 || n > 1100)
      .map(({ g, n }) => `${locale}/${g.slug}: ${n} words`),
  );
  assert.deepEqual(off, []);
});

// ── Links between guides ──

/** Every link of a guide's body, with its text */
function linksOf(locale: Locale, slug: string): { href: string; text: string }[] {
  const out: { href: string; text: string }[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== 'object' || node === null) return;
    const n = node as Record<string, unknown>;
    if (n.type === 'link' && typeof n.href === 'string') out.push({ href: n.href, text: inlineText(n.children as InlineNode[]) });
    for (const value of Object.values(n)) if (typeof value === 'object') walk(value);
  };
  walk(readGuide(locale, slug).doc.children);
  return out;
}

const pagePaths = (locale: Locale) => new Set(ROUTES.filter((r) => !r.path.includes('[slug]')).map((r) => r.paths[locale]));

test('no guide links to a missing guide, a missing section or a page of the other language', () => {
  const broken: string[] = [];
  for (const locale of LOCALES) {
    const guidePrefix = localePath(locale, '/guides/');
    for (const { slug } of listGuides(locale)) {
      for (const { href } of linksOf(locale, slug)) {
        const where = `${locale}/${slug}: ${href}`;
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
          if (!href.startsWith('https://')) broken.push(`${where} (not https)`);
          continue;
        }
        const [path = '', anchor] = href.split('#');
        if (path === '') {
          if (anchor && !readGuide(locale, slug).headings.some((h) => h.id === anchor)) broken.push(`${where} (no such section here)`);
          continue;
        }
        if (!path.startsWith('/') || !path.endsWith('/')) {
          broken.push(`${where} (a site link is an absolute path ending in a slash)`);
          continue;
        }
        if (path.startsWith(guidePrefix) && path !== guidePrefix) {
          const target = path.slice(guidePrefix.length, -1);
          const exists = listGuides(locale).some((g) => g.slug === target);
          if (!exists) broken.push(`${where} (no guide ${target} in ${locale})`);
          else if (anchor && !readGuide(locale, target).headings.some((h) => h.id === anchor)) broken.push(`${where} (no section ${anchor} in ${target})`);
          continue;
        }
        if (!pagePaths(locale).has(path)) broken.push(`${where} (not a page of the ${locale} site)`);
        else if (anchor) broken.push(`${where} (an anchor into another task's page cannot be checked here)`);
      }
    }
  }
  assert.deepEqual(broken, []);
});

// ── Best practices ──

test('every best practice points at a guide both languages have and at documents the repository has', () => {
  assert.deepEqual(
    es.bestPractices.practices.map((p) => [p.id, p.guideSlug, p.sources]),
    en.bestPractices.practices.map((p) => [p.id, p.guideSlug, p.sources]),
  );
  for (const p of en.bestPractices.practices) {
    for (const locale of LOCALES) assert.ok(existsSync(join(SITE, 'content', 'guides', locale, `${p.guideSlug}.md`)), `${p.id}: no ${locale} guide ${p.guideSlug}`);
    for (const source of p.sources) assert.ok(existsSync(join(ROOT, source)), `${p.id}: ${source} is not in the repository`);
  }
});

// ── GitHub Discussions, read at build time ──

const answer = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const node = (extra: Record<string, unknown> = {}) => ({
  title: 'Running two graphs on harbor-api',
  url: 'https://github.com/yeyo11/claudio/discussions/1',
  updatedAt: '2026-12-20T10:00:00Z',
  category: { name: 'Q&A' },
  author: { login: 'maya' },
  comments: { totalCount: 3 },
  ...extra,
});

test('the discussions fetch asks nothing of GitHub without a token', async () => {
  let called = false;
  const result = await fetchDiscussions({
    token: undefined,
    fetch: async () => {
      called = true;
      return new Response('{}');
    },
  });
  assert.deepEqual(result, { state: 'unavailable', reason: 'no-token' });
  assert.equal(called, false);
});

test('the discussions fetch falls back cleanly when the request fails', async () => {
  const thrown = await fetchDiscussions({
    token: 't',
    fetch: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.deepEqual(thrown, { state: 'unavailable', reason: 'failed', detail: 'fetch failed' });
  const refused = await fetchDiscussions({ token: 't', fetch: answer({ message: 'Bad credentials' }, 401) });
  assert.equal(refused.state, 'unavailable');
  assert.equal(refused.state === 'unavailable' && refused.reason, 'failed');
  const errors = await fetchDiscussions({ token: 't', fetch: answer({ errors: [{ message: 'Could not resolve to a Repository' }] }) });
  assert.deepEqual(errors, { state: 'unavailable', reason: 'failed', detail: 'Could not resolve to a Repository' });
  const garbage = await fetchDiscussions({ token: 't', fetch: async () => new Response('<html>', { status: 200 }) });
  assert.equal(garbage.state === 'unavailable' && garbage.reason, 'failed');
});

test('the discussions fetch says when the repository has Discussions off', async () => {
  const result = await fetchDiscussions({ token: 't', fetch: answer({ data: { repository: { hasDiscussionsEnabled: false, discussions: { nodes: [] } } } }) });
  assert.deepEqual(result, { state: 'unavailable', reason: 'disabled' });
});

test('the discussions fetch keeps only well-formed discussions on GitHub', async () => {
  let sent: RequestInit | undefined;
  const result = await fetchDiscussions({
    token: 'secret',
    first: 5,
    fetch: async (_url, init) => {
      sent = init;
      return answer({ data: { repository: { hasDiscussionsEnabled: true, discussions: { nodes: [node(), node({ url: 'https://example.com/x' }), node({ title: '' }), node({ author: null, comments: null, url: 'https://github.com/yeyo11/claudio/discussions/2' })] } } } })();
    },
  });
  assert.equal(result.state, 'ok');
  assert.deepEqual(result.state === 'ok' && result.discussions, [
    { title: 'Running two graphs on harbor-api', url: 'https://github.com/yeyo11/claudio/discussions/1', updatedAt: '2026-12-20T10:00:00Z', category: 'Q&A', author: 'maya', comments: 3 },
    { title: 'Running two graphs on harbor-api', url: 'https://github.com/yeyo11/claudio/discussions/2', updatedAt: '2026-12-20T10:00:00Z', category: 'Q&A', author: null, comments: 0 },
  ]);
  assert.equal(new Headers(sent?.headers).get('authorization'), 'bearer secret');
  const body = JSON.parse(String(sent?.body)) as { variables: Record<string, unknown> };
  assert.deepEqual(body.variables, { owner: 'yeyo11', name: 'claudio', first: 5 });
});

// ── The built pages ──

test('a built guide links to its file on GitHub and to the guides before and after it', () => {
  ensureBuilt();
  for (const locale of LOCALES) {
    for (const { slug } of catalog(locale)) {
      const file = fileOf(routePath('guide', locale, slug));
      assert.ok(file, `${locale}/${slug} is not built`);
      const hrefs = attrValues(readOut(file), 'href');
      assert.ok(hrefs.includes(editUrl(locale, slug)), `${file} has no edit link`);
      const { previous, next } = neighbours(locale, slug);
      if (previous) assert.ok(hrefs.includes(routePath('guide', locale, previous.slug)), `${file} does not link to ${previous.slug}`);
      if (next) assert.ok(hrefs.includes(routePath('guide', locale, next.slug)), `${file} does not link to ${next.slug}`);
    }
  }
});

test('the built index lists every guide of its language', () => {
  ensureBuilt();
  for (const locale of LOCALES) {
    const file = fileOf(routePath('guides', locale));
    assert.ok(file);
    const hrefs = attrValues(readOut(file), 'href');
    for (const { slug } of catalog(locale)) assert.ok(hrefs.includes(routePath('guide', locale, slug)), `${file} does not list ${slug}`);
  }
});

/** What this build knew of Discussions: forced on, or unknown (no token), when the test can tell */
const discussionsBuild = () => (process.env.SITE_DISCUSSIONS === 'on' ? 'on' : process.env.GITHUB_TOKEN?.trim() ? 'read' : 'unknown');

test('the built best-practices page links to the community, and to every practice’s guide', () => {
  ensureBuilt();
  for (const locale of LOCALES) {
    const file = fileOf(routePath('bestPractices', locale));
    assert.ok(file);
    const html = readOut(file);
    const hrefs = attrValues(html, 'href');
    assert.ok(hrefs.includes(`${REPO_URL}/issues`), `${file} lacks the link to Issues`);
    if (discussionsBuild() === 'on') assert.ok(hrefs.includes(`${REPO_URL}/discussions`), `${file} lacks the link to Discussions`);
    for (const p of en.bestPractices.practices) {
      assert.ok(hrefs.includes(routePath('guide', locale, p.guideSlug)), `${file}: ${p.id} has no guide link`);
      assert.match(html, new RegExp(`<h2 id="${p.id}"`));
    }
    assert.ok(!/api\.github\.com/.test(html), `${file} would ask GitHub from the browser`);
  }
});

test('no page links to Discussions, or says people ask there, unless the build knows it is on', (t) => {
  if (discussionsBuild() === 'read') return t.skip('built with a token: GitHub decides');
  ensureBuilt();
  const on = discussionsBuild() === 'on';
  for (const file of htmlPages()) {
    const html = readOut(file);
    const linked = attrValues(html, 'href').some((href) => href.startsWith(`${REPO_URL}/discussions`));
    assert.equal(linked, on, `${file} ${on ? 'lacks' : 'has'} a link to Discussions`);
    if (!on) assert.ok(!/GitHub Discussions/.test(visibleText(html)), `${file} speaks of GitHub Discussions`);
    // every page has the footer, which points the reader at one of the two
    assert.ok(attrValues(html, 'href').includes(`${REPO_URL}/${on ? 'discussions' : 'issues'}`), `${file} has no community link`);
  }
});
