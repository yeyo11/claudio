// The run's watchdog: a parent process that runs e2e/run.mjs as its child and stops it, by name,
// when the runner's own limits cannot. On 2026-12-17 a CI shard ran until GitHub killed the job
// at its 20 minutes, with no log and no artifact (docs/plans/ci-flaky-tests-2026-12.md): neither the
// per-spec limit nor the run limit fired, so whatever hung was outside every timer the runner sets,
// or kept its event loop from running them. A timer in the process that hangs cannot be trusted to
// end that process; this one lives in another.
//
// The runner tells it what it is doing on a pipe of its own (fd 3, E2E_WATCHDOG_FD), one JSON object
// a line, written synchronously so the last line survives a loop that blocks right after it:
//   {"t":"phase","name":"…","limitMs":N}   a phase began (server start, Chrome launch, a spec, teardown)
//   {"t":"beat"}                            the runner's event loop ran (every second)
//   {"t":"group","pid":N}                   a process group the runner started (server, peer, Chrome)
//   {"t":"ungroup","pid":N}                 ...and stopped itself
//   {"t":"path","path":"…"}                 a directory the runner removes on its way out (sandbox, profile)
// The watchdog stops the run when a phase outlives its limit by GRACE_MS (the runner had its chance to
// fail it), when the runner's loop has not run for E2E_STALL_TIMEOUT, or when the run outlives
// E2E_TIMEOUT by GRACE_MS. It first says which phase was running and for how long, and lists every
// process of the run with its state and memory, then stops the runner and every group it reported,
// and exits 1. Every two minutes it also prints the machine's free memory and load, so a run that
// starves the machine shows it in the log before anything stops.

import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeSync as fsWriteSync } from 'node:fs';
import { killGroup } from './processes.mjs';

/** How long past its own limit a phase, or the run, gets before the watchdog acts: the runner reports first */
export const GRACE_MS = 30_000;
/** Longer than any synchronous step the runner takes on purpose (stopping a server waits up to 5 s) */
export const STALL_MS = 120_000;
export const SAMPLE_MS = 120_000;
/**
 * A machine with less than this share of its memory available, for LOW_MEMORY_MS on end, is a run
 * about to freeze its host: swapping, then an OOM kill of whatever the kernel picks, the CI runner's
 * own agent included, and then no log at all. Stopped first, it fails with the list of what held it.
 */
export const MIN_FREE_MEMORY = 0.05;
export const LOW_MEMORY_MS = 20_000;

/** A line of the runner's pipe as an event, or null for anything else */
export function parseEvent(line) {
  try {
    const event = JSON.parse(line);
    return event && typeof event === 'object' && typeof event.t === 'string' ? event : null;
  } catch {
    return null;
  }
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

/**
 * What the watchdog knows of the run, fed the runner's events and asked, on its own clock, whether
 * to stop it. Pure: `now` is passed in, so the decisions are tested without waiting.
 */
export function createWatch({ start, runLimitMs, stallMs = STALL_MS, graceMs = GRACE_MS, minFreeMemory = MIN_FREE_MEMORY, lowMemoryMs = LOW_MEMORY_MS }) {
  const state = { phase: null, phaseSince: start, phaseLimitMs: null, lastBeat: start, groups: new Set(), paths: new Set(), lowMemorySince: null, available: null };
  const watch = {
    state,
    event(event, now) {
      state.lastBeat = now;
      if (event.t === 'phase') {
        state.phase = String(event.name);
        state.phaseSince = now;
        state.phaseLimitMs = Number(event.limitMs) > 0 ? Number(event.limitMs) : null;
      } else if (event.t === 'group' && Number.isInteger(event.pid)) state.groups.add(event.pid);
      else if (event.t === 'ungroup') state.groups.delete(event.pid);
      else if (event.t === 'path' && typeof event.path === 'string') state.paths.add(event.path);
    },
    /** The share of the machine's memory available now (0 to 1), or null when unknown */
    memory(available, now) {
      state.available = available;
      if (available === null || available >= minFreeMemory) state.lowMemorySince = null;
      else state.lowMemorySince ??= now;
    },
    /** Where the run is, in words: "spec merge.spec.mjs, running for 612.3 s (its limit 600 s)" */
    where(now) {
      if (!state.phase) return `before its first phase, ${seconds(now - start)} after the start`;
      return `${state.phase}, running for ${seconds(now - state.phaseSince)}${state.phaseLimitMs ? ` (its limit ${seconds(state.phaseLimitMs)})` : ''}`;
    },
    /** Null while the run may go on; otherwise why it must stop, as the line the log ends with */
    check(now) {
      const quiet = now - state.lastBeat;
      if (now - start > runLimitMs + graceMs) {
        return `watchdog: the e2e run exceeded ${runLimitMs / 1000}s and did not stop itself; it was in ${watch.where(now)}, its event loop last ran ${seconds(quiet)} ago`;
      }
      if (quiet > stallMs) {
        return `watchdog: the runner's event loop has not run for ${seconds(quiet)} (a synchronous call that never returned?), in ${watch.where(now)}`;
      }
      if (state.lowMemorySince !== null && now - state.lowMemorySince >= lowMemoryMs) {
        return `watchdog: the machine has had less than ${Math.round(minFreeMemory * 100)}% of its memory available for ${seconds(now - state.lowMemorySince)} (${(state.available * 100).toFixed(1)}% now), in ${watch.where(now)}`;
      }
      if (state.phaseLimitMs && now - state.phaseSince > state.phaseLimitMs + graceMs) {
        return `watchdog: ${watch.where(now)}, outlived its limit and the runner did not stop it; its event loop last ran ${seconds(quiet)} ago`;
      }
      return null;
    },
  };
  return watch;
}

/** `/proc/<pid>/stat` as fields, or null when it is gone; comm may hold spaces, so split after the last ')' */
function stat(pid) {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const [state, ppid, pgrp] = text.replace(/^.*\)\s+/s, '').split(' ');
    return { state, ppid: Number(ppid), pgrp: Number(pgrp) };
  } catch {
    return null;
  }
}

