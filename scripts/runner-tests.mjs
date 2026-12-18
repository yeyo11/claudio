#!/usr/bin/env node
// The e2e runner's own tests, the `runner-tests` step of scripts/ci-checks.mjs and the local
// `e2e-runner` gate (needs `pnpm build` first: the harness serves apps/web/dist).
//
//   node scripts/runner-tests.mjs              every file in one `node --test`, as CI's `static` job runs it
//   node scripts/runner-tests.mjs --jobs <n>   the harness's tests split by name over <n> processes, beside
//                                              one process for the other files
//
// Nearly all of the time is e2e/harness.test.mjs: about twenty tests that each boot the real runner,
// a server and a Chrome, and wait for a limit, a signal or a hang, one after another inside that file
// (about 400 s on this machine, the longest pre-push gate by far). node:test runs a file's top-level
// tests in series and has no option to do otherwise, so `--jobs` runs the same file in <n> processes,
// each with `--test-name-pattern` set to the exact names of its share, cut longest first by
// scripts/runner-test-timings.json. Each process gets ports of its own (E2E_HARNESS_PORT), and every
// harness run already has a TMPDIR of its own, so the runs cannot see each other's browsers.
// A process whose output lacks a result for one of its names fails the run: a name the pattern
// missed is a test that did not run.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitSpecs } from '../e2e/shards.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const HARNESS = 'e2e/harness.test.mjs';
export const OTHERS = ['e2e/shards.test.mjs', 'e2e/timings.test.mjs', 'e2e/watchdog.test.mjs'];
const TIMINGS = join(ROOT, 'scripts/runner-test-timings.json');
// A harness run takes four ports and a process runs a handful of them, so a hundred per process; the
// base moves with the PID, as the harness's own default does, so two worktrees' gates side by side
// rarely meet (Sluice runs them as separate jobs)
const PORTS_PER_PROCESS = 100;

/** A RegExp source that matches `name` and nothing else. */
export function exactPattern(name) {
  return `^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`;
}

/** The harness's test names cut into `count` shares, longest first over `timings` (seconds by name). */
export function splitNames(names, timings, count) {
  return splitSpecs(names.map((file) => ({ file })), timings, count)
    .map((share) => ({ names: share.files, seconds: share.seconds }))
    .filter((share) => share.names.length > 0);
}

/**
 * The names a spec reporter's output has no result line for (`✔ <name> (…)`, `✖`, or `﹣` when
 * skipped). Its `ℹ tests` count is no proof: a file whose tests were all filtered out counts as one.
 */
export function missingNames(output, names) {
  const reported = new Set();
  for (const line of output.split('\n')) {
    const match = /^[✔✖﹣] (.*) \([\d.]+m?s\)(?: # .*)?$/.exec(line);
    if (match?.[1] !== undefined) reported.add(match[1]);
  }
  return names.filter((name) => !reported.has(name));
}

function listNames(file) {
  const result = spawnSync(process.execPath, ['--import', join(ROOT, 'scripts/test-names.mjs'), file], { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`could not list the tests of ${file}:\n${result.stderr}`);
  const names = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '[]');
  if (!Array.isArray(names) || names.length === 0) throw new Error(`${file} declares no test`);
  return names;
}

function readTimings() {
  try {
    return JSON.parse(readFileSync(TIMINGS, 'utf8'));
  } catch {
    return {};
  }
}

/** One `node --test` process, its lines prefixed with `label`; resolves to its code, output and seconds. */
function runProcess(label, args, env) {
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let pending = '';
    const onData = (chunk) => {
      output += chunk;
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) process.stdout.write(`[${label}] ${line}\n`);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', (code, signal) => {
      if (pending) process.stdout.write(`[${label}] ${pending}\n`);
      done({ label, code: code ?? (signal ? 1 : 0), output, seconds: (Date.now() - started) / 1000 });
    });
  });
}

async function parallel(jobs) {
  const shares = splitNames(listNames(HARNESS), readTimings(), jobs);
  const base = 9000 + (process.pid % 10) * PORTS_PER_PROCESS * (jobs + 1);
  console.log(`${HARNESS}: ${shares.reduce((n, s) => n + s.names.length, 0)} tests over ${shares.length} processes, about ${shares.map((s) => Math.round(s.seconds)).join(' / ')} s by scripts/runner-test-timings.json; ${OTHERS.join(', ')} beside them`);
  const runs = [
    runProcess('others', OTHERS, {}).then((r) => ({ ...r, missing: [] })),
    ...shares.map((share, i) =>
      runProcess(
        `harness ${i + 1}/${shares.length}`,
        [...share.names.map((name) => `--test-name-pattern=${exactPattern(name)}`), HARNESS],
        { E2E_HARNESS_PORT: String(base + i * PORTS_PER_PROCESS) },
      ).then((r) => ({ ...r, missing: missingNames(r.output, share.names) })),
    ),
  ];
  let failed = false;
  console.log('');
  for (const run of await Promise.all(runs)) {
    const ok = run.code === 0 && run.missing.length === 0;
    if (!ok) failed = true;
    const what = run.code !== 0 ? `failed (exit ${run.code})` : run.missing.length > 0 ? `never ran: ${run.missing.join(' | ')}` : 'passed';
    console.log(`${ok ? '✓' : '✗'} ${run.label}: ${what} in ${run.seconds.toFixed(1)} s`);
  }
  process.exit(failed ? 1 : 0);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const at = process.argv.indexOf('--jobs');
  const jobsText = at >= 0 ? process.argv[at + 1] : '1';
  const jobs = Number(jobsText);
  if (!(Number.isInteger(jobs) && jobs > 0)) {
    console.error(`runner-tests: --jobs takes a whole number above 0, got: ${jobsText}`);
    process.exit(2);
  }
  if (jobs === 1) {
    const run = spawnSync(process.execPath, ['--test', ...OTHERS, HARNESS], { cwd: ROOT, stdio: 'inherit' });
    process.exit(run.status ?? 1);
  }
  await parallel(jobs);
}
