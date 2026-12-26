import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { normalizeMessage, type ChatScheduleEvent, type ContentBlock, type SentToAgent, type TranscriptEntry } from '@claudio/shared';
import { parseSync } from 'vite';
import type { Branch } from '../src/lib/chat-branches';
import { transcriptRows } from '../src/lib/chat-steps';
import { withRelays, type ListedRow } from '../src/lib/relay-rows';
import {
  activityKind,
  branchKind,
  callDelivery,
  callKind,
  callWrites,
  commandKind,
  commandSegments,
  commandWrites,
  currentTurn,
  exactTarget,
  isFolded,
  isNarration,
  liveActivity,
  OUTCOME_KEYS,
  pieceOf,
  STEP_TITLE_KEYS,
  stepRows,
  stepsRowOf,
  turnCommands,
  turnOf,
  visibleRows,
  type StepRow,
  type StepsContext,
  type StepsModel,
  type StepsRow,
} from '../src/lib/turn-steps';

// The steps model of docs/plans/chat-3d-steps.md §1.2-§1.6

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../src/lib');
const CORE_FIXTURES = resolve(HERE, '../../core/test/fixtures');

// ---------- builders ----------

let clock = Date.parse('2026-12-22T10:00:00.000Z');
const tick = () => new Date((clock += 1000)).toISOString();
let ids = 0;

const entry = (role: 'user' | 'assistant', blocks: ContentBlock[], over: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  uuid: `e${++ids}`,
  role,
  timestamp: tick(),
  model: null,
  isSidechain: false,
  parentToolUseId: null,
  blocks,
  ...over,
});
const say = (text: string, over: Partial<TranscriptEntry> = {}) => entry('assistant', [{ type: 'text', text }], over);
const person = (text: string) => entry('user', [{ type: 'text', text }]);
const think = (text: string) => entry('assistant', [{ type: 'thinking', text }]);
const use = (id: string, name: string, input: unknown = {}, over: Partial<TranscriptEntry> = {}) => entry('assistant', [{ type: 'tool_use', id, name, input }], over);
const result = (id: string, content = 'ok', isError = false, more: Partial<Extract<ContentBlock, { type: 'tool_result' }>> = {}, over: Partial<TranscriptEntry> = {}) =>
  entry('user', [{ type: 'tool_result', toolUseId: id, content, isError, ...more }], over);
/** A call and its result. */
const call = (id: string, name: string, input: unknown = {}, outcome: { error?: boolean; content?: string } = {}) => [use(id, name, input), result(id, outcome.content ?? 'ok', outcome.error ?? false)];
/** The CLI's compaction marker. */
const compacted = () => entry('user', [], { compaction: { part: 'boundary', trigger: 'auto', preTokens: null, postTokens: null, durationMs: null } });
const bash = (id: string, command: string, outcome: { error?: boolean; content?: string } = {}) => call(id, 'Bash', { command }, outcome);

const model = (entries: TranscriptEntry[], ctx: Partial<StepsContext> = {}): StepsModel => stepRows(transcriptRows(entries), { working: false, cwd: '/repo', ...ctx });
const stepsOf = (m: StepsModel): StepRow[] => m.rows.filter((row): row is StepRow => row.kind === 'turn-step');
const shape = (m: StepsModel) => stepsOf(m).map((step) => `${step.stepKind}:${step.calls.map((info) => info.call.id).join(',')}`);
const kinds = (m: StepsModel) => m.rows.map((row) => row.kind);

const fixture = (name: string): TranscriptEntry[] => JSON.parse(readFileSync(join(HERE, 'fixtures/turn-steps', name), 'utf8')) as TranscriptEntry[];

// ---------- §1.2 the kinds ----------

test('each tool of the table of §1.2 has its kind', () => {
  const table: Array<[string, unknown, string]> = [
    ['Read', {}, 'understand'],
    ['NotebookRead', {}, 'understand'],
    ['Grep', {}, 'understand'],
    ['Glob', {}, 'understand'],
    ['LS', {}, 'understand'],
    ['WebFetch', {}, 'understand'],
    ['WebSearch', {}, 'understand'],
    ['ToolSearch', {}, 'understand'],
    ['Skill', {}, 'understand'],
    ['TodoWrite', {}, 'understand'],
    ['TaskCreate', {}, 'understand'],
    ['TaskUpdate', {}, 'understand'],
    ['ListAgents', {}, 'understand'],
    ['ListPeers', {}, 'understand'],
    ['Edit', {}, 'build'],
    ['MultiEdit', {}, 'build'],
    ['Write', {}, 'build'],
    ['NotebookEdit', {}, 'build'],
    ['Agent', { subagent_type: 'qa' }, 'help'],
    ['Task', {}, 'help'],
    ['SendMessage', {}, 'help'],
    ['Workflow', {}, 'help'],
    ['mcp__mesh__mesh_send', {}, 'help'],
    ['mcp__mesh__mesh_post', {}, 'help'],
    // The private space between the person's own devices: its writes coordinate, they write no file
    ['mcp__claudio__own_read', {}, 'understand'],
    ['mcp__claudio__own_post', { text: 'x' }, 'help'],
    ['mcp__claudio__own_send', { toChat: 'c2', text: 'x' }, 'help'],
    ['mcp__claudio__own_claim', { topic: 'contract:types.ts' }, 'help'],
    ['mcp__claudio__own_release', { topic: 'contract:types.ts' }, 'help'],
    ['AskUserQuestion', {}, 'wait'],
    ['ExitPlanMode', {}, 'wait'],
    ['PushNotification', {}, 'deliver'],
    // A page fetched through the CLI's fetching subagent is still a fetch
    ['Agent', { subagent_type: 'web-fetch' }, 'understand'],
  ];
  for (const [name, input, kind] of table) assert.equal(callKind(name, input), kind, name);
});

test('the protocol kinds of another provider map as the table says', () => {
  for (const name of ['read', 'search', 'fetch', 'think']) assert.equal(callKind(name, {}), 'understand', name);
  for (const name of ['fileChange', 'edit', 'delete', 'move']) assert.equal(callKind(name, {}), 'build', name);
  // A protocol's command is classified by its command, as a Bash call is; it may come as a list of words
  assert.equal(callKind('commandExecution', { command: 'npm install' }), 'build');
  assert.equal(callKind('commandExecution', { command: ['npx', 'vitest', 'run'] }), 'test');
  assert.equal(callKind('execute', { command: 'cat README.md' }), 'understand');
  assert.equal(callKind('execute', {}), 'build');
});

test('an unknown tool is understand without a write verb and build with one, never a check or a delivery', () => {
  assert.equal(callKind('RemoteTrigger', {}), 'understand');
  assert.equal(callKind('CronCreate', {}), 'build');
  assert.equal(callKind('mcp__notes__kb_search_documents', {}), 'understand');
  assert.equal(callKind('mcp__notes__kb_add_document', {}), 'build');
  assert.equal(callKind('mcp__tracker__updateIssue', {}), 'build');
  assert.equal(callKind('mcp__browser__browser_navigate', {}), 'understand');
  // Only the tool's own last segment decides: a server named after a verb changes nothing
  assert.equal(callKind('mcp__create__list_things', {}), 'understand');
});

test('an MCP tool whose last segment is verify, test or check runs checks', () => {
  for (const name of ['mcp__queue__verify', 'mcp__ci__test', 'mcp__lint__check']) assert.equal(callKind(name, {}), 'test', name);
  assert.equal(callKind('mcp__queue__verify_status', {}), 'understand');
});

