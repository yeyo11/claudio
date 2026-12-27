import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { CLAUDIO_MCP_OWN_TOOLS } from '@claudio/mcp';
import type { ProjectSettings } from '@claudio/shared';
import { Core } from '../src/index.ts';
import { MESH_COORDINATION } from '../src/prompt-rules.ts';
import { OWN_DEVICES_COORDINATION, OWN_DEVICES_COORDINATION_READ, OWN_OR_MESH } from '../src/coordination/toolset.ts';
import { tempConfig } from './helpers.ts';

// The private space between the person's own devices reaches the processes of orchestration workers,
// flow runs and interactive chats through the real core and the fake Claude
// (docs/plans/my-devices-channel.md §6.1): an `own*` toolset of Claudio's server in their
// `--mcp-config` by the `own_*` column of the one table, the paragraph in a worker's and a run's first
// prompt, and nothing where the repository has no remote or the person no other device.

const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
process.env.FAKE_CLAUDE_LOGGED_IN = '1';

function repo(remote: string | null = 'https://example.invalid/acme/shop.git'): string {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-worker-own-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), '# Shop\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  if (remote) git('remote', 'add', 'origin', remote);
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
  // An enrolled device whose person has another one, without a daemon: only the question asked here
  const devices = { other: true };
  core.myDevices.hasOtherDevice = () => devices.other;
  const shared = new Set<string>();
  core.sharedProjects.meshProjectOf = (projectId: string) => (shared.has(projectId) ? `mesh-${projectId}` : null);
  const spawns = (): string[][] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ').slice(1)) : []);
  return { core, devices, shared, spawns };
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

async function workers(core: Core, spawns: () => string[][], cwd: string, tasks: Array<{ id: string; meshTools?: boolean }>, extra: Record<string, unknown> = {}) {
  const orch = await core.launchOrchestration({ name: 'own', cwd, synthesize: false, ...extra, tasks: tasks.map((t) => ({ ...t, name: t.id, prompt: `FAKE-RESULT done ${t.id}` })) });
  const ended = await until(() => core.orchestrator.get(orch.id), (o) => !!o && o.status !== 'running', 'the graph to end');
  return (id: string) => {
    const chat = ended?.tasks.find((t) => t.id === id)?.runId ?? '';
    const argv = spawns().find((a) => a.includes(chat));
    assert.ok(argv, `the process of ${id}`);
    return { claudio: claudioOf(argv), prompt: core.runtime.get(chat)?.prompt ?? '', chat };
  };
}

const OWN_WRITES = CLAUDIO_MCP_OWN_TOOLS.filter((t) => !t.endsWith('own_read'));

test("a worker gets the own_* column of its row: a whole shell writes, no shell reads, the task's no and a repository without a remote get nothing", async () => {
  const { core, devices, spawns } = setup();
  try {
    const dir = repo();
    await core.importProject({ path: dir, name: 'shop' });
    const local = repo(null);
    await core.importProject({ path: local, name: 'local' });

    const bypass = await workers(core, spawns, dir, [{ id: 'talks' }, { id: 'quiet', meshTools: false }], { permissionMode: 'bypassPermissions' });
    const talks = bypass('talks');
    assert.equal(talks.claudio?.toolsets, 'own', 'a project that is not shared still has the private space');
    for (const tool of CLAUDIO_MCP_OWN_TOOLS) assert.ok(talks.claudio?.allowed.includes(tool), tool);
    assert.ok(talks.prompt.includes(OWN_DEVICES_COORDINATION), 'its first prompt carries the paragraph');
    assert.doesNotMatch(talks.prompt, /mcp__claudio__mesh_/, 'and is never told of the mesh tools it lacks');
    assert.equal(bypass('quiet').claudio, null, "the task's own no");
    assert.doesNotMatch(bypass('quiet').prompt, /own_read/);

    const reads = (await workers(core, spawns, dir, [{ id: 'r' }]))('r');
    assert.equal(reads.claudio?.toolsets, 'own-read', 'no shell: acceptEdits whose prompts go nowhere');
    assert.deepEqual(reads.claudio?.allowed.filter((t) => t.startsWith('mcp__claudio__')), ['mcp__claudio__own_read']);
    assert.ok(reads.prompt.includes(OWN_DEVICES_COORDINATION_READ));
    assert.doesNotMatch(reads.prompt, /own_post|own_send/, 'never told to post');

    const lone = (await workers(core, spawns, local, [{ id: 'solo' }], { permissionMode: 'bypassPermissions' }))('solo');
    assert.equal(lone.claudio, null, 'a repository without a remote has no scope');
    assert.doesNotMatch(lone.prompt, /own_read/);

    devices.other = false;
    const alone = (await workers(core, spawns, dir, [{ id: 'a' }], { permissionMode: 'bypassPermissions' }))('a');
    assert.equal(alone.claudio, null, 'a person with no other device has nobody to coordinate with');
  } finally {
    core.shutdown();
  }
});

