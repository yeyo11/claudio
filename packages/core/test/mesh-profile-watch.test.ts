import assert from 'node:assert/strict';
import { rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { ProfileLedger, ProfileWatcher, valueHash, WITHHELD, type ProfileWatcherOptions } from '../src/mesh/profile.ts';
import { account, canary, FakeMesh, readJson, shared, SWITCHES, writeJson, type Account } from './mesh-profile-harness.ts';

/*
 * The watcher of the default account's files (docs/mesh-profile.md, "No ping-pong"): a terminal change
 * becomes an operation; what was applied from another device is never read back as a new change;
 * what the CLI normalised goes back once, tagged `applied`; a path value changed here becomes this
 * device's override.
 */

const made: Account[] = [];
after(() => {
  for (const a of made) rmSync(a.root, { recursive: true, force: true });
});

function setup(tag: string, items: ReturnType<typeof shared>[], extra: Partial<ProfileWatcherOptions> = {}, cli: Parameters<typeof account>[1] = {}) {
  const a = account(tag, cli);
  made.push(a);
  const mesh = new FakeMesh({ items, switches: { ...SWITCHES } });
  const watcher = new ProfileWatcher({
    configDir: a.configDir,
    stateFile: a.stateFile,
    exec: a.exec,
    canary: () => canary(),
    home: a.home,
    path: a.bin,
    deviceId: 'dev-me',
    mesh,
    ledger: new ProfileLedger(),
    ...extra,
  });
  return { a, mesh, watcher };
}

test('what was applied from another device is not sent back, and a terminal change is', async () => {
  const { a, mesh, watcher } = setup('pingpong', [shared('file:CLAUDE.md', { text: 'from A\n' }, { op: 'a-1' })]);
  const report = await watcher.apply();
  assert.equal(report.results[0]?.outcome, 'applied');
  assert.equal((await watcher.publish()).writes.length, 0, 'the applied file is no change of this device');

  // The person edits it in a terminal `claude`
  writeFileSync(join(a.configDir, 'CLAUDE.md'), 'edited here\n');
  const { writes } = await watcher.publish();
  assert.deepEqual(writes, [{ item: 'file:CLAUDE.md', value: { text: 'edited here\n' }, scope: 'shared', base: 'a-1', origin: 'terminal' }]);

  // Its own operation comes back as the profile's winner: nothing to apply, nothing to send
  const again = await watcher.apply();
  assert.equal(again.results[0]?.outcome, 'unchanged');
  assert.equal((await watcher.publish()).writes.length, 0);
  assert.equal(mesh.writes.length, 1);
});

test("what the CLI normalised after an apply goes back once, tagged 'applied', and then rests", async () => {
  const { a, mesh, watcher } = setup('normalised', [shared('mcp:local', { command: 'node', args: ['s.js'] }, { op: 'a-1' })], {}, { normaliseStdio: true });
  writeFileSync(join(a.bin, 'node'), '');
  const report = await watcher.apply();
  assert.equal(report.results[0]?.outcome, 'applied');
  assert.equal(mesh.writes.length, 1);
  assert.deepEqual(mesh.writes[0], [{ item: 'mcp:local', value: { command: 'node', args: ['s.js'], type: 'stdio' }, scope: 'device', base: 'a-1', origin: 'applied' }]);
  assert.equal((await watcher.publish()).writes.length, 0, 'the read-back is known: no terminal change');
  const again = await watcher.apply();
  assert.equal(again.results[0]?.outcome, 'unchanged');
  assert.equal(mesh.writes.length, 1, 'no second echo');
});

test("a path value changed here becomes this device's override, not the shared value", async () => {
  const { a, watcher } = setup('override', [shared('mcp:local', { command: 'node' }, { op: 'a-1' })]);
  writeFileSync(join(a.bin, 'node'), '');
  writeJson(a.stateFile, { mcpServers: { local: { command: 'node' } } });
  assert.equal((await watcher.publish()).writes.length, 0);
  writeJson(a.stateFile, { mcpServers: { local: { command: '/opt/node22/bin/node' } } });
  const { writes } = await watcher.publish();
  assert.deepEqual(writes, [{ item: 'mcp:local', value: { command: '/opt/node22/bin/node' }, scope: 'device', base: 'a-1', origin: 'terminal' }]);
});

test('an item removed in a terminal is removed from the profile; one never here is not', async () => {
  const { a, watcher } = setup('removal', [shared('file:CLAUDE.md', { text: 'x' }, { op: 'a-1' }), shared('mcp:elsewhere', { command: '/not/here' })]);
  await watcher.apply();
  unlinkSync(join(a.configDir, 'CLAUDE.md'));
  const { writes } = await watcher.publish();
  assert.deepEqual(writes, [{ item: 'file:CLAUDE.md', remove: true, scope: 'shared', base: 'a-1', origin: 'terminal' }], 'a server not installed here is not a removal');
});

test('at start-up the profile wins over what is here, unless a kept ledger says it changed meanwhile', async () => {
  const items = () => [shared('file:CLAUDE.md', { text: 'newer, from A\n' }, { op: 'a-2' })];
  const first = setup('startup', items());
  writeFileSync(join(first.a.configDir, 'CLAUDE.md'), 'stale\n');
  writeFileSync(join(first.a.configDir, 'keybindings.json'), '{}\n');
  const { writes } = await first.watcher.publish();
  assert.deepEqual(
    writes.map((w) => w.item),
    ['file:keybindings.json'],
    'a stale file is not sent over the profile; a new one is',
  );

  // With a ledger kept on disk, a file that moved away from what this device last knew was edited while Claudio was down
  const ledgerFile = join(first.a.root, 'profile-ledger.json');
  const kept = new ProfileLedger(ledgerFile);
  kept.set('file:CLAUDE.md', valueHash('file:CLAUDE.md', { text: 'what A sent before\n' }));
  await kept.save();
  const second = setup('startup-kept', items(), { ledger: new ProfileLedger(ledgerFile) });
  writeFileSync(join(second.a.configDir, 'CLAUDE.md'), 'edited offline\n');
  const sent = await second.watcher.publish();
  assert.deepEqual(
    sent.writes.map((w) => [w.item, w.value]),
    [['file:CLAUDE.md', { text: 'edited offline\n' }]],
  );
  assert.ok(readJson(ledgerFile).items, 'the ledger is saved');
});

test('a secret is sent only once the person switched it on, and withheld values never leave', async () => {
  const { a, mesh, watcher } = setup('secrets', []);
  writeJson(join(a.configDir, '.credentials.json'), { claudeAiOauth: { accessToken: 'login' }, mcpOAuth: { 'plain|aa': { serverName: 'plain', accessToken: 't' } } });
  writeJson(a.stateFile, { mcpServers: { remote: { type: 'http', url: 'https://x', headers: { Authorization: 'Bearer secret' } } } });
  const first = await watcher.publish();
  assert.deepEqual(
    first.writes.map((w) => w.item),
    ['mcp:remote'],
  );
  assert.deepEqual(first.writes[0]?.value, { type: 'http', url: 'https://x', headers: { Authorization: WITHHELD } });
  mesh.current.switches.secrets['signin:plain|aa'] = true;
  const second = await watcher.publish();
  assert.ok(second.writes.some((w) => w.item === 'signin:plain|aa'));
  assert.equal(JSON.stringify(mesh.writes).includes('login'), false, 'the Claude login never leaves');
});

test('the watcher sends a terminal change by itself once the files are quiet', async () => {
  const { a, mesh, watcher } = setup('fswatch', [], { debounceMs: 50 });
  writeFileSync(join(a.configDir, 'CLAUDE.md'), 'first\n');
  watcher.start();
  try {
    const deadline = Date.now() + 5_000;
    while (mesh.writes.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(
      mesh.writes.flat().map((w) => w.item),
      ['file:CLAUDE.md'],
    );
    writeFileSync(join(a.configDir, 'CLAUDE.md'), 'second\n');
    while (mesh.writes.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(mesh.writes[1]?.[0]?.value, { text: 'second\n' });
  } finally {
    watcher.close();
  }
});
