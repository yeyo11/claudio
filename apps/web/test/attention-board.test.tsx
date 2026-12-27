// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
// A task whose work is not in, on its graph node (e2e/specs/orchestration-notices.spec.mjs reads the
// same in a browser): a refused commit is said once, by the attention notice with the hooks' own words,
// not again cut short in the failed box; a task whose turn completed but whose branch was not merged is
// drawn as failing the graph, never as done: its node, its stage's count and bar. The page's top notice
// lists the tasks left out in the page's words, not the server's English, and the verification card
// does not repeat in English that the branch had no change.
import assert from 'node:assert/strict';
import test from 'node:test';
import { unchangedNote, type Orchestration, type OrchestrationTaskState } from '@claudio/shared';
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import i18n from '../src/i18n';
import { StageHead, TaskCard } from '../src/components/OrchestrationBoard';
import { FailedByChecksNotice, withoutUnchangedNote } from '../src/components/VerificationCard';
import { orchestrationProgress, stageState } from '../src/lib/orchestration-steps';

const HOOK = 'lint: hooked.txt ends a line with a space';

const task = (over: Partial<OrchestrationTaskState>): OrchestrationTaskState =>
  ({ id: 't', name: 'Hooked', prompt: 'p', dependsOn: [], status: 'completed', startedAt: null, endedAt: null, costUsd: 0, attempts: 1, ...over }) as OrchestrationTaskState;
const orch = (tasks: OrchestrationTaskState[]): Orchestration => ({ id: 'o', name: 'g', status: 'failed', engine: 'graph', tasks, maxAttempts: 1, worktree: true }) as unknown as Orchestration;

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>
          <ToastProvider>
            <ConfirmProvider>{node}</ConfirmProvider>
          </ToastProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

test("a refused commit is said once, whole, with the hooks' words as a literal", async () => {
  await i18n.changeLanguage('es');
  const hooked = task({
    status: 'failed',
    error: `the repository's hooks refused the commit of the work this task left uncommitted, which is still uncommitted in /w/t: ${HOOK}`,
    attention: { kind: 'commit-refused', message: HOOK },
  });
  const html = render(<TaskCard orch={orch([hooked])} task={hooked} />);
  assert.equal(count(html, HOOK), 1, 'the hook output appears once');
  assert.ok(!html.includes('task-box-detail'), 'the failed box does not repeat the server sentence, cut short');
  assert.ok(text(html).includes('Los hooks del repositorio rechazaron el commit de Claudio'), 'the reason in the page language');
  assert.ok(!html.includes('class="alert '), 'said in the failed box, not again in a notice of another tone');
  assert.match(html, new RegExp(`<code class="mono break[^"]*">${HOOK}</code>`), 'what the hook said is quoted as a literal');
});

// H3 of the 2026-12-27 review: work git could not commit (a lock, an unfinished merge) is never said as the hooks'
test('work git could not commit is said as such, never as a refusal of the hooks', async () => {
  await i18n.changeLanguage('es');
  const lock = "fatal: Unable to create '/w/.git/worktrees/t/index.lock': File exists.";
  const locked = task({ status: 'failed', error: `Claudio could not commit the work this task left uncommitted, which is still uncommitted in /w/t: ${lock}`, attention: { kind: 'uncommitted', message: lock } });
  const html = render(<TaskCard orch={orch([locked])} task={locked} />);
  assert.ok(text(html).includes('Claudio no pudo hacer commit de trabajo de su worktree'), 'the reason in the page language');
  assert.ok(!text(html).includes('hooks'), 'not the hooks');
  assert.ok(!text(html).includes('fusionado'), 'nor a merge conflict');
});

