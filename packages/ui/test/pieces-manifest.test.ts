// The static pictures are raster art with baked colour, the one exception to "colour from classes"
// (plan chat-3d-steps §3.5): this keeps them honest. They must have been drawn from the tokens and the
// engine as they are now; when not, `TMPDIR=/tmp node scripts/render-pieces.mjs` draws them again.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { canonicalPieceTokens, type PiecesManifest } from '../src/components/pieces/manifest.ts';
import { PIECE_PICTURES, pictureFile } from '../src/components/pieces/pictures.ts';

const PIECES = new URL('../src/components/pieces/', import.meta.url);
const ASSETS = new URL('assets/', PIECES);
const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const engine = readFileSync(new URL('engine.ts', PIECES), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('manifest.json', ASSETS), 'utf8')) as PiecesManifest;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const RERENDER = 'draw them again: TMPDIR=/tmp node scripts/render-pieces.mjs';

/** Why the pictures no longer match their sources; empty when they do */
function stale(tokensCss: string, engineSource: string): string[] {
  const reasons: string[] = [];
  if (manifest.engine !== sha256(engineSource)) reasons.push('engine.ts changed since the pictures were drawn');
  const tokens = canonicalPieceTokens(tokensCss);
  for (const theme of ['dark', 'light'] as const)
    if (manifest.tokens[theme] !== sha256(tokens[theme])) reasons.push(`the ${theme} --piece-* values changed since the pictures were drawn`);
  return reasons;
}

test('the pictures were drawn from engine.ts and the --piece-* tokens as they are now', () => {
  assert.deepEqual(stale(css, engine), [], RERENDER);
});

test('the check fails when a --piece-* value, a status it resolves to, or engine.ts changes', () => {
  assert.deepEqual(stale(css.replace('--piece-light: #5f92ff;', '--piece-light: #5f92fe;'), engine), ['the dark --piece-* values changed since the pictures were drawn']);
  // --piece-fail is var(--bad): a new --bad is a new failed check
  assert.deepEqual(stale(css.replace('--bad: #b91c1c;', '--bad: #b91c1d;'), engine), ['the light --piece-* values changed since the pictures were drawn']);
  assert.deepEqual(stale(css, `${engine}\n`), ['engine.ts changed since the pictures were drawn']);
  // a token outside the set leaves them alone
  assert.deepEqual(stale(css.replace(/--accent: [^;]+;/, '--accent: #123456;'), engine), []);
});

/** A WebP's canvas size, from its first chunk (lossy, lossless or extended) */
function webpSize(data: Buffer): [number, number] {
  assert.equal(data.toString('ascii', 0, 4), 'RIFF');
  assert.equal(data.toString('ascii', 8, 12), 'WEBP');
  const chunk = data.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return [1 + data.readUIntLE(24, 3), 1 + data.readUIntLE(27, 3)];
  if (chunk === 'VP8L') {
    const bits = data.readUInt32LE(21);
    return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)];
  }
  if (chunk === 'VP8 ') return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff];
  throw new Error(`unknown WebP chunk ${chunk}`);
}

test('every pose of every kind has its picture in both themes, and nothing else is there', () => {
  const expected = (['dark', 'light'] as const).flatMap((theme) => PIECE_PICTURES.map((picture) => pictureFile(picture, theme)));
  assert.deepEqual([...manifest.pictures].sort(), [...expected].sort());
  assert.deepEqual(
    readdirSync(ASSETS)
      .filter((file) => file.endsWith('.webp'))
      .sort(),
    [...expected].sort(),
  );
});

test('each picture is a WebP of 136 px, twice the desktop box, drawn on a hardware GPU', () => {
  assert.equal(manifest.size, 136);
  assert.doesNotMatch(manifest.renderer, /swiftshader|llvmpipe|softpipe|virgl|software/i);
  for (const file of manifest.pictures) assert.deepEqual(webpSize(readFileSync(new URL(file, ASSETS))), [136, 136], file);
});

test('the pictures weigh 130 KB or less in all (plan §6)', () => {
  const bytes = manifest.pictures.reduce((sum, file) => sum + statSync(new URL(file, ASSETS)).size, 0);
  assert.ok(bytes <= 130 * 1024, `${bytes} bytes`);
});
