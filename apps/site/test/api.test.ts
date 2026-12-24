import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { usingItBlocks } from '../src/api/openai-doc.ts';
import { allOperations, apiTags, OPENAPI_FILE, type SearchRow } from '../src/api/spec.ts';
import { LOCALES, localePath } from '../src/i18n/index.ts';
import { attrValues, ensureBuilt, fileOf, readOut, SITE, visibleText } from './helpers.ts';

before(ensureBuilt);

const ROOT = join(SITE, '..', '..');

type Doc = { info: { version: string }; tags: { name: string }[]; paths: Record<string, Record<string, { tags: string[]; summary: string }>> };

/** The document without its version, which release-please bumps in the API's package.json */
const decode = (html: string) => html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&');

const versionless = (doc: Doc) => ({ ...doc, info: { ...doc.info, version: '' } });

test('the committed OpenAPI document is the one the API exports now', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-site-openapi-'));
  try {
    const fresh = join(dir, 'openapi.json');
    const run = spawnSync('pnpm', ['--filter', '@claudio/api', 'openapi:export', fresh], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(run.status, 0, `the export failed:\n${run.stdout}\n${run.stderr}`);
    const committed = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')) as Doc;
    const exported = JSON.parse(readFileSync(fresh, 'utf8')) as Doc;
    assert.deepEqual(
      versionless(committed),
      versionless(exported),
      'apps/site/src/api/openapi.json is out of date: run `pnpm --filter @claudio/api openapi:export apps/site/src/api/openapi.json` and commit it',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every tag a route carries has its page in every language, and the index links to each', () => {
  const doc = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')) as Doc;
  const carried = new Set(Object.values(doc.paths).flatMap((methods) => Object.values(methods).map((op) => op.tags[0] ?? '')));
  const tags = apiTags();
  assert.deepEqual(new Set(tags.map((t) => t.name)), carried);
  const slugs = tags.map((t) => t.slug);
  assert.equal(new Set(slugs).size, slugs.length, 'two tags share an address');
  // The reference's own pages sit beside the tags' under /api/
  for (const taken of ['openai', 'search-json']) assert.ok(!slugs.includes(taken), `a tag's address is /api/${taken}/`);
  const missing: string[] = [];
  for (const locale of LOCALES) {
    const index = fileOf(localePath(locale, '/api/'));
    assert.ok(index, `the ${locale} index is not built`);
    const links = new Set(attrValues(readOut(index), 'href'));
    for (const tag of tags) {
      const path = localePath(locale, `/api/${tag.slug}/`);
      if (!fileOf(path)) missing.push(`${path} is not built`);
      if (!links.has(path)) missing.push(`the ${locale} index does not link to ${path}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('each route is drawn on its tag page in every language, its summary in English and its path as the document writes it', () => {
  const problems: string[] = [];
  const anchors = allOperations().map((o) => o.anchor);
  assert.equal(new Set(anchors).size, anchors.length, 'two routes share an anchor');
  for (const locale of LOCALES) {
    for (const tag of apiTags()) {
      const file = fileOf(localePath(locale, `/api/${tag.slug}/`));
      if (!file) continue;
      const html = readOut(file);
      const ids = new Set(attrValues(html, 'id'));
      const text = visibleText(html);
      for (const op of tag.operations) {
        if (!ids.has(op.anchor)) problems.push(`${file}: no element ${op.anchor}`);
        if (!text.includes(op.path)) problems.push(`${file}: ${op.path} is not on the page`);
        const summary = op.summary.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        if (!html.includes(`<span lang=en>${summary}</span>`)) problems.push(`${file}: the summary of ${op.method} ${op.path} is not marked as English`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('the search index holds every route, and each points at its element', () => {
  const index = JSON.parse(readOut('api/search.json')) as { routes: SearchRow[] };
  const doc = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')) as Doc;
  const expected = Object.entries(doc.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => `${method.toUpperCase()} ${path} ${op.summary}`));
  assert.deepEqual(index.routes.map(([method, path, summary]) => `${method} ${path} ${summary}`).sort(), expected.sort());
  const ids = new Map<string, Set<string>>();
  const broken: string[] = [];
  for (const [method, path, , tag, anchor] of index.routes) {
    const file = fileOf(`/api/${tag}/`);
    if (!file) {
      broken.push(`${method} ${path}: /api/${tag}/ is not built`);
      continue;
    }
    if (!ids.has(file)) ids.set(file, new Set(attrValues(readOut(file), 'id')));
    if (!ids.get(file)?.has(anchor)) broken.push(`${method} ${path}: no #${anchor} on /api/${tag}/`);
  }
  assert.deepEqual(broken, []);
});

test('the OpenAI-compatible page states its limit before anything else, and its examples are the document’s', () => {
  const blocks = usingItBlocks();
  for (const locale of LOCALES) {
    const file = fileOf(localePath(locale, '/api/openai/'));
    assert.ok(file, `the ${locale} OpenAI page is not built`);
    const html = readOut(file);
    const main = html.slice(html.indexOf('<main'));
    const limit = main.indexOf('class="callout api-limit"');
    assert.ok(limit > 0 && limit < main.indexOf('<h2'), `${file}: the limit is not above the first section`);
    const text = visibleText(main);
    assert.match(text, locale === 'en' ? /Anthropic’s terms do not cover serving other people/ : /Los términos de Anthropic no cubren/);
    // Each code block's text, with the colouring's spans taken out
    const shown = [...main.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => decode((m[1] ?? '').replace(/<[^>]+>/g, '')));
    for (const block of blocks) assert.ok(shown.includes(block.code.replace(/\n$/, '')), `${file}: an example is not the document's:\n${block.code}`);
  }
});
