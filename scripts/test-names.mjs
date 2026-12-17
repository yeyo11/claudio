// `node --import ./scripts/test-names.mjs <file.test.mjs>` prints the names of the file's top-level
// tests as one JSON array, without running any of them. node:test has no listing mode (a skip or
// name pattern drops what it filters from the report), so this swaps `node:test` for a stand-in that
// only records the names it is called with. scripts/runner-tests.mjs splits a file over processes by
// these names. A file that reaches for anything the stand-in lacks fails to import, so a split never
// runs on a partial list in silence.
import { registerHooks } from 'node:module';

const names = [];
globalThis.__claudioTestNames = names;

const STAND_IN = `data:text/javascript,${encodeURIComponent(`
const names = globalThis.__claudioTestNames;
const record = (name) => { names.push(typeof name === 'function' ? name.name : String(name)); };
const hook = () => {};
export const test = record;
export const it = record;
export default record;
export const before = hook;
export const after = hook;
export const beforeEach = hook;
export const afterEach = hook;
`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node:test' || specifier === 'test') return { url: STAND_IN, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

process.on('exit', () => {
  process.stdout.write(`${JSON.stringify(names)}\n`);
});
