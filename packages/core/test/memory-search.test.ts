import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ClaudioEvent } from '@claudio/shared';
import { Db } from '../src/db.ts';
import type { ClaudioEventInput } from '../src/events.ts';
import { JournalService } from '../src/journal.ts';
import { matchExpression, MEMORY_INDEX_VERSION, MemoryIndex, MemorySearchError } from '../src/memory-search/index.ts';
import { memoryKeyOf } from '../src/memory-search/sources.ts';
import { WorkItemService } from '../src/work-items.ts';
import { tempConfig } from './helpers.ts';

const DAY = 86_400_000;

function setup() {
  const config = tempConfig();
  mkdirSync(config.dataDir, { recursive: true });
  const db = new Db(config);
  const root = mkdtempSync(join(tmpdir(), 'claudio-memory-search-'));
  const projectA = join(root, 'alpha');
  const projectB = join(root, 'beta');
  const userDir = join(root, 'claude');
  const accountDir = join(root, 'account-2');
  for (const dir of [projectA, projectB, userDir, accountDir]) mkdirSync(dir, { recursive: true });
  const projects = [
    { id: 'pa', path: projectA },
    { id: 'pb', path: projectB },
  ];
  // Events go through the index the way the core's bus hands them
  let index: MemoryIndex | null = null;
  const emit = (event: ClaudioEventInput) => index?.observe(event as ClaudioEvent);
  const items = new WorkItemService({ db, project: (id) => (id === 'pa' ? { keyPrefix: 'ALP', columnLimits: {} } : id === 'pb' ? { keyPrefix: 'BET', columnLimits: {} } : null), emit });
  const journal = new JournalService({ db, emit });
  const make = () =>
    new MemoryIndex({
      db: db.connection,
      projects: () => projects,
      userDir,
      accountDirs: () => [userDir, accountDir],
      itemKey: (id) => items.find(id)?.key ?? null,
    });
  index = make();
  return { db, items, journal, index, make, projectA, projectB, userDir, accountDir, root };
}

const refs = (hits: { ref: string }[]) => hits.map((h) => h.ref);

test('a journal entry is found by a word of it, accents and English endings folded', () => {
  const { journal, index } = setup();
  index.start();
  const entry = journal.add('pa', { kind: 'decision', text: 'Decisión: drop the Servers page\nThe mesh replaces it.', author: { kind: 'person', role: null } });
  const hits = index.search({ q: 'decision server' }).hits;
  assert.deepEqual(refs(hits), [`journal:${entry.id}`]);
  assert.equal(hits[0]?.level, 'project');
  assert.equal(hits[0]?.kind, 'journal');
  assert.equal(hits[0]?.label, 'decision');
  assert.equal(hits[0]?.projectId, 'pa');
  assert.match(hits[0]?.title ?? '', /^Decisión: drop the Servers page$/);
  assert.equal(index.search({ q: 'unrelated' }).hits.length, 0);
});

test('a removed journal entry leaves the index', () => {
  const { journal, index } = setup();
  index.start();
  const entry = journal.add('pa', { kind: 'note', text: 'Remember the tunnel', author: { kind: 'person', role: null } });
  assert.equal(index.search({ q: 'tunnel' }).hits.length, 1);
  journal.remove(entry.id);
  assert.equal(index.search({ q: 'tunnel' }).hits.length, 0);
  assert.equal(index.get(`journal:${entry.id}`), null);
});

test('a work item is indexed with its criteria and comments, labelled with its key, and dropped once removed', () => {
  const { items, index } = setup();
  index.start();
  const item = items.create('pa', { title: 'Rotate accounts', description: 'Switch at the usage limit', acceptanceCriteria: [{ text: 'Keeps the session' }] });
  assert.deepEqual(refs(index.search({ q: 'rotate' }).hits), [`item:${item.id}`]);
  assert.equal(index.search({ q: 'session' }).hits[0]?.label, item.key);
  items.comment(item.id, { body: 'Watch the zebra fixture' });
  const hit = index.search({ q: 'zebra' }).hits[0];
  assert.equal(hit?.ref, `item:${item.id}`);
  assert.equal(hit?.itemId, item.id);
  assert.match(index.get(`item:${item.id}`)?.text ?? '', /Acceptance criteria:\n- Keeps the session[\s\S]*zebra/);
  items.remove(item.id);
  assert.equal(index.search({ q: 'rotate' }).hits.length, 0);
});

