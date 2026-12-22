import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { canonicalPieceTokens } from '../src/components/pieces/manifest.ts';
import { PIECE_TOKENS, readPiecePalette } from '../src/components/pieces/tokens.ts';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

/** A computed style that knows only the declarations of one theme, `var()` resolved as a browser does */
function styleOf(theme: 'dark' | 'light', change: Record<string, string> = {}) {
  const values = new Map<string, string>();
  for (const line of canonicalPieceTokens(css)[theme].split('\n')) {
    const [name, value] = line.split(': ') as [string, string];
    values.set(name, value);
  }
  for (const [name, value] of Object.entries(change)) values.set(name, value);
  return { colorScheme: theme, getPropertyValue: (name: string) => values.get(name) ?? '' };
}

test('every token the engine reads is declared in both themes', () => {
  const tokens = canonicalPieceTokens(css);
  for (const theme of ['dark', 'light'] as const)
    for (const token of Object.values(PIECE_TOKENS)) assert.match(tokens[theme], new RegExp(`^${token}: #[0-9a-f]{6}$`, 'm'), `${theme} ${token}`);
});

test('the palette is read from the tokens, the statuses resolved, the theme from color-scheme', () => {
  const dark = readPiecePalette(styleOf('dark'));
  assert.ok(dark);
  assert.equal(dark.dark, true);
  assert.equal(dark.colours.body, '#434851');
  assert.equal(dark.colours.light, '#5f92ff');
  // --piece-fail and --piece-wait are the status tokens, so they read as --bad and --warn
  assert.equal(dark.colours.fail, '#f87b7f');
  assert.equal(dark.colours.wait, '#f0b95c');
  const light = readPiecePalette(styleOf('light'));
  assert.ok(light);
  assert.equal(light.dark, false);
  assert.notEqual(light.colours.light, dark.colours.light);
});

test('values come trimmed, as getComputedStyle gives custom properties with their spaces', () => {
  const palette = readPiecePalette(styleOf('dark', { '--piece-mark': '  #dfe4ec ' }));
  assert.equal(palette?.colours.mark, '#dfe4ec');
});

test('a page without the tokens gets no palette, and the pieces stay pictures there', () => {
  assert.equal(readPiecePalette(styleOf('dark', { '--piece-light': '' })), null);
  assert.equal(readPiecePalette({ getPropertyValue: () => '' }), null);
});

test('without color-scheme on the style object, the property is read', () => {
  const style = styleOf('light');
  const palette = readPiecePalette({ getPropertyValue: (name: string) => (name === 'color-scheme' ? 'light' : style.getPropertyValue(name)) });
  assert.equal(palette?.dark, false);
});
