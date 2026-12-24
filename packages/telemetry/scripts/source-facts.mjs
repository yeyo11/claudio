// Collects what Claudio's public source says (packages/telemetry/src/facts.ts) and puts it into a bundle.
// It runs when a bundle is built and its result is not checked in: every reworded message would change
// that file, and a run from source sends nothing, so it needs none. TypeScript 7 has no JavaScript API,
// so each file goes through esbuild, which erases the types and the JSX, and espree.
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSystemErrorMap } from 'node:util';
import { transform } from 'esbuild';
import * as espree from 'espree';
import { FILE_CALLS, FILE_ERRORS, RUNTIME_MESSAGES } from './runtime-messages.mjs';

const REPOSITORY = fileURLToPath(new URL('../../..', import.meta.url));

/** `HOLE` of src/facts.ts, which plain Node cannot import from here */
const HOLE = '\u0000';

/** A message built from alternatives (`a ? 'x' : 'y'`) is one template each, up to this many */
const MAX_SHAPES = 16;

const API_ROUTES = 'apps/api/src/openapi/routes.ts';
const WEB_ROUTES = 'apps/web/src/App.tsx';

const ERROR_CLASS = /(?:Error|Exception|Refusal|Refused|Blocked|Failed)$/;
const LOG_CALLS = new Set(['error', 'warn', 'log', 'fail', 'fatal']);
const MESSAGE_KEYS = new Set(['message', 'reason', 'detail', 'error']);
const CODE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

/** The TypeScript files of every package's `src`: what ships, and never a test or a fixture */
function sources(root) {
  const files = [];
  for (const parent of ['packages', 'apps']) {
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      let names;
      try {
        names = readdirSync(join(root, parent, entry.name, 'src'), { recursive: true });
      } catch {
        continue; // a package without sources
      }
      for (const name of names) if (/\.tsx?$/.test(name) && !/\.d\.ts$|\.test\.tsx?$/.test(name)) files.push(`${parent}/${entry.name}/src/${name}`);
    }
  }
  // Sorted, so two builds of one commit carry the same bytes
  return files.sort();
}

async function parse(root, file) {
  const { code } = await transform(readFileSync(join(root, file), 'utf8'), { loader: file.endsWith('x') ? 'tsx' : 'ts', format: 'esm', target: 'esnext', jsx: 'automatic' });
  return espree.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
}

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit);
    else if (value && typeof value === 'object') walk(value, visit);
  }
}

const nameOf = (node) => {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'MemberExpression') return nameOf(node.property);
  if (node?.type === 'ChainExpression') return nameOf(node.expression);
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  return undefined;
};

const product = (lists) => lists.reduce((all, list) => (all.length * list.length > MAX_SHAPES ? all.map((a) => a + HOLE) : all.flatMap((a) => list.map((b) => a + b))), ['']);

/** Every text an expression can be, with a hole for each part only known at run time */
function shapes(node, constants) {
  switch (node?.type) {
    case 'Literal':
      return typeof node.value === 'string' || typeof node.value === 'number' ? [String(node.value)] : [HOLE];
    case 'TemplateLiteral':
      return product(node.quasis.flatMap((quasi, i) => [[quasi.value.cooked ?? HOLE], ...(i < node.expressions.length ? [shapes(node.expressions[i], constants)] : [])]));
    case 'BinaryExpression':
      return node.operator === '+' ? product([shapes(node.left, constants), shapes(node.right, constants)]) : [HOLE];
    case 'ConditionalExpression':
      return [...shapes(node.consequent, constants), ...shapes(node.alternate, constants)];
    case 'LogicalExpression':
      return [...shapes(node.left, constants), ...shapes(node.right, constants)];
    case 'Identifier':
      return constants.get(node.name) ?? [HOLE];
    default:
      return [HOLE];
  }
}

/** One line, neighbouring holes joined; undefined when it holds too little text to be a wording (`compile` in src/scrub.ts decides) */
function template(text) {
  const line = (text.split(/[\r\n]/, 1)[0] ?? '').replace(/\u0000+/g, HOLE).trim();
  return line.includes(' ') && (line.match(/\p{L}{2,}/gu)?.length ?? 0) >= 2 ? line : undefined;
}

function systemMessages() {
  const out = [];
  for (const [name, message] of getSystemErrorMap().values()) {
    out.push(`${name}: ${message}`, `connect ${name} ${HOLE}`, `getaddrinfo ${name} ${HOLE}`, `listen ${name}: ${message} ${HOLE}`, `read ${name}`, `write ${name}`);
    if (FILE_ERRORS.has(name)) for (const call of FILE_CALLS) out.push(`${name}: ${message}, ${call}`, `${name}: ${message}, ${call} ${HOLE}`);
  }
  return out;
}

// Built-ins that exist only under the `node:` scheme. Node 22's `builtinModules` leaves them out and
// Node 24's lists them, so they are named here: the facts must not depend on the Node that bundles
const SCHEME_ONLY = ['node:sea', 'node:sqlite', 'node:test', 'node:test/reporters'];

/**
 * A module that does not load, by its name: what 0.24.0 failed on, in the bundle alone. The names are
 * written into whole messages rather than allowed on their own, because `react` or `debug` in another
 * message can be somebody's project.
 */
