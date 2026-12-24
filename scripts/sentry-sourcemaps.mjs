#!/usr/bin/env node
// A release's source maps, and its record at Sentry (docs/plans/telemetry.md, "Release wiring").
//
//   node scripts/sentry-sourcemaps.mjs collect <dir>...      in every build that ships
//   node scripts/sentry-sourcemaps.mjs upload <maps-dir> <release>
//   node scripts/sentry-sourcemaps.mjs release <release>
//
// `collect` does nothing unless CLAUDIO_SOURCEMAPS names a directory (absolute). With it, each <dir>'s
// scripts get their debug ids (`sentry sourcemap inject`, which needs no token) and their maps are moved
// there, each beside a copy of its script, so what is signed, smoked and packaged afterwards is what
// ships and carries no map. `upload` and `release` are the two steps that hold the token, apart from any
// build; without SENTRY_AUTH_TOKEN (a fork, or the owner has not added it yet) they say so and succeed.
//
// SENTRY_CLI is a program to run instead of the pinned CLI (the tests' fake).
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI_VERSION = '4.9.0';
const ORG = 'jose-garrido-dev';
const PROJECT = 'claudio';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function cli(args) {
  const own = process.env.SENTRY_CLI;
  const [command, prefix] = own ? [own, []] : ['npx', ['--yes', `sentry@${CLI_VERSION}`]];
  // The CLI reports on itself unless told not to, and a build is not ours to report
  const env = { ...process.env, SENTRY_CLI_NO_TELEMETRY: '1', SENTRY_CLI_NO_UPDATE_CHECK: '1' };
  const { status, error } = spawnSync(command, [...prefix, ...args], { stdio: 'inherit', env });
  if (error) throw error;
  if (status !== 0) throw new Error(`sentry ${args.slice(0, 2).join(' ')} ended with ${String(status)}`);
}

/** The maps under `dir`, its node_modules aside: what is there ships with maps of its own, if any */
const mapsIn = (dir) =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.map') && !name.split(/[\\/]/).includes('node_modules'));

/** Where a directory's maps go: by its place in the repository, so two `dist` stay apart */
const label = (dir) => {
  const place = relative(root, dir);
  return place.startsWith('..') || isAbsolute(place) ? dir.replace(/^[\\/]+/, '') : place;
};

function move(from, to) {
  try {
    renameSync(from, to);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    copyFileSync(from, to);
    rmSync(from);
  }
}

export function collect(dirs, into) {
  if (!isAbsolute(into)) throw new Error(`CLAUDIO_SOURCEMAPS is an absolute path, got ${into}`);
  for (const given of dirs) {
    const dir = resolve(given);
    cli(['sourcemap', 'inject', dir, '--ignore', 'node_modules/**']);
    const maps = mapsIn(dir);
    // A build that stopped emitting maps would ship reports nobody can read, and say nothing
    if (maps.length === 0) throw new Error(`no source map in ${dir}: it was built without CLAUDIO_SOURCEMAPS`);
    for (const map of maps) {
      const target = join(into, label(dir), map);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(dir, map.slice(0, -'.map'.length)), target.slice(0, -'.map'.length));
      move(join(dir, map), target);
    }
    console.log(`${String(maps.length)} source map(s) moved out of ${label(dir)}`);
  }
}

function hasToken(what) {
  if ((process.env.SENTRY_AUTH_TOKEN ?? '').trim() !== '') return true;
  console.log(`::notice title=Sentry::SENTRY_AUTH_TOKEN is not set, so ${what}. Add it to the release environment.`);
  return false;
}

export function upload(dir, release) {
  if (!hasToken(`the source maps of ${release} are not uploaded`)) return;
  cli(['sourcemap', 'upload', `${ORG}/${PROJECT}`, resolve(dir), '--release', release]);
}

export function record(release) {
  if (!hasToken(`${release} is not recorded at Sentry`)) return;
  const name = `${ORG}/${release}`;
  cli(['release', 'create', name, '--project', PROJECT]);
  // --auto falls back to the local history where Sentry has no link to the repository
  cli(['release', 'set-commits', name, '--auto']);
  cli(['release', 'finalize', name]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'collect' && args.length > 0) {
    const into = (process.env.CLAUDIO_SOURCEMAPS ?? '').trim();
    if (into !== '') collect(args, into);
  } else if (command === 'upload' && args.length === 2) upload(args[0], args[1]);
  else if (command === 'release' && args.length === 1) record(args[0]);
  else {
    console.error('usage: node scripts/sentry-sourcemaps.mjs collect <dir>... | upload <maps-dir> <release> | release <release>');
    process.exit(2);
  }
}
