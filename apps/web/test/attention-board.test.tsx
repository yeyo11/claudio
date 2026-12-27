// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
// A task whose work is not in, on its graph node (e2e/specs/orchestration-notices.spec.mjs reads the
// same in a browser): a refused commit is said once, by the attention notice with the hooks' own words,
// not again cut short in the failed box; a task whose turn completed but whose branch was not merged is
// never drawn as done in ok, and its notice names the conflicting paths in the page's language.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Orchestration, OrchestrationTaskState } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import i18n from '../src/i18n';
import { TaskCard } from '../src/components/OrchestrationBoard';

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
  assert.ok(text(html).includes('Requiere atención: los hooks del repositorio rechazaron el commit de Claudio'), 'the headline in the page language');
  assert.match(html, new RegExp(`<code class="mono break[^"]*">${HOOK}</code>`), 'what the hook said is quoted as a literal');
});

test('a completed task left out of the merge is warn, and its notice names the paths', async () => {
  await i18n.changeLanguage('es');
  const right = task({
    name: 'Right',
    attention: { kind: 'merge-conflict', message: 'its branch worktree-right could not be merged into claudio/g: conflicts in conflict.txt', paths: ['conflict.txt'] },
  });
  const html = render(<TaskCard orch={orch([right])} task={right} />);
  assert.ok(html.includes('is-not-merged'), 'the node carries the warn tone');
  assert.ok(!html.includes('badge-ok') && !html.includes('task-box is-ok'), 'no ok badge or box');
  assert.ok(html.includes('badge-warn') && text(html).includes('Sin fusionar'), 'a warn badge with its word');
  assert.ok(text(html).includes('Terminada, pero sin fusionar en la rama del grafo'), 'the box says it completed but is not merged');
  assert.ok(!html.includes('could not be merged'), "the server's English sentence is not glued to the Spanish notice");
  assert.ok(text(html).includes('Conflictos en conflict.txt') && html.includes('<code class="mono break">conflict.txt</code>'), 'the paths, as literals');

  const done = task({ name: 'Left' });
  const ok = render(<TaskCard orch={orch([done])} task={done} />);
  assert.ok(ok.includes('badge-ok') && !ok.includes('is-not-merged'), 'a merged task stays done in ok');
});