test('a worker of a shared project with a whole shell gets both families, the private space first, and is told how to choose', async () => {
  const { core, shared, spawns } = setup();
  try {
    const dir = repo();
    const project = await core.importProject({ path: dir, name: 'shop' });
    shared.add(project.id);
    const both = (await workers(core, spawns, dir, [{ id: 'w' }], { permissionMode: 'bypassPermissions' }))('w');
    assert.equal(both.claudio?.toolsets, 'own,mesh');
    for (const tool of [...CLAUDIO_MCP_OWN_TOOLS, 'mcp__claudio__mesh_post']) assert.ok(both.claudio?.allowed.includes(tool), tool);
    assert.ok(both.prompt.includes(OWN_DEVICES_COORDINATION) && both.prompt.includes(MESH_COORDINATION) && both.prompt.includes(OWN_OR_MESH));
    assert.ok(both.prompt.indexOf(OWN_DEVICES_COORDINATION) < both.prompt.indexOf(MESH_COORDINATION), 'the private space first');
  } finally {
    core.shutdown();
  }
});

const WORK = { summary: 'Implemented', memoryProposals: [], documents: [] };

async function flowProject(core: Core, dir: string, change: (s: ProjectSettings) => ProjectSettings = (s) => s) {
  const project = await core.importProject({ path: dir, name: 'shop', template: 'software', modules: ['board', 'team', 'documents'] });
  await core.team.fromTemplate(project.id, { roles: ['product-owner', 'developer', 'qa'] });
  const settings = await core.projectSettings(project.id);
  await core.saveProjectSettings(project.id, change({ ...settings, flow: { ...settings.flow!, enabled: true, maxParallel: 1, columns: { backlog: 'product-owner', in_progress: 'developer', in_review: 'qa' } } }));
  return project;
}

// M4 and M5 for the private space: refine reads, work writes, verify judges and gets nothing
test('the flow by stage: refine reads the private space, work writes in it, verify gets no tool and no paragraph', async () => {
  const { core, spawns } = setup();
  try {
    const project = await flowProject(core, repo());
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
    assert.equal(refined.claudio?.toolsets, 'own-read');
    assert.ok(refined.prompt.includes(OWN_DEVICES_COORDINATION_READ));
    const worked = await of('work');
    assert.equal(worked.claudio?.toolsets, 'own');
    for (const tool of OWN_WRITES) assert.ok(worked.claudio?.allowed.includes(tool), tool);
    assert.ok(worked.prompt.includes(OWN_DEVICES_COORDINATION), 'the run is told the tools exist and when to use them');
    const verified = await of('verify');
    assert.equal(verified.claudio, null, 'a stage that judges gets no tool');
    assert.doesNotMatch(verified.prompt, /own_read|own devices/, 'and is not told of the space');
  } finally {
    core.shutdown();
  }
});

