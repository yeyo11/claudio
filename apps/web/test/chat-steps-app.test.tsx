// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
process.env.TZ = 'Europe/Madrid';

import assert from 'node:assert/strict';
import * as React from 'react';
import test from 'node:test';
import type { ContentBlock, TranscriptEntry } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { stepRows } from '@claudio/chat-ui/lib/turn-steps';
import { transcriptRows } from '@claudio/chat-ui/lib/chat-steps';
import { DEFAULT_CHAT_VIEW, chatView, resetChatView, setChatView } from '@claudio/chat-ui/lib/chat-view';
import i18n from '../src/i18n';
import { TurnCommands } from '../src/components/observe/Activity';
import { waitingToolUses } from '../src/pages/chat/waiting';
import { matchSettings, searchableSettings, translator } from '../src/pages/config/search/match';
import { SETTINGS_INDEX } from '../src/pages/config/settingsIndex';

// T6 of docs/plans/chat-3d-steps.md: the Appearance row, its search entry, the Activity tab's
// "This turn's commands" and the permission wait handed to the transcript.

// tsx compiles the packages' files with the classic runtime, and they do not import React
(globalThis as { React?: typeof React }).React = React;

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function render(children: ReactNode) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>{children}</TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const entry = (role: 'user' | 'assistant', blocks: ContentBlock[], uuid: string, minute: number): TranscriptEntry => ({
  uuid,
  role,
  timestamp: `2026-12-22T10:0${minute}:00.000Z`,
  model: null,
  isSidechain: false,
  parentToolUseId: null,
  blocks,
});

const call = (id: string, name: string, input: unknown, minute: number): TranscriptEntry => entry('assistant', [{ type: 'tool_use', id, name, input }], `u-${id}`, minute);
const result = (id: string, content: string, isError: boolean, minute: number): TranscriptEntry =>
  entry('user', [{ type: 'tool_result', toolUseId: id, content, isError }], `r-${id}`, minute);

const LONG = 'pnpm --filter @claudio/web exec tsx --test test/chat-steps-app.test.tsx --test-name-pattern "a very long name that must wrap and never be cut"';

test('the view setting switches live and reset brings Steps back', async () => {
  resetChatView();
  assert.equal(DEFAULT_CHAT_VIEW, 'steps');
  assert.equal(chatView(), 'steps');
  setChatView('list');
  assert.equal(chatView(), 'list');
  resetChatView();
  assert.equal(chatView(), 'steps');
  // Both choices have words, with the hint that says what each does
  for (const lang of ['en', 'es'] as const) {
    await i18n.changeLanguage(lang);
    for (const key of ['shell:appearance.chatView', 'shell:appearance.chatViewHint', 'shell:appearance.chatViewOptions.steps', 'shell:appearance.chatViewOptions.list'] as const) assert.ok(i18n.t(key).length > 0, `${lang} ${key}`);
  }
  await i18n.changeLanguage('en');
});

test('the settings search finds the row in English and in Spanish', async () => {
  assert.ok(SETTINGS_INDEX.some((item) => item.id === 'appearance.chatView'));
  const find = async (language: 'en' | 'es', query: string) => {
    await i18n.changeLanguage(language);
    return matchSettings(searchableSettings(translator(i18n.t)), query).map((item) => item.entry.id);
  };
  assert.equal((await find('en', "agent's work"))[0], 'appearance.chatView');
  assert.ok((await find('en', 'timeline')).includes('appearance.chatView'));
  assert.equal((await find('es', 'trabajo del agente'))[0], 'appearance.chatView');
  assert.ok((await find('es', 'pasos')).includes('appearance.chatView'));
});

test('the Spanish copy of the row is the glossary words', async () => {
  await i18n.changeLanguage('es');
  assert.equal(i18n.t('shell:appearance.chatView'), 'Trabajo del agente');
  assert.equal(i18n.t('shell:appearance.chatViewOptions.steps'), 'Pasos');
  assert.equal(i18n.t('shell:appearance.chatViewOptions.list'), 'Lista');
  await i18n.changeLanguage('en');
});

test("the Activity tab lists this turn's calls, exact and in mono, under their steps' titles", async () => {
  await i18n.changeLanguage('en');
  const entries = [
    entry('user', [{ type: 'text', text: 'check it' }], 'u0', 0),
    call('c1', 'Read', { file_path: '/repo/CHANGELOG.md' }, 1),
    result('c1', 'ok', false, 1),
    call('c2', 'Bash', { command: LONG }, 2),
    result('c2', 'boom', true, 2),
  ];
  const html = render(<TurnCommands entries={entries} working={false} />);
  // The command is whole, in a mono span, and the outcome says what happened in a word
  assert.ok(html.includes(`<span class="mono small break obs-turn-literal">${LONG.replace(/"/g, '&quot;')}</span>`), 'the command is uncut and in mono');
  assert.match(html, /\/repo\/CHANGELOG\.md/);
  assert.match(text(html), /Done/);
  assert.match(text(html), /Failed/);
  // Each call sits under a title of its step
  assert.equal([...html.matchAll(/<h3 class="obs-turn-title/g)].length, 2);
  assert.match(text(html), /Read/);
});

test('with no call in the turn the section says so', async () => {
  await i18n.changeLanguage('en');
  const html = render(<TurnCommands entries={[entry('user', [{ type: 'text', text: 'hi' }], 'u0', 0)]} working={false} />);
  assert.match(text(html), /No tool has run in this turn yet/);
});

test('a pending permission puts the live step in the waiting state', () => {
  const entries = [entry('user', [{ type: 'text', text: 'go' }], 'u0', 0), call('c9', 'Bash', { command: 'rm -rf build' }, 1)];
  const rows = transcriptRows(entries);
  const state = (waiting: ReadonlySet<string>) => {
    const model = stepRows(rows, { working: true, waiting });
    return model.rows.flatMap((row) => (row.kind === 'turn-step' ? [row.state] : []));
  };
  assert.deepEqual(state(waitingToolUses(undefined)), ['live']);
  assert.deepEqual(state(waitingToolUses([{ toolUseId: 'c9' }])), ['waiting']);
  assert.deepEqual(state(waitingToolUses([{ toolUseId: 'other' }])), ['live']);
});
