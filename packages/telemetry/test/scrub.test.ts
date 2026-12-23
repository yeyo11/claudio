import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECKED_AT_EGRESS, createScrubber, HOLE, MAX_MESSAGE, NO_FACTS } from '../src/index.ts';
import { sourceFacts } from './facts.ts';

const roots = ['/opt/claudio/dist'];

test('a message of ours keeps its words and loses its values', async () => {
  const scrub = createScrubber({ facts: await sourceFacts(), roots });
  const said: [string, string][] = [
    ["ENOENT: no such file or directory, open '/home/zoraida/x.json'", "ENOENT: no such file or directory, open '<path>'"],
    ['guards: the sweep of the guard folder failed: database is locked', 'guards: the sweep of the guard folder failed: database is locked'],
    ['connect ECONNREFUSED 192.168.1.20:8797', 'connect ECONNREFUSED <ip>'],
    ['port 8797 is taken; listening on one the operating system picks instead', 'port <n> is taken; listening on one the operating system picks instead'],
    ['fetch failed', 'fetch failed'],
    // The failure of 0.24.0, whose whole meaning is the module's name
    ['Dynamic require of "node:fs" is not supported', 'Dynamic require of "node:fs" is not supported'],
    ['Dynamic require of "quillberg" is not supported', 'Dynamic require of "<w>" is not supported'],
    ["Cannot find module '/opt/claudio/dist/harness.mjs' imported from /opt/claudio/dist/server.mjs", "Cannot find module 'app:///harness.mjs' imported from app:///server.mjs"],
    // Wrapped twice, with the class of the inner error printed before its message
    ['unhandled promise rejection, the process goes on: Error: EACCES: permission denied, stat "/srv/x"\n    at run (/srv/x.js:1:1)', 'unhandled promise rejection, the process goes on: Error: EACCES: permission denied, stat "<path>"'],
    ['quillberg: database is locked', '<w>: database is locked'],
  ];
  for (const [text, expected] of said) {
    assert.equal(scrub(text), expected);
    assert.equal(scrub(expected), expected, 'the server scrubs again what another process scrubbed');
  }
});

test('text that is not ours says nothing but its punctuation and small numbers', async () => {
  const scrub = createScrubber({ facts: await sourceFacts(), roots });
  assert.equal(scrub('Refactor the billing module, then run it 12 times (please)'), '<w>, <w> 12 <w> (<w>)');
  assert.equal(scrub('call +34 612 345 678 at 10:30'), '<w> +<n> <w> <n>');
  assert.equal(scrub('🔥 дело 修复 ok'), '<w>', 'symbols are dropped and every script is a word');
});

test('ordinary sentences keep none of their words, although Claudio uses the same ones', async () => {
  const scrub = createScrubber({ facts: await sourceFacts(), roots });
  for (const prompt of [
    'Please fix the login page, it is not working on mobile',
    'The user is not signed in when the session expires, look at the auth code',
    'the project is not a git repository so run git init and commit the files',
    'The server could not be started: the port is already in use',
    'Error: my plan is to sell the company',
    'Summarise the meeting: we decided to replace John: he is not good enough',
    'there is no way to know if the medicine is safe for the child',
    'no puedo entrar en la cuenta de mi hermana',
    'read-only',
    'budget',
  ]) {
    const left = scrub(prompt).replaceAll('<w>', '').match(/\p{L}+/gu) ?? [];
    assert.deepEqual(left.filter((word) => word !== 'Error'), [], prompt);
  }
});

test('a wording needs two words, and three when it opens with a value', () => {
  const facts = { ...NO_FACTS, templates: [`failed ${HOLE}`, `${HOLE} is empty`, `${HOLE} is not empty`, `chat ${HOLE} failed`, 'read-only'] };
  const scrub = createScrubber({ facts });
  assert.equal(scrub('failed exam'), '<w>');
  assert.equal(scrub('the fridge is empty'), '<w>');
  assert.equal(scrub('the fridge is not empty'), '<w> is not empty');
  assert.equal(scrub('chat abc failed'), 'chat <w> failed');
  assert.equal(scrub('read-only'), '<w>');
});

test('without facts every word is hidden', () => {
  assert.equal(createScrubber({ facts: NO_FACTS })("ENOENT: no such file or directory, open '/home/zoraida/x'"), "ENOENT: <w>, <w> '<path>'");
});

test("for a process that goes through the server, structure goes and wording stays, so the server's templates still match", async () => {
  const web = createScrubber({ facts: CHECKED_AT_EGRESS, roots: ['http://192.168.1.4:8797'] });
  const server = createScrubber({ facts: await sourceFacts(), roots });
  assert.equal(
    web('open "quillberg one" in /home/zoraida/x or https://a.example/z?k=1 as z@quillberg.example with ghp_abc 550e8400-e29b-41d4-a716-446655440000 {"a":1}'),
    'open "<str>" in <path> or <url> as <email> with <secret> <id> <json>',
  );
  assert.equal(web("can't open the user's file"), "can't open the user's file", 'an apostrophe opens no quote');
  assert.equal(web('at http://192.168.1.4:8797/assets/index-abc12345.js:1:20'), 'at app:///assets/index-abc12345.js');
  const message = "Cannot find module '/home/zoraida/x.mjs'";
  assert.equal(server(web(message)), server(message));
});

test('a long text is cut, and never inside a placeholder', () => {
  const scrub = createScrubber({ facts: NO_FACTS });
  for (let pad = 0; pad < 12; pad += 1) {
    const out = scrub(`${'!'.repeat(pad)}${'quillberg, '.repeat(500)}`);
    assert.ok(out.length <= MAX_MESSAGE);
    assert.deepEqual(out.replaceAll('<w>', '').match(/[<>\p{L}]/gu), null, out.slice(-20));
  }
});

test('a hostile text costs no more than its length', () => {
  const scrub = createScrubber({ facts: CHECKED_AT_EGRESS });
  for (const piece of ['/', 'a/', "'", '{"', '<', 'a.', '1:', '1 ', '::', 'a@', '-', 'sk-', '\\']) {
    const started = performance.now();
    scrub(piece.repeat(100_000));
    // Milliseconds when it is linear; a regular expression that backtracks takes minutes
    assert.ok(performance.now() - started < 2000, piece);
  }
});