test('files of every level are indexed, and a project search keeps the user level and its own machine memory only', () => {
  const { index, projectA, projectB, userDir, accountDir } = setup();
  writeFileSync(join(projectA, 'CLAUDE.md'), '# Alpha rules\n\nUse pnpm for kiwi builds.\n');
  mkdirSync(join(projectA, '.claude', 'rules'), { recursive: true });
  writeFileSync(join(projectA, '.claude', 'rules', 'api.md'), '---\ndescription: API routes\n---\nEvery kiwi route has a summary.\n');
  writeFileSync(join(projectB, 'CLAUDE.md'), '# Beta\n\nkiwi is not used here.\n');
  writeFileSync(join(userDir, 'CLAUDE.md'), '# Preferences\n\nAnswer in Spanish about kiwi.\n');
  const memA = join(accountDir, 'projects', memoryKeyOf(projectA), 'memory');
  const memOther = join(accountDir, 'projects', '-somewhere-else', 'memory');
  for (const dir of [memA, memOther]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(memA, 'kiwi.md'), '---\nname: kiwi\ndescription: kiwi lives on this machine\n---\nkiwi at /opt/kiwi\n');
  writeFileSync(join(memOther, 'other.md'), 'kiwi elsewhere\n');
  index.start();

  const all = index.search({ q: 'kiwi', limit: 50 }).hits;
  assert.equal(all.length, 6);
  const byLabel = new Map(all.map((h) => [h.label, h]));
  assert.equal(byLabel.get('api.md')?.kind, 'rule');
  assert.equal(byLabel.get('api.md')?.title, 'API routes');
  assert.equal(byLabel.get('kiwi.md')?.level, 'machine');
  assert.equal(byLabel.get('kiwi.md')?.projectId, 'pa');
  assert.equal(byLabel.get('other.md')?.projectId, null);
  assert.equal(all.find((h) => h.level === 'user')?.title, 'Preferences');

  const inA = index.search({ q: 'kiwi', projectId: 'pa', limit: 50 }).hits;
  assert.deepEqual(inA.map((h) => `${h.level}:${h.label ?? ''}`).sort(), ['machine:kiwi.md', 'project:CLAUDE.md', 'project:api.md', 'user:CLAUDE.md']);
  assert.deepEqual(index.search({ q: 'kiwi', levels: ['machine'] }).hits.map((h) => h.label).sort(), ['kiwi.md', 'other.md']);
  assert.deepEqual(index.search({ q: 'kiwi', kinds: ['rule'] }).hits.map((h) => h.label), ['api.md']);
  const entry = index.get(byLabel.get('kiwi.md')?.ref ?? '');
  assert.equal(entry?.text, '---\nname: kiwi\ndescription: kiwi lives on this machine\n---\nkiwi at /opt/kiwi\n');
  assert.equal(entry?.path, join(memA, 'kiwi.md'));
});

test('a pass over the files picks up a new file, a rewritten one and a deleted one', () => {
  const { index, projectA } = setup();
  index.start();
  const file = join(projectA, 'CLAUDE.md');
  writeFileSync(file, 'mango\n');
  index.syncFiles();
  assert.equal(index.search({ q: 'mango' }).hits.length, 1);
  writeFileSync(file, 'papaya and more words\n');
  index.syncFiles();
  assert.equal(index.search({ q: 'mango' }).hits.length, 0);
  assert.equal(index.search({ q: 'papaya' }).hits.length, 1);
  rmSync(file);
  index.syncFiles();
  assert.equal(index.search({ q: 'papaya' }).hits.length, 0);
  assert.equal(index.size().file, 0);
});

test('a word in the title outranks the same word in a body', () => {
  const { journal, items, index } = setup();
  index.start();
  const inBody = journal.add('pa', { kind: 'note', text: 'Some note\nabout the quokka, at length, with many other words around it', author: { kind: 'person', role: null } });
  const inTitle = items.create('pa', { title: 'Quokka', description: 'A short one with other words of its own' });
  assert.deepEqual(refs(index.search({ q: 'quokka' }).hits), [`item:${inTitle.id}`, `journal:${inBody.id}`]);
});

