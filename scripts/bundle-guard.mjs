#!/usr/bin/env node
// Fails when a bundle in apps/api/dist reaches at run time for a file beside a module it was built
// from. Every bundle ships alone (the desktop's resources/server, the image's /app, an update overlay),
// so a relative path that esbuild left for run time names a file nobody shipped. 0.24.0 went out with
// one: jsonc-parser's UMD build does `require('./impl/format')` inside a factory esbuild cannot follow,
// and the desktop's Harnesses tab said "Cannot find module './impl/format'"
// (docs/decisions/test-the-bundle.md). Every test ran on source, where the file is there.
//
//   node scripts/bundle-guard.mjs [dist-dir]     apps/api/dist by default
//
// apps/api/scripts/bundle.mjs runs it after every bundle, so the image, the desktop package and the
// release fail at their build rather than on a person's machine. It parses each file (espree, the
// parser ESLint uses), so a path in a comment or in a template's text is not mistaken for a call.
// Three shapes are refused:
//   - a call of require, or of a renamed one (`require2`, `__require`), with a relative path;
//   - an `import()` of a relative path that is not in the dist directory;
//   - `new URL(<relative>, import.meta.url)` whose file is not in the dist directory, unless it is a
//     known fallback to the source tree that the code checks for first (ALLOWED below).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as espree from 'espree';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Relative URLs that may name a missing file: each is the source-tree fallback of a lookup that
 * tries the bundled file first and checks the fallback exists before using it.
 */
export const ALLOWED = new Map([
  ['../../mcp/src/main.ts', 'packages/core/src/mcp.ts runs the MCP server from source only when the file exists (development)'],
  ['./host/main.ts', 'packages/core/src/terminals/host.ts runs the terminal host from source only when the file exists (development)'],
]);

const REQUIRE = /^_*require\d*$/;
const isRelative = (text) => text.startsWith('./') || text.startsWith('../');

/** The path's text with each `${…}` as `*`, or null when the node is no string */
function staticText(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked ?? q.value.raw).join('*');
  return null;
}

const isImportMetaUrl = (node) =>
  node?.type === 'MemberExpression' && node.object?.type === 'MetaProperty' && node.object.meta?.name === 'import' && node.property?.name === 'url';

/** Whether `path` (with `*` for what is computed) is in the dist directory: the file, or for a pattern the directory before the first `*` */
function shipped(file, path) {
  const target = resolve(dirname(file), path);
  if (!path.includes('*')) return existsSync(target);
  const prefix = target.slice(0, target.indexOf('*'));
  return existsSync(prefix.endsWith('/') ? prefix : dirname(prefix));
}

function walk(node, visit) {
  const stack = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    visit(current);
    for (const key in current) {
      if (key === 'parent' || key === 'loc' || key === 'range') continue;
      const value = current[key];
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child.type === 'string') stack.push(child);
      } else if (value && typeof value.type === 'string') stack.push(value);
    }
  }
}

/** The module esbuild placed the line in: the nearest `// <path>` comment above it */
function moduleAt(lines, line) {
  for (let i = line - 1; i >= 0; i -= 1) {
    const match = /^\/\/ (\S+\.[cm]?[jt]sx?)$/.exec(lines[i] ?? '');
    if (match) return match[1];
  }
  return '(unknown module)';
}

const RELATIVE_REQUIRE = (path) => (isRelative(path) ? 'a require of a relative path at run time: the bundle ships alone, so that file is not beside it' : null);
const RELATIVE_IMPORT = (file, path) => (isRelative(path) && !shipped(file, path) ? 'an import() of a relative path that is not in the bundle' : null);
const RELATIVE_URL = (file, path) =>
  isRelative(path) && !ALLOWED.has(path) && !shipped(file, path) ? 'a file read beside the bundle (new URL(…, import.meta.url)) that is not in it' : null;

