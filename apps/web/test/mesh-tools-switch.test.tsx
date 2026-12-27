// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { OrchestrationTaskSpec } from '@claudio/shared';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { TaskEditor } from '../src/components/TaskEditor';
import { meshToolsApply, meshToolsOfGraph, meshToolsOfTask } from '../src/lib/orchestration-v2';
import i18n from '../src/i18n';

// The workers' coordination tools of a shared project (docs/mesh-coordination.md#workers-and-flow-runs):
// on by default, so the launch form sends only a no, and a task sends its own choice only where it
// differs from the graph's.

const wrap = (children: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>{children}</TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

test.beforeEach(async () => {
  await i18n.changeLanguage('en');
});

const task: OrchestrationTaskSpec = { id: 'api', name: 'API', prompt: 'do it', dependsOn: [] };

test('the graph sends only a no: on is the default, and stays unsaid', () => {
  assert.deepEqual(meshToolsOfGraph(true), {});
  assert.deepEqual(meshToolsOfGraph(false), { meshTools: false });
});

test("a task keeps its own choice only where it differs from the graph's", () => {
  assert.equal(meshToolsOfTask(true, true), undefined);
  assert.equal(meshToolsOfTask(false, true), false);
  assert.equal(meshToolsOfTask(true, false), true);
  assert.equal(meshToolsOfTask(false, false), undefined);
});

test("the task's switch shows only where it applies, and reads the task's choice over the graph's, in both languages", async () => {
  const editor = (extra: Partial<OrchestrationTaskSpec>, meshDefault?: boolean) =>
    wrap(<TaskEditor task={{ ...task, ...extra }} others={[]} onChange={() => {}} onRemove={() => {}} engine="graph" {...(meshDefault === undefined ? {} : { meshDefault })} />);
  assert.doesNotMatch(editor({}), /Coordination tools/, 'a project that is not shared, or a workflow, has none');
  const on = editor({}, true);
  assert.match(on, /Coordination tools/);
  assert.match(on, /role="switch" aria-checked="true"/);
  assert.match(editor({ meshTools: false }, true), /role="switch" aria-checked="false"/);
  assert.match(editor({ meshTools: true }, false), /role="switch" aria-checked="true"/);
  await i18n.changeLanguage('es');
  assert.match(editor({}, true), /Herramientas de coordinación/);
});

// The review found the launch form's own condition untested: the switch test above passes
// `meshDefault` by hand, so removing the condition would have kept it green. This is that condition,
// the one the form calls, row by row
test('the launch form offers the switch only for the graph engine, in a project shared here, whose settings did not say no for every graph', () => {
  const shared = { projectId: 'p1' };
  assert.equal(meshToolsApply('graph', shared, undefined), true);
  assert.equal(meshToolsApply('graph', shared, { meshTools: true }), true);
  assert.equal(meshToolsApply('workflow', shared, undefined), false, 'a workflow runs its tasks inside one session');
  assert.equal(meshToolsApply('graph', null, undefined), false, 'a project that is not shared');
  assert.equal(meshToolsApply('graph', undefined, undefined), false, 'not known yet');
  assert.equal(meshToolsApply('graph', shared, { meshTools: false }), false, "the project's no holds for every graph, so there is nothing to switch");
});
