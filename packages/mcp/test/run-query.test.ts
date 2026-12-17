import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createClient, type ApiClient, type Query } from '../src/client.ts';
import { RESULT_BUDGET_CHARS } from '../src/render.ts';
import { allowedRoutes, pathProblem, queryOf, RUN_QUERY_LIMITS, runQueryTool } from '../src/run-query.ts';
import { runSandboxed, SandboxError, type SandboxLimits } from '../src/sandbox.ts';
import { createServer } from '../src/server.ts';
import { TOOLS } from '../src/tools.ts';
import { seed, type Seeded } from './fixture.ts';

/*
 * run_query runs a model's program in QuickJS compiled to WebAssembly, with the read tools' GET routes
 * as its only I/O (docs/plans/mcp-run-query.md). These tests hold the sandbox to its limits, the
 * allow list to the reads, and the token to the host.
 */

const TIGHT: SandboxLimits = { timeoutMs: 1_500, memoryBytes: 16 * 1024 * 1024, stackBytes: 256 * 1024, maxCalls: 3 };
const echo = async (path: string, query: string): Promise<string> => JSON.stringify({ path, query: JSON.parse(query) as unknown });
const failure = async (code: string, limits = TIGHT): Promise<SandboxError> => {
  try {
    await runSandboxed(code, echo, limits);
  } catch (err) {
    assert.ok(err instanceof SandboxError, String(err));
    return err;
  }
  assert.fail(`${code} did not fail`);
};

test('a program reads through api.get, awaits several reads together, and its return value comes back as JSON', async () => {
  const out = await runSandboxed('const a = await api.get("/a", { n: 1 }); const [b, c] = await Promise.all([api.get("/b"), api.get("/c")]); return { a, b, c, none: undefined };', echo, TIGHT);
  assert.deepEqual(out, { a: { path: '/a', query: { n: 1 } }, b: { path: '/b', query: {} }, c: { path: '/c', query: {} } });
  assert.equal(await runSandboxed('return undefined;', echo, TIGHT), null);
});

test('an endless loop, a regular expression that backtracks forever and a wait that never ends all stop at the deadline', async () => {
  for (const code of ['while (true) {}', 'await api.get("/a"); for (;;) {}', 'return /^(a+)+$/.test("a".repeat(40) + "b");', 'await new Promise(() => {});']) {
    const started = Date.now();
    const err = await failure(code);
    assert.equal(err.kind, 'timeout', code);
    assert.ok(Date.now() - started < TIGHT.timeoutMs + 1_000, `${code} took ${String(Date.now() - started)} ms`);
  }
});

test('a program that allocates past the memory limit ends, before or after an await, and the guest cannot catch it', async () => {
  for (const code of ['const a = []; for (;;) a.push("x".repeat(1e5) + Math.random());', 'await api.get("/a"); try { const a = []; for (;;) a.push("x".repeat(1e5) + Math.random()); } catch { return "caught"; }']) {
    assert.equal((await failure(code)).kind, 'memory', code);
  }
});

test('deep recursion is an error of the program, not of the server', async () => {
  assert.match((await failure('const f = (n) => f(n + 1) + 1; return f(0);')).message, /call stack|stack overflow/i);
});

test('the call cap refuses the call past it, and the program may catch that like any API error', async () => {
  assert.match((await failure('for (let i = 0; i < 5; i++) await api.get("/a"); return 1;')).message, /at most 3 times/);
  assert.equal(await runSandboxed('let n = 0; for (let i = 0; i < 5; i++) { try { await api.get("/a"); n++; } catch {} } return n;', echo, TIGHT), 3);
});

test('inside, there is no fetch, require, process, timers or console, and nothing written reaches the MCP stream', async () => {
  const written: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const out = await runSandboxed('if (typeof print === "function") print("guest-wrote"); return [typeof fetch, typeof require, typeof process, typeof setTimeout, typeof console, typeof globalThis.std, typeof globalThis.os];', echo, TIGHT);
    assert.deepEqual(out, Array(7).fill('undefined'));
  } finally {
    process.stdout.write = write;
  }
  assert.ok(!written.join('').includes('guest-wrote'));
});

test('a program that throws, does not parse or returns no JSON says so', async () => {
  assert.match((await failure('throw new TypeError("bad")')).message, /TypeError: bad/);
  assert.equal((await failure('return (')).kind, 'program');
  assert.equal((await failure('return () => 1;')).kind, 'result');
});

test('the allow list is the GET routes of the curated reads: no write, no teammate read, no export', () => {
  const routes = allowedRoutes(TOOLS.filter((t) => t.name !== 'run_query'));
  const run = TOOLS.find((t) => t.name === 'run_query');
  assert.ok(run);
  assert.ok(run.routes.length > 20);
  assert.ok(run.routes.every((r) => r.startsWith('GET /')));
  for (const path of ['/projects', '/orchestrations', '/orchestrations/abc-123', '/work-items/by-key/AGN-12', '/projects/p1/work-items/board', '/chats/c1']) assert.equal(pathProblem(path, routes), null, path);
  for (const path of [
    '/chats/c1/export',
    '/collab/peers',
    '/settings',
    '/accounts/a1/token',
    '/projects/../settings',
    '/projects/p1/../../settings',
    '/orchestrations/%2e%2e',
    '/chats?state=working',
    'projects',
    '/projects/',
    '/chats/c1/messages',
  ])
    assert.notEqual(pathProblem(path, routes), null, path);
  assert.deepEqual(queryOf('{"state":"working","limit":5,"loose":true,"skip":null}'), { state: 'working', limit: 5, loose: true });
  for (const bad of ['[]', '"x"', '{"a":{"b":1}}', '{"a":[1]}', '{"bad key":1}']) assert.throws(() => queryOf(bad), bad);
});

