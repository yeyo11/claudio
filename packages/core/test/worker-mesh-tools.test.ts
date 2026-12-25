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

test("a graph's workers in a shared project start with the mesh toolset allowed ahead of time; a task that says no, and a project that is not shared, start without it", async () => {
  const { core, shared, spawns } = setup();
  try {
    const dir = repo();
    const project = await core.importProject({ path: dir, name: 'shop' });
    const alone = await core.importProject({ path: repo(), name: 'alone' });
    shared.add(project.id);
    const run = async (cwd: string, tasks: Array<{ id: string; meshTools?: boolean }>) => {
      const orch = await core.launchOrchestration({ name: 'mesh', cwd, tasks: tasks.map((t) => ({ ...t, name: t.id, prompt: `FAKE-RESULT done ${t.id}` })) });
      const ended = await until(() => core.orchestrator.get(orch.id), (o) => !!o && o.status !== 'running', 'the graph to end');
      return (id: string) => {
        const chat = ended?.tasks.find((t) => t.id === id)?.runId ?? '';
        const argv = spawns().find((a) => a.includes(chat));
        assert.ok(argv, `the process of ${id}`);
        return claudioOf(argv);
      };
    };
    const of = await run(dir, [{ id: 'talks' }, { id: 'quiet', meshTools: false }]);
    const talks = of('talks');
    assert.equal(talks?.toolsets, 'mesh');
    for (const tool of CLAUDIO_MCP_MESH_TOOLS) assert.ok(talks?.allowed.includes(tool), tool);
    assert.equal(of('quiet'), null, "the task's own no");
    const lone = await run(alone.path, [{ id: 'solo' }]);
    assert.equal(lone('solo'), null, 'nothing changes for a project that is not shared');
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
