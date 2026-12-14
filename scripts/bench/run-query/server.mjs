#!/usr/bin/env node
// A prototype, for the measurement in docs/plans/cli-tools-audit.md only: an MCP server over stdio
// with one tool, `run_query`, which runs the JavaScript the model writes in a QuickJS (WebAssembly)
// sandbox. The script reaches Claudio only through `api.get(path, query)`, which allows the GET
// routes Claudio's own MCP server reads (packages/mcp/src/tools.ts) and nothing else, with the
// chat's token. Not wired into the product.
//
// Environment: CLAUDIO_API_URL, CLAUDIO_API_TOKEN (as Claudio hands them to its MCP server).
import { createInterface } from 'node:readline';
import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten';

const API = process.env.CLAUDIO_API_URL ?? '';
const TOKEN = process.env.CLAUDIO_API_TOKEN ?? '';

/** The GET routes Claudio's MCP server reads, and only those: the sandbox can name no other. */
export const ROUTES = [
  '/overview', '/projects', '/projects/:id/work-items/board', '/work-items/board', '/work-items/by-key/:key', '/work-items/:itemId',
  '/work-items/:itemId/runs', '/projects/:id/milestones', '/orchestrations', '/orchestrations/:id', '/orchestrations/plans/:runId',
  '/orchestrations/templates', '/orchestrations/templates/:templateId', '/projects/:id/assistant/runs', '/assistant/runs/:runId',
  '/projects/:id/team', '/projects/:id/agents', '/projects/:id/flow/runs', '/projects/:id/journal', '/projects/:id/documents',
  '/projects/:id/documents/file', '/chats', '/chats/:id', '/chats/:id/permissions', '/spend', '/usage', '/usage/breakdown',
  '/providers', '/accounts', '/schedules', '/schedules/:id/runs', '/schedules/preview',
];

const SEGMENT = /^[A-Za-z0-9._~-]+$/;

/** Whether a path names one of the allowed routes; each `:param` takes one plain segment. */
export function allowed(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('?') || path.includes('#')) return false;
  const parts = path.split('/').slice(1);
  return ROUTES.some((route) => {
    const want = route.split('/').slice(1);
    return want.length === parts.length && want.every((w, i) => (w.startsWith(':') ? SEGMENT.test(parts[i] ?? '') && parts[i] !== '..' && parts[i] !== '.' : w === parts[i]));
  });
}

const MAX_CALLS = 60;
const MAX_RESULT_CHARS = 20_000;
const DEADLINE_MS = 60_000;
const MEMORY_BYTES = 64 * 1024 * 1024;

const DESCRIPTION = [
  "Runs a read-only JavaScript script against Claudio's REST API and returns what it returns.",
  'Use it when an answer needs several reads, or one large read filtered down: the data stays in the script and only the return value reaches you.',
  'The script is the body of an async function. It has one helper, `await api.get(path, query?)`, which GETs a route and returns the parsed JSON (an object or an array); `query` is an object of query parameters.',
  'Return a small JSON-serialisable value. No other I/O exists: no fetch, no require, no timers. At most 60 api.get calls and 60 s per script.',
  'Routes (all GET, ids are uuids or keys from earlier reads):',
  '/overview (system, live chats, today\'s spend); /projects (each project: id, name, key, modules, chatCount); /projects/:id/work-items/board and /work-items/board (columns[] with status, count, items[]);',
  '/work-items/by-key/:key, /work-items/:itemId, /work-items/:itemId/runs; /projects/:id/milestones;',
  '/orchestrations (every orchestration: id, name, objective, status, createdAt, endedAt, costUsd, tasks[] with id, name, status, attempts, error); /orchestrations/:id; /orchestrations/plans/:runId; /orchestrations/templates[/:templateId];',
  '/projects/:id/assistant/runs, /assistant/runs/:runId; /projects/:id/team; /projects/:id/agents; /projects/:id/flow/runs; /projects/:id/journal; /projects/:id/documents, /projects/:id/documents/file?path=;',
  '/chats (query: state = working | waiting | idle, project, origin, limit), /chats/:id, /chats/:id/permissions;',
  '/spend, /usage and /usage/breakdown (query: from, to as YYYY-MM-DD); /providers; /accounts; /schedules, /schedules/:id/runs, /schedules/preview?cron=.',
].join('\n');

