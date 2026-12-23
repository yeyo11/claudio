// ESLint, for rules the type checker cannot hold. Run with `pnpm lint`, which lints what this file
// covers: the JavaScript ESLint reads by default (parsed, so a syntax error fails) and the files each
// entry below names. A new rule goes here with its `files`, never into the script's arguments.
import { stripTypeScriptTypes } from 'node:module';
import { transformSync } from 'amaro';
import * as espree from 'espree';

/**
 * TypeScript through Node's own type stripping and ESLint's default parser: typescript-eslint
 * refuses TypeScript 7, which this repo builds with. Strip mode keeps every position; a file with
 * syntax that only transforms away (constructor parameter properties) goes through the transform mode
 * of amaro, the library behind Node's own: Node 26 dropped that mode from `stripTypeScriptTypes`.
 * `import type` is stripped with the rest, which is fine for the rules here: a type cannot start work.
 */
const stripTypes = {
  meta: { name: 'claudio-strip-types' },
  parse(code, options) {
    let js;
    try {
      js = stripTypeScriptTypes(code, { mode: 'strip' });
    } catch {
      js = transformSync(code, { mode: 'transform' }).code;
    }
    return espree.parse(js, { ...options, ecmaVersion: 'latest', sourceType: 'module', range: true, loc: true, tokens: true, comment: true });
  },
};

export default [
  // Built, vendored or archived code: not ours to lint
  { ignores: ['**/dist/**', '**/build/**', '**/out/**', '**/.next/**', '**/coverage/**', 'docs/**', '**/fixtures/**'] },
  // A second clause for the same case is dead code the type checker lets through, and two merged
  // branches leave one behind (packages/core/src/evals/matchers.ts carried a second 'judged' until 0.15.0)
  {
    files: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
    languageOptions: { parser: stripTypes },
    rules: {
      'no-duplicate-case': 'error',
    },
  },
];
