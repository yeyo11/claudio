#!/usr/bin/env node
// Measures Claudio's MCP server as Claudio launches it (classic) against the same server plus the
// prototype `run_query` tool, on three read-only tasks over a live Claudio, with `claude -p`.
// The method is github.com/yeyo11/mcp-code-mode-bench's mode D: one stream-json run per cell and
// repetition, tokens summed over every model the run used, requests counted by distinct message id.
// docs/plans/cli-tools-audit.md (Part B) has the results and what they mean.
//
//   node scripts/bench/run-query/bench.mjs --mode classic,runq --task T1,T2,T3 --reps 3 --cap 8
//
// Modes: `classic` (`--tools=`, every MCP tool loaded whole), `toolsearch` (`--tools=ToolSearch`,
// the CLI defers the MCP tools and loads them on demand), `runq` (classic plus the prototype
// server.mjs), `shipped` (the server's own run_query, with `--server tree`). `--condition assistant` runs with the assistant's real guide appended
// (assistant-prompt.ts), `--permission-mode default` and `--permission-prompts none` instead of the
// audit's bare `dontAsk`. `--server tree` runs this tree's packages/mcp through tsx instead of the
// desktop's bundle. `--cold 1` (with the assistant condition) writes the guide to the cache again.
// `--raw <file>` writes the records under results/ to another file.
//
// Needs CLAUDIO_API_URL and CLAUDIO_API_TOKEN (a chat's own), and CLAUDIO_MCP_BUNDLE with
// CLAUDIO_NODE (the desktop's /opt/Claudio/resources/server/mcp.mjs run by /opt/Claudio/claudio as
// Node), or the defaults below. Only GET requests reach the API: the classic run allows only the
// server's read tools, and run_query can name only GET routes.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const API = (process.env.CLAUDIO_API_URL ?? '').replace(/\/$/, '');
const TOKEN = process.env.CLAUDIO_API_TOKEN ?? '';
const BUNDLE = process.env.CLAUDIO_MCP_BUNDLE ?? '/opt/Claudio/resources/server/mcp.mjs';
const NODE = process.env.CLAUDIO_NODE ?? '/opt/Claudio/claudio';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const modes = (args.mode ?? 'classic,runq').split(',');
const taskIds = (args.task ?? 'T1,T2,T3').split(',');
const reps = Number(args.reps ?? 3);
const cap = Number(args.cap ?? 8);
const model = args.model ?? 'sonnet';
const condition = args.condition ?? 'audit';
const server = args.server ?? 'bundle';
const out = join(HERE, 'results', args.raw ?? 'raw.jsonl');
// The shipped run_query is one of the server's reads: every other mode runs without it, its guide line included
const guideOf = (without) => execFileSync(process.execPath, ['--import', 'tsx', join(HERE, 'assistant-prompt.ts'), ...(without ? ['--without', without] : [])], { cwd: ROOT, encoding: 'utf8' });
const guides = condition === 'assistant' ? { shipped: guideOf(null), other: guideOf('run_query') } : null;

/** The read tools of Claudio's MCP server, by the names the CLI gives them, as packages/mcp/src/names.ts lists them. */
function readTools() {
  const src = readFileSync(join(ROOT, 'packages/mcp/src/names.ts'), 'utf8');
  const block = /CLAUDIO_MCP_READ_TOOL_NAMES[^=]*=\s*\[([\s\S]*?)\]/.exec(src)?.[1] ?? '';
  return [...block.matchAll(/'([a-z_]+)'/g)].map((m) => `mcp__claudio__${m[1]}`);
}

async function apiGet(path, query = {}) {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  const res = await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } });
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return res.json();
}

const JSON_TAIL = 'End your answer with one fenced ```json block holding only the answer in the shape asked.';

