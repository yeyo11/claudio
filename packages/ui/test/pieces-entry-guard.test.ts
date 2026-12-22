// The ci-checks step that keeps three.js out of the web app's entry (plan chat-3d-steps §3.3), run on
// a fake build: it must pass when three sits behind an import(), and fail when a chunk the page loads
// at once holds it, directly or through a static import.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CHECKS = fileURLToPath(new URL('../../../scripts/ci-checks.mjs', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'pieces-entry-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

// three's core always carries this marker, minified or not
const THREE = 'var REVISION="188";if(typeof window<"u"){window.__THREE__?console.warn("dup"):window.__THREE__=REVISION}';

function build(name: string, files: Record<string, string>): string {
  const dist = join(scratch, name);
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><script type="module" crossorigin src="/assets/index.js"></script><link rel="modulepreload" crossorigin href="/assets/vendor.js">');
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dist, 'assets', file), text);
  return dist;
}

const check = (dist: string) => spawnSync(process.execPath, [CHECKS, '--only', 'three-entry', '--dist', dist], { encoding: 'utf8' });

test('three.js behind an import() passes', () => {
  const run = check(
    build('lazy', {
      'index.js': 'import{a as b}from"./vendor.js";const go=()=>import(`./scheduler.js`);export{go}',
      'vendor.js': 'export const a=1',
      'scheduler.js': `import{a}from"./vendor.js";${THREE}`,
    }),
  );
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /2 chunk\(s\) load with the page, none with three\.js/);
});

test('three.js reached by a static import from the entry fails, naming the path', () => {
  const run = check(
    build('static', {
      'index.js': 'import"./vendor.js";import{x}from"./pieces.js";console.log(x)',
      'vendor.js': 'export const a=1',
      'pieces.js': `export{s as x}from"./engine.js"`,
      'engine.js': `${THREE};export const s=1`,
    }),
  );
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /three\.js is in a chunk the entry loads statically: assets\/index\.js -> assets\/pieces\.js -> assets\/engine\.js/);
});

test('three.js in a preloaded chunk fails too', () => {
  const run = check(build('preload', { 'index.js': 'console.log(1)', 'vendor.js': THREE }));
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /assets\/vendor\.js/);
});

test('a build with no entry is an error, not a pass', () => {
  const run = check(build('empty', {}));
  assert.equal(run.status, 1);
});
