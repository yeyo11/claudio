import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { attrValues, ensureBuilt, fileOf, htmlPages, internal, readOut } from './helpers.ts';

before(ensureBuilt);

const ids = new Map<string, Set<string>>();
const idsOf = (file: string) => {
  let found = ids.get(file);
  if (!found) {
    found = new Set(attrValues(readOut(file), 'id'));
    ids.set(file, found);
  }
  return found;
};

test('every internal link, picture, stylesheet and script of every page resolves to a built file', () => {
  const broken: string[] = [];
  for (const file of htmlPages()) {
    const html = readOut(file);
    for (const value of [...attrValues(html, 'href'), ...attrValues(html, 'src')]) {
      const path = internal(value);
      if (path === undefined || path.startsWith('/#')) continue;
      if (!fileOf(path)) broken.push(`${file}: ${value}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every anchor points at an element that exists, on its own page or another', () => {
  const broken: string[] = [];
  for (const file of htmlPages()) {
    const html = readOut(file);
    for (const href of attrValues(html, 'href')) {
      const hash = href.indexOf('#');
      if (hash < 0) continue;
      const id = decodeURIComponent(href.slice(hash + 1));
      if (!id) continue;
      const page = href.slice(0, hash);
      let target: string | undefined = file;
      if (page !== '') {
        const path = internal(page);
        // Another site's anchors are not ours to check
        if (path === undefined) continue;
        target = fileOf(path);
      }
      if (!target || !idsOf(target).has(id)) broken.push(`${file}: ${href}`);
    }
  }
  assert.deepEqual(broken, []);
});