/** The problems as the parser sees them: only real calls, not their look-alikes in comments or text */
function parsedProblems(file, code) {
  const ast = espree.parse(code, { ecmaVersion: 'latest', sourceType: 'module', loc: true, range: true });
  const lines = code.split('\n');
  const problems = [];
  const report = (node, path, why) => {
    if (why) problems.push({ file, line: node.loc.start.line, call: code.slice(node.range[0], node.range[1]).slice(0, 120), path, module: moduleAt(lines, node.loc.start.line), why });
  };
  walk(ast, (node) => {
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && REQUIRE.test(node.callee.name)) {
      const path = staticText(node.arguments[0]);
      if (path !== null) report(node, path, RELATIVE_REQUIRE(path));
    } else if (node.type === 'ImportExpression') {
      const path = staticText(node.source);
      if (path !== null) report(node, path, RELATIVE_IMPORT(file, path));
    } else if (node.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'URL' && isImportMetaUrl(node.arguments[1])) {
      const path = staticText(node.arguments[0]);
      if (path !== null) report(node, path, RELATIVE_URL(file, path));
    }
  });
  return problems;
}

// What the parser would look at, found by text: every call it can flag matches one of these, so a
// file where none is a problem needs no parse. Parsing api.mjs and server.mjs takes about 5 s, and
// the bundle runs in a few of the API's tests as well as in every build.
const STRING = String.raw`\s*(?:"([^"\n]*)"|'([^'\n]*)'|\x60([^\x60]*)\x60)`;
const CANDIDATES = [
  { pattern: new RegExp(String.raw`\b_*require\d*\s*\(` + STRING, 'g'), why: (_file, path) => RELATIVE_REQUIRE(path) },
  { pattern: new RegExp(String.raw`\bimport\s*\(` + STRING, 'g'), why: RELATIVE_IMPORT },
  { pattern: new RegExp(String.raw`\bnew\s+URL\s*\(` + STRING + String.raw`\s*,\s*import\.meta\.url`, 'g'), why: RELATIVE_URL },
];

/** Whether the match sits on a line of a block or line comment (`* …`, `// …`), as JSDoc's `import('../x')` types do */
function onCommentLine(code, index) {
  const start = code.lastIndexOf('\n', index) + 1;
  const head = code.slice(start, index).trimStart();
  return head.startsWith('*') || head.startsWith('//') || head.startsWith('/*');
}

function suspect(file, code) {
  for (const { pattern, why } of CANDIDATES) {
    for (const match of code.matchAll(pattern)) {
      const path = (match[1] ?? match[2] ?? match[3] ?? '').replace(/\$\{[^}]*\}/g, '*');
      if (!onCommentLine(code, match.index) && why(file, path)) return true;
    }
  }
  return false;
}

/** The problems of one bundle file, each with its line, the call as written and the module it came from */
export function checkFile(file) {
  const code = readFileSync(file, 'utf8');
  return suspect(file, code) ? parsedProblems(file, code) : [];
}

/** Every `.mjs` directly in `dir` */
export function checkBundle(dir) {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.mjs'))
    .map((name) => join(dir, name));
  if (files.length === 0) throw new Error(`bundle-guard: no .mjs file in ${dir}; bundle first (pnpm --filter @claudio/api bundle)`);
  return { files, problems: files.flatMap(checkFile) };
}

const shown = (file) => (relative(root, file).startsWith('..') ? file : relative(root, file));

export function formatProblems(problems) {
  return [...problems]
    .sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1))
    .map((p) => `${shown(p.file)}:${String(p.line)}  ${p.call}\n    from ${p.module}\n    ${p.why} (${p.path})`)
    .join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2] ?? join(root, 'apps/api/dist'));
  const started = Date.now();
  const { files, problems } = checkBundle(dir);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (problems.length > 0) {
    console.error(`bundle-guard: ${String(problems.length)} reference(s) to files the bundle does not ship:\n${formatProblems(problems)}`);
    console.error('\nResolve the package to a build esbuild can follow (an ES module build, its `module` field), or inline the file (apps/api/scripts/bundle.mjs).');
    process.exit(1);
  }
  console.log(`bundle-guard: ${String(files.length)} file(s) in ${shown(dir)} reach for nothing outside the bundle (${secs} s)`);
}
