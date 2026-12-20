import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ClaudioEvent, DecisionAnswer } from '@claudio/shared';
import { Db } from '../src/db.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import { JOURNAL_HANDOFF_BYTES, JournalService, type JournalServiceDeps } from '../src/journal.ts';
import { MemoryIndex, type MemorySearchQuery } from '../src/memory-search/index.ts';
import { MAX_QUERY_LENGTH } from '../src/memory-search/query.ts';
import { decisionRig, scoreOf } from './decision-rig.ts';
import { tempConfig } from './helpers.ts';

// The handoff of a run about an item (docs/plans/people-projects-mesh.md §6.4): the journal entries
// the memory search ranks best for the item first, then the newest, inside the same byte budget.

function setup(deps: Partial<JournalServiceDeps> = {}) {
  const config = tempConfig();
  mkdirSync(config.dataDir, { recursive: true });
  const db = new Db(config);
  const root = mkdtempSync(join(tmpdir(), 'claudio-handoff-search-'));
  let index: MemoryIndex | null = null;
  const asked: MemorySearchQuery[] = [];
  const journal = new JournalService({
    db,
    emit: (event: ClaudioEventInput) => index?.observe(event as ClaudioEvent),
    search: (query) => {
      asked.push(query);
      if (!index) throw new Error('no index');
      return index.search(query);
    },
    ...deps,
  });
  index = new MemoryIndex({ db: db.connection, projects: () => [], userDir: join(root, 'claude'), accountDirs: () => [] });
  index.start();
  return { db, config, journal, asked, index };
}

const TOPIC = { title: 'Add the payments webhook', description: 'Stripe calls us on every charge.', criteria: ['Retries are idempotent'], itemId: 'item-1' };
/** A handoff's block carries a random id, so two handoffs are compared with it masked */
const same = (a: { text: string; entries: number; bytes: number }) => ({ ...a, text: a.text.replace(/id="[0-9a-f]+"/g, 'id="x"') });
const seed = (journal: JournalService) => {
  for (const text of ['old: the webhook must be idempotent', 'older: the stripe keys live in the vault', 'middle: the button colour', 'new: the logo']) journal.create('p1', { kind: 'decision', text });
};
/** Where each word first stands in a handoff's text */
const placesIn = <W extends string>(text: string, words: readonly W[]): Record<W, number> =>
  Object.fromEntries(words.map((w) => [w, text.indexOf(w)])) as Record<W, number>;

test('a run about an item is handed the entries that match it first, then the newest', async () => {
  const { journal, asked } = setup();
  seed(journal);
  journal.create('p2', { kind: 'decision', text: 'elsewhere: the webhook of another project' });
  const handed = await journal.handoffFor('p1', TOPIC);
  const { idempotent, vault, button, logo } = placesIn(handed.text, ['idempotent', 'vault', 'button', 'logo'] as const);
  assert.ok(idempotent >= 0 && vault >= 0, 'both matches are handed');
  assert.ok(Math.max(idempotent, vault) < logo && logo < button, 'the matches first, then the rest newest first');
  assert.ok(!handed.text.includes('elsewhere'), 'another project’s entries stay out');
  assert.equal(handed.entries, 4);
  assert.match(handed.text, /the ones that match this work first, then the newest/);
  // The query is the item's title, description and criteria; the search is kept to this journal
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0], {
    q: 'Add the payments webhook\nStripe calls us on every charge.\nRetries are idempotent',
    projectId: 'p1',
    levels: ['project'],
    kinds: ['journal'],
    limit: 50,
    itemId: 'item-1',
  });
});

test('a run without an item, and the journal page, keep the newest first and never search', () => {
  const { journal, asked } = setup();
  seed(journal);
  const handed = journal.handoff('p1');
  const { idempotent, button, logo } = placesIn(handed.text, ['idempotent', 'button', 'logo'] as const);
  assert.ok(logo < button && button < idempotent);
  assert.match(handed.text, /newest first/);
  journal.page('p1');
  assert.equal(asked.length, 0);
});

test('no match, nothing to search for, no search or a failing one: the newest-first handoff', async () => {
  const { journal } = setup();
  seed(journal);
  const newest = same(journal.handoff('p1'));
  // `the` is in every entry: a match on it alone says nothing about the work
  assert.deepEqual(same(await journal.handoffFor('p1', { title: 'Rename the kubernetes namespace', criteria: [] })), newest);
  assert.deepEqual(same(await journal.handoffFor('p1', { title: '¿?', criteria: ['…'] })), newest);

  const failing = setup({ search: () => { throw new Error('index locked'); } });
  seed(failing.journal);
  assert.deepEqual(same(await failing.journal.handoffFor('p1', TOPIC)), same(failing.journal.handoff('p1')));

  const none = setup({ search: undefined });
  seed(none.journal);
  assert.deepEqual(same(await none.journal.handoffFor('p1', TOPIC)), same(none.journal.handoff('p1')));
});