test("the project's flow saying no keeps the private space from its runs", async () => {
  const { core, spawns } = setup();
  try {
    const project = await flowProject(core, repo(), (s) => ({ ...s, flow: { ...s.flow!, meshTools: false } }));
    core.workItems.create(project.id, { title: 'Fix the cart', status: 'in_progress', type: 'task', description: `FAKE-RESULT-WORK ${JSON.stringify(WORK)}` });
    const run = await until(() => core.flow.runs(project.id).find((r) => r.stage === 'work'), (r) => !!r?.chatId, 'the run to start');
    const argv = await until(() => spawns().find((a) => a.includes(run?.chatId ?? '')), (a) => !!a, 'its process');
    assert.equal(claudioOf(argv ?? []), null);
    assert.doesNotMatch(core.runtime.get(run?.chatId ?? '')?.prompt ?? '', /own_read/);
  } finally {
    core.shutdown();
  }
});

// The interactive chat the person switched Claudio's server on for: the five where the space is there,
// every write asking; none in a repository without a remote, where each call was `404 my-devices.no-scope`
test('an interactive chat with Claudio switched on gets the own_* tools only in a repository with a remote, and no write ahead of time', async () => {
  const { core, spawns } = setup();
  try {
    const dir = repo();
    await core.importProject({ path: dir, name: 'shop' });
    const local = repo(null);
    await core.importProject({ path: local, name: 'local' });
    const chatIn = async (cwd: string) => {
      const chat = await core.chats.create({ prompt: 'FAKE-RESULT hello', cwd, claudioMcp: true });
      const argv = await until(() => spawns().find((a) => a.includes(chat.id)), (a) => !!a, 'its process');
      return claudioOf(argv ?? []);
    };
    const scoped = await chatIn(dir);
    assert.equal(scoped?.toolsets, 'claudio,own-ask');
    assert.ok(scoped?.allowed.includes('mcp__claudio__own_read'));
    for (const tool of OWN_WRITES) assert.ok(!scoped?.allowed.includes(tool), `${tool} asks the person`);
    const unscoped = await chatIn(local);
    assert.equal(unscoped?.toolsets, null, "Claudio's own tools alone (the default toolset)");
    assert.ok(!unscoped?.allowed.some((t) => t.includes('__own_')), 'no own_* tool');
  } finally {
    core.shutdown();
  }
});

// §6.1 of the plan, the contract: interactive chats get the five, every write asking. A chat started
// through `POST /chats`, or from the web without the switch, has Claudio's server off, and on 0.27.0 got
// no own_* tool until someone called `PUT /chats/:id/claudio-mcp`. The coordination toolset does not
// hang on that switch: it is offered wherever the space is there, and nothing else of Claudio's with it
test("an interactive chat without Claudio's server gets the own_* tools where the space is there, and only those", async () => {
  const { core, devices, spawns } = setup();
  try {
    const dir = repo();
    await core.importProject({ path: dir, name: 'shop' });
    const local = repo(null);
    await core.importProject({ path: local, name: 'local' });
    const chatIn = async (cwd: string) => {
      const chat = await core.chats.create({ prompt: 'FAKE-RESULT hello', cwd });
      const argv = await until(() => spawns().find((a) => a.includes(chat.id)), (a) => !!a, 'its process');
      return { claudio: claudioOf(argv ?? []), access: core.runtime.coordinationAccess(chat.id) };
    };
    const scoped = await chatIn(dir);
    assert.equal(scoped.claudio?.toolsets, 'own-ask', "the space's tools, not all of Claudio's");
    assert.ok(scoped.claudio?.allowed.includes('mcp__claudio__own_read'));
    for (const tool of OWN_WRITES) assert.ok(!scoped.claudio?.allowed.includes(tool), `${tool} asks the person`);
    assert.equal(scoped.access.own, 'ask', 'the routes hold the chat to the same answer');
    assert.equal((await chatIn(local)).claudio, null, 'no server in a repository without a remote');
    devices.other = false;
    assert.equal((await chatIn(dir)).claudio, null, 'none when the person has no other device');
  } finally {
    core.shutdown();
  }
});
