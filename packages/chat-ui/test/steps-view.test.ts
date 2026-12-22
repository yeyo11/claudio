// The List view's step is pinned to the markup it had before the steps view, in this time zone
process.env.TZ = 'Europe/Madrid';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import i18next from 'i18next';
import * as React from 'react';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import type { ContentBlock, TranscriptEntry } from '@claudio/shared';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { storeLanguage } from '@claudio/ui/i18n/language';
import { transcriptRows } from '../src/lib/chat-steps';
import type { Branch } from '../src/lib/chat-branches';
import { OUTCOME_KEYS, STEP_KINDS, STEP_NOUNS, STEP_TITLE_KEYS, stepRows, visibleRows, type StepRow, type StepsModel, type StepsContext } from '../src/lib/turn-steps';
import { StepEntry, StepView } from '../src/components/Transcript';
import { firstHidden, joinedRows, openForFocus, openTurns, outcomeWords, foldFactsWords, shownRows, stepDomId, stepFacts, stepTitleWords, stepWords, titleVariant, TurnFold } from '../src/components/StepsView';
import { branchPiece } from '../src/components/LiveBranches';

// The steps view of docs/plans/chat-3d-steps.md §2 and §8.2 (T5)

// tsx compiles the packages' files with the classic runtime, and they do not import React
(globalThis as { React?: typeof React }).React = React;

const locale = (lang: string, file: string) => JSON.parse(readFileSync(new URL(file.replace('LANG', lang), import.meta.url), 'utf8')) as Record<string, unknown>;
const CHAT = '../src/locales/LANG/chat.json';
const PRIMITIVES = '../../ui/src/locales/LANG/primitives.json';

await i18next.use(initReactI18next).init({
  lng: 'en',
  resources: { en: { chat: locale('en', CHAT), primitives: locale('en', PRIMITIVES) }, es: { chat: locale('es', CHAT), primitives: locale('es', PRIMITIVES) } },
  ns: ['chat', 'primitives'],
  defaultNS: 'chat',
  interpolation: { escapeValue: false },
});

async function language(lang: 'en' | 'es') {
  storeLanguage(lang);
  await i18next.changeLanguage(lang);
}

const t = i18next.getFixedT(null, 'chat');

/** The markup of a node, without what only its providers add: React's image preload hints ahead of it, the toasts' region after it */
const bare = (html: string) => html.replace(/^(?:<link [^>]*\/>)+/, '').replace(/<div class="toasts"[^>]*><\/div>$/, '');

function draw(node: ReactNode): string {
  return bare(renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n: i18next }, createElement(TooltipProvider, null, createElement(ToastProvider, null, node))))));
}

// ---------- builders ----------

let clock = Date.parse('2026-12-22T10:00:00.000Z');
let ids = 0;
const entry = (role: 'user' | 'assistant', blocks: ContentBlock[], seconds = 1): TranscriptEntry => ({
  uuid: `e${++ids}`,
  role,
  timestamp: new Date((clock += seconds * 1000)).toISOString(),
  model: null,
  isSidechain: false,
  parentToolUseId: null,
  blocks,
});
const person = (text: string) => entry('user', [{ type: 'text', text }]);
const say = (text: string) => entry('assistant', [{ type: 'text', text }]);
const use = (id: string, name: string, input: unknown = {}) => entry('assistant', [{ type: 'tool_use', id, name, input }]);
const result = (id: string, content = 'ok', isError = false, seconds = 1) => entry('user', [{ type: 'tool_result', toolUseId: id, content, isError }], seconds);
const call = (id: string, name: string, input: unknown = {}, outcome: { error?: boolean; content?: string; seconds?: number } = {}) => [use(id, name, input), result(id, outcome.content ?? 'ok', outcome.error ?? false, outcome.seconds ?? 1)];
const read = (id: string, path: string) => call(id, 'Read', { file_path: `/repo/${path}` });
const bash = (id: string, command: string, outcome: { error?: boolean; seconds?: number } = {}) => call(id, 'Bash', { command }, outcome);

