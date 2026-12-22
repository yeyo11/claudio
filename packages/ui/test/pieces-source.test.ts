// What the pieces' source must never do (plan chat-3d-steps §3.1, §3.3, §4): write a colour of its
// own, or pull three.js into the chat's chunk by a static import.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';

interface Node {
  type: string;
  [key: string]: unknown;
}

function visit(node: unknown, fn: (node: Node) => void): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) visit(child, fn);
    return;
  }
  const n = node as Node;
  if (typeof n.type === 'string') fn(n);
  for (const value of Object.values(n)) visit(value, fn);
}

const parse = (file: string, text: string): unknown => parseSync(file, text, { lang: file.endsWith('x') ? 'tsx' : 'ts' }).program;

const PIECES = resolve(dirname(fileURLToPath(import.meta.url)), '../src/components/pieces');
const sources = readdirSync(PIECES)
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => join(PIECES, file));

/** The code alone: a comment may name a colour, a literal may not */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('no hex colour or hex number in pieces/: colours come from the --piece-* tokens', () => {
  const found = sources.flatMap((file) =>
    [...code(readFileSync(file, 'utf8')).matchAll(/#[0-9a-fA-F]{3,8}\b|\b0x[0-9a-fA-F]+\b/g)].map((m) => `${relative(PIECES, file)}: ${m[0]}`),
  );
  assert.deepEqual(found, []);
});

test('only engine.ts imports three.js', () => {
  const importers = sources.filter((file) => /from ['"]three(?:\/|['"])/.test(readFileSync(file, 'utf8'))).map((file) => relative(PIECES, file));
  assert.deepEqual(importers, ['engine.ts']);
});

/** The modules a file reaches by imports that stay at runtime: no `import type`, no `import()` */
function staticImports(file: string): string[] {
  const found: string[] = [];
  visit(parse(file, readFileSync(file, 'utf8')), (node) => {
    if (node.type !== 'ImportDeclaration' && node.type !== 'ExportNamedDeclaration' && node.type !== 'ExportAllDeclaration') return;
    const source = node.source as { value?: unknown } | null;
    if (typeof source?.value !== 'string') return;
    if (node.importKind === 'type' || node.exportKind === 'type') return;
    const specifiers = (node.specifiers as { importKind?: string; exportKind?: string }[] | undefined) ?? [];
    if (specifiers.length > 0 && specifiers.every((s) => s.importKind === 'type' || s.exportKind === 'type')) return;
    found.push(source.value);
  });
  return found;
}

test("the chat's chunk reaches neither three.js, the engine, the runtime nor the probe but by import()", () => {
  const reached = new Set<string>();
  const queue = [join(PIECES, 'index.ts')];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (reached.has(file)) continue;
    reached.add(file);
    for (const specifier of staticImports(file)) {
      if (specifier.startsWith('.')) queue.push(resolve(dirname(file), specifier));
      else reached.add(specifier);
    }
  }
  const names = [...reached].map((entry) => (entry.startsWith('/') ? relative(PIECES, entry) : entry)).sort();
  assert.deepEqual(names, ['StepPiece.tsx', 'index.ts', 'loader.ts', 'pictures.ts', 'react', 'tokens.ts']);
});

test('the loader fetches the probe and the runtime lazily', () => {
  const loader = readFileSync(join(PIECES, 'loader.ts'), 'utf8');
  assert.match(loader, /import\('\.\/policy\.ts'\)/);
  assert.match(loader, /import\('\.\/scheduler\.ts'\)/);
});