async function get(path, query) {
  if (!allowed(path)) throw new Error(`not an allowed route: ${String(path)}`);
  const url = new URL(API.replace(/\/$/, '') + path);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const res = await fetch(url, { method: 'GET', headers: TOKEN ? { authorization: `Bearer ${TOKEN}` } : {} });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${path} answered ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

/** Runs one script in a fresh context: nothing survives from one call to the next. */
export async function runQuery(code, fetchText = get, deadlineMs = DEADLINE_MS) {
  const QuickJS = await getQuickJS();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(MEMORY_BYTES);
  runtime.setMaxStackSize(1024 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + deadlineMs));
  const vm = runtime.newContext();
  let calls = 0;
  // A host fetch that settles after the script was given up on must not touch a disposed context
  let alive = true;
  let finish;
  const done = new Promise((resolve) => (finish = resolve));
  try {
    const host = vm.newFunction('__get', (pathHandle, queryHandle) => {
      const path = vm.getString(pathHandle);
      const query = JSON.parse(vm.getString(queryHandle));
      const deferred = vm.newPromise();
      calls += 1;
      const work =
        calls > MAX_CALLS ? Promise.reject(new Error(`more than ${MAX_CALLS} api.get calls`))
        : !allowed(path) ? Promise.reject(new Error(`not an allowed route: ${path}`))
        : fetchText(path, query);
      work.then(
        (text) => alive && vm.newString(text).consume((h) => deferred.resolve(h)),
        (err) => alive && vm.newError(err instanceof Error ? err.message : String(err)).consume((h) => deferred.reject(h)),
      );
      deferred.settled.then(() => alive && runtime.executePendingJobs());
      return deferred.handle;
    });
    vm.setProp(vm.global, '__get', host);
    host.dispose();
    // The script reports its own end: an interrupted script never settles the promise it ran in
    const end = vm.newFunction('__finish', (okHandle, textHandle) => {
      finish({ isError: !vm.dump(okHandle), text: vm.getString(textHandle) });
    });
    vm.setProp(vm.global, '__finish', end);
    end.dispose();
    const source = `const api = { get: async (path, query) => JSON.parse(await __get(String(path), JSON.stringify(query ?? {}))) };
(async () => {\n${code}\n})().then(
  (value) => __finish(true, JSON.stringify(value === undefined ? null : value)),
  (error) => __finish(false, 'The script failed: ' + (error && error.message ? error.message : String(error))),
);`;
    const evaluated = vm.evalCode(source, 'run_query.js');
    if (evaluated.error) {
      const error = vm.dump(evaluated.error);
      evaluated.error.dispose();
      return { isError: true, text: `The script failed: ${typeof error === 'object' && error ? (error.message ?? JSON.stringify(error)) : String(error)}` };
    }
    evaluated.value.dispose();
    runtime.executePendingJobs();
    let timer;
    const late = new Promise((resolve) => (timer = setTimeout(() => resolve({ isError: true, text: `The script failed: it ran past ${deadlineMs} ms` }), deadlineMs + 500)));
    const out = await Promise.race([done, late]);
    clearTimeout(timer);
    return out.isError || out.text.length <= MAX_RESULT_CHARS ? out : { isError: false, text: `${out.text.slice(0, MAX_RESULT_CHARS)}… [cut at ${MAX_RESULT_CHARS} characters: return less]` };
  } catch (err) {
    return { isError: true, text: `The script failed: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    alive = false;
    try {
      vm.dispose();
      runtime.dispose();
    } catch {
      // A script stopped mid-call leaves handles behind; the runtime is dropped either way
    }
  }
}

const TOOL = {
  name: 'run_query',
  description: DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: { code: { type: 'string', description: 'The body of an async function; `return` the answer.' } },
    required: ['code'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

async function handle(msg) {
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    return reply(msg.id, { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'claudio-run-query', version: '0.0.0' } });
  }
  if (msg.method === 'tools/list') return reply(msg.id, { tools: [TOOL] });
  if (msg.method === 'tools/call') {
    if (msg.params?.name !== 'run_query') return reply(msg.id, { content: [{ type: 'text', text: 'unknown tool' }], isError: true });
    const out = await runQuery(String(msg.params?.arguments?.code ?? ''));
    return reply(msg.id, { content: [{ type: 'text', text: out.text }], isError: out.isError });
  }
  if (msg.method === 'ping') return reply(msg.id, {});
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } })}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    handle(msg).catch((err) => process.stderr.write(`${String(err)}\n`));
  });
}
