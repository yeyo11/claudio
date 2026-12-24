import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseFrontMatter } from '../src/content/frontmatter.ts';
import { Markdown } from '../src/content/Markdown.tsx';
import { listGuides, readGuide } from '../src/content/guides.ts';
import { highlight } from '../src/content/highlight.ts';
import { headingsOf, parseContent, slugify } from '../src/content/markdown.ts';
import { LOCALES } from '../src/i18n/index.ts';
import { routePath } from '../src/shell/routes.ts';
import { ensureBuilt, fileOf, readOut } from './helpers.ts';

test('front matter: flat keys, quoted or not, and the body after it', () => {
  const { data, body } = parseFrontMatter('---\ntitle: "Run it: now"\norder: 3\nupdated: 2026-12-24\nnote: \'it\'\'s\'\n---\n\n# Body\n');
  assert.deepEqual(data, { title: 'Run it: now', order: '3', updated: '2026-12-24', note: "it's" });
  assert.equal(body, '\n# Body\n');
  assert.throws(() => parseFrontMatter('# no front matter'), /no front matter/);
  assert.throws(() => parseFrontMatter('---\ntitle: x\n'), /never closed/);
});

test('headings get ids from their words, without accents, numbered when they repeat', () => {
  assert.equal(slugify('Cómo empezar, rápido'), 'como-empezar-rapido');
  const doc = parseContent('## Qué necesitas\n\ntext\n\n### Más\n\n## Qué necesitas\n');
  assert.deepEqual(
    headingsOf(doc).map((h) => [h.id, h.depth]),
    [
      ['que-necesitas', 2],
      ['mas', 3],
      ['que-necesitas-2', 2],
    ],
  );
});

const render = (markdown: string) => renderToStaticMarkup(createElement(Markdown, { doc: parseContent(markdown), labels: { copy: 'Copy', copied: 'Copied', failed: 'Could not copy', copyCode: 'Copy the code' } }));

test('raw HTML in a guide stays text', () => {
  const html = render('<script>alert(1)</script>\n\nA <b>bold</b> word\n');
  assert.ok(!html.includes('<script') && !html.includes('<b>'), html);
  assert.ok(html.includes('&lt;script&gt;'), html);
});

test('a guide renders to headings with ids, lists, links and highlighted code with a copy button', () => {
  const html = render('## Get going\n\n- one\n- [two](/install/)\n\n```sh\npnpm dev\n```\n');
  assert.match(html, /<h2 id="get-going">Get going<\/h2>/);
  assert.match(html, /<ul><li><span>one<\/span><\/li><li><span><a href="\/install\/" class="link">two<\/a><\/span><\/li><\/ul>/);
  assert.match(html, /<div class="code" data-lang="sh"><pre tabindex="0"><code><span class="sx-fn">pnpm<\/span> dev<\/code><\/pre><button[^>]*class="copy"[^>]*aria-label="Copy the code"/);
});

test('code is coloured in the syntax roles the tokens define', () => {
  const roles = (code: string, lang: string) => highlight(code, lang).filter((t) => t.role).map((t) => [t.text, t.role]);
  assert.deepEqual(roles('pnpm install --frozen-lockfile # once', 'bash'), [
    ['pnpm', 'fn'],
    ['--frozen-lockfile', 'kw'],
    ['# once', 'com'],
  ]);
  assert.deepEqual(roles('{"port": 8797, "on": true}', 'json'), [
    ['"port"', 'fn'],
    ['8797', 'num'],
    ['"on"', 'fn'],
    ['true', 'kw'],
  ]);
  assert.deepEqual(roles('const a = run("x"); // go', 'ts'), [
    ['const', 'kw'],
    ['run', 'fn'],
    ['"x"', 'str'],
    ['// go', 'com'],
  ]);
  assert.deepEqual(highlight('anything', 'brainfuck'), [{ text: 'anything' }]);
  const text = 'export FOO="bar" && echo $FOO';
  assert.equal(
    highlight(text, 'sh')
      .map((t) => t.text)
      .join(''),
    text,
  );
});

test('every guide has the front matter the site needs', () => {
  for (const locale of LOCALES) {
    for (const meta of listGuides(locale)) {
      const guide = readGuide(locale, meta.slug);
      assert.ok(guide.title && guide.description, `${locale}/${meta.slug}`);
      assert.ok(guide.doc.children.length > 0, `${locale}/${meta.slug} has no body`);
    }
  }
});

test('a built guide has linkable headings, its table of contents, and code with a copy button', () => {
  ensureBuilt();
  for (const locale of LOCALES) {
    const [first] = listGuides(locale);
    assert.ok(first, `no guide in ${locale}`);
    const guide = readGuide(locale, first.slug);
    const file = fileOf(routePath('guide', locale, first.slug));
    assert.ok(file, `${first.slug} is not built in ${locale}`);
    const html = readOut(file);
    for (const h of guide.headings) {
      assert.match(html, new RegExp(`<h${h.depth} id="${h.id}"`), `heading ${h.id} has no id in ${file}`);
      if (guide.headings.length > 1) assert.ok(html.includes(`href="#${h.id}"`), `the table of contents of ${file} lacks ${h.id}`);
    }
    if (guide.doc.children.some((b) => b.type === 'code')) {
      assert.match(html, /<div class="code"/);
      assert.match(html, /class="sx-[a-z]+"/);
      assert.match(html, /<button[^>]*class="copy"/);
    }
  }
});

test('a short inline literal is marked to stay whole, and only a long one may break', () => {
  const html = render('Run `pnpm install` from `https://github.com/yeyo11/claudio/blob/main/docs/x.md`.\n');
  assert.match(html, /<code>pnpm install<\/code>/);
  assert.match(html, /<code data-long="true">https:/);
});
