import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exactPattern, missingNames, splitNames } from './runner-tests.mjs';

const here = dirname(fileURLToPath(import.meta.url));

test('a name pattern matches its own test name and no other, whatever the name holds', () => {
  const names = ["a peer's own tab (and its port) keeps stop() / start()", 'E2E_SHARD=k/N: every spec once', 'E2E_SHARD=k/N: every spec once, twice', 'a.b*c?d[e]{f}|g^h$i\\j'];
  for (const name of names) {
    const re = new RegExp(exactPattern(name));
    assert.deepEqual(names.filter((n) => re.test(n)), [name]);
  }
});

test('the harness tests split longest first, every name in exactly one share, no share empty', () => {
  const timings = { a: 40, b: 30, c: 20, d: 10, e: 5 };
  const shares = splitNames(['a', 'b', 'c', 'd', 'e'], timings, 3);
  assert.deepEqual(shares.flatMap((s) => s.names).sort(), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(shares.map((s) => s.seconds), [40, 35, 30]);
  assert.equal(splitNames(['a', 'b'], timings, 4).length, 2, 'more processes than tests leaves none idle');
});

test('a name with no result line in the output is reported as never run, a skipped one is not', () => {
  const output = ['✔ first test (12.5ms)', '﹣ second test (0.1ms) # SKIP', '✖ third (and last) test (3s)', 'ℹ tests 3'].join('\n');
  assert.deepEqual(missingNames(output, ['first test', 'second test', 'third (and last) test']), []);
  assert.deepEqual(missingNames('ℹ tests 1\nℹ pass 1', ['first test']), ['first test'], 'a file whose tests were all filtered out still counts one test');
});

test('the names of a file are listed without running any of its tests', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-test-names-'));
  try {
    const file = join(dir, 'probe.test.mjs');
    writeFileSync(file, `import { test } from 'node:test';\nfor (const s of ['one', 'two']) test(\`\${s} runs\`, () => { process.exit(9); });\ntest('three', { skip: true }, () => {});\n`);
    const listed = spawnSync(process.execPath, ['--import', join(here, 'test-names.mjs'), file], { encoding: 'utf8' });
    assert.equal(listed.status, 0, listed.stderr);
    assert.deepEqual(JSON.parse(listed.stdout.trim()), ['one runs', 'two runs', 'three']);

    writeFileSync(file, `import { describe } from 'node:test';\ndescribe('a suite', () => {});\n`);
    assert.notEqual(spawnSync(process.execPath, ['--import', join(here, 'test-names.mjs'), file]).status, 0, 'a file that uses what the stand-in lacks fails instead of listing nothing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