test('read-only commands understand, after cd, env and time, and every command of a chain must read', () => {
  for (const command of [
    'cat package.json',
    'head -n 20 src/a.ts',
    'tail -f log.txt',
    'less a',
    'ls -la',
    'tree src',
    'find . -name "*.ts"',
    'grep -rn spec src',
    'rg formatDate',
    'wc -l a b',
    'stat a',
    'file a',
    'du -sh .',
    'df -h',
    'pwd',
    'which node',
    'echo hello',
    'jq .name package.json',
    "sed -n '1,20p' a.ts",
    'git log --oneline -5',
    'git show HEAD',
    'git diff main',
    'git status --short',
    'git blame a.ts',
    'git branch -a',
    'git rev-parse HEAD',
    'git -C packages/core log',
    'cd packages/core && ls',
    'env FOO=1 cat a',
    'time ls',
    'FOO=1 cat a',
    'cat a | grep b | wc -l',
    'ls 2>/dev/null',
    'cat a 2>&1 | head',
  ])
    assert.equal(commandKind(command), 'understand', command);
  for (const command of ['cat a > b', 'echo x >> notes.md', 'sed -i s/a/b/ a.ts', 'find . -delete', 'ls && pnpm install', 'git checkout main', 'git reset --hard', 'npm install', 'mkdir -p src/x', 'rm -rf dist', ''])
    assert.equal(commandKind(command), 'build', command);
});

test('asking a program its version or help, or for a dry run, reads', () => {
  for (const command of ['node --version', 'python -V', 'pnpm --help', 'sluice init --dry-run', 'ls -la; cat README*; node --version', 'git push --dry-run'])
    assert.equal(commandKind(command, '/repo'), 'understand', command);
  for (const command of ['node --version > version.txt', 'node script.js --version', 'sluice init']) assert.equal(commandKind(command, '/repo'), 'build', command);
});

test("the files a shell command writes in the chat's folder", () => {
  const writes = (command: string, cwd: string | null = '/repo') => commandWrites(command, cwd).map((w) => `${w.path}${w.whole ? '' : ' (edit)'}`);
  // Redirections, a here-document into a file included; `>>` changes, `>` writes whole
  assert.deepEqual(writes("cat > hola.test.ts <<'E'\ntest\nE\ncat > src/hola.ts <<'E'\nx\nE\nnode --test"), ['/repo/hola.test.ts', '/repo/src/hola.ts']);
  assert.deepEqual(writes('echo x >> notes.md'), ['/repo/notes.md (edit)']);
  assert.deepEqual(writes('pnpm build &> build.log'), ['/repo/build.log']);
  assert.deepEqual(writes('ls 2>/dev/null > /dev/null'), []);
  // `tee`, `cp`/`mv` into the folder, `sed -i` and `touch`
  assert.deepEqual(writes('echo x | tee a.txt b.txt'), ['/repo/a.txt', '/repo/b.txt']);
  assert.deepEqual(writes('echo x | tee -a a.txt'), ['/repo/a.txt (edit)']);
  assert.deepEqual(writes('cp template.md docs/new.md'), ['/repo/docs/new.md']);
  assert.deepEqual(writes('mv old.ts -t src'), ['/repo/src']);
  assert.deepEqual(writes("sed -i 's/a/b/' a.ts b.ts"), ['/repo/a.ts (edit)', '/repo/b.ts (edit)']);
  assert.deepEqual(writes("sed -i.bak -e 's/a/b/' a.ts"), ['/repo/a.ts (edit)']);
  assert.deepEqual(writes("sed -n '1p' a.ts"), []);
  assert.deepEqual(writes('touch a.ts'), ['/repo/a.ts (edit)']);
  // `mkdir` makes room and the files after it are counted, `cd` followed
  assert.deepEqual(writes("mkdir -p src/x && cd src/x && cat > a.ts <<'E'\nx\nE"), ['/repo/src/x/a.ts']);
  // Once, whole if its first write was
  assert.deepEqual(writes('echo a > a.txt; echo b >> a.txt'), ['/repo/a.txt']);
  // Not counted: outside the folder, scratch folders, home, what the text cannot settle
  assert.deepEqual(writes('cat > /tmp/x.json; echo > /etc/hosts; cp a ~/b; echo > $OUT; echo > *.txt; cd $DIR && echo > a'), []);
  assert.deepEqual(writes('cp dist/app.zip /srv/releases/'), []);
  // Without the folder, relative paths are kept as written
  assert.deepEqual(writes('echo x > a.txt', null), ['a.txt']);
  // Through the tools too
  assert.deepEqual(callWrites('Write', { file_path: '/repo/a.ts' }, '/repo'), [{ path: '/repo/a.ts', whole: true }]);
  assert.deepEqual(callWrites('Edit', { file_path: 'a.ts' }, '/repo'), [{ path: '/repo/a.ts', whole: false }]);
  assert.deepEqual(callWrites('Read', { file_path: '/repo/a.ts' }, '/repo'), []);
  // What writes keeps its kind: writing builds; writing and then checking is a check
  assert.equal(commandKind("cat > a.ts <<'E'\nx\nE", '/repo'), 'build');
  assert.equal(commandKind("cat > a.ts <<'E'\nx\nE\nnode --test", '/repo'), 'test');
});

test('a build step that wrote through the shell counts the files, and says it wrote them', () => {
  const [step] = stepsOf(model([person('go'), ...bash('b1', "cat > a.ts <<'E'\nx\nE\ncat > b.ts <<'E'\ny\nE"), say('Done.')]));
  assert.equal(step?.stepKind, 'build');
  assert.deepEqual(step?.title.counts, [{ noun: 'files', count: 2 }]);
  assert.equal(step?.title.writes, 'whole');
  const [one] = stepsOf(model([person('go'), ...bash('b1', "sed -i 's/a/b/' src/a.ts"), say('Done.')]));
  assert.deepEqual(one?.title.target, { text: 'src/a.ts' });
  assert.equal(one?.title.writes, 'edit');
  // A command that writes nothing in the folder still counts as a command
  const [plain] = stepsOf(model([person('go'), ...bash('b1', 'pnpm install'), say('Done.')]));
  assert.deepEqual(plain?.title.counts, [{ noun: 'commands', count: 1 }]);
  assert.equal(plain?.title.writes, null);
});

test('commands matching the check lexicon are tests', () => {
  for (const command of [
    'pnpm test',
    'npm run test:unit',
    'pnpm --filter @x/y test',
    'npx vitest run',
    'jest --watch=false',
    'python -m pytest -q',
    'go test ./...',
    'cargo test',
    'npx playwright test',
    'sluice run e2e',
    'pnpm typecheck',
    'npx tsc --noEmit',
    'pnpm lint',
    'npx eslint .',
    'make check',
    'mvn verify',
    'node --test a.test.mjs',
    'cd packages/core && timeout 300 pnpm test',
    'pnpm build && pnpm spec',
  ])
    assert.equal(commandKind(command), 'test', command);
  // Paths, branches, the shell's own `test` and read-only programs are not checks
  for (const command of ['test -f a.txt', '[ -d src ]', 'mkdir test', 'git checkout test', 'grep -rn spec src', 'cat test/a.ts', 'ls e2e'])
    assert.notEqual(commandKind(command), 'test', command);
});

