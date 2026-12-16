// A node:test reporter that writes how long each test file took, as `{ "<file>": <seconds> }` relative
// to the working directory: the input of scripts/unit-timings.json, which splits the core's tests
// over CI's `unit-core` jobs. The runner reports every file it runs in a process of its own as one
// top-level test named after the file; its duration is the file's whole run, imports included.
import { basename, relative, sep } from 'node:path';

export default async function* timings(source) {
  const seconds = {};
  for await (const event of source) {
    if (event.type !== 'test:complete') continue;
    const { file, nesting, name, details } = event.data ?? {};
    if (!file || nesting !== 0 || name !== basename(file)) continue;
    const ms = details?.duration_ms;
    if (typeof ms !== 'number') continue;
    seconds[relative(process.cwd(), file).split(sep).join('/')] = Math.max(0.1, Math.round(ms / 100) / 10);
  }
  const sorted = Object.fromEntries(Object.entries(seconds).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  yield `${JSON.stringify(sorted, null, 2)}\n`;
}
