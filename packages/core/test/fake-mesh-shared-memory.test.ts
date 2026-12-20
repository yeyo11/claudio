import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MESH_RESULT_GUARDS } from '../src/mesh/protocol.ts';

// The fake mesh the browser suite and `scripts/mesh-dev.mjs` run (fixtures/fake-mesh-shared.mjs)
// answers `project.state` in the daemon's shape: a proposed decision carries `withdrawal`, which the
// core's guard requires, and withdrawing one marks it withdrawn. Without it the core refused the
// whole project's state as soon as anyone proposed a decision.

interface Author {
  person: string;
  device: string;
}
interface FakeShared {
  ensureShared(dir: string): string;
  createProject(dir: string, who: { name: string; remote: string | null; person: string; personName: string; device: string; deviceName: string }): { id: string };
  appendOps(dir: string, projectId: string, ops: Array<Record<string, unknown>>, author: Author): { out: Array<{ entry?: string }> };
  readProject(dir: string, projectId: string): unknown;
  projection(p: unknown, dir: string, person: string): { state: { memory: Array<{ id: string; status: string; withdrawal: unknown }> } };
}

const fixture = new URL('./fixtures/fake-mesh-shared.mjs', import.meta.url).href;

test('a proposed decision and a withdrawn one keep the state the core accepts', async () => {
  const fake = (await import(fixture)) as FakeShared;
  const dir = mkdtempSync(join(tmpdir(), 'fake-mesh-shared-'));
  fake.ensureShared(dir);
  try {
    const yeyo: Author = { person: 'a'.repeat(64), device: 'e'.repeat(64) };
    const p = fake.createProject(dir, { name: 'claudio', remote: null, person: yeyo.person, personName: 'Yeyo', device: yeyo.device, deviceName: 'PC-Yeyo' });
    // The owner's rule asks for two approvals, so the owner's own does not bind it
    fake.appendOps(dir, p.id, [{ type: 'project.approval', approvers: 'members', people: [], required: 2 }], yeyo);
    const made = fake.appendOps(dir, p.id, [{ type: 'entry.create', fields: { kind: 'decision', title: 'Use SQLite' } }], yeyo);
    const entry = made.out[0]?.entry;
    assert.ok(entry);
    const proposed = fake.projection(fake.readProject(dir, p.id), dir, yeyo.person).state;
    assert.equal(proposed.memory[0]?.status, 'proposed');
    assert.equal(proposed.memory[0]?.withdrawal, null);
    assert.ok(MESH_RESULT_GUARDS['project.state'](proposed), 'the core takes the state with a proposal in it');

    fake.appendOps(dir, p.id, [{ type: 'entry.withdraw', entry }], yeyo);
    const withdrawn = fake.projection(fake.readProject(dir, p.id), dir, yeyo.person).state;
    assert.equal(withdrawn.memory[0]?.status, 'withdrawn');
    assert.ok(withdrawn.memory[0]?.withdrawal);
    assert.ok(MESH_RESULT_GUARDS['project.state'](withdrawn), 'and with a withdrawn one');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