test('commits, pushes, pull requests and copies out of the folder deliver', () => {
  const table: Array<[string, string | null]> = [
    ['git commit -m "fix: a"', 'commit'],
    ['git add -A && git commit -m x', 'commit'],
    ['git push origin HEAD', 'push'],
    ['git commit -m x && git push', 'push'],
    ['gh pr create --fill', 'pullRequest'],
    ['glab mr create --fill', 'mergeRequest'],
    ['cp dist/app.zip /srv/releases/', 'copy'],
    ['mv build ../elsewhere', 'copy'],
    ['cp a.txt ~/Desktop/', 'copy'],
    ['cp -t /tmp/out a b', 'copy'],
    ['cp a.txt b.txt', null],
    ['cp a.txt /repo/sub/b.txt', null],
    ['mv a ./b', null],
  ];
  for (const [command, action] of table) {
    assert.equal(callDelivery('Bash', { command }, '/repo'), action, command);
    assert.equal(commandKind(command, '/repo'), action === null ? 'build' : 'deliver', command);
  }
  assert.equal(callDelivery('PushNotification', { message: 'done' }), 'notification');
  // Without the chat's folder an absolute destination cannot be judged
  assert.equal(commandKind('cp a /srv/b'), 'build');
});

test('the shell reading splits chains and skips here-document bodies', () => {
  assert.deepEqual(
    commandSegments('cd a && FOO="x y" pnpm test; echo \'a | b\' | wc -l').map((s) => s.words),
    [['cd', 'a'], ['FOO=x y', 'pnpm', 'test'], ['echo', 'a | b'], ['wc', '-l']],
  );
  const heredoc = commandSegments("cat > notes.md <<'EOF'\npnpm test\ngit push\nEOF\nls");
  assert.deepEqual(heredoc.map((s) => s.words), [['cat'], ['ls']]);
  assert.equal(heredoc[0]?.writes, true);
  assert.equal(commandKind("cat > notes.md <<'EOF'\npnpm test\nEOF"), 'build');
  assert.deepEqual(commandSegments('echo $(rm -rf x)').map((s) => s.words), [['echo', '$'], ['rm', '-rf', 'x']]);
});

// ---------- §1.3 grouping ----------

test('calls of the same kind share a step and a change of kind starts one', () => {
  const m = model([person('go'), ...call('r1', 'Read', { file_path: '/repo/a.ts' }), ...call('g1', 'Grep', { pattern: 'x' }), ...call('e1', 'Edit', { file_path: '/repo/a.ts' }), ...call('w1', 'Write', { file_path: '/repo/b.ts' }), ...call('a1', 'Agent', { description: 'd' })]);
  assert.deepEqual(shape(m), ['understand:r1,g1', 'build:e1,w1', 'help:a1']);
});

test('a read joins a build, fix or test step, and a wait call joins nothing', () => {
  const m = model([
    person('go'),
    ...call('e1', 'Edit', { file_path: '/repo/a.ts' }),
    ...call('r1', 'Read', { file_path: '/repo/b.ts' }),
    ...bash('t1', 'pnpm test'),
    ...call('r2', 'Read', { file_path: '/repo/log' }),
    ...call('q1', 'AskUserQuestion', { questions: [] }),
    ...call('q2', 'AskUserQuestion', { questions: [] }),
    ...call('r3', 'Read', { file_path: '/repo/c.ts' }),
    ...call('h1', 'Agent', { description: 'x' }),
    ...call('r4', 'Read', { file_path: '/repo/d.ts' }),
  ]);
  assert.deepEqual(shape(m), ['build:e1,r1', 'test:t1,r2', 'wait:q1', 'wait:q2', 'understand:r3', 'help:h1', 'understand:r4']);
});

test('a build after a failed check is a fix until a check passes', () => {
  const m = model([
    person('go'),
    ...bash('t1', 'pnpm test', { error: true }),
    ...call('r1', 'Read', { file_path: '/repo/log' }),
    ...call('e1', 'Edit', { file_path: '/repo/a.ts' }),
    ...call('e2', 'Edit', { file_path: '/repo/b.ts' }),
    ...call('g1', 'Grep', { pattern: 'x' }),
    ...call('e3', 'Edit', { file_path: '/repo/c.ts' }),
    ...bash('t2', 'pnpm test'),
    ...call('e4', 'Edit', { file_path: '/repo/d.ts' }),
  ]);
  assert.deepEqual(shape(m), ['test:t1,r1', 'fix:e1,e2,g1,e3', 'test:t2', 'build:e4']);
  // A failed check of an earlier turn does not make the next turn's build a fix
  const next = model([person('go'), ...bash('t1', 'pnpm test', { error: true }), say('It fails, and I need to know which way to go.'), person('Fix it'), ...call('e1', 'Edit', { file_path: '/repo/a.ts' })]);
  assert.deepEqual(shape(next), ['test:t1', 'build:e1']);
});

test('a fix is decided by the results that came before the call, never by a later one', () => {
  // A check and an edit sent together: the edit is made before the check's failure is known
  const t = use('t1', 'Bash', { command: 'pnpm test' });
  const e = use('e1', 'Edit', { file_path: '/repo/a.ts' });
  const m = model([person('go'), t, e, result('t1', 'fail', true), result('e1')]);
  assert.deepEqual(shape(m), ['test:t1', 'build:e1']);
});

test('text, a sidechain, a compaction and a person split steps, and thinking stays in its step', () => {
  const m = model([
    person('go'),
    think('first'),
    ...call('r1', 'Read', { file_path: '/repo/a.ts' }),
    think('then'),
    ...call('e1', 'Edit', { file_path: '/repo/a.ts' }),
    say('Done reading.'),
    ...call('r2', 'Read', { file_path: '/repo/b.ts' }),
    use('r3', 'Read', { file_path: '/repo/c.ts' }, { isSidechain: true }),
    result('r3', 'ok', false, {}, { isSidechain: true }),
    compacted(),
    ...call('r4', 'Read', { file_path: '/repo/d.ts' }),
  ]);
  assert.deepEqual(shape(m), ['understand:r1', 'build:e1', 'understand:r2', 'understand:r3', 'understand:r4']);
  const [first, second] = stepsOf(m);
  assert.deepEqual(first?.parts.map((p) => p.kind), ['thinking', 'call', 'thinking']);
  assert.deepEqual(second?.parts.map((p) => p.kind), ['call']);
  // A run made only of thinking stays a row of its own, with no piece
  const alone = model([person('go'), think('hmm'), say('Nothing to do.')]);
  assert.deepEqual(kinds(alone), ['entry', 'entry', 'entry']);
});

test('a result whose call is on a page not read yet is a lone row, with no piece', () => {
  const m = model([result('old', 'from before'), ...call('r1', 'Read', { file_path: '/repo/a.ts' }), say('Read it.')], { earlier: true });
  assert.deepEqual(kinds(m), ['turn-lone', 'turn-step', 'entry']);
  const lone = m.rows[0];
  assert.ok(lone?.kind === 'turn-lone');
  assert.equal(lone.parts.length, 1);
});

test('a guard-blocked call stays in its step, which says it is blocked', () => {
  const m = model([person('go'), ...call('r1', 'Read', { file_path: '/repo/a.ts' }), ...call('r2', 'Read', { file_path: '/repo/.env' }, { error: true, content: 'PreToolUse:Read hook error: [x]: Claudio guard blocked this (secrets): reading .env' }), ...call('r3', 'Read', { file_path: '/repo/b.ts' }), say('I could not read the secrets file.')]);
  const [step] = stepsOf(m);
  assert.deepEqual(shape(m), ['understand:r1,r2,r3']);
  assert.equal(step?.blocked, true);
  assert.equal(step?.state, 'done');
  assert.equal(step?.facts.failedCalls, 1);
  const turn = m.turns[0];
  assert.equal(turn?.blocked, true);
  assert.equal(turn?.foldable, true);
  assert.equal(turn?.foldedByDefault, false);
});

