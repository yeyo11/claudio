// A node:test reporter that writes how long each test file took, as `{ "<file>": <seconds> }` relative
// to the working directory: the input of scripts/unit-timings.json, which splits the core's tests
// over CI's `unit-core` jobs. The runner reports every file it runs in a process of its own as one
// top-level test named by the path it was given (`test/db.test.ts`); its duration is the file's
// whole run, imports included.
import { relative, resolve, sep } from 'node:path';

/** Seconds per file from the runner's events, relative to `cwd`. Exported for its test. */
export async function fileSeconds(source, cwd = process.cwd()) {
  const seconds = {};
  for await (const event of source) {
    if (event.type !== 'test:complete') continue;
    const { file, nesting, name, details } = event.data ?? {};
    if (!file || nesting !== 0 || typeof name !== 'string' || resolve(cwd, name) !== file) continue;
    const ms = details?.duration_ms;
    if (typeof ms !== 'number') continue;
    seconds[relative(cwd, file).split(sep).join('/')] = Math.max(0.1, Math.round(ms / 100) / 10);
  }
  return Object.fromEntries(Object.entries(seconds).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export default async function* timings(source) {
  yield `${JSON.stringify(await fileSeconds(source), null, 2)}\n`;
}
