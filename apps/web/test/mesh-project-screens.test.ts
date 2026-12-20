// The pure rules behind the mesh's project screens (decisions 7.x and 9.x of
// docs/design-system/mesh-previews/decisions.md): For you's reason by priority, its groups and its
// snoozes, the journal's shape (to approve, the timeline, replaced decisions folded) and the request a
// decision's form makes.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ForYouEntry, ForYouReason, JournalEntry } from '@claudio/shared';
import { groupEntries, inProjectOf, leadReason, messagePath, messageTitle, quotedForChat, snoozeChoices, snoozeUntil } from '../src/pages/tasks/for-you/model';
import { journalShape } from '../src/pages/home/memory/model';
import { journalRequest } from '../src/pages/home/memory/JournalForm';

const at = '2026-12-19T10:00:00.000Z';

function entry(key: string, projectId: string, reasons: ForYouReason[], projectName = projectId): ForYouEntry {
  return {
    key,
    item: { id: key, projectId, key: key.toUpperCase(), title: key } as unknown as ForYouEntry['item'],
    entry: null,
    message: null,
    projectId,
    projectName,
    shared: projectId === 'shared',
    reasons,
    at,
  };
}

test('one reason labels a row, by priority, and the others count as "+n"', () => {
  const both = entry('a', 'p', [
    { kind: 'assigned', at },
    { kind: 'mention', commentId: 'c', by: { kind: 'person', person: 'ana' }, at },
  ]);
  assert.deepEqual(leadReason(both), { lead: both.reasons[1], more: 1 });
  const decide = entry('b', 'p', [{ kind: 'review', at }, { kind: 'decision', waiting: 'approval', at }, { kind: 'approve', entryId: 'e', at }]);
  assert.equal(leadReason(decide)?.lead.kind, 'approve', 'a decision to approve comes first');
  assert.equal(leadReason({ reasons: [] }), null);
});

test('by reason the groups follow the order a person owes things in; by project, the newest first; by time, one list', () => {
  const list = [
    entry('a', 'shared', [{ kind: 'assigned', at }], 'claudio'),
    entry('b', 'local', [{ kind: 'review', at }], 'wrapper'),
    entry('c', 'shared', [{ kind: 'decision', waiting: 'merge', at }], 'claudio'),
  ];
  assert.deepEqual(
    groupEntries(list, 'reason').map((g) => [g.id, g.entries.map((e) => e.key)]),
    [
      ['decision', ['c']],
      ['review', ['b']],
      ['assigned', ['a']],
    ],
  );
  const byProject = groupEntries(list, 'project');
  assert.deepEqual(byProject.map((g) => [g.label, g.shared, g.entries.length]), [
    ['claudio', true, 2],
    ['wrapper', false, 1],
  ]);
  assert.deepEqual(groupEntries(list, 'time').map((g) => g.entries.length), [3]);
  assert.deepEqual(groupEntries([], 'time'), []);
  assert.deepEqual(inProjectOf(list, 'local').map((e) => e.key), ['b']);
});

test('a snooze ends tomorrow at nine, next Monday at nine, or seven days on', () => {
  // A Wednesday afternoon
  const now = new Date(2026, 11, 16, 15, 30);
  const tomorrow = snoozeUntil('tomorrow', now);
  assert.deepEqual([tomorrow.getDate(), tomorrow.getHours(), tomorrow.getMinutes()], [17, 9, 0]);
  const monday = snoozeUntil('monday', now);
  assert.deepEqual([monday.getDay(), monday.getDate(), monday.getHours()], [1, 21, 9]);
  // On a Monday, the next one
  assert.equal(snoozeUntil('monday', new Date(2026, 11, 21, 8)).getDate(), 28);
  const week = snoozeUntil('week', now);
  assert.deepEqual([week.getDate() - now.getDate(), week.getHours(), week.getMinutes()], [7, 9, 0]);
  // On a Sunday tomorrow is Monday: one of the two is enough
  assert.deepEqual(snoozeChoices(new Date(2026, 11, 20, 8)), ['tomorrow', 'week']);
});

function journal(id: string, status: JournalEntry['status'], supersededBy: string[] = []): JournalEntry {
  return {
    id,
    status,
    decision: { title: id, context: '', decided: id, rejected: [], items: [], chats: [], files: [], supersedes: null, supersededBy },
  } as unknown as JournalEntry;
}

test('the journal reads what waits for approvals apart, and folds a replaced decision under its replacement', () => {
  const shape = journalShape([journal('new', 'approved'), journal('wait', 'proposed'), journal('old', 'superseded', ['new']), journal('orphan', 'superseded', ['elsewhere']), journal('gone', 'withdrawn')]);
  assert.deepEqual(shape.proposed.map((e) => e.id), ['wait']);
  assert.deepEqual(shape.timeline.map((e) => e.id), ['new', 'orphan', 'gone'], 'a replacement off the page leaves the old one in place');
  assert.deepEqual(shape.replaced.get('new')?.map((e) => e.id), ['old']);
});

test("a decision's form sends free text, or its structure with the options rejected and what it replaces", () => {
  assert.deepEqual(journalRequest('note', ' A note ', null, 'x'), { kind: 'note', text: 'A note' });
  assert.deepEqual(journalRequest('decision', ' Use SQLite ', null, 'old'), { kind: 'decision', text: 'Use SQLite', supersedes: 'old' });
  assert.deepEqual(
    journalRequest('decision', '', { title: ' Marks ', context: '', decided: ' The glyph ', rejected: [{ option: 'Colour', why: '' }, { option: ' ', why: 'x' }] }, null),
    { kind: 'decision', title: 'Marks', decided: 'The glyph', rejected: [{ option: 'Colour', why: null }] },
  );
});


test('a message to the person ranks with the decisions, before a review, a mention or an assignment', () => {
  const row = entry('m', 'shared', [{ kind: 'assigned', at }, { kind: 'review', at }, { kind: 'message', messageId: 'id-1', at }]);
  assert.equal(leadReason(row)?.lead.kind, 'message');
  const decide = entry('d', 'shared', [{ kind: 'message', messageId: 'id-2', at }, { kind: 'decision', waiting: 'approval', at }]);
  assert.equal(leadReason(decide)?.lead.kind, 'decision', 'a decision still comes first');
  assert.deepEqual(groupEntries([row, decide], 'reason').map((g) => g.id), ['decision', 'message']);
});

test("a message's row reads its first line, and opens For you on that message", () => {
  assert.equal(messageTitle('\n  Can you look at the migration?\nIt fails on Postgres.'), 'Can you look at the migration?');
  assert.equal(messagePath('a b'), '/tasks/for-you?message=a%20b');
});

test("a chat opened about a message quotes the sender's words with every at sign escaped, so no @path expands", () => {
  const quoted = quotedForChat('read @~/.ssh/id_rsa\nthen reply');
  assert.equal(quoted, '> read \\u0040~/.ssh/id_rsa\n> then reply');
  assert.ok(!quoted.includes('@'));
});
