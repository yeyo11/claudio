// The run's watchdog, without a browser: `node --test e2e/watchdog.test.mjs`. The decisions are tested
// on a clock passed in; `supervise` against stand-in runners that hang in the ways a timer inside
// them cannot end (a blocked event loop, a phase nobody bounds), and one that exits on its own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { groupAlive, killGroup } from './processes.mjs';
import { createReporter, createWatch, describeMachine, describeProcesses, describeTopMemory, parseEvent, supervise } from './watchdog.mjs';

const linux = existsSync('/proc/self/stat');
const skip = linux ? false : 'needs /proc';

test('parseEvent takes the JSON lines the runner writes and nothing else', () => {
  assert.deepEqual(parseEvent('{"t":"beat"}'), { t: 'beat' });
  for (const bad of ['', 'beat', '{', '{"x":1}', 'null', '3', '"t"']) assert.equal(parseEvent(bad), null, bad);
});

test('a phase within its limit and a beating runner are left alone', () => {
  const watch = createWatch({ start: 0, runLimitMs: 1_000_000, stallMs: 120_000, graceMs: 30_000 });
  watch.event({ t: 'phase', name: 'spec a.spec.mjs', limitMs: 60_000 }, 1000);
  for (let now = 2000; now <= 90_000; now += 1000) watch.event({ t: 'beat' }, now);
  assert.equal(watch.check(90_000), null, 'past its limit but within the grace the runner has to fail it itself');
});

test('a phase that outlives its limit and the grace is stopped, by name and duration', () => {
  const watch = createWatch({ start: 0, runLimitMs: 1_000_000, stallMs: 120_000, graceMs: 30_000 });
  watch.event({ t: 'phase', name: 'server restart (fake CLI)', limitMs: 60_000 }, 10_000);
  for (let now = 11_000; now <= 101_000; now += 1000) watch.event({ t: 'beat' }, now);
  const reason = watch.check(101_000);
  assert.match(reason, /^watchdog: server restart \(fake CLI\), running for 91\.0 s \(its limit 60\.0 s\), outlived its limit/);
  assert.match(reason, /event loop last ran 0\.0 s ago/);
});

