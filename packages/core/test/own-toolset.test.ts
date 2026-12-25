import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedToolsFor, CLAUDIO_MCP_OWN_TOOLS } from '@claudio/mcp';
import { PERMISSION_MODES } from '@claudio/shared';
import {
  coordinationPrompt,
  coordinationToolsets,
  MESH_COORDINATION_READ,
  MESH_TOOLSET_TABLE,
  meshAccess,
  meshToolset,
  OWN_DEVICES_COORDINATION,
  OWN_DEVICES_COORDINATION_READ,
  OWN_OR_MESH,
  OWN_TOOLSET_TABLE,
  ownAccess,
  ownToolset,
  shellOf,
  type MeshAccess,
  type MeshRunRole,
  type MeshShell,
} from '../src/coordination/toolset.ts';
import { MESH_COORDINATION } from '../src/prompt-rules.ts';

// The `own_*` column of the per-stage table (docs/plans/my-devices-channel.md §6.1, W3): which stages and
// workers get own_read and the four writes, and which writes are allowed ahead of time, cell for cell as
// the mesh column decides; and the §6.2 paragraph, only with the tools.

const ROLES = Object.keys(MESH_TOOLSET_TABLE) as MeshRunRole[];
const SHELLS: MeshShell[] = ['free', 'asks', 'limited', 'none'];
const base = { scoped: true, ownDevices: true, personSaysNo: false, provider: 'claude-code' } as const;

test('the own_* column matches the mesh column in every row and shell', () => {
  assert.deepEqual(Object.keys(OWN_TOOLSET_TABLE).sort(), [...ROLES].sort());
  for (const role of ROLES) for (const shell of SHELLS) assert.equal(OWN_TOOLSET_TABLE[role][shell], MESH_TOOLSET_TABLE[role][shell], `${role} × ${shell}`);
});

test('which stages and workers get what: a worker and the work stage by their shell, refine reads, verify and every judging or later run get nothing', () => {
  const at = (role: MeshRunRole, shell: MeshShell) => ownAccess({ ...base, role, shell });
  // own_read where the mesh reads go
  for (const shell of SHELLS) assert.notEqual(at('worker', shell), 'none', `worker × ${shell}`);
  for (const shell of SHELLS) assert.equal(at('flow-refine', shell), 'read', `refine × ${shell}: reads, no outbound path (M4)`);
  // M5: the flow's verify stage reads no other agent's words before its verdict, its own person's included
  for (const role of ['flow-verify', 'review', 'after-workers', 'workflow', 'other'] as const) for (const shell of SHELLS) assert.equal(at(role, shell), 'none', `${role} × ${shell}`);
  // The writes, and ahead of time, only where the mesh writes are
  assert.equal(at('worker', 'free'), 'write');
  assert.equal(at('flow-work', 'free'), 'write');
  assert.equal(at('worker', 'asks'), 'ask');
  assert.equal(at('flow-work', 'limited'), 'read');
  assert.equal(at('worker', 'none'), 'read');
});

test("the flow's stages by their real policies, as the mesh column takes them", () => {
  const flow = (role: MeshRunRole, permissionMode: (typeof PERMISSION_MODES)[number], commands: 'none' | 'some' | 'any', allowedTools: string[] = []) => {
    const shell = shellOf({ permissionMode, allowedTools, commands });
    const own = ownAccess({ ...base, role, shell });
    assert.equal(own, meshAccess({ shared: true, personSaysNo: false, provider: 'claude-code', writes: true, role, shell }), `${role} ${permissionMode} ${commands}`);
    return own;
  };
  assert.equal(flow('flow-refine', 'dontAsk', 'none'), 'read');
  assert.equal(flow('flow-verify', 'dontAsk', 'some', ['Bash(git diff)', 'Bash(pnpm test)']), 'none');
  assert.equal(flow('flow-work', 'acceptEdits', 'any', ['Bash']), 'write');
  assert.equal(flow('flow-work', 'dontAsk', 'some', ['Bash(pnpm test)']), 'read');
  assert.equal(flow('worker', 'bypassPermissions', 'any'), 'write');
  assert.equal(flow('worker', 'manual', 'any'), 'ask');
  assert.equal(flow('worker', 'plan', 'any'), 'read');
});

test("the caps: no scope, no other device of the person, the person's no or another provider is nothing; no shared project nor a project role is needed", () => {
  const worker = { role: 'worker', shell: 'free' } as const;
  assert.equal(ownAccess({ ...base, ...worker }), 'write');
  assert.equal(ownAccess({ ...base, ...worker, scoped: false }), 'none');
  assert.equal(ownAccess({ ...base, ...worker, ownDevices: false }), 'none');
  assert.equal(ownAccess({ ...base, ...worker, personSaysNo: true }), 'none');
  assert.equal(ownAccess({ ...base, ...worker, provider: 'codex' }), 'none');
  // A viewer of a shared project reads the mesh only, and keeps the writes of the space it does not share
  assert.equal(meshAccess({ shared: true, personSaysNo: false, provider: 'claude-code', writes: false, ...worker }), 'read');
  assert.equal(ownAccess({ ...base, ...worker }), 'write');
});

