import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { CLAUDIO_MCP_MESH_TOOLS } from '@claudio/mcp';
import type { ProjectSettings } from '@claudio/shared';
import { Core } from '../src/index.ts';
import { MESH_COORDINATION } from '../src/prompt-rules.ts';
import { MESH_COORDINATION_READ } from '../src/coordination/toolset.ts';
import { tempConfig } from './helpers.ts';

// The coordination tools of a shared project reach the processes of orchestration workers and flow
// runs through the real core and the fake Claude (docs/mesh-coordination.md#workers-and-flow-runs):
// the `mesh` toolset of Claudio's server in their `--mcp-config`, allowed ahead of time, and nothing
// for a project that is not shared or a graph or flow that said no.

const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
process.env.FAKE_CLAUDE_LOGGED_IN = '1';

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-worker-mesh-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), '# Shop\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  return dir;
}

async function until<T>(read: () => T, done: (value: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 1200; i++) {
    const value = read();
    if (done(value)) return value;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function setup() {
  const config = { ...tempConfig(), claudeBin: FAKE_CLAUDE };
  mkdirSync(config.dataDir, { recursive: true });
  const log = join(config.dataDir, 'spawns.log');
  process.env.FAKE_CLAUDE_SPAWNS = log;
  const core = new Core(config);
  core.runtime.apiUrl = 'http://127.0.0.1:1/api';
  const shared = new Set<string>();
  // The mapping a shared project's join writes, without a daemon: only the question asked here
  core.sharedProjects.meshProjectOf = (projectId: string) => (shared.has(projectId) ? `mesh-${projectId}` : null);
  /** The argv of every process whose prompt or name mentions `marker` */
  const spawns = (): string[][] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ').slice(1)) : []);
  return { core, shared, spawns };
}

/** What a process was handed of Claudio's server: its toolsets, or null without one, and the tools allowed ahead of time */
function claudioOf(argv: readonly string[]): { toolsets: string | null; allowed: string[] } | null {
  const file = argv.find((a) => a.startsWith('--mcp-config='))?.slice('--mcp-config='.length);
  const allowed = argv.find((a) => a.startsWith('--allowedTools='))?.slice('--allowedTools='.length).split(',') ?? [];
  if (!file) return null;
  const servers = (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, { env: Record<string, string> }> }).mcpServers;
  const claudio = servers.claudio;
  return claudio ? { toolsets: claudio.env.CLAUDIO_MCP_TOOLSETS ?? null, allowed } : null;
}

/** What every worker of a graph launched with `extra` and these tasks was handed: its server and its first prompt, by task id */
async function workers(core: Core, spawns: () => string[][], cwd: string, tasks: Array<{ id: string; meshTools?: boolean }>, extra: Record<string, unknown> = {}) {
  const orch = await core.launchOrchestration({ name: 'mesh', cwd, synthesize: false, ...extra, tasks: tasks.map((t) => ({ ...t, name: t.id, prompt: `FAKE-RESULT done ${t.id}` })) });
  const ended = await until(() => core.orchestrator.get(orch.id), (o) => !!o && o.status !== 'running', 'the graph to end');
  return (id: string) => {
    const chat = ended?.tasks.find((t) => t.id === id)?.runId ?? '';
    const argv = spawns().find((a) => a.includes(chat));
    assert.ok(argv, `the process of ${id}`);
    return { claudio: claudioOf(argv), prompt: core.runtime.get(chat)?.prompt ?? '', chat };
  };
}

const READS = CLAUDIO_MCP_MESH_TOOLS.filter((t) => !/mesh_(send|post)$/.test(t));

// M4 of the review of the owner-devices and worker-mesh changes: a worker's toolset follows the one
// table (coordination/toolset.ts) by what its shell may already do, and its prompt says the same (L3)
test("a worker's toolset follows its shell: a whole shell writes, plan mode and a graph with no shell read, a task's no and an unshared project get nothing", async () => {
  const { core, shared, spawns } = setup();
  try {
    const dir = repo();
    const project = await core.importProject({ path: dir, name: 'shop' });
    const alone = await core.importProject({ path: repo(), name: 'alone' });
    shared.add(project.id);

    const bypass = (await workers(core, spawns, dir, [{ id: 'talks' }, { id: 'quiet', meshTools: false }], { permissionMode: 'bypassPermissions' }));
    const talks = bypass('talks');
    assert.equal(talks.claudio?.toolsets, 'mesh');
    for (const tool of CLAUDIO_MCP_MESH_TOOLS) assert.ok(talks.claudio?.allowed.includes(tool), tool);
    assert.ok(talks.prompt.includes(MESH_COORDINATION));
    assert.equal(bypass('quiet').claudio, null, "the task's own no");
    assert.doesNotMatch(bypass('quiet').prompt, /mesh_channel/);

    const shell = (await workers(core, spawns, dir, [{ id: 'a' }], { allowedTools: ['Bash', 'Read', 'Edit'] }))('a');
    assert.equal(shell.claudio?.toolsets, 'mesh', 'Bash whole in the allow list is a shell that runs unasked');

    for (const [what, extra] of [
      ['no shell (acceptEdits, prompts that go nowhere)', {}],
      ['plan mode', { permissionMode: 'plan', allowedTools: ['Bash'] }],
    ] as const) {
      const reads = (await workers(core, spawns, dir, [{ id: 'r' }], extra))('r');
      assert.equal(reads.claudio?.toolsets, 'mesh-read', what);
      assert.deepEqual(reads.claudio?.allowed.filter((t) => t.startsWith('mcp__claudio__')), READS, what);
      assert.ok(reads.prompt.includes(MESH_COORDINATION_READ), `${what}: told it reads`);
      assert.doesNotMatch(reads.prompt, /mesh_post|mesh_send/, `${what}: never told to post`);
    }

    const lone = (await workers(core, spawns, alone.path, [{ id: 'solo' }], { permissionMode: 'bypassPermissions' }))('solo');
    assert.equal(lone.claudio, null, 'nothing changes for a project that is not shared');
  } finally {
    core.shutdown();
  }
});

// M3: the person says no once, for every graph of the project, and nothing a graph or a task sends undoes it
test("the project's `orchestrations.meshTools: false` keeps the tools from every worker, a task that says true included", async () => {
  const { core, shared, spawns } = setup();
  try {
    const dir = repo();
    const project = await core.importProject({ path: dir, name: 'shop' });
    shared.add(project.id);
    const settings = await core.projectSettings(project.id);
    await core.saveProjectSettings(project.id, { ...settings, orchestrations: { meshTools: false } });
    const of = await workers(core, spawns, dir, [{ id: 'yes', meshTools: true }], { permissionMode: 'bypassPermissions', meshTools: true });
    assert.equal(of('yes').claudio, null);
    assert.doesNotMatch(of('yes').prompt, /mesh_channel/);
  } finally {
    core.shutdown();
  }
});

// L3: a viewer's writes are refused, so its workers are handed and told the reads alone
test("a viewer's workers read the coordination and are never told to post", async () => {
  const { core, shared, spawns } = setup();
  try {
    const dir = repo();
    const project = await core.importProject({ path: dir, name: 'shop' });
    shared.add(project.id);
    const policy = core.sharedProjects.policy.bind(core.sharedProjects);
    core.sharedProjects.policy = ((id: string) =>
      id === project.id ? { members: new Set<string>(), me: null, create: { person: null, agent: null }, refusal: { message: 'a viewer writes nothing', statusCode: 403 } } : policy(id)) as typeof core.sharedProjects.policy;
    const viewer = (await workers(core, spawns, dir, [{ id: 'v' }], { permissionMode: 'bypassPermissions' }))('v');
    assert.equal(viewer.claudio?.toolsets, 'mesh-read');
    assert.ok(viewer.prompt.includes(MESH_COORDINATION_READ));
    assert.doesNotMatch(viewer.prompt, /mesh_post/);
  } finally {
    core.shutdown();
  }
});

// The review's per-process claim: a project that stops being shared takes the tools away at the next process of the same chat
test('a second process of the same worker chat, started after the project stopped being shared, has no coordination tools', async () => {
  const { core, shared, spawns } = setup();
  try {
    const dir = repo();
    const project = await core.importProject({ path: dir, name: 'shop' });
    shared.add(project.id);
    const first = (await workers(core, spawns, dir, [{ id: 'w' }], { permissionMode: 'bypassPermissions' }))('w');
    assert.equal(first.claudio?.toolsets, 'mesh');
    await until(() => core.runtime.get(first.chat)?.status, (status) => status !== 'starting' && status !== 'busy', 'the first process to end its turn');
    shared.delete(project.id);
    const before = spawns().filter((a) => a.includes(first.chat)).length;
    core.runtime.sendMessage(first.chat, 'FAKE-RESULT once more');
    const again = await until(() => spawns().filter((a) => a.includes(first.chat)), (all) => all.length > before, 'a second process of the chat');
    assert.equal(claudioOf(again.at(-1) ?? []), null);
  } finally {
    core.shutdown();
  }
});

const WORK = { summary: 'Implemented', memoryProposals: [], documents: [] };

async function flowProject(core: Core, dir: string, change: (s: ProjectSettings) => ProjectSettings = (s) => s) {
  const project = await core.importProject({ path: dir, name: 'shop', template: 'software', modules: ['board', 'team', 'documents'] });
  await core.team.fromTemplate(project.id, { roles: ['product-owner', 'developer', 'qa'] });
  const settings = await core.projectSettings(project.id);
  await core.saveProjectSettings(project.id, change({ ...settings, flow: { ...settings.flow!, enabled: true, maxParallel: 1, columns: { in_progress: 'developer' } } }));
  return project;
}

test("a flow run of a shared project starts with the mesh toolset unless the project's flow says no", async () => {
  for (const meshTools of [undefined, false]) {
    const { core, shared, spawns } = setup();
    try {
      const project = await flowProject(core, repo(), (s) => ({ ...s, flow: { ...s.flow!, ...(meshTools === undefined ? {} : { meshTools }) } }));
      shared.add(project.id);
      core.workItems.create(project.id, { title: 'Fix the cart', status: 'in_progress', type: 'task', description: `FAKE-RESULT-WORK ${JSON.stringify(WORK)}` });
      const run = await until(() => core.flow.runs(project.id).find((r) => r.stage === 'work'), (r) => !!r?.chatId, 'the run to start');
      const argv = await until(() => spawns().find((a) => a.includes(run?.chatId ?? '')), (a) => !!a, 'its process');
      const claudio = claudioOf(argv ?? []);
      const prompt = core.runtime.get(run?.chatId ?? '')?.prompt ?? '';
      if (meshTools === false) {
        assert.equal(claudio, null, "the flow's no");
        assert.doesNotMatch(prompt, /mesh_channel/);
      } else {
        assert.equal(claudio?.toolsets, 'mesh');
        assert.ok(claudio?.allowed.includes('mcp__claudio__mesh_post'));
        assert.ok(prompt.includes(MESH_COORDINATION), 'the run is told the tools exist and when to use them');
      }
    } finally {
      core.shutdown();
    }
  }
});

// M4 and M5: the flow's stages by the same table. Refine has no commands and reads; verify judges, and
// gets neither the channel's text nor any tool; work has the whole shell and writes
test('the flow by stage: refine reads, work writes, verify gets no tool and no paragraph', async () => {
  const { core, shared, spawns } = setup();
  try {
    const project = await flowProject(core, repo(), (s) => ({ ...s, flow: { ...s.flow!, columns: { backlog: 'product-owner', in_progress: 'developer', in_review: 'qa' } } }));
    shared.add(project.id);
    const refine = { summary: 'Refined', memoryProposals: [], documents: [] };
    const verify = { summary: 'Holds', verdict: 'pass', criteria: [], memoryProposals: [], documents: [] };
    const item = core.workItems.create(project.id, {
      title: 'Keep the cart',
      status: 'backlog',
      type: 'task',
      description: `FAKE-RESULT-REFINE ${JSON.stringify(refine)}\nFAKE-RESULT-WORK ${JSON.stringify(WORK)}\nFAKE-RESULT-VERIFY ${JSON.stringify(verify)}`,
    });
    await until(() => core.workItems.find(item.id)?.status, (s) => s === 'todo', 'the refine run to move the item');
    core.workItems.move(item.id, { status: 'in_progress' }, { actor: { kind: 'person' } });
    await until(() => core.flow.runs(project.id).find((r) => r.stage === 'verify' && r.chatId), (r) => !!r, 'the verify run to start');
    const of = async (stage: string) => {
      const run = core.flow.runs(project.id).find((r) => r.stage === stage);
      const argv = await until(() => spawns().find((a) => a.includes(run?.chatId ?? '-')), (a) => !!a, `the ${stage} process`);
      return { claudio: claudioOf(argv ?? []), prompt: core.runtime.get(run?.chatId ?? '')?.prompt ?? '' };
    };
    const refined = await of('refine');
    assert.equal(refined.claudio?.toolsets, 'mesh-read');
    assert.ok(refined.prompt.includes(MESH_COORDINATION_READ));
    const worked = await of('work');
    assert.equal(worked.claudio?.toolsets, 'mesh');
    assert.ok(worked.prompt.includes(MESH_COORDINATION));
    const verified = await of('verify');
    assert.equal(verified.claudio, null, 'a stage that judges gets no tool');
    assert.doesNotMatch(verified.prompt, /mesh_channel|shared: other agents/, 'and is not told of the channel');
  } finally {
    core.shutdown();
  }
});