// ---------- §1.3 the prefix property, over every recording ----------

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** The transcript a recording holds, read the way the server reads one: each line through `normalizeMessage`. */
function recorded(path: string): TranscriptEntry[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line) => {
      if (!line.trim()) return [];
      try {
        const entry = normalizeMessage(JSON.parse(line));
        return entry ? [entry] : [];
      } catch {
        return [];
      }
    });
}

const recordings = (): Array<{ name: string; entries: TranscriptEntry[] }> => [
  ...walk(CORE_FIXTURES)
    .filter((path) => path.endsWith('.jsonl'))
    .map((path) => ({ name: path.slice(CORE_FIXTURES.length + 1), entries: recorded(path) }))
    .filter(({ entries }) => entries.some((e) => e.blocks.some((b) => b.type === 'tool_use'))),
  ...readdirSync(join(HERE, 'fixtures/turn-steps')).map((name) => ({ name, entries: fixture(name) })),
];

test('the recordings hold enough calls to test the property on', () => {
  const all = recordings();
  assert.ok(all.length >= 20, `${all.length} recordings`);
  assert.ok(all.reduce((n, r) => n + r.entries.length, 0) > 500);
});

test('the steps of every prefix are the steps of the whole, the last one maybe shorter (§1.3)', () => {
  for (const { name, entries } of recordings()) {
    const whole = shape(model(entries));
    for (let k = 1; k <= entries.length; k++) {
      const part = shape(model(entries.slice(0, k), { working: true }));
      assert.ok(part.length <= whole.length, `${name} @${k}: more steps than the whole`);
      part.forEach((step, i) => {
        if (i < part.length - 1) assert.equal(step, whole[i], `${name} @${k}: step ${i} changed`);
        else {
          const [kind, calls] = step.split(':');
          const [wholeKind, wholeCalls] = (whole[i] ?? '').split(':');
          assert.equal(kind, wholeKind, `${name} @${k}: the last step changed kind`);
          assert.ok(wholeCalls?.startsWith(calls ?? '\0'), `${name} @${k}: the last step is not a start of the whole's`);
        }
      });
    }
  }
});

test('the same input gives deep-equal output, and unchanged rows come back as the same objects', () => {
  for (const { name, entries } of recordings()) {
    const rows = transcriptRows(entries);
    assert.deepEqual(stepRows(rows, { working: false }), stepRows(rows, { working: false }), name);
  }
  const entries = fixture('fix-and-commit.json');
  const cut = entries.length - 3;
  const firstRows = transcriptRows(entries.slice(0, cut));
  const first = stepRows(firstRows, { working: true, cwd: '/repo' });
  // The same rows again: the very same model
  const again = stepRows(firstRows, { working: true, cwd: '/repo', previous: first });
  assert.equal(again.rows, first.rows);
  assert.equal(again.turns, first.turns);
  // More of the transcript: the first turn ended when the person spoke again, so every one of its rows, its turn and its fold are the objects they were
  const grown = stepRows(transcriptRows(entries, firstRows), { working: true, cwd: '/repo', previous: first });
  for (const row of first.rows) assert.equal(grown.rows.find((other) => other.key === row.key), row, row.key);
  assert.equal(grown.turns[0], first.turns[0]);
  // The new turn is the one being worked on: its step and its prose, and no fold yet
  assert.equal(grown.rows.length, first.rows.length + 2);
  assert.equal(grown.turns[1]?.live, true);
});

// ---------- §1.4 turns, narration and the fold ----------

test('the recorded turn: its steps, its narration, its answer and its fold', () => {
  const m = model(fixture('fix-and-commit.json'));
  assert.deepEqual(shape(m), ['understand:r1,g1', 'test:b1,r2', 'fix:e1', 'test:b2', 'deliver:b3', 'help:ag1']);
  assert.deepEqual(
    m.rows.map((row) => `${row.kind}:${row.key}`),
    [
      'entry:u0',
      'turn-fold:a1:r1:fold',
      'turn-step:a1:r1',
      'turn-say:a6',
      'turn-step:a7:b1',
      'turn-step:a7:e1',
      'turn-step:a7:b2',
      'turn-step:a7:b3',
      'entry:a17',
      'entry:u18',
      'turn-fold:a19:ag1:fold',
      'turn-step:a19:ag1',
      'entry:a21',
    ],
  );
  const [fixTurn, helpTurn] = m.turns;
  assert.equal(fixTurn?.steps, 5);
  // It fixed a file, checked it and committed: the file and the passing checks, above the commit
  assert.deepEqual(fixTurn?.outcome, { key: 'steps.outcome.changed', count: 1, checks: true });
  assert.deepEqual(fixTurn?.last, { kind: 'deliver', state: 'still' });
  assert.equal(fixTurn?.durationMs, 64_000);
  assert.equal(fixTurn?.foldedByDefault, true);
  assert.deepEqual(helpTurn?.outcome, { key: 'steps.outcome.delegated', count: 1 });
  // Folded, each turn keeps its fold row and its answer
  assert.deepEqual(
    visibleRows(m, new Map()).map((row) => row.key),
    ['u0', 'a1:r1:fold', 'a17', 'u18', 'a19:ag1:fold', 'a21'],
  );
  // Opened, everything is back, the fold row still there to close it again
  assert.equal(visibleRows(m, new Map([[fixTurn?.key ?? '', true], [helpTurn?.key ?? '', true]])), m.rows);
});

test('a turn ends at a person, a hint, a relay, a scheduled turn, another agent, a notice and a compaction', () => {
  const work = (id: string) => call(id, 'Read', { file_path: `/repo/${id}` });
  const boundaries: TranscriptEntry[] = [
    person('a person'),
    entry('user', [{ type: 'text', text: 'Claudio hint from the person: look at b' }]),
    entry('user', [{ type: 'text', text: 'from a peer' }], { origin: { kind: 'peer', from: 'agent-2' } }),
    entry('user', [{ type: 'text', text: '[Request interrupted by user]' }]),
  ];
  const entries = [...work('r0'), ...boundaries.flatMap((b, i) => [b, ...work(`r${i + 1}`)])];
  const rows: ListedRow[] = withRelays(
    transcriptRows(entries),
    [{ id: 'm1', agentId: 'agent-2', text: 'hello', at: new Date(clock + 500).toISOString() } satisfies SentToAgent],
    [{ id: 's1', at: new Date(clock + 600).toISOString(), kind: 'fired', source: 'cron', jobId: 'j', prompt: 'again', recurring: false } satisfies ChatScheduleEvent],
  );
  const more = transcriptRows([...work('r9')]);
  const m = stepRows([...rows, ...more], { working: false });
  assert.equal(m.turns.length, boundaries.length + 2);
  assert.ok(m.turns.every((turn) => turn.steps === 1));
});

test('narration is short prose between two steps; long prose splits the timeline and stays a message', () => {
  const long = `A plan in two parts.\n\n- first\n- second`;
  const m = model([
    person('go'),
    say('Let me look.'),
    ...call('r1', 'Read', { file_path: '/repo/a.ts' }),
    say('Now the tests.'),
    think('and a thought'),
    ...bash('t1', 'pnpm test'),
    say(long),
    ...call('e1', 'Edit', { file_path: '/repo/a.ts' }),
    say('Short answer.'),
  ]);
  assert.deepEqual(
    m.rows.map((row) => row.kind),
    ['entry', 'entry', 'turn-fold', 'turn-step', 'turn-say', 'turn-step', 'entry', 'turn-step', 'entry'],
  );
  const steps = stepsOf(m);
  assert.deepEqual(steps.map((step) => step.segment), [0, 0, 1]);
  // The thinking before the check sits in the check's step
  assert.deepEqual(steps[1]?.parts.map((part) => part.kind), ['thinking', 'call']);
  // Folded, prose that opens the turn, the long prose and the answer stay; narration and the steps go
  const shown = visibleRows(m, new Map()).map((row) => row.kind);
  assert.deepEqual(shown, ['entry', 'entry', 'turn-fold', 'entry', 'entry']);
});

