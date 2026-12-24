// The source-map steps of a release (scripts/sentry-sourcemaps.mjs), against a fake CLI: nothing here
// downloads the real one or reaches Sentry.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('sentry-sourcemaps.mjs', import.meta.url));

/** A scratch directory with a CLI that records what it is asked and does nothing else */
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-sourcemaps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = join(dir, 'calls.log');
  const fake = join(dir, 'sentry');
  writeFileSync(fake, `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
  chmodSync(fake, 0o755);
  const run = (args, env = {}) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, SENTRY_CLI: fake, ...env } });
  const called = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  return { dir, run, called };
}

function built(dir) {
  const dist = join(dir, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  mkdirSync(join(dist, 'node_modules', 'dep'), { recursive: true });
  for (const name of ['server.mjs', 'assets/index.js', 'node_modules/dep/index.js']) {
    writeFileSync(join(dist, name), `// ${name}\n`);
    writeFileSync(join(dist, `${name}.map`), '{}\n');
  }
  return dist;
}

test('collect moves every map out, each with its script, and leaves node_modules alone', (t) => {
  const { dir, run, called } = scratch(t);
  const dist = built(dir);
  const into = join(dir, 'maps');
  const done = run(['collect', dist], { CLAUDIO_SOURCEMAPS: into });
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(called(), [['sourcemap', 'inject', dist, '--ignore', 'node_modules/**']]);
  const kept = join(into, dist.slice(1));
  for (const name of ['server.mjs', 'assets/index.js']) {
    assert.equal(existsSync(join(dist, `${name}.map`)), false, `${name}.map still ships`);
    assert.equal(existsSync(join(dist, name)), true);
    assert.equal(existsSync(join(kept, name)), true);
    assert.equal(existsSync(join(kept, `${name}.map`)), true);
  }
  assert.equal(existsSync(join(dist, 'node_modules/dep/index.js.map')), true);
});

test('collect does nothing for a build that asked for no maps, and fails one that emitted none', (t) => {
  const { dir, run, called } = scratch(t);
  const dist = built(dir);
  assert.equal(run(['collect', dist]).status, 0);
  assert.deepEqual(called(), []);
  assert.equal(existsSync(join(dist, 'server.mjs.map')), true);
  const bare = join(dir, 'bare');
  mkdirSync(bare);
  assert.notEqual(run(['collect', bare], { CLAUDIO_SOURCEMAPS: join(dir, 'maps') }).status, 0);
});

test('upload and release say the token is missing and succeed', (t) => {
  const { dir, run, called } = scratch(t);
  for (const args of [['upload', dir, 'claudio@1.2.3'], ['release', 'claudio@1.2.3']]) {
    const done = run(args, { SENTRY_AUTH_TOKEN: '' });
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /::notice .*SENTRY_AUTH_TOKEN is not set/);
  }
  assert.deepEqual(called(), []);
});

test('with a token they name the project and the release', (t) => {
  const { dir, run, called } = scratch(t);
  const env = { SENTRY_AUTH_TOKEN: 'sntrys_fake' };
  assert.equal(run(['upload', dir, 'claudio@1.2.3'], env).status, 0);
  assert.equal(run(['release', 'claudio@1.2.3'], env).status, 0);
  assert.deepEqual(called(), [
    ['sourcemap', 'upload', 'jose-garrido-dev/claudio', dir, '--release', 'claudio@1.2.3'],
    ['release', 'create', 'jose-garrido-dev/claudio@1.2.3', '--project', 'claudio'],
    ['release', 'set-commits', 'jose-garrido-dev/claudio@1.2.3', '--auto'],
    ['release', 'finalize', 'jose-garrido-dev/claudio@1.2.3'],
  ]);
});