/** Each task's prompt, and how its answer is graded against the API read just before and just after the run. */
const TASKS = {
  T1: {
    what: 'one call: how many chats are working',
    prompt: `How many chats are working right now in Claudio? ${JSON_TAIL} Shape: {"working": <number>}`,
    truth: async () => (await apiGet('/chats', { state: 'working', limit: 500 })).length,
    grade: (answer, truths) => truths.includes(answer?.working),
  },
  T2: {
    what: 'chained: every failed orchestration task of the last 14 days, and why',
    prompt: `Look at every orchestration created in the last 14 days. Which of their tasks failed, and why did each fail? ${JSON_TAIL} Shape: {"failed": [{"orchestrationId": "<full id>", "taskId": "<task id>", "why": "<one sentence>"}]}`,
    truth: async () => {
      const since = Date.now() - 14 * 86_400_000;
      const all = await apiGet('/orchestrations');
      return all
        .filter((o) => Date.parse(o.createdAt) >= since)
        .flatMap((o) => (o.tasks ?? []).filter((t) => t.status === 'failed').map((t) => `${o.id}/${t.id}`))
        .sort()
        .join(',');
    },
    grade: (answer, truths) => {
      const got = (answer?.failed ?? []).map((f) => `${f.orchestrationId}/${f.taskId}`).sort().join(',');
      const whys = (answer?.failed ?? []).every((f) => typeof f.why === 'string' && f.why.trim().length > 5);
      return truths.includes(got) && whys;
    },
  },
  T4: {
    what: 'three questions in one chat: what is working, which projects have a board, then T1 again',
    turns: [
      'Which projects have the board module on? Just their names.',
      'Which orchestrations are running right now? One line each.',
      `How many chats are working right now in Claudio? ${JSON_TAIL} Shape: {"working": <number>}`,
    ],
    truth: async () => (await apiGet('/chats', { state: 'working', limit: 500 })).length,
    grade: (answer, truths) => truths.includes(answer?.working),
  },
  T5: {
    what: 'multi-step: what is in progress on every board, and whether a chat works on each project now',
    prompt: `For every project with the board module on: which work items are in progress, and how many chats are working in that project right now? ${JSON_TAIL} Shape: {"<project name>": {"inProgress": ["<work item key>"], "chatsWorking": <number>}} with every such project.`,
    truth: async () => {
      const projects = (await apiGet('/projects')).filter((p) => (p.modules ?? []).includes('board'));
      const working = await apiGet('/chats', { state: 'working', limit: 1000 });
      const out = {};
      for (const p of projects) {
        const board = await apiGet(`/projects/${p.id}/work-items/board`);
        const keys = (board.columns.find((c) => c.status === 'in_progress')?.items ?? []).map((i) => i.key).sort();
        out[p.name] = { inProgress: keys, chatsWorking: working.filter((c) => c.project?.id === p.id).length };
      }
      return JSON.stringify(sortKeys(out));
    },
    grade: (answer, truths) => {
      const got = Object.fromEntries(Object.entries(answer ?? {}).map(([name, v]) => [name, { inProgress: [...(v?.inProgress ?? [])].sort(), chatsWorking: v?.chatsWorking }]));
      return truths.includes(JSON.stringify(sortKeys(got)));
    },
  },
  T3: {
    what: "wide: every project's board, counted per column",
    prompt: `Summarise the board of every project that has the board module on: for each such project, how many work items each column shows. ${JSON_TAIL} Shape: {"<project name>": {"<column status>": <count>}} with every such project, columns with zero items left out.`,
    // Two readings are right: the items each column shows, or its `count`, which leaves epics out
    // (the API's own figure). The classic tools list items; a script tends to read `count`.
    truth: async () => {
      const projects = (await apiGet('/projects')).filter((p) => (p.modules ?? []).includes('board'));
      const shown = {};
      const counted = {};
      for (const p of projects) {
        const board = await apiGet(`/projects/${p.id}/work-items/board`);
        shown[p.name] = Object.fromEntries(board.columns.filter((c) => c.items.length > 0).map((c) => [c.status, c.items.length]));
        counted[p.name] = Object.fromEntries(board.columns.filter((c) => c.count > 0).map((c) => [c.status, c.count]));
      }
      return [JSON.stringify(sortKeys(shown)), JSON.stringify(sortKeys(counted))];
    },
    grade: (answer, truths) => truths.flat().includes(JSON.stringify(sortKeys(answer ?? {}))),
  },
};

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeys(value[k])]));
  return value;
}