test('what reads as narration', () => {
  const ok = (text: string) => isNarration(say(text));
  assert.equal(ok('Now the tests, with `pnpm test`.'), true);
  assert.equal(ok('x'.repeat(280)), true);
  assert.equal(ok('x'.repeat(281)), false);
  assert.equal(ok('one\n\ntwo'), false);
  assert.equal(ok('- a list'), false);
  assert.equal(ok('1. a list'), false);
  assert.equal(ok('# heading'), false);
  assert.equal(ok('| a | b |'), false);
  assert.equal(ok('```\ncode\n```'), false);
  assert.equal(isNarration(entry('assistant', [{ type: 'image', mediaType: 'image/png' }])), false);
});

test('the outcome is the first rule that applies', () => {
  const outcome = (entries: TranscriptEntry[]) => model([person('go'), ...entries, say('Done.')]).turns[0]?.outcome;
  assert.deepEqual(outcome([...call('e1', 'Edit', { file_path: '/repo/a' }), ...bash('t1', 'pnpm test', { error: true })]), { key: 'steps.outcome.failedCheck' });
  assert.deepEqual(outcome([...call('e1', 'Edit', { file_path: '/repo/a' }), ...call('e2', 'Write', { file_path: '/repo/b' }), ...call('e3', 'Edit', { file_path: '/repo/a' }), ...call('e4', 'Edit', { file_path: '/repo/c' }, { error: true })]), {
    key: 'steps.outcome.changed',
    count: 2,
    checks: false,
  });
  assert.deepEqual(outcome([...bash('c1', 'git commit -m x')]), { key: 'steps.outcome.delivered', deliver: 'commit', checks: false });
  assert.deepEqual(outcome([...bash('c1', 'gh pr create --fill')]), { key: 'steps.outcome.delivered', deliver: 'pullRequest', checks: false });
  assert.deepEqual(outcome([...call('a1', 'Agent', { subagent_type: 'qa', description: 'x' }), ...call('a2', 'Agent', { subagent_type: 'developer', description: 'y' }), ...call('a3', 'SendMessage', { to: 'qa' })]), {
    key: 'steps.outcome.delegated',
    count: 2,
  });
  assert.deepEqual(outcome([...call('r1', 'Read', { file_path: '/repo/a' }), ...call('r2', 'Read', { file_path: '/repo/a' }), ...call('w1', 'WebFetch', { url: 'https://example.com/x' }), ...bash('b1', 'npm install')]), {
    key: 'steps.outcome.lookedInto',
    count: 2,
  });
});

test('a turn is titled by what it achieved, not by its first or smallest step', () => {
  const outcome = (entries: TranscriptEntry[], ctx: Partial<StepsContext> = {}) => model([person('go'), ...entries, say('Done.')], ctx).turns.at(-1)?.outcome;
  // Files written whole that nothing on the page touched before are created; the checks after them are said
  assert.deepEqual(outcome([...call('w1', 'Write', { file_path: '/repo/a.ts' }), ...bash('t1', 'pnpm test')]), { key: 'steps.outcome.created', count: 1, checks: true });
  // Read first, or edited in place: changed
  assert.deepEqual(outcome([...call('r1', 'Read', { file_path: '/repo/a.ts' }), ...call('w1', 'Write', { file_path: '/repo/a.ts' })]), { key: 'steps.outcome.changed', count: 1, checks: false });
  assert.deepEqual(outcome([...call('w1', 'Write', { file_path: '/repo/a.ts' }), ...call('e1', 'Edit', { file_path: '/repo/b.ts' })]), { key: 'steps.outcome.changed', count: 2, checks: false });
  // A file an earlier turn touched, or that may be on a page not read yet, is never said to be created
  const twice = model([person('a'), ...call('r1', 'Read', { file_path: '/repo/a.ts' }), say('Read.'), person('b'), ...call('w1', 'Write', { file_path: '/repo/a.ts' }), say('Done.')]);
  assert.deepEqual(twice.turns.at(-1)?.outcome, { key: 'steps.outcome.changed', count: 1, checks: false });
  assert.deepEqual(outcome([...call('w1', 'Write', { file_path: '/repo/a.ts' })], { earlier: true }), { key: 'steps.outcome.changed', count: 1, checks: false });
  // Files beat a delivery; a delivery carries the checks too
  assert.deepEqual(outcome([...call('e1', 'Edit', { file_path: '/repo/a.ts' }), ...bash('t1', 'pnpm test'), ...bash('c1', 'git commit -m x')]), { key: 'steps.outcome.changed', count: 1, checks: true });
  assert.deepEqual(outcome([...bash('t1', 'pnpm test'), ...bash('c1', 'git push')]), { key: 'steps.outcome.delivered', deliver: 'push', checks: true });
  // A fix with no file to count, then checks alone, beat reading
  assert.deepEqual(outcome([...bash('t1', 'pnpm test', { error: true }), ...bash('i1', 'pnpm install'), ...bash('t2', 'pnpm test')]), { key: 'steps.outcome.fixed', checks: true });
  assert.deepEqual(outcome([...call('r1', 'Read', { file_path: '/repo/a.ts' }), ...bash('t1', 'pnpm test')]), { key: 'steps.outcome.checked' });
  // A failed write counts no file
  assert.deepEqual(outcome([...call('w1', 'Write', { file_path: '/repo/a.ts' }, { error: true }), ...call('r1', 'Read', { file_path: '/repo/b.ts' })]), { key: 'steps.outcome.lookedInto', count: 1 });
});

test("the owner's trial: shell writes read as writes, and the turn folds under what it achieved", () => {
  // A real CLI transcript (docs/plans/chat-3d-steps.md §1.2, §1.4): a skill, `ls; cat README; node
  // --version`, `sluice init --dry-run`, then test and code written through here-documents and run
  // with `node --test`, failing first as TDD expects, then passing
  const cwd = '/work/prueba-pasos';
  const m = stepRows(transcriptRows(fixture('shell-writes-tdd.json')), { working: false, cwd });
  const steps = stepsOf(m);
  assert.deepEqual(
    steps.map((step) => `${step.stepKind}:${step.state}`),
    ['understand:done', 'test:failed', 'test:done'],
  );
  // Reading the folder and asking for versions and a dry run is reading, not "ran 2 commands"
  assert.deepEqual(steps[0]?.title.counts, [
    { noun: 'tools', count: 1 },
    { noun: 'commands', count: 2 },
  ]);
  // The checks that wrote their files first name those files
  assert.deepEqual(steps[1]?.title, { key: 'steps.test.failed', target: null, counts: [{ noun: 'files', count: 2 }], runs: 1, deliver: null, writes: 'whole' });
  assert.deepEqual(steps[2]?.title, { key: 'steps.test.done', target: { text: 'hola.ts' }, counts: [{ noun: 'files', count: 1 }], runs: 1, deliver: null, writes: 'whole' });
  assert.deepEqual(
    steps[1]?.calls.map((info) => info.writes),
    [[{ path: `${cwd}/hola.test.ts`, whole: true }, { path: `${cwd}/hola.ts`, whole: true }]],
  );
  const turn = m.turns.find((one) => one.steps > 0);
  assert.ok(turn);
  assert.deepEqual(turn.outcome, { key: 'steps.outcome.created', count: 2, checks: true });
  assert.equal(turn.steps, 3);
  assert.equal(turn.foldable, true);
  assert.equal(Math.round((turn.durationMs ?? 0) / 1000), 12);
});

