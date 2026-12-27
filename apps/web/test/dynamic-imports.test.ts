import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Every lazy component goes through `lazyChunk` (packages/ui/src/lib/chunks.tsx). A bare `React.lazy`
// hands a chunk that would not load to the nearest error boundary, and React logs whatever a boundary
// catches: a navigation that aborted the dashboard's widget chunks failed mesh-channel.spec.mjs with
// "Failed to fetch dynamically imported module" for pulse, machine, forYou, live and flows.

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
const SOURCES = ['apps/web/src', 'packages/ui/src', 'packages/chat-ui/src'];
/** The one place `React.lazy` is called, wrapped */
const HELPER = 'packages/ui/src/lib/chunks.tsx';

function sources(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(rel);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [rel] : [];
  });
}

// `lazy` among the names imported from 'react', or `React.lazy(`
const IMPORTS_LAZY = /import\s*\{[^}]*\blazy\b[^}]*\}\s*from\s*'react'/;
const CALLS_REACT_LAZY = /\bReact\.lazy\s*\(/;

test('no lazy component skips lazyChunk', () => {
  const offenders = SOURCES.flatMap(sources).filter((file) => {
    if (file.split(path.sep).join('/') === HELPER) return false;
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    return IMPORTS_LAZY.test(text) || CALLS_REACT_LAZY.test(text);
  });
  assert.deepEqual(offenders, [], 'use lazyChunk (or lazyPage, for a route) from @claudio/ui/lib/chunks instead of React.lazy');
});

test('the helper itself is still where React.lazy is called', () => {
  assert.match(readFileSync(path.join(ROOT, HELPER), 'utf8'), IMPORTS_LAZY);
});
