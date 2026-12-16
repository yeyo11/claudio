import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { userScope } from '../src/config/scope.ts';
import { Core } from '../src/index.ts';
import { tempConfig } from './helpers.ts';

test('a Core shut down before its chats came back starts nothing once they do, and never queries its closed database', async () => {
  const core = new Core(tempConfig());
  const sql = core.db.connection;
  let closed = false;
  const late: string[] = [];
  // Every query of the boot's continuation goes through these two: a statement is prepared per pass
  for (const name of ['prepare', 'exec'] as const) {
    const original = sql[name].bind(sql) as (text: string) => unknown;
    Object.defineProperty(sql, name, {
      configurable: true,
      value: (text: string) => {
        if (closed) late.push(`${name}: ${text.trim().slice(0, 80)}\n${new Error().stack ?? ''}`);
        return original(text);
      },
    });
  }
  // Before restore settles: the chats it brings back are read on a later turn of the event loop
  const stopping = core.shutdown();
  closed = true;
  await core.restored;
  await stopping;
  // Whatever the boot armed would run its first pass now, on a timer of zero or a promise
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(late, [], 'nothing queried the database after shutdown');
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The server exits once `shutdown` resolves. A `gh` or `glab` probe the detector had started a
// moment before kept running after it and wrote its config home (HOME is the data dir in the
// container and in the packaging test) while that dir was being removed: ENOTEMPTY on a loaded machine.
test('shutting the core down ends the host CLI probes it started, and resolves only once they have exited', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'claudio-shutdown-bin-'));
  const pids = join(bin, 'pids');
  // `exec` keeps the pid: the one written is the process the shutdown has to end
  for (const cli of ['gh', 'glab']) {
    writeFileSync(join(bin, cli), `#!/bin/sh\necho $$ >> '${pids}'\nexec sleep 300\n`);
    chmodSync(join(bin, cli), 0o755);
  }
  const before = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${before ?? ''}`;
  const core = new Core({ ...tempConfig(), claudeBin: '/nonexistent/claude' });
  try {
    const detected = core.hosts.refresh();
    const started = (): number[] => (existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : []);
    for (let i = 0; i < 200 && started().length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    const probes = started();
    assert.equal(probes.length, 2, 'both version probes are running');

    await core.shutdown();
    assert.deepEqual(probes.filter(alive), [], 'a probe outlived the shutdown');
    // What the detector was waiting for answers, and nothing new is started after the shutdown
    await detected;
    assert.equal(started().length, 2);
  } finally {
    process.env.PATH = before;
  }
});

test('shutting the core down ends the CLI probes it started, and starts no other', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'claudio-shutdown-cli-'));
  const pids = join(bin, 'pids');
  // `exec` keeps the pid: the one written is the process the shutdown has to end
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho $$ >> '${pids}'\nexec sleep 300\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  const core = new Core({ ...tempConfig(), claudeBin: join(bin, 'claude') });
  const started = (): number[] => (existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  try {
    await core.restored;
    const before = started().length;
    const reads = [core.system(true), core.mcp.health(userScope(core.config))];
    for (let i = 0; i < 200 && started().length < before + 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(started().length >= before + 2, 'the version probe and the connection check are running');

    await core.shutdown();
    assert.deepEqual(started().filter(alive), [], 'a probe outlived the shutdown');
    const count = started().length;
    await Promise.allSettled(reads);
    await core.mcp.health(userScope(core.config));
    assert.equal(started().length, count, 'nothing is started after the shutdown');
  } finally {
    for (const pid of started().filter(alive)) process.kill(pid, 'SIGKILL');
  }
});

// A listing records the links it made with a save nobody awaits. One still under way when `shutdown`
// resolved wrote `accounts.json` (and its temp file) into the data dir after the server had stopped,
// and a test removing that dir failed with ENOTEMPTY (chat-delivery S-10 on CI).
test('shutting the core down waits for the accounts file writes it started, so none lands after it', async () => {
  const config = tempConfig();
  const core = new Core({ ...config, claudeBin: '/nonexistent/claude' });
  const file = join(config.dataDir, 'accounts.json');
  const account = await core.accounts.add({ kind: 'token', alias: 'late', secret: 'sk-late' });
  // An item the default dir gains: the next listing links it into the account and saves, unawaited
  mkdirSync(config.configDir, { recursive: true });
  writeFileSync(join(config.configDir, 'CLAUDE.md'), 'be brief');
  core.accounts.list();
  await core.shutdown();
  const atShutdown = readFileSync(file, 'utf8');
  await core.accounts.settled();
  assert.equal(readFileSync(file, 'utf8'), atShutdown, 'nothing was written after the shutdown resolved');
  const stored = JSON.parse(atShutdown) as { accounts: { id: string; links: string[] }[] };
  assert.ok(stored.accounts.find((a) => a.id === account.id)?.links.includes('CLAUDE.md'), 'the link the listing made is in the file');
});
