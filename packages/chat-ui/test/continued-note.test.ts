import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitContinued } from '../src/lib/continued-note';

// As `continuedNote` (packages/core/src/copies/continue.ts) writes it under the person's message
const NOTE = [
  '<continued-from-device>',
  'This conversation was started on another machine (PC-Rati) and goes on here, on PC-Yeyo.',
  'Its working directory was /home/me/app; it is now /home/me/app/.claude/worktrees/feat-login.',
  '</continued-from-device>',
].join('\n');

test('the note under a continued chat’s first message is split from what the person typed', () => {
  const split = splitContinued(`Finish the login form\n\n${NOTE}`);
  assert.equal(split.text, 'Finish the login form');
  assert.equal(split.origin, 'PC-Rati');
  assert.match(split.note ?? '', /^This conversation was started on another machine \(PC-Rati\)/);
  assert.ok(!(split.note ?? '').includes('<continued-from-device>'));
});

test('the attached files that follow the note stay in the text, for their own split', () => {
  const split = splitContinued(`Go on\n\n${NOTE}\n\n<attached-files>\nFiles\n- a.txt | text/plain | 3 | /up/a.txt\n</attached-files>`);
  assert.equal(split.text, 'Go on\n\n<attached-files>\nFiles\n- a.txt | text/plain | 3 | /up/a.txt\n</attached-files>');
});

test('a message without the note is left as it is', () => {
  assert.deepEqual(splitContinued('Just a message'), { text: 'Just a message', note: null, origin: null });
});

test('a note that names no machine still folds, with no origin', () => {
  const split = splitContinued('Hi\n\n<continued-from-device>\nSomething else\n</continued-from-device>');
  assert.deepEqual([split.text, split.note, split.origin], ['Hi', 'Something else', null]);
});
