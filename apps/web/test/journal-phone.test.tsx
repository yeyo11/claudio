// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { JournalEntry, JournalPage } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { keys } from '../src/api';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { ToastProvider } from '@claudio/ui/components/Toast';
import i18n from '../src/i18n';
import { meshProjectKeys } from '../src/lib/api/mesh-projects';
import { Journal } from '../src/pages/home/memory/Journal';

// Gap 23 of orchestration 6: the phone journal showed the person's monogram alone, where the
// reference (MobileMemoriaDiario) writes "Tú" beside it.

const entry = (id: string, over: Partial<JournalEntry>): JournalEntry => ({
  id,
  projectId: 'p',
  kind: 'note',
  text: `Entry ${id}`,
  itemId: null,
  item: null,
  author: { kind: 'person' },
  approvedBy: null,
  proposalId: null,
  documentPath: null,
  sources: [],
  createdAt: new Date().toISOString(),
  status: 'approved',
  decision: null,
  approvals: [],
  approvalsNeeded: 0,
  mayApprove: false,
  mayWithdraw: false,
  withdrawal: null,
  sharedId: null,
  ...over,
});

test('a phone journal names the person "Tú" beside their mark, and a role by its avatar', async () => {
  await i18n.changeLanguage('es');
  const client = new QueryClient();
  const page: JournalPage = {
    entries: [
      entry('a', { kind: 'closed', text: 'Settings per project', approvedBy: { kind: 'person' } }),
      entry('b', { kind: 'note', text: 'Keep the key short' }),
      entry('c', { kind: 'decision', text: 'One table per stream', author: { kind: 'agent', role: 'architect' } }),
    ],
    total: 3,
    handed: { entries: 3, bytes: 100, lessons: 0, lessonBytes: 0 },
    nextBefore: null,
  };
  client.setQueryData(keys.journalPage('p', { limit: 30 }), page);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <ConfirmProvider>
            <Journal projectId="p" phone />
          </ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const lines = [...html.matchAll(/<div class="journal-card-by">(.*?)<\/div>/g)].map((m) => (m[1] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  // The closed item and the note are the person's, named "Tú"; "written by you" would say it twice.
  // The architect's decision (a decision card, decision 9.1 C) says who wrote it where a note does
  assert.deepEqual([...lines].sort(), ['AR Arquitecto', 'T Tú', 'T Tú · aprobaste el paso a Hecho']);
});

test('another member is named as themselves, never as the person here, and a shared entry has no Delete', async () => {
  await i18n.changeLanguage('en');
  const ana = 'a'.repeat(64);
  const client = new QueryClient();
  const page: JournalPage = {
    entries: [
      entry('n', { text: 'From Ana', author: { kind: 'person', person: ana }, sharedId: 's1' }),
      entry('c', { kind: 'closed', text: 'Closed by Ana', approvedBy: { kind: 'person', person: ana } }),
      entry('d', { kind: 'decision', text: 'Hers too', author: { kind: 'person', person: ana }, sharedId: 's2' }),
    ],
    total: 3,
    handed: { entries: 3, bytes: 10, lessons: 0, lessonBytes: 0 },
    nextBefore: null,
  };
  client.setQueryData(keys.journalPage('p', { limit: 30 }), page);
  client.setQueryData(meshProjectKeys.sharedProjects, [{ members: [{ person: ana, name: 'Ana' }] }]);
  const draw = (phone: boolean) =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ToastProvider>
            <ConfirmProvider>
              <Journal projectId="p" phone={phone} />
            </ConfirmProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  for (const html of [draw(false), draw(true)]) {
    assert.ok(html.includes('Ana'), html);
    assert.ok(!html.includes('written by you') && !html.includes('>You<'), html);
    assert.ok(!html.includes('You<') && !html.includes('you approved'), html);
  }
  // Only the closed item is this device's own: the two shared entries offer no Delete
  assert.equal(draw(false).split('journal-delete').length - 1, 1);
});
