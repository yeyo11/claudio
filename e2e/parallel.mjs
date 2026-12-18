// `E2E_SHARDS=N`: N copies of the runner at once, each on shard k/N with its own sandbox, port and
// Chrome, and one report in the order a single run would print it. The children are started as the
// leaders of their own process groups and stopped by PID with SIGTERM first, so each one still
// closes its own server, browser and sandbox from its 'exit' handler.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { killGroup } from './processes.mjs';
import { formatTable } from './timings.mjs';

const STATUS = /^([✓✗]) (\S+\.spec\.mjs)\b/;
const SKIPPED = /^- (\S+\.spec\.mjs) \(/;
const SUMMARY = /^(all \d+ spec file\(s\) passed|\d+ spec\(s\) failed)$/;

/**
 * Cuts one child's stdout into spec blocks. A block is what a spec printed while it ran, its
 * `✓`/`✗`/`-` line, and the indented lines under it (a failure's message). Any other line (the
 * server restart, the stop after a timeout) is the shard's own and goes to `other`. The child's
 * summary is dropped: the parent writes its own over every shard.
 */
export function createBlockReader({ block, other }) {
  let pending = [];
  let current = null;
  let summary = false;
  const close = () => {
    if (current) block(current.file, current.lines.join('\n'), current.ok);
    current = null;
  };
  return {
    line(text) {
      if (summary) return;
      const status = STATUS.exec(text);
      const skipped = status ? null : SKIPPED.exec(text);
      if (status || skipped) {
        close();
        current = { file: status ? status[2] : skipped[1], lines: [...pending, text], ok: status ? status[1] === '✓' : true };
        pending = [];
        // Nothing is printed under a pass or a skip, so there is no reason to hold it back
        if (current.ok) close();
      } else if (current && text.startsWith('  ')) {
        current.lines.push(text);
      } else if (text === 'failed:' || SUMMARY.test(text)) {
        close();
        summary = true;
      } else if (text.startsWith('- ')) {
        close();
        other(text);
      } else {
        close();
        pending.push(text);
      }
    },
    end() {
      close();
      for (const text of pending) if (text.trim()) other(text);
      pending = [];
    },
  };
}

/** Prints blocks in `order`, each once every block before it has been printed. */
export function createMerger(order, write) {
  const blocks = new Map();
  let cursor = 0;
  return {
    add(file, text) {
      if (blocks.has(file)) return;
      blocks.set(file, text);
      while (cursor < order.length && blocks.has(order[cursor])) write(blocks.get(order[cursor++]));
    },
    has: (file) => blocks.has(file),
  };
}

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

/** Where child `k` writes its timings when the run as a whole writes them to `path` */
export const childTimingsPath = (path, k) => path.replace(/(\.json)?$/, `-${k}.json`);

/**
 * The children's timing files folded into `path`, the one file the run was asked for, and the parts
 * removed: CI uploads one file per job, and e2e/timings-update.mjs reads `timings-<k>.json` only.
 * Each spec ran in one child, so nothing is overwritten. A part that is missing or broken (its child
 * died before writing it) is skipped. Returns the number of specs written.
 */
export function mergeTimings(path, parts) {
  const merged = {};
  for (const part of parts) {
    if (!existsSync(part)) continue;
    try {
      const table = JSON.parse(readFileSync(part, 'utf8'));
      if (table && typeof table === 'object' && !Array.isArray(table)) Object.assign(merged, table);
    } catch {
      // a half-written part: its specs are missing from the merge, as they would be from the child's own
    }
    rmSync(part, { force: true });
  }
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, formatTable(merged));
  return Object.keys(merged).length;
}

/**
 * Runs `shards` (from `splitSpecs`) as children of `runner` and returns the exit code. `order` is
 * the global spec order; `basePort`, when given, is the first of `shards.length` consecutive ports.
 * `childEnv(k, count)` is what tells child `k` which specs are its own; `label` is how the report
 * names a child ("shard" when the run is the whole suite, "part" inside a CI job's shard).
 */
