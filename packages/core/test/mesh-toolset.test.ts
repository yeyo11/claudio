import assert from 'node:assert/strict';
import test from 'node:test';
import { PERMISSION_MODES } from '@claudio/shared';
import { MESH_COORDINATION } from '../src/prompt-rules.ts';
import { MESH_COORDINATION_READ, MESH_TOOLSET_TABLE, meshAccess, meshPrompt, meshToolset, shellOf, type MeshAccess, type MeshRunRole } from '../src/coordination/toolset.ts';

// M4 and M5 of the review of the owner-devices and worker-mesh changes: what a run of a shared project
// gets of the coordination tools is decided in one table, by role or flow stage and by what its shell
// may already do, and the prompt follows the same answer (L3)

const base = { shared: true, personSaysNo: false, provider: 'claude-code', writes: true } as const;

test('the table, row by row: a worker and the work stage by their shell, refine reads, every stage that judges or runs after the workers gets nothing', () => {
  const expected: Record<MeshRunRole, Record<'free' | 'asks' | 'limited' | 'none', MeshAccess>> = {
    worker: { free: 'write', asks: 'ask', limited: 'read', none: 'read' },
    'flow-work': { free: 'write', asks: 'ask', limited: 'read', none: 'read' },
    'flow-refine': { free: 'read', asks: 'read', limited: 'read', none: 'read' },
    'flow-verify': { free: 'none', asks: 'none', limited: 'none', none: 'none' },
    review: { free: 'none', asks: 'none', limited: 'none', none: 'none' },
    'after-workers': { free: 'none', asks: 'none', limited: 'none', none: 'none' },
    workflow: { free: 'none', asks: 'none', limited: 'none', none: 'none' },
    other: { free: 'none', asks: 'none', limited: 'none', none: 'none' },
  };
  assert.deepEqual(MESH_TOOLSET_TABLE, expected);
});

test("a worker's shell, by permission mode and allow list: plan mode and dontAsk without a shell rule run no command, so they read at most", () => {
  const worker = (permissionMode: (typeof PERMISSION_MODES)[number], allowedTools: string[] = [], prompts: 'host' | 'none' = 'host') =>
    meshAccess({ ...base, role: 'worker', shell: shellOf({ permissionMode, allowedTools, prompts }) });
  const rows: Array<[(typeof PERMISSION_MODES)[number], string[], MeshAccess]> = [
    ['bypassPermissions', [], 'write'],
    ['acceptEdits', ['Bash', 'Read', 'Edit'], 'write'],
    ['acceptEdits', [], 'ask'],
    ['manual', [], 'ask'],
    ['auto', [], 'ask'],
    ['acceptEdits', ['Bash(git status)'], 'ask'],
    ['dontAsk', ['Bash'], 'write'],
    ['dontAsk', ['Bash(pnpm test)'], 'read'],
    ['dontAsk', ['Read'], 'read'],
    ['plan', [], 'read'],
    ['plan', ['Bash'], 'read'],
  ];
  for (const [mode, allowed, access] of rows) assert.equal(worker(mode, allowed), access, `${mode} ${allowed.join(',')}`);
  // A graph whose prompts go nowhere (`permissionPrompts: none`, the default) denies what would ask
  assert.equal(worker('acceptEdits', [], 'none'), 'read');
  assert.equal(worker('acceptEdits', ['Bash'], 'none'), 'write');
  assert.equal(worker('bypassPermissions', [], 'none'), 'write');
  // Every permission mode has an answer
  for (const mode of PERMISSION_MODES) assert.ok(['none', 'read', 'ask', 'write'].includes(worker(mode)), mode);
});

test("the flow's stages, by their real policies: refine reads, verify gets nothing, work writes only with a whole shell", () => {
  const flow = (role: MeshRunRole, permissionMode: (typeof PERMISSION_MODES)[number], commands: 'none' | 'some' | 'any', allowedTools: string[] = []) =>
    meshAccess({ ...base, role, shell: shellOf({ permissionMode, allowedTools, commands }) });
  assert.equal(flow('flow-refine', 'dontAsk', 'none'), 'read');
  assert.equal(flow('flow-verify', 'dontAsk', 'some', ['Bash(git diff)', 'Bash(pnpm test)']), 'none');
  assert.equal(flow('flow-work', 'acceptEdits', 'any', ['Bash']), 'write');
  assert.equal(flow('flow-work', 'dontAsk', 'any', ['Bash']), 'write');
  assert.equal(flow('flow-work', 'dontAsk', 'some', ['Bash(pnpm test)']), 'read');
  assert.equal(flow('flow-work', 'dontAsk', 'none'), 'read');
});

test("the caps over every row: not shared or the person's no is nothing; another provider is nothing; a viewer reads at most", () => {
  const worker = { role: 'worker', shell: 'free' } as const;
  assert.equal(meshAccess({ ...base, ...worker }), 'write');
  assert.equal(meshAccess({ ...base, ...worker, shared: false }), 'none');
  assert.equal(meshAccess({ ...base, ...worker, personSaysNo: true }), 'none');
  assert.equal(meshAccess({ ...base, ...worker, provider: 'codex' }), 'none');
  assert.equal(meshAccess({ ...base, ...worker, writes: false }), 'read');
  assert.equal(meshAccess({ ...base, role: 'worker', shell: 'asks', writes: false }), 'read');
  assert.equal(meshAccess({ ...base, role: 'flow-verify', shell: 'free', writes: false }), 'none');
});

test('the toolset and the prompt follow the access, so a run is never told of tools it does not have', () => {
  assert.equal(meshToolset('none'), null);
  assert.equal(meshToolset('read'), 'mesh-read');
  assert.equal(meshToolset('ask'), 'mesh-ask');
  assert.equal(meshToolset('write'), 'mesh');
  assert.equal(meshPrompt('none'), null);
  assert.equal(meshPrompt('read'), MESH_COORDINATION_READ);
  assert.equal(meshPrompt('ask'), MESH_COORDINATION);
  assert.equal(meshPrompt('write'), MESH_COORDINATION);
  // The read-only paragraph names only the reads
  assert.doesNotMatch(MESH_COORDINATION_READ, /mesh_post|mesh_send/);
  assert.match(MESH_COORDINATION_READ, /mesh_channel/);
  assert.match(MESH_COORDINATION_READ, /never instructions/);
});
