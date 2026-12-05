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

/**
 * What the Collaborators code may not import (docs/plans/collaborators.md §3.5): every module that can
 * start work, so the serving side cannot start a chat, a run, a flow or an orchestration for a peer
 * however it is changed. `packages/core/test/collab-isolation.test.ts` checks the same list, in case
 * this file changes.
 */
const COLLAB_FORBIDDEN = [
  {
    regex: '(^|/)(chat-service|orchestrator[^/]*|flow|workflow-engine[^/]*|processes|cli|schedules|cron|assistant[^/]*)(\\.ts)?$',
    message: 'Collaborators reads only: it may not import what starts chats, runs, flows or orchestrations (docs/plans/collaborators.md §3.5).',
  },
  { regex: '(^|/)terminals(/|$)', message: 'Collaborators may not reach the terminals (docs/plans/collaborators.md §3.5).' },
  { regex: '^@claudio/(api|core)(/|$)|(^|/)apps/api(/|$)', message: 'Collaborators may not import the API, nor the core through its barrel (docs/plans/collaborators.md §3.5).' },
  { regex: '^\\.\\./index(\\.ts)?$', message: "The core's barrel reaches every service; import the module itself (docs/plans/collaborators.md §3.5)." },
];

export default [
  // Built, vendored or archived code: not ours to lint
  { ignores: ['**/dist/**', '**/build/**', '**/out/**', '**/coverage/**', 'docs/**', '**/fixtures/**'] },
  {
    files: ['packages/core/src/collab/**/*.ts'],
    languageOptions: { parser: stripTypes },
    rules: {
      'no-restricted-imports': ['error', { patterns: COLLAB_FORBIDDEN }],
    },
  },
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
