// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { monogramLetters } from '@claudio/ui/components/icons';
import i18n from '../src/i18n';
import { PhoneAssistantRow, PhoneHead, PhoneViewHead, phoneViewMore, ProjectHead } from '../src/pages/home/ProjectHead';
import { projectViews } from '../src/pages/dashboard/views';
import { meKeys } from '../src/lib/api/me';
import { sharingKeys } from '../src/lib/api/sharing';
import { WorktreesWidget } from '../src/pages/dashboard/widgets/project';

// Gap 8 of orchestration 6: once a project had a team, nothing on its page led to its assistant.
// The header carries it, a ghost before "New chat here" and "New task" (decision 3 of the design
// review), on every tab but the two that are forms of their own, Ajustes and Recursos.

const project: Project = { id: 'p 1', name: 'shop', path: '/tmp/shop', worktrees: [], repo: null, removedWorktrees: 0, insideWorktreeOf: null, exists: true, chatCount: 3, lastActivity: null, key: 'SHOP', modules: ['board', 'team'] };

const wrap = (children: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  );

test.beforeEach(async () => {
  await i18n.changeLanguage('es');
});

test("every tab's header leads to the project's assistant, beside the ways to start work", () => {
  const html = wrap(<ProjectHead project={project} primaryTask={false} />);
  const actions = [...html.matchAll(/<a [^>]*class="(btn[^"]*)"[^>]*>(?:<svg.*?<\/svg>)?([^<]+)<\/a>/g)].map((m) => `${m[2]}|${m[1]}`);
  assert.deepEqual(actions, ['Asistente|btn btn-quiet project-head-assistant', 'Nuevo chat aquí|btn', 'Nueva tarea|btn']);
  assert.match(html, /href="\/projects\/p%201\/assistant"/);
  assert.match(html, /aria-label="Asistente de shop"/);
  // The gradient stays on New task on Summary: the assistant never takes the primary
  assert.match(wrap(<ProjectHead project={project} primaryTask />), /class="btn btn-primary"[^>]*>(?:<svg.*?<\/svg>)?Nueva tarea/);
});

test('a tab that is a form of its own leaves the header without actions', () => {
  const html = wrap(<ProjectHead project={project} primaryTask={false} actions={false} />);
  assert.doesNotMatch(html, /page-actions/);
  assert.match(html, /<h1>shop<\/h1>/);
});

test("a phone's project header is the page's own: back, monogram, name, key and path, and a sheet", () => {
  const html = wrap(<PhoneHead project={project} />);
  assert.match(html, /class="phone-head project-phone-head"/);
  assert.match(html, /aria-label="Volver a proyectos"/);
  assert.match(html, /class="phone-head-lead"><span class="monogram"[^>]*>SH</);
  assert.match(html, /SHOP · \/tmp\/shop/);
  assert.match(html, /phone-head-more/);
  // The assistant has its own row under the header, not a second way in the header
  assert.doesNotMatch(html, /project-head-assistant/);
});

test("a phone's assistant row leads to the assistant and says what it does while nothing waits", () => {
  const html = wrap(<PhoneAssistantRow project={project} />);
  assert.match(html, /<a [^>]*href="\/projects\/p%201\/assistant"[^>]*class="card project-assistant-row"|class="card project-assistant-row"[^>]*href="\/projects\/p%201\/assistant"/);
  assert.match(html, /Asistente del proyecto/);
  assert.match(html, /Lee el proyecto y te propone equipo, recursos y tareas/);
});

test("every tab's phone screen leads to the assistant from its sheet, the forms included", () => {
  // On a phone each tab is a screen of its own without the assistant row, so its "⋯" is the way there
  const t = i18n.getFixedT('es', 'projects');
  for (const view of projectViews(project.modules)) {
    const paths: string[] = [];
    const entries = phoneViewMore(project, view, t, (path) => paths.push(path));
    const first = entries[0];
    assert.ok(first && !('separator' in first) && !('items' in first), view);
    assert.equal(first.label, 'Asistente', view);
    first.onSelect?.();
    assert.deepEqual(paths, ['/projects/p%201/assistant'], view);
  }
  assert.deepEqual(
    phoneViewMore(project, 'settings', t, () => undefined).map((entry) => entry.id),
    ['assistant'],
  );
  assert.match(wrap(<PhoneViewHead project={project} view="documents" />), /phone-head-more/);
});

test('a one-word project gets a two-letter monogram, as the references draw it; a person keeps one', () => {
  // "nodo" showed "N" where the references have "NO"
  assert.equal(monogramLetters('nodo', true), 'NO');
  assert.equal(monogramLetters('claude-wrapper', true), 'CW');
  assert.equal(monogramLetters('x', true), 'X');
  assert.equal(monogramLetters('yeyo'), 'Y');
  assert.match(wrap(<ProjectHead project={{ ...project, name: 'nodo' }} primaryTask={false} />), /class="monogram"[^>]*>NO</);
});

test("the worktrees widget counts and lists the linked worktrees, never the main checkout the list now starts with", () => {
  const checkout = (path: string, branch: string, main: boolean) => ({ path, cwd: path, name: main ? null : branch, branch, main, detached: false, locked: null, chatCount: 0, lastActivity: null, createdBy: null });
  const repo = { commonDir: '/tmp/shop/.git', mainCheckout: '/tmp/shop', subdir: '', remote: null, bare: false };
  const mainOnly: Project = { ...project, repo, worktrees: [checkout('/tmp/shop', 'main', true)] };
  assert.match(wrap(<WorktreesWidget project={mainOnly} size="s" title="Worktrees" id="w" />), /No hay worktrees\./);
  const withOne: Project = { ...mainOnly, worktrees: [...mainOnly.worktrees, checkout('/tmp/shop/.claude/worktrees/fix', 'worktree-fix', false)] };
  const html = wrap(<WorktreesWidget project={withOne} size="s" title="Worktrees" id="w" />);
  assert.match(html, /worktree-fix/);
  assert.equal(/>main</.test(html), false);
  assert.match(html, /class="small muted tnum">1</);
});

test("the header counts the linked worktrees: the main checkout heading the list is the project itself", () => {
  const checkout = { path: '/tmp/shop', cwd: '/tmp/shop', name: null, branch: 'main', main: true, detached: false, locked: null, chatCount: 0, lastActivity: null, createdBy: null };
  const repo = { commonDir: '/tmp/shop/.git', mainCheckout: '/tmp/shop', subdir: '', remote: null, bare: false };
  assert.match(wrap(<ProjectHead project={{ ...project, repo, worktrees: [checkout] }} primaryTask={false} />), /0 worktrees/);
});

test('a shared project the person only reads offers no New task in its head, desktop or phone', () => {
  const client = new QueryClient();
  client.setQueryData(meKeys.status, { availability: 'running', identity: { state: 'enrolled', person: 'a'.repeat(64) } });
  client.setQueryData(sharingKeys.list, [{ projectId: project.id, role: 'viewer', members: [] }]);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ProjectHead project={project} primaryTask />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  assert.doesNotMatch(html, /Nueva tarea/);
  assert.match(html, /Nuevo chat aquí/);
  assert.ok(!phoneViewMore(project, 'board' as never, i18n.getFixedT('es', 'projects'), () => undefined, false).some((entry) => entry.id === 'task'));
});
