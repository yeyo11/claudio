import type { ApiClient, Query } from './client.ts';
import { runSandboxed, SandboxError, type SandboxLimits } from './sandbox.ts';
import type { Tool } from './tools.ts';

/** What a run may spend (docs/plans/mcp-run-query.md) */
export const RUN_QUERY_LIMITS: SandboxLimits = {
  timeoutMs: 30_000,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 512 * 1024,
  maxCalls: 50,
};

/** Longest program the tool takes */
export const RUN_QUERY_CODE_MAX = 20_000;

/** Largest answer of one route handed to the program, as JSON text: the memory limit would end the run anyway */
export const RESPONSE_MAX_CHARS = 8_000_000;

/** One path segment where a route has a `:param`: an id or a key, never a separator, a dot path or an escape */
const SEGMENT = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*$/;
const QUERY_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/**
 * The routes a program may call: the `GET` routes the read tools declare, and nothing else. Built
 * from them, so the list can hold no write, and the teammates' reads and the chat export, which no
 * read tool calls, are left out.
 */
export function allowedRoutes(reads: readonly Tool[]): string[][] {
  const patterns = new Set<string>();
  for (const tool of reads) {
    for (const route of tool.routes) {
      const [method, pattern] = route.split(' ');
      if (method === 'GET' && pattern) patterns.add(pattern);
    }
  }
  return [...patterns].map((pattern) => pattern.split('/').slice(1));
}

/** Why a path may not be read, or null when it matches an allowed route */
export function pathProblem(path: string, routes: readonly string[][]): string | null {
  if (!path.startsWith('/') || /[?#%\\\s]/.test(path) || path.length > 300) return `${JSON.stringify(path.slice(0, 80))} is not a plain API path (no query string: pass the query as the second argument)`;
  const parts = path.split('/').slice(1);
  const fits = routes.some(
    (route) => route.length === parts.length && route.every((segment, i) => (segment.startsWith(':') ? SEGMENT.test(parts[i] ?? '') : segment === parts[i])),
  );
  return fits ? null : `GET ${path} is not a route run_query may read`;
}

/** The query a program passed, as flat text, numbers and booleans; throws on anything else */
export function queryOf(json: string): Query {
  const parsed: unknown = JSON.parse(json);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('the query must be an object of strings, numbers and booleans');
  const query: Query = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!QUERY_KEY.test(key)) throw new Error(`${JSON.stringify(key.slice(0, 40))} is not a query parameter`);
    if (value === null || value === undefined) continue;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error(`the query parameter ${key} must be a string, a number or a boolean`);
    query[key] = value;
  }
  return query;
}

const DESCRIPTION = [
  'Runs a short read-only JavaScript program against Claudio\'s API and answers only what it returns. Use it when a question needs many reads or a join (each X with its Y, totals across projects); use the other tools for a single read.',
  '`code` is the body of an async function: `const x = await api.get(path, query?)` returns the parsed JSON; `return` a small JSON value. No fetch, timers, modules or files. Limits: 30 s, 64 MB, 50 calls; an API error throws (catch it).',
  'Routes (GET, ids from earlier answers):',
  '/projects: [{id,name,key,modules}] (modules: board, team, flow, documents).',
  '/overview: the whole dashboard, large (its counts are also cheaper from /chats ?state).',
  '/chats ?state=working|waiting|idle &project=<id> &limit (default 200, max 1000; newest activity first): [{id,title,state,project:{id,name},model,updatedAt,cost:{usd}}]. /chats/:id ?limit=<entries>: {chat, entries (transcript, newest last), total}. /chats/:id/permissions.',
  '/work-items/board or /projects/:id/work-items/board ?status,type,priority,labels,assignee,epicId,milestoneId,q,doneLimit: {columns:[{status,count,items,more}]}; count is every item of the column except epics, items are those passing the filter (Done holds only the newest doneLimit, more says how many were left out). Item: {id,key,type,title,status,priority,assignee,epicId,milestoneId}.',
  '/work-items/by-key/:key, /work-items/:itemId (criteria, children, comments, links), /work-items/:itemId/runs, /projects/:id/milestones.',
  '/orchestrations (all, unpaged): [{id,name,objective,status,createdAt,endedAt,costUsd,tasks:[{id,name,status,error,attempts,costUsd}]}]; status running|waiting|completed|failed|stopped; a task status pending|running|completed|failed|blocked|skipped|stopped|interrupted, error is why it failed. /orchestrations/:id adds verification and the final report. /orchestrations/plans/:runId, /orchestrations/templates, /orchestrations/templates/:templateId.',
  '/projects/:id/team, /projects/:id/agents, /projects/:id/flow/runs ?agent,role,status,itemId,limit, /projects/:id/journal ?limit, /projects/:id/documents (tree), /projects/:id/documents/file ?path, /projects/:id/assistant/runs, /assistant/runs/:runId.',
  '/spend: {day,spentUsd,capUsd} for the server\'s day. /usage and /usage/breakdown ?from,to (YYYY-MM-DD): money and tokens per day, project and model. /providers, /accounts: readiness and usage limits (utilization 0-1, resetsAt). /schedules, /schedules/:id/runs ?limit, /schedules/preview ?cron,timezone.',
  'Times are ISO 8601 text; money is USD.',
].join('\n');

/**
 * `run_query`: one more read. The program runs in QuickJS compiled to WebAssembly, a new instance
 * per call (`sandbox.ts`); its only I/O is `api.get` on the read tools' own routes, sent by this
 * server with the chat's token, which the program never sees.
 */
export function runQueryTool(reads: readonly Tool[], limits: SandboxLimits = RUN_QUERY_LIMITS): Tool {
  const routes = allowedRoutes(reads);
  return {
    name: 'run_query',
    description: DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'The body of an async function that uses api.get and returns JSON', minLength: 1, maxLength: RUN_QUERY_CODE_MAX } },
      required: ['code'],
      additionalProperties: false,
    },
    routes: routes.map((parts) => `GET /${parts.join('/')}`),
    paging: 'The result was cut to fit: return less (fewer fields, a count, the first rows).',
    run: async (args, api: ApiClient) => {
      const code = typeof args.code === 'string' ? args.code : '';
      const get = async (path: string, queryJson: string): Promise<string> => {
        const problem = pathProblem(path, routes);
        if (problem) throw new Error(problem);
        const data = await api.get(path, queryOf(queryJson), { tool: 'run_query' });
        const text = JSON.stringify(data ?? null);
        if (text.length > RESPONSE_MAX_CHARS) throw new Error(`GET ${path} answered more than ${String(RESPONSE_MAX_CHARS / 1_000_000)} MB: narrow it with the query (a limit, a project, a status)`);
        return text;
      };
      try {
        return await runSandboxed(code, get, limits);
      } catch (err) {
        if (err instanceof SandboxError) throw new Error(`the program failed: ${err.message}`);
        throw err;
      }
    },
  };
}
