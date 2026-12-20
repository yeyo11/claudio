// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
// Where a graph's task ran, on its board (docs/mesh-placement.md; decisions 5.2 A, 5.3 B and 5.5 A of
// docs/design-system/mesh-previews/decisions.md): a task that stayed here shows nothing new; one that
// left carries its device's mark and a "Why" fold with the candidates; one whose device went off is the
// interrupted row, saying so, with "Retry here". The e2e suite cannot place a task without a second
// core, so these states are rendered here.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Orchestration, OrchestrationTaskPlacement, OrchestrationTaskState } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import i18n from '../src/i18n';
import { TaskRow } from '../src/components/OrchestrationBoard';
import { decisionsOn } from '../src/lib/orchestration-board';
import { PlacedFromLine } from '../src/components/Placement';

const RATI = 'c'.repeat(64);

const placement = (over: Partial<OrchestrationTaskPlacement>): OrchestrationTaskPlacement => ({
  placementId: 'p1',
  device: RATI,
  deviceName: 'PC-Rati',
  pinned: false,
  reason: 'PC-Rati had 8 free cores',
  state: 'running',
  baseCommit: 'abc',
  remoteOrchestrationId: 'o2',
  remoteChatId: 'c2',
  remoteStatus: 'running',
  resultCommit: null,
  lastSeenAt: null,
  failures: 0,
  candidates: [
    { device: RATI, name: 'PC-Rati', self: false, chosen: true, code: null, score: 0.8, reason: 'chosen' },
    { device: 'a'.repeat(64), name: 'PC-Yeyo', self: true, chosen: false, code: 'outscored', score: 0.3, reason: 'less room' },
    { device: 'b'.repeat(64), name: 'Servidor-casa', self: false, chosen: false, code: 'no-clone', score: null, reason: 'no clone' },
  ],
  ...over,
});

const task = (over: Partial<OrchestrationTaskState>): OrchestrationTaskState =>
  ({ id: 't', name: 'Copy: chats and Home', prompt: 'p', dependsOn: [], status: 'running', startedAt: null, endedAt: null, costUsd: 0, attempts: 1, ...over }) as OrchestrationTaskState;

const orch = (tasks: OrchestrationTaskState[]): Orchestration => ({ id: 'o', name: 'g', status: 'running', engine: 'graph', tasks, maxAttempts: 2 }) as unknown as Orchestration;

function render(node: React.ReactNode): string {
  const client = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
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

test('a task that stayed here shows no device, one that left shows its mark and why', async () => {
  await i18n.changeLanguage('es');
  const here = task({});
  assert.ok(!render(<TaskRow orch={orch([here])} task={here} />).includes('placement-mark'), 'nothing new on a task that runs here');
  const returned = task({ placement: placement({ state: 'returned' }) });
  assert.ok(!render(<TaskRow orch={orch([returned])} task={returned} />).includes('placement-mark'), 'nor on one that came back');

  const away = task({ placement: placement({}) });
  const html = render(<TaskRow orch={orch([away])} task={away} />);
  assert.ok(html.includes('placement-mark'), 'the mark of the device it left for');
  assert.ok(text(html).includes('Por qué PC-Rati'), 'the why fold names the device');
});

test('a task whose device went off is interrupted, says so, and offers to retry it here', async () => {
  await i18n.changeLanguage('es');
  const lost = task({ status: 'interrupted', error: 'PC-Rati went off mid-task; retry it to run it here', placement: placement({ state: 'lost' }) });
  const html = text(render(<TaskRow orch={orch([lost])} task={lost} />));
  assert.ok(html.includes('PC-Rati se apagó a mitad de la tarea.'), html);
  assert.ok(html.includes('Reintentar aquí'));
  assert.ok(!html.includes('went off mid-task'), 'the core\'s own line is not repeated under the notice');
});

test('a hand-over a restart cut does not say the device went off', async () => {
  await i18n.changeLanguage('es');
  const cut = task({ status: 'interrupted', placement: placement({ state: 'lost', remoteOrchestrationId: null }) });
  const html = text(render(<TaskRow orch={orch([cut])} task={cut} />));
  assert.ok(html.includes('un reinicio cortó el traspaso a PC-Rati.'), html);
  assert.ok(!html.includes('se apagó'));
});

test('a task running on another device is offered no hint: it has no chat here to take one', () => {
  const away = task({ placement: placement({}) });
  assert.equal(decisionsOn(orch([away]), away).hint, false);
  const here = task({});
  assert.equal(decisionsOn(orch([here]), here).hint, true);
});

test('a graph another device placed here says where it came from', async () => {
  await i18n.changeLanguage('es');
  assert.ok(text(render(<PlacedFromLine device={'a'.repeat(64)} name="PC-Yeyo" />)).includes('desde PC-Yeyo'));
});
