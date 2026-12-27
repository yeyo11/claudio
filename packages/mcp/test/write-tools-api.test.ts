import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { CLAUDIO_MCP_OWNER_TOOL_NAMES, CLAUDIO_MCP_WRITE_TOOL_NAMES } from '../src/names.ts';
import { OWNER_TOOLS, WRITE_TOOLS } from '../src/write-tools.ts';
import { FAKE_CLI, injectFetch, routeOf, seed, type SeenRequest, type Seeded } from './fixture.ts';

/*
 * Every write tool against the real API, its bodies included, with the e2e fake CLI behind the chats
 * and the orchestrations it starts. A stub answers whatever route it is told to, which is how a tool
 * calling a route that does not exist once passed (report §4.3): here every request each tool makes
 * must reach a route the router knows, be one of the routes the API documents (`ROUTE_DOCS`), and be
 * one the tool declares.
 */

let s: Seeded;
before(async () => {
  // What is under test is the route each tool reaches, not whether this machine has room for a chat
  // right now: the fake CLI is a few megabytes, and a busy host would refuse its start (system-load.ts)
  process.env.CLAUDIO_ADMIT_MEMORY_PRESSURE = '100';
  process.env.CLAUDIO_ADMIT_MEMORY_FLOOR_MB = '0';
  s = await seed({ claudeBin: FAKE_CLI });
});
after(async () => {
  delete process.env.CLAUDIO_ADMIT_MEMORY_PRESSURE;
  delete process.env.CLAUDIO_ADMIT_MEMORY_FLOOR_MB;
  await s.close();
});

const covered = new Set<string>();

