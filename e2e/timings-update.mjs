#!/usr/bin/env node
// Keeps e2e/timings.json, the seconds per spec the CI shards are split on, true to what CI measures.
//
//   node e2e/timings-update.mjs                 refresh from the latest 10 green CI runs that ran e2e
//   node e2e/timings-update.mjs --runs 20       … from the latest 20
//   node e2e/timings-update.mjs --run <id> …    … from these runs (a pull request's own, green or not)
//   node e2e/timings-update.mjs --log <file> …  … from runner output saved anywhere (a Sluice e2e log)
//   node e2e/timings-update.mjs --check         fail when a spec has no timing or a timing has no spec
//   node e2e/timings-update.mjs --drift <timings-k.json> …   say which specs ran far over their timing
//
// A refresh takes the median of each spec's samples, keeps the old value of a spec it saw no sample
// of, drops specs that no longer exist, and exits 1 when a spec is left with no value. From a run it
// reads the `e2e-timings-<k>` artifacts every shard uploads; a run from before they existed is read
// from its shard logs (the runner's `✓ <spec> (<seconds>s)` lines), so both give the same numbers.
// `--check` is the step of scripts/ci-checks.mjs that keeps the table from going stale in silence;
// it reads only the tree. `--drift` is the non-blocking notice at the end of each CI shard.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addSamples, checkTable, findDrift, formatTable, parseRunnerLog, rebuildTable, samplesFromTable } from './timings.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const tablePath = join(here, 'timings.json');
const specsDir = join(here, 'specs');
const SHARD_JOB = /\be2e \(\d+\/\d+\)$/;

function specFiles() {
  return readdirSync(specsDir).filter((f) => f.endsWith('.spec.mjs')).sort();
}