function lastJson(text) {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  try {
    return blocks.length ? JSON.parse(blocks.at(-1)[1]) : null;
  } catch {
    return null;
  }
}

/** This tree's server as Claudio runs it from source (`mcpCommand` in packages/core/src/claudio-mcp.ts). */
function sourceServer(env) {
  const tsx = join(ROOT, 'packages', 'mcp', 'node_modules', 'tsx', 'dist', 'loader.mjs');
  const { ELECTRON_RUN_AS_NODE: _, ...rest } = env;
  return { command: process.execPath, args: ['--import', pathToFileURL(tsx).href, join(ROOT, 'packages', 'mcp', 'src', 'main.ts')], env: rest };
}

/** The config file Claudio writes for its MCP server (packages/core/src/claudio-mcp.ts), plus run_query in that mode. */
function mcpConfig(dir, mode) {
  const env = { CLAUDIO_API_URL: API, CLAUDIO_CHAT_ID: process.env.CLAUDIO_CHAT_ID ?? 'bench', CLAUDIO_API_TOKEN: TOKEN, CLAUDIO_VERSION: 'bench', ELECTRON_RUN_AS_NODE: '1' };
  const servers = { claudio: server === 'tree' ? sourceServer(env) : { command: NODE, args: [BUNDLE], env } };
  if (mode === 'runq') servers.claudio_query = { command: process.execPath, args: [join(HERE, 'server.mjs')], env: { CLAUDIO_API_URL: API, CLAUDIO_API_TOKEN: TOKEN } };
  const file = join(dir, 'mcp.json');
  writeFileSync(file, JSON.stringify({ mcpServers: servers }));
  return file;
}

/**
 * `--cold 1`: a line no other run has, at the head of the guide, so the guide and everything after it
 * are written to the cache again. The tool definitions come before it and stay cached (checked: 77k
 * still read); a new working directory changes nothing, the CLI keeps it out of the cached prefix.
 */
function coldPrefix() {
  return args.cold ? `Bench run ${process.pid}-${Date.now()}.\n` : '';
}

