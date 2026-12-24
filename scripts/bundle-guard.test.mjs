// The bundle guard (scripts/bundle-guard.mjs) on small bundles written here: what it refuses, and the
// look-alikes in comments and text it must leave alone. The real bundles are checked by
// apps/api/scripts/bundle.mjs itself, and run by scripts/bundle-smoke.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkBundle } from './bundle-guard.mjs';

function bundle(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-bundle-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, code] of Object.entries(files)) writeFileSync(join(dir, name), code);
  return dir;
}

test("a UMD factory's renamed require of a relative path is refused, with the module it came from", (t) => {
  const dir = bundle(t, {
    'server.mjs': [
      '// ../../node_modules/.pnpm/jsonc-parser@3.3.1/node_modules/jsonc-parser/lib/umd/main.js',
      '(function(factory) { factory(__require, {}); })(function(require2, exports2) {',
      '  const formatter = require2("./impl/format");',
      '});',
      '',
    ].join('\n'),
  });
  const { problems } = checkBundle(dir);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].path, './impl/format');
  assert.equal(problems[0].line, 3);
  assert.match(problems[0].module, /jsonc-parser\/lib\/umd\/main\.js$/);
});

test('require, __require and a relative dynamic import of a file the bundle lacks are refused', (t) => {
  const dir = bundle(t, {
    'api.mjs': 'const a = require("../lib/a.js");\nconst b = __require(\'./b\');\nconst c = await import("./missing.mjs");\n',
  });
  assert.deepEqual(
    checkBundle(dir).problems.map((p) => p.path).sort(),
    ['../lib/a.js', './b', './missing.mjs'],
  );
});

test('a file read beside the bundle through import.meta.url is refused unless it ships there or is a checked source fallback', (t) => {
  const dir = bundle(t, {
    'api.mjs': [
      'const schema = new URL(`../../schema/${name}.schema.json`, import.meta.url);',
      'const mcp = new URL("./mcp.mjs", import.meta.url);',
      'const source = new URL("../../mcp/src/main.ts", import.meta.url);',
      '',
    ].join('\n'),
    'mcp.mjs': 'export {};\n',
  });
  assert.deepEqual(
    checkBundle(dir).problems.map((p) => p.path),
    ['../../schema/*.schema.json'],
  );
});

test('look-alikes in comments, strings and template text, bare packages and node: built-ins pass', (t) => {
  const dir = bundle(t, {
    'api.mjs': [
      '/**',
      " * @param {import('../fastify').FastifyInstance} server",
      ' */',
      '// require("./not/a/call")',
      'const prompt = `Then write require("./impl/format") in the file`;',
      'const text = "import(\'./x.mjs\')";',
      'const ws = __require("bufferutil");',
      'const fs = __require("node:fs");',
      'const kerberos = await import("kerberos");',
      '',
    ].join('\n'),
  });
  assert.deepEqual(checkBundle(dir).problems, []);
});