test('a hit the index still holds but the journal no longer does is left out', async () => {
  const { journal, db } = setup({ search: () => ({ hits: [{ ref: 'journal:gone', score: 5 }, { ref: 'item:x', score: 5 }, { ref: `journal:${kept}`, score: 5 }] }) });
  let kept = '';
  seed(journal);
  kept = (db.connection.prepare("SELECT id FROM journal_entries WHERE text LIKE 'middle%'").get() as { id: string }).id;
  const handed = await journal.handoffFor('p1', TOPIC);
  assert.equal(handed.entries, 4);
  const { button, logo } = placesIn(handed.text, ['button', 'logo'] as const);
  assert.ok(button < logo, 'the one real hit leads');
});

test('the matches and the newest share the budget, and no entry is cut', async () => {
  const { journal } = setup();
  const big = 'x'.repeat(5_000);
  journal.create('p1', { text: `oldest webhook idempotent ${big}` });
  for (let i = 0; i < 4; i++) journal.create('p1', { text: `filler ${String(i)} ${big}` });
  const handed = await journal.handoffFor('p1', TOPIC);
  assert.ok(handed.bytes <= JOURNAL_HANDOFF_BYTES);
  assert.equal(handed.bytes, Buffer.byteLength(handed.text));
  assert.equal(handed.entries, 3);
  // The oldest entry leads, whole; the newest fill what is left
  assert.ok(handed.text.includes(`oldest webhook idempotent ${big}`));
  assert.ok(handed.text.indexOf('oldest') < handed.text.indexOf('filler 3'));
  assert.ok(handed.text.includes('filler 2'));
  assert.ok(!handed.text.includes('filler 1') && !handed.text.includes('filler 0'));
  // The newest-first handoff would have left it out
  assert.ok(!journal.handoff('p1').text.includes('oldest'));
});

test('a long item is searched by its first words, under the search’s length cap', async () => {
  const { journal, asked } = setup();
  seed(journal);
  const handed = await journal.handoffFor('p1', { title: 'webhook', description: 'word '.repeat(2_000), criteria: [] });
  assert.ok(handed.entries > 0);
  const q = asked[0]?.q ?? '';
  assert.ok(q.length <= MAX_QUERY_LENGTH && q.startsWith('webhook\nword word'));
  assert.ok(q.endsWith('word'), 'cut between words');
});

test('journal.relevance active keeps its say over the order the search gave', async () => {
  const config = tempConfig();
  mkdirSync(config.dataDir, { recursive: true });
  const db = new Db(config);
  const rig = decisionRig(db, config);
  let index: MemoryIndex | null = null;
  const journal = new JournalService({ db, decisions: rig.engine, emit: (e) => index?.observe(e as ClaudioEvent), search: (q) => (index as MemoryIndex).search(q) });
  index = new MemoryIndex({ db: db.connection, projects: () => [], userDir: join(mkdtempSync(join(tmpdir(), 'claudio-handoff-')), 'claude'), accountDirs: () => [] });
  index.start();
  seed(journal);
  await rig.configure('journal.relevance', 'active');
  // The engine is handed the search's order and finds the button essential, against the search
  let sent: string[] = [];
  rig.provider.script = (request: { state: Record<string, unknown> }): Record<string, DecisionAnswer> => {
    const entries = request.state.entries as Array<{ id: string; lines: string }>;
    sent = entries.map((e) => e.lines);
    return Object.fromEntries(entries.map((e) => [e.id, scoreOf(e.lines.includes('button') ? 'essential' : 'related', 0.95)]));
  };
  const handed = await journal.handoffFor('p1', TOPIC);
  assert.ok(/idempotent|vault/.test(sent[0] ?? ''), 'the engine sees the matches first');
  const { idempotent, vault, button, logo } = placesIn(handed.text, ['idempotent', 'vault', 'button', 'logo'] as const);
  assert.ok(button < Math.min(idempotent, vault), 'the engine’s essential entry leads');
  assert.ok(Math.max(idempotent, vault) < logo, 'equal scores keep the search’s order');
  assert.match(handed.text, /the ones this work needs most first/);

  // A low confidence leaves the search's order
  rig.provider.script = (request: { state: Record<string, unknown> }): Record<string, DecisionAnswer> =>
    Object.fromEntries((request.state.entries as Array<{ id: string }>).map((e) => [e.id, scoreOf('essential', 0.5)]));
  const searched = await journal.handoffFor('p1', TOPIC);
  assert.match(searched.text, /the ones that match this work first/);
  db.close();
});