test('turns that stay open, and turns with no fold', () => {
  const turn = (entries: TranscriptEntry[], ctx: Partial<StepsContext> = {}) => model(entries, ctx).turns.at(-1);
  const failed = turn([person('go'), ...bash('t1', 'pnpm test', { error: true }), say('It fails.')]);
  assert.equal(failed?.failed, true);
  assert.equal(failed?.foldable, false);
  const interrupted = turn([person('go'), use('r1', 'Read', { file_path: '/repo/a' })]);
  assert.equal(interrupted?.interrupted, true);
  assert.equal(interrupted?.foldable, false);
  // Interrupted while writing: the CLI's notice right after the turn says so
  const cut = model([person('go'), ...call('r1', 'Read', { file_path: '/repo/a' }), say('Halfway'), person('[Request interrupted by user]')]).turns[0];
  assert.equal(cut?.interrupted, true);
  assert.equal(cut?.foldable, false);
  const partial = turn([...call('r1', 'Read', { file_path: '/repo/a' }), say('Done.')], { earlier: true });
  assert.equal(partial?.partial, true);
  assert.equal(partial?.outcome, null);
  assert.equal(partial?.foldable, false);
  // The same rows with the whole transcript held: a whole turn
  assert.equal(turn([...call('r1', 'Read', { file_path: '/repo/a' }), say('Done.')])?.foldable, true);
  const live = turn([person('go'), ...call('r1', 'Read', { file_path: '/repo/a' })], { working: true });
  assert.equal(live?.live, true);
  assert.equal(live?.foldable, false);
  // A turn with no step has nothing to fold
  assert.equal(turn([person('go'), say('Hello.')])?.foldable, false);
});

test('a step that sent a message to another agent stays on screen when its turn folds', () => {
  const m = model([
    person('go'),
    ...call('r1', 'Read', { file_path: '/repo/a.ts' }),
    ...call('m1', 'mcp__claudio__mesh_send', { to: 'person-1', text: 'Can you release it?' }),
    say('Asked Rubén.'),
  ]);
  assert.deepEqual(shape(m), ['understand:r1', 'help:m1']);
  const [turn] = m.turns;
  assert.equal(turn?.foldable, true);
  const [read, sent] = stepsOf(m);
  assert.equal(turn?.hidden.includes(read?.key ?? ''), true);
  assert.equal(turn?.hidden.includes(sent?.key ?? ''), false);
  const shown = visibleRows(m, new Map()).map((row) => `${row.kind}:${row.key}`);
  assert.ok(shown.includes(`turn-step:${sent?.key}`), `the step with the message is shown (${shown.join(', ')})`);
  assert.ok(!shown.includes(`turn-step:${read?.key}`), 'the read folds away');
  // A turn that only sent messages has nothing to fold, so it has no fold row
  const only = model([person('go'), ...call('s1', 'SendMessage', { to: 'qa', message: 'Review it.' }), say('Sent.')]);
  assert.equal(only.turns[0]?.foldable, false);
  assert.ok(!kinds(only).includes('turn-fold'));
  // Another server's tool of the same name is a message too: the server is never matched by its prefix
  assert.equal(model([person('go'), ...call('x1', 'mcp__other__mesh_send', {}), say('Sent.')]).turns[0]?.foldable, false);
  // A message to another of the person's own chats, through the private space, is words sent to someone too
  const own = model([person('go'), ...call('r1', 'Read', { file_path: '/repo/a.ts' }), ...call('o1', 'mcp__claudio__own_send', { toChat: 'c2', text: 'Done with types.ts' }), say('Told them.')]);
  assert.deepEqual(shape(own), ['understand:r1', 'help:o1']);
  assert.equal(own.turns[0]?.hidden.includes(stepsOf(own)[1]?.key ?? ''), false);
  // A mesh wake carries no words, so it folds like any step
  assert.equal(model([person('go'), ...call('w1', 'mcp__claudio__mesh_wake', {}), say('Woken.')]).turns[0]?.foldable, true);
});

test('the fold state is the person’s, over the default', () => {
  const m = model(fixture('fix-and-commit.json'));
  const first = m.turns[0];
  assert.ok(first);
  assert.equal(isFolded(first, new Map()), true);
  assert.equal(isFolded(first, new Map([[first.key, true]])), false);
  assert.equal(isFolded(first, new Map([[first.key, false]])), true);
});

test('a search hit maps to its row and its turn', () => {
  const entries = fixture('fix-and-commit.json');
  const m = model(entries);
  const byId = (uuid: string) => entries.find((e) => e.uuid === uuid) as TranscriptEntry;
  assert.equal(stepsRowOf(m, byId('u8'))?.key, 'a7:b1');
  assert.equal(turnOf(m, byId('u8'))?.key, 'a1:r1');
  assert.equal(turnOf(m, byId('a17'))?.key, 'a1:r1');
  assert.equal(turnOf(m, byId('a6'))?.key, 'a1:r1');
  assert.equal(turnOf(m, byId('a21'))?.key, 'a19:ag1');
  assert.equal(turnOf(m, byId('u0')), undefined);
});

// ---------- §1.5 titles ----------

test('one target is named, several are counted by noun', () => {
  const [one, several, test2, deliver] = stepsOf(
    model([
      person('go'),
      ...call('r1', 'Read', { file_path: '/repo/CHANGELOG.md' }),
      say('Now more.'),
      ...call('r2', 'Read', { file_path: '/repo/a.ts' }),
      ...call('r3', 'Read', { file_path: '/repo/b.ts' }),
      ...call('r4', 'Read', { file_path: '/repo/b.ts' }),
      use('r5', 'Read', { file_path: '/repo/shot.png' }),
      result('r5', '', false, { media: [{ index: 0, mediaType: 'image/png', sizeBytes: 10 }] }),
      use('r6', 'Read', { file_path: '/repo/doc' }),
      result('r6', '', false, { media: [{ index: 0, mediaType: 'application/pdf', sizeBytes: 10 }] }),
      ...call('g1', 'Grep', { pattern: 'x' }),
      ...call('g2', 'WebSearch', { query: 'y' }),
      ...call('f1', 'WebFetch', { url: 'https://example.com/a' }),
      ...bash('b1', 'ls'),
      ...call('s1', 'Skill', { skill: 'x' }),
      ...bash('t1', 'pnpm test', { error: true }),
      ...bash('t2', 'pnpm test'),
      say('Committing.'),
      ...bash('c1', 'git commit -m x'),
      ...bash('c2', 'git push'),
      say('Done.'),
    ]),
  );
  assert.deepEqual(one?.title, { key: 'steps.understand.done', target: { text: 'CHANGELOG.md' }, counts: [{ noun: 'files', count: 1 }], runs: null, deliver: null, writes: null });
  assert.equal(several?.title.target, null);
  assert.deepEqual(several?.title.counts, [
    { noun: 'files', count: 2 },
    { noun: 'images', count: 1 },
    { noun: 'pdfs', count: 1 },
    { noun: 'searches', count: 2 },
    { noun: 'pages', count: 1 },
    { noun: 'commands', count: 1 },
    { noun: 'tools', count: 1 },
  ]);
  assert.deepEqual(test2?.title, { key: 'steps.test.done', target: { text: 'pnpm test' }, counts: [{ noun: 'checks', count: 2 }], runs: 2, deliver: null, writes: null });
  assert.equal(deliver?.title.key, 'steps.deliver.done');
  assert.equal(deliver?.title.deliver, 'push');
});

