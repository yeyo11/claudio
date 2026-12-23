import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { filesUnder, SITE } from './helpers.ts';

/** Every stylesheet the site's own code ships: src/ and app/, whichever task wrote it */
const stylesheets = () => [...filesUnder(join(SITE, 'src')).map((f) => `src/${f}`), ...filesUnder(join(SITE, 'app')).map((f) => `app/${f}`)].filter((f) => f.endsWith('.css'));

/** The declarations of a stylesheet, as `property: value`, with the comments and selectors left out */
function declarations(css: string): { property: string; value: string }[] {
  const out: { property: string; value: string }[] = [];
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const block of plain.matchAll(/\{([^{}]*)\}/g)) {
    for (const part of (block[1] ?? '').split(';')) {
      const colon = part.indexOf(':');
      if (colon < 0) continue;
      out.push({ property: part.slice(0, colon).trim(), value: part.slice(colon + 1).trim() });
    }
  }
  return out;
}

test('the site has stylesheets to check', () => {
  assert.ok(stylesheets().includes('src/styles/site.css'));
});

test("the site's styles take colours, radii and durations from the tokens", () => {
  const problems: string[] = [];
  for (const file of stylesheets()) {
    // site.css defines the site's own scale as custom properties; that is the one place for a raw value
    const definesScale = file === 'src/styles/site.css';
    for (const { property, value } of declarations(readFileSync(join(SITE, file), 'utf8'))) {
      const where = `${file}: ${property}: ${value}`;
      // #fff on the brand gradient is the one colour the design system allows outside the tokens
      for (const hex of value.match(/#[0-9a-f]{3,8}\b/gi) ?? []) if (hex.toLowerCase() !== '#fff') problems.push(`${where} (a hex colour)`);
      if (/\brgba?\(/i.test(value)) problems.push(`${where} (rgb())`);
      const custom = property.startsWith('--');
      if (custom && definesScale) continue;
      if (/radius/i.test(property) && /\d(?:\.\d+)?px\b/.test(value)) problems.push(`${where} (a pixel radius)`);
      if (/(?:^|[\s,(])\d*\.?\d+ms\b/.test(value)) problems.push(`${where} (a millisecond value)`);
    }
  }
  assert.deepEqual(problems, []);
});