function model(entries: TranscriptEntry[], ctx: Partial<StepsContext> = {}): StepsModel {
  return stepRows(transcriptRows(entries), { working: false, cwd: '/repo', ...ctx });
}
const stepsOf = (m: StepsModel) => m.rows.filter((row): row is StepRow => row.kind === 'turn-step');

const attr = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))].map((m) => m[1]);

// ---------- the List view ----------

test("in List view a step's DOM is byte for byte what it was before the steps view", async () => {
  await language('en');
  const entries = [
    { uuid: 'a1', role: 'assistant', timestamp: '2026-12-22T10:00:00.000Z', model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/repo/CHANGELOG.md' } }] },
    { uuid: 'u1', role: 'user', timestamp: '2026-12-22T10:00:02.000Z', model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'tool_result', toolUseId: 't1', content: 'line', isError: false }] },
    { uuid: 'a2', role: 'assistant', timestamp: '2026-12-22T10:00:03.000Z', model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'thinking', text: 'now the tests' }, { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'pnpm test' } }] },
    { uuid: 'u2', role: 'user', timestamp: '2026-12-22T10:00:45.000Z', model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'tool_result', toolUseId: 't2', content: '2 failed', isError: true }] },
  ] as TranscriptEntry[];
  const row = transcriptRows(entries)[0];
  assert.ok(row?.kind === 'step');
  // Drawn the way the snapshot was taken, before any of the steps view existed
  const html = renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n: i18next }, createElement(TooltipProvider, null, createElement(ToastProvider, null, createElement(StepView, { row, current: false }), createElement(StepView, { row, current: true }))))),
  );
  assert.equal(`${bare(html)}\n`, readFileSync(new URL('./fixtures/steps-view/list-step.html', import.meta.url), 'utf8'));
});

// ---------- a step ----------