export async function runShards({ runner, args, shards, order, basePort, runLimitMs, childEnv = (k, count) => ({ E2E_SHARD: `${k}/${count}` }), label = 'shard' }) {
  const count = shards.length;
  const ports = [];
  for (let k = 0; k < count; k++) ports.push(basePort ? basePort + k : await freePort());
  console.log(`- ${count} ${label}s in parallel, on ports ${ports.join(', ')}`);

  const children = [];
  // Every way out passes through 'exit': SIGTERM to every child at once, then wait for each
  process.on('exit', () => {
    for (const child of children) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
    for (const child of children) killGroup(child.pid, { graceMs: 15_000 });
  });
  const stop = (code, message) => {
    console.error(`\n${message}`);
    process.exit(code);
  };
  for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) process.on(signal, () => stop(128 + number, `${signal}: stopping the e2e run`));
  process.on('uncaughtException', (error) => stop(1, `the e2e run crashed: ${error?.stack ?? error}`));
  process.on('unhandledRejection', (error) => stop(1, `the e2e run crashed on an unhandled rejection: ${error?.stack ?? error}`));
  setTimeout(() => stop(1, `the e2e run exceeded ${runLimitMs / 1000}s: stopping it (set E2E_TIMEOUT to allow longer)`), runLimitMs).unref();

  const results = new Map();
  const merger = createMerger(order, (text) => console.log(text));
  const started = Date.now();
  const runs = shards.map(async (shard, i) => {
    const k = i + 1;
    const child = spawn(process.execPath, [runner, ...args], {
      env: {
        ...process.env,
        E2E_SUBSHARD: '',
        ...childEnv(k, count),
        E2E_SHARDS: '',
        E2E_PORT: String(ports[i]),
        E2E_CDP_PORT: '0',
        // One file per child rather than each overwriting the others'; merged into the run's below
        ...(process.env.E2E_TIMINGS ? { E2E_TIMINGS: childTimingsPath(process.env.E2E_TIMINGS, k) } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    children.push(child);
    const reader = createBlockReader({
      block: (file, text, ok) => {
        results.set(file, ok);
        merger.add(file, text);
      },
      other: (text) => console.log(`[${label} ${k}] ${text}`),
    });
    let rest = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const text of lines) reader.line(text);
    });
    let errRest = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const lines = (errRest + chunk).split('\n');
      errRest = lines.pop() ?? '';
      for (const text of lines) if (text.trim()) console.error(`[${label} ${k}] ${text}`);
    });
    const [code, signal] = await once(child, 'exit');
    // The pipes close once the last writer has; a server that inherited stderr must not hold the report
    if (child.stdout.readable) await Promise.race([once(child.stdout, 'close'), new Promise((r) => setTimeout(r, 3000))]);
    if (rest) reader.line(rest);
    if (errRest.trim()) console.error(`[${label} ${k}] ${errRest}`);
    reader.end();
    const seconds = (Date.now() - started) / 1000;
    // Specs a failed shard never reached (it crashed, its server did not start, or a spec timed out
    // and the browser was not safe to reuse) count as failed: nothing proved them
    for (const file of shard.files) {
      if (merger.has(file)) continue;
      results.set(file, false);
      merger.add(file, `✗ ${file}\n  not run: ${label} ${k} ended early (${signal ?? `exit ${code}`})`);
    }
    return { k, code: code ?? 1, seconds, files: shard.files, estimate: shard.seconds };
  });
  const ended = await Promise.all(runs);
  if (process.env.E2E_TIMINGS) {
    try {
      mergeTimings(process.env.E2E_TIMINGS, ended.map((r) => childTimingsPath(process.env.E2E_TIMINGS, r.k)));
    } catch (error) {
      console.log(`- could not write E2E_TIMINGS: ${error.message}`);
    }
  }
  const failed = order.filter((file) => results.get(file) === false);
  console.log('');
  for (const r of ended) console.log(`${label} ${r.k}/${count}: ${r.files.length} spec(s), ${r.seconds.toFixed(1)}s (estimated ${Math.round(r.estimate)}s)${r.code ? `, exit ${r.code}` : ''}`);
  const bad = ended.some((r) => r.code !== 0);
  if (failed.length) console.log(`\nfailed:\n${failed.map((f) => `✗ ${f}`).join('\n')}`);
  console.log(failed.length ? `${failed.length} spec(s) failed` : bad ? `\na ${label} failed outside its specs` : `\nall ${order.length} spec file(s) passed`);
  return bad || failed.length ? 1 : 0;
}