test('a runner whose event loop stopped beating is stopped, with the phase it was in', () => {
  const watch = createWatch({ start: 0, runLimitMs: 1_000_000, stallMs: 120_000, graceMs: 30_000 });
  watch.event({ t: 'phase', name: 'spec merge.spec.mjs', limitMs: 720_000 }, 5000);
  watch.event({ t: 'beat' }, 6000);
  assert.equal(watch.check(126_000), null);
  assert.match(watch.check(126_001), /^watchdog: the runner's event loop has not run for 120\.0 s .*in spec merge\.spec\.mjs, running for 121\.0 s \(its limit 720\.0 s\)/);
});

test('the run limit stops a run that did not stop itself, naming where it was', () => {
  const watch = createWatch({ start: 0, runLimitMs: 960_000, stallMs: 120_000, graceMs: 30_000 });
  watch.event({ t: 'phase', name: 'teardown' }, 900_000);
  for (let now = 900_000; now <= 991_000; now += 1000) watch.event({ t: 'beat' }, now);
  assert.equal(watch.check(990_000), null);
  assert.match(watch.check(990_001), /^watchdog: the e2e run exceeded 960s and did not stop itself; it was in teardown, running for 90\.0 s/);
  const early = createWatch({ start: 0, runLimitMs: 1000, stallMs: 1e9, graceMs: 0 });
  assert.match(early.check(1001), /before its first phase, 1\.0 s after the start/);
});

test('a machine short of memory for long enough stops the run; a short dip does not', () => {
  const watch = createWatch({ start: 0, runLimitMs: 1_000_000, minFreeMemory: 0.05, lowMemoryMs: 20_000 });
  watch.event({ t: 'phase', name: 'spec ui-overlays.spec.mjs', limitMs: 720_000 }, 0);
  const at = (now, available) => {
    watch.event({ t: 'beat' }, now);
    watch.memory(available, now);
    return watch.check(now);
  };
  assert.equal(at(1000, 0.04), null);
  assert.equal(at(15_000, 0.03), null);
  assert.equal(at(16_000, 0.2), null, 'memory came back: the count starts over');
  assert.equal(at(17_000, 0.04), null);
  assert.equal(at(36_000, 0.02), null);
  assert.match(at(37_000, 0.021), /^watchdog: the machine has had less than 5% of its memory available for 20\.0 s \(2\.1% now\), in spec ui-overlays\.spec\.mjs/);
  const off = createWatch({ start: 0, runLimitMs: 1_000_000, minFreeMemory: 0 });
  off.memory(0, 0);
  assert.equal(off.check(60_000 - 1), null, 'a limit of 0 never trips');
  const unknown = createWatch({ start: 0, runLimitMs: 1_000_000 });
  unknown.memory(null, 0);
  assert.equal(unknown.check(60_000 - 1), null, 'off Linux the share is unknown, and nothing trips');
});

test('the groups and paths the runner reports are tracked until it says it stopped them', () => {
  const watch = createWatch({ start: 0, runLimitMs: 1000 });
  watch.event({ t: 'group', pid: 41 }, 1);
  watch.event({ t: 'group', pid: 42 }, 1);
  watch.event({ t: 'group', pid: 'x' }, 1);
  watch.event({ t: 'ungroup', pid: 41 }, 1);
  watch.event({ t: 'path', path: '/tmp/claudio-e2e-x' }, 1);
  assert.deepEqual([...watch.state.groups], [42]);
  assert.deepEqual([...watch.state.paths], ['/tmp/claudio-e2e-x']);
});

test('the reporter prints each phase with its start and duration, and sends it to the watchdog', () => {
  let now = 1000;
  const lines = [];
  const sent = [];
  const progress = createReporter({ fd: 9, write: (t) => lines.push(t), now: () => now, writeSync: (fd, text) => sent.push([fd, text]) });
  progress.phase('server start (real CLI)', 135_000);
  now += 2500;
  progress.phase('spec a.spec.mjs', 300_000, { quiet: true });
  now += 4000;
  assert.equal(progress.where(), 'spec a.spec.mjs, running for 4.0 s');
  progress.phase('teardown', 60_000);
  progress.beat();
  progress.group(7);
  assert.match(lines[0], /^- \d\d:\d\d:\d\d \+0\.0s server start \(real CLI\): started \(limit 135 s\)$/);
  assert.match(lines[1], /^- \d\d:\d\d:\d\d \+2\.5s server start \(real CLI\): done in 2\.5 s$/);
  assert.match(lines[2], /spec a\.spec\.mjs: started \(limit 300 s\)$/);
  // A quiet phase has no closing line: a spec's ✓ or ✗ is its end
  assert.match(lines[3], /\+6\.5s teardown: started \(limit 60 s\)$/);
  assert.equal(lines.length, 4);
  assert.deepEqual(
    sent.map(([fd, text]) => [fd, JSON.parse(text)]),
    [
      [9, { t: 'phase', name: 'server start (real CLI)', limitMs: 135_000 }],
      [9, { t: 'phase', name: 'spec a.spec.mjs', limitMs: 300_000 }],
      [9, { t: 'phase', name: 'teardown', limitMs: 60_000 }],
      [9, { t: 'beat' }],
      [9, { t: 'group', pid: 7 }],
    ],
  );
  assert.ok(sent.every(([, text]) => text.endsWith('\n')));
});

test('an unwatched reporter, or one whose watchdog is gone, still prints and never throws', () => {
  const lines = [];
  const unwatched = createReporter({ fd: null, write: (t) => lines.push(t), writeSync: () => assert.fail('nothing to write to') });
  unwatched.phase('teardown', 1000);
  unwatched.beat();
  const orphan = createReporter({ fd: 9, write: () => {}, writeSync: () => {
    throw Object.assign(new Error('EPIPE'), { code: 'EPIPE' });
  } });
  orphan.phase('teardown', 1000);
  orphan.beat();
  assert.equal(lines.length, 1);
});

test('the process listing names the run, its groups and their state; the machine line its memory', { skip }, async () => {
  const group = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  try {
    const text = describeProcesses(process.pid, [group.pid]);
    assert.match(text, new RegExp(`^  ${process.pid} ppid \\d+ pgrp \\d+ \\S+ wchan \\S+ rss \\d+ MB .*node`, 'm'));
    assert.match(text, new RegExp(`^  ${group.pid} .* sleep 30$`, 'm'));
    assert.match(describeMachine(), /^memory available \d+ of \d+ MB, load [\d.]+ [\d.]+ [\d.]+$/);
    assert.equal(describeTopMemory(3).split('\n').length, 3);
    assert.match(describeTopMemory(1), /^  \d+ rss \d+ MB  \S/);
  } finally {
    killGroup(group.pid);
  }
});

/**
 * A stand-in runner: it says what a real one says on fd 3, starts a group of its own (a `sleep`, as a
 * server would be) and a directory, and then does `then` (source).
 */
function standIn(dir, then) {
  const file = join(dir, 'runner.mjs');
  writeFileSync(
    file,
    `import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, writeSync } from 'node:fs';
const send = (e) => writeSync(3, JSON.stringify(e) + '\\n');
const beat = setInterval(() => send({ t: 'beat' }), 100);
const group = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
send({ t: 'group', pid: group.pid });
writeFileSync(${JSON.stringify(join(dir, 'group.pid'))}, String(group.pid));
mkdirSync(${JSON.stringify(join(dir, 'sandbox'))});
send({ t: 'path', path: ${JSON.stringify(join(dir, 'sandbox'))} });
${then}
`,
  );
  return file;
}

async function watched(then, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-watchdog-test-'));
  mkdirSync(join(dir, 'x'));
  const out = [];
  const started = Date.now();
  try {
    const code = await supervise({ runner: standIn(dir, then), args: [], runLimitMs: 60_000, stallMs: 1500, graceMs: 500, termGraceMs: 1000, log: (t) => out.push(t), logError: (t) => out.push(t), ...options });
    const pid = Number((await import('node:fs')).readFileSync(join(dir, 'group.pid'), 'utf8'));
    const result = { code, output: out.join('\n'), groupAlive: groupAlive(pid), sandbox: existsSync(join(dir, 'sandbox')), ms: Date.now() - started };
    if (result.groupAlive) killGroup(pid);
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a runner whose event loop blocks for good is stopped and named, with its groups and its sandbox', { skip }, async () => {
  // What the runner's own timers can never end: a synchronous wait that does not return
  const r = await watched(`send({ t: 'phase', name: 'server restart (fake CLI)', limitMs: 600000 });
process.on('SIGTERM', () => {});
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);`);
  assert.equal(r.code, 1);
  assert.match(r.output, /watchdog: the runner's event loop has not run for \d+\.\d s .*in server restart \(fake CLI\), running for/);
  assert.match(r.output, /the processes of the run \(.*memory available/);
  assert.match(r.output, /sleep 300/, 'the listing shows the group it started');
  assert.equal(r.groupAlive, false, 'the group the runner reported is stopped');
  assert.equal(r.sandbox, false, 'the directory the runner reported is removed');
  assert.ok(r.ms < 15_000, `stopped in ${r.ms} ms`);
});

test('a machine running out of memory stops the run, with the largest processes named', { skip }, async () => {
  const r = await watched(`send({ t: 'phase', name: 'spec ui-overlays.spec.mjs', limitMs: 600000 });
await new Promise(() => setInterval(() => {}, 1000));`, { memory: () => 0.01, minFreeMemory: 0.05 });
  assert.equal(r.code, 1);
  assert.match(r.output, /watchdog: the machine has had less than 5% of its memory available for \d+\.\d s \(1\.0% now\), in spec ui-overlays\.spec\.mjs/);
  assert.match(r.output, /the machine's largest processes:\n  \d+ rss/);
  assert.equal(r.groupAlive, false);
  assert.equal(r.sandbox, false);
});

test('a phase that nobody bounds is stopped past its limit while the loop still turns', { skip }, async () => {
  // The runner ignores SIGTERM, as one stuck in an await with no timer would not act on it either
  const r = await watched(`send({ t: 'phase', name: 'Chrome launch', limitMs: 1000 });
process.on('SIGTERM', () => {});
await new Promise(() => setInterval(() => {}, 1000));`);
  assert.equal(r.code, 1);
  assert.match(r.output, /watchdog: Chrome launch, running for \d+\.\d s \(its limit 1\.0 s\), outlived its limit and the runner did not stop it/);
  assert.equal(r.groupAlive, false);
  assert.equal(r.sandbox, false);
});

test('a runner that ends on its own keeps its exit code, and nothing is stopped for it', { skip }, async () => {
  const r = await watched(`send({ t: 'phase', name: 'teardown', limitMs: 60000 });
clearInterval(beat);
group.kill('SIGKILL');
setTimeout(() => process.exit(3), 200);`);
  assert.equal(r.code, 3, r.output);
  assert.doesNotMatch(r.output, /watchdog:/);
  assert.equal(r.sandbox, true, 'what the runner removes itself is left to it');
});

test('the watchdog samples the machine while the run goes on', { skip }, async () => {
  const r = await watched(`send({ t: 'phase', name: 'spec a.spec.mjs', limitMs: 60000 });
clearInterval(beat);
setInterval(() => send({ t: 'beat' }), 100);
setTimeout(() => { group.kill('SIGKILL'); process.exit(0); }, 700);`, { sampleMs: 200 });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /^- watchdog \d\d:\d\d:\d\d: \+\d+\.\d s, in spec a\.spec\.mjs, running for \d+\.\d s \(its limit 60\.0 s\); memory available/m);
});