function moduleMessages(root) {
  const names = new Set([...builtinModules.filter((name) => !name.startsWith('_')), ...SCHEME_ONLY]);
  for (const parent of ['packages', 'apps']) {
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      let manifest;
      try {
        manifest = JSON.parse(readFileSync(join(root, parent, entry.name, 'package.json'), 'utf8'));
      } catch {
        continue; // not a package
      }
      for (const name of Object.keys(manifest.dependencies ?? {})) names.add(name);
    }
  }
  return [...names].flatMap((name) => (builtinModules.includes(name) && !name.startsWith('node:') ? [name, `node:${name}`] : [name])).flatMap((name) => [`Dynamic require of "${name}" is not supported`, `Cannot find module '${name}'`, `Cannot find package '${name}' imported from ${HOLE}`]);
}

// Any other class is reported as `Error`: its name is a property, which anybody can set to anything
const BUILT_IN_ERRORS = ['AbortError', 'AggregateError', 'AssertionError', 'BodyTimeoutError', 'ChunkLoadError', 'ConnectTimeoutError', 'DOMException', 'DataCloneError', 'FastifyError', 'HeadersTimeoutError', 'InvalidStateError', 'OperationError', 'SocketError', 'SystemError', 'Error', 'EvalError', 'NetworkError', 'NotAllowedError', 'NotSupportedError', 'QuotaExceededError', 'RangeError', 'ReferenceError', 'SecurityError', 'SyntaxError', 'TimeoutError', 'TypeError', 'URIError'];

export async function collectSourceFacts(root = REPOSITORY) {
  const templates = new Set([...systemMessages(), ...moduleMessages(root)]);
  for (const message of RUNTIME_MESSAGES) templates.add(message.replaceAll('*', HOLE));
  const codes = new Set();
  const codePrefixes = new Set();
  const errorTypes = new Set(BUILT_IN_ERRORS);
  const routes = new Set();

  const trees = await Promise.all(sources(root).map(async (file) => [file, await parse(root, file)]));
  // The classes first: a refusal is thrown in other files than the one that names it
  for (const [, tree] of trees) {
    walk(tree, (node) => {
      const name = node.type === 'ClassDeclaration' ? node.id?.name : node.type === 'VariableDeclarator' && node.init?.type === 'ClassExpression' ? node.id.name : undefined;
      const parent = nameOf((node.type === 'ClassDeclaration' ? node : node.init)?.superClass);
      if (name && parent && (parent === 'Error' || ERROR_CLASS.test(parent) || errorTypes.has(parent))) errorTypes.add(name);
    });
  }

  const isErrorClass = (name) => name !== undefined && (errorTypes.has(name) || ERROR_CLASS.test(name));
  for (const [file, tree] of trees) {
    const constants = new Map();
    walk(tree, (node) => {
      if (node.type !== 'VariableDeclaration' || node.kind !== 'const') return;
      for (const { id, init } of node.declarations) {
        if (id.type === 'Identifier' && (init?.type === 'Literal' || init?.type === 'TemplateLiteral')) constants.set(id.name, shapes(init, constants));
      }
    });
    const code = (text) => {
      if (CODE.test(text) && text.length <= 60) codes.add(text);
      const prefix = /^([a-z][a-z0-9-]*)\.\u0000/.exec(text)?.[1];
      if (prefix) codePrefixes.add(prefix);
    };
    const message = (node) => {
      for (const text of shapes(node, constants)) {
        const line = template(text);
        if (line) templates.add(line);
        code(text);
      }
    };
    walk(tree, (node) => {
      if (node.type === 'NewExpression' && isErrorClass(nameOf(node.callee))) node.arguments.forEach(message);
      else if (node.type === 'CallExpression' && (node.callee.type === 'Super' || LOG_CALLS.has(nameOf(node.callee)))) node.arguments.forEach(message);
      else if (node.type === 'Property' && !node.computed) {
        const key = nameOf(node.key);
        if (MESSAGE_KEYS.has(key)) message(node.value);
        if (key === 'code') shapes(node.value, constants).forEach(code);
        if (file === API_ROUTES && /^(?:GET|POST|PUT|PATCH|DELETE) \//.test(key ?? '')) routes.add(key);
        if (file === WEB_ROUTES && key === 'path' && nameOf(node.value)?.startsWith('/')) routes.add(nameOf(node.value));
      }
    });
  }
  const sorted = (set) => [...set].sort();
  return { templates: sorted(templates), codes: sorted(codes), codePrefixes: sorted(codePrefixes), errorTypes: sorted(errorTypes), routes: sorted(routes) };
}

/**
 * Puts the facts where `src/source-facts.ts` is imported. They are collected only when a bundle does
 * import it, once for however many entry points do.
 */
export function sourceFactsPlugin() {
  return {
    name: 'claudio-source-facts',
    setup(build) {
      let facts;
      build.onLoad({ filter: /[\\/]packages[\\/]telemetry[\\/]src[\\/]source-facts\.ts$/ }, async () => {
        facts ??= collectSourceFacts();
        return { contents: `export const SOURCE_FACTS = ${JSON.stringify(await facts)};`, loader: 'js' };
      });
    },
  };
}