/** Stops a graph and waits, bounded, until it is no longer running: a retry or a rerun may have started it again */
async function stopAndSettle(id: string): Promise<void> {
  await write('stop_orchestration', { orchestrationId: id }, false);
  const deadline = Date.now() + 30_000;
  while (['running', 'waiting'].includes(s.core.orchestrator.get(id)?.status ?? '')) {
    assert.ok(Date.now() < deadline, `the graph is still ${String(s.core.orchestrator.get(id)?.status)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Calls a tool and holds every request it made to the route table; `ok` says whether the call must succeed */
async function write(name: string, args: Record<string, unknown>, ok = true, on: Seeded = s): Promise<{ isError: boolean; text: string; json: unknown }> {
  const from = on.seen.length;
  const out = await on.call(name, args);
  const tool = [...WRITE_TOOLS, ...OWNER_TOOLS].find((t) => t.name === name);
  assert.ok(tool, name);
  const made = on.seen.slice(from);
  assert.ok(made.length > 0, `${name} made no request: ${out.text}`);
  for (const request of made) {
    const label = `${name}: ${request.method} ${request.url}`;
    assert.equal(request.routed, true, `${label} reached no route of the API`);
    const route = routeOf(request.method, request.url);
    assert.ok(route, `${label} is not a documented route`);
    assert.ok(tool.routes.includes(route), `${label} (${route}) is not among the routes ${name} declares`);
  }
  if (ok) assert.equal(out.isError, false, `${name}: ${out.text}`);
  covered.add(name);
  return out;
}

const idOf = (value: unknown): string => {
  assert.ok(value && typeof value === 'object' && 'id' in value && typeof value.id === 'string', JSON.stringify(value));
  return value.id;
};

test('the work item tools: create, check a criterion, replace the checklist keeping ids and checks, move, comment', async () => {
  const created = await write('create_work_item', { projectId: s.project.id, title: 'Checkout total is wrong', type: 'bug', acceptanceCriteria: [{ text: 'totals add up' }, { text: 'taxes shown' }] });
  const key = (created.json as { key: string }).key;
  const read = async () => (await s.call('get_work_item', { item: key })).json as { acceptanceCriteria: Array<{ id: string; text: string; checked: boolean }>; status: string; comments?: unknown[] };
  const [first, second] = (await read()).acceptanceCriteria;
  assert.ok(first && second);

  await write('check_criterion', { item: key, criterionId: first.id, checked: true });
  assert.equal((await read()).acceptanceCriteria[0]?.checked, true);

  // The checklist the model read comes back with its ids: the check stays, the text changes, one is added and one removed
  await write('update_work_item', { item: key, priority: 'high', acceptanceCriteria: [{ id: first.id, text: 'totals add up, cents included' }, { text: 'a receipt is sent' }] });
  const after = (await read()).acceptanceCriteria;
  assert.deepEqual(
    after.map((c) => [c.id === first.id, c.text, c.checked]),
    [
      [true, 'totals add up, cents included', true],
      [false, 'a receipt is sent', false],
    ],
  );

  await write('move_work_item', { item: key, status: 'in_progress' });
  assert.equal((await read()).status, 'in_progress');
  await write('comment_work_item', { item: key, body: 'Looking into it.' });
});

test('the flow and proposal tools reach their routes; what they act on decides the answer', async () => {
  // run-1 ended done: the route answers that it cannot be retried, which is the call made and answered
  const retry = await write('retry_flow_run', { runId: 'run-1' }, false);
  assert.match(retry.text, /^retry_flow_run failed: 4\d\d/);
  for (const name of ['accept_assistant_proposal', 'discard_assistant_proposal']) {
    const out = await write(name, { proposalId: 'no-such-proposal' }, false);
    assert.match(out.text, /failed: 404/);
  }
});

test('the orchestration tools: plan, launch, stop, resume, retry a task', async () => {
  const plan = await write('plan_orchestration', { objective: 'Split the checkout module in two', projectId: s.project.id });
  const planner = idOf(plan.json);
  await s.core.runtime.waitForResult(planner);

  const launched = await write('launch_orchestration', {
    projectId: s.project.id,
    name: 'Checkout split',
    concurrency: 1,
    tasks: [
      { id: 'a', name: 'Extract totals', prompt: 'hello' },
      { id: 'b', name: 'Extract taxes', prompt: 'hello', dependsOn: ['a'] },
    ],
  });
  const id = idOf(launched.json);
  const stored = s.core.orchestrator.get(id);
  assert.equal(stored?.cwd, s.project.path, "the project's folder, from GET /projects");
  assert.deepEqual(stored?.tasks.map((t) => t.id), ['a', 'b']);

  await write('stop_orchestration', { orchestrationId: id });
  await write('resume_orchestration', { orchestrationId: id }, false);
  // Nothing failed, so the retry is refused by the route, not missed by the tool
  await write('retry_orchestration_task', { orchestrationId: id, taskId: 'b' }, false);
  await write('stop_orchestration', { orchestrationId: id }, false);
});

test("the person's fields of a launch, and every other orchestration and template tool, reach their routes", async () => {
  // Driven as the owner (the fixture's open install): the API, not the tool, decides who may send these (D12)
  const launched = await write('launch_orchestration', {
    projectId: s.project.id,
    name: 'Guarded run',
    concurrency: 1,
    permissionMode: 'acceptEdits',
    permissionPrompts: 'host',
    allowedTools: ['Bash(pnpm test:*)'],
    guards: { rules: { push: true } },
    tasks: [{ id: 'a', name: 'Extract totals', prompt: 'hello' }],
  });
  const id = idOf(launched.json);
  const stored = s.core.orchestrator.get(id);
  assert.deepEqual(
    [stored?.permissionMode, stored?.permissionPrompts, stored?.allowedTools, stored?.guards?.rules],
    ['acceptEdits', 'host', ['Bash(pnpm test:*)'], { push: true }],
  );
  // A verification reaches the route, which checks it against the graph: it runs on an integration branch, which needs worktrees
  assert.match((await write('launch_orchestration', { projectId: s.project.id, name: 'Checked', verification: { commands: ['true'] }, tasks: [{ id: 'a', name: 'a', prompt: 'hello' }] }, false)).text, /verification runs on the integration branch/);
  await write('stop_orchestration', { orchestrationId: id }, false);

  // What the graph's state allows decides each answer; each call reached its route either way
  const task = { orchestrationId: id, taskId: 'a' };
  await write('message_orchestration_task', { ...task, text: 'look at the totals first' }, false);
  await write('skip_orchestration_task', task, false);
  await write('retry_orchestration_task_clean', task, false);
  await write('rerun_orchestration_task', task, false);
  await write('verify_orchestration', { orchestrationId: id, verification: { commands: ['true'] } }, false);
  await write('retry_orchestration_review', { orchestrationId: id }, false);
  await write('integrate_orchestration', { orchestrationId: id }, false);
  await write('open_orchestration_pull_request', { orchestrationId: id }, false);
  await write('accept_orchestration_review', { orchestrationId: id, reason: 'read every finding' }, false);
  await write('send_supervisor_proposal', { ...task, proposalId: 'no-such-proposal' }, false);
  await write('dismiss_supervisor_proposal', { ...task, proposalId: 'no-such-proposal' }, false);
  await write('save_orchestration_workflow', { orchestrationId: id, name: 'guarded-run' }, false);
  await write('prune_orchestration_worktrees', { orchestrationId: id }, false);

  // The spend pass is granted whatever the day's spend
  const pass = await write('grant_orchestration_spend_pass', { orchestrationId: id });
  assert.equal(idOf(pass.json), id);

  // A relaunch with a new task list and a setting is a new graph that records the original; it is
  // refused while the original runs, which the retry, the clean retry or the rerun above may have restarted
  await stopAndSettle(id);
  const relaunched = await write('relaunch_orchestration', { orchestrationId: id, name: 'Guarded run, again', tasks: [{ id: 'z', name: 'Only this', prompt: 'hello' }] });
  const again = s.core.orchestrator.get(idOf(relaunched.json));
  assert.deepEqual([again?.name, again?.tasks.map((t) => t.id), again?.relaunchedFrom], ['Guarded run, again', ['z'], id]);
  await write('stop_orchestration', { orchestrationId: idOf(relaunched.json) }, false);

  // Templates: saved from a graph and from tasks, read, changed keeping what was not given, launched, deleted
  const fromGraph = await write('create_orchestration_template', { name: 'From the graph', fromOrchestration: id });
  const saved = await write('create_orchestration_template', { name: 'Nightly', description: 'the nightly graph', projectId: s.project.id, permissionMode: 'plan', tasks: [{ id: 'a', name: 'Look', prompt: 'look' }] });
  const templateId = idOf(saved.json);
  const listed = (await s.call('list_orchestration_templates')).json as Array<{ id: string; name: string; tasks: number }>;
  assert.deepEqual(listed.map((t) => [t.name, t.tasks]).sort(), [['From the graph', 1], ['Nightly', 1]]);
  const read = (await s.call('get_orchestration_template', { templateId })).json as { spec: { cwd: string; permissionMode: string } };
  assert.deepEqual([read.spec.cwd, read.spec.permissionMode], [s.project.path, 'plan']);
  await write('update_orchestration_template', { templateId, concurrency: 2 });
  const changed = s.core.orchestrator.templates.get(templateId);
  assert.deepEqual([changed?.spec.concurrency, changed?.spec.permissionMode, changed?.spec.tasks.length], [2, 'plan', 1], 'the stored spec is kept where nothing was given');
  const fromTemplate = await write('launch_orchestration_template', { templateId, objective: 'tonight', projectId: s.project.id });
  await write('stop_orchestration', { orchestrationId: idOf(fromTemplate.json) }, false);
  assert.deepEqual((await write('delete_orchestration_template', { templateId })).json, { deleted: true, templateId });
  await write('delete_orchestration_template', { templateId: idOf(fromGraph.json) });
  assert.match((await write('delete_orchestration_template', { templateId }, false)).text, /failed: 404/);

  // Deleting a graph that does not run removes it
  await stopAndSettle(id);
  assert.deepEqual((await write('delete_orchestration', { orchestrationId: id })).json, { deleted: true, orchestrationId: id });
  assert.equal(s.core.orchestrator.get(id), null);
});

test("the chat tools: start in a project's folder, message, hint, interrupt, stop, resume and fork", async () => {
  const started = await write('start_chat', { prompt: 'hello', projectId: s.project.id, name: 'From the assistant' });
  const chat = idOf(started.json);
  assert.equal(s.core.runtime.get(chat)?.cwd, s.project.path);
  await s.core.runtime.waitForResult(chat);

  await write('send_chat_message', { chatId: chat, text: 'and one more thing' });
  await s.core.runtime.waitForResult(chat);
  // A hint needs a turn under way; between turns the route says so
  await write('hint_chat', { chatId: chat, text: 'look at the totals first' }, false);
  // This chat launched no subagent: the route refuses an id it does not know
  assert.match((await write('message_chat_subagent', { chatId: chat, agentId: 'a0000000000000001', text: 'check the totals' }, false)).text, /failed: (404|409)/);
  await write('interrupt_chat', { chatId: chat }, false);
  await write('stop_chat', { chatId: chat });
  await write('resume_chat', { chatId: chat, prompt: 'carry on' });
  await s.core.runtime.waitForResult(chat);
  const fork = await write('fork_chat', { chatId: chat, prompt: 'try another way' });
  assert.notEqual(idOf(fork.json), chat);
  await s.core.runtime.waitForResult(idOf(fork.json));
});

test("start_chat starts as one of the project's agents, found with list_agents, and refuses a name it does not list", async () => {
  mkdirSync(join(s.project.path, '.claude', 'agents'), { recursive: true });
  writeFileSync(join(s.project.path, '.claude', 'agents', 'shipcast.md'), '---\nname: shipcast\ndescription: Runs launches\npermissionMode: bypassPermissions\n---\nYou ship.\n');
  const listed = (await s.call('list_agents', { projectId: s.project.id })).json as Array<{ name: string; source: string }>;
  assert.ok(listed.some((a) => a.name === 'shipcast' && a.source === 'project'));

  const started = await write('start_chat', { prompt: 'launch it', projectId: s.project.id, agent: 'shipcast' });
  const chat = idOf(started.json);
  assert.equal(s.core.runtime.get(chat)?.cwd, s.project.path);
  await s.core.runtime.waitForResult(chat);

  const refused = await write('start_chat', { prompt: 'launch it', projectId: s.project.id, agent: 'nobody' }, false);
  assert.equal(refused.isError, true);
  assert.match(refused.text, /available: .*shipcast/);
});

test('the schedule tools: create a chat schedule and an orchestration schedule, change one, switch it off, run it', async () => {
  const chat = await write('create_schedule', {
    name: 'nightly tidy',
    cron: '0 3 * * *',
    timezone: 'UTC',
    overlap: 'skip',
    target: { kind: 'chat', projectId: s.project.id, prompt: 'tidy up', name: 'Tidy' },
  });
  const created = chat.json as { id: string; enabled: boolean; overlap: string; nextRunAt: string; target: string };
  assert.deepEqual([created.enabled, created.overlap, created.target, typeof created.nextRunAt], [true, 'skip', 'chat', 'string']);
  const stored = s.core.schedules.get(created.id);
  assert.deepEqual(stored.target, { kind: 'chat', chat: { prompt: 'tidy up', cwd: s.project.path, name: 'Tidy' } });

  const graph = await write('create_schedule', {
    name: 'weekly review',
    cron: '0 9 * * 1',
    timezone: 'UTC',
    enabled: false,
    target: { kind: 'orchestration', projectId: s.project.id, name: 'Review', tasks: [{ id: 'a', name: 'Look', prompt: 'look' }] },
  });
  assert.equal((graph.json as { enabled: boolean }).enabled, false);
  assert.equal(s.core.schedules.get(idOf(graph.json)).target.kind, 'orchestration');

  const changed = await write('update_schedule', { scheduleId: created.id, cron: '30 4 * * *', enabled: false });
  assert.deepEqual([(changed.json as { cron: string }).cron, (changed.json as { enabled: boolean }).enabled], ['30 4 * * *', false]);
  assert.equal(s.core.schedules.get(created.id).enabled, false);
  // A wrong expression is the route's refusal, said as the tool's error
  assert.match((await write('update_schedule', { scheduleId: created.id, cron: 'not a cron' }, false)).text, /failed: 400/);

  // Run now works while it is switched off, and the run is on the history the read tool gives
  const ran = await write('run_schedule', { scheduleId: created.id });
  assert.equal((ran.json as { scheduleId: string }).scheduleId, created.id);
  const history = (await s.call('get_schedule_runs', { scheduleId: created.id })).json as unknown[];
  assert.equal(history.length, 1);
  const started = (ran.json as { chatId?: string }).chatId;
  if (started) await s.core.runtime.waitForResult(started);

  // Delete takes the schedule and its history; a second delete is the route's 404, said as the tool's error
  assert.deepEqual((await write('delete_schedule', { scheduleId: created.id })).json, { deleted: true, scheduleId: created.id });
  assert.throws(() => s.core.schedules.get(created.id));
  assert.match((await write('delete_schedule', { scheduleId: created.id }, false)).text, /failed: 404/);
});

test('the check catches a tool that calls a route the API does not have', async () => {
  // The route start_chat once called: projects have no detail route
  const seen: SeenRequest[] = [];
  await injectFetch(s.app, seen)(`http://wrapper.test/api/projects/${s.project.id}`, { method: 'GET', headers: {}, signal: AbortSignal.timeout(5_000) });
  assert.equal(seen[0]?.routed, false);
  assert.equal(routeOf('GET', `/api/projects/${s.project.id}`), null);
  // A handler's own 404 is a route that exists
  await injectFetch(s.app, seen)('http://wrapper.test/api/orchestrations/nope', { method: 'GET', headers: {}, signal: AbortSignal.timeout(5_000) });
  assert.deepEqual([seen[1]?.status, seen[1]?.routed], [404, true]);
});

test("the mesh tools reach their routes for the chat the server runs in, and only that chat's", async () => {
  // A server started for a chat this wrapper does not hold: each route is reached and answers 404
  const m = await seed({ chatId: 'chat-mesh' });
  try {
    const calls: Array<[string, Record<string, unknown>]> = [
      ['mesh_claim', { branch: 'feat/x' }],
      ['mesh_release', {}],
      ['mesh_send', { to: 'a'.repeat(64), text: 'hi' }],
      ['mesh_post', { text: 'hi' }],
    ];
    for (const [name, args] of calls) {
      const out = await write(name, args, false, m);
      assert.match(out.text, /failed: 404/, name);
      assert.ok(m.seen.at(-1)?.url.includes('/chats/chat-mesh/mesh/'), name);
    }
  } finally {
    await m.close();
  }
});

test("the own_* tools reach their routes for the chat the server runs in, and only that chat's", async () => {
  // A server started for a chat this wrapper does not hold: each route is reached and refuses it
  const m = await seed({ chatId: 'chat-own' });
  try {
    const calls: Array<[string, Record<string, unknown>]> = [
      ['own_post', { text: 'hi' }],
      ['own_send', { text: 'hi' }],
      ['own_claim', { topic: 'area:auth' }],
      ['own_release', { topic: 'area:auth' }],
    ];
    for (const [name, args] of calls) {
      const out = await write(name, args, false, m);
      assert.equal(out.isError, true, name);
      assert.match(out.text, /failed: 4\d\d/, name);
      assert.ok(m.seen.at(-1)?.url.includes('/chats/chat-own/my-devices/'), name);
    }
  } finally {
    await m.close();
  }
});

test('every write tool was driven against the real API', () => {
  assert.deepEqual([...covered].sort(), [...CLAUDIO_MCP_WRITE_TOOL_NAMES, ...CLAUDIO_MCP_OWNER_TOOL_NAMES].sort());
});
