// CLAUDIO-2: a browser's translator replaced the text nodes React owns, the next commit threw from
// react-dom, and the route's error page took the whole app. The app has its own languages, so the
// built page tells browsers not to translate it. The ci-checks step reads the page the build wrote;
// here it is run on fake builds, so it is known to fail on a page that lacks either mark.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CHECKS = fileURLToPath(new URL('../../../scripts/ci-checks.mjs', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'no-translate-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const META = '<meta name="google" content="notranslate" />';

function build(name: string, html: string): string {
  const dist = join(scratch, name);
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'index.html'), html);
  return dist;
}

const check = (dist: string) => spawnSync(process.execPath, [CHECKS, '--only', 'no-translate', '--dist', dist], { encoding: 'utf8' });

test('a page with translate="no" on <html> and the notranslate meta passes', () => {
  const run = check(build('both', `<!doctype html>\n<html lang="en" translate="no">\n  <head>\n    ${META}\n  </head>\n</html>`));
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('a page without translate="no" on <html> fails, naming it', () => {
  const run = check(build('no-attribute', `<!doctype html><html lang="en"><head>${META}</head><body translate="no"></body></html>`));
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /translate="no"/);
});

test('a page without the notranslate meta fails, naming it', () => {
  const run = check(build('no-meta', '<!doctype html><html translate="no" lang="en"><head><meta name="description" content="notranslate" /></head></html>'));
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /notranslate/);
});

test("the web app's own index.html carries both, for the dev server too", () => {
  const run = check(fileURLToPath(new URL('..', import.meta.url)));
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
