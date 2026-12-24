import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { en } from '../src/i18n/en.ts';
import { es } from '../src/i18n/es.ts';
import { SITE } from './helpers.ts';

/** Where two copies differ in shape: a key one has and the other lacks, or a list of another length */
function differences(a: unknown, b: unknown, path: string): string[] {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return [`${path}: a list in one language only`];
    if (a.length !== b.length) return [`${path}: ${a.length} items in English, ${b.length} in Spanish`];
    return a.flatMap((item, i) => differences(item, b[i], `${path}[${i}]`));
  }
  const objA = typeof a === 'object' && a !== null;
  const objB = typeof b === 'object' && b !== null;
  if (objA !== objB) return [`${path}: an object in one language only`];
  if (!objA || !objB) return typeof a === typeof b ? [] : [`${path}: a ${typeof a} in English, a ${typeof b} in Spanish`];
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return [
    ...ka.filter((k) => !kb.includes(k)).map((k) => `${path}.${k}: only in English`),
    ...kb.filter((k) => !ka.includes(k)).map((k) => `${path}.${k}: only in Spanish`),
    ...ka.filter((k) => kb.includes(k)).flatMap((k) => differences((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`)),
  ];
}

test('the English and Spanish dictionaries have the same keys, all the way down', () => {
  assert.deepEqual(differences(en, es, 'dictionary'), []);
});

test("every task's copy file (src/i18n/<task>.en.ts) has a Spanish twin with the same keys", async () => {
  const dir = join(SITE, 'src', 'i18n');
  const files = readdirSync(dir);
  for (const file of files.filter((f) => f.endsWith('.en.ts'))) {
    const twin = file.replace(/\.en\.ts$/, '.es.ts');
    assert.ok(files.includes(twin), `src/i18n/${file} has no src/i18n/${twin}`);
    const english = (await import(pathToFileURL(join(dir, file)).href)) as Record<string, unknown>;
    const spanish = (await import(pathToFileURL(join(dir, twin)).href)) as Record<string, unknown>;
    assert.deepEqual(differences(english, spanish, file.replace(/\.en\.ts$/, '')), [], `src/i18n/${file} and ${twin} differ`);
  }
  for (const file of files.filter((f) => f.endsWith('.es.ts'))) {
    assert.ok(files.includes(file.replace(/\.es\.ts$/, '.en.ts')), `src/i18n/${file} has no English twin`);
  }
});

test('no copy is left empty in either language', () => {
  const empty = (value: unknown, path: string): string[] => {
    if (typeof value === 'string') return value.trim() ? [] : [path];
    if (Array.isArray(value)) return value.flatMap((v, i) => empty(v, `${path}[${i}]`));
    if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([k, v]) => empty(v, `${path}.${k}`));
    return [];
  };
  assert.deepEqual([...empty(en, 'en'), ...empty(es, 'es')], []);
});
