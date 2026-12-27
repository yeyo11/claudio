import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { sourceFactsPlugin } from '../scripts/source-facts.mjs';
import { createScrubber, HOLE, type SourceFacts } from '../src/index.ts';
import { SOURCE_FACTS } from '../src/source-facts.ts';
import { sourceFacts } from './facts.ts';

const src = (file: string): string => fileURLToPath(new URL(`../src/${file}`, import.meta.url));

test("the facts hold Claudio's messages, codes, error classes and routes, with a hole for each value", async () => {
  const facts = await sourceFacts();
  // Each comes from another way of writing a message: a log line, a thrown template, a system error, a module
  for (const template of [
    `guards: the sweep of the guard folder failed: ${HOLE}`,
    `unhandled promise rejection, the process goes on: ${HOLE}`,
    `ENOENT: no such file or directory, open ${HOLE}`,
    'Dynamic require of "node:sqlite" is not supported',
    "Cannot find module 'fastify'",
  ]) {
    assert.ok(facts.templates.includes(template), template.replaceAll(HOLE, '…'));
  }
  // The report "What we send" makes: without both, the ledger would show a test as a stranger's error
  assert.ok(facts.templates.includes('Test report asked for from Settings'));
  assert.ok(facts.errorTypes.includes('TelemetryTestError'));
  assert.ok(facts.codes.includes('forward.version-mismatch'));
  assert.ok(facts.codePrefixes.includes('terminal'));
  for (const type of ['TypeError', 'TerminalError', 'ChatRefusal']) assert.ok(facts.errorTypes.includes(type), type);
  for (const route of ['GET /chats/:id', '/orchestration/:id/tasks/:taskId/changes']) assert.ok(facts.routes.includes(route), route);
  // A source tree that moved would leave an empty list, which hides every message and fails nothing else
  assert.ok(facts.templates.length > 2000, String(facts.templates.length));
});

test("a mesh daemon's thread counts, read before it is killed for not answering, reach a report as they were written", async () => {
  const facts = await sourceFacts();
  const scrub = createScrubber({ facts });
  // CLAUDIO-3: what the daemon's threads waited on is what names the freeze; counts only, so nothing is hidden
  for (const line of ['threads before the kill: 18 in all, 0 running, 17 waiting on a futex, 0 in disk wait, 1 other', 'claudio-mesh: threads before the kill: 6 in all, 1 running, 2 waiting on a futex, 3 in disk wait, 0 other']) {
    assert.equal(scrub(line), line);
  }
});

test('a run from source knows nothing, so an event it made would say nothing', () => {
  assert.deepEqual(Object.values(SOURCE_FACTS).flat(), []);
});

test('a bundle carries the facts in place of the empty ones', async () => {
  const result = await build({ entryPoints: [src('source-facts.ts')], bundle: true, write: false, format: 'esm', platform: 'node', plugins: [sourceFactsPlugin()] });
  const bundled = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0]!.contents).toString('base64')}`)) as { SOURCE_FACTS: SourceFacts };
  assert.deepEqual(bundled.SOURCE_FACTS, await sourceFacts());
});

test('what the web imports needs nothing of Node', async () => {
  // esbuild refuses a node: import for this platform, which is the check
  const result = await build({ entryPoints: [src('index.ts')], bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent' });
  assert.equal(result.errors.length, 0);
});