test('a step counts only the calls of its own kind, and its facts say what failed', () => {
  const [build] = stepsOf(model([person('go'), ...call('e1', 'Edit', { file_path: '/repo/a.ts' }), ...call('r1', 'Read', { file_path: '/repo/b.ts' }, { error: true }), ...call('r2', 'Read', { file_path: '/repo/c.ts' }), say('Done.')]));
  assert.deepEqual(build?.title.counts, [{ noun: 'files', count: 1 }]);
  assert.deepEqual(build?.title.target, { text: 'a.ts' });
  assert.equal(build?.state, 'done');
  assert.deepEqual(build?.facts, { durationMs: 5000, calls: 3, failedCalls: 1 });
});

test('every title and outcome key is listed for the locale files', () => {
  assert.equal(STEP_TITLE_KEYS.length, 7 * 4 + 1);
  assert.ok(STEP_TITLE_KEYS.includes('steps.fix.interrupted'));
  assert.ok(STEP_TITLE_KEYS.includes('steps.permission'));
  assert.equal(OUTCOME_KEYS.length, 8);
});

test('the live sub-line names the call being worked on', () => {
  const m = model([person('go'), ...call('r1', 'Read', { file_path: '/repo/a.ts' }), use('r2', 'Read', { file_path: '/repo/packages/core/src/chats.ts' })], { working: true });
  const [step] = stepsOf(m);
  assert.equal(step?.state, 'live');
  assert.equal(step?.title.key, 'steps.understand.live');
  assert.equal(step?.current?.id, 'r2');
  const activity = liveActivity(step as StepRow, '/repo');
  assert.equal(activity?.kind, 'tool');
  assert.equal(activity?.tool, 'Read');
  assert.equal(activity?.target, 'packages/core/src/chats.ts');
  assert.equal(activity?.since, step?.calls[1]?.at);
  assert.deepEqual(pieceOf(step as StepRow), { kind: 'understand', state: 'live' });
  // Nothing is live once the chat stopped
  const [done] = stepsOf(model([person('go'), ...call('r1', 'Read', { file_path: '/repo/a.ts' })]));
  assert.equal(liveActivity(done as StepRow), null);
});

// ---------- §1.6 the cases ----------

test('a subagent is a help step, and its own transcript is one sidechain turn', () => {
  const m = model([person('go'), ...call('a1', 'Agent', { description: 'Review', subagent_type: 'qa' }), say('Reviewed.')]);
  assert.deepEqual(shape(m), ['help:a1']);
  assert.deepEqual(stepsOf(m)[0]?.title.counts, [{ noun: 'agents', count: 1 }]);
  const own = recorded(join(CORE_FIXTURES, 'agent-session/subagents/agent-a1b2c3d4e5f60718.jsonl'));
  assert.ok(own.every((e) => e.isSidechain));
  const sub = stepRows(transcriptRows(own), { working: false });
  assert.equal(sub.turns.length, 1);
  assert.equal(sub.turns[0]?.isSidechain, true);
});

test('a background command returns at once: its step is done', () => {
  const m = model([person('go'), use('b1', 'Bash', { command: 'pnpm dev', run_in_background: true }), result('b1', 'Command running in background with ID: bg-1', false, { detail: { kind: 'command', stderr: '', cwdReset: null, interrupted: false, backgroundTaskId: 'bg-1' } }), say('Started.')]);
  assert.equal(stepsOf(m)[0]?.state, 'done');
  assert.equal(stepsOf(m)[0]?.stepKind, 'build');
});

test('a workflow is a help step', () => {
  const m = model([person('go'), ...call('w1', 'Workflow', { script: 'x' }), say('Launched.')]);
  assert.deepEqual(shape(m), ['help:w1']);
  assert.deepEqual(stepsOf(m)[0]?.title.counts, [{ noun: 'workflows', count: 1 }]);
});

test('a permission prompt holds the live step in the wait state', () => {
  const m = model([person('go'), use('e1', 'Edit', { file_path: '/repo/a.ts' })], { working: true, waiting: new Set(['e1']) });
  const [step] = stepsOf(m);
  assert.equal(step?.state, 'waiting');
  assert.equal(step?.title.key, 'steps.permission');
  assert.deepEqual(pieceOf(step as StepRow), { kind: 'build', state: 'wait' });
  assert.equal(liveActivity(step as StepRow)?.kind, 'waiting');
  // Another call's prompt changes nothing
  assert.equal(stepsOf(model([person('go'), use('e1', 'Edit', { file_path: '/repo/a.ts' })], { working: true, waiting: new Set(['x']) }))[0]?.state, 'live');
});

test('an error in a call stays in its step; the step fails on a failed last call or a failed last run', () => {
  const states = (entries: TranscriptEntry[]) => stepsOf(model([person('go'), ...entries, say('Done.')])).map((step) => step.state);
  assert.deepEqual(states([...call('r1', 'Read', { file_path: '/a' }, { error: true }), ...call('r2', 'Read', { file_path: '/b' })]), ['done']);
  assert.deepEqual(states([...call('r1', 'Read', { file_path: '/a' }), ...call('r2', 'Read', { file_path: '/b' }, { error: true })]), ['failed']);
  // A test step is judged by its last run, whatever a read after it did
  assert.deepEqual(states([...bash('t1', 'pnpm test', { error: true }), ...call('r1', 'Read', { file_path: '/log' })]), ['failed']);
  assert.deepEqual(states([...bash('t1', 'pnpm test', { error: true }), ...bash('t2', 'pnpm test')]), ['done']);
  const [bad] = stepsOf(model([person('go'), ...bash('t1', 'pnpm test', { error: true }), say('Fails.')]));
  assert.deepEqual(pieceOf(bad as StepRow), { kind: 'test', state: 'bad' });
  assert.equal(bad?.title.key, 'steps.test.failed');
  const [good] = stepsOf(model([person('go'), ...bash('t1', 'pnpm test'), say('Passes.')]));
  assert.deepEqual(pieceOf(good as StepRow), { kind: 'test', state: 'ok' });
});

test('a compaction ends a turn, and each side is a turn of its own', () => {
  const m = model([
    person('go'),
    ...call('r1', 'Read', { file_path: '/a' }),
    compacted(),
    ...call('r2', 'Read', { file_path: '/b' }),
    say('Done.'),
  ]);
  assert.equal(m.turns.length, 2);
  assert.ok(kinds(m).includes('compaction'));
});

test('an interrupted turn: the call that never came back reads interrupted, its piece graphite', () => {
  const m = model([person('go'), ...call('r1', 'Read', { file_path: '/a' }), use('e1', 'Edit', { file_path: '/repo/a.ts' })]);
  const [read, edit] = stepsOf(m);
  assert.equal(read?.state, 'done');
  assert.equal(edit?.state, 'interrupted');
  assert.equal(edit?.title.key, 'steps.build.interrupted');
  assert.deepEqual(pieceOf(edit as StepRow), { kind: 'build', state: 'still' });
  // Its commands say so too
  const turn = currentTurn(m);
  assert.ok(turn);
  assert.deepEqual(
    turnCommands(m, turn).flatMap((group) => group.calls.map((c) => c.outcome)),
    ['ok', 'interrupted'],
  );
});

