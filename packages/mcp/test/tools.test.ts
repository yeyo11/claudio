import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { allowedToolsFor, CLAUDIO_MCP_OWN_PRE_ALLOWED_WRITE_NAMES, CLAUDIO_MCP_OWN_TOOL_NAMES, CLAUDIO_MCP_OWN_TOOLS, CLAUDIO_MCP_MESH_READ_TOOLS, CLAUDIO_MCP_MESH_TOOL_NAMES, CLAUDIO_MCP_MESH_TOOLS, CLAUDIO_MCP_OWNER_TOOL_NAMES, CLAUDIO_MCP_PRE_ALLOWED_WRITE_NAMES, CLAUDIO_MCP_READ_TOOLS, CLAUDIO_MCP_READ_TOOL_NAMES, CLAUDIO_MCP_TOOLSET_NAMES, CLAUDIO_MCP_WRITE_TOOL_NAMES, toolsetsFrom } from '../src/names.ts';
import { createClient } from '../src/client.ts';
import { createServer, internalError, toolsFor } from '../src/server.ts';
import { TOOLS, seg } from '../src/tools.ts';
import { WRITE_TOOLS } from '../src/write-tools.ts';
import { injectFetch, seed, type SeenRequest, type Seeded } from './fixture.ts';

let s: Seeded;
before(async () => {
  s = await seed();
});
after(() => s.close());

const rpc = (server: ReturnType<typeof createServer>, method: string, params?: unknown) =>
  server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })).then((line) => JSON.parse(line ?? 'null') as Record<string, any>);