test('a step is an article with its kind and state, a piece, a title, its facts, and the same call rows when open', async () => {
  await language('en');
  const blocked = 'PreToolUse:Read hook error: [x]: Claudio guard blocked this (secrets): reading .env';
  const m = model([person('go'), ...read('r1', 'a.ts'), ...call('r2', 'Read', { file_path: '/repo/.env' }, { error: true, content: blocked }), ...read('r3', 'b.ts'), say('Could not read the secrets file.')]);
  const [step] = stepsOf(m);
  assert.ok(step);
  const html = draw(createElement(StepEntry, { step, joined: false, cwd: '/repo' }));
  assert.match(html, /^<article id="step-[^"]+" class="msg msg-step is-steps" data-step-kind="understand" data-step-state="done">/);
  assert.match(html, /<span class="step-piece" data-piece-mode="static" data-piece-kind="understand" data-piece-state="still" aria-hidden="true"><img [^>]*alt="" aria-hidden="true"/);
  assert.match(html, /<span class="step-title" title="Read 3 files">Read 3 files<\/span>/);
  // The call that failed was the guard's: said in words and in --bad, since the step itself did not fail
  assert.match(html, /<span class="step-facts" title="1 call failed · \d+s"><span class="is-bad">1 call failed<\/span><span> · \d+s<\/span><\/span>/);
  // The guard blocked a call: the step opens by itself, onto the very rows the List view draws
  assert.equal(attr(html, 'aria-expanded')[0], 'true');
  assert.match(html, /<div class="step-parts">/);
  assert.equal((html.match(/class="call-row /g) ?? []).length, 2);
  assert.match(html, /notice is-guard/);
  // A finished step has no clock and no live line
  assert.doesNotMatch(html, /step-clock|step-live/);
});

test('a step that is not blocked starts closed, and the live step says what it does with a clock', async () => {
  await language('en');
  const m = model([person('go'), ...read('r1', 'a.ts'), use('r2', 'Read', { file_path: '/repo/packages/core/src/chats.ts' })], { working: true });
  const [step] = stepsOf(m);
  assert.ok(step);
  const html = draw(createElement(StepEntry, { step, joined: false, cwd: '/repo' }));
  assert.match(html, /data-step-state="live"/);
  assert.match(html, /class="msg msg-step is-steps has-next"/);
  assert.equal(attr(html, 'aria-expanded')[0], 'false');
  assert.match(html, /data-piece-state="live"/);
  assert.match(html, /<span class="step-title" title="Reading 2 files">Reading 2 files<\/span>/);
  assert.match(html, /<time class="step-clock" dateTime="[^"]+">(?:\d+:)?\d+:\d\d<\/time>/);
  assert.match(html, /<div class="step-live"><span class="verb">reading<\/span> <code>packages\/core\/src\/chats\.ts<\/code><\/div>/);
  // Its facts say nothing yet: the clock is its time
  assert.doesNotMatch(html, /step-facts/);
});

test('a call a permission prompt holds shows the wait state, worded as a wait for permission', async () => {
  await language('es');
  const m = model([person('go'), use('b1', 'Bash', { command: 'git push origin feat/pasos' })], { working: true, waiting: new Set(['b1']) });
  const [step] = stepsOf(m);
  assert.ok(step);
  const html = draw(createElement(StepEntry, { step, joined: false, cwd: '/repo' }));
  assert.match(html, /data-step-kind="deliver" data-step-state="waiting"/);
  assert.match(html, /data-piece-kind="deliver" data-piece-state="wait"/);
  assert.match(html, />Esperando tu permiso</);
  assert.match(html, /<span class="is-warn">pide permiso<\/span>/);
  await language('en');
});

test('an interrupted step says so in --warn and keeps a graphite piece', async () => {
  await language('en');
  const m = model([person('go'), ...read('r1', 'a.ts'), use('b1', 'Bash', { command: 'pnpm build' })]);
  const step = stepsOf(m).at(-1);
  assert.ok(step);
  assert.equal(step.state, 'interrupted');
  const html = draw(createElement(StepEntry, { step, joined: false, cwd: '/repo' }));
  assert.match(html, /data-piece-state="still"/);
  assert.match(html, /<span class="is-warn">Interrupted<\/span>/);
  assert.match(html, /Running <code>pnpm build<\/code>/);
});

// ---------- titles ----------

test('one target is named in mono; several are counted by noun and listed, in both languages', async () => {
  await language('en');
  const one = stepsOf(model([person('go'), ...read('r1', 'CHANGELOG.md')]))[0];
  assert.ok(one);
  const words = stepTitleWords(t, one.stepKind, one.title);
  assert.equal(words.text, 'Read CHANGELOG.md');
  assert.match(renderToStaticMarkup(createElement('span', null, words.node)), /Read <code>CHANGELOG\.md<\/code>/);

  const many = stepsOf(model([person('go'), ...read('r1', 'a.ts'), ...read('r2', 'b.ts'), ...read('r3', 'shot.png'), ...read('r4', 'c.ts')]))[0];
  assert.ok(many);
  assert.equal(stepTitleWords(t, many.stepKind, many.title).text, 'Read 3 files and 1 image');
  await language('es');
  assert.equal(stepTitleWords(i18next.getFixedT('es', 'chat'), many.stepKind, many.title).text, 'Ha leído 3 archivos y 1 imagen');
  await language('en');
});

test('a step gets the verb of what its calls did: searches, pages, commands, checks, agents, deliveries', async () => {
  await language('en');
  const title = (entries: TranscriptEntry[]) => {
    const step = stepsOf(model([person('go'), ...entries]))[0];
    assert.ok(step);
    return stepWords(t, step).text;
  };
  assert.equal(title([...call('g1', 'Grep', { pattern: 'chatView' }), ...call('g2', 'Grep', { pattern: 'stepRows' }), ...call('g3', 'Glob', { pattern: '*.css' })]), 'Searched 3 times');
  assert.equal(title([...bash('b1', 'pnpm build')]), 'Ran pnpm build');
  assert.equal(title([...call('e1', 'Edit', { file_path: '/repo/t.html' })]), 'Edited t.html');
  assert.equal(title([...call('w1', 'Write', { file_path: '/repo/t.html' })]), 'Wrote t.html');
  assert.equal(title([...bash('c1', 'pnpm test')]), 'Checks pass');
  assert.equal(title([...bash('c1', 'pnpm test', { error: true })]), 'A check failed');
  assert.equal(title([...call('a1', 'Agent', { subagent_type: 'qa', description: 'check it', prompt: 'p' })]), 'Asked qa');
  assert.equal(title([...bash('d1', 'git commit -m x')]), 'Committed');
  assert.equal(title([...call('q1', 'AskUserQuestion', { questions: [] })]), 'You answered');
  assert.equal(titleVariant('understand', { key: 'steps.understand.done', target: null, counts: [{ noun: 'files', count: 2 }, { noun: 'searches', count: 1 }], runs: null, deliver: null, writes: null }), 'mixed');
});

test('a check that failed among several runs says how many failed, in --bad', async () => {
  await language('en');
  const [step] = stepsOf(model([person('go'), ...bash('c1', 'pnpm test'), ...bash('c2', 'pnpm lint', { error: true })]));
  assert.ok(step);
  assert.equal(step.state, 'failed');
  const facts = stepFacts(t, step);
  assert.deepEqual(facts[0], { key: 'runs', text: '1 of 2 runs failed', tone: 'bad' });
  assert.deepEqual(facts.map((fact) => fact.key), ['runs', 'duration']);
  const [passed] = stepsOf(model([person('go'), ...bash('c1', 'pnpm test'), ...bash('c2', 'pnpm lint')]));
  assert.ok(passed);
  assert.deepEqual(stepFacts(t, passed).map((fact) => fact.text.replace(/\d+s$/, 'Ns')), ['2 runs', 'Ns']);
});

// ---------- the turn's fold ----------

const finished = () => [person('build it'), ...read('r1', 'a.ts'), ...read('r2', 'b.ts'), say('Now the page.'), ...call('w1', 'Write', { file_path: '/repo/t.html' }, { seconds: 70 }), ...call('w2', 'Edit', { file_path: '/repo/build.py' }), say('Done: the page is built and it works on a phone too.')];

test('a finished turn renders one fold line, and opening it restores its steps', async () => {
  await language('en');
  const m = model(finished());
  const [turn] = m.turns.filter((one) => one.steps > 0);
  assert.ok(turn?.foldable);
  const folded = visibleRows(m, new Map());
  assert.deepEqual(folded.map((row) => row.kind), ['entry', 'turn-fold', 'entry']);
  const opened = visibleRows(m, new Map([[turn.key, true]]));
  assert.deepEqual(opened.map((row) => row.kind), ['entry', 'turn-fold', 'turn-step', 'turn-say', 'turn-step', 'entry']);

  const html = draw(createElement(TurnFold, { turn, folded: true, controls: firstHidden(turn), onToggle: () => undefined }));
  assert.match(html, /^<button type="button" class="turn-fold" aria-expanded="false" data-turn="[^"]+">/);
  assert.match(html, /<span class="turn-fold-title" title="Changed 2 files">Changed 2 files<\/span><span class="turn-fold-facts">· 2 steps, 1m \d+s<\/span>/);
  assert.doesNotMatch(html, /aria-controls/);
  const open = draw(createElement(TurnFold, { turn, folded: false, controls: firstHidden(turn), onToggle: () => undefined }));
  assert.match(open, new RegExp(`aria-expanded="true" aria-controls="${stepDomId(turn.stepKeys[0] ?? '')}"`));
  await language('es');
  const es = i18next.getFixedT('es', 'chat');
  assert.equal(outcomeWords(es, turn), 'Ha cambiado 2 archivos');
  assert.match(foldFactsWords(es, turn), /^· 2 pasos, 1 min \d+ s$/);
  await language('en');
});

test('a turn with nothing to count says what its last step says, never "0 sources"', async () => {
  await language('en');
  const m = model([person('was it published?'), ...bash('g1', 'gh release view v1'), ...bash('c1', 'pnpm test'), say('Yes.')]);
  const [turn] = m.turns.filter((one) => one.steps > 0);
  assert.ok(turn);
  // Checks that pass are what it achieved, above what it looked at
  assert.deepEqual(turn.outcome, { key: 'steps.outcome.checked' });
  const last = stepsOf(m).at(-1);
  assert.equal(outcomeWords(t, turn, last), 'Checks pass');
  const html = draw(createElement(TurnFold, { turn, last, folded: true, controls: null, onToggle: () => undefined }));
  assert.match(html, /<span class="turn-fold-title" title="Checks pass">Checks pass<\/span><span class="turn-fold-facts">· 2 steps, \d+s<\/span>/);
  const ran = model([person('install it'), ...bash('i1', 'pnpm install'), say('Installed.')]);
  const [only] = ran.turns.filter((one) => one.steps > 0);
  assert.ok(only);
  assert.deepEqual(only.outcome, { key: 'steps.outcome.lookedInto', count: 0 });
  assert.equal(outcomeWords(t, only, stepsOf(ran).at(-1)), 'Ran pnpm install');
  // A turn that did look at things counts them, with no separator of its own before the fold's facts
  const looked = model([person('what is there?'), ...read('r1', 'a.ts'), ...call('s1', 'Grep', { pattern: 'x' }), say('This.')]);
  const [seen] = looked.turns.filter((one) => one.steps > 0);
  assert.ok(seen);
  assert.equal(outcomeWords(t, seen), 'Looked into 2 sources');
});

test("the owner's trial reads as writes in its steps and folds under what it achieved, in English and Spanish", async () => {
  // The real CLI transcript of turn-steps.test.ts: files written through here-documents, a TDD red then green
  const entries = JSON.parse(readFileSync(new URL('./fixtures/turn-steps/shell-writes-tdd.json', import.meta.url), 'utf8')) as TranscriptEntry[];
  const m = stepRows(transcriptRows(entries), { working: false, cwd: '/work/prueba-pasos' });
  const [turn] = m.turns.filter((one) => one.steps > 0);
  assert.ok(turn);
  const steps = stepsOf(m);
  const words = (lang: 'en' | 'es') => {
    const fixed = i18next.getFixedT(lang, 'chat');
    return { steps: steps.map((step) => stepWords(fixed, step).text), fold: `${outcomeWords(fixed, turn, steps.at(-1))} ${foldFactsWords(fixed, turn)}` };
  };
  await language('en');
  assert.deepEqual(words('en'), {
    steps: ['Looked through 1 tool and 2 commands', 'Wrote 2 files · a check failed', 'Wrote hola.ts · checks pass'],
    fold: 'Created 2 files · checks pass · 3 steps, 12s',
  });
  await language('es');
  assert.deepEqual(words('es'), {
    steps: ['Ha revisado 1 herramienta y 2 comandos', 'Ha escrito 2 archivos · ha fallado una comprobación', 'Ha escrito hola.ts · las comprobaciones pasan'],
    fold: 'Ha creado 2 archivos · las comprobaciones pasan · 3 pasos, 12 s',
  });
  await language('en');
  // A build step written through the shell says it wrote, an in-place edit that it edited
  const shell = stepsOf(model([person('go'), ...bash('b1', "cat > a.ts <<'E'\nx\nE\ncat > b.ts <<'E'\ny\nE"), ...bash('b2', "sed -i 's/x/z/' c.ts"), say('Done.')]));
  assert.deepEqual(shell.map((step) => stepWords(t, step).text), ['Edited 3 files']);
  const written = stepsOf(model([person('go'), ...bash('b1', "cat > a.ts <<'E'\nx\nE\ncat > b.ts <<'E'\ny\nE"), say('Done.')]));
  assert.deepEqual(written.map((step) => stepWords(t, step).text), ['Wrote 2 files']);
});

test('a focus inside a folded turn opens it, and leaves an open one as it is', () => {
  const entries = finished();
  const m = model(entries);
  const [turn] = m.turns.filter((one) => one.steps > 0);
  assert.ok(turn);
  const inside = entries[3];
  assert.ok(inside);
  const chosen = new Map<string, boolean>();
  const opened = openForFocus(m, chosen, inside);
  assert.equal(opened.get(turn.key), true);
  assert.ok(visibleRows(m, opened).some((row) => row.kind === 'turn-step'));
  assert.equal(openForFocus(m, opened, inside), opened);
  // The person's own message is outside any turn: nothing to open
  const first = entries[0];
  assert.ok(first);
  assert.equal(openForFocus(m, chosen, first), chosen);
});

test('while the chat is still on its last turn it neither folds nor shows a fold line', () => {
  const m = model(finished());
  const { open, held } = openTurns(m, new Map(), true);
  const [turn] = m.turns.filter((one) => one.steps > 0);
  assert.equal(held, turn?.key);
  const rows = shownRows(m, visibleRows(m, open), held);
  assert.deepEqual(rows.map((row) => row.kind), ['entry', 'turn-step', 'turn-say', 'turn-step', 'entry']);
  // Once it ends, it folds at once; and a turn the person chose is theirs either way
  assert.equal(openTurns(m, new Map(), false).held, null);
  const closed = new Map([[turn?.key ?? '', false]]);
  assert.equal(openTurns(m, closed, true).open, closed);
});

test('the hairline runs from a step to the next step or narration of its turn, and not past it', () => {
  const m = model(finished());
  const [turn] = m.turns.filter((one) => one.steps > 0);
  const rows = visibleRows(m, new Map([[turn?.key ?? '', true]]));
  const joined = joinedRows(rows);
  const keyed = rows.map((row) => [row.kind, joined.has(row.key)]);
  assert.deepEqual(keyed, [
    ['entry', false],
    ['turn-fold', false],
    ['turn-step', true],
    ['turn-say', true],
    ['turn-step', false],
    ['entry', false],
  ]);
});

// ---------- the bar's pieces ----------

test("a branch's piece: lit while it runs, the doors unlit while it waits, still once it ended", () => {
  const branch = (over: Partial<Branch>): Branch => ({ kind: 'agent', status: 'running', activity: null, command: null, ...over }) as Branch;
  assert.deepEqual(branchPiece(branch({ activity: { kind: 'tool', tool: 'Edit', target: 'a.ts', since: '' } })), { kind: 'build', state: 'live' });
  assert.deepEqual(branchPiece(branch({ status: 'waiting' })), { kind: 'wait', state: 'still' });
  assert.deepEqual(branchPiece(branch({ kind: 'task', status: 'failed', command: 'pnpm test' })), { kind: 'test', state: 'bad' });
  assert.deepEqual(branchPiece(branch({ kind: 'workflow', status: 'completed' })), { kind: 'help', state: 'still' });
});

// ---------- the strings ----------

type Tree = { [key: string]: string | Tree };
const leaves = (tree: Tree, prefix = ''): string[] => Object.entries(tree).flatMap(([key, value]) => (typeof value === 'string' ? [`${prefix}${key}`] : leaves(value, `${prefix}${key}.`)));

test('every string of the steps is in English and in Spanish', () => {
  const en = (locale('en', CHAT) as { steps: Tree }).steps;
  const es = (locale('es', CHAT) as { steps: Tree }).steps;
  assert.deepEqual(leaves(es).sort(), leaves(en).sort());
  for (const lang of ['en', 'es'] as const) {
    const fixed = i18next.getFixedT(lang, 'chat');
    const has = (key: string) => i18next.exists(key, { lng: lang, ns: 'chat' });
    for (const key of STEP_TITLE_KEYS) assert.ok(has(key), `${lang} ${key}`);
    for (const key of OUTCOME_KEYS) assert.ok(has(key) || has(`${key}_other`) || key === 'steps.outcome.delivered', `${lang} ${key}`);
    for (const noun of STEP_NOUNS) assert.ok(has(`steps.noun.${noun}_other`), `${lang} ${noun}`);
    for (const action of ['commit', 'push', 'pullRequest', 'mergeRequest', 'notification', 'copy']) assert.ok(has(`steps.deliver.done_${action}`), `${lang} ${action}`);
    // Every variant a title can take has its four states
    const tree = (lang === 'en' ? en : es) as Record<string, Tree>;
    for (const kind of STEP_KINDS) {
      const variants = new Set(Object.keys(tree[kind] ?? {}).map((key) => key.replace(/^(live|done|failed|interrupted)/, '').replace(/_(one|other)$/, '')));
      for (const variant of variants) for (const state of ['live', 'done', 'failed', 'interrupted']) assert.ok(has(`steps.${kind}.${state}${variant}`) || has(`steps.${kind}.${state}${variant}_other`), `${lang} ${kind}.${state}${variant}`);
    }
    // No sentence is left unworded
    assert.notEqual(fixed('steps.permission'), 'steps.permission');
  }
});