test('entries about the item at hand rank first', () => {
  const { journal, items, index } = setup();
  index.start();
  const item = items.create('pa', { title: 'Card' });
  const other = journal.add('pa', { kind: 'note', text: 'Lemur notes', author: { kind: 'person', role: null } });
  const linked = journal.add('pa', { kind: 'note', text: 'Lemur notes', itemId: item.id, author: { kind: 'person', role: null } });
  const plain = index.search({ q: 'lemur' }).hits;
  // The same text a few milliseconds apart: only the recency boost, far below a part in a million, tells them apart
  const [a, b] = [plain[0]?.score ?? 0, plain[1]?.score ?? 0];
  assert.ok(Math.abs(a - b) <= Math.abs(a) * 1e-6, `${a} and ${b} should tie`);
  const boosted = index.search({ q: 'lemur', itemId: item.id }).hits;
  assert.deepEqual(refs(boosted), [`journal:${linked.id}`, `journal:${other.id}`]);
  assert.ok((boosted[0]?.score ?? 0) > (boosted[1]?.score ?? 0) * 1.4);
});

test('a recent entry gets a small boost over an old one with the same text', () => {
  const { db, journal, index } = setup();
  const fresh = journal.add('pa', { kind: 'note', text: 'Ocelot', author: { kind: 'person', role: null } });
  const stale = journal.add('pa', { kind: 'note', text: 'Ocelot', author: { kind: 'person', role: null } });
  db.connection.prepare('UPDATE journal_entries SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 400 * DAY).toISOString(), stale.id);
  index.start();
  const hits = index.search({ q: 'ocelot' }).hits;
  assert.deepEqual(refs(hits), [`journal:${fresh.id}`, `journal:${stale.id}`]);
  const [first, second] = hits;
  assert.ok(first && second && first.score > second.score && first.score < second.score * 1.3);
});

test('a database with another index version is rebuilt whole on start; the same version is caught up', () => {
  const { db, journal, index, make } = setup();
  index.start();
  const entry = journal.add('pa', { kind: 'note', text: 'Narwhal', author: { kind: 'person', role: null } });
  index.close();
  // Written while no index listened (the other process, or a server that was down)
  const missed = journal.add('pa', { kind: 'note', text: 'Narwhal again', author: { kind: 'person', role: null } });
  const caughtUp = make();
  caughtUp.start();
  assert.deepEqual(refs(caughtUp.search({ q: 'narwhal' }).hits).sort(), [`journal:${entry.id}`, `journal:${missed.id}`].sort());

  db.connection.prepare("UPDATE memory_index_meta SET value = 'old' WHERE key = 'version'").run();
  db.connection.exec("INSERT INTO memory_index (title, body, ref) VALUES ('stray', 'narwhal', 'journal:stray')");
  const rebuilt = make();
  rebuilt.start();
  assert.equal((db.connection.prepare("SELECT value FROM memory_index_meta WHERE key = 'version'").get() as { value: string }).value, MEMORY_INDEX_VERSION);
  assert.deepEqual(refs(rebuilt.search({ q: 'narwhal' }).hits).sort(), [`journal:${entry.id}`, `journal:${missed.id}`].sort());
});

test('what a person types is never FTS5 syntax', () => {
  const { journal, index } = setup();
  index.start();
  journal.add('pa', { kind: 'note', text: 'Use NEAR builds: "quoted" and col:on', author: { kind: 'person', role: null } });
  for (const q of ['"unterminated', 'NEAR(', 'col:on', 'a* -b ^c', 'AND OR NOT']) assert.doesNotThrow(() => index.search({ q }), q);
  assert.equal(index.search({ q: 'col:on' }).hits.length, 1);
  assert.equal(matchExpression('  ¿?  '), null);
  assert.deepEqual(index.search({ q: '¿?' }).hits, []);
});

test('a search with no query, an unknown level or kind, or a bad limit is refused', () => {
  const { index } = setup();
  const refused = (fn: () => unknown) => assert.throws(fn, (e: unknown) => e instanceof MemorySearchError && e.statusCode === 400);
  refused(() => index.search({ q: '  ' }));
  refused(() => index.search({ q: 'x', levels: ['team' as never] }));
  refused(() => index.search({ q: 'x', kinds: ['chat' as never] }));
  refused(() => index.search({ q: 'x', limit: 0 }));
  refused(() => index.search({ q: 'x', limit: 1.5 }));
});

// A short entry that holds the one word that matters, against a long one that holds the function words
// of the question many times and the word that matters once
const FILLER_EN = 'Why did the team talk about how the work of the day went, and what the plan is for the next day? '.repeat(6);
const FILLER_ES = 'Qué dijo el equipo de cómo va el trabajo de la semana y por qué el plan de los días es el que es. '.repeat(6);

test('an English question is ranked by its content words, not by the entries that hold "the" most', () => {
  const { journal, index } = setup();
  index.start();
  const author = { kind: 'person' as const, role: null };
  const long = journal.add('pa', { kind: 'note', text: `${FILLER_EN}Somebody mentioned the tunnel once.`, author });
  const short = journal.add('pa', { kind: 'decision', text: 'Tunnel: use the mesh', author });
  for (const text of ['The weather is how it is', 'What the lunch was', 'Why we left', 'Where the keys are']) journal.add('pa', { kind: 'note', text, author });
  const q = 'Why did the group decide how the tunnel is used, and what is it for?';
  assert.equal(matchExpression(q), '"group" OR "decide" OR "tunnel" OR "used"');
  const hits = index.search({ q }).hits;
  assert.equal(hits[0]?.ref, `journal:${short.id}`);
  assert.ok(refs(hits).includes(`journal:${long.id}`));
});

test('a Spanish question is ranked by its content words, not by the entries that hold "de" most', () => {
  const { journal, index } = setup();
  index.start();
  const author = { kind: 'person' as const, role: null };
  const long = journal.add('pa', { kind: 'note', text: `${FILLER_ES}Alguien habló del túnel una vez.`, author });
  const short = journal.add('pa', { kind: 'decision', text: 'Túnel: usar la malla', author });
  for (const text of ['El tiempo es el que es', 'Qué comimos hoy', 'Por qué nos fuimos', 'Donde están las llaves']) journal.add('pa', { kind: 'note', text, author });
  const q = 'Por qué se decidió el túnel de la malla y cómo se hace?';
  assert.equal(matchExpression(q), '"decidió" OR "túnel" OR "malla" OR "hace"');
  const hits = index.search({ q }).hits;
  assert.equal(hits[0]?.ref, `journal:${short.id}`);
  assert.ok(refs(hits).includes(`journal:${long.id}`));
});

test('words that are content here stay in the query, and a query of function words only is kept whole', () => {
  assert.equal(matchExpression('can we use es or no'), '"can" OR "use" OR "es" OR "no"');
  assert.equal(matchExpression('the will of the'), '"will"');
  assert.equal(matchExpression('Why the of'), '"why" OR "the" OR "of"');
  assert.equal(matchExpression('¿Por qué?'), '"por" OR "qué"');
  const wide = Array.from({ length: 100 }, (_, i) => `w${String(i)}`).join(' the ');
  assert.equal(matchExpression(wide)?.split(' OR ').length, 64);
  const { journal, index } = setup();
  index.start();
  const entry = journal.add('pa', { kind: 'note', text: 'Why the plan is what it is', author: { kind: 'person', role: null } });
  assert.deepEqual(refs(index.search({ q: 'why the' }).hits), [`journal:${entry.id}`]);
});

test('the handoff query, a whole work item, still finds its journal entry through the stop list', () => {
  const { journal, items, index } = setup();
  index.start();
  const author = { kind: 'person' as const, role: null };
  const target = journal.add('pa', { kind: 'decision', text: 'Rotate accounts at the usage limit', author });
  journal.add('pa', { kind: 'note', text: `${FILLER_EN}Nothing else.`, author });
  journal.add('pa', { kind: 'note', text: 'Newest entry about something else', author });
  const item = items.create('pa', { title: 'How should we rotate the accounts?', description: 'When the usage limit is near, the run should switch to the other account. Why does it not?', acceptanceCriteria: [{ text: 'The session is kept' }] });
  const q = `${item.title}\n${item.description}\nThe session is kept`;
  const hits = index.search({ q, projectId: 'pa', levels: ['project'], kinds: ['journal'], itemId: item.id }).hits;
  assert.equal(hits[0]?.ref, `journal:${target.id}`);
});