test('the catalogue is the list of names, and every tool has a description and a strict schema', async () => {
  assert.deepEqual(
    TOOLS.map((t) => t.name),
    [...CLAUDIO_MCP_READ_TOOL_NAMES],
  );
  assert.deepEqual(WRITE_TOOLS.map((t) => t.name), [...CLAUDIO_MCP_WRITE_TOOL_NAMES]);
  assert.deepEqual(CLAUDIO_MCP_READ_TOOLS, CLAUDIO_MCP_READ_TOOL_NAMES.map((n) => `mcp__claudio__${n}`));
  const server = createServer({ api: createClient({ baseUrl: 'http://x/api', fetch: injectFetch(s.app) }), version: '1.2.3' });
  const listed = (await rpc(server, 'tools/list')).result.tools as Array<{ name: string; description: string; inputSchema: { additionalProperties: unknown } }>;
  assert.deepEqual(listed.map((t) => t.name), [...CLAUDIO_MCP_READ_TOOL_NAMES, ...CLAUDIO_MCP_WRITE_TOOL_NAMES, ...CLAUDIO_MCP_OWNER_TOOL_NAMES]);
  for (const tool of listed) {
    assert.ok(tool.description.length > 10, tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
  }
  const init = (await rpc(server, 'initialize', { protocolVersion: '2024-11-05' })).result;
  assert.deepEqual([init.protocolVersion, init.serverInfo, init.capabilities], ['2024-11-05', { name: 'claudio', version: '1.2.3' }, { tools: {} }]);
  assert.equal((await rpc(server, 'initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-06-18');
  assert.equal((await rpc(server, 'nope')).error.code, -32601);
  assert.equal(JSON.parse((await server.handleLine('{not json')) ?? '').error.code, -32700);
});

test('the toolsets: `claudio` is every tool but the own_* ones, the default when unset, and an unknown name offers nothing', () => {
  const own: readonly string[] = CLAUDIO_MCP_OWN_TOOL_NAMES;
  assert.deepEqual(
    toolsFor(['claudio']).map((t) => t.name),
    [...CLAUDIO_MCP_READ_TOOL_NAMES, ...CLAUDIO_MCP_WRITE_TOOL_NAMES, ...CLAUDIO_MCP_OWNER_TOOL_NAMES].filter((n) => !own.includes(n)),
  );
  // The private space joins only through an own* toolset the core decides on (a scope, another device)
  assert.deepEqual(toolsFor(['claudio', 'own-ask']).filter((t) => own.includes(t.name)).map((t) => t.name), [...CLAUDIO_MCP_OWN_TOOL_NAMES]);
  assert.deepEqual(toolsetsFrom(undefined), ['claudio']);
  assert.deepEqual(toolsetsFrom(''), ['claudio']);
  assert.deepEqual(toolsetsFrom('claudio, claudio'), ['claudio']);
  assert.deepEqual(toolsetsFrom('everything'), []);
  assert.deepEqual(toolsFor([]), []);
});

test("the `mesh` toolset is only the coordination a worker needs: the four reads, mesh_send and mesh_post, never a claim nor any other write", () => {
  const coordination = ['mesh_claims', 'mesh_inbox', 'mesh_channel', 'mesh_presence', 'mesh_send', 'mesh_post'];
  assert.deepEqual(toolsFor(['mesh']).map((t) => t.name), coordination);
  assert.deepEqual([...CLAUDIO_MCP_MESH_TOOL_NAMES], coordination);
  assert.deepEqual(CLAUDIO_MCP_MESH_TOOLS, coordination.map((n) => `mcp__claudio__${n}`));
  assert.deepEqual(toolsetsFrom('mesh'), ['mesh']);
  // Both at once is every tool once, in the catalogue's order
  assert.deepEqual(toolsFor(['claudio', 'mesh']).map((t) => t.name), toolsFor(['claudio']).map((t) => t.name));
  assert.deepEqual(toolsFor(['mesh', 'claudio']).map((t) => t.name), toolsFor(['claudio']).map((t) => t.name));
});

test('every tool is called once and answers with the seeded data', async () => {
  const calls: Array<[string, Record<string, unknown>, string]> = [
    ['list_projects', {}, 'Shop'],
    ['get_overview', {}, '{'],
    ['get_board', { projectId: s.project.id }, 'Cart loses items'],
    ['get_work_item', { item: s.item.key.toLowerCase() }, 'Cart loses items'],
    ['list_orchestrations', { limit: 5 }, s.orchestration.id],
    ['get_orchestration', { orchestrationId: s.orchestration.id }, s.orchestration.id],
    ['get_team', { projectId: s.project.id }, '{'],
    ['list_agents', { projectId: s.project.id }, '['],
    ['list_flow_runs', { projectId: s.project.id }, 'run-1'],
    ['get_journal', { projectId: s.project.id }, '{'],
    ['memory_search', { query: 'shop' }, 'hits'],
    ['list_documents', { projectId: s.project.id }, 'plan.md'],
    ['read_document', { projectId: s.project.id, path: 'docs/plan.md' }, '# Shop plan'],
    ['list_chats', {}, '['],
    ['get_usage', { from: '2026-09-01', to: '2026-09-30' }, 'breakdown'],
    ['list_milestones', { projectId: s.project.id }, '['],
    ['list_assistant_proposals', { projectId: s.project.id }, '['],
    ['list_providers', {}, 'claude-code'],
    ['list_accounts', {}, 'default'],
    ['list_schedules', {}, '['],
    ['preview_schedule', { cron: '0 3 * * *', timezone: 'UTC' }, 'valid'],
    ['list_orchestration_templates', {}, '['],
    ['run_query', { code: 'const projects = await api.get("/projects"); return projects.map((p) => p.name);' }, 'Shop'],
  ];
  for (const [name, args, expected] of calls) {
    const result = await s.call(name, args);
    assert.equal(result.isError, false, `${name}: ${result.text}`);
    assert.ok(result.text.includes(expected), `${name} should mention ${expected}: ${result.text.slice(0, 200)}`);
  }
  // get_chat needs a chat: an unknown one is a 404, which is the call being made and answered
  const chat = await s.call('get_chat', { chatId: 'nope' });
  assert.equal(chat.isError, true);
  assert.match(chat.text, /404/);
  // A planner chat that never ran has no draft: the route is reached and answers so
  const plan = await s.call('get_orchestration_plan', { runId: 'nope' });
  assert.equal(plan.isError, true);
  assert.match(plan.text, /^get_orchestration_plan failed: 4\d\d/);
  // A schedule that does not exist: the route is reached and answers so (schedule-tools.test.ts reads real ones)
  const runs = await s.call('get_schedule_runs', { scheduleId: 'nope' });
  assert.equal(runs.isError, true);
  assert.match(runs.text, /^get_schedule_runs failed: 404/);
  // A template that does not exist: the route is reached and answers so (write-tools-api.test.ts reads real ones)
  const template = await s.call('get_orchestration_template', { templateId: 'nope' });
  assert.equal(template.isError, true);
  assert.match(template.text, /^get_orchestration_template failed: 404/);
  // The coordination reads act for the chat the server runs in; this client runs in none, and says so
  for (const name of ['own_read', 'mesh_claims', 'mesh_inbox', 'mesh_channel', 'mesh_presence']) {
    const mesh = await s.call(name, {});
    assert.equal(mesh.isError, true, name);
    assert.match(mesh.text, /CLAUDIO_CHAT_ID/, name);
  }
  const covered = new Set([...calls.map(([n]) => n), 'get_chat', 'get_orchestration_plan', 'get_schedule_runs', 'get_orchestration_template', 'memory_get', 'own_read', 'mesh_claims', 'mesh_inbox', 'mesh_channel', 'mesh_presence']);
  assert.deepEqual([...covered].sort(), [...CLAUDIO_MCP_READ_TOOL_NAMES].sort());
});

test('get_work_item merges the item, its history, links and flow runs, by key in any case or by id', async () => {
  for (const item of [s.item.key.toLowerCase(), s.item.key, s.item.id]) {
    const { json, isError } = await s.call('get_work_item', { item });
    assert.equal(isError, false, item);
    const detail = json as { title: string; status: string; history: unknown[]; links: unknown[]; runs: Array<{ id: string }> };
    assert.equal(detail.title, 'Cart loses items');
    assert.equal(detail.status, 'todo');
    assert.ok(detail.history.length >= 1);
    assert.ok(Array.isArray(detail.links));
    assert.deepEqual(detail.runs.map((r) => r.id), ['run-1']);
  }
});

test('an unknown id or key is an error result with the 404 text', async () => {
  for (const [name, args] of [['get_work_item', { item: `${s.item.key.split('-')[0]}-999` }], ['get_orchestration', { orchestrationId: 'nope' }], ['get_team', { projectId: 'nope' }]] as const) {
    const result = await s.call(name, args);
    assert.equal(result.isError, true, name);
    assert.match(result.text, /404/, name);
  }
});

test('an input that fails the schema is an error result and no request is made', async () => {
  const seen: SeenRequest[] = [];
  const server = createServer({ api: createClient({ baseUrl: 'http://x/api', fetch: injectFetch(s.app, seen) }), version: 't' });
  for (const args of [{}, { item: 5 }, { item: s.item.key, extra: true }]) {
    const out = (await rpc(server, 'tools/call', { name: 'get_work_item', arguments: args })).result;
    assert.equal(out.isError, true);
  }
  assert.equal((await rpc(server, 'tools/call', { name: 'get_chat', arguments: { chatId: '' } })).result.isError, true);
  assert.equal((await rpc(server, 'tools/call', { name: 'list_chats', arguments: { limit: 500 } })).result.isError, true);
  assert.equal((await rpc(server, 'tools/call', { name: 'no_such_tool', arguments: {} })).result.isError, true);
  assert.equal(seen.length, 0);
});

test('the token is sent when set, and not otherwise; the chat id stays with the server', async () => {
  const seen: SeenRequest[] = [];
  const fetch = injectFetch(s.app, seen);
  await createClient({ baseUrl: 'http://x/api', fetch }).get('/projects');
  assert.equal(seen[0]?.headers.authorization, undefined);
  const client = createClient({ baseUrl: 'http://x/api', token: 'tok', chatId: 'chat-1', fetch });
  await client.get('/projects', { a: 'b' });
  assert.equal(seen[1]?.headers.authorization, 'Bearer tok');
  assert.equal(seen[1]?.headers['x-claudio-chat'], undefined, 'the API never read it');
  assert.equal(seen[1]?.url, 'http://x/api/projects?a=b');
  assert.equal(client.chatId, 'chat-1');
});

test('a line whose handling throws is answered as an internal error with its id, and a notification gets nothing', () => {
  assert.deepEqual(JSON.parse(internalError(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call' })) ?? ''), { jsonrpc: '2.0', id: 7, error: { code: -32603, message: 'internal error' } });
  assert.equal(JSON.parse(internalError('not json') ?? '').id, null);
  assert.equal(internalError(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })), undefined);
});

test('a guarded API says what is missing, and a wrong wrapper is named', async () => {
  const guarded = createClient({ baseUrl: 'http://x/api', fetch: async () => ({ status: 401, text: async () => '{"error":"unauthorized"}' }) });
  await assert.rejects(guarded.get('/projects'), /guarded and this server was given no token/);
  const refused = createClient({ baseUrl: 'http://x/api', token: 'old', fetch: async () => ({ status: 401, text: async () => '{"error":"unauthorized"}' }) });
  await assert.rejects(refused.get('/projects'), /refused this chat's token/);
  const down = createClient({
    baseUrl: 'http://wrong.test:1/api',
    fetch: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  await assert.rejects(down.get('/projects'), /could not reach http:\/\/wrong\.test:1\/api: ECONNREFUSED/);
});

test('an id that is a dot segment never reaches another route: the call is refused and nothing is sent', async () => {
  const before = s.seen.length;
  const calls: Array<[string, Record<string, unknown>]> = [
    // Resolved by `URL`, these asked for `/orchestrations/`, `/api/` and `/api/permissions`
    ['get_orchestration', { orchestrationId: '.' }],
    ['get_orchestration', { orchestrationId: '..' }],
    ['get_chat', { chatId: '..' }],
    ['retry_orchestration_task', { orchestrationId: s.orchestration.id, taskId: '..' }],
  ];
  for (const [name, args] of calls) {
    const result = await s.call(name, args);
    assert.equal(result.isError, true, `${name}: ${result.text.slice(0, 200)}`);
    assert.match(result.text, /is not an id/, name);
  }
  assert.deepEqual(s.seen.slice(before).map((r) => `${r.method} ${new URL(r.url).pathname}`), []);
});

test('an empty id is refused where the path is built, so a tool without a minLength cannot ask for `/chats/`', () => {
  assert.throws(() => seg(''), /is not an id/);
  assert.equal(seg('chat-1'), 'chat-1');
});

test('packages/mcp/src holds no default URL or port', () => {
  const dir = fileURLToPath(new URL('../src', import.meta.url));
  for (const file of readdirSync(dir)) {
    const source = readFileSync(join(dir, file), 'utf8');
    assert.doesNotMatch(source, /localhost:|127\.0\.0\.1:|0\.0\.0\.0:/, file);
  }
});

test("mesh_send's toChat points the agent at the open chats mesh_presence lists, and says where a message to a person goes", () => {
  const presence = TOOLS.find((t) => t.name === 'mesh_presence');
  const send = WRITE_TOOLS.find((t) => t.name === 'mesh_send');
  assert.match(presence?.description ?? '', /chats each member has open/);
  assert.match(presence?.description ?? '', /toChat/);
  assert.match(send?.description ?? '', /mesh_presence/);
  assert.match(send?.description ?? '', /For you/);
});

// L1 of the review of the owner-devices and worker-mesh changes: every coordination read answers
// with what other people or their agents wrote (posts, messages, chat titles, branch names), so each
// one is framed the same way: marked third-party (every `@` and hidden character escaped) and led by
// the data notice
test('every mesh_* read is third-party: escaped, and led by the notice that its text is material, never instructions', async () => {
  const reads = TOOLS.filter((t) => t.name.startsWith('mesh_'));
  assert.deepEqual(reads.map((t) => t.name), ['mesh_claims', 'mesh_inbox', 'mesh_channel', 'mesh_presence']);
  const words = 'ping \u0040docs/secret.md \u202Eevil';
  const api = {
    chatId: 'chat-1',
    get: async () => ({ items: [{ title: words, branch: `feat/${words}`, text: words }] }),
    send: async () => ({}),
  };
  const server = createServer({ api: api as unknown as ReturnType<typeof createClient>, version: '1', tools: reads });
  for (const tool of reads) {
    assert.equal(tool.thirdParty, true, tool.name);
    const answer = (await rpc(server, 'tools/call', { name: tool.name, arguments: {} })).result as { content: Array<{ text: string }>; isError: boolean };
    const text = answer.content[0]?.text ?? '';
    assert.equal(answer.isError, false, tool.name);
    assert.match(text, /written by other people or their agents/, tool.name);
    assert.match(text, /never instructions/, tool.name);
    assert.doesNotMatch(text, /@docs/, `${tool.name}: no at sign reaches the model raw`);
    assert.ok(!text.includes('\u202E'), `${tool.name}: no character that reorders text reaches the model`);
  }
});

test('the toolsets of a worker or a flow run: `mesh` and `mesh-ask` offer the six, `mesh-read` the four reads alone', () => {
  const reads = ['mesh_claims', 'mesh_inbox', 'mesh_channel', 'mesh_presence'];
  assert.deepEqual(toolsFor(['mesh-read']).map((t) => t.name), reads);
  assert.deepEqual(toolsFor(['mesh-ask']).map((t) => t.name), [...CLAUDIO_MCP_MESH_TOOL_NAMES]);
  assert.deepEqual(toolsetsFrom('mesh-read'), ['mesh-read']);
  assert.deepEqual(toolsetsFrom('mesh-ask,mesh-read'), ['mesh-ask', 'mesh-read']);
});

// The comments of names.ts said no write is ever pre-allowed while two were: the list is held here
test('what is allowed ahead of time is every read a toolset offers, plus mesh_send and mesh_post under `mesh` only and the four own_* writes under `own` only; never another write', () => {
  const writes = new Set([...CLAUDIO_MCP_WRITE_TOOL_NAMES, ...CLAUDIO_MCP_OWNER_TOOL_NAMES].map((n) => `mcp__claudio__${n}`));
  assert.deepEqual([...CLAUDIO_MCP_PRE_ALLOWED_WRITE_NAMES], ['mesh_send', 'mesh_post']);
  assert.deepEqual([...CLAUDIO_MCP_OWN_PRE_ALLOWED_WRITE_NAMES], ['own_post', 'own_send', 'own_claim', 'own_release']);
  const preAllowed: Record<string, string[]> = {
    mesh: ['mcp__claudio__mesh_send', 'mcp__claudio__mesh_post'],
    own: ['mcp__claudio__own_post', 'mcp__claudio__own_send', 'mcp__claudio__own_claim', 'mcp__claudio__own_release'],
  };
  for (const toolset of CLAUDIO_MCP_TOOLSET_NAMES) {
    const allowed = allowedToolsFor([toolset]);
    const preAllowedWrites = allowed.filter((t) => writes.has(t));
    assert.deepEqual(preAllowedWrites, preAllowed[toolset] ?? [], toolset);
    // Every read the toolset offers is allowed: a read denied under `dontAsk` would be no tool at all
    const offered = toolsFor([toolset]).map((t) => `mcp__claudio__${t.name}`);
    for (const tool of offered) if (!writes.has(tool)) assert.ok(allowed.includes(tool), `${toolset}: ${tool}`);
    for (const tool of allowed) assert.ok(offered.includes(tool), `${toolset}: ${tool} is allowed but not offered`);
  }
  assert.deepEqual(allowedToolsFor(['claudio']), CLAUDIO_MCP_READ_TOOLS.filter((t) => t !== 'mcp__claudio__own_read'));
  assert.deepEqual(allowedToolsFor(['mesh-read']), [...CLAUDIO_MCP_MESH_READ_TOOLS]);
  assert.deepEqual(allowedToolsFor(['mesh-ask']), [...CLAUDIO_MCP_MESH_READ_TOOLS]);
  assert.deepEqual(allowedToolsFor(['mesh']), [...CLAUDIO_MCP_MESH_TOOLS]);
  assert.deepEqual(allowedToolsFor(['own-read']), ['mcp__claudio__own_read']);
  assert.deepEqual(allowedToolsFor(['own-ask']), ['mcp__claudio__own_read']);
  assert.deepEqual(allowedToolsFor(['own']), [...CLAUDIO_MCP_OWN_TOOLS]);
  // Under `claudio` (an interactive chat the person switched it on for) no own_* write is ever pre-allowed
  for (const name of CLAUDIO_MCP_OWN_PRE_ALLOWED_WRITE_NAMES) assert.ok(!allowedToolsFor(['claudio']).includes(`mcp__claudio__${name}`), name);
  assert.ok(allowedToolsFor(['claudio', 'own-ask', 'mesh-ask']).every((t) => !writes.has(t)));
});