test('a resumed turn is a new turn: the resume prompt ends the one before', () => {
  const m = model([person('go'), use('r1', 'Read', { file_path: '/a' }), person('continue'), ...call('r2', 'Read', { file_path: '/a' }), say('Done.')]);
  assert.equal(m.turns.length, 2);
  assert.equal(m.turns[0]?.interrupted, true);
  assert.equal(m.turns[1]?.foldable, true);
});

test('history paging: a turn whose start is on a page not read yet has no summary and no fold', () => {
  const entries = fixture('fix-and-commit.json').slice(4);
  const m = stepRows(transcriptRows(entries), { working: false, earlier: true, cwd: '/repo' });
  assert.equal(m.turns[0]?.partial, true);
  assert.equal(m.turns[0]?.outcome, null);
  assert.ok(!m.rows.some((row) => row.kind === 'turn-fold' && row.turn === m.turns[0]));
  // The turns after it are whole
  assert.equal(m.turns[1]?.foldable, true);
});

test('a very long turn: one row per step, and streaming one more call keeps every other step', () => {
  const entries: TranscriptEntry[] = [person('go')];
  for (let i = 0; i < 300; i++) {
    entries.push(...call(`r${i}`, 'Read', { file_path: `/repo/${i}` }));
    entries.push(say(`Read ${i}.`));
  }
  const rows = transcriptRows(entries);
  const first = stepRows(rows, { working: true });
  assert.equal(stepsOf(first).length, 300);
  const more = [...entries, use('last', 'Read', { file_path: '/repo/last' })];
  const next = stepRows(transcriptRows(more, rows), { working: true, previous: first });
  const kept = stepsOf(next).filter((step) => first.rows.includes(step));
  assert.equal(kept.length, 300);
});

test('another device’s chat, read from a copy: nothing is live, the last open step reads interrupted', () => {
  const m = model([person('go'), ...call('r1', 'Read', { file_path: '/a' }), use('b1', 'Bash', { command: 'pnpm build' })], { working: false });
  assert.equal(stepsOf(m).at(-1)?.state, 'interrupted');
  assert.equal(m.turns[0]?.live, false);
});

test('another provider: protocol kinds group like the tools they stand for', () => {
  const m = model([
    person('go'),
    ...call('p1', 'read', { path: '/repo/a.ts' }),
    ...call('p2', 'search', { query: 'x' }),
    ...call('p3', 'fileChange', { path: '/repo/a.ts' }),
    ...call('p4', 'commandExecution', { command: 'cargo test' }),
    ...call('p5', 'other', {}),
    say('Done.'),
  ]);
  assert.deepEqual(shape(m), ['understand:p1,p2', 'build:p3', 'test:p4,p5']);
  assert.deepEqual(m.turns[0]?.outcome, { key: 'steps.outcome.changed', count: 1, checks: true });
});

// ---------- §1.7 the bar, §1.8 the commands ----------

test('a branch in the bar takes its kind from what it does now', () => {
  const branch = (over: Partial<Branch>): Pick<Branch, 'kind' | 'status' | 'activity' | 'command'> => ({ kind: 'agent', status: 'running', activity: null, command: null, ...over });
  const since = '2026-12-22T10:00:00.000Z';
  assert.equal(branchKind(branch({ kind: 'workflow' })), 'help');
  assert.equal(branchKind(branch({ kind: 'task', command: 'pnpm dev' })), 'build');
  assert.equal(branchKind(branch({ kind: 'task', command: 'pnpm test --watch' })), 'test');
  assert.equal(branchKind(branch({ status: 'waiting' })), 'wait');
  assert.equal(branchKind(branch({ activity: { kind: 'tool', tool: 'Edit', target: 'a.ts', since } })), 'build');
  assert.equal(branchKind(branch({ activity: { kind: 'tool', tool: 'Bash', target: 'pnpm typecheck', since } })), 'test');
  assert.equal(branchKind(branch({ activity: { kind: 'tool', tool: 'Grep', target: 'x', since } })), 'understand');
  assert.equal(branchKind(branch({ activity: { kind: 'thinking', since } })), 'understand');
  assert.equal(activityKind({ kind: 'waiting' }), 'wait');
  assert.equal(activityKind(null), 'understand');
});

test('the Activity list holds every call of the current turn, exact and uncut, under its step', () => {
  const longCommand = `pnpm --filter @claudio/core exec tsx --test ${'test/a-very-long-file-name.test.ts '.repeat(5).trim()}`;
  const m = model([
    person('go'),
    ...call('r1', 'Read', { file_path: '/repo/a.ts' }),
    ...call('f1', 'Agent', { subagent_type: 'web-fetch', description: 'Read the page', prompt: 'Fetch https://example.com/docs and summarise' }),
    ...bash('t1', longCommand, { error: true }),
    ...call('m1', 'mcp__notes__kb_search', { query: 'steps' }),
    ...call('m2', 'mcp__notes__kb_stats', { scope: 'all', deep: true }),
  ]);
  const turn = currentTurn(m);
  assert.ok(turn);
  const list = turnCommands(m, turn);
  assert.deepEqual(
    list.map((group) => [group.step.stepKind, group.calls.map((c) => [c.name, c.literal, c.outcome])]),
    [
      [
        'understand',
        [
          ['Read', '/repo/a.ts', 'ok'],
          ['Agent', 'https://example.com/docs', 'ok'],
        ],
      ],
      // Reading after a check is part of the check's step (§1.3)
      [
        'test',
        [
          ['Bash', longCommand, 'failed'],
          ['mcp__notes__kb_search', 'steps', 'ok'],
          ['mcp__notes__kb_stats', '{"scope":"all","deep":true}', 'ok'],
        ],
      ],
    ],
  );
  assert.ok(list[0]?.calls[0]?.at);
  assert.ok(list[0]?.calls[0]?.endedAt);
  assert.equal(exactTarget('Grep', { pattern: 'a.b', path: '/repo' }), 'a.b');
});

// ---------- the module stays pure ----------

interface ModuleNode {
  type: string;
  importKind?: string;
  exportKind?: string;
  source?: { value?: unknown } | null;
}

test('the module and everything it imports load no React and no i18n', () => {
  const seen = new Set<string>();
  const bad: string[] = [];
  const visitFile = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const program = parseSync(file, readFileSync(file, 'utf8'), { lang: 'ts' }).program as unknown as { body: ModuleNode[] };
    for (const node of program.body) {
      if (node.type !== 'ImportDeclaration' && node.type !== 'ExportNamedDeclaration' && node.type !== 'ExportAllDeclaration') continue;
      // A type-only import leaves nothing behind at run time
      if (node.importKind === 'type' || node.exportKind === 'type') continue;
      const source = node.source?.value;
      if (typeof source !== 'string') continue;
      if (/^(react|react-dom|i18next|react-i18next)(\/|$)/.test(source)) bad.push(`${file}: ${source}`);
      if (source.startsWith('.')) visitFile(resolve(dirname(file), `${source}.ts`));
    }
  };
  visitFile(join(SRC, 'turn-steps.ts'));
  assert.ok(seen.size > 1);
  assert.deepEqual(bad, []);
});

// Keeps the list of row kinds in one place for the view: every kind the model emits is one of these
test('the rows are the kinds the view draws', () => {
  const m = model(fixture('fix-and-commit.json'));
  const allowed: ReadonlyArray<StepsRow['kind']> = ['turn-step', 'turn-say', 'turn-lone', 'turn-fold', 'entry', 'compaction', 'relay', 'schedule'];
  assert.ok(m.rows.every((row) => allowed.includes(row.kind)));
});