const readOr = (path, fallback = '') => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return fallback;
  }
};

/**
 * Every live process of the run: the runner's descendants and the members of the groups it reported,
 * one line each with its state, what it waits in (wchan), its memory and its command. Linux only;
 * elsewhere it says so. What a hung run is doing is mostly in these lines.
 */
export function describeProcesses(rootPid, groups = []) {
  let entries;
  try {
    entries = readdirSync('/proc').filter((e) => /^\d+$/.test(e)).map(Number);
  } catch {
    return '  (no /proc to list processes)';
  }
  const all = new Map();
  for (const pid of entries) {
    const s = stat(pid);
    if (s) all.set(pid, s);
  }
  const wanted = new Set();
  const groupSet = new Set(groups);
  for (const [pid, s] of all) if (pid === rootPid || groupSet.has(s.pgrp)) wanted.add(pid);
  // Descendants, by parent links, until nothing new joins
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, s] of all) {
      if (!wanted.has(pid) && wanted.has(s.ppid)) {
        wanted.add(pid);
        grew = true;
      }
    }
  }
  const lines = [...wanted].sort((a, b) => a - b).map((pid) => {
    const s = all.get(pid);
    const rss = /VmRSS:\s+(\d+)/.exec(readOr(`/proc/${pid}/status`))?.[1];
    const wchan = readOr(`/proc/${pid}/wchan`).trim() || '-';
    const cmd = readOr(`/proc/${pid}/cmdline`).replaceAll('\0', ' ').trim().slice(0, 160);
    return `  ${pid} ppid ${s.ppid} pgrp ${s.pgrp} ${s.state} wchan ${wchan} rss ${rss ? `${Math.round(Number(rss) / 1024)} MB` : '-'}  ${cmd}`;
  });
  return lines.length ? lines.join('\n') : '  (no process of the run is left)';
}

/** The machine's `count` largest processes by resident memory, the run's or not */
export function describeTopMemory(count = 5) {
  let entries;
  try {
    entries = readdirSync('/proc').filter((e) => /^\d+$/.test(e));
  } catch {
    return '  (no /proc to list processes)';
  }
  const sized = [];
  for (const pid of entries) {
    const rss = Number(/VmRSS:\s+(\d+)/.exec(readOr(`/proc/${pid}/status`))?.[1] ?? 0);
    if (rss > 0) sized.push({ pid, rss });
  }
  return sized
    .sort((a, b) => b.rss - a.rss)
    .slice(0, count)
    .map(({ pid, rss }) => `  ${pid} rss ${Math.round(rss / 1024)} MB  ${readOr(`/proc/${pid}/cmdline`).replaceAll('\0', ' ').trim().slice(0, 160)}`)
    .join('\n');
}

/** MemTotal and MemAvailable in kB, NaN each when /proc/meminfo does not say */
function meminfo() {
  const mem = readOr('/proc/meminfo');
  const kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(mem)?.[1] ?? NaN);
  return { total: kb('MemTotal'), available: kb('MemAvailable') };
}

/** The share of memory available now, or null off Linux */
export function availableMemory() {
  const { total, available } = meminfo();
  return total > 0 && Number.isFinite(available) ? available / total : null;
}

/** Free memory and load, from /proc: what a machine starved by the run shows first */
export function describeMachine() {
  const { total, available } = meminfo();
  const load = readOr('/proc/loadavg').split(' ').slice(0, 3).join(' ');
  const memory = Number.isFinite(total) && Number.isFinite(available) ? `memory available ${Math.round(available / 1024)} of ${Math.round(total / 1024)} MB` : 'memory unknown';
  return `${memory}, load ${load || 'unknown'}`;
}

const clock = () => new Date().toISOString().slice(11, 19);

/**
 * Runs `runner` with `args` as a watched child and resolves with the exit code to leave with. The
 * child shares this process's group, so a signal sent to the group (a terminal's Ctrl-C, CI's
 * cancellation) reaches both; one sent to this process alone is passed on.
 */