/** A client that answers every read and records it, and fails the test on any write */
function recordingClient(answer: (path: string, query: Query) => unknown = () => ({ ok: true })): ApiClient & { reads: Array<{ path: string; query: Query; tool?: string }> } {
  const reads: Array<{ path: string; query: Query; tool?: string }> = [];
  return {
    chatId: 'chat-1',
    reads,
    get: async (path, query = {}, opts) => {
      reads.push({ path, query, ...(opts?.tool ? { tool: opts.tool } : {}) });
      return answer(path, query);
    },
    send: () => assert.fail('run_query must never write'),
  };
}

const call = async (api: ApiClient, code: string, limits: SandboxLimits = RUN_QUERY_LIMITS) => {
  const server = createServer({ api, version: 't', tools: [runQueryTool(TOOLS.filter((t) => t.name !== 'run_query'), limits)] });
  const line = await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_query', arguments: { code } } }));
  return (JSON.parse(line ?? 'null') as { result: { isError: boolean; content: Array<{ text: string }> } }).result;
};

test('a write route, or any route the reads do not use, is refused before a request is made', async () => {
  const api = recordingClient();
  for (const path of ['/orchestrations/o1/stop', '/settings', '/chats/c1/export', '/collab/peers']) {
    const out = await call(api, `try { await api.get(${JSON.stringify(path)}); return "read"; } catch (e) { return String(e); }`);
    assert.equal(out.isError, false);
    assert.match(out.content[0]?.text ?? '', /not a route run_query may read/, path);
  }
  assert.equal(api.reads.length, 0);
  // The one read that is allowed goes out as a GET, named as run_query's for the API's audit
  const ok = await call(api, 'return await api.get("/projects", { limit: 2 });');
  assert.equal(ok.isError, false);
  assert.deepEqual(api.reads, [{ path: '/projects', query: { limit: 2 }, tool: 'run_query' }]);
});

test("the chat's token never reaches the program, even through an API error", async () => {
  const token = 'secret-token-of-the-chat';
  const sent: Array<Record<string, string>> = [];
  const api = createClient({
    baseUrl: 'http://wrapper.test/api',
    token,
    chatId: 'chat-1',
    fetch: async (url, init) => {
      sent.push(init.headers);
      if (url.includes('/accounts')) return { status: 401, text: async () => '{"error":"unauthorized"}' };
      return { status: 200, text: async () => '[{"id":"p1"}]' };
    },
  });
  const out = await call(
    api,
    'const seen = [await api.get("/projects")]; try { await api.get("/accounts"); } catch (e) { seen.push(String(e), String(e.stack)); } seen.push(Object.getOwnPropertyNames(globalThis).join(","), String(globalThis.__claudio_get), String(api.get)); return seen;',
  );
  assert.equal(out.isError, false, out.content[0]?.text ?? '');
  assert.equal(sent[0]?.authorization, `Bearer ${token}`, 'the host sends it');
  assert.ok(!(out.content[0]?.text ?? '').includes(token), 'the program never sees it');
  assert.match(out.content[0]?.text ?? '', /refused this chat's token/);
});

test('a large result is cut by its structure like every tool, and still parses', async () => {
  const api = recordingClient(() => Array.from({ length: 2_000 }, (_, i) => ({ i, title: `row ${String(i)}`, body: 'b'.repeat(200) })));
  const out = await call(api, 'return await api.get("/chats", { limit: 1000 });');
  assert.equal(out.isError, false);
  const text = out.content[0]?.text ?? '';
  assert.ok(text.length <= RESULT_BUDGET_CHARS, `${String(text.length)} chars`);
  const parsed = JSON.parse(text) as { result: unknown[]; truncated: { arrays: number }; hint: string };
  assert.ok(parsed.result.length > 0 && parsed.result.length < 2_000);
  assert.equal(parsed.truncated.arrays, 1);
  assert.match(parsed.hint, /return less/);
});

test('a failed program is an error result naming why', async () => {
  // The tool's own limits but a short deadline: what is checked is how a failure is reported, and the
  // deadline itself is the sandbox's test above. The tool's 30 s made this the package's slowest test
  const out = await call(recordingClient(), 'while (true) {}', { ...RUN_QUERY_LIMITS, timeoutMs: TIGHT.timeoutMs });
  assert.equal(out.isError, true);
  assert.match(out.content[0]?.text ?? '', /^run_query failed: the program failed: the program ran out of time/);
});

let s: Seeded;
before(async () => {
  s = await seed();
});
after(() => s.close());

test("a program joins two reads against the real API in one call: each orchestration's failed tasks", async () => {
  const { isError, json, text } = await s.call('run_query', {
    code: 'const all = await api.get("/orchestrations"); const out = []; for (const o of all) { const one = await api.get(`/orchestrations/${o.id}`); out.push({ id: one.id, tasks: one.tasks.length }); } return out;',
  });
  assert.equal(isError, false, text);
  assert.deepEqual(json, [{ id: s.orchestration.id, tasks: 1 }]);
  assert.ok(s.seen.filter((r) => r.url.includes('/orchestrations')).every((r) => r.method === 'GET' && r.routed));
});
