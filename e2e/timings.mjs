// The duration table the shard split reads (e2e/timings.json), kept apart from the scripts that fetch
// and write it so it can be tested without a network or a browser. The table went stale once (by
// 2026-12-16 thirteen specs were missing and one was 0.0, so the split weighed them at the median and
// one CI shard ran four minutes longer than the others): every function here exists so that a table
// that no longer matches the specs fails a check instead of skewing the shards in silence.

import { median } from './shards.mjs';

/** A spec's line in the runner's output: `✓ name.spec.mjs (12.3s)`, wherever it sits on the line. */
const PASSED = /✓ (\S+\.spec\.mjs) \((\d+(?:\.\d+)?)s\)/;

/**
 * The seconds of every spec that passed in one runner's output (a CI job log, a Sluice gate log, a
 * local run), as `{ file: [seconds, …] }`. A failed or skipped spec has no duration worth keeping.
 */
export function parseRunnerLog(text) {
  const samples = {};
  for (const line of String(text).split('\n')) {
    const match = PASSED.exec(line);
    if (!match) continue;
    const [, file, seconds] = match;
    (samples[file] ??= []).push(Number(seconds));
  }
  return samples;
}

/** Every sample of `more` added to `samples` (both `{ file: [seconds, …] }`); returns `samples`. */
export function addSamples(samples, more) {
  for (const [file, seconds] of Object.entries(more)) (samples[file] ??= []).push(...seconds);
  return samples;
}

/** A per-shard file the runner writes (`{ file: seconds }`) as samples. Entries that are not positive numbers are dropped. */
export function samplesFromTable(table) {
  const samples = {};
  if (!table || typeof table !== 'object' || Array.isArray(table)) return samples;
  for (const [file, seconds] of Object.entries(table)) if (typeof seconds === 'number' && seconds > 0) samples[file] = [seconds];
  return samples;
}

const round = (seconds) => Math.max(0.1, Math.round(seconds * 10) / 10);

/**
 * The new table: for every spec in `specs`, the median of its fresh samples, or its old value when
 * this pass measured nothing for it (a live-only spec, or one that failed in every run read). Specs
 * that no longer exist drop out. `missing` names the specs left with no positive value at all.
 */
export function rebuildTable(current, samples, specs) {
  const table = {};
  const missing = [];
  const kept = [];
  for (const file of [...specs].sort()) {
    const fresh = samples[file]?.filter((s) => s > 0) ?? [];
    if (fresh.length) table[file] = round(median(fresh));
    else if (typeof current[file] === 'number' && current[file] > 0) {
      table[file] = current[file];
      kept.push(file);
    } else missing.push(file);
  }
  return { table, missing, kept };
}

/**
 * What is wrong with a table against the spec files on disk: specs with no positive value, and
 * entries for specs that no longer exist. Both empty means the table is good.
 */
export function checkTable(table, specs) {
  const known = new Set(specs);
  const missing = [...specs].filter((file) => !(typeof table[file] === 'number' && table[file] > 0)).sort();
  const stale = Object.keys(table).filter((file) => !known.has(file)).sort();
  return { missing, stale };
}

/**
 * Specs measured at more than `factor` times their table value (and more than `minSeconds` above
 * it, so a 2 s spec taking 5 s is not news), slowest first: a sign the table is due a refresh.
 */
export function findDrift(table, measured, { factor = 2, minSeconds = 20 } = {}) {
  const drift = [];
  for (const [file, seconds] of Object.entries(measured)) {
    const listed = table[file];
    if (typeof listed !== 'number' || listed <= 0) continue;
    if (seconds > listed * factor && seconds - listed > minSeconds) drift.push({ file, listed, seconds });
  }
  return drift.sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : 1));
}

/** The table as the checked-in file writes it: sorted keys, one per line, so a refresh diffs cleanly. */
export function formatTable(table) {
  const sorted = Object.fromEntries(Object.entries(table).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}