export async function supervise({ runner, args, env = process.env, runLimitMs, stallMs = STALL_MS, graceMs = GRACE_MS, sampleMs = SAMPLE_MS, termGraceMs = 10_000, minFreeMemory = MIN_FREE_MEMORY, memory = availableMemory, keep = false, log = console.log, logError = console.error }) {
  const start = Date.now();
  const watch = createWatch({ start, runLimitMs, stallMs, graceMs, minFreeMemory });
  const child = spawn(process.execPath, [runner, ...args], { env: { ...env, E2E_WATCHDOG_FD: '3' }, stdio: ['inherit', 'inherit', 'inherit', 'pipe'] });
  let rest = '';
  child.stdio[3].setEncoding('utf8');
  child.stdio[3].on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      const event = parseEvent(line);
      if (event) watch.event(event, Date.now());
    }
  });
  // A broken pipe on the runner's side is the runner's business; it must not crash the watchdog
  child.stdio[3].on('error', () => {});
  child.on('error', () => {});
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let outcome = null;
  exited.then((r) => (outcome = r));

  /** Stops the runner and everything it reported, after saying why; resolves once they are gone */
  let stopping = null;
  const hardStop = (reason) =>
    (stopping ??= (async () => {
      logError(`\n${reason}`);
      logError(`the processes of the run (${clock()} UTC, ${describeMachine()}):\n${describeProcesses(child.pid, [...watch.state.groups])}`);
      logError(`the machine's largest processes:\n${describeTopMemory()}`);
      // SIGTERM first: a runner whose loop still turns closes its own server and browser
      if (!outcome) child.kill('SIGTERM');
      await Promise.race([exited, new Promise((r) => setTimeout(r, termGraceMs))]);
      if (!outcome) {
        child.kill('SIGKILL');
        await exited;
      }
      for (const pid of watch.state.groups) killGroup(pid, { graceMs: 3000 });
      if (!keep) for (const path of watch.state.paths) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    })());

  const ticker = setInterval(() => {
    watch.memory(memory(), Date.now());
    const reason = watch.check(Date.now());
    if (reason) {
      clearInterval(ticker);
      hardStop(reason);
    }
  }, 1000);
  const sampler = setInterval(() => log(`- watchdog ${clock()}: +${seconds(Date.now() - start)}, in ${watch.where(Date.now())}; ${describeMachine()}`), sampleMs);

  // A signal sent to this process alone is the runner's to act on; it closes its own server and browser
  let signalled = null;
  const onSignal = (signal) => {
    signalled ??= signal;
    if (!outcome) child.kill(signal);
    setTimeout(() => hardStop(`watchdog: the runner did not stop within 20 s of ${signal}, in ${watch.where(Date.now())}`), 20_000).unref();
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, onSignal);

  const { code, signal } = await exited;
  clearInterval(ticker);
  clearInterval(sampler);
  if (stopping) await stopping;
  for (const s of signals) process.off(s, onSignal);
  if (stopping) return 1;
  if (code !== null) return code;
  const numbers = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };
  return 128 + (numbers[signal ?? signalled] ?? 1);
}

/**
 * The runner's side of the pipe, or a no-op when nothing watches. `phase` also prints the line the
 * log reads back: the last one names what was running when a shard stopped answering.
 */
export function createReporter({ fd = Number(process.env.E2E_WATCHDOG_FD) || null, write = (text) => console.log(text), now = Date.now, writeSync = fsWriteSync } = {}) {
  const started = now();
  let current = null;
  const send = (event) => {
    if (!fd || !writeSync) return;
    try {
      writeSync(fd, `${JSON.stringify(event)}\n`);
    } catch {
      // the watchdog is gone; the run goes on as it would without one
    }
  };
  const stamp = () => `${clock()} +${((now() - started) / 1000).toFixed(1)}s`;
  const reporter = {
    /** Begins `name`, ending the phase before it, and says so in the log; `quiet` skips the closing line */
    phase(name, limitMs, { quiet = false } = {}) {
      reporter.end();
      current = { name, since: now(), quiet };
      write(`- ${stamp()} ${name}: started${limitMs ? ` (limit ${Math.round(limitMs / 1000)} s)` : ''}`);
      send({ t: 'phase', name, limitMs });
    },
    end() {
      if (!current) return;
      if (!current.quiet) write(`- ${stamp()} ${current.name}: done in ${((now() - current.since) / 1000).toFixed(1)} s`);
      current = null;
    },
    beat: () => send({ t: 'beat' }),
    group: (pid) => send({ t: 'group', pid }),
    ungroup: (pid) => send({ t: 'ungroup', pid }),
    path: (path) => send({ t: 'path', path }),
    get current() {
      return current;
    },
    /** Where the run is, for the runner's own run-limit message */
    where() {
      return current ? `${current.name}, running for ${((now() - current.since) / 1000).toFixed(1)} s` : 'no phase';
    },
  };
  return reporter;
}