function run(mode, task) {
  // One fixed directory per mode: the working directory is part of the system prompt, and a new one
  // each run would write the whole prompt cache again (a chat of Claudio's keeps its directory too)
  const dir = join(tmpdir(), `runq-bench-${condition}-${mode}`);
  mkdirSync(dir, { recursive: true });
  const shipped = 'mcp__claudio__run_query';
  const reads = readTools();
  const allowed = [...reads.filter((t) => mode === 'shipped' || t !== shipped), ...(mode === 'runq' ? ['mcp__claudio_query__run_query'] : [])];
  const guide = guides === null ? null : mode === 'shipped' ? guides.shipped : guides.other;
  // Claudio's assistant launch (claudioMcpSync): only this server, no built-in tool, no settings, dontAsk
  // A task of several turns is one session fed over stdin, as a chat of Claudio's is
  const argv = [
    '-p', ...(task.turns ? ['--input-format', 'stream-json'] : [task.prompt]), '--output-format', 'stream-json', '--verbose', '--model', model, '--no-session-persistence',
    `--mcp-config=${mcpConfig(dir, mode)}`, '--strict-mcp-config', `--tools=${mode === 'toolsearch' ? 'ToolSearch' : ''}`, '--setting-sources=',
    ...(guide === null ? ['--permission-mode', 'dontAsk'] : ['--restricted', '--permission-mode', 'default', '--permission-prompts', 'none', '--append-system-prompt', coldPrefix() + guide]),
    `--allowedTools=${allowed.join(',')}`,
    // A server that has the shipped tool offers it to every mode but `shipped`: taken out of the model's list
    ...(mode !== 'shipped' && reads.includes(shipped) ? [`--disallowedTools=${shipped}`] : []),
  ];
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('claude', argv, { cwd: dir, stdio: [task.turns ? 'pipe' : 'ignore', 'pipe', 'pipe'], env: { ...process.env, CLAUDIO_API_URL: '', CLAUDIO_API_TOKEN: '', CLAUDIO_CHAT_ID: '' } });
    let stdout = '';
    const turns = [...(task.turns ?? [])];
    const send = () => {
      const next = turns.shift();
      if (next === undefined) return child.stdin?.end();
      child.stdin?.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: next } })}\n`);
    };
    if (task.turns) send();
    child.stdout.on('data', (d) => {
      const before = stdout.length;
      stdout += d;
      // The next turn goes in once the CLI has finished the last one
      if (task.turns && /"type":"result"/.test(stdout.slice(Math.max(0, before - 20)))) send();
    });
    child.stderr.on('data', () => {});
    const timer = setTimeout(() => child.kill('SIGTERM'), 600_000);
    child.on('exit', () => {
      clearTimeout(timer);
      resolve({ stdout, wallMs: Date.now() - started });
    });
  });
}

function parse(stdout) {
  const events = stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  const results = events.filter((e) => e.type === 'result');
  // A session's last result carries its whole cost and usage, every turn's included
  const result = results.at(-1);
  if (process.env.BENCH_DEBUG) console.error(`results: ${results.map((r) => r.total_cost_usd).join(', ')}`);
  const ids = new Set();
  const calls = {};
  for (const e of events) {
    if (e.type !== 'assistant') continue;
    if (e.message?.id) ids.add(e.message.id);
    for (const b of e.message?.content ?? []) if (b.type === 'tool_use') calls[b.name] = (calls[b.name] ?? 0) + 1;
  }
  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  for (const m of Object.values(result?.modelUsage ?? {})) {
    usage.input += m.inputTokens ?? 0;
    usage.cacheWrite += m.cacheCreationInputTokens ?? 0;
    usage.cacheRead += m.cacheReadInputTokens ?? 0;
    usage.output += m.outputTokens ?? 0;
  }
  return { result, requests: ids.size, calls, usage, models: Object.keys(result?.modelUsage ?? {}), costUsd: result?.total_cost_usd ?? 0 };
}

mkdirSync(dirname(out), { recursive: true });
let spent = Number(args.spent ?? 0);
for (let rep = Number(args.from ?? 1); rep <= reps; rep++) {
  for (const id of taskIds) {
    // Interleaved, so drift over time hits every mode alike
    for (const mode of modes) {
      if (spent >= cap) {
        console.error(`stopped: ${spent.toFixed(3)} USD reached the cap of ${cap}`);
        process.exit(0);
      }
      const task = TASKS[id];
      const before = await task.truth();
      const { stdout, wallMs } = await run(mode, task);
      const after = await task.truth();
      const parsed = parse(stdout);
      if (!parsed.result || parsed.result.is_error) {
        // A refused turn (a usage limit, an auth failure) measures nothing: stop rather than record it as wrong
        console.error(`stopped: ${id} ${mode} rep ${rep} ended in an error (${parsed.result?.api_error_status ?? 'no result'})`);
        process.exit(1);
      }
      const answer = lastJson(parsed.result?.result ?? '');
      const correct = !parsed.result?.is_error && task.grade(answer, [before, after]);
      spent += parsed.costUsd;
      if (process.env.BENCH_DEBUG) appendFileSync(process.env.BENCH_DEBUG, `${JSON.stringify({ id, mode, rep, before, after, answer, text: parsed.result?.result })}\n`);
      // No answer text is kept: it names the owner's projects and orchestrations
      const record = { at: new Date().toISOString(), condition, server, cache: args.cold ? 'guide uncached' : 'warm', model, models: parsed.models, mode, task: id, rep, correct, requests: parsed.requests, calls: parsed.calls, usage: parsed.usage, costUsd: parsed.costUsd, wallMs, isError: parsed.result?.is_error ?? true };
      appendFileSync(out, `${JSON.stringify(record)}\n`);
      console.error(`${id} ${mode} rep ${rep}: ${correct ? 'correct' : 'WRONG'} ${parsed.costUsd.toFixed(4)} USD, ${parsed.requests} requests, ${(wallMs / 1000).toFixed(0)} s, calls ${JSON.stringify(parsed.calls)} (spent ${spent.toFixed(3)})`);
    }
  }
}