function readTable() {
  try {
    const raw = JSON.parse(readFileSync(tablePath, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function parseArgs(argv) {
  const opts = { mode: 'refresh', runs: 10, runIds: [], logs: [], drift: [], repo: process.env.GH_REPO, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) usage(`${arg} needs a value`);
      return next;
    };
    if (arg === '--check') opts.mode = 'check';
    else if (arg === '--drift') opts.mode = 'drift';
    else if (arg === '--runs') opts.runs = Number(value());
    else if (arg === '--run') opts.runIds.push(value());
    else if (arg === '--log') opts.logs.push(value());
    else if (arg === '--repo') opts.repo = value();
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (opts.mode === 'drift' && !arg.startsWith('-')) opts.drift.push(arg);
    else usage(`unknown argument: ${arg}`);
  }
  if (!Number.isInteger(opts.runs) || opts.runs < 1) usage('--runs takes a whole number of 1 or more');
  return opts;
}

function usage(problem) {
  console.error(`${problem}\nusage: node e2e/timings-update.mjs [--runs N | --run <id>… | --log <file>…] [--repo owner/name] [--dry-run]\n       node e2e/timings-update.mjs --check\n       node e2e/timings-update.mjs --drift <timings-k.json>…`);
  process.exit(2);
}

function check() {
  const { missing, stale } = checkTable(readTable(), specFiles());
  if (!missing.length && !stale.length) {
    console.log(`e2e/timings.json has a positive timing for each of the ${specFiles().length} specs`);
    return 0;
  }
  if (missing.length) console.error(`e2e/timings.json has no positive timing for:\n${missing.map((f) => `  ${f}`).join('\n')}`);
  if (stale.length) console.error(`e2e/timings.json names specs that no longer exist:\n${stale.map((f) => `  ${f}`).join('\n')}`);
  console.error(
    [
      '',
      'The CI shards are split on this table, so a spec without a timing lands on a shard by guess.',
      'Refresh it from CI with `node e2e/timings-update.mjs` (the latest green runs), or from your pull',
      "request's own run with `node e2e/timings-update.mjs --run <run id>` once its e2e shards finish,",
      'or from a local run with `--log <file>`. A new spec that has not run anywhere yet may carry an',
      'estimate in seconds by hand until the next refresh; a renamed or deleted spec just drops out.',
    ].join('\n'),
  );
  return 1;
}

function drift(files) {
  const table = readTable();
  const measured = {};
  for (const file of files) {
    try {
      Object.assign(measured, JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      console.log(`- ${file}: not read (${error.message})`);
    }
  }
  const found = findDrift(table, measured);
  const annotate = process.env.GITHUB_ACTIONS === 'true';
  for (const { file, listed, seconds } of found) {
    const text = `${file} took ${seconds}s, more than twice its ${listed}s in e2e/timings.json: refresh the table with \`node e2e/timings-update.mjs\``;
    console.log(annotate ? `::notice file=e2e/timings.json,title=e2e timing drift::${text}` : `! ${text}`);
  }
  if (!found.length) console.log(`no spec ran at more than twice its timing (${Object.keys(measured).length} measured)`);
  // A notice, never a failure: one slow run is noise, and the refresh decides on the median
  return 0;
}

function gh(args, options = {}) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

function repoName(opts) {
  return opts.repo || gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim();
}

/** The e2e shard jobs of a run, with their conclusion. */
function shardJobs(repo, runId) {
  const out = gh(['api', '--paginate', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`, '--jq', '.jobs[] | [.id, .name, .conclusion] | @tsv']);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'))
    .filter(([, name, conclusion]) => SHARD_JOB.test(name ?? '') && (conclusion === 'success' || conclusion === 'failure'))
    .map(([id, name, conclusion]) => ({ id, name, conclusion }));
}

/** One run's samples: its timing artifacts when it has them, else its shard logs. Null when it ran no shard. */
function runSamples(repo, runId) {
  const jobs = shardJobs(repo, runId);
  if (!jobs.length) return null;
  const dir = mkdtempSync(join(tmpdir(), 'claudio-e2e-timings-'));
  try {
    try {
      gh(['run', 'download', String(runId), '--repo', repo, '--pattern', 'e2e-timings-*', '--dir', dir]);
    } catch {
      // No artifact (a run from before the shards uploaded them, or one past retention): the logs
    }
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => /timings-\d+\.json$/.test(f));
    if (files.length) {
      const samples = {};
      for (const file of files) addSamples(samples, samplesFromTable(JSON.parse(readFileSync(join(dir, file), 'utf8'))));
      return { samples, from: `${files.length} artifact(s)` };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const samples = {};
  for (const job of jobs) addSamples(samples, parseRunnerLog(gh(['run', 'view', String(runId), '--repo', repo, '--log', '--job', job.id])));
  return { samples, from: `${jobs.length} shard log(s)` };
}

/** The latest green runs of ci.yml that ran the e2e shards, newest first. */
function latestRuns(repo, wanted) {
  const ids = [];
  for (let page = 1; ids.length < wanted && page <= 10; page++) {
    const out = gh(['api', `repos/${repo}/actions/workflows/ci.yml/runs?status=success&per_page=50&page=${page}`, '--jq', '.workflow_runs[].id']);
    const batch = out.split('\n').filter(Boolean);
    if (!batch.length) break;
    ids.push(...batch);
  }
  return ids;
}

function refresh(opts) {
  const samples = {};
  const read = [];
  for (const file of opts.logs) {
    addSamples(samples, parseRunnerLog(readFileSync(file, 'utf8')));
    read.push(file);
  }
  if (opts.runIds.length || !opts.logs.length) {
    const repo = repoName(opts);
    const explicit = opts.runIds.length > 0;
    const candidates = explicit ? opts.runIds : latestRuns(repo, opts.runs * 3);
    let used = 0;
    for (const id of candidates) {
      if (!explicit && used >= opts.runs) break;
      const got = runSamples(repo, id);
      if (!got) {
        if (explicit) console.log(`- run ${id}: no e2e shard ran`);
        continue;
      }
      addSamples(samples, got.samples);
      read.push(`run ${id} (${got.from})`);
      used++;
    }
    if (!explicit && used < opts.runs) console.log(`- only ${used} green run(s) with e2e shards found`);
  }
  const current = readTable();
  const specs = specFiles();
  const { table, missing, kept } = rebuildTable(current, samples, specs);
  console.log(`read: ${read.join(', ') || 'nothing'}`);
  console.log(`${specs.length - kept.length - missing.length} spec(s) measured, ${kept.length} kept from the old table${kept.length ? ` (${kept.join(', ')})` : ''}`);
  const total = Object.values(table).reduce((a, b) => a + b, 0);
  console.log(`total ${Math.round(total)} spec-seconds`);
  if (opts.dryRun) process.stdout.write(formatTable(table));
  else writeFileSync(tablePath, formatTable(table));
  if (missing.length) {
    console.error(`no timing anywhere for:\n${missing.map((f) => `  ${f}`).join('\n')}\nRun them (a CI run, or Sluice's e2e gate) and pass that run or log, or write an estimate by hand.`);
    return 1;
  }
  return 0;
}

const opts = parseArgs(process.argv.slice(2));
process.exit(opts.mode === 'check' ? check() : opts.mode === 'drift' ? drift(opts.drift) : refresh(opts));