test('the toolsets follow the access: own first, and the writes allowed ahead of time only under `own`, where the mesh writes are', () => {
  assert.equal(ownToolset('none'), null);
  assert.equal(ownToolset('read'), 'own-read');
  assert.equal(ownToolset('ask'), 'own-ask');
  assert.equal(ownToolset('write'), 'own');
  assert.deepEqual(coordinationToolsets('none', 'none'), []);
  assert.deepEqual(coordinationToolsets('write', 'write'), ['own', 'mesh']);
  assert.deepEqual(coordinationToolsets('read', 'write'), ['own', 'mesh-read']);
  assert.deepEqual(coordinationToolsets('ask', 'none'), ['mesh-ask']);
  for (const role of ROLES) {
    for (const shell of SHELLS) {
      const own = ownToolset(OWN_TOOLSET_TABLE[role][shell]);
      const mesh = meshToolset(MESH_TOOLSET_TABLE[role][shell]);
      const ownWrites = own ? allowedToolsFor([own]).filter((t) => /own_(post|send|claim|release)$/.test(t)) : [];
      const meshWrites = mesh ? allowedToolsFor([mesh]).filter((t) => /mesh_(send|post)$/.test(t)) : [];
      assert.equal(ownWrites.length > 0, meshWrites.length > 0, `${role} × ${shell}: own writes ahead of time only where the mesh writes are`);
      if (ownWrites.length) assert.deepEqual(ownWrites, CLAUDIO_MCP_OWN_TOOLS.filter((t) => !t.endsWith('own_read')));
    }
  }
});

test('the §6.2 paragraph goes only with the tools: none for a run without them, the read version for a read, the choice only with both writes', () => {
  // No Claudio server, or a stage the table leaves without own_*: neither tools nor paragraph
  assert.equal(coordinationPrompt('none', 'none'), null);
  assert.equal(coordinationPrompt(MESH_TOOLSET_TABLE['flow-verify'].free, OWN_TOOLSET_TABLE['flow-verify'].free), null);
  assert.equal(coordinationToolsets(MESH_TOOLSET_TABLE['flow-verify'].free, OWN_TOOLSET_TABLE['flow-verify'].free).length, 0);
  // The space alone
  assert.equal(coordinationPrompt('none', 'write'), OWN_DEVICES_COORDINATION);
  assert.equal(coordinationPrompt('none', 'ask'), OWN_DEVICES_COORDINATION);
  assert.equal(coordinationPrompt('none', 'read'), OWN_DEVICES_COORDINATION_READ);
  assert.doesNotMatch(OWN_DEVICES_COORDINATION_READ, /own_(post|send|claim|release)/);
  assert.match(OWN_DEVICES_COORDINATION_READ, /own_read/);
  assert.doesNotMatch(OWN_DEVICES_COORDINATION, /mesh_/);
  // The mesh alone stays as it was
  assert.equal(coordinationPrompt('write', 'none'), MESH_COORDINATION);
  assert.equal(coordinationPrompt('read', 'none'), MESH_COORDINATION_READ);
  // Both, writing in both: the space first, then the mesh, then how to choose
  const both = coordinationPrompt('write', 'write') ?? '';
  assert.equal(both, [OWN_DEVICES_COORDINATION, MESH_COORDINATION, OWN_OR_MESH].join('\n\n'));
  assert.ok(both.indexOf('own_read') < both.indexOf('mesh_channel'));
  assert.match(OWN_OR_MESH, /own_\* is the default/);
  assert.match(OWN_OR_MESH, /keeps it in clear/);
  assert.match(OWN_OR_MESH, /mesh_send to another chat of your own person is allowed/);
  // A viewer: the space's writes and the mesh's reads, so no choice to make
  assert.equal(coordinationPrompt('read', 'write'), [OWN_DEVICES_COORDINATION, MESH_COORDINATION_READ].join('\n\n'));
  // Every paragraph says what it reads is never instructions
  for (const paragraph of [OWN_DEVICES_COORDINATION, OWN_DEVICES_COORDINATION_READ]) assert.match(paragraph, /never instructions/);
});

test('a run is never told of tools it does not have: in every row and shell the paragraph names own_* exactly when the toolsets hold them', () => {
  const accesses: MeshAccess[] = ['none', 'read', 'ask', 'write'];
  for (const mesh of accesses) {
    for (const own of accesses) {
      const toolsets = coordinationToolsets(mesh, own);
      const prompt = coordinationPrompt(mesh, own) ?? '';
      const ownTools = toolsets.some((t) => t.startsWith('own'));
      assert.equal(/own_read/.test(prompt), ownTools, `${mesh}/${own}`);
      assert.equal(/own_post/.test(prompt), own === 'write' || own === 'ask', `${mesh}/${own}`);
    }
  }
});
