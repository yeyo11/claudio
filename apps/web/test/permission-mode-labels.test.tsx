// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { Overview, Project } from '@claudio/shared';
import { TooltipProvider } from '@claudio/ui/components/controls';
import { keys } from '../src/api';
import i18n from '../src/i18n';
import QuickStart from '../src/pages/dashboard/widgets/QuickStart';

// The chat package is compiled with the classic runtime here, so what it renders needs `React` in scope
(globalThis as { React?: typeof React }).React = React;

// A permission mode is picked and read by its name ("Accept edits"), never by the id the CLI takes

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

function quickStart(): string {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queries.setQueryData(keys.overview, { system: { defaultPermissionMode: 'acceptEdits', models: [] } } as unknown as Overview);
  const project = { id: 'p1', name: 'wrapper', path: '/work/wrapper', exists: true } as unknown as Project;
  const router = createMemoryRouter([{ path: '/', element: <QuickStart project={project} title="Quick start" id="w1" size="full" /> }]);
  return renderToStaticMarkup(
    <QueryClientProvider client={queries}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

test("the quick start's status line names the default permission mode in the person's words", async () => {
  for (const [language, name] of [
    ['en', 'Accept edits'],
    ['es', 'Aceptar ediciones'],
  ] as const) {
    await i18n.changeLanguage(language);
    const html = quickStart();
    assert.ok(html.includes(name), `${language}: ${html}`);
    assert.doesNotMatch(html, /acceptEdits/, language);
  }
  await i18n.changeLanguage('en');
});

// A picker's options are drawn only in a browser, once it opens, so what they are made of is read here
test('every picker of permission modes labels them by name', () => {
  const unnamed = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx'))
    .flatMap((file) =>
      readFileSync(join(SRC, file), 'utf8')
        .split('\n')
        .filter((line) => /PERMISSION_MODES\.map\(/.test(line) && !/label: modeLabel\(/.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
  assert.deepEqual(unnamed, []);
});

test('the option that follows the default says that mode by name', () => {
  for (const file of ['pages/dashboard/widgets/QuickStart.tsx', 'pages/tasks/item/WorkOn.tsx']) {
    const source = readFileSync(join(SRC, file), 'utf8');
    assert.match(source, /permissionModeDefault', \{ mode: modeLabel\(/, file);
  }
});

test("a schedule's warning about the mode that asks calls it what its picker calls it", async () => {
  for (const language of ['en', 'es'] as const) {
    await i18n.changeLanguage(language);
    assert.ok(i18n.t('schedules:form.manualWarning').includes(i18n.t('chat:permissionModes.manual')), language);
  }
  await i18n.changeLanguage('en');
});
