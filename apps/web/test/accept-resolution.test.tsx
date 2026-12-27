// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Orchestration, OrchestrationIntegration } from '@claudio/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n, { setLanguage } from '../src/i18n';
import { DroppedResolutions, resolutionConfirm } from '../src/components/DroppedResolutions';

// Accepting the integrator's resolution of a task (docs/orchestrations.md): the row on each task a
// resolution left out, its button and the confirmation that says what is accepted, in both languages.

beforeEach(() => setLanguage('en'));

const MERGE = '3f9a1c27'.padEnd(40, 'b');

const integration = (over: Partial<OrchestrationIntegration> = {}): OrchestrationIntegration => ({
  branch: 'claudio/split-1234',
  worktree: '/work/split-integration',
  status: 'conflicted',
  merged: ['left'],
  conflicts: [{ taskId: 'right', paths: ['same.txt'] }],
  commit: MERGE,
  error: 'not merged: right',
  integratorRunId: null,
  droppedByResolution: [{ taskId: 'right', merge: MERGE }],
  ...over,
});

const orch = (over: Partial<OrchestrationIntegration> = {}): Orchestration =>
  ({
    id: 'o1',
    status: 'failed',
    tasks: [
      { id: 'left', name: 'Left side', status: 'completed', branch: 'worktree-left' },
      { id: 'right', name: 'Right side', status: 'completed', branch: 'worktree-right' },
    ],
    integration: integration(over),
  }) as unknown as Orchestration;

const render = (o: Orchestration, idle = true) => renderToStaticMarkup(<DroppedResolutions orch={o} idle={idle} pending={false} onAccept={() => undefined} />);

test('a task a resolution left out says so, names the merge in mono and offers Accept resolution, never as the gradient action', () => {
  const html = render(orch());
  assert.match(html, /The resolution of <span class="mono">3f9a1c27<\/span> kept none of the changes of Right side/);
  assert.match(html, /<button[^>]*class="btn btn-small"[^>]*>.*Accept resolution<\/button>/);
  assert.ok(!html.includes('btn-primary'), 'the zone keeps its one gradient action');
  assert.ok(!html.includes('Left side'), 'only the task left out has the row');
});

test('while the integration runs or the graph is held the button is off', () => {
  assert.match(render(orch(), false), /<button[^>]*disabled/);
});

test('nothing to accept and nothing accepted: no block at all', () => {
  assert.equal(render(orch({ droppedByResolution: undefined, status: 'merged' })), '');
});

test('an accepted resolution says who accepted it and when, with no button', () => {
  const html = render(orch({ status: 'merged', droppedByResolution: undefined, acceptedResolutions: [{ taskId: 'right', merge: MERGE, by: 'local', at: '2026-12-27T20:00:00Z' }] }));
  assert.match(html, /Resolution of Right side accepted by local/);
  assert.ok(!html.includes('<button'));
});

test('the confirmation names the task, the merge and the branch, and what accepting does', () => {
  const words = resolutionConfirm(i18n.getFixedT(null, 'config'), { task: 'Right side', merge: MERGE, branch: 'claudio/split-1234' });
  assert.equal(words.title, 'Accept the resolution of Right side?');
  assert.match(String(words.body), /merge 3f9a1c27 keeping none of the changes Right side made/);
  assert.match(String(words.body), /not in claudio\/split-1234/);
  assert.match(String(words.body), /A later merge of the task is judged again/);
  assert.equal(words.confirmLabel, 'Accept resolution');
  assert.notEqual(words.danger, true);
});

test('the Spanish copy uses the infinitive button and the glossary word for merge', () => {
  setLanguage('es');
  const html = render(orch());
  assert.match(html, />Aceptar resolución<\/button>/);
  const words = resolutionConfirm(i18n.getFixedT(null, 'config'), { task: 'Lado derecho', merge: MERGE, branch: 'claudio/split-1234' });
  assert.equal(words.title, '¿Aceptar la resolución de Lado derecho?');
  assert.match(String(words.body), /fusión 3f9a1c27/);
});

test('the integration card mounts the block and calls the route through the client', () => {
  const page = readFileSync(fileURLToPath(new URL('../src/pages/OrchestrationDetail.tsx', import.meta.url)), 'utf8');
  assert.match(page, /<DroppedResolutions\b/);
  assert.ok(page.includes('api.acceptOrchestrationResolution('));
  const client = readFileSync(fileURLToPath(new URL('../src/api.ts', import.meta.url)), 'utf8');
  assert.ok(client.includes('/accept-resolution`'));
});

test('the block adds no stylesheet of its own: its colours come from the shared classes, so both themes hold', () => {
  const block = readFileSync(fileURLToPath(new URL('../src/components/DroppedResolutions.tsx', import.meta.url)), 'utf8');
  assert.ok(!/style=\{\{/.test(block), 'no inline style');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(/i.test(block), 'no colour by hand');
  assert.ok(!/\.css['"]/.test(block), 'no stylesheet of its own');
});
