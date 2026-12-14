// The sandbox's own guarantees, against a fake API: `node --test scripts/bench/run-query/` after
// `npm install --prefix scripts/bench/run-query`. Not part of `pnpm test`: the prototype is not a package.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowed, runQuery } from './server.mjs';

const fake = async (path, query) => JSON.stringify({ path, query, items: [1, 2, 3] });

test('a script reads through api.get and only its return value comes back', async () => {
  const out = await runQuery("const r = await api.get('/chats', { state: 'working' }); return { n: r.items.length, q: r.query.state };", fake);
  assert.deepEqual(out, { isError: false, text: '{"n":3,"q":"working"}' });
});

test('only the GET routes of Claudio\'s MCP server are allowed, one plain segment per parameter', () => {
  assert.equal(allowed('/orchestrations'), true);
  assert.equal(allowed('/orchestrations/abc-123'), true);
  assert.equal(allowed('/orchestrations/abc/..'), false);
  assert.equal(allowed('/settings'), false);
  assert.equal(allowed('/chats/../settings'), false);
  assert.equal(allowed('/chats?state=working'), false);
  assert.equal(allowed('orchestrations'), false);
});

test('the sandbox has no fetch, no require and no process', async () => {
  const out = await runQuery('return [typeof fetch, typeof require, typeof process, typeof setTimeout];', fake);
  assert.equal(out.text, '["undefined","undefined","undefined","undefined"]');
});

test('a script that loops forever is stopped by the deadline', { timeout: 20_000 }, async () => {
  const out = await runQuery('while (true) {}', fake, 1000);
  assert.equal(out.isError, true);
});

test('a route outside the list fails the script instead of reaching the API', async () => {
  let reached = false;
  const out = await runQuery("return await api.get('/settings');", async () => {
    reached = true;
    return '{}';
  });
  assert.equal(reached, false);
  assert.equal(out.isError, true);
});