test('a completed task left out of the merge fails the graph on its node, and its notice names the paths', async () => {
  await i18n.changeLanguage('es');
  const right = task({
    name: 'Right',
    attention: { kind: 'merge-conflict', message: 'its branch worktree-right could not be merged into claudio/g: conflicts in conflict.txt', paths: ['conflict.txt'] },
  });
  const html = render(<TaskCard orch={orch([right])} task={right} />);
  assert.ok(html.includes('is-not-merged'), 'the node carries the tone of a failure');
  assert.ok(!html.includes('badge-ok') && !html.includes('task-box is-ok'), 'no ok badge or box');
  assert.ok(html.includes('badge-bad') && text(html).includes('Sin fusionar'), 'a bad badge with its word');
  assert.ok(html.includes('task-box is-bad') && !html.includes('class="alert '), 'said once, in the bad box: no notice of another tone');
  assert.ok(text(html).includes('Su rama no se ha fusionado, así que el grafo no está completo'), 'the box says why');
  assert.ok(text(html).includes('Conflicto en conflict.txt'), 'one path, in the singular');
  assert.ok(!html.includes('could not be merged'), "the server's English sentence is not glued to the Spanish notice");
  assert.ok(html.includes('<code class="mono break">conflict.txt</code>'), 'the paths, as literals');

  const done = task({ name: 'Left' });
  const ok = render(<TaskCard orch={orch([done])} task={done} />);
  assert.ok(ok.includes('badge-ok') && !ok.includes('is-not-merged'), 'a merged task stays done in ok');
});

const left = task({ id: 'right', name: 'Right', attention: { kind: 'merge-conflict', message: 'its branch worktree-right could not be merged into claudio/g: conflicts in conflict.txt', paths: ['conflict.txt'] } });
const merged = task({ id: 'left', name: 'Left' });

test("a stage counts a task left out of the merge as failed, not done", async () => {
  await i18n.changeLanguage('en');
  assert.deepEqual(orchestrationProgress([merged, left]), { done: 1, failed: 1 });
  const html = render(<StageHead title="Stage 1" tasks={[merged, left]} />);
  assert.ok(text(html).includes('1/2'), `the count says one of two (${text(html)})`);
  assert.equal(stageState([merged, left], 'failed'), 'failed', 'and its step is failed, not done');
  assert.equal(stageState([merged], 'completed'), 'done');
});

test("the top notice lists the tasks left out in the page's words", async () => {
  await i18n.changeLanguage('es');
  const failed = {
    ...orch([merged, left]),
    error: 'The integration could not merge every task into claudio/g: not merged: right (conflicts in conflict.txt)',
    integration: { status: 'conflicted', branch: 'claudio/g', error: 'not merged: right (conflicts in conflict.txt)', conflicts: [], merged: ['left'] },
  } as unknown as Orchestration;
  const html = render(<FailedByChecksNotice orch={failed} />);
  assert.ok(text(html).includes('La integración ha hecho fallar este grafo'), 'the title');
  assert.ok(text(html).includes('right : conflictos en conflict.txt') || text(html).includes('right: conflictos en conflict.txt'), `the task and its paths in Spanish (${text(html)})`);
  assert.ok(!html.includes('could not merge') && !html.includes('not merged'), "no English sentence of the server's");
  assert.ok(html.includes('<code class="mono break">right</code>') && html.includes('<code class="mono break">conflict.txt</code>'), 'the id and the paths as literals');
});

test("the verification card does not repeat in English that the branch had no change", () => {
  // L5 of the web-and-tests review: the sentence comes from the shared code the server writes it with,
  // so a reword of it cannot bring the English back under the Spanish notice with every test green
  const report = `${unchangedNote('claudio/g', '412bba04cafe0000')}\n\nAll 1 checks passed.`;
  assert.equal(withoutUnchangedNote(report, true), 'All 1 checks passed.');
  assert.equal(withoutUnchangedNote(report, false), report, 'kept whole when the branch changed');
  assert.equal(withoutUnchangedNote('All 1 checks passed.', true), 'All 1 checks passed.');
  assert.equal(withoutUnchangedNote(null, true), '');
  const server = readFileSync(new URL('../../../packages/core/src/orchestrator.ts', import.meta.url), 'utf8');
  assert.ok(server.includes('unchangedNote(') && !server.includes("has no change from the graph's base commit"), 'the server writes the note with the shared function, not a copy of its words');
});
