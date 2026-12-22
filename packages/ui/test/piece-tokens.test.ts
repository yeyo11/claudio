import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

// The three places a theme is declared, as in term-tokens.test.ts
const darkStart = css.indexOf(':root {');
const lightStart = css.indexOf(":root[data-theme='light'] {");
const systemStart = css.indexOf(":root[data-theme='system'] {");
assert.ok(darkStart >= 0 && lightStart > darkStart && systemStart > lightStart, 'token blocks not found');
const blocks = {
  dark: css.slice(darkStart, lightStart),
  light: css.slice(lightStart, systemStart),
  system: css.slice(systemStart),
};

function declared(block: string, prefix: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of block.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) {
    const name = m[1] as string;
    if (name.startsWith(prefix)) found.set(name, (m[2] as string).trim());
  }
  return found;
}

function piece(theme: 'dark' | 'light', name: string): string {
  return declared(blocks[theme], name).get(name) as string;
}

// The names the engine reads (plan chat-3d-steps §4). A failure and a wait are statuses, so those two
// are the status tokens
const MATERIALS = ['--piece-body', '--piece-face', '--piece-base', '--piece-glass', '--piece-inlay', '--piece-mark', '--piece-light'];
const ALIASES: Record<string, string> = { '--piece-fail': 'var(--bad)', '--piece-wait': 'var(--warn)' };

for (const theme of ['dark', 'light', 'system'] as const) {
  test(`${theme}: every piece token is declared`, () => {
    const found = declared(blocks[theme], '--piece-');
    for (const name of MATERIALS) assert.match(found.get(name) ?? '', /^#[0-9a-f]{6}$/i, name);
    for (const [name, value] of Object.entries(ALIASES)) assert.equal(found.get(name), value, name);
    assert.deepEqual([...found.keys()].sort(), [...MATERIALS, ...Object.keys(ALIASES)].sort(), 'an undeclared or extra piece token');
  });
}

test('the light block and its system twin carry the same piece tokens', () => {
  assert.deepEqual([...declared(blocks.system, '--piece-')], [...declared(blocks.light, '--piece-')]);
});

test('the work light is a blue in both themes, and never the live cyan', () => {
  for (const theme of ['dark', 'light'] as const) {
    const hex = piece(theme, '--piece-light');
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
    assert.ok(b > g && g >= r, `${theme}: ${hex} is not a blue`);
    assert.notEqual(hex.toLowerCase(), (declared(blocks[theme], '--live').get('--live') ?? '').toLowerCase());
  }
});

test('the light theme lamp is darker than the dark theme one', () => {
  const lum = (hex: string) => [1, 3, 5].reduce((sum, i, k) => sum + parseInt(hex.slice(i, i + 2), 16) * [0.2126, 0.7152, 0.0722][k]!, 0);
  assert.ok(lum(piece('light', '--piece-light')) < lum(piece('dark', '--piece-light')));
});

test('no material is a status colour', () => {
  for (const theme of ['dark', 'light'] as const) {
    const status = new Set(['--ok', '--warn', '--bad', '--live', '--idle'].map((n) => (declared(blocks[theme], n).get(n) ?? '').toLowerCase()));
    for (const name of MATERIALS) assert.ok(!status.has(piece(theme, name).toLowerCase()), `${theme} ${name}`);
  }
});
